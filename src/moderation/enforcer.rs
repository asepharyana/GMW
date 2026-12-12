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

pub async fn run_once(
    cfg: &GmwConfig,
    ai: &AiClient,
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
    let _ = db::query!(
        "UPDATE verdicts
         SET auto_delete_state = 'pending'
         WHERE auto_delete_state = 'claimed' AND auto_delete_claimed_at < {stale_cutoff}"
    )
    .update()
    .await;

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
              AND (
                v.auto_delete_state IS NULL
                OR v.auto_delete_state = 'pending'
                OR (
                    v.auto_delete_state = 'failed'
                    AND v.auto_delete_attempts < {MAX_ATTEMPTS}
                    AND COALESCE(v.auto_delete_claimed_at, 0) <= {cooldown_cutoff}
                )
              )
              AND COALESCE((m.metadata::jsonb -> 'channel' ->> 'nsfw')::boolean, false) = false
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
        RETURNING v.message_id, v.status, v.reason, v.confidence,
                  to_json(v.categories)::text AS categories_json,
                  to_json(v.flags)::text AS flags_json,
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
        let content: String = row.try_get("content").unwrap_or_default();
        let edited_content: Option<String> = row.try_get("edited_content").ok().flatten();
        let deleted_at: Option<i64> = row.try_get("deleted_at").ok().flatten();
        let metadata_str: Option<String> = row.try_get("metadata").ok().flatten();
        let metadata = metadata_str
            .as_deref()
            .and_then(|s| serde_json::from_str::<Value>(s).ok());

        let status: String = row.try_get("status")?;
        let reason: Option<String> = row.try_get("reason").ok().flatten();
        let confidence: f64 = row.try_get::<f32>("confidence").unwrap_or(0.0) as f64;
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
        let analysis: String = row.try_get("analysis").unwrap_or_default();
        let attempts: i32 = row.try_get("auto_delete_attempts").unwrap_or(0);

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

        if is_nickname_only_violation(&emsg, &everdict) {
            let ok = try_reset_nickname(
                cfg,
                ai,
                &rt.http,
                enforcer,
                &guild_id,
                &user_id,
                &msg_id,
                username.as_deref(),
                &emsg,
                reason.as_deref().unwrap_or("nickname melanggar aturan server"),
            )
            .await;

            let next_state = if ok { "done" } else { "failed" };
            let next_attempts = if ok { attempts } else { attempts + 1 };
            let _ = db::query!(
                "UPDATE verdicts SET auto_delete_state = {next_state}, auto_delete_attempts = {next_attempts}
                 WHERE message_id = {msg_id}"
            )
            .update()
            .await;
            continue;
        }

        if is_name_implicated(&emsg, &everdict) {
            let _ = try_reset_nickname(
                cfg,
                ai,
                &rt.http,
                enforcer,
                &guild_id,
                &user_id,
                &msg_id,
                username.as_deref(),
                &emsg,
                "nickname juga melanggar; nickname direset dan pesan dihapus",
            )
            .await;
        }

        if deleted_at.is_some() {
            let _ = db::query!("UPDATE verdicts SET auto_delete_state = 'done' WHERE message_id = {msg_id}")
                .update()
                .await;
            continue;
        }

        if !is_eligible_for_auto_delete(cfg, &emsg, &everdict) {
            let _ = db::query!("UPDATE verdicts SET auto_delete_state = 'skipped' WHERE message_id = {msg_id}")
                .update()
                .await;
            continue;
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
                let _ = db::query!("UPDATE verdicts SET auto_delete_state = 'done' WHERE message_id = {msg_id}")
                    .update()
                    .await;
                record_moderation_action(
                    &msg_id,
                    &user_id,
                    &guild_id,
                    "delete_message",
                    reason.as_deref().unwrap_or("melanggar aturan server"),
                    "executed",
                    None,
                )
                .await;
            }
            Err(err) => {
                let err_str = err.to_string();
                if is_already_deleted_discord_error(&err_str) {
                    let _ = db::query!("UPDATE verdicts SET auto_delete_state = 'done' WHERE message_id = {msg_id}")
                        .update()
                        .await;
                } else {
                    let next_attempts = attempts + 1;
                    let _ = db::query!(
                        "UPDATE verdicts SET auto_delete_state = 'failed', auto_delete_attempts = {next_attempts}
                         WHERE message_id = {msg_id}"
                    )
                    .update()
                    .await;
                    record_moderation_action(
                        &msg_id,
                        &user_id,
                        &guild_id,
                        "delete_message",
                        reason.as_deref().unwrap_or("melanggar aturan server"),
                        "failed",
                        Some(&err_str),
                    )
                    .await;
                }
            }
        }
    }

    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn try_reset_nickname(
    cfg: &GmwConfig,
    ai: &AiClient,
    http: &serenity::http::Http,
    enforcer: &EnforcerState,
    guild_id: &str,
    user_id: &str,
    msg_id: &str,
    username: Option<&str>,
    emsg: &EligibilityMessage,
    reason: &str,
) -> bool {
    if holds_exempt_role(cfg, emsg) {
        return true;
    }

    let cooldown_key = format!("{guild_id}:{user_id}");
    if enforcer.nickname_cooldown.get(&cooldown_key).await.is_some() {
        return true;
    }

    let (Ok(gid), Ok(uid)) = (guild_id.parse::<u64>(), user_id.parse::<u64>()) else {
        return false;
    };

    if let Err(err) = GuildId::new(gid)
        .edit_member(http, UserId::new(uid), EditMember::new().nickname(""))
        .await
    {
        tracing::warn!(%msg_id, %user_id, %err, "Failed to reset nickname");
        record_moderation_action(
            msg_id,
            user_id,
            guild_id,
            "reset_nickname",
            reason,
            "failed",
            Some(&err.to_string()),
        )
        .await;
        return false;
    }

    if let Some(uname) = username
        && ai.is_configured()
        && let Ok(resp) = ai
            .complete_text(
                USERNAME_SYSTEM_PROMPT,
                &format!("Username: \"{uname}\""),
                100,
                Duration::from_secs(10),
            )
            .await
        && let Some(json_val) = extract_lenient_json(&resp.text)
        && json_val.get("offensive").and_then(Value::as_bool).unwrap_or(false)
    {
        let suffix = (now_ms() % 90000).abs() + 10000;
        let random_nick = format!("User{suffix}");
        let _ = GuildId::new(gid)
            .edit_member(http, UserId::new(uid), EditMember::new().nickname(&random_nick))
            .await;
    }

    enforcer.nickname_cooldown.insert(cooldown_key, now_ms()).await;
    record_moderation_action(msg_id, user_id, guild_id, "reset_nickname", reason, "executed", None).await;
    true
}

async fn record_moderation_action(
    message_id: &str,
    user_id: &str,
    guild_id: &str,
    action_type: &str,
    reason: &str,
    status: &str,
    error: Option<&str>,
) {
    let id = Uuid::new_v4().to_string();
    let ts = now_ms();
    let executed_at = if status == "executed" { Some(ts) } else { None };

    let _ = db::query!(
        "INSERT INTO moderation_actions (
            id, message_id, user_id, guild_id, action_type, reason,
            executed_by, status, error, created_at, executed_at
         ) VALUES (
            {id}, {message_id}, {user_id}, {guild_id}, {action_type}, {reason},
            'auto-delete-manager', {status}, {error}, {ts}, {executed_at}
         )"
    )
    .insert()
    .await;

    let _ = (ModerationActionExecuted {
        id,
        message_id: Some(message_id.to_string()),
        action_type: action_type.to_string(),
        status: status.to_string(),
    })
    .dispatch()
    .await;
}
