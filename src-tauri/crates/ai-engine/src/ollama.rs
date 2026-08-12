//! Ollama local provider. Uses the OpenAI-compatible `/v1/chat/completions`
//! endpoint exposed by recent Ollama versions, falling back to the native
//! `/api/chat` endpoint which streams NDJSON instead of SSE.

use std::time::Duration;

use async_trait::async_trait;
use futures::StreamExt;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
use secrecy::SecretString;
use serde::{Deserialize, Serialize};

use crate::prompt::{build_messages, Role};
use crate::provider::{
    parse_commit_message, CommitMessageChunk, CommitMessageRequest, CommitMessageResult,
    LlmProvider,
};
use crate::{LlmError, LlmResult};

pub const DEFAULT_MODEL: &str = "qwen2.5-coder:7b";
pub const DEFAULT_BASE_URL: &str = "http://localhost:11434";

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

    pub fn with_api_key(mut self, _key: SecretString) -> Self {
        // Ollama does not require auth by default; ignore.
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
    #[serde(default)]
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
        };

        let url = format!("{}/api/chat", self.base_url.trim_end_matches('/'));
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));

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
                "ollama returned {status}: {body}; is the server running on {}?",
                self.base_url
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
                let line = std::str::from_utf8(&line).unwrap_or("").trim();
                if line.is_empty() {
                    continue;
                }

                let parsed: StreamChunk = match serde_json::from_str(line) {
                    Ok(v) => v,
                    Err(e) => {
                        tracing::warn!(target: "ai_engine", "skip malformed NDJSON: {e}");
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
                    on_chunk(CommitMessageChunk::Delta { text });
                }

                if parsed.done {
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
