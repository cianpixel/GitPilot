//! Git providers (GitHub, GitLab).
//!
//! Each provider implements [`Provider`] which exposes:
//!   * OAuth Device Flow (where supported)
//!   * Personal access token (PAT) flow
//!   * "Who am I?" — useful to populate the `Account` model after sign-in
//!   * Pull-request creation
//!   * List repositories
//!   * Create repository

mod github;
pub mod github_actions;
mod gitlab;

pub use github::GitHubProvider;
pub use gitlab::GitLabProvider;

use async_trait::async_trait;
use secrecy::SecretString;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ProviderError {
    #[error("http error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("provider error: {0}")]
    Provider(String),

    #[error("auth error: {0}")]
    Auth(String),

    #[error("not implemented for this provider")]
    NotImplemented,
}

pub type ProviderResult<T> = Result<T, ProviderError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceFlowStart {
    /// Code the user pastes into the browser.
    pub user_code: String,
    /// URL the user opens (pre-formatted with the code already appended where supported).
    pub verification_url: String,
    /// Poll interval in seconds (the user-facing message says "wait this long").
    pub poll_interval: u64,
    /// Opaque token used to poll; do not surface to the UI.
    pub device_code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum DeviceFlowPoll {
    /// Still waiting for the user to authorize.
    Pending,
    /// User approved — carry the access token. We use a plain `String` here
    /// because the token is crossing the IPC boundary to the frontend and
    /// back; protecting it inside Rust would be a false sense of safety.
    /// The frontend immediately hands it back to the backend, which wraps
    /// it in `SecretString` before storing in the OS keyring.
    Authorized { access_token: String, scope: String },
    /// User declined or the code expired.
    Denied { message: String },
    /// Provider asked us to slow down; reschedule by `extra_secs`.
    SlowDown { extra_secs: u64 },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserIdentity {
    pub username: String,
    pub display_name: String,
    pub email: String,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PullRequestRequest {
    pub owner: String,
    pub repo: String,
    pub title: String,
    pub body: String,
    pub head: String,
    pub base: String,
    /// True if the head branch is in the same repo (most common case).
    #[serde(default)]
    pub same_repo: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PullRequestRef {
    pub number: u64,
    pub html_url: String,
}

/// A repository from the provider (GitHub/GitLab).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteRepo {
    pub id: String,
    pub name: String,
    pub full_name: String,
    pub description: Option<String>,
    pub is_private: bool,
    pub default_branch: String,
    pub html_url: String,
}

/// Input for creating a new repository on the provider.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateRepoInput {
    pub name: String,
    pub description: Option<String>,
    #[serde(default = "default_private")]
    pub private: bool,
}

fn default_private() -> bool {
    true
}

#[async_trait]
pub trait Provider: Send + Sync {
    fn name(&self) -> &'static str;

    /// Begin the OAuth Device Flow.
    async fn start_device_flow(
        &self,
        client_id: &str,
        scopes: &[&str],
    ) -> ProviderResult<DeviceFlowStart>;

    /// Poll the Device Flow after the user has authorized in their browser.
    async fn poll_device_flow(
        &self,
        device_code: &str,
        poll_interval: Duration,
    ) -> ProviderResult<DeviceFlowPoll>;

    /// Exchange a PAT for an access token (effectively, validate it and return it).
    async fn login_with_pat(&self, pat: SecretString) -> ProviderResult<SecretString>;

    /// Fetch the authenticated user's profile.
    async fn whoami(&self, token: &SecretString) -> ProviderResult<UserIdentity>;

    /// Open a pull / merge request.
    async fn open_pull_request(
        &self,
        token: &SecretString,
        req: PullRequestRequest,
    ) -> ProviderResult<PullRequestRef>;

    /// List all repositories for the authenticated user.
    async fn list_repos(&self, token: &SecretString) -> ProviderResult<Vec<RemoteRepo>>;

    /// Create a new repository.
    async fn create_repo(
        &self,
        token: &SecretString,
        input: CreateRepoInput,
    ) -> ProviderResult<RemoteRepo>;
}
