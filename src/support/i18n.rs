//! The interface languages this deployment ships.
//!
//! The enum is the single authority for which locales exist: routing validates
//! against it, and `HandleInertiaRequests` advertises it to the client. The
//! translation dictionaries live in `resources/js/lib/i18n/dictionaries`, one
//! file per [`Locale::code`]; `tests/i18n.rs` fails when the two sets drift.

/// The cookie that remembers a visitor's chosen language.
pub const LOCALE_COOKIE: &str = "gmw_locale";

/// A language the interface is translated into.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Locale {
    /// Indonesian, the language the interface shipped in.
    Id,
    /// English.
    En,
}

impl Locale {
    /// Every locale, in the order the switcher lists them.
    pub const ALL: [Self; 2] = [Self::Id, Self::En];

    /// The language shown when a visitor has not chosen one.
    pub const fn default_locale() -> Self {
        Self::Id
    }

    /// The code used in the cookie, the `lang` attribute, and the dictionary file name.
    pub const fn code(self) -> &'static str {
        match self {
            Self::Id => "id",
            Self::En => "en",
        }
    }

    /// The locale for `code`, or `None` when it is not one this build ships.
    ///
    /// Exact match only: a cookie or request body carrying `EN`, `en-US`, or
    /// anything else is rejected rather than guessed at.
    pub fn from_code(code: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|locale| locale.code() == code)
    }

    /// The locale a request asked for, falling back to [`Self::default_locale`]
    /// when the cookie is absent or names a language this build does not ship.
    ///
    /// A missing cookie is not a failed read: it means the visitor has no
    /// preference yet, which is what the default is for.
    pub fn from_cookie(value: Option<&str>) -> Self {
        value.and_then(Self::from_code).unwrap_or_else(Self::default_locale)
    }
}

#[cfg(test)]
mod tests {
    use super::Locale;

    #[test]
    fn only_exact_codes_are_recognised() {
        assert_eq!(Locale::from_code("id"), Some(Locale::Id));
        assert_eq!(Locale::from_code("en"), Some(Locale::En));
        assert_eq!(Locale::from_code("EN"), None);
        assert_eq!(Locale::from_code("en-US"), None);
        assert_eq!(Locale::from_code(""), None);
    }

    #[test]
    fn an_absent_or_unknown_cookie_uses_the_default() {
        assert_eq!(Locale::from_cookie(None), Locale::default_locale());
        assert_eq!(Locale::from_cookie(Some("fr")), Locale::default_locale());
        assert_eq!(Locale::from_cookie(Some("en")), Locale::En);
    }
}
