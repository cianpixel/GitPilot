import { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { GitBranch, X, Loader2, AlertCircle, Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";

interface Props {
  open: boolean;
  onClose: () => void;
  repoPath: string;
  branchName: string;
  branches: ipc.BranchSummary[];
  onRenamed?: (newName: string) => void;
}

const INVALID_BRANCH_PATTERN = /[~^:?*[\]\\]|(\.\.)|(\/\/)|(@\{)/;

export function RenameBranchDialog({
  open,
  onClose,
  repoPath,
  branchName,
  branches,
  onRenamed,
}: Props) {
  const { t } = useTranslation();
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setNewName(branchName);
      setBusy(false);
      const timer = window.setTimeout(() => {
        inputRef.current?.focus({ preventScroll: true });
        inputRef.current?.select();
      }, 120);
      return () => window.clearTimeout(timer);
    }
  }, [open, branchName]);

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

  const normalizedName = useMemo(() => {
    return newName.trim().replace(/\s+/g, "-");
  }, [newName]);

  const validationError = useMemo(() => {
    if (!normalizedName) {
      return t("branch.invalidEmpty", "Tên branch không được để trống.");
    }
    if (INVALID_BRANCH_PATTERN.test(normalizedName)) {
      return t(
        "branch.invalidChars",
        "Tên branch chứa ký tự không hợp lệ (~, ^, :, ?, *, .., v.v.).",
      );
    }
    if (normalizedName === branchName) {
      return t("branch.renameSameName", "Tên mới trùng với tên hiện tại.");
    }
    const exists = branches.some(
      (b) => b.is_local && b.name.toLowerCase() === normalizedName.toLowerCase(),
    );
    if (exists) {
      return t(
        "branch.alreadyExists",
        "Nhánh '{{name}}' đã tồn tại trên máy cục bộ.",
        { name: normalizedName },
      );
    }
    return null;
  }, [normalizedName, branchName, branches, t]);

  const canSubmit = Boolean(normalizedName) && !validationError && !busy;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;

    setBusy(true);
    try {
      await ipc.branches.rename(repoPath, branchName, normalizedName);
      notify.success(
        t("branch.renamed", "Đã đổi tên branch '{{from}}' thành '{{to}}'", {
          from: branchName,
          to: normalizedName,
        }),
      );
      onRenamed?.(normalizedName);
      onClose();
    } catch (err: unknown) {
      notify.error(
        `${t("branch.renameFailed", "Đổi tên branch thất bại")}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="rename-branch-backdrop"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={() => !busy && onClose()}
        >
          <motion.div
            key="rename-branch-panel"
            className="relative w-full max-w-md rounded-xl border border-border bg-card shadow-2xl overflow-hidden"
            initial={{ scale: 0.97, opacity: 0, y: 6 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.97, opacity: 0, y: 6 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <header className="flex items-center justify-between border-b border-border/60 bg-muted/20 px-4 py-3">
              <div className="flex items-center gap-2">
                <div className="flex size-7 items-center justify-center rounded-lg bg-primary/15 text-primary">
                  <GitBranch className="size-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-foreground leading-tight">
                    {t("branch.renameTitle", "Đổi tên branch (Rename Branch)")}
                  </h2>
                  <p className="text-[11px] text-muted-foreground font-mono">
                    {branchName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                aria-label={t("common.close", "Đóng")}
              >
                <X className="size-4" />
              </button>
            </header>

            {/* Form */}
            <form onSubmit={handleSubmit} className="p-4 space-y-4 text-xs">
              <div className="space-y-1.5">
                <label className="block font-medium text-foreground">
                  {t("branch.newNameLabel", "Tên branch mới")}
                </label>
                <div className="relative">
                  <input
                    ref={inputRef}
                    type="text"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    disabled={busy}
                    placeholder="feature/new-name"
                    className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all placeholder:text-muted-foreground/60"
                  />
                </div>

                {/* Real-time normalized preview */}
                {normalizedName && normalizedName !== newName && (
                  <div className="text-[11px] text-muted-foreground">
                    {t("branch.willBeCreatedAs", "Sẽ đổi thành:")}{" "}
                    <code className="rounded bg-muted px-1 py-0.5 font-mono text-primary font-semibold">
                      {normalizedName}
                    </code>
                  </div>
                )}

                {/* Validation Error */}
                {validationError && (
                  <div className="flex items-center gap-1.5 text-[11px] text-red-500">
                    <AlertCircle className="size-3.5 shrink-0" />
                    <span>{validationError}</span>
                  </div>
                )}
              </div>

              {/* Footer Actions */}
              <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={busy}
                  className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer disabled:opacity-50"
                >
                  {t("common.cancel", "Hủy")}
                </button>
                <button
                  type="submit"
                  disabled={!canSubmit}
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground shadow-xs hover:bg-primary/90 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {busy ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Check className="size-3.5" />
                  )}
                  <span>{t("branch.renameBtn", "Đổi tên")}</span>
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
