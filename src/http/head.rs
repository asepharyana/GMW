//! Server-rendered `<head>` metadata for GMW (Guild Moderation Watcher).
//!
//! Configured once as application defaults in [`crate::app::configure`] via
//! `.with_head(...)`, then refined per page handler with [`laravel::head::merge`]
//! so crawlers, Discord/Slack unfurlers, and browsers always receive complete
//! SEO, Open Graph, Twitter Card, icon, manifest, and JSON-LD markup on the
//! very first HTML response.

use laravel::head::{Head, Icon, ImageType, OgImage, OgType, Robots, TwitterCard, TwitterImage, schema};

use crate::support::i18n::Locale;

const DEFAULT_SITE_URL: &str = "https://gmw.asepharyana.my.id";
const SITE_NAME: &str = "GMW — Guild Moderation Watcher";
const OG_ALT: &str = "GMW — Guild Moderation Watcher pixel-art night-watch moderation console";

/// Trim whitespace and trailing slashes from `APP_URL`, falling back to the
/// production origin when unset so JSON-LD never receives an empty string
/// (which `laravel::head::schema` rejects in debug builds).
fn normalized_site_url(app_url: &str) -> String {
    let trimmed = app_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        DEFAULT_SITE_URL.to_string()
    } else {
        trimmed.to_string()
    }
}

fn og_locale(locale: Locale) -> (&'static str, &'static str) {
    match locale {
        Locale::Id => ("id_ID", "en_US"),
        Locale::En => ("en_US", "id_ID"),
    }
}

/// Site-wide `<head>` defaults attached via `ApplicationBuilder::with_head`.
pub fn default_head(app_url: &str) -> Head {
    let site_url = normalized_site_url(app_url);
    let og_image_url = format!("{site_url}/og-image.png");

    Head::new()
        .title_template("%s · GMW")
        .title(SITE_NAME)
        .description(
            "Watcher moderasi Discord realtime: menangkap pesan dengan konteks, menilai kebijakan dengan AI, menegakkan aturan otomatis, dan menampilkan log audit transparan.",
        )
        .application_name("GMW")
        .color_scheme("dark light")
        .theme_color("#05080d")
        .web_app_capable()
        .robots([Robots::Index, Robots::Follow])
        .canonical()
        .manifest("/site.webmanifest")
        .icon(Icon::new("/favicon.svg").mime(ImageType::Svg).sizes("any"))
        .icon(Icon::new("/favicon-32x32.png").mime(ImageType::Png).sizes("32x32"))
        .icon(Icon::new("/favicon-16x16.png").mime(ImageType::Png).sizes("16x16"))
        .icon(Icon::new("/favicon.ico").mime(ImageType::Ico))
        .apple_touch_icon(Icon::new("/apple-touch-icon.png").sizes("180x180"))
        .og_type(OgType::Website)
        .og_site_name(SITE_NAME)
        .og_locale("id_ID")
        .meta("og:locale:alternate", "en_US")
        .og_image(
            OgImage::new("/og-image.png")
                .mime(ImageType::Png)
                .size(1200, 630)
                .alt(OG_ALT),
        )
        .twitter_card(TwitterCard::SummaryLargeImage)
        .twitter_image(TwitterImage::new("/og-image.png").alt(OG_ALT))
        .meta("author", "Asep Haryana")
        .meta(
            "keywords",
            "GMW, Guild Moderation Watcher, Discord moderation, AI moderation, audit log, realtime dashboard",
        )
        .schema(
            schema::WebSite::new()
                .name(SITE_NAME)
                .url(&site_url)
                .set(
                    "description",
                    "Watcher moderasi Discord realtime dengan analisis kebijakan AI dan log audit transparan.",
                )
                .set("inLanguage", ["id", "en"]),
        )
        .schema(
            schema::Thing::new("WebApplication")
                .set("name", SITE_NAME)
                .set("applicationCategory", "SecurityApplication")
                .set("operatingSystem", "Web")
                .set("url", &site_url)
                .set("image", og_image_url)
                .set(
                    "description",
                    "Dashboard publik dan watcher moderasi Discord realtime berbasis AI.",
                ),
        )
}

/// `<head>` overrides applied on error responses (404, 500, etc.).
pub fn error_head() -> Head {
    Head::new()
        .hidden_from_robots()
        .description("Halaman yang Anda cari tidak tersedia atau layanan sedang memulihkan diri.")
}

pub fn dashboard_head(locale: Locale) -> Head {
    let (title, description) = match locale {
        Locale::Id => (
            "Ringkasan",
            "Pantau aktivitas komunitas Discord, tren pesan 14 hari, distribusi putusan AI, dan kanal paling aktif secara realtime.",
        ),
        Locale::En => (
            "Overview",
            "Monitor Discord community activity, 14-day message trends, AI verdict distribution, and top active channels in realtime.",
        ),
    };
    let (primary, alternate) = og_locale(locale);

    Head::new()
        .title(title)
        .description(description)
        .og_locale(primary)
        .meta("og:locale:alternate", alternate)
        .canonical()
        .schema(
            schema::WebPage::new()
                .name(format!("{title} · GMW"))
                .description(description),
        )
}

pub fn messages_head(locale: Locale) -> Head {
    let (title, description) = match locale {
        Locale::Id => (
            "Arsip Pesan",
            "Telusuri arsip percakapan Discord lengkap dengan status analisis AI, lampiran, dan alasan moderasi per pesan.",
        ),
        Locale::En => (
            "Message Archive",
            "Browse the Discord conversation archive with AI analysis status, attachments, and per-message moderation reasoning.",
        ),
    };
    let (primary, alternate) = og_locale(locale);

    Head::new()
        .title(title)
        .description(description)
        .og_locale(primary)
        .meta("og:locale:alternate", alternate)
        .canonical()
        .schema(
            schema::WebPage::new()
                .name(format!("{title} · GMW"))
                .description(description),
        )
}

pub fn moderation_head(locale: Locale) -> Head {
    let (title, description) = match locale {
        Locale::Id => (
            "Moderasi",
            "Audit putusan AI, status antrean analisis, cakupan pemindaian, dan catatan penegakan otomatis di server Discord.",
        ),
        Locale::En => (
            "Moderation",
            "Audit AI verdicts, analysis queue health, scan coverage, and automated enforcement logs for the Discord server.",
        ),
    };
    let (primary, alternate) = og_locale(locale);

    Head::new()
        .title(title)
        .description(description)
        .og_locale(primary)
        .meta("og:locale:alternate", alternate)
        .canonical()
        .schema(
            schema::WebPage::new()
                .name(format!("{title} · GMW"))
                .description(description),
        )
}
