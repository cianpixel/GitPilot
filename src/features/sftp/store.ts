import { create } from "zustand";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";

interface SftpState {
  profiles: ipc.SftpProfile[];
  activeProfileId: string | null;
  isLoadingProfiles: boolean;
  isConnecting: boolean;
  isConnected: boolean;
  connectionBanner: string | null;
  
  isScanning: boolean;
  isTransferring: boolean;
  transferProgress: number; // 0 - 100
  
  compareResults: ipc.SftpCompareResult[];
  selectedPaths: Set<string>;
  
  remoteFiles: ipc.SftpRemoteItem[];
  currentRemoteDir: string;
  remoteDirHistory: string[];
  
  filterStatus: "all" | "modified" | "local_only" | "remote_only";
  searchQuery: string;
  subView: "compare" | "remote_tree";
  
  // Profile modal state
  editingProfile: ipc.SftpProfile | null;
  isProfileModalOpen: boolean;
  
  // Actions
  loadProfiles: (repoId?: string | null) => Promise<void>;
  setActiveProfileId: (id: string | null) => void;
  setFilterStatus: (filter: "all" | "modified" | "local_only" | "remote_only") => void;
  setSearchQuery: (query: string) => void;
  setSubView: (view: "compare" | "remote_tree") => void;
  setEditingProfile: (profile: ipc.SftpProfile | null) => void;
  setIsProfileModalOpen: (open: boolean) => void;
  
  toggleSelectPath: (path: string) => void;
  selectAllPaths: (paths: string[]) => void;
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
  uploadSingle: (localBase: string, relativePath: string) => Promise<void>;
  downloadSingle: (localBase: string, relativePath: string) => Promise<void>;
  deleteRemoteItem: (remotePath: string, isDir: boolean) => Promise<void>;
  createRemoteFolder: (folderName: string) => Promise<void>;
}

export const useSftpStore = create<SftpState>((set, get) => ({
  profiles: [],
  activeProfileId: null,
  isLoadingProfiles: false,
  isConnecting: false,
  isConnected: false,
  connectionBanner: null,
  
  isScanning: false,
  isTransferring: false,
  transferProgress: 0,
  
  compareResults: [],
  selectedPaths: new Set<string>(),
  
  remoteFiles: [],
  currentRemoteDir: "",
  remoteDirHistory: [],
  
  filterStatus: "all",
  searchQuery: "",
  subView: "compare",
  
  editingProfile: null,
  isProfileModalOpen: false,
  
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
      notify.error(err instanceof Error ? err.message : String(err));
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
    });
  },
  
  setFilterStatus: (filterStatus) => set({ filterStatus }),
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
      notify.error(err instanceof Error ? err.message : String(err));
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
      set({ activeProfileId: profile.id, isProfileModalOpen: false, editingProfile: null });
    } catch (err: unknown) {
      notify.error(err instanceof Error ? err.message : String(err));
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
      notify.error(err instanceof Error ? err.message : String(err));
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
      notify.error(err instanceof Error ? err.message : String(err));
    } finally {
      set({ isScanning: false });
    }
  },
  
  fetchRemoteDir: async (dir) => {
    const { activeProfileId, profiles } = get();
    if (!activeProfileId) return;
    const profile = profiles.find((p) => p.id === activeProfileId);
    if (!profile) return;
    
    const targetDir = dir !== undefined ? dir : (get().currentRemoteDir || profile.remote_path);
    
    set({ isScanning: true });
    try {
      const items = await ipc.sftp.listRemote(activeProfileId, targetDir);
      set({
        remoteFiles: items,
        currentRemoteDir: targetDir,
        isConnected: true,
      });
    } catch (err: unknown) {
      notify.error(err instanceof Error ? err.message : String(err));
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
    if (!currentRemoteDir || currentRemoteDir === "/" || currentRemoteDir === ".") return;
    const parts = currentRemoteDir.replace(/\\/g, "/").split("/").filter(Boolean);
    parts.pop();
    const parent = parts.length === 0 ? "/" : (currentRemoteDir.startsWith("/") ? "/" + parts.join("/") : parts.join("/"));
    await get().fetchRemoteDir(parent);
  },
  
  uploadSelected: async (localBase) => {
    const { activeProfileId, profiles, selectedPaths } = get();
    if (!activeProfileId || selectedPaths.size === 0) return;
    const profile = profiles.find((p) => p.id === activeProfileId);
    if (!profile) return;
    
    set({ isTransferring: true, transferProgress: 0 });
    try {
      const paths = Array.from(selectedPaths);
      const count = await ipc.sftp.uploadBatch(
        activeProfileId,
        localBase,
        profile.remote_path,
        paths,
      );
      notify.success(`Uploaded ${count} file(s) to server.`);
      await get().scanCompare(localBase);
    } catch (err: unknown) {
      notify.error(err instanceof Error ? err.message : String(err));
    } finally {
      set({ isTransferring: false });
    }
  },
  
  downloadSelected: async (localBase) => {
    const { activeProfileId, profiles, selectedPaths } = get();
    if (!activeProfileId || selectedPaths.size === 0) return;
    const profile = profiles.find((p) => p.id === activeProfileId);
    if (!profile) return;
    
    set({ isTransferring: true, transferProgress: 0 });
    try {
      const paths = Array.from(selectedPaths);
      const count = await ipc.sftp.downloadBatch(
        activeProfileId,
        localBase,
        profile.remote_path,
        paths,
      );
      notify.success(`Downloaded ${count} file(s) from server.`);
      await get().scanCompare(localBase);
    } catch (err: unknown) {
      notify.error(err instanceof Error ? err.message : String(err));
    } finally {
      set({ isTransferring: false });
    }
  },
  
  uploadSingle: async (localBase, relativePath) => {
    const { activeProfileId, profiles } = get();
    if (!activeProfileId) return;
    const profile = profiles.find((p) => p.id === activeProfileId);
    if (!profile) return;
    
    set({ isTransferring: true });
    try {
      const cleanRel = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
      const remPrefix = profile.remote_path.replace(/\/+$/, "");
      const remoteTarget = `${remPrefix}/${cleanRel}`;
      const localFull = `${localBase.replace(/[/\\]+$/, "")}/${cleanRel}`;
      
      await ipc.sftp.uploadFile(activeProfileId, localFull, remoteTarget);
      notify.success(`Uploaded ${cleanRel}`);
      await get().scanCompare(localBase);
    } catch (err: unknown) {
      notify.error(err instanceof Error ? err.message : String(err));
    } finally {
      set({ isTransferring: false });
    }
  },
  
  downloadSingle: async (localBase, relativePath) => {
    const { activeProfileId, profiles } = get();
    if (!activeProfileId) return;
    const profile = profiles.find((p) => p.id === activeProfileId);
    if (!profile) return;
    
    set({ isTransferring: true });
    try {
      const cleanRel = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
      const remPrefix = profile.remote_path.replace(/\/+$/, "");
      const remoteTarget = `${remPrefix}/${cleanRel}`;
      const localFull = `${localBase.replace(/[/\\]+$/, "")}/${cleanRel}`;
      
      await ipc.sftp.downloadFile(activeProfileId, remoteTarget, localFull);
      notify.success(`Downloaded ${cleanRel}`);
      await get().scanCompare(localBase);
    } catch (err: unknown) {
      notify.error(err instanceof Error ? err.message : String(err));
    } finally {
      set({ isTransferring: false });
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
      notify.error(err instanceof Error ? err.message : String(err));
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
      notify.error(err instanceof Error ? err.message : String(err));
    }
  },
}));
