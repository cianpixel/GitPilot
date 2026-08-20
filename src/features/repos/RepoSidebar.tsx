import { useState, useEffect } from "react";
import { motion, AnimatePresence, Reorder } from "framer-motion";
import {
  FolderGit2,
  GitBranch,
  Plus,
  RefreshCw,
  Trash2,
  MoreHorizontal,
  FolderCog,
  GripVertical,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useRepoStore } from "@/features/repos/store";
import { cn, formatRelativeTime } from "@/lib/utils";
import { AddRepoDialog } from "@/features/repos/AddRepoDialog";
import { RepoManageDialog } from "@/features/repos/RepoManageDialog";
import { notify } from "@/lib/toast";
import { confirmAction } from "@/lib/confirm";
import { t as tr } from "i18next";

interface Props {
  onAddRepo?: () => void;
  onRepoMutated?: () => void;
}

export function RepoSidebar({ onAddRepo, onRepoMutated }: Props) {
  const { t } = useTranslation();
  const {
    repos,
    activeRepoId,
    selectRepo,
    removeRepo,
    removeAllRepos,
    loadRepos,
    reorderRepos,
  } = useRepoStore();
  const [busy, setBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [manageFor, setManageFor] = useState<string | null>(null);
  const manageRepo = manageFor
    ? repos.find((r) => r.id === manageFor) ?? null
    : null;

  // Close row menu on outside click.
  useEffect(() => {
    if (!menuFor) return;
    const close = () => setMenuFor(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menuFor]);

  async function refresh() {
    setBusy(true);
    try {
      await loadRepos();
      notify.success(tr("toast.refreshed", "Refreshed"));
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string, name: string) {
    const ok = await confirmAction({
      title: t("confirm.removeRepoTitle", "Remove repository"),
      description: t(
        "confirm.removeRepoDesc",
        `Remove "${name}" from GitPilot? Your files on disk will not be deleted.`,
        { name },
      ),
      confirmText: t("actions.remove", "Remove"),
      cancelText: t("actions.cancel", "Cancel"),
      variant: "danger",
    });
    if (!ok) return;
    try {
      await removeRepo(id);
      notify.success(tr("toast.repoRemoved", "Removed"));
      onRepoMutated?.();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    }
  }

  async function removeAll() {
    if (repos.length === 0) return;
    const ok = await confirmAction({
      title: t("confirm.removeAllReposTitle", "Remove all repositories"),
      description: t(
        "confirm.removeAllReposDesc",
        `Remove all ${repos.length} repositories from GitPilot? Your local files and Git history on disk will not be deleted.`,
        { count: repos.length },
      ),
      confirmText: t("actions.removeAllRepos", "Remove all"),
      cancelText: t("actions.cancel", "Cancel"),
      variant: "danger",
    });
    if (!ok) return;
    try {
      await removeAllRepos();
      notify.success(tr("toast.allReposRemoved", "All repositories removed"));
      onRepoMutated?.();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    }
  }

  return (
    <aside className="flex h-full w-full flex-col bg-card/40">
      <header className="flex items-center justify-between border-b px-4 py-3">
        <h2 className="text-sm font-semibold">{t("nav.repos")}</h2>
        <div className="flex items-center gap-0.5">
          <button
            onClick={refresh}
            disabled={busy}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            title={t("actions.refresh", "Refresh")}
            aria-label="Refresh"
          >
            <RefreshCw
              className={cn("size-3.5", busy && "animate-spin")}
            />
          </button>
          <button
            onClick={() => setAddOpen(true)}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            title={t("actions.add")}
            aria-label="Add repository"
          >
            <Plus className="size-4" />
          </button>
          {repos.length > 0 && (
            <button
              onClick={removeAll}
              className="rounded-md p-1 text-muted-foreground/70 hover:bg-accent hover:text-destructive transition-colors"
              title={t("actions.removeAllRepos", "Remove all repositories")}
              aria-label="Remove all repositories"
            >
              <Trash2 className="size-3.5" />
            </button>
          )}
        </div>
      </header>

      <Reorder.Group
        axis="y"
        values={repos}
        onReorder={(newOrder) => reorderRepos(newOrder)}
        className="flex-1 overflow-y-auto p-2 scrollbar-thin space-y-1"
      >
        <AnimatePresence initial={false}>
          {repos.length === 0 ? (
            <motion.div
              key="empty-repos"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="flex flex-col items-center gap-2 px-3 py-8 text-center text-sm text-muted-foreground"
            >
              <FolderGit2 className="size-6 opacity-50" />
              <p>{t("empty.noRepos")}</p>
              <button
                onClick={() => setAddOpen(true)}
                className="mt-1 inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
              >
                <Plus className="size-3" />
                {t("empty.addRepoCta", "Add your first repo")}
              </button>
              <p className="mt-1 text-xs text-muted-foreground/70">
                {t("empty.addRepoHint")}
              </p>
            </motion.div>
          ) : (
            repos.map((r) => (
              <Reorder.Item
                key={r.id}
                value={r}
                onClick={() => selectRepo(r.id)}
                className={cn(
                  "group relative flex cursor-grab active:cursor-grabbing items-start gap-2 rounded-md p-2 transition-colors select-none",
                  activeRepoId === r.id
                    ? "bg-accent"
                    : "hover:bg-accent/60",
                )}
              >
                <div className="mt-0.5 flex shrink-0 items-center justify-center text-muted-foreground/40 group-hover:text-muted-foreground transition-colors">
                  <GripVertical className="size-3.5" />
                </div>
                <FolderGit2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-1">
                    <div className="truncate text-sm font-medium">{r.name}</div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenuFor(menuFor === r.id ? null : r.id);
                      }}
                      className={cn(
                        "rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-background/40 hover:text-foreground",
                        (menuFor === r.id || activeRepoId === r.id) &&
                          "opacity-100",
                        "group-hover:opacity-100",
                      )}
                      aria-label="Repository actions"
                    >
                      <MoreHorizontal className="size-3.5" />
                    </button>
                  </div>
                  <div className="truncate font-mono text-xs text-muted-foreground">
                    {r.path}
                  </div>
                  <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                    <GitBranch className="size-3" />
                    {r.last_scanned_at
                      ? formatRelativeTime(new Date(r.last_scanned_at).getTime())
                      : t("common.never", "never")}
                  </div>

                  <AnimatePresence>
                    {menuFor === r.id && (
                      <motion.div
                        key={`repo-menu-${r.id}`}
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        onClick={(e) => e.stopPropagation()}
                        className="absolute right-2 top-9 z-10 min-w-[160px] rounded-md border bg-popover p-1 shadow-md"
                      >
                        <button
                          onClick={() => {
                            setMenuFor(null);
                            setManageFor(r.id);
                          }}
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent"
                        >
                          <FolderCog className="size-3" />
                          {t("actions.manage", "Manage")}
                        </button>
                        <button
                          onClick={() => {
                            setMenuFor(null);
                            remove(r.id, r.name);
                          }}
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-destructive hover:bg-accent"
                        >
                          <Trash2 className="size-3" />
                          {t("actions.remove")}
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </Reorder.Item>
            ))
          )}
        </AnimatePresence>
      </Reorder.Group>

      <AddRepoDialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onAdded={() => {
          onAddRepo?.();
        }}
      />
      <RepoManageDialog
        open={manageFor !== null}
        onClose={() => setManageFor(null)}
        repoId={manageFor}
        repoPath={manageRepo?.path ?? null}
        repoName={manageRepo?.name ?? null}
        onMutated={onRepoMutated}
      />
    </aside>
  );
}