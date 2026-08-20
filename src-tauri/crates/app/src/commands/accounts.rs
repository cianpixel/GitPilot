//! Account commands. Tokens are stored in the OS keyring; the DB only holds
//! a `keyring_key` reference.

use crate::commands::CommandResult;
use crate::state::AppState;
use gitpilot_accounts::{Account, KeyringStore, Provider};
use gitpilot_db as db;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct AddAccountInput {
    pub provider: Provider,
    pub username: String,
    pub email: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    /// PAT / OAuth access token. Stored in the OS keyring; never persisted
    /// to SQLite or returned over IPC after creation.
    pub token: String,
    pub is_default: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateAccountInput {
    pub username: Option<String>,
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub token: Option<String>,
    pub is_default: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct AccountView {
    pub id: Uuid,
    pub provider: Provider,
    pub username: String,
    pub email: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub created_at: chrono::DateTime<chrono::Utc>,
    /// Convenience flag: true if this is the most recently used account.
    pub is_current: bool,
    pub is_default: bool,
}

#[tauri::command]
pub async fn list_accounts(state: State<'_, AppState>) -> CommandResult<Vec<AccountView>> {
    let accounts = db::accounts::list(&state.db)?;
    Ok(accounts
        .into_iter()
        .map(|a| AccountView {
            is_current: false,
            id: a.id,
            provider: a.provider,
            username: a.username,
            email: a.email,
            display_name: a.display_name,
            avatar_url: a.avatar_url,
            created_at: a.created_at,
            is_default: a.is_default,
        })
        .collect())
}

#[tauri::command]
pub async fn add_account(
    state: State<'_, AppState>,
    input: AddAccountInput,
) -> CommandResult<AccountView> {
    let mut account = Account::new(
        input.provider,
        input.username.clone(),
        input.email.clone(),
        input.display_name.clone(),
        input.avatar_url.clone(),
    );
    if let Some(is_def) = input.is_default {
        account.is_default = is_def;
    }

    // 1. Store the token in the OS keyring.
    let store = KeyringStore::new();
    store
        .set(
            &account.keyring_key,
            secrecy::SecretString::new(input.token.into_boxed_str()),
        )
        .map_err(|e| crate::commands::CommandError::Auth(e.to_string()))?;

    // 2. Persist the metadata in SQLite.
    db::accounts::insert(&state.db, &account)?;

    // 3. Touch it so the startup query selects it as most-recently-used.
    db::accounts::touch(&state.db, account.id)?;

    Ok(AccountView {
        is_current: true,
        id: account.id,
        provider: account.provider,
        username: account.username,
        email: account.email,
        display_name: account.display_name,
        avatar_url: account.avatar_url,
        created_at: account.created_at,
        is_default: account.is_default,
    })
}

#[tauri::command]
pub async fn update_account(
    state: State<'_, AppState>,
    id: Uuid,
    input: UpdateAccountInput,
) -> CommandResult<AccountView> {
    // 1. Update SQLite metadata.
    db::accounts::update(
        &state.db,
        id,
        db::accounts::UpdateAccountInput {
            username: input.username,
            email: input.email,
            display_name: input.display_name,
            avatar_url: input.avatar_url.map(Some),
            is_default: input.is_default,
        },
    )?;

    // 2. If a new token was provided, update the keyring.
    if let Some(token) = input.token {
        if let Some(acc) = db::accounts::get(&state.db, id)? {
            let store = KeyringStore::new();
            store
                .set(
                    &acc.keyring_key,
                    secrecy::SecretString::new(token.into_boxed_str()),
                )
                .map_err(|e| crate::commands::CommandError::Auth(e.to_string()))?;
        }
    }

    // 3. Return the updated account.
    let acc = db::accounts::get(&state.db, id)?.ok_or(crate::commands::CommandError::NotFound)?;
    Ok(AccountView {
        is_current: true,
        id: acc.id,
        provider: acc.provider,
        username: acc.username,
        email: acc.email,
        display_name: acc.display_name,
        avatar_url: acc.avatar_url,
        created_at: acc.created_at,
        is_default: acc.is_default,
    })
}

#[tauri::command]
pub async fn set_default_account(
    state: State<'_, AppState>,
    id: Option<Uuid>,
) -> CommandResult<()> {
    db::accounts::set_default(&state.db, id)?;
    Ok(())
}

#[tauri::command]
pub async fn remove_account(state: State<'_, AppState>, id: Uuid) -> CommandResult<()> {
    // 1. Look up the keyring key so we can clean it up.
    if let Some(acc) = db::accounts::get(&state.db, id)? {
        let _ = KeyringStore::new().delete(&acc.keyring_key);
    }

    // 2. Drop the row.
    db::accounts::delete(&state.db, id)?;
    Ok(())
}

/// Return the most recently used account, or `None` if the user has no
/// accounts yet. Used by the UI to pre-select an author on the commit dialog.
#[tauri::command]
pub async fn current_account(state: State<'_, AppState>) -> CommandResult<Option<AccountView>> {
    let acct = db::accounts::most_recent(&state.db)?;
    Ok(acct.map(|a| AccountView {
        is_current: true,
        id: a.id,
        provider: a.provider,
        username: a.username,
        email: a.email,
        display_name: a.display_name,
        avatar_url: a.avatar_url,
        created_at: a.created_at,
        is_default: a.is_default,
    }))
}

/// Touch `last_used_at` for the given account. Called by the UI whenever
/// the user switches to an account so the selection persists across restarts.
#[tauri::command]
pub async fn touch_account(state: State<'_, AppState>, id: Uuid) -> CommandResult<()> {
    db::accounts::touch(&state.db, id)?;
    Ok(())
}
