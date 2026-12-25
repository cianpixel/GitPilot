import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { monaco, scheduleAutoJumpToFirstDiff } from "@/lib/monaco";
import { bindDiffOverviewViewport } from "@/lib/diffOverviewViewport";
import { setDiffEditorModel } from "@/lib/diffModels";
import {
  Loader2,
  Plus,
  Minus,
  Info,
  Columns,
  Square,
  ArrowDown,
  Undo2,
  Redo2,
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
  AlertTriangle,
  Eye,
} from "lucide-react";
import * as ipc from "@/lib/ipc";
import {
  cn,
  pathsEqual,
  normalizePath,
  formatBytes,
  isImagePath,
  detectLineEnding,
  isLineEndingsDiffOnly,
} from "@/lib/utils";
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

function diffItemKey(item: ipc.FileDiff): string {
  return `${normalizePath(item.path)}:::${normalizePath(item.old_path)}:::${item.status}`;
}

/**
 * Merges a newly fetched diff list with the previous list in O(N):
 * - Reuses existing `FileDiff` object references when `path`, `old_path`, and `status` match.
 * - Returns the exact `prev` array reference if the list of entries is unchanged, preventing unnecessary React re-renders.
 */
function mergeDiffList(
  prev: ipc.FileDiff[] | null,
  next: ipc.FileDiff[],
): ipc.FileDiff[] {
  if (!prev || prev.length === 0) return next;
  const prevMap = new Map<string, ipc.FileDiff>();
  for (const p of prev) {
    prevMap.set(diffItemKey(p), p);
  }
  let allSame = prev.length === next.length;
  const merged = next.map((item, idx) => {
    const existing = prevMap.get(diffItemKey(item));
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

/**
 * Reverts a single diff hunk from original model back into modified model.
 * Handles pure addition, pure deletion, and replacement/modification.
 */
function applyHunkRevert(
  origModel: monaco.editor.ITextModel,
  modModel: monaco.editor.ITextModel,
  change: monaco.editor.ILineChange,
) {
  const oStart = change.originalStartLineNumber;
  const oEnd = change.originalEndLineNumber;
  const mStart = change.modifiedStartLineNumber;
  const mEnd = change.modifiedEndLineNumber;
  const modelEol = modModel.getEOL();

  // Case 1: Pure Addition (lines exist only in modified model) -> delete from modified
  if (oEnd === 0 && mEnd > 0) {
    const lineCount = modModel.getLineCount();
    let range: monaco.Range;
    if (mEnd < lineCount) {
      range = new monaco.Range(mStart, 1, mEnd + 1, 1);
    } else if (mStart > 1) {
      const prevLineMaxCol = modModel.getLineMaxColumn(mStart - 1);
      range = new monaco.Range(mStart - 1, prevLineMaxCol, mEnd, modModel.getLineMaxColumn(mEnd));
    } else {
      range = new monaco.Range(1, 1, mEnd, modModel.getLineMaxColumn(mEnd));
    }
    modModel.pushEditOperations([], [{ range, text: "" }], () => null);
    return;
  }

  // Extract original content lines
  const origLines: string[] = [];
  for (let l = oStart; l <= oEnd; l++) {
    origLines.push(origModel.getLineContent(l));
  }
  const origText = origLines.join(modelEol);

  // Case 2: Pure Deletion (lines existed in original, deleted in modified) -> restore into modified
  if (oEnd > 0 && mEnd === 0) {
    let range: monaco.Range;
    let textToInsert: string;
    if (mStart === 0) {
      range = new monaco.Range(1, 1, 1, 1);
      textToInsert = modModel.getValueLength() === 0 ? origText : origText + modelEol;
    } else {
      const maxCol = modModel.getLineMaxColumn(mStart);
      range = new monaco.Range(mStart, maxCol, mStart, maxCol);
      textToInsert = modelEol + origText;
    }
    modModel.pushEditOperations([], [{ range, text: textToInsert }], () => null);
    return;
  }

  // Case 3: Replacement / Modification (lines exist in both) -> replace with original lines
  if (oEnd > 0 && mEnd > 0) {
    const range = new monaco.Range(mStart, 1, mEnd, modModel.getLineMaxColumn(mEnd));
    modModel.pushEditOperations([], [{ range, text: origText }], () => null);
  }
}

/**
 * Builds a unified diff patch for a single hunk so Git can stage or unstage it.
 */
interface HunkHistoryEntry {
  filePath: string;
  contentBefore: string;
  contentAfter: string;
}

// Repository-level persistent Undo/Redo history for reverted diff hunks
const repoUndoStacks = new Map<string, HunkHistoryEntry[]>();
const repoRedoStacks = new Map<string, HunkHistoryEntry[]>();
const MAX_UNDO_ENTRIES = 50;

function pushRepoUndo(repoPath: string, entry: HunkHistoryEntry) {
  let stack = repoUndoStacks.get(repoPath);
  if (!stack) {
    stack = [];
    repoUndoStacks.set(repoPath, stack);
  }
  stack.push(entry);
  if (stack.length > MAX_UNDO_ENTRIES) {
    stack.shift();
  }
  repoRedoStacks.set(repoPath, []);
}

function popRepoUndo(repoPath: string): HunkHistoryEntry | undefined {
  const stack = repoUndoStacks.get(repoPath);
  return stack?.pop();
}

function pushRepoRedo(repoPath: string, entry: HunkHistoryEntry) {
  let stack = repoRedoStacks.get(repoPath);
  if (!stack) {
    stack = [];
    repoRedoStacks.set(repoPath, stack);
  }
  stack.push(entry);
  if (stack.length > MAX_UNDO_ENTRIES) {
    stack.shift();
  }
}

function popRepoRedo(repoPath: string): HunkHistoryEntry | undefined {
  const stack = repoRedoStacks.get(repoPath);
  return stack?.pop();
}
function buildHunkPatch(
  filePath: string,
  origModel: monaco.editor.ITextModel,
  modModel: monaco.editor.ITextModel,
  change: monaco.editor.ILineChange,
): string {
  const normPath = filePath.replace(/\\/g, "/");
  const oStart = change.originalStartLineNumber;
  const oEnd = change.originalEndLineNumber;
  const mStart = change.modifiedStartLineNumber;
  const mEnd = change.modifiedEndLineNumber;

  const oCount = oEnd === 0 ? 0 : oEnd - oStart + 1;
  const mCount = mEnd === 0 ? 0 : mEnd - mStart + 1;

  const lines: string[] = [
    `diff --git a/${normPath} b/${normPath}`,
    `--- a/${normPath}`,
    `+++ b/${normPath}`,
    `@@ -${oStart},${oCount} +${mStart},${mCount} @@`,
  ];

  if (oCount > 0) {
    for (let l = oStart; l <= oEnd; l++) {
      lines.push(`-${origModel.getLineContent(l)}`);
    }
  }

  if (mCount > 0) {
    for (let l = mStart; l <= mEnd; l++) {
      lines.push(`+${modModel.getLineContent(l)}`);
    }
  }

  return lines.join("\n") + "\n";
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
  isGitRepo?: boolean;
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
  isGitRepo = true,
  onEditFile,
}: Props) {
  const { t } = useTranslation();
  const isDark = useIsDark();
  const browseUninitialized = useSettingsStore((s) => s.browseUninitialized);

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

    if (!isGitRepo && !browseUninitialized) {
      pinnedDefaultPathRef.current = null;
      applyDiffList([]);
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
        if (currentFocus && isGitRepo) {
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
  }, [repoPath, refreshKey, effectiveTarget, isRepoReady, isGitRepo, browseUninitialized, commitContext, applyDiffList]);

  // Smart fallback when user clicks a file (`focusPath` changes) that belongs to the alternate target (staged vs unstaged)
  useEffect(() => {
    if (!repoPath || !isRepoReady || !isGitRepo || commitContext || !focusPath) return;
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
  }, [focusPath, repoPath, isRepoReady, isGitRepo, commitContext, effectiveTarget, applyDiffList]);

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
    // Avoid auto-reading/diffing the first file when opening an uninitialized repo or a repo with > 200 changes
    if (!commitContext && (!isGitRepo || diffList.length > 200)) {
      return null;
    }
    const first = diffList[0];
    pinnedDefaultPathRef.current = first.path;
    return first;
  }, [diffList, focusPath, commitContext, isGitRepo]);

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
  const [isTooLarge, setIsTooLarge] = useState<boolean>(false);
  const [forceLoadKey, setForceLoadKey] = useState<string | null>(null);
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
    isTooLarge: boolean;
  }>({
    original: "",
    modified: "",
    originalDataUrl: null,
    modifiedDataUrl: null,
    originalSize: 0,
    modifiedSize: 0,
    isBinary: false,
    isTooLarge: false,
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
        isTooLarge: false,
      };
      setOriginalContent("");
      setModifiedContent("");
      setOriginalDataUrl(null);
      setModifiedDataUrl(null);
      setOriginalSize(0);
      setModifiedSize(0);
      setIsBinary(false);
      setIsTooLarge(false);
      setContentLoading(false);
      return;
    }

    const forceFullLoad = forceLoadKey === activeFileKey;
    const isNewFile = loadedFileKeyRef.current !== activeFileKey;

    // Historical commit diffs are immutable — skip re-fetching on working tree refreshKey ticks
    if (!isNewFile && commitId !== null && !forceFullLoad) {
      return;
    }

    let cancelled = false;
    // Only show loading overlay when switching to a different file/target/commit, never on background refreshes
    if (isNewFile || forceFullLoad) {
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
      const rev =
        target === "index_vs_head"
          ? "index"
          : forceFullLoad
            ? "working_tree"
            : "diff_workdir";
      return ipc.repos.readFileContent(repoPath, activePath, rev);
    };

    Promise.all([fetchOriginal(), fetchModified()])
      .then(([orig, mod]) => {
        if (cancelled) return;
        const nextIsBinary = Boolean(orig.is_binary || mod.is_binary);
        const nextIsTooLarge = Boolean(
          !forceFullLoad && (orig.is_too_large || mod.is_too_large),
        );
        const nextOrigContent = nextIsBinary || nextIsTooLarge ? "" : orig.content;
        const nextModContent = nextIsBinary || nextIsTooLarge ? "" : mod.content;
        const nextOrigDataUrl = orig.data_url ?? null;
        const nextModDataUrl = mod.data_url ?? null;
        const nextOrigSize = orig.size;
        const nextModSize = mod.size;

        const prev = loadedContentRef.current;
        const isUnchanged =
          !isNewFile &&
          prev.isBinary === nextIsBinary &&
          prev.isTooLarge === nextIsTooLarge &&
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
          isTooLarge: nextIsTooLarge,
        };

        setIsBinary(nextIsBinary);
        setIsTooLarge(nextIsTooLarge);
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
    forceLoadKey,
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
  const overviewViewportCleanupRef = useRef<(() => void) | null>(null);
  const modelsRef = useRef<{
    original: monaco.editor.ITextModel | null;
    modified: monaco.editor.ITextModel | null;
  }>({ original: null, modified: null });
  const modelFileKeyRef = useRef<string | null>(null);
  const modelLangRef = useRef<string | null>(null);

  const jumpCleanupRef = useRef<(() => void) | null>(null);
  const isRevertingRef = useRef(false);
  const hunkWidgetsRef = useRef<monaco.editor.IGlyphMarginWidget[]>([]);
  const hoverDecorationsRef = useRef<{ orig: string[]; mod: string[] }>({ orig: [], mod: [] });
  const diffListenerRef = useRef<monaco.IDisposable | null>(null);

  const [canUndoHunk, setCanUndoHunk] = useState(() =>
    repoPath ? (repoUndoStacks.get(repoPath)?.length ?? 0) > 0 : false,
  );
  const [canRedoHunk, setCanRedoHunk] = useState(() =>
    repoPath ? (repoRedoStacks.get(repoPath)?.length ?? 0) > 0 : false,
  );

  // Sync canUndo/canRedo state when repoPath changes
  useEffect(() => {
    if (!repoPath) {
      setCanUndoHunk(false);
      setCanRedoHunk(false);
    } else {
      setCanUndoHunk((repoUndoStacks.get(repoPath)?.length ?? 0) > 0);
      setCanRedoHunk((repoRedoStacks.get(repoPath)?.length ?? 0) > 0);
    }
  }, [repoPath]);

  const canHunkActions = useMemo(() => {
    return (
      isGitRepo &&
      !commitContext &&
      activeStatus !== "deleted" &&
      activeStatus !== "untracked" &&
      !isBinary &&
      !isTooLarge &&
      !isImageFile &&
      Boolean(activePath && repoPath)
    );
  }, [isGitRepo, commitContext, activeStatus, isBinary, isTooLarge, isImageFile, activePath, repoPath]);

  const canHunkActionsRef = useRef(canHunkActions);
  useEffect(() => {
    canHunkActionsRef.current = canHunkActions;
  }, [canHunkActions]);

  const clearHoverDecorations = useCallback(() => {
    const editor = diffEditorRef.current;
    if (!editor) return;
    if (hoverDecorationsRef.current.orig.length > 0) {
      try {
        editor.getOriginalEditor().deltaDecorations(hoverDecorationsRef.current.orig, []);
      } catch {
        // ignore
      }
      hoverDecorationsRef.current.orig = [];
    }
    if (hoverDecorationsRef.current.mod.length > 0) {
      try {
        editor.getModifiedEditor().deltaDecorations(hoverDecorationsRef.current.mod, []);
      } catch {
        // ignore
      }
      hoverDecorationsRef.current.mod = [];
    }
  }, []);

  const removeAllWidgets = useCallback(() => {
    const modEditor = diffEditorRef.current?.getModifiedEditor();
    if (modEditor && hunkWidgetsRef.current.length > 0) {
      for (const w of hunkWidgetsRef.current) {
        try {
          modEditor.removeGlyphMarginWidget(w);
        } catch {
          // ignore
        }
      }
    }
    hunkWidgetsRef.current = [];
  }, []);

  const handleUndoHunk = useCallback(async () => {
    if (isRevertingRef.current || !repoPath) return;
    const entry = popRepoUndo(repoPath);
    if (!entry) return;

    pushRepoRedo(repoPath, entry);
    setCanUndoHunk((repoUndoStacks.get(repoPath)?.length ?? 0) > 0);
    setCanRedoHunk(true);

    isRevertingRef.current = true;
    try {
      await ipc.editor.saveFile(repoPath, entry.filePath, entry.contentBefore);

      // If active diff is currently viewing this file, update Monaco model in-place
      if (entry.filePath === activePath) {
        const modModel = modelsRef.current.modified;
        if (modModel && !modModel.isDisposed()) {
          modModel.setValue(entry.contentBefore);
        }
        loadedContentRef.current.modified = entry.contentBefore;
        setModifiedContent(entry.contentBefore);
      }

      // Re-focus the restored file and refresh Git status so it immediately re-appears in diffList
      onFocusPath?.(entry.filePath);
      onRefresh?.();

      notify.success(t("diff.blockRestored", "Restored code block"), {
        action: {
          label: t("diff.redo", "Redo"),
          onClick: () => {
            handleRedoHunkRef.current?.();
          },
        },
        duration: 8000,
      });
    } catch (err) {
      notify.error(err instanceof Error ? err.message : String(err));
    } finally {
      isRevertingRef.current = false;
    }
  }, [repoPath, activePath, t, onFocusPath, onRefresh]);

  const handleRedoHunk = useCallback(async () => {
    if (isRevertingRef.current || !repoPath) return;
    const entry = popRepoRedo(repoPath);
    if (!entry) return;

    pushRepoUndo(repoPath, entry);
    setCanUndoHunk(true);
    setCanRedoHunk((repoRedoStacks.get(repoPath)?.length ?? 0) > 0);

    isRevertingRef.current = true;
    try {
      await ipc.editor.saveFile(repoPath, entry.filePath, entry.contentAfter);

      // If active diff is currently viewing this file, update Monaco model in-place
      if (entry.filePath === activePath) {
        const modModel = modelsRef.current.modified;
        if (modModel && !modModel.isDisposed()) {
          modModel.setValue(entry.contentAfter);
        }
        loadedContentRef.current.modified = entry.contentAfter;
        setModifiedContent(entry.contentAfter);
      }

      // Re-focus the file and refresh Git status
      onFocusPath?.(entry.filePath);
      onRefresh?.();

      notify.success(t("diff.blockReverted", "Reverted code block"), {
        action: {
          label: t("diff.undo", "Undo"),
          onClick: () => {
            handleUndoHunkRef.current?.();
          },
        },
        duration: 8000,
      });
    } catch (err) {
      notify.error(err instanceof Error ? err.message : String(err));
    } finally {
      isRevertingRef.current = false;
    }
  }, [repoPath, activePath, t, onFocusPath, onRefresh]);

  const handleUndoHunkRef = useRef(handleUndoHunk);
  useEffect(() => {
    handleUndoHunkRef.current = handleUndoHunk;
  }, [handleUndoHunk]);

  const handleRedoHunkRef = useRef(handleRedoHunk);
  useEffect(() => {
    handleRedoHunkRef.current = handleRedoHunk;
  }, [handleRedoHunk]);

  const handleRevertHunk = useCallback(
    async (change: monaco.editor.ILineChange) => {
      if (isRevertingRef.current) return;
      const editor = diffEditorRef.current;
      const origModel = modelsRef.current.original;
      const modModel = modelsRef.current.modified;
      if (!editor || !origModel || !modModel || !repoPath || !activePath) return;

      const prevContent = modModel.getValue();
      isRevertingRef.current = true;
      try {
        applyHunkRevert(origModel, modModel, change);
        const newContent = modModel.getValue();

        if (prevContent === newContent) return;

        pushRepoUndo(repoPath, {
          filePath: activePath,
          contentBefore: prevContent,
          contentAfter: newContent,
        });
        setCanUndoHunk(true);
        setCanRedoHunk(false);

        await ipc.editor.saveFile(repoPath, activePath, newContent);

        loadedContentRef.current.modified = newContent;
        setModifiedContent(newContent);

        notify.success(t("diff.blockReverted", "Reverted code block"), {
          action: {
            label: t("diff.undo", "Undo"),
            onClick: () => {
              handleUndoHunkRef.current?.();
            },
          },
          duration: 8000,
        });
        onRefresh?.();
      } catch (err) {
        notify.error(err instanceof Error ? err.message : String(err));
      } finally {
        isRevertingRef.current = false;
      }
    },
    [repoPath, activePath, t, onRefresh],
  );

  const handleStageHunk = useCallback(
    async (change: monaco.editor.ILineChange) => {
      if (isRevertingRef.current) return;
      const editor = diffEditorRef.current;
      const origModel = modelsRef.current.original;
      const modModel = modelsRef.current.modified;
      if (!editor || !origModel || !modModel || !repoPath || !activePath) return;

      isRevertingRef.current = true;
      try {
        const patch = buildHunkPatch(activePath, origModel, modModel, change);
        const isUnstaging = target === "index_vs_head";
        await ipc.repos.stageHunk(repoPath, patch, isUnstaging);

        notify.success(
          isUnstaging
            ? t("diff.blockUnstaged", "Unstaged code block")
            : t("diff.blockStaged", "Staged code block"),
        );
        onRefresh?.();
      } catch (err) {
        notify.error(err instanceof Error ? err.message : String(err));
      } finally {
        isRevertingRef.current = false;
      }
    },
    [repoPath, activePath, target, t, onRefresh],
  );

  const syncHunkWidgets = useCallback(() => {
    const editor = diffEditorRef.current;
    if (!editor) return;

    removeAllWidgets();
    clearHoverDecorations();

    if (!canHunkActionsRef.current) return;

    const lineChanges = editor.getLineChanges();
    const origModel = modelsRef.current.original;
    const modModel = modelsRef.current.modified;
    if (!lineChanges || lineChanges.length === 0 || lineChanges.length > 150 || !origModel || !modModel) return;

    const modEditor = editor.getModifiedEditor();
    const origEditor = editor.getOriginalEditor();
    if (!modEditor || !origEditor) return;

    const modLineCount = modModel.getLineCount();
    const isUnstaging = target === "index_vs_head";
    const newWidgets: monaco.editor.IGlyphMarginWidget[] = [];

    lineChanges.forEach((change, idx) => {
      const targetLine = Math.min(
        Math.max(1, change.modifiedStartLineNumber > 0 ? change.modifiedStartLineNumber : 1),
        modLineCount,
      );

      const widgetId = `gitpilot-hunk-actions-${idx}-${change.modifiedStartLineNumber}-${change.modifiedEndLineNumber}`;

      const wrapperNode = document.createElement("div");
      wrapperNode.className = "gitpilot-hunk-wrapper";

      const pillNode = document.createElement("div");
      pillNode.className = "gitpilot-hunk-actions-pill";

      // Top button: Revert Block (Arrow Right)
      const revertBtn = document.createElement("button");
      revertBtn.type = "button";
      revertBtn.className = "gitpilot-hunk-action-btn";
      revertBtn.setAttribute("aria-label", t("diff.revertBlockTooltip", "Revert Block"));
      revertBtn.innerHTML = `
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="4" y1="12" x2="20" y2="12"></line>
          <polyline points="13 5 20 12 13 19"></polyline>
        </svg>
        <span class="gitpilot-hunk-tooltip">${t("diff.revertBlockTooltip", "Revert Block")}</span>
      `;

      // Bottom button: Stage Block (Plus) or Unstage Block (Minus)
      const stageBtn = document.createElement("button");
      stageBtn.type = "button";
      stageBtn.className = "gitpilot-hunk-action-btn";
      const stageTooltipText = isUnstaging
        ? t("diff.unstageBlockTooltip", "Unstage Block")
        : t("diff.stageBlockTooltip", "Stage Block");
      stageBtn.setAttribute("aria-label", stageTooltipText);
      stageBtn.innerHTML = isUnstaging
        ? `
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="4" y1="12" x2="20" y2="12"></line>
        </svg>
        <span class="gitpilot-hunk-tooltip">${stageTooltipText}</span>
      `
        : `
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="4" x2="12" y2="20"></line>
          <line x1="4" y1="12" x2="20" y2="12"></line>
        </svg>
        <span class="gitpilot-hunk-tooltip">${stageTooltipText}</span>
      `;

      const onMouseEnter = () => {
        const origDecs: monaco.editor.IModelDeltaDecoration[] = [];
        const modDecs: monaco.editor.IModelDeltaDecoration[] = [];

        if (change.originalEndLineNumber > 0 && !origModel.isDisposed()) {
          origDecs.push({
            range: new monaco.Range(
              change.originalStartLineNumber,
              1,
              change.originalEndLineNumber,
              origModel.getLineMaxColumn(change.originalEndLineNumber),
            ),
            options: {
              isWholeLine: true,
              className: "gitpilot-hunk-hover-highlight",
            },
          });
        }

        if (change.modifiedEndLineNumber > 0 && !modModel.isDisposed()) {
          modDecs.push({
            range: new monaco.Range(
              change.modifiedStartLineNumber,
              1,
              change.modifiedEndLineNumber,
              modModel.getLineMaxColumn(change.modifiedEndLineNumber),
            ),
            options: {
              isWholeLine: true,
              className: "gitpilot-hunk-hover-highlight",
            },
          });
        }

        clearHoverDecorations();
        hoverDecorationsRef.current = {
          orig: origEditor.deltaDecorations([], origDecs),
          mod: modEditor.deltaDecorations([], modDecs),
        };
      };

      pillNode.addEventListener("mouseenter", onMouseEnter);
      pillNode.addEventListener("mouseleave", () => clearHoverDecorations());

      revertBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        clearHoverDecorations();
        handleRevertHunk(change);
      });

      stageBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        clearHoverDecorations();
        handleStageHunk(change);
      });

      pillNode.appendChild(revertBtn);
      pillNode.appendChild(stageBtn);
      wrapperNode.appendChild(pillNode);

      const widget: monaco.editor.IGlyphMarginWidget = {
        getId: () => widgetId,
        getDomNode: () => wrapperNode,
        getPosition: () => ({
          lane: monaco.editor.GlyphMarginLane.Center,
          range: new monaco.Range(targetLine, 1, targetLine, 1),
          zIndex: 50,
        }),
      };

      try {
        modEditor.addGlyphMarginWidget(widget);
        newWidgets.push(widget);
      } catch {
        // ignore registration error if editor is being disposed
      }
    });

    hunkWidgetsRef.current = newWidgets;
  }, [removeAllWidgets, clearHoverDecorations, handleRevertHunk, handleStageHunk, target, t]);

  const syncHunkWidgetsRef = useRef(syncHunkWidgets);
  useEffect(() => {
    syncHunkWidgetsRef.current = syncHunkWidgets;
  }, [syncHunkWidgets]);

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

      const isFastMode = orig.length === 0 || orig.length + mod.length > 100_000;
      editor.updateOptions({
        diffAlgorithm: isFastMode ? "legacy" : "advanced",
        maxComputationTime: isFastMode ? 500 : 2000,
      });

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

      setDiffEditorModel(editor, {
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
      removeAllWidgets();
      clearHoverDecorations();
    },
    [removeAllWidgets, clearHoverDecorations],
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
          glyphMargin: true,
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
        overviewViewportCleanupRef.current = bindDiffOverviewViewport(editor, node);
        monaco.editor.setTheme(currentTheme);

        editor.getModifiedEditor().updateOptions({
          glyphMargin: true,
        });
        editor.getOriginalEditor().updateOptions({
          glyphMargin: false,
        });

        diffListenerRef.current?.dispose();
        diffListenerRef.current = editor.onDidUpdateDiff(() => {
          syncHunkWidgetsRef.current();
        });

        // Immediately attach current models
        updateModelsRef.current(
          contentRef.current.original,
          contentRef.current.modified,
          contentRef.current.lang,
          contentRef.current.fileKey,
        );
      } else {
        overviewViewportCleanupRef.current?.();
        overviewViewportCleanupRef.current = null;
        if (diffEditorRef.current) {
          diffListenerRef.current?.dispose();
          diffListenerRef.current = null;
          removeAllWidgets();
          clearHoverDecorations();
          setDiffEditorModel(diffEditorRef.current, null);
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
    [removeAllWidgets, clearHoverDecorations],
  );

  // Update Options & Theme dynamically
  useEffect(() => {
    const targetTheme = isDark ? "gitpilot-dark" : "vs";
    monaco.editor.setTheme(targetTheme);

    const editor = diffEditorRef.current;
    if (!editor) return;
    editor.getModifiedEditor().updateOptions({
      glyphMargin: true,
    });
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

  // Cleanup jump timers, listeners, and widgets on unmount
  useEffect(() => {
    return () => {
      jumpCleanupRef.current?.();
      diffListenerRef.current?.dispose();
      removeAllWidgets();
      clearHoverDecorations();
    };
  }, [removeAllWidgets, clearHoverDecorations]);


  // Resync hunk widgets when active file, content, or targets change
  useEffect(() => {
    const timer = setTimeout(() => {
      syncHunkWidgetsRef.current();
    }, 60);
    return () => clearTimeout(timer);
  }, [canHunkActions, activePath, target, originalContent, modifiedContent]);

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

  const isLineEndingsOnly = useMemo(
    () => isLineEndingsDiffOnly(originalContent, modifiedContent),
    [originalContent, modifiedContent],
  );

  if (!repoPath || loadingDiffList) {
    return <DiffSkeleton />;
  }

  if (!diffList || diffList.length === 0 || !activeFileDiff) {
    const hasAvailableFiles = Boolean(diffList && diffList.length > 0 && !activeFileDiff);
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground select-none">
        <FileCode className="size-9 opacity-40" />
        <div className="space-y-1">
          <span className="text-sm font-medium text-foreground/80 block">
            {hasAvailableFiles
              ? t("diff.selectFileToPreview", "Select a file from the left panel to preview")
              : t("diff.noDiff", "No changes to display")}
          </span>
          <span className="text-xs text-muted-foreground block">
            {hasAvailableFiles
              ? t("diff.filesAvailableHint", "{{count}} file(s) ready to inspect", {
                  count: diffList?.length ?? 0,
                })
              : t("diff.workingTreeClean", "Working directory is clean")}
          </span>
        </div>
        {hasAvailableFiles && diffList && diffList.length > 0 && (
          <button
            type="button"
            onClick={() => onFocusPath?.(diffList[0].path)}
            className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-secondary/80 hover:bg-secondary px-3.5 py-1.5 text-xs font-medium text-foreground transition-all shadow-xs border border-border/60 hover:border-border cursor-pointer"
          >
            <Eye className="size-3.5 text-primary" />
            <span>{t("diff.previewFirstFile", "Preview first file")}</span>
          </button>
        )}
        {canUndoHunk && (
          <div className="mt-2 flex flex-col items-center gap-1.5 animate-in fade-in zoom-in-95 duration-200">
            <button
              type="button"
              onClick={handleUndoHunk}
              className="inline-flex items-center gap-2 rounded-md bg-secondary/80 hover:bg-secondary px-3.5 py-1.5 text-xs font-medium text-foreground transition-all shadow-sm border border-border/60 hover:border-border cursor-pointer group"
            >
              <Undo2 className="size-3.5 text-muted-foreground group-hover:text-foreground transition-colors" />
              <span>{t("diff.undoLastRevert", "Undo last revert (restore code)")}</span>
            </button>
            <span className="text-[11px] text-muted-foreground/70">
              {t("diff.undoHint", "You recently reverted code in this repository")}
            </span>
          </div>
        )}
      </div>
    );
  }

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

          {/* Undo / Redo Hunk Revert */}
          {(canUndoHunk || canRedoHunk) && (
            <div className="flex items-center rounded border border-border/60 bg-muted/40 p-0.5 mr-1">
              <button
                type="button"
                onClick={handleUndoHunk}
                disabled={!canUndoHunk}
                className={cn(
                  "rounded p-1 transition-colors",
                  canUndoHunk
                    ? "text-muted-foreground hover:bg-background hover:text-foreground cursor-pointer"
                    : "text-muted-foreground/30 cursor-not-allowed",
                )}
                title={t("diff.undoHunkTooltip", "Undo block revert (Ctrl+Z)")}
              >
                <Undo2 className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRedoHunk}
                disabled={!canRedoHunk}
                className={cn(
                  "rounded p-1 transition-colors",
                  canRedoHunk
                    ? "text-muted-foreground hover:bg-background hover:text-foreground cursor-pointer"
                    : "text-muted-foreground/30 cursor-not-allowed",
                )}
                title={t("diff.redoHunkTooltip", "Redo block revert (Ctrl+Y)")}
              >
                <Redo2 className="size-3.5" />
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


      {/* Image Preview / Diff vs Binary File vs Large File Guard vs Monaco Diff Editor */}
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
        ) : isTooLarge ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground select-none">
            <div className="flex size-11 items-center justify-center rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-500">
              <AlertTriangle className="size-5" />
            </div>
            <div className="space-y-1 max-w-sm">
              <span className="text-sm font-semibold text-foreground block">
                {t("diff.fileTooLargeTitle", "File is large ({{size}})", {
                  size: formatBytes(Math.max(originalSize, modifiedSize)),
                })}
              </span>
              <span className="text-xs text-muted-foreground block leading-relaxed">
                {t(
                  "diff.fileTooLargeDesc",
                  "Auto-diffing was skipped to keep the interface responsive.",
                )}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground/70 block pt-0.5 truncate">
                {activeFileDiff.path}
              </span>
            </div>
            <div className="flex items-center gap-2 mt-1">
              <button
                type="button"
                onClick={() => setForceLoadKey(activeFileKey)}
                className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 transition-colors cursor-pointer shadow-xs"
              >
                <Eye className="size-3.5" />
                <span>{t("diff.loadDiffAnyway", "Load Diff Anyway")}</span>
              </button>
              {onEditFile && (
                <button
                  type="button"
                  onClick={() => onEditFile(activeFileDiff.path)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-secondary/70 hover:bg-secondary px-3 py-1.5 text-xs font-medium text-foreground transition-colors cursor-pointer"
                >
                  <FileCode2 className="size-3.5" />
                  <span>{t("editor.editFile", "Edit File in Code Editor")}</span>
                </button>
              )}
            </div>
          </div>
        ) : null}

        {/* Monaco Diff Editor (Kept permanently mounted to prevent ContextKeyService disposal errors) */}
        <div
          className={cn(
            "relative flex-1 min-h-0 w-full overflow-hidden",
            ((isImageFile && (originalDataUrl || modifiedDataUrl)) || isBinary || isTooLarge) &&
              "hidden",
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
