import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { Check, Github, Plus, Pencil } from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useAccountStore, useAccountForRepo } from "@/features/accounts/store";
import { useRepoStore } from "@/features/repos/store";
import { AddAccountDialog } from "@/features/accounts/AddAccountDialog";
import { cn } from "@/lib/utils";

interface Props {
  /**
   * When set, the switcher binds to a specific repo: clicking an account
   * pins it for that repo only and leaves every other repo untouched.
   * When omitted, the picked account becomes the new global default.
   */
  scopeRepoId?: string;
}

export function AccountSwitcher({ scopeRepoId }: Props = {}) {
  const { t } = useTranslation();
  const {
    accounts,
    switcherOpen,
    setSwitcherOpen,
    load,
    setGlobalCurrent,
    setForRepo,
    globalCurrent,
  } = useAccountStore();
  const activeRepoId = useRepoStore((s) => s.activeRepoId);
  const [filter, setFilter] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [editAccount, setEditAccount] = useState<ipc.AccountView | null>(null);

  useEffect(() => {
    if (switcherOpen) load();
  }, [switcherOpen, load]);

  const filtered = useMemo(() => {
    const q = filter.toLowerCase();
    if (!q) return accounts;
    return accounts.filter(
      (a) =>
        a.username.toLowerCase().includes(q) ||
        a.email.toLowerCase().includes(q) ||
        a.display_name.toLowerCase().includes(q),
    );
  }, [accounts, filter]);

  // Header switcher (scopeRepoId = undefined): show effective account for
  //   the active repo (per-repo override → global default → none).
  // Toolbar switcher (scopeRepoId !== undefined): show per-repo pin only.
  const isGlobal = scopeRepoId === undefined;
  const pinned = useAccountForRepo(isGlobal ? activeRepoId : scopeRepoId);
  const checkedId = isGlobal
    ? pinned?.id ?? globalCurrent?.id ?? null
    : pinned?.id ?? null;

  function handleSelect(a: ipc.AccountView) {
    if (isGlobal) {
      // Header: set per-repo override when a repo is active, otherwise
      // the global default. This keeps the checkmark in sync with what
      // the repo actually uses.
      if (activeRepoId) {
        setForRepo(activeRepoId, a);
      } else {
        setGlobalCurrent(a);
      }
    } else {
      // Toolbar: pin to this specific repo only.
      setForRepo(scopeRepoId, a);
    }
    setSwitcherOpen(false);
  }

  return (
    <>
      {switcherOpen && (
        <motion.div
          className="fixed inset-0 z-50 flex items-start justify-center pt-32"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setSwitcherOpen(false)}
        >
          <div className="absolute inset-0 bg-background/60 backdrop-blur-sm" />
          <motion.div
            className="relative w-full max-w-xl rounded-xl border bg-popover shadow-2xl"
            initial={{ y: -20, opacity: 0, scale: 0.96 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            transition={{ type: "spring", duration: 0.3, bounce: 0.15 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b px-4 py-3">
              <Github className="size-4 text-muted-foreground" />
              <input
                autoFocus
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={
                  activeRepoId
                    ? t("accounts.switcherHintRepo", "Pick the account for this repo")
                    : t("accounts.switcherHint")
                }
                className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
              <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                Esc
              </kbd>
            </div>

            {activeRepoId && (
              <div className="border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
                {t(
                  "accounts.pinnedForRepo",
                  "Account applies only to this repo",
                )}
              </div>
            )}

            <ul className="max-h-80 overflow-y-auto p-2 scrollbar-thin">
              {filtered.length === 0 ? (
                <li className="px-3 py-6 text-center text-sm text-muted-foreground">
                  {t("empty.noAccounts")}
                </li>
              ) : (
                filtered.map((a) => (
                  <li
                    key={a.id}
                    className={cn(
                      "group flex items-center gap-3 rounded-lg px-3 py-2 transition-colors",
                      checkedId === a.id
                        ? "bg-accent"
                        : "hover:bg-accent",
                    )}
                  >
                    <div
                      onClick={() => handleSelect(a)}
                      className="flex flex-1 cursor-pointer items-center gap-3"
                    >
                      <div
                        className={cn(
                          "size-8 shrink-0 rounded-full",
                          a.provider === "github"
                            ? "bg-provider-github/20 text-provider-github"
                            : "bg-provider-gitlab/20 text-provider-gitlab",
                        )}
                      >
                        {a.avatar_url ? (
                          <img
                            src={a.avatar_url}
                            alt={a.username}
                            className="size-8 rounded-full"
                          />
                        ) : (
                          <span className="flex size-full items-center justify-center font-mono text-sm">
                            {a.username[0]?.toUpperCase()}
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">
                          {a.display_name}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {a.email}
                        </div>
                      </div>
                      {checkedId === a.id && (
                        <Check className="size-4 text-primary" />
                      )}
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditAccount(a);
                      }}
                      className="size-7 rounded-md p-1.5 opacity-0 transition-opacity hover:bg-accent group-hover:opacity-100"
                      aria-label="Edit account"
                    >
                      <Pencil className="size-3" />
                    </button>
                  </li>
                ))
              )}
            </ul>

            <div className="flex items-center justify-between border-t px-4 py-2 text-xs text-muted-foreground">
              <span>{t("accounts.shortcutHint")}</span>
              <button
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-accent"
                onClick={() => {
                  setSwitcherOpen(false);
                  setAddOpen(true);
                }}
              >
                <Plus className="size-3" />
                {t("accounts.addPat")}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
      <AddAccountDialog open={addOpen} onClose={() => setAddOpen(false)} />
      <AddAccountDialog
        open={!!editAccount}
        onClose={() => setEditAccount(null)}
        account={editAccount}
      />
    </>
  );
}

export type AccountView = ipc.AccountView;
