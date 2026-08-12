//! Commit log walker. Exposes a paginated commit history for the UI.

use crate::{GitResult, RepoHandle};
use chrono::{DateTime, TimeZone, Utc};
use git2::Oid;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitInfo {
    pub id: String,
    pub short_id: String,
    pub author_name: String,
    pub author_email: String,
    pub timestamp: i64,
    pub summary: String,
    pub body: Option<String>,
    pub parent_ids: Vec<String>,
    /// Names of branches / tags pointing to this commit (only populated
    /// when `all_refs` was requested or when the start point was a single
    /// ref). Empty otherwise.
    pub refs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitLog {
    pub commits: Vec<CommitInfo>,
    pub total: usize,
    pub has_more: bool,
}

pub struct LogOptions {
    pub limit: usize,
    pub skip: usize,
    pub branch: Option<String>,
    /// Walk all reachable refs (local + remote branches + tags). When false,
    /// only the start point (HEAD or `branch`) is walked. IntelliJ's
    /// "Show all branches" toggle.
    pub all_refs: bool,
}

impl Default for LogOptions {
    fn default() -> Self {
        Self {
            limit: 100,
            skip: 0,
            branch: None,
            all_refs: false,
        }
    }
}

/// Decorate each commit with the list of refs that point to it. Called once
/// after walking so we only inspect refs for commits that survived the
/// skip/limit window.
#[allow(clippy::ptr_arg)]
fn decorate_refs(r: &git2::Repository, commits: &mut Vec<CommitInfo>) -> GitResult<()> {
    if commits.is_empty() {
        return Ok(());
    }
    let mut branches: Vec<(String, git2::Oid)> = Vec::new();
    if let Ok(iter) = r.branches(Some(git2::BranchType::Local)) {
        for b in iter.flatten() {
            // `b.0` is the Branch; `b.1` is BranchType. `branch.name()`
            // returns `Option<Result<&str>>` — flatten to `Option<String>`.
            let name = b.0.name().ok().flatten().map(str::to_string);
            if let Some(target) = b.0.get().target() {
                if let Some(name) = name {
                    branches.push((name, target));
                }
            }
        }
    }
    if let Ok(iter) = r.branches(Some(git2::BranchType::Remote)) {
        for b in iter.flatten() {
            let name = b.0.name().ok().flatten().map(str::to_string);
            if let Some(target) = b.0.get().target() {
                if let Some(name) = name {
                    branches.push((name, target));
                }
            }
        }
    }
    let tags: Vec<(String, git2::Oid)> = r
        .tag_names(Some("*"))?
        .iter()
        .filter_map(|name| {
            name.and_then(|n| {
                r.resolve_reference_from_short_name(n)
                    .ok()
                    .and_then(|r| r.peel_to_commit().ok())
                    .map(|c| (n.to_string(), c.id()))
            })
        })
        .collect();
    for c in commits.iter_mut() {
        let oid = git2::Oid::from_str(&c.id).ok();
        let Some(oid) = oid else { continue };
        let mut labels: Vec<String> = branches
            .iter()
            .filter(|(_, target)| *target == oid)
            .map(|(n, _)| n.to_string())
            .collect();
        for (n, target) in tags.iter() {
            if *target == oid {
                labels.push(n.to_string());
            }
        }
        labels.sort();
        labels.dedup();
        c.refs = labels;
    }
    Ok(())
}

pub fn log(repo: &RepoHandle, opts: LogOptions) -> GitResult<CommitLog> {
    repo.with(|r| {
        let mut walker = r.revwalk()?;

        // Resolve start point: HEAD (or named branch) -> set as hide for HEAD
        // We want to walk from HEAD by default unless a branch is supplied.
        let start_oid = if let Some(ref branch_name) = opts.branch {
            // Try as local branch first, then remote-tracking.
            if let Ok(b) = r.find_branch(branch_name, git2::BranchType::Local) {
                b.get().target()
            } else if let Ok(b) = r.find_branch(branch_name, git2::BranchType::Remote) {
                b.get().target()
            } else {
                Some(r.revparse_single(branch_name.as_str())?.id())
            }
        } else {
            // An empty repo (freshly `init`-ed, no commits yet) has HEAD
            // pointing to an unborn branch. libgit2 surfaces that as
            // `UnbornBranch`; for a log query the right answer is simply
            // "no commits" — return an empty log instead of letting the
            // error propagate into a confusing "not a git repository"
            // toast (the misleading string from libgit2 is
            // `reference 'refs/heads/main' not found`).
            match r.head() {
                Ok(h) => h.target(),
                Err(e) if e.code() == git2::ErrorCode::UnbornBranch => None,
                Err(e) => return Err(e.into()),
            }
        };
        let Some(oid) = start_oid else {
            return Ok(CommitLog {
                commits: vec![],
                total: 0,
                has_more: false,
            });
        };

        walker.push(oid)?;

        // IntelliJ-style "Show all branches": push every local + remote tip
        // so the walker interleaves them. HEAD stays the highest priority.
        if opts.all_refs {
            if let Ok(iter) = r.branches(Some(git2::BranchType::Local)) {
                for b in iter.flatten() {
                    // Skip the branch we already pushed via start_oid.
                    if let Ok(Some(name)) = b.0.name() {
                        if opts.branch.as_deref() == Some(name) {
                            continue;
                        }
                    }
                    if let Some(target) = b.0.get().target() {
                        walker.push(target).ok();
                    }
                }
            }
            if let Ok(iter) = r.branches(Some(git2::BranchType::Remote)) {
                for b in iter.flatten() {
                    if let Some(target) = b.0.get().target() {
                        walker.push(target).ok();
                    }
                }
            }
        }

        let mut commits = Vec::with_capacity(opts.limit);
        let mut total = 0;
        let mut idx = 0;

        #[allow(clippy::while_let_on_iterator)]
        while let Some(oid_res) = walker.next() {
            let oid = oid_res?;
            if idx < opts.skip {
                idx += 1;
                continue;
            }
            if commits.len() >= opts.limit {
                break;
            }
            idx += 1;
            total += 1;

            let commit = r.find_commit(oid)?;
            let author = commit.author();
            let ts = commit.time();
            let dt: DateTime<Utc> = Utc
                .timestamp_opt(ts.seconds(), 0)
                .single()
                .unwrap_or_else(Utc::now);

            // git2 0.19 has no `message_body`; split the full message at
            // the first blank line.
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

            commits.push(CommitInfo {
                id: oid.to_string(),
                short_id: oid_to_short(&oid),
                author_name: author.name().unwrap_or("").to_string(),
                author_email: author.email().unwrap_or("").to_string(),
                timestamp: dt.timestamp(),
                summary: commit.summary().unwrap_or("").to_string(),
                body,
                parent_ids: commit.parent_ids().map(|p| p.to_string()).collect(),
                refs: Vec::new(),
            });
        }

        let has_more = walker.next().is_some();

        // Decorate surviving commits with their ref labels (branch / tag
        // names). Cheap because we only inspect refs once.
        decorate_refs(r, &mut commits)?;

        Ok(CommitLog {
            commits,
            total,
            has_more,
        })
    })
}

fn oid_to_short(oid: &Oid) -> String {
    oid.to_string().chars().take(7).collect()
}
