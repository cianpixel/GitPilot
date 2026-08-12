import { create } from "zustand";
import * as ipc from "@/lib/ipc";

interface RepoState {
  repos: ipc.RepoRecord[];
  activeRepoId: string | null;
  loadRepos: () => Promise<void>;
  addRepo: (path: string) => Promise<ipc.RepoRecord>;
  removeRepo: (id: string) => Promise<void>;
  selectRepo: (id: string | null) => void;
}

export const useRepoStore = create<RepoState>((set, get) => ({
  repos: [],
  activeRepoId: null,
  async loadRepos() {
    const repos = await ipc.repos.list();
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
}));
