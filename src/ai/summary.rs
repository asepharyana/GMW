use std::time::{Duration, SystemTime, UNIX_EPOCH};

use laravel::db;

use crate::ai::client::AiClient;
use crate::config::gmw::GmwConfig;
use crate::support::local_time::local_day;

const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub async fn run_once(cfg: &GmwConfig, ai: &AiClient) -> laravel::Result<()> {
    if !cfg.user_summary_enabled || !ai.is_configured() {
        return Ok(());
    }

    let now = now_ms();
    let today = local_day(now);
    let backfill_days = cfg.user_summary_max_backfill_days.max(1) as i64;
    let since_ms = now - backfill_days * MS_PER_DAY;

    let candidates = db::query!(
        "SELECT m.user_id, m.guild_id, MAX(m.username) AS username,
                COUNT(*)::int AS message_count,
                COUNT(*) FILTER (WHERE v.status = 'deleted')::int AS deleted_count,
                COUNT(*) FILTER (WHERE v.status = 'clean')::int AS clean_count,
                COUNT(*) FILTER (WHERE v.status = 'error')::int AS error_count,
                COUNT(DISTINCT m.channel_id)::int AS channel_count
         FROM messages m
         LEFT JOIN verdicts v ON v.message_id = m.id
         WHERE m.created_at >= {since_ms}
           AND NOT EXISTS (
               SELECT 1 FROM user_daily_summaries s
               WHERE s.user_id = m.user_id AND s.guild_id = m.guild_id AND s.day = {today}
           )
         GROUP BY m.user_id, m.guild_id
         LIMIT 20"
    )
    .select()
    .await?;

    let timeout = Duration::from_millis(cfg.user_summary_timeout_ms);

    for row in candidates {
        let user_id: String = row.try_get("user_id")?;
        let guild_id: String = row.try_get("guild_id")?;
        let username: String = row.try_get("username").unwrap_or_default();
        let message_count: i32 = row.try_get("message_count").unwrap_or(0);
        if message_count <= 0 {
            continue;
        }
        let deleted_count: i32 = row.try_get("deleted_count").unwrap_or(0);
        let clean_count: i32 = row.try_get("clean_count").unwrap_or(0);
        let error_count: i32 = row.try_get("error_count").unwrap_or(0);
        let channel_count: i32 = row.try_get("channel_count").unwrap_or(0);

        let prompt = format!(
            "Member: {username} ({user_id}). Hari: {today}. Total pesan: {message_count}, dihapus: {deleted_count}, bersih: {clean_count}, error: {error_count}, channel aktif: {channel_count}. Tulis ringkasan 1-2 kalimat objektif dalam Bahasa Indonesia tentang aktivitas member ini."
        );

        let Ok(resp) = ai
            .complete_text(
                "Ringkas aktivitas harian member Discord dalam 1-2 kalimat Bahasa Indonesia yang padat dan faktual.",
                &prompt,
                cfg.user_summary_max_tokens,
                timeout,
            )
            .await
        else {
            continue;
        };

        let summary = resp.text.trim().to_string();
        if summary.is_empty() {
            continue;
        }

        let ts = now_ms();
        let model_name = ai.text_model();
        let _ = db::query!(
            "INSERT INTO user_daily_summaries (
                user_id, guild_id, day, username, summary, message_count,
                deleted_count, clean_count, error_count, channel_count,
                model, created_at, updated_at
             ) VALUES (
                {user_id}, {guild_id}, {today}, {username}, {summary}, {message_count},
                {deleted_count}, {clean_count}, {error_count}, {channel_count},
                {model_name}, {ts}, {ts}
             )
             ON CONFLICT (user_id, guild_id, day) DO UPDATE SET
                username = EXCLUDED.username,
                summary = EXCLUDED.summary,
                message_count = EXCLUDED.message_count,
                deleted_count = EXCLUDED.deleted_count,
                clean_count = EXCLUDED.clean_count,
                error_count = EXCLUDED.error_count,
                channel_count = EXCLUDED.channel_count,
                model = EXCLUDED.model,
                updated_at = EXCLUDED.updated_at"
        )
        .insert()
        .await;
    }

    Ok(())
}
