import { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  GitBranch,
  Globe,
  X,
  Plus,
  Loader2,
  AlertCircle,
  Check,
  Sparkles,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  onClose: () => void;
  repoPath: string;
  currentBranch: string | null;
  initialStartPoint?: string;
  branches: ipc.BranchSummary[];
  onCreated?: (branchName: string) => void;
}

const INVALID_BRANCH_PATTERN = /[~^:?*[\]\\]|(\.\.)|(\/\/)|(@\{)/;

export function CreateBranchDialog({
  open,
  onClose,
  repoPath,
  currentBranch,
  initialStartPoint,
  branches,
  onCreated,
}: Props) {
  const { t } = useTranslation();
  const [rawName, setRawName] = useState("");
  const [startPoint, setStartPoint] = useState<string>("");
  const [checkoutAfterCreate, setCheckoutAfterCreate] = useState(true);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setRawName("");
      setStartPoint(initialStartPoint ?? currentBranch ?? "");
      setCheckoutAfterCreate(true);
      setBusy(false);
      const timer = window.setTimeout(() => {
        inputRef.current?.focus({ preventScroll: true });
      }, 150);
      return () => window.clearTimeout(timer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Close on Escape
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

  // Automatically normalize spaces to hyphens for preview/creation
  const normalizedName = useMemo(() => {
    return rawName
      .trim()
      .replace(/\s+/g, "-")
      .replace(/^\/+|\/+$/g, "");
  }, [rawName]);

  const validationError = useMemo(() => {
    if (!rawName.trim()) return null;
    if (!normalizedName) {
      return t("branch.invalidEmpty", "Branch name cannot be empty.");
    }
    if (
      INVALID_BRANCH_PATTERN.test(normalizedName) ||
      normalizedName.endsWith(".lock") ||
      normalizedName.endsWith(".")
    ) {
      return t(
        "branch.invalidChars",
        "Branch name contains invalid characters (~, ^, :, ?, *, .., etc.).",
      );
    }
    const existsLocal = branches.some(
      (b) => b.is_local && b.name.toLowerCase() === normalizedName.toLowerCase(),
    );
    if (existsLocal) {
      return t(
        "branch.alreadyExists",
        "Branch '{{name}}' already exists locally.",
        { name: normalizedName },
      );
    }
    return null;
  }, [rawName, normalizedName, branches, t]);

  const canSubmit = Boolean(normalizedName) && !validationError && !busy;

  const localBranches = useMemo(
    () => branches.filter((b) => b.is_local),
    [branches],
  );
  const remoteBranches = useMemo(
    () => branches.filter((b) => !b.is_local),
    [branches],
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;

    setBusy(true);
    try {
      const selectedRemote = remoteBranches.find((b) => b.name === startPoint);
      await ipc.branches.create(repoPath, {
        name: normalizedName,
        start_point: startPoint || undefined,
        set_upstream: selectedRemote ? selectedRemote.name : undefined,
      });

      if (checkoutAfterCreate) {
        await ipc.branches.switch(repoPath, { target: normalizedName });
        notify.success(
          t(
            "toolbar.createdAndSwitched",
            "Created and switched to branch {{name}}",
            { name: normalizedName },
          ),
        );
      } else {
        notify.success(
          t("toolbar.created", "Created branch {{name}}", {
            name: normalizedName,
          }),
        );
      }

      onCreated?.(normalizedName);
      onClose();
    } catch (err) {
      notify.error(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="create-branch-backdrop"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={() => !busy && onClose()}
        >
          <motion.div
            key="create-branch-panel"
            className="relative w-full max-w-md rounded-xl border border-border bg-card shadow-2xl overflow-hidden"
            initial={{ scale: 0.97, opacity: 0, y: 6 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.97, opacity: 0, y: 6 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <header className="flex items-center justify-between border-b border-border/60 bg-muted/20 px-4 py-3">
              <div className="flex items-center gap-2.5">
                <div className="flex size-7 items-center justify-center rounded-lg bg-primary/15 text-primary">
                  <GitBranch className="size-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-foreground leading-tight">
                    {t("branch.createTitle", "Create Branch")}
                  </h2>
                  <p className="text-[11px] text-muted-foreground">
                    {t(
                      "branch.createSubtitle",
                      "Create a new branch from current HEAD or any existing branch",
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer disabled:opacity-50"
                aria-label={t("actions.close", "Close")}
              >
                <X className="size-4" />
              </button>
            </header>

            {/* Form */}
            <form onSubmit={handleSubmit} className="p-4 space-y-4 text-xs">
              {/* Branch Name Input */}
              <div className="space-y-1.5">
                <label className="block font-medium text-foreground">
                  {t("branch.nameLabel", "Branch name")}
                </label>
                <div className="relative">
                  <GitBranch className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                  <input
                    ref={inputRef}
                    type="text"
                    value={rawName}
                    onChange={(e) => setRawName(e.target.value)}
                    disabled={busy}
                    placeholder={t(
                      "branch.namePlaceholder",
                      "e.g. feat/login-oauth, fix/header-bug…",
                    )}
                    className={cn(
                      "w-full rounded-md border bg-background pl-8 pr-3 py-2 font-mono text-xs outline-none transition-all",
                      validationError
                        ? "border-red-500/70 focus:ring-2 focus:ring-red-500/25"
                        : "border-border focus:border-primary focus:ring-2 focus:ring-primary/20",
                    )}
                  />
                </div>

                {/* Quick prefix chips */}
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  <span className="text-[10px] text-muted-foreground mr-1">
                    {t("branch.quickPrefix", "Prefixes:")}
                  </span>
                  {["feat/", "fix/", "chore/", "refactor/", "hotfix/"].map(
                    (prefix) => (
                      <button
                        key={prefix}
                        type="button"
                        onClick={() => {
                          const stripped = rawName.replace(
                            /^(feat|fix|chore|refactor|hotfix)\//,
                            "",
                          );
                          setRawName(`${prefix}${stripped}`);
                          inputRef.current?.focus({ preventScroll: true });
                        }}
                        className="rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                      >
                        {prefix}
                      </button>
                    ),
                  )}
                </div>

                {/* Live normalized preview when spaces are converted */}
                {rawName.trim() !== normalizedName && normalizedName && !validationError && (
                  <div className="flex items-center gap-1.5 text-[11px] text-sky-600 dark:text-sky-400">
                    <Sparkles className="size-3 shrink-0" />
                    <span>
                      {t("branch.willBeCreatedAs", "Will be created as:")}{" "}
                      <code className="rounded bg-sky-500/10 px-1 py-0.5 font-mono font-semibold">
                        {normalizedName}
                      </code>
                    </span>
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

              {/* Base Branch / Start Point Selector */}
              <div className="space-y-1.5">
                <label className="block font-medium text-foreground">
                  {t("branch.baseBranchLabel", "Base branch (Start point)")}
                </label>
                <div className="relative">
                  {startPoint.startsWith("origin/") || (startPoint.includes("/") && !localBranches.some((b) => b.name === startPoint)) ? (
                    <Globe className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-purple-500 pointer-events-none" />
                  ) : (
                    <GitBranch className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-sky-500 pointer-events-none" />
                  )}
                  <select
                    value={startPoint}
                    onChange={(e) => setStartPoint(e.target.value)}
                    disabled={busy}
                    className="w-full rounded-md border border-border bg-background pl-8 pr-3 py-2 font-mono text-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 cursor-pointer"
                  >
                    {initialStartPoint && !branches.some((branch) => branch.name === initialStartPoint) && (
                      <option value={initialStartPoint}>{initialStartPoint.slice(0, 12)} (commit)</option>
                    )}
                    {localBranches.length > 0 && (
                      <optgroup label={t("branch.localBranches", "Local branches")}>
                        {localBranches.map((b) => (
                          <option key={`local-${b.name}`} value={b.name}>
                            {b.name}
                            {b.is_current ? t("branch.currentHead", " (current HEAD)") : ""}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {remoteBranches.length > 0 && (
                      <optgroup label={t("branch.remoteBranches", "Remote branches")}>
                        {remoteBranches.map((b) => (
                          <option key={`remote-${b.name}`} value={b.name}>
                            {b.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
              </div>

              {/* Checkout after creation toggle */}
              <label className="flex items-center gap-2.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 cursor-pointer hover:bg-muted/40 transition-colors select-none">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={checkoutAfterCreate}
                  onClick={() => setCheckoutAfterCreate((v) => !v)}
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded border transition-colors cursor-pointer",
                    checkoutAfterCreate
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-muted-foreground/40 bg-background",
                  )}
                >
                  {checkoutAfterCreate && <Check className="size-3 stroke-[3]" />}
                </button>
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-foreground">
                    {t(
                      "branch.checkoutAfterCreate",
                      "Switch to branch after creating",
                    )}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {t(
                      "branch.checkoutAfterCreateHint",
                      "Automatically check out the newly created branch",
                    )}
                  </div>
                </div>
              </label>

              {/* Footer Actions */}
              <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={busy}
                  className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer disabled:opacity-50"
                >
                  {t("actions.cancel", "Cancel")}
                </button>
                <button
                  type="submit"
                  disabled={!canSubmit}
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground shadow-xs hover:bg-primary/90 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {busy ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Plus className="size-3.5" />
                  )}
                  <span>
                    {checkoutAfterCreate
                      ? t("branch.createAndSwitchBtn", "Create & Switch")
                      : t("branch.createBtn", "Create Branch")}
                  </span>
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
