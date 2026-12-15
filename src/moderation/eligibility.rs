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

/// Everything the "never analyse this message" decision depends on.
///
/// The capture path evaluates this at insert/edit time so a message that will
/// never be judged is stored as `skipped` from its first write. It used to be
/// inserted `pending` and only flipped by the worker a poll later — and the
/// `message_created` broadcast in between made the message flash on the
/// dashboard as "menunggu keputusan" before it disappeared.
#[derive(Debug, Clone, Copy)]
pub struct SkipAnalysisContext<'a> {
    pub channel_id: &'a str,
    pub thread_id: Option<&'a str>,
    pub author_id: &'a str,
    pub is_nsfw: bool,
    pub is_private: bool,
}

pub fn should_skip_analysis(cfg: &GmwConfig, ctx: &SkipAnalysisContext<'_>) -> bool {
    ctx.is_nsfw
        || ctx.is_private
        || cfg.ai_skip_analysis_channel_ids.contains(ctx.channel_id)
        || ctx
            .thread_id
            .is_some_and(|tid| cfg.ai_skip_analysis_thread_ids.contains(tid))
        || cfg.ai_skip_analysis_user_ids.contains(ctx.author_id)
}

/// The `ai_status` a captured or edited message must start in.
pub fn capture_ai_status(cfg: &GmwConfig, ctx: &SkipAnalysisContext<'_>) -> &'static str {
    if should_skip_analysis(cfg, ctx) {
        "skipped"
    } else {
        "pending"
    }
}

/// Reads `(nsfw, private)` from a stored metadata document's `channel` object.
pub fn channel_skip_flags(metadata: Option<&Value>) -> (bool, bool) {
    let flag = |key: &str| {
        metadata
            .and_then(|m| m.get("channel"))
            .and_then(|c| c.get(key))
            .and_then(Value::as_bool)
            .unwrap_or(false)
    };
    (flag("nsfw"), flag("private"))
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
