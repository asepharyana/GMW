use std::collections::HashMap;

use laravel::testing::MakesHttpRequests;

use app::config::gmw::GmwConfig;
use app::discord::capture::{is_bot_excluded, should_capture_location};
use app::discord::health::GatewayHealthTracker;
use app::discord::metadata::embed_evidence_signature;
use app::support::cursor::{decode_cursor, encode_cursor};
use app::support::lenient_json::extract_lenient_json;
use app::support::local_time::{local_day, local_hour};
use serde_json::json;
use serenity::all::GuildId;

#[test]
fn config_validates_lease_timeout_and_mutation_token() {
    let base: HashMap<&str, &str> = HashMap::from([
        ("MONITOR_GUILD_ID", "123456"),
        ("AI_ANALYSIS_MAX_BATCH_SIZE", "25"),
        ("AI_LLM_MEDIA_MAX_CONCURRENT", "4"),
        ("AI_LLM_VISION_ANALYSIS_TIMEOUT_MS", "120000"),
        ("AI_ANALYSIS_LLM_TIMEOUT_MS", "90000"),
    ]);

    // Default lease 1_500_000 > worst_case (7 * 120_000 + 90_000 = 930_000) -> OK
    let cfg = GmwConfig::from_env_lookup(|k| base.get(k).map(|v| (*v).to_string())).expect("valid config");
    assert_eq!(cfg.effective_monitor_guild_ids, vec!["123456"]);

    // Lease too short -> Err
    let mut short_lease = base.clone();
    short_lease.insert("AI_ANALYSIS_PROCESSING_TIMEOUT_MS", "930000");
    assert!(GmwConfig::from_env_lookup(|k| short_lease.get(k).map(|v| (*v).to_string())).is_err());

    // Production without MUTATION_TOKEN -> Err
    let mut prod_no_token = base.clone();
    prod_no_token.insert("NODE_ENV", "production");
    prod_no_token.insert("MUTATION_TOKEN", "short");
    assert!(GmwConfig::from_env_lookup(|k| prod_no_token.get(k).map(|v| (*v).to_string())).is_err());

    // Production with a valid MUTATION_TOKEN but no DATA_ENCRYPTION_KEY -> Err:
    // the app must not boot healthy while storing message data in plaintext.
    prod_no_token.insert("MUTATION_TOKEN", "0123456789abcdef");
    assert!(GmwConfig::from_env_lookup(|k| prod_no_token.get(k).map(|v| (*v).to_string())).is_err());

    // Production with both secrets but no AI_LLM_API_KEY -> Err: without it the
    // moderation worker returns early and the queue is never judged.
    prod_no_token.insert(
        "DATA_ENCRYPTION_KEY",
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    assert!(GmwConfig::from_env_lookup(|k| prod_no_token.get(k).map(|v| (*v).to_string())).is_err());

    // Production with all three present -> OK
    prod_no_token.insert("AI_LLM_API_KEY", "sk-test");
    assert!(GmwConfig::from_env_lookup(|k| prod_no_token.get(k).map(|v| (*v).to_string())).is_ok());
}

#[test]
fn cursor_round_trip_and_invalid_inputs() {
    let encoded = encode_cursor(1_700_000_000_123, "msg_999");
    let decoded = decode_cursor(&encoded).expect("valid cursor");
    assert_eq!(decoded.created_at, 1_700_000_000_123);
    assert_eq!(decoded.id, "msg_999");

    assert!(decode_cursor("").is_none());
    assert!(decode_cursor("not-base64!!!").is_none());
}

#[test]
fn lenient_json_extracts_fenced_and_trailing_comma_payloads() {
    assert_eq!(extract_lenient_json(r#"{"ok":true}"#), Some(json!({"ok": true})));

    let fenced = "Here is the result:\n```json\n{\"status\": \"clean\", \"score\": 0.1,}\n```\nDone.";
    assert_eq!(
        extract_lenient_json(fenced),
        Some(json!({"status": "clean", "score": 0.1}))
    );

    assert!(extract_lenient_json("no json here").is_none());

    // Prose before the payload may contain brackets of its own.
    let with_citation = "Lihat [1] untuk detail: {\"status\": \"clean\", \"score\": 0.2}";
    assert_eq!(
        extract_lenient_json(with_citation),
        Some(json!({"status": "clean", "score": 0.2}))
    );
}

#[test]
fn local_time_formats_day_and_hour() {
    let day = local_day(1_700_000_000_000);
    assert_eq!(day.len(), 10);
    assert_eq!(&day[4..5], "-");
    assert_eq!(&day[7..8], "-");
    assert!(local_hour(1_700_000_000_000) < 24);
}

#[test]
fn capture_filters_and_embed_signature() {
    let map: HashMap<&str, &str> = HashMap::from([
        ("MONITOR_GUILD_ID", "100"),
        ("EXCLUDED_CHANNEL_IDS", "200"),
        ("EXCLUDED_THREAD_IDS", "300"),
        ("BOT_EXCLUDED_CHANNEL_IDS", "400"),
    ]);
    let cfg = GmwConfig::from_env_lookup(|k| map.get(k).map(|v| (*v).to_string())).unwrap();

    assert!(should_capture_location(&cfg, Some(GuildId::new(100)), "101", None));
    assert!(!should_capture_location(&cfg, Some(GuildId::new(999)), "101", None));
    assert!(!should_capture_location(&cfg, Some(GuildId::new(100)), "200", None));
    assert!(!should_capture_location(
        &cfg,
        Some(GuildId::new(100)),
        "101",
        Some("300")
    ));
    assert!(!should_capture_location(&cfg, None, "101", None));

    assert!(is_bot_excluded(&cfg, true, "400"));
    assert!(!is_bot_excluded(&cfg, false, "400"));
    assert!(!is_bot_excluded(&cfg, true, "101"));

    let sig1 = embed_evidence_signature(&[json!({"title": "A", "description": "B", "url": "https://x"})]);
    let sig2 = embed_evidence_signature(&[json!({"title": "A", "description": "C", "url": "https://x"})]);
    assert_ne!(sig1, sig2);
}

#[test]
fn capture_skip_status_is_decided_at_insert_time() {
    use app::moderation::eligibility::{SkipAnalysisContext, capture_ai_status, channel_skip_flags};

    let cfg = GmwConfig::from_env_lookup(|k| {
        HashMap::from([
            ("AI_SKIP_ANALYSIS_CHANNEL_IDS", "skip-chan"),
            ("AI_SKIP_ANALYSIS_THREAD_IDS", "skip-thread"),
            ("AI_SKIP_ANALYSIS_USER_IDS", "skip-user"),
        ])
        .get(k)
        .map(|v| (*v).to_string())
    })
    .unwrap();

    let base = SkipAnalysisContext {
        channel_id: "normal",
        thread_id: None,
        author_id: "normal-user",
        is_nsfw: false,
        is_private: false,
    };
    // A message that will never be judged is born `skipped`, so it is never
    // stored `pending` and never flashes on the dashboard as "menunggu".
    assert_eq!(capture_ai_status(&cfg, &base), "pending");
    assert_eq!(
        capture_ai_status(
            &cfg,
            &SkipAnalysisContext {
                is_private: true,
                ..base
            }
        ),
        "skipped"
    );
    assert_eq!(
        capture_ai_status(&cfg, &SkipAnalysisContext { is_nsfw: true, ..base }),
        "skipped"
    );
    assert_eq!(
        capture_ai_status(
            &cfg,
            &SkipAnalysisContext {
                channel_id: "skip-chan",
                ..base
            }
        ),
        "skipped"
    );
    assert_eq!(
        capture_ai_status(
            &cfg,
            &SkipAnalysisContext {
                thread_id: Some("skip-thread"),
                ..base
            }
        ),
        "skipped"
    );
    assert_eq!(
        capture_ai_status(
            &cfg,
            &SkipAnalysisContext {
                author_id: "skip-user",
                ..base
            }
        ),
        "skipped"
    );

    assert_eq!(
        channel_skip_flags(Some(&json!({
            "channel": { "nsfw": false, "private": true }
        }))),
        (false, true)
    );
    assert_eq!(
        channel_skip_flags(Some(&json!({ "channel": { "nsfw": true, "private": false } }))),
        (true, false)
    );
    // Absent/garbage metadata degrades to "not skipped by channel", never to
    // "private" (which would silently drop a message from moderation).
    assert_eq!(channel_skip_flags(None), (false, false));
    assert_eq!(channel_skip_flags(Some(&json!({}))), (false, false));
    assert_eq!(channel_skip_flags(Some(&json!("garbage"))), (false, false));
}

#[tokio::test]
async fn gateway_health_tracker_transitions() {
    let tracker = GatewayHealthTracker::new(vec!["100".to_string()]);
    let initial = tracker.snapshot().await;
    assert!(!initial.ever_ready);
    assert!(!initial.connected);
    assert!(initial.down_since.is_some());

    tracker.mark_packet().await;
    tracker.mark_ready().await;
    let ready = tracker.snapshot().await;
    assert!(ready.ever_ready);
    assert!(ready.connected);
    assert!(ready.ready_since.is_some());
    assert!(ready.down_since.is_none());
    assert!(ready.last_packet_ago_ms.is_some());

    tracker.mark_disconnected(4004, "auth failed".to_string()).await;
    tracker.mark_invalidated().await;
    let inv = tracker.snapshot().await;
    assert!(inv.ever_ready);
    assert!(!inv.connected);
    assert!(inv.invalidated);
    assert_eq!(inv.last_disconnect.unwrap().code, 4004);
}

#[tokio::test]
async fn infra_http_endpoints_respond_correctly() {
    let app = app::testing::create();

    let status_res = app.get("/api/discord/status").await;
    status_res.assert_status(200);
    status_res.assert_header("cache-control", "no-store");
    let body: serde_json::Value = status_res.json();
    assert_eq!(body["everReady"], false);
    assert_eq!(body["connected"], false);

    let metrics_res = app.get("/api/metrics").await;
    metrics_res.assert_status(200);
    metrics_res.assert_header("cache-control", "no-store");
    let text = metrics_res.text();
    assert!(text.contains("bete_messages_captured_total"));
}

#[test]
fn data_cipher_aes256_gcm_round_trip() {
    use app::support::crypto::{DataCipher, ENC_PREFIX};

    let key_hex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    let cipher = DataCipher::from_env_str(Some(key_hex)).expect("valid 256-bit key");
    assert!(cipher.is_enabled());

    let plain = "halo dunia 🌍 test enkripsi AES-256-GCM";
    let enc1 = cipher.encrypt(plain).expect("encrypt");
    let enc2 = cipher.encrypt(plain).expect("encrypt");
    assert!(enc1.starts_with(ENC_PREFIX));
    assert!(enc2.starts_with(ENC_PREFIX));
    assert_ne!(enc1, enc2); // unique random 96-bit nonce per encryption
    assert_eq!(cipher.decrypt(&enc1), plain);
    assert_eq!(cipher.decrypt(&enc2), plain);

    // Idempotent encrypt & backward-compatible plaintext decrypt
    assert_eq!(cipher.encrypt(&enc1).expect("encrypt"), enc1);
    assert_eq!(cipher.decrypt("legacy plaintext"), "legacy plaintext");
    assert_eq!(cipher.encrypt("").expect("encrypt"), "");

    let vec_enc = cipher
        .encrypt_string_vec(&["a".to_string(), "b".to_string()])
        .expect("encrypt");
    assert!(vec_enc[0].starts_with(ENC_PREFIX));
    assert_eq!(
        cipher.decrypt_string_vec(vec_enc),
        vec!["a".to_string(), "b".to_string()]
    );
}

#[test]
fn private_channels_deny_everyone_view_channel() {
    use app::discord::metadata::{channel_hidden_from_everyone, everyone_can_view};
    use serenity::all::{PermissionOverwrite, PermissionOverwriteType, Permissions, RoleId, UserId};

    let everyone = RoleId::new(100);
    let base = Permissions::VIEW_CHANNEL | Permissions::SEND_MESSAGES;
    let allow_all = vec![PermissionOverwrite {
        allow: Permissions::VIEW_CHANNEL,
        deny: Permissions::empty(),
        kind: PermissionOverwriteType::Role(everyone),
    }];
    let deny_view = vec![PermissionOverwrite {
        allow: Permissions::empty(),
        deny: Permissions::VIEW_CHANNEL,
        kind: PermissionOverwriteType::Role(everyone),
    }];
    let member_deny = vec![PermissionOverwrite {
        allow: Permissions::empty(),
        deny: Permissions::VIEW_CHANNEL,
        kind: PermissionOverwriteType::Member(UserId::new(200)),
    }];

    assert!(!channel_hidden_from_everyone(
        serenity::all::ChannelType::Text,
        base,
        &[allow_all.as_slice()],
        everyone
    ));
    assert!(channel_hidden_from_everyone(
        serenity::all::ChannelType::Text,
        base,
        &[deny_view.as_slice()],
        everyone
    ));
    // A category-level deny applies to a child channel with no overwrite of its own.
    assert!(channel_hidden_from_everyone(
        serenity::all::ChannelType::Text,
        base,
        &[deny_view.as_slice(), &[]],
        everyone
    ));
    // A channel-level allow re-enables view for @everyone under a hidden category.
    assert!(!channel_hidden_from_everyone(
        serenity::all::ChannelType::Text,
        base,
        &[deny_view.as_slice(), allow_all.as_slice()],
        everyone
    ));
    // A member overwrite is not an @everyone default permission.
    assert!(!channel_hidden_from_everyone(
        serenity::all::ChannelType::Text,
        base,
        &[member_deny.as_slice()],
        everyone
    ));
    // Private threads are always hidden from @everyone.
    assert!(channel_hidden_from_everyone(
        serenity::all::ChannelType::PrivateThread,
        base,
        &[allow_all.as_slice()],
        everyone
    ));
    assert!(!everyone_can_view(base, &[deny_view.as_slice()], everyone));
}
