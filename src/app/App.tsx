import { useEffect, useState, useCallback, useRef, lazy, Suspense } from "react";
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
  FolderPlus,
  Terminal as TerminalIcon,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { Toaster } from "sonner";
import { RepoSidebar } from "@/features/repos/RepoSidebar";
import { WorkspaceWelcome } from "@/features/repos/WorkspaceWelcome";
import { RepoToolbar } from "@/features/repos/RepoToolbar";
import { ChangesPane } from "@/features/repos/ChangesPane";
import { HistoryPane } from "@/features/repos/HistoryPane";
import type { CommitDiffContext } from "@/features/repos/DiffPane";
import { ExplorerPane } from "@/features/editor/ExplorerPane";
import { SearchPane } from "@/features/search/SearchPane";
import { useSearchStore } from "@/features/search/store";
import { useEditorStore } from "@/features/editor/store";
import { useSftpStore } from "@/features/sftp/store";
import { useTerminalStore } from "@/features/terminal/store";
import { ResizeHandle } from "@/components/ResizeHandle";
import { useRepoStore } from "@/features/repos/store";
import { useAccountStore, useAccountForRepo } from "@/features/accounts/store";
import { AccountSwitcher } from "@/features/accounts/AccountSwitcher";
import { useDropRoutingStore, type DropTarget } from "@/lib/dropRouting";

const DiffPane = lazy(() =>
  import("@/features/repos/DiffPane").then((m) => ({ default: m.DiffPane })),
);
const EditorPane = lazy(() =>
  import("@/features/editor/EditorPane").then((m) => ({ default: m.EditorPane })),
);
const SftpPane = lazy(() =>
  import("@/features/sftp/SftpPane").then((m) => ({ default: m.SftpPane })),
);
const TerminalPane = lazy(() =>
  import("@/features/terminal/TerminalPane").then((m) => ({ default: m.TerminalPane })),
);
const SettingsDialog = lazy(() =>
  import("@/features/settings/SettingsDialog").then((m) => ({ default: m.SettingsDialog })),
);
const ShareDialog = lazy(() =>
  import("@/features/repos/ShareDialog").then((m) => ({ default: m.ShareDialog })),
);
import { CommandPalette } from "@/app/CommandPalette";
import { ConfirmModal } from "@/features/confirm/ConfirmModal";
import { useShortcuts } from "@/app/useShortcuts";
import { useSettingsStore } from "@/app/settings";
import { useThemeStore, useIsDark } from "@/app/theme";
import { usePaletteStore } from "@/app/palette";
import { useCommandBridge } from "@/app/useCommandBridge";
import i18n from "@/lib/i18n";
import type { DiffTarget } from "@/lib/ipc";
import * as ipc from "@/lib/ipc";
import { createRepoRefreshQueue } from "@/lib/repoActivity";
import { cn, normalizePath } from "@/lib/utils";
import { notify } from "@/lib/toast";

export default function App() {
  const { t } = useTranslation();
  const tr = t; // alias for use in callbacks
  useShortcuts();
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
  const isDark = useIsDark();
  const setTheme = useThemeStore((s) => s.set);
  const setPaletteOpen = usePaletteStore((s) => s.setOpen);
  const [refreshKey, setRefreshKey] = useState(0);
  const [reposLoaded, setReposLoaded] = useState(false);
  const [explorerRefreshKey, setExplorerRefreshKey] = useState(0);
  const lastActionRefreshTimeRef = useRef(0);

  const triggerRefresh = useCallback(() => {
    lastActionRefreshTimeRef.current = Date.now();
    setRefreshKey((k) => k + 1);
    setExplorerRefreshKey((k) => k + 1);
  }, []);
  useCommandBridge(triggerRefresh);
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
  const isWorkspaceEditorDropActive = useDropRoutingStore(
    (s) => s.activeTarget?.type === "explorer" && s.activeTarget.isWorkspaceDrop === true,
  );
  const [shareOpen, setShareOpen] = useState(false);
  const [hasOpenedShare, setHasOpenedShare] = useState(false);
  const [hasOpenedSettings, setHasOpenedSettings] = useState(false);
  const [hasEverOpenedTerminal, setHasEverOpenedTerminal] = useState(false);

  useEffect(() => {
    if (shareOpen) setHasOpenedShare(true);
  }, [shareOpen]);

  useEffect(() => {
    if (settingsOpen) setHasOpenedSettings(true);
  }, [settingsOpen]);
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

  // Pane layout states from centralized reactive settings store
  const sidebarWidth = useSettingsStore((s) => s.sidebarWidth);
  const setSidebarWidth = useSettingsStore((s) => s.setSidebarWidth);
  const changesWidth = useSettingsStore((s) => s.changesWidth);
  const setChangesWidth = useSettingsStore((s) => s.setChangesWidth);
  const historyWidth = useSettingsStore((s) => s.historyWidth);
  const setHistoryWidth = useSettingsStore((s) => s.setHistoryWidth);
  const historyPlacement = useSettingsStore((s) => s.historyPlacement);
  const historyBottomSpan = useSettingsStore((s) => s.historyBottomSpan);
  const historyHeight = useSettingsStore((s) => s.historyHeight);
  const setHistoryHeight = useSettingsStore((s) => s.setHistoryHeight);
  const historyCollapsed = useSettingsStore((s) => s.historyCollapsed);
  const setHistoryCollapsed = useSettingsStore((s) => s.setHistoryCollapsed);
  const toggleHistoryPlacement = useSettingsStore((s) => s.toggleHistoryPlacement);
  const toggleBottomSpan = useSettingsStore((s) => s.toggleBottomSpan);

  // Terminal dock states
  const activeBottomTab = useTerminalStore((s) => s.activeBottomTab);
  const terminalOpenWhenRight = useTerminalStore((s) => s.terminalOpenWhenRight);
  const setTerminalOpenWhenRight = useTerminalStore((s) => s.setTerminalOpenWhenRight);
  const toggleTerminalPanel = useTerminalStore((s) => s.toggleTerminalPanel);
  const terminalSessionCount = useTerminalStore((s) => s.sessions.length);
  const terminalHeight = useTerminalStore((s) => s.terminalHeight);
  const setTerminalHeight = useTerminalStore((s) => s.setTerminalHeight);
  const bottomSplitRatio = useTerminalStore((s) => s.bottomSplitRatio);
  const setBottomSplitRatio = useTerminalStore((s) => s.setBottomSplitRatio);

  // Window width reactive state to prevent panel overflow on resize (throttled with rAF)
  const [windowWidth, setWindowWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1200,
  );
  useEffect(() => {
    let rAF: number | null = null;
    const handleResize = () => {
      if (rAF !== null) return;
      rAF = requestAnimationFrame(() => {
        rAF = null;
        setWindowWidth(window.innerWidth);
      });
    };
    window.addEventListener("resize", handleResize, { passive: true });
    return () => {
      window.removeEventListener("resize", handleResize);
      if (rAF !== null) cancelAnimationFrame(rAF);
    };
  }, []);

  const isBottomDockTerminalActive =
    (historyPlacement === "bottom" &&
      (activeBottomTab === "terminal" || activeBottomTab === "split" || !activeRepoId)) ||
    (historyPlacement === "right" && terminalOpenWhenRight);

  useEffect(() => {
    if (isBottomDockTerminalActive) {
      setHasEverOpenedTerminal(true);
    }
  }, [isBottomDockTerminalActive]);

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
    void loadRepos().catch((error) => notify.error(error)).finally(() => setReposLoaded(true));
    loadAccounts();
  }, [loadRepos, loadAccounts]);

  const activeRepo = repos.find((r) => r.id === activeRepoId);

  // Listen for Tauri native file drop events and drag-over for real-time drop target highlighting
  useEffect(() => {
    let cancelled = false;
    const cleanups: (() => void)[] = [];
    let isProcessingDrop = false;

    const toClientCoords = (pos: { x: number; y: number }) => {
      const scale = window.devicePixelRatio || 1;
      return {
        x: pos.x / scale,
        y: pos.y / scale,
      };
    };

    const getTargetFromCoords = (clientX: number, clientY: number): DropTarget | null => {
      const el = document.elementFromPoint(clientX, clientY);
      if (!el) return null;

      // 1. Repo Sidebar drop zone -> Always treat as repository management
      if (
        el.closest("[data-drop-zone='repos']") ||
        el.closest("[data-drop-zone='sidebar']")
      ) {
        return {
          type: "repos" as const,
        };
      }

      const rowWithFolder = el.closest("[data-folder-path]");
      if (rowWithFolder) {
        const folderAttr = rowWithFolder.getAttribute("data-folder-path") ?? "";
        const isSftp = rowWithFolder.closest("[data-drop-zone='sftp']");
        if (isSftp) {
          const profId = useSftpStore.getState().activeProfileId;
          if (profId) {
            return {
              type: "sftp" as const,
              profileId: profId,
              remotePath: folderAttr || "/",
            };
          }
        } else {
          const currentActiveRepo = useRepoStore
            .getState()
            .repos.find((r) => r.id === useRepoStore.getState().activeRepoId);
          return {
            type: "explorer" as const,
            repoPath: currentActiveRepo?.path ?? "",
            folderPath: folderAttr,
          };
        }
      }

      if (el.closest("[data-drop-zone='explorer']")) {
        const currentActiveRepo = useRepoStore
          .getState()
          .repos.find((r) => r.id === useRepoStore.getState().activeRepoId);
        return {
          type: "explorer" as const,
          repoPath: currentActiveRepo?.path ?? "",
          folderPath: "",
        };
      }

      if (el.closest("[data-drop-zone='sftp']")) {
        const sftpState = useSftpStore.getState();
        const profId = sftpState.activeProfileId;
        if (profId) {
          const prof = sftpState.profiles.find((p) => p.id === profId);
          return {
            type: "sftp" as const,
            profileId: profId,
            remotePath: prof?.remote_path || "/",
          };
        }
      }

      // 5. Workspace Editor / Diff pane (Only active when in Explorer mode)
      if (el.closest("[data-drop-zone='workspace-editor']")) {
        const currentViewMode = useEditorStore.getState().viewMode;
        if (currentViewMode === "explorer") {
          const currentActiveRepo = useRepoStore
            .getState()
            .repos.find((r) => r.id === useRepoStore.getState().activeRepoId);
          if (currentActiveRepo) {
            return {
              type: "explorer" as const,
              repoPath: currentActiveRepo.path,
              folderPath: "",
              isWorkspaceDrop: true,
            };
          }
        }
      }

      return null;
    };

    const handleHtml5DragOver = (e: DragEvent) => {
      const target = getTargetFromCoords(e.clientX, e.clientY);
      if (target) {
        useDropRoutingStore.getState().setActiveTarget(target);
      }
    };

    const handleHtml5DragLeave = (e: DragEvent) => {
      if (!e.relatedTarget) {
        useDropRoutingStore.getState().setActiveTarget(null);
      }
    };

    window.addEventListener("dragover", handleHtml5DragOver);
    window.addEventListener("dragleave", handleHtml5DragLeave);
    cleanups.push(() => {
      window.removeEventListener("dragover", handleHtml5DragOver);
      window.removeEventListener("dragleave", handleHtml5DragLeave);
    });

    void (async () => {
      const uEnter = await listen<{ paths?: string[]; position?: { x: number; y: number } }>(
        "tauri://drag-enter",
        (event) => {
          if (event.payload?.position) {
            const { x, y } = toClientCoords(event.payload.position);
            const target = getTargetFromCoords(x, y);
            useDropRoutingStore.getState().setActiveTarget(target);
          }
        },
      );
      if (cancelled) {
        uEnter();
        return;
      }
      cleanups.push(uEnter);

      const uOver = await listen<{ position?: { x: number; y: number } }>(
        "tauri://drag-over",
        (event) => {
          if (event.payload?.position) {
            const { x, y } = toClientCoords(event.payload.position);
            const target = getTargetFromCoords(x, y);
            useDropRoutingStore.getState().setActiveTarget(target);
          }
        },
      );
      if (cancelled) {
        uOver();
        return;
      }
      cleanups.push(uOver);

      const uLeave = await listen("tauri://drag-leave", () => {
        useDropRoutingStore.getState().setActiveTarget(null);
        setDragOver(false);
      });
      if (cancelled) {
        uLeave();
        return;
      }
      cleanups.push(uLeave);

      const uDrop = await listen<{ paths: string[]; position?: { x: number; y: number } }>(
        "tauri://drag-drop",
        async (event) => {
          if (isProcessingDrop) return;
          isProcessingDrop = true;
          // Keep routing information before clearing the completed drag's feedback.
          const recentTarget = useDropRoutingStore.getState().getActiveOrRecentTarget(1500);
          useDropRoutingStore.getState().setActiveTarget(null);
          setDragOver(false);

          try {
            const { paths, position } = event.payload;
            if (!paths || paths.length === 0) return;

            // 1. Inspect paths to determine which are folders and which are files
            let folderPaths: string[] = [];
            let filePaths: string[] = [];
            try {
              const pathInfos = await ipc.repos.inspectPaths(paths);
              folderPaths = pathInfos.filter((p) => p.is_dir).map((p) => p.path);
              filePaths = pathInfos.filter((p) => !p.is_dir).map((p) => p.path);
            } catch (err) {
              console.warn("inspectPaths failed, fallback to raw paths:", err);
              folderPaths = paths;
            }

            // 2. Identify drop destination: check exact element under cursor or active target
            let target = position
              ? (() => {
                  const { x, y } = toClientCoords(position);
                  return getTargetFromCoords(x, y);
                })()
              : null;

            // Direct check if cursor was over the sidebar, which always overrides any stale recent target
            const isOverSidebar = position
              ? (() => {
                  const { x, y } = toClientCoords(position);
                  const el = document.elementFromPoint(x, y);
                  return Boolean(
                    el?.closest("[data-drop-zone='repos']") ||
                      el?.closest("[data-drop-zone='sidebar']")
                  );
                })()
              : false;

            if (isOverSidebar) {
              target = { type: "repos" };
            } else if (!target) {
              target = recentTarget;
            }

            // 3. Fallback when user is in explorer or sftp view and drops onto the workspace
            // Note: If target is "repos" or cursor was over sidebar, NEVER fallback to explorer!
            const currentActiveRepo = useRepoStore
              .getState()
              .repos.find((r) => r.id === useRepoStore.getState().activeRepoId);
            const currentViewMode = useEditorStore.getState().viewMode;

            if (target?.type !== "repos" && !isOverSidebar) {
              if (!target && currentViewMode === "explorer" && currentActiveRepo) {
                target = {
                  type: "explorer",
                  repoPath: currentActiveRepo.path,
                  folderPath: "",
                };
              } else if (!target && currentViewMode === "sftp") {
                const sftpState = useSftpStore.getState();
                const profId = sftpState.activeProfileId;
                if (profId) {
                  const prof = sftpState.profiles.find((p) => p.id === profId);
                  target = {
                    type: "sftp",
                    profileId: profId,
                    remotePath: prof?.remote_path || "/",
                  };
                }
              }
            }

            // 4. If target is Explorer -> copy files/folders to the target folder
            if (target?.type === "explorer" && target.repoPath) {
              const handler = useDropRoutingStore.getState().explorerDropHandler;
              if (handler) {
                try {
                  // Suppress OS FS watcher echo for this internal drop
                  lastActionRefreshTimeRef.current = Date.now();
                  await handler(target.repoPath, target.folderPath, paths);
                  // Refresh git status so newly dropped files appear in untracked/changes list
                  setRefreshKey((k) => k + 1);
                } finally {
                  useDropRoutingStore.getState().setActiveTarget(null);
                }
                return;
              }
            }

            // 5. If target is SFTP -> upload files/folders to remote server
            if (target?.type === "sftp" && target.profileId) {
              const handler = useDropRoutingStore.getState().sftpDropHandler;
              if (handler) {
                try {
                  await handler(target.profileId, target.remotePath, paths);
                } finally {
                  useDropRoutingStore.getState().setActiveTarget(null);
                }
                return;
              }
            }

            const currentRepos = useRepoStore.getState().repos;

            // 6. Target is Repos sidebar or empty window (no repos loaded yet)
            // If repositories already exist, ONLY add repository if explicitly dropped onto Repos sidebar!
            if (currentRepos.length > 0 && target?.type !== "repos") {
              if (folderPaths.length > 0) {
                notify.info(
                  t(
                    "repos.dropOnSidebarHint",
                    "To add a repository, please drop folders into the Repos sidebar on the left.",
                  ),
                );
              }
              return;
            }

            // Only folders can be added as repositories!
            if (folderPaths.length === 0) {
              notify.warning(
                t(
                  "repos.onlyFoldersCanBeRepos",
                  "Only folders can be added as repositories. To add files to your project, drop them into Explorer.",
                ),
              );
              return;
            }

            const existingMap = new Map(
              currentRepos.map((r) => [normalizePath(r.path), r]),
            );

            let addedCount = 0;
            let errorCount = 0;
            let lastError: unknown = null;
            let firstAddedRepoId: string | null = null;
            let alreadyExistingRepo: ipc.RepoRecord | null = null;
            let skippedCount = 0;

            for (const p of folderPaths) {
              const existing = existingMap.get(normalizePath(p));
              if (existing) {
                alreadyExistingRepo = existing;
                skippedCount++;
                continue;
              }
              try {
                const repo = await ipc.repos.add(p);
                if (!firstAddedRepoId) firstAddedRepoId = repo.id;
                addedCount++;
                existingMap.set(normalizePath(p), repo);
              } catch (err) {
                errorCount++;
                lastError = err;
              }
            }

            if (addedCount > 0) {
              if (addedCount === 1) {
                notify.success(t("repos.addedSuccess", "Repository added"));
              } else {
                notify.success(
                  t("repos.multipleAddedSuccess", "Added {{count}} repositories", {
                    count: addedCount,
                  }),
                );
              }
              await useRepoStore.getState().loadRepos();
              if (firstAddedRepoId) {
                useRepoStore.getState().selectRepo(firstAddedRepoId);
              }
            } else if (skippedCount > 0 && alreadyExistingRepo) {
              notify.info(
                t(
                  "repos.alreadyAdded",
                  "Repository '{{name}}' is already in your list",
                  { name: alreadyExistingRepo.name },
                ),
              );
              useRepoStore.getState().selectRepo(alreadyExistingRepo.id);
            }

            if (filePaths.length > 0) {
              notify.info(
                t(
                  "repos.ignoredFilesForRepo",
                  "Ignored {{count}} file(s) because only folders can be added as repositories",
                  { count: filePaths.length },
                ),
              );
            }

            if (errorCount > 0 && addedCount === 0) {
              notify.error(lastError);
            }
          } finally {
            useDropRoutingStore.getState().setActiveTarget(null);
            setDragOver(false);
            setTimeout(() => {
              isProcessingDrop = false;
            }, 500);
          }
        },
      );
      if (cancelled) {
        uDrop();
        return;
      }
      cleanups.push(uDrop);
    })();

    return () => {
      cancelled = true;
      for (const fn of cleanups) {
        fn();
      }
    };
  }, [t]);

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
  }, [activeRepo, refreshKey]);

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
    if (!activeRepo?.path) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    const refreshQueue = createRepoRefreshQueue({
      repoPath: activeRepo.path,
      isActionEcho: () => Date.now() - lastActionRefreshTimeRef.current < 800,
      refresh: () => setRefreshKey((k) => k + 1),
    });

    ipc.onRepoFsChange((event) => {
      if (!disposed && normalizePath(event.repo_path) === normalizePath(activeRepo.path)) {
        refreshQueue.request();
      }
    }).then((u) => {
      if (disposed) u();
      else unlisten = u;
    });

    return () => {
      disposed = true;
      refreshQueue.dispose();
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
    const activeTarget = useDropRoutingStore.getState().activeTarget;
    if (activeTarget) {
      setDragOver(false);
      return;
    }
    // Only show full-window drop overlay if no repos are loaded yet
    if (e.dataTransfer.types.includes("Files") && repos.length === 0) {
      setDragOver(true);
    }
  }, [repos.length]);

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
    useDropRoutingStore.getState().setActiveTarget(null);
    // Path is received via Tauri native event listener (tauri://drag-drop)
  }, []);

  return (
    <div
      className="flex h-screen w-screen w-full flex-col bg-background text-foreground overflow-hidden"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag & drop overlay (only when there are no repos yet) */}
      <AnimatePresence>
        {dragOver && repos.length === 0 && (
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
            onClick={toggleTerminalPanel}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors cursor-pointer",
              (historyPlacement === "bottom" &&
                !historyCollapsed &&
                (activeBottomTab === "terminal" || activeBottomTab === "split")) ||
                (historyPlacement === "right" && terminalOpenWhenRight)
                ? "border-primary/40 bg-primary/10 text-foreground font-medium"
                : "bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
            title={t("terminal.toggleTooltip", "Toggle Terminal (Ctrl+`)")}
          >
            <TerminalIcon className="size-3.5 text-primary" />
            <span className="hidden sm:inline">
              {t("terminal.title", "Terminal")}
            </span>
            {terminalSessionCount > 0 && (
              <span className="rounded bg-primary/15 px-1 font-mono text-[10px] text-primary">
                {terminalSessionCount}
              </span>
            )}
            <kbd className="rounded bg-muted px-1 font-mono text-[10px]">
              ^`
            </kbd>
          </button>
          <button
            onClick={() => {
              setViewMode("search");
              useSearchStore.getState().triggerFocus();
            }}
            className="inline-flex items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
            title={t("search.title", "Search in Workspace (⌘/Ctrl+Shift+F)")}
          >
            <Search className="size-3.5 text-primary" />
            <span className="hidden sm:inline">
              {t("search.findBtn", "Search")}
            </span>
            <kbd className="rounded bg-muted px-1 font-mono text-[10px]">
              ⌘⇧F
            </kbd>
          </button>
          <button
            onClick={() => setPaletteOpen(true)}
            className="inline-flex items-center gap-2 rounded-md border bg-background px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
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
            onChange={(e) => i18n.changeLanguage(e.target.value)}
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

      {/* Main resizable layout with unified persistent CSS Grid (Zero unmounting/reloading on any layout/span toggle) */}
      {(() => {
        const isBottom = historyPlacement === "bottom";
        const isSplitMode = isBottom && activeBottomTab === "split" && Boolean(activeRepo);
        const hasBottomRow = isBottom || terminalOpenWhenRight;
        const isBottomSpanRight = hasBottomRow && historyBottomSpan === "right_of_changes";
        const isBottomSpanChanges = hasBottomRow && historyBottomSpan === "full_width";
        const isBottomSpanWindow = hasBottomRow && historyBottomSpan === "full_window";
        const isBottomCollapsed = isBottom ? historyCollapsed : false;
        const has7Cols = !isBottom || isSplitMode;

        const leftSplitFr = Math.max(15, Math.min(85, Math.round(bottomSplitRatio * 100)));
        const rightSplitFr = 100 - leftSplitFr;
        const rightSplitShare = Math.max(0.15, Math.min(0.85, 1 - bottomSplitRatio)).toFixed(3);
        const maxRightSplitWidth = `calc(100% - ${sidebarWidth + changesWidth + 18}px)`;

        // Layout boundaries to prevent any panel collision, track overflow, or accidental collapse
        const MIN_SIDEBAR = 160;
        const MIN_CHANGES = 180;
        const MIN_HISTORY = 200;
        const MIN_DIFF = 180;
        const TOTAL_RESIZERS = 18; // 3 vertical resizers (6px each)

        const availableSpace = Math.max(!isBottom ? 760 : 540, windowWidth);

        const safeSidebar = !isBottom
          ? Math.max(
              MIN_SIDEBAR,
              Math.min(
                sidebarWidth,
                Math.max(MIN_SIDEBAR, availableSpace - MIN_CHANGES - MIN_HISTORY - MIN_DIFF - TOTAL_RESIZERS),
              ),
            )
          : Math.max(
              MIN_SIDEBAR,
              Math.min(
                sidebarWidth,
                Math.max(MIN_SIDEBAR, availableSpace - MIN_CHANGES - MIN_DIFF - 12),
              ),
            );

        const safeHistory = !isBottom
          ? Math.max(
              MIN_HISTORY,
              Math.min(
                historyWidth,
                Math.max(MIN_HISTORY, availableSpace - safeSidebar - MIN_CHANGES - MIN_DIFF - TOTAL_RESIZERS),
              ),
            )
          : historyWidth;

        const safeChanges = !isBottom
          ? Math.max(
              MIN_CHANGES,
              Math.min(
                changesWidth,
                Math.max(MIN_CHANGES, availableSpace - safeSidebar - safeHistory - MIN_DIFF - TOTAL_RESIZERS),
              ),
            )
          : Math.max(
              MIN_CHANGES,
              Math.min(
                changesWidth,
                Math.max(MIN_CHANGES, availableSpace - safeSidebar - MIN_DIFF - 12),
              ),
            );

        const gridTemplateColumns = !activeRepo
          ? `${safeSidebar}px 6px minmax(0, 1fr)`
          : !isBottom
          ? `${safeSidebar}px 6px ${safeChanges}px 6px minmax(0, 1fr) 6px ${safeHistory}px`
          : isSplitMode
            ? isBottomSpanRight
              ? `${safeSidebar}px 6px ${safeChanges}px 6px minmax(180px, ${leftSplitFr}fr) 6px minmax(180px, ${rightSplitFr}fr)`
              : isBottomSpanChanges
                ? `${safeSidebar}px 6px ${safeChanges}px 6px minmax(0px, 1fr) 6px min(${maxRightSplitWidth}, calc((100% - ${safeSidebar + 6}px) * ${rightSplitShare}))`
                : `${safeSidebar}px 6px ${safeChanges}px 6px minmax(0px, 1fr) 6px min(${maxRightSplitWidth}, calc(100% * ${rightSplitShare}))`
            : `${safeSidebar}px 6px ${safeChanges}px 6px minmax(0, 1fr)`;

        const activeBottomHeight =
          isBottom && activeBottomTab === "history" && Boolean(activeRepo)
            ? historyHeight
            : terminalHeight;

        const bottomHeight = isBottomCollapsed ? 36 : activeBottomHeight;
        const gridTemplateRows = !hasBottomRow
          ? "auto minmax(0, 1fr)"
          : isBottomCollapsed
            ? "auto minmax(0, 1fr) 0px 36px"
            : `auto minmax(0, 1fr) 6px ${bottomHeight}px`;

        const sidebarGridStyle: React.CSSProperties = {
          gridColumn: "1",
          gridRow: !hasBottomRow || isBottomSpanWindow ? "1 / span 2" : "1 / span 4",
        };

        const vResizerSidebarStyle: React.CSSProperties = {
          gridColumn: "2",
          gridRow: !hasBottomRow || isBottomSpanWindow ? "1 / span 2" : "1 / span 4",
        };

        const toolbarGridStyle: React.CSSProperties = {
          gridColumn: has7Cols ? "3 / span 5" : "3 / span 3",
          gridRow: "1",
        };

        const changesGridStyle: React.CSSProperties = {
          gridColumn: "3",
          gridRow: isBottomSpanRight ? "2 / span 3" : "2",
        };

        const vResizer1Style: React.CSSProperties = {
          gridColumn: "4",
          gridRow: isBottomSpanRight ? "2 / span 3" : "2",
        };

        const diffGridStyle: React.CSSProperties = {
          gridColumn: isSplitMode ? "5 / span 3" : "5",
          gridRow: "2",
        };

        const resizer2Style: React.CSSProperties = !isBottom
          ? { gridColumn: "6", gridRow: hasBottomRow ? "2 / span 3" : "2" }
          : {
              gridColumn: isBottomSpanRight
                ? isSplitMode
                  ? "5 / span 3"
                  : "5"
                : isBottomSpanChanges
                  ? isSplitMode
                    ? "3 / span 5"
                    : "3 / span 3"
                  : isSplitMode
                    ? "1 / span 7"
                    : "1 / span 5",
              gridRow: "3",
              display: isBottomCollapsed ? "none" : undefined,
            };

        const bottomLeftSpanColumn = !activeRepo
          ? isBottomSpanWindow ? "1 / -1" : "3 / -1"
          : isBottomSpanRight
          ? "5"
          : isBottomSpanChanges
            ? "3 / span 3"
            : "1 / span 5";

        const historyGridStyle: React.CSSProperties = !isBottom
          ? { gridColumn: "7", gridRow: hasBottomRow ? "2 / span 3" : "2" }
          : { gridColumn: bottomLeftSpanColumn, gridRow: "4" };

        const splitBottomResizerStyle: React.CSSProperties = {
          gridColumn: "6",
          gridRow: "4",
        };

        const bottomTerminalWhenRightResizerStyle: React.CSSProperties = {
          gridColumn: bottomLeftSpanColumn,
          gridRow: "3",
        };

        const bottomDockGridStyle: React.CSSProperties = isSplitMode
          ? { gridColumn: "7", gridRow: "4" }
          : { gridColumn: bottomLeftSpanColumn, gridRow: "4" };

        const showTerminalInBottomDock =
          (isBottom &&
            (activeBottomTab === "terminal" ||
              activeBottomTab === "split" ||
              !activeRepo)) ||
          (!isBottom && terminalOpenWhenRight);

        const showHistoryInBottomDock =
          isBottom &&
          (activeBottomTab === "history" || activeBottomTab === "split") &&
          Boolean(activeRepo);

        return (
          <div
            className="grid min-h-0 flex-1 w-full overflow-hidden"
            style={{
              gridTemplateColumns,
              gridTemplateRows,
              overflowX: "clip",
            }}
            onScroll={(e) => {
              if (e.currentTarget.scrollLeft !== 0) {
                e.currentTarget.scrollLeft = 0;
              }
            }}
          >
            {/* Pane 0: Repo Sidebar */}
            <div style={sidebarGridStyle} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
              <RepoSidebar
                onAddRepo={triggerRefresh}
                onRepoMutated={triggerRefresh}
              />
            </div>

            {/* Resizer 0: Repo Sidebar Width Resizer */}
            <ResizeHandle
              style={vResizerSidebarStyle}
              orientation="vertical"
              onResize={(deltaX) => {
                const maxAllowedSidebar = !isBottom
                  ? Math.max(
                      MIN_SIDEBAR,
                      windowWidth - safeChanges - safeHistory - TOTAL_RESIZERS - MIN_DIFF,
                    )
                  : Math.max(
                      MIN_SIDEBAR,
                      windowWidth - safeChanges - 12 - MIN_DIFF,
                    );
                const maxW = Math.min(450, maxAllowedSidebar);
                setSidebarWidth((w) => Math.max(MIN_SIDEBAR, Math.min(maxW, w + deltaX)));
              }}
            />

            {!activeRepo && (
              <div style={{ gridColumn: "3 / -1", gridRow: "1 / span 2" }} className="min-h-0 min-w-0 overflow-hidden">
                <WorkspaceWelcome loading={!reposLoaded} onAdded={triggerRefresh} />
              </div>
            )}

            {activeRepo && <>
            {/* Top Row: Git operations toolbar */}
            <div style={toolbarGridStyle} className="min-w-0">
              <RepoToolbar
                refreshKey={refreshKey}
                onRefresh={triggerRefresh}
                isRepoReady={isRepoReady}
                onInspectCommitDiff={(context) => {
                  setCommitDiffContext({
                    commitId: context.commitId,
                    parentId: context.parentId,
                    summary: context.summary,
                    files: context.files,
                    focusFile: context.focusFile ?? "",
                  });
                  if (context.focusFile) setFocusFile(context.focusFile);
                  setViewMode("changes");
                }}
              />
            </div>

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
                        onClick={() => setViewMode("search")}
                        className={cn(
                          "flex items-center gap-1.5 px-2.5 py-0.5 rounded text-xs font-medium transition-colors cursor-pointer",
                          viewMode === "search"
                            ? "bg-background text-foreground shadow-xs font-semibold"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <Search className="size-3 text-sky-500" />
                        <span>{t("workspace.search", "Search")}</span>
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
                        key={activeRepoId ?? "no-repo"}
                        refreshKey={explorerRefreshKey}
                        onRefresh={triggerRefresh}
                        onViewDiff={(p) => {
                          setFocusFile(p);
                          setViewMode("changes");
                        }}
                      />
                    ) : viewMode === "search" ? (
                      <SearchPane
                        key={activeRepoId ?? "no-repo"}
                        repoPath={activeRepo?.path ?? ""}
                      />
                    ) : (
                      <Suspense fallback={<div className="flex-1 bg-background" />}>
                        <SftpPane key={activeRepoId ?? "no-repo"} />
                      </Suspense>
                    )}
                  </div>
                </div>

                {/* Resizer 1: Changes Width Resizer */}
                <ResizeHandle
                  style={vResizer1Style}
                  orientation="vertical"
                  onResize={(deltaX) => {
                    const maxAllowedChanges = !isBottom
                      ? Math.max(
                          MIN_CHANGES,
                          windowWidth - safeSidebar - safeHistory - TOTAL_RESIZERS - MIN_DIFF,
                        )
                      : Math.max(
                          MIN_CHANGES,
                          windowWidth - safeSidebar - 12 - MIN_DIFF,
                        );
                    const maxW = Math.min(550, maxAllowedChanges);
                    setChangesWidth((w) =>
                      Math.max(MIN_CHANGES, Math.min(maxW, w + deltaX)),
                    );
                  }}
                />

                {/* Pane 2: Diff Pane / Code Editor Pane */}
                <div
                  style={diffGridStyle}
                  data-drop-zone={viewMode === "explorer" ? "workspace-editor" : undefined}
                  onDragOver={(e) => {
                    if (viewMode === "explorer" && activeRepo?.path) {
                      e.preventDefault();
                      useDropRoutingStore.getState().setActiveTarget({
                        type: "explorer",
                        repoPath: activeRepo.path,
                        folderPath: "",
                        isWorkspaceDrop: true,
                      });
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      const cur = useDropRoutingStore.getState().activeTarget;
                      if (cur?.type === "explorer" && cur.isWorkspaceDrop) {
                        useDropRoutingStore.getState().setActiveTarget(null);
                      }
                    }
                  }}
                  className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden"
                >
                  {/* Drop Overlay when dragging files over Editor Workspace */}
                  <AnimatePresence>
                    {viewMode === "explorer" && isWorkspaceEditorDropActive && (
                      <motion.div
                        initial={{ opacity: 0, scale: 0.98 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.98 }}
                        transition={{ duration: 0.15 }}
                        className="pointer-events-none absolute inset-3 z-50 flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-primary bg-background/90 p-6 text-center shadow-2xl backdrop-blur-sm"
                      >
                        <div className="flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                          <FolderPlus className="size-8 animate-bounce" />
                        </div>
                        <div className="space-y-1">
                          <p className="text-sm font-semibold text-foreground">
                            {t("editor.dropToRootTitle", "Copy into project root")}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {t(
                              "editor.dropToRootHint",
                              "Drop files or folders to add into {{name}}",
                              { name: activeRepo?.name ?? "" },
                            )}
                          </p>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {viewMode === "changes" ? (
                    <Suspense fallback={<div className="flex-1 bg-background" />}>
                      <DiffPane
                        repoPath={activeRepo?.path ?? ""}
                        refreshKey={refreshKey}
                        target={diffTarget}
                        onTargetChange={setDiffTarget}
                        onRefresh={triggerRefresh}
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
                        isGitRepo={isGitRepo}
                        onEditFile={(p) => {
                          openFile(p);
                          setViewMode("explorer");
                        }}
                      />
                    </Suspense>
                  ) : (
                    <Suspense fallback={<div className="flex-1 bg-background" />}>
                      <EditorPane
                        repoPath={activeRepo?.path ?? ""}
                        refreshKey={refreshKey}
                        onViewDiff={(p) => {
                          setFocusFile(p);
                          setViewMode("changes");
                        }}
                        onFileSaved={triggerRefresh}
                      />
                    </Suspense>
                  )}
                </div>

                {/* Resizer 2: History/Bottom Dock Resizer (Vertical in right mode, Horizontal in bottom mode) */}
                <ResizeHandle
                  style={resizer2Style}
                  orientation={isBottom ? "horizontal" : "vertical"}
                  onResize={(delta) => {
                    if (isBottom) {
                      if (activeBottomTab === "history" && Boolean(activeRepo)) {
                        setHistoryHeight((h) =>
                          Math.max(140, Math.min(650, h - delta)),
                        );
                      } else if (activeBottomTab === "split" && Boolean(activeRepo)) {
                        setTerminalHeight((h) => {
                          const next = Math.max(140, Math.min(650, h - delta));
                          setHistoryHeight(next);
                          return next;
                        });
                      } else {
                        setTerminalHeight((h) =>
                          Math.max(140, Math.min(650, h - delta)),
                        );
                      }
                    } else {
                    const maxAllowedHistory = Math.max(
                      MIN_HISTORY,
                      windowWidth - safeSidebar - safeChanges - TOTAL_RESIZERS - MIN_DIFF,
                    );
                    const maxW = Math.min(650, maxAllowedHistory);
                    setHistoryWidth((w) =>
                      Math.max(MIN_HISTORY, Math.min(maxW, w - delta)),
                    );
                    }
                  }}
                />

                {/* Pane 3: History Pane */}
                <div
                  style={historyGridStyle}
                  className={cn(
                    "flex flex-col min-w-0 min-h-0 overflow-hidden bg-background",
                    isBottom
                      ? showHistoryInBottomDock
                        ? "border-t border-border/60"
                        : "hidden"
                      : "h-full shrink-0",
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
                    isSplitMode={isSplitMode}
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

            </>}

                {!activeRepo && isBottom && !isBottomCollapsed && (
                  <ResizeHandle
                    style={{ gridColumn: bottomLeftSpanColumn, gridRow: "3" }}
                    orientation="horizontal"
                    onResize={(delta) => setTerminalHeight((h) => Math.max(140, Math.min(650, h - delta)))}
                  />
                )}

                {/* Vertical Resizer between History (Left) and Terminal (Right) in Bottom Split Mode */}
                {isSplitMode && (
                  <ResizeHandle
                    style={splitBottomResizerStyle}
                    orientation="vertical"
                    onResize={(deltaX) => {
                      const approxTotalWidth = Math.max(
                        400,
                        window.innerWidth -
                          (isBottomSpanWindow ? 0 : sidebarWidth) -
                          (isBottomSpanRight ? changesWidth : 0),
                      );
                      setBottomSplitRatio((r) => r + deltaX / approxTotalWidth);
                    }}
                  />
                )}

                {/* Horizontal Resizer for Bottom Terminal when History is docked on the Right */}
                {!isBottom && terminalOpenWhenRight && (
                  <ResizeHandle
                    style={bottomTerminalWhenRightResizerStyle}
                    orientation="horizontal"
                    onResize={(delta) => {
                      setTerminalHeight((h) =>
                        Math.max(140, Math.min(650, h - delta)),
                      );
                    }}
                  />
                )}

                {/* Pane 4: Persistent Integrated Terminal Dock */}
                <div
                  style={bottomDockGridStyle}
                  className={cn(
                    "flex flex-col min-w-0 min-h-0 overflow-hidden bg-background border-t border-border/60",
                    showTerminalInBottomDock ? "flex" : "hidden",
                  )}
                >
                  {(hasEverOpenedTerminal || showTerminalInBottomDock) && (
                    <Suspense fallback={<div className="flex-1 bg-background" />}>
                      <TerminalPane
                        repoPath={activeRepo?.path ?? ""}
                        repoName={activeRepo?.name}
                        isSharedBottomDock={isBottom && Boolean(activeRepo)}
                        isSplitMode={isSplitMode}
                        bottomSpan={historyBottomSpan}
                        onToggleBottomSpan={toggleBottomSpan}
                        isCollapsed={isBottomCollapsed}
                        onToggleCollapse={() => setHistoryCollapsed((c) => !c)}
                        onCloseWhenRight={() => setTerminalOpenWhenRight(false)}
                        isVisible={showTerminalInBottomDock}
                      />
                    </Suspense>
                  )}
                </div>
              </div>
            );
          })()}

      <AccountSwitcher />
      {hasOpenedSettings && (
        <Suspense fallback={null}>
          <SettingsDialog
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
          />
        </Suspense>
      )}
      {hasOpenedShare && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}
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
