//! History-specific commands: show a commit, reset to it, checkout a file
//! from it, cherry-pick, revert. Wraps `git-core::history_ops` and the
//! show/log helpers into Tauri-callable functions.

use crate::commands::{CommandError, CommandResult};
use gitpilot_git_core as gc;
use serde::Deserialize;

#[tauri::command]
pub async fn git_show(repo_path: String, oid: String) -> CommandResult<gc::CommitDetail> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    Ok(
        tokio::task::spawn_blocking(move || gc::show_commit(&handle, &oid))
            .await
            .map_err(|e| CommandError::Internal(e.to_string()))??,
    )
}

#[derive(Debug, Deserialize)]
pub struct CheckoutFileInput {
    pub repo_path: String,
    pub commit_oid: String,
    pub path: String,
}

#[tauri::command]
pub async fn git_checkout_file(input: CheckoutFileInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    Ok(tokio::task::spawn_blocking(move || {
        gc::checkout_file_from_commit(&handle, &input.commit_oid, &input.path)
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))??)
}

#[derive(Debug, Deserialize)]
pub struct CommitOpInput {
    pub repo_path: String,
    pub commit_oid: String,
}

#[tauri::command]
pub async fn git_cherry_pick(input: CommitOpInput) -> CommandResult<gc::CherryPickResult> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    Ok(
        tokio::task::spawn_blocking(move || gc::cherry_pick_commit(&handle, &input.commit_oid))
            .await
            .map_err(|e| CommandError::Internal(e.to_string()))??,
    )
}

#[tauri::command]
pub async fn git_revert(input: CommitOpInput) -> CommandResult<gc::RevertResult> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    Ok(
        tokio::task::spawn_blocking(move || gc::revert_commit(&handle, &input.commit_oid))
            .await
            .map_err(|e| CommandError::Internal(e.to_string()))??,
    )
}

#[derive(Debug, Deserialize)]
pub struct ResetToInput {
    pub repo_path: String,
    pub commit_oid: String,
    /// "soft" | "mixed" | "hard".
    pub kind: String,
}

#[tauri::command]
pub async fn git_reset_to(input: ResetToInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    Ok(tokio::task::spawn_blocking(move || {
        // Map the user-facing mode string to libgit2's ResetType enum.
        let mode = match input.kind.as_str() {
            "soft" => gc::ResetKind::Soft,
            "mixed" => gc::ResetKind::Mixed,
            "hard" => gc::ResetKind::Hard,
            other => {
                return Err(gitpilot_git_core::GitError::Invalid(format!(
                    "unknown reset kind '{other}'"
                )));
            }
        };
        gc::history_ops_reset_to(&handle, &input.commit_oid, mode)
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))??)
}
