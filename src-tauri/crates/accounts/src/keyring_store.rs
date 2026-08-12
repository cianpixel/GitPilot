//! Thin wrapper over the `keyring` crate that scopes every entry to GitPilot.

use secrecy::{ExposeSecret, SecretString};
use thiserror::Error;
use zeroize::Zeroize;

const SERVICE: &str = "com.gitpilot.desktop";

#[derive(Debug, Error)]
pub enum KeyringError {
    #[error("no entry found")]
    NoEntry,

    #[error("platform: {0}")]
    Platform(String),
}

impl From<keyring::Error> for KeyringError {
    fn from(e: keyring::Error) -> Self {
        match e {
            keyring::Error::NoEntry => Self::NoEntry,
            other => Self::Platform(other.to_string()),
        }
    }
}

pub type Result<T> = std::result::Result<T, KeyringError>;

/// Store for OAuth tokens, PATs, and AI API keys.
///
/// All entries are written under a single OS keyring *service* (`com.gitpilot.desktop`)
/// and addressed by a string *account* key supplied by the caller (typically
/// `"gitpilot:github:<uuid>"`).
#[derive(Debug, Clone, Default)]
pub struct KeyringStore;

impl KeyringStore {
    pub fn new() -> Self {
        Self
    }

    pub fn set(&self, key: &str, secret: SecretString) -> Result<()> {
        let entry = keyring::Entry::new(SERVICE, key)?;
        entry.set_password(secret.expose_secret())?;
        Ok(())
    }

    pub fn get(&self, key: &str) -> Result<SecretString> {
        let entry = keyring::Entry::new(SERVICE, key)?;
        let password = entry.get_password()?;
        Ok(SecretString::new(password.into_boxed_str()))
    }

    pub fn delete(&self, key: &str) -> Result<()> {
        let entry = keyring::Entry::new(SERVICE, key)?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(keyring::Error::NoEntry) => Ok(()), // idempotent
            Err(e) => Err(e.into()),
        }
    }

    /// Helper for tests / one-shot usage. Not used at runtime — UI flows go
    /// through `set` to write and `get` to read.
    #[doc(hidden)]
    pub fn set_with_zeroize(&self, key: &str, mut secret: String) -> Result<()> {
        self.set(key, SecretString::new(secret.clone().into_boxed_str()))?;
        secret.zeroize();
        Ok(())
    }
}
