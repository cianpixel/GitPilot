import { useState, useEffect, useCallback, lazy, Suspense } from "react";
import {
  Upload,
  Download,
  GitBranch,
  ChevronDown,
  Loader2,
  Plus,
  Trash2,
  Share2,
  ArrowUp,
  ArrowDown,
  Rocket,
  X,
  Archive,
  Play,
  RotateCcw,
  Layers,
  GitFork,
  Pencil,
  Search,
  Globe,
} from "lucide-react";
import { confirmAction } from "@/lib/confirm";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";
import { useBranch } from "@/features/repos/useBranch";
import { useAccountStore, useAccountForRepo } from "@/features/accounts/store";
const RenameBranchDialog = lazy(() =>
  import("@/features/repos/RenameBranchDialog").then((m) => ({ default: m.RenameBranchDialog })),
);
const DeleteBranchDialog = lazy(() =>
  import("@/features/repos/DeleteBranchDialog").then((m) => ({ default: m.DeleteBranchDialog })),
);
const ShareDialog = lazy(() =>
  import("@/features/repos/ShareDialog").then((m) => ({ default: m.ShareDialog })),
);
const GitHubActionsDialog = lazy(() => import("./GitHubActionsDialog").then((module) => ({ default: module.GitHubActionsDialog })));
const ReleaseDialog = lazy(() =>
  import("@/features/repos/ReleaseDialog").then((m) => ({ default: m.ReleaseDialog })),
);
const CreateBranchDialog = lazy(() =>
  import("@/features/repos/CreateBranchDialog").then((m) => ({ default: m.CreateBranchDialog })),
);
const SaveStashDialog = lazy(() =>
  import("@/features/stash/SaveStashDialog").then((m) => ({ default: m.SaveStashDialog })),
);
const StashManageModal = lazy(() =>
  import("@/features/stash/StashManageModal").then((m) => ({ default: m.StashManageModal })),
);
const SmartCheckoutModal = lazy(() =>
  import("@/features/repos/SmartCheckoutModal").then((m) => ({ default: m.SmartCheckoutModal })),
);
const WorktreeManageModal = lazy(() =>
  import("@/features/worktrees/WorktreeManageModal").then((m) => ({ default: m.WorktreeManageModal })),
);
const AddWorktreeDialog = lazy(() =>
  import("@/features/worktrees/AddWorktreeDialog").then((m) => ({ default: m.AddWorktreeDialog })),
);
import { useStashStore } from "@/features/stash/store";
import { useWorktreeStore } from "@/features/worktrees/store";
import { notify } from "@/lib/toast";
import { useTranslation } from "react-i18next";
import { cn, formatPushProgressDetail, pathsEqual } from "@/lib/utils";

interface Props {
  refreshKey: number;
  onRefresh?: () => void;
  isRepoReady?: boolean;
  onInspectCommitDiff?: (context: {
    commitId: string;
    parentId: string | null;
    summary: string;
    files: ipc.FileDiff[];
    focusFile?: string;
  }) => void;
}

/**
 * Custom Lucide-matched Fetch icon: Download tray + arrowhead with a dashed
 * vertical shaft to visually distinguish `git fetch` (remote metadata only)
 * from `git pull` (solid arrow = download & merge).
 */
export function FetchIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <path d="M12 2.5v2.5" />
      <path d="M12 8v2.5" />
      <path d="M12 13v2" />
    </svg>
  );
}

export function RepoToolbar({
  refreshKey,
  onRefresh,
  isRepoReady = false,
  onInspectCommitDiff,
}: Props) {
  const { t: tr } = useTranslation();
  // Always call all hooks first (Rules of Hooks)
  const repos = useRepoStore((s) => s.repos);
  const activeRepoId = useRepoStore((s) => s.activeRepoId);
  const repo = repos.find((r) => r.id === activeRepoId) ?? null;
  // Account handling:
  //  - `globalAccount` for the global default (header switcher)
  //  - `accountForRepo` for *this* repo's pinned account, falling back to
  //    the global default when no pin exists yet. This is what we hand to
  //    git for push/pull/fetch so picking an account for one repo never
  //    leaks into another.
  const globalAccount = useAccountStore((s) => s.globalCurrent);
  const accountForRepo = useAccountForRepo(repo?.id ?? null);
  const currentAccount = accountForRepo ?? globalAccount;
  const setSwitcherOpen = useAccountStore((s) => s.setSwitcherOpen);

  const storeStashes = useStashStore((s) => s.stashes);
  const loadStoreStashes = useStashStore((s) => s.loadStashes);
  const storeSaveOpen = useStashStore((s) => s.saveDialogOpen);
  const setStoreSaveOpen = useStashStore((s) => s.setSaveDialogOpen);
  const storeManageOpen = useStashStore((s) => s.manageModalOpen);
  const setStoreManageOpen = useStashStore((s) => s.setManageModalOpen);
  const stagedOnlyForSave = useStashStore((s) => s.stagedOnlyForSave);

  const branch = useBranch(repo?.id ?? null, refreshKey);
  const [branchList, setBranchList] = useState<ipc.BranchSummary[]>([]);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [opBusy, setOpBusy] = useState<string | null>(null);
  const isPushingStore = useRepoStore((s) => s.isPushing);
  const setIsPushingStore = useRepoStore((s) => s.setIsPushing);
  const isPushActive = opBusy === "push" || isPushingStore;
  const [stashMenuOpen, setStashMenuOpen] = useState(false);
  const [pushMenuOpen, setPushMenuOpen] = useState(false);
  const [remotes, setRemotes] = useState<ipc.RemoteInfo[]>([]);
  const [shareOpen, setShareOpen] = useState(false);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [createBranchOpen, setCreateBranchOpen] = useState(false);
  const [hasOpenedShare, setHasOpenedShare] = useState(false);
  const [hasOpenedRelease, setHasOpenedRelease] = useState(false);
  const [hasOpenedCreateBranch, setHasOpenedCreateBranch] = useState(false);
  const [hasOpenedSaveStash, setHasOpenedSaveStash] = useState(false);
  const [smartCheckoutState, setSmartCheckoutState] = useState<{
    open: boolean;
    targetBranch: string;
    conflictingFiles: string[];
  }>({
    open: false,
    targetBranch: "",
    conflictingFiles: [],
  });
  const [hasOpenedManageStash, setHasOpenedManageStash] = useState(false);
  const [worktreeMenuOpen, setWorktreeMenuOpen] = useState(false);
  const [hasOpenedWorktreeManage, setHasOpenedWorktreeManage] = useState(false);
  const [hasOpenedAddWorktree, setHasOpenedAddWorktree] = useState(false);
  const [branchSearch, setBranchSearch] = useState("");
  const [renameBranchTarget, setRenameBranchTarget] = useState<string | null>(null);
  const [hasOpenedRenameBranch, setHasOpenedRenameBranch] = useState(false);
  const [deleteBranchTarget, setDeleteBranchTarget] = useState<{ name: string; is_local: boolean } | null>(null);
  const [hasOpenedDeleteBranch, setHasOpenedDeleteBranch] = useState(false);

  useEffect(() => {
    if (renameBranchTarget) setHasOpenedRenameBranch(true);
  }, [renameBranchTarget]);

  useEffect(() => {
    if (deleteBranchTarget) setHasOpenedDeleteBranch(true);
  }, [deleteBranchTarget]);

  const storeWorktrees = useWorktreeStore((s) => s.worktrees);
  const storeWorktreeManageOpen = useWorktreeStore((s) => s.manageModalOpen);
  const setStoreWorktreeManageOpen = useWorktreeStore((s) => s.setManageModalOpen);
  const storeWorktreeAddOpen = useWorktreeStore((s) => s.addDialogOpen);
  const setStoreWorktreeAddOpen = useWorktreeStore((s) => s.setAddDialogOpen);
  const loadWorktrees = useWorktreeStore((s) => s.loadWorktrees);
  const openWorktreeInGitPilot = useWorktreeStore((s) => s.openWorktreeInGitPilot);

  useEffect(() => {
    if (storeWorktreeManageOpen) setHasOpenedWorktreeManage(true);
  }, [storeWorktreeManageOpen]);

  useEffect(() => {
    if (storeWorktreeAddOpen) setHasOpenedAddWorktree(true);
  }, [storeWorktreeAddOpen]);

  useEffect(() => {
    if (storeSaveOpen) setHasOpenedSaveStash(true);
  }, [storeSaveOpen]);

  useEffect(() => {
    if (storeManageOpen) setHasOpenedManageStash(true);
  }, [storeManageOpen]);

  useEffect(() => {
    if (shareOpen) setHasOpenedShare(true);
  }, [shareOpen]);

  useEffect(() => {
    if (releaseOpen) setHasOpenedRelease(true);
  }, [releaseOpen]);

  useEffect(() => {
    if (createBranchOpen) setHasOpenedCreateBranch(true);
  }, [createBranchOpen]);

  // Derived values from hooks
  const repoPath = repo?.path ?? "";
  const hasRepo = repo !== null;

  useEffect(() => {
    if (hasRepo && isRepoReady && repoPath) {
      loadWorktrees(repoPath);
    }
  }, [hasRepo, isRepoReady, repoPath, refreshKey, loadWorktrees]);

  /**
   * Verify the user has linked an account before any remote operation.
   * Returns the account (so callers can pass `provider` to the backend if
   * they want explicit auth), or `null` after showing a hint toast.
   */
  const requireAccount = useCallback((): ipc.AccountView | null => {
    if (currentAccount) return currentAccount;
    notify.warning(
      tr(
        "toolbar.noAccount.title",
        "No Git account linked",
      ),
      {
        description: tr(
          "toolbar.noAccount.desc",
          "Pick an account for this repository from the Accounts picker.",
        ),
      },
    );
    setSwitcherOpen(true);
    return null;
  }, [currentAccount, setSwitcherOpen, tr]);

  const refreshBranches = useCallback(() => {
    if (!hasRepo || !isRepoReady) return;
    ipc.branches
      .list(repoPath)
      .then(setBranchList)
      .catch((e) => notify.error(e));
  }, [hasRepo, isRepoReady, repoPath]);

  useEffect(() => {
    refreshBranches();
  }, [refreshBranches, refreshKey]);

  useEffect(() => {
    if (!hasRepo || !isRepoReady) {
      setRemotes([]);
      return;
    }
    ipc.git.remotes(repoPath).then(setRemotes).catch(() => setRemotes([]));
  }, [hasRepo, repoPath, refreshKey, isRepoReady]);

  useEffect(() => {
    if (!hasRepo || !isRepoReady) return;
    loadStoreStashes(repoPath);
  }, [hasRepo, repoPath, refreshKey, isRepoReady, loadStoreStashes]);

  // Close menus on outside click
  useEffect(() => {
    if (!branchMenuOpen && !stashMenuOpen && !pushMenuOpen && !worktreeMenuOpen) return;
    const close = () => {
      setBranchMenuOpen(false);
      setStashMenuOpen(false);
      setPushMenuOpen(false);
      setWorktreeMenuOpen(false);
    };
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [branchMenuOpen, stashMenuOpen, pushMenuOpen, worktreeMenuOpen]);

  const getDefaultRemote = useCallback(() => remotes[0]?.name ?? "origin", [remotes]);

  // Early return AFTER all hooks
  if (!hasRepo) return null;

  async function doPush(force = false) {
    if (!requireAccount()) return;
    if (!isRepoReady) {
      notify.error(tr("toolbar.notRepo", "This folder is not a Git repository"));
      return;
    }
    if (!branch.name) {
      notify.error(tr("toolbar.noBranch", "No branch to push"));
      return;
    }
    const hasUpstream = Boolean(branch.upstream);
    const hasUnpushedCommits = branch.ahead > 0 || branch.unpushed > 0;
    if (hasUpstream && !hasUnpushedCommits && !force) {
      notify.info(
        tr(
          "toolbar.alreadyUpToDate",
          "Everything up-to-date. No new commits to push.",
        ),
      );
      return;
    }
    const remote = getDefaultRemote();
    setOpBusy("push");
    setIsPushingStore(true);
    try {
      const pushPromise = ipc.remote
        .push({
          repo_path: repoPath,
          remote,
          branch: branch.name,
          force,
          account_id: currentAccount?.id ?? null,
        })
        .then((res) => {
          onRefresh?.();
          return res;
        });

      await notify.promise(
        pushPromise,
        {
          loading: tr("toolbar.pushing", { defaultValue: "Pushing…" }),
          success: tr("toolbar.pushed", { defaultValue: "Pushed to {{remote}}", remote }),
          error: tr("toolbar.pushFailed", { defaultValue: "Push failed" }),
        },
        (updateLoading) =>
          ipc.onPushProgress((evt) => {
            if (evt.repo_path !== repoPath) return;
            updateLoading(
              tr("toolbar.pushing", { defaultValue: "Pushing…" }),
              formatPushProgressDetail(evt),
            );
          }),
      );
    } catch {
      // already toasted
    } finally {
      setOpBusy(null);
      setIsPushingStore(false);
    }
  }

  async function doForcePush() {
    setPushMenuOpen(false);
    const confirmed = await confirmAction({
      description: tr(
        "toolbar.confirmForcePush",
        "⚠️ CAUTION: Force pushing will overwrite remote branch history. Are you sure you want to force push?",
      ),
      variant: "danger",
      confirmText: tr("toolbar.forcePush", "Force Push"),
    });
    if (!confirmed) return;
    await doPush(true);
  }

  async function doFetch() {
    if (!requireAccount()) return;
    if (!isRepoReady) {
      notify.error(tr("toolbar.notRepo", "This folder is not a Git repository"));
      return;
    }
    if (remotes.length === 0) {
      notify.warning(
        tr("toolbar.noRemotes", "No remotes configured for this repository"),
      );
      return;
    }
    const remote = getDefaultRemote();
    setOpBusy("fetch");
    try {
      const fetchPromise = ipc.remote
        .fetch({
          repo_path: repoPath,
          remote,
          prune: true,
          account_id: currentAccount?.id ?? null,
        })
        .then((res) => {
          onRefresh?.();
          return res;
        });

      await notify.promise(
        fetchPromise,
        {
          loading: tr("toolbar.fetching", "Fetching…"),
          success: tr("toolbar.fetched", "Fetched remote changes"),
          error: tr("toolbar.fetchFailed", "Fetch failed"),
        },
      );
    } catch {
      // handled
    } finally {
      setOpBusy(null);
    }
  }

  async function doPull() {
    if (!requireAccount()) return;
    if (!isRepoReady) {
      notify.error(tr("toolbar.notRepo", "This folder is not a Git repository"));
      return;
    }
    if (!branch.name) {
      notify.error(tr("toolbar.noBranch", "No branch to pull"));
      return;
    }
    const remote = getDefaultRemote();
    setOpBusy("pull");
    try {
      const pullPromise = ipc.remote
        .pull({
          repo_path: repoPath,
          remote,
          branch: branch.name,
          account_id: currentAccount?.id ?? null,
        })
        .then((res) => {
          onRefresh?.();
          return res;
        });

      await notify.promise(
        pullPromise,
        {
          loading: tr("toolbar.pulling", "Pulling…"),
          success: tr("toolbar.pulled", "Pulled"),
          error: tr("toolbar.pullFailed", "Pull failed"),
        },
      );
    } catch {
      // handled
    } finally {
      setOpBusy(null);
    }
  }

  async function doSwitchBranch(target: string) {
    setBranchMenuOpen(false);
    setOpBusy("switch");
    try {
      await ipc.branches.switch(repoPath, { target });
      notify.success(tr("toolbar.switched", "Switched to {{name}}", { name: target }));
      onRefresh?.();
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const isConflict =
        errMsg.toLowerCase().includes("overwritten by checkout") ||
        errMsg.toLowerCase().includes("conflict prevents checkout") ||
        errMsg.toLowerCase().includes("stash them before you switch") ||
        (errMsg.toLowerCase().includes("local changes") && errMsg.toLowerCase().includes("switch"));

      if (isConflict) {
        // Parse conflicting files
        const lines = errMsg.split("\n");
        const files: string[] = [];
        let inFileList = false;
        for (const line of lines) {
          if (line.includes("overwritten by checkout:")) {
            inFileList = true;
            continue;
          }
          if (inFileList) {
            const trimmed = line.trim();
            if (
              !trimmed ||
              trimmed.startsWith("Please") ||
              trimmed.startsWith("Aborting") ||
              trimmed.startsWith("error:")
            ) {
              inFileList = false;
              continue;
            }
            files.push(trimmed);
          }
        }

        setSmartCheckoutState({
          open: true,
          targetBranch: target,
          conflictingFiles: files,
        });
      } else {
        notify.error(`${tr("toolbar.switchFailed", "Switch failed")}: ${errMsg}`);
      }
    } finally {
      setOpBusy(null);
    }
  }

  async function doCheckoutRemote(remoteBranch: string) {
    if (busy || !repoPath) return;
    setBranchMenuOpen(false);
    setOpBusy("switch");
    try {
      const slashIndex = remoteBranch.indexOf("/");
      const localName = slashIndex !== -1 ? remoteBranch.slice(slashIndex + 1) : remoteBranch;

      const existsLocal = branchList.some((b) => b.is_local && b.name === localName);
      if (existsLocal) {
        await doSwitchBranch(localName);
      } else {
        await ipc.branches.create(repoPath, {
          name: localName,
          start_point: remoteBranch,
          set_upstream: remoteBranch,
        });
        await doSwitchBranch(localName);
        notify.success(
          tr("branch.checkedOutRemoteSuccess", "Checked out '{{local}}' tracking '{{remote}}'", {
            local: localName,
            remote: remoteBranch,
          }),
        );
      }
      refreshBranches();
      onRefresh?.();
    } catch (err: unknown) {
      notify.error(`${tr("toolbar.switchFailed", "Switch failed")}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setOpBusy(null);
    }
  }

  function doCreateBranch() {
    setBranchMenuOpen(false);
    setCreateBranchOpen(true);
  }

  const busy = opBusy !== null;

  const filteredLocal = branchList.filter(
    (b) => b.is_local && (!branchSearch || b.name.toLowerCase().includes(branchSearch.toLowerCase())),
  );
  const filteredRemote = branchList.filter(
    (b) => !b.is_local && (!branchSearch || b.name.toLowerCase().includes(branchSearch.toLowerCase())),
  );

  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b bg-card/30 px-2 text-xs">
      {/* Branch selector */}
      <div className="relative">
        <button
          className={cn(
            "inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
            "hover:bg-muted",
            branchMenuOpen && "bg-muted",
          )}
          onClick={(e) => {
            e.stopPropagation();
            setBranchMenuOpen((v) => !v);
          }}
          disabled={busy}
        >
          <GitBranch className="size-3.5" />
          <span className="max-w-[120px] truncate font-mono">
            {branch.name ?? <span className="text-muted-foreground">—</span>}
          </span>
          {(branch.unpushed > 0 || branch.ahead > 0) && (
            <span
              className="flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400"
              title={`${branch.unpushed > 0 ? branch.unpushed : branch.ahead} commit(s) ahead of upstream`}
            >
              <ArrowUp className="size-3" />
              {branch.unpushed > 0 ? branch.unpushed : branch.ahead}
            </span>
          )}
          {(branch.unpulled > 0 || branch.behind > 0) && (
            <span
              className="flex items-center gap-0.5 text-amber-600 dark:text-amber-400"
              title={`${branch.unpulled > 0 ? branch.unpulled : branch.behind} commit(s) behind upstream`}
            >
              <ArrowDown className="size-3" />
              {branch.unpulled > 0 ? branch.unpulled : branch.behind}
            </span>
          )}
          <ChevronDown className="size-3 text-muted-foreground" />
        </button>

        {branchMenuOpen && (
          <div
            className="absolute left-0 top-full z-50 mt-1 w-72 sm:w-80 flex flex-col overflow-hidden rounded-lg border bg-popover shadow-xl select-none text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Search filter bar */}
            <div className="p-1.5 border-b border-border/50 shrink-0">
              <div className="relative flex items-center">
                <Search className="absolute left-2 size-3 text-muted-foreground pointer-events-none" />
                <input
                  type="text"
                  value={branchSearch}
                  onChange={(e) => setBranchSearch(e.target.value)}
                  placeholder={tr("branch.searchPlaceholder", "Search branches…")}
                  className="w-full rounded bg-muted/50 border border-transparent pl-7 pr-6 py-1 text-xs font-mono outline-none focus:border-primary/50 focus:bg-background transition-all placeholder:text-muted-foreground/60"
                  autoFocus
                />
                {branchSearch && (
                  <button
                    type="button"
                    onClick={() => setBranchSearch("")}
                    className="absolute right-1.5 p-0.5 rounded text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Scrollable list */}
            <div className="overflow-y-auto max-h-72 p-1 space-y-0.5 scrollbar-thin">
              {/* Local branches */}
              {filteredLocal.length > 0 && (
                <div>
                  <div className="flex items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <span>{tr("toolbar.local", "Local")}</span>
                    <span className="text-[9px] font-mono opacity-70">{filteredLocal.length}</span>
                  </div>
                  {filteredLocal.map((b) => {
                    const worktreeForBranch = storeWorktrees.find(
                      (w) => w.branch === b.name && !pathsEqual(w.path, repoPath),
                    );
                    return (
                      <div
                        key={b.name}
                        className={cn(
                          "group flex items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer",
                          "hover:bg-accent/70",
                          b.is_current && "bg-accent font-medium text-accent-foreground",
                        )}
                        onClick={() => {
                          if (worktreeForBranch) {
                            setBranchMenuOpen(false);
                            openWorktreeInGitPilot(worktreeForBranch.path);
                          } else {
                            setBranchMenuOpen(false);
                            doSwitchBranch(b.name);
                          }
                        }}
                        title={
                          worktreeForBranch
                            ? tr("worktree.switchWorktreeTooltip", "Checked out in worktree at {{path}}. Click to switch to it.", { path: worktreeForBranch.path })
                            : b.is_current
                            ? tr("branch.currentHead", "Current HEAD branch")
                            : tr("branch.clickToSwitch", "Switch to branch {{name}}", { name: b.name })
                        }
                      >
                        <div className="flex items-center gap-1.5 min-w-0 flex-1">
                          <GitBranch
                            className={cn(
                              "size-3 shrink-0",
                              b.is_current ? "text-primary" : "text-muted-foreground",
                            )}
                          />
                          <span className="truncate font-mono">{b.name}</span>
                          {worktreeForBranch && (
                            <span className="flex items-center gap-0.5 rounded bg-amber-500/10 px-1 py-0.2 text-[9px] font-sans font-medium text-amber-500 shrink-0">
                              <GitFork className="size-2.5" />
                              <span>worktree</span>
                            </span>
                          )}
                          {b.is_current && (
                            <span className="text-[10px] text-primary shrink-0 font-bold">✓</span>
                          )}
                        </div>

                        {/* Action buttons */}
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                          {/* Rename */}
                          <button
                            type="button"
                            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
                            title={tr("branch.renameTooltip", "Rename branch")}
                            onClick={(e) => {
                              e.stopPropagation();
                              setBranchMenuOpen(false);
                              setRenameBranchTarget(b.name);
                            }}
                          >
                            <Pencil className="size-3" />
                          </button>

                          {/* Delete */}
                          {!b.is_current && !worktreeForBranch && (
                            <button
                              type="button"
                              className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors cursor-pointer"
                              title={tr("branch.deleteTooltip", "Delete branch")}
                              onClick={(e) => {
                                e.stopPropagation();
                                setBranchMenuOpen(false);
                                setDeleteBranchTarget({ name: b.name, is_local: true });
                              }}
                            >
                              <Trash2 className="size-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Remote branches */}
              {filteredRemote.length > 0 && (
                <div className={cn(filteredLocal.length > 0 && "mt-1 pt-1 border-t border-border/50")}>
                  <div className="flex items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <span>{tr("toolbar.remote", "Remote")}</span>
                    <span className="text-[9px] font-mono opacity-70">{filteredRemote.length}</span>
                  </div>
                  {filteredRemote.map((b) => (
                    <div
                      key={b.name}
                      className="group flex items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-accent/70 cursor-pointer"
                      onClick={() => doCheckoutRemote(b.name)}
                      title={tr("branch.checkoutRemoteTooltip", "Checkout as local tracking branch")}
                    >
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        <Globe className="size-3 shrink-0 text-purple-400" />
                        <span className="truncate font-mono text-muted-foreground group-hover:text-foreground transition-colors">
                          {b.name}
                        </span>
                      </div>

                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                        {/* Quick Checkout */}
                        <button
                          type="button"
                          className="rounded p-1 text-muted-foreground hover:bg-primary/10 hover:text-primary transition-colors cursor-pointer"
                          title={tr("branch.checkoutRemoteTooltip", "Checkout as local tracking branch")}
                          onClick={(e) => {
                            e.stopPropagation();
                            doCheckoutRemote(b.name);
                          }}
                        >
                          <Download className="size-3" />
                        </button>

                        {/* Delete remote branch */}
                        <button
                          type="button"
                          className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors cursor-pointer"
                          title={tr("branch.deleteRemoteTooltip", "Delete branch on remote")}
                          onClick={(e) => {
                            e.stopPropagation();
                            setBranchMenuOpen(false);
                            setDeleteBranchTarget({ name: b.name, is_local: false });
                          }}
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Empty state */}
              {filteredLocal.length === 0 && filteredRemote.length === 0 && (
                <div className="py-5 text-center text-xs text-muted-foreground">
                  {tr("branch.noBranchesFound", "No branches found")}
                </div>
              )}
            </div>

            {/* New branch footer */}
            <div className="border-t border-border/50 p-1 bg-muted/20 shrink-0">
              <button
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
                onClick={doCreateBranch}
              >
                <Plus className="size-3.5 text-primary" />
                <span>{tr("toolbar.newBranch", "New branch…")}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="mx-1 h-4 w-px bg-border" />

      {/* Push with Force Push dropdown option */}
      <div className="relative flex items-center">
        <button
          className={cn(
            "inline-flex items-center gap-1 rounded-l px-1.5 py-0.5 transition-colors",
            "hover:bg-muted",
            busy && !isPushActive && "opacity-50",
          )}
          onClick={() => {
            if (isPushActive) {
              ipc.remote.cancelPush().catch(() => {});
              setIsPushingStore(false);
              setOpBusy(null);
              notify.warning(tr("toolbar.pushCancelled", "Push cancelled"));
            } else {
              doPush(false);
            }
          }}
          disabled={busy && !isPushActive}
          title={
            isPushActive
              ? tr("toolbar.cancelPush", "Cancel Push")
              : tr("toolbar.push", "Push")
          }
        >
          {isPushActive ? (
            <span className="flex items-center gap-1 text-red-500 font-medium">
              <Loader2 className="size-3.5 animate-spin" />
              <X className="size-3 hover:scale-125 transition-transform" />
            </span>
          ) : (
            <Upload className="size-3.5" />
          )}
          <span className="hidden sm:inline">
            {isPushActive
              ? tr("common.cancel", "Cancel")
              : tr("toolbar.push", "Push")}
          </span>
          {!isPushActive && (branch.unpushed > 0 || branch.ahead > 0) && (
            <span className="flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400">
              <ArrowUp className="size-3" />
              {branch.unpushed > 0 ? branch.unpushed : branch.ahead}
            </span>
          )}
        </button>
        <button
          className={cn(
            "inline-flex items-center rounded-r border-l border-border/60 px-1 py-0.5 transition-colors hover:bg-muted",
            pushMenuOpen && "bg-muted",
            busy && "opacity-50",
          )}
          onClick={(e) => {
            e.stopPropagation();
            setPushMenuOpen((v) => !v);
          }}
          disabled={busy}
          title={tr("toolbar.pushOptions", "Push options")}
          aria-label={tr("toolbar.pushOptions", "Push options")}
        >
          <ChevronDown className="size-3 text-muted-foreground" />
        </button>

        {pushMenuOpen && (
          <div
            className="absolute left-0 top-full z-50 mt-1 w-44 rounded-md border bg-popover p-1 shadow-lg text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
              onClick={() => {
                setPushMenuOpen(false);
                void doPush(false);
              }}
            >
              <Upload className="size-3.5 text-muted-foreground" />
              <span>{tr("toolbar.push", "Push")}</span>
            </button>
            <button
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-red-500 font-semibold transition-colors hover:bg-red-500/10"
              onClick={doForcePush}
            >
              <Upload className="size-3.5 text-red-500" />
              <span>{tr("toolbar.forcePush", "Force Push (--force)")}</span>
            </button>
          </div>
        )}
      </div>

      {/* Pull */}
      <button
        className={cn(
          "inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
          "hover:bg-muted",
          busy && "opacity-50",
        )}
        onClick={() => doPull()}
        disabled={busy}
        title={tr("toolbar.pull", "Pull")}
      >
        {opBusy === "pull" ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : (
          <Download className="size-3.5" />
        )}
        <span className="hidden sm:inline">{tr("toolbar.pull", "Pull")}</span>
        {(branch.unpulled > 0 || branch.behind > 0) && (
          <span className="flex items-center gap-0.5 rounded bg-amber-100 px-1 py-0.5 text-[10px] font-bold text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
            <ArrowDown className="size-2.5" />
            {branch.unpulled > 0 ? branch.unpulled : branch.behind}
          </span>
        )}
      </button>

      {/* Fetch */}
      <button
        className={cn(
          "inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
          "hover:bg-muted",
          busy && "opacity-50",
        )}
        onClick={doFetch}
        disabled={busy}
        title={tr("toolbar.fetch", "Fetch")}
      >
        {opBusy === "fetch" ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : (
          <FetchIcon className="size-3.5" />
        )}
        <span className="hidden sm:inline">{tr("toolbar.fetch", "Fetch")}</span>
      </button>

      {/* Share to remote */}
      <button
        className={cn(
          "inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
          "hover:bg-muted",
          busy && "opacity-50",
        )}
        onClick={() => {
          if (!isRepoReady) {
            notify.error(tr("toolbar.notRepo", "This folder is not a Git repository"));
            return;
          }
          setShareOpen(true);
        }}
        disabled={busy}
        title={tr("toolbar.share", "Share to Remote")}
      >
        <Share2 className="size-3.5" />
        <span className="hidden sm:inline">{tr("toolbar.share", "Share")}</span>
      </button>

      {/* GitHub Actions */}
      <button
        type="button"
        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors hover:bg-muted disabled:opacity-50"
        disabled={!isRepoReady}
        onClick={() => setActionsOpen(true)}
        title="GitHub Actions"
      >
        <Play className="size-3.5" />
        <span className="hidden sm:inline">Actions</span>
      </button>
      {/* Release & Tag */}
      <button
        className={cn(
          "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-primary transition-colors hover:bg-primary/10",
          busy && "opacity-50",
        )}
        onClick={() => {
          if (!isRepoReady) {
            notify.error(tr("toolbar.notRepo", "This folder is not a Git repository"));
            return;
          }
          setReleaseOpen(true);
        }}
        disabled={busy}
        title={tr("release.title", "Release & Tag Manager")}
      >
        <Rocket className="size-3.5" />
        <span className="hidden sm:inline">
          {tr("release.submitBtn", "Release", { tag: "" }).replace(/\s+$/, "")}
        </span>
      </button>

      <div className="mx-1 h-4 w-px bg-border" />

      {/* Stash */}
      <div className="relative">
        <button
          className={cn(
            "inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
            "hover:bg-muted",
            (busy || stashMenuOpen) && "opacity-50",
          )}
          onClick={(e) => {
            e.stopPropagation();
            if (storeStashes.length === 0) {
              setStoreSaveOpen(true, false);
            } else {
              setStashMenuOpen((v) => !v);
            }
          }}
          disabled={busy}
          title={tr("toolbar.stash", "Stash")}
        >
          <Archive className="size-3.5" />
          <span className="hidden sm:inline">{tr("toolbar.stash", "Stash")}</span>
          {storeStashes.length > 0 && (
            <span className="rounded bg-muted px-1 text-[10px] font-bold">
              {storeStashes.length}
            </span>
          )}
          <ChevronDown className="size-3 text-muted-foreground" />
        </button>

        {stashMenuOpen && (
          <div
            className="absolute left-0 top-full z-50 mt-1 w-72 overflow-hidden rounded-lg border bg-popover p-1.5 shadow-xl text-xs select-none"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Save Stash action */}
            <button
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-foreground font-medium transition-colors hover:bg-accent cursor-pointer"
              onClick={() => {
                setStashMenuOpen(false);
                setStoreSaveOpen(true, false);
              }}
            >
              <Plus className="size-3.5 text-primary" />
              <span>{tr("stash.quickSave", "Save stash…")}</span>
            </button>

            {storeStashes.length > 0 ? (
              <div className="my-1 border-t border-border/50 pt-1">
                <div className="mb-1 flex items-center justify-between px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <span>{tr("toolbar.stashList", "Saved stashes")}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setStashMenuOpen(false);
                      setStoreManageOpen(true);
                    }}
                    className="text-primary hover:underline lowercase font-normal cursor-pointer"
                  >
                    {tr("common.viewAll", "view all")}
                  </button>
                </div>
                <div className="max-h-48 overflow-y-auto space-y-0.5 scrollbar-thin">
                  {storeStashes.slice(0, 5).map((entry) => (
                    <div
                      key={entry.index}
                      onClick={() => {
                        setStashMenuOpen(false);
                        setStoreManageOpen(true, entry.index);
                      }}
                      className="group flex items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-accent/60 cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="shrink-0 rounded bg-muted px-1 py-0.2 font-mono text-[9px] font-semibold text-muted-foreground">
                          #{entry.index}
                        </span>
                        <span className="truncate text-foreground font-medium text-[11px]">
                          {entry.message || `stash@{${entry.index}}`}
                        </span>
                      </div>
                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                        {/* Quick Apply */}
                        <button
                          type="button"
                          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-primary/10 hover:text-primary transition-colors cursor-pointer"
                          onClick={async (e) => {
                            e.stopPropagation();
                            setStashMenuOpen(false);
                            setOpBusy("stash");
                            try {
                              await ipc.stash.apply(repoPath, entry.index);
                              notify.success(tr("stash.applySuccess", "Stash applied"));
                              onRefresh?.();
                            } catch (err: unknown) {
                              const errMsg = err instanceof Error ? err.message : String(err);
                              if (errMsg.toLowerCase().includes("conflict") || errMsg.toLowerCase().includes("merge conflict")) {
                                notify.warning(
                                  tr("stash.applyConflictWarning", "Stash applied with conflicts. Stash was preserved safely."),
                                );
                                onRefresh?.();
                              } else {
                                notify.error(`${tr("stash.actionFailed", "Failed")}: ${errMsg}`);
                              }
                            } finally {
                              setOpBusy(null);
                            }
                          }}
                          title={tr("stash.apply", "Apply")}
                        >
                          <Play className="size-3 fill-current" />
                        </button>
                        {/* Quick Pop */}
                        <button
                          type="button"
                          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-primary/10 hover:text-primary transition-colors cursor-pointer"
                          onClick={async (e) => {
                            e.stopPropagation();
                            setStashMenuOpen(false);
                            setOpBusy("stash");
                            try {
                              await ipc.stash.pop(repoPath, entry.index);
                              notify.success(tr("toolbar.popped", "Stash restored"));
                              onRefresh?.();
                            } catch (err: unknown) {
                              const errMsg = err instanceof Error ? err.message : String(err);
                              if (errMsg.toLowerCase().includes("conflict") || errMsg.toLowerCase().includes("merge conflict")) {
                                notify.warning(
                                  tr("stash.applyConflictWarning", "Stash applied with conflicts. Stash was preserved safely."),
                                );
                                onRefresh?.();
                              } else {
                                notify.error(`${tr("toolbar.popFailed", "Restore stash failed")}: ${errMsg}`);
                              }
                            } finally {
                              setOpBusy(null);
                            }
                          }}
                          title={tr("toolbar.stashPop", "Restore & Delete (Pop)")}
                        >
                          <RotateCcw className="size-3" />
                        </button>
                        {/* Quick Drop */}
                        <button
                          type="button"
                          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors cursor-pointer"
                          onClick={async (e) => {
                            e.stopPropagation();
                            setStashMenuOpen(false);
                            const confirmed = await confirmAction({
                              title: tr("toolbar.dropStashTitle", "Delete Stash"),
                              description: tr(
                                "toolbar.confirmDropStash",
                                'Are you sure you want to delete stash "{{message}}"? This action cannot be undone.',
                                { message: entry.message || `stash@{${entry.index}}` },
                              ),
                              confirmText: tr("actions.delete", "Delete"),
                              cancelText: tr("actions.cancel", "Cancel"),
                              variant: "danger",
                            });
                            if (!confirmed) return;
                            setOpBusy("stash");
                            try {
                              await ipc.stash.drop(repoPath, entry.index);
                              notify.success(tr("toolbar.stashDropped", "Stash deleted"));
                              loadStoreStashes(repoPath);
                              onRefresh?.();
                            } catch (err) {
                              notify.error(err instanceof Error ? err.message : String(err));
                            } finally {
                              setOpBusy(null);
                            }
                          }}
                          title={tr("toolbar.stashDrop", "Delete")}
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-1 border-t border-border/50 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setStashMenuOpen(false);
                      setStoreManageOpen(true);
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/10 transition-colors cursor-pointer"
                  >
                    <Layers className="size-3" />
                    <span>{tr("stash.manageStashes", "Manage stashes…")}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="px-2 py-2 text-center text-[11px] text-muted-foreground">
                {tr("toolbar.noStash", "No stashes")}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Worktrees */}
      <div className="relative">
        <button
          className={cn(
            "inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
            "hover:bg-muted",
            (busy || worktreeMenuOpen) && "opacity-50",
          )}
          onClick={(e) => {
            e.stopPropagation();
            if (storeWorktrees.length <= 1) {
              setHasOpenedAddWorktree(true);
              setStoreWorktreeAddOpen(true);
            } else {
              setWorktreeMenuOpen((v) => !v);
            }
          }}
          disabled={busy}
          title={tr("worktree.title", "Worktree")}
        >
          <GitFork className="size-3.5" />
          <span className="hidden sm:inline">{tr("worktree.title", "Worktree")}</span>
          {storeWorktrees.length > 1 && (
            <span className="rounded bg-muted px-1 text-[10px] font-bold">
              {storeWorktrees.length}
            </span>
          )}
          <ChevronDown className="size-3 text-muted-foreground" />
        </button>

        {worktreeMenuOpen && (
          <div
            className="absolute left-0 top-full z-50 mt-1 w-72 overflow-hidden rounded-lg border bg-popover p-1.5 shadow-xl text-xs select-none"
            onClick={(e) => e.stopPropagation()}
          >
            {/* New Worktree action */}
            <button
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-foreground font-medium transition-colors hover:bg-accent cursor-pointer"
              onClick={() => {
                setWorktreeMenuOpen(false);
                setHasOpenedAddWorktree(true);
                setStoreWorktreeAddOpen(true);
              }}
            >
              <Plus className="size-3.5 text-primary" />
              <span>{tr("worktree.quickAdd", "New worktree…")}</span>
            </button>

            {storeWorktrees.length > 0 && (
              <div className="my-1 border-t border-border/50 pt-1">
                <div className="mb-1 flex items-center justify-between px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <span>{tr("worktree.listTitle", "Linked Worktrees")}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setWorktreeMenuOpen(false);
                      setHasOpenedWorktreeManage(true);
                      setStoreWorktreeManageOpen(true);
                    }}
                    className="text-primary hover:underline lowercase font-normal cursor-pointer"
                  >
                    {tr("common.manage", "manage")}
                  </button>
                </div>

                <div className="max-h-52 overflow-y-auto space-y-0.5 scrollbar-thin">
                  {storeWorktrees.map((w) => {
                    const isActive = pathsEqual(w.path, repoPath);
                    return (
                      <div
                        key={w.path}
                        onClick={() => {
                          if (!isActive) {
                            setWorktreeMenuOpen(false);
                            openWorktreeInGitPilot(w.path);
                          }
                        }}
                        className={cn(
                          "group flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer",
                          isActive
                            ? "bg-primary/10 text-primary font-medium"
                            : "hover:bg-accent/60 text-foreground",
                        )}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <GitBranch className="size-3 text-muted-foreground shrink-0" />
                          <span className="truncate text-[11px] font-mono">
                            {w.branch || (w.is_detached ? "detached" : "HEAD")}
                          </span>
                          {w.is_main && (
                            <span className="rounded bg-sky-500/10 px-1 py-0.2 font-sans text-[9px] text-sky-400">
                              main
                            </span>
                          )}
                          {isActive && (
                            <span className="size-1.5 rounded-full bg-emerald-400 shrink-0" />
                          )}
                        </div>

                        {!isActive && (
                          <span className="text-[10px] text-muted-foreground group-hover:text-primary transition-colors shrink-0">
                            {tr("worktree.switch", "Switch")}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="mt-1 border-t border-border/50 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setWorktreeMenuOpen(false);
                      setHasOpenedWorktreeManage(true);
                      setStoreWorktreeManageOpen(true);
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/10 transition-colors cursor-pointer"
                  >
                    <Layers className="size-3" />
                    <span>{tr("worktree.manageAll", "Manage worktrees…")}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {hasOpenedShare && (
        <Suspense fallback={null}>
          <ShareDialog
            open={shareOpen}
            onClose={() => setShareOpen(false)}
            repoPath={repoPath}
            onPushed={() => onRefresh?.()}
          />
        </Suspense>
      )}
      {hasOpenedRelease && (
        <Suspense fallback={null}>
          <ReleaseDialog
            open={releaseOpen}
            onClose={() => setReleaseOpen(false)}
            repoPath={repoPath}
            accountId={currentAccount?.id ?? null}
            onReleased={() => onRefresh?.()}
          />
        </Suspense>
      )}
      {actionsOpen && repo && (
        <Suspense fallback={null}>
          <GitHubActionsDialog
            key={repo.id}
            repoPath={repoPath}
            accountId={currentAccount?.id ?? null}
            branchName={branch.name ?? null}
            onClose={() => setActionsOpen(false)}
          />
        </Suspense>
      )}
      {hasOpenedCreateBranch && (
        <Suspense fallback={null}>
          <CreateBranchDialog
            open={createBranchOpen}
            onClose={() => setCreateBranchOpen(false)}
            repoPath={repoPath}
            currentBranch={branch.name ?? null}
            branches={branchList}
            onCreated={() => onRefresh?.()}
          />
        </Suspense>
      )}
      {hasOpenedSaveStash && (
        <Suspense fallback={null}>
          <SaveStashDialog
            open={storeSaveOpen}
            onClose={() => setStoreSaveOpen(false)}
            repoPath={repoPath}
            currentBranch={branch.name ?? null}
            stagedOnly={stagedOnlyForSave}
            onSaved={() => onRefresh?.()}
          />
        </Suspense>
      )}
      {hasOpenedManageStash && (
        <Suspense fallback={null}>
          <StashManageModal
            open={storeManageOpen}
            onClose={() => setStoreManageOpen(false)}
            repoPath={repoPath}
            currentBranch={branch.name ?? null}
            onInspectInWorkspace={onInspectCommitDiff}
            onMutated={() => onRefresh?.()}
          />
        </Suspense>
      )}
      {smartCheckoutState.open && (
        <Suspense fallback={null}>
          <SmartCheckoutModal
            open={smartCheckoutState.open}
            repoPath={repoPath}
            targetBranch={smartCheckoutState.targetBranch}
            conflictingFiles={smartCheckoutState.conflictingFiles}
            onClose={() => setSmartCheckoutState((p) => ({ ...p, open: false }))}
            onSuccess={() => onRefresh?.()}
          />
        </Suspense>
      )}
      {hasOpenedWorktreeManage && (
        <Suspense fallback={null}>
          <WorktreeManageModal
            open={storeWorktreeManageOpen}
            onClose={() => setStoreWorktreeManageOpen(false)}
            repoPath={repoPath}
            onOpenAdd={() => {
              setHasOpenedAddWorktree(true);
              setStoreWorktreeAddOpen(true);
            }}
            onMutated={() => onRefresh?.()}
          />
        </Suspense>
      )}
      {hasOpenedAddWorktree && (
        <Suspense fallback={null}>
          <AddWorktreeDialog
            open={storeWorktreeAddOpen}
            onClose={() => setStoreWorktreeAddOpen(false)}
            repoPath={repoPath}
            currentBranch={branch.name ?? null}
            branches={branchList}
            onCreated={() => onRefresh?.()}
          />
        </Suspense>
      )}
      {hasOpenedRenameBranch && renameBranchTarget && (
        <Suspense fallback={null}>
          <RenameBranchDialog
            open={Boolean(renameBranchTarget)}
            onClose={() => setRenameBranchTarget(null)}
            repoPath={repoPath}
            branchName={renameBranchTarget}
            branches={branchList}
            onRenamed={() => {
              refreshBranches();
              onRefresh?.();
            }}
          />
        </Suspense>
      )}
      {hasOpenedDeleteBranch && deleteBranchTarget && (
        <Suspense fallback={null}>
          <DeleteBranchDialog
            open={Boolean(deleteBranchTarget)}
            onClose={() => setDeleteBranchTarget(null)}
            repoPath={repoPath}
            branch={deleteBranchTarget}
            onDeleted={() => {
              refreshBranches();
              onRefresh?.();
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
