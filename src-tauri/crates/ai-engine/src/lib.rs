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
