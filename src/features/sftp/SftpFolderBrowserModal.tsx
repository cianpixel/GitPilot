import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Folder,
  FolderOpen,
  Server,
  ChevronRight,
  ChevronDown,
  RefreshCw,
  X,
  Check,
  Loader2,
  AlertCircle,
  Search,
  FolderMinus,
  FolderPlus,
} from "lucide-react";
import type { SftpProfile, SftpRemoteItem } from "@/lib/ipc";
import { sftp } from "@/lib/ipc";
import { cn, cleanPath, getFileName } from "@/lib/utils";

interface FlatRemoteFolderRow {
  name: string;
  path: string;
  depth: number;
  isRoot: boolean;
  hasChildren: boolean;
  isExpanded: boolean;
  isLoading: boolean;
}

interface SftpFolderBrowserModalProps {
  isOpen: boolean;
  profile: SftpProfile;
  initialPath?: string;
  onClose: () => void;
  onSelect: (selectedPath: string) => void;
}

function normalizeRemotePath(p?: string | null): string {
  const clean = cleanPath(p);
  if (!clean || clean === "/") return "/";
  return clean.startsWith("/") ? clean : `/${clean}`;
}

export function SftpFolderBrowserModal({
  isOpen,
  profile,
  initialPath = "/",
  onClose,
  onSelect,
}: SftpFolderBrowserModalProps) {
  const { t } = useTranslation();

  // Tree directory cache: maps normalized remote folder path ("/" for root) to child folders
  const [dirMap, setDirMap] = useState<Record<string, SftpRemoteItem[]>>({});
  const dirMapRef = useRef<Record<string, SftpRemoteItem[]>>({});
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({ "/": true });
  const [loadingFolders, setLoadingFolders] = useState<Record<string, boolean>>({});
  const [selectedPath, setSelectedPath] = useState<string>("/");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [rootError, setRootError] = useState<string | null>(null);

  const inFlightRef = useRef<Set<string>>(new Set());
  const initializedOpenRef = useRef<boolean>(false);

  // Load child directories for a specific remote folder path
  const loadFolderChildren = useCallback(
    async (dirPath: string): Promise<SftpRemoteItem[]> => {
      const norm = normalizeRemotePath(dirPath);

      // If already cached, return from cache immediately
      if (dirMapRef.current[norm] !== undefined) {
        return dirMapRef.current[norm]!;
      }
      if (inFlightRef.current.has(norm)) {
        return [];
      }

      inFlightRef.current.add(norm);
      setLoadingFolders((prev) => ({ ...prev, [norm]: true }));

      try {
        const result = await sftp.listRemoteWithProfile(profile, norm);
        // Only keep directories and sort alphabetically
        const dirs = (result as SftpRemoteItem[])
          .filter((item) => item.is_dir)
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

        dirMapRef.current = { ...dirMapRef.current, [norm]: dirs };
        setDirMap((prev) => ({ ...prev, [norm]: dirs }));
        if (norm === "/") {
          setRootError(null);
        }
        return dirs;
      } catch (err: unknown) {
        console.error(`Failed to list remote directory "${norm}":`, err);
        const errMsg = typeof err === "string" ? err : (err as Error)?.message || "Failed to load directory";
        if (norm === "/") {
          setRootError(errMsg);
        }
        return [];
      } finally {
        inFlightRef.current.delete(norm);
        setLoadingFolders((prev) => ({ ...prev, [norm]: false }));
      }
    },
    [profile]
  );

  // Initialize and auto-expand path leading to initialPath
  useEffect(() => {
    if (!isOpen) {
      initializedOpenRef.current = false;
      return;
    }

    if (initializedOpenRef.current) return;
    initializedOpenRef.current = true;

    const startNorm = normalizeRemotePath(initialPath);
    setSelectedPath(startNorm);
    setSearchQuery("");

    // Load root folder first and expand ancestors of initialPath
    void (async () => {
      await loadFolderChildren("/");
      if (startNorm && startNorm !== "/") {
        const segments = startNorm.split("/").filter(Boolean);
        const newExpanded: Record<string, boolean> = { "/": true };

        let curr = "";
        for (const seg of segments) {
          curr = `${curr}/${seg}`;
          newExpanded[curr] = true;
          await loadFolderChildren(curr);
        }
        setExpandedFolders((prev) => ({ ...prev, ...newExpanded }));
      } else {
        setExpandedFolders({ "/": true });
      }
    })();
  }, [isOpen, initialPath, loadFolderChildren]);

  // Toggle folder expansion
  const toggleExpand = useCallback(
    async (folderPath: string, e?: React.MouseEvent) => {
      e?.stopPropagation();
      const norm = normalizeRemotePath(folderPath);
      const isCurrentlyExpanded = !!expandedFolders[norm];
      const nextExpanded = !isCurrentlyExpanded;

      setExpandedFolders((prev) => ({ ...prev, [norm]: nextExpanded }));

      // If opening and not yet cached, fetch its subdirectories
      if (nextExpanded && dirMapRef.current[norm] === undefined) {
        await loadFolderChildren(norm);
      }
    },
    [expandedFolders, loadFolderChildren]
  );

  const handleRefresh = useCallback(() => {
    dirMapRef.current = {};
    setDirMap({});
    void loadFolderChildren("/");
  }, [loadFolderChildren]);

  const handleCollapseAll = useCallback(() => {
    setExpandedFolders({ "/": true });
  }, []);

  const handleExpandAll = useCallback(() => {
    const allKnownPaths = Object.keys(dirMap);
    const updated: Record<string, boolean> = { "/": true };
    for (const p of allKnownPaths) {
      updated[p] = true;
    }
    setExpandedFolders(updated);
  }, [dirMap]);

  // Build flattened hierarchical tree for standard list rendering
  const flatTreeRows = useMemo(() => {
    const rows: FlatRemoteFolderRow[] = [];
    const isRootExpanded = !!expandedFolders["/"];
    const isRootLoading = !!loadingFolders["/"];
    const rootChildren = dirMap["/"] || [];

    // 1. Root node (/)
    rows.push({
      name: "/",
      path: "/",
      depth: 0,
      isRoot: true,
      hasChildren: rootChildren.length > 0 || isRootLoading,
      isExpanded: isRootExpanded,
      isLoading: isRootLoading,
    });

    if (!isRootExpanded) {
      return rows;
    }

    // 2. Recursive traversal of expanded folders
    const traverse = (parentPath: string, depth: number) => {
      const children = dirMap[parentPath] || [];
      for (const child of children) {
        const normChildPath = normalizeRemotePath(child.path);
        const isChildExpanded = !!expandedFolders[normChildPath];
        const isChildLoading = !!loadingFolders[normChildPath];
        const grandChildren = dirMap[normChildPath];
        // If undefined, it hasn't been loaded yet (assume might have children)
        const hasChildren = grandChildren === undefined ? true : grandChildren.length > 0;

        rows.push({
          name: child.name || getFileName(child.path),
          path: normChildPath,
          depth,
          isRoot: false,
          hasChildren,
          isExpanded: isChildExpanded,
          isLoading: isChildLoading,
        });

        if (isChildExpanded) {
          traverse(normChildPath, depth + 1);
        }
      }
    };

    traverse("/", 1);
    return rows;
  }, [dirMap, expandedFolders, loadingFolders]);

  // Filter rows if search query is provided
  const visibleRows = useMemo(() => {
    if (!searchQuery.trim()) return flatTreeRows;
    const q = searchQuery.toLowerCase().trim();
    return flatTreeRows.filter(
      (r) => r.isRoot || r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q)
    );
  }, [flatTreeRows, searchQuery]);

  if (!isOpen) return null;

  const handleSelectCurrent = () => {
    onSelect(selectedPath || "/");
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs select-none">
      <div className="flex flex-col w-full max-w-xl max-h-[85vh] rounded-xl border border-border bg-card shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3 bg-muted/40">
          <div className="flex items-center gap-2">
            <Server className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              {t("sftp.browseRemoteTitle", "Browse Remote Directory")}
            </h3>
            <span className="text-xs text-muted-foreground font-mono truncate max-w-[220px]" title={profile.host}>
              ({profile.name || profile.host})
            </span>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Toolbar & Filter */}
        <div className="flex flex-col gap-2 p-3 border-b border-border/80 bg-background/50">
          <div className="flex items-center justify-between gap-2">
            {/* Search Input */}
            <div className="relative flex-1 flex items-center">
              <Search className="absolute left-2.5 size-3.5 text-muted-foreground pointer-events-none" />
              <input
                type="text"
                placeholder={t("sftp.searchFolders", "Filter folders in tree...")}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded-md border border-input/60 bg-muted/20 pl-8 pr-7 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-primary focus:bg-background transition-all"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 p-0.5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                  title={t("sftp.clearSearch", "Clear search")}
                >
                  <X className="size-3" />
                </button>
              )}
            </div>

            {/* Tree Action Buttons */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handleExpandAll}
                className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                title={t("sftp.expandAll", "Expand All")}
              >
                <FolderPlus className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={handleCollapseAll}
                className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                title={t("sftp.collapseAll", "Collapse All")}
              >
                <FolderMinus className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRefresh}
                className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                title={t("actions.refresh", "Refresh")}
              >
                <RefreshCw className={cn("size-3.5", loadingFolders["/"] && "animate-spin")} />
              </button>
            </div>
          </div>
        </div>

        {/* Tree Directory Content Area */}
        <div className="flex-1 overflow-y-auto p-1.5 min-h-[300px] max-h-[420px] bg-background font-mono text-xs">
          {rootError ? (
            <div className="flex flex-col items-center justify-center h-full py-12 px-4 text-center gap-2">
              <AlertCircle className="size-8 text-destructive/80" />
              <p className="text-xs text-destructive font-medium max-w-sm">{rootError}</p>
              <button
                onClick={handleRefresh}
                className="mt-2 text-xs text-primary hover:underline cursor-pointer"
              >
                {t("common.tryAgain", "Try again")}
              </button>
            </div>
          ) : visibleRows.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full py-16 text-muted-foreground text-center">
              <Folder className="size-8 stroke-1 text-muted-foreground/40 mb-1" />
              <p className="text-xs">{t("sftp.noSubfolders", "No subdirectories found")}</p>
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {visibleRows.map((row) => {
                const isSelected = selectedPath === row.path;
                return (
                  <div
                    key={row.path}
                    onClick={() => setSelectedPath(row.path)}
                    onDoubleClick={(e) => {
                      if (row.hasChildren) {
                        void toggleExpand(row.path, e);
                      }
                    }}
                    style={{ paddingLeft: `${row.depth * 18 + 6}px` }}
                    className={cn(
                      "flex items-center justify-between py-1.5 pr-2.5 rounded-md cursor-pointer select-none transition-colors group",
                      isSelected
                        ? "bg-primary/15 text-primary font-semibold ring-1 ring-inset ring-primary/40"
                        : "hover:bg-accent/60 text-foreground"
                    )}
                  >
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      {/* Expand / Collapse Chevron */}
                      {row.isLoading ? (
                        <div className="size-4 flex items-center justify-center shrink-0">
                          <Loader2 className="size-3 animate-spin text-primary" />
                        </div>
                      ) : row.hasChildren ? (
                        <button
                          type="button"
                          onClick={(e) => void toggleExpand(row.path, e)}
                          className="size-4 flex items-center justify-center rounded hover:bg-muted/80 text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                        >
                          {row.isExpanded ? (
                            <ChevronDown className="size-3.5" />
                          ) : (
                            <ChevronRight className="size-3.5" />
                          )}
                        </button>
                      ) : (
                        <div className="size-4 shrink-0" />
                      )}

                      {/* Folder Icon */}
                      {row.isRoot ? (
                        <Server className="size-4 text-primary shrink-0" />
                      ) : row.isExpanded ? (
                        <FolderOpen className="size-4 text-amber-500 fill-amber-500/20 shrink-0" />
                      ) : (
                        <Folder className="size-4 text-amber-500 fill-amber-500/20 shrink-0" />
                      )}

                      {/* Folder Name & Optional Path Hint */}
                      <span className="truncate">
                        {row.isRoot ? "/ (Root)" : row.name}
                      </span>
                      {!row.isRoot && (
                        <span className="text-[10px] text-muted-foreground/60 truncate hidden sm:inline">
                          ({row.path})
                        </span>
                      )}
                    </div>

                    {/* Quick Badge / Indicator */}
                    {isSelected && (
                      <span className="text-[9px] uppercase font-bold tracking-wider px-1.5 py-0.2 rounded bg-primary/20 text-primary shrink-0 ml-2">
                        {t("sftp.selected", "Selected")}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Selected Path & Footer Actions */}
        <div className="flex items-center justify-between border-t border-border bg-muted/40 p-3 gap-3">
          <div className="flex flex-col min-w-0 flex-1">
            <span className="text-[10px] text-muted-foreground font-medium uppercase tracking-wider">
              {t("sftp.selectedPath", "Selected Remote Path")}
            </span>
            <div className="flex items-center gap-1.5 truncate">
              <span className="text-xs font-mono font-semibold text-primary truncate" title={selectedPath}>
                {selectedPath || "/"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {selectedPath !== "/" && (
              <button
                type="button"
                onClick={() => setSelectedPath("/")}
                className="rounded-md border border-input bg-background hover:bg-accent px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer font-mono"
                title={t("sftp.rootPath", "Root (/)")}
              >
                /
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-input bg-background hover:bg-accent px-3 py-1.5 text-xs font-medium text-foreground transition-colors cursor-pointer"
            >
              {t("common.cancel", "Cancel")}
            </button>
            <button
              type="button"
              onClick={handleSelectCurrent}
              className="flex items-center gap-1.5 rounded-md bg-primary hover:bg-primary/90 px-3.5 py-1.5 text-xs font-semibold text-primary-foreground shadow-xs transition-colors cursor-pointer"
            >
              <Check className="size-3.5" />
              {t("sftp.useThisFolder", "Select This Folder")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
