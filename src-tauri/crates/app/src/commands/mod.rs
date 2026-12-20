//! Tauri commands exposed to the frontend.
//!
//! Each submodule groups commands by feature area. Commands return JSON-
//! serializable values; failures are turned into a uniform `CommandError`
//! shaped like `{ "kind": "...", "message": "..." }` for the UI.

pub mod accounts;
pub mod ai;
pub mod backup;
pub mod clipboard;
pub mod git_identities;
pub mod github_actions;
pub mod health;
pub mod history;
pub mod repos;
pub mod sftp;
pub mod share;
pub mod terminal;
pub mod updates;

use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error, Serialize)]
#[serde(tag = "kind", content = "message")]
pub enum CommandError {
    #[error("io error: {0}")]
    Io(String),

    #[error("git error: {0}")]
    Git(String),

    #[error("db error: {0}")]
    Db(String),

    #[error("ai error: {0}")]
    Ai(String),

    #[error("auth error: {0}")]
    Auth(String),

    #[error("not found")]
    NotFound,

    #[error("invalid input: {0}")]
    Invalid(String),

    #[error("internal: {0}")]
    Internal(String),

    #[error("push failed: {0}")]
    Push(String),

    #[error("operation cancelled")]
    Cancelled,
}

impl From<std::io::Error> for CommandError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e.to_string())
    }
}

impl From<gitpilot_git_core::GitError> for CommandError {
    fn from(e: gitpilot_git_core::GitError) -> Self {
        match e {
            gitpilot_git_core::GitError::Cancelled => Self::Cancelled,
            gitpilot_git_core::GitError::NotARepository(_) => Self::Git("not a git repo".into()),
            other => Self::Git(other.to_string()),
        }
    }
}

impl From<gitpilot_db::DbError> for CommandError {
    fn from(e: gitpilot_db::DbError) -> Self {
        match e {
            gitpilot_db::DbError::NotFound => Self::NotFound,
            other => Self::Db(other.to_string()),
        }
    }
}

impl From<gitpilot_ai_engine::LlmError> for CommandError {
    fn from(e: gitpilot_ai_engine::LlmError) -> Self {
        Self::Ai(e.to_string())
    }
}

impl From<gitpilot_git_providers::ProviderError> for CommandError {
    fn from(e: gitpilot_git_providers::ProviderError) -> Self {
        Self::Auth(e.to_string())
    }
}

impl From<gitpilot_sftp::SftpError> for CommandError {
    fn from(e: gitpilot_sftp::SftpError) -> Self {
        Self::Io(e.to_string())
    }
}

impl From<anyhow::Error> for CommandError {
    fn from(e: anyhow::Error) -> Self {
        Self::Internal(e.to_string())
    }
}

impl From<serde_json::Error> for CommandError {
    fn from(e: serde_json::Error) -> Self {
        Self::Internal(e.to_string())
    }
}

pub type CommandResult<T> = Result<T, CommandError>;

/// Helper to run a blocking closure on Tokio's blocking threadpool and
/// map task/IO errors to a `CommandResult`.
pub async fn blocking<F, R, E>(f: F) -> CommandResult<R>
where
    F: FnOnce() -> Result<R, E> + Send + 'static,
    R: Send + 'static,
    E: Into<CommandError> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| CommandError::Internal(e.to_string()))?
        .map_err(Into::into)
}
