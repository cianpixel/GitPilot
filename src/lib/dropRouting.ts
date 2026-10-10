import { create } from "zustand";

export interface ExplorerDropTarget {
  type: "explorer";
  repoPath: string;
  folderPath: string; // relative to repoPath, or "" for root
  isWorkspaceDrop?: boolean; // true if dropped onto the editor/diff workspace
}

export interface SftpDropTarget {
  type: "sftp";
  profileId: string;
  remotePath: string; // full remote path
}

export interface ReposDropTarget {
  type: "repos";
}

export type DropTarget = ExplorerDropTarget | SftpDropTarget | ReposDropTarget;

export interface InAppDragPayload {
  sourceType: "local" | "sftp";
  repoPath?: string;
  profileId?: string;
  paths: string[];
}

interface DropRoutingStore {
  // Active drop target currently hovered over by the mouse
  activeTarget: DropTarget | null;
  lastTarget: DropTarget | null;
  lastTargetTimestamp: number;
  setActiveTarget: (target: DropTarget | null) => void;
  getActiveOrRecentTarget: (graceMs?: number) => DropTarget | null;

  // In-app dragging payload for drag & drop between panes
  activeDrag: InAppDragPayload | null;
  setActiveDrag: (drag: InAppDragPayload | null) => void;

  // Registered drop callbacks from ExplorerPane and SftpRemoteTree
  explorerDropHandler: ((repoPath: string, folderPath: string, paths: string[]) => Promise<void>) | null;
  setExplorerDropHandler: (handler: ((repoPath: string, folderPath: string, paths: string[]) => Promise<void>) | null) => void;

  sftpDropHandler: ((profileId: string, remotePath: string, paths: string[]) => Promise<void>) | null;
  setSftpDropHandler: (handler: ((profileId: string, remotePath: string, paths: string[]) => Promise<void>) | null) => void;
}

export const useDropRoutingStore = create<DropRoutingStore>((set, get) => ({
  activeTarget: null,
  lastTarget: null,
  lastTargetTimestamp: 0,
  setActiveTarget: (target) => {
    if (target !== null) {
      set({
        activeTarget: target,
        lastTarget: target,
        lastTargetTimestamp: Date.now(),
      });
    } else {
      set({ activeTarget: null });
    }
  },

  getActiveOrRecentTarget: (graceMs = 1500) => {
    const s = get();
    if (s.activeTarget) return s.activeTarget;
    if (s.lastTarget && Date.now() - s.lastTargetTimestamp < graceMs) {
      return s.lastTarget;
    }
    return null;
  },

  activeDrag: null,
  setActiveDrag: (drag) => set({ activeDrag: drag }),

  explorerDropHandler: null,
  setExplorerDropHandler: (handler) => set({ explorerDropHandler: handler }),

  sftpDropHandler: null,
  setSftpDropHandler: (handler) => set({ sftpDropHandler: handler }),
}));
