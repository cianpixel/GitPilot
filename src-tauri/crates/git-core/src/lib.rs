//! gitpilot-git-core: pure git operations using libgit2.
//!
//! This crate is intentionally framework-agnostic (no Tauri, no async runtime
//! leaking). It exposes synchronous operations that the `app` crate can run
//! inside a Tokio blocking pool.

pub mod ai_diff;
pub mod branch;
pub mod config_remote;
pub mod diff;
pub mod history_ops;
pub mod log;
pub mod ops;
pub mod remote_progress;
pub mod search;
pub mod show;
pub mod status;
pub mod worktree;

pub use ai_diff::{build_ai_diff, build_ai_diff_with_options, AiDiffPayload};
pub use branch::{
    BranchInfo, BranchMutationResult, BranchSummary, CreateBranchInput, DeleteBranchInput,
    RenameBranchInput, SwitchBranchInput,
};
pub use config_remote::{
    add_remote, identity, list_remotes, remove_remote, set_identity, set_remote_url, GitIdentity,
    RemoteInfo,
};
pub use diff::{
    diff_uninitialized_directory, read_file_content, read_file_content_direct, FileContent,
    FileDiff,
};
pub use history_ops::{
    checkout_file_from_commit, cherry_pick as cherry_pick_commit, reset_to as history_ops_reset_to,
    revert as revert_commit, CherryPickResult, RevertResult,
};
pub use log::{CommitInfo, CommitLog};
pub use ops::{
    create_tag, delete_files, discard_changes, ignore_path, list_tags, CleanOptions, CommitOptions,
    Credentials, FetchOpts, FetchProgress, FetchResult, PullOptions, PullResult, PushOpts,
    PushResult, RefUpdate, ResetKind, ResetOptions, StashDetail, StashEntry, StashSaveOptions,
    TagInfo, UpdatedRef,
};
pub use search::{
    preview_replace_file, replace_in_project, replace_single_match, search_in_project,
    PreviewReplaceInput, PreviewReplaceResult, ReplaceProjectInput, ReplaceResult,
    ReplaceSingleMatchInput, SearchFileResult, SearchMatch, SearchProjectInput,
    SearchProjectResult,
};
pub use show::{show as show_commit, CommitDetail};
pub use status::{
    read_project_directory, scan_project_tree, scan_uninitialized_directory, FileStatus,
    ProjectFileEntry, StatusEntry, WorkingTreeStatus,
};
pub use worktree::{
    worktree_add, worktree_list, worktree_lock, worktree_prune, worktree_remove, worktree_unlock,
    AddWorktreeInput, LockWorktreeInput, PruneWorktreeInput, RemoveWorktreeInput,
    UnlockWorktreeInput, WorktreeInfo,
};

/// Create a std::process::Command with CREATE_NO_WINDOW on Windows OS so background operations never pop up console windows.
pub fn silent_command<S: AsRef<std::ffi::OsStr>>(program: S) -> std::process::Command {
    #[allow(unused_mut)]
    let mut cmd = std::process::Command::new(program);
    cmd.env("GCM_INTERACTIVE", "never");
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum GitError {
    #[error("not a git repository: {0}")]
    NotARepository(PathBuf),

    #[error("libgit2 error: {0}")]
    Git2(#[from] git2::Error),

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("path does not exist: {0}")]
    PathNotFound(PathBuf),

    #[error("authentication required")]
    AuthRequired,

    #[error("invalid input: {0}")]
    Invalid(String),

    #[error("operation cancelled")]
    Cancelled,

    #[error("push failed: {0}")]
    Push(String),

    #[error("{0}")]
    Generic(String),
}

pub type GitResult<T> = Result<T, GitError>;

/// A handle to an opened git repository.
///
/// Cloning is cheap (libgit2 wraps a refcount). Internally we keep a path so we
/// can re-open the repository on demand (libgit2 is fully reentrant).
#[derive(Debug, Clone)]
pub struct RepoHandle {
    path: PathBuf,
}

impl RepoHandle {
    /// Open an existing repository at `path` (which can be either the working
    /// tree root or any subdirectory).
    pub fn open(path: impl AsRef<Path>) -> GitResult<Self> {
        let path = path.as_ref().to_path_buf();
        if !path.exists() {
            return Err(GitError::PathNotFound(path));
        }
        // Probe first to surface a clean error if path is not a repo.
        git2::Repository::discover(&path)?;
        Ok(Self { path })
    }

    /// Open the repository that owns the current working directory.
    pub fn discover() -> GitResult<Self> {
        let cwd = std::env::current_dir()?;
        let path = git2::Repository::discover(&cwd)?
            .workdir()
            .map(Path::to_path_buf)
            .unwrap_or(cwd);
        Ok(Self { path })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Borrow the underlying libgit2 repository for the duration of `f`.
    ///
    /// libgit2 is reentrant; multiple opens are cheap. We deliberately do not
    /// hold a long-lived `Repository` because `Send` requires interior
    /// mutability plumbing we don't need.
    pub fn with<F, R>(&self, f: F) -> GitResult<R>
    where
        F: FnOnce(&git2::Repository) -> GitResult<R>,
    {
        let repo = git2::Repository::discover(&self.path)?;
        f(&repo)
    }

    /// Mutable borrow of the underlying libgit2 repository. Required for
    /// stash operations and other mutations that need `&mut Repository`.
    pub fn with_mut<F, R>(&self, f: F) -> GitResult<R>
    where
        F: FnOnce(&mut git2::Repository) -> GitResult<R>,
    {
        let mut repo = git2::Repository::discover(&self.path)?;
        f(&mut repo)
    }

    /// Resolve the on-disk display name (last path segment).
    pub fn display_name(&self) -> String {
        self.path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("repo")
            .to_string()
    }

    /// Initialize a new git repository at the given path.
    pub fn init(path: impl AsRef<Path>) -> GitResult<Self> {
        let path = path.as_ref().to_path_buf();
        if !path.exists() {
            return Err(GitError::PathNotFound(path));
        }
        git2::Repository::init(&path)?;
        Ok(Self { path })
    }

    /// Check if the given path is inside a git repository.
    pub fn is_repo(path: impl AsRef<Path>) -> bool {
        git2::Repository::discover(path.as_ref()).is_ok()
    }
}
