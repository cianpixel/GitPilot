import { useEffect, useMemo, useRef, useState } from "react";
import {
  Copy,
  RefreshCw,
  GitCommit,
  GitBranch,
  Tag,
  Undo2,
  CherryIcon,
  History as HistoryIcon,
  RotateCcw,
  ExternalLink,
  ChevronRight,
} from "lucide-react";
import { confirmAction } from "@/lib/confirm";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";
import { formatRelativeTime, cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { notify } from "@/lib/toast";
import { motion, AnimatePresence } from "framer-motion";

interface Props {
  activeRepoId: string | null;
  refreshKey?: number;
  /**
   * SHA of the most recently created commit. The HistoryPane will
   * briefly highlight the matching row (if present) so the user can
   * locate it after a commit. Auto-fades after a few seconds.
   */
  highlightSha?: string | null;
  /**
   * Bumped by the parent (refreshKey++) after history-mutating actions
   * so the commit list re-fetches.
   */
  onMutated?: () => void;
  isRepoReady?: boolean;
}

export function HistoryPane({
  activeRepoId,
  refreshKey = 0,
  highlightSha = null,
  onMutated,
  isRepoReady = false,
}: Props) {
  const { t } = useTranslation();
  const repo = useRepoStore((s) => s.repos.find((r) => r.id === activeRepoId));
  const [log, setLog] = useState<ipc.CommitInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [allRefs, setAllRefs] = useState(false);
  const [selectedOid, setSelectedOid] = useState<string | null>(null);
  const [detail, setDetail] = useState<ipc.CommitDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [hashed, setHashed] = useState(false);
  const fadeTimerRef = useRef<number | null>(null);

  async function refresh() {
    if (!repo) return;
    setLoading(true);
    // const minDelay = new Promise((resolve) => setTimeout(resolve, 400));
    try {
      const [l] = await Promise.all([
        ipc.repos.commitLog(repo.path, 200, null, allRefs),
        // minDelay,
      ]);
      setLog(l.commits);
      notify.success(t("toast.refreshed", "Refreshed"));
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!repo || !isRepoReady) {
      setLoading(false);
      setLog([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    ipc.repos
      .commitLog(repo.path, 200, null, allRefs)
      .then((l) => !cancelled && setLog(l.commits))
      .catch((e) => !cancelled && notify.error(notify.humanize(notify.fromError(e))))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [repo, refreshKey, allRefs, isRepoReady]);

  // When the active repo changes, clear the selected commit so the detail
  // panel disappears and no stale IPC call fires against the new repo with
  // an OID that belongs to the previous repo.
  useEffect(() => {
    setSelectedOid(null);
  }, [repo]);

  // Briefly highlight the row matching the new commit SHA so the user
  // can spot it after commit. Auto-clears after a few seconds.
  useEffect(() => {
    if (!highlightSha) return;
    setHashed(true);
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current);
    }
    fadeTimerRef.current = window.setTimeout(() => {
      setHashed(false);
    }, 2500);
    return () => {
      if (fadeTimerRef.current !== null) {
        window.clearTimeout(fadeTimerRef.current);
        fadeTimerRef.current = null;
      }
    };
  }, [highlightSha]);

  // Auto-select the freshly committed commit so the user lands on its
  // detail panel right after a commit.
  useEffect(() => {
    if (highlightSha) {
      const match = log.find((c) => c.id.startsWith(highlightSha.slice(0, 7)));
      if (match) setSelectedOid(match.id);
    }
  }, [highlightSha, log]);

  // Load detail when a commit is selected.
  useEffect(() => {
    if (!repo || !selectedOid) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    ipc.history
      .show(repo.path, selectedOid)
      .then((d) => !cancelled && setDetail(d))
      .catch((e) => !cancelled && notify.error(notify.humanize(notify.fromError(e))))
      .finally(() => !cancelled && setDetailLoading(false));
    return () => {
      cancelled = true;
    };
  }, [repo, selectedOid, refreshKey]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return log;
    return log.filter(
      (c) =>
        c.summary.toLowerCase().includes(q) ||
        c.author_name.toLowerCase().includes(q) ||
        c.short_id.toLowerCase().includes(q) ||
        c.refs.some((r) => r.toLowerCase().includes(q)),
    );
  }, [log, filter]);

  function copySha(sha: string) {
    navigator.clipboard
      .writeText(sha)
      .then(() => notify.success(`Copied ${sha.slice(0, 7)}`))
      .catch(() => notify.error("Copy failed"));
  }

  if (!repo) return null;

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <header className="flex items-center justify-between border-b px-4 py-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <span>{t("nav.history")}</span>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setAllRefs((v) => !v)}
            className={cn(
              "rounded px-1.5 py-0.5 text-[10px] uppercase tracking-wide transition-colors",
              allRefs
                ? "bg-primary/10 text-primary"
                : "text-muted-foreground hover:bg-accent",
            )}
            title={
              allRefs
                ? t("history.showAllBranches", "All branches")
                : t("history.currentBranchOnly", "Current branch")
            }
          >
            <GitBranch className="mr-1 inline-block size-3" />
            {allRefs ? "all" : "head"}
          </button>
          <button
            onClick={refresh}
            disabled={loading}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            aria-label="Refresh history"
            title="Refresh"
          >
            <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </header>

      <div className="border-b px-4 py-2">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t("history.searchPlaceholder", "Search history…")}
          className="w-full rounded-md border bg-background px-2 py-1 text-xs outline-none ring-ring focus:ring-2"
        />
      </div>

      {/* Detail view (when a commit is selected) */}
      <AnimatePresence initial={false}>
        {selectedOid && (
          <CommitDetailPanel
            key="detail"
            detail={detail}
            loading={detailLoading}
            repoPath={repo.path}
            shortId={(detail?.short_id ?? selectedOid).slice(0, 7)}
            refreshKey={refreshKey}
            onClose={() => {
              setSelectedOid(null);
              setDetail(null);
            }}
            onMutated={() => {
              onMutated?.();
              // Reload the detail for the same commit so ref labels
              // (e.g. HEAD moving after reset) refresh.
              if (selectedOid) {
                ipc.history
                  .show(repo.path, selectedOid)
                  .then(setDetail)
                  .catch(() => { });
              }
            }}
          />
        )}
      </AnimatePresence>

      <ul className="flex-1 overflow-y-auto scrollbar-thin">
        {filtered.length === 0 ? (
          <li className="flex flex-col items-center gap-2 px-4 py-8 text-center text-sm text-muted-foreground">
            <GitCommit className="size-6 opacity-50" />
            {loading ? t("common.loading", "Loading…") : t("history.empty", "No commits yet")}
          </li>
        ) : (
          filtered.map((c) => (
            <li
              key={c.id}
              onClick={() => setSelectedOid(c.id)}
              className={cn(
                "group cursor-pointer border-b px-4 py-3 transition-colors hover:bg-accent",
                selectedOid === c.id && "bg-accent",
                hashed &&
                highlightSha &&
                c.id.startsWith(highlightSha.slice(0, 7)) &&
                "bg-emerald-500/10 ring-1 ring-inset ring-emerald-500/30",
              )}
            >
              <div className="flex items-baseline gap-2">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    copySha(c.id);
                  }}
                  className="inline-flex items-center gap-1 rounded font-mono text-xs text-muted-foreground transition-colors hover:text-foreground"
                  title="Copy SHA"
                >
                  {c.short_id}
                  <Copy className="size-2.5 opacity-0 transition-opacity group-hover:opacity-100" />
                </button>
                <span className="flex-1 truncate text-sm">{c.summary}</span>
                <time className="shrink-0 text-xs text-muted-foreground">
                  {formatRelativeTime(c.timestamp * 1000)}
                </time>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span>{c.author_name}</span>
                {c.refs.length > 0 && (
                  <span className="flex flex-wrap items-center gap-1">
                    {c.refs.slice(0, 3).map((r) => (
                      <RefBadge key={r} name={r} />
                    ))}
                    {c.refs.length > 3 && (
                      <span className="text-[10px] opacity-70">
                        +{c.refs.length - 3}
                      </span>
                    )}
                  </span>
                )}
                {c.body && (
                  <span className="truncate">· {c.body.split("\n")[0]}</span>
                )}
              </div>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

function RefBadge({ name }: { name: string }) {
  // Heuristic: refs containing "/" are branches (e.g. "main",
  // "origin/main", "feature/x"), everything else is a tag.
  const Icon = name.includes("/") ? GitBranch : Tag;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded px-1 font-mono text-[10px]",
        name.includes("/")
          ? "bg-sky-500/10 text-sky-700 dark:text-sky-300"
          : "bg-amber-500/10 text-amber-700 dark:text-amber-300",
      )}
      title={name}
    >
      <Icon className="size-2.5" />
      {name}
    </span>
  );
}

// ----- Detail panel -----

interface DetailProps {
  detail: ipc.CommitDetail | null;
  loading: boolean;
  repoPath: string;
  shortId: string;
  refreshKey?: number;
  onClose: () => void;
  onMutated: () => void;
}

function CommitDetailPanel({
  detail,
  loading,
  repoPath,
  shortId,
  refreshKey = 0,
  onClose,
  onMutated,
}: DetailProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<string | null>(null);

  // Re-fetch detail when refreshKey changes (e.g. after push) to update refs
  const [localDetail, setLocalDetail] = useState(detail);
  useEffect(() => {
    setLocalDetail(detail);
  }, [detail]);

  useEffect(() => {
    if (!detail || refreshKey === 0) return;
    setBusy("refresh");
    ipc.history
      .show(repoPath, detail.id)
      .then((d) => {
        setLocalDetail(d);
      })
      .catch(() => { })
      .finally(() => setBusy(null));
  }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  async function confirmDialog(
    message: string,
    variant: "default" | "warning" | "danger" = "warning",
  ): Promise<boolean> {
    return confirmAction({
      description: message,
      variant,
    });
  }

  async function resetTo(kind: "soft" | "mixed" | "hard") {
    if (!detail) return;
    const msgKey =
      kind === "hard"
        ? "history.detail.confirm.resetHard"
        : kind === "mixed"
          ? "history.detail.confirm.resetMixed"
          : "history.detail.confirm.resetSoft";
    const defaultMsg =
      kind === "hard"
        ? "⚠️ WARNING: Hard reset will DISCARD ALL uncommitted changes and move HEAD to this commit. This cannot be undone. Continue?"
        : kind === "mixed"
          ? "Mixed reset will move HEAD to this commit and leave changes unstaged. Continue?"
          : "Soft reset will move HEAD to this commit and keep changes staged. Continue?";

    const variant = kind === "hard" ? "danger" : "warning";
    const confirmed = await confirmDialog(t(msgKey, defaultMsg), variant);
    if (!confirmed) {
      return;
    }
    setBusy(`reset-${kind}`);
    try {
      await ipc.history.resetTo(repoPath, detail.id, kind);
      notify.success(
        t("history.detail.success.reset", "Reset to {{short}}", { short: shortId }),
      );
      onMutated();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(null);
    }
  }

  async function cherryPick() {
    if (!detail) return;
    const confirmed = await confirmDialog(
      t(
        "history.detail.confirm.cherryPick",
        "Cherry-pick this commit onto HEAD?",
      ),
    );
    if (!confirmed) {
      return;
    }
    setBusy("cherry-pick");
    try {
      const r = await ipc.history.cherryPick(repoPath, detail.id);
      if (r.conflicts.length > 0) {
        notify.warning(
          t(
            "history.detail.success.conflicts",
            "Conflicts left in: {{files}}",
            { files: r.conflicts.join(", ") },
          ),
        );
      } else {
        notify.success(
          t(
            "history.detail.success.cherryPicked",
            "Cherry-picked {{short}}",
            { short: shortId },
          ),
        );
      }
      onMutated();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(null);
    }
  }

  async function revert() {
    if (!detail) return;
    const confirmed = await confirmDialog(
      t(
        "history.detail.confirm.revert",
        "Create a revert commit that undoes this commit?",
      ),
    );
    if (!confirmed) {
      return;
    }
    setBusy("revert");
    try {
      const r = await ipc.history.revert(repoPath, detail.id);
      if (r.conflicts.length > 0) {
        notify.warning(
          t("history.detail.success.conflicts", "Conflicts left in: {{files}}", {
            files: r.conflicts.join(", "),
          }),
        );
      } else {
        notify.success(
          t("history.detail.success.reverted", "Reverted {{short}}", { short: shortId }),
        );
      }
      onMutated();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(null);
    }
  }

  function copyFull() {
    if (!localDetail) return;
    navigator.clipboard
      .writeText(localDetail.id)
      .then(() => notify.success(t("history.detail.copySha", "Copied full SHA")))
      .catch(() => notify.error("Copy failed"));
  }

  async function checkoutFile(path: string) {
    if (!localDetail) return;
    const confirmed = await confirmDialog(
      t(
        "history.detail.confirm.checkoutFile",
        "Restore file {{path}} to state at commit {{short}}?",
        { path, short: shortId },
      ),
    );
    if (!confirmed) {
      return;
    }
    setBusy(`file-${path}`);
    try {
      await ipc.history.checkoutFile(repoPath, localDetail.id, path);
      notify.success(
        t("history.detail.success.fileRestored", "Restored {{path}}", { path }),
      );
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(null);
    }
  }

  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: 0.18 }}
      className="overflow-hidden border-b bg-muted/20"
    >
      <div className="flex items-start justify-between gap-2 px-4 pb-2 pt-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <button
              onClick={copyFull}
              className="inline-flex items-center gap-1 rounded font-mono text-xs hover:text-foreground"
              title={t("history.detail.copySha", "Copy full SHA")}
            >
              <GitCommit className="size-3" />
              {shortId}
            </button>
            {localDetail?.refs.map((r) => (
              <RefBadge key={r} name={r} />
            ))}
          </div>
          {loading ? (
            <div className="mt-1 text-sm text-muted-foreground">
              {t("history.detail.loading", "Loading commit…")}
            </div>
          ) : localDetail ? (
            <>
              <div className="mt-1 truncate text-sm font-medium">
                {localDetail.summary || t("history.detail.noSummary", "(no message)")}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {localDetail.author_name} &lt;{localDetail.author_email}&gt; ·{" "}
                {formatRelativeTime(localDetail.timestamp * 1000)}
              </div>
              {localDetail.body && (
                <pre className="mt-2 max-h-32 overflow-y-auto whitespace-pre-wrap rounded bg-background/60 p-2 text-xs text-foreground/80">
                  {localDetail.body}
                </pre>
              )}
            </>
          ) : null}
        </div>
        <button
          onClick={onClose}
          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          title="Close"
        >
          ×
        </button>
      </div>

      {/* Action buttons */}
      {localDetail && (
        <div className="flex flex-wrap gap-1 px-4 pb-2">
          <ActionButton
            icon={CherryIcon}
            label={t("history.detail.pickAction", "Cherry-pick")}
            busy={busy === "cherry-pick"}
            disabled={busy !== null}
            onClick={cherryPick}
          />
          <ActionButton
            icon={Undo2}
            label={t("history.detail.revertAction", "Revert")}
            busy={busy === "revert"}
            disabled={busy !== null}
            onClick={revert}
          />
          <ActionButton
            icon={HistoryIcon}
            label={t("history.detail.resetMixed", "Mixed reset")}
            busy={busy === "reset-mixed"}
            disabled={busy !== null}
            onClick={() => resetTo("mixed")}
          />
          <ActionButton
            icon={RotateCcw}
            label={t("history.detail.resetHard", "Hard reset")}
            busy={busy === "reset-hard"}
            disabled={busy !== null}
            variant="danger"
            onClick={() => resetTo("hard")}
          />
          <ActionButton
            icon={RotateCcw}
            label={t("history.detail.resetSoft", "Soft reset")}
            busy={busy === "reset-soft"}
            disabled={busy !== null}
            onClick={() => resetTo("soft")}
          />
        </div>
      )}

      {/* Files grouped by status */}
      {localDetail && localDetail.files.length > 0 && (
        <FileGroupList
          files={localDetail.files}
          onCheckout={checkoutFile}
          busy={busy}
          t={t}
        />
      )}
    </motion.div>
  );
}

function ActionButton({
  icon: Icon,
  label,
  onClick,
  busy,
  disabled,
  variant = "default",
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
  busy: boolean;
  disabled: boolean;
  variant?: "default" | "danger";
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "inline-flex items-center gap-1.5 rounded border px-2 py-1 text-xs transition-colors",
        variant === "danger"
          ? "border-red-500/40 text-red-700 hover:bg-red-500/10 dark:text-red-300"
          : "hover:bg-accent",
        disabled && "opacity-50",
      )}
    >
      {busy ? (
        <RefreshCw className="size-3 animate-spin" />
      ) : (
        <Icon className="size-3" />
      )}
      {label}
    </button>
  );
}

// ----- File group list -----

type FileStatus = "added" | "deleted" | "modified" | "renamed";

interface FileGroup {
  status: FileStatus;
  files: ipc.FileDiff[];
}

interface FileGroupListProps {
  files: ipc.FileDiff[];
  onCheckout: (path: string) => void;
  busy: string | null;
  t: (key: string, fallback: string, opts?: Record<string, unknown>) => string;
}

function FileGroupList({ files, onCheckout, busy, t }: FileGroupListProps) {
  const [collapsed, setCollapsed] = useState<Record<FileStatus, boolean>>({
    added: false,
    deleted: false,
    modified: false,
    renamed: false,
  });

  const [limits, setLimits] = useState<Record<FileStatus, number>>({
    added: 100,
    deleted: 100,
    modified: 100,
    renamed: 100,
  });

  const groups = useMemo<FileGroup[]>(() => {
    const map: Record<string, ipc.FileDiff[]> = {};
    for (const f of files) {
      if (!map[f.status]) map[f.status] = [];
      map[f.status].push(f);
    }
    const order: FileStatus[] = ["added", "modified", "renamed", "deleted"];
    return order
      .filter((s) => map[s]?.length)
      .map((s) => ({ status: s, files: map[s] }));
  }, [files]);

  function toggle(s: FileStatus) {
    setCollapsed((prev) => ({ ...prev, [s]: !prev[s] }));
  }

  const statusLabel: Record<FileStatus, string> = {
    added: t("history.detail.files.status.added", "Added"),
    deleted: t("history.detail.files.status.deleted", "Deleted"),
    modified: t("history.detail.files.status.modified", "Modified"),
    renamed: t("history.detail.files.status.renamed", "Renamed"),
  };

  const statusColor: Record<FileStatus, string> = {
    added: "text-emerald-600 dark:text-emerald-400",
    deleted: "text-red-500",
    modified: "text-amber-500",
    renamed: "text-sky-500",
  };

  return (
    <div className="border-t bg-background/50 px-4 py-2 text-xs">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-muted-foreground">
          {t("history.detail.filesChanged", "{{count}} file(s) changed", {
            count: files.length,
          })}
        </span>
        <div className="flex items-center gap-2">
          <button
            onClick={() =>
              setCollapsed((p) =>
                Object.fromEntries(Object.keys(p).map((k) => [k, false])) as Record<FileStatus, boolean>,
              )
            }
            className="text-[10px] text-muted-foreground underline hover:text-foreground"
          >
            {t("common.expandAll", "Expand all")}
          </button>
          <span className="text-[10px] text-muted-foreground/40">•</span>
          <button
            onClick={() =>
              setCollapsed((p) =>
                Object.fromEntries(Object.keys(p).map((k) => [k, true])) as Record<FileStatus, boolean>,
              )
            }
            className="text-[10px] text-muted-foreground underline hover:text-foreground"
          >
            {t("common.collapseAll", "Collapse all")}
          </button>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        {groups.map(({ status, files: groupFiles }) => {
          const limit = limits[status] ?? 100;
          const displayedFiles = groupFiles.length > 100 ? groupFiles.slice(0, limit) : groupFiles;
          const hasMore = groupFiles.length > limit;

          return (
            <div key={status} className="rounded border">
              <button
                onClick={() => toggle(status)}
                className="flex w-full items-center gap-2 px-2 py-1.5 hover:bg-accent"
              >
                <ChevronRight
                  className={cn(
                    "size-3 shrink-0 transition-transform",
                    !collapsed[status] && "rotate-90",
                  )}
                />
                <span className={cn("shrink-0 text-[10px] uppercase font-medium", statusColor[status])}>
                  {statusLabel[status]}
                </span>
                <span className="text-[10px] text-muted-foreground">({groupFiles.length})</span>
              </button>
              <AnimatePresence initial={false}>
                {!collapsed[status] && (
                  <motion.ul
                    key="content"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.18, ease: "easeInOut" }}
                    className="max-h-40 overflow-y-auto border-t scrollbar-thin"
                  >
                    {displayedFiles.map((f) => (
                      <li
                        key={`${f.old_path ?? f.path}-${f.status}`}
                        className="group flex items-center gap-2 border-b px-3 py-1 last:border-b-0 hover:bg-accent/50"
                      >
                        <span className="flex-1 truncate font-mono text-[11px]">{f.path}</span>
                        {f.old_path && f.old_path !== f.path && (
                          <span className="flex-1 truncate font-mono text-[11px] text-muted-foreground">
                            {t("history.detail.files.from", "← {{path}}", { path: f.old_path })}
                          </span>
                        )}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onCheckout(f.path);
                          }}
                          disabled={busy !== null}
                          className="invisible ml-auto flex items-center gap-1 rounded px-1 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground group-hover:visible disabled:opacity-50"
                          title={t("history.detail.revertToWorking", "Restore file to working tree")}
                        >
                          {busy === `file-${f.path}` ? (
                            <RefreshCw className="size-2.5 animate-spin" />
                          ) : (
                            <ExternalLink className="size-2.5" />
                          )}
                        </button>
                      </li>
                    ))}
                    {hasMore && (
                      <li className="flex items-center justify-between border-b px-3 py-1.5 text-[10px] text-muted-foreground font-mono bg-muted/20">
                        <span>
                          {t("history.showingFiltered", "Showing {{count}} of {{total}} files", {
                            count: displayedFiles.length,
                            total: groupFiles.length,
                          })}
                        </span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setLimits((l) => ({ ...l, [status]: l[status] + 100 }));
                            }}
                            className="text-primary hover:underline font-medium"
                          >
                            {t("changes.showMore", "Show {{count}} more...", { count: 100 })}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setLimits((l) => ({ ...l, [status]: groupFiles.length }));
                            }}
                            className="text-primary hover:underline font-medium"
                          >
                            {t("changes.showAll", "Show all {{count}} files", { count: groupFiles.length })}
                          </button>
                        </div>
                      </li>
                    )}
                  </motion.ul>
                )}
              </AnimatePresence>
            </div>
          );
        })}
      </div>
    </div>
  );
}
