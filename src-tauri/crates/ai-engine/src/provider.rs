//! Core LLM abstraction.

use async_trait::async_trait;
use futures::stream::Stream;
use serde::{Deserialize, Serialize};
use std::pin::Pin;

use crate::LlmResult;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitMessageRequest {
    /// The unified-diff style payload describing the change.
    pub diff: String,
    /// Current branch name, when known.
    pub branch: Option<String>,
    /// The most recent commit messages, used to teach the model the
    /// repo's existing style (subject *and* body). How many entries the
    /// caller includes — and whether bodies travel with them — is the
    /// caller's budget decision; this layer only assembles them.
    pub recent_commits: Vec<String>,
    /// Hard cap on diff length sent to the model (chars).
    #[serde(default = "default_diff_cap")]
    pub max_diff_chars: usize,
    /// Locale hint for the response language (e.g. `"en"`, `"vi"`).
    #[serde(default)]
    pub locale: Option<String>,
    /// One-line summary of the changed files (`- modified: src/foo.rs`).
    #[serde(default)]
    pub file_overview: String,
    /// Number of files whose diff was omitted because it did not fit the
    /// context budget. The model is told so it can mention them.
    #[serde(default)]
    pub omitted_files: usize,
    /// How many entries of `recent_commits` to render. Bodies are the
    /// expensive part of the style sample, so this is the main knob for
    /// trading context budget against style fidelity.
    #[serde(default = "default_style_history")]
    pub style_history_count: usize,
    /// Whether commit bodies are rendered for the style sample. Set to
    /// `false` to teach only from subjects — much cheaper, but the model
    /// loses the repo's explanation style (bullet lists, wrapping, ...).
    #[serde(default = "default_true")]
    pub style_include_bodies: bool,
}

fn default_diff_cap() -> usize {
    16_384
}

/// Default number of recent commits rendered into the prompt. Matches the
/// DB default so an unset request behaves like a fresh install.
fn default_style_history() -> usize {
    12
}

fn default_true() -> bool {
    true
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
/// object so we can swap implementations without leaking generics through
/// the Tauri command layer.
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

/// Strip a markdown code fence that a model may have wrapped the message in.
///
/// Handles ```` ```text ````, ```` ``` ````, and unbalanced fences.
fn strip_code_fence(text: &str) -> String {
    let trimmed = text.trim();
    if !trimmed.starts_with("```") {
        return trimmed.to_string();
    }

    // Drop the opening fence line (``` or ```lang).
    let mut lines: Vec<&str> = trimmed.lines().collect();
    if lines.is_empty() {
        return trimmed.to_string();
    }
    lines.remove(0);

    // Drop a trailing fence line if present.
    if let Some(last) = lines.last() {
        if last.trim().starts_with("```") {
            lines.pop();
        }
    }

    lines.join("\n").trim().to_string()
}

/// Remove a leading preamble like "Here is the commit message:" that some
/// models emit despite instructions.
fn strip_preamble(text: &str) -> String {
    const PREFIXES: &[&str] = &[
        "here is the commit message:",
        "here's the commit message:",
        "here is the commit message",
        "commit message:",
        "commit message",
        "answer:",
        "output:",
    ];

    let lower = text.trim_start().to_ascii_lowercase();
    for p in PREFIXES {
        if lower.starts_with(p) {
            let rest = text.trim_start();
            let rest = &rest[p.len()..];
            return rest.trim_start_matches(['\n', '\r', ':', ' ']).to_string();
        }
    }
    text.to_string()
}

/// Normalise a raw model response into (subject, body?).
///
/// We expect roughly:
///
/// ```text
/// <type>(<scope>): <subject>
///
/// - body line 1
/// - body line 2
/// ```
///
/// But we are lenient: the body may be separated by a blank line *or* by a
/// newline, and the subject may be wrapped in a markdown fence.
pub fn parse_commit_message(raw: &str) -> CommitMessageResult {
    let cleaned = strip_preamble(&strip_code_fence(raw));

    // Normalise line endings so the blank-line detection below is reliable.
    let normalised = cleaned.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = normalised.trim();

    let mut lines = trimmed.lines();
    let subject = lines.next().unwrap_or("").trim().to_string();

    let rest: Vec<&str> = lines.collect();
    let body = if rest.is_empty() {
        None
    } else {
        // Drop leading blank lines if present.
        let mut idx = 0usize;
        while idx < rest.len() && rest[idx].trim().is_empty() {
            idx += 1;
        }
        let iter: Vec<&str> = rest[idx..].to_vec();
        if iter.is_empty() {
            None
        } else {
            // Trailing blank lines are noise — drop them.
            let mut end = iter.len();
            while end > 0 && iter[end - 1].trim().is_empty() {
                end -= 1;
            }
            if end == 0 {
                None
            } else {
                Some(iter[..end].join("\n").trim().to_string())
            }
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

    #[test]
    fn strips_code_fence() {
        let raw = "```text\nfeat: add thing\n\n- body\n```";
        let parsed = parse_commit_message(raw);
        assert_eq!(parsed.subject, "feat: add thing");
        assert_eq!(parsed.body.as_deref(), Some("- body"));
    }

    #[test]
    fn strips_preamble() {
        let raw = "Here is the commit message:\nfeat: add thing";
        let parsed = parse_commit_message(raw);
        assert_eq!(parsed.subject, "feat: add thing");
    }

    #[test]
    fn handles_crlf() {
        let raw = "feat: x\r\n\r\n- body\r\n";
        let parsed = parse_commit_message(raw);
        assert_eq!(parsed.subject, "feat: x");
        assert_eq!(parsed.body.as_deref(), Some("- body"));
    }

    #[test]
    fn body_without_blank_line_separator() {
        let raw = "feat: x\n- body line";
        let parsed = parse_commit_message(raw);
        assert_eq!(parsed.subject, "feat: x");
        assert_eq!(parsed.body.as_deref(), Some("- body line"));
    }
}
