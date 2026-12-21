use laravel::testing::prelude::*;

// The starter's welcome page is kept at `/welcome`; GMW's root redirects to
// `/dashboard` (asserted in tests/phase4_api.rs).
#[laravel::test]
async fn the_welcome_page_renders(app: Application) {
    app.get("/welcome").await.assert_ok();
}
