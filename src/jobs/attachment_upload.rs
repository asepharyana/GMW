use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use laravel::db;
use reqwest::multipart::{Form, Part};
use serenity::all::{ChannelId, MessageId};
use serenity::http::Http;

use crate::config::gmw::GmwConfig;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug)]
enum DownloadError {
    HttpStatus(u16),
    TooLarge(u64, u64),
    Transport(String),
}

impl std::fmt::Display for DownloadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::HttpStatus(s) => write!(f, "Download failed with status {s}"),
            Self::TooLarge(actual, max) => write!(
                f,
                "Attachment is {:.2}MB, over the {:.2}MB limit",
                *actual as f64 / 1024.0 / 1024.0,
                *max as f64 / 1024.0 / 1024.0
            ),
            Self::Transport(msg) => write!(f, "{msg}"),
        }
    }
}

async fn download_with_limit(
    client: &reqwest::Client,
    url: &str,
    timeout: Duration,
    max_bytes: u64,
    retries: u32,
) -> Result<Vec<u8>, DownloadError> {
    let mut attempt = 0;
    loop {
        attempt += 1;
        let err = match client.get(url).timeout(timeout).send().await {
            Ok(resp) => {
                let status = resp.status();
                if !status.is_success() {
                    let err = DownloadError::HttpStatus(status.as_u16());
                    if attempt >= retries || (!status.is_server_error() && status.as_u16() != 429) {
                        return Err(err);
                    }
                    err
                } else {
                    if let Some(len) = resp.content_length()
                        && len > max_bytes
                    {
                        return Err(DownloadError::TooLarge(len, max_bytes));
                    }

                    let mut stream = resp.bytes_stream();
                    let mut buf = Vec::new();
                    let mut failure = None;
                    while let Some(chunk) = stream.next().await {
                        match chunk {
                            Ok(chunk) => {
                                let next_len = buf.len() as u64 + chunk.len() as u64;
                                if next_len > max_bytes {
                                    return Err(DownloadError::TooLarge(next_len, max_bytes));
                                }
                                buf.extend_from_slice(&chunk);
                            }
                            Err(e) => {
                                failure = Some(DownloadError::Transport(e.to_string()));
                                break;
                            }
                        }
                    }
                    match failure {
                        None => return Ok(buf),
                        Some(err) if attempt >= retries => return Err(err),
                        Some(err) => err,
                    }
                }
            }
            Err(err) => {
                let err = DownloadError::Transport(err.to_string());
                if attempt >= retries {
                    return Err(err);
                }
                err
            }
        };
        tracing::debug!(%err, attempt, "Attachment download failed; retrying");
        let backoff = Duration::from_millis((1000 * 2u64.pow(attempt - 1)).min(8000));
        tokio::time::sleep(backoff).await;
    }
}

fn extract_upload_url(json: &serde_json::Value) -> Option<&str> {
    json.get("url")
        .and_then(|v| v.as_str())
        .or_else(|| json.get("download_url").and_then(|v| v.as_str()))
        .or_else(|| json.pointer("/data/url").and_then(|v| v.as_str()))
        .or_else(|| json.pointer("/data/download_url").and_then(|v| v.as_str()))
}

async fn upload_to_tele(
    client: &reqwest::Client,
    upload_url: &str,
    bytes: Vec<u8>,
    filename: &str,
    content_type: &str,
    timeout: Duration,
    retries: u32,
) -> Result<String, String> {
    let mut attempt = 0;
    loop {
        attempt += 1;
        let part = Part::bytes(bytes.clone())
            .file_name(filename.to_string())
            .mime_str(content_type)
            .map_err(|e| e.to_string())?;
        let form = Form::new().part("file", part);

        let res = client.post(upload_url).multipart(form).timeout(timeout).send().await;
        match res {
            Ok(resp) if resp.status().is_success() => {
                let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
                if let Some(url) = extract_upload_url(&json) {
                    return Ok(url.to_string());
                }
                return Err("Upload response missing 'url' or 'download_url' field".to_string());
            }
            Ok(resp) => {
                let status = resp.status();
                if attempt >= retries || (!status.is_server_error() && status.as_u16() != 429) {
                    return Err(format!("Upload failed with status {status}"));
                }
            }
            Err(err) => {
                if attempt >= retries {
                    return Err(err.to_string());
                }
            }
        }
        let backoff = Duration::from_millis((1000 * 2u64.pow(attempt - 1)).min(8000));
        tokio::time::sleep(backoff).await;
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn process_attachment_upload(
    cfg: &GmwConfig,
    http: Arc<Http>,
    attachment_id: String,
    channel_id: ChannelId,
    message_id: MessageId,
    discord_url: String,
    filename: String,
    content_type: String,
) {
    let client = reqwest::Client::new();
    let timeout = Duration::from_millis(cfg.attachment_upload_timeout_ms);
    let max_bytes = cfg.attachment_max_size_mb * 1024 * 1024;
    let retries = cfg.attachment_retry_attempts.max(1);

    let mut current_url = discord_url;
    let bytes = match download_with_limit(&client, &current_url, timeout, max_bytes, retries).await {
        Ok(b) => b,
        Err(DownloadError::HttpStatus(403 | 404)) => match http.get_message(channel_id, message_id).await {
            Ok(fresh_msg) => {
                if let Some(att) = fresh_msg.attachments.iter().find(|a| a.id.to_string() == attachment_id) {
                    current_url = att.url.clone();
                    if let Err(err) =
                        db::query!("UPDATE attachments SET discord_url = {current_url} WHERE id = {attachment_id}")
                            .update()
                            .await
                    {
                        tracing::warn!(%attachment_id, %err, "Failed to refresh attachment URL");
                    }
                    match download_with_limit(&client, &current_url, timeout, max_bytes, retries).await {
                        Ok(b) => b,
                        Err(e) => {
                            mark_failed(&attachment_id, &e.to_string()).await;
                            return;
                        }
                    }
                } else {
                    mark_failed(&attachment_id, "Attachment no longer present on message").await;
                    return;
                }
            }
            Err(e) => {
                mark_failed(&attachment_id, &format!("Failed to refresh Discord URL: {e}")).await;
                return;
            }
        },
        Err(e) => {
            mark_failed(&attachment_id, &e.to_string()).await;
            return;
        }
    };

    match upload_to_tele(
        &client,
        &cfg.tele_upload_url,
        bytes,
        &filename,
        &content_type,
        timeout,
        retries,
    )
    .await
    {
        Ok(uploaded_url) => {
            let uploaded_at = now_ms();
            if let Err(err) = db::query!(
                "UPDATE attachments
                 SET uploaded_url = {uploaded_url}, upload_status = 'uploaded', uploaded_at = {uploaded_at}, upload_error = NULL
                 WHERE id = {attachment_id}"
            )
            .update()
            .await
            {
                tracing::warn!(%attachment_id, %err, "Failed to mark attachment uploaded");
            }
        }
        Err(err) => {
            mark_failed(&attachment_id, &err).await;
        }
    }
}

async fn mark_failed(attachment_id: &str, error_msg: &str) {
    tracing::error!(%attachment_id, error = %error_msg, "Attachment upload failed");
    if let Err(err) = db::query!(
        "UPDATE attachments SET upload_status = 'failed', upload_error = {error_msg} WHERE id = {attachment_id}"
    )
    .update()
    .await
    {
        // Losing this write leaves the row stuck in its previous state, so it
        // must be visible in the log rather than swallowed.
        tracing::error!(%attachment_id, %err, "Failed to record attachment failure");
    }
}
