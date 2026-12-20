import { useRef, useEffect, useCallback, useMemo, useState, lazy, Suspense } from "react";
import {
  Search,
  Replace,
  ChevronRight,
  ChevronDown,
  RotateCw,
  FolderMinus,
  FolderPlus,
  X,
  Loader2,
  CheckCheck,
  Eye,
  MoreHorizontal,
  Files,
  List,
  FolderTree,
  Folder as FolderIcon,
  FolderOpen,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSearchStore } from "./store";
import { useEditorStore } from "@/features/editor/store";
import { FileIcon } from "@/features/editor/fileIcons";
const PreviewDiffModal = lazy(() =>
  import("./PreviewDiffModal").then((m) => ({ default: m.PreviewDiffModal })),
);
import { cn, getFileName } from "@/lib/utils";
import type { SearchMatch, SearchFileResult } from "@/lib/ipc";
import { MatchSnippet } from "./MatchSnippet";

interface Props {
  repoPath: string;
}

// Tree view node structure for hierarchical directory display
interface TreeFolderNode {
  type: "folder";
  name: string;
  path: string;
  totalMatches: number;
  children: (TreeFolderNode | TreeFileNode)[];
}

interface TreeFileNode {
  type: "file";
  file: SearchFileResult;
}

type TreeNode = TreeFolderNode | TreeFileNode;

const ROW_HEIGHT = 26;
const OVERSCAN = 8;

type FlatSearchRow =
  | {
      type: "folder";
      key: string;
      path: string;
      name: string;
      totalMatches: number;
      isExpanded: boolean;
      depth: number;
    }
  | {
      type: "file";
      key: string;
      file: SearchFileResult;
      isExpanded: boolean;
      depth: number;
    }
  | {
      type: "match";
      key: string;
      file: SearchFileResult;
      match: SearchMatch;
      depth: number;
    }
  | {
      type: "more";
      key: string;
      filePath: string;
      remaining: number;
      depth: number;
    };

function buildSearchTree(files: SearchFileResult[]): TreeNode[] {
  interface IntermediateFolder {
    name: string;
    path: string;
    folders: Record<string, IntermediateFolder>;
    files: SearchFileResult[];
  }

  const root: IntermediateFolder = {
    name: "",
    path: "",
    folders: {},
    files: [],
  };

  for (const file of files) {
    const parts = file.path.split("/");
    if (parts.length === 1) {
      root.files.push(file);
    } else {
      let current = root;
      let curPath = "";
      for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        curPath = curPath ? `${curPath}/${seg}` : seg;
        if (!current.folders[seg]) {
          current.folders[seg] = {
            name: seg,
            path: curPath,
            folders: {},
            files: [],
          };
        }
        current = current.folders[seg];
      }
      current.files.push(file);
    }
  }

  function convert(folder: IntermediateFolder): TreeNode[] {
    const result: TreeNode[] = [];

    // Subfolders sorted
    const subfolderNames = Object.keys(folder.folders).sort((a, b) => a.localeCompare(b));
    for (const subName of subfolderNames) {
      const sub = folder.folders[subName];
      const children = convert(sub);
      const totalMatches = children.reduce((acc, c) => {
        if (c.type === "file") return acc + c.file.matches.length;
        return acc + c.totalMatches;
      }, 0);

      result.push({
        type: "folder",
        name: sub.name,
        path: sub.path,
        totalMatches,
        children,
      });
    }

    // Files in folder sorted
    const sortedFiles = [...folder.files].sort((a, b) =>
      getFileName(a.path).localeCompare(getFileName(b.path)),
    );
    for (const f of sortedFiles) {
      result.push({
        type: "file",
        file: f,
      });
    }

    return result;
  }

  return convert(root);
}

export function SearchPane({ repoPath }: Props) {
  const { t } = useTranslation();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const {
    query,
    replacement,
    isRegex,
    matchCase,
    matchWholeWord,
    includePattern,
    excludePattern,
    showReplace,
    showDetails,
    scope,
    selectedMatch,
    results,
    isSearching,
    isReplacing,
    expandedFiles,
    sidebarViewMode,
    focusTrigger,
    setQuery,
    setReplacement,
    setIsRegex,
    setMatchCase,
    setMatchWholeWord,
    setIncludePattern,
    setExcludePattern,
    setShowReplace,
    setShowDetails,
    setScope,
    setSidebarViewMode,
    toggleFileExpanded,
    expandAllFiles,
    collapseAllFiles,
    dismissFile,
    selectMatch,
    selectNextMatch,
    selectPrevMatch,
    executeSearch,
    executeReplaceAll,
    executeReplaceFile,
    executeReplaceSingleMatch,
    openPreview,
    clearSearch,
    previewDiff,
  } = useSearchStore();

  const openFile = useEditorStore((s) => s.openFile);
  const revealLocation = useEditorStore((s) => s.revealLocation);

  const [localQuery, setLocalQuery] = useState(query);

  // Sync external query state changes (e.g. clearSearch)
  useEffect(() => {
    setLocalQuery(query);
  }, [query]);

  // Focus search input when tab opens or focusTrigger fires (⌘⇧F)
  useEffect(() => {
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, [focusTrigger]);

  // Trigger search with intelligent debounce (1 char: 350ms, >=2 chars: 180ms)
  const triggerSearchDebounced = useCallback((val: string) => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    const trimmed = val.trim();
    if (!trimmed || !repoPath) {
      return;
    }
    const delay = trimmed.length <= 1 ? 350 : 180;
    debounceTimerRef.current = setTimeout(() => {
      setQuery(val);
      void executeSearch(repoPath);
    }, delay);
  }, [repoPath, setQuery, executeSearch]);

  // Keyboard navigation across matches (VS Code style Up/Down/Enter)
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";

      if (e.key === "ArrowDown") {
        if (!isInput || target === searchInputRef.current) {
          e.preventDefault();
          void selectNextMatch(repoPath);
        }
      } else if (e.key === "ArrowUp") {
        if (!isInput || target === searchInputRef.current) {
          e.preventDefault();
          void selectPrevMatch(repoPath);
        }
      } else if (e.key === "Enter" && !isInput && selectedMatch) {
        e.preventDefault();
        openFile(selectedMatch.filePath);
        revealLocation(
          selectedMatch.filePath,
          selectedMatch.match.line_number,
          selectedMatch.match.match_start + 1,
        );
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [repoPath, selectNextMatch, selectPrevMatch, selectedMatch, openFile, revealLocation]);

  const handleQueryChange = (val: string) => {
    setLocalQuery(val);
    if (!val.trim()) {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      setQuery("");
      clearSearch();
    } else {
      triggerSearchDebounced(val);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      setQuery(localQuery);
      void executeSearch(repoPath);
    } else if (e.key === "Escape") {
      setLocalQuery("");
      clearSearch();
    }
  };

  const handleClear = () => {
    setLocalQuery("");
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    clearSearch();
  };

  const handleMatchClick = (filePath: string, match: SearchMatch) => {
    void selectMatch(repoPath, filePath, match);
    openFile(filePath);
    revealLocation(filePath, match.line_number, match.match_start + 1);
  };

  // Build hierarchical tree nodes when in tree mode
  const treeNodes = useMemo(() => {
    if (sidebarViewMode !== "tree" || !results) return [];
    return buildSearchTree(results.files);
  }, [sidebarViewMode, results]);

  // Virtual scrolling state
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const [fullyExpandedFiles, setFullyExpandedFiles] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const updateSize = () => setViewportHeight(el.clientHeight || 600);
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Compute flattened virtual list of visible search rows (60fps with 10,000+ matches)
  const flatVisibleRows = useMemo(() => {
    if (!results || results.files.length === 0) return [];

    const rows: FlatSearchRow[] = [];

    if (sidebarViewMode === "list") {
      for (const file of results.files) {
        const isExpanded = !!expandedFiles[file.path];
        rows.push({
          type: "file",
          key: `file:${file.path}`,
          file,
          isExpanded,
          depth: 0,
        });

        if (isExpanded) {
          const isFully = !!fullyExpandedFiles[file.path];
          const limit = isFully ? file.matches.length : 25;
          const displayed = file.matches.slice(0, limit);

          for (let i = 0; i < displayed.length; i++) {
            const m = displayed[i];
            rows.push({
              type: "match",
              key: `match:${file.path}:${m.line_number}:${m.match_start}:${i}`,
              file,
              match: m,
              depth: 0,
            });
          }

          if (file.matches.length > limit) {
            rows.push({
              type: "more",
              key: `more:${file.path}`,
              filePath: file.path,
              remaining: file.matches.length - limit,
              depth: 0,
            });
          }
        }
      }
    } else {
      // Tree mode
      function traverse(nodes: TreeNode[], depth: number) {
        for (const node of nodes) {
          if (node.type === "folder") {
            const isExpanded = !!expandedFiles[node.path];
            rows.push({
              type: "folder",
              key: `folder:${node.path}`,
              path: node.path,
              name: node.name,
              totalMatches: node.totalMatches,
              isExpanded,
              depth,
            });

            if (isExpanded) {
              traverse(node.children, depth + 1);
            }
          } else {
            const file = node.file;
            const isExpanded = !!expandedFiles[file.path];
            rows.push({
              type: "file",
              key: `file:${file.path}`,
              file,
              isExpanded,
              depth,
            });

            if (isExpanded) {
              const isFully = !!fullyExpandedFiles[file.path];
              const limit = isFully ? file.matches.length : 25;
              const displayed = file.matches.slice(0, limit);

              for (let i = 0; i < displayed.length; i++) {
                const m = displayed[i];
                rows.push({
                  type: "match",
                  key: `match:${file.path}:${m.line_number}:${m.match_start}:${i}`,
                  file,
                  match: m,
                  depth: depth + 1,
                });
              }

              if (file.matches.length > limit) {
                rows.push({
                  type: "more",
                  key: `more:${file.path}`,
                  filePath: file.path,
                  remaining: file.matches.length - limit,
                  depth: depth + 1,
                });
              }
            }
          }
        }
      }

      traverse(treeNodes, 0);
    }

    return rows;
  }, [results, sidebarViewMode, expandedFiles, fullyExpandedFiles, treeNodes]);

  // Virtual windowing calculations
  const totalCount = flatVisibleRows.length;
  const totalHeight = totalCount * ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
  const endIndex = Math.min(totalCount, startIndex + visibleCount);
  const visibleRows = flatVisibleRows.slice(startIndex, endIndex);
  const offsetY = startIndex * ROW_HEIGHT;

  const prevSelectedMatchRef = useRef(selectedMatch);
  const flatVisibleRowsRef = useRef(flatVisibleRows);
  flatVisibleRowsRef.current = flatVisibleRows;

  // Auto-scroll active match into view ONLY when selectedMatch changes and is out of viewport
  useEffect(() => {
    if (!selectedMatch || !scrollContainerRef.current) return;
    const prev = prevSelectedMatchRef.current;
    prevSelectedMatchRef.current = selectedMatch;

    // If selectedMatch did not change (e.g. user clicked to expand/collapse a file), NEVER scroll!
    if (
      prev &&
      prev.filePath === selectedMatch.filePath &&
      prev.match.line_number === selectedMatch.match.line_number &&
      prev.match.match_start === selectedMatch.match.match_start
    ) {
      return;
    }

    const rows = flatVisibleRowsRef.current;
    const idx = rows.findIndex(
      (r) =>
        r.type === "match" &&
        r.file.path === selectedMatch.filePath &&
        r.match.line_number === selectedMatch.match.line_number &&
        r.match.match_start === selectedMatch.match.match_start,
    );
    if (idx >= 0) {
      const targetTop = idx * ROW_HEIGHT;
      const curScroll = scrollContainerRef.current.scrollTop;
      const curHeight = scrollContainerRef.current.clientHeight || 500;
      if (targetTop < curScroll || targetTop > curScroll + curHeight - ROW_HEIGHT * 2) {
        scrollContainerRef.current.scrollTo({
          top: Math.max(0, targetTop - curHeight / 2 + ROW_HEIGHT / 2),
          behavior: "smooth",
        });
      }
    }
  }, [selectedMatch]);

  return (
    <div className="@container/search flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground select-none">
      {/* VS Code Standard Search Header */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-1.5 border-b bg-card/40 shrink-0">
        <span className="min-w-0 break-words text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
          {t("search.title", "Search")}
        </span>

        {/* Action icons bar */}
        <div className="flex max-w-full flex-wrap shrink-0 items-center gap-0.5 text-muted-foreground">
          {/* Toggle View Mode: List vs Tree */}
          <button
            type="button"
            onClick={() => setSidebarViewMode(sidebarViewMode === "list" ? "tree" : "list")}
            className="rounded p-1 hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
            title={
              sidebarViewMode === "list"
                ? t("search.viewAsTree", "View as Tree")
                : t("search.viewAsList", "View as List")
            }
          >
            {sidebarViewMode === "list" ? <FolderTree className="size-3.5" /> : <List className="size-3.5" />}
          </button>

          {/* Refresh */}
          <button
            type="button"
            onClick={() => void executeSearch(repoPath)}
            disabled={isSearching || !query.trim()}
            className="rounded p-1 hover:bg-muted hover:text-foreground disabled:opacity-50 transition-colors cursor-pointer"
            title={t("search.refresh", "Refresh (Enter)")}
          >
            <RotateCw className={cn("size-3.5", isSearching && "animate-spin")} />
          </button>

          {/* Clear Search */}
          <button
            type="button"
            onClick={handleClear}
            className="rounded p-1 hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
            title={t("search.clear", "Clear Search")}
          >
            <X className="size-3.5" />
          </button>

          {/* Expand / Collapse All */}
          {results && results.files.length > 0 && (
            <>
              <button
                type="button"
                onClick={expandAllFiles}
                className="rounded p-1 hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
                title={t("search.expandAll", "Expand All")}
              >
                <FolderPlus className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={collapseAllFiles}
                className="rounded p-1 hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
                title={t("search.collapseAll", "Collapse All")}
              >
                <FolderMinus className="size-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* VS Code Search & Replace Input Container */}
      <div className="flex flex-col gap-2 p-2.5 border-b bg-card/20 shrink-0">
        {/* Row 1: Search Box with Toggle Replace chevron */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowReplace(!showReplace)}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer shrink-0"
            title={showReplace ? t("search.hideReplace", "Toggle Replace") : t("search.showReplace", "Toggle Replace")}
          >
            {showReplace ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>

          <div className="relative min-w-0 flex-1 flex flex-wrap items-center gap-y-1.5">
            <input
              ref={searchInputRef}
              type="text"
              value={localQuery}
              onChange={(e) => handleQueryChange(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={t("search.placeholder", "Search")}
              className="min-w-0 w-full rounded border bg-background py-1.5 px-2.5 @[320px]/search:pr-20 text-xs outline-none ring-primary/40 focus:ring-1.5 font-mono shadow-2xs"
            />

            {/* In-box modifier badges: Aa, \b, .* */}
            <div className="ml-auto flex shrink-0 items-center gap-0.5 @[320px]/search:absolute @[320px]/search:right-1">
              <button
                type="button"
                onClick={() => {
                  setMatchCase(!matchCase);
                  triggerSearchDebounced(localQuery);
                }}
                className={cn(
                  "rounded px-1 py-0.5 font-mono text-[10px] font-bold transition-colors cursor-pointer",
                  matchCase
                    ? "bg-primary text-primary-foreground shadow-2xs"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
                title={t("search.matchCase", "Match Case (Alt+C)")}
              >
                Aa
              </button>
              <button
                type="button"
                onClick={() => {
                  setMatchWholeWord(!matchWholeWord);
                  triggerSearchDebounced(localQuery);
                }}
                className={cn(
                  "rounded px-1 py-0.5 font-mono text-[10px] font-bold transition-colors cursor-pointer",
                  matchWholeWord
                    ? "bg-primary text-primary-foreground shadow-2xs"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
                title={t("search.matchWholeWord", "Match Whole Word (Alt+W)")}
              >
                \b
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsRegex(!isRegex);
                  triggerSearchDebounced(localQuery);
                }}
                className={cn(
                  "rounded px-1 py-0.5 font-mono text-[10px] font-bold transition-colors cursor-pointer",
                  isRegex
                    ? "bg-primary text-primary-foreground shadow-2xs"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
                title={t("search.useRegex", "Use Regular Expression (Alt+R)")}
              >
                .*
              </button>
            </div>
          </div>
        </div>

        {/* Row 2: Replace Box (When toggled open) */}
        {showReplace && (
          <div className="flex items-center gap-1.5 pl-6">
            <div className="relative min-w-0 flex-1 flex items-center">
              <input
                type="text"
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void executeReplaceAll(repoPath);
                  }
                }}
                placeholder={t("search.replacePlaceholder", "Replace")}
                className="min-w-0 w-full rounded border bg-background py-1.5 pl-2.5 pr-8 text-xs outline-none ring-primary/40 focus:ring-1.5 font-mono shadow-2xs"
              />

              {/* Replace All Button inside right */}
              <button
                type="button"
                onClick={() => void executeReplaceAll(repoPath)}
                disabled={isReplacing || !results || results.files.length === 0}
                className="absolute right-1 rounded p-1 hover:bg-muted text-muted-foreground hover:text-foreground disabled:opacity-40 transition-colors cursor-pointer"
                title={t("search.replaceAllTooltip", "Replace All (Ctrl+Alt+Enter)")}
              >
                <CheckCheck className="size-3.5 text-primary" />
              </button>
            </div>
          </div>
        )}

        {/* Row 3: Toggle Search Details '...' */}
        <div className="flex items-center justify-between text-xs text-muted-foreground pt-0.5 pl-6">
          <button
            type="button"
            onClick={() => setShowDetails(!showDetails)}
            className="min-w-0 flex items-center gap-1 text-left text-[11px] hover:text-foreground transition-colors cursor-pointer"
            title={t("search.toggleDetails", "Toggle Search Details")}
          >
            <MoreHorizontal className="size-3.5 shrink-0" />
            <span>{showDetails ? t("search.hideDetails", "Fewer filters") : t("search.filesFilter", "Files to include / exclude")}</span>
          </button>
        </div>

        {/* Expanded Details: files to include / files to exclude */}
        {showDetails && (
          <div className="flex flex-col gap-2 pt-1 border-t border-border/30 text-xs pl-6">
            {/* Files to include */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                <label className="text-[10px] uppercase font-semibold text-muted-foreground">
                  {t("search.filesToInclude", "files to include")}
                </label>
                {/* Toggle Open Editors only */}
                <button
                  type="button"
                  onClick={() => {
                    setScope(scope === "open_files" ? "project" : "open_files");
                    triggerSearchDebounced(localQuery);
                  }}
                  className={cn(
                    "flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border transition-colors cursor-pointer",
                    scope === "open_files"
                      ? "bg-amber-500/15 border-amber-500/40 text-amber-500 font-semibold"
                      : "border-border/40 text-muted-foreground hover:text-foreground",
                  )}
                  title={t("search.openEditorsOnlyTooltip", "Search only in open editors")}
                >
                  <Files className="size-2.5" />
                  <span>{t("search.openEditorsOnly", "Open Editors")}</span>
                </button>
              </div>
              <input
                type="text"
                value={includePattern}
                onChange={(e) => {
                  setIncludePattern(e.target.value);
                  triggerSearchDebounced(localQuery);
                }}
                onKeyDown={(e) => e.key === "Enter" && void executeSearch(repoPath)}
                placeholder="e.g. *.ts, src/**"
                className="w-full rounded border bg-background px-2 py-1 text-xs outline-none font-mono focus:ring-1 focus:ring-primary shadow-2xs"
              />
            </div>

            {/* Files to exclude */}
            <div>
              <label className="text-[10px] uppercase font-semibold text-muted-foreground block mb-1">
                {t("search.filesToExclude", "files to exclude")}
              </label>
              <input
                type="text"
                value={excludePattern}
                onChange={(e) => {
                  setExcludePattern(e.target.value);
                  triggerSearchDebounced(localQuery);
                }}
                onKeyDown={(e) => e.key === "Enter" && void executeSearch(repoPath)}
                placeholder="e.g. node_modules, *.test.ts"
                className="w-full rounded border bg-background px-2 py-1 text-xs outline-none font-mono focus:ring-1 focus:ring-primary shadow-2xs"
              />
            </div>
          </div>
        )}
      </div>

      {/* VS Code Native Smooth Progress Bar */}
      {isSearching && (
        <div className="relative h-[2px] w-full overflow-hidden bg-primary/10 shrink-0">
          <div className="animate-search-progress" />
        </div>
      )}

      {/* VS Code Results Summary Status */}
      {results && (
        <div className="flex items-center justify-between border-b bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground shrink-0">
          <div className="flex items-center gap-1.5 truncate">
            <span className="font-medium text-foreground text-xs">
              {results.total_matches === 1
                ? t("search.singleResult", "1 result in 1 file")
                : t("search.multipleResults", {
                    matches: results.total_matches,
                    files: results.total_files,
                    defaultValue: `${results.total_matches} results in ${results.total_files} files`,
                  })}
            </span>
            {isSearching && (
              <span className="text-[10px] text-primary flex items-center gap-1 font-medium select-none">
                <Loader2 className="size-2.5 animate-spin" />
                <span>{t("search.updating", "updating...")}</span>
              </span>
            )}
            {results.truncated && (
              <span className="text-[10px] bg-amber-500/10 text-amber-600 dark:text-amber-400 px-1.5 py-0.2 rounded font-medium">
                {t("search.truncated", "3000+ capped")}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Results List / Tree Area (High-Performance DOM Virtualization) */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className={cn(
          "flex-1 min-h-0 overflow-y-auto transition-opacity duration-150",
          isSearching && results ? "opacity-60" : "opacity-100",
        )}
      >
        {isSearching && !results && (
          <div className="flex flex-col items-center justify-center p-8 text-xs text-muted-foreground gap-2">
            <Loader2 className="size-5 animate-spin text-primary" />
            <span>{t("search.searching", "Searching across workspace...")}</span>
          </div>
        )}

        {!isSearching && results && results.files.length === 0 && (
          <div className="flex flex-col items-center justify-center p-8 text-center text-xs text-muted-foreground gap-1.5">
            <Search className="size-7 opacity-25 mb-1" />
            <span className="font-medium text-foreground">{t("search.noResults", "No results found")}</span>
            <span className="text-[11px] opacity-75">{t("search.tryOtherKeywords", "Check configured exclusions or adjust search query")}</span>
          </div>
        )}

        {/* Virtualized Container (60 FPS with 20,000+ matches) */}
        {totalCount > 0 && (
          <div
            style={{
              height: `${totalHeight}px`,
              position: "relative",
              width: "100%",
            }}
          >
            <div
              style={{
                transform: `translateY(${offsetY}px)`,
                position: "absolute",
                left: 0,
                right: 0,
                top: 0,
              }}
            >
              {visibleRows.map((row) => {
                if (row.type === "folder") {
                  return (
                    <VirtualFolderRow
                      key={row.key}
                      row={row}
                      onToggle={toggleFileExpanded}
                    />
                  );
                }
                if (row.type === "file") {
                  return (
                    <VirtualFileRow
                      key={row.key}
                      row={row}
                      repoPath={repoPath}
                      showReplace={showReplace}
                      isReplacing={isReplacing}
                      onToggle={toggleFileExpanded}
                      onDismiss={dismissFile}
                      onPreview={openPreview}
                      onReplaceFile={executeReplaceFile}
                    />
                  );
                }
                if (row.type === "match") {
                  const isSelected =
                    selectedMatch?.filePath === row.file.path &&
                    selectedMatch.match.line_number === row.match.line_number &&
                    selectedMatch.match.match_start === row.match.match_start;
                  return (
                    <VirtualMatchRow
                      key={row.key}
                      row={row}
                      repoPath={repoPath}
                      isSelected={isSelected}
                      showReplace={showReplace}
                      onClick={handleMatchClick}
                      onReplaceSingle={executeReplaceSingleMatch}
                    />
                  );
                }
                if (row.type === "more") {
                  return (
                    <VirtualMoreRow
                      key={row.key}
                      row={row}
                      onClick={(path) =>
                        setFullyExpandedFiles((prev) => ({ ...prev, [path]: true }))
                      }
                    />
                  );
                }
                return null;
              })}
            </div>
          </div>
        )}
      </div>

      {/* Diff Preview Modal */}
      {previewDiff && (
        <Suspense fallback={null}>
          <PreviewDiffModal repoPath={repoPath} />
        </Suspense>
      )}
    </div>
  );
}

// ----------------- Virtual Row Components -----------------

function VirtualFolderRow({
  row,
  onToggle,
}: {
  row: Extract<FlatSearchRow, { type: "folder" }>;
  onToggle: (path: string) => void;
}) {
  return (
    <div
      onClick={() => onToggle(row.path)}
      style={{
        paddingLeft: `${row.depth * 14 + 8}px`,
        height: `${ROW_HEIGHT}px`,
      }}
      className="flex items-center justify-between pr-2 hover:bg-accent/40 cursor-pointer rounded-xs transition-colors select-none text-xs"
    >
      <div className="flex items-center gap-1.5 min-w-0 pr-2">
        <span className="text-muted-foreground/80 shrink-0">
          {row.isExpanded ? (
            <ChevronDown className="size-3" />
          ) : (
            <ChevronRight className="size-3" />
          )}
        </span>
        {row.isExpanded ? (
          <FolderOpen className="size-3.5 text-primary shrink-0" />
        ) : (
          <FolderIcon className="size-3.5 text-primary shrink-0" />
        )}
        <span className="font-medium text-foreground truncate">{row.name}</span>
      </div>

      <span className="rounded-full bg-muted/80 px-1.5 py-0.2 font-mono text-[10px] text-muted-foreground shrink-0">
        {row.totalMatches}
      </span>
    </div>
  );
}

function VirtualFileRow({
  row,
  repoPath,
  showReplace,
  isReplacing,
  onToggle,
  onDismiss,
  onPreview,
  onReplaceFile,
}: {
  row: Extract<FlatSearchRow, { type: "file" }>;
  repoPath: string;
  showReplace: boolean;
  isReplacing: boolean;
  onToggle: (path: string) => void;
  onDismiss: (path: string) => void;
  onPreview: (repoPath: string, path: string) => Promise<void>;
  onReplaceFile: (repoPath: string, path: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const file = row.file;
  const fileName = getFileName(file.path);
  const dirName = file.path.includes("/")
    ? file.path.slice(0, file.path.lastIndexOf("/"))
    : "";

  return (
    <div
      onClick={() => onToggle(file.path)}
      style={{
        paddingLeft: `${row.depth * 14 + 8}px`,
        height: `${ROW_HEIGHT}px`,
      }}
      className="group/file flex items-center justify-between pr-2 hover:bg-accent/40 cursor-pointer transition-colors select-none text-xs border-b border-border/5"
    >
      <div className="flex items-center gap-1.5 min-w-0 pr-2">
        <span className="text-muted-foreground/80 shrink-0">
          {row.isExpanded ? (
            <ChevronDown className="size-3.5" />
          ) : (
            <ChevronRight className="size-3.5" />
          )}
        </span>
        <FileIcon name={fileName} className="size-3.5 shrink-0" />
        <span className="font-semibold text-foreground truncate">{fileName}</span>
        {row.depth === 0 && dirName && (
          <span className="text-[10px] text-muted-foreground/60 truncate font-mono">
            {dirName}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <span className="rounded-full bg-muted/80 px-1.5 py-0.2 font-mono text-[10px] text-muted-foreground">
          {file.matches.length}
        </span>

        {/* File hover actions */}
        <div
          className="flex items-center gap-0.5 opacity-0 group-hover/file:opacity-100 transition-opacity"
          onClick={(e) => e.stopPropagation()}
        >
          {showReplace && (
            <button
              type="button"
              onClick={() => void onReplaceFile(repoPath, file.path)}
              disabled={isReplacing}
              className="rounded p-1 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              title={t("search.replaceInFile", "Replace in this file")}
            >
              <Replace className="size-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void onPreview(repoPath, file.path)}
            className="rounded p-1 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            title={t("search.previewDiff", "Preview Diff")}
          >
            <Eye className="size-3" />
          </button>
          <button
            type="button"
            onClick={() => onDismiss(file.path)}
            className="rounded p-1 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            title={t("search.dismissFile", "Dismiss")}
          >
            <X className="size-3" />
          </button>
        </div>
      </div>
    </div>
  );
}

function VirtualMatchRow({
  row,
  repoPath,
  isSelected,
  showReplace,
  onClick,
  onReplaceSingle,
}: {
  row: Extract<FlatSearchRow, { type: "match" }>;
  repoPath: string;
  isSelected: boolean;
  showReplace: boolean;
  onClick: (filePath: string, match: SearchMatch) => void;
  onReplaceSingle: (repoPath: string, path: string, match: SearchMatch) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  return (
    <div
      onClick={() => onClick(row.file.path, row.match)}
      style={{
        paddingLeft: `${row.depth * 14 + 24}px`,
        height: `${ROW_HEIGHT}px`,
      }}
      className={cn(
        "group/match flex items-center justify-between pr-2 text-xs cursor-pointer transition-colors border-l-2",
        isSelected
          ? "bg-primary/20 border-primary text-foreground font-medium"
          : "border-transparent hover:bg-accent/60 text-muted-foreground",
      )}
    >
      <div className="flex items-center gap-2 min-w-0 pr-2">
        <span className="font-mono text-[10px] text-muted-foreground/60 shrink-0 w-7 text-right select-none">
          {row.match.line_number}:
        </span>
        <div className="truncate min-w-0">
          <MatchSnippet match={row.match} maxLeadingChars={20} />
        </div>
      </div>

      {showReplace && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void onReplaceSingle(repoPath, row.file.path, row.match);
          }}
          className="opacity-0 group-hover/match:opacity-100 rounded p-1 hover:bg-muted text-muted-foreground hover:text-foreground transition-all cursor-pointer shrink-0"
          title={t("search.replaceThisMatch", "Replace occurrence")}
        >
          <Replace className="size-3" />
        </button>
      )}
    </div>
  );
}

function VirtualMoreRow({
  row,
  onClick,
}: {
  row: Extract<FlatSearchRow, { type: "more" }>;
  onClick: (filePath: string) => void;
}) {
  return (
    <div
      style={{
        paddingLeft: `${row.depth * 14 + 28}px`,
        height: `${ROW_HEIGHT}px`,
      }}
      className="flex items-center text-xs select-none"
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClick(row.filePath);
        }}
        className="text-[11px] text-primary/80 hover:text-primary hover:underline cursor-pointer font-medium"
      >
        +{row.remaining} more matches in this file...
      </button>
    </div>
  );
}
