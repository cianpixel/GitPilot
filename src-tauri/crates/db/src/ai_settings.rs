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
    /// How many recent commits to feed the model for style learning.
    /// Clamped to `1..=50` on write; defaults to 12 for rows written
    /// before this column existed.
    pub style_history_count: i64,
    /// Whether recent-commit *bodies* are sent alongside subjects. Bodies
    /// cost the most tokens but teach the repo's explanation style.
    pub style_include_bodies: i64,
    /// How many unchanged lines to keep around each change in the diff
    /// handed to the model. `0` = changed lines only. Clamped to
    /// `0..=DIFF_CONTEXT_LINES_MAX` on write.
    pub diff_context_lines: i64,
    /// Cap on how many lines of a newly added / untracked file are shown
    /// in the diff. `0` = no cap (dump the whole file). Clamped to
    /// `0..=DIFF_MAX_NEW_FILE_LINES_MAX` on write.
    pub diff_max_new_file_lines: i64,
    /// Language the generated commit message should be written in.
    /// `None` = auto (match the repository's recent commits, else English).
    pub commit_message_language: Option<String>,
    pub user_agent_enabled: i64,
    pub user_agent: Option<String>,
    /// Protocol type for OpenAI-compatible providers: "chat_completions" or "responses".
    pub api_type: Option<String>,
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
        // Column 6 is `updated_at`
        commit_message_language: row.get(7)?,
        updated_at: row.get(6)?,
        style_history_count: row.get(8)?,
        style_include_bodies: row.get(9)?,
        diff_context_lines: row.get(10)?,
        diff_max_new_file_lines: row.get(11)?,
        user_agent_enabled: row.get(12)?,
        user_agent: row.get(13)?,
        api_type: row.get(14)?,
    })
}

fn select_columns() -> &'static str {
    "SELECT provider, model, base_url, style_learning_enabled, max_diff_chars, api_key_ref, updated_at, commit_message_language, style_history_count, style_include_bodies, diff_context_lines, diff_max_new_file_lines, user_agent_enabled, user_agent, api_type FROM ai_settings_v2"
}

/// Default User-Agent header value sent to AI providers when enabled.
pub const DEFAULT_USER_AGENT: &str =
    "codex_cli_rs/0.100.0 (Windows 11.0.26100; x86_64) WindowsTerminal";

/// Default number of recent commits sent for style learning. Five is the
/// sweet spot: it gives the model enough consecutive samples to notice
/// the repository's conventions (subject style, scope conventions, body
/// tone) without burning tokens on the prompt. Bump it only if your repo
/// uses very long, varied commit shapes that the model keeps missing.
pub const DEFAULT_STYLE_HISTORY_COUNT: i64 = 5;

/// Hard bounds for [`DEFAULT_STYLE_HISTORY_COUNT`]'s column. The upper
/// bound matches the frontend log fetch and the prompt builder's own cap.
pub const STYLE_HISTORY_MIN: i64 = 1;
pub const STYLE_HISTORY_MAX: i64 = 50;

/// Default number of unchanged context lines kept around each change.
/// Matches Git's own default so existing behaviour is preserved until
/// the user tunes it.
pub const DEFAULT_DIFF_CONTEXT_LINES: i64 = 3;
pub const DIFF_CONTEXT_LINES_MIN: i64 = 0;
pub const DIFF_CONTEXT_LINES_MAX: i64 = 20;

/// Default cap on newly added / untracked file lines shown in the diff.
/// `0` means "no cap" — the whole file is dumped, which is what the
/// feature did before this setting existed.
pub const DEFAULT_DIFF_MAX_NEW_FILE_LINES: i64 = 0;
pub const DIFF_MAX_NEW_FILE_LINES_MIN: i64 = 0;
pub const DIFF_MAX_NEW_FILE_LINES_MAX: i64 = 5_000;

/// Clamp the context-line count into the supported range.
pub fn sanitise_diff_context_lines(value: i64) -> i64 {
    value.clamp(DIFF_CONTEXT_LINES_MIN, DIFF_CONTEXT_LINES_MAX)
}

/// Clamp the new-file line cap into the supported range.
pub fn sanitise_diff_max_new_file_lines(value: i64) -> i64 {
    value.clamp(DIFF_MAX_NEW_FILE_LINES_MIN, DIFF_MAX_NEW_FILE_LINES_MAX)
}

/// Clamp a user-supplied history count into the supported range, falling
/// back to the default when the value is missing or nonsensical.
pub fn sanitise_history_count(value: i64) -> i64 {
    if value < STYLE_HISTORY_MIN {
        DEFAULT_STYLE_HISTORY_COUNT
    } else {
        value.min(STYLE_HISTORY_MAX)
    }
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
pub fn get_for_provider(db: &Db, provider: &str) -> DbResult<Option<AiSettingsRow>> {
    db.with_conn(|c| get_for_provider_conn(c, provider))
}

fn get_for_provider_conn(c: &Connection, provider: &str) -> DbResult<Option<AiSettingsRow>> {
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
            "INSERT INTO ai_settings_v2 (provider, model, base_url, style_learning_enabled, max_diff_chars, api_key_ref, commit_message_language, style_history_count, style_include_bodies, diff_context_lines, diff_max_new_file_lines, user_agent_enabled, user_agent, api_type, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(provider) DO UPDATE SET
                model = excluded.model,
                base_url = excluded.base_url,
                style_learning_enabled = excluded.style_learning_enabled,
                max_diff_chars = excluded.max_diff_chars,
                api_key_ref = excluded.api_key_ref,
                commit_message_language = excluded.commit_message_language,
                style_history_count = excluded.style_history_count,
                style_include_bodies = excluded.style_include_bodies,
                diff_context_lines = excluded.diff_context_lines,
                diff_max_new_file_lines = excluded.diff_max_new_file_lines,
                user_agent_enabled = excluded.user_agent_enabled,
                user_agent = excluded.user_agent,
                api_type = excluded.api_type,
                updated_at = excluded.updated_at",
            params![
                row.provider,
                row.model,
                row.base_url,
                row.style_learning_enabled,
                row.max_diff_chars,
                row.api_key_ref,
                row.commit_message_language,
                sanitise_history_count(row.style_history_count),
                if row.style_include_bodies != 0 { 1 } else { 0 },
                sanitise_diff_context_lines(row.diff_context_lines),
                sanitise_diff_max_new_file_lines(row.diff_max_new_file_lines),
                if row.user_agent_enabled != 0 { 1 } else { 0 },
                row.user_agent,
                row.api_type,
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
        let mut stmt =
            c.prepare("SELECT provider, updated_at FROM ai_settings_active WHERE id = 1")?;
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
