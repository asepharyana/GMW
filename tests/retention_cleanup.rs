//! Retention must clear the tables that hang off `messages`.
//!
//! `message_edits` is handled by the `message_edits_message_id_fkey` ON DELETE
//! CASCADE that `0003_message_edits_cascade` installs, so these tests apply that
//! migration first and then assert the cascade actually fires. Testing the
//! cascade rather than a hand-written sweep keeps one authority for the rule: if
//! the constraint is ever dropped, the message delete starts failing loudly
//! instead of silently leaving rows behind.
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
/// `messages` and its cascading children and nothing else.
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

/// Apply the cascade migration. It is idempotent, but `cargo test` runs each test
/// binary as a separate process in parallel, so concurrent `ALTER TABLE` calls
/// deadlock. The same advisory-lock discipline as `ensure_schema` serialises it.
async fn ensure_edits_cascade() {
    let connection = db::default_connection().expect("a default database connection must be configured");

    // 0x676d77 = "gmw"; the same constant `ensure_schema` uses.
    connection
        .query(db::AssertSqlSafe("SELECT pg_advisory_lock(6774647)"))
        .unprepared()
        .await
        .expect("cascade migration advisory lock must be acquired");

    let sql = include_str!("../database/sql/0010_message_edits_cascade.sql");
    let result = connection.query(db::AssertSqlSafe(sql)).unprepared().await;

    connection
        .query(db::AssertSqlSafe("SELECT pg_advisory_unlock(6774647)"))
        .unprepared()
        .await
        .expect("cascade migration advisory lock must be released");

    result.expect("message_edits cascade migration must apply");
}

async fn seed_message(id: &str, created_at: i64) {
    db::query!(
        "INSERT INTO messages (id, guild_id, channel_id, user_id, username, content, created_at)
         VALUES ({id}, 'g-1', 'ch-1', 'u-1', 'tester', 'body', {created_at})"
    )
    .insert()
    .await
    .expect("seed message row");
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

/// The cascade must remove edit history when retention prunes its message.
/// Without the foreign key this is the leak that let edit rows outlive the
/// window they were captured under.
#[tokio::test]
async fn retention_cascades_edit_history_with_the_message() {
    let app = create_with_schema().await;
    let cfg = cfg_with_message_retention(1);

    app.scope(async || {
        ensure_edits_cascade().await;

        let stale_id = format!("stale-{}", now_ms());
        let two_days_ago = now_ms() - 2 * MS_PER_DAY;
        seed_message(&stale_id, two_days_ago).await;
        seed_edit(&stale_id, two_days_ago).await;
        assert_eq!(count_edits_for(&stale_id).await, 1, "seed row missing");

        run_retention_cleanup(&cfg).await.expect("retention sweep");

        assert_eq!(
            count_edits_for(&stale_id).await,
            0,
            "edit history survived its message; the ON DELETE CASCADE is missing or not firing"
        );
    })
    .await;
}

/// Retention must leave a message inside the window, and its edit history,
/// untouched.
#[tokio::test]
async fn retention_keeps_recent_messages_and_their_edits() {
    let app = create_with_schema().await;
    let cfg = cfg_with_message_retention(30);

    app.scope(async || {
        ensure_edits_cascade().await;

        let live_id = format!("live-{}", now_ms());
        let ts = now_ms();
        seed_message(&live_id, ts).await;
        seed_edit(&live_id, ts).await;

        run_retention_cleanup(&cfg).await.expect("retention sweep");

        let rows = db::query!("SELECT count(*)::bigint AS n FROM messages WHERE id = {live_id}")
            .select()
            .await
            .expect("count messages");
        let kept = rows.first().and_then(|r| r.try_get::<i64>("n").ok()).unwrap_or(0);
        assert_eq!(kept, 1, "retention deleted a message still inside the window");
        assert_eq!(
            count_edits_for(&live_id).await,
            1,
            "retention deleted edit history of a message still inside the window"
        );

        db::query!("DELETE FROM messages WHERE id = {live_id}")
            .delete()
            .await
            .expect("cleanup message");
    })
    .await;
}

/// A sweep over an empty table must succeed rather than erroring, so the job can
/// run on a fresh install without a backlog.
#[tokio::test]
async fn retention_succeeds_on_an_empty_table() {
    let app = create_with_schema().await;
    let cfg = cfg_with_message_retention(1);

    app.scope(async || {
        run_retention_cleanup(&cfg)
            .await
            .expect("a sweep over an empty table must succeed");
    })
    .await;
}
