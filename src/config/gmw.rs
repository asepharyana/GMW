use std::collections::HashSet;

use laravel::config::{Env, Section};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("{0}")]
    Invalid(String),
}

#[derive(Debug, Clone)]
pub struct GmwConfig {
    // Discord
    pub discord_token: Option<String>,
    pub monitor_guild_ids: Vec<String>,
    pub monitor_guild_id: Option<String>,
    pub text_guild_id: Option<String>,
    pub text_channel_id: Option<String>,
    pub effective_text_guild_id: Option<String>,
    pub effective_monitor_guild_ids: Vec<String>,
    pub excluded_channel_ids: HashSet<String>,
    pub excluded_thread_ids: HashSet<String>,
    pub bot_excluded_channel_ids: HashSet<String>,
    pub ai_skip_analysis_user_ids: HashSet<String>,
    pub ai_skip_analysis_channel_ids: HashSet<String>,
    pub ai_skip_analysis_thread_ids: HashSet<String>,

    // Welcome
    pub welcome_channel_id: Option<String>,
    pub welcome_rules_channel_id: String,
    pub welcome_secondary_channel_id: String,
    pub welcome_message_template: String,
    pub goodbye_channel_id: Option<String>,
    pub goodbye_leave_message_template: String,
    pub goodbye_kick_message_template: String,
    pub goodbye_ban_message_template: String,

    // Server & Auth
    pub node_env: String,
    pub log_level: String,
    pub webserver_host: String,
    pub webserver_port: u16,
    pub mutation_token: String,
    pub data_encryption_key: Option<String>,
    pub webhook_urls: Vec<String>,

    // Attachments
    pub tele_upload_url: String,
    pub attachment_upload_timeout_ms: u64,
    pub attachment_max_size_mb: u64,
    pub attachment_retry_attempts: u32,

    // AI Analysis
    pub ai_llm_api_key: Option<String>,
    pub ai_llm_base_url: String,
    pub ai_llm_model: String,
    pub ai_llm_vision_model: String,
    pub ai_llm_vision_base_url: Option<String>,
    pub ai_llm_vision_api_key: Option<String>,
    pub ai_llm_disable_thinking: bool,
    pub ai_llm_media_max_concurrent: usize,
    pub ai_llm_max_completion_tokens: u32,
    pub ai_llm_vision_analysis_timeout_ms: u64,
    pub ai_link_fetch_timeout_ms: u64,

    // Moderation worker
    pub ai_analysis_max_batch_size: usize,
    pub ai_analysis_processing_timeout_ms: u64,
    pub ai_analysis_llm_timeout_ms: u64,
    pub ai_analysis_poll_interval_ms: u64,
    pub ai_analysis_max_attempts: u32,
    pub ai_analysis_retry_backoff_ms: u64,
    pub ai_moderation_context_window: usize,
    pub ai_moderation_max_context_tokens: usize,

    // Auto Delete & Nickname Reset
    pub auto_delete_flagged_delay_ms: u64,
    pub auto_delete_min_confidence: f64,
    pub auto_delete_allowed_categories: HashSet<String>,
    pub auto_delete_excluded_channel_ids: HashSet<String>,
    pub auto_delete_excluded_user_ids: HashSet<String>,
    pub auto_delete_exempt_role_ids: HashSet<String>,
    pub auto_delete_log_channel_id: Option<String>,
    pub auto_nickname_reset_cooldown_ms: u64,

    // Retention
    pub retention_messages_days: u64,
    pub retention_attachments_days: u64,
    pub retention_summaries_days: u64,
    pub retention_cleanup_interval_ms: u64,

    // User daily summaries
    pub user_summary_enabled: bool,
    pub user_summary_interval_ms: u64,
    pub user_summary_concurrency: usize,
    pub user_summary_timeout_ms: u64,
    pub user_summary_max_tokens: u32,
    pub user_summary_max_backfill_days: u64,
}

pub fn load_gmw_config(env: &Env) -> GmwConfig {
    GmwConfig::from_env_lookup(|key| env.get::<String>(key)).expect("invalid GMW configuration")
}

fn load_gmw_opt(env: &Env) -> Option<GmwConfig> {
    Some(load_gmw_config(env))
}

#[derive(Clone, Section)]
pub struct GmwEnvSection {
    #[env(with = load_gmw_opt)]
    pub config: Option<GmwConfig>,
}

impl GmwConfig {
    pub fn from_env_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let opt_non_empty = |k: &str| {
            get(k)
                .map(|v| v.trim().trim_matches('"').trim_matches('\'').to_string())
                .filter(|v| !v.is_empty())
        };
        let str_or = |k: &str, default: &str| opt_non_empty(k).unwrap_or_else(|| default.to_string());
        let split_vec = |k: &str, default: &str| -> Vec<String> {
            str_or(k, default)
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        };
        let split_set = |k: &str, default: &str| -> HashSet<String> { split_vec(k, default).into_iter().collect() };
        let parse_u64 = |k: &str, default: u64| -> Result<u64, ConfigError> {
            match opt_non_empty(k) {
                Some(v) => v
                    .parse::<u64>()
                    .map_err(|_| ConfigError::Invalid(format!("{k} must be an integer, got '{v}'"))),
                None => Ok(default),
            }
        };
        let parse_usize = |k: &str, default: usize| -> Result<usize, ConfigError> {
            match opt_non_empty(k) {
                Some(v) => v
                    .parse::<usize>()
                    .map_err(|_| ConfigError::Invalid(format!("{k} must be an integer, got '{v}'"))),
                None => Ok(default),
            }
        };
        let parse_u32 = |k: &str, default: u32| -> Result<u32, ConfigError> {
            match opt_non_empty(k) {
                Some(v) => v
                    .parse::<u32>()
                    .map_err(|_| ConfigError::Invalid(format!("{k} must be an integer, got '{v}'"))),
                None => Ok(default),
            }
        };
        let parse_f64 = |k: &str, default: f64| -> Result<f64, ConfigError> {
            match opt_non_empty(k) {
                Some(v) => v
                    .parse::<f64>()
                    .map_err(|_| ConfigError::Invalid(format!("{k} must be a number, got '{v}'"))),
                None => Ok(default),
            }
        };
        let parse_bool = |k: &str, default: bool| -> bool {
            match opt_non_empty(k) {
                Some(v) => match v.trim().to_ascii_lowercase().as_str() {
                    "true" | "1" | "yes" | "on" => true,
                    "false" | "0" | "no" | "off" => false,
                    // An unrecognised value is a configuration mistake, and
                    // silently reading it as `false` turns a feature off without
                    // saying so. Fall back to the default and make the typo loud.
                    other => {
                        tracing::warn!(
                            key = k,
                            value = other,
                            default,
                            "unrecognised boolean value; using the default"
                        );
                        default
                    }
                },
                None => default,
            }
        };

        let node_env = str_or("NODE_ENV", &str_or("APP_ENV", "development"));
        let mutation_token = str_or("MUTATION_TOKEN", "");
        if node_env == "production" && mutation_token.trim().len() < 16 {
            return Err(ConfigError::Invalid(
                "MUTATION_TOKEN is required in production and must be at least 16 characters.".into(),
            ));
        }
        // Production must encrypt at rest. Without a key, `DataCipher` silently
        // stores message content, verdict reasons and evidence as plaintext, so
        // the privacy promise the schema and docs make is broken while the app
        // still boots and looks healthy. Fail closed in production the same way
        // a missing `MUTATION_TOKEN` does; development and test may run without
        // a key on purpose (see `DataCipher::disabled`).
        let data_encryption_key = opt_non_empty("DATA_ENCRYPTION_KEY");
        if node_env == "production" && data_encryption_key.is_none() {
            return Err(ConfigError::Invalid(
                "DATA_ENCRYPTION_KEY is required in production so stored message data is encrypted at rest.".into(),
            ));
        }
        // Moderation is the product. Without a credential the worker tick
        // returns early and the queue fills while the app still answers
        // `/api/health` healthy — indistinguishable from a quiet guild. Fail
        // closed in production like the two secrets above.
        let ai_llm_api_key = opt_non_empty("AI_LLM_API_KEY");
        if node_env == "production" && ai_llm_api_key.is_none() {
            return Err(ConfigError::Invalid(
                "AI_LLM_API_KEY is required in production: without it the moderation queue is never judged.".into(),
            ));
        }

        let monitor_guild_ids = split_vec("MONITOR_GUILD_IDS", "");
        let monitor_guild_id = opt_non_empty("MONITOR_GUILD_ID");
        let text_guild_id = opt_non_empty("TEXT_GUILD_ID");
        let effective_text_guild_id = text_guild_id.clone().or_else(|| monitor_guild_id.clone());
        let effective_monitor_guild_ids = if !monitor_guild_ids.is_empty() {
            monitor_guild_ids.clone()
        } else if let Some(ref id) = monitor_guild_id {
            vec![id.clone()]
        } else {
            Vec::new()
        };

        let ai_analysis_max_batch_size = parse_usize("AI_ANALYSIS_MAX_BATCH_SIZE", 25)?.max(1);
        let ai_llm_media_max_concurrent = parse_usize("AI_LLM_MEDIA_MAX_CONCURRENT", 4)?.max(1);
        let ai_llm_vision_analysis_timeout_ms = parse_u64("AI_LLM_VISION_ANALYSIS_TIMEOUT_MS", 120_000)?;
        let ai_analysis_llm_timeout_ms = parse_u64("AI_ANALYSIS_LLM_TIMEOUT_MS", 90_000)?;
        let ai_analysis_processing_timeout_ms = parse_u64("AI_ANALYSIS_PROCESSING_TIMEOUT_MS", 1_500_000)?;

        let waves = ai_analysis_max_batch_size.div_ceil(ai_llm_media_max_concurrent) as u64;
        let worst_case = waves * ai_llm_vision_analysis_timeout_ms + ai_analysis_llm_timeout_ms;
        if ai_analysis_processing_timeout_ms <= worst_case {
            return Err(ConfigError::Invalid(format!(
                "AI_ANALYSIS_PROCESSING_TIMEOUT_MS ({ai_analysis_processing_timeout_ms}ms) must be greater than worst-case batch time ({worst_case}ms)"
            )));
        }

        let ai_llm_model = str_or("AI_LLM_MODEL", "text");
        let ai_llm_vision_model = opt_non_empty("AI_LLM_VISION_MODEL").unwrap_or_else(|| ai_llm_model.clone());
        let ai_moderation_context_window = parse_usize("AI_MODERATION_CONTEXT_WINDOW", 10)?.min(50);
        let ai_moderation_max_context_tokens =
            parse_usize("AI_MODERATION_MAX_CONTEXT_TOKENS", 10_000)?.clamp(1_000, 10_000);
        let auto_delete_min_confidence = parse_f64("AUTO_DELETE_MIN_CONFIDENCE", 0.5)?.clamp(0.0, 1.0);
        let webserver_port = parse_u64("WEBSERVER_PORT", 4001)? as u16;

        Ok(Self {
            discord_token: opt_non_empty("DISCORD_TOKEN"),
            monitor_guild_ids,
            monitor_guild_id,
            text_guild_id,
            text_channel_id: opt_non_empty("TEXT_CHANNEL_ID"),
            effective_text_guild_id,
            effective_monitor_guild_ids,
            excluded_channel_ids: split_set("EXCLUDED_CHANNEL_IDS", ""),
            excluded_thread_ids: split_set("EXCLUDED_THREAD_IDS", ""),
            bot_excluded_channel_ids: split_set("BOT_EXCLUDED_CHANNEL_IDS", "1206269771340058694,1318544753821880362"),
            ai_skip_analysis_user_ids: split_set("AI_SKIP_ANALYSIS_USER_IDS", "411916947773587456"),
            ai_skip_analysis_channel_ids: split_set("AI_SKIP_ANALYSIS_CHANNEL_IDS", ""),
            ai_skip_analysis_thread_ids: split_set("AI_SKIP_ANALYSIS_THREAD_IDS", ""),
            welcome_channel_id: opt_non_empty("WELCOME_CHANNEL_ID"),
            welcome_rules_channel_id: str_or("WELCOME_RULES_CHANNEL_ID", "1206214656625217567"),
            welcome_secondary_channel_id: str_or("WELCOME_SECONDARY_CHANNEL_ID", "1206572753545601114"),
            welcome_message_template: str_or(
                "WELCOME_MESSAGE_TEMPLATE",
                "Selamat datang di server discord enggan ngoding {mention}!\nJangan lupa baca <#{rules_channel}> dan <#{secondary_channel}> dulu ya...!\nSeberapa enggan lo ngoding?",
            ),
            goodbye_channel_id: opt_non_empty("GOODBYE_CHANNEL_ID"),
            goodbye_leave_message_template: str_or(
                "GOODBYE_LEAVE_MESSAGE_TEMPLATE",
                "Selamat tinggal {mention}! Terima kasih sudah mampir di server discord enggan ngoding.",
            ),
            goodbye_kick_message_template: str_or(
                "GOODBYE_KICK_MESSAGE_TEMPLATE",
                "{mention} telah di-kick dari server discord enggan ngoding.",
            ),
            goodbye_ban_message_template: str_or(
                "GOODBYE_BAN_MESSAGE_TEMPLATE",
                "{mention} telah di-ban dari server discord enggan ngoding.",
            ),
            node_env,
            log_level: str_or("LOG_LEVEL", "info"),
            webserver_host: str_or("WEBSERVER_HOST", "127.0.0.1"),
            webserver_port,
            mutation_token,
            data_encryption_key,
            webhook_urls: split_vec("WEBHOOK_URLS", ""),
            tele_upload_url: str_or("TELE_UPLOAD_URL", "https://upload.asepharyana.my.id/api/upload"),
            attachment_upload_timeout_ms: parse_u64("ATTACHMENT_UPLOAD_TIMEOUT_MS", 30_000)?,
            attachment_max_size_mb: parse_u64("ATTACHMENT_MAX_SIZE_MB", 100)?,
            attachment_retry_attempts: parse_u32("ATTACHMENT_RETRY_ATTEMPTS", 3)?,
            ai_llm_api_key,
            ai_llm_base_url: str_or("AI_LLM_BASE_URL", "http://127.0.0.1:4014/v1"),
            ai_llm_model,
            ai_llm_vision_model,
            ai_llm_vision_base_url: opt_non_empty("AI_LLM_VISION_BASE_URL"),
            ai_llm_vision_api_key: opt_non_empty("AI_LLM_VISION_API_KEY"),
            ai_llm_disable_thinking: parse_bool("AI_LLM_DISABLE_THINKING", true),
            ai_llm_media_max_concurrent,
            ai_llm_max_completion_tokens: parse_u32("AI_LLM_MAX_COMPLETION_TOKENS", 16384)?,
            ai_llm_vision_analysis_timeout_ms,
            ai_link_fetch_timeout_ms: parse_u64("AI_LINK_FETCH_TIMEOUT_MS", 8_000)?,
            ai_analysis_max_batch_size,
            ai_analysis_processing_timeout_ms,
            ai_analysis_llm_timeout_ms,
            ai_analysis_poll_interval_ms: parse_u64("AI_ANALYSIS_POLL_INTERVAL_MS", 2_000)?,
            ai_analysis_max_attempts: parse_u32("AI_ANALYSIS_MAX_ATTEMPTS", 5)?,
            ai_analysis_retry_backoff_ms: parse_u64("AI_ANALYSIS_RETRY_BACKOFF_MS", 15_000)?,
            ai_moderation_context_window,
            ai_moderation_max_context_tokens,
            auto_delete_flagged_delay_ms: parse_u64("AUTO_DELETE_FLAGGED_DELAY_MS", 0)?,
            auto_delete_min_confidence,
            auto_delete_allowed_categories: split_set("AUTO_DELETE_ALLOWED_CATEGORIES", ""),
            auto_delete_excluded_channel_ids: split_set("AUTO_DELETE_EXCLUDED_CHANNEL_IDS", ""),
            auto_delete_excluded_user_ids: split_set("AUTO_DELETE_EXCLUDED_USER_IDS", ""),
            auto_delete_exempt_role_ids: split_set(
                "AUTO_DELETE_EXEMPT_ROLE_IDS",
                "1504423881849442354,1265133714829086801,1206223343905148959",
            ),
            auto_delete_log_channel_id: opt_non_empty("AUTO_DELETE_LOG_CHANNEL_ID"),
            auto_nickname_reset_cooldown_ms: parse_u64("AUTO_NICKNAME_RESET_COOLDOWN_MS", 10 * 60 * 1000)?,
            retention_messages_days: parse_u64("RETENTION_MESSAGES_DAYS", 0)?,
            retention_attachments_days: parse_u64("RETENTION_ATTACHMENTS_DAYS", 0)?,
            retention_summaries_days: parse_u64("RETENTION_SUMMARIES_DAYS", 0)?,
            retention_cleanup_interval_ms: parse_u64("RETENTION_CLEANUP_INTERVAL_MS", 24 * 60 * 60 * 1000)?,
            user_summary_enabled: parse_bool("USER_SUMMARY_ENABLED", true),
            user_summary_interval_ms: parse_u64("USER_SUMMARY_INTERVAL_MS", 60 * 60 * 1000)?,
            user_summary_concurrency: parse_usize("USER_SUMMARY_CONCURRENCY", 3)?.max(1),
            user_summary_timeout_ms: parse_u64("USER_SUMMARY_TIMEOUT_MS", 60_000)?,
            user_summary_max_tokens: parse_u32("USER_SUMMARY_MAX_TOKENS", 400)?,
            user_summary_max_backfill_days: parse_u64("USER_SUMMARY_MAX_BACKFILL_DAYS", 7)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_env() -> std::collections::HashMap<&'static str, &'static str> {
        std::collections::HashMap::from([
            ("MONITOR_GUILD_ID", "123456"),
            ("AI_ANALYSIS_MAX_BATCH_SIZE", "25"),
            ("AI_LLM_MEDIA_MAX_CONCURRENT", "4"),
            ("AI_LLM_VISION_ANALYSIS_TIMEOUT_MS", "120000"),
            ("AI_ANALYSIS_LLM_TIMEOUT_MS", "90000"),
        ])
    }

    fn cfg_with(key: &'static str, value: &'static str) -> GmwConfig {
        let mut env = base_env();
        env.insert(key, value);
        GmwConfig::from_env_lookup(|k| env.get(k).map(|v| (*v).to_string())).expect("config should parse")
    }

    /// `parse_bool` used to be `v == "true"`, so every other spelling of yes was
    /// read as `false` and silently switched the feature off.
    #[test]
    fn parse_bool_accepts_the_usual_spellings_of_true() {
        for value in ["true", "TRUE", "True", "1", "yes", "on", " true "] {
            let cfg = cfg_with("USER_SUMMARY_ENABLED", value);
            assert!(
                cfg.user_summary_enabled,
                "{value:?} must be read as true, not silently as false"
            );
        }
    }

    #[test]
    fn parse_bool_accepts_the_usual_spellings_of_false() {
        for value in ["false", "FALSE", "0", "no", "off"] {
            let cfg = cfg_with("USER_SUMMARY_ENABLED", value);
            assert!(!cfg.user_summary_enabled, "{value:?} must be read as false");
        }
    }

    /// A typo must not silently disable the feature: the default is used.
    #[test]
    fn parse_bool_falls_back_to_the_default_on_an_unknown_value() {
        let cfg = cfg_with("USER_SUMMARY_ENABLED", "ture");
        assert!(
            cfg.user_summary_enabled,
            "an unrecognised value must use the default (true) rather than acting as false"
        );
    }

    #[test]
    fn moderation_max_context_tokens_defaults_and_clamps_to_10k() {
        let default_cfg = GmwConfig::from_env_lookup(|_| None).expect("default config");
        assert_eq!(default_cfg.ai_moderation_max_context_tokens, 10_000);

        let custom = cfg_with("AI_MODERATION_MAX_CONTEXT_TOKENS", "4096");
        assert_eq!(custom.ai_moderation_max_context_tokens, 4096);

        let over = cfg_with("AI_MODERATION_MAX_CONTEXT_TOKENS", "25000");
        assert_eq!(over.ai_moderation_max_context_tokens, 10_000);

        let under = cfg_with("AI_MODERATION_MAX_CONTEXT_TOKENS", "200");
        assert_eq!(under.ai_moderation_max_context_tokens, 1_000);
    }
}
