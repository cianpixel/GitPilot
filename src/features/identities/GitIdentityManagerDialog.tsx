import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  X,
  Plus,
  Pencil,
  Trash2,
  UserCircle2,
  Search,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useGitIdentityStore } from "@/features/identities/store";
import { GitIdentityFormDialog } from "@/features/identities/GitIdentityFormDialog";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function GitIdentityManagerDialog({ open, onClose }: Props) {
  const { t } = useTranslation();
  const { identities, load } = useGitIdentityStore();
  const [filter, setFilter] = useState("");
  const [formEditing, setFormEditing] = useState<ipc.GitIdentityView | null>(
    null,
  );
  const [formOpen, setFormOpen] = useState(false);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  // Reset filter when closed.
  useEffect(() => {
    if (!open) setFilter("");
  }, [open]);

  const filtered = identities.filter((i) => {
    if (!filter.trim()) return true;
    const q = filter.toLowerCase();
    return (
      i.name.toLowerCase().includes(q) ||
      i.email.toLowerCase().includes(q) ||
      (i.provider?.toLowerCase().includes(q) ?? false)
    );
  });

  function openAdd() {
    setFormEditing(null);
    setFormOpen(true);
  }

  function openEdit(i: ipc.GitIdentityView) {
    setFormEditing(i);
    setFormOpen(true);
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.div
            className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border bg-card shadow-2xl"
            initial={{ y: 16, opacity: 0, scale: 0.97 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 8, opacity: 0, scale: 0.98 }}
            transition={{ type: "spring", duration: 0.25, bounce: 0.1 }}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-center justify-between border-b px-5 py-3">
              <h2 className="flex items-center gap-2 font-semibold">
                <UserCircle2 className="size-4" />
                {t("identities.managerTitle", "Git identities")}
              </h2>
              <button
                onClick={onClose}
                className="rounded-md p-1 text-muted-foreground hover:bg-accent"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </header>

            <div className="flex items-center gap-2 border-b px-5 py-2">
              <Search className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t(
                  "identities.managerSearch",
                  "Search by name, email, or provider…",
                )}
                className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
              <button
                onClick={openAdd}
                className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs hover:bg-accent"
              >
                <Plus className="size-3" />
                {t("identities.addNew", "Add identity")}
              </button>
            </div>

            <ul className="flex-1 overflow-y-auto p-2 scrollbar-thin">
              {filtered.length === 0 ? (
                <li className="flex flex-col items-center gap-2 px-3 py-10 text-center text-sm text-muted-foreground">
                  <UserCircle2 className="size-6 opacity-40" />
                  <p>
                    {identities.length === 0
                      ? t(
                          "identities.managerEmpty",
                          "No identities yet. Add one to switch author quickly from any commit dialog.",
                        )
                      : t(
                          "identities.noMatch",
                          "No identity matches your search.",
                        )}
                  </p>
                  {identities.length === 0 && (
                    <button
                      onClick={openAdd}
                      className="mt-1 inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
                    >
                      <Plus className="size-3" />
                      {t("identities.addNew", "Add identity")}
                    </button>
                  )}
                </li>
              ) : (
                filtered.map((i) => (
                  <li
                    key={i.id}
                    className="group flex items-center gap-3 rounded-md border bg-background px-3 py-2 hover:bg-accent"
                  >
                    {i.avatar_url ? (
                      <img
                        src={i.avatar_url}
                        alt=""
                        className="size-7 shrink-0 rounded-full"
                      />
                    ) : (
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-xs">
                        {i.name[0]?.toUpperCase()}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-mono text-sm font-medium">
                          {i.name}
                        </span>
                        {i.provider && (
                          <span
                            className={cn(
                              "shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10px]",
                              i.provider === "github"
                                ? "bg-provider-github/15 text-provider-github"
                                : "bg-provider-gitlab/15 text-provider-gitlab",
                            )}
                          >
                            {i.provider}
                          </span>
                        )}
                        {i.last_used_at && (
                          <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                            {t("identities.lastUsed", "recent")}
                          </span>
                        )}
                      </div>
                      <div className="truncate font-mono text-xs text-muted-foreground">
                        {i.email}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        onClick={() => openEdit(i)}
                        className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-background/40 hover:text-foreground group-hover:opacity-100"
                        title={t("actions.edit", "Edit")}
                        aria-label="Edit identity"
                      >
                        <Pencil className="size-3" />
                      </button>
                      <button
                        onClick={() => {
                          if (
                            confirm(
                              t(
                                "identities.confirmDelete",
                                `Remove identity "${i.name}"?`,
                              ),
                            )
                          ) {
                            useGitIdentityStore.getState().remove(i.id);
                          }
                        }}
                        className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-background/40 hover:text-destructive group-hover:opacity-100"
                        title={t("actions.remove", "Remove")}
                        aria-label="Remove identity"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </div>
                  </li>
                ))
              )}
            </ul>

            <footer className="flex items-center justify-between border-t bg-muted/30 px-5 py-2 text-xs text-muted-foreground">
              <span>
                {t("identities.count", "{{count}} identity", {
                  count: identities.length,
                })}
              </span>
              <button
                onClick={onClose}
                className="rounded-md px-3 py-1 text-sm hover:bg-accent"
              >
                {t("actions.close")}
              </button>
            </footer>
          </motion.div>
        </motion.div>
      )}

      <GitIdentityFormDialog
        open={formOpen}
        onClose={() => setFormOpen(false)}
        editing={formEditing}
      />
    </AnimatePresence>
  );
}