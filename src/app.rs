use laravel::Application;
use laravel::foundation::{self, ApplicationBuilder};
use laravel::inertia;
use laravel::prelude::*;

use crate::ai::client::AiClient;
use crate::ai::summary;
use crate::config::gmw::GmwConfig;
use crate::discord::{self, DiscordState};
use crate::http::middleware::handle_inertia_requests::HandleInertiaRequests;
use crate::http::middleware::no_store::no_store;
use crate::jobs::monitor::{self, DigestState};
use crate::jobs::retention;
use crate::moderation::enforcer::{self, EnforcerState};
use crate::moderation::notifier::{self, VerdictNotifierState};
use crate::moderation::worker::{self, ModerationWorkerState};
use crate::routes;
use crate::support::crypto::{DataCipher, run_encryption_backfill};

laravel::db::migrations!(fn migrations = "database/migrations");

pub fn configure() -> ApplicationBuilder {
    Application::configure()
        .with_migrations(migrations())
        .with_services(|services| {
            let gmw_cfg = services
                .config()
                .section::<crate::config::gmw::GmwEnvSection>()
                .config
                .clone()
                .expect("GmwEnvSection must load GmwConfig");
            let data_cipher =
                DataCipher::from_env_str(gmw_cfg.data_encryption_key.as_deref()).expect("invalid DATA_ENCRYPTION_KEY");
            let discord_state = DiscordState::new(gmw_cfg.effective_monitor_guild_ids.clone());
            let ai_client = AiClient::from_config(&gmw_cfg);
            let worker_state = ModerationWorkerState::new();
            let enforcer_state = EnforcerState::new(gmw_cfg.auto_nickname_reset_cooldown_ms);
            let notifier_state = VerdictNotifierState::new();
            let digest_state = DigestState::new();

            services.instance(gmw_cfg);
            services.instance(data_cipher);
            services.instance(discord_state);
            services.instance(ai_client);
            services.instance(worker_state);
            services.instance(enforcer_state);
            services.instance(notifier_state);
            services.instance(digest_state);
        })
        .with_routing(|routing, _| {
            routing
                .web(routes::web::routes)
                .api(routes::api::routes)
                .channels(routes::channels::routes)
                .health("/up");
        })
        .with_middleware(|middleware, _| {
            middleware
                .trust_proxies(["127.0.0.1", "::1"])
                .trust_hosts([
                    "gmw.asepharyana.my.id",
                    "imphnen.asepharyana.my.id",
                    "127.0.0.1",
                    "localhost",
                ])
                .web(|web| {
                    web.append(inertia::middleware(HandleInertiaRequests));
                })
                .api(|api| {
                    api.append(no_store);
                });
        })
        .with_ticks(|ticks, _| {
            ticks
                .every(2.seconds(), tick_moderation_worker)
                .name("moderation-worker")
                .when(|host| host.is_server());

            ticks
                .every(5.seconds(), tick_enforcer)
                .name("auto-delete-enforcer")
                .when(|host| host.is_server());

            ticks
                .every(3.seconds(), tick_verdict_notifier)
                .name("verdict-notifier")
                .when(|host| host.is_server());

            ticks
                .every(10.seconds(), tick_queue_status)
                .name("queue-status")
                .when(|host| host.is_server());

            ticks
                .every(60.minutes(), tick_user_summarizer)
                .name("user-summarizer")
                .when(|host| host.is_server());

            ticks
                .every(24.hours(), tick_retention_cleanup)
                .name("retention-cleanup")
                .when(|host| host.is_server());

            ticks
                .every(60.minutes(), tick_weekly_digest)
                .name("weekly-digest")
                .when(|host| host.is_server());
        })
        .booted(|app| async move {
            let is_server = foundation::host().is_some_and(|h| h.is_server())
                || std::env::args().nth(1).is_none_or(|a| a == "serve");
            if is_server {
                let gmw_cfg = (*app.resolve::<GmwConfig>().await?).clone();
                let data_cipher = (*app.resolve::<DataCipher>().await?).clone();
                let discord_state = (*app.resolve::<DiscordState>().await?).clone();
                let laravel_ctx = laravel::context::Context::current().expect("booted runs in application context");
                let backfill_cipher = data_cipher.clone();
                laravel::task::spawn(async move {
                    run_encryption_backfill(backfill_cipher).await;
                });
                laravel::task::spawn(async move {
                    discord::start_discord_client(laravel_ctx, gmw_cfg, data_cipher, discord_state).await;
                });
            }
            Ok(())
        })
}

pub fn create() -> Application {
    configure().create()
}

async fn tick_moderation_worker(
    cfg: Inject<GmwConfig>,
    ai: Inject<AiClient>,
    cipher: Inject<DataCipher>,
    state: Inject<ModerationWorkerState>,
) -> laravel::Result<()> {
    if let Err(err) = worker::run_once(&cfg, &ai, &cipher, &state).await {
        tracing::error!(%err, "Moderation worker tick failed");
    }
    Ok(())
}

async fn tick_enforcer(
    cfg: Inject<GmwConfig>,
    ai: Inject<AiClient>,
    cipher: Inject<DataCipher>,
    discord: Inject<DiscordState>,
    enforcer: Inject<EnforcerState>,
) -> laravel::Result<()> {
    if let Err(err) = enforcer::run_once(&cfg, &ai, &cipher, &discord, &enforcer).await {
        tracing::error!(%err, "Auto-delete enforcer tick failed");
    }
    Ok(())
}

async fn tick_verdict_notifier(state: Inject<VerdictNotifierState>) -> laravel::Result<()> {
    if let Err(err) = notifier::run_once(&state).await {
        tracing::warn!(%err, "Verdict notifier tick failed");
    }
    Ok(())
}

async fn tick_queue_status() -> laravel::Result<()> {
    if let Err(err) = monitor::publish_queue_status().await {
        tracing::warn!(%err, "Queue status tick failed");
    }
    Ok(())
}

async fn tick_user_summarizer(cfg: Inject<GmwConfig>, ai: Inject<AiClient>) -> laravel::Result<()> {
    if let Err(err) = summary::run_once(&cfg, &ai).await {
        tracing::warn!(%err, "User summarizer tick failed");
    }
    Ok(())
}

async fn tick_retention_cleanup(cfg: Inject<GmwConfig>) -> laravel::Result<()> {
    if let Err(err) = retention::run_retention_cleanup(&cfg).await {
        tracing::warn!(%err, "Retention cleanup tick failed");
    }
    Ok(())
}

async fn tick_weekly_digest(cfg: Inject<GmwConfig>, state: Inject<DigestState>) -> laravel::Result<()> {
    if let Err(err) = monitor::run_weekly_digest(&cfg, &state).await {
        tracing::warn!(%err, "Weekly digest tick failed");
    }
    Ok(())
}
