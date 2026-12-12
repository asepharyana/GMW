use laravel::db;
use laravel::prelude::*;
use serde_json::{Value, json};

use crate::ai::chatbot;
use crate::ai::client::AiClient;
use crate::support::crypto::DataCipher;

#[laravel::input]
#[validate(anyone)]
pub struct SendChatInput {
    #[validate(required)]
    #[serde(rename = "userId")]
    pub user_id: String,
    #[validate(required)]
    pub message: String,
}

#[laravel::query]
pub struct ChatHistoryQuery {
    #[serde(rename = "userId")]
    pub user_id: Option<String>,
    pub limit: Option<i64>,
}

pub async fn send(
    ai: Inject<AiClient>,
    cipher: Inject<DataCipher>,
    Valid(input): Valid<SendChatInput>,
) -> laravel::Result<Json<Value>> {
    let reply = chatbot::send_message(&ai, &cipher, &input.user_id, &input.message).await?;
    Ok(Json(json!({ "reply": reply })))
}

pub async fn history(cipher: Inject<DataCipher>, request: Request) -> laravel::Result<Json<Value>> {
    let q = request.query::<ChatHistoryQuery>().await.ok();
    let user_id = q.as_ref().and_then(|v| v.user_id.clone()).unwrap_or_default();
    let limit = q.and_then(|v| v.limit).unwrap_or(50).clamp(1, 100);

    if user_id.is_empty() {
        return Ok(Json(json!({ "items": [] })));
    }

    let rows = db::query!(
        "SELECT id::text AS id, user_id, user_message, bot_response, created_at::text AS created_at
         FROM chatbot_messages
         WHERE user_id = {user_id}
         ORDER BY created_at DESC
         LIMIT {limit}"
    )
    .select()
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.try_get::<String>("id").unwrap_or_default(),
                "userId": r.try_get::<String>("user_id").unwrap_or_default(),
                "userMessage": cipher.decrypt(&r.try_get::<String>("user_message").unwrap_or_default()),
                "botResponse": cipher.decrypt(&r.try_get::<String>("bot_response").unwrap_or_default()),
                "createdAt": r.try_get::<String>("created_at").unwrap_or_default(),
            })
        })
        .collect();

    Ok(Json(json!({ "items": items })))
}

pub async fn clear(request: Request) -> laravel::Result<Json<Value>> {
    let user_id = request
        .query::<ChatHistoryQuery>()
        .await
        .ok()
        .and_then(|v| v.user_id)
        .unwrap_or_default();

    if !user_id.is_empty() {
        // A failed delete used to be discarded while the response still said
        // `cleared: true`, so the UI reported success for a history that was
        // still there. Propagate it instead.
        db::query!("DELETE FROM chatbot_messages WHERE user_id = {user_id}")
            .delete()
            .await?;
    }

    Ok(Json(json!({ "cleared": true })))
}
