use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use laravel::db;
use serde_json::json;
use tokio::sync::Mutex;

use crate::config::gmw::GmwConfig;
use crate::events::AnalysisQueueStatusUpdated;
use crate::support::metrics::{QUEUE_CLAIMED_GAUGE, QUEUE_DEAD_GAUGE, QUEUE_PENDING_GAUGE, QUEUE_RETRY_WAIT_GAUGE};

const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Clone)]
pub struct DigestState {
    pub last_digest_ts: Arc<Mutex<i64>>,
}

impl Default for DigestState {
    fn default() -> Self {
        Self::new()
    }
}

impl DigestState {
    pub fn new() -> Self {
        Self {
            last_digest_ts: Arc::new(Mutex::new(0)),
        }
    }
}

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
         WHERE deleted_at IS NULL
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

pub async fn run_weekly_digest(cfg: &GmwConfig, state: &DigestState) -> laravel::Result<()> {
    let now = now_ms();
    {
        let mut last = state.last_digest_ts.lock().await;
        if now - *last < WEEK_MS {
            return Ok(());
        }
        *last = now;
    }

    if cfg.webhook_urls.is_empty() {
        return Ok(());
    }

    let since = now - WEEK_MS;
    let coverage_rows = db::query!(
        "SELECT outcome, COUNT(*)::int AS c
         FROM analysis_attempts
         WHERE created_at >= {since}
         GROUP BY outcome"
    )
    .select()
    .await
    .unwrap_or_default();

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
