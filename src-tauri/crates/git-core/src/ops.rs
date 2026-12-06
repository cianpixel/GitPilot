//! Higher-level mutating operations: stage/unstage, commit, push, fetch,
//! pull, reset, clean, stash.

use crate::remote_progress::{
    run_git_with_progress, ProgressReporter, RemoteCancellation, RemoteProgress, RemoteStage,
};
use crate::{GitError, GitResult, RepoHandle};
use git2::{
    build::{CheckoutBuilder, RepoBuilder},
    Cred, CredentialType, FetchOptions, PushOptions as GitPushOpts, RemoteCallbacks, ResetType,
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitOptions {
    pub message: String,
    pub author_name: String,
    pub author_email: String,
    #[serde(default)]
    pub amend: bool,
    #[serde(default)]
    pub stage_all: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagInfo {
    pub name: String,
    pub target_oid: String,
    pub message: Option<String>,
    pub tagger_name: Option<String>,
    pub tagger_email: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PushOpts {
    pub remote: String,
    pub branch: String,
    #[serde(default)]
    pub force: bool,
    #[serde(default)]
    pub set_upstream: bool,
    /// Additional refspecs to push in the same network transaction
    /// (e.g. `+refs/tags/v1.0.0:refs/tags/v1.0.0` alongside the branch).
    #[serde(default)]
    pub extra_refspecs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FetchOpts {
    pub remote: String,
    pub refspec: Option<String>,
    #[serde(default = "default_true")]
    pub prune: bool,
    #[serde(default = "default_tag_mode")]
    pub tags: String,
}

fn default_true() -> bool {
    true
}
fn default_tag_mode() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PullOptions {
    pub remote: String,
    pub branch: String,
    #[serde(default = "default_true")]
    pub fast_forward: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResetOptions {
    pub target: String,
    #[serde(default)]
    pub kind: ResetKind,
    #[serde(default)]
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum ResetKind {
    #[default]
    Soft,
    Mixed,
    Hard,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanOptions {
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub dirs: bool,
    #[serde(default)]
    pub ignored: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StashSaveOptions {
    pub message: Option<String>,
    #[serde(default, alias = "include_untracked")]
    pub include_tracked: bool,
    #[serde(default)]
    pub keep_index: bool,
    #[serde(default)]
    pub staged_only: bool,
    #[serde(default)]
    pub paths: Vec<String>,
}

// ----- Credentials -----

#[derive(Debug, Clone, Default)]
pub struct Credentials {
    pub ssh_agent: bool,
    pub ssh_username: Option<String>,
    pub https_username: Option<String>,
    pub https_password: Option<String>,
}

impl Credentials {
    pub fn into_callbacks(self) -> Option<RemoteCallbacks<'static>> {
        let has_https = self.https_username.is_some() && self.https_password.is_some();
        if !self.ssh_agent && !has_https && self.ssh_username.is_none() {
            return None;
        }
        let https_u = self.https_username.clone();
        let https_p = self.https_password.clone();
        let ssh_u = self.ssh_username.clone();
        let ssh_agent = self.ssh_agent;

        let mut cb = RemoteCallbacks::new();
        cb.credentials(move |_url, username_from_url, cred_type| {
            if cred_type.intersects(CredentialType::SSH_KEY) && ssh_agent {
                if let Ok(cred) = Cred::ssh_key_from_agent(username_from_url.unwrap_or("git")) {
                    return Ok(cred);
                }
            }
            if cred_type.intersects(CredentialType::USER_PASS_PLAINTEXT)
                || cred_type.intersects(CredentialType::SSH_KEY)
            {
                let u = https_u.as_deref().or(ssh_u.as_deref());
                let p = https_p.as_deref();
                if let (Some(u), Some(p)) = (u, p) {
                    let cred = Cred::userpass_plaintext(u, p)?;
                    return Ok(cred);
                }
            }
            Err(git2::Error::new(
                git2::ErrorCode::Auth,
                git2::ErrorClass::Callback,
                "authentication required",
            ))
        });
        Some(cb)
    }
}

// ----- Stage / Unstage -----

pub fn stage(repo: &RepoHandle, paths: &[String]) -> GitResult<()> {
    let start_time = std::time::Instant::now();
    tracing::info!(
        "[GitPilot BE] 🚀 Stage request: count={}, sample={:?}",
        paths.len(),
        if paths.len() > 5 { &paths[..5] } else { paths }
    );

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        if paths.len() == 1 && (paths[0] == "*" || paths[0] == ".") {
            if let Ok(out) = crate::silent_command("git")
                .args(["add", "."])
                .current_dir(&workdir)
                .output()
            {
                if out.status.success() {
                    tracing::info!(
                        "[GitPilot BE] ✅ Stage completed via Native Git CLI (git add .) in {:?}",
                        start_time.elapsed()
                    );
                    return Ok(());
                }
            }
        } else if !paths.is_empty() {
            let mut cmd = crate::silent_command("git");
            cmd.arg("add").arg("--").current_dir(&workdir);
            for p in paths {
                cmd.arg(p);
            }
            if let Ok(out) = cmd.output() {
                if out.status.success() {
                    tracing::info!("[GitPilot BE] ✅ Stage completed via Native Git CLI (git add -- <paths>) in {:?}", start_time.elapsed());
                    return Ok(());
                }
            }
        }
    }

    let res = repo.with(|r| {
        let mut index = r.index()?;
        if paths.len() == 1 && (paths[0] == "*" || paths[0] == ".") {
            index.add_all(["*"], git2::IndexAddOption::DEFAULT, None)?;
            index.write()?;
            return Ok(());
        }

        let path_specs: Vec<&str> = paths.iter().map(|s| s.as_str()).collect();
        index.add_all(&path_specs, git2::IndexAddOption::DEFAULT, None)?;
        let _ = index.update_all(&path_specs, None);
        index.write()?;
        Ok(())
    });

    if res.is_ok() {
        tracing::info!(
            "[GitPilot BE] ✅ Stage completed via Libgit2 fallback in {:?}",
            start_time.elapsed()
        );
    }
    res
}

pub fn unstage(repo: &RepoHandle, paths: &[String]) -> GitResult<()> {
    let start_time = std::time::Instant::now();
    tracing::info!(
        "[GitPilot BE] 🚀 Unstage request: count={}, sample={:?}",
        paths.len(),
        if paths.len() > 5 { &paths[..5] } else { paths }
    );

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        if paths.len() == 1 && (paths[0] == "*" || paths[0] == ".") {
            if let Ok(out) = crate::silent_command("git")
                .args(["restore", "--staged", "."])
                .current_dir(&workdir)
                .output()
            {
                if out.status.success() {
                    tracing::info!("[GitPilot BE] ✅ Unstage completed via Native Git CLI (git restore --staged .) in {:?}", start_time.elapsed());
                    return Ok(());
                }
            }
        } else if !paths.is_empty() {
            let mut cmd = crate::silent_command("git");
            cmd.args(["restore", "--staged", "--"])
                .current_dir(&workdir);
            for p in paths {
                cmd.arg(p);
            }
            if let Ok(out) = cmd.output() {
                if out.status.success() {
                    tracing::info!("[GitPilot BE] ✅ Unstage completed via Native Git CLI (git restore --staged -- <paths>) in {:?}", start_time.elapsed());
                    return Ok(());
                }
            }
        }
    }

    let res = repo.with(|r| {
        let mut index = r.index()?;
        if paths.len() == 1 && (paths[0] == "*" || paths[0] == ".") {
            match r.head() {
                Ok(h) => {
                    let commit = h.peel_to_commit()?;
                    let tree = commit.tree()?;
                    index.read_tree(&tree)?;
                    index.write()?;
                }
                Err(e) if e.code() == git2::ErrorCode::UnbornBranch => {
                    index.clear()?;
                    index.write()?;
                }
                Err(e) => return Err(e.into()),
            }
            return Ok(());
        }

        let head_commit = match r.head() {
            Ok(h) => Some(h.peel_to_commit()?),
            Err(e) if e.code() == git2::ErrorCode::UnbornBranch => None,
            Err(e) => return Err(e.into()),
        };
        let head_obj = head_commit.as_ref().map(|c| c.as_object());
        let path_specs: Vec<&std::path::Path> = paths.iter().map(std::path::Path::new).collect();
        r.reset_default(head_obj, path_specs)?;
        Ok(())
    });

    if res.is_ok() {
        tracing::info!(
            "[GitPilot BE] ✅ Unstage completed via Libgit2 fallback in {:?}",
            start_time.elapsed()
        );
    }
    res
}

/// Discard changes in the working tree / index for the specified paths (Rollback / Revert like IntelliJ IDEA).
pub fn discard_changes(repo: &RepoHandle, paths: &[String], is_staged: bool) -> GitResult<()> {
    let start_time = std::time::Instant::now();
    tracing::info!(
        "[GitPilot BE] 🚀 Discard request: count={}, is_staged={}, sample={:?}",
        paths.len(),
        is_staged,
        if paths.len() > 5 { &paths[..5] } else { paths }
    );

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        if !paths.is_empty() {
            let mut tracked_paths = Vec::new();
            for p in paths {
                let full = workdir.join(p);
                let is_untracked = repo
                    .with(|r| {
                        if let Ok(status) = r.status_file(std::path::Path::new(p)) {
                            Ok(status.contains(git2::Status::WT_NEW))
                        } else {
                            Ok(false)
                        }
                    })
                    .unwrap_or(false);

                if is_untracked {
                    if full.is_dir() {
                        let _ = std::fs::remove_dir_all(&full);
                    } else if full.exists() {
                        let _ = std::fs::remove_file(&full);
                    }
                } else {
                    tracked_paths.push(p.clone());
                }
            }

            if !tracked_paths.is_empty() {
                let mut cmd = crate::silent_command("git");
                if is_staged {
                    cmd.args(["restore", "--staged", "--worktree", "--"]);
                } else {
                    cmd.args(["restore", "--worktree", "--"]);
                }
                cmd.current_dir(&workdir);
                for p in &tracked_paths {
                    cmd.arg(p);
                }
                if let Ok(out) = cmd.output() {
                    if out.status.success() {
                        tracing::info!(
                            "[GitPilot BE] ✅ Discard completed via Native Git CLI in {:?}",
                            start_time.elapsed()
                        );
                        return Ok(());
                    }
                }

                let mut checkout_cmd = crate::silent_command("git");
                checkout_cmd
                    .args(["checkout", "HEAD", "--"])
                    .current_dir(&workdir);
                for p in &tracked_paths {
                    checkout_cmd.arg(p);
                }
                if let Ok(out) = checkout_cmd.output() {
                    if out.status.success() {
                        tracing::info!(
                            "[GitPilot BE] ✅ Discard completed via Git checkout fallback in {:?}",
                            start_time.elapsed()
                        );
                        return Ok(());
                    }
                }
            } else {
                return Ok(());
            }
        }
    }

    // Libgit2 fallback
    repo.with(|r| {
        let head = r.head()?.peel_to_commit()?;
        let head_tree = head.tree()?;
        let mut cb = CheckoutBuilder::new();
        cb.force();
        for p in paths {
            cb.path(p);
        }
        r.checkout_tree(head_tree.as_object(), Some(&mut cb))?;
        if is_staged {
            let mut index = r.index()?;
            for p in paths {
                let _ = index.remove_path(std::path::Path::new(p));
                if head_tree.get_path(std::path::Path::new(p)).is_ok() {
                    let _ = index.add_path(std::path::Path::new(p));
                }
            }
            index.write()?;
        }
        Ok(())
    })
}

/// Append path or pattern to .gitignore
pub fn ignore_path(repo: &RepoHandle, pattern: &str) -> GitResult<()> {
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let gitignore_path = workdir.join(".gitignore");
        let mut content = if gitignore_path.exists() {
            std::fs::read_to_string(&gitignore_path).unwrap_or_default()
        } else {
            String::new()
        };

        let lines: Vec<&str> = content.lines().map(|l| l.trim()).collect();
        if !lines.contains(&pattern.trim()) {
            if !content.is_empty() && !content.ends_with('\n') {
                content.push('\n');
            }
            content.push_str(pattern.trim());
            content.push('\n');
            std::fs::write(&gitignore_path, content)
                .map_err(|e| GitError::Invalid(format!("Failed to write .gitignore: {e}")))?;
        }
    }
    Ok(())
}

/// Delete files or folders from the working tree (moves to Trash / Recycle Bin if possible)
pub fn delete_files(repo: &RepoHandle, paths: &[String]) -> GitResult<()> {
    let base = repo
        .with(|r| Ok(r.workdir().map(|p| p.to_path_buf())))
        .ok()
        .flatten()
        .unwrap_or_else(|| repo.path().to_path_buf());

    for p in paths {
        let clean_path = p.trim().replace('\\', "/");
        let clean_path = clean_path.trim_start_matches('/');
        let p_buf = std::path::PathBuf::from(clean_path);
        let full = if p_buf.is_absolute() {
            p_buf
        } else {
            base.join(clean_path)
        };

        if full.exists() && trash::delete(&full).is_err() {
            if full.is_dir() {
                let _ = std::fs::remove_dir_all(&full);
            } else {
                let _ = std::fs::remove_file(&full);
            }
        }
    }
    Ok(())
}

// ----- Commit -----

pub fn commit(repo: &RepoHandle, opts: CommitOptions) -> GitResult<String> {
    let start_time = std::time::Instant::now();
    tracing::info!(
        "[GitPilot BE] 🚀 Commit requested: stage_all={}, amend={}",
        opts.stage_all,
        opts.amend
    );

    if opts.stage_all {
        let _ = stage(repo, &["*".to_string()]);
    }

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let author_str = format!("{} <{}>", opts.author_name, opts.author_email);
        let mut cmd = crate::silent_command("git");
        cmd.arg("commit")
            .arg("-m")
            .arg(&opts.message)
            .arg("--author")
            .arg(&author_str);
        if opts.amend {
            cmd.arg("--amend");
        }
        cmd.current_dir(&workdir);

        if let Ok(out) = cmd.output() {
            if out.status.success() {
                if let Ok(sha_out) = crate::silent_command("git")
                    .args(["rev-parse", "HEAD"])
                    .current_dir(&workdir)
                    .output()
                {
                    if sha_out.status.success() {
                        let head_sha = String::from_utf8_lossy(&sha_out.stdout).trim().to_string();
                        if !head_sha.is_empty() {
                            tracing::info!(
                                "[GitPilot BE] ✅ Commit created via Native Git CLI: sha={} in {:?}",
                                head_sha,
                                start_time.elapsed()
                            );
                            return Ok(head_sha);
                        }
                    }
                }
            }
        }
    }

    let res = repo.with(|r| {
        let sig = git2::Signature::now(&opts.author_name, &opts.author_email)
            .map_err(|e| GitError::Invalid(format!("signature: {e}")))?;

        let mut index = r.index()?;
        let tree_oid = index.write_tree()?;
        let tree = r.find_tree(tree_oid)?;

        let parents: Vec<git2::Commit<'_>> = r
            .head()
            .ok()
            .and_then(|h| h.peel_to_commit().ok())
            .map(|c| vec![c])
            .unwrap_or_default();

        let parent_refs: Vec<&git2::Commit<'_>> = parents.iter().collect();

        let oid = r.commit(Some("HEAD"), &sig, &sig, &opts.message, &tree, &parent_refs)?;
        Ok(oid.to_string())
    });

    if let Ok(ref sha) = res {
        tracing::info!(
            "[GitPilot BE] ✅ Commit created via Libgit2 fallback: sha={} in {:?}",
            sha,
            start_time.elapsed()
        );
    }
    res
}

// ----- Push -----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PushResult {
    pub updated_refs: Vec<UpdatedRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdatedRef {
    pub ref_name: String,
    pub local_oid: Option<String>,
    pub remote_oid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rejection: Option<String>,
}

/// Note: `push_update_reference` callback receives `(refname, rejection_msg)`.
/// rejection_msg is `Some(&str)` when the update was rejected by the server.
pub fn push(repo: &RepoHandle, opts: PushOpts, creds: &Credentials) -> GitResult<PushResult> {
    push_with_progress(repo, opts, creds, |_current, _total, _bytes, _stage| {})
}

use std::sync::atomic::{AtomicU32, Ordering};

pub fn push_with_progress<F>(
    repo: &RepoHandle,
    opts: PushOpts,
    creds: &Credentials,
    mut on_progress: F,
) -> GitResult<PushResult>
where
    F: FnMut(usize, usize, usize, &str) + Send + 'static,
{
    push_with_control(
        repo,
        opts,
        creds,
        Arc::new(RemoteCancellation::default()),
        move |progress| {
            let stage = match progress.stage {
                RemoteStage::CountingObjects => "Counting objects",
                RemoteStage::CompressingObjects => "Compressing objects",
                RemoteStage::WritingObjects => "Writing objects",
                RemoteStage::ProcessingRemote => "Processing remote",
                _ => "Pushing",
            };
            on_progress(progress.current, progress.total, progress.bytes, stage);
        },
    )
}

pub fn push_with_control(
    repo: &RepoHandle,
    opts: PushOpts,
    creds: &Credentials,
    cancellation: Arc<RemoteCancellation>,
    on_progress: impl FnMut(RemoteProgress) + Send + 'static,
) -> GitResult<PushResult> {
    cancellation.check()?;
    let reporter = Arc::new(Mutex::new(ProgressReporter::new(on_progress)));
    reporter
        .lock()
        .unwrap()
        .emit(RemoteStage::Connecting, 0, 0, 0);
    let start_time = std::time::Instant::now();

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let mut cmd = crate::silent_command("git");
        cmd.env("GIT_TERMINAL_PROMPT", "0");

        if let (Some(u), Some(p)) = (&creds.https_username, &creds.https_password) {
            if let Ok(Some(url)) = repo.with(|r| {
                Ok(r.find_remote(&opts.remote)
                    .ok()
                    .and_then(|rem| rem.url().map(|s| s.to_string())))
            }) {
                if let Some(base_domain) = url.strip_prefix("https://") {
                    let domain_only = base_domain.split('/').next().unwrap_or(base_domain);
                    let clean_domain = if let Some(idx) = domain_only.find('@') {
                        &domain_only[idx + 1..]
                    } else {
                        domain_only
                    };
                    let instead_of = format!(
                        "url.https://{}:{}@{}/.insteadOf=https://{}/",
                        u, p, clean_domain, clean_domain
                    );
                    cmd.arg("-c").arg(instead_of);
                }
            }
        }

        cmd.arg("push").arg(&opts.remote);

        let refspec = if opts.branch.starts_with("refs/")
            || opts.branch.starts_with(':')
            || opts.branch.starts_with('+')
        {
            if opts.force && !opts.branch.starts_with('+') && !opts.branch.starts_with(':') {
                format!("+{}", opts.branch)
            } else {
                opts.branch.clone()
            }
        } else if opts.force {
            format!("+refs/heads/{}:refs/heads/{}", opts.branch, opts.branch)
        } else {
            format!("refs/heads/{}:refs/heads/{}", opts.branch, opts.branch)
        };
        cmd.arg(&refspec);
        for extra in &opts.extra_refspecs {
            let trimmed = extra.trim();
            if !trimmed.is_empty() {
                cmd.arg(trimmed);
            }
        }
        cmd.arg("--progress");

        let has_upstream = repo
            .with(|r| {
                Ok(r.find_branch(&opts.branch, git2::BranchType::Local)
                    .ok()
                    .and_then(|b| b.upstream().ok())
                    .is_some())
            })
            .unwrap_or(false);
        if !opts.branch.starts_with("refs/tags/")
            && !opts.branch.starts_with(':')
            && (opts.set_upstream || !has_upstream)
        {
            cmd.arg("-u");
        }
        cmd.current_dir(&workdir);
        let native = run_git_with_progress(&mut cmd, reporter.clone(), cancellation.clone());
        if matches!(native, Err(GitError::Cancelled)) {
            return Err(GitError::Cancelled);
        }
        if let Ok(out) = native {
            if !out.status.success() {
                return Err(GitError::Push(
                    String::from_utf8_lossy(&out.stderr).trim().to_string(),
                ));
            }
            let local_oid = repo
                .with(|r| {
                    let refname = if opts.branch.starts_with("refs/") {
                        opts.branch.clone()
                    } else {
                        format!("refs/heads/{}", opts.branch)
                    };
                    Ok(r.refname_to_id(&refname).ok().map(|oid| oid.to_string()))
                })
                .unwrap_or(None);
            tracing::info!(
                "Push completed via Native Git CLI in {:?}",
                start_time.elapsed()
            );
            return Ok(PushResult {
                updated_refs: vec![UpdatedRef {
                    ref_name: if opts.branch.starts_with("refs/") {
                        opts.branch
                    } else {
                        format!("refs/heads/{}", opts.branch)
                    },
                    local_oid,
                    remote_oid: None,
                    rejection: None,
                }],
            });
        }
    }

    cancellation.check()?;
    let result = repo.with(|r| {
        tracing::info!(
            "Starting push: remote={}, branch={}, force={}, set_upstream={}",
            opts.remote,
            opts.branch,
            opts.force,
            opts.set_upstream
        );

        // Unshallow if repo is shallow - required for push
        let shallow_path = r.path().join("shallow");
        if shallow_path.exists() {
            tracing::info!("Repository is shallow, attempting to unshallow...");
            let status = run_git_with_progress(
                crate::silent_command("git")
                    .args(["fetch", "--unshallow", "--progress"])
                    .current_dir(r.path()),
                reporter.clone(),
                cancellation.clone(),
            );

            match status {
                Ok(output) if output.status.success() => {
                    tracing::info!("Repository unshallowed successfully");
                }
                Ok(output) => {
                    let stderr = String::from_utf8_lossy(&output.stderr);
                    let stdout = String::from_utf8_lossy(&output.stdout);
                    tracing::warn!(
                        "Failed to unshallow repo. stdout: {}, stderr: {}",
                        stdout,
                        stderr
                    );
                }
                Err(e) => {
                    tracing::warn!("Failed to run git fetch --unshallow: {}", e);
                }
            }
        } else {
            tracing::info!("Repository is not shallow");
        }

        cancellation.check()?;
        let mut remote = r.find_remote(&opts.remote).map_err(|e| {
            tracing::error!("Failed to find remote {}: {}", opts.remote, e);
            GitError::Invalid(format!("remote '{}' not found", opts.remote))
        })?;

        // Get local branch OID for verification
        let branch_name = &opts.branch;
        let local_oid = r
            .refname_to_id(&format!("refs/heads/{}", branch_name))
            .inspect(|&oid| {
                tracing::info!("Local branch {} OID: {}", branch_name, oid);
            })
            .ok();

        let refspec = if branch_name.starts_with("refs/tags/")
            || branch_name.starts_with("refs/heads/")
            || branch_name.starts_with(':')
            || branch_name.starts_with('+')
        {
            if opts.force && !branch_name.starts_with('+') && !branch_name.starts_with(':') {
                format!("+{}", branch_name)
            } else {
                branch_name.to_string()
            }
        } else if opts.force {
            format!("+refs/heads/{}:refs/heads/{}", branch_name, branch_name)
        } else {
            format!("refs/heads/{}:refs/heads/{}", branch_name, branch_name)
        };
        tracing::info!("Refspec: {}", refspec);

        let mut refspecs: Vec<&str> = vec![refspec.as_str()];
        for extra in &opts.extra_refspecs {
            let trimmed = extra.trim();
            if !trimmed.is_empty() {
                refspecs.push(trimmed);
            }
        }

        let ref_updates: Arc<Mutex<Vec<UpdatedRef>>> = Arc::new(Mutex::new(Vec::new()));
        let push_called: Arc<Mutex<bool>> = Arc::new(Mutex::new(false));
        let push_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

        let mut remote_cb = RemoteCallbacks::new();
        if let Some(cb) = creds.clone().into_callbacks() {
            remote_cb = cb;
        }
        let ref_updates_cb = Arc::clone(&ref_updates);
        let push_called_cb = Arc::clone(&push_called);
        let push_error_cb = Arc::clone(&push_error);

        remote_cb.push_update_reference(
            move |refname, rejection: Option<&str>| -> Result<(), git2::Error> {
                *push_called_cb.lock().unwrap() = true;
                tracing::info!(
                    "push_update_reference callback: refname={}, rejection={:?}",
                    refname,
                    rejection
                );
                ref_updates_cb.lock().unwrap().push(UpdatedRef {
                    ref_name: refname.to_string(),
                    local_oid: None,
                    remote_oid: rejection.map(|r| r.to_string()),
                    rejection: rejection.map(|r| r.to_string()),
                });
                if let Some(rej) = rejection {
                    *push_error_cb.lock().unwrap() = Some(rej.to_string());
                }
                Ok(())
            },
        );

        let transfer_reporter = reporter.clone();
        remote_cb.push_transfer_progress(move |current, total, bytes| {
            let mut reporter = transfer_reporter.lock().unwrap();
            reporter.emit(RemoteStage::WritingObjects, current, total, bytes);
            if current == total {
                reporter.emit(RemoteStage::ProcessingRemote, 0, 0, bytes);
            }
        });
        let negotiation_cancellation = cancellation.clone();
        remote_cb.push_negotiation(move |_| {
            if negotiation_cancellation.is_requested() {
                Err(git2::Error::from_str("operation cancelled"))
            } else {
                Ok(())
            }
        });
        let sideband_reporter = reporter.clone();
        let sideband_cancellation = cancellation.clone();
        remote_cb.sideband_progress(move |message| {
            sideband_reporter.lock().unwrap().record(message);
            !sideband_cancellation.is_requested()
        });
        cancellation.check()?;
        let mut push_opts = GitPushOpts::default();
        push_opts.remote_callbacks(remote_cb);

        tracing::info!("Calling remote.push() with refspecs: {:?}", refspecs);

        match remote.push(&refspecs, Some(&mut push_opts)) {
            Ok(_) => {
                tracing::info!("remote.push() succeeded without error");
                if opts.set_upstream {
                    tracing::info!(
                        "set_upstream is true, setting branch config for upstream tracking"
                    );
                    if let Ok(mut config) = r.config() {
                        let _ =
                            config.set_str(&format!("branch.{}.remote", branch_name), &opts.remote);
                        let _ = config.set_str(
                            &format!("branch.{}.merge", branch_name),
                            &format!("refs/heads/{}", branch_name),
                        );
                    }
                }
            }
            Err(e) => {
                tracing::error!("remote.push() failed: {}", e);
                return Err(e.into());
            }
        }

        // Check for push errors from callback
        if let Some(err) = push_error.lock().unwrap().take() {
            tracing::error!("Push rejected by remote: {}", err);
            return Err(GitError::Push(err));
        }

        // Verify push success by checking if remote ref matches local OID
        let ref_updates_collected: Vec<UpdatedRef> =
            ref_updates.lock().unwrap().drain(..).collect();
        let was_called = *push_called.lock().unwrap();
        tracing::info!(
            "Push callback was_called: {}, ref_updates_collected: {:?}",
            was_called,
            ref_updates_collected
        );

        // If push was called, verify by fetching and comparing with tracking ref
        if was_called {
            if let Some(local) = local_oid {
                // Refresh remote refs
                if let Err(e) = remote.connect(git2::Direction::Push) {
                    tracing::warn!("Failed to connect to remote for verification: {}", e);
                } else {
                    if let Err(e) = remote.disconnect() {
                        tracing::warn!("Failed to disconnect from remote: {}", e);
                    }
                }

                // Check tracking ref
                let tracking_ref = format!("refs/remotes/{}/{}", opts.remote, branch_name);
                match r.refname_to_id(&tracking_ref) {
                    Ok(remote_oid) => {
                        tracing::info!("Tracking ref {} OID: {}", tracking_ref, remote_oid);
                        if remote_oid != local {
                            let msg = format!(
                                "remote ref mismatch: expected {}, got {}",
                                local, remote_oid
                            );
                            tracing::error!("{}", msg);
                            return Err(GitError::Push(msg));
                        }
                    }
                    Err(e) => {
                        tracing::warn!("Could not read tracking ref {}: {}", tracking_ref, e);
                        // Try listing references to check if branch exists on remote
                        match r.references() {
                            Ok(mut remote_refs) => {
                                let has_ref = remote_refs.any(|r| {
                                    if let Ok(r) = r {
                                        r.name()
                                            .map(|n| {
                                                n.contains(&format!("refs/heads/{}", branch_name))
                                            })
                                            .unwrap_or(false)
                                    } else {
                                        false
                                    }
                                });
                                tracing::info!(
                                    "Remote has ref refs/heads/{}: {}",
                                    branch_name,
                                    has_ref
                                );
                                if !has_ref && !ref_updates_collected.is_empty() {
                                    let msg = "remote ref not found after push";
                                    tracing::error!("{}", msg);
                                    return Err(GitError::Push(msg.into()));
                                }
                            }
                            Err(e) => {
                                tracing::warn!("Failed to list references: {}", e);
                            }
                        }
                    }
                }
            }
        } else {
            tracing::warn!("push_update_reference callback was never called - this is unusual");
        }

        // If push was called but no refs were reported, add success entry
        if was_called && ref_updates_collected.is_empty() {
            tracing::info!("Push succeeded (no rejections, no updates reported)");
            return Ok(PushResult {
                updated_refs: vec![UpdatedRef {
                    ref_name: format!("refs/heads/{}", opts.branch),
                    local_oid: local_oid.map(|o| o.to_string()),
                    remote_oid: None,
                    rejection: None,
                }],
            });
        }

        tracing::info!("Push result: {:?}", ref_updates_collected);
        Ok(PushResult {
            updated_refs: ref_updates_collected,
        })
    });
    cancellation.check()?;
    result
}

// ----- Fetch -----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FetchResult {
    pub ref_updates: Vec<RefUpdate>,
    pub progress: FetchProgress,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FetchProgress {
    pub total_objects: Option<usize>,
    pub indexed_objects: usize,
    pub received_objects: usize,
    pub total_deltas: Option<usize>,
    pub messages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RefUpdate {
    pub name: String,
    pub old_oid: Option<String>,
    pub new_oid: Option<String>,
    pub read_only: bool,
}

pub fn fetch(repo: &RepoHandle, opts: FetchOpts, creds: &Credentials) -> GitResult<FetchResult> {
    fetch_with_progress(repo, opts, creds, |_| {})
}

pub fn fetch_with_progress(
    repo: &RepoHandle,
    opts: FetchOpts,
    creds: &Credentials,
    on_progress: impl FnMut(RemoteProgress) + Send + 'static,
) -> GitResult<FetchResult> {
    fetch_with_control(
        repo,
        opts,
        creds,
        Arc::new(RemoteCancellation::default()),
        on_progress,
    )
}

pub fn fetch_with_control(
    repo: &RepoHandle,
    opts: FetchOpts,
    creds: &Credentials,
    cancellation: Arc<RemoteCancellation>,
    on_progress: impl FnMut(RemoteProgress) + Send + 'static,
) -> GitResult<FetchResult> {
    cancellation.check()?;
    let reporter = Arc::new(Mutex::new(ProgressReporter::new(on_progress)));
    reporter
        .lock()
        .unwrap()
        .emit(RemoteStage::Connecting, 0, 0, 0);
    let start_time = std::time::Instant::now();

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let mut cmd = crate::silent_command("git");
        cmd.env("GIT_TERMINAL_PROMPT", "0");

        if let (Some(u), Some(p)) = (&creds.https_username, &creds.https_password) {
            if let Ok(Some(url)) = repo.with(|r| {
                Ok(r.find_remote(&opts.remote)
                    .ok()
                    .and_then(|rem| rem.url().map(|s| s.to_string())))
            }) {
                if let Some(base_domain) = url.strip_prefix("https://") {
                    let domain_only = base_domain.split('/').next().unwrap_or(base_domain);
                    let clean_domain = if let Some(idx) = domain_only.find('@') {
                        &domain_only[idx + 1..]
                    } else {
                        domain_only
                    };
                    let instead_of = format!(
                        "url.https://{}:{}@{}/.insteadOf=https://{}/",
                        u, p, clean_domain, clean_domain
                    );
                    cmd.arg("-c").arg(instead_of);
                }
            }
        }

        cmd.arg("fetch").arg("--progress").arg(&opts.remote);
        if opts.prune {
            cmd.arg("--prune");
        }
        if let Some(ref r) = opts.refspec {
            cmd.arg(r);
        }
        cmd.current_dir(&workdir);

        match opts.tags.as_str() {
            "all" => {
                cmd.arg("--tags");
            }
            "none" => {
                cmd.arg("--no-tags");
            }
            _ => {}
        }
        let native = run_git_with_progress(&mut cmd, reporter.clone(), cancellation.clone());
        if matches!(native, Err(GitError::Cancelled)) {
            return Err(GitError::Cancelled);
        }
        if let Ok(out) = native {
            if out.status.success() {
                let stderr = String::from_utf8_lossy(&out.stderr);
                let messages: Vec<String> = stderr
                    .lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect();

                tracing::info!(
                    "[GitPilot BE] ✅ Fetch completed via Native Git CLI (git fetch {}) in {:?}",
                    opts.remote,
                    start_time.elapsed()
                );

                return Ok(FetchResult {
                    ref_updates: Vec::new(),
                    progress: FetchProgress {
                        total_objects: None,
                        indexed_objects: 0,
                        received_objects: 0,
                        total_deltas: None,
                        messages,
                    },
                });
            }
            return Err(GitError::Invalid(
                String::from_utf8_lossy(&out.stderr).trim().to_string(),
            ));
        }
    }

    cancellation.check()?;
    let result = repo.with(|r| {
        let mut remote = r
            .find_remote(&opts.remote)
            .map_err(|_| GitError::Invalid(format!("remote '{}' not found", opts.remote)))?;

        let refspec_owned: String;
        let refspec: &str = if let Some(r) = opts.refspec.as_deref() {
            r
        } else {
            let arr = remote.fetch_refspecs().map_err(GitError::Git2)?;
            refspec_owned = arr
                .get(0)
                .map(|s| s.to_string())
                .unwrap_or_else(|| "+refs/heads/*:refs/remotes/*".to_string());
            refspec_owned.as_str()
        };

        let ref_updates: Arc<Mutex<Vec<RefUpdate>>> = Arc::new(Mutex::new(Vec::new()));
        let progress: Arc<Mutex<FetchProgress>> = Arc::new(Mutex::new(FetchProgress::default()));

        let mut remote_cb = RemoteCallbacks::new();
        if let Some(cb) = creds.clone().into_callbacks() {
            remote_cb = cb;
        }
        let progress_cb = Arc::clone(&progress);
        let sideband_reporter = reporter.clone();
        let sideband_cancellation = cancellation.clone();
        remote_cb.sideband_progress(move |msg| {
            sideband_reporter.lock().unwrap().record(msg);
            if let Ok(s) = std::str::from_utf8(msg) {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    progress_cb
                        .lock()
                        .unwrap()
                        .messages
                        .push(trimmed.to_string());
                }
            }
            !sideband_cancellation.is_requested()
        });
        let progress_tp = Arc::clone(&progress);
        let transfer_reporter = reporter.clone();
        let transfer_cancellation = cancellation.clone();
        remote_cb.transfer_progress(move |p| {
            transfer_reporter.lock().unwrap().transfer(&p);
            let mut g = progress_tp.lock().unwrap();
            g.total_objects = Some(p.total_objects());
            g.indexed_objects = p.indexed_objects();
            g.received_objects = p.received_objects();
            g.total_deltas = Some(p.total_deltas());
            !transfer_cancellation.is_requested()
        });
        let ref_updates_cb = Arc::clone(&ref_updates);
        let refs_reporter = reporter.clone();
        let refs_cancellation = cancellation.clone();
        remote_cb.update_tips(move |refname, old, new| {
            refs_reporter
                .lock()
                .unwrap()
                .emit(RemoteStage::UpdatingRefs, 0, 0, 0);
            ref_updates_cb.lock().unwrap().push(RefUpdate {
                name: refname.to_string(),
                old_oid: Some(old.to_string()),
                new_oid: Some(new.to_string()),
                read_only: refname.starts_with("refs/tags/"),
            });
            !refs_cancellation.is_requested()
        });

        let mut fetch_opts = FetchOptions::default();
        fetch_opts.remote_callbacks(remote_cb);
        fetch_opts.prune(if opts.prune {
            git2::FetchPrune::On
        } else {
            git2::FetchPrune::Off
        });
        fetch_opts.update_fetchhead(true);
        match opts.tags.as_str() {
            "all" => {
                fetch_opts.download_tags(git2::AutotagOption::All);
            }
            "none" => {
                fetch_opts.download_tags(git2::AutotagOption::None);
            }
            _ => {
                fetch_opts.download_tags(git2::AutotagOption::Auto);
            }
        }

        let specs: Vec<&str> = vec![refspec];
        remote
            .fetch(&specs, Some(&mut fetch_opts), None)
            .map_err(GitError::Git2)?;

        let collected_updates: Vec<RefUpdate> = ref_updates.lock().unwrap().drain(..).collect();
        let collected_progress: FetchProgress = {
            let p = progress.lock().unwrap();
            FetchProgress {
                total_objects: p.total_objects,
                indexed_objects: p.indexed_objects,
                received_objects: p.received_objects,
                total_deltas: p.total_deltas,
                messages: p.messages.clone(),
            }
        };
        Ok(FetchResult {
            ref_updates: collected_updates,
            progress: collected_progress,
        })
    });
    cancellation.check()?;
    result
}

// ----- Pull -----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PullResult {
    pub summary: String,
    pub ff: bool,
}

pub fn pull(repo: &RepoHandle, opts: PullOptions, creds: &Credentials) -> GitResult<PullResult> {
    pull_with_progress(repo, opts, creds, |_| {})
}

pub fn pull_with_progress(
    repo: &RepoHandle,
    opts: PullOptions,
    creds: &Credentials,
    on_progress: impl FnMut(RemoteProgress) + Send + 'static,
) -> GitResult<PullResult> {
    pull_with_control(
        repo,
        opts,
        creds,
        Arc::new(RemoteCancellation::default()),
        on_progress,
    )
}

pub fn pull_with_control(
    repo: &RepoHandle,
    opts: PullOptions,
    creds: &Credentials,
    cancellation: Arc<RemoteCancellation>,
    on_progress: impl FnMut(RemoteProgress) + Send + 'static,
) -> GitResult<PullResult> {
    cancellation.check()?;
    let reporter = Arc::new(Mutex::new(ProgressReporter::new(on_progress)));
    reporter
        .lock()
        .unwrap()
        .emit(RemoteStage::Connecting, 0, 0, 0);
    let start_time = std::time::Instant::now();

    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let mut cmd = crate::silent_command("git");
        cmd.env("GIT_TERMINAL_PROMPT", "0");

        if let (Some(u), Some(p)) = (&creds.https_username, &creds.https_password) {
            if let Ok(Some(url)) = repo.with(|r| {
                Ok(r.find_remote(&opts.remote)
                    .ok()
                    .and_then(|rem| rem.url().map(|s| s.to_string())))
            }) {
                if let Some(base_domain) = url.strip_prefix("https://") {
                    let domain_only = base_domain.split('/').next().unwrap_or(base_domain);
                    let clean_domain = if let Some(idx) = domain_only.find('@') {
                        &domain_only[idx + 1..]
                    } else {
                        domain_only
                    };
                    let instead_of = format!(
                        "url.https://{}:{}@{}/.insteadOf=https://{}/",
                        u, p, clean_domain, clean_domain
                    );
                    cmd.arg("-c").arg(instead_of);
                }
            }
        }

        cmd.args([
            "pull",
            "--progress",
            "--no-stat",
            &opts.remote,
            &opts.branch,
        ]);
        if opts.fast_forward {
            cmd.arg("--ff-only");
        }
        cmd.current_dir(&workdir);

        let native = run_git_with_progress(&mut cmd, reporter.clone(), cancellation.clone());
        if matches!(native, Err(GitError::Cancelled)) {
            return Err(GitError::Cancelled);
        }
        if let Ok(out) = native {
            if out.status.success() {
                let stdout = String::from_utf8_lossy(&out.stdout);
                let summary = stdout
                    .lines()
                    .next()
                    .unwrap_or("Pull completed")
                    .to_string();

                tracing::info!(
                    "[GitPilot BE] ✅ Pull completed via Native Git CLI (git pull {} {}) in {:?}",
                    opts.remote,
                    opts.branch,
                    start_time.elapsed()
                );

                return Ok(PullResult {
                    ff: stdout.lines().any(|line| line.trim() == "Fast-forward"),
                    summary,
                });
            }
            return Err(GitError::Invalid(
                String::from_utf8_lossy(&out.stderr).trim().to_string(),
            ));
        }
    }

    cancellation.check()?;
    let result = repo.with(|r| {
        let mut remote = r.find_remote(&opts.remote)?;

        let refspec_owned: String;
        let refspec: &str = {
            let arr = remote.fetch_refspecs().map_err(GitError::Git2)?;
            refspec_owned = arr
                .get(0)
                .map(|s| s.to_string())
                .unwrap_or_else(|| "+refs/heads/*:refs/remotes/*".to_string());
            refspec_owned.as_str()
        };

        let mut remote_cb = RemoteCallbacks::new();
        if let Some(cb) = creds.clone().into_callbacks() {
            remote_cb = cb;
        }

        let transfer_reporter = reporter.clone();
        let transfer_cancellation = cancellation.clone();
        remote_cb.transfer_progress(move |p| {
            transfer_reporter.lock().unwrap().transfer(&p);
            !transfer_cancellation.is_requested()
        });
        let sideband_reporter = reporter.clone();
        let sideband_cancellation = cancellation.clone();
        remote_cb.sideband_progress(move |msg| {
            sideband_reporter.lock().unwrap().record(msg);
            !sideband_cancellation.is_requested()
        });

        let mut fetch_opts = FetchOptions::default();
        fetch_opts.remote_callbacks(remote_cb);
        fetch_opts.update_fetchhead(true);
        fetch_opts.download_tags(git2::AutotagOption::Auto);

        let specs: Vec<&str> = vec![refspec];
        remote
            .fetch(&specs, Some(&mut fetch_opts), None)
            .map_err(GitError::Git2)?;

        cancellation.check()?;
        reporter.lock().unwrap().emit(RemoteStage::Merging, 0, 0, 0);
        let tracking_ref = format!("refs/remotes/{}/{}", opts.remote, opts.branch);
        let fetch_head = r.revparse_single(&tracking_ref)?.peel_to_commit()?;
        let head = r.head()?.peel_to_commit()?;
        let analysis = r.merge_analysis(&[])?;

        let short = |oid: git2::Oid| oid.to_string().chars().take(7).collect::<String>();

        // Fast-forward: move branch tip forward.
        if analysis.0.is_fast_forward() && opts.fast_forward {
            let ref_update = r.find_reference(&tracking_ref)?;
            let target_oid = ref_update
                .target()
                .ok_or_else(|| GitError::Invalid("tracking branch has no target Oid".into()))?;
            let target_commit = r.find_commit(target_oid)?;
            r.checkout_tree(
                target_commit.as_object(),
                Some(&mut CheckoutBuilder::new().force()),
            )?;
            let refname = format!("refs/heads/{}", opts.branch);
            r.set_head(&refname)?;
            return Ok(PullResult {
                ff: true,
                summary: format!("Fast-forward: {} → {}", short(head.id()), short(target_oid),),
            });
        }

        // Normal merge: create a merge commit.
        if analysis.0.is_normal() {
            let ancestor_oid = r.merge_base(head.id(), fetch_head.id())?;
            let ancestor_tree = r.find_commit(ancestor_oid)?.tree()?;
            let our_tree = head.tree()?;
            let their_tree = fetch_head.tree()?;

            let mut merge_index = r.merge_trees(&ancestor_tree, &our_tree, &their_tree, None)?;
            merge_index.write()?;
            let merge_tree_oid = merge_index.write_tree_to(r)?;
            let merge_tree = r.find_tree(merge_tree_oid)?;

            let sig = r.signature()?;
            let branch_label: String = r
                .head()
                .ok()
                .and_then(|h| h.shorthand().map(|s| s.to_string()))
                .unwrap_or_else(|| "HEAD".to_string());
            let msg = format!(
                "Merge remote-tracking branch '{}' into {}",
                tracking_ref, branch_label,
            );
            let merge_oid = r.commit(
                Some("HEAD"),
                &sig,
                &sig,
                &msg,
                &merge_tree,
                &[&head, &fetch_head],
            )?;

            r.checkout_head(Some(&mut CheckoutBuilder::new().force()))?;

            return Ok(PullResult {
                ff: false,
                summary: format!(
                    "Merged '{}' into {} (commit: {})",
                    opts.branch,
                    branch_label,
                    short(merge_oid),
                ),
            });
        }

        Err(GitError::Invalid("Cannot pull: nothing to merge.".into()))
    });
    cancellation.check()?;
    result
}

// ----- Reset -----

pub fn reset(repo: &RepoHandle, opts: ResetOptions) -> GitResult<()> {
    repo.with(|r| {
        let target = r.revparse_single(&opts.target)?;
        let target_commit = target
            .peel_to_commit()
            .map_err(|_| GitError::Invalid(format!("'{0}' is not a commit", opts.target)))?;

        if opts.paths.is_empty() {
            let mode = match opts.kind {
                ResetKind::Soft => ResetType::Soft,
                ResetKind::Mixed => ResetType::Mixed,
                ResetKind::Hard => ResetType::Hard,
            };
            let mut cb = CheckoutBuilder::new();
            if opts.kind == ResetKind::Hard {
                cb.force();
            }
            r.reset(&target, mode, Some(&mut cb))?;
        } else {
            let head = r.head()?.peel_to_commit()?;
            let head_tree = head.tree()?;
            let target_tree = target_commit.tree()?;

            let mut index = r.index()?;
            for path in &opts.paths {
                let p = std::path::Path::new(path);
                let _ = index.remove(p, 0);
                // Look up the entry from the target tree's OID and re-add.
                if let Ok(te) = target_tree.get_path(p) {
                    index.add_path(p).ok();
                    let _ = te;
                }
            }
            index.write()?;

            if opts.kind == ResetKind::Hard {
                r.checkout_tree(
                    target_commit.as_object(),
                    Some(&mut CheckoutBuilder::new().force()),
                )?;
                _ = (head_tree,);
            }
        }
        Ok(())
    })
}

// ----- Clean -----

pub fn clean(repo: &RepoHandle, opts: CleanOptions) -> GitResult<usize> {
    repo.with(|r| {
        let mut status_opts = git2::StatusOptions::new();
        status_opts
            .include_untracked(true)
            .recurse_untracked_dirs(true);
        if opts.ignored {
            status_opts.include_ignored(true);
        }

        let statuses = r.statuses(Some(&mut status_opts))?;
        let mut count = 0;

        for entry in statuses.iter() {
            let s = entry.status();
            let is_wt_new = s.contains(git2::Status::WT_NEW);
            if !is_wt_new {
                continue;
            }
            let path = entry.path().unwrap_or("");
            if !opts.paths.is_empty()
                && !opts
                    .paths
                    .iter()
                    .any(|p| path == p || path.starts_with(&format!("{p}/")))
            {
                continue;
            }
            let p = std::path::Path::new(path);
            if p.is_dir() && opts.dirs {
                std::fs::remove_dir_all(p).ok();
            } else {
                std::fs::remove_file(p).ok();
            }
            count += 1;
        }
        Ok(count)
    })
}

// ----- Stash -----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StashEntry {
    pub index: usize,
    pub message: Option<String>,
    pub parent_oid: Option<String>,
    pub oid: String,
    #[serde(default)]
    pub timestamp: i64,
    #[serde(default)]
    pub branch: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StashDetail {
    pub index: usize,
    pub oid: String,
    pub message: Option<String>,
    pub timestamp: i64,
    pub branch: Option<String>,
    pub files: Vec<crate::diff::FileDiff>,
}

fn parse_branch_from_stash_message(msg: Option<&str>) -> Option<String> {
    let msg = msg?.trim();
    if let Some(rest) = msg.strip_prefix("WIP on ") {
        if let Some((b, _)) = rest.split_once(':') {
            return Some(b.trim().to_string());
        }
    }
    if let Some(rest) = msg.strip_prefix("On ") {
        if let Some((b, _)) = rest.split_once(':') {
            return Some(b.trim().to_string());
        }
    }
    None
}

pub fn stash_save(repo: &RepoHandle, opts: StashSaveOptions) -> GitResult<Option<StashEntry>> {
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let mut cmd = crate::silent_command("git");
        cmd.args(["stash", "push"]);
        if opts.staged_only {
            cmd.arg("--staged");
        }
        if let Some(ref m) = opts.message {
            if !m.trim().is_empty() {
                cmd.args(["-m", m.trim()]);
            }
        }
        if opts.include_tracked && !opts.staged_only {
            cmd.arg("-u");
        }
        if opts.keep_index && !opts.staged_only {
            cmd.arg("--keep-index");
        }
        if !opts.paths.is_empty() {
            cmd.arg("--");
            for p in &opts.paths {
                cmd.arg(p);
            }
        }
        cmd.current_dir(&workdir);

        if let Ok(out) = cmd.output() {
            if out.status.success() {
                if let Ok(stashes) = stash_list(repo) {
                    tracing::info!("[GitPilot BE] ✅ Stash saved via Native Git CLI");
                    return Ok(stashes.into_iter().next());
                }
            } else {
                let err = String::from_utf8_lossy(&out.stderr);
                let stdout = String::from_utf8_lossy(&out.stdout);
                let msg = if !err.trim().is_empty() {
                    err.trim().to_string()
                } else if !stdout.trim().is_empty() {
                    stdout.trim().to_string()
                } else {
                    "Failed to save stash".to_string()
                };
                return Err(GitError::Invalid(msg));
            }
        }
    }

    repo.with_mut(|r| {
        let sig = r
            .signature()
            .or_else(|_| git2::Signature::now("user", "user@example.com"))
            .map_err(|e| GitError::Invalid(format!("signature for stash: {e}")))?;

        let mut flags = git2::StashFlags::DEFAULT;
        if opts.include_tracked {
            flags |= git2::StashFlags::INCLUDE_UNTRACKED;
        }
        if opts.keep_index {
            flags |= git2::StashFlags::KEEP_INDEX;
        }

        let oid = r
            .stash_save2(&sig, opts.message.as_deref(), Some(flags))
            .map_err(GitError::Git2)?;

        if oid.is_zero() {
            return Ok(None);
        }
        let commit = r.find_commit(oid)?;
        let msg = commit.message().map(|m| m.trim().to_string());
        let branch = parse_branch_from_stash_message(msg.as_deref());
        Ok(Some(StashEntry {
            index: 0,
            message: msg,
            parent_oid: commit.parent_id(0).ok().map(|p| p.to_string()),
            oid: oid.to_string(),
            timestamp: commit.time().seconds(),
            branch,
        }))
    })
}

pub fn stash_list(repo: &RepoHandle) -> GitResult<Vec<StashEntry>> {
    let oids: Vec<(usize, git2::Oid)> = repo.with_mut(|r| {
        let mut oids = Vec::new();
        r.stash_foreach(|idx, _msg, oid| {
            oids.push((idx, *oid));
            true
        })?;
        Ok(oids)
    })?;

    repo.with(|r| {
        let mut entries = Vec::new();
        for (idx, oid) in oids {
            if let Ok(commit) = r.find_commit(oid) {
                let msg = commit.message().map(|m| m.trim().to_string());
                let branch = parse_branch_from_stash_message(msg.as_deref());
                entries.push(StashEntry {
                    index: idx,
                    message: msg,
                    parent_oid: commit.parent_id(0).ok().map(|p| p.to_string()),
                    oid: oid.to_string(),
                    timestamp: commit.time().seconds(),
                    branch,
                });
            }
        }
        Ok(entries)
    })
}

pub fn stash_drop(repo: &RepoHandle, index: usize) -> GitResult<()> {
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let stash_ref = format!("stash@{{{index}}}");
        let out = crate::silent_command("git")
            .args(["stash", "drop", &stash_ref])
            .current_dir(&workdir)
            .output();
        if let Ok(out) = out {
            if out.status.success() {
                tracing::info!("[GitPilot BE] ✅ Stash dropped via Native Git CLI: {stash_ref}");
                return Ok(());
            } else {
                let err = String::from_utf8_lossy(&out.stderr);
                return Err(GitError::Invalid(err.trim().to_string()));
            }
        }
    }

    repo.with_mut(|r| r.stash_drop(index).map_err(GitError::Git2))
}

pub fn stash_pop(repo: &RepoHandle, index: usize, reinstate_index: bool) -> GitResult<()> {
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let stash_ref = format!("stash@{{{index}}}");
        let mut cmd = crate::silent_command("git");
        cmd.args(["stash", "pop"]);
        if reinstate_index {
            cmd.arg("--index");
        }
        cmd.arg(&stash_ref);
        cmd.current_dir(&workdir);
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                tracing::info!("[GitPilot BE] ✅ Stash popped via Native Git CLI: {stash_ref}");
                return Ok(());
            } else {
                let err = String::from_utf8_lossy(&out.stderr);
                let stdout = String::from_utf8_lossy(&out.stdout);
                let msg = if !err.trim().is_empty() {
                    err.trim().to_string()
                } else if !stdout.trim().is_empty() {
                    stdout.trim().to_string()
                } else {
                    format!("Failed to pop stash {stash_ref}")
                };
                return Err(GitError::Invalid(msg));
            }
        }
    }

    repo.with_mut(|r| {
        let mut opts = git2::StashApplyOptions::new();
        if reinstate_index {
            opts.reinstantiate_index();
        }
        r.stash_pop(index, Some(&mut opts)).map_err(GitError::Git2)
    })
}

pub fn stash_apply(repo: &RepoHandle, index: usize, reinstate_index: bool) -> GitResult<()> {
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let stash_ref = format!("stash@{{{index}}}");
        let mut cmd = crate::silent_command("git");
        cmd.args(["stash", "apply"]);
        if reinstate_index {
            cmd.arg("--index");
        }
        cmd.arg(&stash_ref);
        cmd.current_dir(&workdir);
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                tracing::info!("[GitPilot BE] ✅ Stash applied via Native Git CLI: {stash_ref}");
                return Ok(());
            } else {
                let err = String::from_utf8_lossy(&out.stderr);
                let stdout = String::from_utf8_lossy(&out.stdout);
                let msg = if !err.trim().is_empty() {
                    err.trim().to_string()
                } else if !stdout.trim().is_empty() {
                    stdout.trim().to_string()
                } else {
                    format!("Failed to apply stash {stash_ref}")
                };
                return Err(GitError::Invalid(msg));
            }
        }
    }

    repo.with_mut(|r| {
        let mut opts = git2::StashApplyOptions::new();
        if reinstate_index {
            opts.reinstantiate_index();
        }
        r.stash_apply(index, Some(&mut opts))
            .map_err(GitError::Git2)
    })
}

pub fn stash_branch(repo: &RepoHandle, index: usize, branch_name: &str) -> GitResult<()> {
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let stash_ref = format!("stash@{{{index}}}");
        let mut cmd = crate::silent_command("git");
        cmd.args(["stash", "branch", branch_name, &stash_ref]);
        cmd.current_dir(&workdir);
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                tracing::info!(
                    "[GitPilot BE] ✅ Stash branch created: {branch_name} from {stash_ref}"
                );
                return Ok(());
            } else {
                let err = String::from_utf8_lossy(&out.stderr);
                let stdout = String::from_utf8_lossy(&out.stdout);
                let msg = if !err.trim().is_empty() {
                    err.trim().to_string()
                } else if !stdout.trim().is_empty() {
                    stdout.trim().to_string()
                } else {
                    format!("Failed to create branch from stash {stash_ref}")
                };
                return Err(GitError::Invalid(msg));
            }
        }
    }

    Err(GitError::Invalid(
        "Git CLI required to create branch from stash".into(),
    ))
}

pub fn stash_clear(repo: &RepoHandle) -> GitResult<()> {
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let mut cmd = crate::silent_command("git");
        cmd.args(["stash", "clear"]);
        cmd.current_dir(&workdir);
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                tracing::info!("[GitPilot BE] ✅ Stashes cleared via Native Git CLI");
                return Ok(());
            }
        }
    }

    repo.with_mut(|r| {
        while r.stash_drop(0).is_ok() {}
        Ok(())
    })
}

pub fn stash_show(repo: &RepoHandle, index: usize) -> GitResult<StashDetail> {
    let stash_ref = format!("stash@{{{index}}}");
    if let Ok(Some(workdir)) = repo.with(|r| Ok(r.workdir().map(|p| p.to_path_buf()))) {
        let log_cmd = crate::silent_command("git")
            .args(["log", "-1", "--format=%H%x00%s%x00%at", &stash_ref])
            .current_dir(&workdir)
            .output();

        let show_cmd = crate::silent_command("git")
            .args(["stash", "show", "-p", "-u", &stash_ref])
            .current_dir(&workdir)
            .output();

        if let (Ok(l_out), Ok(s_out)) = (log_cmd, show_cmd) {
            if l_out.status.success() && s_out.status.success() {
                let l_str = String::from_utf8_lossy(&l_out.stdout);
                let parts: Vec<&str> = l_str.trim().split('\0').collect();
                let oid = parts.first().unwrap_or(&"").to_string();
                let msg = parts.get(1).map(|s| s.to_string());
                let timestamp = parts
                    .get(2)
                    .and_then(|s| s.parse::<i64>().ok())
                    .unwrap_or(0);
                let branch = parse_branch_from_stash_message(msg.as_deref());

                let diff_str = String::from_utf8_lossy(&s_out.stdout);
                let files = crate::ai_diff::parse_unified_diff(&diff_str);

                return Ok(StashDetail {
                    index,
                    oid,
                    message: msg,
                    timestamp,
                    branch,
                    files,
                });
            }
        }
    }

    // Libgit2 fallback
    repo.with_mut(|r| {
        let mut target_oid = None;
        let mut target_msg = None;
        r.stash_foreach(|idx, msg, oid| {
            if idx == index {
                target_oid = Some(*oid);
                target_msg = Some(msg.to_string());
                false
            } else {
                true
            }
        })?;

        let oid =
            target_oid.ok_or_else(|| GitError::Invalid(format!("Stash #{index} not found")))?;
        let commit = r.find_commit(oid)?;
        let stash_tree = commit.tree()?;
        let parent = commit.parent(0).ok();
        let parent_tree = parent.as_ref().and_then(|p| p.tree().ok());

        let mut diff_opts = git2::DiffOptions::new();
        let diff = r.diff_tree_to_tree(
            parent_tree.as_ref(),
            Some(&stash_tree),
            Some(&mut diff_opts),
        )?;
        let files = crate::diff::collect_deltas(diff, true)?;

        Ok(StashDetail {
            index,
            oid: oid.to_string(),
            message: commit
                .message()
                .map(|m| m.trim().to_string())
                .or(target_msg),
            timestamp: commit.time().seconds(),
            branch: parse_branch_from_stash_message(commit.message()),
            files,
        })
    })
}

// ----- Clone -----

/// Validates that a clone destination path is safe to clone into.
/// - If `dest` does not exist: returns `Ok(false)` (directory does not exist yet; safe to create).
/// - If `dest` exists and is an empty directory: returns `Ok(true)` (safe to clone into).
/// - If `dest` exists and is a file or a non-empty directory: returns `Err(GitError::Invalid(...))`.
pub fn check_clone_destination_safe(dest: &std::path::Path) -> GitResult<bool> {
    if !dest.exists() {
        return Ok(false);
    }
    if !dest.is_dir() {
        return Err(GitError::Invalid(format!(
            "Destination path '{}' already exists and is not a directory.",
            dest.display()
        )));
    }
    let mut entries = std::fs::read_dir(dest).map_err(GitError::Io)?;
    if entries.next().is_some() {
        return Err(GitError::Invalid(format!(
            "Destination path '{}' already exists and is not an empty directory.",
            dest.display()
        )));
    }
    Ok(true)
}

pub fn clone(url: &str, dest: &std::path::Path, creds: &Credentials) -> GitResult<()> {
    let dest_existed_before = check_clone_destination_safe(dest)?;
    let mut builder = RepoBuilder::new();
    if let Some(remote_cb) = creds.clone().into_callbacks() {
        let mut fetch_opts = FetchOptions::default();
        fetch_opts.remote_callbacks(remote_cb);
        builder.fetch_options(fetch_opts);
    }
    if let Err(e) = builder.clone(url, dest) {
        if !dest_existed_before && dest.exists() {
            let _ = std::fs::remove_dir_all(dest);
        }
        return Err(GitError::Git2(e));
    }
    Ok(())
}

/// Returns `true` if a working `git` CLI is available on `PATH`. Used
/// by the clone-with-progress code path to decide between the native
/// git CLI (preferred — supports `--progress`, real subprocess cancel,
/// consistent with how push / fetch already work) and the in-process
/// libgit2 fallback.
pub fn is_git_cli_available() -> bool {
    if let Ok(out) = crate::silent_command("git").arg("--version").output() {
        return out.status.success();
    }
    false
}

/// Identifies the currently-running clone operation. Stored in
/// `ACTIVE_CLONE_TOKEN` so the cancel command can ask the running fetch
/// callback to bail out on the next progress poll. A non-zero value
/// indicates "a clone is in flight"; zero means "idle".
///
/// We don't use the libgit2 fetch thread's pid (unlike push, where we
/// shell out to the `git` CLI) — libgit2 runs the fetch on whatever
/// thread invoked `RepoBuilder::clone`. Cancellation is therefore
/// cooperative: the `transfer_progress` callback consults the atomic
/// flag and returns a non-zero error code on the next poll to abort
/// the fetch cleanly.
static ACTIVE_CLONE_TOKEN: AtomicU32 = AtomicU32::new(0);

/// Returns true if a clone was in flight (i.e. cancellation was
/// requested). The flag is reset so the next `cancel_active_clone()`
/// call returns false unless another clone started in the meantime.
pub fn cancel_active_clone() -> bool {
    let prev = ACTIVE_CLONE_TOKEN.swap(0, Ordering::SeqCst);
    if prev != 0 {
        // Only attempt process kill if the value is plausibly a real
        // PID (PIDs are > 100 in practice on every supported platform).
        // This avoids accidentally killing PID 1 (init/systemd) on
        // Unix-like systems when the libgit2 sentinel was stored.
        if prev > 100 {
            kill_process_tree(prev);
        }
        tracing::info!(
            "[GitPilot BE] 🛑 Cancelling active clone process PID/token: {}",
            prev
        );
    }
    prev != 0
}

/// Returns the current `ACTIVE_CLONE_TOKEN` value without resetting
/// it. Used by the app layer to mirror the in-flight PID into its
/// per-clone registry so `cancel_clone(token)` can find the right
/// subprocess to kill. Returns `None` when no clone is in flight
/// (token == 0) or when the libgit2 sentinel is in place (token == 1).
pub fn active_clone_pid() -> Option<u32> {
    let v = ACTIVE_CLONE_TOKEN.load(Ordering::SeqCst);
    if v > 100 {
        Some(v)
    } else {
        None
    }
}

/// Send `taskkill /F /T` (Windows) or `kill -9` (Unix) so the entire
/// process tree dies. `git clone` spawns helpers like `git-remote-https`
/// and `git-index-pack` that survive a bare `kill` of the parent.
fn kill_process_tree(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let _ = crate::silent_command("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = crate::silent_command("kill")
            .args(["-9", &pid.to_string()])
            .output();
    }
}

/// Per-call progress context shared between the libgit2 callbacks and
/// the closure we hand to the frontend layer. We use a plain struct +
/// `Mutex` because the callbacks only ever run on the same thread that
/// called `clone_with_progress` (libgit2 is single-threaded for a
/// single fetch).
struct CloneProgressCtx {
    received: u64,
    total: u64,
    /// Stage description from libgit2 (e.g. "Counting objects",
    /// "Receiving objects", "Resolving deltas"). Useful for the UI
    /// to label the spinner with something more descriptive than
    /// just a percentage.
    stage: String,
    /// Set by `cancel_active_clone()` so the transfer callback knows
    /// to abort on its next poll.
    cancelled: Arc<AtomicU32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CloneProgress {
    pub received_objects: u64,
    pub total_objects: u64,
    pub received_bytes: u64,
    pub indexed_objects: u64,
    pub total_deltas: u64,
    pub indexed_deltas: u64,
    pub stage: String,
    pub percent: u8,
}

/// Clone a repository and emit progress updates through `on_progress`.
///
/// **Engine selection:** if a `git` CLI binary is available on `PATH`,
/// we shell out to `git clone --progress` and parse stderr line-by-line
/// for `(current/total)` object counts. Cancellation works by killing
/// the child process (PID stored in `ACTIVE_CLONE_TOKEN`).
///
/// If no CLI is available, we fall back to libgit2's `RepoBuilder::clone`
/// driven by a `transfer_progress` callback. Cancellation is cooperative:
/// the callback polls `cancel_flag` and returns `false` to abort.
///
/// Both paths share the same `CloneProgress` shape so the frontend
/// doesn't have to care which engine produced a given event.
pub fn clone_with_progress<F>(
    url: &str,
    dest: &std::path::Path,
    creds: &Credentials,
    cancel_flag: Arc<AtomicU32>,
    on_progress: F,
) -> GitResult<()>
where
    F: FnMut(CloneProgress) + Send + 'static,
{
    // Reset the cancel flag in case the user previously cancelled a
    // different clone — without this, the new clone would abort
    // immediately under the libgit2 path.
    cancel_flag.store(0, Ordering::SeqCst);

    let dest_existed_before = check_clone_destination_safe(dest)?;

    let result = if is_git_cli_available() {
        tracing::info!("[GitPilot BE] Cloning {} via Native Git CLI", url);
        // CLI path: pass a dummy cancel flag (unused since CLI uses
        // PID-based kill); we need to satisfy the Arc<AtomicU32> parameter
        // so both engine functions share the same call signature.
        let dummy_flag = Arc::new(std::sync::atomic::AtomicU32::new(0));
        clone_with_cli_progress(
            url,
            dest,
            creds,
            dummy_flag,
            dest_existed_before,
            on_progress,
        )
    } else {
        tracing::info!(
            "[GitPilot BE] git CLI not found on PATH, falling back to libgit2 for clone"
        );
        clone_with_libgit2_progress(
            url,
            dest,
            creds,
            cancel_flag.clone(),
            dest_existed_before,
            on_progress,
        )
    };

    // Always clear the global token + cancel flag on exit so subsequent
    // clones start with a clean slate even if this one was cancelled.
    ACTIVE_CLONE_TOKEN.store(0, Ordering::SeqCst);
    cancel_flag.store(0, Ordering::SeqCst);

    result
}

/// Shell out to `git clone --progress` and parse stderr for object
/// counts. Mirrors the implementation in `push_with_progress` so the
/// cancellation UX and progress parser feel familiar across features.
fn clone_with_cli_progress<F>(
    url: &str,
    dest: &std::path::Path,
    creds: &Credentials,
    _cancel_flag: Arc<std::sync::atomic::AtomicU32>,
    dest_existed_before: bool,
    on_progress: F,
) -> GitResult<()>
where
    F: FnMut(CloneProgress) + Send + 'static,
{
    let mut cmd = crate::silent_command("git");
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("GCM_INTERACTIVE", "never");

    if let (Some(u), Some(p)) = (&creds.https_username, &creds.https_password) {
        if let Some(base_domain) = url.strip_prefix("https://") {
            let domain_only = base_domain.split('/').next().unwrap_or(base_domain);
            let clean_domain = if let Some(idx) = domain_only.find('@') {
                &domain_only[idx + 1..]
            } else {
                domain_only
            };
            let instead_of = format!(
                "url.https://{}:{}@{}/.insteadOf=https://{}/",
                u, p, clean_domain, clean_domain
            );
            cmd.arg("-c").arg(&instead_of);
        }
    }

    cmd.arg("clone").arg("--progress").arg(url).arg(dest);

    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent)?;
        }
    }

    cmd.stderr(std::process::Stdio::piped());
    cmd.stdout(std::process::Stdio::null());

    // Wrap `on_progress` in Arc<Mutex<Option<F>>> so we can call it
    // from the reader thread (which is a std::thread, not a tokio task).
    // `FnMut(CloneProgress) + Send` is the same bound `push_with_progress`
    // uses for its callback — callers must satisfy it, which they do.
    let on_progress = Arc::new(Mutex::new(Some(on_progress)));

    let mut child = cmd
        .spawn()
        .map_err(|e| GitError::Invalid(format!("failed to spawn `git clone`: {e}")))?;

    let pid = child.id();
    ACTIVE_CLONE_TOKEN.store(pid, Ordering::SeqCst);

    if let Some(stderr) = child.stderr.take() {
        let cb = Arc::clone(&on_progress);
        let reader_thread = std::thread::spawn(move || {
            use std::io::Read;
            let mut reader = std::io::BufReader::new(stderr);
            let mut buf = Vec::with_capacity(256);
            let mut byte = [0u8; 1];
            loop {
                match reader.read(&mut byte) {
                    Ok(0) => break,
                    Ok(_) => {}
                    Err(_) => break,
                }
                let b = byte[0];
                if b == b'\r' || b == b'\n' {
                    if buf.is_empty() {
                        continue;
                    }
                    let line = String::from_utf8_lossy(&buf).to_string();
                    let (stage, curr, total) = parse_git_clone_progress_line(&line);
                    if let (Some(c), Some(t)) = (curr, total) {
                        if t > 0 {
                            let percent = ((c as f64 / t as f64) * 100.0).min(100.0) as u8;
                            if let Ok(mut guard) = cb.lock() {
                                if let Some(ref mut f) = *guard {
                                    f(CloneProgress {
                                        received_objects: c,
                                        total_objects: t,
                                        received_bytes: 0,
                                        indexed_objects: 0,
                                        total_deltas: 0,
                                        indexed_deltas: 0,
                                        stage,
                                        percent,
                                    });
                                }
                            }
                        }
                    }
                    buf.clear();
                } else {
                    buf.push(b);
                }
            }
        });

        let out = child.wait_with_output();
        let _ = reader_thread.join();

        match out {
            Ok(out) if out.status.success() => {
                tracing::info!(
                    "[GitPilot BE] ✅ Clone completed via Native Git CLI: {}",
                    url
                );
                Ok(())
            }
            Ok(out) => {
                let stderr_msg = String::from_utf8_lossy(&out.stderr).to_string();
                if !dest_existed_before && dest.exists() {
                    let _ = std::fs::remove_dir_all(dest);
                }
                Err(GitError::Invalid(format!("git clone failed: {stderr_msg}")))
            }
            Err(e) => {
                if !dest_existed_before && dest.exists() {
                    let _ = std::fs::remove_dir_all(dest);
                }
                Err(GitError::Io(e))
            }
        }
    } else {
        let status = child.wait().map_err(GitError::Io)?;
        ACTIVE_CLONE_TOKEN.store(0, Ordering::SeqCst);
        if !status.success() && !dest_existed_before && dest.exists() {
            let _ = std::fs::remove_dir_all(dest);
        }
        if status.success() {
            Ok(())
        } else {
            Err(GitError::Invalid(format!(
                "git clone exited with code {:?}",
                status.code()
            )))
        }
    }
}

/// Parse a single line from `git clone --progress` stderr into a
/// (stage, current, total) triple.
fn parse_git_clone_progress_line(line: &str) -> (String, Option<u64>, Option<u64>) {
    let stage = if line.contains("Counting objects") {
        "Counting objects"
    } else if line.contains("Compressing objects") {
        "Compressing objects"
    } else if line.contains("Receiving objects") {
        "Receiving objects"
    } else if line.contains("Resolving deltas") {
        "Resolving deltas"
    } else if line.contains("Checking out") {
        "Checking out files"
    } else {
        return (String::new(), None, None);
    };

    if let Some(open) = line.find('(') {
        if let Some(slash) = line[open..].find('/') {
            if let Some(close) = line[open + slash..].find(')') {
                let curr_str = line[open + 1..open + slash].trim();
                let tot_str = line[open + slash + 1..open + slash + close].trim();
                if let (Ok(c), Ok(t)) = (curr_str.parse::<u64>(), tot_str.parse::<u64>()) {
                    return (stage.to_string(), Some(c), Some(t));
                }
            }
        }
    }
    (stage.to_string(), None, None)
}

fn clone_with_libgit2_progress<F>(
    url: &str,
    dest: &std::path::Path,
    creds: &Credentials,
    cancel_flag: Arc<AtomicU32>,
    dest_existed_before: bool,
    mut on_progress: F,
) -> GitResult<()>
where
    F: FnMut(CloneProgress) + Send + 'static,
{
    ACTIVE_CLONE_TOKEN.store(1, Ordering::SeqCst);

    let progress = Arc::new(Mutex::new(CloneProgressCtx {
        received: 0,
        total: 0,
        stage: "Preparing".to_string(),
        cancelled: cancel_flag.clone(),
    }));

    let progress_for_transfer = progress.clone();

    let mut callbacks = if let Some(cb) = creds.clone().into_callbacks() {
        cb
    } else {
        RemoteCallbacks::new()
    };
    callbacks.transfer_progress(move |stats| {
        let mut ctx = progress_for_transfer
            .lock()
            .expect("progress mutex poisoned");

        if ctx.cancelled.load(Ordering::SeqCst) != 0 {
            tracing::info!(
                "[GitPilot BE] 🛑 Clone aborted by user (libgit2 cancellation flag set)"
            );
            return false;
        }

        let received = stats.received_objects() as u64;
        let total = stats.total_objects() as u64;
        let bytes = stats.received_bytes() as u64;
        ctx.received = received;
        ctx.total = total;
        ctx.stage = "Receiving objects".to_string();

        let percent = if total > 0 {
            ((received as f64 / total as f64) * 100.0).min(100.0) as u8
        } else {
            0
        };

        let p = CloneProgress {
            received_objects: received,
            total_objects: total,
            received_bytes: bytes,
            indexed_objects: stats.indexed_objects() as u64,
            total_deltas: stats.total_deltas() as u64,
            indexed_deltas: stats.indexed_deltas() as u64,
            stage: ctx.stage.clone(),
            percent,
        };
        drop(ctx);
        on_progress(p);
        true
    });

    let mut fetch_opts = FetchOptions::default();
    fetch_opts.remote_callbacks(callbacks);

    let mut builder = RepoBuilder::new();
    builder.fetch_options(fetch_opts);

    match builder.clone(url, dest) {
        Ok(_repo) => Ok(()),
        Err(e) => {
            if cancel_flag.load(Ordering::SeqCst) != 0 {
                if !dest_existed_before && dest.exists() {
                    let _ = std::fs::remove_dir_all(dest);
                }
                return Err(GitError::Invalid(
                    "Clone cancelled by user (libgit2 fallback)".to_string(),
                ));
            }
            if !dest_existed_before && dest.exists() {
                let _ = std::fs::remove_dir_all(dest);
            }
            Err(GitError::Git2(e))
        }
    }
}

// ----- Tag Operations -----

pub fn list_tags(repo: &RepoHandle) -> GitResult<Vec<TagInfo>> {
    repo.with(|r| {
        let mut tags = Vec::new();
        let tag_names = match r.tag_names(None) {
            Ok(tn) => tn,
            Err(_) => return Ok(tags),
        };
        for name in tag_names.iter().flatten() {
            let refname = format!("refs/tags/{}", name);
            let Ok(obj) = r.revparse_single(&refname) else {
                continue;
            };
            // Peel annotated tags to the underlying commit OID so callers can match
            // tag targets directly against commit history SHAs.
            let target_oid = obj
                .peel_to_commit()
                .map(|c| c.id().to_string())
                .unwrap_or_else(|_| obj.id().to_string());
            let mut message = None;
            let mut tagger_name = None;
            let mut tagger_email = None;
            if let Ok(tag) = obj.peel_to_tag() {
                message = tag.message().map(|s| s.to_string());
                if let Some(sig) = tag.tagger() {
                    tagger_name = sig.name().map(|s| s.to_string());
                    tagger_email = sig.email().map(|s| s.to_string());
                }
            }
            tags.push(TagInfo {
                name: name.to_string(),
                target_oid,
                message,
                tagger_name,
                tagger_email,
            });
        }
        Ok(tags)
    })
}

pub fn create_tag(
    repo: &RepoHandle,
    name: &str,
    message: Option<&str>,
    target_oid: Option<&str>,
    author: Option<(&str, &str)>,
) -> GitResult<()> {
    let configured = if author.is_none() && message.is_some_and(|msg| !msg.trim().is_empty()) {
        Some(crate::config_remote::identity(repo)?)
    } else {
        None
    };
    repo.with(|r| {
        let target_obj = match target_oid {
            Some(oid_str) if !oid_str.trim().is_empty() => {
                let oid = git2::Oid::from_str(oid_str.trim())?;
                r.find_object(oid, None)?
            }
            _ => {
                let head = r.head()?;
                head.peel(git2::ObjectType::Commit)?
            }
        };

        if let Some(msg) = message.filter(|m| !m.trim().is_empty()) {
            let (aname, aemail) = match author {
                Some((name, email)) => (name.trim(), email.trim()),
                None => {
                    let identity = configured.as_ref().expect("identity was resolved");
                    (
                        identity.name.as_deref().unwrap_or("").trim(),
                        identity.email.as_deref().unwrap_or("").trim(),
                    )
                }
            };
            if aname.is_empty() || aemail.is_empty() {
                return Err(GitError::Invalid(
                    "Configure Git user.name and user.email before creating an annotated tag"
                        .into(),
                ));
            }
            let sig = git2::Signature::now(aname, aemail)?;
            r.tag(name, &target_obj, &sig, msg, true)?;
        } else {
            r.tag_lightweight(name, &target_obj, true)?;
        }
        Ok(())
    })
}

pub fn delete_tag(repo: &RepoHandle, name: &str) -> GitResult<()> {
    repo.with(|r| r.tag_delete(name).map_err(GitError::Git2))
}

pub fn list_remote_tags(
    repo: &RepoHandle,
    remote_name: &str,
    creds: &Credentials,
) -> GitResult<Vec<String>> {
    repo.with(|r| {
        let mut remote = r.find_remote(remote_name)?;
        let mut remote_cb = RemoteCallbacks::new();
        if let Some(cb) = creds.clone().into_callbacks() {
            remote_cb = cb;
        }
        let connection = remote.connect_auth(git2::Direction::Fetch, Some(remote_cb), None)?;
        let refs = connection.list()?;
        let mut tag_names = Vec::new();
        for head in refs {
            let name = head.name();
            if name.starts_with("refs/tags/") {
                let clean = name
                    .trim_start_matches("refs/tags/")
                    .strip_suffix("^{}")
                    .unwrap_or(name.trim_start_matches("refs/tags/"));
                let s = clean.to_string();
                if !tag_names.contains(&s) {
                    tag_names.push(s);
                }
            }
        }
        Ok(tag_names)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff::{diff, DiffStatus, DiffTarget};
    use tempfile::TempDir;

    fn progress_test_commit(repo: &git2::Repository, content: &str) -> git2::Oid {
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
            content,
            &tree,
            &parents,
        )
        .unwrap()
    }

    #[test]
    fn cancel_stalled_native_remote_operations_preserves_working_edits() {
        use std::net::TcpListener;
        use std::time::{Duration, Instant};
        for operation in ["fetch", "pull", "push"] {
            let dir = TempDir::new().unwrap();
            let repo = git2::Repository::init(dir.path()).unwrap();
            repo.set_head("refs/heads/main").unwrap();
            let original = progress_test_commit(&repo, "committed");
            std::fs::write(dir.path().join("file.txt"), "unsaved local edit").unwrap();
            let server = TcpListener::bind("127.0.0.1:0").unwrap();
            server.set_nonblocking(true).unwrap();
            let remote_url = format!("http://{}/repo.git", server.local_addr().unwrap());
            repo.remote("origin", &remote_url).unwrap();
            repo.config().unwrap().set_str("http.proxy", "").unwrap();
            let cancellation = Arc::new(RemoteCancellation::default());
            let token = cancellation.clone();
            let (done, wait_done) = std::sync::mpsc::channel();
            // Accept the actual Git HTTP child, but never send a response/progress.
            let server_thread = std::thread::spawn(move || {
                let start = Instant::now();
                loop {
                    if let Ok((connection, _)) = server.accept() {
                        std::thread::sleep(Duration::from_millis(50));
                        token.request();
                        let _ = wait_done.recv_timeout(Duration::from_secs(5));
                        drop(connection);
                        return true;
                    }
                    if start.elapsed() > Duration::from_secs(5) {
                        token.request();
                        return false;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            });
            let handle = RepoHandle::open(dir.path()).unwrap();
            let start = Instant::now();
            let cancelled = if operation == "pull" {
                matches!(
                    pull_with_control(
                        &handle,
                        PullOptions {
                            remote: "origin".into(),
                            branch: "main".into(),
                            fast_forward: true,
                        },
                        &Credentials::default(),
                        cancellation,
                        |_| {}
                    ),
                    Err(GitError::Cancelled)
                )
            } else if operation == "push" {
                matches!(
                    push_with_control(
                        &handle,
                        PushOpts {
                            remote: "origin".into(),
                            branch: "main".into(),
                            force: false,
                            set_upstream: false,
                            extra_refspecs: vec![],
                        },
                        &Credentials::default(),
                        cancellation,
                        |_| {}
                    ),
                    Err(GitError::Cancelled)
                )
            } else {
                matches!(
                    fetch_with_control(
                        &handle,
                        FetchOpts {
                            remote: "origin".into(),
                            refspec: None,
                            prune: true,
                            tags: "auto".into(),
                        },
                        &Credentials::default(),
                        cancellation,
                        |_| {}
                    ),
                    Err(GitError::Cancelled)
                )
            };
            let _ = done.send(());
            assert!(
                server_thread.join().unwrap(),
                "Git must reach the test remote"
            );
            assert!(
                cancelled,
                "cancellation must not fall back and retry the operation"
            );
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "cancel must interrupt an idle connection"
            );
            assert_eq!(repo.head().unwrap().target(), Some(original));
            assert_eq!(
                std::fs::read_to_string(dir.path().join("file.txt")).unwrap(),
                "unsaved local edit"
            );
        }
    }

    #[test]
    fn native_fetch_and_pull_report_progress_and_preserve_git_results() {
        let dir = TempDir::new().unwrap();
        let source_path = dir.path().join("source");
        let source = git2::Repository::init(&source_path).unwrap();
        source.set_head("refs/heads/main").unwrap();
        progress_test_commit(&source, "initial");
        let remote_url = url::Url::from_directory_path(&source_path)
            .unwrap()
            .to_string();
        let clone_path = dir.path().join("clone");
        let cloned = git2::Repository::clone(&remote_url, &clone_path).unwrap();
        let handle = RepoHandle::open(&clone_path).unwrap();
        let second = progress_test_commit(&source, "second");
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        fetch_with_progress(
            &handle,
            FetchOpts {
                remote: "origin".into(),
                refspec: None,
                prune: true,
                tags: "auto".into(),
            },
            &Credentials::default(),
            move |p| sink.lock().unwrap().push(p),
        )
        .unwrap();
        assert_eq!(
            cloned.refname_to_id("refs/remotes/origin/main").unwrap(),
            second
        );
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .any(|p| p.percentage == Some(100)));

        let third = progress_test_commit(&source, "third");
        events.lock().unwrap().clear();
        let sink = events.clone();
        let result = pull_with_progress(
            &handle,
            PullOptions {
                remote: "origin".into(),
                branch: "main".into(),
                fast_forward: true,
            },
            &Credentials::default(),
            move |p| sink.lock().unwrap().push(p),
        )
        .unwrap();
        assert!(result.ff);
        assert_eq!(cloned.head().unwrap().target(), Some(third));
        assert_eq!(
            std::fs::read_to_string(clone_path.join("file.txt")).unwrap(),
            "third"
        );
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .any(|p| p.percentage == Some(100)));
        assert!(pull_with_progress(
            &handle,
            PullOptions {
                remote: "origin".into(),
                branch: "main".into(),
                fast_forward: true,
            },
            &Credentials::default(),
            |_| {}
        )
        .is_ok());

        // A refused fast-forward must return the Git error without retrying a merge.
        let local = progress_test_commit(&cloned, "local change");
        progress_test_commit(&source, "remote change");
        let error = pull_with_progress(
            &handle,
            PullOptions {
                remote: "origin".into(),
                branch: "main".into(),
                fast_forward: true,
            },
            &Credentials::default(),
            |_| {},
        )
        .unwrap_err();
        assert!(error.to_string().contains("fast-forward"));
        assert_eq!(cloned.head().unwrap().target(), Some(local));
        assert_eq!(
            std::fs::read_to_string(clone_path.join("file.txt")).unwrap(),
            "local change"
        );
    }

    #[test]
    fn native_push_reports_progress_pushes_tags_and_preserves_rejections() {
        let dir = TempDir::new().unwrap();
        let local_path = dir.path().join("local");
        let remote_path = dir.path().join("remote.git");
        let local = git2::Repository::init(&local_path).unwrap();
        local.set_head("refs/heads/main").unwrap();
        let first = progress_test_commit(&local, "first");
        let remote = git2::Repository::init_bare(&remote_path).unwrap();
        let remote_url = url::Url::from_directory_path(&remote_path)
            .unwrap()
            .to_string();
        local.remote("origin", &remote_url).unwrap();
        local
            .reference("refs/tags/v1", first, true, "test")
            .unwrap();
        let handle = RepoHandle::open(&local_path).unwrap();
        let options = |force| PushOpts {
            remote: "origin".into(),
            branch: "main".into(),
            force,
            set_upstream: true,
            extra_refspecs: vec!["refs/tags/v1:refs/tags/v1".into()],
        };
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let result = push_with_control(
            &handle,
            options(false),
            &Credentials::default(),
            Arc::new(RemoteCancellation::default()),
            move |p| sink.lock().unwrap().push(p),
        )
        .unwrap();
        assert_eq!(
            result.updated_refs[0].local_oid.as_deref(),
            Some(first.to_string().as_str())
        );
        assert_eq!(remote.refname_to_id("refs/heads/main").unwrap(), first);
        assert_eq!(remote.refname_to_id("refs/tags/v1").unwrap(), first);
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .any(|p| p.stage == RemoteStage::WritingObjects && p.percentage == Some(100)));
        let second = progress_test_commit(&local, "second");
        push(&handle, options(false), &Credentials::default()).unwrap();
        local
            .reference("refs/heads/main", first, true, "diverge")
            .unwrap();
        let divergent = progress_test_commit(&local, "divergent");
        assert!(matches!(
            push(&handle, options(false), &Credentials::default()),
            Err(GitError::Push(_))
        ));
        assert_eq!(remote.refname_to_id("refs/heads/main").unwrap(), second);
        push(&handle, options(true), &Credentials::default()).unwrap();
        assert_eq!(remote.refname_to_id("refs/heads/main").unwrap(), divergent);
        // Release pushes also use explicit tag refs, force updates and deletions.
        local
            .reference("refs/tags/v1", divergent, true, "move tag")
            .unwrap();
        push(
            &handle,
            PushOpts {
                remote: "origin".into(),
                branch: "refs/tags/v1".into(),
                force: true,
                set_upstream: false,
                extra_refspecs: vec![],
            },
            &Credentials::default(),
        )
        .unwrap();
        assert_eq!(remote.refname_to_id("refs/tags/v1").unwrap(), divergent);
        push(
            &handle,
            PushOpts {
                remote: "origin".into(),
                branch: ":refs/tags/v1".into(),
                force: true,
                set_upstream: false,
                extra_refspecs: vec![],
            },
            &Credentials::default(),
        )
        .unwrap();
        assert!(remote.find_reference("refs/tags/v1").is_err());
    }

    #[test]
    fn annotated_tag_uses_real_identity() {
        let dir = TempDir::new().unwrap();
        let raw = git2::Repository::init(dir.path()).unwrap();
        let handle = RepoHandle::open(dir.path()).unwrap();
        std::fs::write(dir.path().join("file.txt"), "release").unwrap();
        stage(&handle, &["file.txt".into()]).unwrap();
        commit(
            &handle,
            CommitOptions {
                message: "initial".into(),
                author_name: "Commit Author".into(),
                author_email: "commit@example.com".into(),
                amend: false,
                stage_all: false,
            },
        )
        .unwrap();
        let mut config = raw.config().unwrap();
        config.set_str("user.name", "").unwrap();
        config.set_str("user.email", "").unwrap();
        assert!(create_tag(&handle, "missing", Some("Release"), None, None).is_err());
        assert!(raw.find_reference("refs/tags/missing").is_err());
        // Lightweight tags do not require a tagger.
        create_tag(&handle, "lightweight", None, None, None).unwrap();
        config.set_str("user.name", "Configured Author").unwrap();
        config
            .set_str("user.email", "configured@example.com")
            .unwrap();
        create_tag(&handle, "configured", Some("Release"), None, None).unwrap();
        create_tag(
            &handle,
            "explicit",
            Some("Release"),
            None,
            Some(("Selected Author", "selected@example.com")),
        )
        .unwrap();
        let tags = list_tags(&handle).unwrap();
        for (name, author, email) in [
            ("configured", "Configured Author", "configured@example.com"),
            ("explicit", "Selected Author", "selected@example.com"),
        ] {
            let tag = tags.iter().find(|tag| tag.name == name).unwrap();
            assert_eq!(tag.tagger_name.as_deref(), Some(author));
            assert_eq!(tag.tagger_email.as_deref(), Some(email));
        }
    }

    #[test]
    fn test_stage_deleted_file() {
        let dir = TempDir::new().unwrap();
        let repo_path = dir.path();
        let _git_repo = git2::Repository::init(repo_path).unwrap();

        // 1. Create a file and commit it
        let file_path = repo_path.join("to_delete.txt");
        std::fs::write(&file_path, "hello world").unwrap();

        let handle = RepoHandle::open(repo_path).unwrap();
        stage(&handle, &["to_delete.txt".to_string()]).unwrap();
        commit(
            &handle,
            CommitOptions {
                message: "initial commit".into(),
                author_name: "Test".into(),
                author_email: "test@example.com".into(),
                amend: false,
                stage_all: false,
            },
        )
        .unwrap();

        // 2. Delete the file from working tree
        std::fs::remove_file(&file_path).unwrap();

        // 3. Stage the deleted file
        stage(&handle, &["to_delete.txt".to_string()]).unwrap();

        // 4. Verify staged changes show deleted status
        let diffs = diff(&handle, DiffTarget::IndexVsHead).unwrap();
        assert_eq!(diffs.len(), 1);
        assert_eq!(diffs[0].path, "to_delete.txt");
        assert_eq!(diffs[0].status, DiffStatus::Deleted);
    }

    #[test]
    fn test_stage_untracked_files() {
        let dir = TempDir::new().unwrap();
        let repo_path = dir.path();
        let _git_repo = git2::Repository::init(repo_path).unwrap();
        let handle = RepoHandle::open(repo_path).unwrap();

        std::fs::write(repo_path.join("file1.txt"), "hello").unwrap();
        std::fs::write(repo_path.join("file2.txt"), "world").unwrap();

        stage(&handle, &["*".to_string()]).unwrap();

        let status = crate::status::scan(&handle).unwrap();
        assert_eq!(status.staged_count, 2);
        assert_eq!(status.untracked_count, 0);
    }
}
