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
} from "lucide-react";
import { save as saveDialog, open as openDialog } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { useRepoStore } from "@/features/repos/store";
import { useGitIdentityStore } from "@/features/identities/store";
import { useThemeStore } from "@/app/theme";

export function BackupSettingsSection() {
  const { t, i18n } = useTranslation();
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [backupContent, setBackupContent] = useState<string | null>(null);
  const [summary, setSummary] = useState<ipc.BackupSummary | null>(null);

  // Import options
  const [importMode, setImportMode] = useState<ipc.ImportMode>("merge");
  const [includeRepos, setIncludeRepos] = useState(true);
  const [includeIdentities, setIncludeIdentities] = useState(true);
  const [includeAi, setIncludeAi] = useState(true);
  const [includePrefs, setIncludePrefs] = useState(true);

  // Handler for Export
  async function handleExport() {
    try {
      const nowStr = new Date().toISOString().split("T")[0];
      const defaultFileName = `gitpilot-backup-${nowStr}.json`;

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
        browseUninitialized: localStorage.getItem("gitpilot.uninitialized.browseFiles"),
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

      await ipc.backup.saveToFile(filePath, preferences);
      notify.success(t("settings.backup.exportSuccess", "Configuration exported successfully!"));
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

  // Handler for confirming Import
  async function handleConfirmImport() {
    if (!backupContent) return;

    try {
      setImporting(true);
      const report = await ipc.backup.import(backupContent, importMode, {
        include_repos: includeRepos,
        include_identities: includeIdentities,
        include_ai: includeAi,
        include_preferences: includePrefs,
      });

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
        if (p.browseUninitialized !== undefined) {
          localStorage.setItem("gitpilot.uninitialized.browseFiles", String(p.browseUninitialized));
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
      ]);

      notify.success(
        t(
          "settings.backup.importSuccess",
          "Restored {{repos}} repos, {{ids}} identities, {{ai}} AI configs!",
          {
            repos: report.repos_imported,
            ids: report.identities_imported,
            ai: report.ai_settings_imported,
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
      <div className="rounded-lg border border-border/80 bg-card p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-primary" />
            <span className="text-sm font-medium text-foreground">
              {t("settings.backup.title", "Backup & Restore")}
            </span>
          </div>
          <span className="text-[11px] text-muted-foreground">JSON v1</span>
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          {t(
            "settings.backup.desc",
            "Export all your repositories, git identities, AI configurations, and UI settings to a single file, or restore them onto this device.",
          )}
        </p>

        <div className="grid grid-cols-2 gap-2 pt-1">
          {/* Export Button */}
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting}
            className="flex items-center justify-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs font-medium hover:bg-muted transition disabled:opacity-50"
          >
            {exporting ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5 text-primary" />
            )}
            <span>
              {exporting
                ? t("settings.backup.exporting", "Exporting…")
                : t("settings.backup.exportBtn", "Export Backup")}
            </span>
          </button>

          {/* Import Button */}
          <button
            type="button"
            onClick={handleSelectFile}
            className="flex items-center justify-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs font-medium hover:bg-muted transition"
          >
            <Upload className="h-3.5 w-3.5 text-emerald-500" />
            <span>{t("settings.backup.importBtn", "Restore Backup…")}</span>
          </button>
        </div>
      </div>

      {/* Import Preview Modal */}
      {previewOpen && summary && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4">
          <div
            className="w-[460px] max-w-full rounded-xl border border-border bg-background p-5 shadow-2xl space-y-4 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-border">
              <div className="flex items-center gap-2">
                <FileJson className="h-5 w-5 text-emerald-500" />
                <h3 className="font-semibold text-sm">
                  {t("settings.backup.previewTitle", "Restore Data from Backup")}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="rounded p-1 text-muted-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Summary details */}
            <div className="rounded-lg bg-muted/50 p-3 space-y-2 text-xs">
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
            </div>

            {/* Selectable Categories */}
            <div className="space-y-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t("settings.backup.selectItems", "Select data to restore:")}
              </span>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <label className="flex items-center gap-2 rounded border border-border p-2 bg-card cursor-pointer hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={includeRepos}
                    onChange={(e) => setIncludeRepos(e.target.checked)}
                    className="rounded text-primary"
                  />
                  <FolderArchive className="h-3.5 w-3.5 text-blue-500" />
                  <span>
                    {t("settings.backup.repos", "Repos")} ({summary.repos_count})
                  </span>
                </label>

                <label className="flex items-center gap-2 rounded border border-border p-2 bg-card cursor-pointer hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={includeIdentities}
                    onChange={(e) => setIncludeIdentities(e.target.checked)}
                    className="rounded text-primary"
                  />
                  <UserCheck className="h-3.5 w-3.5 text-purple-500" />
                  <span>
                    {t("settings.backup.identities", "Identities")} ({summary.identities_count})
                  </span>
                </label>

                <label className="flex items-center gap-2 rounded border border-border p-2 bg-card cursor-pointer hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={includeAi}
                    onChange={(e) => setIncludeAi(e.target.checked)}
                    className="rounded text-primary"
                  />
                  <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                  <span>
                    {t("settings.backup.ai", "AI Settings")} ({summary.ai_settings_count})
                  </span>
                </label>

                <label className="flex items-center gap-2 rounded border border-border p-2 bg-card cursor-pointer hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={includePrefs}
                    onChange={(e) => setIncludePrefs(e.target.checked)}
                    className="rounded text-primary"
                  />
                  <Palette className="h-3.5 w-3.5 text-pink-500" />
                  <span>{t("settings.backup.uiPrefs", "UI & Theme")}</span>
                </label>
              </div>
            </div>

            {/* Mode selection: Merge vs Clean Replace */}
            <div className="space-y-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t("settings.backup.modeLabel", "Conflict resolution mode:")}
              </span>

              <div className="space-y-1.5 text-xs">
                <label className="flex items-start gap-2 rounded border border-border p-2 bg-card cursor-pointer hover:bg-muted/40">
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
                      {t("settings.backup.mergeTitle", "Merge (Recommended)")}
                    </span>
                    <p className="text-[11px] text-muted-foreground">
                      {t(
                        "settings.backup.mergeDesc",
                        "Keep current entries and add any missing configurations from backup.",
                      )}
                    </p>
                  </div>
                </label>

                <label className="flex items-start gap-2 rounded border border-border p-2 bg-card cursor-pointer hover:bg-muted/40">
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
                      {t("settings.backup.replaceTitle", "Clean Replace")}
                    </span>
                    <p className="text-[11px] text-muted-foreground">
                      {t(
                        "settings.backup.replaceDesc",
                        "Replace existing records with backup data completely.",
                      )}
                    </p>
                  </div>
                </label>
              </div>
            </div>

            {/* Footer actions */}
            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="rounded px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted transition"
              >
                {t("actions.cancel", "Cancel")}
              </button>
              <button
                type="button"
                onClick={handleConfirmImport}
                disabled={
                  importing ||
                  (!includeRepos && !includeIdentities && !includeAi && !includePrefs)
                }
                className="flex items-center gap-1.5 rounded bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 transition"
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
          </div>
        </div>
      )}
    </>
  );
}
