import { create } from "zustand";
import * as ipc from "@/lib/ipc";

interface StashState {
  stashes: ipc.StashEntry[];
  isLoading: boolean;
  activeStashIndex: number | null;
  activeStashDetail: ipc.StashDetail | null;
  isLoadingDetail: boolean;
  saveDialogOpen: boolean;
  manageModalOpen: boolean;
  stagedOnlyForSave: boolean;
  selectedPathsForSave: string[] | null;

  setSaveDialogOpen: (open: boolean, stagedOnly?: boolean, paths?: string[] | null) => void;
  setManageModalOpen: (open: boolean, initialIndex?: number) => void;
  setActiveStashIndex: (index: number | null) => void;

  loadStashes: (repoPath: string) => Promise<ipc.StashEntry[]>;
  loadStashDetail: (repoPath: string, index: number) => Promise<ipc.StashDetail | null>;
  saveStash: (repoPath: string, options: ipc.StashSaveOptions) => Promise<boolean>;
  applyStash: (repoPath: string, index: number, reinstateIndex?: boolean) => Promise<boolean>;
  popStash: (repoPath: string, index: number, reinstateIndex?: boolean) => Promise<boolean>;
  dropStash: (repoPath: string, index: number) => Promise<boolean>;
  branchStash: (repoPath: string, index: number, branchName: string) => Promise<boolean>;
  clearAllStashes: (repoPath: string) => Promise<boolean>;
}

export const useStashStore = create<StashState>((set, get) => ({
  stashes: [],
  isLoading: false,
  activeStashIndex: null,
  activeStashDetail: null,
  isLoadingDetail: false,
  saveDialogOpen: false,
  manageModalOpen: false,
  stagedOnlyForSave: false,
  selectedPathsForSave: null,

  setSaveDialogOpen: (open, stagedOnly = false, paths = null) => {
    set({ saveDialogOpen: open, stagedOnlyForSave: stagedOnly, selectedPathsForSave: paths });
  },

  setManageModalOpen: (open, initialIndex) => {
    set((state) => ({
      manageModalOpen: open,
      activeStashIndex: initialIndex !== undefined ? initialIndex : state.activeStashIndex,
      activeStashDetail: open ? state.activeStashDetail : null,
    }));
  },

  setActiveStashIndex: (index) => {
    set({ activeStashIndex: index });
  },

  loadStashes: async (repoPath: string) => {
    if (!repoPath) {
      set({ stashes: [], activeStashIndex: null, activeStashDetail: null });
      return [];
    }
    set({ isLoading: true });
    try {
      const list = await ipc.stash.list(repoPath);
      set((state) => {
        let activeIdx = state.activeStashIndex;
        if (list.length === 0) {
          activeIdx = null;
        } else if (activeIdx === null || !list.some((s) => s.index === activeIdx)) {
          activeIdx = list[0]?.index ?? null;
        }
        return { stashes: list, isLoading: false, activeStashIndex: activeIdx };
      });
      return list;
    } catch (err) {
      set({ isLoading: false });
      console.error("Failed to load stashes:", err);
      return [];
    }
  },

  loadStashDetail: async (repoPath: string, index: number) => {
    if (!repoPath) return null;
    set({ isLoadingDetail: true });
    try {
      const detail = await ipc.stash.show(repoPath, index);
      set({ activeStashDetail: detail, isLoadingDetail: false });
      return detail;
    } catch (err) {
      set({ isLoadingDetail: false, activeStashDetail: null });
      console.error(`Failed to load stash #${index} detail:`, err);
      return null;
    }
  },

  saveStash: async (repoPath: string, options: ipc.StashSaveOptions) => {
    try {
      const res = await ipc.stash.save(repoPath, options);
      if (res) {
        await get().loadStashes(repoPath);
        return true;
      }
      return false;
    } catch (err) {
      console.error("Failed to save stash:", err);
      throw err;
    }
  },

  applyStash: async (repoPath: string, index: number, reinstateIndex = false) => {
    try {
      await ipc.stash.apply(repoPath, index, reinstateIndex);
      return true;
    } catch (err) {
      console.error(`Failed to apply stash #${index}:`, err);
      throw err;
    }
  },

  popStash: async (repoPath: string, index: number, reinstateIndex = false) => {
    try {
      await ipc.stash.pop(repoPath, index, reinstateIndex);
      await get().loadStashes(repoPath);
      return true;
    } catch (err) {
      console.error(`Failed to pop stash #${index}:`, err);
      throw err;
    }
  },

  dropStash: async (repoPath: string, index: number) => {
    try {
      await ipc.stash.drop(repoPath, index);
      const remaining = await get().loadStashes(repoPath);
      if (get().activeStashIndex === index) {
        set({
          activeStashIndex: remaining[0]?.index ?? null,
          activeStashDetail: null,
        });
      }
      return true;
    } catch (err) {
      console.error(`Failed to drop stash #${index}:`, err);
      throw err;
    }
  },

  branchStash: async (repoPath: string, index: number, branchName: string) => {
    try {
      await ipc.stash.branch(repoPath, index, branchName);
      await get().loadStashes(repoPath);
      return true;
    } catch (err) {
      console.error(`Failed to create branch from stash #${index}:`, err);
      throw err;
    }
  },

  clearAllStashes: async (repoPath: string) => {
    try {
      await ipc.stash.clear(repoPath);
      set({ stashes: [], activeStashIndex: null, activeStashDetail: null });
      return true;
    } catch (err) {
      console.error("Failed to clear stashes:", err);
      throw err;
    }
  },
}));
