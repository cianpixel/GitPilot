//! History-specific commands: show a commit, reset to it, checkout a file
//! from it, cherry-pick, revert. Wraps `git-core::history_ops` and the
//! show/log helpers into Tauri-callable functions.

use crate::commands::{blocking, CommandResult};
use gitpilot_git_core as gc;
use serde::Deserialize;

#[tauri::command]
pub async fn git_show(repo_path: String, oid: String) -> CommandResult<gc::CommitDetail> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::show_commit(&handle, &oid)).await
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
    blocking(move || gc::checkout_file_from_commit(&handle, &input.commit_oid, &input.path)).await
}

#[derive(Debug, Deserialize)]
pub struct CommitOpInput {
    pub repo_path: String,
    pub commit_oid: String,
}

#[tauri::command]
pub async fn git_cherry_pick(input: CommitOpInput) -> CommandResult<gc::CherryPickResult> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::cherry_pick_commit(&handle, &input.commit_oid)).await
}

#[tauri::command]
pub async fn git_revert(input: CommitOpInput) -> CommandResult<gc::RevertResult> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::revert_commit(&handle, &input.commit_oid)).await
}

#[derive(Debug, Deserialize)]
pub struct ResetToInput {
    pub repo_path: String,
    pub commit_oid: String,
    pub kind: gc::ResetKind,
}

#[tauri::command]
pub async fn git_reset_to(input: ResetToInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::history_ops_reset_to(&handle, &input.commit_oid, input.kind)).await
}

#[tauri::command]
pub async fn git_compare_to_head(repo_path: String, oid: String) -> CommandResult<String> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::history_ops::compare_to_head(&handle, &oid)).await
}

#[tauri::command]
pub async fn git_checkout_commit(input: CommitOpInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::history_ops::checkout_commit(&handle, &input.commit_oid)).await
}
