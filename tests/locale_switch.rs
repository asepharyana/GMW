//! The language switcher and the dictionaries behind it.

use laravel::testing::MakesHttpRequests;
use serde_json::Value;

/// The keys declared in a dictionary file, in declaration order.
///
/// The dictionary is `export const id = { 'key': '...', ... } as const;`, so
/// every quoted key at the start of a line is a message key. Parsing the file
/// as text keeps this test independent of whether Node is available.
fn dictionary_keys(source: &str) -> Vec<String> {
    let mut keys = Vec::new();
    for line in source.lines() {
        let trimmed = line.trim_start();
        let Some(rest) = trimmed.strip_prefix('\'') else {
            continue;
        };
        let Some(end) = rest.find('\'') else {
            continue;
        };
        let after = rest[end + 1..].trim_start();
        if !after.starts_with(':') {
            continue;
        }
        let key = &rest[..end];
        // Only dotted keys are message keys; a bare string value is not.
        if key.contains('.') {
            keys.push(key.to_owned());
        }
    }
    keys
}

fn read_dictionary(name: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("resources/js/lib/i18n/dictionaries")
        .join(format!("{name}.ts"));
    std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()))
}

#[test]
fn both_dictionaries_define_the_same_keys() {
    let indonesian = dictionary_keys(&read_dictionary("id"));
    let english = dictionary_keys(&read_dictionary("en"));

    assert!(
        indonesian.len() > 100,
        "the key parser found only {} keys, which means it stopped working",
        indonesian.len()
    );

    let missing_in_english: Vec<&String> = indonesian.iter().filter(|key| !english.contains(key)).collect();
    let missing_in_indonesian: Vec<&String> = english.iter().filter(|key| !indonesian.contains(key)).collect();

    assert!(
        missing_in_english.is_empty(),
        "these keys exist in id.ts but not en.ts: {missing_in_english:?}"
    );
    assert!(
        missing_in_indonesian.is_empty(),
        "these keys exist in en.ts but not id.ts: {missing_in_indonesian:?}"
    );
}

#[test]
fn plural_keys_come_in_pairs() {
    for dictionary in ["id", "en"] {
        let keys = dictionary_keys(&read_dictionary(dictionary));
        for key in &keys {
            if let Some(base) = key.strip_suffix("_one") {
                assert!(
                    keys.contains(&format!("{base}_other")),
                    "{dictionary}.ts defines {base}_one without {base}_other"
                );
            }
            if let Some(base) = key.strip_suffix("_other") {
                assert!(
                    keys.contains(&format!("{base}_one")),
                    "{dictionary}.ts defines {base}_other without {base}_one"
                );
            }
        }
    }
}

#[tokio::test]
async fn switching_language_sets_the_cookie_and_returns_to_the_page() {
    let app = app::testing::create();
    let res = app
        .post("/locale")
        .form([("locale", "en"), ("redirect", "/messages?search=halo")])
        .await;

    // A redirect, not a rendered page: the switcher is a plain form post.
    assert!(
        res.status() == 302 || res.status() == 303,
        "expected a redirect after switching language, got {}",
        res.status()
    );
    res.assert_cookie("gmw_locale", "en");
}

#[tokio::test]
async fn an_unknown_language_is_rejected() {
    let app = app::testing::create();
    let res = app.post("/locale").form([("locale", "fr")]).await;
    res.assert_status(422);
}

#[tokio::test]
async fn the_redirect_cannot_leave_the_site() {
    let app = app::testing::create();
    let res = app
        .post("/locale")
        .form([("locale", "en"), ("redirect", "https://evil.example/phish")])
        .await;

    assert!(
        res.status() == 302 || res.status() == 303,
        "expected a redirect, got {}",
        res.status()
    );
    let location = res.header("location").unwrap_or_default();
    assert!(
        !location.contains("evil.example"),
        "the switcher must not redirect off-site, got {location}"
    );
}

#[tokio::test]
async fn the_page_advertises_the_chosen_language() {
    let app = app::testing::create_with_schema().await;
    // The cookie is sent as plaintext by the test client and decrypted by the
    // web group, exactly as a browser's would be.
    let res = app.get("/dashboard").cookie("gmw_locale", "en").await;
    res.assert_status(200);
    let html = res.text();

    assert!(
        html.contains(r#"<html lang="en""#),
        "the root view must tag the document with the chosen language"
    );

    let page = embedded_page(&html);
    assert_eq!(page["props"]["locale"], "en");
    let available = page["props"]["availableLocales"]
        .as_array()
        .expect("availableLocales must be an array");
    assert_eq!(available, &vec![Value::from("id"), Value::from("en")]);
}

#[tokio::test]
async fn an_absent_cookie_renders_the_default_language() {
    let app = app::testing::create_with_schema().await;
    let res = app.get("/dashboard").await;
    res.assert_status(200);
    let html = res.text();

    assert!(
        html.contains(r#"<html lang="id""#),
        "a visitor with no choice yet must get the default language"
    );
    assert_eq!(embedded_page(&html)["props"]["locale"], "id");
}

/// The Inertia page object embedded in a first-visit response.
fn embedded_page(html: &str) -> Value {
    let marker = "data-page=\"app\"";
    let start = html.find(marker).expect("the response must embed the page object");
    let after = &html[start..];
    let json_start = after.find('>').expect("the script tag must have a body") + 1;
    let json_end = after.find("</script>").expect("the script tag must be closed");
    serde_json::from_str(&after[json_start..json_end]).expect("the page object must be valid JSON")
}
