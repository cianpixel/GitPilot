//! Google Gemini (Google AI Studio) provider.
//!
//! Uses the `streamGenerateContent` REST endpoint with `alt=sse` so the
//! response is streamed as Server-Sent Events. Authentication is by
//! `?key=API_KEY` query parameter (no Authorization header).
//!
//! Differences from OpenAI:
//!   * No `Authorization` header — the API key is a query parameter.
//!   * System prompt lives in a top-level `systemInstruction` field, not as a
//!     `messages` entry.
//!   * Conversation turns live under `contents[].parts[].text` with roles
//!     `"user"` / `"model"` (assistant is called `"model"`).
//!   * Each SSE payload is a JSON object whose `candidates[0].content.parts`
//!     may carry a single delta `text`. The stream terminates when the model
//!     emits `finishReason` (e.g. `"STOP"`) or the underlying connection
//!     closes.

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

/// Default model. Picked for the speed / cost tradeoff suitable for short
/// commit-message generation. Users can override via settings.
pub const DEFAULT_MODEL: &str = "gemini-2.0-flash";

/// Upper bound on generated tokens.
const MAX_TOKENS: u32 = 1024;

#[derive(Debug, Clone)]
pub struct GeminiProvider {
    api_key: SecretString,
    model: String,
    base_url: String,
    http: reqwest::Client,
}

impl GeminiProvider {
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
            // Strip trailing slashes so callers can override with their own
            // host (e.g. regional endpoints or a proxy) and we still
            // produce a well-formed URL below.
            base_url: "https://generativelanguage.googleapis.com".to_string(),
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
struct GenerateRequest<'a> {
    /// System prompt — Gemini uses `systemInstruction` rather than a turn.
    #[serde(skip_serializing_if = "Option::is_none")]
    system_instruction: Option<SystemInstruction<'a>>,
    contents: Vec<Content<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    generation_config: Option<GenerationConfig>,
}

#[derive(Debug, Serialize)]
struct SystemInstruction<'a> {
    parts: Vec<TextPart<'a>>,
}

#[derive(Debug, Serialize)]
struct Content<'a> {
    /// `"user"` or `"model"` (assistant). We always emit user/model from the
    /// engine's Role enum.
    role: &'a str,
    parts: Vec<TextPart<'a>>,
}

#[derive(Debug, Serialize)]
struct TextPart<'a> {
    text: &'a str,
}

#[derive(Debug, Serialize)]
struct GenerationConfig {
    /// Cap output length — matches the Anthropic provider's default.
    max_output_tokens: u32,
    /// Low temperature keeps the output deterministic and on-format.
    temperature: f32,
}

#[derive(Debug, Deserialize)]
struct StreamResponse {
    #[serde(default)]
    candidates: Vec<Candidate>,
}

#[derive(Debug, Deserialize)]
struct Candidate {
    #[serde(default)]
    content: Option<CandidateContent>,
    /// Non-null on the terminal chunk (e.g. `"STOP"`, `"MAX_TOKENS"`).
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CandidateContent {
    #[serde(default)]
    parts: Vec<CandidatePart>,
}

#[derive(Debug, Deserialize)]
struct CandidatePart {
    #[serde(default)]
    text: Option<String>,
}

#[async_trait]
impl LlmProvider for GeminiProvider {
    fn name(&self) -> &'static str {
        "gemini"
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
            "gemini: building request",
        );
        // Split out the system prompt — Gemini takes it out-of-band.
        let mut system_instruction: Option<SystemInstruction<'_>> = None;
        let mut contents: Vec<Content<'_>> = Vec::with_capacity(messages.len());
        for (role, content) in &messages {
            match role {
                Role::System => {
                    system_instruction = Some(SystemInstruction {
                        parts: vec![TextPart {
                            text: content.as_str(),
                        }],
                    });
                }
                Role::User | Role::Assistant => {
                    let gemini_role = match role {
                        Role::User => "user",
                        Role::Assistant => "model",
                        Role::System => unreachable!(),
                    };
                    contents.push(Content {
                        role: gemini_role,
                        parts: vec![TextPart {
                            text: content.as_str(),
                        }],
                    });
                }
            }
        }

        let body = GenerateRequest {
            system_instruction,
            contents,
            generation_config: Some(GenerationConfig {
                max_output_tokens: MAX_TOKENS,
                temperature: 0.2,
            }),
        };

        // `alt=sse` makes the API return Server-Sent Events instead of a
        // single JSON blob. The key is passed as a query parameter — Gemini
        // does not accept it as an `Authorization` header.
        let url = format!(
            "{}/v1beta/models/{}:streamGenerateContent?alt=sse&key={}",
            self.base_url.trim_end_matches('/'),
            self.model,
            self.api_key.expose_secret(),
        );
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));

        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            url = %url.split('?').next().unwrap_or(&url),
            "gemini: POST streamGenerateContent",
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
            "gemini: HTTP response received",
        );

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            tracing::error!(
                target: "ai_engine",
                provider = self.name(),
                status = status.as_u16(),
                body = %body.chars().take(2_000).collect::<String>(),
                "gemini: non-success response",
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
        let mut saw_finish = false;
        let mut frames = 0usize;
        let mut deltas = 0usize;

        tracing::info!(
            target: "ai_engine",
            provider = self.name(),
            "gemini: stream started",
        );

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res?;
            buf.extend_from_slice(&chunk);

            // SSE events are separated by a blank line (`\n\n`). Each line
            // may itself contain a `data: ` prefix that we strip below.
            while let Some(pos) = find_double_newline(&buf) {
                let event: Vec<u8> = buf.drain(..=pos + 1).collect();
                frames += 1;
                let text = match std::str::from_utf8(&event) {
                    Ok(s) => s,
                    Err(_) => continue,
                };

                for line in text.lines() {
                    let line = line.trim();
                    if line.is_empty() || !line.starts_with("data:") {
                        continue;
                    }
                    let payload = line.trim_start_matches("data:").trim();
                    if payload.is_empty() {
                        continue;
                    }

                    let parsed: StreamResponse = match serde_json::from_str(payload) {
                        Ok(v) => v,
                        Err(e) => {
                            if let Ok(err_val) = serde_json::from_str::<serde_json::Value>(payload)
                            {
                                if let Some(err_msg) = err_val
                                    .get("error")
                                    .and_then(|e| e.get("message"))
                                    .and_then(|m| m.as_str())
                                {
                                    return Err(LlmError::Provider(format!(
                                        "gemini error: {err_msg}"
                                    )));
                                }
                            }
                            tracing::warn!(target: "ai_engine", "skip malformed SSE: {e}");
                            continue;
                        }
                    };

                    for candidate in parsed.candidates {
                        if let Some(content) = candidate.content {
                            for part in content.parts {
                                if let Some(text) = part.text {
                                    if !text.is_empty() {
                                        full.push_str(&text);
                                        deltas += 1;
                                        on_chunk(CommitMessageChunk::Delta { text });
                                    }
                                }
                            }
                        }
                        if let Some(reason) = candidate.finish_reason.clone() {
                            saw_finish = true;
                            tracing::info!(
                                target: "ai_engine",
                                provider = self.name(),
                                finish_reason = %reason,
                                frames,
                                deltas,
                                chars = full.len(),
                                "gemini: stream reported finish_reason",
                            );
                        }
                    }
                }

                if saw_finish {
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
                frames,
                "gemini: stream produced no content",
            );
        } else {
            tracing::warn!(
                target: "ai_engine",
                provider = self.name(),
                frames,
                deltas,
                chars = full.len(),
                saw_finish,
                "gemini: stream ended without finish_reason",
            );
        }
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
    fn provider_metadata() {
        let p = GeminiProvider::new(SecretString::new("test-key".into()));
        assert_eq!(p.name(), "gemini");
        assert_eq!(p.model(), DEFAULT_MODEL);
    }

    #[test]
    fn finds_double_newline() {
        assert_eq!(find_double_newline(b"a\n\nb"), Some(1));
        assert_eq!(find_double_newline(b"a\nb\n"), None);
        assert_eq!(find_double_newline(b""), None);
    }
}
