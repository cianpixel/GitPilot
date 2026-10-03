import { create } from "zustand";
import * as ipc from "@/lib/ipc";

export interface FileClipboardItem {
  sourceType: "local" | "sftp";
  repoPath?: string;
  profileId?: string;
  paths: string[]; // relative paths if local, full remote paths if sftp
  isCut: boolean;
}

interface FileClipboardStore {
  clipboardItem: FileClipboardItem | null;
  copyLocal: (repoPath: string, paths: string[], isCut?: boolean) => Promise<void>;
  copyRemote: (profileId: string, paths: string[], isCut?: boolean) => Promise<void>;
  clear: () => void;
  isItemCut: (sourceType: "local" | "sftp", path: string, containerId?: string | null) => boolean;
}

export const useFileClipboardStore = create<FileClipboardStore>((set, get) => ({
  clipboardItem: null,

  copyLocal: async (repoPath: string, paths: string[], isCut = false) => {
    if (!paths || paths.length === 0) return;
    set({
      clipboardItem: {
        sourceType: "local",
        repoPath,
        paths,
        isCut,
      },
    });

    // Sync with OS system clipboard (CF_HDROP) so Windows Explorer / external apps can paste
    try {
      const cleanRepo = repoPath.replace(/\\/g, "/").replace(/\/$/, "");
      const absPaths = paths.map((p) => {
        const cleanP = p.replace(/\\/g, "/").replace(/^\//, "");
        return `${cleanRepo}/${cleanP}`;
      });
      await ipc.clipboard.setFiles(absPaths);
    } catch (e) {
      console.warn("Failed to set OS clipboard files:", e);
    }
  },

  copyRemote: async (profileId: string, paths: string[], isCut = false) => {
    if (!paths || paths.length === 0) return;
    set({
      clipboardItem: {
        sourceType: "sftp",
        profileId,
        paths,
        isCut,
      },
    });
  },

  clear: () => set({ clipboardItem: null }),

  isItemCut: (sourceType: "local" | "sftp", path: string, containerId?: string | null) => {
    const item = get().clipboardItem;
    if (!item || !item.isCut || item.sourceType !== sourceType) return false;
    if (sourceType === "local" && containerId && item.repoPath !== containerId) return false;
    if (sourceType === "sftp" && containerId && item.profileId !== containerId) return false;
    return item.paths.includes(path);
  },
}));
