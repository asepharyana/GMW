//! Integration tests for GMW's pixelated branding assets, SEO files, and SSR `<head>` tags.

use std::path::Path;

use laravel::testing::MakesHttpRequests;

const PUBLIC_ASSETS: &[&str] = &[
    "/favicon.ico",
    "/favicon.svg",
    "/favicon-16x16.png",
    "/favicon-32x32.png",
    "/apple-touch-icon.png",
    "/android-chrome-192x192.png",
    "/android-chrome-512x512.png",
    "/brand/logo-mark.png",
    "/brand/assistant-avatar.png",
    "/og-image.png",
    "/site.webmanifest",
    "/robots.txt",
    "/sitemap.xml",
];

#[test]
fn branding_assets_exist_with_exact_dimensions_and_leftovers_are_removed() {
    let public_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("public");

    for leftover in ["file.svg", "globe.svg", "window.svg"] {
        assert!(
            !public_dir.join(leftover).exists(),
            "template leftover public/{leftover} should be removed"
        );
    }

    let expected_dims = [
        ("og-image.png", (1200, 630)),
        ("favicon-16x16.png", (16, 16)),
        ("favicon-32x32.png", (32, 32)),
        ("apple-touch-icon.png", (180, 180)),
        ("android-chrome-192x192.png", (192, 192)),
        ("android-chrome-512x512.png", (512, 512)),
        ("brand/logo-mark.png", (256, 256)),
        ("brand/assistant-avatar.png", (256, 256)),
    ];

    for (rel, dims) in expected_dims {
        let path = public_dir.join(rel);
        assert!(path.is_file(), "missing asset {}", path.display());
        let actual = image::image_dimensions(&path).expect("asset must be a valid image");
        assert_eq!(actual, dims, "unexpected dimensions for {rel}");
    }

    let manifest_raw = std::fs::read_to_string(public_dir.join("site.webmanifest")).expect("read site.webmanifest");
    let manifest: serde_json::Value = serde_json::from_str(&manifest_raw).expect("valid manifest JSON");
    assert_eq!(manifest["short_name"], "GMW");
    for icon in manifest["icons"].as_array().expect("icons array") {
        let src = icon["src"].as_str().expect("icon src").trim_start_matches('/');
        assert!(public_dir.join(src).is_file(), "manifest icon missing: {src}");
    }

    let robots = std::fs::read_to_string(public_dir.join("robots.txt")).expect("read robots.txt");
    assert!(robots.contains("Sitemap:"), "robots.txt must declare Sitemap:");

    let sitemap = std::fs::read_to_string(public_dir.join("sitemap.xml")).expect("read sitemap.xml");
    for route in ["/dashboard", "/messages", "/moderation"] {
        assert!(sitemap.contains(route), "sitemap.xml must include {route}");
    }
}

#[tokio::test]
async fn static_branding_and_seo_files_are_served() {
    let app = app::testing::create();

    for path in PUBLIC_ASSETS {
        let res = app.get(path).await;
        res.assert_status(200);
    }
}

#[tokio::test]
async fn ssr_head_contains_complete_seo_metadata_and_single_theme_color() {
    let app = app::testing::create_with_schema().await;

    let res = app.get("/dashboard").await;
    res.assert_status(200);
    let html = res.text();

    assert!(html.contains("Ringkasan · GMW"), "missing Indonesian dashboard title");
    assert!(html.contains(r#"name="description""#));
    assert!(html.contains(r#"rel="canonical""#));
    assert!(html.contains(r#"rel="manifest""#));
    assert!(html.contains(r#"property="og:title""#));
    assert!(html.contains(r#"property="og:description""#));
    assert!(html.contains(r#"property="og:type""#));
    assert!(html.contains(r#"property="og:site_name""#));
    assert!(html.contains(r#"property="og:locale" content="id_ID""#));
    assert!(html.contains(r#"property="og:image""#));
    assert!(html.contains(r#"property="og:image:width" content="1200""#));
    assert!(html.contains(r#"property="og:image:height" content="630""#));
    assert!(html.contains(r#"name="twitter:card" content="summary_large_image""#));
    assert!(html.contains(r#"name="twitter:image""#));
    assert!(html.contains(r#""@type":"WebSite""#));
    assert!(html.contains(r#""@type":"WebApplication""#));
    assert!(html.contains(r#""@type":"WebPage""#));
    assert_eq!(
        html.matches(r#"name="theme-color""#).count(),
        1,
        "expected exactly one theme-color meta tag"
    );

    let en_res = app.get("/messages").cookie("gmw_locale", "en").await;
    en_res.assert_status(200);
    let en_html = en_res.text();
    assert!(
        en_html.contains("Message Archive · GMW"),
        "missing English messages title"
    );
    assert!(en_html.contains(r#"property="og:locale" content="en_US""#));

    let mod_res = app.get("/moderation").await;
    mod_res.assert_status(200);
    assert!(mod_res.text().contains("Moderasi · GMW"));
}

#[tokio::test]
async fn not_found_page_is_hidden_from_robots_without_canonical() {
    let app = app::testing::create();
    let res = app.get("/nonexistent-branding-check").await;
    res.assert_status(404);
    let html = res.text();
    assert!(html.contains("noindex, nofollow"), "404 must be noindex, nofollow");
    assert!(!html.contains(r#"rel="canonical""#), "404 must omit canonical");
}
