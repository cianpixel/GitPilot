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
import { monaco, scheduleAutoJumpToFirstDiff } from "@/lib/monaco";
import { setDiffEditorModel } from "@/lib/diffModels";
import * as ipc from "@/lib/ipc";
import { useIsDark } from "@/app/theme";
import { useSettingsStore } from "@/app/settings";
import { useSftpStore } from "./store";
import { useRepoStore } from "@/features/repos/store";
import { getSftpLocalEditorPath } from "./editorPaths";
import { detectLanguage, useEditorStore } from "@/features/editor/store";
import { notify } from "@/lib/toast";
import {
  cn,
  formatBytes,
  cleanRelPath,
  joinPath,
  isImagePath,
  detectLineEnding,
  isLineEndingsDiffOnly,
  toImageDataUrl,
} from "@/lib/utils";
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
  const isDark = useIsDark();

  const {
    activeProfileId,
    profiles,
    uploadSingle,
    downloadSingle,
    isTransferring,
  } = useSftpStore();
  const activeProfile = profiles.find((p) => p.id === activeProfileId);

  const [loading, setLoading] = useState(true);
  const loadGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const [error, setError] = useState<string | null>(null);
  const [localContent, setLocalContent] = useState<string>("");
  const [remoteContent, setRemoteContent] = useState<string>("");
  const [localExists, setLocalExists] = useState<boolean>(true);
  const [remoteExists, setRemoteExists] = useState<boolean>(true);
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

  const cleanRel = cleanRelPath(relativePath);

  const isImageFile = useMemo(() => {
    return isImagePath(cleanRel);
  }, [cleanRel]);

  const [localDataUrl, setLocalDataUrl] = useState<string | null>(null);
  const [remoteDataUrl, setRemoteDataUrl] = useState<string | null>(null);
  const [localSize, setLocalSize] = useState<number>(0);
  const [remoteSize, setRemoteSize] = useState<number>(0);
  const [isBinaryFile, setIsBinaryFile] = useState<boolean>(false);

  const diffFileList = useMemo(() => {
    const changed = compareResults
      .filter((r) => !r.is_dir && r.status !== "synced")
      .map((r) => cleanRelPath(r.relative_path));
    if (cleanRel && !changed.includes(cleanRel)) {
      const allFiles = compareResults
        .filter((r) => !r.is_dir)
        .map((r) => cleanRelPath(r.relative_path));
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
    useEditorStore.getState().openDiffTab(target, localBase);
  };

  const nextFile = () => {
    if (!hasNextFile) return;
    const target = diffFileList[currentIndex + 1];
    useEditorStore.getState().openDiffTab(target, localBase);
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
    if (!localExists) {
      notify.info(t("sftp.cannotEditMissingLocal", "Download the file from server first to edit locally."));
      return;
    }
    if (onEditFile) {
      onEditFile(cleanRel, localContent);
    } else {
      const repoState = useRepoStore.getState();
      const repoPath = repoState.repos.find((repo) => repo.id === repoState.activeRepoId)?.path ?? "";
      const editorPath = getSftpLocalEditorPath(repoPath, localBase, cleanRel);
      useEditorStore.getState().closeTab(`diff:${cleanRel}`, true);
      useEditorStore
        .getState()
        .openFile(editorPath, localContent || undefined, false, false, undefined, undefined, false);
      useEditorStore.getState().setViewMode("explorer");
    }
  };

  const containerRef = useRef<HTMLDivElement | null>(null);
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const originalModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const modifiedModelRef = useRef<monaco.editor.ITextModel | null>(null);


  const loadDiffData = useCallback(async () => {
    if (!mountedRef.current) return;
    const generation = ++loadGenerationRef.current;
    if (!cleanRel || !activeProfileId || !activeProfile) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);

    try {
      const remoteTarget = joinPath(activeProfile.remote_path, cleanRel);

      // 1. Load local content
      let localText = "";
      let localData: string | null = null;
      let localSz = 0;
      let isBin = false;
      let locExists = false;
      try {
        const localRes = await ipc.repos.readFileContent(localBase, cleanRel);
        if (!localRes.exists) {
          locExists = false;
          localText = "";
        } else {
          locExists = true;
          localText = localRes.content;
          localData = localRes.data_url ?? null;
          localSz = localRes.size;
          if (localRes.is_binary) isBin = true;
        }
      } catch (e) {
        console.warn("Failed to read local file:", e);
        locExists = false;
        localText = "";
      }

      // 2. Load remote content
      let remText = "";
      let remData: string | null = null;
      let remSz = 0;
      let remExists = false;
      try {
        const remRes = await ipc.sftp.readRemoteFile(activeProfileId, remoteTarget);
        remExists = true;
        remText = remRes.content;
        remSz = remRes.size;
        if (remRes.is_binary) {
          isBin = true;
          if (isImageFile && remRes.content) {
            remData = toImageDataUrl(remRes.content, cleanRel);
          }
        }
      } catch {
        remExists = false;
        remText = "";
      }

      if (generation !== loadGenerationRef.current) return;
      setLocalExists(locExists);
      setRemoteExists(remExists);
      setLocalContent(localText);
      setRemoteContent(remText);
      setLocalDataUrl(localData);
      setRemoteDataUrl(remData);
      setLocalSize(localSz);
      setRemoteSize(remSz);
      setIsBinaryFile(isBin);
    } catch (err: unknown) {
      if (generation === loadGenerationRef.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (generation === loadGenerationRef.current) setLoading(false);
    }
  }, [cleanRel, activeProfileId, activeProfile, localBase, isImageFile]);

  useEffect(() => {
    const generationRef = loadGenerationRef;
    mountedRef.current = true;
    void loadDiffData();
    return () => {
      mountedRef.current = false;
      generationRef.current++;
    };
  }, [loadDiffData]);

  // Handle uploading local to remote and refreshing diff
  const handleUpload = async () => {
    if (actionBusy || isTransferring) return;
    setActionBusy(true);
    try {
      if (!(await uploadSingle(localBase, cleanRel))) return;
      onFileSaved?.(cleanRel);
      await loadDiffData();
    } catch (e) {
      notify.error(e);
    } finally {
      setActionBusy(false);
    }
  };

  // Handle downloading remote to local and refreshing diff
  const handleDownload = async () => {
    if (actionBusy || isTransferring) return;
    setActionBusy(true);
    try {
      if (!(await downloadSingle(localBase, cleanRel))) return;
      onFileSaved?.(cleanRel);
      await loadDiffData();
    } catch (e) {
      notify.error(e);
    } finally {
      setActionBusy(false);
    }
  };

  // Setup / update Monaco Diff Editor
  useEffect(() => {
    if (!containerRef.current || loading || error || isImageFile || isBinaryFile) {
      if (diffEditorRef.current) setDiffEditorModel(diffEditorRef.current, null);
      originalModelRef.current?.dispose();
      modifiedModelRef.current?.dispose();
      originalModelRef.current = null;
      modifiedModelRef.current = null;
      if (diffEditorRef.current) {
        diffEditorRef.current.dispose();
        diffEditorRef.current = null;
      }
      return;
    }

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
    }

    const language = detectLanguage(cleanRel);
    const timestamp = Date.now();

    // Create fresh models with unique URI to prevent any collisions
    const origUri = monaco.Uri.parse(`sftp-diff-local://${cleanRel}?t=${timestamp}`);
    const modUri = monaco.Uri.parse(`sftp-diff-remote://${cleanRel}?t=${timestamp}`);

    const origModel = monaco.editor.createModel(localContent, language, origUri);
    const modModel = monaco.editor.createModel(remoteContent, language, modUri);

    const previousOriginal = originalModelRef.current;
    const previousModified = modifiedModelRef.current;
    originalModelRef.current = origModel;
    modifiedModelRef.current = modModel;

    setDiffEditorModel(diffEditorRef.current, {
      original: origModel,
      modified: modModel,
    });
    previousOriginal?.dispose();
    previousModified?.dispose();

    // Auto-jump to first diff
    return scheduleAutoJumpToFirstDiff(diffEditorRef.current);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- Initial options applied on creation; dynamic toggles managed below
  }, [cleanRel, localContent, remoteContent, loading, error, isImageFile, isBinaryFile]);

  // Separate dynamic options and theme update without recreating models or resetting scroll
  useEffect(() => {
    monaco.editor.setTheme(isDark ? "gitpilot-dark" : "vs");
    diffEditorRef.current?.updateOptions({
      renderSideBySide: isSideBySide,
      ignoreTrimWhitespace: ignoreWhitespace,
      diffWordWrap: wordWrap ? "on" : "off",
      wordWrap: wordWrap ? "on" : "off",
    });
  }, [isDark, isSideBySide, ignoreWhitespace, wordWrap]);

  // Cleanup Monaco models on unmount
  useEffect(() => {
    return () => {
      if (diffEditorRef.current) setDiffEditorModel(diffEditorRef.current, null);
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
    !loading && !error && isLineEndingsDiffOnly(localContent, remoteContent);

  const localLineEnding = useMemo(() => detectLineEnding(localContent), [localContent]);
  const remoteLineEnding = useMemo(() => detectLineEnding(remoteContent), [remoteContent]);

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
                    ◀ {t("sftp.localWorkspace", "Local Workspace")}
                  </span>
                  {!localExists ? (
                    <span className="text-[10px] text-amber-500 font-medium bg-amber-500/10 px-1.5 py-0.2 rounded border border-amber-500/30">
                      {t("sftp.fileNotOnLocal", "Not on Local")}
                    </span>
                  ) : (
                    <span className="text-[10px] text-muted-foreground/60 hidden sm:inline">({t("diff.original", "Original")})</span>
                  )}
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
                    {t("sftp.remoteServer", "Remote SFTP Server")} ▶
                  </span>
                  {!remoteExists ? (
                    <span className="text-[10px] text-purple-500 font-medium bg-purple-500/10 px-1.5 py-0.2 rounded border border-purple-500/30">
                      {t("sftp.fileNotOnRemote", "Not on Server")}
                    </span>
                  ) : (
                    <span className="text-[10px] text-muted-foreground/60 hidden sm:inline">({t("diff.modified", "Modified")})</span>
                  )}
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
                <span className="font-semibold text-foreground/80 truncate">◀ {t("sftp.localWorkspace", "Local Workspace")}</span>
                {!localExists ? (
                  <span className="text-[10px] text-amber-500 font-medium bg-amber-500/10 px-1.5 py-0.2 rounded border border-amber-500/30">
                    {t("sftp.fileNotOnLocal", "Not on Local")}
                  </span>
                ) : (
                  <span className="text-[10px] text-muted-foreground/60 hidden sm:inline">({t("diff.original", "Original")})</span>
                )}
                {localLineEnding && (
                  <span className="rounded px-1.5 py-0.2 text-[10px] font-semibold bg-muted/80 text-muted-foreground/90 border border-border/50">
                    {localLineEnding}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-emerald-500">
                <span className="font-semibold text-foreground/80 truncate">{t("sftp.remoteServer", "Remote SFTP Server")} ▶</span>
                {!remoteExists ? (
                  <span className="text-[10px] text-purple-500 font-medium bg-purple-500/10 px-1.5 py-0.2 rounded border border-purple-500/30">
                    {t("sftp.fileNotOnRemote", "Not on Server")}
                  </span>
                ) : (
                  <span className="text-[10px] text-muted-foreground/60 hidden sm:inline">({t("diff.modified", "Modified")})</span>
                )}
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
            <p>{t("sftp.loadingDiffFromServer", "Loading diff from SFTP server…")}</p>
          </div>
        ) : error ? (
          <div className="flex h-full w-full flex-col items-center justify-center p-8 text-center text-xs">
            <AlertCircle className="size-8 text-destructive mb-2 opacity-80" />
            <p className="font-semibold text-foreground mb-1">{t("sftp.failedToLoadDiff", "Failed to load diff")}</p>
            <p className="text-muted-foreground max-w-md font-mono text-[11px] mb-3">{error}</p>
            <button
              type="button"
              onClick={() => void loadDiffData()}
              className="flex items-center gap-1.5 px-3 py-1 rounded-md border border-border bg-background hover:bg-muted text-xs font-medium cursor-pointer"
            >
              <RefreshCw className="size-3.5" />
              <span>{t("common.retry", "Retry")}</span>
            </button>
          </div>
        ) : isImageFile && (localDataUrl || remoteDataUrl) ? (
          <ImageDiffViewer
            originalDataUrl={localDataUrl}
            modifiedDataUrl={remoteDataUrl}
            originalSize={localSize}
            modifiedSize={remoteSize}
            baseLabel={t("sftp.localWorkspace", "Local Workspace")}
            modifiedLabel={t("sftp.remoteServer", "Remote SFTP Server")}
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
