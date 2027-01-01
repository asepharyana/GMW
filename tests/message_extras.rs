//! The rich parts of a captured message — embeds, links, buttons, polls,
//! stickers, replies, forwards, attachments — must survive from the Discord
//! payload into both the moderation prompt and the dashboard API.
//!
//! These tests build the metadata document from a deserialized Discord message
//! and pin: (1) every rich part is captured, (2) the moderation prompt's
//! `details` view exposes the violating content (a scam in an embed field, a
//! gambling button URL, a poll option), and (3) the dashboard `extras` view
//! carries the same parts, with ciphertext never leaked.

use app::discord::metadata::{
    MessageContextInfo, collect_embed_and_component_links, details_for_prompt, evidence_signature, extract_links,
    extras_for_view, message_metadata_value,
};
use serde_json::{Value, json};
use serenity::all::Message;

fn fixture_message() -> Message {
    serde_json::from_value(json!({
        "id": "1000000000000000001",
        "channel_id": "2000000000000000001",
        "author": {
            "id": "3000000000000000001",
            "username": "promo_bot",
            "global_name": "Promo Bot",
            "discriminator": "0",
            "avatar": null,
            "bot": true,
            "public_flags": 0
        },
        "content": "cek https://contoh.example/daftar.",
        "timestamp": "2026-12-15T10:00:00.000Z",
        "edited_timestamp": null,
        "tts": false,
        "mention_everyone": false,
        "mentions": [
            {
                "id": "3000000000000000002",
                "username": "budi",
                "discriminator": "0",
                "avatar": null,
                "public_flags": 0
            }
        ],
        "mention_roles": ["4000000000000000001"],
        "attachments": [
            {
                "id": "5000000000000000001",
                "filename": "bukti.png",
                "size": 2048,
                "url": "https://cdn.discordapp.com/attachments/1/2/bukti.png",
                "proxy_url": "https://media.discordapp.net/attachments/1/2/bukti.png",
                "content_type": "image/png",
                "width": 640,
                "height": 480
            }
        ],
        "embeds": [
            {
                "type": "rich",
                "title": "Promo Spesial",
                "description": "Daftar sekarang dan menangkan hadiah!",
                "url": "https://judi.example/promo",
                "color": 16711680,
                "fields": [
                    { "name": "Bonus", "value": "Deposit 50rb dapat 100rb", "inline": true },
                    { "name": "Link", "value": "https://slot.example/maxwin", "inline": false }
                ],
                "footer": { "text": "Terbatas hari ini" },
                "author": { "name": "Admin Slot", "url": "https://judi.example" },
                "provider": { "name": "Contoh", "url": "https://contoh.example" },
                "image": { "url": "https://cdn.example/promo.png", "width": 800, "height": 400 },
                "thumbnail": { "url": "https://cdn.example/thumb.png" }
            }
        ],
        "reactions": [
            { "count": 3, "me": false, "emoji": { "name": "🔥" }, "count_details": { "burst": 0, "normal": 3 }, "me_burst": false, "burst_colors": [] }
        ],
        "pinned": true,
        "type": 0,
        "components": [
            {
                "type": 1,
                "components": [
                    { "type": 2, "style": 5, "label": "Daftar", "url": "https://judi.example/daftar" },
                    { "type": 2, "style": 1, "label": "Konfirmasi", "custom_id": "confirm" }
                ]
            }
        ],
        "sticker_items": [
            { "id": "6000000000000000001", "name": "ngakak", "format_type": 1 }
        ],
        "poll": {
            "question": { "text": "Mau menang berapa?" },
            "answers": [
                { "answer_id": 1, "poll_media": { "text": "1 juta" } },
                { "answer_id": 2, "poll_media": { "text": "10 juta" } }
            ],
            "expiry": null,
            "allow_multiselect": false,
            "layout_type": 1
        },
        "message_reference": {
            "type": 0,
            "message_id": "1000000000000000099",
            "channel_id": "2000000000000000001",
            "guild_id": "7000000000000000001"
        },
        "referenced_message": {
            "id": "1000000000000000099",
            "channel_id": "2000000000000000001",
            "author": { "id": "3000000000000000003", "username": "sari", "discriminator": "0", "avatar": null, "public_flags": 0 },
            "content": "ada yang tahu situs ini?",
            "timestamp": "2026-12-15T09:59:00.000Z",
            "edited_timestamp": null,
            "tts": false,
            "mention_everyone": false,
            "mentions": [],
            "mention_roles": [],
            "attachments": [],
            "embeds": [],
            "pinned": false,
            "type": 0
        },
        "flags": 4
    }))
    .expect("fixture message deserializes")
}

fn info() -> MessageContextInfo {
    MessageContextInfo {
        channel_name: Some("umum".into()),
        channel_topic: Some("obrolan".into()),
        channel_nsfw: false,
        channel_private: false,
        member_display_name: Some("Promo Bot".into()),
        member_roles: vec!["4000000000000000001".into()],
    }
}

#[test]
fn metadata_captures_every_rich_part_of_a_message() {
    let metadata = message_metadata_value(&fixture_message(), &info());

    // The plain body link, with the trailing period trimmed.
    assert_eq!(metadata["links"][0], "https://contoh.example/daftar");

    // Full embed: fields, footer, author, provider, image, thumbnail, colour.
    let embed = &metadata["embeds"][0];
    assert_eq!(embed["title"], "Promo Spesial");
    assert_eq!(embed["url"], "https://judi.example/promo");
    assert_eq!(embed["color"], 16711680);
    assert_eq!(embed["fields"][0]["name"], "Bonus");
    assert_eq!(embed["fields"][0]["value"], "Deposit 50rb dapat 100rb");
    assert_eq!(embed["fields"][0]["inline"], true);
    assert_eq!(embed["footer"]["text"], "Terbatas hari ini");
    assert_eq!(embed["author"]["name"], "Admin Slot");
    assert_eq!(embed["provider"]["name"], "Contoh");
    assert_eq!(embed["image"]["url"], "https://cdn.example/promo.png");
    assert_eq!(embed["thumbnail"]["url"], "https://cdn.example/thumb.png");

    // Every URL that lives outside the body is collected: embed url, author,
    // provider, field links, and button link.
    let links = metadata["links"].as_array().expect("links array");
    for expected in [
        "https://contoh.example/daftar",
        "https://judi.example/promo",
        "https://judi.example",
        "https://contoh.example",
        "https://slot.example/maxwin",
        "https://judi.example/daftar",
    ] {
        assert!(
            links.iter().any(|l| l == expected),
            "missing link {expected}: {links:?}"
        );
    }

    // Buttons and select menu.
    let button = &metadata["components"][0];
    assert_eq!(button["kind"], "button");
    assert_eq!(button["label"], "Daftar");
    assert_eq!(button["url"], "https://judi.example/daftar");
    assert_eq!(metadata["components"][1]["customId"], "confirm");

    // Sticker with its CDN url.
    assert_eq!(metadata["stickers"][0]["name"], "ngakak");
    assert_eq!(
        metadata["stickers"][0]["url"],
        "https://cdn.discordapp.com/stickers/6000000000000000001.png"
    );

    // Poll question and answers.
    assert_eq!(metadata["poll"]["question"], "Mau menang berapa?");
    assert_eq!(metadata["poll"]["answers"][0]["text"], "1 juta");
    assert_eq!(metadata["poll"]["answers"][1]["text"], "10 juta");

    // Reply preview: author and body of the replied-to message.
    assert_eq!(metadata["reply"]["kind"], "reply");
    assert_eq!(metadata["reply"]["username"], "sari");
    assert_eq!(metadata["reply"]["content"], "ada yang tahu situs ini?");

    // Attachment dimensions, type, url.
    assert_eq!(metadata["attachments"][0]["filename"], "bukti.png");
    assert_eq!(metadata["attachments"][0]["contentType"], "image/png");
    assert_eq!(metadata["attachments"][0]["width"], 640);

    // Reactions and mentions and flags.
    assert_eq!(metadata["reactions"][0]["emoji"], "🔥");
    assert_eq!(metadata["reactions"][0]["count"], 3);
    assert_eq!(metadata["mentions"]["users"][0]["username"], "budi");
    assert_eq!(metadata["mentions"]["roles"][0], "4000000000000000001");
    assert_eq!(metadata["flags"]["pinned"], true);
    assert_eq!(metadata["suppressedEmbeds"], true);
}

#[test]
fn moderation_details_expose_hidden_violation_surfaces() {
    let metadata = message_metadata_value(&fixture_message(), &info());
    let details = details_for_prompt(&metadata);

    // A scam that lives in an embed field reaches the prompt.
    assert_eq!(details["embeds"][0]["fields"][0]["value"], "Deposit 50rb dapat 100rb");
    assert_eq!(details["embeds"][0]["footer"], "Terbatas hari ini");
    // The gambling button URL and label reach the prompt.
    assert_eq!(details["components"][0]["url"], "https://judi.example/daftar");
    assert_eq!(details["components"][0]["label"], "Daftar");
    // Poll options reach the prompt.
    assert_eq!(details["poll"]["question"], "Mau menang berapa?");
    assert_eq!(details["poll"]["answers"][0], "1 juta");
    // The replied-to message reaches the prompt.
    assert_eq!(details["reply"]["username"], "sari");
    assert_eq!(details["reply"]["content"], "ada yang tahu situs ini?");
    // Embed media URLs and the suppressed-embeds flag reach the prompt.
    assert_eq!(details["embeds"][0]["imageUrl"], "https://cdn.example/promo.png");
    assert_eq!(details["embeds"][0]["thumbnailUrl"], "https://cdn.example/thumb.png");
    assert!(details["embeds"][0]["videoUrl"].is_null());
    assert_eq!(details["suppressedEmbeds"], true);
    // And every link is listed.
    assert!(
        details["links"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l == "https://slot.example/maxwin")
    );
    // Stickers and attachments (name/type/description) are present.
    assert_eq!(details["stickers"][0]["name"], "ngakak");
    assert_eq!(details["attachments"][0]["filename"], "bukti.png");
}

#[test]
fn moderation_details_expose_reply_embed_content() {
    let mut raw = serde_json::to_value(fixture_message()).expect("fixture serializes");
    raw["referenced_message"]["embeds"] = json!([{
        "type": "rich",
        "title": "Balasan Berbahaya",
        "description": "Klaim hadiah di sini",
        "url": "https://scam.example/klaim",
        "fields": [{ "name": "Rahasia", "value": "seed phrase", "inline": false }],
        "footer": { "text": "klik cepat" },
        "author": { "name": "Admin Palsu" },
        "image": { "url": "https://cdn.example/reply.png" },
        "thumbnail": { "url": "https://cdn.example/reply-thumb.png" },
        "video": { "url": "https://cdn.example/reply.mp4" }
    }]);
    let msg: Message = serde_json::from_value(raw).expect("reply embed deserializes");
    let metadata = message_metadata_value(&msg, &info());
    // The reply preview captured the embed in stored metadata.
    assert_eq!(metadata["reply"]["embeds"][0]["title"], "Balasan Berbahaya");
    let details = details_for_prompt(&metadata);
    let reply_embed = &details["reply"]["embeds"][0];
    assert_eq!(reply_embed["title"], "Balasan Berbahaya");
    assert_eq!(reply_embed["description"], "Klaim hadiah di sini");
    assert_eq!(reply_embed["url"], "https://scam.example/klaim");
    assert_eq!(reply_embed["fields"][0]["name"], "Rahasia");
    assert_eq!(reply_embed["fields"][0]["value"], "seed phrase");
    assert_eq!(reply_embed["footer"], "klik cepat");
    assert_eq!(reply_embed["author"], "Admin Palsu");
    assert_eq!(reply_embed["imageUrl"], "https://cdn.example/reply.png");
    assert_eq!(reply_embed["thumbnailUrl"], "https://cdn.example/reply-thumb.png");
    assert_eq!(reply_embed["videoUrl"], "https://cdn.example/reply.mp4");
}

#[test]
fn moderation_details_omit_reply_embeds_key_when_reply_has_none() {
    let metadata = message_metadata_value(&fixture_message(), &info());
    let details = details_for_prompt(&metadata);
    assert!(details["reply"].get("embeds").is_none());
}

#[test]
fn moderation_details_mark_suppressed_embeds_false_by_default() {
    let metadata = json!({
        "embeds": [],
        "reply": null
    });
    let details = details_for_prompt(&metadata);
    assert_eq!(details["suppressedEmbeds"], false);
}

#[test]
fn moderation_details_expose_embed_video_url_without_image() {
    let metadata = json!({
        "embeds": [{
            "kind": "gifv",
            "title": "GIF",
            "video": { "url": "https://media.example/clip.mp4" },
            "thumbnail": { "url": "https://media.example/thumb.png" }
        }],
        "reply": null
    });
    let details = details_for_prompt(&metadata);
    assert_eq!(details["embeds"][0]["videoUrl"], "https://media.example/clip.mp4");
    assert_eq!(details["embeds"][0]["thumbnailUrl"], "https://media.example/thumb.png");
    assert!(details["embeds"][0]["imageUrl"].is_null());
    assert_eq!(details["suppressedEmbeds"], false);
}

#[test]
fn dashboard_extras_keep_rich_parts_and_omit_cache_internals() {
    let metadata = message_metadata_value(&fixture_message(), &info());
    let extras = extras_for_view(&metadata);

    assert_eq!(extras["embeds"][0]["title"], "Promo Spesial");
    assert_eq!(extras["components"][0]["label"], "Daftar");
    assert_eq!(extras["poll"]["question"], "Mau menang berapa?");
    assert_eq!(extras["reply"]["username"], "sari");
    assert_eq!(extras["stickers"][0]["name"], "ngakak");
    assert_eq!(extras["attachments"][0]["filename"], "bukti.png");
    assert_eq!(extras["reactions"][0]["emoji"], "🔥");
    // Cache internals the pages do not need are not shipped to the browser.
    assert!(extras.get("channel").is_none());
    assert!(extras.get("member").is_none());
}

#[test]
fn evidence_signature_changes_when_any_rich_part_changes() {
    let base = message_metadata_value(&fixture_message(), &info());
    let base_sig = evidence_signature(&base);

    let mut edited = base.clone();
    edited["embeds"][0]["fields"][0]["value"] = json!("Bonus 200%");
    assert_ne!(base_sig, evidence_signature(&edited));

    let mut edited = base.clone();
    edited["components"][0]["url"] = json!("https://lain.example/daftar");
    assert_ne!(base_sig, evidence_signature(&edited));

    let mut edited = base.clone();
    edited["poll"]["answers"][0]["text"] = json!("100 juta");
    assert_ne!(base_sig, evidence_signature(&edited));

    // An unchanged copy has the same signature.
    assert_eq!(base_sig, evidence_signature(&base.clone()));
}

#[test]
fn links_are_extracted_without_trailing_punctuation_or_duplicates() {
    let links = extract_links("lihat (https://a.example/x), lalu https://a.example/x dan https://b.example/y.");
    assert_eq!(
        links,
        vec!["https://a.example/x".to_string(), "https://b.example/y".to_string()]
    );

    let combined = collect_embed_and_component_links(
        &[json!({ "url": "https://e.example", "fields": [{ "name": "f", "value": "ke https://f.example/path" }] })],
        &[json!({ "kind": "button", "url": "https://b.example" })],
    );
    assert_eq!(
        combined,
        vec![
            "https://e.example".to_string(),
            "https://f.example/path".to_string(),
            "https://b.example".to_string()
        ]
    );
}

#[test]
fn empty_or_missing_metadata_yields_an_empty_extras_document() {
    let extras = app::discord::metadata::extras_from_metadata(None);
    assert_eq!(extras["links"], json!([]));
    assert_eq!(extras["embeds"], json!([]));
    assert_eq!(extras["poll"], Value::Null);
    assert_eq!(extras["suppressedEmbeds"], false);

    let extras = app::discord::metadata::extras_from_metadata(Some("not json"));
    assert_eq!(extras["components"], json!([]));
}
