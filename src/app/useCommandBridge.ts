import { useEffect } from "react";
import { usePaletteStore } from "@/app/palette";
import { useSettingsStore } from "@/app/settings";
import { useAccountStore, useAccountForRepo } from "@/features/accounts/store";
import { useRepoStore } from "@/features/repos/store";
import { useThemeStore } from "@/app/theme";
import { useEditorStore } from "@/features/editor/store";
import { useSearchStore } from "@/features/search/store";
import { useTerminalStore } from "@/features/terminal/store";
import { useStashStore } from "@/features/stash/store";
import { useWorktreeStore } from "@/features/worktrees/store";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { confirmAction } from "@/lib/confirm";
import { formatPushProgressDetail } from "@/lib/utils";
import { useTranslation } from "react-i18next";

/**
 * Bridges app-wide actions into the command palette. Mount once at the App
 * root. Each command is registered/unregistered as the relevant state appears,
 * so the palette always reflects current capabilities.
 */
export function useCommandBridge(onRefresh?: () => void) {
  const { t: tr, i18n } = useTranslation();
  const register = usePaletteStore((s) => s.register);
  const setPaletteOpen = usePaletteStore((s) => s.setOpen);
  const setSettingsOpen = useSettingsStore((s) => s.setOpen);
  const setSwitcherOpen = useAccountStore((s) => s.setSwitcherOpen);
  const setTheme = useThemeStore((s) => s.set);
  const repos = useRepoStore((s) => s.repos);
  const activeRepoId = useRepoStore((s) => s.activeRepoId);
  const selectRepo = useRepoStore((s) => s.selectRepo);
  const refreshRepos = useRepoStore((s) => s.loadRepos);
  // Palette git ops follow the *per-repo* account first, then fall back
  // to the global default — same priority as the toolbar.
  const current = useAccountForRepo(activeRepoId);

  const activeRepo = repos.find((r) => r.id === activeRepoId);

  // Stable commands.
  useEffect(() => {
    const unregisters: (() => void)[] = [];

    unregisters.push(
      register({
        id: "palette.toggle",
        label: tr("palette.title", "Open command palette"),
        group: "Palette",
        shortcut: "⌘K",
        perform: () => setPaletteOpen(true),
      }),
      register({
        id: "workspace.viewChanges",
        label: tr("workspace.viewChanges", "Switch to Git Changes View"),
        group: "Workspace",
        shortcut: "⌘1",
        perform: () => useEditorStore.getState().setViewMode("changes"),
      }),
      register({
        id: "workspace.viewExplorer",
        label: tr("workspace.viewExplorer", "Switch to Project File Explorer"),
        group: "Workspace",
        shortcut: "⌘2",
        perform: () => useEditorStore.getState().setViewMode("explorer"),
      }),
      register({
        id: "workspace.viewSearch",
        label: tr("workspace.viewSearch", "Search in Files"),
        group: "Workspace",
        shortcut: "⌘⇧F",
        perform: () => {
          useEditorStore.getState().setViewMode("search");
          useSearchStore.getState().triggerFocus();
        },
      }),
      register({
        id: "terminal.toggle",
        label: tr("terminal.toggleCmd", "Toggle Integrated Terminal"),
        group: "Terminal",
        shortcut: "Ctrl+`",
        perform: () => {
          useTerminalStore.getState().toggleTerminalPanel();
        },
      }),
      register({
        id: "terminal.new",
        label: tr("terminal.newCmd", "Create New Terminal"),
        group: "Terminal",
        perform: () => {
          const currentRepos = useRepoStore.getState().repos;
          const curRepo = currentRepos.find(
            (r) => r.id === useRepoStore.getState().activeRepoId,
          );
          const termStore = useTerminalStore.getState();
          termStore.openTerminalPanel();
          termStore.createSession({
            cwd: curRepo?.path,
            repoName: curRepo?.name,
          });
        },
      }),
      register({
        id: "editor.closeActiveTab",
        label: tr("editor.closeActiveTab", "Close active editor tab"),
        group: "Editor",
        shortcut: "⌘W",
        perform: () => {
          const s = useEditorStore.getState();
          const isSftp = s.viewMode === "sftp";
          const activePath = isSftp ? s.activeRemoteTabPath : s.activeTabPath;
          if (activePath) s.closeTab(activePath, isSftp);
        },
      }),
      register({
        id: "editor.closeAllTabs",
        label: tr("editor.closeAllTabs", "Close all editor tabs"),
        group: "Editor",
        perform: () => useEditorStore.getState().closeAllTabs(),
      }),
      register({
        id: "settings.open",
        label: tr("settings.title", "Settings"),
        group: "General",
        shortcut: "⌘,",
        perform: () => setSettingsOpen(true),
      }),
      register({
        id: "accounts.switch",
        label: tr("accounts.title", "Switch account"),
        group: "Accounts",
        shortcut: "⌘⇧A",
        perform: () => setSwitcherOpen(true),
      }),
      register({
        id: "theme.cycle",
        label: tr("cmd.cycleTheme", "Cycle theme"),
        group: "View",
        perform: () => {
          const m = useThemeStore.getState().mode;
          const next =
            m === "light" ? "dark" : m === "dark" ? "system" : "light";
          setTheme(next);
          notify.info(`Theme: ${next}`);
        },
      }),
      register({
        id: "repos.refresh",
        label: tr("cmd.refreshRepos", "Refresh repository list"),
        group: "Repository",
        perform: async () => {
          try {
            await notify.promise(refreshRepos(), {
              loading: tr("cmd.refreshing", "Refreshing…"),
              success: tr("cmd.refreshed", "Repositories refreshed"),
              error: tr("cmd.refreshFailed", "Refresh failed"),
            });
          } catch (e) {
            notify.error(e);
          }
        },
      }),
      register({
        id: "repos.removeAll",
        label: tr("cmd.removeAllRepos", "Remove all repositories"),
        group: "Repository",
        perform: async () => {
          const count = useRepoStore.getState().repos.length;
          if (count === 0) {
            notify.info(tr("empty.noRepos", "No repositories to remove"));
            return;
          }
          const ok = await confirmAction({
            title: tr("confirm.removeAllReposTitle", "Remove all repositories"),
            description: tr(
              "confirm.removeAllReposDesc",
              `Remove all ${count} repositories from GitPilot? Your local files and Git history on disk will not be deleted.`,
              { count },
            ),
            confirmText: tr("actions.removeAllRepos", "Remove all"),
            cancelText: tr("actions.cancel", "Cancel"),
            variant: "danger",
          });
          if (!ok) return;
          try {
            await useRepoStore.getState().removeAllRepos();
            notify.success(tr("repos.allRemovedSuccess", "All repositories removed"));
          } catch (e) {
            notify.error(e);
          }
        },
      }),
      register({
        id: "ping.health",
        label: tr("cmd.ping", "Health check"),
        group: "System",
        perform: async () => {
          try {
            const r = await ipc.ping();
            notify.success(`ping → ${r}`);
          } catch (e) {
            notify.error(e);
          }
        },
      }),
    );

    // Git operations — only if a repo is active.
    if (activeRepo) {
      unregisters.push(
        register({
          id: "git.fetch",
          label: tr("cmd.fetch", "Fetch from remote"),
          group: "Git",
          perform: async () => {
            try {
              const isRepo = await ipc.repos.isRepo(activeRepo.path);
              if (!isRepo) {
                notify.error(tr("toolbar.notRepo", "This folder is not a Git repository"));
                return;
              }
              const fetchPromise = ipc.remote
                .fetch({
                  repo_path: activeRepo.path,
                  remote: "origin",
                  prune: true,
                  account_id: current?.id ?? null,
                })
                .then((res) => {
                  onRefresh?.();
                  return res;
                });
              await notify.promise(fetchPromise, {
                loading: tr("cmd.fetching", "Fetching…"),
                success: tr("toolbar.fetched", "Fetched remote changes"),
                error: tr("cmd.fetchFailed", "Fetch failed"),
              });
            } catch (_e) {
              // already toasted
            }
          },
        }),
        register({
          id: "git.pull",
          label: tr("cmd.pull", "Pull from remote"),
          group: "Git",
          perform: async () => {
            try {
              const isRepo = await ipc.repos.isRepo(activeRepo.path);
              if (!isRepo) {
                notify.error(tr("toolbar.notRepo", "This folder is not a Git repository"));
                return;
              }
              const branch = await ipc.repos.branchInfo(activeRepo.path);
              if (!branch?.name) {
                notify.error(tr("cmd.noBranch", "No branch to pull"));
                return;
              }
              const pullPromise = ipc.remote
                .pull({
                  repo_path: activeRepo.path,
                  remote: "origin",
                  branch: branch.name,
                  fast_forward: false,
                  account_id: current?.id ?? null,
                })
                .then((res) => {
                  onRefresh?.();
                  return res;
                });
              await notify.promise(pullPromise, {
                loading: tr("cmd.pulling", "Pulling…"),
                success: tr("cmd.pulled", "Pulled"),
                error: tr("cmd.pullFailed", "Pull failed"),
              });
            } catch (_e) {
              // already toasted
            }
          },
        }),
        register({
          id: "git.push",
          label: tr("cmd.push", "Push to remote"),
          group: "Git",
          perform: async () => {
            try {
              const isRepo = await ipc.repos.isRepo(activeRepo.path);
              if (!isRepo) {
                notify.error(tr("toolbar.notRepo", "This folder is not a Git repository"));
                return;
              }
              const branch = await ipc.repos.branchInfo(activeRepo.path);
              if (!branch?.name) {
                notify.error(tr("cmd.noBranch", "No branch to push"));
                return;
              }
              const hasUpstream = Boolean(branch.upstream);
              const hasUnpushedCommits = (branch.ahead ?? 0) > 0 || (branch.unpushed ?? 0) > 0;
              if (hasUpstream && !hasUnpushedCommits) {
                notify.info(
                  tr(
                    "toolbar.alreadyUpToDate",
                    "Everything up-to-date. No new commits to push.",
                  ),
                );
                return;
              }
              const pushPromise = ipc.remote
                .push({
                  repo_path: activeRepo.path,
                  remote: "origin",
                  branch: branch.name,
                  force: false,
                  account_id: current?.id ?? null,
                })
                .then((res) => {
                  onRefresh?.();
                  return res;
                });
              await notify.promise(
                pushPromise,
                {
                  loading: tr("cmd.pushing", "Pushing…"),
                  success: tr("cmd.pushed", "Pushed"),
                  error: tr("cmd.pushFailed", "Push failed"),
                },
                (updateLoading) =>
                  ipc.onPushProgress((evt) => {
                    if (evt.repo_path !== activeRepo.path) return;
                    updateLoading(
                      `${tr("cmd.pushing", "Pushing…")} ${evt.percentage}%`,
                      formatPushProgressDetail(evt),
                    );
                  }),
              );
            } catch (_e) {
              // already toasted
            }
          },
        }),
        register({
          id: "git.release",
          label: tr("release.title", "Release & Tag Manager"),
          group: "Git",
          perform: async () => {
            // Trigger toolbar release button click
            const btn = document.querySelector<HTMLButtonElement>("button[title*='Release']");
            if (btn) btn.click();
          },
        }),
        register({
          id: "git.stash",
          label: tr("cmd.stash", "Stash changes…"),
          group: "Git",
          perform: () => {
            useStashStore.getState().setSaveDialogOpen(true, false);
          },
        }),
        register({
          id: "git.stashManage",
          label: tr("cmd.stashManage", "Manage stashes…"),
          group: "Git",
          perform: () => {
            useStashStore.getState().setManageModalOpen(true);
          },
        }),
        register({
          id: "git.worktreeAdd",
          label: tr("cmd.worktreeAdd", "Worktree: Add new worktree…"),
          group: "Git",
          perform: () => {
            useWorktreeStore.getState().setAddDialogOpen(true);
          },
        }),
        register({
          id: "git.worktreeManage",
          label: tr("cmd.worktreeManage", "Worktree: Manage worktrees…"),
          group: "Git",
          perform: () => {
            useWorktreeStore.getState().setManageModalOpen(true);
          },
        }),
      );
    }

    // Repo switcher commands — one per repo, regenerated on change.
    const repoUnregisters: (() => void)[] = [];
    for (const r of repos) {
      repoUnregisters.push(
        register({
          id: `repo.select.${r.id}`,
          label: tr("cmd.openRepo", "Open: {{name}}", { name: r.name }),
          hint: r.path,
          group: "Repository",
          perform: () => selectRepo(r.id),
        }),
      );
    }

    return () => {
      for (const u of unregisters) u();
      for (const u of repoUnregisters) u();
    };
  }, [register, setPaletteOpen, setSettingsOpen, setSwitcherOpen, setTheme, repos, activeRepoId, selectRepo, refreshRepos, activeRepo, current?.id, i18n.language, tr, onRefresh]);
}
