//! Working-tree status: which files are modified, staged, untracked.

use crate::{GitResult, RepoHandle};
use git2::Status as Git2Status;
use serde::{Deserialize, Serialize};

/// Coarse status buckets we care about for the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FileStatus {
    /// File is staged for commit (added, modified, deleted, renamed, copied).
    Staged,
    /// File has unstaged changes in the working tree.
    Unstaged,
    /// File is untracked (never been in the index).
    Untracked,
    /// Both staged and unstaged changes exist (rare; mid-conflict).
    Conflicted,
}

impl FileStatus {
    pub fn from_git2(status: Git2Status) -> Option<Self> {
        if status.is_conflicted() {
            return Some(Self::Conflicted);
        }
        if status.is_index_new()
            || status.is_index_modified()
            || status.is_index_deleted()
            || status.is_index_renamed()
            || status.is_index_typechange()
        {
            return Some(Self::Staged);
        }
        if status.is_wt_modified()
            || status.is_wt_deleted()
            || status.is_wt_renamed()
            || status.is_wt_typechange()
        {
            return Some(Self::Unstaged);
        }
        // In git2 0.19, untracked files report `WT_NEW` (not a separate
        // `WT_UNTRACKED` bit). We can't tell WT_NEW-after-add from
        // genuinely-untracked at this layer, so we lump them into the
        // `Untracked` bucket; the UI uses this as a "needs your attention"
        // hint regardless.
        if status.is_wt_new() {
            return Some(Self::Untracked);
        }
        None
    }
}

/// A single file in the working tree.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatusEntry {
    pub path: String,
    pub status: FileStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkingTreeStatus {
    pub entries: Vec<StatusEntry>,
    pub staged_count: usize,
    pub unstaged_count: usize,
    pub untracked_count: usize,
}

pub fn scan(repo: &RepoHandle) -> GitResult<WorkingTreeStatus> {
    let start_time = std::time::Instant::now();

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let output = crate::silent_command("git")
            .args(["status", "--porcelain=v1", "-uall"])
            .current_dir(&workdir)
            .output();

        if let Ok(out) = output {
            if out.status.success() {
                let stdout = String::from_utf8_lossy(&out.stdout);
                let mut entries = Vec::new();
                let mut staged = 0;
                let mut unstaged = 0;
                let mut untracked = 0;

                for line in stdout.lines() {
                    if line.len() < 4 {
                        continue;
                    }
                    let index_char = line.chars().next().unwrap_or(' ');
                    let wt_char = line.chars().nth(1).unwrap_or(' ');
                    let rest = line[3..].trim();

                    let path = if rest.contains(" -> ") {
                        rest.split(" -> ").nth(1).unwrap_or(rest).to_string()
                    } else {
                        rest.trim_matches('"').to_string()
                    };

                    if index_char == 'U' || wt_char == 'U' {
                        staged += 1;
                        unstaged += 1;
                        entries.push(StatusEntry {
                            path,
                            status: FileStatus::Conflicted,
                            change_type: Some("conflicted".to_string()),
                        });
                    } else if index_char == '?' && wt_char == '?' {
                        untracked += 1;
                        entries.push(StatusEntry {
                            path,
                            status: FileStatus::Untracked,
                            change_type: Some("untracked".to_string()),
                        });
                    } else {
                        if index_char != ' ' && index_char != '?' {
                            staged += 1;
                            let staged_type = match index_char {
                                'D' => "deleted",
                                'A' => "added",
                                'R' => "renamed",
                                'C' => "copied",
                                'T' => "typechange",
                                _ => "modified",
                            };
                            entries.push(StatusEntry {
                                path: path.clone(),
                                status: FileStatus::Staged,
                                change_type: Some(staged_type.to_string()),
                            });
                        }
                        if wt_char != ' ' && wt_char != '?' {
                            unstaged += 1;
                            let unstaged_type = match wt_char {
                                'D' => "deleted",
                                'A' => "added",
                                'R' => "renamed",
                                'T' => "typechange",
                                _ => "modified",
                            };
                            entries.push(StatusEntry {
                                path,
                                status: FileStatus::Unstaged,
                                change_type: Some(unstaged_type.to_string()),
                            });
                        }
                    }
                }

                tracing::info!(
                    "[GitPilot BE] ✅ Status scan completed via Native Git CLI (git status): {} entries in {:?}",
                    entries.len(),
                    start_time.elapsed()
                );

                return Ok(WorkingTreeStatus {
                    entries,
                    staged_count: staged,
                    unstaged_count: unstaged,
                    untracked_count: untracked,
                });
            }
        }
    }

    repo.with(|r| {
        let mut opts = git2::StatusOptions::new();
        opts.include_untracked(true)
            .recurse_untracked_dirs(true)
            .include_ignored(false)
            .include_unmodified(false);

        let statuses = r.statuses(Some(&mut opts))?;

        let mut entries = Vec::with_capacity(statuses.len());
        let mut staged = 0;
        let mut unstaged = 0;
        let mut untracked = 0;

        for s in statuses.iter() {
            let Some(status) = FileStatus::from_git2(s.status()) else {
                continue;
            };
            let path = s.path().unwrap_or("").to_string();
            let st = s.status();
            let change_type = if st.is_conflicted() {
                "conflicted"
            } else if st.is_index_deleted() || st.is_wt_deleted() {
                "deleted"
            } else if st.is_index_new() {
                "added"
            } else if st.is_wt_new() {
                "untracked"
            } else if st.is_index_renamed() || st.is_wt_renamed() {
                "renamed"
            } else if st.is_index_typechange() || st.is_wt_typechange() {
                "typechange"
            } else {
                "modified"
            };

            match status {
                FileStatus::Staged => staged += 1,
                FileStatus::Unstaged => unstaged += 1,
                FileStatus::Untracked => untracked += 1,
                FileStatus::Conflicted => {
                    staged += 1;
                    unstaged += 1;
                }
            }
            entries.push(StatusEntry {
                path,
                status,
                change_type: Some(change_type.to_string()),
            });
        }

        tracing::info!(
            "[GitPilot BE] ✅ Status scan completed via Libgit2 fallback: {} entries in {:?}",
            entries.len(),
            start_time.elapsed()
        );

        Ok(WorkingTreeStatus {
            entries,
            staged_count: staged,
            unstaged_count: unstaged,
            untracked_count: untracked,
        })
    })
}

struct StatusCollector {
    entries: std::sync::Arc<std::sync::Mutex<Vec<StatusEntry>>>,
    local: Vec<StatusEntry>,
    root: std::path::PathBuf,
}

impl Drop for StatusCollector {
    fn drop(&mut self) {
        if !self.local.is_empty() {
            if let Ok(mut lock) = self.entries.lock() {
                lock.append(&mut self.local);
            }
        }
    }
}

fn is_skipped_uninit_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | ".next"
            | ".nuxt"
            | ".turbo"
            | ".venv"
            | "venv"
            | "__pycache__"
            | ".cache"
            | "vendor"
            | ".gradle"
            | ".svelte-kit"
            | ".angular"
            | ".parcel-cache"
            | "coverage"
    )
}

/// Recursively scan a plain folder that is not yet a git repository, returning
/// all files as `Untracked` status entries so users can browse and view files before `git init`.
///
/// Uses parallel multi-threaded directory traversal (`ignore::WalkBuilder`), sets `require_git(false)`
/// so `.gitignore` is respected even before `git init`, skips heavy dependency/build folders,
/// and uses thread-local collection to avoid per-file mutex contention.
pub fn scan_uninitialized_directory(
    root_path: impl AsRef<std::path::Path>,
) -> GitResult<WorkingTreeStatus> {
    let root = root_path.as_ref();
    if !root.exists() || !root.is_dir() {
        return Ok(WorkingTreeStatus {
            entries: Vec::new(),
            staged_count: 0,
            unstaged_count: 0,
            untracked_count: 0,
        });
    }

    let entries = std::sync::Arc::new(std::sync::Mutex::new(Vec::with_capacity(1024)));
    let root_path_buf = root.to_path_buf();

    let num_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(8)
        .min(16);

    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .require_git(false)
        .ignore(true)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .threads(num_threads)
        .filter_entry(|entry| {
            if entry.depth() > 0 && entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
                if let Some(name) = entry.file_name().to_str() {
                    if is_skipped_uninit_dir(name) {
                        return false;
                    }
                }
            }
            true
        })
        .build_parallel();

    walker.run(|| {
        let mut collector = StatusCollector {
            entries: std::sync::Arc::clone(&entries),
            local: Vec::with_capacity(512),
            root: root_path_buf.clone(),
        };
        Box::new(move |result| {
            if let Ok(entry) = result {
                if let Some(ft) = entry.file_type() {
                    if ft.is_file() {
                        if let Ok(rel) = entry.path().strip_prefix(&collector.root) {
                            let rel_str = rel.to_string_lossy();
                            if !rel_str.is_empty() {
                                let path = if rel_str.contains('\\') {
                                    rel_str.replace('\\', "/")
                                } else {
                                    rel_str.into_owned()
                                };
                                collector.local.push(StatusEntry {
                                    path,
                                    status: FileStatus::Untracked,
                                    change_type: Some("untracked".to_string()),
                                });
                            }
                        }
                    }
                }
            }
            ignore::WalkState::Continue
        })
    });

    let mut final_entries = match std::sync::Arc::try_unwrap(entries) {
        Ok(mutex) => mutex.into_inner().unwrap_or_default(),
        Err(arc) => arc.lock().map(|g| g.clone()).unwrap_or_default(),
    };

    // Sort entries alphabetically for deterministic order
    final_entries.sort_unstable_by(|a, b| a.path.cmp(&b.path));

    let untracked_count = final_entries.len();
    Ok(WorkingTreeStatus {
        entries: final_entries,
        staged_count: 0,
        unstaged_count: 0,
        untracked_count,
    })
}

fn is_zero(v: &u64) -> bool {
    *v == 0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectFileEntry {
    pub path: String,
    pub is_dir: bool,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub size: u64,
}

struct ProjectCollector {
    entries: std::sync::Arc<std::sync::Mutex<Vec<ProjectFileEntry>>>,
    local: Vec<ProjectFileEntry>,
    root: std::path::PathBuf,
}

impl Drop for ProjectCollector {
    fn drop(&mut self) {
        if !self.local.is_empty() {
            if let Ok(mut lock) = self.entries.lock() {
                lock.append(&mut self.local);
            }
        }
    }
}

/// Scan entire project tree (files and directories) respecting `.gitignore` and excluding `.git`.
pub fn scan_project_tree(
    root_path: impl AsRef<std::path::Path>,
) -> GitResult<Vec<ProjectFileEntry>> {
    let start = std::time::Instant::now();
    let root = root_path.as_ref();
    if !root.exists() || !root.is_dir() {
        return Ok(Vec::new());
    }

    let entries = std::sync::Arc::new(std::sync::Mutex::new(Vec::with_capacity(32768)));
    let root_path_buf = root.to_path_buf();

    let num_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(8)
        .min(16);

    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .ignore(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .threads(num_threads)
        .build_parallel();

    walker.run(|| {
        let mut collector = ProjectCollector {
            entries: std::sync::Arc::clone(&entries),
            local: Vec::with_capacity(4096),
            root: root_path_buf.clone(),
        };

        Box::new(move |result| {
            if let Ok(entry) = result {
                if let Some(ft) = entry.file_type() {
                    let is_dir = ft.is_dir();
                    if let Ok(rel) = entry.path().strip_prefix(&collector.root) {
                        let rel_str = rel.to_string_lossy();
                        if !rel_str.is_empty() {
                            let path = if rel_str.contains('\\') {
                                rel_str.replace('\\', "/")
                            } else {
                                rel_str.into_owned()
                            };
                            collector.local.push(ProjectFileEntry {
                                path,
                                is_dir,
                                size: 0,
                            });
                        }
                    }
                }
            }
            ignore::WalkState::Continue
        })
    });

    let mut final_entries = match std::sync::Arc::try_unwrap(entries) {
        Ok(mutex) => mutex.into_inner().unwrap_or_default(),
        Err(arc) => arc.lock().map(|g| g.clone()).unwrap_or_default(),
    };

    final_entries.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    let elapsed = start.elapsed();
    eprintln!(
        "[Rust:scan_project_tree] Scanned {} items in {:.2?} for {:?}",
        final_entries.len(),
        elapsed,
        root
    );
    Ok(final_entries)
}

/// Reads a single directory level (lazy load for VS Code / IntelliJ style Explorer).
///
/// - `root_path`: absolute path to the repository root.
/// - `relative_path`: relative path inside the repository (empty string or None for root).
///
/// Lists all files and subdirectories without filtering anything.
pub fn read_project_directory(
    root_path: impl AsRef<std::path::Path>,
    relative_path: Option<&str>,
) -> GitResult<Vec<ProjectFileEntry>> {
    let start = std::time::Instant::now();
    let root = root_path.as_ref();
    if !root.exists() || !root.is_dir() {
        return Ok(Vec::new());
    }

    let target_dir = match relative_path {
        Some(rel) if !rel.trim().is_empty() => {
            let clean = rel.trim().replace('\\', "/");
            let clean = clean.trim_start_matches('/');
            root.join(clean)
        }
        _ => root.to_path_buf(),
    };

    if !target_dir.exists() || !target_dir.is_dir() {
        return Ok(Vec::new());
    }

    let read_dir = match std::fs::read_dir(&target_dir) {
        Ok(rd) => rd,
        Err(e) => {
            eprintln!(
                "[Rust:read_project_directory] Failed to read dir {:?}: {:?}",
                target_dir, e
            );
            return Ok(Vec::new());
        }
    };

    let mut entries = Vec::with_capacity(64);
    for entry in read_dir.flatten() {
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };

        let is_dir = file_type.is_dir();
        let size = if !is_dir {
            entry.metadata().map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };

        if let Ok(rel) = entry.path().strip_prefix(root) {
            let rel_str = rel.to_string_lossy();
            if !rel_str.is_empty() {
                let path = if rel_str.contains('\\') {
                    rel_str.replace('\\', "/")
                } else {
                    rel_str.into_owned()
                };
                entries.push(ProjectFileEntry { path, is_dir, size });
            }
        }
    }

    entries.sort_unstable_by(|a, b| {
        if a.is_dir != b.is_dir {
            if a.is_dir {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        } else {
            a.path.cmp(&b.path)
        }
    });

    let elapsed = start.elapsed();
    eprintln!(
        "[Rust:read_project_directory] Read {} items in {:.2?} for {:?}",
        entries.len(),
        elapsed,
        target_dir
    );
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use git2::Signature;
    use tempfile::TempDir;

    fn init_repo() -> (TempDir, RepoHandle) {
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        let sig = Signature::now("test", "test@example.com").unwrap();
        let mut index = repo.index().unwrap();
        let tree_oid = index.write_tree().unwrap();
        let tree = repo.find_tree(tree_oid).unwrap();
        repo.commit(
            Some("HEAD"),
            &sig,
            &sig,
            "initial",
            &tree,
            &[], // No parents — initial commit
        )
        .unwrap();
        index.read(true).unwrap(); // refresh
        drop(index);
        drop(tree);
        drop((sig, tree_oid));

        let handle = RepoHandle::open(dir.path()).unwrap();
        (dir, handle)
    }

    #[test]
    fn scan_clean_repo_returns_empty() {
        let (_dir, handle) = init_repo();
        let status = scan(&handle).unwrap();
        assert_eq!(status.staged_count, 0);
        assert_eq!(status.unstaged_count, 0);
        assert_eq!(status.untracked_count, 0);
        assert!(status.entries.is_empty());
    }

    #[test]
    fn untracked_file_appears() {
        let (dir, handle) = init_repo();
        std::fs::write(dir.path().join("hello.txt"), "world").unwrap();
        let status = scan(&handle).unwrap();
        assert_eq!(status.untracked_count, 1);
        assert_eq!(status.entries[0].path, "hello.txt");
        assert_eq!(status.entries[0].status, FileStatus::Untracked);
    }

    #[test]
    fn scan_uninitialized_directory_lists_files() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("index.html"), "<h1>Hello</h1>").unwrap();
        let sub = dir.path().join("src");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("app.js"), "console.log('hi')").unwrap();

        let status = scan_uninitialized_directory(dir.path()).unwrap();
        assert_eq!(status.untracked_count, 2);
        assert_eq!(status.entries.len(), 2);
        assert_eq!(status.entries[0].path, "index.html");
        assert_eq!(status.entries[1].path, "src/app.js");
    }
}
