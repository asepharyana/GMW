use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serenity::all::GuildId;
use serenity::cache::Cache;
use tokio::sync::RwLock;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisconnectInfo {
    pub code: u16,
    pub reason: String,
    pub at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitoredGuildStatus {
    pub id: String,
    pub present: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayStatusSnapshot {
    pub state: String,
    pub connected: bool,
    pub ever_ready: bool,
    pub ready_since: Option<i64>,
    pub down_since: Option<i64>,
    pub last_packet_at: Option<i64>,
    pub last_packet_ago_ms: Option<i64>,
    pub uptime_ms: i64,
    pub invalidated: bool,
    pub login_error: Option<String>,
    pub last_disconnect: Option<DisconnectInfo>,
    pub last_error: Option<String>,
    pub guilds_cached: usize,
    pub monitored_guilds: Vec<MonitoredGuildStatus>,
}

/// The subset of the gateway state that is safe to serve without authentication.
///
/// `/discord/status` is reachable by anyone who can reach the dashboard, so it
/// must not carry the monitored guild IDs, the Discord disconnect reason, or the
/// login/gateway error strings: those describe the operator's infrastructure and
/// can name the account or guild the bot belongs to. Liveness is all an
/// unauthenticated caller needs. The full `GatewayStatusSnapshot` is served from
/// the same path when a valid `x-mutation-token` is presented.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayHealthSnapshot {
    pub state: String,
    pub connected: bool,
    pub ever_ready: bool,
    pub ready_since: Option<i64>,
    pub down_since: Option<i64>,
    pub uptime_ms: i64,
    pub invalidated: bool,
    pub guilds_cached: usize,
}

#[derive(Debug)]
struct InnerState {
    boot_at: i64,
    state: String,
    connected: bool,
    ever_ready: bool,
    ready_since: Option<i64>,
    last_down_at: Option<i64>,
    last_packet_at: Option<i64>,
    invalidated: bool,
    login_error: Option<String>,
    last_disconnect: Option<DisconnectInfo>,
    last_error: Option<String>,
    monitored_guild_ids: Vec<String>,
    cache: Option<Arc<Cache>>,
}

#[derive(Debug, Clone)]
pub struct GatewayHealthTracker {
    inner: Arc<RwLock<InnerState>>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl GatewayHealthTracker {
    pub fn new(monitored_guild_ids: Vec<String>) -> Self {
        Self {
            inner: Arc::new(RwLock::new(InnerState {
                boot_at: now_ms(),
                state: "unknown".to_string(),
                connected: false,
                ever_ready: false,
                ready_since: None,
                last_down_at: None,
                last_packet_at: None,
                invalidated: false,
                login_error: None,
                last_disconnect: None,
                last_error: None,
                monitored_guild_ids,
                cache: None,
            })),
        }
    }

    pub async fn set_cache(&self, cache: Arc<Cache>) {
        self.inner.write().await.cache = Some(cache);
    }

    pub async fn mark_ready(&self) {
        let now = now_ms();
        let mut s = self.inner.write().await;
        s.state = "ready".to_string();
        s.connected = true;
        s.ever_ready = true;
        if s.ready_since.is_none() {
            s.ready_since = Some(now);
        }
        s.last_down_at = None;
        s.login_error = None;
        s.last_error = None;
    }

    pub async fn mark_packet(&self) {
        self.inner.write().await.last_packet_at = Some(now_ms());
    }

    pub async fn mark_reconnecting(&self) {
        let now = now_ms();
        let mut s = self.inner.write().await;
        s.state = "reconnecting".to_string();
        s.connected = false;
        s.ready_since = None;
        if s.last_down_at.is_none() {
            s.last_down_at = Some(now);
        }
    }

    pub async fn mark_disconnected(&self, code: u16, reason: String) {
        let now = now_ms();
        let mut s = self.inner.write().await;
        s.state = "disconnected".to_string();
        s.connected = false;
        s.last_disconnect = Some(DisconnectInfo { code, reason, at: now });
        s.ready_since = None;
        if s.last_down_at.is_none() {
            s.last_down_at = Some(now);
        }
    }

    pub async fn mark_error(&self, err: String) {
        let now = now_ms();
        let mut s = self.inner.write().await;
        s.last_error = Some(err);
        s.connected = false;
        s.ready_since = None;
        if s.last_down_at.is_none() {
            s.last_down_at = Some(now);
        }
    }

    pub async fn mark_invalidated(&self) {
        let now = now_ms();
        let mut s = self.inner.write().await;
        s.invalidated = true;
        s.state = "disconnected".to_string();
        s.connected = false;
        s.ready_since = None;
        if s.last_down_at.is_none() {
            s.last_down_at = Some(now);
        }
    }

    pub async fn mark_login_failed(&self, err: String) {
        let mut s = self.inner.write().await;
        s.login_error = Some(err);
        s.state = "disconnected".to_string();
        s.connected = false;
    }

    /// The unauthenticated view: liveness only, no guild IDs or error strings.
    pub async fn public_snapshot(&self) -> GatewayHealthSnapshot {
        let now = now_ms();
        let s = self.inner.read().await;
        let guilds_cached = s.cache.as_ref().map(|c| c.guilds().len()).unwrap_or(0);
        GatewayHealthSnapshot {
            state: s.state.clone(),
            connected: s.connected,
            ever_ready: s.ever_ready,
            ready_since: if s.connected { s.ready_since } else { None },
            down_since: if s.connected {
                None
            } else {
                Some(s.last_down_at.unwrap_or(s.boot_at))
            },
            uptime_ms: (now - s.boot_at).max(0),
            invalidated: s.invalidated,
            guilds_cached,
        }
    }

    pub async fn snapshot(&self) -> GatewayStatusSnapshot {
        let now = now_ms();
        let s = self.inner.read().await;
        let guilds_cached = s.cache.as_ref().map(|c| c.guilds().len()).unwrap_or(0);
        let monitored_guilds = s
            .monitored_guild_ids
            .iter()
            .map(|id| {
                let present = id
                    .parse::<u64>()
                    .ok()
                    .and_then(|gid| s.cache.as_ref().map(|c| c.guild(GuildId::new(gid)).is_some()))
                    .unwrap_or(false);
                MonitoredGuildStatus {
                    id: id.clone(),
                    present,
                }
            })
            .collect();

        GatewayStatusSnapshot {
            state: s.state.clone(),
            connected: s.connected,
            ever_ready: s.ever_ready,
            ready_since: if s.connected { s.ready_since } else { None },
            down_since: if s.connected {
                None
            } else {
                Some(s.last_down_at.unwrap_or(s.boot_at))
            },
            last_packet_at: s.last_packet_at,
            last_packet_ago_ms: s.last_packet_at.map(|ts| (now - ts).max(0)),
            uptime_ms: (now - s.boot_at).max(0),
            invalidated: s.invalidated,
            login_error: s.login_error.clone(),
            last_disconnect: s.last_disconnect.clone(),
            last_error: s.last_error.clone(),
            guilds_cached,
            monitored_guilds,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The unauthenticated view must not carry the monitored guild IDs or the
    /// gateway/login error strings: `/discord/status` is reachable by anyone who
    /// can reach the dashboard.
    #[tokio::test]
    async fn public_snapshot_withholds_infrastructure_details() {
        let health = GatewayHealthTracker::new(vec!["123456789012345678".to_string()]);
        health
            .mark_login_failed("Invalid token for guild 123456789012345678".to_string())
            .await;

        let public = serde_json::to_value(health.public_snapshot().await).expect("serialize");
        let map = public.as_object().expect("object");

        assert!(!map.contains_key("monitoredGuilds"), "guild IDs must not be public");
        assert!(!map.contains_key("loginError"), "login error must not be public");
        assert!(!map.contains_key("lastError"), "gateway error must not be public");
        assert!(
            !map.contains_key("lastDisconnect"),
            "disconnect reason must not be public"
        );
        assert!(
            !public.to_string().contains("123456789012345678"),
            "no field may leak a monitored guild ID"
        );
        // Liveness is still reported.
        assert!(map.contains_key("connected"));
        assert!(map.contains_key("state"));
    }

    /// The authenticated snapshot keeps everything an operator needs.
    #[tokio::test]
    async fn full_snapshot_keeps_operator_details() {
        let health = GatewayHealthTracker::new(vec!["123456789012345678".to_string()]);
        health.mark_login_failed("token rejected".to_string()).await;

        let full = serde_json::to_value(health.snapshot().await).expect("serialize");
        let map = full.as_object().expect("object");

        assert!(map.contains_key("monitoredGuilds"));
        assert_eq!(map.get("loginError").and_then(|v| v.as_str()), Some("token rejected"));
    }
}
