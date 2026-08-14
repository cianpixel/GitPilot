import { useEffect, useState, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import {
  Settings,
  Sun,
  Moon,
  Monitor,
  Github,
  Search,
  Upload,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { Toaster } from "sonner";
import { RepoSidebar } from "@/features/repos/RepoSidebar";
import { RepoToolbar } from "@/features/repos/RepoToolbar";
import { ChangesPane } from "@/features/repos/ChangesPane";
import { HistoryPane } from "@/features/repos/HistoryPane";
import { DiffPane } from "@/features/repos/DiffPane";
import { ResizeHandle } from "@/components/ResizeHandle";
import { useRepoStore } from "@/features/repos/store";
import { useAccountStore, useAccountForRepo } from "@/features/accounts/store";
import { AccountSwitcher } from "@/features/accounts/AccountSwitcher";
import { SettingsDialog } from "@/features/settings/SettingsDialog";
import { ShareDialog } from "@/features/repos/ShareDialog";
import { CommandPalette } from "@/app/CommandPalette";
import { ConfirmModal } from "@/features/confirm/ConfirmModal";
import { useShortcuts } from "@/app/useShortcuts";
import { useSettingsStore } from "@/app/settings";
import { useThemeStore } from "@/app/theme";
import { usePaletteStore } from "@/app/palette";
import { useCommandBridge } from "@/app/useCommandBridge";
import i18n from "@/lib/i18n";
import type { DiffTarget } from "@/lib/ipc";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";

export default function App() {
  const { t } = useTranslation();
  const tr = t; // alias for use in callbacks
  useShortcuts();
  useCommandBridge();
  const { repos, activeRepoId, loadRepos } = useRepoStore();
  // Header reflects the account used by the *active* repo:
  // per-repo pin takes priority, then the global default. This keeps the
  // header in lock-step with what the toolbar will actually send to git.
  const globalAccount = useAccountStore((s) => s.globalCurrent);
  const accountForActive = useAccountForRepo(activeRepoId);
  const current = accountForActive ?? globalAccount;
  const { load: loadAccounts } = useAccountStore();
  const settingsOpen = useSettingsStore((s) => s.open);
  const setSettingsOpen = useSettingsStore((s) => s.setOpen);
  const themeMode = useThemeStore((s) => s.mode);
  const isDark =
    themeMode === "dark" ||
    (themeMode === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  const setTheme = useThemeStore((s) => s.set);
  const setPaletteOpen = usePaletteStore((s) => s.setOpen);
  const [refreshKey, setRefreshKey] = useState(0);
  const [lastCommittedSha, setLastCommittedSha] = useState<string | null>(null);
  const [diffTarget, setDiffTarget] = useState<DiffTarget>("working_tree_vs_index");
  const [focusFile, setFocusFile] = useState<string | null>(null);
  const [isGitRepo, setIsGitRepo] = useState(false);
  const [probedRepoId, setProbedRepoId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [pendingSharePath, setPendingSharePath] = useState<string | null>(null);

  // Pane width states (with localStorage persistence)
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = localStorage.getItem("gitpilot.layout.sidebarWidth");
    return saved ? Math.max(180, Math.min(450, Number(saved))) : 240;
  });
  const [changesWidth, setChangesWidth] = useState(() => {
    const saved = localStorage.getItem("gitpilot.layout.changesWidth");
    return saved ? Math.max(220, Math.min(550, Number(saved))) : 300;
  });
  const [historyWidth, setHistoryWidth] = useState(() => {
    const saved = localStorage.getItem("gitpilot.layout.historyWidth");
    return saved ? Math.max(240, Math.min(600, Number(saved))) : 340;
  });

  useEffect(() => {
    localStorage.setItem("gitpilot.layout.sidebarWidth", String(sidebarWidth));
  }, [sidebarWidth]);
  useEffect(() => {
    localStorage.setItem("gitpilot.layout.changesWidth", String(changesWidth));
  }, [changesWidth]);
  useEffect(() => {
    localStorage.setItem("gitpilot.layout.historyWidth", String(historyWidth));
  }, [historyWidth]);

  // Track which repo we've validated so `isGitRepo` only counts for the
  // *current* repo. A bare reset of `isGitRepo` on `activeRepoId` change
  // is not enough — child effects run with the stale "true" from the
  // previous render and fire backend calls (branches.list, commitLog,
  // …) against a folder that hasn't been validated yet, producing
  // spurious "could not find repository" toasts on every repo switch.
  // By deriving `isRepoReady` from the *probed* repoId we get a single
  // source of truth: any child using `isRepoReady` is implicitly
  // guarded against the wrong repo, even on the very first render
  // after a switch.
  const isRepoReady = probedRepoId === activeRepoId && isGitRepo;

  useEffect(() => {
    loadRepos();
    loadAccounts();
  }, [loadRepos, loadAccounts]);

  // Listen for Tauri native file drop events (supports multi-folder drag-and-drop)
  useEffect(() => {
    const unlisten = listen<{ paths: string[] }>("tauri://drag-drop", async (event) => {
      const { paths } = event.payload;
      if (!paths || paths.length === 0) return;

      let addedCount = 0;
      let errorCount = 0;
      let lastError: unknown = null;

      for (const p of paths) {
        try {
          await ipc.repos.add(p);
          addedCount++;
        } catch (err) {
          errorCount++;
          lastError = err;
        }
      }

      if (addedCount > 0) {
        if (addedCount === 1) {
          notify.success(t("toast.repoAdded", "Repository added"));
        } else {
          notify.success(
            t("toast.multipleReposAdded", "Added {{count}} repositories", {
              count: addedCount,
            }),
          );
        }
        await loadRepos();
      }

      if (errorCount > 0) {
        if (addedCount === 0) {
          notify.error(notify.humanize(notify.fromError(lastError)));
        } else {
          notify.warning(
            t(
              "toast.someReposFailed",
              "{{count}} folders could not be added (already added or invalid path)",
              { count: errorCount },
            ),
          );
        }
      }
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [loadRepos, t]);

  const activeRepo = repos.find((r) => r.id === activeRepoId);

  // Reset per-repo derived state whenever the active repo changes. The
  // `probedRepoId` reset is what flips `isRepoReady` to false on the
  // very first render after a switch — preventing the toolbar/diff/
  // history panes from racing against ChangesPane's async `isRepo`
  // probe and firing backend calls against the wrong folder.
  useEffect(() => {
    setLastCommittedSha(null);
    setFocusFile(null);
    setProbedRepoId(null);
  }, [activeRepoId]);

  const cycleTheme = () => {
    const next =
      themeMode === "light" ? "dark" : themeMode === "dark" ? "system" : "light";
    setTheme(next);
  };

  const ThemeIcon =
    themeMode === "dark" ? Moon : themeMode === "light" ? Sun : Monitor;

  // Note: Tauri native drag-drop is handled via listen("tauri://drag-drop") in useEffect above.
  // The browser onDrop is kept for visual feedback (dragOver state).
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer.types.includes("Files")) {
      setDragOver(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setDragOver(false);
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    // Path is received via Tauri native event listener (tauri://drag-drop)
  }, []);

  return (
    <div
      className="flex h-screen flex-col bg-background text-foreground"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag & drop overlay */}
      <AnimatePresence>
        {dragOver && (
          <motion.div
            className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-background/90 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div className="flex flex-col items-center gap-4 rounded-2xl border-2 border-dashed border-primary p-12 text-center">
              <Upload className="size-12 text-primary" />
              <div>
                <p className="text-lg font-semibold">
                  {tr("drop.title", "Drop folders to add repositories")}
                </p>
                <p className="text-sm text-muted-foreground">
                  {tr("drop.hint", "Release to add folder(s) as Git repositories")}
                </p>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Top bar - Global actions only */}
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b bg-card/40 px-4">
        {/* Left: Logo */}
        <div className="flex items-center gap-3">
          <span className="font-semibold tracking-tight">{t("app.name")}</span>
          <span className="hidden text-xs text-muted-foreground sm:inline">
            {t("app.tagline")}
          </span>
        </div>

        {/* Right: Actions */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => setPaletteOpen(true)}
            className="inline-flex items-center gap-2 rounded-md border bg-background px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            title="Command Palette (⌘/Ctrl+K)"
          >
            <Search className="size-3.5" />
            <span className="hidden sm:inline">
              {t("palette.search", "Search")}
            </span>
            <kbd className="rounded bg-muted px-1 font-mono text-[10px]">
              ⌘K
            </kbd>
          </button>
          <select
            value={i18n.language.startsWith("vi") ? "vi" : "en"}
            onChange={(e) => {
              const lng = e.target.value;
              i18n.changeLanguage(lng);
              localStorage.setItem("gitpilot.lang", lng);
            }}
            aria-label={t("settings.language", "Language")}
            className="rounded-md border bg-background px-1.5 py-1 text-xs hover:bg-accent"
          >
            <option value="en">EN</option>
            <option value="vi">VI</option>
          </select>
          <button
            onClick={cycleTheme}
            className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            title={t("settings.appearance.theme", "Theme")}
            aria-label="Toggle theme"
          >
            <ThemeIcon className="size-4" />
          </button>
          <button
            onClick={() => useAccountStore.getState().setSwitcherOpen(true)}
            className="inline-flex items-center gap-2 rounded-md border bg-card px-2.5 py-1 text-sm transition-colors hover:bg-accent"
            title={t("accounts.shortcutHint")}
          >
            {current ? (
              <>
                {current.provider === "github" ? (
                  <Github className="size-3.5 text-provider-github" />
                ) : (
                  <Search className="size-3.5 text-provider-gitlab" />
                )}
                <span className="max-w-[12rem] truncate">
                  {current.display_name}
                </span>
              </>
            ) : (
              <span className="text-muted-foreground">
                {t("empty.noAccounts")}
              </span>
            )}
          </button>
          <button
            className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={() => setSettingsOpen(true)}
            title={t("settings.title", "Settings")}
            aria-label="Open settings"
          >
            <Settings className="size-4" />
          </button>
        </div>
      </header>

      {/* Main resizable layout */}
      <div className="flex min-h-0 flex-1">
        <div style={{ width: sidebarWidth }} className="flex h-full min-h-0 shrink-0">
          <RepoSidebar
            onAddRepo={() => setRefreshKey((k) => k + 1)}
            onRepoMutated={() => setRefreshKey((k) => k + 1)}
          />
        </div>

        <ResizeHandle
          onResize={(deltaX) => {
            setSidebarWidth((w) => Math.max(180, Math.min(450, w + deltaX)));
          }}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Git operations toolbar */}
          <RepoToolbar
            refreshKey={refreshKey}
            onRefresh={() => setRefreshKey((k) => k + 1)}
            isRepoReady={isRepoReady}
          />
          {/* Three workspace panes */}
          <div className="flex min-h-0 flex-1 w-full">
            <div style={{ width: changesWidth }} className="flex h-full min-h-0 shrink-0">
              <ChangesPane
                refreshKey={refreshKey}
                onDiffTargetChange={setDiffTarget}
                onFileSelect={setFocusFile}
                onRefresh={() => setRefreshKey((k) => k + 1)}
                onGitRepoStatusChange={(isRepo) => {
                  setIsGitRepo(isRepo);
                  if (activeRepoId) setProbedRepoId(activeRepoId);
                }}
                onCommitted={(sha) => {
                  setRefreshKey((k) => k + 1);
                  setLastCommittedSha(sha);
                  setFocusFile(null);
                }}
              />
            </div>

            <ResizeHandle
              onResize={(deltaX) => {
                setChangesWidth((w) => Math.max(220, Math.min(550, w + deltaX)));
              }}
            />

            <div className="flex-1 min-w-[280px] flex flex-col min-h-0 h-full">
              <DiffPane
                repoPath={activeRepo?.path ?? ""}
                refreshKey={refreshKey}
                target={diffTarget}
                focusPath={focusFile}
                isRepoReady={isRepoReady}
              />
            </div>

            <ResizeHandle
              onResize={(deltaX) => {
                setHistoryWidth((w) => Math.max(240, Math.min(600, w - deltaX)));
              }}
            />

            <div style={{ width: historyWidth }} className="flex h-full min-h-0 shrink-0">
              <HistoryPane
                activeRepoId={activeRepoId}
                refreshKey={refreshKey}
                highlightSha={lastCommittedSha}
                onMutated={() => setRefreshKey((k) => k + 1)}
                isRepoReady={isRepoReady}
              />
            </div>
          </div>
        </div>
      </div>

      <AccountSwitcher />
      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
      <ShareDialog
        open={shareOpen}
        onClose={() => {
          setShareOpen(false);
          setPendingSharePath(null);
        }}
        repoPath={activeRepo?.path ?? ""}
        initialRepoPath={pendingSharePath ?? undefined}
        onPushed={() => setRefreshKey((k) => k + 1)}
      />
      <CommandPalette />
      <ConfirmModal />
      <Toaster
        position="bottom-right"
        theme={isDark ? "dark" : "light"}
        richColors
        closeButton
        duration={5000}
      />
    </div>
  );
}
