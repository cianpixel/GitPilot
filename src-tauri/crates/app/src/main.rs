//! GitPilot — Tauri application entry point.
//!
//! Responsibilities of this file:
//!   * Configure logging (file + stderr).
//!   * Resolve the application data directory for SQLite.
//!   * Build the `tauri::Builder` and register all commands.
//!
//! Command implementations live in `commands.rs`; one file per feature area
//! to keep this entry point small.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod state;
mod watcher;

use state::AppState;
use tauri::Manager;
use tauri_plugin_window_state::{StateFlags, WindowExt};

fn main() {
    // Logging: human-readable for stderr, JSON only when explicitly asked.
    let env_filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info,gitpilot=debug"));
    tracing_subscriber::fmt()
        .with_env_filter(env_filter)
        .with_target(true)
        .init();

    #[cfg(target_os = "windows")]
    {
        let existing = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGS").unwrap_or_default();
        if !existing.contains("--disable-features") {
            let optimized = format!(
                "{} --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
                existing
            );
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGS", optimized.trim());
        }
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_drag::init())
        .setup(|app| {
            if let Some(main_win) = app.get_webview_window("main") {
                let _ = main_win.restore_state(StateFlags::all());
                let _ = main_win.show();
                let _ = main_win.set_focus();
            }
            // Tauri v2: `path()` returns a `PathResolver`.
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("app data dir should resolve");
            std::fs::create_dir_all(&data_dir).ok();
            let db_path = data_dir.join("gitpilot.sqlite3");
            let state = AppState::initialize(data_dir, db_path)?;
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::health::ping,
            commands::updates::check_app_update,
            commands::accounts::list_accounts,
            commands::accounts::add_account,
            commands::accounts::update_account,
            commands::accounts::set_default_account,
            commands::accounts::remove_account,
            commands::accounts::current_account,
            commands::accounts::touch_account,
            commands::repos::list_repos,
            commands::repos::add_repo,
            commands::repos::inspect_paths,
            commands::repos::remove_repo,
            commands::repos::remove_all_repos,
            commands::repos::scan_status,
            commands::repos::commit_log,
            commands::repos::diff,
            commands::repos::read_file_content,
            commands::repos::stage,
            commands::repos::unstage,
            commands::repos::stage_hunk,
            commands::repos::discard_changes,
            commands::repos::ignore_path,
            commands::repos::delete_files,
            commands::repos::open_in_file_manager,
            commands::repos::open_in_editor,
            commands::repos::commit,
            commands::repos::clone,
            commands::repos::clone_with_progress,
            commands::repos::check_clone_destination,
            commands::repos::cancel_clone,
            commands::repos::branch_info,
            commands::repos::git_identity,
            commands::repos::git_global_identity,
            commands::repos::git_set_identity,
            commands::repos::git_remotes,
            commands::repos::git_add_remote,
            commands::repos::git_remove_remote,
            commands::repos::git_set_remote_url,
            commands::repos::push,
            commands::repos::cancel_remote_operation,
            commands::repos::fetch,
            commands::repos::pull,
            commands::repos::reset,
            commands::repos::clean,
            commands::repos::stash_save,
            commands::repos::stash_list,
            commands::repos::stash_drop,
            commands::repos::stash_pop,
            commands::repos::stash_apply,
            commands::repos::stash_branch,
            commands::repos::stash_clear,
            commands::repos::stash_show,
            commands::repos::worktree_list,
            commands::repos::worktree_add,
            commands::repos::worktree_remove,
            commands::repos::worktree_lock,
            commands::repos::worktree_unlock,
            commands::repos::worktree_prune,
            commands::repos::branch_list,
            commands::repos::branch_create,
            commands::repos::branch_delete,
            commands::repos::branch_rename,
            commands::repos::branch_switch,
            commands::repos::set_repo_preferred_account,
            commands::repos::git_init,
            commands::repos::is_git_repo,
            commands::repos::is_git_cli_available,
            commands::repos::list_tags,
            commands::repos::create_tag,
            commands::repos::delete_tag,
            commands::repos::list_remote_tags,
            commands::repos::bump_project_version,
            commands::repos::save_file_content,
            commands::repos::create_file_or_dir,
            commands::repos::rename_project_path,
            commands::repos::copy_project_paths,
            commands::repos::scan_project_tree,
            commands::repos::read_project_directory,
            commands::repos::watch_repo,
            commands::repos::unwatch_repo,
            commands::repos::search_project,
            commands::repos::replace_project,
            commands::repos::replace_single_match,
            commands::repos::preview_replace,
            commands::history::git_show,
            commands::github_actions::github_actions_overview,
            commands::github_actions::github_actions_runs,
            commands::github_actions::github_actions_jobs,
            commands::github_actions::github_actions_logs,
            commands::github_actions::github_actions_mutate,
            commands::history::git_compare_to_head,
            commands::history::git_checkout_commit,
            commands::history::git_checkout_file,
            commands::history::git_cherry_pick,
            commands::history::git_revert,
            commands::history::git_reset_to,
            commands::git_identities::list_git_identities,
            commands::git_identities::upsert_git_identity,
            commands::git_identities::set_default_git_identity,
            commands::git_identities::delete_git_identity,
            commands::git_identities::touch_git_identity,
            commands::ai::ai_settings_list,
            commands::ai::ai_settings_set,
            commands::ai::ai_settings_set_active,
            commands::ai::ai_settings_delete,
            commands::ai::ai_has_api_key,
            commands::ai::generate_commit_message,
            commands::share::list_remote_repos,
            commands::share::create_remote_repo,
            commands::share::share_repo,
            commands::backup::export_backup_data,
            commands::backup::save_backup_to_file,
            commands::backup::read_backup_file,
            commands::backup::validate_backup_content,
            commands::backup::import_backup_data,
            commands::sftp::sftp_list_servers,
            commands::sftp::sftp_get_server,
            commands::sftp::sftp_upsert_server,
            commands::sftp::sftp_delete_server,
            commands::sftp::sftp_test_server,
            commands::sftp::sftp_list_profiles,
            commands::sftp::sftp_get_profile,
            commands::sftp::sftp_upsert_profile,
            commands::sftp::sftp_delete_profile,
            commands::sftp::sftp_test_connection,
            commands::sftp::sftp_list_remote,
            commands::sftp::sftp_compare_workspace,
            commands::sftp::sftp_compare_single_file,
            commands::sftp::sftp_upload_file,
            commands::sftp::sftp_upload_batch,
            commands::sftp::sftp_download_file,
            commands::sftp::sftp_download_batch,
            commands::sftp::sftp_cancel_transfer,
            commands::sftp::sftp_read_remote_file,
            commands::sftp::sftp_delete_remote,
            commands::sftp::sftp_create_remote_dir,
            commands::sftp::sftp_rename_remote,
            commands::sftp::sftp_copy_remote,
            commands::sftp::sftp_prepare_temp_download,
            commands::sftp::sftp_create_remote_file,
            commands::sftp::sftp_write_remote_file,
            commands::sftp::sftp_list_remote_with_profile,
            commands::sftp::sftp_detect_vscode_config,
            commands::clipboard::clipboard_set_files,
            commands::clipboard::clipboard_get_files,
            commands::clipboard::clipboard_has_files,
            commands::terminal::terminal_list_shells,
            commands::terminal::terminal_create,
            commands::terminal::terminal_create_ssh,
            commands::terminal::terminal_write,
            commands::terminal::terminal_resize,
            commands::terminal::terminal_kill,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
