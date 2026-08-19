//! File-level diffs between the working tree, the index, and HEAD.

use crate::{GitResult, RepoHandle};
use serde::{Deserialize, Serialize};

/// Hunks are flattened to `(old_start, old_lines, new_start, new_lines, text)`.
/// We don't try to be clever for v1; richer line markers can come later.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Hunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LineKind {
    Context,
    Add,
    Delete,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffLine {
    pub kind: LineKind,
    pub old_lineno: Option<u32>,
    pub new_lineno: Option<u32>,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileDiff {
    pub path: String,
    pub old_path: Option<String>,
    pub status: DiffStatus,
    pub hunks: Vec<Hunk>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DiffStatus {
    Modified,
    Added,
    Deleted,
    Renamed,
    Copied,
    Untracked,
}

impl From<git2::Delta> for DiffStatus {
    fn from(d: git2::Delta) -> Self {
        match d {
            git2::Delta::Added => Self::Added,
            git2::Delta::Deleted => Self::Deleted,
            git2::Delta::Renamed => Self::Renamed,
            git2::Delta::Copied => Self::Copied,
            git2::Delta::Untracked => Self::Untracked,
            _ => Self::Modified,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub enum DiffTarget {
    /// Working tree vs index (default).
    WorkingTreeVsIndex,
    /// Index vs HEAD (staged changes).
    IndexVsHead,
    /// Working tree vs HEAD (full pending change set).
    WorkingTreeVsHead,
}

pub fn diff(repo: &RepoHandle, target: DiffTarget) -> GitResult<Vec<FileDiff>> {
    repo.with(|r| {
        let diff = match target {
            DiffTarget::WorkingTreeVsIndex => {
                let mut opts = git2::DiffOptions::new();
                opts.include_untracked(true);
                opts.recurse_untracked_dirs(true);
                opts.show_untracked_content(true);
                r.diff_index_to_workdir(None, Some(&mut opts))?
            }
            DiffTarget::IndexVsHead => {
                // Empty repo (init'd, no commits yet) has HEAD pointing to
                // an unborn branch — `r.head()` returns UnbornBranch, which
                // would otherwise surface as a confusing "not a git repo"
                // toast on the very first AI-suggest commit. Diff the
                // staged index against the empty tree instead, which is
                // what the user actually wants to summarise.
                let head_tree = match r.head() {
                    Ok(h) => Some(h.peel_to_tree()?),
                    Err(e) if e.code() == git2::ErrorCode::UnbornBranch => None,
                    Err(e) => return Err(e.into()),
                };
                r.diff_tree_to_index(head_tree.as_ref(), None, None)?
            }
            DiffTarget::WorkingTreeVsHead => {
                let head_tree = match r.head() {
                    Ok(h) => Some(h.peel_to_tree()?),
                    Err(e) if e.code() == git2::ErrorCode::UnbornBranch => None,
                    Err(e) => return Err(e.into()),
                };
                let mut opts = git2::DiffOptions::new();
                opts.include_untracked(true);
                opts.recurse_untracked_dirs(true);
                opts.show_untracked_content(true);
                r.diff_tree_to_workdir_with_index(head_tree.as_ref(), Some(&mut opts))?
            }
        };
        collect_deltas(diff, true)
    })
}

/// Diff a commit against its first parent (or the empty tree for a root
/// commit) and return the list of file-level changes. Reuses the same
/// `FileDiff` shape as the working-tree diffs so the UI can render both
/// with one component.
pub fn diff_commit<'a>(
    r: &'a git2::Repository,
    commit: &git2::Commit<'a>,
) -> GitResult<Vec<FileDiff>> {
    diff_commit_with_hunks(r, commit, true)
}

pub fn diff_commit_with_hunks<'a>(
    r: &'a git2::Repository,
    commit: &git2::Commit<'a>,
    include_hunks: bool,
) -> GitResult<Vec<FileDiff>> {
    let new_tree = commit.tree()?;
    let old_tree = match commit.parent(0).ok() {
        Some(p) => Some(p.tree()?),
        None => None,
    };
    let diff = r.diff_tree_to_tree(old_tree.as_ref(), Some(&new_tree), None)?;
    collect_deltas(diff, include_hunks)
}

fn collect_deltas(diff: git2::Diff, include_hunks: bool) -> GitResult<Vec<FileDiff>> {
    use std::cell::RefCell;
    let out: RefCell<Vec<FileDiff>> = RefCell::new(Vec::new());

    let mut file_cb = |delta: git2::DiffDelta<'_>, _progress: f32| {
        let status = DiffStatus::from(delta.status());
        let new_path_opt = delta
            .new_file()
            .path()
            .map(|p| p.to_string_lossy().into_owned());
        let old_path_opt = delta
            .old_file()
            .path()
            .map(|p| p.to_string_lossy().into_owned());

        let path = new_path_opt
            .clone()
            .filter(|p| !p.is_empty())
            .or_else(|| old_path_opt.clone())
            .unwrap_or_default();

        let fd = FileDiff {
            path: path.clone(),
            old_path: if old_path_opt != new_path_opt
                && old_path_opt.is_some()
                && new_path_opt.filter(|p| !p.is_empty()).is_some()
            {
                old_path_opt
            } else {
                None
            },
            status,
            hunks: Vec::new(),
        };
        out.borrow_mut().push(fd);
        true
    };

    if include_hunks {
        diff.foreach(
            &mut file_cb,
            None,
            None,
            Some(
                &mut |_delta, hunk: Option<git2::DiffHunk<'_>>, line: git2::DiffLine<'_>| {
                    let Some(hunk) = hunk else { return true };
                    let mut out = out.borrow_mut();
                    if let Some(fd) = out.last_mut() {
                        let old_start = hunk.old_start();
                        let new_start = hunk.new_start();
                        let old_lines = hunk.old_lines();
                        let new_lines = hunk.new_lines();

                        let need_new_hunk = match fd.hunks.last() {
                            None => true,
                            Some(last) => last.old_start != old_start || last.new_start != new_start,
                        };
                        if need_new_hunk {
                            fd.hunks.push(Hunk {
                                old_start,
                                old_lines,
                                new_start,
                                new_lines,
                                lines: Vec::new(),
                            });
                        }
                        let h = fd.hunks.last_mut().unwrap();

                        let prefix = match line.origin() {
                            '+' => LineKind::Add,
                            '-' => LineKind::Delete,
                            ' ' => LineKind::Context,
                            _ => return true,
                        };
                        let content = String::from_utf8_lossy(line.content())
                            .trim_end_matches(['\r', '\n'])
                            .to_string();
                        h.lines.push(DiffLine {
                            kind: prefix,
                            old_lineno: line.old_lineno(),
                            new_lineno: line.new_lineno(),
                            content,
                        });
                    }
                    true
                },
            ),
        )?;
    } else {
        diff.foreach(&mut file_cb, None, None, None)?;
    }

    Ok(out.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_untracked_file_diff_has_content() {
        let tmp = TempDir::new().unwrap();
        let _repo = git2::Repository::init(tmp.path()).unwrap();
        let handle = RepoHandle::open(tmp.path()).unwrap();

        // Create an untracked file with some lines
        let file_path = tmp.path().join("hello.txt");
        std::fs::write(&file_path, "line 1\nline 2\nline 3").unwrap();

        // Diff WorkingTreeVsHead
        let diffs = diff(&handle, DiffTarget::WorkingTreeVsHead).unwrap();
        assert_eq!(diffs.len(), 1);
        let fd = &diffs[0];
        assert_eq!(fd.path, "hello.txt");
        assert_eq!(fd.status, DiffStatus::Untracked);
        assert!(!fd.hunks.is_empty(), "Untracked file should have hunks with content");
        assert_eq!(fd.hunks[0].lines.len(), 3);
        assert_eq!(fd.hunks[0].lines[0].content, "line 1");
        assert_eq!(fd.hunks[0].lines[1].content, "line 2");
        assert_eq!(fd.hunks[0].lines[2].content, "line 3");
        assert!(matches!(fd.hunks[0].lines[0].kind, LineKind::Add));

        // Diff WorkingTreeVsIndex
        let diffs_idx = diff(&handle, DiffTarget::WorkingTreeVsIndex).unwrap();
        assert_eq!(diffs_idx.len(), 1);
        let fd_idx = &diffs_idx[0];
        assert_eq!(fd_idx.path, "hello.txt");
        assert_eq!(fd_idx.status, DiffStatus::Untracked);
        assert!(!fd_idx.hunks.is_empty());
        assert_eq!(fd_idx.hunks[0].lines.len(), 3);
    }

    #[test]
    fn test_multi_hunk_diff() {
        let tmp = TempDir::new().unwrap();
        let repo = git2::Repository::init(tmp.path()).unwrap();
        let handle = RepoHandle::open(tmp.path()).unwrap();

        // Initial file with 30 lines
        let mut initial = String::new();
        for i in 1..=30 {
            initial.push_str(&format!("line {}\n", i));
        }
        let file_path = tmp.path().join("doc.txt");
        std::fs::write(&file_path, &initial).unwrap();

        // Commit initial
        let mut index = repo.index().unwrap();
        index.add_path(std::path::Path::new("doc.txt")).unwrap();
        index.write().unwrap();
        let sig = git2::Signature::now("Test", "test@test.com").unwrap();
        let tree_id = index.write_tree().unwrap();
        let tree = repo.find_tree(tree_id).unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[]).unwrap();

        // Modify line 2 and line 28 (far apart -> two distinct hunks)
        let mut modified = initial.replace("line 2\n", "line 2 modified\n");
        modified = modified.replace("line 28\n", "line 28 modified\n");
        std::fs::write(&file_path, &modified).unwrap();

        let diffs = diff(&handle, DiffTarget::WorkingTreeVsIndex).unwrap();
        assert_eq!(diffs.len(), 1);
        assert_eq!(diffs[0].hunks.len(), 2, "Should have 2 distinct hunks");
    }
}
