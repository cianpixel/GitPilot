import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { Github, Plus, Pencil, Star, Trash2, FolderGit2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useAccountStore, useAccountForRepo } from "@/features/accounts/store";
import { useRepoStore } from "@/features/repos/store";
import { AddAccountDialog } from "@/features/accounts/AddAccountDialog";
import { AddRepoDialog } from "@/features/repos/AddRepoDialog";
import { confirmAction } from "@/lib/confirm";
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
    setDefault,
    remove,
    globalCurrent,
  } = useAccountStore();
  const activeRepoId = useRepoStore((s) => s.activeRepoId);
  const [filter, setFilter] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [editAccount, setEditAccount] = useState<ipc.AccountView | null>(null);
  const [cloneFromAccount, setCloneFromAccount] = useState<ipc.AccountView | null>(null);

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

            <ul className="max-h-80 overflow-y-auto p-2 scrollbar-thin space-y-1.5">
              {filtered.length === 0 ? (
                <li className="px-3 py-6 text-center text-sm text-muted-foreground">
                  {t("empty.noAccounts")}
                </li>
              ) : (
                filtered.map((a) => (
                  <li
                    key={a.id}
                    className={cn(
                      "group flex items-center gap-3 rounded-lg border px-3 py-2 transition-all",
                      checkedId === a.id
                        ? "border-primary/50 bg-primary/10 shadow-xs"
                        : "border-border/60 bg-card/60 hover:border-border hover:bg-accent/60",
                    )}
                  >
                    <div
                      onClick={() => handleSelect(a)}
                      className="flex flex-1 cursor-pointer items-center gap-3 min-w-0"
                    >
                      <div className="relative size-8 shrink-0 rounded-full bg-muted border border-border/60 flex items-center justify-center text-foreground font-medium overflow-hidden">
                        {a.avatar_url ? (
                          <img
                            src={a.avatar_url}
                            alt={a.username}
                            className="size-full object-cover"
                          />
                        ) : (
                          <span className="font-mono text-xs font-semibold">
                            {a.username[0]?.toUpperCase()}
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="truncate text-sm font-medium">
                            {a.display_name}
                          </span>
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-mono border shrink-0",
                              a.provider === "github"
                                ? "border-border/70 bg-muted/70 text-foreground"
                                : "border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400",
                            )}
                          >
                            {a.provider === "github" ? (
                              <Github className="size-2.5" />
                            ) : (
                              <span className="size-1.5 rounded-full bg-orange-500" />
                            )}
                            {a.provider === "github" ? "GitHub" : "GitLab"}
                          </span>
                          {a.is_default && (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400 shrink-0">
                              <Star className="size-2.5 fill-amber-500 text-amber-500" />
                              {t("accounts.defaultBadge", "Default")}
                            </span>
                          )}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {a.email}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setDefault(a.is_default ? null : a.id);
                        }}
                        className={cn(
                          "size-7 rounded-md p-1.5 transition-colors hover:bg-background/80",
                          a.is_default
                            ? "text-amber-500"
                            : "text-muted-foreground/60 hover:text-amber-500",
                        )}
                        title={
                          a.is_default
                            ? t("accounts.unsetDefault", "Unset as default account")
                            : t("accounts.setAsDefault", "Set as default account")
                        }
                        aria-label="Toggle default account"
                      >
                        <Star className={cn("size-3.5", a.is_default && "fill-amber-500")} />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setSwitcherOpen(false);
                          setCloneFromAccount(a);
                        }}
                        className="size-7 rounded-md p-1.5 text-muted-foreground/60 transition-colors hover:bg-background/80 hover:text-primary"
                        title={t("accounts.cloneFromAccount", "Clone repositories from this account")}
                        aria-label="Clone repository from account"
                      >
                        <FolderGit2 className="size-3.5" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditAccount(a);
                        }}
                        className="size-7 rounded-md p-1.5 text-muted-foreground/60 transition-colors hover:bg-background/80 hover:text-foreground"
                        title={t("actions.edit", "Edit")}
                        aria-label="Edit account"
                      >
                        <Pencil className="size-3.5" />
                      </button>
                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          const ok = await confirmAction({
                            title: t("accounts.confirmDeleteTitle", "Remove account"),
                            description: t(
                              "accounts.confirmDelete",
                              `Remove account "${a.display_name || a.username}"? Stored credentials in OS keyring will also be deleted.`,
                              { name: a.display_name || a.username },
                            ),
                            confirmText: t("actions.remove", "Remove"),
                            cancelText: t("actions.cancel", "Cancel"),
                            variant: "danger",
                          });
                          if (ok) {
                            remove(a.id);
                          }
                        }}
                        className="size-7 rounded-md p-1.5 text-muted-foreground/60 transition-colors hover:bg-background/80 hover:text-destructive"
                        title={t("actions.remove", "Remove")}
                        aria-label="Remove account"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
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
      <AddRepoDialog
        open={!!cloneFromAccount}
        onClose={() => setCloneFromAccount(null)}
        initialTab="account"
        initialAccountId={cloneFromAccount?.id}
      />
    </>
  );
}

export type AccountView = ipc.AccountView;
