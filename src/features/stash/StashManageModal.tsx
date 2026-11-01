import { useState, useEffect, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Archive,
  X,
  Search,
  Plus,
  Trash2,
  GitBranch,
  Play,
  RotateCcw,
  Check,
  FileCode,
  Clock,
  Layers,
  Loader2,
  ExternalLink,
  ChevronRight,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { cn, formatRelativeTime } from "@/lib/utils";
import { notify } from "@/lib/toast";
import { confirmAction } from "@/lib/confirm";
import { useStashStore } from "./store";

interface Props {
  open: boolean;
  onClose: () => void;
  repoPath: string;
  currentBranch?: string | null;
  onInspectInWorkspace?: (context: {
    commitId: string;
    parentId: string | null;
    summary: string;
    files: ipc.FileDiff[];
    focusFile?: string;
  }) => void;
  onMutated?: () => void;
}

export function StashManageModal({
  open,
  onClose,
  repoPath,
  currentBranch: _currentBranch,
  onInspectInWorkspace,
  onMutated,
}: Props) {
  const { t } = useTranslation();
  const {
    stashes,
    isLoading,
    activeStashIndex,
    activeStashDetail,
    isLoadingDetail,
    setActiveStashIndex,
    loadStashes,
    loadStashDetail,
    setSaveDialogOpen,
    applyStash,
    popStash,
    dropStash,
    branchStash,
    clearAllStashes,
  } = useStashStore();

  const [searchQuery, setSearchQuery] = useState("");
  const [reinstateIndex, setReinstateIndex] = useState(false);
  const [branchingOpen, setBranchingOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [busyOp, setBusyOp] = useState<string | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);

  // Load stash list when opened
  useEffect(() => {
    if (open && repoPath) {
      loadStashes(repoPath);
      setSearchQuery("");
      setBranchingOpen(false);
      setNewBranchName("");
    }
  }, [open, repoPath, loadStashes]);

  // Load active stash detail when selection changes
  useEffect(() => {
    if (open && repoPath && activeStashIndex !== null) {
      loadStashDetail(repoPath, activeStashIndex).then((detail) => {
        if (detail && detail.files.length > 0) {
          setSelectedFilePath(detail.files[0].path);
        } else {
          setSelectedFilePath(null);
        }
      });
    }
  }, [open, repoPath, activeStashIndex, loadStashDetail]);

  // Handle Escape key
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyOp) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busyOp, onClose]);

  const filteredStashes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return stashes;
    return stashes.filter(
      (s) =>
        `stash@{${s.index}}`.includes(q) ||
        (s.message && s.message.toLowerCase().includes(q)) ||
        (s.branch && s.branch.toLowerCase().includes(q)),
    );
  }, [stashes, searchQuery]);

  const selectedFileDiff = useMemo(() => {
    if (!activeStashDetail || !selectedFilePath) return null;
    return (
      activeStashDetail.files.find((f) => f.path === selectedFilePath) ?? null
    );
  }, [activeStashDetail, selectedFilePath]);

  const handleApply = async (popAfter = false) => {
    if (activeStashIndex === null || !repoPath || busyOp) return;
    const opName = popAfter ? "pop" : "apply";
    setBusyOp(opName);

    try {
      const action = popAfter
        ? popStash(repoPath, activeStashIndex, reinstateIndex)
        : applyStash(repoPath, activeStashIndex, reinstateIndex);

      await action;

      notify.success(
        popAfter
          ? t("stash.popSuccess", "Stash popped and restored")
          : t("stash.applySuccess", "Stash applied to working tree"),
      );

      onMutated?.();
      if (popAfter) {
        onClose();
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const isConflict =
        errMsg.toLowerCase().includes("conflict") ||
        errMsg.toLowerCase().includes("merge conflict");

      if (isConflict) {
        notify.warning(
          t(
            "stash.applyConflictWarning",
            "Stash was applied with conflicts. The stash has been preserved safely so you can resolve the merge conflicts.",
          ),
        );
        onMutated?.();
        onClose();
      } else {
        notify.error(`${t("stash.actionFailed", "Operation failed")}: ${errMsg}`);
      }
    } finally {
      setBusyOp(null);
    }
  };

  const handleDrop = async (index: number, msg?: string | null) => {
    if (!repoPath || busyOp) return;
    const confirmed = await confirmAction({
      title: t("stash.confirmDropTitle", "Delete Stash"),
      description: t(
        "stash.confirmDrop",
        'Are you sure you want to delete stash "{{name}}"? This action cannot be undone.',
        { name: msg || `stash@{${index}}` },
      ),
      confirmText: t("common.delete", "Delete"),
      variant: "danger",
    });

    if (!confirmed) return;

    setBusyOp("drop");
    try {
      await notify.promise(dropStash(repoPath, index), {
        loading: t("stash.dropping", "Deleting stash…"),
        success: t("stash.dropSuccess", "Stash deleted"),
        error: (err) =>
          `${t("stash.dropFailed", "Failed to delete stash")}: ${err instanceof Error ? err.message : String(err)}`,
      });
      onMutated?.();
    } catch {
      // handled
    } finally {
      setBusyOp(null);
    }
  };

  const handleClearAll = async () => {
    if (!repoPath || busyOp || stashes.length === 0) return;
    const confirmed = await confirmAction({
      title: t("stash.confirmClearTitle", "Clear All Stashes"),
      description: t(
        "stash.confirmClear",
        "Are you sure you want to delete all {{count}} stashes? All unapplied stashes will be permanently lost.",
        { count: stashes.length },
      ),
      confirmText: t("stash.clearAllButton", "Delete All"),
      variant: "danger",
    });

    if (!confirmed) return;

    setBusyOp("clear");
    try {
      await notify.promise(clearAllStashes(repoPath), {
        loading: t("stash.clearing", "Clearing stashes…"),
        success: t("stash.clearSuccess", "All stashes deleted"),
        error: (err) =>
          `${t("stash.clearFailed", "Failed to clear stashes")}: ${err instanceof Error ? err.message : String(err)}`,
      });
      onMutated?.();
      onClose();
    } catch {
      // handled
    } finally {
      setBusyOp(null);
    }
  };

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    const branchName = newBranchName.trim();
    if (!branchName || activeStashIndex === null || !repoPath || busyOp) return;

    setBusyOp("branch");
    try {
      await notify.promise(
        branchStash(repoPath, activeStashIndex, branchName),
        {
          loading: t("stash.branching", "Creating branch from stash…"),
          success: t("stash.branchSuccess", "Branch {{name}} created and checked out", {
            name: branchName,
          }),
          error: (err) =>
            `${t("stash.branchFailed", "Failed to create branch")}: ${err instanceof Error ? err.message : String(err)}`,
        },
      );
      onMutated?.();
      onClose();
    } catch {
      // handled
    } finally {
      setBusyOp(null);
    }
  };

  const handleInspectInWorkspace = () => {
    if (!activeStashDetail || !onInspectInWorkspace) return;
    onInspectInWorkspace({
      commitId: activeStashDetail.oid,
      parentId: null,
      summary: `Stash #${activeStashDetail.index}: ${activeStashDetail.message || "WIP"}`,
      files: activeStashDetail.files,
      focusFile: selectedFilePath ?? undefined,
    });
    onClose();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 md:p-6"
          onClick={() => !busyOp && onClose()}
        >
          <motion.div
            initial={{ scale: 0.97, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.97, opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="flex flex-col w-full max-w-5xl h-[85vh] max-h-[800px] rounded-xl border border-border bg-card shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex h-13 shrink-0 items-center justify-between border-b border-border/60 px-5 bg-muted/20 select-none">
              <div className="flex items-center gap-3">
                <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Archive className="size-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-foreground">
                      {t("stash.manageTitle", "Stash Manager")}
                    </h2>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                      {stashes.length}
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {t("stash.manageSubtitle", "View, apply, branch, or restore saved changes")}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSaveDialogOpen(true, false);
                  }}
                  className="flex items-center gap-1.5 rounded-md bg-primary/10 hover:bg-primary/20 text-primary px-3 py-1.5 text-xs font-medium transition-colors"
                >
                  <Plus className="size-3.5" />
                  <span>{t("stash.newStash", "New Stash")}</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={Boolean(busyOp)}
                  className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 transition-colors"
                  title={t("common.close", "Close")}
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>

            {/* Content: Left list + Right Inspector */}
            <div className="flex flex-1 min-h-0 overflow-hidden divide-x divide-border/60">
              {/* Left Pane: Stashes List */}
              <div className="w-80 md:w-96 flex flex-col shrink-0 bg-background/50">
                {/* Search & Actions Bar */}
                <div className="p-2.5 border-b border-border/60 flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t("stash.searchPlaceholder", "Search stashes…")}
                      className="w-full rounded-md border border-border/60 bg-background pl-8 pr-7 py-1 text-xs text-foreground placeholder:text-muted-foreground/60 outline-none ring-primary/40 focus:ring-1 focus:border-primary"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery("")}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Stash Items */}
                <div className="flex-1 overflow-y-auto p-2 space-y-1 scrollbar-thin">
                  {isLoading && stashes.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-48 text-muted-foreground text-xs gap-2">
                      <Loader2 className="size-4 animate-spin" />
                      <span>{t("common.loading", "Loading…")}</span>
                    </div>
                  ) : filteredStashes.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-48 text-muted-foreground text-xs px-4 text-center">
                      <Archive className="size-8 stroke-[1.2] opacity-30 mb-2" />
                      <p className="font-medium">
                        {searchQuery
                          ? t("stash.noSearchResults", "No stashes found matching query")
                          : t("stash.emptyList", "No saved stashes")}
                      </p>
                      <p className="text-[11px] text-muted-foreground/70 mt-1">
                        {t("stash.emptyListHint", "Save temporary changes anytime to switch branches cleanly.")}
                      </p>
                    </div>
                  ) : (
                    filteredStashes.map((s) => {
                      const isSelected = activeStashIndex === s.index;
                      return (
                        <div
                          key={s.index}
                          onClick={() => setActiveStashIndex(s.index)}
                          className={cn(
                            "group relative flex flex-col gap-1 rounded-lg border p-2.5 text-left transition-all cursor-pointer select-none",
                            isSelected
                              ? "bg-accent/80 border-primary/40 shadow-xs"
                              : "border-border/40 hover:bg-muted/40 hover:border-border",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="shrink-0 rounded bg-muted/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-muted-foreground">
                                #{s.index}
                              </span>
                              {s.branch && (
                                <span className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary truncate max-w-[120px]">
                                  <GitBranch className="size-2.5 shrink-0" />
                                  <span className="truncate">{s.branch}</span>
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 text-[10px] text-muted-foreground flex items-center gap-1">
                              <Clock className="size-2.5" />
                              {s.timestamp
                                ? formatRelativeTime(s.timestamp * 1000)
                                : "recently"}
                            </span>
                          </div>

                          <p className="text-xs font-medium text-foreground line-clamp-2 leading-relaxed">
                            {s.message || `stash@{${s.index}}`}
                          </p>

                          <div className="flex items-center justify-between pt-1 mt-0.5 border-t border-border/30 text-[10px] text-muted-foreground">
                            <span className="font-mono text-muted-foreground/70">
                              {s.oid.slice(0, 7)}
                            </span>
                            <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDrop(s.index, s.message);
                                }}
                                disabled={Boolean(busyOp)}
                                className="rounded p-1 hover:bg-destructive/10 hover:text-destructive text-muted-foreground transition-colors"
                                title={t("common.delete", "Delete")}
                              >
                                <Trash2 className="size-3" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Footer: Clear All */}
                {stashes.length > 0 && (
                  <div className="p-2.5 border-t border-border/60 bg-muted/10 flex items-center justify-between">
                    <span className="text-[11px] text-muted-foreground">
                      {stashes.length === 1
                        ? t("stash.singleCount", "1 stash")
                        : t("stash.multipleCount", "{{count}} stashes", {
                            count: stashes.length,
                          })}
                    </span>
                    <button
                      type="button"
                      onClick={handleClearAll}
                      disabled={Boolean(busyOp)}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-destructive hover:bg-destructive/10 transition-colors cursor-pointer"
                    >
                      <Trash2 className="size-3" />
                      <span>{t("stash.clearAll", "Clear all")}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Right Pane: Stash Detail & Files / Diff Preview */}
              <div className="flex-1 flex flex-col min-w-0 bg-background overflow-hidden">
                {activeStashIndex === null || !activeStashDetail ? (
                  <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground text-xs p-8 text-center">
                    {isLoadingDetail ? (
                      <>
                        <Loader2 className="size-6 animate-spin text-primary mb-2" />
                        <p>{t("stash.loadingDetail", "Loading stash contents…")}</p>
                      </>
                    ) : (
                      <>
                        <Layers className="size-10 stroke-[1.2] opacity-30 mb-3" />
                        <p className="font-medium text-sm text-foreground mb-1">
                          {t("stash.noSelectionTitle", "No stash selected")}
                        </p>
                        <p className="max-w-sm text-muted-foreground">
                          {t("stash.noSelectionDesc", "Select a stash on the left to inspect its modified files, restore changes, or branch.")}
                        </p>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                    {/* Detail Header & Action Bar */}
                    <div className="border-b border-border/60 p-4 bg-card/60 space-y-3 shrink-0">
                      <div className="flex items-start justify-between gap-4">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="rounded bg-primary/10 text-primary px-2 py-0.5 font-mono text-xs font-semibold">
                              stash@{`{${activeStashDetail.index}}`}
                            </span>
                            {activeStashDetail.branch && (
                              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                                <span>{t("stash.originBranch", "Branch:")}</span>
                                <span className="font-mono font-medium text-foreground">
                                  {activeStashDetail.branch}
                                </span>
                              </span>
                            )}
                            <span className="text-xs text-muted-foreground font-mono">
                              ({activeStashDetail.oid.slice(0, 8)})
                            </span>
                          </div>
                          <h3 className="text-sm font-semibold text-foreground break-words">
                            {activeStashDetail.message || `stash@{${activeStashDetail.index}}`}
                          </h3>
                        </div>

                        {/* Top Action Buttons */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          {/* Apply Button */}
                          <button
                            type="button"
                            onClick={() => handleApply(false)}
                            disabled={Boolean(busyOp)}
                            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-xs hover:bg-primary/90 disabled:opacity-50 transition-colors cursor-pointer"
                            title={t("stash.applyTooltip", "Apply changes to working tree and keep this stash")}
                          >
                            {busyOp === "apply" ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Play className="size-3.5 fill-current" />
                            )}
                            <span>{t("stash.apply", "Apply")}</span>
                          </button>

                          {/* Pop Button */}
                          <button
                            type="button"
                            onClick={() => handleApply(true)}
                            disabled={Boolean(busyOp)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50 transition-colors cursor-pointer"
                            title={t("stash.popTooltip", "Apply changes and delete this stash")}
                          >
                            {busyOp === "pop" ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <RotateCcw className="size-3.5" />
                            )}
                            <span>{t("stash.pop", "Pop")}</span>
                          </button>

                          {/* Branch Button */}
                          <button
                            type="button"
                            onClick={() => setBranchingOpen((v) => !v)}
                            disabled={Boolean(busyOp)}
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                              branchingOpen
                                ? "bg-accent text-accent-foreground border-primary/40"
                                : "bg-background text-muted-foreground hover:text-foreground hover:bg-muted",
                            )}
                            title={t("stash.branchTooltip", "Create a new branch from this stash")}
                          >
                            <GitBranch className="size-3.5" />
                            <span>{t("stash.branch", "Branch…")}</span>
                          </button>

                          {/* Drop Button */}
                          <button
                            type="button"
                            onClick={() =>
                              handleDrop(
                                activeStashDetail.index,
                                activeStashDetail.message,
                              )
                            }
                            disabled={Boolean(busyOp)}
                            className="rounded-md border border-border p-1.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                            title={t("stash.drop", "Delete stash")}
                          >
                            <Trash2 className="size-4" />
                          </button>
                        </div>
                      </div>

                      {/* Options & Branch Inline Form */}
                      <div className="flex flex-wrap items-center justify-between gap-3 text-xs pt-1">
                        <label className="flex items-center gap-2 text-muted-foreground select-none cursor-pointer">
                          <input
                            type="checkbox"
                            checked={reinstateIndex}
                            onChange={(e) => setReinstateIndex(e.target.checked)}
                            className="rounded border-border text-primary focus:ring-primary/40"
                          />
                          <span>
                            {t("stash.reinstateIndex", "Reinstate staged changes (--index)")}
                          </span>
                        </label>

                        {onInspectInWorkspace && (
                          <button
                            type="button"
                            onClick={handleInspectInWorkspace}
                            className="inline-flex items-center gap-1 text-primary hover:underline text-xs cursor-pointer font-medium"
                          >
                            <ExternalLink className="size-3" />
                            <span>{t("stash.inspectInDiffPane", "Open in main Diff Pane")}</span>
                          </button>
                        )}
                      </div>

                      {/* Branch Inline Form */}
                      <AnimatePresence>
                        {branchingOpen && (
                          <motion.form
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: "auto", opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.15 }}
                            onSubmit={handleCreateBranch}
                            className="overflow-hidden pt-2"
                          >
                            <div className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2.5">
                              <GitBranch className="size-4 text-primary shrink-0" />
                              <input
                                type="text"
                                value={newBranchName}
                                onChange={(e) => setNewBranchName(e.target.value)}
                                placeholder={t("stash.branchInputPlaceholder", "New branch name (e.g. fix/recovered-work)…")}
                                autoFocus
                                disabled={Boolean(busyOp)}
                                className="flex-1 rounded border border-border bg-background px-2.5 py-1 text-xs text-foreground outline-none ring-primary/40 focus:ring-1"
                              />
                              <button
                                type="submit"
                                disabled={!newBranchName.trim() || Boolean(busyOp)}
                                className="inline-flex items-center gap-1 rounded bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-colors"
                              >
                                {busyOp === "branch" ? (
                                  <Loader2 className="size-3 animate-spin" />
                                ) : (
                                  <Check className="size-3" />
                                )}
                                <span>{t("stash.createBranchBtn", "Create & Checkout")}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setBranchingOpen(false)}
                                className="rounded p-1 text-muted-foreground hover:text-foreground"
                              >
                                <X className="size-3.5" />
                              </button>
                            </div>
                          </motion.form>
                        )}
                      </AnimatePresence>
                    </div>

                    {/* Files List & Diff Viewer Split */}
                    <div className="flex-1 flex min-h-0 overflow-hidden divide-x divide-border/60">
                      {/* Files Changed Column */}
                      <div className="w-64 md:w-72 shrink-0 flex flex-col bg-muted/10">
                        <div className="px-3 py-2 border-b border-border/60 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider flex items-center justify-between">
                          <span>{t("stash.filesChanged", "Files Changed")}</span>
                          <span className="rounded bg-muted px-1.5 py-0.2 font-mono text-[10px]">
                            {activeStashDetail.files.length}
                          </span>
                        </div>

                        <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5 scrollbar-thin">
                          {activeStashDetail.files.map((file) => {
                            const isSelected = selectedFilePath === file.path;
                            const statusColor =
                              file.status === "added" || file.status === "untracked"
                                ? "text-emerald-500 bg-emerald-500/10"
                                : file.status === "deleted"
                                  ? "text-rose-500 bg-rose-500/10"
                                  : "text-amber-500 bg-amber-500/10";
                            const statusLetter =
                              file.status === "added" || file.status === "untracked"
                                ? "A"
                                : file.status === "deleted"
                                  ? "D"
                                  : file.status === "renamed"
                                    ? "R"
                                    : "M";

                            return (
                              <button
                                key={file.path}
                                type="button"
                                onClick={() => setSelectedFilePath(file.path)}
                                className={cn(
                                  "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer",
                                  isSelected
                                    ? "bg-primary/10 text-primary font-medium"
                                    : "text-foreground hover:bg-muted/50",
                                )}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={cn(
                                      "flex size-4 shrink-0 items-center justify-center rounded font-mono text-[9px] font-bold",
                                      statusColor,
                                    )}
                                  >
                                    {statusLetter}
                                  </span>
                                  <span className="truncate font-mono text-[11px]">
                                    {file.path}
                                  </span>
                                </div>
                                <ChevronRight className="size-3 text-muted-foreground/40 shrink-0" />
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Diff Preview Column */}
                      <div className="flex-1 flex flex-col min-w-0 bg-background overflow-hidden">
                        {selectedFileDiff ? (
                          <div className="flex-1 flex flex-col min-h-0">
                            {/* File Bar */}
                            <div className="px-4 py-2 border-b border-border/60 bg-muted/20 flex items-center justify-between text-xs">
                              <div className="flex items-center gap-2 min-w-0">
                                <FileCode className="size-3.5 text-muted-foreground shrink-0" />
                                <span className="font-mono text-xs font-semibold truncate">
                                  {selectedFileDiff.path}
                                </span>
                              </div>
                              <span className="text-[11px] text-muted-foreground capitalize">
                                {selectedFileDiff.status}
                              </span>
                            </div>

                            {/* Hunks / Diff Content */}
                            <div className="flex-1 overflow-y-auto p-4 font-mono text-xs leading-relaxed scrollbar-thin select-text bg-card/30">
                              {selectedFileDiff.hunks.length === 0 ? (
                                <div className="flex items-center justify-center h-32 text-muted-foreground text-xs">
                                  <span>{t("stash.emptyDiff", "Binary file or no text changes")}</span>
                                </div>
                              ) : (
                                selectedFileDiff.hunks.map((hunk, hIdx) => (
                                  <div
                                    key={hIdx}
                                    className="mb-4 rounded border border-border/60 overflow-hidden bg-background"
                                  >
                                    <div className="bg-muted/50 px-3 py-1 text-[11px] text-muted-foreground border-b border-border/40 select-none font-semibold">
                                      {`@@ -${hunk.old_start},${hunk.old_lines} +${hunk.new_start},${hunk.new_lines} @@`}
                                    </div>
                                    <div className="divide-y divide-border/20 text-[11px]">
                                      {hunk.lines.map((l, lIdx) => {
                                        const isAdd = l.kind === "add";
                                        const isDel = l.kind === "delete";
                                        return (
                                          <div
                                            key={lIdx}
                                            className={cn(
                                              "flex px-2 py-0.5 whitespace-pre-wrap break-all",
                                              isAdd && "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
                                              isDel && "bg-rose-500/10 text-rose-600 dark:text-rose-400",
                                              !isAdd && !isDel && "text-muted-foreground",
                                            )}
                                          >
                                            <span className="w-5 shrink-0 select-none font-bold opacity-60">
                                              {isAdd ? "+" : isDel ? "-" : " "}
                                            </span>
                                            <span className="flex-1">{l.content}</span>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                ))
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="flex-1 flex items-center justify-center text-muted-foreground text-xs">
                            <span>{t("stash.selectFilePrompt", "Select a file to view its diff")}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
