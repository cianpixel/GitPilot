import { create } from "zustand";
import * as ipc from "@/lib/ipc";
import { STORAGE_KEYS } from "@/lib/storageKeys";
import { normalizePath } from "@/lib/utils";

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
        let orderIds: string[] = JSON.parse(savedOrderStr);
        // Find any repo in `repos` whose ID is NOT in `orderIds` (e.g. newly added repos)
        const existingIdSet = new Set(orderIds);
        const unindexed = repos.filter((r) => !existingIdSet.has(r.id));
        if (unindexed.length > 0) {
          // Sort new repos by added_at descending (newest first)
          unindexed.sort(
            (a, b) =>
              new Date(b.added_at).getTime() - new Date(a.added_at).getTime(),
          );
          // Prepend newly added repos to the top of the order
          orderIds = [...unindexed.map((r) => r.id), ...orderIds];
          localStorage.setItem(STORAGE_KEYS.REPOS_ORDER, JSON.stringify(orderIds));
        }

        const orderMap = new Map(orderIds.map((id, index) => [id, index]));
        repos.sort((a, b) => {
          const idxA = orderMap.has(a.id) ? orderMap.get(a.id)! : 9999;
          const idxB = orderMap.has(b.id) ? orderMap.get(b.id)! : 9999;
          return idxA - idxB;
        });
      } catch {
        /* ignore */
      }
    } else {
      // Default order: newest added first
      repos.sort(
        (a, b) =>
          new Date(b.added_at).getTime() - new Date(a.added_at).getTime(),
      );
      const ids = repos.map((r) => r.id);
      localStorage.setItem(STORAGE_KEYS.REPOS_ORDER, JSON.stringify(ids));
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
    const norm = normalizePath(path);
    const existing = get().repos.find((r) => normalizePath(r.path) === norm);
    if (existing) {
      set({ activeRepoId: existing.id });
      return existing;
    }
    const repo = await ipc.repos.add(path);
    await get().loadRepos();
    set({ activeRepoId: repo.id });
    return repo;
  },
  async addRepos(paths) {
    const cleanPaths = paths.map((p) => p.trim()).filter(Boolean);
    if (cleanPaths.length === 0) return [];
    const added: ipc.RepoRecord[] = [];
    const existingNorms = new Set(get().repos.map((r) => normalizePath(r.path)));
    for (const p of cleanPaths) {
      const norm = normalizePath(p);
      if (existingNorms.has(norm)) {
        continue;
      }
      try {
        const repo = await ipc.repos.add(p);
        added.push(repo);
        existingNorms.add(norm);
      } catch (err) {
        console.error(`Failed to add repo at ${p}:`, err);
      }
    }
    if (added.length > 0) {
      await get().loadRepos();
      set({ activeRepoId: added[0].id });
    }
    return added;
  },
  async removeRepo(id) {
    await ipc.repos.remove(id);
    const savedOrderStr = localStorage.getItem(STORAGE_KEYS.REPOS_ORDER);
    if (savedOrderStr) {
      try {
        const orderIds: string[] = JSON.parse(savedOrderStr);
        const nextOrder = orderIds.filter((orderId) => orderId !== id);
        localStorage.setItem(STORAGE_KEYS.REPOS_ORDER, JSON.stringify(nextOrder));
      } catch {
        /* ignore */
      }
    }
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
