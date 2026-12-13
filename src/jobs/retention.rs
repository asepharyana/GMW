use std::time::{SystemTime, UNIX_EPOCH};

use laravel::db;

use crate::config::gmw::GmwConfig;
use crate::support::local_time::local_day;

const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;

/// Rows removed per statement, and statements per table per tick.
///
/// The sweep used to be a single `DELETE ... LIMIT 1000` with no loop, so a
/// backlog larger than 1000 rows drained at 1000 rows per day. The loop makes a
/// tick drain up to 10_000 rows; the cap keeps one tick bounded when a very
/// large retention window is first enabled.
const DELETE_BATCH: i64 = 1000;
const MAX_BATCHES_PER_TICK: usize = 10;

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
        for _ in 0..MAX_BATCHES_PER_TICK {
            let deleted = db::query!(
                "DELETE FROM messages WHERE id IN (
                    SELECT id FROM messages WHERE created_at < {cutoff} ORDER BY created_at LIMIT {DELETE_BATCH}
                 )"
            )
            .delete()
            .await?;
            if deleted < DELETE_BATCH as u64 {
                break;
            }
        }
        // `message_edits` rows go with their message through the
        // `message_edits_message_id_fkey` ON DELETE CASCADE added by
        // `0003_message_edits_cascade`, so there is nothing to sweep here.
    }

    if cfg.retention_attachments_days > 0 {
        let cutoff = now - cfg.retention_attachments_days as i64 * MS_PER_DAY;
        for _ in 0..MAX_BATCHES_PER_TICK {
            let deleted = db::query!(
                "DELETE FROM attachments WHERE id IN (
                    SELECT id FROM attachments WHERE created_at < {cutoff} ORDER BY created_at LIMIT {DELETE_BATCH}
                 )"
            )
            .delete()
            .await?;
            if deleted < DELETE_BATCH as u64 {
                break;
            }
        }
    }

    if cfg.retention_summaries_days > 0 {
        let cutoff_ms = now - cfg.retention_summaries_days as i64 * MS_PER_DAY;
        let cutoff_day = local_day(cutoff_ms);
        db::query!("DELETE FROM user_daily_summaries WHERE day < {cutoff_day}")
            .delete()
            .await?;
    }

    Ok(())
}
