//! Curated git identities. Distinct from `accounts` (which stores remote
//! provider credentials); entries here are the local author identity used
//! for `git commit`. Optional FK to `accounts.id` lets the user switch
//! both author and remote credential in one click.

use crate::{Db, DbResult};
use chrono::{DateTime, Utc};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitIdentity {
    pub id: Uuid,
    pub name: String,
    pub email: String,
    pub avatar_url: Option<String>,
    /// "github" | "gitlab" | NULL
    pub provider: Option<String>,
    pub linked_account_id: Option<Uuid>,
    pub last_used_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub is_default: bool,
}

/// Input for upsert. If `id` is `Some`, update that row; otherwise insert a
/// new one. Conflicts on `(name, email)` resolve by returning the existing
/// row rather than failing — `upsert` is idempotent.
#[derive(Debug, Clone)]
pub struct UpsertIdentity<'a> {
    pub id: Option<Uuid>,
    pub name: &'a str,
    pub email: &'a str,
    pub avatar_url: Option<&'a str>,
    pub provider: Option<&'a str>,
    pub linked_account_id: Option<Uuid>,
    pub is_default: Option<bool>,
}

pub fn list(db: &Db) -> DbResult<Vec<GitIdentity>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, email, avatar_url, provider, linked_account_id, last_used_at, created_at, is_default
             FROM git_identities
             ORDER BY is_default DESC, (last_used_at IS NULL), last_used_at DESC, created_at DESC",
        )?;
        let rows = stmt.query_map([], row_to_identity)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn get(db: &Db, id: Uuid) -> DbResult<Option<GitIdentity>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, email, avatar_url, provider, linked_account_id, last_used_at, created_at, is_default
             FROM git_identities WHERE id = ?1",
        )?;
        let row = stmt
            .query_row(params![id.to_string()], row_to_identity)
            .optional()?;
        Ok(row)
    })
}

pub fn set_default(db: &Db, id: Option<Uuid>) -> DbResult<()> {
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        tx.execute("UPDATE git_identities SET is_default = 0", [])?;
        if let Some(target_id) = id {
            tx.execute(
                "UPDATE git_identities SET is_default = 1 WHERE id = ?1",
                params![target_id.to_string()],
            )?;
        }
        tx.commit()?;
        Ok(())
    })
}

/// Insert or update. Behavior:
/// - If `id` is provided and exists → update.
/// - If `id` is `None` but `(name, email)` already exists → return existing
///   (treat as upsert by key).
/// - Otherwise insert with a fresh UUID.
///
/// Returns the resulting row so the caller can echo it back to the UI.
pub fn upsert(db: &Db, input: UpsertIdentity<'_>) -> DbResult<GitIdentity> {
    let name = input.name.trim();
    let email = input.email.trim();
    if name.is_empty() {
        return Err(crate::DbError::Migration(
            "git_identities.name cannot be empty".into(),
        ));
    }
    if email.is_empty() {
        return Err(crate::DbError::Migration(
            "git_identities.email cannot be empty".into(),
        ));
    }

    db.with_conn(|c| {
        if input.is_default == Some(true) {
            c.execute("UPDATE git_identities SET is_default = 0", [])?;
        }

        let is_def_val = if input.is_default == Some(true) { 1 } else { 0 };

        // If id is provided, try update first.
        if let Some(id) = input.id {
            let n = c.execute(
                "UPDATE git_identities
                 SET name = ?2, email = ?3, avatar_url = ?4,
                     provider = ?5, linked_account_id = ?6,
                     is_default = CASE WHEN ?7 IS NOT NULL THEN ?7 ELSE is_default END
                 WHERE id = ?1",
                params![
                    id.to_string(),
                    name,
                    email,
                    input.avatar_url,
                    input.provider,
                    input.linked_account_id.map(|u| u.to_string()),
                    input.is_default.map(|b| if b { 1 } else { 0 }),
                ],
            )?;
            if n > 0 {
                return get_by_id_conn(c, id).map(|o| {
                    o.expect("just updated, must exist")
                });
            }
        }

        // Try insert; if (name, email) conflicts, fall back to updating the
        // existing row instead of failing.
        let new_id = Uuid::new_v4();
        let now = Utc::now().timestamp();
        let res = c.execute(
            "INSERT INTO git_identities
                (id, name, email, avatar_url, provider, linked_account_id, created_at, is_default)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                new_id.to_string(),
                name,
                email,
                input.avatar_url,
                input.provider,
                input.linked_account_id.map(|u| u.to_string()),
                now,
                is_def_val,
            ],
        );

        match res {
            Ok(_) => Ok(()),
            Err(rusqlite::Error::SqliteFailure(err, _))
                if err.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                // Existing row with same (name, email). Update its metadata
                // and return its id.
                c.execute(
                    "UPDATE git_identities
                     SET avatar_url = ?2,
                         provider = ?3,
                         linked_account_id = ?4,
                         is_default = CASE WHEN ?5 IS NOT NULL THEN ?5 ELSE is_default END
                     WHERE name = ?1 AND email = ?6",
                    params![
                        name,
                        input.avatar_url,
                        input.provider,
                        input.linked_account_id.map(|u| u.to_string()),
                        input.is_default.map(|b| if b { 1 } else { 0 }),
                        email,
                    ],
                )?;
                Ok(())
            }
            Err(e) => Err(e),
        }?;

        // Fetch and return the resulting row (either new_id or the existing one).
        let mut stmt = c.prepare(
            "SELECT id, name, email, avatar_url, provider, linked_account_id, last_used_at, created_at, is_default
             FROM git_identities WHERE name = ?1 AND email = ?2",
        )?;
        let row = stmt
            .query_row(params![name, email], row_to_identity)
            .map_err(|e| {
                crate::DbError::Migration(format!(
                    "git_identities: post-upsert fetch failed: {e}"
                ))
            })?;
        Ok(row)
    })
}

pub fn delete(db: &Db, id: Uuid) -> DbResult<()> {
    db.with_conn(|c| {
        let n = c.execute(
            "DELETE FROM git_identities WHERE id = ?1",
            params![id.to_string()],
        )?;
        if n == 0 {
            return Err(crate::DbError::NotFound);
        }
        Ok(())
    })
}

/// Update `last_used_at = now()`. No-op if the row doesn't exist (so the
/// caller doesn't have to pre-check).
pub fn touch(db: &Db, id: Uuid) -> DbResult<()> {
    let now = Utc::now().timestamp();
    db.with_conn(|c| {
        c.execute(
            "UPDATE git_identities SET last_used_at = ?2 WHERE id = ?1",
            params![id.to_string(), now],
        )?;
        Ok(())
    })
}

fn row_to_identity(row: &rusqlite::Row<'_>) -> rusqlite::Result<GitIdentity> {
    let id_str: String = row.get(0)?;
    let id = Uuid::parse_str(&id_str).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    let linked_str: Option<String> = row.get(5)?;
    let linked_account_id = match linked_str {
        Some(s) if !s.is_empty() => Some(Uuid::parse_str(&s).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(5, rusqlite::types::Type::Text, Box::new(e))
        })?),
        _ => None,
    };
    let last_used_ts: Option<i64> = row.get(6)?;
    let created_at_ts: i64 = row.get(7)?;
    let is_default_raw: i64 = row.get(8).unwrap_or(0);
    Ok(GitIdentity {
        id,
        name: row.get(1)?,
        email: row.get(2)?,
        avatar_url: row.get(3)?,
        provider: row.get(4)?,
        linked_account_id,
        last_used_at: last_used_ts.and_then(|ts| DateTime::<Utc>::from_timestamp(ts, 0)),
        created_at: DateTime::<Utc>::from_timestamp(created_at_ts, 0).unwrap_or_else(Utc::now),
        is_default: is_default_raw != 0,
    })
}

fn get_by_id_conn(c: &rusqlite::Connection, id: Uuid) -> DbResult<Option<GitIdentity>> {
    let mut stmt = c.prepare(
        "SELECT id, name, email, avatar_url, provider, linked_account_id, last_used_at, created_at, is_default
         FROM git_identities WHERE id = ?1",
    )?;
    let row = stmt
        .query_row(params![id.to_string()], row_to_identity)
        .optional()?;
    Ok(row)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Db;

    fn fresh_db() -> Db {
        Db::open_in_memory().expect("open in-memory db")
    }

    fn sample(name: &str, email: &str) -> UpsertIdentity<'static> {
        UpsertIdentity {
            id: None,
            name: Box::leak(name.to_string().into_boxed_str()),
            email: Box::leak(email.to_string().into_boxed_str()),
            avatar_url: None,
            provider: None,
            linked_account_id: None,
            is_default: None,
        }
    }

    #[test]
    fn insert_then_list_roundtrip() {
        let db = fresh_db();
        let r = upsert(&db, sample("Ada", "ada@example.com")).unwrap();
        assert_eq!(r.name, "Ada");
        assert_eq!(r.email, "ada@example.com");
        assert!(r.last_used_at.is_none());

        let all = list(&db).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].id, r.id);
    }

    #[test]
    fn upsert_same_name_email_returns_existing() {
        let db = fresh_db();
        let a = upsert(&db, sample("Ada", "ada@example.com")).unwrap();
        let b = upsert(&db, sample("Ada", "ada@example.com")).unwrap();
        assert_eq!(a.id, b.id);
        assert_eq!(list(&db).unwrap().len(), 1);
    }

    #[test]
    fn empty_name_rejected() {
        let db = fresh_db();
        let err = upsert(&db, sample("", "x@y")).unwrap_err();
        assert!(matches!(err, crate::DbError::Migration(_)));
    }

    #[test]
    fn empty_email_rejected() {
        let db = fresh_db();
        let err = upsert(&db, sample("Ada", "")).unwrap_err();
        assert!(matches!(err, crate::DbError::Migration(_)));
    }

    #[test]
    fn delete_removes_row() {
        let db = fresh_db();
        let r = upsert(&db, sample("Ada", "ada@example.com")).unwrap();
        delete(&db, r.id).unwrap();
        assert!(get(&db, r.id).unwrap().is_none());
        // Second delete should be NotFound.
        assert!(matches!(delete(&db, r.id), Err(crate::DbError::NotFound)));
    }

    #[test]
    fn touch_updates_last_used() {
        let db = fresh_db();
        let r = upsert(&db, sample("Ada", "ada@example.com")).unwrap();
        assert!(r.last_used_at.is_none());
        touch(&db, r.id).unwrap();
        let after = get(&db, r.id).unwrap().unwrap();
        assert!(after.last_used_at.is_some());
    }

    #[test]
    fn update_existing_via_id() {
        let db = fresh_db();
        let r = upsert(&db, sample("Ada", "ada@example.com")).unwrap();
        let updated = upsert(
            &db,
            UpsertIdentity {
                id: Some(r.id),
                name: "Ada Lovelace",
                email: "ada@lovelace.org",
                avatar_url: None,
                provider: Some("github"),
                linked_account_id: None,
                is_default: None,
            },
        )
        .unwrap();
        assert_eq!(updated.id, r.id);
        assert_eq!(updated.name, "Ada Lovelace");
        assert_eq!(updated.email, "ada@lovelace.org");
    }

    #[test]
    fn set_default_identity() {
        let db = fresh_db();
        let a = upsert(&db, sample("Ada", "ada@example.com")).unwrap();
        let b = upsert(&db, sample("Charles", "charles@example.com")).unwrap();

        set_default(&db, Some(a.id)).unwrap();
        let id_a = get(&db, a.id).unwrap().unwrap();
        let id_b = get(&db, b.id).unwrap().unwrap();
        assert!(id_a.is_default);
        assert!(!id_b.is_default);

        set_default(&db, Some(b.id)).unwrap();
        let id_a2 = get(&db, a.id).unwrap().unwrap();
        let id_b2 = get(&db, b.id).unwrap().unwrap();
        assert!(!id_a2.is_default);
        assert!(id_b2.is_default);
    }
}
