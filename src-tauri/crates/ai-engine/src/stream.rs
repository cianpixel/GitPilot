//! Reusable helpers for SSE-style chunk streams.

use crate::provider::CommitMessageChunk;
use crate::LlmResult;

/// Wrap a `Vec<String>` of accumulated deltas into the final "done" chunk.
#[allow(dead_code)]
pub fn done_chunk_from(full: String) -> CommitMessageChunk {
    CommitMessageChunk::Done { full_text: full }
}

/// Helper: produce a delta chunk from a string slice.
#[allow(dead_code)]
pub fn delta_chunk(text: &str) -> CommitMessageChunk {
    CommitMessageChunk::Delta {
        text: text.to_string(),
    }
}

/// Convenience: assert a chunk is a successful delta or done; otherwise
/// surface the underlying error. Used by provider implementations that share
/// the same simple "stream + accumulate" structure.
#[allow(dead_code)]
pub fn expect_text(c: CommitMessageChunk) -> LlmResult<Option<String>> {
    match c {
        CommitMessageChunk::Delta { text } => Ok(Some(text)),
        CommitMessageChunk::Done { .. } => Ok(None),
        CommitMessageChunk::Warning { message } => {
            tracing::warn!(target: "ai_engine", "provider warning: {message}");
            Ok(None)
        }
        CommitMessageChunk::Error { message } => Err(crate::LlmError::Provider(message)),
    }
}
