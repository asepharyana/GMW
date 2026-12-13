//! A worker that dies mid-analysis must not buy the message unlimited retries.
//!
//! `claim_messages` counts an attempt when it hands the row to a worker;
//! `reclaim_expired_claims` returns an expired lease to the queue. If the reclaim
//! does not count that abandoned attempt, a message whose analysis always kills
//! the worker (OOM, panic, hard timeout) never reaches the retry limit: it goes
//! back to 'pending' for ever, holds a worker slot, and never becomes 'dead'.
//!
//! The three cases share one test body because `reclaim_expired_claims` takes
//! *every* expired lease in the table: run as separate parallel tests on the same
//! database they steal each other's rows and the outcome depends on scheduling.
//! Sequencing them in one scope makes the isolation structural.

use std::time::{SystemTime, UNIX_EPOCH};

use app::testing::create_with_schema;
use laravel::db;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// The function under test is whatever the schema ships — `0000_baseline.sql` for a
// fresh install and `0011_reclaim_counts_attempts.sql` for an existing one. The
// test does not install it, so it verifies the definition the database actually
// has rather than a copy the test wrote.

async fn seed_claimed(id: &str, attempts: i32, lease_until: i64) {
    let created_at = now_ms();
    db::query!(
        "INSERT INTO messages
             (id, guild_id, channel_id, user_id, username, content, created_at,
              ai_status, attempts, lease_until, worker_id)
         VALUES ({id}, 'g-1', 'ch-1', 'u-1', 'tester', 'body', {created_at},
                 'claimed', {attempts}, {lease_until}, 'worker-1')"
    )
    .insert()
    .await
    .expect("seed claimed message");
}

async fn read_state(id: &str) -> (String, i32) {
    let rows = db::query!("SELECT ai_status, attempts FROM messages WHERE id = {id}")
        .select()
        .await
        .expect("read message state");
    let row = rows.first().expect("message row");
    (
        row.try_get::<String>("ai_status").unwrap_or_default(),
        row.try_get::<i32>("attempts").unwrap_or(-1),
    )
}

async fn reclaim(max_attempts: i32) -> i64 {
    let rows = db::query!("SELECT reclaim_expired_claims(200, {max_attempts}) AS reclaimed")
        .select_one()
        .await
        .expect("reclaim call");
    rows.map(|r| r.try_get::<i32>("reclaimed").unwrap_or(0)).unwrap_or(0) as i64
}

async fn cleanup(id: &str) {
    db::query!("DELETE FROM messages WHERE id = {id}")
        .delete()
        .await
        .expect("cleanup message");
}

#[tokio::test]
async fn reclaim_counts_abandoned_attempts_and_enforces_the_limit() {
    let app = create_with_schema().await;
    let stamp = now_ms();

    app.scope(async || {
        // 1. An expired lease must count as an attempt.
        let counted = format!("reclaim-count-{stamp}");
        seed_claimed(&counted, 1, 1_000).await;
        reclaim(5).await;

        let (status, attempts) = read_state(&counted).await;
        assert_eq!(
            attempts, 2,
            "reclaiming an expired lease must count the abandoned attempt, otherwise a \
             worker-killing message retries for ever"
        );
        assert_eq!(status, "pending", "below the limit it should be requeued");
        cleanup(&counted).await;

        // 2. At the limit the message must go to 'dead', not back to 'pending'.
        let dying = format!("reclaim-dead-{stamp}");
        // One attempt below the limit of 5: this reclaim is the fifth.
        seed_claimed(&dying, 4, 1_000).await;
        reclaim(5).await;

        let (status, attempts) = read_state(&dying).await;
        assert_eq!(status, "dead", "the retry limit must apply to crashed workers");
        assert_eq!(attempts, 5);
        cleanup(&dying).await;

        // 3. A live lease must not be reclaimed: only expired ones are up for grabs.
        let live = format!("reclaim-live-{stamp}");
        seed_claimed(&live, 1, now_ms() + 600_000).await;
        reclaim(5).await;

        let (status, attempts) = read_state(&live).await;
        assert_eq!(status, "claimed", "a live lease must stay claimed");
        assert_eq!(attempts, 1, "a live lease must not consume an attempt");
        cleanup(&live).await;
    })
    .await;
}
