use laravel::inertia::{self, Props, props};
use laravel::prelude::*;
use serde_json::json;

use crate::support::i18n::{LOCALE_COOKIE, Locale};

pub struct HandleInertiaRequests;

impl inertia::Middleware for HandleInertiaRequests {
    async fn share(&self, request: &Request) -> laravel::Result<Props> {
        let reverb = json!({
            "key": std::env::var("REVERB_APP_KEY").unwrap_or_default(),
            "host": std::env::var("REVERB_HOST").unwrap_or_else(|_| "localhost".to_string()),
            "port": std::env::var("REVERB_PORT")
                .ok()
                .and_then(|v| v.parse::<u16>().ok())
                .unwrap_or(8080),
            "scheme": std::env::var("REVERB_SCHEME").unwrap_or_else(|_| "http".to_string()),
        });

        // `EncryptCookies` runs before this middleware in the web group, so the
        // cookie arrives decrypted. An absent cookie means "no choice yet" —
        // that is the default locale, not a failed read.
        let locale = Locale::from_cookie(request.cookie(LOCALE_COOKIE).as_deref());

        // The switcher renders whatever this build ships, so the list comes
        // from the enum instead of a second hardcoded array that can drift.
        let available_locales: Vec<&str> = Locale::ALL.into_iter().map(Locale::code).collect();

        // The switcher posts a plain form to a `web` route, which is
        // CSRF-protected. Over plain HTTP a browser sends no `Sec-Fetch-Site`,
        // so the token fallback is what lets the form through.
        let csrf_token = request.session().map(|session| session.token()).unwrap_or_default();

        Ok(props! {
            appName => "GMW — Guild Moderation Watcher",
            reverb => reverb,
            locale => locale.code(),
            availableLocales => available_locales,
            csrfToken => csrf_token,
        })
    }

    fn error_page(&self) -> Option<&str> {
        Some("Error")
    }
}
