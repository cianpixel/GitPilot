//! Anthropic Messages API provider. Streams SSE responses.
//!
//! Differences from OpenAI:
//!   * System prompt is a top-level `system` field, not a `messages` entry.
//!   * SSE events use named event types (`message_start`, `content_block_delta`,
//!     `message_stop`) instead of a single JSON blob per chunk.

use std::time::Duration;

use async_trait::async_trait;
use futures::StreamExt;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};

use crate::prompt::{build_messages, Role};
use crate::provider::{
    parse_commit_message, CommitMessageChunk, CommitMessageRequest, CommitMessageResult,
    LlmProvider,
};
use crate::{LlmError, LlmResult};

pub const DEFAULT_MODEL: &str = "claude-3-5-sonnet-latest";

#[derive(Debug, Clone)]
pub struct AnthropicProvider {
    api_key: SecretString,
    model: String,
    base_url: String,
    http: reqwest::Client,
}

impl AnthropicProvider {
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
            base_url: "https://api.anthropic.com/v1".to_string(),
            http,
        }
    }

    pub fn with_base_url(mut self, base_url: impl Into<String>) -> Self {
        self.base_url = base_url.into();
        self
    }
}

#[derive(Debug, Serialize)]
struct MessagesRequest<'a> {
    model: &'a str,
    max_tokens: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    system: Option<&'a str>,
    messages: Vec<ChatMessage<'a>>,
    stream: bool,
}

#[derive(Debug, Serialize)]
struct ChatMessage<'a> {
    role: &'a str,
    content: &'a str,
}

#[derive(Debug, Deserialize)]
struct StreamEvent {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    delta: Option<DeltaPayload>,
    #[serde(default)]
    error: Option<ErrorPayload>,
}

#[derive(Debug, Deserialize)]
struct DeltaPayload {
    #[serde(default)]
    text: Option<String>,
    #[serde(default, rename = "stop_reason")]
    _stop_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ErrorPayload {
    message: String,
}

#[async_trait]
impl LlmProvider for AnthropicProvider {
    fn name(&self) -> &'static str {
        "anthropic"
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
        let (system, convo): (Option<&str>, Vec<ChatMessage<'_>>) = {
            let mut sys: Option<&str> = None;
            let mut out = Vec::with_capacity(messages.len());
            for (role, content) in &messages {
                match role {
                    Role::System => sys = Some(content.as_str()),
                    Role::User | Role::Assistant => out.push(ChatMessage {
                        role: role.as_str(),
                        content: content.as_str(),
                    }),
                }
            }
            (sys, out)
        };

        let body = MessagesRequest {
            model: &self.model,
            max_tokens: 1024,
            system,
            messages: convo,
            stream: true,
        };

        let url = format!("{}/messages", self.base_url.trim_end_matches('/'));
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(
            "x-api-key",
            HeaderValue::from_str(self.api_key.expose_secret())
                .map_err(|e| LlmError::Invalid(format!("api key header: {e}")))?,
        );
        headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));

        let resp = self
            .http
            .post(&url)
            .headers(headers)
            .json(&body)
            .send()
            .await?;
        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(LlmError::Provider(format!(
                "anthropic returned {status}: {body}"
            )));
        }

        let mut stream = resp.bytes_stream();
        let mut buf: Vec<u8> = Vec::new();
        let mut full = String::new();

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res?;
            buf.extend_from_slice(&chunk);

            while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                let line: Vec<u8> = buf.drain(..=pos).collect();
                let line = std::str::from_utf8(&line).unwrap_or("");
                let line = line.trim();

                if line.is_empty() {
                    continue;
                }

                let evt: StreamEvent = match serde_json::from_str(line) {
                    Ok(v) => v,
                    Err(e) => {
                        tracing::warn!(target: "ai_engine", "skip malformed SSE: {e}");
                        continue;
                    }
                };

                if let Some(err) = evt.error {
                    return Err(LlmError::Provider(err.message));
                }
                if evt.kind == "content_block_delta" {
                    if let Some(d) = evt.delta {
                        if let Some(text) = d.text {
                            if !text.is_empty() {
                                full.push_str(&text);
                                on_chunk(CommitMessageChunk::Delta { text });
                            }
                        }
                    }
                }
                if evt.kind == "message_stop" {
                    let result = parse_commit_message(&full);
                    on_chunk(CommitMessageChunk::Done {
                        full_text: full.clone(),
                    });
                    return Ok(result);
                }
            }
        }

        let result = parse_commit_message(&full);
        on_chunk(CommitMessageChunk::Done {
            full_text: full.clone(),
        });
        Ok(result)
    }
}
