use laravel::db;
use laravel::inertia::{self, Page, props};
use laravel::prelude::*;
use serde_json::{Value, json};

use crate::config::gmw::GmwConfig;
use crate::moderation::parser::decrypt_reasoning_chain;
use crate::support::crypto::DataCipher;
use crate::support::cursor::{decode_cursor, encode_cursor};
use crate::support::public_error::public_error_summary;

/// Rows scanned for a search when the content is encrypted: the term can only be
/// matched after decryption, so a fixed window is fetched and filtered in memory.
/// The window size is reported back to the caller when it is exhausted.
const SEARCH_SCAN_LIMIT: i64 = 500;

/// The UI-facing rich extras of a message, decoded from the stored metadata
/// column. A row with no metadata (or unparsable metadata) yields an empty
/// document rather than an error: the archive still renders the plain body.
fn extras_from_metadata_column(raw: &Option<String>) -> Value {
    crate::discord::metadata::extras_from_metadata(raw.as_deref())
}

/// Replaces the (expiring) Discord attachment URL in `extras` with the stable
/// uploaded copy when one exists, and fills in dimensions/description from the
/// attachments table for rows captured before metadata carried them.
async fn apply_stored_attachments(items: &mut [Value]) {
    if items.is_empty() {
        return;
    }
    let mut ids = Vec::with_capacity(items.len());
    for item in items.iter() {
        if let Some(id) = item.get("id").and_then(Value::as_str) {
            ids.push(id.to_string());
        }
    }
    let Ok(ids_json) = serde_json::to_string(&ids) else {
        return;
    };
    let rows = match db::query!(
        "SELECT message_id, filename, type, size, COALESCE(uploaded_url, discord_url) AS url
         FROM attachments
         WHERE message_id IN (SELECT jsonb_array_elements_text({ids_json}::jsonb))
         ORDER BY created_at ASC, id ASC"
    )
    .select()
    .await
    {
        Ok(rows) => rows,
        Err(err) => {
            tracing::warn!(%err, "Attachment lookup for message list failed");
            return;
        }
    };

    let mut by_message: std::collections::HashMap<String, Vec<Value>> = std::collections::HashMap::new();
    for row in rows {
        let Ok(message_id) = row.try_get::<String>("message_id") else {
            continue;
        };
        by_message.entry(message_id).or_default().push(json!({
            "filename": row.try_get::<String>("filename").unwrap_or_default(),
            "contentType": row.try_get::<String>("type").unwrap_or_default(),
            "size": row.try_get::<i32>("size").unwrap_or(0),
            "url": row.try_get::<String>("url").unwrap_or_default(),
        }));
    }
    for item in items.iter_mut() {
        let Some(id) = item.get("id").and_then(Value::as_str).map(ToOwned::to_owned) else {
            continue;
        };
        let Some(stored) = by_message.remove(&id) else {
            continue;
        };
        let Some(extras_obj) = item.get_mut("extras").and_then(Value::as_object_mut) else {
            continue;
        };
        let existing = extras_obj
            .get("attachments")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        // Stored rows are authoritative for URL and size; metadata keeps fields
        // the table does not store (dimensions, description).
        let merged: Vec<Value> = stored
            .into_iter()
            .enumerate()
            .map(|(index, stored_row)| {
                let mut merged = existing.get(index).cloned().unwrap_or_else(|| json!({}));
                if let (Some(target), Some(source)) = (merged.as_object_mut(), stored_row.as_object()) {
                    for (key, value) in source {
                        target.insert(key.clone(), value.clone());
                    }
                }
                merged
            })
            .collect();
        extras_obj.insert("attachments".to_string(), Value::Array(merged));
    }
}

#[laravel::query]
pub struct ChannelsQuery {
    #[serde(rename = "guildId")]
    pub guild_id: Option<String>,
}

#[laravel::query]
pub struct MessagesListQuery {
    #[serde(rename = "guildId")]
    pub guild_id: Option<String>,
    #[serde(rename = "channelId")]
    pub channel_id: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<i64>,
    pub search: Option<String>,
}

async fn query_guilds() -> laravel::Result<Vec<Value>> {
    let rows = db::query!(
        "SELECT guild_id, COUNT(*)::int AS message_count
         FROM messages
         WHERE deleted_at IS NULL AND ai_status <> 'skipped'
         GROUP BY guild_id
         ORDER BY message_count DESC"
    )
    .select()
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.try_get::<String>("guild_id").unwrap_or_default(),
                "messageCount": r.try_get::<i32>("message_count").unwrap_or(0),
            })
        })
        .collect())
}

async fn query_channels(cfg: &GmwConfig, guild_id: Option<&str>) -> laravel::Result<Vec<Value>> {
    let rows = if let Some(gid) = guild_id {
        db::query!(
            "SELECT c.channel_id,
                    COALESCE(n.name, c.channel_id) AS name,
                    c.message_count
             FROM (
                 SELECT channel_id, COUNT(*)::int AS message_count
                 FROM messages
                 WHERE guild_id = {gid} AND deleted_at IS NULL AND ai_status <> 'skipped'
                 GROUP BY channel_id
                 ORDER BY message_count DESC
             ) c
             LEFT JOIN LATERAL (
                 SELECT NULLIF(m.metadata::jsonb -> 'channel' ->> 'name', '') AS name
                 FROM messages m
                 WHERE m.channel_id = c.channel_id AND m.guild_id = {gid} AND m.deleted_at IS NULL AND m.ai_status <> 'skipped'
                 ORDER BY m.created_at DESC
                 LIMIT 1
             ) n ON TRUE
             ORDER BY c.message_count DESC"
        )
        .select()
        .await?
    } else {
        db::query!(
            "SELECT c.channel_id,
                    COALESCE(n.name, c.channel_id) AS name,
                    c.message_count
             FROM (
                 SELECT channel_id, COUNT(*)::int AS message_count
                 FROM messages
                 WHERE deleted_at IS NULL AND ai_status <> 'skipped'
                 GROUP BY channel_id
                 ORDER BY message_count DESC
             ) c
             LEFT JOIN LATERAL (
                 SELECT NULLIF(m.metadata::jsonb -> 'channel' ->> 'name', '') AS name
                 FROM messages m
                 WHERE m.channel_id = c.channel_id AND m.deleted_at IS NULL AND m.ai_status <> 'skipped'
                 ORDER BY m.created_at DESC
                 LIMIT 1
             ) n ON TRUE
             ORDER BY c.message_count DESC"
        )
        .select()
        .await?
    };

    Ok(rows
        .into_iter()
        .filter_map(|r| {
            let cid = r.try_get::<String>("channel_id").ok()?;
            if cfg.excluded_channel_ids.contains(&cid) {
                return None;
            }
            Some(json!({
                "id": cid,
                "name": r.try_get::<String>("name").unwrap_or_default(),
                "messageCount": r.try_get::<i32>("message_count").unwrap_or(0),
            }))
        })
        .collect())
}

async fn query_messages(cfg: &GmwConfig, cipher: &DataCipher, q: &MessagesListQuery) -> laravel::Result<Value> {
    let limit = q.limit.unwrap_or(50).clamp(1, 100);
    let cursor = q.cursor.as_deref().and_then(decode_cursor);
    let cursor_ts = cursor.as_ref().map(|c| c.created_at).unwrap_or(i64::MAX);
    let cursor_id = cursor.as_ref().map(|c| c.id.clone()).unwrap_or_default();
    let has_cursor = cursor.is_some();

    let guild_id = q.guild_id.clone().unwrap_or_default();
    let channel_id = q.channel_id.clone().unwrap_or_default();
    let search_str = q
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("");
    let search_pattern = if search_str.is_empty() || cipher.is_enabled() {
        String::new()
    } else {
        format!("%{search_str}%")
    };
    let fetch_limit = if !search_str.is_empty() && cipher.is_enabled() {
        SEARCH_SCAN_LIMIT
    } else {
        limit + 1
    };

    let rows = db::query!(
        "SELECT m.id, m.guild_id, m.channel_id, m.thread_id, m.user_id, m.username,
                m.avatar_url, m.content, m.edited_content, m.created_at, m.edited_at,
                m.deleted_at, m.type, m.ai_status, m.attempts, m.metadata,
                CASE WHEN m.ai_status IN ('pending', 'retry_wait') THEN NULLIF(m.ready_for_work_at, 0) ELSE NULL END AS next_attempt_at,
                m.last_error, m.ai_analyzed_at,
                v.status AS verdict_status,
                v.reason AS verdict_reason,
                v.analysis AS verdict_analysis,
                v.action AS verdict_action,
                v.confidence AS verdict_confidence,
                to_json(v.categories)::text AS verdict_categories_json
         FROM messages m
         LEFT JOIN verdicts v ON v.message_id = m.id
         WHERE m.ai_status <> 'skipped'
           AND ({guild_id} = '' OR m.guild_id = {guild_id})
           AND ({channel_id} = '' OR m.channel_id = {channel_id})
           AND ({search_pattern} = '' OR COALESCE(m.edited_content, m.content) ILIKE {search_pattern})
           AND (NOT {has_cursor} OR (m.created_at, m.id) < ({cursor_ts}, {cursor_id}))
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT {fetch_limit}"
    )
    .select()
    .await?;

    let fetched_rows = rows.len();
    let last_fetched_cursor = rows
        .last()
        .and_then(|r| Some((r.try_get::<i64>("created_at").ok()?, r.try_get::<String>("id").ok()?)));
    let mut items: Vec<Value> = rows
        .into_iter()
        .filter_map(|r| {
            let cid = r.try_get::<String>("channel_id").ok()?;
            let tid = r.try_get::<Option<String>>("thread_id").ok().flatten();
            if cfg.excluded_channel_ids.contains(&cid) {
                return None;
            }
            if tid.as_ref().is_some_and(|t| cfg.excluded_thread_ids.contains(t)) {
                return None;
            }
            let cats: Vec<String> = r
                .try_get::<Option<String>>("verdict_categories_json")
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let content = cipher.decrypt(&r.try_get::<String>("content").unwrap_or_default());
            let edited_content = cipher.decrypt_opt(r.try_get("edited_content").ok().flatten());
            if !search_str.is_empty() && cipher.is_enabled() {
                let needle = search_str.to_lowercase();
                let body = edited_content.as_deref().unwrap_or(&content).to_lowercase();
                if !body.contains(&needle) {
                    return None;
                }
            }

            let extras = extras_from_metadata_column(&r.try_get::<Option<String>>("metadata").ok().flatten());

            Some(json!({
                "id": r.try_get::<String>("id").unwrap_or_default(),
                "guild_id": r.try_get::<String>("guild_id").unwrap_or_default(),
                "channel_id": cid,
                "thread_id": tid,
                "user_id": r.try_get::<String>("user_id").unwrap_or_default(),
                "username": r.try_get::<String>("username").unwrap_or_default(),
                "avatar_url": r.try_get::<Option<String>>("avatar_url").ok().flatten(),
                "content": content,
                "edited_content": edited_content,
                "created_at": r.try_get::<i64>("created_at").unwrap_or(0),
                "edited_at": r.try_get::<Option<i64>>("edited_at").ok().flatten(),
                "deleted_at": r.try_get::<Option<i64>>("deleted_at").ok().flatten(),
                "type": r.try_get::<String>("type").unwrap_or_else(|_| "text".to_string()),
                "ai_status": r.try_get::<String>("ai_status").unwrap_or_else(|_| "pending".to_string()),
                "attempts": r.try_get::<i32>("attempts").unwrap_or(0),
                "next_attempt_at": r.try_get::<Option<i64>>("next_attempt_at").ok().flatten(),
                "last_error": public_error_summary(r.try_get::<Option<String>>("last_error").ok().flatten().as_deref()),
                "ai_analyzed_at": r.try_get::<Option<i64>>("ai_analyzed_at").ok().flatten(),
                "verdict_status": r.try_get::<Option<String>>("verdict_status").ok().flatten(),
                "verdict_reason": cipher.decrypt_opt(r.try_get("verdict_reason").ok().flatten()),
                "verdict_analysis": cipher.decrypt_opt(r.try_get("verdict_analysis").ok().flatten()),
                "verdict_action": r.try_get::<Option<String>>("verdict_action").ok().flatten(),
                "verdict_confidence": r.try_get::<Option<f64>>("verdict_confidence").ok().flatten(),
                "verdict_categories": cats,
                "extras": extras,
            }))
        })
        .collect();

    let is_client_search = !search_str.is_empty() && cipher.is_enabled();
    let has_more_items = items.len() > limit as usize;
    if has_more_items {
        items.truncate(limit as usize);
    }
    apply_stored_attachments(&mut items).await;

    // With encryption on, the search runs after decryption over a fixed window of
    // rows. Whenever that window was exhausted, older messages were not scanned
    // and the UI must say so — even if this window happened to contain few
    // matches, because older ones may exist.
    let search_truncated = is_client_search && fetched_rows >= SEARCH_SCAN_LIMIT as usize;

    let next_cursor = if has_more_items {
        items.last().and_then(|last| {
            let c = last.get("created_at")?.as_i64()?;
            let id = last.get("id")?.as_str()?;
            Some(encode_cursor(c, id))
        })
    } else if !is_client_search && fetched_rows > limit as usize {
        // Rows hidden by the excluded-channel filter were part of the fetched
        // window; resume after the last fetched row instead of stopping early.
        last_fetched_cursor.map(|(c, id)| encode_cursor(c, &id))
    } else {
        None
    };

    Ok(json!({
        "items": items,
        "nextCursor": next_cursor,
        "searchTruncated": search_truncated,
        "searchScanLimit": SEARCH_SCAN_LIMIT,
    }))
}

pub async fn page(cfg: Inject<GmwConfig>, cipher: Inject<DataCipher>, request: Request) -> laravel::Result<Page> {
    let locale =
        crate::support::i18n::Locale::from_cookie(request.cookie(crate::support::i18n::LOCALE_COOKIE).as_deref());
    laravel::head::merge(crate::http::head::messages_head(locale));

    let default_query = MessagesListQuery {
        guild_id: None,
        channel_id: None,
        cursor: None,
        limit: Some(50),
        search: None,
    };
    let (channels, messages) = tokio::join!(
        query_channels(&cfg, None),
        query_messages(&cfg, &cipher, &default_query)
    );

    Ok(inertia::render(
        "Messages",
        props! {
            channels => channels?,
            messages => messages?,
        },
    ))
}

pub async fn guilds() -> laravel::Result<Json<Value>> {
    Ok(Json(json!(query_guilds().await?)))
}

pub async fn channels(cfg: Inject<GmwConfig>, request: Request) -> laravel::Result<Json<Value>> {
    let gid = request.query::<ChannelsQuery>().await.ok().and_then(|q| q.guild_id);
    Ok(Json(json!(query_channels(&cfg, gid.as_deref()).await?)))
}

pub async fn list(
    cfg: Inject<GmwConfig>,
    cipher: Inject<DataCipher>,
    request: Request,
) -> laravel::Result<Json<Value>> {
    let q = request.query::<MessagesListQuery>().await.unwrap_or(MessagesListQuery {
        guild_id: None,
        channel_id: None,
        cursor: None,
        limit: Some(50),
        search: None,
    });
    Ok(Json(query_messages(&cfg, &cipher, &q).await?))
}

pub async fn card(
    cfg: Inject<GmwConfig>,
    cipher: Inject<DataCipher>,
    Params(id): Params<String>,
) -> laravel::Result<Json<Value>> {
    let row = db::query!(
        "SELECT m.id, m.guild_id, m.channel_id, m.thread_id, m.user_id, m.username,
                m.content, m.edited_content, m.created_at, m.edited_at, m.deleted_at,
                m.ai_status, m.metadata,
                v.status AS verdict_status, v.reason AS verdict_reason,
                v.analysis AS verdict_analysis, v.action AS verdict_action,
                v.confidence AS verdict_confidence,
                to_json(v.categories)::text AS verdict_categories_json,
                v.created_at AS verdict_created_at
         FROM messages m
         LEFT JOIN verdicts v ON v.message_id = m.id
         WHERE m.id = {id}
           AND m.ai_status <> 'skipped'"
    )
    .select_one()
    .await?
    .or_abort(404)?;

    let channel_id = row.try_get::<String>("channel_id").unwrap_or_default();
    let thread_id = row.try_get::<Option<String>>("thread_id").ok().flatten();
    if cfg.excluded_channel_ids.contains(&channel_id)
        || thread_id
            .as_ref()
            .is_some_and(|thread| cfg.excluded_thread_ids.contains(thread))
    {
        return Err(laravel::abort(404));
    }

    let cats: Vec<String> = row
        .try_get::<Option<String>>("verdict_categories_json")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let mut extras = extras_from_metadata_column(&row.try_get::<Option<String>>("metadata").ok().flatten());
    let mut wrapped = vec![json!({ "id": id, "extras": extras.clone() })];
    apply_stored_attachments(&mut wrapped).await;
    if let Some(merged) = wrapped.first_mut().and_then(|item| item.get_mut("extras")) {
        extras = merged.take();
    }

    Ok(Json(json!({
        "id": row.try_get::<String>("id").unwrap_or_default(),
        "guild_id": row.try_get::<String>("guild_id").unwrap_or_default(),
        "channel_id": channel_id,
        "thread_id": thread_id,
        "user_id": row.try_get::<String>("user_id").unwrap_or_default(),
        "username": row.try_get::<String>("username").unwrap_or_default(),
        "content": cipher.decrypt(&row.try_get::<String>("content").unwrap_or_default()),
        "edited_content": cipher.decrypt_opt(row.try_get("edited_content").ok().flatten()),
        "created_at": row.try_get::<i64>("created_at").unwrap_or(0),
        "edited_at": row.try_get::<Option<i64>>("edited_at").ok().flatten(),
        "deleted_at": row.try_get::<Option<i64>>("deleted_at").ok().flatten(),
        "ai_status": row.try_get::<String>("ai_status").unwrap_or_default(),
        "verdict_status": row.try_get::<Option<String>>("verdict_status").ok().flatten(),
        "verdict_reason": cipher.decrypt_opt(row.try_get("verdict_reason").ok().flatten()),
        "verdict_analysis": cipher.decrypt_opt(row.try_get("verdict_analysis").ok().flatten()),
        "verdict_confidence": row.try_get::<Option<f64>>("verdict_confidence").ok().flatten(),
        "verdict_action": row.try_get::<Option<String>>("verdict_action").ok().flatten(),
        "verdict_categories": cats,
        "verdict_created_at": row.try_get::<Option<i64>>("verdict_created_at").ok().flatten(),
        "extras": extras,
    })))
}

pub async fn show(
    cfg: Inject<GmwConfig>,
    cipher: Inject<DataCipher>,
    Params(id): Params<String>,
) -> laravel::Result<Json<Value>> {
    let row = db::query!(
        "SELECT m.id, m.guild_id, m.channel_id, m.thread_id, m.user_id, m.username,
                m.content, m.edited_content, m.created_at, m.edited_at, m.deleted_at,
                m.ai_status, m.attempts, m.last_error, m.ai_analyzed_at, m.metadata,
                CASE WHEN m.ai_status IN ('pending', 'retry_wait') THEN NULLIF(m.ready_for_work_at, 0) ELSE NULL END AS next_attempt_at,
                v.status AS verdict_status, v.reason AS verdict_reason,
                v.analysis AS verdict_analysis, v.confidence AS verdict_confidence,
                v.evidence::text AS verdict_evidence_json,
                v.reasoning_chain::text AS verdict_reasoning_chain_json,
                to_json(v.categories)::text AS verdict_categories_json,
                to_json(v.flags)::text AS verdict_flags_json,
                v.action AS verdict_action, v.created_at AS verdict_created_at,
                v.model AS verdict_model, v.duration_ms AS verdict_duration_ms,
                v.policy_version AS verdict_policy_version
         FROM messages m
         LEFT JOIN verdicts v ON v.message_id = m.id
         WHERE m.id = {id}
           AND m.ai_status <> 'skipped'"
    )
    .select_one()
    .await?
    .or_abort(404)?;

    let channel_id = row.try_get::<String>("channel_id").unwrap_or_default();
    let thread_id = row.try_get::<Option<String>>("thread_id").ok().flatten();
    if cfg.excluded_channel_ids.contains(&channel_id)
        || thread_id
            .as_ref()
            .is_some_and(|thread| cfg.excluded_thread_ids.contains(thread))
    {
        return Err(laravel::abort(404));
    }

    let (attempt_rows, action_rows) = tokio::join!(
        db::query!(
            "SELECT attempt, outcome, error_message, duration_ms, created_at
             FROM analysis_attempts WHERE message_id = {id}
             ORDER BY created_at DESC, id DESC LIMIT 10"
        )
        .select(),
        db::query!(
            "SELECT id, action_type, reason, status, error, created_at, executed_at
             FROM moderation_actions WHERE message_id = {id}
             ORDER BY created_at DESC, id DESC LIMIT 10"
        )
        .select()
    );
    let attempts: Vec<Value> = attempt_rows?.into_iter().map(|attempt| json!({
        "attempt": attempt.try_get::<i32>("attempt").unwrap_or(0),
        "outcome": attempt.try_get::<String>("outcome").unwrap_or_default(),
        "error": public_error_summary(attempt.try_get::<Option<String>>("error_message").ok().flatten().as_deref()),
        "duration_ms": attempt.try_get::<Option<i32>>("duration_ms").ok().flatten(),
        "created_at": attempt.try_get::<i64>("created_at").unwrap_or(0),
    })).collect();
    let actions: Vec<Value> = action_rows?
        .into_iter()
        .map(|action| {
            json!({
                "id": action.try_get::<String>("id").unwrap_or_default(),
                "action_type": action.try_get::<String>("action_type").unwrap_or_default(),
                "reason": cipher.decrypt_opt(action.try_get("reason").ok().flatten()),
                "status": action.try_get::<String>("status").unwrap_or_default(),
                "error": public_error_summary(action.try_get::<Option<String>>("error").ok().flatten().as_deref()),
                "created_at": action.try_get::<i64>("created_at").unwrap_or(0),
                "executed_at": action.try_get::<Option<i64>>("executed_at").ok().flatten(),
            })
        })
        .collect();
    let strings = |name| {
        row.try_get::<Option<String>>(name)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
            .unwrap_or_default()
    };

    let mut extras = extras_from_metadata_column(&row.try_get::<Option<String>>("metadata").ok().flatten());
    // A single-item wrapper so the shared attachment merge (built for list
    // items with `id` + `extras`) can rewrite this message's attachments too.
    let mut wrapped = vec![json!({ "id": id, "extras": extras.clone() })];
    apply_stored_attachments(&mut wrapped).await;
    if let Some(merged) = wrapped.first_mut().and_then(|item| item.get_mut("extras")) {
        extras = merged.take();
    }

    let raw_chain_json = row
        .try_get::<Option<String>>("verdict_reasoning_chain_json")
        .ok()
        .flatten();
    let chain_steps = decrypt_reasoning_chain(&cipher, raw_chain_json.as_deref());
    let ref_ids: Vec<String> = {
        let mut seen = std::collections::HashSet::new();
        chain_steps
            .iter()
            .filter_map(|s| s.message_id.as_deref())
            .map(str::trim)
            .filter(|mid| !mid.is_empty() && seen.insert((*mid).to_string()))
            .map(ToOwned::to_owned)
            .collect()
    };

    struct ChainRefMeta {
        username: String,
        content_excerpt: String,
        created_at: i64,
        verdict_status: Option<String>,
    }
    let mut ref_meta: std::collections::HashMap<String, ChainRefMeta> = std::collections::HashMap::new();
    if !ref_ids.is_empty() {
        let ref_ids_json = serde_json::to_string(&ref_ids).unwrap_or_else(|_| "[]".to_string());
        if let Ok(ref_rows) = db::query!(
            "SELECT m.id, m.username, COALESCE(m.edited_content, m.content) AS content, m.created_at,
                    v.status AS verdict_status
             FROM messages m
             LEFT JOIN verdicts v ON v.message_id = m.id
             WHERE m.channel_id = {channel_id}
               AND m.thread_id IS NOT DISTINCT FROM {thread_id}
               AND m.deleted_at IS NULL
               AND m.ai_status <> 'skipped'
               AND m.id IN (SELECT jsonb_array_elements_text({ref_ids_json}::jsonb))"
        )
        .select()
        .await
        {
            for r in ref_rows {
                let Ok(mid) = r.try_get::<String>("id") else {
                    continue;
                };
                let decrypted = cipher.decrypt(&r.try_get::<String>("content").unwrap_or_default());
                let trimmed = decrypted.trim();
                let content_excerpt = if trimmed.chars().count() <= 220 {
                    trimmed.to_string()
                } else {
                    let mut s: String = trimmed.chars().take(220).collect();
                    s.push('…');
                    s
                };
                ref_meta.insert(
                    mid,
                    ChainRefMeta {
                        username: r.try_get::<String>("username").unwrap_or_default(),
                        content_excerpt,
                        created_at: r.try_get::<i64>("created_at").unwrap_or(0),
                        verdict_status: r.try_get::<Option<String>>("verdict_status").ok().flatten(),
                    },
                );
            }
        }
    }

    let reasoning_chain: Vec<Value> = chain_steps
        .into_iter()
        .map(|step| {
            let matched = step.message_id.as_deref().and_then(|mid| ref_meta.get(mid));
            let author = step.author.or_else(|| matched.map(|m| m.username.clone()));
            let is_current = step.message_id.as_deref() == Some(id.as_str());
            json!({
                "message_id": step.message_id,
                "author": author,
                "relation": step.relation,
                "summary": step.summary,
                "is_current": is_current,
                "created_at": matched.map(|m| m.created_at),
                "content_excerpt": matched.map(|m| m.content_excerpt.clone()).filter(|s| !s.is_empty()),
                "verdict_status": matched.and_then(|m| m.verdict_status.clone()),
            })
        })
        .collect();

    Ok(Json(json!({
        "id": row.try_get::<String>("id").unwrap_or_default(),
        "guild_id": row.try_get::<String>("guild_id").unwrap_or_default(),
        "channel_id": channel_id,
        "thread_id": thread_id,
        "user_id": row.try_get::<String>("user_id").unwrap_or_default(),
        "username": row.try_get::<String>("username").unwrap_or_default(),
        "content": cipher.decrypt(&row.try_get::<String>("content").unwrap_or_default()),
        "edited_content": cipher.decrypt_opt(row.try_get("edited_content").ok().flatten()),
        "created_at": row.try_get::<i64>("created_at").unwrap_or(0),
        "edited_at": row.try_get::<Option<i64>>("edited_at").ok().flatten(),
        "deleted_at": row.try_get::<Option<i64>>("deleted_at").ok().flatten(),
        "ai_status": row.try_get::<String>("ai_status").unwrap_or_default(),
        "attempts": row.try_get::<i32>("attempts").unwrap_or(0),
        "next_attempt_at": row.try_get::<Option<i64>>("next_attempt_at").ok().flatten(),
        "last_error": public_error_summary(row.try_get::<Option<String>>("last_error").ok().flatten().as_deref()),
        "ai_analyzed_at": row.try_get::<Option<i64>>("ai_analyzed_at").ok().flatten(),
        "verdict_status": row.try_get::<Option<String>>("verdict_status").ok().flatten(),
        "verdict_reason": cipher.decrypt_opt(row.try_get("verdict_reason").ok().flatten()),
        "verdict_analysis": cipher.decrypt_opt(row.try_get("verdict_analysis").ok().flatten()),
        "verdict_confidence": row.try_get::<Option<f64>>("verdict_confidence").ok().flatten(),
        "verdict_evidence": cipher.decrypt_string_vec(strings("verdict_evidence_json")),
        "verdict_reasoning_chain": reasoning_chain,
        "verdict_categories": strings("verdict_categories_json"),
        "verdict_flags": strings("verdict_flags_json"),
        "verdict_action": row.try_get::<Option<String>>("verdict_action").ok().flatten(),
        "verdict_created_at": row.try_get::<Option<i64>>("verdict_created_at").ok().flatten(),
        "verdict_model": row.try_get::<Option<String>>("verdict_model").ok().flatten(),
        "verdict_duration_ms": row.try_get::<Option<i32>>("verdict_duration_ms").ok().flatten(),
        "verdict_policy_version": row.try_get::<Option<String>>("verdict_policy_version").ok().flatten(),
        "analysis_attempts": attempts,
        "actions": actions,
        "extras": extras,
    })))
}
