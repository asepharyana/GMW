use laravel::prelude::*;

use crate::http::handlers::{chatbot, config, dashboard, health, messages, moderation, ui_state, user_summary};
use crate::http::middleware::mutation_guard::require_mutation_token;

pub fn routes(route: &mut Router) {
    route.get("/version", async || {
        Json(serde_json::json!({ "laravel": laravel::VERSION }))
    });

    // Infra endpoints
    route.get("/health", health::health);
    route.get("/discord/status", health::discord_status);
    route.get("/metrics", health::metrics);

    // Dashboard
    route.get("/v1/dashboard/stats", dashboard::stats);
    route.get("/v1/dashboard/activity", dashboard::activity);
    route.get("/v1/dashboard/leaderboards", dashboard::leaderboards);
    route.get("/v1/dashboard/insights", dashboard::insights);

    // Messages
    route.get("/v1/messages/guilds", messages::guilds);
    route.get("/v1/messages/channels", messages::channels);
    route.get("/v1/messages", messages::list);
    route.get("/v1/messages/{id}/card", messages::card);
    route.get("/v1/messages/{id}", messages::show);

    // Moderation
    route.get("/v1/moderation/stats", moderation::stats);
    route.get("/v1/moderation/verdicts", moderation::verdicts);
    route.get("/v1/moderation/actions", moderation::actions);
    route.get("/v1/moderation/trends", moderation::trends);
    route.get("/v1/moderation/categories", moderation::categories);
    route.get("/v1/moderation/coverage", moderation::coverage);
    route.get("/v1/moderation/queue", moderation::queue);

    // Chatbot
    route.post("/v1/chatbot/send", chatbot::send);
    route.get("/v1/chatbot/history", chatbot::history);
    route.delete("/v1/chatbot/history", chatbot::clear);

    // User Summary
    route.get("/v1/user-summary", user_summary::list);
    route.get("/v1/user-summary/status", user_summary::status);

    // Public Config
    route.get("/v1/config", config::get_public_config);

    // UI State (writes guarded by x-mutation-token)
    route.get("/v1/ui-state", ui_state::get_state);
    route
        .post("/v1/ui-state", ui_state::update_state)
        .middleware(require_mutation_token);
}
