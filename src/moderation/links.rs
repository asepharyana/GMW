use std::collections::HashSet;
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use futures_util::StreamExt;
use moka::future::Cache;
use regex::Regex;
use reqwest::Url;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Semaphore;

pub const MAX_LINKS_PER_MESSAGE: usize = 5;
const MAX_REDIRECTS: usize = 5;
const MAX_HTML_BYTES: usize = 256 * 1024;
const MAX_TEXT_BYTES: usize = 64 * 1024;
const MAX_TEXT_EXCERPT_CHARS: usize = 1000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkBlockReason {
    InvalidUrl,
    UnsupportedScheme,
    EmbeddedCredentials,
    LocalOrPrivateHost,
}

impl std::fmt::Display for LinkBlockReason {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidUrl => write!(f, "URL tidak valid"),
            Self::UnsupportedScheme => write!(f, "skema URL bukan http/https"),
            Self::EmbeddedCredentials => write!(f, "URL mengandung kredensial"),
            Self::LocalOrPrivateHost => write!(f, "tautan lokal/private tidak diambil"),
        }
    }
}

pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_ipv4(v4),
        IpAddr::V6(v6) => is_public_ipv6(v6),
    }
}

fn is_public_ipv4(v4: Ipv4Addr) -> bool {
    if v4.is_private()
        || v4.is_loopback()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_documentation()
        || v4.is_unspecified()
        || v4.is_multicast()
    {
        return false;
    }
    let o = v4.octets();
    // 0.0.0.0/8 ("this network")
    if o[0] == 0 {
        return false;
    }
    // 100.64.0.0/10 (CGNAT)
    if o[0] == 100 && (o[1] & 0b1100_0000) == 64 {
        return false;
    }
    // 198.18.0.0/15 (benchmarking)
    if o[0] == 198 && (o[1] == 18 || o[1] == 19) {
        return false;
    }
    // 240.0.0.0/4 (reserved / future use)
    if o[0] >= 240 {
        return false;
    }
    true
}

fn is_public_ipv6(v6: Ipv6Addr) -> bool {
    if let Some(v4) = v6.to_ipv4_mapped() {
        return is_public_ipv4(v4);
    }
    if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
        return false;
    }
    let s = v6.segments();
    // Unique local addresses: fc00::/7
    if (s[0] & 0xfe00) == 0xfc00 {
        return false;
    }
    // Link-local unicast: fe80::/10
    if (s[0] & 0xffc0) == 0xfe80 {
        return false;
    }
    // Documentation: 2001:db8::/32
    if s[0] == 0x2001 && s[1] == 0x0db8 {
        return false;
    }
    true
}

pub fn validate_target_url(raw: &str) -> Result<Url, LinkBlockReason> {
    let parsed = Url::parse(raw.trim()).map_err(|_| LinkBlockReason::InvalidUrl)?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err(LinkBlockReason::UnsupportedScheme),
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(LinkBlockReason::EmbeddedCredentials);
    }
    let Some(host_str) = parsed.host_str() else {
        return Err(LinkBlockReason::InvalidUrl);
    };
    let trimmed_host = host_str.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = trimmed_host.parse::<IpAddr>() {
        if !is_public_ip(ip) {
            return Err(LinkBlockReason::LocalOrPrivateHost);
        }
    } else {
        let lower = host_str.trim_end_matches('.').to_ascii_lowercase();
        if lower == "localhost"
            || lower.ends_with(".localhost")
            || lower.ends_with(".local")
            || lower.ends_with(".internal")
            || lower == "metadata.google.internal"
        {
            return Err(LinkBlockReason::LocalOrPrivateHost);
        }
    }
    Ok(parsed)
}

#[derive(Debug, Default)]
struct SafeDnsResolver;

impl Resolve for SafeDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0)).await?.collect();
            if addrs.is_empty() {
                return Err(io::Error::new(io::ErrorKind::NotFound, "no addresses resolved").into());
            }
            for addr in &addrs {
                if !is_public_ip(addr.ip()) {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        format!("blocked non-public IP {}", addr.ip()),
                    )
                    .into());
                }
            }
            let iter: Addrs = Box::new(addrs.into_iter());
            Ok(iter)
        })
    }
}

#[derive(Clone)]
pub struct SafeHttpClient {
    client: reqwest::Client,
    enforce_ssrf: bool,
}

impl Default for SafeHttpClient {
    fn default() -> Self {
        Self::new()
    }
}

impl SafeHttpClient {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .dns_resolver(Arc::new(SafeDnsResolver))
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .user_agent("Mozilla/5.0 (compatible; GMW-ModerationBot/2.0)")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            enforce_ssrf: true,
        }
    }

    #[cfg(test)]
    pub fn new_unrestricted_for_test() -> Self {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .user_agent("GMW-TestBot/2.0")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            enforce_ssrf: false,
        }
    }

    pub async fn get_following_redirects(
        &self,
        raw_url: &str,
        timeout: Duration,
        max_redirects: usize,
    ) -> Result<(Url, reqwest::Response), FetchUrlError> {
        let mut current = if self.enforce_ssrf {
            validate_target_url(raw_url).map_err(FetchUrlError::Blocked)?
        } else {
            Url::parse(raw_url.trim()).map_err(|_| FetchUrlError::Blocked(LinkBlockReason::InvalidUrl))?
        };

        for _ in 0..=max_redirects {
            let resp = self
                .client
                .get(current.clone())
                .timeout(timeout)
                .send()
                .await
                .map_err(|e| FetchUrlError::Transport(e.to_string()))?;

            if resp.status().is_redirection()
                && let Some(loc) = resp
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
            {
                let next = current
                    .join(loc.trim())
                    .map_err(|_| FetchUrlError::Blocked(LinkBlockReason::InvalidUrl))?;
                if self.enforce_ssrf {
                    validate_target_url(next.as_str()).map_err(FetchUrlError::Blocked)?;
                }
                current = next;
                continue;
            }
            return Ok((current, resp));
        }

        Err(FetchUrlError::TooManyRedirects)
    }
}

#[derive(Debug)]
pub enum FetchUrlError {
    Blocked(LinkBlockReason),
    Transport(String),
    TooManyRedirects,
}

pub async fn read_body_capped(resp: reqwest::Response, max_bytes: usize) -> Result<Vec<u8>, String> {
    if let Some(len) = resp.content_length()
        && len as usize > max_bytes
    {
        return Err(format!("response too large ({len} bytes > {max_bytes})"));
    }
    let mut stream = resp.bytes_stream();
    let mut buf = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(format!("response exceeded {max_bytes} bytes"));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DiscoveredMedia {
    pub url: String,
    pub fallback_image_url: Option<String>,
    pub is_gif: bool,
    pub is_video: bool,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinkInspection {
    pub url: String,
    pub final_url: Option<String>,
    pub status: Option<u16>,
    pub fetch_status: String,
    pub content_type: Option<String>,
    pub title: Option<String>,
    pub site_name: Option<String>,
    pub description: Option<String>,
    pub text_excerpt: Option<String>,
    pub has_password_form: bool,
    pub note: Option<String>,
    pub discovered_media: Vec<DiscoveredMedia>,
}

impl LinkInspection {
    pub fn to_prompt_json(&self) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("url".into(), json!(self.url));
        if let Some(ref final_url) = self.final_url {
            obj.insert("final_url".into(), json!(final_url));
        }
        if let Some(status) = self.status {
            obj.insert("status".into(), json!(status));
        }
        obj.insert("fetch_status".into(), json!(self.fetch_status));
        if let Some(ref ct) = self.content_type {
            obj.insert("content_type".into(), json!(ct));
        }
        if let Some(ref title) = self.title {
            obj.insert("title".into(), json!(title));
        }
        if let Some(ref site_name) = self.site_name {
            obj.insert("site_name".into(), json!(site_name));
        }
        if let Some(ref desc) = self.description {
            obj.insert("description".into(), json!(desc));
        }
        if let Some(ref excerpt) = self.text_excerpt {
            obj.insert("text_excerpt".into(), json!(excerpt));
        }
        if self.has_password_form {
            obj.insert("has_password_form".into(), json!(true));
        }
        if let Some(ref note) = self.note {
            obj.insert("note".into(), json!(note));
        }
        Value::Object(obj)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HtmlSummary {
    pub title: Option<String>,
    pub site_name: Option<String>,
    pub description: Option<String>,
    pub og_type: Option<String>,
    pub og_image: Option<String>,
    pub og_video: Option<String>,
    pub canonical_url: Option<String>,
    pub text_excerpt: Option<String>,
    pub has_password_form: bool,
}

fn title_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<title\b[^>]*>(.*?)</title>").expect("valid title regex"))
}

fn meta_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<meta\b[^>]*>").expect("valid meta regex"))
}

fn link_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<link\b[^>]*>").expect("valid link regex"))
}

fn attr_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)([a-zA-Z0-9_:\-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))"#).expect("valid attr regex")
    })
}

fn strip_blocks_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?is)<!--.*?-->|<script\b[^>]*>.*?</script>|<style\b[^>]*>.*?</style>|<noscript\b[^>]*>.*?</noscript>|<svg\b[^>]*>.*?</svg>|<template\b[^>]*>.*?</template>")
            .expect("valid strip blocks regex")
    })
}

fn tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<[^>]+>").expect("valid tag regex"))
}

fn password_input_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)<input\b[^>]*\btype\s*=\s*(?:"password"|'password'|password\b)[^>]*>"#)
            .expect("valid password input regex")
    })
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp..];
        let semi = after
            .char_indices()
            .take_while(|(idx, _)| *idx < 12)
            .find(|(_, ch)| *ch == ';')
            .map(|(idx, _)| idx);
        if let Some(semi) = semi.filter(|semi| *semi > 0) {
            let entity = &after[1..semi];
            let decoded = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = &after[1..];
    }
    out.push_str(rest);
    out
}

fn collapse_whitespace(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = true;
    for ch in input.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    out.trim().to_string()
}

fn truncate_chars(input: &str, max_chars: usize) -> String {
    if input.chars().count() <= max_chars {
        return input.to_string();
    }
    let mut s: String = input.chars().take(max_chars).collect();
    s.push('…');
    s
}

fn parse_attrs(tag: &str) -> Vec<(String, String)> {
    attr_re()
        .captures_iter(tag)
        .filter_map(|cap| {
            let name = cap.get(1)?.as_str().to_ascii_lowercase();
            let val = cap
                .get(2)
                .or_else(|| cap.get(3))
                .or_else(|| cap.get(4))
                .map(|m| m.as_str())
                .unwrap_or("");
            Some((name, decode_html_entities(val).trim().to_string()))
        })
        .collect()
}

fn resolve_maybe_relative(base: Option<&Url>, raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return Some(trimmed.to_string());
    }
    base.and_then(|b| b.join(trimmed).ok()).map(|u| u.to_string())
}

pub fn extract_html_summary(html: &str, base_url: Option<&Url>) -> HtmlSummary {
    let mut summary = HtmlSummary {
        has_password_form: password_input_re().is_match(html),
        ..Default::default()
    };

    if let Some(cap) = title_re().captures(html)
        && let Some(m) = cap.get(1)
    {
        let t = collapse_whitespace(&decode_html_entities(m.as_str()));
        if !t.is_empty() {
            summary.title = Some(truncate_chars(&t, 300));
        }
    }

    let mut og_title: Option<String> = None;
    let mut og_desc: Option<String> = None;
    let mut meta_desc: Option<String> = None;
    let mut tw_title: Option<String> = None;
    let mut tw_desc: Option<String> = None;
    let mut tw_image: Option<String> = None;

    for m in meta_tag_re().find_iter(html) {
        let attrs = parse_attrs(m.as_str());
        let key = attrs
            .iter()
            .find(|(k, _)| k == "property" || k == "name")
            .map(|(_, v)| v.to_ascii_lowercase());
        let content = attrs
            .iter()
            .find(|(k, _)| k == "content")
            .map(|(_, v)| collapse_whitespace(v))
            .filter(|v| !v.is_empty());

        let (Some(key), Some(val)) = (key, content) else {
            continue;
        };

        match key.as_str() {
            "og:title" => og_title = Some(truncate_chars(&val, 300)),
            "twitter:title" => tw_title = Some(truncate_chars(&val, 300)),
            "og:description" => og_desc = Some(truncate_chars(&val, 500)),
            "twitter:description" => tw_desc = Some(truncate_chars(&val, 500)),
            "description" => meta_desc = Some(truncate_chars(&val, 500)),
            "og:site_name" => summary.site_name = Some(truncate_chars(&val, 150)),
            "og:type" => summary.og_type = Some(truncate_chars(&val, 80)),
            "og:image" | "og:image:secure_url" => {
                if summary.og_image.is_none() {
                    summary.og_image = resolve_maybe_relative(base_url, &val);
                }
            }
            "twitter:image" => {
                if tw_image.is_none() {
                    tw_image = resolve_maybe_relative(base_url, &val);
                }
            }
            "og:video" | "og:video:secure_url" | "og:video:url" if summary.og_video.is_none() => {
                summary.og_video = resolve_maybe_relative(base_url, &val);
            }
            _ => {}
        }
    }

    for m in link_tag_re().find_iter(html) {
        let attrs = parse_attrs(m.as_str());
        let is_canonical = attrs
            .iter()
            .any(|(k, v)| k == "rel" && v.split_whitespace().any(|r| r.eq_ignore_ascii_case("canonical")));
        if is_canonical
            && let Some((_, href)) = attrs.iter().find(|(k, _)| k == "href")
            && let Some(resolved) = resolve_maybe_relative(base_url, href)
        {
            summary.canonical_url = Some(resolved);
            break;
        }
    }

    summary.title = og_title.or(summary.title).or(tw_title);
    summary.description = og_desc.or(meta_desc).or(tw_desc);
    if summary.og_image.is_none() {
        summary.og_image = tw_image;
    }

    let without_blocks = strip_blocks_re().replace_all(html, " ");
    let without_tags = tag_re().replace_all(&without_blocks, " ");
    let decoded = decode_html_entities(&without_tags);
    let collapsed = collapse_whitespace(&decoded);
    if !collapsed.is_empty() {
        summary.text_excerpt = Some(truncate_chars(&collapsed, MAX_TEXT_EXCERPT_CHARS));
    }

    summary
}

fn is_media_host(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let h = host.to_ascii_lowercase();
    h == "tenor.com"
        || h.ends_with(".tenor.com")
        || h == "giphy.com"
        || h.ends_with(".giphy.com")
        || h == "imgur.com"
        || h.ends_with(".imgur.com")
        || h == "streamable.com"
        || h == "redgifs.com"
        || h.ends_with(".redgifs.com")
        || h == "klipy.com"
        || h.ends_with(".klipy.com")
}

fn url_looks_direct_media(url: &str) -> bool {
    let lower = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    lower.ends_with(".gif")
        || lower.ends_with(".mp4")
        || lower.ends_with(".webm")
        || lower.ends_with(".mov")
        || lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".webp")
}

fn url_looks_gif(url: &str) -> bool {
    url.split('?')
        .next()
        .unwrap_or(url)
        .to_ascii_lowercase()
        .ends_with(".gif")
}

fn failed_inspection(url: &str, fetch_status: &str, status: Option<u16>, note: String) -> LinkInspection {
    LinkInspection {
        url: url.to_string(),
        final_url: None,
        status,
        fetch_status: fetch_status.to_string(),
        content_type: None,
        title: None,
        site_name: None,
        description: None,
        text_excerpt: None,
        has_password_form: false,
        note: Some(note),
        discovered_media: Vec::new(),
    }
}

async fn inspect_single_link(http: &SafeHttpClient, raw_url: &str, timeout: Duration) -> LinkInspection {
    let (final_url, resp) = match http.get_following_redirects(raw_url, timeout, MAX_REDIRECTS).await {
        Ok(pair) => pair,
        Err(FetchUrlError::Blocked(reason)) => {
            let status_tag = match reason {
                LinkBlockReason::LocalOrPrivateHost => "blocked_local",
                _ => "failed",
            };
            return failed_inspection(raw_url, status_tag, None, reason.to_string());
        }
        Err(FetchUrlError::TooManyRedirects) => {
            return failed_inspection(
                raw_url,
                "failed",
                None,
                "tautan memiliki terlalu banyak redirect".to_string(),
            );
        }
        Err(FetchUrlError::Transport(_)) => {
            return failed_inspection(raw_url, "failed", None, "tautan gagal diakses atau timeout".to_string());
        }
    };

    let status_code = resp.status().as_u16();
    let final_url_str = final_url.to_string();
    let final_url_opt = (final_url_str != raw_url).then(|| final_url_str.clone());

    if !resp.status().is_success() {
        return LinkInspection {
            url: raw_url.to_string(),
            final_url: final_url_opt,
            status: Some(status_code),
            fetch_status: "failed".to_string(),
            content_type: None,
            title: None,
            site_name: None,
            description: None,
            text_excerpt: None,
            has_password_form: false,
            note: Some(format!("tautan tidak dapat diakses (HTTP {status_code})")),
            discovered_media: Vec::new(),
        };
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or(s).trim().to_ascii_lowercase());
    let content_disp = resp
        .headers()
        .get(reqwest::header::CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .map(ToOwned::to_owned);
    let content_len = resp.content_length();

    let ct = content_type.as_deref().unwrap_or("");
    if ct.starts_with("image/") {
        let is_gif = ct.contains("gif") || url_looks_gif(&final_url_str);
        return LinkInspection {
            url: raw_url.to_string(),
            final_url: final_url_opt,
            status: Some(status_code),
            fetch_status: "media".to_string(),
            content_type,
            title: None,
            site_name: None,
            description: None,
            text_excerpt: None,
            has_password_form: false,
            note: Some(if is_gif {
                "tautan langsung ke GIF".to_string()
            } else {
                "tautan langsung ke gambar".to_string()
            }),
            discovered_media: vec![DiscoveredMedia {
                url: final_url_str,
                fallback_image_url: None,
                is_gif,
                is_video: false,
                label: if is_gif {
                    "GIF dari tautan".to_string()
                } else {
                    "gambar dari tautan".to_string()
                },
            }],
        };
    }

    if ct.starts_with("video/") {
        return LinkInspection {
            url: raw_url.to_string(),
            final_url: final_url_opt,
            status: Some(status_code),
            fetch_status: "media".to_string(),
            content_type,
            title: None,
            site_name: None,
            description: None,
            text_excerpt: None,
            has_password_form: false,
            note: Some("tautan langsung ke video".to_string()),
            discovered_media: vec![DiscoveredMedia {
                url: final_url_str,
                fallback_image_url: None,
                is_gif: false,
                is_video: true,
                label: "video dari tautan".to_string(),
            }],
        };
    }

    if ct.is_empty() || ct.contains("html") || ct.contains("xhtml") {
        let bytes = match read_body_capped(resp, MAX_HTML_BYTES).await {
            Ok(b) => b,
            Err(_) => {
                return LinkInspection {
                    url: raw_url.to_string(),
                    final_url: final_url_opt,
                    status: Some(status_code),
                    fetch_status: "failed".to_string(),
                    content_type,
                    title: None,
                    site_name: None,
                    description: None,
                    text_excerpt: None,
                    has_password_form: false,
                    note: Some("halaman terlalu besar atau gagal dibaca".to_string()),
                    discovered_media: Vec::new(),
                };
            }
        };
        let html = String::from_utf8_lossy(&bytes);
        let summary = extract_html_summary(&html, Some(&final_url));
        let mut discovered_media = Vec::new();
        if let Some(ref og_video) = summary.og_video
            && (url_looks_direct_media(og_video) || is_media_host(&final_url_str))
        {
            discovered_media.push(DiscoveredMedia {
                url: og_video.clone(),
                fallback_image_url: summary.og_image.clone(),
                is_gif: url_looks_gif(og_video),
                is_video: !url_looks_gif(og_video),
                label: "media dari pratinjau tautan".to_string(),
            });
        } else if let Some(ref og_image) = summary.og_image
            && (is_media_host(&final_url_str)
                || summary
                    .og_type
                    .as_deref()
                    .is_some_and(|t| t.starts_with("image") || t.starts_with("video")))
        {
            discovered_media.push(DiscoveredMedia {
                url: og_image.clone(),
                fallback_image_url: None,
                is_gif: url_looks_gif(og_image),
                is_video: false,
                label: "gambar pratinjau tautan".to_string(),
            });
        }

        return LinkInspection {
            url: raw_url.to_string(),
            final_url: final_url_opt,
            status: Some(status_code),
            fetch_status: "ok".to_string(),
            content_type,
            title: summary.title,
            site_name: summary.site_name,
            description: summary.description,
            text_excerpt: summary.text_excerpt,
            has_password_form: summary.has_password_form,
            note: None,
            discovered_media,
        };
    }

    if ct.starts_with("text/") || ct.contains("json") || ct.contains("xml") {
        let excerpt = match read_body_capped(resp, MAX_TEXT_BYTES).await {
            Ok(b) => {
                let s = collapse_whitespace(&String::from_utf8_lossy(&b));
                (!s.is_empty()).then(|| truncate_chars(&s, MAX_TEXT_EXCERPT_CHARS))
            }
            Err(_) => None,
        };
        return LinkInspection {
            url: raw_url.to_string(),
            final_url: final_url_opt,
            status: Some(status_code),
            fetch_status: "ok".to_string(),
            content_type,
            title: None,
            site_name: None,
            description: None,
            text_excerpt: excerpt,
            has_password_form: false,
            note: None,
            discovered_media: Vec::new(),
        };
    }

    let mut note_parts = Vec::new();
    if let Some(ref ct_str) = content_type {
        note_parts.push(format!("tipe: {ct_str}"));
    }
    if let Some(disp) = content_disp {
        note_parts.push(disp);
    }
    if let Some(len) = content_len {
        note_parts.push(format!("{len} bytes"));
    }

    LinkInspection {
        url: raw_url.to_string(),
        final_url: final_url_opt,
        status: Some(status_code),
        fetch_status: "binary".to_string(),
        content_type,
        title: None,
        site_name: None,
        description: None,
        text_excerpt: None,
        has_password_form: false,
        note: Some(if note_parts.is_empty() {
            "berkas biner".to_string()
        } else {
            note_parts.join(", ")
        }),
        discovered_media: Vec::new(),
    }
}

pub async fn inspect_links(
    http: &SafeHttpClient,
    cache: &Cache<String, LinkInspection>,
    urls: &[String],
    timeout: Duration,
    max_concurrent: usize,
) -> Vec<LinkInspection> {
    if urls.is_empty() {
        return Vec::new();
    }

    let mut deduped = Vec::new();
    let mut seen = HashSet::new();
    for u in urls {
        let trimmed = u.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            deduped.push(trimmed.to_string());
            if deduped.len() >= MAX_LINKS_PER_MESSAGE {
                break;
            }
        }
    }

    let sem = Arc::new(Semaphore::new(max_concurrent.max(1)));
    let mut handles = Vec::with_capacity(deduped.len());

    for url in deduped {
        let permit = Arc::clone(&sem);
        let http_clone = http.clone();
        let cache_clone = cache.clone();
        handles.push(tokio::spawn(async move {
            let _guard = permit.acquire().await.ok()?;
            if let Some(cached) = cache_clone.get(&url).await {
                return Some(cached);
            }
            let inspected = inspect_single_link(&http_clone, &url, timeout).await;
            cache_clone.insert(url, inspected.clone()).await;
            Some(inspected)
        }));
    }

    let mut out = Vec::new();
    for h in handles {
        if let Ok(Some(item)) = h.await {
            out.push(item);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn ssrf_blocks_local_private_and_special_ips() {
        for blocked in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.10",
            "169.254.169.254",
            "100.64.0.1",
            "198.18.0.1",
            "0.0.0.0",
            "240.0.0.1",
            "::1",
            "fc00::1",
            "fe80::1",
            "2001:db8::1",
            "::ffff:127.0.0.1",
        ] {
            let ip: IpAddr = blocked.parse().expect("valid ip");
            assert!(!is_public_ip(ip), "{blocked} must be blocked");
        }
        assert!(is_public_ip("1.1.1.1".parse().unwrap()));
        assert!(is_public_ip("2606:4700:4700::1111".parse().unwrap()));
    }

    #[test]
    fn html_entity_decoding_does_not_split_multibyte_text() {
        let input = "a &éééééééé &amp; b";
        assert_eq!(decode_html_entities(input), "a &éééééééé & b");
    }

    #[test]
    fn validate_target_url_filters_schemes_credentials_and_local_hosts() {
        assert!(validate_target_url("https://sonorahq.org/").is_ok());
        assert!(validate_target_url("https://demo.webly.site/app").is_ok());
        assert_eq!(
            validate_target_url("http://localhost:3000"),
            Err(LinkBlockReason::LocalOrPrivateHost)
        );
        assert_eq!(
            validate_target_url("http://127.0.0.1:4001/api"),
            Err(LinkBlockReason::LocalOrPrivateHost)
        );
        assert_eq!(
            validate_target_url("http://metadata.google.internal/computeMetadata/v1"),
            Err(LinkBlockReason::LocalOrPrivateHost)
        );
        assert_eq!(
            validate_target_url("file:///etc/passwd"),
            Err(LinkBlockReason::UnsupportedScheme)
        );
        assert_eq!(
            validate_target_url("https://user:pass@example.com/"),
            Err(LinkBlockReason::EmbeddedCredentials)
        );
    }

    #[test]
    fn html_summary_extracts_metadata_and_visible_text() {
        let html = r#"<!doctype html>
        <html>
          <head>
            <title>Sonora — Native Music Client</title>
            <meta property="og:site_name" content="Sonora">
            <meta property="og:description" content="A native, familiar music streaming client written in Rust with GPUI.">
            <meta property="og:image" content="/assets/preview.png">
            <style>body { color: red; }</style>
            <script>console.log("secret");</script>
          </head>
          <body>
            <h1>Sonora &amp; Friends</h1>
            <p>Free software for macOS, Linux and Windows.</p>
          </body>
        </html>"#;
        let base = Url::parse("https://sonorahq.org/").unwrap();
        let summary = extract_html_summary(html, Some(&base));
        assert_eq!(summary.title.as_deref(), Some("Sonora — Native Music Client"));
        assert_eq!(summary.site_name.as_deref(), Some("Sonora"));
        assert_eq!(
            summary.description.as_deref(),
            Some("A native, familiar music streaming client written in Rust with GPUI.")
        );
        assert_eq!(
            summary.og_image.as_deref(),
            Some("https://sonorahq.org/assets/preview.png")
        );
        assert!(!summary.has_password_form);
        let excerpt = summary.text_excerpt.as_deref().unwrap_or("");
        assert!(excerpt.contains("Sonora & Friends"));
        assert!(!excerpt.contains("console.log"));
        assert!(!excerpt.contains("color: red"));
    }

    #[test]
    fn html_summary_detects_password_forms() {
        let html = r#"<html><body><form><input type="password" name="pw"></form></body></html>"#;
        let summary = extract_html_summary(html, None);
        assert!(summary.has_password_form);
    }

    #[tokio::test]
    async fn inspect_links_fetches_html_redirects_and_media_and_caches() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let path = req
                        .lines()
                        .next()
                        .and_then(|l| l.split_whitespace().nth(1))
                        .unwrap_or("/");

                    let resp = match path {
                        "/old" => {
                            format!("HTTP/1.1 302 Found\r\nLocation: http://{addr}/app\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
                        }
                        "/app" => {
                            let body = "<html><head><title>My Vibe App</title></head><body><p>Self-hosted tool</p></body></html>";
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                                body.len()
                            )
                        }
                        "/anim.gif" => {
                            "HTTP/1.1 200 OK\r\nContent-Type: image/gif\r\nConnection: close\r\nContent-Length: 6\r\n\r\nGIF89a".to_string()
                        }
                        _ => {
                            "HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
                                .to_string()
                        }
                    };
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });

        let http = SafeHttpClient::new_unrestricted_for_test();
        let cache = Cache::builder().max_capacity(50).build();
        let urls = vec![format!("http://{addr}/old"), format!("http://{addr}/anim.gif")];

        let results = inspect_links(&http, &cache, &urls, Duration::from_secs(5), 2).await;
        assert_eq!(results.len(), 2);

        let html_res = &results[0];
        assert_eq!(html_res.fetch_status, "ok");
        assert_eq!(html_res.title.as_deref(), Some("My Vibe App"));
        assert_eq!(
            html_res.final_url.as_deref(),
            Some(format!("http://{addr}/app").as_str())
        );

        let gif_res = &results[1];
        assert_eq!(gif_res.fetch_status, "media");
        assert_eq!(gif_res.discovered_media.len(), 1);
        assert!(gif_res.discovered_media[0].is_gif);

        // Cache hit check
        assert!(cache.get(&urls[0]).await.is_some());
    }
}
