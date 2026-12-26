import { create } from "zustand";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { useRepoStore } from "@/features/repos/store";
import { useEditorStore } from "@/features/editor/store";
import { useSettingsStore } from "@/app/settings";
import i18n from "@/lib/i18n";
import { cleanPath, cleanRelPath, joinPath } from "@/lib/path";
import { getSftpLocalBase, getSftpProfileContext, getSftpRemoteRelativePath, getSftpTransferRoot, normalizeSftpRelativePath } from "./editorPaths";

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

  // Servers state
  servers: ipc.SftpServer[];
  isLoadingServers: boolean;
  editingServer: ipc.SftpServer | null;
  isServerModalOpen: boolean;
  isServerManagerOpen: boolean;

  // Profile modal state
  editingProfile: ipc.SftpProfile | null;
  isProfileModalOpen: boolean;

  // Actions
  loadServers: () => Promise<void>;
  saveServer: (server: ipc.SftpServer) => Promise<void>;
  deleteServer: (id: string) => Promise<void>;
  testServerConnection: (server: ipc.SftpServer) => Promise<boolean>;
  setEditingServer: (server: ipc.SftpServer | null) => void;
  setIsServerModalOpen: (open: boolean) => void;
  setIsServerManagerOpen: (open: boolean) => void;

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
  duplicateProfile: (profile: ipc.SftpProfile) => void;
  addIgnorePattern: (pattern: string) => Promise<void>;
  detectVsCodeConfig: (repoPath: string, repoId?: string | null) => Promise<ipc.SftpProfile[]>;
  importVsCodeProfiles: (profiles: ipc.SftpProfile[], repoId?: string | null) => Promise<number>;

  scanCompare: (localBase: string) => Promise<void>;
  fetchRemoteDir: (dir?: string) => Promise<void>;
  navigateToRemoteDir: (dir: string) => Promise<void>;
  navigateUpRemoteDir: () => Promise<void>;

  uploadSelected: (localBase: string) => Promise<void>;
  downloadSelected: (localBase: string) => Promise<void>;
  syncUp: (localBase: string) => Promise<void>;
  syncDown: (localBase: string) => Promise<void>;
  uploadSingle: (localBase: string, relativePath: string) => Promise<boolean>;
  downloadSingle: (localBase: string, relativePath: string) => Promise<boolean>;
  cancelTransfer: () => Promise<void>;
  deleteRemoteItem: (remotePath: string, isDir: boolean) => Promise<void>;
  createRemoteFolder: (folderName: string) => Promise<void>;

  recompareSingleFile: (relativePath: string, localBase?: string) => Promise<void>;
  handleLocalFileSaved: (relativePath: string, content: string, localBase?: string) => Promise<void>;
  handleRemoteFileSaved: (remoteFullPath: string, content: string, localBase?: string) => Promise<void>;

  // Pending remote tab reloads after upload
  pendingRemoteTabUpdates: Record<string, string>;
  setPendingRemoteTabUpdate: (path: string, content: string | null) => void;
  setPendingRemoteTabUpdates: (updates: Record<string, string>) => void;
  markPendingRemoteTabReloads: (localBase: string, paths: string[], context?: string | null) => Promise<void>;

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
let progressDismissTimeout: ReturnType<typeof setTimeout> | null = null;
let compareSettingsGeneration = 0;
let profileLoadGeneration = 0;
let transferGeneration = 0;

function profileRepoPath(profile: ipc.SftpProfile) {
  const state = useRepoStore.getState();
  return state.repos.find((repo) => repo.id === (profile.repo_id ?? state.activeRepoId))?.path ?? "";
}

function profileContext(profile: ipc.SftpProfile | null | undefined) {
  return profile ? getSftpProfileContext(profile, profileRepoPath(profile)) : null;
}

function isCurrentProfile(profile: ipc.SftpProfile, context = profileContext(profile)) {
  const state = useSftpStore.getState();
  return context === profileContext(state.profiles.find((p) => p.id === state.activeProfileId));
}

function resolveTransferRoot(profile: ipc.SftpProfile, localBase: string) {
  const root = getSftpTransferRoot(profileRepoPath(profile), profile, localBase);
  if (!root) notify.error(i18n.t("sftp.localRootChanged", "The local directory no longer matches this profile. Reopen or rescan before transferring."));
  return root;
}

function validateTransferPaths(paths: string[]) {
  const normalized = paths.map(normalizeSftpRelativePath);
  if (normalized.some((path) => path === null)) {
    notify.error(i18n.t("sftp.invalidTransferPath", "Transfer paths must stay inside the configured directory."));
    return null;
  }
  return [...new Set(normalized as string[])];
}

function closeDiffTabsForPaths(paths: string[]) {
  try {
    const editorStore = useEditorStore.getState();
    const targetSet = new Set(paths.map(cleanRelPath));
    const allTabs = [...editorStore.remoteOpenTabs, ...editorStore.openTabs];
    for (const tab of allTabs) {
      if (tab.isDiff && tab.path.startsWith("diff:")) {
        const diffRel = cleanRelPath(tab.path.slice(5));
        const isMatched =
          targetSet.has(diffRel) ||
          Array.from(targetSet).some((p) => p === "." || diffRel.startsWith(p + "/"));
        if (isMatched) {
          editorStore.closeTab(tab.path);
        }
      }
    }
  } catch {
    // ignore
  }
}

function removePathsFromSelected(selectedPaths: Set<string>, pathsToRemove: string[]): Set<string> {
  const next = new Set(selectedPaths);
  const removeSet = new Set(pathsToRemove.map(cleanRelPath));
  for (const p of Array.from(next)) {
    const normalizedPath = cleanRelPath(p);
    const isMatched =
      removeSet.has(normalizedPath) ||
      Array.from(removeSet).some((prefix) => prefix === "." || normalizedPath.startsWith(prefix + "/"));
    if (isMatched) {
      next.delete(p);
    }
  }
  return next;
}

async function markPendingRemoteTabReloads(localBase: string, paths: string[], expectedContext?: string | null) {
  try {
    const editorStore = useEditorStore.getState();
    const { activeProfileId, profiles, setPendingRemoteTabUpdates } = useSftpStore.getState();
    if (!activeProfileId || editorStore.remoteOpenTabs.length === 0 || paths.length === 0) return;
    const profile = profiles.find((p) => p.id === activeProfileId);
    if (!profile) return;
    const context = profileContext(profile);
    if (expectedContext !== undefined && expectedContext !== context) return;

    if (!getSftpTransferRoot(profileRepoPath(profile), profile, localBase)) return;
    const cleanPaths = paths.map(cleanRelPath);

    const updates: Record<string, string> = {};

    for (const tab of editorStore.remoteOpenTabs) {
      if (tab.isDiff) continue;
      const tabRel = getSftpRemoteRelativePath(profile.remote_path, tab.path);
      if (!tabRel) continue;

      // Match exact file path or if file is inside an uploaded folder
      const isMatched = cleanPaths.some(
        (p) =>
          p === "." || tabRel === p || tabRel.startsWith(p + "/"),
      );

      if (isMatched && tabRel) {
        try {
          const res = await ipc.repos.readFileContent(localBase, tabRel);
          updates[tab.path] = res.content;
        } catch {
          // File may not exist locally (deleted) or binary
        }
      }
    }

    if (isCurrentProfile(profile, context) && Object.keys(updates).length > 0) {
      setPendingRemoteTabUpdates(updates);
    }
  } catch (err) {
    console.error("markPendingRemoteTabReloads error", err);
  }
}

function notifyTransferError(err: unknown) {
  const msg = notify.fromError(err);
  if (!msg.toLowerCase().includes("cancel")) {
    notify.error(err);
  }
}

function updateOptimisticCompareSync(
  compareResults: ipc.SftpCompareResult[],
  targetPaths: string[],
  direction: "upload" | "download",
): ipc.SftpCompareResult[] {
  if (compareResults.length === 0 || targetPaths.length === 0) return compareResults;
  const pathSet = new Set(targetPaths.map(cleanRelPath));
  return compareResults.map((item) => {
    const itemPath = cleanRelPath(item.relative_path);
    const isMatched =
      pathSet.has(itemPath) ||
      Array.from(pathSet).some((p) => p === "." || itemPath.startsWith(p + "/"));
    if (!isMatched) return item;
    return {
      ...item,
      status: "synced" as const,
      ...(direction === "upload"
        ? {
            remote_size: item.local_size ?? item.remote_size,
            remote_modified_at: item.local_modified_at ?? item.remote_modified_at,
          }
        : {
            local_size: item.remote_size ?? item.local_size,
            local_modified_at: item.remote_modified_at ?? item.local_modified_at,
          }),
    };
  });
}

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

      if (progressDismissTimeout) {
        clearTimeout(progressDismissTimeout);
        progressDismissTimeout = null;
      }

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

      // Automatically dismiss the transfer progress overlay when completed
      if (percent >= 100 && (total <= 0 || current >= total)) {
        progressDismissTimeout = setTimeout(() => {
          set({ isTransferring: false, activeTransfer: null });
          progressDismissTimeout = null;
        }, 600);
      }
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

    servers: [],
    isLoadingServers: false,
    editingServer: null,
    isServerModalOpen: false,
    isServerManagerOpen: false,

    editingProfile: null,
    isProfileModalOpen: false,

    pendingRemoteTabUpdates: {},
    setPendingRemoteTabUpdate: (path, content) => {
      set((state) => {
        const next = { ...state.pendingRemoteTabUpdates };
        if (content === null) {
          delete next[path];
        } else {
          next[path] = content;
        }
        return { pendingRemoteTabUpdates: next };
      });
    },
    setPendingRemoteTabUpdates: (updates) => {
      set((state) => ({
        pendingRemoteTabUpdates: {
          ...state.pendingRemoteTabUpdates,
          ...updates,
        },
      }));
    },
    markPendingRemoteTabReloads: async (localBase, paths, context) => {
      await markPendingRemoteTabReloads(localBase, paths, context);
    },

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

    loadServers: async () => {
      set({ isLoadingServers: true });
      try {
        const list = await ipc.sftp.listServers();
        set({ servers: list });
      } catch (err: unknown) {
        notify.error(err);
      } finally {
        set({ isLoadingServers: false });
      }
    },

    saveServer: async (server) => {
      try {
        await ipc.sftp.upsertServer(server);
        notify.success("SFTP server saved.");
        await get().loadServers();
        // Refresh profiles too since their joined server details may have updated
        const { profiles, activeProfileId } = get();
        if (activeProfileId) {
          const activeProf = profiles.find((p) => p.id === activeProfileId);
          await get().loadProfiles(activeProf?.repo_id);
        } else {
          await get().loadProfiles();
        }
        set({
          isServerModalOpen: false,
          editingServer: null,
        });
      } catch (err: unknown) {
        notify.error(err);
      }
    },

    deleteServer: async (id) => {
      try {
        await ipc.sftp.deleteServer(id);
        notify.success("SFTP server removed.");
        await get().loadServers();
        await get().loadProfiles();
      } catch (err: unknown) {
        notify.error(err);
      }
    },

    testServerConnection: async (server) => {
      set({ isConnecting: true });
      try {
        const banner = await ipc.sftp.testServer(server);
        notify.success(banner || "Server connection test successful!");
        return true;
      } catch (err: unknown) {
        notify.error(err);
        return false;
      } finally {
        set({ isConnecting: false });
      }
    },

    setEditingServer: (editingServer) => set({ editingServer }),
    setIsServerModalOpen: (isServerModalOpen) => set({ isServerModalOpen }),
    setIsServerManagerOpen: (isServerManagerOpen) => set({ isServerManagerOpen }),

    loadProfiles: async (repoId) => {
      const generation = ++profileLoadGeneration;
      set({ isLoadingProfiles: true });
      try {
        // Always ensure servers are loaded in tandem
        get().loadServers();
        const list = await ipc.sftp.listProfiles(repoId);
        if (generation !== profileLoadGeneration) return;

        const current = get().activeProfileId;
        const willKeepCurrent = current && list.some((p) => p.id === current);
        const newActiveId = willKeepCurrent ? current : (list[0]?.id ?? null);
        const next = list.find((p) => p.id === newActiveId);
        const contextChanged = useEditorStore.getState().remoteContextKey !== profileContext(next);
        const previous = get().profiles.find((profile) => profile.id === current);
        const defaultPolicy = useSettingsStore.getState().sftpRespectGitignore;
        const policyChanged = (previous?.respect_gitignore ?? defaultPolicy) !== (next?.respect_gitignore ?? defaultPolicy);
        const hadComparison = get().compareResults.length > 0 || get().isScanning;
        if (policyChanged) compareSettingsGeneration++;

        useEditorStore.getState().setRemoteContext(profileContext(next));
        if (contextChanged) get().clearRemoteCache(newActiveId ?? undefined);

        set({
          profiles: list,
          activeProfileId: newActiveId,
          // Always clear stale comparison & transfer results when active profile changed or when list is empty
          ...(contextChanged || !willKeepCurrent
            ? {
                compareResults: [],
                selectedPaths: new Set(),
                remoteFiles: [],
                currentRemoteDir: "",
                remoteDirHistory: [],
                pendingRemoteTabUpdates: {},
                isScanning: false,
                searchQuery: "",
                isConnected: false,
                connectionBanner: null,
                activeTransfer: null,
              }
            : {}),
        });
        if (policyChanged && !contextChanged) {
          set({ compareResults: [], selectedPaths: new Set(), isScanning: false });
          if (hadComparison && next) void get().scanCompare(getSftpLocalBase(profileRepoPath(next), next.local_path));
        }
      } catch (err: unknown) {
        notify.error(err);
      } finally {
        if (generation === profileLoadGeneration) set({ isLoadingProfiles: false });
      }
    },

    setActiveProfileId: (id) => {
      const profile = get().profiles.find((p) => p.id === id);
      useEditorStore.getState().setRemoteContext(profileContext(profile));
      set({
        activeProfileId: id,
        compareResults: [],
        remoteFiles: [],
        currentRemoteDir: "",
        remoteDirHistory: [],
        pendingRemoteTabUpdates: {},
        isScanning: false,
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
        notify.error(err);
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
        if (get().activeProfileId !== profile.id) get().setActiveProfileId(profile.id);
        set({
          isProfileModalOpen: false,
          editingProfile: null,
        });
      } catch (err: unknown) {
        notify.error(err);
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
        get().setActiveProfileId(remaining[0]?.id ?? null);
      } catch (err: unknown) {
        notify.error(err);
      }
    },

    duplicateProfile: (profile) => {
      const cloned: ipc.SftpProfile = {
        ...profile,
        id: crypto.randomUUID(),
        name: `${profile.name} (Copy)`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      set({
        editingProfile: cloned,
        isProfileModalOpen: true,
      });
    },

    addIgnorePattern: async (pattern: string) => {
      const cleanPattern = cleanRelPath(pattern);
      if (!cleanPattern) return;

      let { activeProfileId, profiles } = get();
      if (!activeProfileId || profiles.length === 0) {
        const currentRepo = useRepoStore.getState().activeRepoId;
        if (currentRepo) {
          await get().loadProfiles(currentRepo);
          activeProfileId = get().activeProfileId;
          profiles = get().profiles;
        }
      }

      if (!activeProfileId) {
        notify.warning("No active SFTP profile selected to add ignore pattern.");
        return;
      }

      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;

      const existing = (profile.ignore_patterns || "")
        .split(/[\r\n,]+/)
        .map((p) => cleanRelPath(p))
        .filter(Boolean);

      if (existing.includes(cleanPattern)) {
        notify.info(`"${cleanPattern}" is already in SFTP ignore patterns.`);
        return;
      }

      const newPatterns = [...existing, cleanPattern].join("\n");
      const updatedProfile: ipc.SftpProfile = {
        ...profile,
        ignore_patterns: newPatterns,
        updated_at: new Date().toISOString(),
      };

      try {
        await ipc.sftp.upsertProfile(updatedProfile);
        const updatedProfiles = profiles.map((p) => (p.id === profile.id ? updatedProfile : p));
        set({
          profiles: updatedProfiles,
          compareResults: get().compareResults.filter((item) => {
            const path = cleanRelPath(item.relative_path);
            const clean = cleanPattern;
            return (
              path !== clean &&
              !path.startsWith(`${clean}/`) &&
              !path.endsWith(`/${clean}`) &&
              !path.includes(`/${clean}/`)
            );
          }),
        });
        notify.success(`Added "${cleanPattern}" to SFTP ignore patterns.`);
      } catch (err) {
        notify.error(err);
      }
    },

    detectVsCodeConfig: async (repoPath, repoId) => {
      try {
        return await ipc.sftp.detectVsCodeConfig(repoPath, repoId);
      } catch (err: unknown) {
        console.error("detectVsCodeConfig error:", err);
        return [];
      }
    },

    importVsCodeProfiles: async (profilesToImport, repoId) => {
      let count = 0;
      await get().loadServers();
      const currentServers = get().servers;

      for (const prof of profilesToImport) {
        try {
          // Find matching existing server or create new one
          let targetServerId = prof.server_id;
          const matchingServer = currentServers.find(
            (s) => s.host === prof.host && s.port === prof.port && s.username === prof.username
          );

          if (matchingServer) {
            targetServerId = matchingServer.id;
          } else {
            const newServer: ipc.SftpServer = {
              id: prof.server_id || crypto.randomUUID(),
              name: prof.server_name || `${prof.name} Server`,
              host: prof.host,
              port: prof.port,
              username: prof.username,
              auth_type: prof.auth_type,
              key_path: prof.key_path,
              password: prof.password,
              passphrase: prof.passphrase,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            };
            await ipc.sftp.upsertServer(newServer);
            targetServerId = newServer.id;
            currentServers.push(newServer);
          }

          await ipc.sftp.upsertProfile({
            ...prof,
            server_id: targetServerId,
            repo_id: repoId ?? prof.repo_id,
          });
          count++;
        } catch (e) {
          console.error("Failed to import profile", prof.name, e);
        }
      }
      if (count > 0) {
        notify.success(`Imported ${count} SFTP profile(s) from .vscode/sftp.json`);
        await get().loadProfiles(repoId);
        const allProfiles = get().profiles;
        if (allProfiles.length > 0 && !get().activeProfileId) {
          set({ activeProfileId: allProfiles[0].id });
        }
      }
      return count;
    },

    scanCompare: async (localBase) => {
      const { activeProfileId, profiles } = get();
      if (!activeProfileId) {
        notify.error("Please select or create an SFTP profile first.");
        return;
      }
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;
      const context = profileContext(profile);
      const settingsGeneration = compareSettingsGeneration;
      localBase = resolveTransferRoot(profile, localBase) ?? "";
      if (!localBase) return;

      set({ isScanning: true });
      try {
        const settings = useSettingsStore.getState();
        const hashMaxSizeMb = settings.sftpHashMaxSizeEnabled ? settings.sftpHashMaxFileSizeMb : 0;
        const hashIgnoreExts = settings.sftpHashIgnoreExtsEnabled ? settings.sftpHashIgnoreExtensions : "";
        const hashFallbackMtime = settings.sftpHashFallbackMtime;
        const hashMaxSizeFallback = settings.sftpHashMaxSizeFallback;
        const hashIgnoreExtsFallback = settings.sftpHashIgnoreExtsFallback;
        const hashStreamFallback = settings.sftpHashStreamFallback;
        const results = await ipc.sftp.compareWorkspace(
          activeProfileId,
          localBase,
          profile.remote_path,
          settings.sftpCompareMode,
          hashMaxSizeMb,
          hashIgnoreExts,
          hashFallbackMtime,
          hashMaxSizeFallback,
          hashIgnoreExtsFallback,
          hashStreamFallback,
          profile.respect_gitignore ?? settings.sftpRespectGitignore,
        );
        if (!isCurrentProfile(profile, context) || settingsGeneration !== compareSettingsGeneration) return;
        set({
          compareResults: results,
          isConnected: true,
          selectedPaths: new Set(),
        });
        notify.success(`Compared ${results.length} items with remote server.`);
      } catch (err: unknown) {
        notify.error(err);
      } finally {
        if (isCurrentProfile(profile, context) && settingsGeneration === compareSettingsGeneration) set({ isScanning: false });
      }
    },

    fetchRemoteDir: async (dir) => {
      const { activeProfileId, profiles } = get();
      if (!activeProfileId) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;
      const context = profileContext(profile);

      const targetDir =
        dir !== undefined ? dir : get().currentRemoteDir || profile.remote_path;

      set({ isScanning: true });
      try {
        const items = await ipc.sftp.listRemote(activeProfileId, targetDir);
        if (!isCurrentProfile(profile, context)) return;
        set({
          remoteFiles: items,
          currentRemoteDir: targetDir,
          isConnected: true,
        });
      } catch (err: unknown) {
        notify.error(err);
      } finally {
        if (isCurrentProfile(profile, context)) set({ isScanning: false });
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
      const parts = cleanPath(currentRemoteDir)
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
      const { activeProfileId, profiles, selectedPaths, subView } = get();
      if (!activeProfileId || selectedPaths.size === 0) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;
      const context = profileContext(profile);
      localBase = resolveTransferRoot(profile, localBase) ?? "";
      if (!localBase) return;

      const paths = validateTransferPaths(Array.from(selectedPaths));
      if (!paths?.length) return;
      const isAllFiles = subView === "compare";
      const generation = ++transferGeneration;
      set({
        isTransferring: true,
        activeTransfer: {
          file: paths[0] || "",
          current: 1,
          total: paths.length,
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
          useSettingsStore.getState().sftpPreserveMtime,
          isAllFiles,
        );
        if (generation !== transferGeneration) return;
        if (!isCurrentProfile(profile, context)) {
          set({ isTransferring: false, activeTransfer: null });
          return;
        }
        closeDiffTabsForPaths(paths);
        const nextSelected = removePathsFromSelected(get().selectedPaths, paths);
        set({ isTransferring: false, activeTransfer: null, selectedPaths: nextSelected });
        notify.success(`Uploaded ${count} file(s) to server.`);
        void markPendingRemoteTabReloads(localBase, paths);
        
        // Optimistic in-memory update for compare list
        const { compareResults, currentRemoteDir } = get();
        if (compareResults.length > 0 && (!isAllFiles || count === paths.length)) {
          set({ compareResults: updateOptimisticCompareSync(compareResults, paths, "upload") });
        } else if (isAllFiles && count < paths.length) {
          void get().scanCompare(localBase);
        }

        if (currentRemoteDir) {
          get().fetchRemoteDir(currentRemoteDir).catch(() => {});
        }
      } catch (err: unknown) {
        if (generation !== transferGeneration) return;
        set({ isTransferring: false, activeTransfer: null });
        notifyTransferError(err);
      }
    },

    downloadSelected: async (localBase) => {
      const { activeProfileId, profiles, selectedPaths, subView } = get();
      if (!activeProfileId || selectedPaths.size === 0) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;
      const context = profileContext(profile);
      localBase = resolveTransferRoot(profile, localBase) ?? "";
      if (!localBase) return;

      const paths = validateTransferPaths(Array.from(selectedPaths));
      if (!paths?.length) return;
      const isAllFiles = subView === "compare";
      const generation = ++transferGeneration;
      set({
        isTransferring: true,
        activeTransfer: {
          file: paths[0] || "",
          current: 1,
          total: paths.length,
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
          useSettingsStore.getState().sftpPreserveMtime,
          isAllFiles,
        );
        if (generation !== transferGeneration) return;
        if (!isCurrentProfile(profile, context)) {
          set({ isTransferring: false, activeTransfer: null });
          return;
        }
        closeDiffTabsForPaths(paths);
        const nextSelected = removePathsFromSelected(get().selectedPaths, paths);
        set({ isTransferring: false, activeTransfer: null, selectedPaths: nextSelected });
        notify.success(`Downloaded ${count} file(s) from server.`);
        
        // Optimistic in-memory update for compare list
        const { compareResults, currentRemoteDir } = get();
        if (compareResults.length > 0) {
          set({ compareResults: updateOptimisticCompareSync(compareResults, paths, "download") });
        }

        if (currentRemoteDir) {
          get().fetchRemoteDir(currentRemoteDir).catch(() => {});
        }
      } catch (err: unknown) {
        if (generation !== transferGeneration) return;
        set({ isTransferring: false, activeTransfer: null });
        notifyTransferError(err);
      }
    },

    syncUp: async (localBase) => {
      const { compareResults, activeProfileId, profiles } = get();
      if (!activeProfileId) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;
      const context = profileContext(profile);
      localBase = resolveTransferRoot(profile, localBase) ?? "";
      if (!localBase) return;

      const targets = validateTransferPaths(compareResults
        .filter((r) => (r.status === "modified" || r.status === "local_only") && !r.is_dir)
        .map((r) => r.relative_path));

      if (!targets) return;
      if (targets.length === 0) {
        notify.info("Everything is already synced with server.");
        return;
      }

      const generation = ++transferGeneration;
      set({
        isTransferring: true,
        activeTransfer: {
          file: targets[0],
          current: 1,
          total: targets.length,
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
          useSettingsStore.getState().sftpPreserveMtime,
          true,
        );
        if (generation !== transferGeneration) return;
        if (!isCurrentProfile(profile, context)) {
          set({ isTransferring: false, activeTransfer: null });
          return;
        }
        closeDiffTabsForPaths(targets);
        set({ isTransferring: false, activeTransfer: null, selectedPaths: new Set() });
        if (count < targets.length) {
          notify.warning(`Sync Up: ${count}/${targets.length} file(s) uploaded. Some files failed.`);
        } else {
          notify.success(`Sync Up completed: ${count} file(s) uploaded.`);
        }
        void markPendingRemoteTabReloads(localBase, targets);
        
        // Optimistic in-memory update for compare list
        const { compareResults } = get();
        if (compareResults.length > 0 && count === targets.length) {
          set({ compareResults: updateOptimisticCompareSync(compareResults, targets, "upload") });
        } else if (count < targets.length) {
          void get().scanCompare(localBase);
        }

        const { currentRemoteDir: freshRemoteDir } = get();
        if (freshRemoteDir) {
          get().fetchRemoteDir(freshRemoteDir).catch(() => {});
        }
      } catch (err: unknown) {
        if (generation !== transferGeneration) return;
        set({ isTransferring: false, activeTransfer: null });
        notifyTransferError(err);
      }
    },

    syncDown: async (localBase) => {
      const { compareResults, activeProfileId, profiles } = get();
      if (!activeProfileId) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;
      const context = profileContext(profile);
      localBase = resolveTransferRoot(profile, localBase) ?? "";
      if (!localBase) return;

      const targets = validateTransferPaths(compareResults
        .filter((r) => (r.status === "modified" || r.status === "remote_only") && !r.is_dir)
        .map((r) => r.relative_path));

      if (!targets) return;
      if (targets.length === 0) {
        notify.info("Everything is already up to date locally.");
        return;
      }

      const generation = ++transferGeneration;
      set({
        isTransferring: true,
        activeTransfer: {
          file: targets[0],
          current: 1,
          total: targets.length,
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
          useSettingsStore.getState().sftpPreserveMtime,
          true,
        );
        if (generation !== transferGeneration) return;
        if (!isCurrentProfile(profile, context)) {
          set({ isTransferring: false, activeTransfer: null });
          return;
        }
        closeDiffTabsForPaths(targets);
        set({ isTransferring: false, activeTransfer: null, selectedPaths: new Set() });
        if (count < targets.length) {
          notify.warning(`Sync Down: ${count}/${targets.length} file(s) downloaded. Some files failed.`);
        } else {
          notify.success(`Sync Down completed: ${count} file(s) downloaded.`);
        }
        
        // Optimistic in-memory update for compare list
        const { compareResults: currentCompareResults } = get();
        if (currentCompareResults.length > 0) {
          set({ compareResults: updateOptimisticCompareSync(currentCompareResults, targets, "download") });
        }

        const { currentRemoteDir } = get();
        if (currentRemoteDir) {
          get().fetchRemoteDir(currentRemoteDir).catch(() => {});
        }
      } catch (err: unknown) {
        if (generation !== transferGeneration) return;
        set({ isTransferring: false, activeTransfer: null });
        notifyTransferError(err);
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
      if (!activeProfileId) return false;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return false;
      const context = profileContext(profile);
      localBase = resolveTransferRoot(profile, localBase) ?? "";
      if (!localBase) return false;

      const cleanRel = normalizeSftpRelativePath(relativePath);
      if (!cleanRel) {
        notify.error(i18n.t("sftp.invalidTransferPath", "Transfer paths must stay inside the configured directory."));
        return false;
      }
      const generation = ++transferGeneration;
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
          useSettingsStore.getState().sftpPreserveMtime,
        );
        if (generation !== transferGeneration) return false;
        if (!isCurrentProfile(profile, context)) {
          set({ isTransferring: false, activeTransfer: null });
          return false;
        }
        if (count === 0) {
          set({ isTransferring: false, activeTransfer: null });
          notify.info(i18n.t("sftp.noFilesTransferred", "No files were transferred. Check the selected paths and ignore rules."));
          return false;
        }
        closeDiffTabsForPaths([cleanRel]);
        const nextSelected = removePathsFromSelected(get().selectedPaths, [cleanRel]);
        set({ isTransferring: false, activeTransfer: null, selectedPaths: nextSelected });
        if (count > 1) {
          notify.success(`Uploaded ${cleanRel} (${count} files)`);
        } else {
          notify.success(`Uploaded ${cleanRel}`);
        }
        void markPendingRemoteTabReloads(localBase, [cleanRel]);

        // Optimistic in-memory update for compare list
        const { compareResults, currentRemoteDir } = get();
        if (compareResults.length > 0) {
          set({ compareResults: updateOptimisticCompareSync(compareResults, [cleanRel], "upload") });
        }
        if (currentRemoteDir) {
          get().fetchRemoteDir(currentRemoteDir).catch(() => {});
        }
        return true;
      } catch (err: unknown) {
        if (generation !== transferGeneration) return false;
        set({ isTransferring: false, activeTransfer: null });
        notifyTransferError(err);
        return false;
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
      if (!activeProfileId) return false;
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return false;
      const context = profileContext(profile);
      localBase = resolveTransferRoot(profile, localBase) ?? "";
      if (!localBase) return false;

      const cleanRel = normalizeSftpRelativePath(relativePath);
      if (!cleanRel) {
        notify.error(i18n.t("sftp.invalidTransferPath", "Transfer paths must stay inside the configured directory."));
        return false;
      }
      const generation = ++transferGeneration;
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
          useSettingsStore.getState().sftpPreserveMtime,
        );
        if (generation !== transferGeneration) return false;
        if (!isCurrentProfile(profile, context)) {
          set({ isTransferring: false, activeTransfer: null });
          return false;
        }
        closeDiffTabsForPaths([cleanRel]);
        const nextSelected = removePathsFromSelected(get().selectedPaths, [cleanRel]);
        set({ isTransferring: false, activeTransfer: null, selectedPaths: nextSelected });
        if (count > 1) {
          notify.success(`Downloaded ${cleanRel} (${count} files)`);
        } else {
          notify.success(`Downloaded ${cleanRel}`);
        }

        // Optimistic in-memory update for compare list
        const { compareResults, currentRemoteDir } = get();
        if (compareResults.length > 0) {
          set({ compareResults: updateOptimisticCompareSync(compareResults, [cleanRel], "download") });
        }
        if (currentRemoteDir) {
          get().fetchRemoteDir(currentRemoteDir).catch(() => {});
        }
        return true;
      } catch (err: unknown) {
        if (generation !== transferGeneration) return false;
        set({ isTransferring: false, activeTransfer: null });
        notifyTransferError(err);
        return false;
      }
    },

    cancelTransfer: async () => {
      try {
        await ipc.sftp.cancelTransfer();
        transferGeneration++;
        set({ isTransferring: false, activeTransfer: null });
        notify.info(i18n.t("sftp.transferCancelled", "File transfer cancelled."));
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
        notify.error(err);
      }
    },

    createRemoteFolder: async (folderName) => {
      const { activeProfileId, currentRemoteDir, profiles } = get();
      if (!activeProfileId || !folderName.trim()) return;
      const profile = profiles.find((p) => p.id === activeProfileId);
      const baseDir = currentRemoteDir || profile?.remote_path || "/";
      const fullPath = joinPath(baseDir, folderName);

      try {
        await ipc.sftp.createRemoteDir(activeProfileId, fullPath);
        notify.success(`Created remote folder ${folderName}`);
        await get().fetchRemoteDir();
      } catch (err: unknown) {
        notify.error(err);
      }
    },

    recompareSingleFile: async (relativePath: string, localBase?: string) => {
      const { activeProfileId, profiles } = get();
      if (!activeProfileId) return;
      const cleanRel = cleanRelPath(relativePath);
      if (!cleanRel) return;

      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;
      const context = profileContext(profile);
      const settingsGeneration = compareSettingsGeneration;
      const activeRepoPath = useRepoStore.getState().repos.find((r) => r.id === useRepoStore.getState().activeRepoId)?.path || "";
      const base = localBase || getSftpLocalBase(activeRepoPath, profile?.local_path) || "";
      if (!base || !getSftpTransferRoot(activeRepoPath, profile, base)) return;

      try {
        const settings = useSettingsStore.getState();
        const hashMaxSizeMb = settings.sftpHashMaxSizeEnabled ? settings.sftpHashMaxFileSizeMb : 0;
        const hashIgnoreExts = settings.sftpHashIgnoreExtsEnabled ? settings.sftpHashIgnoreExtensions : "";
        const hashFallbackMtime = settings.sftpHashFallbackMtime;
        const hashMaxSizeFallback = settings.sftpHashMaxSizeFallback;
        const hashIgnoreExtsFallback = settings.sftpHashIgnoreExtsFallback;
        const result = await ipc.sftp.compareSingleFile(
          activeProfileId,
          base,
          cleanRel,
          settings.sftpCompareMode,
          hashMaxSizeMb,
          hashIgnoreExts,
          hashFallbackMtime,
          hashMaxSizeFallback,
          hashIgnoreExtsFallback,
          profile.respect_gitignore ?? settings.sftpRespectGitignore,
        );
        if (!isCurrentProfile(profile, context) || settingsGeneration !== compareSettingsGeneration) return;
        const current = get().compareResults;

        if (result) {
          const exists = current.some((r) => r.relative_path === cleanRel);
          let updated: ipc.SftpCompareResult[];
          if (exists) {
            updated = current.map((item) =>
              item.relative_path === cleanRel ? result : item
            );
          } else {
            updated = [...current, result];
          }
          set({ compareResults: updated });
        } else {
          // File was deleted or does not exist on both sides
          const updated = current.filter((r) => r.relative_path !== cleanRel);
          set({ compareResults: updated });
        }
      } catch {
        // Fallback gracefully
      }
    },

    handleLocalFileSaved: async (relativePath: string, content: string, localBase?: string) => {
      const cleanRel = cleanRelPath(relativePath);
      if (!cleanRel) return;

      const { compareResults } = get();
      const newSize = new Blob([content]).size;

      // 1. Instant optimistic in-memory update
      if (compareResults.length > 0) {
        const updated = compareResults.map((item) => {
          if (item.relative_path !== cleanRel) return item;
          let status: ipc.SftpSyncStatus;
          if (item.remote_size === null || item.remote_size === undefined) {
            status = "local_only";
          } else if (item.remote_size === newSize) {
            status = "synced";
          } else {
            status = "modified";
          }
          return {
            ...item,
            local_size: newSize,
            local_modified_at: new Date().toISOString(),
            status,
          };
        });
        set({ compareResults: updated });
      }

      // 2. Authoritative background check with remote server
      await get().recompareSingleFile(cleanRel, localBase);
    },

    handleRemoteFileSaved: async (remoteFullPath: string, content: string, localBase?: string) => {
      const { activeProfileId, profiles, compareResults } = get();
      const profile = profiles.find((p) => p.id === activeProfileId);
      if (!profile) return;

      const cleanRel = getSftpRemoteRelativePath(profile.remote_path, remoteFullPath);
      if (!cleanRel) return;

      const newSize = new Blob([content]).size;

      // 1. Instant optimistic in-memory update
      if (compareResults.length > 0) {
        const updated = compareResults.map((item) => {
          if (item.relative_path !== cleanRel) return item;
          let status: ipc.SftpSyncStatus;
          if (item.local_size === null || item.local_size === undefined) {
            status = "remote_only";
          } else if (item.local_size === newSize) {
            status = "synced";
          } else {
            status = "modified";
          }
          return {
            ...item,
            remote_size: newSize,
            remote_modified_at: new Date().toISOString(),
            status,
          };
        });
        set({ compareResults: updated });
      }

      // 2. Authoritative background check with remote server
      await get().recompareSingleFile(cleanRel, localBase);
    },
  };
});

// Rebuild comparison results when the exclusion policy changes. Old in-flight
// results must not restore files that the new policy excludes.
useSettingsStore.subscribe((settings, previous) => {
  if (settings.sftpRespectGitignore === previous.sftpRespectGitignore) return;
  const state = useSftpStore.getState();
  if (state.profiles.find((item) => item.id === state.activeProfileId)?.respect_gitignore != null) return;
  compareSettingsGeneration++;
  const hadComparison = state.compareResults.length > 0 || state.isScanning;
  useSftpStore.setState({ compareResults: [], selectedPaths: new Set(), isScanning: false });
  const profile = state.profiles.find((item) => item.id === state.activeProfileId);
  if (hadComparison && profile) {
    void state.scanCompare(getSftpLocalBase(profileRepoPath(profile), profile.local_path));
  }
});
