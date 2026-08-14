import { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  CheckCircle,
  Circle,
  AlertCircle,
  Loader2,
  FilePlus,
  FileX,
  FileEdit,
  FileQuestion,
  Send,
  ChevronDown,
  Sparkles,
  UserCircle2,
  RefreshCw,
  FolderPlus,
  Plus,
  Minus,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";
import { useGitIdentityStore } from "@/features/identities/store";
import { GitIdentityPicker } from "@/features/identities/GitIdentityPicker";
import { GitIdentityFormDialog } from "@/features/identities/GitIdentityFormDialog";
import { cn } from "@/lib/utils";
import { notify } from "@/lib/toast";
import { t as tr } from "i18next";

interface Props {
  refreshKey: number;
  /** Kept for back-compat — unused now that commit is inline. */
  onCommitClick?: () => void;
  onCommitted?: (sha: string) => void;
  onDiffTargetChange?: (target: DiffTarget) => void;
  /** Notified when the user clicks a file row in the list.
   *  Pass `null` to clear the selection (row toggled off). */
  onFileSelect?: (path: string | null) => void;
  onRefresh?: () => void;
  onGitRepoStatusChange?: (isGitRepo: boolean) => void;
}

export type DiffTarget = "working_tree_vs_index" | "working_tree_vs_head";

const STATUS_ICON = {
  staged: CheckCircle,
  unstaged: Circle,
  untracked: AlertCircle,
  conflicted: AlertCircle,
};

const STATUS_COLOR = {
  staged: "text-emerald-500",
  unstaged: "text-amber-500",
  untracked: "text-violet-500",
  conflicted: "text-red-500",
};

export function ChangesPane({
  refreshKey,
  onCommitted,
  onDiffTargetChange,
  onFileSelect,
  onRefresh,
  onGitRepoStatusChange,
}: Props) {
  const { t } = useTranslation();
  const repo = useRepoStore((s) => s.repos.find((r) => r.id === s.activeRepoId));
  const [status, setStatus] = useState<ipc.WorkingTreeStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [isGitRepo, setIsGitRepo] = useState(true);
  const [initting, setInitting] = useState(false);
  // Diff target — exposed to parent via `onDiffTargetChange` so the
  // preview pane can decide what to show. Not used internally anymore.
  const [target, _setTarget] = useState<DiffTarget>("working_tree_vs_index");

  // Inline commit panel state (Cursor-style).
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [showBody, setShowBody] = useState(false);
  const [committing, setCommitting] = useState(false);
  const subjectRef = useRef<HTMLTextAreaElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  // Identity picker state. `id === null` = "ad-hoc from repo/global config".
  const identities = useGitIdentityStore((s) => s.identities);
  const loadIdentities = useGitIdentityStore((s) => s.load);
  const touchIdentity = useGitIdentityStore((s) => s.touch);
  const [selectedIdentityId, setSelectedIdentityId] = useState<string | null>(null);
  const [identityDirty, setIdentityDirty] = useState(false);
  const [identityFormOpen, setIdentityFormOpen] = useState(false);
  const [repoIdentity, setRepoIdentity] = useState<{
    name: string;
    email: string;
  } | null>(null);

  // AI message generator state.
  const [aiBusy, setAiBusy] = useState(false);
  // "Include in commit" state. Checked files = will be staged + committed
  // when the user hits the Commit button. Mirrors IntelliJ/VSCode's
  // checkbox model: gone are the two-step staged→commit stages.
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  // Currently focused file — passed up to the parent so DiffPane can
  // narrow its view to just this file.
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  // When a fresh status snapshot arrives, auto-tick everything that is
  // already staged (preserves user intent) and all tracked modifications
  // (IntelliJ/VSCode default: implicit include). Untracked files are NOT
  // auto-ticked — user must opt in per file.
  const prevRepoRef = useRef<string | null>(null);
  const prevStatusStampRef = useRef<unknown>(null);
  useEffect(() => {
    if (!status) return;
    const stamp = status.entries.length;
    const repoKey = repo?.path ?? null;
    const isNewRepo = prevRepoRef.current !== repoKey;
    const entries = status.entries;
    if (isNewRepo) {
      // Brand-new repo: rebuild selection from scratch.
      const next = new Set<string>();
      for (const e of entries) {
        if (e.status === "staged" || e.status === "unstaged") next.add(e.path);
      }
      setChecked(next);
    } else if (prevStatusStampRef.current !== stamp) {
      // Same repo, status changed (e.g. user edited a file). Preserve
      // existing checks, fill in any newly-tracked modifications.
      setChecked((prev) => {
        const next = new Set(prev);
        for (const e of entries) {
          if (next.has(e.path)) continue;
          if (e.status === "staged" || e.status === "unstaged") {
            next.add(e.path);
          }
        }
        // Drop checks for files that no longer exist.
        for (const p of Array.from(next)) {
          if (!entries.some((e) => e.path === p)) next.delete(p);
        }
        return next;
      });
    }
    prevRepoRef.current = repoKey;
    prevStatusStampRef.current = stamp;
  }, [status, repo?.path]);
  // Stream buffer — accumulates deltas from `ai://commit-message` events.
  const aiBufferRef = useRef<string>("");
  // Correlation id for the current AI request (so stale events get ignored).
  const aiCorrIdRef = useRef<string | null>(null);

  useEffect(() => {
    onDiffTargetChange?.(target);
  }, [target, onDiffTargetChange]);

  // Load identities + repo author once on (repo, refreshKey) change.
  useEffect(() => {
    if (!repo) return;
    let cancelled = false;
    loadIdentities();
    ipc.git
      .identity(repo.path)
      .then((id) => {
        if (cancelled) return;
        const ri = {
          name: id.name ?? "",
          email: id.email ?? "",
        };
        setRepoIdentity(ri);
        // Reset ad-hoc selection unless the user explicitly picked one.
        if (!identityDirty) {
          setSelectedIdentityId(null);
        }
      })
      .catch(() => {
        if (!cancelled) setRepoIdentity(null);
      });
    return () => {
      cancelled = true;
    };
    // identityDirty intentionally excluded: only resets on (repo, refreshKey).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo?.path, refreshKey]);

  // Reset identity dirty flag & selection state when switching repos.
  useEffect(() => {
    setIdentityDirty(false);
    setSelectedIdentityId(null);
    setChecked(new Set());
    setSelectedFile(null);
    setSubject("");
    setBody("");
    setShowBody(false);
  }, [repo?.path]);

  /**
   * Resolve the currently effective {name,email} for the commit author.
   * Priority:
   *   1. Curated identity picked by user (and present in store).
   *   2. `repoIdentity` from `git config user.{name,email}` for this repo.
   *   3. Global git config as a last resort.
   * Returns null if nothing usable — caller surfaces an error toast.
   */
  async function resolveAuthor(): Promise<{ name: string; email: string } | null> {
    // 1. Curated identity.
    if (selectedIdentityId) {
      const i = identities.find((x) => x.id === selectedIdentityId);
      if (i) return { name: i.name, email: i.email };
    }
    // 2. Repo config.
    if (repoIdentity?.name && repoIdentity?.email) {
      return { name: repoIdentity.name, email: repoIdentity.email };
    }
    if (repo) {
      try {
        const id = await ipc.git.identity(repo.path);
        if (id.name && id.email) return { name: id.name, email: id.email };
      } catch {
        /* ignore */
      }
    }
    // 3. Global config.
    try {
      const g = await ipc.git.globalIdentity();
      if (g.name && g.email) return { name: g.name, email: g.email };
    } catch {
      /* ignore */
    }
    return null;
  }

  function onIdentityChange(next: {
    id: string | null;
    name: string;
    email: string;
  }) {
    setIdentityDirty(true);
    setSelectedIdentityId(next.id);
    // Promote "last used" so the picker surfaces it next time.
    if (next.id) {
      void touchIdentity(next.id);
    }
    // Auto-save to repo git config so future commits use this identity.
    if (repo && next.name && next.email) {
      void ipc.git.setIdentity(repo.path, next.name, next.email);
    }
  }

  async function refresh() {
    if (!repo) return;
    setLoading(true);
    // const minDelay = new Promise((resolve) => setTimeout(resolve, 400));
    try {
      const [s] = await Promise.all([
        ipc.repos.scanStatus(repo.path),
        // minDelay,
      ]);
      setStatus(s);
      notify.success(t("toast.refreshed", "Refreshed"));
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!repo) return;
    setStatus(null);
    setChecked(new Set());
    setSelectedFile(null);
    let cancelled = false;
    setLoading(true);
    ipc.repos
      .isRepo(repo.path)
      .then((isRepo) => {
        if (cancelled) return;
        setIsGitRepo(isRepo);
        onGitRepoStatusChange?.(isRepo);
        if (isRepo) {
          return ipc.repos.scanStatus(repo.path).then((s) => {
            if (!cancelled) setStatus(s);
          });
        } else {
          setStatus(null);
          setChecked(new Set());
          setSelectedFile(null);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          notify.error(notify.humanize(notify.fromError(e)));
          setIsGitRepo(false);
          onGitRepoStatusChange?.(false);
          setStatus(null);
          setChecked(new Set());
          setSelectedFile(null);
        }
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [repo?.path, refreshKey]);

  // Re-group entries by status for visual clarity.
  const grouped = useMemo(() => {
    const out: Record<ipc.FileStatus, ipc.StatusEntry[]> = {
      staged: [],
      unstaged: [],
      untracked: [],
      conflicted: [],
    };
    for (const e of status?.entries ?? []) out[e.status].push(e);
    return out;
  }, [status]);

  async function stageMany(paths: string[]) {
    if (!repo || paths.length === 0) return;
    setBusyPath("__all__");
    try {
      await ipc.repos.stage(repo.path, paths);
      await refresh();
      notify.success(tr("toast.staged", "Staged {{count}} file", { count: paths.length }));
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusyPath(null);
    }
  }

  async function unstageMany(paths: string[]) {
    if (!repo || paths.length === 0) return;
    setBusyPath("__all__");
    try {
      await ipc.repos.unstage(repo.path, paths);
      await refresh();
      notify.success(tr("toast.unstaged", "Unstaged {{count}} file", { count: paths.length }));
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusyPath(null);
    }
  }

  async function stageAll() {
    if (!repo || !status) return;
    const paths = [
      ...status.entries.filter((e) => e.status === "unstaged").map((e) => e.path),
      ...status.entries.filter((e) => e.status === "untracked").map((e) => e.path),
    ];
    await stageMany(paths);
  }

  async function unstageAll() {
    if (!repo || !status) return;
    const paths = status.entries
      .filter((e) => e.status === "staged")
      .map((e) => e.path);
    await unstageMany(paths);
  }
  // Suppress unused warning — kept as escape hatch for future header actions.
  void stageAll;
  void unstageAll;

  const stagedCount = status?.staged_count ?? 0;
  const totalChanges = status?.entries.length ?? 0;
  const checkedCount = checked.size;
  // Both checks (files + subject) are now non-blocking — `doCommit`
  // will warn the user via toast if either is missing. The button stays
  // enabled so the user always has a clear affordance to commit.
  // (stagedCount is kept for any future header action — see header below.)

  const handleStagePaths = async (paths: string[]) => {
    if (!repo || paths.length === 0) return;
    try {
      if (paths.length === 1) setBusyPath(paths[0]);
      await ipc.repos.stage(repo.path, paths);
      await refresh();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusyPath(null);
    }
  };

  const handleUnstagePaths = async (paths: string[]) => {
    if (!repo || paths.length === 0) return;
    try {
      if (paths.length === 1) setBusyPath(paths[0]);
      await ipc.repos.unstage(repo.path, paths);
      await refresh();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusyPath(null);
    }
  };

  async function generateMessage() {
    if (!repo || aiBusy) return;
    if (checkedCount === 0) {
      notify.warning(
        tr("commit.aiNoDiff", "Select files to summarize first"),
      );
      return;
    }
    // Build a flat diff string from checked files (working tree vs HEAD)
    // without modifying the index/staging state.
    let diff = "";
    try {
      const files = await ipc.repos.diff(repo.path, "working_tree_vs_head");
      diff = files
        .filter((f) => checked.has(f.path) || (!!f.old_path && checked.has(f.old_path)))
        .flatMap((f) => {
          const head = `diff --git a/${f.old_path ?? f.path} b/${f.path}`;
          const hunks = f.hunks.flatMap((h) =>
            h.lines.map(
              (l) =>
                `${l.kind === "add" ? "+" : l.kind === "delete" ? "-" : " "}${l.content}`,
            ),
          );
          return [head, ...hunks, ""];
        })
        .join("\n");
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
      return;
    }
    if (!diff.trim()) {
      // Defensive: status says N staged but the libgit2 diff came back
      // empty (rare race / unmerged paths / submodule-only changes).
      notify.error(
        tr("commit.aiNoDiff", "No staged changes to summarize"),
      );
      return;
    }

    let recent: string[] = [];
    try {
      const log = await ipc.repos.commitLog(repo.path, 20, null);
      recent = log.commits.map((c) => c.summary);
    } catch {
      /* ignore */
    }

    // Subscribe BEFORE invoking so we never miss the first delta.
    const unlistenPromise = ipc.onAiCommit((event) => {
      if (event.correlation_id !== aiCorrIdRef.current) return; // stale
      const { kind } = event.chunk;
      if (kind === "delta") {
        aiBufferRef.current += event.chunk.text;
        applyAiBuffer();
      } else if (kind === "done") {
        // Backend already supplied the canonical full text.
        aiBufferRef.current = event.chunk.full_text;
        applyAiBuffer();
        finalizeAi();
      } else if (kind === "warning") {
        notify.warning(event.chunk.message);
      } else if (kind === "error") {
        notify.error(event.chunk.message);
        finalizeAi();
      }
    });

    // Generate a correlation id and reset buffer.
    const corrId =
      (globalThis.crypto?.randomUUID?.() as string) ??
      Math.random().toString(36).slice(2);
    aiCorrIdRef.current = corrId;
    aiBufferRef.current = "";
    setAiBusy(true);

    let branchName: string | null = null;
    try {
      const info = await ipc.repos.branchInfo(repo.path);
      branchName = info?.name ?? null;
    } catch {
      /* ignore */
    }

    ipc.ai
      .generateCommitMessage({
        diff,
        branch: branchName,
        recent_commits: recent,
        locale: null,
        correlation_id: corrId,
      })
      .catch(async (e) => {
        notify.error(notify.humanize(notify.fromError(e)));
        finalizeAi();
      });

    // Helper: re-render the buffered text into subject/body.
    function applyAiBuffer() {
      const txt = aiBufferRef.current;
      // Split subject vs body: first blank line separates them.
      const m = /^(.*?)(?:\n\n([\s\S]*))?$/.exec(txt);
      const subj = (m?.[1] ?? txt).trim();
      const bd = (m?.[2] ?? "").trim();
      setSubject(subj);
      setBody(bd);
      if (bd) setShowBody(true);
      // Auto-resize textareas after state flush.
      queueMicrotask(() => {
        if (subjectRef.current) autoResize(subjectRef.current);
        if (bodyRef.current) autoResize(bodyRef.current);
      });
    }
    function finalizeAi() {
      setAiBusy(false);
      aiCorrIdRef.current = null;
      unlistenPromise.then((u) => u()).catch(() => { });
    }
  }

  async function doCommit() {
    if (!repo) return;
    if (checkedCount === 0) {
      notify.warning(
        tr("commit.noFiles", "Select files to commit first"),
      );
      return;
    }
    if (!subject.trim()) {
      notify.warning(
        tr("commit.noSubject", "Write a commit message first"),
      );
      return;
    }
    setCommitting(true);
    try {
      // Just-in-time stage: every checked file goes into the index for
      // this commit. Files that were already staged but unchecked are
      // LEFT STAGED (we don't touch the index for them — preserves any
      // staging done elsewhere, e.g. from the terminal).
      const toStage = Array.from(checked);
      if (toStage.length > 0) {
        try {
          await ipc.repos.stage(repo.path, toStage);
        } catch (e) {
          notify.error(notify.humanize(notify.fromError(e)));
          setCommitting(false);
          return;
        }
      }

      const fullMessage = body.trim()
        ? `${subject.trim()}\n\n${body.trim()}`
        : subject.trim();

      const author = await resolveAuthor();
      if (!author) {
        notify.error(
          tr(
            "commit.noAuthorInline",
            "No git author configured. Set one with `git config user.name/email` or in Settings.",
          ),
        );
        setCommitting(false);
        return;
      }

      const sha = await ipc.repos.commit({
        repo_path: repo.path,
        message: fullMessage,
        author_name: author.name,
        author_email: author.email,
      });
      // Reset form.
      setSubject("");
      setBody("");
      setShowBody(false);
      // Reload status (will show empty staged) and let parent know.
      await refresh();
      onCommitted?.(sha);
      notify.success(
        tr("toast.committed", "Committed {{sha}}", { sha: sha.slice(0, 7) }),
      );
      // Focus back to subject for rapid follow-up commits.
      subjectRef.current?.focus();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setCommitting(false);
    }
  }

  function autoResize(el: HTMLTextAreaElement | null) {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }

  // Cmd/Ctrl+Enter submits commit when textarea focused.
  function onCommitKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void doCommit();
    } else if (e.key === "Enter" && !e.shiftKey) {
      // Single Enter in subject = commit. Shift+Enter = newline.
      e.preventDefault();
      if (e.currentTarget === subjectRef.current) {
        if (!showBody && body.trim().length === 0) {
          void doCommit();
        } else {
          bodyRef.current?.focus();
        }
      } else {
        // In body: just insert newline default, do nothing.
      }
    }
  }

  if (!repo) return null;

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <header className="flex flex-col gap-2 border-b px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col">
            <h2 className="truncate text-sm font-semibold">{repo.name}</h2>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="text-emerald-500">
                {stagedCount} {t("common.staged", "staged")}
              </span>
              <span className="text-amber-500">
                {status?.unstaged_count ?? 0}{" "}
                {t("common.unstaged", "unstaged")}
              </span>
              <span className="text-violet-500">
                {status?.untracked_count ?? 0}{" "}
                {t("common.untracked", "untracked")}
              </span>
            </div>
          </div>
          <button
            onClick={refresh}
            disabled={loading}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            title={t("actions.refresh", "Refresh")}
            aria-label="Refresh"
          >
            <RefreshCw className={cn("size-3", loading && "animate-spin")} />
          </button>
        </div>
        {/* Identity chip */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <div className="flex items-center gap-1">
            <UserCircle2 className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="text-[11px] text-muted-foreground">
              {t("commit.author", "Author")}
            </span>
          </div>
          <div className="min-w-0 basis-full sm:basis-auto sm:flex-1">
            <GitIdentityPicker
              value={selectedIdentityId}
              fallbackName={repoIdentity?.name ?? ""}
              fallbackEmail={repoIdentity?.email ?? ""}
              onChange={onIdentityChange}
              repoIdentity={repoIdentity}
              onAddNew={() => setIdentityFormOpen(true)}
            />
          </div>
        </div>
      </header>

      {/* Inline commit panel — always visible so the user can prepare
          the next commit without re-opening a modal. */}
      <div className="border-b bg-muted/20">
        <div className="px-3 pt-2">
          <textarea
            ref={subjectRef}
            value={subject}
            onChange={(e) => {
              setSubject(e.target.value);
              autoResize(e.target);
            }}
            onKeyDown={onCommitKeyDown}
            placeholder={t(
              "commit.placeholder",
              "Commit message — summarize the change",
            )}
            rows={1}
            disabled={committing}
            className="w-full resize-none rounded-md border border-input bg-background px-2 py-1.5 text-sm leading-snug outline-none ring-ring transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 disabled:opacity-50"
            style={{ minHeight: "32px" }}
          />
          <AnimatePresence initial={false}>
            {showBody && (
              <motion.textarea
                key="body"
                ref={bodyRef}
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.12 }}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  autoResize(e.target);
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    void doCommit();
                  }
                }}
                placeholder={t(
                  "commit.bodyPlaceholder",
                  "Extended description (optional)",
                )}
                rows={3}
                disabled={committing}
                className="mt-1.5 w-full resize-none rounded-md border border-input bg-background px-2 py-1.5 text-xs leading-relaxed outline-none ring-ring transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 disabled:opacity-50"
              />
            )}
          </AnimatePresence>
        </div>
        <div className="flex items-center justify-between gap-2 px-3 py-1.5">
          <div className="flex items-center gap-1">
            <button
              onClick={() => {
                setShowBody((s) => !s);
                // Focus body shortly after expand.
                if (!showBody) {
                  setTimeout(() => bodyRef.current?.focus(), 60);
                }
              }}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
              title={
                showBody
                  ? t("commit.hideBody", "Hide description")
                  : t("commit.addBody", "Add description")
              }
            >
              <ChevronDown
                className={cn(
                  "size-3 transition-transform",
                  showBody && "rotate-180",
                )}
              />
              {showBody
                ? t("commit.hideBody", "Hide description")
                : t("commit.addBody", "Add description")}
            </button>
            <button
              onClick={() => generateMessage()}
              disabled={aiBusy || committing}
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors",
                aiBusy
                  ? "text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
                aiBusy && "animate-pulse",
              )}
              title={
                checkedCount === 0
                  ? t("commit.aiNoChanges", "Select files to summarize")
                  : t(
                    "commit.aiTitle",
                    "Generate commit message from {{count}} file(s)",
                    { count: checkedCount },
                  )
              }
            >
              <Sparkles
                className={cn(
                  "size-3",
                  aiBusy && "animate-pulse text-primary",
                )}
              />
              {aiBusy
                ? t("commit.aiBusy", "Generating…")
                : t("commit.aiButtonWithCount", "Generate ({{count}})", {
                  count: checkedCount,
                })}
            </button>
          </div>
          <button
            onClick={() => doCommit()}
            disabled={committing}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground transition-opacity hover:bg-primary/90 disabled:opacity-50",
            )}
            title={
              checkedCount === 0
                ? t("commit.noFiles", "Select files to commit first")
                : !subject.trim()
                  ? t("commit.noSubject", "Write a commit message first")
                  : t(
                    "commit.submitShortcut",
                    "Commit {{count}} file(s) (⌘/Ctrl+Enter)",
                    { count: checkedCount },
                  )
            }
          >
            {committing ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Send className="size-3" />
            )}
            {t("actions.commitWithCount", "Commit ({{count}})", {
              count: checkedCount,
            })}
          </button>
        </div>
      </div>

      {/* Identity form dialog (for adding new curated identity). */}
      <GitIdentityFormDialog
        open={identityFormOpen}
        onClose={() => setIdentityFormOpen(false)}
      />

      {/* File list with checkbox model */}
      <div className="flex-1 min-h-0 flex flex-col p-1">
        {loading && totalChanges === 0 ? (
          <Skeleton />
        ) : !isGitRepo ? (
          <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
            <div className="mb-4 rounded-full bg-muted p-4">
              <FolderPlus className="size-8 text-muted-foreground" />
            </div>
            <p className="mb-1 font-medium">
              {tr("init.notRepo", "This folder is not a Git repository")}
            </p>
            <p className="mb-4 text-sm text-muted-foreground">
              {tr(
                "init.hint",
                "Initialize Git to start tracking changes and commit your work",
              )}
            </p>
            <button
              onClick={async () => {
                if (!repo) return;
                setInitting(true);
                try {
                  await notify.promise(ipc.repos.init(repo.path), {
                    loading: tr("init.loading", "Initializing…"),
                    success: () => {
                      setIsGitRepo(true);
                      onGitRepoStatusChange?.(true);
                      return tr("init.success", "Git repository initialized");
                    },
                    error: tr("init.error", "Failed to initialize"),
                  });
                  setIsGitRepo(true);
                  const s = await ipc.repos.scanStatus(repo.path);
                  setStatus(s);
                  onRefresh?.();
                } catch {
                  // handled
                } finally {
                  setInitting(false);
                }
              }}
              disabled={initting}
              className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
            >
              {initting ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <FolderPlus className="size-4" />
              )}
              {tr("init.button", "Initialize Git Repository")}
            </button>
          </div>
        ) : totalChanges === 0 ? (
          <div className="flex flex-1 items-center justify-center px-2 text-center text-sm text-muted-foreground">
            {t("empty.noChanges")}
          </div>
        ) : (
          <div className="flex flex-1 min-h-0 flex-col">
            <FileList
              grouped={grouped}
              busyPath={busyPath}
              checked={checked}
              setChecked={setChecked}
              selectedFile={selectedFile}
              onSelectFile={(p) => {
                setSelectedFile(p);
                onFileSelect?.(p);
              }}
              onStagePaths={handleStagePaths}
              onUnstagePaths={handleUnstagePaths}
              t={t}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function FileList({
  grouped,
  busyPath,
  checked,
  selectedFile,
  setChecked,
  onSelectFile,
  onStagePaths,
  onUnstagePaths,
  t,
}: {
  grouped: Record<ipc.FileStatus, ipc.StatusEntry[]>;
  busyPath: string | null;
  checked: Set<string>;
  selectedFile: string | null;
  setChecked: React.Dispatch<React.SetStateAction<Set<string>>>;
  onSelectFile: (path: string | null) => void;
  onStagePaths?: (paths: string[]) => void;
  onUnstagePaths?: (paths: string[]) => void;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  // Render order: conflicted first (need attention), then staged (already
  // staged but unchecked = user might still want to commit), then
  // unstaged modifications, then untracked.
  const order: ipc.FileStatus[] = [
    "conflicted",
    "staged",
    "unstaged",
    "untracked",
  ];
  const labels: Record<ipc.FileStatus, string> = {
    staged: t("common.staged", "Staged"),
    unstaged: t("common.changed", "Changes"),
    untracked: t("common.untracked", "Untracked"),
    conflicted: t("common.conflicted", "Conflicted"),
  };

  const [collapsed, setCollapsed] = useState<Record<ipc.FileStatus, boolean>>({
    conflicted: false,
    staged: false,
    unstaged: false,
    untracked: false,
  });

  const allPaths = order.flatMap((k) => grouped[k].map((e) => e.path));
  const allChecked =
    allPaths.length > 0 && allPaths.every((p) => checked.has(p));

  const toggleAll = () => {
    if (allChecked) {
      setChecked((prev) => {
        const next = new Set(prev);
        for (const p of allPaths) next.delete(p);
        return next;
      });
    } else {
      setChecked((prev) => {
        const next = new Set(prev);
        for (const p of allPaths) next.add(p);
        return next;
      });
    }
  };

  const toggleSection = (kind: ipc.FileStatus) => {
    const paths = grouped[kind].map((e) => e.path);
    if (paths.length === 0) return;
    const allInSection = paths.every((p) => checked.has(p));
    setChecked((prev) => {
      const next = new Set(prev);
      if (allInSection) {
        for (const p of paths) next.delete(p);
      } else {
        for (const p of paths) next.add(p);
      }
      return next;
    });
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col gap-1">
      {/* Master header + expand controls */}
      <div className="sticky top-0 z-10 flex shrink-0 items-center justify-between border-b border-border/40 bg-background px-2 py-1.5 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-2">
          <button
            onClick={toggleAll}
            className={cn(
              "flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
              allChecked
                ? "border-primary bg-primary text-primary-foreground"
                : "border-muted-foreground/40 hover:border-muted-foreground",
            )}
            aria-label={allChecked ? "Deselect all files" : "Select all files"}
            title={
              allChecked
                ? t("actions.deselectAll", "Deselect all")
                : t("actions.selectAll", "Select all")
            }
          >
            {allChecked && <CheckCircle className="size-3" />}
          </button>
          <span className="tabular-nums">
            {checked.size} / {allPaths.length} {t("common.selected", "selected")}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() =>
              setCollapsed((p) =>
                Object.fromEntries(Object.keys(p).map((k) => [k, false])) as Record<ipc.FileStatus, boolean>,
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
                Object.fromEntries(Object.keys(p).map((k) => [k, true])) as Record<ipc.FileStatus, boolean>,
              )
            }
            className="text-[10px] text-muted-foreground underline hover:text-foreground"
          >
            {t("common.collapseAll", "Collapse all")}
          </button>
        </div>
      </div>

      {/* One flat list, grouped by status with collapsible section per group */}
      <div className="flex-1 overflow-y-auto scrollbar-thin">
        <ul className="flex flex-col gap-0.5">
          {order.flatMap((kind) => {
            const items = grouped[kind];
            if (items.length === 0) return [];
            const allInSection = items.every((it) => checked.has(it.path));
            const someInSection = items.some((it) => checked.has(it.path));
            return [
              <div
                key={`h-${kind}`}
                className="flex w-full items-center gap-1.5 px-2 pt-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"
              >
                <button
                  type="button"
                  onClick={() =>
                    setCollapsed((p) => ({ ...p, [kind]: !p[kind] }))
                  }
                  className="flex items-center justify-center rounded p-0.5 hover:bg-accent hover:text-foreground transition-colors"
                >
                  <ChevronDown
                    className={cn(
                      "size-3 shrink-0 transition-transform",
                      collapsed[kind] && "-rotate-90",
                    )}
                  />
                </button>
                {/* Section pick-all checkbox.
                  Conflicted files are read-only — checkbox is purely a
                  visual indicator that they exist; user must resolve before
                  committing anyway. */}
                {kind === "conflicted" ? (
                  <span
                    className="flex size-3.5 shrink-0 items-center justify-center rounded border border-red-500/40 bg-red-500/10"
                    aria-hidden="true"
                  >
                    <AlertCircle className="size-2.5 text-red-500" />
                  </span>
                ) : (
                  <div
                    role="checkbox"
                    aria-checked={allInSection ? true : someInSection ? "mixed" : false}
                    aria-label={`${allInSection ? "Deselect" : "Select"
                      } all in ${labels[kind]}`}
                    title={
                      allInSection
                        ? t("actions.deselectAll", "Deselect all")
                        : t("actions.selectAll", "Select all")
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSection(kind);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === " " || e.key === "Enter") {
                        e.preventDefault();
                        toggleSection(kind);
                      }
                    }}
                    tabIndex={0}
                    className={cn(
                      "flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors",
                      allInSection
                        ? "border-primary bg-primary text-primary-foreground"
                        : someInSection
                          ? "border-primary/60 bg-primary/20 text-primary"
                          : "border-muted-foreground/40 hover:border-muted-foreground",
                    )}
                  >
                    {allInSection && <CheckCircle className="size-2.5" />}
                    {!allInSection && someInSection && (
                      <span className="size-1.5 rounded-sm bg-primary" />
                    )}
                  </div>
                )}
                <span
                  className="flex-1 cursor-pointer text-left hover:text-foreground"
                  onClick={() =>
                    setCollapsed((p) => ({ ...p, [kind]: !p[kind] }))
                  }
                >
                  {labels[kind]}
                </span>
                <span className="rounded bg-muted px-1 text-[10px] tabular-nums">
                  {items.length}
                </span>
                {kind === "staged" && onUnstagePaths && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onUnstagePaths(items.map((i) => i.path));
                    }}
                    className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-all"
                    title={t("actions.unstageAll", "Unstage all in section")}
                  >
                    <Minus className="size-2.5" />
                  </button>
                )}
                {(kind === "unstaged" || kind === "untracked") && onStagePaths && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onStagePaths(items.map((i) => i.path));
                    }}
                    className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-all"
                    title={t("actions.stageAll", "Stage all in section")}
                  >
                    <Plus className="size-2.5" />
                  </button>
                )}
              </div>,
              <AnimatePresence key={`content-${kind}`} initial={false}>
                {!collapsed[kind] && (
                  <motion.div
                    key="content"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.18, ease: "easeInOut" }}
                    className="overflow-hidden"
                  >
                    {items.map((entry) => (
                      <Row
                        key={entry.path}
                        entry={entry}
                        busy={busyPath === entry.path}
                        checked={checked.has(entry.path)}
                        selected={selectedFile === entry.path}
                        onToggleCheck={(v) => {
                          setChecked((prev) => {
                            const next = new Set(prev);
                            if (v) next.add(entry.path);
                            else next.delete(entry.path);
                            return next;
                          });
                        }}
                        onSelect={() =>
                          onSelectFile(
                            selectedFile === entry.path ? null : entry.path,
                          )
                        }
                        onStage={() => onStagePaths?.([entry.path])}
                        onUnstage={() => onUnstagePaths?.([entry.path])}
                      />
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>,
            ];
          })}
        </ul>
      </div>
    </div>
  );
}

function Row({
  entry,
  busy,
  checked,
  selected,
  onToggleCheck,
  onSelect,
  onStage,
  onUnstage,
}: {
  entry: ipc.StatusEntry;
  busy: boolean;
  checked: boolean;
  selected: boolean;
  onToggleCheck: (v: boolean) => void;
  onSelect: () => void;
  onStage?: () => void;
  onUnstage?: () => void;
}) {
  const { t } = useTranslation();
  const Icon = STATUS_ICON[entry.status];
  const parts = entry.path.split(/[/\\]/);
  const fileName = parts.pop() || entry.path;
  const dirPath = parts.join("/");

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      onClick={onSelect}
      className={cn(
        "group flex cursor-pointer items-center gap-2 rounded-md py-1.5 pl-7 pr-2 text-sm transition-colors",
        selected
          ? "bg-primary/15 ring-1 ring-primary/40"
          : checked
            ? "bg-accent/70"
            : "hover:bg-accent/40",
      )}
    >
      {/* Checkbox — primary action */}
      <div
        role="checkbox"
        aria-checked={checked}
        aria-label={checked ? "Exclude from commit" : "Include in commit"}
        onClick={(e) => {
          e.stopPropagation();
          onToggleCheck(!checked);
        }}
        onKeyDown={(e) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            onToggleCheck(!checked);
          }
        }}
        tabIndex={0}
        className={cn(
          "flex size-4 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors",
          checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-muted-foreground/40 hover:border-muted-foreground",
        )}
      >
        {checked && <CheckCircle className="size-3" />}
      </div>

      {/* Status icon */}
      {busy ? (
        <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
      ) : (
        <Icon className={cn("size-3.5 shrink-0", STATUS_COLOR[entry.status])} />
      )}

      {/* File glyph + filename & directory path (VS Code style) */}
      <FileGlyph path={entry.path} />
      <div
        className="flex flex-1 items-baseline gap-1.5 min-w-0 truncate text-xs"
        title={entry.path}
      >
        <span
          className={cn(
            "font-mono font-medium truncate shrink-0",
            selected ? "text-foreground font-semibold" : !checked && "text-muted-foreground/80",
          )}
        >
          {fileName}
        </span>
        {dirPath && (
          <span className="truncate font-mono text-[11px] text-muted-foreground/60 font-normal">
            {dirPath}
          </span>
        )}
      </div>

      {/* Hover Stage (+) / Unstage (-) action button */}
      {entry.status === "staged" && onUnstage && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onUnstage();
          }}
          className="opacity-0 group-hover:opacity-100 flex size-5 shrink-0 items-center justify-center rounded border border-border bg-background hover:bg-accent hover:text-foreground text-muted-foreground transition-all"
          title={t("actions.unstage", "Unstage file")}
        >
          <Minus className="size-3" />
        </button>
      )}

      {(entry.status === "unstaged" || entry.status === "untracked") && onStage && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onStage();
          }}
          className="opacity-0 group-hover:opacity-100 flex size-5 shrink-0 items-center justify-center rounded border border-border bg-background hover:bg-accent hover:text-foreground text-muted-foreground transition-all"
          title={t("actions.stage", "Stage file")}
        >
          <Plus className="size-3" />
        </button>
      )}

      {/* Subtle status badge — info only */}
      <span
        className={cn(
          "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide",
          STATUS_BADGE[entry.status],
        )}
        title={statusTooltip(entry.status)}
      >
        {STATUS_SHORT[entry.status]}
      </span>
    </motion.div>
  );
}

const STATUS_SHORT: Record<ipc.FileStatus, string> = {
  staged: "S",
  unstaged: "M",
  untracked: "U",
  conflicted: "C",
};

const STATUS_BADGE: Record<ipc.FileStatus, string> = {
  staged: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  unstaged: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  untracked: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  conflicted: "bg-red-500/15 text-red-700 dark:text-red-300",
};

function statusTooltip(status: ipc.FileStatus): string {
  switch (status) {
    case "staged":
      return "Staged — will be committed";
    case "unstaged":
      return "Modified — checked = will commit, unchecked = leave in working tree";
    case "untracked":
      return "Untracked — checked = will add and commit";
    case "conflicted":
      return "Conflicted — resolve conflicts before committing";
  }
}

function FileGlyph({ path }: { path: string }) {
  const name = path.split("/").pop() ?? path;
  const ext = name.includes(".") ? name.split(".").pop() : "";
  const Icon =
    name.startsWith(".") && !name.includes(".", 1)
      ? FileQuestion
      : ext === "lock" || ext === "log"
        ? FileX
        : FileEdit;
  // Use FilePlus for untracked would be nicer but we already color via status.
  void FilePlus;
  return <Icon className="size-3.5 shrink-0 text-muted-foreground/70" />;
}

function Skeleton() {
  return (
    <>
      {Array.from({ length: 5 }).map((_, i) => (
        <li
          key={i}
          className="flex items-center gap-2 px-2 py-2"
        >
          <div className="size-3.5 animate-pulse rounded bg-muted" />
          <div className="h-3 flex-1 animate-pulse rounded bg-muted" />
        </li>
      ))}
    </>
  );
}
