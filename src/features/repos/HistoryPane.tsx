import { useEffect, useMemo, useRef, useState } from "react";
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
} from "lucide-react";
import { confirmAction } from "@/lib/confirm";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";
import { formatRelativeTime, cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { notify } from "@/lib/toast";
import { AnimatePresence } from "framer-motion";
import { computeCommitGraph } from "./gitGraph";
import { GitGraphCell } from "./GitGraphCell";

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
  onTogglePlacement?: () => void;
  bottomSpan?: "right_of_changes" | "full_width";
  onToggleBottomSpan?: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  onSelectCommitFile?: (commit: ipc.CommitDetail, file: ipc.FileDiff) => void;
  selectedCommitFilePath?: string | null;
}

const BOTTOM_ROW_HEIGHT = 28;
const RIGHT_ROW_HEIGHT = 56;
const OVERSCAN = 12;

export function HistoryPane({
  activeRepoId,
  refreshKey = 0,
  highlightSha = null,
  onMutated,
  isRepoReady = false,
  placement = "right",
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
  const [allRefs, setAllRefs] = useState(false);
  const [selectedOid, setSelectedOid] = useState<string | null>(null);
  const [detail, setDetail] = useState<ipc.CommitDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [hashed, setHashed] = useState(false);
  const fadeTimerRef = useRef<number | null>(null);

  // Virtual scrolling state & refs for Bottom and Right modes
  const bottomScrollRef = useRef<HTMLDivElement>(null);
  const [bottomScrollTop, setBottomScrollTop] = useState(0);
  const [bottomViewportHeight, setBottomViewportHeight] = useState(400);

  const rightScrollRef = useRef<HTMLDivElement>(null);
  const [rightScrollTop, setRightScrollTop] = useState(0);
  const [rightViewportHeight, setRightViewportHeight] = useState(600);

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

  useEffect(() => {
    const el = rightScrollRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.height > 0) {
          setRightViewportHeight(entry.contentRect.height);
        }
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [placement, selectedOid]);

  async function refresh() {
    if (!repo) return;
    setLoading(true);
    // const minDelay = new Promise((resolve) => setTimeout(resolve, 400));
    try {
      const [l] = await Promise.all([
        ipc.repos.commitLog(repo.path, 300, null, allRefs),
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
      .commitLog(repo.path, 300, null, allRefs)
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

  // Compute graph lanes and lines for the commit history
  const graphMap = useMemo(() => computeCommitGraph(filtered), [filtered]);
  const totalMaxLanes = useMemo(() => {
    let max = 0;
    for (const item of graphMap.values()) {
      if (item.maxLane > max) max = item.maxLane;
    }
    return max;
  }, [graphMap]);

  // Virtual slicing calculations for bottom mode
  const totalBottomHeight = filtered.length * BOTTOM_ROW_HEIGHT;
  const bottomStartIndex = Math.max(0, Math.floor(bottomScrollTop / BOTTOM_ROW_HEIGHT) - OVERSCAN);
  const bottomVisibleCount = Math.ceil(bottomViewportHeight / BOTTOM_ROW_HEIGHT) + OVERSCAN * 2;
  const bottomEndIndex = Math.min(filtered.length, bottomStartIndex + bottomVisibleCount);
  const bottomVisibleItems = filtered.slice(bottomStartIndex, bottomEndIndex);
  const bottomOffsetY = bottomStartIndex * BOTTOM_ROW_HEIGHT;

  // Virtual slicing calculations for right mode
  const totalRightHeight = filtered.length * RIGHT_ROW_HEIGHT;
  const rightStartIndex = Math.max(0, Math.floor(rightScrollTop / RIGHT_ROW_HEIGHT) - OVERSCAN);
  const rightVisibleCount = Math.ceil(rightViewportHeight / RIGHT_ROW_HEIGHT) + OVERSCAN * 2;
  const rightEndIndex = Math.min(filtered.length, rightStartIndex + rightVisibleCount);
  const rightVisibleItems = filtered.slice(rightStartIndex, rightEndIndex);
  const rightOffsetY = rightStartIndex * RIGHT_ROW_HEIGHT;

  function copySha(sha: string) {
    navigator.clipboard
      .writeText(sha)
      .then(() => notify.success(`Copied ${sha.slice(0, 7)}`))
      .catch(() => notify.error("Copy failed"));
  }

  if (!repo) return null;

  const isBottom = placement === "bottom";

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      {/* Top Header Toolbar */}
      <header className="flex h-9 shrink-0 items-center justify-between border-b border-border/60 bg-muted/20 px-3 text-xs font-medium text-muted-foreground">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-semibold uppercase tracking-wider text-foreground">
            {t("nav.history")}
          </span>
          {log.length > 0 && (
            <span className="rounded bg-muted/60 px-1.5 py-0.2 text-[10px] font-mono text-muted-foreground">
              {log.length}
            </span>
          )}

          {/* Search bar inside header when in bottom mode */}
          {isBottom && !isCollapsed && (
            <div className="relative ml-2 flex items-center">
              <Search className="absolute left-2 size-3 text-muted-foreground" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t("history.searchPlaceholder", "Search history…")}
                className="h-6 w-48 rounded border border-border/60 bg-background/80 pl-6 pr-6 text-xs outline-none ring-primary/40 focus:ring-1 focus:w-64 transition-all"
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
          {/* All branches / Head toggle */}
          <button
            onClick={() => setAllRefs((v) => !v)}
            className={cn(
              "rounded px-1.5 py-0.5 text-[10px] uppercase font-mono tracking-wide transition-colors",
              allRefs
                ? "bg-primary/10 text-primary font-semibold"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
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

          {/* Refresh button */}
          <button
            onClick={refresh}
            disabled={loading}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
            aria-label={t("actions.refresh", "Refresh")}
            title={t("actions.refresh", "Refresh")}
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>

          {/* Placement Toggle Button (Bottom vs Right) */}
          {onTogglePlacement && (
            <button
              onClick={onTogglePlacement}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors ml-1"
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

          {/* Bottom Span Toggle Button (Right of Changes vs Full Width) */}
          {isBottom && onToggleBottomSpan && (
            <button
              onClick={onToggleBottomSpan}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
              title={
                bottomSpan === "full_width"
                  ? t("history.dockUnderDiff", "Dock history to the right of Changes pane (under Diff only)")
                  : t("history.dockFullWidth", "Span history across full bottom width")
              }
              aria-label="Toggle history bottom span"
            >
              {bottomSpan === "full_width" ? (
                <Minimize2 className="size-3.5" />
              ) : (
                <Maximize2 className="size-3.5" />
              )}
            </button>
          )}

          {/* Collapse Toggle Button (when in bottom mode) */}
          {isBottom && onToggleCollapse && (
            <button
              onClick={onToggleCollapse}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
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
                    <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-sm text-muted-foreground">
                      <GitCommit className="size-6 opacity-50" />
                      {loading ? t("common.loading", "Loading…") : t("history.empty", "No commits yet")}
                    </div>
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
                              <span className="truncate max-w-[130px]">{c.author_name}</span>
                              <time className="shrink-0">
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

              {/* Right Column: Commit Detail */}
              <div className="w-[420px] max-w-[50%] h-full shrink-0 border-l border-border/60 flex flex-col bg-background/50 overflow-y-auto">
                {selectedOid ? (
                  <CommitDetailPanel
                    key="detail"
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
                ) : (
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
            /* Right Column Mode: Stacked List with Collapsible Detail */
            <>
              <AnimatePresence initial={false}>
                {selectedOid && (
                  <CommitDetailPanel
                    key="detail"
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
                )}
              </AnimatePresence>

              <div
                ref={rightScrollRef}
                onScroll={(e) => setRightScrollTop(e.currentTarget.scrollTop)}
                className="flex-1 overflow-y-auto scrollbar-thin"
              >
                {filtered.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-sm text-muted-foreground">
                    <GitCommit className="size-6 opacity-50" />
                    {loading ? t("common.loading", "Loading…") : t("history.empty", "No commits yet")}
                  </div>
                ) : (
                  <div style={{ height: `${totalRightHeight}px`, position: "relative" }}>
                    <ul
                      style={{
                        transform: `translateY(${rightOffsetY}px)`,
                        position: "absolute",
                        left: 0,
                        right: 0,
                        top: 0,
                      }}
                    >
                      {rightVisibleItems.map((c) => (
                        <li
                          key={c.id}
                          onClick={() => setSelectedOid(c.id)}
                          style={{ height: `${RIGHT_ROW_HEIGHT}px` }}
                          className={cn(
                            "group flex items-start gap-2 border-b px-3 py-2 transition-colors hover:bg-accent cursor-pointer box-border",
                            selectedOid === c.id && "bg-accent",
                            hashed &&
                              highlightSha &&
                              c.id.startsWith(highlightSha.slice(0, 7)) &&
                              "bg-emerald-500/10 ring-1 ring-inset ring-emerald-500/30",
                          )}
                        >
                          {/* Git Graph Node Dot & Branch Lines */}
                          <div className="pt-0.5 shrink-0">
                            <GitGraphCell
                              data={graphMap.get(c.id)}
                              rowHeight={36}
                              totalMaxLanes={totalMaxLanes}
                            />
                          </div>

                          <div className="flex-1 min-w-0">
                            <div className="flex items-baseline gap-2">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  copySha(c.id);
                                }}
                                className="inline-flex items-center gap-1 rounded font-mono text-xs text-muted-foreground transition-colors hover:text-foreground shrink-0"
                                title={t("history.copySha", "Copy SHA")}
                              >
                                {c.short_id}
                                <Copy className="size-2.5 opacity-0 transition-opacity group-hover:opacity-100" />
                              </button>
                              <span className="flex-1 truncate text-sm">{c.summary}</span>
                              <time className="shrink-0 text-xs text-muted-foreground">
                                {formatRelativeTime(c.timestamp * 1000)}
                              </time>
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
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
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}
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
  onSelectCommitFile?: (commit: ipc.CommitDetail, file: ipc.FileDiff) => void;
  selectedCommitFilePath?: string | null;
}

function getInitials(name: string): string {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function CommitDetailPanel({
  detail,
  loading,
  repoPath,
  shortId,
  refreshKey = 0,
  onClose,
  onMutated,
  onSelectCommitFile,
  selectedCommitFilePath,
}: DetailProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<string | null>(null);
  const [showFullBody, setShowFullBody] = useState(false);
  const [isDescriptionCollapsed, setIsDescriptionCollapsed] = useState<boolean>(() => {
    return localStorage.getItem("gitpilot.commitDetail.descCollapsed") === "true";
  });
  const [resetMenuOpen, setResetMenuOpen] = useState(false);
  const [copiedSha, setCopiedSha] = useState(false);
  const resetMenuRef = useRef<HTMLDivElement | null>(null);

  const toggleDescription = () => {
    setIsDescriptionCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem("gitpilot.commitDetail.descCollapsed", String(next));
      return next;
    });
  };

  // Close reset menu on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        resetMenuRef.current &&
        !resetMenuRef.current.contains(e.target as Node)
      ) {
        setResetMenuOpen(false);
      }
    }
    if (resetMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [resetMenuOpen]);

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

  async function resetTo(kind: "soft" | "mixed" | "hard") {
    if (!detail) return;
    setResetMenuOpen(false);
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
        t("history.detail.success.reset", "Reset to {{short}}", {
          short: shortId,
        }),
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
          t("history.detail.success.reverted", "Reverted {{short}}", {
            short: shortId,
          }),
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
      .then(() => {
        setCopiedSha(true);
        setTimeout(() => setCopiedSha(false), 1800);
        notify.success(t("history.detail.copySha", "Copied full SHA"));
      })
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
    <div className="flex h-full min-h-0 w-full flex-col bg-background text-foreground select-text">
      {/* Top Header Card */}
      <div className="border-b border-border/60 bg-muted/10 p-3">
        <div className="flex items-start justify-between gap-2">
          {/* Author & Commit Metadata */}
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary select-none">
              {localDetail ? getInitials(localDetail.author_name) : <User className="size-3.5" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-semibold text-xs text-foreground truncate">
                  {localDetail?.author_name ?? "Loading…"}
                </span>
                {localDetail?.author_email && (
                  <span className="text-[11px] text-muted-foreground truncate">
                    &lt;{localDetail.author_email}&gt;
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                {localDetail?.timestamp && (
                  <span>{formatRelativeTime(localDetail.timestamp * 1000)}</span>
                )}
                <span>•</span>
                <button
                  onClick={copyFull}
                  className="inline-flex items-center gap-1 font-mono text-muted-foreground hover:text-foreground transition-colors"
                  title={t("history.detail.copySha", "Copy full SHA")}
                >
                  <GitCommit className="size-2.5" />
                  <span>{shortId}</span>
                  {copiedSha ? (
                    <Check className="size-2.5 text-emerald-500" />
                  ) : (
                    <Copy className="size-2.5 opacity-60" />
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Header Controls: Collapse/Expand description & Close */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={toggleDescription}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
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
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors shrink-0"
              title={t("common.close", "Close")}
              aria-label={t("common.close", "Close")}
            >
              <X className="size-3.5" />
            </button>
          </div>
        </div>

        {/* Commit Summary & Body */}
        {loading ? (
          <div className="mt-2 text-xs text-muted-foreground animate-pulse">
            {t("history.detail.loading", "Loading commit…")}
          </div>
        ) : localDetail ? (
          <div className="mt-2.5">
            <div
              className={cn(
                "text-xs font-semibold text-foreground leading-snug",
                isDescriptionCollapsed && "truncate cursor-pointer hover:text-primary select-none",
              )}
              onClick={isDescriptionCollapsed ? toggleDescription : undefined}
              title={isDescriptionCollapsed ? "Click to expand description" : undefined}
            >
              {localDetail.summary || t("history.detail.noSummary", "(no message)")}
            </div>

            {!isDescriptionCollapsed && (
              <>
                {/* Branches / Tags Ref Pills */}
                {localDetail.refs.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {localDetail.refs.map((r) => (
                      <RefBadge key={r} name={r} />
                    ))}
                  </div>
                )}

                {/* Extended Commit Message Body */}
                {localDetail.body && (
                  <div className="mt-2 rounded border border-border/50 bg-background/80 p-2">
                    <div
                      className={cn(
                        "text-[11px] font-mono whitespace-pre-wrap text-foreground/80 leading-relaxed",
                        !showFullBody && "line-clamp-4",
                      )}
                    >
                      {localDetail.body}
                    </div>
                    {localDetail.body.split("\n").length > 4 && (
                      <button
                        onClick={() => setShowFullBody((v) => !v)}
                        className="mt-1 text-[10px] font-medium text-primary hover:underline select-none"
                      >
                        {showFullBody ? "Show less ▲" : "Show full message ▼"}
                      </button>
                    )}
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
          </div>
        ) : null}

        {/* Smart Action Toolbar */}
        {localDetail && (
          <div className="mt-2.5 flex items-center gap-1.5 pt-2 border-t border-border/40">
            {/* Cherry-Pick */}
            <button
              onClick={cherryPick}
              disabled={busy !== null}
              className="inline-flex items-center gap-1 rounded border border-border/60 bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
              title={t("history.detail.pickAction", "Cherry-pick onto HEAD")}
            >
              {busy === "cherry-pick" ? (
                <RefreshCw className="size-3 animate-spin" />
              ) : (
                <CherryIcon className="size-3 text-pink-500" />
              )}
              <span>Cherry-pick</span>
            </button>

            {/* Revert */}
            <button
              onClick={revert}
              disabled={busy !== null}
              className="inline-flex items-center gap-1 rounded border border-border/60 bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
              title={t("history.detail.revertAction", "Revert this commit")}
            >
              {busy === "revert" ? (
                <RefreshCw className="size-3 animate-spin" />
              ) : (
                <Undo2 className="size-3 text-amber-500" />
              )}
              <span>Revert</span>
            </button>

            {/* Reset Menu Dropdown */}
            <div className="relative" ref={resetMenuRef}>
              <button
                onClick={() => setResetMenuOpen((v) => !v)}
                disabled={busy !== null}
                className={cn(
                  "inline-flex items-center gap-1 rounded border border-border/60 bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50",
                  resetMenuOpen && "bg-accent border-primary/40",
                )}
                title={t("history.resetBranch", "Reset branch to this commit")}
              >
                {busy && busy.startsWith("reset-") ? (
                  <RefreshCw className="size-3 animate-spin" />
                ) : (
                  <RotateCcw className="size-3 text-sky-500" />
                )}
                <span>Reset…</span>
                <ChevronDown className="size-2.5 text-muted-foreground" />
              </button>

              {resetMenuOpen && (
                <div className="absolute left-0 top-full mt-1 z-30 w-56 rounded-md border border-border/80 bg-popover p-1 shadow-lg text-popover-foreground">
                  <button
                    onClick={() => resetTo("soft")}
                    className="flex flex-col w-full text-left rounded px-2 py-1.5 text-xs hover:bg-accent transition-colors"
                  >
                    <span className="font-semibold text-foreground">Soft Reset</span>
                    <span className="text-[10px] text-muted-foreground">Keep all changes staged</span>
                  </button>
                  <button
                    onClick={() => resetTo("mixed")}
                    className="flex flex-col w-full text-left rounded px-2 py-1.5 text-xs hover:bg-accent transition-colors"
                  >
                    <span className="font-semibold text-foreground">Mixed Reset (Default)</span>
                    <span className="text-[10px] text-muted-foreground">Keep changes in working tree</span>
                  </button>
                  <div className="my-1 border-t border-border/40" />
                  <button
                    onClick={() => resetTo("hard")}
                    className="flex flex-col w-full text-left rounded px-2 py-1.5 text-xs text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors"
                  >
                    <span className="font-semibold">⚠️ Hard Reset</span>
                    <span className="text-[10px] opacity-80">Discard all uncommitted changes</span>
                  </button>
                </div>
              )}
            </div>

            {/* Quick Copy SHA */}
            <button
              onClick={copyFull}
              className="inline-flex items-center gap-1 rounded border border-border/60 bg-background px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground hover:bg-accent transition-colors ml-auto"
              title={t("history.copyFullSha", "Copy full SHA")}
            >
              {copiedSha ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
              <span>SHA</span>
            </button>
          </div>
        )}
      </div>

      {/* Changed Files List Section */}
      {localDetail && (
        <FileGroupList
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

interface FileGroupListProps {
  files: ipc.FileDiff[];
  onCheckout: (path: string) => void;
  onSelectFile?: (file: ipc.FileDiff) => void;
  selectedPath?: string | null;
  busy: string | null;
  t: (key: string, fallback: string, opts?: Record<string, unknown>) => string;
}

interface CompactFileTreeNode {
  id: string;
  name: string;
  path: string;
  isFolder: boolean;
  file?: ipc.FileDiff;
  children: CompactFileTreeNode[];
  allPaths: string[];
}

function buildCompactFileTree(files: ipc.FileDiff[]): CompactFileTreeNode[] {
  interface RawNode {
    name: string;
    path: string;
    isFolder: boolean;
    file?: ipc.FileDiff;
    childrenMap: Map<string, RawNode>;
  }

  const rootMap = new Map<string, RawNode>();

  for (const file of files) {
    const parts = file.path.split(/[/\\]/);
    let currentMap = rootMap;
    let currentPath = "";

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isFile = i === parts.length - 1;
      currentPath = currentPath ? `${currentPath}/${part}` : part;

      let node = currentMap.get(part);
      if (!node) {
        node = {
          name: part,
          path: currentPath,
          isFolder: !isFile,
          file: isFile ? file : undefined,
          childrenMap: new Map(),
        };
        currentMap.set(part, node);
      }
      if (!isFile) {
        currentMap = node.childrenMap;
      }
    }
  }

  function convertAndCompact(rawNodes: RawNode[]): CompactFileTreeNode[] {
    const result: CompactFileTreeNode[] = [];

    for (const rawNode of rawNodes) {
      let current = rawNode;
      let compactedName = current.name;

      while (current.isFolder && current.childrenMap.size === 1) {
        const singleChild = Array.from(current.childrenMap.values())[0];
        if (!singleChild.isFolder) break;
        compactedName = `${compactedName}/${singleChild.name}`;
        current = singleChild;
      }

      const children = convertAndCompact(Array.from(current.childrenMap.values()));
      const allPaths: string[] = [];
      if (current.file) {
        allPaths.push(current.file.path);
      }
      for (const child of children) {
        allPaths.push(...child.allPaths);
      }

      result.push({
        id: current.path,
        name: compactedName,
        path: current.path,
        isFolder: current.isFolder,
        file: current.file,
        children,
        allPaths,
      });
    }

    result.sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return result;
  }

  return convertAndCompact(Array.from(rootMap.values()));
}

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
  getStatusBadge,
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
  getStatusBadge: (status: FileStatus) => React.ReactNode;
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
          {getStatusBadge(node.file.status as FileStatus)}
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

        {/* Hover actions */}
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
          <button
            onClick={(e) => {
              e.stopPropagation();
              onCopyPath(node.file!.path);
            }}
            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            title={t("history.copyPath", "Copy relative file path")}
          >
            {copiedPath === node.file.path ? (
              <Check className="size-3 text-emerald-500" />
            ) : (
              <Copy className="size-3" />
            )}
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onCheckout(node.file!.path);
            }}
            disabled={busy !== null}
            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
            title={t("history.detail.revertToWorking", "Restore file to working tree")}
          >
            {busy === `file-${node.file.path}` ? (
              <RefreshCw className="size-3 animate-spin" />
            ) : (
              <RotateCcw className="size-3" />
            )}
          </button>
        </div>
      </li>
    );
  }

  const isCollapsed = Boolean(collapsedFolders[node.path]);
  const childrenToDisplay = node.children.slice(0, childLimit);
  const hasMoreChildren = node.children.length > childLimit;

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
              getStatusBadge={getStatusBadge}
              t={t}
            />
          ))}

          {node.children.length > 50 && (
            <div
              style={{ paddingLeft: `${(depth + 1) * 12 + 8}px` }}
              className="flex items-center gap-1.5 py-1 pr-2 text-xs select-none"
            >
              {hasMoreChildren && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setChildLimit((c) => c + 100);
                  }}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-muted/70 hover:bg-accent text-primary text-[11px] font-medium border border-border/50 hover:border-primary/40 transition-colors cursor-pointer"
                >
                  <span>
                    +{Math.min(100, node.children.length - childrenToDisplay.length).toLocaleString()} more
                  </span>
                  <span className="text-[10px] text-muted-foreground font-mono">
                    ({childrenToDisplay.length.toLocaleString()}/{node.children.length.toLocaleString()})
                  </span>
                </button>
              )}

              {hasMoreChildren && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setChildLimit(node.children.length);
                  }}
                  className="px-1.5 py-0.5 rounded hover:bg-muted text-[10px] text-muted-foreground hover:text-foreground underline transition-colors cursor-pointer"
                >
                  {t("editor.loadAllCount", "Load all ({{count}})", { count: node.children.length })}
                </button>
              )}

              {(childrenToDisplay.length > 50 || !hasMoreChildren) && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setChildLimit(50);
                  }}
                  className="px-1.5 py-0.5 rounded hover:bg-muted text-[10px] text-muted-foreground hover:text-foreground underline transition-colors cursor-pointer"
                  title={t("editor.collapseCount", "Collapse to default")}
                >
                  {t("editor.collapse", "Collapse")}
                </button>
              )}
            </div>
          )}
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
  const [viewMode, setViewMode] = useState<"list" | "tree">(() => {
    return (localStorage.getItem("gitpilot.history.viewMode") as "list" | "tree") || "list";
  });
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

  const toggleViewMode = (mode: "list" | "tree") => {
    localStorage.setItem("gitpilot.history.viewMode", mode);
    setViewMode(mode);
  };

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
  const fileStartIndex = Math.max(0, Math.floor(fileScrollTop / DETAIL_FILE_ROW_HEIGHT) - 8);
  const fileVisibleCount = Math.ceil(fileViewportHeight / DETAIL_FILE_ROW_HEIGHT) + 16;
  const fileEndIndex = Math.min(filteredFiles.length, fileStartIndex + fileVisibleCount);
  const fileVisibleItems = filteredFiles.slice(fileStartIndex, fileEndIndex);
  const fileOffsetY = fileStartIndex * DETAIL_FILE_ROW_HEIGHT;

  function copyPath(p: string) {
    navigator.clipboard
      .writeText(p)
      .then(() => {
        setCopiedPath(p);
        setTimeout(() => setCopiedPath(null), 1500);
        notify.success(`Copied path: ${p}`);
      })
      .catch(() => notify.error("Copy failed"));
  }

  const getStatusBadge = (status: FileStatus) => {
    switch (status) {
      case "modified":
        return (
          <span className="flex size-4 shrink-0 items-center justify-center rounded bg-amber-500/15 font-mono text-[10px] font-bold text-amber-600 dark:text-amber-400">
            M
          </span>
        );
      case "added":
        return (
          <span className="flex size-4 shrink-0 items-center justify-center rounded bg-emerald-500/15 font-mono text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
            A
          </span>
        );
      case "deleted":
        return (
          <span className="flex size-4 shrink-0 items-center justify-center rounded bg-red-500/15 font-mono text-[10px] font-bold text-red-600 dark:text-red-400">
            D
          </span>
        );
      case "renamed":
        return (
          <span className="flex size-4 shrink-0 items-center justify-center rounded bg-sky-500/15 font-mono text-[10px] font-bold text-sky-600 dark:text-sky-400">
            R
          </span>
        );
      default:
        return null;
    }
  };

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
                onClick={() => {
                  const allFolderPaths: Record<string, boolean> = {};
                  const collect = (nodes: CompactFileTreeNode[]) => {
                    for (const n of nodes) {
                      if (n.isFolder) {
                        allFolderPaths[n.path] = true;
                        collect(n.children);
                      }
                    }
                  };
                  collect(treeNodes);
                  setCollapsedFolders(allFolderPaths);
                }}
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
              placeholder="Filter changed files…"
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
        className="flex-1 overflow-y-auto scrollbar-thin"
      >
        {filteredFiles.length === 0 ? (
          <div className="px-3 py-4 text-center text-xs text-muted-foreground">
            No matching files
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
                getStatusBadge={getStatusBadge}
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
                      {getStatusBadge(f.status as FileStatus)}

                      <div className="truncate flex items-baseline gap-1.5 min-w-0">
                        <span
                          className={cn(
                            "font-medium shrink-0",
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

                    {/* Hover actions */}
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          copyPath(f.path);
                        }}
                        className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                        title={t("history.copyPath", "Copy relative file path")}
                      >
                        {copiedPath === f.path ? (
                          <Check className="size-3 text-emerald-500" />
                        ) : (
                          <Copy className="size-3" />
                        )}
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onCheckout(f.path);
                        }}
                        disabled={busy !== null}
                        className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
                        title={t(
                          "history.detail.revertToWorking",
                          "Restore file to working tree",
                        )}
                      >
                        {busy === `file-${f.path}` ? (
                          <RefreshCw className="size-3 animate-spin" />
                        ) : (
                          <RotateCcw className="size-3" />
                        )}
                      </button>
                    </div>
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
