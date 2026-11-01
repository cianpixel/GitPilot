import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Trash2, AlertTriangle, Loader2, X, Globe, GitBranch } from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";

interface Props {
  open: boolean;
  onClose: () => void;
  repoPath: string;
  branch: { name: string; is_local: boolean } | null;
  onDeleted?: () => void;
}

export function DeleteBranchDialog({
  open,
  onClose,
  repoPath,
  branch,
  onDeleted,
}: Props) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !busy) {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, busy, onClose]);

  if (!branch) return null;

  async function handleDelete() {
    if (!branch || !repoPath || busy) return;

    setBusy(true);
    try {
      await ipc.branches.delete(repoPath, branch.name, !branch.is_local);
      notify.success(
        t("branch.deleted", "Deleted branch '{{name}}'", {
          name: branch.name,
        }),
      );
      onDeleted?.();
      onClose();
    } catch (err: unknown) {
      notify.error(
        `${t("branch.deleteFailed", "Delete branch failed")}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="delete-branch-backdrop"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={() => !busy && onClose()}
        >
          <motion.div
            key="delete-branch-panel"
            initial={{ scale: 0.96, opacity: 0, y: 8 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.96, opacity: 0, y: 8 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            className="w-full max-w-md rounded-xl border border-border bg-card shadow-2xl p-5 text-xs space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
                <Trash2 className="size-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="text-sm font-semibold text-foreground">
                  {branch.is_local
                    ? t("branch.deleteLocalTitle", "Delete Local Branch")
                    : t("branch.deleteRemoteTitle", "Delete Remote Branch")}
                </h4>
                <div className="flex items-center gap-1.5 mt-0.5 font-mono text-[11px] text-muted-foreground truncate">
                  {branch.is_local ? (
                    <GitBranch className="size-3 shrink-0 text-sky-500" />
                  ) : (
                    <Globe className="size-3 shrink-0 text-purple-500" />
                  )}
                  <span className="font-semibold text-foreground truncate">
                    {branch.name}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Warning description */}
            <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-destructive/90 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="size-3.5 shrink-0" />
                <span>
                  {branch.is_local
                    ? t("branch.deleteWarningTitle", "Safety Warning")
                    : t("branch.deleteRemoteWarningTitle", "Remote Deletion Warning")}
                </span>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {branch.is_local
                  ? t(
                      "branch.deleteLocalDesc",
                      "This will delete branch '{{name}}' from your local machine (using git branch -D). Any unmerged commits will be permanently lost.",
                      { name: branch.name },
                    )
                  : t(
                      "branch.deleteRemoteDesc",
                      "This will delete branch '{{name}}' on the remote server (git push <remote> --delete). Other team members will no longer be able to access it.",
                      { name: branch.name },
                    )}
              </p>
            </div>

            {/* Actions */}
            <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer disabled:opacity-50"
              >
                {t("common.cancel", "Cancel")}
              </button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-destructive px-3.5 py-1.5 text-xs font-semibold text-destructive-foreground shadow-xs hover:bg-destructive/90 transition-colors cursor-pointer disabled:opacity-50"
              >
                {busy ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Trash2 className="size-3.5" />
                )}
                <span>
                  {branch.is_local
                    ? t("branch.confirmDeleteLocalBtn", "Delete Local Branch")
                    : t("branch.confirmDeleteRemoteBtn", "Delete Remote Branch")}
                </span>
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
