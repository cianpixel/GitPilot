//! SFTP server and profile storage in SQLite.

use crate::{Db, DbResult};
use chrono::{DateTime, Utc};
use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SftpServerRecord {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String, // "password" | "private_key"
    pub key_path: Option<String>,
    pub password: Option<String>,
    pub passphrase: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl SftpServerRecord {
    pub fn to_dummy_profile(&self) -> SftpProfileRecord {
        SftpProfileRecord {
            id: self.id.clone(),
            server_id: self.id.clone(),
            repo_id: None,
            name: self.name.clone(),
            remote_path: "/".to_string(),
            local_path: None,
            ignore_patterns: String::new(),
            respect_gitignore: None,
            created_at: self.created_at,
            updated_at: self.updated_at,
            server_name: Some(self.name.clone()),
            host: self.host.clone(),
            port: self.port,
            username: self.username.clone(),
            auth_type: self.auth_type.clone(),
            key_path: self.key_path.clone(),
            password: self.password.clone(),
            passphrase: self.passphrase.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SftpProfileRecord {
    pub id: String,
    pub server_id: String,
    pub repo_id: Option<String>,
    pub name: String,
    pub remote_path: String,
    #[serde(default)]
    pub local_path: Option<String>,
    pub ignore_patterns: String,
    #[serde(default)]
    pub respect_gitignore: Option<bool>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,

    // Fields populated from linked server
    #[serde(default)]
    pub server_name: Option<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String,
    pub key_path: Option<String>,
    pub password: Option<String>,
    pub passphrase: Option<String>,
}

fn row_to_server(row: &Row<'_>) -> rusqlite::Result<SftpServerRecord> {
    let created_str: String = row.get("created_at")?;
    let updated_str: String = row.get("updated_at")?;
    let created_at = DateTime::parse_from_rfc3339(&created_str)
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now());
    let updated_at = DateTime::parse_from_rfc3339(&updated_str)
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now());

    let port_i: i64 = row.get("port")?;

    Ok(SftpServerRecord {
        id: row.get("id")?,
        name: row.get("name")?,
        host: row.get("host")?,
        port: port_i as u16,
        username: row.get("username")?,
        auth_type: row.get("auth_type")?,
        key_path: row.get("key_path")?,
        password: row.get("password")?,
        passphrase: row.get("passphrase")?,
        created_at,
        updated_at,
    })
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
        server_id: row.get("server_id")?,
        repo_id: row.get("repo_id")?,
        name: row.get("name")?,
        remote_path: row.get("remote_path")?,
        local_path: row.get("local_path").ok().flatten(),
        ignore_patterns: row.get("ignore_patterns")?,
        respect_gitignore: row.get("respect_gitignore")?,
        created_at,
        updated_at,
        server_name: row.get("server_name")?,
        host: row.get("host")?,
        port: port_i as u16,
        username: row.get("username")?,
        auth_type: row.get("auth_type")?,
        key_path: row.get("key_path")?,
        password: row.get("password")?,
        passphrase: row.get("passphrase")?,
    })
}

// ----- Servers CRUD -----

pub fn list_servers(db: &Db) -> DbResult<Vec<SftpServerRecord>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, host, port, username, auth_type, key_path, password, passphrase, created_at, updated_at
             FROM sftp_servers
             ORDER BY name ASC",
        )?;
        let rows = stmt.query_map([], row_to_server)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn get_server(db: &Db, id: &str) -> DbResult<Option<SftpServerRecord>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, host, port, username, auth_type, key_path, password, passphrase, created_at, updated_at
             FROM sftp_servers
             WHERE id = ?1",
        )?;
        let server = stmt.query_row(params![id], row_to_server).optional()?;
        Ok(server)
    })
}

pub fn upsert_server(db: &Db, server: &SftpServerRecord) -> DbResult<()> {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO sftp_servers (id, name, host, port, username, auth_type, key_path, password, passphrase, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                host = excluded.host,
                port = excluded.port,
                username = excluded.username,
                auth_type = excluded.auth_type,
                key_path = excluded.key_path,
                password = excluded.password,
                passphrase = excluded.passphrase,
                updated_at = excluded.updated_at",
            params![
                server.id,
                server.name,
                server.host,
                server.port as i64,
                server.username,
                server.auth_type,
                server.key_path,
                server.password,
                server.passphrase,
                server.created_at.to_rfc3339(),
                server.updated_at.to_rfc3339(),
            ],
        )?;
        Ok(())
    })
}

pub fn delete_server(db: &Db, id: &str) -> DbResult<bool> {
    db.with_conn(|c| {
        let count = c.execute("DELETE FROM sftp_servers WHERE id = ?1", params![id])?;
        Ok(count > 0)
    })
}

// ----- Profiles CRUD -----

pub fn list_profiles(db: &Db, repo_id: Option<&str>) -> DbResult<Vec<SftpProfileRecord>> {
    db.with_conn(|c| {
        let mut out = Vec::new();
        if let Some(rid) = repo_id {
            let mut stmt = c.prepare(
                "SELECT p.id, p.server_id, p.repo_id, p.name, p.remote_path, p.local_path, p.ignore_patterns, p.respect_gitignore, p.created_at, p.updated_at,
                        s.name AS server_name, s.host, s.port, s.username, s.auth_type, s.key_path, s.password, s.passphrase
                 FROM sftp_profiles p
                 JOIN sftp_servers s ON p.server_id = s.id
                 WHERE p.repo_id = ?1 OR p.repo_id IS NULL
                 ORDER BY p.name ASC",
            )?;
            let rows = stmt.query_map(params![rid], row_to_profile)?;
            for r in rows {
                out.push(r?);
            }
        } else {
            let mut stmt = c.prepare(
                "SELECT p.id, p.server_id, p.repo_id, p.name, p.remote_path, p.local_path, p.ignore_patterns, p.respect_gitignore, p.created_at, p.updated_at,
                        s.name AS server_name, s.host, s.port, s.username, s.auth_type, s.key_path, s.password, s.passphrase
                 FROM sftp_profiles p
                 JOIN sftp_servers s ON p.server_id = s.id
                 ORDER BY p.name ASC",
            )?;
            let rows = stmt.query_map([], row_to_profile)?;
            for r in rows {
                out.push(r?);
            }
        }
        Ok(out)
    })
}

pub fn get_profile(db: &Db, id: &str) -> DbResult<Option<SftpProfileRecord>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT p.id, p.server_id, p.repo_id, p.name, p.remote_path, p.local_path, p.ignore_patterns, p.respect_gitignore, p.created_at, p.updated_at,
                    s.name AS server_name, s.host, s.port, s.username, s.auth_type, s.key_path, s.password, s.passphrase
             FROM sftp_profiles p
             JOIN sftp_servers s ON p.server_id = s.id
             WHERE p.id = ?1",
        )?;
        let profile = stmt.query_row(params![id], row_to_profile).optional()?;
        Ok(profile)
    })
}

pub fn upsert_profile(db: &Db, profile: &SftpProfileRecord) -> DbResult<()> {
    db.with_conn(|c| {
        c.execute(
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
            params![
                profile.id,
                profile.server_id,
                profile.repo_id,
                profile.name,
                profile.remote_path,
                profile.local_path,
                profile.ignore_patterns,
                profile.created_at.to_rfc3339(),
                profile.updated_at.to_rfc3339(),
                profile.respect_gitignore,
            ],
        )?;
        Ok(())
    })
}

pub fn delete_profile(db: &Db, id: &str) -> DbResult<bool> {
    db.with_conn(|c| {
        let count = c.execute("DELETE FROM sftp_profiles WHERE id = ?1", params![id])?;
        Ok(count > 0)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_profile(db: &Db) -> SftpProfileRecord {
        let server = SftpServerRecord {
            id: "server".into(),
            name: "Test".into(),
            host: "example.invalid".into(),
            port: 22,
            username: "user".into(),
            auth_type: "password".into(),
            key_path: None,
            password: None,
            passphrase: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        };
        upsert_server(db, &server).unwrap();
        let mut profile = server.to_dummy_profile();
        profile.id = "profile".into();
        profile
    }

    #[test]
    fn profile_gitignore_policy_round_trips_and_is_independent() {
        let db = Db::open_in_memory().unwrap();
        let mut profile = setup_profile(&db);
        for policy in [None, Some(false), Some(true)] {
            profile.respect_gitignore = policy;
            upsert_profile(&db, &profile).unwrap();
            assert_eq!(
                get_profile(&db, "profile")
                    .unwrap()
                    .unwrap()
                    .respect_gitignore,
                policy
            );
            assert_eq!(
                list_profiles(&db, None).unwrap()[0].respect_gitignore,
                policy
            );
        }
        let mut duplicate = profile.clone();
        duplicate.id = "duplicate".into();
        duplicate.respect_gitignore = Some(false);
        upsert_profile(&db, &duplicate).unwrap();
        assert_eq!(
            get_profile(&db, "profile")
                .unwrap()
                .unwrap()
                .respect_gitignore,
            Some(true)
        );
        assert_eq!(
            get_profile(&db, "duplicate")
                .unwrap()
                .unwrap()
                .respect_gitignore,
            Some(false)
        );
    }

    #[test]
    fn backup_restore_preserves_policy_and_accepts_older_backups() {
        let db = Db::open_in_memory().unwrap();
        let mut profile = setup_profile(&db);
        profile.respect_gitignore = Some(false);
        upsert_profile(&db, &profile).unwrap();
        let backup = crate::backup::export_backup(&db, None).unwrap();
        assert_eq!(backup.sftp_profiles[0].respect_gitignore, Some(false));
        let mut json = serde_json::to_value(&backup).unwrap();
        for legacy in [false, true] {
            if legacy {
                json["sftp_profiles"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("respect_gitignore");
            }
            let target = Db::open_in_memory().unwrap();
            crate::backup::import_backup(
                &target,
                serde_json::from_value(json.clone()).unwrap(),
                crate::backup::ImportMode::Merge,
                crate::backup::ImportOptions::default(),
            )
            .unwrap();
            assert_eq!(
                get_profile(&target, "profile")
                    .unwrap()
                    .unwrap()
                    .respect_gitignore,
                if legacy { None } else { Some(false) }
            );
        }
    }
}
