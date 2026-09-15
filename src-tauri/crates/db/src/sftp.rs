//! SFTP profile storage in SQLite.

use crate::{Db, DbResult};
use chrono::{DateTime, Utc};
use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SftpProfileRecord {
    pub id: String,
    pub repo_id: Option<String>,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String, // "password" | "private_key"
    pub key_path: Option<String>,
    pub password: Option<String>,
    pub passphrase: Option<String>,
    pub remote_path: String,
    pub ignore_patterns: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

fn row_to_profile(row: &Row<'_>) -> rusqlite::Result<SftpProfileRecord> {
    let created_str: String = row.get("created_at")?;
    let updated_str: String = row.get("updated_at")?;
    let created_at = DateTime::parse_from_rfc3339(&created_str)
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now());
    let updated_at = DateTime::parse_from_rfc3339(&updated_str)
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now());

    let port_i: i64 = row.get("port")?;

    Ok(SftpProfileRecord {
        id: row.get("id")?,
        repo_id: row.get("repo_id")?,
        name: row.get("name")?,
        host: row.get("host")?,
        port: port_i as u16,
        username: row.get("username")?,
        auth_type: row.get("auth_type")?,
        key_path: row.get("key_path")?,
        password: row.get("password")?,
        passphrase: row.get("passphrase")?,
        remote_path: row.get("remote_path")?,
        ignore_patterns: row.get("ignore_patterns")?,
        created_at,
        updated_at,
    })
}

pub fn list(db: &Db, repo_id: Option<&str>) -> DbResult<Vec<SftpProfileRecord>> {
    db.with_conn(|c| {
        let mut out = Vec::new();
        if let Some(rid) = repo_id {
            let mut stmt = c.prepare(
                "SELECT id, repo_id, name, host, port, username, auth_type, key_path, password, passphrase, remote_path, ignore_patterns, created_at, updated_at
                 FROM sftp_profiles
                 WHERE repo_id = ?1 OR repo_id IS NULL
                 ORDER BY name ASC",
            )?;
            let rows = stmt.query_map(params![rid], row_to_profile)?;
            for r in rows {
                out.push(r?);
            }
        } else {
            let mut stmt = c.prepare(
                "SELECT id, repo_id, name, host, port, username, auth_type, key_path, password, passphrase, remote_path, ignore_patterns, created_at, updated_at
                 FROM sftp_profiles
                 ORDER BY name ASC",
            )?;
            let rows = stmt.query_map([], row_to_profile)?;
            for r in rows {
                out.push(r?);
            }
        }
        Ok(out)
    })
}

pub fn get(db: &Db, id: &str) -> DbResult<Option<SftpProfileRecord>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, repo_id, name, host, port, username, auth_type, key_path, password, passphrase, remote_path, ignore_patterns, created_at, updated_at
             FROM sftp_profiles
             WHERE id = ?1",
        )?;
        let profile = stmt.query_row(params![id], row_to_profile).optional()?;
        Ok(profile)
    })
}

pub fn upsert(db: &Db, profile: &SftpProfileRecord) -> DbResult<()> {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO sftp_profiles (id, repo_id, name, host, port, username, auth_type, key_path, password, passphrase, remote_path, ignore_patterns, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
             ON CONFLICT(id) DO UPDATE SET
                repo_id = excluded.repo_id,
                name = excluded.name,
                host = excluded.host,
                port = excluded.port,
                username = excluded.username,
                auth_type = excluded.auth_type,
                key_path = excluded.key_path,
                password = excluded.password,
                passphrase = excluded.passphrase,
                remote_path = excluded.remote_path,
                ignore_patterns = excluded.ignore_patterns,
                updated_at = excluded.updated_at",
            params![
                profile.id,
                profile.repo_id,
                profile.name,
                profile.host,
                profile.port as i64,
                profile.username,
                profile.auth_type,
                profile.key_path,
                profile.password,
                profile.passphrase,
                profile.remote_path,
                profile.ignore_patterns,
                profile.created_at.to_rfc3339(),
                profile.updated_at.to_rfc3339(),
            ],
        )?;
        Ok(())
    })
}

pub fn delete(db: &Db, id: &str) -> DbResult<bool> {
    db.with_conn(|c| {
        let count = c.execute("DELETE FROM sftp_profiles WHERE id = ?1", params![id])?;
        Ok(count > 0)
    })
}
