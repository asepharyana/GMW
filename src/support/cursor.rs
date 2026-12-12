use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cursor {
    pub created_at: i64,
    pub id: String,
}

pub fn encode_cursor(created_at: i64, id: &str) -> String {
    let raw = serde_json::json!({ "c": created_at, "i": id }).to_string();
    URL_SAFE_NO_PAD.encode(raw.as_bytes())
}

pub fn decode_cursor(cursor: &str) -> Option<Cursor> {
    let bytes = URL_SAFE_NO_PAD.decode(cursor.trim()).ok()?;
    let val: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let created_at = val.get("c")?.as_i64()?;
    let id = val.get("i")?.as_str()?.to_string();
    if id.is_empty() {
        return None;
    }
    Some(Cursor { created_at, id })
}
