import { useEffect, useRef, useState, useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  ArrowDownLeft,
  RefreshCw,
  Loader2,
  Split,
  FileCode2,
  AlertCircle,
  CheckCircle2,
  X,
} from "lucide-react";
import { monaco } from "@/lib/monaco";
import * as ipc from "@/lib/ipc";
import { useThemeStore } from "@/app/theme";
import { useSftpStore } from "./store";
import { detectLanguage } from "@/features/editor/store";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";

interface SftpDiffViewerProps {
  localBase: string;
  relativePath: string;
  title?: string;
  onClose?: () => void;
  onFileSaved?: (path: string) => void;
}

export function SftpDiffViewer({
  localBase,
  relativePath,
  onClose,
  onFileSaved,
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
  const [isSideBySide, setIsSideBySide] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const originalModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const modifiedModelRef = useRef<monaco.editor.ITextModel | null>(null);

  const cleanRel = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");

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
      try {
        const localRes = await ipc.repos.readFileContent(localBase, cleanRel);
        localText = localRes.content;
      } catch {
        localText = "(Local file does not exist)";
      }

      // 2. Load remote content
      let remText = "";
      try {
        const remRes = await ipc.sftp.readRemoteFile(activeProfileId, remoteTarget);
        remText = remRes.content;
      } catch {
        remText = "(Remote file does not exist on server)";
      }

      setLocalContent(localText);
      setRemoteContent(remText);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [cleanRel, activeProfileId, activeProfile, localBase]);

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
    if (!containerRef.current || loading || error) return;

    monaco.editor.setTheme(isDark ? "vs-dark" : "vs");

    if (!diffEditorRef.current) {
      const editor = monaco.editor.createDiffEditor(containerRef.current, {
        readOnly: true,
        originalEditable: false,
        renderSideBySide: isSideBySide,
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
  }, [localContent, remoteContent, loading, error, isDark, isSideBySide, cleanRel]);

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

  const isSynced = !loading && !error && localContent === remoteContent;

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
        </div>

        {/* Right: Quick actions */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={actionBusy || isTransferring}
            onClick={handleUpload}
            title={t("sftp.upload", "Upload Local to Server")}
            className="flex items-center gap-1 px-2 py-0.5 rounded-md border border-primary/30 bg-primary/10 text-primary hover:bg-primary/20 text-xs font-medium cursor-pointer transition-all shadow-xs disabled:opacity-50"
          >
            <ArrowUpRight className="size-3" />
            <span className="hidden md:inline">Upload to Server</span>
          </button>

          <button
            type="button"
            disabled={actionBusy || isTransferring}
            onClick={handleDownload}
            title={t("sftp.download", "Download Remote to Local")}
            className="flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 text-xs font-medium cursor-pointer transition-all shadow-xs disabled:opacity-50"
          >
            <ArrowDownLeft className="size-3" />
            <span className="hidden md:inline">Download to Local</span>
          </button>

          <button
            type="button"
            onClick={() => setIsSideBySide((v) => !v)}
            title={isSideBySide ? "Inline Diff" : "Side-by-side Diff"}
            className={cn(
              "p-1 rounded-md border border-border bg-background hover:bg-accent text-muted-foreground hover:text-foreground transition-colors cursor-pointer",
              !isSideBySide && "bg-accent text-foreground font-semibold",
            )}
          >
            <Split className="size-3.5" />
          </button>

          <button
            type="button"
            disabled={loading || actionBusy}
            onClick={() => void loadDiffData()}
            title={t("actions.refresh", "Refresh Diff")}
            className="p-1 rounded-md border border-border bg-background hover:bg-accent text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:opacity-50"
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

      {/* Side Legend Indicator Header */}
      {!loading && !error && (
        <div className="flex items-center justify-between border-b border-border/40 bg-muted/10 px-3 py-0.5 text-[11px] font-mono text-muted-foreground shrink-0">
          <div className="flex items-center gap-1 text-blue-500">
            <span>◀ Local Workspace (Original)</span>
          </div>
          <div className="flex items-center gap-1 text-emerald-500">
            <span>Remote SFTP Server (Modified) ▶</span>
          </div>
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
        ) : (
          <div ref={containerRef} className="h-full w-full" />
        )}
      </div>
    </div>
  );
}
