//! Single-commit inspector: stats + the diff this commit introduces.
//!
//! Mirrors what `git show <oid>` returns but exposes a typed payload so
//! the UI can render the diff via the same `FileDiff` component used
//! elsewhere in the app.

use crate::{diff, GitResult, RepoHandle};
use git2::ObjectType;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CommitStats {
    pub files_changed: usize,
    pub insertions: usize,
    pub deletions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitDetail {
    /// Full 40-char SHA.
    pub id: String,
    /// 7-char short SHA.
    pub short_id: String,
    pub author_name: String,
    pub author_email: String,
    /// Committer (may differ from author for cherry-picks / rebase).
    pub committer_name: String,
    pub committer_email: String,
    pub timestamp: i64,
    pub summary: String,
    pub body: Option<String>,
    pub parent_ids: Vec<String>,
    /// Branch / tag names that point to this commit (best effort).
    pub refs: Vec<String>,
    /// Diff that this commit introduces vs its first parent.
    pub files: Vec<diff::FileDiff>,
    /// Diff summary stats (files changed, insertions, deletions).
    #[serde(default)]
    pub stats: Option<CommitStats>,
}

fn parse_shortstat(s: &str) -> Option<CommitStats> {
    let mut files_changed = 0;
    let mut insertions = 0;
    let mut deletions = 0;
    for part in s.split(',') {
        let trimmed = part.trim();
        if trimmed.contains("file changed") || trimmed.contains("files changed") {
            if let Some(num_str) = trimmed.split_whitespace().next() {
                files_changed = num_str.parse().unwrap_or(0);
            }
        } else if trimmed.contains("insertion") {
            if let Some(num_str) = trimmed.split_whitespace().next() {
                insertions = num_str.parse().unwrap_or(0);
            }
        } else if trimmed.contains("deletion") {
            if let Some(num_str) = trimmed.split_whitespace().next() {
                deletions = num_str.parse().unwrap_or(0);
            }
        }
    }
    if files_changed > 0 || insertions > 0 || deletions > 0 {
        Some(CommitStats {
            files_changed,
            insertions,
            deletions,
        })
    } else {
        None
    }
}

pub fn show(repo: &RepoHandle, oid_str: &str) -> GitResult<CommitDetail> {
    let start_time = std::time::Instant::now();

    // Fast path: If git CLI is available
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let log_out = crate::silent_command("git")
            .args([
                "log",
                "-1",
                "--format=%H%x00%h%x00%an%x00%ae%x00%cn%x00%ce%x00%at%x00%s%x00%b%x00%P%x00%D",
                oid_str,
            ])
            .current_dir(&workdir)
            .output();

        let diff_out = crate::silent_command("git")
            .args([
                "diff-tree",
                "--no-commit-id",
                "--name-status",
                "-r",
                "-M",
                "--root",
                oid_str,
            ])
            .current_dir(&workdir)
            .output();

        if let (Ok(l_out), Ok(d_out)) = (log_out, diff_out) {
            if l_out.status.success() && d_out.status.success() {
                let log_str = String::from_utf8_lossy(&l_out.stdout);
                let parts: Vec<&str> = log_str.split('\0').collect();
                if parts.len() >= 10 {
                    let id = parts[0].trim().to_string();
                    let short_id = parts[1].trim().to_string();
                    let author_name = parts[2].to_string();
                    let author_email = parts[3].to_string();
                    let committer_name = parts[4].to_string();
                    let committer_email = parts[5].to_string();
                    let timestamp = parts[6].trim().parse::<i64>().unwrap_or(0);
                    let summary = parts[7].to_string();
                    let body_raw = parts[8].trim().to_string();
                    let body = if body_raw.is_empty() {
                        None
                    } else {
                        Some(body_raw)
                    };
                    let parent_ids: Vec<String> =
                        parts[9].split_whitespace().map(|s| s.to_string()).collect();

                    let raw_refs = if parts.len() > 10 {
                        parts[10].trim()
                    } else {
                        ""
                    };
                    let mut refs = Vec::new();
                    if !raw_refs.is_empty() {
                        for r in raw_refs.split(',') {
                            let trimmed = r.trim();
                            if !trimmed.is_empty() {
                                refs.push(trimmed.to_string());
                            }
                        }
                    }

                    // Parse changed files from diff-tree
                    let diff_str = String::from_utf8_lossy(&d_out.stdout);
                    let mut files = Vec::new();
                    for line in diff_str.lines() {
                        let line_parts: Vec<&str> = line.split('\t').collect();
                        if line_parts.len() >= 2 {
                            let status_char = line_parts[0].chars().next().unwrap_or('M');
                            let status = match status_char {
                                'A' => diff::DiffStatus::Added,
                                'D' => diff::DiffStatus::Deleted,
                                'R' => diff::DiffStatus::Renamed,
                                'C' => diff::DiffStatus::Copied,
                                _ => diff::DiffStatus::Modified,
                            };
                            let (path, old_path) = if status_char == 'R' || status_char == 'C' {
                                if line_parts.len() >= 3 {
                                    (line_parts[2].to_string(), Some(line_parts[1].to_string()))
                                } else {
                                    (line_parts[1].to_string(), None)
                                }
                            } else {
                                (line_parts[1].to_string(), None)
                            };
                            files.push(diff::FileDiff {
                                path,
                                old_path,
                                status,
                                hunks: Vec::new(),
                            });
                        }
                    }

                    // Parse stats from git show --shortstat
                    let stat_out = crate::silent_command("git")
                        .args(["show", "--shortstat", "--format=", oid_str])
                        .current_dir(&workdir)
                        .output();
                    let stats = stat_out.ok().and_then(|out| {
                        if out.status.success() {
                            parse_shortstat(&String::from_utf8_lossy(&out.stdout))
                        } else {
                            None
                        }
                    });

                    tracing::info!(
                        "[GitPilot BE] ✅ Commit detail (show) completed via Native Git CLI: {} ({} files) in {:?}",
                        id,
                        files.len(),
                        start_time.elapsed()
                    );

                    return Ok(CommitDetail {
                        id,
                        short_id,
                        author_name,
                        author_email,
                        committer_name,
                        committer_email,
                        timestamp,
                        summary,
                        body,
                        parent_ids,
                        refs,
                        files,
                        stats,
                    });
                }
            }
        }
    }

    repo.with(|r| {
        let object = r
            .revparse_single(oid_str)
            .map_err(|e| crate::GitError::Invalid(format!("rev-parse {oid_str}: {e}")))?;
        let commit_obj = object
            .peel(ObjectType::Commit)
            .map_err(|e| crate::GitError::Invalid(format!("not a commit: {e}")))?;

        let commit = r.find_commit(commit_obj.id())?;
        let author = commit.author();
        let committer = commit.committer();
        let ts = commit.time();
        let dt: chrono::DateTime<chrono::Utc> =
            chrono::TimeZone::timestamp_opt(&chrono::Utc, ts.seconds(), 0)
                .single()
                .unwrap_or_else(chrono::Utc::now);

        // Body: full message minus the summary, trimmed.
        let body = commit.message().and_then(|m| {
            let trimmed = m
                .trim_start_matches(commit.summary().unwrap_or(""))
                .trim_start();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        });

        // Fast file diff list for commit detail inspector (in-memory C diff)
        let files = diff::diff_commit_with_hunks(r, &commit, false)?;

        // Resolve refs pointing to this commit (local + remote branches, tags)
        let mut refs: Vec<String> = Vec::new();
        if let Ok(branches) = r.branches(Some(git2::BranchType::Local)) {
            for b in branches.flatten() {
                if let (Ok(Some(name)), Some(target)) = (b.0.name(), b.0.get().target()) {
                    if target == commit.id() {
                        refs.push(name.to_string());
                    }
                }
            }
        }
        if let Ok(branches) = r.branches(Some(git2::BranchType::Remote)) {
            for b in branches.flatten() {
                if let (Ok(Some(name)), Some(target)) = (b.0.name(), b.0.get().target()) {
                    if target == commit.id() {
                        refs.push(name.to_string());
                    }
                }
            }
        }
        if let Ok(tag_names) = r.tag_names(Some("*")) {
            for name in tag_names.iter().flatten() {
                if let Ok(reference) = r.resolve_reference_from_short_name(name) {
                    if let Ok(tag_commit) = reference.peel_to_commit() {
                        if tag_commit.id() == commit.id() {
                            refs.push(name.to_string());
                        }
                    }
                }
            }
        }
        refs.sort();
        refs.dedup();

        tracing::info!(
            "[GitPilot BE] ✅ History show completed: OID {} ({} files) in {:?}",
            commit.id(),
            files.len(),
            start_time.elapsed()
        );

        let stats = match commit.parent(0) {
            Ok(parent) => {
                let parent_tree = parent.tree().ok();
                let commit_tree = commit.tree().ok();
                r.diff_tree_to_tree(parent_tree.as_ref(), commit_tree.as_ref(), None)
                    .ok()
                    .and_then(|d| d.stats().ok())
            }
            Err(_) => {
                let commit_tree = commit.tree().ok();
                r.diff_tree_to_tree(None, commit_tree.as_ref(), None)
                    .ok()
                    .and_then(|d| d.stats().ok())
            }
        };
        let stats = stats.map(|s| CommitStats {
            files_changed: s.files_changed(),
            insertions: s.insertions(),
            deletions: s.deletions(),
        });

        Ok(CommitDetail {
            id: commit.id().to_string(),
            short_id: commit.id().to_string().chars().take(7).collect(),
            author_name: author.name().unwrap_or("").to_string(),
            author_email: author.email().unwrap_or("").to_string(),
            committer_name: committer.name().unwrap_or("").to_string(),
            committer_email: committer.email().unwrap_or("").to_string(),
            timestamp: dt.timestamp(),
            summary: commit.summary().unwrap_or("").to_string(),
            body,
            parent_ids: commit.parent_ids().map(|p| p.to_string()).collect(),
            refs,
            files,
            stats,
        })
    })
}
