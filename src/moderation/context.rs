use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value, json};

use crate::moderation::links::LinkInspection;
use crate::moderation::worker::MultiMessageSequence;

pub const DEFAULT_MAX_CONTEXT_TOKENS: usize = 10_000;
pub const HISTORY_FETCH_LIMIT: i64 = 500;
pub const MAX_REPLY_DEPTH: usize = 5;

const MAX_HISTORY_CONTENT_CHARS: usize = 500;
const MAX_PRIOR_VERDICT_SUMMARY_CHARS: usize = 180;
const PROMPT_FRAMING_OVERHEAD_TOKENS: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PriorVerdictSummary {
    pub status: String,
    pub categories: Vec<String>,
    pub summary: String,
}

#[derive(Debug, Clone)]
pub struct ChainMessage {
    pub id: String,
    pub channel_id: String,
    pub thread_id: Option<String>,
    pub author_id: String,
    pub username: String,
    pub display_name: Option<String>,
    pub content: String,
    pub created_at: i64,
    pub reply_to_message_id: Option<String>,
    pub reply_fallback_excerpt: Option<String>,
    pub cues: Option<Value>,
    pub prior_verdict: Option<PriorVerdictSummary>,
}

#[derive(Debug, Clone)]
pub struct PackedChainPrompt {
    pub user_prompt: String,
    pub history_count: usize,
    pub pinned_count: usize,
    pub estimated_total_tokens: usize,
    pub estimated_history_tokens: usize,
}

/// Conservative UTF-8-aware token estimator.
///
/// Slightly overestimates mixed Indonesian/English/Discord-snowflake/JSON BPE
/// token counts so real LLM `prompt_tokens` stay safely within `max_context_tokens`.
pub fn estimate_tokens(text: &str) -> usize {
    if text.is_empty() {
        return 0;
    }
    let mut ascii_bytes = 0usize;
    let mut non_ascii_bytes = 0usize;
    for ch in text.chars() {
        if ch.is_ascii() {
            ascii_bytes += 1;
        } else {
            non_ascii_bytes += ch.len_utf8();
        }
    }
    ascii_bytes.div_ceil(3) + non_ascii_bytes.div_ceil(2)
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max_chars).collect();
    out.push('…');
    out
}

pub fn extract_display_name(metadata: Option<&Value>, username: &str) -> Option<String> {
    metadata
        .and_then(|v| v.pointer("/member/displayName"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty() && *name != username)
        .map(ToOwned::to_owned)
}

pub fn extract_reply_info(
    reference_message_id: Option<&str>,
    metadata: Option<&Value>,
) -> (Option<String>, Option<String>) {
    let reply_to_message_id = reference_message_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| {
            metadata
                .and_then(|m| m.pointer("/reply/messageId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
        });

    let reply_fallback_excerpt = metadata
        .and_then(|m| m.get("reply"))
        .filter(|r| !r.is_null())
        .and_then(|reply| {
            let username = reply
                .get("username")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let content = reply
                .get("content")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|c| truncate_chars(c, 160));
            match (username, content) {
                (Some(u), Some(c)) => Some(format!("@{u}: {c}")),
                (None, Some(c)) => Some(c),
                (Some(u), None) => Some(format!("@{u}")),
                (None, None) => None,
            }
        });

    (reply_to_message_id, reply_fallback_excerpt)
}

pub fn extract_history_cues(
    metadata: Option<&Value>,
    fetched_links: &[LinkInspection],
    media_notes: &[String],
) -> Option<Value> {
    let mut cues = Map::new();

    if let Some(meta) = metadata {
        if let Some(atts) = meta.get("attachments").and_then(Value::as_array) {
            let names: Vec<String> = atts
                .iter()
                .filter_map(|a| a.get("filename").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .take(4)
                .map(ToOwned::to_owned)
                .collect();
            if !names.is_empty() {
                cues.insert("attachments".to_string(), json!(names));
            }
        }

        if let Some(embeds) = meta.get("embeds").and_then(Value::as_array) {
            let compact_embeds: Vec<Value> = embeds
                .iter()
                .take(3)
                .filter_map(|e| {
                    let mut obj = Map::new();
                    if let Some(title) = e
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        obj.insert("title".to_string(), json!(truncate_chars(title, 120)));
                    }
                    if let Some(url) = e
                        .get("url")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        obj.insert("url".to_string(), json!(url));
                    }
                    if let Some(desc) = e
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        obj.insert("description".to_string(), json!(truncate_chars(desc, 140)));
                    }
                    if let Some(fields) = e.get("fields").and_then(Value::as_array) {
                        let compact_fields: Vec<Value> = fields
                            .iter()
                            .take(6)
                            .filter_map(|f| {
                                let name = f
                                    .get("name")
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .map(|s| truncate_chars(s, 80));
                                let value = f
                                    .get("value")
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .map(|s| truncate_chars(s, 160));
                                match (name, value) {
                                    (Some(name), Some(value)) => Some(json!({ "name": name, "value": value })),
                                    (Some(name), None) => Some(json!({ "name": name })),
                                    (None, Some(value)) => Some(json!({ "value": value })),
                                    (None, None) => None,
                                }
                            })
                            .collect();
                        if !compact_fields.is_empty() {
                            obj.insert("fields".to_string(), json!(compact_fields));
                        }
                    }
                    // Stored embed metadata uses objects (`{"text": ...}` /
                    // `{"name": ...}`), while prompt projections use plain strings.
                    let footer = e
                        .get("footer")
                        .and_then(|f| f.as_str().or_else(|| f.get("text").and_then(Value::as_str)));
                    if let Some(footer) = footer.map(str::trim).filter(|s| !s.is_empty()) {
                        obj.insert("footer".to_string(), json!(truncate_chars(footer, 140)));
                    }
                    let author = e
                        .get("author")
                        .and_then(|a| a.as_str().or_else(|| a.get("name").and_then(Value::as_str)));
                    if let Some(author) = author.map(str::trim).filter(|s| !s.is_empty()) {
                        obj.insert("author".to_string(), json!(truncate_chars(author, 120)));
                    }
                    (!obj.is_empty()).then_some(Value::Object(obj))
                })
                .collect();
            if !compact_embeds.is_empty() {
                cues.insert("embeds".to_string(), json!(compact_embeds));
            }
        }

        if let Some(stickers) = meta.get("stickers").and_then(Value::as_array) {
            let names: Vec<String> = stickers
                .iter()
                .filter_map(|s| s.get("name").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .take(4)
                .map(ToOwned::to_owned)
                .collect();
            if !names.is_empty() {
                cues.insert("stickers".to_string(), json!(names));
            }
        }

        if let Some(forwarded) = meta.get("forwarded").and_then(Value::as_array) {
            let snippets: Vec<String> = forwarded
                .iter()
                .filter_map(|f| f.get("content").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .take(2)
                .map(|c| truncate_chars(c, 160))
                .collect();
            if !snippets.is_empty() {
                cues.insert("forwarded".to_string(), json!(snippets));
            }
        }
    }

    if !fetched_links.is_empty() {
        let links: Vec<Value> = fetched_links
            .iter()
            .take(3)
            .map(|l| {
                let mut obj = Map::new();
                obj.insert("url".to_string(), json!(l.url));
                if let Some(title) = l.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    obj.insert("title".to_string(), json!(truncate_chars(title, 120)));
                }
                Value::Object(obj)
            })
            .collect();
        if !links.is_empty() {
            cues.insert("links".to_string(), json!(links));
        }
    } else if let Some(meta_links) = metadata.and_then(|m| m.get("links")).and_then(Value::as_array) {
        let links: Vec<String> = meta_links
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .take(3)
            .map(ToOwned::to_owned)
            .collect();
        if !links.is_empty() {
            cues.insert("links".to_string(), json!(links));
        }
    }

    if !media_notes.is_empty() {
        let notes: Vec<String> = media_notes
            .iter()
            .map(|n| n.trim())
            .filter(|s| !s.is_empty())
            .take(3)
            .map(|n| truncate_chars(n, 160))
            .collect();
        if !notes.is_empty() {
            cues.insert("media".to_string(), json!(notes));
        }
    }

    (!cues.is_empty()).then_some(Value::Object(cues))
}

pub fn collect_reply_ancestor_ids(
    start_reply_id: Option<&str>,
    by_id: &HashMap<&str, &ChainMessage>,
    max_depth: usize,
) -> Vec<String> {
    let mut ancestors = Vec::new();
    let mut visited = HashSet::new();
    let mut current = start_reply_id.map(str::trim).filter(|s| !s.is_empty());

    for _ in 0..max_depth {
        let Some(id) = current else {
            break;
        };
        if !visited.insert(id.to_string()) {
            break;
        }
        let Some(msg) = by_id.get(id) else {
            break;
        };
        ancestors.push(msg.id.clone());
        current = msg
            .reply_to_message_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
    }

    ancestors
}

fn render_history_item(msg: &ChainMessage, selected_ids: Option<&HashSet<&str>>, is_reply_context: bool) -> Value {
    let mut obj = Map::new();
    obj.insert("message_id".to_string(), json!(msg.id));
    obj.insert("author_id".to_string(), json!(msg.author_id));
    obj.insert("username".to_string(), json!(msg.username));
    if let Some(ref dn) = msg.display_name
        && !dn.is_empty()
        && dn != &msg.username
    {
        obj.insert("display_name".to_string(), json!(dn));
    }
    obj.insert(
        "content".to_string(),
        json!(truncate_chars(&msg.content, MAX_HISTORY_CONTENT_CHARS)),
    );
    obj.insert("created_at".to_string(), json!(msg.created_at));

    if let Some(ref reply_to) = msg.reply_to_message_id {
        obj.insert("reply_to".to_string(), json!(reply_to));
        let parent_included = selected_ids.is_some_and(|set| set.contains(reply_to.as_str()));
        if !parent_included
            && let Some(ref excerpt) = msg.reply_fallback_excerpt
            && !excerpt.is_empty()
        {
            obj.insert("reply_excerpt".to_string(), json!(excerpt));
        }
    }

    if is_reply_context {
        obj.insert("is_reply_context".to_string(), json!(true));
    }

    if let Some(ref cues) = msg.cues {
        obj.insert("cues".to_string(), cues.clone());
    }

    if let Some(ref pv) = msg.prior_verdict
        && pv.status == "deleted"
    {
        let mut pv_obj = Map::new();
        pv_obj.insert("status".to_string(), json!(pv.status));
        if !pv.categories.is_empty() {
            pv_obj.insert("categories".to_string(), json!(pv.categories));
        }
        if !pv.summary.is_empty() {
            pv_obj.insert(
                "summary".to_string(),
                json!(truncate_chars(&pv.summary, MAX_PRIOR_VERDICT_SUMMARY_CHARS)),
            );
        }
        obj.insert("prior_verdict".to_string(), Value::Object(pv_obj));
    }

    Value::Object(obj)
}

pub fn pack_chain_prompt(
    system_prompt: &str,
    target_reply_to: Option<&str>,
    target_prompt_item: &Value,
    prior_messages: &[ChainMessage],
    sequences: &[MultiMessageSequence],
    max_context_tokens: usize,
) -> PackedChainPrompt {
    // Deduplicate prior_messages by id, keeping the latest entry if duplicated.
    let mut deduped: HashMap<&str, &ChainMessage> = HashMap::new();
    for msg in prior_messages {
        deduped.insert(msg.id.as_str(), msg);
    }

    let mut desc_msgs: Vec<&ChainMessage> = deduped.values().copied().collect();
    desc_msgs.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));

    // Identify pinned IDs in priority order:
    // 1. Split-message sequence fragments (closest first)
    // 2. Reply-chain ancestors (closest parent first)
    let mut pinned_ids: Vec<String> = Vec::new();
    let mut pinned_set: HashSet<String> = HashSet::new();
    let mut reply_ancestor_set: HashSet<String> = HashSet::new();

    for seq in sequences {
        for hid in seq.history_message_ids.iter().rev() {
            if deduped.contains_key(hid.as_str()) && pinned_set.insert(hid.clone()) {
                pinned_ids.push(hid.clone());
            }
        }
    }

    for aid in collect_reply_ancestor_ids(target_reply_to, &deduped, MAX_REPLY_DEPTH) {
        reply_ancestor_set.insert(aid.clone());
        if pinned_set.insert(aid.clone()) {
            pinned_ids.push(aid);
        }
    }

    let empty_envelope = json!({
        "conversation_history": [],
        "multi_message_sequences": sequences,
        "messages": [target_prompt_item],
    });
    let fixed_tokens =
        estimate_tokens(system_prompt) + estimate_tokens(&empty_envelope.to_string()) + PROMPT_FRAMING_OVERHEAD_TOKENS;
    let history_budget = max_context_tokens.saturating_sub(fixed_tokens);

    let mut selected: Vec<(&ChainMessage, bool)> = Vec::new(); // (msg, is_pinned)
    let mut selected_id_set: HashSet<&str> = HashSet::new();
    let mut used_tokens = 0usize;
    let mut pinned_count = 0usize;

    // Phase 1: Pinned messages
    for pid in &pinned_ids {
        if let Some(&msg) = deduped.get(pid.as_str()) {
            let item = render_history_item(msg, None, false);
            let item_tokens = estimate_tokens(&item.to_string()) + 1;
            if used_tokens + item_tokens <= history_budget {
                used_tokens += item_tokens;
                selected.push((msg, true));
                selected_id_set.insert(msg.id.as_str());
                pinned_count += 1;
            }
        }
    }

    // Phase 2: Contiguous multi-user tail (newest-first, break on first overflow)
    for &msg in &desc_msgs {
        if selected_id_set.contains(msg.id.as_str()) {
            continue;
        }
        let item = render_history_item(msg, None, false);
        let item_tokens = estimate_tokens(&item.to_string()) + 1;
        if used_tokens + item_tokens <= history_budget {
            used_tokens += item_tokens;
            selected.push((msg, false));
            selected_id_set.insert(msg.id.as_str());
        } else {
            break;
        }
    }

    // Phase 3: Sort chronologically ascending and enforce strict token cap
    selected.sort_by(|(a, _), (b, _)| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));

    let build_prompt = |items: &[(&ChainMessage, bool)]| -> (String, usize, usize) {
        let final_ids: HashSet<&str> = items.iter().map(|(m, _)| m.id.as_str()).collect();
        let earliest_non_pinned_ts = items
            .iter()
            .filter(|(_, is_pinned)| !is_pinned)
            .map(|(m, _)| m.created_at)
            .min();

        let history_json: Vec<Value> = items
            .iter()
            .map(|(msg, is_pinned)| {
                let is_reply_ctx = *is_pinned
                    && reply_ancestor_set.contains(&msg.id)
                    && earliest_non_pinned_ts.is_some_and(|min_ts| msg.created_at < min_ts);
                render_history_item(msg, Some(&final_ids), is_reply_ctx)
            })
            .collect();

        let history_str = serde_json::to_string(&history_json).unwrap_or_else(|_| "[]".to_string());
        let history_tokens = estimate_tokens(&history_str);

        let user_prompt = serde_json::to_string(&json!({
            "conversation_history": history_json,
            "multi_message_sequences": sequences,
            "messages": [target_prompt_item],
        }))
        .unwrap_or_else(|_| "{}".to_string());

        let total_tokens =
            estimate_tokens(system_prompt) + estimate_tokens(&user_prompt) + PROMPT_FRAMING_OVERHEAD_TOKENS;

        (user_prompt, total_tokens, history_tokens)
    };

    let (mut user_prompt, mut estimated_total_tokens, mut estimated_history_tokens) = build_prompt(&selected);

    if fixed_tokens <= max_context_tokens {
        while estimated_total_tokens > max_context_tokens {
            if let Some(drop_idx) = selected.iter().position(|(_, is_pinned)| !is_pinned) {
                selected.remove(drop_idx);
                let rebuilt = build_prompt(&selected);
                user_prompt = rebuilt.0;
                estimated_total_tokens = rebuilt.1;
                estimated_history_tokens = rebuilt.2;
            } else {
                break;
            }
        }
    }

    PackedChainPrompt {
        user_prompt,
        history_count: selected.len(),
        pinned_count,
        estimated_total_tokens,
        estimated_history_tokens,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_msg(id: &str, author: &str, content: &str, created_at: i64, reply_to: Option<&str>) -> ChainMessage {
        ChainMessage {
            id: id.to_string(),
            channel_id: "ch-1".to_string(),
            thread_id: None,
            author_id: author.to_string(),
            username: format!("user_{author}"),
            display_name: None,
            content: content.to_string(),
            created_at,
            reply_to_message_id: reply_to.map(ToOwned::to_owned),
            reply_fallback_excerpt: reply_to.map(|r| format!("@someone: fallback for {r}")),
            cues: None,
            prior_verdict: None,
        }
    }

    #[test]
    fn estimate_tokens_handles_empty_ascii_indonesian_and_emoji() {
        assert_eq!(estimate_tokens(""), 0);
        let ascii = r#"{"message_id":"123456","content":"hello world"}"#;
        assert!(estimate_tokens(ascii) > 10);
        let indo = "Halo semua, ini proyek Rust open-source untuk komunitas developer.";
        assert!(estimate_tokens(indo) > 15);
        let emoji = "Mantap 🔥🚀✨";
        assert!(estimate_tokens(emoji) >= 8);
    }

    #[test]
    fn pack_chain_prompt_packs_multi_user_history_and_respects_10k_cap() {
        let mut prior = Vec::new();
        for i in 0..400 {
            let author = format!("u{}", i % 5);
            prior.push(make_msg(
                &format!("m-{i:04}"),
                &author,
                &format!("Pesan diskusi ke-{i} dari {author} tentang arsitektur backend dan pengujian sistem."),
                1_000 + i * 1_000,
                None,
            ));
        }

        let target = json!({
            "message_id": "m-target",
            "channel_id": "ch-1",
            "author_id": "u9",
            "username": "user_u9",
            "content": "Setuju sama poin di atas!",
            "created_at": 500_000,
        });

        let packed_10k = pack_chain_prompt("system prompt", None, &target, &prior, &[], 10_000);
        assert!(packed_10k.history_count > 50, "should pack many multi-user turns");
        assert!(packed_10k.history_count < 400, "should stop at 10k token budget");
        assert!(packed_10k.estimated_total_tokens <= 10_000);

        let packed_tight = pack_chain_prompt("system prompt", None, &target, &prior, &[], 800);
        assert!(packed_tight.history_count > 0);
        assert!(packed_tight.estimated_total_tokens <= 800);

        let parsed: Value = serde_json::from_str(&packed_10k.user_prompt).unwrap();
        let hist = parsed["conversation_history"].as_array().unwrap();
        let mut prev_ts = 0i64;
        for item in hist {
            let ts = item["created_at"].as_i64().unwrap();
            assert!(ts >= prev_ts, "history must be sorted ascending");
            prev_ts = ts;
        }
    }

    #[test]
    fn pack_chain_prompt_pins_reply_ancestors_and_omits_redundant_reply_excerpt() {
        let mut prior = vec![
            make_msg("m-old-parent", "u1", "Ini pesan awal yang dibalas", 100, None),
            make_msg(
                "m-old-child",
                "u2",
                "Ini balasan ke pesan awal",
                200,
                Some("m-old-parent"),
            ),
        ];
        for i in 0..80 {
            prior.push(make_msg(
                &format!("m-mid-{i:03}"),
                "u3",
                "Pesan pengisi percakapan yang cukup panjang supaya memenuhi budget token.",
                1_000 + i * 1_000,
                None,
            ));
        }
        prior.push(make_msg("m-recent", "u4", "Pesan terbaru sebelum target", 90_000, None));

        let target = json!({
            "message_id": "m-target",
            "content": "Balas lagi dong",
            "created_at": 91_000,
        });

        let packed = pack_chain_prompt("sys", Some("m-old-child"), &target, &prior, &[], 900);
        assert!(packed.estimated_total_tokens <= 900);
        assert!(packed.pinned_count >= 2);

        let parsed: Value = serde_json::from_str(&packed.user_prompt).unwrap();
        let hist = parsed["conversation_history"].as_array().unwrap();

        let parent = hist
            .iter()
            .find(|v| v["message_id"] == "m-old-parent")
            .expect("parent pinned");
        assert_eq!(parent["is_reply_context"], json!(true));

        let child = hist
            .iter()
            .find(|v| v["message_id"] == "m-old-child")
            .expect("child pinned");
        assert_eq!(child["is_reply_context"], json!(true));
        assert!(
            child.get("reply_excerpt").is_none(),
            "reply_excerpt must be omitted when parent is included"
        );
    }

    #[test]
    fn pack_chain_prompt_pins_split_message_fragments() {
        let mut prior = vec![
            make_msg("m-frag-1", "u1", "a", 100, None),
            make_msg("m-frag-2", "u1", "n", 200, None),
        ];
        for i in 0..60 {
            prior.push(make_msg(
                &format!("m-noise-{i:03}"),
                "u2",
                "Obrolan panjang antar user lain di channel.",
                1_000 + i * 1_000,
                None,
            ));
        }

        let seq = MultiMessageSequence {
            channel_id: "ch-1".into(),
            thread_id: None,
            author_id: "u1".into(),
            username: "user_u1".into(),
            message_ids: vec!["m-frag-1".into(), "m-frag-2".into(), "m-target".into()],
            history_message_ids: vec!["m-frag-1".into(), "m-frag-2".into()],
            active_message_ids: vec!["m-target".into()],
            joined_compact: "anj".into(),
            joined_spaced: "a n j".into(),
        };

        let target = json!({
            "message_id": "m-target",
            "content": "j",
            "created_at": 70_000,
        });

        let packed = pack_chain_prompt("sys", None, &target, &prior, &[seq], 800);
        let parsed: Value = serde_json::from_str(&packed.user_prompt).unwrap();
        let hist = parsed["conversation_history"].as_array().unwrap();
        assert!(hist.iter().any(|v| v["message_id"] == "m-frag-1"));
        assert!(hist.iter().any(|v| v["message_id"] == "m-frag-2"));
    }

    #[test]
    fn pack_chain_prompt_includes_deleted_prior_verdict_and_omits_clean_prior_verdict() {
        let mut clean_pinned = make_msg("m-clean-pinned", "u1", "Pesan lama clean yang di-pin", 100, None);
        clean_pinned.prior_verdict = Some(PriorVerdictSummary {
            status: "clean".into(),
            categories: vec![],
            summary: "Obrolan santai.".into(),
        });

        let mut clean_recent = make_msg("m-clean-recent", "u2", "Pesan baru clean", 200, None);
        clean_recent.prior_verdict = Some(PriorVerdictSummary {
            status: "clean".into(),
            categories: vec![],
            summary: "Candaan biasa.".into(),
        });

        let mut deleted_recent = make_msg("m-deleted-recent", "u3", "Pesan vulgar", 300, None);
        deleted_recent.prior_verdict = Some(PriorVerdictSummary {
            status: "deleted".into(),
            categories: vec!["nsfw".into()],
            summary: "Konten seksual vulgar.".into(),
        });

        let target = json!({
            "message_id": "m-target",
            "content": "Balas pesan lama",
            "created_at": 400,
        });

        let packed = pack_chain_prompt(
            "sys",
            Some("m-clean-pinned"),
            &target,
            &[clean_pinned, clean_recent, deleted_recent],
            &[],
            10_000,
        );
        let parsed: Value = serde_json::from_str(&packed.user_prompt).unwrap();
        let hist = parsed["conversation_history"].as_array().unwrap();

        let pinned_item = hist
            .iter()
            .find(|v| v["message_id"] == "m-clean-pinned")
            .expect("pinned clean item");
        assert!(
            pinned_item.get("prior_verdict").is_none(),
            "pinned clean message must not carry prior_verdict"
        );

        let recent_clean_item = hist
            .iter()
            .find(|v| v["message_id"] == "m-clean-recent")
            .expect("recent clean item");
        assert!(
            recent_clean_item.get("prior_verdict").is_none(),
            "recent clean message must not carry prior_verdict"
        );

        let deleted_item = hist
            .iter()
            .find(|v| v["message_id"] == "m-deleted-recent")
            .expect("deleted item");
        let pv = deleted_item
            .get("prior_verdict")
            .expect("deleted message must carry prior_verdict");
        assert_eq!(pv["status"], json!("deleted"));
        assert_eq!(pv["categories"], json!(["nsfw"]));
        assert_eq!(pv["summary"], json!("Konten seksual vulgar."));
    }

    #[test]
    fn extract_history_cues_include_embed_fields_footer_and_author() {
        let metadata = json!({
            "embeds": [{
                "kind": "rich",
                "title": "Promo Spesial",
                "url": "https://judi.example/promo",
                "description": "Daftar sekarang",
                "fields": [
                    { "name": "Bonus", "value": "Deposit 50rb dapat 100rb", "inline": true },
                    { "name": "Link", "value": "https://slot.example/maxwin", "inline": false }
                ],
                "footer": { "text": "Terbatas hari ini" },
                "author": { "name": "Admin Slot", "url": "https://judi.example" }
            }]
        });

        let cues = extract_history_cues(Some(&metadata), &[], &[]).expect("cues");
        let embeds = cues["embeds"].as_array().expect("cues.embeds");
        assert_eq!(embeds.len(), 1);
        assert_eq!(embeds[0]["title"], "Promo Spesial");
        assert_eq!(embeds[0]["fields"][0]["name"], "Bonus");
        assert_eq!(embeds[0]["fields"][0]["value"], "Deposit 50rb dapat 100rb");
        assert_eq!(embeds[0]["fields"][1]["value"], "https://slot.example/maxwin");
        assert_eq!(embeds[0]["footer"], "Terbatas hari ini");
        assert_eq!(embeds[0]["author"], "Admin Slot");
    }

    #[test]
    fn extract_history_cues_cap_embeds_at_three_with_fields_truncated() {
        let long_value = "x".repeat(200);
        let embed = json!({
            "title": "Card",
            "fields": [{ "name": "Field", "value": long_value }],
            "footer": { "text": "f" },
            "author": { "name": "a" }
        });
        let metadata = json!({
            "embeds": [embed.clone(), embed.clone(), embed.clone(), embed.clone()]
        });

        let cues = extract_history_cues(Some(&metadata), &[], &[]).expect("cues");
        let embeds = cues["embeds"].as_array().expect("cues.embeds");
        assert_eq!(embeds.len(), 3, "history cues must keep the 3-embed cap");
        let value = embeds[0]["fields"][0]["value"].as_str().expect("field value");
        assert_eq!(value.chars().count(), 161, "value truncated to 160 chars + ellipsis");
        assert!(value.ends_with('…'));
    }

    #[test]
    fn extract_history_cues_accept_string_footer_and_author_projections() {
        let metadata = json!({
            "embeds": [{
                "title": "Card",
                "footer": "plain footer",
                "author": { "name": "Author Name" }
            }]
        });
        let cues = extract_history_cues(Some(&metadata), &[], &[]).expect("cues");
        let embed = &cues["embeds"][0];
        assert_eq!(embed["footer"], "plain footer");
        assert_eq!(embed["author"], "Author Name");
    }
}
