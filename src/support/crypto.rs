use aes_gcm::aead::consts::U12;
use aes_gcm::aead::{Aead, Generate, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use laravel::db;

pub const ENC_PREFIX: &str = "enc:v1:";
const NONCE_LEN: usize = 12;

/// A failure to encrypt a value for storage.
#[derive(Debug)]
pub enum CryptoError {
    /// AES-256-GCM rejected the plaintext (practically only a size limit).
    Encrypt(String),
}

impl std::fmt::Display for CryptoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Encrypt(err) => write!(f, "encryption failed: {err}"),
        }
    }
}

impl std::error::Error for CryptoError {}

#[derive(Clone)]
pub struct DataCipher {
    key: Option<[u8; 32]>,
}

impl std::fmt::Debug for DataCipher {
    /// Never print the key material: a derived `Debug` would expose the raw
    /// AES-256 key through any log line or panic message that formats it.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DataCipher")
            .field("key", &self.key.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}

impl DataCipher {
    pub fn disabled() -> Self {
        Self { key: None }
    }

    pub fn from_env_str(raw: Option<&str>) -> Result<Self, String> {
        let Some(raw) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(Self { key: None });
        };

        let decoded = if let Some(b64) = raw.strip_prefix("base64:") {
            STANDARD
                .decode(b64.trim())
                .map_err(|e| format!("DATA_ENCRYPTION_KEY invalid base64: {e}"))?
        } else if raw.len() == 64 && raw.chars().all(|c| c.is_ascii_hexdigit()) {
            (0..64)
                .step_by(2)
                .map(|i| u8::from_str_radix(&raw[i..i + 2], 16))
                .collect::<Result<Vec<u8>, _>>()
                .map_err(|e| format!("DATA_ENCRYPTION_KEY invalid hex: {e}"))?
        } else {
            STANDARD
                .decode(raw)
                .map_err(|e| format!("DATA_ENCRYPTION_KEY must be 64-char hex or base64(32 bytes): {e}"))?
        };

        let key: [u8; 32] = decoded
            .try_into()
            .map_err(|_| "DATA_ENCRYPTION_KEY must decode to exactly 32 bytes (256 bits)".to_string())?;
        Ok(Self { key: Some(key) })
    }

    pub fn is_enabled(&self) -> bool {
        self.key.is_some()
    }

    /// Encrypt `plaintext` for storage.
    ///
    /// Returns an error rather than the plaintext when encryption is configured
    /// but fails: silently storing the cleartext would leak exactly what the
    /// cipher exists to protect, and the caller would never know.
    pub fn encrypt(&self, plaintext: &str) -> Result<String, CryptoError> {
        let Some(ref key_bytes) = self.key else {
            // Encryption is not configured at all; that is a deployment choice,
            // not a failure.
            return Ok(plaintext.to_string());
        };
        if plaintext.is_empty() || plaintext.starts_with(ENC_PREFIX) {
            return Ok(plaintext.to_string());
        }
        let cipher = Aes256Gcm::new_from_slice(key_bytes).expect("32-byte key");
        // 0.11 generates random bytes through `Generate`; the wire format stays
        // nonce(12) || ciphertext, so data written by 0.10 still decrypts.
        let nonce_bytes: [u8; NONCE_LEN] = Generate::generate();
        let nonce = Nonce::<U12>::try_from(nonce_bytes.as_slice()).expect("12-byte nonce");
        match cipher.encrypt(&nonce, plaintext.as_bytes()) {
            Ok(ct) => {
                let mut combined = Vec::with_capacity(NONCE_LEN + ct.len());
                combined.extend_from_slice(&nonce_bytes);
                combined.extend_from_slice(&ct);
                Ok(format!("{ENC_PREFIX}{}", STANDARD.encode(combined)))
            }
            Err(err) => {
                tracing::error!(%err, "AES-256-GCM encryption failed");
                Err(CryptoError::Encrypt(err.to_string()))
            }
        }
    }

    pub fn decrypt(&self, stored: &str) -> String {
        if !stored.starts_with(ENC_PREFIX) {
            return stored.to_string();
        }
        let Some(ref key_bytes) = self.key else {
            return "[encrypted]".to_string();
        };
        let payload = &stored[ENC_PREFIX.len()..];
        let Ok(raw) = STANDARD.decode(payload) else {
            tracing::warn!("Failed to base64-decode encrypted field");
            return "[encrypted]".to_string();
        };
        if raw.len() <= NONCE_LEN {
            return "[encrypted]".to_string();
        }
        let (nonce_bytes, ct) = raw.split_at(NONCE_LEN);
        let Ok(nonce) = Nonce::<U12>::try_from(nonce_bytes) else {
            tracing::warn!("Encrypted field has a malformed nonce");
            return "[encrypted]".to_string();
        };
        let cipher = Aes256Gcm::new_from_slice(key_bytes).expect("32-byte key");
        match cipher.decrypt(&nonce, ct) {
            Ok(pt) => String::from_utf8(pt).unwrap_or_else(|_| "[encrypted]".to_string()),
            Err(err) => {
                tracing::warn!(%err, "AES-256-GCM decryption failed");
                "[encrypted]".to_string()
            }
        }
    }

    pub fn encrypt_opt(&self, val: Option<&str>) -> Result<Option<String>, CryptoError> {
        match val {
            Some(s) => self.encrypt(s).map(Some),
            None => Ok(None),
        }
    }

    pub fn decrypt_opt(&self, val: Option<String>) -> Option<String> {
        val.map(|s| self.decrypt(&s))
    }

    pub fn encrypt_string_vec(&self, items: &[String]) -> Result<Vec<String>, CryptoError> {
        items.iter().map(|s| self.encrypt(s)).collect()
    }

    pub fn decrypt_string_vec(&self, items: Vec<String>) -> Vec<String> {
        items.into_iter().map(|s| self.decrypt(&s)).collect()
    }
}

pub async fn run_encryption_backfill(cipher: DataCipher) {
    if !cipher.is_enabled() {
        return;
    }

    let mut total_messages = 0usize;
    loop {
        let rows = match db::query!(
            "SELECT id, content, edited_content
             FROM messages
             WHERE (content <> '' AND content NOT LIKE 'enc:v1:%')
                OR (edited_content IS NOT NULL AND edited_content <> '' AND edited_content NOT LIKE 'enc:v1:%')
             LIMIT 500"
        )
        .select()
        .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::warn!(%err, "Encryption backfill failed querying messages");
                break;
            }
        };
        if rows.is_empty() {
            break;
        }
        for row in &rows {
            let id: String = match row.try_get("id") {
                Ok(v) => v,
                Err(_) => continue,
            };
            let content: String = row.try_get("content").unwrap_or_default();
            let edited: Option<String> = row.try_get("edited_content").ok().flatten();
            let Ok(enc_content) = cipher.encrypt(&content) else {
                continue;
            };
            let Ok(enc_edited) = cipher.encrypt_opt(edited.as_deref()) else {
                continue;
            };
            let _ = db::query!(
                "UPDATE messages SET content = {enc_content}, edited_content = {enc_edited} WHERE id = {id}"
            )
            .update()
            .await;
            total_messages += 1;
        }
        tokio::task::yield_now().await;
    }

    let mut total_edits = 0usize;
    loop {
        let rows = match db::query!(
            "SELECT id, old_content
             FROM message_edits
             WHERE old_content <> '' AND old_content NOT LIKE 'enc:v1:%'
             LIMIT 500"
        )
        .select()
        .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::warn!(%err, "Encryption backfill failed querying message_edits");
                break;
            }
        };
        if rows.is_empty() {
            break;
        }
        for row in &rows {
            let id: i64 = match row.try_get("id") {
                Ok(v) => v,
                Err(_) => continue,
            };
            let old_content: String = row.try_get("old_content").unwrap_or_default();
            let Ok(enc_old) = cipher.encrypt(&old_content) else {
                continue;
            };
            let _ = db::query!("UPDATE message_edits SET old_content = {enc_old} WHERE id = {id}")
                .update()
                .await;
            total_edits += 1;
        }
        tokio::task::yield_now().await;
    }

    let mut total_verdicts = 0usize;
    loop {
        let rows = match db::query!(
            "SELECT message_id, analysis, evidence::text AS evidence_json
             FROM verdicts
             WHERE analysis <> '' AND analysis NOT LIKE 'enc:v1:%'
             LIMIT 500"
        )
        .select()
        .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::warn!(%err, "Encryption backfill failed querying verdicts");
                break;
            }
        };
        if rows.is_empty() {
            break;
        }
        for row in &rows {
            let msg_id: String = match row.try_get("message_id") {
                Ok(v) => v,
                Err(_) => continue,
            };
            let analysis: String = row.try_get("analysis").unwrap_or_default();
            let evidence_json_raw: String = row.try_get("evidence_json").unwrap_or_else(|_| "[]".to_string());
            let evidence_vec: Vec<String> = serde_json::from_str(&evidence_json_raw).unwrap_or_default();
            let Ok(enc_analysis) = cipher.encrypt(&analysis) else {
                continue;
            };
            let Ok(enc_evidence) = cipher.encrypt_string_vec(&evidence_vec) else {
                continue;
            };
            let enc_evidence_json = serde_json::to_string(&enc_evidence).unwrap_or_else(|_| "[]".to_string());
            let _ = db::query!(
                "UPDATE verdicts
                 SET analysis = {enc_analysis},
                     evidence = {enc_evidence_json}::jsonb
                 WHERE message_id = {msg_id}"
            )
            .update()
            .await;
            total_verdicts += 1;
        }
        tokio::task::yield_now().await;
    }

    let mut total_chatbot = 0usize;
    loop {
        let rows = match db::query!(
            "SELECT id::text AS id, user_message, bot_response
             FROM chatbot_messages
             WHERE (user_message <> '' AND user_message NOT LIKE 'enc:v1:%')
                OR (bot_response <> '' AND bot_response NOT LIKE 'enc:v1:%')
             LIMIT 500"
        )
        .select()
        .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::warn!(%err, "Encryption backfill failed querying chatbot_messages");
                break;
            }
        };
        if rows.is_empty() {
            break;
        }
        for row in &rows {
            let id: String = match row.try_get("id") {
                Ok(v) => v,
                Err(_) => continue,
            };
            let user_message: String = row.try_get("user_message").unwrap_or_default();
            let bot_response: String = row.try_get("bot_response").unwrap_or_default();
            let Ok(enc_user) = cipher.encrypt(&user_message) else {
                continue;
            };
            let Ok(enc_reply) = cipher.encrypt(&bot_response) else {
                continue;
            };
            let _ = db::query!(
                "UPDATE chatbot_messages SET user_message = {enc_user}, bot_response = {enc_reply} WHERE id = {id}::uuid"
            )
            .update()
            .await;
            total_chatbot += 1;
        }
        tokio::task::yield_now().await;
    }

    let mut total_verdict_reasons = 0usize;
    loop {
        let rows = match db::query!(
            "SELECT message_id, reason
             FROM verdicts
             WHERE reason IS NOT NULL AND reason <> '' AND reason NOT LIKE 'enc:v1:%'
             LIMIT 500"
        )
        .select()
        .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::warn!(%err, "Encryption backfill failed querying verdict reasons");
                break;
            }
        };
        if rows.is_empty() {
            break;
        }
        for row in &rows {
            let Ok(message_id) = row.try_get::<String>("message_id") else {
                continue;
            };
            let reason: String = row.try_get("reason").unwrap_or_default();
            let Ok(enc_reason) = cipher.encrypt(&reason) else {
                continue;
            };
            let _ = db::query!("UPDATE verdicts SET reason = {enc_reason} WHERE message_id = {message_id}")
                .update()
                .await;
            total_verdict_reasons += 1;
        }
        tokio::task::yield_now().await;
    }

    let mut total_action_reasons = 0usize;
    loop {
        let rows = match db::query!(
            "SELECT id, reason
             FROM moderation_actions
             WHERE reason IS NOT NULL AND reason <> '' AND reason NOT LIKE 'enc:v1:%'
             LIMIT 500"
        )
        .select()
        .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::warn!(%err, "Encryption backfill failed querying moderation action reasons");
                break;
            }
        };
        if rows.is_empty() {
            break;
        }
        for row in &rows {
            let Ok(id) = row.try_get::<String>("id") else {
                continue;
            };
            let reason: String = row.try_get("reason").unwrap_or_default();
            let Ok(enc_reason) = cipher.encrypt(&reason) else {
                continue;
            };
            let _ = db::query!("UPDATE moderation_actions SET reason = {enc_reason} WHERE id = {id}")
                .update()
                .await;
            total_action_reasons += 1;
        }
        tokio::task::yield_now().await;
    }

    let mut total_summaries = 0usize;
    loop {
        let rows = match db::query!(
            "SELECT user_id, guild_id, day, username, summary
             FROM user_daily_summaries
             WHERE (summary <> '' AND summary NOT LIKE 'enc:v1:%')
                OR (username <> '' AND username NOT LIKE 'enc:v1:%')
             LIMIT 500"
        )
        .select()
        .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::warn!(%err, "Encryption backfill failed querying user daily summaries");
                break;
            }
        };
        if rows.is_empty() {
            break;
        }
        for row in &rows {
            let (Ok(user_id), Ok(guild_id), Ok(day)) = (
                row.try_get::<String>("user_id"),
                row.try_get::<String>("guild_id"),
                row.try_get::<String>("day"),
            ) else {
                continue;
            };
            let Ok(enc_username) = cipher.encrypt(&row.try_get::<String>("username").unwrap_or_default()) else {
                continue;
            };
            let Ok(enc_summary) = cipher.encrypt(&row.try_get::<String>("summary").unwrap_or_default()) else {
                continue;
            };
            let _ = db::query!(
                "UPDATE user_daily_summaries
                 SET username = {enc_username}, summary = {enc_summary}
                 WHERE user_id = {user_id} AND guild_id = {guild_id} AND day = {day}"
            )
            .update()
            .await;
            total_summaries += 1;
        }
        tokio::task::yield_now().await;
    }

    tracing::info!(
        total_messages,
        total_edits,
        total_verdicts,
        total_chatbot,
        total_verdict_reasons,
        total_action_reasons,
        total_summaries,
        "AES-256-GCM encryption backfill completed"
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY_HEX: &str = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";

    fn cipher() -> DataCipher {
        DataCipher::from_env_str(Some(KEY_HEX)).expect("valid 32-byte key")
    }

    #[test]
    fn round_trip_preserves_plaintext() {
        let c = cipher();
        for msg in ["", "halo dunia", "emoji 🎉 and ünïcode", &"x".repeat(4096)] {
            let stored = c.encrypt(msg).expect("encrypt");
            assert_eq!(c.decrypt(&stored), msg, "round trip failed for {msg:?}");
        }
    }

    #[test]
    fn empty_and_already_prefixed_are_left_alone() {
        let c = cipher();
        assert_eq!(c.encrypt("").expect("encrypt"), "");
        let once = c.encrypt("secret").expect("encrypt");
        assert_eq!(c.encrypt(&once).expect("encrypt"), once, "must not double-encrypt");
    }

    #[test]
    fn wire_format_is_nonce_then_ciphertext() {
        let c = cipher();
        let stored = c.encrypt("payload").expect("encrypt");
        let raw = STANDARD.decode(stored.strip_prefix(ENC_PREFIX).unwrap()).unwrap();
        // 12-byte nonce + 7 bytes ciphertext + 16-byte GCM tag
        assert_eq!(raw.len(), NONCE_LEN + "payload".len() + 16);
    }

    /// Ciphertext written by aes-gcm 0.10 must still decrypt after the 0.11
    /// upgrade, or every stored message body becomes `[encrypted]`.
    ///
    /// The vector is real output from aes-gcm 0.10.3 (nonce 01..0c, key 00..1f),
    /// not a shape stand-in: it is the only way to prove the wire format did not
    /// change underneath the upgrade.
    #[test]
    fn decrypts_ciphertext_from_the_previous_version() {
        let c = cipher();
        let legacy = "enc:v1:AQIDBAUGBwgJCgsMaY89tI/t0PYt2w8ocXfKTjAsjN6nQ2H1vBQHSwZ7pnHYVcmHWpjCSg==";
        assert_eq!(c.decrypt(legacy), "legacy payload from 0.10");
    }

    /// The whole point of returning `Result`: a configured cipher that fails must
    /// never hand back the cleartext, because the caller would store it thinking
    /// the value was protected.
    #[test]
    fn encrypt_returns_result_and_never_plaintext_on_failure() {
        let c = cipher();
        // A successful encryption is prefixed, never the raw input.
        let stored = c.encrypt("rahasia").expect("encrypt");
        assert_ne!(stored, "rahasia");
        assert!(stored.starts_with(ENC_PREFIX));

        // The signature is what enforces the contract at every call site: the
        // failure branch yields Err, not the plaintext, so `?` or an explicit
        // match is mandatory. Pin the type so a regression to `String` fails
        // to compile here too.
        let _: Result<String, CryptoError> = c.encrypt("rahasia");
    }

    #[test]
    fn wrong_key_does_not_yield_plaintext() {
        let a = cipher();
        let stored = a.encrypt("classified").expect("encrypt");
        let other =
            DataCipher::from_env_str(Some("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff")).unwrap();
        assert_eq!(other.decrypt(&stored), "[encrypted]");
    }

    #[test]
    fn disabled_cipher_marks_values_as_encrypted() {
        let c = DataCipher::disabled();
        assert_eq!(c.decrypt("enc:v1:whatever"), "[encrypted]");
    }
}
