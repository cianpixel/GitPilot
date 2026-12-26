import { create } from "zustand";
import type * as Monaco from "monaco-editor";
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
  localBase?: string;
}

export type WorkspaceViewMode = "changes" | "explorer" | "search" | "sftp";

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
  remoteContextKey: string | null;
  remoteTabsByContext: Record<string, { tabs: EditorTab[]; activePath: string | null }>;
  setRemoteContext: (key: string | null) => void;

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
  openDiffTab: (relativePath: string, localBase?: string) => void;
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

  // Jump to location (e.g. from Search in Project)
  pendingReveal: { path: string; line: number; column?: number } | null;
  revealLocation: (path: string, line: number, column?: number) => void;
  clearPendingReveal: () => void;
}

export { isRemotePath };

function normalizeRepoKey(path: string | null | undefined): string {
  if (!path) return "";
  return normalizePath(path);
}

const EXT_TO_LANG: Record<string, string> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  json: "json",
  jsonc: "json",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  sass: "scss",
  less: "less",
  rs: "rust",
  md: "markdown",
  markdown: "markdown",
  py: "python",
  go: "go",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  hpp: "cpp",
  cc: "cpp",
  cs: "csharp",
  php: "php",
  rb: "ruby",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  bat: "bat",
  cmd: "bat",
  ps1: "powershell",
  psm1: "powershell",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  xml: "xml",
  svg: "xml",
  sql: "sql",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  graphql: "graphql",
  gql: "graphql",
};

export function detectLanguage(path: string): string {
  const lastDot = path.lastIndexOf(".");
  if (lastDot === -1 || lastDot === path.length - 1) return "plaintext";
  const ext = path.slice(lastDot + 1).toLowerCase();
  return EXT_TO_LANG[ext] ?? "plaintext";
}

export function getEditorMonacoUriString(
  path: string,
  repoPath?: string | null,
  isRemote?: boolean,
): string {
  const cleanPathRel = cleanRelPath(path);
  const remote =
    isRemote !== undefined
      ? isRemote
      : path.startsWith("/") || path.startsWith("\\") || isRemotePath(path);
  if (remote) {
    return `remote:///${cleanPathRel}`;
  }
  const cleanRepoRel = repoPath ? cleanRelPath(cleanPath(repoPath)) : "";
  return `file:///${cleanRepoRel ? `${cleanRepoRel}/` : ""}${cleanPathRel}`;
}

export function getEditorMonacoUri(
  path: string,
  repoPath?: string | null,
  isRemote?: boolean,
): Monaco.Uri {
  const uriStr = getEditorMonacoUriString(path, repoPath, isRemote);
  const globalMonaco =
    typeof window !== "undefined"
      ? (window as unknown as { monaco?: typeof Monaco }).monaco
      : undefined;
  if (globalMonaco?.Uri?.parse) {
    return globalMonaco.Uri.parse(uriStr);
  }
  return {
    scheme: uriStr.startsWith("remote://") ? "remote" : "file",
    authority: "",
    path: uriStr.replace(/^[a-z]+:\/\//, ""),
    query: "",
    fragment: "",
    toString: () => uriStr,
  } as unknown as Monaco.Uri;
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

function isRemoteTabTarget(
  state: EditorState,
  path: string,
  isRemote?: boolean,
): boolean {
  if (isRemote !== undefined) return isRemote;
  return state.viewMode === "sftp" || state.remoteOpenTabs.some((t) => pathsEqual(t.path, path));
}

function updateTabInList(
  tabs: EditorTab[],
  path: string,
  updater: (tab: EditorTab) => EditorTab,
): [EditorTab[], boolean] {
  let changed = false;
  const nextTabs = tabs.map((tab) => {
    if (pathsEqual(tab.path, path)) {
      const updated = updater(tab);
      if (updated !== tab) {
        changed = true;
        return updated;
      }
    }
    return tab;
  });
  return [changed ? nextTabs : tabs, changed];
}

function updateTabsAcross(
  state: EditorState,
  path: string,
  updater: (tab: EditorTab) => EditorTab,
): Partial<EditorState> | null {
  const [remoteOpenTabs, remoteChanged] = updateTabInList(state.remoteOpenTabs, path, updater);
  const [openTabs, localChanged] = updateTabInList(state.openTabs, path, updater);

  if (!remoteChanged && !localChanged) return null;

  return {
    remoteOpenTabs: remoteChanged ? remoteOpenTabs : state.remoteOpenTabs,
    openTabs: localChanged ? openTabs : state.openTabs,
    tabsByRepo: localChanged ? syncRepoTabs(state, openTabs) : state.tabsByRepo,
  };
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
  remoteContextKey: null,
  remoteTabsByContext: {},
  setRemoteContext: (key) => {
    if (get().remoteContextKey === key) return;
    // Capture the latest Monaco draft before parking a profile's tabs.
    if (typeof window !== "undefined") window.dispatchEvent(new Event("gitpilot:flush-editor-draft"));
    const state = get();
    const saved = { ...state.remoteTabsByContext };
    if (state.remoteContextKey) {
      saved[state.remoteContextKey] = { tabs: state.remoteOpenTabs, activePath: state.activeRemoteTabPath };
    }
    const restored = key ? saved[key] : undefined;
    set({
      remoteContextKey: key,
      remoteTabsByContext: saved,
      remoteOpenTabs: restored?.tabs ?? [],
      activeRemoteTabPath: restored?.activePath ?? null,
    });
  },
  expandedFolders: {},

  pendingReveal: null,
  revealLocation: (path, line, column) =>
    set({ pendingReveal: { path, line, column } }),
  clearPendingReveal: () => set({ pendingReveal: null }),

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

  openDiffTab: (relativePath: string, localBase?: string) => {
    const state = get();
    const cleanRel = cleanRelPath(relativePath);
    const diffPath = `diff:${cleanRel}`;
    const fileName = getFileName(cleanRel);
    const isRemoteTarget = state.viewMode === "sftp";

    if (isRemoteTarget) {
      const existing = state.remoteOpenTabs.find((t) => t.path === diffPath);
      if (existing) {
        if (localBase && existing.localBase !== localBase) {
          set({
            remoteOpenTabs: state.remoteOpenTabs.map((t) =>
              t.path === diffPath ? { ...t, localBase } : t,
            ),
            activeRemoteTabPath: diffPath,
          });
        } else {
          set({ activeRemoteTabPath: diffPath });
        }
        return;
      }
      const newTab: EditorTab = {
        path: diffPath,
        title: `${fileName} (Diff)`,
        isDiff: true,
        isRemote: true,
        localBase,
      };
      set({
        remoteOpenTabs: [...state.remoteOpenTabs, newTab],
        activeRemoteTabPath: diffPath,
      });
    } else {
      const existing = state.openTabs.find((t) => t.path === diffPath);
      if (existing) {
        if (localBase && existing.localBase !== localBase) {
          const nextTabs = state.openTabs.map((t) =>
            t.path === diffPath ? { ...t, localBase } : t,
          );
          set({ activeTabPath: diffPath, openTabs: nextTabs, tabsByRepo: syncRepoTabs(state, nextTabs, diffPath) });
        } else {
          set({ activeTabPath: diffPath, tabsByRepo: syncRepoTabs(state, state.openTabs, diffPath) });
        }
        return;
      }
      const newTab: EditorTab = {
        path: diffPath,
        title: `${fileName} (Diff)`,
        isDiff: true,
        isRemote: false,
        localBase,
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
    if (isRemoteTabTarget(state, path, isRemote)) {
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
    if (isRemoteTabTarget(state, path, isRemote)) {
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
    if (isRemoteTabTarget(state, path, isRemote)) {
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
      const updates = updateTabsAcross(state, path, (tab) => {
        const isDirty = content !== (tab.originalContent ?? "");
        if (tab.draftContent === content && tab.isDirty === isDirty) {
          return tab;
        }
        return { ...tab, draftContent: content, isDirty };
      });
      return updates ?? state;
    });
  },

  markDirty: (path, isDirty = true) => {
    set((state) => {
      const updates = updateTabsAcross(state, path, (tab) => {
        if (tab.isDirty === isDirty) return tab;
        return { ...tab, isDirty };
      });
      return updates ?? state;
    });
  },

  markTabsClean: (paths) => {
    set((state) => {
      const cleanPaths = new Set(paths.map(cleanPath));
      let localChanged = false;
      const openTabs = state.openTabs.map((tab) => {
        if (cleanPaths.has(cleanPath(tab.path))) {
          if (!tab.isDirty && tab.draftContent === tab.originalContent) return tab;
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
      const updates = updateTabsAcross(state, path, (tab) => {
        if (
          !tab.isDirty &&
          tab.originalContent === savedContent &&
          tab.draftContent === savedContent
        ) {
          return tab;
        }
        return {
          ...tab,
          originalContent: savedContent,
          draftContent: savedContent,
          isDirty: false,
        };
      });
      return updates ?? state;
    });
  },

  setTabContent: (path, content, isBinary = false, isImage = false, dataUrl, size) => {
    set((state) => {
      const updates = updateTabsAcross(state, path, (tab) => {
        const nextDraft = tab.isDirty ? tab.draftContent : content;
        if (
          tab.originalContent === content &&
          tab.draftContent === nextDraft &&
          tab.isBinary === isBinary &&
          tab.isImage === isImage &&
          tab.dataUrl === dataUrl &&
          tab.size === size
        ) {
          return tab;
        }
        const patch: Partial<EditorTab> = {
          originalContent: content,
          draftContent: nextDraft,
        };
        if (isBinary !== undefined) patch.isBinary = isBinary;
        if (isImage !== undefined) patch.isImage = isImage;
        if (dataUrl !== undefined) patch.dataUrl = dataUrl;
        if (size !== undefined) patch.size = size;
        return { ...tab, ...patch };
      });
      return updates ?? state;
    });
  },

  reloadTabWithContent: (path, newContent) => {
    const state = get();
    const updates = updateTabsAcross(state, path, (tab) => ({
      ...tab,
      originalContent: newContent,
      draftContent: newContent,
      isDirty: false,
    }));
    if (updates) {
      set(updates);
    }

    // Sync active Monaco model value if loaded
    try {
      const globalMonaco =
        typeof window !== "undefined"
          ? (window as unknown as { monaco?: typeof Monaco }).monaco
          : undefined;
      if (globalMonaco?.editor?.getModel) {
        const uri = getEditorMonacoUri(path, state.currentRepoPath);
        const model = globalMonaco.editor.getModel(uri);
        if (model && !model.isDisposed()) {
          if (model.getValue() !== newContent) {
            model.setValue(newContent);
          }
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
