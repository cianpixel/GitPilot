//! Branch operations: query, create, delete, rename, switch.

use crate::{GitError, GitResult, RepoHandle};
use git2::{build::CheckoutBuilder, BranchType};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Default)]
pub struct BranchInfo {
    pub name: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// Number of commits ahead of the default remote branch (origin/{branch})
    pub unpushed: u32,
    /// Number of commits behind the default remote branch (origin/{branch})
    pub unpulled: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct BranchSummary {
    pub name: String,
    pub is_local: bool,
    pub is_current: bool,
    pub oid: Option<String>,
    pub upstream: Option<String>,
}

pub fn current(repo: &RepoHandle) -> GitResult<BranchInfo> {
    repo.with(|r| {
        let head = match r.head() {
            Ok(h) => h,
            Err(e) if e.code() == git2::ErrorCode::UnbornBranch => {
                return Ok(BranchInfo::default());
            }
            Err(e) => return Err(e.into()),
        };

        let name = if head.is_branch() {
            head.shorthand().map(|s| s.to_string())
        } else {
            None
        };

        let upstream = name.as_deref().and_then(|n| resolve_upstream(r, n));

        let mut upstream_counts = None;
        let (ahead, behind) = match (head.target(), upstream.as_deref()) {
            (Some(local), Some(upstream_ref)) => {
                let upstream_oid = r
                    .revparse_single(upstream_ref)
                    .ok()
                    .and_then(|o| o.peel(git2::ObjectType::Commit).ok())
                    .map(|o| o.id());
                match upstream_oid {
                    Some(upstream_oid) => {
                        let counts = r
                            .graph_ahead_behind(local, upstream_oid)
                            .map(|(a, b)| (a as u32, b as u32))
                            .unwrap_or((0, 0));
                        upstream_counts = Some((upstream_oid, counts));
                        counts
                    }
                    None => (0, 0),
                }
            }
            _ => (0, 0),
        };

        // Also calculate unpushed/unpulled by comparing with origin/{branch}
        // This works even when upstream is not explicitly set
        let (unpushed, unpulled) = match (head.target(), name.as_deref()) {
            (Some(local), Some(branch_name)) => {
                // Try to find origin/{branch_name}
                let remote_ref = format!("refs/remotes/origin/{branch_name}");
                match r.revparse_single(&remote_ref) {
                    Ok(remote_obj) => {
                        let remote_oid = remote_obj
                            .peel(git2::ObjectType::Commit)
                            .ok()
                            .map(|o| o.id());
                        match remote_oid {
                            Some(remote_oid) => match upstream_counts {
                                Some((upstream_oid, counts)) if upstream_oid == remote_oid => {
                                    counts
                                }
                                _ => r
                                    .graph_ahead_behind(local, remote_oid)
                                    .map(|(a, b)| (a as u32, b as u32))
                                    .unwrap_or((0, 0)),
                            },
                            None => (0, 0),
                        }
                    }
                    Err(_) => {
                        // Remote branch does not exist yet. Count all local commits on HEAD.
                        let mut count = 0u32;
                        if let Ok(mut walk) = r.revwalk() {
                            if walk.push(local).is_ok() {
                                count = walk.count() as u32;
                            }
                        }
                        (if count > 0 { count } else { 1 }, 0)
                    }
                }
            }
            _ => (0, 0),
        };

        let final_ahead = if ahead == 0 && upstream.is_none() {
            unpushed
        } else {
            ahead
        };

        Ok(BranchInfo {
            name,
            upstream,
            ahead: final_ahead,
            behind,
            unpushed,
            unpulled,
        })
    })
}

pub fn list(repo: &RepoHandle) -> GitResult<Vec<BranchSummary>> {
    repo.with(|r| {
        let head_name: Option<String> = r
            .head()
            .ok()
            .and_then(|h| h.shorthand().map(|s| s.to_string()));

        let mut out = Vec::new();

        let iter = r.branches(Some(BranchType::Local))?;
        for item in iter {
            let (branch, _flag) = item?;
            let name = branch
                .name()
                .ok()
                .flatten()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let oid = branch.get().target().map(|o| o.to_string());
            let is_current = head_name.as_deref() == Some(&name);

            let upstream = resolve_upstream(r, &name);

            out.push(BranchSummary {
                name,
                is_local: true,
                is_current,
                oid,
                upstream,
            });
        }

        let iter = r.branches(Some(BranchType::Remote))?;
        for item in iter {
            let (branch, _flag) = item?;
            let full = branch.name()?.unwrap_or_default();
            if full.ends_with("/HEAD") {
                continue;
            }
            let name = full
                .strip_prefix("remotes/")
                .or_else(|| full.strip_prefix("remotes/"))
                .unwrap_or(full)
                .to_string();
            let oid = branch.get().target().map(|o| o.to_string());
            // Upstream is a local-branch setting. Looking it up for every remote
            // ref repeatedly opens Git config in repositories with thousands of refs.
            out.push(BranchSummary {
                name,
                is_local: false,
                is_current: false,
                oid,
                upstream: None,
            });
        }

        Ok(out)
    })
}

fn resolve_upstream(r: &git2::Repository, branch_name: &str) -> Option<String> {
    r.branch_upstream_name(&format!("refs/heads/{branch_name}"))
        .ok()
        .map(|buf| String::from_utf8_lossy(&buf).into_owned())
        .or_else(|| {
            let cfg = r.config().ok()?;
            let merge = cfg
                .get_string(&format!("branch.{branch_name}.merge"))
                .ok()?;
            let remote = cfg
                .get_string(&format!("branch.{branch_name}.remote"))
                .ok()?;
            let short = merge.strip_prefix("refs/heads/").unwrap_or(&merge);
            Some(format!("refs/remotes/{remote}/{short}"))
        })
}

#[derive(Debug, Deserialize)]
pub struct CreateBranchInput {
    pub repo_path: String,
    pub name: String,
    pub start_point: Option<String>,
    pub set_upstream: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BranchMutationResult {
    pub name: String,
    pub oid: String,
}

pub fn create(repo: &RepoHandle, input: CreateBranchInput) -> GitResult<BranchMutationResult> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(GitError::Invalid("branch name cannot be empty".into()));
    }
    if name.contains(' ')
        || name.contains('~')
        || name.contains('^')
        || name.starts_with('/')
        || name.ends_with('/')
        || name.contains("..")
    {
        return Err(GitError::Invalid(format!("invalid branch name: '{name}'")));
    }

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let mut cmd = crate::silent_command("git");
        cmd.arg("branch").arg(name);
        if let Some(ref sp) = input.start_point {
            cmd.arg(sp);
        }
        cmd.current_dir(&workdir);

        if let Ok(out) = cmd.output() {
            if out.status.success() {
                if let Some(ref upstream) = input.set_upstream {
                    let _ = crate::silent_command("git")
                        .args(["branch", "--set-upstream-to", upstream, name])
                        .current_dir(&workdir)
                        .output();
                }
                if let Ok(Some(oid)) = repo.with(|r| {
                    Ok(r.find_branch(name, BranchType::Local)
                        .ok()
                        .and_then(|b| b.get().target().map(|t| t.to_string())))
                }) {
                    tracing::info!("[GitPilot BE] ✅ Branch created via Native Git CLI: {name}");
                    return Ok(BranchMutationResult {
                        name: name.to_string(),
                        oid,
                    });
                }
            }
        }
    }

    repo.with_mut(|r| {
        let commit = if let Some(ref sp) = input.start_point {
            r.revparse_single(sp)?.peel_to_commit()?
        } else {
            r.head()?.peel_to_commit()?
        };

        let mut branch = r.branch(name, &commit, false)?;
        let oid = branch.get().target().unwrap().to_string();

        if let Some(upstream) = input.set_upstream {
            branch.set_upstream(Some(&upstream))?;
        }

        Ok(BranchMutationResult {
            name: name.to_string(),
            oid,
        })
    })
}

#[derive(Debug, Deserialize)]
pub struct DeleteBranchInput {
    pub repo_path: String,
    pub name: String,
    #[serde(default)]
    pub is_remote: bool,
}

pub fn delete_branch(repo: &RepoHandle, input: DeleteBranchInput) -> GitResult<()> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(GitError::Invalid("branch name required".into()));
    }

    if input.is_remote {
        let parts: Vec<&str> = name.splitn(2, '/').collect();
        if parts.len() < 2 {
            return Err(GitError::Invalid(
                "remote branch must be in format <remote>/<branch>".into(),
            ));
        }
        let remote = parts[0];
        let branch = parts[1];
        if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
            let out = crate::silent_command("git")
                .args(["push", remote, "--delete", branch])
                .current_dir(&workdir)
                .output();
            if let Ok(out) = out {
                if out.status.success() {
                    tracing::info!(
                        "[GitPilot BE] ✅ Remote branch deleted via Native Git CLI: {name}"
                    );
                    return Ok(());
                } else {
                    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    return Err(GitError::Invalid(if err.is_empty() {
                        "Failed to delete remote branch".into()
                    } else {
                        err
                    }));
                }
            }
        }
        return Err(GitError::Invalid(
            "Failed to execute git push --delete".into(),
        ));
    }

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let out = crate::silent_command("git")
            .args(["branch", "-D", name])
            .current_dir(&workdir)
            .output();
        if let Ok(out) = out {
            if out.status.success() {
                tracing::info!("[GitPilot BE] ✅ Branch deleted via Native Git CLI: {name}");
                return Ok(());
            } else {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                if !err.is_empty() {
                    return Err(GitError::Invalid(err));
                }
            }
        }
    }

    repo.with_mut(|r| {
        let head_name: Option<String> = r
            .head()
            .ok()
            .and_then(|h| h.shorthand().map(|s| s.to_string()));
        if head_name.as_deref() == Some(name) {
            return Err(GitError::Invalid(
                "cannot delete the currently checked-out branch".into(),
            ));
        }

        let mut branch = r.find_branch(name, BranchType::Local)?;
        branch.delete()?;
        Ok(())
    })
}

#[derive(Debug, Deserialize)]
pub struct RenameBranchInput {
    pub repo_path: String,
    pub from: String,
    pub to: String,
}

pub fn rename_branch(repo: &RepoHandle, input: RenameBranchInput) -> GitResult<String> {
    let from = input.from.trim();
    let to = input.to.trim();
    if to.is_empty() {
        return Err(GitError::Invalid("new branch name cannot be empty".into()));
    }

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let out = crate::silent_command("git")
            .args(["branch", "-m", from, to])
            .current_dir(&workdir)
            .output();
        if let Ok(out) = out {
            if out.status.success() {
                tracing::info!(
                    "[GitPilot BE] ✅ Branch renamed via Native Git CLI: {from} -> {to}"
                );
                return Ok(to.to_string());
            } else {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                if !err.is_empty() {
                    return Err(GitError::Invalid(err));
                }
            }
        }
    }

    repo.with_mut(|r| {
        let mut branch = r.find_branch(from, BranchType::Local)?;
        let new_branch = branch.rename(to, false)?;
        let name_str = new_branch.name()?.unwrap_or(to);
        Ok(name_str.to_string())
    })
}

#[derive(Debug, Deserialize)]
pub struct SwitchBranchInput {
    pub repo_path: String,
    pub target: String,
    #[serde(default)]
    pub create: bool,
    #[serde(default)]
    pub force: bool,
}

pub fn switch_branch(repo: &RepoHandle, input: SwitchBranchInput) -> GitResult<()> {
    let target = input.target.trim();
    if target.is_empty() {
        return Err(GitError::Invalid("branch name cannot be empty".into()));
    }

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let mut cmd = crate::silent_command("git");
        if input.create {
            cmd.args(["checkout", "-b", target]);
        } else {
            cmd.args(["checkout", target]);
        }
        if input.force {
            cmd.arg("-f");
        }
        cmd.current_dir(&workdir);

        if let Ok(out) = cmd.output() {
            if out.status.success() {
                tracing::info!("[GitPilot BE] ✅ Branch switched via Native Git CLI: {target}");
                return Ok(());
            } else {
                let err_msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
                if !err_msg.is_empty() {
                    tracing::warn!("[GitPilot BE] ⚠️ Git checkout failed: {err_msg}");
                    return Err(GitError::Invalid(err_msg));
                }
            }
        }
    }

    repo.with_mut(|r| {
        let is_branch = r.find_branch(target, BranchType::Local).is_ok();

        if !is_branch && !input.create {
            return Err(GitError::Invalid(format!(
                "branch '{target}' does not exist",
            )));
        }

        let mut checkout = CheckoutBuilder::new();
        if input.force {
            checkout.force();
        }

        if input.create && !is_branch {
            let commit = if let Ok(rev) = r.revparse_single(target) {
                rev.peel_to_commit().ok()
            } else {
                r.head().ok().and_then(|h| h.peel_to_commit().ok())
            }
            .ok_or_else(|| GitError::Invalid(format!("cannot resolve '{target}'")))?;

            let branch = r.branch(target, &commit, false)?;
            let refname = format!("refs/heads/{target}");
            r.set_head(&refname)?;
            r.checkout_head(Some(&mut checkout))?;
            branch.get();
        } else if is_branch {
            let refname = format!("refs/heads/{target}");
            r.set_head(&refname)?;
            r.checkout_head(Some(&mut checkout))?;
        }

        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn commit(repo: &git2::Repository) -> git2::Oid {
        let mut index = repo.index().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let signature = git2::Signature::now("Test", "test@example.com").unwrap();
        let parent = repo.head().ok().map(|head| head.peel_to_commit().unwrap());
        let parents: Vec<_> = parent.iter().collect();
        repo.commit(
            Some("HEAD"),
            &signature,
            &signature,
            "test",
            &tree,
            &parents,
        )
        .unwrap()
    }

    #[test]
    fn current_preserves_counts_for_shared_and_different_upstream_tips() {
        let dir = tempfile::TempDir::new().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        repo.set_head("refs/heads/main").unwrap();
        let first = commit(&repo);
        let second = commit(&repo);
        let third = commit(&repo);
        repo.reference("refs/heads/main", second, true, "test")
            .unwrap();
        repo.remote("origin", "https://example.com/repo.git")
            .unwrap();
        repo.reference("refs/remotes/origin/main", first, true, "test")
            .unwrap();
        repo.find_branch("main", BranchType::Local)
            .unwrap()
            .set_upstream(Some("origin/main"))
            .unwrap();
        let handle = RepoHandle::open(dir.path()).unwrap();

        let info = current(&handle).unwrap();
        assert_eq!((info.ahead, info.behind), (1, 0));
        assert_eq!((info.unpushed, info.unpulled), (1, 0));

        repo.remote("upstream", "https://example.com/other.git")
            .unwrap();
        repo.reference("refs/remotes/upstream/main", third, true, "test")
            .unwrap();
        repo.find_branch("main", BranchType::Local)
            .unwrap()
            .set_upstream(Some("upstream/main"))
            .unwrap();
        let info = current(&handle).unwrap();
        assert_eq!((info.ahead, info.behind), (0, 1));
        assert_eq!((info.unpushed, info.unpulled), (1, 0));
    }

    #[test]
    fn current_without_remote_keeps_unpushed_count() {
        let dir = tempfile::TempDir::new().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        repo.set_head("refs/heads/main").unwrap();
        commit(&repo);
        commit(&repo);
        let info = current(&RepoHandle::open(dir.path()).unwrap()).unwrap();
        assert_eq!((info.ahead, info.unpushed), (2, 2));
        assert_eq!((info.behind, info.unpulled), (0, 0));
    }

    #[test]
    fn list_preserves_local_upstream_with_many_remote_branches() {
        let dir = tempfile::TempDir::new().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        repo.set_head("refs/heads/main").unwrap();
        let oid = commit(&repo);
        repo.remote("origin", "https://example.com/repo.git")
            .unwrap();
        repo.reference("refs/remotes/origin/main", oid, true, "test")
            .unwrap();
        repo.reference_symbolic(
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
            true,
            "test",
        )
        .unwrap();
        repo.find_branch("main", BranchType::Local)
            .unwrap()
            .set_upstream(Some("origin/main"))
            .unwrap();
        for i in 0..1000 {
            repo.reference(
                &format!("refs/remotes/origin/feature-{i}"),
                oid,
                true,
                "test",
            )
            .unwrap();
        }

        let branches = list(&RepoHandle::open(dir.path()).unwrap()).unwrap();
        assert_eq!(branches.len(), 1002);
        let local = branches.iter().find(|b| b.is_local).unwrap();
        assert!(local.is_current);
        assert_eq!(local.upstream.as_deref(), Some("refs/remotes/origin/main"));
        assert!(branches
            .iter()
            .filter(|b| !b.is_local)
            .all(|b| b.upstream.is_none()));
        assert!(!branches.iter().any(|b| b.name.ends_with("/HEAD")));
    }
}
