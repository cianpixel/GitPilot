import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Folder,
  FileText,
  ArrowUp,
  FolderPlus,
  Trash2,
  Download,
  RefreshCw,
} from "lucide-react";
import { useSftpStore } from "./store";

interface SftpRemoteTreeProps {
  localBase: string;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

export function SftpRemoteTree({ localBase }: SftpRemoteTreeProps) {
  const { t } = useTranslation();
  const {
    remoteFiles,
    currentRemoteDir,
    fetchRemoteDir,
    navigateToRemoteDir,
    navigateUpRemoteDir,
    downloadSingle,
    deleteRemoteItem,
    createRemoteFolder,
    isScanning,
  } = useSftpStore();

  const [newFolderName, setNewFolderName] = useState("");
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    await createRemoteFolder(newFolderName.trim());
    setNewFolderName("");
    setIsCreatingFolder(false);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden text-xs">
      {/* Remote Path Navigation Bar */}
      <div className="flex items-center justify-between gap-2 p-2 border-b border-border/80 bg-muted/20">
        <div className="flex items-center gap-1.5 flex-1 min-w-0 font-mono text-xs">
          <button
            onClick={navigateUpRemoteDir}
            disabled={!currentRemoteDir || currentRemoteDir === "/" || currentRemoteDir === "."}
            title={t("sftp.upDirectory", "Up one level")}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
          >
            <ArrowUp className="size-3.5" />
          </button>
          <div className="truncate px-2 py-0.5 rounded bg-background border border-border/60 text-foreground flex-1">
            {currentRemoteDir || "/"}
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            onClick={() => setIsCreatingFolder((v) => !v)}
            title={t("sftp.newFolder", "New Remote Folder")}
            className="p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <FolderPlus className="size-3.5" />
          </button>
          <button
            onClick={() => fetchRemoteDir()}
            title={t("actions.refresh", "Refresh")}
            className="p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <RefreshCw className={`size-3.5 ${isScanning ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* New Folder Inline Form */}
      {isCreatingFolder && (
        <form onSubmit={handleCreateFolder} className="flex items-center gap-2 p-2 border-b bg-muted/30">
          <input
            type="text"
            autoFocus
            placeholder="Folder name"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            className="flex-1 rounded border border-input bg-background px-2.5 py-1 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
          />
          <button
            type="submit"
            className="px-2.5 py-1 rounded bg-primary text-primary-foreground text-xs font-medium cursor-pointer"
          >
            {t("actions.add", "Create")}
          </button>
          <button
            type="button"
            onClick={() => setIsCreatingFolder(false)}
            className="px-2 py-1 rounded border hover:bg-muted text-xs cursor-pointer"
          >
            {t("actions.cancel", "Cancel")}
          </button>
        </form>
      )}

      {/* Remote File List */}
      <div className="flex-1 overflow-auto">
        {remoteFiles.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-8 text-center text-muted-foreground">
            <Folder className="size-10 stroke-[1.2] opacity-30 mb-2" />
            <p className="text-xs">{t("sftp.emptyFolder", "Remote folder is empty")}</p>
          </div>
        ) : (
          <div className="divide-y divide-border/40">
            {remoteFiles.map((file) => (
              <div
                key={file.path}
                className="group flex items-center justify-between px-3 py-1.5 hover:bg-muted/40 transition-colors font-mono"
              >
                <div
                  onClick={() => {
                    if (file.is_dir) {
                      navigateToRemoteDir(file.path);
                    }
                  }}
                  className={`flex items-center gap-2 flex-1 min-w-0 ${
                    file.is_dir ? "cursor-pointer font-semibold text-foreground hover:text-primary" : "text-muted-foreground"
                  }`}
                >
                  {file.is_dir ? (
                    <Folder className="size-3.5 text-amber-500 shrink-0" />
                  ) : (
                    <FileText className="size-3.5 text-blue-500 shrink-0" />
                  )}
                  <span className="truncate">{file.name}</span>
                </div>

                <div className="flex items-center gap-3 text-muted-foreground text-[11px] shrink-0">
                  <span>{!file.is_dir ? formatBytes(file.size) : ""}</span>
                  <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    {!file.is_dir && (
                      <button
                        onClick={() => downloadSingle(localBase, file.name)}
                        title={t("sftp.download", "Download to Local")}
                        className="p-1 rounded hover:bg-muted hover:text-amber-500 cursor-pointer"
                      >
                        <Download className="size-3.5" />
                      </button>
                    )}
                    <button
                      onClick={() => {
                        if (confirm(t("sftp.confirmDeleteRemote", 'Delete "{{name}}" on server?', { name: file.name }))) {
                          deleteRemoteItem(file.path, file.is_dir);
                        }
                      }}
                      title={t("actions.remove", "Delete")}
                      className="p-1 rounded hover:bg-muted hover:text-destructive cursor-pointer"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
