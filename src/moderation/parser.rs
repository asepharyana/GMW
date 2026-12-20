use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::moderation::policy::POLICY_VERSION;
use crate::support::crypto::{CryptoError, DataCipher};
use crate::support::lenient_json::extract_lenient_json;

pub const SEPARATED_ANALYSIS_FLAG: &str = "analysis_separated";
pub const SPLIT_MESSAGE_BYPASS_FLAG: &str = "split_message_bypass";
pub const NAME_ONLY_CATEGORIES: &[&str] = &["offensive_nickname", "offensive_username"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerdictAction {
    Clean,
    DeleteMessage,
    ResetNickname,
}

impl VerdictAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Clean => "clean",
            Self::DeleteMessage => "delete_message",
            Self::ResetNickname => "reset_nickname",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerdictStatus {
    Clean,
    Deleted,
    Error,
}

impl VerdictStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Clean => "clean",
            Self::Deleted => "deleted",
            Self::Error => "error",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReasoningStep {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default)]
    pub relation: String,
    #[serde(default)]
    pub summary: String,
}

#[derive(Debug, Clone)]
pub struct ParsedVerdict {
    pub message_id: String,
    pub status: VerdictStatus,
    pub action: VerdictAction,
    pub reason: Option<String>,
    pub flags: Vec<String>,
    pub categories: Vec<String>,
    pub confidence: f64,
    pub score: f64,
    pub analysis: String,
    pub evidence: Vec<String>,
    pub reasoning_chain: Vec<ReasoningStep>,
    pub related_message_ids: Vec<String>,
    pub policy_version: String,
    pub per_message_error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ParseBatchResult {
    pub verdicts: Vec<ParsedVerdict>,
    pub missing: Vec<String>,
    pub batch_failed: bool,
    pub batch_error: Option<String>,
}

pub fn action_for_categories(categories: &[String], status: &str) -> VerdictAction {
    if status != "deleted" {
        return VerdictAction::Clean;
    }
    let non_empty: Vec<&str> = categories.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect();

    if !non_empty.is_empty() && non_empty.iter().all(|cat| NAME_ONLY_CATEGORIES.contains(cat)) {
        VerdictAction::ResetNickname
    } else {
        VerdictAction::DeleteMessage
    }
}

pub fn parse_batch_response(raw: &str, expected_ids: &[String]) -> ParseBatchResult {
    let Some(json_val) = extract_lenient_json(raw) else {
        return ParseBatchResult {
            verdicts: Vec::new(),
            missing: expected_ids.to_vec(),
            batch_failed: true,
            batch_error: Some("Model response is not valid JSON".to_string()),
        };
    };

    let items = if let Some(arr) = json_val.as_array() {
        arr.clone()
    } else if let Some(arr) = json_val.get("verdicts").and_then(Value::as_array) {
        arr.clone()
    } else if let Some(obj) = json_val.get("verdict").filter(|v| v.is_object()) {
        vec![obj.clone()]
    } else if json_val.is_object()
        && (json_val.get("message_id").is_some()
            || json_val.get("messageId").is_some()
            || (expected_ids.len() == 1 && json_val.get("status").is_some()))
    {
        let mut obj = json_val.clone();
        if expected_ids.len() == 1
            && obj.get("message_id").is_none()
            && obj.get("messageId").is_none()
            && let Some(map) = obj.as_object_mut()
        {
            map.insert("message_id".to_string(), Value::String(expected_ids[0].clone()));
        }
        vec![obj]
    } else {
        return ParseBatchResult {
            verdicts: Vec::new(),
            missing: expected_ids.to_vec(),
            batch_failed: true,
            batch_error: Some("Model JSON has no verdicts array".to_string()),
        };
    };

    let expected_set: HashSet<&str> = expected_ids.iter().map(String::as_str).collect();
    let mut seen = HashSet::new();
    let mut verdicts = Vec::new();

    for item in items {
        let Some(msg_id) = item
            .get("message_id")
            .or_else(|| item.get("messageId"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        if !expected_set.contains(msg_id) || !seen.insert(msg_id.to_string()) {
            continue;
        }

        let raw_status = item
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("error")
            .trim()
            .to_lowercase();

        let mut status = match raw_status.as_str() {
            "clean" => VerdictStatus::Clean,
            "deleted" => VerdictStatus::Deleted,
            _ => VerdictStatus::Error,
        };

        let categories = normalize_categories(extract_string_array(item.get("categories")));
        let flags = normalize_categories(extract_string_array(item.get("flags")));
        let effective = if !categories.is_empty() { &categories } else { &flags };

        let confidence = item
            .get("confidence")
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            .clamp(0.0, 1.0);
        let score = item
            .get("score")
            .and_then(Value::as_f64)
            .unwrap_or(confidence)
            .clamp(0.0, 1.0);

        let analysis = item
            .get("analysis")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let mut reason = item
            .get("reason")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .or_else(|| (!analysis.is_empty()).then(|| analysis.clone()));
        let per_message_error = if status != VerdictStatus::Error && reason.is_none() {
            status = VerdictStatus::Error;
            reason = Some("Hasil analisis belum menyertakan alasan keputusan; analisis perlu diulang.".to_string());
            Some("Missing explanation in model verdict".to_string())
        } else if status == VerdictStatus::Error {
            let error = if raw_status == "error" {
                "Model returned an analysis error"
            } else {
                "Invalid or missing verdict status"
            };
            if reason.is_none() {
                reason = Some("Hasil analisis tidak valid; keputusan belum dapat digunakan.".to_string());
            }
            Some(error.to_string())
        } else {
            None
        };
        let action = action_for_categories(effective, status.as_str());

        let evidence = extract_string_array(item.get("evidence"));
        let reasoning_chain =
            extract_reasoning_chain(item.get("reasoning_chain").or_else(|| item.get("reasoningChain")));
        let mut related_seen = HashSet::new();
        let related_message_ids: Vec<String> = extract_string_array(
            item.get("related_message_ids")
                .or_else(|| item.get("relatedMessageIds")),
        )
        .into_iter()
        .filter(|id| id != msg_id && related_seen.insert(id.clone()))
        .collect();

        verdicts.push(ParsedVerdict {
            message_id: msg_id.to_string(),
            status,
            action,
            reason,
            flags,
            categories,
            confidence,
            score,
            analysis,
            evidence,
            reasoning_chain,
            related_message_ids,
            policy_version: POLICY_VERSION.to_string(),
            per_message_error,
        });
    }

    let missing: Vec<String> = expected_ids
        .iter()
        .filter(|id| !seen.contains(id.as_str()))
        .cloned()
        .collect();

    ParseBatchResult {
        verdicts,
        missing,
        batch_failed: false,
        batch_error: None,
    }
}

pub fn merge_analysis_results(messages: ParseBatchResult, nicknames: ParseBatchResult) -> ParseBatchResult {
    let names_by_id: HashMap<String, ParsedVerdict> = nicknames
        .verdicts
        .into_iter()
        .map(|v| (v.message_id.clone(), v))
        .collect();
    let mut missing: HashSet<String> = messages.missing.into_iter().chain(nicknames.missing).collect();
    let mut verdicts = Vec::new();

    for message in messages.verdicts {
        let Some(nickname) = names_by_id.get(&message.message_id) else {
            missing.insert(message.message_id);
            continue;
        };
        if missing.contains(&message.message_id) {
            continue;
        }
        if message.status == VerdictStatus::Error || nickname.status == VerdictStatus::Error {
            verdicts.push(if message.status == VerdictStatus::Error {
                message
            } else {
                nickname.clone()
            });
            continue;
        }

        let name_deleted = nickname.status == VerdictStatus::Deleted;
        let message_deleted = message.status == VerdictStatus::Deleted;

        let mut categories: Vec<String> = message
            .categories
            .iter()
            .filter(|c| !NAME_ONLY_CATEGORIES.contains(&c.as_str()))
            .cloned()
            .collect();

        // A `deleted` message with no real categories used to be dropped here,
        // but "deleted" can also come from a nickname-only violation: filtering
        // out the name categories leaves `categories` empty and the verdict was
        // discarded as missing, then retried until the message died. Only treat
        // it as missing when the nickname did not carry the verdict either.
        if message_deleted && categories.is_empty() && !name_deleted {
            missing.insert(message.message_id);
            continue;
        }

        if name_deleted {
            categories.push("offensive_nickname".to_string());
        }

        let status = if message_deleted || name_deleted {
            VerdictStatus::Deleted
        } else {
            VerdictStatus::Clean
        };
        let action = action_for_categories(&categories, status.as_str());

        let mut flags: Vec<String> = message
            .flags
            .iter()
            .filter(|f| !NAME_ONLY_CATEGORIES.contains(&f.as_str()) && !f.starts_with("analysis_"))
            .cloned()
            .collect();
        if name_deleted {
            flags.push("offensive_nickname".to_string());
        }
        flags.push(SEPARATED_ANALYSIS_FLAG.to_string());

        let primary = if message_deleted {
            &message
        } else if name_deleted {
            nickname
        } else {
            &message
        };

        verdicts.push(ParsedVerdict {
            message_id: message.message_id.clone(),
            status,
            action,
            reason: primary.reason.clone(),
            flags,
            categories,
            confidence: primary.confidence,
            score: primary.score,
            analysis: format!("Pesan: {}\nNickname: {}", message.analysis, nickname.analysis),
            evidence: primary.evidence.clone(),
            reasoning_chain: primary.reasoning_chain.clone(),
            related_message_ids: message.related_message_ids.clone(),
            policy_version: primary.policy_version.clone(),
            per_message_error: None,
        });
    }

    ParseBatchResult {
        verdicts,
        missing: missing.into_iter().collect(),
        batch_failed: messages.batch_failed || nicknames.batch_failed,
        batch_error: messages.batch_error.or(nicknames.batch_error),
    }
}

pub fn normalize_category(raw: &str) -> Option<String> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    let canonical = match lower.as_str() {
        "sikap & penghormatan"
        | "offensive_language"
        | "offensive"
        | "vulgar"
        | "profanity"
        | "kata kasar"
        | "kata_kasar"
        | "umpatan"
        | "vulgar_language"
        | "vulgar_word"
        | "vulgarity" => "profanity",
        "konflik & provokasi" | "harrasment" | "harassment" | "hinaan" | "pelecehan" => "harassment",
        "hate_speech" | "hatespeech" => "hate_speech",
        "konten eksplisit, nsfw, kekerasan & sara"
        | "nsfw"
        | "konten_sensitif"
        | "konten_dewasa"
        | "sexual_content"
        | "explicit_nsfw"
        | "nsfw_slang"
        | "nsfw_vulgar"
        | "vulgar_content" => "nsfw",
        "sara" => "sara",
        "lgbt" => "lgbt",
        "gore" => "gore",
        "violence" | "ancaman kekerasan" => "violence",
        "doxxing" => "doxxing",
        "spam" | "spam, penipuan & judi online" => "spam",
        "scam" | "penipuan" => "scam",
        "phishing" | "suspicious_link" | "tautan_mencurigakan" => "phishing",
        "gambling" | "judi" | "gambling_promotion" | "judi_online" | "promosi_judi" => "gambling",
        "illegal_drugs_content" | "narkoba" => "illegal_acts",
        "offensive_nickname" | "offensive_username" => "offensive_nickname",
        other => {
            let slug = other.replace([' ', '-'], "_");
            return Some(slug);
        }
    };
    Some(canonical.to_string())
}

pub fn normalize_categories(raw: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in raw {
        if let Some(norm) = normalize_category(&item)
            && seen.insert(norm.clone())
        {
            out.push(norm);
        }
    }
    out
}

fn extract_string_array(val: Option<&Value>) -> Vec<String> {
    let Some(arr) = val.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

fn opt_trimmed_str(obj: &Value, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|k| obj.get(*k).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

pub fn extract_reasoning_chain(val: Option<&Value>) -> Vec<ReasoningStep> {
    let Some(arr) = val.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            if let Some(text) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                return Some(ReasoningStep {
                    message_id: None,
                    author: None,
                    relation: String::new(),
                    summary: text.to_string(),
                });
            }
            if !item.is_object() {
                return None;
            }
            let summary = opt_trimmed_str(item, &["summary", "reason", "explanation", "detail"])?;
            let relation = opt_trimmed_str(item, &["relation", "role", "stage"]).unwrap_or_default();
            let message_id = opt_trimmed_str(item, &["message_id", "messageId"]);
            let author = opt_trimmed_str(item, &["author", "username"]);
            Some(ReasoningStep {
                message_id,
                author,
                relation,
                summary,
            })
        })
        .take(12)
        .collect()
}

pub fn encrypt_reasoning_chain(
    cipher: &DataCipher,
    steps: &[ReasoningStep],
) -> Result<Vec<ReasoningStep>, CryptoError> {
    steps
        .iter()
        .map(|step| {
            Ok(ReasoningStep {
                message_id: step.message_id.clone(),
                author: step.author.clone(),
                relation: cipher.encrypt(&step.relation)?,
                summary: cipher.encrypt(&step.summary)?,
            })
        })
        .collect()
}

pub fn decrypt_reasoning_chain(cipher: &DataCipher, raw_json: Option<&str>) -> Vec<ReasoningStep> {
    let Some(raw) = raw_json.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    let Ok(steps) = serde_json::from_str::<Vec<ReasoningStep>>(raw) else {
        return Vec::new();
    };
    steps
        .into_iter()
        .map(|step| ReasoningStep {
            message_id: step.message_id,
            author: step.author,
            relation: cipher.decrypt(&step.relation),
            summary: cipher.decrypt(&step.summary),
        })
        .collect()
}
