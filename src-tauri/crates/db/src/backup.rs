//! Backup and restore logic for GitPilot database and configurations.

use crate::ai_settings;
use crate::git_identities;
use crate::repos::{self, RepoSettings};
use crate::{Db, DbError, DbResult};
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::prelude::*;
use chrono::{DateTime, Utc};
use rand::RngCore;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use uuid::Uuid;

const ENCRYPTED_BACKUP_FORMAT: &str = "gitpilot_encrypted_backup";
const KDF_ITERATIONS: u32 = 100_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupRepoItem {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub path: String,
    pub settings: RepoSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupIdentityItem {
    pub name: String,
    pub email: String,
    pub avatar_url: Option<String>,
    pub provider: Option<String>,
    #[serde(default)]
    pub is_default: Option<bool>,
    #[serde(default)]
    pub linked_account_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupAccountItem {
    pub id: String,
    pub provider: String,
    pub username: String,
    pub email: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub is_default: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupAiSettingItem {
    pub provider: String,
    pub model: String,
    pub base_url: Option<String>,
    pub style_learning_enabled: bool,
    pub max_diff_chars: i64,
    /// Number of recent commits used for style learning. `None` = the
    /// receiver's default (used when importing a backup written before
    /// this setting existed).
    #[serde(default)]
    pub style_history_count: Option<i64>,
    /// Whether commit bodies accompany the subjects for style learning.
    /// `None` = the receiver's default (bodies included).
    #[serde(default)]
    pub style_include_bodies: Option<bool>,
    /// How many unchanged context lines the diff payload keeps around
    /// each change. `None` = the receiver's default.
    #[serde(default)]
    pub diff_context_lines: Option<i64>,
    /// Cap on newly added / untracked file lines in the diff payload.
    /// `None` = the receiver's default.
    #[serde(default)]
    pub diff_max_new_file_lines: Option<i64>,
    /// Language the generated commit message should use. `None` = auto.
    #[serde(default)]
    pub commit_message_language: Option<String>,
    #[serde(default)]
    pub user_agent_enabled: Option<bool>,
    #[serde(default)]
    pub user_agent: Option<String>,
    #[serde(default)]
    pub api_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupSftpServerItem {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String,
    pub key_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passphrase: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupSftpProfileItem {
    pub id: String,
    pub server_id: String,
    pub repo_path: Option<String>,
    pub name: String,
    pub remote_path: String,
    #[serde(default)]
    pub local_path: Option<String>,
    pub ignore_patterns: String,
    #[serde(default)]
    pub respect_gitignore: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupDataV1 {
    pub version: u32,
    pub exported_at: DateTime<Utc>,
    #[serde(default)]
    pub app_version: Option<String>,
    #[serde(default)]
    pub repos: Vec<BackupRepoItem>,
    #[serde(default)]
    pub git_identities: Vec<BackupIdentityItem>,
    #[serde(default)]
    pub accounts: Vec<BackupAccountItem>,
    #[serde(default)]
    pub ai_settings: Vec<BackupAiSettingItem>,
    #[serde(default)]
    pub sftp_servers: Vec<BackupSftpServerItem>,
    #[serde(default)]
    pub sftp_profiles: Vec<BackupSftpProfileItem>,
    #[serde(default)]
    pub active_ai_provider: Option<String>,
    #[serde(default)]
    pub preferences: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptedBackupEnvelope {
    pub format: String,
    pub version: u32,
    pub algorithm: String,
    pub kdf: String,
    pub iterations: u32,
    pub salt_b64: String,
    pub nonce_b64: String,
    pub ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupSummary {
    pub version: u32,
    pub exported_at: DateTime<Utc>,
    pub app_version: Option<String>,
    pub repos_count: usize,
    pub identities_count: usize,
    #[serde(default)]
    pub accounts_count: usize,
    pub ai_settings_count: usize,
    #[serde(default)]
    pub sftp_servers_count: usize,
    #[serde(default)]
    pub sftp_profiles_count: usize,
    pub has_preferences: bool,
    #[serde(default)]
    pub is_encrypted: bool,
    #[serde(default)]
    pub contains_secrets: bool,
    #[serde(default)]
    pub needs_password: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportMode {
    Merge,
    CleanReplace,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportOptions {
    #[serde(default = "default_true")]
    pub include_repos: bool,
    #[serde(default = "default_true")]
    pub include_identities: bool,
    #[serde(default = "default_true")]
    pub include_accounts: bool,
    #[serde(default = "default_true")]
    pub include_ai: bool,
    #[serde(default = "default_true")]
    pub include_sftp: bool,
    #[serde(default = "default_true")]
    pub include_preferences: bool,
}

fn default_true() -> bool {
    true
}

impl Default for ImportOptions {
    fn default() -> Self {
        Self {
            include_repos: true,
            include_identities: true,
            include_accounts: true,
            include_ai: true,
            include_sftp: true,
            include_preferences: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportReport {
    pub repos_imported: usize,
    pub identities_imported: usize,
    pub accounts_imported: usize,
    pub ai_settings_imported: usize,
    pub sftp_servers_imported: usize,
    pub sftp_profiles_imported: usize,
    pub preferences: Option<serde_json::Value>,
    #[serde(default)]
    pub secrets_restored: usize,
}

/// Encrypt plaintext JSON with AES-256-GCM using a PBKDF2-derived key.
pub fn encrypt_backup_json(json_str: &str, password: &str) -> DbResult<String> {
    if password.trim().is_empty() {
        return Err(DbError::Migration("Password cannot be empty".to_string()));
    }

    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);

    let mut key = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(password.as_bytes(), &salt, KDF_ITERATIONS, &mut key);

    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|e| DbError::Migration(format!("Cipher init error: {e}")))?;

    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, json_str.as_bytes())
        .map_err(|e| DbError::Migration(format!("Encryption error: {e}")))?;

    let envelope = EncryptedBackupEnvelope {
        format: ENCRYPTED_BACKUP_FORMAT.to_string(),
        version: 1,
        algorithm: "AES-256-GCM".to_string(),
        kdf: "PBKDF2-HMAC-SHA256".to_string(),
        iterations: KDF_ITERATIONS,
        salt_b64: BASE64_STANDARD.encode(salt),
        nonce_b64: BASE64_STANDARD.encode(nonce_bytes),
        ciphertext_b64: BASE64_STANDARD.encode(ciphertext),
    };

    serde_json::to_string_pretty(&envelope)
        .map_err(|e| DbError::Migration(format!("Serialization error: {e}")))
}

/// Decrypt an encrypted backup envelope using password.
pub fn decrypt_backup_json(encrypted_json: &str, password: &str) -> DbResult<String> {
    let envelope: EncryptedBackupEnvelope = serde_json::from_str(encrypted_json)
        .map_err(|e| DbError::Migration(format!("Invalid encrypted backup format: {e}")))?;

    if envelope.format != ENCRYPTED_BACKUP_FORMAT {
        return Err(DbError::Migration(
            "Not a GitPilot encrypted backup".to_string(),
        ));
    }

    let salt = BASE64_STANDARD
        .decode(&envelope.salt_b64)
        .map_err(|e| DbError::Migration(format!("Invalid salt: {e}")))?;
    let nonce_bytes = BASE64_STANDARD
        .decode(&envelope.nonce_b64)
        .map_err(|e| DbError::Migration(format!("Invalid nonce: {e}")))?;
    let ciphertext = BASE64_STANDARD
        .decode(&envelope.ciphertext_b64)
        .map_err(|e| DbError::Migration(format!("Invalid ciphertext: {e}")))?;

    let mut key = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(password.as_bytes(), &salt, envelope.iterations, &mut key);

    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|e| DbError::Migration(format!("Cipher init error: {e}")))?;
    let nonce = Nonce::from_slice(&nonce_bytes);

    let decrypted = cipher.decrypt(nonce, ciphertext.as_ref()).map_err(|_| {
        DbError::Migration("M\u{1EAD}t kh\u{1EA9}u gi\u{1EA3}i m\u{E3} kh\u{F4}ng ch\u{ED}nh x\u{E1}c ho\u{1EB7}c d\u{1EEF} li\u{1EC7}u b\u{1ECB} l\u{1ED7}i".to_string())
    })?;

    String::from_utf8(decrypted)
        .map_err(|e| DbError::Migration(format!("Invalid UTF-8 in decrypted data: {e}")))
}

/// Check if string is an encrypted backup envelope.
pub fn is_encrypted_backup(content: &str) -> bool {
    if let Ok(envelope) = serde_json::from_str::<serde_json::Value>(content) {
        if let Some(format) = envelope.get("format").and_then(|f| f.as_str()) {
            return format == ENCRYPTED_BACKUP_FORMAT;
        }
    }
    false
}

/// Export all database configs and optional preferences into BackupDataV1.
pub fn export_backup(db: &Db, preferences: Option<serde_json::Value>) -> DbResult<BackupDataV1> {
    let repo_records = repos::list(db)?;
    let repos_backup: Vec<BackupRepoItem> = repo_records
        .into_iter()
        .map(|r| BackupRepoItem {
            id: Some(r.id.to_string()),
            name: r.name,
            path: r.path,
            settings: r.settings,
        })
        .collect();

    let identities = git_identities::list(db)?;
    let identities_backup: Vec<BackupIdentityItem> = identities
        .into_iter()
        .map(|i| BackupIdentityItem {
            name: i.name,
            email: i.email,
            avatar_url: i.avatar_url,
            provider: i.provider,
            is_default: Some(i.is_default),
            linked_account_id: i.linked_account_id.map(|u| u.to_string()),
        })
        .collect();

    let account_records = crate::accounts::list(db)?;
    let accounts_backup: Vec<BackupAccountItem> = account_records
        .into_iter()
        .map(|a| BackupAccountItem {
            id: a.id.to_string(),
            provider: a.provider.as_str().to_string(),
            username: a.username,
            email: a.email,
            display_name: a.display_name,
            avatar_url: a.avatar_url,
            is_default: a.is_default,
            token: None,
        })
        .collect();

    let ai_rows = ai_settings::list_all(db)?;
    let ai_backup: Vec<BackupAiSettingItem> = ai_rows
        .into_iter()
        .map(|a| BackupAiSettingItem {
            provider: a.provider,
            model: a.model,
            base_url: a.base_url,
            style_learning_enabled: a.style_learning_enabled != 0,
            max_diff_chars: a.max_diff_chars,
            style_history_count: Some(ai_settings::sanitise_history_count(a.style_history_count)),
            style_include_bodies: Some(a.style_include_bodies != 0),
            diff_context_lines: Some(ai_settings::sanitise_diff_context_lines(
                a.diff_context_lines,
            )),
            diff_max_new_file_lines: Some(ai_settings::sanitise_diff_max_new_file_lines(
                a.diff_max_new_file_lines,
            )),
            commit_message_language: a.commit_message_language.clone(),
            user_agent_enabled: Some(a.user_agent_enabled != 0),
            user_agent: a.user_agent.clone(),
            api_type: a.api_type.clone(),
            api_key: None,
        })
        .collect();

    let active_ai = ai_settings::get_active(db)?.map(|a| a.provider);

    let sftp_server_records = crate::sftp::list_servers(db)?;
    let sftp_servers_backup: Vec<BackupSftpServerItem> = sftp_server_records
        .into_iter()
        .map(|s| BackupSftpServerItem {
            id: s.id,
            name: s.name,
            host: s.host,
            port: s.port,
            username: s.username,
            auth_type: s.auth_type,
            key_path: s.key_path,
            // password: s.password,
            // passphrase: s.passphrase,
            password: None,
            passphrase: None,
        })
        .collect();

    let sftp_profile_records = crate::sftp::list_profiles(db, None)?;
    let mut sftp_profiles_backup = Vec::new();
    for p in sftp_profile_records {
        let repo_path = if let Some(ref rid) = p.repo_id {
            if let Ok(uuid) = Uuid::parse_str(rid) {
                repos::get(db, uuid)?.map(|r| r.path)
            } else {
                None
            }
        } else {
            None
        };
        sftp_profiles_backup.push(BackupSftpProfileItem {
            id: p.id,
            server_id: p.server_id,
            repo_path,
            name: p.name,
            remote_path: p.remote_path,
            local_path: p.local_path,
            ignore_patterns: p.ignore_patterns,
            respect_gitignore: p.respect_gitignore,
        });
    }

    Ok(BackupDataV1 {
        version: 1,
        exported_at: Utc::now(),
        app_version: Some(env!("CARGO_PKG_VERSION").to_string()),
        repos: repos_backup,
        git_identities: identities_backup,
        accounts: accounts_backup,
        ai_settings: ai_backup,
        sftp_servers: sftp_servers_backup,
        sftp_profiles: sftp_profiles_backup,
        active_ai_provider: active_ai,
        preferences,
    })
}

/// Validate a backup string (plaintext or encrypted) and return summary.
pub fn validate_backup(json_str: &str, password: Option<&str>) -> DbResult<BackupSummary> {
    if is_encrypted_backup(json_str) {
        if let Some(pwd) = password.filter(|p| !p.trim().is_empty()) {
            let decrypted_str = decrypt_backup_json(json_str, pwd)?;
            let mut summary = validate_backup_inner(&decrypted_str)?;
            summary.is_encrypted = true;
            summary.needs_password = false;
            return Ok(summary);
        } else {
            return Ok(BackupSummary {
                version: 1,
                exported_at: Utc::now(),
                app_version: None,
                repos_count: 0,
                identities_count: 0,
                accounts_count: 0,
                ai_settings_count: 0,
                sftp_servers_count: 0,
                sftp_profiles_count: 0,
                has_preferences: false,
                is_encrypted: true,
                contains_secrets: true,
                needs_password: true,
            });
        }
    }

    validate_backup_inner(json_str)
}

fn validate_backup_inner(json_str: &str) -> DbResult<BackupSummary> {
    let data: BackupDataV1 = serde_json::from_str(json_str)
        .map_err(|e| DbError::Migration(format!("Invalid backup JSON format: {e}")))?;

    if data.version != 1 {
        return Err(DbError::Migration(format!(
            "Unsupported backup version: {}",
            data.version
        )));
    }

    let contains_secrets = data.accounts.iter().any(|a| a.token.is_some())
        || data.ai_settings.iter().any(|a| a.api_key.is_some())
        || data
            .sftp_servers
            .iter()
            .any(|s| s.password.is_some() || s.passphrase.is_some());

    Ok(BackupSummary {
        version: data.version,
        exported_at: data.exported_at,
        app_version: data.app_version,
        repos_count: data.repos.len(),
        identities_count: data.git_identities.len(),
        accounts_count: data.accounts.len(),
        ai_settings_count: data.ai_settings.len(),
        sftp_servers_count: data.sftp_servers.len(),
        sftp_profiles_count: data.sftp_profiles.len(),
        has_preferences: data.preferences.is_some(),
        is_encrypted: false,
        contains_secrets,
        needs_password: false,
    })
}

/// Import backup data into the database.
pub fn import_backup(
    db: &Db,
    backup: BackupDataV1,
    mode: ImportMode,
    options: ImportOptions,
) -> DbResult<ImportReport> {
    if backup.version != 1 {
        return Err(DbError::Migration(format!(
            "Unsupported backup version: {}",
            backup.version
        )));
    }

    let mut report = ImportReport {
        repos_imported: 0,
        identities_imported: 0,
        accounts_imported: 0,
        ai_settings_imported: 0,
        sftp_servers_imported: 0,
        sftp_profiles_imported: 0,
        preferences: if options.include_preferences {
            backup.preferences.clone()
        } else {
            None
        },
        secrets_restored: 0,
    };

    let now = Utc::now().timestamp();

    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;

        // 1. Repositories
        if options.include_repos {
            if mode == ImportMode::CleanReplace {
                tx.execute("DELETE FROM repos", [])?;
            }

            let mut insert_repo_stmt = tx.prepare(
                "INSERT INTO repos (id, path, name, settings_json, added_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(path) DO UPDATE SET
                    name = excluded.name,
                    settings_json = excluded.settings_json",
            )?;

            for r in backup.repos {
                let id = r.id.unwrap_or_else(|| Uuid::new_v4().to_string());
                let settings_str = serde_json::to_string(&r.settings)
                    .unwrap_or_else(|_| "{}".to_string());
                insert_repo_stmt.execute(params![
                    id,
                    r.path,
                    r.name,
                    settings_str,
                    now
                ])?;
                report.repos_imported += 1;
            }
        }

        // 2. Git Remote Accounts
        if options.include_accounts {
            if mode == ImportMode::CleanReplace {
                tx.execute("DELETE FROM accounts", [])?;
            }

            let mut insert_acc_stmt = tx.prepare(
                "INSERT INTO accounts (id, provider, username, email, display_name, avatar_url, keyring_key, created_at, last_used_at, is_default)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(id) DO UPDATE SET
                    provider = excluded.provider,
                    username = excluded.username,
                    email = excluded.email,
                    display_name = excluded.display_name,
                    avatar_url = excluded.avatar_url,
                    keyring_key = excluded.keyring_key,
                    is_default = excluded.is_default",
            )?;

            for a in backup.accounts {
                let is_def = if a.is_default { 1 } else { 0 };
                let keyring_key = gitpilot_accounts::Account::keyring_key_for(&a.provider, &a.id);
                insert_acc_stmt.execute(params![
                    a.id,
                    a.provider,
                    a.username,
                    a.email,
                    a.display_name,
                    a.avatar_url,
                    keyring_key,
                    now,
                    now,
                    is_def,
                ])?;
                report.accounts_imported += 1;
            }
        }

        // 3. Git Identities (accounts must exist before linked identities)
        if options.include_identities {
            if mode == ImportMode::CleanReplace {
                tx.execute("DELETE FROM git_identities", [])?;
            }

            let mut insert_id_stmt = tx.prepare(
                "INSERT INTO git_identities (id, name, email, avatar_url, provider, linked_account_id, created_at, is_default)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(name, email) DO UPDATE SET
                    avatar_url = excluded.avatar_url,
                    provider = excluded.provider,
                    linked_account_id = excluded.linked_account_id,
                    is_default = excluded.is_default",
            )?;

            for i in backup.git_identities {
                let id = Uuid::new_v4().to_string();
                let is_def = if i.is_default == Some(true) { 1 } else { 0 };
                insert_id_stmt.execute(params![
                    id,
                    i.name,
                    i.email,
                    i.avatar_url,
                    i.provider,
                    i.linked_account_id,
                    now,
                    is_def,
                ])?;
                report.identities_imported += 1;
            }
        }

        // 4. AI Settings
        if options.include_ai {
            if mode == ImportMode::CleanReplace {
                tx.execute("DELETE FROM ai_settings_v2", [])?;
            }

            let mut insert_ai_stmt = tx.prepare(
                "INSERT INTO ai_settings_v2 (provider, model, base_url, style_learning_enabled, max_diff_chars, commit_message_language, style_history_count, style_include_bodies, diff_context_lines, diff_max_new_file_lines, user_agent_enabled, user_agent, api_type, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                 ON CONFLICT(provider) DO UPDATE SET
                    model = excluded.model,
                    base_url = excluded.base_url,
                    style_learning_enabled = excluded.style_learning_enabled,
                    max_diff_chars = excluded.max_diff_chars,
                    commit_message_language = excluded.commit_message_language,
                    style_history_count = excluded.style_history_count,
                    style_include_bodies = excluded.style_include_bodies,
                    diff_context_lines = excluded.diff_context_lines,
                    diff_max_new_file_lines = excluded.diff_max_new_file_lines,
                    user_agent_enabled = excluded.user_agent_enabled,
                    user_agent = excluded.user_agent,
                    api_type = excluded.api_type,
                    updated_at = excluded.updated_at",
            )?;

            for a in backup.ai_settings {
                insert_ai_stmt.execute(params![
                    a.provider,
                    a.model,
                    a.base_url,
                    if a.style_learning_enabled { 1 } else { 0 },
                    a.max_diff_chars,
                    a.commit_message_language,
                    // Older backups predate these columns; fall back to the
                    // receiver's defaults rather than guessing a value.
                    ai_settings::sanitise_history_count(
                        a.style_history_count.unwrap_or(ai_settings::DEFAULT_STYLE_HISTORY_COUNT),
                    ),
                    if a.style_include_bodies.unwrap_or(true) { 1 } else { 0 },
                    ai_settings::sanitise_diff_context_lines(
                        a.diff_context_lines
                            .unwrap_or(ai_settings::DEFAULT_DIFF_CONTEXT_LINES),
                    ),
                    ai_settings::sanitise_diff_max_new_file_lines(
                        a.diff_max_new_file_lines
                            .unwrap_or(ai_settings::DEFAULT_DIFF_MAX_NEW_FILE_LINES),
                    ),
                    if a.user_agent_enabled.unwrap_or(true) { 1 } else { 0 },
                    a.user_agent,
                    a.api_type,
                    now
                ])?;
                report.ai_settings_imported += 1;
            }

            if let Some(active_provider) = backup.active_ai_provider {
                tx.execute(
                    "INSERT INTO ai_settings_active (id, provider, updated_at) VALUES (1, ?1, ?2)
                     ON CONFLICT(id) DO UPDATE SET
                        provider = excluded.provider,
                        updated_at = excluded.updated_at",
                    params![active_provider, now],
                )?;
            }
        }

        // 5. SFTP Servers & Profiles
        if options.include_sftp {
            if mode == ImportMode::CleanReplace {
                tx.execute("DELETE FROM sftp_profiles", [])?;
                tx.execute("DELETE FROM sftp_servers", [])?;
            }

            let mut insert_server_stmt = tx.prepare(
                "INSERT INTO sftp_servers (id, name, host, port, username, auth_type, key_path, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    host = excluded.host,
                    port = excluded.port,
                    username = excluded.username,
                    auth_type = excluded.auth_type,
                    key_path = excluded.key_path,
                    updated_at = excluded.updated_at",
            )?;

            let now_dt = Utc::now().to_rfc3339();

            for s in backup.sftp_servers {
                insert_server_stmt.execute(params![
                    s.id,
                    s.name,
                    s.host,
                    s.port as i64,
                    s.username,
                    s.auth_type,
                    s.key_path,
                    now_dt,
                    now_dt,
                ])?;
                report.sftp_servers_imported += 1;
            }

            let mut insert_profile_stmt = tx.prepare(
                "INSERT INTO sftp_profiles (id, server_id, repo_id, name, remote_path, local_path, ignore_patterns, created_at, updated_at, respect_gitignore)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(id) DO UPDATE SET
                    server_id = excluded.server_id,
                    repo_id = excluded.repo_id,
                    name = excluded.name,
                    remote_path = excluded.remote_path,
                    local_path = excluded.local_path,
                    ignore_patterns = excluded.ignore_patterns,
                    respect_gitignore = excluded.respect_gitignore,
                    updated_at = excluded.updated_at",
            )?;

            for p in backup.sftp_profiles {
                let matched_repo_id: Option<String> = if let Some(ref rpath) = p.repo_path {
                    let mut find_repo_stmt = tx.prepare("SELECT id FROM repos WHERE path = ?1")?;
                    find_repo_stmt.query_row(params![rpath], |row| row.get(0)).optional()?
                } else {
                    None
                };

                insert_profile_stmt.execute(params![
                    p.id,
                    p.server_id,
                    matched_repo_id,
                    p.name,
                    p.remote_path,
                    p.local_path,
                    p.ignore_patterns,
                    now_dt,
                    now_dt,
                    p.respect_gitignore,
                ])?;
                report.sftp_profiles_imported += 1;
            }
        }

        tx.commit()?;
        Ok(())
    })?;

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_export_and_import_merge() {
        let db = Db::open_in_memory().unwrap();

        // Seed initial data
        repos::add(&db, "/path/to/repo-a", "repo-a").unwrap();
        git_identities::upsert(
            &db,
            git_identities::UpsertIdentity {
                id: None,
                name: "Alice",
                email: "alice@example.com",
                avatar_url: None,
                provider: None,
                linked_account_id: None,
                is_default: None,
            },
        )
        .unwrap();

        let prefs = serde_json::json!({
            "theme": "dark",
            "lang": "vi"
        });

        let backup = export_backup(&db, Some(prefs)).unwrap();
        assert_eq!(backup.repos.len(), 1);
        assert_eq!(backup.git_identities.len(), 1);

        let json_str = serde_json::to_string_pretty(&backup).unwrap();
        let summary = validate_backup(&json_str, None).unwrap();
        assert_eq!(summary.repos_count, 1);
        assert_eq!(summary.identities_count, 1);
        assert!(summary.has_preferences);
        assert!(!summary.is_encrypted);

        // Test import in memory
        let db2 = Db::open_in_memory().unwrap();
        let report =
            import_backup(&db2, backup, ImportMode::Merge, ImportOptions::default()).unwrap();

        assert_eq!(report.repos_imported, 1);
        assert_eq!(report.identities_imported, 1);
        assert_eq!(repos::list(&db2).unwrap().len(), 1);
        assert_eq!(git_identities::list(&db2).unwrap().len(), 1);
    }

    #[test]
    fn test_json_roundtrip_with_linked_identity() {
        let source = Db::open_in_memory().unwrap();
        let account_id = Uuid::new_v4().to_string();
        source.with_conn(|c| {
            c.execute(
                "INSERT INTO accounts (id, provider, username, email, display_name, keyring_key, created_at, last_used_at) VALUES (?1, 'github', 'alice', 'alice@example.com', 'Alice', 'test-key', 0, 0)",
                params![account_id],
            )?;
            Ok(())
        }).unwrap();
        git_identities::upsert(
            &source,
            git_identities::UpsertIdentity {
                id: None,
                name: "Alice",
                email: "alice@example.com",
                avatar_url: None,
                provider: Some("github"),
                linked_account_id: Some(Uuid::parse_str(&account_id).unwrap()),
                is_default: Some(true),
            },
        )
        .unwrap();
        let json = serde_json::to_string(&export_backup(&source, None).unwrap()).unwrap();
        for mode in [ImportMode::Merge, ImportMode::CleanReplace] {
            let target = Db::open_in_memory().unwrap();
            // Re-import as well to exercise replacement of existing account links.
            for _ in 0..2 {
                let backup = serde_json::from_str(&json).unwrap();
                let report =
                    import_backup(&target, backup, mode, ImportOptions::default()).unwrap();
                assert_eq!(report.accounts_imported, 1);
                assert_eq!(report.identities_imported, 1);
                let identities = git_identities::list(&target).unwrap();
                assert_eq!(identities.len(), 1);
                assert_eq!(
                    identities[0].linked_account_id.unwrap().to_string(),
                    account_id
                );
            }
        }
    }

    #[test]
    fn test_encrypted_backup_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        repos::add(&db, "/path/to/repo-enc", "repo-enc").unwrap();

        let mut backup = export_backup(&db, None).unwrap();
        backup.ai_settings.push(BackupAiSettingItem {
            provider: "openai".to_string(),
            model: "gpt-4o".to_string(),
            base_url: None,
            style_learning_enabled: true,
            max_diff_chars: 5000,
            style_history_count: Some(12),
            style_include_bodies: Some(true),
            diff_context_lines: Some(3),
            diff_max_new_file_lines: Some(0),
            commit_message_language: Some("en".to_string()),
            user_agent_enabled: Some(true),
            user_agent: None,
            api_type: None,
            api_key: Some("sk-secret-12345".to_string()),
        });

        let json_str = serde_json::to_string(&backup).unwrap();
        let password = "MySecretMasterPassword123!";

        let encrypted = encrypt_backup_json(&json_str, password).unwrap();
        assert!(is_encrypted_backup(&encrypted));

        // Validation without password shows encrypted state
        let summary_locked = validate_backup(&encrypted, None).unwrap();
        assert!(summary_locked.is_encrypted);
        assert!(summary_locked.needs_password);

        // Validation with wrong password fails
        assert!(validate_backup(&encrypted, Some("wrongpass")).is_err());

        // Validation with correct password reveals content
        let summary_unlocked = validate_backup(&encrypted, Some(password)).unwrap();
        assert!(summary_unlocked.is_encrypted);
        assert!(!summary_unlocked.needs_password);
        assert_eq!(summary_unlocked.repos_count, 1);
        assert_eq!(summary_unlocked.ai_settings_count, 1);
        assert!(summary_unlocked.contains_secrets);

        // Decrypt and check secret
        let decrypted_json = decrypt_backup_json(&encrypted, password).unwrap();
        let decrypted_backup: BackupDataV1 = serde_json::from_str(&decrypted_json).unwrap();
        assert_eq!(
            decrypted_backup.ai_settings[0].api_key.as_deref(),
            Some("sk-secret-12345")
        );
    }
}
