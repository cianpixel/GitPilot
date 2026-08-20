//! Tauri commands for the curated `git_identities` table.
//!
//! The CommitDialog uses these for a "quick-pick author" chip row. The
//! per-repo `git config` is a separate write path (see `commands/repos.rs`);
//! these commands only manage the local SQLite catalog of identities.

use crate::commands::CommandResult;
use crate::state::AppState;
use gitpilot_db as db;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

#[derive(Debug, Serialize)]
pub struct GitIdentityView {
    pub id: Uuid,
    pub name: String,
    pub email: String,
    pub avatar_url: Option<String>,
    pub provider: Option<String>,
    pub linked_account_id: Option<Uuid>,
    pub last_used_at: Option<chrono::DateTime<chrono::Utc>>,
    pub created_at: chrono::DateTime<chrono::Utc>,
    pub is_default: bool,
}

impl From<db::git_identities::GitIdentity> for GitIdentityView {
    fn from(g: db::git_identities::GitIdentity) -> Self {
        Self {
            id: g.id,
            name: g.name,
            email: g.email,
            avatar_url: g.avatar_url,
            provider: g.provider,
            linked_account_id: g.linked_account_id,
            last_used_at: g.last_used_at,
            created_at: g.created_at,
            is_default: g.is_default,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct UpsertIdentityInput {
    /// `None` → insert with new UUID; `Some` → update that row.
    pub id: Option<Uuid>,
    pub name: String,
    pub email: String,
    pub avatar_url: Option<String>,
    /// "github" | "gitlab" | NULL
    pub provider: Option<String>,
    pub linked_account_id: Option<Uuid>,
    pub is_default: Option<bool>,
}

#[tauri::command]
pub async fn list_git_identities(
    state: State<'_, AppState>,
) -> CommandResult<Vec<GitIdentityView>> {
    let list = db::git_identities::list(&state.db)?;
    Ok(list.into_iter().map(Into::into).collect())
}

#[tauri::command]
pub async fn upsert_git_identity(
    state: State<'_, AppState>,
    input: UpsertIdentityInput,
) -> CommandResult<GitIdentityView> {
    let provider_norm = match input.provider.as_deref() {
        Some("github") | Some("gitlab") => input.provider.clone(),
        _ => None,
    };
    let row = db::git_identities::upsert(
        &state.db,
        db::git_identities::UpsertIdentity {
            id: input.id,
            name: &input.name,
            email: &input.email,
            avatar_url: input.avatar_url.as_deref(),
            provider: provider_norm.as_deref(),
            linked_account_id: input.linked_account_id,
            is_default: input.is_default,
        },
    )?;
    Ok(row.into())
}

#[tauri::command]
pub async fn set_default_git_identity(
    state: State<'_, AppState>,
    id: Option<Uuid>,
) -> CommandResult<()> {
    db::git_identities::set_default(&state.db, id)?;
    Ok(())
}

#[tauri::command]
pub async fn delete_git_identity(state: State<'_, AppState>, id: Uuid) -> CommandResult<()> {
    db::git_identities::delete(&state.db, id)?;
    Ok(())
}

#[tauri::command]
pub async fn touch_git_identity(state: State<'_, AppState>, id: Uuid) -> CommandResult<()> {
    db::git_identities::touch(&state.db, id)?;
    Ok(())
}
