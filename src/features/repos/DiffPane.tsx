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
import { cn, formatBytes } from "@/lib/utils";
import { notify } from "@/lib/toast";
import { useTranslation } from "react-i18next";
import { useThemeStore } from "@/app/theme";
import { useSettingsStore } from "@/app/settings";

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
            ? "vs-dark"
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
    const targetTheme = isDark ? "vs-dark" : "vs";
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

interface ImageDiffViewerProps {
  originalDataUrl: string | null;
  modifiedDataUrl: string | null;
  originalSize: number;
  modifiedSize: number;
  isSideBySide: boolean;
  baseLabel: string;
  modifiedLabel: string;
}

function ImageDiffViewer({
  originalDataUrl,
  modifiedDataUrl,
  originalSize,
  modifiedSize,
  baseLabel,
  modifiedLabel,
}: ImageDiffViewerProps) {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState<number>(100);
  const [diffMode, setDiffMode] = useState<"side-by-side" | "swipe" | "onion">("side-by-side");
  const [swipePercent, setSwipePercent] = useState<number>(50);
  const [onionOpacity, setOnionOpacity] = useState<number>(50);

  const [origDim, setOrigDim] = useState<{ w: number; h: number } | null>(null);
  const [modDim, setModDim] = useState<{ w: number; h: number } | null>(null);

  const hasBoth = Boolean(originalDataUrl && modifiedDataUrl);

  const checkerboardStyle: React.CSSProperties = {
    backgroundImage: `
      linear-gradient(45deg, rgba(128,128,128,0.15) 25%, transparent 25%),
      linear-gradient(-45deg, rgba(128,128,128,0.15) 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.15) 75%),
      linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.15) 75%)
    `,
    backgroundSize: "16px 16px",
    backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full bg-background overflow-hidden">
      {/* Image diff toolbar */}
      <div className="flex items-center justify-between border-b border-border/50 bg-muted/20 px-3 py-1.5 text-xs">
        <div className="flex items-center gap-2">
          {hasBoth && (
            <div className="flex items-center rounded border border-border/60 bg-muted/40 p-0.5">
              <button
                onClick={() => setDiffMode("side-by-side")}
                className={cn(
                  "px-2 py-0.5 rounded text-[11px] font-medium transition-colors",
                  diffMode === "side-by-side"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                2-Up (Side-by-side)
              </button>
              <button
                onClick={() => setDiffMode("swipe")}
                className={cn(
                  "px-2 py-0.5 rounded text-[11px] font-medium transition-colors",
                  diffMode === "swipe"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Swipe
              </button>
              <button
                onClick={() => setDiffMode("onion")}
                className={cn(
                  "px-2 py-0.5 rounded text-[11px] font-medium transition-colors",
                  diffMode === "onion"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Onion Skin
              </button>
            </div>
          )}

          {/* Swipe / Onion Slider */}
          {hasBoth && diffMode === "swipe" && (
            <div className="flex items-center gap-2 pl-2">
              <span className="text-[10px] text-muted-foreground">Swipe:</span>
              <input
                type="range"
                min="0"
                max="100"
                value={swipePercent}
                onChange={(e) => setSwipePercent(Number(e.target.value))}
                className="w-24 h-1.5 accent-primary cursor-pointer"
              />
              <span className="font-mono text-[10px] text-muted-foreground">{swipePercent}%</span>
            </div>
          )}

          {hasBoth && diffMode === "onion" && (
            <div className="flex items-center gap-2 pl-2">
              <span className="text-[10px] text-muted-foreground">Opacity:</span>
              <input
                type="range"
                min="0"
                max="100"
                value={onionOpacity}
                onChange={(e) => setOnionOpacity(Number(e.target.value))}
                className="w-24 h-1.5 accent-primary cursor-pointer"
              />
              <span className="font-mono text-[10px] text-muted-foreground">{onionOpacity}%</span>
            </div>
          )}
        </div>

        {/* Zoom controls */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => setZoom((z) => Math.max(25, z - 25))}
            className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
            title={t("imageDiff.zoomOut", "Zoom out")}
            aria-label={t("imageDiff.zoomOut", "Zoom out")}
          >
            <Minus className="size-3.5" />
          </button>
          <span
            onClick={() => setZoom(100)}
            className="font-mono text-[11px] min-w-[40px] text-center cursor-pointer hover:text-primary transition-colors"
            title={t("imageDiff.resetZoom", "Click to reset zoom")}
          >
            {zoom}%
          </span>
          <button
            onClick={() => setZoom((z) => Math.min(400, z + 25))}
            className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
            title={t("imageDiff.zoomIn", "Zoom in")}
            aria-label={t("imageDiff.zoomIn", "Zoom in")}
          >
            <Plus className="size-3.5" />
          </button>
          <button
            onClick={() => setZoom(100)}
            className="px-1.5 py-0.5 text-[10px] font-medium rounded border border-border/50 text-muted-foreground hover:text-foreground transition-colors ml-1"
          >
            Fit / 100%
          </button>
        </div>
      </div>

      {/* Image Content View */}
      <div className="flex-1 min-h-0 overflow-auto p-4 flex items-center justify-center">
        {hasBoth && diffMode === "side-by-side" ? (
          <div className="grid grid-cols-2 gap-4 w-full h-full">
            {/* Left: Original */}
            <div className="flex flex-col items-center justify-center rounded-lg border border-border/60 bg-muted/10 p-3 relative overflow-hidden">
              <div className="absolute top-2 left-2 z-10 flex items-center gap-1.5 bg-background/80 backdrop-blur-xs px-2 py-0.5 rounded border border-border/60 text-[10px] font-mono">
                <span className="font-semibold text-foreground">{baseLabel}</span>
                {origDim && <span>{origDim.w}×{origDim.h}</span>}
                {originalSize > 0 && <span className="text-muted-foreground">({formatBytes(originalSize)})</span>}
              </div>
              <div
                style={checkerboardStyle}
                className="flex items-center justify-center p-4 rounded border border-border/40 overflow-hidden max-w-full max-h-full"
              >
                <img
                  src={originalDataUrl!}
                  alt="Original"
                  onLoad={(e) => {
                    const img = e.currentTarget;
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setOrigDim({ w: img.naturalWidth, h: img.naturalHeight });
                    } else if (img.clientWidth > 0 && img.clientHeight > 0) {
                      setOrigDim({ w: Math.round(img.clientWidth), h: Math.round(img.clientHeight) });
                    }
                  }}
                  style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                  className="max-h-[60vh] max-w-full min-w-[48px] min-h-[48px] object-contain transition-transform duration-150"
                />
              </div>
            </div>

            {/* Right: Modified */}
            <div className="flex flex-col items-center justify-center rounded-lg border border-border/60 bg-muted/10 p-3 relative overflow-hidden">
              <div className="absolute top-2 left-2 z-10 flex items-center gap-1.5 bg-background/80 backdrop-blur-xs px-2 py-0.5 rounded border border-border/60 text-[10px] font-mono">
                <span className="font-semibold text-foreground">{modifiedLabel}</span>
                {modDim && <span>{modDim.w}×{modDim.h}</span>}
                {modifiedSize > 0 && <span className="text-muted-foreground">({formatBytes(modifiedSize)})</span>}
              </div>
              <div
                style={checkerboardStyle}
                className="flex items-center justify-center p-4 rounded border border-border/40 overflow-hidden max-w-full max-h-full"
              >
                <img
                  src={modifiedDataUrl!}
                  alt="Modified"
                  onLoad={(e) => {
                    const img = e.currentTarget;
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setModDim({ w: img.naturalWidth, h: img.naturalHeight });
                    } else if (img.clientWidth > 0 && img.clientHeight > 0) {
                      setModDim({ w: Math.round(img.clientWidth), h: Math.round(img.clientHeight) });
                    }
                  }}
                  style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                  className="max-h-[60vh] max-w-full min-w-[48px] min-h-[48px] object-contain transition-transform duration-150"
                />
              </div>
            </div>
          </div>
        ) : hasBoth && diffMode === "swipe" ? (
          <div className="flex flex-col items-center justify-center relative w-full h-full">
            <div
              style={checkerboardStyle}
              className="relative rounded-lg border border-border/60 p-4 overflow-hidden flex items-center justify-center"
            >
              {/* Modified (Base Layer) */}
              <img
                src={modifiedDataUrl!}
                alt="Modified"
                style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                className="max-h-[70vh] max-w-full min-w-[48px] min-h-[48px] object-contain"
              />
              {/* Original (Clipped Overlay Layer) */}
              <div
                className="absolute inset-0 overflow-hidden pointer-events-none flex items-center justify-center"
                style={{ clipPath: `inset(0 ${100 - swipePercent}% 0 0)` }}
              >
                <img
                  src={originalDataUrl!}
                  alt="Original"
                  style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                  className="max-h-[70vh] max-w-full min-w-[48px] min-h-[48px] object-contain"
                />
              </div>
              {/* Vertical Swipe Divider Line */}
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-primary pointer-events-none shadow-md"
                style={{ left: `${swipePercent}%` }}
              />
            </div>
            <div className="mt-3 flex items-center gap-4 text-xs font-mono text-muted-foreground">
              <span>◀ {baseLabel} ({origDim ? `${origDim.w}×${origDim.h}` : ""})</span>
              <span>|</span>
              <span>{modifiedLabel} ({modDim ? `${modDim.w}×${modDim.h}` : ""}) ▶</span>
            </div>
          </div>
        ) : hasBoth && diffMode === "onion" ? (
          <div className="flex flex-col items-center justify-center relative w-full h-full">
            <div
              style={checkerboardStyle}
              className="relative rounded-lg border border-border/60 p-4 overflow-hidden flex items-center justify-center"
            >
              {/* Base original image */}
              <img
                src={originalDataUrl!}
                alt="Original"
                style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                className="max-h-[70vh] max-w-full min-w-[48px] min-h-[48px] object-contain"
              />
              {/* Overlay modified image with opacity */}
              <div className="absolute inset-0 flex items-center justify-center">
                <img
                  src={modifiedDataUrl!}
                  alt="Modified"
                  style={{
                    transform: `scale(${zoom / 100})`,
                    transformOrigin: "center center",
                    opacity: onionOpacity / 100,
                  }}
                  className="max-h-[70vh] max-w-full min-w-[48px] min-h-[48px] object-contain"
                />
              </div>
            </div>
            <div className="mt-3 flex items-center gap-3 text-xs font-mono text-muted-foreground">
              <span>{baseLabel} ({100 - onionOpacity}%)</span>
              <span>↔</span>
              <span>{modifiedLabel} ({onionOpacity}%)</span>
            </div>
          </div>
        ) : (
          /* Single Image View */
          <div className="flex flex-col items-center justify-center w-full h-full relative">
            <div
              style={checkerboardStyle}
              className="rounded-lg border border-border/60 p-4 overflow-hidden flex items-center justify-center max-w-full max-h-full"
            >
              <img
                src={modifiedDataUrl ?? originalDataUrl!}
                alt="Preview"
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (modifiedDataUrl) {
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setModDim({ w: img.naturalWidth, h: img.naturalHeight });
                    } else if (img.clientWidth > 0 && img.clientHeight > 0) {
                      setModDim({ w: Math.round(img.clientWidth), h: Math.round(img.clientHeight) });
                    }
                  } else {
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setOrigDim({ w: img.naturalWidth, h: img.naturalHeight });
                    } else if (img.clientWidth > 0 && img.clientHeight > 0) {
                      setOrigDim({ w: Math.round(img.clientWidth), h: Math.round(img.clientHeight) });
                    }
                  }
                }}
                style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                className="max-h-[70vh] max-w-full min-w-[48px] min-h-[48px] object-contain transition-transform duration-150"
              />
            </div>
            <div className="mt-3 flex items-center gap-3 text-xs font-mono text-muted-foreground bg-muted/40 px-3 py-1 rounded border border-border/40">
              {modDim || origDim ? (
                <span className="font-semibold text-foreground">
                  {(modDim ?? origDim)!.w} × {(modDim ?? origDim)!.h} px
                </span>
              ) : null}
              {modifiedSize > 0 || originalSize > 0 ? (
                <span>{formatBytes(modifiedSize || originalSize)}</span>
              ) : null}
            </div>
          </div>
        )}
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
