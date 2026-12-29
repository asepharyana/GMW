use std::io::Cursor;
use std::time::Duration;

use ab_glyph::{Font, FontRef, PxScale, ScaleFont};
use image::imageops::{FilterType, blur, overlay};
use image::{ImageFormat, Rgba, RgbaImage};
use serenity::all::{ChannelId, Context, CreateAttachment, CreateMessage, GuildId, Member, User};
use serenity::model::guild::audit_log::{Action as AuditAction, MemberAction};

use crate::config::gmw::GmwConfig;

const FONT_BYTES: &[u8] = include_bytes!("../../resources/fonts/LiberationSans-Bold.ttf");
const CARD_WIDTH: u32 = 1024;
const CARD_HEIGHT: u32 = 500;
const AVATAR_SIZE: u32 = 240;
const AVATAR_CENTER_X: f32 = 512.0;
const AVATAR_CENTER_Y: f32 = 165.0;
const AUDIT_LOG_DELAY_MS: u64 = 1_000;
const AUDIT_LOG_WINDOW_SECS: i64 = 15;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemberRemovalKind {
    Left,
    Kicked,
    Banned,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemberRemovalDetails {
    pub kind: MemberRemovalKind,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditRemovalAction {
    Kick,
    Ban,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemovalAuditRecord {
    pub target_user_id: Option<u64>,
    pub action: AuditRemovalAction,
    pub created_at_unix: i64,
    pub reason: Option<String>,
}

pub fn classify_member_removal(
    records: &[RemovalAuditRecord],
    target_user_id: u64,
    event_ts: i64,
) -> MemberRemovalDetails {
    for record in records {
        if record.target_user_id != Some(target_user_id) {
            continue;
        }
        if (event_ts - record.created_at_unix).abs() > AUDIT_LOG_WINDOW_SECS {
            continue;
        }
        match record.action {
            AuditRemovalAction::Ban => {
                return MemberRemovalDetails {
                    kind: MemberRemovalKind::Banned,
                    reason: record.reason.clone(),
                };
            }
            AuditRemovalAction::Kick => {
                return MemberRemovalDetails {
                    kind: MemberRemovalKind::Kicked,
                    reason: record.reason.clone(),
                };
            }
            AuditRemovalAction::Other => {}
        }
    }

    MemberRemovalDetails {
        kind: MemberRemovalKind::Left,
        reason: None,
    }
}

pub fn format_welcome_message(cfg: &GmwConfig, user_id: &str, username: &str, display_name: &str) -> String {
    cfg.welcome_message_template
        .replace("\\n", "\n")
        .replace("{mention}", &format!("<@{user_id}>"))
        .replace("{username}", username)
        .replace("{display_name}", display_name)
        .replace("{rules_channel}", &cfg.welcome_rules_channel_id)
        .replace("{secondary_channel}", &cfg.welcome_secondary_channel_id)
}

pub fn format_goodbye_message(
    cfg: &GmwConfig,
    kind: MemberRemovalKind,
    user_id: &str,
    username: &str,
    display_name: &str,
    reason: Option<&str>,
) -> String {
    let template = match kind {
        MemberRemovalKind::Left => &cfg.goodbye_leave_message_template,
        MemberRemovalKind::Kicked => &cfg.goodbye_kick_message_template,
        MemberRemovalKind::Banned => &cfg.goodbye_ban_message_template,
    };

    template
        .replace("\\n", "\n")
        .replace("{mention}", &format!("<@{user_id}>"))
        .replace("{username}", username)
        .replace("{display_name}", display_name)
        .replace("{reason}", reason.unwrap_or(""))
}

pub fn render_welcome_card(username: &str, avatar_bytes: Option<&[u8]>) -> Result<Vec<u8>, String> {
    render_member_card("WELCOME", username, avatar_bytes, false)
}

pub fn render_bye_card(username: &str, avatar_bytes: Option<&[u8]>) -> Result<Vec<u8>, String> {
    render_member_card("BYE", username, avatar_bytes, true)
}

fn render_member_card(
    title: &str,
    username: &str,
    avatar_bytes: Option<&[u8]>,
    grayscale_avatar: bool,
) -> Result<Vec<u8>, String> {
    let font = FontRef::try_from_slice(FONT_BYTES).map_err(|e| format!("font load failed: {e}"))?;
    let mut canvas = RgbaImage::new(CARD_WIDTH, CARD_HEIGHT);

    // 1. Prepare 240x240 circular avatar (or clean fallback circle)
    let mut avatar_layer = RgbaImage::new(AVATAR_SIZE, AVATAR_SIZE);
    let decoded_avatar = avatar_bytes.and_then(|b| image::load_from_memory(b).ok()).map(|img| {
        let (w, h) = (img.width(), img.height());
        let side = w.min(h);
        let cropped = img.crop_imm((w - side) / 2, (h - side) / 2, side, side);
        cropped
            .resize_exact(AVATAR_SIZE, AVATAR_SIZE, FilterType::Lanczos3)
            .to_rgba8()
    });

    let radius = AVATAR_SIZE as f32 / 2.0;
    let center = radius - 0.5;
    for y in 0..AVATAR_SIZE {
        for x in 0..AVATAR_SIZE {
            let dx = x as f32 - center;
            let dy = y as f32 - center;
            let dist = (dx * dx + dy * dy).sqrt();
            let alpha = ((radius - dist + 0.5).clamp(0.0, 1.0) * 255.0) as u8;
            if alpha == 0 {
                continue;
            }
            let px = match &decoded_avatar {
                Some(av) => {
                    let p = av.get_pixel(x, y);
                    let out_a = ((p[3] as u16 * alpha as u16) / 255) as u8;
                    if grayscale_avatar {
                        let luma = (0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32).round() as u8;
                        Rgba([luma, luma, luma, out_a])
                    } else {
                        Rgba([p[0], p[1], p[2], out_a])
                    }
                }
                None => {
                    if grayscale_avatar {
                        Rgba([45, 45, 45, alpha])
                    } else {
                        Rgba([43, 45, 49, alpha])
                    }
                }
            };
            avatar_layer.put_pixel(x, y, px);
        }
    }

    // Soft drop shadow behind avatar circle
    let mut avatar_shadow = RgbaImage::new(CARD_WIDTH, CARD_HEIGHT);
    let av_x = (AVATAR_CENTER_X - radius) as i64;
    let av_y = (AVATAR_CENTER_Y - radius) as i64;
    for y in 0..AVATAR_SIZE {
        for x in 0..AVATAR_SIZE {
            let a = avatar_layer.get_pixel(x, y)[3];
            if a > 0 {
                let sx = av_x + x as i64;
                let sy = av_y + y as i64 + 4;
                if sx >= 0 && sy >= 0 && (sx as u32) < CARD_WIDTH && (sy as u32) < CARD_HEIGHT {
                    avatar_shadow.put_pixel(sx as u32, sy as u32, Rgba([0, 0, 0, (a as f32 * 0.45) as u8]));
                }
            }
        }
    }
    let avatar_shadow = blur(&avatar_shadow, 10.0);
    overlay(&mut canvas, &avatar_shadow, 0, 0);
    overlay(&mut canvas, &avatar_layer, av_x, av_y);

    // 2. Render crisp white title + uppercase username with blurred dark drop shadow
    let mut text_mask = RgbaImage::new(CARD_WIDTH, CARD_HEIGHT);
    draw_centered_text(&mut text_mask, &font, title, 88.0, 318.0);

    let clean_name = truncate_upper(username.trim(), 24);
    if !clean_name.is_empty() {
        let mut name_scale = 46.0_f32;
        while name_scale > 26.0 && measure_text_width(&font, &clean_name, name_scale) > 920.0 {
            name_scale -= 2.0;
        }
        draw_centered_text(&mut text_mask, &font, &clean_name, name_scale, 400.0);
    }

    let mut text_shadow = RgbaImage::new(CARD_WIDTH, CARD_HEIGHT);
    for (x, y, px) in text_mask.enumerate_pixels() {
        if px[3] > 0 {
            text_shadow.put_pixel(x, y, Rgba([0, 0, 0, ((px[3] as f32) * 0.78) as u8]));
        }
    }
    let text_shadow = blur(&text_shadow, 7.0);
    overlay(&mut canvas, &text_shadow, 0, 2);
    overlay(&mut canvas, &text_mask, 0, 0);

    let mut out = Vec::new();
    canvas
        .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .map_err(|e| format!("png encode failed: {e}"))?;
    Ok(out)
}

fn truncate_upper(s: &str, max_chars: usize) -> String {
    let upper = s.to_uppercase();
    let count = upper.chars().count();
    if count <= max_chars {
        upper
    } else {
        let prefix: String = upper.chars().take(max_chars.saturating_sub(3)).collect();
        format!("{prefix}...")
    }
}

fn measure_text_width(font: &FontRef<'_>, text: &str, scale_px: f32) -> f32 {
    let scaled = font.as_scaled(PxScale::from(scale_px));
    let mut width = 0.0_f32;
    let mut prev: Option<ab_glyph::GlyphId> = None;
    for ch in text.chars() {
        let gid = scaled.glyph_id(ch);
        if let Some(p) = prev {
            width += scaled.kern(p, gid);
        }
        width += scaled.h_advance(gid);
        prev = Some(gid);
    }
    width
}

fn draw_centered_text(canvas: &mut RgbaImage, font: &FontRef<'_>, text: &str, scale_px: f32, baseline_y: f32) {
    let scaled = font.as_scaled(PxScale::from(scale_px));
    let total_width = measure_text_width(font, text, scale_px);
    let mut caret_x = (CARD_WIDTH as f32 - total_width) / 2.0;
    let mut prev: Option<ab_glyph::GlyphId> = None;

    for ch in text.chars() {
        let gid = scaled.glyph_id(ch);
        if let Some(p) = prev {
            caret_x += scaled.kern(p, gid);
        }
        let glyph = gid.with_scale_and_position(PxScale::from(scale_px), ab_glyph::point(caret_x, baseline_y));
        if let Some(outlined) = font.outline_glyph(glyph) {
            let bounds = outlined.px_bounds();
            outlined.draw(|gx, gy, cov| {
                let px = bounds.min.x as i32 + gx as i32;
                let py = bounds.min.y as i32 + gy as i32;
                if px >= 0 && py >= 0 && (px as u32) < canvas.width() && (py as u32) < canvas.height() {
                    let alpha = (cov.clamp(0.0, 1.0) * 255.0) as u8;
                    if alpha > 0 {
                        let existing = canvas.get_pixel(px as u32, py as u32);
                        let merged_a = existing[3].max(alpha);
                        canvas.put_pixel(px as u32, py as u32, Rgba([255, 255, 255, merged_a]));
                    }
                }
            });
        }
        caret_x += scaled.h_advance(gid);
        prev = Some(gid);
    }
}

async fn fetch_avatar_bytes(avatar_url: &str) -> Option<Vec<u8>> {
    match reqwest::Client::builder().timeout(Duration::from_secs(5)).build() {
        Ok(client) => match client.get(avatar_url).send().await {
            Ok(resp) if resp.status().is_success() => resp.bytes().await.ok().map(|b| b.to_vec()),
            _ => None,
        },
        Err(_) => None,
    }
}

async fn detect_member_removal(
    ctx: &Context,
    guild_id: GuildId,
    target_user_id: u64,
    event_ts: i64,
) -> MemberRemovalDetails {
    tokio::time::sleep(Duration::from_millis(AUDIT_LOG_DELAY_MS)).await;
    match guild_id.audit_logs(&ctx.http, None, None, None, Some(10)).await {
        Ok(logs) => {
            let records: Vec<RemovalAuditRecord> = logs
                .entries
                .into_iter()
                .map(|entry| {
                    let action = match entry.action {
                        AuditAction::Member(MemberAction::BanAdd) => AuditRemovalAction::Ban,
                        AuditAction::Member(MemberAction::Kick) => AuditRemovalAction::Kick,
                        _ => AuditRemovalAction::Other,
                    };
                    RemovalAuditRecord {
                        target_user_id: entry.target_id.map(|id| id.get()),
                        action,
                        created_at_unix: entry.id.created_at().unix_timestamp(),
                        reason: entry.reason,
                    }
                })
                .collect();
            classify_member_removal(&records, target_user_id, event_ts)
        }
        Err(err) => {
            tracing::warn!(%guild_id, target_user_id, %err, "Failed to fetch audit log for member removal; falling back to leave");
            MemberRemovalDetails {
                kind: MemberRemovalKind::Left,
                reason: None,
            }
        }
    }
}

pub async fn handle_member_join(ctx: &Context, cfg: &GmwConfig, member: &Member) {
    if member.user.bot {
        return;
    }
    let Some(ref ch_str) = cfg.welcome_channel_id else {
        return;
    };
    let guild_str = member.guild_id.to_string();
    if !cfg.effective_monitor_guild_ids.is_empty() && !cfg.effective_monitor_guild_ids.iter().any(|g| g == &guild_str) {
        return;
    }
    let Ok(ch_u64) = ch_str.parse::<u64>() else {
        tracing::warn!(channel_id = %ch_str, "Invalid WELCOME_CHANNEL_ID");
        return;
    };

    let user_id = member.user.id.to_string();
    let username = member.user.name.clone();
    let display_name = member.display_name().to_string();
    let content = format_welcome_message(cfg, &user_id, &username, &display_name);

    let avatar_url = member
        .user
        .static_avatar_url()
        .unwrap_or_else(|| member.user.default_avatar_url());

    let avatar_bytes = fetch_avatar_bytes(&avatar_url).await;

    let uname_for_card = username.clone();
    let png_res =
        tokio::task::spawn_blocking(move || render_welcome_card(&uname_for_card, avatar_bytes.as_deref())).await;

    let mut msg = CreateMessage::new().content(content);
    if let Ok(Ok(png_bytes)) = png_res {
        msg = msg.add_file(CreateAttachment::bytes(png_bytes, "welcome.png"));
    }

    match ChannelId::new(ch_u64).send_message(&ctx.http, msg).await {
        Ok(_) => tracing::info!(%user_id, %username, channel_id = %ch_str, "Sent welcome message"),
        Err(err) => tracing::warn!(%user_id, channel_id = %ch_str, %err, "Failed to send welcome message"),
    }
}

pub async fn handle_member_leave(
    ctx: &Context,
    cfg: &GmwConfig,
    guild_id: GuildId,
    user: &User,
    member_data: Option<&Member>,
) {
    if user.bot {
        return;
    }
    let Some(ch_str) = cfg.goodbye_channel_id.as_deref().or(cfg.welcome_channel_id.as_deref()) else {
        return;
    };
    let guild_str = guild_id.to_string();
    if !cfg.effective_monitor_guild_ids.is_empty() && !cfg.effective_monitor_guild_ids.iter().any(|g| g == &guild_str) {
        return;
    }
    let Ok(ch_u64) = ch_str.parse::<u64>() else {
        tracing::warn!(channel_id = %ch_str, "Invalid goodbye/welcome channel ID");
        return;
    };

    let event_ts = chrono::Utc::now().timestamp();
    let user_id = user.id.to_string();
    let username = user.name.clone();
    let display_name = member_data
        .map(|m| m.display_name().to_string())
        .or_else(|| user.global_name.clone())
        .unwrap_or_else(|| user.name.clone());
    let avatar_url = user.static_avatar_url().unwrap_or_else(|| user.default_avatar_url());

    let (removal, avatar_bytes) = tokio::join!(
        detect_member_removal(ctx, guild_id, user.id.get(), event_ts),
        fetch_avatar_bytes(&avatar_url)
    );

    let content = format_goodbye_message(
        cfg,
        removal.kind,
        &user_id,
        &username,
        &display_name,
        removal.reason.as_deref(),
    );

    let uname_for_card = username.clone();
    let png_res = tokio::task::spawn_blocking(move || render_bye_card(&uname_for_card, avatar_bytes.as_deref())).await;

    let mut msg = CreateMessage::new().content(content);
    if let Ok(Ok(png_bytes)) = png_res {
        msg = msg.add_file(CreateAttachment::bytes(png_bytes, "bye.png"));
    }

    match ChannelId::new(ch_u64).send_message(&ctx.http, msg).await {
        Ok(_) => {
            tracing::info!(%user_id, %username, channel_id = %ch_str, kind = ?removal.kind, "Sent goodbye message")
        }
        Err(err) => {
            tracing::warn!(%user_id, channel_id = %ch_str, kind = ?removal.kind, %err, "Failed to send goodbye message")
        }
    }
}
