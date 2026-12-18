use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use image::codecs::gif::GifDecoder;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{AnimationDecoder, DynamicImage, GenericImageView, ImageDecoder, ImageReader, Limits, Rgb, RgbImage};
use laravel::db;
use md5::{Digest, Md5};
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::ai::client::AiClient;
use crate::config::gmw::GmwConfig;
use crate::moderation::links::{SafeHttpClient, read_body_capped};
use crate::moderation::policy::{VISION_ANIMATED_SYSTEM_PROMPT, VISION_SYSTEM_PROMPT};

const MAX_STATIC_IMAGE_BYTES: usize = 15 * 1024 * 1024;
const MAX_GIF_BYTES: usize = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES: usize = 25 * 1024 * 1024;
const MAX_INSPECTED_GIF_FRAMES: usize = 120;
const MAX_ANIMATED_FRAMES: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    Image,
    Gif,
    Video,
    Sticker,
}

impl MediaKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Gif => "gif",
            Self::Video => "video",
            Self::Sticker => "sticker",
        }
    }
}

#[derive(Debug, Clone)]
pub struct MediaCandidate {
    pub url: String,
    pub alternate_url: Option<String>,
    pub fallback_image_url: Option<String>,
    pub kind: MediaKind,
    pub label: String,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn media_fingerprint(url: &str) -> String {
    let mut hasher = Md5::new();
    hasher.update(url.as_bytes());
    let result = hasher.finalize();
    result.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn select_frame_indices(total_frames: usize, max_frames: usize) -> Vec<usize> {
    if total_frames == 0 || max_frames == 0 {
        return Vec::new();
    }
    if total_frames <= max_frames {
        return (0..total_frames).collect();
    }
    if max_frames == 1 {
        return vec![0];
    }
    let mut indices = Vec::with_capacity(max_frames);
    let last = total_frames - 1;
    for i in 0..max_frames {
        let idx = (i * last) / (max_frames - 1);
        if indices.last().copied() != Some(idx) {
            indices.push(idx);
        }
    }
    indices
}

pub fn composite_onto_white(img: &DynamicImage) -> RgbImage {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut rgb = RgbImage::new(w, h);
    for (x, y, px) in rgba.enumerate_pixels() {
        let [r, g, b, a] = px.0;
        let alpha = u16::from(a);
        let inv = 255u16 - alpha;
        let out_r = ((u16::from(r) * alpha + 255 * inv) / 255) as u8;
        let out_g = ((u16::from(g) * alpha + 255 * inv) / 255) as u8;
        let out_b = ((u16::from(b) * alpha + 255 * inv) / 255) as u8;
        rgb.put_pixel(x, y, Rgb([out_r, out_g, out_b]));
    }
    rgb
}

pub fn encode_image_to_jpeg_data_uri(img: &DynamicImage, max_dim: u32, quality: u8) -> Result<String, String> {
    let (w, h) = img.dimensions();
    let resized = if w > max_dim || h > max_dim {
        img.resize(max_dim, max_dim, FilterType::Triangle)
    } else {
        img.clone()
    };
    let rgb = composite_onto_white(&resized);
    let (rw, rh) = rgb.dimensions();
    let mut out = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut out, quality);
    encoder
        .encode(&rgb, rw, rh, image::ExtendedColorType::Rgb8)
        .map_err(|e| format!("jpeg encode failed: {e}"))?;
    Ok(format!("data:image/jpeg;base64,{}", BASE64_STANDARD.encode(&out)))
}

fn default_image_limits() -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(64 * 1024 * 1024);
    limits
}

pub fn decode_static_image_to_data_uri(bytes: &[u8]) -> Result<String, String> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| format!("image format guess failed: {e}"))?;
    reader.limits(default_image_limits());
    let img = reader.decode().map_err(|e| format!("image decode failed: {e}"))?;
    encode_image_to_jpeg_data_uri(&img, 1024, 82)
}

pub fn decode_gif_frames_to_data_uris(bytes: &[u8], max_frames: usize) -> Result<Vec<String>, String> {
    let decoder = GifDecoder::new(Cursor::new(bytes)).map_err(|e| format!("gif header failed: {e}"))?;
    let (w, h) = decoder.dimensions();
    if w > 4096 || h > 4096 || u64::from(w) * u64::from(h) > 16_000_000 {
        return Err(format!("gif dimensions too large: {w}x{h}"));
    }

    let mut total_frames = 0usize;
    for frame in decoder.into_frames() {
        if frame.is_err() {
            break;
        }
        total_frames += 1;
        if total_frames >= MAX_INSPECTED_GIF_FRAMES {
            break;
        }
    }
    if total_frames == 0 {
        return Err("gif has no decodable frames".to_string());
    }

    let targets = select_frame_indices(total_frames, max_frames.min(MAX_ANIMATED_FRAMES));
    let decoder2 = GifDecoder::new(Cursor::new(bytes)).map_err(|e| format!("gif reopen failed: {e}"))?;
    let mut frames_out = Vec::with_capacity(targets.len());
    let mut target_pos = 0usize;

    for (idx, frame_res) in decoder2.into_frames().enumerate() {
        if target_pos >= targets.len() {
            break;
        }
        let Ok(frame) = frame_res else {
            break;
        };
        if idx == targets[target_pos] {
            let dyn_img = DynamicImage::ImageRgba8(frame.into_buffer());
            if let Ok(uri) = encode_image_to_jpeg_data_uri(&dyn_img, 640, 80) {
                frames_out.push(uri);
            }
            target_pos += 1;
        }
    }

    if frames_out.is_empty() {
        return Err("no gif frames encoded".to_string());
    }
    Ok(frames_out)
}

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(prefix: &str) -> Result<Self, String> {
        let path = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&path).map_err(|e| format!("create temp dir failed: {e}"))?;
        Ok(Self { path })
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

async fn probe_video_duration_secs(input_path: &Path) -> Option<f64> {
    let mut cmd = tokio::process::Command::new("ffprobe");
    cmd.args([
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
    ])
    .arg(input_path)
    .kill_on_drop(true);

    let out = tokio::time::timeout(Duration::from_secs(5), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|d| d.is_finite() && *d > 0.0)
}

async fn run_ffmpeg_extract_single(input_path: &Path, seek_secs: Option<f64>, out_path: &Path) -> bool {
    let mut cmd = tokio::process::Command::new("ffmpeg");
    cmd.args(["-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "1"]);
    if let Some(ts) = seek_secs {
        cmd.args(["-ss", &format!("{ts:.2}")]);
    }
    cmd.arg("-i")
        .arg(input_path)
        .args(["-vf", "scale='min(640,iw)':-2", "-frames:v", "1", "-q:v", "4", "-y"])
        .arg(out_path)
        .kill_on_drop(true);

    tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .ok()
        .and_then(|r| r.ok())
        .is_some_and(|o| o.status.success())
}

pub async fn extract_video_frames_to_data_uris(bytes: &[u8]) -> Result<Vec<String>, String> {
    let guard = TempDirGuard::new("gmw-video")?;
    let input_path = guard.path.join("input.bin");
    tokio::fs::write(&input_path, bytes)
        .await
        .map_err(|e| format!("write temp video failed: {e}"))?;

    let duration = probe_video_duration_secs(&input_path).await;
    if let Some(d) = duration
        && d > 1.5
    {
        for (i, frac) in [0.10, 0.35, 0.65, 0.90].iter().enumerate() {
            let out_path = guard.path.join(format!("frame_{:02}.jpg", i + 1));
            let _ = run_ffmpeg_extract_single(&input_path, Some(d * frac), &out_path).await;
        }
    } else {
        let pattern = guard.path.join("frame_%02d.jpg");
        let mut cmd = tokio::process::Command::new("ffmpeg");
        cmd.args(["-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "1", "-i"])
            .arg(&input_path)
            .args([
                "-vf",
                "fps=2,scale='min(640,iw)':-2",
                "-frames:v",
                "4",
                "-q:v",
                "4",
                "-y",
            ])
            .arg(&pattern)
            .kill_on_drop(true);

        let ok = tokio::time::timeout(Duration::from_secs(15), cmd.output())
            .await
            .ok()
            .and_then(|r| r.ok())
            .is_some_and(|o| o.status.success());

        let has_any = (1..=4).any(|i| guard.path.join(format!("frame_{i:02}.jpg")).exists());
        if !ok || !has_any {
            let fallback = guard.path.join("frame_01.jpg");
            let _ = run_ffmpeg_extract_single(&input_path, None, &fallback).await;
        }
    }

    let mut frames = Vec::new();
    for i in 1..=MAX_ANIMATED_FRAMES {
        let path = guard.path.join(format!("frame_{i:02}.jpg"));
        if let Ok(jpg_bytes) = tokio::fs::read(&path).await
            && !jpg_bytes.is_empty()
        {
            frames.push(format!("data:image/jpeg;base64,{}", BASE64_STANDARD.encode(&jpg_bytes)));
        }
    }

    if frames.is_empty() {
        return Err("ffmpeg produced no video frames".to_string());
    }
    Ok(frames)
}

async fn download_media_bytes(
    http: &SafeHttpClient,
    url: &str,
    timeout: Duration,
    max_bytes: usize,
) -> Result<(Option<String>, Vec<u8>), String> {
    let (_final_url, resp) = http
        .get_following_redirects(url, timeout, 5)
        .await
        .map_err(|_| "media download blocked or failed".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or(s).trim().to_ascii_lowercase());
    let bytes = read_body_capped(resp, max_bytes).await?;
    Ok((content_type, bytes))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecodedFormat {
    Gif,
    Video,
    StaticImage,
}

pub fn detect_media_format(candidate_kind: MediaKind, content_type: &str, bytes: &[u8]) -> DecodedFormat {
    let is_gif_magic = bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a");
    if is_gif_magic {
        return DecodedFormat::Gif;
    }

    let is_mp4_magic = bytes.len() >= 12 && &bytes[4..8] == b"ftyp";
    let is_webm_magic = bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]);
    let ct = content_type.to_ascii_lowercase();
    if is_mp4_magic || is_webm_magic || ct.starts_with("video/") {
        return DecodedFormat::Video;
    }

    if ct.contains("gif") {
        return DecodedFormat::Gif;
    }

    if ct.starts_with("image/") {
        return DecodedFormat::StaticImage;
    }

    match candidate_kind {
        MediaKind::Gif => DecodedFormat::Gif,
        MediaKind::Video => DecodedFormat::Video,
        MediaKind::Image | MediaKind::Sticker => DecodedFormat::StaticImage,
    }
}

async fn try_fallback_image(
    http: &SafeHttpClient,
    fallback_url: Option<&str>,
    download_timeout: Duration,
) -> Option<(Vec<String>, bool)> {
    let fb = fallback_url?;
    let (_fb_ct, fb_bytes) = download_media_bytes(http, fb, download_timeout, MAX_STATIC_IMAGE_BYTES)
        .await
        .ok()?;
    let uri = tokio::task::spawn_blocking(move || decode_static_image_to_data_uri(&fb_bytes))
        .await
        .ok()?
        .ok()?;
    Some((vec![uri], false))
}

async fn prepare_vision_inputs(
    http: &SafeHttpClient,
    candidate: &MediaCandidate,
    timeout: Duration,
) -> Result<(Vec<String>, bool), String> {
    let download_timeout = timeout.min(Duration::from_secs(20));
    let max_bytes = match candidate.kind {
        MediaKind::Image | MediaKind::Sticker => MAX_STATIC_IMAGE_BYTES,
        MediaKind::Gif => MAX_GIF_BYTES,
        MediaKind::Video => MAX_VIDEO_BYTES,
    };

    let downloaded = match download_media_bytes(http, &candidate.url, download_timeout, max_bytes).await {
        Ok(res) => Ok(res),
        Err(err) => {
            if let Some(ref alt) = candidate.alternate_url {
                download_media_bytes(http, alt, download_timeout, max_bytes).await
            } else {
                Err(err)
            }
        }
    };

    let (ct_opt, bytes) = match downloaded {
        Ok(pair) => pair,
        Err(err) => {
            if let Some(fb_res) =
                try_fallback_image(http, candidate.fallback_image_url.as_deref(), download_timeout).await
            {
                return Ok(fb_res);
            }
            return Err(err);
        }
    };

    let ct = ct_opt.as_deref().unwrap_or("");
    if ct.contains("html") {
        if let Some(fb_res) = try_fallback_image(http, candidate.fallback_image_url.as_deref(), download_timeout).await
        {
            return Ok(fb_res);
        }
        return Err("media URL returned HTML".to_string());
    }

    match detect_media_format(candidate.kind, ct, &bytes) {
        DecodedFormat::Gif => {
            match tokio::task::spawn_blocking(move || decode_gif_frames_to_data_uris(&bytes, MAX_ANIMATED_FRAMES))
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r)
            {
                Ok(uris) => {
                    let is_anim = uris.len() > 1;
                    Ok((uris, is_anim))
                }
                Err(err) => {
                    if let Some(fb_res) =
                        try_fallback_image(http, candidate.fallback_image_url.as_deref(), download_timeout).await
                    {
                        return Ok(fb_res);
                    }
                    Err(err)
                }
            }
        }
        DecodedFormat::Video => match extract_video_frames_to_data_uris(&bytes).await {
            Ok(uris) => {
                let is_anim = uris.len() > 1;
                Ok((uris, is_anim))
            }
            Err(err) => {
                tracing::warn!(url = %candidate.url, %err, "Video frame extraction failed; trying fallback");
                if let Some(fb_res) =
                    try_fallback_image(http, candidate.fallback_image_url.as_deref(), download_timeout).await
                {
                    return Ok(fb_res);
                }
                Err(err)
            }
        },
        DecodedFormat::StaticImage => {
            match tokio::task::spawn_blocking(move || decode_static_image_to_data_uri(&bytes))
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r)
            {
                Ok(uri) => Ok((vec![uri], false)),
                Err(err) => {
                    if let Some(fb_res) =
                        try_fallback_image(http, candidate.fallback_image_url.as_deref(), download_timeout).await
                    {
                        return Ok(fb_res);
                    }
                    Err(err)
                }
            }
        }
    }
}

pub async fn describe_media_candidates(
    cfg: &GmwConfig,
    ai: &AiClient,
    http: &SafeHttpClient,
    candidates: &[MediaCandidate],
) -> Vec<String> {
    if candidates.is_empty() || !ai.is_configured() {
        return Vec::new();
    }

    let sem = Arc::new(Semaphore::new(cfg.ai_llm_media_max_concurrent.max(1)));
    let timeout = Duration::from_millis(cfg.ai_llm_vision_analysis_timeout_ms);
    let mut handles = Vec::with_capacity(candidates.len());

    for candidate in candidates {
        let permit = Arc::clone(&sem);
        let ai_clone = ai.clone();
        let http_clone = http.clone();
        let cand = candidate.clone();
        handles.push(laravel::task::spawn(async move {
            let _guard = permit.acquire().await.ok()?;
            let fp = media_fingerprint(&format!("v2:{}:{}", cand.kind.as_str(), cand.url));

            if let Ok(Some(row)) = db::query!("SELECT description FROM media_vision_cache WHERE fingerprint = {fp}")
                .select_one()
                .await
            {
                let _ = db::query!("UPDATE media_vision_cache SET hit_count = hit_count + 1 WHERE fingerprint = {fp}")
                    .update()
                    .await;
                if let Ok(desc) = row.try_get::<String>("description") {
                    return Some(format!("[{}] {}", cand.label, desc.trim()));
                }
            }

            let (vision_urls, is_animated) = match prepare_vision_inputs(&http_clone, &cand, timeout).await {
                Ok(res) => res,
                Err(err) => {
                    if matches!(cand.kind, MediaKind::Image | MediaKind::Sticker) {
                        (vec![cand.url.clone()], false)
                    } else {
                        tracing::warn!(url = %cand.url, %err, "Media preparation failed (non-fatal)");
                        return None;
                    }
                }
            };

            let (sys_prompt, user_prompt) = if is_animated {
                (
                    VISION_ANIMATED_SYSTEM_PROMPT,
                    "Deskripsikan rangkaian frame GIF/video ini secara faktual:",
                )
            } else {
                (VISION_SYSTEM_PROMPT, "Deskripsikan media ini secara faktual:")
            };

            match ai_clone
                .complete_vision(sys_prompt, user_prompt, &vision_urls, timeout)
                .await
            {
                Ok(desc) if !desc.trim().is_empty() => {
                    let trimmed = desc.trim().to_string();
                    let ts = now_ms();
                    let _ = db::query!(
                        "INSERT INTO media_vision_cache (fingerprint, description, resolved_at, hit_count)
                         VALUES ({fp}, {trimmed}, {ts}, 1)
                         ON CONFLICT (fingerprint) DO UPDATE SET description = EXCLUDED.description"
                    )
                    .insert()
                    .await;
                    Some(format!("[{}] {}", cand.label, trimmed))
                }
                Ok(_) => None,
                Err(err) => {
                    tracing::warn!(url = %cand.url, %err, "Vision pre-pass failed (non-fatal)");
                    None
                }
            }
        }));
    }

    let mut out = Vec::new();
    for h in handles {
        if let Ok(Some(desc)) = h.await {
            out.push(desc);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::codecs::gif::GifEncoder;
    use image::{Delay, Frame, ImageFormat, Rgba, RgbaImage};

    #[test]
    fn select_frame_indices_handles_empty_short_and_long_sequences() {
        assert_eq!(select_frame_indices(0, 4), Vec::<usize>::new());
        assert_eq!(select_frame_indices(3, 0), Vec::<usize>::new());
        assert_eq!(select_frame_indices(1, 4), vec![0]);
        assert_eq!(select_frame_indices(3, 4), vec![0, 1, 2]);
        assert_eq!(select_frame_indices(4, 4), vec![0, 1, 2, 3]);
        assert_eq!(select_frame_indices(10, 4), vec![0, 3, 6, 9]);
        assert_eq!(select_frame_indices(120, 4), vec![0, 39, 79, 119]);
    }

    #[test]
    fn decode_gif_frames_extracts_multiple_jpeg_data_uris() {
        let mut buf = Vec::new();
        {
            let mut encoder = GifEncoder::new(&mut buf);
            for i in 0..6u8 {
                let img = RgbaImage::from_pixel(16, 16, Rgba([i * 40, 100, 200, 255]));
                let frame = Frame::from_parts(img, 0, 0, Delay::from_numer_denom_ms(100, 1));
                encoder.encode_frame(frame).expect("encode gif frame");
            }
        }

        let uris = decode_gif_frames_to_data_uris(&buf, 4).expect("decode gif frames");
        assert_eq!(uris.len(), 4);
        for uri in &uris {
            let b64 = uri.strip_prefix("data:image/jpeg;base64,").expect("jpeg data uri");
            let decoded = BASE64_STANDARD.decode(b64).expect("valid base64");
            let img = image::load_from_memory_with_format(&decoded, ImageFormat::Jpeg).expect("valid jpeg");
            assert_eq!(img.dimensions(), (16, 16));
        }
    }

    #[test]
    fn static_image_flattens_transparency_onto_white() {
        let mut rgba = RgbaImage::new(4, 4);
        for px in rgba.pixels_mut() {
            *px = Rgba([0, 0, 0, 0]);
        }
        let mut png_bytes = Vec::new();
        DynamicImage::ImageRgba8(rgba)
            .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
            .expect("write png");

        let uri = decode_static_image_to_data_uri(&png_bytes).expect("decode static");
        let b64 = uri.strip_prefix("data:image/jpeg;base64,").expect("jpeg data uri");
        let decoded = BASE64_STANDARD.decode(b64).expect("valid base64");
        let img = image::load_from_memory_with_format(&decoded, ImageFormat::Jpeg)
            .expect("valid jpeg")
            .to_rgb8();
        let px = img.get_pixel(0, 0).0;
        assert!(
            px[0] > 240 && px[1] > 240 && px[2] > 240,
            "expected white background, got {px:?}"
        );
    }

    #[tokio::test]
    async fn extract_video_frames_works_when_ffmpeg_is_available() {
        let has_ffmpeg = tokio::process::Command::new("ffmpeg")
            .arg("-version")
            .output()
            .await
            .is_ok_and(|o| o.status.success());
        if !has_ffmpeg {
            return;
        }

        let guard = TempDirGuard::new("gmw-video-test").expect("temp dir");
        let mp4_path = guard.path.join("sample.mp4");
        let status = tokio::process::Command::new("ffmpeg")
            .args([
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=duration=2:size=160x120:rate=5",
                "-y",
            ])
            .arg(&mp4_path)
            .status()
            .await
            .expect("run ffmpeg");
        if !status.success() {
            return;
        }

        let bytes = tokio::fs::read(&mp4_path).await.expect("read sample mp4");
        let uris = extract_video_frames_to_data_uris(&bytes).await.expect("extract frames");
        assert!(!uris.is_empty() && uris.len() <= 4);
        for uri in uris {
            assert!(uri.starts_with("data:image/jpeg;base64,"));
        }
    }

    #[test]
    fn detect_media_format_routes_mp4_gifv_payloads_to_video() {
        let mp4_bytes = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00";
        assert_eq!(
            detect_media_format(MediaKind::Gif, "video/mp4", mp4_bytes),
            DecodedFormat::Video
        );
        assert_eq!(
            detect_media_format(MediaKind::Gif, "application/octet-stream", mp4_bytes),
            DecodedFormat::Video
        );

        let webm_bytes = [0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81];
        assert_eq!(
            detect_media_format(MediaKind::Gif, "video/webm", &webm_bytes),
            DecodedFormat::Video
        );

        assert_eq!(
            detect_media_format(MediaKind::Gif, "image/webp", b"RIFF\x00\x00\x00\x00WEBP"),
            DecodedFormat::StaticImage
        );

        let gif_bytes = b"GIF89a\x01\x00\x01\x00";
        assert_eq!(
            detect_media_format(MediaKind::Video, "video/mp4", gif_bytes),
            DecodedFormat::Gif
        );
        assert_eq!(
            detect_media_format(MediaKind::Gif, "image/gif", gif_bytes),
            DecodedFormat::Gif
        );
    }
}
