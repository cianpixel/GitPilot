//! Ollama local provider. Uses the OpenAI-compatible `/v1/chat/completions`
//! endpoint exposed by recent Ollama versions, falling back to the native
//! `/api/chat` endpoint which streams NDJSON instead of SSE.

use std::time::Duration;

use async_trait::async_trait;
use futures::StreamExt;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
use secrecy::SecretString;
use serde::{Deserialize, Serialize};

use crate::prompt::build_messages;
use crate::provider::{
    parse_commit_message, CommitMessageChunk, CommitMessageRequest, CommitMessageResult,
    LlmProvider,
};
use crate::{LlmError, LlmResult};

pub const DEFAULT_MODEL: &str = "qwen2.5-coder:7b";
pub const DEFAULT_BASE_URL: &str = "http://localhost:11434";

/// Upper bound on generated tokens.
const MAX_TOKENS: u32 = 1024;

#[derive(Debug, Clone)]
pub struct OllamaProvider {
    model: String,
    base_url: String,
    http: reqwest::Client,
}

impl OllamaProvider {
    pub fn new() -> Self {
        Self::with_model(DEFAULT_MODEL.to_string())
    }

    pub fn with_model(model: String) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(120))
            .connect_timeout(Duration::from_secs(5))
            .build()
            .expect("reqwest client should build");
        Self {
            model,
            base_url: DEFAULT_BASE_URL.to_string(),
            http,
        }
    }

    pub fn with_base_url(mut self, base_url: impl Into<String>) -> Self {
        self.base_url = base_url.into();
        self
    }

    pub fn with_api_key(self, _key: SecretString) -> Self {
        // Ollama does not require auth by default; ignore.
        self
    }

    pub fn with_user_agent(mut self, user_agent: impl Into<String>) -> Self {
        let clean = crate::clean_user_agent(&user_agent.into());
        self.http = reqwest::Client::builder()
            .timeout(Duration::from_secs(120))
            .connect_timeout(Duration::from_secs(5))
            .user_agent(clean)
            .build()
            .expect("reqwest client should build");
        self
    }
}

impl Default for OllamaProvider {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Serialize)]
struct ChatRequest<'a> {
    model: &'a str,
    stream: bool,
    messages: Vec<ChatMessage<'a>>,
    /// Cap on generated tokens.
    max_tokens: u32,
    /// Low temperature keeps the output deterministic and on-format.
    temperature: f32,
    /// Ask the server to stop after a newline-heavy body — Ollama supports
    /// stop sequences natively, but we don't need one here.
    #[serde(skip_serializing_if = "Option::is_none")]
    options: Option<OllamaOptions>,
}

#[derive(Debug, Serialize)]
struct OllamaOptions {
    temperature: f32,
    num_predict: u32,
}

#[derive(Debug, Serialize)]
struct ChatMessage<'a> {
    role: &'a str,
    content: &'a str,
}

#[derive(Debug, Deserialize)]
struct StreamChunk {
    #[serde(default)]
    message: Option<DeltaMsg>,
    #[serde(default)]
    done: bool,
    #[allow(dead_code)]
    response: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DeltaMsg {
    #[serde(default)]
    content: String,
}

#[async_trait]
impl LlmProvider for OllamaProvider {
    fn name(&self) -> &'static str {
        "ollama"
    }

    fn model(&self) -> &str {
        &self.model
    }

    async fn generate(
        &self,
        req: &CommitMessageRequest,
        on_chunk: &mut (dyn FnMut(CommitMessageChunk) + Send),
    ) -> LlmResult<CommitMessageResult> {
        let messages = build_messages(req);
        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            model = %self.model,
            base_url = %self.base_url,
            message_chunks = messages.len(),
            diff_chars = req.diff.len(),
            recent_commits = req.recent_commits.len(),
            "ollama: building request",
        );
        let body = ChatRequest {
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
            options: Some(OllamaOptions {
                temperature: 0.2,
                num_predict: MAX_TOKENS,
            }),
        };

        let url = format!("{}/api/chat", self.base_url.trim_end_matches('/'));
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));

        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            url = %url,
            "ollama: POST /api/chat",
        );

        let resp = self
            .http
            .post(&url)
            .headers(headers)
            .json(&body)
            .send()
            .await?;
        let status = resp.status();
        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            status = status.as_u16(),
            success = status.is_success(),
            "ollama: HTTP response received",
        );
        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            tracing::error!(
                target: "ai_engine",
                provider = self.name(),
                status = status.as_u16(),
                body = %body.chars().take(2_000).collect::<String>(),
                "ollama: non-success response",
            );
            return Err(LlmError::Provider(format!(
                "{}; is the server running on {}?",
                crate::format_provider_error(self.name(), status, &body),
                self.base_url
            )));
        }

        let mut stream = resp.bytes_stream();
        let mut buf: Vec<u8> = Vec::new();
        let mut full = String::new();
        let mut lines = 0usize;
        let mut deltas = 0usize;

        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            "ollama: stream started",
        );

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res?;
            buf.extend_from_slice(&chunk);

            while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                let line: Vec<u8> = buf.drain(..=pos).collect();
                let line = std::str::from_utf8(&line).unwrap_or("").trim();
                if line.is_empty() {
                    continue;
                }
                lines += 1;

                let parsed: StreamChunk = match serde_json::from_str(line) {
                    Ok(v) => v,
                    Err(e) => {
                        tracing::warn!(
                            target: "ai_engine",
                            provider = self.name(),
                            lines,
                            "skip malformed NDJSON: {e}",
                        );
                        continue;
                    }
                };

                if let Some(text) = parsed.message.and_then(|m| {
                    if m.content.is_empty() {
                        None
                    } else {
                        Some(m.content)
                    }
                }) {
                    full.push_str(&text);
                    deltas += 1;
                    on_chunk(CommitMessageChunk::Delta { text });
                }

                if parsed.done {
                    tracing::info!(
                        target: "ai_engine",
                        provider = self.name(),
                        lines,
                        deltas,
                        chars = full.len(),
                        "ollama: stream received done=true",
                    );
                    let result = parse_commit_message(&full);
                    on_chunk(CommitMessageChunk::Done {
                        full_text: full.clone(),
                    });
                    return Ok(result);
                }
            }
        }

        if full.is_empty() {
            tracing::error!(
                target: "ai_engine",
                provider = self.name(),
                lines,
                "ollama: stream produced no content",
            );
        } else {
            tracing::warn!(
                target: "ai_engine",
                provider = self.name(),
                lines,
                deltas,
                chars = full.len(),
                "ollama: stream ended without done=true",
            );
        }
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
        let p = OllamaProvider::new();
        assert_eq!(p.name(), "ollama");
        assert_eq!(p.model(), DEFAULT_MODEL);
    }
}
