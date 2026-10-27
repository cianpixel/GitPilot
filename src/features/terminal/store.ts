import { create } from "zustand";
import * as ipc from "@/lib/ipc";
import { STORAGE_KEYS } from "@/lib/storageKeys";
import { useSettingsStore } from "@/app/settings";

export type BottomDockTab = "history" | "terminal";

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
  shells: ipc.ShellInfo[];
  shellsLoaded: boolean;
  preferredShellId: string | null;
  sessions: TerminalTabSession[];
  activeSessionId: string | null;
  focusTrigger: number;

  setActiveBottomTab: (tab: BottomDockTab) => void;
  setTerminalOpenWhenRight: (open: boolean | ((prev: boolean) => boolean)) => void;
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
    return v === "terminal" ? "terminal" : "history";
  } catch {
    return "history";
  }
}

function readStoredPreferredShell(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEYS.TERMINAL_PREFERRED_SHELL);
  } catch {
    return null;
  }
}

let sessionSeq = 1;

export const useTerminalStore = create<TerminalState>((set, get) => ({
  activeBottomTab: readStoredBottomTab(),
  terminalOpenWhenRight: false,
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

  setTerminalOpenWhenRight: (open) => {
    const next = typeof open === "function" ? open(get().terminalOpenWhenRight) : open;
    set({ terminalOpenWhenRight: next });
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
    if (settings.historyPlacement === "bottom") {
      get().setActiveBottomTab("terminal");
      if (settings.historyCollapsed) {
        settings.setHistoryCollapsed(false);
      }
      get().triggerFocus();
    } else {
      get().setTerminalOpenWhenRight(true);
      get().triggerFocus();
    }
  },

  toggleTerminalPanel: () => {
    const settings = useSettingsStore.getState();
    const state = get();
    if (settings.historyPlacement === "bottom") {
      if (settings.historyCollapsed) {
        state.setActiveBottomTab("terminal");
        settings.setHistoryCollapsed(false);
        state.triggerFocus();
      } else if (state.activeBottomTab !== "terminal") {
        state.setActiveBottomTab("terminal");
        state.triggerFocus();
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
