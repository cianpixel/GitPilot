import { create } from "zustand";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";

interface AccountState {
  accounts: ipc.AccountView[];
  /** Global "current account" — used as the default for any repo that
   *  hasn't been assigned one explicitly. Set by the global account
   *  switcher in the app header. */
  globalCurrent: ipc.AccountView | null;
  /** Per-repo overrides kept in-memory for fast access. The canonical
   *  source of truth is `RepoRecord.settings.preferred_account_id` in the DB. */
  perRepo: Record<string, ipc.AccountView>;
  switcherOpen: boolean;
  load: () => Promise<void>;
  add: (input: ipc.AddAccountInput) => Promise<ipc.AccountView>;
  setDefault: (id: string | null) => Promise<void>;
  remove: (id: string) => Promise<void>;
  setSwitcherOpen: (open: boolean) => void;
  toggleSwitcher: () => void;
  /** Set the global default account and persist the selection to DB
   *  so it survives across app restarts. */
  setGlobalCurrent: (a: ipc.AccountView | null) => void;
  /** Pin an account to a specific repo: writes preferred_account_id to the
   *  repo's settings JSON in SQLite and keeps the in-memory map in sync. */
  setForRepo: (repoId: string, account: ipc.AccountView | null) => Promise<void>;
  update: (id: string, input: ipc.UpdateAccountInput) => Promise<ipc.AccountView>;
}

export const useAccountStore = create<AccountState>((set, get) => ({
  accounts: [],
  globalCurrent: null,
  perRepo: {},
  switcherOpen: false,
  async load() {
    const [accounts, current] = await Promise.all([
      ipc.accounts.list(),
      ipc.accounts.current(),
    ]);
    const defaultAcct = accounts.find((a) => a.is_default);
    set({
      accounts,
      globalCurrent: current ?? defaultAcct ?? null,
    });
  },
  async add(input) {
    const acct = await ipc.accounts.add(input);
    await get().load();
    return acct;
  },
  async setDefault(id) {
    await ipc.accounts.setDefault(id);
    await get().load();
  },
  async remove(id) {
    await ipc.accounts.remove(id);
    await get().load();
  },
  setSwitcherOpen(open) {
    set({ switcherOpen: open });
  },
  toggleSwitcher() {
    set({ switcherOpen: !get().switcherOpen });
  },
  setGlobalCurrent(a) {
    set({ globalCurrent: a });
    if (a) ipc.accounts.touch(a.id).catch(() => {});
  },
  async setForRepo(repoId, account) {
    // 1. Update in-memory map for fast lookups without DB round-trips.
    const next = { ...get().perRepo };
    if (account) next[repoId] = account;
    else delete next[repoId];
    set({ perRepo: next });

    // 2. Persist to SQLite so it survives app restarts.
    await ipc.repos.setPreferredAccount(repoId, account?.id ?? null);

    // 3. Reload repos so the updated `preferred_account_id` is visible to
    //    all components that read from useRepoStore.
    await useRepoStore.getState().loadRepos();
  },
  async update(id, input) {
    const acct = await ipc.accounts.update(id, input);
    await get().load();
    return acct;
  },
}));

/**
 * Resolve the account to use for a given repository's remote operations.
 * Priority: per-repo DB preference (`preferred_account_id` on the repo) →
 * globalCurrent → default account (is_default). Returns `null` if none set.
 */
export function useAccountForRepo(
  repoId: string | null | undefined,
): ipc.AccountView | null {
  const repo = useRepoStore((s) =>
    repoId ? s.repos.find((r) => r.id === repoId) : null,
  );
  const prefId = repo?.settings.preferred_account_id ?? null;
  const account = useAccountStore((s) => {
    if (prefId) {
      return s.accounts.find((a) => a.id === prefId) ?? null;
    }
    return s.globalCurrent ?? s.accounts.find((a) => a.is_default) ?? null;
  });
  return account;
}

/**
 * Resolve the preferred account id for a repo (used internally to persist).
 */
export function usePreferredAccountId(
  repoId: string | null | undefined,
): string | null {
  return useRepoStore((s) =>
    repoId ? s.repos.find((r) => r.id === repoId)?.settings.preferred_account_id ?? null : null,
  );
}
