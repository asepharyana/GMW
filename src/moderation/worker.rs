use std::collections::HashSet;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use laravel::db;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::ai::client::AiClient;
use crate::config::gmw::GmwConfig;
use crate::moderation::parser::{ParsedVerdict, parse_batch_response};
use crate::moderation::policy::MODERATION_SYSTEM_PROMPT;
use crate::moderation::vision::describe_media_urls;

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
    attempts: i32,
    has_media: bool,
    is_nsfw: bool,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub async fn run_once(cfg: &GmwConfig, ai: &AiClient, state: &ModerationWorkerState) -> laravel::Result<()> {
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
            content: r.try_get("content")?,
            username: r.try_get("username")?,
            metadata: r.try_get("metadata").ok().flatten(),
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
            "username": msg.username,
            "display_name": display_nick,
            "content": msg.content,
            "media_descriptions": media_notes,
        }));
    }

    let user_prompt = serde_json::to_string(&prompt_items).unwrap_or_else(|_| "[]".to_string());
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
                &active,
                &parsed.verdicts,
                &parsed.missing,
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
    active: &[ClaimedMessage],
    verdicts: &[ParsedVerdict],
    missing: &[String],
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
            let score = v.score as f32;
            let confidence = v.confidence as f32;
            let duration_i64 = i64::from(duration_ms);
            let flags_json = serde_json::to_string(&v.flags).unwrap_or_else(|_| "[]".to_string());
            let cats_json = serde_json::to_string(&v.categories).unwrap_or_else(|_| "[]".to_string());
            let evidence_json = serde_json::to_string(&v.evidence).unwrap_or_else(|_| "[]".to_string());

            db::query!(
                "INSERT INTO verdicts (
                    message_id, status, reason, score, confidence, flags, categories,
                    analysis, evidence, model, action, duration_ms, policy_version,
                    created_at, updated_at, auto_delete_attempts
                 ) VALUES (
                    {v.message_id}, {status_str}, {v.reason}, {score}, {confidence},
                    ARRAY(SELECT jsonb_array_elements_text({flags_json}::jsonb)),
                    ARRAY(SELECT jsonb_array_elements_text({cats_json}::jsonb)),
                    {v.analysis}, {evidence_json}::jsonb, {model_name}, {action_str},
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
