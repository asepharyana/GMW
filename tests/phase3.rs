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
