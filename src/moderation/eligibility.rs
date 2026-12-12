use serde_json::Value;

use crate::config::gmw::GmwConfig;
use crate::moderation::parser::{SPLIT_MESSAGE_BYPASS_FLAG, VerdictAction, action_for_categories};

const NICKNAME_FLAGS: &[&str] = &["offensive_username", "offensive_nickname"];
const INSULT_TERMS: &[&str] = &[
    "anjing",
    "babi",
    "bangsat",
    "cuking",
    "goblok",
    "idiot",
    "jancok",
    "kampret",
    "kontol",
    "kret",
    "memek",
    "mulin",
    "tenggelam",
    "tolol",
];

#[derive(Debug, Clone)]
pub struct EligibilityMessage {
    pub id: String,
    pub guild_id: String,
    pub channel_id: String,
    pub user_id: String,
    pub content: String,
    pub edited_content: Option<String>,
    pub metadata: Option<Value>,
}

#[derive(Debug, Clone)]
pub struct EligibilityVerdict {
    pub status: String,
    pub confidence: f64,
    pub categories: Vec<String>,
    pub flags: Vec<String>,
    pub analysis: String,
}

pub fn effective_categories(verdict: &EligibilityVerdict) -> Vec<String> {
    if !verdict.categories.is_empty() {
        return verdict.categories.clone();
    }
    verdict.flags.clone()
}

pub fn holds_exempt_role(cfg: &GmwConfig, msg: &EligibilityMessage) -> bool {
    let Some(roles) = msg
        .metadata
        .as_ref()
        .and_then(|m| m.pointer("/member/roles"))
        .and_then(Value::as_array)
    else {
        return false;
    };
    roles
        .iter()
        .filter_map(Value::as_str)
        .any(|r| cfg.auto_delete_exempt_role_ids.contains(r))
}

pub fn has_suppressed_embeds(msg: &EligibilityMessage) -> bool {
    msg.metadata
        .as_ref()
        .and_then(|m| m.get("suppressedEmbeds"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn body_carries_insult(msg: &EligibilityMessage) -> bool {
    let body = msg.edited_content.as_deref().unwrap_or(&msg.content).to_lowercase();
    INSULT_TERMS.iter().any(|term| body.contains(term))
}

fn nickname_carries_insult(msg: &EligibilityMessage) -> bool {
    let Some(nick) = msg
        .metadata
        .as_ref()
        .and_then(|m| m.pointer("/member/displayName"))
        .and_then(Value::as_str)
    else {
        return false;
    };
    let lower = nick.to_lowercase();
    INSULT_TERMS.iter().any(|term| lower.contains(term))
}

pub fn is_nickname_only_violation(msg: &EligibilityMessage, verdict: &EligibilityVerdict) -> bool {
    if verdict.flags.iter().any(|f| f == SPLIT_MESSAGE_BYPASS_FLAG) {
        return false;
    }
    let cats = effective_categories(verdict);
    if action_for_categories(&cats, &verdict.status) == VerdictAction::ResetNickname && !body_carries_insult(msg) {
        return true;
    }

    if nickname_carries_insult(msg) && !body_carries_insult(msg) {
        return true;
    }

    false
}

pub fn is_name_implicated(msg: &EligibilityMessage, verdict: &EligibilityVerdict) -> bool {
    let cats = effective_categories(verdict);
    if cats.iter().any(|c| NICKNAME_FLAGS.contains(&c.as_str())) {
        return true;
    }
    nickname_carries_insult(msg)
}

pub fn is_eligible_for_auto_delete(cfg: &GmwConfig, msg: &EligibilityMessage, verdict: &EligibilityVerdict) -> bool {
    if verdict.status != "deleted" {
        return false;
    }
    if has_suppressed_embeds(msg) {
        return false;
    }
    if verdict.confidence < cfg.auto_delete_min_confidence {
        return false;
    }
    if cfg.auto_delete_excluded_channel_ids.contains(&msg.channel_id) {
        return false;
    }
    if cfg.auto_delete_excluded_user_ids.contains(&msg.user_id) {
        return false;
    }

    if !cfg.auto_delete_allowed_categories.is_empty() {
        let cats = effective_categories(verdict);
        if !cats.iter().any(|c| cfg.auto_delete_allowed_categories.contains(c)) {
            return false;
        }
    }

    true
}
