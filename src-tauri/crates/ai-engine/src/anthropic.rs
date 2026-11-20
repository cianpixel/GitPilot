//! Anthropic Messages API provider. Streams SSE responses.
//!
//! Differences from OpenAI:
//!   * System prompt is a top-level `system` field, not a `messages` entry.
//!   * SSE events use named event types (`message_start`, `content_block_delta`,
//!     `message_stop`) instead of a single JSON blob per chunk.
//!   * The wire format is `event: <name>\ndata: <json>\n\n` — the `data:`
//!     prefix MUST be stripped before the JSON can be parsed. Getting this
//!     wrong silently yields an empty message, so it is handled explicitly
//!     below.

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

/// Upper bound on generated tokens. Commit messages are short, but a body
/// with several bullets plus a long subject can exceed 512 tokens.
const MAX_TOKENS: u32 = 1024;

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
}

#[derive(Debug, Serialize)]
struct MessagesRequest<'a> {
    model: &'a str,
    max_tokens: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    system: Option<&'a str>,
    messages: Vec<ChatMessage<'a>>,
    stream: bool,
    /// Low temperature keeps the output deterministic and on-format.
    temperature: f32,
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
        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            model = %self.model,
            message_chunks = messages.len(),
            diff_chars = req.diff.len(),
            recent_commits = req.recent_commits.len(),
            "anthropic: building request",
        );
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
            max_tokens: MAX_TOKENS,
            system,
            messages: convo,
            stream: true,
            temperature: 0.2,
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

        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            url = %url,
            "anthropic: POST messages",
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
            "anthropic: HTTP response received",
        );
        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            tracing::error!(
                target: "ai_engine",
                provider = self.name(),
                status = status.as_u16(),
                body = %body.chars().take(2_000).collect::<String>(),
                "anthropic: non-success response",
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
        let mut frames = 0usize;
        let mut deltas = 0usize;
        let mut ended_due_to_stop = false;

        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            "anthropic: stream started",
        );

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res?;
            buf.extend_from_slice(&chunk);

            // Anthropic SSE frames are separated by a blank line. We process
            // complete frames rather than individual lines so we can pair
            // the `event:` name with its `data:` payload.
            while let Some(pos) = find_double_newline(&buf) {
                let frame: Vec<u8> = buf.drain(..=pos + 1).collect();
                let frame = String::from_utf8_lossy(&frame).to_string();

                // Extract the JSON payload from `data: {...}` lines.
                let payload = frame
                    .lines()
                    .find_map(|l| l.strip_prefix("data:"))
                    .map(|d| d.trim())
                    .unwrap_or("");

                if payload.is_empty() {
                    continue;
                }
                frames += 1;

                let evt: StreamEvent = match serde_json::from_str(payload) {
                    Ok(v) => v,
                    Err(e) => {
                        tracing::warn!(target: "ai_engine", frame = frames, "skip malformed SSE: {e}");
                        continue;
                    }
                };

                if let Some(err) = evt.error {
                    tracing::error!(
                        target: "ai_engine",
                        provider = self.name(),
                        message = %err.message,
                        "anthropic: stream reported error event",
                    );
                    return Err(LlmError::Provider(err.message));
                }
                if evt.kind == "content_block_delta" {
                    if let Some(d) = evt.delta {
                        if let Some(text) = d.text {
                            if !text.is_empty() {
                                full.push_str(&text);
                                deltas += 1;
                                on_chunk(CommitMessageChunk::Delta { text });
                            }
                        }
                    }
                }
                if evt.kind == "message_stop" {
                    #[allow(unused_assignments)]
                    {
                        ended_due_to_stop = true;
                    }
                    tracing::info!(
                        target: "ai_engine",
                        provider = self.name(),
                        frames,
                        deltas,
                        chars = full.len(),
                        "anthropic: stream received message_stop",
                    );
                    let result = parse_commit_message(&full);
                    on_chunk(CommitMessageChunk::Done {
                        full_text: full.clone(),
                    });
                    return Ok(result);
                }
            }
        }

        // Stream ended without `message_stop` — provider either timed out
        // or the response was truncated.
        if full.is_empty() {
            tracing::error!(
                target: "ai_engine",
                provider = self.name(),
                frames,
                "anthropic: stream produced no content",
            );
        } else {
            tracing::warn!(
                target: "ai_engine",
                provider = self.name(),
                frames,
                deltas,
                chars = full.len(),
                ended_due_to_stop,
                "anthropic: stream ended without message_stop",
            );
        }
        // Flush whatever we accumulated. The caller may still get a
        // useful (if truncated) message.
        let result = parse_commit_message(&full);
        on_chunk(CommitMessageChunk::Done {
            full_text: full.clone(),
        });
        Ok(result)
    }
}

/// Locate the first `\n\n` boundary inside `buf`. Returns the byte index of
/// the first `\n` so callers can drain through `pos + 1` to swallow both
/// newlines.
fn find_double_newline(buf: &[u8]) -> Option<usize> {
    let mut i = 0;
    while i + 1 < buf.len() {
        if buf[i] == b'\n' && buf[i + 1] == b'\n' {
            return Some(i);
        }
        i += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_double_newline() {
        assert_eq!(find_double_newline(b"a\n\nb"), Some(1));
        assert_eq!(find_double_newline(b"a\nb\n"), None);
        assert_eq!(find_double_newline(b""), None);
    }

    #[test]
    fn strips_data_prefix() {
        // Mirrors the parsing performed in `generate`.
        let frame = "event: content_block_delta\ndata: {\"type\":\"content_block_delta\"}\n";
        let payload = frame
            .lines()
            .find_map(|l| l.strip_prefix("data:"))
            .map(|d| d.trim())
            .unwrap_or("");
        let evt: StreamEvent = serde_json::from_str(payload).unwrap();
        assert_eq!(evt.kind, "content_block_delta");
    }
}
