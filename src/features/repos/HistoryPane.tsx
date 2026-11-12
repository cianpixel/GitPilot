import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Copy,
  Check,
  RefreshCw,
  GitCommit,
  GitBranch,
  Tag,
  Undo2,
  CherryIcon,
  History as HistoryIcon,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  PanelRight,
  PanelBottom,
  Maximize2,
  Minimize2,
  Search,
  X,
  User,
  GitFork,
  FolderTree,
  Folder,
  FolderOpen,
  ChevronRight,
  List,
  Terminal as TerminalIcon,
  Columns2,
  ArrowLeftToLine,
  ArrowDown,
  ArrowUp,
  Globe,
  Clock,
  ExternalLink,
  Layers,
} from "lucide-react";
import { confirmAction } from "@/lib/confirm";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";
import { useTerminalStore } from "@/features/terminal/store";
import { formatRelativeTime, cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { notify } from "@/lib/toast";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { FileIcon } from "@/features/editor/fileIcons";
import { useSettingsStore, type HistoryBottomSpan } from "@/app/settings";
import { ResizeHandle } from "@/components/ResizeHandle";
import { computeCommitGraph } from "./gitGraph";
import { GitGraphCell } from "./GitGraphCell";
import { buildCompactTree, collectFolderPaths, type CompactTreeNode } from "./treeUtils";
import { CreateBranchDialog } from "./CreateBranchDialog";
import { TreePaginationFooter } from "./TreePaginationFooter";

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
  placement?: "right" | "bottom";
  isSplitMode?: boolean;
  onTogglePlacement?: () => void;
  bottomSpan?: HistoryBottomSpan;
  onToggleBottomSpan?: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  onSelectCommitFile?: (commit: ipc.CommitDetail, file: ipc.FileDiff) => void;
  selectedCommitFilePath?: string | null;
}

type ExtraCommitAction = "branch" | "tag" | "compare" | "checkout" | "copyMessage" | "openRemote";

const BOTTOM_ROW_HEIGHT = 28;
const OVERSCAN = 12;

export function HistoryPane({
  activeRepoId,
  refreshKey = 0,
  highlightSha = null,
  onMutated,
  isRepoReady = false,
  placement = "right",
  isSplitMode = false,
  onTogglePlacement,
  bottomSpan = "right_of_changes",
  onToggleBottomSpan,
  isCollapsed = false,
  onToggleCollapse,
  onSelectCommitFile,
  selectedCommitFilePath,
}: Props) {
  const { t } = useTranslation();
  const repo = useRepoStore((s) => s.repos.find((r) => r.id === activeRepoId));
  const [log, setLog] = useState<ipc.CommitInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [onlyUnpulled, setOnlyUnpulled] = useState(false);
  const allRefs = useSettingsStore((s) => s.historyAllRefs);
  const setAllRefs = useSettingsStore((s) => s.setHistoryAllRefs);
  const [scope, setScope] = useState<"combined" | "local" | "remote" | "all">(
    allRefs ? "all" : "combined",
  );
  const [selectedBranch, setSelectedBranch] = useState<{
    name: string;
    isLocal: boolean;
  } | null>(null);
  const [branches, setBranches] = useState<ipc.BranchSummary[]>([]);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branchSearch, setBranchSearch] = useState("");
  const branchMenuRef = useRef<HTMLDivElement | null>(null);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const scopeMenuRef = useRef<HTMLDivElement | null>(null);
  const detailWidth = useSettingsStore((s) => s.historyDetailWidth);
  const setDetailWidth = useSettingsStore((s) => s.setHistoryDetailWidth);
  const [commitMenu, setCommitMenu] = useState<{ commit: ipc.CommitInfo; x: number; y: number } | null>(null);
  const [commitDialog, setCommitDialog] = useState<{ commit: ipc.CommitInfo; kind: "branch" | "tag" | "compare" } | null>(null);
  const [commitActionBusy, setCommitActionBusy] = useState(false);
  const [selectedOid, setSelectedOid] = useState<string | null>(null);
  const [expandedOids, setExpandedOids] = useState<Set<string>>(new Set());
  const [commitDetailsMap, setCommitDetailsMap] = useState<Record<string, ipc.CommitDetail>>({});
  const [loadingOids, setLoadingOids] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<ipc.CommitDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [hashed, setHashed] = useState(false);
  const fadeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setCommitMenu(null);
    setCommitDialog(null);
  }, [activeRepoId, placement, isCollapsed, refreshKey]);

  const commitQueryParams = useMemo(() => {
    if (selectedBranch) {
      return {
        branch: selectedBranch.isLocal
          ? `refs/heads/${selectedBranch.name}`
          : selectedBranch.name,
        allRefs: false,
      };
    }
    if (scope === "local") return { branch: "__HEAD_LOCAL__", allRefs: false };
    if (scope === "remote") return { branch: "__HEAD_REMOTE__", allRefs: false };
    if (scope === "all") return { branch: null, allRefs: true };
    return { branch: null, allRefs: false };
  }, [scope, selectedBranch]);

  useEffect(() => {
    if (!branchMenuOpen && !scopeMenuOpen) return;
    function handleOutside(e: MouseEvent) {
      if (branchMenuRef.current && !branchMenuRef.current.contains(e.target as Node)) {
        setBranchMenuOpen(false);
      }
      if (scopeMenuRef.current && !scopeMenuRef.current.contains(e.target as Node)) {
        setScopeMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [branchMenuOpen, scopeMenuOpen]);

  // Virtual scrolling state & refs for Bottom mode
  const bottomScrollRef = useRef<HTMLDivElement>(null);
  const [bottomScrollTop, setBottomScrollTop] = useState(0);
  const [bottomViewportHeight, setBottomViewportHeight] = useState(400);

  const rightScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = bottomScrollRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.height > 0) {
          setBottomViewportHeight(entry.contentRect.height);
        }
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [placement, isCollapsed]);

  async function refresh() {
    if (!repo) return;
    setLoading(true);
    try {
      const [l, bList] = await Promise.all([
        ipc.repos.commitLog(
          repo.path,
          300,
          commitQueryParams.branch,
          commitQueryParams.allRefs,
        ),
        ipc.branches.list(repo.path).catch(() => [] as ipc.BranchSummary[]),
      ]);
      setLog(l.commits);
      setBranches(bList);
      notify.success(t("common.refreshed", "Refreshed"));
    } catch (e) {
      notify.error(e);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!repo || !isRepoReady) {
      setLoading(false);
      setLog([]);
      setBranches([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    ipc.branches
      .list(repo.path)
      .then((b) => !cancelled && setBranches(b))
      .catch(() => {});
    ipc.repos
      .commitLog(
        repo.path,
        300,
        commitQueryParams.branch,
        commitQueryParams.allRefs,
      )
      .then((l) => !cancelled && setLog(l.commits))
      .catch((e) => !cancelled && notify.error(e))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [repo, refreshKey, commitQueryParams, isRepoReady]);

  // When the active repo changes, clear the selected commit so the detail
  // panel disappears and no stale IPC call fires against the new repo with
  // an OID that belongs to the previous repo.
  useEffect(() => {
    setSelectedOid(null);
    setSelectedBranch(null);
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
      .then((d) => {
        if (!cancelled) {
          commitDetailCacheRef.current[selectedOid] = d;
          setDetail(d);
        }
      })
      .catch((e) => !cancelled && notify.error(e))
      .finally(() => !cancelled && setDetailLoading(false));
    return () => {
      cancelled = true;
    };
  }, [repo, selectedOid, refreshKey]);

  // Hover card state
  const [hoveredCommit, setHoveredCommit] = useState<ipc.CommitInfo | null>(null);
  const [hoverCoords, setHoverCoords] = useState<{ top: number; left: number } | null>(null);
  const [hoverDetail, setHoverDetail] = useState<ipc.CommitDetail | null>(null);
  const hoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const leaveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const commitDetailCacheRef = useRef<Record<string, ipc.CommitDetail>>({});

  // Repo remote URL for GitHub links
  const [repoRemoteUrl, setRepoRemoteUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!repo?.path) {
      setRepoRemoteUrl(null);
      return;
    }
    ipc.git
      .remotes(repo.path)
      .then((remotes) => {
        const origin = remotes.find((r) => r.name === "origin") ?? remotes[0];
        setRepoRemoteUrl(origin?.url ?? null);
      })
      .catch(() => setRepoRemoteUrl(null));
  }, [repo?.path]);

  const handleCommitMouseEnter = (e: React.MouseEvent<HTMLElement>, commit: ipc.CommitInfo) => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    if (leaveTimeoutRef.current) {
      clearTimeout(leaveTimeoutRef.current);
      leaveTimeoutRef.current = null;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const delay = hoveredCommit ? 80 : 250;

    hoverTimeoutRef.current = setTimeout(() => {
      setHoveredCommit(commit);
      const CARD_WIDTH = Math.min(480, window.innerWidth - 32);
      const gap = 10;
      let left: number;

      // Position to the left if HistoryPane is on the right side of the window (like in VS Code)
      if (rect.left >= CARD_WIDTH + gap) {
        left = rect.left - CARD_WIDTH - gap;
      } else if (window.innerWidth - rect.right >= CARD_WIDTH + gap) {
        // If HistoryPane is on the left side, position to the right
        left = rect.right + gap;
      } else {
        // Fallback: pick the side with more available space
        if (rect.left > window.innerWidth - rect.right) {
          left = Math.max(10, rect.left - CARD_WIDTH - gap);
        } else {
          left = Math.min(window.innerWidth - CARD_WIDTH - 10, rect.right + gap);
        }
      }

      // Vertical positioning: align roughly with commit row, clamping inside viewport
      const maxTop = Math.max(16, window.innerHeight - 380);
      const top = Math.max(16, Math.min(rect.top - 6, maxTop));
      setHoverCoords({ top, left });

      if (commitDetailCacheRef.current[commit.id]) {
        setHoverDetail(commitDetailCacheRef.current[commit.id]);
      } else if (repo?.path) {
        ipc.history
          .show(repo.path, commit.id)
          .then((d) => {
            commitDetailCacheRef.current[commit.id] = d;
            setHoverDetail(d);
          })
          .catch(() => {});
      }
    }, delay);
  };

  const handleCommitMouseLeave = () => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    leaveTimeoutRef.current = setTimeout(() => {
      setHoveredCommit(null);
      setHoverCoords(null);
      setHoverDetail(null);
    }, 250);
  };

  const toggleCommitExpand = (c: ipc.CommitInfo) => {
    setSelectedOid(c.id);
    setExpandedOids((prev) => {
      const next = new Set(prev);
      if (next.has(c.id)) {
        next.delete(c.id);
      } else {
        next.add(c.id);
        if (!commitDetailsMap[c.id]) {
          if (commitDetailCacheRef.current[c.id]) {
            setCommitDetailsMap((map) => ({
              ...map,
              [c.id]: commitDetailCacheRef.current[c.id],
            }));
          } else if (repo?.path) {
            setLoadingOids((loading) => new Set(loading).add(c.id));
            ipc.history
              .show(repo.path, c.id)
              .then((d) => {
                commitDetailCacheRef.current[c.id] = d;
                setCommitDetailsMap((map) => ({ ...map, [c.id]: d }));
              })
              .catch((err) => notify.error(err))
              .finally(() => {
                setLoadingOids((loading) => {
                  const nextL = new Set(loading);
                  nextL.delete(c.id);
                  return nextL;
                });
              });
          }
        }
      }
      return next;
    });
  };

  const unpulledCount = useMemo(
    () => log.filter((c) => c.is_unpulled).length,
    [log],
  );

  const filtered = useMemo(() => {
    const base = onlyUnpulled ? log.filter((c) => c.is_unpulled) : log;
    const q = filter.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (c) =>
        c.summary.toLowerCase().includes(q) ||
        c.author_name.toLowerCase().includes(q) ||
        c.short_id.toLowerCase().includes(q) ||
        c.refs.some((r) => r.toLowerCase().includes(q)),
    );
  }, [log, filter, onlyUnpulled]);

  // Compute graph lanes and lines for the commit history
  const { graphMap, totalMaxLanes } = useMemo(
    () => computeCommitGraph(filtered),
    [filtered],
  );

  // Virtual slicing calculations for bottom mode
  const totalBottomHeight = filtered.length * BOTTOM_ROW_HEIGHT;
  const bottomStartIndex = Math.max(0, Math.floor(bottomScrollTop / BOTTOM_ROW_HEIGHT) - OVERSCAN);
  const bottomVisibleCount = Math.ceil(bottomViewportHeight / BOTTOM_ROW_HEIGHT) + OVERSCAN * 2;
  const bottomEndIndex = Math.min(filtered.length, bottomStartIndex + bottomVisibleCount);
  const bottomVisibleItems = filtered.slice(bottomStartIndex, bottomEndIndex);
  const bottomOffsetY = bottomStartIndex * BOTTOM_ROW_HEIGHT;

  function copySha(sha: string) {
    navigator.clipboard
      .writeText(sha)
      .then(() =>
        notify.success(t("history.copiedSha", "Copied {{sha}}", { sha: sha.slice(0, 7) })),
      )
      .catch(() => notify.error(t("common.copyFailed", "Copy failed")));
  }

  function openCommitMenu(event: React.MouseEvent, commit: ipc.CommitInfo) {
    event.preventDefault();
    event.stopPropagation();
    setHoveredCommit(null);
    setCommitMenu({ commit, x: event.clientX, y: event.clientY });
  }

  async function runCommitAction(commit: ipc.CommitInfo, action: "cherryPick" | "revert" | "soft" | "mixed" | "hard") {
    if (!repo || commitActionBusy) return;
    setCommitMenu(null);
    const isReset = action === "soft" || action === "mixed" || action === "hard";
    const description = action === "hard"
      ? t("history.detail.confirm.resetHard", "WARNING: Hard reset will DISCARD ALL uncommitted changes and move HEAD to this commit. This cannot be undone. Continue?")
      : action === "mixed"
        ? t("history.detail.confirm.resetMixed", "Mixed reset will move HEAD to this commit and leave changes unstaged. Continue?")
        : action === "soft"
          ? t("history.detail.confirm.resetSoft", "Soft reset will move HEAD to this commit and keep changes staged. Continue?")
          : action === "cherryPick"
            ? t("history.detail.confirm.cherryPick", "Cherry-pick this commit onto HEAD?")
            : t("history.detail.confirm.revert", "Create a revert commit that undoes this commit...");
    setCommitActionBusy(true);
    try {
      if (!await confirmAction({ description, variant: action === "hard" ? "danger" : "warning" })) return;
      if (isReset) {
        await ipc.history.resetTo(repo.path, commit.id, action);
        notify.success(t("history.detail.success.reset", "Reset to {{short}}", { short: commit.short_id }));
      } else {
        const result = await (action === "cherryPick" ? ipc.history.cherryPick : ipc.history.revert)(repo.path, commit.id);
        if (result.conflicts.length) {
          notify.warning(t("history.detail.success.conflicts", "Conflicts left in: {{files}}", { files: result.conflicts.join(", ") }));
        } else {
          notify.success(action === "cherryPick"
            ? t("history.detail.success.cherryPicked", "Cherry-picked {{short}}", { short: commit.short_id })
            : t("history.detail.success.reverted", "Reverted {{short}}", { short: commit.short_id }));
        }
      }
      onMutated?.();
    } catch (error) {
      notify.error(error);
    } finally {
      setCommitActionBusy(false);
    }
  }

  async function runExtraCommitAction(commit: ipc.CommitInfo, action: ExtraCommitAction) {
    if (!repo) return;
    setCommitMenu(null);
    if (action === "branch" || action === "tag" || action === "compare") {
      setCommitDialog({ commit, kind: action });
      return;
    }
    try {
      if (action === "copyMessage") {
        const full = await ipc.history.show(repo.path, commit.id);
        await navigator.clipboard.writeText(full.summary + (full.body ? `\n\n${full.body}` : ""));
        notify.success(t("history.messageCopied", "Commit message copied"));
      } else if (action === "openRemote") {
        const url = getRemoteCommitUrl(repoRemoteUrl, commit.id);
        if (url) await openExternal(url);
      } else {
        if (commitActionBusy) return;
        setCommitActionBusy(true);
        if (!await confirmAction({
          description: t("history.confirmCheckout", "Checkout {{sha}}? HEAD will be detached. Create a branch before making new commits.", { sha: commit.short_id }),
          variant: "warning",
        })) return;
        await ipc.history.checkoutCommit(repo.path, commit.id);
        notify.success(t("history.checkedOut", "Checked out {{sha}}", { sha: commit.short_id }));
        onMutated?.();
      }
    } catch (error) {
      notify.error(error);
    } finally {
      if (action === "checkout") setCommitActionBusy(false);
    }
  }

  const isBottom = placement === "bottom";
  const terminalCount = useTerminalStore((s) => s.sessions.length);
  const setActiveBottomTab = useTerminalStore((s) => s.setActiveBottomTab);
  const toggleSplitMode = useTerminalStore((s) => s.toggleSplitMode);
  const triggerTerminalFocus = useTerminalStore((s) => s.triggerFocus);

  if (!repo) return null;

  const commitDetailPanel = selectedOid ? (
    <CommitDetailPanel
      key={`${repo.id}:${selectedOid}`}
      detail={detail}
      loading={detailLoading}
      repoPath={repo.path}
      shortId={(detail?.short_id ?? selectedOid).slice(0, 7)}
      refreshKey={refreshKey}
      onSelectCommitFile={onSelectCommitFile}
      selectedCommitFilePath={selectedCommitFilePath}
      onClose={() => {
        setSelectedOid(null);
        setDetail(null);
      }}
      onMutated={() => {
        onMutated?.();
        if (selectedOid) {
          ipc.history
            .show(repo.path, selectedOid)
            .then(setDetail)
            .catch(() => {});
        }
      }}
    />
  ) : null;

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      {/* Top Header Toolbar */}
      <header className="flex h-9 shrink-0 items-center justify-between border-b border-border/60 bg-muted/20 px-3 text-xs font-medium text-muted-foreground select-none">
        <div className="flex items-center gap-3 min-w-0">
          {isBottom && !isSplitMode ? (
            <div className="flex items-center gap-4 h-9 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (isCollapsed && onToggleCollapse) onToggleCollapse();
                }}
                className="relative flex h-full items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-foreground cursor-pointer"
              >
                <HistoryIcon className="size-3.5 text-primary" />
                <span>{t("nav.history")}</span>
                {log.length > 0 && (
                  <span className="rounded-full bg-primary/15 text-primary px-1.5 py-0.2 text-[10px] font-mono">
                    {log.length}
                  </span>
                )}
                <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary rounded-full" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveBottomTab("terminal");
                  if (isCollapsed && onToggleCollapse) onToggleCollapse();
                  triggerTerminalFocus();
                }}
                className="relative flex h-full items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <TerminalIcon className="size-3.5" />
                <span>{t("terminal.title", "Terminal")}</span>
                {terminalCount > 0 && (
                  <span className="rounded-full bg-muted px-1.5 py-0.2 text-[10px] font-mono">
                    {terminalCount}
                  </span>
                )}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 shrink-0">
              <HistoryIcon className="size-3.5 text-primary" />
              <span className="font-semibold uppercase tracking-wider text-foreground">
                {t("nav.history")}
              </span>
              {log.length > 0 && (
                <span className="rounded-full bg-muted/60 px-1.5 py-0.2 text-[10px] font-mono text-muted-foreground">
                  {log.length}
                </span>
              )}
            </div>
          )}

          {/* Search bar inside header when in bottom mode */}
          {isBottom && !isCollapsed && (
            <div className="relative ml-1 flex items-center min-w-0">
              <Search className="absolute left-2 size-3 text-muted-foreground" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t("history.searchPlaceholder", "Search history…")}
                className={cn(
                  "h-6 rounded border border-border/60 bg-background/80 pl-6 pr-6 text-xs outline-none ring-primary/40 focus:ring-1 transition-all",
                  isSplitMode ? "w-36 focus:w-48" : "w-48 focus:w-64",
                )}
              />
              {filter && (
                <button
                  onClick={() => setFilter("")}
                  className="absolute right-1.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {/* Incoming / Unpulled remote commits filter toggle */}
          {(unpulledCount > 0 || onlyUnpulled) && (
            <button
              type="button"
              onClick={() => setOnlyUnpulled((v) => !v)}
              className={cn(
                "inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-mono transition-colors cursor-pointer",
                onlyUnpulled
                  ? "bg-amber-500/20 text-amber-600 dark:text-amber-300 font-semibold ring-1 ring-amber-500/40"
                  : "bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20",
              )}
              title={t(
                "history.filterUnpulledHint",
                "Filter commits from remote that have not been pulled yet ({{count}})",
                { count: unpulledCount },
              )}
            >
              <ArrowDown className="size-3" />
              <span>{unpulledCount}</span>
            </button>
          )}

          {/* Compact Scope Dropdown: Combined / Local / Remote / All */}
          <div ref={scopeMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setScopeMenuOpen((v) => !v)}
              className={cn(
                "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-mono transition-colors cursor-pointer",
                scopeMenuOpen
                  ? "border-primary/40 bg-accent text-foreground"
                  : "border-border/60 bg-background/70 text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              title={t("history.changeScopeHint", "Filter history by scope (Combined, Local, Remote, All)")}
            >
              <Layers className="size-3 shrink-0 text-muted-foreground" />
              <span className="capitalize">
                {scope === "combined"
                  ? t("history.scopeCombined", "Combined")
                  : scope === "local"
                    ? "Local"
                    : scope === "remote"
                      ? "Remote"
                      : "All"}
              </span>
              <ChevronDown className="size-2.5 opacity-70" />
            </button>

            {scopeMenuOpen && (
              <div className="absolute right-0 top-full z-50 mt-1 w-44 rounded-md border border-border bg-popover p-1 shadow-xl text-xs text-popover-foreground">
                {(
                  [
                    {
                      id: "combined" as const,
                      label: t("history.scopeCombined", "Combined"),
                      hint: t("history.scopeCombinedHint", "Current branch & remote tracking"),
                    },
                    {
                      id: "local" as const,
                      label: "Local",
                      hint: t("history.scopeLocalHint", "Current local branch only"),
                    },
                    {
                      id: "remote" as const,
                      label: "Remote",
                      hint: t("history.scopeRemoteHint", "Remote tracking branch only"),
                    },
                    {
                      id: "all" as const,
                      label: "All",
                      hint: t("history.scopeAllHint", "All branches & tags"),
                    },
                  ]
                ).map((item) => {
                  const active = !selectedBranch && scope === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSelectedBranch(null);
                        setScope(item.id);
                        setAllRefs(item.id === "all");
                        setScopeMenuOpen(false);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs transition-colors cursor-pointer",
                        active
                          ? "bg-accent font-medium text-foreground"
                          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                      )}
                    >
                      <div className="flex flex-col">
                        <span className="font-medium text-foreground">{item.label}</span>
                        <span className="text-[10px] text-muted-foreground">{item.hint}</span>
                      </div>
                      {active && <Check className="size-3 text-primary shrink-0 ml-1.5" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Specific Branch Picker Popover (Local & Remote branches) */}
          <div ref={branchMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setBranchMenuOpen((v) => !v)}
              className={cn(
                "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-mono transition-colors cursor-pointer",
                selectedBranch
                  ? selectedBranch.isLocal
                    ? "border-sky-500/40 bg-sky-500/15 text-sky-600 dark:text-sky-300 font-semibold"
                    : "border-purple-500/40 bg-purple-500/15 text-purple-600 dark:text-purple-300 font-semibold"
                  : "border-border/60 bg-background/70 text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              title={t(
                "history.pickBranchHint",
                "Filter history by a specific local or remote branch",
              )}
            >
              {selectedBranch && !selectedBranch.isLocal ? (
                <Globe className="size-3 shrink-0" />
              ) : (
                <GitBranch className="size-3 shrink-0" />
              )}
              <span className="max-w-[110px] truncate">
                {selectedBranch
                  ? selectedBranch.name
                  : t("history.branchFilterBtn", "Branch…")}
              </span>
              <ChevronDown className="size-2.5 opacity-70" />
            </button>

            {branchMenuOpen && (
              <div className="absolute right-0 top-full z-50 mt-1 w-64 rounded-md border border-border bg-popover p-1.5 shadow-xl text-xs">
                <div className="relative mb-1.5 flex items-center">
                  <Search className="absolute left-2 size-3 text-muted-foreground" />
                  <input
                    value={branchSearch}
                    onChange={(e) => setBranchSearch(e.target.value)}
                    placeholder={t(
                      "history.searchBranchesPlaceholder",
                      "Search local / origin/... branch",
                    )}
                    className="w-full rounded border border-border/60 bg-background pl-6 pr-6 py-1 text-[11px] outline-none ring-primary/40 focus:ring-1"
                    autoFocus
                  />
                  {branchSearch && (
                    <button
                      type="button"
                      onClick={() => setBranchSearch("")}
                      className="absolute right-1.5 text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>

                {selectedBranch && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedBranch(null);
                      setBranchMenuOpen(false);
                    }}
                    className="mb-1 flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] text-amber-600 dark:text-amber-400 hover:bg-accent cursor-pointer"
                  >
                    <X className="size-3 shrink-0" />
                    <span>
                      {t("history.clearBranchFilter", "Clear branch filter")}
                    </span>
                  </button>
                )}

                <div className="max-h-60 overflow-y-auto scrollbar-thin space-y-1">
                  {/* Remote Branches Section */}
                  <div>
                    <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-purple-600 dark:text-purple-400 flex items-center gap-1">
                      <Globe className="size-2.5" />
                      <span>Remote Branches</span>
                    </div>
                    {branches
                      .filter(
                        (b) =>
                          !b.is_local &&
                          b.name
                            .toLowerCase()
                            .includes(branchSearch.trim().toLowerCase()),
                      )
                      .map((b) => {
                        const isSelected =
                          selectedBranch?.name === b.name &&
                          !selectedBranch.isLocal;
                        return (
                          <button
                            key={`remote-${b.name}`}
                            type="button"
                            onClick={() => {
                              setSelectedBranch({ name: b.name, isLocal: false });
                              setBranchMenuOpen(false);
                            }}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left font-mono text-[11px] transition-colors hover:bg-accent cursor-pointer",
                              isSelected &&
                                "bg-purple-500/15 font-semibold text-purple-600 dark:text-purple-300",
                            )}
                          >
                            <span className="truncate">{b.name}</span>
                            {isSelected && <Check className="size-3 shrink-0" />}
                          </button>
                        );
                      })}
                  </div>

                  {/* Local Branches Section */}
                  <div className="border-t border-border/50 pt-1">
                    <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-sky-600 dark:text-sky-400 flex items-center gap-1">
                      <GitBranch className="size-2.5" />
                      <span>Local Branches</span>
                    </div>
                    {branches
                      .filter(
                        (b) =>
                          b.is_local &&
                          b.name
                            .toLowerCase()
                            .includes(branchSearch.trim().toLowerCase()),
                      )
                      .map((b) => {
                        const isSelected =
                          selectedBranch?.name === b.name &&
                          selectedBranch.isLocal;
                        return (
                          <button
                            key={`local-${b.name}`}
                            type="button"
                            onClick={() => {
                              setSelectedBranch({ name: b.name, isLocal: true });
                              setBranchMenuOpen(false);
                            }}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left font-mono text-[11px] transition-colors hover:bg-accent cursor-pointer",
                              isSelected &&
                                "bg-sky-500/15 font-semibold text-sky-600 dark:text-sky-300",
                            )}
                          >
                            <span className="truncate">
                              {b.name}
                              {b.is_current ? " (HEAD)" : ""}
                            </span>
                            {isSelected && <Check className="size-3 shrink-0" />}
                          </button>
                        );
                      })}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Refresh button */}
          <button
            onClick={refresh}
            disabled={loading}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50 cursor-pointer"
            aria-label={t("actions.refresh", "Refresh")}
            title={t("actions.refresh", "Refresh")}
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>

          {/* Split View Toggle (View History & Terminal Side-by-Side) */}
          {isBottom && !isSplitMode && (
            <button
              type="button"
              onClick={toggleSplitMode}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors ml-1 cursor-pointer"
              title={t(
                "terminal.splitWithHistory",
                "Split Side-by-Side (History + Terminal)",
              )}
            >
              <Columns2 className="size-3.5" />
            </button>
          )}

          {/* Placement Toggle Button (Bottom vs Right) */}
          {onTogglePlacement && (
            <button
              onClick={onTogglePlacement}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
              title={
                isBottom
                  ? t("history.dockRight", "Move history to right")
                  : t("history.dockBottom", "Move history to bottom")
              }
              aria-label="Toggle history placement"
            >
              {isBottom ? (
                <PanelRight className="size-3.5" />
              ) : (
                <PanelBottom className="size-3.5" />
              )}
            </button>
          )}

          {/* Bottom Span Toggle Button (only on single-pane bottom mode; in split mode TerminalPane on the right holds the window controls) */}
          {isBottom && !isSplitMode && onToggleBottomSpan && (
            <button
              onClick={onToggleBottomSpan}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
              title={
                bottomSpan === "right_of_changes"
                  ? t("terminal.dockFullWidth", "Span across Changes & Diff panes")
                  : bottomSpan === "full_width"
                    ? t("terminal.dockFullWindow", "Span across entire window (including Repo Sidebar)")
                    : t("terminal.dockUnderDiff", "Dock under Diff pane only")
              }
              aria-label="Toggle history bottom span"
            >
              {bottomSpan === "right_of_changes" ? (
                <Maximize2 className="size-3.5" />
              ) : bottomSpan === "full_width" ? (
                <ArrowLeftToLine className="size-3.5 text-primary" />
              ) : (
                <Minimize2 className="size-3.5" />
              )}
            </button>
          )}

          {/* Collapse Toggle Button (when in single-pane bottom mode) */}
          {isBottom && !isSplitMode && onToggleCollapse && (
            <button
              onClick={onToggleCollapse}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
              title={
                isCollapsed
                  ? t("history.expand", "Expand history")
                  : t("history.collapse", "Collapse history")
              }
              aria-label="Toggle history collapse"
            >
              {isCollapsed ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </button>
          )}
        </div>
      </header>

      {/* If collapsed in bottom mode, stop here */}
      {isBottom && isCollapsed ? null : (
        <>
          {/* Search bar when in Right column mode */}
          {!isBottom && (
            <div className="border-b border-border/60 px-3 py-1.5 bg-muted/10">
              <div className="relative flex items-center">
                <Search className="absolute left-2 size-3 text-muted-foreground" />
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder={t("history.searchPlaceholder", "Search history…")}
                  className="w-full rounded border border-border/60 bg-background pl-6 pr-6 py-1 text-xs outline-none ring-primary/40 focus:ring-1"
                />
                {filter && (
                  <button
                    onClick={() => setFilter("")}
                    className="absolute right-1.5 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Body: Split view in Bottom mode vs Stacked in Right mode */}
          {isBottom ? (
            <div className="flex flex-1 min-h-0 w-full overflow-hidden">
              {/* Left Column: Commits Table */}
              <div className="flex flex-1 min-w-0 flex-col h-full overflow-hidden">
                <div
                  ref={bottomScrollRef}
                  onScroll={(e) => setBottomScrollTop(e.currentTarget.scrollTop)}
                  className="flex-1 overflow-y-auto scrollbar-thin"
                >
                  {filtered.length === 0 ? (
                    <CommitListEmpty loading={loading} t={t} />
                  ) : (

                    <div style={{ height: `${totalBottomHeight}px`, position: "relative" }}>
                      <ul
                        style={{
                          transform: `translateY(${bottomOffsetY}px)`,
                          position: "absolute",
                          left: 0,
                          right: 0,
                          top: 0,
                        }}
                        className="divide-y divide-border/30"
                      >
                        {bottomVisibleItems.map((c) => (
                          <li
                            key={c.id}
                            onContextMenu={(event) => openCommitMenu(event, c)}
                            onClick={() => setSelectedOid(c.id)}
                            style={{ height: `${BOTTOM_ROW_HEIGHT}px` }}
                            className={cn(
                              "group flex items-center justify-between gap-2 px-2 text-xs transition-colors hover:bg-accent cursor-pointer select-none box-border",
                              selectedOid === c.id && "bg-accent/80 font-medium",
                              hashed &&
                                highlightSha &&
                                c.id.startsWith(highlightSha.slice(0, 7)) &&
                                "bg-emerald-500/10 ring-1 ring-inset ring-emerald-500/30",
                            )}
                          >
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              {/* Git Graph Node Dot & Branch Lines */}
                              <GitGraphCell
                                data={graphMap.get(c.id)}
                                rowHeight={28}
                                totalMaxLanes={totalMaxLanes}
                              />

                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  copySha(c.id);
                                }}
                                className="inline-flex items-center gap-1 rounded font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground shrink-0"
                                title={t("history.copySha", "Copy SHA")}
                              >
                                {c.short_id}
                                <Copy className="size-2.5 opacity-0 transition-opacity group-hover:opacity-100" />
                              </button>

                              {c.is_unpulled && (
                                <span
                                  className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.2 font-mono text-[10px] font-semibold text-amber-600 dark:text-amber-400 shrink-0"
                                  title={t(
                                    "history.unpulledCommitHint",
                                    "Commit mới trên Remote (chưa Pull vào nhánh cục bộ)",
                                  )}
                                >
                                  <ArrowDown className="size-2.5" />
                                  {t("history.remoteBadge", "Remote")}
                                </span>
                              )}
                              {c.is_unpushed && (
                                <span
                                  className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1 py-0.2 font-mono text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 shrink-0"
                                  title={t(
                                    "history.unpushedCommitHint",
                                    "Commit trên máy cục bộ chưa Push lên Remote",
                                  )}
                                >
                                  <ArrowUp className="size-2.5" />
                                </span>
                              )}

                              {c.refs.length > 0 && (
                                <div className="flex items-center gap-1 shrink-0">
                                  {c.refs.slice(0, 2).map((r) => (
                                    <RefBadge key={r} name={r} />
                                  ))}
                                  {c.refs.length > 2 && (
                                    <span className="text-[10px] text-muted-foreground">
                                      +{c.refs.length - 2}
                                    </span>
                                  )}
                                </div>
                              )}

                              <span className="truncate text-foreground text-xs">{c.summary}</span>
                            </div>

                            <div className="flex items-center gap-3 shrink-0 text-muted-foreground text-[11px] pl-2">
                              <span
                                className="truncate max-w-[130px]"
                                title={c.author_email || c.author_name}
                              >
                                {c.author_name}
                              </span>
                              <time
                                className="shrink-0"
                                title={formatFullDateTime(c.timestamp)}
                              >
                                {formatRelativeTime(c.timestamp * 1000)}
                              </time>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </div>

              {/* Resizable Divider for Commit Detail in Bottom Mode */}
              <ResizeHandle
                orientation="vertical"
                onResize={(deltaX) => {
                  setDetailWidth((w) => w - deltaX);
                }}
              />

              {/* Right Column: Commit Detail */}
              <div
                style={{ width: detailWidth }}
                className="max-w-[70%] h-full min-h-0 shrink-0 flex flex-col bg-background/50 overflow-hidden"
              >
                {commitDetailPanel ?? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
                    <HistoryIcon className="size-8 opacity-40" />
                    <span>
                      {t(
                        "history.selectPrompt",
                        "Select a commit on the left to view details and changed files",
                      )}
                    </span>
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* Right Column Mode: VS Code Style Inline Expandable List */
            <div
              ref={rightScrollRef}
              className="flex-1 overflow-y-auto scrollbar-thin"
            >
              {filtered.length === 0 ? (
                <CommitListEmpty loading={loading} t={t} />
              ) : (
                <ul className="divide-y divide-border/30">
                  {filtered.map((c) => {
                    const isExpanded = expandedOids.has(c.id);
                    const rowData = graphMap.get(c.id);
                    const numLanes = Math.max(totalMaxLanes + 1, (rowData?.maxLane ?? 0) + 1, 1);
                    const laneWidth = 14;
                    const graphWidth = numLanes * laneWidth;
                    const dotX = (rowData?.lane ?? 0) * laneWidth + laneWidth / 2;
                    const dotColor = rowData?.color ?? "currentColor";
                    const hasDownwardLine = (c.parent_ids?.length ?? 0) > 0 || (rowData?.lowerLines?.length ?? 0) > 0;
                    const commitDetail = commitDetailsMap[c.id] ?? commitDetailCacheRef.current[c.id] ?? (selectedOid === c.id ? detail : null);
                    const isCommitLoading = loadingOids.has(c.id) && !commitDetail;

                    return (
                      <li
                        key={c.id}
                        className={cn(
                          "group transition-colors select-none",
                          isExpanded && "bg-accent/40",
                        )}
                      >
                        {/* Main Commit Row Header */}
                        <div
                          onContextMenu={(event) => openCommitMenu(event, c)}
                          onClick={() => toggleCommitExpand(c)}
                          onMouseEnter={(e) => handleCommitMouseEnter(e, c)}
                          onMouseLeave={handleCommitMouseLeave}
                          className={cn(
                            "flex items-center gap-1.5 pl-1.5 pr-2 py-1.5 cursor-pointer hover:bg-accent/60 transition-colors",
                            isExpanded && "bg-accent/50",
                            hashed &&
                              highlightSha &&
                              c.id.startsWith(highlightSha.slice(0, 7)) &&
                              "bg-emerald-500/10 ring-1 ring-inset ring-emerald-500/30",
                          )}
                        >
                          {/* Git Graph Node Dot & Branch Lines */}
                          <div className="shrink-0">
                            <GitGraphCell
                              data={rowData}
                              rowHeight={24}
                              totalMaxLanes={totalMaxLanes}
                            />
                          </div>

                          {/* Status Badges */}
                          {c.is_unpulled && (
                            <span
                              className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1 py-0.2 font-mono text-[10px] font-semibold text-amber-600 dark:text-amber-400 shrink-0"
                              title={t("history.unpulledCommitHint", "Commit mới trên Remote")}
                            >
                              <ArrowDown className="size-2.5" />
                            </span>
                          )}
                          {c.is_unpushed && (
                            <span
                              className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1 py-0.2 font-mono text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 shrink-0"
                              title={t("history.unpushedCommitHint", "Commit chưa Push lên Remote")}
                            >
                              <ArrowUp className="size-2.5" />
                            </span>
                          )}

                          {/* Commit Summary (Primary) */}
                          <span
                            className="flex-1 truncate text-xs font-normal text-foreground"
                            title={c.summary}
                          >
                            {c.summary}
                          </span>

                          {/* Branch / Tag Badges */}
                          {c.refs.length > 0 && (
                            <div className="flex items-center gap-1 shrink-0">
                              {c.refs.slice(0, 2).map((r) => (
                                <RefBadge key={r} name={r} />
                              ))}
                              {c.refs.length > 2 && (
                                <span className="text-[10px] text-muted-foreground">
                                  +{c.refs.length - 2}
                                </span>
                              )}
                            </div>
                          )}

                          {/* Author name (VS Code style subtle at the right) */}
                          <span
                            className="shrink-0 text-xs text-muted-foreground/75 max-w-[110px] truncate"
                            title={c.author_email || c.author_name}
                          >
                            {c.author_name}
                          </span>

                          {/* Commit Time */}
                          <time
                            className="shrink-0 text-[11px] text-muted-foreground/60 whitespace-nowrap"
                            title={formatFullDateTime(c.timestamp)}
                          >
                            {formatRelativeTime(c.timestamp * 1000)}
                          </time>
                        </div>

                        {/* Inline Changed Files Expansion (Framer Motion Animation) */}
                        <AnimatePresence initial={false}>
                          {isExpanded && (
                            <motion.div
                              key={`inline-files-${c.id}`}
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: "auto", opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
                              className="overflow-hidden bg-muted/10 group/expanded"
                            >
                              <div className="flex gap-1.5 pl-1.5 pr-2">
                                {/* Continuous Git Graph Lane Line */}
                                <div style={{ width: graphWidth }} className="shrink-0 relative self-stretch">
                                  {hasDownwardLine && (
                                    <div
                                      style={{
                                        position: "absolute",
                                        left: dotX - 1,
                                        top: 0,
                                        bottom: 0,
                                        width: 2,
                                        backgroundColor: dotColor,
                                      }}
                                    />
                                  )}
                                  {rowData?.passingLanes.map((passing) => (
                                    <div
                                      key={`inline-pass-${passing.lane}`}
                                      style={{
                                        position: "absolute",
                                        left: passing.lane * laneWidth + laneWidth / 2 - 1,
                                        top: 0,
                                        bottom: 0,
                                        width: 2,
                                        backgroundColor: passing.color,
                                      }}
                                    />
                                  ))}
                                </div>

                                {/* Files list */}
                                <div className="relative flex-1 min-w-0 py-1 space-y-0.5">
                                  {/* Gray vertical guide line in front of the file list on hover */}
                                  <div
                                    aria-hidden="true"
                                    className="absolute -left-1 top-0.5 bottom-0.5 w-[1px] bg-muted-foreground/35 dark:bg-muted-foreground/45 opacity-0 group-hover/expanded:opacity-100 transition-opacity duration-150 pointer-events-none"
                                  />
                                  {isCommitLoading ? (
                                    <div className="py-2 text-xs text-muted-foreground animate-pulse pl-1">
                                      Loading changed files…
                                    </div>
                                  ) : (commitDetail?.files ?? []).length === 0 ? (
                                    <div className="py-2 text-xs text-muted-foreground italic pl-1">
                                      No changed files
                                    </div>
                                  ) : (
                                    (commitDetail?.files ?? []).map((file) => {
                                      const pathParts = file.path.replace(/\\/g, "/").split("/");
                                      const fileName = pathParts.pop() ?? file.path;
                                      const dirPath = pathParts.join("/");

                                      return (
                                        <div
                                          key={file.path}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            if (commitDetail && onSelectCommitFile) {
                                              onSelectCommitFile(commitDetail, file);
                                            }
                                          }}
                                          className={cn(
                                            "group/file flex items-center justify-between gap-2 px-2 py-1 rounded text-xs transition-colors cursor-pointer",
                                            selectedCommitFilePath === file.path
                                              ? "bg-primary/20 text-primary font-medium"
                                              : "hover:bg-accent/60 text-foreground/90",
                                          )}
                                          title={`${file.path} (${file.status})`}
                                        >
                                          <div className="flex items-center gap-2 min-w-0">
                                            <FileIcon name={fileName} className="size-3.5 shrink-0" />
                                            <span className="font-medium text-foreground truncate">{fileName}</span>
                                            {dirPath && (
                                              <span className="text-[11px] text-muted-foreground/60 truncate font-mono">
                                                {dirPath}
                                              </span>
                                            )}
                                          </div>
                                          <FileStatusBadge status={file.status as FileStatus} />
                                        </div>
                                      );
                                    })
                                  )}
                                </div>
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </>
      )}

      {commitMenu && createPortal(
        <CommitContextMenu
          key={`${repo.id}:${commitMenu.commit.id}:${commitMenu.x}:${commitMenu.y}`}
          x={commitMenu.x}
          y={commitMenu.y}
          disabled={commitActionBusy || !isRepoReady}
          onClose={() => setCommitMenu(null)}
          onCopy={() => { copySha(commitMenu.commit.id); setCommitMenu(null); }}
          remoteAvailable={Boolean(getRemoteCommitUrl(repoRemoteUrl, commitMenu.commit.id))}
          onExtra={(action) => { void runExtraCommitAction(commitMenu.commit, action); }}
          onAction={(action) => { void runCommitAction(commitMenu.commit, action); }}
        />,
        document.body,
      )}

      {commitDialog?.kind === "branch" && createPortal(
        <CreateBranchDialog
          key={`${repo.id}:${commitDialog.commit.id}`}
          open
          repoPath={repo.path}
          currentBranch={branches.find((branch) => branch.is_current)?.name ?? null}
          initialStartPoint={commitDialog.commit.id}
          branches={branches}
          onClose={() => setCommitDialog(null)}
          onCreated={() => onMutated?.()}
        />, document.body,
      )}
      {commitDialog && commitDialog.kind !== "branch" && createPortal(
        <CommitActionDialog
          key={`${repo.id}:${commitDialog.commit.id}:${commitDialog.kind}`}
          repoPath={repo.path}
          commit={commitDialog.commit}
          kind={commitDialog.kind}
          onClose={() => setCommitDialog(null)}
          onMutated={() => onMutated?.()}
        />, document.body,
      )}

      {/* Floating Hover Card for Commit Info (VS Code Style) */}
      {!commitMenu && hoveredCommit && hoverCoords && typeof document !== "undefined" && createPortal(
        <div
          onMouseEnter={() => {
            if (leaveTimeoutRef.current) {
              clearTimeout(leaveTimeoutRef.current);
              leaveTimeoutRef.current = null;
            }
          }}
          onMouseLeave={handleCommitMouseLeave}
          style={{
            position: "fixed",
            top: hoverCoords.top,
            left: hoverCoords.left,
            zIndex: 99999,
            width: 480,
            maxHeight: "80vh",
          }}
          className="rounded-lg border border-border/80 bg-popover/95 p-3.5 shadow-2xl backdrop-blur-md text-popover-foreground text-xs overflow-y-auto animate-in fade-in zoom-in-95 duration-150 select-text"
        >
          {/* Header: Author, relative time, full date */}
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap">
            <User className="size-3.5 text-muted-foreground shrink-0" />
            <span
              className="font-semibold text-foreground cursor-help hover:underline decoration-dotted"
              title={hoverDetail?.author_email ?? hoveredCommit.author_email}
            >
              {hoverDetail?.author_name ?? hoveredCommit.author_name}
            </span>
            <span className="text-muted-foreground/50">,</span>
            <Clock className="size-3 text-muted-foreground shrink-0 ml-0.5" />
            <span>{formatRelativeTime((hoverDetail?.timestamp ?? hoveredCommit.timestamp) * 1000)}</span>
            <span className="text-muted-foreground/70 truncate">
              ({formatFullDateTime(hoverDetail?.timestamp ?? hoveredCommit.timestamp)})
            </span>
          </div>

          {/* Title / Summary */}
          <div className="mt-2 text-sm font-semibold text-foreground leading-snug">
            {hoverDetail?.summary ?? hoveredCommit.summary}
          </div>

          {/* Body / Bullet points */}
          {hoverDetail?.body && (
            <div className="mt-2.5 space-y-1 text-xs text-foreground/90 leading-relaxed max-h-48 overflow-y-auto pr-1">
              {hoverDetail.body.split("\n").map((line, idx) => {
                const trimmed = line.trim();
                if (!trimmed) return <div key={idx} className="h-1" />;
                const isBullet = trimmed.startsWith("- ") || trimmed.startsWith("* ") || trimmed.startsWith("• ");
                const content = isBullet ? trimmed.replace(/^[-*•]\s*/, "") : trimmed;
                return (
                  <div key={idx} className={cn("flex items-start gap-1.5", isBullet && "pl-1.5")}>
                    {isBullet ? (
                      <span className="text-muted-foreground text-[10px] leading-4 select-none shrink-0">•</span>
                    ) : null}
                    <span className="flex-1 break-words leading-relaxed">{content}</span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Stats: X files changed, Y insertions(+), Z deletions(-) */}
          {(hoverDetail?.stats || (hoverDetail?.files && hoverDetail.files.length > 0)) && (
            <div className="mt-2.5 flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap border-t border-border/40 pt-2">
              <span className="font-medium text-foreground">
                {hoverDetail.stats?.files_changed ?? hoverDetail.files.length}{" "}
                {(hoverDetail.stats?.files_changed ?? hoverDetail.files.length) === 1 ? "file" : "files"} changed
              </span>
              {hoverDetail.stats && (hoverDetail.stats.insertions > 0 || hoverDetail.stats.deletions > 0) && (
                <>
                  <span>,</span>
                  <span className="font-medium text-emerald-600 dark:text-emerald-400">
                    {hoverDetail.stats.insertions} insertions(+)
                  </span>
                  {hoverDetail.stats.deletions > 0 && (
                    <>
                      <span>,</span>
                      <span className="font-medium text-red-600 dark:text-red-400">
                        {hoverDetail.stats.deletions} deletions(-)
                      </span>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {/* Branch / Tag Badges */}
          {(hoverDetail?.refs?.length || hoveredCommit.refs.length) ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {(hoverDetail?.refs ?? hoveredCommit.refs).map((r) => (
                <RefBadge key={r} name={r} />
              ))}
            </div>
          ) : null}

          {/* Footer: SHA | Open on GitHub */}
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/40 pt-2">
            <div className="flex items-center gap-2 text-xs">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  copySha(hoverDetail?.id ?? hoveredCommit.id);
                }}
                className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                title={t("history.detail.copySha", "Copy full SHA")}
              >
                <GitCommit className="size-3 text-primary" />
                <span>{(hoverDetail?.id ?? hoveredCommit.id).slice(0, 7)}</span>
                <Copy className="size-2.5 opacity-60" />
              </button>
              {repoRemoteUrl && getGitHubCommitUrl(repoRemoteUrl, hoverDetail?.id ?? hoveredCommit.id) && (
                <>
                  <span className="text-muted-foreground/40">|</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      const url = getGitHubCommitUrl(repoRemoteUrl, hoverDetail?.id ?? hoveredCommit.id);
                      if (url) openExternal(url);
                    }}
                    className="inline-flex items-center gap-1 text-xs text-sky-500 hover:text-sky-400 hover:underline transition-colors cursor-pointer"
                    title="Open commit on GitHub"
                  >
                    <Globe className="size-3" />
                    <span>Open on GitHub</span>
                    <ExternalLink className="size-2.5 opacity-70" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function RefBadge({ name }: { name: string }) {
  const isRemote = name.startsWith("origin/") || name.includes("/");
  const isLocalOrRemoteBranch =
    isRemote || name === "main" || name === "master" || name === "develop" || name === "dev";
  const Icon = isLocalOrRemoteBranch ? GitBranch : Tag;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded px-1 font-mono text-[10px]",
        isRemote
          ? "bg-purple-500/15 text-purple-700 dark:text-purple-300"
          : "bg-sky-500/10 text-sky-700 dark:text-sky-300",
      )}
      title={name}
    >
      <Icon className="size-2.5" />
      {name}
    </span>
  );
}

function CommitListEmpty({
  loading,
  t,
}: {
  loading: boolean;
  t: (key: string, fallback: string) => string;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-sm text-muted-foreground">
      <GitCommit className="size-6 opacity-50" />
      {loading ? t("common.loading", "Loading…") : t("history.empty", "No commits yet")}
    </div>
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
  onSelectCommitFile?: (commit: ipc.CommitDetail, file: ipc.FileDiff) => void;
  selectedCommitFilePath?: string | null;
}

function formatFullDateTime(timestampSec: number): string {
  try {
    const date = new Date(timestampSec * 1000);
    return date.toLocaleString(undefined, {
      month: "long",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function getGitHubCommitUrl(remoteUrl: string | null | undefined, commitSha: string): string | null {
  if (!remoteUrl) return null;
  const clean = remoteUrl.trim();
  let repoPath = "";
  if (clean.includes("github.com/")) {
    repoPath = clean.split("github.com/")[1] ?? "";
  } else if (clean.includes("github.com:")) {
    repoPath = clean.split("github.com:")[1] ?? "";
  }
  if (!repoPath) return null;
  repoPath = repoPath.replace(/\.git$/, "").replace(/\/$/, "");
  return `https://github.com/${repoPath}/commit/${commitSha}`;
}

async function openExternal(url: string) {
  try {
    const { open } = await import("@tauri-apps/plugin-shell");
    await open(url);
  } catch {
    window.open(url, "_blank");
  }
}

function getRemoteCommitUrl(remote: string | null, sha: string): string | null {
  if (!remote) return null;
  try {
    const normalized = remote.replace(/^git@([^:]+):/, "https://$1/");
    const url = new URL(normalized);
    if (url.hostname !== "github.com" && url.hostname !== "gitlab.com") return null;
    const path = url.pathname.replace(/\.git$/, "").replace(/\/$/, "");
    return `https://${url.hostname}${path}/${url.hostname === "gitlab.com" ? "-/commit" : "commit"}/${sha}`;
  } catch {
    return null;
  }
}

function CommitActionDialog({ repoPath, commit, kind, onClose, onMutated }: {
  repoPath: string;
  commit: ipc.CommitInfo;
  kind: "tag" | "compare";
  onClose: () => void;
  onMutated: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [patch, setPatch] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (kind !== "compare") return;
    let cancelled = false;
    ipc.history.compareToHead(repoPath, commit.id)
      .then((result) => { if (!cancelled) setPatch(result); })
      .catch((reason) => { if (!cancelled) setError(notify.fromError(reason)); });
    return () => { cancelled = true; };
  }, [repoPath, commit.id, kind]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [busy, onClose]);
  async function createTag(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      // Check before creation: do not silently replace an existing tag.
      const tags = await ipc.tags.list(repoPath);
      if (tags.some((tag) => tag.name === name.trim())) throw new Error(t("history.tagExists", "A tag with this name already exists."));
      await ipc.tags.create({ repo_path: repoPath, name: name.trim(), target_oid: commit.id });
      notify.success(t("history.tagCreated", "Created tag {{name}} at {{sha}}", { name: name.trim(), sha: commit.short_id }));
      onMutated();
      onClose();
    } catch (reason) {
      setError(notify.fromError(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => { if (!busy) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="commit-action-title" className={cn("flex max-h-[85vh] w-full flex-col rounded-xl border border-border bg-background shadow-xl", kind === "compare" ? "max-w-5xl" : "max-w-md")} onClick={(event) => event.stopPropagation()}>
        <header className="flex items-center justify-between border-b border-border p-3">
          <h2 id="commit-action-title" className="text-sm font-medium">{kind === "compare" ? t("history.compareTitle", "{{sha}} -> HEAD", { sha: commit.short_id }) : t("history.tagTitle", "Create tag at {{sha}}", { sha: commit.short_id })}</h2>
          <button type="button" disabled={busy} onClick={onClose} aria-label={t("common.close", "Close")}><X className="size-4" /></button>
        </header>
        {error && <p role="alert" className="p-3 text-sm text-destructive">{error}</p>}
        {kind === "compare" ? (
          <pre tabIndex={0} className="min-h-0 overflow-auto p-4 font-mono text-xs select-text">{patch === null ? (error ? "" : t("common.loading", "Loading?")) : patch || t("history.noDifferences", "No differences from HEAD.")}</pre>
        ) : (
          <form onSubmit={(event) => { void createTag(event); }} className="space-y-3 p-4">
            <label className="block text-xs">{t("history.tagName", "Tag name (lightweight)")}
              <input autoFocus value={name} onChange={(event) => setName(event.target.value)} disabled={busy} placeholder="v1.0.0" className="mt-1 w-full rounded border border-border bg-background px-3 py-2 text-sm" />
            </label>
            <button type="submit" disabled={busy || !name.trim()} className="rounded bg-primary px-3 py-2 text-xs text-primary-foreground disabled:opacity-50">{busy ? t("common.loading", "Loading?") : t("history.createTag", "Create tag at commit...")}</button>
          </form>
        )}
      </section>
    </div>
  );
}

function CommitContextMenu({ x, y, disabled, onClose, onCopy, onAction, onExtra, remoteAvailable }: {
  x: number;
  y: number;
  disabled: boolean;
  onClose: () => void;
  onCopy: () => void;
  remoteAvailable: boolean;
  onExtra: (action: ExtraCommitAction) => void;
  onAction: (action: "cherryPick" | "revert" | "soft" | "mixed" | "hard") => void;
}) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  useEffect(() => {
    const rect = menuRef.current?.getBoundingClientRect();
    if (rect) setPosition({
      left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)),
    });
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const dismiss = (event: Event) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", keydown);
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", keydown);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", onClose);
    };
  }, [x, y, onClose]);
  const itemClass = "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent focus:bg-accent focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed";
  return (
    <div ref={menuRef} role="menu" aria-label={t("nav.history")} style={position}
      onContextMenu={(event) => event.preventDefault()}
      className="fixed z-[100000] w-60 max-h-[calc(100vh-16px)] overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-xl">
      <button type="button" role="menuitem" className={itemClass} onClick={onCopy}><Copy className="size-3.5" />{t("history.detail.copySha", "Copy full SHA")}</button>
      <button type="button" role="menuitem" className={itemClass} onClick={() => onExtra("copyMessage")}><Copy className="size-3.5" />{t("history.copyMessage", "Copy commit message")}</button>
      <button type="button" role="menuitem" className={itemClass} disabled={!remoteAvailable} onClick={() => onExtra("openRemote")}><ExternalLink className="size-3.5" />{t("history.openRemote", "Open on GitHub / GitLab")}</button>
      <div role="separator" className="my-1 border-t border-border" />
      <button type="button" role="menuitem" className={itemClass} disabled={disabled} onClick={() => onExtra("branch")}><GitBranch className="size-3.5" />{t("history.createBranch", "Create branch from commit...")}</button>
      <button type="button" role="menuitem" className={itemClass} disabled={disabled} onClick={() => onExtra("tag")}><Tag className="size-3.5" />{t("history.createTag", "Create tag at commit...")}</button>
      <button type="button" role="menuitem" className={itemClass} onClick={() => onExtra("compare")}><Columns2 className="size-3.5" />{t("history.compareHead", "Compare with HEAD")}</button>
      <button type="button" role="menuitem" className={itemClass} disabled={disabled} onClick={() => onExtra("checkout")}><GitCommit className="size-3.5" />{t("history.checkoutCommit", "Checkout commit...")}</button>
      <div role="separator" className="my-1 border-t border-border" />
      <button type="button" role="menuitem" className={itemClass} disabled={disabled} onClick={() => onAction("cherryPick")}><CherryIcon className="size-3.5" />{t("history.detail.pickAction", "Cherry-pick onto HEAD")}</button>
      <button type="button" role="menuitem" className={itemClass} disabled={disabled} onClick={() => onAction("revert")}><Undo2 className="size-3.5" />{t("history.detail.revertAction", "Revert this commit")}</button>
      <div role="separator" className="my-1 border-t border-border" />
      {(["soft", "mixed", "hard"] as const).map((kind) => (
        <button key={kind} type="button" role="menuitem" disabled={disabled} className={cn(itemClass, kind === "hard" && "text-destructive")} onClick={() => onAction(kind)}>
          <RotateCcw className="size-3.5" />Reset ({kind})...
        </button>
      ))}
    </div>
  );
}

function CommitDetailPanel({
  detail,
  loading,
  repoPath,
  shortId,
  refreshKey = 0,
  onClose,
  onSelectCommitFile,
  selectedCommitFilePath,
}: DetailProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<string | null>(null);
  const detailHeaderRef = useRef<HTMLDivElement>(null);
  const detailHeight = useSettingsStore((state) => state.historyDetailHeight);
  const setDetailHeight = useSettingsStore((state) => state.setHistoryDetailHeight);
  const isDescriptionCollapsed = useSettingsStore((s) => s.historyDescCollapsed);
  const setHistoryDescCollapsed = useSettingsStore((s) => s.setHistoryDescCollapsed);
  const [copiedSha, setCopiedSha] = useState(false);

  const toggleDescription = () => {
    setHistoryDescCollapsed((prev) => !prev);
  };

  // Re-fetch detail when refreshKey changes (e.g. after push) to update refs
  const [localDetail, setLocalDetail] = useState(detail);
  useEffect(() => {
    setLocalDetail(detail);
  }, [detail]);

  const [gitHubUrl, setGitHubUrl] = useState<string | null>(null);

  useEffect(() => {
    const commitId = localDetail?.id;
    if (!commitId || !repoPath) {
      setGitHubUrl(null);
      return;
    }
    ipc.git
      .remotes(repoPath)
      .then((remotes) => {
        const origin = remotes.find((r) => r.name === "origin") ?? remotes[0];
        if (origin?.url) {
          setGitHubUrl(getGitHubCommitUrl(origin.url, commitId));
        }
      })
      .catch(() => setGitHubUrl(null));
  }, [repoPath, localDetail?.id]);

  const openOnGitHub = async () => {
    if (!gitHubUrl) return;
    try {
      const { open } = await import("@tauri-apps/plugin-shell");
      await open(gitHubUrl);
    } catch {
      window.open(gitHubUrl, "_blank");
    }
  };

  useEffect(() => {
    if (!detail || refreshKey === 0) return;
    setBusy("refresh");
    ipc.history
      .show(repoPath, detail.id)
      .then((d) => {
        setLocalDetail(d);
      })
      .catch(() => {})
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

  function copyFull() {
    if (!localDetail) return;
    navigator.clipboard
      .writeText(localDetail.id)
      .then(() => {
        setCopiedSha(true);
        setTimeout(() => setCopiedSha(false), 1800);
        notify.success(t("history.detail.copySha", "Copied full SHA"));
      })
      .catch(() => notify.error(t("common.copyFailed", "Copy failed")));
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
      notify.error(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background text-foreground select-text">
      {/* Top Header Card (VS Code Style) */}
      <div
        ref={detailHeaderRef}
        style={{ height: detailHeight, maxHeight: "max(0px, calc(100% - 112px))" }}
        className="shrink-0 overflow-y-auto border-b border-border/60 bg-muted/10 p-3"
      >
        {/* Row 1: Author, relative time, full date, controls */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap min-w-0">
            <User className="size-3.5 text-muted-foreground shrink-0" />
            <span className="font-semibold text-foreground">
              {localDetail?.author_name ?? (loading ? "Loading…" : "")}
            </span>
            {localDetail?.author_email && (
              <span className="text-[11px] text-muted-foreground/70 truncate">
                &lt;{localDetail.author_email}&gt;
              </span>
            )}
            <span className="text-muted-foreground/50">,</span>
            <Clock className="size-3 text-muted-foreground shrink-0 ml-0.5" />
            <span>{localDetail ? formatRelativeTime(localDetail.timestamp * 1000) : ""}</span>
            {localDetail && (
              <span className="text-muted-foreground/70 truncate">
                ({formatFullDateTime(localDetail.timestamp)})
              </span>
            )}
          </div>

          {/* Header Controls: Collapse/Expand description & Close */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={toggleDescription}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
              title={
                isDescriptionCollapsed
                  ? t("history.detail.expandDesc", "Expand description")
                  : t("history.detail.collapseDesc", "Collapse description")
              }
            >
              {isDescriptionCollapsed ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <ChevronUp className="size-3.5" />
              )}
            </button>
            <button
              onClick={onClose}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors shrink-0 cursor-pointer"
              title={t("common.close", "Close")}
              aria-label={t("common.close", "Close")}
            >
              <X className="size-3.5" />
            </button>
          </div>
        </div>

        {/* Loading placeholder */}
        {loading && !localDetail ? (
          <div className="mt-2 text-xs text-muted-foreground animate-pulse">
            {t("history.detail.loading", "Loading commit…")}
          </div>
        ) : localDetail ? (
          <div className="mt-2">
            {/* Commit Title / Summary */}
            <div
              className={cn(
                "text-sm font-semibold text-foreground leading-snug",
                isDescriptionCollapsed && "truncate cursor-pointer hover:text-primary select-none",
              )}
              onClick={isDescriptionCollapsed ? toggleDescription : undefined}
              title={isDescriptionCollapsed ? "Click to expand description" : undefined}
            >
              {localDetail.summary || t("history.detail.noSummary", "(no message)")}
            </div>

            {!isDescriptionCollapsed && (
              <>
                {/* Commit Message Body (Formatted Bullet Points) */}
                {localDetail.body && (
                  <div className="mt-2 space-y-1 text-xs text-foreground/90 leading-relaxed max-h-56 overflow-y-auto pr-1">
                    {localDetail.body.split("\n").map((line, idx) => {
                      const trimmed = line.trim();
                      if (!trimmed) return <div key={idx} className="h-1.5" />;
                      const isBullet = trimmed.startsWith("- ") || trimmed.startsWith("* ") || trimmed.startsWith("• ");
                      const content = isBullet ? trimmed.replace(/^[-*•]\s*/, "") : trimmed;
                      return (
                        <div key={idx} className={cn("flex items-start gap-1.5", isBullet && "pl-1.5")}>
                          {isBullet ? (
                            <span className="text-muted-foreground text-[10px] leading-4 select-none shrink-0">•</span>
                          ) : null}
                          <span className="flex-1 break-words leading-relaxed">{content}</span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Diff Stats Line: X files changed, Y insertions(+), Z deletions(-) */}
                {(localDetail.stats || localDetail.files.length > 0) && (
                  <div className="mt-2.5 flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap">
                    <span className="font-medium text-foreground">
                      {localDetail.stats?.files_changed ?? localDetail.files.length}{" "}
                      {(localDetail.stats?.files_changed ?? localDetail.files.length) === 1 ? "file" : "files"} changed
                    </span>
                    {localDetail.stats && (localDetail.stats.insertions > 0 || localDetail.stats.deletions > 0) && (
                      <>
                        <span>,</span>
                        <span className="font-medium text-emerald-600 dark:text-emerald-400">
                          {localDetail.stats.insertions} insertions(+)
                        </span>
                        {localDetail.stats.deletions > 0 && (
                          <>
                            <span>,</span>
                            <span className="font-medium text-red-600 dark:text-red-400">
                              {localDetail.stats.deletions} deletions(-)
                            </span>
                          </>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* Branches / Tags Ref Pills */}
                {localDetail.refs.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {localDetail.refs.map((r) => (
                      <RefBadge key={r} name={r} />
                    ))}
                  </div>
                )}

                {/* Parents info */}
                {localDetail.parent_ids && localDetail.parent_ids.length > 0 && (
                  <div className="mt-1.5 flex items-center gap-1 text-[10px] text-muted-foreground font-mono">
                    <GitFork className="size-2.5" />
                    <span>{t("history.detail.parents", "Parents")}:</span>
                    {localDetail.parent_ids.map((p: string) => (
                      <span key={p} className="rounded bg-muted/60 px-1 py-0.2 text-foreground/70">
                        {p.slice(0, 7)}
                      </span>
                    ))}
                  </div>
                )}
              </>
            )}

            {/* Footer Toolbar: Short SHA | Open on GitHub */}
            <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/40 pt-2.5 flex-wrap">
              <div className="flex items-center gap-2 text-xs">
                <button
                  onClick={copyFull}
                  className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                  title={t("history.detail.copySha", "Copy full SHA")}
                >
                  <GitCommit className="size-3 text-primary" />
                  <span>{shortId}</span>
                  {copiedSha ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3 opacity-60" />}
                </button>
                {gitHubUrl && (
                  <>
                    <span className="text-muted-foreground/40">|</span>
                    <button
                      onClick={openOnGitHub}
                      className="inline-flex items-center gap-1 text-xs text-sky-500 hover:text-sky-400 hover:underline transition-colors cursor-pointer"
                      title="Open commit on GitHub"
                    >
                      <Globe className="size-3" />
                      <span>Open on GitHub</span>
                      <ExternalLink className="size-2.5 opacity-70" />
                    </button>
                  </>
                )}
              </div>


            </div>
          </div>
        ) : null}
      </div>

      {localDetail && (
        <ResizeHandle
          orientation="horizontal"
          onResize={(delta) => {
            const header = detailHeaderRef.current;
            if (!header) return;
            const available = Math.max(150, (header.parentElement?.clientHeight ?? 262) - 112);
            setDetailHeight(Math.min(available, header.getBoundingClientRect().height + delta));
          }}
        />
      )}

      {/* Changed Files List Section */}
      {localDetail && (
        <FileGroupList
          key={localDetail.id}
          files={localDetail.files}
          onCheckout={checkoutFile}
          onSelectFile={(f) => onSelectCommitFile?.(localDetail, f)}
          selectedPath={selectedCommitFilePath}
          busy={busy}
          t={t}
        />
      )}
    </div>
  );
}

// ----- File group list (IntelliJ Style Compact & Smart) -----

type FileStatus = "added" | "deleted" | "modified" | "renamed";

const FILE_STATUS_CONFIG: Record<FileStatus, { label: string; className: string }> = {
  modified: { label: "M", className: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
  added: { label: "A", className: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" },
  deleted: { label: "D", className: "bg-red-500/15 text-red-600 dark:text-red-400" },
  renamed: { label: "R", className: "bg-sky-500/15 text-sky-600 dark:text-sky-400" },
};

function FileStatusBadge({ status }: { status: FileStatus }) {
  const config = FILE_STATUS_CONFIG[status];
  if (!config) return null;
  return (
    <span
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded font-mono text-[10px] font-bold",
        config.className,
      )}
    >
      {config.label}
    </span>
  );
}

function FileHoverActions({
  path,
  copiedPath,
  busy,
  onCopyPath,
  onCheckout,
  t,
}: {
  path: string;
  copiedPath: string | null;
  busy: string | null;
  onCopyPath: (p: string) => void;
  onCheckout: (p: string) => void;
  t: (key: string, fallback: string, opts?: Record<string, unknown>) => string;
}) {
  return (
    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
      <button
        onClick={(e) => {
          e.stopPropagation();
          onCopyPath(path);
        }}
        className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
        title={t("history.copyPath", "Copy relative file path")}
      >
        {copiedPath === path ? (
          <Check className="size-3 text-emerald-500" />
        ) : (
          <Copy className="size-3" />
        )}
      </button>
      <button
        onClick={(e) => {
          e.stopPropagation();
          onCheckout(path);
        }}
        disabled={busy !== null}
        className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
        title={t("history.detail.revertToWorking", "Restore file to working tree")}
      >
        {busy === `file-${path}` ? (
          <RefreshCw className="size-3 animate-spin" />
        ) : (
          <RotateCcw className="size-3" />
        )}
      </button>
    </div>
  );
}

interface FileGroupListProps {
  files: ipc.FileDiff[];
  onCheckout: (path: string) => void;
  onSelectFile?: (file: ipc.FileDiff) => void;
  selectedPath?: string | null;
  busy: string | null;
  t: (key: string, fallback: string, opts?: Record<string, unknown>) => string;
}

type CompactFileTreeNode = CompactTreeNode<ipc.FileDiff>;
const buildCompactFileTree = buildCompactTree<ipc.FileDiff>;

function HistoryTreeRow({
  node,
  depth = 0,
  selectedPath,
  collapsedFolders,
  onToggleFolder,
  onSelectFile,
  onCheckout,
  copiedPath,
  onCopyPath,
  busy,
  t,
}: {
  node: CompactFileTreeNode;
  depth?: number;
  selectedPath?: string | null;
  collapsedFolders: Record<string, boolean>;
  onToggleFolder: (path: string) => void;
  onSelectFile?: (file: ipc.FileDiff) => void;
  onCheckout: (path: string) => void;
  copiedPath: string | null;
  onCopyPath: (p: string) => void;
  busy: string | null;
  t: (key: string, fallback: string, opts?: Record<string, unknown>) => string;
}) {
  const [childLimit, setChildLimit] = useState<number>(50);


  if (!node.isFolder && node.file) {
    const isSelected = selectedPath === node.file.path;
    return (
      <li
        style={{ paddingLeft: `${depth * 12 + 12}px` }}
        onClick={() => onSelectFile?.(node.file!)}
        className={cn(
          "group flex items-center justify-between gap-2 pr-3 py-1 text-xs transition-colors cursor-pointer select-none",
          isSelected
            ? "bg-primary/15 font-medium border-l-2 border-primary"
            : "hover:bg-accent/60",
        )}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1 font-mono text-[11px]">
          <FileStatusBadge status={node.file.status as FileStatus} />
          <span
            className={cn(
              "font-medium truncate",
              isSelected ? "text-primary font-bold" : "text-foreground",
            )}
          >
            {node.name}
          </span>
          {node.file.old_path && node.file.old_path !== node.file.path && (
            <span className="text-[10px] text-muted-foreground/60 truncate">
              (← {node.file.old_path})
            </span>
          )}
        </div>

        <FileHoverActions
          path={node.file!.path}
          copiedPath={copiedPath}
          busy={busy}
          onCopyPath={onCopyPath}
          onCheckout={onCheckout}
          t={t}
        />
      </li>
    );
  }

  const isCollapsed = Boolean(collapsedFolders[node.path]);
  const childrenToDisplay = node.children.slice(0, childLimit);

  return (
    <div className="flex flex-col">
      <div
        style={{ paddingLeft: `${depth * 12 + 8}px` }}
        className="group flex cursor-pointer items-center gap-1.5 rounded-md py-1 pr-3 text-xs hover:bg-accent/40 transition-colors select-none"
        onClick={() => onToggleFolder(node.path)}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFolder(node.path);
          }}
          className="flex size-4 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <ChevronRight className={cn("size-3 transition-transform", !isCollapsed && "rotate-90")} />
        </button>

        {isCollapsed ? (
          <Folder className="size-3.5 text-amber-500/80 shrink-0" />
        ) : (
          <FolderOpen className="size-3.5 text-amber-500 shrink-0" />
        )}

        <span className="font-mono text-xs font-medium truncate flex-1 text-foreground/90">
          {node.name}
        </span>

        <span className="text-[10px] text-muted-foreground font-mono bg-muted/60 px-1 rounded shrink-0">
          {node.allPaths.length}
        </span>
      </div>

      {!isCollapsed && (
        <div className="flex flex-col">
          {childrenToDisplay.map((child) => (
            <HistoryTreeRow
              key={child.id}
              node={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              collapsedFolders={collapsedFolders}
              onToggleFolder={onToggleFolder}
              onSelectFile={onSelectFile}
              onCheckout={onCheckout}
              copiedPath={copiedPath}
              onCopyPath={onCopyPath}
              busy={busy}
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

function FileGroupList({
  files,
  onCheckout,
  onSelectFile,
  selectedPath,
  busy,
  t,
}: FileGroupListProps) {
  const [filter, setFilter] = useState("");
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [limitCount, setLimitCount] = useState(100);
  const viewMode = useSettingsStore((s) => s.historyViewMode);
  const toggleViewMode = useSettingsStore((s) => s.setHistoryViewMode);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});

  const fileScrollRef = useRef<HTMLDivElement>(null);
  const [fileScrollTop, setFileScrollTop] = useState(0);
  const [fileViewportHeight, setFileViewportHeight] = useState(300);

  useEffect(() => {
    const el = fileScrollRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.height > 0) {
          setFileViewportHeight(entry.contentRect.height);
        }
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [viewMode]);

  useEffect(() => {
    setLimitCount(100);
  }, [files]);

  const filteredFiles = useMemo(() => {
    if (!filter.trim()) return files;
    const q = filter.toLowerCase();
    return files.filter(
      (f) =>
        f.path.toLowerCase().includes(q) ||
        (f.old_path && f.old_path.toLowerCase().includes(q)),
    );
  }, [files, filter]);

  const treeNodes = useMemo(() => {
    if (viewMode !== "tree") return [];
    return buildCompactFileTree(filteredFiles);
  }, [filteredFiles, viewMode]);

  const stats = useMemo(() => {
    let added = 0;
    let modified = 0;
    let deleted = 0;
    let renamed = 0;
    for (const f of files) {
      if (f.status === "added") added++;
      else if (f.status === "modified") modified++;
      else if (f.status === "deleted") deleted++;
      else if (f.status === "renamed") renamed++;
    }
    return { added, modified, deleted, renamed };
  }, [files]);

  // Virtual calculations for detail file flat list
  const DETAIL_FILE_ROW_HEIGHT = 28;
  const totalFileHeight = filteredFiles.length * DETAIL_FILE_ROW_HEIGHT;
  const clampedFileScrollTop = Math.min(fileScrollTop, Math.max(0, totalFileHeight - fileViewportHeight));
  const fileStartIndex = Math.max(0, Math.floor(clampedFileScrollTop / DETAIL_FILE_ROW_HEIGHT) - 8);
  const fileVisibleCount = Math.ceil(fileViewportHeight / DETAIL_FILE_ROW_HEIGHT) + 16;
  const fileEndIndex = Math.min(filteredFiles.length, fileStartIndex + fileVisibleCount);
  const fileVisibleItems = filteredFiles.slice(fileStartIndex, fileEndIndex);
  const fileOffsetY = fileStartIndex * DETAIL_FILE_ROW_HEIGHT;

  useLayoutEffect(() => {
    if (fileScrollRef.current) fileScrollRef.current.scrollTop = 0;
    setFileScrollTop(0);
  }, [files, filter, viewMode]);

  function copyPath(p: string) {
    navigator.clipboard
      .writeText(p)
      .then(() => {
        setCopiedPath(p);
        setTimeout(() => setCopiedPath(null), 1500);
        notify.success(t("history.pathCopied", "Copied path: {{path}}", { path: p }));
      })
      .catch(() => notify.error(t("common.copyFailed", "Copy failed")));
  }

  return (

    <div className="flex flex-1 min-h-0 flex-col overflow-hidden bg-background">
      {/* Header bar: Changed files summary & stats & view mode switcher */}
      <div className="flex items-center justify-between border-b border-border/50 bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground shrink-0">
        <div className="flex items-center gap-1.5">
          <span className="font-semibold text-foreground">
            {t("history.detail.filesChanged", "{{count}} file(s) changed", {
              count: files.length,
            })}
          </span>
          <div className="flex items-center gap-1 text-[10px] font-mono">
            {stats.modified > 0 && (
              <span className="rounded bg-amber-500/10 px-1 text-amber-700 dark:text-amber-300">
                ~{stats.modified}
              </span>
            )}
            {stats.added > 0 && (
              <span className="rounded bg-emerald-500/10 px-1 text-emerald-700 dark:text-emerald-300">
                +{stats.added}
              </span>
            )}
            {stats.deleted > 0 && (
              <span className="rounded bg-red-500/10 px-1 text-red-700 dark:text-red-300">
                -{stats.deleted}
              </span>
            )}
            {stats.renamed > 0 && (
              <span className="rounded bg-sky-500/10 px-1 text-sky-700 dark:text-sky-300">
                →{stats.renamed}
              </span>
            )}
          </div>
        </div>

        {/* View mode toggle (List / Tree) */}
        <div className="flex items-center gap-1.5">
          <div className="flex items-center rounded border border-border/60 bg-muted/40 p-0.5">
            <button
              onClick={() => toggleViewMode("list")}
              className={cn(
                "rounded px-1.5 py-0.5 transition-colors cursor-pointer",
                viewMode === "list"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
              title={t("changes.listView", "View as list")}
              aria-label={t("changes.listView", "View as list")}
            >
              <List className="size-3" />
            </button>
            <button
              onClick={() => toggleViewMode("tree")}
              className={cn(
                "rounded px-1.5 py-0.5 transition-colors cursor-pointer",
                viewMode === "tree"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
              title={t("changes.treeView", "View as tree")}
              aria-label={t("changes.treeView", "View as tree")}
            >
              <FolderTree className="size-3" />
            </button>
          </div>

          {viewMode === "tree" && (
            <div className="flex items-center gap-1 text-[10px]">
              <button
                onClick={() => setCollapsedFolders({})}
                className="text-muted-foreground hover:text-foreground underline cursor-pointer"
              >
                {t("common.expandAll", "Expand all")}
              </button>
              <span className="text-muted-foreground/40">•</span>
              <button
                onClick={() => setCollapsedFolders(collectFolderPaths(treeNodes))}
                className="text-muted-foreground hover:text-foreground underline cursor-pointer"
              >
                {t("common.collapseAll", "Collapse all")}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Filter search bar when > 4 files */}
      {files.length > 4 && (
        <div className="border-b border-border/40 px-2.5 py-1 bg-muted/10 shrink-0">
          <div className="relative flex items-center">
            <Search className="absolute left-2 size-2.5 text-muted-foreground" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t("history.filterFiles", "Filter changed files…")}
              className="h-5.5 w-full rounded border border-border/50 bg-background pl-5 pr-5 text-[11px] outline-none ring-primary/40 focus:ring-1"
            />
            {filter && (
              <button
                onClick={() => setFilter("")}
                className="absolute right-1 text-muted-foreground hover:text-foreground"
              >
                <X className="size-2.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* File items list / Tree */}
      <div
        ref={fileScrollRef}
        onScroll={(e) => setFileScrollTop(e.currentTarget.scrollTop)}
        className="min-h-0 flex-1 overflow-y-auto scrollbar-thin"
      >
        {filteredFiles.length === 0 ? (
          <div className="px-3 py-4 text-center text-xs text-muted-foreground">
            {t("empty.noMatchingFiles", "No matching files")}
          </div>
        ) : viewMode === "tree" ? (
          <div className="p-1 flex flex-col gap-0.5">
            {treeNodes.slice(0, limitCount).map((node) => (
              <HistoryTreeRow
                key={node.id}
                node={node}
                depth={0}
                selectedPath={selectedPath}
                collapsedFolders={collapsedFolders}
                onToggleFolder={(path) =>
                  setCollapsedFolders((p) => ({ ...p, [path]: !p[path] }))
                }
                onSelectFile={onSelectFile}
                onCheckout={onCheckout}
                copiedPath={copiedPath}
                onCopyPath={copyPath}
                busy={busy}
                t={t}
              />
            ))}
            {treeNodes.length > limitCount && (
              <div className="p-2 text-center">
                <button
                  type="button"
                  onClick={() => setLimitCount((prev) => prev + 100)}
                  className="text-xs text-primary font-medium hover:underline py-1 px-3 rounded bg-muted/40 hover:bg-muted/80 transition-colors cursor-pointer"
                >
                  {t("common.showMoreFiles", "Show more ({{remaining}} remaining)", {
                    remaining: treeNodes.length - limitCount,
                  })}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div style={{ height: `${totalFileHeight}px`, position: "relative" }}>
            <ul
              style={{
                transform: `translateY(${fileOffsetY}px)`,
                position: "absolute",
                left: 0,
                right: 0,
                top: 0,
              }}
              className="divide-y divide-border/20"
            >
              {fileVisibleItems.map((f) => {
                const lastSlash = f.path.lastIndexOf("/");
                const dir = lastSlash >= 0 ? f.path.slice(0, lastSlash + 1) : "";
                const filename = lastSlash >= 0 ? f.path.slice(lastSlash + 1) : f.path;
                const isSelected = selectedPath === f.path;

                return (
                  <li
                    key={`${f.old_path ?? f.path}-${f.status}`}
                    onClick={() => onSelectFile?.(f)}
                    style={{ height: `${DETAIL_FILE_ROW_HEIGHT}px` }}
                    className={cn(
                      "group flex items-center justify-between gap-2 px-3 text-xs transition-colors cursor-pointer select-none box-border",
                      isSelected
                        ? "bg-primary/15 font-medium border-l-2 border-primary"
                        : "hover:bg-accent/60",
                    )}
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1 font-mono text-[11px]">
                      <FileStatusBadge status={f.status as FileStatus} />

                      <div className="truncate flex items-baseline gap-1.5 min-w-0">
                        <span
                          title={f.path}
                          className={cn(
                            "min-w-0 truncate font-medium",
                            isSelected ? "text-primary font-bold" : "text-foreground",
                          )}
                        >
                          {filename}
                        </span>
                        {dir && (
                          <span className="text-[10px] text-muted-foreground/60 truncate font-mono">
                            {dir}
                          </span>
                        )}
                        {f.old_path && f.old_path !== f.path && (
                          <span className="text-[10px] text-muted-foreground/60 truncate">
                            (← {f.old_path})
                          </span>
                        )}
                      </div>
                    </div>

                    <FileHoverActions
                      path={f.path}
                      copiedPath={copiedPath}
                      busy={busy}
                      onCopyPath={copyPath}
                      onCheckout={onCheckout}
                      t={t}
                    />
                  </li>
                );
              })}

            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
