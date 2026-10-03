use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebouncedEvent, Debouncer};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
pub struct RepoFsChangeEvent {
    pub repo_path: String,
    pub paths: Vec<String>,
}

pub struct RepoWatcher {
    repo_path: String,
    // Keep debouncer alive; dropping it stops the watcher thread
    _debouncer: Debouncer<RecommendedWatcher>,
    stopped: Arc<AtomicBool>,
}

impl RepoWatcher {
    pub fn start(app: AppHandle, repo_path: String) -> anyhow::Result<Self> {
        let watch_dir = PathBuf::from(&repo_path);
        if !watch_dir.exists() {
            anyhow::bail!("Repository directory does not exist: {}", repo_path);
        }

        let stopped = Arc::new(AtomicBool::new(false));
        let stopped_clone = stopped.clone();
        let repo_path_clone = repo_path.clone();
        let app_clone = app.clone();

        let mut debouncer = new_debouncer(
            Duration::from_millis(250),
            move |res: Result<Vec<DebouncedEvent>, _>| {
                if stopped_clone.load(Ordering::Relaxed) {
                    return;
                }

                if let Ok(events) = res {
                    if should_trigger_refresh(&events, &repo_path_clone) {
                        let base = Path::new(&repo_path_clone);
                        let changed_paths: Vec<String> = events
                            .iter()
                            .filter_map(|e| {
                                let rel = e.path.strip_prefix(base).ok()?;
                                Some(rel.to_string_lossy().replace('\\', "/"))
                            })
                            .collect();

                        tracing::debug!(
                            target: "watcher",
                            "FS changes detected in {}, emitting repo://fs-change ({} paths)",
                            repo_path_clone,
                            changed_paths.len()
                        );
                        let _ = app_clone.emit(
                            "repo://fs-change",
                            RepoFsChangeEvent {
                                repo_path: repo_path_clone.clone(),
                                paths: changed_paths,
                            },
                        );
                    }
                }
            },
        )?;

        debouncer
            .watcher()
            .watch(&watch_dir, RecursiveMode::Recursive)?;

        tracing::info!(target: "watcher", "Started native file watcher on {}", repo_path);

        Ok(Self {
            repo_path,
            _debouncer: debouncer,
            stopped,
        })
    }

    pub fn repo_path(&self) -> &str {
        &self.repo_path
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Relaxed);
    }
}

impl Drop for RepoWatcher {
    fn drop(&mut self) {
        self.stop();
        tracing::info!(
            target: "watcher",
            "Stopped native file watcher on {}",
            self.repo_path
        );
    }
}

/// Filter events to ignore internal Git database noise and build artifact churn
fn should_trigger_refresh(events: &[DebouncedEvent], repo_base: &str) -> bool {
    let base = Path::new(repo_base);

    for event in events {
        let path = &event.path;
        let rel_path = match path.strip_prefix(base) {
            Ok(p) => p,
            Err(_) => path.as_path(),
        };

        let path_str = rel_path.to_string_lossy().replace('\\', "/");
        let path_lower = path_str.to_lowercase();

        // Check if event is in .git directory
        if path_lower.starts_with(".git/") || path_lower == ".git" {
            // These specific files indicate branch / commit / remote changes:
            if path_lower.starts_with(".git/refs/")
                || path_lower == ".git/head"
                || path_lower == ".git/packed-refs"
                || path_lower.starts_with(".git/worktrees/")
                || path_lower == ".git/config"
            {
                return true;
            }
            // Ignore .git/index (updated automatically by git status / git diff reads), object database, logs, locks, hooks, etc.
            continue;
        }

        // Ignore common noisy build output & cache directories
        if is_ignored_directory(&path_lower) {
            continue;
        }

        // Any other file change in the workspace is relevant!
        return true;
    }

    false
}

fn is_ignored_directory(path: &str) -> bool {
    let noisy_patterns = [
        "node_modules/",
        "/node_modules/",
        "target/debug/",
        "target/release/",
        "target/tmp/",
        "/target/",
        "dist/",
        "/dist/",
        "build/",
        "/build/",
        ".next/",
        "/.next/",
        ".nuxt/",
        "/.nuxt/",
        ".turbo/",
        "/.turbo/",
        ".cache/",
        "/.cache/",
        ".idea/",
        "/.idea/",
        ".vscode/",
        "/.vscode/",
        ".ds_store",
        "thumbs.db",
        ".gitpilot",
    ];

    for pattern in noisy_patterns {
        if path.starts_with(pattern) || path.contains(pattern) {
            return true;
        }
    }

    false
}
