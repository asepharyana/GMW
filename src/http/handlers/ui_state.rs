use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use laravel::db;
use laravel::prelude::*;
use serde_json::{Value, json};

#[laravel::input]
#[validate(anyone)]
pub struct UiStateUpdateInput {
    #[validate(required)]
    pub key: String,
    #[validate(required)]
    pub value: String,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub async fn get_state() -> Json<Value> {
    let rows = db::query!("SELECT key, value FROM ui_state")
        .select()
        .await
        .unwrap_or_default();

    let mut map = HashMap::new();
    for r in rows {
        if let (Ok(k), Ok(v)) = (r.try_get::<String>("key"), r.try_get::<String>("value")) {
            map.insert(k, v);
        }
    }
    Json(json!(map))
}

pub async fn update_state(Valid(input): Valid<UiStateUpdateInput>) -> laravel::Result<Json<Value>> {
    let ts = now_ms();
    db::query!(
        "INSERT INTO ui_state (key, value, updated_at)
         VALUES ({input.key}, {input.value}, {ts})
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at"
    )
    .insert()
    .await?;

    Ok(Json(json!({ "updated": true })))
}
