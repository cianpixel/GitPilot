import { useState, useEffect } from "react";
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
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useRepoStore } from "@/features/repos/store";
import { useSftpStore } from "./store";
import { SftpProfileModal } from "./SftpProfileModal";
import { SftpCompareTable } from "./SftpCompareTable";
import { SftpRemoteTree } from "./SftpRemoteTree";
import { SftpDiffModal } from "./SftpDiffModal";

export function SftpPane() {
  const { t } = useTranslation();
  const { repos, activeRepoId: currentRepoId } = useRepoStore();
  const activeRepo = repos.find((r) => r.id === currentRepoId);
  const repoId = activeRepo?.id ?? null;
  const repoPath = activeRepo?.path ?? "";

  const {
    profiles,
    activeProfileId,
    loadProfiles,
    setActiveProfileId,
    setEditingProfile,
    isProfileModalOpen,
    setIsProfileModalOpen,
    isScanning,
    isTransferring,
    activeTransfer,
    cancelTransfer,
    scanCompare,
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
    uploadSelected,
    downloadSelected,
    syncUp,
    syncDown,
  } = useSftpStore();

  const [diffTargetFile, setDiffTargetFile] = useState<string | null>(null);

  useEffect(() => {
    loadProfiles(repoId);
  }, [repoId, loadProfiles]);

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

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground select-none">
      {/* SFTP Profile Header Row 1 */}
      <div className="flex items-center justify-between gap-1.5 border-b border-border/80 bg-card/60 px-2.5 py-1.5 shrink-0">
        <div className="flex items-center gap-1.5 flex-1 min-w-0">
          <Server className="size-3.5 text-emerald-500 shrink-0" />
          {profiles.length > 0 ? (
            <select
              value={activeProfileId || ""}
              onChange={(e) => setActiveProfileId(e.target.value || null)}
              className="rounded border border-input bg-background px-2 py-0.5 text-xs font-medium focus:outline-hidden focus:ring-1 focus:ring-primary truncate flex-1 min-w-0"
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.host})
                </option>
              ))}
            </select>
          ) : (
            <span className="text-xs text-muted-foreground italic truncate">
              {t("sftp.noProfiles", "No SFTP profiles")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {activeProfile && (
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
          )}

          <button
            onClick={() => {
              setEditingProfile(null);
              setIsProfileModalOpen(true);
            }}
            title={t("sftp.newProfile", "Add SFTP Profile")}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
          >
            <Plus className="size-3.5" />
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
                className={`size-3.5 ${isScanning ? "animate-spin text-primary" : ""}`}
              />
            </button>
          )}
        </div>
      </div>

      {/* Header Row 2: Subview & ViewMode Switcher & Quick Sync */}
      <div className="flex items-center justify-between gap-1.5 border-b border-border/60 bg-muted/20 px-2.5 py-1 shrink-0">
        <div className="flex items-center gap-1.5">
          {/* Subviews: Compare / Remote */}
          <div className="flex items-center bg-muted/50 p-0.5 rounded border border-border/40 text-[11px]">
            <button
              onClick={() => setSubView("compare")}
              className={`px-2 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                subView === "compare"
                  ? "bg-background text-foreground shadow-xs font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("sftp.compareView", "Compare")}
            </button>
            <button
              onClick={() => {
                setSubView("remote_tree");
              }}
              className={`px-2 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                subView === "remote_tree"
                  ? "bg-background text-foreground shadow-xs font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("sftp.remoteTree", "Remote")}
            </button>
          </div>

          {/* Tree / List view toggle */}
          {subView === "compare" && (
            <div className="flex items-center bg-muted/50 p-0.5 rounded border border-border/40">
              <button
                onClick={() => setTreeViewMode("tree")}
                title="Tree View"
                className={`p-1 rounded cursor-pointer transition-colors ${
                  treeViewMode === "tree"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <FolderTree className="size-3 text-amber-500" />
              </button>
              <button
                onClick={() => setTreeViewMode("list")}
                title="List View"
                className={`p-1 rounded cursor-pointer transition-colors ${
                  treeViewMode === "list"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <List className="size-3 text-blue-500" />
              </button>
            </div>
          )}
        </div>

        {/* Quick Sync 1-Click Buttons */}
        {activeProfile && subView === "compare" && (
          <div className="flex items-center gap-1">
            {hasUpChanges && (
              <button
                disabled={isScanning || isTransferring || !repoPath}
                onClick={() => syncUp(repoPath)}
                title={t("sftp.syncUpHint", "Upload all modified and local-only files")}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-primary text-primary-foreground hover:bg-primary/90 text-[11px] font-medium cursor-pointer transition-colors shadow-xs"
              >
                <UploadCloud className="size-3" />
                <span>Sync Up</span>
                <span className="px-1 py-0.1 rounded bg-black/20 text-[10px]">
                  {stats.modified + stats.localOnly}
                </span>
              </button>
            )}
            {hasDownChanges && (
              <button
                disabled={isScanning || isTransferring || !repoPath}
                onClick={() => syncDown(repoPath)}
                title={t("sftp.syncDownHint", "Download all modified and remote-only files")}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500 text-white hover:bg-amber-600 text-[11px] font-medium cursor-pointer transition-colors shadow-xs"
              >
                <DownloadCloud className="size-3" />
                <span>Sync Down</span>
                <span className="px-1 py-0.1 rounded bg-black/20 text-[10px]">
                  {stats.modified + stats.remoteOnly}
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Header Row 3: Filter Tabs & Search */}
      {subView === "compare" && (
        <div className="flex items-center justify-between gap-1.5 border-b border-border/40 bg-muted/10 px-2.5 py-1 shrink-0 overflow-x-auto">
          <div className="flex items-center gap-1 text-[11px] shrink-0">
            <button
              onClick={() => setFilterStatus("changes")}
              className={`px-1.5 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                filterStatus === "changes"
                  ? "bg-primary/10 text-primary font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("sftp.filterChanges", "Changes")} ({totalChanges})
            </button>
            <button
              onClick={() => setFilterStatus("modified")}
              className={`px-1.5 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                filterStatus === "modified"
                  ? "bg-amber-500/15 text-amber-500 font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("sftp.statusModified", "Modified")} ({stats.modified})
            </button>
            <button
              onClick={() => setFilterStatus("local_only")}
              className={`px-1.5 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                filterStatus === "local_only"
                  ? "bg-blue-500/15 text-blue-500 font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("sftp.statusLocalOnly", "Local")} ({stats.localOnly})
            </button>
            <button
              onClick={() => setFilterStatus("remote_only")}
              className={`px-1.5 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                filterStatus === "remote_only"
                  ? "bg-purple-500/15 text-purple-500 font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("sftp.statusRemoteOnly", "Remote")} ({stats.remoteOnly})
            </button>
            <button
              onClick={() => setFilterStatus("all")}
              className={`px-1.5 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                filterStatus === "all"
                  ? "bg-muted text-foreground font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("sftp.all", "All")} ({totalFiles})
            </button>
          </div>

          {/* Search input */}
          <div className="relative min-w-[100px] max-w-[140px]">
            <Search className="absolute left-1.5 top-1.5 size-2.5 text-muted-foreground" />
            <input
              type="text"
              placeholder={t("actions.search", "Search...")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded border border-input/60 bg-background pl-5 pr-4 py-0.5 text-[11px] focus:outline-hidden focus:ring-1 focus:ring-primary"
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
      {subView === "compare" && selectedPaths.size > 0 && (
        <div className="flex items-center justify-between px-3 py-1 bg-primary/10 border-b border-primary/20 text-xs shrink-0 animate-in slide-in-from-top-1">
          <span className="font-medium text-primary text-[11px]">
            {t("sftp.selectedItems", "{{count}} items selected", {
              count: selectedPaths.size,
            })}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              disabled={isTransferring}
              onClick={() => uploadSelected(repoPath)}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-primary text-primary-foreground hover:bg-primary/90 text-[11px] font-medium cursor-pointer"
            >
              <ArrowUpRight className="size-3" />
              <span>{t("sftp.uploadSelected", "Upload")}</span>
            </button>
            <button
              disabled={isTransferring}
              onClick={() => downloadSelected(repoPath)}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500 text-white hover:bg-amber-600 text-[11px] font-medium cursor-pointer"
            >
              <ArrowDownLeft className="size-3" />
              <span>{t("sftp.downloadSelected", "Download")}</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Content Pane */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {subView === "compare" ? (
          <SftpCompareTable
            localBase={repoPath}
            onOpenDiff={(relPath) => setDiffTargetFile(relPath)}
          />
        ) : (
          <SftpRemoteTree localBase={repoPath} />
        )}
      </div>

      {/* Profile Edit / Create Modal */}
      <SftpProfileModal
        repoId={repoId}
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
      />

      {/* Diff Modal */}
      <SftpDiffModal
        localBase={repoPath}
        relativePath={diffTargetFile}
        isOpen={Boolean(diffTargetFile)}
        onClose={() => setDiffTargetFile(null)}
      />
    </div>
  );
}
