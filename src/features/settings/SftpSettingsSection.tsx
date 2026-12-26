import { useState, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  Server,
  Plus,
  Pencil,
  Trash2,
  Lock,
  Key,
  FolderTree,
  Loader2,
  CheckCircle,
  AlertCircle,
  Search,
  X,
  AlertTriangle,
  PlusCircle,
  DownloadCloud,
  CheckCircle2,
  Check,
  Clock,
  SlidersHorizontal,
  Info,
  CheckSquare,
} from "lucide-react";
import type { SftpServer } from "@/lib/ipc";
import { confirmAction } from "@/lib/confirm";
import { useSftpStore } from "@/features/sftp/store";
import { SftpServerModal } from "@/features/sftp/SftpServerModal";
import {
  useSettingsStore,
  SftpBadgeStyle,
  SftpCompareMode,
  SftpHashFallbackMode,
  SftpHashStreamFallback,
  DEFAULT_SFTP_HASH_IGNORE_EXTENSIONS,
} from "@/app/settings";
import { cn } from "@/lib/utils";

export function SftpSettingsSection() {
  const { t } = useTranslation();

  // SFTP Store: Servers & Connections
  const {
    servers,
    profiles,
    loadServers,
    deleteServer,
    testServerConnection,
    isConnecting,
    setEditingServer,
    isServerModalOpen,
    setIsServerModalOpen,
  } = useSftpStore();

  // Settings Store: Compare & Transfer Options
  const sftpBadgeStyle = useSettingsStore((s) => s.sftpBadgeStyle);
  const setSftpBadgeStyle = useSettingsStore((s) => s.setSftpBadgeStyle);
  const sftpCompareMode = useSettingsStore((s) => s.sftpCompareMode);
  const setSftpCompareMode = useSettingsStore((s) => s.setSftpCompareMode);
  const sftpRespectGitignore = useSettingsStore((s) => s.sftpRespectGitignore);
  const setSftpRespectGitignore = useSettingsStore((s) => s.setSftpRespectGitignore);
  const sftpHashIgnoreExtensions = useSettingsStore((s) => s.sftpHashIgnoreExtensions);
  const setSftpHashIgnoreExtensions = useSettingsStore((s) => s.setSftpHashIgnoreExtensions);
  const sftpHashIgnoreExtsEnabled = useSettingsStore((s) => s.sftpHashIgnoreExtsEnabled);
  const setSftpHashIgnoreExtsEnabled = useSettingsStore((s) => s.setSftpHashIgnoreExtsEnabled);
  const sftpHashMaxFileSizeMb = useSettingsStore((s) => s.sftpHashMaxFileSizeMb);
  const setSftpHashMaxFileSizeMb = useSettingsStore((s) => s.setSftpHashMaxFileSizeMb);
  const sftpHashMaxSizeEnabled = useSettingsStore((s) => s.sftpHashMaxSizeEnabled);
  const setSftpHashMaxSizeEnabled = useSettingsStore((s) => s.setSftpHashMaxSizeEnabled);
  const sftpHashMaxSizeFallback = useSettingsStore((s) => s.sftpHashMaxSizeFallback);
  const setSftpHashMaxSizeFallback = useSettingsStore((s) => s.setSftpHashMaxSizeFallback);
  const sftpHashIgnoreExtsFallback = useSettingsStore((s) => s.sftpHashIgnoreExtsFallback);
  const setSftpHashIgnoreExtsFallback = useSettingsStore((s) => s.setSftpHashIgnoreExtsFallback);
  const sftpHashStreamFallback = useSettingsStore((s) => s.sftpHashStreamFallback);
  const setSftpHashStreamFallback = useSettingsStore((s) => s.setSftpHashStreamFallback);
  const sftpPreserveMtime = useSettingsStore((s) => s.sftpPreserveMtime);
  const setSftpPreserveMtime = useSettingsStore((s) => s.setSftpPreserveMtime);
  const sftpRemoteTreeShowCheckboxes = useSettingsStore((s) => s.sftpRemoteTreeShowCheckboxes);
  const setSftpRemoteTreeShowCheckboxes = useSettingsStore((s) => s.setSftpRemoteTreeShowCheckboxes);

  // Local component state
  const [testingServerId, setTestingServerId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, { success: boolean; message: string }>
  >({});
  const [searchQuery, setSearchQuery] = useState<string>("");

  useEffect(() => {
    loadServers();
  }, [loadServers]);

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
    <div className="space-y-6">
      {/* SECTION 1: SFTP SERVERS MANAGEMENT */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
              <Server className="size-3.5 text-primary" />
              <span>{t("sftp.serversTitle", "SFTP Servers")}</span>
            </h4>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t(
                "sftp.serversSubtitle",
                "Manage remote host connections, SSH credentials and authentication"
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setEditingServer(null);
              setIsServerModalOpen(true);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium shadow-xs transition-colors cursor-pointer"
          >
            <Plus className="size-3.5" />
            <span>{t("sftp.addServer", "Add Server")}</span>
          </button>
        </div>

        {/* Search bar when servers exist */}
        {servers.length > 0 && (
          <div className="relative flex items-center">
            <Search className="absolute left-2.5 size-3.5 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              placeholder={t(
                "sftp.searchServers",
                "Filter servers by name, host, or username…"
              )}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-lg border border-input bg-background pl-8 pr-7 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-primary transition-all"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2 p-0.5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                title={t("sftp.clearFilter", "Clear search filter")}
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        )}

        {/* Server Cards List */}
        {servers.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center rounded-xl border border-dashed border-border/80 bg-muted/10 gap-2">
            <Server className="size-8 stroke-1 text-muted-foreground/60 mb-0.5" />
            <p className="text-xs font-semibold text-foreground">
              {t("sftp.noServersTitle", "No SFTP servers configured")}
            </p>
            <p className="text-[11px] text-muted-foreground max-w-sm">
              {t(
                "sftp.noServersDesc",
                "Add an SFTP server connection to synchronize and compare workspace files."
              )}
            </p>
            <button
              type="button"
              onClick={() => {
                setEditingServer(null);
                setIsServerModalOpen(true);
              }}
              className="mt-2 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium shadow-xs transition-colors cursor-pointer"
            >
              <Plus className="size-3.5" />
              <span>{t("sftp.addFirstServer", "Add Server Connection")}</span>
            </button>
          </div>
        ) : filteredServers.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-center rounded-xl border border-dashed border-border/80 bg-muted/10 gap-1.5">
            <Search className="size-6 stroke-1 text-muted-foreground/60" />
            <p className="text-xs font-medium text-foreground">
              {t("sftp.noMatchingServers", 'No servers match "{{query}}"', {
                query: searchQuery,
              })}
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
          <div className="grid grid-cols-1 gap-2.5 max-h-[220px] overflow-y-auto pr-1 scrollbar-thin">
            {filteredServers.map((server) => {
              const linkedCount = profiles.filter((p) => p.server_id === server.id).length;
              const testState = testResults[server.id];
              const isTestingThis = testingServerId === server.id;

              return (
                <div
                  key={server.id}
                  className="flex flex-col gap-2 rounded-xl border border-border bg-card/60 p-3 hover:border-border/80 transition-colors shadow-2xs"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="p-2 rounded-lg bg-primary/10 text-primary shrink-0">
                        <Server className="size-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-foreground truncate">
                            {server.name}
                          </span>
                          <span className="text-[10px] font-mono text-muted-foreground px-1.5 py-0.2 rounded bg-muted/70">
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
                                <span
                                  className="truncate max-w-[140px]"
                                  title={server.key_path || ""}
                                >
                                  SSH Key
                                </span>
                              </>
                            )}
                          </span>
                          <span className="flex items-center gap-1 text-primary/90 font-medium">
                            <FolderTree className="size-3" />
                            <span>
                              {t("sftp.folderProfilesCount", "{{count}} folder profile(s)", {
                                count: linkedCount,
                              })}
                            </span>
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Action buttons */}
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isConnecting}
                        onClick={() => handleTestServer(server)}
                        className="flex items-center gap-1 px-2 py-1 rounded-md border border-border bg-background hover:bg-muted text-[11px] font-medium text-foreground transition-colors cursor-pointer disabled:opacity-50"
                        title={t("sftp.testConnection", "Test Connection")}
                      >
                        {isTestingThis ? (
                          <Loader2 className="size-3 animate-spin text-primary" />
                        ) : (
                          <Server className="size-3 text-muted-foreground" />
                        )}
                        <span>{t("sftp.testBtn", "Test")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingServer(server);
                          setIsServerModalOpen(true);
                        }}
                        className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                        title={t("sftp.editServer", "Edit Server")}
                      >
                        <Pencil className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(server)}
                        className="p-1.5 rounded-md hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors cursor-pointer"
                        title={t("sftp.deleteServer", "Delete Server")}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Test result message */}
                  {testState && (
                    <div
                      className={cn(
                        "px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1.5",
                        testState.success
                          ? "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20"
                          : "bg-destructive/10 text-destructive border border-destructive/20"
                      )}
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
            })}
          </div>
        )}
      </div>

      {/* SECTION 2: COMPARISON & TRANSFER PREFERENCES */}
      <div className="space-y-4 pt-4 border-t border-border/70">
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
            <SlidersHorizontal className="size-3.5 text-primary" />
            <span>
              {t("sftp.transferSectionTitle", "Comparison & Transfer Preferences")}
            </span>
          </h4>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t(
              "sftp.transferSectionSubtitle",
              "Configure criteria for detecting changes and timestamp preservation"
            )}
          </p>
        </div>

        <div className="flex items-center justify-between gap-4 p-3 rounded-xl border border-border/60 bg-muted/10">
          <div>
            <div id="sftp-gitignore-label" className="text-xs font-medium text-foreground">
              {t("sftp.respectGitignoreTitle", "Exclude files matched by .gitignore")}
            </div>
            <p id="sftp-gitignore-hint" className="text-[11px] text-muted-foreground mt-0.5 max-w-md">
              {t("sftp.respectGitignoreHint", "Default for new profiles. You can override this setting in Edit SFTP Profile. Matching files are excluded from both sides of Compare Files.")}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-labelledby="sftp-gitignore-label"
            aria-describedby="sftp-gitignore-hint"
            aria-checked={sftpRespectGitignore}
            onClick={() => setSftpRespectGitignore(!sftpRespectGitignore)}
            className={cn(
              "relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-2 focus-visible:outline-primary",
              sftpRespectGitignore ? "bg-primary" : "bg-muted-foreground/30"
            )}
          >
            <span className={cn(
              "pointer-events-none inline-block size-5 rounded-full bg-background shadow-lg transition-transform",
              sftpRespectGitignore ? "translate-x-5" : "translate-x-0"
            )} />
          </button>
        </div>

        {/* SFTP Compare Mode */}
        <div className="space-y-2.5">
          <label className="text-xs font-medium text-foreground block">
            {t("sftp.compareModeTitle", "SFTP Compare Mode")}
          </label>
          <div className="grid grid-cols-3 gap-3">
            {[
              {
                id: "size_mtime" as SftpCompareMode,
                label: t("sftp.modeSizeMtime", "Size & Modified Time"),
                badge: t("common.recommended", "Recommended"),
                desc: t(
                  "sftp.modeSizeMtimeDesc",
                  "Flag as modified if size differs OR modified time differs by > 2s. Fast and highly accurate."
                ),
              },
              {
                id: "size_only" as SftpCompareMode,
                label: t("sftp.modeSizeOnly", "Size Only"),
                badge: null,
                desc: t(
                  "sftp.modeSizeOnlyDesc",
                  "Only compare file byte length. Best for very slow networks or servers with incorrect system clocks."
                ),
              },
              {
                id: "checksum" as SftpCompareMode,
                label: t("sftp.modeChecksum", "SHA256 Checksum"),
                badge: t("common.deep", "Deep"),
                desc: t(
                  "sftp.modeChecksumDesc",
                  "Hash file contents using SHA256 for 100% precision. Uses remote sha256sum exec or stream hash within configured size limit."
                ),
              },
            ].map((modeItem) => {
              const isSelected = sftpCompareMode === modeItem.id;
              return (
                <button
                  key={modeItem.id}
                  type="button"
                  onClick={() => setSftpCompareMode(modeItem.id)}
                  className={cn(
                    "relative flex flex-col items-start gap-2 rounded-xl border p-3.5 text-left transition-all cursor-pointer",
                    isSelected
                      ? "border-primary bg-primary/5 ring-2 ring-primary/20 shadow-xs"
                      : "border-border bg-card/40 hover:bg-accent/40 hover:border-border/80"
                  )}
                >
                  {isSelected && (
                    <div className="absolute right-3 top-3 flex size-4.5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <Check className="size-3 stroke-3" />
                    </div>
                  )}
                  <div className="min-w-0 pr-4">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-foreground">
                        {modeItem.label}
                      </span>
                      {modeItem.badge && (
                        <span className="px-1 py-0.2 rounded text-[9px] font-medium bg-primary/15 text-primary">
                          {modeItem.badge}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-muted-foreground line-clamp-3 mt-1 leading-relaxed">
                      {modeItem.desc}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Hash Mode Options */}
        <div className="p-3.5 rounded-xl border border-border/60 bg-muted/20 space-y-4">
          {/* Optimization Note */}
          <div className="flex items-start gap-2.5 p-2.5 rounded-lg bg-primary/5 border border-primary/15 text-[11px] text-muted-foreground leading-relaxed">
            <Info className="size-3.5 text-primary shrink-0 mt-0.5" />
            <span>
              {t(
                "sftp.hashOptimizationNote",
                "Optimization Note: Files with different sizes are flagged immediately without computing SHA256. Only files with matching sizes are hashed to guarantee 100% precision while maximizing performance."
              )}
            </span>
          </div>

          {/* Max File Size Option */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <label className="text-xs font-medium text-foreground block">
                  {t("sftp.hashMaxSizeTitle", "Max file size for SHA256 Hash")}
                </label>
                <p className="text-[11px] text-muted-foreground mt-0.5 max-w-md">
                  {sftpHashMaxSizeEnabled
                    ? t(
                        "sftp.hashMaxSizeHint",
                        "Skip hashing for files larger than this size to speed up comparison. Larger files will be compared using modified time."
                      )
                    : t(
                        "sftp.hashMaxSizeDisabledHint",
                        "File size limit is disabled. SHA256 checksum will be computed for files of any size."
                      )}
                </p>
              </div>

              {/* Toggle Switch */}
              <button
                type="button"
                role="switch"
                aria-checked={sftpHashMaxSizeEnabled}
                onClick={() => setSftpHashMaxSizeEnabled(!sftpHashMaxSizeEnabled)}
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
                  sftpHashMaxSizeEnabled ? "bg-primary" : "bg-muted-foreground/30"
                )}
                title={
                  sftpHashMaxSizeEnabled
                    ? t("common.enabled", "Enabled")
                    : t("common.disabled", "Disabled")
                }
              >
                <span
                  className={cn(
                    "pointer-events-none inline-block size-4 transform rounded-full bg-background shadow-md ring-0 transition duration-200 ease-in-out",
                    sftpHashMaxSizeEnabled ? "translate-x-4" : "translate-x-0"
                  )}
                />
              </button>
            </div>

            {sftpHashMaxSizeEnabled ? (
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[11px] text-muted-foreground">
                    {t("sftp.maxSizeLimitLabel", "Size threshold:")}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={sftpHashMaxFileSizeMb}
                      onChange={(e) =>
                        setSftpHashMaxFileSizeMb(Math.max(1, parseInt(e.target.value) || 1))
                      }
                      className="w-20 px-2 py-1 text-xs text-right font-mono rounded-md border border-input bg-background focus:outline-hidden focus:ring-1 focus:ring-primary"
                    />
                    <span className="text-xs font-mono text-muted-foreground">MB</span>
                  </div>
                </div>

                {/* 3-way Fallback for Max Size */}
                <div className="space-y-1.5 pt-1 border-t border-border/30">
                  <span className="text-[11px] text-muted-foreground block">
                    {t("sftp.hashMaxSizeFallbackLabel", "When file exceeds max size:")}
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      {
                        id: "size_mtime" as SftpHashFallbackMode,
                        label: t("sftp.hashFallbackSizeMtime", "Size & Modified Time"),
                        desc: t("sftp.hashFallbackSizeMtimeDesc", "Compare timestamp if file sizes match"),
                      },
                      {
                        id: "size_only" as SftpHashFallbackMode,
                        label: t("sftp.hashFallbackSizeOnly", "Size Only"),
                        desc: t("sftp.hashFallbackSizeOnlyDesc", "Files with identical size are marked as Synced"),
                      },
                      {
                        id: "skip" as SftpHashFallbackMode,
                        label: t("sftp.hashFallbackSkip", "Exclude from comparison"),
                        desc: t("sftp.hashFallbackSkipDesc", "Skip and do not include in comparison results"),
                      },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setSftpHashMaxSizeFallback(opt.id)}
                        className={cn(
                          "flex flex-col items-start p-2 rounded-lg border text-left transition-all cursor-pointer",
                          sftpHashMaxSizeFallback === opt.id
                            ? "border-primary bg-primary/10 ring-1 ring-primary/30 text-foreground"
                            : "border-border/60 bg-background/50 hover:bg-muted/40 text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <div className="flex items-center gap-1.5 w-full">
                          <span className="text-[11px] font-medium leading-none">{opt.label}</span>
                          {sftpHashMaxSizeFallback === opt.id && (
                            <Check className="size-3 text-primary ml-auto shrink-0" />
                          )}
                        </div>
                        <span className="text-[9px] text-muted-foreground mt-1 leading-tight line-clamp-2">
                          {opt.desc}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-[11px] text-primary/80 font-medium pt-0.5">
                ✦ {t("sftp.unlimited", "No file size limit (hashing all sizes)")}
              </div>
            )}
          </div>

          {/* Ignored File Extensions Option */}
          <div className="space-y-2.5 pt-3 border-t border-border/40">
            <div className="flex items-center justify-between gap-4">
              <div>
                <label className="text-xs font-medium text-foreground block">
                  {t("sftp.hashIgnoreExtsTitle", "File extensions skipped from SHA256 Hash")}
                </label>
                <p className="text-[11px] text-muted-foreground mt-0.5 max-w-md">
                  {sftpHashIgnoreExtsEnabled
                    ? t(
                        "sftp.hashIgnoreExtsHint",
                        "These file types will automatically bypass hash computation (e.g. media, archives) and compare by timestamp instead."
                      )
                    : t(
                        "sftp.hashIgnoreExtsDisabledHint",
                        "Extension filter is disabled. SHA256 checksum will be computed for all file types."
                      )}
                </p>
              </div>

              {/* Toggle Switch */}
              <button
                type="button"
                role="switch"
                aria-checked={sftpHashIgnoreExtsEnabled}
                onClick={() => setSftpHashIgnoreExtsEnabled(!sftpHashIgnoreExtsEnabled)}
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
                  sftpHashIgnoreExtsEnabled ? "bg-primary" : "bg-muted-foreground/30"
                )}
                title={
                  sftpHashIgnoreExtsEnabled
                    ? t("common.enabled", "Enabled")
                    : t("common.disabled", "Disabled")
                }
              >
                <span
                  className={cn(
                    "pointer-events-none inline-block size-4 transform rounded-full bg-background shadow-md ring-0 transition duration-200 ease-in-out",
                    sftpHashIgnoreExtsEnabled ? "translate-x-4" : "translate-x-0"
                  )}
                />
              </button>
            </div>

            {sftpHashIgnoreExtsEnabled ? (
              <div className="space-y-2 pt-0.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-muted-foreground">
                    {t("sftp.extensionsList", "Extensions list:")}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setSftpHashIgnoreExtensions(DEFAULT_SFTP_HASH_IGNORE_EXTENSIONS)
                    }
                    className="text-[10px] text-primary hover:underline cursor-pointer"
                  >
                    {t("common.resetDefault", "Reset to default")}
                  </button>
                </div>
                <input
                  type="text"
                  value={sftpHashIgnoreExtensions}
                  onChange={(e) => setSftpHashIgnoreExtensions(e.target.value)}
                  placeholder="png, jpg, mp4, zip, pdf..."
                  className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-input bg-background focus:outline-hidden focus:ring-1 focus:ring-primary"
                />

                {/* 3-way Fallback for Ignored Extensions */}
                <div className="space-y-1.5 pt-1 border-t border-border/30">
                  <span className="text-[11px] text-muted-foreground block">
                    {t("sftp.hashIgnoreExtsFallbackLabel", "When file extension is in skip list:")}
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      {
                        id: "size_mtime" as SftpHashFallbackMode,
                        label: t("sftp.hashFallbackSizeMtime", "Size & Modified Time"),
                        desc: t("sftp.hashFallbackSizeMtimeDesc", "Compare timestamp if file sizes match"),
                      },
                      {
                        id: "size_only" as SftpHashFallbackMode,
                        label: t("sftp.hashFallbackSizeOnly", "Size Only"),
                        desc: t("sftp.hashFallbackSizeOnlyDesc", "Files with identical size are marked as Synced"),
                      },
                      {
                        id: "skip" as SftpHashFallbackMode,
                        label: t("sftp.hashFallbackSkip", "Exclude from comparison"),
                        desc: t("sftp.hashFallbackSkipDesc", "Skip and do not include in comparison results"),
                      },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setSftpHashIgnoreExtsFallback(opt.id)}
                        className={cn(
                          "flex flex-col items-start p-2 rounded-lg border text-left transition-all cursor-pointer",
                          sftpHashIgnoreExtsFallback === opt.id
                            ? "border-primary bg-primary/10 ring-1 ring-primary/30 text-foreground"
                            : "border-border/60 bg-background/50 hover:bg-muted/40 text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <div className="flex items-center gap-1.5 w-full">
                          <span className="text-[11px] font-medium leading-none">{opt.label}</span>
                          {sftpHashIgnoreExtsFallback === opt.id && (
                            <Check className="size-3 text-primary ml-auto shrink-0" />
                          )}
                        </div>
                        <span className="text-[9px] text-muted-foreground mt-1 leading-tight line-clamp-2">
                          {opt.desc}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-[11px] text-primary/80 font-medium pt-0.5">
                ✦ {t("sftp.hashAllTypes", "Hashing all file extensions (no bypass)")}
              </div>
            )}
          </div>

          {/* Remote Hash Miss & Stream Fallback */}
          <div className="space-y-2.5 pt-3 border-t border-border/40">
            <div>
              <label className="text-xs font-medium text-foreground block">
                {t("sftp.hashStreamFallbackTitle", "Remote Hash Miss & Stream Fallback")}
              </label>
              <p className="text-[11px] text-muted-foreground mt-0.5 max-w-md">
                {t(
                  "sftp.hashStreamFallbackHint",
                  "When comparing Checksum, GitPilot hashes files in batches via SSH on the server. Choose the behavior if SSH hashing is unsupported or files are missed."
                )}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-2 pt-0.5">
              {[
                {
                  id: "fast_mtime" as SftpHashStreamFallback,
                  label: t("sftp.hashStreamFallbackFast", "Fast: Size & Modified Time"),
                  desc: t(
                    "sftp.hashStreamFallbackFastDesc",
                    "Do not stream files via SFTP. Instantly fallback to Size & Modified Time to prevent network lag (Recommended)"
                  ),
                },
                {
                  id: "capped_5" as SftpHashStreamFallback,
                  label: t("sftp.hashStreamFallbackCapped", "Balanced: Stream up to 5 files"),
                  desc: t(
                    "sftp.hashStreamFallbackCappedDesc",
                    "Stream download at most 5 missed files over SFTP to compute hash, then fallback to Size & Modified Time"
                  ),
                },
                {
                  id: "always_stream" as SftpHashStreamFallback,
                  label: t("sftp.hashStreamFallbackAlways", "Accurate: Always stream via SFTP"),
                  desc: t(
                    "sftp.hashStreamFallbackAlwaysDesc",
                    "Always stream download all remote files over SFTP to compute checksum (Can be very slow on large repos)"
                  ),
                },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSftpHashStreamFallback(opt.id)}
                  className={cn(
                    "flex flex-col items-start p-2 rounded-lg border text-left transition-all cursor-pointer",
                    sftpHashStreamFallback === opt.id
                      ? "border-primary bg-primary/10 ring-1 ring-primary/30 text-foreground"
                      : "border-border/60 bg-background/50 hover:bg-muted/40 text-muted-foreground hover:text-foreground"
                  )}
                >
                  <div className="flex items-center gap-1.5 w-full">
                    <span className="text-[11px] font-medium leading-none">{opt.label}</span>
                    {sftpHashStreamFallback === opt.id && (
                      <Check className="size-3 text-primary ml-auto shrink-0" />
                    )}
                  </div>
                  <span className="text-[9px] text-muted-foreground mt-1 leading-tight line-clamp-2">
                    {opt.desc}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Preserve File Modification Time (mtime) */}
        <div className="flex items-center justify-between gap-4 p-3 rounded-xl border border-border/60 bg-muted/10">
          <div>
            <div className="flex items-center gap-1.5">
              <Clock className="size-3.5 text-primary" />
              <span className="text-xs font-medium text-foreground">
                {t("sftp.preserveMtimeTitle", "Preserve File Modification Time (mtime)")}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground mt-0.5 max-w-md">
              {t(
                "sftp.preserveMtimeHint",
                "Keep the original modified timestamp when uploading to server or downloading to local. When turned off, destination files will receive the current transfer timestamp."
              )}
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={sftpPreserveMtime}
            onClick={() => setSftpPreserveMtime(!sftpPreserveMtime)}
            className={cn(
              "relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
              sftpPreserveMtime ? "bg-primary" : "bg-muted-foreground/30"
            )}
          >
            <span
              className={cn(
                "pointer-events-none inline-block size-5 transform rounded-full bg-background shadow-lg ring-0 transition duration-200 ease-in-out",
                sftpPreserveMtime ? "translate-x-5" : "translate-x-0"
              )}
            />
          </button>
        </div>

        {/* SFTP Status Badge Style Section */}
        <div className="space-y-2.5 pt-2 border-t border-border/60">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t("sftp.badgeStyle", "SFTP Status Badge Style")}
            </h4>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t(
                "sftp.badgeStyleHint",
                "Customize the size of status badges in the SFTP comparison table"
              )}
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {[
              {
                id: "full" as SftpBadgeStyle,
                label: t("sftp.badgeStyleFull", "Full text"),
                desc: t("sftp.badgeStyleFullDesc", "Show full status label and icon"),
                preview: (
                  <div className="flex items-center gap-1.5 flex-wrap min-h-6">
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 text-amber-500 border border-amber-500/20 shrink-0">
                      <AlertTriangle className="size-3 shrink-0" />
                      <span>Modified</span>
                    </span>
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/10 text-blue-500 border border-blue-500/20 shrink-0">
                      <PlusCircle className="size-3 shrink-0" />
                      <span>Local Only</span>
                    </span>
                  </div>
                ),
              },
              {
                id: "compact" as SftpBadgeStyle,
                label: t("sftp.badgeStyleCompact", "Compact"),
                desc: t(
                  "sftp.badgeStyleCompactDesc",
                  "Save space with short abbreviated names"
                ),
                preview: (
                  <div className="flex items-center gap-1.5 flex-wrap min-h-6">
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 text-amber-500 border border-amber-500/20 shrink-0">
                      <AlertTriangle className="size-3 shrink-0" />
                      <span>Mod</span>
                    </span>
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/10 text-blue-500 border border-blue-500/20 shrink-0">
                      <PlusCircle className="size-3 shrink-0" />
                      <span>Local</span>
                    </span>
                  </div>
                ),
              },
              {
                id: "icon_only" as SftpBadgeStyle,
                label: t("sftp.badgeStyleIconOnly", "Icon only"),
                desc: t(
                  "sftp.badgeStyleIconOnlyDesc",
                  "Minimal footprint, maximum space for file names"
                ),
                preview: (
                  <div className="flex items-center gap-1.5 flex-wrap min-h-6">
                    <span className="inline-flex items-center justify-center p-1 rounded text-[10px] font-medium bg-amber-500/10 text-amber-500 border border-amber-500/20 shrink-0" title="Modified">
                      <AlertTriangle className="size-3 shrink-0" />
                    </span>
                    <span className="inline-flex items-center justify-center p-1 rounded text-[10px] font-medium bg-blue-500/10 text-blue-500 border border-blue-500/20 shrink-0" title="Local Only">
                      <PlusCircle className="size-3 shrink-0" />
                    </span>
                    <span className="inline-flex items-center justify-center p-1 rounded text-[10px] font-medium bg-purple-500/10 text-purple-500 border border-purple-500/20 shrink-0" title="Remote Only">
                      <DownloadCloud className="size-3 shrink-0" />
                    </span>
                    <span className="inline-flex items-center justify-center p-1 rounded text-[10px] font-medium bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 shrink-0" title="Synced">
                      <CheckCircle2 className="size-3 shrink-0" />
                    </span>
                  </div>
                ),
              },
            ].map((styleItem) => {
              const isSelected = sftpBadgeStyle === styleItem.id;
              return (
                <button
                  key={styleItem.id}
                  type="button"
                  onClick={() => setSftpBadgeStyle(styleItem.id)}
                  className={cn(
                    "relative flex flex-col items-start gap-2 rounded-xl border p-3 text-left transition-all cursor-pointer",
                    isSelected
                      ? "border-primary bg-primary/5 ring-2 ring-primary/20 shadow-xs"
                      : "border-border bg-card/40 hover:bg-accent/40 hover:border-border/80"
                  )}
                >
                  {isSelected && (
                    <div className="absolute right-2.5 top-2.5 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <Check className="size-2.5 stroke-3" />
                    </div>
                  )}
                  <div className="min-w-0 pr-4">
                    <div className="text-xs font-semibold text-foreground">
                      {styleItem.label}
                    </div>
                    <div className="text-[10px] text-muted-foreground mt-0.5 line-clamp-2 leading-relaxed">
                      {styleItem.desc}
                    </div>
                  </div>
                  <div className="pt-1">{styleItem.preview}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Remote Explorer Checkboxes Setting */}
        <div className="space-y-3 pt-4 border-t border-border/70">
          <div className="flex items-center justify-between gap-4 p-3 rounded-xl border border-border/80 bg-card/40">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <CheckSquare className="size-3.5 text-primary" />
                <span>{t("sftp.checkboxesTitle", "Remote Explorer Checkboxes")}</span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-0.5 max-w-md">
                {t(
                  "sftp.checkboxesHint",
                  "Show selection checkboxes next to items in Remote Explorer for batch download and delete"
                )}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={sftpRemoteTreeShowCheckboxes}
              onClick={() => setSftpRemoteTreeShowCheckboxes(!sftpRemoteTreeShowCheckboxes)}
              className={cn(
                "relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
                sftpRemoteTreeShowCheckboxes ? "bg-primary" : "bg-muted-foreground/30"
              )}
            >
              <span
                className={cn(
                  "pointer-events-none inline-block size-5 transform rounded-full bg-background shadow-lg ring-0 transition duration-200 ease-in-out",
                  sftpRemoteTreeShowCheckboxes ? "translate-x-5" : "translate-x-0"
                )}
              />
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
    </div>
  );
}
