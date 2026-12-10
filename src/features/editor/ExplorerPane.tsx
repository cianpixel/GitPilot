import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Folder,
  FilePlus,
  FolderPlus,
  RefreshCw,
  FolderMinus,
  FileX,
  Search,
  X,
  ChevronRight,
  ChevronDown,
  FolderTree,
  MoreVertical,
  Pencil,
  Trash2,
  FolderOpen,
  Copy,
  Scissors,
  ClipboardPaste,
  GitCompare,
  Loader2,
  ArrowUpRight,
  CheckSquare,
  Check,
  Minus,
  CheckCheck,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";
import { useEditorStore, isImagePath } from "@/features/editor/store";
import { useSftpStore } from "@/features/sftp/store";
import { useSettingsStore } from "@/app/settings";
import { FileIcon } from "@/features/editor/fileIcons";
import { notify } from "@/lib/toast";
import { confirmAction } from "@/lib/confirm";
import { cn } from "@/lib/utils";
import { cleanPath, cleanRelPath, joinPath, pathsEqual, getFileName } from "@/lib/path";
import { useFileClipboardStore } from "@/lib/fileClipboard";
import { useContextMenuAutoPosition } from "@/lib/useContextMenuAutoPosition";
import { useDropRoutingStore } from "@/lib/dropRouting";

interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
}

interface FlatRow {
  node?: TreeNode;
  depth: number;
  isMoreRow?: boolean;
  folderPath?: string;
  displayedCount?: number;
  totalCount?: number;
}

interface ContextMenuState {
  x: number;
  y: number;
  node?: TreeNode;
  isBackground?: boolean;
}

interface Props {
  refreshKey: number;
  onRefresh?: () => void;
  onViewDiff?: (path: string) => void;
}

const ROW_HEIGHT = 24; // 24px fixed row height for high-performance virtualization
const OVERSCAN = 8; // Number of buffer items above and below the viewport

export function ExplorerPane({ refreshKey, onRefresh, onViewDiff }: Props) {
  const { t } = useTranslation();
  const repos = useRepoStore((s) => s.repos);
  const activeRepoId = useRepoStore((s) => s.activeRepoId);
  const activeRepo = repos.find((r) => r.id === activeRepoId) ?? null;
  const repoPath = activeRepo?.path ?? "";

  // Lazy directory map: "" is root, "src" is src/, "src/components" is src/components/
  const [dirMap, setDirMap] = useState<Record<string, TreeNode[]>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [rootLoading, setRootLoading] = useState(false);

  // Folder limits for large folders: maps folder path to its current display count (default: 100)
  const [folderLimits, setFolderLimits] = useState<Record<string, number>>({});

  // Search state (on-demand)
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatches, setSearchMatches] = useState<TreeNode[] | null>(null);
  const [searching, setSearching] = useState(false);

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const { menuRef: contextMenuRef, style: contextMenuStyle } = useContextMenuAutoPosition(contextMenu);

  // Selection state for multi-select (Ctrl+Click / Ctrl+RightClick)
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const targetTabToScrollRef = useRef<string | null>(null);
  const [scrollTrigger, setScrollTrigger] = useState(0);
  const lastPastedTargetDirRef = useRef<{ pathsKey: string; targetDir: string } | null>(null);
  const [dropTargetFolder, setDropTargetFolder] = useState<string | null>(null);
  const activeDropTarget = useDropRoutingStore((s) => s.activeTarget);
  const routedDropFolder =
    activeDropTarget?.type === "explorer" && activeDropTarget.repoPath === repoPath
      ? activeDropTarget.folderPath
      : null;
  const effectiveDropFolder = dropTargetFolder ?? routedDropFolder;

  const isItemCut = useFileClipboardStore((s) => s.isItemCut);

  const explorerShowCheckboxes = useSettingsStore((s) => s.explorerShowCheckboxes);
  const setExplorerShowCheckboxes = useSettingsStore((s) => s.setExplorerShowCheckboxes);

  // Creation / Rename inline states
  const [creatingType, setCreatingType] = useState<"file" | "folder" | null>(null);
  const [creatingInDir, setCreatingInDir] = useState<string>("");
  const [creatingName, setCreatingName] = useState("");

  const [renamingNode, setRenamingNode] = useState<TreeNode | null>(null);
  const [renamingName, setRenamingName] = useState("");

  const inputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const isExplorerFocusedRef = useRef(true);

  // Virtual scrolling state
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  const {
    activeTabPath,
    openFile,
    closeTab,
    renameTabPath,
    expandedFolders,
    toggleFolder,
    setFolderExpanded,
    expandAllFolders,
    collapseAllFolders,
    setViewMode,
  } = useEditorStore();

  const {
    activeProfileId,
    uploadSingle,
    cancelTransfer,
    isTransferring,
    activeTransfer,
    loadProfiles,
  } = useSftpStore();

  // Preload SFTP profiles for active repository so upload to sftp works on first click
  useEffect(() => {
    if (activeRepoId) {
      void loadProfiles(activeRepoId);
    }
  }, [activeRepoId, loadProfiles]);

  const currentRepoPathRef = useRef(repoPath);
  currentRepoPathRef.current = repoPath;
  const prevRepoPathRef = useRef(repoPath);
  const inFlightDirsRef = useRef<Set<string>>(new Set());
  const projectTreeCacheRef = useRef<{ repo: string; list: ipc.ProjectFileEntry[] } | null>(null);

  // Load a single folder on demand (< 1ms)
  const loadDirectory = useCallback(
    async (dirPath: string) => {
      if (!repoPath) return;
      if (inFlightDirsRef.current.has(dirPath)) return;
      inFlightDirsRef.current.add(dirPath);

      const isRoot = !dirPath;
      if (isRoot) setRootLoading(true);
      setLoadingDirs((prev) => ({ ...prev, [dirPath]: true }));

      const t0 = performance.now();
      try {
        const list = await ipc.editor.readDirectory(repoPath, dirPath || null);
        if (currentRepoPathRef.current !== repoPath) return;
        const elapsed = performance.now() - t0;
        console.log(
          `[ExplorerPane] 📂 [Lazy Load] "${dirPath || "/"}" loaded in ${elapsed.toFixed(2)}ms (${list.length} items)`,
        );

        const nodes: TreeNode[] = list.map((e) => ({
          name: getFileName(e.path) || e.path,
          path: e.path,
          isDir: e.is_dir,
          size: e.size,
        }));

        setDirMap((prev) => ({ ...prev, [dirPath]: nodes }));
      } catch (e) {
        if (currentRepoPathRef.current === repoPath) {
          console.error(`[ExplorerPane] Failed to load dir "${dirPath}":`, e);
          notify.error(e);
        }
      } finally {
        inFlightDirsRef.current.delete(dirPath);
        if (currentRepoPathRef.current === repoPath) {
          setLoadingDirs((prev) => ({ ...prev, [dirPath]: false }));
          if (isRoot) setRootLoading(false);
        }
      }
    },
    [repoPath],
  );

  // Initial root load on repo switch or refresh
  useEffect(() => {
    if (!repoPath) {
      setDirMap({});
      return;
    }

    const repoChanged = prevRepoPathRef.current !== repoPath;
    prevRepoPathRef.current = repoPath;

    if (repoChanged) {
      inFlightDirsRef.current.clear();
      projectTreeCacheRef.current = null;
      setFolderLimits({});
      setSearchMatches(null);
      setSearchQuery("");
      setSelectedPaths(new Set());
      lastPastedTargetDirRef.current = null;
      lastExpandedTabPathRef.current = null;
    }

    const currentExpanded = useEditorStore.getState().expandedFolders;
    const openFolders = Object.keys(currentExpanded).filter(
      (k) => k !== "" && currentExpanded[k],
    );

    setDirMap((prev) => {
      if (repoChanged) return {};
      // Within same repo refresh: keep root and currently open folders, drop closed ones to avoid stale cache
      const next: Record<string, TreeNode[]> = {};
      if (prev[""]) next[""] = prev[""];
      for (const f of openFolders) {
        if (prev[f]) next[f] = prev[f];
      }
      return next;
    });

    void loadDirectory("");
    for (const f of openFolders) {
      void loadDirectory(f);
    }
  }, [repoPath, refreshKey, loadDirectory]);

  // Granular file system change listener: only reload folders that actually had file changes!
  useEffect(() => {
    if (!repoPath) return;

    let unlisten: (() => void) | null = null;
    ipc
      .onRepoFsChange((event) => {
        if (event.repo_path !== repoPath) return;

        if (event.paths && event.paths.length > 0) {
          const currentExpanded = useEditorStore.getState().expandedFolders;
          const affectedFolders = new Set<string>();

          for (const p of event.paths) {
            // Skip internal git database changes
            if (p.startsWith(".git/") || p === ".git") continue;

            const lastSlash = p.lastIndexOf("/");
            const folder = lastSlash >= 0 ? p.substring(0, lastSlash) : "";
            affectedFolders.add(folder);
          }

          // Invalidate tree scan cache on fs changes
          projectTreeCacheRef.current = null;

          // Only reload affected folder if it is root or currently expanded
          for (const f of affectedFolders) {
            if (f === "" || currentExpanded[f]) {
              void loadDirectory(f);
            }
          }
        }
      })
      .then((u) => {
        unlisten = u;
      });

    return () => {
      unlisten?.();
    };
  }, [repoPath, loadDirectory]);

  const lastExpandedTabPathRef = useRef<string | null>(null);

  // Auto-expand parent folders ONLY when activeTabPath changes (opening a new file or switching tabs)
  useEffect(() => {
    if (!activeTabPath || !repoPath) {
      lastExpandedTabPathRef.current = null;
      return;
    }
    if (lastExpandedTabPathRef.current === activeTabPath) {
      return;
    }
    lastExpandedTabPathRef.current = activeTabPath;

    const cleanTarget = cleanPath(activeTabPath);
    const segments = cleanTarget.split("/");
    if (segments.length <= 1) return; // In root dir

    // Accumulate parent paths: e.g. ["src", "src/components", "src/components/ui"]
    const parentPaths: string[] = [];
    let cur = "";
    for (const segment of segments.slice(0, -1)) {
      cur = cur ? `${cur}/${segment}` : segment;
      parentPaths.push(cur);
    }

    // Expand and load any unexpanded parent directories for this file
    const curExpanded = useEditorStore.getState().expandedFolders;
    parentPaths.forEach((dir) => {
      if (!curExpanded[dir]) {
        setFolderExpanded(dir, true);
      }
      void loadDirectory(dir);
    });
  }, [activeTabPath, repoPath, setFolderExpanded, loadDirectory]);

  // Sync selectedPaths with activeTabPath when switching tabs
  useEffect(() => {
    if (activeTabPath) {
      setSelectedPaths(new Set([activeTabPath]));
    }
  }, [activeTabPath]);

  // Measure container height dynamically
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setViewportHeight(entry.contentRect.height);
      }
    });
    ro.observe(el);
    setViewportHeight(el.clientHeight || 600);

    return () => ro.disconnect();
  }, []);

  // Load directory when folder is expanded
  const handleToggleFolder = useCallback(
    (folderPath: string) => {
      const willBeExpanded = !expandedFolders[folderPath];
      toggleFolder(folderPath);
      if (willBeExpanded && !dirMap[folderPath]) {
        void loadDirectory(folderPath);
      }
    },
    [expandedFolders, toggleFolder, dirMap, loadDirectory],
  );

  // Expand all loaded folders
  const handleExpandAll = useCallback(() => {
    const allExpanded: Record<string, boolean> = {};
    for (const dir of Object.keys(dirMap)) {
      if (dir) allExpanded[dir] = true;
    }
    expandAllFolders(allExpanded);
  }, [dirMap, expandAllFolders]);

  // Search on-demand with in-memory cache to avoid repeated disk traversals
  useEffect(() => {
    if (!searchQuery.trim() || !repoPath) {
      setSearchMatches(null);
      return;
    }
    const q = searchQuery.trim().toLowerCase();
    setSearching(true);

    const timer = setTimeout(async () => {
      const t0 = performance.now();
      try {
        let list: ipc.ProjectFileEntry[];
        if (projectTreeCacheRef.current && projectTreeCacheRef.current.repo === repoPath) {
          list = projectTreeCacheRef.current.list;
        } else {
          list = await ipc.editor.scanProjectTree(repoPath);
          projectTreeCacheRef.current = { repo: repoPath, list };
        }

        const matches = list.filter((e) => e.path.toLowerCase().includes(q));
        const elapsed = performance.now() - t0;
        console.log(
          `[ExplorerPane] 🔍 Search for "${q}" matched ${matches.length} items in ${elapsed.toFixed(2)}ms`,
        );

        setSearchMatches(
          matches.map((e) => ({
            name: getFileName(e.path) || e.path,
            path: e.path,
            isDir: e.is_dir,
            size: e.size,
          })),
        );
      } catch (e) {
        console.error(e);
      } finally {
        setSearching(false);
      }
    }, 150);

    return () => clearTimeout(timer);
  }, [searchQuery, repoPath]);

  // Focus inline input when creating or renaming
  useEffect(() => {
    if (creatingType !== null || renamingNode !== null) {
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 50);
    }
  }, [creatingType, renamingNode]);

  // Close context menu on outside click
  useEffect(() => {
    const handleOutsideClick = () => setContextMenu(null);
    window.addEventListener("click", handleOutsideClick);
    return () => window.removeEventListener("click", handleOutsideClick);
  }, []);

  // Handle clicking a file -> read and open in Editor (or toggle selection with Ctrl/Meta)
  const handleFileClick = useCallback(
    async (node: TreeNode, e?: React.MouseEvent) => {
      isExplorerFocusedRef.current = true;
      lastPastedTargetDirRef.current = null;
      scrollContainerRef.current?.focus();

      if (e?.ctrlKey || e?.metaKey) {
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          if (next.has(node.path)) {
            next.delete(node.path);
          } else {
            next.add(node.path);
          }
          return next;
        });
        return;
      }

      setSelectedPaths(new Set([node.path]));

      if (node.isDir) {
        handleToggleFolder(node.path);
        return;
      }

      const existingTab = useEditorStore
        .getState()
        .openTabs.find((t) => pathsEqual(t.path, node.path));
      if (existingTab) {
        useEditorStore.getState().setActiveTab(existingTab.path);
        useEditorStore.getState().setViewMode("explorer");
        return;
      }

      try {
        const res = await ipc.repos.readFileContent(repoPath, node.path);
        openFile(
          node.path,
          res.content,
          res.is_binary,
          isImagePath(node.path),
          res.data_url ?? undefined,
          res.size,
        );
      } catch {
        openFile(node.path, "");
      }
    },
    [repoPath, openFile, handleToggleFolder],
  );

  // Submit creation of file or folder
  async function submitCreate() {
    if (!creatingName.trim() || !repoPath) {
      setCreatingType(null);
      return;
    }
    const cleanName = cleanRelPath(creatingName);
    const targetPath = joinPath(creatingInDir, cleanName);
    const isDir = creatingType === "folder";

    try {
      await ipc.editor.createPath(repoPath, targetPath, isDir);
      notify.success(
        isDir
          ? t("editor.folderCreated", "Folder created: {{name}}", { name: cleanName })
          : t("editor.fileCreated", "File created: {{name}}", { name: cleanName }),
      );

      if (creatingInDir) {
        setFolderExpanded(creatingInDir, true);
        await loadDirectory(creatingInDir);
      } else {
        await loadDirectory("");
      }

      onRefresh?.();

      if (!isDir) {
        openFile(targetPath, "");
      }
    } catch (e) {
      notify.error(e);
    } finally {
      setCreatingType(null);
      setCreatingName("");
      setCreatingInDir("");
    }
  }

  // Submit rename
  async function submitRename() {
    if (!renamingNode || !renamingName.trim() || !repoPath) {
      setRenamingNode(null);
      return;
    }
    const newName = renamingName.trim();
    if (newName === renamingNode.name) {
      setRenamingNode(null);
      return;
    }

    const parentDir = renamingNode.path.includes("/")
      ? renamingNode.path.substring(0, renamingNode.path.lastIndexOf("/"))
      : "";
    const newPath = parentDir ? `${parentDir}/${newName}` : newName;

    try {
      await ipc.editor.renamePath(repoPath, renamingNode.path, newPath);
      notify.success(t("editor.renamed", "Renamed to {{name}}", { name: newName }));

      // Update any open tabs with new path
      renameTabPath(renamingNode.path, newPath);

      // Reload only the parent directory
      await loadDirectory(parentDir);
      onRefresh?.();
    } catch (e) {
      notify.error(e);
    } finally {
      setRenamingNode(null);
      setRenamingName("");
    }
  }

  // Submit delete
  async function handleDelete(node: TreeNode) {
    const ok = await confirmAction({
      title: node.isDir
        ? t("editor.deleteFolderTitle", "Move Folder to Trash")
        : t("editor.deleteFileTitle", "Move File to Trash"),
      description: t(
        "editor.deleteConfirm",
        'Are you sure you want to move "{{name}}" to Trash?',
        { name: node.name },
      ),
      confirmText: t("editor.moveToTrash", "Move to Trash"),
      variant: "danger",
    });
    if (!ok || !repoPath) return;

    const parentDir = node.path.includes("/")
      ? node.path.substring(0, node.path.lastIndexOf("/"))
      : "";

    try {
      await ipc.repos.deleteFiles(repoPath, [node.path]);
      notify.success(t("editor.deleted", "Deleted {{name}}", { name: node.name }));

      closeTab(node.path);

      // Remove the deleted node from any active search results immediately so
      // it disappears from the list without waiting for the next directory
      // reload (search results are stored in `searchMatches`, separate from
      // `dirMap`, so they would otherwise keep showing the stale entry).
      setSearchMatches((prev) => (prev ? prev.filter((m) => m.path !== node.path) : prev));

      // If the user is currently viewing this path in the search results,
      // we also need to drop it from the in-memory tree directory cache so
      // subsequent re-opens / refreshes don't resurrect it.
      setDirMap((prev) => {
        if (!prev[parentDir]) return prev;
        const filtered = prev[parentDir].filter((n) => n.path !== node.path);
        if (filtered.length === prev[parentDir].length) return prev;
        return { ...prev, [parentDir]: filtered };
      });

      await loadDirectory(parentDir);
      onRefresh?.();
    } catch (e) {
      notify.error(e);
    }
  }

  // Copy / Cut handler
  const handleCopy = useCallback(
    async (isCut = false, specificPaths?: string[]) => {
      if (!repoPath) return;
      const paths =
        specificPaths && specificPaths.length > 0
          ? specificPaths
          : selectedPaths.size > 0
            ? Array.from(selectedPaths)
            : [];
      if (paths.length === 0) return;

      await useFileClipboardStore.getState().copyLocal(repoPath, paths, isCut);
      if (isCut) {
        notify.info(t("editor.cutCount", "Cut {{count}} item(s)", { count: paths.length }));
      } else {
        notify.success(t("editor.copiedCount", "Copied {{count}} item(s)", { count: paths.length }));
      }
    },
    [repoPath, selectedPaths, t],
  );

  // Expand destination folder(s), refresh directory, select pasted/dropped items, and scroll into view
  const revealAndSelectPaths = useCallback(
    async (paths: string[], targetDir: string) => {
      const normalized = paths.map((p) => cleanRelPath(p)).filter(Boolean);
      const cleanTarget = cleanRelPath(targetDir);

      if (cleanTarget) {
        const segments = cleanTarget.split("/").filter(Boolean);
        let cur = "";
        for (const seg of segments) {
          cur = cur ? `${cur}/${seg}` : seg;
          setFolderExpanded(cur, true);
        }
      }

      await loadDirectory(cleanTarget);

      if (normalized.length > 0) {
        setSelectedPaths(new Set(normalized));
        lastPastedTargetDirRef.current = {
          pathsKey: normalized.join("\0"),
          targetDir: cleanTarget,
        };
        targetTabToScrollRef.current = normalized[0];
        setScrollTrigger((n) => n + 1);
      }
    },
    [loadDirectory, setFolderExpanded],
  );

  // Paste handler
  const handlePaste = useCallback(
    async (targetDirParam?: string) => {
      if (!repoPath) return;
      let targetDir = targetDirParam !== undefined ? cleanRelPath(targetDirParam) : "";
      if (targetDirParam === undefined && selectedPaths.size > 0) {
        const selectedArr = Array.from(selectedPaths).map((p) => cleanRelPath(p));
        const currentKey = selectedArr.join("\0");

        // Consecutive Ctrl+V right after a previous paste: keep pasting into the same targetDir
        // (avoids pushing multi-item pastes to root or nesting a pasted folder inside itself).
        if (
          lastPastedTargetDirRef.current &&
          lastPastedTargetDirRef.current.pathsKey === currentKey
        ) {
          targetDir = lastPastedTargetDirRef.current.targetDir;
        } else if (selectedArr.length === 1) {
          const selected = selectedArr[0];
          const isDir =
            dirMap[selected] !== undefined ||
            Object.values(dirMap)
              .flat()
              .some((n) => pathsEqual(n.path, selected) && n.isDir);
          if (isDir) {
            targetDir = selected;
          } else if (selected.includes("/")) {
            targetDir = selected.substring(0, selected.lastIndexOf("/"));
          }
        } else {
          // Multiple items selected: paste into the parent directory of the selected items
          const first = selectedArr[0];
          if (first.includes("/")) {
            targetDir = first.substring(0, first.lastIndexOf("/"));
          }
        }
      }

      // 1. Check OS system clipboard first (freshest data from Windows Explorer / desktop)
      let osFiles: string[] = [];
      try {
        osFiles = await ipc.clipboard.getFiles();
      } catch (err) {
        console.warn("Failed to get OS clipboard files:", err);
      }

      if (osFiles && osFiles.length > 0) {
        try {
          const clip = useFileClipboardStore.getState().clipboardItem;
          const isCut = Boolean(
            clip?.isCut &&
            clip.sourceType === "local" &&
            clip.repoPath === repoPath
          );

          const res = await ipc.editor.copyPaths(repoPath, osFiles, targetDir, isCut);
          if (res.affected_paths.length > 0) {
            notify.success(
              t("editor.pastedFromOS", "Pasted {{count}} item(s) from clipboard", {
                count: res.affected_paths.length,
              }),
            );
            if (isCut) {
              useFileClipboardStore.getState().clear();
            }
            await revealAndSelectPaths(res.affected_paths, targetDir);
            onRefresh?.();
            return;
          }
        } catch (err) {
          notify.error(err);
          return;
        }
      }

      // 2. In-app clipboard fallback (e.g. SFTP remote files or internal copy fallback)
      const clip = useFileClipboardStore.getState().clipboardItem;
      if (clip) {
        if (clip.sourceType === "sftp" && clip.profileId) {
          try {
            notify.info(t("sftp.downloading", "Downloading from SFTP..."));
            const downloadedRelPaths: string[] = [];
            for (const remPath of clip.paths) {
              const fileName = getFileName(remPath) || "file";
              const dest = targetDir ? joinPath(repoPath, targetDir, fileName) : joinPath(repoPath, fileName);
              await ipc.sftp.downloadFile(clip.profileId, remPath, dest);
              downloadedRelPaths.push(targetDir ? `${cleanPath(targetDir)}/${fileName}` : fileName);
              if (clip.isCut) {
                await ipc.sftp.deleteRemote(clip.profileId, remPath, false);
              }
            }
            if (clip.isCut) {
              useFileClipboardStore.getState().clear();
            }
            notify.success(
              t("editor.downloadedItems", "Downloaded {{count}} item(s) from SFTP", { count: clip.paths.length }),
            );
            await revealAndSelectPaths(downloadedRelPaths, targetDir);
            onRefresh?.();
            return;
          } catch (err) {
            notify.error(err);
            return;
          } finally {
            setTimeout(() => {
              useSftpStore.setState({ isTransferring: false, activeTransfer: null });
            }, 500);
          }
        } else if (clip.sourceType === "local" && clip.paths.length > 0) {
          try {
            const res = await ipc.editor.copyPaths(repoPath, clip.paths, targetDir, clip.isCut);
            if (res.affected_paths.length > 0) {
              notify.success(
                t("editor.pastedCount", "Pasted {{count}} item(s)", { count: res.affected_paths.length }),
              );
              if (clip.isCut) {
                useFileClipboardStore.getState().clear();
                for (const p of clip.paths) {
                  const parent = p.includes("/") ? p.substring(0, p.lastIndexOf("/")) : "";
                  if (parent !== targetDir) {
                    void loadDirectory(parent);
                  }
                }
              }
              await revealAndSelectPaths(res.affected_paths, targetDir);
              onRefresh?.();
              return;
            }
          } catch (err) {
            notify.error(err);
            return;
          }
        }
      }

      // 3. If nothing valid was found to paste
      notify.info(t("editor.clipboardEmpty", "Clipboard has no files or folders to paste"));
    },
    [repoPath, selectedPaths, dirMap, loadDirectory, onRefresh, revealAndSelectPaths, t],
  );

  const hoverExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHoverNodePathRef = useRef<string | null>(null);

  const clearHoverTimer = () => {
    if (hoverExpandTimerRef.current) {
      clearTimeout(hoverExpandTimerRef.current);
      hoverExpandTimerRef.current = null;
    }
  };

  // Register native file drop handler for Tauri drag-drop events
  useEffect(() => {
    const handler = async (targetRepo: string, targetFolder: string, droppedPaths: string[]) => {
      if (targetRepo !== repoPath || droppedPaths.length === 0) return;
      try {
        const res = await ipc.editor.copyPaths(repoPath, droppedPaths, targetFolder, false);
        const folderLabel = targetFolder ? `/${targetFolder}` : "/ (Root)";
        notify.success(
          t("editor.dropCopiedSuccess", "Added {{count}} item(s) to {{folder}}", {
            count: res.affected_paths.length,
            folder: folderLabel,
          }),
        );
        await revealAndSelectPaths(res.affected_paths, targetFolder);
        onRefresh?.();
      } catch (err) {
        notify.error(err);
      }
    };

    useDropRoutingStore.getState().setExplorerDropHandler(handler);
    return () => {
      useDropRoutingStore.getState().setExplorerDropHandler(null);
    };
  }, [repoPath, onRefresh, revealAndSelectPaths, t]);

  // Drag and drop handlers
  const handleDragStart = (e: React.DragEvent, node: TreeNode) => {
    const paths = selectedPaths.has(node.path) ? Array.from(selectedPaths) : [node.path];

    // DataTransfer for HTML5 in-app drag
    e.dataTransfer.setData("application/x-gitpilot-type", "local");
    e.dataTransfer.setData("application/x-gitpilot-repo", repoPath);
    e.dataTransfer.setData("application/x-gitpilot-paths", JSON.stringify(paths));
    e.dataTransfer.effectAllowed = "copyMove";

    useDropRoutingStore.getState().setActiveDrag({
      sourceType: "local",
      repoPath,
      paths,
    });

    // Native drag-out for Windows Explorer / Desktop
    const absPaths = paths.map((p) => joinPath(repoPath, p));
    setTimeout(() => {
      void ipc.dragOutFiles(absPaths).catch(() => {});
    }, 0);
  };

  const handleDragEnd = () => {
    clearHoverTimer();
    lastHoverNodePathRef.current = null;
    useDropRoutingStore.getState().setActiveDrag(null);
    useDropRoutingStore.getState().setActiveTarget(null);
    setDropTargetFolder(null);
  };

  const handleDragOverNode = (e: React.DragEvent, node: TreeNode) => {
    e.preventDefault();
    e.stopPropagation();
    const folder = node.isDir
      ? node.path
      : node.path.includes("/")
        ? node.path.substring(0, node.path.lastIndexOf("/"))
        : "";

    setDropTargetFolder(folder);
    useDropRoutingStore.getState().setActiveTarget({
      type: "explorer",
      repoPath,
      folderPath: folder,
    });

    // Auto-expand directory on hover (Spring loading)
    if (node.isDir && !expandedFolders[node.path]) {
      if (lastHoverNodePathRef.current !== node.path) {
        if (hoverExpandTimerRef.current) clearTimeout(hoverExpandTimerRef.current);
        lastHoverNodePathRef.current = node.path;
        hoverExpandTimerRef.current = setTimeout(() => {
          handleToggleFolder(node.path);
        }, 650);
      }
    } else {
      clearHoverTimer();
      lastHoverNodePathRef.current = null;
    }
  };

  const handleDragOverContainer = (e: React.DragEvent) => {
    e.preventDefault();
    if (
      e.target === scrollContainerRef.current ||
      (e.target as HTMLElement)?.getAttribute("data-drop-zone") === "explorer"
    ) {
      if (dropTargetFolder !== "") {
        setDropTargetFolder("");
        useDropRoutingStore.getState().setActiveTarget({
          type: "explorer",
          repoPath,
          folderPath: "",
        });
      }
    }
  };

  const handleDragLeaveContainer = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      clearHoverTimer();
      lastHoverNodePathRef.current = null;
      setDropTargetFolder(null);
    }
  };

  const handleDropOnFolder = async (targetFolder: string, e?: React.DragEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    setDropTargetFolder(null);

    const activeDrag = useDropRoutingStore.getState().activeDrag;
    if (!activeDrag) {
      // This is an external drop (from OS / Windows Explorer).
      // Keep activeTarget alive so tauri://drag-drop receives it!
      return;
    }
    useDropRoutingStore.getState().setActiveTarget(null);
    if (!repoPath) return;

    if (activeDrag.sourceType === "local") {
      const isCopy = e ? e.ctrlKey : false;
      try {
        const res = await ipc.editor.copyPaths(repoPath, activeDrag.paths, targetFolder, !isCopy);
        notify.success(
          isCopy
            ? t("editor.pastedCount", "Pasted {{count}} item(s)", { count: res.affected_paths.length })
            : t("editor.movedItems", "Moved {{count}} item(s)", { count: res.affected_paths.length }),
        );
        for (const p of activeDrag.paths) {
          const parent = p.includes("/") ? p.substring(0, p.lastIndexOf("/")) : "";
          if (parent !== targetFolder) {
            void loadDirectory(parent);
          }
        }
        await revealAndSelectPaths(res.affected_paths, targetFolder);
        onRefresh?.();
      } catch (err) {
        notify.error(err);
      }
    } else if (activeDrag.sourceType === "sftp" && activeDrag.profileId) {
      try {
        notify.info(t("sftp.downloading", "Downloading from SFTP..."));
        const downloadedRelPaths: string[] = [];
        for (const remPath of activeDrag.paths) {
          const fileName = getFileName(remPath) || "file";
          const dest = targetFolder ? joinPath(repoPath, targetFolder, fileName) : joinPath(repoPath, fileName);
          await ipc.sftp.downloadFile(activeDrag.profileId, remPath, dest);
          downloadedRelPaths.push(targetFolder ? `${cleanPath(targetFolder)}/${fileName}` : fileName);
        }
        notify.success(
          t("editor.downloadedItems", "Downloaded {{count}} item(s)", { count: activeDrag.paths.length }),
        );
        await revealAndSelectPaths(downloadedRelPaths, targetFolder);
        onRefresh?.();
      } catch (err) {
        notify.error(err);
      } finally {
        setTimeout(() => {
          useSftpStore.setState({ isTransferring: false, activeTransfer: null });
        }, 500);
      }
    }

    useDropRoutingStore.getState().setActiveDrag(null);
  };

  // Keyboard shortcuts for Copy (Ctrl+C), Cut (Ctrl+X), Paste (Ctrl+V)
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const isCtrl = e.ctrlKey || e.metaKey;
      if (!isCtrl) return;

      const key = e.key.toLowerCase();
      if (key !== "c" && key !== "x" && key !== "v") return;

      const target = (e.target as Element | null) || document.activeElement;
      const activeEl = document.activeElement;

      // 1. Never intercept if user is typing or focusing inside Monaco Editor, Diff Viewer, Inputs, or Dialogs
      const isEditorOrInput = (el: Element | null): boolean => {
        if (!el) return false;
        return !!(
          el.closest("[data-editor-pane]") ||
          el.closest(".monaco-editor") ||
          el.closest(".monaco-diff-editor") ||
          el.closest(".xterm") ||
          el.closest("[role='dialog']") ||
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof HTMLSelectElement ||
          (el as HTMLElement).isContentEditable
        );
      };

      if (isEditorOrInput(target) || isEditorOrInput(activeEl)) {
        return;
      }

      // 2. If user has text selected in the document, allow normal text copy
      if (key === "c") {
        const selection = window.getSelection();
        if (selection && selection.toString().length > 0) {
          return;
        }
      }

      // 3. Only handle if the event or focus is within this explorer pane
      const isInsidePane =
        isExplorerFocusedRef.current ||
        paneRef.current?.contains(target) ||
        paneRef.current?.contains(activeEl) ||
        scrollContainerRef.current?.contains(target) ||
        scrollContainerRef.current?.contains(activeEl);
      if (!isInsidePane) return;

      if (key === "c") {
        if (selectedPaths.size > 0) {
          e.preventDefault();
          void handleCopy(false);
        }
      } else if (key === "x") {
        if (selectedPaths.size > 0) {
          e.preventDefault();
          void handleCopy(true);
        }
      } else if (key === "v") {
        e.preventDefault();
        void handlePaste();
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [handleCopy, handlePaste, selectedPaths]);

  // Close context menu on outside click
  useEffect(() => {
    const handleOutsideClick = () => setContextMenu(null);
    window.addEventListener("click", handleOutsideClick);
    return () => window.removeEventListener("click", handleOutsideClick);
  }, []);

  // Compute flattened virtual list of visible rows with chunked limits
  const flatVisibleRows = useMemo(() => {
    if (searchMatches !== null) {
      const limit = folderLimits["__search__"] ?? 100;
      const displayed = searchMatches.slice(0, limit);
      const rows: FlatRow[] = displayed.map((node) => ({ node, depth: 0 }));
      if (searchMatches.length > limit) {
        rows.push({
          depth: 0,
          isMoreRow: true,
          folderPath: "__search__",
          displayedCount: displayed.length,
          totalCount: searchMatches.length,
        });
      }
      return rows;
    }

    const rows: FlatRow[] = [];

    function traverse(dirPath: string, depth: number) {
      const nodes = dirMap[dirPath] ?? [];
      const limit = folderLimits[dirPath] ?? 100;
      const displayed = nodes.slice(0, limit);

      for (const n of displayed) {
        rows.push({ node: n, depth });
        if (n.isDir && expandedFolders[n.path]) {
          traverse(n.path, depth + 1);
        }
      }

      if (nodes.length > limit || (nodes.length > 100 && limit >= nodes.length)) {
        rows.push({
          depth,
          isMoreRow: true,
          folderPath: dirPath,
          displayedCount: displayed.length,
          totalCount: nodes.length,
        });
      }
    }

    traverse("", 0);
    return rows;
  }, [dirMap, expandedFolders, searchMatches, folderLimits]);

  // Set target to scroll when activeTabPath changes
  useEffect(() => {
    targetTabToScrollRef.current = activeTabPath;
  }, [activeTabPath]);

  // Auto-scroll target file/folder into view when pending (tab switch, paste, or drop)
  useEffect(() => {
    const targetPath = targetTabToScrollRef.current;
    if (!targetPath) return;

    const idx = flatVisibleRows.findIndex(
      (r) => r.node && pathsEqual(r.node.path, targetPath),
    );

    if (idx >= 0 && scrollContainerRef.current) {
      targetTabToScrollRef.current = null; // Mark as scrolled
      const targetTop = idx * ROW_HEIGHT;
      const curScroll = scrollContainerRef.current.scrollTop;
      const curHeight = scrollContainerRef.current.clientHeight || 600;
      if (targetTop < curScroll || targetTop > curScroll + curHeight - ROW_HEIGHT * 2) {
        scrollContainerRef.current.scrollTo({
          top: Math.max(0, targetTop - curHeight / 2 + ROW_HEIGHT / 2),
          behavior: "smooth",
        });
      }
      return;
    }

    // If the item is inside a large folder (> 100 items) hidden behind chunked folderLimits,
    // bump the folder limit so it becomes visible and can be scrolled into view.
    if (searchMatches === null) {
      const cleanTarget = cleanPath(targetPath);
      const parentDir = cleanTarget.includes("/")
        ? cleanTarget.substring(0, cleanTarget.lastIndexOf("/"))
        : "";
      const siblings = dirMap[parentDir];
      if (siblings) {
        const rawIdx = siblings.findIndex((n) => pathsEqual(n.path, cleanTarget));
        const curLimit = folderLimits[parentDir] ?? 100;
        if (rawIdx >= curLimit) {
          setFolderLimits((prev) => ({
            ...prev,
            [parentDir]: Math.ceil((rawIdx + 1) / 100) * 100,
          }));
        }
      }
    }
  }, [activeTabPath, flatVisibleRows, scrollTrigger, dirMap, folderLimits, searchMatches]);

  // Virtual windowing calculations (only renders ~30-40 DOM elements)
  const totalCount = flatVisibleRows.length;
  const totalHeight = totalCount * ROW_HEIGHT;

  const toggleSelectPath = useCallback((path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const allVisibleSelected = useMemo(
    () =>
      flatVisibleRows.length > 0 &&
      flatVisibleRows.every((r) => r.node && selectedPaths.has(r.node.path)),
    [flatVisibleRows, selectedPaths],
  );

  const someVisibleSelected = useMemo(
    () =>
      !allVisibleSelected &&
      flatVisibleRows.some((r) => r.node && selectedPaths.has(r.node.path)),
    [allVisibleSelected, flatVisibleRows, selectedPaths],
  );

  const toggleSelectAll = useCallback(() => {
    if (allVisibleSelected) {
      setSelectedPaths(new Set());
    } else {
      const paths = flatVisibleRows.filter((r) => r.node).map((r) => r.node!.path);
      setSelectedPaths(new Set(paths));
    }
  }, [allVisibleSelected, flatVisibleRows]);

  const handleBatchUpload = async () => {
    let currentProfileId = activeProfileId;
    if (!currentProfileId) {
      await loadProfiles(activeRepoId);
      currentProfileId = useSftpStore.getState().activeProfileId;
    }
    if (!currentProfileId) {
      setViewMode("sftp");
      notify.info(t("sftp.selectProfileFirst", "Please configure an SFTP profile first"));
      return;
    }
    const profile = useSftpStore.getState().profiles.find((p) => p.id === currentProfileId);
    if (!profile || !repoPath) return;
    const paths = Array.from(selectedPaths);
    try {
      useSftpStore.setState({
        isTransferring: true,
        activeTransfer: {
          file: paths[0] || "",
          current: 0,
          total: 0,
          percent: 0,
          direction: "upload",
        },
      });
      const count = await ipc.sftp.uploadBatch(
        currentProfileId,
        repoPath,
        profile.remote_path,
        paths,
      );
      notify.success(
        t("sftp.uploadedCount", "Uploaded {{count}} file(s) to server.", { count }),
      );
      void useSftpStore.getState().markPendingRemoteTabReloads(repoPath, paths);
    } catch (err: unknown) {
      const msg = notify.fromError(err);
      if (!msg.toLowerCase().includes("cancel")) {
        notify.error(notify.humanize(msg));
      }
    } finally {
      useSftpStore.setState({ isTransferring: false, activeTransfer: null });
    }
  };

  const handleBatchDelete = async () => {
    const count = selectedPaths.size;
    if (count === 0 || !repoPath) return;
    const confirmed = await confirmAction({
      title: t("editor.deleteMultipleTitle", "Move {{count}} items to Trash", { count }),
      description: t(
        "editor.confirmDeleteMultiple",
        "Are you sure you want to move {{count}} selected items to Trash?",
        { count },
      ),
      confirmText: t("editor.moveToTrash", "Move to Trash"),
      variant: "danger",
    });
    if (!confirmed) return;

    try {
      const paths = Array.from(selectedPaths);
      await ipc.repos.deleteFiles(repoPath, paths);
      for (const p of paths) {
        closeTab(p);
      }
      notify.success(t("editor.deletedCount", "Moved {{count}} items to Trash", { count: paths.length }));
      setSelectedPaths(new Set());

      // Drop the deleted paths from the active search results immediately
      // so the list refreshes without waiting for the (async) directory
      // reload triggered below.
      if (paths.length > 0) {
        const removed = new Set(paths);
        setSearchMatches((prev) => (prev ? prev.filter((m) => !removed.has(m.path)) : prev));
      }

      void loadDirectory("");
      const currentExpanded = useEditorStore.getState().expandedFolders;
      for (const f of Object.keys(currentExpanded)) {
        if (f) void loadDirectory(f);
      }
      onRefresh?.();
    } catch (e) {
      console.error("Failed to delete selected files:", e);
      notify.error(e);
    }
  };

  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleItemCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
  const endIndex = Math.min(totalCount, startIndex + visibleItemCount);

  const visibleRows = flatVisibleRows.slice(startIndex, endIndex);
  const offsetY = startIndex * ROW_HEIGHT;

  return (
    <div
      ref={paneRef}
      tabIndex={-1}
      data-pane="explorer"
      onClickCapture={() => {
        isExplorerFocusedRef.current = true;
      }}
      onFocusCapture={() => {
        isExplorerFocusedRef.current = true;
      }}
      onBlur={(e) => {
        if (!paneRef.current?.contains(e.relatedTarget as Node)) {
          isExplorerFocusedRef.current = false;
        }
      }}
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-card/40 select-none outline-none"
    >
      {/* Explorer Header */}
      <header className="flex h-9 shrink-0 items-center justify-between border-b px-3">
        <div className="flex items-center gap-2 min-w-0">
          <FolderTree className="size-3.5 text-primary shrink-0" />
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground truncate">
            {t("workspace.explorer", "Explorer")}
          </span>
          {activeRepo && (
            <span className="text-[11px] text-muted-foreground truncate font-mono">
              ({activeRepo.name})
            </span>
          )}
        </div>

        {/* Action Toolbar */}
        <div className="flex items-center gap-1">
          {/* New File at Root */}
          <button
            onClick={() => {
              setCreatingType("file");
              setCreatingInDir("");
              setCreatingName("");
            }}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer transition-colors"
            title={t("editor.newFile", "New File")}
            aria-label="New File"
          >
            <FilePlus className="size-3.5" />
          </button>

          {/* New Folder at Root */}
          <button
            onClick={() => {
              setCreatingType("folder");
              setCreatingInDir("");
              setCreatingName("");
            }}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer transition-colors"
            title={t("editor.newFolder", "New Folder")}
            aria-label="New Folder"
          >
            <FolderPlus className="size-3.5" />
          </button>

          {/* Toggle Checkboxes */}
          <button
            onClick={() => setExplorerShowCheckboxes(!explorerShowCheckboxes)}
            className={cn(
              "rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer transition-colors",
              explorerShowCheckboxes && "text-primary bg-primary/10 hover:bg-primary/20",
            )}
            title={
              explorerShowCheckboxes
                ? t("editor.hideCheckboxes", "Hide Checkboxes")
                : t("editor.showCheckboxes", "Show Checkboxes")
            }
            aria-label={
              explorerShowCheckboxes
                ? t("editor.hideCheckboxes", "Hide Checkboxes")
                : t("editor.showCheckboxes", "Show Checkboxes")
            }
          >
            <CheckSquare className="size-3.5" />
          </button>

          {/* Expand All */}
          <button
            onClick={handleExpandAll}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer transition-colors"
            title={t("editor.expandAll", "Expand All")}
            aria-label="Expand All"
          >
            <FolderTree className="size-3.5" />
          </button>

          {/* Collapse All */}
          <button
            onClick={collapseAllFolders}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer transition-colors"
            title={t("editor.collapseAll", "Collapse All Folders")}
            aria-label="Collapse All"
          >
            <FolderMinus className="size-3.5" />
          </button>

          {/* Refresh Root */}
          <button
            onClick={() => {
              if (onRefresh) {
                onRefresh();
              } else {
                inFlightDirsRef.current.clear();
                void loadDirectory("");
                const openFolders = Object.keys(expandedFolders).filter((k) => expandedFolders[k]);
                for (const f of openFolders) {
                  void loadDirectory(f);
                }
              }
            }}
            disabled={rootLoading}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer disabled:opacity-50 transition-colors"
            title={t("actions.refresh", "Refresh")}
            aria-label="Refresh"
          >
            <RefreshCw className={cn("size-3.5", rootLoading && "animate-spin text-primary")} />
          </button>
        </div>
      </header>

      {/* Floating Transfer Progress Overlay */}
      <AnimatePresence>
        {isTransferring && activeTransfer && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="px-3 py-1.5 bg-primary/10 border-b border-primary/20 text-xs shrink-0 overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="flex items-center gap-1.5 truncate font-mono text-[11px] min-w-0 flex-1">
                <Loader2 className="size-3 animate-spin text-primary shrink-0" />
                <span className="font-semibold text-primary capitalize shrink-0">
                  {activeTransfer.direction === "upload" ? "Uploading" : "Downloading"}
                  {activeTransfer.total > 0 ? ` (${activeTransfer.current}/${activeTransfer.total}):` : ":"}
                </span>
                <span className="text-foreground truncate" title={activeTransfer.file}>
                  {activeTransfer.file}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {activeTransfer.total > 1 ? (
                  <div className="flex items-center gap-1 font-mono text-[10px]">
                    <span
                      className="text-muted-foreground bg-background/80 px-1.5 py-0.5 rounded border border-border/50"
                      title="Current file progress"
                    >
                      File: <span className="font-medium text-foreground">{activeTransfer.filePercent ?? activeTransfer.percent}%</span>
                    </span>
                    <span
                      className="text-primary font-semibold bg-primary/15 px-1.5 py-0.5 rounded border border-primary/30"
                      title="Overall total progress"
                    >
                      Total: {activeTransfer.percent}%
                    </span>
                  </div>
                ) : (
                  <span className="font-mono text-primary font-semibold text-[11px]">
                    {activeTransfer.percent}%
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void cancelTransfer()}
                  className="p-1 rounded text-destructive hover:bg-destructive/15 transition-colors cursor-pointer flex items-center justify-center"
                  title={t("sftp.cancelTransfer", "Cancel transfer")}
                >
                  <X className="size-3" />
                </button>
              </div>
            </div>
            <div className="w-full h-1 rounded-full bg-primary/20 overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-200 rounded-full"
                style={{ width: `${Math.max(5, activeTransfer.percent)}%` }}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Filter / Search Bar */}
      <div className="border-b px-2.5 py-1.5 bg-muted/20">
        <div className="relative flex items-center">
          <Search className="absolute left-2 size-3 text-muted-foreground/60 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t("editor.filterFiles", "Filter files (Ctrl+P / ⌘P)...")}
            className="w-full rounded border border-input/60 bg-background/80 pl-6 pr-6 py-0.5 text-xs outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50 transition-colors"
          />
          {searching && (
            <Loader2 className="absolute right-6 size-3 animate-spin text-primary" />
          )}
          {searchQuery && (
            <button
              onClick={() => setSearchQuery("")}
              className="absolute right-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
              title={t("common.clear", "Clear")}
            >
              <X className="size-3" />
            </button>
          )}
        </div>
      </div>

      {/* Batch Action Bar */}
      {selectedPaths.size > 0 && (
        <div className="flex items-center justify-between px-2.5 py-1 bg-primary/10 border-b border-primary/20 text-xs shrink-0 animate-in slide-in-from-top-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="font-semibold text-primary font-mono text-[11px] truncate">
              {t("sftp.selectedItems", "{{count}} items selected", { count: selectedPaths.size })}
            </span>
            <button
              onClick={() => setSelectedPaths(new Set())}
              className="text-muted-foreground hover:text-foreground cursor-pointer p-0.5"
              title={t("common.clear", "Clear")}
            >
              <X className="size-3" />
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={handleBatchUpload}
              className="flex items-center gap-1.5 h-6 px-2 py-0.5 rounded border border-border/70 bg-background/80 hover:bg-accent text-foreground text-[11px] font-medium transition-all shadow-2xs cursor-pointer whitespace-nowrap"
              title={t("sftp.uploadSelected", "Upload to Server")}
            >
              <ArrowUpRight className="size-3 text-primary shrink-0" />
              <span>{t("sftp.upload", "Upload")}</span>
            </button>
            <button
              onClick={handleBatchDelete}
              className="flex items-center gap-1.5 h-6 px-2 py-0.5 rounded border border-border/70 bg-background/80 hover:border-destructive/40 hover:bg-destructive/10 text-muted-foreground hover:text-destructive text-[11px] font-medium transition-all shadow-2xs cursor-pointer whitespace-nowrap"
              title={t("common.delete", "Delete")}
            >
              <Trash2 className="size-3 shrink-0" />
              <span>{t("common.delete", "Delete")}</span>
            </button>
          </div>
        </div>
      )}

      {/* Selection / Status Summary Bar */}
      {explorerShowCheckboxes && flatVisibleRows.length > 0 && (
        <div className="flex items-center justify-between px-2.5 py-1 bg-muted/20 border-b border-border/40 text-[11px] text-muted-foreground shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <div
              role="checkbox"
              aria-checked={allVisibleSelected}
              onClick={toggleSelectAll}
              className={cn(
                "flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors",
                allVisibleSelected
                  ? "border-primary bg-primary text-primary-foreground"
                  : someVisibleSelected
                    ? "border-primary bg-primary/20 text-primary"
                    : "border-muted-foreground/40 hover:border-muted-foreground bg-background",
              )}
              title="Select / Deselect all visible"
            >
              {allVisibleSelected ? (
                <Check className="size-2.5 stroke-[2.5]" />
              ) : someVisibleSelected ? (
                <Minus className="size-2.5 stroke-[2.5]" />
              ) : null}
            </div>
            <CheckCheck className="size-3.5 text-primary shrink-0" />
            <span className="truncate">
              {t("editor.showingFilesCount", "{{count}} items", {
                count: flatVisibleRows.filter((r) => r.node).length,
              })}
            </span>
          </div>
        </div>
      )}

      {/* Tree Content (High-Performance DOM Virtualization) */}
      <div
        ref={scrollContainerRef}
        tabIndex={-1}
        data-drop-zone="explorer"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onDragOver={handleDragOverContainer}
        onDragLeave={handleDragLeaveContainer}
        onDrop={(e) => void handleDropOnFolder("", e)}
        onContextMenu={(e) => {
          if (e.target === scrollContainerRef.current) {
            e.preventDefault();
            setContextMenu({ x: e.clientX, y: e.clientY, isBackground: true });
          }
        }}
        onClick={(e) => {
          if (e.target === scrollContainerRef.current) {
            setSelectedPaths(new Set());
          }
        }}
        className={cn(
          "flex-1 overflow-y-auto overflow-x-hidden p-0 scrollbar-thin relative transition-colors outline-none",
          effectiveDropFolder === "" && "bg-primary/5 ring-1 ring-inset ring-primary/40",
        )}
      >
        {/* Inline Create Input at Root level */}
        {creatingInDir === "" && creatingType !== null && (
          <div className="flex items-center gap-1.5 px-2 py-1 text-xs border-b border-border/40 bg-muted/20">
            <span className="w-4 shrink-0" />
            <FileIcon name={creatingName || "new"} isDir={creatingType === "folder"} />
            <input
              ref={inputRef}
              type="text"
              value={creatingName}
              placeholder={
                creatingType === "folder"
                  ? t("editor.folderName", "folder_name")
                  : t("editor.fileName", "file_name.ext")
              }
              onChange={(e) => setCreatingName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitCreate();
                if (e.key === "Escape") setCreatingType(null);
              }}
              onBlur={() => void submitCreate()}
              className="flex-1 min-w-0 bg-background border border-primary rounded px-1.5 py-0.5 text-xs font-mono outline-none text-foreground h-5"
            />
          </div>
        )}

        {/* Search Results Summary Header */}
        {searchQuery && searchMatches !== null && (
          <div className="px-3 py-1 text-[11px] font-mono text-muted-foreground border-b border-border/40 bg-muted/30">
            {t("editor.searchResults", "{{count}} match(es)", { count: searchMatches.length })}
          </div>
        )}

        {/* Empty / Loading States */}
        {searchQuery ? (
          searchMatches === null || searching ? (
            <div className="flex items-center justify-center p-6 text-xs text-muted-foreground gap-2">
              <Loader2 className="size-3.5 animate-spin text-primary" />
              <span>{t("common.searching", "Searching...")}</span>
            </div>
          ) : searchMatches.length === 0 ? (
            <div className="flex flex-col items-center justify-center p-6 text-center text-xs text-muted-foreground">
              <Search className="size-6 opacity-40 mb-2" />
              <p>{t("editor.noMatchingFiles", 'No files match "{{query}}"', { query: searchQuery })}</p>
            </div>
          ) : null
        ) : rootLoading && (dirMap[""] ?? []).length === 0 ? (
          <div className="flex items-center justify-center p-6 text-xs text-muted-foreground gap-2">
            <Loader2 className="size-3.5 animate-spin text-primary" />
            <span>{t("common.loading", "Loading...")}</span>
          </div>
        ) : (dirMap[""] ?? []).length === 0 ? (
          <div className="flex flex-col items-center justify-center p-6 text-center text-xs text-muted-foreground">
            <FolderTree className="size-6 opacity-40 mb-2" />
            <p>{t("editor.emptyFolder", "No files found in workspace")}</p>
          </div>
        ) : null}

        {/* Virtualized List Container (Renders 20,000 files in 0.05ms seamlessly) */}
        {totalCount > 0 && (
          <div
            style={{
              height: `${totalHeight}px`,
              position: "relative",
              width: "100%",
            }}
          >
            <div
              style={{
                transform: `translateY(${offsetY}px)`,
                position: "absolute",
                left: 0,
                right: 0,
                top: 0,
              }}
            >
              {visibleRows.map((row) => {
                if (row.isMoreRow) {
                  const { folderPath = "", displayedCount = 0, totalCount = 0, depth } = row;
                  const remaining = totalCount - displayedCount;
                  const nextChunk = Math.min(remaining, 200);
                  const isFullyExpanded = displayedCount >= totalCount;

                  return (
                    <div
                      key={`more-${folderPath}`}
                      style={{
                        paddingLeft: `${Math.max(6, depth * 14 + 6)}px`,
                        height: `${ROW_HEIGHT}px`,
                      }}
                      className="flex items-center gap-1.5 pr-2 text-xs select-none"
                    >
                      {!isFullyExpanded && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setFolderLimits((prev) => ({
                              ...prev,
                              [folderPath]: (prev[folderPath] ?? 100) + 200,
                            }));
                          }}
                          className="flex items-center gap-1 px-2 py-0.5 rounded bg-muted/70 hover:bg-accent text-primary text-[11px] font-medium border border-border/50 hover:border-primary/40 transition-colors cursor-pointer"
                        >
                          <span>+{nextChunk.toLocaleString()} more</span>
                          <span className="text-[10px] text-muted-foreground font-mono">
                            ({displayedCount.toLocaleString()}/{totalCount.toLocaleString()})
                          </span>
                        </button>
                      )}

                      {!isFullyExpanded && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setFolderLimits((prev) => ({
                              ...prev,
                              [folderPath]: totalCount,
                            }));
                          }}
                          className="px-1.5 py-0.5 rounded hover:bg-muted text-[10px] text-muted-foreground hover:text-foreground underline transition-colors cursor-pointer"
                        >
                          {t("editor.loadAllCount", "Load all ({{count}})", { count: totalCount })}
                        </button>
                      )}

                      {(displayedCount > 100 || isFullyExpanded) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setFolderLimits((prev) => {
                              const next = { ...prev };
                              delete next[folderPath];
                              return next;
                            });
                          }}
                          className="px-1.5 py-0.5 rounded hover:bg-muted text-[10px] text-muted-foreground hover:text-foreground underline transition-colors cursor-pointer"
                          title={t("editor.collapseCount", "Collapse to default")}
                        >
                          {t("editor.collapse", "Collapse")}
                        </button>
                      )}
                    </div>
                  );
                }

                const node = row.node;
                if (!node) return null;
                const depth = row.depth;

                const isExpanded = Boolean(expandedFolders[node.path]);
                const isActive = activeTabPath
                  ? pathsEqual(node.path, activeTabPath)
                  : false;
                const isCreatingHere = creatingInDir === node.path && creatingType !== null;
                const isRenaming = renamingNode?.path === node.path;
                const isLoading = Boolean(loadingDirs[node.path]);
                const isSelected = selectedPaths.has(node.path);
                const isCut = isItemCut("local", node.path, repoPath);
                const nodeTargetFolder = node.isDir
                  ? node.path
                  : node.path.includes("/")
                    ? node.path.substring(0, node.path.lastIndexOf("/"))
                    : "";
                const isFolderTarget =
                  effectiveDropFolder !== null &&
                  node.isDir &&
                  effectiveDropFolder === node.path;
                const isParentFolderTarget =
                  effectiveDropFolder !== null &&
                  !node.isDir &&
                  effectiveDropFolder === nodeTargetFolder;

                return (
                  <div
                    key={node.path}
                    data-folder-path={nodeTargetFolder}
                    data-is-dir={node.isDir ? "true" : "false"}
                    data-node-path={node.path}
                    className="flex flex-col"
                  >
                    <div
                      data-folder-path={nodeTargetFolder}
                      data-is-dir={node.isDir ? "true" : "false"}
                      data-node-path={node.path}
                      draggable={!isRenaming}
                      onDragStart={(e) => handleDragStart(e, node)}
                      onDragEnd={handleDragEnd}
                      onDragOver={(e) => handleDragOverNode(e, node)}
                      onDrop={(e) =>
                        void handleDropOnFolder(
                          node.isDir
                            ? node.path
                            : node.path.includes("/")
                              ? node.path.substring(0, node.path.lastIndexOf("/"))
                              : "",
                          e,
                        )
                      }
                      onClick={(e) => handleFileClick(node, e)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.ctrlKey || e.metaKey) {
                          setSelectedPaths((prev) => {
                            const next = new Set(prev);
                            next.add(node.path);
                            return next;
                          });
                        } else {
                          if (!selectedPaths.has(node.path)) {
                            setSelectedPaths(new Set([node.path]));
                          }
                        }
                        setContextMenu({ x: e.clientX, y: e.clientY, node });
                      }}
                      style={{
                        paddingLeft: `${Math.max(6, depth * 14 + 6)}px`,
                        height: `${ROW_HEIGHT}px`,
                      }}
                      className={cn(
                        "group relative flex items-center gap-1.5 pr-2 text-xs select-none cursor-pointer transition-colors rounded-xs",
                        isCut && "opacity-40 line-through/none grayscale-[30%]",
                        isFolderTarget && "bg-primary/10 ring-1 ring-inset ring-primary/60 text-primary font-medium",
                        isParentFolderTarget && "bg-primary/5",
                        isSelected
                          ? "bg-primary/15 text-primary font-medium border-l-2 border-l-primary"
                          : isActive
                            ? "text-primary/90 font-medium"
                            : "hover:bg-accent/50 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {/* Checkbox (conditional) */}
                      {explorerShowCheckboxes && (
                        <div
                          role="checkbox"
                          aria-checked={isSelected}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelectPath(node.path);
                          }}
                          className={cn(
                            "flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors",
                            isSelected
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-muted-foreground/40 hover:border-muted-foreground bg-background",
                          )}
                        >
                          {isSelected && <Check className="size-2.5 stroke-[2.5]" />}
                        </div>
                      )}

                      {/* Chevron for directories */}
                      {node.isDir ? (
                        <span
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!e.ctrlKey && !e.metaKey) {
                              setSelectedPaths(new Set([node.path]));
                            }
                            handleToggleFolder(node.path);
                          }}
                          className="p-0.5 rounded hover:bg-muted/50 text-muted-foreground flex items-center justify-center size-4"
                        >
                          {isLoading ? (
                            <Loader2 className="size-3 animate-spin text-primary" />
                          ) : isExpanded ? (
                            <ChevronDown className="size-3" />
                          ) : (
                            <ChevronRight className="size-3" />
                          )}
                        </span>
                      ) : (
                        <span className="w-4 shrink-0" />
                      )}

                      {/* File / Folder Icon */}
                      <FileIcon
                        name={node.name}
                        isDir={node.isDir}
                        isOpen={isExpanded || isFolderTarget}
                      />

                      {/* Name or inline rename input */}
                      {isRenaming ? (
                        <input
                          ref={inputRef}
                          type="text"
                          value={renamingName}
                          onChange={(e) => setRenamingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void submitRename();
                            if (e.key === "Escape") setRenamingNode(null);
                          }}
                          onBlur={() => void submitRename()}
                          onClick={(e) => e.stopPropagation()}
                          className="flex-1 min-w-0 bg-background border border-primary rounded px-1 text-xs font-mono outline-none text-foreground h-5"
                        />
                      ) : (
                        <span className="truncate flex-1 font-mono text-[11px] text-foreground">
                          {node.name}
                        </span>
                      )}

                      {/* Transferring spinner indicator for individual file or folder */}
                      {isTransferring &&
                        activeTransfer &&
                        (() => {
                          const cleanNodePath = cleanPath(node.path);
                          const isExact = pathsEqual(activeTransfer.file, cleanNodePath);
                          const isChild = cleanPath(activeTransfer.file).startsWith(cleanNodePath + "/");
                          if (!isExact && !isChild) return null;
                          const percentToShow = isExact
                            ? (activeTransfer.filePercent ?? activeTransfer.percent)
                            : activeTransfer.percent;
                          return (
                            <div className="flex items-center gap-1 text-[10px] text-primary shrink-0 animate-pulse font-mono">
                              <Loader2 className="size-3 animate-spin" />
                              <span>{percentToShow}%</span>
                            </div>
                          );
                        })()}

                      {/* Three-dots trigger for context menu */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedPaths(new Set([node.path]));
                          setContextMenu({ x: e.clientX, y: e.clientY, node });
                        }}
                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-muted/60 text-muted-foreground hover:text-foreground transition-opacity"
                        title={t("common.actions", "Actions")}
                      >
                        <MoreVertical className="size-3" />
                      </button>
                    </div>

                    {/* Inline Create Input directly under expanded folder */}
                    {node.isDir && isExpanded && isCreatingHere && (
                      <div
                        style={{
                          paddingLeft: `${(depth + 1) * 14 + 6}px`,
                          height: `${ROW_HEIGHT}px`,
                        }}
                        className="flex items-center gap-1.5 pr-2 text-xs bg-muted/20"
                      >
                        <span className="w-4 shrink-0" />
                        <FileIcon
                          name={creatingName || "new"}
                          isDir={creatingType === "folder"}
                        />
                        <input
                          ref={inputRef}
                          type="text"
                          value={creatingName}
                          placeholder={
                            creatingType === "folder"
                              ? t("editor.folderName", "folder_name")
                              : t("editor.fileName", "file_name.ext")
                          }
                          onChange={(e) => setCreatingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void submitCreate();
                            if (e.key === "Escape") setCreatingType(null);
                          }}
                          onBlur={() => void submitCreate()}
                          className="flex-1 min-w-0 bg-background border border-primary rounded px-1.5 py-0.5 text-xs font-mono outline-none text-foreground h-5"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Real-time drop destination indicator banner */}
        {effectiveDropFolder !== null && (
          <div className="sticky bottom-1 mx-2 p-1.5 rounded-md border border-primary/40 bg-background/95 backdrop-blur-sm shadow-md text-xs flex items-center justify-between z-10 animate-in slide-in-from-bottom-2">
            <div className="flex items-center gap-1.5 min-w-0 truncate">
              <Folder className="size-3.5 text-primary shrink-0" />
              <span className="text-[11px] text-muted-foreground truncate">
                {t("editor.droppingTo", "Target:")}{" "}
                <span className="font-mono font-semibold text-foreground">
                  {effectiveDropFolder ? `/${effectiveDropFolder}` : "/ (Root)"}
                </span>
              </span>
            </div>
            <span className="text-[10px] text-primary font-medium px-1.5 py-0.5 rounded bg-primary/10 shrink-0">
              {effectiveDropFolder ? t("editor.subfolder", "Folder") : t("editor.rootFolder", "Root")}
            </span>
          </div>
        )}
      </div>

      {/* Context Menu (Single or Multi-select) */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          onClick={(e) => e.stopPropagation()}
          style={contextMenuStyle}
          className="fixed z-50 min-w-[185px] max-h-[calc(100vh-16px)] overflow-y-auto rounded-md border bg-popover p-1 shadow-lg text-xs"
        >
          {contextMenu.isBackground ? (
            <>
              {/* New File at Root */}
              <button
                onClick={() => {
                  setCreatingType("file");
                  setCreatingInDir("");
                  setCreatingName("");
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <FilePlus className="size-3.5 text-blue-500" />
                <span>{t("editor.newFile", "New File...")}</span>
              </button>

              {/* New Folder at Root */}
              <button
                onClick={() => {
                  setCreatingType("folder");
                  setCreatingInDir("");
                  setCreatingName("");
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <FolderPlus className="size-3.5 text-amber-500" />
                <span>{t("editor.newFolder", "New Folder...")}</span>
              </button>

              <div className="my-1 border-t" />

              {/* Paste into Root */}
              <button
                onClick={() => {
                  setContextMenu(null);
                  void handlePaste("");
                }}
                className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <ClipboardPaste className="size-3.5 text-primary" />
                  <span>{t("editor.paste", "Paste")}</span>
                </div>
                <span className="text-[10px] text-muted-foreground font-mono">Ctrl+V</span>
              </button>

              <div className="my-1 border-t" />

              {/* Refresh */}
              <button
                onClick={() => {
                  setContextMenu(null);
                  onRefresh?.();
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <RefreshCw className="size-3.5 text-muted-foreground" />
                <span>{t("actions.refresh", "Refresh")}</span>
              </button>
            </>
          ) : selectedPaths.size > 1 ? (
            <>
              {/* Header showing selected count */}
              <div className="px-2 py-1 text-[10px] font-semibold text-muted-foreground uppercase tracking-wider border-b mb-1">
                {t("sftp.selectedItems", "{{count}} items selected", {
                  count: selectedPaths.size,
                })}
              </div>

              {/* Copy Selected Files */}
              <button
                onClick={() => {
                  setContextMenu(null);
                  void handleCopy(false);
                }}
                className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <Copy className="size-3.5 text-muted-foreground" />
                  <span>{t("editor.copy", "Copy")} ({selectedPaths.size})</span>
                </div>
                <span className="text-[10px] text-muted-foreground font-mono">Ctrl+C</span>
              </button>

              {/* Cut Selected Files */}
              <button
                onClick={() => {
                  setContextMenu(null);
                  void handleCopy(true);
                }}
                className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <Scissors className="size-3.5 text-muted-foreground" />
                  <span>{t("editor.cut", "Cut")} ({selectedPaths.size})</span>
                </div>
                <span className="text-[10px] text-muted-foreground font-mono">Ctrl+X</span>
              </button>

              <div className="my-1 border-t" />

              {/* Upload all selected to SFTP */}
              <button
                onClick={async () => {
                  setContextMenu(null);
                  let currentProfileId = activeProfileId;
                  if (!currentProfileId) {
                    await loadProfiles(activeRepoId);
                    currentProfileId = useSftpStore.getState().activeProfileId;
                  }
                  if (!currentProfileId) {
                    setViewMode("sftp");
                    notify.info(t("sftp.selectProfileFirst", "Please configure an SFTP profile first"));
                    return;
                  }
                  const profile = useSftpStore.getState().profiles.find((p) => p.id === currentProfileId);
                  if (!profile) return;
                  const paths = Array.from(selectedPaths);
                  try {
                    useSftpStore.setState({
                      isTransferring: true,
                      activeTransfer: {
                        file: paths[0] || "",
                        current: 0,
                        total: 0,
                        percent: 0,
                        direction: "upload",
                      },
                    });
                    const count = await ipc.sftp.uploadBatch(
                      currentProfileId,
                      repoPath,
                      profile.remote_path,
                      paths,
                    );
                    notify.success(`Uploaded ${count} file(s) to server.`);
                    void useSftpStore.getState().markPendingRemoteTabReloads(repoPath, paths);
                  } catch (err: unknown) {
                    const msg = notify.fromError(err);
                    if (!msg.toLowerCase().includes("cancel")) {
                      notify.error(notify.humanize(msg));
                    }
                  } finally {
                    useSftpStore.setState({ isTransferring: false, activeTransfer: null });
                  }
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent text-primary cursor-pointer"
              >
                <ArrowUpRight className="size-3.5 text-primary" />
                <span>
                  {t("sftp.uploadSelected", "Upload to Server")} ({selectedPaths.size})
                </span>
              </button>

              {/* Copy Multiple Relative Paths */}
              <button
                onClick={() => {
                  const text = Array.from(selectedPaths).join("\n");
                  void navigator.clipboard.writeText(text);
                  notify.info(t("editor.copiedPath", "Paths copied to clipboard"));
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <Copy className="size-3.5 text-muted-foreground" />
                <span>{t("editor.copyPath", "Copy Relative Path")} ({selectedPaths.size})</span>
              </button>

              {/* Add Multiple to .gitignore */}
              <button
                onClick={async () => {
                  setContextMenu(null);
                  if (!repoPath) return;
                  try {
                    const paths = Array.from(selectedPaths);
                    for (const p of paths) {
                      await ipc.repos.ignorePath(repoPath, p);
                    }
                    notify.success(
                      t("actions.addedMultipleToGitignore", "Added {{count}} items to .gitignore", {
                        count: paths.length,
                      }),
                    );
                    onRefresh?.();
                  } catch (e) {
                    notify.error(e);
                  }
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <FileX className="size-3.5 text-muted-foreground" />
                <span>{t("actions.addToGitignore", "Add to .gitignore")} ({selectedPaths.size})</span>
              </button>

              {/* Add Multiple to SFTP Ignore */}
              <button
                onClick={async () => {
                  setContextMenu(null);
                  const paths = Array.from(selectedPaths);
                  for (const p of paths) {
                    await useSftpStore.getState().addIgnorePattern(p);
                  }
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <FolderMinus className="size-3.5 text-muted-foreground" />
                <span>{t("sftp.addToIgnore", "Add to SFTP Ignore")} ({selectedPaths.size})</span>
              </button>

              <div className="my-1 border-t" />

              {/* Delete Multiple */}
              <button
                onClick={async () => {
                  setContextMenu(null);
                  const count = selectedPaths.size;
                  const confirmed = await confirmAction({
                    title: t("editor.deleteMultipleTitle", "Move {{count}} items to Trash", { count }),
                    description: t(
                      "editor.confirmDeleteMultiple",
                      "Are you sure you want to move {{count}} selected items to Trash?",
                      { count },
                    ),
                    confirmText: t("editor.moveToTrash", "Move to Trash"),
                    variant: "danger",
                  });
                  if (!confirmed || !repoPath) return;

                  try {
                    const paths = Array.from(selectedPaths);
                    await ipc.repos.deleteFiles(repoPath, paths);
                    for (const p of paths) {
                      closeTab(p);
                    }
                    notify.success(t("common.deletedCount", "Deleted {{count}} items", { count: paths.length }));
                    setSelectedPaths(new Set());

                    // Drop deleted paths from any active search results so
                    // the list refreshes immediately instead of waiting for
                    // the directory reloads below.
                    if (paths.length > 0) {
                      const removed = new Set(paths);
                      setSearchMatches((prev) => (prev ? prev.filter((m) => !removed.has(m.path)) : prev));
                    }

                    void loadDirectory("");
                    const currentExpanded = useEditorStore.getState().expandedFolders;
                    for (const f of Object.keys(currentExpanded)) {
                      if (f) void loadDirectory(f);
                    }
                  } catch (e) {
                    console.error("Failed to delete selected files:", e);
                    notify.error(e);
                  }
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-destructive hover:bg-accent cursor-pointer"
              >
                <Trash2 className="size-3.5" />
                <span>{t("common.delete", "Delete")} ({selectedPaths.size})</span>
              </button>
            </>
          ) : contextMenu.node ? (
            (() => {
              const node = contextMenu.node!;
              return (
            <>
              {/* New File / Folder inside this folder */}
              {node.isDir ? (
                <>
                  <button
                    onClick={() => {
                      setCreatingType("file");
                      setCreatingInDir(node.path);
                      setFolderExpanded(node.path, true);
                      if (!dirMap[node.path]) {
                        void loadDirectory(node.path);
                      }
                      setCreatingName("");
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
                  >
                    <FilePlus className="size-3.5 text-blue-500" />
                    <span>{t("editor.newFile", "New File...")}</span>
                  </button>
                  <button
                    onClick={() => {
                      setCreatingType("folder");
                      setCreatingInDir(node.path);
                      setFolderExpanded(node.path, true);
                      if (!dirMap[node.path]) {
                        void loadDirectory(node.path);
                      }
                      setCreatingName("");
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
                  >
                    <FolderPlus className="size-3.5 text-amber-500" />
                    <span>{t("editor.newFolder", "New Folder...")}</span>
                  </button>
                  <div className="my-1 border-t" />
                </>
              ) : (
                <>
                  {onViewDiff && (
                    <button
                      onClick={() => {
                        onViewDiff(node.path);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
                    >
                      <GitCompare className="size-3.5 text-purple-500" />
                      <span>{t("editor.viewDiff", "View Git Diff")}</span>
                    </button>
                  )}
                </>
              )}

              {/* Copy */}
              <button
                onClick={() => {
                  setContextMenu(null);
                  void handleCopy(false, [node.path]);
                }}
                className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <Copy className="size-3.5 text-muted-foreground" />
                  <span>{t("editor.copy", "Copy")}</span>
                </div>
                <span className="text-[10px] text-muted-foreground font-mono">Ctrl+C</span>
              </button>

              {/* Cut */}
              <button
                onClick={() => {
                  setContextMenu(null);
                  void handleCopy(true, [node.path]);
                }}
                className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <Scissors className="size-3.5 text-muted-foreground" />
                  <span>{t("editor.cut", "Cut")}</span>
                </div>
                <span className="text-[10px] text-muted-foreground font-mono">Ctrl+X</span>
              </button>

              {/* Paste */}
              <button
                onClick={() => {
                  const target = node.isDir
                    ? node.path
                    : node.path.includes("/")
                      ? node.path.substring(0, node.path.lastIndexOf("/"))
                      : "";
                  setContextMenu(null);
                  void handlePaste(target);
                }}
                className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <ClipboardPaste className="size-3.5 text-primary" />
                  <span>{t("editor.paste", "Paste")}</span>
                </div>
                <span className="text-[10px] text-muted-foreground font-mono">Ctrl+V</span>
              </button>

              <div className="my-1 border-t" />

              {/* Rename */}
              <button
                onClick={() => {
                  setRenamingNode(node);
                  setRenamingName(node.name);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <Pencil className="size-3.5 text-muted-foreground" />
                <span>{t("common.rename", "Rename...")}</span>
              </button>

              {/* Reveal in OS File Explorer */}
              <button
                onClick={async () => {
                  try {
                    await ipc.repos.openInFileManager(repoPath, node.path);
                  } catch (e) {
                    notify.error(e);
                  }
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <FolderOpen className="size-3.5 text-amber-500" />
                <span>{t("actions.revealInExplorer", "Reveal in Explorer")}</span>
              </button>

              {/* Copy Relative Path */}
              <button
                onClick={() => {
                  void navigator.clipboard.writeText(node.path);
                  notify.info(t("editor.copiedPath", "Path copied to clipboard"));
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <Copy className="size-3.5 text-muted-foreground" />
                <span>{t("editor.copyPath", "Copy Relative Path")}</span>
              </button>

              {/* Add to .gitignore */}
              <button
                onClick={async () => {
                  setContextMenu(null);
                  if (!repoPath) return;
                  try {
                    const pattern = node.isDir ? `${node.path}/` : node.path;
                    await ipc.repos.ignorePath(repoPath, pattern);
                    notify.success(
                      t("actions.ignoreSuccess", "Added {{pattern}} to .gitignore", {
                        pattern,
                      }),
                    );
                    onRefresh?.();
                  } catch (e) {
                    notify.error(e);
                  }
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <FileX className="size-3.5 text-muted-foreground" />
                <span>{t("actions.addToGitignore", "Add to .gitignore")}</span>
              </button>

              {/* Add to SFTP Ignore */}
              <button
                onClick={async () => {
                  setContextMenu(null);
                  await useSftpStore.getState().addIgnorePattern(node.path);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent cursor-pointer"
              >
                <FolderMinus className="size-3.5 text-muted-foreground" />
                <span>{t("sftp.addToIgnore", "Add to SFTP Ignore")}</span>
              </button>

              {/* SFTP Upload / Sync */}
              <button
                onClick={async () => {
                  setContextMenu(null);
                  let currentProfileId = activeProfileId;
                  if (!currentProfileId) {
                    await loadProfiles(activeRepoId);
                    currentProfileId = useSftpStore.getState().activeProfileId;
                  }
                  if (!currentProfileId) {
                    setViewMode("sftp");
                    notify.info(t("sftp.selectProfileFirst", "Please configure an SFTP profile first"));
                    return;
                  }
                  await uploadSingle(repoPath, node.path);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent text-primary cursor-pointer"
              >
                <ArrowUpRight className="size-3.5 text-primary" />
                <span>{t("sftp.uploadToSftp", "Upload to SFTP Server")}</span>
              </button>

              <div className="my-1 border-t" />

              {/* Delete */}
              <button
                onClick={() => {
                  setContextMenu(null);
                  void handleDelete(node);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-destructive hover:bg-accent cursor-pointer"
              >
                <Trash2 className="size-3.5" />
                <span>{t("common.delete", "Delete")}</span>
              </button>
            </>
              );
            })()
          ) : null}
        </div>
      )}
    </div>
  );
}
