/**
 * Type-safe wrapper over Tauri's `invoke` and event listeners.
 *
 * We deliberately do NOT auto-generate types from Rust: keeping this file
 * hand-written keeps the dependency surface small and lets us evolve the
 * commands without rebuilding the TypeScript types on every change.
 */

import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { startDrag as tauriStartDrag } from "@crabnebula/tauri-plugin-drag";
import { getSingleActivePush, withPushOperation, withRepoOperation } from "./repoActivity";

// ----- Health -----

export function ping(): Promise<string> {
  return tauriInvoke<string>("ping");
}

// ----- App updates -----

export interface AppUpdateInfo {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string;
  release_notes: string | null;
}

export function checkAppUpdate(): Promise<AppUpdateInfo> {
  return tauriInvoke<AppUpdateInfo>("check_app_update");
}

// ----- Accounts -----

export type Provider = "github" | "gitlab";

export interface AccountView {
  id: string;
  provider: Provider;
  username: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  created_at: string;
  is_current: boolean;
  is_default: boolean;
}

export interface AddAccountInput {
  provider: Provider;
  username: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  token: string;
  is_default?: boolean | null;
}

export interface UpdateAccountInput {
  username?: string;
  email?: string;
  display_name?: string;
  avatar_url?: string | null;
  token?: string;
  is_default?: boolean | null;
}

export const accounts = {
  list: () => tauriInvoke<AccountView[]>("list_accounts"),
  add: (input: AddAccountInput) =>
    tauriInvoke<AccountView>("add_account", { input }),
  update: (id: string, input: UpdateAccountInput) =>
    tauriInvoke<AccountView>("update_account", { id, input }),
  setDefault: (id: string | null) =>
    tauriInvoke<void>("set_default_account", { id }),
  remove: (id: string) => tauriInvoke<void>("remove_account", { id }),
  current: () => tauriInvoke<AccountView | null>("current_account"),
  /** Touch last_used_at so the next app launch restores this account. */
  touch: (id: string) => tauriInvoke<void>("touch_account", { id }),
};

// ----- Repos -----

export interface RepoRecord {
  id: string;
  path: string;
  name: string;
  settings: {
    default_branch: string | null;
    preferred_account_id: string | null;
    push_mode: string;
  };
  added_at: string;
  last_scanned_at: string | null;
}

export type FileStatus = "staged" | "unstaged" | "untracked" | "conflicted";
export type ChangeType =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "typechange"
  | "untracked"
  | "conflicted";
export type DiffTarget =
  | "working_tree_vs_index"
  | "index_vs_head"
  | "working_tree_vs_head";

export interface StatusEntry {
  path: string;
  status: FileStatus;
  change_type?: ChangeType;
}

export interface WorkingTreeStatus {
  entries: StatusEntry[];
  staged_count: number;
  unstaged_count: number;
  untracked_count: number;
}

export interface CommitInfo {
  id: string;
  short_id: string;
  author_name: string;
  author_email: string;
  timestamp: number;
  summary: string;
  body: string | null;
  parent_ids: string[];
  /** Names of branches / tags pointing at this commit (only populated
   *  when the backend was asked to walk all refs). */
  refs: string[];
  /** True if this commit is the exact local HEAD commit */
  is_head?: boolean;
  /** True when this commit exists on remote (e.g. origin/main after fetch) and is not in local HEAD yet */
  is_unpulled?: boolean;
  /** True when this commit is in local HEAD and has not been pushed to remote yet */
  is_unpushed?: boolean;
}

export interface CommitLog {
  commits: CommitInfo[];
  total: number;
  has_more: boolean;
}

export interface CommitStats {
  files_changed: number;
  insertions: number;
  deletions: number;
}

export interface CommitDetail {
  id: string;
  short_id: string;
  author_name: string;
  author_email: string;
  committer_name: string;
  committer_email: string;
  timestamp: number;
  summary: string;
  body: string | null;
  parent_ids: string[];
  /** Branch / tag names that point at this commit (best effort). */
  refs: string[];
  /** File-level diff this commit introduces vs its first parent. */
  files: FileDiff[];
  stats?: CommitStats | null;
}

export interface FileDiff {
  path: string;
  old_path: string | null;
  status:
    | "modified"
    | "added"
    | "deleted"
    | "renamed"
    | "copied"
    | "untracked";
  hunks: {
    old_start: number;
    old_lines: number;
    new_start: number;
    new_lines: number;
    lines: {
      kind: "context" | "add" | "delete";
      old_lineno: number | null;
      new_lineno: number | null;
      content: string;
    }[];
  }[];
}

export interface FileContent {
  content: string;
  is_binary: boolean;
  is_too_large?: boolean;
  size: number;
  exists: boolean;
  data_url?: string | null;
}

export interface PathTypeInfo {
  path: string;
  is_dir: boolean;
  exists: boolean;
  name: string;
}

export const repos = {
  list: () => tauriInvoke<RepoRecord[]>("list_repos"),
  add: (path: string) =>
    tauriInvoke<RepoRecord>("add_repo", { input: { path } }),
  inspectPaths: (paths: string[]) =>
    tauriInvoke<PathTypeInfo[]>("inspect_paths", { paths }),
  remove: (id: string) => tauriInvoke<void>("remove_repo", { id }),
  removeAll: () => tauriInvoke<void>("remove_all_repos"),
  init: (path: string) => tauriInvoke<void>("git_init", { repoPath: path }),
  isRepo: (path: string) => tauriInvoke<boolean>("is_git_repo", { path }),
  scanStatus: (repoPath: string) =>
    tauriInvoke<WorkingTreeStatus>("scan_status", { repoPath }),
  commitLog: (
    repoPath: string,
    limit = 100,
    branch: string | null = null,
    allRefs = false,
  ) =>
    tauriInvoke<CommitLog>("commit_log", {
      repoPath,
      limit,
      branch,
      allRefs,
    }),
  diff: (repoPath: string, target?: DiffTarget) =>
    tauriInvoke<FileDiff[]>("diff", { repoPath, target: target ?? null }),
  readFileContent: (repoPath: string, path: string, revision?: string) =>
    tauriInvoke<FileContent>("read_file_content", {
      repoPath,
      path,
      revision: revision ?? null,
    }),
  stage: (repoPath: string, paths: string[]) =>
    tauriInvoke<void>("stage", { input: { repo_path: repoPath, paths } }),
  unstage: (repoPath: string, paths: string[]) =>
    tauriInvoke<void>("unstage", { input: { repo_path: repoPath, paths } }),
  stageHunk: (repoPath: string, patch: string, reverse = false) =>
    tauriInvoke<void>("stage_hunk", { input: { repo_path: repoPath, patch, reverse } }),
  discardChanges: (repoPath: string, paths: string[], isStaged = false) =>
    tauriInvoke<void>("discard_changes", {
      input: { repo_path: repoPath, paths, is_staged: isStaged },
    }),
  ignorePath: (repoPath: string, pattern: string) =>
    tauriInvoke<void>("ignore_path", {
      input: { repo_path: repoPath, pattern },
    }),
  deleteFiles: (repoPath: string, paths: string[]) =>
    tauriInvoke<void>("delete_files", {
      input: { repo_path: repoPath, paths },
    }),
  openInFileManager: (repoPath: string, relPath?: string | null) =>
    tauriInvoke<void>("open_in_file_manager", {
      input: {
        repo_path: repoPath,
        rel_path: relPath ?? null,
      },
    }),
  openInEditor: (repoPath: string, relPath: string) =>
    tauriInvoke<void>("open_in_editor", {
      input: {
        repo_path: repoPath,
        rel_path: relPath,
      },
    }),
  commit: (input: {
    repo_path: string;
    message: string;
    author_name: string;
    author_email: string;
    amend?: boolean;
    stage_all?: boolean;
  }) => tauriInvoke<string>("commit", { input }),
  clone: (url: string, dest: string, accountId?: string | null) =>
    tauriInvoke<void>("clone", {
      input: { url, dest, account_id: accountId ?? null },
    }),
  /**
   * Clone a repository while emitting `repo://clone-progress` events.
   * Returns a numeric token the caller can use to cancel the specific
   * clone via `cancelClone(token)`. The Promise resolves once the
   * clone finishes (success or cancellation).
   */
  cloneWithProgress: (
    url: string,
    dest: string,
    accountId?: string | null,
  ) =>
    tauriInvoke<number>("clone_with_progress", {
      input: { url, dest, account_id: accountId ?? null },
    }),
  /**
   * Cancel an in-flight clone. `token` is the value returned by
   * `cloneWithProgress`; pass `null` to cancel whichever clone is
   * currently in flight (used as a fallback when the caller doesn't
   * yet know the token).
   */
  cancelClone: (token: number | null) =>
    tauriInvoke<boolean>("cancel_clone", { token }),
  checkCloneDestination: (dest: string) =>
    tauriInvoke<CloneDestCheck>("check_clone_destination", { dest }),
  branchInfo: (repoPath: string) =>
    tauriInvoke<BranchInfo>("branch_info", { repoPath }),
  isGitCliAvailable: () => tauriInvoke<boolean>("is_git_cli_available"),
  /** Persist which account is preferred for a specific repo. */
  setPreferredAccount: (repoId: string, accountId: string | null) =>
    tauriInvoke<void>("set_repo_preferred_account", { repoId, accountId }),
  watchRepo: (repoPath: string) =>
    tauriInvoke<void>("watch_repo", { repoPath }),
  unwatchRepo: (repoPath?: string | null) =>
    tauriInvoke<void>("unwatch_repo", { repoPath: repoPath ?? null }),
};

export interface RepoFsChangeEvent {
  repo_path: string;
  paths?: string[];
}

export async function onRepoFsChange(
  handler: (event: RepoFsChangeEvent) => void,
): Promise<UnlistenFn> {
  return listen<RepoFsChangeEvent>("repo://fs-change", (e) => handler(e.payload));
}

export interface CloneDestCheck {
  path: string;
  exists: boolean;
  is_dir: boolean;
  is_empty: boolean;
  can_clone: boolean;
  reason?: string | null;
}

export interface BranchInfo {
  name: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Commits ahead of origin/{branch} (works even without upstream set) */
  unpushed: number;
  /** Commits behind origin/{branch} (works even without upstream set) */
  unpulled: number;
}

export interface TagInfo {
  name: string;
  target_oid: string;
  message: string | null;
  tagger_name: string | null;
  tagger_email: string | null;
}

export interface CreateTagInput {
  repo_path: string;
  name: string;
  message?: string | null;
  target_oid?: string | null;
  author_name?: string | null;
  author_email?: string | null;
}

export const tags = {
  list: (repoPath: string) =>
    tauriInvoke<TagInfo[]>("list_tags", { repoPath }),
  listRemote: (repoPath: string, remote?: string, accountId?: string | null) =>
    tauriInvoke<string[]>("list_remote_tags", { repoPath, remote: remote ?? "origin", accountId }),
  create: (input: CreateTagInput) =>
    tauriInvoke<void>("create_tag", { input }),
  delete: (repoPath: string, name: string) =>
    tauriInvoke<void>("delete_tag", { repoPath, name }),
  bumpVersion: (repoPath: string, newVersion: string) =>
    tauriInvoke<string[]>("bump_project_version", { repoPath, newVersion }),
};

// ----- Per-repo git config + remotes -----

export interface GitIdentity {
  name: string | null;
  email: string | null;
}

export interface RemoteInfo {
  name: string;
  url: string;
  push_url: string | null;
}

export const git = {
  identity: (repoPath: string) =>
    tauriInvoke<GitIdentity>("git_identity", { repoPath }),
  globalIdentity: () =>
    tauriInvoke<GitIdentity>("git_global_identity"),
  setIdentity: (
    repoPath: string,
    name: string | null,
    email: string | null,
  ) =>
    tauriInvoke<void>("git_set_identity", {
      input: { repo_path: repoPath, name, email },
    }),
  remotes: (repoPath: string) =>
    tauriInvoke<RemoteInfo[]>("git_remotes", { repoPath }),
  addRemote: (repoPath: string, name: string, url: string) =>
    tauriInvoke<void>("git_add_remote", {
      input: { repo_path: repoPath, name, url, push_url: null },
    }),
  removeRemote: (repoPath: string, name: string) =>
    tauriInvoke<void>("git_remove_remote", {
      input: { repo_path: repoPath, name, url: "", push_url: null },
    }),
  setRemoteUrl: (
    repoPath: string,
    name: string,
    url: string,
    pushUrl: string | null,
  ) =>
    tauriInvoke<void>("git_set_remote_url", {
      input: {
        repo_path: repoPath,
        name,
        url,
        push_url: pushUrl,
      },
    }),
};

// ----- Push / Fetch / Pull -----

export interface PushResult {
  updated_refs: UpdatedRef[];
}

export interface UpdatedRef {
  ref_name: string;
  local_oid: string | null;
  remote_oid: string | null;
}

export interface FetchProgress {
  total_objects: number | null;
  indexed_objects: number;
  received_objects: number;
  total_deltas: number | null;
  messages: string[];
}

export interface FetchResult {
  ref_updates: RefUpdate[];
  progress: FetchProgress;
}

export interface RefUpdate {
  name: string;
  old_oid: string | null;
  new_oid: string | null;
  read_only: boolean;
}

export interface PullResult {
  summary: string;
  ff: boolean;
}

export const remote = {
  cancel: (repoPath: string, operationId: string) =>
    tauriInvoke<boolean>("cancel_remote_operation", { repoPath, operationId }),
  push: (input: {
    repo_path: string;
    operation_id?: string;
    remote: string;
    branch: string;
    force?: boolean;
    /** Additional refspecs pushed in the same transaction (e.g. tags alongside branch). */
    extra_refspecs?: string[];
    /** Account id to use for HTTPS auth (e.g. GitHub PAT). */
    account_id?: string | null;
  }) => {
    const operationId = input.operation_id ?? crypto.randomUUID();
    return withPushOperation(input.repo_path, operationId, () =>
      tauriInvoke<PushResult>("push", { input: { ...input, operation_id: operationId } }));
  },
  cancelPush: (repoPath: string) => {
    const operationId = getSingleActivePush(repoPath);
    return operationId ? remote.cancel(repoPath, operationId) : Promise.resolve(false);
  },
  fetch: (input: {
    repo_path: string;
    operation_id?: string;
    remote: string;
    refspec?: string | null;
    prune?: boolean;
    tags?: "auto" | "all" | "none";
    /** Account id to use for HTTPS auth. */
    account_id?: string | null;
  }) => withRepoOperation(input.repo_path, () => tauriInvoke<FetchResult>("fetch", { input })),
  pull: (input: {
    repo_path: string;
    operation_id?: string;
    remote: string;
    branch: string;
    fast_forward?: boolean;
    /** Account id to use for HTTPS auth. */
    account_id?: string | null;
  }) => withRepoOperation(input.repo_path, () => tauriInvoke<PullResult>("pull", { input })),
};

// ----- Reset / Clean -----

export type ResetKind = "soft" | "mixed" | "hard";

export interface ResetOptions {
  target: string;
  kind?: ResetKind;
  paths?: string[];
}

export interface CleanOptions {
  paths?: string[];
  dirs?: boolean;
  ignored?: boolean;
}

export const reset = (repoPath: string, input: ResetOptions) =>
  tauriInvoke<void>("reset", { repoPath, input });
export const clean = (repoPath: string, input: CleanOptions) =>
  tauriInvoke<number>("clean", { repoPath, input });

// ----- Stash -----

export interface StashEntry {
  index: number;
  message: string | null;
  parent_oid: string | null;
  oid: string;
  timestamp?: number;
  branch?: string | null;
}

export interface StashSaveOptions {
  message?: string | null;
  include_tracked?: boolean;
  include_untracked?: boolean;
  keep_index?: boolean;
  staged_only?: boolean;
  paths?: string[];
}

export interface StashDetail {
  index: number;
  oid: string;
  message: string | null;
  timestamp: number;
  branch: string | null;
  files: FileDiff[];
}

export const stash = {
  save: (repoPath: string, input: StashSaveOptions) =>
    tauriInvoke<StashEntry | null>("stash_save", { repoPath, input }),
  list: (repoPath: string) =>
    tauriInvoke<StashEntry[]>("stash_list", { repoPath }),
  show: (repoPath: string, index: number) =>
    tauriInvoke<StashDetail>("stash_show", {
      input: { repo_path: repoPath, index },
    }),
  apply: (repoPath: string, index: number, reinstateIndex?: boolean) =>
    tauriInvoke<void>("stash_apply", {
      input: {
        repo_path: repoPath,
        index,
        reinstate_index: reinstateIndex ?? false,
      },
    }),
  pop: (repoPath: string, index: number, reinstateIndex?: boolean) =>
    tauriInvoke<void>("stash_pop", {
      input: {
        repo_path: repoPath,
        index,
        reinstate_index: reinstateIndex ?? false,
      },
    }),
  branch: (repoPath: string, index: number, branchName: string) =>
    tauriInvoke<void>("stash_branch", {
      input: {
        repo_path: repoPath,
        index,
        branch_name: branchName,
      },
    }),
  drop: (repoPath: string, index: number) =>
    tauriInvoke<void>("stash_drop", {
      input: { repo_path: repoPath, index },
    }),
  clear: (repoPath: string) =>
    tauriInvoke<void>("stash_clear", { repoPath }),
};

// ----- Worktree -----

export interface WorktreeInfo {
  path: string;
  head_oid: string;
  branch: string | null;
  is_detached: boolean;
  is_locked: boolean;
  lock_reason: string | null;
  is_prunable: boolean;
  prune_reason: string | null;
  is_main: boolean;
}

export interface AddWorktreeInput {
  repo_path: string;
  path: string;
  branch?: string | null;
  new_branch?: string | null;
  detach?: boolean;
  lock?: boolean;
  lock_reason?: string | null;
}

export interface RemoveWorktreeInput {
  repo_path: string;
  worktree_path: string;
  force?: boolean;
  delete_directory?: boolean;
  delete_branch?: string | null;
}

export interface LockWorktreeInput {
  repo_path: string;
  worktree_path: string;
  reason?: string | null;
}

export interface UnlockWorktreeInput {
  repo_path: string;
  worktree_path: string;
}

export interface PruneWorktreeInput {
  repo_path: string;
}

export const worktree = {
  list: (repoPath: string) =>
    tauriInvoke<WorktreeInfo[]>("worktree_list", { repoPath }),
  add: (input: AddWorktreeInput) =>
    tauriInvoke<WorktreeInfo>("worktree_add", { input }),
  remove: (input: RemoveWorktreeInput) =>
    tauriInvoke<void>("worktree_remove", { input }),
  lock: (input: LockWorktreeInput) =>
    tauriInvoke<void>("worktree_lock", { input }),
  unlock: (input: UnlockWorktreeInput) =>
    tauriInvoke<void>("worktree_unlock", { input }),
  prune: (repoPath: string) =>
    tauriInvoke<void>("worktree_prune", { input: { repo_path: repoPath } }),
};

// ----- History: show + per-commit ops -----

export interface CherryPickResult {
  new_oid: string | null;
  conflicts: string[];
}

export interface RevertResult {
  new_oid: string | null;
  conflicts: string[];
}

export interface GitHubActionsContext {
  repo_path: string;
  account_id: string;
  remote_name: string;
}

export interface GitHubWorkflow {
  id: number;
  name: string;
  path: string;
  state: string;
}

export interface GitHubWorkflowRun {
  id: number;
  name: string | null;
  display_title: string;
  head_branch: string | null;
  head_sha: string;
  run_number: number;
  run_attempt: number;
  event: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
}

export interface GitHubWorkflowJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  steps: { name: string; number: number; status: string; conclusion: string | null }[];
}

export type GitHubActionsMutation =
  | { kind: "dispatch"; workflow_id: number; git_ref: string; inputs: Record<string, unknown> }
  | { kind: "rerun" | "rerun_failed" | "cancel"; run_id: number };

export const githubActions = {
  overview: (context: GitHubActionsContext) => tauriInvoke<{ repository: string; workflows: GitHubWorkflow[] }>("github_actions_overview", { context }),
  runs: (context: GitHubActionsContext, workflowId: number | null, page: number) => tauriInvoke<{ total_count: number; workflow_runs: GitHubWorkflowRun[] }>("github_actions_runs", { context, workflowId, page }),
  jobs: (context: GitHubActionsContext, runId: number) => tauriInvoke<GitHubWorkflowJob[]>("github_actions_jobs", { context, runId }),
  logs: (context: GitHubActionsContext, jobId: number) => tauriInvoke<{ text: string; truncated: boolean }>("github_actions_logs", { context, jobId }),
  mutate: (context: GitHubActionsContext, mutation: GitHubActionsMutation) => tauriInvoke<void>("github_actions_mutate", { context, mutation }),
};

export const history = {
  compareToHead: (repoPath: string, oid: string) =>
    tauriInvoke<string>("git_compare_to_head", { repoPath, oid }),
  checkoutCommit: (repoPath: string, oid: string) =>
    tauriInvoke<void>("git_checkout_commit", { input: { repo_path: repoPath, commit_oid: oid } }),
  show: (repoPath: string, oid: string) =>
    tauriInvoke<CommitDetail>("git_show", { repoPath, oid }),
  /** Restore a single file in the working tree to its state at `oid`. */
  checkoutFile: (repoPath: string, oid: string, path: string) =>
    tauriInvoke<void>("git_checkout_file", {
      input: { repo_path: repoPath, commit_oid: oid, path },
    }),
  cherryPick: (repoPath: string, oid: string) =>
    tauriInvoke<CherryPickResult>("git_cherry_pick", {
      input: { repo_path: repoPath, commit_oid: oid },
    }),
  revert: (repoPath: string, oid: string) =>
    tauriInvoke<RevertResult>("git_revert", {
      input: { repo_path: repoPath, commit_oid: oid },
    }),
  /** Reset current branch to `oid`. `kind` is "soft" | "mixed" | "hard". */
  resetTo: (
    repoPath: string,
    oid: string,
    kind: "soft" | "mixed" | "hard",
  ) =>
    tauriInvoke<void>("git_reset_to", {
      input: { repo_path: repoPath, commit_oid: oid, kind },
    }),
};

// ----- Branch operations -----

export interface BranchSummary {
  name: string;
  is_local: boolean;
  is_current: boolean;
  oid: string | null;
  upstream: string | null;
}

export interface BranchMutationResult {
  name: string;
  oid: string;
}

export const branches = {
  current: (repoPath: string) =>
    tauriInvoke<{ name: string | null; upstream: string | null; ahead: number; behind: number } | null>("branch_current", { repoPath }),
  list: (repoPath: string) =>
    tauriInvoke<BranchSummary[]>("branch_list", { repoPath }),
  create: (
    repoPath: string,
    input: { name: string; start_point?: string | null; set_upstream?: string | null },
  ) =>
    tauriInvoke<BranchMutationResult>("branch_create", {
      repoPath,
      input: { repo_path: repoPath, ...input },
    }),
  delete: (repoPath: string, name: string, is_remote?: boolean) =>
    tauriInvoke<void>("branch_delete", {
      input: { repo_path: repoPath, name, is_remote: is_remote ?? false },
    }),
  rename: (repoPath: string, from: string, to: string) =>
    tauriInvoke<string>("branch_rename", {
      input: { repo_path: repoPath, from, to },
    }),
  switch: (
    repoPath: string,
    input: { target: string; create?: boolean; force?: boolean },
  ) =>
    tauriInvoke<void>("branch_switch", {
      input: { repo_path: repoPath, ...input },
    }),
};

// ----- Curated git identities (per-user quick-switch catalog) -----

export interface GitIdentityView {
  id: string;
  name: string;
  email: string;
  avatar_url: string | null;
  provider: string | null;
  linked_account_id: string | null;
  last_used_at: string | null;
  created_at: string;
  is_default: boolean;
}

export interface UpsertGitIdentityInput {
  id: string | null;
  name: string;
  email: string;
  avatar_url: string | null;
  provider: string | null;
  linked_account_id: string | null;
  is_default?: boolean | null;
}

export const gitIdentities = {
  list: () => tauriInvoke<GitIdentityView[]>("list_git_identities"),
  upsert: (input: UpsertGitIdentityInput) =>
    tauriInvoke<GitIdentityView>("upsert_git_identity", { input }),
  setDefault: (id: string | null) =>
    tauriInvoke<void>("set_default_git_identity", { id }),
  delete: (id: string) =>
    tauriInvoke<void>("delete_git_identity", { id }),
  touch: (id: string) => tauriInvoke<void>("touch_git_identity", { id }),
};

// ----- AI -----

export interface AiSettingsView {
  provider: string;
  model: string;
  base_url: string | null;
  style_learning_enabled: boolean;
  max_diff_chars: number;
  /** How many recent commits are sent for style learning. */
  style_history_count: number;
  /** Whether commit bodies accompany those subjects. */
  style_include_bodies: boolean;
  /**
   * How many unchanged lines the diff payload keeps around each change.
   * `0` = changed lines only.
   */
  diff_context_lines: number;
  /**
   * Cap on how many lines of a newly added / untracked file are shown
   * in the diff. `0` = no cap (the whole file is dumped).
   */
  diff_max_new_file_lines: number;
  /** Language for generated commit messages. `null` = auto. */
  commit_message_language: string | null;
  user_agent_enabled: boolean;
  user_agent: string | null;
  api_type?: string | null;
  has_api_key: boolean;
}

/**
 * Factory defaults for settings the user has never explicitly changed.
 *
 * These are served by the backend rather than hard-coded in TypeScript:
 * the Rust `gitpilot-db` crate owns the canonical constants, and both
 * sides previously duplicated the same literal, which is exactly how the
 * style-history default drifted between the dialog and the generator.
 * Treat this object as read-only and always prefer it over a local
 * fallback — including the `undefined` case, since the backend
 * guarantees the value is present.
 */
export interface AiSettingsDefaults {
  style_history_count: number;
  style_history_min: number;
  style_history_max: number;
  diff_context_lines: number;
  diff_context_lines_min: number;
  diff_context_lines_max: number;
  diff_max_new_file_lines: number;
  diff_max_new_file_lines_max: number;
  default_user_agent: string;
}

/**
 * Aggregate view returned by `ai_settings_list`. Every persisted
 * provider row plus the active provider id and the backend's factory
 * defaults. The frontend uses this on dialog open to seed its per-tab
 * cache so switching tabs preserves saved values across sessions.
 */
export interface AiSettingsBundleView {
  active_provider: string | null;
  providers: AiSettingsView[];
  defaults: AiSettingsDefaults;
}

export const ai = {
  /**
   * List every persisted AI provider row and the active provider id.
   * Hydrates the Settings dialog on open.
   */
  listSettings: () =>
    tauriInvoke<AiSettingsBundleView>("ai_settings_list"),
  /**
   * Probe the keyring slot for one provider id. Used when the user
   * visits a tab that wasn't in the cached list (e.g. a brand-new
   * provider the dialog hasn't loaded yet).
   */
  hasApiKey: (provider: string) =>
    tauriInvoke<boolean>("ai_has_api_key", { provider }),
  /**
   * Upsert a per-provider row. Pass `make_active: true` when the user
   * hits Save on the AI section (i.e. the configuration the user just
   * edited is the one they want to use for generation). Pass
   * `make_active: false` for background writes that shouldn't
   * disturb the runtime client.
   */
  setSettings: (input: {
    provider: string;
    model: string;
    base_url: string | null;
    api_key: string | null;
    style_learning_enabled: boolean;
    max_diff_chars: number;
    /** How many recent commits to send for style learning. */
    style_history_count?: number;
    /** Whether commit bodies accompany those subjects. */
    style_include_bodies?: boolean;
    /**
     * How many unchanged lines the diff payload keeps around each
     * change. `0` = changed lines only.
     */
    diff_context_lines?: number;
    /**
     * Cap on how many lines of a newly added / untracked file are shown
     * in the diff. `0` = no cap.
     */
    diff_max_new_file_lines?: number;
    commit_message_language?: string | null;
    user_agent_enabled?: boolean;
    user_agent?: string | null;
    api_type?: string | null;
    make_active?: boolean;
  }) => tauriInvoke<void>("ai_settings_set", { input }),
  /**
   * Switch which provider is the active generation client without
   * editing any configuration. The provider must already have a saved
   * row, otherwise the backend returns an error.
   */
  setActiveProvider: (provider: string) =>
    tauriInvoke<void>("ai_settings_set_active", { provider }),
  /**
   * Forget a provider — delete its row and drop the keyring entry.
   * Safe to call on a provider the user never configured.
   */
  deleteSettings: (provider: string) =>
    tauriInvoke<void>("ai_settings_delete", { provider }),
  /**
   * Ask the backend to generate a commit message.
   *
   * The backend builds the diff itself (with real hunks) from `repo_path`
   * + `paths`, so the model actually sees the changed code. `diff` is only
   * a fallback for non-git folders.
   */
  generateCommitMessage: (input: {
    repo_path?: string | null;
    paths?: string[] | null;
    target?: DiffTarget | null;
    diff?: string | null;
    branch: string | null;
    recent_commits: string[];
    locale: string | null;
    correlation_id: string;
  }) => tauriInvoke<{ subject: string; body: string | null; raw: string }>(
    "generate_commit_message",
    { input },
  ),
};

// ----- AI streaming events -----

export type CommitMessageChunk =
  | { kind: "delta"; text: string }
  | { kind: "done"; full_text: string }
  | { kind: "warning"; message: string }
  | { kind: "error"; message: string };

export interface AiCommitEvent {
  correlation_id: string;
  chunk: CommitMessageChunk;
}

export async function onAiCommit(
  handler: (event: AiCommitEvent) => void,
): Promise<UnlistenFn> {
  return listen<AiCommitEvent>("ai://commit-message", (e) => handler(e.payload));
}

export interface PushProgressEvent {
  repo_path: string;
  current: number;
  total: number;
  bytes: number;
  percentage: number;
  stage?: string;
}

export async function onPushProgress(
  handler: (event: PushProgressEvent) => void,
): Promise<UnlistenFn> {
  return listen<PushProgressEvent>("repo://push-progress", (e) => handler(e.payload));
}

export interface RemoteProgressEvent {
  repo_path: string;
  operation_id: string | null;
  operation: "fetch" | "pull" | "push";
  stage: "connecting" | "counting_objects" | "compressing_objects" | "writing_objects" | "processing_remote" | "receiving_objects"
    | "unpacking_objects" | "indexing_objects" | "resolving_deltas" | "updating_refs" | "updating_files" | "merging";
  percentage: number | null;
  current: number;
  total: number;
  bytes: number;
}

export function onRemoteProgress(handler: (event: RemoteProgressEvent) => void): Promise<UnlistenFn> {
  return listen<RemoteProgressEvent>("repo://remote-progress", (event) => handler(event.payload));
}

// ----- Share (push to remote) -----

export interface RemoteRepoView {
  id: string;
  name: string;
  full_name: string;
  description: string | null;
  is_private: boolean;
  default_branch: string;
  html_url: string;
}

export const share = {
  /** List repos from the provider account. */
  listRemoteRepos: (accountId: string) =>
    tauriInvoke<RemoteRepoView[]>("list_remote_repos", { input: { account_id: accountId } }),
  /** Create a new repo on the provider. */
  createRemoteRepo: (input: {
    account_id: string;
    name: string;
    description?: string | null;
    private?: boolean;
  }) => tauriInvoke<RemoteRepoView>("create_remote_repo", { input }),
  /** Share a local repo: create remote if needed, add remote, push. */
  shareRepo: (input: {
    repo_path: string;
    account_id: string;
    remote_name?: string;
    new_repo_name?: string;
    new_repo_description?: string | null;
    new_repo_private?: boolean;
  }) => tauriInvoke<PushResult>("share_repo", { input }),
};

// ----- Backup & Restore -----

export interface BackupRepoItem {
  name: string;
  path: string;
  settings: {
    default_branch: string | null;
    preferred_account_id: string | null;
    push_mode: string;
  };
}

export interface BackupIdentityItem {
  name: string;
  email: string;
  avatar_url: string | null;
  provider: string | null;
}

export interface BackupAiSettingItem {
  provider: string;
  model: string;
  base_url: string | null;
  style_learning_enabled: boolean;
  max_diff_chars: number;
  commit_message_language?: string | null;
}

export interface BackupDataV1 {
  version: number;
  exported_at: string;
  app_version?: string | null;
  repos: BackupRepoItem[];
  git_identities: BackupIdentityItem[];
  ai_settings: BackupAiSettingItem[];
  active_ai_provider?: string | null;
  preferences?: Record<string, unknown> | null;
}

export interface BackupSummary {
  version: number;
  exported_at: string;
  app_version: string | null;
  repos_count: number;
  identities_count: number;
  accounts_count?: number;
  ai_settings_count: number;
  sftp_servers_count?: number;
  sftp_profiles_count?: number;
  has_preferences: boolean;
  is_encrypted?: boolean;
  contains_secrets?: boolean;
  needs_password?: boolean;
}

export type ImportMode = "merge" | "clean_replace";

export interface ImportOptions {
  include_repos?: boolean;
  include_identities?: boolean;
  include_accounts?: boolean;
  include_ai?: boolean;
  include_sftp?: boolean;
  include_preferences?: boolean;
}

export interface ImportReport {
  repos_imported: number;
  identities_imported: number;
  accounts_imported?: number;
  ai_settings_imported: number;
  sftp_servers_imported?: number;
  sftp_profiles_imported?: number;
  preferences?: Record<string, unknown> | null;
  secrets_restored?: number;
}

export interface BackupFileContent {
  content: string;
  summary: BackupSummary;
}

export interface BackupExportResponse {
  content: string;
  is_encrypted: boolean;
  summary: BackupSummary;
}

export const backup = {
  export: (preferences?: Record<string, unknown>, password?: string | null, includeSecrets?: boolean) =>
    tauriInvoke<BackupExportResponse>("export_backup_data", {
      preferences,
      password: password || null,
      includeSecrets: includeSecrets ?? true,
    }),
  saveToFile: (filePath: string, preferences?: Record<string, unknown>, password?: string | null, includeSecrets?: boolean) =>
    tauriInvoke<BackupSummary>("save_backup_to_file", {
      filePath,
      preferences,
      password: password || null,
      includeSecrets: includeSecrets ?? true,
    }),
  readFromFile: (filePath: string, password?: string | null) =>
    tauriInvoke<BackupFileContent>("read_backup_file", { filePath, password: password || null }),
  validate: (content: string, password?: string | null) =>
    tauriInvoke<BackupSummary>("validate_backup_content", { content, password: password || null }),
  import: (content: string, mode: ImportMode, options?: ImportOptions, password?: string | null) =>
    tauriInvoke<ImportReport>("import_backup_data", {
      input: {
        content,
        mode,
        options: {
          include_repos: options?.include_repos ?? true,
          include_identities: options?.include_identities ?? true,
          include_accounts: options?.include_accounts ?? true,
          include_ai: options?.include_ai ?? true,
          include_sftp: options?.include_sftp ?? true,
          include_preferences: options?.include_preferences ?? true,
        },
        password: password || null,
      },
    }),
};

export interface ProjectFileEntry {
  path: string;
  is_dir: boolean;
  size: number;
}

export const editor = {
  scanProjectTree: (repoPath: string) =>
    tauriInvoke<ProjectFileEntry[]>("scan_project_tree", { repoPath }),
  readDirectory: (repoPath: string, relativePath?: string | null) =>
    tauriInvoke<ProjectFileEntry[]>("read_project_directory", {
      repoPath,
      relativePath: relativePath ?? null,
    }),
  saveFile: (repoPath: string, path: string, content: string) =>
    tauriInvoke<void>("save_file_content", {
      input: { repo_path: repoPath, path, content },
    }),
  createPath: (repoPath: string, path: string, isDir: boolean) =>
    tauriInvoke<void>("create_file_or_dir", {
      input: { repo_path: repoPath, path, is_dir: isDir },
    }),
  renamePath: (repoPath: string, oldPath: string, newPath: string) =>
    tauriInvoke<void>("rename_project_path", {
      input: { repo_path: repoPath, old_path: oldPath, new_path: newPath },
    }),
  copyPaths: (repoPath: string, sources: string[], targetDir: string, isCut: boolean) =>
    tauriInvoke<{ affected_paths: string[] }>("copy_project_paths", {
      input: { repo_path: repoPath, sources, target_dir: targetDir, is_cut: isCut },
    }),
};

// ----- Project Search & Replace -----

export interface SearchMatch {
  line_number: number;
  line_content: string;
  match_start: number;
  match_end: number;
}

export interface SearchFileResult {
  path: string;
  matches: SearchMatch[];
}

export interface SearchProjectResult {
  files: SearchFileResult[];
  total_matches: number;
  total_files: number;
  truncated: boolean;
  duration_ms: number;
}

export interface SearchProjectInput {
  repo_path: string;
  query: string;
  is_regex?: boolean;
  match_case?: boolean;
  match_whole_word?: boolean;
  include_pattern?: string | null;
  exclude_pattern?: string | null;
  max_results?: number | null;
  target_directory?: string | null;
  open_files_only?: string[] | null;
}

export interface ReplaceProjectInput {
  repo_path: string;
  query: string;
  replacement: string;
  is_regex?: boolean;
  match_case?: boolean;
  match_whole_word?: boolean;
  files?: string[] | null;
}

export interface ReplaceSingleMatchInput {
  repo_path: string;
  relative_path: string;
  line_number: number;
  match_start: number;
  match_end: number;
  replacement: string;
}

export interface ReplaceResult {
  files_modified: string[];
  total_replacements: number;
}

export interface PreviewReplaceInput {
  repo_path: string;
  relative_path: string;
  query: string;
  replacement: string;
  is_regex?: boolean;
  match_case?: boolean;
  match_whole_word?: boolean;
}

export interface PreviewReplaceResult {
  path: string;
  original_content: string;
  modified_content: string;
  replacement_count: number;
}

export const search = {
  searchProject: (input: SearchProjectInput) =>
    tauriInvoke<SearchProjectResult>("search_project", { input }),
  replaceProject: (input: ReplaceProjectInput) =>
    tauriInvoke<ReplaceResult>("replace_project", { input }),
  replaceSingleMatch: (input: ReplaceSingleMatchInput) =>
    tauriInvoke<boolean>("replace_single_match", { input }),
  previewReplace: (input: PreviewReplaceInput) =>
    tauriInvoke<PreviewReplaceResult>("preview_replace", { input }),
};

// ----- SFTP -----

export type SftpAuthType = "password" | "private_key";

export interface SftpServer {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type: SftpAuthType;
  key_path: string | null;
  password?: string | null;
  passphrase?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SftpProfile {
  id: string;
  server_id: string;
  repo_id: string | null;
  name: string;
  remote_path: string;
  local_path?: string | null;
  ignore_patterns: string;
  respect_gitignore?: boolean | null;
  created_at: string;
  updated_at: string;

  // Joined from linked server
  server_name?: string | null;
  host: string;
  port: number;
  username: string;
  auth_type: SftpAuthType;
  key_path: string | null;
  password?: string | null;
  passphrase?: string | null;
}

export interface SftpRemoteItem {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_at: string | null;
  permissions?: number | null;
}

export type SftpSyncStatus = "synced" | "modified" | "local_only" | "remote_only";

export interface SftpCompareResult {
  relative_path: string;
  is_dir: boolean;
  status: SftpSyncStatus;
  local_size: number | null;
  local_modified_at: string | null;
  remote_size: number | null;
  remote_modified_at: string | null;
  diff_reason?: "size" | "timestamp" | "checksum" | null;
  newer_side?: "local" | "remote" | "equal" | null;
}

export interface SftpRemoteFileContent {
  path: string;
  content: string;
  is_binary: boolean;
  size: number;
}

export const sftp = {
  // Servers CRUD
  listServers: () => tauriInvoke<SftpServer[]>("sftp_list_servers"),
  getServer: (id: string) => tauriInvoke<SftpServer | null>("sftp_get_server", { id }),
  upsertServer: (server: SftpServer) => tauriInvoke<void>("sftp_upsert_server", { server }),
  deleteServer: (id: string) => tauriInvoke<boolean>("sftp_delete_server", { id }),
  testServer: (server: SftpServer) => tauriInvoke<string>("sftp_test_server", { server }),

  // Profiles CRUD
  listProfiles: (repoId?: string | null) =>
    tauriInvoke<SftpProfile[]>("sftp_list_profiles", { repoId: repoId ?? null }),
  getProfile: (id: string) =>
    tauriInvoke<SftpProfile | null>("sftp_get_profile", { id }),
  upsertProfile: (profile: SftpProfile) =>
    tauriInvoke<void>("sftp_upsert_profile", { profile }),
  deleteProfile: (id: string) =>
    tauriInvoke<boolean>("sftp_delete_profile", { id }),
  testConnection: (profile: SftpProfile) =>
    tauriInvoke<string>("sftp_test_connection", { profile }),
  listRemote: (profileId: string, remoteDir?: string | null) =>
    tauriInvoke<SftpRemoteItem[]>("sftp_list_remote", {
      profileId,
      remoteDir: remoteDir ?? null,
    }),
  compareWorkspace: (
    profileId: string,
    localBase: string,
    remoteBase?: string | null,
    compareMode?: string | null,
    hashMaxFileSizeMb?: number | null,
    hashIgnoreExtensions?: string | null,
    hashFallbackMtime?: boolean | null,
    hashMaxSizeFallback?: string | null,
    hashIgnoreExtsFallback?: string | null,
    hashStreamFallback?: string | null,
    respectGitignore?: boolean,
  ) =>
    tauriInvoke<SftpCompareResult[]>("sftp_compare_workspace", {
      profileId,
      localBase,
      remoteBase: remoteBase ?? null,
      compareMode: compareMode ?? null,
      hashMaxSizeBytes: null, // legacy / not used directly
      hashMaxSizeMb: hashMaxFileSizeMb ?? null,
      hashIgnoreExts: hashIgnoreExtensions ?? null,
      hashFallbackMtime: hashFallbackMtime ?? null,
      hashMaxSizeFallback: hashMaxSizeFallback ?? null,
      hashIgnoreExtsFallback: hashIgnoreExtsFallback ?? null,
      hashStreamFallback: hashStreamFallback ?? null,
      respectGitignore: respectGitignore ?? true,
    }),
  compareSingleFile: (
    profileId: string,
    localBase: string,
    relativePath: string,
    compareMode?: string | null,
    hashMaxFileSizeMb?: number | null,
    hashIgnoreExtensions?: string | null,
    hashFallbackMtime?: boolean | null,
    hashMaxSizeFallback?: string | null,
    hashIgnoreExtsFallback?: string | null,
    respectGitignore?: boolean,
  ) =>
    tauriInvoke<SftpCompareResult | null>("sftp_compare_single_file", {
      profileId,
      localBase,
      relativePath,
      compareMode: compareMode ?? null,
      hashMaxSizeMb: hashMaxFileSizeMb ?? null,
      hashIgnoreExts: hashIgnoreExtensions ?? null,
      hashFallbackMtime: hashFallbackMtime ?? null,
      hashMaxSizeFallback: hashMaxSizeFallback ?? null,
      hashIgnoreExtsFallback: hashIgnoreExtsFallback ?? null,
      respectGitignore: respectGitignore ?? true,
    }),
  uploadFile: (
    profileId: string,
    localPath: string,
    remotePath: string,
    preserveMtime?: boolean,
  ) =>
    tauriInvoke<number>("sftp_upload_file", {
      profileId,
      localPath,
      remotePath,
      preserveMtime: preserveMtime ?? null,
    }),
  uploadBatch: (
    profileId: string,
    localBase: string,
    remoteBase: string,
    relativePaths: string[],
    preserveMtime?: boolean,
    allFiles?: boolean,
  ) =>
    tauriInvoke<number>("sftp_upload_batch", {
      profileId,
      localBase,
      remoteBase,
      relativePaths,
      preserveMtime: preserveMtime ?? null,
      allFiles: allFiles ?? null,
    }),
  downloadFile: (
    profileId: string,
    remotePath: string,
    localPath: string,
    preserveMtime?: boolean,
  ) =>
    tauriInvoke<number>("sftp_download_file", {
      profileId,
      remotePath,
      localPath,
      preserveMtime: preserveMtime ?? null,
    }),
  downloadBatch: (
    profileId: string,
    localBase: string,
    remoteBase: string,
    relativePaths: string[],
    preserveMtime?: boolean,
    allFiles?: boolean,
  ) =>
    tauriInvoke<number>("sftp_download_batch", {
      profileId,
      localBase,
      remoteBase,
      relativePaths,
      preserveMtime: preserveMtime ?? null,
      allFiles: allFiles ?? null,
    }),
  cancelTransfer: () => tauriInvoke<void>("sftp_cancel_transfer"),
  readRemoteFile: (profileId: string, remotePath: string) =>
    tauriInvoke<SftpRemoteFileContent>("sftp_read_remote_file", {
      profileId,
      remotePath,
    }),
  deleteRemote: (profileId: string, remotePath: string, isDir: boolean) =>
    tauriInvoke<void>("sftp_delete_remote", {
      profileId,
      remotePath,
      isDir,
    }),
  createRemoteDir: (profileId: string, remotePath: string) =>
    tauriInvoke<void>("sftp_create_remote_dir", {
      profileId,
      remotePath,
    }),
  renameRemote: (
    profileId: string,
    oldPath: string,
    newPath: string,
  ) =>
    tauriInvoke<void>("sftp_rename_remote", {
      profileId,
      oldPath,
      newPath,
    }),
  createRemoteFile: (profileId: string, remotePath: string) =>
    tauriInvoke<void>("sftp_create_remote_file", {
      profileId,
      remotePath,
    }),
  writeRemoteFile: (
    profileId: string,
    remotePath: string,
    content: string,
  ) =>
    tauriInvoke<void>("sftp_write_remote_file", {
      profileId,
      remotePath,
      content,
    }),
  listRemoteWithProfile: (
    profile: SftpProfile,
    remoteDir?: string | null,
  ) =>
    tauriInvoke<SftpRemoteItem[]>("sftp_list_remote_with_profile", {
      profile,
      remoteDir: remoteDir ?? null,
    }),
  detectVsCodeConfig: (
    repoPath: string,
    repoId?: string | null,
  ) =>
    tauriInvoke<SftpProfile[]>("sftp_detect_vscode_config", {
      repoPath,
      repoId: repoId ?? null,
    }),
  copyRemote: (profileId: string, srcPath: string, destPath: string) =>
    tauriInvoke<void>("sftp_copy_remote", {
      profileId,
      srcPath,
      destPath,
    }),
  prepareTempDownload: (profileId: string, remotePath: string) =>
    tauriInvoke<string>("sftp_prepare_temp_download", {
      profileId,
      remotePath,
    }),
};

// ----- System Clipboard Files -----

export const clipboard = {
  setFiles: (paths: string[]) =>
    tauriInvoke<void>("clipboard_set_files", { paths }),
  getFiles: () =>
    tauriInvoke<string[]>("clipboard_get_files"),
  hasFiles: () =>
    tauriInvoke<boolean>("clipboard_has_files"),
};

// ----- Native Drag-Out -----

export async function dragOutFiles(filePaths: string[]) {
  if (!filePaths || filePaths.length === 0) return;
  // A small 32x32 transparent PNG icon for drag preview
  const transparentIcon =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAMklEQVRYR+3QQREAAAgDMM5/Z4zg0g06uD11k9qKq6kAAAAAAAAAAAAAAPw1cAcAAB8B1gD7/hK4AAAAAElFTkSuQmCC";
  await tauriStartDrag({
    item: filePaths,
    icon: transparentIcon,
  });
}

// ----- Integrated PTY Terminal -----

export interface ShellInfo {
  id: string;
  name: string;
  path: string;
  args: string[];
  is_default: boolean;
}

export interface CreateTerminalInput {
  session_id?: string | null;
  cwd?: string | null;
  shell_id?: string | null;
  cols?: number;
  rows?: number;
}

export interface CreateSshTerminalInput {
  session_id?: string | null;
  profile_id?: string | null;
  server_id?: string | null;
  remote_path?: string | null;
  cols?: number;
  rows?: number;
}

export interface TerminalSessionInfo {
  session_id: string;
  shell_id: string;
  shell_name: string;
  cwd: string;
}

export interface TerminalOutputEvent {
  session_id: string;
  data: string;
}

export interface TerminalExitEvent {
  session_id: string;
  exit_code: number | null;
}

export const terminal = {
  listShells: () => tauriInvoke<ShellInfo[]>("terminal_list_shells"),
  create: (input: CreateTerminalInput) =>
    tauriInvoke<TerminalSessionInfo>("terminal_create", { input }),
  createSsh: (input: CreateSshTerminalInput) =>
    tauriInvoke<TerminalSessionInfo>("terminal_create_ssh", { input }),
  write: (sessionId: string, data: string) =>
    tauriInvoke<void>("terminal_write", { sessionId, data }),
  resize: (sessionId: string, cols: number, rows: number) =>
    tauriInvoke<void>("terminal_resize", { sessionId, cols, rows }),
  kill: (sessionId: string) =>
    tauriInvoke<void>("terminal_kill", { sessionId }),
};

export async function onTerminalOutput(
  handler: (event: TerminalOutputEvent) => void,
): Promise<UnlistenFn> {
  return listen<TerminalOutputEvent>("terminal://output", (e) => handler(e.payload));
}

export async function onTerminalExit(
  handler: (event: TerminalExitEvent) => void,
): Promise<UnlistenFn> {
  return listen<TerminalExitEvent>("terminal://exit", (e) => handler(e.payload));
}




