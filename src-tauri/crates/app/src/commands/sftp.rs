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
pub async fn sftp_delete_profile(state: State<'_, AppState>, id: String) -> CommandResult<bool> {
    let deleted = gitpilot_db::sftp::delete(&state.db, &id)?;
    Ok(deleted)
}

#[tauri::command]
pub async fn sftp_test_connection(profile: SftpProfileRecord) -> CommandResult<String> {
    tokio::task::spawn_blocking(move || {
        sftp::test_connection(&profile).map_err(|e| CommandError::Auth(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

fn resolve_profile(state: &AppState, profile_id: &str) -> Result<SftpProfileRecord, CommandError> {
    gitpilot_db::sftp::get(&state.db, profile_id)?.ok_or(CommandError::NotFound)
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
        sftp::list_remote_dir(&profile, &dir).map_err(|e| CommandError::Io(e.to_string()))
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
pub async fn sftp_compare_single_file(
    state: State<'_, AppState>,
    profile_id: String,
    local_base: String,
    relative_path: String,
) -> CommandResult<Option<sftp::FileCompareResult>> {
    let profile = resolve_profile(&state, &profile_id)?;
    let local_path = Path::new(&local_base).to_path_buf();

    tokio::task::spawn_blocking(move || {
        sftp::compare_single_file(&profile, &local_path, &relative_path)
            .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_cancel_transfer(state: State<'_, AppState>) -> CommandResult<()> {
    state
        .sftp_cancelled
        .store(true, std::sync::atomic::Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub async fn sftp_upload_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    profile_id: String,
    local_path: String,
    remote_path: String,
) -> CommandResult<u64> {
    use tauri::Emitter;
    let profile = resolve_profile(&state, &profile_id)?;
    let local = Path::new(&local_path).to_path_buf();
    let file_name = Path::new(&local_path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| local_path.clone());

    let cancelled = state.sftp_cancelled.clone();
    cancelled.store(false, std::sync::atomic::Ordering::Relaxed);

    if local.is_dir() {
        let parent = local.parent().unwrap_or(&local).to_path_buf();
        let rel_name = local
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let rem_parent = Path::new(&remote_path)
            .parent()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();

        let cancelled_clone = cancelled.clone();
        tokio::task::spawn_blocking(move || {
            let app_clone = app.clone();
            sftp::upload_batch_cancel(
                &profile,
                &parent,
                &rem_parent,
                &[rel_name],
                |file, cur, tot, file_percent, overall_percent, ok| {
                    let _ = app_clone.emit(
                        "sftp-progress",
                        SftpProgressPayload {
                            file: file.to_string(),
                            current: cur,
                            total: tot,
                            success: ok,
                            direction: "upload".into(),
                            percent: Some(overall_percent),
                            file_percent: Some(file_percent),
                        },
                    );
                },
                move || cancelled_clone.load(std::sync::atomic::Ordering::Relaxed),
            )
            .map(|c| c as u64)
            .map_err(|e| CommandError::Io(e.to_string()))
        })
        .await
        .map_err(|e| CommandError::Internal(e.to_string()))?
    } else {
        tokio::task::spawn_blocking(move || {
            let conn = sftp::SftpConnection::connect(&profile)?;
            let mut created_dirs = std::collections::HashSet::new();
            let app_clone = app.clone();
            let file_name_clone = file_name.clone();

            sftp::upload_file_with_progress_cancel(
                &conn.sftp,
                &local,
                &remote_path,
                &mut created_dirs,
                move |current_bytes, total_bytes| {
                    let percent = if total_bytes > 0 {
                        ((current_bytes as f64 / total_bytes as f64) * 100.0).round() as u32
                    } else {
                        100
                    };
                    let _ = app_clone.emit(
                        "sftp-progress",
                        SftpProgressPayload {
                            file: file_name_clone.clone(),
                            current: 1,
                            total: 1,
                            success: true,
                            direction: "upload".into(),
                            percent: Some(percent),
                            file_percent: Some(percent),
                        },
                    );
                },
                move || cancelled.load(std::sync::atomic::Ordering::Relaxed),
            )
            .map_err(|e| CommandError::Io(e.to_string()))
        })
        .await
        .map_err(|e| CommandError::Internal(e.to_string()))?
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SftpProgressPayload {
    pub file: String,
    pub current: usize,
    pub total: usize,
    pub success: bool,
    pub direction: String, // "upload" | "download"
    pub percent: Option<u32>,
    pub file_percent: Option<u32>,
}

#[tauri::command]
pub async fn sftp_upload_batch(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    profile_id: String,
    local_base: String,
    remote_base: String,
    relative_paths: Vec<String>,
) -> CommandResult<usize> {
    use tauri::Emitter;
    let profile = resolve_profile(&state, &profile_id)?;
    let local_root = Path::new(&local_base).to_path_buf();

    let cancelled = state.sftp_cancelled.clone();
    cancelled.store(false, std::sync::atomic::Ordering::Relaxed);

    tokio::task::spawn_blocking(move || {
        let app_clone = app.clone();
        sftp::upload_batch_cancel(
            &profile,
            &local_root,
            &remote_base,
            &relative_paths,
            |file, cur, tot, file_percent, overall_percent, ok| {
                let _ = app_clone.emit(
                    "sftp-progress",
                    SftpProgressPayload {
                        file: file.to_string(),
                        current: cur,
                        total: tot,
                        success: ok,
                        direction: "upload".into(),
                        percent: Some(overall_percent),
                        file_percent: Some(file_percent),
                    },
                );
            },
            move || cancelled.load(std::sync::atomic::Ordering::Relaxed),
        )
        .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_download_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    profile_id: String,
    remote_path: String,
    local_path: String,
) -> CommandResult<u64> {
    use tauri::Emitter;
    let profile = resolve_profile(&state, &profile_id)?;
    let local = Path::new(&local_path).to_path_buf();
    let file_name = Path::new(&remote_path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| remote_path.clone());

    let cancelled = state.sftp_cancelled.clone();
    cancelled.store(false, std::sync::atomic::Ordering::Relaxed);

    tokio::task::spawn_blocking(move || {
        let conn = sftp::SftpConnection::connect(&profile)?;
        let app_clone = app.clone();
        let file_name_clone = file_name.clone();

        sftp::download_file_with_progress_cancel(
            &conn.sftp,
            &remote_path,
            &local,
            move |current_bytes, total_bytes| {
                let percent = if total_bytes > 0 {
                    ((current_bytes as f64 / total_bytes as f64) * 100.0).round() as u32
                } else {
                    100
                };
                let _ = app_clone.emit(
                    "sftp-progress",
                    SftpProgressPayload {
                        file: file_name_clone.clone(),
                        current: 1,
                        total: 1,
                        success: true,
                        direction: "download".into(),
                        percent: Some(percent),
                        file_percent: Some(percent),
                    },
                );
            },
            move || cancelled.load(std::sync::atomic::Ordering::Relaxed),
        )
        .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_download_batch(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    profile_id: String,
    local_base: String,
    remote_base: String,
    relative_paths: Vec<String>,
) -> CommandResult<usize> {
    use tauri::Emitter;
    let profile = resolve_profile(&state, &profile_id)?;
    let local_root = Path::new(&local_base).to_path_buf();

    let cancelled = state.sftp_cancelled.clone();
    cancelled.store(false, std::sync::atomic::Ordering::Relaxed);

    tokio::task::spawn_blocking(move || {
        let app_clone = app.clone();
        sftp::download_batch_cancel(
            &profile,
            &local_root,
            &remote_base,
            &relative_paths,
            |file, cur, tot, file_percent, overall_percent, ok| {
                let _ = app_clone.emit(
                    "sftp-progress",
                    SftpProgressPayload {
                        file: file.to_string(),
                        current: cur,
                        total: tot,
                        success: ok,
                        direction: "download".into(),
                        percent: Some(overall_percent),
                        file_percent: Some(file_percent),
                    },
                );
            },
            move || cancelled.load(std::sync::atomic::Ordering::Relaxed),
        )
        .map_err(|e| CommandError::Io(e.to_string()))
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
        sftp::create_remote_dir(&profile, &remote_path).map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_rename_remote(
    state: State<'_, AppState>,
    profile_id: String,
    old_path: String,
    new_path: String,
) -> CommandResult<()> {
    let profile = resolve_profile(&state, &profile_id)?;

    tokio::task::spawn_blocking(move || {
        sftp::rename_remote_item(&profile, &old_path, &new_path)
            .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_create_remote_file(
    state: State<'_, AppState>,
    profile_id: String,
    remote_path: String,
) -> CommandResult<()> {
    let profile = resolve_profile(&state, &profile_id)?;

    tokio::task::spawn_blocking(move || {
        sftp::create_remote_file(&profile, &remote_path)
            .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_write_remote_file(
    state: State<'_, AppState>,
    profile_id: String,
    remote_path: String,
    content: String,
) -> CommandResult<()> {
    let profile = resolve_profile(&state, &profile_id)?;

    tokio::task::spawn_blocking(move || {
        sftp::write_remote_file(&profile, &remote_path, &content)
            .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}
