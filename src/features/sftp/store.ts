import { create } from "zustand";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { useRepoStore } from "@/features/repos/store";

export interface SftpProgressInfo {
  file: string;
  current: number;
  total: number;
  percent: number; // Overall percent (0-100)
  filePercent?: number; // Current file percent (0-100)
  direction: "upload" | "download";
}

interface SftpState {
  profiles: ipc.SftpProfile[];
  activeProfileId: string | null;
  isLoadingProfiles: boolean;
  isConnecting: boolean;
  isConnected: boolean;
  connectionBanner: string | null;

  isScanning: boolean;
  isTransferring: boolean;
  activeTransfer: SftpProgressInfo | null;

  compareResults: ipc.SftpCompareResult[];
  selectedPaths: Set<string>;

  remoteFiles: ipc.SftpRemoteItem[];
  currentRemoteDir: string;
  remoteDirHistory: string[];

  filterStatus: "changes" | "all" | "modified" | "local_only" | "remote_only";
  searchQuery: string;
  subView: "compare" | "remote_tree";
  treeViewMode: "tree" | "list";

  // Profile modal state
  editingProfile: ipc.SftpProfile | null;
  isProfileModalOpen: boolean;

  // Actions
  loadProfiles: (repoId?: string | null) => Promise<void>;
  setActiveProfileId: (id: string | null) => void;
  setFilterStatus: (filter: "changes" | "all" | "modified" | "local_only" | "remote_only") => void;
  setTreeViewMode: (mode: "tree" | "list") => void;
  setSearchQuery: (query: string) => void;
  setSubView: (view: "compare" | "remote_tree") => void;
  setEditingProfile: (profile: ipc.SftpProfile | null) => void;
  setIsProfileModalOpen: (open: boolean) => void;

  toggleSelectPath: (path: string) => void;
  selectAllPaths: (paths: string[]) => void;
  selectByStatus: (status: ipc.SftpSyncStatus) => void;
  clearSelectedPaths: () => void;

  testConnection: (profile: ipc.SftpProfile) => Promise<boolean>;
  saveProfile: (profile: ipc.SftpProfile) => Promise<void>;
  deleteProfile: (id: string) => Promise<void>;

  scanCompare: (localBase: string) => Promise<void>;
  fetchRemoteDir: (dir?: string) => Promise<void>;
  navigateToRemoteDir: (dir: string) => Promise<void>;
  navigateUpRemoteDir: () => Promise<void>;

  uploadSelected: (localBase: string) => Promise<void>;
  downloadSelected: (localBase: string) => Promise<void>;
  syncUp: (localBase: string) => Promise<void>;
  syncDown: (localBase: string) => Promise<void>;
  uploadSingle: (localBase: string, relativePath: string) => Promise<void>;
  downloadSingle: (localBase: string, relativePath: string) => Promise<void>;
  cancelTransfer: () => Promise<void>;
  deleteRemoteItem: (remotePath: string, isDir: boolean) => Promise<void>;
  createRemoteFolder: (folderName: string) => Promise<void>;

  // Remote tree cache by profile ID
  remoteDirCacheByProfile: Record<string, Record<string, ipc.SftpRemoteItem[]>>;
  remoteExpandedByProfile: Record<string, Record<string, boolean>>;
  remoteFolderLimitsByProfile: Record<string, Record<string, number>>;

  setRemoteDirCache: (profileId: string, dirPath: string, items: ipc.SftpRemoteItem[]) => void;
  setRemoteExpanded: (profileId: string, folderPath: string, expanded: boolean) => void;
  setRemoteAllExpanded: (profileId: string, expandedMap: Record<string, boolean>) => void;
  setRemoteFolderLimit: (profileId: string, folderPath: string, limit: number) => void;
  clearRemoteCache: (profileId?: string) => void;
}

let progressUnlisten: UnlistenFn | null = null;

export const useSftpStore = create<SftpState>((set, get) => {
  // Initialize Tauri event listener for transfer progress
  if (typeof window !== "undefined" && !progressUnlisten) {
    listen<{
      file: string;
      current: number;
      total: number;
      direction: "upload" | "download";
      percent?: number;
      file_percent?: number;
    }>("sftp-progress", (event) => {
      const { file, current, total, direction, percent: customPercent, file_percent } = event.payload;
      const percent =
        customPercent !== undefined
          ? customPercent
          : total > 0
          ? Math.round((current / total) * 100)
          : 0;
      set({
        isTransferring: true,
        activeTransfer: {
          file,
          current,
          total,
          percent,
          filePercent: file_percent ?? percent,
          direction,
        },
      });
    }).then((unlisten) => {
      progressUnlisten = unlisten;
    }).catch(() => {});
  }

  return {
    profiles: [],
    activeProfileId: null,
    isLoadingProfiles: false,
    isConnecting: false,
    isConnected: false,
    connectionBanner: null,

    isScanning: false,
    isTransferring: false,
    activeTransfer: null,

    compareResults: [],
    selectedPaths: new Set<string>(),

    remoteFiles: [],
    currentRemoteDir: "",
    remoteDirHistory: [],

    filterStatus: "changes",
    searchQuery: "",
    subView: "compare",
    treeViewMode: "tree",

    editingProfile: null,
    isProfileModalOpen: false,

    remoteDirCacheByProfile: {},
    remoteExpandedByProfile: {},
    remoteFolderLimitsByProfile: {},

    setRemoteDirCache: (profileId, dirPath, items) => {
      set((state) => {
        const curProfileMap = state.remoteDirCacheByProfile[profileId] || {};
        return {
          remoteDirCacheByProfile: {
            ...state.remoteDirCacheByProfile,
            [profileId]: {
              ...curProfileMap,
              [dirPath]: items,
            },
          },
        };
      });
    },

    setRemoteExpanded: (profileId, folderPath, expanded) => {
      set((state) => {
        const curProfileExpanded = state.remoteExpandedByProfile[profileId] || {};
        return {
          remoteExpandedByProfile: {
            ...state.remoteExpandedByProfile,
            [profileId]: {
              ...curProfileExpanded,
              [folderPath]: expanded,
            },
          },
        };
      });
    },

    setRemoteAllExpanded: (profileId, expandedMap) => {
      set((state) => ({
        remoteExpandedByProfile: {
          ...state.remoteExpandedByProfile,
          [profileId]: expandedMap,
        },
      }));
    },

    setRemoteFolderLimit: (profileId, folderPath, limit) => {
      set((state) => {
        const curLimits = state.remoteFolderLimitsByProfile[profileId] || {};
        return {
          remoteFolderLimitsByProfile: {
            ...state.remoteFolderLimitsByProfile,
            [profileId]: {
              ...curLimits,
              [folderPath]: limit,
            },
          },
        };
      });
    },

    clearRemoteCache: (profileId) => {
      set((state) => {
        if (!profileId) {
          return {
            remoteDirCacheByProfile: {},
            remoteExpandedByProfile: {},
            remoteFolderLimitsByProfile: {},
          };
        }
        const nextDir = { ...state.remoteDirCacheByProfile };
        const nextExp = { ...state.remoteExpandedByProfile };
        const nextLim = { ...state.remoteFolderLimitsByProfile };
        delete nextDir[profileId];
        delete nextExp[profileId];
        delete nextLim[profileId];
        return {
          remoteDirCacheByProfile: nextDir,
          remoteExpandedByProfile: nextExp,
          remoteFolderLimitsByProfile: nextLim,
        };
      });
    },

    loadProfiles: async (repoId) => {
      set({ isLoadingProfiles: true });
      try {
        const list = await ipc.sftp.listProfiles(repoId);
        set({ profiles: list });

        const current = get().activeProfileId;
        if (!current && list.length > 0) {
          set({ activeProfileId: list[0].id });
        } else if (current && !list.some((p) => p.id === current)) {
          set({ activeProfileId: list[0]?.id ?? null });
        }
      } catch (err: unknown) {
        notify.error(notify.humanize(notify.fromError(err)));
      } finally {
        set({ isLoadingProfiles: false });
      }
    },

    setActiveProfileId: (id) => {
      set({
        activeProfileId: id,
        compareResults: [],
        remoteFiles: [],
        selectedPaths: new Set(),
        isConnected: false,
        connectionBanner: null,
        activeTransfer: null,
      });
    },

    setFilterStatus: (filterStatus) => set({ filterStatus }),
    setTreeViewMode: (treeViewMode) => set({ treeViewMode }),
    setSearchQuery: (searchQuery) => set({ searchQuery }),
    setSubView: (subView) => set({ subView }),
    setEditingProfile: (editingProfile) => set({ editingProfile }),
    setIsProfileModalOpen: (isProfileModalOpen) => set({ isProfileModalOpen }),

    toggleSelectPath: (path) => {
      const next = new Set(get().selectedPaths);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      set({ selectedPaths: next });
    },

    selectAllPaths: (paths) => {
      set({ selectedPaths: new Set(paths) });
    },

    selectByStatus: (status) => {
      const paths = get()
        .compareResults.filter((r) => r.status === status && !r.is_dir)
        .map((r) => r.relative_path);
      set({ selectedPaths: new Set(paths) });
    },

    clearSelectedPaths: () => {
      set({ selectedPaths: new Set() });
    },

    testConnection: async (profile) => {
      set({ isConnecting: true });
      try {
        const banner = await ipc.sftp.testConnection(profile);
        notify.success(banner || "Connection test successful!");
        return true;
      } catch (err: unknown) {
        notify.error(notify.humanize(notify.fromError(err)));
        return false;
      } finally {
        set({ isConnecting: false });
      }
    },

    saveProfile: async (profile) => {
      try {
        await ipc.sftp.upsertProfile(profile);
        notify.success("SFTP profile saved.");
        await get().loadProfiles(profile.repo_id);
        set({
          activeProfileId: profile.id,
          isProfileModalOpen: false,
          editingProfile: null,
        });
      } catch (err: unknown) {
        notify.error(notify.humanize(notify.fromError(err)));
      }
    },

    deleteProfile: async (id) => {
      try {
        await ipc.sftp.deleteProfile(id);
        notify.success("SFTP profile removed.");
        const remaining = get().profiles.filter((p) => p.id !== id);
        set({
          profiles: remaining,
          activeProfileId: remaining[0]?.id ?? null,
          compareResults: [],
          remoteFiles: [],
        });
      } catch (err: unknown) {
        notify.error(notify.humanize(notify.fromError(err)));
      }
    },

    scanCompare: async (localBase) => {
      const { activeProfileId, profiles } = get();
      if (!activeProfileId) {
        notify.error("Please select or create an SFTP profile first.");
        return;
      }
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;

      set({ isScanning: true });
      try {
        const results = await ipc.sftp.compareWorkspace(
          activeProfileId,
          localBase,
          profile.remote_path,
        );
        set({
          compareResults: results,
          isConnected: true,
          selectedPaths: new Set(),
        });
        notify.success(`Compared ${results.length} items with remote server.`);
      } catch (err: unknown) {
        notify.error(notify.humanize(notify.fromError(err)));
      } finally {
        set({ isScanning: false });
      }
    },

    fetchRemoteDir: async (dir) => {
      const { activeProfileId, profiles } = get();
      if (!activeProfileId) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;

      const targetDir =
        dir !== undefined ? dir : get().currentRemoteDir || profile.remote_path;

      set({ isScanning: true });
      try {
        const items = await ipc.sftp.listRemote(activeProfileId, targetDir);
        set({
          remoteFiles: items,
          currentRemoteDir: targetDir,
          isConnected: true,
        });
      } catch (err: unknown) {
        notify.error(notify.humanize(notify.fromError(err)));
      } finally {
        set({ isScanning: false });
      }
    },

    navigateToRemoteDir: async (dir) => {
      const current = get().currentRemoteDir;
      if (current && current !== dir) {
        set((s) => ({ remoteDirHistory: [...s.remoteDirHistory, current] }));
      }
      await get().fetchRemoteDir(dir);
    },

    navigateUpRemoteDir: async () => {
      const { currentRemoteDir } = get();
      if (!currentRemoteDir || currentRemoteDir === "/" || currentRemoteDir === ".")
        return;
      const parts = currentRemoteDir
        .replace(/\\/g, "/")
        .split("/")
        .filter(Boolean);
      parts.pop();
      const parent =
        parts.length === 0
          ? "/"
          : currentRemoteDir.startsWith("/")
          ? "/" + parts.join("/")
          : parts.join("/");
      await get().fetchRemoteDir(parent);
    },

    uploadSelected: async (localBase) => {
      const { activeProfileId, profiles, selectedPaths } = get();
      if (!activeProfileId || selectedPaths.size === 0) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;

      const paths = Array.from(selectedPaths);
      set({
        isTransferring: true,
        activeTransfer: {
          file: paths[0] || "",
          current: 0,
          total: 0,
          percent: 0,
          direction: "upload",
        },
      });

      try {
        const count = await ipc.sftp.uploadBatch(
          activeProfileId,
          localBase,
          profile.remote_path,
          paths,
        );
        set({ isTransferring: false, activeTransfer: null, selectedPaths: new Set() });
        notify.success(`Uploaded ${count} file(s) to server.`);
        
        // Optimistic in-memory update for compare list
        const { compareResults, currentRemoteDir } = get();
        if (compareResults.length > 0) {
          const pathSet = new Set(
            paths.map((p) => p.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase())
          );
          const updated = compareResults.map((item) => {
            const itemPath = item.relative_path.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
            const isMatched =
              pathSet.has(itemPath) ||
              Array.from(pathSet).some((p) => itemPath.startsWith(p + "/"));
            if (!isMatched) return item;
            return {
              ...item,
              status: "synced" as const,
              remote_size: item.local_size ?? item.remote_size,
              remote_modified_at: item.local_modified_at ?? item.remote_modified_at,
            };
          });
          set({ compareResults: updated });
        }
        if (currentRemoteDir) {
          get().fetchRemoteDir(currentRemoteDir).catch(() => {});
        }
      } catch (err: unknown) {
        set({ isTransferring: false, activeTransfer: null });
        const msg = notify.fromError(err);
        if (!msg.toLowerCase().includes("cancel")) {
          notify.error(notify.humanize(msg));
        }
      }
    },

    downloadSelected: async (localBase) => {
      const { activeProfileId, profiles, selectedPaths } = get();
      if (!activeProfileId || selectedPaths.size === 0) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;

      const paths = Array.from(selectedPaths);
      set({
        isTransferring: true,
        activeTransfer: {
          file: paths[0] || "",
          current: 0,
          total: 0,
          percent: 0,
          direction: "download",
        },
      });

      try {
        const count = await ipc.sftp.downloadBatch(
          activeProfileId,
          localBase,
          profile.remote_path,
          paths,
        );
        set({ isTransferring: false, activeTransfer: null, selectedPaths: new Set() });
        notify.success(`Downloaded ${count} file(s) from server.`);
        
        // Optimistic in-memory update for compare list
        const { compareResults, currentRemoteDir } = get();
        if (compareResults.length > 0) {
          const pathSet = new Set(
            paths.map((p) => p.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase())
          );
          const updated = compareResults.map((item) => {
            const itemPath = item.relative_path.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
            const isMatched =
              pathSet.has(itemPath) ||
              Array.from(pathSet).some((p) => itemPath.startsWith(p + "/"));
            if (!isMatched) return item;
            return {
              ...item,
              status: "synced" as const,
              local_size: item.remote_size ?? item.local_size,
              local_modified_at: item.remote_modified_at ?? item.local_modified_at,
            };
          });
          set({ compareResults: updated });
        }
        if (currentRemoteDir) {
          get().fetchRemoteDir(currentRemoteDir).catch(() => {});
        }
      } catch (err: unknown) {
        set({ isTransferring: false, activeTransfer: null });
        const msg = notify.fromError(err);
        if (!msg.toLowerCase().includes("cancel")) {
          notify.error(notify.humanize(msg));
        }
      }
    },

    syncUp: async (localBase) => {
      const { compareResults, activeProfileId, profiles } = get();
      if (!activeProfileId) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;

      const targets = compareResults
        .filter((r) => (r.status === "modified" || r.status === "local_only") && !r.is_dir)
        .map((r) => r.relative_path);

      if (targets.length === 0) {
        notify.info("Everything is already synced with server.");
        return;
      }

      set({
        isTransferring: true,
        activeTransfer: {
          file: targets[0],
          current: 0,
          total: 0,
          percent: 0,
          direction: "upload",
        },
      });

      try {
        const count = await ipc.sftp.uploadBatch(
          activeProfileId,
          localBase,
          profile.remote_path,
          targets,
        );
        set({ isTransferring: false, activeTransfer: null, selectedPaths: new Set() });
        notify.success(`Sync Up completed: ${count} file(s) uploaded.`);
        
        // Optimistic in-memory update for compare list
        const targetSet = new Set(
          targets.map((p) => p.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase())
        );
        const updated = compareResults.map((item) => {
          const itemPath = item.relative_path.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
          if (!targetSet.has(itemPath)) return item;
          return {
            ...item,
            status: "synced" as const,
            remote_size: item.local_size ?? item.remote_size,
            remote_modified_at: item.local_modified_at ?? item.remote_modified_at,
          };
        });
        set({ compareResults: updated });

        const { currentRemoteDir } = get();
        if (currentRemoteDir) {
          get().fetchRemoteDir(currentRemoteDir).catch(() => {});
        }
      } catch (err: unknown) {
        set({ isTransferring: false, activeTransfer: null });
        const msg = notify.fromError(err);
        if (!msg.toLowerCase().includes("cancel")) {
          notify.error(notify.humanize(msg));
        }
      }
    },

    syncDown: async (localBase) => {
      const { compareResults, activeProfileId, profiles } = get();
      if (!activeProfileId) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;

      const targets = compareResults
        .filter((r) => (r.status === "modified" || r.status === "remote_only") && !r.is_dir)
        .map((r) => r.relative_path);

      if (targets.length === 0) {
        notify.info("Everything is already up to date locally.");
        return;
      }

      set({
        isTransferring: true,
        activeTransfer: {
          file: targets[0],
          current: 0,
          total: 0,
          percent: 0,
          direction: "download",
        },
      });

      try {
        const count = await ipc.sftp.downloadBatch(
          activeProfileId,
          localBase,
          profile.remote_path,
          targets,
        );
        set({ isTransferring: false, activeTransfer: null, selectedPaths: new Set() });
        notify.success(`Sync Down completed: ${count} file(s) downloaded.`);
        
        // Optimistic in-memory update for compare list
        const targetSet = new Set(
          targets.map((p) => p.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase())
        );
        const updated = compareResults.map((item) => {
          const itemPath = item.relative_path.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
          if (!targetSet.has(itemPath)) return item;
          return {
            ...item,
            status: "synced" as const,
            local_size: item.remote_size ?? item.local_size,
            local_modified_at: item.remote_modified_at ?? item.local_modified_at,
          };
        });
        set({ compareResults: updated });

        const { currentRemoteDir } = get();
        if (currentRemoteDir) {
          get().fetchRemoteDir(currentRemoteDir).catch(() => {});
        }
      } catch (err: unknown) {
        set({ isTransferring: false, activeTransfer: null });
        const msg = notify.fromError(err);
        if (!msg.toLowerCase().includes("cancel")) {
          notify.error(notify.humanize(msg));
        }
      }
    },

    uploadSingle: async (localBase, relativePath) => {
      let { activeProfileId, profiles } = get();
      if (!activeProfileId || profiles.length === 0) {
        const currentRepo = useRepoStore.getState().activeRepoId;
        await get().loadProfiles(currentRepo);
        activeProfileId = get().activeProfileId;
        profiles = get().profiles;
      }
      if (!activeProfileId) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;

      const cleanRel = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
      set({
        isTransferring: true,
        activeTransfer: {
          file: cleanRel,
          current: 0,
          total: 0,
          percent: 0,
          direction: "upload",
        },
      });

      try {
        const count = await ipc.sftp.uploadBatch(
          activeProfileId,
          localBase,
          profile.remote_path,
          [cleanRel],
        );
        set({ isTransferring: false, activeTransfer: null });
        if (count > 1) {
          notify.success(`Uploaded ${cleanRel} (${count} files)`);
        } else {
          notify.success(`Uploaded ${cleanRel}`);
        }

        // Optimistic in-memory update for compare list
        const { compareResults, currentRemoteDir } = get();
        if (compareResults.length > 0) {
          const cleanLower = cleanRel.toLowerCase();
          const updated = compareResults.map((item) => {
            const itemPath = item.relative_path.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
            const isMatched = itemPath === cleanLower || itemPath.startsWith(cleanLower + "/");
            if (!isMatched) return item;
            return {
              ...item,
              status: "synced" as const,
              remote_size: item.local_size ?? item.remote_size,
              remote_modified_at: item.local_modified_at ?? item.remote_modified_at,
            };
          });
          set({ compareResults: updated });
        }
        if (currentRemoteDir) {
          get().fetchRemoteDir(currentRemoteDir).catch(() => {});
        }
      } catch (err: unknown) {
        set({ isTransferring: false, activeTransfer: null });
        const msg = notify.fromError(err);
        if (!msg.toLowerCase().includes("cancel")) {
          notify.error(notify.humanize(msg));
        }
      }
    },

    downloadSingle: async (localBase, relativePath) => {
      let { activeProfileId, profiles } = get();
      if (!activeProfileId || profiles.length === 0) {
        const currentRepo = useRepoStore.getState().activeRepoId;
        await get().loadProfiles(currentRepo);
        activeProfileId = get().activeProfileId;
        profiles = get().profiles;
      }
      if (!activeProfileId) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;

      const cleanRel = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
      set({
        isTransferring: true,
        activeTransfer: {
          file: cleanRel,
          current: 0,
          total: 0,
          percent: 0,
          direction: "download",
        },
      });

      try {
        const count = await ipc.sftp.downloadBatch(
          activeProfileId,
          localBase,
          profile.remote_path,
          [cleanRel],
        );
        set({ isTransferring: false, activeTransfer: null });
        if (count > 1) {
          notify.success(`Downloaded ${cleanRel} (${count} files)`);
        } else {
          notify.success(`Downloaded ${cleanRel}`);
        }

        // Optimistic in-memory update for compare list
        const { compareResults, currentRemoteDir } = get();
        if (compareResults.length > 0) {
          const cleanLower = cleanRel.toLowerCase();
          const updated = compareResults.map((item) => {
            const itemPath = item.relative_path.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
            const isMatched = itemPath === cleanLower || itemPath.startsWith(cleanLower + "/");
            if (!isMatched) return item;
            return {
              ...item,
              status: "synced" as const,
              local_size: item.remote_size ?? item.local_size,
              local_modified_at: item.remote_modified_at ?? item.local_modified_at,
            };
          });
          set({ compareResults: updated });
        }
        if (currentRemoteDir) {
          get().fetchRemoteDir(currentRemoteDir).catch(() => {});
        }
      } catch (err: unknown) {
        set({ isTransferring: false, activeTransfer: null });
        const msg = notify.fromError(err);
        if (!msg.toLowerCase().includes("cancel")) {
          notify.error(notify.humanize(msg));
        }
      }
    },

    cancelTransfer: async () => {
      try {
        await ipc.sftp.cancelTransfer();
        set({ isTransferring: false, activeTransfer: null });
        notify.info("Đã hủy quá trình truyền tải tệp.");
      } catch (err: unknown) {
        console.error("Failed to cancel transfer", err);
      }
    },

    deleteRemoteItem: async (remotePath, isDir) => {
      const { activeProfileId } = get();
      if (!activeProfileId) return;
      try {
        await ipc.sftp.deleteRemote(activeProfileId, remotePath, isDir);
        notify.success(`Deleted ${remotePath}`);
        await get().fetchRemoteDir();
      } catch (err: unknown) {
        notify.error(notify.humanize(notify.fromError(err)));
      }
    },

    createRemoteFolder: async (folderName) => {
      const { activeProfileId, currentRemoteDir, profiles } = get();
      if (!activeProfileId || !folderName.trim()) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      const baseDir = currentRemoteDir || profile?.remote_path || "/";
      const fullPath = `${baseDir.replace(/\/+$/, "")}/${folderName.trim()}`;

      try {
        await ipc.sftp.createRemoteDir(activeProfileId, fullPath);
        notify.success(`Created remote folder ${folderName}`);
        await get().fetchRemoteDir();
      } catch (err: unknown) {
        notify.error(notify.humanize(notify.fromError(err)));
      }
    },
  };
});
