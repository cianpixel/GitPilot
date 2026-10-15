import { create } from "zustand";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { useEditorStore } from "@/features/editor/store";

export type SearchScope = "project" | "directory" | "open_files";

let activeSearchRequestId = 0;

interface SearchState {
  query: string;
  replacement: string;
  isRegex: boolean;
  matchCase: boolean;
  matchWholeWord: boolean;
  includePattern: string;
  excludePattern: string;
  showReplace: boolean;
  showDetails: boolean;
  scope: SearchScope;
  targetDirectory: string;

  results: ipc.SearchProjectResult | null;
  isSearching: boolean;
  isReplacing: boolean;
  expandedFiles: Record<string, boolean>;

  // IntelliJ-style Live Context Preview
  showLivePreview: boolean;
  selectedMatch: { filePath: string; match: ipc.SearchMatch } | null;
  previewFileContent: { filePath: string; content: string } | null;
  loadingPreviewContent: boolean;

  // Diff Modal
  previewDiff: ipc.PreviewReplaceResult | null;
  isPreviewing: boolean;

  // Actions
  setQuery: (q: string) => void;
  setReplacement: (r: string) => void;
  setIsRegex: (v: boolean) => void;
  setMatchCase: (v: boolean) => void;
  setMatchWholeWord: (v: boolean) => void;
  setIncludePattern: (p: string) => void;
  setExcludePattern: (p: string) => void;
  setShowReplace: (v: boolean) => void;
  setShowDetails: (v: boolean) => void;
  setScope: (scope: SearchScope) => void;
  setTargetDirectory: (dir: string) => void;
  setShowLivePreview: (v: boolean) => void;

  toggleFileExpanded: (path: string) => void;
  expandAllFiles: () => void;
  collapseAllFiles: () => void;
  dismissFile: (path: string) => void;

  selectMatch: (
    repoPath: string,
    filePath: string,
    match: ipc.SearchMatch,
  ) => Promise<void>;
  selectNextMatch: (repoPath: string) => Promise<void>;
  selectPrevMatch: (repoPath: string) => Promise<void>;

  executeSearch: (repoPath: string) => Promise<void>;
  executeReplaceAll: (repoPath: string) => Promise<boolean>;
  executeReplaceFile: (repoPath: string, relativePath: string) => Promise<boolean>;
  executeReplaceSingleMatch: (
    repoPath: string,
    relativePath: string,
    match: ipc.SearchMatch,
  ) => Promise<boolean>;

  openPreview: (repoPath: string, relativePath: string) => Promise<void>;
  closePreview: () => void;
  clearSearch: () => void;

  // VS Code Sidebar Search options
  sidebarViewMode: "list" | "tree";
  setSidebarViewMode: (mode: "list" | "tree") => void;
  focusTrigger: number;
  triggerFocus: () => void;
}

export const useSearchStore = create<SearchState>((set, get) => ({
  sidebarViewMode: "list",
  setSidebarViewMode: (sidebarViewMode) => set({ sidebarViewMode }),
  focusTrigger: 0,
  triggerFocus: () => set((s) => ({ focusTrigger: s.focusTrigger + 1 })),
  query: "",
  replacement: "",
  isRegex: false,
  matchCase: false,
  matchWholeWord: false,
  includePattern: "",
  excludePattern: "",
  showReplace: false,
  showDetails: false,
  scope: "project",
  targetDirectory: "",

  results: null,
  isSearching: false,
  isReplacing: false,
  expandedFiles: {},

  showLivePreview: true,
  selectedMatch: null,
  previewFileContent: null,
  loadingPreviewContent: false,

  previewDiff: null,
  isPreviewing: false,

  setQuery: (query) => set({ query }),
  setReplacement: (replacement) => set({ replacement }),
  setIsRegex: (isRegex) => set({ isRegex }),
  setMatchCase: (matchCase) => set({ matchCase }),
  setMatchWholeWord: (matchWholeWord) => set({ matchWholeWord }),
  setIncludePattern: (includePattern) => set({ includePattern }),
  setExcludePattern: (excludePattern) => set({ excludePattern }),
  setShowReplace: (showReplace) => set({ showReplace }),
  setShowDetails: (showDetails) => set({ showDetails }),
  setScope: (scope) => set({ scope }),
  setTargetDirectory: (targetDirectory) => set({ targetDirectory }),
  setShowLivePreview: (showLivePreview) => set({ showLivePreview }),

  toggleFileExpanded: (path) =>
    set((state) => ({
      expandedFiles: {
        ...state.expandedFiles,
        [path]: !state.expandedFiles[path],
      },
    })),

  expandAllFiles: () => {
    const { results } = get();
    if (!results) return;
    const allExpanded: Record<string, boolean> = {};
    for (const f of results.files) {
      allExpanded[f.path] = true;
      const parts = f.path.split("/");
      let cur = "";
      for (let i = 0; i < parts.length - 1; i++) {
        cur = cur ? `${cur}/${parts[i]}` : parts[i];
        allExpanded[cur] = true;
      }
    }
    set({ expandedFiles: allExpanded });
  },

  collapseAllFiles: () => set({ expandedFiles: {} }),

  dismissFile: (path) => {
    const { results, selectedMatch } = get();
    if (!results) return;
    const fileToRemove = results.files.find((f) => f.path === path);
    const removedCount = fileToRemove?.matches.length ?? 0;
    const updatedFiles = results.files.filter((f) => f.path !== path);

    set({
      results: {
        ...results,
        files: updatedFiles,
        total_files: updatedFiles.length,
        total_matches: Math.max(0, results.total_matches - removedCount),
      },
      selectedMatch: selectedMatch?.filePath === path ? null : selectedMatch,
    });
  },

  selectMatch: async (_repoPath: string, filePath: string, match: ipc.SearchMatch) => {
    set({ selectedMatch: { filePath, match } });
  },

  selectNextMatch: async (repoPath: string) => {
    const { results, selectedMatch } = get();
    if (!results || results.files.length === 0) return;

    // Flatten all matches with file path
    const flatMatches: { filePath: string; match: ipc.SearchMatch }[] = [];
    for (const file of results.files) {
      for (const m of file.matches) {
        flatMatches.push({ filePath: file.path, match: m });
      }
    }
    if (flatMatches.length === 0) return;

    let nextIndex = 0;
    if (selectedMatch) {
      const curIndex = flatMatches.findIndex(
        (item) =>
          item.filePath === selectedMatch.filePath &&
          item.match.line_number === selectedMatch.match.line_number &&
          item.match.match_start === selectedMatch.match.match_start,
      );
      if (curIndex !== -1 && curIndex < flatMatches.length - 1) {
        nextIndex = curIndex + 1;
      }
    }

    const next = flatMatches[nextIndex];
    if (next) {
      await get().selectMatch(repoPath, next.filePath, next.match);
    }
  },

  selectPrevMatch: async (repoPath: string) => {
    const { results, selectedMatch } = get();
    if (!results || results.files.length === 0) return;

    const flatMatches: { filePath: string; match: ipc.SearchMatch }[] = [];
    for (const file of results.files) {
      for (const m of file.matches) {
        flatMatches.push({ filePath: file.path, match: m });
      }
    }
    if (flatMatches.length === 0) return;

    let prevIndex = flatMatches.length - 1;
    if (selectedMatch) {
      const curIndex = flatMatches.findIndex(
        (item) =>
          item.filePath === selectedMatch.filePath &&
          item.match.line_number === selectedMatch.match.line_number &&
          item.match.match_start === selectedMatch.match.match_start,
      );
      if (curIndex > 0) {
        prevIndex = curIndex - 1;
      }
    }

    const prev = flatMatches[prevIndex];
    if (prev) {
      await get().selectMatch(repoPath, prev.filePath, prev.match);
    }
  },

  executeSearch: async (repoPath: string) => {
    const {
      query,
      isRegex,
      matchCase,
      matchWholeWord,
      includePattern,
      excludePattern,
      scope,
      targetDirectory,
    } = get();

    const currentReqId = ++activeSearchRequestId;

    if (!repoPath || !query.trim()) {
      set({ results: null, isSearching: false, selectedMatch: null });
      return;
    }

    // Resolve Scope options
    let openFilesOnly: string[] | null = null;
    let targetDir: string | null = null;

    if (scope === "open_files") {
      const openTabs = useEditorStore.getState().openTabs;
      openFilesOnly = openTabs.map((t) => t.path);
      if (openFilesOnly.length === 0) {
        notify.info("No files currently open in editor");
        set({
          results: {
            files: [],
            total_matches: 0,
            total_files: 0,
            truncated: false,
            duration_ms: 0,
          },
          isSearching: false,
        });
        return;
      }
    } else if (scope === "directory") {
      targetDir = targetDirectory.trim() || null;
    }

    set({ isSearching: true });
    try {
      const res = await ipc.search.searchProject({
        repo_path: repoPath,
        query,
        is_regex: isRegex,
        match_case: matchCase,
        match_whole_word: matchWholeWord,
        include_pattern: includePattern.trim() || null,
        exclude_pattern: excludePattern.trim() || null,
        target_directory: targetDir,
        open_files_only: openFilesOnly,
        max_results: 3000,
      });

      // Discard stale result if user typed further
      if (currentReqId !== activeSearchRequestId) {
        return;
      }

      // With DOM Virtualization active, expand all files & ancestor folders by default (standard VS Code behavior)
      const defaultExpanded: Record<string, boolean> = {};
      res.files.forEach((f) => {
        defaultExpanded[f.path] = true;
        const parts = f.path.split("/");
        let cur = "";
        for (let i = 0; i < parts.length - 1; i++) {
          cur = cur ? `${cur}/${parts[i]}` : parts[i];
          defaultExpanded[cur] = true;
        }
      });

      const firstFile = res.files[0];
      const firstMatch = firstFile?.matches[0];

      set({
        results: res,
        expandedFiles: defaultExpanded,
        selectedMatch: firstFile && firstMatch ? { filePath: firstFile.path, match: firstMatch } : null,
      });
    } catch (err) {
      if (currentReqId === activeSearchRequestId) {
        notify.error(notify.getErrorMessage(err));
        set({ results: null, selectedMatch: null });
      }
    } finally {
      if (currentReqId === activeSearchRequestId) {
        set({ isSearching: false });
      }
    }
  },

  executeReplaceAll: async (repoPath: string) => {
    const {
      query,
      replacement,
      isRegex,
      matchCase,
      matchWholeWord,
      results,
    } = get();

    if (!repoPath || !query.trim() || !results || results.files.length === 0) {
      return false;
    }

    set({ isReplacing: true });
    try {
      const targetFiles = results.files.map((f) => f.path);
      const res = await ipc.search.replaceProject({
        repo_path: repoPath,
        query,
        replacement,
        is_regex: isRegex,
        match_case: matchCase,
        match_whole_word: matchWholeWord,
        files: targetFiles,
      });

      notify.success(
        `Replaced ${res.total_replacements} occurrences across ${res.files_modified.length} files`,
      );

      // Re-run search to update remaining matches
      await get().executeSearch(repoPath);
      return true;
    } catch (err) {
      notify.error(notify.getErrorMessage(err));
      return false;
    } finally {
      set({ isReplacing: false });
    }
  },

  executeReplaceFile: async (repoPath: string, relativePath: string) => {
    const {
      query,
      replacement,
      isRegex,
      matchCase,
      matchWholeWord,
    } = get();

    if (!repoPath || !query.trim()) return false;

    set({ isReplacing: true });
    try {
      const res = await ipc.search.replaceProject({
        repo_path: repoPath,
        query,
        replacement,
        is_regex: isRegex,
        match_case: matchCase,
        match_whole_word: matchWholeWord,
        files: [relativePath],
      });

      notify.success(
        `Replaced ${res.total_replacements} occurrences in ${relativePath}`,
      );

      // Re-run search
      await get().executeSearch(repoPath);
      return true;
    } catch (err) {
      notify.error(notify.getErrorMessage(err));
      return false;
    } finally {
      set({ isReplacing: false });
    }
  },

  executeReplaceSingleMatch: async (
    repoPath: string,
    relativePath: string,
    match: ipc.SearchMatch,
  ) => {
    const { replacement } = get();
    if (!repoPath) return false;

    try {
      await ipc.search.replaceSingleMatch({
        repo_path: repoPath,
        relative_path: relativePath,
        line_number: match.line_number,
        match_start: match.match_start,
        match_end: match.match_end,
        replacement,
      });

      // Re-run search to keep state accurately synced
      await get().executeSearch(repoPath);
      return true;
    } catch (err) {
      notify.error(notify.getErrorMessage(err));
      return false;
    }
  },

  openPreview: async (repoPath: string, relativePath: string) => {
    const { query, replacement, isRegex, matchCase, matchWholeWord } = get();
    if (!repoPath || !relativePath) return;

    set({ isPreviewing: true });
    try {
      const preview = await ipc.search.previewReplace({
        repo_path: repoPath,
        relative_path: relativePath,
        query,
        replacement,
        is_regex: isRegex,
        match_case: matchCase,
        match_whole_word: matchWholeWord,
      });
      set({ previewDiff: preview });
    } catch (err) {
      notify.error(notify.getErrorMessage(err));
      set({ previewDiff: null });
    } finally {
      set({ isPreviewing: false });
    }
  },

  closePreview: () => set({ previewDiff: null }),

  clearSearch: () =>
    set({
      query: "",
      replacement: "",
      results: null,
      expandedFiles: {},
      selectedMatch: null,
      previewFileContent: null,
      previewDiff: null,
    }),
}));
