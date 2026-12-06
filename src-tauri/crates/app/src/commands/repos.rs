//! Repository commands: list/add/remove repos; scan status/log/diff; stage,
//! unstage, commit, clone.

use crate::commands::{blocking, CommandError, CommandResult};
use crate::state::AppState;
use gitpilot_accounts::KeyringStore;
use gitpilot_db as db;
use gitpilot_git_core as gc;
use secrecy::ExposeSecret;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

/// Resolve HTTPS credentials for a remote operation by loading the user's
/// access token from the OS keyring.
///
/// GitHub and GitLab both accept a personal access token (PAT) sent as the
/// HTTP basic-auth password with an arbitrary username — the convention is
/// `x-access-token` for GitHub and `oauth2` for GitLab, but in practice any
/// non-empty username works. We pick provider-specific values so server
/// logs make the auth origin obvious.
///
/// If `account_id` is `None`, or the account/token can't be loaded, this
/// returns `Credentials::default()` so the caller can fall back to SSH-agent
/// or local-only git config.
fn resolve_credentials(state: &AppState, account_id: Option<&str>) -> gc::Credentials {
    let Some(id_str) = account_id else {
        tracing::debug!("resolve_credentials: no account_id supplied");
        return gc::Credentials::default();
    };
    let Ok(id) = Uuid::parse_str(id_str) else {
        tracing::warn!("resolve_credentials: invalid uuid {id_str}");
        return gc::Credentials::default();
    };
    let acct = match db::accounts::get(&state.db, id) {
        Ok(Some(a)) => a,
        Ok(None) => {
            tracing::warn!("resolve_credentials: account {id} not found in db");
            return gc::Credentials::default();
        }
        Err(e) => {
            tracing::error!("resolve_credentials: db error: {e}");
            return gc::Credentials::default();
        }
    };
    let store = KeyringStore::new();
    let secret = match store.get(&acct.keyring_key) {
        Ok(s) => s,
        Err(e) => {
            tracing::error!(
                "resolve_credentials: keyring lookup failed for key={} (provider={:?}): {e:?}",
                acct.keyring_key,
                acct.provider
            );
            return gc::Credentials::default();
        }
    };
    let username = acct.provider.https_username();
    tracing::debug!(
        "resolve_credentials: using {username} for provider {:?}",
        acct.provider
    );
    gc::Credentials {
        ssh_agent: false,
        ssh_username: None,
        https_username: Some(username.to_string()),
        https_password: Some(secret.expose_secret().to_string()),
    }
}

fn sanitize_relative_path(path: &str) -> String {
    let clean = path.trim().replace('\\', "/");
    clean.trim_start_matches('/').to_string()
}

fn resolve_repo_child_path(repo_base: &Path, rel_path: &str) -> PathBuf {
    repo_base.join(sanitize_relative_path(rel_path))
}

#[derive(Debug, Deserialize)]
pub struct AddRepoInput {
    pub path: String,
}

#[derive(Debug, Deserialize)]
pub struct StageInput {
    pub repo_path: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct CommitInput {
    pub repo_path: String,
    pub message: String,
    pub author_name: String,
    pub author_email: String,
    #[serde(default)]
    pub amend: bool,
    #[serde(default)]
    pub stage_all: bool,
}

#[derive(Debug, Deserialize)]
pub struct CloneInput {
    pub url: String,
    pub dest: String,
    #[serde(default)]
    pub account_id: Option<String>,
}

#[tauri::command]
pub async fn list_repos(state: State<'_, AppState>) -> CommandResult<Vec<db::RepoRecord>> {
    Ok(db::repos::list(&state.db)?)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PathTypeInfo {
    pub path: String,
    pub is_dir: bool,
    pub exists: bool,
    pub name: String,
}

#[tauri::command]
pub async fn inspect_paths(paths: Vec<String>) -> CommandResult<Vec<PathTypeInfo>> {
    let result = paths
        .into_iter()
        .map(|p| {
            let path = std::path::Path::new(&p);
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
            PathTypeInfo {
                is_dir: path.is_dir(),
                exists: path.exists(),
                name,
                path: p,
            }
        })
        .collect();
    Ok(result)
}

fn normalize_path_for_compare(p: &str) -> String {
    let trimmed = p.trim().replace('\\', "/");
    let without_trailing = trimmed.trim_end_matches('/');
    if cfg!(target_os = "windows") {
        without_trailing.to_lowercase()
    } else {
        without_trailing.to_string()
    }
}

#[tauri::command]
pub async fn add_repo(
    state: State<'_, AppState>,
    input: AddRepoInput,
) -> CommandResult<db::RepoRecord> {
    let path = std::path::Path::new(&input.path);
    if !path.is_dir() {
        return Err(CommandError::Invalid(
            "Only folders can be added as repositories".to_string(),
        ));
    }

    let norm_input = normalize_path_for_compare(&input.path);
    let existing_repos = db::repos::list(&state.db)?;
    if let Some(existing) = existing_repos
        .into_iter()
        .find(|r| normalize_path_for_compare(&r.path) == norm_input)
    {
        return Err(CommandError::Invalid(format!(
            "Repository '{}' is already in GitPilot",
            existing.name
        )));
    }

    // Support both existing git repos and regular directories
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("repo")
        .to_string();
    Ok(db::repos::add(&state.db, &input.path, &name)?)
}

#[tauri::command]
pub async fn remove_repo(state: State<'_, AppState>, id: Uuid) -> CommandResult<()> {
    db::repos::remove(&state.db, id)?;
    Ok(())
}

#[tauri::command]
pub async fn remove_all_repos(state: State<'_, AppState>) -> CommandResult<()> {
    db::repos::remove_all(&state.db)?;
    Ok(())
}

#[tauri::command]
pub async fn git_init(repo_path: String) -> CommandResult<()> {
    gc::RepoHandle::init(&repo_path)?;
    Ok(())
}

#[tauri::command]
pub async fn is_git_repo(path: String) -> CommandResult<bool> {
    Ok(gc::RepoHandle::is_repo(&path))
}

#[tauri::command]
pub async fn is_git_cli_available() -> CommandResult<bool> {
    let output = gc::silent_command("git").arg("--version").output();
    match output {
        Ok(out) => Ok(out.status.success()),
        Err(_) => Ok(false),
    }
}

#[tauri::command]
pub async fn scan_status(repo_path: String) -> CommandResult<gc::WorkingTreeStatus> {
    blocking(move || -> CommandResult<_> {
        if !gc::RepoHandle::is_repo(&repo_path) {
            Ok(gc::status::scan_uninitialized_directory(&repo_path)?)
        } else {
            let handle = gc::RepoHandle::open(&repo_path)?;
            Ok(gc::status::scan(&handle)?)
        }
    })
    .await
}

#[tauri::command]
pub async fn commit_log(
    repo_path: String,
    limit: Option<usize>,
    branch: Option<String>,
    all_refs: Option<bool>,
) -> CommandResult<gc::CommitLog> {
    blocking(move || -> CommandResult<_> {
        let handle = gc::RepoHandle::open(&repo_path)?;
        Ok(gc::log::log(
            &handle,
            gc::log::LogOptions {
                limit: limit.unwrap_or(100),
                skip: 0,
                branch,
                all_refs: all_refs.unwrap_or(false),
            },
        )?)
    })
    .await
}

#[tauri::command]
pub async fn diff(repo_path: String, target: Option<String>) -> CommandResult<Vec<gc::FileDiff>> {
    blocking(move || -> CommandResult<_> {
        if !gc::RepoHandle::is_repo(&repo_path) {
            Ok(gc::diff::diff_uninitialized_directory(&repo_path)?)
        } else {
            let handle = gc::RepoHandle::open(&repo_path)?;
            let target = match target.as_deref() {
                Some("index_vs_head") => gc::diff::DiffTarget::IndexVsHead,
                Some("working_tree_vs_head") => gc::diff::DiffTarget::WorkingTreeVsHead,
                _ => gc::diff::DiffTarget::WorkingTreeVsIndex,
            };
            Ok(gc::diff::diff(&handle, target)?)
        }
    })
    .await
}

#[tauri::command]
pub async fn read_file_content(
    repo_path: String,
    path: String,
    revision: Option<String>,
) -> CommandResult<gc::FileContent> {
    blocking(move || -> CommandResult<_> {
        let is_working_copy = matches!(
            revision.as_deref(),
            None | Some("working_tree") | Some("workdir") | Some("diff_workdir")
        );

        // When reading the working tree copy, read directly from disk using `repo_path`.
        // This ensures working-copy reads are exact and handles subdirectories or custom
        // SFTP local_path folders without git2 repo discovery distorting the relative path.
        if is_working_copy {
            return Ok(gc::diff::read_file_content_direct(
                &repo_path,
                &path,
                revision.as_deref(),
            )?);
        }

        if !gc::RepoHandle::is_repo(&repo_path) {
            Ok(gc::diff::read_file_content_direct(
                &repo_path,
                &path,
                revision.as_deref(),
            )?)
        } else {
            let handle = gc::RepoHandle::open(&repo_path)?;
            Ok(gc::read_file_content(&handle, &path, revision.as_deref())?)
        }
    })
    .await
}

#[tauri::command]
pub async fn stage(input: StageInput) -> CommandResult<()> {
    blocking(move || -> CommandResult<_> {
        let handle = gc::RepoHandle::open(&input.repo_path)?;
        gc::ops::stage(&handle, &input.paths)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn unstage(input: StageInput) -> CommandResult<()> {
    blocking(move || -> CommandResult<_> {
        let handle = gc::RepoHandle::open(&input.repo_path)?;
        gc::ops::unstage(&handle, &input.paths)?;
        Ok(())
    })
    .await
}

#[derive(Debug, Deserialize)]
pub struct StageHunkInput {
    pub repo_path: String,
    pub patch: String,
    #[serde(default)]
    pub reverse: bool,
}

#[tauri::command]
pub async fn stage_hunk(input: StageHunkInput) -> CommandResult<()> {
    blocking(move || -> CommandResult<_> {
        let mut cmd = gc::silent_command("git");
        cmd.current_dir(&input.repo_path);
        cmd.arg("apply");
        cmd.arg("--cached");
        cmd.arg("--unidiff-zero");
        if input.reverse {
            cmd.arg("--reverse");
        }
        cmd.arg("-");

        use std::io::Write;
        use std::process::Stdio;
        cmd.stdin(Stdio::piped());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        let mut child = cmd.spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(input.patch.as_bytes())?;
        }
        let output = child.wait_with_output()?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(CommandError::Git(format!(
                "Failed to stage block: {}",
                stderr.trim()
            )));
        }
        Ok(())
    })
    .await
}

#[derive(Debug, Deserialize)]
pub struct DiscardInput {
    pub repo_path: String,
    pub paths: Vec<String>,
    #[serde(default)]
    pub is_staged: bool,
}

#[tauri::command]
pub async fn discard_changes(input: DiscardInput) -> CommandResult<()> {
    blocking(move || -> CommandResult<_> {
        let handle = gc::RepoHandle::open(&input.repo_path)?;
        gc::ops::discard_changes(&handle, &input.paths, input.is_staged)?;
        Ok(())
    })
    .await
}

#[derive(Debug, Deserialize)]
pub struct IgnoreInput {
    pub repo_path: String,
    pub pattern: String,
}

#[tauri::command]
pub async fn ignore_path(input: IgnoreInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    gc::ops::ignore_path(&handle, &input.pattern)?;
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct DeleteFilesInput {
    pub repo_path: String,
    pub paths: Vec<String>,
}

#[tauri::command]
pub async fn delete_files(input: DeleteFilesInput) -> CommandResult<()> {
    blocking(move || -> CommandResult<()> {
        let base = if let Ok(handle) = gc::RepoHandle::open(&input.repo_path) {
            handle
                .with(|r| Ok(r.workdir().map(|p| p.to_path_buf())))
                .ok()
                .flatten()
                .unwrap_or_else(|| std::path::PathBuf::from(&input.repo_path))
        } else {
            std::path::PathBuf::from(&input.repo_path)
        };

        for p in &input.paths {
            let clean_path = sanitize_relative_path(p);
            let p_buf = std::path::PathBuf::from(&clean_path);
            let full = if p_buf.is_absolute() {
                p_buf
            } else {
                base.join(clean_path)
            };

            if full.exists() && trash::delete(&full).is_err() {
                if full.is_dir() {
                    let _ = std::fs::remove_dir_all(&full);
                } else {
                    let _ = std::fs::remove_file(&full);
                }
            }
        }
        Ok(())
    })
    .await
}

#[derive(Debug, Deserialize)]
pub struct OpenFileManagerInput {
    pub repo_path: String,
    pub rel_path: Option<String>,
}

#[tauri::command]
pub async fn open_in_file_manager(input: OpenFileManagerInput) -> CommandResult<()> {
    let base = PathBuf::from(&input.repo_path);
    let mut target = match input.rel_path.as_deref() {
        Some(rel) if !rel.is_empty() => resolve_repo_child_path(&base, rel),
        _ => base.clone(),
    };

    let is_file_to_select = target.exists() && target.is_file();
    if !target.exists() {
        let mut cur = target.as_path();
        while let Some(parent) = cur.parent() {
            if parent.exists() {
                target = parent.to_path_buf();
                break;
            }
            cur = parent;
        }
        if !target.exists() {
            target = base;
        }
    }

    #[cfg(target_os = "windows")]
    {
        // Use a plain Command (NOT silent_command) for explorer.exe:
        // silent_command sets CREATE_NO_WINDOW which can cause Explorer to
        // launch without the foreground window state required for
        // /select,<path> to highlight the file. Explorer.exe is a GUI shell
        // process so the no-window creation flag actually interferes with
        // its single-instance / focus behaviour on Windows.
        let clean_path = target.to_string_lossy().replace('/', "\\");
        if is_file_to_select {
            // Pass /select,<path> as a single arg without surrounding quotes;
            // explorer.exe parses this format reliably. Using `arg` (not
            // `raw_arg`) lets std::process::Command handle escaping for any
            // embedded spaces / special characters.
            let _ = std::process::Command::new("explorer.exe")
                .arg(format!("/select,{}", clean_path))
                .spawn();
        } else {
            let _ = std::process::Command::new("explorer.exe")
                .arg(&clean_path)
                .spawn();
        }
    }
    #[cfg(target_os = "macos")]
    {
        if is_file_to_select {
            let _ = gc::silent_command("open").arg("-R").arg(&target).spawn();
        } else {
            let _ = gc::silent_command("open").arg(&target).spawn();
        }
    }
    #[cfg(target_os = "linux")]
    {
        let dir = if is_file_to_select {
            target.parent().unwrap_or(&target)
        } else {
            &target
        };
        let _ = gc::silent_command("xdg-open").arg(dir).spawn();
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct OpenEditorInput {
    pub repo_path: String,
    pub rel_path: String,
}

#[tauri::command]
pub async fn open_in_editor(input: OpenEditorInput) -> CommandResult<()> {
    let full = resolve_repo_child_path(Path::new(&input.repo_path), &input.rel_path);
    #[cfg(target_os = "windows")]
    {
        let clean_path = full.to_string_lossy().replace('/', "\\");
        let _ = gc::silent_command("cmd")
            .args(["/c", "start", "", &clean_path])
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = gc::silent_command("open").arg(&full).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = gc::silent_command("xdg-open").arg(&full).spawn();
    }
    Ok(())
}

#[tauri::command]
pub async fn commit(input: CommitInput) -> CommandResult<String> {
    blocking(move || -> CommandResult<_> {
        let handle = gc::RepoHandle::open(&input.repo_path)?;
        Ok(gc::ops::commit(
            &handle,
            gc::ops::CommitOptions {
                message: input.message,
                author_name: input.author_name,
                author_email: input.author_email,
                amend: input.amend,
                stage_all: input.stage_all,
            },
        )?)
    })
    .await
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CloneDestCheck {
    pub path: String,
    pub exists: bool,
    pub is_dir: bool,
    pub is_empty: bool,
    pub can_clone: bool,
    pub reason: Option<String>,
}

#[tauri::command]
pub async fn check_clone_destination(dest: String) -> CommandResult<CloneDestCheck> {
    blocking(move || -> CommandResult<CloneDestCheck> {
        let trimmed = dest.trim();
        if trimmed.is_empty() {
            return Ok(CloneDestCheck {
                path: dest,
                exists: false,
                is_dir: false,
                is_empty: true,
                can_clone: false,
                reason: Some("Path is empty".to_string()),
            });
        }
        let p = PathBuf::from(trimmed);
        if !p.exists() {
            return Ok(CloneDestCheck {
                path: trimmed.to_string(),
                exists: false,
                is_dir: false,
                is_empty: true,
                can_clone: true,
                reason: None,
            });
        }
        if !p.is_dir() {
            return Ok(CloneDestCheck {
                path: trimmed.to_string(),
                exists: true,
                is_dir: false,
                is_empty: false,
                can_clone: false,
                reason: Some("Path exists and is a file, not a directory.".to_string()),
            });
        }
        let mut read_dir = std::fs::read_dir(&p).map_err(gc::GitError::Io)?;
        let is_empty = read_dir.next().is_none();
        if is_empty {
            Ok(CloneDestCheck {
                path: trimmed.to_string(),
                exists: true,
                is_dir: true,
                is_empty: true,
                can_clone: true,
                reason: None,
            })
        } else {
            Ok(CloneDestCheck {
                path: trimmed.to_string(),
                exists: true,
                is_dir: true,
                is_empty: false,
                can_clone: false,
                reason: Some("Directory is not empty.".to_string()),
            })
        }
    })
    .await
}

#[tauri::command]
pub async fn clone(state: State<'_, AppState>, input: CloneInput) -> CommandResult<()> {
    let creds = resolve_credentials(&state, input.account_id.as_deref());
    blocking(move || -> CommandResult<_> {
        gc::ops::clone(&input.url, &PathBuf::from(&input.dest), &creds)?;
        Ok(())
    })
    .await
}

#[derive(Debug, Serialize, Clone)]
pub struct CloneProgressPayload {
    /// Unique token identifying this clone invocation, included so the
    /// frontend can match events to a specific in-flight request even if
    /// the user fires off multiple clones in quick succession.
    pub token: u32,
    pub received_objects: u64,
    pub total_objects: u64,
    pub received_bytes: u64,
    pub indexed_objects: u64,
    pub total_deltas: u64,
    pub indexed_deltas: u64,
    pub stage: String,
    pub percent: u8,
}

/// Registry entry for an in-flight clone. Holds both the cooperative
/// cancel flag (consulted by the libgit2 progress callback) and the
/// PID of the spawned `git clone` child (only set when the CLI path is
/// in use). Cancellation must kill the child *and* its descendants —
/// `git clone` spawns helper processes like `git-remote-https` and
/// `git-index-pack` which keep downloading even after the parent
/// `git clone` is killed.
#[derive(Clone)]
pub struct ActiveCloneHandle {
    pub cancel_flag: std::sync::Arc<std::sync::atomic::AtomicU32>,
    /// `Some(pid)` once the CLI engine has spawned the `git clone`
    /// subprocess. `None` while the libgit2 fallback is running or
    /// before the CLI has had a chance to spawn. The PID is read by
    /// `cancel_clone` to send `taskkill /F /T` (Windows) or
    /// `kill -9` (Unix) — `taskkill /T` traverses the process tree
    /// so helper processes die too.
    pub pid: std::sync::Arc<std::sync::Mutex<Option<u32>>>,
}

impl ActiveCloneHandle {
    pub fn new() -> Self {
        Self {
            cancel_flag: std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0)),
            pid: std::sync::Arc::new(std::sync::Mutex::new(None)),
        }
    }
}

#[tauri::command]
pub async fn clone_with_progress(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CloneInput,
) -> CommandResult<u32> {
    let creds = resolve_credentials(&state, input.account_id.as_deref());
    let handle = ActiveCloneHandle::new();
    let url = input.url.clone();
    let dest = PathBuf::from(&input.dest);
    let app_handle = app.clone();
    let flag_for_callback = handle.cancel_flag.clone();
    let pid_for_registry = handle.pid.clone();

    // Allocate a token up-front so we can return it to the caller
    // immediately — the frontend needs the token to subscribe to
    // progress events for *this* clone even before the first event
    // arrives.
    let token: u32 = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u32)
        .unwrap_or(1);

    // Stash the cancel flag in a process-wide map keyed by token so
    // `cancel_clone(token)` can find the right flag to flip. We use a
    // lazy_static-style global via tauri's state — but since `cancel_clone`
    // is also a tauri command, we share the registry through `AppState`.
    state
        .active_clones
        .lock()
        .unwrap()
        .insert(token, handle.clone());

    // The CLI `git clone` is a blocking subprocess that can take many
    // minutes for large repos. Run it on a blocking task so the async
    // runtime stays responsive to other commands (notably `cancel_clone`,
    // which needs to be able to flip the registry entry without waiting
    // for the clone to finish).
    let creds_for_task = creds.clone();
    let result = tokio::task::spawn_blocking(move || {
        gc::ops::clone_with_progress(&url, &dest, &creds_for_task, handle.cancel_flag, move |p| {
            // If the CLI path picked a PID, mirror it into the
            // registry so `cancel_clone(token)` can find it.
            // We do this lazily — the libgit2 path will never
            // touch the PID.
            let maybe_pid = gc::ops::active_clone_pid();
            if let Some(pid) = maybe_pid {
                if let Ok(mut slot) = pid_for_registry.lock() {
                    *slot = Some(pid);
                }
            }
            let _ = app_handle.emit(
                "repo://clone-progress",
                CloneProgressPayload {
                    token,
                    received_objects: p.received_objects,
                    total_objects: p.total_objects,
                    received_bytes: p.received_bytes,
                    indexed_objects: p.indexed_objects,
                    total_deltas: p.total_deltas,
                    indexed_deltas: p.indexed_deltas,
                    stage: p.stage,
                    percent: p.percent,
                },
            );
        })
    })
    .await
    .map_err(|e| CommandError::Internal(e.to_string()))?;

    // Drop the cancel flag from the registry whether we succeeded or
    // were cancelled.
    state.active_clones.lock().unwrap().remove(&token);
    // Silence the unused warning while preserving the variable for
    // future use (e.g. logging the flag state on errors).
    let _ = flag_for_callback;

    result?;
    Ok(token)
}

#[tauri::command]
pub async fn cancel_clone(state: State<'_, AppState>, token: Option<u32>) -> CommandResult<bool> {
    use std::sync::atomic::Ordering;

    // Two cancel mechanisms must both fire when the user clicks Cancel:
    //
    //   1. **Cooperative flag** — flipped into the libgit2 transfer
    //      callback so the in-process fetch aborts on its next poll.
    //      Without this, the libgit2 fallback path would only stop
    //      once the OS happens to schedule the cancellation signal.
    //
    //   2. **Hard process kill** — `git clone` spawns helper processes
    //      (`git-remote-https`, `git-index-pack`, etc.) which keep
    //      downloading even after the parent `git` is killed. We use
    //      `taskkill /F /T` (Windows) or `kill -9` (Unix) so the
    //      whole process tree dies. The PID is sourced either from
    //      the per-token registry (when the CLI path stored one) or
    //      from the global `ACTIVE_CLONE_TOKEN` (legacy fallback).
    //
    // Both should always fire when the registry has an entry — they
    // target different resources (in-process vs subprocess) and either
    // alone is insufficient for the corresponding engine.

    let registry_entry = token.and_then(|t| state.active_clones.lock().unwrap().get(&t).cloned());

    let Some(entry) = registry_entry else {
        // No matching clone is in flight under this token. Fall back
        // to the global kill — handles the race where the clone has
        // already finished but the frontend hasn't observed it yet.
        tracing::info!(
            "[GitPilot BE] 🛑 cancel_clone: no registry entry for token={:?}, falling back to global cancel",
            token
        );
        return Ok(gc::ops::cancel_active_clone());
    };

    // (1) Flip the cooperative flag so the libgit2 path aborts.
    entry.cancel_flag.store(1, Ordering::SeqCst);

    // (2) Kill the `git clone` subprocess tree if one was registered.
    //    We do this even for the libgit2 path: a leftover `git clone`
    //    PID in the registry shouldn't happen, but defensive kill
    //    doesn't hurt.
    let pid_to_kill = {
        let mut slot = entry.pid.lock().unwrap();
        slot.take()
    };
    if let Some(pid) = pid_to_kill {
        tracing::info!(
            "[GitPilot BE] 🛑 cancel_clone: killing clone PID={pid} for token={:?}",
            token
        );
        kill_process_tree(pid);
    } else {
        // Fallback: rely on the global cancel handler in case the
        // CLI path registered the PID via ACTIVE_CLONE_TOKEN but
        // the callback hadn't run yet to mirror it into our slot.
        tracing::info!(
            "[GitPilot BE] 🛑 cancel_clone: no PID in registry for token={:?}, calling global cancel",
            token
        );
        let _ = gc::ops::cancel_active_clone();
    }

    tracing::info!("[GitPilot BE] 🛑 cancel_clone: flagging token={:?}", token);
    Ok(true)
}

/// Send `taskkill /F /T` (Windows) or `kill -9` (Unix) so the entire
/// process tree dies. `git clone` spawns helpers like `git-remote-https`
/// and `git-index-pack` that survive a bare `kill` of the parent.
fn kill_process_tree(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let _ = gc::silent_command("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = gc::silent_command("kill")
            .args(["-9", &pid.to_string()])
            .output();
    }
}

#[tauri::command]
pub async fn branch_info(repo_path: String) -> CommandResult<gc::BranchInfo> {
    blocking(move || -> CommandResult<_> {
        let handle = gc::RepoHandle::open(&repo_path)?;
        Ok(gc::branch::current(&handle)?)
    })
    .await
}

// ----- Per-repo git config (user.name / user.email) + remotes -----

#[derive(Debug, Deserialize)]
pub struct SetIdentityInput {
    pub repo_path: String,
    pub name: Option<String>,
    pub email: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RemoteMutationInput {
    pub repo_path: String,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub push_url: Option<String>,
}

#[tauri::command]
pub async fn git_identity(repo_path: String) -> CommandResult<gc::GitIdentity> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    Ok(gc::identity(&handle)?)
}

/// Read `user.name` / `user.email` from the *global* git config (i.e.
/// `git config --global ...`). Used as a fallback when the active repo
/// has no per-repo identity set. Always succeeds — an unset key is
/// reported as `None`.
///
/// Note: `git_identity` above already traverses repo → global → system
/// via libgit2's snapshot, but the result is repo-scoped. This command
/// is repo-independent so the UI can probe the global config without
/// having to open a specific repo (and can distinguish "repo has no
/// override" from "no config at all").
#[tauri::command]
pub async fn git_global_identity() -> CommandResult<gc::GitIdentity> {
    let name = read_global("user.name")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let email = read_global("user.email")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    Ok(gc::GitIdentity { name, email })
}

fn read_global(key: &str) -> Option<String> {
    let output = gc::silent_command("git")
        .args(["config", "--global", "--get", key])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let s = String::from_utf8(output.stdout).ok()?;
    let trimmed = s.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[tauri::command]
pub async fn git_set_identity(input: SetIdentityInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    gc::set_identity(&handle, input.name.as_deref(), input.email.as_deref())?;
    Ok(())
}

#[tauri::command]
pub async fn git_remotes(repo_path: String) -> CommandResult<Vec<gc::RemoteInfo>> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    Ok(gc::list_remotes(&handle)?)
}

#[tauri::command]
pub async fn git_add_remote(input: RemoteMutationInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    gc::add_remote(&handle, &input.name, &input.url)?;
    Ok(())
}

#[tauri::command]
pub async fn git_remove_remote(input: RemoteMutationInput) -> CommandResult<()> {
    let _ = input.url; // ignored on delete
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    gc::remove_remote(&handle, &input.name)?;
    Ok(())
}

#[tauri::command]
pub async fn git_set_remote_url(input: RemoteMutationInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    gc::set_remote_url(&handle, &input.name, &input.url, input.push_url.as_deref())?;
    Ok(())
}

// ----- Push / Fetch / Pull -----

#[derive(Debug, Deserialize)]
#[allow(dead_code)]
pub struct RemoteBranchInput {
    pub repo_path: String,
    pub remote: String,
    pub branch: String,
}

#[derive(Debug, Deserialize)]
pub struct PushInput {
    pub repo_path: String,
    pub operation_id: Option<String>,
    pub remote: String,
    pub branch: String,
    #[serde(default)]
    pub force: bool,
    #[serde(default)]
    pub extra_refspecs: Vec<String>,
    /// Optional account id to authenticate with. When omitted, the call
    /// falls back to the system git credential helpers / SSH agent.
    #[serde(default)]
    pub account_id: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
pub struct PushProgressPayload {
    pub repo_path: String,
    pub current: usize,
    pub total: usize,
    pub bytes: usize,
    pub percentage: usize,
    pub stage: String,
}

#[tauri::command]
pub async fn push(app: AppHandle, input: PushInput) -> CommandResult<gc::PushResult> {
    let registration = gc::remote_progress::RemoteOperation::register(
        input.repo_path.clone(),
        input
            .operation_id
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string()),
    )?;
    blocking(move || -> CommandResult<_> {
        let operation = registration;
        let cancellation = operation.cancellation.clone();
        cancellation.check()?;
        let handle = gc::RepoHandle::open(&input.repo_path)?;
        let creds =
            resolve_credentials(app.state::<AppState>().inner(), input.account_id.as_deref());
        let opts = gc::PushOpts {
            remote: input.remote,
            branch: input.branch,
            force: input.force,
            set_upstream: false,
            extra_refspecs: input.extra_refspecs,
        };
        let repo_path = input.repo_path;
        let operation_id = input.operation_id;
        Ok(gc::ops::push_with_control(
            &handle,
            opts,
            &creds,
            cancellation,
            move |progress| {
                let _ = app.emit(
                    "repo://push-progress",
                    PushProgressPayload {
                        repo_path: repo_path.clone(),
                        current: progress.current,
                        total: progress.total,
                        bytes: progress.bytes,
                        percentage: progress.percentage.unwrap_or(0),
                        stage: format!("{:?}", progress.stage),
                    },
                );
                let _ = app.emit(
                    "repo://remote-progress",
                    RemoteProgressPayload {
                        repo_path: repo_path.clone(),
                        operation_id: operation_id.clone(),
                        operation: "push",
                        progress,
                    },
                );
            },
        )?)
    })
    .await
}

#[tauri::command]
pub async fn cancel_remote_operation(
    repo_path: String,
    operation_id: String,
) -> CommandResult<bool> {
    Ok(gc::remote_progress::cancel_operation(
        &repo_path,
        &operation_id,
    ))
}

#[derive(Debug, Serialize, Clone)]
struct RemoteProgressPayload {
    repo_path: String,
    operation_id: Option<String>,
    operation: &'static str,
    #[serde(flatten)]
    progress: gc::remote_progress::RemoteProgress,
}

#[derive(Debug, Deserialize)]
pub struct FetchInput {
    pub repo_path: String,
    pub operation_id: Option<String>,
    pub remote: String,
    pub refspec: Option<String>,
    #[serde(default = "default_true")]
    pub prune: bool,
    #[serde(default = "default_tag_mode")]
    pub tags: String,
    /// Optional account id to authenticate with.
    #[serde(default)]
    pub account_id: Option<String>,
}

fn default_true() -> bool {
    true
}
fn default_tag_mode() -> String {
    "auto".to_string()
}

#[tauri::command]
pub async fn fetch(app: AppHandle, input: FetchInput) -> CommandResult<gc::FetchResult> {
    let registration = gc::remote_progress::RemoteOperation::register(
        input.repo_path.clone(),
        input
            .operation_id
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string()),
    )?;
    blocking(move || -> CommandResult<_> {
        let operation = registration;
        let cancellation = operation.cancellation.clone();
        cancellation.check()?;
        let handle = gc::RepoHandle::open(&input.repo_path)?;
        let creds =
            resolve_credentials(app.state::<AppState>().inner(), input.account_id.as_deref());
        let opts = gc::FetchOpts {
            remote: input.remote,
            refspec: input.refspec,
            prune: input.prune,
            tags: input.tags,
        };
        let repo_path = input.repo_path;
        let operation_id = input.operation_id;
        Ok(gc::ops::fetch_with_control(
            &handle,
            opts,
            &creds,
            cancellation,
            move |progress| {
                let _ = app.emit(
                    "repo://remote-progress",
                    RemoteProgressPayload {
                        repo_path: repo_path.clone(),
                        operation_id: operation_id.clone(),
                        operation: "fetch",
                        progress,
                    },
                );
            },
        )?)
    })
    .await
}

#[derive(Debug, Deserialize)]
pub struct PullInput {
    pub repo_path: String,
    pub operation_id: Option<String>,
    pub remote: String,
    pub branch: String,
    #[serde(default = "default_true")]
    pub fast_forward: bool,
    /// Optional account id to authenticate with.
    #[serde(default)]
    pub account_id: Option<String>,
}

#[tauri::command]
pub async fn pull(app: AppHandle, input: PullInput) -> CommandResult<gc::PullResult> {
    let registration = gc::remote_progress::RemoteOperation::register(
        input.repo_path.clone(),
        input
            .operation_id
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string()),
    )?;
    blocking(move || -> CommandResult<_> {
        let operation = registration;
        let cancellation = operation.cancellation.clone();
        cancellation.check()?;
        let handle = gc::RepoHandle::open(&input.repo_path)?;
        let creds =
            resolve_credentials(app.state::<AppState>().inner(), input.account_id.as_deref());
        let opts = gc::PullOptions {
            remote: input.remote,
            branch: input.branch,
            fast_forward: input.fast_forward,
        };
        let repo_path = input.repo_path;
        let operation_id = input.operation_id;
        Ok(gc::ops::pull_with_control(
            &handle,
            opts,
            &creds,
            cancellation,
            move |progress| {
                let _ = app.emit(
                    "repo://remote-progress",
                    RemoteProgressPayload {
                        repo_path: repo_path.clone(),
                        operation_id: operation_id.clone(),
                        operation: "pull",
                        progress,
                    },
                );
            },
        )?)
    })
    .await
}

// ----- Reset / Clean -----

#[tauri::command]
pub async fn reset(input: gc::ResetOptions, repo_path: String) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::ops::reset(&handle, input)).await
}

#[tauri::command]
pub async fn clean(input: gc::CleanOptions, repo_path: String) -> CommandResult<usize> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::ops::clean(&handle, input)).await
}

// ----- Stash -----

#[tauri::command]
pub async fn stash_save(
    input: gc::StashSaveOptions,
    repo_path: String,
) -> CommandResult<Option<gc::StashEntry>> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::ops::stash_save(&handle, input)).await
}

#[tauri::command]
pub async fn stash_list(repo_path: String) -> CommandResult<Vec<gc::StashEntry>> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::ops::stash_list(&handle)).await
}

#[derive(Debug, Deserialize)]
pub struct StashIndexInput {
    pub repo_path: String,
    pub index: usize,
    #[serde(default)]
    pub reinstate_index: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct StashBranchInput {
    pub repo_path: String,
    pub index: usize,
    pub branch_name: String,
}

#[tauri::command]
pub async fn stash_drop(input: StashIndexInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::ops::stash_drop(&handle, input.index)).await
}

#[tauri::command]
pub async fn stash_pop(input: StashIndexInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    let reinstate = input.reinstate_index.unwrap_or(false);
    blocking(move || gc::ops::stash_pop(&handle, input.index, reinstate)).await
}

#[tauri::command]
pub async fn stash_apply(input: StashIndexInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    let reinstate = input.reinstate_index.unwrap_or(false);
    blocking(move || gc::ops::stash_apply(&handle, input.index, reinstate)).await
}

#[tauri::command]
pub async fn stash_branch(input: StashBranchInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::ops::stash_branch(&handle, input.index, &input.branch_name)).await
}

#[tauri::command]
pub async fn stash_clear(repo_path: String) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::ops::stash_clear(&handle)).await
}

#[tauri::command]
pub async fn stash_show(input: StashIndexInput) -> CommandResult<gc::StashDetail> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::ops::stash_show(&handle, input.index)).await
}

// ----- Worktree operations -----

#[tauri::command]
pub async fn worktree_list(repo_path: String) -> CommandResult<Vec<gc::WorktreeInfo>> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::worktree_list(&handle)).await
}

#[tauri::command]
pub async fn worktree_add(input: gc::AddWorktreeInput) -> CommandResult<gc::WorktreeInfo> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::worktree_add(&handle, input)).await
}

#[tauri::command]
pub async fn worktree_remove(input: gc::RemoveWorktreeInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::worktree_remove(&handle, input)).await
}

#[tauri::command]
pub async fn worktree_lock(input: gc::LockWorktreeInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::worktree_lock(&handle, input)).await
}

#[tauri::command]
pub async fn worktree_unlock(input: gc::UnlockWorktreeInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::worktree_unlock(&handle, input)).await
}

#[tauri::command]
pub async fn worktree_prune(input: gc::PruneWorktreeInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::worktree_prune(&handle)).await
}

// ----- Branch operations -----

#[tauri::command]
pub async fn branch_list(repo_path: String) -> CommandResult<Vec<gc::BranchSummary>> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::branch::list(&handle)).await
}

#[tauri::command]
pub async fn branch_create(
    input: gc::CreateBranchInput,
    repo_path: String,
) -> CommandResult<gc::BranchMutationResult> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::branch::create(&handle, input)).await
}

#[tauri::command]
pub async fn branch_delete(input: gc::DeleteBranchInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::branch::delete_branch(&handle, input)).await
}

#[tauri::command]
pub async fn branch_rename(input: gc::RenameBranchInput) -> CommandResult<String> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::branch::rename_branch(&handle, input)).await
}

#[tauri::command]
pub async fn set_repo_preferred_account(
    state: State<'_, AppState>,
    repo_id: Uuid,
    account_id: Option<Uuid>,
) -> CommandResult<()> {
    // Load the repo, merge the preferred_account_id into settings, save back.
    let mut repo = db::repos::get(&state.db, repo_id)?.ok_or(CommandError::NotFound)?;
    repo.settings.preferred_account_id = account_id;
    db::repos::update_settings(&state.db, repo_id, &repo.settings)?;
    Ok(())
}

#[tauri::command]
pub async fn branch_switch(input: gc::SwitchBranchInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || gc::branch::switch_branch(&handle, input)).await
}

// ----- Tag & Release Commands -----

#[tauri::command]
pub async fn list_tags(repo_path: String) -> CommandResult<Vec<gc::TagInfo>> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::list_tags(&handle)).await
}

#[derive(Debug, Deserialize)]
pub struct CreateTagInput {
    pub repo_path: String,
    pub name: String,
    pub message: Option<String>,
    pub target_oid: Option<String>,
    pub author_name: Option<String>,
    pub author_email: Option<String>,
}

#[tauri::command]
pub async fn create_tag(input: CreateTagInput) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    blocking(move || {
        let author = match (input.author_name.as_deref(), input.author_email.as_deref()) {
            (Some(n), Some(e)) if !n.is_empty() && !e.is_empty() => Some((n, e)),
            _ => None,
        };
        gc::create_tag(
            &handle,
            &input.name,
            input.message.as_deref(),
            input.target_oid.as_deref(),
            author,
        )
    })
    .await
}

#[tauri::command]
pub async fn delete_tag(repo_path: String, name: String) -> CommandResult<()> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    blocking(move || gc::ops::delete_tag(&handle, &name)).await
}

#[tauri::command]
pub async fn list_remote_tags(
    state: State<'_, AppState>,
    repo_path: String,
    remote: Option<String>,
    account_id: Option<String>,
) -> CommandResult<Vec<String>> {
    let handle = gc::RepoHandle::open(&repo_path)?;
    let rname = remote.unwrap_or_else(|| "origin".to_string());
    let creds = resolve_credentials(&state, account_id.as_deref());
    blocking(move || gc::ops::list_remote_tags(&handle, &rname, &creds)).await
}

fn update_json_version(content: &str, new_version: &str) -> Option<String> {
    if let Some(idx) = content.find(r#""version""#) {
        if let Some(colon_idx) = content[idx..].find(':') {
            let start = idx + colon_idx + 1;
            if let Some(first_quote) = content[start..].find('"') {
                let quote_start = start + first_quote + 1;
                if let Some(second_quote) = content[quote_start..].find('"') {
                    let quote_end = quote_start + second_quote;
                    let mut result = String::with_capacity(content.len() + 10);
                    result.push_str(&content[..quote_start]);
                    result.push_str(new_version);
                    result.push_str(&content[quote_end..]);
                    return Some(result);
                }
            }
        }
    }
    None
}

fn update_package_lock_version(content: &str, new_version: &str) -> Option<String> {
    let mut val: serde_json::Value = serde_json::from_str(content).ok()?;
    let obj = val.as_object_mut()?;
    let mut changed = false;

    if obj.contains_key("version") {
        obj.insert(
            "version".to_string(),
            serde_json::Value::String(new_version.to_string()),
        );
        changed = true;
    }
    if let Some(packages) = obj.get_mut("packages").and_then(|p| p.as_object_mut()) {
        if let Some(root_pkg) = packages.get_mut("").and_then(|p| p.as_object_mut()) {
            if root_pkg.contains_key("version") {
                root_pkg.insert(
                    "version".to_string(),
                    serde_json::Value::String(new_version.to_string()),
                );
                changed = true;
            }
        }
    }

    if !changed {
        return None;
    }

    let mut buf = Vec::new();
    let formatter = serde_json::ser::PrettyFormatter::with_indent(b"  ");
    let mut ser = serde_json::Serializer::with_formatter(&mut buf, formatter);
    val.serialize(&mut ser).ok()?;
    let mut res = String::from_utf8(buf).ok()?;
    if content.ends_with("\r\n") {
        res = res.replace('\n', "\r\n");
        res.push_str("\r\n");
    } else if content.ends_with('\n') {
        res.push('\n');
    }
    Some(res)
}

fn update_cargo_version(content: &str, new_version: &str) -> Option<String> {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("version") && trimmed.contains('=') {
            if let Some(eq_idx) = line.find('=') {
                if let Some(first_quote) = line[eq_idx..].find('"') {
                    let q_start = eq_idx + first_quote + 1;
                    if let Some(second_quote) = line[q_start..].find('"') {
                        let q_end = q_start + second_quote;
                        let mut res = String::with_capacity(content.len() + 10);
                        let line_start = line.as_ptr() as usize - content.as_ptr() as usize;
                        let line_q_start = line_start + q_start;
                        let line_q_end = line_start + q_end;
                        res.push_str(&content[..line_q_start]);
                        res.push_str(new_version);
                        res.push_str(&content[line_q_end..]);
                        return Some(res);
                    }
                }
            }
        }
    }
    None
}

fn extract_package_names_from_toml(content: &str, names: &mut Vec<String>) {
    let mut in_package = false;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_package = trimmed == "[package]";
            continue;
        }
        if in_package && trimmed.starts_with("name") && trimmed.contains('=') {
            if let Some(start) = trimmed.find('"') {
                if let Some(end) = trimmed[start + 1..].find('"') {
                    let name = trimmed[start + 1..start + 1 + end].trim().to_string();
                    if !name.is_empty() && !names.contains(&name) {
                        names.push(name);
                    }
                }
            }
            break;
        }
    }
}

fn collect_local_cargo_package_names(repo_dir: &Path) -> Vec<String> {
    let mut names = Vec::new();

    let candidate_dirs = [
        repo_dir.to_path_buf(),
        repo_dir.join("src-tauri"),
        repo_dir.join("crates"),
        repo_dir.join("src-tauri").join("crates"),
    ];

    for dir in candidate_dirs {
        if !dir.exists() {
            continue;
        }
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let toml_path = if path.is_file()
                    && path.file_name().and_then(|s| s.to_str()) == Some("Cargo.toml")
                {
                    path
                } else if path.is_dir() {
                    path.join("Cargo.toml")
                } else {
                    continue;
                };

                if toml_path.exists() {
                    if let Ok(content) = std::fs::read_to_string(&toml_path) {
                        extract_package_names_from_toml(&content, &mut names);
                    }
                }
            }
        }
    }
    names
}

fn update_cargo_lock_version(
    content: &str,
    target_packages: &[String],
    new_version: &str,
) -> Option<String> {
    let mut lines: Vec<String> = content.lines().map(|s| s.to_string()).collect();
    let mut modified = false;
    let mut i = 0;

    while i < lines.len() {
        if lines[i].trim() == "[[package]]" {
            let mut pkg_name: Option<String> = None;
            let mut version_idx: Option<usize> = None;
            let mut has_source = false;
            let mut j = i + 1;

            while j < lines.len() && lines[j].trim() != "[[package]]" {
                let trimmed = lines[j].trim();
                if trimmed.starts_with("name =") || trimmed.starts_with("name=") {
                    if let Some(start) = trimmed.find('"') {
                        if let Some(end) = trimmed[start + 1..].find('"') {
                            pkg_name = Some(trimmed[start + 1..start + 1 + end].to_string());
                        }
                    }
                } else if trimmed.starts_with("version =") || trimmed.starts_with("version=") {
                    version_idx = Some(j);
                } else if trimmed.starts_with("source =") || trimmed.starts_with("source=") {
                    has_source = true;
                }
                j += 1;
            }

            // Only update local packages (which do not have a crates.io / git source line)
            if !has_source {
                if let (Some(name), Some(v_idx)) = (pkg_name, version_idx) {
                    if target_packages.is_empty() || target_packages.contains(&name) {
                        lines[v_idx] = format!("version = \"{}\"", new_version);
                        modified = true;
                    }
                }
            }
            i = j;
        } else {
            i += 1;
        }
    }

    if modified {
        let eol = if content.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let mut res = lines.join(eol);
        if content.ends_with('\n') {
            res.push_str(eol);
        }
        Some(res)
    } else {
        None
    }
}

#[tauri::command]
pub async fn bump_project_version(
    repo_path: String,
    new_version: String,
) -> CommandResult<Vec<String>> {
    blocking(move || -> CommandResult<Vec<String>> {
        let repo_dir = std::path::Path::new(&repo_path);
        let mut modified = Vec::new();

        // 1. package.json
        let pkg = repo_dir.join("package.json");
        if pkg.exists() {
            if let Ok(c) = std::fs::read_to_string(&pkg) {
                if let Some(new_c) = update_json_version(&c, &new_version) {
                    if std::fs::write(&pkg, new_c).is_ok() {
                        modified.push("package.json".to_string());
                    }
                }
            }
        }

        // 2. package-lock.json
        let pkg_lock = repo_dir.join("package-lock.json");
        if pkg_lock.exists() {
            if let Ok(c) = std::fs::read_to_string(&pkg_lock) {
                if let Some(new_c) = update_package_lock_version(&c, &new_version) {
                    if std::fs::write(&pkg_lock, new_c).is_ok() {
                        modified.push("package-lock.json".to_string());
                    }
                }
            }
        }

        // 3. tauri.conf.json
        let tauri_paths = [
            repo_dir.join("tauri.conf.json"),
            repo_dir.join("src-tauri").join("tauri.conf.json"),
            repo_dir
                .join("src-tauri")
                .join("crates")
                .join("app")
                .join("tauri.conf.json"),
        ];
        for tp in tauri_paths {
            if tp.exists() {
                if let Ok(c) = std::fs::read_to_string(&tp) {
                    if let Some(new_c) = update_json_version(&c, &new_version) {
                        if std::fs::write(&tp, new_c).is_ok() {
                            let rel = tp
                                .strip_prefix(repo_dir)
                                .unwrap_or(&tp)
                                .display()
                                .to_string();
                            if !modified.contains(&rel) {
                                modified.push(rel);
                            }
                        }
                    }
                }
            }
        }

        // 4. Cargo.toml
        let cargo_paths = [
            repo_dir.join("Cargo.toml"),
            repo_dir.join("src-tauri").join("Cargo.toml"),
            repo_dir
                .join("src-tauri")
                .join("crates")
                .join("app")
                .join("Cargo.toml"),
        ];
        for cp in cargo_paths {
            if cp.exists() {
                if let Ok(c) = std::fs::read_to_string(&cp) {
                    if let Some(new_c) = update_cargo_version(&c, &new_version) {
                        if std::fs::write(&cp, new_c).is_ok() {
                            let rel = cp
                                .strip_prefix(repo_dir)
                                .unwrap_or(&cp)
                                .display()
                                .to_string();
                            if !modified.contains(&rel) {
                                modified.push(rel);
                            }
                        }
                    }
                }
            }
        }

        // 5. Cargo.lock
        let cargo_lock_paths = [
            repo_dir.join("Cargo.lock"),
            repo_dir.join("src-tauri").join("Cargo.lock"),
        ];
        let local_packages = collect_local_cargo_package_names(repo_dir);
        for cl in cargo_lock_paths {
            if cl.exists() {
                let mut updated = false;

                // Apply direct in-memory patch for local workspace packages.
                // Avoid running `cargo check` here since it recompiles workspace crates
                // and adds 10-40s of latency to every release.
                if let Ok(c) = std::fs::read_to_string(&cl) {
                    if let Some(new_c) =
                        update_cargo_lock_version(&c, &local_packages, &new_version)
                    {
                        if std::fs::write(&cl, new_c).is_ok() {
                            updated = true;
                        }
                    }
                }

                if updated {
                    let rel = cl
                        .strip_prefix(repo_dir)
                        .unwrap_or(&cl)
                        .display()
                        .to_string();
                    if !modified.contains(&rel) {
                        modified.push(rel);
                    }
                }
            }
        }

        Ok(modified)
    })
    .await
}

// ----- Workspace File Explorer & Code Editor Commands -----

#[derive(Debug, Deserialize)]
pub struct SaveFileInput {
    pub repo_path: String,
    pub path: String,
    pub content: String,
}

#[tauri::command]
pub async fn save_file_content(input: SaveFileInput) -> CommandResult<()> {
    blocking(move || -> CommandResult<_> {
        let full_path = resolve_repo_child_path(Path::new(&input.repo_path), &input.path);
        if let Some(parent) = full_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&full_path, input.content.as_bytes())?;
        Ok(())
    })
    .await
}

#[derive(Debug, Deserialize)]
pub struct CreatePathInput {
    pub repo_path: String,
    pub path: String,
    pub is_dir: bool,
}

#[tauri::command]
pub async fn create_file_or_dir(input: CreatePathInput) -> CommandResult<()> {
    blocking(move || -> CommandResult<()> {
        let full_path = resolve_repo_child_path(Path::new(&input.repo_path), &input.path);
        if input.is_dir {
            std::fs::create_dir_all(&full_path)?;
        } else {
            if let Some(parent) = full_path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            if !full_path.exists() {
                std::fs::write(&full_path, b"")?;
            }
        }
        Ok(())
    })
    .await
}

#[derive(Debug, Deserialize)]
pub struct RenamePathInput {
    pub repo_path: String,
    pub old_path: String,
    pub new_path: String,
}

#[tauri::command]
pub async fn rename_project_path(input: RenamePathInput) -> CommandResult<()> {
    blocking(move || -> CommandResult<()> {
        let repo_base = Path::new(&input.repo_path);
        let old_full = resolve_repo_child_path(repo_base, &input.old_path);
        let new_full = resolve_repo_child_path(repo_base, &input.new_path);

        if let Some(parent) = new_full.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::rename(&old_full, &new_full)?;
        Ok(())
    })
    .await
}

fn copy_dir_all(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let dest_child = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_all(&entry.path(), &dest_child)?;
        } else {
            std::fs::copy(entry.path(), &dest_child)?;
        }
    }
    Ok(())
}

fn get_non_conflicting_dest(dest: &Path) -> PathBuf {
    if !dest.exists() {
        return dest.to_path_buf();
    }
    let parent = dest.parent().unwrap_or_else(|| Path::new(""));
    let stem = dest.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    let ext = dest.extension().and_then(|s| s.to_str());
    let is_dir = dest.is_dir();

    let mut counter = 1;
    loop {
        let new_name = match ext {
            Some(e) if !is_dir && !e.is_empty() => format!("{} ({}).{}", stem, counter, e),
            _ => format!("{} ({})", stem, counter),
        };
        let candidate = parent.join(new_name);
        if !candidate.exists() {
            return candidate;
        }
        counter += 1;
    }
}

#[derive(Debug, Deserialize)]
pub struct CopyPathsInput {
    pub repo_path: String,
    pub sources: Vec<String>,
    pub target_dir: String,
    pub is_cut: bool,
}

#[derive(Debug, Serialize)]
pub struct CopyPathsResult {
    pub affected_paths: Vec<String>,
}

#[tauri::command]
pub async fn copy_project_paths(input: CopyPathsInput) -> CommandResult<CopyPathsResult> {
    blocking(move || -> CommandResult<CopyPathsResult> {
        let repo_base = PathBuf::from(&input.repo_path);
        let clean_target = sanitize_relative_path(&input.target_dir);
        let target_dir_path = if clean_target.is_empty() {
            repo_base.clone()
        } else {
            repo_base.join(&clean_target)
        };

        std::fs::create_dir_all(&target_dir_path)?;

        let mut affected_paths = Vec::new();

        for src_raw in input.sources {
            let trimmed = src_raw.trim().trim_matches('"').trim_matches('\'');
            if trimmed.is_empty() {
                continue;
            }

            let cleaned = if let Some(stripped) = trimmed.strip_prefix("file:///") {
                stripped.replace('/', "\\")
            } else if let Some(stripped) = trimmed.strip_prefix("file://") {
                stripped.replace('/', "\\")
            } else {
                trimmed.to_string()
            };

            let src_path = if Path::new(&cleaned).is_absolute() {
                PathBuf::from(&cleaned)
            } else {
                resolve_repo_child_path(&repo_base, &cleaned)
            };

            if !src_path.exists() {
                continue;
            }

            let file_name = match src_path.file_name() {
                Some(n) => n.to_os_string(),
                None => continue,
            };

            let is_dir = src_path.is_dir();
            let direct_dest = target_dir_path.join(&file_name);

            if input.is_cut {
                if src_path == direct_dest {
                    continue;
                }
                let final_dest = if direct_dest.exists() {
                    get_non_conflicting_dest(&direct_dest)
                } else {
                    direct_dest
                };

                if std::fs::rename(&src_path, &final_dest).is_err() {
                    if is_dir {
                        copy_dir_all(&src_path, &final_dest)?;
                        let _ = std::fs::remove_dir_all(&src_path);
                    } else {
                        std::fs::copy(&src_path, &final_dest)?;
                        let _ = std::fs::remove_file(&src_path);
                    }
                }

                let rel = final_dest
                    .strip_prefix(&repo_base)
                    .map(|r| r.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| {
                        let name = final_dest
                            .file_name()
                            .unwrap_or(&file_name)
                            .to_string_lossy();
                        if clean_target.is_empty() {
                            name.to_string()
                        } else {
                            format!("{}/{}", clean_target, name)
                        }
                    });
                affected_paths.push(rel);
            } else {
                let final_dest = get_non_conflicting_dest(&direct_dest);
                if is_dir {
                    copy_dir_all(&src_path, &final_dest)?;
                } else {
                    std::fs::copy(&src_path, &final_dest)?;
                }

                let rel = final_dest
                    .strip_prefix(&repo_base)
                    .map(|r| r.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| {
                        let name = final_dest
                            .file_name()
                            .unwrap_or(&file_name)
                            .to_string_lossy();
                        if clean_target.is_empty() {
                            name.to_string()
                        } else {
                            format!("{}/{}", clean_target, name)
                        }
                    });
                affected_paths.push(rel);
            }
        }

        Ok(CopyPathsResult { affected_paths })
    })
    .await
}

#[tauri::command]
pub async fn scan_project_tree(repo_path: String) -> CommandResult<Vec<gc::ProjectFileEntry>> {
    blocking(move || -> CommandResult<_> { Ok(gc::scan_project_tree(&repo_path)?) }).await
}

#[tauri::command]
pub async fn read_project_directory(
    repo_path: String,
    relative_path: Option<String>,
) -> CommandResult<Vec<gc::ProjectFileEntry>> {
    blocking(move || -> CommandResult<_> {
        Ok(gc::read_project_directory(
            &repo_path,
            relative_path.as_deref(),
        )?)
    })
    .await
}

#[tauri::command]
pub async fn watch_repo(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::state::AppState>,
    repo_path: String,
) -> CommandResult<()> {
    let mut watcher_guard = state.watcher.lock().unwrap();
    if let Some(ref current) = *watcher_guard {
        if current.repo_path() == repo_path {
            return Ok(());
        }
    }

    match crate::watcher::RepoWatcher::start(app, repo_path.clone()) {
        Ok(w) => {
            *watcher_guard = Some(w);
        }
        Err(e) => {
            tracing::warn!(target: "watcher", "Failed to start watcher on {}: {:#}", repo_path, e);
            *watcher_guard = None;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn unwatch_repo(
    state: tauri::State<'_, crate::state::AppState>,
    repo_path: Option<String>,
) -> CommandResult<()> {
    let mut watcher_guard = state.watcher.lock().unwrap();
    if let Some(target) = repo_path {
        if let Some(ref current) = *watcher_guard {
            if current.repo_path() == target {
                *watcher_guard = None;
            }
        }
    } else {
        *watcher_guard = None;
    }
    Ok(())
}

#[tauri::command]
pub async fn search_project(
    input: gc::SearchProjectInput,
) -> CommandResult<gc::SearchProjectResult> {
    blocking(move || -> CommandResult<_> { Ok(gc::search_in_project(input)?) }).await
}

#[tauri::command]
pub async fn replace_project(input: gc::ReplaceProjectInput) -> CommandResult<gc::ReplaceResult> {
    blocking(move || -> CommandResult<_> { Ok(gc::replace_in_project(input)?) }).await
}

#[tauri::command]
pub async fn replace_single_match(input: gc::ReplaceSingleMatchInput) -> CommandResult<bool> {
    blocking(move || -> CommandResult<_> { Ok(gc::replace_single_match(input)?) }).await
}

#[tauri::command]
pub async fn preview_replace(
    input: gc::PreviewReplaceInput,
) -> CommandResult<gc::PreviewReplaceResult> {
    blocking(move || -> CommandResult<_> { Ok(gc::preview_replace_file(input)?) }).await
}
