//! SFTP Tauri Commands

use crate::commands::{CommandError, CommandResult};
use crate::state::AppState;
use gitpilot_accounts::KeyringStore;
use gitpilot_db::{SftpProfileRecord, SftpServerRecord};
use gitpilot_sftp as sftp;
use secrecy::{ExposeSecret, SecretString};
use std::path::Path;
use tauri::State;

fn sftp_keyring_password_key(server_id: &str) -> String {
    format!("gitpilot:sftp:password:{server_id}")
}

fn sftp_keyring_passphrase_key(server_id: &str) -> String {
    format!("gitpilot:sftp:passphrase:{server_id}")
}

fn hydrate_server_secrets(server: &mut SftpServerRecord) {
    let store = KeyringStore::new();
    if let Ok(secret) = store.get(&sftp_keyring_password_key(&server.id)) {
        server.password = Some(secret.expose_secret().to_string());
    }
    if let Ok(secret) = store.get(&sftp_keyring_passphrase_key(&server.id)) {
        server.passphrase = Some(secret.expose_secret().to_string());
    }
}

fn hydrate_profile_secrets(profile: &mut SftpProfileRecord) {
    let store = KeyringStore::new();
    if let Ok(secret) = store.get(&sftp_keyring_password_key(&profile.server_id)) {
        profile.password = Some(secret.expose_secret().to_string());
    }
    if let Ok(secret) = store.get(&sftp_keyring_passphrase_key(&profile.server_id)) {
        profile.passphrase = Some(secret.expose_secret().to_string());
    }
}

// ----- SFTP Servers Commands -----

#[tauri::command]
pub async fn sftp_list_servers(state: State<'_, AppState>) -> CommandResult<Vec<SftpServerRecord>> {
    let mut servers = gitpilot_db::sftp::list_servers(&state.db)?;
    // let store = KeyringStore::new();
    for s in &mut servers {
        // Auto-migrate legacy DB plaintext into OS keyring if present
        // if let Some(pwd) = s.password.take() {
        //     if !pwd.is_empty() {
        //         let _ = store.set(
        //             &sftp_keyring_password_key(&s.id),
        //             SecretString::new(pwd.into_boxed_str()),
        //         );
        //     }
        // }
        // if let Some(pass) = s.passphrase.take() {
        //     if !pass.is_empty() {
        //         let _ = store.set(
        //             &sftp_keyring_passphrase_key(&s.id),
        //             SecretString::new(pass.into_boxed_str()),
        //         );
        //     }
        // }
        hydrate_server_secrets(s);
    }
    Ok(servers)
}

#[tauri::command]
pub async fn sftp_get_server(
    state: State<'_, AppState>,
    id: String,
) -> CommandResult<Option<SftpServerRecord>> {
    let mut server = gitpilot_db::sftp::get_server(&state.db, &id)?;
    if let Some(s) = &mut server {
        hydrate_server_secrets(s);
    }
    Ok(server)
}

#[tauri::command]
pub async fn sftp_upsert_server(
    state: State<'_, AppState>,
    server: SftpServerRecord,
) -> CommandResult<()> {
    let store = KeyringStore::new();

    // 1. Store password in OS keyring if provided
    if let Some(pwd) = &server.password {
        if !pwd.is_empty() {
            let _ = store.set(
                &sftp_keyring_password_key(&server.id),
                SecretString::new(pwd.clone().into_boxed_str()),
            );
        } else {
            let _ = store.delete(&sftp_keyring_password_key(&server.id));
        }
    }

    // 2. Store passphrase in OS keyring if provided
    if let Some(pass) = &server.passphrase {
        if !pass.is_empty() {
            let _ = store.set(
                &sftp_keyring_passphrase_key(&server.id),
                SecretString::new(pass.clone().into_boxed_str()),
            );
        } else {
            let _ = store.delete(&sftp_keyring_passphrase_key(&server.id));
        }
    }

    // 3. Do not persist plaintext passwords or passphrases into SQLite DB
    let mut db_server = server.clone();
    db_server.password = None;
    db_server.passphrase = None;
    gitpilot_db::sftp::upsert_server(&state.db, &db_server)?;

    Ok(())
}

#[tauri::command]
pub async fn sftp_delete_server(state: State<'_, AppState>, id: String) -> CommandResult<bool> {
    let store = KeyringStore::new();
    let _ = store.delete(&sftp_keyring_password_key(&id));
    let _ = store.delete(&sftp_keyring_passphrase_key(&id));
    let deleted = gitpilot_db::sftp::delete_server(&state.db, &id)?;
    Ok(deleted)
}

#[tauri::command]
pub async fn sftp_test_server(mut server: SftpServerRecord) -> CommandResult<String> {
    if server.password.is_none() || server.password.as_deref() == Some("") {
        let store = KeyringStore::new();
        if let Ok(secret) = store.get(&sftp_keyring_password_key(&server.id)) {
            server.password = Some(secret.expose_secret().to_string());
        }
    }
    if server.passphrase.is_none() || server.passphrase.as_deref() == Some("") {
        let store = KeyringStore::new();
        if let Ok(secret) = store.get(&sftp_keyring_passphrase_key(&server.id)) {
            server.passphrase = Some(secret.expose_secret().to_string());
        }
    }
    let dummy_profile = SftpProfileRecord {
        id: server.id.clone(),
        server_id: server.id.clone(),
        repo_id: None,
        name: server.name.clone(),
        remote_path: "/".to_string(),
        ignore_patterns: String::new(),
        created_at: server.created_at,
        updated_at: server.updated_at,
        server_name: Some(server.name),
        host: server.host,
        port: server.port,
        username: server.username,
        auth_type: server.auth_type,
        key_path: server.key_path,
        password: server.password,
        passphrase: server.passphrase,
    };
    tokio::task::spawn_blocking(move || {
        sftp::test_connection(&dummy_profile).map_err(|e| CommandError::Auth(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

// ----- SFTP Profiles Commands -----

#[tauri::command]
pub async fn sftp_list_profiles(
    state: State<'_, AppState>,
    repo_id: Option<String>,
) -> CommandResult<Vec<SftpProfileRecord>> {
    let mut profiles = gitpilot_db::sftp::list_profiles(&state.db, repo_id.as_deref())?;
    for p in &mut profiles {
        hydrate_profile_secrets(p);
    }
    Ok(profiles)
}

#[tauri::command]
pub async fn sftp_get_profile(
    state: State<'_, AppState>,
    id: String,
) -> CommandResult<Option<SftpProfileRecord>> {
    let mut profile = gitpilot_db::sftp::get_profile(&state.db, &id)?;
    if let Some(p) = &mut profile {
        hydrate_profile_secrets(p);
    }
    Ok(profile)
}

#[tauri::command]
pub async fn sftp_upsert_profile(
    state: State<'_, AppState>,
    profile: SftpProfileRecord,
) -> CommandResult<()> {
    gitpilot_db::sftp::upsert_profile(&state.db, &profile)?;
    Ok(())
}

#[tauri::command]
pub async fn sftp_delete_profile(state: State<'_, AppState>, id: String) -> CommandResult<bool> {
    let deleted = gitpilot_db::sftp::delete_profile(&state.db, &id)?;
    Ok(deleted)
}

#[tauri::command]
pub async fn sftp_test_connection(mut profile: SftpProfileRecord) -> CommandResult<String> {
    if profile.password.is_none() || profile.password.as_deref() == Some("") {
        let store = KeyringStore::new();
        if let Ok(secret) = store.get(&sftp_keyring_password_key(&profile.server_id)) {
            profile.password = Some(secret.expose_secret().to_string());
        }
    }
    if profile.passphrase.is_none() || profile.passphrase.as_deref() == Some("") {
        let store = KeyringStore::new();
        if let Ok(secret) = store.get(&sftp_keyring_passphrase_key(&profile.server_id)) {
            profile.passphrase = Some(secret.expose_secret().to_string());
        }
    }
    tokio::task::spawn_blocking(move || {
        sftp::test_connection(&profile).map_err(|e| CommandError::Auth(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

fn resolve_profile(state: &AppState, profile_id: &str) -> Result<SftpProfileRecord, CommandError> {
    let mut profile =
        gitpilot_db::sftp::get_profile(&state.db, profile_id)?.ok_or(CommandError::NotFound)?;
    hydrate_profile_secrets(&mut profile);
    Ok(profile)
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
#[allow(clippy::too_many_arguments)]
pub async fn sftp_compare_workspace(
    state: State<'_, AppState>,
    profile_id: String,
    local_base: String,
    remote_base: Option<String>,
    compare_mode: Option<String>,
    hash_max_size_mb: Option<u64>,
    hash_ignore_exts: Option<String>,
    hash_fallback_mtime: Option<bool>,
    hash_max_size_fallback: Option<String>,
    hash_ignore_exts_fallback: Option<String>,
) -> CommandResult<Vec<sftp::FileCompareResult>> {
    let profile = resolve_profile(&state, &profile_id)?;
    let local_path = Path::new(&local_base).to_path_buf();
    let rem_base = remote_base.unwrap_or_default();

    tokio::task::spawn_blocking(move || {
        sftp::compare_workspace(
            &profile,
            &local_path,
            &rem_base,
            compare_mode.as_deref(),
            hash_max_size_mb,
            hash_ignore_exts.as_deref(),
            hash_fallback_mtime,
            hash_max_size_fallback.as_deref(),
            hash_ignore_exts_fallback.as_deref(),
        )
        .map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sftp_compare_single_file(
    state: State<'_, AppState>,
    profile_id: String,
    local_base: String,
    relative_path: String,
    compare_mode: Option<String>,
    hash_max_size_mb: Option<u64>,
    hash_ignore_exts: Option<String>,
    hash_fallback_mtime: Option<bool>,
    hash_max_size_fallback: Option<String>,
    hash_ignore_exts_fallback: Option<String>,
) -> CommandResult<Option<sftp::FileCompareResult>> {
    let profile = resolve_profile(&state, &profile_id)?;
    let local_path = Path::new(&local_base).to_path_buf();

    tokio::task::spawn_blocking(move || {
        sftp::compare_single_file(
            &profile,
            &local_path,
            &relative_path,
            compare_mode.as_deref(),
            hash_max_size_mb,
            hash_ignore_exts.as_deref(),
            hash_fallback_mtime,
            hash_max_size_fallback.as_deref(),
            hash_ignore_exts_fallback.as_deref(),
        )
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
    preserve_mtime: Option<bool>,
) -> CommandResult<u64> {
    use tauri::Emitter;
    let profile = resolve_profile(&state, &profile_id)?;
    let local = Path::new(&local_path).to_path_buf();
    let file_name = Path::new(&local_path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| local_path.clone());
    let preserve = preserve_mtime.unwrap_or(true);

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
                preserve,
                false,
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
                preserve,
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
#[allow(clippy::too_many_arguments)]
pub async fn sftp_upload_batch(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    profile_id: String,
    local_base: String,
    remote_base: String,
    relative_paths: Vec<String>,
    preserve_mtime: Option<bool>,
    all_files: Option<bool>,
) -> CommandResult<usize> {
    use tauri::Emitter;
    let profile = resolve_profile(&state, &profile_id)?;
    let local_root = Path::new(&local_base).to_path_buf();
    let preserve = preserve_mtime.unwrap_or(true);
    let is_all_files = all_files.unwrap_or(false);

    let cancelled = state.sftp_cancelled.clone();
    cancelled.store(false, std::sync::atomic::Ordering::Relaxed);

    tokio::task::spawn_blocking(move || {
        let app_clone = app.clone();
        sftp::upload_batch_cancel(
            &profile,
            &local_root,
            &remote_base,
            &relative_paths,
            preserve,
            is_all_files,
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
    preserve_mtime: Option<bool>,
) -> CommandResult<u64> {
    use tauri::Emitter;
    let profile = resolve_profile(&state, &profile_id)?;
    let local = Path::new(&local_path).to_path_buf();
    let file_name = Path::new(&remote_path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| remote_path.clone());
    let preserve = preserve_mtime.unwrap_or(true);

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
            preserve,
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
#[allow(clippy::too_many_arguments)]
pub async fn sftp_download_batch(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    profile_id: String,
    local_base: String,
    remote_base: String,
    relative_paths: Vec<String>,
    preserve_mtime: Option<bool>,
    all_files: Option<bool>,
) -> CommandResult<usize> {
    use tauri::Emitter;
    let profile = resolve_profile(&state, &profile_id)?;
    let local_root = Path::new(&local_base).to_path_buf();
    let preserve = preserve_mtime.unwrap_or(true);
    let is_all_files = all_files.unwrap_or(false);

    let cancelled = state.sftp_cancelled.clone();
    cancelled.store(false, std::sync::atomic::Ordering::Relaxed);

    tokio::task::spawn_blocking(move || {
        let app_clone = app.clone();
        sftp::download_batch_cancel(
            &profile,
            &local_root,
            &remote_base,
            &relative_paths,
            preserve,
            is_all_files,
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
pub async fn sftp_copy_remote(
    state: State<'_, AppState>,
    profile_id: String,
    src_path: String,
    dest_path: String,
) -> CommandResult<()> {
    let profile = resolve_profile(&state, &profile_id)?;

    tokio::task::spawn_blocking(move || {
        let conn = sftp::SftpConnection::connect(&profile)?;
        let src = Path::new(&src_path);
        let dest = Path::new(&dest_path);

        if let Ok(mut ch) = conn.session.channel_session() {
            let cmd = format!("cp -r \"{}\" \"{}\"", src_path, dest_path);
            if ch.exec(&cmd).is_ok() {
                let _ = ch.wait_close();
                if ch.exit_status().unwrap_or(-1) == 0 {
                    return Ok(());
                }
            }
        }

        let mut src_file = conn
            .sftp
            .open(src)
            .map_err(|e| CommandError::Io(e.to_string()))?;
        let mut dest_file = conn
            .sftp
            .create(dest)
            .map_err(|e| CommandError::Io(e.to_string()))?;
        std::io::copy(&mut src_file, &mut dest_file)
            .map_err(|e| CommandError::Io(e.to_string()))?;
        Ok(())
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn sftp_prepare_temp_download(
    state: State<'_, AppState>,
    profile_id: String,
    remote_path: String,
) -> CommandResult<String> {
    let profile = resolve_profile(&state, &profile_id)?;
    let temp_dir = std::env::temp_dir().join("gitpilot").join("sftp_cache");
    std::fs::create_dir_all(&temp_dir)?;

    let file_name = Path::new(&remote_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");

    let dest = temp_dir.join(file_name);

    tokio::task::spawn_blocking(move || {
        let conn = sftp::SftpConnection::connect(&profile)?;
        let mut src_file = conn
            .sftp
            .open(Path::new(&remote_path))
            .map_err(|e| CommandError::Io(e.to_string()))?;
        let mut dest_file = std::fs::File::create(&dest)?;
        std::io::copy(&mut src_file, &mut dest_file)?;
        Ok(dest.to_string_lossy().to_string())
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

#[tauri::command]
pub async fn sftp_list_remote_with_profile(
    profile: SftpProfileRecord,
    remote_dir: Option<String>,
) -> CommandResult<Vec<sftp::RemoteItem>> {
    let dir = remote_dir.unwrap_or_default();

    tokio::task::spawn_blocking(move || {
        sftp::list_remote_dir(&profile, &dir).map_err(|e| CommandError::Io(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?
}

fn strip_json_comments(json_str: &str) -> String {
    let mut out = String::new();
    let mut chars = json_str.chars().peekable();
    let mut in_string = false;
    let mut escape = false;

    while let Some(c) = chars.next() {
        if escape {
            out.push(c);
            escape = false;
            continue;
        }

        if in_string {
            if c == '\\' {
                escape = true;
            } else if c == '"' {
                in_string = false;
            }
            out.push(c);
            continue;
        }

        if c == '"' {
            in_string = true;
            out.push(c);
            continue;
        }

        if c == '/' {
            if let Some(&'/') = chars.peek() {
                // Line comment: skip until newline
                chars.next();
                for next_c in chars.by_ref() {
                    if next_c == '\n' {
                        out.push('\n');
                        break;
                    }
                }
                continue;
            } else if let Some(&'*') = chars.peek() {
                // Block comment: skip until */
                chars.next();
                let mut prev = ' ';
                for next_c in chars.by_ref() {
                    if prev == '*' && next_c == '/' {
                        break;
                    }
                    prev = next_c;
                }
                continue;
            }
        }

        out.push(c);
    }

    out
}

#[tauri::command]
pub async fn sftp_detect_vscode_config(
    repo_path: String,
    repo_id: Option<String>,
) -> CommandResult<Vec<SftpProfileRecord>> {
    let base_path = Path::new(&repo_path);
    let sftp_json_path = base_path.join(".vscode").join("sftp.json");

    if !sftp_json_path.exists() {
        return Ok(Vec::new());
    }

    let raw_content = std::fs::read_to_string(&sftp_json_path)
        .map_err(|e| CommandError::Io(format!("Failed to read .vscode/sftp.json: {}", e)))?;

    let clean_json = strip_json_comments(&raw_content);
    let parsed: serde_json::Value = serde_json::from_str(&clean_json)
        .map_err(|e| CommandError::Internal(format!("Failed to parse .vscode/sftp.json: {}", e)))?;

    let now = chrono::Utc::now();
    let mut profiles = Vec::new();

    let parse_single_profile =
        |val: &serde_json::Value, fallback_name: &str| -> Option<SftpProfileRecord> {
            let host = val.get("host").and_then(|v| v.as_str())?.trim().to_string();
            if host.is_empty() {
                return None;
            }

            let name = val
                .get("name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(fallback_name)
                .to_string();

            let port = val
                .get("port")
                .and_then(|v| v.as_u64())
                .map(|p| p as u16)
                .unwrap_or(22);

            let username = val
                .get("username")
                .and_then(|v| v.as_str())
                .unwrap_or("root")
                .trim()
                .to_string();

            let password = val
                .get("password")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            let key_path = val
                .get("privateKeyPath")
                .or_else(|| val.get("private_key_path"))
                .or_else(|| val.get("key_path"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            let passphrase = val
                .get("passphrase")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            let auth_type = if key_path.is_some() {
                "private_key".to_string()
            } else {
                "password".to_string()
            };

            let remote_path = val
                .get("remotePath")
                .or_else(|| val.get("remote_path"))
                .and_then(|v| v.as_str())
                .unwrap_or("/")
                .trim()
                .to_string();

            let ignore_patterns = if let Some(arr) = val.get("ignore").and_then(|v| v.as_array()) {
                arr.iter()
                    .filter_map(|v| v.as_str())
                    .collect::<Vec<_>>()
                    .join(",")
            } else {
                ".git,node_modules,target,dist,.DS_Store,.vscode,.idea".to_string()
            };

            let server_id = uuid::Uuid::new_v4().to_string();
            let server_name = Some(format!("{} Server", name));

            Some(SftpProfileRecord {
                id: uuid::Uuid::new_v4().to_string(),
                server_id,
                repo_id: repo_id.clone(),
                name,
                server_name,
                host,
                port,
                username,
                auth_type,
                key_path,
                password,
                passphrase,
                remote_path: if remote_path.is_empty() {
                    "/".to_string()
                } else {
                    remote_path
                },
                ignore_patterns: if ignore_patterns.is_empty() {
                    ".git,node_modules,target,dist,.DS_Store,.vscode,.idea".to_string()
                } else {
                    ignore_patterns
                },
                created_at: now,
                updated_at: now,
            })
        };

    if parsed.is_array() {
        if let Some(arr) = parsed.as_array() {
            for (idx, item) in arr.iter().enumerate() {
                let default_name = format!("SFTP Server {}", idx + 1);
                if let Some(p) = parse_single_profile(item, &default_name) {
                    profiles.push(p);
                }
            }
        }
    } else if parsed.is_object() {
        // Check if there is a root profile
        let root_name = parsed
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("SFTP Server");

        if let Some(base_profile) = parse_single_profile(&parsed, root_name) {
            profiles.push(base_profile.clone());

            // Check if sub-profiles exist inside "profiles": { "staging": { ... }, "prod": { ... } }
            if let Some(sub_profiles) = parsed.get("profiles").and_then(|v| v.as_object()) {
                for (sub_name, sub_val) in sub_profiles {
                    let mut merged_val = parsed.clone();
                    if let Some(sub_obj) = sub_val.as_object() {
                        for (k, v) in sub_obj {
                            merged_val[k] = v.clone();
                        }
                    }
                    let profile_title = format!("{} ({})", root_name, sub_name);
                    if let Some(mut sub_prof) = parse_single_profile(&merged_val, &profile_title) {
                        sub_prof.name = profile_title;
                        profiles.push(sub_prof);
                    }
                }
            }
        }
    }

    Ok(profiles)
}
