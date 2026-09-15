//! SFTP Tauri Commands

use crate::commands::{CommandError, CommandResult};
use crate::state::AppState;
use gitpilot_db::SftpProfileRecord;
use gitpilot_sftp as sftp;
use std::path::Path;
use tauri::State;

#[tauri::command]
pub async fn sftp_list_profiles(
    state: State<'_, AppState>,
    repo_id: Option<String>,
) -> CommandResult<Vec<SftpProfileRecord>> {
    let profiles = gitpilot_db::sftp::list(&state.db, repo_id.as_deref())?;
    Ok(profiles)
}

#[tauri::command]
pub async fn sftp_get_profile(
    state: State<'_, AppState>,
    id: String,
) -> CommandResult<Option<SftpProfileRecord>> {
    let profile = gitpilot_db::sftp::get(&state.db, &id)?;
    Ok(profile)
}

#[tauri::command]
pub async fn sftp_upsert_profile(
    state: State<'_, AppState>,
    profile: SftpProfileRecord,
) -> CommandResult<()> {
    gitpilot_db::sftp::upsert(&state.db, &profile)?;
    Ok(())
}

#[tauri::command]
pub async fn sftp_delete_profile(
    state: State<'_, AppState>,
    id: String,
) -> CommandResult<bool> {
    let deleted = gitpilot_db::sftp::delete(&state.db, &id)?;
    Ok(deleted)
}

#[tauri::command]
pub async fn sftp_test_connection(
    profile: SftpProfileRecord,
) -> CommandResult<String> {
    tokio::task::spawn_blocking(move || {
        sftp::test_connection(&profile)
            .map_err(|e| CommandError::Auth(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

fn resolve_profile(state: &AppState, profile_id: &str) -> Result<SftpProfileRecord, CommandError> {
    gitpilot_db::sftp::get(&state.db, profile_id)?
        .ok_or_else(|| CommandError::NotFound)
}

#[tauri::command]
pub async fn sftp_list_remote(
    state: State<'_, AppState>,
    profile_id: String,
    remote_dir: Option<String>,
) -> CommandResult<Vec<sftp::RemoteItem>> {
    let profile = resolve_profile(&state, &profile_id)?;
    let dir = remote_dir.unwrap_or_default();

    tokio::task::spawn_blocking(move || {
        sftp::list_remote_dir(&profile, &dir)
            .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_compare_workspace(
    state: State<'_, AppState>,
    profile_id: String,
    local_base: String,
    remote_base: Option<String>,
) -> CommandResult<Vec<sftp::FileCompareResult>> {
    let profile = resolve_profile(&state, &profile_id)?;
    let local_path = Path::new(&local_base).to_path_buf();
    let rem_base = remote_base.unwrap_or_default();

    tokio::task::spawn_blocking(move || {
        sftp::compare_workspace(&profile, &local_path, &rem_base)
            .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_upload_file(
    state: State<'_, AppState>,
    profile_id: String,
    local_path: String,
    remote_path: String,
) -> CommandResult<u64> {
    let profile = resolve_profile(&state, &profile_id)?;
    let local = Path::new(&local_path).to_path_buf();

    tokio::task::spawn_blocking(move || {
        sftp::upload_file(&profile, &local, &remote_path)
            .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_upload_batch(
    state: State<'_, AppState>,
    profile_id: String,
    local_base: String,
    remote_base: String,
    relative_paths: Vec<String>,
) -> CommandResult<usize> {
    let profile = resolve_profile(&state, &profile_id)?;
    let local_root = Path::new(&local_base).to_path_buf();

    tokio::task::spawn_blocking(move || {
        let mut count = 0;
        let rem_prefix = if remote_base.is_empty() {
            &profile.remote_path
        } else {
            &remote_base
        };
        let rem_prefix = rem_prefix.trim_end_matches('/');

        for rel in relative_paths {
            let local_file = local_root.join(&rel);
            let rem_file = format!("{}/{}", rem_prefix, rel.trim_start_matches('/'));

            if local_file.is_file() {
                if sftp::upload_file(&profile, &local_file, &rem_file).is_ok() {
                    count += 1;
                }
            }
        }
        Ok(count)
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_download_file(
    state: State<'_, AppState>,
    profile_id: String,
    remote_path: String,
    local_path: String,
) -> CommandResult<u64> {
    let profile = resolve_profile(&state, &profile_id)?;
    let local = Path::new(&local_path).to_path_buf();

    tokio::task::spawn_blocking(move || {
        sftp::download_file(&profile, &remote_path, &local)
            .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_download_batch(
    state: State<'_, AppState>,
    profile_id: String,
    local_base: String,
    remote_base: String,
    relative_paths: Vec<String>,
) -> CommandResult<usize> {
    let profile = resolve_profile(&state, &profile_id)?;
    let local_root = Path::new(&local_base).to_path_buf();

    tokio::task::spawn_blocking(move || {
        let mut count = 0;
        let rem_prefix = if remote_base.is_empty() {
            &profile.remote_path
        } else {
            &remote_base
        };
        let rem_prefix = rem_prefix.trim_end_matches('/');

        for rel in relative_paths {
            let local_file = local_root.join(&rel);
            let rem_file = format!("{}/{}", rem_prefix, rel.trim_start_matches('/'));

            if sftp::download_file(&profile, &rem_file, &local_file).is_ok() {
                count += 1;
            }
        }
        Ok(count)
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_read_remote_file(
    state: State<'_, AppState>,
    profile_id: String,
    remote_path: String,
) -> CommandResult<sftp::RemoteFileContent> {
    let profile = resolve_profile(&state, &profile_id)?;

    tokio::task::spawn_blocking(move || {
        sftp::read_remote_file(&profile, &remote_path, None)
            .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_delete_remote(
    state: State<'_, AppState>,
    profile_id: String,
    remote_path: String,
    is_dir: bool,
) -> CommandResult<()> {
    let profile = resolve_profile(&state, &profile_id)?;

    tokio::task::spawn_blocking(move || {
        sftp::delete_remote_item(&profile, &remote_path, is_dir)
            .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_create_remote_dir(
    state: State<'_, AppState>,
    profile_id: String,
    remote_path: String,
) -> CommandResult<()> {
    let profile = resolve_profile(&state, &profile_id)?;

    tokio::task::spawn_blocking(move || {
        sftp::create_remote_dir(&profile, &remote_path)
            .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}
