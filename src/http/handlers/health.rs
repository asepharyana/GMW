use std::time::{SystemTime, UNIX_EPOCH};

use laravel::db;
use laravel::http::{Request, StatusCode};
use laravel::prelude::*;
use serde_json::{Value, json};

use crate::config::gmw::GmwConfig;
use crate::discord::DiscordState;
use crate::discord::health::GatewayStatusSnapshot;
use crate::support::metrics::render_metrics;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[laravel::query]
pub struct HealthQuery {
    pub verbose: Option<String>,
}

pub async fn health(request: Request) -> (StatusCode, Json<Value>) {
    let verbose = request
        .query::<HealthQuery>()
        .await
        .ok()
        .and_then(|q| q.verbose)
        .as_deref()
        == Some("true");
    let ts = now_ms();

    match db::query!("SELECT 1").scalar::<i32>().await {
        Ok(_) => {
            let body = if verbose {
                json!({
                    "status": "healthy",
                    "timestamp": ts,
                    "database": { "connected": true }
                })
            } else {
                json!({
                    "status": "healthy",
                    "timestamp": ts
                })
            };
            (StatusCode::OK, Json(body))
        }
        Err(err) => {
            // The endpoint is public: never echo the driver error, which can
            // carry the DSN host, user and internal state. Log it instead.
            tracing::warn!(%err, "Health check database query failed");
            let body = if verbose {
                json!({
                    "status": "degraded",
                    "timestamp": ts,
                    "database": { "connected": false, "error": "database_unreachable" }
                })
            } else {
                json!({
                    "status": "degraded",
                    "timestamp": ts
                })
            };
            (StatusCode::SERVICE_UNAVAILABLE, Json(body))
        }
    }
}

/// Gateway state. The full snapshot names the monitored guilds and carries the
/// Discord login/gateway error strings, so it is only served to a caller holding
/// the operator's mutation token; everyone else gets the liveness-only view.
pub async fn discord_status(discord: Inject<DiscordState>, request: Request) -> laravel::Result<Json<Value>> {
    let expected = laravel::resolve::<GmwConfig>()
        .await
        .map(|c| c.mutation_token.trim().to_string())
        .unwrap_or_default();
    let provided = request
        .headers()
        .get("x-mutation-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("");

    if !expected.is_empty() && crate::http::middleware::mutation_guard::constant_time_eq(provided, &expected) {
        let full: GatewayStatusSnapshot = discord.health.snapshot().await;
        return Ok(Json(serde_json::to_value(full)?));
    }
    let public = discord.health.public_snapshot().await;
    Ok(Json(serde_json::to_value(public)?))
}

pub async fn metrics() -> ([(String, String); 1], String) {
    (
        [(
            "content-type".to_string(),
            "text/plain; version=0.0.4; charset=utf-8".to_string(),
        )],
        render_metrics(),
    )
}
