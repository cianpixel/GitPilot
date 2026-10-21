//! Prompt construction. Kept in one place so we can iterate on tone without
//! scattering strings across providers.
//!
//! The payload we build is deliberately richer than a bare diff:
//!
//! ```text
//! # Repository
//! Branch: feat/invoice-export
//! Files changed: 4
//!
//! # Recent commits (match this style, tone and language)
//! - feat(api): add pagination to /users
//!   Adds `page` and `limit` query params...
//!
//! # Changed files
//! - modified: src/api/users.rs
//! - added: src/api/invoice.rs
//!
//! # Diff
//! --- a/src/api/users.rs
//! +++ b/src/api/users.rs
//! @@ -42,6 +42,18 @@
//! ...
//! ```
//!
//! Every section is optional — we only include what we actually know.

use crate::provider::CommitMessageRequest;

/// The system prompt. This is the single biggest lever on output quality.
///
/// Design notes:
///   * We ask for a *body* — a commit message without a body loses the
///     "why", which is what makes a message useful six months later.
///   * We explicitly forbid summarising the diff line-by-line. Most models
///     default to "update file X" and stop there; we want behavioural
///     impact instead.
///   * We forbid dropping changes ("choose the dominant one") — that
///     instruction is what produced lazy one-liners in the past.
///   * We give concrete scope/type guidance so the model picks a scope
///     from the code structure instead of inventing one.
const SYSTEM_PROMPT: &str = r#"You are an expert software engineer writing git commit messages.

## Format

Follow the Conventional Commits specification (https://www.conventionalcommits.org/).

Output exactly two parts, separated by ONE blank line:

```
<type>(<scope>): <subject>

<body>
```

Rules:
- The first line is the **subject**. Use the form `<type>(<scope>): <subject>`.
  The scope is optional but preferred when a clear module/package exists.
- The **body** is required. Write 1-5 short bullet points describing what
  changed and why it matters. Use `- ` for each bullet.
- Keep the subject under 72 characters. Wrap body lines at 72 characters.
- Use the imperative mood ("add", not "added" / "adds").
- Do not end the subject with a period.
- Do NOT wrap the output in markdown code fences.
- Do NOT add any preamble, explanation, or commentary.

## Types (pick exactly one)

`feat` (new user-visible capability), `fix` (bug fix), `refactor` (behaviour-preserving
restructure), `perf` (performance), `docs` (documentation only), `test` (tests only),
`build` (build system / dependencies), `ci` (CI config), `chore` (maintenance),
`style` (formatting only), `revert` (revert of a previous commit).

## Scope

Derive the scope from the code structure — use the top-level package, module or
directory that changed (e.g. `auth`, `api`, `db`, `ui`). Prefer an existing scope
that the recent commits already use. Omit the scope only when no single module
clearly dominates.

## Body

Describe the *intent and impact* of the change, not a restatement of the diff.

- Describe WHAT changed behaviourally and WHY it changed.
- Call out important details: new APIs, changed contracts, migrations, config
  changes, edge cases handled, non-obvious trade-offs.
- If a change would surprise a reviewer, explain it.
- Never write filler like "updated files" or "minor changes".

## Scope of coverage

- Cover EVERY distinct change in the diff. If the diff contains several
  unrelated concerns, list each one as its own bullet in the body.
- Never omit a change because it seems minor or because it is smaller than
  the others.

## Style

Match the writing style, level of detail and language of the recent commits
provided in the user message. If the recent commits are in Vietnamese, write
in Vietnamese; if they are in English, write in English. When there are no
recent commits, write in English."#;

/// A recent commit, split into subject and (optional) body so the model can
/// learn the repository's body style too — not just the `feat:` prefix.
#[derive(Debug, Clone)]
pub struct RecentCommit {
    pub subject: String,
    pub body: Option<String>,
}

impl RecentCommit {
    /// Parse a raw commit message into subject + body.
    pub fn parse(raw: &str) -> Self {
        let trimmed = raw.trim();
        let mut lines = trimmed.lines();
        let subject = lines.next().unwrap_or("").trim().to_string();
        let rest: Vec<&str> = lines.collect();
        let body = if rest.is_empty() {
            None
        } else {
            // Drop a leading blank line if present.
            let iter: Vec<&str> = if rest[0].trim().is_empty() {
                rest[1..].to_vec()
            } else {
                rest
            };
            if iter.is_empty() {
                None
            } else {
                Some(iter.join("\n").trim().to_string())
            }
        };
        Self { subject, body }
    }
}

impl From<&str> for RecentCommit {
    fn from(s: &str) -> Self {
        RecentCommit::parse(s)
    }
}

impl From<String> for RecentCommit {
    fn from(s: String) -> Self {
        RecentCommit::parse(&s)
    }
}

/// Build the (system, user) message pair for the provider.
pub fn build_messages(req: &CommitMessageRequest) -> Vec<(Role, String)> {
    let mut out = Vec::with_capacity(2);

    out.push((Role::System, SYSTEM_PROMPT.to_string()));

    let mut user = String::new();

    // --- Repository context -------------------------------------------
    let mut repo_bits: Vec<String> = Vec::new();
    if let Some(ref branch) = req.branch {
        let b = branch.trim();
        if !b.is_empty() {
            repo_bits.push(format!("Branch: {b}"));
        }
    }
    if !repo_bits.is_empty() {
        user.push_str("# Repository\n");
        for bit in &repo_bits {
            user.push_str(bit);
            user.push('\n');
        }
        user.push('\n');
    }

    // --- Recent commits (style learning) --------------------------------
    // Both the window size and whether bodies are included are tunable:
    // a long history with bodies is by far the biggest non-diff cost in
    // this prompt, and the model mostly needs a handful of samples to
    // pick up the repo's conventions.
    if !req.recent_commits.is_empty() {
        user.push_str("# Recent commits (match this style, tone and language)\n");
        for raw in req.recent_commits.iter().take(req.style_history_count) {
            let rc = RecentCommit::parse(raw);
            if rc.subject.is_empty() {
                continue;
            }
            user.push_str("- ");
            user.push_str(&rc.subject);
            user.push('\n');
            // Include the body when present — this is where the model
            // learns how this repo writes explanations. Skipped when the
            // user opted into subject-only style learning.
            if let Some(ref body) = rc.body.filter(|_| req.style_include_bodies) {
                for line in body.lines() {
                    let l = line.trim();
                    if l.is_empty() {
                        continue;
                    }
                    user.push_str("  ");
                    user.push_str(l);
                    user.push('\n');
                }
            }
        }
        user.push('\n');
    }

    // --- Locale hint ----------------------------------------------------
    // Only used as an explicit override. We normalise it so we never send
    // something like "vi-VN" which reads oddly in a prompt.
    if let Some(ref loc) = req.locale {
        let loc = normalise_locale(loc);
        if !loc.is_empty() {
            user.push_str("# Output language\n");
            user.push_str(&format!("Write the commit message in `{loc}`.\n\n"));
        }
    }

    // --- File overview ---------------------------------------------------
    if !req.file_overview.is_empty() {
        user.push_str("# Changed files\n");
        user.push_str(&req.file_overview);
        user.push_str("\n\n");
    }

    // --- Diff ------------------------------------------------------------
    let diff_text = truncate_diff(req);
    if !diff_text.trim().is_empty() {
        user.push_str("# Diff\n```diff\n");
        user.push_str(&diff_text);
        user.push_str("\n```\n");
    }

    if req.omitted_files > 0 {
        user.push_str(&format!(
            "\n[Note: {} additional file(s) were changed but their diffs were \
             omitted to fit the context limit. Mention them in the body if they \
             represent a distinct concern.]\n",
            req.omitted_files
        ));
    }

    out.push((Role::User, user));
    out
}

/// Normalise a locale string to a bare language code (`vi-VN` -> `vi`).
fn normalise_locale(loc: &str) -> String {
    let loc = loc.trim();
    if loc.is_empty() {
        return String::new();
    }
    loc.split(['-', '_'])
        .next()
        .unwrap_or(loc)
        .trim()
        .to_ascii_lowercase()
}

/// Truncate the diff to fit the character budget.
///
/// Unlike a naive character cut, we drop *whole files* — a half-file diff
/// actively misleads the model. We keep the first files in order (the diff
/// is already ordered by the user's selection) and report how many files
/// were omitted.
fn truncate_diff(req: &CommitMessageRequest) -> String {
    let diff = &req.diff;
    if diff.len() <= req.max_diff_chars {
        return diff.clone();
    }

    // Split the diff into per-file sections. A section starts at a `--- a/`
    // line and runs until the next one.
    let mut sections: Vec<String> = Vec::new();
    let mut current: Option<String> = None;
    for line in diff.split_inclusive('\n') {
        if line.starts_with("--- ") {
            if let Some(prev) = current.take() {
                sections.push(prev);
            }
            current = Some(line.to_string());
        } else if let Some(buf) = current.as_mut() {
            buf.push_str(line);
        } else {
            // Content before the first file header — keep it as a preamble
            // section so nothing is silently dropped.
            sections.push(line.to_string());
        }
    }
    if let Some(prev) = current.take() {
        sections.push(prev);
    }

    if sections.is_empty() {
        // No recognisable file boundary — fall back to a hard cut, but do
        // it on a char boundary.
        let mut end = req.max_diff_chars.min(diff.len());
        while end > 0 && !diff.is_char_boundary(end) {
            end -= 1;
        }
        return format!("{}...\n[truncated]", &diff[..end]);
    }

    // Keep whole sections until we run out of budget.
    let mut kept: Vec<String> = Vec::new();
    let mut used = 0usize;
    let mut omitted = 0usize;

    for section in &sections {
        let len = section.len();
        if used + len > req.max_diff_chars && !kept.is_empty() {
            omitted += 1;
            continue;
        }
        kept.push(section.clone());
        used += len;
    }

    let mut out = kept.concat();
    if omitted > 0 {
        out.push_str(&format!(
            "\n[... {omitted} more file diff(s) omitted due to context limit ...]\n"
        ));
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)]
pub enum Role {
    System,
    User,
    Assistant,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::System => "system",
            Role::User => "user",
            Role::Assistant => "assistant",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_req() -> CommitMessageRequest {
        CommitMessageRequest {
            diff: "--- a/x.rs\n+++ b/x.rs\n@@ -1 +1 @@\n-a\n+b\n".to_string(),
            branch: Some("feat/x".into()),
            recent_commits: vec!["fix: foo".into()],
            max_diff_chars: 8192,
            locale: None,
            file_overview: "- modified: x.rs".into(),
            omitted_files: 0,
            style_history_count: 12,
            style_include_bodies: true,
        }
    }

    #[test]
    fn builds_system_and_user() {
        let msgs = build_messages(&base_req());
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].0, Role::System);
        assert_eq!(msgs[1].0, Role::User);
        assert!(msgs[1].1.contains("# Repository"));
        assert!(msgs[1].1.contains("# Changed files"));
        assert!(msgs[1].1.contains("# Diff"));
    }

    #[test]
    fn system_prompt_requires_body() {
        assert!(SYSTEM_PROMPT.contains("body"));
        assert!(SYSTEM_PROMPT.to_lowercase().contains("never omit"));
        // The old prompt told the model to drop non-dominant changes.
        // That instruction is gone on purpose.
        assert!(!SYSTEM_PROMPT.contains("dominant one"));
    }

    #[test]
    fn truncates_long_diff_by_file() {
        let mut req = base_req();
        // Distinct content per file so we can tell complete sections from
        // partial ones.
        let mut big = String::new();
        for i in 0..100 {
            big.push_str(&format!(
                "--- a/file{i}.rs\n+++ b/file{i}.rs\n@@ -1 +1 @@\n-old{i}\n+new{i}\n"
            ));
        }
        req.diff = big;
        req.max_diff_chars = 200;
        let msgs = build_messages(&req);
        assert!(msgs[1].1.contains("omitted due to context limit"));

        // Every retained file must be complete: its `+newN` line must be
        // followed by the next file header (or the end of the diff).
        let text = &msgs[1].1;
        let mut checked = 0;
        for (idx, line) in text.lines().enumerate() {
            if line.starts_with("+new") {
                let rest: Vec<&str> = text.lines().skip(idx + 1).collect();
                let next = rest
                    .iter()
                    .find(|l| l.starts_with("--- ") || l.contains("omitted due to"));
                assert!(
                    next.is_some(),
                    "file section was truncated mid-file at line {idx}"
                );
                checked += 1;
            }
        }
        assert!(checked > 0, "expected at least one retained file section");
    }

    #[test]
    fn normalises_locale() {
        assert_eq!(normalise_locale("vi-VN"), "vi");
        assert_eq!(normalise_locale("EN"), "en");
        assert_eq!(normalise_locale("  "), "");
    }

    #[test]
    fn parses_recent_commit_with_body() {
        let rc = RecentCommit::parse("feat(x): add thing\n\n- one\n- two");
        assert_eq!(rc.subject, "feat(x): add thing");
        assert_eq!(rc.body.as_deref(), Some("- one\n- two"));
    }

    fn commit(i: usize) -> String {
        format!("feat(m{i}): change {i}\n\n- detail for {i}")
    }

    #[test]
    fn limits_recent_commits_to_configured_count() {
        let mut req = base_req();
        req.recent_commits = (0..20).map(commit).collect();
        req.style_history_count = 5;

        let msgs = build_messages(&req);
        let text = &msgs[1].1;
        assert!(text.contains("change 4"));
        // The 6th entry and everything after it must not appear.
        assert!(
            !text.contains("change 5"),
            "style history was not truncated"
        );
    }

    #[test]
    fn omits_bodies_when_subject_only_style_learning() {
        let mut req = base_req();
        req.recent_commits = vec![commit(1)];
        req.style_history_count = 12;

        // With bodies (default): the explanation lines are shown.
        let with_bodies = build_messages(&req);
        assert!(with_bodies[1].1.contains("- detail for 1"));

        // Subject-only: the subject survives, the body does not.
        req.style_include_bodies = false;
        let subjects_only = build_messages(&req);
        assert!(subjects_only[1].1.contains("feat(m1): change 1"));
        assert!(
            !subjects_only[1].1.contains("- detail for 1"),
            "body leaked into a subject-only prompt"
        );
    }
}
