import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import {
  Save,
  GitCompare,
  FolderOpen,
  WrapText,
  Map as MapIcon,
  X,
  FileCode2,
  Loader2,
  Minus,
  Plus,
  Sparkles,
  UploadCloud,
  DownloadCloud,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { monaco } from "@/lib/monaco";
import * as ipc from "@/lib/ipc";
import {
  useEditorStore,
  detectLanguage,
  isImagePath,
  getEditorMonacoUri,
} from "@/features/editor/store";
import { useSftpStore } from "@/features/sftp/store";
import { useRepoStore } from "@/features/repos/store";
import { getSftpEditorTarget, getSftpLocalEditorPath, getSftpLocalBase } from "@/features/sftp/editorPaths";
import { SftpDiffViewer } from "@/features/sftp/SftpDiffViewer";
import { FileIcon } from "@/features/editor/fileIcons";
import { toggleSmartLineComment, toggleSmartBlockComment } from "./smartComment";
import { formatActiveDocument } from "./formatCode";
import { computeLineChanges, createGutterDecorations } from "./diffGutter";
import { revealPendingLocation } from "./pendingReveal";
import { useIsDark } from "@/app/theme";
import { useContextMenuAutoPosition } from "@/lib/useContextMenuAutoPosition";
import { notify } from "@/lib/toast";
import { confirmAction } from "@/lib/confirm";
import { cn, formatBytes } from "@/lib/utils";
import { cleanPath, cleanRelPath, pathsEqual } from "@/lib/path";

interface Props {
  repoPath: string;
  refreshKey?: number;
  onViewDiff?: (path: string) => void;
  onFileSaved?: (path: string) => void;
}

interface TabContextMenuState {
  x: number;
  y: number;
  path: string;
}

interface ImageViewerProps {
  dataUrl?: string;
  title: string;
  path: string;
  size?: number;
}

function ImageViewer({ dataUrl, title, size = 0 }: ImageViewerProps) {
  const [zoom, setZoom] = useState<number>(100);
  const [dim, setDim] = useState<{ w: number; h: number } | null>(null);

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
    <div className="flex h-full w-full flex-col bg-background/50 overflow-hidden select-none">
      {/* Image Toolbar */}
      <div className="flex h-8 shrink-0 items-center justify-between border-b bg-muted/20 px-3 text-xs">
        <div className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground truncate">
          <span className="text-foreground font-medium truncate">{title}</span>
          {dim && (
            <span className="text-[10px] bg-muted/60 px-1.5 py-0.5 rounded border border-border/40 text-foreground/80">
              {dim.w} × {dim.h} px
            </span>
          )}
          {size > 0 && (
            <span className="text-[10px] bg-muted/60 px-1.5 py-0.5 rounded border border-border/40">
              {formatBytes(size)}
            </span>
          )}
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => setZoom((z) => Math.max(25, z - 25))}
            className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors cursor-pointer"
            title="Zoom out"
          >
            <Minus className="size-3.5" />
          </button>
          <span
            onClick={() => setZoom(100)}
            className="font-mono text-[11px] min-w-[38px] text-center cursor-pointer hover:text-primary transition-colors"
            title="Click to reset zoom"
          >
            {zoom}%
          </span>
          <button
            onClick={() => setZoom((z) => Math.min(500, z + 25))}
            className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors cursor-pointer"
            title="Zoom in"
          >
            <Plus className="size-3.5" />
          </button>
          <button
            onClick={() => setZoom(100)}
            className="px-1.5 py-0.5 text-[10px] font-medium rounded border border-border/50 text-muted-foreground hover:text-foreground hover:bg-accent transition-colors ml-1 cursor-pointer"
          >
            100%
          </button>
        </div>
      </div>

      {/* Image Preview Container */}
      <div className="flex-1 min-h-0 overflow-auto p-6 flex items-center justify-center">
        {dataUrl ? (
          <div
            style={checkerboardStyle}
            className="p-4 rounded-lg border border-border/60 shadow-xs flex items-center justify-center max-w-full max-h-full overflow-hidden transition-all"
          >
            <img
              src={dataUrl}
              alt={title}
              onLoad={(e) => {
                const img = e.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  setDim({ w: img.naturalWidth, h: img.naturalHeight });
                } else if (img.clientWidth > 0 && img.clientHeight > 0) {
                  setDim({ w: Math.round(img.clientWidth), h: Math.round(img.clientHeight) });
                }
              }}
              style={{
                transform: `scale(${zoom / 100})`,
                transformOrigin: "center center",
              }}
              className="max-h-[65vh] max-w-[80vw] min-w-[64px] min-h-[64px] object-contain transition-transform duration-150 rounded"
            />
          </div>
        ) : (
          <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" />
            <span>Loading image…</span>
          </div>
        )}
      </div>
    </div>
  );
}

export function EditorPane({ repoPath, refreshKey, onViewDiff, onFileSaved }: Props) {
  const { t } = useTranslation();
  const isDark = useIsDark();

  const viewMode = useEditorStore((s) => s.viewMode);
  const isSftp = viewMode === "sftp";

  const openTabs = useEditorStore((s) => (isSftp ? s.remoteOpenTabs : s.openTabs));
  const activeTabPath = useEditorStore((s) => (isSftp ? s.activeRemoteTabPath : s.activeTabPath));

  const pendingRemoteUpdates = useSftpStore((s) => s.pendingRemoteTabUpdates);
  const setPendingRemoteTabUpdate = useSftpStore((s) => s.setPendingRemoteTabUpdate);
  const uploadSingle = useSftpStore((s) => s.uploadSingle);
  const downloadSingle = useSftpStore((s) => s.downloadSingle);
  const isTransferring = useSftpStore((s) => s.isTransferring);
  const activeTransfer = useSftpStore((s) => s.activeTransfer);
  const activeProfileId = useSftpStore((s) => s.activeProfileId);
  const sftpProfiles = useSftpStore((s) => s.profiles);
  const activeProfile = useMemo(
    () => sftpProfiles.find((p) => p.id === activeProfileId),
    [sftpProfiles, activeProfileId],
  );

  const effectiveLocalBase = useMemo(
    () => getSftpLocalBase(repoPath, activeProfile?.local_path),
    [repoPath, activeProfile?.local_path],
  );

  const {
    openFile,
    setActiveTab,
    closeTab,
    closeOtherTabs,
    closeAllTabs,
    updateDraft,
    markDirty,
    markSaved,
    setTabContent,
  } = useEditorStore();

  const activeTab = useMemo(
    () => openTabs.find((t) => pathsEqual(t.path, activeTabPath)) ?? null,
    [openTabs, activeTabPath],
  );

  const [wordWrap, setWordWrap] = useState(false);
  const [minimap, setMinimap] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cursorPos, setCursorPos] = useState({ line: 1, col: 1 });
  const [tabContextMenu, setTabContextMenu] = useState<TabContextMenuState | null>(null);
  const { menuRef: tabContextMenuRef, style: tabContextMenuStyle } = useContextMenuAutoPosition(tabContextMenu);

  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelsRef = useRef<Map<string, monaco.editor.ITextModel>>(new Map());
  const viewStatesRef = useRef<Map<string, monaco.editor.ICodeEditorViewState>>(new Map());

  const pendingReveal = useEditorStore((s) => s.pendingReveal);
  const clearPendingReveal = useEditorStore((s) => s.clearPendingReveal);

  const currentModelKeyRef = useRef<string | null>(null);
  const loadedPathsRef = useRef<Set<string>>(new Set());

  const tryExecutePendingReveal = useCallback(() => {
    const pr = useEditorStore.getState().pendingReveal;
    if (!pr) return;
    const editor = editorRef.current;
    if (!editor) return;

    const curPath = activeTabPathRef.current;
    if (!curPath || !pathsEqual(curPath, pr.path)) return;

    const tab = openTabsRef.current.find((item) => pathsEqual(item.path, curPath));
    if (!tab || tab.isImage || tab.isDiff) return;
    const isRemote = !!tab.isRemote || (isSftp && (tab.path.startsWith("/") || tab.path.startsWith("\\")));
    const modelKey = isRemote ? `remote:::${tab.path}` : `${cleanPath(repoPath)}:::${cleanRelPath(tab.path)}`;
    const expectedModel = modelsRef.current.get(modelKey);
    const contentReady = isRemote || loadedPathsRef.current.has(modelKey) || Boolean(tab.isDirty);
    if (revealPendingLocation(editor, expectedModel, pr, contentReady)) clearPendingReveal();
  }, [clearPendingReveal, isSftp, repoPath]);

  const tryExecutePendingRevealRef = useRef(tryExecutePendingReveal);
  tryExecutePendingRevealRef.current = tryExecutePendingReveal;

  useEffect(() => {
    if (!pendingReveal) return;
    tryExecutePendingReveal();
  }, [pendingReveal, activeTabPath, tryExecutePendingReveal]);
  const lastKnownDiskContentRef = useRef<Map<string, string>>(new Map());
  const gutterDecorationsRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const headContentCacheRef = useRef<Map<string, string | null>>(new Map());
  const gutterDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const promptingPathsRef = useRef<Set<string>>(new Set());
  const isSettingModelRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const openTabsRef = useRef(openTabs);
  openTabsRef.current = openTabs;

  const activeTabPathRef = useRef(activeTabPath);
  activeTabPathRef.current = activeTabPath;

  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const updateDraftRef = useRef(updateDraft);
  updateDraftRef.current = updateDraft;

  const markDirtyRef = useRef(markDirty);
  markDirtyRef.current = markDirty;

  const isSftpRef = useRef(isSftp);
  isSftpRef.current = isSftp;

  // Flush any pending debounced draft content into Zustand
  const flushDebouncedDraft = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const curPath = activeTabPathRef.current;
    const currentModel = editorRef.current?.getModel();
    if (curPath && currentModel && !currentModel.isDisposed()) {
      updateDraftRef.current?.(curPath, currentModel.getValue());
    }
  }, []);

  const getEditorTransferTarget = useCallback(async (path: string, source: "local" | "remote") => {
    let state = useSftpStore.getState();
    const repoId = useRepoStore.getState().repos.find((r) => pathsEqual(r.path, repoPath))?.id;
    let profile = state.profiles.find((p) => p.id === state.activeProfileId);
    if (!profile || (profile.repo_id && profile.repo_id !== repoId)) {
      await state.loadProfiles(repoId ?? null);
      state = useSftpStore.getState();
      profile = state.profiles.find((p) => p.id === state.activeProfileId);
    }
    if (!profile) {
      notify.error(t("sftp.noActiveProfile", "No active SFTP connection"));
      return null;
    }
    const target = getSftpEditorTarget(repoPath, profile, path, source);
    if (!target) {
      notify.error(t("sftp.fileOutsideMapping", "File is outside the profile's configured {{side}} directory: {{path}}", {
        side: source,
        path,
      }));
      return null;
    }
    return { ...target, profileId: profile.id, context: useEditorStore.getState().remoteContextKey };
  }, [repoPath, t]);

  // Save active file
  const handleSave = useCallback(async () => {
    const curPath = activeTabPathRef.current;
    const activeTab = activeTabRef.current;
    if (!activeTab || activeTab.isImage || activeTab.isDiff || saving || !curPath) return false;

    // Read directly from editor model if available for exact fresh content
    const model = editorRef.current?.getModel();
    const content =
      model && !model.isDisposed()
        ? model.getValue()
        : (activeTab.draftContent ?? "");

    setSaving(true);
    try {
      const isRemote = activeTab.isRemote ?? isSftp;

      if (isRemote) {
        const activeProfileId = useSftpStore.getState().activeProfileId;
        if (activeProfileId) {
          const context = useEditorStore.getState().remoteContextKey;
          const profile = useSftpStore.getState().profiles.find((p) => p.id === activeProfileId);
          await ipc.sftp.writeRemoteFile(activeProfileId, curPath, content);
          if (useSftpStore.getState().activeProfileId !== activeProfileId || useEditorStore.getState().remoteContextKey !== context) return true;
          markSaved(curPath, content);
          notify.success(t("editor.fileSaved", "Saved {{name}}", { name: activeTab.title }));
          const mapping = profile && getSftpEditorTarget(repoPath, profile, curPath, "remote");
          if (mapping) void useSftpStore.getState().handleRemoteFileSaved(curPath, content, mapping.localBase);
          onFileSaved?.(curPath);
          return true;
        }
        notify.error(t("sftp.noActiveProfile", "No active SFTP connection"));
        return false;
      }

      if (!repoPath) return false;
      await ipc.editor.saveFile(repoPath, curPath, content);
      const cleanRepo = cleanPath(repoPath);
      const cleanRel = cleanRelPath(curPath);
      lastKnownDiskContentRef.current.set(`${cleanRepo}:::${cleanRel}`, content);
      markSaved(curPath, content);
      notify.success(t("editor.fileSaved", "Saved {{name}}", { name: activeTab.title }));
      const sftpState = useSftpStore.getState();
      const profile = sftpState.profiles.find((p) => p.id === sftpState.activeProfileId);
      const mapping = profile && getSftpEditorTarget(repoPath, profile, curPath, "local");
      if (mapping) void sftpState.handleLocalFileSaved(mapping.relativePath, content, mapping.localBase);
      onFileSaved?.(curPath);
      return true;
    } catch (e) {
      notify.error(e);
      return false;
    } finally {
      setSaving(false);
    }
  }, [repoPath, isSftp, saving, markSaved, onFileSaved, t]);

  const handleUploadActiveFile = useCallback(async () => {
    if (!activeTab) return;
    const curPath = activeTab.path;
    const isRemote = activeTab.isRemote ?? isSftp;

    if (isRemote) {
      if (activeTab.isDirty) {
        await handleSave();
        return;
      }
      // If activeTab is not dirty and repoPath is available, upload corresponding local file to remote
      const target = await getEditorTransferTarget(curPath, "remote");
      if (target) {
        try {
          if (!(await uploadSingle(target.localBase, target.relativePath))) return;
          // Reload remote tab content from SFTP server
          const res = await ipc.sftp.readRemoteFile(target.profileId, target.remotePath);
          if (useEditorStore.getState().remoteContextKey !== target.context) return;
          setTabContent(
            curPath,
            res.content,
            res.is_binary,
            isImagePath(curPath),
            undefined,
            res.size,
          );
          markSaved(curPath, res.content);
          if (activeTabPathRef.current === curPath && editorRef.current) {
            const model = editorRef.current.getModel();
            if (model && model.getValue() !== res.content) {
              model.setValue(res.content);
            }
          }
          return;
        } catch (e) {
          notify.error(e);
          return;
        }
      }

      return;
    }

    if (!repoPath) return;
    if (activeTab.isDirty && !(await handleSave())) return;
    try {
      const target = await getEditorTransferTarget(curPath, "local");
      if (target) await uploadSingle(target.localBase, target.relativePath);
    } catch (e) {
      notify.error(e);
    }
  }, [repoPath, isSftp, activeTab, handleSave, uploadSingle, markSaved, setTabContent, getEditorTransferTarget]);

  const handleDownloadActiveFile = useCallback(async () => {
    if (!activeTab) return;
    const curPath = activeTab.path;
    const isRemote = activeTab.isRemote ?? isSftp;

    if (isRemote) {
      if (activeTab.isDirty) {
        const ok = await confirmAction({
          title: t("editor.reloadFromServer", "Reload from SFTP server"),
          description: t(
            "editor.reloadConfirmDesc",
            "File currently has unsaved changes. Reloading from server will discard local edits. Continue?",
          ),
          confirmText: t("common.reload", "Reload"),
          variant: "danger",
        });
        if (!ok) return;
      }

      try {
        const target = await getEditorTransferTarget(curPath, "remote");
        if (!target) return;
        if (!(await downloadSingle(target.localBase, target.relativePath))) return;

        const res = await ipc.sftp.readRemoteFile(target.profileId, target.remotePath);
        if (useEditorStore.getState().remoteContextKey !== target.context) return;
        setTabContent(
          curPath,
          res.content,
          res.is_binary,
          isImagePath(curPath),
          undefined,
          res.size,
        );
        markSaved(curPath, res.content);
        if (activeTabPathRef.current === curPath && editorRef.current) {
          const model = editorRef.current.getModel();
          if (model && model.getValue() !== res.content) {
            model.setValue(res.content);
          }
        }
      } catch (e) {
        notify.error(e);
      }
      return;
    }

    if (!repoPath) return;
    if (activeTab.isDirty) {
      const ok = await confirmAction({
        title: t("editor.downloadFromSftp", "Download active file from SFTP server"),
        description: t(
          "editor.downloadConfirmDesc",
          "File currently has unsaved changes. Downloading from server will overwrite local content. Continue?",
        ),
        confirmText: t("common.overwrite", "Overwrite"),
        variant: "danger",
      });
      if (!ok) return;
    }
    try {
      const cleanRel = cleanRelPath(curPath);
      const target = await getEditorTransferTarget(curPath, "local");
      if (!target) return;
      if (!(await downloadSingle(target.localBase, target.relativePath))) return;
      // Reload disk content into Monaco editor
      const res = await ipc.repos.readFileContent(target.localBase, target.relativePath);
      if (!pathsEqual(useEditorStore.getState().currentRepoPath, repoPath)) return;
      const cleanRepo = cleanPath(repoPath);
      const modelKey = `${cleanRepo}:::${cleanRel}`;
      lastKnownDiskContentRef.current.set(modelKey, res.content);
      setTabContent(
        curPath,
        res.content,
        res.is_binary,
        isImagePath(curPath),
        res.data_url ?? undefined,
        res.size,
      );
      markSaved(curPath, res.content);
      if (activeTabPathRef.current === curPath && editorRef.current) {
        const model = editorRef.current.getModel();
        if (model && model.getValue() !== res.content) {
          model.setValue(res.content);
        }
      }
    } catch (e) {
      notify.error(e);
    }
  }, [repoPath, isSftp, activeTab, downloadSingle, markSaved, setTabContent, getEditorTransferTarget, t]);

  // Keyboard shortcut Ctrl+S / Cmd+S at window level
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleSave]);

  // Flush debounced draft before unmount
  useEffect(() => {
    window.addEventListener("gitpilot:flush-editor-draft", flushDebouncedDraft);
    return () => {
      window.removeEventListener("gitpilot:flush-editor-draft", flushDebouncedDraft);
      flushDebouncedDraft();
    };
  }, [flushDebouncedDraft]);

  // Auto-scroll active tab into view in top tab bar
  useEffect(() => {
    if (activeTabPath) {
      let tabEl = tabRefs.current.get(activeTabPath);
      if (!tabEl) {
        for (const [p, el] of tabRefs.current.entries()) {
          if (pathsEqual(p, activeTabPath)) {
            tabEl = el;
            break;
          }
        }
      }
      if (tabEl) {
        tabEl.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
      }
    }
  }, [activeTabPath]);

  // Load content for active tab (initial open, repo switch, or external file change / rollback via refreshKey)
  useEffect(() => {
    if (!activeTabPath || !repoPath) return;

    const curRepo = repoPath;
    const curPath = activeTabPath;

    const currentTab = openTabsRef.current.find((t) => pathsEqual(t.path, curPath));

    const isRemote =
      !!currentTab?.isRemote ||
      isSftp ||
      curPath.startsWith("diff:") ||
      !curRepo;

    if (isRemote) {
      // Remote or Diff files are loaded directly from SFTP
      return;
    }

    void (async () => {
      try {
        const res = await ipc.repos.readFileContent(curRepo, curPath);
        const state = useEditorStore.getState();
        const isSameRepo = !state.currentRepoPath || pathsEqual(state.currentRepoPath, curRepo);

        if (isSameRepo && pathsEqual(state.activeTabPath, curPath)) {
          const cleanRepo = cleanPath(curRepo);
          const cleanRel = cleanRelPath(curPath);
          const modelKey = `${cleanRepo}:::${cleanRel}`;
          const isInitialLoad = !loadedPathsRef.current.has(modelKey);

          if (isInitialLoad) {
            loadedPathsRef.current.add(modelKey);
            lastKnownDiskContentRef.current.set(modelKey, res.content);
            setTabContent(
              curPath,
              res.content,
              res.is_binary,
              isImagePath(curPath),
              res.data_url ?? undefined,
              res.size,
            );

            // Sync Monaco model content if already instantiated
            const model = modelsRef.current.get(modelKey);
            if (model && !model.isDisposed()) {
              if (model.getValue() !== res.content) {
                isSettingModelRef.current = true;
                model.setValue(res.content);
                isSettingModelRef.current = false;
              }
            }
            tryExecutePendingRevealRef.current();
          } else {
            // Check if content on disk actually changed compared to the last known disk version
            const lastKnownDisk = lastKnownDiskContentRef.current.get(modelKey);
            if (lastKnownDisk !== undefined && res.content === lastKnownDisk) {
              // Disk content has NOT changed since the user last loaded/saved/chose "Giữ nguyên"
              return;
            }

            // A new change has occurred on disk! Record it so we don't ask repeatedly for this same version.
            lastKnownDiskContentRef.current.set(modelKey, res.content);

            const model = modelsRef.current.get(modelKey);
            const currentText =
              model && !model.isDisposed()
                ? model.getValue()
                : (currentTab?.draftContent ?? currentTab?.originalContent ?? "");

            if (res.content !== currentText) {
              if (!currentTab?.isDirty) {
                // Tab has no unsaved changes in editor -> auto reload silently & cleanly
                if (debounceTimerRef.current) {
                  clearTimeout(debounceTimerRef.current);
                  debounceTimerRef.current = null;
                }
                isSettingModelRef.current = true;
                try {
                  useEditorStore.getState().reloadTabWithContent(curPath, res.content);
                } finally {
                  isSettingModelRef.current = false;
                }
                return;
              }

              // Tab has unsaved dirty changes -> ask before overwriting
              if (promptingPathsRef.current.has(curPath)) return;
              promptingPathsRef.current.add(curPath);
              try {
                const confirmed = await confirmAction({
                  title: t("editor.fileChangedOnDiskTitle", "File Changed on Disk"),
                  description: t(
                    "editor.fileChangedOnDiskDesc",
                    "File '{{name}}' was modified externally or via a transfer operation. Do you want to reload the latest content into the open tab?",
                    { name: currentTab?.title || curPath },
                  ),
                  confirmText: t("editor.reloadContent", "Reload Content"),
                  cancelText: t("editor.keepCurrent", "Keep Current"),
                  variant: "default",
                });
                if (confirmed) {
                  if (debounceTimerRef.current) {
                    clearTimeout(debounceTimerRef.current);
                    debounceTimerRef.current = null;
                  }
                  isSettingModelRef.current = true;
                  try {
                    useEditorStore.getState().reloadTabWithContent(curPath, res.content);
                  } finally {
                    isSettingModelRef.current = false;
                  }
                  notify.success(
                    t("editor.reloadedContentSuccess", "Reloaded latest content for {{name}}", {
                      name: currentTab?.title || curPath,
                    }),
                  );
                }
              } finally {
                promptingPathsRef.current.delete(curPath);
              }
            }
          }
        }
      } catch {
        // File may be deleted externally
      }
    })();
  }, [
    activeTabPath,
    isSftp,
    repoPath,
    refreshKey,
    setTabContent,
    t,
  ]);

  // Prompt reload for remote tabs ONLY when activating that remote tab
  useEffect(() => {
    if (!isSftp || !activeTabPath) return;

    const pendingContent = pendingRemoteUpdates[activeTabPath];
    if (pendingContent === undefined) return;

    const currentTab = openTabs.find((t) => t.path === activeTabPath);
    if (!currentTab) return;

    // Clear pending update so we don't ask repeatedly
    setPendingRemoteTabUpdate(activeTabPath, null);

    void (async () => {
      const modelKey = `remote:::${activeTabPath}`;
      const model = modelsRef.current.get(modelKey);
      const currentText =
        model && !model.isDisposed()
          ? model.getValue()
          : (currentTab.draftContent ?? currentTab.originalContent ?? "");

      if (pendingContent !== currentText) {
        if (promptingPathsRef.current.has(activeTabPath)) return;
        promptingPathsRef.current.add(activeTabPath);
        try {
          const confirmed = await confirmAction({
            title: t("editor.fileChangedOnServerTitle", "File Changed on Server"),
            description: t(
              "editor.fileChangedOnServerDesc",
              "File '{{name}}' on the SFTP server was updated from local via an upload operation. Do you want to reload the latest content into the open tab?",
              { name: currentTab.title },
            ),
            confirmText: t("editor.reloadContent", "Reload Content"),
            cancelText: t("editor.keepCurrent", "Keep Current"),
            variant: "default",
          });

          if (confirmed) {
            if (debounceTimerRef.current) {
              clearTimeout(debounceTimerRef.current);
              debounceTimerRef.current = null;
            }
            isSettingModelRef.current = true;
            try {
              useEditorStore.getState().reloadTabWithContent(activeTabPath, pendingContent);
            } finally {
              isSettingModelRef.current = false;
            }
            notify.success(
              t("editor.reloadedContentSuccess", "Reloaded latest content for {{name}}", {
                name: currentTab.title,
              }),
            );
          }
        } finally {
          promptingPathsRef.current.delete(activeTabPath);
        }
      }
    })();
  }, [isSftp, activeTabPath, pendingRemoteUpdates, openTabs, setPendingRemoteTabUpdate, t]);

  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;

  // Compute and update Git Gutter / Change Lines in Monaco editor
  const updateGutterDecorations = useCallback(
    async (contentOverride?: string) => {
      const editor = editorRef.current;
      if (!editor || !gutterDecorationsRef.current) return;

      const curTab = activeTabRef.current;
      const curPath = activeTabPathRef.current;
      if (!curTab || curTab.isImage || curTab.isDiff || !curPath) {
        gutterDecorationsRef.current?.clear();
        return;
      }

      const model = editor.getModel();
      if (!model || model.isDisposed()) {
        gutterDecorationsRef.current?.clear();
        return;
      }

      const currentText = contentOverride ?? model.getValue();

      let baseText = "";

      if (isSftpRef.current) {
        // SFTP: Compare against originalContent loaded from server
        baseText = curTab.originalContent ?? "";
      } else if (repoPath) {
        // Local Git repo: Compare against HEAD revision
        const cleanRel = cleanRelPath(curPath);
        const cacheKey = `${cleanPath(repoPath)}:::${cleanRel}`;

        if (headContentCacheRef.current.has(cacheKey)) {
          baseText = headContentCacheRef.current.get(cacheKey) ?? "";
        } else {
          try {
            const res = await ipc.repos.readFileContent(repoPath, cleanRel, "HEAD");
            if (res.exists) {
              headContentCacheRef.current.set(cacheKey, res.content);
              baseText = res.content;
            } else {
              // Untracked or missing in HEAD -> all lines are added
              headContentCacheRef.current.set(cacheKey, null);
              baseText = "";
            }
          } catch {
            headContentCacheRef.current.set(cacheKey, null);
            baseText = "";
          }
        }
      } else {
        baseText = curTab.originalContent ?? "";
      }

      // Guard against race conditions if active tab changed while fetching
      if (activeTabPathRef.current !== curPath) return;

      const changes = computeLineChanges(baseText, currentText);
      const decs = createGutterDecorations(changes, monaco);
      gutterDecorationsRef.current.set(decs);
    },
    [repoPath],
  );

  // Sync Active Tab model into Monaco Editor
  const syncActiveModel = useCallback(
    (targetPath: string | null) => {
      const editor = editorRef.current;
      if (!editor) return;

      if (!targetPath) {
        editor.setModel(null);
        return;
      }

      const tab = openTabsRef.current.find((t) => pathsEqual(t.path, targetPath));
      if (!tab || tab.isImage || tab.isDiff) {
        editor.setModel(null);
        return;
      }

      const isRemote =
        !!tab.isRemote || (isSftp && (tab.path.startsWith("/") || tab.path.startsWith("\\")));
      const cleanRepo = cleanPath(repoPath);
      const cleanPathRel = cleanRelPath(tab.path);
      const modelKey = isRemote ? `remote:::${tab.path}` : `${cleanRepo}:::${cleanPathRel}`;

      let model = modelsRef.current.get(modelKey);

      if (!model || model.isDisposed()) {
        const uri = getEditorMonacoUri(tab.path, repoPath, isRemote);
        const existingUriModel = monaco.editor.getModel(uri);
        if (existingUriModel && !existingUriModel.isDisposed()) {
          model = existingUriModel;
          const currentVal = model.getValue();
          const draftVal = tab.draftContent ?? "";
          if (currentVal !== draftVal) {
            isSettingModelRef.current = true;
            model.setValue(draftVal);
            isSettingModelRef.current = false;
          }
        } else {
          const lang = tab.language || detectLanguage(tab.path);
          model = monaco.editor.createModel(tab.draftContent ?? "", lang, uri);
        }
        modelsRef.current.set(modelKey, model);
      } else {
        const draftVal = tab.draftContent ?? "";
        if (model.getValue() !== draftVal && !tab.isDirty) {
          isSettingModelRef.current = true;
          model.setValue(draftVal);
          isSettingModelRef.current = false;
        }
      }

      if (editor.getModel() !== model) {
        // Save view state (cursor position, scroll offsets, folding) of previous tab
        if (currentModelKeyRef.current && editor.getModel()) {
          const currentViewState = editor.saveViewState();
          if (currentViewState) {
            viewStatesRef.current.set(currentModelKeyRef.current, currentViewState);
          }
        }

        isSettingModelRef.current = true;
        editor.setModel(model);
        isSettingModelRef.current = false;
        currentModelKeyRef.current = modelKey;

        // Restore saved view state for target tab
        const savedViewState = viewStatesRef.current.get(modelKey);
        if (savedViewState) {
          editor.restoreViewState(savedViewState);
        }
      }
      // Retry after content updates too, not only when attaching a different model.
      tryExecutePendingRevealRef.current();
      if (document.activeElement?.closest("[data-editor-pane]")) {
        editor.focus();
      }

      void updateGutterDecorations();
    },
    [repoPath, isSftp, updateGutterDecorations],
  );

  // Instantiate or attach Monaco Editor (Stable container mount)
  const setEditorContainer = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) {
        if (editorRef.current) return;

        const editor = monaco.editor.create(node, {
          automaticLayout: true,
          readOnly: false,
          wordWrap: "off",
          fontSize: 12,
          fontFamily:
            "JetBrains Mono, Fira Code, Menlo, Monaco, Consolas, monospace",
          fontLigatures: true,
          lineNumbers: "on",
          lineDecorationsWidth: 10,
          renderWhitespace: "selection",
          scrollbar: {
            vertical: "visible",
            horizontal: "auto",
            verticalScrollbarSize: 10,
            horizontalScrollbarSize: 8,
            useShadows: false,
          },
          scrollBeyondLastLine: false,
          minimap: { enabled: false },
          tabSize: 2,
          smoothScrolling: true,
          cursorBlinking: "smooth",
          cursorSmoothCaretAnimation: "on",
          // Large file performance optimizations
          maxTokenizationLineLength: 20000,
          stopRenderingLineAfter: 10000,
        });

        // Add Save shortcut within Monaco
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
          void handleSaveRef.current?.();
        });

        // Add Format Document shortcut (Shift + Alt + F) & Context Menu Action
        editor.addAction({
          id: "gitpilot.formatDocument",
          label: "Format Document",
          keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
          contextMenuGroupId: "1_modification",
          contextMenuOrder: 1.5,
          run: (ed) => {
            void formatActiveDocument(ed);
          },
        });

        // Add Smart Line Comment shortcut (Ctrl + /) & Context Menu Action
        editor.addAction({
          id: "gitpilot.smartLineComment",
          label: "Toggle Line Comment",
          keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Slash],
          contextMenuGroupId: "1_modification",
          contextMenuOrder: 2,
          run: (ed) => {
            toggleSmartLineComment(ed, monaco);
          },
        });

        // Add Smart Block Comment shortcut (Shift + Alt + A) & Context Menu Action
        editor.addAction({
          id: "gitpilot.smartBlockComment",
          label: "Toggle Block Comment",
          keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyA],
          contextMenuGroupId: "1_modification",
          contextMenuOrder: 2.1,
          run: (ed) => {
            toggleSmartBlockComment(ed);
          },
        });

        // Cursor position change listener
        editor.onDidChangeCursorPosition((e) => {
          setCursorPos({ line: e.position.lineNumber, col: e.position.column });
        });

        // Content change listener (Debounced for large-file performance)
        editor.onDidChangeModelContent(() => {
          if (isSettingModelRef.current) return;
          const curPath = activeTabPathRef.current;
          if (!curPath) return;

          const state = useEditorStore.getState();
          const currentTab = (isSftpRef.current ? state.remoteOpenTabs : state.openTabs).find(
            (t) => pathsEqual(t.path, curPath),
          );
          const currentModel = editor.getModel();
          const currentVal = currentModel && !currentModel.isDisposed() ? currentModel.getValue() : undefined;

          if (currentVal !== undefined && currentTab) {
            const isDirty = currentVal !== (currentTab.originalContent ?? "");
            markDirtyRef.current?.(curPath, isDirty);
          } else {
            markDirtyRef.current?.(curPath, true);
          }

          if (debounceTimerRef.current) {
            clearTimeout(debounceTimerRef.current);
          }
          debounceTimerRef.current = setTimeout(() => {
            const model = editor.getModel();
            if (model && !model.isDisposed()) {
              updateDraftRef.current?.(curPath, model.getValue());
            }
          }, 250);

          if (gutterDebounceTimerRef.current) {
            clearTimeout(gutterDebounceTimerRef.current);
          }
          gutterDebounceTimerRef.current = setTimeout(() => {
            void updateGutterDecorations();
          }, 120);
        });

        gutterDecorationsRef.current = editor.createDecorationsCollection([]);
        editorRef.current = editor;

        // Attach active model immediately upon editor mount
        syncActiveModel(activeTabPathRef.current);
      } else {
        // Unmount
        if (gutterDebounceTimerRef.current) {
          clearTimeout(gutterDebounceTimerRef.current);
          gutterDebounceTimerRef.current = null;
        }
        gutterDecorationsRef.current?.clear();
        gutterDecorationsRef.current = null;
        if (editorRef.current) {
          editorRef.current.dispose();
          editorRef.current = null;
        }
      }
    },
    [syncActiveModel, updateGutterDecorations],
  );

  // Invalidate HEAD cache and re-compute gutter on refreshKey (commit, checkout, stash, etc.)
  useEffect(() => {
    headContentCacheRef.current.clear();
    void updateGutterDecorations();
  }, [refreshKey, updateGutterDecorations]);

  // Sync WordWrap, Minimap and Theme dynamically without rebuilding editor
  useEffect(() => {
    if (editorRef.current) {
      editorRef.current.updateOptions({
        wordWrap: wordWrap ? "on" : "off",
        minimap: { enabled: minimap },
      });
    }
    monaco.editor.setTheme(isDark ? "gitpilot-dark" : "vs");
  }, [wordWrap, minimap, isDark]);

  // Sync Active Tab model into Monaco Editor on activeTabPath or content change
  useEffect(() => {
    syncActiveModel(activeTabPath);
  }, [activeTabPath, activeTab?.draftContent, syncActiveModel]);

  // Clean up closed tab models and view states for the current repo or remote
  useEffect(() => {
    const prefix = isSftp ? "remote:::" : `${cleanPath(repoPath)}:::`;
    const openKeys = new Set(
      openTabs.map((t) => (isSftp ? `remote:::${t.path}` : `${prefix}${cleanRelPath(t.path)}`)),
    );
    modelsRef.current.forEach((model, key) => {
      if (key.startsWith(prefix) && !openKeys.has(key)) {
        model.dispose();
        modelsRef.current.delete(key);
        viewStatesRef.current.delete(key);
        loadedPathsRef.current.delete(key);
        lastKnownDiskContentRef.current.delete(key);
      }
    });
  }, [openTabs, repoPath, isSftp]);

  // Tab Context Menu click outside
  useEffect(() => {
    const handleOutside = () => setTabContextMenu(null);
    window.addEventListener("click", handleOutside);
    return () => window.removeEventListener("click", handleOutside);
  }, []);

  const closeTabMenuAnd = (action: () => void) => () => {
    setTabContextMenu(null);
    action();
  };

  return (
    <div
      data-editor-pane="true"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background select-none"
    >
      {/* Top Tab Bar & Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b bg-muted/30 px-1">
        {/* Open Tabs */}
        <div className="flex h-full items-center gap-0.5 overflow-x-auto scrollbar-none">
          {openTabs.map((tab) => {
            const isActive = pathsEqual(tab.path, activeTabPath);
            return (
              <div
                key={tab.path}
                ref={(el) => {
                  if (el) tabRefs.current.set(tab.path, el);
                  else tabRefs.current.delete(tab.path);
                }}
                onClick={() => {
                  flushDebouncedDraft();
                  setActiveTab(tab.path);
                  editorRef.current?.focus();
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setTabContextMenu({ x: e.clientX, y: e.clientY, path: tab.path });
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    // Middle click to close tab
                    e.preventDefault();
                    closeTab(tab.path);
                  }
                }}
                className={cn(
                  "group relative flex h-full items-center gap-1.5 border-r px-3 text-xs cursor-pointer select-none transition-colors border-border/40 shrink-0",
                  isActive
                    ? "bg-background font-medium text-foreground border-b-2 border-b-primary shadow-xs"
                    : "text-muted-foreground hover:bg-accent/40 hover:text-foreground",
                )}
                title={tab.path}
              >
                {tab.isDiff ? (
                  <GitCompare className="size-3.5 text-primary shrink-0" />
                ) : (
                  <FileIcon name={tab.title} isDir={false} />
                )}
                <span className="truncate max-w-[140px] text-[12px]">{tab.title}</span>

                {/* Dirty indicator or Close button */}
                <div className="flex items-center justify-center size-4 ml-1">
                  {tab.isDirty ? (
                    <span className="size-2 rounded-full bg-amber-500 group-hover:hidden" />
                  ) : null}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.path);
                    }}
                    className={cn(
                      "rounded p-0.5 hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-opacity",
                      tab.isDirty
                        ? "hidden group-hover:flex"
                        : isActive
                          ? "opacity-100"
                          : "opacity-0 group-hover:opacity-100",
                    )}
                    title={t("editor.closeTab", "Close Tab")}
                    aria-label="Close Tab"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Editor Actions */}
        {activeTab && !activeTab.isImage && !activeTab.isDiff && (
          <div className="flex items-center gap-1 shrink-0 px-1">
            {/* Save Button */}
            <button
              onClick={() => void handleSave()}
              disabled={saving || !activeTab.isDirty}
              className={cn(
                "flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors cursor-pointer",
                activeTab.isDirty
                  ? "bg-primary text-primary-foreground hover:bg-primary/90 shadow-xs"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40",
              )}
              title={t("editor.saveHint", "Save file (Ctrl+S / ⌘S)")}
              aria-label="Save"
            >
              <Save className="size-3.5" />
              <span className="text-[11px]">
                {saving ? t("common.saving", "Saving…") : t("common.save", "Save")}
              </span>
            </button>

            {/* View Git Diff */}
            {onViewDiff && (
              <button
                onClick={() => onViewDiff(activeTab.path)}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer transition-colors"
                title={t("editor.viewDiff", "View Git Diff")}
                aria-label="View Diff"
              >
                <GitCompare className="size-3.5" />
              </button>
            )}

            {/* Reveal in Explorer */}
            <button
              onClick={async () => {
                try {
                  await ipc.repos.openInFileManager(repoPath, activeTab.path);
                } catch (e) {
                  notify.error(e);
                }
              }}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer transition-colors"
              title={t("actions.revealInExplorer", "Reveal in Explorer")}
              aria-label="Reveal in Explorer"
            >
              <FolderOpen className="size-3.5" />
            </button>

            {/* Format Document */}
            <button
              onClick={() => {
                if (editorRef.current) {
                  void formatActiveDocument(editorRef.current);
                }
              }}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer transition-colors"
              title={t("editor.formatDocument", "Format Document (Shift+Alt+F)")}
              aria-label="Format Document"
            >
              <Sparkles className="size-3.5" />
            </button>

            {/* Upload to SFTP */}
            <button
              onClick={() => void handleUploadActiveFile()}
              disabled={isTransferring}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer transition-colors disabled:opacity-40"
              title={t("editor.uploadToSftp", "Upload active file to SFTP server")}
              aria-label="Upload to SFTP"
            >
              {isTransferring &&
              activeTransfer?.direction === "upload" &&
              activeTransfer?.file === cleanRelPath(activeTab.path) ? (
                <Loader2 className="size-3.5 animate-spin text-primary" />
              ) : (
                <UploadCloud className="size-3.5" />
              )}
            </button>

            {/* Download from SFTP */}
            <button
              onClick={() => void handleDownloadActiveFile()}
              disabled={isTransferring}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer transition-colors disabled:opacity-40"
              title={t("editor.downloadFromSftp", "Download active file from SFTP server")}
              aria-label="Download from SFTP"
            >
              {isTransferring &&
              activeTransfer?.direction === "download" &&
              activeTransfer?.file === cleanRelPath(activeTab.path) ? (
                <Loader2 className="size-3.5 animate-spin text-primary" />
              ) : (
                <DownloadCloud className="size-3.5" />
              )}
            </button>

            {/* Word Wrap Toggle */}
            <button
              onClick={() => setWordWrap((v) => !v)}
              className={cn(
                "rounded p-1 transition-colors cursor-pointer",
                wordWrap
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              title={t("diff.wordWrap", "Toggle Word Wrap")}
              aria-label="Toggle Word Wrap"
            >
              <WrapText className="size-3.5" />
            </button>

            {/* Minimap Toggle */}
            <button
              onClick={() => setMinimap((v) => !v)}
              className={cn(
                "rounded p-1 transition-colors cursor-pointer",
                minimap
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              title={t("editor.toggleMinimap", "Toggle minimap")}
              aria-label="Toggle minimap"
            >
              <MapIcon className="size-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Editor Content Body */}
      <div className="relative flex-1 min-h-0 w-full overflow-hidden">
        {!activeTab ? (
          /* Empty state */
          <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-muted-foreground select-none">
            <div className="rounded-2xl border border-dashed border-border/80 p-8 flex flex-col items-center gap-3 max-w-sm">
              <FileCode2 className="size-12 opacity-30 text-primary" />
              <div>
                <p className="text-sm font-semibold text-foreground">
                  {t("editor.noFileOpen", "No file open")}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t(
                    "editor.noFileOpenDesc",
                    "Select a file from the Project Explorer on the left to view and edit code.",
                  )}
                </p>
              </div>
              <div className="mt-2 flex flex-col gap-1.5 text-[11px] font-mono text-muted-foreground/80 w-full text-left bg-muted/40 p-2.5 rounded-md border border-border/40">
                <div className="flex justify-between">
                  <span>Save file</span>
                  <span className="text-foreground font-semibold">Ctrl+S / ⌘S</span>
                </div>
                <div className="flex justify-between">
                  <span>Close tab</span>
                  <span className="text-foreground font-semibold">Middle Click</span>
                </div>
                <div className="flex justify-between">
                  <span>Command Palette</span>
                  <span className="text-foreground font-semibold">Ctrl+K / ⌘K</span>
                </div>
              </div>
            </div>
          </div>
        ) : activeTab.isDiff ? (
          <SftpDiffViewer
            key={activeTab.path}
            localBase={activeTab.localBase || effectiveLocalBase}
            relativePath={activeTab.path.replace(/^diff:/, "")}
            onClose={() => closeTab(activeTab.path)}
            onFileSaved={onFileSaved}
            onEditFile={(path, content) => {
              closeTab(activeTab.path, true);
              const targetRepoRelPath = getSftpLocalEditorPath(repoPath, activeTab.localBase || effectiveLocalBase, path);
              openFile(targetRepoRelPath, content || undefined, false, false, undefined, undefined, false);
              useEditorStore.getState().setViewMode("explorer");
            }}
          />
        ) : activeTab.isImage ? (
          /* High-Performance Image Viewer */
          <ImageViewer
            dataUrl={activeTab.dataUrl}
            title={activeTab.title}
            path={activeTab.path}
            size={activeTab.size}
          />
        ) : (
          /* Monaco Editor */
          <div ref={setEditorContainer} className="h-full w-full" />
        )}
      </div>

      {/* Editor Status Bar Footer */}
      {activeTab && !activeTab.isImage && !activeTab.isDiff && (
        <footer className="flex h-6 shrink-0 items-center justify-between border-t bg-muted/20 px-3 text-[11px] text-muted-foreground font-mono select-none">
          <div className="flex items-center gap-3">
            <span>
              Ln {cursorPos.line}, Col {cursorPos.col}
            </span>
            {activeTab.draftContent !== undefined && (
              <span>{activeTab.draftContent.length.toLocaleString()} characters</span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <span className="uppercase text-primary font-semibold text-[10px] bg-primary/10 px-1.5 py-0.2 rounded border border-primary/20">
              {activeTab.language || "plaintext"}
            </span>
            <span>UTF-8</span>
          </div>
        </footer>
      )}

      {/* Tab Context Menu */}
      {tabContextMenu && (
        <div
          ref={tabContextMenuRef}
          onClick={(e) => e.stopPropagation()}
          style={tabContextMenuStyle}
          className="fixed z-50 min-w-[160px] max-h-[calc(100vh-16px)] overflow-y-auto rounded-md border bg-popover p-1 shadow-lg text-xs"
        >
          {pathsEqual(tabContextMenu.path, activeTabPath) && editorRef.current && (
            <button
              onClick={closeTabMenuAnd(() => {
                if (editorRef.current) {
                  void formatActiveDocument(editorRef.current);
                }
              })}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
            >
              <Sparkles className="size-3.5 text-amber-500" />
              <span>{t("editor.formatDocument", "Format Document")}</span>
            </button>
          )}
          <button
            onClick={closeTabMenuAnd(() => closeTab(tabContextMenu.path))}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
          >
            <X className="size-3.5" />
            <span>{t("editor.closeTab", "Close Tab")}</span>
          </button>
          <button
            onClick={closeTabMenuAnd(() => closeOtherTabs(tabContextMenu.path))}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
          >
            <span>{t("editor.closeOtherTabs", "Close Other Tabs")}</span>
          </button>
          <button
            onClick={closeTabMenuAnd(() => closeAllTabs())}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer text-destructive"
          >
            <span>{t("editor.closeAllTabs", "Close All Tabs")}</span>
          </button>
        </div>
      )}
    </div>
  );
}
