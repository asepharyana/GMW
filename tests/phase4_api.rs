use laravel::testing::MakesHttpRequests;
use serde_json::json;

#[tokio::test]
async fn root_redirects_to_dashboard() {
    let app = app::testing::create();
    let res = app.get("/").await;
    let status = res.status();
    assert!(status == 302 || status == 303, "expected redirect, got {status}");
}

#[tokio::test]
async fn public_config_exposes_only_safe_fields() {
    let app = app::testing::create();
    let res = app.get("/api/v1/config").await;
    res.assert_status(200);
    let body: serde_json::Value = res.json();
    assert!(body.get("policyVersion").is_some());
    assert!(body.get("effectiveMonitorGuildIds").is_some());
    assert!(body.get("discordToken").is_none());
    assert!(body.get("mutationToken").is_none());
    assert!(body.get("aiLlmApiKey").is_none());
}

#[tokio::test]
async fn ui_state_mutation_requires_valid_token() {
    let app = app::testing::create();

    let missing = app
        .post("/api/v1/ui-state")
        .json(json!({ "key": "k", "value": "v" }))
        .await;
    missing.assert_status(403);

    let wrong = app
        .post("/api/v1/ui-state")
        .header("x-mutation-token", "wrong-token")
        .json(json!({ "key": "k", "value": "v" }))
        .await;
    wrong.assert_status(403);
}

#[tokio::test]
async fn activity_returns_exactly_the_requested_bucket_count() {
    // Regression: `days=14` used to return 15 rows because the query filtered
    // `created_at >= now - 14 days` and then grouped by calendar day, so the
    // partial first day plus today made 15 buckets. The chart labelled that
    // "14 hari terakhir". Whatever the row count of the DB, the number of
    // buckets must equal the requested window.
    let app = app::testing::create_with_schema().await;

    for days in [1_i64, 7, 14, 30] {
        let res = app.get(format!("/api/v1/dashboard/activity?days={days}")).await;
        res.assert_status(200);
        let body: serde_json::Value = res.json();
        let rows = body.as_array().expect("activity must be a JSON array");
        assert_eq!(
            rows.len() as i64,
            days,
            "days={days} must yield exactly {days} buckets, got {}",
            rows.len()
        );

        // Buckets are ordered oldest-first and consecutive, so the UI can rely
        // on the last element being today. A single-day window has one bucket,
        // so there is nothing to order against.
        let first = rows[0]["day"].as_str().expect("day is a string");
        let last = rows[rows.len() - 1]["day"].as_str().expect("day is a string");
        if days > 1 {
            assert!(first < last, "buckets must be ordered oldest-first ({first} < {last})");
        }
    }
}

#[tokio::test]
async fn activity_bucket_bounds_are_consecutive_days() {
    // Each bucket must be exactly one day after the previous one; a gap would
    // mean the series silently skipped a day.
    let app = app::testing::create_with_schema().await;
    let res = app.get("/api/v1/dashboard/activity?days=14").await;
    res.assert_status(200);
    let body: serde_json::Value = res.json();
    let rows = body.as_array().expect("activity must be a JSON array");

    let days: Vec<chrono::NaiveDate> = rows
        .iter()
        .map(|row| chrono::NaiveDate::parse_from_str(row["day"].as_str().unwrap(), "%Y-%m-%d").expect("valid day"))
        .collect();

    for pair in days.windows(2) {
        assert_eq!(
            pair[1] - pair[0],
            chrono::TimeDelta::try_days(1).unwrap(),
            "bucket {} must be one day after {}",
            pair[1],
            pair[0]
        );
    }
}

#[tokio::test]
async fn moderation_trends_cover_exactly_the_requested_window() {
    // Same off-by-one class as the dashboard activity endpoint: `created_at >=
    // now - days` produced `days + 1` calendar days. Trends must emit exactly
    // `days` distinct days, each with one row per status, so the chart can plot
    // a zero rather than drop a bar.
    let app = app::testing::create_with_schema().await;

    for days in [7_i64, 14, 30] {
        let res = app.get(format!("/api/v1/moderation/trends?days={days}")).await;
        res.assert_status(200);
        let body: serde_json::Value = res.json();
        let rows = body.as_array().expect("trends must be a JSON array");

        let distinct_days: std::collections::BTreeSet<&str> = rows.iter().map(|r| r["day"].as_str().unwrap()).collect();
        assert_eq!(
            distinct_days.len() as i64,
            days,
            "days={days} must yield exactly {days} distinct days, got {}",
            distinct_days.len()
        );

        let statuses: std::collections::BTreeSet<&str> = rows.iter().map(|r| r["status"].as_str().unwrap()).collect();
        assert_eq!(
            rows.len(),
            distinct_days.len() * statuses.len(),
            "every day needs a row per status"
        );
    }
}

#[tokio::test]
async fn message_listing_endpoints_answer_json() {
    // guilds, channels and the list are read by the archive page's filters.
    // They used to swallow query errors and return an empty array, which made a
    // database outage look like a guild with no channels. They must answer a
    // JSON payload (and therefore propagate a failure as 5xx rather than 200).
    let app = app::testing::create_with_schema().await;

    for path in ["/api/v1/messages/guilds", "/api/v1/messages/channels"] {
        let res = app.get(path).await;
        res.assert_status(200);
        let body: serde_json::Value = res.json();
        assert!(body.is_array(), "{path} must return a JSON array");
    }

    let list = app.get("/api/v1/messages?limit=3").await;
    list.assert_status(200);
    let body: serde_json::Value = list.json();
    assert!(body["items"].is_array(), "list must expose an items array");
    let items = body["items"].as_array().unwrap();
    assert!(items.len() <= 3, "limit must be honoured, got {}", items.len());
}

#[tokio::test]
async fn inertia_pages_render_html() {
    let app = app::testing::create_with_schema().await;

    for (path, component) in [
        ("/dashboard", "Dashboard"),
        ("/messages", "Messages"),
        ("/moderation", "Moderation"),
    ] {
        let res = app.get(path).await;
        res.assert_status(200);
        let html = res.text();
        assert!(
            html.contains(component),
            "expected {path} to render Inertia component {component}"
        );
    }
}
