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

#[derive(Debug, Clone)]
pub struct OpenAiProvider {
    api_key: SecretString,
    model: String,
    base_url: String,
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
            http,
        }
    }

    pub fn with_base_url(mut self, base_url: impl Into<String>) -> Self {
        self.base_url = base_url.into();
        self
    }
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

#[derive(Debug, Deserialize)]
struct StreamChunk {
    #[serde(default)]
    choices: Vec<StreamChoice>,
}

#[derive(Debug, Deserialize)]
struct StreamChoice {
    #[serde(default)]
    delta: StreamDelta,
    #[allow(dead_code)]
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
struct StreamDelta {
    #[serde(default)]
    content: Option<String>,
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
        // Log request assembly. Bodies are not echoed — only counts.
        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            model = %self.model,
            messages = 2,
            diff_chars = req.diff.len(),
            recent_commits = req.recent_commits.len(),
            history_count = req.style_history_count,
            include_bodies = req.style_include_bodies,
            "openai: building request",
        );

        let messages = build_messages(req);
        let chat = ChatRequest {
            model: &self.model,
            stream: true,
            messages: messages
                .iter()
                .map(|(role, content)| ChatMessage {
                    role: role.as_str(),
                    content: content.as_str(),
                })
                .collect(),
            max_tokens: MAX_TOKENS,
            temperature: 0.2,
        };

        let url = format!("{}/chat/completions", self.base_url.trim_end_matches('/'));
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
            "openai: POST chat/completions",
        );

        let resp = self
            .http
            .post(&url)
            .headers(headers)
            .json(&chat)
            .send()
            .await?;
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
            tracing::error!(
                target: "ai_engine",
                provider = self.name(),
                status = status.as_u16(),
                body = %body.chars().take(2_000).collect::<String>(),
                "openai: non-success response",
            );
            return Err(LlmError::Provider(format!(
                "openai returned {status}: {body}"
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

            // Process complete SSE lines.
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

                let parsed: StreamChunk = match serde_json::from_str(payload) {
                    Ok(v) => v,
                    Err(e) => {
                        tracing::warn!(target: "ai_engine", "skip malformed SSE: {e}");
                        continue;
                    }
                };

                for choice in parsed.choices {
                    if let Some(text) = choice.delta.content {
                        if !text.is_empty() {
                            full.push_str(&text);
                            on_chunk(CommitMessageChunk::Delta { text });
                        }
                    }
                }
            }
        }

        // Stream ended without an explicit [DONE]; treat full buffer as result.
        let result = parse_commit_message(&full);
        on_chunk(CommitMessageChunk::Done {
            full_text: full.clone(),
        });
        Ok(result)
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
}
