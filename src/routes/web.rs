use laravel::prelude::*;

use crate::http::handlers::{dashboard, locale, messages, moderation, welcome};

pub fn routes(route: &mut Router) {
    route.get("/", async || Redirect::to("/dashboard"));
    route.get("/welcome", welcome::show);
    route.get("/dashboard", dashboard::page);
    route.get("/messages", messages::page);
    route.get("/moderation", moderation::page);
    // A form post, not JSON: it sets a cookie and redirects, so it works with
    // JavaScript disabled and keeps the visitor on the page they were reading.
    route.post("/locale", locale::update);
    route.fallback(async || laravel::abort(404));
}
