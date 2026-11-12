import { useEffect, useRef, useState, useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  Terminal as TerminalIcon,
  History as HistoryIcon,
  Plus,
  ChevronDown,
  ChevronUp,
  X,
  RotateCcw,
  Trash2,
  Maximize2,
  Minimize2,
  Search,
  FolderOutput,
  Check,
  Eraser,
  ArrowUp,
  ArrowDown,
  Server,
  Columns2,
  PanelRight,
  ArrowLeftToLine,
} from "lucide-react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon } from "@xterm/addon-search";
import "@xterm/xterm/css/xterm.css";

import * as ipc from "@/lib/ipc";
import { useTerminalStore, type TerminalTabSession } from "@/features/terminal/store";
import { useSftpStore } from "@/features/sftp/store";
import { useRepoStore } from "@/features/repos/store";
import { type HistoryBottomSpan } from "@/app/settings";
import { useIsDark } from "@/app/theme";
import { ResizeHandle } from "@/components/ResizeHandle";
import { cn } from "@/lib/utils";
import { notify } from "@/lib/toast";

interface TerminalPaneProps {
  repoPath: string;
  repoName?: string;
  historyCount?: number;
  /** Whether History is also docked at the bottom (sharing the bottom dock) */
  isSharedBottomDock: boolean;
  /** Whether History and Terminal are currently displayed side-by-side in the bottom dock */
  isSplitMode?: boolean;
  bottomSpan: HistoryBottomSpan;
  onToggleBottomSpan: () => void;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  onCloseWhenRight?: () => void;
  isVisible: boolean;
}

interface XtermEntry {
  term: Terminal;
  fitAddon: FitAddon;
  searchAddon: SearchAddon;
  containerEl: HTMLDivElement;
  resizeObserver: ResizeObserver;
  spawnedRestartCount: number;
  dispose: () => void;
}

const DARK_TERMINAL_THEME: ITheme = {
  background: "#0b0f17",
  foreground: "#e2e8f0",
  cursor: "#38bdf8",
  cursorAccent: "#0b0f17",
  selectionBackground: "rgba(56, 189, 248, 0.28)",
  selectionForeground: "#ffffff",
  black: "#1e293b",
  red: "#f87171",
  green: "#4ade80",
  yellow: "#facc15",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#22d3ee",
  white: "#f1f5f9",
  brightBlack: "#64748b",
  brightRed: "#fca5a5",
  brightGreen: "#86efac",
  brightYellow: "#fde047",
  brightBlue: "#93c5fd",
  brightMagenta: "#d8b4fe",
  brightCyan: "#67e8f9",
  brightWhite: "#ffffff",
};

const LIGHT_TERMINAL_THEME: ITheme = {
  background: "#ffffff",
  foreground: "#1e293b",
  cursor: "#0284c7",
  cursorAccent: "#ffffff",
  selectionBackground: "rgba(2, 132, 199, 0.22)",
  selectionForeground: "#0f172a",
  black: "#0f172a",
  red: "#dc2626",
  green: "#16a34a",
  yellow: "#ca8a04",
  blue: "#2563eb",
  magenta: "#9333ea",
  cyan: "#0891b2",
  white: "#e2e8f0",
  brightBlack: "#475569",
  brightRed: "#ef4444",
  brightGreen: "#22c55e",
  brightYellow: "#eab308",
  brightBlue: "#3b82f6",
  brightMagenta: "#a855f7",
  brightCyan: "#06b6d4",
  brightWhite: "#f8fafc",
};

function buildCdCommand(shellId: string, targetPath: string): string {
  const escaped = targetPath.replace(/"/g, '\\"');
  if (shellId === "cmd") {
    return `cd /d "${escaped}"\r`;
  }
  if (shellId === "git-bash" || shellId === "bash") {
    const posixLike = targetPath.replace(/\\/g, "/");
    return `cd "${posixLike}"\r`;
  }
  if (shellId === "wsl") {
    const driveMatch = /^([a-zA-Z]):[\\/](.*)$/.exec(targetPath);
    if (driveMatch) {
      const drive = driveMatch[1].toLowerCase();
      const rest = driveMatch[2].replace(/\\/g, "/");
      return `cd "/mnt/${drive}/${rest}"\r`;
    }
    return `cd "${escaped}"\r`;
  }
  return `Set-Location -LiteralPath "${escaped}"\r`;
}

export function TerminalPane({
  repoPath,
  repoName,
  historyCount = 0,
  isSharedBottomDock,
  isSplitMode = false,
  bottomSpan,
  onToggleBottomSpan,
  isCollapsed,
  onToggleCollapse,
  onCloseWhenRight,
  isVisible,
}: TerminalPaneProps) {
  const { t } = useTranslation();
  const isDark = useIsDark();

  const shells = useTerminalStore((s) => s.shells);
  const shellsLoaded = useTerminalStore((s) => s.shellsLoaded);
  const preferredShellId = useTerminalStore((s) => s.preferredShellId);
  const sessions = useTerminalStore((s) => s.sessions);
  const activeSessionId = useTerminalStore((s) => s.activeSessionId);
  const focusTrigger = useTerminalStore((s) => s.focusTrigger);
  const showSessionList = useTerminalStore((s) => s.showSessionList);
  const sessionListWidth = useTerminalStore((s) => s.sessionListWidth);

  const loadShells = useTerminalStore((s) => s.loadShells);
  const setPreferredShellId = useTerminalStore((s) => s.setPreferredShellId);
  const createSession = useTerminalStore((s) => s.createSession);
  const createSshSession = useTerminalStore((s) => s.createSshSession);
  const restartSession = useTerminalStore((s) => s.restartSession);
  const closeSession = useTerminalStore((s) => s.closeSession);
  const setActiveSession = useTerminalStore((s) => s.setActiveSession);
  const setActiveBottomTab = useTerminalStore((s) => s.setActiveBottomTab);
  const toggleSplitMode = useTerminalStore((s) => s.toggleSplitMode);
  const setShowSessionList = useTerminalStore((s) => s.setShowSessionList);
  const setSessionListWidth = useTerminalStore((s) => s.setSessionListWidth);
  const updateSessionMeta = useTerminalStore((s) => s.updateSessionMeta);
  const markSessionExited = useTerminalStore((s) => s.markSessionExited);

  const sftpProfiles = useSftpStore((s) => s.profiles);
  const sftpServers = useSftpStore((s) => s.servers);
  const loadSftpProfiles = useSftpStore((s) => s.loadProfiles);
  const loadSftpServers = useSftpStore((s) => s.loadServers);
  const activeRepoId = useRepoStore((s) => s.activeRepoId);

  const [shellMenuOpen, setShellMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const shellMenuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const viewportHostRef = useRef<HTMLDivElement>(null);
  const xtermMapRef = useRef<Map<string, XtermEntry>>(new Map());

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;

  // Load available shells on mount
  useEffect(() => {
    if (!shellsLoaded) {
      void loadShells();
    }
  }, [shellsLoaded, loadShells]);

  // Close shell dropdown when clicking outside
  useEffect(() => {
    if (!shellMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (shellMenuRef.current && !shellMenuRef.current.contains(e.target as Node)) {
        setShellMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [shellMenuOpen]);

  // Subscribe globally to PTY output and exit events from Tauri backend
  useEffect(() => {
    let unlistenOutput: (() => void) | null = null;
    let unlistenExit: (() => void) | null = null;
    let cancelled = false;

    void ipc
      .onTerminalOutput((payload) => {
        const entry = xtermMapRef.current.get(payload.session_id);
        if (entry && payload.data) {
          entry.term.write(payload.data);
        }
      })
      .then((u) => {
        if (cancelled) u();
        else unlistenOutput = u;
      });

    void ipc
      .onTerminalExit((payload) => {
        markSessionExited(payload.session_id, payload.exit_code);
        const entry = xtermMapRef.current.get(payload.session_id);
        if (entry) {
          const codeText = payload.exit_code !== null ? ` (code ${payload.exit_code})` : "";
          entry.term.writeln(
            `\r\n\x1b[90m[Process exited${codeText}. Press Enter to restart]\x1b[0m`,
          );
        }
      })
      .then((u) => {
        if (cancelled) u();
        else unlistenExit = u;
      });

    return () => {
      cancelled = true;
      unlistenOutput?.();
      unlistenExit?.();
    };
  }, [markSessionExited]);

  // Auto-create first session when TerminalPane becomes visible and has no sessions
  useEffect(() => {
    if (!isVisible || isCollapsed || !shellsLoaded) return;
    if (sessions.length === 0) {
      createSession({
        cwd: repoPath || undefined,
        repoName: repoName || undefined,
      });
    }
  }, [isVisible, isCollapsed, shellsLoaded, sessions.length, createSession, repoPath, repoName]);

  // Sync theme changes to all mounted xterm instances
  useEffect(() => {
    const theme = isDark ? DARK_TERMINAL_THEME : LIGHT_TERMINAL_THEME;
    for (const entry of xtermMapRef.current.values()) {
      entry.term.options.theme = theme;
    }
  }, [isDark]);

  // Helper to spawn or respawn backend PTY for a session
  const spawnBackendPty = useCallback(
    async (session: TerminalTabSession, entry: XtermEntry) => {
      try {
        entry.fitAddon.fit();
      } catch {
        /* ignore if hidden */
      }
      const cols = Math.max(20, entry.term.cols || 80);
      const rows = Math.max(5, entry.term.rows || 24);

      try {
        if (session.isSsh) {
          entry.term.writeln(
            `\x1b[90mConnecting to SSH (${session.title})...\x1b[0m`,
          );
          const info = await ipc.terminal.createSsh({
            session_id: session.id,
            profile_id: session.sftpProfileId ?? null,
            server_id: session.sftpServerId ?? null,
            remote_path: session.cwd || null,
            cols,
            rows,
          });
          updateSessionMeta(session.id, {
            shellId: info.shell_id,
            shellName: info.shell_name,
            cwd: info.cwd,
            exited: false,
            exitCode: null,
          });
          return;
        }

        const info = await ipc.terminal.create({
          session_id: session.id,
          cwd: session.cwd || repoPath || null,
          shell_id: session.shellId || null,
          cols,
          rows,
        });
        updateSessionMeta(session.id, {
          shellId: info.shell_id,
          shellName: info.shell_name,
          cwd: info.cwd,
          exited: false,
          exitCode: null,
        });
      } catch (err) {
        entry.term.writeln(
          `\x1b[31mFailed to launch terminal process: ${String(err)}\x1b[0m`,
        );
        markSessionExited(session.id, 1);
        notify.error(err);
      }
    },
    [repoPath, updateSessionMeta, markSessionExited],
  );

  // Manage xterm instances lifecycle based on `sessions` list
  useEffect(() => {
    const host = viewportHostRef.current;
    if (!host) return;

    const currentIds = new Set(sessions.map((s) => s.id));

    // 1. Dispose removed sessions
    for (const [id, entry] of xtermMapRef.current.entries()) {
      if (!currentIds.has(id)) {
        entry.dispose();
        xtermMapRef.current.delete(id);
      }
    }

    // 2. Create or restart sessions
    for (const session of sessions) {
      const existing = xtermMapRef.current.get(session.id);
      if (existing) {
        if (existing.spawnedRestartCount !== session.restartCount) {
          existing.spawnedRestartCount = session.restartCount;
          existing.term.clear();
          existing.term.writeln("\x1b[90m[Restarting session...]\x1b[0m");
          void spawnBackendPty(session, existing);
        }
        continue;
      }

      const containerEl = document.createElement("div");
      containerEl.className = "h-full w-full overflow-hidden px-2 py-1";
      containerEl.style.display = session.id === activeSessionId ? "block" : "none";
      host.appendChild(containerEl);

      const term = new Terminal({
        cursorBlink: true,
        cursorStyle: "bar",
        fontFamily:
          "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, 'Courier New', monospace",
        fontSize: 13,
        lineHeight: 1.25,
        scrollback: 5000,
        allowProposedApi: true,
        theme: isDark ? DARK_TERMINAL_THEME : LIGHT_TERMINAL_THEME,
      });

      const fitAddon = new FitAddon();
      const searchAddon = new SearchAddon();
      const webLinksAddon = new WebLinksAddon((_event, uri) => {
        void import("@tauri-apps/plugin-shell")
          .then(({ open }) => open(uri))
          .catch(() => window.open(uri, "_blank"));
      });

      term.loadAddon(fitAddon);
      term.loadAddon(searchAddon);
      term.loadAddon(webLinksAddon);
      term.open(containerEl);

      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== "keydown") return true;
        const ctrlOrMeta = ev.ctrlKey || ev.metaKey;

        if (ctrlOrMeta && (ev.key === "`" || ev.key === "~" || ev.code === "Backquote")) {
          return false;
        }
        if (ctrlOrMeta && !ev.shiftKey && ev.key.toLowerCase() === "k") {
          return false;
        }
        if (ctrlOrMeta && ev.shiftKey && ev.key.toLowerCase() === "f") {
          return false;
        }
        if (ctrlOrMeta && !ev.shiftKey && ev.key.toLowerCase() === "f") {
          ev.preventDefault();
          setSearchOpen(true);
          setTimeout(() => searchInputRef.current?.focus(), 20);
          return false;
        }
        if (ctrlOrMeta && !ev.shiftKey && ev.key.toLowerCase() === "c") {
          if (term.hasSelection()) {
            const selected = term.getSelection();
            if (selected) {
              void navigator.clipboard.writeText(selected);
              term.clearSelection();
            }
            return false;
          }
          return true;
        }
        if (ctrlOrMeta && ev.shiftKey && ev.key.toLowerCase() === "c") {
          if (term.hasSelection()) {
            void navigator.clipboard.writeText(term.getSelection());
            term.clearSelection();
          }
          return false;
        }
        if (ctrlOrMeta && ev.key.toLowerCase() === "v") {
          ev.preventDefault();
          void navigator.clipboard
            .readText()
            .then((text) => {
              if (text) {
                // Let xterm normalize CRLF/LF and honor the shell's bracketed paste mode.
                term.paste(text);
              }
            })
            .catch(() => {});
          return false;
        }

        return true;
      });

      const onContextMenu = (e: MouseEvent) => {
        e.preventDefault();
        if (term.hasSelection()) {
          const sel = term.getSelection();
          if (sel) {
            void navigator.clipboard.writeText(sel);
            term.clearSelection();
            notify.success(t("terminal.copied", "Copied selection to clipboard"));
          }
        } else {
          void navigator.clipboard
            .readText()
            .then((text) => {
              if (text) {
                // Let xterm normalize CRLF/LF and honor the shell's bracketed paste mode.
                term.paste(text);
              }
            })
            .catch(() => {});
        }
      };
      containerEl.addEventListener("contextmenu", onContextMenu);

      const dataDisposable = term.onData((data) => {
        const currentSess = useTerminalStore
          .getState()
          .sessions.find((s) => s.id === session.id);
        if (currentSess?.exited) {
          if (data === "\r" || data === "\n") {
            useTerminalStore.getState().restartSession(session.id);
          }
          return;
        }
        void ipc.terminal.write(session.id, data).catch(() => {});
      });

      let resizeFrame: number | null = null;
      const resizeObserver = new ResizeObserver(() => {
        if (containerEl.style.display === "none" || containerEl.clientHeight === 0) {
          return;
        }
        if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
        resizeFrame = requestAnimationFrame(() => {
          try {
            fitAddon.fit();
            if (term.cols > 0 && term.rows > 0) {
              void ipc.terminal.resize(session.id, term.cols, term.rows).catch(() => {});
            }
          } catch {
            /* ignore */
          }
        });
      });
      resizeObserver.observe(containerEl);

      const entry: XtermEntry = {
        term,
        fitAddon,
        searchAddon,
        containerEl,
        resizeObserver,
        spawnedRestartCount: session.restartCount,
        dispose: () => {
          if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
          resizeObserver.disconnect();
          dataDisposable.dispose();
          containerEl.removeEventListener("contextmenu", onContextMenu);
          term.dispose();
          containerEl.remove();
        },
      };

      xtermMapRef.current.set(session.id, entry);
      void spawnBackendPty(session, entry);
    }
  }, [sessions, activeSessionId, isDark, spawnBackendPty, t]);

  // Refit active terminal when visibility, split mode, or session list sidebar toggles
  useEffect(() => {
    for (const [id, entry] of xtermMapRef.current.entries()) {
      const isCurrent = id === activeSessionId;
      entry.containerEl.style.display = isCurrent ? "block" : "none";
      if (isCurrent && isVisible && !isCollapsed) {
        requestAnimationFrame(() => {
          try {
            entry.fitAddon.fit();
            if (entry.term.cols > 0 && entry.term.rows > 0) {
              void ipc.terminal.resize(id, entry.term.cols, entry.term.rows).catch(() => {});
            }
            entry.term.focus();
          } catch {
            /* ignore */
          }
        });
      }
    }
  }, [activeSessionId, isVisible, isCollapsed, isSplitMode, showSessionList, focusTrigger]);

  useEffect(() => {
    const map = xtermMapRef.current;
    return () => {
      for (const entry of map.values()) {
        entry.dispose();
      }
      map.clear();
    };
  }, []);

  const handleNewTerminal = (shellId?: string) => {
    if (isCollapsed) {
      onToggleCollapse();
    }
    createSession({
      cwd: repoPath || undefined,
      repoName: repoName || undefined,
      shellId,
    });
    setShellMenuOpen(false);
  };

  const handleCdToActiveRepo = () => {
    if (!activeSession || !repoPath) return;
    const cmd = buildCdCommand(activeSession.shellId, repoPath);
    void ipc.terminal.write(activeSession.id, cmd);
    updateSessionMeta(activeSession.id, {
      cwd: repoPath,
      repoName: repoName || undefined,
    });
    const entry = xtermMapRef.current.get(activeSession.id);
    entry?.term.focus();
  };

  const handleClearActive = () => {
    if (!activeSessionId) return;
    const entry = xtermMapRef.current.get(activeSessionId);
    if (entry) {
      entry.term.clear();
      entry.term.focus();
    }
  };

  const handleSearchNext = (direction: "next" | "prev") => {
    if (!activeSessionId || !searchQuery) return;
    const entry = xtermMapRef.current.get(activeSessionId);
    if (!entry) return;
    if (direction === "next") {
      entry.searchAddon.findNext(searchQuery);
    } else {
      entry.searchAddon.findPrevious(searchQuery);
    }
  };

  const isOutOfSyncWithRepo =
    !activeSession?.isSsh &&
    Boolean(repoPath) &&
    Boolean(activeSession?.cwd) &&
    activeSession!.cwd.replace(/\\/g, "/").toLowerCase() !==
      repoPath.replace(/\\/g, "/").toLowerCase();

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      {/* Top Header Toolbar (VS Code clean style — no tab clutter) */}
      <header className="flex h-9 shrink-0 items-center justify-between border-b border-border/60 bg-muted/20 px-3 text-xs font-medium text-muted-foreground select-none">
        {/* Left: VS Code Bottom Dock Tabs OR Split-Pane Title */}
        <div className="flex items-center gap-3 min-w-0">
          {isSharedBottomDock && !isSplitMode ? (
            <div className="flex items-center gap-4 h-9">
              <button
                type="button"
                onClick={() => {
                  setActiveBottomTab("history");
                  if (isCollapsed) onToggleCollapse();
                }}
                className="relative flex h-full items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <HistoryIcon className="size-3.5" />
                <span>{t("nav.history", "History")}</span>
                {historyCount > 0 && (
                  <span className="rounded-full bg-muted px-1.5 py-0.2 text-[10px] font-mono">
                    {historyCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (isCollapsed) onToggleCollapse();
                }}
                className="relative flex h-full items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-foreground cursor-pointer"
              >
                <TerminalIcon className="size-3.5 text-primary" />
                <span>{t("terminal.title", "Terminal")}</span>
                {sessions.length > 0 && (
                  <span className="rounded-full bg-primary/15 text-primary px-1.5 py-0.2 text-[10px] font-mono">
                    {sessions.length}
                  </span>
                )}
                <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary rounded-full" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 min-w-0">
              <TerminalIcon className="size-3.5 text-primary shrink-0" />
              <span className="font-semibold uppercase tracking-wider text-foreground shrink-0">
                {t("terminal.title", "Terminal")}
              </span>
              {sessions.length > 0 && (
                <span className="rounded-full bg-primary/15 text-primary px-1.5 py-0.2 text-[10px] font-mono shrink-0">
                  {sessions.length}
                </span>
              )}
            </div>
          )}

          {/* Active session quick badge in header */}
          {!isCollapsed && activeSession && (
            <div className="hidden sm:flex items-center gap-1.5 rounded bg-muted/50 px-2 py-0.5 text-[11px] text-foreground/90 min-w-0 max-w-[240px] border border-border/40">
              {activeSession.isSsh ? (
                <Server className="size-3 text-emerald-500 shrink-0" />
              ) : (
                <span
                  className={cn(
                    "size-1.5 rounded-full shrink-0",
                    activeSession.exited ? "bg-rose-500" : "bg-emerald-500",
                  )}
                />
              )}
              <span className="truncate font-medium">{activeSession.title}</span>
              {activeSession.repoName && (
                <span className="truncate text-[10px] text-muted-foreground font-mono">
                  • {activeSession.repoName}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Right: Clean Contextual Actions */}
        <div className="flex items-center gap-1 shrink-0">
          {/* Sync CWD to active repository if different */}
          {!isCollapsed && isOutOfSyncWithRepo && repoPath && (
            <button
              type="button"
              onClick={handleCdToActiveRepo}
              className="flex items-center gap-1 rounded bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/20 transition-colors cursor-pointer mr-1"
              title={t(
                "terminal.cdToRepoHint",
                "Chuyển thư mục của terminal hiện tại sang {{path}}",
                { path: repoPath },
              )}
            >
              <FolderOutput className="size-3" />
              <span className="max-w-[110px] truncate">
                cd {repoName || repoPath.split(/[\\/]/).pop()}
              </span>
            </button>
          )}

          {/* New Terminal (+) & Shell / SSH Selector Dropdown (▾) */}
          {!isCollapsed && (
            <div ref={shellMenuRef} className="relative flex items-center mr-0.5">
              <div className="flex items-center rounded border border-border/60 bg-background/80">
                <button
                  type="button"
                  onClick={() => handleNewTerminal()}
                  className="flex items-center gap-1 rounded-l px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                  title={t("terminal.newTerminal", "New Terminal")}
                >
                  <Plus className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShellMenuOpen((o) => {
                      const next = !o;
                      if (next) {
                        void loadSftpProfiles(activeRepoId);
                        void loadSftpServers();
                      }
                      return next;
                    });
                  }}
                  className="flex items-center rounded-r border-l border-border/60 px-1 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                  title={t("terminal.selectShell", "Select Shell Profile")}
                >
                  <ChevronDown className="size-3" />
                </button>
              </div>

              {shellMenuOpen && (
                <div
                  className="fixed z-50 mt-1 w-72 max-h-80 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-xl text-popover-foreground"
                  style={{
                    top: shellMenuRef.current
                      ? Math.max(
                          8,
                          shellMenuRef.current.getBoundingClientRect().bottom + 4 >
                            window.innerHeight - 260
                            ? shellMenuRef.current.getBoundingClientRect().top - 240
                            : shellMenuRef.current.getBoundingClientRect().bottom + 4,
                        )
                      : 100,
                    left: shellMenuRef.current
                      ? Math.min(
                          window.innerWidth - 295,
                          Math.max(8, shellMenuRef.current.getBoundingClientRect().right - 288),
                        )
                      : 100,
                  }}
                >
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {t("terminal.launchWithShell", "Launch Terminal with Shell")}
                  </div>
                  {shells.map((sh) => {
                    const isPref = sh.id === preferredShellId;
                    return (
                      <div
                        key={sh.id}
                        className="flex items-center justify-between rounded-md px-2 py-1.5 text-xs hover:bg-accent cursor-pointer group"
                        onClick={() => handleNewTerminal(sh.id)}
                      >
                        <div className="flex flex-col min-w-0">
                          <span className="font-medium text-foreground truncate">
                            {sh.name}
                          </span>
                          <span className="text-[10px] text-muted-foreground font-mono truncate">
                            {sh.path}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPreferredShellId(sh.id);
                          }}
                          title={
                            isPref
                              ? t("terminal.defaultShell", "Default shell")
                              : t("terminal.setDefaultShell", "Set as default shell")
                          }
                          className={cn(
                            "ml-2 rounded px-1.5 py-0.5 text-[10px] border transition-colors shrink-0",
                            isPref
                              ? "border-primary/40 bg-primary/10 text-primary font-semibold"
                              : "border-transparent text-muted-foreground opacity-0 group-hover:opacity-100 hover:border-border hover:bg-background",
                          )}
                        >
                          {isPref ? (
                            <span className="inline-flex items-center gap-0.5">
                              <Check className="size-2.5" />
                              {t("terminal.default", "Default")}
                            </span>
                          ) : (
                            t("terminal.setDefault", "Set default")
                          )}
                        </button>
                      </div>
                    );
                  })}

                  {(sftpProfiles.length > 0 || sftpServers.length > 0) && (
                    <>
                      <div className="my-1 h-px bg-border/60" />
                      <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-500">
                        {t("terminal.sshSftpHeader", "SSH Terminal (SFTP Servers)")}
                      </div>
                      {sftpProfiles.map((prof) => (
                        <div
                          key={`prof-${prof.id}`}
                          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent cursor-pointer"
                          onClick={() => {
                            createSshSession({
                              profileId: prof.id,
                              remotePath: prof.remote_path,
                              title: `SSH: ${prof.name}`,
                              hostLabel: prof.host,
                            });
                            setShellMenuOpen(false);
                          }}
                        >
                          <Server className="size-3.5 text-emerald-500 shrink-0" />
                          <div className="flex flex-col min-w-0 flex-1">
                            <span className="font-medium text-foreground truncate">
                              {prof.name}
                            </span>
                            <span className="text-[10px] text-muted-foreground font-mono truncate">
                              {prof.username}@{prof.host}:{prof.remote_path || "/"}
                            </span>
                          </div>
                        </div>
                      ))}
                      {sftpServers
                        .filter(
                          (srv) => !sftpProfiles.some((p) => p.server_id === srv.id),
                        )
                        .map((srv) => (
                          <div
                            key={`srv-${srv.id}`}
                            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent cursor-pointer"
                            onClick={() => {
                              createSshSession({
                                serverId: srv.id,
                                remotePath: "/",
                                title: `SSH: ${srv.name}`,
                                hostLabel: srv.host,
                              });
                              setShellMenuOpen(false);
                            }}
                          >
                            <Server className="size-3.5 text-sky-500 shrink-0" />
                            <div className="flex flex-col min-w-0 flex-1">
                              <span className="font-medium text-foreground truncate">
                                {srv.name}
                              </span>
                              <span className="text-[10px] text-muted-foreground font-mono truncate">
                                {srv.username}@{srv.host}:{srv.port}
                              </span>
                            </div>
                          </div>
                        ))}
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Find in Terminal */}
          {!isCollapsed && activeSession && (
            <button
              type="button"
              onClick={() => {
                setSearchOpen((v) => {
                  const next = !v;
                  if (next) {
                    setTimeout(() => searchInputRef.current?.focus(), 20);
                  }
                  return next;
                });
              }}
              className={cn(
                "rounded p-1 transition-colors cursor-pointer",
                searchOpen
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              title={t("terminal.find", "Find in Terminal (Ctrl+F)")}
            >
              <Search className="size-3.5" />
            </button>
          )}

          {/* Clear Buffer */}
          {!isCollapsed && activeSession && (
            <button
              type="button"
              onClick={handleClearActive}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
              title={t("terminal.clear", "Clear terminal buffer")}
            >
              <Eraser className="size-3.5" />
            </button>
          )}

          {/* Restart Active Session */}
          {!isCollapsed && activeSession && (
            <button
              type="button"
              onClick={() => restartSession(activeSession.id)}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
              title={t("terminal.restart", "Restart terminal session")}
            >
              <RotateCcw className="size-3.5" />
            </button>
          )}

          {/* Kill Active Session */}
          {!isCollapsed && activeSession && (
            <button
              type="button"
              onClick={() => void closeSession(activeSession.id)}
              className="rounded p-1 text-muted-foreground hover:bg-destructive/15 hover:text-destructive transition-colors cursor-pointer"
              title={t("terminal.kill", "Kill active terminal session")}
            >
              <Trash2 className="size-3.5" />
            </button>
          )}

          {/* Toggle Right-Side Session List (VS Code Process List) */}
          {!isCollapsed && sessions.length > 0 && (
            <button
              type="button"
              onClick={() => setShowSessionList((v) => !v)}
              className={cn(
                "rounded p-1 transition-colors cursor-pointer",
                showSessionList
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              title={t("terminal.toggleSessionList", "Toggle Terminal Session Sidebar")}
            >
              <PanelRight className="size-3.5" />
            </button>
          )}

          <div className="h-3.5 w-px bg-border/60 mx-0.5" />

          {/* Split View Toggle (View History & Terminal Side-by-Side) */}
          {isSharedBottomDock && (
            <button
              type="button"
              onClick={toggleSplitMode}
              className={cn(
                "rounded p-1 transition-colors cursor-pointer",
                isSplitMode
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              title={
                isSplitMode
                  ? t("terminal.exitSplitView", "Exit Side-by-Side Split View")
                  : t("terminal.splitWithHistory", "Split Side-by-Side (History + Terminal)")
              }
            >
              <Columns2 className="size-3.5" />
            </button>
          )}

          {/* Span Toggle (Under Diff ➔ Span Changes ➔ Span Full Window incl. RepoSidebar) */}
          <button
            type="button"
            onClick={onToggleBottomSpan}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
            title={
              bottomSpan === "right_of_changes"
                ? t("terminal.dockFullWidth", "Span across Changes & Diff panes")
                : bottomSpan === "full_width"
                  ? t("terminal.dockFullWindow", "Span across entire window (including Repo Sidebar)")
                  : t("terminal.dockUnderDiff", "Dock under Diff pane only")
            }
          >
            {bottomSpan === "right_of_changes" ? (
              <Maximize2 className="size-3.5" />
            ) : bottomSpan === "full_width" ? (
              <ArrowLeftToLine className="size-3.5 text-primary" />
            ) : (
              <Minimize2 className="size-3.5" />
            )}
          </button>

          {/* Collapse or Close Button */}
          {isSharedBottomDock ? (
            <button
              type="button"
              onClick={onToggleCollapse}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
              title={
                isCollapsed
                  ? t("terminal.expand", "Expand bottom panel")
                  : t("terminal.collapse", "Collapse bottom panel")
              }
            >
              {isCollapsed ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </button>
          ) : (
            onCloseWhenRight && (
              <button
                type="button"
                onClick={onCloseWhenRight}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                title={t("terminal.hide", "Hide Terminal (Ctrl+`)")}
              >
                <X className="size-3.5" />
              </button>
            )
          )}
        </div>
      </header>

      {/* Terminal Body: Left Xterm Viewport + Right Vertical Session List (VS Code style) */}
      <div
        className={cn(
          "relative flex-1 min-h-0 w-full overflow-hidden",
          isCollapsed ? "hidden" : "flex flex-row",
        )}
      >
        {/* Left: Xterm Canvas Area */}
        <div
          className="relative flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden"
          style={{
            backgroundColor: isDark
              ? DARK_TERMINAL_THEME.background
              : LIGHT_TERMINAL_THEME.background,
          }}
        >
          {/* Inline Search Overlay */}
          {searchOpen && (
            <div className="absolute right-4 top-2 z-30 flex items-center gap-1 rounded-md border border-border bg-popover/95 px-2 py-1 shadow-lg backdrop-blur-xs">
              <Search className="size-3.5 text-muted-foreground" />
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  if (activeSessionId && e.target.value) {
                    xtermMapRef.current
                      .get(activeSessionId)
                      ?.searchAddon.findNext(e.target.value);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleSearchNext(e.shiftKey ? "prev" : "next");
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setSearchOpen(false);
                    if (activeSessionId) {
                      xtermMapRef.current.get(activeSessionId)?.term.focus();
                    }
                  }
                }}
                placeholder={t("terminal.searchPlaceholder", "Find in terminal…")}
                className="w-44 bg-transparent text-xs text-foreground outline-none"
              />
              <button
                type="button"
                onClick={() => handleSearchNext("prev")}
                className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                title={t("terminal.prevMatch", "Previous match (Shift+Enter)")}
              >
                <ArrowUp className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleSearchNext("next")}
                className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                title={t("terminal.nextMatch", "Next match (Enter)")}
              >
                <ArrowDown className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(false);
                  if (activeSessionId) {
                    xtermMapRef.current.get(activeSessionId)?.term.focus();
                  }
                }}
                className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}

          {/* Empty State if all tabs were manually closed */}
          {sessions.length === 0 && (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 text-muted-foreground select-none">
              <TerminalIcon className="size-8 opacity-40" />
              <p className="text-xs">
                {t("terminal.noActiveSessions", "No active terminal sessions.")}
              </p>
              <button
                type="button"
                onClick={() => handleNewTerminal()}
                className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-xs hover:bg-primary/90 transition-colors cursor-pointer"
              >
                <Plus className="size-3.5" />
                <span>{t("terminal.newTerminal", "New Terminal")}</span>
              </button>
            </div>
          )}

          {/* Host container where xterm DOM nodes are mounted and persisted */}
          <div
            ref={viewportHostRef}
            className={cn(
              "flex-1 min-h-0 w-full overflow-hidden",
              sessions.length === 0 && "hidden",
            )}
          />
        </div>

        {/* Right: VS Code-style Resizable Vertical Session List Sidebar */}
        {showSessionList && sessions.length > 0 && (
          <>
            <ResizeHandle
              orientation="vertical"
              onResize={(deltaX) => {
                setSessionListWidth((w) => w - deltaX);
              }}
            />
            <aside
              style={{ width: sessionListWidth }}
              className="flex shrink-0 flex-col bg-card/30 select-none overflow-hidden"
            >
              <div className="flex-1 overflow-y-auto p-1 space-y-0.5 scrollbar-thin">
              {sessions.map((sess) => {
                const isActive = sess.id === activeSessionId;
                return (
                  <div
                    key={sess.id}
                    onClick={() => setActiveSession(sess.id)}
                    className={cn(
                      "group relative flex items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer overflow-hidden",
                      isActive
                        ? "bg-accent text-foreground font-medium"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                    )}
                    title={sess.cwd ? `${sess.title}\n${sess.cwd}` : sess.title}
                  >
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      {sess.isSsh ? (
                        <Server className="size-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <TerminalIcon
                          className={cn(
                            "size-3.5 shrink-0",
                            sess.exited
                              ? "text-rose-500"
                              : isActive
                                ? "text-primary"
                                : "text-muted-foreground",
                          )}
                        />
                      )}
                      <div className="flex flex-col min-w-0 flex-1 pr-0 group-hover:pr-11 transition-[padding] duration-150">
                        <span className="truncate leading-tight">{sess.title}</span>
                        {sess.repoName && (
                          <span className="truncate text-[10px] text-muted-foreground/80 font-mono leading-tight">
                            {sess.repoName}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Action buttons: only visible on hover like VS Code */}
                    <div
                      className={cn(
                        "absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5",
                        "opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto transition-opacity duration-150",
                      )}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          restartSession(sess.id);
                        }}
                        className="rounded p-1 text-muted-foreground/80 hover:bg-foreground/10 hover:text-foreground transition-colors cursor-pointer"
                        title={t("terminal.restart", "Restart")}
                      >
                        <RotateCcw className="size-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void closeSession(sess.id);
                        }}
                        className="rounded p-1 text-muted-foreground/80 hover:bg-destructive/20 hover:text-destructive transition-colors cursor-pointer"
                        title={t("terminal.closeTab", "Close terminal tab")}
                      >
                        <X className="size-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>
          </>
        )}
      </div>
    </div>
  );
}
