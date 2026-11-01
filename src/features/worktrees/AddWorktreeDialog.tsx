import { useState, useEffect, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  GitFork,
  FolderOpen,
  GitBranch,
  X,
  Loader2,
  Lock,
  Compass,
  Plus,
  AlertCircle,
} from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { notify } from "@/lib/toast";
import * as ipc from "@/lib/ipc";
import { useWorktreeStore } from "./store";
import { getDirName, getFileName, joinPath } from "@/lib/utils";

interface Props {
  open: boolean;
  onClose: () => void;
  repoPath: string;
  currentBranch?: string | null;
  branches?: ipc.BranchSummary[];
  onCreated?: () => void;
}

export function AddWorktreeDialog({
  open,
  onClose,
  repoPath,
  currentBranch,
  branches = [],
  onCreated,
}: Props) {
  const { t } = useTranslation();
  const worktrees = useWorktreeStore((s) => s.worktrees);
  const addWorktree = useWorktreeStore((s) => s.addWorktree);
  const openWorktreeInGitPilot = useWorktreeStore((s) => s.openWorktreeInGitPilot);

  const [mode, setMode] = useState<"existing" | "new" | "detached">("new");
  const [targetPath, setTargetPath] = useState("");
  const [selectedBranch, setSelectedBranch] = useState("");
  const [newBranchName, setNewBranchName] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [shouldLock, setShouldLock] = useState(false);
  const [lockReason, setLockReason] = useState("");
  const [switchImmediately, setSwitchImmediately] = useState(true);
  const [busy, setBusy] = useState(false);
  const [branchFilter, setBranchFilter] = useState("");

  // Map of branches that are currently checked out in ANY worktree
  const checkedOutBranches = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of worktrees) {
      if (w.branch) {
        map.set(w.branch, w.path);
      }
    }
    return map;
  }, [worktrees]);

  // Clean local & remote branches list
  const availableBranches = useMemo(() => {
    return branches.filter((b) => {
      if (!branchFilter.trim()) return true;
      return b.name.toLowerCase().includes(branchFilter.toLowerCase());
    });
  }, [branches, branchFilter]);

  // Derive default target directory path based on branch name
  useEffect(() => {
    if (!open || !repoPath) return;

    const parentDir = getDirName(repoPath);
    const repoFolder = getFileName(repoPath);

    let suffix = "worktree";
    if (mode === "new" && newBranchName.trim()) {
      suffix = newBranchName.trim().replace(/[/\\?%*:|"<>]/g, "-");
    } else if (mode === "existing" && selectedBranch) {
      suffix = selectedBranch.replace(/[/\\?%*:|"<>]/g, "-");
    } else if (mode === "detached") {
      suffix = "detached";
    }

    const suggested = joinPath(parentDir, `${repoFolder}-${suffix}`);
    setTargetPath(suggested);
  }, [open, repoPath, mode, newBranchName, selectedBranch]);

  // Initialize form state
  useEffect(() => {
    if (open) {
      setMode("new");
      setNewBranchName("");
      setBaseBranch(currentBranch || "HEAD");
      setShouldLock(false);
      setLockReason("");
      setSwitchImmediately(true);
      setBranchFilter("");

      // Pick first available existing branch not checked out
      const firstAvailable = branches.find((b) => b.is_local && !checkedOutBranches.has(b.name));
      if (firstAvailable) {
        setSelectedBranch(firstAvailable.name);
      }
    }
  }, [open, currentBranch, branches, checkedOutBranches]);

  const handleBrowseFolder = async () => {
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title: t("worktree.selectLocationTitle", "Select Worktree Location"),
      });
      if (picked && typeof picked === "string") {
        setTargetPath(picked);
      }
    } catch {
      // ignore
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!repoPath || busy) return;

    const cleanPath = targetPath.trim();
    if (!cleanPath) {
      notify.error(t("worktree.pathRequired", "Please specify a target directory path"));
      return;
    }

    if (mode === "new") {
      const cleanBranch = newBranchName.trim();
      if (!cleanBranch) {
        notify.error(t("worktree.branchNameRequired", "Please enter a new branch name"));
        return;
      }
      if (branches.some((b) => b.name === cleanBranch)) {
        notify.error(t("worktree.branchAlreadyExists", "Branch '{{name}}' already exists", { name: cleanBranch }));
        return;
      }
    } else if (mode === "existing") {
      if (!selectedBranch) {
        notify.error(t("worktree.selectBranchRequired", "Please select a branch to checkout"));
        return;
      }
      const existingWorktree = checkedOutBranches.get(selectedBranch);
      if (existingWorktree) {
        notify.error(
          t(
            "worktree.branchAlreadyCheckedOut",
            "Branch '{{branch}}' is already checked out at {{path}}",
            { branch: selectedBranch, path: existingWorktree },
          ),
        );
        return;
      }
    }

    setBusy(true);
    try {
      const input: ipc.AddWorktreeInput = {
        repo_path: repoPath,
        path: cleanPath,
        branch:
          mode === "new"
            ? baseBranch.trim() || undefined
            : mode === "existing"
            ? selectedBranch
            : undefined,
        new_branch: mode === "new" ? newBranchName.trim() : undefined,
        detach: mode === "detached",
        lock: shouldLock,
        lock_reason: shouldLock && lockReason.trim() ? lockReason.trim() : undefined,
      };

      const created = await addWorktree(input);
      notify.success(
        t("worktree.createdSuccess", "Worktree created at {{path}}", { path: created.path }),
      );

      if (switchImmediately) {
        await openWorktreeInGitPilot(created.path);
        notify.info(
          t("worktree.switchedToWorktree", "Opened worktree in GitPilot: {{path}}", {
            path: created.path,
          }),
        );
      }

      onCreated?.();
      onClose();
    } catch (err: unknown) {
      notify.error(
        `${t("worktree.createFailed", "Failed to create worktree")}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
        onClick={() => !busy && onClose()}
      >
        <motion.div
          initial={{ scale: 0.95, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.95, opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="w-full max-w-lg rounded-xl border border-border bg-card shadow-2xl overflow-hidden text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-border/60 px-5 py-3.5 bg-muted/20">
            <div className="flex items-center gap-2.5">
              <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <GitFork className="size-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  {t("worktree.addTitle", "Add New Worktree")}
                </h3>
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    "worktree.addSubtitle",
                    "Check out another branch in a separate linked working directory.",
                  )}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 transition-colors"
              title={t("common.close", "Close")}
            >
              <X className="size-4" />
            </button>
          </div>

          {/* Form Body */}
          <form onSubmit={handleSubmit} className="p-5 space-y-4">
            {/* Target Path */}
            <div>
              <label className="block text-xs font-medium text-foreground mb-1.5">
                {t("worktree.locationLabel", "Worktree Directory Location")}
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={targetPath}
                  onChange={(e) => setTargetPath(e.target.value)}
                  placeholder="C:/path/to/worktree-directory"
                  disabled={busy}
                  className="flex-1 rounded-md border border-border bg-background px-3 py-2 text-xs font-mono text-foreground placeholder:text-muted-foreground/60 outline-none ring-primary/40 focus:border-primary focus:ring-2 transition-all"
                />
                <button
                  type="button"
                  onClick={handleBrowseFolder}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs font-medium text-foreground hover:bg-muted transition-colors shrink-0"
                >
                  <FolderOpen className="size-3.5 text-amber-500" />
                  <span>{t("actions.browse", "Browse…")}</span>
                </button>
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t(
                  "worktree.locationHint",
                  "Must be an empty or non-existent folder outside the current repo folder.",
                )}
              </p>
            </div>

            {/* Mode Selector Tabs */}
            <div>
              <label className="block text-xs font-medium text-foreground mb-1.5">
                {t("worktree.branchModeLabel", "Branch Configuration")}
              </label>
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-border/80 bg-muted/40 p-1">
                <button
                  type="button"
                  onClick={() => setMode("new")}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors ${
                    mode === "new"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Plus className="size-3" />
                  <span>{t("worktree.modeNew", "New Branch")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode("existing")}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors ${
                    mode === "existing"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <GitBranch className="size-3" />
                  <span>{t("worktree.modeExisting", "Existing Branch")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode("detached")}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors ${
                    mode === "detached"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Compass className="size-3" />
                  <span>{t("worktree.modeDetached", "Detached HEAD")}</span>
                </button>
              </div>
            </div>

            {/* Mode-specific Fields */}
            {mode === "new" && (
              <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">
                    {t("worktree.newBranchName", "New Branch Name")}
                  </label>
                  <input
                    type="text"
                    value={newBranchName}
                    onChange={(e) => setNewBranchName(e.target.value)}
                    placeholder="e.g. feat/dashboard-redesign, fix/auth-bug"
                    disabled={busy}
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/60 outline-none ring-primary/40 focus:border-primary focus:ring-2 transition-all"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">
                    {t("worktree.startPoint", "Based on (Start point)")}
                  </label>
                  <input
                    type="text"
                    value={baseBranch}
                    onChange={(e) => setBaseBranch(e.target.value)}
                    placeholder={currentBranch || "HEAD"}
                    disabled={busy}
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs font-mono text-foreground placeholder:text-muted-foreground/60 outline-none ring-primary/40 focus:border-primary focus:ring-2 transition-all"
                  />
                </div>
              </div>
            )}

            {mode === "existing" && (
              <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-foreground">
                    {t("worktree.selectExistingBranch", "Select Branch to Checkout")}
                  </label>
                  <input
                    type="text"
                    value={branchFilter}
                    onChange={(e) => setBranchFilter(e.target.value)}
                    placeholder={t("common.filter", "Filter…")}
                    className="w-32 rounded border border-border/60 bg-background px-2 py-0.5 text-[11px] text-foreground outline-none focus:border-primary"
                  />
                </div>

                <div className="max-h-40 overflow-y-auto space-y-1 rounded border border-border/60 bg-background p-1.5 scrollbar-thin">
                  {availableBranches.length === 0 ? (
                    <div className="py-4 text-center text-xs text-muted-foreground">
                      {t("worktree.noBranchesMatch", "No branches found")}
                    </div>
                  ) : (
                    availableBranches.map((b) => {
                      const isCheckedOut = checkedOutBranches.has(b.name);
                      const isSelected = selectedBranch === b.name;
                      return (
                        <div
                          key={b.name}
                          onClick={() => !isCheckedOut && setSelectedBranch(b.name)}
                          className={`flex items-center justify-between gap-2 rounded px-2 py-1 text-xs transition-colors ${
                            isCheckedOut
                              ? "opacity-50 cursor-not-allowed bg-muted/30"
                              : isSelected
                              ? "bg-primary/10 text-primary font-medium cursor-pointer"
                              : "hover:bg-muted cursor-pointer"
                          }`}
                        >
                          <div className="flex items-center gap-1.5 truncate">
                            <GitBranch className="size-3 text-muted-foreground shrink-0" />
                            <span className="truncate">{b.name}</span>
                          </div>
                          {isCheckedOut ? (
                            <span className="shrink-0 flex items-center gap-1 text-[10px] text-amber-500 font-normal">
                              <AlertCircle className="size-2.5" />
                              <span>{t("worktree.alreadyInUse", "In worktree")}</span>
                            </span>
                          ) : (
                            isSelected && (
                              <span className="size-1.5 rounded-full bg-primary shrink-0" />
                            )
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {mode === "detached" && (
              <div className="rounded-lg border border-border/60 bg-muted/20 p-3 space-y-2">
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  {t(
                    "worktree.detachedHint",
                    "Checks out a detached HEAD in the new worktree. Useful for inspecting a specific commit, tag, or experiment without creating a branch.",
                  )}
                </p>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">
                    {t("worktree.commitOrTag", "Commit SHA, Tag or Branch")}
                  </label>
                  <input
                    type="text"
                    value={baseBranch}
                    onChange={(e) => setBaseBranch(e.target.value)}
                    placeholder="HEAD, commit SHA, or tag name…"
                    disabled={busy}
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs font-mono text-foreground placeholder:text-muted-foreground/60 outline-none ring-primary/40 focus:border-primary focus:ring-2 transition-all"
                  />
                </div>
              </div>
            )}

            {/* Options */}
            <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={switchImmediately}
                  onChange={(e) => setSwitchImmediately(e.target.checked)}
                  disabled={busy}
                  className="mt-0.5 rounded border-border text-primary focus:ring-primary"
                />
                <div>
                  <span className="font-medium text-foreground">
                    {t("worktree.switchImmediately", "Switch to this worktree in GitPilot")}
                  </span>
                  <p className="text-[11px] text-muted-foreground">
                    {t(
                      "worktree.switchImmediatelyDesc",
                      "Automatically open and activate this worktree in GitPilot once created.",
                    )}
                  </p>
                </div>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer pt-1 border-t border-border/40">
                <input
                  type="checkbox"
                  checked={shouldLock}
                  onChange={(e) => setShouldLock(e.target.checked)}
                  disabled={busy}
                  className="mt-0.5 rounded border-border text-primary focus:ring-primary"
                />
                <div>
                  <span className="font-medium text-foreground flex items-center gap-1.5">
                    <Lock className="size-3 text-muted-foreground" />
                    <span>{t("worktree.lockOnCreation", "Lock worktree against removal")}</span>
                  </span>
                  <p className="text-[11px] text-muted-foreground">
                    {t(
                      "worktree.lockDesc",
                      "Prevents accidental deletion or pruning by git worktree prune.",
                    )}
                  </p>
                </div>
              </label>

              {shouldLock && (
                <div className="pt-1.5 pl-6">
                  <input
                    type="text"
                    value={lockReason}
                    onChange={(e) => setLockReason(e.target.value)}
                    placeholder={t("worktree.lockReasonPlaceholder", "Reason for locking (optional)")}
                    disabled={busy}
                    className="w-full rounded border border-border bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground/60 outline-none focus:border-primary"
                  />
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 transition-colors"
              >
                {t("common.cancel", "Cancel")}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground shadow-xs hover:bg-primary/90 disabled:opacity-50 transition-colors"
              >
                {busy ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    <span>{t("worktree.creating", "Creating worktree…")}</span>
                  </>
                ) : (
                  <>
                    <Plus className="size-3.5" />
                    <span>{t("worktree.createBtn", "Create Worktree")}</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}

