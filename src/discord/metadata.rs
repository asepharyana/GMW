use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Map, Value, json};
use serenity::all::{
    ActionRow, ActionRowComponent, Attachment, ChannelType, Embed, Guild, GuildChannel, Message, MessageFlags,
    MessageSnapshot, MessageType, PermissionOverwrite, PermissionOverwriteType, Permissions, Poll, RoleId, StickerItem,
};
use serenity::client::Context;

#[derive(Debug, Clone)]
pub struct MessageLocation {
    pub channel_id: String,
    pub thread_id: Option<String>,
}

/// Everything the metadata builder needs that comes from the cache rather than
/// the message itself. Keeping it a plain value lets the pure builder run in
/// unit tests without a live Discord context.
#[derive(Debug, Clone, Default)]
pub struct MessageContextInfo {
    pub channel_name: Option<String>,
    pub channel_topic: Option<String>,
    pub channel_nsfw: bool,
    pub channel_private: bool,
    pub member_display_name: Option<String>,
    pub member_roles: Vec<String>,
}

pub fn resolve_message_location(ctx: &Context, msg: &Message) -> MessageLocation {
    if let Some(guild_id) = msg.guild_id
        && let Some(guild) = ctx.cache.guild(guild_id)
    {
        if let Some(thread) = guild.threads.iter().find(|t| t.id == msg.channel_id) {
            return MessageLocation {
                channel_id: thread
                    .parent_id
                    .map(|p| p.to_string())
                    .unwrap_or_else(|| msg.channel_id.to_string()),
                thread_id: Some(msg.channel_id.to_string()),
            };
        }
        if let Some(ch) = guild.channels.get(&msg.channel_id)
            && matches!(
                ch.kind,
                ChannelType::PublicThread | ChannelType::PrivateThread | ChannelType::NewsThread
            )
        {
            return MessageLocation {
                channel_id: ch
                    .parent_id
                    .map(|p| p.to_string())
                    .unwrap_or_else(|| msg.channel_id.to_string()),
                thread_id: Some(msg.channel_id.to_string()),
            };
        }
    }

    MessageLocation {
        channel_id: msg.channel_id.to_string(),
        thread_id: None,
    }
}

pub fn get_display_content(msg: &Message) -> String {
    if !msg.content.trim().is_empty() {
        return msg.content.clone();
    }
    if let Some(snap) = msg.message_snapshots.first()
        && !snap.content.trim().is_empty()
    {
        return snap.content.clone();
    }
    String::new()
}

/// A stable, complete fingerprint of the embed set.
///
/// It used to read only title/description/url, so an edit that changed a field,
/// footer, image or author went unnoticed and the stored preview stayed stale.
pub fn embed_evidence_signature(embeds: &[Value]) -> String {
    embeds
        .iter()
        .map(|e| serde_json::to_string(e).unwrap_or_default())
        .collect::<Vec<_>>()
        .join(";")
}

/// Fingerprint of every rich part of a message besides its plain text.
///
/// Discord fills embeds and link previews in asynchronously and a link unfurl
/// can change components/attachments without touching `content`, so the edit
/// path compares this rather than the text alone.
pub fn evidence_signature(metadata: &Value) -> String {
    let mut picked = Map::new();
    for key in [
        "embeds",
        "links",
        "components",
        "componentText",
        "stickers",
        "poll",
        "attachments",
        "reply",
        "forwarded",
    ] {
        if let Some(value) = metadata.get(key) {
            picked.insert(key.to_string(), value.clone());
        }
    }
    serde_json::to_string(&Value::Object(picked)).unwrap_or_default()
}

/// Applies the `@everyone` permission overwrites for one channel/category level.
pub fn apply_everyone_overwrites(
    mut permissions: Permissions,
    overwrites: &[PermissionOverwrite],
    everyone_role_id: RoleId,
) -> Permissions {
    for overwrite in overwrites {
        if matches!(overwrite.kind, PermissionOverwriteType::Role(role_id) if role_id == everyone_role_id) {
            permissions.remove(overwrite.deny);
            permissions.insert(overwrite.allow);
        }
    }
    permissions
}

/// Whether `@everyone` can view a channel after applying overwrites from the
/// root category down to the channel itself (or its parent chain).
pub fn everyone_can_view(
    base_permissions: Permissions,
    overwrite_levels: &[&[PermissionOverwrite]],
    everyone_role_id: RoleId,
) -> bool {
    let permissions = overwrite_levels
        .iter()
        .fold(base_permissions, |permissions, overwrites| {
            apply_everyone_overwrites(permissions, overwrites, everyone_role_id)
        });
    permissions.contains(Permissions::VIEW_CHANNEL)
}

/// Whether a channel is private to the guild's default `@everyone` role.
///
/// Discord keeps a channel readable by everyone unless the effective
/// permissions after the `@everyone` role and the channel/category overwrites
/// remove `View Channel`. A private channel (and every thread under it, which
/// inherits its parent's visibility) is out of scope for AI moderation: its
/// content is deliberately limited to the roles granted access, so analysing
/// it would send restricted messages to the model.
pub fn channel_hidden_from_everyone(
    kind: ChannelType,
    base_permissions: Permissions,
    overwrite_levels: &[&[PermissionOverwrite]],
    everyone_role_id: RoleId,
) -> bool {
    kind == ChannelType::PrivateThread || !everyone_can_view(base_permissions, overwrite_levels, everyone_role_id)
}

pub fn is_everyone_hidden_channel(guild: &Guild, channel: &GuildChannel) -> bool {
    let everyone_role_id = guild.id.everyone_role();
    let base_permissions = guild
        .roles
        .get(&everyone_role_id)
        .map(|role| role.permissions)
        .unwrap_or(Permissions::VIEW_CHANNEL);

    let mut chain: Vec<&GuildChannel> = Vec::new();
    let mut current = Some(channel);
    while let Some(channel) = current {
        chain.push(channel);
        current = channel.parent_id.and_then(|parent_id| guild.channels.get(&parent_id));
    }
    chain.reverse();
    let levels: Vec<&[PermissionOverwrite]> = chain
        .iter()
        .map(|channel| channel.permission_overwrites.as_slice())
        .collect();
    channel_hidden_from_everyone(channel.kind, base_permissions, &levels, everyone_role_id)
}

fn url_regex() -> &'static Regex {
    static URL_RE: OnceLock<Regex> = OnceLock::new();
    URL_RE.get_or_init(|| Regex::new(r#"(?i)https?://[^\s<>()\[\]{}"']+"#).expect("valid url regex"))
}

/// Every `http(s)` URL in a piece of text, in order, without trailing sentence
/// punctuation and without duplicates.
pub fn extract_links(text: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut links = Vec::new();
    for found in url_regex().find_iter(text) {
        let trimmed = found.as_str().trim_end_matches(['.', ',', ';', ':', '!', '?', '|']);
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.to_string()) {
            links.push(trimmed.to_string());
        }
    }
    links
}

/// The full embed as Discord sent it, including fields, footer, author,
/// provider, video, colour and timestamp. The old capture kept only
/// title/description/url plus image and thumbnail, so an embed whose violation
/// lived in a field or footer (common for scam and gambling bots) was stored as
/// an empty card.
pub fn embed_to_json(embed: &Embed) -> Value {
    let fields: Vec<Value> = embed
        .fields
        .iter()
        .map(|field| {
            json!({
                "name": field.name,
                "value": field.value,
                "inline": field.inline,
            })
        })
        .collect();
    json!({
        "kind": embed.kind,
        "title": embed.title,
        "description": embed.description,
        "url": embed.url,
        "timestamp": embed.timestamp.as_ref().and_then(|t| t.to_rfc3339()),
        "color": embed.colour.map(|c| c.0),
        "footer": embed.footer.as_ref().map(|f| json!({
            "text": f.text,
            "icon_url": f.icon_url,
        })),
        "image": embed.image.as_ref().map(|i| json!({
            "url": i.url,
            "width": i.width,
            "height": i.height,
        })),
        "thumbnail": embed.thumbnail.as_ref().map(|t| json!({
            "url": t.url,
            "width": t.width,
            "height": t.height,
        })),
        "video": embed.video.as_ref().map(|v| json!({
            "url": v.url,
            "width": v.width,
            "height": v.height,
        })),
        "provider": embed.provider.as_ref().map(|p| json!({
            "name": p.name,
            "url": p.url,
        })),
        "author": embed.author.as_ref().map(|a| json!({
            "name": a.name,
            "url": a.url,
            "icon_url": a.icon_url,
        })),
        "fields": fields,
    })
}

pub fn extract_embeds_json(msg: &Message) -> Vec<Value> {
    msg.embeds.iter().map(embed_to_json).collect()
}

fn component_row_to_json(row: &ActionRow) -> Vec<Value> {
    let mut out = Vec::new();
    for component in &row.components {
        match component {
            ActionRowComponent::Button(button) => {
                let (url, custom_id, style) = match &button.data {
                    serenity::all::ButtonKind::Link { url } => (Some(url.clone()), None, Some(5)),
                    serenity::all::ButtonKind::Premium { .. } => (None, None, Some(6)),
                    serenity::all::ButtonKind::NonLink { custom_id, style } => {
                        (None, Some(custom_id.clone()), Some(u8::from(*style)))
                    }
                };
                out.push(json!({
                    "kind": "button",
                    "label": button.label,
                    "url": url,
                    "customId": custom_id,
                    "style": style,
                    "disabled": button.disabled,
                    "emoji": button.emoji.as_ref().map(reaction_type_to_json),
                }));
            }
            ActionRowComponent::SelectMenu(menu) => {
                out.push(json!({
                    "kind": "select",
                    "placeholder": menu.placeholder,
                    "disabled": menu.disabled,
                    "options": menu.options.iter().map(|o| json!({
                        "label": o.label,
                        "value": o.value,
                        "description": o.description,
                    })).collect::<Vec<_>>(),
                }));
            }
            ActionRowComponent::InputText(_) => {}
            _ => {}
        }
    }
    out
}

pub fn extract_components_json(msg: &Message) -> Vec<Value> {
    let mut out = Vec::new();
    for row in &msg.components {
        out.extend(component_row_to_json(row));
    }
    out
}

fn reaction_type_to_json(kind: &serenity::all::ReactionType) -> Value {
    match kind {
        serenity::all::ReactionType::Unicode(name) => json!({ "name": name, "id": Value::Null, "animated": false }),
        serenity::all::ReactionType::Custom { animated, id, name } => {
            json!({ "name": name, "id": id.to_string(), "animated": animated })
        }
        _ => Value::Null,
    }
}

fn reaction_display(kind: &serenity::all::ReactionType) -> (String, Option<String>, bool) {
    match kind {
        serenity::all::ReactionType::Unicode(name) => (name.clone(), None, false),
        serenity::all::ReactionType::Custom { animated, id, name } => (
            name.clone().unwrap_or_else(|| format!(":{id}:")),
            Some(id.to_string()),
            *animated,
        ),
        _ => ("?".to_string(), None, false),
    }
}

fn reactions_json(msg: &Message) -> Vec<Value> {
    msg.reactions
        .iter()
        .map(|reaction| {
            let (emoji, emoji_id, animated) = reaction_display(&reaction.reaction_type);
            json!({
                "emoji": emoji,
                "emojiId": emoji_id,
                "animated": animated,
                "count": reaction.count,
                "me": reaction.me,
            })
        })
        .collect()
}

fn sticker_to_json(sticker: &StickerItem) -> Value {
    let format = match sticker.format_type {
        serenity::all::StickerFormatType::Png => "png",
        serenity::all::StickerFormatType::Apng => "apng",
        serenity::all::StickerFormatType::Lottie => "lottie",
        serenity::all::StickerFormatType::Gif => "gif",
        _ => "unknown",
    };
    json!({
        "id": sticker.id.to_string(),
        "name": sticker.name,
        "format": format,
        "url": sticker.image_url(),
    })
}

fn stickers_json(stickers: &[StickerItem]) -> Vec<Value> {
    stickers.iter().map(sticker_to_json).collect()
}

fn attachment_to_json(attachment: &Attachment) -> Value {
    json!({
        "id": attachment.id.to_string(),
        "filename": attachment.filename,
        "description": attachment.description,
        "size": attachment.size,
        "contentType": attachment.content_type,
        "url": attachment.url,
        "width": attachment.width,
        "height": attachment.height,
        "durationSecs": attachment.duration_secs,
        "ephemeral": attachment.ephemeral,
    })
}

fn attachments_json(msg: &Message) -> Vec<Value> {
    msg.attachments.iter().map(attachment_to_json).collect()
}

fn poll_emoji(media: &serenity::all::PollMedia) -> Value {
    match &media.emoji {
        Some(serenity::all::PollMediaEmoji::Name(name)) => json!(name),
        Some(serenity::all::PollMediaEmoji::Id(id)) => json!(id.to_string()),
        None => Value::Null,
    }
}

pub fn poll_to_json(poll: &Poll) -> Value {
    let results: std::collections::HashMap<String, u64> = poll
        .results
        .as_ref()
        .map(|r| r.answer_counts.iter().map(|c| (c.id.to_string(), c.count)).collect())
        .unwrap_or_default();
    let answers: Vec<Value> = poll
        .answers
        .iter()
        .map(|answer| {
            let id = answer.answer_id.to_string();
            json!({
                "id": id,
                "text": answer.poll_media.text,
                "emoji": poll_emoji(&answer.poll_media),
                "votes": results.get(&id).copied(),
            })
        })
        .collect();
    json!({
        "question": poll.question.text,
        "questionEmoji": poll_emoji(&poll.question),
        "answers": answers,
        "allowMultiselect": poll.allow_multiselect,
        "expiry": poll.expiry.as_ref().and_then(|t| t.to_rfc3339()),
        "finalized": poll.results.as_ref().map(|r| r.is_finalized),
    })
}

fn message_kind_number(kind: MessageType) -> u8 {
    serde_json::to_value(kind)
        .ok()
        .and_then(|v| v.as_u64())
        .map(|v| v as u8)
        .unwrap_or(0)
}

fn message_kind_label(kind: MessageType) -> &'static str {
    match kind {
        MessageType::Regular => "regular",
        MessageType::InlineReply => "reply",
        MessageType::ChatInputCommand => "slash_command",
        MessageType::ContextMenuCommand => "context_menu_command",
        MessageType::ThreadStarterMessage => "thread_starter",
        MessageType::ThreadCreated => "thread_created",
        MessageType::AutoModAction => "automod",
        MessageType::ChannelFollowAdd => "channel_follow",
        MessageType::RoleSubscriptionPurchase => "role_subscription",
        MessageType::GuildInviteReminder => "invite_reminder",
        MessageType::PinsAdd => "pins_add",
        MessageType::MemberJoin => "member_join",
        MessageType::NitroBoost => "nitro_boost",
        _ => "other",
    }
}

fn snapshot_to_json(snapshot: &MessageSnapshot) -> Value {
    json!({
        "content": snapshot.content,
        "timestamp": snapshot.timestamp.to_rfc3339(),
        "attachments": snapshot.attachments.iter().map(attachment_to_json).collect::<Vec<_>>(),
        "embeds": snapshot.embeds.iter().map(embed_to_json).collect::<Vec<_>>(),
        "stickers": stickers_json(&snapshot.sticker_items),
        "components": snapshot.components.iter().flat_map(component_row_to_json).collect::<Vec<_>>(),
        "flags": snapshot.flags.map(|f| f.bits()),
    })
}

fn reply_preview(msg: &Message) -> Value {
    let Some(reference) = msg.message_reference.as_ref() else {
        return Value::Null;
    };
    let mut preview = Map::new();
    preview.insert(
        "kind".to_string(),
        json!(match reference.kind {
            serenity::all::MessageReferenceKind::Forward => "forward",
            _ => "reply",
        }),
    );
    preview.insert(
        "messageId".to_string(),
        reference
            .message_id
            .map(|id| json!(id.to_string()))
            .unwrap_or(Value::Null),
    );
    preview.insert("channelId".to_string(), json!(reference.channel_id.to_string()));
    preview.insert(
        "guildId".to_string(),
        reference
            .guild_id
            .map(|id| json!(id.to_string()))
            .unwrap_or(Value::Null),
    );
    if let Some(referenced) = msg.referenced_message.as_ref() {
        preview.insert("authorId".to_string(), json!(referenced.author.id.to_string()));
        preview.insert("username".to_string(), json!(referenced.author.name));
        preview.insert("content".to_string(), json!(referenced.content));
        preview.insert(
            "attachments".to_string(),
            json!(
                referenced
                    .attachments
                    .iter()
                    .map(attachment_to_json)
                    .collect::<Vec<_>>()
            ),
        );
        preview.insert(
            "embeds".to_string(),
            json!(referenced.embeds.iter().map(embed_to_json).collect::<Vec<_>>()),
        );
        preview.insert("stickers".to_string(), json!(stickers_json(&referenced.sticker_items)));
    }
    Value::Object(preview)
}

/// Collects all links that live outside the plain body: embed URLs, button
/// links and provider/author/footer URLs. The moderation prompt and the UI both
/// need these because a scam can be posted as an embed with an empty body.
pub fn collect_embed_and_component_links(embeds: &[Value], components: &[Value]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut links = Vec::new();
    let mut push = |url: Option<&str>| {
        if let Some(url) = url
            && (url.starts_with("http://") || url.starts_with("https://"))
            && seen.insert(url.to_string())
        {
            links.push(url.to_string());
        }
    };
    for embed in embeds {
        push(embed.get("url").and_then(Value::as_str));
        push(embed.pointer("/author/url").and_then(Value::as_str));
        push(embed.pointer("/provider/url").and_then(Value::as_str));
        push(embed.pointer("/video/url").and_then(Value::as_str));
        if let Some(desc) = embed.get("description").and_then(Value::as_str) {
            for link in extract_links(desc) {
                push(Some(&link));
            }
        }
        if let Some(fields) = embed.get("fields").and_then(Value::as_array) {
            for field in fields {
                if let Some(value) = field.get("value").and_then(Value::as_str) {
                    for link in extract_links(value) {
                        push(Some(&link));
                    }
                }
            }
        }
    }
    for component in components {
        push(component.get("url").and_then(Value::as_str));
        if let Some(options) = component.get("options").and_then(Value::as_array) {
            for option in options {
                if let Some(value) = option.get("value").and_then(Value::as_str) {
                    for link in extract_links(value) {
                        push(Some(&link));
                    }
                }
            }
        }
    }
    links
}

fn mentions_json(msg: &Message) -> Value {
    let users: Vec<Value> = msg
        .mentions
        .iter()
        .map(|user| {
            json!({
                "id": user.id.to_string(),
                "username": user.name,
                "globalName": user.global_name,
                "bot": user.bot,
            })
        })
        .collect();
    let roles: Vec<String> = msg.mention_roles.iter().map(|id| id.to_string()).collect();
    let channels: Vec<Value> = msg
        .mention_channels
        .iter()
        .map(|channel| {
            json!({
                "id": channel.id.to_string(),
                "name": channel.name,
                "type": serde_json::to_value(channel.kind).unwrap_or(Value::Null),
            })
        })
        .collect();
    json!({
        "everyone": msg.mention_everyone,
        "users": users,
        "roles": roles,
        "channels": channels,
    })
}

/// Builds the full metadata document for a message from a pre-resolved cache
/// snapshot. Pure: no Discord context, so tests can feed a deserialized message.
pub fn message_metadata_value(msg: &Message, info: &MessageContextInfo) -> Value {
    let suppressed_embeds = msg.flags.is_some_and(|f| f.contains(MessageFlags::SUPPRESS_EMBEDS));
    let embeds = extract_embeds_json(msg);
    let components = extract_components_json(msg);
    let mut links = extract_links(&get_display_content(msg));
    for link in collect_embed_and_component_links(&embeds, &components) {
        if !links.contains(&link) {
            links.push(link);
        }
    }
    let forwarded: Vec<Value> = msg.message_snapshots.iter().map(snapshot_to_json).collect();
    let reply = reply_preview(msg);

    json!({
        "channel": {
            "id": msg.channel_id.to_string(),
            "name": info.channel_name,
            "topic": info.channel_topic,
            "nsfw": info.channel_nsfw,
            "private": info.channel_private,
        },
        "member": {
            "displayName": info.member_display_name,
            "roles": info.member_roles,
        },
        "author": {
            "id": msg.author.id.to_string(),
            "username": msg.author.name,
            "globalName": msg.author.global_name,
            "bot": msg.author.bot,
        },
        "attachments": attachments_json(msg),
        "embeds": embeds,
        "links": links,
        "components": components,
        "stickers": stickers_json(&msg.sticker_items),
        "poll": msg.poll.as_deref().map(poll_to_json),
        "reactions": reactions_json(msg),
        "mentions": mentions_json(msg),
        "reply": reply,
        "forwarded": forwarded,
        "flags": {
            "pinned": msg.pinned,
            "tts": msg.tts,
            "kind": message_kind_number(msg.kind),
            "kindLabel": message_kind_label(msg.kind),
            "rawFlags": msg.flags.map(|f| f.bits()),
            "webhookId": msg.webhook_id.map(|id| id.to_string()),
            "application": msg.application.as_ref().map(|a| a.name.clone()),
        },
        "suppressedEmbeds": suppressed_embeds,
    })
}

pub fn build_message_metadata(ctx: &Context, msg: &Message) -> Value {
    let mut info = MessageContextInfo::default();

    if let Some(guild_id) = msg.guild_id
        && let Some(guild) = ctx.cache.guild(guild_id)
    {
        if let Some(ch) = guild.channels.get(&msg.channel_id) {
            info.channel_name = Some(ch.name.clone());
            info.channel_topic = ch.topic.clone();
            info.channel_nsfw = ch.nsfw;
            info.channel_private = is_everyone_hidden_channel(&guild, ch);
        } else if let Some(thread) = guild.threads.iter().find(|t| t.id == msg.channel_id) {
            info.channel_name = Some(thread.name.clone());
            info.channel_private = is_everyone_hidden_channel(&guild, thread);
            // A thread inherits its parent channel's topic and NSFW flag; without
            // the parent lookup, messages in threads under an NSFW channel were
            // treated as safe to analyse.
            if let Some(parent) = thread.parent_id.and_then(|p| guild.channels.get(&p)) {
                info.channel_topic = parent.topic.clone();
                info.channel_nsfw = parent.nsfw;
            }
        }
        if let Some(member) = guild.members.get(&msg.author.id) {
            info.member_display_name = Some(member.display_name().to_string());
            info.member_roles = member.roles.iter().map(|r| r.to_string()).collect();
        }
    }

    if info.member_roles.is_empty()
        && let Some(ref member) = msg.member
    {
        info.member_roles = member.roles.iter().map(|r| r.to_string()).collect();
    }

    if info.member_display_name.is_none() {
        info.member_display_name = msg
            .member
            .as_ref()
            .and_then(|m| m.nick.clone())
            .or_else(|| msg.author.global_name.clone())
            .or_else(|| Some(msg.author.name.clone()));
    }

    message_metadata_value(msg, &info)
}

fn str_at<'a>(value: &'a Value, pointer: &str) -> Option<&'a str> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
}

/// The empty extras document a row with no (or unparsable) metadata yields.
pub fn empty_extras() -> Value {
    json!({
        "links": [],
        "embeds": [],
        "components": [],
        "stickers": [],
        "poll": Value::Null,
        "reply": Value::Null,
        "forwarded": [],
        "mentions": Value::Null,
        "reactions": [],
        "attachments": [],
        "flags": Value::Null,
        "suppressedEmbeds": false,
    })
}

/// Decodes the stored metadata column into the UI-facing extras, or an empty
/// document when the row predates the richer capture.
pub fn extras_from_metadata(raw: Option<&str>) -> Value {
    raw.and_then(|s| serde_json::from_str::<Value>(s).ok())
        .map(|metadata| extras_for_view(&metadata))
        .unwrap_or_else(empty_extras)
}

/// The UI-facing subset of the metadata document.
///
/// Lists omit channel/member cache details the pages never render and keep only
/// the rich message parts the archive and moderation rows show.
pub fn extras_for_view(metadata: &Value) -> Value {
    json!({
        "links": metadata.get("links").cloned().unwrap_or_else(|| json!([])),
        "embeds": metadata.get("embeds").cloned().unwrap_or_else(|| json!([])),
        "components": metadata.get("components").cloned().unwrap_or_else(|| json!([])),
        "stickers": metadata.get("stickers").cloned().unwrap_or_else(|| json!([])),
        "poll": metadata.get("poll").cloned().unwrap_or(Value::Null),
        "reply": metadata.get("reply").cloned().unwrap_or(Value::Null),
        "forwarded": metadata.get("forwarded").cloned().unwrap_or_else(|| json!([])),
        "mentions": metadata.get("mentions").cloned().unwrap_or(Value::Null),
        "reactions": metadata.get("reactions").cloned().unwrap_or_else(|| json!([])),
        "attachments": metadata.get("attachments").cloned().unwrap_or_else(|| json!([])),
        "flags": metadata.get("flags").cloned().unwrap_or(Value::Null),
        "suppressedEmbeds": metadata.get("suppressedEmbeds").and_then(Value::as_bool).unwrap_or(false),
    })
}

fn truncate(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    let mut out: String = value.chars().take(max_chars).collect();
    out.push('…');
    out
}

fn prompt_embed(embed: &Value) -> Value {
    let fields: Vec<Value> = embed
        .get("fields")
        .and_then(Value::as_array)
        .map(|fields| {
            fields
                .iter()
                .map(|field| {
                    json!({
                        "name": truncate(str_at(field, "/name").unwrap_or(""), 200),
                        "value": truncate(str_at(field, "/value").unwrap_or(""), 600),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "kind": str_at(embed, "/kind"),
        "title": str_at(embed, "/title"),
        "description": str_at(embed, "/description").map(|s| truncate(s, 1200)),
        "url": str_at(embed, "/url"),
        "footer": str_at(embed, "/footer/text"),
        "author": str_at(embed, "/author/name"),
        "authorUrl": str_at(embed, "/author/url"),
        "provider": str_at(embed, "/provider/name"),
        "providerUrl": str_at(embed, "/provider/url"),
        "fields": fields,
        "imageUrl": str_at(embed, "/image/url"),
        "thumbnailUrl": str_at(embed, "/thumbnail/url"),
        "videoUrl": str_at(embed, "/video/url"),
    })
}

/// The moderation-facing view of message metadata: every place a violation can
/// hide (embed title/description/fields/footer, button URLs, select options,
/// poll question/answers, forwarded snapshots, replied-to message) in one
/// compact object that is attached to each prompt item.
pub fn details_for_prompt(metadata: &Value) -> Value {
    let empty = Vec::new();
    let embeds: Vec<Value> = metadata
        .get("embeds")
        .and_then(Value::as_array)
        .unwrap_or(&empty)
        .iter()
        .map(prompt_embed)
        .collect();
    let links: Vec<String> = metadata
        .get("links")
        .and_then(Value::as_array)
        .map(|links| {
            links
                .iter()
                .filter_map(Value::as_str)
                .map(|s| truncate(s, 500))
                .collect()
        })
        .unwrap_or_default();
    let components: Vec<Value> = metadata
        .get("components")
        .and_then(Value::as_array)
        .unwrap_or(&empty)
        .iter()
        .filter_map(|component| match component.get("kind").and_then(Value::as_str) {
            Some("text") => Some(json!({
                "kind": "text",
                "text": str_at(component, "/text").map(|s| truncate(s, 1200)),
            })),
            Some("media") => Some(json!({
                "kind": "media",
                "url": str_at(component, "/url"),
                "alt": str_at(component, "/alt"),
            })),
            Some("file") => Some(json!({
                "kind": "file",
                "url": str_at(component, "/url"),
                "filename": str_at(component, "/filename"),
            })),
            Some("button") => Some(json!({
                "kind": "button",
                "label": str_at(component, "/label"),
                "url": str_at(component, "/url"),
            })),
            Some("select") => Some(json!({
                "kind": "select",
                "placeholder": str_at(component, "/placeholder"),
                "options": component
                    .get("options")
                    .and_then(Value::as_array)
                    .map(|options| {
                        options
                            .iter()
                            .map(|o| json!({
                                "label": str_at(o, "/label"),
                                "value": truncate(str_at(o, "/value").unwrap_or(""), 300),
                            }))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default(),
            })),
            _ => None,
        })
        .collect();
    let stickers: Vec<Value> = metadata
        .get("stickers")
        .and_then(Value::as_array)
        .unwrap_or(&empty)
        .iter()
        .map(|sticker| json!({ "name": str_at(sticker, "/name") }))
        .collect();
    let poll = metadata.get("poll").filter(|p| !p.is_null()).map(|poll| {
        json!({
            "question": str_at(poll, "/question"),
            "answers": poll
                .get("answers")
                .and_then(Value::as_array)
                .map(|answers| {
                    answers
                        .iter()
                        .filter_map(|a| str_at(a, "/text").map(ToOwned::to_owned))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default(),
        })
    });
    let forwarded: Vec<Value> = metadata
        .get("forwarded")
        .and_then(Value::as_array)
        .unwrap_or(&empty)
        .iter()
        .map(|snapshot| {
            json!({
                "content": str_at(snapshot, "/content").map(|s| truncate(s, 1200)),
                "embeds": snapshot
                    .get("embeds")
                    .and_then(Value::as_array)
                    .map(|embeds| embeds.iter().map(prompt_embed).collect::<Vec<_>>())
                    .unwrap_or_default(),
                "attachments": snapshot
                    .get("attachments")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|a| str_at(a, "/filename").map(ToOwned::to_owned))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default(),
            })
        })
        .collect();
    let reply = metadata.get("reply").filter(|r| !r.is_null()).and_then(|reply| {
        let content = str_at(reply, "/content");
        let username = str_at(reply, "/username");
        let embeds: Vec<Value> = reply
            .get("embeds")
            .and_then(Value::as_array)
            .map(|es| es.iter().map(prompt_embed).collect())
            .unwrap_or_default();
        if content.is_none() && username.is_none() && embeds.is_empty() {
            return None;
        }
        let mut reply_obj = Map::new();
        reply_obj.insert("username".to_string(), json!(username));
        reply_obj.insert("content".to_string(), json!(content.map(|s| truncate(s, 800))));
        if !embeds.is_empty() {
            reply_obj.insert("embeds".to_string(), json!(embeds));
        }
        Some(Value::Object(reply_obj))
    });
    let attachments: Vec<Value> = metadata
        .get("attachments")
        .and_then(Value::as_array)
        .unwrap_or(&empty)
        .iter()
        .map(|a| {
            json!({
                "filename": str_at(a, "/filename"),
                "contentType": str_at(a, "/contentType"),
                "description": str_at(a, "/description"),
            })
        })
        .collect();
    let mentions: Vec<String> = metadata
        .pointer("/mentions/users")
        .and_then(Value::as_array)
        .map(|users| {
            users
                .iter()
                .filter_map(|u| str_at(u, "/username").map(|n| format!("@{n}")))
                .collect()
        })
        .unwrap_or_default();

    json!({
        "links": links,
        "embeds": embeds,
        "components": components,
        "stickers": stickers,
        "poll": poll,
        "forwarded": forwarded,
        "reply": reply,
        "attachments": attachments,
        "mentions": mentions,
        "suppressedEmbeds": metadata.get("suppressedEmbeds").and_then(Value::as_bool).unwrap_or(false),
    })
}
