import { create } from "zustand";
import * as ipc from "@/lib/ipc";

interface RepoState {
  repos: ipc.RepoRecord[];
  activeRepoId: string | null;
  isPushing: boolean;
  browseUninitialized: boolean;
  setIsPushing: (pushing: boolean) => void;
  setBrowseUninitialized: (enabled: boolean) => void;
  loadRepos: () => Promise<void>;
  addRepo: (path: string) => Promise<ipc.RepoRecord>;
  addRepos: (paths: string[]) => Promise<ipc.RepoRecord[]>;
  removeRepo: (id: string) => Promise<void>;
  removeAllRepos: () => Promise<void>;
  selectRepo: (id: string | null) => void;
  reorderRepos: (newOrder: ipc.RepoRecord[]) => void;
}

export const useRepoStore = create<RepoState>((set, get) => ({
  repos: [],
  activeRepoId: null,
  isPushing: false,
  browseUninitialized: localStorage.getItem("gitpilot.uninitialized.browseFiles") === "true",
  setIsPushing: (pushing) => set({ isPushing: pushing }),
  setBrowseUninitialized: (enabled) => {
    localStorage.setItem("gitpilot.uninitialized.browseFiles", String(enabled));
    set({ browseUninitialized: enabled });
  },
  async loadRepos() {
    const repos = await ipc.repos.list();
    const savedOrderStr = localStorage.getItem("gitpilot.repos.order");
    if (savedOrderStr) {
      try {
        const orderIds: string[] = JSON.parse(savedOrderStr);
        const orderMap = new Map(orderIds.map((id, index) => [id, index]));
        repos.sort((a, b) => {
          const idxA = orderMap.has(a.id) ? orderMap.get(a.id)! : 9999;
          const idxB = orderMap.has(b.id) ? orderMap.get(b.id)! : 9999;
          return idxA - idxB;
        });
      } catch {
        /* ignore */
      }
    }
    set({ repos });
    if (!get().activeRepoId && repos.length > 0) {
      set({ activeRepoId: repos[0].id });
    }
  },
  async addRepo(path) {
    const repo = await ipc.repos.add(path);
    await get().loadRepos();
    set({ activeRepoId: repo.id });
    return repo;
  },
  async addRepos(paths) {
    const cleanPaths = paths.map((p) => p.trim()).filter(Boolean);
    if (cleanPaths.length === 0) return [];
    const added: ipc.RepoRecord[] = [];
    for (const p of cleanPaths) {
      try {
        const repo = await ipc.repos.add(p);
        added.push(repo);
      } catch (err) {
        console.error(`Failed to add repo at ${p}:`, err);
      }
    }
    await get().loadRepos();
    if (added.length > 0) {
      set({ activeRepoId: added[0].id });
    }
    return added;
  },
  async removeRepo(id) {
    await ipc.repos.remove(id);
    const next = get().repos.filter((r) => r.id !== id);
    set({
      repos: next,
      activeRepoId:
        get().activeRepoId === id ? next[0]?.id ?? null : get().activeRepoId,
    });
  },
  async removeAllRepos() {
    await ipc.repos.removeAll();
    localStorage.removeItem("gitpilot.repos.order");
    set({
      repos: [],
      activeRepoId: null,
    });
  },
  selectRepo(id) {
    set({ activeRepoId: id });
  },
  reorderRepos(newOrder) {
    const ids = newOrder.map((r) => r.id);
    localStorage.setItem("gitpilot.repos.order", JSON.stringify(ids));
    set({ repos: newOrder });
  },
}));
