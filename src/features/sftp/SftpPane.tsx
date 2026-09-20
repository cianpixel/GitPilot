import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Server,
  Plus,
  Settings,
  RefreshCw,
  ArrowUpRight,
  ArrowDownLeft,
  Search,
  FolderTree,
  List,
  Loader2,
  UploadCloud,
  DownloadCloud,
  X,
  Copy,
  FileCode,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useRepoStore } from "@/features/repos/store";
import { useEditorStore } from "@/features/editor/store";
import { useSftpStore } from "./store";
import { useSettingsStore } from "@/app/settings";
import { cn } from "@/lib/utils";
import type { SftpProfile } from "@/lib/ipc";
import { SftpProfileModal } from "./SftpProfileModal";
import { SftpCompareTable } from "./SftpCompareTable";
import { SftpRemoteTree } from "./SftpRemoteTree";
import { SftpServerManagerModal } from "./SftpServerManagerModal";

export function SftpPane() {
  const { t } = useTranslation();
  const { repos, activeRepoId: currentRepoId } = useRepoStore();
  const activeRepo = repos.find((r) => r.id === currentRepoId);
  const repoId = activeRepo?.id ?? null;
  const repoPath = activeRepo?.path ?? "";
  const sftpCompareMode = useSettingsStore((s) => s.sftpCompareMode);
  const setSftpCompareMode = useSettingsStore((s) => s.setSftpCompareMode);

  const {
    servers,
    profiles,
    activeProfileId,
    loadProfiles,
    setActiveProfileId,
    setEditingProfile,
    isProfileModalOpen,
    setIsProfileModalOpen,
    isServerManagerOpen,
    setIsServerManagerOpen,
    isScanning,
    isTransferring,
    activeTransfer,
    cancelTransfer,
    scanCompare,
    duplicateProfile,
    detectVsCodeConfig,
    importVsCodeProfiles,
    subView,
    setSubView,
    treeViewMode,
    setTreeViewMode,
    filterStatus,
    setFilterStatus,
    searchQuery,
    setSearchQuery,
    compareResults,
    selectedPaths,
    clearSelectedPaths,
    uploadSelected,
    downloadSelected,
    syncUp,
    syncDown,
  } = useSftpStore();

  const [detectedVsCodeProfiles, setDetectedVsCodeProfiles] = useState<SftpProfile[]>([]);
  const [isDismissedVsCode, setIsDismissedVsCode] = useState<boolean>(false);

  useEffect(() => {
    loadProfiles(repoId);
  }, [repoId, loadProfiles]);

  useEffect(() => {
    if (!repoPath) {
      setDetectedVsCodeProfiles([]);
      return;
    }
    setIsDismissedVsCode(false);
    detectVsCodeConfig(repoPath, repoId).then((found) => {
      const newProfiles = found.filter(
        (f) => !profiles.some((p) => p.host === f.host && p.remote_path === f.remote_path)
      );
      setDetectedVsCodeProfiles(newProfiles);
    });
  }, [repoPath, repoId, detectVsCodeConfig, profiles]);

  const activeProfile = profiles.find((p) => p.id === activeProfileId);

  const stats = {
    modified: compareResults.filter((r) => r.status === "modified" && !r.is_dir).length,
    localOnly: compareResults.filter((r) => r.status === "local_only" && !r.is_dir).length,
    remoteOnly: compareResults.filter((r) => r.status === "remote_only" && !r.is_dir).length,
    synced: compareResults.filter((r) => r.status === "synced" && !r.is_dir).length,
  };

  const totalChanges = stats.modified + stats.localOnly + stats.remoteOnly;
  const totalFiles = compareResults.filter((r) => !r.is_dir).length;
  const hasUpChanges = stats.modified > 0 || stats.localOnly > 0;
  const hasDownChanges = stats.modified > 0 || stats.remoteOnly > 0;

  // Only consider selected paths that actually exist and match current filter
  const validSelectedPaths = useMemo(() => {
    if (subView !== "compare") return selectedPaths;
    const activePaths = new Set(
      compareResults
        .filter((r) => {
          if (r.is_dir) return false;
          if (filterStatus === "changes") return r.status !== "synced";
          if (filterStatus !== "all") return r.status === filterStatus;
          return true;
        })
        .map((r) => r.relative_path)
    );
    const valid = new Set<string>();
    for (const p of selectedPaths) {
      if (activePaths.has(p)) valid.add(p);
    }
    return valid;
  }, [subView, selectedPaths, compareResults, filterStatus]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground select-none sftp-pane-container">
      {/* VS Code SFTP Auto-Detect Banner */}
      {detectedVsCodeProfiles.length > 0 && !isDismissedVsCode && (
        <div className="flex items-center justify-between px-3 py-1.5 bg-primary/10 border-b border-primary/20 text-xs text-foreground shrink-0 animate-in slide-in-from-top-1">
          <div className="flex items-center gap-2 min-w-0">
            <FileCode className="size-3.5 text-primary shrink-0" />
            <span className="truncate">
              {t(
                "sftp.detectedVsCodeConfig",
                "Found {{count}} SFTP profile(s) in .vscode/sftp.json",
                { count: detectedVsCodeProfiles.length }
              )}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={async () => {
                await importVsCodeProfiles(detectedVsCodeProfiles, repoId);
                setDetectedVsCodeProfiles([]);
              }}
              className="px-2 py-0.5 rounded bg-primary text-primary-foreground hover:bg-primary/90 text-[11px] font-medium transition-colors cursor-pointer shadow-2xs"
            >
              {t("sftp.importNow", "Import")}
            </button>
            <button
              onClick={() => setIsDismissedVsCode(true)}
              className="p-1 rounded hover:bg-primary/20 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              title={t("actions.dismiss", "Dismiss")}
            >
              <X className="size-3" />
            </button>
          </div>
        </div>
      )}

      {/* SFTP Profile Header Row 1 */}
      <div className="flex items-center justify-between gap-1 border-b border-border/80 bg-card/60 px-2 py-1 shrink-0">
        <div className="flex items-center gap-1.5 flex-1 min-w-0">
          <Server className="size-3.5 text-primary shrink-0" />
          {profiles.length > 0 ? (
            <select
              value={activeProfileId || ""}
              onChange={(e) => setActiveProfileId(e.target.value || null)}
              className="rounded border border-input/80 bg-background hover:border-input px-1.5 py-0.5 text-[11px] font-mono font-medium focus:outline-hidden focus:ring-1 focus:ring-primary truncate flex-1 min-w-0 transition-colors shadow-2xs"
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.host})
                </option>
              ))}
            </select>
          ) : (
            <span className="text-[11px] text-muted-foreground italic truncate">
              {t("sftp.noProfiles", "No SFTP profiles")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {activeProfile && (
            <>
              <button
                onClick={() => {
                  setEditingProfile(activeProfile);
                  setIsProfileModalOpen(true);
                }}
                title={t("sftp.editProfile", "Edit Profile")}
                className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <Settings className="size-3.5" />
              </button>
              <button
                onClick={() => duplicateProfile(activeProfile)}
                title={t("sftp.duplicateProfile", "Duplicate Profile (New Path)")}
                className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <Copy className="size-3.5" />
              </button>
            </>
          )}

          <button
            onClick={() => {
              setEditingProfile(null);
              setIsProfileModalOpen(true);
            }}
            title={t("sftp.newProfile", "Add SFTP Folder Profile")}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
          >
            <Plus className="size-3.5" />
          </button>

          <button
            onClick={() => setIsServerManagerOpen(true)}
            title={t("sftp.manageServers", "Manage SFTP Servers ({{count}} saved)", {
              count: servers.length,
            })}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer relative"
          >
            <Server className="size-3.5" />
          </button>

          {activeProfile && (
            <button
              disabled={isScanning || isTransferring || !repoPath}
              onClick={() => {
                if (subView === "compare") {
                  scanCompare(repoPath);
                } else {
                  useSftpStore.getState().clearRemoteCache(activeProfile.id);
                }
              }}
              title={subView === "compare" ? t("sftp.scanCompare", "Scan & Compare") : t("actions.refresh", "Refresh")}
              className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={cn("size-3.5", isScanning && "animate-spin text-primary")}
              />
            </button>
          )}
        </div>
      </div>

      {profiles.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-muted-foreground gap-2">
          <Server className="size-10 stroke-[1.2] opacity-40 mb-1 text-primary" />
          <p className="text-sm font-medium text-foreground">
            {t("sftp.noProfilesTitle", "No SFTP Profile For This Repository")}
          </p>
          <p className="text-xs text-muted-foreground max-w-xs">
            {t("sftp.noProfilesDesc", "Create a folder profile to connect this repository to a remote folder on your SFTP server.")}
          </p>
          <div className="flex items-center gap-2 mt-3">
            <button
              onClick={() => {
                setEditingProfile(null);
                setIsProfileModalOpen(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-semibold shadow-xs transition-colors cursor-pointer"
            >
              <Plus className="size-3.5" />
              <span>{t("sftp.newProfile", "Add SFTP Folder Profile")}</span>
            </button>
            <button
              onClick={() => setIsServerManagerOpen(true)}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-border bg-background hover:bg-muted text-xs font-medium text-foreground transition-colors cursor-pointer"
            >
              <Server className="size-3.5" />
              <span>{t("sftp.manageServersBtn", "Servers")}</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Header Row 2: Subview & ViewMode Switcher & Quick Sync */}
          <div className="flex items-center justify-between gap-1 border-b border-border/60 bg-muted/20 px-2 py-1 shrink-0 overflow-x-auto scrollbar-thin">
            <div className="flex items-center gap-1 shrink-0">
              {/* Subviews: Compare / Remote */}
              <div className="flex items-center bg-muted/60 p-0.5 rounded-md border border-border/50 text-[11px] shrink-0">
                <button
                  onClick={() => setSubView("compare")}
                  className={cn(
                    "px-2 py-0.5 rounded font-medium cursor-pointer transition-all text-[11px] whitespace-nowrap",
                    subView === "compare"
                      ? "bg-background text-foreground shadow-xs font-semibold"
                      : "text-muted-foreground hover:text-foreground hover:bg-background/40",
                  )}
                >
                  {t("sftp.compareView", "Compare")}
                </button>
                <button
                  onClick={() => {
                    setSubView("remote_tree");
                  }}
                  className={cn(
                    "px-2 py-0.5 rounded font-medium cursor-pointer transition-all text-[11px] whitespace-nowrap",
                    subView === "remote_tree"
                      ? "bg-background text-foreground shadow-xs font-semibold"
                      : "text-muted-foreground hover:text-foreground hover:bg-background/40",
                  )}
                >
                  {t("sftp.remoteTree", "Remote")}
                </button>
              </div>

              {/* Tree / List view toggle */}
              {subView === "compare" && (
                <div className="flex items-center bg-muted/60 p-0.5 rounded-md border border-border/50 shrink-0">
                  <button
                    onClick={() => setTreeViewMode("tree")}
                    title="Tree View"
                    className={cn(
                      "p-1 rounded cursor-pointer transition-all",
                      treeViewMode === "tree"
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground hover:bg-background/40",
                    )}
                  >
                    <FolderTree className="size-3" />
                  </button>
                  <button
                    onClick={() => setTreeViewMode("list")}
                    title="List View"
                    className={cn(
                      "p-1 rounded cursor-pointer transition-all",
                      treeViewMode === "list"
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground hover:bg-background/40",
                    )}
                  >
                    <List className="size-3" />
                  </button>
                </div>
              )}

              {/* Compare Mode Selector */}
              {subView === "compare" && (
                <div className="flex items-center bg-muted/60 p-0.5 rounded-md border border-border/50 text-[10px] shrink-0">
                  <button
                    onClick={() => {
                      if (sftpCompareMode !== "size_mtime") {
                        setSftpCompareMode("size_mtime");
                        if (repoPath) scanCompare(repoPath);
                      }
                    }}
                    title={t("sftp.modeSizeMtimeHint", "Compare by size and modified timestamp (recommended)")}
                    className={cn(
                      "px-1.5 py-0.5 rounded font-medium cursor-pointer transition-all whitespace-nowrap",
                      sftpCompareMode === "size_mtime"
                        ? "bg-background text-foreground shadow-xs font-semibold"
                        : "text-muted-foreground hover:text-foreground hover:bg-background/40",
                    )}
                  >
                    {t("sftp.modeSizeMtimeShort", "Size+Time")}
                  </button>
                  <button
                    onClick={() => {
                      if (sftpCompareMode !== "size_only") {
                        setSftpCompareMode("size_only");
                        if (repoPath) scanCompare(repoPath);
                      }
                    }}
                    title={t("sftp.modeSizeOnlyHint", "Compare by file size only")}
                    className={cn(
                      "px-1.5 py-0.5 rounded font-medium cursor-pointer transition-all whitespace-nowrap",
                      sftpCompareMode === "size_only"
                        ? "bg-background text-foreground shadow-xs font-semibold"
                        : "text-muted-foreground hover:text-foreground hover:bg-background/40",
                    )}
                  >
                    {t("sftp.modeSizeOnlyShort", "Size")}
                  </button>
                  <button
                    onClick={() => {
                      if (sftpCompareMode !== "checksum") {
                        setSftpCompareMode("checksum");
                        if (repoPath) scanCompare(repoPath);
                      }
                    }}
                    title={t("sftp.modeChecksumHint", "Deep content comparison via SHA256 checksum")}
                    className={cn(
                      "px-1.5 py-0.5 rounded font-medium cursor-pointer transition-all whitespace-nowrap",
                      sftpCompareMode === "checksum"
                        ? "bg-background text-foreground shadow-xs font-semibold"
                        : "text-muted-foreground hover:text-foreground hover:bg-background/40",
                    )}
                  >
                    {t("sftp.modeChecksumShort", "Hash")}
                  </button>
                </div>
              )}
            </div>

            {/* Quick Sync 1-Click Buttons */}
            {activeProfile && subView === "compare" && (
              <div className="flex items-center gap-1 shrink-0">
                {hasUpChanges && (
                  <button
                    disabled={isScanning || isTransferring || !repoPath}
                    onClick={() => syncUp(repoPath)}
                    title={`Sync Up (${stats.modified + stats.localOnly}) - ${t("sftp.syncUpHint", "Upload all modified and local-only files")}`}
                    className="flex items-center gap-1 px-1.5 py-0.5 rounded border border-primary/30 bg-primary/10 text-primary hover:bg-primary/20 text-[11px] font-medium cursor-pointer transition-all shadow-2xs disabled:opacity-50 whitespace-nowrap"
                  >
                    <UploadCloud className="size-3 shrink-0" />
                    <span className="sftp-sync-label">Sync Up</span>
                    <span className="px-1 py-0 rounded-full bg-primary/20 text-primary text-[9px] font-mono font-semibold leading-tight shrink-0">
                      {stats.modified + stats.localOnly}
                    </span>
                  </button>
                )}
                {hasDownChanges && (
                  <button
                    disabled={isScanning || isTransferring || !repoPath}
                    onClick={() => syncDown(repoPath)}
                    title={`Sync Down (${stats.modified + stats.remoteOnly}) - ${t("sftp.syncDownHint", "Download all modified and remote-only files")}`}
                    className="flex items-center gap-1 px-1.5 py-0.5 rounded border border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 text-[11px] font-medium cursor-pointer transition-all shadow-2xs disabled:opacity-50 whitespace-nowrap"
                  >
                    <DownloadCloud className="size-3 shrink-0" />
                    <span className="sftp-sync-label">Sync Down</span>
                    <span className="px-1 py-0 rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-400 text-[9px] font-mono font-semibold leading-tight shrink-0">
                      {stats.modified + stats.remoteOnly}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Header Row 3: Filter Tabs & Search */}
          {subView === "compare" && (
            <div className="flex items-center justify-between gap-1 border-b border-border/40 bg-muted/10 px-2 py-1 shrink-0 overflow-x-auto scrollbar-thin">
              <div className="flex items-center gap-0.5 text-[11px] shrink-0">
                <button
                  onClick={() => setFilterStatus("changes")}
                  className={cn(
                    "flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium cursor-pointer transition-colors",
                    filterStatus === "changes"
                      ? "bg-primary/15 text-primary font-semibold shadow-xs"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/50",
                  )}
                >
                  <span>{t("sftp.filterChanges", "Changes")}</span>
                  <span
                    className={cn(
                      "px-1 py-0 rounded-full text-[9px] font-mono tabular-nums leading-tight",
                      filterStatus === "changes"
                        ? "bg-primary/25 text-primary font-bold"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {totalChanges}
                  </span>
                </button>
                <button
                  onClick={() => setFilterStatus("modified")}
                  className={cn(
                    "flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium cursor-pointer transition-colors",
                    filterStatus === "modified"
                      ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 font-semibold shadow-xs"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/50",
                  )}
                >
                  <span>{t("sftp.statusModified", "Modified")}</span>
                  <span
                    className={cn(
                      "px-1 py-0 rounded-full text-[9px] font-mono tabular-nums leading-tight",
                      filterStatus === "modified"
                        ? "bg-amber-500/25 text-amber-600 dark:text-amber-400 font-bold"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {stats.modified}
                  </span>
                </button>
                <button
                  onClick={() => setFilterStatus("local_only")}
                  className={cn(
                    "flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium cursor-pointer transition-colors",
                    filterStatus === "local_only"
                      ? "bg-blue-500/15 text-blue-600 dark:text-blue-400 font-semibold shadow-xs"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/50",
                  )}
                >
                  <span>{t("sftp.statusLocalOnly", "Local")}</span>
                  <span
                    className={cn(
                      "px-1 py-0 rounded-full text-[9px] font-mono tabular-nums leading-tight",
                      filterStatus === "local_only"
                        ? "bg-blue-500/25 text-blue-600 dark:text-blue-400 font-bold"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {stats.localOnly}
                  </span>
                </button>
                <button
                  onClick={() => setFilterStatus("remote_only")}
                  className={cn(
                    "flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium cursor-pointer transition-colors",
                    filterStatus === "remote_only"
                      ? "bg-purple-500/15 text-purple-600 dark:text-purple-400 font-semibold shadow-xs"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/50",
                  )}
                >
                  <span>{t("sftp.statusRemoteOnly", "Remote")}</span>
                  <span
                    className={cn(
                      "px-1 py-0 rounded-full text-[9px] font-mono tabular-nums leading-tight",
                      filterStatus === "remote_only"
                        ? "bg-purple-500/25 text-purple-600 dark:text-purple-400 font-bold"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {stats.remoteOnly}
                  </span>
                </button>
                <button
                  onClick={() => setFilterStatus("all")}
                  className={cn(
                    "flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium cursor-pointer transition-colors",
                    filterStatus === "all"
                      ? "bg-muted text-foreground font-semibold shadow-xs"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/50",
                  )}
                >
                  <span>{t("sftp.all", "All")}</span>
                  <span
                    className={cn(
                      "px-1 py-0 rounded-full text-[9px] font-mono tabular-nums leading-tight",
                      filterStatus === "all"
                        ? "bg-foreground/15 text-foreground font-bold"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {totalFiles}
                  </span>
                </button>
              </div>

              {/* Search input */}
              <div className="relative min-w-[75px] max-w-[110px] shrink-0">
                <Search className="absolute left-1.5 top-1.5 size-3 text-muted-foreground pointer-events-none" />
                <input
                  type="text"
                  placeholder={t("actions.search", "Search...")}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full rounded border border-input/60 bg-background pl-5 pr-4 py-0.5 text-[11px] focus:outline-hidden focus:ring-1 focus:ring-primary font-mono shadow-2xs"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery("")}
                    className="absolute right-1 top-1 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-2.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Floating Transfer Progress Overlay */}
          <AnimatePresence>
            {isTransferring && activeTransfer && (
              <motion.div
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="px-3 py-1.5 bg-primary/10 border-b border-primary/20 text-xs shrink-0"
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-1.5 truncate font-mono text-[11px] min-w-0 flex-1">
                    <Loader2 className="size-3 animate-spin text-primary shrink-0" />
                    <span className="font-semibold text-primary capitalize shrink-0">
                      {activeTransfer.direction === "upload" ? "Uploading" : "Downloading"}
                      {activeTransfer.total > 0 ? ` (${activeTransfer.current}/${activeTransfer.total}):` : ":"}
                    </span>
                    <span className="text-foreground truncate" title={activeTransfer.file}>
                      {activeTransfer.file}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {activeTransfer.total > 1 ? (
                      <div className="flex items-center gap-1 font-mono text-[10px]">
                        <span
                          className="text-muted-foreground bg-background/80 px-1.5 py-0.5 rounded border border-border/50"
                          title="Current file progress"
                        >
                          File: <span className="font-medium text-foreground">{activeTransfer.filePercent ?? activeTransfer.percent}%</span>
                        </span>
                        <span
                          className="text-primary font-semibold bg-primary/15 px-1.5 py-0.5 rounded border border-primary/30"
                          title="Overall total progress"
                        >
                          Total: {activeTransfer.percent}%
                        </span>
                      </div>
                    ) : (
                      <span className="font-mono text-primary font-semibold text-[11px]">
                        {activeTransfer.percent}%
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void cancelTransfer()}
                      className="p-1 rounded text-destructive hover:bg-destructive/15 transition-colors cursor-pointer flex items-center justify-center"
                      title={t("sftp.cancelTransfer", "Cancel transfer")}
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                </div>
                <div className="w-full h-1 rounded-full bg-primary/20 overflow-hidden">
                  <div
                    className="h-full bg-primary transition-all duration-200 rounded-full"
                    style={{ width: `${Math.max(5, activeTransfer.percent)}%` }}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Batch Action Bar (if items selected) */}
          {subView === "compare" && validSelectedPaths.size > 0 && (
            <div className="flex items-center justify-between px-3 py-1.5 bg-muted/40 border-b border-border/60 text-xs shrink-0 animate-in slide-in-from-top-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-semibold text-foreground text-[11px]">
                  {t("sftp.selectedItems", "{{count}} items selected", {
                    count: validSelectedPaths.size,
                  })}
                </span>
                <button
                  type="button"
                  onClick={clearSelectedPaths}
                  className="p-0.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
                  title={t("actions.clearSelection", "Clear selection")}
                >
                  <X className="size-3" />
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={isTransferring}
                  onClick={() => uploadSelected(repoPath)}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-border bg-background hover:bg-accent hover:text-foreground text-foreground text-[11px] font-medium transition-all shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  <ArrowUpRight className="size-3 text-primary" />
                  <span>{t("sftp.uploadSelected", "Upload")}</span>
                </button>
                <button
                  disabled={isTransferring}
                  onClick={() => downloadSelected(repoPath)}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-border bg-background hover:bg-accent hover:text-foreground text-foreground text-[11px] font-medium transition-all shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  <ArrowDownLeft className="size-3 text-amber-500" />
                  <span>{t("sftp.downloadSelected", "Download")}</span>
                </button>
              </div>
            </div>
          )}

          {/* Main Content Pane */}
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {subView === "compare" ? (
              <SftpCompareTable
                key={`${repoId ?? "no-repo"}-${activeProfileId ?? "no-profile"}`}
                localBase={repoPath}
                onOpenDiff={(relPath) => useEditorStore.getState().openDiffTab(relPath)}
              />
            ) : (
              <SftpRemoteTree
                key={`${repoId ?? "no-repo"}-${activeProfileId ?? "no-profile"}`}
                localBase={repoPath}
              />
            )}
          </div>
        </>
      )}

      {/* Profile Edit / Create Modal */}
      <SftpProfileModal
        repoId={repoId}
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
      />

      {/* Server Manager Modal */}
      <SftpServerManagerModal
        isOpen={isServerManagerOpen}
        onClose={() => setIsServerManagerOpen(false)}
      />
    </div>
  );
}
