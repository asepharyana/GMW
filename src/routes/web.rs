use laravel::prelude::*;

use crate::http::handlers::{dashboard, messages, moderation};

pub fn routes(route: &mut Router) {
    route.get("/", async || Redirect::to("/dashboard"));
    route.get("/dashboard", dashboard::page);
    route.get("/messages", messages::page);
    route.get("/moderation", moderation::page);
    route.fallback(async || laravel::abort(404));
}
