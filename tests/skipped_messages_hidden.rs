//! Messages whose AI analysis was skipped (private channel, NSFW, skip-listed
//! author) are still stored for the audit trail, but they must not surface on
//! the dashboard: not in the archive, not in the moderation verdict list, not
//! in the counters, the activity chart, the leaderboards or the channel
//! filters. The UI is a moderation view — a skipped message was never judged,
//! so showing it (often with a stale verdict from an earlier edit) would
//! mislead the reader.
//!
//! Run against a disposable database:
//! `DATABASE_URL=postgres://... cargo test --test skipped_messages_hidden`.
use app::testing::create_with_schema;
use laravel::db;
use laravel::testing::MakesHttpRequests;
use serde_json::Value;

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[tokio::test]
async fn skipped_messages_are_hidden_from_every_frontend_surface() {
    let app = create_with_schema().await;
    let suffix = uuid::Uuid::new_v4().to_string();
    let visible_id = format!("skip-visible-{suffix}");
    let skipped_id = format!("skip-hidden-{suffix}");
    let channel_id = format!("skip-channel-{suffix}");
    let user_id = format!("skip-user-{suffix}");
    let now = now_ms();
    let metadata = format!(r#"{{"channel":{{"id":"{channel_id}","name":"rahasia-{suffix}"}}}}"#);

    app.scope(async || {
        for (id, status) in [(&visible_id, "analyzed"), (&skipped_id, "skipped")] {
            db::query!(
                "INSERT INTO messages (id, guild_id, channel_id, user_id, username, content, created_at, ai_status, attempts, metadata)
                 VALUES ({id}, 'skip-guild', {channel_id}, {user_id}, 'skip-tester', 'hello', {now}, {status}, 1, {metadata})"
            )
            .insert()
            .await
            .unwrap();
            db::query!(
                "INSERT INTO verdicts (message_id, status, reason, analysis, evidence, confidence, categories, flags, action, model, duration_ms, policy_version, created_at)
                 VALUES ({id}, 'clean', 'ok', 'ok', '[]'::jsonb, 0.9, ARRAY[]::text[], ARRAY[]::text[], 'clean', 'fixture-model', 10, 'fixture-policy', {now})"
            )
            .insert()
            .await
            .unwrap();
        }
    })
    .await;

    // Archive list: only the analyzed message shows up.
    let list: Value = app.get(format!("/api/v1/messages?channelId={channel_id}")).await.json();
    let ids: Vec<&str> = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|item| item["id"].as_str())
        .collect();
    assert!(ids.contains(&visible_id.as_str()), "analyzed message must be listed");
    assert!(
        !ids.contains(&skipped_id.as_str()),
        "skipped message must not be listed"
    );

    // Detail endpoint: a skipped message is a 404, not a record.
    app.get(format!("/api/v1/messages/{skipped_id}"))
        .await
        .assert_status(404);
    app.get(format!("/api/v1/messages/{visible_id}"))
        .await
        .assert_status(200);

    // Moderation verdict list and its counters exclude it too.
    let verdicts: Value = app.get("/api/v1/moderation/verdicts?limit=100").await.json();
    let verdict_ids: Vec<&str> = verdicts["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|item| item["message_id"].as_str())
        .collect();
    assert!(verdict_ids.contains(&visible_id.as_str()));
    assert!(!verdict_ids.contains(&skipped_id.as_str()));

    let moderation_stats: Value = app.get("/api/v1/moderation/stats").await.json();
    assert!(moderation_stats["total"].as_i64().unwrap_or(0) >= 1);

    // Channel filter and dashboard leaderboards/activity/counters exclude it.
    let channels: Value = app.get("/api/v1/messages/channels").await.json();
    let channel = channels
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == channel_id)
        .expect("channel with an analyzed message must be listed");
    assert_eq!(
        channel["messageCount"], 1,
        "channel count must exclude the skipped message"
    );

    let leaderboards: Value = app.get("/api/v1/dashboard/leaderboards?limit=50").await.json();
    let channel_board = leaderboards["topChannels"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["channelId"] == channel_id);
    assert_eq!(
        channel_board.and_then(|row| row["messageCount"].as_i64()),
        Some(1),
        "leaderboard count must exclude the skipped message"
    );
    let user_board = leaderboards["topUsers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["userId"] == user_id);
    assert_eq!(
        user_board.and_then(|row| row["messageCount"].as_i64()),
        Some(1),
        "user leaderboard count must exclude the skipped message"
    );

    let activity: Value = app.get("/api/v1/dashboard/activity?days=1").await.json();
    let today = activity.as_array().unwrap().last().cloned().unwrap_or_default();
    // The fixture database is shared with the rest of the suite, so compare
    // against the count the same predicate yields in SQL rather than a literal.
    let expected_today: i64 = app
        .scope(async || {
            db::query!(
                "SELECT COUNT(*)::int AS count FROM messages
                 WHERE deleted_at IS NULL AND ai_status <> 'skipped'
                   AND created_at >= (extract(epoch FROM (date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta')) * 1000)::bigint
                   AND created_at <  (extract(epoch FROM ((date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') + interval '1 day') AT TIME ZONE 'Asia/Jakarta')) * 1000)::bigint"
            )
            .select_one()
            .await
            .ok()
            .flatten()
            .and_then(|row| row.try_get::<i32>("count").ok())
            .map(i64::from)
            .unwrap_or(-1)
        })
        .await;
    assert_eq!(
        today["count"].as_i64(),
        Some(expected_today),
        "activity chart must count only analyzed messages (skipped excluded)"
    );

    app.scope(async || {
        db::query!("DELETE FROM messages WHERE id IN ({visible_id}, {skipped_id})")
            .delete()
            .await
            .unwrap();
    })
    .await;
}
