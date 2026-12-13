use laravel::http::{Next, StatusCode, middleware};
use laravel::prelude::*;
use serde_json::json;
use subtle::ConstantTimeEq;

use crate::config::gmw::GmwConfig;

/// Compare two secrets without leaking their contents through timing.
///
/// `==` on `str` short-circuits at the first differing byte, so the time it
/// takes reveals how many leading bytes matched. `ct_eq` over the full byte
/// slice keeps the comparison time independent of where the inputs diverge.
/// A length mismatch is not secret (the expected token's length is fixed by
/// configuration), so it may return early.
pub fn constant_time_eq(provided: &str, expected: &str) -> bool {
    let provided = provided.as_bytes();
    let expected = expected.as_bytes();
    if provided.len() != expected.len() {
        return false;
    }
    provided.ct_eq(expected).into()
}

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

    if !constant_time_eq(provided, &expected) {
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

#[cfg(test)]
mod tests {
    use super::constant_time_eq;

    #[test]
    fn matches_only_on_an_exact_token() {
        assert!(constant_time_eq("s3cret-token-0123", "s3cret-token-0123"));
    }

    #[test]
    fn rejects_a_token_that_differs_in_the_last_byte() {
        assert!(!constant_time_eq("s3cret-token-0123", "s3cret-token-0124"));
    }

    #[test]
    fn rejects_a_shorter_or_longer_token() {
        assert!(!constant_time_eq("short", "a-much-longer-expected-token"));
        assert!(!constant_time_eq("a-much-longer-expected-token", "short"));
        assert!(!constant_time_eq("", "non-empty"));
    }
}
