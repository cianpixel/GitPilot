import { useState } from "react";
import {
  Download,
  Upload,
  Database,
  FileJson,
  CheckCircle2,
  FolderArchive,
  Sparkles,
  UserCheck,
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
  Key,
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

export function BackupSettingsSection() {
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
          "Vui lòng nhập mật khẩu để mã hóa bản sao lưu hoặc tắt tùy chọn mã hóa.",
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

      // Collect UI preferences from localStorage
      const preferences: Record<string, unknown> = {
        theme: localStorage.getItem("gitpilot.theme") || "system",
        lang: localStorage.getItem("gitpilot.lang") || "en",
        changesViewMode: localStorage.getItem("gitpilot.changes.viewMode") || "list",
        reposOrder: localStorage.getItem("gitpilot.repos.order"),
        layout: {
          sidebarWidth: localStorage.getItem("gitpilot.layout.sidebarWidth"),
          changesWidth: localStorage.getItem("gitpilot.layout.changesWidth"),
          historyWidth: localStorage.getItem("gitpilot.layout.historyWidth"),
          historyPlacement: localStorage.getItem("gitpilot.history.placement"),
          historyBottomSpan: localStorage.getItem("gitpilot.history.bottomSpan"),
          historyHeight: localStorage.getItem("gitpilot.history.height"),
          historyCollapsed: localStorage.getItem("gitpilot.history.collapsed"),
        },
        history: {
          allRefs: localStorage.getItem("gitpilot.history.allRefs"),
          descCollapsed: localStorage.getItem("gitpilot.commitDetail.descCollapsed"),
        },
        diff: {
          sideBySide: localStorage.getItem("gitpilot.diff.sideBySide"),
          ignoreWhitespace: localStorage.getItem("gitpilot.diff.ignoreWhitespace"),
          wordWrap: localStorage.getItem("gitpilot.diff.wordWrap"),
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
              "Bản sao lưu đã được mã hóa AES-256 (bao gồm Key AI, Token Git & Mật khẩu SFTP) và xuất thành công!",
            )
          : includeSecrets
            ? t(
                "settings.backup.exportPlainSecretsSuccess",
                "Đã xuất bản sao lưu kèm Key AI & Mật khẩu thành công!",
              )
            : t("settings.backup.exportSuccess", "Configuration exported successfully!"),
      );
    } catch (e) {
      notify.error(
        notify.humanize(notify.fromError(e)) ||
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
        notify.humanize(notify.fromError(e)) ||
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
      const err = notify.humanize(notify.fromError(e));
      setUnlockError(err || "Mật khẩu không chính xác hoặc dữ liệu bị lỗi.");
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
          lang?: string;
          changesViewMode?: "list" | "tree";
          browseUninitialized?: string | boolean;
          reposOrder?: string;
          layout?: {
            sidebarWidth?: string;
            changesWidth?: string;
            historyWidth?: string;
            historyPlacement?: "right" | "bottom";
            historyBottomSpan?: "right_of_changes" | "full_width";
            historyHeight?: string;
            historyCollapsed?: string;
          };
          history?: {
            allRefs?: string;
            descCollapsed?: string;
          };
          diff?: {
            sideBySide?: string;
            ignoreWhitespace?: string;
            wordWrap?: string;
          };
        }
        const p = report.preferences as PreferencesShape;
        if (p.theme) {
          useThemeStore.getState().set(p.theme);
        }
        if (p.lang) {
          i18n.changeLanguage(p.lang);
          localStorage.setItem("gitpilot.lang", p.lang);
        }
        if (p.changesViewMode) {
          localStorage.setItem("gitpilot.changes.viewMode", p.changesViewMode);
        }
        if (p.reposOrder) {
          localStorage.setItem("gitpilot.repos.order", p.reposOrder);
        }
        if (p.layout) {
          if (p.layout.sidebarWidth)
            localStorage.setItem("gitpilot.layout.sidebarWidth", p.layout.sidebarWidth);
          if (p.layout.changesWidth)
            localStorage.setItem("gitpilot.layout.changesWidth", p.layout.changesWidth);
          if (p.layout.historyWidth)
            localStorage.setItem("gitpilot.layout.historyWidth", p.layout.historyWidth);
          if (p.layout.historyPlacement)
            localStorage.setItem("gitpilot.history.placement", p.layout.historyPlacement);
          if (p.layout.historyBottomSpan)
            localStorage.setItem("gitpilot.history.bottomSpan", p.layout.historyBottomSpan);
          if (p.layout.historyHeight)
            localStorage.setItem("gitpilot.history.height", p.layout.historyHeight);
          if (p.layout.historyCollapsed)
            localStorage.setItem("gitpilot.history.collapsed", p.layout.historyCollapsed);
        }
        if (p.history) {
          if (p.history.allRefs)
            localStorage.setItem("gitpilot.history.allRefs", p.history.allRefs);
          if (p.history.descCollapsed)
            localStorage.setItem("gitpilot.commitDetail.descCollapsed", p.history.descCollapsed);
        }
        if (p.diff) {
          if (p.diff.sideBySide)
            localStorage.setItem("gitpilot.diff.sideBySide", p.diff.sideBySide);
          if (p.diff.ignoreWhitespace)
            localStorage.setItem("gitpilot.diff.ignoreWhitespace", p.diff.ignoreWhitespace);
          if (p.diff.wordWrap)
            localStorage.setItem("gitpilot.diff.wordWrap", p.diff.wordWrap);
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
      }

      const secretsMsg = report.secrets_restored
        ? ` (${report.secrets_restored} khóa bí mật đã nạp vào OS Keyring)`
        : "";

      notify.success(
        t(
          "settings.backup.importSuccess",
          "Đã khôi phục thành công: {{repos}} repos, {{ids}} danh tính, {{acc}} tài khoản Git, {{ai}} cấu hình AI, {{sftp}} SFTP!{{secrets}}",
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
        notify.humanize(notify.fromError(e)) ||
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
              <Database className="h-4 w-4" />
            </div>
            <div>
              <span className="text-sm font-semibold text-foreground">
                {t("settings.backup.title", "Backup & Restore")}
              </span>
              <p className="text-[11px] text-muted-foreground">
                {t(
                  "settings.backup.subtitle",
                  "Sao lưu và phục hồi dữ liệu, cấu hình & khóa bảo mật",
                )}
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-[10px] font-medium text-muted-foreground border border-border/50">
            <ShieldCheck className="h-3 w-3 text-emerald-500" />
            OS Keyring Integration
          </span>
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          {t(
            "settings.backup.desc",
            "Xuất toàn bộ kho lưu trữ, danh tính tác giả, tài khoản Git, cấu hình AI, SFTP và cài đặt giao diện ra file sao lưu duy nhất để chuyển sang máy khác.",
          )}
        </p>

        {/* Export Options Box */}
        <div className="rounded-lg border border-border/80 bg-muted/30 p-3.5 space-y-3">
          {/* Option 1: Include Secrets from OS Keyring */}
          <label className="flex items-center justify-between cursor-pointer select-none">
            <div className="flex items-center gap-2">
              <Key className="h-4 w-4 text-amber-500" />
              <div>
                <span className="text-xs font-semibold text-foreground">
                  {t(
                    "settings.backup.includeSecrets",
                    "Xuất kèm Mật khẩu & Khóa bí mật (Key AI, Token Git PAT, Passwords SFTP)",
                  )}
                </span>
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    "settings.backup.includeSecretsDesc",
                    "Đọc khóa từ OS Keyring để lưu vào backup giúp bạn không cần cấu hình lại khi chuyển máy.",
                  )}
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              checked={includeSecrets}
              onChange={(e) => setIncludeSecrets(e.target.checked)}
              className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
            />
          </label>

          {/* Option 2: Protect with Password (AES-256) */}
          {includeSecrets && (
            <div className="pt-2.5 border-t border-border/60 space-y-2.5">
              <label className="flex items-center justify-between cursor-pointer select-none">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-primary" />
                  <div>
                    <span className="text-xs font-medium text-foreground">
                      {t(
                        "settings.backup.encryptWithPassword",
                        "Mã hóa file sao lưu bằng Mật khẩu (Khuyên dùng)",
                      )}
                    </span>
                    <p className="text-[11px] text-muted-foreground">
                      Mã hóa chuẩn AES-256-GCM để bảo vệ toàn bộ API Key và Mật khẩu trong file.
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={enablePassword}
                  onChange={(e) => setEnablePassword(e.target.checked)}
                  className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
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
                        "Nhập mật khẩu để mã hóa file sao lưu…",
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
                    <Lock className="h-3 w-3 text-emerald-500 shrink-0" />
                    <span>
                      Bản sao lưu sẽ được mã hóa an toàn. Hãy nhớ mật khẩu này để giải mã khi Restore.
                    </span>
                  </p>
                </div>
              ) : (
                /* Plaintext Warning if Secrets Included without Password */
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 flex items-start gap-2 text-[11px] text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">Cảnh báo bảo mật:</span> File JSON xuất ra sẽ chứa API Key, Token Git và Mật khẩu SFTP dưới dạng <strong>văn bản rõ (plaintext)</strong>. Hãy lưu trữ file ở nơi an toàn và không chia sẻ file công khai!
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
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5 text-primary" />
            )}
            <span>
              {exporting
                ? t("settings.backup.exporting", "Đang xuất…")
                : enablePassword
                  ? t("settings.backup.exportEncryptedBtn", "Xuất file đã mã hóa (🔐)")
                  : includeSecrets
                    ? t("settings.backup.exportPlainSecretsBtn", "Xuất file sao lưu kèm Keys (.json)")
                    : t("settings.backup.exportBtn", "Xuất file cấu hình (.json)")}
            </span>
          </button>

          {/* Import Button */}
          <button
            type="button"
            onClick={handleSelectFile}
            className="flex items-center justify-center gap-2 rounded-lg border border-border bg-background px-4 py-2.5 text-xs font-medium hover:bg-muted/70 transition shadow-sm"
          >
            <Upload className="h-3.5 w-3.5 text-emerald-500" />
            <span>{t("settings.backup.importBtn", "Khôi phục từ file…")}</span>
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
                    {t("settings.backup.previewTitle", "Phục hồi dữ liệu từ Bản sao lưu")}
                  </h3>
                  <span className="text-[11px] text-muted-foreground">
                    {summary.is_encrypted ? "Bản sao lưu có mã hóa (AES-256)" : "Bản sao lưu định dạng JSON"}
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
                      "Bản sao lưu này được bảo vệ bằng mật khẩu",
                    )}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "settings.backup.passwordPrompt",
                    "Vui lòng nhập mật khẩu bạn đã đặt khi xuất file để giải mã và xem chi tiết nội dung:",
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
                      placeholder="Nhập mật khẩu giải mã…"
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
                    <span>Giải mã</span>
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
                    <span>{t("settings.backup.exportedAt", "Ngày xuất bản sao lưu")}:</span>
                    <span className="font-medium text-foreground">
                      {new Date(summary.exported_at).toLocaleString()}
                    </span>
                  </div>
                  {summary.app_version && (
                    <div className="text-muted-foreground flex justify-between">
                      <span>{t("settings.backup.appVersion", "Phiên bản App")}:</span>
                      <span className="font-medium text-foreground">{summary.app_version}</span>
                    </div>
                  )}
                  {summary.contains_secrets && (
                    <div className="text-emerald-500 font-medium flex items-center justify-between pt-1 border-t border-border/40">
                      <span className="flex items-center gap-1.5">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        Khóa bí mật được bao gồm:
                      </span>
                      <span className="text-[11px] bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                        Bao gồm Key AI, Token PAT & Mật khẩu SFTP 🔐
                      </span>
                    </div>
                  )}
                </div>

                {/* Selectable Categories */}
                <div className="space-y-2">
                  <span className="text-xs font-semibold text-muted-foreground">
                    {t("settings.backup.selectItems", "Chọn dữ liệu bạn muốn khôi phục:")}
                  </span>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includeRepos}
                        onChange={(e) => setIncludeRepos(e.target.checked)}
                        className="rounded border-border text-primary"
                      />
                      <FolderArchive className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                      <span className="truncate">
                        {t("settings.backup.repos", "Repos")} ({summary.repos_count})
                      </span>
                    </label>

                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includeIdentities}
                        onChange={(e) => setIncludeIdentities(e.target.checked)}
                        className="rounded border-border text-primary"
                      />
                      <UserCheck className="h-3.5 w-3.5 text-purple-500 shrink-0" />
                      <span className="truncate">
                        {t("settings.backup.identities", "Tác giả Git")} ({summary.identities_count})
                      </span>
                    </label>

                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includeAccounts}
                        onChange={(e) => setIncludeAccounts(e.target.checked)}
                        className="rounded border-border text-primary"
                      />
                      <Users className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                      <span className="truncate">
                        Tài khoản Git ({summary.accounts_count ?? 0})
                      </span>
                    </label>

                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includeAi}
                        onChange={(e) => setIncludeAi(e.target.checked)}
                        className="rounded border-border text-primary"
                      />
                      <Sparkles className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                      <span className="truncate">
                        {t("settings.backup.ai", "AI Configs")} ({summary.ai_settings_count})
                      </span>
                    </label>

                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includeSftp}
                        onChange={(e) => setIncludeSftp(e.target.checked)}
                        className="rounded border-border text-primary"
                      />
                      <Database className="h-3.5 w-3.5 text-cyan-500 shrink-0" />
                      <span className="truncate">
                        SFTP ({summary.sftp_servers_count ?? 0})
                      </span>
                    </label>

                    <label className="flex items-center gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="checkbox"
                        checked={includePrefs}
                        onChange={(e) => setIncludePrefs(e.target.checked)}
                        className="rounded border-border text-primary"
                      />
                      <Palette className="h-3.5 w-3.5 text-pink-500 shrink-0" />
                      <span className="truncate">{t("settings.backup.uiPrefs", "Giao diện")}</span>
                    </label>
                  </div>
                </div>

                {/* Mode selection: Merge vs Clean Replace */}
                <div className="space-y-2">
                  <span className="text-xs font-semibold text-muted-foreground">
                    {t("settings.backup.modeLabel", "Phương thức hợp nhất dữ liệu:")}
                  </span>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <label className="flex items-start gap-2 rounded-lg border border-border p-2.5 bg-card cursor-pointer hover:bg-muted/40 transition">
                      <input
                        type="radio"
                        name="importMode"
                        value="merge"
                        checked={importMode === "merge"}
                        onChange={() => setImportMode("merge")}
                        className="mt-0.5 text-primary"
                      />
                      <div>
                        <span className="font-medium text-foreground">
                          {t("settings.backup.mergeTitle", "Hợp nhất (Merge)")}
                        </span>
                        <p className="text-[11px] text-muted-foreground">
                          Giữ cấu hình hiện tại và thêm mới các mục từ bản sao lưu.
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
                        className="mt-0.5 text-primary"
                      />
                      <div>
                        <span className="font-medium text-foreground">
                          {t("settings.backup.replaceTitle", "Ghi đè (Replace)")}
                        </span>
                        <p className="text-[11px] text-muted-foreground">
                          Xóa các mục cũ của module đã chọn và thay thế hoàn toàn.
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
                    {t("actions.cancel", "Hủy")}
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
                        ? t("settings.backup.importing", "Đang khôi phục…")
                        : t("settings.backup.confirmBtn", "Khôi phục dữ liệu đã chọn")}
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
