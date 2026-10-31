import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Archive, X, Loader2, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { notify } from "@/lib/toast";
import { useStashStore } from "./store";

interface Props {
  open: boolean;
  onClose: () => void;
  repoPath: string;
  currentBranch?: string | null;
  stagedOnly?: boolean;
  paths?: string[] | null;
  onSaved?: () => void;
}

export function SaveStashDialog({
  open,
  onClose,
  repoPath,
  currentBranch,
  stagedOnly = false,
  paths: propPaths,
  onSaved,
}: Props) {
  const { t } = useTranslation();
  const [message, setMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const [keepIndex, setKeepIndex] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showFileList, setShowFileList] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const saveStash = useStashStore((s) => s.saveStash);
  const storePaths = useStashStore((s) => s.selectedPathsForSave);

  const selectedPaths = propPaths !== undefined ? propPaths : storePaths;

  useEffect(() => {
    if (open) {
      setMessage("");
      setIncludeUntracked(true);
      setKeepIndex(false);
      setBusy(false);
      const timer = window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onClose]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!repoPath || busy) return;

    setBusy(true);
    try {
      const defaultMsg = selectedPaths && selectedPaths.length > 0
        ? `WIP on ${currentBranch || "HEAD"}: ${selectedPaths.length} selected files`
        : currentBranch
        ? `WIP on ${currentBranch}`
        : "WIP on HEAD";
      const finalMsg = message.trim() || defaultMsg;

      await notify.promise(
        saveStash(repoPath, {
          message: finalMsg,
          include_tracked: includeUntracked,
          keep_index: keepIndex,
          staged_only: stagedOnly,
          paths: selectedPaths && selectedPaths.length > 0 ? selectedPaths : undefined,
        }),
        {
          loading: t("stash.saving", "Saving stash…"),
          success: t("stash.savedSuccess", "Stash saved successfully"),
          error: (err) => `${t("stash.saveFailed", "Failed to save stash")}: ${err instanceof Error ? err.message : String(err)}`,
        },
      );

      onSaved?.();
      onClose();
    } catch {
      // error handled by notify.promise
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => !busy && onClose()}
        >
          <motion.div
            initial={{ scale: 0.96, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.96, opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="w-full max-w-md rounded-xl border border-border bg-card shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-border/60 px-5 py-3.5 bg-muted/20">
              <div className="flex items-center gap-2.5">
                <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Archive className="size-4" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    {selectedPaths && selectedPaths.length > 0
                      ? t("stash.stashSelectedTitle", "Stash Selected Files")
                      : stagedOnly
                      ? t("stash.stashStagedTitle", "Stash staged changes")
                      : t("stash.saveTitle", "Save to Stash")}
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    {currentBranch
                      ? t("stash.branchContext", "On branch {{branch}}", { branch: currentBranch })
                      : t("stash.branchContextHead", "On current HEAD")}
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

            {/* Form */}
            <form onSubmit={handleSubmit} className="p-5 space-y-4">
              {/* Selected files indicator */}
              {selectedPaths && selectedPaths.length > 0 && (
                <div className="rounded-lg border border-sky-500/20 bg-sky-500/10 p-2.5 text-xs text-sky-400">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">
                      {t("stash.stashingSelectedCount", "Stashing {{count}} selected file(s)", {
                        count: selectedPaths.length,
                      })}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowFileList((v) => !v)}
                      className="text-[11px] underline hover:text-sky-300"
                    >
                      {showFileList ? t("common.hide", "Hide") : t("common.view", "View")}
                    </button>
                  </div>
                  {showFileList && (
                    <ul className="mt-2 max-h-28 overflow-y-auto space-y-1 font-mono text-[11px] text-muted-foreground border-t border-sky-500/20 pt-1.5">
                      {selectedPaths.map((p) => (
                        <li key={p} className="truncate" title={p}>
                          • {p}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">
                  {t("stash.messageLabel", "Stash message (optional)")}
                </label>
                <input
                  ref={inputRef}
                  type="text"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder={
                    selectedPaths && selectedPaths.length > 0
                      ? `WIP on ${currentBranch || "HEAD"}: ${selectedPaths.length} selected files`
                      : currentBranch
                      ? `WIP on ${currentBranch}…`
                      : "WIP on HEAD…"
                  }
                  disabled={busy}
                  className="w-full rounded-md border border-border bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 outline-none ring-primary/40 focus:border-primary focus:ring-2 transition-all"
                />
              </div>

              {/* Options */}
              <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3">
                {!stagedOnly ? (
                  <>
                    <label className="flex items-center gap-2.5 text-xs text-foreground select-none cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeUntracked}
                        onChange={(e) => setIncludeUntracked(e.target.checked)}
                        disabled={busy}
                        className="rounded border-border text-primary focus:ring-primary/40"
                      />
                      <span>{t("stash.includeUntracked", "Include untracked files (-u)")}</span>
                    </label>
                    <label className="flex items-center gap-2.5 text-xs text-foreground select-none cursor-pointer">
                      <input
                        type="checkbox"
                        checked={keepIndex}
                        onChange={(e) => setKeepIndex(e.target.checked)}
                        disabled={busy}
                        className="rounded border-border text-primary focus:ring-primary/40"
                      />
                      <span>{t("stash.keepIndex", "Keep staged changes in index (--keep-index)")}</span>
                    </label>
                  </>
                ) : (
                  <p className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                    <Sparkles className="size-3 text-primary shrink-0" />
                    <span>
                      {t("stash.stagedOnlyNotice", "Only staged files will be stashed. Unstaged changes will remain in your working tree.")}
                    </span>
                  </p>
                )}
              </div>

              {/* Actions */}
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/50">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={busy}
                  className="rounded-md border border-border px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 transition-colors"
                >
                  {t("common.cancel", "Cancel")}
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground shadow-xs hover:bg-primary/90 disabled:opacity-50 transition-colors"
                >
                  {busy ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" />
                      <span>{t("stash.saving", "Saving…")}</span>
                    </>
                  ) : (
                    <>
                      <Archive className="size-3.5" />
                      <span>{t("stash.saveButton", "Stash Changes")}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
