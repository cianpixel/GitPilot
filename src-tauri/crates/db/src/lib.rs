//! SQLite persistence layer. Holds the canonical record of accounts (without
//! secrets — those live in the OS keyring) and the list of repositories the
//! user has added to GitPilot.

pub mod accounts;
pub mod ai_settings;
pub mod backup;
pub mod git_identities;
pub mod migration_checksum;
pub mod migrations;
pub mod repos;
pub mod sftp;

pub use backup::{
    decrypt_backup_json, encrypt_backup_json, export_backup, import_backup, is_encrypted_backup,
    validate_backup, BackupAccountItem, BackupAiSettingItem, BackupDataV1, BackupSftpProfileItem,
    BackupSftpServerItem, BackupSummary, ImportMode, ImportOptions, ImportReport,
};
pub use repos::{RepoRecord, RepoSettings};
pub use sftp::{SftpProfileRecord, SftpServerRecord};

use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum DbError {
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),

    #[error("migration error: {0}")]
    Migration(String),

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("not found")]
    NotFound,
}

pub type DbResult<T> = Result<T, DbError>;

/// Thread-safe handle to the application database.
///
/// Internally we use a single `Mutex<Connection>`. SQLite's writer
/// serialization makes this safe and avoids the cost of an actor-style
/// connection pool for an app of this scale.
#[derive(Clone)]
pub struct Db {
    inner: Arc<Mutex<Connection>>,
    path: PathBuf,
}

impl Db {
    pub fn open(path: impl AsRef<Path>) -> DbResult<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(&path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;

        // Run migrations synchronously; we have exclusive access right now.
        //
        // Surface *everything* the migrator returns, not just its display
        // form. The common failure (DivergentVersion) reports only
        // "opening database" upstream and leaves the user guessing — they
        // have to be told whether it is a checksum mismatch (== file
        // edited after being applied) or a missing column (== the binary
        // is older than the DB), because the fix is completely different.
        let report = migrations::run(&mut conn);
        if let Err(ref e) = report {
            tracing::error!(
                target: "db",
                db_path = %path.display(),
                error = %e,
                "refinery migration failed at startup",
            );
        }
        let report = report.map_err(|e| DbError::Migration(e.to_string()))?;
        if !report.applied_migrations().is_empty() {
            tracing::info!(target: "db", "applied migrations: {:?}", report.applied_migrations());
        }

        Ok(Self {
            inner: Arc::new(Mutex::new(conn)),
            path,
        })
    }

    pub fn open_in_memory() -> DbResult<Self> {
        let mut conn = Connection::open_in_memory()?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        // In-memory dbs need migrations applied explicitly so unit tests
        // see the same schema as a real on-disk database.
        let _report = migrations::run(&mut conn).map_err(|e| DbError::Migration(e.to_string()))?;
        Ok(Self {
            inner: Arc::new(Mutex::new(conn)),
            path: PathBuf::from(":memory:"),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn with_conn<F, R>(&self, f: F) -> DbResult<R>
    where
        F: FnOnce(&mut Connection) -> DbResult<R>,
    {
        // If a thread panicked while holding the lock, the data may be
        // in an inconsistent state. For a single-connection SQLite db we
        // accept the risk for v0.1 and log loudly.
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut guard)
    }
}
