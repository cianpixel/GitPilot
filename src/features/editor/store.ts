import { create } from "zustand";
import { monaco } from "@/lib/monaco";
import {
  cleanPath,
  cleanRelPath,
  getFileName,
  isRemotePath,
  normalizePath,
  pathsEqual,
} from "@/lib/path";

export interface EditorTab {
  path: string; // relative path e.g. "src/App.tsx" or remote path e.g. "/var/www/index.php"
  title: string; // e.g. "App.tsx"
  isDirty?: boolean;
  draftContent?: string;
  originalContent?: string;
  language?: string;
  isBinary?: boolean;
  isImage?: boolean;
  dataUrl?: string;
  size?: number;
  isRemote?: boolean;
  isDiff?: boolean;
}

export type WorkspaceViewMode = "changes" | "explorer" | "sftp";

interface RepoEditorState {
  openTabs: EditorTab[];
  activeTabPath: string | null;
  expandedFolders: Record<string, boolean>;
}

interface EditorState {
  viewMode: WorkspaceViewMode;
  setViewMode: (mode: WorkspaceViewMode) => void;

  currentRepoPath: string | null;
  tabsByRepo: Record<string, RepoEditorState>;

  openTabs: EditorTab[];
  activeTabPath: string | null;

  // Remote SFTP tabs & active path
  remoteOpenTabs: EditorTab[];
  activeRemoteTabPath: string | null;

  // Folder expansion in Explorer
  expandedFolders: Record<string, boolean>;
  toggleFolder: (folderPath: string) => void;
  setFolderExpanded: (folderPath: string, expanded: boolean) => void;
  expandAllFolders: (folders: Record<string, boolean>) => void;
  collapseAllFolders: () => void;

  // Repository switching
  setRepoPath: (repoPath: string | null) => void;

  // Tab management actions
  openFile: (
    path: string,
    initialContent?: string,
    isBinary?: boolean,
    isImage?: boolean,
    dataUrl?: string,
    size?: number,
    isRemote?: boolean,
  ) => void;
  openDiffTab: (relativePath: string) => void;
  closeTab: (path: string, isRemote?: boolean) => void;
  closeOtherTabs: (path: string, isRemote?: boolean) => void;
  closeAllTabs: (scope?: "local" | "remote" | "current") => void;
  setActiveTab: (path: string, isRemote?: boolean) => void;
  updateDraft: (path: string, content: string) => void;
  markDirty: (path: string, isDirty?: boolean) => void;
  markTabsClean: (paths: string[]) => void;
  markSaved: (path: string, savedContent: string) => void;
  setTabContent: (
    path: string,
    content: string,
    isBinary?: boolean,
    isImage?: boolean,
    dataUrl?: string,
    size?: number,
  ) => void;
  reloadTabWithContent: (path: string, newContent: string) => void;
  renameTabPath: (oldPath: string, newPath: string) => void;
  resetAll: () => void;
}

export { isRemotePath };

function normalizeRepoKey(path: string | null | undefined): string {
  if (!path) return "";
  return normalizePath(path);
}

export function detectLanguage(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) return "typescript";
  if (lower.endsWith(".tsx")) return "typescript";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return "javascript";
  if (lower.endsWith(".jsx")) return "javascript";
  if (lower.endsWith(".json") || lower.endsWith(".jsonc")) return "json";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (lower.endsWith(".css")) return "css";
  if (lower.endsWith(".scss") || lower.endsWith(".sass")) return "scss";
  if (lower.endsWith(".less")) return "less";
  if (lower.endsWith(".rs")) return "rust";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".py")) return "python";
  if (lower.endsWith(".go")) return "go";
  if (lower.endsWith(".java")) return "java";
  if (lower.endsWith(".c") || lower.endsWith(".h")) return "c";
  if (lower.endsWith(".cpp") || lower.endsWith(".hpp") || lower.endsWith(".cc")) return "cpp";
  if (lower.endsWith(".cs")) return "csharp";
  if (lower.endsWith(".php")) return "php";
  if (lower.endsWith(".rb")) return "ruby";
  if (lower.endsWith(".sh") || lower.endsWith(".bash") || lower.endsWith(".zsh")) return "shell";
  if (lower.endsWith(".bat") || lower.endsWith(".cmd")) return "bat";
  if (lower.endsWith(".ps1") || lower.endsWith(".psm1")) return "powershell";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "yaml";
  if (lower.endsWith(".toml")) return "ini";
  if (lower.endsWith(".xml") || lower.endsWith(".svg")) return "xml";
  if (lower.endsWith(".sql")) return "sql";
  if (lower.endsWith(".dockerfile") || lower.endsWith("dockerfile")) return "dockerfile";
  if (lower.endsWith(".graphql") || lower.endsWith(".gql")) return "graphql";
  return "plaintext";
}

export function isImagePath(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    lower.endsWith(".png") ||
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg") ||
    lower.endsWith(".gif") ||
    lower.endsWith(".webp") ||
    lower.endsWith(".svg") ||
    lower.endsWith(".ico") ||
    lower.endsWith(".bmp") ||
    lower.endsWith(".avif")
  );
}

export const useEditorStore = create<EditorState>((set, get) => ({
  viewMode: "changes",
  setViewMode: (mode) => set({ viewMode: mode }),

  currentRepoPath: null,
  tabsByRepo: {},

  openTabs: [],
  activeTabPath: null,
  remoteOpenTabs: [],
  activeRemoteTabPath: null,
  expandedFolders: {},

  setRepoPath: (repoPath) => {
    set((state) => {
      const curKey = normalizeRepoKey(state.currentRepoPath);
      const nextKey = normalizeRepoKey(repoPath);
      if (curKey === nextKey && state.currentRepoPath !== null) {
        return state;
      }

      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: state.openTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders: state.expandedFolders,
        };
      }

      const nextRepoState =
        nextKey && tabsByRepo[nextKey]
          ? tabsByRepo[nextKey]
          : { openTabs: [], activeTabPath: null, expandedFolders: {} };

      return {
        currentRepoPath: repoPath,
        tabsByRepo,
        openTabs: nextRepoState.openTabs,
        activeTabPath: nextRepoState.activeTabPath,
        expandedFolders: nextRepoState.expandedFolders,
      };
    });
  },

  toggleFolder: (folderPath) =>
    set((state) => {
      const expandedFolders = {
        ...state.expandedFolders,
        [folderPath]: !state.expandedFolders[folderPath],
      };
      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: state.openTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders,
        };
      }
      return { expandedFolders, tabsByRepo };
    }),

  setFolderExpanded: (folderPath, expanded) =>
    set((state) => {
      const expandedFolders = {
        ...state.expandedFolders,
        [folderPath]: expanded,
      };
      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: state.openTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders,
        };
      }
      return { expandedFolders, tabsByRepo };
    }),

  expandAllFolders: (folders) =>
    set((state) => {
      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: state.openTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders: folders,
        };
      }
      return { expandedFolders: folders, tabsByRepo };
    }),

  collapseAllFolders: () =>
    set((state) => {
      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: state.openTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders: {},
        };
      }
      return { expandedFolders: {}, tabsByRepo };
    }),

  openFile: (
    path,
    initialContent,
    isBinary = false,
    isImage = false,
    dataUrl,
    size,
    isRemote,
  ) => {
    const state = get();
    const lang = detectLanguage(path);
    const isImg = isImage || isImagePath(path);
    const isRemoteTarget =
      isRemote !== undefined
        ? isRemote
        : state.viewMode === "sftp" || path.startsWith("/") || path.startsWith("\\");

    if (isRemoteTarget) {
      const existing = state.remoteOpenTabs.find((t) => pathsEqual(t.path, path));
      let nextRemoteTabs: EditorTab[];
      if (existing) {
        const updates: Partial<EditorTab> = {};
        if (dataUrl) updates.dataUrl = dataUrl;
        if (size !== undefined) updates.size = size;
        if (initialContent !== undefined) {
          updates.originalContent = initialContent;
          if (!existing.isDirty || existing.draftContent === undefined || existing.draftContent === "") {
            updates.draftContent = initialContent;
          }
        }
        updates.isBinary = isBinary;
        updates.isImage = isImg;
        updates.isRemote = true;
        nextRemoteTabs = state.remoteOpenTabs.map((t) =>
          pathsEqual(t.path, path) ? { ...t, ...updates } : t,
        );
      } else {
        const newTab: EditorTab = {
          path,
          title: getFileName(path),
          isDirty: false,
          draftContent: initialContent ?? "",
          originalContent: initialContent ?? "",
          language: lang,
          isBinary,
          isImage: isImg,
          dataUrl,
          size,
          isRemote: true,
        };
        nextRemoteTabs = [...state.remoteOpenTabs, newTab];
      }

      set({
        remoteOpenTabs: nextRemoteTabs,
        activeRemoteTabPath: path,
        viewMode: "sftp",
      });
    } else {
      const existing = state.openTabs.find((t) => pathsEqual(t.path, path));
      let nextTabs: EditorTab[];
      if (existing) {
        const updates: Partial<EditorTab> = {};
        if (dataUrl) updates.dataUrl = dataUrl;
        if (size !== undefined) updates.size = size;
        if (initialContent !== undefined) {
          updates.originalContent = initialContent;
          if (!existing.isDirty || existing.draftContent === undefined || existing.draftContent === "") {
            updates.draftContent = initialContent;
          }
        }
        updates.isBinary = isBinary;
        updates.isImage = isImg;
        updates.isRemote = false;
        nextTabs = state.openTabs.map((t) =>
          pathsEqual(t.path, path) ? { ...t, ...updates } : t,
        );
      } else {
        const newTab: EditorTab = {
          path,
          title: getFileName(path),
          isDirty: false,
          draftContent: initialContent ?? "",
          originalContent: initialContent ?? "",
          language: lang,
          isBinary,
          isImage: isImg,
          dataUrl,
          size,
          isRemote: false,
        };
        nextTabs = [...state.openTabs, newTab];
      }

      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: nextTabs,
          activeTabPath: path,
          expandedFolders: state.expandedFolders,
        };
      }

      const nextViewMode =
        state.viewMode === "changes"
          ? "explorer"
          : state.viewMode;

      set({
        openTabs: nextTabs,
        activeTabPath: path,
        viewMode: nextViewMode,
        tabsByRepo,
      });
    }
  },

  openDiffTab: (relativePath: string) => {
    const state = get();
    const cleanRel = cleanRelPath(relativePath);
    const diffPath = `diff:${cleanRel}`;
    const fileName = cleanRel.split("/").pop() || cleanRel;
    const isRemoteTarget = state.viewMode === "sftp";

    if (isRemoteTarget) {
      const existing = state.remoteOpenTabs.find((t) => t.path === diffPath);
      if (existing) {
        set({ activeRemoteTabPath: diffPath });
        return;
      }
      const newTab: EditorTab = {
        path: diffPath,
        title: `${fileName} (Diff)`,
        isDiff: true,
        isRemote: true,
      };
      set({
        remoteOpenTabs: [...state.remoteOpenTabs, newTab],
        activeRemoteTabPath: diffPath,
      });
    } else {
      const existing = state.openTabs.find((t) => t.path === diffPath);
      if (existing) {
        set({ activeTabPath: diffPath });
        return;
      }
      const newTab: EditorTab = {
        path: diffPath,
        title: `${fileName} (Diff)`,
        isDiff: true,
        isRemote: false,
      };
      const nextTabs = [...state.openTabs, newTab];
      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: nextTabs,
          activeTabPath: diffPath,
          expandedFolders: state.expandedFolders,
        };
      }
      set({
        openTabs: nextTabs,
        activeTabPath: diffPath,
        tabsByRepo,
      });
    }
  },

  closeTab: (path, isRemote) => {
    const state = get();
    const isRemoteTarget =
      isRemote !== undefined
        ? isRemote
        : state.viewMode === "sftp" ||
          state.remoteOpenTabs.some((t) => pathsEqual(t.path, path));

    if (isRemoteTarget) {
      const tabIndex = state.remoteOpenTabs.findIndex((t) => pathsEqual(t.path, path));
      if (tabIndex === -1) return;

      const remaining = state.remoteOpenTabs.filter((t) => !pathsEqual(t.path, path));
      let nextActive = state.activeRemoteTabPath;

      if (
        state.activeRemoteTabPath &&
        pathsEqual(state.activeRemoteTabPath, path)
      ) {
        if (remaining.length === 0) {
          nextActive = null;
        } else if (tabIndex < remaining.length) {
          nextActive = remaining[tabIndex].path;
        } else {
          nextActive = remaining[remaining.length - 1].path;
        }
      }

      set({
        remoteOpenTabs: remaining,
        activeRemoteTabPath: nextActive,
      });
    } else {
      const tabIndex = state.openTabs.findIndex((t) => pathsEqual(t.path, path));
      if (tabIndex === -1) return;

      const remaining = state.openTabs.filter((t) => !pathsEqual(t.path, path));
      let nextActive = state.activeTabPath;

      if (
        state.activeTabPath &&
        pathsEqual(state.activeTabPath, path)
      ) {
        if (remaining.length === 0) {
          nextActive = null;
        } else if (tabIndex < remaining.length) {
          nextActive = remaining[tabIndex].path;
        } else {
          nextActive = remaining[remaining.length - 1].path;
        }
      }

      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: remaining,
          activeTabPath: nextActive,
          expandedFolders: state.expandedFolders,
        };
      }

      set({ openTabs: remaining, activeTabPath: nextActive, tabsByRepo });
    }
  },

  closeOtherTabs: (path, isRemote) => {
    const state = get();
    const isRemoteTarget =
      isRemote !== undefined
        ? isRemote
        : state.viewMode === "sftp" ||
          state.remoteOpenTabs.some((t) => pathsEqual(t.path, path));

    if (isRemoteTarget) {
      const keepTab = state.remoteOpenTabs.find((t) => pathsEqual(t.path, path));
      if (!keepTab) return;
      set({
        remoteOpenTabs: [keepTab],
        activeRemoteTabPath: path,
      });
    } else {
      const keepTab = state.openTabs.find((t) => pathsEqual(t.path, path));
      if (!keepTab) return;
      const nextTabs = [keepTab];

      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: nextTabs,
          activeTabPath: path,
          expandedFolders: state.expandedFolders,
        };
      }

      set({ openTabs: nextTabs, activeTabPath: path, tabsByRepo });
    }
  },

  closeAllTabs: (scope) => {
    const state = get();
    const isRemoteTarget =
      scope === "remote" || (scope !== "local" && state.viewMode === "sftp");

    if (isRemoteTarget) {
      set({
        remoteOpenTabs: [],
        activeRemoteTabPath: null,
      });
    } else {
      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: [],
          activeTabPath: null,
          expandedFolders: state.expandedFolders,
        };
      }
      set({ openTabs: [], activeTabPath: null, tabsByRepo });
    }
  },

  setActiveTab: (path, isRemote) => {
    const state = get();
    const isRemoteTarget =
      isRemote !== undefined
        ? isRemote
        : state.viewMode === "sftp" ||
          state.remoteOpenTabs.some((t) => pathsEqual(t.path, path));

    if (isRemoteTarget) {
      set({ activeRemoteTabPath: path });
    } else {
      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: state.openTabs,
          activeTabPath: path,
          expandedFolders: state.expandedFolders,
        };
      }
      set({ activeTabPath: path, tabsByRepo });
    }
  },

  updateDraft: (path, content) => {
    set((state) => {
      let remoteOpenTabs = state.remoteOpenTabs;
      let openTabs = state.openTabs;
      let inRemote = false;

      if (state.remoteOpenTabs.some((t) => pathsEqual(t.path, path))) {
        inRemote = true;
        remoteOpenTabs = state.remoteOpenTabs.map((tab) => {
          if (pathsEqual(tab.path, path)) {
            const isDirty = content !== (tab.originalContent ?? "");
            return { ...tab, draftContent: content, isDirty };
          }
          return tab;
        });
      }

      if (state.openTabs.some((t) => pathsEqual(t.path, path))) {
        openTabs = state.openTabs.map((tab) => {
          if (pathsEqual(tab.path, path)) {
            const isDirty = content !== (tab.originalContent ?? "");
            return { ...tab, draftContent: content, isDirty };
          }
          return tab;
        });
      }

      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey && !inRemote) {
        tabsByRepo[curKey] = {
          openTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders: state.expandedFolders,
        };
      }

      return { openTabs, remoteOpenTabs, tabsByRepo };
    });
  },

  markDirty: (path, isDirty = true) => {
    set((state) => {
      let remoteChanged = false;
      const remoteOpenTabs = state.remoteOpenTabs.map((tab) => {
        if (pathsEqual(tab.path, path)) {
          if (tab.isDirty !== isDirty) {
            remoteChanged = true;
            return { ...tab, isDirty };
          }
        }
        return tab;
      });

      let localChanged = false;
      const openTabs = state.openTabs.map((tab) => {
        if (pathsEqual(tab.path, path)) {
          if (tab.isDirty !== isDirty) {
            localChanged = true;
            return { ...tab, isDirty };
          }
        }
        return tab;
      });

      if (!remoteChanged && !localChanged) return state;

      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey && localChanged) {
        tabsByRepo[curKey] = {
          openTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders: state.expandedFolders,
        };
      }

      return {
        openTabs: localChanged ? openTabs : state.openTabs,
        remoteOpenTabs: remoteChanged ? remoteOpenTabs : state.remoteOpenTabs,
        tabsByRepo,
      };
    });
  },

  markTabsClean: (paths) => {
    set((state) => {
      const cleanPaths = new Set(paths.map(cleanPath));
      let localChanged = false;
      const openTabs = state.openTabs.map((tab) => {
        if (cleanPaths.has(cleanPath(tab.path))) {
          localChanged = true;
          return {
            ...tab,
            isDirty: false,
            draftContent: tab.originalContent,
          };
        }
        return tab;
      });

      if (!localChanged) return state;

      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders: state.expandedFolders,
        };
      }

      return { openTabs, tabsByRepo };
    });
  },

  markSaved: (path, savedContent) => {
    set((state) => {
      let remoteChanged = false;
      const remoteOpenTabs = state.remoteOpenTabs.map((tab) => {
        if (pathsEqual(tab.path, path)) {
          remoteChanged = true;
          return {
            ...tab,
            originalContent: savedContent,
            draftContent: savedContent,
            isDirty: false,
          };
        }
        return tab;
      });

      let localChanged = false;
      const openTabs = state.openTabs.map((tab) => {
        if (pathsEqual(tab.path, path)) {
          localChanged = true;
          return {
            ...tab,
            originalContent: savedContent,
            draftContent: savedContent,
            isDirty: false,
          };
        }
        return tab;
      });

      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey && localChanged) {
        tabsByRepo[curKey] = {
          openTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders: state.expandedFolders,
        };
      }

      return {
        openTabs: localChanged ? openTabs : state.openTabs,
        remoteOpenTabs: remoteChanged ? remoteOpenTabs : state.remoteOpenTabs,
        tabsByRepo,
      };
    });
  },

  setTabContent: (path, content, isBinary = false, isImage = false, dataUrl, size) => {
    set((state) => {
      let remoteChanged = false;
      const remoteOpenTabs = state.remoteOpenTabs.map((tab) => {
        if (pathsEqual(tab.path, path)) {
          remoteChanged = true;
          const updates: Partial<EditorTab> = {
            originalContent: content,
            draftContent: tab.isDirty ? tab.draftContent : content,
          };
          if (isBinary !== undefined) updates.isBinary = isBinary;
          if (isImage !== undefined) updates.isImage = isImage;
          if (dataUrl !== undefined) updates.dataUrl = dataUrl;
          if (size !== undefined) updates.size = size;
          return { ...tab, ...updates };
        }
        return tab;
      });

      let localChanged = false;
      const openTabs = state.openTabs.map((tab) => {
        if (pathsEqual(tab.path, path)) {
          localChanged = true;
          const updates: Partial<EditorTab> = {
            originalContent: content,
            draftContent: tab.isDirty ? tab.draftContent : content,
          };
          if (isBinary !== undefined) updates.isBinary = isBinary;
          if (isImage !== undefined) updates.isImage = isImage;
          if (dataUrl !== undefined) updates.dataUrl = dataUrl;
          if (size !== undefined) updates.size = size;
          return { ...tab, ...updates };
        }
        return tab;
      });

      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey && localChanged) {
        tabsByRepo[curKey] = {
          openTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders: state.expandedFolders,
        };
      }

      return {
        openTabs: localChanged ? openTabs : state.openTabs,
        remoteOpenTabs: remoteChanged ? remoteOpenTabs : state.remoteOpenTabs,
        tabsByRepo,
      };
    });
  },

  reloadTabWithContent: (path, newContent) => {
    const state = get();

    let remoteChanged = false;
    const remoteOpenTabs = state.remoteOpenTabs.map((tab) => {
      if (pathsEqual(tab.path, path)) {
        remoteChanged = true;
        return {
          ...tab,
          originalContent: newContent,
          draftContent: newContent,
          isDirty: false,
        };
      }
      return tab;
    });

    let localChanged = false;
    const openTabs = state.openTabs.map((tab) => {
      if (pathsEqual(tab.path, path)) {
        localChanged = true;
        return {
          ...tab,
          originalContent: newContent,
          draftContent: newContent,
          isDirty: false,
        };
      }
      return tab;
    });

    const curKey = normalizeRepoKey(state.currentRepoPath);
    const tabsByRepo = { ...state.tabsByRepo };
    if (curKey && localChanged) {
      tabsByRepo[curKey] = {
        openTabs,
        activeTabPath: state.activeTabPath,
        expandedFolders: state.expandedFolders,
      };
    }

    set({
      openTabs: localChanged ? openTabs : state.openTabs,
      remoteOpenTabs: remoteChanged ? remoteOpenTabs : state.remoteOpenTabs,
      tabsByRepo,
    });

    // Sync active Monaco model value if loaded
    try {
      const isRemote = path.startsWith("/") || path.startsWith("\\");
      const cleanRepo = cleanRelPath(state.currentRepoPath);
      const cleanRel = cleanRelPath(path);
      const fileUriString = isRemote
        ? `remote:///${cleanRel}`
        : `file:///${cleanRepo ? `${cleanRepo}/` : ""}${cleanRel}`;
      const uri = monaco.Uri.parse(fileUriString);
      const model = monaco.editor.getModel(uri);
      if (model && !model.isDisposed()) {
        if (model.getValue() !== newContent) {
          model.setValue(newContent);
        }
      }
    } catch {
      // ignore
    }
  },

  renameTabPath: (oldPath, newPath) => {
    set((state) => {
      const cleanOld = cleanPath(oldPath);
      const cleanNew = cleanPath(newPath);
      const isPrefix = (p: string) => {
        const c = cleanPath(p);
        return c === cleanOld || c.startsWith(cleanOld + "/");
      };

      let remoteChanged = false;
      const remoteOpenTabs = state.remoteOpenTabs.map((tab) => {
        const c = cleanPath(tab.path);
        if (isPrefix(c)) {
          remoteChanged = true;
          const replacedPath =
            c === cleanOld ? cleanNew : `${cleanNew}${c.slice(cleanOld.length)}`;
          return {
            ...tab,
            path: replacedPath,
            title: getFileName(replacedPath),
            language: detectLanguage(replacedPath),
            isImage: isImagePath(replacedPath),
          };
        }
        return tab;
      });
      const activeRemoteTabPath =
        state.activeRemoteTabPath && isPrefix(state.activeRemoteTabPath)
          ? pathsEqual(state.activeRemoteTabPath, cleanOld)
            ? cleanNew
            : `${cleanNew}${cleanPath(state.activeRemoteTabPath).slice(cleanOld.length)}`
          : state.activeRemoteTabPath;

      let localChanged = false;
      const openTabs = state.openTabs.map((tab) => {
        const c = cleanPath(tab.path);
        if (isPrefix(c)) {
          localChanged = true;
          const replacedPath =
            c === cleanOld ? cleanNew : `${cleanNew}${c.slice(cleanOld.length)}`;
          return {
            ...tab,
            path: replacedPath,
            title: getFileName(replacedPath),
            language: detectLanguage(replacedPath),
            isImage: isImagePath(replacedPath),
          };
        }
        return tab;
      });
      const activeTabPath =
        state.activeTabPath && isPrefix(state.activeTabPath)
          ? pathsEqual(state.activeTabPath, cleanOld)
            ? cleanNew
            : `${cleanNew}${cleanPath(state.activeTabPath).slice(cleanOld.length)}`
          : state.activeTabPath;

      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey && localChanged) {
        tabsByRepo[curKey] = {
          openTabs,
          activeTabPath,
          expandedFolders: state.expandedFolders,
        };
      }

      return {
        openTabs: localChanged ? openTabs : state.openTabs,
        activeTabPath,
        remoteOpenTabs: remoteChanged ? remoteOpenTabs : state.remoteOpenTabs,
        activeRemoteTabPath,
        tabsByRepo,
      };
    });
  },

  resetAll: () =>
    set({
      currentRepoPath: null,
      tabsByRepo: {},
      openTabs: [],
      activeTabPath: null,
      remoteOpenTabs: [],
      activeRemoteTabPath: null,
      expandedFolders: {},
    }),
}));
