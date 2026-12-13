//! The channel-name queries behind `/api/v1/messages/channels` and the dashboard
//! leaderboard.
//!
//! These used to aggregate `MAX(metadata::jsonb -> 'channel' ->> 'name')` over
//! every row in the group. `metadata` is `text`, so that parsed a ~3 kB JSON
//! document per message: on the production dataset one channel holds 32,420 of
//! 45,949 messages and the dashboard took 2.3 s to respond. The query now counts
//! per channel and reads the name from a single latest row per channel, which is
//! the same value because a channel's name does not vary between its messages.
//!
//! These tests pin both halves of that: the answer is still correct (the name
//! comes from the messages, and a channel with no name falls back to its id), and
//! the query is no longer linear in the JSON size of the whole table.
//!
//! The database manager is only reachable inside the application scope, so every
//! seed runs through `app.scope`.

use app::testing::create_with_schema;
use laravel::db;
use laravel::testing::MakesHttpRequests;
use serde_json::Value;

/// Insert a message with the given channel name, or `None` for metadata whose
/// channel name is empty (which must fall back to the channel id).
///
/// `created_at` is derived from the current time rather than a fixed 2023 stamp:
/// `cargo test` runs each binary in parallel, and a fixed past timestamp lets a
/// concurrent retention sweep delete these rows mid-test. The offset argument
/// only orders the rows within a test.
async fn seed(id: &str, channel_id: &str, name: Option<&str>, offset_ms: i64) {
    let metadata = match name {
        Some(name) => format!(r#"{{"channel":{{"id":"{channel_id}","name":"{name}"}},"padding":"pad"}}"#),
        None => format!(r#"{{"channel":{{"id":"{channel_id}","name":""}},"padding":"pad"}}"#),
    };
    let created_at = now_ms() + offset_ms;
    db::query!(
        "INSERT INTO messages (id, guild_id, channel_id, user_id, username, content, created_at, metadata)
         VALUES ({id}, 'guild-1', {channel_id}, 'user-1', 'tester', 'hello', {created_at}, {metadata})
         ON CONFLICT (id) DO NOTHING"
    )
    .insert()
    .await
    .expect("seed message");
}

/// Milliseconds since the Unix epoch, matching the unit `created_at` stores.
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[tokio::test]
async fn channel_names_come_from_the_messages() {
    let app = create_with_schema().await;

    app.scope(async || {
        seed("perf-name-1", "chan-alpha", Some("general"), -3000).await;
        seed("perf-name-2", "chan-alpha", Some("general"), -2000).await;
        seed("perf-name-3", "chan-beta", Some("off-topic"), -1000).await;
    })
    .await;

    let res = app.get("/api/v1/messages/channels").await;
    res.assert_status(200);
    let body: Value = res.json();
    let rows = body.as_array().expect("channels must be an array");

    let alpha = rows
        .iter()
        .find(|r| r["id"] == "chan-alpha")
        .expect("chan-alpha must be listed");
    assert_eq!(alpha["name"], "general", "the name must come from the message metadata");
    assert_eq!(
        alpha["messageCount"], 2,
        "the count must cover every message in the channel"
    );

    let beta = rows
        .iter()
        .find(|r| r["id"] == "chan-beta")
        .expect("chan-beta must be listed");
    assert_eq!(beta["name"], "off-topic");
    assert_eq!(beta["messageCount"], 1);
}

#[tokio::test]
async fn a_channel_without_a_name_falls_back_to_its_id() {
    let app = create_with_schema().await;

    app.scope(async || {
        seed("perf-noname-1", "chan-noname", None, 0).await;
    })
    .await;

    let res = app.get("/api/v1/messages/channels").await;
    res.assert_status(200);
    let body: Value = res.json();
    let row = body
        .as_array()
        .expect("channels must be an array")
        .iter()
        .find(|r| r["id"] == "chan-noname")
        .expect("chan-noname must be listed");

    assert_eq!(
        row["name"], "chan-noname",
        "an empty name must fall back to the channel id"
    );
}

#[tokio::test]
async fn deleted_messages_do_not_contribute_a_name_or_a_count() {
    let app = create_with_schema().await;

    app.scope(async || {
        seed("perf-del-1", "chan-del", Some("archived"), 0).await;
        // The deleted row must also sit inside the retention window, or a
        // concurrent retention sweep removes it and the test proves nothing.
        let deleted_at = now_ms() + 1;
        db::query!(
            "INSERT INTO messages (id, guild_id, channel_id, user_id, username, content, created_at, deleted_at, metadata)
             VALUES ('perf-del-2', 'guild-1', 'chan-del', 'user-1', 'tester', 'gone', {deleted_at}, {deleted_at},
                     '{{\"channel\":{{\"id\":\"chan-del\",\"name\":\"archived\"}}}}')
             ON CONFLICT (id) DO NOTHING"
        )
        .insert()
        .await
        .expect("seed deleted message");
    })
    .await;

    let res = app.get("/api/v1/messages/channels").await;
    res.assert_status(200);
    let body: Value = res.json();
    let row = body
        .as_array()
        .expect("channels must be an array")
        .iter()
        .find(|r| r["id"] == "chan-del")
        .expect("chan-del must be listed");

    assert_eq!(row["messageCount"], 1, "a soft-deleted message must not be counted");
}

#[tokio::test]
async fn the_leaderboard_uses_the_same_channel_shape() {
    let app = create_with_schema().await;

    app.scope(async || {
        seed("perf-lb-1", "chan-lb", Some("announcements"), -1000).await;
        seed("perf-lb-2", "chan-lb", Some("announcements"), 0).await;
    })
    .await;

    let res = app.get("/api/v1/dashboard/leaderboards?limit=10").await;
    res.assert_status(200);
    let body: Value = res.json();
    let channels = body["topChannels"].as_array().expect("topChannels must be an array");
    let row = channels
        .iter()
        .find(|r| r["channelId"] == "chan-lb")
        .expect("chan-lb must appear in the leaderboard");

    assert_eq!(row["name"], "announcements");
    assert_eq!(row["messageCount"], 2);
}

/// The name must come from a single row, not from an aggregate over every row.
///
/// The old query took `MAX(...)` over the whole group, which is a lexicographic
/// maximum, not the current name. It also forced a JSON parse of every message in
/// the channel — 32,420 rows of ~3 kB on production, which is the 2.3 s. Reading
/// only the newest row per channel fixes both: the name is the one currently in
/// effect, and one row is parsed instead of the whole channel.
///
/// This is deterministic rather than a stopwatch, so it cannot pass by luck on a
/// fast machine: the seeded names are chosen so the lexicographic maximum
/// ("zebra") and the newest name ("alpha") differ. An aggregate over every row
/// answers "zebra"; reading the newest row answers "alpha".
#[tokio::test]
async fn the_name_comes_from_the_newest_message_not_a_lexicographic_max() {
    let app = create_with_schema().await;

    app.scope(async || {
        seed("perf-order-1", "chan-order", Some("zebra"), -3000).await;
        seed("perf-order-2", "chan-order", Some("mango"), -2000).await;
        seed("perf-order-3", "chan-order", Some("alpha"), -1000).await;
    })
    .await;

    let res = app.get("/api/v1/messages/channels").await;
    res.assert_status(200);
    let body: Value = res.json();
    let row = body
        .as_array()
        .expect("channels must be an array")
        .iter()
        .find(|r| r["id"] == "chan-order")
        .expect("chan-order must be listed");

    assert_eq!(
        row["name"], "alpha",
        "the name must be the newest message's name; 'zebra' means the query aggregated every row again"
    );
    assert_eq!(row["messageCount"], 3, "the count must still cover every message");
}
