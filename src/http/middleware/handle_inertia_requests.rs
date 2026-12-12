use laravel::inertia::{self, Props, props};
use laravel::prelude::*;
use serde_json::json;

pub struct HandleInertiaRequests;

impl inertia::Middleware for HandleInertiaRequests {
    async fn share(&self, _request: &Request) -> laravel::Result<Props> {
        let reverb = json!({
            "key": std::env::var("REVERB_APP_KEY").unwrap_or_default(),
            "host": std::env::var("REVERB_HOST").unwrap_or_else(|_| "localhost".to_string()),
            "port": std::env::var("REVERB_PORT")
                .ok()
                .and_then(|v| v.parse::<u16>().ok())
                .unwrap_or(8080),
            "scheme": std::env::var("REVERB_SCHEME").unwrap_or_else(|_| "http".to_string()),
        });

        Ok(props! {
            appName => "GMW — Guild Moderation Watcher",
            reverb => reverb,
        })
    }

    fn error_page(&self) -> Option<&str> {
        Some("Error")
    }
}
