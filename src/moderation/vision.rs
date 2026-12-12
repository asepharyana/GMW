use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use laravel::db;
use md5::{Digest, Md5};
use tokio::sync::Semaphore;

use crate::ai::client::AiClient;
use crate::config::gmw::GmwConfig;
use crate::moderation::policy::VISION_SYSTEM_PROMPT;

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

pub async fn describe_media_urls(cfg: &GmwConfig, ai: &AiClient, urls: &[String]) -> Vec<String> {
    if urls.is_empty() || !ai.is_configured() {
        return Vec::new();
    }

    let sem = Arc::new(Semaphore::new(cfg.ai_llm_media_max_concurrent.max(1)));
    let timeout = Duration::from_millis(cfg.ai_llm_vision_analysis_timeout_ms);
    let mut handles = Vec::with_capacity(urls.len());

    for url in urls {
        let permit = Arc::clone(&sem);
        let ai_clone = ai.clone();
        let url_clone = url.clone();
        handles.push(laravel::task::spawn(async move {
            let _guard = permit.acquire().await.ok()?;
            let fp = media_fingerprint(&url_clone);

            if let Ok(Some(row)) = db::query!("SELECT description FROM media_vision_cache WHERE fingerprint = {fp}")
                .select_one()
                .await
            {
                let _ = db::query!("UPDATE media_vision_cache SET hit_count = hit_count + 1 WHERE fingerprint = {fp}")
                    .update()
                    .await;
                if let Ok(desc) = row.try_get::<String>("description") {
                    return Some(desc);
                }
            }

            match ai_clone
                .complete_vision(
                    VISION_SYSTEM_PROMPT,
                    "Deskripsikan media ini:",
                    std::slice::from_ref(&url_clone),
                    timeout,
                )
                .await
            {
                Ok(desc) if !desc.trim().is_empty() => {
                    let ts = now_ms();
                    let _ = db::query!(
                        "INSERT INTO media_vision_cache (fingerprint, description, resolved_at, hit_count)
                         VALUES ({fp}, {desc}, {ts}, 1)
                         ON CONFLICT (fingerprint) DO UPDATE SET description = EXCLUDED.description"
                    )
                    .insert()
                    .await;
                    Some(desc)
                }
                Ok(_) => None,
                Err(err) => {
                    tracing::warn!(url = %url_clone, %err, "Vision pre-pass failed (non-fatal)");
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
