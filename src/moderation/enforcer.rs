use std::time::{Duration, SystemTime, UNIX_EPOCH};

use laravel::db;
use moka::future::Cache;
use serde_json::Value;
use serenity::all::{ChannelId, EditMember, GuildId, MessageId, UserId};
use uuid::Uuid;

use crate::ai::client::AiClient;
use crate::config::gmw::GmwConfig;
use crate::discord::DiscordState;
use crate::events::ModerationActionExecuted;
use crate::moderation::eligibility::{
    EligibilityMessage, EligibilityVerdict, holds_exempt_role, is_eligible_for_auto_delete, is_name_implicated,
    is_nickname_only_violation,
};
use crate::moderation::policy::USERNAME_SYSTEM_PROMPT;
use crate::support::crypto::DataCipher;
use crate::support::lenient_json::extract_lenient_json;

const MAX_ATTEMPTS: i32 = 5;
const STALE_CLAIM_MS: u64 = 60_000;

#[derive(Clone)]
pub struct EnforcerState {
    pub nickname_cooldown: Cache<String, i64>,
}

impl EnforcerState {
    pub fn new(cooldown_ms: u64) -> Self {
        Self {
            nickname_cooldown: Cache::builder()
                .max_capacity(200)
                .time_to_live(Duration::from_millis(cooldown_ms.max(1000)))
                .build(),
        }
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn is_already_deleted_discord_error(err_str: &str) -> bool {
    err_str.contains("10008")
        || err_str.contains("10003")
        || err_str.contains("Unknown Message")
        || err_str.contains("Unknown Channel")
        || err_str.contains("404")
}

pub fn is_permanent_permission_discord_error(err_str: &str) -> bool {
    err_str.contains("50013")
        || err_str.contains("50001")
        || err_str.contains("Missing Permissions")
        || err_str.contains("Missing Access")
}

pub fn display_name_fallbacks(
    global_name: Option<&str>,
    username: Option<&str>,
    display_name: Option<&str>,
) -> Vec<String> {
    let mut out = Vec::new();
    for raw in [global_name, username, display_name].into_iter().flatten() {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !out.iter().any(|existing: &String| existing == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    out
}

pub fn parse_offensive_flag(text: &str) -> Option<bool> {
    let json_val = extract_lenient_json(text)?;
    let obj = json_val.as_object()?;
    for key in ["offensive", "is_offensive", "violation", "violates"] {
        if let Some(val) = obj.get(key) {
            if let Some(b) = val.as_bool() {
                return Some(b);
            }
            if let Some(s) = val.as_str() {
                if s.eq_ignore_ascii_case("true") {
                    return Some(true);
                }
                if s.eq_ignore_ascii_case("false") {
                    return Some(false);
                }
            }
        }
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NicknameOutcome {
    Reset,
    Skipped,
    Failed { retryable: bool },
}

pub async fn run_once(
    cfg: &GmwConfig,
    ai: &AiClient,
    cipher: &DataCipher,
    discord: &DiscordState,
    enforcer: &EnforcerState,
) -> laravel::Result<()> {
    let rt = {
        let guard = discord.runtime.read().await;
        guard.clone()
    };
    let Some(rt) = rt else {
        return Ok(());
    };

    let now = now_ms();
    let stale_cutoff = now - cfg.auto_delete_flagged_delay_ms.max(STALE_CLAIM_MS) as i64;
    // A claimed verdict whose claim went stale is otherwise stranded for ever:
    // it is never picked up again, so the moderation decision is silently lost.
    // Count the abandoned claim as an attempt so a verdict that repeatedly kills
    // the enforcer cannot cycle claimed -> pending without ever reaching the cap.
    if let Err(err) = db::query!(
        "UPDATE verdicts
         SET auto_delete_state = CASE
                 WHEN auto_delete_attempts + 1 >= {MAX_ATTEMPTS} THEN 'failed'
                 ELSE 'pending'
             END,
             auto_delete_attempts = auto_delete_attempts + 1,
             auto_delete_claimed_at = {now}
         WHERE auto_delete_state = 'claimed' AND auto_delete_claimed_at < {stale_cutoff}"
    )
    .update()
    .await
    {
        tracing::error!(%err, "Failed to release stale auto-delete claims");
    }

    let not_before = now - cfg.auto_delete_flagged_delay_ms as i64;
    let cooldown_cutoff = now - 900_000;

    let rows = db::query!(
        "WITH candidates AS (
            SELECT v.message_id
            FROM verdicts v
            JOIN messages m ON m.id = v.message_id
            WHERE v.status = 'deleted'
              AND (
                (m.ai_status = 'analyzed' AND m.deleted_at IS NULL)
                OR (m.deleted_at IS NOT NULL AND v.categories && ARRAY['offensive_nickname','offensive_username']::text[])
              )
              AND v.created_at <= {not_before}
              AND v.auto_delete_attempts < {MAX_ATTEMPTS}
              AND (
                v.auto_delete_state IS NULL
                OR v.auto_delete_state = 'pending'
                OR (
                    v.auto_delete_state = 'failed'
                    AND COALESCE(v.auto_delete_claimed_at, 0) <= {cooldown_cutoff}
                )
              )
              AND COALESCE((m.metadata::jsonb -> 'channel' ->> 'nsfw')::boolean, false) = false
              AND COALESCE((m.metadata::jsonb -> 'channel' ->> 'private')::boolean, false) = false
            ORDER BY v.created_at ASC
            LIMIT 10
            FOR UPDATE OF v SKIP LOCKED
        )
        UPDATE verdicts v
        SET auto_delete_state = 'claimed',
            auto_delete_claimed_at = {now}
        FROM messages m
        WHERE v.message_id IN (SELECT message_id FROM candidates)
          AND m.id = v.message_id
        RETURNING v.message_id, v.status, v.reason, v.confidence, v.score,
                  to_json(v.categories)::text AS categories_json,
                  to_json(v.flags)::text AS flags_json,
                  v.evidence::text AS evidence_json, v.policy_version,
                  v.analysis, v.auto_delete_attempts,
                  m.guild_id, m.channel_id, m.user_id, m.thread_id, m.username,
                  m.content, m.edited_content, m.metadata, m.deleted_at"
    )
    .select()
    .await?;

    for row in rows {
        let msg_id: String = row.try_get("message_id")?;
        let guild_id: String = row.try_get("guild_id")?;
        let channel_id: String = row.try_get("channel_id")?;
        let thread_id: Option<String> = row.try_get("thread_id").ok().flatten();
        let user_id: String = row.try_get("user_id")?;
        let username: Option<String> = row.try_get("username").ok().flatten();
        let content: String = cipher.decrypt(&row.try_get::<String>("content").unwrap_or_default());
        let edited_content: Option<String> = cipher.decrypt_opt(row.try_get("edited_content").ok().flatten());
        let deleted_at: Option<i64> = row.try_get("deleted_at").ok().flatten();
        let metadata_str: Option<String> = row.try_get("metadata").ok().flatten();
        let metadata = metadata_str
            .as_deref()
            .and_then(|s| serde_json::from_str::<Value>(s).ok());

        let status: String = row.try_get("status")?;
        let reason: Option<String> = cipher.decrypt_opt(row.try_get("reason").ok().flatten());
        let confidence: f64 = row.try_get::<f64>("confidence").unwrap_or(0.0);
        let score: Option<f64> = row.try_get::<Option<f64>>("score").ok().flatten();
        let categories: Vec<String> = row
            .try_get::<Option<String>>("categories_json")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let flags: Vec<String> = row
            .try_get::<Option<String>>("flags_json")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let evidence_json: Option<String> = row.try_get::<Option<String>>("evidence_json").ok().flatten();
        let policy_version: Option<String> = row.try_get::<Option<String>>("policy_version").ok().flatten();
        let analysis: String = cipher.decrypt(&row.try_get::<String>("analysis").unwrap_or_default());
        let attempts: i32 = row.try_get("auto_delete_attempts").unwrap_or(0);

        let audit = ActionAudit {
            flags_json: serde_json::to_string(&flags).ok(),
            categories_json: serde_json::to_string(&categories).ok(),
            confidence: Some(confidence as f32),
            score: score.map(|s| s as f32),
            evidence_json,
            policy_version,
            username: username.clone(),
            server_nick: metadata
                .as_ref()
                .and_then(|m| m.pointer("/member/displayName"))
                .and_then(Value::as_str)
                .map(ToString::to_string)
                .or_else(|| username.clone()),
        };

        let emsg = EligibilityMessage {
            id: msg_id.clone(),
            guild_id: guild_id.clone(),
            channel_id: channel_id.clone(),
            user_id: user_id.clone(),
            content,
            edited_content,
            metadata,
        };
        let everdict = EligibilityVerdict {
            status,
            confidence,
            categories,
            flags,
            analysis,
        };

        let bot_uid = discord.bot_user_id.read().await.map(|id| id.to_string());

        if is_nickname_only_violation(&emsg, &everdict) {
            if everdict.confidence < cfg.auto_delete_min_confidence
                || cfg.excluded_channel_ids.contains(&emsg.channel_id)
                || cfg.auto_delete_excluded_channel_ids.contains(&emsg.channel_id)
                || cfg.auto_delete_excluded_user_ids.contains(&emsg.user_id)
            {
                mark_enforcement_done(&msg_id).await;
                continue;
            }
            let outcome = try_reset_nickname(
                cfg,
                ai,
                cipher,
                &rt.http,
                enforcer,
                bot_uid.as_deref(),
                &guild_id,
                &user_id,
                &msg_id,
                username.as_deref(),
                &emsg,
                reason.as_deref().unwrap_or("nickname melanggar aturan server"),
                &audit,
            )
            .await;

            let (next_state, next_attempts) = match outcome {
                NicknameOutcome::Reset | NicknameOutcome::Skipped => ("done", attempts),
                NicknameOutcome::Failed { retryable: false } => ("failed", MAX_ATTEMPTS),
                NicknameOutcome::Failed { retryable: true } => ("failed", attempts + 1),
            };
            // Losing this transition leaves the verdict claimed, so the next tick
            // re-runs the same nickname reset against a message it already handled.
            if let Err(err) = db::query!(
                "UPDATE verdicts SET auto_delete_state = {next_state}, auto_delete_attempts = {next_attempts}
                 WHERE message_id = {msg_id}"
            )
            .update()
            .await
            {
                tracing::error!(%msg_id, %next_state, %err, "Failed to record nickname enforcement state");
            }
            continue;
        }

        if deleted_at.is_some() {
            mark_enforcement_done(&msg_id).await;
            continue;
        }

        if !is_eligible_for_auto_delete(cfg, &emsg, &everdict) {
            mark_enforcement_done(&msg_id).await;
            continue;
        }

        if is_name_implicated(&emsg, &everdict) {
            try_reset_nickname(
                cfg,
                ai,
                cipher,
                &rt.http,
                enforcer,
                bot_uid.as_deref(),
                &guild_id,
                &user_id,
                &msg_id,
                username.as_deref(),
                &emsg,
                "nickname juga melanggar; nickname direset dan pesan dihapus",
                &audit,
            )
            .await;
        }

        let target_ch = thread_id.as_deref().unwrap_or(&channel_id);
        let (Ok(ch_u64), Ok(msg_u64)) = (target_ch.parse::<u64>(), msg_id.parse::<u64>()) else {
            continue;
        };

        match rt
            .http
            .delete_message(ChannelId::new(ch_u64), MessageId::new(msg_u64), None)
            .await
        {
            Ok(()) => {
                mark_enforcement_done(&msg_id).await;
                record_moderation_action(
                    cipher,
                    &msg_id,
                    &user_id,
                    &guild_id,
                    "delete_message",
                    reason.as_deref().unwrap_or("melanggar aturan server"),
                    "executed",
                    None,
                    &audit,
                )
                .await;
            }
            Err(err) => {
                let err_str = err.to_string();
                if is_already_deleted_discord_error(&err_str) {
                    mark_enforcement_done(&msg_id).await;
                } else {
                    let next_attempts = if is_permanent_permission_discord_error(&err_str) {
                        MAX_ATTEMPTS
                    } else {
                        attempts + 1
                    };
                    if let Err(err) = db::query!(
                        "UPDATE verdicts SET auto_delete_state = 'failed', auto_delete_attempts = {next_attempts}
                         WHERE message_id = {msg_id}"
                    )
                    .update()
                    .await
                    {
                        // Losing this write leaves the verdict claimed with a
                        // stale attempt count, so the next tick may re-execute
                        // a delete that already failed.
                        tracing::error!(%msg_id, %err, "Failed to record enforcement failure");
                    }
                    record_moderation_action(
                        cipher,
                        &msg_id,
                        &user_id,
                        &guild_id,
                        "delete_message",
                        reason.as_deref().unwrap_or("melanggar aturan server"),
                        "failed",
                        Some(&err_str),
                        &audit,
                    )
                    .await;
                }
            }
        }
    }

    Ok(())
}

#[derive(Debug, Clone, Default)]
struct ActionAudit {
    flags_json: Option<String>,
    categories_json: Option<String>,
    confidence: Option<f32>,
    score: Option<f32>,
    evidence_json: Option<String>,
    policy_version: Option<String>,
    username: Option<String>,
    server_nick: Option<String>,
}

#[allow(clippy::too_many_arguments)]
async fn try_reset_nickname(
    cfg: &GmwConfig,
    ai: &AiClient,
    cipher: &DataCipher,
    http: &serenity::http::Http,
    enforcer: &EnforcerState,
    bot_user_id: Option<&str>,
    guild_id: &str,
    user_id: &str,
    msg_id: &str,
    username: Option<&str>,
    emsg: &EligibilityMessage,
    reason: &str,
    audit: &ActionAudit,
) -> NicknameOutcome {
    if bot_user_id.is_some_and(|bid| bid == user_id) {
        return NicknameOutcome::Skipped;
    }
    if holds_exempt_role(cfg, emsg) {
        return NicknameOutcome::Skipped;
    }

    let cooldown_key = format!("{guild_id}:{user_id}");
    if enforcer.nickname_cooldown.get(&cooldown_key).await.is_some() {
        return NicknameOutcome::Skipped;
    }

    let (Ok(gid), Ok(uid)) = (guild_id.parse::<u64>(), user_id.parse::<u64>()) else {
        return NicknameOutcome::Failed { retryable: false };
    };

    let (fresh_nick, fresh_global, fresh_username) =
        match GuildId::new(gid).member(http, UserId::new(uid)).await {
            Ok(member) => (
                member.nick.clone(),
                member.user.global_name.clone(),
                Some(member.user.name.clone()),
            ),
            Err(_) => (
                None,
                emsg.metadata
                    .as_ref()
                    .and_then(|m| m.pointer("/author/globalName"))
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                username.map(ToString::to_string),
            ),
        };

    let mut applied_reset = false;
    if fresh_nick.is_some() {
        if let Err(err) = GuildId::new(gid)
            .edit_member(http, UserId::new(uid), EditMember::new().nickname(""))
            .await
        {
            let err_str = err.to_string();
            let permanent = is_permanent_permission_discord_error(&err_str);
            if permanent {
                enforcer.nickname_cooldown.insert(cooldown_key, now_ms()).await;
            }
            tracing::warn!(%msg_id, %user_id, %err, "Failed to reset nickname");
            record_moderation_action(
                cipher,
                msg_id,
                user_id,
                guild_id,
                "reset_nickname",
                reason,
                "failed",
                Some(&err_str),
                audit,
            )
            .await;
            return NicknameOutcome::Failed { retryable: !permanent };
        }
        applied_reset = true;
    }

    // The old guild nickname (fresh_display) was just cleared and must not be
    // re-checked: otherwise a clean global name/username still got a random
    // fallback nickname because the stale display name looked offensive.
    let fallbacks = display_name_fallbacks(fresh_global.as_deref(), fresh_username.as_deref(), None);
    if ai.is_configured() {
        for candidate in fallbacks {
            if let Ok(resp) = ai
                .complete_text(
                    USERNAME_SYSTEM_PROMPT,
                    &format!("Username: \"{candidate}\""),
                    256,
                    Duration::from_secs(10),
                )
                .await
                && parse_offensive_flag(&resp.text).unwrap_or(false)
            {
                let random_nick = fallback_nickname();
                match GuildId::new(gid)
                    .edit_member(http, UserId::new(uid), EditMember::new().nickname(&random_nick))
                    .await
                {
                    Ok(_) => applied_reset = true,
                    Err(err) => {
                        let err_str = err.to_string();
                        let permanent = is_permanent_permission_discord_error(&err_str);
                        if permanent {
                            enforcer.nickname_cooldown.insert(cooldown_key, now_ms()).await;
                        }
                        tracing::warn!(%msg_id, %user_id, %err, "Failed to set fallback nickname");
                        record_moderation_action(
                            cipher,
                            msg_id,
                            user_id,
                            guild_id,
                            "reset_nickname",
                            reason,
                            "failed",
                            Some(&err_str),
                            audit,
                        )
                        .await;
                        return NicknameOutcome::Failed { retryable: !permanent };
                    }
                }
                break;
            }
        }
    }

    enforcer.nickname_cooldown.insert(cooldown_key, now_ms()).await;
    if !applied_reset {
        return NicknameOutcome::Skipped;
    }
    record_moderation_action(
        cipher,
        msg_id,
        user_id,
        guild_id,
        "reset_nickname",
        reason,
        "executed",
        None,
        audit,
    )
    .await;
    NicknameOutcome::Reset
}

/// Mark a verdict as enforced.
///
/// This write decides whether the enforcer looks at the verdict again: losing
/// it silently leaves the row claimed, so the next tick re-runs enforcement on
/// a message that was already handled. Log the failure instead of discarding it.
/// A replacement nickname for a member whose own nickname was offensive.
///
/// The suffix used to be `now_ms() % 90000 + 10000`, which repeats every 90
/// seconds: two resets in the same window produced the same name, and it could
/// collide with a member who already had it. A UUID prefix is unique without
/// asking Discord whether the name is taken.
fn fallback_nickname() -> String {
    format!("User{}", &Uuid::new_v4().simple().to_string()[..8])
}

async fn mark_enforcement_done(msg_id: &str) {
    if let Err(err) = db::query!("UPDATE verdicts SET auto_delete_state = 'done' WHERE message_id = {msg_id}")
        .update()
        .await
    {
        tracing::error!(%msg_id, %err, "Failed to mark verdict enforced");
    }
}

#[allow(clippy::too_many_arguments)]
async fn record_moderation_action(
    cipher: &DataCipher,
    message_id: &str,
    user_id: &str,
    guild_id: &str,
    action_type: &str,
    reason: &str,
    status: &str,
    error: Option<&str>,
    audit: &ActionAudit,
) {
    let id = Uuid::new_v4().to_string();
    let ts = now_ms();
    let executed_at = if status == "executed" { Some(ts) } else { None };
    // The audit row is the record of a real enforcement action; if its reason
    // cannot be encrypted, store nothing rather than the cleartext and say so.
    let enc_reason = match cipher.encrypt(reason) {
        Ok(reason) => reason,
        Err(err) => {
            tracing::error!(%id, %message_id, %err, "Moderation action reason could not be encrypted; skipping audit row");
            return;
        }
    };

    // A moderation action that was executed but never recorded leaves no audit
    // trail at all, which is worse than a noisy failure: the operator cannot
    // tell the action happened. Log loudly rather than dropping it.
    if let Err(err) = db::query!(
        "INSERT INTO moderation_actions (
            id, message_id, user_id, guild_id, action_type, reason,
            executed_by, status, error, created_at, executed_at,
            flags, categories, confidence, score, evidence, policy_version,
            username, server_nick
         ) VALUES (
            {id}, {message_id}, {user_id}, {guild_id}, {action_type}, {enc_reason},
            'auto-delete-manager', {status}, {error}, {ts}, {executed_at},
            {audit.flags_json}, {audit.categories_json}, {audit.confidence}, {audit.score},
            {audit.evidence_json}, {audit.policy_version}, {audit.username}, {audit.server_nick}
         )"
    )
    .insert()
    .await
    {
        tracing::error!(%id, %message_id, %action_type, %status, %err, "Failed to record moderation action");
    }

    // The action itself already happened; a failed broadcast must not hide it.
    if let Err(err) = (ModerationActionExecuted {
        id: id.clone(),
        message_id: Some(message_id.to_string()),
        action_type: action_type.to_string(),
        status: status.to_string(),
    })
    .dispatch()
    .await
    {
        tracing::warn!(%id, %err, "Failed to broadcast moderation action event");
    }
}

#[cfg(test)]
mod fallback_nickname_tests {
    use super::fallback_nickname;

    /// The suffix must not repeat across calls made in the same instant. The
    /// previous time-derived suffix cycled every 90 seconds, so a burst of resets
    /// could hand two members the same nickname.
    #[test]
    fn fallback_nickname_is_unique_across_rapid_calls() {
        let names: std::collections::HashSet<String> = (0..1000).map(|_| fallback_nickname()).collect();
        assert_eq!(names.len(), 1000, "nickname suffixes collided");
    }

    #[test]
    fn fallback_nickname_keeps_the_expected_shape() {
        let name = fallback_nickname();
        assert!(name.starts_with("User"));
        assert_eq!(
            name.len(),
            "User".len() + 8,
            "suffix length must stay within Discord's limit for a fallback"
        );
    }
}
