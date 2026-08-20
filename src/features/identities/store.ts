import { create } from "zustand";
import * as ipc from "@/lib/ipc";

interface GitIdentityState {
  identities: ipc.GitIdentityView[];
  loading: boolean;
  load: () => Promise<void>;
  upsert: (input: ipc.UpsertGitIdentityInput) => Promise<ipc.GitIdentityView>;
  setDefault: (id: string | null) => Promise<void>;
  remove: (id: string) => Promise<void>;
  touch: (id: string) => Promise<void>;
}

export const useGitIdentityStore = create<GitIdentityState>((set, get) => ({
  identities: [],
  loading: false,
  async load() {
    set({ loading: true });
    try {
      const identities = await ipc.gitIdentities.list();
      set({ identities });
    } finally {
      set({ loading: false });
    }
  },
  async upsert(input) {
    const saved = await ipc.gitIdentities.upsert(input);
    // Reload to keep ORDER BY is_default, last_used_at consistent without in-memory sort.
    await get().load();
    return saved;
  },
  async setDefault(id) {
    await ipc.gitIdentities.setDefault(id);
    await get().load();
  },
  async remove(id) {
    await ipc.gitIdentities.delete(id);
    set({ identities: get().identities.filter((i) => i.id !== id) });
  },
  async touch(id) {
    await ipc.gitIdentities.touch(id);
    // Re-sort so the touched entry floats to top.
    await get().load();
  },
}));