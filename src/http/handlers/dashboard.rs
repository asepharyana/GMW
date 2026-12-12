use std::time::{SystemTime, UNIX_EPOCH};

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

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

async fn query_stats() -> Value {
    let row = db::query!(
        "SELECT COUNT(*)::int AS total_messages,
                COUNT(DISTINCT user_id)::int AS active_users,
                COUNT(DISTINCT channel_id)::int AS active_channels
         FROM messages WHERE deleted_at IS NULL"
    )
    .select_one()
    .await
    .ok()
    .flatten();

    let mod_row = db::query!(
        "SELECT COUNT(*) FILTER (WHERE status = 'deleted')::int AS deleted_verdicts,
                COUNT(*) FILTER (WHERE status = 'clean')::int AS clean_verdicts,
                COUNT(*) FILTER (WHERE status = 'error')::int AS error_verdicts
         FROM verdicts"
    )
    .select_one()
    .await
    .ok()
    .flatten();

    json!({
        "totalMessages": row.as_ref().and_then(|r| r.try_get::<i32>("total_messages").ok()).unwrap_or(0),
        "activeUsers": row.as_ref().and_then(|r| r.try_get::<i32>("active_users").ok()).unwrap_or(0),
        "activeChannels": row.as_ref().and_then(|r| r.try_get::<i32>("active_channels").ok()).unwrap_or(0),
        "deletedVerdicts": mod_row.as_ref().and_then(|r| r.try_get::<i32>("deleted_verdicts").ok()).unwrap_or(0),
        "cleanVerdicts": mod_row.as_ref().and_then(|r| r.try_get::<i32>("clean_verdicts").ok()).unwrap_or(0),
        "errorVerdicts": mod_row.as_ref().and_then(|r| r.try_get::<i32>("error_verdicts").ok()).unwrap_or(0),
    })
}

async fn query_activity(days: i64) -> Vec<Value> {
    let since = now_ms() - days.clamp(1, 90) * 24 * 60 * 60 * 1000;
    let rows = db::query!(
        "SELECT to_char(to_timestamp(created_at / 1000), 'YYYY-MM-DD') AS day,
                COUNT(*)::int AS count
         FROM messages
         WHERE created_at >= {since} AND deleted_at IS NULL
         GROUP BY day
         ORDER BY day ASC"
    )
    .select()
    .await
    .unwrap_or_default();

    rows.into_iter()
        .map(|r| {
            json!({
                "day": r.try_get::<String>("day").unwrap_or_default(),
                "count": r.try_get::<i32>("count").unwrap_or(0),
            })
        })
        .collect()
}

async fn query_leaderboards(limit: i64) -> Value {
    let lim = limit.clamp(1, 50);
    let user_rows = db::query!(
        "SELECT user_id, MAX(username) AS username, COUNT(*)::int AS message_count
         FROM messages
         WHERE deleted_at IS NULL
         GROUP BY user_id
         ORDER BY message_count DESC
         LIMIT {lim}"
    )
    .select()
    .await
    .unwrap_or_default();

    let channel_rows = db::query!(
        "SELECT channel_id,
                COALESCE(MAX(NULLIF(metadata::jsonb -> 'channel' ->> 'name', '')), channel_id) AS name,
                COUNT(*)::int AS message_count
         FROM messages
         WHERE deleted_at IS NULL
         GROUP BY channel_id
         ORDER BY message_count DESC
         LIMIT {lim}"
    )
    .select()
    .await
    .unwrap_or_default();

    json!({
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
    })
}

pub async fn page() -> laravel::Result<Page> {
    let (stats, activity, leaderboards) = tokio::join!(query_stats(), query_activity(14), query_leaderboards(10));

    Ok(inertia::render(
        "Dashboard",
        props! {
            stats,
            activity,
            leaderboards,
        },
    ))
}

pub async fn stats() -> Json<Value> {
    Json(query_stats().await)
}

pub async fn activity(request: Request) -> Json<Value> {
    let days = request
        .query::<DaysQuery>()
        .await
        .ok()
        .and_then(|q| q.days)
        .unwrap_or(14);
    Json(json!(query_activity(days).await))
}

pub async fn leaderboards(request: Request) -> Json<Value> {
    let limit = request
        .query::<LimitQuery>()
        .await
        .ok()
        .and_then(|q| q.limit)
        .unwrap_or(10);
    Json(query_leaderboards(limit).await)
}

pub async fn insights(cipher: Inject<DataCipher>, request: Request) -> Json<Value> {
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
         ORDER BY v.created_at DESC
         LIMIT {limit}"
    )
    .select()
    .await
    .unwrap_or_default();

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

    Json(json!({ "items": items }))
}
