//! Prompt construction. Kept in one place so we can iterate on tone without
//! scattering strings across providers.

use crate::provider::CommitMessageRequest;

const SYSTEM_PROMPT: &str = "You generate git commit messages following the \
Conventional Commits specification (https://www.conventionalcommits.org/). \
Match the writing style and language of the recent commits provided. \
Return ONLY the commit message — no preamble, no code fences, no explanation. \
If the diff spans multiple concerns, choose the dominant one. \
Keep the subject line at or under 72 characters. Wrap body lines at 72.";

pub fn build_messages(req: &CommitMessageRequest) -> Vec<(Role, String)> {
    let mut out = Vec::with_capacity(2);

    out.push((Role::System, SYSTEM_PROMPT.to_string()));

    let mut user = String::new();

    if let Some(ref branch) = req.branch {
        if !branch.trim().is_empty() {
            user.push_str(&format!("# Branch\n{branch}\n\n"));
        }
    }

    if !req.recent_commits.is_empty() {
        user.push_str("# Recent commits (match this style)\n");
        for c in req.recent_commits.iter().take(50) {
            user.push_str("- ");
            user.push_str(c.trim());
            user.push('\n');
        }
        user.push('\n');
    }

    if let Some(ref loc) = req.locale {
        if !loc.trim().is_empty() {
            user.push_str(&format!("# Locale\nRespond in `{loc}`.\n\n"));
        }
    }

    user.push_str("# Diff\n```diff\n");
    let diff = if req.diff.len() > req.max_diff_chars {
        let mut end = req.max_diff_chars;
        while !req.diff.is_char_boundary(end) {
            end -= 1;
        }
        format!(
            "{}...\n[truncated {} chars]",
            &req.diff[..end],
            req.diff.len() - end
        )
    } else {
        req.diff.clone()
    };
    user.push_str(&diff);
    user.push_str("\n```\n");

    out.push((Role::User, user));
    out
}

#[derive(Debug, Clone, Copy)]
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

    #[test]
    fn truncates_long_diff() {
        let big = "x".repeat(20_000);
        let req = CommitMessageRequest {
            diff: big,
            branch: Some("feat/x".into()),
            recent_commits: vec!["fix: foo".into()],
            max_diff_chars: 1000,
            locale: None,
        };
        let msgs = build_messages(&req);
        assert!(msgs[1].1.contains("[truncated"));
    }
}
