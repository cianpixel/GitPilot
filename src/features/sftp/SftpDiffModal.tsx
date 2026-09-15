import { useEffect, useRef, useState, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { X, ArrowUpRight, ArrowDownLeft, RefreshCw, Loader2, Split } from "lucide-react";
import * as monaco from "monaco-editor";
import * as ipc from "@/lib/ipc";
import { useThemeStore } from "@/app/theme";
import { useSftpStore } from "./store";

interface SftpDiffModalProps {
  localBase: string;
  relativePath: string | null;
  isOpen: boolean;
  onClose: () => void;
}

export function SftpDiffModal({
  localBase,
  relativePath,
  isOpen,
  onClose,
}: SftpDiffModalProps) {
  const { t } = useTranslation();
  const themeMode = useThemeStore((s) => s.mode);
  const isDark =
    themeMode === "dark" ||
    (themeMode === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  const { activeProfileId, profiles, uploadSingle, downloadSingle } = useSftpStore();
  const activeProfile = profiles.find((p) => p.id === activeProfileId);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localContent, setLocalContent] = useState<string>("");
  const [remoteContent, setRemoteContent] = useState<string>("");
  const [isSideBySide, setIsSideBySide] = useState(true);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const originalModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const modifiedModelRef = useRef<monaco.editor.ITextModel | null>(null);

  const loadData = useCallback(async () => {
    if (!relativePath || !activeProfileId || !activeProfile) return;
    setLoading(true);
    setError(null);

    try {
      const cleanRel = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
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
        remText = "(Remote file does not exist)";
      }

      setLocalContent(localText);
      setRemoteContent(remText);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [relativePath, activeProfileId, activeProfile, localBase]);

  useEffect(() => {
    if (isOpen && relativePath) {
      loadData();
    }
  }, [isOpen, relativePath, loadData]);

  // Set up Monaco Diff Editor
  useEffect(() => {
    if (!containerRef.current || loading) return;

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
        theme: isDark ? "vs-dark" : "vs",
        scrollBeyondLastLine: false,
      });
      diffEditorRef.current = editor;
    } else {
      diffEditorRef.current.updateOptions({
        renderSideBySide: isSideBySide,
      });
    }

    const ext = relativePath ? relativePath.split(".").pop()?.toLowerCase() || "" : "";
    const langMap: Record<string, string> = {
      ts: "typescript",
      tsx: "typescript",
      js: "javascript",
      jsx: "javascript",
      json: "json",
      rs: "rust",
      py: "python",
      html: "html",
      css: "css",
      scss: "scss",
      sql: "sql",
      md: "markdown",
      yml: "yaml",
      yaml: "yaml",
      sh: "shell",
      bash: "shell",
      toml: "toml",
    };
    const language = langMap[ext] || "plaintext";

    const origModel = monaco.editor.createModel(localContent, language);
    const modModel = monaco.editor.createModel(remoteContent, language);

    originalModelRef.current?.dispose();
    modifiedModelRef.current?.dispose();
    originalModelRef.current = origModel;
    modifiedModelRef.current = modModel;

    diffEditorRef.current.setModel({
      original: origModel,
      modified: modModel,
    });

    return () => {
      // Keep editor for fast transitions or dispose on modal unmount
    };
  }, [localContent, remoteContent, loading, isDark, isSideBySide, relativePath]);

  useEffect(() => {
    return () => {
      originalModelRef.current?.dispose();
      modifiedModelRef.current?.dispose();
      diffEditorRef.current?.dispose();
      diffEditorRef.current = null;
    };
  }, []);

  if (!isOpen || !relativePath) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 animate-in fade-in duration-200">
      <div className="relative flex flex-col w-full h-[90vh] max-w-6xl rounded-xl border border-border bg-card shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border/60 px-4 py-3 bg-muted/30 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-mono text-xs font-semibold text-foreground truncate">
              {relativePath}
            </span>
            <div className="hidden sm:flex items-center gap-2 text-[11px] text-muted-foreground">
              <span className="px-2 py-0.5 rounded bg-blue-500/10 text-blue-500 font-medium">
                {t("sftp.localClient", "Local (Client)")}
              </span>
              <span>⟷</span>
              <span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-500 font-medium">
                {t("sftp.remoteServer", "Remote (Server)")}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setIsSideBySide((v) => !v)}
              title={isSideBySide ? "Inline Diff" : "Side-by-Side Diff"}
              className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
            >
              <Split className="size-4" />
            </button>
            <button
              onClick={loadData}
              title="Refresh Diff"
              className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
            >
              <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
            </button>

            {/* Quick Actions: Upload / Download */}
            <button
              onClick={async () => {
                await uploadSingle(localBase, relativePath);
                await loadData();
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-primary/10 text-primary hover:bg-primary/20 text-xs font-medium transition-colors cursor-pointer"
            >
              <ArrowUpRight className="size-3.5" />
              <span>{t("sftp.upload", "Upload to Server")}</span>
            </button>
            <button
              onClick={async () => {
                await downloadSingle(localBase, relativePath);
                await loadData();
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-500/10 text-amber-500 hover:bg-amber-500/20 text-xs font-medium transition-colors cursor-pointer"
            >
              <ArrowDownLeft className="size-3.5" />
              <span>{t("sftp.download", "Download to Local")}</span>
            </button>

            <button
              onClick={onClose}
              className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer ml-2"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {/* Diff Container */}
        <div className="flex-1 relative overflow-hidden bg-background">
          {loading && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/80">
              <Loader2 className="size-6 animate-spin text-primary" />
            </div>
          )}
          {error && (
            <div className="absolute inset-0 z-10 flex items-center justify-center p-6 text-destructive text-center">
              <p className="text-xs font-medium">{error}</p>
            </div>
          )}
          <div ref={containerRef} className="w-full h-full" />
        </div>
      </div>
    </div>
  );
}
