import { create } from "zustand";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";
import { pathsEqual } from "@/lib/utils";

interface WorktreeState {
  worktrees: ipc.WorktreeInfo[];
  isLoading: boolean;
  manageModalOpen: boolean;
  addDialogOpen: boolean;

  setManageModalOpen: (open: boolean) => void;
  setAddDialogOpen: (open: boolean) => void;

  loadWorktrees: (repoPath: string) => Promise<ipc.WorktreeInfo[]>;
  addWorktree: (input: ipc.AddWorktreeInput) => Promise<ipc.WorktreeInfo>;
  removeWorktree: (
    repoPath: string,
    worktreePath: string,
    options?: { force?: boolean; deleteDirectory?: boolean; deleteBranch?: string | null },
  ) => Promise<boolean>;
  lockWorktree: (repoPath: string, worktreePath: string, reason?: string) => Promise<boolean>;
  unlockWorktree: (repoPath: string, worktreePath: string) => Promise<boolean>;
  pruneWorktrees: (repoPath: string) => Promise<boolean>;
  openWorktreeInGitPilot: (worktreePath: string) => Promise<void>;
}

export const useWorktreeStore = create<WorktreeState>((set, get) => ({
  worktrees: [],
  isLoading: false,
  manageModalOpen: false,
  addDialogOpen: false,

  setManageModalOpen: (open) => set({ manageModalOpen: open }),
  setAddDialogOpen: (open) => set({ addDialogOpen: open }),

  loadWorktrees: async (repoPath: string) => {
    if (!repoPath) {
      set({ worktrees: [] });
      return [];
    }
    set({ isLoading: true });
    try {
      const list = await ipc.worktree.list(repoPath);
      set({ worktrees: list, isLoading: false });
      return list;
    } catch (err) {
      // If folder is not a git repository or invalid, return empty list gracefully
      set({ worktrees: [], isLoading: false });
      return [];
    }
  },

  addWorktree: async (input: ipc.AddWorktreeInput) => {
    const created = await ipc.worktree.add(input);
    await get().loadWorktrees(input.repo_path);
    return created;
  },

  removeWorktree: async (repoPath, worktreePath, options) => {
    // 1. If GitPilot is currently viewing this worktree as activeRepo, switch back to main repo first
    const repoStore = useRepoStore.getState();
    const activeRepo = repoStore.repos.find((r) => r.id === repoStore.activeRepoId);
    if (activeRepo && pathsEqual(activeRepo.path, worktreePath)) {
      const mainWt = get().worktrees.find((w) => w.is_main);
      const targetMainPath = mainWt ? mainWt.path : repoPath;
      const mainRepo = repoStore.repos.find((r) => pathsEqual(r.path, targetMainPath));
      if (mainRepo) {
        repoStore.selectRepo(mainRepo.id);
        // Give Windows OS and GitPilot a brief moment to release directory handles
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }

    // 2. Remove worktree in Git CLI (with directory trash & optional branch removal)
    await ipc.worktree.remove({
      repo_path: repoPath,
      worktree_path: worktreePath,
      force: options?.force ?? false,
      delete_directory: options?.deleteDirectory ?? true,
      delete_branch: options?.deleteBranch ?? null,
    });

    // 3. Remove this worktree from GitPilot's repository sidebar list if present
    const matchedRepo = repoStore.repos.find((r) => pathsEqual(r.path, worktreePath));
    if (matchedRepo) {
      await repoStore.removeRepo(matchedRepo.id);
    }

    // 4. Reload worktrees
    await get().loadWorktrees(repoPath);
    return true;
  },

  lockWorktree: async (repoPath: string, worktreePath: string, reason?: string) => {
    await ipc.worktree.lock({
      repo_path: repoPath,
      worktree_path: worktreePath,
      reason: reason ?? null,
    });
    await get().loadWorktrees(repoPath);
    return true;
  },

  unlockWorktree: async (repoPath: string, worktreePath: string) => {
    await ipc.worktree.unlock({
      repo_path: repoPath,
      worktree_path: worktreePath,
    });
    await get().loadWorktrees(repoPath);
    return true;
  },

  pruneWorktrees: async (repoPath: string) => {
    await ipc.worktree.prune(repoPath);
    await get().loadWorktrees(repoPath);
    return true;
  },

  openWorktreeInGitPilot: async (worktreePath: string) => {
    const repoStore = useRepoStore.getState();
    const existing = repoStore.repos.find((r) => pathsEqual(r.path, worktreePath));
    if (existing) {
      repoStore.selectRepo(existing.id);
    } else {
      await repoStore.addRepo(worktreePath);
    }
  },
}));

