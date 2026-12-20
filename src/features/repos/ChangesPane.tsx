import { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  CheckCircle,
  Circle,
  AlertCircle,
  Loader2,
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
  List,
  FolderTree,
  Search,
  Folder,
  FolderOpen,
  ChevronRight,
  X,
  Undo2,
  Trash2,
  ExternalLink,
  FolderSymlink,
  Copy,
  MoreHorizontal,
  Eye,
  FileCode,
  AlertTriangle,
  Archive,
  Text,
  ChevronsUpDown,
  ChevronsDownUp,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";
import { useGitIdentityStore } from "@/features/identities/store";
import { GitIdentityPicker } from "@/features/identities/GitIdentityPicker";
import { useStashStore } from "@/features/stash/store";
import { GitIdentityFormDialog } from "@/features/identities/GitIdentityFormDialog";
import { cn, pathsEqual, joinPath, getFileName, getFileExt, getDirName } from "@/lib/utils";
import { notify } from "@/lib/toast";
import { useSettingsStore } from "@/app/settings";
import { AdaptiveToolbar } from "@/components/AdaptiveToolbar";


import { useEditorStore } from "@/features/editor/store";
import {
  buildCompactTree,
  collectFolderPaths,
  type CompactTreeNode as GenericCompactTreeNode,
} from "./treeUtils";
import { TreePaginationFooter } from "./TreePaginationFooter";

type CompactTreeNode = GenericCompactTreeNode<ipc.StatusEntry>;

function compressPaths(paths: string[]): string[] {
  if (paths.length <= 1) return paths;
  return Array.from(new Set(paths));
}

/**
 * Smart Folder Pathspec Resolution:
 * Checks if a folder path (e.g. "images/items") has any overlapping files in OTHER sections.
 * - If NO files under "images/items/" exist in other sections:
 *   -> Safe to send single wildcard pathspec ["images/items/*"] for instant 2ms execution!
 * - If files DO exist in other sections:
 *   -> Fallback to sending exact `node.allPaths` to preserve strict section isolation!
 */
function getSmartFolderPaths(
  folderPath: string,
  folderPaths: string[],
  otherSectionsEntries: ipc.StatusEntry[]
): string[] {
  if (folderPaths.length <= 10) return folderPaths;

  const prefix = folderPath.endsWith("/") ? folderPath : `${folderPath}/`;
  const hasOverlapInOtherSections = otherSectionsEntries.some((e) =>
    e.path.startsWith(prefix)
  );

  if (!hasOverlapInOtherSections) {
    return [`${folderPath}/*`];
  }
  return folderPaths;
}

/**
 * Smart Section Path Compression:
 * Takes a list of file entries in a specific section (e.g. UNTRACKED or CHANGES).
 * Groups files by top-level directory.
 * For each directory:
 * - If NO files under that directory exist in OTHER sections -> send "dir/*" !
 * - If files DO exist in other sections -> send the explicit file paths for that dir!
 */
function compressSectionPaths(
  items: ipc.StatusEntry[],
  otherSectionsEntries: ipc.StatusEntry[]
): string[] {
  if (items.length <= 10) return items.map((i) => i.path);

  const dirToFiles = new Map<string, string[]>();
  const rootFiles: string[] = [];

  for (const item of items) {
    const idx = item.path.indexOf("/");
    if (idx !== -1) {
      const topDir = item.path.slice(0, idx);
      if (!dirToFiles.has(topDir)) dirToFiles.set(topDir, []);
      dirToFiles.get(topDir)!.push(item.path);
    } else {
      rootFiles.push(item.path);
    }
  }

  const result: string[] = [...rootFiles];

  for (const [topDir, filePaths] of dirToFiles) {
    const smart = getSmartFolderPaths(topDir, filePaths, otherSectionsEntries);
    result.push(...smart);
  }

  return result;
}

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

export type DiffTarget = ipc.DiffTarget;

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

interface CommitDraft {
  subject: string;
  body: string;
  showBody: boolean;
}

const commitDraftsByRepo = new Map<string, CommitDraft>();

export function ChangesPane({
  refreshKey,
  onCommitted,
  onDiffTargetChange,
  onFileSelect,
  onRefresh,
  onGitRepoStatusChange,
}: Props) {
  const { t, i18n } = useTranslation();
  const repo = useRepoStore((s) => s.repos.find((r) => r.id === s.activeRepoId));
  const browseUninitialized = useSettingsStore((s) => s.browseUninitialized);
  const setBrowseUninitialized = useSettingsStore((s) => s.setBrowseUninitialized);
  const [status, setStatus] = useState<ipc.WorkingTreeStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [isGitRepo, setIsGitRepo] = useState(true);
  const [initting, setInitting] = useState(false);

  const handleInitGit = async () => {
    if (!repo) return;
    setInitting(true);
    try {
      await notify.promise(ipc.repos.init(repo.path), {
        loading: t("init.loading", "Initializing…"),
        success: () => {
          setIsGitRepo(true);
          onGitRepoStatusChange?.(true);
          return t("init.success", "Git repository initialized");
        },
        error: t("init.error", "Failed to initialize"),
      });
      setIsGitRepo(true);
      onGitRepoStatusChange?.(true);
      const s = await ipc.repos.scanStatus(repo.path);
      setStatus(s);
      onRefresh?.();
    } catch {
      // handled
    } finally {
      setInitting(false);
    }
  };

  // Diff target — exposed to parent via `onDiffTargetChange` so the
  // preview pane can decide what to show. Not used internally anymore.
  const [target, _setTarget] = useState<DiffTarget>("working_tree_vs_index");

  // Inline commit panel state (Cursor-style), persisted per repo across switches.
  const [subject, setSubjectState] = useState<string>(
    () => (repo?.path ? commitDraftsByRepo.get(repo.path)?.subject : "") ?? "",
  );
  const [body, setBodyState] = useState<string>(
    () => (repo?.path ? commitDraftsByRepo.get(repo.path)?.body : "") ?? "",
  );
  const [showBody, setShowBodyState] = useState<boolean>(
    () => (repo?.path ? commitDraftsByRepo.get(repo.path)?.showBody : false) ?? false,
  );
  const [committing, setCommitting] = useState(false);
  const subjectRef = useRef<HTMLTextAreaElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const activeRepoPathRef = useRef<string | undefined>(repo?.path);
  activeRepoPathRef.current = repo?.path;

  const setSubject = (nextSubject: string, targetRepoPath = activeRepoPathRef.current) => {
    if (targetRepoPath) {
      const prev = commitDraftsByRepo.get(targetRepoPath) ?? {
        subject: "",
        body: "",
        showBody: false,
      };
      commitDraftsByRepo.set(targetRepoPath, { ...prev, subject: nextSubject });
    }
    if (!targetRepoPath || targetRepoPath === activeRepoPathRef.current) {
      setSubjectState(nextSubject);
    }
  };

  const setBody = (nextBody: string, targetRepoPath = activeRepoPathRef.current) => {
    if (targetRepoPath) {
      const prev = commitDraftsByRepo.get(targetRepoPath) ?? {
        subject: "",
        body: "",
        showBody: false,
      };
      commitDraftsByRepo.set(targetRepoPath, { ...prev, body: nextBody });
    }
    if (!targetRepoPath || targetRepoPath === activeRepoPathRef.current) {
      setBodyState(nextBody);
    }
  };

  const setShowBody = (
    updater: boolean | ((prev: boolean) => boolean),
    targetRepoPath = activeRepoPathRef.current,
  ) => {
    const currentVal = targetRepoPath
      ? (commitDraftsByRepo.get(targetRepoPath)?.showBody ?? showBody)
      : showBody;
    const nextVal = typeof updater === "function" ? updater(currentVal) : updater;
    if (targetRepoPath) {
      const prev = commitDraftsByRepo.get(targetRepoPath) ?? {
        subject: "",
        body: "",
        showBody: false,
      };
      commitDraftsByRepo.set(targetRepoPath, { ...prev, showBody: nextVal });
    }
    if (!targetRepoPath || targetRepoPath === activeRepoPathRef.current) {
      setShowBodyState(nextVal);
    }
  };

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
  const [busyPaths, setBusyPaths] = useState<Set<string>>(() => new Set());
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [discardTarget, setDiscardTarget] = useState<{
    paths: string[];
    isStaged: boolean;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    paths: string[];
  } | null>(null);
  // When a fresh status snapshot arrives, auto-tick everything that is
  // already staged (preserves user intent) and all tracked modifications
  // (IntelliJ/VSCode default: implicit include). Untracked files are NOT
  // auto-ticked — user must opt in per file.
  const prevRepoRef = useRef<string | null>(null);
  const prevStatusStampRef = useRef<unknown>(null);
  useEffect(() => {
    if (!status) return;
    const stamp = `${status.entries.length}:${status.staged_count}:${status.unstaged_count}:${status.untracked_count}`;
    const repoKey = repo?.path ?? null;
    const isNewRepo = prevRepoRef.current !== repoKey;
    const entries = status.entries;
    const hasTrackedChanges = status.staged_count > 0 || status.unstaged_count > 0;
    if (isNewRepo) {
      // Brand-new repo: rebuild selection from scratch.
      const next = new Set<string>();
      if (hasTrackedChanges) {
        for (const e of entries) {
          if (e.status === "staged" || e.status === "unstaged") next.add(e.path);
        }
      }
      setChecked(next);
    } else if (prevStatusStampRef.current !== stamp) {
      // Same repo, status changed (e.g. user edited a file). Preserve
      // existing checks, fill in any newly-tracked modifications.
      setChecked((prev) => {
        if (!hasTrackedChanges && prev.size === 0) return prev;
        const next = new Set(prev);
        if (hasTrackedChanges) {
          for (const e of entries) {
            if (next.has(e.path)) continue;
            if (e.status === "staged" || e.status === "unstaged") {
              next.add(e.path);
            }
          }
        }
        // Drop checks for files that no longer exist in O(N).
        if (next.size > 0) {
          const entryPathSet = new Set(entries.map((e) => e.path));
          for (const p of Array.from(next)) {
            if (!entryPathSet.has(p)) next.delete(p);
          }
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
    loadIdentities().then(() => {
      if (cancelled) return;
      ipc.git
        .identity(repo.path)
        .then(async (id) => {
          if (cancelled) return;
          let name = id.name ?? "";
          let email = id.email ?? "";
          if (!name || !email) {
            try {
              const globalId = await ipc.git.globalIdentity();
              if (!name && globalId.name) name = globalId.name;
              if (!email && globalId.email) email = globalId.email;
            } catch {
              /* ignore */
            }
          }
          const hasRepoUser = Boolean(name.trim() && email.trim());
          const ri = hasRepoUser ? { name, email } : null;
          setRepoIdentity(ri);

          // If user hasn't explicitly modified identity for this session:
          if (!identityDirty) {
            const currentIdentities = useGitIdentityStore.getState().identities;
            if (hasRepoUser) {
              const match = currentIdentities.find(
                (i) => i.email.toLowerCase() === email.toLowerCase(),
              );
              setSelectedIdentityId(match ? match.id : null);
            } else {
              // Repo has no git user: fallback to default curated identity if set!
              const defaultIdentity = currentIdentities.find((i) => i.is_default);
              setSelectedIdentityId(defaultIdentity ? defaultIdentity.id : null);
            }
          }
        })
        .catch(() => {
          if (!cancelled) {
            setRepoIdentity(null);
            if (!identityDirty) {
              const defaultIdentity = useGitIdentityStore.getState().identities.find((i) => i.is_default);
              setSelectedIdentityId(defaultIdentity ? defaultIdentity.id : null);
            }
          }
        });
    });
    return () => {
      cancelled = true;
    };
    // identityDirty intentionally excluded: only resets on (repo, refreshKey).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo?.path, refreshKey]);

  // Reset identity dirty flag & restore per-repo commit draft when switching repos.
  useEffect(() => {
    setIdentityDirty(false);
    setSelectedIdentityId(null);
    setChecked(new Set());
    setSelectedFile(null);
    const draft = repo?.path ? commitDraftsByRepo.get(repo.path) : undefined;
    setSubjectState(draft?.subject ?? "");
    setBodyState(draft?.body ?? "");
    setShowBodyState(draft?.showBody ?? false);
    queueMicrotask(() => {
      if (subjectRef.current) autoResize(subjectRef.current);
      if (bodyRef.current) autoResize(bodyRef.current);
    });
  }, [repo?.path]);

  /**
   * Resolve the currently effective {name,email} for the commit author.
   * Priority:
   *   1. Curated identity picked by user (and present in store).
   *   2. `repoIdentity` from `git config user.{name,email}` for this repo.
   *   3. Default curated identity from store (if configured).
   *   4. Global git config as a last resort.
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
    // 3. Default curated identity.
    const defaultIdentity = identities.find((i) => i.is_default);
    if (defaultIdentity) {
      return { name: defaultIdentity.name, email: defaultIdentity.email };
    }
    // 4. Global config.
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

  async function refresh(options?: { silent?: boolean }) {
    if (!repo) return;
    setLoading(true);
    try {
      const isRepo = await ipc.repos.isRepo(repo.path);
      setIsGitRepo(isRepo);
      onGitRepoStatusChange?.(isRepo);
      if (!isRepo && !useSettingsStore.getState().browseUninitialized) {
        setStatus({
          entries: [],
          staged_count: 0,
          unstaged_count: 0,
          untracked_count: 0,
        });
        setSelectedFile(null);
        onFileSelect?.(null);
        return;
      }
      const s = await ipc.repos.scanStatus(repo.path);
      setStatus(s);
      setSelectedFile((prev) => {
        if (prev && !s.entries.some((e) => e.path === prev)) {
          return null;
        }
        return prev;
      });
      if (!options?.silent) {
        notify.success(t("common.refreshed", "Refreshed"));
      }
    } catch (e) {
      notify.error(e);
    } finally {
      setLoading(false);
    }
  }

  const prevRepoIdRef = useRef<string | undefined>(undefined);
  const prevRepoPathRef = useRef<string | undefined>(undefined);
  const statusReqIdRef = useRef<number>(0);

  useEffect(() => {
    if (!repo) {
      setStatus(null);
      setChecked(new Set());
      setSelectedFile(null);
      setLoading(false);
      return;
    }

    const isRepoSwitch =
      prevRepoIdRef.current !== repo.id || prevRepoPathRef.current !== repo.path;
    prevRepoIdRef.current = repo.id;
    prevRepoPathRef.current = repo.path;

    if (isRepoSwitch) {
      setStatus(null);
      setChecked(new Set());
      setSelectedFile(null);
      setLoading(true);
    }

    const reqId = ++statusReqIdRef.current;

    (async () => {
      try {
        const isRepo = await ipc.repos.isRepo(repo.path);
        if (statusReqIdRef.current !== reqId) return;

        setIsGitRepo(isRepo);
        onGitRepoStatusChange?.(isRepo);

        if (!isRepo && !browseUninitialized) {
          setStatus({
            entries: [],
            staged_count: 0,
            unstaged_count: 0,
            untracked_count: 0,
          });
          setChecked(new Set());
          setSelectedFile(null);
          onFileSelect?.(null);
          return;
        }

        const s = await ipc.repos.scanStatus(repo.path);
        if (statusReqIdRef.current !== reqId) return;

        setStatus(s);
        setSelectedFile((prev) => {
          if (prev && !s.entries.some((e) => e.path === prev)) {
            return null;
          }
          return prev;
        });
      } catch (e) {
        if (statusReqIdRef.current === reqId) {
          notify.error(e);
          setIsGitRepo(false);
          onGitRepoStatusChange?.(false);
          if (isRepoSwitch) {
            setStatus(null);
            setChecked(new Set());
            setSelectedFile(null);
          }
        }
      } finally {
        if (statusReqIdRef.current === reqId) {
          setLoading(false);
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo?.id, repo?.path, refreshKey, browseUninitialized]);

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
    await handleStagePaths(paths);
    notify.success(t("changes.stagedSuccess", "Staged {{count}} file(s)", { count: paths.length }));
  }

  async function unstageMany(paths: string[]) {
    if (!repo || paths.length === 0) return;
    await handleUnstagePaths(paths);
    notify.success(t("changes.unstagedSuccess", "Unstaged {{count}} file(s)", { count: paths.length }));
  }

  async function stageAll() {
    if (!repo || !status) return;
    await handleStagePaths(["*"]);
  }

  async function unstageAll() {
    if (!repo || !status) return;
    await handleUnstagePaths(["*"]);
  }
  // Suppress unused warning — kept as escape hatch for future header actions.
  void stageMany;
  void unstageMany;
  void stageAll;
  void unstageAll;

  const stagedCount = status?.staged_count ?? 0;
  const totalChanges = status?.entries.length ?? 0;
  const checkedCount = checked.size;

  const handleStageOrUnstage = async (paths: string[], isStage: boolean) => {
    if (!repo || paths.length === 0) return;
    const effectivePaths = compressPaths(paths);
    const actionLabel = isStage ? "Stage" : "Unstage";

    console.group(`[GitPilot FE] 🚀 ${actionLabel} Action (${paths.length} input paths)`);
    console.log("Input paths:", paths);
    console.log("Effective payload sent to Rust BE:", effectivePaths);

    setBusyPaths((prev) => {
      const next = new Set(prev);
      if (effectivePaths[0] === "*") {
        const targetGroup = isStage
          ? [...grouped.unstaged, ...grouped.untracked]
          : grouped.staged;
        for (const e of targetGroup) next.add(e.path);
      } else {
        for (const p of effectivePaths) {
          if (p.endsWith("/*")) {
            const prefix = p.slice(0, -1);
            for (const e of status?.entries ?? []) {
              if (e.path.startsWith(prefix)) next.add(e.path);
            }
          } else {
            next.add(p);
          }
        }
      }
      return next;
    });

    try {
      const tStart = performance.now();
      if (isStage) {
        await ipc.repos.stage(repo.path, effectivePaths);
      } else {
        await ipc.repos.unstage(repo.path, effectivePaths);
      }
      const actionMs = Math.round(performance.now() - tStart);

      const tRef = performance.now();
      await refresh();
      const refreshMs = Math.round(performance.now() - tRef);

      console.log(`[GitPilot FE] ✅ ${actionLabel} IPC completed in ${actionMs}ms`);
      console.log(`[GitPilot FE] ✅ Status Refresh completed in ${refreshMs}ms`);
      console.groupEnd();

      notify.success(`⚡ ${actionLabel}: ${actionMs}ms | Refresh: ${refreshMs}ms`);

      if (selectedFile && (effectivePaths[0] === "*" || paths.includes(selectedFile))) {
        onDiffTargetChange?.(isStage ? "index_vs_head" : "working_tree_vs_index");
      }
      onRefresh?.();
    } catch (e) {
      console.error(`[GitPilot FE] ❌ ${actionLabel} Error:`, e);
      console.groupEnd();
      notify.error(e);
    } finally {
      setBusyPaths(new Set());
    }
  };

  const handleStagePaths = (paths: string[]) => handleStageOrUnstage(paths, true);
  const handleUnstagePaths = (paths: string[]) => handleStageOrUnstage(paths, false);

  const handleDiscardPaths = async (paths: string[], isStaged = false) => {
    if (!repo || paths.length === 0) return;
    setDiscardTarget({ paths, isStaged });
  };

  const confirmDiscard = async () => {
    if (!repo || !discardTarget) return;
    const { paths, isStaged } = discardTarget;
    setDiscardTarget(null);
    setBusyPaths(new Set(paths));
    try {
      await ipc.repos.discardChanges(repo.path, paths, isStaged);
      const singleFileName =
        paths.length === 1 ? getFileName(paths[0]) : null;
      notify.success(
        singleFileName
          ? t("changes.discardSingleSuccess", "Discarded changes in {{name}}", {
              name: singleFileName,
            })
          : t("changes.discardSuccess", "Discarded changes in {{count}} file(s)", {
              count: paths.length,
            }),
      );

      // Immediately reload open tabs for discarded paths so originalContent and draftContent are cleanly reset to HEAD
      const editorStore = useEditorStore.getState();
      const openTabs = editorStore.openTabs;
      for (const p of paths) {
        const matchingTab = openTabs.find((tab) => pathsEqual(tab.path, p));
        if (matchingTab) {
          try {
            const res = await ipc.repos.readFileContent(repo.path, p);
            editorStore.reloadTabWithContent(matchingTab.path, res.content);
          } catch {
            editorStore.closeTab(matchingTab.path);
          }
        }
      }

      onRefresh?.();
    } catch (e) {
      notify.error(e);
    } finally {
      setBusyPaths(new Set());
    }
  };

  const handleDeletePaths = async (paths: string[]) => {
    if (!repo || paths.length === 0) return;
    setDeleteTarget({ paths });
  };

  const confirmDelete = async () => {
    if (!repo || !deleteTarget) return;
    const { paths } = deleteTarget;
    setDeleteTarget(null);
    setBusyPaths(new Set(paths));
    try {
      await ipc.repos.deleteFiles(repo.path, paths);
      const singleFileName =
        paths.length === 1 ? getFileName(paths[0]) : null;
      notify.success(
        singleFileName
          ? t("changes.deleteSingleSuccess", "Moved {{name}} to Trash", {
              name: singleFileName,
            })
          : t("changes.deleteSuccess", "Moved {{count}} file(s) to Trash", {
              count: paths.length,
            }),
      );

      // Close open tabs for deleted paths
      const editorStore = useEditorStore.getState();
      for (const p of paths) {
        editorStore.closeTab(p);
      }

      if (selectedFile && paths.includes(selectedFile)) {
        setSelectedFile(null);
      }
      onRefresh?.();
    } catch (e) {
      notify.error(e);
    } finally {
      setBusyPaths(new Set());
    }
  };

  const handleIgnore = async (pattern: string) => {
    if (!repo || !pattern) return;
    try {
      await ipc.repos.ignorePath(repo.path, pattern);
      notify.success(
        t("changes.ignoreSuccess", "Added {{pattern}} to .gitignore", {
          pattern,
        }),
      );
      await refresh({ silent: true });
      onRefresh?.();
    } catch (e) {
      notify.error(e);
    }
  };

  const handleReveal = async (relPath?: string) => {
    if (!repo) return;
    try {
      await ipc.repos.openInFileManager(repo.path, relPath);
    } catch (e) {
      notify.error(e);
    }
  };

  const handleOpenEditor = async (relPath: string) => {
    if (!repo) return;
    try {
      await ipc.repos.openInEditor(repo.path, relPath);
    } catch (e) {
      notify.error(e);
    }
  };

  async function generateMessage() {
    if (!repo || aiBusy) return;
    if (checkedCount === 0) {
      notify.warning(
        t("commit.aiNoDiff", "Select files to summarize first"),
      );
      return;
    }

    // The backend builds the diff itself so the model receives the actual
    // changed lines (with `@@` hunk headers). We only pass the list of
    // selected paths — the old frontend-built diff had empty hunks, which
    // left the model guessing what changed from file names alone.
    const selectedPaths = Array.from(checked);

    // Fallback diff for non-git folders, where the backend cannot build one.
    let fallbackDiff = "";
    try {
      const files = await ipc.repos.diff(repo.path, "working_tree_vs_head");
      const selectedFiles = files.filter(
        (f) => checked.has(f.path) || (!!f.old_path && checked.has(f.old_path)),
      );

      const fileListOverview = selectedFiles
        .map(
          (f) =>
            `- ${f.status || "modified"}: ${
              f.old_path && f.old_path !== f.path
                ? `${f.old_path} -> ${f.path}`
                : f.path
            }`,
        )
        .join("\n");

      const hunksText = selectedFiles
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

      fallbackDiff = `# Changed Files Overview:\n${fileListOverview}\n\n# Code Changes Diff:\n${hunksText}`;
    } catch {
      /* ignore — the backend path is authoritative for git repos */
    }

    if (!fallbackDiff.trim() && selectedPaths.length === 0) {
      notify.error(
        t("commit.aiNoDiff", "No staged changes to summarize"),
      );
      return;
    }

    // Style learning: the sample size and whether bodies are included are
    // user-configurable (Settings -> AI). We read the budget from the
    // active provider's row so the git log fetch matches what the prompt
    // will actually use — the backend re-applies the same cap, so this
    // is an optimisation, not the enforcement point.
    let recent: string[] = [];
    try {
      const settings = await ipc.ai.listSettings();
      const activeId = settings.active_provider ?? settings.providers[0]?.provider;
      const row = settings.providers.find((r) => r.provider === activeId);
      // Pull the canonical bounds + default from the backend so this
      // optimisation can never quietly disagree with the prompt builder.
      const min = settings.defaults?.style_history_min ?? 1;
      const max = settings.defaults?.style_history_max ?? 50;
      const defaultCount = settings.defaults?.style_history_count ?? 5;
      const requested = row?.style_history_count ?? defaultCount;
      const count = Math.min(Math.max(requested, min), max);
      const includeBodies = row?.style_include_bodies ?? true;

      const log = await ipc.repos.commitLog(repo.path, count, null);
      recent = log.commits
        .map((c) =>
          includeBodies && c.body && c.body.trim()
            ? `${c.summary}\n\n${c.body}`
            : c.summary,
        )
        .filter((s) => s.trim().length > 0);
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
        repo_path: repo.path,
        paths: selectedPaths,
        target: "working_tree_vs_head",
        diff: fallbackDiff,
        branch: branchName,
        recent_commits: recent,
        locale: i18n.language || "vi",
        correlation_id: corrId,
      })
      .catch(async (e) => {
        notify.error(e);
        finalizeAi();
      });

    const targetRepoPath = repo.path;
    // Helper: re-render the buffered text into subject/body.
    function applyAiBuffer() {
      const txt = aiBufferRef.current;
      // Split subject vs body. The backend normalises the final text the
      // same way: the first line is the subject, everything after it (with
      // leading blank lines removed) is the body. Matching that behaviour
      // here keeps the live preview consistent with the committed result.
      const lines = txt.split(/\r?\n/);
      const subj = (lines[0] ?? "").trim();
      const rest = lines.slice(1);
      while (rest.length > 0 && rest[0].trim() === "") rest.shift();
      const bd = rest.join("\n").trim();
      setSubject(subj, targetRepoPath);
      setBody(bd, targetRepoPath);
      if (bd) setShowBody(true, targetRepoPath);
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
        t("commit.noFiles", "Select files to commit first"),
      );
      return;
    }
    if (!subject.trim()) {
      notify.warning(
        t("commit.noSubject", "Write a commit message first"),
      );
      return;
    }
    setCommitting(true);
    try {
      if (!isGitRepo) {
        console.log("[GitPilot FE] ⚡ Initializing Git Repository before commit...");
        await ipc.repos.init(repo.path);
        setIsGitRepo(true);
        onGitRepoStatusChange?.(true);
      }

      // Just-in-time stage: every checked file goes into the index for
      // this commit using smart path compression.
      const totalEntries = status?.entries.length ?? 0;
      const isAllSelected = checked.size > 0 && checked.size === totalEntries;
      const checkedPaths = Array.from(checked);

      let toStage: string[] = [];
      if (isAllSelected) {
        toStage = ["*"];
      } else if (checkedPaths.length > 0) {
        const checkedEntries = status?.entries.filter((e) => checked.has(e.path)) ?? [];
        const otherEntries = status?.entries.filter((e) => !checked.has(e.path)) ?? [];
        toStage = compressSectionPaths(checkedEntries, otherEntries);
      }

      if (toStage.length > 0) {
        console.log("[GitPilot FE] ⚡ Just-in-time Staging checked files before commit:", toStage);
        try {
          await ipc.repos.stage(repo.path, toStage);
        } catch (e) {
          notify.error(e);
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
          t(
            "commit.noAuthorInline",
            "No git author configured. Set one with `git config user.name/email` or in Settings.",
          ),
        );
        setCommitting(false);
        return;
      }

      console.group("[GitPilot FE] 🚀 Commit Action");
      console.log("Author:", author.name, `<${author.email}>`);
      console.log("Message:", fullMessage);

      const tStart = performance.now();
      const sha = await ipc.repos.commit({
        repo_path: repo.path,
        message: fullMessage,
        author_name: author.name,
        author_email: author.email,
      });
      const commitMs = Math.round(performance.now() - tStart);

      // Reset form & clear saved draft for this repo.
      commitDraftsByRepo.delete(repo.path);
      setSubjectState("");
      setBodyState("");
      setShowBodyState(false);
      setChecked(new Set());
      queueMicrotask(() => {
        if (subjectRef.current) autoResize(subjectRef.current);
        if (bodyRef.current) autoResize(bodyRef.current);
      });

      console.log(`[GitPilot FE] ✅ Commit created ${sha.slice(0, 7)} in ${commitMs}ms`);
      console.groupEnd();

      onCommitted?.(sha);
      notify.success(
        t("commit.committedSuccess", "Committed {{sha}}", { sha: sha.slice(0, 7) }) + ` (⚡ ${commitMs}ms)`
      );
      // Focus back to subject for rapid follow-up commits.
      subjectRef.current?.focus();
    } catch (e) {
      console.error("[GitPilot FE] ❌ Commit Error:", e);
      console.groupEnd();
      notify.error(e);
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
    <div className="flex h-full min-h-0 min-w-0 w-full flex-col">
      <header className="flex flex-col gap-2 border-b px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="truncate text-sm font-semibold">{repo.name}</h2>
              {!isGitRepo && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 shrink-0">
                  <span className="size-1.5 rounded-full bg-amber-500" />
                  {t("init.notRepoBadge", "Not a Git Repo")}
                </span>
              )}
            </div>
            <AdaptiveToolbar className="mt-0.5 text-xs text-muted-foreground" justify="start">
              {(compact) => <>
              {isGitRepo ? (
                <>
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-emerald-500" title={`${stagedCount} ${t("common.staged", "staged")}`}>
                    {compact && <CheckCircle className="size-3 shrink-0" />}
                    {stagedCount}{!compact && <> {t("common.staged", "staged")}</>}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-amber-500" title={`${status?.unstaged_count ?? 0} ${t("common.unstaged", "unstaged")}`}>
                    {compact && <Circle className="size-3 shrink-0" />}
                    {status?.unstaged_count ?? 0}{!compact && <> {t("common.unstaged", "unstaged")}</>}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-violet-500" title={`${status?.untracked_count ?? 0} ${t("common.untracked", "untracked")}`}>
                    {compact && <FileQuestion className="size-3 shrink-0" />}
                    {status?.untracked_count ?? 0}{!compact && <> {t("common.untracked", "untracked")}</>}
                  </span>
                </>
              ) : browseUninitialized ? (
                <span className="text-violet-500 font-medium font-mono text-[11px]">
                  {status?.entries.length ?? 0} {t("common.untracked", "untracked files")}
                </span>
              ) : (
                <span className="text-amber-600 dark:text-amber-400 font-medium text-[11px]">
                  {t("init.notRepo", "Not a Git Repository")}
                </span>
              )}
              </>}
            </AdaptiveToolbar>
          </div>
          <button
            onClick={() => void refresh()}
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

      {/* Identity form dialog (for adding new curated identity). */}
      <GitIdentityFormDialog
        open={identityFormOpen}
        onClose={() => setIdentityFormOpen(false)}
      />

      {!isGitRepo && !browseUninitialized ? (
        <div className="flex flex-1 min-h-0 flex-col items-center justify-center p-6 text-center select-none">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-500 mb-3.5 shadow-xs">
            <FolderPlus className="size-6" />
          </div>
          <h3 className="text-sm font-semibold text-foreground">
            {t("init.notRepo", "Not a Git Repository")}
          </h3>
          <p className="mt-1.5 max-w-[260px] text-xs leading-relaxed text-muted-foreground">
            {t(
              "init.classicDesc",
              "This folder is not tracked by Git yet. Initialize a repository to start tracking changes and making commits.",
            )}
          </p>
          <div className="mt-5 flex flex-col items-center gap-2 w-full max-w-[240px]">
            <button
              type="button"
              onClick={handleInitGit}
              disabled={initting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground shadow-xs hover:bg-primary/90 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {initting ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <FolderPlus className="size-3.5" />
              )}
              <span>
                {initting
                  ? t("init.loading", "Initializing…")
                  : t("init.button", "Initialize Git Repository")}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setBrowseUninitialized(true)}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-border/70 bg-muted/30 px-3 py-1.5 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
            >
              <Eye className="size-3" />
              <span>
                {t("init.settingTitle", "Preview files in uninitialized folders")}
              </span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Sleek 1-line notification when uninitialized repo */}
          {!isGitRepo && (
            <div className="flex items-center justify-between gap-2 px-3.5 py-1.5 bg-amber-500/8 border-b border-amber-500/20 text-xs select-none">
              <div className="flex items-center gap-1.5 min-w-0 text-amber-700 dark:text-amber-300 text-[11px]">
                <FolderPlus className="size-3.5 shrink-0 text-amber-500" />
                <span className="truncate">{t("init.hintShort", "Initialize Git to start tracking files")}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setBrowseUninitialized(false)}
                  className="text-[10px] text-muted-foreground hover:text-foreground px-1.5 py-0.5 rounded hover:bg-accent/60 transition-colors cursor-pointer"
                  title={t("init.settingHint", "Switch to lightweight Initialize screen")}
                >
                  {t("common.hide", "Hide files")}
                </button>
                <button
                  onClick={handleInitGit}
                  disabled={initting}
                  className="shrink-0 text-[11px] font-medium text-amber-600 dark:text-amber-400 hover:text-amber-700 dark:hover:text-amber-300 hover:underline px-1 transition-colors cursor-pointer"
                >
                  {initting ? t("init.loading", "Initializing…") : t("init.initNow", "Initialize now →")}
                </button>
              </div>
            </div>
          )}

          {/* Inline commit panel */}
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
            <AdaptiveToolbar className="px-3 py-1.5" wrap={false}>
              {(compact) => <>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  onClick={() => {
                    setShowBody((s) => !s);
                    // Focus body shortly after expand.
                    if (!showBody) {
                      setTimeout(() => bodyRef.current?.focus(), 60);
                    }
                  }}
                  className={cn("inline-flex h-6 shrink-0 whitespace-nowrap items-center justify-center rounded text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground", compact ? "w-6" : "gap-1 px-1.5", showBody && "bg-accent text-foreground")}
                  aria-pressed={showBody}
                  aria-label={showBody ? t("commit.hideBody", "Hide description") : t("commit.addBody", "Add description")}
                  title={
                    showBody
                      ? t("commit.hideBody", "Hide description")
                      : t("commit.addBody", "Add description")
                  }
                >
                  <Text className="size-3.5" />
                  {!compact && <span>{showBody ? t("commit.hideBody", "Hide description") : t("commit.addBody", "Add description")}</span>}
                </button>
                <button
                  onClick={() => generateMessage()}
                  disabled={aiBusy || committing}
                  className={cn(
                    "inline-flex h-6 shrink-0 whitespace-nowrap items-center justify-center rounded text-[11px] transition-colors",
                    compact ? "w-6" : "gap-1 px-1.5",
                    aiBusy
                      ? "text-primary"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    aiBusy && "animate-pulse",
                  )}
                  aria-label={t("commit.aiTitle", "Generate commit message from {{count}} file(s)", { count: checkedCount })}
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
                      "size-3.5 shrink-0",
                      aiBusy && "animate-pulse text-primary",
                    )}
                  />
                  {!compact && <span>{aiBusy ? t("commit.aiBusy", "Generating…") : t("commit.aiButtonWithCount", "Generate ({{count}})", { count: checkedCount })}</span>}
                </button>
                {isGitRepo && (
                  <button
                    type="button"
                    onClick={() => useStashStore.getState().setSaveDialogOpen(true, false)}
                    disabled={committing || (status?.entries.length ?? 0) === 0}
                    className={cn("inline-flex h-6 shrink-0 whitespace-nowrap items-center justify-center rounded text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer disabled:opacity-40", compact ? "w-6" : "gap-1 px-1.5")}
                    aria-label={t("toolbar.stash", "Stash changes")}
                    title={t("toolbar.stash", "Stash changes")}
                  >
                    <Archive className="size-3.5" />
                    {!compact && <span>{t("toolbar.stash", "Stash")}</span>}
                  </button>
                )}
              </div>
              <button
                onClick={() => doCommit()}
                disabled={committing}
                className={cn(
                  "ml-auto inline-flex min-w-0 max-w-full shrink whitespace-nowrap items-center gap-1.5 rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground transition-opacity hover:bg-primary/90 disabled:opacity-50 cursor-pointer",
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
                  <Loader2 className="size-3 shrink-0 animate-spin" />
                ) : (
                  <Send className="size-3 shrink-0" />
                )}
                <span className="min-w-0 truncate tabular-nums">{compact ? `(${checkedCount})` : isGitRepo
                  ? t("actions.commitWithCount", "Commit ({{count}})", {
                      count: checkedCount,
                    })
                  : t("init.commitBtn", "Initialize & Commit ({{count}})", {
                      count: checkedCount,
                    })}</span>
              </button>
              </>}
            </AdaptiveToolbar>
          </div>

          {/* File list with checkbox model */}
          <div className="flex-1 min-h-0 flex flex-col p-1">
            {loading && totalChanges === 0 ? (
              <Skeleton />
            ) : totalChanges === 0 ? (
              <div className="flex flex-1 items-center justify-center px-2 text-center text-sm text-muted-foreground">
                {t("empty.noChanges")}
              </div>
            ) : (
              <div className="flex flex-1 min-h-0 flex-col">
                <FileList
                  repoPath={repo?.path ?? ""}
                  grouped={grouped}
                  busyPaths={busyPaths}
                  checked={checked}
                  setChecked={setChecked}
                  selectedFile={selectedFile}
                  onSelectFile={(p, status) => {
                    setSelectedFile(p);
                    if (status === "staged") {
                      onDiffTargetChange?.("index_vs_head");
                    } else if (status) {
                      onDiffTargetChange?.("working_tree_vs_index");
                    }
                    onFileSelect?.(p);
                  }}
                  onStagePaths={handleStagePaths}
                  onUnstagePaths={handleUnstagePaths}
                  onDiscardPaths={handleDiscardPaths}
                  onDeletePaths={handleDeletePaths}
                  onIgnore={handleIgnore}
                  onReveal={handleReveal}
                  onOpenInEditor={handleOpenEditor}
                  t={t}
                />
              </div>
            )}
          </div>
        </>
      )}

      {/* Discard / Rollback Confirmation Modal */}
      {discardTarget && (
        <DiscardConfirmDialog
          open={Boolean(discardTarget)}
          paths={discardTarget.paths}
          isStaged={discardTarget.isStaged}
          onConfirm={confirmDiscard}
          onClose={() => setDiscardTarget(null)}
          t={t}
        />
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <DeleteConfirmDialog
          open={Boolean(deleteTarget)}
          paths={deleteTarget.paths}
          onConfirm={confirmDelete}
          onClose={() => setDeleteTarget(null)}
          t={t}
        />
      )}
    </div>
  );
}



function TreeRow({
  node,
  depth = 0,
  busyPaths,
  checked,
  selectedFile,
  collapsedFolders,
  onToggleFolder,
  onToggleCheckPaths,
  onSelectFile,
  onStagePaths,
  onUnstagePaths,
  onDiscardPaths,
  onContextMenu,
  otherSectionsEntries,
  t,
}: {
  node: CompactTreeNode;
  depth?: number;
  busyPaths: Set<string>;
  checked: Set<string>;
  selectedFile: string | null;
  collapsedFolders: Record<string, boolean>;
  onToggleFolder: (path: string) => void;
  onToggleCheckPaths: (paths: string[], check: boolean) => void;
  onSelectFile: (path: string | null, status?: ipc.FileStatus) => void;
  onStagePaths?: (paths: string[]) => void;
  onUnstagePaths?: (paths: string[]) => void;
  onDiscardPaths?: (paths: string[], isStaged?: boolean) => void;
  onContextMenu?: (e: React.MouseEvent, state: ContextMenuState) => void;
  otherSectionsEntries?: ipc.StatusEntry[];
  t: ReturnType<typeof useTranslation>["t"];
}) {
  const [childLimit, setChildLimit] = useState<number>(50);

  if (!node.isFolder && node.entry) {
    return (
      <Row
        entry={node.entry}
        busy={busyPaths.has(node.entry.path)}
        checked={checked.has(node.entry.path)}
        selected={selectedFile === node.entry.path}
        onToggleCheck={(v) => onToggleCheckPaths([node.entry!.path], v)}
        onSelect={() => onSelectFile(selectedFile === node.entry!.path ? null : node.entry!.path, node.entry!.status)}
        onStage={onStagePaths ? () => onStagePaths([node.entry!.path]) : undefined}
        onUnstage={onUnstagePaths ? () => onUnstagePaths([node.entry!.path]) : undefined}
        onDiscard={onDiscardPaths ? () => onDiscardPaths([node.entry!.path], node.entry!.status === "staged") : undefined}
        onContextMenu={(e) =>
          onContextMenu?.(e, {
            x: e.clientX,
            y: e.clientY,
            type: "file",
            path: node.entry!.path,
            paths: [node.entry!.path],
            isStaged: node.entry!.status === "staged",
            status: node.entry!.status,
          })
        }
        indent={depth * 12}
        showChevronPlaceholder={true}
        hideDirPath={true}
      />
    );
  }

  const isCollapsed = Boolean(collapsedFolders[node.path]);
  const allChecked =
    checked.size > 0 &&
    node.allPaths.length > 0 &&
    node.allPaths.every((p) => checked.has(p));
  const someChecked =
    checked.size > 0 && node.allPaths.some((p) => checked.has(p));

  const isFolderBusy =
    busyPaths.size > 0 && node.allPaths.some((p) => busyPaths.has(p));
  const folderBusyCount = isFolderBusy
    ? node.allPaths.filter((p) => busyPaths.has(p)).length
    : 0;

  const childrenToDisplay = node.children.slice(0, childLimit);

  const targetPaths = getSmartFolderPaths(node.path, node.allPaths, otherSectionsEntries ?? []);

  return (
    <div className="flex flex-col">
      <div
        style={{ paddingLeft: `${depth * 12 + 8}px` }}
        className="group relative flex cursor-pointer items-center gap-1.5 rounded-md py-1 pr-2 text-xs hover:bg-accent/40 transition-colors overflow-hidden"
        onClick={() => onToggleFolder(node.path)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onContextMenu?.(e, {
            x: e.clientX,
            y: e.clientY,
            type: "folder",
            path: node.path,
            paths: node.allPaths,
            isStaged: false,
          });
        }}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFolder(node.path);
          }}
          className="flex size-4 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
        >
          <ChevronRight className={cn("size-3 transition-transform", !isCollapsed && "rotate-90")} />
        </button>

        <div
          role="checkbox"
          aria-checked={allChecked ? true : someChecked ? "mixed" : false}
          onClick={(e) => {
            e.stopPropagation();
            onToggleCheckPaths(node.allPaths, !allChecked);
          }}
          className={cn(
            "flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors",
            allChecked
              ? "border-primary bg-primary text-primary-foreground"
              : someChecked
                ? "border-primary/60 bg-primary/20 text-primary"
                : "border-muted-foreground/40 hover:border-muted-foreground",
          )}
        >
          {allChecked && <CheckCircle className="size-2.5" />}
          {!allChecked && someChecked && <span className="size-1.5 rounded-sm bg-primary" />}
        </div>

        {isCollapsed ? (
          <Folder className="size-3.5 text-amber-500/80 shrink-0" />
        ) : (
          <FolderOpen className="size-3.5 text-amber-500 shrink-0" />
        )}
        <span className="font-mono text-xs font-medium truncate flex-1 text-foreground/90 pr-8 group-hover:pr-[120px] transition-[padding] duration-150">
          {node.name}
        </span>

        {/* Right controls: Hover action buttons + Folder count badge */}
        <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5 pointer-events-none">
          {/* Hover Quick Action Buttons */}
          <div className="opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto flex items-center gap-0.5 transition-opacity duration-150">
            {onUnstagePaths && (
              <button
                type="button"
                disabled={isFolderBusy}
                onClick={(e) => {
                  e.stopPropagation();
                  onUnstagePaths(targetPaths);
                }}
                className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-all disabled:opacity-100 cursor-pointer"
                title={t("actions.unstageAll", "Unstage folder")}
              >
                {isFolderBusy ? (
                  <Loader2 className="size-2.5 animate-spin text-primary" />
                ) : (
                  <Minus className="size-2.5" />
                )}
              </button>
            )}
            {onStagePaths && (
              <button
                type="button"
                disabled={isFolderBusy}
                onClick={(e) => {
                  e.stopPropagation();
                  onStagePaths(targetPaths);
                }}
                className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-all disabled:opacity-100 cursor-pointer"
                title={t("actions.stageAll", "Stage folder")}
              >
                {isFolderBusy ? (
                  <Loader2 className="size-2.5 animate-spin text-primary" />
                ) : (
                  <Plus className="size-2.5" />
                )}
              </button>
            )}
            {onDiscardPaths && (
              <button
                type="button"
                disabled={isFolderBusy}
                onClick={(e) => {
                  e.stopPropagation();
                  onDiscardPaths(node.allPaths);
                }}
                className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-amber-500 transition-all disabled:opacity-100 cursor-pointer"
                title={t("changes.rollback", "Rollback Changes...")}
              >
                <Undo2 className="size-2.5" />
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onContextMenu?.(e, {
                  x: e.clientX,
                  y: e.clientY,
                  type: "folder",
                  path: node.path,
                  paths: node.allPaths,
                  isStaged: false,
                });
              }}
              className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-all cursor-pointer"
              title={t("actions.moreActions", "More actions")}
              aria-label={t("actions.moreActions", "More actions")}
            >
              <MoreHorizontal className="size-2.5" />
            </button>
          </div>

          {/* Folder item count badge (always visible at right edge) */}
          {isFolderBusy ? (
            <span className="flex items-center gap-1 text-[10px] text-primary font-mono bg-primary/15 px-1.5 py-0.5 rounded animate-pulse shrink-0 pointer-events-auto">
              <Loader2 className="size-2.5 animate-spin" />
              {folderBusyCount}/{node.allPaths.length}
            </span>
          ) : (
            <span className="text-[10px] text-muted-foreground font-mono bg-muted/60 px-1 rounded shrink-0 pointer-events-auto">
              {node.allPaths.length}
            </span>
          )}
        </div>
      </div>

      {!isCollapsed && (
        <div className="flex flex-col">
          {childrenToDisplay.map((child) => (
            <TreeRow
              key={child.id}
              node={child}
              depth={depth + 1}
              busyPaths={busyPaths}
              checked={checked}
              selectedFile={selectedFile}
              collapsedFolders={collapsedFolders}
              onToggleFolder={onToggleFolder}
              onToggleCheckPaths={onToggleCheckPaths}
              onSelectFile={onSelectFile}
              onStagePaths={onStagePaths}
              onUnstagePaths={onUnstagePaths}
              onDiscardPaths={onDiscardPaths}
              onContextMenu={onContextMenu}
              otherSectionsEntries={otherSectionsEntries}
              t={t}
            />
          ))}

          <TreePaginationFooter
            totalCount={node.children.length}
            displayedCount={childrenToDisplay.length}
            depth={depth}
            onLoadMore={() => setChildLimit((c) => c + 100)}
            onLoadAll={() => setChildLimit(node.children.length)}
            onCollapse={() => setChildLimit(50)}
            t={t}
          />
        </div>
      )}
    </div>
  );
}

const SECTION_ORDER: ipc.FileStatus[] = [
  "conflicted",
  "staged",
  "unstaged",
  "untracked",
];

function FileList({
  repoPath,
  grouped,
  busyPaths,
  checked,
  selectedFile,
  setChecked,
  onSelectFile,
  onStagePaths,
  onUnstagePaths,
  onDiscardPaths,
  onDeletePaths,
  onIgnore,
  onReveal,
  onOpenInEditor,
  t,
}: {
  repoPath: string;
  grouped: Record<ipc.FileStatus, ipc.StatusEntry[]>;
  busyPaths: Set<string>;
  checked: Set<string>;
  selectedFile: string | null;
  setChecked: React.Dispatch<React.SetStateAction<Set<string>>>;
  onSelectFile: (path: string | null, status?: ipc.FileStatus) => void;
  onStagePaths?: (paths: string[]) => void;
  onUnstagePaths?: (paths: string[]) => void;
  onDiscardPaths?: (paths: string[], isStaged?: boolean) => void;
  onDeletePaths?: (paths: string[]) => void;
  onIgnore?: (pattern: string) => void;
  onReveal?: (relPath?: string) => void;
  onOpenInEditor?: (relPath: string) => void;
  t: ReturnType<typeof useTranslation>["t"];
}) {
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

  const viewMode = useSettingsStore((s) => s.changesViewMode);
  const toggleViewMode = useSettingsStore((s) => s.setChangesViewMode);

  const [filterQuery, setFilterQuery] = useState("");
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [limitCount, setLimitCount] = useState<number>(100);
  const [treeRootLimits, setTreeRootLimits] = useState<Record<ipc.FileStatus, number>>({
    conflicted: 50,
    staged: 50,
    unstaged: 50,
    untracked: 50,
  });
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const allPaths = useMemo(
    () => SECTION_ORDER.flatMap((k) => grouped[k].map((e) => e.path)),
    [grouped],
  );

  const allChecked =
    allPaths.length > 0 &&
    checked.size >= allPaths.length &&
    allPaths.every((p) => checked.has(p));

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
    const paths = filteredGrouped[kind].map((e) => e.path);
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

  const toggleCheckPaths = (paths: string[], check: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev);
      for (const p of paths) {
        if (check) next.add(p);
        else next.delete(p);
      }
      return next;
    });
  };

  // Quick Filter
  const queryLower = filterQuery.trim().toLowerCase();
  const filteredGrouped = useMemo(() => {
    if (!queryLower) return grouped;
    const result: Record<ipc.FileStatus, ipc.StatusEntry[]> = {
      conflicted: [],
      staged: [],
      unstaged: [],
      untracked: [],
    };
    for (const kind of SECTION_ORDER) {
      result[kind] = grouped[kind].filter((entry) =>
        entry.path.toLowerCase().includes(queryLower),
      );
    }
    return result;
  }, [grouped, queryLower]);

  const totalFilteredCount = useMemo(
    () => SECTION_ORDER.reduce((sum, kind) => sum + filteredGrouped[kind].length, 0),
    [filteredGrouped],
  );

  const treesByKind = useMemo(() => {
    if (viewMode !== "tree") return {} as Record<ipc.FileStatus, CompactTreeNode[]>;
    const result: Record<ipc.FileStatus, CompactTreeNode[]> = {
      conflicted: [],
      staged: [],
      unstaged: [],
      untracked: [],
    };
    for (const kind of SECTION_ORDER) {
      result[kind] = buildCompactTree(filteredGrouped[kind]);
    }
    return result;
  }, [filteredGrouped, viewMode]);

  // Auto-collapse folders when opening a large repository in Tree View (> 200 files)
  // so deeply nested trees do not mount thousands of DOM nodes simultaneously.
  const prevTreeRepoRef = useRef<string>("");
  useEffect(() => {
    if (viewMode !== "tree") return;
    if (prevTreeRepoRef.current === repoPath) return;
    prevTreeRepoRef.current = repoPath;
    if (totalFilteredCount > 200) {
      const collapsedMap: Record<string, boolean> = {};
      for (const kind of SECTION_ORDER) {
        Object.assign(collapsedMap, collectFolderPaths(treesByKind[kind] ?? []));
      }
      setCollapsedFolders(collapsedMap);
    } else {
      setCollapsedFolders({});
    }
  }, [repoPath, viewMode, totalFilteredCount, treesByKind]);

  return (
    <div
      className="flex flex-1 min-h-0 min-w-0 flex-col gap-1 relative"
      onClick={() => {
        if (contextMenu) setContextMenu(null);
      }}
    >
      {/* Master header + view mode controls */}
      <AdaptiveToolbar className="sticky top-0 z-10 border-b border-border/40 bg-background px-2 py-1.5 text-[11px] text-muted-foreground">
        {(compact) => <>
        <div className="flex shrink-0 items-center gap-1.5">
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
          <span className="whitespace-nowrap tabular-nums font-mono text-[11px]" title={t("common.selected", "selected")} aria-label={`${checked.size} / ${allPaths.length} ${t("common.selected", "selected")}`}>
            {checked.size} / {allPaths.length}
            {!compact && <> {t("common.selected", "selected")}</>}
          </span>
          {checked.size > 0 && (
            <button
              onClick={() => useStashStore.getState().setSaveDialogOpen(true, false, Array.from(checked))}
              className={cn("inline-flex h-6 shrink-0 whitespace-nowrap items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-sky-400 transition-colors", compact ? "w-6" : "gap-1 px-1.5")}
              aria-label={t("stash.stashSelected", "Stash selected files")}
              title={t("stash.stashSelected", "Stash selected files")}
            >
              <Archive className="size-3.5 text-sky-400" />
              {!compact && <span>{t("stash.stashSelectedBtn", "Stash ({{count}})", { count: checked.size })}</span>}
            </button>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {/* View mode toggle */}
          <div className="flex shrink-0 items-center rounded border border-border/60 bg-muted/40 p-0.5">
            <button
              onClick={() => toggleViewMode("list")}
              className={cn(
                "rounded px-1.5 py-0.5 transition-colors",
                viewMode === "list"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
              title={t("changes.listView", "View as list")}
            >
              <List className="size-3.5" />
            </button>
            <button
              onClick={() => toggleViewMode("tree")}
              className={cn(
                "rounded px-1.5 py-0.5 transition-colors",
                viewMode === "tree"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
              title={t("changes.treeView", "View as tree")}
            >
              <FolderTree className="size-3.5" />
            </button>
          </div>

          <button
            onClick={() => {
              setCollapsed((p) =>
                Object.fromEntries(Object.keys(p).map((k) => [k, false])) as Record<ipc.FileStatus, boolean>,
              );
              if (viewMode === "tree") {
                setCollapsedFolders({});
              }
            }}
            className={cn("inline-flex h-6 shrink-0 whitespace-nowrap items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground", compact ? "w-6" : "gap-1 px-1.5")}
            title={t("common.expandAll", "Expand all")}
            aria-label={t("common.expandAll", "Expand all")}
          >
            <ChevronsUpDown className="size-3.5" />
            {!compact && <span>{t("common.expandAll", "Expand all")}</span>}
          </button>
          <button
            onClick={() => {
              if (viewMode === "tree") {
                const allFolders: Record<string, boolean> = {};
                for (const kind of SECTION_ORDER) {
                  Object.assign(allFolders, collectFolderPaths(treesByKind[kind] ?? []));
                }
                setCollapsedFolders(allFolders);
              } else {
                setCollapsed((p) =>
                  Object.fromEntries(Object.keys(p).map((k) => [k, true])) as Record<ipc.FileStatus, boolean>,
                );
              }
            }}
            className={cn("inline-flex h-6 shrink-0 whitespace-nowrap items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground", compact ? "w-6" : "gap-1 px-1.5")}
            title={t("common.collapseAll", "Collapse all")}
            aria-label={t("common.collapseAll", "Collapse all")}
          >
            <ChevronsDownUp className="size-3.5" />
            {!compact && <span>{t("common.collapseAll", "Collapse all")}</span>}
          </button>
        </div>
        </>}
      </AdaptiveToolbar>

      {/* Quick Search & Filter bar */}
      <div className="px-2 pt-1">
        <div className="relative flex items-center">
          <Search className="absolute left-2.5 size-3 text-muted-foreground/60 pointer-events-none" />
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => {
              setFilterQuery(e.target.value);
              setLimitCount(100);
            }}
            placeholder={t("changes.searchPlaceholder", "Search files (.tsx, src/)...")}
            className="w-full rounded-md border border-input/60 bg-muted/20 pl-7 pr-7 py-1 font-mono text-xs outline-none ring-ring focus:ring-1 focus:bg-background transition-colors placeholder:text-muted-foreground/60"
          />
          {filterQuery && (
            <button
              onClick={() => setFilterQuery("")}
              className="absolute right-2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          )}
        </div>
        {filterQuery && (
          <div className="mt-1 text-[10px] text-muted-foreground font-mono px-1">
            {t("changes.showingFiltered", "Showing {{count}} of {{total}} files", {
              count: totalFilteredCount,
              total: allPaths.length,
            })}
          </div>
        )}
      </div>

      {/* Grouped File List / Tree List */}
      <div className="flex-1 overflow-y-auto scrollbar-thin">
        <div className="flex flex-col gap-0.5">
          {SECTION_ORDER.flatMap((kind) => {
            const items = filteredGrouped[kind];
            if (items.length === 0) return [];
            const allInSection =
              checked.size > 0 && items.every((it) => checked.has(it.path));
            const someInSection =
              checked.size > 0 && items.some((it) => checked.has(it.path));

            const isSectionBusy =
              busyPaths.size > 0 && items.some((it) => busyPaths.has(it.path));
            const sectionBusyCount = isSectionBusy
              ? items.filter((it) => busyPaths.has(it.path)).length
              : 0;

            const displayedItems = totalFilteredCount > 200 ? items.slice(0, limitCount) : items;
            const otherSectionsEntries = SECTION_ORDER
              .filter((k) => k !== kind)
              .flatMap((k) => grouped[k] ?? []);
            const treeNodes = treesByKind[kind] ?? [];
            const rootLimit = treeRootLimits[kind] ?? 50;
            const displayedTreeNodes = treeNodes.slice(0, rootLimit);

            return [
              <div
                key={`h-${kind}`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setContextMenu({
                    x: e.clientX,
                    y: e.clientY,
                    type: "section",
                    paths: items.map((i) => i.path),
                    isStaged: kind === "staged",
                    status: kind,
                  });
                }}
                className="flex w-full items-center gap-1.5 px-2 pt-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground group select-none"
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
                    aria-label={`${allInSection ? "Deselect" : "Select"} all in ${labels[kind]}`}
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
                {isSectionBusy ? (
                  <span className="flex items-center gap-1 text-[10px] text-primary font-mono bg-primary/15 px-1.5 py-0.5 rounded animate-pulse shrink-0">
                    <Loader2 className="size-2.5 animate-spin" />
                    {sectionBusyCount}/{items.length}
                  </span>
                ) : (
                  <span className="rounded bg-muted px-1 text-[10px] tabular-nums font-mono shrink-0">
                    {items.length}
                  </span>
                )}

                {/* Section Quick Actions */}
                <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 transition-opacity">
                  {kind === "staged" && onUnstagePaths && (
                    <button
                      type="button"
                      disabled={isSectionBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        const isAllStaged = items.length === (grouped.staged?.length ?? 0);
                        const otherEntries = SECTION_ORDER
                          .filter((k) => k !== kind)
                          .flatMap((k) => grouped[k] ?? []);
                        onUnstagePaths(
                          isAllStaged ? ["*"] : compressSectionPaths(items, otherEntries)
                        );
                      }}
                      className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-all disabled:opacity-100"
                      title={t("actions.unstageAll", "Unstage all in section")}
                    >
                      {isSectionBusy ? (
                        <Loader2 className="size-2.5 animate-spin text-primary" />
                      ) : (
                        <Minus className="size-2.5" />
                      )}
                    </button>
                  )}
                  {(kind === "unstaged" || kind === "untracked") && onStagePaths && (
                    <button
                      type="button"
                      disabled={isSectionBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        const totalUnstagedInRepo = (grouped.unstaged?.length ?? 0) + (grouped.untracked?.length ?? 0);
                        const isAllUnstagedInRepo = items.length === totalUnstagedInRepo;
                        const otherEntries = SECTION_ORDER
                          .filter((k) => k !== kind)
                          .flatMap((k) => grouped[k] ?? []);
                        onStagePaths(
                          isAllUnstagedInRepo ? ["*"] : compressSectionPaths(items, otherEntries)
                        );
                      }}
                      className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-all disabled:opacity-100"
                      title={t("actions.stageAll", "Stage all in section")}
                    >
                      {isSectionBusy ? (
                        <Loader2 className="size-2.5 animate-spin text-primary" />
                      ) : (
                        <Plus className="size-2.5" />
                      )}
                    </button>
                  )}
                  {onDiscardPaths && (
                    <button
                      type="button"
                      disabled={isSectionBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDiscardPaths(items.map((i) => i.path), kind === "staged");
                      }}
                      className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-amber-500 transition-all disabled:opacity-100"
                      title={t("changes.discardAllInFolder", "Discard all in section...")}
                    >
                      <Undo2 className="size-2.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setContextMenu({
                        x: e.clientX,
                        y: e.clientY,
                        type: "section",
                        paths: items.map((i) => i.path),
                        isStaged: kind === "staged",
                        status: kind,
                      });
                    }}
                    className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-all"
                    title={t("actions.moreActions", "More actions")}
                    aria-label={t("actions.moreActions", "More actions")}
                  >
                    <MoreHorizontal className="size-2.5" />
                  </button>
                </div>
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
                    {viewMode === "tree" ? (
                      <>
                        {displayedTreeNodes.map((node) => (
                          <TreeRow
                            key={node.id}
                            node={node}
                            depth={1}
                            busyPaths={busyPaths}
                            checked={checked}
                            selectedFile={selectedFile}
                            collapsedFolders={collapsedFolders}
                            onToggleFolder={(path) =>
                              setCollapsedFolders((p) => ({ ...p, [path]: !p[path] }))
                            }
                            onToggleCheckPaths={toggleCheckPaths}
                            onSelectFile={onSelectFile}
                            onStagePaths={onStagePaths}
                            onUnstagePaths={onUnstagePaths}
                            onDiscardPaths={onDiscardPaths}
                            onContextMenu={(_e, st) => setContextMenu(st)}
                            otherSectionsEntries={otherSectionsEntries}
                            t={t}
                          />
                        ))}
                        <TreePaginationFooter
                          totalCount={treeNodes.length}
                          displayedCount={displayedTreeNodes.length}
                          depth={0}
                          defaultLimit={50}
                          step={100}
                          onLoadMore={() =>
                            setTreeRootLimits((p) => ({
                              ...p,
                              [kind]: (p[kind] ?? 50) + 100,
                            }))
                          }
                          onLoadAll={() =>
                            setTreeRootLimits((p) => ({
                              ...p,
                              [kind]: treeNodes.length,
                            }))
                          }
                          onCollapse={() =>
                            setTreeRootLimits((p) => ({
                              ...p,
                              [kind]: 50,
                            }))
                          }
                          t={t}
                        />
                      </>
                    ) : (
                      displayedItems.map((entry) => (
                        <Row
                          key={entry.path}
                          entry={entry}
                          busy={busyPaths.has(entry.path)}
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
                              entry.status,
                            )
                          }
                          onStage={() => onStagePaths?.([entry.path])}
                          onUnstage={() => onUnstagePaths?.([entry.path])}
                          onDiscard={() => onDiscardPaths?.([entry.path], entry.status === "staged")}
                          onContextMenu={(e) =>
                            setContextMenu({
                              x: e.clientX,
                              y: e.clientY,
                              type: "file",
                              path: entry.path,
                              paths: [entry.path],
                              isStaged: entry.status === "staged",
                              status: entry.status,
                            })
                          }
                        />
                      ))
                    )}

                    {viewMode === "list" && totalFilteredCount > 200 && limitCount < items.length && (
                      <div className="flex items-center justify-between px-3 py-2 text-xs text-muted-foreground bg-muted/20 border-t my-1">
                        <span>
                          {t("changes.showingFiltered", "Showing {{count}} of {{total}} files", {
                            count: displayedItems.length,
                            total: items.length,
                          })}
                        </span>
                        <div className="flex gap-2">
                          <button
                            onClick={() => setLimitCount((c) => c + 100)}
                            className="text-primary hover:underline font-medium"
                          >
                            {t("changes.showMore", "Show {{count}} more...", { count: 100 })}
                          </button>
                          <button
                            onClick={() => setLimitCount(items.length)}
                            className="text-primary hover:underline font-medium"
                          >
                            {t("changes.showAll", "Show all {{count}} files", { count: items.length })}
                          </button>
                        </div>
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>,
            ];
          })}
        </div>
      </div>

      {/* Floating IntelliJ-Style Context Menu */}
      {contextMenu && (
        <ContextMenu
          menu={contextMenu}
          repoPath={repoPath}
          onClose={() => setContextMenu(null)}
          onSelectFile={(p, status) => onSelectFile(p, status)}
          onStagePaths={onStagePaths}
          onUnstagePaths={onUnstagePaths}
          onDiscardPaths={onDiscardPaths}
          onDeletePaths={onDeletePaths}
          onStashPaths={(paths) => useStashStore.getState().setSaveDialogOpen(true, false, paths)}
          onIgnore={onIgnore}
          onReveal={onReveal}
          onOpenInEditor={onOpenInEditor}
          t={t}
        />
      )}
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
  onDiscard,
  onContextMenu,
  indent,
  showChevronPlaceholder = false,
  hideDirPath = false,
}: {
  entry: ipc.StatusEntry;
  busy: boolean;
  checked: boolean;
  selected: boolean;
  onToggleCheck: (v: boolean) => void;
  onSelect: () => void;
  onStage?: () => void;
  onUnstage?: () => void;
  onDiscard?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  indent?: number;
  showChevronPlaceholder?: boolean;
  hideDirPath?: boolean;
}) {
  const { t } = useTranslation();
  const Icon = STATUS_ICON[entry.status];
  const fileName = getFileName(entry.path);
  const dirPath = getDirName(entry.path);

  const isDeleted = entry.change_type === "deleted";
  const badge = getStatusBadge(entry);

  return (
    <div
      onClick={onSelect}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu?.(e);
      }}
      style={{ paddingLeft: indent !== undefined ? `${indent + 8}px` : undefined }}
      className={cn(
        "@container/file-row group flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md py-1 pr-2 text-sm transition-colors relative select-none overflow-hidden",
        indent === undefined && "pl-[42px]",
        selected
          ? "bg-primary/15 ring-1 ring-primary/40"
          : checked
            ? "bg-accent/70"
            : "hover:bg-accent/40",
      )}
    >
      {/* Chevron spacer to align checkboxes vertically with folder rows in Tree View */}
      {showChevronPlaceholder && (
        <span className="size-4 shrink-0" aria-hidden="true" />
      )}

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
          "flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors",
          checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-muted-foreground/40 hover:border-muted-foreground",
        )}
      >
        {checked && <CheckCircle className="size-2.5" />}
      </div>

      {/* Status icon */}
      {busy ? (
        <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
      ) : (
        <Icon className={cn("size-3.5 shrink-0", STATUS_COLOR[entry.status])} />
      )}

      {/* File glyph + filename & directory path */}
      <FileGlyph path={entry.path} />
      <div
        className="flex flex-1 items-baseline gap-1.5 min-w-0 overflow-hidden text-xs"
        title={entry.path}
      >
        <span
          className={cn(
            "min-w-0 max-w-full shrink-0 font-mono font-medium truncate",
            isDeleted && "line-through opacity-70",
            selected ? "text-foreground font-semibold" : !checked && "text-muted-foreground/80",
          )}
        >
          {fileName}
        </span>
        {!hideDirPath && dirPath && (
          <span className="truncate font-mono text-[11px] text-muted-foreground/60 font-normal">
            {dirPath}
          </span>
        )}
      </div>

      {/* Right controls: Hover action buttons + Status badge */}
      <div className="ml-auto flex h-4 shrink-0 items-center gap-1.5">
        {/* Hover Quick Action Buttons (Stage/Unstage, Rollback/Discard, More) */}
        <div className="hidden items-center gap-0.5 group-hover:flex group-focus-within:flex">
          {entry.status === "staged" && onUnstage && (
            <button
              type="button"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                onUnstage();
              }}
              className="hidden @[200px]/file-row:flex size-5 shrink-0 items-center justify-center rounded border border-border bg-background hover:bg-accent hover:text-foreground text-muted-foreground transition-all cursor-pointer"
              title={t("actions.unstage", "Unstage file")}
            >
              {busy ? (
                <Loader2 className="size-3 animate-spin text-primary" />
              ) : (
                <Minus className="size-3" />
              )}
            </button>
          )}

          {(entry.status === "unstaged" || entry.status === "untracked") && onStage && (
            <button
              type="button"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                onStage();
              }}
              className="hidden @[200px]/file-row:flex size-5 shrink-0 items-center justify-center rounded border border-border bg-background hover:bg-accent hover:text-foreground text-muted-foreground transition-all cursor-pointer"
              title={t("actions.stage", "Stage file")}
            >
              {busy ? (
                <Loader2 className="size-3 animate-spin text-primary" />
              ) : (
                <Plus className="size-3" />
              )}
            </button>
          )}

          {onDiscard && (
            <button
              type="button"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                onDiscard();
              }}
              className="hidden @[200px]/file-row:flex size-5 shrink-0 items-center justify-center rounded border border-border bg-background hover:bg-accent hover:text-amber-500 text-muted-foreground transition-all cursor-pointer"
              title={t("changes.rollback", "Rollback Changes...")}
            >
              <Undo2 className="size-3" />
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onContextMenu?.(e);
            }}
            className="flex size-5 shrink-0 items-center justify-center rounded border border-border bg-background hover:bg-accent hover:text-foreground text-muted-foreground transition-all cursor-pointer"
            title={t("actions.moreActions", "More actions")}
            aria-label={t("actions.moreActions", "More actions")}
          >
            <MoreHorizontal className="size-3" />
          </button>
        </div>

        {/* Subtle status badge (always visible at right edge) */}
        <span
          className={cn(
            "w-4 text-center shrink-0 font-mono text-xs select-none pointer-events-auto",
            badge.className,
          )}
          title={badge.tooltip}
        >
          {badge.letter}
        </span>
      </div>
    </div>
  );
}

// ----- Context Menu & Confirmation Dialogs -----

interface ContextMenuState {
  x: number;
  y: number;
  type: "file" | "folder" | "section";
  path?: string;
  paths: string[];
  isStaged: boolean;
  status?: ipc.FileStatus;
}

function ContextMenu({
  menu,
  repoPath,
  onClose,
  onSelectFile,
  onStagePaths,
  onUnstagePaths,
  onDiscardPaths,
  onDeletePaths,
  onStashPaths,
  onIgnore,
  onReveal,
  onOpenInEditor,
  t,
}: {
  menu: ContextMenuState;
  repoPath: string;
  onClose: () => void;
  onSelectFile: (path: string, status?: ipc.FileStatus) => void;
  onStagePaths?: (paths: string[]) => void;
  onUnstagePaths?: (paths: string[]) => void;
  onDiscardPaths?: (paths: string[], isStaged?: boolean) => void;
  onDeletePaths?: (paths: string[]) => void;
  onStashPaths?: (paths: string[]) => void;
  onIgnore?: (pattern: string) => void;
  onReveal?: (relPath?: string) => void;
  onOpenInEditor?: (relPath: string) => void;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [showIgnoreSubmenu, setShowIgnoreSubmenu] = useState(false);

  // Position clamping so menu doesn't overflow window edges
  const [pos, setPos] = useState({ top: menu.y, left: menu.x });
  useEffect(() => {
    if (!menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const winWidth = window.innerWidth;
    const winHeight = window.innerHeight;

    let left = menu.x;
    let top = menu.y;

    if (left + rect.width > winWidth - 10) {
      left = Math.max(10, winWidth - rect.width - 10);
    }
    if (top + rect.height > winHeight - 10) {
      top = Math.max(10, winHeight - rect.height - 10);
    }

    setPos({ top, left });
  }, [menu.x, menu.y]);

  // Close on Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const filePath = menu.path ?? menu.paths[0] ?? "";
  const fileName = getFileName(filePath);
  const ext = getFileExt(filePath);
  const dirPath = getDirName(filePath);

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    notify.success(t("common.copiedLabel", "{{label}} copied", { label }));
    onClose();
  };

  return (
    <div
      ref={menuRef}
      style={{ top: `${pos.top}px`, left: `${pos.left}px` }}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-50 min-w-[210px] rounded-lg border border-border/80 bg-popover/95 p-1 text-xs text-popover-foreground shadow-xl backdrop-blur-md animate-in fade-in zoom-in-95 duration-100 select-none"
    >
      {/* Show Diff */}
      {menu.type === "file" && filePath && (
        <button
          type="button"
          onClick={() => {
            onSelectFile(filePath, menu.isStaged ? "staged" : menu.status ?? "unstaged");
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground transition-colors"
        >
          <Eye className="size-3.5 text-sky-500" />
          <span>{t("changes.showDiff", "Show Diff")}</span>
        </button>
      )}

      {/* Stage / Unstage */}
      {menu.isStaged ? (
        <button
          type="button"
          onClick={() => {
            onUnstagePaths?.(menu.paths);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground transition-colors"
        >
          <Minus className="size-3.5 text-amber-500" />
          <span>{t("actions.unstage", "Unstage")}</span>
          <span className="ml-auto text-[10px] text-muted-foreground">-</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => {
            onStagePaths?.(menu.paths);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground transition-colors"
        >
          <Plus className="size-3.5 text-emerald-500" />
          <span>{t("actions.stage", "Stage")}</span>
          <span className="ml-auto text-[10px] text-muted-foreground">+</span>
        </button>
      )}

      {/* Rollback / Discard Changes */}
      <button
        type="button"
        onClick={() => {
          onDiscardPaths?.(menu.paths, menu.isStaged);
          onClose();
        }}
        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-amber-500 transition-colors"
      >
        <Undo2 className="size-3.5 text-amber-500" />
        <span>{t("changes.rollback", "Rollback Changes...")}</span>
        <span className="ml-auto text-[10px] text-muted-foreground font-mono">⌘Z</span>
      </button>

      {/* Stash File(s) */}
      <button
        type="button"
        onClick={() => {
          onStashPaths?.(menu.paths);
          onClose();
        }}
        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-sky-400 transition-colors"
      >
        <Archive className="size-3.5 text-sky-400" />
        <span>
          {menu.paths.length > 1
            ? t("stash.stashSelectedCount", "Stash {{count}} files...", { count: menu.paths.length })
            : t("stash.stashThisFile", "Stash this file...")}
        </span>
      </button>

      <div className="my-1 border-t border-border/60" />

      {/* Reveal in Explorer */}
      <button
        type="button"
        onClick={() => {
          onReveal?.(menu.path);
          onClose();
        }}
        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground transition-colors"
      >
        <FolderSymlink className="size-3.5 text-blue-500" />
        <span>{t("changes.revealInExplorer", "Reveal in File Explorer")}</span>
      </button>

      {/* Open in Editor */}
      {menu.type === "file" && filePath && (
        <button
          type="button"
          onClick={() => {
            onOpenInEditor?.(filePath);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground transition-colors"
        >
          <ExternalLink className="size-3.5 text-primary" />
          <span>{t("changes.openInEditor", "Open in System Editor")}</span>
        </button>
      )}

      <div className="my-1 border-t border-border/60" />

      {/* Copy Actions */}
      {filePath && (
        <>
          <button
            type="button"
            onClick={() => copyToClipboard(filePath, t("changes.copyRelativePath", "Relative path"))}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground transition-colors"
          >
            <Copy className="size-3.5 text-muted-foreground" />
            <span>{t("changes.copyRelativePath", "Copy Relative Path")}</span>
          </button>
          <button
            type="button"
            onClick={() =>
              copyToClipboard(
                joinPath(repoPath, filePath),
                t("changes.copyAbsolutePath", "Absolute path"),
              )
            }
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground transition-colors"
          >
            <Copy className="size-3.5 text-muted-foreground" />
            <span>{t("changes.copyAbsolutePath", "Copy Absolute Path")}</span>
          </button>
          <button
            type="button"
            onClick={() => copyToClipboard(fileName, t("changes.copyFileName", "File name"))}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground transition-colors"
          >
            <Copy className="size-3.5 text-muted-foreground" />
            <span>{t("changes.copyFileName", "Copy File Name")}</span>
          </button>
        </>
      )}

      <div className="my-1 border-t border-border/60" />

      {/* Add to .gitignore */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setShowIgnoreSubmenu(!showIgnoreSubmenu)}
          className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground transition-colors"
        >
          <div className="flex items-center gap-2">
            <FileCode className="size-3.5 text-muted-foreground" />
            <span>{t("changes.addToGitignore", "Add to .gitignore")}</span>
          </div>
          <ChevronRight className="size-3 text-muted-foreground" />
        </button>

        {showIgnoreSubmenu && (
          <div className="my-1 rounded-md border border-border/60 bg-muted/40 p-1 flex flex-col gap-0.5 ml-2">
            {menu.type === "file" && filePath && (
              <button
                type="button"
                onClick={() => {
                  onIgnore?.(`/${filePath}`);
                  onClose();
                }}
                className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] font-mono hover:bg-accent hover:text-accent-foreground"
              >
                <span>{t("changes.ignoreFile", "Ignore file ({{pattern}})", { pattern: `/${filePath}` })}</span>
              </button>
            )}
            {ext && (
              <button
                type="button"
                onClick={() => {
                  onIgnore?.(`*.${ext}`);
                  onClose();
                }}
                className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] font-mono hover:bg-accent hover:text-accent-foreground"
              >
                <span>{t("changes.ignoreExt", "Ignore all {{ext}} files (*.{{ext}})", { ext })}</span>
              </button>
            )}
            {dirPath && (
              <button
                type="button"
                onClick={() => {
                  onIgnore?.(`${dirPath}/*`);
                  onClose();
                }}
                className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] font-mono hover:bg-accent hover:text-accent-foreground"
              >
                <span>{t("changes.ignoreDir", "Ignore directory ({{dir}}/*)", { dir: dirPath })}</span>
              </button>
            )}
          </div>
        )}
      </div>

      <div className="my-1 border-t border-border/60" />

      {/* Move to Trash */}
      <button
        type="button"
        onClick={() => {
          onDeletePaths?.(menu.paths);
          onClose();
        }}
        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors"
      >
        <Trash2 className="size-3.5 text-red-500" />
        <span>{t("changes.deleteFile", "Move to Trash...")}</span>
      </button>
    </div>
  );
}

// ----- Rollback / Discard Confirmation Dialog -----

function DiscardConfirmDialog({
  open,
  paths,
  isStaged: _isStaged,
  onConfirm,
  onClose,
  t,
}: {
  open: boolean;
  paths: string[];
  isStaged: boolean;
  onConfirm: () => void;
  onClose: () => void;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-2xl animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div className="rounded-full bg-amber-500/15 p-2 text-amber-500 shrink-0">
            <AlertTriangle className="size-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-base font-semibold text-foreground">
              {t("changes.discardTitle", "Discard Changes (Rollback)")}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "changes.discardConfirmText",
                "Are you sure you want to discard local changes in {{count}} file(s)? This action cannot be undone.",
                { count: paths.length },
              )}
            </p>
          </div>
        </div>

        {/* File Preview list */}
        <div className="mt-3 max-h-40 overflow-y-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-xs text-muted-foreground space-y-1">
          {paths.map((p) => (
            <div key={p} className="flex items-center gap-2 truncate">
              <span className="size-1.5 rounded-full bg-amber-500 shrink-0" />
              <span className="truncate">{p}</span>
            </div>
          ))}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition-colors"
          >
            {t("common.cancel", "Cancel")}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-md bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground hover:bg-destructive/90 transition-colors shadow-xs"
          >
            {t("changes.discardBtn", "Discard Changes")}
          </button>
        </div>
      </div>
    </div>
  );
}

// ----- Delete Confirmation Dialog -----

function DeleteConfirmDialog({
  open,
  paths,
  onConfirm,
  onClose,
  t,
}: {
  open: boolean;
  paths: string[];
  onConfirm: () => void;
  onClose: () => void;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-2xl animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div className="rounded-full bg-red-500/15 p-2 text-red-500 shrink-0">
            <Trash2 className="size-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-base font-semibold text-foreground">
              {t("changes.deleteTitle", "Move to Trash")}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "changes.deleteConfirmText",
                "Are you sure you want to move {{count}} file(s) to the Trash?",
                { count: paths.length },
              )}
            </p>
          </div>
        </div>

        {/* File list preview */}
        <div className="mt-3 max-h-40 overflow-y-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-xs text-muted-foreground space-y-1">
          {paths.map((p) => (
            <div key={p} className="flex items-center gap-2 truncate">
              <span className="size-1.5 rounded-full bg-red-500 shrink-0" />
              <span className="truncate">{p}</span>
            </div>
          ))}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition-colors"
          >
            {t("common.cancel", "Cancel")}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-md bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground hover:bg-destructive/90 transition-colors shadow-xs"
          >
            {t("common.delete", "Move to Trash")}
          </button>
        </div>
      </div>
    </div>
  );
}

function getStatusBadge(entry: ipc.StatusEntry): { letter: string; className: string; tooltip: string } {
  const changeType = entry.change_type;
  if (changeType === "deleted") {
    return {
      letter: "D",
      className: "text-red-500 dark:text-red-400 font-semibold",
      tooltip: entry.status === "staged" ? "Staged (Deleted)" : "Deleted",
    };
  }
  if (changeType === "added") {
    return {
      letter: "A",
      className: "text-emerald-500 dark:text-emerald-400 font-semibold",
      tooltip: entry.status === "staged" ? "Staged (Added)" : "Added",
    };
  }
  if (changeType === "renamed") {
    return {
      letter: "R",
      className: "text-blue-500 dark:text-blue-400 font-semibold",
      tooltip: entry.status === "staged" ? "Staged (Renamed)" : "Renamed",
    };
  }
  if (changeType === "copied") {
    return {
      letter: "C",
      className: "text-indigo-500 dark:text-indigo-400 font-semibold",
      tooltip: entry.status === "staged" ? "Staged (Copied)" : "Copied",
    };
  }
  if (changeType === "untracked" || entry.status === "untracked") {
    return {
      letter: "U",
      className: "text-emerald-500 dark:text-emerald-400 font-semibold",
      tooltip: "Untracked — checked = will add and commit",
    };
  }
  if (changeType === "conflicted" || entry.status === "conflicted") {
    return {
      letter: "C",
      className: "text-red-500 dark:text-red-400 font-semibold",
      tooltip: "Conflicted — resolve conflicts before committing",
    };
  }
  // Default modified
  return {
    letter: "M",
    className: "text-amber-500 dark:text-amber-400 font-semibold",
    tooltip: entry.status === "staged" ? "Staged (Modified)" : "Modified",
  };
}

function FileGlyph({ path }: { path: string }) {
  const name = getFileName(path);
  const ext = getFileExt(path);
  const Icon =
    name.startsWith(".") && !name.includes(".", 1)
      ? FileQuestion
      : ext === "lock" || ext === "log"
        ? FileX
        : FileEdit;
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
