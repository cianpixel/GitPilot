import { useState, useEffect, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  Folder,
  FolderOpen,
  ChevronRight,
  ArrowUp,
  RefreshCw,
  X,
  Check,
  Loader2,
  AlertCircle,
  Home,
  Search,
} from "lucide-react";
import type { SftpProfile, SftpRemoteItem } from "@/lib/ipc";
import { sftp } from "@/lib/ipc";
import { cn, cleanPath } from "@/lib/utils";

interface SftpFolderBrowserModalProps {
  isOpen: boolean;
  profile: SftpProfile;
  initialPath?: string;
  onClose: () => void;
  onSelect: (selectedPath: string) => void;
}

function normalizeRemotePath(p: string): string {
  const clean = cleanPath(p);
  if (!clean) return "/";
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
  const [currentDir, setCurrentDir] = useState<string>("/");
  const [selectedPath, setSelectedPath] = useState<string>("/");
  const [items, setItems] = useState<SftpRemoteItem[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");

  const loadDirectory = useCallback(
    async (dirPath: string) => {
      setIsLoading(true);
      setError(null);
      setSearchQuery("");
      try {
        const norm = normalizeRemotePath(dirPath);
        const result = await sftp.listRemoteWithProfile(profile, norm);
        // Only keep directories and sort alphabetically
        const dirs = (result as SftpRemoteItem[])
          .filter((item: SftpRemoteItem) => item.is_dir)
          .sort((a: SftpRemoteItem, b: SftpRemoteItem) => a.name.localeCompare(b.name));
        setItems(dirs);
        setCurrentDir(norm);
        setSelectedPath(norm);
      } catch (err: unknown) {
        console.error("Failed to list remote folder:", err);
        setError(typeof err === "string" ? err : (err as Error)?.message || "Failed to load directory");
      } finally {
        setIsLoading(false);
      }
    },
    [profile]
  );

  useEffect(() => {
    if (isOpen) {
      const startPath = initialPath && initialPath.trim() ? initialPath.trim() : "/";
      loadDirectory(startPath);
    }
  }, [isOpen, initialPath, loadDirectory]);

  const filteredItems = useMemo(() => {
    if (!searchQuery.trim()) return items;
    const q = searchQuery.toLowerCase().trim();
    return items.filter((d) => d.name.toLowerCase().includes(q));
  }, [items, searchQuery]);

  if (!isOpen) return null;

  const navigateUp = () => {
    if (currentDir === "/" || !currentDir) return;
    const parts = currentDir.split("/").filter(Boolean);
    parts.pop();
    const parent = parts.length === 0 ? "/" : `/${parts.join("/")}`;
    loadDirectory(parent);
  };

  const pathParts = currentDir === "/" ? [] : currentDir.split("/").filter(Boolean);

  const handleSelectCurrent = () => {
    onSelect(selectedPath || currentDir);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs select-none">
      <div className="flex flex-col w-full max-w-xl max-h-[85vh] rounded-xl border border-border bg-card shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3 bg-muted/40">
          <div className="flex items-center gap-2">
            <FolderOpen className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              {t("sftp.browseRemoteTitle", "Browse Remote Directory")}
            </h3>
            <span className="text-xs text-muted-foreground font-mono">
              ({profile.host})
            </span>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Toolbar & Breadcrumbs & Search */}
        <div className="flex flex-col gap-2 p-3 border-b border-border/80 bg-background/50">
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => loadDirectory("/")}
              className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              title={t("sftp.rootPath", "Root (/)")}
            >
              <Home className="size-3.5" />
            </button>
            <button
              onClick={navigateUp}
              disabled={currentDir === "/" || isLoading}
              className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground disabled:opacity-40 transition-colors cursor-pointer"
              title={t("sftp.upOneLevel", "Up one level")}
            >
              <ArrowUp className="size-3.5" />
            </button>
            <button
              onClick={() => loadDirectory(currentDir)}
              disabled={isLoading}
              className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              title={t("actions.refresh", "Refresh")}
            >
              <RefreshCw className={cn("size-3.5", isLoading && "animate-spin")} />
            </button>

            {/* Breadcrumb path bar */}
            <div className="flex flex-1 items-center gap-1 overflow-x-auto rounded border border-input/60 bg-muted/30 px-2 py-1 text-xs font-mono text-foreground min-w-0">
              <span
                onClick={() => loadDirectory("/")}
                className="cursor-pointer hover:underline text-primary font-bold shrink-0"
              >
                /
              </span>
              {pathParts.map((part, index) => {
                const fullSubPath = "/" + pathParts.slice(0, index + 1).join("/");
                const isLast = index === pathParts.length - 1;
                return (
                  <div key={fullSubPath} className="flex items-center gap-1 shrink-0">
                    <ChevronRight className="size-3 text-muted-foreground/60" />
                    <span
                      onClick={() => !isLast && loadDirectory(fullSubPath)}
                      className={cn(
                        "cursor-pointer hover:underline truncate max-w-[120px]",
                        isLast ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {part}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Search Bar */}
          <div className="relative flex items-center">
            <Search className="absolute left-2.5 size-3.5 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              placeholder={t("sftp.searchFolders", "Filter folders in this directory...")}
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
        </div>

        {/* Directory Listing Area */}
        <div className="flex-1 overflow-y-auto p-2 min-h-[260px] max-h-[380px] bg-background">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center h-full py-16 gap-2 text-muted-foreground">
              <Loader2 className="size-6 animate-spin text-primary" />
              <span className="text-xs">{t("sftp.loadingRemoteDir", "Listing directory...")}</span>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center h-full py-12 px-4 text-center gap-2">
              <AlertCircle className="size-8 text-destructive/80" />
              <p className="text-xs text-destructive font-medium max-w-sm">{error}</p>
              <button
                onClick={() => loadDirectory(currentDir)}
                className="mt-2 text-xs text-primary hover:underline cursor-pointer"
              >
                {t("common.tryAgain", "Try again")}
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full py-16 text-muted-foreground text-center">
              <Folder className="size-8 stroke-1 text-muted-foreground/40 mb-1" />
              <p className="text-xs">{t("sftp.noSubfolders", "No subdirectories in this folder")}</p>
              <p className="text-[11px] text-muted-foreground/70 mt-1">
                {t("sftp.canSelectFolderHint", "You can select this folder as your target remote path.")}
              </p>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full py-16 text-muted-foreground text-center">
              <Search className="size-8 stroke-1 text-muted-foreground/40 mb-1.5" />
              <p className="text-xs font-medium text-foreground">
                {t("sftp.noMatchingFolders", 'No folders match "{{query}}"', { query: searchQuery })}
              </p>
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="mt-2 text-xs text-primary hover:underline cursor-pointer"
              >
                {t("sftp.clearFilter", "Clear search filter")}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-0.5">
              {filteredItems.map((dir) => {
                const isSelected = selectedPath === dir.path;
                return (
                  <div
                    key={dir.path}
                    onDoubleClick={() => loadDirectory(dir.path)}
                    onClick={() => setSelectedPath(dir.path)}
                    className={cn(
                      "flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs cursor-pointer select-none transition-colors",
                      isSelected
                        ? "bg-primary/15 border border-primary/40 text-primary font-medium"
                        : "hover:bg-accent/60 text-foreground"
                    )}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Folder className="size-4 text-amber-500 fill-amber-500/20 shrink-0" />
                      <span className="font-mono truncate">{dir.name}</span>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        loadDirectory(dir.path);
                      }}
                      className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground text-[11px] flex items-center gap-0.5 cursor-pointer"
                      title={t("sftp.openFolder", "Open folder")}
                    >
                      <span>{t("common.open", "Open")}</span>
                      <ChevronRight className="size-3" />
                    </button>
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
            <span className="text-xs font-mono font-semibold text-primary truncate" title={selectedPath}>
              {selectedPath}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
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
