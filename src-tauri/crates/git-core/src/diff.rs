//! File-level diffs between the working tree, the index, and HEAD.

use crate::{GitResult, RepoHandle};
use serde::{Deserialize, Serialize};

/// Number of unchanged context lines kept around each change when no
/// explicit value is supplied. Matches Git's own default.
pub const DEFAULT_DIFF_CONTEXT_LINES: u32 = 3;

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
    let start_time = std::time::Instant::now();

    // Fast path: If git CLI is available, parse `git status --porcelain=v1 -uall`
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let output = crate::silent_command("git")
            .args(["status", "--porcelain=v1", "-uall"])
            .current_dir(&workdir)
            .output();

        if let Ok(out) = output {
            if out.status.success() {
                let stdout = String::from_utf8_lossy(&out.stdout);
                let mut diffs = Vec::new();

                for line in stdout.lines() {
                    if line.len() < 4 {
                        continue;
                    }
                    let index_char = line.chars().next().unwrap_or(' ');
                    let wt_char = line.chars().nth(1).unwrap_or(' ');
                    let rest = line[3..].trim();

                    let (path, old_path) = if rest.contains(" -> ") {
                        let mut parts = rest.split(" -> ");
                        let old_p = parts.next().unwrap_or("").trim_matches('"').to_string();
                        let new_p = parts.next().unwrap_or("").trim_matches('"').to_string();
                        (new_p, Some(old_p))
                    } else {
                        (rest.trim_matches('"').to_string(), None)
                    };

                    match target {
                        DiffTarget::WorkingTreeVsIndex => {
                            if wt_char == '?' && index_char == '?' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Untracked,
                                    hunks: Vec::new(),
                                });
                            } else if wt_char == 'M' || wt_char == 'T' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Modified,
                                    hunks: Vec::new(),
                                });
                            } else if wt_char == 'D' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Deleted,
                                    hunks: Vec::new(),
                                });
                            } else if wt_char == 'A' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Added,
                                    hunks: Vec::new(),
                                });
                            } else if wt_char == 'U' || index_char == 'U' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Modified,
                                    hunks: Vec::new(),
                                });
                            }
                        }
                        DiffTarget::IndexVsHead => {
                            if index_char == 'M' || index_char == 'T' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Modified,
                                    hunks: Vec::new(),
                                });
                            } else if index_char == 'A' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Added,
                                    hunks: Vec::new(),
                                });
                            } else if index_char == 'D' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Deleted,
                                    hunks: Vec::new(),
                                });
                            } else if index_char == 'R' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Renamed,
                                    hunks: Vec::new(),
                                });
                            } else if index_char == 'C' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Copied,
                                    hunks: Vec::new(),
                                });
                            }
                        }
                        DiffTarget::WorkingTreeVsHead => {
                            if wt_char == '?' && index_char == '?' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Untracked,
                                    hunks: Vec::new(),
                                });
                            } else if index_char == 'A' && wt_char != 'D' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Added,
                                    hunks: Vec::new(),
                                });
                            } else if wt_char == 'D' || index_char == 'D' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Deleted,
                                    hunks: Vec::new(),
                                });
                            } else if index_char == 'R' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Renamed,
                                    hunks: Vec::new(),
                                });
                            } else if index_char == 'C' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Copied,
                                    hunks: Vec::new(),
                                });
                            } else if wt_char != ' ' || index_char != ' ' {
                                diffs.push(FileDiff {
                                    path,
                                    old_path,
                                    status: DiffStatus::Modified,
                                    hunks: Vec::new(),
                                });
                            }
                        }
                    }
                }

                tracing::info!(
                    "[GitPilot BE] ✅ Diff file list completed via Native Git CLI: {} files in {:?}",
                    diffs.len(),
                    start_time.elapsed()
                );

                return Ok(diffs);
            }
        }
    }

    // Fallback if git CLI is not available
    diff_with_hunks(repo, target, false)
}

pub fn diff_with_hunks(
    repo: &RepoHandle,
    target: DiffTarget,
    include_hunks: bool,
) -> GitResult<Vec<FileDiff>> {
    diff_with_hunks_and_context(repo, target, include_hunks, DEFAULT_DIFF_CONTEXT_LINES)
}

/// Same as [`diff_with_hunks`] but with an explicit number of context
/// lines around each change.
///
/// `context_lines` is the count of *unchanged* lines Git keeps before
/// and after every change. `0` yields changed lines only. Libgit2's own
/// default is 3, which is what Git's CLI uses as well.
pub fn diff_with_hunks_and_context(
    repo: &RepoHandle,
    target: DiffTarget,
    include_hunks: bool,
    context_lines: u32,
) -> GitResult<Vec<FileDiff>> {
    repo.with(|r| {
        let diff = match target {
            DiffTarget::WorkingTreeVsIndex => {
                let mut opts = git2::DiffOptions::new();
                opts.include_untracked(true);
                opts.recurse_untracked_dirs(true);
                opts.context_lines(context_lines);
                if include_hunks {
                    opts.show_untracked_content(true);
                }
                r.diff_index_to_workdir(None, Some(&mut opts))?
            }
            DiffTarget::IndexVsHead => {
                let head_tree = match r.head() {
                    Ok(h) => Some(h.peel_to_tree()?),
                    Err(e) if e.code() == git2::ErrorCode::UnbornBranch => None,
                    Err(e) => return Err(e.into()),
                };
                let mut opts = git2::DiffOptions::new();
                opts.context_lines(context_lines);
                r.diff_tree_to_index(head_tree.as_ref(), None, Some(&mut opts))?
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
                opts.context_lines(context_lines);
                if include_hunks {
                    opts.show_untracked_content(true);
                }
                r.diff_tree_to_workdir_with_index(head_tree.as_ref(), Some(&mut opts))?
            }
        };
        collect_deltas(diff, include_hunks)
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

pub(crate) fn collect_deltas(diff: git2::Diff, include_hunks: bool) -> GitResult<Vec<FileDiff>> {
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
                            Some(last) => {
                                last.old_start != old_start || last.new_start != new_start
                            }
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

/// Maximum text file size (1 MB) loaded automatically for DiffPane to keep IPC and Monaco instant.
pub const MAX_DIFF_TEXT_BYTES: usize = 1024 * 1024;
/// Maximum text file size (10 MB) loaded when opening in Editor or forcing full diff load.
pub const MAX_EDITOR_TEXT_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileContent {
    pub content: String,
    pub is_binary: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_too_large: bool,
    pub size: usize,
    pub exists: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
}

impl FileContent {
    pub fn empty() -> Self {
        Self {
            content: String::new(),
            is_binary: false,
            is_too_large: false,
            size: 0,
            exists: false,
            data_url: None,
        }
    }
}

pub fn image_mime_type(path: &str) -> Option<&'static str> {
    let lower = path.to_lowercase();
    if lower.ends_with(".png") {
        Some("image/png")
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        Some("image/jpeg")
    } else if lower.ends_with(".gif") {
        Some("image/gif")
    } else if lower.ends_with(".webp") {
        Some("image/webp")
    } else if lower.ends_with(".svg") {
        Some("image/svg+xml")
    } else if lower.ends_with(".ico") {
        Some("image/x-icon")
    } else if lower.ends_with(".bmp") {
        Some("image/bmp")
    } else if lower.ends_with(".avif") {
        Some("image/avif")
    } else {
        None
    }
}

/// Read and probe file content directly from a physical path on disk.
fn read_disk_file_with_limit(
    full_path: &std::path::Path,
    clean_path: &str,
    max_text_bytes: usize,
) -> FileContent {
    let metadata = match std::fs::metadata(full_path) {
        Ok(m) if m.is_file() => m,
        _ => return FileContent::empty(),
    };

    let size = metadata.len() as usize;
    let is_img = image_mime_type(clean_path);

    // Fast Probe: Open file and read first 8192 bytes for null-byte binary detection
    use std::io::Read;
    let mut file = match std::fs::File::open(full_path) {
        Ok(f) => f,
        Err(_) => return FileContent::empty(),
    };

    let mut header = [0u8; 8192];
    let n = file.read(&mut header).unwrap_or(0);
    let has_null_byte = header[..n].contains(&0);
    let is_binary = is_img.is_some() || has_null_byte;

    // If it's a non-image binary file, avoid allocating and reading huge files into memory
    if is_binary && is_img.is_none() {
        return FileContent {
            content: String::new(),
            is_binary: true,
            is_too_large: false,
            size,
            exists: true,
            data_url: None,
        };
    }

    // If it's a text file exceeding the size threshold, avoid reading & serializing multi-MB strings
    if is_img.is_none() && size > max_text_bytes {
        return FileContent {
            content: String::new(),
            is_binary: false,
            is_too_large: true,
            size,
            exists: true,
            data_url: None,
        };
    }

    // For images or text files within threshold, read the full content
    match std::fs::read(full_path) {
        Ok(bytes) => {
            let data_url = is_img.map(|mime| {
                use base64::Engine;
                format!(
                    "data:{};base64,{}",
                    mime,
                    base64::engine::general_purpose::STANDARD.encode(&bytes)
                )
            });
            let content = if is_binary && !clean_path.ends_with(".svg") {
                String::new()
            } else {
                String::from_utf8_lossy(&bytes).to_string()
            };
            FileContent {
                content,
                is_binary,
                is_too_large: false,
                size,
                exists: true,
                data_url,
            }
        }
        Err(_) => FileContent::empty(),
    }
}

/// Checks if Git's smudge filter should convert LF to CRLF for working tree representation.
fn should_smudge_crlf(repo: Option<&git2::Repository>, _clean_path: &str) -> bool {
    let Some(r) = repo else { return false };
    if let Ok(cfg) = r.config() {
        if let Ok(autocrlf) = cfg.get_string("core.autocrlf") {
            let val = autocrlf.trim().to_lowercase();
            if val == "true" || val == "auto" {
                return true;
            }
        }
        if let Ok(eol) = cfg.get_string("core.eol") {
            let val = eol.trim().to_lowercase();
            if val == "crlf" {
                return true;
            }
        }
    }
    false
}

/// Parse Git blob data into FileContent with image data URL and binary detection.
/// When repo is provided and core.autocrlf is enabled, applies Git smudge filter (LF -> CRLF)
/// so the content matches what Git expects when checking out to the working tree.
fn parse_blob_content(
    repo: Option<&git2::Repository>,
    blob: &git2::Blob,
    clean_path: &str,
) -> FileContent {
    let bytes = blob.content();
    let size = bytes.len();
    let is_img = image_mime_type(clean_path);
    let is_binary =
        is_img.is_some() || blob.is_binary() || bytes.iter().take(8000).any(|&b| b == 0);

    if !is_binary && is_img.is_none() && size > MAX_DIFF_TEXT_BYTES {
        return FileContent {
            content: String::new(),
            is_binary: false,
            is_too_large: true,
            size,
            exists: true,
            data_url: None,
        };
    }

    let data_url = is_img.map(|mime| {
        use base64::Engine;
        format!(
            "data:{};base64,{}",
            mime,
            base64::engine::general_purpose::STANDARD.encode(bytes)
        )
    });
    let content = if is_binary && !clean_path.ends_with(".svg") {
        String::new()
    } else {
        let s = String::from_utf8_lossy(bytes);
        if should_smudge_crlf(repo, clean_path) && !s.contains("\r\n") {
            s.replace('\n', "\r\n")
        } else {
            s.to_string()
        }
    };
    FileContent {
        content,
        is_binary,
        is_too_large: false,
        size,
        exists: true,
        data_url,
    }
}

pub fn read_file_content(
    repo: &RepoHandle,
    path: &str,
    revision: Option<&str>,
) -> GitResult<FileContent> {
    let clean_path = path.trim().replace('\\', "/");
    let clean_path = clean_path.trim_start_matches('/');

    match revision {
        None | Some("working_tree") | Some("workdir") => {
            // Read from working tree on disk (up to editor limit)
            repo.with(|r| {
                let Some(workdir) = r.workdir() else {
                    return Ok(FileContent::empty());
                };
                let full_path = workdir.join(clean_path);
                Ok(read_disk_file_with_limit(
                    &full_path,
                    clean_path,
                    MAX_EDITOR_TEXT_BYTES,
                ))
            })
        }
        Some("diff_workdir") => {
            // Read from working tree on disk for DiffPane (fast 1 MB threshold)
            repo.with(|r| {
                let Some(workdir) = r.workdir() else {
                    return Ok(FileContent::empty());
                };
                let full_path = workdir.join(clean_path);
                Ok(read_disk_file_with_limit(
                    &full_path,
                    clean_path,
                    MAX_DIFF_TEXT_BYTES,
                ))
            })
        }
        Some("index") | Some("staged") => {
            // Read from Git Index
            repo.with(|r| {
                let index = r.index()?;
                if let Some(entry) = index.get_path(std::path::Path::new(clean_path), 0) {
                    let blob = r.find_blob(entry.id)?;
                    Ok(parse_blob_content(Some(r), &blob, clean_path))
                } else {
                    Ok(FileContent::empty())
                }
            })
        }
        Some(rev) => {
            // Read from commit or HEAD
            repo.with(|r| {
                let obj = match r.revparse_single(rev) {
                    Ok(o) => o,
                    Err(e)
                        if e.code() == git2::ErrorCode::NotFound
                            || e.code() == git2::ErrorCode::UnbornBranch =>
                    {
                        return Ok(FileContent::empty());
                    }
                    Err(e) => return Err(e.into()),
                };
                let tree = match obj.peel_to_tree() {
                    Ok(t) => t,
                    Err(_) => return Ok(FileContent::empty()),
                };
                let tree_entry = match tree.get_path(std::path::Path::new(clean_path)) {
                    Ok(te) => te,
                    Err(_) => return Ok(FileContent::empty()),
                };
                let blob = match r.find_blob(tree_entry.id()) {
                    Ok(b) => b,
                    Err(_) => return Ok(FileContent::empty()),
                };
                Ok(parse_blob_content(Some(r), &blob, clean_path))
            })
        }
    }
}

/// Read file content directly from a filesystem folder without requiring an initialized git repository.
pub fn read_file_content_direct(
    dir_path: impl AsRef<std::path::Path>,
    path: &str,
    revision: Option<&str>,
) -> GitResult<FileContent> {
    let clean_path = path.trim().replace('\\', "/");
    let clean_path = clean_path.trim_start_matches('/');

    match revision {
        Some("diff_workdir") => {
            let full_path = dir_path.as_ref().join(clean_path);
            Ok(read_disk_file_with_limit(
                &full_path,
                clean_path,
                MAX_DIFF_TEXT_BYTES,
            ))
        }
        None | Some("working_tree") | Some("workdir") | Some("index") | Some("staged") => {
            let full_path = dir_path.as_ref().join(clean_path);
            Ok(read_disk_file_with_limit(
                &full_path,
                clean_path,
                MAX_EDITOR_TEXT_BYTES,
            ))
        }
        _ => {
            // Revisions like "HEAD", commit SHA, etc. do not exist in uninitialized folders
            Ok(FileContent::empty())
        }
    }
}

/// Generate FileDiff list for an uninitialized folder so users can browse diff/preview.
pub fn diff_uninitialized_directory(
    root_path: impl AsRef<std::path::Path>,
) -> GitResult<Vec<FileDiff>> {
    let root = root_path.as_ref();
    if !root.exists() || !root.is_dir() {
        return Ok(Vec::new());
    }

    let status = crate::status::scan_uninitialized_directory(root)?;
    let mut diffs = Vec::with_capacity(status.entries.len());

    for entry in status.entries {
        diffs.push(FileDiff {
            path: entry.path,
            old_path: None,
            status: DiffStatus::Untracked,
            hunks: Vec::new(),
        });
    }

    Ok(diffs)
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
        let diffs = diff_with_hunks(&handle, DiffTarget::WorkingTreeVsHead, true).unwrap();
        assert_eq!(diffs.len(), 1);
        let fd = &diffs[0];
        assert_eq!(fd.path, "hello.txt");
        assert_eq!(fd.status, DiffStatus::Untracked);
        assert!(
            !fd.hunks.is_empty(),
            "Untracked file should have hunks with content"
        );
        assert_eq!(fd.hunks[0].lines.len(), 3);
        assert_eq!(fd.hunks[0].lines[0].content, "line 1");
        assert_eq!(fd.hunks[0].lines[1].content, "line 2");
        assert_eq!(fd.hunks[0].lines[2].content, "line 3");
        assert!(matches!(fd.hunks[0].lines[0].kind, LineKind::Add));

        // Diff WorkingTreeVsIndex
        let diffs_idx = diff_with_hunks(&handle, DiffTarget::WorkingTreeVsIndex, true).unwrap();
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
        repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
            .unwrap();

        // Modify line 2 and line 28 (far apart -> two distinct hunks)
        let mut modified = initial.replace("line 2\n", "line 2 modified\n");
        modified = modified.replace("line 28\n", "line 28 modified\n");
        std::fs::write(&file_path, &modified).unwrap();

        let diffs = diff_with_hunks(&handle, DiffTarget::WorkingTreeVsIndex, true).unwrap();
        assert_eq!(diffs.len(), 1);
        assert_eq!(diffs[0].hunks.len(), 2, "Should have 2 distinct hunks");
    }

    #[test]
    fn test_read_file_content_revisions() {
        let tmp = TempDir::new().unwrap();
        let repo = git2::Repository::init(tmp.path()).unwrap();
        let handle = RepoHandle::open(tmp.path()).unwrap();

        // Write v1 and commit
        let file_path = tmp.path().join("code.js");
        std::fs::write(&file_path, "console.log('v1');\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(std::path::Path::new("code.js")).unwrap();
        index.write().unwrap();
        let sig = git2::Signature::now("Test", "test@test.com").unwrap();
        let tree_id = index.write_tree().unwrap();
        let tree = repo.find_tree(tree_id).unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "v1", &tree, &[])
            .unwrap();

        // Write v2 in working tree (not staged)
        std::fs::write(&file_path, "console.log('v2');\n").unwrap();

        // Read working tree
        let wt = read_file_content(&handle, "code.js", None).unwrap();
        assert!(wt.exists);
        assert!(!wt.is_binary);
        assert_eq!(wt.content, "console.log('v2');\n");

        // Read HEAD
        let head = read_file_content(&handle, "code.js", Some("HEAD")).unwrap();
        assert!(head.exists);
        assert_eq!(head.content.replace("\r\n", "\n"), "console.log('v1');\n");

        // Read non-existent file
        let none = read_file_content(&handle, "missing.js", Some("HEAD")).unwrap();
        assert!(!none.exists);
        assert_eq!(none.content, "");
    }

    #[test]
    fn test_read_file_content_direct_and_diff_uninitialized() {
        let tmp = TempDir::new().unwrap();
        let file_path = tmp.path().join("index.ts");
        std::fs::write(&file_path, "export const a = 1;\n").unwrap();

        let diffs = diff_uninitialized_directory(tmp.path()).unwrap();
        assert_eq!(diffs.len(), 1);
        assert_eq!(diffs[0].path, "index.ts");

        let wt = read_file_content_direct(tmp.path(), "index.ts", None).unwrap();
        assert!(wt.exists);
        assert_eq!(wt.content, "export const a = 1;\n");

        let head = read_file_content_direct(tmp.path(), "index.ts", Some("HEAD")).unwrap();
        assert!(!head.exists);
        assert_eq!(head.content, "");
    }

    #[test]
    fn test_read_image_file() {
        let tmp = TempDir::new().unwrap();
        let img_path = tmp.path().join("icon.png");
        // Simple 4-byte mock image header
        std::fs::write(&img_path, [0x89, 0x50, 0x4E, 0x47]).unwrap();

        let wt = read_file_content_direct(tmp.path(), "icon.png", None).unwrap();
        assert!(wt.exists);
        assert!(wt.is_binary);
        assert!(wt.data_url.is_some());
        assert!(wt.data_url.unwrap().starts_with("data:image/png;base64,"));
    }
}
