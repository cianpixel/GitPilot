//! Higher-level operations that target a specific commit: show, checkout a
//! file from a commit, cherry-pick, revert.

use crate::{GitError, GitResult, RepoHandle};
use git2::build::CheckoutBuilder;
use git2::ResetType;
use serde::{Deserialize, Serialize};

/// Restore a single file in the working tree to its state at `commit_oid`.
///
/// `path` is repo-relative. The change goes straight into the working tree;
/// nothing is staged (matches IntelliJ's "Get from version control…").
pub fn checkout_file_from_commit(repo: &RepoHandle, commit_oid: &str, path: &str) -> GitResult<()> {
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let out = crate::silent_command("git")
            .args(["checkout", commit_oid, "--", path])
            .current_dir(&workdir)
            .output();
        if let Ok(out) = out {
            if out.status.success() {
                tracing::info!("[GitPilot BE] ✅ File checked out via Native Git CLI: {path} from {commit_oid}");
                return Ok(());
            }
        }
    }

    repo.with(|r| {
        let commit = r
            .revparse_single(commit_oid)
            .map_err(|e| GitError::Invalid(format!("rev-parse {commit_oid}: {e}")))?
            .peel_to_commit()
            .map_err(|e| GitError::Invalid(format!("not a commit: {e}")))?;
        let tree = commit.tree()?;
        let tree_entry = tree
            .get_path(std::path::Path::new(path))
            .map_err(|e| GitError::Invalid(format!("path '{path}' not in {commit_oid}: {e}")))?;
        let object = tree_entry
            .to_object(r)
            .map_err(|e| GitError::Invalid(format!("blob lookup: {e}")))?;
        let mut cb = CheckoutBuilder::new();
        cb.force();
        cb.path(path);
        let obj: &git2::Object<'_> = &object;
        r.checkout_tree(obj, Some(&mut cb))?;
        Ok(())
    })
}

/// Cherry-pick `commit_oid` on top of HEAD.
///
/// Conflicts (if any) are left in the index and reported via `conflicts`,
/// so the caller can surface them to the user. Matches IntelliJ's
/// "Cherry-pick" command which aborts on conflict rather than auto-merging.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CherryPickResult {
    /// Newly-created commit OID, or None when conflicts were left in the
    /// index and no commit was created.
    pub new_oid: Option<String>,
    pub conflicts: Vec<String>,
}

pub fn cherry_pick(repo: &RepoHandle, commit_oid: &str) -> GitResult<CherryPickResult> {
    repo.with_mut(|r| {
        // Resolve first, drop the Commit<'_> reference before we mutate.
        let commit_oid_resolved = r
            .revparse_single(commit_oid)
            .map_err(|e| GitError::Invalid(format!("rev-parse {commit_oid}: {e}")))?
            .peel_to_commit()
            .map_err(|e| GitError::Invalid(format!("not a commit: {e}")))?
            .id();

        // git2 0.19: `cherrypick` mutates the index + working tree in-place
        // and returns `Result<()>`. We then read the index back to discover
        // conflicts.
        let mut cherrypick_opts = git2::CherrypickOptions::new();
        let commit = r.find_commit(commit_oid_resolved)?;
        r.cherrypick(&commit, Some(&mut cherrypick_opts))?;
        drop(commit);

        let mut index = r.index()?;
        let mut conflicts: Vec<String> = Vec::new();
        if index.has_conflicts() {
            for entry in index.conflicts()?.flatten() {
                let our = entry
                    .our
                    .as_ref()
                    .map(|o| String::from_utf8_lossy(&o.path).into_owned());
                let their = entry
                    .their
                    .as_ref()
                    .map(|o| String::from_utf8_lossy(&o.path).into_owned());
                let path = our.or(their).unwrap_or_default();
                if !path.is_empty() {
                    conflicts.push(path);
                }
            }
            index.write()?;
            return Ok(CherryPickResult {
                new_oid: None,
                conflicts,
            });
        }

        let head_oid = r.head()?.peel_to_commit()?.id();
        let new_oid =
            create_commit_from_index(r, &format!("Cherry-pick {}", commit_oid), &[head_oid])?;
        Ok(CherryPickResult {
            new_oid: Some(new_oid),
            conflicts: Vec::new(),
        })
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevertResult {
    pub new_oid: Option<String>,
    pub conflicts: Vec<String>,
}

/// Revert the effect of `commit_oid`. Same conflict-aware approach as
/// cherry-pick: conflicts are left in the index; success creates a new
/// commit on HEAD that undoes the change.
pub fn revert(repo: &RepoHandle, commit_oid: &str) -> GitResult<RevertResult> {
    repo.with_mut(|r| {
        let commit = r
            .revparse_single(commit_oid)
            .map_err(|e| GitError::Invalid(format!("rev-parse {commit_oid}: {e}")))?
            .peel_to_commit()
            .map_err(|e| GitError::Invalid(format!("not a commit: {e}")))?;
        let commit_oid_resolved = commit.id();
        let summary = commit.summary().unwrap_or("").to_string();
        drop(commit);

        let mut revert_opts = git2::RevertOptions::new();
        let commit = r.find_commit(commit_oid_resolved)?;
        r.revert(&commit, Some(&mut revert_opts))?;
        drop(commit);

        let mut index = r.index()?;
        let mut conflicts: Vec<String> = Vec::new();
        if index.has_conflicts() {
            for entry in index.conflicts()?.flatten() {
                let path = entry
                    .our
                    .as_ref()
                    .map(|o| String::from_utf8_lossy(&o.path).into_owned())
                    .or_else(|| {
                        entry
                            .their
                            .as_ref()
                            .map(|o| String::from_utf8_lossy(&o.path).into_owned())
                    })
                    .unwrap_or_default();
                if !path.is_empty() {
                    conflicts.push(path);
                }
            }
            index.write()?;
            return Ok(RevertResult {
                new_oid: None,
                conflicts,
            });
        }

        let head_oid = r.head()?.peel_to_commit()?.id();
        let new_oid = create_commit_from_index(r, &format!("Revert \"{summary}\""), &[head_oid])?;
        Ok(RevertResult {
            new_oid: Some(new_oid),
            conflicts: Vec::new(),
        })
    })
}

/// Move HEAD's branch tip to `target_oid`. Caller picks the reset mode.
pub fn reset_to(repo: &RepoHandle, target_oid: &str, mode: crate::ops::ResetKind) -> GitResult<()> {
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let flag = match mode {
            crate::ops::ResetKind::Soft => "--soft",
            crate::ops::ResetKind::Mixed => "--mixed",
            crate::ops::ResetKind::Hard => "--hard",
        };
        let out = crate::silent_command("git")
            .args(["reset", flag, target_oid])
            .current_dir(&workdir)
            .output();
        if let Ok(out) = out {
            if out.status.success() {
                tracing::info!("[GitPilot BE] ✅ Reset completed via Native Git CLI (git reset {flag} {target_oid})");
                return Ok(());
            }
        }
    }

    repo.with(|r| {
        let target = r
            .revparse_single(target_oid)
            .map_err(|e| GitError::Invalid(format!("rev-parse {target_oid}: {e}")))?;
        let git2_mode = match mode {
            crate::ops::ResetKind::Soft => ResetType::Soft,
            crate::ops::ResetKind::Mixed => ResetType::Mixed,
            crate::ops::ResetKind::Hard => ResetType::Hard,
        };
        let mut cb = CheckoutBuilder::new();
        if matches!(mode, crate::ops::ResetKind::Hard) {
            cb.force();
        }
        r.reset(&target, git2_mode, Some(&mut cb))?;
        Ok(())
    })
}

/// Write the current index as a new commit with `parents` and `message`,
/// then update HEAD. Used by cherry-pick / revert when no conflicts.
fn create_commit_from_index(
    r: &mut git2::Repository,
    message: &str,
    parents: &[git2::Oid],
) -> GitResult<String> {
    let mut idx = r.index()?;
    let tree_oid = idx.write_tree()?;
    let tree = r.find_tree(tree_oid)?;
    let sig = r.signature()?;
    // Resolve parent OIDs to commits inside a scoped block so the borrow
    // is released before `r.commit` takes `&mut`.
    let parent_commits: Vec<git2::Commit<'_>> = parents
        .iter()
        .map(|oid| r.find_commit(*oid))
        .collect::<Result<Vec<_>, _>>()?;
    let parent_refs: Vec<&git2::Commit<'_>> = parent_commits.iter().collect();
    let oid = r.commit(Some("HEAD"), &sig, &sig, message, &tree, &parent_refs)?;
    r.checkout_head(Some(&mut CheckoutBuilder::new().force()))?;
    Ok(oid.to_string())
}

/// Compare two committed trees, independent of staged or working-tree changes.
pub fn compare_to_head(repo: &RepoHandle, oid: &str) -> GitResult<String> {
    repo.with(|r| {
        let base = r.find_commit(git2::Oid::from_str(oid)?)?.tree()?;
        let head = r.head()?.peel_to_commit()?.tree()?;
        let mut diff = r.diff_tree_to_tree(Some(&base), Some(&head), None)?;
        diff.find_similar(None)?;
        let mut patch = Vec::new();
        diff.print(git2::DiffFormat::Patch, |_, _, line| {
            if matches!(line.origin(), '+' | '-' | ' ') {
                patch.push(line.origin() as u8);
            }
            patch.extend_from_slice(line.content());
            true
        })?;
        Ok(String::from_utf8_lossy(&patch).into_owned())
    })
}

/// Checkout a commit without overwriting conflicting local changes.
pub fn checkout_commit(repo: &RepoHandle, oid: &str) -> GitResult<()> {
    repo.with(|r| {
        let commit = r.find_commit(git2::Oid::from_str(oid)?)?;
        let mut checkout = CheckoutBuilder::new();
        checkout.safe();
        r.checkout_tree(commit.as_object(), Some(&mut checkout))?;
        r.set_head_detached(commit.id())?;
        Ok(())
    })
}

#[cfg(test)]
mod commit_menu_tests {
    use super::*;

    fn commit_file(repo: &git2::Repository, content: &str) -> git2::Oid {
        std::fs::write(repo.workdir().unwrap().join("file.txt"), content).unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(std::path::Path::new("file.txt")).unwrap();
        index.write().unwrap();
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
    fn comparison_uses_committed_trees_and_correct_direction() {
        let dir = tempfile::TempDir::new().unwrap();
        let raw = git2::Repository::init(dir.path()).unwrap();
        raw.config()
            .unwrap()
            .set_bool("core.autocrlf", false)
            .unwrap();
        let first = commit_file(&raw, "before\n");
        let second = commit_file(&raw, "after\n");
        let handle = RepoHandle::open(dir.path()).unwrap();
        std::fs::write(dir.path().join("file.txt"), "uncommitted\n").unwrap();
        let patch = compare_to_head(&handle, &first.to_string()).unwrap();
        assert!(patch.contains("-before\n"));
        assert!(patch.contains("+after\n"));
        assert!(!patch.contains("uncommitted"));
        assert_eq!(compare_to_head(&handle, &second.to_string()).unwrap(), "");
    }

    #[test]
    fn checkout_detaches_head_and_preserves_conflicting_edits() {
        let dir = tempfile::TempDir::new().unwrap();
        let raw = git2::Repository::init(dir.path()).unwrap();
        raw.config()
            .unwrap()
            .set_bool("core.autocrlf", false)
            .unwrap();
        let first = commit_file(&raw, "before\n");
        let second = commit_file(&raw, "after\n");
        let handle = RepoHandle::open(dir.path()).unwrap();
        std::fs::write(dir.path().join("file.txt"), "local edits\n").unwrap();
        assert!(checkout_commit(&handle, &first.to_string()).is_err());
        assert_eq!(raw.head().unwrap().target(), Some(second));
        assert_eq!(
            std::fs::read_to_string(dir.path().join("file.txt")).unwrap(),
            "local edits\n"
        );
        std::fs::write(dir.path().join("file.txt"), "after\n").unwrap();
        checkout_commit(&handle, &first.to_string()).unwrap();
        assert!(raw.head_detached().unwrap());
        assert_eq!(raw.head().unwrap().target(), Some(first));
        assert_eq!(
            std::fs::read_to_string(dir.path().join("file.txt")).unwrap(),
            "before\n"
        );
    }
}
