import { create } from "zustand";
import * as ipc from "@/lib/ipc";

interface RepoState {
  repos: ipc.RepoRecord[];
  activeRepoId: string | null;
  isPushing: boolean;
  setIsPushing: (pushing: boolean) => void;
  loadRepos: () => Promise<void>;
  addRepo: (path: string) => Promise<ipc.RepoRecord>;
  removeRepo: (id: string) => Promise<void>;
  selectRepo: (id: string | null) => void;
  reorderRepos: (newOrder: ipc.RepoRecord[]) => void;
}

export const useRepoStore = create<RepoState>((set, get) => ({
  repos: [],
  activeRepoId: null,
  isPushing: false,
  setIsPushing: (pushing) => set({ isPushing: pushing }),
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
  async removeRepo(id) {
    await ipc.repos.remove(id);
    const next = get().repos.filter((r) => r.id !== id);
    set({
      repos: next,
      activeRepoId:
        get().activeRepoId === id ? next[0]?.id ?? null : get().activeRepoId,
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
