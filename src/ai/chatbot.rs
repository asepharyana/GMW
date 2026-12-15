use std::time::Duration;

use laravel::db;
use serde_json::{Value, json};

use crate::ai::client::AiClient;
use crate::support::crypto::DataCipher;

pub fn tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "type": "function",
            "function": {
                "name": "get_server_stats",
                "description": "Ambil statistik ringkas server/guild: total pesan, user aktif, jumlah pesan deleted dan clean.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "guildId": { "type": "string" }
                    }
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "get_top_flagged",
                "description": "Ambil pesan yang di-flag AI beserta alasan dan status keputusan.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "limit": { "type": "number" }
                    }
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "search_users",
                "description": "Cari akun anggota berdasarkan username yang tersimpan pada pesan server.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string" },
                        "limit": { "type": "number" }
                    },
                    "required": ["query"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "search_messages",
                "description": "Cari pesan berdasarkan kata kunci di isi pesan.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string" },
                        "limit": { "type": "number" }
                    },
                    "required": ["query"]
                }
            }
        }),
    ]
}

pub fn tool_catalog() -> String {
    let names: Vec<String> = tool_definitions()
        .into_iter()
        .filter_map(|t| {
            let name = t.pointer("/function/name")?.as_str()?;
            let desc = t.pointer("/function/description")?.as_str()?;
            Some(format!("- {name} → {desc}"))
        })
        .collect();
    format!(
        "TOOLS YANG TERSEDIA (panggil saat user tanya soal data server):\n{}",
        names.join("\n")
    )
}

async fn execute_tool(cipher: &DataCipher, name: &str, args_json: &str) -> Value {
    let args: Value = serde_json::from_str(args_json).unwrap_or_default();
    match name {
        "get_server_stats" => {
            let row = db::query!(
                "SELECT COUNT(*)::int AS total_messages,
                        COUNT(DISTINCT user_id)::int AS active_users
                 FROM messages WHERE deleted_at IS NULL AND ai_status <> 'skipped'"
            )
            .select_one()
            .await
            .ok()
            .flatten();

            if let Some(r) = row {
                json!({
                    "total_messages": r.try_get::<i32>("total_messages").unwrap_or(0),
                    "active_users": r.try_get::<i32>("active_users").unwrap_or(0),
                })
            } else {
                json!({ "error": "failed to query stats" })
            }
        }
        "get_top_flagged" => {
            let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(5).clamp(1, 20);
            let rows = db::query!(
                "SELECT m.id, m.username, v.status, v.reason
                 FROM verdicts v
                 JOIN messages m ON m.id = v.message_id
                 WHERE v.status = 'deleted'
                   AND m.ai_status <> 'skipped'
                 ORDER BY v.created_at DESC
                 LIMIT {limit}"
            )
            .select()
            .await
            .unwrap_or_default();

            let items: Vec<Value> = rows
                .into_iter()
                .map(|r| {
                    json!({
                        "id": r.try_get::<String>("id").unwrap_or_default(),
                        "username": r.try_get::<String>("username").unwrap_or_default(),
                        "status": r.try_get::<String>("status").unwrap_or_default(),
                        "reason": cipher.decrypt_opt(r.try_get("reason").ok().flatten()),
                    })
                })
                .collect();
            json!({ "flagged": items })
        }
        "search_users" => {
            let q = args.get("query").and_then(Value::as_str).unwrap_or("").trim();
            let pattern = format!("%{q}%");
            let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(5).clamp(1, 20);
            let rows = db::query!(
                "SELECT user_id, MAX(username) AS username, COUNT(*)::int AS message_count
                 FROM messages
                 WHERE username ILIKE {pattern} AND deleted_at IS NULL AND ai_status <> 'skipped'
                 GROUP BY user_id
                 ORDER BY message_count DESC
                 LIMIT {limit}"
            )
            .select()
            .await
            .unwrap_or_default();

            let items: Vec<Value> = rows
                .into_iter()
                .map(|r| {
                    json!({
                        "user_id": r.try_get::<String>("user_id").unwrap_or_default(),
                        "username": r.try_get::<String>("username").unwrap_or_default(),
                        "message_count": r.try_get::<i32>("message_count").unwrap_or(0),
                    })
                })
                .collect();
            json!({ "users": items })
        }
        "search_messages" => {
            let q = args.get("query").and_then(Value::as_str).unwrap_or("").trim();
            let pattern = if cipher.is_enabled() {
                "%".to_string()
            } else {
                format!("%{q}%")
            };
            let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(5).clamp(1, 20);
            let is_encrypted = cipher.is_enabled();
            let fetch_limit = if is_encrypted { 500 } else { limit };
            let rows = db::query!(
                "SELECT id, username, COALESCE(edited_content, content) AS content, created_at
                 FROM messages
                 WHERE deleted_at IS NULL AND ai_status <> 'skipped'
                   AND ({is_encrypted} OR COALESCE(edited_content, content) ILIKE {pattern})
                 ORDER BY created_at DESC
                 LIMIT {fetch_limit}"
            )
            .select()
            .await
            .unwrap_or_default();

            let needle = q.to_lowercase();
            let items: Vec<Value> = rows
                .into_iter()
                .filter_map(|r| {
                    let content = cipher.decrypt(&r.try_get::<String>("content").unwrap_or_default());
                    if cipher.is_enabled() && !needle.is_empty() && !content.to_lowercase().contains(&needle) {
                        return None;
                    }
                    Some(json!({
                        "id": r.try_get::<String>("id").unwrap_or_default(),
                        "username": r.try_get::<String>("username").unwrap_or_default(),
                        "content": content,
                        "created_at": r.try_get::<i64>("created_at").unwrap_or(0),
                    }))
                })
                .take(limit as usize)
                .collect();
            json!({ "messages": items })
        }
        _ => json!({ "error": format!("Unknown tool: {name}") }),
    }
}

pub async fn send_message(
    ai: &AiClient,
    cipher: &DataCipher,
    user_id: &str,
    user_message: &str,
) -> laravel::Result<String> {
    if !ai.is_configured() {
        return Ok("AI_LLM_API_KEY belum dikonfigurasi.".to_string());
    }

    let system = format!(
        "Kamu adalah asisten pengawas server Discord GMW. Jawab singkat, akurat, dan berdasarkan data.\n{}",
        tool_catalog()
    );
    let mut messages = vec![
        json!({ "role": "system", "content": system }),
        json!({ "role": "user", "content": user_message }),
    ];
    let tools = tool_definitions();
    let mut final_reply = String::new();

    for _ in 0..5 {
        let resp = ai
            .chat_with_tools(&messages, &tools, 800, Duration::from_secs(30))
            .await
            .map_err(|e| laravel::Error::msg(e.to_string()))?;

        if resp.tool_calls.is_empty() {
            final_reply = resp.content.unwrap_or_default();
            break;
        }

        let tc_json: Vec<Value> = resp
            .tool_calls
            .iter()
            .map(|tc| {
                json!({
                    "id": tc.id,
                    "type": "function",
                    "function": { "name": tc.name, "arguments": tc.arguments }
                })
            })
            .collect();
        messages.push(json!({
            "role": "assistant",
            "content": resp.content,
            "tool_calls": tc_json,
        }));

        for tc in resp.tool_calls {
            let result = execute_tool(cipher, &tc.name, &tc.arguments).await;
            messages.push(json!({
                "role": "tool",
                "tool_call_id": tc.id,
                "content": result.to_string(),
            }));
        }
    }

    // Never fall back to plaintext: if the turn cannot be encrypted it is not
    // stored at all, and the failure is visible in the log.
    let (enc_user, enc_reply) = match (cipher.encrypt(user_message), cipher.encrypt(&final_reply)) {
        (Ok(u), Ok(r)) => (u, r),
        (Err(err), _) | (_, Err(err)) => {
            tracing::error!(%err, "Chatbot turn could not be encrypted; skipping persistence");
            return Ok(final_reply);
        }
    };
    if let Err(err) = db::query!(
        "INSERT INTO chatbot_messages (user_id, user_message, bot_response)
         VALUES ({user_id}, {enc_user}, {enc_reply})"
    )
    .insert()
    .await
    {
        // The reply already reached the user; losing this write silently means
        // the conversation history quietly stops growing.
        tracing::error!(%user_id, %err, "Failed to persist chatbot message");
    }

    Ok(final_reply)
}
