//! gitpilot-accounts: multi-account model + OS keyring secrets.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

mod keyring_store;

pub use keyring_store::KeyringStore;

#[derive(Debug, Error)]
pub enum AccountError {
    #[error("account not found: {0}")]
    NotFound(Uuid),

    #[error("keyring error: {0}")]
    Keyring(String),

    #[error("invalid account: {0}")]
    Invalid(String),
}

pub type AccountResult<T> = Result<T, AccountError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Github,
    Gitlab,
}

impl Provider {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Gitlab => "gitlab",
        }
    }

    pub fn https_username(&self) -> &'static str {
        match self {
            Self::Github => "x-access-token",
            Self::Gitlab => "oauth2",
        }
    }
}

/// A single git identity (the *user-facing* thing you switch between).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Account {
    pub id: Uuid,
    pub provider: Provider,
    pub username: String,
    pub email: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    /// Opaque reference into the OS keyring (provider+id scoped).
    pub keyring_key: String,
    pub created_at: DateTime<Utc>,
    /// Set when the user switches to this account; used to restore the
    /// active selection after an app restart.
    pub last_used_at: DateTime<Utc>,
    pub is_default: bool,
}

impl Account {
    pub fn new(
        provider: Provider,
        username: impl Into<String>,
        email: impl Into<String>,
        display_name: impl Into<String>,
        avatar_url: Option<String>,
    ) -> Self {
        let id = Uuid::new_v4();
        let now = Utc::now();
        Self {
            id,
            provider,
            username: username.into(),
            email: email.into(),
            display_name: display_name.into(),
            avatar_url,
            keyring_key: Self::keyring_key_for(provider.as_str(), &id.to_string()),
            created_at: now,
            last_used_at: now,
            is_default: false,
        }
    }

    pub fn keyring_key_for(provider: &str, id: &str) -> String {
        format!("gitpilot:{provider}:{id}")
    }

    pub fn email_local_part(&self) -> &str {
        self.email.split('@').next().unwrap_or(&self.username)
    }
}
