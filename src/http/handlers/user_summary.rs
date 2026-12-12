use laravel::db;
use laravel::prelude::*;
use serde_json::{Value, json};

use crate::config::gmw::GmwConfig;
use crate::support::crypto::DataCipher;

#[laravel::query]
pub struct UserSummaryQuery {
    #[serde(rename = "userId")]
    pub user_id: Option<String>,
    #[serde(rename = "guildId")]
    pub guild_id: Option<String>,
    pub limit: Option<i64>,
}

pub async fn list(cipher: Inject<DataCipher>, request: Request) -> Json<Value> {
    let q = request.query::<UserSummaryQuery>().await.ok();
    let user_id = q.as_ref().and_then(|v| v.user_id.clone()).unwrap_or_default();
    let guild_id = q.as_ref().and_then(|v| v.guild_id.clone()).unwrap_or_default();
    let limit = q.and_then(|v| v.limit).unwrap_or(14).clamp(1, 50);

    let rows = db::query!(
        "SELECT user_id, guild_id, day, username, summary, message_count,
                deleted_count, clean_count, error_count, channel_count
         FROM user_daily_summaries
         WHERE ({user_id} = '' OR user_id = {user_id})
           AND ({guild_id} = '' OR guild_id = {guild_id})
         ORDER BY day DESC, message_count DESC
         LIMIT {limit}"
    )
    .select()
    .await
    .unwrap_or_default();

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "userId": r.try_get::<String>("user_id").unwrap_or_default(),
                "guildId": r.try_get::<String>("guild_id").unwrap_or_default(),
                "day": r.try_get::<String>("day").unwrap_or_default(),
                "username": cipher.decrypt(&r.try_get::<String>("username").unwrap_or_default()),
                "summary": cipher.decrypt(&r.try_get::<String>("summary").unwrap_or_default()),
                "messageCount": r.try_get::<i32>("message_count").unwrap_or(0),
                "deletedCount": r.try_get::<i32>("deleted_count").unwrap_or(0),
                "cleanCount": r.try_get::<i32>("clean_count").unwrap_or(0),
                "errorCount": r.try_get::<i32>("error_count").unwrap_or(0),
                "channelCount": r.try_get::<i32>("channel_count").unwrap_or(0),
            })
        })
        .collect();

    Json(json!({ "items": items }))
}

pub async fn status(cfg: Inject<GmwConfig>) -> Json<Value> {
    let count = db::query!("SELECT COUNT(*)::int FROM user_daily_summaries")
        .scalar::<i32>()
        .await
        .ok()
        .flatten()
        .unwrap_or(0);

    Json(json!({
        "enabled": cfg.user_summary_enabled,
        "totalSummaries": count,
    }))
}
