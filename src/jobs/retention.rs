use std::time::{SystemTime, UNIX_EPOCH};

use laravel::db;

use crate::config::gmw::GmwConfig;
use crate::support::local_time::local_day;

const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub async fn run_retention_cleanup(cfg: &GmwConfig) -> laravel::Result<()> {
    let now = now_ms();

    if cfg.retention_messages_days > 0 {
        let cutoff = now - cfg.retention_messages_days as i64 * MS_PER_DAY;
        let _ = db::query!(
            "DELETE FROM messages WHERE id IN (
                SELECT id FROM messages WHERE created_at < {cutoff} LIMIT 1000
             )"
        )
        .delete()
        .await;
    }

    if cfg.retention_attachments_days > 0 {
        let cutoff = now - cfg.retention_attachments_days as i64 * MS_PER_DAY;
        let _ = db::query!(
            "DELETE FROM attachments WHERE id IN (
                SELECT id FROM attachments WHERE created_at < {cutoff} LIMIT 1000
             )"
        )
        .delete()
        .await;
    }

    if cfg.retention_summaries_days > 0 {
        let cutoff_ms = now - cfg.retention_summaries_days as i64 * MS_PER_DAY;
        let cutoff_day = local_day(cutoff_ms);
        let _ = db::query!("DELETE FROM user_daily_summaries WHERE day < {cutoff_day}")
            .delete()
            .await;
    }

    Ok(())
}
