use laravel::http::{Next, StatusCode, middleware};
use laravel::prelude::*;
use serde_json::json;

use crate::config::gmw::GmwConfig;

#[middleware]
pub async fn require_mutation_token(request: Request, next: Next) -> Response {
    let expected = laravel::resolve::<GmwConfig>()
        .await
        .map(|c| c.mutation_token.trim().to_string())
        .unwrap_or_default();

    if expected.is_empty() {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({
                "error": "FORBIDDEN",
                "message": "Mutation token not configured"
            })),
        )
            .into_response();
    }

    let provided = request
        .headers()
        .get("x-mutation-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("");

    if provided != expected {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({
                "error": "FORBIDDEN",
                "message": "Invalid or missing x-mutation-token"
            })),
        )
            .into_response();
    }

    next.run(request).await
}
