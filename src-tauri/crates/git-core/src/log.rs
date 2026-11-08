//! Commit log walker. Exposes a paginated commit history for the UI.

use crate::{GitResult, RepoHandle};
use chrono::{DateTime, TimeZone, Utc};
use git2::Oid;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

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
    /// True if this commit is the exact local HEAD commit.
    #[serde(default)]
    pub is_head: bool,
    /// True when this commit exists on the remote-tracking branch (or other
    /// non-HEAD ref) and has NOT been pulled/merged into local HEAD yet.
    #[serde(default)]
    pub is_unpulled: bool,
    /// True when this commit is in local HEAD and has NOT been pushed to the
    /// remote-tracking branch yet.
    #[serde(default)]
    pub is_unpushed: bool,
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
    /// both the start point (HEAD or `branch`) and its corresponding remote
    /// tracking branch (`origin/<branch>`) are walked so fetched remote
    /// commits are always visible.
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

/// Resolve both the local HEAD OID and the remote-tracking OID for the active branch
/// (either configured upstream or `refs/remotes/origin/<branch>`).
fn resolve_head_and_remote_oids(r: &git2::Repository) -> (Option<Oid>, Option<Oid>) {
    let head = match r.head() {
        Ok(h) => h,
        Err(_) => return (None, None),
    };
    let head_oid = head.target();
    let branch_name = if head.is_branch() {
        head.shorthand().map(|s| s.to_string())
    } else {
        None
    };

    let remote_oid = branch_name.as_deref().and_then(|name| {
        // 1. Try configured upstream first
        if let Ok(local_branch) = r.find_branch(name, git2::BranchType::Local) {
            if let Ok(up) = local_branch.upstream() {
                if let Some(target) = up.get().target() {
                    return Some(target);
                }
            }
        }
        // 2. Fall back to origin/<branch>
        let remote_ref = format!("refs/remotes/origin/{name}");
        r.revparse_single(&remote_ref)
            .ok()
            .and_then(|obj| obj.peel_to_commit().ok())
            .map(|c| c.id())
    });

    (head_oid, remote_oid)
}

/// Decorate each commit with the list of refs that point to it. Called once
/// after walking so we only inspect refs for commits that survived the
/// skip/limit window.
fn decorate_refs(r: &git2::Repository, commits: &mut [CommitInfo]) -> GitResult<()> {
    if commits.is_empty() {
        return Ok(());
    }
    let mut ref_map: std::collections::HashMap<git2::Oid, Vec<String>> =
        std::collections::HashMap::new();

    if let Ok(iter) = r.branches(Some(git2::BranchType::Local)) {
        for b in iter.flatten() {
            if let Some(target) = b.0.get().target() {
                if let Ok(Some(name)) = b.0.name() {
                    ref_map.entry(target).or_default().push(name.to_string());
                }
            }
        }
    }
    if let Ok(iter) = r.branches(Some(git2::BranchType::Remote)) {
        for b in iter.flatten() {
            if let Some(target) = b.0.get().target() {
                if let Ok(Some(name)) = b.0.name() {
                    if name.ends_with("/HEAD") {
                        continue;
                    }
                    ref_map.entry(target).or_default().push(name.to_string());
                }
            }
        }
    }
    if let Ok(tag_names) = r.tag_names(Some("*")) {
        for name in tag_names.iter().flatten() {
            if let Ok(reference) = r.resolve_reference_from_short_name(name) {
                if let Ok(commit) = reference.peel_to_commit() {
                    ref_map
                        .entry(commit.id())
                        .or_default()
                        .push(name.to_string());
                }
            }
        }
    }

    for c in commits.iter_mut() {
        if let Ok(oid) = git2::Oid::from_str(&c.id) {
            if let Some(labels) = ref_map.get_mut(&oid) {
                labels.sort();
                labels.dedup();
                c.refs = labels.clone();
            }
        }
    }
    Ok(())
}

pub fn log(repo: &RepoHandle, opts: LogOptions) -> GitResult<CommitLog> {
    repo.with(|r| {
        let mut walker = r.revwalk()?;
        walker.set_sorting(git2::Sort::TOPOLOGICAL | git2::Sort::TIME)?;

        let (head_oid, remote_oid) = resolve_head_and_remote_oids(r);

        // Resolve start point:
        // - Some("__HEAD_LOCAL__"): only local HEAD
        // - Some("__HEAD_REMOTE__"): only current branch's remote-tracking tip
        // - Some(branch_name): specific local or remote branch
        // - None: both local HEAD and its remote-tracking tip (Combined)
        let start_oid = match opts.branch.as_deref() {
            Some("__HEAD_LOCAL__") => head_oid,
            Some("__HEAD_REMOTE__") => remote_oid,
            Some(branch_name) => {
                if let Ok(b) = r.find_branch(branch_name, git2::BranchType::Remote) {
                    b.get().target()
                } else if let Ok(b) = r.find_branch(branch_name, git2::BranchType::Local) {
                    b.get().target()
                } else {
                    r.revparse_single(branch_name)
                        .ok()
                        .and_then(|o| o.peel_to_commit().ok())
                        .map(|c| c.id())
                }
            }
            None => head_oid.or(remote_oid),
        };
        let Some(oid) = start_oid else {
            return Ok(CommitLog {
                commits: vec![],
                total: 0,
                has_more: false,
            });
        };

        walker.push(oid)?;

        // When walking in Combined mode (branch == None), also push its remote
        // tracking branch (e.g. origin/main) so commits fetched via `git fetch`
        // that are ahead of local HEAD immediately appear in the graph.
        if opts.branch.is_none() {
            if let Some(rem) = remote_oid {
                if Some(rem) != start_oid {
                    walker.push(rem).ok();
                }
            }
        }

        // IntelliJ-style "Show all branches": push every local + remote tip
        // so the walker interleaves them.
        if opts.all_refs {
            if let Ok(iter) = r.branches(Some(git2::BranchType::Local)) {
                for b in iter.flatten() {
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

        // Precompute unpulled (head..remote) and unpushed (remote..head) commits
        // once before iterating. This avoids running graph_descendant_of (a full
        // revwalk) twice for every single commit in the loop.
        let mut unpulled_set = HashSet::new();
        let mut unpushed_set = HashSet::new();
        if let (Some(h), Some(rem)) = (head_oid, remote_oid) {
            if h != rem {
                // Commits in remote tracking branch not yet merged into HEAD
                if let Ok(mut w) = r.revwalk() {
                    w.set_sorting(git2::Sort::TOPOLOGICAL).ok();
                    if w.push(rem).is_ok() && w.hide(h).is_ok() {
                        for oid in w.flatten() {
                            unpulled_set.insert(oid);
                        }
                    }
                }
                // Commits in local HEAD not yet pushed to remote
                if let Ok(mut w) = r.revwalk() {
                    w.set_sorting(git2::Sort::TOPOLOGICAL).ok();
                    if w.push(h).is_ok() && w.hide(rem).is_ok() {
                        for oid in w.flatten() {
                            unpushed_set.insert(oid);
                        }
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

            let is_head = head_oid == Some(oid);
            let is_unpulled = unpulled_set.contains(&oid);
            let is_unpushed = unpushed_set.contains(&oid);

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
                is_head,
                is_unpulled,
                is_unpushed,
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
