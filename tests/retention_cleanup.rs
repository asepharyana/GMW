//! Retention must clear the tables that hang off `messages`, not just the
//! message rows themselves.
//!
//! `message_edits` has no foreign key to `messages`, so pruning a message left
//! its edit history behind for ever. The sweep in `run_retention_cleanup` now
//! removes both orphans (edits whose message is already gone) and edits older
//! than the retention window.
//!
//! The database manager is only reachable inside the application scope, so every
//! test body runs through `Application::scope`.

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use app::config::gmw::GmwConfig;
use app::jobs::retention::run_retention_cleanup;
use app::testing::create_with_schema;
use laravel::db;

const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// A config with only the message retention window set, so the sweep touches
/// `messages` and `message_edits` and nothing else.
fn cfg_with_message_retention(days: u32) -> GmwConfig {
    let base: HashMap<&str, &str> = HashMap::from([
        ("MONITOR_GUILD_ID", "123456"),
        ("AI_ANALYSIS_MAX_BATCH_SIZE", "25"),
        ("AI_LLM_MEDIA_MAX_CONCURRENT", "4"),
        ("AI_LLM_VISION_ANALYSIS_TIMEOUT_MS", "120000"),
        ("AI_ANALYSIS_LLM_TIMEOUT_MS", "90000"),
    ]);
    let mut env = base.clone();
    let days = days.to_string();
    env.insert("RETENTION_MESSAGES_DAYS", &days);
    GmwConfig::from_env_lookup(|k| env.get(k).map(|v| (*v).to_string())).expect("valid config")
}

async fn seed_edit(message_id: &str, edited_at: i64) {
    db::query!(
        "INSERT INTO message_edits (message_id, old_content, edited_at)
         VALUES ({message_id}, 'old body', {edited_at})"
    )
    .insert()
    .await
    .expect("seed message_edits row");
}

async fn count_edits_for(message_id: &str) -> i64 {
    let rows = db::query!("SELECT count(*)::bigint AS n FROM message_edits WHERE message_id = {message_id}")
        .select()
        .await
        .expect("count message_edits rows");
    rows.first().and_then(|r| r.try_get::<i64>("n").ok()).unwrap_or(0)
}

/// An edit whose message no longer exists must be swept even when the edit
/// itself is recent: there is nothing left for it to describe.
#[tokio::test]
async fn retention_removes_edits_whose_message_is_gone() {
    let app = create_with_schema().await;
    let cfg = cfg_with_message_retention(30);

    app.scope(async || {
        let orphan_id = format!("orphan-{}", now_ms());
        seed_edit(&orphan_id, now_ms()).await;
        assert_eq!(count_edits_for(&orphan_id).await, 1, "seed row missing");

        run_retention_cleanup(&cfg).await.expect("retention sweep");

        assert_eq!(
            count_edits_for(&orphan_id).await,
            0,
            "orphaned edit survived retention; message_edits has no FK so the job must delete it"
        );
    })
    .await;
}

/// An edit older than the retention window must go even if its message is still
/// present, so edit history does not outlive the window it was captured under.
#[tokio::test]
async fn retention_removes_edits_older_than_the_window() {
    let app = create_with_schema().await;
    let cfg = cfg_with_message_retention(1);

    app.scope(async || {
        let stale_id = format!("stale-{}", now_ms());
        seed_edit(&stale_id, now_ms() - 2 * MS_PER_DAY).await;
        assert_eq!(count_edits_for(&stale_id).await, 1, "seed row missing");

        run_retention_cleanup(&cfg).await.expect("retention sweep");

        assert_eq!(
            count_edits_for(&stale_id).await,
            0,
            "edit older than the retention window survived"
        );
    })
    .await;
}

/// Retention must not touch edits that are both recent and still attached to a
/// live message, otherwise the sweep would destroy the evidence it protects.
#[tokio::test]
async fn retention_keeps_recent_edits_of_live_messages() {
    let app = create_with_schema().await;
    let cfg = cfg_with_message_retention(30);

    app.scope(async || {
        let live_id = format!("live-{}", now_ms());
        let ts = now_ms();

        db::query!(
            "INSERT INTO messages (id, guild_id, channel_id, user_id, username, content, created_at)
             VALUES ({live_id}, 'g-1', 'ch-1', 'u-1', 'tester', 'body', {ts})"
        )
        .insert()
        .await
        .expect("seed message row");
        seed_edit(&live_id, ts).await;

        run_retention_cleanup(&cfg).await.expect("retention sweep");

        assert_eq!(
            count_edits_for(&live_id).await,
            1,
            "retention deleted the edit history of a message that is still inside the window"
        );

        db::query!("DELETE FROM messages WHERE id = {live_id}")
            .delete()
            .await
            .expect("cleanup message");
        db::query!("DELETE FROM message_edits WHERE message_id = {live_id}")
            .delete()
            .await
            .expect("cleanup edits");
    })
    .await;
}
