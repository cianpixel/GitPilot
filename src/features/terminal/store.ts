import { create } from "zustand";
import * as ipc from "@/lib/ipc";
import { STORAGE_KEYS } from "@/lib/storageKeys";
import { useSettingsStore } from "@/app/settings";

export type BottomDockTab = "history" | "terminal" | "split";

export interface TerminalTabSession {
  id: string;
  title: string;
  shellId: string;
  shellName: string;
  cwd: string;
  repoName?: string;
  isSsh?: boolean;
  sftpProfileId?: string;
  sftpServerId?: string;
  exited: boolean;
  exitCode: number | null;
  /** Bumped to force re-spawning the PTY inside the same tab */
  restartCount: number;
}

interface TerminalState {
  activeBottomTab: BottomDockTab;
  /** When History is docked on the Right, this controls whether the bottom Terminal dock is visible */
  terminalOpenWhenRight: boolean;
  /** Independent height for Terminal when active in bottom dock or when History is on the Right */
  terminalHeight: number;
  /** Horizontal split ratio (0.25 - 0.75) when activeBottomTab === "split" */
  bottomSplitRatio: number;
  /** Whether the right-side vertical session list (VS Code style) is visible */
  showSessionList: boolean;
  /** Resizable width (in px) of the right-side vertical session list */
  sessionListWidth: number;
  shells: ipc.ShellInfo[];
  shellsLoaded: boolean;
  preferredShellId: string | null;
  sessions: TerminalTabSession[];
  activeSessionId: string | null;
  focusTrigger: number;

  setActiveBottomTab: (tab: BottomDockTab) => void;
  toggleSplitMode: () => void;
  setTerminalOpenWhenRight: (open: boolean | ((prev: boolean) => boolean)) => void;
  setTerminalHeight: (height: number | ((prev: number) => number)) => void;
  setBottomSplitRatio: (ratio: number | ((prev: number) => number)) => void;
  setShowSessionList: (show: boolean | ((prev: boolean) => boolean)) => void;
  setSessionListWidth: (width: number | ((prev: number) => number)) => void;
  loadShells: () => Promise<ipc.ShellInfo[]>;
  setPreferredShellId: (shellId: string) => void;
  createSession: (opts?: {
    cwd?: string;
    repoName?: string;
    shellId?: string;
    title?: string;
  }) => string;
  createSshSession: (opts: {
    profileId?: string;
    serverId?: string;
    remotePath?: string;
    title: string;
    hostLabel?: string;
  }) => string;
  restartSession: (id: string) => void;
  closeSession: (id: string) => Promise<void>;
  closeAllSessions: () => Promise<void>;
  setActiveSession: (id: string) => void;
  updateSessionMeta: (
    id: string,
    patch: Partial<
      Pick<
        TerminalTabSession,
        "title" | "shellId" | "shellName" | "cwd" | "repoName" | "exited" | "exitCode"
      >
    >,
  ) => void;
  markSessionExited: (id: string, exitCode: number | null) => void;
  triggerFocus: () => void;
  toggleTerminalPanel: () => void;
  openTerminalPanel: () => void;
}

function readStoredBottomTab(): BottomDockTab {
  try {
    const v = localStorage.getItem(STORAGE_KEYS.BOTTOM_DOCK_ACTIVE_TAB);
    if (v === "terminal" || v === "split") return v;
    return "history";
  } catch {
    return "history";
  }
}

function readStoredOpenWhenRight(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEYS.TERMINAL_OPEN_WHEN_RIGHT) === "true";
  } catch {
    return false;
  }
}

function readStoredPreferredShell(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEYS.TERMINAL_PREFERRED_SHELL);
  } catch {
    return null;
  }
}

function readStoredTerminalHeight(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.TERMINAL_HEIGHT);
    const n = raw ? parseInt(raw, 10) : NaN;
    return Number.isFinite(n) ? Math.max(140, Math.min(650, n)) : 280;
  } catch {
    return 280;
  }
}

function readStoredSplitRatio(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.BOTTOM_SPLIT_RATIO);
    const n = raw ? parseFloat(raw) : NaN;
    return Number.isFinite(n) ? Math.max(0.25, Math.min(0.75, n)) : 0.5;
  } catch {
    return 0.5;
  }
}

function readStoredShowSessionList(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.TERMINAL_SHOW_SESSION_LIST);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

function readStoredSessionListWidth(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.TERMINAL_SESSION_LIST_WIDTH);
    const n = raw ? parseInt(raw, 10) : NaN;
    return Number.isFinite(n) ? Math.max(120, Math.min(420, n)) : 180;
  } catch {
    return 180;
  }
}

let sessionSeq = 1;

export const useTerminalStore = create<TerminalState>((set, get) => ({
  activeBottomTab: readStoredBottomTab(),
  terminalOpenWhenRight: readStoredOpenWhenRight(),
  terminalHeight: readStoredTerminalHeight(),
  bottomSplitRatio: readStoredSplitRatio(),
  showSessionList: readStoredShowSessionList(),
  sessionListWidth: readStoredSessionListWidth(),
  shells: [],
  shellsLoaded: false,
  preferredShellId: readStoredPreferredShell(),
  sessions: [],
  activeSessionId: null,
  focusTrigger: 0,

  setActiveBottomTab: (tab) => {
    try {
      localStorage.setItem(STORAGE_KEYS.BOTTOM_DOCK_ACTIVE_TAB, tab);
    } catch {
      /* ignore */
    }
    set({ activeBottomTab: tab });
  },

  toggleSplitMode: () => {
    const cur = get().activeBottomTab;
    const next: BottomDockTab = cur === "split" ? "terminal" : "split";
    get().setActiveBottomTab(next);
    const settings = useSettingsStore.getState();
    if (settings.historyPlacement === "bottom" && settings.historyCollapsed) {
      settings.setHistoryCollapsed(false);
    }
    get().triggerFocus();
  },

  setTerminalOpenWhenRight: (open) => {
    const next = typeof open === "function" ? open(get().terminalOpenWhenRight) : open;
    try {
      localStorage.setItem(STORAGE_KEYS.TERMINAL_OPEN_WHEN_RIGHT, String(next));
    } catch {
      /* ignore */
    }
    set({ terminalOpenWhenRight: next });
  },

  setTerminalHeight: (height) => {
    const next = Math.max(
      140,
      Math.min(650, typeof height === "function" ? height(get().terminalHeight) : height),
    );
    try {
      localStorage.setItem(STORAGE_KEYS.TERMINAL_HEIGHT, String(next));
    } catch {
      /* ignore */
    }
    set({ terminalHeight: next });
  },

  setBottomSplitRatio: (ratio) => {
    const next = Math.max(
      0.25,
      Math.min(0.75, typeof ratio === "function" ? ratio(get().bottomSplitRatio) : ratio),
    );
    try {
      localStorage.setItem(STORAGE_KEYS.BOTTOM_SPLIT_RATIO, String(next));
    } catch {
      /* ignore */
    }
    set({ bottomSplitRatio: next });
  },

  setShowSessionList: (show) => {
    const next = typeof show === "function" ? show(get().showSessionList) : show;
    try {
      localStorage.setItem(STORAGE_KEYS.TERMINAL_SHOW_SESSION_LIST, String(next));
    } catch {
      /* ignore */
    }
    set({ showSessionList: next });
  },

  setSessionListWidth: (width) => {
    const raw = typeof width === "function" ? width(get().sessionListWidth) : width;
    const next = Math.max(120, Math.min(420, Math.round(raw)));
    if (next === get().sessionListWidth) return;
    try {
      localStorage.setItem(STORAGE_KEYS.TERMINAL_SESSION_LIST_WIDTH, String(next));
    } catch {
      /* ignore */
    }
    set({ sessionListWidth: next });
  },

  loadShells: async () => {
    try {
      const shells = await ipc.terminal.listShells();
      const currentPref = get().preferredShellId;
      const validPref =
        currentPref && shells.some((s) => s.id === currentPref)
          ? currentPref
          : (shells.find((s) => s.is_default)?.id ?? shells[0]?.id ?? null);

      set({
        shells,
        shellsLoaded: true,
        preferredShellId: validPref,
      });
      return shells;
    } catch {
      set({ shellsLoaded: true });
      return [];
    }
  },

  setPreferredShellId: (shellId) => {
    try {
      localStorage.setItem(STORAGE_KEYS.TERMINAL_PREFERRED_SHELL, shellId);
    } catch {
      /* ignore */
    }
    set({ preferredShellId: shellId });
  },

  createSession: (opts) => {
    const state = get();
    const shellId =
      opts?.shellId ??
      state.preferredShellId ??
      state.shells.find((s) => s.is_default)?.id ??
      state.shells[0]?.id ??
      "powershell";

    const shellObj = state.shells.find((s) => s.id === shellId);
    const shellName = shellObj?.name ?? shellId;
    const id =
      (globalThis.crypto?.randomUUID?.() as string | undefined) ??
      `term-${Date.now()}-${sessionSeq++}`;

    const existingSameShellCount = state.sessions.filter((s) => s.shellId === shellId).length;
    const defaultTitle =
      existingSameShellCount > 0 ? `${shellName} #${existingSameShellCount + 1}` : shellName;

    const newSession: TerminalTabSession = {
      id,
      title: opts?.title ?? defaultTitle,
      shellId,
      shellName,
      cwd: opts?.cwd ?? "",
      repoName: opts?.repoName,
      exited: false,
      exitCode: null,
      restartCount: 0,
    };

    set({
      sessions: [...state.sessions, newSession],
      activeSessionId: id,
      focusTrigger: state.focusTrigger + 1,
    });

    return id;
  },

  createSshSession: (opts) => {
    get().openTerminalPanel();
    const state = get();
    const id =
      (globalThis.crypto?.randomUUID?.() as string | undefined) ??
      `term-ssh-${Date.now()}-${sessionSeq++}`;

    const newSession: TerminalTabSession = {
      id,
      title: opts.title,
      shellId: "ssh",
      shellName: opts.title,
      cwd: opts.remotePath ?? "/",
      repoName: opts.hostLabel,
      isSsh: true,
      sftpProfileId: opts.profileId,
      sftpServerId: opts.serverId,
      exited: false,
      exitCode: null,
      restartCount: 0,
    };

    set({
      sessions: [...state.sessions, newSession],
      activeSessionId: id,
      focusTrigger: state.focusTrigger + 1,
    });

    return id;
  },

  restartSession: (id) => {
    void ipc.terminal.kill(id).catch(() => {});
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id
          ? { ...s, exited: false, exitCode: null, restartCount: s.restartCount + 1 }
          : s,
      ),
      activeSessionId: id,
      focusTrigger: state.focusTrigger + 1,
    }));
  },

  closeSession: async (id) => {
    try {
      await ipc.terminal.kill(id);
    } catch {
      /* ignore */
    }
    set((state) => {
      const idx = state.sessions.findIndex((s) => s.id === id);
      const nextSessions = state.sessions.filter((s) => s.id !== id);
      let nextActive = state.activeSessionId;
      if (state.activeSessionId === id) {
        if (nextSessions.length === 0) {
          nextActive = null;
        } else {
          const fallbackIdx = Math.min(idx, nextSessions.length - 1);
          nextActive = nextSessions[Math.max(0, fallbackIdx)].id;
        }
      }
      return {
        sessions: nextSessions,
        activeSessionId: nextActive,
      };
    });
  },

  closeAllSessions: async () => {
    const ids = get().sessions.map((s) => s.id);
    set({ sessions: [], activeSessionId: null });
    await Promise.allSettled(ids.map((id) => ipc.terminal.kill(id)));
  },

  setActiveSession: (id) => {
    set((state) => ({
      activeSessionId: id,
      focusTrigger: state.focusTrigger + 1,
    }));
  },

  updateSessionMeta: (id, patch) => {
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    }));
  },

  markSessionExited: (id, exitCode) => {
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, exited: true, exitCode } : s,
      ),
    }));
  },

  triggerFocus: () => {
    set((state) => ({ focusTrigger: state.focusTrigger + 1 }));
  },

  openTerminalPanel: () => {
    const settings = useSettingsStore.getState();
    const state = get();
    if (settings.historyPlacement === "bottom") {
      if (state.activeBottomTab === "history") {
        state.setActiveBottomTab("terminal");
      }
      if (settings.historyCollapsed) {
        settings.setHistoryCollapsed(false);
      }
      state.triggerFocus();
    } else {
      state.setTerminalOpenWhenRight(true);
      state.triggerFocus();
    }
  },

  toggleTerminalPanel: () => {
    const settings = useSettingsStore.getState();
    const state = get();
    if (settings.historyPlacement === "bottom") {
      if (settings.historyCollapsed) {
        if (state.activeBottomTab === "history") {
          state.setActiveBottomTab("terminal");
        }
        settings.setHistoryCollapsed(false);
        state.triggerFocus();
      } else if (state.activeBottomTab === "history") {
        state.setActiveBottomTab("terminal");
        state.triggerFocus();
      } else if (state.activeBottomTab === "split") {
        // In split mode, Ctrl+` hides the Terminal half and keeps History open
        state.setActiveBottomTab("history");
      } else {
        settings.setHistoryCollapsed(true);
      }
    } else {
      if (!state.terminalOpenWhenRight) {
        state.setTerminalOpenWhenRight(true);
        state.triggerFocus();
      } else {
        state.setTerminalOpenWhenRight(false);
      }
    }
  },
}));
