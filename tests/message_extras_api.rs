//! The dashboard API must expose the rich parts of a captured message — and
//! the stored (stable) attachment URL rather than the expiring Discord one.
//!
//! Run against a disposable database: `DATABASE_URL=postgres://... cargo test --test message_extras_api`.
use app::config::gmw::GmwConfig;
use app::http::handlers::{messages, moderation};
use app::support::crypto::DataCipher;
use laravel::config::Env;
use laravel::db;
use laravel::testing::MakesHttpRequests;
use serde_json::{Value, json};

#[tokio::test]
async fn message_endpoints_expose_rich_extras_and_stored_attachment_urls() {
    let database_url = match std::env::var("GMW_DETAIL_TEST_DATABASE_URL").or_else(|_| std::env::var("DATABASE_URL")) {
        Ok(url) => url,
        Err(_) => {
            assert!(
                std::env::var("CI").is_err(),
                "no database for the extras API test: set GMW_DETAIL_TEST_DATABASE_URL or DATABASE_URL"
            );
            eprintln!("Skipped: set GMW_DETAIL_TEST_DATABASE_URL or DATABASE_URL to a disposable fixture database");
            return;
        }
    };
    let cipher = DataCipher::disabled();
    let service_cipher = cipher.clone();
    let cfg = GmwConfig::from_env_lookup(|_| None).unwrap();
    let app = laravel::Application::configure()
        .replace_env(Env::default())
        .with_envs([
            ("APP_ENV", "testing"),
            ("APP_DEBUG", "true"),
            ("APP_BASE_PATH", env!("CARGO_MANIFEST_DIR")),
            ("APP_KEY", "base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="),
            ("CACHE_STORE", "memory"),
            ("SESSION_DRIVER", "memory"),
            ("BROADCAST_CONNECTION", "discard"),
            ("QUEUE_CONNECTION", "sync"),
            ("OTEL_SDK_DISABLED", "true"),
            ("DATABASE_URL", database_url.as_str()),
        ])
        .with_services(move |services| {
            services.instance(cfg);
            services.instance(service_cipher);
        })
        .with_routing(|routing, _| {
            routing.api(|route| {
                route.get("/v1/messages", messages::list);
                route.get("/v1/messages/{id}", messages::show);
                route.get("/v1/moderation/verdicts", moderation::verdicts);
            });
        })
        .create();

    let suffix = uuid::Uuid::new_v4().to_string();
    let message_id = format!("extras-{suffix}");
    let channel_id = format!("extras-channel-{suffix}");
    let metadata = json!({
        "channel": { "id": channel_id, "name": "umum", "nsfw": false, "private": false },
        "embeds": [{
            "title": "Promo Spesial",
            "description": "Daftar sekarang",
            "url": "https://judi.example/promo",
            "fields": [{ "name": "Bonus", "value": "Deposit 50rb dapat 100rb", "inline": true }],
            "footer": { "text": "Terbatas hari ini" },
            "color": 16711680
        }],
        "links": ["https://contoh.example/daftar", "https://judi.example/promo"],
        "components": [{ "kind": "button", "label": "Daftar", "url": "https://judi.example/daftar" }],
        "stickers": [{ "id": "600", "name": "ngakak", "url": "https://cdn.discordapp.com/stickers/600.png" }],
        "poll": { "question": "Mau menang berapa?", "answers": [{ "id": "1", "text": "1 juta" }] },
        "reply": { "kind": "reply", "username": "sari", "content": "ada yang tahu situs ini?" },
        "forwarded": [],
        "mentions": { "everyone": false, "users": [{ "id": "u1", "username": "budi" }], "roles": [], "channels": [] },
        "reactions": [{ "emoji": "🔥", "emojiId": null, "animated": false, "count": 3 }],
        "attachments": [{ "id": format!("att-{suffix}"), "filename": "bukti.png", "contentType": "image/png", "url": "https://cdn.discordapp.com/old.png", "width": 640 }],
        "flags": { "pinned": true, "tts": false },
        "suppressedEmbeds": false
    });
    let metadata_str = metadata.to_string();
    let attachment_id = format!("att-{suffix}");
    let created_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    app.scope(async || {
        db::query!(
            "INSERT INTO messages (id, guild_id, channel_id, user_id, username, content, created_at, ai_status, attempts, metadata)
             VALUES ({message_id}, 'fixture-guild', {channel_id}, 'fixture-user', 'promo_bot', 'cek tautan', {created_at}, 'analyzed', 1, {metadata_str})"
        )
        .insert()
        .await
        .unwrap();
        db::query!(
            "INSERT INTO attachments (id, message_id, guild_id, channel_id, user_id, filename, size, type, discord_url, uploaded_url, upload_status, created_at)
             VALUES ({attachment_id}, {message_id}, 'fixture-guild', {channel_id}, 'fixture-user', 'bukti.png', 2048, 'image/png', 'https://cdn.discordapp.com/old.png', 'https://files.example/stable.png', 'uploaded', {created_at})"
        )
        .insert()
        .await
        .unwrap();
        db::query!(
            "INSERT INTO verdicts (message_id, status, reason, analysis, evidence, confidence, categories, flags, action, model, duration_ms, policy_version, created_at)
             VALUES ({message_id}, 'deleted', 'Promosi judi.', 'Embed berisi promo judi.', '[]'::jsonb, 0.93, ARRAY['gambling'], ARRAY['promo'], 'delete_message', 'fixture-model', 1000, 'fixture-policy', {created_at})"
        )
        .insert()
        .await
        .unwrap();
    })
    .await;

    let detail: Value = app.get(format!("/api/v1/messages/{message_id}")).await.json();
    let extras = &detail["extras"];
    assert_eq!(extras["embeds"][0]["title"], "Promo Spesial");
    assert_eq!(extras["embeds"][0]["fields"][0]["value"], "Deposit 50rb dapat 100rb");
    assert_eq!(extras["embeds"][0]["footer"]["text"], "Terbatas hari ini");
    assert_eq!(extras["components"][0]["label"], "Daftar");
    assert_eq!(extras["components"][0]["url"], "https://judi.example/daftar");
    assert_eq!(extras["poll"]["question"], "Mau menang berapa?");
    assert_eq!(extras["reply"]["username"], "sari");
    assert_eq!(extras["stickers"][0]["name"], "ngakak");
    assert_eq!(extras["reactions"][0]["emoji"], "🔥");
    assert_eq!(extras["mentions"]["users"][0]["username"], "budi");
    assert_eq!(extras["flags"]["pinned"], true);
    // The stable uploaded URL replaces the expiring Discord one.
    assert_eq!(extras["attachments"][0]["url"], "https://files.example/stable.png");
    assert_eq!(extras["attachments"][0]["filename"], "bukti.png");
    assert_eq!(extras["attachments"][0]["width"], 640);

    let list: Value = app.get(format!("/api/v1/messages?channelId={channel_id}")).await.json();
    let item = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == message_id)
        .expect("message in its own channel listing");
    assert_eq!(item["extras"]["embeds"][0]["title"], "Promo Spesial");
    assert_eq!(
        item["extras"]["attachments"][0]["url"],
        "https://files.example/stable.png"
    );

    let verdicts: Value = app.get("/api/v1/moderation/verdicts?status=deleted").await.json();
    let verdict = verdicts["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["message_id"] == message_id)
        .expect("verdict in the deleted listing");
    assert_eq!(verdict["extras"]["components"][0]["url"], "https://judi.example/daftar");
    assert_eq!(verdict["extras"]["poll"]["question"], "Mau menang berapa?");

    app.scope(async || {
        db::query!("DELETE FROM messages WHERE id = {message_id}")
            .delete()
            .await
            .unwrap();
    })
    .await;
}
