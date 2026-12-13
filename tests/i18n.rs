//! The locale list exists twice: `Locale::ALL` in Rust validates what the
//! server accepts, and `SUPPORTED_LOCALES` in TypeScript drives the switcher.
//! A language in one but not the other is either a switcher entry the server
//! rejects or a language the server serves that nobody can select. This test
//! reads the TypeScript source and fails when the two disagree.

use std::path::Path;

use app::support::i18n::Locale;

/// Pull the quoted codes out of the `SUPPORTED_LOCALES` declaration.
///
/// The file is parsed as text rather than compiled because it is TypeScript.
/// The declaration is `export const SUPPORTED_LOCALES: readonly Locale[] = [...]`,
/// so the array literal starts after the `=`, not at the `[]` of the type.
fn typescript_locales(source: &str) -> Vec<String> {
    let start = source
        .find("SUPPORTED_LOCALES")
        .expect("SUPPORTED_LOCALES must be declared in locales.ts");
    let rest = &source[start..];
    let assignment = rest
        .find('=')
        .expect("SUPPORTED_LOCALES must be assigned an array literal");
    let after_assignment = &rest[assignment..];
    let open = after_assignment
        .find('[')
        .expect("SUPPORTED_LOCALES must be assigned an array literal");
    let close = after_assignment
        .find(']')
        .expect("SUPPORTED_LOCALES must be assigned an array literal");
    after_assignment[open + 1..close]
        .split(',')
        .map(|entry| entry.trim().trim_matches(|c| c == '\'' || c == '"'))
        .filter(|entry| !entry.is_empty())
        .map(str::to_owned)
        .collect()
}

#[test]
fn the_client_and_server_ship_the_same_languages() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/js/lib/i18n/locales.ts");
    let source =
        std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()));

    let client: Vec<String> = typescript_locales(&source);
    let server: Vec<&str> = Locale::ALL.into_iter().map(Locale::code).collect();

    assert_eq!(
        client, server,
        "SUPPORTED_LOCALES in locales.ts and Locale::ALL in src/support/i18n.rs must list the same codes"
    );
}

#[test]
fn every_locale_has_a_dictionary_file() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/js/lib/i18n/dictionaries");
    for locale in Locale::ALL {
        let path = root.join(format!("{}.ts", locale.code()));
        assert!(
            path.is_file(),
            "{} is listed in Locale::ALL but has no dictionary at {}",
            locale.code(),
            path.display()
        );
    }
}

#[test]
fn the_default_locale_is_one_of_the_shipped_languages() {
    assert!(
        Locale::ALL.contains(&Locale::default_locale()),
        "the default locale must be selectable in the switcher"
    );
}
