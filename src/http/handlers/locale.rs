use laravel::cookie::Cookie;
use laravel::prelude::*;

use crate::support::i18n::{LOCALE_COOKIE, Locale};

/// Where a visitor lands when the request does not name a safe page to return to.
const FALLBACK_PATH: &str = "/dashboard";

#[laravel::input]
#[validate(anyone)]
pub struct LocaleInput {
    #[validate(required)]
    pub locale: String,
    /// The page the visitor was reading, so switching language does not move them.
    pub redirect: Option<String>,
}

/// Accept only a path on this site.
///
/// The client sends the page it is on, so the value is attacker-controlled: a
/// full URL (`https://elsewhere`), a protocol-relative URL (`//elsewhere`), or a
/// scheme (`javascript:`) would turn the switcher into an open redirect. Only a
/// single-leading-slash path is followed; anything else falls back to the
/// dashboard.
fn safe_path(candidate: Option<&str>) -> String {
    match candidate.map(str::trim) {
        Some(path) if path.starts_with('/') && !path.starts_with("//") && !path.contains("://") => path.to_owned(),
        _ => FALLBACK_PATH.to_owned(),
    }
}

/// Remember the visitor's language and send them back to the page they were on.
pub async fn update(Valid(input): Valid<LocaleInput>) -> laravel::Result<Redirect> {
    let locale = Locale::from_code(&input.locale).or_abort(422)?;
    let target = safe_path(input.redirect.as_deref());

    Ok(Redirect::to(target).with_cookie(Cookie::new(LOCALE_COOKIE, locale.code()).forever().path("/")))
}

#[cfg(test)]
mod tests {
    use super::safe_path;

    #[test]
    fn keeps_a_site_relative_path() {
        assert_eq!(safe_path(Some("/messages?search=x")), "/messages?search=x");
        assert_eq!(safe_path(Some("/moderation")), "/moderation");
    }

    #[test]
    fn refuses_anything_that_leaves_the_site() {
        for candidate in [
            Some("https://evil.example"),
            Some("//evil.example"),
            Some("javascript:alert(1)"),
            Some("messages"),
            Some(""),
            None,
        ] {
            assert_eq!(safe_path(candidate), "/dashboard", "candidate {candidate:?}");
        }
    }
}
