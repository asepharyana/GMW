use laravel::prelude::*;
use serde_json::{Value, json};

use crate::config::gmw::GmwConfig;
use crate::moderation::policy::POLICY_VERSION;

pub async fn get_public_config(cfg: Inject<GmwConfig>) -> Json<Value> {
    Json(json!({
        "nodeEnv": cfg.node_env,
        "logLevel": cfg.log_level,
        "effectiveMonitorGuildIds": cfg.effective_monitor_guild_ids,
        "autoDeleteMinConfidence": cfg.auto_delete_min_confidence,
        "userSummaryEnabled": cfg.user_summary_enabled,
        "policyVersion": POLICY_VERSION,
    }))
}
