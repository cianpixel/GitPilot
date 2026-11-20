//! gitpilot-ai-engine: a small abstraction over LLM providers.
//!
//! Each provider (OpenAI, Anthropic, Ollama, ...) implements
//! [`LlmProvider`]. The UI drives [`LlmClient::generate_commit_message`],
//! which routes to the configured provider. Responses are streamed as
//! `CommitMessageChunk` events so the UI can render tokens as they arrive.

mod prompt;
mod provider;
mod stream;

pub mod anthropic;
pub mod gemini;
pub mod ollama;
pub mod openai;

pub use openai::OpenAiApiType;
pub use provider::{
    CommitMessageChunk, CommitMessageRequest, CommitMessageResult, LlmClient, LlmProvider,
};

use thiserror::Error;

#[derive(Debug, Error)]
pub enum LlmError {
    #[error("no provider configured")]
    NoProvider,

    #[error("http error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("provider error: {0}")]
    Provider(String),

    #[error("invalid response: {0}")]
    Invalid(String),

    #[error("cancelled by user")]
    Cancelled,
}

pub type LlmResult<T> = Result<T, LlmError>;

/// Strip "User-Agent:" or "user-agent:" prefix if the user passed it with the header name.
pub fn clean_user_agent(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(stripped) = trimmed.strip_prefix("User-Agent:") {
        stripped.trim().to_string()
    } else if let Some(stripped) = trimmed.strip_prefix("user-agent:") {
        stripped.trim().to_string()
    } else {
        trimmed.to_string()
    }
}

/// Parse provider error body and extract a human-readable message without guessing.
pub fn format_provider_error(provider: &str, status: reqwest::StatusCode, body: &str) -> String {
    let trimmed = body.trim();
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
        // 1) Gemini / Google: { "error": { "message": "...", "status": "..." } }
        // 2) OpenAI: { "error": { "message": "...", "type": "..." } }
        // 3) Anthropic: { "type": "error", "error": { "type": "...", "message": "..." } }
        // 4) Ollama: { "error": "..." }
        let msg = v
            .get("error")
            .and_then(|e| {
                if let Some(m) = e.get("message").and_then(|m| m.as_str()) {
                    Some(m.to_string())
                } else {
                    e.as_str().map(|s| s.to_string())
                }
            })
            .or_else(|| {
                v.get("message")
                    .and_then(|m| m.as_str())
                    .map(|s| s.to_string())
            });

        if let Some(msg) = msg {
            return format!("{provider} error ({status}): {msg}");
        }
    }

    if trimmed.is_empty() {
        format!("{provider} returned status {status}")
    } else {
        format!("{provider} returned {status}: {trimmed}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_clean_user_agent() {
        assert_eq!(
            clean_user_agent(
                "User-Agent: codex_cli_rs/0.100.0 (Windows 11.0.26100; x86_64) WindowsTerminal"
            ),
            "codex_cli_rs/0.100.0 (Windows 11.0.26100; x86_64) WindowsTerminal"
        );
        assert_eq!(
            clean_user_agent("user-agent: custom-agent/1.0"),
            "custom-agent/1.0"
        );
        assert_eq!(
            clean_user_agent("codex_cli_rs/0.100.0"),
            "codex_cli_rs/0.100.0"
        );
    }

    #[test]
    fn test_format_provider_error_json() {
        let status = reqwest::StatusCode::FORBIDDEN;
        let body = r#"{"error": {"code": 403, "message": "User location is not supported."}}"#;
        assert_eq!(
            format_provider_error("gemini", status, body),
            "gemini error (403 Forbidden): User location is not supported."
        );

        let body_str_err = r#"{"error": "model 'llama3' not found"}"#;
        assert_eq!(
            format_provider_error("ollama", reqwest::StatusCode::NOT_FOUND, body_str_err),
            "ollama error (404 Not Found): model 'llama3' not found"
        );
    }
}
