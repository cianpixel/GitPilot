import { useState } from "react";
import {
  Download,
  Upload,
  Archive,
  FileJson,
  CheckCircle2,
  FolderGit2,
  Sparkles,
  UserCircle2,
  Palette,
  X,
  RefreshCw,
  Lock,
  Unlock,
  KeyRound,
  Eye,
  EyeOff,
  ShieldCheck,
  Users,
  AlertTriangle,
  Server,
} from "lucide-react";
import { save as saveDialog, open as openDialog } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { useRepoStore } from "@/features/repos/store";
import { useGitIdentityStore } from "@/features/identities/store";
import { useAccountStore } from "@/features/accounts/store";
import { useThemeStore } from "@/app/theme";
import { useSftpStore } from "@/features/sftp/store";
import { useSettingsStore, SftpBadgeStyle, SftpCompareMode } from "@/app/settings";
import { useTerminalStore, BottomDockTab } from "@/features/terminal/store";

interface BackupSettingsSectionProps {
  onImportSuccess?: () => void;
}

export function BackupSettingsSection({ onImportSuccess }: BackupSettingsSectionProps = {}) {
  const { t, i18n } = useTranslation();
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [backupContent, setBackupContent] = useState<string | null>(null);
  const [summary, setSummary] = useState<ipc.BackupSummary | null>(null);

  // Export options: secrets and password encryption
  const [includeSecrets, setIncludeSecrets] = useState(true);
  const [enablePassword, setEnablePassword] = useState(false);
  const [exportPassword, setExportPassword] = useState("");
  const [showExportPassword, setShowExportPassword] = useState(false);

  // Import password states
  const [unlockPassword, setUnlockPassword] = useState("");
  const [showUnlockPassword, setShowUnlockPassword] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  // Import options
  const [importMode, setImportMode] = useState<ipc.ImportMode>("merge");
  const [includeRepos, setIncludeRepos] = useState(true);
  const [includeIdentities, setIncludeIdentities] = useState(true);
  const [includeAccounts, setIncludeAccounts] = useState(true);
  const [includeAi, setIncludeAi] = useState(true);
  const [includeSftp, setIncludeSftp] = useState(true);
  const [includePrefs, setIncludePrefs] = useState(true);

  // Handler for Export
  async function handleExport() {
    if (enablePassword && !exportPassword.trim()) {
      notify.error(
        t(
          "settings.backup.passwordRequired",
          "Please enter a password to encrypt the backup or disable the encryption option.",
        ),
      );
      return;
    }

    try {
      const nowStr = new Date().toISOString().split("T")[0];
      const defaultFileName = enablePassword
        ? `gitpilot-backup-encrypted-${nowStr}.json`
        : `gitpilot-backup-${nowStr}.json`;

      const filePath = await saveDialog({
        defaultPath: defaultFileName,
        filters: [{ name: "JSON Backup", extensions: ["json"] }],
      });

      if (!filePath) {
        return; // User cancelled
      }

      setExporting(true);

      // Collect UI preferences directly from stores
      const s = useSettingsStore.getState();
      const preferences: Record<string, unknown> = {
        theme: useThemeStore.getState().mode,
        customCursors: s.customCursors,
        lang: i18n.language,
        changesViewMode: s.changesViewMode,
        reposOrder: useRepoStore.getState().getReposOrder(),
        sftpBadgeStyle: s.sftpBadgeStyle,
        sftpCompareMode: s.sftpCompareMode,
        sftpHashIgnoreExtensions: s.sftpHashIgnoreExtensions,
        sftpHashIgnoreExtsEnabled: s.sftpHashIgnoreExtsEnabled,
        sftpHashMaxFileSizeMb: s.sftpHashMaxFileSizeMb,
        sftpHashMaxSizeEnabled: s.sftpHashMaxSizeEnabled,
        sftpHashFallbackMtime: s.sftpHashFallbackMtime,
        sftpHashMaxSizeFallback: s.sftpHashMaxSizeFallback,
        sftpHashIgnoreExtsFallback: s.sftpHashIgnoreExtsFallback,
        sftpHashStreamFallback: s.sftpHashStreamFallback,
        sftpPreserveMtime: s.sftpPreserveMtime,
        explorerShowCheckboxes: s.explorerShowCheckboxes,
        sftpRemoteTreeShowCheckboxes: s.sftpRemoteTreeShowCheckboxes,
        browseUninitialized: s.browseUninitialized,
        cloneBaseDir: s.cloneBaseDir,
        layout: {
          sidebarWidth: s.sidebarWidth,
          changesWidth: s.changesWidth,
          historyWidth: s.historyWidth,
          historyPlacement: s.historyPlacement,
          historyBottomSpan: s.historyBottomSpan,
          historyHeight: s.historyHeight,
          historyCollapsed: s.historyCollapsed,
        },
        history: {
          allRefs: s.historyAllRefs,
          descCollapsed: s.historyDescCollapsed,
          viewMode: s.historyViewMode,
          detailWidth: s.historyDetailWidth,
          detailHeight: s.historyDetailHeight,
        },
        terminal: {
          preferredShell: useTerminalStore.getState().preferredShellId,
          terminalHeight: useTerminalStore.getState().terminalHeight,
          bottomSplitRatio: useTerminalStore.getState().bottomSplitRatio,
          showSessionList: useTerminalStore.getState().showSessionList,
          sessionListWidth: useTerminalStore.getState().sessionListWidth,
          bottomDockActiveTab: useTerminalStore.getState().activeBottomTab,
          terminalOpenWhenRight: useTerminalStore.getState().terminalOpenWhenRight,
        },
        diff: {
          sideBySide: s.diffSideBySide,
          ignoreWhitespace: s.diffIgnoreWhitespace,
          wordWrap: s.diffWordWrap,
        },
      };

      await ipc.backup.saveToFile(
        filePath,
        preferences,
        enablePassword ? exportPassword : null,
        includeSecrets,
      );

      notify.success(
        enablePassword
          ? t(
              "settings.backup.exportEncryptedSuccess",
              "Backup encrypted with AES-256 (including AI Keys, Git Tokens & SFTP Passwords) and exported successfully!",
            )
          : includeSecrets
            ? t(
                "settings.backup.exportPlainSecretsSuccess",
                "Backup with AI Keys & Passwords exported successfully!",
              )
            : t("settings.backup.exportSuccess", "Configuration exported successfully!"),
      );
    } catch (e) {
      notify.error(
        notify.getErrorMessage(e) ||
          t("settings.backup.exportError", "Failed to export configuration."),
      );
    } finally {
      setExporting(false);
    }
  }

  // Handler for opening an Import file
  async function handleSelectFile() {
    try {
      const selected = await openDialog({
        multiple: false,
        filters: [{ name: "JSON Backup", extensions: ["json"] }],
      });

      if (!selected || typeof selected !== "string") {
        return;
      }

      setUnlockPassword("");
      setUnlockError(null);

      const res = await ipc.backup.readFromFile(selected);
      setBackupContent(res.content);
      setSummary(res.summary);
      setPreviewOpen(true);
    } catch (e) {
      notify.error(
        notify.getErrorMessage(e) ||
          t("settings.backup.invalidFile", "Invalid or corrupted backup file."),
      );
    }
  }

  // Handler for unlocking encrypted backup preview
  async function handleUnlockBackup() {
    if (!backupContent || !unlockPassword.trim()) return;

    try {
      setUnlocking(true);
      setUnlockError(null);
      const unlockedSummary = await ipc.backup.validate(backupContent, unlockPassword);
      setSummary(unlockedSummary);
    } catch (e) {
      const err = notify.getErrorMessage(e);
      setUnlockError(
        err ||
          t(
            "settings.backup.invalidPasswordOrCorrupt",
            "Incorrect password or corrupted backup file.",
          ),
      );
    } finally {
      setUnlocking(false);
    }
  }

  // Handler for confirming Import
  async function handleConfirmImport() {
    if (!backupContent) return;

    try {
      setImporting(true);
      const report = await ipc.backup.import(
        backupContent,
        importMode,
        {
          include_repos: includeRepos,
          include_identities: includeIdentities,
          include_accounts: includeAccounts,
          include_ai: includeAi,
          include_sftp: includeSftp,
          include_preferences: includePrefs,
        },
        summary?.is_encrypted ? unlockPassword : null,
      );

      // Restore UI preferences if imported
      if (includePrefs && report.preferences) {
        interface PreferencesShape {
          theme?: "light" | "dark" | "system";
          customCursors?: boolean;
          lang?: string;
          changesViewMode?: "list" | "tree";
          browseUninitialized?: string | boolean;
          reposOrder?: string;
          sftpBadgeStyle?: SftpBadgeStyle;
          sftpCompareMode?: SftpCompareMode;
          sftpHashIgnoreExtensions?: string;
          sftpHashIgnoreExtsEnabled?: string | boolean;
          sftpHashMaxFileSizeMb?: number;
          sftpHashMaxSizeEnabled?: string | boolean;
          sftpHashFallbackMtime?: string | boolean;
          sftpHashMaxSizeFallback?: "size_mtime" | "size_only" | "skip";
          sftpHashIgnoreExtsFallback?: "size_mtime" | "size_only" | "skip";
          sftpHashStreamFallback?: "fast_mtime" | "capped_5" | "always_stream";
          sftpPreserveMtime?: string | boolean;
          explorerShowCheckboxes?: string | boolean;
          sftpRemoteTreeShowCheckboxes?: string | boolean;
          cloneBaseDir?: string;
          layout?: {
            sidebarWidth?: string | number;
            changesWidth?: string | number;
            historyWidth?: string | number;
            historyPlacement?: "right" | "bottom";
            historyBottomSpan?: "right_of_changes" | "full_width" | "full_window";
            historyHeight?: string | number;
            historyCollapsed?: string | boolean;
          };
          history?: {
            allRefs?: string | boolean;
            descCollapsed?: string | boolean;
            viewMode?: "list" | "tree";
            detailWidth?: string | number;
            detailHeight?: string | number;
          };
          terminal?: {
            preferredShell?: string | null;
            terminalHeight?: string | number;
            bottomSplitRatio?: string | number;
            showSessionList?: string | boolean;
            sessionListWidth?: string | number;
            bottomDockActiveTab?: BottomDockTab;
            terminalOpenWhenRight?: string | boolean;
          };
          diff?: {
            sideBySide?: string | boolean;
            ignoreWhitespace?: string | boolean;
            wordWrap?: string | boolean;
          };
        }
        const p = report.preferences as PreferencesShape;

        // 1. Theme
        if (p.theme && p.theme !== useThemeStore.getState().mode) {
          useThemeStore.getState().set(p.theme);
        }

        // 2. Language
        if (p.lang && p.lang !== i18n.language) {
          i18n.changeLanguage(p.lang);
        }

        // 2. Custom Cursors
        if (p.customCursors !== undefined && p.customCursors !== useSettingsStore.getState().customCursors) {
          useSettingsStore.getState().setCustomCursors(Boolean(p.customCursors));
        }

        // 3. SFTP Badge Style & Compare Mode
        if (p.sftpBadgeStyle && p.sftpBadgeStyle !== useSettingsStore.getState().sftpBadgeStyle) {
          useSettingsStore.getState().setSftpBadgeStyle(p.sftpBadgeStyle);
        }
        if (p.sftpCompareMode && p.sftpCompareMode !== useSettingsStore.getState().sftpCompareMode) {
          useSettingsStore.getState().setSftpCompareMode(p.sftpCompareMode);
        }
        if (p.sftpHashIgnoreExtensions !== undefined) {
          useSettingsStore.getState().setSftpHashIgnoreExtensions(p.sftpHashIgnoreExtensions);
        }
        if (p.sftpHashIgnoreExtsEnabled !== undefined) {
          useSettingsStore.getState().setSftpHashIgnoreExtsEnabled(Boolean(p.sftpHashIgnoreExtsEnabled));
        }
        if (p.sftpHashMaxFileSizeMb !== undefined) {
          useSettingsStore.getState().setSftpHashMaxFileSizeMb(Number(p.sftpHashMaxFileSizeMb));
        }
        if (p.sftpHashMaxSizeEnabled !== undefined) {
          useSettingsStore.getState().setSftpHashMaxSizeEnabled(Boolean(p.sftpHashMaxSizeEnabled));
        }
        if (p.sftpHashFallbackMtime !== undefined) {
          useSettingsStore.getState().setSftpHashFallbackMtime(Boolean(p.sftpHashFallbackMtime));
        }
        if (p.sftpHashMaxSizeFallback !== undefined) {
          useSettingsStore.getState().setSftpHashMaxSizeFallback(p.sftpHashMaxSizeFallback);
        }
        if (p.sftpHashIgnoreExtsFallback !== undefined) {
          useSettingsStore.getState().setSftpHashIgnoreExtsFallback(p.sftpHashIgnoreExtsFallback);
        }
        if (p.sftpHashStreamFallback !== undefined) {
          useSettingsStore.getState().setSftpHashStreamFallback(p.sftpHashStreamFallback);
        }
        if (p.sftpPreserveMtime !== undefined) {
          useSettingsStore.getState().setSftpPreserveMtime(Boolean(p.sftpPreserveMtime));
        }
        if (p.explorerShowCheckboxes !== undefined) {
          useSettingsStore.getState().setExplorerShowCheckboxes(Boolean(p.explorerShowCheckboxes));
        }
        if (p.sftpRemoteTreeShowCheckboxes !== undefined) {
          useSettingsStore.getState().setSftpRemoteTreeShowCheckboxes(Boolean(p.sftpRemoteTreeShowCheckboxes));
        }
        if (p.browseUninitialized !== undefined) {
          const val = p.browseUninitialized === "true" || p.browseUninitialized === true;
          useSettingsStore.getState().setBrowseUninitialized(val);
        }

        // 4. Repos Order
        if (p.reposOrder) {
          useRepoStore.getState().restoreReposOrder(p.reposOrder);
        }

        // 5. Changes View Mode (List vs Tree)
        if (p.changesViewMode && p.changesViewMode !== useSettingsStore.getState().changesViewMode) {
          useSettingsStore.getState().setChangesViewMode(p.changesViewMode);
        }

        // 6. Layout Dimensions & Placements
        if (p.layout) {
          useSettingsStore.getState().updateLayout(p.layout);
        }

        // 7. Diff Options
        if (p.diff) {
          useSettingsStore.getState().updateDiff(p.diff);
        }

        // 8. History Options
        if (p.history) {
          useSettingsStore.getState().updateHistory(p.history);
        }

        // 9. Clone Base Dir
        if (p.cloneBaseDir && p.cloneBaseDir !== useSettingsStore.getState().cloneBaseDir) {
          useSettingsStore.getState().setCloneBaseDir(p.cloneBaseDir);
        }

        // 10. Terminal Preferences
        if (p.terminal) {
          const term = useTerminalStore.getState();
          if (p.terminal.preferredShell !== undefined && p.terminal.preferredShell !== null) {
            term.setPreferredShellId(p.terminal.preferredShell);
          }
          if (p.terminal.terminalHeight !== undefined) {
            term.setTerminalHeight(Number(p.terminal.terminalHeight));
          }
          if (p.terminal.bottomSplitRatio !== undefined) {
            term.setBottomSplitRatio(Number(p.terminal.bottomSplitRatio));
          }
          if (p.terminal.showSessionList !== undefined) {
            term.setShowSessionList(Boolean(p.terminal.showSessionList));
          }
          if (p.terminal.sessionListWidth !== undefined) {
            term.setSessionListWidth(Number(p.terminal.sessionListWidth));
          }
          if (p.terminal.bottomDockActiveTab) {
            term.setActiveBottomTab(p.terminal.bottomDockActiveTab);
          }
          if (p.terminal.terminalOpenWhenRight !== undefined) {
            term.setTerminalOpenWhenRight(Boolean(p.terminal.terminalOpenWhenRight));
          }
        }
      }

      // Refresh stores
      await Promise.all([
        useRepoStore.getState().loadRepos(),
        useGitIdentityStore.getState().load(),
        useAccountStore.getState().load(),
        useSftpStore.getState().loadServers(),
      ]);

      // Automatically select the first repository if available
      const restoredRepos = useRepoStore.getState().repos;
      if (restoredRepos.length > 0) {
        useRepoStore.getState().selectRepo(restoredRepos[0].id);
        void useSftpStore.getState().loadProfiles(restoredRepos[0].id);
      }

      // Notify parent dialog if callback provided
      onImportSuccess?.();

      const secretsMsg = report.secrets_restored
        ? t(
            "settings.backup.secretsRestoredMsg",
            " ({{count}} secrets loaded into OS Keyring)",
            { count: report.secrets_restored },
          )
        : "";

      notify.success(
        t(
          "settings.backup.importSuccess",
          "Successfully restored: {{repos}} repos, {{ids}} identities, {{acc}} Git accounts, {{ai}} AI configs, {{sftp}} SFTP!{{secrets}}",
          {
            repos: report.repos_imported,
            ids: report.identities_imported,
            acc: report.accounts_imported ?? 0,
            ai: report.ai_settings_imported,
            sftp: report.sftp_servers_imported ?? 0,
            secrets: secretsMsg,
          },
        ),
      );

      setPreviewOpen(false);
      setBackupContent(null);
      setSummary(null);
    } catch (e) {
      notify.error(
        notify.getErrorMessage(e) ||
          t("settings.backup.importError", "Failed to restore backup."),
      );
    } finally {
      setImporting(false);
    }
  }

  return (
    <>
      <div className="rounded-xl border border-border/70 bg-card p-5 space-y-4 shadow-sm">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Archive className="size-4" />
            </div>
            <div>
              <span className="text-sm font-semibold text-foreground">
                {t("settings.backup.title", "Backup & Restore")}
              </span>
              <p className="text-[11px] text-muted-foreground">
                {t(
                  "settings.backup.subtitle",
                  "Backup and restore workspace data, configurations & credentials",
                )}
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-[10px] font-medium text-muted-foreground border border-border/50">
            <ShieldCheck className="h-3 w-3 text-emerald-500" />
            {t("settings.backup.keyringBadge", "OS Keyring Integration")}
          </span>
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          {t(
            "settings.backup.desc",
            "Export all your repositories, git identities, AI configurations, and UI settings to a single file, or restore them onto this device.",
          )}
        </p>

        {/* Export Options Box */}
        <div className="rounded-lg border border-border/80 bg-muted/30 p-3.5 space-y-3">
          {/* Option 1: Include Secrets from OS Keyring */}
          <label className="flex items-center justify-between cursor-pointer select-none">
            <div className="flex items-center gap-2">
              <KeyRound className="size-4 text-primary shrink-0" />
              <div>
                <span className="text-xs font-semibold text-foreground">
                  {t(
                    "settings.backup.includeSecrets",
                    "Include Passwords & Secrets (AI Keys, Git PAT Tokens, SFTP Passwords)",
                  )}
                </span>
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    "settings.backup.includeSecretsDesc",
                    "Read stored keys from OS Keyring to include in backup, so you don't need to reconfigure them on another machine.",
                  )}
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              checked={includeSecrets}
              onChange={(e) => setIncludeSecrets(e.target.checked)}
              className="h-4 w-4 rounded border-border accent-foreground cursor-pointer"
            />
          </label>

          {/* Option 2: Protect with Password (AES-256) */}
          {includeSecrets && (
            <div className="pt-2.5 border-t border-border/60 space-y-2.5">
              <label className="flex items-center justify-between cursor-pointer select-none">
                <div className="flex items-center gap-2">
                  <Lock className="size-4 text-primary shrink-0" />
                  <div>
                    <span className="text-xs font-medium text-foreground">
                      {t(
                        "settings.backup.encryptWithPassword",
                        "Encrypt backup file with Password (Recommended)",
                      )}
                    </span>
                    <p className="text-[11px] text-muted-foreground">
                      {t(
                        "settings.backup.encryptWithPasswordDesc",
                        "Industry-standard AES-256-GCM encryption to protect all API keys and passwords inside the file.",
                      )}
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={enablePassword}
                  onChange={(e) => setEnablePassword(e.target.checked)}
                  className="h-4 w-4 rounded border-border accent-foreground cursor-pointer"
                />
              </label>

              {enablePassword ? (
                <div className="space-y-2 pt-1 animate-in fade-in duration-150">
                  <div className="relative">
                    <input
                      type={showExportPassword ? "text" : "password"}
                      value={exportPassword}
                      onChange={(e) => setExportPassword(e.target.value)}
                      placeholder={t(
                        "settings.backup.passwordPlaceholder",
                        "Enter password to encrypt backup file…",
                      )}
                      className="w-full rounded-md border border-border bg-background px-3 py-1.5 pr-8 text-xs font-mono placeholder:text-muted-foreground/60 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                    <button
                      type="button"
                      onClick={() => setShowExportPassword(!showExportPassword)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      {showExportPassword ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  <p className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                    <Lock className="size-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>
                      {t(
                        "settings.backup.passwordSafeHint",
                        "Backup file will be securely encrypted. Remember this password to decrypt when restoring.",
                      )}
                    </span>
                  </p>
                </div>
              ) : (
                /* Plaintext Warning if Secrets Included without Password */
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 flex items-start gap-2 text-[11px] text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">
                      {t("settings.backup.securityWarning", "Security Warning:")}
                    </span>{" "}
                    {t(
                      "settings.backup.securityWarningDesc",
                      "The exported JSON file will contain API Keys, Git Tokens, and SFTP Passwords in plaintext. Store it in a secure location and do not share it publicly!",
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5 pt-1">
          {/* Export Button */}
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting}
            className="flex items-center justify-center gap-2 rounded-lg border border-border bg-background px-4 py-2.5 text-xs font-medium hover:bg-muted/70 transition shadow-sm disabled:opacity-50"
          >
            {exporting ? (
              <RefreshCw className="size-3.5 animate-spin" />
            ) : enablePassword ? (
              <Lock className="size-3.5 text-primary" />
            ) : (
              <Download className="size-3.5 text-primary" />
            )}
            <span>
              {exporting
                ? t("settings.backup.exporting", "Exporting…")
                : enablePassword
                  ? t("settings.backup.exportEncryptedBtn", "Export Encrypted Backup")
                  : includeSecrets
                    ? t("settings.backup.exportPlainSecretsBtn", "Export Backup with Keys (.json)")
                    : t("settings.backup.exportBtn", "Export Configuration (.json)")}
            </span>
          </button>

          {/* Import Button */}
          <button
            type="button"
            onClick={handleSelectFile}
            className="flex items-center justify-center gap-2 rounded-lg border border-border bg-background px-4 py-2.5 text-xs font-medium hover:bg-muted/70 transition shadow-sm"
          >
            <Upload className="size-3.5 text-primary" />
            <span>{t("settings.backup.importBtn", "Restore Backup…")}</span>
          </button>
        </div>
      </div>

      {/* Import Preview Modal */}
      {previewOpen && summary && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
          onClick={() => setPreviewOpen(false)}
        >
          <div
            className="w-[500px] max-w-full rounded-2xl border border-border bg-background p-6 shadow-2xl space-y-4 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-500">
                  <FileJson className="h-4.5 w-4.5" />
                </div>
                <div>
                  <h3 className="font-semibold text-sm text-foreground">
                    {t("settings.backup.previewTitle", "Restore Data from Backup")}
                  </h3>
                  <span className="text-[11px] text-muted-foreground">
                    {summary.is_encrypted
                      ? t("settings.backup.encryptedAes", "Encrypted backup (AES-256)")
                      : t("settings.backup.jsonFormat", "JSON backup format")}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* If encrypted and needs password */}
            {summary.is_encrypted && summary.needs_password ? (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 space-y-3">
                <div className="flex items-center gap-2 text-amber-500">
                  <Lock className="h-4 w-4 shrink-0" />
                  <span className="text-xs font-semibold">
                    {t(
                      "settings.backup.passwordRequiredTitle",
                      "This backup is protected with a password",
                    )}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "settings.backup.passwordPrompt",
                    "Please enter the password set when exporting to decrypt and view details:",
                  )}
                </p>

                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <input
                      type={showUnlockPassword ? "text" : "password"}
                      value={unlockPassword}
                      onChange={(e) => {
                        setUnlockPassword(e.target.value);
                        setUnlockError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleUnlockBackup();
                      }}
                      placeholder={t("settings.backup.enterPasswordPlaceholder", "Enter decryption password…")}
                      className="w-full rounded-md border border-border bg-background px-3 py-2 pr-8 text-xs font-mono placeholder:text-muted-foreground/60 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                    <button
                      type="button"
                      onClick={() => setShowUnlockPassword(!showUnlockPassword)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      {showUnlockPassword ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleUnlockBackup}
                    disabled={unlocking || !unlockPassword.trim()}
                    className="flex items-center gap-1.5 rounded-md bg-primary px-3.5 py-2 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 transition"
                  >
                    {unlocking ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Unlock className="h-3.5 w-3.5" />
                    )}
                    <span>{t("settings.backup.decryptBtn", "Decrypt")}</span>
                  </button>
                </div>

                {unlockError && (
                  <p className="text-xs text-rose-500 font-medium">{unlockError}</p>
                )}
              </div>
            ) : (
              <>
                {/* Summary details */}
                <div className="rounded-xl bg-muted/40 p-3.5 space-y-2 text-xs border border-border/60">
                  <div className="text-muted-foreground flex justify-between">
                    <span>{t("settings.backup.exportedAt", "Exported Date")}:</span>
                    <span className="font-medium text-foreground">
                      {new Date(summary.exported_at).toLocaleString()}
                    </span>
                  </div>
                  {summary.app_version && (
                    <div className="text-muted-foreground flex justify-between">
                      <span>{t("settings.backup.appVersion", "App Version")}:</span>
                      <span className="font-medium text-foreground">{summary.app_version}</span>
                    </div>
                  )}
                  {summary.contains_secrets && (
                    <div className="text-emerald-500 font-medium flex items-center justify-between pt-1 border-t border-border/40">
                      <span className="flex items-center gap-1.5">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        {t("settings.backup.secretsIncluded", "Secrets included:")}
                      </span>
                      <span className="text-[11px] bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                        {t("settings.backup.secretsIncludedDesc", "Includes AI Keys, PAT Tokens & SFTP Passwords")}
                      </span>
                    </div>
                  )}
                </div>

                {/* Selectable Categories */}
                <div className="space-y-2">
                  <span className="text-xs font-semibold text-muted-foreground">
                    {t("settings.backup.selectItems", "Select data to restore:")}
                  </span>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includeRepos}
                        onChange={(e) => setIncludeRepos(e.target.checked)}
                        className="rounded border-border accent-foreground cursor-pointer"
                      />
                      <FolderGit2 className="size-3.5 text-muted-foreground shrink-0" />
                      <span className="truncate">
                        {t("settings.backup.repos", "Repos")} ({summary.repos_count})
                      </span>
                    </label>

                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includeIdentities}
                        onChange={(e) => setIncludeIdentities(e.target.checked)}
                        className="rounded border-border accent-foreground cursor-pointer"
                      />
                      <UserCircle2 className="size-3.5 text-muted-foreground shrink-0" />
                      <span className="truncate">
                        {t("settings.backup.identities", "Identities")} ({summary.identities_count})
                      </span>
                    </label>

                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includeAccounts}
                        onChange={(e) => setIncludeAccounts(e.target.checked)}
                        className="rounded border-border accent-foreground cursor-pointer"
                      />
                      <Users className="size-3.5 text-muted-foreground shrink-0" />
                      <span className="truncate">
                        {t("settings.backup.accounts", "Git Accounts")} ({summary.accounts_count ?? 0})
                      </span>
                    </label>

                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includeAi}
                        onChange={(e) => setIncludeAi(e.target.checked)}
                        className="rounded border-border accent-foreground cursor-pointer"
                      />
                      <Sparkles className="size-3.5 text-muted-foreground shrink-0" />
                      <span className="truncate">
                        {t("settings.backup.ai", "AI Settings")} ({summary.ai_settings_count})
                      </span>
                    </label>

                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includeSftp}
                        onChange={(e) => setIncludeSftp(e.target.checked)}
                        className="rounded border-border accent-foreground cursor-pointer"
                      />
                      <Server className="size-3.5 text-muted-foreground shrink-0" />
                      <span className="truncate">
                        {t("settings.backup.sftp", "SFTP Connections")} ({summary.sftp_servers_count ?? 0})
                      </span>
                    </label>

                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includePrefs}
                        onChange={(e) => setIncludePrefs(e.target.checked)}
                        className="rounded border-border accent-foreground cursor-pointer"
                      />
                      <Palette className="size-3.5 text-muted-foreground shrink-0" />
                      <span className="truncate">{t("settings.backup.uiPrefs", "UI & Theme")}</span>
                    </label>
                  </div>
                </div>

                {/* Mode selection: Merge vs Clean Replace */}
                <div className="space-y-2">
                  <span className="text-xs font-semibold text-muted-foreground">
                    {t("settings.backup.modeLabel", "Conflict resolution mode:")}
                  </span>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <label className="flex items-start gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="radio"
                        name="importMode"
                        value="merge"
                        checked={importMode === "merge"}
                        onChange={() => setImportMode("merge")}
                        className="mt-0.5 accent-foreground cursor-pointer"
                      />
                      <div>
                        <span className="font-medium text-foreground">
                          {t("settings.backup.mergeTitle", "Merge (Recommended)")}
                        </span>
                        <p className="text-[11px] text-muted-foreground">
                          {t("settings.backup.mergeDesc", "Keep current entries and add any missing configurations from backup.")}
                        </p>
                      </div>
                    </label>

                    <label className="flex items-start gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="radio"
                        name="importMode"
                        value="clean_replace"
                        checked={importMode === "clean_replace"}
                        onChange={() => setImportMode("clean_replace")}
                        className="mt-0.5 accent-foreground cursor-pointer"
                      />
                      <div>
                        <span className="font-medium text-foreground">
                          {t("settings.backup.replaceTitle", "Clean Replace")}
                        </span>
                        <p className="text-[11px] text-muted-foreground">
                          {t("settings.backup.replaceDesc", "Replace existing records with backup data completely.")}
                        </p>
                      </div>
                    </label>
                  </div>
                </div>

                {/* Footer actions */}
                <div className="flex justify-end gap-2.5 pt-3 border-t border-border">
                  <button
                    type="button"
                    onClick={() => setPreviewOpen(false)}
                    className="rounded-lg px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-muted transition"
                  >
                    {t("actions.cancel", "Cancel")}
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmImport}
                    disabled={
                      importing ||
                      (!includeRepos &&
                        !includeIdentities &&
                        !includeAccounts &&
                        !includeAi &&
                        !includeSftp &&
                        !includePrefs)
                    }
                    className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 transition shadow-sm"
                  >
                    {importing ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {importing
                        ? t("settings.backup.importing", "Restoring…")
                        : t("settings.backup.confirmBtn", "Restore Selected")}
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
