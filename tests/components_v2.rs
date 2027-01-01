//! Discord Components V2 messages hide their body, links and media inside a
//! component tree that serenity 0.12.5 drops. These tests pin the REST-derived
//! enrichment from a real Discord payload through metadata, the AI prompt
//! projection and the media collector.

use app::discord::components_v2::{component_media_urls, component_text, merge_raw_message, parse_raw_components};
use app::discord::metadata::details_for_prompt;
use app::moderation::worker::{collect_message_links, collect_message_media};
use serde_json::Value;

fn fixture_raw() -> Value {
    let raw = include_str!("fixtures/components_v2_message.json");
    serde_json::from_str(raw).expect("valid components v2 fixture")
}

#[test]
fn components_v2_fixture_enriches_metadata_prompt_and_media() {
    let raw = fixture_raw();
    let components = parse_raw_components(raw["components"].as_array().expect("components array"));
    let text = component_text(&components);
    let media_urls = component_media_urls(&components);

    assert!(
        text.contains("다들 새해 복 많이 받으세요"),
        "Korean New Year text: {text}"
    );
    assert!(text.contains("HAPPY NEW YEAR"), "New Year greeting: {text}");
    assert!(
        text.contains("https://www.instagram.com/reel/Dhnf3a-BbU8/"),
        "Instagram reel link: {text}"
    );
    assert!(media_urls.len() >= 2, "expected at least 2 media URLs: {media_urls:?}");
    assert!(
        media_urls
            .iter()
            .any(|url| url.starts_with("https://scontent.cdninstagram.com/")),
        "thumbnail URL: {media_urls:?}"
    );
    assert!(
        media_urls
            .iter()
            .any(|url| url == "https://ifx.up.railway.app/p/Dhnf3a-BbU8/media/0"),
        "media gallery URL: {media_urls:?}"
    );

    let mut metadata = serde_json::json!({
        "embeds": [],
        "links": [],
        "components": [],
        "flags": { "rawFlags": 4100 },
        "suppressedEmbeds": true
    });
    assert!(
        merge_raw_message(&mut metadata, &raw),
        "V2 payload must change metadata"
    );
    assert_eq!(metadata["flags"]["rawFlags"], 36868);
    assert!(metadata["componentText"].as_str().unwrap().contains("HAPPY NEW YEAR"));
    assert!(
        metadata["links"]
            .as_array()
            .unwrap()
            .iter()
            .any(|link| link == "https://www.instagram.com/reel/Dhnf3a-BbU8/"),
        "metadata links: {:?}",
        metadata["links"]
    );

    let details = details_for_prompt(&metadata);
    let prompt_components = details["components"].as_array().expect("details.components array");
    assert!(
        prompt_components
            .iter()
            .any(|c| c["kind"] == "text" && c["text"].as_str().is_some_and(|t| t.contains("HAPPY NEW YEAR"))),
        "details.components must expose text: {prompt_components:?}"
    );
    for url in &media_urls {
        assert!(
            prompt_components
                .iter()
                .any(|c| c["kind"] == "media" && c["url"].as_str() == Some(url.as_str())),
            "details.components must expose media URL {url}"
        );
    }

    let media = collect_message_media(&[], Some(&metadata), &[]);
    assert_eq!(media.len(), 2, "media candidates: {media:?}");
    for url in &media_urls {
        assert!(
            media.iter().any(|c| &c.url == url),
            "collect_message_media must enqueue {url}"
        );
    }
    assert!(media.iter().any(|c| c.label == "komponen gambar"));
    assert!(media.iter().any(|c| c.label == "komponen video"));

    let links = collect_message_links("", Some(&metadata), &Default::default());
    assert!(
        links
            .iter()
            .any(|link| link == "https://www.instagram.com/reel/Dhnf3a-BbU8/")
    );
}
