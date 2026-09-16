import { create } from "zustand";
import * as ipc from "@/lib/ipc";
import { STORAGE_KEYS } from "@/lib/storageKeys";

interface RepoState {
  repos: ipc.RepoRecord[];
  activeRepoId: string | null;
  isPushing: boolean;
  setIsPushing: (pushing: boolean) => void;
  loadRepos: () => Promise<void>;
  addRepo: (path: string) => Promise<ipc.RepoRecord>;
  addRepos: (paths: string[]) => Promise<ipc.RepoRecord[]>;
  removeRepo: (id: string) => Promise<void>;
  removeAllRepos: () => Promise<void>;
  selectRepo: (id: string | null) => void;
  reorderRepos: (newOrder: ipc.RepoRecord[]) => void;
  getReposOrder: () => string | null;
  restoreReposOrder: (savedOrderStr: string) => void;
}

export const useRepoStore = create<RepoState>((set, get) => ({
  repos: [],
  activeRepoId: null,
  isPushing: false,
  setIsPushing: (pushing) => set({ isPushing: pushing }),
  async loadRepos() {
    const repos = await ipc.repos.list();
    const savedOrderStr = localStorage.getItem(STORAGE_KEYS.REPOS_ORDER);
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

    const currentActiveId = get().activeRepoId;
    const activeExists = currentActiveId
      ? repos.some((r) => r.id === currentActiveId)
      : false;

    set({
      repos,
      activeRepoId: activeExists
        ? currentActiveId
        : repos.length > 0
          ? repos[0].id
          : null,
    });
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
    localStorage.removeItem(STORAGE_KEYS.REPOS_ORDER);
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
    localStorage.setItem(STORAGE_KEYS.REPOS_ORDER, JSON.stringify(ids));
    set({ repos: newOrder });
  },
  getReposOrder() {
    return localStorage.getItem(STORAGE_KEYS.REPOS_ORDER);
  },
  restoreReposOrder(savedOrderStr) {
    if (!savedOrderStr) return;
    const current = localStorage.getItem(STORAGE_KEYS.REPOS_ORDER);
    if (current === savedOrderStr) return;
    localStorage.setItem(STORAGE_KEYS.REPOS_ORDER, savedOrderStr);
    try {
      const orderIds: string[] = JSON.parse(savedOrderStr);
      const orderMap = new Map(orderIds.map((id, index) => [id, index]));
      const sorted = [...get().repos].sort((a, b) => {
        const idxA = orderMap.has(a.id) ? orderMap.get(a.id)! : 9999;
        const idxB = orderMap.has(b.id) ? orderMap.get(b.id)! : 9999;
        return idxA - idxB;
      });
      set({ repos: sorted });
    } catch {
      /* ignore */
    }
  },
}));
