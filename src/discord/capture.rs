use std::collections::HashSet;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use laravel::db;
use serenity::all::{ChannelId, GuildId, Message, MessageId, MessageUpdateEvent, Reaction, ReactionType};
use serenity::client::Context;

use crate::config::gmw::GmwConfig;
use crate::discord::components_v2;
use crate::discord::metadata::{
    build_message_metadata, evidence_signature, get_display_content, resolve_message_location,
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

async fn enrich_components_v2(cfg: &GmwConfig, msg: &Message, channel_id: &str, metadata: &mut serde_json::Value) {
    if !get_display_content(msg).trim().is_empty() || !msg.embeds.is_empty() || !msg.components.is_empty() {
        return;
    }
    let Some(ref token) = cfg.discord_token else {
        return;
    };
    let Some(raw) = components_v2::fetch_raw_message(token, channel_id, &msg.id.to_string()).await else {
        return;
    };
    components_v2::merge_raw_message(metadata, &raw);
}

fn display_content_with_components(msg: &Message, metadata: &serde_json::Value) -> String {
    let text = get_display_content(msg);
    if text.trim().is_empty() {
        components_v2::component_text(
            metadata
                .get("components")
                .and_then(serde_json::Value::as_array)
                .unwrap_or(&Vec::new()),
        )
    } else {
        text
    }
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
        && (cfg.bot_excluded_channel_ids.contains(channel_id)
            || cfg.welcome_channel_id.as_deref() == Some(channel_id)
            || cfg.goodbye_channel_id.as_deref() == Some(channel_id))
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
    let mut metadata_value = build_message_metadata(ctx, msg);
    enrich_components_v2(cfg, msg, &loc.channel_id, &mut metadata_value).await;
    // Refuse to capture rather than store the body in the clear.
    let content = match cipher.encrypt(&display_content_with_components(msg, &metadata_value)) {
        Ok(content) => content,
        Err(err) => {
            tracing::error!(%err, "Message content could not be encrypted; dropping capture");
            return;
        }
    };
    let created_at = msg.timestamp.unix_timestamp() * 1000;
    let (is_nsfw, is_private) = crate::moderation::eligibility::channel_skip_flags(Some(&metadata_value));
    let ai_status = crate::moderation::eligibility::capture_ai_status(
        cfg,
        &crate::moderation::eligibility::SkipAnalysisContext {
            channel_id: &loc.channel_id,
            thread_id: loc.thread_id.as_deref(),
            author_id: &user_id,
            is_nsfw,
            is_private,
        },
    );
    let metadata_str = metadata_value.to_string();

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
                reference_message_id, reference_channel_id, reference_guild_id, metadata, ai_status
             ) VALUES (
                {msg_id}, {guild_id}, {loc.channel_id}, {loc.thread_id}, {user_id}, {username}, {avatar_url},
                {content}, {created_at}, 'text', {is_reply}, {is_forward}, {is_crosspost},
                {ref_msg_id}, {ref_ch_id}, {ref_guild_id}, {metadata_str}, {ai_status}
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
            // A skipped message is never shown on any surface, so telling the
            // dashboard it was created only makes it refetch for nothing. The
            // row is already `skipped` at INSERT (not `pending`), so there is
            // no window in which a refresh could pick it up as "menunggu
            // keputusan".
            if ai_status != "skipped"
                && let Err(err) = (MessageCreated {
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
            let raw_ch = event.channel_id.to_string();
            if cfg.excluded_channel_ids.contains(&raw_ch) || cfg.excluded_thread_ids.contains(&raw_ch) {
                return;
            }
            if !cfg.effective_monitor_guild_ids.is_empty()
                && !event
                    .guild_id
                    .is_some_and(|gid| cfg.effective_monitor_guild_ids.contains(&gid.to_string()))
            {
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
    let existing_meta_str: String = existing
        .try_get::<Option<String>>("metadata")
        .ok()
        .flatten()
        .unwrap_or_default();
    let existing_meta: serde_json::Value = serde_json::from_str(&existing_meta_str).unwrap_or_default();
    let mut new_metadata = build_message_metadata(ctx, msg);
    enrich_components_v2(cfg, msg, &loc.channel_id, &mut new_metadata).await;
    let new_content = display_content_with_components(msg, &new_metadata);

    // Compare every rich part (embeds, links, components, stickers, poll,
    // attachments, reply, forward) and not just the body: Discord fills in
    // previews and link unfurls asynchronously, so an edit that only attaches
    // an embed or a button must still refresh the stored record.
    if new_content == old_content && evidence_signature(&new_metadata) == evidence_signature(&existing_meta) {
        return;
    }

    let edited_at = now_ms();
    let refreshed_metadata = new_metadata.to_string();
    let (is_nsfw, is_private) = crate::moderation::eligibility::channel_skip_flags(Some(&new_metadata));
    let author_id = msg.author.id.to_string();
    let ai_status = crate::moderation::eligibility::capture_ai_status(
        cfg,
        &crate::moderation::eligibility::SkipAnalysisContext {
            channel_id: &loc.channel_id,
            thread_id: loc.thread_id.as_deref(),
            author_id: &author_id,
            is_nsfw,
            is_private,
        },
    );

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
        && old_content != new_content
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
             ai_status = {ai_status},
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

    // Sync the attachment table with the edited message: drop attachments that
    // were removed (otherwise the worker keeps analysing a picture that is no
    // longer on the message) and insert newly added ones with an upload job.
    let guild_id = msg.guild_id.map(|g| g.to_string()).unwrap_or_default();
    let user_id = msg.author.id.to_string();
    let existing_att_rows = match db::query!("SELECT id FROM attachments WHERE message_id = {msg_id}")
        .select()
        .await
    {
        Ok(rows) => rows,
        Err(err) => {
            tracing::warn!(%msg_id, %err, "Failed to load attachments for edited message");
            Vec::new()
        }
    };
    let existing_att_ids: HashSet<String> = existing_att_rows
        .into_iter()
        .filter_map(|r| r.try_get::<String>("id").ok())
        .collect();
    let new_attachments: Vec<(String, String, i32, String, String)> = msg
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
    let desired_ids: HashSet<&str> = new_attachments.iter().map(|(id, ..)| id.as_str()).collect();
    let removed: Vec<String> = existing_att_ids
        .iter()
        .filter(|id| !desired_ids.contains(id.as_str()))
        .cloned()
        .collect();
    if !removed.is_empty() {
        let removed_json = serde_json::to_string(&removed).unwrap_or_else(|_| "[]".to_string());
        if let Err(err) = db::query!(
            "DELETE FROM attachments
             WHERE message_id = {msg_id}
               AND id IN (SELECT jsonb_array_elements_text({removed_json}::jsonb))"
        )
        .delete()
        .await
        {
            tracing::warn!(%msg_id, %err, "Failed to remove attachments dropped by edit");
        }
    }
    let mut new_uploads = Vec::new();
    let att_created_at = now_ms();
    for (att_id, filename, size, content_type, discord_url) in new_attachments {
        if existing_att_ids.contains(&att_id) {
            continue;
        }
        match db::query!(
            "INSERT INTO attachments (
                id, message_id, guild_id, channel_id, thread_id, user_id,
                filename, size, type, discord_url, upload_status, created_at
             ) VALUES (
                {att_id}, {msg_id}, {guild_id}, {loc.channel_id}, {loc.thread_id}, {user_id},
                {filename}, {size}, {content_type}, {discord_url}, 'pending', {att_created_at}
             ) ON CONFLICT (id) DO NOTHING"
        )
        .insert()
        .await
        {
            Ok(res) if res.rows_affected() > 0 => new_uploads.push((att_id, filename, content_type, discord_url)),
            Ok(_) => {}
            Err(err) => {
                tracing::warn!(%msg_id, %att_id, %err, "Failed to store attachment added by edit");
            }
        }
    }
    if !new_uploads.is_empty() {
        let http = Arc::clone(&ctx.http);
        for (att_id, filename, content_type, discord_url) in new_uploads {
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

    // Always announced on edit: a row that was visible before an edit that
    // turns it `skipped` (channel went private, author added to the skip list)
    // must trigger a refresh so the dashboard drops it.
    if let Err(err) = (MessageUpdated {
        id: msg_id.clone(),
        edited_at,
        ai_status: ai_status.to_string(),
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

/// Emoji identity for the `message_reactions` row: the unicode glyph, or the
/// custom emoji's id/name/animated flag.
fn reaction_fields(kind: &ReactionType) -> (String, Option<String>, bool) {
    match kind {
        ReactionType::Unicode(name) => (name.clone(), None, false),
        ReactionType::Custom { animated, id, name } => (
            name.clone().unwrap_or_else(|| id.to_string()),
            Some(id.to_string()),
            *animated,
        ),
        _ => ("?".to_string(), None, false),
    }
}

/// Records one reaction add/remove event.
///
/// The table already existed in the schema but nothing ever wrote to it, so a
/// message's reactions (often the signal that a community recognised a scam or
/// raid) were invisible in the archive. Rows are only written for messages we
/// captured — a reaction on a message outside our scope is ignored, matching
/// the capture filter.
pub async fn handle_reaction_event(cfg: &GmwConfig, reaction: &Reaction, reaction_type: &'static str) {
    let guild_id = match reaction.guild_id {
        Some(g) => g.to_string(),
        None => return,
    };
    let channel_id = reaction.channel_id.to_string();
    if cfg.excluded_channel_ids.contains(&channel_id) || cfg.excluded_thread_ids.contains(&channel_id) {
        return;
    }
    if !cfg.effective_monitor_guild_ids.is_empty() && !cfg.effective_monitor_guild_ids.contains(&guild_id) {
        return;
    }

    let msg_id = reaction.message_id.to_string();
    let (emoji, emoji_id, animated) = reaction_fields(&reaction.emoji);
    let Some(user_id) = reaction.user_id else {
        return;
    };
    let user_id = user_id.to_string();

    // Only record for a message that is in the archive; an FK-free table would
    // otherwise fill with reactions to messages we never captured.
    let exists = match db::query!("SELECT 1 AS present FROM messages WHERE id = {msg_id}")
        .select_one()
        .await
    {
        Ok(row) => row.is_some(),
        Err(err) => {
            tracing::debug!(%msg_id, %err, "Reaction capture could not check message existence");
            return;
        }
    };
    if !exists {
        return;
    }

    let username: String = reaction
        .member
        .as_ref()
        .and_then(|m| m.nick.clone())
        .or_else(|| reaction.member.as_ref().map(|m| m.user.name.clone()))
        .unwrap_or_default();

    let emoji_key = emoji_id.as_deref().unwrap_or("unicode");
    let row_id = format!("{msg_id}:{user_id}:{emoji_key}:{reaction_type}:{}", now_ms());
    let created_at = now_ms();
    if let Err(err) = db::query!(
        "INSERT INTO message_reactions (
            id, message_id, channel_id, guild_id, user_id, username, emoji, emoji_id, animated, reaction_type, created_at
         ) VALUES (
            {row_id}, {msg_id}, {channel_id}, {guild_id}, {user_id}, {username}, {emoji}, {emoji_id}, {animated}, {reaction_type}, {created_at}
         ) ON CONFLICT (id) DO NOTHING"
    )
    .insert()
    .await
    {
        tracing::debug!(%msg_id, %err, "Failed to record message reaction");
        return;
    }

    // Keep the stored reaction summary on the message in step with the event.
    // Best-effort: the authoritative list is Discord's, this is a local snapshot.
    refresh_reaction_summary(&msg_id).await;
}

/// Rewrites the message's `metadata.reactions` array from the current reaction
/// rows so the archive shows accurate counts after adds and removes.
pub async fn refresh_reaction_summary(msg_id: &str) {
    let rows = match db::query!(
        "SELECT emoji, emoji_id, animated,
                COUNT(*) FILTER (WHERE reaction_type = 'add')::int -
                COUNT(*) FILTER (WHERE reaction_type = 'remove')::int AS net
         FROM message_reactions
         WHERE message_id = {msg_id}
         GROUP BY emoji, emoji_id, animated
         HAVING COUNT(*) FILTER (WHERE reaction_type = 'add') - COUNT(*) FILTER (WHERE reaction_type = 'remove') > 0"
    )
    .select()
    .await
    {
        Ok(rows) => rows,
        Err(err) => {
            tracing::debug!(%msg_id, %err, "Failed to compute reaction summary");
            return;
        }
    };

    let reactions: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|row| {
            serde_json::json!({
                "emoji": row.try_get::<String>("emoji").unwrap_or_default(),
                "emojiId": row.try_get::<Option<String>>("emoji_id").ok().flatten(),
                "animated": row.try_get::<bool>("animated").unwrap_or(false),
                "count": row.try_get::<i32>("net").unwrap_or(0),
                "me": false,
            })
        })
        .collect();

    let reactions_json = match serde_json::to_string(&reactions) {
        Ok(json) => json,
        Err(err) => {
            tracing::debug!(%msg_id, %err, "Failed to encode reaction summary");
            return;
        }
    };

    if let Err(err) = db::query!(
        "UPDATE messages
         SET metadata = (
             COALESCE(NULLIF(metadata::text, ''), '{{}}')::jsonb || jsonb_build_object('reactions', {reactions_json}::jsonb)
         )::text
         WHERE id = {msg_id}"
    )
    .update()
    .await
    {
        tracing::debug!(%msg_id, %err, "Failed to update reaction summary on message");
    }
}
