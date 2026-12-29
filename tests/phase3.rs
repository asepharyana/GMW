use std::collections::HashMap;

use app::ai::chatbot::{tool_catalog, tool_definitions};
use app::config::gmw::GmwConfig;
use app::moderation::eligibility::{
    EligibilityMessage, EligibilityVerdict, holds_exempt_role, is_eligible_for_auto_delete, is_name_implicated,
    is_nickname_only_violation,
};
use app::moderation::enforcer::is_already_deleted_discord_error;
use app::moderation::parser::{
    VerdictAction, VerdictStatus, action_for_categories, merge_analysis_results, parse_batch_response,
};
use app::moderation::vision::media_fingerprint;
use serde_json::json;

#[test]
fn parser_derives_actions_and_handles_partial_defects() {
    assert_eq!(
        action_for_categories(&["offensive_nickname".into()], "deleted"),
        VerdictAction::ResetNickname
    );
    assert_eq!(
        action_for_categories(&["offensive_nickname".into(), "harassment".into()], "deleted"),
        VerdictAction::DeleteMessage
    );
    assert_eq!(
        action_for_categories(&["harassment".into()], "error"),
        VerdictAction::Clean
    );
    assert_eq!(
        action_for_categories(&["offensive_nickname".into()], "clean"),
        VerdictAction::Clean
    );

    let raw = r#"```json
    [
        {"message_id": "m1", "status": "clean", "confidence": 0.9, "categories": [], "analysis": "ok"},
        {"message_id": "m2", "status": "deleted", "confidence": 0.95, "categories": ["offensive_nickname"], "reason": "bad nick", "analysis": "bad nick"}
    ]
    ```"#;
    let parsed = parse_batch_response(raw, &["m1".into(), "m2".into(), "m3".into()]);
    assert!(!parsed.batch_failed);
    assert_eq!(parsed.verdicts.len(), 2);
    assert_eq!(parsed.missing, vec!["m3"]);
    assert_eq!(parsed.verdicts[0].status, VerdictStatus::Clean);
    assert_eq!(parsed.verdicts[1].action, VerdictAction::ResetNickname);
}

#[test]
fn parser_merges_separated_message_and_nickname_lanes() {
    let msgs = parse_batch_response(
        r#"[{"message_id":"m1","status":"clean","confidence":0.9,"categories":[],"analysis":"clean body"}]"#,
        &["m1".into()],
    );
    let nicks = parse_batch_response(
        r#"[{"message_id":"m1","status":"deleted","confidence":0.85,"categories":["offensive_nickname"],"reason":"rude nick","analysis":"rude nick"}]"#,
        &["m1".into()],
    );
    let merged = merge_analysis_results(msgs, nicks);
    assert_eq!(merged.verdicts.len(), 1);
    assert_eq!(merged.verdicts[0].status, VerdictStatus::Deleted);
    assert_eq!(merged.verdicts[0].action, VerdictAction::ResetNickname);
}

/// A nickname-only violation must survive the merge even when the message lane
/// itself reports `deleted` with no categories beyond the name ones.
///
/// Filtering the name categories out of the message lane left `categories`
/// empty, and the merge then treated the message as missing and dropped it: the
/// nickname verdict was discarded and retried until the message went `dead`.
#[test]
fn parser_keeps_nickname_verdict_when_message_lane_is_deleted() {
    let msgs = parse_batch_response(
        r#"[{"message_id":"m1","status":"deleted","confidence":0.9,"categories":["offensive_nickname"],"analysis":"nickname melanggar"}]"#,
        &["m1".into()],
    );
    let nicks = parse_batch_response(
        r#"[{"message_id":"m1","status":"deleted","confidence":0.9,"categories":["offensive_nickname"],"reason":"nick kasar","analysis":"nick kasar"}]"#,
        &["m1".into()],
    );

    let merged = merge_analysis_results(msgs, nicks);

    assert!(
        merged.missing.is_empty(),
        "nickname-only verdict was reported missing: {:?}",
        merged.missing
    );
    assert_eq!(merged.verdicts.len(), 1, "nickname verdict was dropped");
    assert_eq!(merged.verdicts[0].status, VerdictStatus::Deleted);
    assert_eq!(merged.verdicts[0].action, VerdictAction::ResetNickname);
}

/// The missing-message path must still fire for a `deleted` message lane with no
/// categories when the nickname lane did not carry the verdict either.
#[test]
fn parser_still_reports_deleted_message_without_any_category_as_missing() {
    let msgs = parse_batch_response(
        r#"[{"message_id":"m1","status":"deleted","confidence":0.9,"categories":[],"analysis":"dihapus"}]"#,
        &["m1".into()],
    );
    let nicks = parse_batch_response(
        r#"[{"message_id":"m1","status":"clean","confidence":0.9,"categories":[],"analysis":"nick aman"}]"#,
        &["m1".into()],
    );

    let merged = merge_analysis_results(msgs, nicks);

    assert_eq!(merged.missing, vec!["m1".to_string()]);
    assert!(merged.verdicts.is_empty());
}

#[test]
fn parser_requires_explanations_for_clean_and_deleted_decisions() {
    let raw = r#"[
        {"message_id":"clean","status":"clean","confidence":0.99},
        {"message_id":"delete","status":"deleted","confidence":0.99,"reason":"  ","analysis":""},
        {"message_id":"explained","status":"clean","confidence":0.9,"analysis":"Percakapan biasa tentang jadwal bermain; tidak ada ajakan spam atau ancaman."},
        {"message_id":"reason-only","status":"deleted","reason":"Pesan berisi tautan phishing dan permintaan kredensial."}
    ]"#;
    let parsed = parse_batch_response(
        raw,
        &[
            "clean".into(),
            "delete".into(),
            "explained".into(),
            "reason-only".into(),
        ],
    );
    assert!(!parsed.batch_failed);
    for item in &parsed.verdicts[..2] {
        assert_eq!(item.status, VerdictStatus::Error);
        assert_eq!(item.action, VerdictAction::Clean);
        assert!(
            item.per_message_error
                .as_deref()
                .is_some_and(|error| error.contains("Missing explanation"))
        );
        assert_ne!(item.reason.as_deref(), Some("Melanggar aturan server"));
    }
    let explained = &parsed.verdicts[2];
    assert_eq!(explained.status, VerdictStatus::Clean);
    assert_eq!(explained.reason.as_deref(), Some(explained.analysis.as_str()));
    assert!(explained.per_message_error.is_none());
    assert_eq!(parsed.verdicts[3].status, VerdictStatus::Deleted);
    assert_eq!(parsed.verdicts[3].action, VerdictAction::DeleteMessage);
}

#[test]
fn parser_preserves_supplied_reason_and_evidence_without_invention() {
    let raw = r#"[{"message_id":"m1","status":"deleted","reason":"Promosi phishing melalui tautan palsu.","analysis":"Pengirim meminta kredensial pada situs yang meniru Discord.","evidence":["masukkan password Discord"],"categories":["phishing"]}]"#;
    let parsed = parse_batch_response(raw, &["m1".into()]);
    let verdict = &parsed.verdicts[0];
    assert_eq!(
        verdict.reason.as_deref(),
        Some("Promosi phishing melalui tautan palsu.")
    );
    assert_eq!(verdict.evidence, vec!["masukkan password Discord"]);
    assert_eq!(verdict.status, VerdictStatus::Deleted);
}

#[test]
fn parser_accepts_single_object_chaining_verdict_formats() {
    let direct_obj = r#"{"message_id":"m1","status":"clean","confidence":0.94,"analysis":"Diskusi teknis lanjutan dengan user lain."}"#;
    let parsed = parse_batch_response(direct_obj, &["m1".into()]);
    assert!(!parsed.batch_failed);
    assert_eq!(parsed.verdicts.len(), 1);
    assert_eq!(parsed.verdicts[0].status, VerdictStatus::Clean);

    let wrapped_obj = r#"{"verdict":{"message_id":"m2","status":"deleted","categories":["harassment"],"reason":"Makian langsung.","analysis":"Menyerang user sebelumnya."}}"#;
    let parsed_wrapped = parse_batch_response(wrapped_obj, &["m2".into()]);
    assert!(!parsed_wrapped.batch_failed);
    assert_eq!(parsed_wrapped.verdicts.len(), 1);
    assert_eq!(parsed_wrapped.verdicts[0].status, VerdictStatus::Deleted);

    let omitted_id = r#"{"status":"clean","confidence":0.9,"analysis":"Lanjutan obrolan yang aman."}"#;
    let parsed_omitted = parse_batch_response(omitted_id, &["m3".into()]);
    assert!(!parsed_omitted.batch_failed);
    assert_eq!(parsed_omitted.verdicts.len(), 1);
    assert_eq!(parsed_omitted.verdicts[0].message_id, "m3");
}

#[test]
fn parser_extracts_and_encrypts_reasoning_chain() {
    use app::moderation::parser::{decrypt_reasoning_chain, encrypt_reasoning_chain};
    use app::support::crypto::DataCipher;

    let raw = r#"{
        "message_id": "m2",
        "status": "clean",
        "confidence": 0.95,
        "analysis": "Menjawab pertanyaan teknis dari pesan sebelumnya.",
        "reasoningChain": [
            {
                "messageId": "m1",
                "author": "andi",
                "relation": "Topik awal",
                "summary": "User lain menanyakan cara optimasi query PostgreSQL."
            },
            "Langkah ringkas tanpa objek",
            {
                "message_id": "m2",
                "username": "budi",
                "role": "Pesan saat ini → Keputusan",
                "detail": "Pengirim memberi contoh indeks komposit yang aman sehingga diputuskan clean."
            }
        ]
    }"#;
    let parsed = parse_batch_response(raw, &["m2".into()]);
    assert!(!parsed.batch_failed);
    let chain = &parsed.verdicts[0].reasoning_chain;
    assert_eq!(chain.len(), 3);
    assert_eq!(chain[0].message_id.as_deref(), Some("m1"));
    assert_eq!(chain[0].author.as_deref(), Some("andi"));
    assert_eq!(chain[0].relation, "Topik awal");
    assert_eq!(chain[1].summary, "Langkah ringkas tanpa objek");
    assert_eq!(chain[2].message_id.as_deref(), Some("m2"));
    assert_eq!(chain[2].author.as_deref(), Some("budi"));

    let key = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    let cipher = DataCipher::from_env_str(Some(key)).unwrap();
    let encrypted = encrypt_reasoning_chain(&cipher, chain).expect("encrypt chain");
    assert!(encrypted[0].relation.starts_with("enc:v1:"));
    assert!(encrypted[0].summary.starts_with("enc:v1:"));
    let json = serde_json::to_string(&encrypted).unwrap();
    let decrypted = decrypt_reasoning_chain(&cipher, Some(&json));
    assert_eq!(decrypted, *chain);
}

#[test]
fn eligibility_enforces_nickname_only_and_suppressed_embeds_gates() {
    let cfg = GmwConfig::from_env_lookup(|k| {
        HashMap::from([("AUTO_DELETE_EXEMPT_ROLE_IDS", "999")])
            .get(k)
            .map(|v| (*v).to_string())
    })
    .unwrap();

    let clean_body_bad_nick = EligibilityMessage {
        id: "m1".into(),
        guild_id: "g1".into(),
        channel_id: "c1".into(),
        user_id: "u1".into(),
        content: "halo semua".into(),
        edited_content: None,
        metadata: Some(json!({
            "member": { "displayName": "adit cuking", "roles": ["111"] },
            "suppressedEmbeds": false
        })),
    };
    let nick_verdict = EligibilityVerdict {
        status: "deleted".into(),
        confidence: 0.9,
        categories: vec!["offensive_nickname".into()],
        flags: vec![],
        analysis: "nickname kasar".into(),
    };
    assert!(is_nickname_only_violation(&clean_body_bad_nick, &nick_verdict));
    assert!(is_name_implicated(&clean_body_bad_nick, &nick_verdict));
    assert!(!holds_exempt_role(&cfg, &clean_body_bad_nick));

    let suppressed_msg = EligibilityMessage {
        metadata: Some(json!({ "suppressedEmbeds": true, "member": { "roles": ["999"] } })),
        ..clean_body_bad_nick
    };
    let content_verdict = EligibilityVerdict {
        status: "deleted".into(),
        confidence: 0.99,
        categories: vec!["harassment".into()],
        flags: vec![],
        analysis: "toxic".into(),
    };
    assert!(!is_eligible_for_auto_delete(&cfg, &suppressed_msg, &content_verdict));
    assert!(holds_exempt_role(&cfg, &suppressed_msg));
}

#[test]
fn enforcer_discord_errors_and_vision_fingerprint() {
    assert!(is_already_deleted_discord_error("Unknown Message (10008)"));
    assert!(is_already_deleted_discord_error("HTTP 404 Not Found"));
    assert!(!is_already_deleted_discord_error("Missing Access (50001)"));

    let fp1 = media_fingerprint("https://cdn.discordapp.com/a.png");
    let fp2 = media_fingerprint("https://cdn.discordapp.com/a.png");
    let fp3 = media_fingerprint("https://cdn.discordapp.com/b.png");
    assert_eq!(fp1, fp2);
    assert_ne!(fp1, fp3);
    assert_eq!(fp1.len(), 32);
}

#[test]
fn chatbot_tools_and_app_boot_cleanly() {
    assert!(!tool_definitions().is_empty());
    assert!(tool_catalog().contains("get_server_stats"));
    let _app = app::testing::create();
}

#[test]
fn enforcer_nickname_fallbacks_and_permission_guards() {
    use app::moderation::enforcer::{
        display_name_fallbacks, is_permanent_permission_discord_error, parse_offensive_flag,
    };

    let names = display_name_fallbacks(Some("DICKYNSON."), Some("iqbalnetwork"), Some("DICKYNSON."));
    assert_eq!(names, vec!["DICKYNSON.".to_string(), "iqbalnetwork".to_string()]);

    assert_eq!(
        parse_offensive_flag(r#"{"offensive": false, "reason": "true statement"}"#),
        Some(false)
    );
    assert_eq!(parse_offensive_flag(r#"{"is_offensive": "true"}"#), Some(true));
    assert_eq!(parse_offensive_flag("not json"), None);

    assert!(is_permanent_permission_discord_error("Missing Permissions (50013)"));
    assert!(is_permanent_permission_discord_error("50001 Missing Access"));
    assert!(!is_permanent_permission_discord_error("429 Too Many Requests"));
}

#[test]
fn multi_message_sequences_and_split_bypass_guards() {
    use app::moderation::eligibility::{EligibilityMessage, EligibilityVerdict, is_nickname_only_violation};
    use app::moderation::parser::{SPLIT_MESSAGE_BYPASS_FLAG, parse_batch_response};
    use app::moderation::worker::{SequenceMessage, build_multi_message_sequences};
    use serde_json::json;

    let msgs = vec![
        SequenceMessage {
            id: "1".into(),
            channel_id: "ch1".into(),
            thread_id: None,
            author_id: "u1".into(),
            username: "user1".into(),
            content: "k".into(),
            created_at: 1000,
            is_active: false,
        },
        SequenceMessage {
            id: "2".into(),
            channel_id: "ch1".into(),
            thread_id: None,
            author_id: "u1".into(),
            username: "user1".into(),
            content: "o".into(),
            created_at: 2000,
            is_active: false,
        },
        SequenceMessage {
            id: "3".into(),
            channel_id: "ch1".into(),
            thread_id: None,
            author_id: "u1".into(),
            username: "user1".into(),
            content: "n".into(),
            created_at: 3000,
            is_active: true,
        },
        // Cross-author interruption
        SequenceMessage {
            id: "4".into(),
            channel_id: "ch1".into(),
            thread_id: None,
            author_id: "u2".into(),
            username: "user2".into(),
            content: "hi".into(),
            created_at: 4000,
            is_active: false,
        },
        // Stale gap > 120s
        SequenceMessage {
            id: "5".into(),
            channel_id: "ch1".into(),
            thread_id: None,
            author_id: "u1".into(),
            username: "user1".into(),
            content: "t".into(),
            created_at: 200_000,
            is_active: true,
        },
    ];

    let seqs = build_multi_message_sequences(&msgs, 120_000);
    assert_eq!(seqs.len(), 1);
    assert_eq!(seqs[0].joined_compact, "kon");
    assert_eq!(seqs[0].joined_spaced, "k o n");
    assert_eq!(seqs[0].history_message_ids, vec!["1", "2"]);
    assert_eq!(seqs[0].active_message_ids, vec!["3"]);

    let raw = r#"[{"message_id":"3","status":"deleted","categories":["harassment"],"flags":["split_message_bypass"],"confidence":0.95,"reason":"split","related_message_ids":["1","2","3","1"]}]"#;
    let parsed = parse_batch_response(raw, &["3".to_string()]);
    assert_eq!(parsed.verdicts.len(), 1);
    assert_eq!(parsed.verdicts[0].related_message_ids, vec!["1", "2"]);

    let emsg = EligibilityMessage {
        id: "3".into(),
        guild_id: "g1".into(),
        channel_id: "ch1".into(),
        user_id: "u1".into(),
        content: "n".into(),
        edited_content: None,
        metadata: Some(json!({"member": {"displayName": "anjing"}})),
    };
    let everdict = EligibilityVerdict {
        status: "deleted".into(),
        confidence: 0.95,
        categories: vec!["offensive_nickname".into()],
        flags: vec![SPLIT_MESSAGE_BYPASS_FLAG.into()],
        analysis: String::new(),
    };
    assert!(!is_nickname_only_violation(&emsg, &everdict));
}

#[test]
fn welcome_message_and_card_rendering() {
    use app::config::gmw::GmwConfig;
    use app::discord::welcome::{format_welcome_message, render_welcome_card};

    let cfg = GmwConfig::from_env_lookup(|_| None).expect("default config");
    let text = format_welcome_message(&cfg, "348693020817883137", "not.hingness", "not.hingness");
    assert_eq!(
        text,
        "Selamat datang di server discord enggan ngoding <@348693020817883137>!\nJangan lupa baca <#1206214656625217567> dan <#1206572753545601114> dulu ya...!\nSeberapa enggan lo ngoding?"
    );

    let custom_cfg = GmwConfig::from_env_lookup(|k| match k {
        "WELCOME_SECONDARY_CHANNEL_ID" => Some("999888777666555444".to_string()),
        _ => None,
    })
    .expect("custom config");
    let custom_text = format_welcome_message(&custom_cfg, "348693020817883137", "not.hingness", "not.hingness");
    assert_eq!(
        custom_text,
        "Selamat datang di server discord enggan ngoding <@348693020817883137>!\nJangan lupa baca <#1206214656625217567> dan <#999888777666555444> dulu ya...!\nSeberapa enggan lo ngoding?"
    );

    let png = render_welcome_card("NOT.HINGNESS", None).expect("render welcome card");
    assert!(png.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
    let decoded = image::load_from_memory(&png).expect("decode png");
    assert_eq!((decoded.width(), decoded.height()), (1024, 500));
}

#[test]
fn goodbye_message_classification_and_grayscale_card() {
    use std::io::Cursor;

    use app::config::gmw::GmwConfig;
    use app::discord::capture::is_bot_excluded;
    use app::discord::welcome::{
        AuditRemovalAction, MemberRemovalKind, RemovalAuditRecord, classify_member_removal, format_goodbye_message,
        render_bye_card, render_welcome_card,
    };
    use image::{ImageFormat, Rgba, RgbaImage};

    let cfg = GmwConfig::from_env_lookup(|_| None).expect("default config");
    assert_eq!(
        format_goodbye_message(
            &cfg,
            MemberRemovalKind::Left,
            "348693020817883137",
            "not.hingness",
            "Not",
            None
        ),
        "Selamat tinggal <@348693020817883137>! Terima kasih sudah mampir di server discord enggan ngoding."
    );
    assert_eq!(
        format_goodbye_message(
            &cfg,
            MemberRemovalKind::Kicked,
            "348693020817883137",
            "not.hingness",
            "Not",
            None
        ),
        "<@348693020817883137> telah di-kick dari server discord enggan ngoding."
    );
    assert_eq!(
        format_goodbye_message(
            &cfg,
            MemberRemovalKind::Banned,
            "348693020817883137",
            "not.hingness",
            "Not",
            None
        ),
        "<@348693020817883137> telah di-ban dari server discord enggan ngoding."
    );

    let custom_cfg = GmwConfig::from_env_lookup(|k| match k {
        "GOODBYE_CHANNEL_ID" => Some("555666777".to_string()),
        "GOODBYE_BAN_MESSAGE_TEMPLATE" => {
            Some("Bye {username} ({display_name}) {mention}\\nReason: {reason}".to_string())
        }
        _ => None,
    })
    .expect("custom config");
    assert_eq!(
        format_goodbye_message(
            &custom_cfg,
            MemberRemovalKind::Banned,
            "42",
            "spammer",
            "Spam Bot",
            Some("spamming links")
        ),
        "Bye spammer (Spam Bot) <@42>\nReason: spamming links"
    );
    assert!(is_bot_excluded(&custom_cfg, true, "555666777"));

    // Solid red avatar PNG to verify grayscale conversion on BYE card vs color on WELCOME card.
    let mut red_avatar = RgbaImage::new(64, 64);
    for px in red_avatar.pixels_mut() {
        *px = Rgba([255, 0, 0, 255]);
    }
    let mut avatar_png = Vec::new();
    red_avatar
        .write_to(&mut Cursor::new(&mut avatar_png), ImageFormat::Png)
        .expect("encode avatar");

    let bye_png = render_bye_card("NOT.HINGNESS", Some(&avatar_png)).expect("render bye card");
    let welcome_png = render_welcome_card("NOT.HINGNESS", Some(&avatar_png)).expect("render welcome card");
    assert!(bye_png.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
    assert_ne!(bye_png, welcome_png);

    let bye_img = image::load_from_memory(&bye_png).expect("decode bye png").to_rgba8();
    assert_eq!((bye_img.width(), bye_img.height()), (1024, 500));
    for px in bye_img.pixels() {
        assert_eq!(px[0], px[1], "bye card pixel must be grayscale");
        assert_eq!(px[1], px[2], "bye card pixel must be grayscale");
    }

    let welcome_img = image::load_from_memory(&welcome_png)
        .expect("decode welcome png")
        .to_rgba8();
    let center = welcome_img.get_pixel(512, 165);
    assert!(
        center[0] > center[1] && center[0] > center[2],
        "welcome avatar should keep color"
    );

    let now = 1_700_000_000;
    let kick = classify_member_removal(
        &[RemovalAuditRecord {
            target_user_id: Some(123),
            action: AuditRemovalAction::Kick,
            created_at_unix: now - 3,
            reason: Some("rule violation".into()),
        }],
        123,
        now,
    );
    assert_eq!(kick.kind, MemberRemovalKind::Kicked);
    assert_eq!(kick.reason.as_deref(), Some("rule violation"));

    let ban = classify_member_removal(
        &[RemovalAuditRecord {
            target_user_id: Some(123),
            action: AuditRemovalAction::Ban,
            created_at_unix: now - 5,
            reason: Some("scam".into()),
        }],
        123,
        now,
    );
    assert_eq!(ban.kind, MemberRemovalKind::Banned);
    assert_eq!(ban.reason.as_deref(), Some("scam"));

    let stale = classify_member_removal(
        &[RemovalAuditRecord {
            target_user_id: Some(123),
            action: AuditRemovalAction::Kick,
            created_at_unix: now - 30,
            reason: Some("old".into()),
        }],
        123,
        now,
    );
    assert_eq!(stale.kind, MemberRemovalKind::Left);
    assert_eq!(stale.reason, None);

    let different_user = classify_member_removal(
        &[RemovalAuditRecord {
            target_user_id: Some(999),
            action: AuditRemovalAction::Ban,
            created_at_unix: now - 1,
            reason: Some("wrong user".into()),
        }],
        123,
        now,
    );
    assert_eq!(different_user.kind, MemberRemovalKind::Left);

    let other_action = classify_member_removal(
        &[RemovalAuditRecord {
            target_user_id: Some(123),
            action: AuditRemovalAction::Other,
            created_at_unix: now - 1,
            reason: None,
        }],
        123,
        now,
    );
    assert_eq!(other_action.kind, MemberRemovalKind::Left);
}
