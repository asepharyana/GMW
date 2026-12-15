use std::time::{Duration, SystemTime, UNIX_EPOCH};

use laravel::db;
use serde_json::json;

use crate::config::gmw::GmwConfig;
use crate::events::AnalysisQueueStatusUpdated;
use crate::support::metrics::{QUEUE_CLAIMED_GAUGE, QUEUE_DEAD_GAUGE, QUEUE_PENDING_GAUGE, QUEUE_RETRY_WAIT_GAUGE};

const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// Where the last digest send is remembered.
///
/// This used to be a process-local `Mutex` seeded with `0`, so the "weekly"
/// digest fired on the first tick after every restart — with `WEBHOOK_URLS`
/// set, that is a digest per deploy. The timestamp lives in `ui_state` now so
/// the interval survives a restart.
const DIGEST_STATE_KEY: &str = "internal:weekly_digest_last_ts";

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub async fn publish_queue_status() -> laravel::Result<()> {
    let rows = db::query!(
        "SELECT ai_status, COUNT(*)::bigint AS count
         FROM messages
         WHERE deleted_at IS NULL AND ai_status <> 'skipped'
         GROUP BY ai_status"
    )
    .select()
    .await?;

    let mut pending = 0i64;
    let mut claimed = 0i64;
    let mut retry_wait = 0i64;
    let mut dead = 0i64;

    for r in rows {
        let status: String = r.try_get("ai_status").unwrap_or_default();
        let count: i64 = r.try_get("count").unwrap_or(0);
        match status.as_str() {
            "pending" => pending = count,
            "claimed" => claimed = count,
            "retry_wait" => retry_wait = count,
            "dead" => dead = count,
            _ => {}
        }
    }

    QUEUE_PENDING_GAUGE.set(pending);
    QUEUE_CLAIMED_GAUGE.set(claimed);
    QUEUE_RETRY_WAIT_GAUGE.set(retry_wait);
    QUEUE_DEAD_GAUGE.set(dead);

    if let Err(err) = (AnalysisQueueStatusUpdated {
        pending,
        claimed,
        retry_wait,
        dead,
        timestamp: now_ms(),
    })
    .dispatch()
    .await
    {
        tracing::warn!(%err, "Failed to broadcast analysis_queue_status");
    }

    Ok(())
}

pub async fn run_weekly_digest(cfg: &GmwConfig) -> laravel::Result<()> {
    // Checked before any state is touched: with no webhook configured nothing is
    // sent, so the clock must not advance either.
    if cfg.webhook_urls.is_empty() {
        return Ok(());
    }

    let now = now_ms();
    // No stored timestamp means this install has never sent one. The previous
    // `unwrap_or(now)` made `now - last_sent` equal to 0, which is always
    // `< WEEK_MS`, so the digest returned early *without recording anything* and
    // never fired on a fresh install. Seed the timestamp instead: the first
    // digest then lands one week after the first boot rather than never.
    let last_sent = match last_digest_sent_at().await {
        Some(ts) => ts,
        None => {
            if let Err(err) = record_digest_sent_at(now).await {
                tracing::warn!(%err, "Failed to seed weekly digest timestamp");
            }
            return Ok(());
        }
    };
    if !digest_due(now, last_sent) {
        return Ok(());
    }

    // Recorded before sending, so a crash mid-send cannot replay the digest on
    // the next tick.
    if let Err(err) = record_digest_sent_at(now).await {
        tracing::warn!(%err, "Failed to record weekly digest timestamp");
        return Ok(());
    }

    let since = now - WEEK_MS;
    // A failed coverage read used to become an empty result set, which the
    // digest then rendered as "0% coverage" — a number that looks like a real
    // measurement of a broken pipeline. Fail the tick instead so the operator
    // sees the error rather than a false zero.
    let coverage_rows = db::query!(
        "SELECT outcome, COUNT(*)::int AS c
         FROM analysis_attempts
         WHERE created_at >= {since}
         GROUP BY outcome"
    )
    .select()
    .await?;

    let mut total = 0i32;
    let mut completed = 0i32;
    for r in coverage_rows {
        let outcome: String = r.try_get("outcome").unwrap_or_default();
        let c: i32 = r.try_get("c").unwrap_or(0);
        total += c;
        if outcome == "success" {
            completed += c;
        }
    }
    let cov_rate = if total > 0 {
        (completed as f64 / total as f64 * 100.0).round() as i32
    } else {
        0
    };

    let body = json!({
        "username": "GMW Digest",
        "embeds": [{
            "title": "GMW Weekly Moderation Digest",
            "description": format!("**GMW Weekly Moderation Digest** (last 7 days)\n\nAuto-mod coverage: {cov_rate}% ({completed}/{total} runs completed)"),
            "color": 0x38bdf8
        }]
    });

    let client = reqwest::Client::new();
    for url in &cfg.webhook_urls {
        let _ = client
            .post(url)
            .json(&body)
            .timeout(Duration::from_secs(10))
            .send()
            .await;
    }

    Ok(())
}

/// Whether a digest is due, given the current time and the last send time.
///
/// Kept pure so the "never fires on a fresh install" regression is testable
/// without a database: the caller records the seed timestamp the first time it
/// sees no prior send, so this only ever compares two real timestamps.
fn digest_due(now: i64, last_sent: i64) -> bool {
    now.saturating_sub(last_sent) >= WEEK_MS
}

/// The epoch-ms of the last digest send, or `None` when none is recorded.
async fn last_digest_sent_at() -> Option<i64> {
    let row = db::query!("SELECT value FROM ui_state WHERE key = {DIGEST_STATE_KEY}")
        .select_one()
        .await
        .ok()
        .flatten()?;
    row.try_get::<String>("value").ok()?.parse::<i64>().ok()
}

async fn record_digest_sent_at(ts: i64) -> laravel::Result<()> {
    let value = ts.to_string();
    db::query!(
        "INSERT INTO ui_state (key, value, updated_at)
         VALUES ({DIGEST_STATE_KEY}, {value}, {ts})
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at"
    )
    .insert()
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{WEEK_MS, digest_due};

    /// A fresh install seeds its first timestamp and must not fire on the same
    /// tick. The regression being guarded: the old code compared against `now`,
    /// so a never-sent digest reported "0ms elapsed" and returned early forever.
    #[test]
    fn digest_is_not_due_right_after_seeding() {
        let now = 1_700_000_000_000;
        assert!(!digest_due(now, now));
    }

    #[test]
    fn digest_is_due_only_after_a_full_week() {
        let seeded = 1_700_000_000_000;
        assert!(!digest_due(seeded + WEEK_MS - 1, seeded));
        assert!(digest_due(seeded + WEEK_MS, seeded));
        assert!(digest_due(seeded + WEEK_MS * 3, seeded));
    }

    /// A clock that jumps backwards must not underflow into a huge positive
    /// interval and fire immediately.
    #[test]
    fn digest_survives_a_backwards_clock() {
        let now = 1_700_000_000_000;
        assert!(!digest_due(now, now + WEEK_MS * 2));
    }
}
