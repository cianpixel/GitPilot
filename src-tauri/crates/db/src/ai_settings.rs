//! AI provider settings persistence.
//!
//! The current schema (`V003__ai_settings_per_provider.sql`) is per-provider:
//! one row in `ai_settings_v2` per provider id, plus a singleton row in
//! `ai_settings_active` that tracks which provider is the active generation
//! client. The previous single-row `ai_settings` table is left in place for
//! the migration copy, but is no longer read or written by this module.
//!
//! API keys are NOT stored here — only the *reference* (the keyring slot
//! string) is recorded. The actual secrets live in the OS keychain via
//! `gitpilot_accounts::KeyringStore`.

use crate::{Db, DbResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// One persisted AI configuration row. There is at most one row per
/// provider id; upsert on `(provider)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiSettingsRow {
    pub provider: String,
    pub model: String,
    pub base_url: Option<String>,
    pub api_key_ref: Option<String>,
    pub style_learning_enabled: i64,
    pub max_diff_chars: i64,
    pub updated_at: i64,
}

/// The currently-active provider. Loaded on startup so the runtime knows
/// which row to use to build the LLM client.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiActiveRow {
    pub provider: String,
    pub updated_at: i64,
}

fn row_from_stmt(row: &rusqlite::Row<'_>) -> rusqlite::Result<AiSettingsRow> {
    Ok(AiSettingsRow {
        provider: row.get(0)?,
        model: row.get(1)?,
        base_url: row.get(2)?,
        style_learning_enabled: row.get(3)?,
        max_diff_chars: row.get(4)?,
        api_key_ref: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

fn select_columns() -> &'static str {
    "SELECT provider, model, base_url, style_learning_enabled, max_diff_chars, api_key_ref, updated_at FROM ai_settings_v2"
}

/// List every persisted provider row. The result is ordered by `updated_at
/// DESC` so the most-recently-touched provider is first — useful for
/// hydrating UI state without sorting on the frontend.
pub fn list_all(db: &Db) -> DbResult<Vec<AiSettingsRow>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(&format!(
            "{select} ORDER BY updated_at DESC",
            select = select_columns()
        ))?;
        let rows = stmt
            .query_map([], row_from_stmt)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })
}

/// Read the row for a single provider id. Returns `None` if the user has
/// never saved a configuration for that provider.
pub fn get_for_provider(
    db: &Db,
    provider: &str,
) -> DbResult<Option<AiSettingsRow>> {
    db.with_conn(|c| get_for_provider_conn(c, provider))
}

fn get_for_provider_conn(
    c: &Connection,
    provider: &str,
) -> DbResult<Option<AiSettingsRow>> {
    let mut stmt = c.prepare(&format!(
        "{select} WHERE provider = ?1",
        select = select_columns()
    ))?;
    let row = stmt
        .query_row(params![provider], row_from_stmt)
        .optional()?;
    Ok(row)
}

/// Upsert a per-provider row. Used by `ai_settings_set`.
pub fn upsert(db: &Db, row: &AiSettingsRow) -> DbResult<()> {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO ai_settings_v2 (provider, model, base_url, style_learning_enabled, max_diff_chars, api_key_ref, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(provider) DO UPDATE SET
                model = excluded.model,
                base_url = excluded.base_url,
                style_learning_enabled = excluded.style_learning_enabled,
                max_diff_chars = excluded.max_diff_chars,
                api_key_ref = excluded.api_key_ref,
                updated_at = excluded.updated_at",
            params![
                row.provider,
                row.model,
                row.base_url,
                row.style_learning_enabled,
                row.max_diff_chars,
                row.api_key_ref,
                row.updated_at,
            ],
        )?;
        Ok(())
    })
}

/// Delete the row for a single provider. Idempotent: deleting a provider
/// the user never configured returns `Ok(())` without raising.
pub fn delete_for_provider(db: &Db, provider: &str) -> DbResult<()> {
    db.with_conn(|c| {
        c.execute(
            "DELETE FROM ai_settings_v2 WHERE provider = ?1",
            params![provider],
        )?;
        Ok(())
    })
}

/// Read the active-provider singleton row. Returns `None` if the user has
/// never saved any AI configuration (in which case the runtime falls
/// back to a default provider).
pub fn get_active(db: &Db) -> DbResult<Option<AiActiveRow>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT provider, updated_at FROM ai_settings_active WHERE id = 1",
        )?;
        let row = stmt
            .query_row([], |row| {
                Ok(AiActiveRow {
                    provider: row.get(0)?,
                    updated_at: row.get(1)?,
                })
            })
            .optional()?;
        Ok(row)
    })
}

/// Set the active-provider singleton row. Idempotent upsert.
pub fn set_active(db: &Db, provider: &str) -> DbResult<()> {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO ai_settings_active (id, provider, updated_at) VALUES (1, ?1, ?2)
             ON CONFLICT(id) DO UPDATE SET
                provider = excluded.provider,
                updated_at = excluded.updated_at",
            params![provider, chrono::Utc::now().timestamp()],
        )?;
        Ok(())
    })
}