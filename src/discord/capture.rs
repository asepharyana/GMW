use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use laravel::db;
use serenity::all::{ChannelId, GuildId, Message, MessageId, MessageUpdateEvent};
use serenity::client::Context;

use crate::config::gmw::GmwConfig;
use crate::discord::metadata::{
    build_message_metadata, embed_evidence_signature, extract_embeds_json, get_display_content,
    resolve_message_location,
};
use crate::events::{MessageCreated, MessageDeleted, MessageUpdated};
use crate::jobs::attachment_upload::process_attachment_upload;
use crate::support::crypto::DataCipher;
use crate::support::metrics::MESSAGES_CAPTURED_TOTAL;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn should_capture_location(
    cfg: &GmwConfig,
    guild_id: Option<GuildId>,
    channel_id: &str,
    thread_id: Option<&str>,
) -> bool {
    let Some(gid) = guild_id else {
        return false;
    };
    let gid_str = gid.to_string();

    if cfg.excluded_channel_ids.contains(channel_id) {
        return false;
    }
    if let Some(tid) = thread_id
        && cfg.excluded_thread_ids.contains(tid)
    {
        return false;
    }

    let targets = if !cfg.effective_monitor_guild_ids.is_empty() {
        cfg.effective_monitor_guild_ids.as_slice()
    } else if let Some(ref g) = cfg.effective_text_guild_id {
        std::slice::from_ref(g)
    } else {
        return false;
    };

    if !targets.iter().any(|t| t == &gid_str) {
        return false;
    }
    if let Some(ref target_channel) = cfg.text_channel_id
        && channel_id != target_channel
        && thread_id != Some(target_channel.as_str())
    {
        return false;
    }

    true
}

pub fn is_bot_excluded(cfg: &GmwConfig, is_bot: bool, channel_id: &str) -> bool {
    is_bot
        && (cfg.bot_excluded_channel_ids.contains(channel_id) || cfg.welcome_channel_id.as_deref() == Some(channel_id))
}

pub async fn handle_message_create(ctx: &Context, cfg: &GmwConfig, cipher: &DataCipher, msg: &Message) {
    let loc = resolve_message_location(ctx, msg);
    if !should_capture_location(cfg, msg.guild_id, &loc.channel_id, loc.thread_id.as_deref()) {
        return;
    }
    if is_bot_excluded(cfg, msg.author.bot, &loc.channel_id) {
        return;
    }

    let guild_id = match msg.guild_id {
        Some(g) => g.to_string(),
        None => return,
    };
    let msg_id = msg.id.to_string();
    let user_id = msg.author.id.to_string();
    let username = msg.author.name.clone();
    let avatar_url = msg.author.avatar_url();
    // Refuse to capture rather than store the body in the clear.
    let content = match cipher.encrypt(&get_display_content(msg)) {
        Ok(content) => content,
        Err(err) => {
            tracing::error!(%err, "Message content could not be encrypted; dropping capture");
            return;
        }
    };
    let created_at = msg.timestamp.unix_timestamp() * 1000;
    let metadata_str = build_message_metadata(ctx, msg).to_string();

    let (is_reply, is_forward, is_crosspost, ref_msg_id, ref_ch_id, ref_guild_id) =
        if let Some(ref r) = msg.message_reference {
            let is_fwd = !msg.message_snapshots.is_empty();
            (
                if is_fwd { None } else { Some(true) },
                if is_fwd { Some(true) } else { None },
                None::<bool>,
                r.message_id.map(|id| id.to_string()),
                Some(r.channel_id.to_string()),
                r.guild_id.map(|id| id.to_string()),
            )
        } else {
            (None, None, None, None, None, None)
        };

    let attachments: Vec<_> = msg
        .attachments
        .iter()
        .map(|a| {
            (
                a.id.to_string(),
                a.filename.clone(),
                a.size as i32,
                a.content_type
                    .clone()
                    .unwrap_or_else(|| "application/octet-stream".to_string()),
                a.url.clone(),
            )
        })
        .collect();

    let tx_res = db::transaction(async |_tx| {
        let inserted = db::query!(
            "INSERT INTO messages (
                id, guild_id, channel_id, thread_id, user_id, username, avatar_url,
                content, created_at, type, is_reply, is_forward, is_crosspost,
                reference_message_id, reference_channel_id, reference_guild_id, metadata
             ) VALUES (
                {msg_id}, {guild_id}, {loc.channel_id}, {loc.thread_id}, {user_id}, {username}, {avatar_url},
                {content}, {created_at}, 'text', {is_reply}, {is_forward}, {is_crosspost},
                {ref_msg_id}, {ref_ch_id}, {ref_guild_id}, {metadata_str}
             ) ON CONFLICT (id) DO NOTHING"
        )
        .insert()
        .await?;

        if inserted.rows_affected() == 0 {
            return Ok(false);
        }

        let att_created_at = now_ms();
        for (att_id, filename, size, content_type, discord_url) in &attachments {
            db::query!(
                "INSERT INTO attachments (
                    id, message_id, guild_id, channel_id, thread_id, user_id,
                    filename, size, type, discord_url, upload_status, created_at
                 ) VALUES (
                    {att_id}, {msg_id}, {guild_id}, {loc.channel_id}, {loc.thread_id}, {user_id},
                    {filename}, {size}, {content_type}, {discord_url}, 'pending', {att_created_at}
                 ) ON CONFLICT (id) DO NOTHING"
            )
            .insert()
            .await?;
        }

        Ok(true)
    })
    .await;

    match tx_res {
        Ok(true) => {
            MESSAGES_CAPTURED_TOTAL.inc();
            if let Err(err) = (MessageCreated {
                id: msg_id.clone(),
                guild_id,
                channel_id: loc.channel_id,
                thread_id: loc.thread_id,
                user_id,
                username,
                created_at,
            })
            .dispatch()
            .await
            {
                tracing::warn!(%msg_id, %err, "Failed to broadcast message_created");
            }

            let http = Arc::clone(&ctx.http);
            for (att_id, filename, _size, content_type, discord_url) in attachments {
                let cfg_clone = cfg.clone();
                let http_clone = Arc::clone(&http);
                let ch_id = msg.channel_id;
                let m_id = msg.id;
                laravel::task::spawn(async move {
                    process_attachment_upload(
                        &cfg_clone,
                        http_clone,
                        att_id,
                        ch_id,
                        m_id,
                        discord_url,
                        filename,
                        content_type,
                    )
                    .await;
                });
            }
        }
        Ok(false) => {}
        Err(err) => {
            tracing::error!(%msg_id, %err, "Failed to persist captured message");
        }
    }
}

pub async fn handle_message_update(
    ctx: &Context,
    cfg: &GmwConfig,
    cipher: &DataCipher,
    event: &MessageUpdateEvent,
    new_msg: Option<&Message>,
) {
    let fetched_msg;
    let msg = match new_msg {
        Some(m) => m,
        None => {
            if !should_capture_location(cfg, event.guild_id, &event.channel_id.to_string(), None) {
                return;
            }
            match ctx.http.get_message(event.channel_id, event.id).await {
                Ok(mut m) => {
                    if m.guild_id.is_none() {
                        m.guild_id = event.guild_id;
                    }
                    fetched_msg = m;
                    &fetched_msg
                }
                Err(err) => {
                    tracing::debug!(msg_id = %event.id, %err, "Failed to fetch uncached updated message");
                    return;
                }
            }
        }
    };
    let loc = resolve_message_location(ctx, msg);
    if !should_capture_location(cfg, msg.guild_id, &loc.channel_id, loc.thread_id.as_deref()) {
        return;
    }
    if is_bot_excluded(cfg, msg.author.bot, &loc.channel_id) {
        return;
    }

    let msg_id = event.id.to_string();
    let existing = match db::query!("SELECT content, edited_content, metadata FROM messages WHERE id = {msg_id}")
        .select_one()
        .await
    {
        Ok(Some(row)) => row,
        Ok(None) => {
            handle_message_create(ctx, cfg, cipher, msg).await;
            return;
        }
        Err(err) => {
            tracing::error!(%msg_id, %err, "Failed to query message for update");
            return;
        }
    };

    let old_content: String = existing
        .try_get::<Option<String>>("edited_content")
        .ok()
        .flatten()
        .or_else(|| existing.try_get::<String>("content").ok())
        .map(|s| cipher.decrypt(&s))
        .unwrap_or_default();
    let new_content = get_display_content(msg);

    let existing_meta_str: String = existing
        .try_get::<Option<String>>("metadata")
        .ok()
        .flatten()
        .unwrap_or_default();
    let existing_meta: serde_json::Value = serde_json::from_str(&existing_meta_str).unwrap_or_default();
    let existing_embeds = existing_meta
        .get("embeds")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let new_embeds = extract_embeds_json(msg);

    if new_content == old_content && embed_evidence_signature(&new_embeds) == embed_evidence_signature(&existing_embeds)
    {
        return;
    }

    let edited_at = now_ms();
    let refreshed_metadata = build_message_metadata(ctx, msg).to_string();

    // An edit that cannot be encrypted must not overwrite the stored ciphertext
    // with cleartext, so abandon the update and let the next event retry.
    let (enc_old_content, enc_new_content) = match (cipher.encrypt(&old_content), cipher.encrypt(&new_content)) {
        (Ok(old), Ok(new)) => (old, new),
        (Err(err), _) | (_, Err(err)) => {
            tracing::error!(%msg_id, %err, "Message edit could not be encrypted; skipping update");
            return;
        }
    };

    if !old_content.is_empty()
        && let Err(err) = db::query!(
            "INSERT INTO message_edits (message_id, old_content, edited_at)
             VALUES ({msg_id}, {enc_old_content}, {edited_at})"
        )
        .insert()
        .await
    {
        tracing::error!(%msg_id, %err, "Failed to save message edit history");
    }

    if let Err(err) = db::query!(
        "UPDATE messages
         SET edited_content = {enc_new_content},
             edited_at = {edited_at},
             metadata = {refreshed_metadata},
             type = 'edited',
             ai_status = 'pending',
             ready_for_work_at = (extract(epoch from now()) * 1000)::bigint,
             worker_id = NULL,
             lease_until = NULL,
             attempts = 0,
             ai_moderation_flags = NULL,
             ai_moderation_score = NULL,
             ai_analysis = NULL,
             ai_categories = NULL,
             ai_confidence = NULL,
             ai_analyzed_at = NULL,
             ai_error = NULL,
             last_error = NULL
         WHERE id = {msg_id}"
    )
    .update()
    .await
    {
        tracing::error!(%msg_id, %err, "Failed to update edited message");
        return;
    }

    if let Err(err) = (MessageUpdated {
        id: msg_id.clone(),
        edited_at,
        ai_status: "pending".to_string(),
    })
    .dispatch()
    .await
    {
        tracing::warn!(%msg_id, %err, "Failed to broadcast message_updated");
    }
}

pub async fn handle_message_delete(channel_id: ChannelId, deleted_message_id: MessageId, guild_id: Option<GuildId>) {
    // No location pre-gate: a delete event only carries the message's own
    // channel, which is the *thread* id for a thread message, and the parent
    // channel lives only on the stored row. Gating on `channel_id` here dropped
    // every thread deletion whenever `TEXT_CHANNEL_ID` was set. The UPDATE below
    // matches only rows we captured, so it is already scoped correctly.
    let msg_id = deleted_message_id.to_string();
    let deleted_at = now_ms();
    match db::query!(
        "UPDATE messages SET deleted_at = {deleted_at}, type = 'deleted'
         WHERE id = {msg_id} AND deleted_at IS NULL"
    )
    .update()
    .await
    {
        Ok(affected) if affected > 0 => {
            if let Err(err) = (MessageDeleted {
                id: msg_id.clone(),
                deleted_at,
            })
            .dispatch()
            .await
            {
                tracing::warn!(%msg_id, %err, "Failed to broadcast message_deleted");
            }
        }
        Ok(_) => {}
        Err(err) => {
            tracing::error!(%msg_id, %channel_id, ?guild_id, %err, "Failed to mark message deleted");
        }
    }
}

/// Marks every purged message deleted in one statement.
///
/// Discord sends `MESSAGE_DELETE_BULK` for a purge (a moderator's bulk delete,
/// the bot's own purge, automod), and serenity dispatches it to
/// `message_delete_bulk`, not `message_delete`. Without this handler a purged
/// row kept `deleted_at IS NULL` forever — the worker went on analysing content
/// that no longer existed, and the row stayed claimable, which is exactly the
/// state migrations 0002/0003 forbid.
pub async fn handle_message_delete_bulk(channel_id: ChannelId, message_ids: &[MessageId], guild_id: Option<GuildId>) {
    if message_ids.is_empty() {
        return;
    }

    let ids: Vec<String> = message_ids.iter().map(MessageId::to_string).collect();
    let ids_json = match serde_json::to_string(&ids) {
        Ok(json) => json,
        Err(err) => {
            tracing::error!(%channel_id, ?guild_id, %err, "Failed to encode bulk-deleted ids");
            return;
        }
    };
    let deleted_at = now_ms();

    let rows = match db::query!(
        "UPDATE messages SET deleted_at = {deleted_at}, type = 'deleted'
         WHERE deleted_at IS NULL
           AND id IN (SELECT jsonb_array_elements_text({ids_json}::jsonb))
         RETURNING id"
    )
    .select()
    .await
    {
        Ok(rows) => rows,
        Err(err) => {
            tracing::error!(%channel_id, ?guild_id, %err, "Failed to mark bulk-deleted messages");
            return;
        }
    };

    for row in rows {
        let Ok(id) = row.try_get::<String>("id") else {
            continue;
        };
        if let Err(err) = (MessageDeleted {
            id: id.clone(),
            deleted_at,
        })
        .dispatch()
        .await
        {
            tracing::warn!(%id, %err, "Failed to broadcast message_deleted");
        }
    }
}
