use laravel::db;
use laravel::inertia::{self, Page, props};
use laravel::prelude::*;
use serde_json::{Value, json};

use crate::support::crypto::DataCipher;

#[laravel::query]
pub struct DaysQuery {
    pub days: Option<i64>,
}

#[laravel::query]
pub struct LimitQuery {
    pub limit: Option<i64>,
}

async fn query_stats() -> laravel::Result<Value> {
    // A swallowed error here used to render as `0` everywhere — an outage was
    // indistinguishable from a healthy, quiet guild. Both queries now
    // propagate, so the handler answers 500 and the UI can say "tidak dapat
    // dimuat" instead of inventing zeros.
    let row = db::query!(
        "SELECT COUNT(*)::int AS total_messages,
                COUNT(DISTINCT user_id)::int AS active_users,
                COUNT(DISTINCT channel_id)::int AS active_channels
         FROM messages WHERE deleted_at IS NULL AND ai_status <> 'skipped'"
    )
    .select_one()
    .await?;

    let mod_row = db::query!(
        "SELECT COUNT(*) FILTER (WHERE status = 'deleted')::int AS deleted_verdicts,
                COUNT(*) FILTER (WHERE status = 'clean')::int AS clean_verdicts,
                COUNT(*) FILTER (WHERE status = 'error')::int AS error_verdicts
         FROM verdicts"
    )
    .select_one()
    .await?;

    Ok(json!({
        "totalMessages": row.as_ref().and_then(|r| r.try_get::<i32>("total_messages").ok()).unwrap_or(0),
        "activeUsers": row.as_ref().and_then(|r| r.try_get::<i32>("active_users").ok()).unwrap_or(0),
        "activeChannels": row.as_ref().and_then(|r| r.try_get::<i32>("active_channels").ok()).unwrap_or(0),
        "deletedVerdicts": mod_row.as_ref().and_then(|r| r.try_get::<i32>("deleted_verdicts").ok()).unwrap_or(0),
        "cleanVerdicts": mod_row.as_ref().and_then(|r| r.try_get::<i32>("clean_verdicts").ok()).unwrap_or(0),
        "errorVerdicts": mod_row.as_ref().and_then(|r| r.try_get::<i32>("error_verdicts").ok()).unwrap_or(0),
    }))
}

async fn query_activity(days: i64) -> laravel::Result<Vec<Value>> {
    // `days` buckets, not `days + 1`. The previous query filtered
    // `created_at >= now - days` and grouped by calendar day, so a 14-day
    // request returned 15 rows (a partial first day plus today) and the
    // chart's "14 hari terakhir" label was wrong on every render.
    //
    // Buckets are generated first and messages are LEFT JOINed in, so a day
    // with no traffic is a real zero instead of a missing bar. Boundaries are
    // half-open [day 00:00, next day 00:00) in Asia/Jakarta, which is the
    // timezone the dashboard already formats in — grouping by UTC days made
    // evening messages land on the wrong bar.
    // `make_interval(days => ...)` takes `int`; the driver binds i64 parameters
    // as bigint, so the cast is required or Postgres reports
    // "function make_interval(days => bigint) does not exist".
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
         )
         SELECT to_char(d.day, 'YYYY-MM-DD') AS day, COUNT(m.id)::int AS count
         FROM days d
         LEFT JOIN messages m
                ON m.deleted_at IS NULL
               AND m.ai_status <> 'skipped'
               AND m.created_at >= (extract(epoch FROM (d.day AT TIME ZONE 'Asia/Jakarta')) * 1000)::bigint
               AND m.created_at <  (extract(epoch FROM ((d.day + interval '1 day') AT TIME ZONE 'Asia/Jakarta')) * 1000)::bigint
         GROUP BY d.day
         ORDER BY d.day ASC"
    )
    .select()
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| {
            json!({
                "day": r.try_get::<String>("day").unwrap_or_default(),
                "count": r.try_get::<i32>("count").unwrap_or(0),
            })
        })
        .collect())
}

async fn query_leaderboards(limit: i64) -> laravel::Result<Value> {
    let lim = limit.clamp(1, 50);
    let user_rows = db::query!(
        "SELECT user_id, MAX(username) AS username, COUNT(*)::int AS message_count
         FROM messages
         WHERE deleted_at IS NULL AND ai_status <> 'skipped'
         GROUP BY user_id
         ORDER BY message_count DESC
         LIMIT {lim}"
    )
    .select()
    .await?;

    let channel_rows = db::query!(
        "SELECT c.channel_id,
                COALESCE(n.name, c.channel_id) AS name,
                c.message_count
         FROM (
             SELECT channel_id, COUNT(*)::int AS message_count
             FROM messages
             WHERE deleted_at IS NULL AND ai_status <> 'skipped'
             GROUP BY channel_id
             ORDER BY message_count DESC
             LIMIT {lim}
         ) c
         LEFT JOIN LATERAL (
             SELECT NULLIF(m.metadata::jsonb -> 'channel' ->> 'name', '') AS name
             FROM messages m
             WHERE m.channel_id = c.channel_id AND m.deleted_at IS NULL AND m.ai_status <> 'skipped'
             ORDER BY m.created_at DESC
             LIMIT 1
         ) n ON TRUE
         ORDER BY c.message_count DESC"
    )
    .select()
    .await?;

    Ok(json!({
        "topUsers": user_rows.into_iter().map(|r| json!({
            "userId": r.try_get::<String>("user_id").unwrap_or_default(),
            "username": r.try_get::<String>("username").unwrap_or_default(),
            "messageCount": r.try_get::<i32>("message_count").unwrap_or(0),
        })).collect::<Vec<_>>(),
        "topChannels": channel_rows.into_iter().map(|r| json!({
            "channelId": r.try_get::<String>("channel_id").unwrap_or_default(),
            "name": r.try_get::<String>("name").unwrap_or_default(),
            "messageCount": r.try_get::<i32>("message_count").unwrap_or(0),
        })).collect::<Vec<_>>(),
    }))
}

pub async fn page(request: Request) -> laravel::Result<Page> {
    let locale =
        crate::support::i18n::Locale::from_cookie(request.cookie(crate::support::i18n::LOCALE_COOKIE).as_deref());
    laravel::head::merge(crate::http::head::dashboard_head(locale));

    let (stats, activity, leaderboards) = tokio::join!(query_stats(), query_activity(14), query_leaderboards(10));

    Ok(inertia::render(
        "Dashboard",
        props! {
            stats => stats?,
            activity => activity?,
            leaderboards => leaderboards?,
        },
    ))
}

pub async fn stats() -> laravel::Result<Json<Value>> {
    Ok(Json(query_stats().await?))
}

pub async fn activity(request: Request) -> laravel::Result<Json<Value>> {
    let days = request
        .query::<DaysQuery>()
        .await
        .ok()
        .and_then(|q| q.days)
        .unwrap_or(14);
    Ok(Json(json!(query_activity(days).await?)))
}

pub async fn leaderboards(request: Request) -> laravel::Result<Json<Value>> {
    let limit = request
        .query::<LimitQuery>()
        .await
        .ok()
        .and_then(|q| q.limit)
        .unwrap_or(10);
    Ok(Json(query_leaderboards(limit).await?))
}

pub async fn insights(cipher: Inject<DataCipher>, request: Request) -> laravel::Result<Json<Value>> {
    let limit = request
        .query::<LimitQuery>()
        .await
        .ok()
        .and_then(|q| q.limit)
        .unwrap_or(10)
        .clamp(1, 50);

    let rows = db::query!(
        "SELECT m.id, m.username, m.channel_id, v.status, v.reason, v.confidence, v.created_at
         FROM verdicts v
         JOIN messages m ON m.id = v.message_id
         WHERE v.status = 'deleted'
           AND m.ai_status <> 'skipped'
         ORDER BY v.created_at DESC
         LIMIT {limit}"
    )
    .select()
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.try_get::<String>("id").unwrap_or_default(),
                "username": r.try_get::<String>("username").unwrap_or_default(),
                "channelId": r.try_get::<String>("channel_id").unwrap_or_default(),
                "status": r.try_get::<String>("status").unwrap_or_default(),
                "reason": cipher.decrypt_opt(r.try_get("reason").ok().flatten()),
                "confidence": r.try_get::<f64>("confidence").unwrap_or(0.0),
                "createdAt": r.try_get::<i64>("created_at").unwrap_or(0),
            })
        })
        .collect();

    Ok(Json(json!({ "items": items })))
}
