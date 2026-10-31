import { useState, useEffect, useMemo, useRef } from "react";
import { motion, AnimatePresence, Reorder } from "framer-motion";
import {
  FolderGit2,
  Clock,
  Plus,
  RefreshCw,
  Trash2,
  MoreHorizontal,
  FolderCog,
  FolderOpen,
  GripVertical,
  Search,
  X,
  GitFork,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";
import { useWorktreeStore } from "@/features/worktrees/store";
import { cn, formatRelativeTime } from "@/lib/utils";
import { AddRepoDialog } from "@/features/repos/AddRepoDialog";
import { RepoManageDialog } from "@/features/repos/RepoManageDialog";
import { notify } from "@/lib/toast";
import { confirmAction } from "@/lib/confirm";
import { useDropRoutingStore } from "@/lib/dropRouting";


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
  const [searchQuery, setSearchQuery] = useState("");
  const isReposDropActive = useDropRoutingStore((s) => s.activeTarget?.type === "repos");

  const listContainerRef = useRef<HTMLUListElement | null>(null);
  const hasScrolledInitialRef = useRef(false);
  const prevRepoCountRef = useRef(0);
  const prevActiveRepoIdRef = useRef<string | null>(null);

  const manageRepo = manageFor
    ? repos.find((r) => r.id === manageFor) ?? null
    : null;

  const filteredRepos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.path.toLowerCase().includes(q),
    );
  }, [repos, searchQuery]);

  // Auto-scroll to active repository when:
  // 1. Initial load
  // 2. A repo was ADDED (repos.length > prevCount)
  // 3. The user switched to a different active repo
  // 4. The active repo itself was DELETED and the app auto-picked a new one (e.g. first repo)
  // But if an inactive repo was deleted, keep current scroll position (do NOT scroll).
  useEffect(() => {
    const prevCount = prevRepoCountRef.current;
    const prevActiveId = prevActiveRepoIdRef.current;
    prevRepoCountRef.current = repos.length;
    prevActiveRepoIdRef.current = activeRepoId;

    if (!activeRepoId || repos.length === 0) return;

    const isInitial = !hasScrolledInitialRef.current;
    const isAdded = prevCount > 0 && repos.length > prevCount;
    const isDeleted = prevCount > 0 && repos.length < prevCount;
    const isSwitched = activeRepoId !== prevActiveId;

    // If an inactive repo was deleted (active repo did not change), keep current scroll position
    if (isDeleted && !isSwitched) {
      return;
    }

    if (!isInitial && !isAdded && !isSwitched) {
      return;
    }

    if (isInitial) {
      hasScrolledInitialRef.current = true;
    }

    if (searchQuery && !filteredRepos.some((r) => r.id === activeRepoId)) {
      setSearchQuery("");
      return;
    }

    const timer = setTimeout(() => {
      const container = listContainerRef.current;
      const targetEl =
        container?.querySelector<HTMLElement>(`[data-repo-id="${activeRepoId}"]`) ??
        document.getElementById(`repo-item-${activeRepoId}`);
      if (targetEl) {
        targetEl.scrollIntoView({
          block: "nearest",
          behavior: isInitial ? "auto" : "smooth",
        });
      }
    }, 60);

    return () => clearTimeout(timer);
  }, [activeRepoId, filteredRepos, searchQuery, repos.length]);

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
      notify.success(t("common.refreshed", "Refreshed"));
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  }

  async function openInExplorer(path: string) {
    try {
      await ipc.repos.openInFileManager(path, null);
    } catch (e) {
      notify.error(e);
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
      notify.success(t("repos.removedSuccess", "Removed"));
      onRepoMutated?.();
    } catch (e) {
      notify.error(e);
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
      notify.success(t("repos.allRemovedSuccess", "All repositories removed"));
      onRepoMutated?.();
    } catch (e) {
      notify.error(e);
    }
  }

  return (
    <aside
      data-drop-zone="repos"
      data-drop-zone-sidebar="true"
      onDragOver={(e) => {
        e.preventDefault();
        useDropRoutingStore.getState().setActiveTarget({ type: "repos" });
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          if (useDropRoutingStore.getState().activeTarget?.type === "repos") {
            useDropRoutingStore.getState().setActiveTarget(null);
          }
        }
      }}
      className={cn(
        "relative flex h-full w-full flex-col bg-card/40 transition-colors",
        isReposDropActive && "ring-2 ring-primary ring-inset bg-primary/5",
      )}
    >
      <header className="flex items-center justify-between border-b px-4 py-3 shrink-0">
        <div className="flex items-center gap-1.5">
          <h2 className="text-sm font-semibold">{t("nav.repos")}</h2>
          {repos.length > 0 && (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
              {filteredRepos.length !== repos.length
                ? `${filteredRepos.length}/${repos.length}`
                : repos.length}
            </span>
          )}
        </div>
        <div className="flex items-center gap-0.5">
          <button
            onClick={refresh}
            disabled={busy}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50 cursor-pointer"
            title={t("actions.refresh", "Refresh")}
            aria-label="Refresh"
          >
            <RefreshCw
              className={cn("size-3.5", busy && "animate-spin")}
            />
          </button>
          <button
            onClick={() => setAddOpen(true)}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
            title={t("actions.add")}
            aria-label="Add repository"
          >
            <Plus className="size-4" />
          </button>
          {repos.length > 0 && (
            <button
              onClick={removeAll}
              className="rounded-md p-1 text-muted-foreground/70 hover:bg-accent hover:text-destructive transition-colors cursor-pointer"
              title={t("actions.removeAllRepos", "Remove all repositories")}
              aria-label="Remove all repositories"
            >
              <Trash2 className="size-3.5" />
            </button>
          )}
        </div>
      </header>

      {/* Repository Quick Search */}
      {repos.length > 0 && (
        <div className="px-3 pt-2 pb-1 shrink-0 border-b border-border/30">
          <div className="relative flex items-center">
            <Search className="absolute left-2.5 size-3 text-muted-foreground/60 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("repos.searchPlaceholder", "Search repositories...")}
              className="w-full rounded-md border border-input/60 bg-muted/20 pl-7 pr-7 py-1 text-xs outline-none ring-ring focus:ring-1 focus:bg-background transition-colors placeholder:text-muted-foreground/60"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="absolute right-2 text-muted-foreground hover:text-foreground cursor-pointer"
                title={t("common.clear", "Clear")}
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        </div>
      )}

      <Reorder.Group
        ref={listContainerRef}
        axis="y"
        values={searchQuery ? filteredRepos : repos}
        onReorder={(newOrder) => {
          if (!searchQuery) {
            reorderRepos(newOrder);
          }
        }}
        className="flex-1 overflow-y-auto p-2 scroll-py-2 scrollbar-thin space-y-1"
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
                className="mt-1 inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 cursor-pointer"
              >
                <Plus className="size-3" />
                {t("empty.addRepoCta", "Add your first repo")}
              </button>
              <p className="mt-1 text-xs text-muted-foreground/70">
                {t("empty.addRepoHint")}
              </p>
            </motion.div>
          ) : filteredRepos.length === 0 ? (
            <motion.div
              key="empty-search"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="flex flex-col items-center gap-1.5 px-3 py-8 text-center text-xs text-muted-foreground"
            >
              <Search className="size-5 opacity-40" />
              <p>
                {t("repos.noMatching", 'No repositories match "{{query}}"', {
                  query: searchQuery,
                })}
              </p>
              <button
                onClick={() => setSearchQuery("")}
                className="text-primary hover:underline font-medium text-xs mt-1 cursor-pointer"
              >
                {t("common.clearSearch", "Clear search")}
              </button>
            </motion.div>
          ) : (
            filteredRepos.map((r) => (
              <Reorder.Item
                key={r.id}
                id={`repo-item-${r.id}`}
                data-repo-id={r.id}
                value={r}
                dragListener={!searchQuery}
                onClick={() => selectRepo(r.id)}
                onContextMenu={(e: React.MouseEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setMenuFor(r.id);
                }}
                className={cn(
                  "group relative flex items-start gap-2 rounded-md p-2 transition-colors select-none cursor-pointer",
                  activeRepoId === r.id
                    ? "bg-accent"
                    : "hover:bg-accent/60",
                )}
              >
                <div
                  className={cn(
                    "mt-0.5 flex shrink-0 items-center justify-center text-muted-foreground/40 group-hover:text-muted-foreground transition-colors",
                    searchQuery ? "opacity-20 cursor-default" : "cursor-grab active:cursor-grabbing"
                  )}
                >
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
                        "rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-background/40 hover:text-foreground cursor-pointer",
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
                    <Clock className="size-3" />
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
                        className="absolute right-2 top-9 z-10 min-w-[170px] rounded-md border bg-popover p-1 shadow-md"
                      >
                        <button
                          onClick={() => {
                            setMenuFor(null);
                            openInExplorer(r.path);
                          }}
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent cursor-pointer"
                        >
                          <FolderOpen className="size-3.5 text-amber-500" />
                          {t("actions.revealInExplorer", "Reveal in File Explorer")}
                        </button>
                        <button
                          onClick={() => {
                            setMenuFor(null);
                            setManageFor(r.id);
                          }}
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent cursor-pointer"
                        >
                          <FolderCog className="size-3.5" />
                          {t("actions.manage", "Manage")}
                        </button>
                        <button
                          onClick={() => {
                            setMenuFor(null);
                            selectRepo(r.id);
                            useWorktreeStore.getState().setManageModalOpen(true);
                          }}
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent cursor-pointer"
                        >
                          <GitFork className="size-3.5 text-primary" />
                          {t("worktree.manageTitle", "Worktrees…")}
                        </button>
                        <button
                          onClick={() => {
                            setMenuFor(null);
                            remove(r.id, r.name);
                          }}
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-destructive hover:bg-accent cursor-pointer"
                        >
                          <Trash2 className="size-3.5" />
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
          setSearchQuery("");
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

      {/* Visual indicator when dragging folder over Repos Sidebar */}
      <AnimatePresence>
        {isReposDropActive && (
          <motion.div
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.15 }}
            className="pointer-events-none absolute inset-x-3 bottom-3 z-30 flex items-center justify-center gap-2 rounded-lg border-2 border-dashed border-primary bg-background/95 px-3 py-2 text-xs font-semibold text-primary shadow-lg backdrop-blur-xs"
          >
            <FolderGit2 className="size-4 animate-bounce shrink-0" />
            <span className="truncate">{t("repos.dropToAdd", "Drop folder to add repository")}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </aside>
  );
}