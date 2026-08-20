//! Backup and restore logic for GitPilot database and configurations.

use crate::ai_settings;
use crate::git_identities;
use crate::repos::{self, RepoSettings};
use crate::{Db, DbError, DbResult};
use chrono::{DateTime, Utc};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupRepoItem {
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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupAiSettingItem {
    pub provider: String,
    pub model: String,
    pub base_url: Option<String>,
    pub style_learning_enabled: bool,
    pub max_diff_chars: i64,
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
    pub ai_settings: Vec<BackupAiSettingItem>,
    #[serde(default)]
    pub active_ai_provider: Option<String>,
    #[serde(default)]
    pub preferences: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupSummary {
    pub version: u32,
    pub exported_at: DateTime<Utc>,
    pub app_version: Option<String>,
    pub repos_count: usize,
    pub identities_count: usize,
    pub ai_settings_count: usize,
    pub has_preferences: bool,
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
    pub include_ai: bool,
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
            include_ai: true,
            include_preferences: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportReport {
    pub repos_imported: usize,
    pub identities_imported: usize,
    pub ai_settings_imported: usize,
    pub preferences: Option<serde_json::Value>,
}

/// Export all database configs and optional preferences into BackupDataV1.
pub fn export_backup(db: &Db, preferences: Option<serde_json::Value>) -> DbResult<BackupDataV1> {
    let repo_records = repos::list(db)?;
    let repos_backup: Vec<BackupRepoItem> = repo_records
        .into_iter()
        .map(|r| BackupRepoItem {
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
        })
        .collect();

    let active_ai = ai_settings::get_active(db)?.map(|a| a.provider);

    Ok(BackupDataV1 {
        version: 1,
        exported_at: Utc::now(),
        app_version: Some(env!("CARGO_PKG_VERSION").to_string()),
        repos: repos_backup,
        git_identities: identities_backup,
        ai_settings: ai_backup,
        active_ai_provider: active_ai,
        preferences,
    })
}

/// Validate a backup JSON string and return its summary.
pub fn validate_backup(json_str: &str) -> DbResult<BackupSummary> {
    let data: BackupDataV1 = serde_json::from_str(json_str)
        .map_err(|e| DbError::Migration(format!("Invalid backup JSON format: {e}")))?;

    if data.version != 1 {
        return Err(DbError::Migration(format!(
            "Unsupported backup version: {}",
            data.version
        )));
    }

    Ok(BackupSummary {
        version: data.version,
        exported_at: data.exported_at,
        app_version: data.app_version,
        repos_count: data.repos.len(),
        identities_count: data.git_identities.len(),
        ai_settings_count: data.ai_settings.len(),
        has_preferences: data.preferences.is_some(),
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
        ai_settings_imported: 0,
        preferences: if options.include_preferences {
            backup.preferences.clone()
        } else {
            None
        },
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
                let id = Uuid::new_v4().to_string();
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

        // 2. Git Identities
        if options.include_identities {
            if mode == ImportMode::CleanReplace {
                tx.execute("DELETE FROM git_identities", [])?;
            }

            let mut insert_id_stmt = tx.prepare(
                "INSERT INTO git_identities (id, name, email, avatar_url, provider, created_at, is_default)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(name, email) DO UPDATE SET
                    avatar_url = excluded.avatar_url,
                    provider = excluded.provider,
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
                    now,
                    is_def,
                ])?;
                report.identities_imported += 1;
            }
        }

        // 3. AI Settings
        if options.include_ai {
            if mode == ImportMode::CleanReplace {
                tx.execute("DELETE FROM ai_settings_v2", [])?;
            }

            let mut insert_ai_stmt = tx.prepare(
                "INSERT INTO ai_settings_v2 (provider, model, base_url, style_learning_enabled, max_diff_chars, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(provider) DO UPDATE SET
                    model = excluded.model,
                    base_url = excluded.base_url,
                    style_learning_enabled = excluded.style_learning_enabled,
                    max_diff_chars = excluded.max_diff_chars,
                    updated_at = excluded.updated_at",
            )?;

            for a in backup.ai_settings {
                insert_ai_stmt.execute(params![
                    a.provider,
                    a.model,
                    a.base_url,
                    if a.style_learning_enabled { 1 } else { 0 },
                    a.max_diff_chars,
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
        let summary = validate_backup(&json_str).unwrap();
        assert_eq!(summary.repos_count, 1);
        assert_eq!(summary.identities_count, 1);
        assert!(summary.has_preferences);

        // Test import in memory
        let db2 = Db::open_in_memory().unwrap();
        let report =
            import_backup(&db2, backup, ImportMode::Merge, ImportOptions::default()).unwrap();

        assert_eq!(report.repos_imported, 1);
        assert_eq!(report.identities_imported, 1);
        assert_eq!(repos::list(&db2).unwrap().len(), 1);
        assert_eq!(git_identities::list(&db2).unwrap().len(), 1);
    }
}
