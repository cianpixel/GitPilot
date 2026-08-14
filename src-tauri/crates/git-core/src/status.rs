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
        let output = std::process::Command::new("git")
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
                        });
                    } else if index_char == '?' && wt_char == '?' {
                        untracked += 1;
                        entries.push(StatusEntry {
                            path,
                            status: FileStatus::Untracked,
                        });
                    } else {
                        if index_char != ' ' && index_char != '?' {
                            staged += 1;
                            entries.push(StatusEntry {
                                path: path.clone(),
                                status: FileStatus::Staged,
                            });
                        }
                        if wt_char != ' ' && wt_char != '?' {
                            unstaged += 1;
                            entries.push(StatusEntry {
                                path,
                                status: FileStatus::Unstaged,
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
            match status {
                FileStatus::Staged => staged += 1,
                FileStatus::Unstaged => unstaged += 1,
                FileStatus::Untracked => untracked += 1,
                FileStatus::Conflicted => {
                    staged += 1;
                    unstaged += 1;
                }
            }
            entries.push(StatusEntry { path, status });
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
}
