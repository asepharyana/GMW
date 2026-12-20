use laravel::db;
use laravel::inertia::{self, Page, props};
use laravel::prelude::*;
use serde_json::{Value, json};

use crate::support::crypto::DataCipher;
use crate::support::cursor::{decode_cursor, encode_cursor};
use crate::support::public_error::public_error_summary;

#[laravel::query]
pub struct VerdictsQuery {
    pub status: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<i64>,
}

#[laravel::query]
pub struct DaysQuery {
    pub days: Option<i64>,
}

/// A failed read must surface, not become a zero.
///
/// Every query below used to end in `.unwrap_or_default()`, which turned a
/// database outage into "no verdicts, no actions, coverage 0" — indistinguishable
/// from a healthy guild with nothing to report. Returning `laravel::Result`
/// lets the handler answer 500 so the UI can say the data could not be loaded.
async fn query_stats() -> laravel::Result<Value> {
    let row = db::query!(
        "SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE v.status = 'deleted')::int AS deleted,
                COUNT(*) FILTER (WHERE v.status = 'clean')::int AS clean,
                COUNT(*) FILTER (WHERE v.status = 'error')::int AS error
         FROM verdicts v
         JOIN messages m ON m.id = v.message_id
         WHERE m.ai_status <> 'skipped'"
    )
    .select_one()
    .await?;

    Ok(json!({
        "total": row.as_ref().and_then(|r| r.try_get::<i32>("total").ok()).unwrap_or(0),
        "deleted": row.as_ref().and_then(|r| r.try_get::<i32>("deleted").ok()).unwrap_or(0),
        "clean": row.as_ref().and_then(|r| r.try_get::<i32>("clean").ok()).unwrap_or(0),
        "error": row.as_ref().and_then(|r| r.try_get::<i32>("error").ok()).unwrap_or(0),
    }))
}

async fn query_queue() -> laravel::Result<Value> {
    let rows = db::query!(
        "SELECT ai_status, COUNT(*)::int AS count
         FROM messages
         WHERE deleted_at IS NULL
         GROUP BY ai_status"
    )
    .select()
    .await?;

    let mut pending = 0;
    let mut claimed = 0;
    let mut retry_wait = 0;
    let mut dead = 0;
    let mut analyzed = 0;

    for r in rows {
        let st: String = r.try_get("ai_status").unwrap_or_default();
        let c: i32 = r.try_get("count").unwrap_or(0);
        match st.as_str() {
            "pending" => pending = c,
            "claimed" => claimed = c,
            "retry_wait" => retry_wait = c,
            "dead" => dead = c,
            "analyzed" => analyzed = c,
            _ => {}
        }
    }

    Ok(json!({
        "pending": pending,
        "claimed": claimed,
        "retryWait": retry_wait,
        "dead": dead,
        "analyzed": analyzed,
    }))
}

/// Coverage over the last `days` calendar days in Asia/Jakarta.
///
/// The lower bound is the start of the earliest bucket, not `now - days`. The
/// old bound made a `days=7` window span 8 calendar days whenever the request
/// landed mid-day, so the reported rate mixed in a partial day the label did
/// not promise.
async fn query_coverage(days: i64) -> laravel::Result<Value> {
    let window = days.clamp(1, 90) as i32;
    let rows = db::query!(
        "SELECT outcome, COUNT(*)::int AS count
         FROM analysis_attempts
         WHERE created_at >= (
                   extract(epoch FROM (
                       (date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') - make_interval(days => {window}::int - 1))
                       AT TIME ZONE 'Asia/Jakarta'
                   )) * 1000
               )::bigint
         GROUP BY outcome"
    )
    .select()
    .await?;

    let mut total = 0;
    let mut completed = 0;
    for r in rows {
        let outcome: String = r.try_get("outcome").unwrap_or_default();
        let c: i32 = r.try_get("count").unwrap_or(0);
        total += c;
        if outcome == "success" {
            completed += c;
        }
    }
    let rate = if total > 0 {
        (completed as f64 / total as f64 * 100.0).round() as i32
    } else {
        0
    };

    Ok(json!({
        "total": total,
        "completed": completed,
        "coverageRate": rate,
    }))
}

async fn query_verdicts(cipher: &DataCipher, q: &VerdictsQuery) -> laravel::Result<Value> {
    let limit = q.limit.unwrap_or(25).clamp(1, 100);
    let fetch_limit = limit + 1;
    let status_filter = q.status.clone().unwrap_or_default();
    let cursor = q.cursor.as_deref().and_then(decode_cursor);
    let cursor_ts = cursor.as_ref().map(|c| c.created_at).unwrap_or(i64::MAX);
    let cursor_id = cursor.as_ref().map(|c| c.id.clone()).unwrap_or_default();
    let has_cursor = cursor.is_some();

    let rows = db::query!(
        "SELECT v.message_id, v.status, v.reason, v.analysis, v.confidence, v.action,
                to_json(v.categories)::text AS categories_json,
                v.created_at, m.username, m.channel_id, m.ai_status, m.metadata,
                COALESCE(m.edited_content, m.content) AS content
         FROM verdicts v
         JOIN messages m ON m.id = v.message_id
         WHERE m.ai_status <> 'skipped'
           AND ({status_filter} = '' OR v.status = {status_filter})
           AND (NOT {has_cursor} OR (v.created_at, v.message_id) < ({cursor_ts}, {cursor_id}))
         ORDER BY v.created_at DESC, v.message_id DESC
         LIMIT {fetch_limit}"
    )
    .select()
    .await?;

    let mut items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let cats: Vec<String> = r
                .try_get::<Option<String>>("categories_json")
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let extras = r.try_get::<Option<String>>("metadata").ok().flatten();
            let extras = crate::discord::metadata::extras_from_metadata(extras.as_deref());
            json!({
                "message_id": r.try_get::<String>("message_id").unwrap_or_default(),
                "status": r.try_get::<String>("status").unwrap_or_default(),
                "reason": cipher.decrypt_opt(r.try_get("reason").ok().flatten()),
                "analysis": cipher.decrypt_opt(r.try_get("analysis").ok().flatten()),
                "confidence": r.try_get::<Option<f64>>("confidence").ok().flatten(),
                "action": r.try_get::<Option<String>>("action").ok().flatten(),
                "categories": cats,
                "created_at": r.try_get::<i64>("created_at").unwrap_or(0),
                "username": r.try_get::<String>("username").unwrap_or_default(),
                "channel_id": r.try_get::<String>("channel_id").unwrap_or_default(),
                "ai_status": r.try_get::<String>("ai_status").unwrap_or_default(),
                "content": cipher.decrypt(&r.try_get::<String>("content").unwrap_or_default()),
                "extras": extras,
            })
        })
        .collect();

    let has_more = items.len() > limit as usize;
    if has_more {
        items.truncate(limit as usize);
    }

    let next_cursor = if has_more {
        items.last().and_then(|last| {
            let c = last.get("created_at")?.as_i64()?;
            let id = last.get("message_id")?.as_str()?;
            Some(encode_cursor(c, id))
        })
    } else {
        None
    };

    Ok(json!({
        "items": items,
        "nextCursor": next_cursor,
    }))
}

async fn query_actions(cipher: &DataCipher, limit: i64) -> laravel::Result<Value> {
    let lim = limit.clamp(1, 100);
    let rows = db::query!(
        "SELECT id, message_id, user_id, guild_id, action_type, reason, status, error, created_at, executed_at
         FROM moderation_actions
         ORDER BY created_at DESC, id DESC
         LIMIT {lim}"
    )
    .select()
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.try_get::<String>("id").unwrap_or_default(),
                "message_id": r.try_get::<Option<String>>("message_id").ok().flatten(),
                "user_id": r.try_get::<Option<String>>("user_id").ok().flatten(),
                "guild_id": r.try_get::<String>("guild_id").unwrap_or_default(),
                "action_type": r.try_get::<String>("action_type").unwrap_or_default(),
                "reason": cipher.decrypt_opt(r.try_get("reason").ok().flatten()),
                "status": r.try_get::<String>("status").unwrap_or_default(),
                "error": public_error_summary(r.try_get::<Option<String>>("error").ok().flatten().as_deref()),
                "created_at": r.try_get::<i64>("created_at").unwrap_or(0),
                "executed_at": r.try_get::<Option<i64>>("executed_at").ok().flatten(),
            })
        })
        .collect();

    Ok(json!({ "items": items }))
}

/// Daily verdict counts for the last `days` days, in Asia/Jakarta.
///
/// Buckets are generated and LEFT JOINed so a day with no verdicts is a real
/// zero rather than a missing row, and the window is exactly `days` buckets —
/// the old `created_at >= now - days` bound produced `days + 1` calendar days.
async fn query_trends(days: i64) -> laravel::Result<Vec<Value>> {
    let window = days.clamp(1, 90) as i32;
    let rows = db::query!(
        "WITH span AS (
             SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta')
                    - make_interval(days => {window}::int - 1) AS start_day
         ), days AS (
             SELECT generate_series(
                        start_day,
                        start_day + make_interval(days => {window}::int - 1),
                        interval '1 day'
                    ) AS day
             FROM span
         ), statuses AS (
             SELECT unnest(ARRAY['clean', 'deleted', 'error']) AS status
         )
         SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
                s.status,
                COUNT(v.message_id)::int AS count
         FROM days d
         CROSS JOIN statuses s
         LEFT JOIN verdicts v
                ON v.status = s.status
               AND v.created_at >= (extract(epoch FROM (d.day AT TIME ZONE 'Asia/Jakarta')) * 1000)::bigint
               AND v.created_at <  (extract(epoch FROM ((d.day + interval '1 day') AT TIME ZONE 'Asia/Jakarta')) * 1000)::bigint
               AND EXISTS (
                   SELECT 1 FROM messages m
                   WHERE m.id = v.message_id AND m.ai_status <> 'skipped'
               )
         GROUP BY d.day, s.status
         ORDER BY d.day ASC, s.status ASC"
    )
    .select()
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| {
            json!({
                "day": r.try_get::<String>("day").unwrap_or_default(),
                "status": r.try_get::<String>("status").unwrap_or_default(),
                "count": r.try_get::<i32>("count").unwrap_or(0),
            })
        })
        .collect())
}

/// Category counts over the last `days` days, in Asia/Jakarta.
async fn query_categories(days: i64) -> laravel::Result<Vec<Value>> {
    let window = days.clamp(1, 90) as i32;
    let rows = db::query!(
        "SELECT cat AS category, COUNT(*)::int AS count
         FROM verdicts v
         JOIN messages m ON m.id = v.message_id AND m.ai_status <> 'skipped',
         unnest(v.categories) AS cat
         WHERE v.created_at >= (
                   extract(epoch FROM (
                       (date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') - make_interval(days => {window}::int - 1))
                       AT TIME ZONE 'Asia/Jakarta'
                   )) * 1000
               )::bigint
         GROUP BY cat
         ORDER BY count DESC
         LIMIT 20"
    )
    .select()
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| {
            json!({
                "category": r.try_get::<String>("category").unwrap_or_default(),
                "count": r.try_get::<i32>("count").unwrap_or(0),
            })
        })
        .collect())
}

pub async fn page(cipher: Inject<DataCipher>, request: Request) -> laravel::Result<Page> {
    let locale =
        crate::support::i18n::Locale::from_cookie(request.cookie(crate::support::i18n::LOCALE_COOKIE).as_deref());
    laravel::head::merge(crate::http::head::moderation_head(locale));

    let default_q = VerdictsQuery {
        status: None,
        cursor: None,
        limit: Some(25),
    };
    let (stats, queue, coverage, verdicts, actions) = tokio::join!(
        query_stats(),
        query_queue(),
        query_coverage(7),
        query_verdicts(&cipher, &default_q),
        query_actions(&cipher, 25)
    );

    Ok(inertia::render(
        "Moderation",
        props! {
            stats => stats?,
            queue => queue?,
            coverage => coverage?,
            verdicts => verdicts?,
            actions => actions?,
        },
    ))
}

pub async fn stats() -> laravel::Result<Json<Value>> {
    Ok(Json(query_stats().await?))
}

pub async fn queue() -> laravel::Result<Json<Value>> {
    Ok(Json(query_queue().await?))
}

pub async fn coverage(request: Request) -> laravel::Result<Json<Value>> {
    let days = request
        .query::<DaysQuery>()
        .await
        .ok()
        .and_then(|q| q.days)
        .unwrap_or(7);
    Ok(Json(query_coverage(days).await?))
}

pub async fn verdicts(cipher: Inject<DataCipher>, request: Request) -> laravel::Result<Json<Value>> {
    let q = request.query::<VerdictsQuery>().await.unwrap_or(VerdictsQuery {
        status: None,
        cursor: None,
        limit: Some(25),
    });
    Ok(Json(query_verdicts(&cipher, &q).await?))
}

pub async fn actions(cipher: Inject<DataCipher>, request: Request) -> laravel::Result<Json<Value>> {
    let q = request.query::<VerdictsQuery>().await.ok();
    let limit = q.and_then(|v| v.limit).unwrap_or(25);
    Ok(Json(query_actions(&cipher, limit).await?))
}

pub async fn trends(request: Request) -> laravel::Result<Json<Value>> {
    let days = request
        .query::<DaysQuery>()
        .await
        .ok()
        .and_then(|q| q.days)
        .unwrap_or(14);
    Ok(Json(json!(query_trends(days).await?)))
}

pub async fn categories(request: Request) -> laravel::Result<Json<Value>> {
    let days = request
        .query::<DaysQuery>()
        .await
        .ok()
        .and_then(|q| q.days)
        .unwrap_or(30);
    Ok(Json(json!(query_categories(days).await?)))
}
