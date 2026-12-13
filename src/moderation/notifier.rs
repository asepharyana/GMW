use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use laravel::db;
use tokio::sync::Mutex;

use crate::events::MessageAnalyzed;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Clone)]
pub struct VerdictNotifierState {
    pub cursor: Arc<Mutex<(i64, String)>>,
}

impl Default for VerdictNotifierState {
    fn default() -> Self {
        Self::new()
    }
}

impl VerdictNotifierState {
    pub fn new() -> Self {
        Self {
            cursor: Arc::new(Mutex::new((now_ms() - 60_000, String::new()))),
        }
    }
}

pub async fn run_once(state: &VerdictNotifierState) -> laravel::Result<()> {
    let (since_ms, since_id) = {
        let guard = state.cursor.lock().await;
        guard.clone()
    };

    let rows = db::query!(
        "SELECT v.message_id, v.status, v.updated_at
         FROM verdicts v
         JOIN messages m ON m.id = v.message_id
         WHERE (v.updated_at, v.message_id) > ({since_ms}, {since_id})
         ORDER BY v.updated_at ASC, v.message_id ASC
         LIMIT 50"
    )
    .select()
    .await?;

    if rows.is_empty() {
        return Ok(());
    }

    let mut last_ts = since_ms;
    let mut last_id = since_id;

    for r in rows {
        let message_id: String = r.try_get("message_id")?;
        let status: String = r.try_get("status")?;
        let updated_at: i64 = r.try_get("updated_at")?;

        // Only advance the cursor past a row whose broadcast actually went out.
        // The cursor used to move regardless, so a Reverb outage dropped every
        // `message_analyzed` in that window: the dashboard stopped updating
        // live and nothing retried. Stopping at the first failure leaves this
        // row and everything after it to be re-sent on the next tick, which is
        // what a transient outage wants. The event struct is trivially
        // serialisable, so a permanent failure is effectively "Reverb down" —
        // exactly the case where retrying is correct.
        if let Err(err) = (MessageAnalyzed {
            message_id: message_id.clone(),
            status,
            updated_at,
        })
        .dispatch()
        .await
        {
            tracing::warn!(%message_id, %err, "Failed to broadcast message_analyzed; will retry");
            break;
        }

        last_ts = updated_at;
        last_id = message_id;
    }

    let mut guard = state.cursor.lock().await;
    *guard = (last_ts, last_id);

    Ok(())
}
