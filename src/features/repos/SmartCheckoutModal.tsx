import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Archive,
  AlertTriangle,
  X,
  Loader2,
  ChevronDown,
  ChevronRight,
  Sparkles,
  FileWarning,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { notify } from "@/lib/toast";
import * as ipc from "@/lib/ipc";
import { useStashStore } from "@/features/stash/store";

export interface SmartCheckoutModalProps {
  open: boolean;
  repoPath: string;
  targetBranch: string;
  conflictingFiles: string[];
  onClose: () => void;
  onSuccess: () => void;
  onNavigateToChanges?: () => void;
}

export function SmartCheckoutModal({
  open,
  repoPath,
  targetBranch,
  conflictingFiles,
  onClose,
  onSuccess,
  onNavigateToChanges,
}: SmartCheckoutModalProps) {
  const { t } = useTranslation();
  const [busyAction, setBusyAction] = useState<"smart" | "stash" | "force" | null>(null);
  const [showFiles, setShowFiles] = useState(true);
  const loadStashes = useStashStore((s) => s.loadStashes);

  if (!open) return null;

  const handleSmartCheckout = async () => {
    if (!repoPath || !targetBranch || busyAction) return;
    setBusyAction("smart");

    try {
      // Step 1: Save stash
      const stashMsg = `Auto-stash before checkout to ${targetBranch} (${new Date().toLocaleTimeString()})`;
      await ipc.stash.save(repoPath, {
        message: stashMsg,
        include_tracked: true,
      });

      // Step 2: Switch branch
      try {
        await ipc.branches.switch(repoPath, { target: targetBranch });
      } catch (switchErr) {
        // If switch failed even after stash, try to restore stash
        try {
          await ipc.stash.pop(repoPath, 0);
        } catch {
          // ignore
        }
        throw switchErr;
      }

      // Step 3: Unstash (Pop)
      try {
        await ipc.stash.pop(repoPath, 0);
        await loadStashes(repoPath);
        notify.success(
          t("stash.smartCheckoutSuccess", "Smart Checkout to {{branch}} completed successfully", {
            branch: targetBranch,
          }),
        );
      } catch {
        // Stash pop had conflicts or failed: Git preserves the stash!
        await loadStashes(repoPath);
        notify.warning(
          t(
            "stash.smartCheckoutConflict",
            "Switched to {{branch}}, but restoring changes had conflicts. The stash was preserved and changes marked with conflict markers.",
            { branch: targetBranch },
          ),
        );
        onNavigateToChanges?.();
      }

      onSuccess();
      onClose();
    } catch (err: unknown) {
      notify.error(
        `${t("stash.smartCheckoutFailed", "Smart Checkout failed")}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleStashAndSwitch = async () => {
    if (!repoPath || !targetBranch || busyAction) return;
    setBusyAction("stash");

    try {
      const stashMsg = `Stash before checkout to ${targetBranch}`;
      await ipc.stash.save(repoPath, {
        message: stashMsg,
        include_tracked: true,
      });

      await ipc.branches.switch(repoPath, { target: targetBranch });
      await loadStashes(repoPath);

      notify.success(
        t("stash.stashAndSwitchSuccess", "Stashed local changes and switched to {{branch}}", {
          branch: targetBranch,
        }),
      );

      onSuccess();
      onClose();
    } catch (err: unknown) {
      notify.error(
        `${t("toolbar.switchFailed", "Switch failed")}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleForceCheckout = async () => {
    if (!repoPath || !targetBranch || busyAction) return;
    setBusyAction("force");

    try {
      await ipc.branches.switch(repoPath, { target: targetBranch, force: true });
      notify.success(
        t("toolbar.switched", "Switched to {{name}}", { name: targetBranch }),
      );
      onSuccess();
      onClose();
    } catch (err: unknown) {
      notify.error(
        `${t("toolbar.switchFailed", "Switch failed")}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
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
              <div className="flex size-8 items-center justify-center rounded-lg bg-amber-500/10 text-amber-500">
                <FileWarning className="size-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                  <span>{t("stash.checkoutConflictTitle", "Checkout Conflict")}</span>
                  <span className="rounded bg-primary/10 px-1.5 py-0.2 font-mono text-[11px] text-primary">
                    {targetBranch}
                  </span>
                </h3>
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    "stash.checkoutConflictDesc",
                    "Your local uncommitted changes would be overwritten by checkout.",
                  )}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={busyAction !== null}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 transition-colors"
              title={t("common.close", "Close")}
            >
              <X className="size-4" />
            </button>
          </div>

          <div className="p-5 space-y-4">
            {/* Conflicting files list */}
            {conflictingFiles.length > 0 && (
              <div className="rounded-lg border border-border/80 bg-muted/30 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowFiles(!showFiles)}
                  className="flex w-full items-center justify-between px-3 py-2 text-left font-medium text-foreground hover:bg-muted/50 transition-colors"
                >
                  <span className="flex items-center gap-1.5">
                    {showFiles ? (
                      <ChevronDown className="size-3.5 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="size-3.5 text-muted-foreground" />
                    )}
                    <span>
                      {t("stash.conflictingFilesCount", "{{count}} conflicting file(s)", {
                        count: conflictingFiles.length,
                      })}
                    </span>
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    {showFiles ? t("common.hide", "Hide") : t("common.show", "Show")}
                  </span>
                </button>
                {showFiles && (
                  <ul className="max-h-36 overflow-y-auto border-t border-border/60 bg-background/50 px-3 py-2 space-y-1 font-mono text-[11px] text-muted-foreground">
                    {conflictingFiles.map((file) => (
                      <li key={file} className="flex items-center gap-2 truncate">
                        <span className="size-1.5 rounded-full bg-amber-500 shrink-0" />
                        <span className="truncate" title={file}>
                          {file}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Smart Resolution Options */}
            <div className="space-y-2.5">
              {/* Option 1: Smart Checkout (Primary) */}
              <button
                type="button"
                onClick={handleSmartCheckout}
                disabled={busyAction !== null}
                className="w-full flex items-start gap-3 rounded-lg border-2 border-primary/40 bg-primary/5 hover:bg-primary/10 hover:border-primary p-3 text-left transition-all group disabled:opacity-50"
              >
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-xs mt-0.5">
                  {busyAction === "smart" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="size-3.5" />
                  )}
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-foreground group-hover:text-primary transition-colors">
                      {t("stash.smartCheckoutAction", "Smart Checkout")}
                    </span>
                    <span className="rounded bg-primary/20 px-1 py-0.2 text-[9px] font-medium text-primary uppercase">
                      {t("common.recommended", "Recommended")}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-muted-foreground leading-relaxed">
                    {t(
                      "stash.smartCheckoutActionDesc",
                      "Stashes your uncommitted changes, checks out {{branch}}, and restores changes on the new branch.",
                      { branch: targetBranch },
                    )}
                  </p>
                </div>
              </button>

              {/* Option 2: Stash & Switch */}
              <button
                type="button"
                onClick={handleStashAndSwitch}
                disabled={busyAction !== null}
                className="w-full flex items-start gap-3 rounded-lg border border-border bg-card hover:bg-muted/50 p-3 text-left transition-all group disabled:opacity-50"
              >
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-secondary text-secondary-foreground shadow-xs mt-0.5">
                  {busyAction === "stash" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Archive className="size-3.5 text-sky-400" />
                  )}
                </div>
                <div className="flex-1">
                  <span className="font-semibold text-foreground group-hover:text-foreground/90 transition-colors">
                    {t("stash.stashAndSwitchAction", "Stash & Checkout")}
                  </span>
                  <p className="mt-0.5 text-[11px] text-muted-foreground leading-relaxed">
                    {t(
                      "stash.stashAndSwitchActionDesc",
                      "Stashes your changes and checks out {{branch}}. Your stash is saved safely for later.",
                      { branch: targetBranch },
                    )}
                  </p>
                </div>
              </button>

              {/* Option 3: Force Checkout */}
              <button
                type="button"
                onClick={handleForceCheckout}
                disabled={busyAction !== null}
                className="w-full flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 hover:bg-destructive/10 p-3 text-left transition-all group disabled:opacity-50"
              >
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-destructive/10 text-destructive shadow-xs mt-0.5">
                  {busyAction === "force" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <AlertTriangle className="size-3.5" />
                  )}
                </div>
                <div className="flex-1">
                  <span className="font-semibold text-destructive">
                    {t("stash.forceCheckoutAction", "Force Checkout (Discard Changes)")}
                  </span>
                  <p className="mt-0.5 text-[11px] text-muted-foreground leading-relaxed">
                    {t(
                      "stash.forceCheckoutActionDesc",
                      "Discards all local uncommitted changes that conflict and forcefully checks out {{branch}}.",
                      { branch: targetBranch },
                    )}
                  </p>
                </div>
              </button>
            </div>
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end border-t border-border/60 px-5 py-3 bg-muted/10">
            <button
              type="button"
              onClick={onClose}
              disabled={busyAction !== null}
              className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 transition-colors"
            >
              {t("common.cancel", "Cancel")}
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
