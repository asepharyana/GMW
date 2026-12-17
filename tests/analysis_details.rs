//! Run against a disposable database containing database/sql/0000_baseline.sql:
//! GMW_DETAIL_TEST_DATABASE_URL=postgres://... cargo test --test analysis_details
//! This application deliberately replaces the environment and has no bot/tick hooks.
use app::config::gmw::GmwConfig;
use app::http::handlers::{messages, moderation};
use app::moderation::parser::{ReasoningStep, encrypt_reasoning_chain};
use app::support::crypto::DataCipher;
use laravel::config::Env;
use laravel::db;
use laravel::testing::MakesHttpRequests;
use serde_json::{Value, json};

#[tokio::test]
async fn analysis_detail_decrypts_evidence_correlates_audit_and_sanitizes_failures() {
    // Prefer the dedicated fixture database, but fall back to the database the
    // rest of the suite already uses. CI provides `DATABASE_URL` and does not set
    // this variable, so without the fallback the test silently skipped there and
    // the assertions never ran.
    let database_url = match std::env::var("GMW_DETAIL_TEST_DATABASE_URL").or_else(|_| std::env::var("DATABASE_URL")) {
        Ok(url) => url,
        Err(_) => {
            // A skipped test is a green tick over assertions that never ran. That
            // is tolerable on a laptop with no database, but in CI it hides real
            // regressions, so there it must fail.
            assert!(
                std::env::var("CI").is_err(),
                "no database for the detail test: set GMW_DETAIL_TEST_DATABASE_URL or DATABASE_URL"
            );
            eprintln!(
                "Skipped: set GMW_DETAIL_TEST_DATABASE_URL or DATABASE_URL to a disposable \
                 fixture database"
            );
            return;
        }
    };
    let key = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    let cipher = DataCipher::from_env_str(Some(key)).unwrap();
    let service_cipher = cipher.clone();
    let cfg =
        GmwConfig::from_env_lookup(|key| (key == "EXCLUDED_CHANNEL_IDS").then(|| "hidden-channel".into())).unwrap();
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
    let message_id = format!("detail-{suffix}");
    let other_id = format!("other-{suffix}");
    let hidden_id = format!("hidden-{suffix}");
    let content = cipher.encrypt("claim a free prize").expect("encrypt");
    let analysis = cipher
        .encrypt("Tautan hadiah meminta kredensial; cocok dengan pola phishing.")
        .expect("encrypt");
    let reason = cipher.encrypt("Promosi phishing.").expect("encrypt");
    let evidence = serde_json::to_string(
        &cipher
            .encrypt_string_vec(&["claim a free prize".into()])
            .expect("encrypt"),
    )
    .unwrap();
    let chain = serde_json::to_string(
        &encrypt_reasoning_chain(
            &cipher,
            &[
                ReasoningStep {
                    message_id: Some(other_id.clone()),
                    author: Some("fixture-name".into()),
                    relation: "Konteks sebelumnya".into(),
                    summary: "Pesan sebelumnya membahas hadiah gratis.".into(),
                },
                ReasoningStep {
                    message_id: Some(hidden_id.clone()),
                    author: Some("hidden-user".into()),
                    relation: "Hidden".into(),
                    summary: "Referensi lintas channel tidak boleh membocorkan isi.".into(),
                },
                ReasoningStep {
                    message_id: Some(message_id.clone()),
                    author: Some("fixture-name".into()),
                    relation: "Pesan saat ini → Keputusan".into(),
                    summary: "Tautan hadiah meminta kredensial sehingga diputuskan deleted.".into(),
                },
            ],
        )
        .expect("encrypt chain"),
    )
    .unwrap();
    let action_id = format!("action-{suffix}");
    let other_action_id = format!("other-action-{suffix}");
    let secret_error = "API returned 503 at https://private.example?api_key=never-expose-me";
    app.scope(async || {
        for id in [&message_id, &other_id, &hidden_id] {
            let channel = if id == &hidden_id { "hidden-channel" } else { "fixture-channel" };
            db::query!(
                "INSERT INTO messages (id, guild_id, channel_id, user_id, username, content, created_at, ai_status, attempts, ready_for_work_at, last_error)
                 VALUES ({id}, 'fixture-guild', {channel}, 'fixture-user', 'fixture-name', {content}, 1000, 'retry_wait', 2, 5000, {secret_error})"
            ).insert().await.unwrap();
        }
        db::query!(
            "INSERT INTO verdicts (message_id, status, reason, analysis, evidence, reasoning_chain, confidence, categories, flags, action, model, duration_ms, policy_version, created_at)
             VALUES ({message_id}, 'deleted', {reason}, {analysis}, {evidence}::jsonb, {chain}::jsonb, 0.91, ARRAY['phishing'], ARRAY['suspicious_link'], 'delete_message', 'fixture-model', 1280, 'fixture-policy', 2000)"
        ).insert().await.unwrap();
        db::query!(
            "INSERT INTO analysis_attempts (message_id, attempt, outcome, error_message, duration_ms, created_at)
             VALUES ({message_id}, 2, 'llm_error', {secret_error}, 1100, 3000)"
        ).insert().await.unwrap();
        for (id, message) in [(&action_id, &message_id), (&other_action_id, &other_id)] {
            db::query!(
                "INSERT INTO moderation_actions (id, message_id, guild_id, action_type, reason, status, error, created_at)
                 VALUES ({id}, {message}, 'fixture-guild', 'delete_message', 'Promosi phishing.', 'failed', {secret_error}, 4000)"
            ).insert().await.unwrap();
        }
    }).await;

    let response = app.get(format!("/api/v1/messages/{message_id}")).await;
    response.assert_status(200);
    let detail: Value = response.json();
    assert_eq!(
        detail["verdict_analysis"],
        "Tautan hadiah meminta kredensial; cocok dengan pola phishing."
    );
    assert_eq!(detail["verdict_reason"], "Promosi phishing.");
    assert_eq!(detail["verdict_evidence"], json!(["claim a free prize"]));
    assert_eq!(detail["verdict_reasoning_chain"].as_array().unwrap().len(), 3);
    assert_eq!(detail["verdict_reasoning_chain"][0]["relation"], "Konteks sebelumnya");
    assert_eq!(
        detail["verdict_reasoning_chain"][0]["content_excerpt"],
        "claim a free prize"
    );
    assert_eq!(detail["verdict_reasoning_chain"][0]["is_current"], false);
    assert!(detail["verdict_reasoning_chain"][1]["content_excerpt"].is_null());
    assert_eq!(detail["verdict_reasoning_chain"][2]["is_current"], true);
    assert_eq!(detail["verdict_categories"], json!(["phishing"]));
    assert_eq!(detail["verdict_flags"], json!(["suspicious_link"]));
    assert_eq!(detail["verdict_action"], "delete_message");
    assert_eq!(detail["verdict_model"], "fixture-model");
    assert_eq!(detail["verdict_duration_ms"], 1280);
    assert_eq!(detail["verdict_policy_version"], "fixture-policy");
    assert_eq!(detail["attempts"], 2);
    assert_eq!(detail["next_attempt_at"], 5000);
    assert_eq!(detail["analysis_attempts"].as_array().unwrap().len(), 1);
    assert_eq!(detail["analysis_attempts"][0]["outcome"], "llm_error");
    assert_eq!(detail["actions"].as_array().unwrap().len(), 1);
    assert_eq!(detail["actions"][0]["id"], action_id);
    assert_eq!(detail["actions"][0]["status"], "failed");
    assert!(detail["actions"][0]["executed_at"].is_null());
    assert!(!detail.to_string().contains("never-expose-me"));
    assert!(!detail.to_string().contains("private.example"));
    assert!(!detail.to_string().contains("enc:v1:"));

    // Scope the list to the fixture's own channel. The list is ordered by
    // `created_at DESC` with a fixed limit, so any unrelated row with a later
    // timestamp pushes this one out of the window and the test fails for a reason
    // that has nothing to do with what it is checking.
    let list = app.get("/api/v1/messages?channelId=fixture-channel").await;
    list.assert_status(200);
    let list: Value = list.json();
    let summary = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == message_id)
        .unwrap_or_else(|| {
            panic!(
                "message {message_id} missing from its own channel listing: {}",
                list["items"]
            )
        });
    assert_eq!(summary["verdict_analysis"], detail["verdict_analysis"]);
    assert_eq!(summary["verdict_reason"], detail["verdict_reason"]);
    assert_eq!(summary["verdict_action"], "delete_message");
    // Filter by the fixture's own status for the same reason as the message list:
    // an unfiltered `created_at DESC` window can be filled by unrelated rows.
    let verdicts = app.get("/api/v1/moderation/verdicts?status=deleted").await;
    verdicts.assert_status(200);
    let verdicts: Value = verdicts.json();
    let verdict = verdicts["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["message_id"] == message_id)
        .unwrap_or_else(|| {
            panic!(
                "verdict for {message_id} missing from the deleted listing: {}",
                verdicts["items"]
            )
        });
    assert_eq!(verdict["analysis"], detail["verdict_analysis"]);
    assert_eq!(verdict["reason"], detail["verdict_reason"]);
    assert_eq!(verdict["ai_status"], "retry_wait");
    app.get(format!("/api/v1/messages/{hidden_id}"))
        .await
        .assert_status(404);
    app.get(format!("/api/v1/messages/missing-{suffix}"))
        .await
        .assert_status(404);

    app.scope(async || {
        for id in [&message_id, &other_id, &hidden_id] {
            db::query!("DELETE FROM moderation_actions WHERE message_id = {id}")
                .delete()
                .await
                .unwrap();
            db::query!("DELETE FROM messages WHERE id = {id}")
                .delete()
                .await
                .unwrap();
        }
    })
    .await;
}
