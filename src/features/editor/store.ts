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

export type WorkspaceViewMode = "changes" | "explorer";

interface EditorState {
  viewMode: WorkspaceViewMode;
  setViewMode: (mode: WorkspaceViewMode) => void;

  openTabs: EditorTab[];
  activeTabPath: string | null;

  // Folder expansion in Explorer
  expandedFolders: Record<string, boolean>;
  toggleFolder: (folderPath: string) => void;
  setFolderExpanded: (folderPath: string, expanded: boolean) => void;
  collapseAllFolders: () => void;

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

  openTabs: [],
  activeTabPath: null,
  expandedFolders: {},

  toggleFolder: (folderPath) =>
    set((state) => ({
      expandedFolders: {
        ...state.expandedFolders,
        [folderPath]: !state.expandedFolders[folderPath],
      },
    })),

  setFolderExpanded: (folderPath, expanded) =>
    set((state) => ({
      expandedFolders: {
        ...state.expandedFolders,
        [folderPath]: expanded,
      },
    })),

  collapseAllFolders: () => set({ expandedFolders: {} }),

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
    const existing = state.openTabs.find((t) => t.path.replace(/\\/g, "/") === cleanPath);
    const lang = detectLanguage(path);
    const isImg = isImage || isImagePath(path);

    if (existing) {
      const updates: Partial<EditorTab> = {};
      if (dataUrl && !existing.dataUrl) updates.dataUrl = dataUrl;
      if (size !== undefined && existing.size === undefined) updates.size = size;
      if (initialContent !== undefined && existing.originalContent === undefined) {
        updates.originalContent = initialContent;
        updates.draftContent = initialContent;
      }
      if (Object.keys(updates).length > 0) {
        set({
          openTabs: state.openTabs.map((t) =>
            t.path.replace(/\\/g, "/") === cleanPath ? { ...t, ...updates } : t,
          ),
          activeTabPath: path,
          viewMode: "explorer",
        });
      } else {
        set({ activeTabPath: path, viewMode: "explorer" });
      }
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
      set({
        openTabs: [...state.openTabs, newTab],
        activeTabPath: path,
        viewMode: "explorer",
      });
    }
  },

  closeTab: (path) => {
    const state = get();
    const tabIndex = state.openTabs.findIndex((t) => t.path === path);
    if (tabIndex === -1) return;

    const remaining = state.openTabs.filter((t) => t.path !== path);
    let nextActive = state.activeTabPath;

    if (state.activeTabPath === path) {
      if (remaining.length === 0) {
        nextActive = null;
      } else if (tabIndex < remaining.length) {
        nextActive = remaining[tabIndex].path;
      } else {
        nextActive = remaining[remaining.length - 1].path;
      }
    }

    set({ openTabs: remaining, activeTabPath: nextActive });
  },

  closeOtherTabs: (path) => {
    const state = get();
    const keepTab = state.openTabs.find((t) => t.path === path);
    if (!keepTab) return;
    set({ openTabs: [keepTab], activeTabPath: path });
  },

  closeAllTabs: () => set({ openTabs: [], activeTabPath: null }),

  setActiveTab: (path) => set({ activeTabPath: path }),

  updateDraft: (path, content) => {
    set((state) => ({
      openTabs: state.openTabs.map((tab) => {
        if (tab.path === path) {
          const isDirty = content !== (tab.originalContent ?? "");
          return { ...tab, draftContent: content, isDirty };
        }
        return tab;
      }),
    }));
  },

  markSaved: (path, savedContent) => {
    set((state) => ({
      openTabs: state.openTabs.map((tab) => {
        if (tab.path === path) {
          return {
            ...tab,
            originalContent: savedContent,
            draftContent: savedContent,
            isDirty: false,
          };
        }
        return tab;
      }),
    }));
  },

  setTabContent: (path, content, isBinary = false, isImage = false, dataUrl, size) => {
    set((state) => ({
      openTabs: state.openTabs.map((tab) => {
        if (tab.path === path) {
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
      }),
    }));
  },

  renameTabPath: (oldPath, newPath) => {
    set((state) => {
      const isPrefix = (p: string) => p === oldPath || p.startsWith(oldPath + "/");
      const updatedTabs = state.openTabs.map((tab) => {
        if (isPrefix(tab.path)) {
          const replacedPath = tab.path === oldPath ? newPath : `${newPath}${tab.path.slice(oldPath.length)}`;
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
          ? state.activeTabPath === oldPath
            ? newPath
            : `${newPath}${state.activeTabPath.slice(oldPath.length)}`
          : state.activeTabPath;

      return {
        openTabs: updatedTabs,
        activeTabPath: nextActive,
      };
    });
  },

  resetAll: () => set({ openTabs: [], activeTabPath: null, expandedFolders: {} }),
}));
