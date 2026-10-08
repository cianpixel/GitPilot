//! Core LLM abstraction.

use async_trait::async_trait;
use futures::stream::Stream;
use serde::{Deserialize, Serialize};
use std::pin::Pin;

use crate::LlmResult;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitMessageRequest {
    pub diff: String,
    pub branch: Option<String>,
    /// Up to ~50 of the most recent commit summaries, used to teach the model
    /// the repo's existing style.
    pub recent_commits: Vec<String>,
    /// Hard cap on diff length sent to the model (chars).
    #[serde(default = "default_diff_cap")]
    pub max_diff_chars: usize,
    /// Locale hint for the response language (e.g. `"en"`, `"vi"`).
    #[serde(default)]
    pub locale: Option<String>,
}

fn default_diff_cap() -> usize {
    8_192
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CommitMessageChunk {
    /// Partial assistant text, suitable for live rendering.
    Delta { text: String },
    /// Generation completed; carry the final assembled message.
    Done { full_text: String },
    /// Provider reported a non-fatal problem; UI may show "partial" hint.
    Warning { message: String },
    /// Hard failure.
    Error { message: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitMessageResult {
    pub subject: String,
    pub body: Option<String>,
    /// Full text emitted by the model (subject + blank line + body), for
    /// debugging and "see what AI wrote" UI.
    pub raw: String,
}

#[allow(dead_code)]
pub type ChunkStream = Pin<Box<dyn Stream<Item = LlmResult<CommitMessageChunk>> + Send + 'static>>;

#[async_trait]
pub trait LlmProvider: Send + Sync {
    fn name(&self) -> &'static str;

    fn model(&self) -> &str;

    /// Generate a commit message for `req`, streaming tokens back via `on_chunk`.
    ///
    /// The default implementation simply collects the stream into a string and
    /// calls the helper [`parse_commit_message`]. Providers that want to
    /// surface finer-grained events should override.
    async fn generate(
        &self,
        req: &CommitMessageRequest,
        on_chunk: &mut (dyn FnMut(CommitMessageChunk) + Send),
    ) -> LlmResult<CommitMessageResult>;
}

/// Runtime container: holds the currently selected provider behind a trait
/// object so we can swap implementations without leaking generics through the
/// Tauri command layer.
#[derive(Clone)]
pub struct LlmClient {
    inner: std::sync::Arc<dyn LlmProvider>,
}

impl LlmClient {
    pub fn new(provider: Box<dyn LlmProvider>) -> Self {
        Self {
            inner: std::sync::Arc::from(provider),
        }
    }

    pub fn provider_name(&self) -> &'static str {
        self.inner.name()
    }

    pub fn model(&self) -> &str {
        self.inner.model()
    }

    pub async fn generate(
        &self,
        req: &CommitMessageRequest,
        on_chunk: &mut (dyn FnMut(CommitMessageChunk) + Send),
    ) -> LlmResult<CommitMessageResult> {
        self.inner.generate(req, on_chunk).await
    }
}

/// Parse a raw model response into (subject, body?). We expect roughly:
///
/// ```text
/// <type>(<scope>): <subject>
///
/// <body line 1>
/// <body line 2>
/// ```
pub fn parse_commit_message(raw: &str) -> CommitMessageResult {
    let trimmed = raw.trim();
    let mut lines = trimmed.lines();
    let subject = lines.next().unwrap_or("").trim().to_string();
    let rest: Vec<&str> = lines.collect();
    let body = if rest.is_empty() {
        None
    } else {
        // Drop leading blank line if present.
        let iter: Vec<&str> = if rest[0].trim().is_empty() {
            rest[1..].to_vec()
        } else {
            rest
        };
        if iter.is_empty() {
            None
        } else {
            Some(iter.join("\n").trim().to_string())
        }
    };
    CommitMessageResult {
        subject,
        body,
        raw: trimmed.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_subject_and_body() {
        let raw = "feat(auth): add OAuth2 refresh token\n\n- sliding window\n- persist keychain";
        let parsed = parse_commit_message(raw);
        assert_eq!(parsed.subject, "feat(auth): add OAuth2 refresh token");
        assert_eq!(
            parsed.body.as_deref(),
            Some("- sliding window\n- persist keychain")
        );
    }

    #[test]
    fn parses_subject_only() {
        let raw = "fix: trim whitespace in bio";
        let parsed = parse_commit_message(raw);
        assert_eq!(parsed.subject, "fix: trim whitespace in bio");
        assert!(parsed.body.is_none());
    }
}
