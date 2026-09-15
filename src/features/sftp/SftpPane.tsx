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
  Layers,
  HardDrive,
  Loader2,
} from "lucide-react";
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
    scanCompare,
    fetchRemoteDir,
    subView,
    setSubView,
    filterStatus,
    setFilterStatus,
    searchQuery,
    setSearchQuery,
    compareResults,
    selectedPaths,
    uploadSelected,
    downloadSelected,
  } = useSftpStore();

  const [diffTargetFile, setDiffTargetFile] = useState<string | null>(null);

  useEffect(() => {
    loadProfiles(repoId);
  }, [repoId, loadProfiles]);

  const activeProfile = profiles.find((p) => p.id === activeProfileId);

  const stats = {
    modified: compareResults.filter((r) => r.status === "modified").length,
    localOnly: compareResults.filter((r) => r.status === "local_only").length,
    remoteOnly: compareResults.filter((r) => r.status === "remote_only").length,
    synced: compareResults.filter((r) => r.status === "synced").length,
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground">
      {/* SFTP Profile Header Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-card/60 px-3 py-2 shrink-0">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <Server className="size-4 text-primary shrink-0" />
          {profiles.length > 0 ? (
            <select
              value={activeProfileId || ""}
              onChange={(e) => setActiveProfileId(e.target.value || null)}
              className="rounded-md border border-input bg-background px-2.5 py-1 text-xs font-medium focus:outline-hidden focus:ring-1 focus:ring-primary truncate max-w-[200px]"
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.host})
                </option>
              ))}
            </select>
          ) : (
            <span className="text-xs text-muted-foreground italic">
              {t("sftp.noProfiles", "No SFTP profiles")}
            </span>
          )}

          {activeProfile && (
            <button
              onClick={() => {
                setEditingProfile(activeProfile);
                setIsProfileModalOpen(true);
              }}
              title={t("sftp.editProfile", "Edit Profile")}
              className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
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
            className="flex items-center gap-1 px-2 py-1 rounded-md border border-border bg-background hover:bg-muted text-xs font-medium transition-colors cursor-pointer"
          >
            <Plus className="size-3.5" />
            <span className="hidden sm:inline">{t("actions.add", "New")}</span>
          </button>
        </div>

        {/* Scan & Compare Button */}
        {activeProfile && (
          <button
            disabled={isScanning || isTransferring || !repoPath}
            onClick={() => {
              if (subView === "compare") {
                scanCompare(repoPath);
              } else {
                fetchRemoteDir();
              }
            }}
            className="flex items-center gap-1.5 px-3 py-1 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium transition-colors shadow-xs cursor-pointer disabled:opacity-50"
          >
            {isScanning ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            <span>{t("sftp.scanCompare", "Scan & Compare")}</span>
          </button>
        )}
      </div>

      {/* Subview switcher & Filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-3 py-1.5 shrink-0">
        <div className="flex items-center gap-1 bg-muted/40 p-0.5 rounded-md border border-border/40">
          <button
            onClick={() => setSubView("compare")}
            className={`flex items-center gap-1 px-2.5 py-0.5 rounded text-xs font-medium transition-colors cursor-pointer ${
              subView === "compare"
                ? "bg-background text-foreground shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Layers className="size-3 text-primary" />
            <span>{t("sftp.compareView", "Compare")}</span>
          </button>
          <button
            onClick={() => {
              setSubView("remote_tree");
              if (activeProfile) fetchRemoteDir();
            }}
            className={`flex items-center gap-1 px-2.5 py-0.5 rounded text-xs font-medium transition-colors cursor-pointer ${
              subView === "remote_tree"
                ? "bg-background text-foreground shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <HardDrive className="size-3 text-amber-500" />
            <span>{t("sftp.remoteTree", "Remote Explorer")}</span>
          </button>
        </div>

        {subView === "compare" && (
          <div className="flex items-center gap-1 overflow-x-auto text-[11px]">
            <button
              onClick={() => setFilterStatus("all")}
              className={`px-2 py-0.5 rounded-md font-medium cursor-pointer transition-colors ${
                filterStatus === "all"
                  ? "bg-primary/10 text-primary font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("sftp.all", "All")} ({compareResults.length})
            </button>
            <button
              onClick={() => setFilterStatus("modified")}
              className={`px-2 py-0.5 rounded-md font-medium cursor-pointer transition-colors ${
                filterStatus === "modified"
                  ? "bg-amber-500/15 text-amber-500 font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("sftp.statusModified", "Modified")} ({stats.modified})
            </button>
            <button
              onClick={() => setFilterStatus("local_only")}
              className={`px-2 py-0.5 rounded-md font-medium cursor-pointer transition-colors ${
                filterStatus === "local_only"
                  ? "bg-blue-500/15 text-blue-500 font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("sftp.statusLocalOnly", "Local")} ({stats.localOnly})
            </button>
            <button
              onClick={() => setFilterStatus("remote_only")}
              className={`px-2 py-0.5 rounded-md font-medium cursor-pointer transition-colors ${
                filterStatus === "remote_only"
                  ? "bg-purple-500/15 text-purple-500 font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("sftp.statusRemoteOnly", "Remote")} ({stats.remoteOnly})
            </button>
          </div>
        )}

        {/* Search input */}
        <div className="relative flex-1 min-w-[140px] max-w-[200px]">
          <Search className="absolute left-2 top-2 size-3 text-muted-foreground" />
          <input
            type="text"
            placeholder={t("actions.search", "Search...")}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full rounded border border-input bg-background pl-6 pr-2 py-0.5 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
          />
        </div>
      </div>

      {/* Batch Action Bar (if items selected) */}
      {subView === "compare" && selectedPaths.size > 0 && (
        <div className="flex items-center justify-between px-3 py-1.5 bg-primary/10 border-b border-primary/20 text-xs shrink-0 animate-in slide-in-from-top-1">
          <span className="font-medium text-primary">
            {t("sftp.selectedItems", "{{count}} items selected", {
              count: selectedPaths.size,
            })}
          </span>
          <div className="flex items-center gap-2">
            <button
              disabled={isTransferring}
              onClick={() => uploadSelected(repoPath)}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium cursor-pointer"
            >
              <ArrowUpRight className="size-3.5" />
              <span>{t("sftp.uploadSelected", "Upload to Server")}</span>
            </button>
            <button
              disabled={isTransferring}
              onClick={() => downloadSelected(repoPath)}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500 text-white hover:bg-amber-600 text-xs font-medium cursor-pointer"
            >
              <ArrowDownLeft className="size-3.5" />
              <span>{t("sftp.downloadSelected", "Download to Local")}</span>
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
