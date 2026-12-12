use std::time::Duration;

use serde_json::{Value, json};
use thiserror::Error;

use crate::config::gmw::GmwConfig;

#[derive(Debug, Error)]
pub enum AiError {
    #[error("AI_LLM_API_KEY is not configured")]
    MissingApiKey,
    #[error("HTTP error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("API returned status {0}: {1}")]
    ApiStatus(u16, String),
    #[error("Invalid API response: {0}")]
    InvalidResponse(String),
}

#[derive(Debug, Clone)]
pub struct LlmResponse {
    pub text: String,
    pub prompt_tokens: Option<i32>,
}

#[derive(Debug, Clone)]
pub struct ChatToolCall {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone)]
pub struct ChatCompletionResponse {
    pub content: Option<String>,
    pub tool_calls: Vec<ChatToolCall>,
}

#[derive(Clone)]
pub struct AiClient {
    http: reqwest::Client,
    text_base_url: String,
    text_api_key: Option<String>,
    text_model: String,
    vision_base_url: String,
    vision_api_key: Option<String>,
    vision_model: String,
    disable_thinking: bool,
}

impl AiClient {
    pub fn from_config(cfg: &GmwConfig) -> Self {
        Self {
            http: reqwest::Client::new(),
            text_base_url: cfg.ai_llm_base_url.trim_end_matches('/').to_string(),
            text_api_key: cfg.ai_llm_api_key.clone(),
            text_model: cfg.ai_llm_model.clone(),
            vision_base_url: cfg
                .ai_llm_vision_base_url
                .as_deref()
                .unwrap_or(&cfg.ai_llm_base_url)
                .trim_end_matches('/')
                .to_string(),
            vision_api_key: cfg.ai_llm_vision_api_key.clone().or_else(|| cfg.ai_llm_api_key.clone()),
            vision_model: cfg.ai_llm_vision_model.clone(),
            disable_thinking: cfg.ai_llm_disable_thinking,
        }
    }

    pub fn is_configured(&self) -> bool {
        self.text_api_key.is_some()
    }

    pub fn text_model(&self) -> &str {
        &self.text_model
    }

    pub async fn complete_text(
        &self,
        system: &str,
        user: &str,
        max_tokens: u32,
        timeout: Duration,
    ) -> Result<LlmResponse, AiError> {
        let api_key = self.text_api_key.as_deref().ok_or(AiError::MissingApiKey)?;

        let mut body = json!({
            "model": self.text_model,
            "messages": [
                { "role": "system", "content": system },
                { "role": "user", "content": user }
            ],
            "max_tokens": max_tokens,
            "temperature": 0.1
        });
        if self.disable_thinking
            && let Some(obj) = body.as_object_mut()
        {
            obj.insert("reasoning_effort".into(), json!("none"));
            obj.insert("chat_template_kwargs".into(), json!({ "enable_thinking": false }));
        }

        let resp = self
            .http
            .post(format!("{}/chat/completions", self.text_base_url))
            .bearer_auth(api_key)
            .json(&body)
            .timeout(timeout)
            .send()
            .await?;

        let status = resp.status();
        if !status.is_success() {
            let err_text = resp.text().await.unwrap_or_default();
            return Err(AiError::ApiStatus(status.as_u16(), err_text));
        }

        let payload: Value = resp.json().await?;
        let text = payload
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let prompt_tokens = payload
            .pointer("/usage/prompt_tokens")
            .and_then(Value::as_i64)
            .map(|n| n as i32);

        Ok(LlmResponse { text, prompt_tokens })
    }

    pub async fn complete_vision(
        &self,
        system: &str,
        text_prompt: &str,
        image_urls: &[String],
        timeout: Duration,
    ) -> Result<String, AiError> {
        let api_key = self.vision_api_key.as_deref().ok_or(AiError::MissingApiKey)?;

        let mut content_blocks = vec![json!({ "type": "text", "text": text_prompt })];
        for url in image_urls {
            content_blocks.push(json!({
                "type": "image_url",
                "image_url": { "url": url }
            }));
        }

        let mut body = json!({
            "model": self.vision_model,
            "messages": [
                { "role": "system", "content": system },
                { "role": "user", "content": content_blocks }
            ],
            "max_tokens": 600,
            "temperature": 0.1
        });
        if self.disable_thinking
            && let Some(obj) = body.as_object_mut()
        {
            obj.insert("reasoning_effort".into(), json!("none"));
            obj.insert("chat_template_kwargs".into(), json!({ "enable_thinking": false }));
        }

        let resp = self
            .http
            .post(format!("{}/chat/completions", self.vision_base_url))
            .bearer_auth(api_key)
            .json(&body)
            .timeout(timeout)
            .send()
            .await?;

        let status = resp.status();
        if !status.is_success() {
            let err_text = resp.text().await.unwrap_or_default();
            return Err(AiError::ApiStatus(status.as_u16(), err_text));
        }

        let payload: Value = resp.json().await?;
        Ok(payload
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string())
    }

    pub async fn chat_with_tools(
        &self,
        messages: &[Value],
        tools: &[Value],
        max_tokens: u32,
        timeout: Duration,
    ) -> Result<ChatCompletionResponse, AiError> {
        let api_key = self.text_api_key.as_deref().ok_or(AiError::MissingApiKey)?;

        let mut body = json!({
            "model": self.text_model,
            "messages": messages,
            "tools": tools,
            "max_tokens": max_tokens,
            "temperature": 0.3
        });
        if self.disable_thinking
            && let Some(obj) = body.as_object_mut()
        {
            obj.insert("reasoning_effort".into(), json!("none"));
            obj.insert("chat_template_kwargs".into(), json!({ "enable_thinking": false }));
        }

        let resp = self
            .http
            .post(format!("{}/chat/completions", self.text_base_url))
            .bearer_auth(api_key)
            .json(&body)
            .timeout(timeout)
            .send()
            .await?;

        let status = resp.status();
        if !status.is_success() {
            let err_text = resp.text().await.unwrap_or_default();
            return Err(AiError::ApiStatus(status.as_u16(), err_text));
        }

        let payload: Value = resp.json().await?;
        let msg = payload
            .pointer("/choices/0/message")
            .ok_or_else(|| AiError::InvalidResponse("missing choices[0].message".into()))?;

        let content = msg.get("content").and_then(Value::as_str).map(ToOwned::to_owned);

        let tool_calls = msg
            .get("tool_calls")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|tc| {
                        let id = tc.get("id")?.as_str()?.to_string();
                        let func = tc.get("function")?;
                        let name = func.get("name")?.as_str()?.to_string();
                        let arguments = func
                            .get("arguments")
                            .and_then(Value::as_str)
                            .unwrap_or("{}")
                            .to_string();
                        Some(ChatToolCall { id, name, arguments })
                    })
                    .collect()
            })
            .unwrap_or_default();

        Ok(ChatCompletionResponse { content, tool_calls })
    }
}
