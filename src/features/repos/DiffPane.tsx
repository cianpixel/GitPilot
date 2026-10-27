import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { monaco, scheduleAutoJumpToFirstDiff } from "@/lib/monaco";
import {
  Loader2,
  Plus,
  Minus,
  Info,
  Columns,
  Square,
  ArrowDown,
  ArrowUp,
  FileCode,
  FileX,
  FilePlus,
  FileQuestion,
  Check,
  Copy,
  WrapText,
  ChevronLeft,
  ChevronRight,
  GitCommit,
  Space,
  ImageIcon,
  X,
  FileCode2,
} from "lucide-react";
import * as ipc from "@/lib/ipc";
import { cn, pathsEqual, isImagePath, detectLineEnding, isLineEndingsDiffOnly } from "@/lib/utils";
import { notify } from "@/lib/toast";
import { useTranslation } from "react-i18next";
import { useThemeStore, useIsDark } from "@/app/theme";
import { useSettingsStore } from "@/app/settings";
import { ImageDiffViewer } from "@/features/common/ImageDiffViewer";
import { detectLanguage } from "@/features/editor/store";

export interface CommitDiffContext {
  commitId: string;
  parentId: string | null;
  summary: string;
  files: ipc.FileDiff[];
  focusFile: string;
}

const STATUS_CONFIG: Record<string, { bg: string; icon: typeof FileCode }> = {
  added: {
    bg: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
    icon: FilePlus,
  },
  deleted: {
    bg: "bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/30",
    icon: FileX,
  },
  modified: {
    bg: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30",
    icon: FileCode,
  },
  renamed: {
    bg: "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30",
    icon: FileCode,
  },
  copied: {
    bg: "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30",
    icon: FileCode,
  },
  untracked: {
    bg: "bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/30",
    icon: FileQuestion,
  },
};

const DEFAULT_STATUS_CONFIG = {
  bg: "bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/30",
  icon: FileQuestion,
};

/**
 * Merges a newly fetched diff list with the previous list:
 * - Reuses existing `FileDiff` object references when `path`, `old_path`, and `status` match.
 * - Returns the exact `prev` array reference if the list of entries is unchanged, preventing unnecessary React re-renders.
 */
function mergeDiffList(
  prev: ipc.FileDiff[] | null,
  next: ipc.FileDiff[],
): ipc.FileDiff[] {
  if (!prev) return next;
  let allSame = prev.length === next.length;
  const merged = next.map((item, idx) => {
    const existing = prev.find(
      (p) =>
        pathsEqual(p.path, item.path) &&
        pathsEqual(p.old_path, item.old_path) &&
        p.status === item.status,
    );
    if (existing) {
      if (prev[idx] !== existing) {
        allSame = false;
      }
      return existing;
    }
    allSame = false;
    return item;
  });
  return allSame ? prev : merged;
}

interface Props {
  repoPath: string;
  refreshKey: number;
  /** Diff target — defaults to "working_tree_vs_head" (full diff). */
  target?: ipc.DiffTarget;
  onTargetChange?: (target: ipc.DiffTarget) => void;
  onRefresh?: () => void;
  /** When set, only this file's diff is rendered. */
  focusPath?: string | null;
  /** Callback when user navigates to another file in the diff viewer. */
  onFocusPath?: (path: string | null) => void;
  /** Optional historical commit diff context. */
  commitContext?: CommitDiffContext | null;
  /** Callback to clear historical commit diff context and return to working tree. */
  onClearCommitContext?: () => void;
  isRepoReady?: boolean;
  onEditFile?: (path: string) => void;
}

export function DiffPane({
  repoPath,
  refreshKey,
  target = "working_tree_vs_head",
  onTargetChange,
  onRefresh,
  focusPath,
  onFocusPath,
  commitContext = null,
  onClearCommitContext,
  isRepoReady = false,
  onEditFile,
}: Props) {
  const { t } = useTranslation();
  const isDark = useIsDark();

  const [diffList, setDiffList] = useState<ipc.FileDiff[] | null>(null);
  const [loadingDiffList, setLoadingDiffList] = useState(false);
  const [busyPath, setBusyPath] = useState<string | null>(null);

  // View preferences from centralized reactive settings store
  const isSideBySide = useSettingsStore((s) => s.diffSideBySide);
  const setIsSideBySide = useSettingsStore((s) => s.setDiffSideBySide);
  const ignoreWhitespace = useSettingsStore((s) => s.diffIgnoreWhitespace);
  const setIgnoreWhitespace = useSettingsStore((s) => s.setDiffIgnoreWhitespace);
  const wordWrap = useSettingsStore((s) => s.diffWordWrap);
  const setWordWrap = useSettingsStore((s) => s.setDiffWordWrap);

  const toggleSideBySide = () => {
    setIsSideBySide(!isSideBySide);
  };

  const toggleIgnoreWhitespace = () => {
    setIgnoreWhitespace(!ignoreWhitespace);
  };

  const toggleWordWrap = () => {
    setWordWrap(!wordWrap);
  };

  // Fetch diff list
  const effectiveTarget: ipc.DiffTarget = target;

  const prevRepoPathRef = useRef<string | null>(null);
  const diffListRef = useRef<ipc.FileDiff[] | null>(null);
  const focusPathRef = useRef(focusPath);
  focusPathRef.current = focusPath;
  const onTargetChangeRef = useRef(onTargetChange);
  onTargetChangeRef.current = onTargetChange;
  const pinnedDefaultPathRef = useRef<string | null>(null);

  const applyDiffList = useCallback((next: ipc.FileDiff[] | null) => {
    if (next === null) {
      diffListRef.current = null;
      setDiffList(null);
      return;
    }
    const merged = mergeDiffList(diffListRef.current, next);
    diffListRef.current = merged;
    setDiffList(merged);
  }, []);

  useEffect(() => {
    if (!repoPath || !isRepoReady) {
      prevRepoPathRef.current = null;
      pinnedDefaultPathRef.current = null;
      applyDiffList(null);
      setLoadingDiffList(false);
      return;
    }

    const isRepoSwitch = prevRepoPathRef.current !== repoPath;
    prevRepoPathRef.current = repoPath;
    if (isRepoSwitch) {
      pinnedDefaultPathRef.current = null;
    }

    if (commitContext) {
      applyDiffList(commitContext.files);
      setLoadingDiffList(false);
      return;
    }

    let cancelled = false;
    // Only show full-pane skeleton on initial load or repository switch — never on background refreshKey updates
    if (isRepoSwitch || diffListRef.current === null) {
      if (isRepoSwitch) {
        applyDiffList(null);
      }
      setLoadingDiffList(true);
    }

    ipc.repos
      .diff(repoPath, effectiveTarget)
      .then(async (d) => {
        if (cancelled) return;
        const currentFocus = focusPathRef.current;
        // If focusPath is specified, verify if it exists in current diff list
        if (currentFocus) {
          const found = d.some(
            (f) => pathsEqual(f.path, currentFocus) || pathsEqual(f.old_path, currentFocus),
          );
          // If not found in current target, try alternate target as smart fallback!
          if (!found) {
            const alternateTarget: ipc.DiffTarget =
              effectiveTarget === "working_tree_vs_index"
                ? "index_vs_head"
                : effectiveTarget === "index_vs_head"
                ? "working_tree_vs_index"
                : "index_vs_head";
            try {
              const altDiff = await ipc.repos.diff(repoPath, alternateTarget);
              if (cancelled) return;
              const foundInAlt = altDiff.some(
                (f) => pathsEqual(f.path, currentFocus) || pathsEqual(f.old_path, currentFocus),
              );
              if (foundInAlt) {
                applyDiffList(altDiff);
                onTargetChangeRef.current?.(alternateTarget);
                return;
              }
            } catch {
              // fallback ignore
            }
          }
        }
        applyDiffList(d);
      })
      .catch((e) => !cancelled && notify.error(e))
      .finally(() => !cancelled && setLoadingDiffList(false));
    return () => {
      cancelled = true;
    };
  }, [repoPath, refreshKey, effectiveTarget, isRepoReady, commitContext, applyDiffList]);

  // Smart fallback when user clicks a file (`focusPath` changes) that belongs to the alternate target (staged vs unstaged)
  useEffect(() => {
    if (!repoPath || !isRepoReady || commitContext || !focusPath) return;
    const currentList = diffListRef.current;
    if (!currentList) return;
    const found = currentList.some(
      (f) => pathsEqual(f.path, focusPath) || pathsEqual(f.old_path, focusPath),
    );
    if (found) return;

    let cancelled = false;
    const alternateTarget: ipc.DiffTarget =
      effectiveTarget === "working_tree_vs_index"
        ? "index_vs_head"
        : effectiveTarget === "index_vs_head"
        ? "working_tree_vs_index"
        : "index_vs_head";

    ipc.repos
      .diff(repoPath, alternateTarget)
      .then((altDiff) => {
        if (cancelled) return;
        const foundInAlt = altDiff.some(
          (f) => pathsEqual(f.path, focusPath) || pathsEqual(f.old_path, focusPath),
        );
        if (foundInAlt) {
          applyDiffList(altDiff);
          onTargetChangeRef.current?.(alternateTarget);
        }
      })
      .catch(() => {
        // fallback ignore
      });

    return () => {
      cancelled = true;
    };
  }, [focusPath, repoPath, isRepoReady, commitContext, effectiveTarget, applyDiffList]);

  // Determine active file diff (preserving default file selection when focusPath is null so external file additions don't hijack the view)
  const activeFileDiff: ipc.FileDiff | null = useMemo(() => {
    if (!diffList || diffList.length === 0) {
      pinnedDefaultPathRef.current = null;
      return null;
    }
    if (focusPath) {
      const match =
        diffList.find(
          (f) => pathsEqual(f.path, focusPath) || pathsEqual(f.old_path, focusPath),
        ) ?? null;
      if (match) {
        pinnedDefaultPathRef.current = match.path;
      }
      return match;
    }
    if (pinnedDefaultPathRef.current) {
      const pinned = diffList.find(
        (f) =>
          pathsEqual(f.path, pinnedDefaultPathRef.current) ||
          pathsEqual(f.old_path, pinnedDefaultPathRef.current),
      );
      if (pinned) {
        return pinned;
      }
    }
    const first = diffList[0];
    pinnedDefaultPathRef.current = first.path;
    return first;
  }, [diffList, focusPath]);

  // File navigation index
  const currentIndex = useMemo(() => {
    if (!diffList || !activeFileDiff) return -1;
    return diffList.findIndex((f) =>
      pathsEqual(f.old_path ?? f.path, activeFileDiff.old_path ?? activeFileDiff.path),
    );
  }, [diffList, activeFileDiff]);

  const hasPrevFile = currentIndex > 0;
  const hasNextFile =
    diffList !== null &&
    currentIndex >= 0 &&
    currentIndex < diffList.length - 1;

  const prevFile = () => {
    if (!diffList || !hasPrevFile) return;
    const target = diffList[currentIndex - 1];
    onFocusPath?.(target.path);
  };

  const nextFile = () => {
    if (!diffList || !hasNextFile) return;
    const target = diffList[currentIndex + 1];
    onFocusPath?.(target.path);
  };

  // Content state for active file
  const [originalContent, setOriginalContent] = useState<string>("");
  const [modifiedContent, setModifiedContent] = useState<string>("");
  const [originalDataUrl, setOriginalDataUrl] = useState<string | null>(null);
  const [modifiedDataUrl, setModifiedDataUrl] = useState<string | null>(null);
  const [originalSize, setOriginalSize] = useState<number>(0);
  const [modifiedSize, setModifiedSize] = useState<number>(0);
  const [isBinary, setIsBinary] = useState<boolean>(false);
  const [contentLoading, setContentLoading] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  const activePath = activeFileDiff?.path ?? null;
  const activeOldPath = activeFileDiff?.old_path ?? null;
  const activeStatus = activeFileDiff?.status ?? null;
  const commitId = commitContext?.commitId ?? null;
  const parentId = commitContext?.parentId ?? null;

  const activeFileKey = useMemo(() => {
    if (!repoPath || !activePath) return null;
    return `${repoPath}:::${commitId ?? target}:::${activePath}:::${activeOldPath ?? ""}`;
  }, [repoPath, commitId, target, activePath, activeOldPath]);

  const loadedFileKeyRef = useRef<string | null>(null);
  const loadedContentRef = useRef<{
    original: string;
    modified: string;
    originalDataUrl: string | null;
    modifiedDataUrl: string | null;
    originalSize: number;
    modifiedSize: number;
    isBinary: boolean;
  }>({
    original: "",
    modified: "",
    originalDataUrl: null,
    modifiedDataUrl: null,
    originalSize: 0,
    modifiedSize: 0,
    isBinary: false,
  });

  const isImageFile = useMemo(() => {
    return isImagePath(activePath ?? undefined);
  }, [activePath]);

  // Load content for active file (using primitive dependencies & silent background refresh)
  useEffect(() => {
    if (!repoPath || !activePath || !activeStatus || !activeFileKey) {
      loadedFileKeyRef.current = null;
      loadedContentRef.current = {
        original: "",
        modified: "",
        originalDataUrl: null,
        modifiedDataUrl: null,
        originalSize: 0,
        modifiedSize: 0,
        isBinary: false,
      };
      setOriginalContent("");
      setModifiedContent("");
      setOriginalDataUrl(null);
      setModifiedDataUrl(null);
      setOriginalSize(0);
      setModifiedSize(0);
      setIsBinary(false);
      setContentLoading(false);
      return;
    }

    const isNewFile = loadedFileKeyRef.current !== activeFileKey;

    // Historical commit diffs are immutable — skip re-fetching on working tree refreshKey ticks
    if (!isNewFile && commitId !== null) {
      return;
    }

    let cancelled = false;
    // Only show loading overlay when switching to a different file/target/commit, never on background refreshes
    if (isNewFile) {
      setContentLoading(true);
    }

    const fetchOriginal = async (): Promise<ipc.FileContent> => {
      if (activeStatus === "untracked" || activeStatus === "added") {
        return { content: "", is_binary: false, size: 0, exists: false };
      }
      if (commitId !== null) {
        if (!parentId) {
          return { content: "", is_binary: false, size: 0, exists: false };
        }
        return ipc.repos.readFileContent(
          repoPath,
          activeOldPath ?? activePath,
          parentId,
        );
      }
      const origRev = target === "working_tree_vs_index" ? "index" : "HEAD";
      return ipc.repos.readFileContent(
        repoPath,
        activeOldPath ?? activePath,
        origRev,
      );
    };

    const fetchModified = async (): Promise<ipc.FileContent> => {
      if (activeStatus === "deleted") {
        return { content: "", is_binary: false, size: 0, exists: false };
      }
      if (commitId !== null) {
        return ipc.repos.readFileContent(repoPath, activePath, commitId);
      }
      const rev = target === "index_vs_head" ? "index" : undefined;
      return ipc.repos.readFileContent(repoPath, activePath, rev);
    };

    Promise.all([fetchOriginal(), fetchModified()])
      .then(([orig, mod]) => {
        if (cancelled) return;
        const nextIsBinary = Boolean(orig.is_binary || mod.is_binary);
        const nextOrigContent = nextIsBinary ? "" : orig.content;
        const nextModContent = nextIsBinary ? "" : mod.content;
        const nextOrigDataUrl = orig.data_url ?? null;
        const nextModDataUrl = mod.data_url ?? null;
        const nextOrigSize = orig.size;
        const nextModSize = mod.size;

        const prev = loadedContentRef.current;
        const isUnchanged =
          !isNewFile &&
          prev.isBinary === nextIsBinary &&
          prev.original === nextOrigContent &&
          prev.modified === nextModContent &&
          prev.originalDataUrl === nextOrigDataUrl &&
          prev.modifiedDataUrl === nextModDataUrl &&
          prev.originalSize === nextOrigSize &&
          prev.modifiedSize === nextModSize;

        loadedFileKeyRef.current = activeFileKey;
        if (isUnchanged) {
          return;
        }

        loadedContentRef.current = {
          original: nextOrigContent,
          modified: nextModContent,
          originalDataUrl: nextOrigDataUrl,
          modifiedDataUrl: nextModDataUrl,
          originalSize: nextOrigSize,
          modifiedSize: nextModSize,
          isBinary: nextIsBinary,
        };

        setIsBinary(nextIsBinary);
        setOriginalContent(nextOrigContent);
        setModifiedContent(nextModContent);
        setOriginalDataUrl(nextOrigDataUrl);
        setModifiedDataUrl(nextModDataUrl);
        setOriginalSize(nextOrigSize);
        setModifiedSize(nextModSize);
      })
      .catch((e) => {
        if (!cancelled) {
          notify.error(e);
        }
      })
      .finally(() => {
        if (!cancelled) setContentLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    repoPath,
    activeFileKey,
    activePath,
    activeOldPath,
    activeStatus,
    target,
    refreshKey,
    commitId,
    parentId,
  ]);

  const originalLineEnding = useMemo(() => detectLineEnding(originalContent), [originalContent]);
  const modifiedLineEnding = useMemo(() => detectLineEnding(modifiedContent), [modifiedContent]);

  // Stage / Unstage actions
  async function toggleStage(file: ipc.FileDiff, isStageAction: boolean) {
    if (!repoPath) return;
    const path = isStageAction ? (file.old_path ?? file.path) : file.path;
    setBusyPath(file.path);
    try {
      if (isStageAction) {
        await ipc.repos.stage(repoPath, [path]);
        notify.success(t("diff.stagedSuccess", "Staged {{path}}", { path }));
        onTargetChange?.("index_vs_head");
      } else {
        await ipc.repos.unstage(repoPath, [path]);
        notify.success(t("diff.unstagedSuccess", "Unstaged {{path}}", { path }));
        onTargetChange?.("working_tree_vs_index");
      }
      onRefresh?.();
    } catch (e) {
      notify.error(e);
    } finally {
      setBusyPath(null);
    }
  }

  function copyFilePath() {
    if (!activeFileDiff) return;
    navigator.clipboard
      .writeText(activeFileDiff.path)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
        notify.success(t("history.pathCopied", "Copied path: {{path}}", { path: activeFileDiff.path }));
      })
      .catch(() => {
        notify.error(t("common.copyFailed", "Copy failed"));
      });
  }

  const isStaged = target === "index_vs_head";

  const fileLang = useMemo(() => {
    if (!activePath) return "plaintext";
    return detectLanguage(activePath);
  }, [activePath]);

  // Direct Native Monaco Diff Editor Ref & Lifecycle Management
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const modelsRef = useRef<{
    original: monaco.editor.ITextModel | null;
    modified: monaco.editor.ITextModel | null;
  }>({ original: null, modified: null });
  const modelFileKeyRef = useRef<string | null>(null);
  const modelLangRef = useRef<string | null>(null);

  const jumpCleanupRef = useRef<(() => void) | null>(null);

  // Update Diff Models safely:
  // - When updating content for the SAME file & language, update models in-place without resetting viewport/scroll.
  // - When switching to a DIFFERENT file/target/commit, attach fresh models and auto-jump to first diff.
  const updateModels = useCallback(
    (orig: string, mod: string, lang: string, fileKey: string | null) => {
      const editor = diffEditorRef.current;
      if (!editor) return;

      const oldOriginal = modelsRef.current.original;
      const oldModified = modelsRef.current.modified;

      const hasValidModels = Boolean(
        oldOriginal &&
          !oldOriginal.isDisposed() &&
          oldModified &&
          !oldModified.isDisposed(),
      );
      const isSameFileAndLang = Boolean(
        hasValidModels &&
          fileKey &&
          modelFileKeyRef.current === fileKey &&
          modelLangRef.current === lang,
      );

      if (isSameFileAndLang && oldOriginal && oldModified) {
        if (oldOriginal.getValue() !== orig) {
          oldOriginal.setValue(orig);
        }
        if (oldModified.getValue() !== mod) {
          oldModified.setValue(mod);
        }
        return;
      }

      const newOriginal = monaco.editor.createModel(orig, lang);
      const newModified = monaco.editor.createModel(mod, lang);

      modelsRef.current = {
        original: newOriginal,
        modified: newModified,
      };
      modelFileKeyRef.current = fileKey;
      modelLangRef.current = lang;

      editor.setModel({
        original: newOriginal,
        modified: newModified,
      });

      // Safely dispose previous models AFTER new model is attached
      if (oldOriginal) {
        oldOriginal.dispose();
      }
      if (oldModified) {
        oldModified.dispose();
      }

      // Auto-jump to first diff using shared retry listener and timers
      jumpCleanupRef.current?.();
      jumpCleanupRef.current = scheduleAutoJumpToFirstDiff(editor);
    },
    [],
  );

  const contentRef = useRef({
    original: originalContent,
    modified: modifiedContent,
    lang: fileLang,
    fileKey: activeFileKey,
  });
  useEffect(() => {
    contentRef.current = {
      original: originalContent,
      modified: modifiedContent,
      lang: fileLang,
      fileKey: activeFileKey,
    };
  }, [originalContent, modifiedContent, fileLang, activeFileKey]);

  const optionsRef = useRef({ isSideBySide, ignoreWhitespace, wordWrap });
  useEffect(() => {
    optionsRef.current = { isSideBySide, ignoreWhitespace, wordWrap };
  }, [isSideBySide, ignoreWhitespace, wordWrap]);

  const updateModelsRef = useRef(updateModels);
  useEffect(() => {
    updateModelsRef.current = updateModels;
  }, [updateModels]);

  // Stable callback ref to instantiate Monaco DiffEditor once when container node is attached to the DOM
  const setEditorContainer = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) {
        if (diffEditorRef.current) return;

        const currentTheme = useThemeStore.getState().isDark ? "gitpilot-dark" : "vs";
        const currentOpts = optionsRef.current;

        const editor = monaco.editor.createDiffEditor(node, {
          readOnly: true,
          originalEditable: false,
          renderSideBySide: currentOpts.isSideBySide,
          ignoreTrimWhitespace: currentOpts.ignoreWhitespace,
          wordWrap: currentOpts.wordWrap ? "on" : "off",
          diffWordWrap: currentOpts.wordWrap ? "on" : "off",
          enableSplitViewResizing: true,
          diffAlgorithm: "advanced",
          renderOverviewRuler: true,
          overviewRulerLanes: 2,
          overviewRulerBorder: false,
          hideUnchangedRegions: { enabled: false },
          scrollbar: {
            vertical: "visible",
            horizontal: "auto",
            verticalScrollbarSize: 12,
            horizontalScrollbarSize: 8,
            verticalSliderSize: 12,
            horizontalSliderSize: 8,
            useShadows: false,
          },
          scrollBeyondLastLine: false,
          fontSize: 12,
          fontFamily:
            "JetBrains Mono, Fira Code, Menlo, Monaco, Consolas, monospace",
          fontLigatures: true,
          lineNumbers: "on",
          renderIndicators: true,
          minimap: { enabled: false },
          smoothScrolling: true,
          automaticLayout: true,
          theme: currentTheme,
        });

        diffEditorRef.current = editor;
        monaco.editor.setTheme(currentTheme);

        // Immediately attach current models
        updateModelsRef.current(
          contentRef.current.original,
          contentRef.current.modified,
          contentRef.current.lang,
          contentRef.current.fileKey,
        );
      } else {
        if (diffEditorRef.current) {
          diffEditorRef.current.setModel(null);
          if (modelsRef.current.original) {
            modelsRef.current.original.dispose();
            modelsRef.current.original = null;
          }
          if (modelsRef.current.modified) {
            modelsRef.current.modified.dispose();
            modelsRef.current.modified = null;
          }
          modelFileKeyRef.current = null;
          modelLangRef.current = null;
          diffEditorRef.current.dispose();
          diffEditorRef.current = null;
        }
      }
    },
    [],
  );

  // Update Options & Theme dynamically
  useEffect(() => {
    const targetTheme = isDark ? "gitpilot-dark" : "vs";
    monaco.editor.setTheme(targetTheme);

    const editor = diffEditorRef.current;
    if (!editor) return;
    editor.updateOptions({
      renderSideBySide: isSideBySide,
      ignoreTrimWhitespace: ignoreWhitespace,
      wordWrap: wordWrap ? "on" : "off",
      diffWordWrap: wordWrap ? "on" : "off",
    });
  }, [isSideBySide, ignoreWhitespace, wordWrap, isDark]);

  // Update Diff Models when content, language, or active file changes
  useEffect(() => {
    updateModels(originalContent, modifiedContent, fileLang, activeFileKey);
  }, [originalContent, modifiedContent, fileLang, activeFileKey, updateModels]);

  // Cleanup jump timers on unmount
  useEffect(() => {
    return () => {
      jumpCleanupRef.current?.();
    };
  }, []);

  const nextDiff = () => {
    const editor = diffEditorRef.current;
    if (editor) {
      editor.goToDiff("next");
    }
  };

  const prevDiff = () => {
    const editor = diffEditorRef.current;
    if (editor) {
      editor.goToDiff("previous");
    }
  };

  const statusBadge = useMemo(() => {
    const config = STATUS_CONFIG[activeFileDiff?.status ?? ""] ?? DEFAULT_STATUS_CONFIG;
    return {
      bg: config.bg,
      icon: isImageFile ? ImageIcon : config.icon,
    };
  }, [activeFileDiff?.status, isImageFile]);

  const baseLabel = useMemo(() => {
    if (commitContext) {
      return commitContext.parentId
        ? `Base (${commitContext.parentId.slice(0, 7)})`
        : "Root commit";
    }
    return target === "working_tree_vs_index"
      ? t("diff.indexRev", "Staged (Index)")
      : t("diff.baseRev", "Base (HEAD)");
  }, [commitContext, target, t]);

  const modifiedLabel = useMemo(() => {
    if (commitContext) {
      return `Commit (${commitContext.commitId.slice(0, 7)})`;
    }
    return target === "index_vs_head"
      ? t("diff.indexRev", "Staged (Index)")
      : t("diff.workingTreeRev", "Working Tree");
  }, [commitContext, target, t]);

  if (!repoPath || loadingDiffList) {
    return <DiffSkeleton />;
  }

  if (!diffList || diffList.length === 0 || !activeFileDiff) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
        <FileCode className="size-8 opacity-40" />
        <span className="text-sm font-medium">{t("diff.noDiff", "No changes to display")}</span>
      </div>
    );
  }

  const isLineEndingsOnly = isLineEndingsDiffOnly(originalContent, modifiedContent);
  const StatusIcon = statusBadge.icon;

  return (
    <div className="flex flex-1 min-h-0 w-full flex-col overflow-hidden bg-background">
      {/* Historical Commit Diff Banner */}
      {commitContext && (
        <div className="flex items-center justify-between border-b border-sky-500/30 bg-sky-500/10 px-3 py-1 text-xs text-sky-800 dark:text-sky-200">
          <div className="flex items-center gap-2 truncate">
            <GitCommit className="size-3.5 shrink-0 text-sky-500" />
            <span className="font-mono font-bold">{commitContext.commitId.slice(0, 7)}:</span>
            <span className="truncate">{commitContext.summary}</span>
          </div>
          {onClearCommitContext && (
            <button
              onClick={onClearCommitContext}
              className="ml-2 inline-flex items-center gap-1 rounded bg-sky-500/20 hover:bg-sky-500/30 px-2 py-0.5 text-[11px] font-medium text-sky-800 dark:text-sky-200 transition-colors shrink-0 select-none"
              title={t("diff.returnWorkingTree", "Return to Working Tree diff")}
            >
              <X className="size-3" />
              <span>Working Tree</span>
            </button>
          )}
        </div>
      )}

      {/* Main Diff Header / Toolbar */}
      <header className="flex h-10 shrink-0 items-center justify-between border-b border-border/60 bg-muted/20 px-3 text-xs">
        {/* Left: Active File Path and Status */}
        <div className="flex items-center gap-2 min-w-0 flex-1 mr-2">
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider shrink-0",
              statusBadge.bg,
            )}
          >
            <StatusIcon className="size-3" />
            {activeFileDiff.status}
          </span>
          <span className="truncate font-mono font-medium text-foreground">
            {activeFileDiff.path}
          </span>
          {activeFileDiff.old_path && (
            <span className="truncate text-muted-foreground text-[11px]">
              ← {activeFileDiff.old_path}
            </span>
          )}
          <button
            onClick={copyFilePath}
            className="text-muted-foreground hover:text-foreground transition-colors p-0.5 rounded"
            title={t("diff.copyPath", "Copy path")}
          >
            {copied ? (
              <Check className="size-3 text-emerald-500" />
            ) : (
              <Copy className="size-3" />
            )}
          </button>
          {isLineEndingsOnly && (
            <span
              className="inline-flex items-center gap-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-amber-700 dark:text-amber-300 shrink-0"
              title={t(
                "diff.lineEndingsDesc",
                "The text content is identical to the repository version, but uses different line endings (CRLF vs LF) or file permissions.",
              )}
            >
              <Info className="size-3 shrink-0 text-amber-500" />
              <span>{t("diff.lineEndingsOnly", "Only line endings (CRLF / LF) differ")}</span>
              {originalLineEnding && modifiedLineEnding && (
                <span className="rounded bg-amber-500/20 px-1 py-0.2 font-semibold">
                  {originalLineEnding} ➔ {modifiedLineEnding}
                </span>
              )}
            </span>
          )}
        </div>

        {/* Right: Diff Controls */}
        <div className="flex items-center gap-1 shrink-0">
          {/* Jump across changed files */}
          {diffList && diffList.length > 1 && (
            <div className="flex items-center rounded border border-border/60 bg-muted/40 p-0.5 mr-1">
              <button
                onClick={prevFile}
                disabled={!hasPrevFile}
                className={cn(
                  "rounded p-1 transition-colors",
                  hasPrevFile
                    ? "text-muted-foreground hover:bg-background hover:text-foreground"
                    : "text-muted-foreground/30 cursor-not-allowed",
                )}
                title={t("diff.prevFile", "Previous file")}
              >
                <ChevronLeft className="size-3.5" />
              </button>
              <span className="px-1.5 font-mono text-[11px] font-medium text-foreground/80 select-none">
                {currentIndex + 1}/{diffList.length}
              </span>
              <button
                onClick={nextFile}
                disabled={!hasNextFile}
                className={cn(
                  "rounded p-1 transition-colors",
                  hasNextFile
                    ? "text-muted-foreground hover:bg-background hover:text-foreground"
                    : "text-muted-foreground/30 cursor-not-allowed",
                )}
                title={t("diff.nextFile", "Next file")}
              >
                <ChevronRight className="size-3.5" />
              </button>
            </div>
          )}

          {/* Jump to Next/Prev diff */}
          <div className="flex items-center rounded border border-border/60 bg-muted/40 p-0.5">
            <button
              onClick={prevDiff}
              className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground transition-colors"
              title={t("diff.prevDiff", "Previous difference")}
            >
              <ArrowUp className="size-3.5" />
            </button>
            <button
              onClick={nextDiff}
              className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground transition-colors"
              title={t("diff.nextDiff", "Next difference")}
            >
              <ArrowDown className="size-3.5" />
            </button>
          </div>

          {/* Ignore Whitespace Toggle */}
          <button
            onClick={toggleIgnoreWhitespace}
            className={cn(
              "rounded p-1 transition-colors border",
              ignoreWhitespace
                ? "border-primary/60 bg-primary/10 text-primary"
                : "border-border/60 text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
            title={t("diff.ignoreWhitespace", "Ignore whitespace")}
            aria-label={t("diff.ignoreWhitespace", "Ignore whitespace")}
          >
            <Space className="size-3.5" />
          </button>

          {/* Word Wrap Toggle */}
          <button
            onClick={toggleWordWrap}
            className={cn(
              "rounded p-1 transition-colors border",
              wordWrap
                ? "border-primary/60 bg-primary/10 text-primary"
                : "border-border/60 text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
            title={t("diff.wordWrap", "Toggle word wrap")}
            aria-label={t("diff.wordWrap", "Toggle word wrap")}
          >
            <WrapText className="size-3.5" />
          </button>

          {/* View Mode Toggle: Side-by-side vs Unified */}
          <button
            type="button"
            onClick={toggleSideBySide}
            title={isSideBySide ? t("diff.unified", "Unified") : t("diff.sideBySide", "Side by Side")}
            aria-label={isSideBySide ? t("diff.unified", "Unified") : t("diff.sideBySide", "Side by Side")}
            className="rounded p-1 transition-colors border border-border/60 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
          >
            {isSideBySide ? (
              <Columns className="size-3.5" />
            ) : (
              <Square className="size-3.5" />
            )}
          </button>

          {/* Edit File in Code Editor Button */}
          {onEditFile && activeFileDiff && (
            <button
              type="button"
              onClick={() => onEditFile(activeFileDiff.path)}
              title={t("editor.editFile", "Edit File in Code Editor")}
              aria-label={t("editor.editFile", "Edit File in Code Editor")}
              className="rounded p-1 transition-colors border border-border/60 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
            >
              <FileCode2 className="size-3.5" />
            </button>
          )}

          {/* Stage / Unstage Quick Action (Only for working tree diffs) */}
          {!commitContext && (
            <button
              type="button"
              onClick={() => void toggleStage(activeFileDiff, !isStaged)}
              disabled={busyPath === activeFileDiff.path}
              title={isStaged ? t("actions.unstage", "Unstage") : t("actions.stage", "Stage")}
              aria-label={isStaged ? t("actions.unstage", "Unstage") : t("actions.stage", "Stage")}
              className={cn(
                "p-1 rounded transition-colors border border-border/60 bg-background hover:bg-accent cursor-pointer disabled:opacity-50",
                isStaged
                  ? "text-amber-500 hover:text-amber-400"
                  : "text-emerald-500 hover:text-emerald-400",
              )}
            >
              {busyPath === activeFileDiff.path ? (
                <Loader2 className="size-3.5 animate-spin text-primary" />
              ) : isStaged ? (
                <Minus className="size-3.5" />
              ) : (
                <Plus className="size-3.5" />
              )}
            </button>
          )}
        </div>
      </header>

      {/* Revision Subheaders (IntelliJ Style) */}
      {isSideBySide && (
        <div className="grid grid-cols-2 border-b border-border/40 bg-muted/10 px-3 py-1 font-mono text-[11px] text-muted-foreground">
          <div className="flex items-center justify-between border-r border-border/30 pr-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-semibold text-foreground/80">
                {baseLabel}
              </span>
              {activeFileDiff.status === "untracked" || activeFileDiff.status === "added" ? (
                <span className="text-[10px] italic text-muted-foreground/70">
                  ({t("diff.untrackedHint", "Newly created file")})
                </span>
              ) : null}
            </div>
            {originalLineEnding && (
              <span className="shrink-0 rounded px-1.5 py-0.2 text-[10px] font-semibold bg-muted/80 text-muted-foreground/90 border border-border/50">
                {originalLineEnding}
              </span>
            )}
          </div>
          <div className="flex items-center justify-between pl-3 pr-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-semibold text-foreground/80">
                {modifiedLabel}
              </span>
              {activeFileDiff.status === "deleted" ? (
                <span className="text-[10px] italic text-red-500/80">
                  ({t("diff.emptyDeleted", "File deleted")})
                </span>
              ) : null}
            </div>
            {modifiedLineEnding && (
              <span
                className={cn(
                  "shrink-0 rounded px-1.5 py-0.2 text-[10px] font-semibold border",
                  originalLineEnding && originalLineEnding !== modifiedLineEnding
                    ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30"
                    : "bg-muted/80 text-muted-foreground/90 border-border/50",
                )}
                title={
                  originalLineEnding && originalLineEnding !== modifiedLineEnding
                    ? `Line endings changed from ${originalLineEnding} to ${modifiedLineEnding}`
                    : undefined
                }
              >
                {modifiedLineEnding}
              </span>
            )}
          </div>
        </div>
      )}


      {/* Image Preview / Diff vs Binary File vs Monaco Diff Editor */}
      <div className="relative flex flex-1 min-h-0 w-full flex-col overflow-hidden">
        {isImageFile && (originalDataUrl || modifiedDataUrl) ? (
          <ImageDiffViewer
            originalDataUrl={originalDataUrl}
            modifiedDataUrl={modifiedDataUrl}
            originalSize={originalSize}
            modifiedSize={modifiedSize}
            isSideBySide={isSideBySide}
            baseLabel={baseLabel}
            modifiedLabel={modifiedLabel}
          />
        ) : isBinary ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
            <FileCode className="size-10 text-muted-foreground/50" />
            <span className="text-sm font-medium">
              {t("diff.binaryFile", "Binary file cannot be displayed")}
            </span>
            <span className="font-mono text-xs">{activeFileDiff.path}</span>
          </div>
        ) : null}

        {/* Monaco Diff Editor (Kept permanently mounted to prevent ContextKeyService disposal errors) */}
        <div
          className={cn(
            "relative flex-1 min-h-0 w-full overflow-hidden",
            ((isImageFile && (originalDataUrl || modifiedDataUrl)) || isBinary) && "hidden",
          )}
        >
          {contentLoading && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-background/60 backdrop-blur-[1px] text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin text-primary mr-2" />
              <span>{t("diff.loadingDiff", "Loading diff…")}</span>
            </div>
          )}
          <div ref={setEditorContainer} className="h-full w-full overflow-hidden" />
        </div>
      </div>
    </div>
  );
}



function DiffSkeleton() {
  return (
    <div className="flex h-full w-full flex-col p-4 space-y-4 animate-pulse">
      <div className="h-8 w-full rounded bg-muted/40" />
      <div className="grid grid-cols-2 gap-4 flex-1">
        <div className="h-full rounded bg-muted/20" />
        <div className="h-full rounded bg-muted/20" />
      </div>
    </div>
  );
}
