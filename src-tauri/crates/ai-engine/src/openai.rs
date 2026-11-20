//! OpenAI Chat Completions provider. Streams SSE responses.
//!
//! We deliberately use `reqwest` + manual SSE parsing instead of pulling in
//! the official `async-openai` crate: it gives us tighter control over
//! cancellation and lets us share the streaming path with the other
//! providers.

use std::time::Duration;

use async_trait::async_trait;
use futures::StreamExt;
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};

use crate::prompt::build_messages;
use crate::provider::{
    parse_commit_message, CommitMessageChunk, CommitMessageRequest, CommitMessageResult,
    LlmProvider,
};
use crate::{LlmError, LlmResult};

/// Default model. Users can override via settings.
pub const DEFAULT_MODEL: &str = "gpt-4o-mini";

/// Upper bound on generated tokens.
const MAX_TOKENS: u32 = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum OpenAiApiType {
    #[default]
    ChatCompletions,
    Responses,
}

impl OpenAiApiType {
    pub fn from_str_opt(s: Option<&str>) -> Self {
        match s.map(|v| v.trim().to_lowercase()).as_deref() {
            Some("responses") | Some("/v1/responses") => Self::Responses,
            _ => Self::ChatCompletions,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::ChatCompletions => "chat_completions",
            Self::Responses => "responses",
        }
    }
}

#[derive(Debug, Clone)]
pub struct OpenAiProvider {
    api_key: SecretString,
    model: String,
    base_url: String,
    api_type: OpenAiApiType,
    http: reqwest::Client,
}

impl OpenAiProvider {
    pub fn new(api_key: SecretString) -> Self {
        Self::with_model(api_key, DEFAULT_MODEL.to_string())
    }

    pub fn with_model(api_key: SecretString, model: String) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .connect_timeout(Duration::from_secs(10))
            .build()
            .expect("reqwest client should build");
        Self {
            api_key,
            model,
            base_url: "https://api.openai.com/v1".to_string(),
            api_type: OpenAiApiType::ChatCompletions,
            http,
        }
    }

    pub fn with_base_url(mut self, base_url: impl Into<String>) -> Self {
        self.base_url = base_url.into();
        self
    }

    pub fn with_api_type(mut self, api_type: OpenAiApiType) -> Self {
        self.api_type = api_type;
        self
    }

    pub fn with_user_agent(mut self, user_agent: impl Into<String>) -> Self {
        let clean = crate::clean_user_agent(&user_agent.into());
        self.http = reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .connect_timeout(Duration::from_secs(10))
            .user_agent(clean)
            .build()
            .expect("reqwest client should build");
        self
    }

    fn endpoint_url(&self, api_type: OpenAiApiType) -> String {
        let base = self.base_url.trim_end_matches('/');
        match api_type {
            OpenAiApiType::Responses => {
                if base.ends_with("/responses") {
                    base.to_string()
                } else if let Some(prefix) = base.strip_suffix("/chat/completions") {
                    format!("{prefix}/responses")
                } else {
                    format!("{base}/responses")
                }
            }
            OpenAiApiType::ChatCompletions => {
                if base.ends_with("/chat/completions") {
                    base.to_string()
                } else if let Some(prefix) = base.strip_suffix("/responses") {
                    format!("{prefix}/chat/completions")
                } else {
                    format!("{base}/chat/completions")
                }
            }
        }
    }

    async fn generate_with_api_type(
        &self,
        req: &CommitMessageRequest,
        on_chunk: &mut (dyn FnMut(CommitMessageChunk) + Send),
        api_type: OpenAiApiType,
    ) -> LlmResult<CommitMessageResult> {
        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            model = %self.model,
            api_type = api_type.as_str(),
            diff_chars = req.diff.len(),
            recent_commits = req.recent_commits.len(),
            "openai: building request",
        );

        let messages = build_messages(req);
        let chat_messages: Vec<ChatMessage<'_>> = messages
            .iter()
            .map(|(role, content)| ChatMessage {
                role: role.as_str(),
                content: content.as_str(),
            })
            .collect();

        let url = self.endpoint_url(api_type);
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {}", self.api_key.expose_secret()))
                .map_err(|e| LlmError::Invalid(format!("auth header: {e}")))?,
        );

        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            url = %url,
            api_type = api_type.as_str(),
            "openai: sending POST request",
        );

        let req_builder = self.http.post(&url).headers(headers);
        let resp = match api_type {
            OpenAiApiType::ChatCompletions => {
                let body = ChatRequest {
                    model: &self.model,
                    stream: true,
                    messages: chat_messages,
                    max_tokens: MAX_TOKENS,
                    temperature: 0.2,
                };
                req_builder.json(&body).send().await?
            }
            OpenAiApiType::Responses => {
                let body = ResponsesRequest {
                    model: &self.model,
                    stream: true,
                    input: chat_messages,
                    max_output_tokens: MAX_TOKENS,
                    temperature: 0.2,
                };
                req_builder.json(&body).send().await?
            }
        };

        let status = resp.status();
        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            status = status.as_u16(),
            success = status.is_success(),
            "openai: HTTP response received",
        );

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            // If the server rejected /v1/chat/completions indicating /v1/responses is required,
            // automatically retry with OpenAiApiType::Responses!
            if api_type == OpenAiApiType::ChatCompletions
                && (body.contains("/v1/responses")
                    || body.contains("/responses")
                    || body.contains("API Responses"))
            {
                tracing::warn!(
                    target: "ai_engine",
                    "server requires /v1/responses (Responses API); automatically falling back to responses endpoint",
                );
                return Box::pin(self.generate_with_api_type(
                    req,
                    on_chunk,
                    OpenAiApiType::Responses,
                ))
                .await;
            }

            tracing::error!(
                target: "ai_engine",
                provider = self.name(),
                status = status.as_u16(),
                body = %body.chars().take(2_000).collect::<String>(),
                "openai: non-success response",
            );
            return Err(LlmError::Provider(crate::format_provider_error(
                self.name(),
                status,
                &body,
            )));
        }

        let mut stream = resp.bytes_stream();
        let mut buf: Vec<u8> = Vec::new();
        let mut full = String::new();

        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            "openai: stream started",
        );

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res?;
            buf.extend_from_slice(&chunk);

            while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                let line: Vec<u8> = buf.drain(..=pos).collect();
                let line = std::str::from_utf8(&line).unwrap_or("");
                let line = line.trim_end_matches('\n').trim_end_matches('\r');

                if line.is_empty() || !line.starts_with("data:") {
                    continue;
                }
                let payload = line.trim_start_matches("data:").trim();
                if payload == "[DONE]" {
                    let result = parse_commit_message(&full);
                    on_chunk(CommitMessageChunk::Done {
                        full_text: full.clone(),
                    });
                    return Ok(result);
                }

                if let Ok(err_val) = serde_json::from_str::<serde_json::Value>(payload) {
                    if let Some(err_msg) = err_val
                        .get("error")
                        .and_then(|e| e.get("message"))
                        .and_then(|m| m.as_str())
                    {
                        return Err(LlmError::Provider(format!("openai error: {err_msg}")));
                    }

                    // 1) Chat Completions: choices[].delta.content
                    let mut found_text = false;
                    if let Some(choices) = err_val.get("choices").and_then(|c| c.as_array()) {
                        for choice in choices {
                            if let Some(text) = choice
                                .get("delta")
                                .and_then(|d| d.get("content"))
                                .and_then(|c| c.as_str())
                            {
                                if !text.is_empty() {
                                    full.push_str(text);
                                    on_chunk(CommitMessageChunk::Delta {
                                        text: text.to_string(),
                                    });
                                    found_text = true;
                                }
                            }
                        }
                    }

                    // 2) Responses API: response.output_text.delta or top-level delta
                    if !found_text {
                        if let Some(delta) = err_val.get("delta").and_then(|d| d.as_str()) {
                            if !delta.is_empty() {
                                full.push_str(delta);
                                on_chunk(CommitMessageChunk::Delta {
                                    text: delta.to_string(),
                                });
                            }
                        }
                    }

                    // 3) Responses API: check completion event
                    if let Some(t) = err_val.get("type").and_then(|t| t.as_str()) {
                        if t == "response.completed" || t == "response.done" {
                            let result = parse_commit_message(&full);
                            on_chunk(CommitMessageChunk::Done {
                                full_text: full.clone(),
                            });
                            return Ok(result);
                        }
                    }
                }
            }
        }

        // Stream ended without explicit [DONE]; return full buffer
        let result = parse_commit_message(&full);
        on_chunk(CommitMessageChunk::Done {
            full_text: full.clone(),
        });
        Ok(result)
    }
}

#[derive(Debug, Serialize)]
struct ResponsesRequest<'a> {
    model: &'a str,
    stream: bool,
    input: Vec<ChatMessage<'a>>,
    max_output_tokens: u32,
    temperature: f32,
}

#[derive(Debug, Serialize)]
struct ChatRequest<'a> {
    model: &'a str,
    stream: bool,
    messages: Vec<ChatMessage<'a>>,
    /// Cap on generated tokens — commit messages are short but a body with
    /// several bullets needs headroom.
    max_tokens: u32,
    /// Low temperature keeps the output deterministic and on-format.
    temperature: f32,
}

#[derive(Debug, Serialize)]
struct ChatMessage<'a> {
    role: &'a str,
    content: &'a str,
}

#[async_trait]
impl LlmProvider for OpenAiProvider {
    fn name(&self) -> &'static str {
        "openai"
    }

    fn model(&self) -> &str {
        &self.model
    }

    async fn generate(
        &self,
        req: &CommitMessageRequest,
        on_chunk: &mut (dyn FnMut(CommitMessageChunk) + Send),
    ) -> LlmResult<CommitMessageResult> {
        self.generate_with_api_type(req, on_chunk, self.api_type)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_metadata() {
        let p = OpenAiProvider::new(SecretString::new("sk-test".into()));
        assert_eq!(p.name(), "openai");
        assert_eq!(p.model(), DEFAULT_MODEL);
    }

    #[test]
    fn test_api_type_from_str() {
        assert_eq!(
            OpenAiApiType::from_str_opt(Some("responses")),
            OpenAiApiType::Responses
        );
        assert_eq!(
            OpenAiApiType::from_str_opt(Some("Responses")),
            OpenAiApiType::Responses
        );
        assert_eq!(
            OpenAiApiType::from_str_opt(Some("chat_completions")),
            OpenAiApiType::ChatCompletions
        );
        assert_eq!(
            OpenAiApiType::from_str_opt(None),
            OpenAiApiType::ChatCompletions
        );
        assert_eq!(
            OpenAiApiType::from_str_opt(Some("unknown")),
            OpenAiApiType::ChatCompletions
        );
    }

    #[test]
    fn test_endpoint_url_resolution() {
        let p = OpenAiProvider::new(SecretString::new("sk-test".into()));
        assert_eq!(
            p.endpoint_url(OpenAiApiType::ChatCompletions),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            p.endpoint_url(OpenAiApiType::Responses),
            "https://api.openai.com/v1/responses"
        );

        let p_custom = OpenAiProvider::new(SecretString::new("sk-test".into()))
            .with_base_url("https://custom-gateway.io/v1");
        assert_eq!(
            p_custom.endpoint_url(OpenAiApiType::ChatCompletions),
            "https://custom-gateway.io/v1/chat/completions"
        );
        assert_eq!(
            p_custom.endpoint_url(OpenAiApiType::Responses),
            "https://custom-gateway.io/v1/responses"
        );

        let p_raw = OpenAiProvider::new(SecretString::new("sk-test".into()))
            .with_base_url("https://custom-gateway.io");
        assert_eq!(
            p_raw.endpoint_url(OpenAiApiType::Responses),
            "https://custom-gateway.io/responses"
        );
        assert_eq!(
            p_raw.endpoint_url(OpenAiApiType::ChatCompletions),
            "https://custom-gateway.io/chat/completions"
        );
    }
}
