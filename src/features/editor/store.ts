import { create } from "zustand";

export interface EditorTab {
  path: string; // relative path e.g. "src/App.tsx"
  title: string; // e.g. "App.tsx"
  isDirty?: boolean;
  draftContent?: string;
  originalContent?: string;
  language?: string;
  isBinary?: boolean;
  isImage?: boolean;
  dataUrl?: string;
  size?: number;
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

  // Folder expansion in Explorer
  expandedFolders: Record<string, boolean>;
  toggleFolder: (folderPath: string) => void;
  setFolderExpanded: (folderPath: string, expanded: boolean) => void;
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
  ) => void;
  closeTab: (path: string) => void;
  closeOtherTabs: (path: string) => void;
  closeAllTabs: () => void;
  setActiveTab: (path: string) => void;
  updateDraft: (path: string, content: string) => void;
  markSaved: (path: string, savedContent: string) => void;
  setTabContent: (
    path: string,
    content: string,
    isBinary?: boolean,
    isImage?: boolean,
    dataUrl?: string,
    size?: number,
  ) => void;
  renameTabPath: (oldPath: string, newPath: string) => void;
  resetAll: () => void;
}

function getFileName(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

function normalizeRepoKey(path: string | null | undefined): string {
  if (!path) return "";
  return path.replace(/\\/g, "/").toLowerCase();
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
  ) => {
    const state = get();
    const cleanPath = path.replace(/\\/g, "/");
    const existing = state.openTabs.find(
      (t) => t.path.replace(/\\/g, "/") === cleanPath,
    );
    const lang = detectLanguage(path);
    const isImg = isImage || isImagePath(path);

    let nextTabs: EditorTab[];
    if (existing) {
      const updates: Partial<EditorTab> = {};
      if (dataUrl && !existing.dataUrl) updates.dataUrl = dataUrl;
      if (size !== undefined && existing.size === undefined) updates.size = size;
      if (initialContent !== undefined && existing.originalContent === undefined) {
        updates.originalContent = initialContent;
        updates.draftContent = initialContent;
      }
      nextTabs = state.openTabs.map((t) =>
        t.path.replace(/\\/g, "/") === cleanPath ? { ...t, ...updates } : t,
      );
    } else {
      const newTab: EditorTab = {
        path,
        title: getFileName(path),
        isDirty: false,
        draftContent: initialContent,
        originalContent: initialContent,
        language: lang,
        isBinary,
        isImage: isImg,
        dataUrl,
        size,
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

    set({
      openTabs: nextTabs,
      activeTabPath: path,
      viewMode: "explorer",
      tabsByRepo,
    });
  },

  closeTab: (path) => {
    const state = get();
    const cleanPath = path.replace(/\\/g, "/");
    const tabIndex = state.openTabs.findIndex(
      (t) => t.path.replace(/\\/g, "/") === cleanPath,
    );
    if (tabIndex === -1) return;

    const remaining = state.openTabs.filter(
      (t) => t.path.replace(/\\/g, "/") !== cleanPath,
    );
    let nextActive = state.activeTabPath;

    if (state.activeTabPath && state.activeTabPath.replace(/\\/g, "/") === cleanPath) {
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
  },

  closeOtherTabs: (path) => {
    const state = get();
    const cleanPath = path.replace(/\\/g, "/");
    const keepTab = state.openTabs.find(
      (t) => t.path.replace(/\\/g, "/") === cleanPath,
    );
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
  },

  closeAllTabs: () => {
    const state = get();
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
  },

  setActiveTab: (path) => {
    const state = get();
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
  },

  updateDraft: (path, content) => {
    set((state) => {
      const cleanPath = path.replace(/\\/g, "/");
      const nextTabs = state.openTabs.map((tab) => {
        if (tab.path.replace(/\\/g, "/") === cleanPath) {
          const isDirty = content !== (tab.originalContent ?? "");
          return { ...tab, draftContent: content, isDirty };
        }
        return tab;
      });
      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: nextTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders: state.expandedFolders,
        };
      }
      return { openTabs: nextTabs, tabsByRepo };
    });
  },

  markSaved: (path, savedContent) => {
    set((state) => {
      const cleanPath = path.replace(/\\/g, "/");
      const nextTabs = state.openTabs.map((tab) => {
        if (tab.path.replace(/\\/g, "/") === cleanPath) {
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
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: nextTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders: state.expandedFolders,
        };
      }
      return { openTabs: nextTabs, tabsByRepo };
    });
  },

  setTabContent: (path, content, isBinary = false, isImage = false, dataUrl, size) => {
    set((state) => {
      const cleanPath = path.replace(/\\/g, "/");
      const nextTabs = state.openTabs.map((tab) => {
        if (tab.path.replace(/\\/g, "/") === cleanPath) {
          const isImg = isImage || isImagePath(path);
          return {
            ...tab,
            originalContent: content,
            draftContent: tab.isDirty ? tab.draftContent : content,
            isBinary,
            isImage: isImg,
            dataUrl: dataUrl ?? tab.dataUrl,
            size: size ?? tab.size,
          };
        }
        return tab;
      });
      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: nextTabs,
          activeTabPath: state.activeTabPath,
          expandedFolders: state.expandedFolders,
        };
      }
      return { openTabs: nextTabs, tabsByRepo };
    });
  },

  renameTabPath: (oldPath, newPath) => {
    set((state) => {
      const cleanOld = oldPath.replace(/\\/g, "/");
      const cleanNew = newPath.replace(/\\/g, "/");
      const isPrefix = (p: string) => {
        const c = p.replace(/\\/g, "/");
        return c === cleanOld || c.startsWith(cleanOld + "/");
      };
      const updatedTabs = state.openTabs.map((tab) => {
        const c = tab.path.replace(/\\/g, "/");
        if (isPrefix(c)) {
          const replacedPath =
            c === cleanOld ? cleanNew : `${cleanNew}${c.slice(cleanOld.length)}`;
          return {
            ...tab,
            path: replacedPath,
            title: getFileName(replacedPath),
            language: detectLanguage(replacedPath),
          };
        }
        return tab;
      });
      const nextActive =
        state.activeTabPath && isPrefix(state.activeTabPath)
          ? state.activeTabPath.replace(/\\/g, "/") === cleanOld
            ? cleanNew
            : `${cleanNew}${state.activeTabPath.replace(/\\/g, "/").slice(cleanOld.length)}`
          : state.activeTabPath;

      const curKey = normalizeRepoKey(state.currentRepoPath);
      const tabsByRepo = { ...state.tabsByRepo };
      if (curKey) {
        tabsByRepo[curKey] = {
          openTabs: updatedTabs,
          activeTabPath: nextActive,
          expandedFolders: state.expandedFolders,
        };
      }

      return {
        openTabs: updatedTabs,
        activeTabPath: nextActive,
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
      expandedFolders: {},
    }),
}));
