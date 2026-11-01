use crate::{GitError, GitResult, RepoHandle};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeInfo {
    pub path: String,
    pub head_oid: String,
    pub branch: Option<String>,
    pub is_detached: bool,
    pub is_locked: bool,
    pub lock_reason: Option<String>,
    pub is_prunable: bool,
    pub prune_reason: Option<String>,
    pub is_main: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AddWorktreeInput {
    pub repo_path: String,
    pub path: String,
    pub branch: Option<String>,
    pub new_branch: Option<String>,
    #[serde(default)]
    pub detach: bool,
    #[serde(default)]
    pub lock: bool,
    pub lock_reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RemoveWorktreeInput {
    pub repo_path: String,
    pub worktree_path: String,
    #[serde(default)]
    pub force: bool,
    #[serde(default)]
    pub delete_directory: bool,
    pub delete_branch: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LockWorktreeInput {
    pub repo_path: String,
    pub worktree_path: String,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UnlockWorktreeInput {
    pub repo_path: String,
    pub worktree_path: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PruneWorktreeInput {
    pub repo_path: String,
}

/// Parse the porcelain output of `git worktree list --porcelain`.
pub fn parse_worktree_porcelain(output: &str) -> Vec<WorktreeInfo> {
    let mut worktrees = Vec::new();
    let mut current_path: Option<String> = None;
    let mut current_head = String::new();
    let mut current_branch: Option<String> = None;
    let mut is_detached = false;
    let mut is_locked = false;
    let mut lock_reason: Option<String> = None;
    let mut is_prunable = false;
    let mut prune_reason: Option<String> = None;

    let flush = |worktrees: &mut Vec<WorktreeInfo>,
                 path: &mut Option<String>,
                 head: &mut String,
                 branch: &mut Option<String>,
                 detached: &mut bool,
                 locked: &mut bool,
                 l_reason: &mut Option<String>,
                 prunable: &mut bool,
                 p_reason: &mut Option<String>| {
        if let Some(p) = path.take() {
            let is_main = worktrees.is_empty();
            let normalized_path = p.replace('\\', "/");
            worktrees.push(WorktreeInfo {
                path: normalized_path,
                head_oid: std::mem::take(head),
                branch: branch.take(),
                is_detached: *detached,
                is_locked: *locked,
                lock_reason: l_reason.take(),
                is_prunable: *prunable,
                prune_reason: p_reason.take(),
                is_main,
            });
            *detached = false;
            *locked = false;
            *prunable = false;
        }
    };

    for line in output.lines() {
        let line = line.trim();
        if line.is_empty() {
            flush(
                &mut worktrees,
                &mut current_path,
                &mut current_head,
                &mut current_branch,
                &mut is_detached,
                &mut is_locked,
                &mut lock_reason,
                &mut is_prunable,
                &mut prune_reason,
            );
            continue;
        }

        if let Some(p) = line.strip_prefix("worktree ") {
            flush(
                &mut worktrees,
                &mut current_path,
                &mut current_head,
                &mut current_branch,
                &mut is_detached,
                &mut is_locked,
                &mut lock_reason,
                &mut is_prunable,
                &mut prune_reason,
            );
            current_path = Some(p.trim().to_string());
        } else if let Some(h) = line.strip_prefix("HEAD ") {
            current_head = h.trim().to_string();
        } else if let Some(b) = line.strip_prefix("branch ") {
            let b_ref = b.trim();
            let short_name = b_ref
                .strip_prefix("refs/heads/")
                .unwrap_or(b_ref)
                .to_string();
            current_branch = Some(short_name);
        } else if line == "detached" {
            is_detached = true;
        } else if line.starts_with("locked") {
            is_locked = true;
            let reason = line.strip_prefix("locked").unwrap_or("").trim();
            if !reason.is_empty() {
                lock_reason = Some(reason.to_string());
            }
        } else if line.starts_with("prunable") {
            is_prunable = true;
            let reason = line.strip_prefix("prunable").unwrap_or("").trim();
            if !reason.is_empty() {
                prune_reason = Some(reason.to_string());
            }
        }
    }

    flush(
        &mut worktrees,
        &mut current_path,
        &mut current_head,
        &mut current_branch,
        &mut is_detached,
        &mut is_locked,
        &mut lock_reason,
        &mut is_prunable,
        &mut prune_reason,
    );

    worktrees
}

pub fn worktree_list(repo: &RepoHandle) -> GitResult<Vec<WorktreeInfo>> {
    let workdir = repo
        .with(|r| Ok(r.workdir().map(|p| p.to_path_buf())))?
        .ok_or_else(|| GitError::Invalid("Cannot list worktrees for bare repository".into()))?;

    let mut cmd = crate::silent_command("git");
    cmd.args(["worktree", "list", "--porcelain"]);
    cmd.current_dir(&workdir);

    let output = cmd
        .output()
        .map_err(|e| GitError::Invalid(format!("Failed to execute git worktree list: {e}")))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(GitError::Invalid(format!(
            "git worktree list failed: {}",
            err.trim()
        )));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_worktree_porcelain(&stdout))
}

pub fn worktree_add(repo: &RepoHandle, input: AddWorktreeInput) -> GitResult<WorktreeInfo> {
    let workdir = repo
        .with(|r| Ok(r.workdir().map(|p| p.to_path_buf())))?
        .ok_or_else(|| GitError::Invalid("Cannot add worktree to bare repository".into()))?;

    let target_path_str = input.path.trim();
    if target_path_str.is_empty() {
        return Err(GitError::Invalid("Worktree path cannot be empty".into()));
    }

    let target_path = PathBuf::from(target_path_str);
    // If target path is relative, resolve it relative to workdir parent or workdir
    let resolved_path = if target_path.is_relative() {
        workdir.join(&target_path)
    } else {
        target_path
    };

    let mut cmd = crate::silent_command("git");
    cmd.args(["worktree", "add"]);

    if let Some(ref nb) = input.new_branch {
        let nb_trimmed = nb.trim();
        if !nb_trimmed.is_empty() {
            cmd.args(["-b", nb_trimmed]);
        }
    }

    if input.detach {
        cmd.arg("--detach");
    }

    if input.lock {
        cmd.arg("--lock");
        if let Some(ref reason) = input.lock_reason {
            if !reason.trim().is_empty() {
                cmd.args(["--reason", reason.trim()]);
            }
        }
    }

    cmd.arg(&resolved_path);

    if let Some(ref branch) = input.branch {
        let b_trimmed = branch.trim();
        if !b_trimmed.is_empty() {
            cmd.arg(b_trimmed);
        }
    }

    cmd.current_dir(&workdir);

    let output = cmd
        .output()
        .map_err(|e| GitError::Invalid(format!("Failed to execute git worktree add: {e}")))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let msg = if !err.trim().is_empty() {
            err.trim().to_string()
        } else {
            stdout.trim().to_string()
        };
        return Err(GitError::Invalid(msg));
    }

    // List and return the newly created worktree info
    let list = worktree_list(repo)?;
    let normalized_target = resolved_path.to_string_lossy().replace('\\', "/");
    list.into_iter()
        .find(|w| paths_match(&w.path, &normalized_target))
        .ok_or_else(|| {
            GitError::Invalid(format!(
                "Worktree added but not found at path: {normalized_target}"
            ))
        })
}

#[allow(clippy::permissions_set_readonly_false)]
fn remove_readonly_attributes_recursive(path: &std::path::Path) {
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                remove_readonly_attributes_recursive(&p);
            } else if let Ok(metadata) = std::fs::metadata(&p) {
                let mut permissions = metadata.permissions();
                if permissions.readonly() {
                    permissions.set_readonly(false);
                    let _ = std::fs::set_permissions(&p, permissions);
                }
            }
        }
    }
    if let Ok(metadata) = std::fs::metadata(path) {
        let mut permissions = metadata.permissions();
        if permissions.readonly() {
            permissions.set_readonly(false);
            let _ = std::fs::set_permissions(path, permissions);
        }
    }
}

pub fn worktree_remove(repo: &RepoHandle, input: RemoveWorktreeInput) -> GitResult<()> {
    let workdir = repo
        .with(|r| Ok(r.workdir().map(|p| p.to_path_buf())))?
        .ok_or_else(|| GitError::Invalid("Cannot remove worktree for bare repository".into()))?;

    let mut cmd = crate::silent_command("git");
    cmd.args(["worktree", "remove"]);
    if input.force {
        cmd.arg("--force");
    }
    cmd.arg(&input.worktree_path);
    cmd.current_dir(&workdir);

    let output = cmd
        .output()
        .map_err(|e| GitError::Invalid(format!("Failed to execute git worktree remove: {e}")))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        let err_trimmed = err.trim();

        // On Windows, Git can unlink the worktree in .git/worktrees/ successfully
        // but fail during native rmdir with "failed to delete ... Permission denied" or "Directory not empty".
        let is_dir_deletion_issue = err_trimmed.contains("failed to delete")
            || err_trimmed.contains("Permission denied")
            || err_trimmed.contains("Directory not empty");

        let mut unlinked = false;
        if is_dir_deletion_issue {
            let list = worktree_list(repo).unwrap_or_default();
            if !list
                .iter()
                .any(|w| paths_match(&w.path, &input.worktree_path))
            {
                unlinked = true;
            } else {
                let _ = worktree_prune(repo);
                let check_again = worktree_list(repo).unwrap_or_default();
                if !check_again
                    .iter()
                    .any(|w| paths_match(&w.path, &input.worktree_path))
                {
                    unlinked = true;
                }
            }
        }

        if !unlinked {
            return Err(GitError::Invalid(err_trimmed.to_string()));
        }

        tracing::info!(
            "[GitPilot BE] Worktree unlinked in Git despite directory deletion warning: {}",
            input.worktree_path
        );
    }

    // Clean up residual directory if requested or if still present on disk
    if input.delete_directory {
        let wt_path = std::path::Path::new(&input.worktree_path);
        if wt_path.exists() {
            remove_readonly_attributes_recursive(wt_path);

            let mut deleted = false;
            for delay in [50, 150, 300] {
                if trash::delete(wt_path).is_ok() || !wt_path.exists() {
                    deleted = true;
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(delay));
            }

            if !deleted && wt_path.exists() {
                let _ = std::fs::remove_dir_all(wt_path);
            }
        }
    }

    // If requested, delete the associated branch as well
    if let Some(ref branch) = input.delete_branch {
        let branch_trimmed = branch.trim();
        if !branch_trimmed.is_empty() {
            let mut branch_cmd = crate::silent_command("git");
            branch_cmd.args(["branch", "-D", branch_trimmed]);
            branch_cmd.current_dir(&workdir);
            let _ = branch_cmd.output();
        }
    }

    // Prune worktree metadata to keep .git clean
    let _ = worktree_prune(repo);

    Ok(())
}

pub fn worktree_lock(repo: &RepoHandle, input: LockWorktreeInput) -> GitResult<()> {
    let workdir = repo
        .with(|r| Ok(r.workdir().map(|p| p.to_path_buf())))?
        .ok_or_else(|| GitError::Invalid("Cannot lock worktree for bare repository".into()))?;

    let mut cmd = crate::silent_command("git");
    cmd.args(["worktree", "lock"]);
    if let Some(ref reason) = input.reason {
        if !reason.trim().is_empty() {
            cmd.args(["--reason", reason.trim()]);
        }
    }
    cmd.arg(&input.worktree_path);
    cmd.current_dir(&workdir);

    let output = cmd
        .output()
        .map_err(|e| GitError::Invalid(format!("Failed to execute git worktree lock: {e}")))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(GitError::Invalid(err.trim().to_string()));
    }

    Ok(())
}

pub fn worktree_unlock(repo: &RepoHandle, input: UnlockWorktreeInput) -> GitResult<()> {
    let workdir = repo
        .with(|r| Ok(r.workdir().map(|p| p.to_path_buf())))?
        .ok_or_else(|| GitError::Invalid("Cannot unlock worktree for bare repository".into()))?;

    let mut cmd = crate::silent_command("git");
    cmd.args(["worktree", "unlock", &input.worktree_path]);
    cmd.current_dir(&workdir);

    let output = cmd
        .output()
        .map_err(|e| GitError::Invalid(format!("Failed to execute git worktree unlock: {e}")))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(GitError::Invalid(err.trim().to_string()));
    }

    Ok(())
}

pub fn worktree_prune(repo: &RepoHandle) -> GitResult<()> {
    let workdir = repo
        .with(|r| Ok(r.workdir().map(|p| p.to_path_buf())))?
        .ok_or_else(|| GitError::Invalid("Cannot prune worktrees for bare repository".into()))?;

    let mut cmd = crate::silent_command("git");
    cmd.args(["worktree", "prune"]);
    cmd.current_dir(&workdir);

    let output = cmd
        .output()
        .map_err(|e| GitError::Invalid(format!("Failed to execute git worktree prune: {e}")))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(GitError::Invalid(err.trim().to_string()));
    }

    Ok(())
}

fn paths_match(a: &str, b: &str) -> bool {
    let norm_a = a.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let norm_b = b.replace('\\', "/").trim_end_matches('/').to_lowercase();
    norm_a == norm_b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_porcelain() {
        let sample = "worktree /path/to/main\nHEAD abc1234\nbranch refs/heads/main\n\nworktree /path/to/feat\nHEAD def5678\nbranch refs/heads/feature-x\nlocked in progress\n\nworktree /path/to/dead\nHEAD 0000000\ndetached\nprunable folder missing\n";
        let list = parse_worktree_porcelain(sample);
        assert_eq!(list.len(), 3);

        assert_eq!(list[0].path, "/path/to/main");
        assert_eq!(list[0].head_oid, "abc1234");
        assert_eq!(list[0].branch.as_deref(), Some("main"));
        assert!(list[0].is_main);
        assert!(!list[0].is_locked);
        assert!(!list[0].is_prunable);

        assert_eq!(list[1].path, "/path/to/feat");
        assert_eq!(list[1].branch.as_deref(), Some("feature-x"));
        assert!(!list[1].is_main);
        assert!(list[1].is_locked);
        assert_eq!(list[1].lock_reason.as_deref(), Some("in progress"));

        assert_eq!(list[2].path, "/path/to/dead");
        assert!(list[2].is_detached);
        assert!(list[2].is_prunable);
        assert_eq!(list[2].prune_reason.as_deref(), Some("folder missing"));
    }
}
