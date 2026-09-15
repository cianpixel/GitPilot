import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  FileText,
  Folder,
  ArrowUpRight,
  ArrowDownLeft,
  Eye,
  CheckCircle2,
  AlertTriangle,
  PlusCircle,
  DownloadCloud,
} from "lucide-react";
import type { SftpSyncStatus } from "@/lib/ipc";
import { useSftpStore } from "./store";

interface SftpCompareTableProps {
  localBase: string;
  onOpenDiff: (relativePath: string) => void;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || bytes === undefined) return "-";
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

export function SftpCompareTable({ localBase, onOpenDiff }: SftpCompareTableProps) {
  const { t } = useTranslation();
  const {
    compareResults,
    selectedPaths,
    toggleSelectPath,
    selectAllPaths,
    clearSelectedPaths,
    filterStatus,
    searchQuery,
    uploadSingle,
    downloadSingle,
    isTransferring,
  } = useSftpStore();

  const filtered = useMemo(() => {
    return compareResults.filter((item) => {
      // Filter by status
      if (filterStatus !== "all" && item.status !== filterStatus) {
        return false;
      }
      // Filter by search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return item.relative_path.toLowerCase().includes(q);
      }
      return true;
    });
  }, [compareResults, filterStatus, searchQuery]);

  const allSelected =
    filtered.length > 0 &&
    filtered.every((f) => selectedPaths.has(f.relative_path));

  const handleToggleAll = () => {
    if (allSelected) {
      clearSelectedPaths();
    } else {
      selectAllPaths(filtered.map((f) => f.relative_path));
    }
  };

  const getStatusBadge = (status: SftpSyncStatus) => {
    switch (status) {
      case "synced":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/10 text-emerald-500 border border-emerald-500/20">
            <CheckCircle2 className="size-3" />
            <span>{t("sftp.statusSynced", "Synced")}</span>
          </span>
        );
      case "modified":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/10 text-amber-500 border border-amber-500/20">
            <AlertTriangle className="size-3" />
            <span>{t("sftp.statusModified", "Modified")}</span>
          </span>
        );
      case "local_only":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-500/10 text-blue-500 border border-blue-500/20">
            <PlusCircle className="size-3" />
            <span>{t("sftp.statusLocalOnly", "Local Only")}</span>
          </span>
        );
      case "remote_only":
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-purple-500/10 text-purple-500 border border-purple-500/20">
            <DownloadCloud className="size-3" />
            <span>{t("sftp.statusRemoteOnly", "Remote Only")}</span>
          </span>
        );
    }
  };

  if (compareResults.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-muted-foreground">
        <Folder className="size-12 stroke-[1.2] mb-3 opacity-40 text-primary" />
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

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden text-xs">
      <div className="flex-1 overflow-auto">
        <table className="w-full text-left border-collapse">
          <thead className="sticky top-0 z-10 bg-card border-b border-border/80 text-[11px] font-semibold text-muted-foreground select-none">
            <tr>
              <th className="w-8 py-2 px-3">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={handleToggleAll}
                  className="rounded border-input text-primary focus:ring-primary size-3.5 cursor-pointer"
                />
              </th>
              <th className="py-2 px-2">{t("sftp.filePath", "Path")}</th>
              <th className="py-2 px-2 w-28 text-center">{t("sftp.status", "Status")}</th>
              <th className="py-2 px-2 w-28 text-right hidden sm:table-cell">
                {t("sftp.localSize", "Local Size")}
              </th>
              <th className="py-2 px-2 w-28 text-right hidden sm:table-cell">
                {t("sftp.remoteSize", "Remote Size")}
              </th>
              <th className="py-2 px-3 w-28 text-right">{t("sftp.actions", "Actions")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/40">
            {filtered.map((item) => {
              const isSelected = selectedPaths.has(item.relative_path);
              return (
                <tr
                  key={item.relative_path}
                  className={`group transition-colors hover:bg-muted/40 ${
                    isSelected ? "bg-primary/5" : ""
                  }`}
                >
                  <td className="py-1.5 px-3">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelectPath(item.relative_path)}
                      className="rounded border-input text-primary focus:ring-primary size-3.5 cursor-pointer"
                    />
                  </td>
                  <td className="py-1.5 px-2 font-mono">
                    <div className="flex items-center gap-2 truncate">
                      {item.is_dir ? (
                        <Folder className="size-3.5 text-amber-500 shrink-0" />
                      ) : (
                        <FileText className="size-3.5 text-blue-500 shrink-0" />
                      )}
                      <span className="truncate text-foreground" title={item.relative_path}>
                        {item.relative_path}
                      </span>
                    </div>
                  </td>
                  <td className="py-1.5 px-2 text-center whitespace-nowrap">
                    {getStatusBadge(item.status)}
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono text-muted-foreground hidden sm:table-cell">
                    {formatBytes(item.local_size)}
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono text-muted-foreground hidden sm:table-cell">
                    {formatBytes(item.remote_size)}
                  </td>
                  <td className="py-1.5 px-3 text-right whitespace-nowrap">
                    <div className="flex items-center justify-end gap-1">
                      {/* Diff view */}
                      {!item.is_dir && item.status === "modified" && (
                        <button
                          onClick={() => onOpenDiff(item.relative_path)}
                          title={t("sftp.viewDiff", "View Diff")}
                          className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                        >
                          <Eye className="size-3.5 text-primary" />
                        </button>
                      )}

                      {/* Upload */}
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

                      {/* Download */}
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
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
