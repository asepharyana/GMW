use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use laravel::db;
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::ai::client::AiClient;
use crate::config::gmw::GmwConfig;
use crate::moderation::parser::{ParsedVerdict, SPLIT_MESSAGE_BYPASS_FLAG, VerdictStatus, parse_batch_response};
use crate::moderation::policy::MODERATION_SYSTEM_PROMPT;
use crate::moderation::vision::describe_media_urls;
use crate::support::crypto::DataCipher;

#[derive(Clone)]
pub struct ModerationWorkerState {
    pub worker_id: String,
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
        }
    }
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
    created_at: i64,
    attempts: i32,
    has_media: bool,
    is_nsfw: bool,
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
            if trimmed_len == 0 || trimmed_len > 80 {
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
                m.created_at,
                c.attempts::int AS attempts,
                (a.n IS NOT NULL) AS has_media,
                COALESCE((m.metadata::jsonb -> 'channel' ->> 'nsfw')::boolean, false) AS is_nsfw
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
        let msg = ClaimedMessage {
            id: r.try_get("id")?,
            channel_id: r.try_get("channel_id")?,
            thread_id: r.try_get("thread_id").ok().flatten(),
            author_id: r.try_get("author_id")?,
            content: cipher.decrypt(&r.try_get::<String>("content")?),
            username: r.try_get("username")?,
            metadata: r.try_get("metadata").ok().flatten(),
            created_at: r.try_get("created_at").unwrap_or(0),
            attempts: r.try_get("attempts").unwrap_or(1),
            has_media: r.try_get("has_media").unwrap_or(false),
            is_nsfw: r.try_get("is_nsfw").unwrap_or(false),
        };

        let should_skip = msg.is_nsfw
            || cfg.ai_skip_analysis_channel_ids.contains(&msg.channel_id)
            || msg
                .thread_id
                .as_ref()
                .is_some_and(|tid| cfg.ai_skip_analysis_thread_ids.contains(tid))
            || cfg.ai_skip_analysis_user_ids.contains(&msg.author_id);

        if should_skip {
            skip_ids.push(msg.id);
        } else {
            active.push(msg);
        }
    }

    if !skip_ids.is_empty() {
        for sid in &skip_ids {
            db::query!(
                "UPDATE messages SET ai_status = 'skipped', worker_id = NULL, lease_until = NULL
                 WHERE id = {sid} AND worker_id = {state.worker_id}"
            )
            .update()
            .await?;
        }
    }

    if active.is_empty() {
        return Ok(());
    }

    active.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));

    // 2b. Load recent non-deleted channel history for multi-message / split-message context
    let active_id_set: HashSet<String> = active.iter().map(|m| m.id.clone()).collect();
    let mut channel_min_ts: BTreeMap<(String, Option<String>), i64> = BTreeMap::new();
    for m in &active {
        let key = (m.channel_id.clone(), m.thread_id.clone());
        channel_min_ts
            .entry(key)
            .and_modify(|ts| *ts = (*ts).min(m.created_at))
            .or_insert(m.created_at);
    }

    let history_limit = cfg.ai_moderation_context_window.max(10) as i64;
    let mut history_msgs: Vec<SequenceMessage> = Vec::new();
    let mut history_seen: HashSet<String> = HashSet::new();

    for ((ch_id, th_id), min_ts) in channel_min_ts {
        let cutoff = min_ts - 300_000;
        let hist_rows = db::query!(
            "SELECT id, channel_id, thread_id, user_id, username,
                    COALESCE(edited_content, content) AS content, created_at
             FROM messages
             WHERE channel_id = {ch_id}
               AND thread_id IS NOT DISTINCT FROM {th_id}
               AND deleted_at IS NULL
               AND created_at >= {cutoff}
             ORDER BY created_at DESC, id DESC
             LIMIT {history_limit}"
        )
        .select()
        .await
        .unwrap_or_default();

        for hr in hist_rows {
            let hid: String = match hr.try_get("id") {
                Ok(v) => v,
                Err(_) => continue,
            };
            if active_id_set.contains(&hid) || !history_seen.insert(hid.clone()) {
                continue;
            }
            history_msgs.push(SequenceMessage {
                id: hid,
                channel_id: hr.try_get("channel_id").unwrap_or_default(),
                thread_id: hr.try_get("thread_id").ok().flatten(),
                author_id: hr.try_get("user_id").unwrap_or_default(),
                username: hr.try_get("username").unwrap_or_default(),
                content: cipher.decrypt(&hr.try_get::<String>("content").unwrap_or_default()),
                created_at: hr.try_get("created_at").unwrap_or(0),
                is_active: false,
            });
        }
    }

    history_msgs.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));

    let mut all_seq_msgs: Vec<SequenceMessage> = history_msgs.clone();
    for m in &active {
        all_seq_msgs.push(SequenceMessage {
            id: m.id.clone(),
            channel_id: m.channel_id.clone(),
            thread_id: m.thread_id.clone(),
            author_id: m.author_id.clone(),
            username: m.username.clone(),
            content: m.content.clone(),
            created_at: m.created_at,
            is_active: true,
        });
    }

    let multi_message_sequences = build_multi_message_sequences(&all_seq_msgs, 120_000);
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

    let history_json: Vec<Value> = history_msgs
        .iter()
        .map(|h| {
            json!({
                "message_id": h.id,
                "channel_id": h.channel_id,
                "author_id": h.author_id,
                "username": h.username,
                "content": h.content,
                "created_at": h.created_at,
            })
        })
        .collect();

    // 3. Build prompt items (with vision pre-pass)
    let mut prompt_items = Vec::with_capacity(active.len());
    let mut expected_ids = Vec::with_capacity(active.len());

    for msg in &active {
        expected_ids.push(msg.id.clone());
        let mut media_notes = Vec::new();
        if msg.has_media
            && let Ok(atts) = db::query!(
                "SELECT COALESCE(uploaded_url, discord_url) AS url, type
                 FROM attachments WHERE message_id = {msg.id}"
            )
            .select()
            .await
        {
            let image_urls: Vec<String> = atts
                .into_iter()
                .filter_map(|a| {
                    let mime: String = a.try_get("type").ok()?;
                    let url: String = a.try_get("url").ok()?;
                    if mime.starts_with("image/") { Some(url) } else { None }
                })
                .collect();
            if !image_urls.is_empty() {
                media_notes = describe_media_urls(cfg, ai, &image_urls).await;
            }
        }

        let display_nick = msg
            .metadata
            .as_deref()
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .and_then(|v| {
                v.pointer("/member/displayName")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
            })
            .unwrap_or_else(|| msg.username.clone());

        prompt_items.push(json!({
            "message_id": msg.id,
            "channel_id": msg.channel_id,
            "author_id": msg.author_id,
            "username": msg.username,
            "display_name": display_nick,
            "content": msg.content,
            "created_at": msg.created_at,
            "media_descriptions": media_notes,
        }));
    }

    let user_prompt = serde_json::to_string(&json!({
        "conversation_history": history_json,
        "multi_message_sequences": multi_message_sequences,
        "messages": prompt_items,
    }))
    .unwrap_or_else(|_| "{}".to_string());
    let timeout = Duration::from_millis(cfg.ai_analysis_llm_timeout_ms);
    let started = Instant::now();

    match ai
        .complete_text(
            MODERATION_SYSTEM_PROMPT,
            &user_prompt,
            cfg.ai_llm_max_completion_tokens,
            timeout,
        )
        .await
    {
        Ok(resp) => {
            let duration_ms = started.elapsed().as_millis() as i32;
            let parsed = parse_batch_response(&resp.text, &expected_ids);
            if parsed.batch_failed {
                let err_msg = parsed.batch_error.unwrap_or_else(|| "Batch parse failed".to_string());
                reschedule_failed(
                    cfg,
                    &state.worker_id,
                    &active,
                    &err_msg,
                    duration_ms,
                    resp.prompt_tokens,
                )
                .await?;
                return Ok(());
            }

            persist_verdicts(
                cfg,
                &state.worker_id,
                ai.text_model(),
                cipher,
                &active,
                &parsed.verdicts,
                &parsed.missing,
                &allowed_related_by_active,
                duration_ms,
                resp.prompt_tokens,
            )
            .await?;
        }
        Err(err) => {
            let duration_ms = started.elapsed().as_millis() as i32;
            reschedule_failed(cfg, &state.worker_id, &active, &err.to_string(), duration_ms, None).await?;
        }
    }

    Ok(())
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

    db::transaction(async |_tx| {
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
            let enc_analysis = cipher.encrypt(&v.analysis);
            let enc_evidence_json =
                serde_json::to_string(&cipher.encrypt_string_vec(&v.evidence)).unwrap_or_else(|_| "[]".to_string());

            db::query!(
                "INSERT INTO verdicts (
                    message_id, status, reason, score, confidence, flags, categories,
                    analysis, evidence, model, action, duration_ms, policy_version,
                    created_at, updated_at, auto_delete_attempts
                 ) VALUES (
                    {v.message_id}, {status_str}, {v.reason}, {score}, {confidence},
                    ARRAY(SELECT jsonb_array_elements_text({flags_json}::jsonb)),
                    ARRAY(SELECT jsonb_array_elements_text({cats_json}::jsonb)),
                    {enc_analysis}, {enc_evidence_json}::jsonb, {model_name}, {action_str},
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
                "UPDATE messages
                 SET ai_status = 'analyzed',
                     ai_analyzed_at = {ts},
                     ai_analysis_duration_ms = {duration_i64},
                     worker_id = NULL,
                     lease_until = NULL
                 WHERE id = {v.message_id} AND worker_id = {worker_id}"
            )
            .update()
            .await?;

            let attempt_num = active
                .iter()
                .find(|m| m.id == v.message_id)
                .map(|m| m.attempts)
                .unwrap_or(1);

            db::query!(
                "INSERT INTO analysis_attempts (
                    message_id, worker_id, attempt, outcome, duration_ms, model, prompt_tokens, created_at
                 ) VALUES (
                    {v.message_id}, {worker_id}, {attempt_num}, 'success', {duration_ms}, {model_name}, {prompt_tokens}, {ts}
                 )"
            )
            .insert()
            .await?;
        }

        // Retroactively promote validated earlier split-message fragments to deleted
        let already_deleted_in_batch: HashSet<&str> = verdicts
            .iter()
            .filter(|v| v.status == VerdictStatus::Deleted)
            .map(|v| v.message_id.as_str())
            .collect();
        let mut promoted_ids: HashSet<String> = HashSet::new();

        for v in verdicts {
            if v.status != VerdictStatus::Deleted || v.related_message_ids.is_empty() {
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
            let enc_analysis = cipher.encrypt(&v.analysis);
            let enc_evidence_json =
                serde_json::to_string(&cipher.encrypt_string_vec(&v.evidence)).unwrap_or_else(|_| "[]".to_string());
            let score = v.score;
            let confidence = v.confidence;

            for rid in &v.related_message_ids {
                if !allowed.contains(rid)
                    || already_deleted_in_batch.contains(rid.as_str())
                    || !promoted_ids.insert(rid.clone())
                {
                    continue;
                }

                db::query!(
                    "INSERT INTO verdicts (
                        message_id, status, reason, score, confidence, flags, categories,
                        analysis, evidence, model, action, duration_ms, policy_version,
                        created_at, updated_at, auto_delete_attempts
                     ) VALUES (
                        {rid}, 'deleted', {v.reason}, {score}, {confidence},
                        ARRAY(SELECT jsonb_array_elements_text({flags_json}::jsonb)),
                        ARRAY(SELECT jsonb_array_elements_text({cats_json}::jsonb)),
                        {enc_analysis}, {enc_evidence_json}::jsonb, {model_name}, 'delete_message',
                        {duration_ms}, {v.policy_version}, {ts}, {ts}, 0
                     )
                     ON CONFLICT (message_id) DO UPDATE SET
                        status = 'deleted',
                        reason = EXCLUDED.reason,
                        score = EXCLUDED.score,
                        confidence = EXCLUDED.confidence,
                        flags = EXCLUDED.flags,
                        categories = EXCLUDED.categories,
                        analysis = EXCLUDED.analysis,
                        evidence = EXCLUDED.evidence,
                        model = EXCLUDED.model,
                        action = 'delete_message',
                        policy_version = EXCLUDED.policy_version,
                        updated_at = EXCLUDED.updated_at,
                        auto_delete_state = NULL,
                        auto_delete_claimed_at = NULL,
                        auto_delete_attempts = 0"
                )
                .insert()
                .await?;

                db::query!(
                    "UPDATE messages
                     SET ai_status = 'analyzed',
                         ai_analyzed_at = COALESCE(ai_analyzed_at, {ts})
                     WHERE id = {rid} AND deleted_at IS NULL"
                )
                .update()
                .await?;
            }
        }

        for msg in active {
            if missing_set.contains(msg.id.as_str()) {
                let next_status = if msg.attempts >= cfg.ai_analysis_max_attempts as i32 {
                    "dead"
                } else {
                    "retry_wait"
                };
                let exp = 2i64.pow((msg.attempts - 1).clamp(0, 20) as u32);
                let delay = (cfg.ai_analysis_retry_backoff_ms as i64 * exp).min(900_000);
                let ready_at = ts + delay;

                db::query!(
                    "UPDATE messages
                     SET ai_status = CASE WHEN deleted_at IS NOT NULL THEN 'skipped' ELSE {next_status} END,
                         ready_for_work_at = {ready_at},
                         worker_id = NULL,
                         lease_until = NULL
                     WHERE id = {msg.id} AND worker_id = {worker_id}"
                )
                .update()
                .await?;
            }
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
    duration_ms: i32,
    prompt_tokens: Option<i32>,
) -> laravel::Result<()> {
    let ts = now_ms();
    for msg in active {
        let next_status = if msg.attempts >= cfg.ai_analysis_max_attempts as i32 {
            "dead"
        } else {
            "retry_wait"
        };
        let exp = 2i64.pow((msg.attempts - 1).clamp(0, 20) as u32);
        let delay = (cfg.ai_analysis_retry_backoff_ms as i64 * exp).min(900_000);
        let ready_at = ts + delay;

        let _ = db::query!(
            "UPDATE messages
             SET ai_status = CASE WHEN deleted_at IS NOT NULL THEN 'skipped' ELSE {next_status} END,
                 ready_for_work_at = {ready_at},
                 last_error = {error_msg},
                 worker_id = NULL,
                 lease_until = NULL
             WHERE id = {msg.id} AND worker_id = {worker_id}"
        )
        .update()
        .await;

        let _ = db::query!(
            "INSERT INTO analysis_attempts (
                message_id, worker_id, attempt, outcome, error_message, duration_ms, prompt_tokens, created_at
             ) VALUES (
                {msg.id}, {worker_id}, {msg.attempts}, 'error', {error_msg}, {duration_ms}, {prompt_tokens}, {ts}
             )"
        )
        .insert()
        .await;
    }
    Ok(())
}
