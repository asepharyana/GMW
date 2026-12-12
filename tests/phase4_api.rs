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
async fn inertia_pages_render_html() {
    let app = app::testing::create();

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
