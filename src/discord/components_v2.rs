use std::collections::HashSet;
use std::time::Duration;

use serde_json::{Map, Value, json};

use crate::discord::metadata::extract_links;

const MAX_TEXT_CHARS: usize = 4000;
const DISCORD_API_BASE: &str = "https://discord.com/api/v10";
const DISCORD_USER_AGENT: &str = "DiscordBot/2.0 (+https://discord.com)";

fn non_empty_str(value: &Value) -> Option<&str> {
    value.as_str().map(str::trim).filter(|s| !s.is_empty())
}

fn first_text<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| value.get(*key).and_then(non_empty_str))
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    text.chars().take(max).collect()
}

fn push_media(item: &Value, out: &mut Vec<Value>) {
    let Some(media) = item.get("media") else { return };
    let Some(url) = non_empty_str(&media["url"]) else {
        return;
    };
    let mut obj = Map::new();
    obj.insert("kind".to_string(), json!("media"));
    obj.insert("url".to_string(), json!(url));
    if let Some(alt) = first_text(item, &["description", "alt"]).or_else(|| first_text(media, &["description", "alt"]))
    {
        obj.insert("alt".to_string(), json!(alt));
    }
    if let Some(proxy_url) = first_text(media, &["proxy_url", "proxyUrl"]) {
        obj.insert("proxyUrl".to_string(), json!(proxy_url));
    }
    if let Some(content_type) = first_text(media, &["content_type", "contentType"]) {
        obj.insert("contentType".to_string(), json!(content_type));
    }
    out.push(Value::Object(obj));
}

fn walk(component: &Value, out: &mut Vec<Value>) {
    let Some(kind) = component.get("type").and_then(Value::as_u64) else {
        return;
    };
    match kind {
        10 | 22 => {
            if let Some(content) = component.get("content").and_then(non_empty_str) {
                out.push(json!({ "kind": "text", "text": truncate_chars(content, MAX_TEXT_CHARS) }));
            }
        }
        11 => push_media(component, out),
        12 => {
            if let Some(items) = component.get("items").and_then(Value::as_array) {
                for item in items {
                    push_media(item, out);
                }
            }
        }
        13 => {
            if let Some(file) = component.get("file")
                && let Some(url) = non_empty_str(&file["url"])
            {
                let mut obj = Map::new();
                obj.insert("kind".to_string(), json!("file"));
                obj.insert("url".to_string(), json!(url));
                if let Some(filename) = first_text(file, &["filename"]).or_else(|| first_text(component, &["filename"]))
                {
                    obj.insert("filename".to_string(), json!(filename));
                }
                if let Some(content_type) = first_text(file, &["content_type", "contentType"]) {
                    obj.insert("contentType".to_string(), json!(content_type));
                }
                out.push(Value::Object(obj));
            }
        }
        2 => {
            let mut obj = Map::new();
            obj.insert("kind".to_string(), json!("button"));
            if let Some(label) = non_empty_str(&component["label"]) {
                obj.insert("label".to_string(), json!(label));
            }
            let style = component.get("style").and_then(Value::as_u64);
            if style == Some(5)
                && let Some(url) = non_empty_str(&component["url"])
            {
                obj.insert("url".to_string(), json!(url));
            }
            if let Some(custom_id) = non_empty_str(&component["custom_id"]) {
                obj.insert("customId".to_string(), json!(custom_id));
            }
            out.push(Value::Object(obj));
        }
        14 | 15 => {}
        _ => {
            if let Some(children) = component.get("components").and_then(Value::as_array) {
                for child in children {
                    walk(child, out);
                }
            }
            if let Some(accessory) = component.get("accessory") {
                walk(accessory, out);
            }
        }
    }
}

/// Flattens a raw Discord Components V2 tree into the normalized metadata
/// component items (and the new `text`, `media`, `file` kinds).
pub fn parse_raw_components(components: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for component in components {
        walk(component, &mut out);
    }
    out
}

pub fn component_text(items: &[Value]) -> String {
    items
        .iter()
        .filter_map(|item| item.get("text").and_then(Value::as_str))
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn component_media_urls(items: &[Value]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut urls = Vec::new();
    for item in items {
        let is_media = matches!(item.get("kind").and_then(Value::as_str), Some("media" | "file"));
        if is_media
            && let Some(url) = item.get("url").and_then(Value::as_str)
            && !url.trim().is_empty()
            && seen.insert(url.to_string())
        {
            urls.push(url.to_string());
        }
    }
    urls
}

/// Enriches the stored metadata with fields that serenity 0.12.5 drops from
/// Components V2 messages (its `deserialize_components` skips every top-level
/// component whose type is not 1 / ActionRow).
///
/// Returns whether anything changed so callers can avoid a redundant DB write.
pub fn merge_raw_message(metadata: &mut Value, raw: &Value) -> bool {
    let Some(raw_components) = raw.get("components").and_then(Value::as_array) else {
        return false;
    };
    let Some(obj) = metadata.as_object_mut() else {
        return false;
    };
    let mut changed = false;
    let parsed = parse_raw_components(raw_components);

    let parsed_value = Value::Array(parsed.clone());
    if obj.get("components") != Some(&parsed_value) {
        obj.insert("components".to_string(), parsed_value);
        changed = true;
    }

    if let Some(raw_flags) = raw.get("flags") {
        let flags = obj.entry("flags").or_insert_with(|| Value::Object(Map::new()));
        if !flags.is_object() {
            *flags = Value::Object(Map::new());
        }
        if flags.get("rawFlags") != Some(raw_flags) {
            flags.as_object_mut().expect("flags object")["rawFlags"] = raw_flags.clone();
            changed = true;
        }
    }

    let text = component_text(&parsed);
    if !text.is_empty() {
        let text_value = Value::String(text.clone());
        if obj.get("componentText") != Some(&text_value) {
            obj.insert("componentText".to_string(), text_value);
            changed = true;
        }
    }

    let mut links: Vec<String> = obj
        .get("links")
        .and_then(Value::as_array)
        .map(|links| links.iter().filter_map(Value::as_str).map(ToOwned::to_owned).collect())
        .unwrap_or_default();
    let mut seen: HashSet<String> = links.iter().cloned().collect();
    let mut push_link = |url: &str| {
        if (url.starts_with("http://") || url.starts_with("https://")) && seen.insert(url.to_string()) {
            links.push(url.to_string());
        }
    };
    for link in extract_links(&text) {
        push_link(&link);
    }
    for item in &parsed {
        if item.get("kind").and_then(Value::as_str) == Some("button")
            && let Some(url) = item.get("url").and_then(Value::as_str)
        {
            push_link(url);
        }
    }
    let links_value = Value::Array(links.iter().map(|link| json!(link)).collect());
    if obj.get("links") != Some(&links_value) {
        obj.insert("links".to_string(), links_value);
        changed = true;
    }

    changed
}

/// Fetches the authoritative message JSON from Discord REST. The gateway
/// event strips Components V2 content and reports different flags, so only
/// the REST payload carries the full component tree.
///
/// Discord rate-limits `GET /channels/{id}/messages/{id}` at 5 requests per
/// second per bucket. Backfilling many messages at once exceeds that and
/// returns 429, which silently dropped most of the re-analysis until the
/// caller throttled and retried.
pub async fn fetch_raw_message(token: &str, channel_id: &str, message_id: &str) -> Option<Value> {
    use reqwest::StatusCode;
    use std::sync::LazyLock;
    use tokio::sync::Mutex;

    const MIN_FETCH_INTERVAL: Duration = Duration::from_millis(260);
    const MAX_RETRIES: u8 = 2;
    static FETCH_GATE: LazyLock<Mutex<Option<tokio::time::Instant>>> = LazyLock::new(|| Mutex::new(None));

    async fn throttle_gate() {
        let mut last = FETCH_GATE.lock().await;
        if let Some(previous) = *last {
            let elapsed = previous.elapsed();
            if elapsed < MIN_FETCH_INTERVAL {
                tokio::time::sleep(MIN_FETCH_INTERVAL - elapsed).await;
            }
        }
        *last = Some(tokio::time::Instant::now());
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .ok()?;
    let url = format!("{DISCORD_API_BASE}/channels/{channel_id}/messages/{message_id}");
    for attempt in 0..=MAX_RETRIES {
        throttle_gate().await;
        let response = match client
            .get(&url)
            .header("Authorization", format!("Bot {token}"))
            .header("User-Agent", DISCORD_USER_AGENT)
            .send()
            .await
        {
            Ok(response) => response,
            Err(err) => {
                tracing::warn!(%channel_id, %message_id, %err, "Discord raw message fetch failed");
                return None;
            }
        };
        if response.status() == StatusCode::TOO_MANY_REQUESTS {
            if attempt < MAX_RETRIES {
                let delay = response
                    .headers()
                    .get("retry-after")
                    .and_then(|value| value.to_str().ok())
                    .and_then(|value| value.trim().parse::<f64>().ok())
                    .map(|seconds| seconds.clamp(0.25, 5.0))
                    .unwrap_or(0.5);
                tokio::time::sleep(Duration::from_secs_f64(delay)).await;
                continue;
            }
            tracing::warn!(%channel_id, %message_id, status = %response.status(), "Discord raw message fetch remained rate limited after retries");
            return None;
        }
        if !response.status().is_success() {
            tracing::warn!(%channel_id, %message_id, status = %response.status(), "Discord raw message fetch returned an error");
            return None;
        }
        return match response.json::<Value>().await {
            Ok(raw) => Some(raw),
            Err(err) => {
                tracing::warn!(%channel_id, %message_id, %err, "Discord raw message response was not valid JSON");
                None
            }
        };
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_raw_message_ignores_normal_non_v2_payload() {
        let mut metadata = json!({
            "links": ["https://example.com/hello"],
            "components": [],
            "flags": { "rawFlags": 4 },
            "suppressedEmbeds": false
        });
        let before = metadata.clone();
        let raw = json!({
            "content": "Halo https://example.com/hello",
            "components": [],
            "flags": 4,
            "embeds": []
        });
        assert!(!merge_raw_message(&mut metadata, &raw));
        assert_eq!(metadata, before);
    }

    #[test]
    fn parse_raw_components_flattens_containers_and_skips_separators() {
        let raw = json!([
            { "type": 17, "components": [
                { "type": 14 },
                { "type": 9, "components": [{ "type": 10, "content": "   " }, { "type": 10, "content": "Halo" }],
                  "accessory": { "type": 11, "media": { "url": "https://cdn.example/a.png", "content_type": "image/png" } } },
                { "type": 12, "items": [{ "media": { "url": "https://cdn.example/b.mp4", "proxy_url": "https://proxy.example/b.mp4", "content_type": "video/mp4" }, "description": "klip" }] },
                { "type": 13, "file": { "url": "https://cdn.example/c.pdf", "filename": "c.pdf", "content_type": "application/pdf" } },
                { "type": 2, "style": 5, "label": "Buka", "url": "https://example.com/buka" }
            ]}
        ]);
        let items = parse_raw_components(raw.as_array().unwrap());
        assert_eq!(items.len(), 5);
        assert_eq!(items[0], json!({ "kind": "text", "text": "Halo" }));
        assert_eq!(items[1]["url"], "https://cdn.example/a.png");
        assert_eq!(items[2]["url"], "https://cdn.example/b.mp4");
        assert_eq!(items[2]["alt"], "klip");
        assert_eq!(items[2]["proxyUrl"], "https://proxy.example/b.mp4");
        assert_eq!(
            items[3],
            json!({ "kind": "file", "url": "https://cdn.example/c.pdf", "filename": "c.pdf", "contentType": "application/pdf" })
        );
        assert_eq!(
            items[4],
            json!({ "kind": "button", "label": "Buka", "url": "https://example.com/buka" })
        );
    }
}
