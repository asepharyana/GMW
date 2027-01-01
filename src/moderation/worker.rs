use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use laravel::db;
use moka::future::Cache;
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::ai::client::AiClient;
use crate::config::gmw::GmwConfig;
use crate::discord::components_v2;
use crate::discord::metadata::{collect_embed_and_component_links, extract_links};
use crate::moderation::context::{
    ChainMessage, HISTORY_FETCH_LIMIT, MAX_REPLY_DEPTH, PriorVerdictSummary, extract_display_name,
    extract_history_cues, extract_reply_info, pack_chain_prompt,
};
use crate::moderation::links::{LinkInspection, MAX_LINKS_PER_MESSAGE, SafeHttpClient, inspect_links};
use crate::moderation::parser::{
    ParsedVerdict, SPLIT_MESSAGE_BYPASS_FLAG, VerdictAction, VerdictStatus, encrypt_reasoning_chain,
    parse_batch_response,
};
use crate::moderation::policy::{MODERATION_SYSTEM_PROMPT, SPLIT_MESSAGE_WINDOW_MS};
use crate::moderation::vision::{MediaCandidate, MediaKind, describe_media_candidates};
use crate::support::crypto::DataCipher;
use crate::support::public_error::public_error_summary;

const MAX_MEDIA_PER_MESSAGE: usize = 6;

#[derive(Clone)]
pub struct ModerationWorkerState {
    pub worker_id: String,
    pub safe_http: SafeHttpClient,
    pub link_cache: Cache<String, LinkInspection>,
}

impl Default for ModerationWorkerState {
    fn default() -> Self {
        Self::new()
    }
}

impl ModerationWorkerState {
    pub fn new() -> Self {
        Self {
            worker_id: format!("rust-worker-{}", Uuid::new_v4()),
            safe_http: SafeHttpClient::new(),
            link_cache: Cache::builder()
                .max_capacity(500)
                .time_to_live(Duration::from_secs(30 * 60))
                .build(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct StoredAttachment {
    pub filename: String,
    pub url: String,
    pub discord_url: String,
    pub content_type: String,
}

fn url_extension_is(url: &str, exts: &[&str]) -> bool {
    let base = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    exts.iter().any(|ext| base.ends_with(ext))
}

fn classify_media_kind(content_type: &str, url: &str, filename: &str) -> Option<MediaKind> {
    let ct = content_type.to_ascii_lowercase();
    if ct.contains("gif") || url_extension_is(url, &[".gif"]) || url_extension_is(filename, &[".gif"]) {
        return Some(MediaKind::Gif);
    }
    if ct.starts_with("video/")
        || url_extension_is(url, &[".mp4", ".webm", ".mov", ".m4v"])
        || url_extension_is(filename, &[".mp4", ".webm", ".mov", ".m4v"])
    {
        return Some(MediaKind::Video);
    }
    if ct.starts_with("image/")
        || url_extension_is(url, &[".png", ".jpg", ".jpeg", ".webp", ".bmp"])
        || url_extension_is(filename, &[".png", ".jpg", ".jpeg", ".webp", ".bmp"])
    {
        return Some(MediaKind::Image);
    }
    None
}

pub fn collect_message_links(
    content: &str,
    metadata: Option<&Value>,
    attachment_urls: &HashSet<String>,
) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut push = |raw: &str| {
        let trimmed = raw.trim();
        if trimmed.is_empty()
            || (!trimmed.starts_with("http://") && !trimmed.starts_with("https://"))
            || attachment_urls.contains(trimmed)
        {
            return;
        }
        if seen.insert(trimmed.to_string()) && out.len() < MAX_LINKS_PER_MESSAGE {
            out.push(trimmed.to_string());
        }
    };

    if let Some(meta) = metadata {
        if let Some(component_text) = meta.get("componentText").and_then(Value::as_str) {
            for link in extract_links(component_text) {
                push(&link);
            }
        }
        if let Some(components) = meta.get("components").and_then(Value::as_array) {
            for component in components {
                if component.get("kind").and_then(Value::as_str) == Some("text")
                    && let Some(text) = component.get("text").and_then(Value::as_str)
                {
                    for link in extract_links(text) {
                        push(&link);
                    }
                }
            }
        }
        if let Some(links) = meta.get("links").and_then(Value::as_array) {
            for link in links.iter().filter_map(Value::as_str) {
                push(link);
            }
        }
        if let Some(forwarded) = meta.get("forwarded").and_then(Value::as_array) {
            for snap in forwarded {
                if let Some(snap_content) = snap.get("content").and_then(Value::as_str) {
                    for link in extract_links(snap_content) {
                        push(&link);
                    }
                }
                let snap_embeds = snap
                    .get("embeds")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let snap_comps = snap
                    .get("components")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                for link in collect_embed_and_component_links(&snap_embeds, &snap_comps) {
                    push(&link);
                }
            }
        }
    }

    for link in extract_links(content) {
        push(&link);
    }

    out
}

pub fn collect_message_media(
    attachments: &[StoredAttachment],
    metadata: Option<&Value>,
    fetched_links: &[LinkInspection],
) -> Vec<MediaCandidate> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut push = |cand: MediaCandidate| {
        if cand.url.trim().is_empty() || out.len() >= MAX_MEDIA_PER_MESSAGE {
            return;
        }
        if seen.insert(cand.url.clone()) {
            out.push(cand);
        }
    };

    let push_embeds = |embeds: &[Value], push_fn: &mut dyn FnMut(MediaCandidate)| {
        for embed in embeds {
            let embed_kind = embed.get("kind").and_then(Value::as_str).unwrap_or("");
            let thumb = embed
                .pointer("/thumbnail/url")
                .and_then(Value::as_str)
                .or_else(|| embed.pointer("/image/url").and_then(Value::as_str))
                .map(ToOwned::to_owned);

            if let Some(video_url) = embed.pointer("/video/url").and_then(Value::as_str) {
                let is_video_ext = url_extension_is(video_url, &[".mp4", ".webm", ".mov", ".m4v"]);
                let is_gif = url_extension_is(video_url, &[".gif"])
                    || (embed_kind.eq_ignore_ascii_case("gifv") && !is_video_ext);
                push_fn(MediaCandidate {
                    url: video_url.to_string(),
                    alternate_url: None,
                    fallback_image_url: thumb,
                    kind: if is_gif { MediaKind::Gif } else { MediaKind::Video },
                    label: if embed_kind.eq_ignore_ascii_case("gifv") {
                        "GIF embed".to_string()
                    } else {
                        "video embed".to_string()
                    },
                });
            } else if let Some(img_url) = embed.pointer("/image/url").and_then(Value::as_str) {
                let kind = if url_extension_is(img_url, &[".gif"]) {
                    MediaKind::Gif
                } else {
                    MediaKind::Image
                };
                push_fn(MediaCandidate {
                    url: img_url.to_string(),
                    alternate_url: None,
                    fallback_image_url: None,
                    kind,
                    label: "gambar embed".to_string(),
                });
            } else if let Some(thumb_url) = embed.pointer("/thumbnail/url").and_then(Value::as_str) {
                let kind = if url_extension_is(thumb_url, &[".gif"]) {
                    MediaKind::Gif
                } else {
                    MediaKind::Image
                };
                push_fn(MediaCandidate {
                    url: thumb_url.to_string(),
                    alternate_url: None,
                    fallback_image_url: None,
                    kind,
                    label: "thumbnail embed".to_string(),
                });
            }
        }
    };

    let mut known_attachment_urls: HashSet<String> = HashSet::new();
    for att in attachments {
        if let Some(kind) = classify_media_kind(&att.content_type, &att.url, &att.filename) {
            known_attachment_urls.insert(att.url.clone());
            if !att.discord_url.is_empty() {
                known_attachment_urls.insert(att.discord_url.clone());
            }
            let alt = (att.discord_url != att.url && !att.discord_url.is_empty()).then(|| att.discord_url.clone());
            push(MediaCandidate {
                url: att.url.clone(),
                alternate_url: alt,
                fallback_image_url: None,
                kind,
                label: format!("lampiran: {}", att.filename),
            });
        }
    }

    if let Some(meta) = metadata {
        // Process embeds before metadata attachments so embed media (often the
        // key moderation signal) gets slots even when there are many attachments.
        if let Some(embeds) = meta.get("embeds").and_then(Value::as_array) {
            push_embeds(embeds, &mut push);
        }

        // Components V2 media and files carry the actual visual content of
        // messages whose `content` and `embeds` are empty.
        if let Some(components) = meta.get("components").and_then(Value::as_array) {
            for component in components {
                let Some(url) = component.get("url").and_then(Value::as_str) else {
                    continue;
                };
                let content_type = component.get("contentType").and_then(Value::as_str).unwrap_or("");
                let filename = component.get("filename").and_then(Value::as_str).unwrap_or("");
                let Some(kind) = classify_media_kind(content_type, url, filename) else {
                    continue;
                };
                let label = match kind {
                    MediaKind::Gif => "komponen GIF",
                    MediaKind::Video => "komponen video",
                    _ => "komponen gambar",
                };
                push(MediaCandidate {
                    url: url.to_string(),
                    alternate_url: component.get("proxyUrl").and_then(Value::as_str).map(ToOwned::to_owned),
                    fallback_image_url: None,
                    kind,
                    label: label.to_string(),
                });
            }
        }

        if let Some(meta_atts) = meta.get("attachments").and_then(Value::as_array) {
            for att in meta_atts {
                let Some(url) = att.get("url").and_then(Value::as_str) else {
                    continue;
                };
                // The stored attachment row already covers this URL (possibly
                // rewritten to the uploaded copy); metadata must not enqueue the
                // same media a second time.
                if known_attachment_urls.contains(url) {
                    continue;
                }
                let filename = att.get("filename").and_then(Value::as_str).unwrap_or("file");
                let ct = att.get("contentType").and_then(Value::as_str).unwrap_or("");
                if let Some(kind) = classify_media_kind(ct, url, filename) {
                    push(MediaCandidate {
                        url: url.to_string(),
                        alternate_url: None,
                        fallback_image_url: None,
                        kind,
                        label: format!("lampiran: {filename}"),
                    });
                }
            }
        }

        if let Some(stickers) = meta.get("stickers").and_then(Value::as_array) {
            for sticker in stickers {
                let format = sticker.get("format").and_then(Value::as_str).unwrap_or("");
                if format.eq_ignore_ascii_case("lottie") {
                    continue;
                }
                if let Some(url) = sticker.get("url").and_then(Value::as_str) {
                    let name = sticker.get("name").and_then(Value::as_str).unwrap_or("stiker");
                    push(MediaCandidate {
                        url: url.to_string(),
                        alternate_url: None,
                        fallback_image_url: None,
                        kind: if format.eq_ignore_ascii_case("gif") {
                            MediaKind::Gif
                        } else {
                            MediaKind::Sticker
                        },
                        label: format!("stiker: {name}"),
                    });
                }
            }
        }

        if let Some(forwarded) = meta.get("forwarded").and_then(Value::as_array) {
            for snap in forwarded {
                if let Some(embeds) = snap.get("embeds").and_then(Value::as_array) {
                    push_embeds(embeds, &mut push);
                }
                if let Some(atts) = snap.get("attachments").and_then(Value::as_array) {
                    for att in atts {
                        if let Some(url) = att.get("url").and_then(Value::as_str) {
                            let filename = att.get("filename").and_then(Value::as_str).unwrap_or("file");
                            let ct = att.get("contentType").and_then(Value::as_str).unwrap_or("");
                            if let Some(kind) = classify_media_kind(ct, url, filename) {
                                push(MediaCandidate {
                                    url: url.to_string(),
                                    alternate_url: None,
                                    fallback_image_url: None,
                                    kind,
                                    label: format!("lampiran forward: {filename}"),
                                });
                            }
                        }
                    }
                }
            }
        }

        if let Some(reply) = meta.get("reply").filter(|r| !r.is_null())
            && let Some(embeds) = reply.get("embeds").and_then(Value::as_array)
        {
            push_embeds(embeds, &mut push);
        }
    }

    for link in fetched_links {
        for media in &link.discovered_media {
            push(MediaCandidate {
                url: media.url.clone(),
                alternate_url: None,
                fallback_image_url: media.fallback_image_url.clone(),
                kind: if media.is_gif {
                    MediaKind::Gif
                } else if media.is_video {
                    MediaKind::Video
                } else {
                    MediaKind::Image
                },
                label: media.label.clone(),
            });
        }
    }

    out
}

#[derive(Debug, Clone)]
struct ClaimedMessage {
    id: String,
    channel_id: String,
    thread_id: Option<String>,
    author_id: String,
    content: String,
    username: String,
    metadata: Option<String>,
    reference_message_id: Option<String>,
    created_at: i64,
    attempts: i32,
    has_media: bool,
    is_nsfw: bool,
    is_private: bool,
}

#[derive(Debug, Clone)]
pub struct SequenceMessage {
    pub id: String,
    pub channel_id: String,
    pub thread_id: Option<String>,
    pub author_id: String,
    pub username: String,
    pub content: String,
    pub created_at: i64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MultiMessageSequence {
    pub channel_id: String,
    pub thread_id: Option<String>,
    pub author_id: String,
    pub username: String,
    pub message_ids: Vec<String>,
    pub history_message_ids: Vec<String>,
    pub active_message_ids: Vec<String>,
    pub joined_compact: String,
    pub joined_spaced: String,
}

pub fn build_multi_message_sequences(messages: &[SequenceMessage], max_gap_ms: i64) -> Vec<MultiMessageSequence> {
    let mut by_channel: BTreeMap<(String, Option<String>), Vec<&SequenceMessage>> = BTreeMap::new();
    for m in messages {
        by_channel
            .entry((m.channel_id.clone(), m.thread_id.clone()))
            .or_default()
            .push(m);
    }

    let mut sequences = Vec::new();
    for ((channel_id, thread_id), mut list) in by_channel {
        list.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));

        let mut run: Vec<&SequenceMessage> = Vec::new();
        let flush_run = |run: &mut Vec<&SequenceMessage>, out: &mut Vec<MultiMessageSequence>| {
            if run.len() >= 2 && run.iter().any(|m| m.is_active) {
                let first = run[0];
                let mut message_ids = Vec::with_capacity(run.len());
                let mut history_message_ids = Vec::new();
                let mut active_message_ids = Vec::new();
                let mut parts = Vec::with_capacity(run.len());
                for m in run.iter() {
                    message_ids.push(m.id.clone());
                    if m.is_active {
                        active_message_ids.push(m.id.clone());
                    } else {
                        history_message_ids.push(m.id.clone());
                    }
                    parts.push(m.content.trim());
                }
                out.push(MultiMessageSequence {
                    channel_id: channel_id.clone(),
                    thread_id: thread_id.clone(),
                    author_id: first.author_id.clone(),
                    username: first.username.clone(),
                    message_ids,
                    history_message_ids,
                    active_message_ids,
                    joined_compact: parts.join(""),
                    joined_spaced: parts.join(" "),
                });
            }
            run.clear();
        };

        for msg in list {
            let trimmed_len = msg.content.trim().chars().count();
            if trimmed_len == 0 || trimmed_len > 24 {
                flush_run(&mut run, &mut sequences);
                continue;
            }
            let can_continue = run.last().is_some_and(|prev| {
                prev.author_id == msg.author_id && (msg.created_at - prev.created_at).abs() <= max_gap_ms
            });
            if !can_continue {
                flush_run(&mut run, &mut sequences);
            }
            run.push(msg);
        }
        flush_run(&mut run, &mut sequences);
    }

    sequences
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn metadata_has_embed_text(metadata: &Value) -> bool {
    let has_text = |value: &Value| {
        value.as_str().is_some_and(|s| !s.trim().is_empty())
            || ["text", "name", "value"].iter().any(|key| {
                value
                    .get(*key)
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty())
            })
    };
    metadata.get("embeds").and_then(Value::as_array).is_some_and(|embeds| {
        embeds.iter().any(|embed| {
            ["title", "description", "url"].iter().any(|key| {
                embed
                    .get(*key)
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty())
            }) || embed
                .get("fields")
                .and_then(Value::as_array)
                .is_some_and(|fields| !fields.is_empty())
                || ["footer", "author", "provider"]
                    .iter()
                    .any(|key| embed.get(*key).is_some_and(has_text))
        })
    })
}

async fn enrich_claimed_components_v2(cfg: &GmwConfig, cipher: &DataCipher, worker_id: &str, msg: &mut ClaimedMessage) {
    let Some(ref token) = cfg.discord_token else {
        return;
    };
    if !msg.content.trim().is_empty() {
        return;
    }
    let mut metadata = msg
        .metadata
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    if metadata_has_embed_text(&metadata) {
        return;
    }
    let Some(raw) = components_v2::fetch_raw_message(token, &msg.channel_id, &msg.id).await else {
        return;
    };
    if !components_v2::merge_raw_message(&mut metadata, &raw) {
        return;
    }
    let text = components_v2::component_text(
        metadata
            .get("components")
            .and_then(Value::as_array)
            .unwrap_or(&Vec::new()),
    );
    let enc_content = if text.is_empty() {
        None
    } else {
        match cipher.encrypt(&text) {
            Ok(enc) => Some(enc),
            Err(err) => {
                tracing::error!(msg_id = %msg.id, %err, "Enriched message content could not be encrypted");
                None
            }
        }
    };
    let metadata_str = metadata.to_string();
    if let Err(err) = db::query!(
        "UPDATE messages
         SET metadata = {metadata_str},
             content = COALESCE({enc_content}, content)
         WHERE id = {msg.id} AND worker_id = {worker_id}"
    )
    .update()
    .await
    {
        tracing::warn!(msg_id = %msg.id, %err, "Failed to persist enriched Components V2 metadata");
        return;
    }
    msg.metadata = Some(metadata_str);
    if enc_content.is_some() {
        msg.content = text;
    }
}

pub async fn run_once(
    cfg: &GmwConfig,
    ai: &AiClient,
    cipher: &DataCipher,
    state: &ModerationWorkerState,
) -> laravel::Result<()> {
    if !ai.is_configured() {
        return Ok(());
    }

    let batch_limit = cfg.ai_analysis_max_batch_size as i64;
    let lease_ms = cfg.ai_analysis_processing_timeout_ms as i64;

    // 0. Reclaim leases abandoned by a worker that died mid-flight.
    //
    // `claim_messages()` hands out a time-boxed lease and nothing swept the
    // expired ones: a process killed while holding a batch left those rows
    // `claimed` forever — invisible to `claim_messages()` (pending/retry_wait
    // only) and to every counter. The SQL function existed with no caller.
    // `abandoned` is the honest outcome, not `llm_error`, which blames the model.
    if let Err(err) = db::query!(
        "WITH expired AS (
            SELECT id FROM messages
            WHERE ai_status = 'claimed'
              AND lease_until IS NOT NULL
              AND lease_until < (extract(epoch from now())*1000)::bigint
            ORDER BY lease_until
            FOR UPDATE SKIP LOCKED
            LIMIT 200
        )
        INSERT INTO analysis_attempts (
            message_id, worker_id, attempt, outcome, error_message, created_at
        )
        SELECT m.id, m.worker_id, m.attempts, 'abandoned',
               'Pemrosesan sebelumnya terhenti sebelum selesai dan perlu dicoba kembali.',
               (extract(epoch from now())*1000)::bigint
        FROM messages m
        JOIN expired e ON e.id = m.id"
    )
    .insert()
    .await
    {
        tracing::warn!(%err, "Failed to record abandoned analysis attempts");
    }

    let max_attempts = cfg.ai_analysis_max_attempts as i32;
    if let Err(err) = db::query!("SELECT reclaim_expired_claims(200, {max_attempts}) AS reclaimed")
        .select_one()
        .await
    {
        tracing::warn!(%err, "Failed to reclaim expired moderation leases");
    }

    // 1. Two-arm CTE recovery for dead & cooled-down error verdicts
    db::query!(
        "WITH dead_rows AS (
            SELECT m.id, m.ready_for_work_at FROM messages m
            WHERE m.ai_status = 'dead'
              AND m.deleted_at IS NULL
              AND m.ready_for_work_at <= (extract(epoch from now())*1000)::bigint
            ORDER BY m.ready_for_work_at, m.id
            LIMIT {batch_limit}
            FOR UPDATE OF m SKIP LOCKED
        ), err_rows AS (
            SELECT m.id, m.ready_for_work_at FROM verdicts v
            JOIN messages m ON m.id = v.message_id
            WHERE v.status = 'error'
              AND v.updated_at <= (extract(epoch from now())*1000)::bigint - 900000
              AND m.ai_status = 'analyzed'
              AND m.deleted_at IS NULL
            ORDER BY m.ready_for_work_at, m.id
            LIMIT {batch_limit}
            FOR UPDATE OF m SKIP LOCKED
        ), recoverable AS (
            SELECT id, ready_for_work_at FROM dead_rows
            UNION ALL
            SELECT id, ready_for_work_at FROM err_rows
        )
        UPDATE messages m SET ai_status = 'retry_wait', worker_id = NULL, lease_until = NULL,
          ready_for_work_at = (extract(epoch from now())*1000)::bigint
        FROM (SELECT id FROM recoverable ORDER BY ready_for_work_at, id LIMIT {batch_limit}) r
        WHERE m.id = r.id"
    )
    .update()
    .await?;

    // 2. Claim batch
    let rows = db::query!(
        "SELECT m.id,
                m.channel_id,
                m.thread_id,
                m.user_id AS author_id,
                COALESCE(m.edited_content, m.content) AS content,
                m.username,
                m.metadata,
                m.reference_message_id,
                m.created_at,
                c.attempts::int AS attempts,
                (a.n IS NOT NULL) AS has_media,
                COALESCE((m.metadata::jsonb -> 'channel' ->> 'nsfw')::boolean, false) AS is_nsfw,
                COALESCE((m.metadata::jsonb -> 'channel' ->> 'private')::boolean, false) AS is_private
         FROM claim_messages({state.worker_id}::text, {batch_limit}::int, {lease_ms}::int) AS c
         JOIN messages m ON m.id = c.id
         LEFT JOIN LATERAL (
             SELECT 1 AS n FROM attachments a WHERE a.message_id = m.id LIMIT 1
         ) a ON true"
    )
    .select()
    .await?;

    if rows.is_empty() {
        return Ok(());
    }

    let mut active = Vec::new();
    let mut skip_ids = Vec::new();

    for r in rows {
        let mut msg = ClaimedMessage {
            id: r.try_get("id")?,
            channel_id: r.try_get("channel_id")?,
            thread_id: r.try_get("thread_id").ok().flatten(),
            author_id: r.try_get("author_id")?,
            content: cipher.decrypt(&r.try_get::<String>("content")?),
            username: r.try_get("username")?,
            metadata: r.try_get("metadata").ok().flatten(),
            reference_message_id: r.try_get("reference_message_id").ok().flatten(),
            created_at: r.try_get("created_at").unwrap_or(0),
            attempts: r.try_get("attempts").unwrap_or(1),
            has_media: r.try_get("has_media").unwrap_or(false),
            is_nsfw: r.try_get("is_nsfw").unwrap_or(false),
            is_private: r.try_get("is_private").unwrap_or(false),
        };
        enrich_claimed_components_v2(cfg, cipher, &state.worker_id, &mut msg).await;

        let should_skip = crate::moderation::eligibility::should_skip_analysis(
            cfg,
            &crate::moderation::eligibility::SkipAnalysisContext {
                channel_id: &msg.channel_id,
                thread_id: msg.thread_id.as_deref(),
                author_id: &msg.author_id,
                is_nsfw: msg.is_nsfw,
                is_private: msg.is_private,
            },
        );

        if should_skip {
            skip_ids.push(msg.id);
        } else {
            active.push(msg);
        }
    }

    if !skip_ids.is_empty() {
        // One statement for the whole batch: the worker_id guard keeps it safe
        // against a row that a peer reclaimed while this worker was deciding.
        let ids_json = serde_json::to_string(&skip_ids).unwrap_or_else(|_| "[]".to_string());
        db::query!(
            "UPDATE messages SET ai_status = 'skipped', worker_id = NULL, lease_until = NULL
             WHERE worker_id = {state.worker_id}
               AND id IN (SELECT jsonb_array_elements_text({ids_json}::jsonb))"
        )
        .update()
        .await?;
    }

    if active.is_empty() {
        return Ok(());
    }

    active.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));

    // 2b. Fetch attachments for all claimed media messages in one query
    let active_id_set: HashSet<String> = active.iter().map(|m| m.id.clone()).collect();
    let media_ids: Vec<String> = active.iter().filter(|m| m.has_media).map(|m| m.id.clone()).collect();
    let mut attachments_by_message: HashMap<String, Vec<StoredAttachment>> = HashMap::new();
    if !media_ids.is_empty() {
        let ids_json = serde_json::to_string(&media_ids).unwrap_or_else(|_| "[]".to_string());
        // An unreadable attachment lookup means the model cannot see media that
        // was posted, so a visual violation is judged on text alone. Degrade,
        // but say so.
        let att_rows = match db::query!(
            "SELECT message_id, filename, COALESCE(uploaded_url, discord_url) AS url, discord_url, type
             FROM attachments
             WHERE message_id IN (SELECT jsonb_array_elements_text({ids_json}::jsonb))"
        )
        .select()
        .await
        {
            Ok(rows) => rows,
            Err(err) => {
                tracing::warn!(%err, "Attachment metadata unavailable; analysing without media");
                Vec::new()
            }
        };
        for a in att_rows {
            let (Ok(mid), Ok(mime), Ok(url)) = (
                a.try_get::<String>("message_id"),
                a.try_get::<String>("type"),
                a.try_get::<String>("url"),
            ) else {
                continue;
            };
            let filename = a.try_get::<String>("filename").unwrap_or_else(|_| "file".to_string());
            let discord_url = a.try_get::<String>("discord_url").unwrap_or_default();
            attachments_by_message.entry(mid).or_default().push(StoredAttachment {
                filename,
                url,
                discord_url,
                content_type: mime,
            });
        }
    }

    // 3. Group active messages by (channel_id, thread_id) and chain sequentially
    let mut by_channel: BTreeMap<(String, Option<String>), Vec<ClaimedMessage>> = BTreeMap::new();
    for msg in active {
        by_channel
            .entry((msg.channel_id.clone(), msg.thread_id.clone()))
            .or_default()
            .push(msg);
    }
    for list in by_channel.values_mut() {
        list.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
    }

    let mut remaining_ids: HashSet<String> = active_id_set.clone();
    let mut last_lease_refresh = Instant::now();
    let lease_refresh_interval = Duration::from_millis((lease_ms as u64 / 3).max(5_000));
    let mut consecutive_llm_errors = 0usize;
    let link_timeout = Duration::from_millis(cfg.ai_link_fetch_timeout_ms.max(1_000));
    let timeout = Duration::from_millis(cfg.ai_analysis_llm_timeout_ms);

    let channel_groups: Vec<_> = by_channel.into_iter().collect();
    for (group_idx, ((ch_id, th_id), channel_msgs)) in channel_groups.iter().enumerate() {
        let min_active_ts = channel_msgs.iter().map(|m| m.created_at).min().unwrap_or(0);
        let max_active_ts = channel_msgs.iter().map(|m| m.created_at).max().unwrap_or(0);

        let mut chain_history = load_channel_history(
            ch_id,
            th_id.as_deref(),
            max_active_ts,
            HISTORY_FETCH_LIMIT,
            &active_id_set,
            cipher,
        )
        .await;

        if channel_msgs.len() > 1 {
            let oldest_loaded_ts = chain_history.iter().map(|m| m.created_at).min().unwrap_or(i64::MAX);
            if oldest_loaded_ts > min_active_ts {
                let mut seen_hist: HashSet<String> = chain_history.iter().map(|m| m.id.clone()).collect();
                for extra in
                    load_channel_history(ch_id, th_id.as_deref(), min_active_ts, 200, &active_id_set, cipher).await
                {
                    if seen_hist.insert(extra.id.clone()) {
                        chain_history.push(extra);
                    }
                }
            }
        }

        let mut known_ids: HashSet<String> = active_id_set.clone();
        for h in &chain_history {
            known_ids.insert(h.id.clone());
        }
        let mut initial_refs: Vec<String> = Vec::new();
        for m in channel_msgs {
            let parsed_meta = m
                .metadata
                .as_deref()
                .and_then(|s| serde_json::from_str::<Value>(s).ok());
            let (r_id, _) = extract_reply_info(m.reference_message_id.as_deref(), parsed_meta.as_ref());
            if let Some(id) = r_id {
                initial_refs.push(id);
            }
        }
        for h in &chain_history {
            if let Some(ref id) = h.reply_to_message_id {
                initial_refs.push(id.clone());
            }
        }
        let ancestors = load_reply_ancestors(ch_id, th_id.as_deref(), initial_refs, &mut known_ids, cipher).await;
        chain_history.extend(ancestors);
        chain_history.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));

        for (idx, msg) in channel_msgs.iter().enumerate() {
            if last_lease_refresh.elapsed() >= lease_refresh_interval {
                refresh_claimed_leases(&state.worker_id, &remaining_ids, lease_ms).await;
                last_lease_refresh = Instant::now();
            }

            let parsed_metadata: Option<Value> = msg
                .metadata
                .as_deref()
                .and_then(|s| serde_json::from_str::<Value>(s).ok());

            let msg_attachments = attachments_by_message.get(&msg.id).map(Vec::as_slice).unwrap_or(&[]);
            let mut att_urls: HashSet<String> = HashSet::new();
            for att in msg_attachments {
                att_urls.insert(att.url.clone());
                if !att.discord_url.is_empty() {
                    att_urls.insert(att.discord_url.clone());
                }
            }

            let links_to_fetch = collect_message_links(&msg.content, parsed_metadata.as_ref(), &att_urls);
            let fetched_links = inspect_links(
                &state.safe_http,
                &state.link_cache,
                &links_to_fetch,
                link_timeout,
                cfg.ai_llm_media_max_concurrent,
            )
            .await;
            let fetched_links_json: Vec<Value> = fetched_links.iter().map(LinkInspection::to_prompt_json).collect();

            let media_candidates = collect_message_media(msg_attachments, parsed_metadata.as_ref(), &fetched_links);
            let media_notes = describe_media_candidates(cfg, ai, &state.safe_http, &media_candidates).await;

            let target_prompt_item =
                build_target_prompt_item(msg, parsed_metadata.as_ref(), &media_notes, &fetched_links_json);

            let prior_for_msg: Vec<ChainMessage> = chain_history
                .iter()
                .filter(|h| (h.created_at < msg.created_at) || (h.created_at == msg.created_at && h.id < msg.id))
                .cloned()
                .collect();

            let mut seq_msgs: Vec<SequenceMessage> = prior_for_msg
                .iter()
                .map(|h| SequenceMessage {
                    id: h.id.clone(),
                    channel_id: h.channel_id.clone(),
                    thread_id: h.thread_id.clone(),
                    author_id: h.author_id.clone(),
                    username: h.username.clone(),
                    content: h.content.clone(),
                    created_at: h.created_at,
                    is_active: false,
                })
                .collect();
            seq_msgs.push(SequenceMessage {
                id: msg.id.clone(),
                channel_id: msg.channel_id.clone(),
                thread_id: msg.thread_id.clone(),
                author_id: msg.author_id.clone(),
                username: msg.username.clone(),
                content: msg.content.clone(),
                created_at: msg.created_at,
                is_active: true,
            });

            let multi_message_sequences = build_multi_message_sequences(&seq_msgs, SPLIT_MESSAGE_WINDOW_MS);
            let mut allowed_related_by_active: HashMap<String, HashSet<String>> = HashMap::new();
            for seq in &multi_message_sequences {
                let hist_set: HashSet<String> = seq.history_message_ids.iter().cloned().collect();
                if hist_set.is_empty() {
                    continue;
                }
                for aid in &seq.active_message_ids {
                    allowed_related_by_active
                        .entry(aid.clone())
                        .or_default()
                        .extend(hist_set.iter().cloned());
                }
            }

            let (reply_to_id, reply_fallback_excerpt) =
                extract_reply_info(msg.reference_message_id.as_deref(), parsed_metadata.as_ref());
            let packed = pack_chain_prompt(
                MODERATION_SYSTEM_PROMPT,
                reply_to_id.as_deref(),
                &target_prompt_item,
                &prior_for_msg,
                &multi_message_sequences,
                cfg.ai_moderation_max_context_tokens,
            );

            let started = Instant::now();
            let mut step_prior_verdict: Option<PriorVerdictSummary> = None;

            match ai
                .complete_text(
                    MODERATION_SYSTEM_PROMPT,
                    &packed.user_prompt,
                    cfg.ai_llm_max_completion_tokens,
                    timeout,
                )
                .await
            {
                Ok(resp) => {
                    consecutive_llm_errors = 0;
                    let duration_ms = started.elapsed().as_millis() as i32;
                    let parsed = parse_batch_response(&resp.text, std::slice::from_ref(&msg.id));
                    if parsed.batch_failed {
                        let err_msg = parsed.batch_error.unwrap_or_else(|| "Batch parse failed".to_string());
                        reschedule_failed(
                            cfg,
                            &state.worker_id,
                            std::slice::from_ref(msg),
                            &err_msg,
                            "parse_error",
                            duration_ms,
                            resp.prompt_tokens,
                        )
                        .await?;
                    } else {
                        persist_verdicts(
                            cfg,
                            &state.worker_id,
                            ai.text_model(),
                            cipher,
                            std::slice::from_ref(msg),
                            &parsed.verdicts,
                            &parsed.missing,
                            &allowed_related_by_active,
                            duration_ms,
                            resp.prompt_tokens,
                        )
                        .await?;

                        if let Some(v) = parsed.verdicts.first()
                            && v.status == VerdictStatus::Deleted
                        {
                            let summary = v
                                .reason
                                .as_deref()
                                .filter(|s| !s.trim().is_empty())
                                .unwrap_or(&v.analysis)
                                .to_string();
                            let pvs = PriorVerdictSummary {
                                status: v.status.as_str().to_string(),
                                categories: v.categories.clone(),
                                summary,
                            };
                            step_prior_verdict = Some(pvs);
                        }
                    }
                    remaining_ids.remove(&msg.id);
                }
                Err(err) => {
                    consecutive_llm_errors += 1;
                    let duration_ms = started.elapsed().as_millis() as i32;
                    let err_str = err.to_string();
                    reschedule_failed(
                        cfg,
                        &state.worker_id,
                        std::slice::from_ref(msg),
                        &err_str,
                        "llm_error",
                        duration_ms,
                        None,
                    )
                    .await?;
                    remaining_ids.remove(&msg.id);

                    if consecutive_llm_errors >= 2 {
                        let mut rest: Vec<ClaimedMessage> = channel_msgs[idx + 1..].to_vec();
                        for (_, next_msgs) in &channel_groups[group_idx + 1..] {
                            rest.extend(next_msgs.iter().cloned());
                        }
                        if !rest.is_empty() {
                            reschedule_failed(cfg, &state.worker_id, &rest, &err_str, "llm_error", 0, None).await?;
                        }
                        return Ok(());
                    }
                }
            }

            // Chain forward: subsequent messages in this channel/thread see this
            // message, its cues, and its freshly produced verdict.
            chain_history.push(ChainMessage {
                id: msg.id.clone(),
                channel_id: msg.channel_id.clone(),
                thread_id: msg.thread_id.clone(),
                author_id: msg.author_id.clone(),
                username: msg.username.clone(),
                display_name: extract_display_name(parsed_metadata.as_ref(), &msg.username),
                content: msg.content.clone(),
                created_at: msg.created_at,
                reply_to_message_id: reply_to_id,
                reply_fallback_excerpt,
                cues: extract_history_cues(parsed_metadata.as_ref(), &fetched_links, &media_notes),
                prior_verdict: step_prior_verdict,
            });
        }
    }

    Ok(())
}

fn build_target_prompt_item(
    msg: &ClaimedMessage,
    parsed_metadata: Option<&Value>,
    media_notes: &[String],
    fetched_links_json: &[Value],
) -> Value {
    let display_nick = parsed_metadata
        .and_then(|v| {
            v.pointer("/member/displayName")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
        })
        .unwrap_or_else(|| msg.username.clone());

    let channel_name = parsed_metadata
        .and_then(|v| v.pointer("/channel/name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let channel_topic = parsed_metadata
        .and_then(|v| v.pointer("/channel/topic"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let details = parsed_metadata
        .map(crate::discord::metadata::details_for_prompt)
        .unwrap_or_else(|| json!({}));

    let content = if !msg.content.trim().is_empty() {
        msg.content.clone()
    } else {
        let component_text = parsed_metadata
            .and_then(|v| v.get("componentText").and_then(Value::as_str).map(ToOwned::to_owned))
            .or_else(|| {
                parsed_metadata
                    .and_then(|v| v.get("components").and_then(Value::as_array))
                    .map(|items| components_v2::component_text(items))
            })
            .unwrap_or_default();
        component_text.chars().take(4000).collect()
    };

    json!({
        "message_id": msg.id,
        "channel_id": msg.channel_id,
        "channel_name": channel_name,
        "channel_topic": channel_topic,
        "author_id": msg.author_id,
        "username": msg.username,
        "display_name": display_nick,
        "content": content,
        "created_at": msg.created_at,
        "media_descriptions": media_notes,
        "fetched_links": fetched_links_json,
        "details": details,
    })
}

fn row_to_chain_message(r: &laravel::db::Row, cipher: &DataCipher) -> Option<ChainMessage> {
    let id: String = r.try_get("id").ok()?;
    let channel_id: String = r.try_get("channel_id").ok()?;
    let thread_id: Option<String> = r.try_get("thread_id").ok().flatten();
    let author_id: String = r.try_get("user_id").unwrap_or_default();
    let username: String = r.try_get("username").unwrap_or_default();
    let content = cipher.decrypt(&r.try_get::<String>("content").unwrap_or_default());
    let created_at: i64 = r.try_get("created_at").unwrap_or(0);
    let reference_message_id: Option<String> = r.try_get("reference_message_id").ok().flatten();
    let metadata_raw: Option<String> = r.try_get("metadata").ok().flatten();
    let parsed_meta = metadata_raw
        .as_deref()
        .and_then(|s| serde_json::from_str::<Value>(s).ok());

    let display_name = extract_display_name(parsed_meta.as_ref(), &username);
    let (reply_to_message_id, reply_fallback_excerpt) =
        extract_reply_info(reference_message_id.as_deref(), parsed_meta.as_ref());
    let cues = extract_history_cues(parsed_meta.as_ref(), &[], &[]);

    let verdict_status: Option<String> = r.try_get("verdict_status").ok().flatten();
    let prior_verdict = match verdict_status.as_deref() {
        Some("deleted") => {
            let enc_reason: Option<String> = r.try_get("verdict_reason").ok().flatten();
            let enc_analysis: Option<String> = r.try_get("verdict_analysis").ok().flatten();
            let reason = enc_reason
                .as_deref()
                .map(|s| cipher.decrypt(s))
                .filter(|s| !s.trim().is_empty());
            let summary = reason
                .or_else(|| {
                    enc_analysis
                        .as_deref()
                        .map(|s| cipher.decrypt(s))
                        .filter(|s| !s.trim().is_empty())
                })
                .unwrap_or_default();
            let categories: Vec<String> = r
                .try_get::<Option<String>>("verdict_categories_json")
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
                .unwrap_or_default();
            Some(PriorVerdictSummary {
                status: "deleted".to_string(),
                categories,
                summary,
            })
        }
        _ => None,
    };

    Some(ChainMessage {
        id,
        channel_id,
        thread_id,
        author_id,
        username,
        display_name,
        content,
        created_at,
        reply_to_message_id,
        reply_fallback_excerpt,
        cues,
        prior_verdict,
    })
}

async fn load_channel_history(
    ch_id: &str,
    th_id: Option<&str>,
    max_ts: i64,
    limit: i64,
    exclude_ids: &HashSet<String>,
    cipher: &DataCipher,
) -> Vec<ChainMessage> {
    let rows_res = match th_id {
        Some(tid) => {
            db::query!(
                "SELECT m.id, m.channel_id, m.thread_id, m.user_id, m.username,
                        COALESCE(m.edited_content, m.content) AS content,
                        m.created_at, m.reference_message_id, m.metadata,
                        v.status AS verdict_status,
                        v.reason AS verdict_reason,
                        v.analysis AS verdict_analysis,
                        to_json(v.categories)::text AS verdict_categories_json
                 FROM messages m
                 LEFT JOIN verdicts v ON v.message_id = m.id
                 WHERE m.channel_id = {ch_id}
                   AND m.thread_id = {tid}
                   AND m.deleted_at IS NULL
                   AND m.created_at <= {max_ts}
                 ORDER BY m.created_at DESC, m.id DESC
                 LIMIT {limit}"
            )
            .select()
            .await
        }
        None => {
            db::query!(
                "SELECT m.id, m.channel_id, m.thread_id, m.user_id, m.username,
                        COALESCE(m.edited_content, m.content) AS content,
                        m.created_at, m.reference_message_id, m.metadata,
                        v.status AS verdict_status,
                        v.reason AS verdict_reason,
                        v.analysis AS verdict_analysis,
                        to_json(v.categories)::text AS verdict_categories_json
                 FROM messages m
                 LEFT JOIN verdicts v ON v.message_id = m.id
                 WHERE m.channel_id = {ch_id}
                   AND m.thread_id IS NULL
                   AND m.deleted_at IS NULL
                   AND m.created_at <= {max_ts}
                 ORDER BY m.created_at DESC, m.id DESC
                 LIMIT {limit}"
            )
            .select()
            .await
        }
    };

    let rows = match rows_res {
        Ok(rows) => rows,
        Err(err) => {
            tracing::warn!(%ch_id, %err, "Conversation history unavailable; analysing without it");
            return Vec::new();
        }
    };

    let mut out = Vec::new();
    for r in rows {
        let Some(msg) = row_to_chain_message(&r, cipher) else {
            continue;
        };
        if exclude_ids.contains(&msg.id) {
            continue;
        }
        out.push(msg);
    }
    out
}

async fn load_reply_ancestors(
    ch_id: &str,
    th_id: Option<&str>,
    initial_refs: Vec<String>,
    known_ids: &mut HashSet<String>,
    cipher: &DataCipher,
) -> Vec<ChainMessage> {
    let mut ancestors = Vec::new();
    let mut frontier: Vec<String> = initial_refs
        .into_iter()
        .filter(|id| !id.trim().is_empty() && !known_ids.contains(id))
        .collect();

    for _ in 0..MAX_REPLY_DEPTH {
        if frontier.is_empty() {
            break;
        }
        let ids_json = serde_json::to_string(&frontier).unwrap_or_else(|_| "[]".to_string());
        let rows_res = match th_id {
            Some(tid) => {
                db::query!(
                    "SELECT m.id, m.channel_id, m.thread_id, m.user_id, m.username,
                            COALESCE(m.edited_content, m.content) AS content,
                            m.created_at, m.reference_message_id, m.metadata,
                            v.status AS verdict_status,
                            v.reason AS verdict_reason,
                            v.analysis AS verdict_analysis,
                            to_json(v.categories)::text AS verdict_categories_json
                     FROM messages m
                     LEFT JOIN verdicts v ON v.message_id = m.id
                     WHERE m.channel_id = {ch_id}
                       AND m.thread_id = {tid}
                       AND m.deleted_at IS NULL
                       AND m.id IN (SELECT jsonb_array_elements_text({ids_json}::jsonb))"
                )
                .select()
                .await
            }
            None => {
                db::query!(
                    "SELECT m.id, m.channel_id, m.thread_id, m.user_id, m.username,
                            COALESCE(m.edited_content, m.content) AS content,
                            m.created_at, m.reference_message_id, m.metadata,
                            v.status AS verdict_status,
                            v.reason AS verdict_reason,
                            v.analysis AS verdict_analysis,
                            to_json(v.categories)::text AS verdict_categories_json
                     FROM messages m
                     LEFT JOIN verdicts v ON v.message_id = m.id
                     WHERE m.channel_id = {ch_id}
                       AND m.thread_id IS NULL
                       AND m.deleted_at IS NULL
                       AND m.id IN (SELECT jsonb_array_elements_text({ids_json}::jsonb))"
                )
                .select()
                .await
            }
        };

        let rows = match rows_res {
            Ok(rows) => rows,
            Err(err) => {
                tracing::warn!(%ch_id, %err, "Reply ancestor lookup unavailable");
                break;
            }
        };

        let mut next_frontier = Vec::new();
        for r in rows {
            let Some(msg) = row_to_chain_message(&r, cipher) else {
                continue;
            };
            if !known_ids.insert(msg.id.clone()) {
                continue;
            }
            if let Some(ref parent_id) = msg.reply_to_message_id
                && !known_ids.contains(parent_id)
            {
                next_frontier.push(parent_id.clone());
            }
            ancestors.push(msg);
        }
        frontier = next_frontier;
    }

    ancestors
}

async fn refresh_claimed_leases(worker_id: &str, remaining_ids: &HashSet<String>, lease_ms: i64) {
    if remaining_ids.is_empty() {
        return;
    }
    let ids: Vec<&str> = remaining_ids.iter().map(String::as_str).collect();
    let ids_json = serde_json::to_string(&ids).unwrap_or_else(|_| "[]".to_string());
    if let Err(err) = db::query!(
        "UPDATE messages
         SET lease_until = (extract(epoch from now()) * 1000)::bigint + {lease_ms}
         WHERE worker_id = {worker_id}
           AND ai_status = 'claimed'
           AND id IN (SELECT jsonb_array_elements_text({ids_json}::jsonb))"
    )
    .update()
    .await
    {
        tracing::warn!(%err, "Failed to refresh claimed message leases");
    }
}

#[allow(clippy::too_many_arguments)]
async fn persist_verdicts(
    cfg: &GmwConfig,
    worker_id: &str,
    model_name: &str,
    cipher: &DataCipher,
    active: &[ClaimedMessage],
    verdicts: &[ParsedVerdict],
    missing: &[String],
    allowed_related_by_active: &HashMap<String, HashSet<String>>,
    duration_ms: i32,
    prompt_tokens: Option<i32>,
) -> laravel::Result<()> {
    let ts = now_ms();
    let missing_set: HashSet<&str> = missing.iter().map(String::as_str).collect();
    let attempts_by_id: HashMap<&str, i32> = active.iter().map(|m| (m.id.as_str(), m.attempts)).collect();

    db::transaction(async |_tx| {
        let mut persisted_verdict_ids: HashSet<&str> = HashSet::new();
        for v in verdicts {
            let status_str = v.status.as_str();
            let action_str = if v.status == crate::moderation::parser::VerdictStatus::Error {
                None
            } else {
                Some(v.action.as_str())
            };
            let score = v.score;
            let confidence = v.confidence;
            let duration_i64 = i64::from(duration_ms);
            let flags_json = serde_json::to_string(&v.flags).unwrap_or_else(|_| "[]".to_string());
            let cats_json = serde_json::to_string(&v.categories).unwrap_or_else(|_| "[]".to_string());
            // A verdict that cannot be encrypted is not stored: writing it in the
            // clear would leak the very analysis the cipher protects.
            let (Ok(enc_analysis), Ok(enc_reason), Ok(enc_evidence), Ok(enc_chain)) = (
                cipher.encrypt(&v.analysis),
                cipher.encrypt_opt(v.reason.as_deref()),
                cipher.encrypt_string_vec(&v.evidence),
                encrypt_reasoning_chain(cipher, &v.reasoning_chain),
            ) else {
                tracing::error!(message_id = %v.message_id, "Verdict could not be encrypted; skipping");
                continue;
            };
            let enc_evidence_json = serde_json::to_string(&enc_evidence).unwrap_or_else(|_| "[]".to_string());
            let enc_chain_json = serde_json::to_string(&enc_chain).unwrap_or_else(|_| "[]".to_string());
            let attempt_num = attempts_by_id.get(v.message_id.as_str()).copied().unwrap_or(1);
            let failed = v.status == VerdictStatus::Error;
            let (next_status, ready_at) = retry_schedule(cfg, attempt_num, ts);
            let processing_status = if failed { next_status } else { "analyzed" };
            let next_attempt = if failed { ready_at } else { 0 };
            let analyzed_at = (!failed).then_some(ts);
            let attempt_error = v.per_message_error.as_deref().or(failed.then_some("Invalid model verdict"));
            let safe_error = public_error_summary(attempt_error);
            let outcome = verdict_attempt_outcome(v.status);

            // Claim the write before touching the verdict: if the lease was
            // reclaimed or an edit cleared worker_id, another worker owns this
            // message now and this stale verdict must not overwrite its result.
            let updated = db::query!(
                "UPDATE messages
                 SET ai_status = CASE WHEN deleted_at IS NOT NULL THEN 'skipped' ELSE {processing_status} END,
                     ai_analyzed_at = {analyzed_at},
                     ai_analysis_duration_ms = {duration_i64},
                     ready_for_work_at = {next_attempt},
                     last_error = {safe_error},
                     worker_id = NULL,
                     lease_until = NULL
                 WHERE id = {v.message_id} AND worker_id = {worker_id}"
            )
            .update()
            .await?;
            if updated == 0 {
                tracing::debug!(message_id = %v.message_id, "Skipping verdict: message lease was lost");
                continue;
            }

            db::query!(
                "INSERT INTO verdicts (
                    message_id, status, reason, score, confidence, flags, categories,
                    analysis, evidence, reasoning_chain, model, action, duration_ms, policy_version,
                    created_at, updated_at, auto_delete_attempts
                 ) VALUES (
                    {v.message_id}, {status_str}, {enc_reason}, {score}, {confidence},
                    ARRAY(SELECT jsonb_array_elements_text({flags_json}::jsonb)),
                    ARRAY(SELECT jsonb_array_elements_text({cats_json}::jsonb)),
                    {enc_analysis}, {enc_evidence_json}::jsonb, {enc_chain_json}::jsonb, {model_name}, {action_str},
                    {duration_ms}, {v.policy_version}, {ts}, {ts}, 0
                 )
                 ON CONFLICT (message_id) DO UPDATE SET
                    status = EXCLUDED.status,
                    reason = EXCLUDED.reason,
                    score = EXCLUDED.score,
                    confidence = EXCLUDED.confidence,
                    flags = EXCLUDED.flags,
                    categories = EXCLUDED.categories,
                    analysis = EXCLUDED.analysis,
                    evidence = EXCLUDED.evidence,
                    reasoning_chain = EXCLUDED.reasoning_chain,
                    model = EXCLUDED.model,
                    action = EXCLUDED.action,
                    duration_ms = EXCLUDED.duration_ms,
                    policy_version = EXCLUDED.policy_version,
                    updated_at = EXCLUDED.updated_at,
                    auto_delete_state = NULL,
                    auto_delete_claimed_at = NULL,
                    auto_delete_attempts = 0"
            )
            .insert()
            .await?;

            db::query!(
                "INSERT INTO analysis_attempts (
                    message_id, worker_id, attempt, outcome, error_message, duration_ms, model, prompt_tokens, created_at
                 ) VALUES (
                    {v.message_id}, {worker_id}, {attempt_num}, {outcome}, {safe_error}, {duration_ms}, {model_name}, {prompt_tokens}, {ts}
                 )"
            )
            .insert()
            .await?;

            persisted_verdict_ids.insert(v.message_id.as_str());
        }

        // Retroactively promote validated earlier split-message fragments to deleted.
        // Only an already-analyzed clean/error verdict is promoted, and only for a
        // non-skipped message from the same author: a normal message that already
        // has a clean verdict must not be overwritten blindly, skipped rows are
        // never touched, and a deleted verdict keeps its enforcement state.
        let already_deleted_in_batch: HashSet<&str> = verdicts
            .iter()
            .filter(|v| v.status == VerdictStatus::Deleted)
            .map(|v| v.message_id.as_str())
            .collect();
        let mut promoted_ids: HashSet<String> = HashSet::new();

        for v in verdicts {
            if !persisted_verdict_ids.contains(v.message_id.as_str()) {
                continue;
            }
            if v.status != VerdictStatus::Deleted
                || v.action != VerdictAction::DeleteMessage
                || v.related_message_ids.is_empty()
            {
                continue;
            }
            let Some(allowed) = allowed_related_by_active.get(&v.message_id) else {
                continue;
            };
            let mut promo_flags = v.flags.clone();
            if !promo_flags.iter().any(|f| f == SPLIT_MESSAGE_BYPASS_FLAG) {
                promo_flags.push(SPLIT_MESSAGE_BYPASS_FLAG.to_string());
            }
            let flags_json = serde_json::to_string(&promo_flags).unwrap_or_else(|_| "[]".to_string());
            let cats_json = serde_json::to_string(&v.categories).unwrap_or_else(|_| "[]".to_string());
            let base_reason = v.reason.as_deref().unwrap_or(&v.analysis);
            let promo_reason = format!(
                "Fragmen split-message yang terhubung dengan pesan {}: {base_reason}",
                v.message_id
            );
            let promo_analysis = format!(
                "Pesan ini ditandai bersama pesan {} sebagai bagian dari rangkaian split-message. Analisis pesan utama: {}",
                v.message_id, v.analysis
            );
            // A verdict that cannot be encrypted is not stored: writing it in the
            // clear would leak the very analysis the cipher protects.
            let (Ok(enc_analysis), Ok(enc_reason), Ok(enc_evidence), Ok(enc_chain)) = (
                cipher.encrypt(&promo_analysis),
                cipher.encrypt(&promo_reason),
                cipher.encrypt_string_vec(&v.evidence),
                encrypt_reasoning_chain(cipher, &v.reasoning_chain),
            ) else {
                tracing::error!(message_id = %v.message_id, "Verdict could not be encrypted; skipping");
                continue;
            };
            let enc_evidence_json = serde_json::to_string(&enc_evidence).unwrap_or_else(|_| "[]".to_string());
            let enc_chain_json = serde_json::to_string(&enc_chain).unwrap_or_else(|_| "[]".to_string());
            let score = v.score;
            let confidence = v.confidence;

            for rid in &v.related_message_ids {
                if !allowed.contains(rid)
                    || already_deleted_in_batch.contains(rid.as_str())
                    || promoted_ids.contains(rid)
                {
                    continue;
                }

                let updated = db::query!(
                    "UPDATE verdicts v
                     SET status = 'deleted',
                         reason = {enc_reason},
                         score = {score},
                         confidence = {confidence},
                         flags = ARRAY(SELECT jsonb_array_elements_text({flags_json}::jsonb)),
                         categories = ARRAY(SELECT jsonb_array_elements_text({cats_json}::jsonb)),
                         analysis = {enc_analysis},
                         evidence = {enc_evidence_json}::jsonb,
                         reasoning_chain = {enc_chain_json}::jsonb,
                         model = {model_name},
                         action = 'delete_message',
                         duration_ms = {duration_ms},
                         policy_version = {v.policy_version},
                         updated_at = {ts},
                         auto_delete_state = NULL,
                         auto_delete_claimed_at = NULL,
                         auto_delete_attempts = 0
                     FROM messages m
                     WHERE v.message_id = {rid}
                       AND m.id = v.message_id
                       AND v.status IN ('clean', 'error')
                       AND m.deleted_at IS NULL
                       AND m.ai_status = 'analyzed'
                       AND m.user_id = (SELECT user_id FROM messages WHERE id = {v.message_id})
                     RETURNING v.message_id"
                )
                .select()
                .await?;
                if !updated.is_empty() {
                    promoted_ids.insert(rid.clone());
                }
            }
        }

        // One UPDATE and one INSERT for every message the model omitted, instead
        // of a pair per message. `error` is JSON null when absent so the recordset
        // column stays typed `text`.
        let missing_rows: Vec<Value> = active
            .iter()
            .filter(|msg| missing_set.contains(msg.id.as_str()))
            .map(|msg| {
                let (next_status, ready_at) = retry_schedule(cfg, msg.attempts, ts);
                json!({
                    "id": msg.id,
                    "attempt": msg.attempts,
                    "status": next_status,
                    "ready_at": ready_at,
                    "error": public_error_summary(Some("Missing verdict in model response")),
                })
            })
            .collect();

        if !missing_rows.is_empty() {
            let rows_json = serde_json::to_string(&missing_rows).unwrap_or_else(|_| "[]".to_string());
            db::query!(
                "WITH updated AS (
                    UPDATE messages m
                    SET ai_status = CASE WHEN m.deleted_at IS NOT NULL THEN 'skipped' ELSE r.status END,
                        ready_for_work_at = r.ready_at,
                        last_error = r.error,
                        worker_id = NULL,
                        lease_until = NULL
                    FROM jsonb_to_recordset({rows_json}::jsonb)
                      AS r(id text, attempt int, status text, ready_at bigint, error text)
                    WHERE m.id = r.id AND m.worker_id = {worker_id}
                    RETURNING m.id, r.attempt, r.error
                 )
                 INSERT INTO analysis_attempts (
                     message_id, worker_id, attempt, outcome, error_message, duration_ms, model, prompt_tokens, created_at
                 )
                 SELECT id, {worker_id}, attempt, 'parse_error', error, {duration_ms}, {model_name}, {prompt_tokens}, {ts}
                 FROM updated"
            )
            .insert()
            .await?;
        }

        Ok(())
    })
    .await
}

async fn reschedule_failed(
    cfg: &GmwConfig,
    worker_id: &str,
    active: &[ClaimedMessage],
    error_msg: &str,
    outcome: &str,
    duration_ms: i32,
    prompt_tokens: Option<i32>,
) -> laravel::Result<()> {
    let ts = now_ms();
    let safe_error = public_error_summary(Some(error_msg));
    let rows: Vec<Value> = active
        .iter()
        .map(|msg| {
            let (next_status, ready_at) = retry_schedule(cfg, msg.attempts, ts);
            json!({
                "id": msg.id,
                "attempt": msg.attempts,
                "status": next_status,
                "ready_at": ready_at,
                "error": safe_error,
            })
        })
        .collect();

    if rows.is_empty() {
        return Ok(());
    }

    let rows_json = serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_string());
    db::query!(
        "WITH updated AS (
            UPDATE messages m
            SET ai_status = CASE WHEN m.deleted_at IS NOT NULL THEN 'skipped' ELSE r.status END,
                ready_for_work_at = r.ready_at,
                last_error = r.error,
                worker_id = NULL,
                lease_until = NULL
            FROM jsonb_to_recordset({rows_json}::jsonb)
              AS r(id text, attempt int, status text, ready_at bigint, error text)
            WHERE m.id = r.id AND m.worker_id = {worker_id}
            RETURNING m.id, r.attempt, r.error
         )
         INSERT INTO analysis_attempts (
             message_id, worker_id, attempt, outcome, error_message, duration_ms, prompt_tokens, created_at
         )
         SELECT id, {worker_id}, attempt, {outcome}, error, {duration_ms}, {prompt_tokens}, {ts}
         FROM updated"
    )
    .insert()
    .await?;

    Ok(())
}

fn verdict_attempt_outcome(status: VerdictStatus) -> &'static str {
    if status == VerdictStatus::Error {
        "parse_error"
    } else {
        "success"
    }
}

fn retry_schedule(cfg: &GmwConfig, attempt: i32, now: i64) -> (&'static str, i64) {
    let state = if attempt >= cfg.ai_analysis_max_attempts as i32 {
        "dead"
    } else {
        "retry_wait"
    };
    let exp = 2i64.pow((attempt - 1).clamp(0, 20) as u32);
    let delay = (cfg.ai_analysis_retry_backoff_ms as i64)
        .saturating_mul(exp)
        .min(900_000);
    (state, now.saturating_add(delay))
}

#[cfg(test)]
mod tests {
    use super::{
        ClaimedMessage, StoredAttachment, build_target_prompt_item, collect_message_links, collect_message_media,
        persist_verdicts, reschedule_failed, retry_schedule, verdict_attempt_outcome,
    };
    use crate::config::gmw::GmwConfig;
    use crate::moderation::links::{DiscoveredMedia, LinkInspection};
    use crate::moderation::parser::{VerdictStatus, parse_batch_response};
    use crate::moderation::vision::MediaKind;
    use crate::support::crypto::DataCipher;
    use laravel::config::Env;
    use laravel::db;
    use serde_json::json;
    use std::collections::{HashMap, HashSet};

    #[test]
    fn collect_message_links_dedupes_caps_and_skips_attachments() {
        let mut att_urls = HashSet::new();
        att_urls.insert("https://cdn.discordapp.com/attachments/1/2/a.png".to_string());
        let meta = json!({
            "links": [
                "https://cdn.discordapp.com/attachments/1/2/a.png",
                "https://sonorahq.org/",
                "https://demo.webly.site/app"
            ],
            "forwarded": [{
                "content": "cek https://forwarded.example/page dan https://sonorahq.org/",
                "embeds": [],
                "components": []
            }]
        });
        let links = collect_message_links(
            "Nemu project https://sonorahq.org/ dan https://extra.example/1 https://extra.example/2 https://extra.example/3",
            Some(&meta),
            &att_urls,
        );
        assert_eq!(links.len(), 5);
        assert!(
            !links
                .iter()
                .any(|link| link == "https://cdn.discordapp.com/attachments/1/2/a.png")
        );
        assert_eq!(links[0], "https://sonorahq.org/");
    }

    #[test]
    fn collect_message_media_includes_reply_embeds() {
        let attachments = vec![];
        let meta = json!({
            "reply": {
                "username": "sari",
                "content": "cek ini",
                "embeds": [{
                    "kind": "rich",
                    "image": { "url": "https://cdn.example/reply-img.png" }
                }]
            }
        });
        let fetched = vec![];
        let media = collect_message_media(&attachments, Some(&meta), &fetched);
        assert_eq!(media.len(), 1);
        assert_eq!(media[0].url, "https://cdn.example/reply-img.png");
        assert_eq!(media[0].label, "gambar embed");
    }

    #[test]
    fn collect_message_media_prioritizes_embeds_over_metadata_attachments() {
        let attachments = vec![];
        let meta = json!({
            "embeds": [{
                "kind": "rich",
                "image": { "url": "https://cdn.example/embed.png" }
            }],
            "attachments": (0..10).map(|i| {
                json!({ "url": format!("https://cdn.example/att-{}.png", i), "contentType": "image/png", "filename": format!("att-{}.png", i) })
            }).collect::<Vec<_>>(),
            "stickers": []
        });
        let fetched = vec![];
        let media = collect_message_media(&attachments, Some(&meta), &fetched);
        assert_eq!(media.len(), 6);
        // Embed should be first because we pushed it before metadata attachments.
        assert_eq!(media[0].url, "https://cdn.example/embed.png");
        assert_eq!(media[0].label, "gambar embed");
    }

    #[test]
    fn collect_message_media_handles_images_gifs_videos_stickers_and_links() {
        let attachments = vec![
            StoredAttachment {
                filename: "clip.mp4".into(),
                url: "https://cdn.example/clip.mp4".into(),
                discord_url: "https://cdn.discordapp.com/clip.mp4".into(),
                content_type: "video/mp4".into(),
            },
            StoredAttachment {
                filename: "anim.gif".into(),
                url: "https://cdn.example/anim.gif".into(),
                discord_url: "https://cdn.example/anim.gif".into(),
                content_type: "image/gif".into(),
            },
        ];
        let meta = json!({
            "attachments": [
                { "filename": "clip.mp4", "contentType": "video/mp4", "url": "https://cdn.discordapp.com/clip.mp4" },
                { "filename": "anim.gif", "contentType": "image/gif", "url": "https://cdn.example/anim.gif" }
            ],
            "embeds": [{
                "kind": "gifv",
                "video": { "url": "https://media.tenor.com/abc.mp4" },
                "thumbnail": { "url": "https://media.tenor.com/abc.png" }
            }],
            "stickers": [
                { "name": "wave", "format": "png", "url": "https://cdn.discordapp.com/stickers/1.png" },
                { "name": "lottie_skip", "format": "lottie", "url": "https://cdn.discordapp.com/stickers/2.json" }
            ]
        });
        let fetched = vec![LinkInspection {
            url: "https://example.com/pic.png".into(),
            final_url: None,
            status: Some(200),
            fetch_status: "media".into(),
            content_type: Some("image/png".into()),
            title: None,
            site_name: None,
            description: None,
            text_excerpt: None,
            has_password_form: false,
            note: None,
            discovered_media: vec![DiscoveredMedia {
                url: "https://example.com/pic.png".into(),
                fallback_image_url: None,
                is_gif: false,
                is_video: false,
                label: "gambar dari tautan".into(),
            }],
        }];

        let media = collect_message_media(&attachments, Some(&meta), &fetched);
        assert_eq!(media.len(), 5);
        assert_eq!(media[0].kind, MediaKind::Video);
        assert_eq!(
            media[0].alternate_url.as_deref(),
            Some("https://cdn.discordapp.com/clip.mp4")
        );
        assert_eq!(media[1].kind, MediaKind::Gif);
        assert_eq!(media[2].kind, MediaKind::Video);
        assert_eq!(media[2].label, "GIF embed");
        assert_eq!(
            media[2].fallback_image_url.as_deref(),
            Some("https://media.tenor.com/abc.png")
        );
        assert_eq!(media[3].kind, MediaKind::Sticker);
        assert_eq!(media[4].kind, MediaKind::Image);
    }

    #[test]
    fn error_verdicts_do_not_count_as_successful_analysis_attempts() {
        assert_eq!(verdict_attempt_outcome(VerdictStatus::Error), "parse_error");
        assert_eq!(verdict_attempt_outcome(VerdictStatus::Clean), "success");
        assert_eq!(verdict_attempt_outcome(VerdictStatus::Deleted), "success");
    }

    #[test]
    fn failed_analysis_retries_back_off_and_stop_at_the_attempt_limit() {
        let cfg = GmwConfig::from_env_lookup(|_| None).expect("default config");
        let (_, first) = retry_schedule(&cfg, 1, 1000);
        let (_, second) = retry_schedule(&cfg, 2, 1000);
        assert!(first > 1000);
        assert!(second >= first);
        let (state, next) = retry_schedule(&cfg, cfg.ai_analysis_max_attempts as i32, 1000);
        assert_eq!(state, "dead");
        assert!(next <= 901_000);
    }

    #[tokio::test]
    async fn failed_attempts_are_recorded_and_success_clears_retry_state() {
        // Prefer the dedicated fixture database, but fall back to the database the
        // rest of the suite already uses. CI provides `DATABASE_URL` and does not set
        // this variable, so without the fallback the test silently skipped there and
        // the assertions never ran.
        let database_url =
            match std::env::var("GMW_DETAIL_TEST_DATABASE_URL").or_else(|_| std::env::var("DATABASE_URL")) {
                Ok(url) => url,
                Err(_) => {
                    // A skipped test is a green tick over assertions that never ran;
                    // in CI that hides regressions, so there it must fail.
                    assert!(
                        std::env::var("CI").is_err(),
                        "no database for the worker test: set GMW_DETAIL_TEST_DATABASE_URL or DATABASE_URL"
                    );
                    eprintln!(
                        "Skipped: set GMW_DETAIL_TEST_DATABASE_URL or DATABASE_URL to a disposable \
                     fixture database"
                    );
                    return;
                }
            };
        let app = laravel::Application::configure()
            .replace_env(Env::default())
            .with_envs([
                ("APP_ENV", "testing"),
                ("APP_BASE_PATH", env!("CARGO_MANIFEST_DIR")),
                ("CACHE_STORE", "memory"),
                ("BROADCAST_CONNECTION", "discard"),
                ("OTEL_SDK_DISABLED", "true"),
                ("DATABASE_URL", database_url.as_str()),
            ])
            .create();
        let cfg = GmwConfig::from_env_lookup(|_| None).unwrap();
        let cipher = DataCipher::disabled();
        let message = ClaimedMessage {
            id: format!("worker-details-{}", uuid::Uuid::new_v4()),
            channel_id: "fixture-channel".into(),
            thread_id: None,
            author_id: "fixture-user".into(),
            content: "halo semua".into(),
            username: "fixture-name".into(),
            metadata: None,
            reference_message_id: None,
            created_at: 1000,
            attempts: 1,
            has_media: false,
            is_nsfw: false,
            is_private: false,
        };
        let worker_id = "fixture-worker";
        // This test builds its own application, so it must create the schema the
        // way the shared harness does; without it the insert below fails on a
        // database that was never migrated.
        app.scope(async || {
            // This test builds its own application, so it must create the schema
            // the way the shared harness does; without it the insert below fails
            // on a database that was never migrated.
            crate::testing::ensure_schema().await;
            db::query!(
                "INSERT INTO messages (id, guild_id, channel_id, user_id, username, content, created_at, ai_status, attempts, worker_id)
                 VALUES ({message.id}, 'fixture-guild', {message.channel_id}, {message.author_id}, {message.username}, {message.content}, 1000, 'claimed', 1, {worker_id})"
            ).insert().await.unwrap();
            let malformed = serde_json::json!([{ "message_id": message.id, "status": "clean", "confidence": 0.99 }]);
            let parsed = parse_batch_response(&malformed.to_string(), std::slice::from_ref(&message.id));
            persist_verdicts(&cfg, worker_id, "fixture-model", &cipher, std::slice::from_ref(&message), &parsed.verdicts, &[], &HashMap::new(), 100, None).await.unwrap();
            let row = db::query!("SELECT ai_status, last_error FROM messages WHERE id = {message.id}").select_one().await.unwrap().unwrap();
            assert_eq!(row.try_get::<String>("ai_status").unwrap(), "retry_wait");
            assert!(!row.try_get::<String>("last_error").unwrap().is_empty());

            // Provider failures must use an outcome accepted by the actual schema.
            db::query!("UPDATE messages SET worker_id = {worker_id}, ai_status = 'claimed' WHERE id = {message.id}").update().await.unwrap();
            reschedule_failed(&cfg, worker_id, std::slice::from_ref(&message), "HTTP 503 api_key=do-not-store", "llm_error", 120, None).await.unwrap();
            db::query!("UPDATE messages SET worker_id = {worker_id}, ai_status = 'claimed' WHERE id = {message.id}").update().await.unwrap();
            persist_verdicts(&cfg, worker_id, "fixture-model", &cipher, std::slice::from_ref(&message), &[], std::slice::from_ref(&message.id), &HashMap::new(), 100, None).await.unwrap();

            db::query!("UPDATE messages SET worker_id = {worker_id}, ai_status = 'claimed' WHERE id = {message.id}").update().await.unwrap();
            let valid = serde_json::json!([{ "message_id": message.id, "status": "clean", "analysis": "Sapaan biasa tanpa pelanggaran aturan." }]);
            let parsed = parse_batch_response(&valid.to_string(), std::slice::from_ref(&message.id));
            persist_verdicts(&cfg, worker_id, "fixture-model", &cipher, std::slice::from_ref(&message), &parsed.verdicts, &[], &HashMap::new(), 90, None).await.unwrap();
            let row = db::query!("SELECT ai_status, last_error, ready_for_work_at FROM messages WHERE id = {message.id}").select_one().await.unwrap().unwrap();
            assert_eq!(row.try_get::<String>("ai_status").unwrap(), "analyzed");
            assert!(row.try_get::<Option<String>>("last_error").unwrap().is_none());
            assert_eq!(row.try_get::<i64>("ready_for_work_at").unwrap(), 0);
            let attempts = db::query!("SELECT outcome, error_message FROM analysis_attempts WHERE message_id = {message.id} ORDER BY id").select().await.unwrap();
            let outcomes: Vec<String> = attempts.iter().map(|row| row.try_get("outcome").unwrap()).collect();
            assert_eq!(outcomes, ["parse_error", "llm_error", "parse_error", "success"]);
            for attempt in attempts {
                assert!(!attempt.try_get::<Option<String>>("error_message").unwrap().unwrap_or_default().contains("do-not-store"));
            }
            db::query!("DELETE FROM messages WHERE id = {message.id}").delete().await.unwrap();
        }).await;
    }

    #[test]
    fn build_target_prompt_item_falls_back_to_component_text() {
        let msg = ClaimedMessage {
            id: "m-2".into(),
            channel_id: "1222776746038792274".into(),
            thread_id: None,
            author_id: "u-2".into(),
            content: String::new(),
            username: "Embedded".into(),
            metadata: None,
            reference_message_id: None,
            created_at: 1_000,
            attempts: 1,
            has_media: false,
            is_nsfw: false,
            is_private: false,
        };
        let meta = serde_json::json!({
            "componentText": "HAPPY NEW YEAR https://www.instagram.com/reel/Dhnf3a-BbU8/",
            "components": [{ "kind": "text", "text": "HAPPY NEW YEAR https://www.instagram.com/reel/Dhnf3a-BbU8/" }]
        });
        let item = build_target_prompt_item(&msg, Some(&meta), &[], &[]);
        assert_eq!(
            item["content"],
            "HAPPY NEW YEAR https://www.instagram.com/reel/Dhnf3a-BbU8/"
        );
        assert_eq!(item["details"]["components"][0]["kind"], "text");
        let links = collect_message_links("", Some(&meta), &HashSet::new());
        assert_eq!(links, vec!["https://www.instagram.com/reel/Dhnf3a-BbU8/"]);
    }

    #[test]
    fn build_target_prompt_item_includes_channel_name_and_topic() {
        let msg = ClaimedMessage {
            id: "m-1".into(),
            channel_id: "1222776746038792274".into(),
            thread_id: None,
            author_id: "u-1".into(),
            content: "Komunitas Ngoding pakai Ai https://discord.gg/example".into(),
            username: "tester".into(),
            metadata: None,
            reference_message_id: None,
            created_at: 1_000,
            attempts: 1,
            has_media: false,
            is_nsfw: false,
            is_private: false,
        };
        let meta = serde_json::json!({
            "channel": {
                "id": "1222776746038792274",
                "name": "share-komunitas",
                "topic": "Tempat untuk share link komunitas di berbagai platform",
                "nsfw": false,
                "private": false,
            },
            "member": {
                "displayName": "Tester"
            }
        });

        let item = build_target_prompt_item(&msg, Some(&meta), &[], &[]);
        assert_eq!(item["channel_id"], "1222776746038792274");
        assert_eq!(item["channel_name"], "share-komunitas");
        assert_eq!(
            item["channel_topic"],
            "Tempat untuk share link komunitas di berbagai platform"
        );
        assert_eq!(item["display_name"], "Tester");

        let item_without_meta = build_target_prompt_item(&msg, None, &[], &[]);
        assert!(item_without_meta["channel_name"].is_null());
        assert!(item_without_meta["channel_topic"].is_null());
    }
}
