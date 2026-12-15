use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use laravel::db;

use crate::ai::client::AiClient;
use crate::config::gmw::GmwConfig;
use crate::support::crypto::DataCipher;
use crate::support::local_time::local_day;

const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub async fn run_once(cfg: &GmwConfig, ai: &AiClient, cipher: &DataCipher) -> laravel::Result<()> {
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
           AND m.deleted_at IS NULL
           AND m.ai_status <> 'skipped'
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
    let concurrency = cfg.user_summary_concurrency.max(1);

    // Summarize up to `USER_SUMMARY_CONCURRENCY` members at once: the tick
    // fires hourly but each row can block for `USER_SUMMARY_TIMEOUT_MS`, so a
    // sequential loop made a full 20-candidate batch take minutes.
    futures_util::stream::iter(candidates)
        .map(|row| summarize_one(cfg, ai, cipher, &today, timeout, row))
        .buffer_unordered(concurrency)
        .collect::<Vec<()>>()
        .await;

    Ok(())
}

/// Summarizes one member's day and persists it. A failure drops that member
/// from this tick without aborting the rest of the batch.
async fn summarize_one(
    cfg: &GmwConfig,
    ai: &AiClient,
    cipher: &DataCipher,
    today: &str,
    timeout: Duration,
    row: laravel::db::Row,
) {
    let Ok(user_id) = row.try_get::<String>("user_id") else {
        return;
    };
    let Ok(guild_id) = row.try_get::<String>("guild_id") else {
        return;
    };
    let username: String = row.try_get("username").unwrap_or_default();
    let message_count: i32 = row.try_get("message_count").unwrap_or(0);
    if message_count <= 0 {
        return;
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
        return;
    };

    let summary = resp.text.trim().to_string();
    if summary.is_empty() {
        return;
    }

    let ts = now_ms();
    let model_name = ai.text_model();
    // Skip the summary rather than store it in the clear.
    let (enc_username, enc_summary) = match (cipher.encrypt(&username), cipher.encrypt(&summary)) {
        (Ok(u), Ok(s)) => (u, s),
        (Err(err), _) | (_, Err(err)) => {
            tracing::error!(%err, "Daily summary could not be encrypted; skipping write");
            return;
        }
    };
    if let Err(err) = db::query!(
        "INSERT INTO user_daily_summaries (
            user_id, guild_id, day, username, summary, message_count,
            deleted_count, clean_count, error_count, channel_count,
            model, created_at, updated_at
         ) VALUES (
            {user_id}, {guild_id}, {today}, {enc_username}, {enc_summary}, {message_count},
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
    .await
    {
        // The summary was already generated; a dropped write leaves the
        // dashboard showing stale counts for this user without any signal.
        tracing::error!(%user_id, %guild_id, %err, "Failed to persist user daily summary");
    }
}
