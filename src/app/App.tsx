import { useEffect, useState, useCallback, useRef } from "react";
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
  AlertTriangle,
  ExternalLink,
  X,
  FolderTree,
  GitBranch,
  Server,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { Toaster } from "sonner";
import { RepoSidebar } from "@/features/repos/RepoSidebar";
import { RepoToolbar } from "@/features/repos/RepoToolbar";
import { ChangesPane } from "@/features/repos/ChangesPane";
import { HistoryPane } from "@/features/repos/HistoryPane";
import { DiffPane, type CommitDiffContext } from "@/features/repos/DiffPane";
import { ExplorerPane } from "@/features/editor/ExplorerPane";
import { EditorPane } from "@/features/editor/EditorPane";
import { SftpPane } from "@/features/sftp/SftpPane";
import { useEditorStore } from "@/features/editor/store";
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
import { cn } from "@/lib/utils";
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
  const lastActionRefreshTimeRef = useRef(0);

  const triggerRefresh = useCallback(() => {
    lastActionRefreshTimeRef.current = Date.now();
    setRefreshKey((k) => k + 1);
  }, []);
  const [lastCommittedSha, setLastCommittedSha] = useState<string | null>(null);
  const [diffTarget, setDiffTarget] = useState<DiffTarget>("working_tree_vs_index");
  const [focusFile, setFocusFile] = useState<string | null>(null);
  const [commitDiffContext, setCommitDiffContext] = useState<CommitDiffContext | null>(null);
  const [isGitRepo, setIsGitRepo] = useState(false);
  const [probedRepoId, setProbedRepoId] = useState<string | null>(null);
  
  // Editor and Explorer State
  const viewMode = useEditorStore((s) => s.viewMode);
  const setViewMode = useEditorStore((s) => s.setViewMode);
  const openFile = useEditorStore((s) => s.openFile);

  const [dragOver, setDragOver] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [pendingSharePath, setPendingSharePath] = useState<string | null>(null);
  const [hasGitCli, setHasGitCli] = useState<boolean | null>(null);
  const [gitCliDismissed, setGitCliDismissed] = useState(() => {
    return sessionStorage.getItem("gitpilot.gitCliDismissed") === "true";
  });

  useEffect(() => {
    ipc.repos.isGitCliAvailable().then((available) => {
      setHasGitCli(available);
    }).catch(() => {
      setHasGitCli(false);
    });
  }, []);

  // Pane layout states (with localStorage persistence)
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
  const [historyPlacement, setHistoryPlacement] = useState<"right" | "bottom">(() => {
    const saved = localStorage.getItem("gitpilot.history.placement");
    return saved === "right" || saved === "bottom" ? saved : "bottom";
  });
  const [historyBottomSpan, setHistoryBottomSpan] = useState<"right_of_changes" | "full_width">(() => {
    const saved = localStorage.getItem("gitpilot.history.bottomSpan");
    return saved === "full_width" ? "full_width" : "right_of_changes";
  });
  const [historyHeight, setHistoryHeight] = useState(() => {
    const saved = localStorage.getItem("gitpilot.history.height");
    return saved ? Math.max(140, Math.min(650, Number(saved))) : 260;
  });
  const [historyCollapsed, setHistoryCollapsed] = useState(() => {
    return localStorage.getItem("gitpilot.history.collapsed") === "true";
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
  useEffect(() => {
    localStorage.setItem("gitpilot.history.placement", historyPlacement);
  }, [historyPlacement]);
  useEffect(() => {
    localStorage.setItem("gitpilot.history.bottomSpan", historyBottomSpan);
  }, [historyBottomSpan]);
  useEffect(() => {
    localStorage.setItem("gitpilot.history.height", String(historyHeight));
  }, [historyHeight]);
  useEffect(() => {
    localStorage.setItem("gitpilot.history.collapsed", String(historyCollapsed));
  }, [historyCollapsed]);

  const toggleHistoryPlacement = () => {
    setHistoryPlacement((p) => (p === "bottom" ? "right" : "bottom"));
  };

  const toggleBottomSpan = () => {
    setHistoryBottomSpan((s) => (s === "right_of_changes" ? "full_width" : "right_of_changes"));
  };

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
  const isProbed = probedRepoId === activeRepoId;
  const isRepoReady = isProbed && isGitRepo;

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
      let firstAddedRepoId: string | null = null;

      for (const p of paths) {
        try {
          const repo = await ipc.repos.add(p);
          if (!firstAddedRepoId) firstAddedRepoId = repo.id;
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
        if (firstAddedRepoId) {
          useRepoStore.getState().selectRepo(firstAddedRepoId);
        }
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

  // Probe repository validation directly at App level so all child panes (Toolbar, History, Diff)
  // are immediately unlocked upon repo selection, even across view mode switches or restores.
  useEffect(() => {
    if (!activeRepo) {
      setProbedRepoId(null);
      setIsGitRepo(false);
      return;
    }

    let cancelled = false;
    ipc.repos
      .isRepo(activeRepo.path)
      .then((isRepo) => {
        if (!cancelled) {
          setIsGitRepo(isRepo);
          setProbedRepoId(activeRepo.id);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setIsGitRepo(false);
          setProbedRepoId(activeRepo.id);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeRepo?.id, activeRepo?.path, refreshKey]);

  // Synchronize active repository with the editor store (isolates open tabs per repository)
  useEffect(() => {
    useEditorStore.getState().setRepoPath(activeRepo?.path ?? null);
  }, [activeRepo?.path]);

  // Native file system watcher on active repository
  useEffect(() => {
    if (activeRepo?.path) {
      void ipc.repos.watchRepo(activeRepo.path);
    } else {
      void ipc.repos.unwatchRepo();
    }
  }, [activeRepo?.path]);

  // Listen for native file system changes (debounced & suppressing internal action echoes)
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let timer: number | null = null;

    ipc.onRepoFsChange((event) => {
      if (activeRepo?.path && event.repo_path === activeRepo.path) {
        // If an explicit GitPilot action (discard, commit, stage) refreshed within the last 800ms,
        // this incoming FS change is just the OS echo of that action — ignore it.
        if (Date.now() - lastActionRefreshTimeRef.current < 800) {
          return;
        }

        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          setRefreshKey((k) => k + 1);
          timer = null;
        }, 200);
      }
    }).then((u) => {
      unlisten = u;
    });

    return () => {
      if (timer !== null) window.clearTimeout(timer);
      unlisten?.();
    };
  }, [activeRepo?.path]);

  // Window Focus Sync: when returning to GitPilot after working in another app,
  // auto-refresh to capture external changes (with blur duration threshold & throttle).
  useEffect(() => {
    let lastBlurTime = 0;
    let lastFocusRefreshTime = 0;

    const handleBlur = () => {
      lastBlurTime = Date.now();
    };

    const handleWindowFocus = () => {
      const now = Date.now();
      const blurredDuration = lastBlurTime > 0 ? now - lastBlurTime : 0;
      const timeSinceLastRefresh = now - lastFocusRefreshTime;

      // Only trigger if:
      // 1. The window was actually in the background for > 1.5 seconds (not just dragging/clicking the window frame)
      // 2. We haven't refreshed via focus within the last 3 seconds
      if (blurredDuration > 1500 && timeSinceLastRefresh > 3000 && activeRepo?.path) {
        lastFocusRefreshTime = now;
        setRefreshKey((k) => k + 1);
      }
    };

    window.addEventListener("blur", handleBlur);
    window.addEventListener("focus", handleWindowFocus);
    return () => {
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focus", handleWindowFocus);
    };
  }, [activeRepo?.path]);

  // Reset per-repo derived state whenever the active repo changes. The
  // `probedRepoId` reset is what flips `isRepoReady` to false on the
  // very first render after a switch — preventing the toolbar/diff/
  // history panes from racing against ChangesPane's async `isRepo`
  // probe and firing backend calls against the wrong folder.
  useEffect(() => {
    setLastCommittedSha(null);
    setFocusFile(null);
    setCommitDiffContext(null);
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
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-semibold tracking-tight shrink-0">{t("app.name")}</span>
          <span className="hidden text-xs text-muted-foreground sm:inline shrink-0">
            {t("app.tagline")}
          </span>

          {/* Missing Git CLI banner: colored text only, no bg, no border, with download link and X dismiss */}
          {hasGitCli === false && !gitCliDismissed && (
            <div className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400 font-medium min-w-0 pl-1">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span className="truncate">
                {t("header.gitCliMissing", "Install Git CLI to boost performance and enable full features.")}
              </span>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const { open } = await import("@tauri-apps/plugin-shell");
                    await open("https://git-scm.com");
                  } catch {
                    window.open("https://git-scm.com", "_blank");
                  }
                }}
                className="underline hover:text-amber-700 dark:hover:text-amber-300 ml-0.5 inline-flex items-center gap-0.5 shrink-0 font-semibold cursor-pointer"
              >
                <span>{t("header.downloadGit", "Download Git")}</span>
                <ExternalLink className="size-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setGitCliDismissed(true);
                  sessionStorage.setItem("gitpilot.gitCliDismissed", "true");
                }}
                title={t("common.close", "Close")}
                aria-label={t("common.close", "Close")}
                className="ml-0.5 rounded p-0.5 hover:bg-amber-500/20 text-amber-600 dark:text-amber-400 transition-colors"
              >
                <X className="size-3" />
              </button>
            </div>
          )}
        </div>

        {/* Right: Actions */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => setPaletteOpen(true)}
            className="inline-flex items-center gap-2 rounded-md border bg-background px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            title={t("palette.tooltip", "Command Palette (⌘/Ctrl+K)")}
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
                  <Github className="size-3.5 text-foreground" />
                ) : (
                  <span className="size-2 rounded-full bg-orange-500" />
                )}
                <span className="max-w-[12rem] truncate font-medium">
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
            onAddRepo={triggerRefresh}
            onRepoMutated={triggerRefresh}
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
            onRefresh={triggerRefresh}
            isRepoReady={isRepoReady}
          />
          {/* Workspace panes with unified persistent CSS Grid (Zero unmounting/reloading on layout toggle) */}
          {(() => {
            const isBottom = historyPlacement === "bottom";
            const isBottomSpanRight = isBottom && historyBottomSpan === "right_of_changes";

            const gridTemplateColumns = !isBottom
              ? `${changesWidth}px 6px minmax(280px, 1fr) 6px ${historyWidth}px`
              : `${changesWidth}px 6px minmax(280px, 1fr)`;

            const bottomHeight = historyCollapsed ? 36 : historyHeight;
            const gridTemplateRows = !isBottom
              ? "100%"
              : historyCollapsed
                ? "1fr 0px 36px"
                : `1fr 6px ${bottomHeight}px`;

            const changesGridStyle: React.CSSProperties = !isBottom
              ? { gridColumn: "1", gridRow: "1" }
              : isBottomSpanRight
                ? { gridColumn: "1", gridRow: "1 / span 3" }
                : { gridColumn: "1", gridRow: "1" };

            const vResizer1Style: React.CSSProperties = !isBottom
              ? { gridColumn: "2", gridRow: "1" }
              : isBottomSpanRight
                ? { gridColumn: "2", gridRow: "1 / span 3" }
                : { gridColumn: "2", gridRow: "1" };

            const diffGridStyle: React.CSSProperties = {
              gridColumn: "3",
              gridRow: "1",
            };

            const resizer2Style: React.CSSProperties = !isBottom
              ? { gridColumn: "4", gridRow: "1" }
              : isBottomSpanRight
                ? { gridColumn: "3", gridRow: "2", display: historyCollapsed ? "none" : undefined }
                : { gridColumn: "1 / span 3", gridRow: "2", display: historyCollapsed ? "none" : undefined };

            const historyGridStyle: React.CSSProperties = !isBottom
              ? { gridColumn: "5", gridRow: "1" }
              : isBottomSpanRight
                ? { gridColumn: "3", gridRow: "3" }
                : { gridColumn: "1 / span 3", gridRow: "3" };

            return (
              <div
                className="grid min-h-0 flex-1 w-full overflow-hidden"
                style={{
                  gridTemplateColumns,
                  gridTemplateRows,
                }}
              >
                {/* Pane 1: Changes / Explorer Pane */}
                <div style={changesGridStyle} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
                  {/* Workspace Tab Switcher: Changes ⟷ Explorer */}
                  <div className="flex h-8 shrink-0 items-center justify-between border-b bg-card/60 px-2 select-none">
                    <div className="flex items-center gap-1 bg-muted/40 p-0.5 rounded-md border border-border/40">
                      <button
                        onClick={() => setViewMode("changes")}
                        className={cn(
                          "flex items-center gap-1.5 px-2.5 py-0.5 rounded text-xs font-medium transition-colors cursor-pointer",
                          viewMode === "changes"
                            ? "bg-background text-foreground shadow-xs font-semibold"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <GitBranch className="size-3 text-primary" />
                        <span>{t("workspace.changes", "Changes")}</span>
                      </button>
                      <button
                        onClick={() => setViewMode("explorer")}
                        className={cn(
                          "flex items-center gap-1.5 px-2.5 py-0.5 rounded text-xs font-medium transition-colors cursor-pointer",
                          viewMode === "explorer"
                            ? "bg-background text-foreground shadow-xs font-semibold"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <FolderTree className="size-3 text-amber-500" />
                        <span>{t("workspace.explorer", "Explorer")}</span>
                      </button>
                      <button
                        onClick={() => setViewMode("sftp")}
                        className={cn(
                          "flex items-center gap-1.5 px-2.5 py-0.5 rounded text-xs font-medium transition-colors cursor-pointer",
                          viewMode === "sftp"
                            ? "bg-background text-foreground shadow-xs font-semibold"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <Server className="size-3 text-emerald-500" />
                        <span>{t("workspace.sftp", "SFTP")}</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 min-h-0 min-w-0 overflow-hidden flex flex-col">
                    {viewMode === "changes" ? (
                      <ChangesPane
                        refreshKey={refreshKey}
                        onDiffTargetChange={setDiffTarget}
                        onFileSelect={(p) => {
                          setCommitDiffContext(null);
                          setFocusFile(p);
                        }}
                        onRefresh={triggerRefresh}
                        onGitRepoStatusChange={(isRepo) => {
                          setIsGitRepo(isRepo);
                          if (activeRepoId) setProbedRepoId(activeRepoId);
                        }}
                        onCommitted={(sha) => {
                          setCommitDiffContext(null);
                          triggerRefresh();
                          setLastCommittedSha(sha);
                          setFocusFile(null);
                        }}
                      />
                    ) : viewMode === "explorer" ? (
                      <ExplorerPane
                        refreshKey={refreshKey}
                        onRefresh={triggerRefresh}
                        onViewDiff={(p) => {
                          setFocusFile(p);
                          setViewMode("changes");
                        }}
                      />
                    ) : (
                      <SftpPane />
                    )}
                  </div>
                </div>

                {/* Resizer 1: Changes Width Resizer */}
                <ResizeHandle
                  style={vResizer1Style}
                  orientation="vertical"
                  onResize={(deltaX) => {
                    setChangesWidth((w) =>
                      Math.max(220, Math.min(550, w + deltaX)),
                    );
                  }}
                />

                {/* Pane 2: Diff Pane / Code Editor Pane */}
                <div style={diffGridStyle} className="flex h-full min-h-0 min-w-[280px] flex-col overflow-hidden">
                  {viewMode === "changes" ? (
                    <DiffPane
                      repoPath={activeRepo?.path ?? ""}
                      refreshKey={refreshKey}
                      target={diffTarget}
                      focusPath={focusFile}
                      onFocusPath={(p) => {
                        setFocusFile(p);
                        if (commitDiffContext && p) {
                          setCommitDiffContext((prev) =>
                            prev ? { ...prev, focusFile: p } : null,
                          );
                        }
                      }}
                      commitContext={commitDiffContext}
                      onClearCommitContext={() => setCommitDiffContext(null)}
                      isRepoReady={isProbed}
                      onEditFile={(p) => {
                        openFile(p);
                        setViewMode("explorer");
                      }}
                    />
                  ) : (
                    <EditorPane
                      repoPath={activeRepo?.path ?? ""}
                      refreshKey={refreshKey}
                      onViewDiff={(p) => {
                        setFocusFile(p);
                        setViewMode("changes");
                      }}
                      onFileSaved={triggerRefresh}
                    />
                  )}
                </div>

                {/* Resizer 2: History Resizer (Vertical in right mode, Horizontal in bottom mode) */}
                <ResizeHandle
                  style={resizer2Style}
                  orientation={isBottom ? "horizontal" : "vertical"}
                  onResize={(delta) => {
                    if (isBottom) {
                      setHistoryHeight((h) =>
                        Math.max(140, Math.min(650, h - delta)),
                      );
                    } else {
                      setHistoryWidth((w) =>
                        Math.max(240, Math.min(600, w - delta)),
                      );
                    }
                  }}
                />

                {/* Pane 3: History Pane */}
                <div
                  style={historyGridStyle}
                  className={cn(
                    "flex flex-col min-w-0 min-h-0 overflow-hidden bg-background",
                    isBottom ? "border-t border-border/60" : "h-full shrink-0",
                  )}
                >
                  <HistoryPane
                    activeRepoId={activeRepoId}
                    refreshKey={refreshKey}
                    highlightSha={lastCommittedSha}
                    onMutated={() => setRefreshKey((k) => k + 1)}
                    isRepoReady={isRepoReady}
                    placement={historyPlacement}
                    onTogglePlacement={toggleHistoryPlacement}
                    bottomSpan={historyBottomSpan}
                    onToggleBottomSpan={toggleBottomSpan}
                    isCollapsed={isBottom ? historyCollapsed : false}
                    onToggleCollapse={isBottom ? () => setHistoryCollapsed((c) => !c) : undefined}
                    onSelectCommitFile={(commit, file) => {
                      setCommitDiffContext({
                        commitId: commit.id,
                        parentId: commit.parent_ids?.[0] ?? null,
                        summary: commit.summary,
                        files: commit.files,
                        focusFile: file.path,
                      });
                      setFocusFile(file.path);
                      setViewMode("changes");
                    }}
                    selectedCommitFilePath={commitDiffContext?.focusFile}
                  />
                </div>
              </div>
            );
          })()}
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
        closeButton
        duration={4000}
      />
    </div>
  );
}
