//! Build a rich, model-friendly diff payload for AI commit-message
//! generation.
//!
//! The regular [`crate::diff::diff`] fast-path deliberately returns a
//! *file list* with empty hunks (it's optimised for the status tree UI).
//! That's useless for an LLM: the model only sees file names and has to
//! guess what changed. This module produces a unified-diff style text
//! payload that actually contains the changed lines.
//!
//! Strategy, in order of preference:
//!   1. `git diff` via the native CLI — fastest and gives us a proper
//!      unified diff with `@@` hunk headers for free.
//!   2. libgit2 fallback when the git binary is unavailable.

use crate::diff::{DiffStatus, FileDiff, Hunk, LineKind};
use crate::{GitResult, RepoHandle};

/// Result of building the AI diff payload.
pub struct AiDiffPayload {
    /// Unified-diff style text, ready to embed in a prompt.
    pub text: String,
    /// One-line summary per file: `status: path` (or `old -> new`).
    pub file_overview: String,
    /// Number of files represented in `text`.
    pub file_count: usize,
}

/// Human-readable status label used in the file overview.
fn status_label(status: DiffStatus) -> &'static str {
    match status {
        DiffStatus::Modified => "modified",
        DiffStatus::Added => "added",
        DiffStatus::Deleted => "deleted",
        DiffStatus::Renamed => "renamed",
        DiffStatus::Copied => "copied",
        DiffStatus::Untracked => "untracked",
    }
}

/// Build the AI-oriented diff payload for the given paths.
///
/// `paths` restricts the payload to the files the user selected. An empty
/// slice means "every changed file".
///
/// `context_lines` is how many unchanged lines to keep around each
/// change. `0` yields changed lines only.
///
/// `max_new_file_lines` caps how many lines of a newly added / untracked
/// file are shown. `0` means "no cap" (dump the whole file).
///
/// `target` selects the comparison:
///   * `WorkingTreeVsHead` — everything not yet committed (staged + unstaged
///     + untracked).
///   * `IndexVsHead` — only what is staged.
///   * `WorkingTreeVsIndex` — only unstaged changes.
pub fn build_ai_diff(
    repo: &RepoHandle,
    target: crate::diff::DiffTarget,
    paths: &[String],
) -> GitResult<AiDiffPayload> {
    build_ai_diff_with_options(
        repo,
        target,
        paths,
        crate::diff::DEFAULT_DIFF_CONTEXT_LINES,
        0,
    )
}

/// [`build_ai_diff`] with explicit payload-shape controls.
pub fn build_ai_diff_with_options(
    repo: &RepoHandle,
    target: crate::diff::DiffTarget,
    paths: &[String],
    context_lines: u32,
    max_new_file_lines: usize,
) -> GitResult<AiDiffPayload> {
    let selected = collect_files(repo, target, context_lines)?;
    let filtered: Vec<FileDiff> = if paths.is_empty() {
        selected
    } else {
        selected
            .into_iter()
            .filter(|f| {
                paths.iter().any(|p| {
                    let p = p.trim_start_matches("./");
                    p == f.path
                        || f.old_path.as_deref() == Some(p)
                        || f.path.ends_with(&format!("/{p}"))
                })
            })
            .collect()
    };

    let file_overview = filtered
        .iter()
        .map(|f| {
            let p = match (&f.old_path, f.status) {
                (Some(old), DiffStatus::Renamed) => format!("{old} -> {}", f.path),
                (Some(old), DiffStatus::Copied) => format!("{old} -> {}", f.path),
                _ => f.path.clone(),
            };
            format!("- {}: {}", status_label(f.status), p)
        })
        .collect::<Vec<_>>()
        .join("\n");

    let mut text = String::new();
    let mut included = 0usize;

    for f in &filtered {
        if let Some(section) = render_file_section(repo, target, f, max_new_file_lines) {
            text.push_str(&section);
            text.push('\n');
            included += 1;
        }
    }

    Ok(AiDiffPayload {
        text,
        file_overview,
        file_count: included,
    })
}

/// Render one file's diff section, including `@@` hunk headers.
fn render_file_section(
    repo: &RepoHandle,
    target: crate::diff::DiffTarget,
    f: &FileDiff,
    max_new_file_lines: usize,
) -> Option<String> {
    let mut section = String::new();

    let old_display = f.old_path.as_deref().unwrap_or(&f.path);
    section.push_str(&format!("--- a/{old_display}\n+++ b/{}\n", f.path));

    // Untracked / added files have no "old" side — show the whole file as
    // additions so the model can see what the new file contains.
    if matches!(f.status, DiffStatus::Untracked | DiffStatus::Added) && f.hunks.is_empty() {
        let content = crate::diff::read_file_content(repo, &f.path, None).ok()?;
        if content.is_binary || content.content.trim().is_empty() {
            return None;
        }
        let lines: Vec<&str> = content.content.lines().collect();
        let total = lines.len();
        // A brand-new file is the biggest single token sink in the whole
        // payload: every line is emitted with a '+' prefix. When the user
        // sets a cap we show the head of the file and state plainly that
        // it was truncated, so the model knows the file is longer than
        // what it can see instead of assuming it read the whole thing.
        let shown = if max_new_file_lines == 0 {
            total
        } else {
            total.min(max_new_file_lines)
        };
        section.push_str(&format!("@@ -0,0 +1,{} @@ (new file)\n", total));
        for line in &lines[..shown] {
            section.push('+');
            section.push_str(line);
            section.push('\n');
        }
        if shown < total {
            section.push_str(&format!(
                "... [truncated: {} of {} lines omitted]\n",
                total - shown,
                total
            ));
        }
        return Some(section);
    }

    if f.hunks.is_empty() {
        // Binary or mode-only change — nothing textual to show, but keep
        // the header so the model at least knows the file was touched.
        section.push_str("(binary or no textual changes)\n");
        return Some(section);
    }

    for hunk in &f.hunks {
        section.push_str(&format!(
            "@@ -{},{} +{},{} @@\n",
            hunk.old_start, hunk.old_lines, hunk.new_start, hunk.new_lines
        ));
        for line in &hunk.lines {
            let prefix = match line.kind {
                LineKind::Add => '+',
                LineKind::Delete => '-',
                LineKind::Context => ' ',
            };
            section.push(prefix);
            section.push_str(&line.content);
            section.push('\n');
        }
    }

    let _ = target;
    Some(section)
}

/// Collect the changed files with hunks populated.
fn collect_files(
    repo: &RepoHandle,
    target: crate::diff::DiffTarget,
    context_lines: u32,
) -> GitResult<Vec<FileDiff>> {
    // Preferred path: the native git CLI gives a proper unified diff.
    if let Some(files) = collect_via_cli(repo, target, context_lines) {
        return Ok(files);
    }
    // Fallback: libgit2.
    crate::diff::diff_with_hunks_and_context(repo, target, true, context_lines)
}

/// Parse `git diff` output into [`FileDiff`] entries with hunks.
fn collect_via_cli(
    repo: &RepoHandle,
    target: crate::diff::DiffTarget,
    context_lines: u32,
) -> Option<Vec<FileDiff>> {
    let workdir = repo
        .with(|r| Ok(r.workdir().map(|p| p.to_path_buf())))
        .ok()??;

    // `-U{n}` controls how many unchanged lines Git keeps around each
    // change. `-U0` means "changed lines only".
    let u_flag = format!("-U{context_lines}");
    let mut args: Vec<&str> = match target {
        crate::diff::DiffTarget::IndexVsHead => vec!["diff", "--cached", &u_flag, "--no-color"],
        crate::diff::DiffTarget::WorkingTreeVsIndex => {
            vec!["diff", &u_flag, "--no-color"]
        }
        crate::diff::DiffTarget::WorkingTreeVsHead => {
            vec!["diff", "HEAD", &u_flag, "--no-color"]
        }
    };
    // Include untracked files as synthetic additions.
    args.push("--no-ext-diff");

    let output = crate::silent_command("git")
        .args(&args)
        .current_dir(&workdir)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut files: Vec<FileDiff> = parse_unified_diff(&stdout);

    // `git diff` does not report untracked files. Add them so the model
    // sees brand-new files (a very common commit scenario).
    for (path, status) in collect_untracked(repo) {
        if files.iter().any(|f| f.path == path) {
            continue;
        }
        files.push(FileDiff {
            path,
            old_path: None,
            status,
            hunks: Vec::new(),
        });
    }

    Some(files)
}

/// List untracked files in the working tree.
fn collect_untracked(repo: &RepoHandle) -> Vec<(String, DiffStatus)> {
    let workdir = match repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        Ok(Some(p)) => p,
        _ => return Vec::new(),
    };

    let output = crate::silent_command("git")
        .args(["ls-files", "--others", "--exclude-standard"])
        .current_dir(&workdir)
        .output();
    let stdout = match output {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).to_string(),
        _ => return Vec::new(),
    };

    stdout
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .map(|l| (l.to_string(), DiffStatus::Untracked))
        .collect()
}

/// Parse a unified diff into `FileDiff` entries.
///
/// This is a focused parser: it understands `diff --git`, `--- / +++`,
/// `@@` hunk headers and the `+ / - / space` line prefixes. It deliberately
/// ignores mode-change-only headers and "\ No newline at end of file".
fn parse_unified_diff(raw: &str) -> Vec<FileDiff> {
    let mut files: Vec<FileDiff> = Vec::new();
    let mut current: Option<FileDiff> = None;
    let mut current_hunk: Option<Hunk> = None;

    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            // Flush the previous file.
            if let Some(mut f) = current.take() {
                if let Some(h) = current_hunk.take() {
                    f.hunks.push(h);
                }
                files.push(f);
            }
            current_hunk = None;

            let (old_path, new_path) = parse_diff_git_header(rest);
            current = Some(FileDiff {
                path: new_path.clone(),
                old_path: if old_path != new_path {
                    Some(old_path)
                } else {
                    None
                },
                status: DiffStatus::Modified,
                hunks: Vec::new(),
            });
            continue;
        }

        let Some(f) = current.as_mut() else {
            continue;
        };

        if line.starts_with("new file mode") {
            f.status = DiffStatus::Added;
            continue;
        }
        if line.starts_with("deleted file mode") {
            f.status = DiffStatus::Deleted;
            continue;
        }
        if line.starts_with("rename from ") {
            f.old_path = line
                .strip_prefix("rename from ")
                .map(str::trim)
                .map(str::to_string);
            f.status = DiffStatus::Renamed;
            continue;
        }
        if line.starts_with("rename to ") {
            f.path = line
                .strip_prefix("rename to ")
                .map(str::trim)
                .unwrap_or_default()
                .to_string();
            f.status = DiffStatus::Renamed;
            continue;
        }
        if line.starts_with("copy from ") {
            f.old_path = line
                .strip_prefix("copy from ")
                .map(str::trim)
                .map(str::to_string);
            f.status = DiffStatus::Copied;
            continue;
        }
        if line.starts_with("copy to ") {
            f.path = line
                .strip_prefix("copy to ")
                .map(str::trim)
                .unwrap_or_default()
                .to_string();
            f.status = DiffStatus::Copied;
            continue;
        }

        // `--- a/foo` / `+++ b/foo` — refine the paths (handles quoted
        // paths and paths with spaces better than the `diff --git` line).
        if let Some(p) = line.strip_prefix("--- ") {
            if p != "/dev/null" {
                let p = strip_diff_prefix(p);
                if !p.is_empty() {
                    f.old_path = Some(p);
                }
            }
            continue;
        }
        if let Some(p) = line.strip_prefix("+++ ") {
            if p != "/dev/null" {
                let p = strip_diff_prefix(p);
                if !p.is_empty() {
                    f.path = p;
                }
            }
            continue;
        }

        if let Some(hdr) = line.strip_prefix("@@ ") {
            // Flush previous hunk into the file.
            if let Some(h) = current_hunk.take() {
                f.hunks.push(h);
            }
            if let Some(h) = parse_hunk_header(hdr) {
                current_hunk = Some(h);
            }
            continue;
        }

        // Inside a hunk: content lines.
        if current_hunk.is_some() {
            let (kind, content) = match line.as_bytes().first() {
                Some(b'+') => (LineKind::Add, &line[1..]),
                Some(b'-') => (LineKind::Delete, &line[1..]),
                Some(b' ') => (LineKind::Context, &line[1..]),
                Some(b'\\') => continue, // "\ No newline at end of file"
                _ => continue,
            };
            if let Some(h) = current_hunk.as_mut() {
                h.lines.push(crate::diff::DiffLine {
                    kind,
                    old_lineno: None,
                    new_lineno: None,
                    content: content.to_string(),
                });
            }
        }
    }

    // Flush the last file.
    if let Some(mut f) = current.take() {
        if let Some(h) = current_hunk.take() {
            f.hunks.push(h);
        }
        files.push(f);
    }

    files
}

/// Strip the `a/` or `b/` prefix git adds to diff paths.
fn strip_diff_prefix(p: &str) -> String {
    let p = p.trim();
    let p = p.strip_prefix('"').unwrap_or(p);
    let p = p.strip_suffix('"').unwrap_or(p);
    if let Some(rest) = p.strip_prefix("a/") {
        rest.to_string()
    } else if let Some(rest) = p.strip_prefix("b/") {
        rest.to_string()
    } else {
        p.to_string()
    }
}

/// Extract the old/new paths from a `diff --git a/x b/y` header.
fn parse_diff_git_header(rest: &str) -> (String, String) {
    // The common case: `a/path b/path` with identical paths.
    if let Some(idx) = rest.find(" b/") {
        let (left, right) = rest.split_at(idx);
        let old = strip_diff_prefix(left);
        let new = strip_diff_prefix(right.trim_start());
        if old == new {
            return (old, new);
        }
        // Different paths (rename) — handle the `a/old b/new` form.
        return (old, new);
    }
    let p = strip_diff_prefix(rest.trim());
    (p.clone(), p)
}

/// Parse a `@@ -12,7 +12,9 @@ optional section heading` header.
fn parse_hunk_header(hdr: &str) -> Option<Hunk> {
    let mut parts = hdr.split_whitespace();
    let old = parts.next()?;
    let new = parts.next()?;

    let parse_range = |r: &str| -> Option<(u32, u32)> {
        let r = r.strip_prefix('-').or_else(|| r.strip_prefix('+'))?;
        let mut it = r.split(',');
        let start = it.next()?.parse::<u32>().ok()?;
        let count = it.next().and_then(|c| c.parse::<u32>().ok()).unwrap_or(1);
        Some((start, count))
    };

    let (old_start, old_lines) = parse_range(old)?;
    let (new_start, new_lines) = parse_range(new)?;

    Some(Hunk {
        old_start,
        old_lines,
        new_start,
        new_lines,
        lines: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_unified_diff() {
        let raw = "\
diff --git a/src/foo.rs b/src/foo.rs
index 1234567..89abcde 100644
--- a/src/foo.rs
+++ b/src/foo.rs
@@ -10,3 +10,4 @@ fn main() {
     line one
-old line
+new line
+extra line
";
        let files = parse_unified_diff(raw);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "src/foo.rs");
        assert_eq!(files[0].status, DiffStatus::Modified);
        assert_eq!(files[0].hunks.len(), 1);
        assert_eq!(files[0].hunks[0].old_start, 10);
        assert_eq!(files[0].hunks[0].new_start, 10);
        assert_eq!(files[0].hunks[0].lines.len(), 4);
        assert!(matches!(files[0].hunks[0].lines[1].kind, LineKind::Delete));
        assert!(matches!(files[0].hunks[0].lines[2].kind, LineKind::Add));
    }

    #[test]
    fn parses_rename() {
        let raw = "\
diff --git a/old.txt b/new.txt
similarity index 100%
rename from old.txt
rename to new.txt
";
        let files = parse_unified_diff(raw);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "new.txt");
        assert_eq!(files[0].old_path.as_deref(), Some("old.txt"));
        assert_eq!(files[0].status, DiffStatus::Renamed);
    }

    #[test]
    fn parses_new_file_status() {
        let raw = "\
diff --git a/new.ts b/new.ts
new file mode 100644
--- /dev/null
+++ b/new.ts
@@ -0,0 +1,2 @@
+hello
+world
";
        let files = parse_unified_diff(raw);
        assert_eq!(files[0].status, DiffStatus::Added);
        assert_eq!(files[0].hunks[0].lines.len(), 2);
    }

    #[test]
    fn parses_hunk_header() {
        let h = parse_hunk_header("-12,7 +15,3 @@ fn foo() {").unwrap();
        assert_eq!(h.old_start, 12);
        assert_eq!(h.old_lines, 7);
        assert_eq!(h.new_start, 15);
        assert_eq!(h.new_lines, 3);
    }

    #[test]
    fn strips_diff_prefix() {
        assert_eq!(strip_diff_prefix("a/src/x.rs"), "src/x.rs");
        assert_eq!(strip_diff_prefix("b/src/x.rs"), "src/x.rs");
        assert_eq!(strip_diff_prefix("src/x.rs"), "src/x.rs");
    }

    // ---- Integration tests against a real repository ------------------

    use crate::diff::DiffTarget;

    fn init_repo(dir: &std::path::Path) {
        let repo = git2::Repository::init(dir).unwrap();
        let sig = git2::Signature::now("Test", "test@example.com").unwrap();
        std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(std::path::Path::new("a.txt")).unwrap();
        index.write().unwrap();
        let tree = index.write_tree().unwrap();
        let tree = repo.find_tree(tree).unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
            .unwrap();
    }

    #[test]
    fn builds_diff_with_real_hunks() {
        let tmp = tempfile::TempDir::new().unwrap();
        init_repo(tmp.path());

        std::fs::write(tmp.path().join("a.txt"), "one\nTWO\nthree\n").unwrap();
        std::fs::write(tmp.path().join("b.txt"), "brand new\n").unwrap();

        let handle = crate::RepoHandle::open(tmp.path()).unwrap();
        let payload = build_ai_diff(&handle, DiffTarget::WorkingTreeVsHead, &[]).unwrap();

        // The overview lists both files.
        assert!(payload.file_overview.contains("a.txt"));
        assert!(payload.file_overview.contains("b.txt"));

        // The diff body contains the actual changed line — this is the
        // whole point: the model must see what changed.
        assert!(
            payload.text.contains("+TWO"),
            "expected the changed line in the diff, got:\n{}",
            payload.text
        );
        assert!(payload.text.contains("-two"));
        assert!(
            payload.text.contains("@@"),
            "expected hunk headers, got:\n{}",
            payload.text
        );
    }

    #[test]
    fn filters_by_selected_paths() {
        let tmp = tempfile::TempDir::new().unwrap();
        init_repo(tmp.path());

        std::fs::write(tmp.path().join("a.txt"), "one\nTWO\nthree\n").unwrap();
        std::fs::write(tmp.path().join("b.txt"), "brand new\n").unwrap();

        let handle = crate::RepoHandle::open(tmp.path()).unwrap();
        let payload = build_ai_diff(
            &handle,
            DiffTarget::WorkingTreeVsHead,
            &["a.txt".to_string()],
        )
        .unwrap();

        assert!(payload.text.contains("a.txt"));
        assert!(!payload.text.contains("b.txt"));
    }

    // ---- Payload-shape controls ----------------------------------------

    /// Build a repo with a 30-line file, then change exactly one line in
    /// the middle. The surrounding context is what we want to measure.
    fn init_repo_with_long_file(dir: &std::path::Path) {
        let repo = git2::Repository::init(dir).unwrap();
        let sig = git2::Signature::now("Test", "test@example.com").unwrap();
        let body: String = (1..=30).map(|i| format!("line {i}\n")).collect();
        std::fs::write(dir.join("a.txt"), &body).unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(std::path::Path::new("a.txt")).unwrap();
        index.write().unwrap();
        let tree = index.write_tree().unwrap();
        let tree = repo.find_tree(tree).unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
            .unwrap();
    }

    #[test]
    fn fewer_context_lines_shrink_the_payload() {
        let tmp = tempfile::TempDir::new().unwrap();
        init_repo_with_long_file(tmp.path());

        // Change line 15 of 30.
        let body: String = (1..=30)
            .map(|i| {
                if i == 15 {
                    "line 15 CHANGED\n".to_string()
                } else {
                    format!("line {i}\n")
                }
            })
            .collect();
        std::fs::write(tmp.path().join("a.txt"), &body).unwrap();

        let handle = crate::RepoHandle::open(tmp.path()).unwrap();

        let wide = build_ai_diff_with_options(
            &handle,
            DiffTarget::WorkingTreeVsHead,
            &[],
            3,
            0,
        )
        .unwrap();
        let narrow = build_ai_diff_with_options(
            &handle,
            DiffTarget::WorkingTreeVsHead,
            &[],
            0,
            0,
        )
        .unwrap();

        assert!(
            narrow.text.len() < wide.text.len(),
            "zero context should be smaller than three context lines \
             ({} vs {} chars)",
            narrow.text.len(),
            wide.text.len()
        );
        // The changed line itself must survive in both cases.
        assert!(wide.text.contains("+line 15 CHANGED"));
        assert!(narrow.text.contains("+line 15 CHANGED"));
    }

    #[test]
    fn new_file_line_cap_truncates_and_reports() {
        let tmp = tempfile::TempDir::new().unwrap();
        init_repo(tmp.path());

        let body: String = (1..=100).map(|i| format!("new line {i}\n")).collect();
        std::fs::write(tmp.path().join("fresh.txt"), &body).unwrap();

        let handle = crate::RepoHandle::open(tmp.path()).unwrap();

        let uncapped = build_ai_diff_with_options(
            &handle,
            DiffTarget::WorkingTreeVsHead,
            &[],
            3,
            0,
        )
        .unwrap();
        let capped = build_ai_diff_with_options(
            &handle,
            DiffTarget::WorkingTreeVsHead,
            &[],
            3,
            10,
        )
        .unwrap();

        assert!(uncapped.text.contains("+new line 100"));
        assert!(!capped.text.contains("+new line 100"));
        assert!(capped.text.contains("+new line 10"));
        // The model must be told the file is longer than what it can see.
        assert!(
            capped.text.contains("truncated"),
            "expected a truncation note, got:\n{}",
            capped.text
        );
        // The hunk header still reports the true total so the model knows
        // the real size of the file.
        assert!(capped.text.contains("+1,100 @@"));
    }
}
