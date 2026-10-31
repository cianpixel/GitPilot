import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  GitFork,
  GitBranch,
  FolderOpen,
  Copy,
  Lock,
  Unlock,
  Trash2,
  X,
  Plus,
  RefreshCw,
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Loader2,
  Compass,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { notify } from "@/lib/toast";
import { confirmAction } from "@/lib/confirm";
import * as ipc from "@/lib/ipc";
import { useWorktreeStore } from "./store";
import { pathsEqual } from "@/lib/utils";

interface Props {
  open: boolean;
  onClose: () => void;
  repoPath: string;
  onOpenAdd?: () => void;
  onMutated?: () => void;
}

export function WorktreeManageModal({
  open,
  onClose,
  repoPath,
  onOpenAdd,
  onMutated,
}: Props) {
  const { t } = useTranslation();
  const {
    worktrees,
    isLoading,
    loadWorktrees,
    removeWorktree,
    lockWorktree,
    unlockWorktree,
    pruneWorktrees,
    openWorktreeInGitPilot,
  } = useWorktreeStore();

  const [busyAction, setBusyAction] = useState<string | null>(null);

  useEffect(() => {
    if (open && repoPath) {
      loadWorktrees(repoPath);
    }
  }, [open, repoPath, loadWorktrees]);

  if (!open) return null;

  const handleCopyPath = (path: string) => {
    navigator.clipboard.writeText(path);
    notify.success(t("common.copied", "Path copied to clipboard"));
  };

  const handleOpenExplorer = async (path: string) => {
    try {
      await ipc.repos.openInFileManager(path, null);
    } catch (err: any) {
      notify.error(`${t("actions.openFailed", "Failed to open folder")}: ${err?.message || String(err)}`);
    }
  };

  const handleSwitchWorktree = async (path: string) => {
    if (busyAction) return;
    setBusyAction(`switch-${path}`);
    try {
      await openWorktreeInGitPilot(path);
      notify.success(t("worktree.switchedSuccess", "Switched workspace to worktree at {{path}}", { path }));
      onMutated?.();
      onClose();
    } catch (err: any) {
      notify.error(`${t("worktree.switchFailed", "Failed to switch worktree")}: ${err?.message || String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleLock = async (w: ipc.WorktreeInfo) => {
    if (!repoPath || busyAction) return;
    setBusyAction(`lock-${w.path}`);
    try {
      if (w.is_locked) {
        await unlockWorktree(repoPath, w.path);
        notify.success(t("worktree.unlockedSuccess", "Worktree unlocked"));
      } else {
        await lockWorktree(repoPath, w.path);
        notify.success(t("worktree.lockedSuccess", "Worktree locked"));
      }
      onMutated?.();
    } catch (err: any) {
      notify.error(`${t("worktree.lockFailed", "Lock operation failed")}: ${err?.message || String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemove = async (w: ipc.WorktreeInfo) => {
    if (!repoPath || busyAction || w.is_main) return;

    const confirmed = await confirmAction({
      title: t("worktree.confirmRemoveTitle", "Remove Worktree"),
      description: t(
        "worktree.confirmRemoveDesc",
        'Are you sure you want to remove worktree at "{{path}}"? The directory and its linked git state will be removed.',
        { path: w.path },
      ),
      confirmText: t("common.delete", "Delete"),
      variant: "danger",
    });

    if (!confirmed) return;

    setBusyAction(`remove-${w.path}`);
    try {
      await removeWorktree(repoPath, w.path, false);
      notify.success(t("worktree.removedSuccess", "Worktree removed successfully"));
      onMutated?.();
    } catch (err: any) {
      const errMsg = String(err?.message || err);
      // If worktree contains modified or untracked files, Git refuses removal without --force
      if (
        errMsg.toLowerCase().includes("modified or untracked files") ||
        errMsg.toLowerCase().includes("use --force") ||
        errMsg.toLowerCase().includes("force")
      ) {
        const forceConfirmed = await confirmAction({
          title: t("worktree.forceRemoveTitle", "Force Remove Worktree"),
          description: t(
            "worktree.forceRemoveDesc",
            'This worktree contains modified or untracked changes. Force removing will permanently discard all changes at "{{path}}". Proceed?',
            { path: w.path },
          ),
          confirmText: t("worktree.forceRemoveBtn", "Force Remove"),
          variant: "danger",
        });

        if (forceConfirmed) {
          try {
            await removeWorktree(repoPath, w.path, true);
            notify.success(t("worktree.removedSuccess", "Worktree force removed successfully"));
            onMutated?.();
          } catch (forceErr: any) {
            notify.error(
              `${t("worktree.removeFailed", "Failed to remove worktree")}: ${forceErr?.message || String(forceErr)}`,
            );
          }
        }
      } else {
        notify.error(`${t("worktree.removeFailed", "Failed to remove worktree")}: ${errMsg}`);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrune = async () => {
    if (!repoPath || busyAction) return;
    setBusyAction("prune");
    try {
      await pruneWorktrees(repoPath);
      notify.success(t("worktree.prunedSuccess", "Dead worktrees pruned successfully"));
      onMutated?.();
    } catch (err: any) {
      notify.error(`${t("worktree.pruneFailed", "Failed to prune worktrees")}: ${err?.message || String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const hasPrunable = worktrees.some((w) => w.is_prunable);

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
        onClick={onClose}
      >
        <motion.div
          initial={{ scale: 0.95, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.95, opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="w-full max-w-2xl rounded-xl border border-border bg-card shadow-2xl overflow-hidden flex flex-col max-h-[85vh] text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-border/60 px-5 py-3.5 bg-muted/20 shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <GitFork className="size-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <span>{t("worktree.manageTitle", "Manage Worktrees")}</span>
                  <span className="rounded-full bg-primary/10 px-2 py-0.2 font-mono text-[11px] font-semibold text-primary">
                    {worktrees.length}
                  </span>
                </h3>
                <p className="text-[11px] text-muted-foreground truncate max-w-md font-mono">
                  {repoPath}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {hasPrunable && (
                <button
                  type="button"
                  onClick={handlePrune}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-500 hover:bg-amber-500/20 transition-colors"
                  title={t("worktree.pruneTooltip", "Prune missing worktree references")}
                >
                  <AlertTriangle className="size-3" />
                  <span>{t("worktree.pruneBtn", "Prune Dead")}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => loadWorktrees(repoPath)}
                disabled={busyAction !== null || isLoading}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 transition-colors"
                title={t("common.refresh", "Refresh")}
              >
                <RefreshCw className={`size-3.5 ${isLoading ? "animate-spin" : ""}`} />
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAdd?.();
                }}
                className="inline-flex items-center gap-1.5 rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground hover:bg-primary/90 transition-colors"
              >
                <Plus className="size-3.5" />
                <span>{t("worktree.addBtn", "New Worktree")}</span>
              </button>

              <div className="mx-1 h-4 w-px bg-border/60" />

              <button
                type="button"
                onClick={onClose}
                className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                title={t("common.close", "Close")}
              >
                <X className="size-4" />
              </button>
            </div>
          </div>

          {/* Worktree Cards List */}
          <div className="flex-1 overflow-y-auto p-5 space-y-3 scrollbar-thin">
            {isLoading && worktrees.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground gap-2">
                <Loader2 className="size-6 animate-spin text-primary" />
                <span>{t("worktree.loading", "Loading worktrees…")}</span>
              </div>
            ) : worktrees.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-muted-foreground gap-2">
                <GitFork className="size-8 opacity-40" />
                <p className="font-medium text-foreground">{t("worktree.noWorktrees", "No worktrees found")}</p>
                <p className="text-xs max-w-sm">
                  {t(
                    "worktree.emptyHint",
                    "Worktrees let you check out and work on multiple branches simultaneously in separate directories.",
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAdd?.();
                  }}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
                >
                  <Plus className="size-3.5" />
                  <span>{t("worktree.addFirst", "Add your first worktree")}</span>
                </button>
              </div>
            ) : (
              worktrees.map((w) => {
                const isActive = pathsEqual(w.path, repoPath);
                const isBusy = busyAction?.includes(w.path);

                return (
                  <div
                    key={w.path}
                    className={`rounded-xl border p-4 transition-all ${
                      isActive
                        ? "border-primary/40 bg-primary/5 shadow-xs"
                        : "border-border bg-card hover:border-border/90 hover:bg-muted/30"
                    }`}
                  >
                    {/* Top Row: Badges & Status */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        {w.is_main ? (
                          <span className="rounded-md bg-sky-500/10 px-2 py-0.5 font-semibold text-[10px] text-sky-400 border border-sky-500/20">
                            {t("worktree.mainRepoBadge", "Main Repository")}
                          </span>
                        ) : (
                          <span className="rounded-md bg-secondary px-2 py-0.5 font-medium text-[10px] text-muted-foreground">
                            {t("worktree.linkedBadge", "Linked Worktree")}
                          </span>
                        )}

                        {isActive && (
                          <span className="flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 font-semibold text-[10px] text-emerald-400 border border-emerald-500/20">
                            <span className="size-1.5 rounded-full bg-emerald-400 animate-pulse" />
                            <span>{t("worktree.activeWorkspace", "Active Workspace")}</span>
                          </span>
                        )}

                        {w.is_locked && (
                          <span
                            className="flex items-center gap-1 rounded-md bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-500 border border-amber-500/20"
                            title={w.lock_reason || t("worktree.locked", "Locked")}
                          >
                            <Lock className="size-2.5" />
                            <span>
                              {w.lock_reason
                                ? `${t("worktree.locked", "Locked")}: ${w.lock_reason}`
                                : t("worktree.locked", "Locked")}
                            </span>
                          </span>
                        )}

                        {w.is_prunable && (
                          <span
                            className="flex items-center gap-1 rounded-md bg-destructive/10 px-2 py-0.5 text-[10px] font-semibold text-destructive border border-destructive/20"
                            title={w.prune_reason || t("worktree.missingFromDisk", "Missing on disk")}
                          >
                            <AlertTriangle className="size-2.5" />
                            <span>{t("worktree.missingFromDisk", "Missing on disk")}</span>
                          </span>
                        )}
                      </div>

                      {/* Head Commit */}
                      <span className="font-mono text-[11px] text-muted-foreground shrink-0">
                        {w.head_oid.substring(0, 8)}
                      </span>
                    </div>

                    {/* Middle Row: Branch & Path */}
                    <div className="mt-2.5 space-y-1">
                      <div className="flex items-center gap-1.5">
                        {w.is_detached ? (
                          <div className="flex items-center gap-1 text-muted-foreground font-medium">
                            <Compass className="size-3.5 text-amber-400" />
                            <span>{t("worktree.detachedHead", "Detached HEAD")}</span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1 text-foreground font-semibold">
                            <GitBranch className="size-3.5 text-primary" />
                            <span className="font-mono">{w.branch || "HEAD"}</span>
                          </div>
                        )}
                      </div>

                      {/* Directory Path */}
                      <div className="flex items-center gap-2 text-muted-foreground text-[11px]">
                        <span className="font-mono truncate select-all" title={w.path}>
                          {w.path}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleCopyPath(w.path)}
                            className="rounded p-1 hover:bg-muted hover:text-foreground transition-colors"
                            title={t("common.copyPath", "Copy Path")}
                          >
                            <Copy className="size-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenExplorer(w.path)}
                            className="rounded p-1 hover:bg-muted hover:text-foreground transition-colors"
                            title={t("actions.revealInExplorer", "Reveal in Explorer")}
                          >
                            <FolderOpen className="size-3 text-amber-500" />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Bottom Row: Actions */}
                    <div className="mt-3 pt-2.5 border-t border-border/50 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {!isActive ? (
                          <button
                            type="button"
                            onClick={() => handleSwitchWorktree(w.path)}
                            disabled={isBusy || w.is_prunable}
                            className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2.5 py-1 text-xs font-medium text-foreground hover:bg-primary hover:text-primary-foreground disabled:opacity-50 transition-colors"
                          >
                            {isBusy ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <ArrowRightLeft className="size-3" />
                            )}
                            <span>{t("worktree.openInGitPilot", "Open in GitPilot")}</span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                            <CheckCircle2 className="size-3 text-emerald-400" />
                            <span>{t("worktree.currentActive", "Current active window")}</span>
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1">
                        {!w.is_main && (
                          <>
                            {/* Lock / Unlock Toggle */}
                            <button
                              type="button"
                              onClick={() => handleToggleLock(w)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 transition-colors"
                              title={
                                w.is_locked
                                  ? t("worktree.unlockTooltip", "Unlock worktree")
                                  : t("worktree.lockTooltip", "Lock worktree against pruning")
                              }
                            >
                              {w.is_locked ? (
                                <Unlock className="size-3.5 text-amber-500" />
                              ) : (
                                <Lock className="size-3.5" />
                              )}
                            </button>

                            {/* Remove Worktree */}
                            <button
                              type="button"
                              onClick={() => handleRemove(w)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1 rounded-md p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50 transition-colors"
                              title={t("worktree.removeTooltip", "Remove worktree")}
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-border/60 px-5 py-3 bg-muted/10 shrink-0">
            <span className="text-[11px] text-muted-foreground">
              {t(
                "worktree.footerTip",
                "Tip: Worktrees share the same Git history, stashes, and remotes with zero disk duplication.",
              )}
            </span>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              {t("common.close", "Close")}
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
