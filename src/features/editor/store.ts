import { create } from "zustand";
import { monaco } from "@/lib/monaco";
import {
  cleanPath,
  cleanRelPath,
  getFileName,
  isImagePath,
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
  if (lower.endsWith(".kt") || lower.endsWith(".kts")) return "kotlin";
  if (lower.endsWith(".swift")) return "swift";
  if (lower.endsWith(".graphql") || lower.endsWith(".gql")) return "graphql";
  return "plaintext";
}

export { isImagePath };

function syncRepoTabs(
  state: EditorState,
  openTabs: EditorTab[] = state.openTabs,
  activeTabPath: string | null = state.activeTabPath,
  expandedFolders: Record<string, boolean> = state.expandedFolders,
): Record<string, RepoEditorState> {
  const curKey = normalizeRepoKey(state.currentRepoPath);
  if (!curKey) return state.tabsByRepo;
  return {
    ...state.tabsByRepo,
    [curKey]: {
      openTabs,
      activeTabPath,
      expandedFolders,
    },
  };
}

function computeNextTabsOnClose(
  tabs: EditorTab[],
  activePath: string | null,
  pathToClose: string,
): { tabs: EditorTab[]; nextActive: string | null; changed: boolean } {
  const tabIndex = tabs.findIndex((t) => pathsEqual(t.path, pathToClose));
  if (tabIndex === -1) {
    return { tabs, nextActive: activePath, changed: false };
  }

  const remaining = tabs.filter((t) => !pathsEqual(t.path, pathToClose));
  let nextActive = activePath;

  if (activePath && pathsEqual(activePath, pathToClose)) {
    if (remaining.length === 0) {
      nextActive = null;
    } else if (tabIndex < remaining.length) {
      nextActive = remaining[tabIndex].path;
    } else {
      nextActive = remaining[remaining.length - 1].path;
    }
  }

  return { tabs: remaining, nextActive, changed: true };
}

function upsertTab(
  tabs: EditorTab[],
  path: string,
  initialContent?: string,
  isBinary = false,
  isImg = false,
  dataUrl?: string,
  size?: number,
  isRemote = false,
): EditorTab[] {
  const existing = tabs.find((t) => pathsEqual(t.path, path));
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
    updates.isRemote = isRemote;
    return tabs.map((t) => (pathsEqual(t.path, path) ? { ...t, ...updates } : t));
  }

  const newTab: EditorTab = {
    path,
    title: getFileName(path),
    isDirty: false,
    draftContent: initialContent ?? "",
    originalContent: initialContent ?? "",
    language: detectLanguage(path),
    isBinary,
    isImage: isImg,
    dataUrl,
    size,
    isRemote,
  };
  return [...tabs, newTab];
}

function renameTabs(
  tabs: EditorTab[],
  cleanOld: string,
  cleanNew: string,
): { tabs: EditorTab[]; changed: boolean } {
  let changed = false;
  const isPrefix = (c: string) => c === cleanOld || c.startsWith(cleanOld + "/");
  const nextTabs = tabs.map((tab) => {
    const c = cleanPath(tab.path);
    if (!isPrefix(c)) return tab;
    changed = true;
    const replacedPath = c === cleanOld ? cleanNew : `${cleanNew}${c.slice(cleanOld.length)}`;
    return {
      ...tab,
      path: replacedPath,
      title: getFileName(replacedPath),
      language: detectLanguage(replacedPath),
      isImage: isImagePath(replacedPath),
    };
  });
  return { tabs: nextTabs, changed };
}

function renameActivePath(
  activePath: string | null,
  cleanOld: string,
  cleanNew: string,
): string | null {
  if (!activePath) return null;
  const c = cleanPath(activePath);
  if (c === cleanOld) return cleanNew;
  if (c.startsWith(cleanOld + "/")) return `${cleanNew}${c.slice(cleanOld.length)}`;
  return activePath;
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
      return {
        expandedFolders,
        tabsByRepo: syncRepoTabs(state, state.openTabs, state.activeTabPath, expandedFolders),
      };
    }),

  setFolderExpanded: (folderPath, expanded) =>
    set((state) => {
      const expandedFolders = {
        ...state.expandedFolders,
        [folderPath]: expanded,
      };
      return {
        expandedFolders,
        tabsByRepo: syncRepoTabs(state, state.openTabs, state.activeTabPath, expandedFolders),
      };
    }),

  expandAllFolders: (folders) =>
    set((state) => ({
      expandedFolders: folders,
      tabsByRepo: syncRepoTabs(state, state.openTabs, state.activeTabPath, folders),
    })),

  collapseAllFolders: () =>
    set((state) => ({
      expandedFolders: {},
      tabsByRepo: syncRepoTabs(state, state.openTabs, state.activeTabPath, {}),
    })),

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
    const isImg = isImage || isImagePath(path);
    const isRemoteTarget =
      isRemote !== undefined
        ? isRemote
        : state.viewMode === "sftp" || path.startsWith("/") || path.startsWith("\\");

    if (isRemoteTarget) {
      const nextRemoteTabs = upsertTab(
        state.remoteOpenTabs,
        path,
        initialContent,
        isBinary,
        isImg,
        dataUrl,
        size,
        true,
      );
      set({
        remoteOpenTabs: nextRemoteTabs,
        activeRemoteTabPath: path,
        viewMode: "sftp",
      });
    } else {
      const nextTabs = upsertTab(
        state.openTabs,
        path,
        initialContent,
        isBinary,
        isImg,
        dataUrl,
        size,
        false,
      );
      const nextViewMode = state.viewMode === "changes" ? "explorer" : state.viewMode;
      set({
        openTabs: nextTabs,
        activeTabPath: path,
        viewMode: nextViewMode,
        tabsByRepo: syncRepoTabs(state, nextTabs, path),
      });
    }
  },

  openDiffTab: (relativePath: string) => {
    const state = get();
    const cleanRel = cleanRelPath(relativePath);
    const diffPath = `diff:${cleanRel}`;
    const fileName = getFileName(cleanRel);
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
        set({ activeTabPath: diffPath, tabsByRepo: syncRepoTabs(state, state.openTabs, diffPath) });
        return;
      }
      const newTab: EditorTab = {
        path: diffPath,
        title: `${fileName} (Diff)`,
        isDiff: true,
        isRemote: false,
      };
      const nextTabs = [...state.openTabs, newTab];
      set({
        openTabs: nextTabs,
        activeTabPath: diffPath,
        tabsByRepo: syncRepoTabs(state, nextTabs, diffPath),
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
      const { tabs: remaining, nextActive, changed } = computeNextTabsOnClose(
        state.remoteOpenTabs,
        state.activeRemoteTabPath,
        path,
      );
      if (!changed) return;
      set({
        remoteOpenTabs: remaining,
        activeRemoteTabPath: nextActive,
      });
    } else {
      const { tabs: remaining, nextActive, changed } = computeNextTabsOnClose(
        state.openTabs,
        state.activeTabPath,
        path,
      );
      if (!changed) return;
      set({
        openTabs: remaining,
        activeTabPath: nextActive,
        tabsByRepo: syncRepoTabs(state, remaining, nextActive),
      });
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
      set({
        openTabs: nextTabs,
        activeTabPath: path,
        tabsByRepo: syncRepoTabs(state, nextTabs, path),
      });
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
      set({
        openTabs: [],
        activeTabPath: null,
        tabsByRepo: syncRepoTabs(state, [], null),
      });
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
      set({ activeRemoteTabPath: path, viewMode: "sftp" });
    } else {
      const nextViewMode = state.viewMode === "changes" ? "explorer" : state.viewMode;
      set({
        activeTabPath: path,
        viewMode: nextViewMode,
        tabsByRepo: syncRepoTabs(state, state.openTabs, path),
      });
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

      return {
        openTabs,
        remoteOpenTabs,
        tabsByRepo: inRemote ? state.tabsByRepo : syncRepoTabs(state, openTabs),
      };
    });
  },

  markDirty: (path, isDirty = true) => {
    set((state) => {
      let remoteChanged = false;
      const remoteOpenTabs = state.remoteOpenTabs.map((tab) => {
        if (pathsEqual(tab.path, path) && tab.isDirty !== isDirty) {
          remoteChanged = true;
          return { ...tab, isDirty };
        }
        return tab;
      });

      let localChanged = false;
      const openTabs = state.openTabs.map((tab) => {
        if (pathsEqual(tab.path, path) && tab.isDirty !== isDirty) {
          localChanged = true;
          return { ...tab, isDirty };
        }
        return tab;
      });

      if (!remoteChanged && !localChanged) return state;

      return {
        openTabs: localChanged ? openTabs : state.openTabs,
        remoteOpenTabs: remoteChanged ? remoteOpenTabs : state.remoteOpenTabs,
        tabsByRepo: localChanged ? syncRepoTabs(state, openTabs) : state.tabsByRepo,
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

      return {
        openTabs,
        tabsByRepo: syncRepoTabs(state, openTabs),
      };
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

      return {
        openTabs: localChanged ? openTabs : state.openTabs,
        remoteOpenTabs: remoteChanged ? remoteOpenTabs : state.remoteOpenTabs,
        tabsByRepo: localChanged ? syncRepoTabs(state, openTabs) : state.tabsByRepo,
      };
    });
  },

  setTabContent: (path, content, isBinary = false, isImage = false, dataUrl, size) => {
    set((state) => {
      const updateTab = (tab: EditorTab) => {
        if (!pathsEqual(tab.path, path)) return tab;
        const updates: Partial<EditorTab> = {
          originalContent: content,
          draftContent: tab.isDirty ? tab.draftContent : content,
        };
        if (isBinary !== undefined) updates.isBinary = isBinary;
        if (isImage !== undefined) updates.isImage = isImage;
        if (dataUrl !== undefined) updates.dataUrl = dataUrl;
        if (size !== undefined) updates.size = size;
        return { ...tab, ...updates };
      };

      let remoteChanged = false;
      const remoteOpenTabs = state.remoteOpenTabs.map((tab) => {
        if (pathsEqual(tab.path, path)) {
          remoteChanged = true;
          return updateTab(tab);
        }
        return tab;
      });

      let localChanged = false;
      const openTabs = state.openTabs.map((tab) => {
        if (pathsEqual(tab.path, path)) {
          localChanged = true;
          return updateTab(tab);
        }
        return tab;
      });

      return {
        openTabs: localChanged ? openTabs : state.openTabs,
        remoteOpenTabs: remoteChanged ? remoteOpenTabs : state.remoteOpenTabs,
        tabsByRepo: localChanged ? syncRepoTabs(state, openTabs) : state.tabsByRepo,
      };
    });
  },

  reloadTabWithContent: (path, newContent) => {
    const state = get();
    const updateTab = (tab: EditorTab) => ({
      ...tab,
      originalContent: newContent,
      draftContent: newContent,
      isDirty: false,
    });

    let remoteChanged = false;
    const remoteOpenTabs = state.remoteOpenTabs.map((tab) => {
      if (pathsEqual(tab.path, path)) {
        remoteChanged = true;
        return updateTab(tab);
      }
      return tab;
    });

    let localChanged = false;
    const openTabs = state.openTabs.map((tab) => {
      if (pathsEqual(tab.path, path)) {
        localChanged = true;
        return updateTab(tab);
      }
      return tab;
    });

    set({
      openTabs: localChanged ? openTabs : state.openTabs,
      remoteOpenTabs: remoteChanged ? remoteOpenTabs : state.remoteOpenTabs,
      tabsByRepo: localChanged ? syncRepoTabs(state, openTabs) : state.tabsByRepo,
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

      const { tabs: remoteOpenTabs, changed: remoteChanged } = renameTabs(
        state.remoteOpenTabs,
        cleanOld,
        cleanNew,
      );
      const activeRemoteTabPath = renameActivePath(state.activeRemoteTabPath, cleanOld, cleanNew);

      const { tabs: openTabs, changed: localChanged } = renameTabs(
        state.openTabs,
        cleanOld,
        cleanNew,
      );
      const activeTabPath = renameActivePath(state.activeTabPath, cleanOld, cleanNew);

      return {
        openTabs: localChanged ? openTabs : state.openTabs,
        activeTabPath,
        remoteOpenTabs: remoteChanged ? remoteOpenTabs : state.remoteOpenTabs,
        activeRemoteTabPath,
        tabsByRepo: localChanged ? syncRepoTabs(state, openTabs, activeTabPath) : state.tabsByRepo,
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
