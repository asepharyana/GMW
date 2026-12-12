use std::time::{SystemTime, UNIX_EPOCH};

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

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

async fn query_stats() -> Value {
    let row = db::query!(
        "SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'deleted')::int AS deleted,
                COUNT(*) FILTER (WHERE status = 'clean')::int AS clean,
                COUNT(*) FILTER (WHERE status = 'error')::int AS error
         FROM verdicts"
    )
    .select_one()
    .await
    .ok()
    .flatten();

    json!({
        "total": row.as_ref().and_then(|r| r.try_get::<i32>("total").ok()).unwrap_or(0),
        "deleted": row.as_ref().and_then(|r| r.try_get::<i32>("deleted").ok()).unwrap_or(0),
        "clean": row.as_ref().and_then(|r| r.try_get::<i32>("clean").ok()).unwrap_or(0),
        "error": row.as_ref().and_then(|r| r.try_get::<i32>("error").ok()).unwrap_or(0),
    })
}

async fn query_queue() -> Value {
    let rows = db::query!(
        "SELECT ai_status, COUNT(*)::int AS count
         FROM messages
         WHERE deleted_at IS NULL
         GROUP BY ai_status"
    )
    .select()
    .await
    .unwrap_or_default();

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

    json!({
        "pending": pending,
        "claimed": claimed,
        "retryWait": retry_wait,
        "dead": dead,
        "analyzed": analyzed,
    })
}

async fn query_coverage(days: i64) -> Value {
    let since = now_ms() - days.clamp(1, 90) * 24 * 60 * 60 * 1000;
    let rows = db::query!(
        "SELECT outcome, COUNT(*)::int AS count
         FROM analysis_attempts
         WHERE created_at >= {since}
         GROUP BY outcome"
    )
    .select()
    .await
    .unwrap_or_default();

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

    json!({
        "total": total,
        "completed": completed,
        "coverageRate": rate,
    })
}

async fn query_verdicts(cipher: &DataCipher, q: &VerdictsQuery) -> Value {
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
                v.created_at, m.username, m.channel_id, m.ai_status,
                COALESCE(m.edited_content, m.content) AS content
         FROM verdicts v
         JOIN messages m ON m.id = v.message_id
         WHERE ({status_filter} = '' OR v.status = {status_filter})
           AND (NOT {has_cursor} OR (v.created_at, v.message_id) < ({cursor_ts}, {cursor_id}))
         ORDER BY v.created_at DESC, v.message_id DESC
         LIMIT {fetch_limit}"
    )
    .select()
    .await
    .unwrap_or_default();

    let mut items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let cats: Vec<String> = r
                .try_get::<Option<String>>("categories_json")
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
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

    json!({
        "items": items,
        "nextCursor": next_cursor,
    })
}

async fn query_actions(cipher: &DataCipher, limit: i64) -> Value {
    let lim = limit.clamp(1, 100);
    let rows = db::query!(
        "SELECT id, message_id, user_id, guild_id, action_type, reason, status, error, created_at, executed_at
         FROM moderation_actions
         ORDER BY created_at DESC, id DESC
         LIMIT {lim}"
    )
    .select()
    .await
    .unwrap_or_default();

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

    json!({ "items": items })
}

pub async fn page(cipher: Inject<DataCipher>) -> laravel::Result<Page> {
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
            stats,
            queue,
            coverage,
            verdicts,
            actions,
        },
    ))
}

pub async fn stats() -> Json<Value> {
    Json(query_stats().await)
}

pub async fn queue() -> Json<Value> {
    Json(query_queue().await)
}

pub async fn coverage(request: Request) -> Json<Value> {
    let days = request
        .query::<DaysQuery>()
        .await
        .ok()
        .and_then(|q| q.days)
        .unwrap_or(7);
    Json(query_coverage(days).await)
}

pub async fn verdicts(cipher: Inject<DataCipher>, request: Request) -> Json<Value> {
    let q = request.query::<VerdictsQuery>().await.unwrap_or(VerdictsQuery {
        status: None,
        cursor: None,
        limit: Some(25),
    });
    Json(query_verdicts(&cipher, &q).await)
}

pub async fn actions(cipher: Inject<DataCipher>, request: Request) -> Json<Value> {
    let q = request.query::<VerdictsQuery>().await.ok();
    let limit = q.and_then(|v| v.limit).unwrap_or(25);
    Json(query_actions(&cipher, limit).await)
}

pub async fn trends(request: Request) -> Json<Value> {
    let days = request
        .query::<DaysQuery>()
        .await
        .ok()
        .and_then(|q| q.days)
        .unwrap_or(14)
        .clamp(1, 90);
    let since = now_ms() - days * 24 * 60 * 60 * 1000;
    let rows = db::query!(
        "SELECT to_char(to_timestamp(created_at / 1000), 'YYYY-MM-DD') AS day,
                status,
                COUNT(*)::int AS count
         FROM verdicts
         WHERE created_at >= {since}
         GROUP BY day, status
         ORDER BY day ASC"
    )
    .select()
    .await
    .unwrap_or_default();

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "day": r.try_get::<String>("day").unwrap_or_default(),
                "status": r.try_get::<String>("status").unwrap_or_default(),
                "count": r.try_get::<i32>("count").unwrap_or(0),
            })
        })
        .collect();
    Json(json!(items))
}

pub async fn categories(request: Request) -> Json<Value> {
    let days = request
        .query::<DaysQuery>()
        .await
        .ok()
        .and_then(|q| q.days)
        .unwrap_or(30)
        .clamp(1, 90);
    let since = now_ms() - days * 24 * 60 * 60 * 1000;
    let rows = db::query!(
        "SELECT cat AS category, COUNT(*)::int AS count
         FROM verdicts, unnest(categories) AS cat
         WHERE created_at >= {since}
         GROUP BY cat
         ORDER BY count DESC
         LIMIT 20"
    )
    .select()
    .await
    .unwrap_or_default();

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "category": r.try_get::<String>("category").unwrap_or_default(),
                "count": r.try_get::<i32>("count").unwrap_or(0),
            })
        })
        .collect();
    Json(json!(items))
}
