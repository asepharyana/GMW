use serde_json::{Value, json};
use serenity::all::{
    ChannelType, Guild, GuildChannel, Message, MessageFlags, PermissionOverwrite, PermissionOverwriteType, Permissions,
    RoleId,
};
use serenity::client::Context;

#[derive(Debug, Clone)]
pub struct MessageLocation {
    pub channel_id: String,
    pub thread_id: Option<String>,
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

pub fn embed_evidence_signature(embeds: &[Value]) -> String {
    embeds
        .iter()
        .map(|e| {
            let title = e.get("title").and_then(Value::as_str).unwrap_or("");
            let desc = e.get("description").and_then(Value::as_str).unwrap_or("");
            let url = e.get("url").and_then(Value::as_str).unwrap_or("");
            format!("{title}|{desc}|{url}")
        })
        .collect::<Vec<_>>()
        .join(";")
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

pub fn extract_embeds_json(msg: &Message) -> Vec<Value> {
    msg.embeds
        .iter()
        .map(|e| {
            json!({
                "title": e.title,
                "description": e.description,
                "url": e.url,
                "author": e.author.as_ref().map(|a| json!({ "name": a.name, "url": a.url })),
                "image": e.image.as_ref().map(|i| json!({ "url": i.url })),
                "thumbnail": e.thumbnail.as_ref().map(|t| json!({ "url": t.url })),
            })
        })
        .collect()
}

pub fn build_message_metadata(ctx: &Context, msg: &Message) -> Value {
    let mut channel_name: Option<String> = None;
    let mut channel_topic: Option<String> = None;
    let mut channel_nsfw = false;
    let mut channel_private = false;
    let mut member_display_name: Option<String> = None;
    let mut member_roles: Vec<String> = Vec::new();

    if let Some(guild_id) = msg.guild_id
        && let Some(guild) = ctx.cache.guild(guild_id)
    {
        if let Some(ch) = guild.channels.get(&msg.channel_id) {
            channel_name = Some(ch.name.clone());
            channel_topic = ch.topic.clone();
            channel_nsfw = ch.nsfw;
            channel_private = is_everyone_hidden_channel(&guild, ch);
        } else if let Some(thread) = guild.threads.iter().find(|t| t.id == msg.channel_id) {
            channel_private = is_everyone_hidden_channel(&guild, thread);
        }
        if let Some(member) = guild.members.get(&msg.author.id) {
            member_display_name = Some(member.display_name().to_string());
            member_roles = member.roles.iter().map(|r| r.to_string()).collect();
        }
    }

    if member_roles.is_empty()
        && let Some(ref member) = msg.member
    {
        member_roles = member.roles.iter().map(|r| r.to_string()).collect();
    }

    if member_display_name.is_none() {
        member_display_name = msg
            .member
            .as_ref()
            .and_then(|m| m.nick.clone())
            .or_else(|| msg.author.global_name.clone())
            .or_else(|| Some(msg.author.name.clone()));
    }

    let suppressed_embeds = msg.flags.is_some_and(|f| f.contains(MessageFlags::SUPPRESS_EMBEDS));

    let attachments: Vec<Value> = msg
        .attachments
        .iter()
        .map(|a| {
            json!({
                "id": a.id.to_string(),
                "filename": a.filename,
                "size": a.size,
                "contentType": a.content_type,
                "url": a.url,
            })
        })
        .collect();

    let stickers: Vec<Value> = msg
        .sticker_items
        .iter()
        .map(|s| {
            json!({
                "id": s.id.to_string(),
                "name": s.name,
            })
        })
        .collect();

    let embeds = extract_embeds_json(msg);

    json!({
        "channel": {
            "id": msg.channel_id.to_string(),
            "name": channel_name,
            "topic": channel_topic,
            "nsfw": channel_nsfw,
            "private": channel_private,
        },
        "member": {
            "displayName": member_display_name,
            "roles": member_roles,
        },
        "author": {
            "id": msg.author.id.to_string(),
            "username": msg.author.name,
            "globalName": msg.author.global_name,
            "bot": msg.author.bot,
        },
        "attachments": attachments,
        "embeds": embeds,
        "stickers": stickers,
        "poll": msg.poll.as_ref().map(|p| json!({ "question": p.question.text })),
        "suppressedEmbeds": suppressed_embeds,
    })
}
