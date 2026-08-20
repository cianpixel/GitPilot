//! Repository records. Accounts live elsewhere (in `gitpilot-accounts`); this
//! module only deals with the user-added repo list and per-repo preferences.

use crate::{Db, DbResult};
use chrono::{DateTime, Utc};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoSettings {
    pub default_branch: Option<String>,
    /// Account UUID preferred for this repo, if any.
    pub preferred_account_id: Option<Uuid>,
    /// Push behavior: "current" or "set-upstream".
    pub push_mode: String,
}

impl Default for RepoSettings {
    fn default() -> Self {
        Self {
            default_branch: None,
            preferred_account_id: None,
            push_mode: "set-upstream".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoRecord {
    pub id: Uuid,
    pub path: String,
    pub name: String,
    pub settings: RepoSettings,
    pub added_at: DateTime<Utc>,
    pub last_scanned_at: Option<DateTime<Utc>>,
}

pub fn list(db: &Db) -> DbResult<Vec<RepoRecord>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT id, path, name, settings_json, added_at, last_scanned_at FROM repos ORDER BY name")?;
        let rows = stmt.query_map([], |row| {
            let id_str: String = row.get(0)?;
            let id = Uuid::parse_str(&id_str).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
            })?;
            let settings_json: String = row.get(3)?;
            let settings: RepoSettings = serde_json::from_str(&settings_json).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(3, rusqlite::types::Type::Text, Box::new(e))
            })?;
            let added_at_ts: i64 = row.get(4)?;
            let last_scanned: Option<i64> = row.get(5)?;
            Ok(RepoRecord {
                id,
                path: row.get(1)?,
                name: row.get(2)?,
                settings,
                added_at: DateTime::<Utc>::from_timestamp(added_at_ts, 0).unwrap_or_else(Utc::now),
                last_scanned_at: last_scanned
                    .and_then(|ts| DateTime::<Utc>::from_timestamp(ts, 0)),
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn add(db: &Db, path: &str, name: &str) -> DbResult<RepoRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().timestamp();
    let settings = RepoSettings::default();
    let settings_json = serde_json::to_string(&settings).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO repos (id, path, name, settings_json, added_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id.to_string(), path, name, settings_json, now],
        )?;
        Ok(())
    })?;
    Ok(RepoRecord {
        id,
        path: path.to_string(),
        name: name.to_string(),
        settings,
        added_at: DateTime::<Utc>::from_timestamp(now, 0).unwrap_or_else(Utc::now),
        last_scanned_at: None,
    })
}

pub fn remove(db: &Db, id: Uuid) -> DbResult<()> {
    db.with_conn(|c| {
        let n = c.execute("DELETE FROM repos WHERE id = ?1", params![id.to_string()])?;
        if n == 0 {
            return Err(crate::DbError::NotFound);
        }
        Ok(())
    })
}

pub fn remove_all(db: &Db) -> DbResult<()> {
    db.with_conn(|c| {
        c.execute("DELETE FROM repos", [])?;
        Ok(())
    })
}

pub fn get(db: &Db, id: Uuid) -> DbResult<Option<RepoRecord>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT id, path, name, settings_json, added_at, last_scanned_at FROM repos WHERE id = ?1")?;
        let row = stmt
            .query_row(params![id.to_string()], |row| {
                let id_str: String = row.get(0)?;
                let id = Uuid::parse_str(&id_str).map_err(|e| {
                    rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
                })?;
                let settings_json: String = row.get(3)?;
                let settings: RepoSettings = serde_json::from_str(&settings_json).map_err(|e| {
                    rusqlite::Error::FromSqlConversionFailure(3, rusqlite::types::Type::Text, Box::new(e))
                })?;
                let added_at_ts: i64 = row.get(4)?;
                let last_scanned: Option<i64> = row.get(5)?;
                Ok(RepoRecord {
                    id,
                    path: row.get(1)?,
                    name: row.get(2)?,
                    settings,
                    added_at: DateTime::<Utc>::from_timestamp(added_at_ts, 0).unwrap_or_else(Utc::now),
                    last_scanned_at: last_scanned
                        .and_then(|ts| DateTime::<Utc>::from_timestamp(ts, 0)),
                })
            })
            .optional()?;
        Ok(row)
    })
}

/// Overwrite the settings JSON for a repo. Used by the account switcher to
/// persist the preferred account for a specific repository.
pub fn update_settings(db: &Db, id: Uuid, settings: &RepoSettings) -> DbResult<()> {
    let settings_json = serde_json::to_string(settings).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    db.with_conn(|c| {
        let n = c.execute(
            "UPDATE repos SET settings_json = ?1 WHERE id = ?2",
            params![settings_json, id.to_string()],
        )?;
        if n == 0 {
            return Err(crate::DbError::NotFound);
        }
        Ok(())
    })
}
