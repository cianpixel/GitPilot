import { useMemo, useState, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  Folder,
  FolderOpen,
  ChevronRight,
  ChevronDown,
  ArrowUpRight,
  ArrowDownLeft,
  ArrowUp,
  ArrowDown,
  Eye,
  CheckCircle2,
  AlertTriangle,
  PlusCircle,
  DownloadCloud,
  CheckCheck,
  Check,
  Minus,
  FileX,
  FolderMinus,
  Copy,
} from "lucide-react";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { FileIcon } from "@/features/editor/fileIcons";
import { cn } from "@/lib/utils";
import type { SftpCompareResult } from "@/lib/ipc";
import { useSftpStore } from "./store";
import { useSettingsStore } from "@/app/settings";

interface SftpCompareTableProps {
  localBase: string;
  onOpenDiff: (relativePath: string) => void;
}

const ROW_HEIGHT = 28; // 28px fixed row height for DOM virtualization
const OVERSCAN = 10;
const DEFAULT_FOLDER_LIMIT = 100;
const DEFAULT_LIST_LIMIT = 200;

function formatBytes(bytes: number | null): string {
  if (bytes === null || bytes === undefined) return "-";
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  item?: SftpCompareResult;
  children: TreeNode[];
}

interface FlatVirtualRow {
  key: string;
  isDir: boolean;
  name: string;
  path: string;
  depth: number;
  isCollapsed?: boolean;
  childCount?: number;
  childPaths?: string[];
  item?: SftpCompareResult;
  isMoreRow?: boolean;
  folderPath?: string;
  displayedCount?: number;
  totalCount?: number;
}

function buildTree(items: SftpCompareResult[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", isDir: true, children: [] };

  for (const item of items) {
    const parts = item.relative_path.split("/").filter(Boolean);
    let current = root;
    let currentPath = "";

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      const isLeaf = i === parts.length - 1;

      let existing = current.children.find((c) => c.name === part);
      if (!existing) {
        existing = {
          name: part,
          path: currentPath,
          isDir: !isLeaf || item.is_dir,
          item: isLeaf ? item : undefined,
          children: [],
        };
        current.children.push(existing);
      }
      current = existing;
    }
  }

  function sortNodes(nodes: TreeNode[]) {
    nodes.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) {
      if (node.isDir) sortNodes(node.children);
    }
  }

  sortNodes(root.children);
  return root.children;
}

export function SftpCompareTable({ localBase, onOpenDiff }: SftpCompareTableProps) {
  const { t } = useTranslation();
  const {
    compareResults,
    selectedPaths,
    toggleSelectPath,
    selectAllPaths,
    selectByStatus,
    clearSelectedPaths,
    filterStatus,
    treeViewMode,
    searchQuery,
    uploadSingle,
    downloadSingle,
    addIgnorePattern,
    isTransferring,
  } = useSftpStore();

  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const [folderLimits, setFolderLimits] = useState<Record<string, number>>({});
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: SftpCompareResult;
  } | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // Close context menu on outside click
  useEffect(() => {
    const handleOutside = () => setContextMenu(null);
    window.addEventListener("click", handleOutside);
    return () => window.removeEventListener("click", handleOutside);
  }, []);

  // ResizeObserver for container height
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const updateHeight = () => setViewportHeight(el.clientHeight || 600);
    updateHeight();

    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset folder limits when filter or results change
  useEffect(() => {
    setFolderLimits({});
    setScrollTop(0);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [filterStatus, compareResults]);

  const toggleFolder = (folderPath: string) => {
    setCollapsedFolders((prev) => ({
      ...prev,
      [folderPath]: !prev[folderPath],
    }));
  };

  // Filter items
  const filteredFiles = useMemo(() => {
    return compareResults.filter((item) => {
      if (item.is_dir) return false;

      if (filterStatus === "changes") {
        if (item.status === "synced") return false;
      } else if (filterStatus !== "all" && item.status !== filterStatus) {
        return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return item.relative_path.toLowerCase().includes(q);
      }
      return true;
    });
  }, [compareResults, filterStatus, searchQuery]);

  const treeRoots = useMemo(() => {
    if (treeViewMode !== "tree") return [];
    return buildTree(filteredFiles);
  }, [filteredFiles, treeViewMode]);

  // Helper to collect all child file paths in a tree node
  const collectChildPaths = (node: TreeNode): string[] => {
    if (!node.isDir && node.item) return [node.item.relative_path];
    return node.children.flatMap(collectChildPaths);
  };

  // Flatten visible rows (Tree or List) into FlatVirtualRow[] with per-folder limits
  const flatVisibleRows = useMemo(() => {
    const rows: FlatVirtualRow[] = [];

    if (treeViewMode === "tree") {
      function traverse(nodes: TreeNode[], depth: number, parentPath: string) {
        const limit = folderLimits[parentPath] ?? DEFAULT_FOLDER_LIMIT;
        const displayed = nodes.slice(0, limit);

        for (const node of displayed) {
          if (node.isDir) {
            const isCollapsed = Boolean(collapsedFolders[node.path]);
            const childPaths = collectChildPaths(node);

            rows.push({
              key: `dir:${node.path}`,
              isDir: true,
              name: node.name,
              path: node.path,
              depth,
              isCollapsed,
              childCount: childPaths.length,
              childPaths,
            });

            if (!isCollapsed) {
              traverse(node.children, depth + 1, node.path);
            }
          } else if (node.item) {
            rows.push({
              key: `file:${node.item.relative_path}`,
              isDir: false,
              name: node.name,
              path: node.item.relative_path,
              depth,
              item: node.item,
            });
          }
        }

        if (nodes.length > limit || (nodes.length > DEFAULT_FOLDER_LIMIT && limit >= nodes.length)) {
          rows.push({
            key: `more:${parentPath || "__root__"}`,
            isDir: false,
            isMoreRow: true,
            name: "",
            path: parentPath || "__root__",
            depth,
            folderPath: parentPath,
            displayedCount: displayed.length,
            totalCount: nodes.length,
          });
        }
      }

      traverse(treeRoots, 0, "");
    } else {
      const limit = folderLimits["__list__"] ?? DEFAULT_LIST_LIMIT;
      const displayed = filteredFiles.slice(0, limit);

      for (const item of displayed) {
        const fileName = item.relative_path.split("/").pop() || item.relative_path;
        rows.push({
          key: `file:${item.relative_path}`,
          isDir: false,
          name: fileName,
          path: item.relative_path,
          depth: 0,
          item,
        });
      }

      if (filteredFiles.length > limit || (filteredFiles.length > DEFAULT_LIST_LIMIT && limit >= filteredFiles.length)) {
        rows.push({
          key: "more:__list__",
          isDir: false,
          isMoreRow: true,
          name: "",
          path: "__list__",
          depth: 0,
          folderPath: "__list__",
          displayedCount: displayed.length,
          totalCount: filteredFiles.length,
        });
      }
    }

    return rows;
  }, [treeViewMode, treeRoots, filteredFiles, collapsedFolders, folderLimits]);

  // Virtual scrolling calculations
  const totalCount = flatVisibleRows.length;
  const totalHeight = totalCount * ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
  const endIndex = Math.min(totalCount, startIndex + visibleCount);
  const visibleRows = flatVisibleRows.slice(startIndex, endIndex);
  const offsetY = startIndex * ROW_HEIGHT;

  const allSelected =
    filteredFiles.length > 0 &&
    filteredFiles.every((f) => selectedPaths.has(f.relative_path));

  const someSelected =
    !allSelected &&
    filteredFiles.some((f) => selectedPaths.has(f.relative_path));

  const handleToggleAll = () => {
    if (allSelected) {
      clearSelectedPaths();
    } else {
      selectAllPaths(filteredFiles.map((f) => f.relative_path));
    }
  };

  const sftpBadgeStyle = useSettingsStore((s) => s.sftpBadgeStyle);
  const setSftpBadgeStyle = useSettingsStore((s) => s.setSftpBadgeStyle);

  const getStatusBadge = (item: SftpCompareResult) => {
    switch (item.status) {
      case "synced": {
        const label =
          sftpBadgeStyle === "icon_only"
            ? null
            : sftpBadgeStyle === "compact"
              ? t("sftp.statusSyncedCompact", "Sync")
              : t("sftp.statusSynced", "Synced");
        return (
          <span
            title={t("sftp.statusSynced", "Synced")}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 shrink-0"
          >
            <CheckCircle2 className="size-3 shrink-0" />
            {label && <span>{label}</span>}
          </span>
        );
      }
      case "modified": {
        let tooltip = t("sftp.statusModified", "Modified");
        if (item.diff_reason === "size") {
          tooltip += ` (${t("sftp.diffReasonSize", "Different size")})`;
        } else if (item.diff_reason === "timestamp") {
          tooltip += ` (${t("sftp.diffReasonTimestamp", "Different time")}: ${
            item.newer_side === "local"
              ? t("sftp.localNewer", "Local newer")
              : item.newer_side === "remote"
                ? t("sftp.remoteNewer", "Remote newer")
                : t("sftp.sameAge", "Same")
          })`;
        } else if (item.diff_reason === "checksum") {
          tooltip += ` (${t("sftp.diffReasonChecksum", "Checksum differs")})`;
        } else if (item.newer_side === "local") {
          tooltip += ` (${t("sftp.localNewer", "Local newer")})`;
        } else if (item.newer_side === "remote") {
          tooltip += ` (${t("sftp.remoteNewer", "Remote newer")})`;
        }

        const label =
          sftpBadgeStyle === "icon_only"
            ? null
            : sftpBadgeStyle === "compact"
              ? t("sftp.statusModifiedCompact", "Mod")
              : t("sftp.statusModified", "Modified");
        return (
          <span
            title={tooltip}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 text-amber-500 border border-amber-500/20 shrink-0"
          >
            <AlertTriangle className="size-3 shrink-0" />
            {label && <span>{label}</span>}
            {item.newer_side === "local" && (
              <span title={t("sftp.localNewer", "Local is newer")} className="inline-flex">
                <ArrowUp className="size-2.5 text-blue-500 stroke-[2.5]" />
              </span>
            )}
            {item.newer_side === "remote" && (
              <span title={t("sftp.remoteNewer", "Remote is newer")} className="inline-flex">
                <ArrowDown className="size-2.5 text-purple-500 stroke-[2.5]" />
              </span>
            )}
          </span>
        );
      }
      case "local_only": {
        const label =
          sftpBadgeStyle === "icon_only"
            ? null
            : sftpBadgeStyle === "compact"
              ? t("sftp.statusLocalOnlyCompact", "Local")
              : t("sftp.statusLocalOnly", "Local Only");
        return (
          <span
            title={t("sftp.statusLocalOnly", "Local Only")}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/10 text-blue-500 border border-blue-500/20 shrink-0"
          >
            <PlusCircle className="size-3 shrink-0" />
            {label && <span>{label}</span>}
          </span>
        );
      }
      case "remote_only": {
        const label =
          sftpBadgeStyle === "icon_only"
            ? null
            : sftpBadgeStyle === "compact"
              ? t("sftp.statusRemoteOnlyCompact", "Remote")
              : t("sftp.statusRemoteOnly", "Remote Only");
        return (
          <span
            title={t("sftp.statusRemoteOnly", "Remote Only")}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-500/10 text-purple-500 border border-purple-500/20 shrink-0"
          >
            <DownloadCloud className="size-3 shrink-0" />
            {label && <span>{label}</span>}
          </span>
        );
      }
    }
  };

  if (compareResults.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-muted-foreground">
        <Folder className="size-10 stroke-[1.2] mb-2 opacity-40 text-primary" />
        <p className="text-xs font-medium text-foreground">
          {t("sftp.noComparisonYet", "No comparison results yet")}
        </p>
        <p className="text-[11px] text-muted-foreground mt-1 max-w-sm">
          {t(
            "sftp.scanHint",
            "Click 'Scan & Compare' above to inspect differences between local workspace and remote SFTP server.",
          )}
        </p>
      </div>
    );
  }

  if (filteredFiles.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-muted-foreground">
        <CheckCircle2 className="size-10 stroke-[1.2] mb-2 text-emerald-500 opacity-60" />
        <p className="text-xs font-medium text-foreground">
          {filterStatus === "changes"
            ? t("sftp.allSynced", "All files are synchronized!")
            : t("editor.noMatchingFiles", 'No files match "{{query}}"', { query: searchQuery })}
        </p>
        <p className="text-[11px] text-muted-foreground mt-1">
          {filterStatus === "changes" &&
            t("sftp.noChangesHint", "No modified, local-only or remote-only files detected.")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden text-xs bg-background">
      {/* Quick Selection Helpers */}
      <div className="flex items-center justify-between px-3 py-1 bg-muted/20 border-b border-border/40 text-[11px] text-muted-foreground select-none shrink-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <div
            role="checkbox"
            aria-checked={allSelected}
            onClick={handleToggleAll}
            className={cn(
              "flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors",
              allSelected
                ? "border-primary bg-primary text-primary-foreground"
                : someSelected
                  ? "border-primary bg-primary/20 text-primary"
                  : "border-muted-foreground/40 hover:border-muted-foreground bg-background",
            )}
            title="Select / Deselect all"
          >
            {allSelected ? (
              <Check className="size-2.5 stroke-[2.5]" />
            ) : someSelected ? (
              <Minus className="size-2.5 stroke-[2.5]" />
            ) : null}
          </div>
          <CheckCheck className="size-3.5 text-primary" />
          <span>{t("sftp.quickSelect", "Select:")}</span>
          <button
            onClick={() => selectByStatus("modified")}
            className="px-1 py-0.5 rounded hover:bg-muted hover:text-amber-500 transition-colors cursor-pointer font-medium"
          >
            {t("sftp.statusModified", "Modified")}
          </button>
          <span>•</span>
          <button
            onClick={() => selectByStatus("local_only")}
            className="px-1 py-0.5 rounded hover:bg-muted hover:text-blue-500 transition-colors cursor-pointer font-medium"
          >
            {t("sftp.statusLocalOnly", "Local")}
          </button>
          <span>•</span>
          <button
            onClick={() => selectByStatus("remote_only")}
            className="px-1 py-0.5 rounded hover:bg-muted hover:text-purple-500 transition-colors cursor-pointer font-medium"
          >
            {t("sftp.statusRemoteOnly", "Remote")}
          </button>
        </div>

        <div className="flex items-center gap-3">
          {/* Badge Display Style Switcher */}
          <div className="flex items-center gap-0.5 bg-muted/60 p-0.5 rounded border border-border/50 text-[10px] select-none">
            <button
              onClick={() => setSftpBadgeStyle("full")}
              className={cn(
                "px-1.5 py-0.5 rounded cursor-pointer transition-colors",
                sftpBadgeStyle === "full"
                  ? "bg-background text-foreground font-semibold shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
              title={t("sftp.badgeStyleFull", "Full text")}
            >
              Full
            </button>
            <button
              onClick={() => setSftpBadgeStyle("compact")}
              className={cn(
                "px-1.5 py-0.5 rounded cursor-pointer transition-colors",
                sftpBadgeStyle === "compact"
                  ? "bg-background text-foreground font-semibold shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
              title={t("sftp.badgeStyleCompact", "Compact")}
            >
              Compact
            </button>
            <button
              onClick={() => setSftpBadgeStyle("icon_only")}
              className={cn(
                "px-1.5 py-0.5 rounded cursor-pointer transition-colors",
                sftpBadgeStyle === "icon_only"
                  ? "bg-background text-foreground font-semibold shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
              title={t("sftp.badgeStyleIconOnly", "Icon only")}
            >
              Icon
            </button>
          </div>

          <div className="text-[10px] text-muted-foreground hidden sm:inline">
            {t("editor.showingFiles", "Showing {{count}} of {{total}} files", {
              count: flatVisibleRows.filter((r) => !r.isDir && !r.isMoreRow).length,
              total: filteredFiles.length,
            })}
          </div>
        </div>
      </div>

      {/* Virtualized List Container (60fps with 14,000+ items) */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="flex-1 overflow-y-auto overflow-x-hidden scrollbar-thin relative"
      >
        <div style={{ height: `${totalHeight}px`, position: "relative", width: "100%" }}>
          <div
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              transform: `translateY(${offsetY}px)`,
            }}
          >
            {visibleRows.map((row) => {
              if (row.isMoreRow) {
                const { folderPath = "", displayedCount = 0, totalCount = 0, depth } = row;
                const remaining = totalCount - displayedCount;
                const nextChunk = Math.min(remaining, 200);
                const isFullyExpanded = displayedCount >= totalCount;

                return (
                  <div
                    key={row.key}
                    style={{
                      paddingLeft: `${Math.max(8, depth * 14 + 8)}px`,
                      height: `${ROW_HEIGHT}px`,
                    }}
                    className="flex items-center gap-1.5 pr-2 text-xs select-none border-b border-border/20 bg-muted/15 font-mono"
                  >
                    {!isFullyExpanded && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setFolderLimits((prev) => ({
                            ...prev,
                            [folderPath]: (prev[folderPath] ?? (treeViewMode === "tree" ? 100 : 200)) + 200,
                          }));
                        }}
                        className="flex items-center gap-1 px-2 py-0.5 rounded bg-muted/70 hover:bg-accent text-primary text-[11px] font-medium border border-border/50 hover:border-primary/40 transition-colors cursor-pointer"
                      >
                        <span>+{nextChunk.toLocaleString()} more</span>
                        <span className="text-[10px] text-muted-foreground font-mono">
                          ({displayedCount.toLocaleString()}/{totalCount.toLocaleString()})
                        </span>
                      </button>
                    )}

                    {!isFullyExpanded && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setFolderLimits((prev) => ({
                            ...prev,
                            [folderPath]: totalCount,
                          }));
                        }}
                        className="px-1.5 py-0.5 rounded hover:bg-muted text-[10px] text-muted-foreground hover:text-foreground underline transition-colors cursor-pointer"
                      >
                        {t("editor.loadAllCount", "Load all ({{count}})", { count: totalCount })}
                      </button>
                    )}

                    {(displayedCount > (treeViewMode === "tree" ? DEFAULT_FOLDER_LIMIT : DEFAULT_LIST_LIMIT) || isFullyExpanded) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setFolderLimits((prev) => {
                            const next = { ...prev };
                            delete next[folderPath];
                            return next;
                          });
                        }}
                        className="px-1.5 py-0.5 rounded hover:bg-muted text-[10px] text-muted-foreground hover:text-foreground underline transition-colors cursor-pointer"
                        title={t("editor.collapseCount", "Collapse to default")}
                      >
                        {t("editor.collapse", "Collapse")}
                      </button>
                    )}
                  </div>
                );
              }

              if (row.isDir) {
                const childPaths = row.childPaths || [];
                const isAllChecked =
                  childPaths.length > 0 && childPaths.every((p) => selectedPaths.has(p));
                const isSomeChecked = childPaths.some((p) => selectedPaths.has(p));

                return (
                  <div
                    key={row.key}
                    style={{
                      height: `${ROW_HEIGHT}px`,
                      paddingLeft: `${row.depth * 14 + 6}px`,
                    }}
                    className="group flex items-center gap-1.5 pr-2 hover:bg-muted/40 transition-colors text-xs font-mono select-none border-b border-border/20"
                  >
                    <button
                      onClick={() => toggleFolder(row.path)}
                      className="p-0.5 text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                    >
                      {row.isCollapsed ? (
                        <ChevronRight className="size-3.5" />
                      ) : (
                        <ChevronDown className="size-3.5" />
                      )}
                    </button>

                    <div
                      role="checkbox"
                      aria-checked={isAllChecked}
                      onClick={(e) => {
                        e.stopPropagation();
                        const next = new Set(selectedPaths);
                        if (isAllChecked) {
                          for (const p of childPaths) next.delete(p);
                        } else {
                          for (const p of childPaths) next.add(p);
                        }
                        selectAllPaths(Array.from(next));
                      }}
                      className={cn(
                        "flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors",
                        isAllChecked
                          ? "border-primary bg-primary text-primary-foreground"
                          : isSomeChecked
                            ? "border-primary bg-primary/20 text-primary"
                            : "border-muted-foreground/40 hover:border-muted-foreground bg-background",
                      )}
                    >
                      {isAllChecked ? (
                        <Check className="size-2.5 stroke-[2.5]" />
                      ) : isSomeChecked ? (
                        <Minus className="size-2.5 stroke-[2.5]" />
                      ) : null}
                    </div>

                    <div
                      onClick={() => toggleFolder(row.path)}
                      className="flex items-center gap-1.5 flex-1 min-w-0 cursor-pointer font-semibold text-foreground truncate"
                    >
                      {row.isCollapsed ? (
                        <Folder className="size-3.5 text-amber-500 shrink-0" />
                      ) : (
                        <FolderOpen className="size-3.5 text-amber-500 shrink-0" />
                      )}
                      <span className="truncate">{row.name}</span>
                      <span className="text-[10px] text-muted-foreground font-normal">
                        ({row.childCount})
                      </span>
                    </div>
                  </div>
                );
              }

              // Leaf file row
              const item = row.item!;
              const isSelected = selectedPaths.has(item.relative_path);

              return (
                <div
                  key={row.key}
                  style={{
                    height: `${ROW_HEIGHT}px`,
                    paddingLeft: `${row.depth * 14 + 6}px`,
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setContextMenu({ x: e.clientX, y: e.clientY, item });
                  }}
                  className={`group flex items-center justify-between gap-2 pr-2 hover:bg-muted/40 transition-colors text-xs font-mono border-b border-border/20 cursor-pointer ${
                    isSelected ? "bg-primary/5" : ""
                  }`}
                >
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <div
                      role="checkbox"
                      aria-checked={isSelected}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSelectPath(item.relative_path);
                      }}
                      className={cn(
                        "flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors",
                        isSelected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-muted-foreground/40 hover:border-muted-foreground bg-background",
                      )}
                    >
                      {isSelected && <Check className="size-2.5 stroke-[2.5]" />}
                    </div>
                    <FileIcon name={row.name} isDir={false} />
                    <span
                      className="truncate text-foreground"
                      title={item.relative_path}
                    >
                      {treeViewMode === "tree" ? row.name : item.relative_path}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {getStatusBadge(item)}
                    <span className="text-[11px] text-muted-foreground hidden sm:inline w-16 text-right">
                      {formatBytes(item.local_size || item.remote_size)}
                    </span>

                    <div className="flex items-center gap-1 opacity-80 group-hover:opacity-100">
                      {item.status === "modified" && (
                        <button
                          onClick={() => onOpenDiff(item.relative_path)}
                          title={t("sftp.viewDiff", "View Diff")}
                          className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                        >
                          <Eye className="size-3.5 text-primary" />
                        </button>
                      )}
                      {(item.status === "modified" || item.status === "local_only") && (
                        <button
                          disabled={isTransferring}
                          onClick={() => uploadSingle(localBase, item.relative_path)}
                          title={t("sftp.upload", "Upload to Server")}
                          className="p-1 rounded text-muted-foreground hover:text-primary hover:bg-muted transition-colors cursor-pointer"
                        >
                          <ArrowUpRight className="size-3.5 text-primary" />
                        </button>
                      )}
                      {(item.status === "modified" || item.status === "remote_only") && (
                        <button
                          disabled={isTransferring}
                          onClick={() => downloadSingle(localBase, item.relative_path)}
                          title={t("sftp.download", "Download from Server")}
                          className="p-1 rounded text-muted-foreground hover:text-amber-500 hover:bg-muted transition-colors cursor-pointer"
                        >
                          <ArrowDownLeft className="size-3.5 text-amber-500" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Row Context Menu */}
      {contextMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 200),
            top: Math.min(contextMenu.y, window.innerHeight - 240),
          }}
          className="fixed z-50 min-w-[195px] rounded-md border bg-popover p-1 shadow-lg text-xs font-sans"
        >
          {contextMenu.item.status === "modified" && (
            <div className="px-2 py-1 text-[10px] text-muted-foreground border-b border-border/40 mb-1">
              <div>
                {t("sftp.diffReason", "Diff")}:{" "}
                <span className="text-foreground font-medium">
                  {contextMenu.item.diff_reason === "size"
                    ? t("sftp.diffReasonSize", "Different size")
                    : contextMenu.item.diff_reason === "checksum"
                      ? t("sftp.diffReasonChecksum", "Checksum differs")
                      : t("sftp.diffReasonTimestamp", "Different time")}
                </span>
              </div>
              {contextMenu.item.newer_side && (
                <div className="flex items-center gap-1 mt-0.5 font-semibold text-foreground">
                  {contextMenu.item.newer_side === "local" ? (
                    <>
                      <ArrowUp className="size-2.5 text-blue-500" />
                      <span>{t("sftp.localNewer", "Local is newer")}</span>
                    </>
                  ) : contextMenu.item.newer_side === "remote" ? (
                    <>
                      <ArrowDown className="size-2.5 text-purple-500" />
                      <span>{t("sftp.remoteNewer", "Remote is newer")}</span>
                    </>
                  ) : null}
                </div>
              )}
            </div>
          )}

          {contextMenu.item.status === "modified" && (
            <button
              onClick={() => {
                onOpenDiff(contextMenu.item.relative_path);
                setContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
            >
              <Eye className="size-3.5 text-primary" />
              <span>{t("sftp.viewDiff", "View Diff")}</span>
            </button>
          )}

          {(contextMenu.item.status === "modified" || contextMenu.item.status === "local_only") && (
            <button
              disabled={isTransferring}
              onClick={() => {
                const path = contextMenu.item.relative_path;
                setContextMenu(null);
                void uploadSingle(localBase, path);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent text-primary cursor-pointer disabled:opacity-40"
            >
              <ArrowUpRight className="size-3.5" />
              <span>{t("sftp.upload", "Upload to Server")}</span>
            </button>
          )}

          {(contextMenu.item.status === "modified" || contextMenu.item.status === "remote_only") && (
            <button
              disabled={isTransferring}
              onClick={() => {
                const path = contextMenu.item.relative_path;
                setContextMenu(null);
                void downloadSingle(localBase, path);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent text-amber-500 cursor-pointer disabled:opacity-40"
            >
              <ArrowDownLeft className="size-3.5" />
              <span>{t("sftp.download", "Download from Server")}</span>
            </button>
          )}

          <div className="my-1 border-t border-border/50" />

          {/* Add to SFTP Ignore */}
          <button
            onClick={async () => {
              const path = contextMenu.item.relative_path;
              setContextMenu(null);
              await addIgnorePattern(path);
            }}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
          >
            <FolderMinus className="size-3.5 text-muted-foreground" />
            <span>{t("sftp.addToIgnore", "Add to SFTP Ignore")}</span>
          </button>

          {/* Add to .gitignore */}
          <button
            onClick={async () => {
              const path = contextMenu.item.relative_path;
              setContextMenu(null);
              if (!localBase) return;
              try {
                await ipc.repos.ignorePath(localBase, path);
                notify.success(t("actions.ignoreSuccess", "Added {{pattern}} to .gitignore", { pattern: path }));
              } catch (e) {
                notify.error(notify.humanize(notify.fromError(e)));
              }
            }}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
          >
            <FileX className="size-3.5 text-muted-foreground" />
            <span>{t("actions.addToGitignore", "Add to .gitignore")}</span>
          </button>

          {/* Copy Relative Path */}
          <button
            onClick={() => {
              void navigator.clipboard.writeText(contextMenu.item.relative_path);
              notify.info(t("editor.copiedPath", "Path copied to clipboard"));
              setContextMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
          >
            <Copy className="size-3.5 text-muted-foreground" />
            <span>{t("editor.copyPath", "Copy Relative Path")}</span>
          </button>
        </div>
      )}
    </div>
  );
}
