import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  Folder,
  FilePlus,
  FolderPlus,
  Trash2,
  Download,
  RefreshCw,
  Search,
  X,
  ChevronRight,
  ChevronDown,
  CheckCheck,
  Check,
  Minus,
  CheckSquare,
  FolderTree,
  FolderMinus,
  FileCode2,
  Copy,
  Pencil,
  MoreVertical,
  Loader2,
  FileX,
} from "lucide-react";
import { FileIcon } from "@/features/editor/fileIcons";
import { confirmAction } from "@/lib/confirm";
import { useSftpStore } from "./store";
import { useSettingsStore } from "@/app/settings";
import { useEditorStore, isImagePath } from "@/features/editor/store";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { SftpRemoteItem } from "@/lib/ipc";

interface SftpRemoteTreeProps {
  localBase: string;
}

interface FlatRemoteRow {
  item?: SftpRemoteItem;
  depth: number;
  isMoreRow?: boolean;
  folderPath?: string;
  displayedCount?: number;
  totalCount?: number;
}

interface ContextMenuState {
  x: number;
  y: number;
  item: SftpRemoteItem;
}

const ROW_HEIGHT = 26; // 26px fixed row height for DOM virtualization
const OVERSCAN = 10;
const DEFAULT_FOLDER_LIMIT = 100;

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

export function SftpRemoteTree({ localBase }: SftpRemoteTreeProps) {
  const { t } = useTranslation();
  const {
    activeProfileId,
    profiles,
    isScanning,
    isTransferring,
    downloadSingle,
    addIgnorePattern,
    remoteDirCacheByProfile,
    remoteExpandedByProfile,
    remoteFolderLimitsByProfile,
    setRemoteDirCache,
    setRemoteExpanded,
    setRemoteAllExpanded,
    setRemoteFolderLimit,
  } = useSftpStore();

  const sftpRemoteTreeShowCheckboxes = useSettingsStore((s) => s.sftpRemoteTreeShowCheckboxes);
  const setSftpRemoteTreeShowCheckboxes = useSettingsStore((s) => s.setSftpRemoteTreeShowCheckboxes);

  const activeProfile = profiles.find((p) => p.id === activeProfileId);
  const rootRemotePath = (activeProfile?.remote_path || "/").replace(/\\/g, "/");

  const activeTabPath = useEditorStore((s) => s.activeRemoteTabPath);

  // Profile-specific cached directory tree
  const dirMap = useMemo(
    () => (activeProfileId ? remoteDirCacheByProfile[activeProfileId] ?? {} : {}),
    [activeProfileId, remoteDirCacheByProfile],
  );

  const expandedFolders = useMemo(() => {
    if (!activeProfileId) return { [rootRemotePath]: true };
    return remoteExpandedByProfile[activeProfileId] ?? { [rootRemotePath]: true };
  }, [activeProfileId, rootRemotePath, remoteExpandedByProfile]);

  const folderLimits = useMemo(
    () => (activeProfileId ? remoteFolderLimitsByProfile[activeProfileId] ?? {} : {}),
    [activeProfileId, remoteFolderLimitsByProfile],
  );

  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});

  // Selection & Search state
  const [searchQuery, setSearchQuery] = useState("");
  // Debounced copy of the search query used for the actual filtering in
  // `flatVisibleRows`. Typing in the input updates `searchQuery` immediately
  // (so the text appears instantly) but the heavy per-keystroke filtering
  // that walks the entire `dirMap` only runs after the user pauses typing.
  // This matches the local Explorer's behaviour where the input stays
  // responsive while search results refresh asynchronously.
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  // `isSearching` is true between the moment the user types a non-empty
  // query and the moment `flatVisibleRows` finishes recomputing. This is
  // what we render as the "Searching..." spinner state, mirroring the
  // local Explorer's behaviour so both panes feel identical.
  const [isSearching, setIsSearching] = useState(false);
  const [selectedRemotePaths, setSelectedRemotePaths] = useState<Set<string>>(new Set());
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // Inline creation state (file or folder)
  const [creatingType, setCreatingType] = useState<"file" | "folder" | null>(null);
  const [creatingInDir, setCreatingInDir] = useState<string | null>(null);
  const [creatingName, setCreatingName] = useState("");

  // Renaming state
  const [renamingItem, setRenamingItem] = useState<SftpRemoteItem | null>(null);
  const [renamingName, setRenamingName] = useState("");
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const createInputRef = useRef<HTMLInputElement | null>(null);

  // Loading indicator for remote file open
  const [openingFilePath, setOpeningFilePath] = useState<string | null>(null);

  // Virtual scrolling state
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const inFlightDirsRef = useRef<Set<string>>(new Set());

  // Measure viewport height dynamically
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const updateHeight = () => setViewportHeight(el.clientHeight || 600);
    updateHeight();

    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Close context menu on outside click
  useEffect(() => {
    const handleOutsideClick = () => setContextMenu(null);
    window.addEventListener("click", handleOutsideClick);
    return () => window.removeEventListener("click", handleOutsideClick);
  }, []);

  // Clear selections and context menus when switching profile or repo
  useEffect(() => {
    setSelectedRemotePaths(new Set());
    setContextMenu(null);
    setCreatingType(null);
    setRenamingItem(null);
  }, [activeProfileId, localBase]);

  // Focus rename input on start
  useEffect(() => {
    if (renamingItem) {
      setTimeout(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      }, 50);
    }
  }, [renamingItem]);

  // Focus create input on start
  useEffect(() => {
    if (creatingType !== null) {
      setTimeout(() => {
        createInputRef.current?.focus();
        createInputRef.current?.select();
      }, 50);
    }
  }, [creatingType]);

  // Debounce the search query so the heavy `flatVisibleRows` recomputation
  // (which walks every cached remote directory) does not block the input on
  // every keystroke. The input itself stays bound to `searchQuery` for
  // instant typing feedback, mirroring the local Explorer's debounced
  // scan approach.
  useEffect(() => {
    const hasInput = !!searchQuery.trim();
    const inSync = searchQuery.trim() === debouncedSearchQuery.trim();
    // Show "Searching…" while there's text in the input but it hasn't been
    // picked up by the debounced filter yet. Once both values match, the
    // filter has finished and we drop the spinner. We also drop the
    // indicator when the input is cleared.
    setIsSearching(hasInput && !inSync);

    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 120);
    return () => clearTimeout(timer);
  }, [searchQuery, debouncedSearchQuery]);

  // Load a directory from remote server
  const loadRemoteDirectory = useCallback(
    async (dirPath: string) => {
      if (!activeProfileId) return;
      if (inFlightDirsRef.current.has(dirPath)) return;
      inFlightDirsRef.current.add(dirPath);

      setLoadingDirs((prev) => ({ ...prev, [dirPath]: true }));
      try {
        const items = await ipc.sftp.listRemote(activeProfileId, dirPath);
        // Sort folders first, then files alphabetically
        const sorted = [...items].sort((a, b) => {
          if (a.is_dir === b.is_dir) {
            return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
          }
          return a.is_dir ? -1 : 1;
        });

        setRemoteDirCache(activeProfileId, dirPath, sorted);
      } catch (err) {
        console.error(`[SftpRemoteTree] Failed to list "${dirPath}":`, err);
        notify.error(notify.humanize(notify.fromError(err)));
      } finally {
        inFlightDirsRef.current.delete(dirPath);
        setLoadingDirs((prev) => ({ ...prev, [dirPath]: false }));
      }
    },
    [activeProfileId, setRemoteDirCache],
  );

  // Initial root load only when root is not yet cached for activeProfileId
  useEffect(() => {
    if (activeProfileId) {
      const cached = useSftpStore.getState().remoteDirCacheByProfile[activeProfileId]?.[rootRemotePath];
      if (!cached) {
        void loadRemoteDirectory(rootRemotePath);
      }
    }
  }, [activeProfileId, rootRemotePath, loadRemoteDirectory]);

  const lastExpandedTabPathRef = useRef<string | null>(null);

  // Auto-expand parent folders ONLY when activeTabPath changes (opening a new remote file or switching tabs)
  useEffect(() => {
    if (!activeTabPath || !activeProfileId) {
      lastExpandedTabPathRef.current = null;
      return;
    }
    const isRemote = activeTabPath.startsWith("/") || activeTabPath.startsWith("\\");
    if (!isRemote) return;

    if (lastExpandedTabPathRef.current === activeTabPath) {
      return;
    }
    lastExpandedTabPathRef.current = activeTabPath;

    const cleanPath = activeTabPath.replace(/\\/g, "/");
    const segments = cleanPath.split("/").filter(Boolean);
    if (segments.length <= 1) return;

    const curExpanded = useSftpStore.getState().remoteExpandedByProfile[activeProfileId] ?? {};
    let cur = "";
    for (let i = 0; i < segments.length - 1; i++) {
      cur = cur ? `${cur}/${segments[i]}` : `/${segments[i]}`;
      if (!curExpanded[cur]) {
        setRemoteExpanded(activeProfileId, cur, true);
      }
      void loadRemoteDirectory(cur);
    }
  }, [activeTabPath, activeProfileId, setRemoteExpanded, loadRemoteDirectory]);

  // Toggle folder expanded state
  const handleToggleFolder = useCallback(
    (folderPath: string) => {
      if (!activeProfileId) return;
      const isCurrentlyExpanded = !!expandedFolders[folderPath];
      const willBeExpanded = !isCurrentlyExpanded;

      setRemoteExpanded(activeProfileId, folderPath, willBeExpanded);

      if (willBeExpanded && !dirMap[folderPath]) {
        void loadRemoteDirectory(folderPath);
      }
    },
    [activeProfileId, expandedFolders, dirMap, setRemoteExpanded, loadRemoteDirectory],
  );

  // Expand all loaded folders
  const handleExpandAll = () => {
    if (!activeProfileId) return;
    const allExpanded: Record<string, boolean> = { [rootRemotePath]: true };
    for (const dir of Object.keys(dirMap)) {
      allExpanded[dir] = true;
    }
    setRemoteAllExpanded(activeProfileId, allExpanded);
  };

  // Collapse all folders
  const handleCollapseAll = () => {
    if (!activeProfileId) return;
    setRemoteAllExpanded(activeProfileId, { [rootRemotePath]: true });
  };

  // Full tree refresh
  const handleRefreshAll = async () => {
    if (!activeProfileId) return;
    const dirsToReload = Object.keys(expandedFolders).filter((k) => expandedFolders[k]);
    if (dirsToReload.length === 0) {
      dirsToReload.push(rootRemotePath);
    }
    for (const dir of dirsToReload) {
      await loadRemoteDirectory(dir);
    }
  };

  // Open remote file in Editor
  const handleOpenFile = async (item: SftpRemoteItem) => {
    if (item.is_dir) {
      handleToggleFolder(item.path);
      return;
    }
    if (!activeProfileId) return;

    const existingTab = useEditorStore
      .getState()
      .remoteOpenTabs.find((t) => t.path.replace(/\\/g, "/") === item.path.replace(/\\/g, "/"));
    if (existingTab) {
      useEditorStore.getState().setActiveTab(existingTab.path, true);
      return;
    }

    setOpeningFilePath(item.path);
    try {
      const res = await ipc.sftp.readRemoteFile(activeProfileId, item.path);
      const openFile = useEditorStore.getState().openFile;
      const isImage = isImagePath(item.path);

      let dataUrl: string | undefined = undefined;
      if (isImage && res.is_binary && res.content) {
        const ext = item.name.split(".").pop()?.toLowerCase() || "png";
        const mime = ext === "svg" ? "image/svg+xml" : `image/${ext === "jpg" ? "jpeg" : ext}`;
        dataUrl = `data:${mime};base64,${res.content}`;
      }

      openFile(
        item.path,
        res.content,
        res.is_binary,
        isImage,
        dataUrl,
        res.size,
        true,
      );
      notify.success(t("editor.opened", 'Opened "{{name}}"', { name: item.name }));
    } catch (err) {
      notify.error(notify.humanize(notify.fromError(err)));
    } finally {
      setOpeningFilePath(null);
    }
  };

  const getRelativePath = (remotePath: string) => {
    const cleanRoot = rootRemotePath.replace(/\/+$/, "");
    let relativePath = remotePath;
    if (relativePath.startsWith(cleanRoot)) {
      relativePath = relativePath.slice(cleanRoot.length).replace(/^\/+/, "");
    }
    return relativePath || remotePath;
  };

  // Download single file or folder to local workspace
  const handleDownloadItem = async (item: SftpRemoteItem) => {
    if (!localBase) return;
    const relativePath = getRelativePath(item.path);
    await downloadSingle(localBase, relativePath);
  };

  const handleAddToSftpIgnore = async (remotePath: string) => {
    const rel = getRelativePath(remotePath);
    if (!rel) return;
    await addIgnorePattern(rel);
  };

  const handleAddToGitignore = async (remotePath: string) => {
    if (!localBase) return;
    const rel = getRelativePath(remotePath);
    if (!rel) return;
    try {
      await ipc.repos.ignorePath(localBase, rel);
      notify.success(t("actions.addedToGitignore", "Added to .gitignore: {{path}}", { path: rel }));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      notify.error(msg || t("actions.failedToAddToGitignore", "Failed to add to .gitignore"));
    }
  };

  const handleBatchAddToSftpIgnore = async () => {
    for (const path of selectedRemotePaths) {
      const rel = getRelativePath(path);
      if (rel) {
        await addIgnorePattern(rel);
      }
    }
  };

  const handleBatchAddToGitignore = async () => {
    if (!localBase) return;
    for (const path of selectedRemotePaths) {
      const rel = getRelativePath(path);
      if (rel) {
        try {
          await ipc.repos.ignorePath(localBase, rel);
        } catch (e) {
          console.error(e);
        }
      }
    }
    notify.success(t("actions.addedToGitignore", "Added {{count}} items to .gitignore", { count: selectedRemotePaths.size }));
  };

  // Delete remote file or folder
  const handleDeleteItem = async (item: SftpRemoteItem) => {
    const ok = await confirmAction({
      title: item.is_dir
        ? t("sftp.deleteRemoteFolderTitle", "Permanently Delete Folder")
        : t("sftp.deleteRemoteTitle", "Permanently Delete File"),
      description: item.is_dir
        ? t(
            "sftp.confirmDeleteRemoteFolder",
            'Are you sure you want to permanently delete remote folder "{{name}}" and all its contents?\n\n⚠️ Note: This action cannot be undone and will NOT be moved to trash.',
            { name: item.name },
          )
        : t(
            "sftp.confirmDeleteRemote",
            'Are you sure you want to permanently delete "{{name}}" on the remote server?\n\n⚠️ Note: This file will be deleted directly from the server, will NOT be moved to trash, and cannot be undone.',
            { name: item.name },
          ),
      confirmText: t("actions.permanentDelete", "Delete Permanently"),
      variant: "danger",
    });
    if (!ok || !activeProfileId) return;

    try {
      await ipc.sftp.deleteRemote(activeProfileId, item.path, item.is_dir);
      notify.success(t("editor.deleted", "Deleted {{name}}", { name: item.name }));

      // Find parent directory to refresh without resetting the whole tree
      const parentDir = item.path.includes("/")
        ? item.path.substring(0, item.path.lastIndexOf("/")) || rootRemotePath
        : rootRemotePath;

      await loadRemoteDirectory(parentDir);
    } catch (err) {
      notify.error(notify.humanize(notify.fromError(err)));
    }
  };

  // Create remote file or folder
  const handleCreateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!creatingName.trim() || !activeProfileId || !creatingType) return;

    const baseDir = (creatingInDir || rootRemotePath).replace(/\/+$/, "");
    const cleanName = creatingName.trim().replace(/[/\\]+/g, "/");
    const fullPath = `${baseDir}/${cleanName}`;
    const isDir = creatingType === "folder";

    try {
      if (isDir) {
        await ipc.sftp.createRemoteDir(activeProfileId, fullPath);
        notify.success(t("editor.folderCreated", "Folder created: {{name}}", { name: cleanName }));
      } else {
        await ipc.sftp.createRemoteFile(activeProfileId, fullPath);
        notify.success(t("editor.fileCreated", "File created: {{name}}", { name: cleanName }));
        // Open the newly created file in Editor
        useEditorStore.getState().openFile(fullPath, "", false, false, undefined, undefined, true);
      }

      setCreatingName("");
      setCreatingType(null);
      setCreatingInDir(null);

      // Expand parent and reload its contents
      setRemoteExpanded(activeProfileId, baseDir, true);
      await loadRemoteDirectory(baseDir);
    } catch (err) {
      notify.error(notify.humanize(notify.fromError(err)));
    }
  };

  // Renaming
  const startRenaming = (item: SftpRemoteItem) => {
    setRenamingItem(item);
    setRenamingName(item.name);
  };

  const submitRename = async () => {
    if (!renamingItem || !renamingName.trim() || !activeProfileId) {
      setRenamingItem(null);
      return;
    }
    const cleanNewName = renamingName.trim();
    if (cleanNewName === renamingItem.name) {
      setRenamingItem(null);
      return;
    }

    const parentDir = renamingItem.path.includes("/")
      ? renamingItem.path.substring(0, renamingItem.path.lastIndexOf("/")) || rootRemotePath
      : rootRemotePath;

    const newPath = `${parentDir.replace(/\/+$/, "")}/${cleanNewName}`;

    try {
      await ipc.sftp.renameRemote(activeProfileId, renamingItem.path, newPath);
      notify.success(t("editor.renamed", "Renamed to {{name}}", { name: cleanNewName }));

      // Rename open tab if any
      useEditorStore.getState().renameTabPath(renamingItem.path, newPath);

      // Reload parent directory
      await loadRemoteDirectory(parentDir);
    } catch (err) {
      notify.error(notify.humanize(notify.fromError(err)));
    } finally {
      setRenamingItem(null);
      setRenamingName("");
    }
  };

  // Copy remote path to clipboard
  const handleCopyPath = (path: string) => {
    navigator.clipboard.writeText(path);
    notify.success(t("common.copied", "Copied: {{text}}", { text: path }));
  };

  // Batch selections
  const toggleSelectPath = (path: string) => {
    setSelectedRemotePaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  // Batch download
  const handleBatchDownload = async () => {
    if (!localBase || selectedRemotePaths.size === 0) return;
    const cleanRoot = rootRemotePath.replace(/\/+$/, "");

    for (const path of selectedRemotePaths) {
      let relativePath = path;
      if (relativePath.startsWith(cleanRoot)) {
        relativePath = relativePath.slice(cleanRoot.length).replace(/^\/+/, "");
      } else {
        relativePath = path.split("/").pop() || path;
      }
      await downloadSingle(localBase, relativePath);
    }
    setSelectedRemotePaths(new Set());
  };

  // Batch delete
  const handleBatchDelete = async () => {
    if (selectedRemotePaths.size === 0 || !activeProfileId) return;
    const ok = await confirmAction({
      title: t("sftp.deleteBatchTitle", "Permanently Delete Remote Items"),
      description: t(
        "sftp.confirmBatchDelete",
        "Are you sure you want to permanently delete {{count}} item(s) on the remote server?\n\n⚠️ Note: These items will be deleted directly from the server, will NOT be moved to trash, and cannot be undone.",
        { count: selectedRemotePaths.size },
      ),
      confirmText: t("actions.permanentDelete", "Delete Permanently"),
      variant: "danger",
    });
    if (!ok) return;

    // Compute the unique parent directories up-front so we can refresh each
    // one after the batch delete. If we only refresh expanded folders (the
    // previous behaviour via handleRefreshAll) then search results that span
    // non-expanded directories keep showing the now-deleted items.
    const cleanRoot = rootRemotePath.replace(/\/+$/, "");
    const parentDirs = new Set<string>();
    for (const path of selectedRemotePaths) {
      const parent =
        path.includes("/")
          ? path.substring(0, path.lastIndexOf("/")) || cleanRoot || rootRemotePath
          : cleanRoot || rootRemotePath;
      parentDirs.add(parent);
    }
    if (parentDirs.size === 0) {
      parentDirs.add(rootRemotePath);
    }

    for (const path of selectedRemotePaths) {
      // Find item in dirMap to know if it's a directory
      let isDir = false;
      for (const items of Object.values(dirMap)) {
        const found = items.find((it) => it.path === path);
        if (found) {
          isDir = found.is_dir;
          break;
        }
      }
      try {
        await ipc.sftp.deleteRemote(activeProfileId, path, isDir);
      } catch (err) {
        console.error("Failed to delete", path, err);
      }
    }
    setSelectedRemotePaths(new Set());
    notify.success(t("sftp.batchDeleteSuccess", "Selected items deleted"));

    // Reload every unique parent directory we touched so the search list
    // (which iterates `dirMap`) drops the now-stale entries immediately.
    for (const dir of parentDirs) {
      await loadRemoteDirectory(dir);
    }
  };

  // Flattened virtual rows computation. We dedupe paths with a `Set` so the
  // search stays O(n) instead of the previous O(n^2) `Array.some()` walk,
  // which became noticeable once a profile had a handful of expanded
  // directories cached (each defaulting to 100 items). We also cap the
  // total matches scanned so a very large `dirMap` cannot block the main
  // thread for hundreds of milliseconds on every keystroke.
  //
  // Returns both the rendered `rows` and the actual `totalMatches` count
  // (which may exceed the `MAX_MATCHES` scan cap). The header above the
  // tree uses `totalMatches` so users see an honest "2000+ matches" label
  // when the scan was capped, rather than a misleading "2000 matches".
  const { rows: flatVisibleRows, totalMatches } = useMemo(() => {
    const rows: FlatRemoteRow[] = [];
    const q = debouncedSearchQuery.trim().toLowerCase();
    let totalMatches = 0;

    // If search active: search across all cached directories
    if (q) {
      const matches: SftpRemoteItem[] = [];
      const seen = new Set<string>();
      const MAX_MATCHES = 2000;

      outer: for (const items of Object.values(dirMap)) {
        for (const item of items) {
          if (seen.has(item.path)) continue;
          const nameLower = item.name.toLowerCase();
          const pathLower = item.path.toLowerCase();
          if (nameLower.includes(q) || pathLower.includes(q)) {
            matches.push(item);
            seen.add(item.path);
            if (matches.length >= MAX_MATCHES) break outer;
          }
        }
      }

      totalMatches = matches.length;

      const limit = folderLimits["__search__"] ?? DEFAULT_FOLDER_LIMIT;
      const displayed = matches.slice(0, limit);
      for (const item of displayed) {
        rows.push({ item, depth: 0 });
      }

      if (matches.length > limit) {
        rows.push({
          depth: 0,
          isMoreRow: true,
          folderPath: "__search__",
          displayedCount: displayed.length,
          totalCount: matches.length,
        });
      }
      return { rows, totalMatches };
    }

    // Normal Tree Traversal starting from rootRemotePath
    function traverse(dirPath: string, depth: number) {
      const items = dirMap[dirPath] ?? [];
      const limit = folderLimits[dirPath] ?? DEFAULT_FOLDER_LIMIT;
      const displayed = items.slice(0, limit);

      for (const item of displayed) {
        rows.push({ item, depth });
        if (item.is_dir && expandedFolders[item.path]) {
          traverse(item.path, depth + 1);
        }
      }

      if (items.length > limit || (items.length > DEFAULT_FOLDER_LIMIT && limit >= items.length)) {
        rows.push({
          depth,
          isMoreRow: true,
          folderPath: dirPath,
          displayedCount: displayed.length,
          totalCount: items.length,
        });
      }
    }

    traverse(rootRemotePath, 0);
    totalMatches = rows.filter((r) => r.item).length;
    return { rows, totalMatches };
  }, [dirMap, expandedFolders, folderLimits, rootRemotePath, debouncedSearchQuery]);

  // Virtualization window calculations
  const totalCount = flatVisibleRows.length;
  const totalHeight = totalCount * ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
  const endIndex = Math.min(totalCount, startIndex + visibleCount);
  const visibleRows = flatVisibleRows.slice(startIndex, endIndex);
  const offsetY = startIndex * ROW_HEIGHT;

  const targetTabToScrollRef = useRef<string | null>(null);

  // Set target to scroll when activeTabPath changes
  useEffect(() => {
    targetTabToScrollRef.current = activeTabPath;
  }, [activeTabPath]);

  // Auto-scroll active remote file into view ONLY when activeTabPath changed and target is pending
  useEffect(() => {
    const targetPath = targetTabToScrollRef.current;
    if (!targetPath) return;

    const cleanPath = targetPath.replace(/\\/g, "/");
    const idx = flatVisibleRows.findIndex(
      (r) => r.item && r.item.path.replace(/\\/g, "/") === cleanPath,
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
    }
  }, [activeTabPath, flatVisibleRows]);

  const allVisibleSelected =
    flatVisibleRows.length > 0 &&
    flatVisibleRows.every((r) => r.item && selectedRemotePaths.has(r.item.path));

  const someVisibleSelected =
    !allVisibleSelected &&
    flatVisibleRows.some((r) => r.item && selectedRemotePaths.has(r.item.path));

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedRemotePaths(new Set());
    } else {
      const paths = flatVisibleRows
        .filter((r) => r.item)
        .map((r) => r.item!.path);
      setSelectedRemotePaths(new Set(paths));
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden text-xs bg-background select-none">
      {/* Remote Explorer Header Toolbar */}
      <div className="flex items-center justify-between gap-1.5 p-2 border-b border-border/80 bg-muted/20 shrink-0">
        <div className="flex items-center gap-1 flex-1 min-w-0 font-mono text-xs text-muted-foreground truncate">
          <Folder className="size-3.5 text-primary shrink-0" />
          <span className="truncate font-semibold text-foreground" title={rootRemotePath}>
            {rootRemotePath}
          </span>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            onClick={() => {
              setCreatingType("file");
              setCreatingInDir(rootRemotePath);
              setCreatingName("");
            }}
            title={t("sftp.newFile", "New Remote File")}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
          >
            <FilePlus className="size-3.5" />
          </button>
          <button
            onClick={() => {
              setCreatingType("folder");
              setCreatingInDir(rootRemotePath);
              setCreatingName("");
            }}
            title={t("sftp.newFolder", "New Remote Folder")}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
          >
            <FolderPlus className="size-3.5" />
          </button>
          <button
            onClick={() => setSftpRemoteTreeShowCheckboxes(!sftpRemoteTreeShowCheckboxes)}
            title={
              sftpRemoteTreeShowCheckboxes
                ? t("sftp.hideCheckboxes", "Hide Checkboxes")
                : t("sftp.showCheckboxes", "Show Checkboxes")
            }
            className={cn(
              "p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-colors",
              sftpRemoteTreeShowCheckboxes && "text-primary bg-primary/10 hover:bg-primary/20",
            )}
          >
            <CheckSquare className="size-3.5" />
          </button>
          <button
            onClick={handleExpandAll}
            title={t("sftp.expandAll", "Expand All")}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
          >
            <FolderTree className="size-3.5" />
          </button>
          <button
            onClick={handleCollapseAll}
            title={t("sftp.collapseAll", "Collapse All")}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
          >
            <FolderMinus className="size-3.5" />
          </button>
          <button
            onClick={handleRefreshAll}
            disabled={isScanning}
            title={t("actions.refresh", "Refresh")}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
          >
            <RefreshCw className={cn("size-3.5", isScanning && "animate-spin text-primary")} />
          </button>
        </div>
      </div>

      {/* Filter / Search within Directory */}
      <div className="border-b px-2.5 py-1.5 bg-muted/20">
        <div className="relative flex items-center">
          <Search className="absolute left-2 size-3 text-muted-foreground/60 pointer-events-none" />
          <input
            type="text"
            placeholder={t("actions.search", "Search remote files...")}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full rounded border border-input/60 bg-background/80 pl-6 pr-6 py-0.5 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary font-mono"
          />
          {/* Spinner appears while the debounced query hasn't caught up to the
              current input value (or while the heavy filter is running).
              Mirrors the local Explorer's behaviour so users get visual
              feedback that the search is still in progress. */}
          {searchQuery.trim() && searchQuery.trim() !== debouncedSearchQuery.trim() && (
            <Loader2 className="absolute right-6 size-3 animate-spin text-primary" />
          )}
          {searchQuery && (
            <button
              onClick={() => setSearchQuery("")}
              className="absolute right-1.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          )}
        </div>
      </div>

      {/* New File / Folder Inline Form */}
      {creatingType !== null && (
        <form onSubmit={handleCreateItem} className="flex items-center gap-1.5 p-2 border-b bg-muted/30 shrink-0">
          {creatingType === "folder" ? (
            <FolderPlus className="size-3.5 text-amber-500 shrink-0" />
          ) : (
            <FilePlus className="size-3.5 text-primary shrink-0" />
          )}
          <input
            ref={createInputRef}
            type="text"
            autoFocus
            placeholder={
              creatingType === "folder"
                ? t("editor.folderName", "folder_name")
                : t("editor.fileName", "file_name.ext")
            }
            value={creatingName}
            onChange={(e) => setCreatingName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setCreatingType(null);
              }
            }}
            className="flex-1 rounded border border-input bg-background px-2 py-0.5 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary font-mono"
          />
          <button
            type="submit"
            className="px-2 py-0.5 rounded bg-primary text-primary-foreground text-xs font-medium cursor-pointer"
          >
            {t("actions.add", "Create")}
          </button>
          <button
            type="button"
            onClick={() => setCreatingType(null)}
            className="px-2 py-0.5 rounded border hover:bg-muted text-xs cursor-pointer"
          >
            {t("actions.cancel", "Cancel")}
          </button>
        </form>
      )}

      {/* Batch Action Bar */}
      {selectedRemotePaths.size > 0 && (
        <div className="flex items-center justify-between gap-1.5 px-2.5 py-1 bg-muted/30 border-b border-border/60 text-xs shrink-0 animate-in slide-in-from-top-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="font-semibold text-foreground text-[11px] truncate">
              {t("sftp.selectedItems", "{{count}} items selected", {
                count: selectedRemotePaths.size,
              })}
            </span>
            <button
              type="button"
              onClick={() => setSelectedRemotePaths(new Set())}
              className="p-0.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground cursor-pointer transition-colors shrink-0"
              title={t("actions.clearSelection", "Clear selection")}
            >
              <X className="size-3" />
            </button>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              disabled={isTransferring}
              onClick={handleBatchDownload}
              className="flex items-center gap-1.5 h-6 px-2 py-0.5 rounded border border-border/70 bg-background/80 hover:bg-accent hover:text-foreground text-foreground text-[11px] font-medium transition-all shadow-2xs disabled:opacity-50 cursor-pointer whitespace-nowrap"
              title={t("sftp.downloadSelected", "Download to Local")}
            >
              <Download className="size-3 text-primary shrink-0" />
              <span className="sftp-batch-btn-label">{t("actions.download", "Download")}</span>
            </button>
            <button
              onClick={handleBatchDelete}
              className="flex items-center gap-1.5 h-6 px-2 py-0.5 rounded border border-border/70 bg-background/80 hover:border-destructive/40 hover:bg-destructive/10 text-muted-foreground hover:text-destructive text-[11px] font-medium transition-all shadow-2xs cursor-pointer whitespace-nowrap"
              title={t("actions.delete", "Delete")}
            >
              <Trash2 className="size-3 shrink-0" />
              <span className="sftp-batch-btn-label">{t("actions.delete", "Delete")}</span>
            </button>
          </div>
        </div>
      )}

      {/* Selection / Status Summary Bar */}
      {flatVisibleRows.length > 0 && (
        <div className="flex items-center justify-between px-2.5 py-1 bg-muted/20 border-b border-border/40 text-[11px] text-muted-foreground shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            {sftpRemoteTreeShowCheckboxes && (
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
            )}
            <CheckCheck className="size-3.5 text-primary shrink-0" />
            <span className="truncate">
              {t("editor.showingFilesCount", "{{count}} items", {
                count: flatVisibleRows.filter((r) => r.item).length,
              })}
            </span>
          </div>
        </div>
      )}

      {/* Search Results Summary Header — mirrors the local Explorer's
          "{{count}} match(es)" summary so users see the same UX in both
          panes. We only render it once the debounced query has caught up
          (otherwise the count would flicker between 0 and the real value
          on every keystroke). */}
      {debouncedSearchQuery.trim() &&
        debouncedSearchQuery.trim() === searchQuery.trim() &&
        flatVisibleRows.length > 0 && (
          <div className="px-3 py-1 text-[11px] font-mono text-muted-foreground border-b border-border/40 bg-muted/30 shrink-0">
            {t("editor.searchResults", "{{count}} match(es)", {
              count: totalMatches,
            })}
          </div>
        )}

      {/* Virtualized Remote Tree Container */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onClick={(e) => {
          if (e.target === scrollContainerRef.current) {
            setSelectedRemotePaths(new Set());
          }
        }}
        className="flex-1 overflow-y-auto overflow-x-hidden scrollbar-thin relative bg-background"
      >
        {flatVisibleRows.length === 0 ? (
          debouncedSearchQuery.trim() ? (
            // Search-mode empty state. While the filter is still settling
            // (debounced query hasn't caught up to the input) we show a
            // spinner; once it has, we either render the "no match"
            // message or — if the filter produced matches that have since
            // been collapsed — fall through to the regular empty state.
            <div className="flex flex-col items-center justify-center p-8 text-center text-muted-foreground">
              {isSearching ? (
                <>
                  <Loader2 className="size-8 animate-spin text-primary mb-2 opacity-80" />
                  <p className="text-xs">{t("common.searching", "Searching...")}</p>
                </>
              ) : (
                <>
                  <Search className="size-8 stroke-[1.2] opacity-30 mb-2 text-primary" />
                  <p className="text-xs">
                    {t("editor.noMatchingFiles", 'No files match "{{query}}"', {
                      query: debouncedSearchQuery,
                    })}
                  </p>
                </>
              )}
            </div>
          ) : loadingDirs[rootRemotePath] ? (
            // Root directory load state. Wrapped in the same centered column
            // layout as the other empty states so the spinner + label stack
            // vertically and align horizontally in the middle of the pane.
            <div className="flex flex-col items-center justify-center p-8 text-center text-muted-foreground">
              <Loader2 className="size-8 animate-spin text-primary mb-2 opacity-80" />
              <p className="text-xs">{t("sftp.loadingRemote", "Loading remote directory...")}</p>
            </div>
          ) : (
            // Empty remote folder state. Same centered layout as above so
            // both empty states feel consistent in both panes.
            <div className="flex flex-col items-center justify-center p-8 text-center text-muted-foreground">
              <Folder className="size-10 stroke-[1.2] opacity-30 mb-2 text-primary" />
              <p className="text-xs">
                {debouncedSearchQuery
                  ? t("editor.noMatchingFiles", 'No files match "{{query}}"', { query: debouncedSearchQuery })
                  : t("sftp.emptyFolder", "Remote folder is empty")}
              </p>
            </div>
          )
        ) : (
          <div style={{ height: `${totalHeight}px`, position: "relative", width: "100%" }}>
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                transform: `translateY(${offsetY}px)`,
              }}
            >
              {visibleRows.map((row, idx) => {
                const actualIndex = startIndex + idx;

                // Render Chunk Pagination Row (+more, Load all, Collapse)
                if (row.isMoreRow) {
                  const fPath = row.folderPath || "";
                  const displayed = row.displayedCount || 0;
                  const total = row.totalCount || 0;
                  const remaining = total - displayed;
                  const curLimit = folderLimits[fPath] ?? DEFAULT_FOLDER_LIMIT;

                  return (
                    <div
                      key={`more-${fPath}-${actualIndex}`}
                      style={{
                        height: `${ROW_HEIGHT}px`,
                        paddingLeft: `${row.depth * 14 + 20}px`,
                      }}
                      className="flex items-center gap-2 pr-3 bg-muted/15 border-b border-border/10 text-[11px] text-muted-foreground select-none"
                    >
                      <span className="font-mono text-[10px] opacity-70">
                        ({displayed}/{total})
                      </span>
                      {remaining > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (activeProfileId) {
                              setRemoteFolderLimit(
                                activeProfileId,
                                fPath,
                                curLimit + DEFAULT_FOLDER_LIMIT,
                              );
                            }
                          }}
                          className="text-primary hover:underline font-medium cursor-pointer"
                        >
                          +{Math.min(200, remaining)} {t("common.more", "more")}
                        </button>
                      )}
                      {remaining > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (activeProfileId) {
                              setRemoteFolderLimit(activeProfileId, fPath, total);
                            }
                          }}
                          className="hover:text-foreground hover:underline cursor-pointer"
                        >
                          {t("editor.loadAllCount", "Load all ({{count}})", { count: total })}
                        </button>
                      )}
                      {curLimit > DEFAULT_FOLDER_LIMIT && (
                        <button
                          type="button"
                          onClick={() => {
                            if (activeProfileId) {
                              setRemoteFolderLimit(activeProfileId, fPath, DEFAULT_FOLDER_LIMIT);
                            }
                          }}
                          className="hover:text-foreground hover:underline cursor-pointer"
                        >
                          {t("editor.collapse", "Collapse")}
                        </button>
                      )}
                    </div>
                  );
                }

                const item = row.item;
                if (!item) return null;

                const isExpanded = !!expandedFolders[item.path];
                const isLoading = !!loadingDirs[item.path];
                const isSelected = selectedRemotePaths.has(item.path);
                const isOpening = openingFilePath === item.path;
                const isActive = activeTabPath
                  ? item.path.replace(/\\/g, "/") === activeTabPath.replace(/\\/g, "/")
                  : false;

                return (
                  <div
                    key={item.path}
                    style={{
                      height: `${ROW_HEIGHT}px`,
                      paddingLeft: `${row.depth * 14 + 6}px`,
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (e.ctrlKey || e.metaKey) {
                        if (!selectedRemotePaths.has(item.path)) {
                          toggleSelectPath(item.path);
                        }
                      } else {
                        if (!selectedRemotePaths.has(item.path)) {
                          setSelectedRemotePaths(new Set([item.path]));
                        }
                      }
                      setContextMenu({ x: e.clientX, y: e.clientY, item });
                    }}
                    className={cn(
                      "group flex items-center justify-between pr-2.5 transition-colors font-mono text-xs border-b border-border/15 box-border cursor-pointer",
                      isSelected
                        ? "bg-primary/15 text-primary font-medium border-l-2 border-l-primary"
                        : isActive
                          ? "text-primary/90 font-medium"
                          : "hover:bg-muted/40 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {/* Left node label */}
                    <div className="flex items-center gap-1.5 flex-1 min-w-0">
                      {/* Checkbox */}
                      {sftpRemoteTreeShowCheckboxes && (
                        <div
                          role="checkbox"
                          aria-checked={isSelected}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelectPath(item.path);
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

                      {/* Expand / Collapse Chevron for Folders */}
                      {item.is_dir ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!e.ctrlKey && !e.metaKey) {
                              setSelectedRemotePaths(new Set([item.path]));
                            }
                            handleToggleFolder(item.path);
                          }}
                          className="p-0.5 rounded hover:bg-muted/80 text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                        >
                          {isLoading ? (
                            <Loader2 className="size-3 animate-spin text-primary" />
                          ) : isExpanded ? (
                            <ChevronDown className="size-3 text-foreground" />
                          ) : (
                            <ChevronRight className="size-3" />
                          )}
                        </button>
                      ) : (
                        <span className="w-3 shrink-0" />
                      )}

                      {/* Node Icon & Name (or Inline Rename Input) */}
                      {renamingItem?.path === item.path ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void submitRename();
                          }}
                          className="flex items-center gap-1.5 flex-1 min-w-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <FileIcon name={renamingName} isDir={item.is_dir} isOpen={isExpanded} />
                          <input
                            ref={renameInputRef}
                            type="text"
                            value={renamingName}
                            onChange={(e) => setRenamingName(e.target.value)}
                            onBlur={() => void submitRename()}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                setRenamingItem(null);
                              }
                            }}
                            className="flex-1 rounded border border-primary bg-background px-1.5 py-0.5 text-xs focus:outline-hidden font-mono text-foreground"
                          />
                        </form>
                      ) : (
                        <div
                          onClick={(e) => {
                            if (e.ctrlKey || e.metaKey) {
                              e.stopPropagation();
                              toggleSelectPath(item.path);
                              return;
                            }
                            setSelectedRemotePaths(new Set([item.path]));
                            if (item.is_dir) {
                              handleToggleFolder(item.path);
                            } else {
                              void handleOpenFile(item);
                            }
                          }}
                          className={cn(
                            "flex items-center gap-1.5 flex-1 min-w-0 truncate select-none",
                            item.is_dir
                              ? "font-medium text-foreground hover:text-primary"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <FileIcon name={item.name} isDir={item.is_dir} isOpen={isExpanded} />
                          <span className="truncate" title={item.path}>
                            {item.name}
                          </span>
                          {isOpening && <Loader2 className="size-3 animate-spin text-primary shrink-0" />}
                        </div>
                      )}
                    </div>

                    {/* Right-side metadata / quick actions */}
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[10px] text-muted-foreground/60 w-14 text-right">
                        {item.is_dir ? "—" : formatBytes(item.size)}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedRemotePaths(new Set([item.path]));
                          setContextMenu({ x: e.clientX, y: e.clientY, item });
                        }}
                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-muted/80 text-muted-foreground hover:text-foreground transition-opacity cursor-pointer"
                        title={t("common.more", "More")}
                      >
                        <MoreVertical className="size-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Context Menu (Single or Multi-select) */}
      {contextMenu && (
        <div
          style={{
            top: Math.min(contextMenu.y, window.innerHeight - 260),
            left: Math.min(contextMenu.x, window.innerWidth - 190),
          }}
          className="fixed z-50 min-w-[175px] bg-popover text-popover-foreground border border-border shadow-lg rounded-md p-1 text-xs select-none animate-in fade-in zoom-in-95"
          onClick={(e) => e.stopPropagation()}
        >
          {selectedRemotePaths.size > 1 ? (
            <>
              {/* Header for multi-selection */}
              <div className="px-2 py-1 text-[10px] font-semibold text-muted-foreground uppercase tracking-wider border-b border-border/40 mb-1">
                {t("sftp.selectedItems", "{{count}} items selected", {
                  count: selectedRemotePaths.size,
                })}
              </div>

              {/* Download Selected */}
              <button
                onClick={() => {
                  setContextMenu(null);
                  void handleBatchDownload();
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors text-amber-500 font-medium"
              >
                <Download className="size-3.5 text-amber-500" />
                <span>
                  {t("sftp.downloadSelected", "Download to Local")} ({selectedRemotePaths.size})
                </span>
              </button>

              {/* Copy Multiple Paths */}
              <button
                onClick={() => {
                  const text = Array.from(selectedRemotePaths).join("\n");
                  navigator.clipboard.writeText(text);
                  notify.success(t("common.copied", "Copied: {{text}}", { text: `${selectedRemotePaths.size} paths` }));
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors"
              >
                <Copy className="size-3.5 text-muted-foreground" />
                <span>{t("sftp.copyPath", "Copy Remote Path")} ({selectedRemotePaths.size})</span>
              </button>

              <div className="my-1 border-t border-border/40" />

              {/* Add to SFTP Ignore (batch) */}
              <button
                onClick={() => {
                  setContextMenu(null);
                  void handleBatchAddToSftpIgnore();
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors"
              >
                <FolderMinus className="size-3.5 text-amber-500" />
                <span>{t("sftp.addToIgnore", "Add to SFTP Ignore")} ({selectedRemotePaths.size})</span>
              </button>

              {/* Add to .gitignore (batch) */}
              {localBase && (
                <button
                  onClick={() => {
                    setContextMenu(null);
                    void handleBatchAddToGitignore();
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors"
                >
                  <FileX className="size-3.5 text-muted-foreground" />
                  <span>{t("actions.addToGitignore", "Add to .gitignore")} ({selectedRemotePaths.size})</span>
                </button>
              )}

              <div className="my-1 border-t border-border/40" />

              {/* Batch Delete */}
              <button
                onClick={() => {
                  setContextMenu(null);
                  void handleBatchDelete();
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-destructive hover:bg-accent cursor-pointer transition-colors"
              >
                <Trash2 className="size-3.5" />
                <span>{t("common.delete", "Delete")} ({selectedRemotePaths.size})</span>
              </button>
            </>
          ) : (
            <>
              {/* New File / Folder inside this folder */}
              {contextMenu.item.is_dir ? (
                <>
                  <button
                    onClick={() => {
                      const item = contextMenu.item;
                      setCreatingType("file");
                      setCreatingInDir(item.path);
                      if (activeProfileId) {
                        setRemoteExpanded(activeProfileId, item.path, true);
                      }
                      if (!dirMap[item.path]) {
                        void loadRemoteDirectory(item.path);
                      }
                      setCreatingName("");
                      setContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors"
                  >
                    <FilePlus className="size-3.5 text-blue-500" />
                    <span>{t("editor.newFile", "New File...")}</span>
                  </button>
                  <button
                    onClick={() => {
                      const item = contextMenu.item;
                      setCreatingType("folder");
                      setCreatingInDir(item.path);
                      if (activeProfileId) {
                        setRemoteExpanded(activeProfileId, item.path, true);
                      }
                      if (!dirMap[item.path]) {
                        void loadRemoteDirectory(item.path);
                      }
                      setCreatingName("");
                      setContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors"
                  >
                    <FolderPlus className="size-3.5 text-amber-500" />
                    <span>{t("editor.newFolder", "New Folder...")}</span>
                  </button>
                  <div className="my-1 border-t border-border/40" />
                </>
              ) : (
                <>
                  <button
                    onClick={() => {
                      const item = contextMenu.item;
                      setContextMenu(null);
                      void handleOpenFile(item);
                    }}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors"
                  >
                    <FileCode2 className="size-3.5 text-primary" />
                    <span>{t("sftp.openInEditor", "Open in Editor")}</span>
                  </button>
                </>
              )}

              {/* Download to Local (for both file and folder) */}
              <button
                onClick={() => {
                  const item = contextMenu.item;
                  setContextMenu(null);
                  void handleDownloadItem(item);
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors"
              >
                <Download className="size-3.5 text-amber-500" />
                <span>{t("sftp.download", "Download to Local")}</span>
              </button>
              <div className="my-1 border-t border-border/40" />

              {/* Rename */}
              <button
                onClick={() => {
                  const item = contextMenu.item;
                  setContextMenu(null);
                  startRenaming(item);
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors"
              >
                <Pencil className="size-3.5 text-muted-foreground" />
                <span>{t("common.rename", "Rename...")}</span>
              </button>

              {/* Copy Remote Path */}
              <button
                onClick={() => {
                  const path = contextMenu.item.path;
                  setContextMenu(null);
                  handleCopyPath(path);
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors"
              >
                <Copy className="size-3.5 text-muted-foreground" />
                <span>{t("sftp.copyPath", "Copy Remote Path")}</span>
              </button>

              <div className="my-1 border-t border-border/40" />

              {/* Add to SFTP Ignore */}
              <button
                onClick={() => {
                  const item = contextMenu.item;
                  setContextMenu(null);
                  void handleAddToSftpIgnore(item.path);
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors"
              >
                <FolderMinus className="size-3.5 text-amber-500" />
                <span>{t("sftp.addToIgnore", "Add to SFTP Ignore")}</span>
              </button>

              {/* Add to .gitignore */}
              {localBase && (
                <button
                  onClick={() => {
                    const item = contextMenu.item;
                    setContextMenu(null);
                    void handleAddToGitignore(item.path);
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent hover:text-accent-foreground text-left cursor-pointer transition-colors"
                >
                  <FileX className="size-3.5 text-muted-foreground" />
                  <span>{t("actions.addToGitignore", "Add to .gitignore")}</span>
                </button>
              )}

              {/* Delete */}
              <button
                onClick={() => {
                  const item = contextMenu.item;
                  setContextMenu(null);
                  void handleDeleteItem(item);
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-destructive hover:bg-accent cursor-pointer transition-colors"
              >
                <Trash2 className="size-3.5" />
                <span>{t("common.delete", "Delete")}</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
