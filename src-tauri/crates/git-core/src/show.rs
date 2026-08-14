//! Single-commit inspector: stats + the diff this commit introduces.
//!
//! Mirrors what `git show <oid>` returns but exposes a typed payload so
//! the UI can render the diff via the same `FileDiff` component used
//! elsewhere in the app.

use crate::{diff, GitResult, RepoHandle};
use git2::ObjectType;
use serde::{Deserialize, Serialize};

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
}

pub fn show(repo: &RepoHandle, oid_str: &str) -> GitResult<CommitDetail> {
    let start_time = std::time::Instant::now();
    tracing::info!(
        "[GitPilot BE] 🚀 History show requested for OID: {}",
        oid_str
    );

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let output = crate::silent_command("git")
            .args([
                "diff-tree",
                "--no-commit-id",
                "--name-status",
                "-r",
                oid_str,
            ])
            .current_dir(&workdir)
            .output();

        if let Ok(out) = output {
            if out.status.success() {
                let stdout = String::from_utf8_lossy(&out.stdout);
                let mut files = Vec::new();

                for line in stdout.lines() {
                    let line = line.trim();
                    if line.is_empty() {
                        continue;
                    }
                    let parts: Vec<&str> = line.split('\t').collect();
                    if parts.len() >= 2 {
                        let status_code = parts[0];
                        let status = match status_code.chars().next() {
                            Some('A') => diff::DiffStatus::Added,
                            Some('D') => diff::DiffStatus::Deleted,
                            Some('R') => diff::DiffStatus::Renamed,
                            Some('C') => diff::DiffStatus::Copied,
                            _ => diff::DiffStatus::Modified,
                        };

                        let (path, old_path) =
                            if status == diff::DiffStatus::Renamed && parts.len() >= 3 {
                                (parts[2].to_string(), Some(parts[1].to_string()))
                            } else {
                                (parts[1].to_string(), None)
                            };

                        files.push(diff::FileDiff {
                            path,
                            old_path,
                            status,
                            hunks: Vec::new(),
                        });
                    }
                }

                if let Ok(detail) = repo.with(|r| {
                    let object = r.revparse_single(oid_str).map_err(|e| {
                        crate::GitError::Invalid(format!("rev-parse {oid_str}: {e}"))
                    })?;
                    let commit = object
                        .peel(ObjectType::Commit)
                        .map_err(|e| crate::GitError::Invalid(format!("not a commit: {e}")))?;

                    let commit = r.find_commit(commit.id())?;
                    let author = commit.author();
                    let committer = commit.committer();
                    let ts = commit.time();
                    let dt: chrono::DateTime<chrono::Utc> =
                        chrono::TimeZone::timestamp_opt(&chrono::Utc, ts.seconds(), 0)
                            .single()
                            .unwrap_or_else(chrono::Utc::now);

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

                    let mut refs: Vec<String> = Vec::new();
                    if let Ok(branches) = r.branches(Some(git2::BranchType::Local)) {
                        for b in branches.flatten() {
                            let name = b.0.name().ok().flatten().map(str::to_string);
                            if let (Some(name), Some(target)) = (name, b.0.get().target()) {
                                if target == commit.id() {
                                    refs.push(name);
                                }
                            }
                        }
                    }
                    if let Ok(branches) = r.branches(Some(git2::BranchType::Remote)) {
                        for b in branches.flatten() {
                            let name = b.0.name().ok().flatten().map(str::to_string);
                            if let (Some(name), Some(target)) = (name, b.0.get().target()) {
                                if target == commit.id() {
                                    refs.push(name);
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
                    })
                }) {
                    tracing::info!(
                        "[GitPilot BE] ✅ History show completed via Native Git CLI (git diff-tree): OID {} ({} files) in {:?}",
                        oid_str,
                        detail.files.len(),
                        start_time.elapsed()
                    );
                    return Ok(detail);
                }
            }
        }
    }

    repo.with(|r| {
        let object = r
            .revparse_single(oid_str)
            .map_err(|e| crate::GitError::Invalid(format!("rev-parse {oid_str}: {e}")))?;
        let commit = object
            .peel(ObjectType::Commit)
            .map_err(|e| crate::GitError::Invalid(format!("not a commit: {e}")))?;

        let commit = r.find_commit(commit.id())?;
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

        // Resolve refs pointing to this commit (local + remote branches, tags).
        let mut refs: Vec<String> = Vec::new();
        if let Ok(branches) = r.branches(Some(git2::BranchType::Local)) {
            for b in branches.flatten() {
                let name = b.0.name().ok().flatten().map(str::to_string);
                if let (Some(name), Some(target)) = (name, b.0.get().target()) {
                    if target == commit.id() {
                        refs.push(name);
                    }
                }
            }
        }
        if let Ok(branches) = r.branches(Some(git2::BranchType::Remote)) {
            for b in branches.flatten() {
                let name = b.0.name().ok().flatten().map(str::to_string);
                if let (Some(name), Some(target)) = (name, b.0.get().target()) {
                    if target == commit.id() {
                        refs.push(name);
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

        // Fast file diff list for commit detail inspector (without parsing millions of text diff lines)
        let files = diff::diff_commit_with_hunks(r, &commit, false)?;

        tracing::info!(
            "[GitPilot BE] ✅ History show completed via Libgit2 fallback: OID {} ({} files) in {:?}",
            commit.id(),
            files.len(),
            start_time.elapsed()
        );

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
        })
    })
}
