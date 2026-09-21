import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { monaco } from "@/lib/monaco";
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
import { cn } from "@/lib/utils";
import { notify } from "@/lib/toast";
import { useTranslation } from "react-i18next";
import { useThemeStore } from "@/app/theme";
import { useSettingsStore } from "@/app/settings";
import { ImageDiffViewer } from "@/features/common/ImageDiffViewer";

export function getLanguageFromPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "ts":
    case "tsx":
    case "mts":
    case "cts":
      return "typescript";
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return "javascript";
    case "rs":
      return "rust";
    case "php":
      return "php";
    case "py":
      return "python";
    case "json":
    case "jsonc":
      return "json";
    case "html":
    case "htm":
      return "html";
    case "css":
    case "scss":
    case "less":
      return "css";
    case "sql":
      return "sql";
    case "md":
    case "markdown":
      return "markdown";
    case "yaml":
    case "yml":
      return "yaml";
    case "toml":
      return "toml";
    case "xml":
    case "svg":
      return "xml";
    case "sh":
    case "bash":
    case "zsh":
      return "shell";
    case "go":
      return "go";
    case "c":
    case "h":
      return "c";
    case "cpp":
    case "hpp":
    case "cc":
      return "cpp";
    case "cs":
      return "csharp";
    case "java":
      return "java";
    case "kt":
    case "kts":
      return "kotlin";
    case "rb":
      return "ruby";
    case "swift":
      return "swift";
    case "dockerfile":
      return "dockerfile";
    default:
      return "plaintext";
  }
}

export interface CommitDiffContext {
  commitId: string;
  parentId: string | null;
  summary: string;
  files: ipc.FileDiff[];
  focusFile: string;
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
  const themeMode = useThemeStore((s) => s.mode);
  const isDark =
    themeMode === "dark" ||
    (themeMode === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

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

  useEffect(() => {
    if (!repoPath || !isRepoReady) {
      setDiffList(null);
      setLoadingDiffList(false);
      return;
    }
    if (commitContext) {
      setDiffList(commitContext.files);
      setLoadingDiffList(false);
      return;
    }
    let cancelled = false;
    setLoadingDiffList(true);
    ipc.repos
      .diff(repoPath, effectiveTarget)
      .then(async (d) => {
        if (cancelled) return;
        // If focusPath is specified, verify if it exists in current diff list
        if (focusPath && d.length > 0) {
          const focus = focusPath.replace(/\\/g, "/");
          const found = d.some((f) => {
            const newP = f.path.replace(/\\/g, "/");
            const oldP = (f.old_path ?? "").replace(/\\/g, "/");
            return newP === focus || oldP === focus;
          });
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
              const foundInAlt = altDiff.some((f) => {
                const newP = f.path.replace(/\\/g, "/");
                const oldP = (f.old_path ?? "").replace(/\\/g, "/");
                return newP === focus || oldP === focus;
              });
              if (foundInAlt) {
                setDiffList(altDiff);
                onTargetChange?.(alternateTarget);
                return;
              }
            } catch {
              // fallback ignore
            }
          }
        }
        setDiffList(d);
      })
      .catch((e) => !cancelled && notify.error(notify.humanize(notify.fromError(e))))
      .finally(() => !cancelled && setLoadingDiffList(false));
    return () => {
      cancelled = true;
    };
  }, [repoPath, refreshKey, effectiveTarget, isRepoReady, commitContext, focusPath, onTargetChange]);

  // Determine active file diff
  const activeFileDiff: ipc.FileDiff | null = useMemo(() => {
    if (!diffList || diffList.length === 0) return null;
    if (focusPath) {
      const focus = focusPath.replace(/\\/g, "/");
      return (
        diffList.find((f) => {
          const newPath = f.path.replace(/\\/g, "/");
          const oldPath = (f.old_path ?? "").replace(/\\/g, "/");
          return newPath === focus || oldPath === focus;
        }) ?? null
      );
    }
    return diffList[0];
  }, [diffList, focusPath]);

  // File navigation index
  const currentIndex = useMemo(() => {
    if (!diffList || !activeFileDiff) return -1;
    return diffList.findIndex((f) => {
      const activeP = (activeFileDiff.old_path ?? activeFileDiff.path).replace(/\\/g, "/");
      const itemP = (f.old_path ?? f.path).replace(/\\/g, "/");
      return activeP === itemP;
    });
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

  const isImageFile = useMemo(() => {
    if (!activeFileDiff) return false;
    const p = activeFileDiff.path.toLowerCase();
    return (
      p.endsWith(".png") ||
      p.endsWith(".jpg") ||
      p.endsWith(".jpeg") ||
      p.endsWith(".gif") ||
      p.endsWith(".webp") ||
      p.endsWith(".svg") ||
      p.endsWith(".ico") ||
      p.endsWith(".bmp") ||
      p.endsWith(".avif")
    );
  }, [activeFileDiff]);

  // Load content for active file
  useEffect(() => {
    if (!repoPath || !activeFileDiff) {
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

    let cancelled = false;
    setContentLoading(true);

    const fetchOriginal = async (): Promise<ipc.FileContent> => {
      if (
        activeFileDiff.status === "untracked" ||
        activeFileDiff.status === "added"
      ) {
        return { content: "", is_binary: false, size: 0, exists: false };
      }
      if (commitContext) {
        if (!commitContext.parentId) {
          return { content: "", is_binary: false, size: 0, exists: false };
        }
        return ipc.repos.readFileContent(
          repoPath,
          activeFileDiff.old_path ?? activeFileDiff.path,
          commitContext.parentId,
        );
      }
      const origRev = target === "working_tree_vs_index" ? "index" : "HEAD";
      return ipc.repos.readFileContent(
        repoPath,
        activeFileDiff.old_path ?? activeFileDiff.path,
        origRev,
      );
    };

    const fetchModified = async (): Promise<ipc.FileContent> => {
      if (activeFileDiff.status === "deleted") {
        return { content: "", is_binary: false, size: 0, exists: false };
      }
      if (commitContext) {
        return ipc.repos.readFileContent(
          repoPath,
          activeFileDiff.path,
          commitContext.commitId,
        );
      }
      const rev = target === "index_vs_head" ? "index" : undefined;
      return ipc.repos.readFileContent(repoPath, activeFileDiff.path, rev);
    };

    Promise.all([fetchOriginal(), fetchModified()])
      .then(([orig, mod]) => {
        if (cancelled) return;
        if (orig.is_binary || mod.is_binary) {
          setIsBinary(true);
          setOriginalContent("");
          setModifiedContent("");
        } else {
          setIsBinary(false);
          setOriginalContent(orig.content);
          setModifiedContent(mod.content);
        }
        setOriginalDataUrl(orig.data_url ?? null);
        setModifiedDataUrl(mod.data_url ?? null);
        setOriginalSize(orig.size);
        setModifiedSize(mod.size);
      })
      .catch((e) => {
        if (!cancelled) {
          notify.error(notify.humanize(notify.fromError(e)));
        }
      })
      .finally(() => {
        if (!cancelled) setContentLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [repoPath, activeFileDiff, target, refreshKey, commitContext]);

  const originalLineEnding = useMemo(() => {
    if (!originalContent) return null;
    return originalContent.includes("\r\n") ? "CRLF" : originalContent.includes("\n") ? "LF" : null;
  }, [originalContent]);

  const modifiedLineEnding = useMemo(() => {
    if (!modifiedContent) return null;
    return modifiedContent.includes("\r\n") ? "CRLF" : modifiedContent.includes("\n") ? "LF" : null;
  }, [modifiedContent]);

  // Stage / Unstage actions
  async function stage(file: ipc.FileDiff) {
    if (!repoPath) return;
    const path = file.old_path ?? file.path;
    setBusyPath(file.path);
    try {
      await ipc.repos.stage(repoPath, [path]);
      notify.success(`+ ${path}`);
      onTargetChange?.("index_vs_head");
      onRefresh?.();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusyPath(null);
    }
  }

  async function unstage(file: ipc.FileDiff) {
    if (!repoPath) return;
    const path = file.path;
    setBusyPath(file.path);
    try {
      await ipc.repos.unstage(repoPath, [path]);
      notify.success(`- ${path}`);
      onTargetChange?.("working_tree_vs_index");
      onRefresh?.();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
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
      })
      .catch(() => { });
  }

  const isStaged = target === "index_vs_head";

  const fileLang = useMemo(() => {
    if (!activeFileDiff) return "plaintext";
    return getLanguageFromPath(activeFileDiff.path);
  }, [activeFileDiff]);

  // Direct Native Monaco Diff Editor Ref & Lifecycle Management
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const modelsRef = useRef<{
    original: monaco.editor.ITextModel | null;
    modified: monaco.editor.ITextModel | null;
  }>({ original: null, modified: null });

  // Function to safely jump to first diff and focus cursor on target line
  const jumpToFirstDiff = useCallback(() => {
    const editor = diffEditorRef.current;
    if (!editor) return false;

    try {
      const changes = editor.getLineChanges();
      if (changes && changes.length > 0) {
        const firstChange = changes[0];
        const targetLine =
          firstChange.modifiedStartLineNumber > 0
            ? firstChange.modifiedStartLineNumber
            : firstChange.originalStartLineNumber > 0
              ? firstChange.originalStartLineNumber
              : 1;

        const modifiedEditor = editor.getModifiedEditor();
        const originalEditor = editor.getOriginalEditor();

        if (modifiedEditor) {
          modifiedEditor.revealLineInCenter(targetLine, monaco.editor.ScrollType.Smooth);
          modifiedEditor.setPosition({ lineNumber: targetLine, column: 1 });
          modifiedEditor.focus();
        }
        if (originalEditor && firstChange.originalStartLineNumber > 0) {
          originalEditor.revealLineInCenter(firstChange.originalStartLineNumber, monaco.editor.ScrollType.Smooth);
          originalEditor.setPosition({ lineNumber: firstChange.originalStartLineNumber, column: 1 });
        }
        editor.goToDiff("next");
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }, []);

  // Update Diff Models safely and navigate to first diff
  const updateModels = useCallback(
    (orig: string, mod: string, lang: string) => {
      const editor = diffEditorRef.current;
      if (!editor) return;

      const oldOriginal = modelsRef.current.original;
      const oldModified = modelsRef.current.modified;

      const newOriginal = monaco.editor.createModel(orig, lang);
      const newModified = monaco.editor.createModel(mod, lang);

      modelsRef.current = {
        original: newOriginal,
        modified: newModified,
      };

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

      // Auto-jump to first diff using event listener + retries
      let didJump = jumpToFirstDiff();
      if (!didJump) {
        const disposable = editor.onDidUpdateDiff(() => {
          if (!didJump) {
            didJump = jumpToFirstDiff();
            if (didJump) disposable.dispose();
          }
        });
        const t1 = setTimeout(() => {
          if (!didJump) {
            didJump = jumpToFirstDiff();
            if (didJump) disposable.dispose();
          }
        }, 80);
        const t2 = setTimeout(() => {
          if (!didJump) {
            didJump = jumpToFirstDiff();
            if (didJump) disposable.dispose();
          }
        }, 250);
        const t3 = setTimeout(() => {
          if (!didJump) {
            didJump = jumpToFirstDiff();
            if (didJump) disposable.dispose();
          }
        }, 500);

        return () => {
          disposable.dispose();
          clearTimeout(t1);
          clearTimeout(t2);
          clearTimeout(t3);
        };
      }
    },
    [jumpToFirstDiff],
  );

  const contentRef = useRef({ original: originalContent, modified: modifiedContent, lang: fileLang });
  useEffect(() => {
    contentRef.current = { original: originalContent, modified: modifiedContent, lang: fileLang };
  }, [originalContent, modifiedContent, fileLang]);

  // Callback ref to instantiate Monaco DiffEditor as soon as the container node is attached to the DOM
  const setEditorContainer = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) {
        if (diffEditorRef.current) return;

        const currentTheme =
          useThemeStore.getState().mode === "dark" ||
          (useThemeStore.getState().mode === "system" &&
            typeof window !== "undefined" &&
            window.matchMedia("(prefers-color-scheme: dark)").matches) ||
          (typeof document !== "undefined" &&
            document.documentElement.classList.contains("dark"))
            ? "gitpilot-dark"
            : "vs";

        const editor = monaco.editor.createDiffEditor(node, {
          readOnly: true,
          originalEditable: false,
          renderSideBySide: isSideBySide,
          ignoreTrimWhitespace: ignoreWhitespace,
          wordWrap: wordWrap ? "on" : "off",
          diffWordWrap: wordWrap ? "on" : "off",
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
        updateModels(contentRef.current.original, contentRef.current.modified, contentRef.current.lang);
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
          diffEditorRef.current.dispose();
          diffEditorRef.current = null;
        }
      }
    },
    [updateModels, isSideBySide, ignoreWhitespace, wordWrap],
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

  // Update Diff Models when content or language changes
  useEffect(() => {
    updateModels(originalContent, modifiedContent, fileLang);
  }, [originalContent, modifiedContent, fileLang, updateModels]);

  // Whenever user picks a file or focusPath changes, ensure first diff is jumped to & focused
  useEffect(() => {
    if (!activeFileDiff) return;
    const editor = diffEditorRef.current;
    if (!editor) return;

    let didJump = jumpToFirstDiff();
    if (!didJump) {
      const disposable = editor.onDidUpdateDiff(() => {
        if (!didJump) {
          didJump = jumpToFirstDiff();
          if (didJump) disposable.dispose();
        }
      });
      const t1 = setTimeout(() => {
        if (!didJump) {
          didJump = jumpToFirstDiff();
          if (didJump) disposable.dispose();
        }
      }, 100);
      const t2 = setTimeout(() => {
        if (!didJump) {
          didJump = jumpToFirstDiff();
          if (didJump) disposable.dispose();
        }
      }, 300);
      return () => {
        disposable.dispose();
        clearTimeout(t1);
        clearTimeout(t2);
      };
    }
  }, [focusPath, activeFileDiff?.path, originalContent, modifiedContent, jumpToFirstDiff]);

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

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "added":
        return {
          bg: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
          icon: isImageFile ? ImageIcon : FilePlus,
        };
      case "deleted":
        return {
          bg: "bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/30",
          icon: isImageFile ? ImageIcon : FileX,
        };
      case "modified":
        return {
          bg: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30",
          icon: isImageFile ? ImageIcon : FileCode,
        };
      case "renamed":
      case "copied":
        return {
          bg: "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30",
          icon: isImageFile ? ImageIcon : FileCode,
        };
      case "untracked":
      default:
        return {
          bg: "bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/30",
          icon: isImageFile ? ImageIcon : FileQuestion,
        };
    }
  };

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

  const isLineEndingsOnly =
    originalContent !== "" &&
    modifiedContent !== "" &&
    originalContent.replace(/\r\n/g, "\n") ===
    modifiedContent.replace(/\r\n/g, "\n") &&
    originalContent !== modifiedContent;

  const statusBadge = getStatusBadge(activeFileDiff.status);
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
              onClick={() => (isStaged ? unstage(activeFileDiff) : stage(activeFileDiff))}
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
                {commitContext
                  ? commitContext.parentId
                    ? `Base (${commitContext.parentId.slice(0, 7)})`
                    : "Root commit"
                  : target === "working_tree_vs_index"
                  ? t("diff.indexRev", "Staged (Index)")
                  : t("diff.baseRev", "Base (HEAD)")}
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
                {commitContext
                  ? `Commit (${commitContext.commitId.slice(0, 7)})`
                  : target === "index_vs_head"
                  ? t("diff.indexRev", "Staged (Index)")
                  : t("diff.workingTreeRev", "Working Tree")}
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
      {isImageFile && (originalDataUrl || modifiedDataUrl) ? (
        <ImageDiffViewer
          originalDataUrl={originalDataUrl}
          modifiedDataUrl={modifiedDataUrl}
          originalSize={originalSize}
          modifiedSize={modifiedSize}
          isSideBySide={isSideBySide}
          baseLabel={
            commitContext
              ? commitContext.parentId
                ? `Base (${commitContext.parentId.slice(0, 7)})`
                : "Root"
              : t("diff.baseRev", "Base (HEAD)")
          }
          modifiedLabel={
            commitContext
              ? `Commit (${commitContext.commitId.slice(0, 7)})`
              : t("diff.workingTreeRev", "Working Tree")
          }
        />
      ) : isBinary ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
          <FileCode className="size-10 text-muted-foreground/50" />
          <span className="text-sm font-medium">
            {t("diff.binaryFile", "Binary file cannot be displayed")}
          </span>
          <span className="font-mono text-xs">{activeFileDiff.path}</span>
        </div>
      ) : (
        /* Monaco Diff Editor (Kept permanently mounted to prevent ContextKeyService disposal errors) */
        <div className="relative flex-1 min-h-0 w-full overflow-hidden">
          {contentLoading && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-background/60 backdrop-blur-[1px] text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin text-primary mr-2" />
              <span>Loading diff…</span>
            </div>
          )}
          <div ref={setEditorContainer} className="h-full w-full overflow-hidden" />
        </div>
      )}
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
