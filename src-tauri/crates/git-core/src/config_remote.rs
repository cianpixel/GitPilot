//! Git configuration (user.name / user.email) and remote management.
//!
//! All configuration writes are **per-repo**, **per-level `Local`** (i.e.
//! `$REPO/.git/config`), never global. This matches what most users expect
//! when a GUI shows "Git identity for this repo".

use crate::{GitError, GitResult, RepoHandle};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GitIdentity {
    pub name: Option<String>,
    pub email: Option<String>,
}

/// Read the effective `user.name` and `user.email` for `repo`.
///
/// Returns `(None, None)` if neither is set. `Some("")` if a key exists but
/// is empty (UI should treat that as "unset" for editing).
pub fn identity(repo: &RepoHandle) -> GitResult<GitIdentity> {
    let mut name = None;
    let mut email = None;

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        if let Ok(output) = crate::silent_command("git")
            .args(["config", "user.name"])
            .current_dir(&workdir)
            .output()
        {
            if output.status.success() {
                if let Ok(s) = String::from_utf8(output.stdout) {
                    let trimmed = s.trim().to_string();
                    if !trimmed.is_empty() {
                        name = Some(trimmed);
                    }
                }
            }
        }
        if let Ok(output) = crate::silent_command("git")
            .args(["config", "user.email"])
            .current_dir(&workdir)
            .output()
        {
            if output.status.success() {
                if let Ok(s) = String::from_utf8(output.stdout) {
                    let trimmed = s.trim().to_string();
                    if !trimmed.is_empty() {
                        email = Some(trimmed);
                    }
                }
            }
        }
    }

    if name.is_none() || email.is_none() {
        let libgit2_res = repo.with(|r| {
            let mut cfg = r.config()?;
            let snapshot = cfg
                .snapshot()
                .map_err(|e| GitError::Invalid(format!("config snapshot: {e}")))?;

            let n = snapshot
                .get_string("user.name")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let e = snapshot
                .get_string("user.email")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            Ok((n, e))
        });
        if let Ok((n, e)) = libgit2_res {
            if name.is_none() {
                name = n;
            }
            if email.is_none() {
                email = e;
            }
        }
    }

    Ok(GitIdentity { name, email })
}

/// Set or clear `user.name` / `user.email` at the repo-local level.
///
/// Passing `None` removes the key; passing `Some("")` is treated as `None`.
/// Empty strings on either side is rejected with `GitError::Invalid` so the
/// UI can warn the user before saving a half-identity.
pub fn set_identity(repo: &RepoHandle, name: Option<&str>, email: Option<&str>) -> GitResult<()> {
    let name_clean = name.map(str::trim).filter(|s| !s.is_empty());
    let email_clean = email.map(str::trim).filter(|s| !s.is_empty());

    if name.is_some() && name_clean.is_none() {
        return Err(GitError::Invalid("user.name cannot be empty".into()));
    }
    if email.is_some() && email_clean.is_none() {
        return Err(GitError::Invalid("user.email cannot be empty".into()));
    }

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        if let Some(v) = name_clean {
            let _ = crate::silent_command("git")
                .args(["config", "--local", "user.name", v])
                .current_dir(&workdir)
                .output();
        } else {
            let _ = crate::silent_command("git")
                .args(["config", "--local", "--unset", "user.name"])
                .current_dir(&workdir)
                .output();
        }
        if let Some(v) = email_clean {
            let _ = crate::silent_command("git")
                .args(["config", "--local", "user.email", v])
                .current_dir(&workdir)
                .output();
        } else {
            let _ = crate::silent_command("git")
                .args(["config", "--local", "--unset", "user.email"])
                .current_dir(&workdir)
                .output();
        }
        tracing::info!("[GitPilot BE] ✅ Identity configured via Native Git CLI");
        return Ok(());
    }

    repo.with(|r| {
        let mut cfg = r.config()?;
        cfg = cfg.open_level(git2::ConfigLevel::Local)?;

        match name_clean {
            Some(v) => cfg.set_str("user.name", v)?,
            None => {
                let _ = cfg.remove("user.name");
            }
        }
        match email_clean {
            Some(v) => cfg.set_str("user.email", v)?,
            None => {
                let _ = cfg.remove("user.email");
            }
        }
        Ok(())
    })
}

// -------- Remotes --------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteInfo {
    pub name: String,
    pub url: String,
    /// `fetch` URL when it differs from `url` (push URL); otherwise same.
    pub push_url: Option<String>,
}

pub fn list_remotes(repo: &RepoHandle) -> GitResult<Vec<RemoteInfo>> {
    repo.with(|r| {
        let names = r.remotes()?;
        let mut out = Vec::with_capacity(names.len());
        for name in names.iter().flatten() {
            if let Ok(remote) = r.find_remote(name) {
                let url = remote.url().unwrap_or("").to_string();
                let push = remote.pushurl().map(|s| s.to_string());
                out.push(RemoteInfo {
                    name: name.to_string(),
                    url,
                    push_url: push,
                });
            }
        }
        Ok(out)
    })
}

pub fn add_remote(repo: &RepoHandle, name: &str, url: &str) -> GitResult<()> {
    let name = name.trim();
    let url = url.trim();
    if name.is_empty() {
        return Err(GitError::Invalid("remote name cannot be empty".into()));
    }
    if url.is_empty() {
        return Err(GitError::Invalid("remote url cannot be empty".into()));
    }

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let out = crate::silent_command("git")
            .args(["remote", "add", name, url])
            .current_dir(&workdir)
            .output();
        if let Ok(out) = out {
            if out.status.success() {
                tracing::info!("[GitPilot BE] ✅ Remote added via Native Git CLI: {name} -> {url}");
                return Ok(());
            }
        }
    }

    repo.with(|r| {
        r.remote(name, url)?;
        Ok(())
    })
}

pub fn remove_remote(repo: &RepoHandle, name: &str) -> GitResult<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err(GitError::Invalid("remote name cannot be empty".into()));
    }

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let out = crate::silent_command("git")
            .args(["remote", "remove", name])
            .current_dir(&workdir)
            .output();
        if let Ok(out) = out {
            if out.status.success() {
                tracing::info!("[GitPilot BE] ✅ Remote removed via Native Git CLI: {name}");
                return Ok(());
            }
        }
    }

    repo.with(|r| match r.find_remote(name) {
        Ok(_) => {
            r.remote_delete(name)?;
            Ok(())
        }
        Err(e) if e.code() == git2::ErrorCode::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    })
}

pub fn set_remote_url(
    repo: &RepoHandle,
    name: &str,
    url: &str,
    push_url: Option<&str>,
) -> GitResult<()> {
    let name = name.trim();
    let url = url.trim();
    if name.is_empty() || url.is_empty() {
        return Err(GitError::Invalid("remote name and url required".into()));
    }

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let out = crate::silent_command("git")
            .args(["remote", "set-url", name, url])
            .current_dir(&workdir)
            .output();
        if let Ok(out) = out {
            if out.status.success() {
                if let Some(p) = push_url.map(str::trim).filter(|s| !s.is_empty()) {
                    let _ = crate::silent_command("git")
                        .args(["remote", "set-url", "--push", name, p])
                        .current_dir(&workdir)
                        .output();
                }
                tracing::info!(
                    "[GitPilot BE] ✅ Remote URL set via Native Git CLI: {name} -> {url}"
                );
                return Ok(());
            }
        }
    }

    repo.with(|r| {
        r.remote_set_url(name, url)?;
        match push_url.map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => r.remote_set_pushurl(name, Some(p))?,
            None => {
                if let Ok(remote) = r.find_remote(name) {
                    if remote.pushurl().is_some() {
                        r.remote_set_pushurl(name, None)?;
                    }
                }
            }
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn fresh_repo() -> (TempDir, RepoHandle) {
        let td = TempDir::new().expect("tempdir");
        let repo_path = td.path();
        // Init a libgit2 repo at repo_path.
        let _ = git2::Repository::init(repo_path).expect("init");
        let handle = RepoHandle::open(repo_path).expect("open");
        (td, handle)
    }

    #[test]
    fn identity_defaults_are_none() {
        let (_td, h) = fresh_repo();
        let id = identity(&h).expect("identity");
        assert!(id.name.is_none());
        assert!(id.email.is_none());
    }

    #[test]
    fn set_and_read_identity_roundtrip() {
        let (_td, h) = fresh_repo();
        set_identity(&h, Some("Ada"), Some("ada@example.com")).expect("set");
        let id = identity(&h).expect("identity");
        assert_eq!(id.name.as_deref(), Some("Ada"));
        assert_eq!(id.email.as_deref(), Some("ada@example.com"));
    }

    #[test]
    fn clearing_one_field_keeps_other() {
        let (_td, h) = fresh_repo();
        set_identity(&h, Some("Ada"), Some("ada@example.com")).unwrap();
        set_identity(&h, None, Some("ada@example.com")).unwrap();
        let id = identity(&h).unwrap();
        assert!(id.name.is_none());
        assert_eq!(id.email.as_deref(), Some("ada@example.com"));
    }

    #[test]
    fn empty_name_rejected() {
        let (_td, h) = fresh_repo();
        let err = set_identity(&h, Some(""), None).unwrap_err();
        assert!(matches!(err, GitError::Invalid(_)));
    }

    #[test]
    fn add_list_remove_remote() {
        let (_td, h) = fresh_repo();
        add_remote(&h, "origin", "https://example.com/foo.git").unwrap();
        let rs = list_remotes(&h).unwrap();
        assert_eq!(rs.len(), 1);
        assert_eq!(rs[0].name, "origin");
        assert_eq!(rs[0].url, "https://example.com/foo.git");

        remove_remote(&h, "origin").unwrap();
        assert!(list_remotes(&h).unwrap().is_empty());
    }

    #[test]
    fn remove_missing_remote_is_ok() {
        let (_td, h) = fresh_repo();
        remove_remote(&h, "nope").unwrap();
    }

    #[test]
    fn set_remote_url_updates_existing() {
        let (_td, h) = fresh_repo();
        add_remote(&h, "origin", "https://a/x.git").unwrap();
        set_remote_url(&h, "origin", "https://b/x.git", None).unwrap();
        let rs = list_remotes(&h).unwrap();
        assert_eq!(rs[0].url, "https://b/x.git");
    }

    #[test]
    fn add_duplicate_remote_fails() {
        let (_td, h) = fresh_repo();
        add_remote(&h, "origin", "https://a/x.git").unwrap();
        let err = add_remote(&h, "origin", "https://b/x.git").unwrap_err();
        assert!(matches!(err, GitError::Git2(_)));
    }
}
