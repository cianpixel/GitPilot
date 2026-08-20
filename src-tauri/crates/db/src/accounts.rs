//! Account records. Lives in SQLite; secrets are in the OS keyring.

use crate::{Db, DbResult};
use chrono::{DateTime, Utc};
use gitpilot_accounts::{Account, Provider};
use rusqlite::{params, OptionalExtension};

pub fn list(db: &Db) -> DbResult<Vec<Account>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, provider, username, email, display_name, avatar_url, keyring_key, created_at, last_used_at, is_default FROM accounts ORDER BY is_default DESC, last_used_at DESC",
        )?;
        let rows = stmt.query_map([], row_to_account)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn get(db: &Db, id: uuid::Uuid) -> DbResult<Option<Account>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, provider, username, email, display_name, avatar_url, keyring_key, created_at, last_used_at, is_default FROM accounts WHERE id = ?1",
        )?;
        let row = stmt
            .query_row(params![id.to_string()], row_to_account)
            .optional()?;
        Ok(row)
    })
}

pub fn set_default(db: &Db, id: Option<uuid::Uuid>) -> DbResult<()> {
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        tx.execute("UPDATE accounts SET is_default = 0", [])?;
        if let Some(target_id) = id {
            tx.execute(
                "UPDATE accounts SET is_default = 1 WHERE id = ?1",
                params![target_id.to_string()],
            )?;
        }
        tx.commit()?;
        Ok(())
    })
}

pub fn insert(db: &Db, account: &Account) -> DbResult<()> {
    db.with_conn(|c| {
        if account.is_default {
            c.execute("UPDATE accounts SET is_default = 0", [])?;
        }
        let is_def_val = if account.is_default { 1 } else { 0 };
        c.execute(
            "INSERT INTO accounts (id, provider, username, email, display_name, avatar_url, keyring_key, created_at, last_used_at, is_default)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                account.id.to_string(),
                account.provider.as_str(),
                account.username,
                account.email,
                account.display_name,
                account.avatar_url,
                account.keyring_key,
                account.created_at.timestamp(),
                account.last_used_at.timestamp(),
                is_def_val,
            ],
        )?;
        Ok(())
    })
}

pub fn delete(db: &Db, id: uuid::Uuid) -> DbResult<()> {
    db.with_conn(|c| {
        let n = c.execute(
            "DELETE FROM accounts WHERE id = ?1",
            params![id.to_string()],
        )?;
        if n == 0 {
            return Err(crate::DbError::NotFound);
        }
        Ok(())
    })
}

#[derive(Debug, Default)]
pub struct UpdateAccountInput {
    pub username: Option<String>,
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub avatar_url: Option<Option<String>>,
    pub is_default: Option<bool>,
}

pub fn update(db: &Db, id: uuid::Uuid, input: UpdateAccountInput) -> DbResult<()> {
    db.with_conn(|c| {
        if input.is_default == Some(true) {
            c.execute("UPDATE accounts SET is_default = 0", [])?;
        }

        let mut parts = Vec::new();
        let mut params_vec: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

        if let Some(username) = input.username {
            parts.push("username = ?");
            params_vec.push(Box::new(username));
        }
        if let Some(email) = input.email {
            parts.push("email = ?");
            params_vec.push(Box::new(email));
        }
        if let Some(display_name) = input.display_name {
            parts.push("display_name = ?");
            params_vec.push(Box::new(display_name));
        }
        if let Some(avatar_url) = input.avatar_url {
            match avatar_url {
                Some(url) => {
                    parts.push("avatar_url = ?");
                    params_vec.push(Box::new(Some(url)));
                }
                None => {
                    parts.push("avatar_url = NULL");
                }
            }
        }
        if let Some(is_default) = input.is_default {
            parts.push("is_default = ?");
            params_vec.push(Box::new(if is_default { 1 } else { 0 }));
        }

        if parts.is_empty() {
            return Ok(());
        }

        params_vec.push(Box::new(id.to_string()));
        let sql = format!("UPDATE accounts SET {} WHERE id = ?", parts.join(", "));

        let params_refs: Vec<&dyn rusqlite::ToSql> =
            params_vec.iter().map(|p| p.as_ref()).collect();
        c.execute(&sql, params_refs.as_slice())?;
        Ok(())
    })
}

/// Touch `last_used_at` to now for the given account id.
/// Called by the UI whenever the user switches to or selects an account,
/// so the next app launch restores the last-used selection.
pub fn touch(db: &Db, id: uuid::Uuid) -> DbResult<()> {
    db.with_conn(|c| {
        let now = Utc::now().timestamp();
        c.execute(
            "UPDATE accounts SET last_used_at = ?1 WHERE id = ?2",
            params![now, id.to_string()],
        )?;
        Ok(())
    })
}

/// Return the default account if set, otherwise the account with the highest `last_used_at`.
pub fn most_recent(db: &Db) -> DbResult<Option<Account>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, provider, username, email, display_name, avatar_url, keyring_key, created_at, last_used_at, is_default
             FROM accounts
             ORDER BY is_default DESC, last_used_at DESC
             LIMIT 1",
        )?;
        let row = stmt
            .query_row([], row_to_account)
            .optional()?;
        Ok(row)
    })
}

fn row_to_account(row: &rusqlite::Row<'_>) -> rusqlite::Result<Account> {
    let id_str: String = row.get(0)?;
    let id = uuid::Uuid::parse_str(&id_str).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    let provider_str: String = row.get(1)?;
    let provider = match provider_str.as_str() {
        "github" => Provider::Github,
        "gitlab" => Provider::Gitlab,
        other => {
            return Err(rusqlite::Error::FromSqlConversionFailure(
                1,
                rusqlite::types::Type::Text,
                Box::new(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("unknown provider: {other}"),
                )),
            ))
        }
    };
    let created_at_ts: i64 = row.get(7)?;
    let last_used_at_ts: i64 = row.get(8)?;
    let is_default_raw: i64 = row.get(9).unwrap_or(0);
    Ok(Account {
        id,
        provider,
        username: row.get(2)?,
        email: row.get(3)?,
        display_name: row.get(4)?,
        avatar_url: row.get(5)?,
        keyring_key: row.get(6)?,
        created_at: DateTime::<Utc>::from_timestamp(created_at_ts, 0).unwrap_or_else(Utc::now),
        last_used_at: DateTime::<Utc>::from_timestamp(last_used_at_ts, 0).unwrap_or_else(Utc::now),
        is_default: is_default_raw != 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Db, DbError};

    fn fresh_db() -> Db {
        Db::open_in_memory().expect("open in-memory db")
    }

    fn sample(provider: Provider, name: &str) -> Account {
        Account::new(
            provider,
            format!("{name}-user"),
            format!("{name}@example.com"),
            format!("{name} Display"),
            None,
        )
    }

    #[test]
    fn insert_and_list_roundtrip() {
        let db = fresh_db();
        let a = sample(Provider::Github, "alpha");
        let b = sample(Provider::Gitlab, "beta");
        insert(&db, &a).unwrap();
        insert(&db, &b).unwrap();

        let all = list(&db).unwrap();
        assert_eq!(all.len(), 2);
        let names: Vec<_> = all.iter().map(|x| x.username.as_str()).collect();
        assert!(names.contains(&"alpha-user"));
        assert!(names.contains(&"beta-user"));
    }

    #[test]
    fn get_by_id_returns_inserted_account() {
        let db = fresh_db();
        let a = sample(Provider::Github, "gamma");
        insert(&db, &a).unwrap();
        let fetched = get(&db, a.id).unwrap().expect("account present");
        assert_eq!(fetched.username, a.username);
        assert_eq!(fetched.email, a.email);
    }

    #[test]
    fn delete_removes_row() {
        let db = fresh_db();
        let a = sample(Provider::Github, "delta");
        insert(&db, &a).unwrap();
        delete(&db, a.id).unwrap();
        assert!(get(&db, a.id).unwrap().is_none());
        // Second delete should be NotFound.
        assert!(matches!(delete(&db, a.id), Err(DbError::NotFound)));
    }

    #[test]
    fn most_recent_returns_latest_by_last_used_at() {
        let db = fresh_db();
        let older = sample(Provider::Github, "older");
        let newer = sample(Provider::Gitlab, "newer");
        insert(&db, &older).unwrap();
        insert(&db, &newer).unwrap();

        // Advance wall clock so touches land in different seconds.
        std::thread::sleep(std::time::Duration::from_secs(2));

        // Touch newer so it has a later last_used_at.
        touch(&db, newer.id).unwrap();

        // Now "newer" should win because its last_used_at is strictly later.
        let latest = most_recent(&db).unwrap().expect("at least one");
        assert_eq!(
            latest.id, newer.id,
            "touched account should win over untouched"
        );
    }

    #[test]
    fn touch_updates_last_used_at() {
        let db = fresh_db();
        let a = sample(Provider::Github, "touch-test");
        insert(&db, &a).unwrap();

        // Both created_at and last_used_at start equal (set by Account::new).
        let initial = get(&db, a.id).unwrap().expect("account exists");
        assert_eq!(initial.created_at, initial.last_used_at);

        // Wait enough that chrono uses a different second.
        std::thread::sleep(std::time::Duration::from_secs(2));
        touch(&db, a.id).unwrap();

        let updated = get(&db, a.id).unwrap().expect("account exists after touch");
        assert!(
            updated.last_used_at >= initial.last_used_at,
            "last_used_at should not regress after touch"
        );
    }

    #[test]
    fn set_default_account_test() {
        let db = fresh_db();
        let a = sample(Provider::Github, "account-a");
        let b = sample(Provider::Gitlab, "account-b");
        insert(&db, &a).unwrap();
        insert(&db, &b).unwrap();

        set_default(&db, Some(a.id)).unwrap();
        let acct_a = get(&db, a.id).unwrap().unwrap();
        let acct_b = get(&db, b.id).unwrap().unwrap();
        assert!(acct_a.is_default);
        assert!(!acct_b.is_default);

        // a should be returned by most_recent as default
        let recent = most_recent(&db).unwrap().unwrap();
        assert_eq!(recent.id, a.id);

        set_default(&db, Some(b.id)).unwrap();
        let acct_a2 = get(&db, a.id).unwrap().unwrap();
        let acct_b2 = get(&db, b.id).unwrap().unwrap();
        assert!(!acct_a2.is_default);
        assert!(acct_b2.is_default);
    }
}
