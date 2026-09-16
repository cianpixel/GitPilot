import { useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  X,
  Server,
  Plus,
  Settings,
  Trash2,
  Key,
  Lock,
  Loader2,
  CheckCircle,
  AlertCircle,
  FolderTree,
  Search,
} from "lucide-react";
import type { SftpServer } from "@/lib/ipc";
import { confirmAction } from "@/lib/confirm";
import { useSftpStore } from "./store";
import { SftpServerModal } from "./SftpServerModal";

interface SftpServerManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function SftpServerManagerModal({ isOpen, onClose }: SftpServerManagerModalProps) {
  const { t } = useTranslation();
  const {
    servers,
    profiles,
    deleteServer,
    testServerConnection,
    isConnecting,
    setEditingServer,
    isServerModalOpen,
    setIsServerModalOpen,
  } = useSftpStore();

  const [testingServerId, setTestingServerId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { success: boolean; message: string }>>({});
  const [searchQuery, setSearchQuery] = useState<string>("");

  const filteredServers = useMemo(() => {
    if (!searchQuery.trim()) return servers;
    const q = searchQuery.toLowerCase().trim();
    return servers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.host.toLowerCase().includes(q) ||
        s.username.toLowerCase().includes(q)
    );
  }, [servers, searchQuery]);

  if (!isOpen) return null;

  const handleTestServer = async (server: SftpServer) => {
    setTestingServerId(server.id);
    const ok = await testServerConnection(server);
    setTestResults((prev) => ({
      ...prev,
      [server.id]: {
        success: ok,
        message: ok
          ? t("sftp.connectedSuccess", "Connected successfully!")
          : t("sftp.connectedFailed", "Connection failed"),
      },
    }));
    setTestingServerId(null);
  };

  const handleDelete = async (server: SftpServer) => {
    const linkedProfiles = profiles.filter((p) => p.server_id === server.id);
    const ok = await confirmAction({
      title: t("sftp.deleteServerTitle", "Delete SFTP Server"),
      description:
        linkedProfiles.length > 0
          ? t(
              "sftp.confirmDeleteServerWithProfiles",
              'Delete server "{{name}}"? {{count}} folder profile(s) linked to this server will also be deleted.',
              { name: server.name, count: linkedProfiles.length }
            )
          : t("sftp.confirmDeleteServer", 'Delete server "{{name}}"?', { name: server.name }),
      confirmText: t("actions.delete", "Delete"),
      variant: "danger",
    });
    if (!ok) return;
    await deleteServer(server.id);
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-200 select-none">
        <div className="relative w-full max-w-2xl rounded-xl border border-border bg-card shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-border/60 px-5 py-4 bg-muted/20">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-lg bg-primary/10 text-primary">
                <Server className="size-5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-foreground">
                  {t("sftp.serverManager", "SFTP Server Manager")}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {t("sftp.serverManagerDesc", "Manage server connections (Host, Port, Credentials) used by folder profiles")}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  setEditingServer(null);
                  setIsServerModalOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-semibold shadow-xs transition-colors cursor-pointer"
              >
                <Plus className="size-3.5" />
                <span>{t("sftp.addServer", "Add Server")}</span>
              </button>
              <button
                onClick={onClose}
                className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>
          </div>

          {/* Search bar when servers exist */}
          {servers.length > 0 && (
            <div className="px-4 py-2 border-b border-border/60 bg-muted/10">
              <div className="relative flex items-center">
                <Search className="absolute left-2.5 size-3.5 text-muted-foreground pointer-events-none" />
                <input
                  type="text"
                  placeholder={t("sftp.searchServers", "Filter servers by name, host, or username...")}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full rounded-md border border-input/60 bg-background pl-8 pr-7 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-primary transition-all"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2 p-0.5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                    title="Clear search"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Server List */}
          <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
            {servers.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground gap-2">
                <Server className="size-10 stroke-1 opacity-40 mb-1" />
                <p className="text-sm font-medium text-foreground">
                  {t("sftp.noServersTitle", "No SFTP servers configured")}
                </p>
                <p className="text-xs text-muted-foreground max-w-sm">
                  {t("sftp.noServersDesc", "Add an SFTP server once, then create multiple folder profiles that connect to different directories.")}
                </p>
                <button
                  onClick={() => {
                    setEditingServer(null);
                    setIsServerModalOpen(true);
                  }}
                  className="mt-3 flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-semibold transition-colors"
                >
                  <Plus className="size-3.5" />
                  <span>{t("sftp.addFirstServer", "Add Server Connection")}</span>
                </button>
              </div>
            ) : filteredServers.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-muted-foreground gap-2">
                <Search className="size-8 stroke-1 opacity-40 mb-1" />
                <p className="text-xs font-medium text-foreground">
                  {t("sftp.noMatchingServers", 'No servers match "{{query}}"', { query: searchQuery })}
                </p>
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="text-xs text-primary hover:underline cursor-pointer"
                >
                  {t("sftp.clearFilter", "Clear search filter")}
                </button>
              </div>
            ) : (
              filteredServers.map((server) => {
                const linkedCount = profiles.filter((p) => p.server_id === server.id).length;
                const testState = testResults[server.id];
                const isTestingThis = testingServerId === server.id;

                return (
                  <div
                    key={server.id}
                    className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3 hover:border-primary/40 transition-colors shadow-2xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="p-2 rounded-md bg-muted text-foreground shrink-0">
                          <Server className="size-4 text-primary" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-foreground truncate">
                              {server.name}
                            </span>
                            <span className="flex items-center gap-1 text-[11px] font-mono text-muted-foreground px-1.5 py-0.2 rounded bg-muted/60">
                              {server.username}@{server.host}:{server.port}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 text-[11px] text-muted-foreground mt-0.5">
                            <span className="flex items-center gap-1">
                              {server.auth_type === "password" ? (
                                <>
                                  <Lock className="size-3 text-muted-foreground" />
                                  <span>Password</span>
                                </>
                              ) : (
                                <>
                                  <Key className="size-3 text-primary" />
                                  <span className="truncate max-w-[140px]" title={server.key_path || ""}>
                                    SSH Key
                                  </span>
                                </>
                              )}
                            </span>
                            <span className="flex items-center gap-1 text-primary">
                              <FolderTree className="size-3" />
                              <span>{linkedCount} folder profile(s)</span>
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Action buttons */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          disabled={isConnecting}
                          onClick={() => handleTestServer(server)}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-border hover:bg-muted text-xs font-medium text-foreground transition-colors cursor-pointer disabled:opacity-50"
                          title="Test Connection"
                        >
                          {isTestingThis ? (
                            <Loader2 className="size-3 animate-spin text-primary" />
                          ) : (
                            <Server className="size-3 text-muted-foreground" />
                          )}
                          <span>Test</span>
                        </button>
                        <button
                          onClick={() => {
                            setEditingServer(server);
                            setIsServerModalOpen(true);
                          }}
                          className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                          title="Edit Server"
                        >
                          <Settings className="size-3.5" />
                        </button>
                        <button
                          onClick={() => handleDelete(server)}
                          className="p-1.5 rounded-md hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors cursor-pointer"
                          title="Delete Server"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Test result banner if available */}
                    {testState && (
                      <div
                        className={`px-2.5 py-1 rounded text-[11px] font-medium flex items-center gap-1.5 ${
                          testState.success
                            ? "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20"
                            : "bg-destructive/10 text-destructive border border-destructive/20"
                        }`}
                      >
                        {testState.success ? (
                          <CheckCircle className="size-3 shrink-0" />
                        ) : (
                          <AlertCircle className="size-3 shrink-0" />
                        )}
                        <span>{testState.message}</span>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-border/60 px-5 py-3 bg-muted/20">
            <span className="text-xs text-muted-foreground">
              Total {servers.length} server(s) configured
            </span>
            <button
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-md border border-border bg-background hover:bg-muted text-foreground text-xs font-medium transition-colors cursor-pointer"
            >
              {t("common.close", "Close")}
            </button>
          </div>
        </div>
      </div>

      {/* Add / Edit Server Modal */}
      {isServerModalOpen && (
        <SftpServerModal
          isOpen={isServerModalOpen}
          onClose={() => setIsServerModalOpen(false)}
        />
      )}
    </>
  );
}
