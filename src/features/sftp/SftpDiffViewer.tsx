import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  ArrowDownLeft,
  RefreshCw,
  Loader2,
  Columns,
  Square,
  FileCode2,
  AlertCircle,
  CheckCircle2,
  Info,
  X,
  ChevronLeft,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  Space,
  WrapText,
  FileCode,
} from "lucide-react";
import { monaco } from "@/lib/monaco";
import * as ipc from "@/lib/ipc";
import { useThemeStore } from "@/app/theme";
import { useSettingsStore } from "@/app/settings";
import { useSftpStore } from "./store";
import { detectLanguage, useEditorStore } from "@/features/editor/store";
import { notify } from "@/lib/toast";
import { cn, formatBytes } from "@/lib/utils";
import { ImageDiffViewer } from "@/features/common/ImageDiffViewer";

interface SftpDiffViewerProps {
  localBase: string;
  relativePath: string;
  title?: string;
  onClose?: () => void;
  onFileSaved?: (path: string) => void;
  onEditFile?: (path: string, content?: string) => void;
}

export function SftpDiffViewer({
  localBase,
  relativePath,
  onClose,
  onFileSaved,
  onEditFile,
}: SftpDiffViewerProps) {
  const { t } = useTranslation();
  const themeMode = useThemeStore((s) => s.mode);
  const isDark =
    themeMode === "dark" ||
    (themeMode === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  const {
    activeProfileId,
    profiles,
    uploadSingle,
    downloadSingle,
    isTransferring,
  } = useSftpStore();
  const activeProfile = profiles.find((p) => p.id === activeProfileId);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localContent, setLocalContent] = useState<string>("");
  const [remoteContent, setRemoteContent] = useState<string>("");
  const [actionBusy, setActionBusy] = useState(false);

  // View preferences from centralized settings store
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

  const compareResults = useSftpStore((s) => s.compareResults);

  const cleanRel = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");

  const isImageFile = useMemo(() => {
    return Boolean(cleanRel && /\.(png|jpe?g|gif|webp|bmp|ico|svg|tiff?)$/i.test(cleanRel));
  }, [cleanRel]);

  const [localDataUrl, setLocalDataUrl] = useState<string | null>(null);
  const [remoteDataUrl, setRemoteDataUrl] = useState<string | null>(null);
  const [localSize, setLocalSize] = useState<number>(0);
  const [remoteSize, setRemoteSize] = useState<number>(0);
  const [isBinaryFile, setIsBinaryFile] = useState<boolean>(false);

  const diffFileList = useMemo(() => {
    const changed = compareResults
      .filter((r) => !r.is_dir && r.status !== "synced")
      .map((r) => r.relative_path.replace(/\\/g, "/").replace(/^\/+/, ""));
    if (cleanRel && !changed.includes(cleanRel)) {
      const allFiles = compareResults
        .filter((r) => !r.is_dir)
        .map((r) => r.relative_path.replace(/\\/g, "/").replace(/^\/+/, ""));
      if (allFiles.includes(cleanRel)) {
        return allFiles;
      }
    }
    return changed;
  }, [compareResults, cleanRel]);

  const currentIndex = useMemo(() => {
    return diffFileList.indexOf(cleanRel);
  }, [diffFileList, cleanRel]);

  const hasPrevFile = currentIndex > 0;
  const hasNextFile = currentIndex >= 0 && currentIndex < diffFileList.length - 1;

  const prevFile = () => {
    if (!hasPrevFile) return;
    const target = diffFileList[currentIndex - 1];
    useEditorStore.getState().openDiffTab(target);
  };

  const nextFile = () => {
    if (!hasNextFile) return;
    const target = diffFileList[currentIndex + 1];
    useEditorStore.getState().openDiffTab(target);
  };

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

  const handleEditFile = () => {
    if (onEditFile) {
      onEditFile(cleanRel, localContent);
    } else {
      useEditorStore.getState().closeTab(cleanRel, true);
      useEditorStore
        .getState()
        .openFile(cleanRel, localContent || undefined, false, false, undefined, undefined, false);
      useEditorStore.getState().setViewMode("explorer");
    }
  };

  const containerRef = useRef<HTMLDivElement | null>(null);
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const originalModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const modifiedModelRef = useRef<monaco.editor.ITextModel | null>(null);


  const loadDiffData = useCallback(async () => {
    if (!cleanRel || !activeProfileId || !activeProfile) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);

    try {
      const remPrefix = activeProfile.remote_path.replace(/\/+$/, "");
      const remoteTarget = `${remPrefix}/${cleanRel}`;

      // 1. Load local content
      let localText = "";
      let localData: string | null = null;
      let localSz = 0;
      let isBin = false;
      try {
        const localRes = await ipc.repos.readFileContent(localBase, cleanRel);
        localText = localRes.content;
        localData = localRes.data_url ?? null;
        localSz = localRes.size;
        if (localRes.is_binary) isBin = true;
      } catch {
        localText = "(Local file does not exist)";
      }

      // 2. Load remote content
      let remText = "";
      let remData: string | null = null;
      let remSz = 0;
      try {
        const remRes = await ipc.sftp.readRemoteFile(activeProfileId, remoteTarget);
        remText = remRes.content;
        remSz = remRes.size;
        if (remRes.is_binary) {
          isBin = true;
          if (isImageFile && remRes.content) {
            const ext = cleanRel.split(".").pop()?.toLowerCase() ?? "";
            const mimeMap: Record<string, string> = {
              png: "image/png",
              jpg: "image/jpeg",
              jpeg: "image/jpeg",
              gif: "image/gif",
              webp: "image/webp",
              svg: "image/svg+xml",
              ico: "image/x-icon",
              bmp: "image/bmp",
            };
            const mime = mimeMap[ext] || "image/png";
            remData = remRes.content.startsWith("data:")
              ? remRes.content
              : `data:${mime};base64,${remRes.content}`;
          }
        }
      } catch {
        remText = "(Remote file does not exist on server)";
      }

      setLocalContent(localText);
      setRemoteContent(remText);
      setLocalDataUrl(localData);
      setRemoteDataUrl(remData);
      setLocalSize(localSz);
      setRemoteSize(remSz);
      setIsBinaryFile(isBin);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [cleanRel, activeProfileId, activeProfile, localBase, isImageFile]);

  useEffect(() => {
    void loadDiffData();
  }, [loadDiffData]);

  // Handle uploading local to remote and refreshing diff
  const handleUpload = async () => {
    if (actionBusy || isTransferring) return;
    setActionBusy(true);
    try {
      await uploadSingle(localBase, cleanRel);
      onFileSaved?.(cleanRel);
      await loadDiffData();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setActionBusy(false);
    }
  };

  // Handle downloading remote to local and refreshing diff
  const handleDownload = async () => {
    if (actionBusy || isTransferring) return;
    setActionBusy(true);
    try {
      await downloadSingle(localBase, cleanRel);
      onFileSaved?.(cleanRel);
      await loadDiffData();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setActionBusy(false);
    }
  };

  // Setup / update Monaco Diff Editor
  useEffect(() => {
    if (!containerRef.current || loading || error || isImageFile || isBinaryFile) {
      originalModelRef.current?.dispose();
      modifiedModelRef.current?.dispose();
      originalModelRef.current = null;
      modifiedModelRef.current = null;
      return;
    }

    monaco.editor.setTheme(isDark ? "gitpilot-dark" : "vs");

    if (!diffEditorRef.current) {
      const editor = monaco.editor.createDiffEditor(containerRef.current, {
        readOnly: true,
        originalEditable: false,
        renderSideBySide: isSideBySide,
        ignoreTrimWhitespace: ignoreWhitespace,
        diffWordWrap: wordWrap ? "on" : "off",
        wordWrap: wordWrap ? "on" : "off",
        enableSplitViewResizing: true,
        fontSize: 12,
        fontFamily: "JetBrains Mono, Fira Code, Menlo, Monaco, Consolas, monospace",
        lineNumbers: "on",
        renderIndicators: true,
        minimap: { enabled: false },
        automaticLayout: true,
        scrollBeyondLastLine: false,
        scrollbar: {
          vertical: "visible",
          horizontal: "auto",
          verticalScrollbarSize: 10,
          horizontalScrollbarSize: 8,
          useShadows: false,
        },
      });
      diffEditorRef.current = editor;
    } else {
      diffEditorRef.current.updateOptions({
        renderSideBySide: isSideBySide,
        ignoreTrimWhitespace: ignoreWhitespace,
        diffWordWrap: wordWrap ? "on" : "off",
        wordWrap: wordWrap ? "on" : "off",
      });
    }

    const language = detectLanguage(cleanRel);
    const timestamp = Date.now();

    // Create fresh models with unique URI to prevent any collisions
    const origUri = monaco.Uri.parse(`sftp-diff-local://${cleanRel}?t=${timestamp}`);
    const modUri = monaco.Uri.parse(`sftp-diff-remote://${cleanRel}?t=${timestamp}`);

    const origModel = monaco.editor.createModel(localContent, language, origUri);
    const modModel = monaco.editor.createModel(remoteContent, language, modUri);

    originalModelRef.current?.dispose();
    modifiedModelRef.current?.dispose();
    originalModelRef.current = origModel;
    modifiedModelRef.current = modModel;

    diffEditorRef.current.setModel({
      original: origModel,
      modified: modModel,
    });

    // Auto-jump to first diff
    const jumpToFirstDiff = () => {
      const editor = diffEditorRef.current;
      if (!editor) return false;
      const lineChanges = editor.getLineChanges();
      if (!lineChanges || lineChanges.length === 0) return false;
      const firstChange = lineChanges[0];
      const startLine = firstChange.modifiedStartLineNumber || firstChange.originalStartLineNumber || 1;
      const modEditor = editor.getModifiedEditor();
      modEditor.revealLineInCenter(startLine);
      return true;
    };

    let didJump = jumpToFirstDiff();
    if (!didJump) {
      const disposable = diffEditorRef.current.onDidUpdateDiff(() => {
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
  }, [localContent, remoteContent, loading, error, isDark, isSideBySide, ignoreWhitespace, wordWrap, cleanRel, isImageFile, isBinaryFile]);

  // Cleanup Monaco models on unmount
  useEffect(() => {
    return () => {
      originalModelRef.current?.dispose();
      modifiedModelRef.current?.dispose();
      originalModelRef.current = null;
      modifiedModelRef.current = null;
      diffEditorRef.current?.dispose();
      diffEditorRef.current = null;
    };
  }, []);

  const isSynced =
    !loading &&
    !error &&
    (isImageFile
      ? Boolean(localDataUrl && remoteDataUrl && localDataUrl === remoteDataUrl)
      : isBinaryFile
        ? localSize === remoteSize
        : localContent === remoteContent);
  const isLineEndingsOnly =
    !loading &&
    !error &&
    localContent !== "" &&
    remoteContent !== "" &&
    localContent.replace(/\r\n/g, "\n") === remoteContent.replace(/\r\n/g, "\n") &&
    localContent !== remoteContent;

  const localLineEnding = useMemo(() => {
    if (!localContent) return null;
    return localContent.includes("\r\n") ? "CRLF" : localContent.includes("\n") ? "LF" : null;
  }, [localContent]);

  const remoteLineEnding = useMemo(() => {
    if (!remoteContent) return null;
    return remoteContent.includes("\r\n") ? "CRLF" : remoteContent.includes("\n") ? "LF" : null;
  }, [remoteContent]);

  return (
    <div className="flex h-full w-full flex-col bg-background overflow-hidden select-none">
      {/* Top Diff Action Toolbar */}
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border/80 bg-muted/20 px-3 text-xs">
        {/* Left: Path & Status badge */}
        <div className="flex items-center gap-2 font-mono text-xs min-w-0 truncate">
          <FileCode2 className="size-3.5 text-primary shrink-0" />
          <span className="font-semibold text-foreground truncate" title={cleanRel}>
            {cleanRel}
          </span>
          <span className="text-muted-foreground/60 text-[11px] hidden sm:inline">
            (Local ↔ Remote SFTP)
          </span>

          {isSynced ? (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/10 text-emerald-500 border border-emerald-500/20">
              <CheckCircle2 className="size-3" />
              <span>Synced</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/10 text-amber-500 border border-amber-500/20">
              <span>Modified</span>
            </span>
          )}

          {isLineEndingsOnly && (
            <span
              className="inline-flex items-center gap-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-amber-700 dark:text-amber-300 shrink-0"
              title={t(
                "sftp.lineEndingsDesc",
                "The text content is identical between local and server, but uses different line endings (CRLF vs LF)."
              )}
            >
              <Info className="size-3 shrink-0 text-amber-500" />
              <span>
                {t("sftp.lineEndingsOnly", "Only line endings differ")}
              </span>
              {localLineEnding && remoteLineEnding && (
                <span className="rounded bg-amber-500/20 px-1 py-0.2 font-semibold">
                  {localLineEnding} ➔ {remoteLineEnding}
                </span>
              )}
            </span>
          )}
        </div>

        {/* Right: Quick actions */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Jump across changed files */}
          {diffFileList.length > 1 && currentIndex >= 0 && (
            <div className="flex items-center rounded border border-border/60 bg-muted/40 p-0.5 mr-0.5">
              <button
                type="button"
                onClick={prevFile}
                disabled={!hasPrevFile}
                className={cn(
                  "rounded p-1 transition-colors",
                  hasPrevFile
                    ? "text-muted-foreground hover:bg-background hover:text-foreground cursor-pointer"
                    : "text-muted-foreground/30 cursor-not-allowed",
                )}
                title={t("diff.prevFile", "Previous file")}
              >
                <ChevronLeft className="size-3.5" />
              </button>
              <span className="px-1.5 font-mono text-[11px] font-medium text-foreground/80 select-none">
                {currentIndex + 1}/{diffFileList.length}
              </span>
              <button
                type="button"
                onClick={nextFile}
                disabled={!hasNextFile}
                className={cn(
                  "rounded p-1 transition-colors",
                  hasNextFile
                    ? "text-muted-foreground hover:bg-background hover:text-foreground cursor-pointer"
                    : "text-muted-foreground/30 cursor-not-allowed",
                )}
                title={t("diff.nextFile", "Next file")}
              >
                <ChevronRight className="size-3.5" />
              </button>
            </div>
          )}

          {/* Jump to Next/Prev diff and text formatting toggles (text files only) */}
          {!isImageFile && !isBinaryFile && (
            <>
              <div className="flex items-center rounded border border-border/60 bg-muted/40 p-0.5">
                <button
                  type="button"
                  onClick={prevDiff}
                  className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground transition-colors cursor-pointer"
                  title={t("diff.prevDiff", "Previous difference")}
                >
                  <ArrowUp className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={nextDiff}
                  className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground transition-colors cursor-pointer"
                  title={t("diff.nextDiff", "Next difference")}
                >
                  <ArrowDown className="size-3.5" />
                </button>
              </div>

              {/* Ignore Whitespace Toggle */}
              <button
                type="button"
                onClick={toggleIgnoreWhitespace}
                className={cn(
                  "rounded p-1 transition-colors border cursor-pointer",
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
                type="button"
                onClick={toggleWordWrap}
                className={cn(
                  "rounded p-1 transition-colors border cursor-pointer",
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
                title={isSideBySide ? t("diff.unified", "Inline Diff") : t("diff.sideBySide", "Side-by-side Diff")}
                className="rounded p-1 transition-colors border border-border/60 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
              >
                {isSideBySide ? (
                  <Columns className="size-3.5" />
                ) : (
                  <Square className="size-3.5" />
                )}
              </button>
            </>
          )}

          {/* Edit File in Code Editor (text files only) */}
          {!isImageFile && !isBinaryFile && (
            <button
              type="button"
              onClick={handleEditFile}
              title={t("editor.editFile", "Edit File in Code Editor")}
              aria-label={t("editor.editFile", "Edit File in Code Editor")}
              className="p-1 rounded transition-colors border border-border/60 bg-background hover:bg-accent text-primary cursor-pointer"
            >
              <FileCode2 className="size-3.5" />
            </button>
          )}

          {/* Upload to Server */}
          <button
            type="button"
            disabled={actionBusy || isTransferring}
            onClick={handleUpload}
            title={t("sftp.upload", "Upload Local to Server")}
            className="p-1 rounded transition-colors border border-border/60 bg-background hover:bg-accent text-primary cursor-pointer disabled:opacity-50"
          >
            <ArrowUpRight className="size-3.5" />
          </button>

          {/* Download to Local */}
          <button
            type="button"
            disabled={actionBusy || isTransferring}
            onClick={handleDownload}
            title={t("sftp.download", "Download Remote to Local")}
            className="p-1 rounded transition-colors border border-border/60 bg-background hover:bg-accent text-amber-500 cursor-pointer disabled:opacity-50"
          >
            <ArrowDownLeft className="size-3.5" />
          </button>

          <button
            type="button"
            disabled={loading || actionBusy}
            onClick={() => void loadDiffData()}
            title={t("actions.refresh", "Refresh Diff")}
            className="p-1 rounded transition-colors border border-border/60 bg-background hover:bg-accent text-muted-foreground hover:text-foreground cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3.5", (loading || actionBusy) && "animate-spin text-primary")} />
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Close Diff Tab"
              className="p-1 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Side Legend Subheader with Line Endings (IntelliJ/DiffPane Style) - only for text files */}
      {!loading && !error && !isImageFile && !isBinaryFile && (
        <div
          className={cn(
            "border-b border-border/40 bg-muted/10 px-3 py-1 font-mono text-[11px] text-muted-foreground shrink-0",
            isSideBySide ? "grid grid-cols-2" : "flex items-center justify-between",
          )}
        >
          {isSideBySide ? (
            <>
              <div className="flex items-center justify-between border-r border-border/30 pr-3">
                <div className="flex items-center gap-1.5 min-w-0 text-blue-500">
                  <span className="font-semibold text-foreground/80 truncate">
                    ◀ Local Workspace
                  </span>
                  <span className="text-[10px] text-muted-foreground/60 hidden sm:inline">(Original)</span>
                </div>
                {localLineEnding && (
                  <span className="shrink-0 rounded px-1.5 py-0.2 text-[10px] font-semibold bg-muted/80 text-muted-foreground/90 border border-border/50">
                    {localLineEnding}
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between pl-3 pr-1">
                <div className="flex items-center gap-1.5 min-w-0 text-emerald-500">
                  <span className="font-semibold text-foreground/80 truncate">
                    Remote SFTP Server ▶
                  </span>
                  <span className="text-[10px] text-muted-foreground/60 hidden sm:inline">(Modified)</span>
                </div>
                {remoteLineEnding && (
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.2 text-[10px] font-semibold border",
                      localLineEnding && localLineEnding !== remoteLineEnding
                        ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30"
                        : "bg-muted/80 text-muted-foreground/90 border-border/50",
                    )}
                    title={
                      localLineEnding && localLineEnding !== remoteLineEnding
                        ? `Line endings: Local (${localLineEnding}) vs Remote (${remoteLineEnding})`
                        : undefined
                    }
                  >
                    {remoteLineEnding}
                  </span>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-1.5 text-blue-500">
                <span className="font-semibold text-foreground/80 truncate">◀ Local Workspace</span>
                <span className="text-[10px] text-muted-foreground/60 hidden sm:inline">(Original)</span>
                {localLineEnding && (
                  <span className="rounded px-1.5 py-0.2 text-[10px] font-semibold bg-muted/80 text-muted-foreground/90 border border-border/50">
                    {localLineEnding}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-emerald-500">
                <span className="font-semibold text-foreground/80 truncate">Remote SFTP Server ▶</span>
                <span className="text-[10px] text-muted-foreground/60 hidden sm:inline">(Modified)</span>
                {remoteLineEnding && (
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.2 text-[10px] font-semibold border",
                      localLineEnding && localLineEnding !== remoteLineEnding
                        ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30"
                        : "bg-muted/80 text-muted-foreground/90 border-border/50",
                    )}
                  >
                    {remoteLineEnding}
                  </span>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Main Diff Area */}
      <div className="flex-1 min-h-0 relative">
        {loading ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-6 animate-spin text-primary opacity-80" />
            <p>Loading diff from SFTP server…</p>
          </div>
        ) : error ? (
          <div className="flex h-full w-full flex-col items-center justify-center p-8 text-center text-xs">
            <AlertCircle className="size-8 text-destructive mb-2 opacity-80" />
            <p className="font-semibold text-foreground mb-1">Failed to load diff</p>
            <p className="text-muted-foreground max-w-md font-mono text-[11px] mb-3">{error}</p>
            <button
              type="button"
              onClick={() => void loadDiffData()}
              className="flex items-center gap-1.5 px-3 py-1 rounded-md border border-border bg-background hover:bg-muted text-xs font-medium cursor-pointer"
            >
              <RefreshCw className="size-3.5" />
              <span>Retry</span>
            </button>
          </div>
        ) : isImageFile && (localDataUrl || remoteDataUrl) ? (
          <ImageDiffViewer
            originalDataUrl={localDataUrl}
            modifiedDataUrl={remoteDataUrl}
            originalSize={localSize}
            modifiedSize={remoteSize}
            baseLabel="Local Workspace"
            modifiedLabel="Remote SFTP Server"
          />
        ) : isBinaryFile ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
            <FileCode className="size-10 text-muted-foreground/50" />
            <span className="text-sm font-medium text-foreground">
              {t("diff.binaryFile", "Binary file cannot be displayed")}
            </span>
            <span className="font-mono text-xs text-muted-foreground">{cleanRel}</span>
            <div className="flex items-center gap-4 text-xs font-mono text-muted-foreground mt-2 bg-muted/30 px-3 py-1.5 rounded border border-border/50">
              <span>Local: {formatBytes(localSize)}</span>
              <span>•</span>
              <span>Remote: {formatBytes(remoteSize)}</span>
            </div>
          </div>
        ) : (
          <div ref={containerRef} className="h-full w-full" />
        )}
      </div>
    </div>
  );
}
