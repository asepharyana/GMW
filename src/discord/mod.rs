pub mod capture;
pub mod components_v2;
pub mod handler;
pub mod health;
pub mod metadata;
pub mod welcome;

use std::sync::Arc;

use laravel::context::Context as LaravelContext;
use serenity::Client;
use serenity::all::{GatewayIntents, UserId};
use serenity::cache::Cache;
use serenity::gateway::ShardManager;
use serenity::http::Http;
use tokio::sync::RwLock;

use crate::config::gmw::GmwConfig;
use crate::discord::handler::{GmwDiscordHandler, PacketTracker};
use crate::discord::health::GatewayHealthTracker;
use crate::support::crypto::DataCipher;

#[derive(Clone)]
pub struct DiscordRuntime {
    pub http: Arc<Http>,
    pub shard_manager: Arc<ShardManager>,
}

#[derive(Clone)]
pub struct DiscordState {
    pub health: GatewayHealthTracker,
    pub runtime: Arc<RwLock<Option<DiscordRuntime>>>,
    pub cache: Arc<RwLock<Option<Arc<Cache>>>>,
    pub bot_user_id: Arc<RwLock<Option<UserId>>>,
}

impl DiscordState {
    pub fn new(monitored_guild_ids: Vec<String>) -> Self {
        Self {
            health: GatewayHealthTracker::new(monitored_guild_ids),
            runtime: Arc::new(RwLock::new(None)),
            cache: Arc::new(RwLock::new(None)),
            bot_user_id: Arc::new(RwLock::new(None)),
        }
    }

    pub async fn set_ready_info(&self, cache: Arc<Cache>, user_id: UserId) {
        *self.cache.write().await = Some(cache);
        *self.bot_user_id.write().await = Some(user_id);
    }

    pub async fn shutdown(&self) {
        if let Some(rt) = self.runtime.read().await.as_ref() {
            rt.shard_manager.shutdown_all().await;
        }
    }
}

pub async fn start_discord_client(
    laravel_ctx: LaravelContext,
    cfg: GmwConfig,
    cipher: DataCipher,
    state: DiscordState,
) {
    let Some(token) = cfg.discord_token.clone() else {
        let msg = "DISCORD_TOKEN is missing; Discord capture disabled (dashboard stays up)".to_string();
        tracing::error!("{msg}");
        state.health.mark_login_failed(msg).await;
        return;
    };

    let intents = GatewayIntents::GUILDS
        | GatewayIntents::GUILD_MESSAGES
        | GatewayIntents::MESSAGE_CONTENT
        | GatewayIntents::GUILD_MEMBERS
        | GatewayIntents::GUILD_MESSAGE_REACTIONS;

    let handler = GmwDiscordHandler {
        laravel_ctx,
        config: cfg,
        cipher,
        state: state.clone(),
    };

    let mut client = match Client::builder(&token, intents)
        .event_handler(handler)
        .raw_event_handler(PacketTracker {
            health: state.health.clone(),
        })
        .await
    {
        Ok(c) => c,
        Err(err) => {
            let msg = format!("Failed to build Discord client: {err}");
            tracing::error!("{msg}");
            state.health.mark_login_failed(msg).await;
            return;
        }
    };

    {
        let mut guard = state.runtime.write().await;
        *guard = Some(DiscordRuntime {
            http: Arc::clone(&client.http),
            shard_manager: Arc::clone(&client.shard_manager),
        });
    }

    if let Err(err) = client.start().await {
        let msg = format!("Discord client exited with error: {err}");
        tracing::error!("{msg}");
        state.health.mark_error(msg).await;
    }
}
