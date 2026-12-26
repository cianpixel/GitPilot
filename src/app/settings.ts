import { create } from "zustand";
import { STORAGE_KEYS, debouncedSetItem } from "@/lib/storageKeys";
import { useTerminalStore } from "@/features/terminal/store";

export type SftpBadgeStyle = "full" | "compact" | "icon_only";
export type SftpCompareMode = "size_mtime" | "size_only" | "checksum";
export type SftpHashFallbackMode = "size_mtime" | "size_only" | "skip";
export const DEFAULT_SFTP_HASH_FALLBACK_MODE: SftpHashFallbackMode = "size_mtime";
export type SftpHashStreamFallback = "fast_mtime" | "capped_5" | "always_stream";
export const DEFAULT_SFTP_HASH_STREAM_FALLBACK: SftpHashStreamFallback = "fast_mtime";
export const DEFAULT_SFTP_HASH_IGNORE_EXTENSIONS =
  "png, jpg, jpeg, gif, webp, ico, svg, mp4, mp3, zip, tar, gz, 7z, pdf, exe, bin, dmg, iso, woff, woff2";
export const DEFAULT_SFTP_HASH_MAX_SIZE_MB = 10;
export type ChangesViewMode = "list" | "tree";
export type HistoryViewMode = "list" | "tree";
export type HistoryPlacement = "right" | "bottom";
export type HistoryBottomSpan = "right_of_changes" | "full_width" | "full_window";

export interface LayoutSettings {
  sidebarWidth?: string | number;
  changesWidth?: string | number;
  historyWidth?: string | number;
  historyPlacement?: HistoryPlacement;
  historyBottomSpan?: HistoryBottomSpan;
  historyHeight?: string | number;
  historyCollapsed?: string | boolean;
}

export interface DiffSettings {
  sideBySide?: string | boolean;
  ignoreWhitespace?: string | boolean;
  wordWrap?: string | boolean;
}

export interface HistorySettings {
  allRefs?: string | boolean;
  descCollapsed?: string | boolean;
  viewMode?: HistoryViewMode;
  detailWidth?: string | number;
  detailHeight?: string | number;
}

interface SettingsState {
  // Dialog Open
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;

  // SFTP Badge Style
  sftpBadgeStyle: SftpBadgeStyle;
  setSftpBadgeStyle: (style: SftpBadgeStyle) => void;

  // SFTP Compare Mode
  sftpRespectGitignore: boolean;
  setSftpRespectGitignore: (respect: boolean) => void;
  sftpCompareMode: SftpCompareMode;
  setSftpCompareMode: (mode: SftpCompareMode) => void;
  sftpHashIgnoreExtensions: string;
  setSftpHashIgnoreExtensions: (exts: string) => void;
  sftpHashIgnoreExtsEnabled: boolean;
  setSftpHashIgnoreExtsEnabled: (enabled: boolean) => void;
  sftpHashMaxFileSizeMb: number;
  setSftpHashMaxFileSizeMb: (mb: number) => void;
  sftpHashMaxSizeEnabled: boolean;
  setSftpHashMaxSizeEnabled: (enabled: boolean) => void;
  sftpHashFallbackMtime: boolean;
  setSftpHashFallbackMtime: (fallback: boolean) => void;
  sftpHashMaxSizeFallback: SftpHashFallbackMode;
  setSftpHashMaxSizeFallback: (fallback: SftpHashFallbackMode) => void;
  sftpHashIgnoreExtsFallback: SftpHashFallbackMode;
  setSftpHashIgnoreExtsFallback: (fallback: SftpHashFallbackMode) => void;
  sftpHashStreamFallback: SftpHashStreamFallback;
  setSftpHashStreamFallback: (fallback: SftpHashStreamFallback) => void;
  sftpPreserveMtime: boolean;
  setSftpPreserveMtime: (preserve: boolean) => void;

  // Explorer Checkboxes
  explorerShowCheckboxes: boolean;
  setExplorerShowCheckboxes: (show: boolean) => void;
  sftpRemoteTreeShowCheckboxes: boolean;
  setSftpRemoteTreeShowCheckboxes: (show: boolean) => void;

  // Uninitialized Repository Mode (true = Browse & Commit files [default], false = Classic Init screen)
  browseUninitialized: boolean;
  setBrowseUninitialized: (browse: boolean) => void;

  // Changes View Mode (List vs Tree)
  changesViewMode: ChangesViewMode;
  setChangesViewMode: (mode: ChangesViewMode) => void;

  // Clone Base Dir
  cloneBaseDir: string;
  setCloneBaseDir: (dir: string) => void;

  // Layout settings
  sidebarWidth: number;
  changesWidth: number;
  historyWidth: number;
  historyPlacement: HistoryPlacement;
  historyBottomSpan: HistoryBottomSpan;
  historyHeight: number;
  historyCollapsed: boolean;

  setSidebarWidth: (width: number | ((prev: number) => number)) => void;
  setChangesWidth: (width: number | ((prev: number) => number)) => void;
  setHistoryWidth: (width: number | ((prev: number) => number)) => void;
  setHistoryPlacement: (placement: HistoryPlacement) => void;
  toggleHistoryPlacement: () => void;
  setHistoryBottomSpan: (span: HistoryBottomSpan) => void;
  toggleBottomSpan: () => void;
  setHistoryHeight: (height: number | ((prev: number) => number)) => void;
  setHistoryCollapsed: (collapsed: boolean | ((prev: boolean) => boolean)) => void;
  updateLayout: (layout: LayoutSettings) => void;

  // History settings
  historyAllRefs: boolean;
  historyDescCollapsed: boolean;
  historyViewMode: HistoryViewMode;
  historyDetailWidth: number;
  historyDetailHeight: number;
  setHistoryAllRefs: (val: boolean | ((prev: boolean) => boolean)) => void;
  setHistoryDescCollapsed: (val: boolean | ((prev: boolean) => boolean)) => void;
  setHistoryViewMode: (mode: HistoryViewMode) => void;
  setHistoryDetailWidth: (width: number | ((prev: number) => number)) => void;
  setHistoryDetailHeight: (height: number | ((prev: number) => number)) => void;
  updateHistory: (history: HistorySettings) => void;

  // Custom High-Contrast Cursors
  customCursors: boolean;
  setCustomCursors: (enabled: boolean) => void;

  // Diff settings
  diffSideBySide: boolean;
  diffIgnoreWhitespace: boolean;
  diffWordWrap: boolean;

  setDiffSideBySide: (val: boolean) => void;
  setDiffIgnoreWhitespace: (val: boolean) => void;
  setDiffWordWrap: (val: boolean) => void;
  updateDiff: (diff: DiffSettings) => void;
}

function readStoredBadgeStyle(): SftpBadgeStyle {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_BADGE_STYLE);
  return v === "full" || v === "compact" || v === "icon_only" ? v : "compact";
}

function readStoredCompareMode(): SftpCompareMode {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_COMPARE_MODE);
  return v === "size_mtime" || v === "size_only" || v === "checksum" ? v : "size_mtime";
}

function readStoredHashIgnoreExts(): string {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_HASH_IGNORE_EXTS);
  return v !== null ? v : DEFAULT_SFTP_HASH_IGNORE_EXTENSIONS;
}

function readStoredHashIgnoreExtsEnabled(): boolean {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_HASH_IGNORE_EXTS_ENABLED);
  return v !== null ? v === "true" : true;
}

function readStoredHashMaxSizeMb(): number {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_HASH_MAX_SIZE_MB);
  if (!v) return DEFAULT_SFTP_HASH_MAX_SIZE_MB;
  const n = Number(v);
  return Number.isNaN(n) ? DEFAULT_SFTP_HASH_MAX_SIZE_MB : Math.max(0, n);
}

function readStoredHashMaxSizeEnabled(): boolean {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_HASH_MAX_SIZE_ENABLED);
  return v !== null ? v === "true" : true;
}

function readStoredHashFallbackMtime(): boolean {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_HASH_FALLBACK_MTIME);
  return v !== null ? v === "true" : true;
}

function readStoredHashMaxSizeFallback(): SftpHashFallbackMode {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_HASH_MAX_SIZE_FALLBACK);
  if (v === "size_mtime" || v === "size_only" || v === "skip") return v;
  const legacy = localStorage.getItem(STORAGE_KEYS.SFTP_HASH_FALLBACK_MTIME);
  if (legacy === "false") return "size_only";
  return DEFAULT_SFTP_HASH_FALLBACK_MODE;
}

function readStoredHashIgnoreExtsFallback(): SftpHashFallbackMode {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_HASH_IGNORE_EXTS_FALLBACK);
  if (v === "size_mtime" || v === "size_only" || v === "skip") return v;
  const legacy = localStorage.getItem(STORAGE_KEYS.SFTP_HASH_FALLBACK_MTIME);
  if (legacy === "false") return "size_only";
  return DEFAULT_SFTP_HASH_FALLBACK_MODE;
}

function readStoredHashStreamFallback(): SftpHashStreamFallback {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_HASH_STREAM_FALLBACK);
  if (v === "fast_mtime" || v === "capped_5" || v === "always_stream") return v;
  return DEFAULT_SFTP_HASH_STREAM_FALLBACK;
}

function readStoredPreserveMtime(): boolean {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_PRESERVE_MTIME);
  return v !== null ? v === "true" : true;
}

function readStoredChangesViewMode(): ChangesViewMode {
  const v = localStorage.getItem(STORAGE_KEYS.CHANGES_VIEW_MODE);
  return v === "list" || v === "tree" ? v : "list";
}

function readStoredCloneBaseDir(): string {
  return localStorage.getItem(STORAGE_KEYS.CLONE_BASE_DIR) || "";
}

function readStoredSidebarWidth(): number {
  const v = localStorage.getItem(STORAGE_KEYS.LAYOUT_SIDEBAR_WIDTH);
  return v ? Math.max(180, Math.min(450, Number(v))) : 240;
}

function readStoredChangesWidth(): number {
  const v = localStorage.getItem(STORAGE_KEYS.LAYOUT_CHANGES_WIDTH);
  return v ? Math.max(220, Math.min(550, Number(v))) : 300;
}

function readStoredHistoryWidth(): number {
  const v = localStorage.getItem(STORAGE_KEYS.LAYOUT_HISTORY_WIDTH);
  return v ? Math.max(240, Math.min(600, Number(v))) : 340;
}

function readStoredHistoryPlacement(): HistoryPlacement {
  const v = localStorage.getItem(STORAGE_KEYS.HISTORY_PLACEMENT);
  return v === "right" || v === "bottom" ? v : "bottom";
}

function readStoredHistoryBottomSpan(): HistoryBottomSpan {
  const v = localStorage.getItem(STORAGE_KEYS.HISTORY_BOTTOM_SPAN);
  if (v === "full_width" || v === "full_window") return v;
  return "right_of_changes";
}

function readStoredHistoryHeight(): number {
  const v = localStorage.getItem(STORAGE_KEYS.HISTORY_HEIGHT);
  return v ? Math.max(140, Math.min(650, Number(v))) : 260;
}

function readStoredHistoryCollapsed(): boolean {
  return localStorage.getItem(STORAGE_KEYS.HISTORY_COLLAPSED) === "true";
}

function readStoredHistoryAllRefs(): boolean {
  return localStorage.getItem(STORAGE_KEYS.HISTORY_ALL_REFS) === "true";
}

function readStoredHistoryDescCollapsed(): boolean {
  return localStorage.getItem(STORAGE_KEYS.HISTORY_DESC_COLLAPSED) === "true";
}

function readStoredHistoryViewMode(): HistoryViewMode {
  const v = localStorage.getItem(STORAGE_KEYS.HISTORY_VIEW_MODE);
  return v === "list" || v === "tree" ? v : "list";
}

function readStoredHistoryDetailWidth(): number {
  const v = localStorage.getItem(STORAGE_KEYS.HISTORY_DETAIL_WIDTH);
  return v ? Math.max(180, Math.min(720, Number(v))) : 380;
}

function readStoredHistoryDetailHeight(): number {
  const v = localStorage.getItem(STORAGE_KEYS.HISTORY_DETAIL_HEIGHT);
  return v ? Math.max(150, Math.min(600, Number(v))) : 300;
}

function readStoredDiffSideBySide(): boolean {
  const v = localStorage.getItem(STORAGE_KEYS.DIFF_SIDE_BY_SIDE);
  return v !== null ? v === "true" : true;
}

function readStoredDiffIgnoreWhitespace(): boolean {
  return localStorage.getItem(STORAGE_KEYS.DIFF_IGNORE_WHITESPACE) === "true";
}

function readStoredDiffWordWrap(): boolean {
  return localStorage.getItem(STORAGE_KEYS.DIFF_WORD_WRAP) === "true";
}

function readStoredCustomCursors(): boolean {
  const v = localStorage.getItem(STORAGE_KEYS.CUSTOM_CURSORS);
  return v !== null ? v === "true" : true;
}

function readStoredExplorerShowCheckboxes(): boolean {
  const v = localStorage.getItem(STORAGE_KEYS.EXPLORER_SHOW_CHECKBOXES);
  return v !== null ? v === "true" : false;
}

function readStoredSftpRemoteTreeShowCheckboxes(): boolean {
  const v = localStorage.getItem(STORAGE_KEYS.SFTP_REMOTE_TREE_SHOW_CHECKBOXES);
  return v !== null ? v === "true" : true;
}

function readStoredBrowseUninitialized(): boolean {
  const v = localStorage.getItem(STORAGE_KEYS.BROWSE_UNINITIALIZED);
  return v !== null ? v === "true" : true;
}

function applyCustomCursors(enabled: boolean) {
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("custom-cursor-enabled", enabled);
  }
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set({ open: !get().open }),

  // Custom High-Contrast Cursors
  customCursors: readStoredCustomCursors(),
  setCustomCursors: (enabled) => {
    if (enabled === get().customCursors) return;
    localStorage.setItem(STORAGE_KEYS.CUSTOM_CURSORS, String(enabled));
    applyCustomCursors(enabled);
    set({ customCursors: enabled });
  },

  // SFTP Badge Style
  sftpBadgeStyle: readStoredBadgeStyle(),
  setSftpBadgeStyle: (style) => {
    if (style === get().sftpBadgeStyle) return;
    localStorage.setItem(STORAGE_KEYS.SFTP_BADGE_STYLE, style);
    set({ sftpBadgeStyle: style });
  },

  // SFTP Compare Mode
  sftpRespectGitignore: localStorage.getItem(STORAGE_KEYS.SFTP_RESPECT_GITIGNORE) !== "false",
  setSftpRespectGitignore: (respect) => {
    localStorage.setItem(STORAGE_KEYS.SFTP_RESPECT_GITIGNORE, String(respect));
    set({ sftpRespectGitignore: respect });
  },
  sftpCompareMode: readStoredCompareMode(),
  setSftpCompareMode: (mode) => {
    if (mode === get().sftpCompareMode) return;
    localStorage.setItem(STORAGE_KEYS.SFTP_COMPARE_MODE, mode);
    set({ sftpCompareMode: mode });
  },
  sftpHashIgnoreExtensions: readStoredHashIgnoreExts(),
  setSftpHashIgnoreExtensions: (exts) => {
    localStorage.setItem(STORAGE_KEYS.SFTP_HASH_IGNORE_EXTS, exts);
    set({ sftpHashIgnoreExtensions: exts });
  },
  sftpHashIgnoreExtsEnabled: readStoredHashIgnoreExtsEnabled(),
  setSftpHashIgnoreExtsEnabled: (enabled) => {
    localStorage.setItem(STORAGE_KEYS.SFTP_HASH_IGNORE_EXTS_ENABLED, String(enabled));
    set({ sftpHashIgnoreExtsEnabled: enabled });
  },
  sftpHashMaxFileSizeMb: readStoredHashMaxSizeMb(),
  setSftpHashMaxFileSizeMb: (mb) => {
    localStorage.setItem(STORAGE_KEYS.SFTP_HASH_MAX_SIZE_MB, String(mb));
    set({ sftpHashMaxFileSizeMb: mb });
  },
  sftpHashMaxSizeEnabled: readStoredHashMaxSizeEnabled(),
  setSftpHashMaxSizeEnabled: (enabled) => {
    localStorage.setItem(STORAGE_KEYS.SFTP_HASH_MAX_SIZE_ENABLED, String(enabled));
    set({ sftpHashMaxSizeEnabled: enabled });
  },
  sftpHashFallbackMtime: readStoredHashFallbackMtime(),
  setSftpHashFallbackMtime: (fallback) => {
    localStorage.setItem(STORAGE_KEYS.SFTP_HASH_FALLBACK_MTIME, String(fallback));
    set({ sftpHashFallbackMtime: fallback });
  },
  sftpHashMaxSizeFallback: readStoredHashMaxSizeFallback(),
  setSftpHashMaxSizeFallback: (fallback) => {
    localStorage.setItem(STORAGE_KEYS.SFTP_HASH_MAX_SIZE_FALLBACK, fallback);
    set({ sftpHashMaxSizeFallback: fallback });
  },
  sftpHashIgnoreExtsFallback: readStoredHashIgnoreExtsFallback(),
  setSftpHashIgnoreExtsFallback: (fallback) => {
    localStorage.setItem(STORAGE_KEYS.SFTP_HASH_IGNORE_EXTS_FALLBACK, fallback);
    set({ sftpHashIgnoreExtsFallback: fallback });
  },
  sftpHashStreamFallback: readStoredHashStreamFallback(),
  setSftpHashStreamFallback: (fallback) => {
    localStorage.setItem(STORAGE_KEYS.SFTP_HASH_STREAM_FALLBACK, fallback);
    set({ sftpHashStreamFallback: fallback });
  },
  sftpPreserveMtime: readStoredPreserveMtime(),
  setSftpPreserveMtime: (preserve) => {
    localStorage.setItem(STORAGE_KEYS.SFTP_PRESERVE_MTIME, String(preserve));
    set({ sftpPreserveMtime: preserve });
  },

  // Explorer Checkboxes
  explorerShowCheckboxes: readStoredExplorerShowCheckboxes(),
  setExplorerShowCheckboxes: (show) => {
    if (show === get().explorerShowCheckboxes) return;
    localStorage.setItem(STORAGE_KEYS.EXPLORER_SHOW_CHECKBOXES, String(show));
    set({ explorerShowCheckboxes: show });
  },
  sftpRemoteTreeShowCheckboxes: readStoredSftpRemoteTreeShowCheckboxes(),
  setSftpRemoteTreeShowCheckboxes: (show) => {
    if (show === get().sftpRemoteTreeShowCheckboxes) return;
    localStorage.setItem(STORAGE_KEYS.SFTP_REMOTE_TREE_SHOW_CHECKBOXES, String(show));
    set({ sftpRemoteTreeShowCheckboxes: show });
  },

  // Uninitialized Repository Mode
  browseUninitialized: readStoredBrowseUninitialized(),
  setBrowseUninitialized: (browse) => {
    if (browse === get().browseUninitialized) return;
    localStorage.setItem(STORAGE_KEYS.BROWSE_UNINITIALIZED, String(browse));
    set({ browseUninitialized: browse });
  },

  // Changes View Mode
  changesViewMode: readStoredChangesViewMode(),
  setChangesViewMode: (mode) => {
    if (mode === get().changesViewMode) return;
    localStorage.setItem(STORAGE_KEYS.CHANGES_VIEW_MODE, mode);
    set({ changesViewMode: mode });
  },

  // Clone Base Dir
  cloneBaseDir: readStoredCloneBaseDir(),
  setCloneBaseDir: (dir) => {
    if (dir === get().cloneBaseDir) return;
    localStorage.setItem(STORAGE_KEYS.CLONE_BASE_DIR, dir);
    set({ cloneBaseDir: dir });
  },

  // Layout
  sidebarWidth: readStoredSidebarWidth(),
  changesWidth: readStoredChangesWidth(),
  historyWidth: readStoredHistoryWidth(),
  historyPlacement: readStoredHistoryPlacement(),
  historyBottomSpan: readStoredHistoryBottomSpan(),
  historyHeight: readStoredHistoryHeight(),
  historyCollapsed: readStoredHistoryCollapsed(),

  setSidebarWidth: (width) => {
    const raw = typeof width === "function" ? width(get().sidebarWidth) : width;
    const clamped = Math.max(160, Math.min(450, raw));
    if (clamped !== get().sidebarWidth) {
      debouncedSetItem(STORAGE_KEYS.LAYOUT_SIDEBAR_WIDTH, String(clamped));
      set({ sidebarWidth: clamped });
    }
  },
  setChangesWidth: (width) => {
    const raw = typeof width === "function" ? width(get().changesWidth) : width;
    const clamped = Math.max(180, Math.min(550, raw));
    if (clamped !== get().changesWidth) {
      debouncedSetItem(STORAGE_KEYS.LAYOUT_CHANGES_WIDTH, String(clamped));
      set({ changesWidth: clamped });
    }
  },
  setHistoryWidth: (width) => {
    const raw = typeof width === "function" ? width(get().historyWidth) : width;
    const clamped = Math.max(200, Math.min(650, raw));
    if (clamped !== get().historyWidth) {
      debouncedSetItem(STORAGE_KEYS.LAYOUT_HISTORY_WIDTH, String(clamped));
      set({ historyWidth: clamped });
    }
  },
  setHistoryPlacement: (placement) => {
    const prev = get().historyPlacement;
    if (placement === prev) return;
    localStorage.setItem(STORAGE_KEYS.HISTORY_PLACEMENT, placement);
    set({ historyPlacement: placement });

    const term = useTerminalStore.getState();
    if (prev === "bottom" && placement === "right") {
      // Preserve open Terminal when moving History to the right sidebar
      const wasTerminalActive =
        !get().historyCollapsed &&
        (term.activeBottomTab === "terminal" ||
          term.activeBottomTab === "split" ||
          term.sessions.length > 0);
      term.setTerminalOpenWhenRight(wasTerminalActive);
      if (term.activeBottomTab === "split") {
        term.setActiveBottomTab("terminal");
      }
    } else if (prev === "right" && placement === "bottom") {
      // When moving History back to bottom while Terminal is open at the bottom,
      // switch to Split View so neither History nor Terminal disappears
      if (term.terminalOpenWhenRight && !get().historyCollapsed) {
        term.setActiveBottomTab("split");
      } else {
        term.setActiveBottomTab("history");
        get().setHistoryCollapsed(false);
      }
    }
  },
  toggleHistoryPlacement: () => {
    const next: HistoryPlacement = get().historyPlacement === "bottom" ? "right" : "bottom";
    get().setHistoryPlacement(next);
  },
  setHistoryBottomSpan: (span) => {
    if (span === get().historyBottomSpan) return;
    localStorage.setItem(STORAGE_KEYS.HISTORY_BOTTOM_SPAN, span);
    set({ historyBottomSpan: span });
  },
  toggleBottomSpan: () => {
    const curr = get().historyBottomSpan;
    const next: HistoryBottomSpan =
      curr === "right_of_changes"
        ? "full_width"
        : curr === "full_width"
          ? "full_window"
          : "right_of_changes";
    localStorage.setItem(STORAGE_KEYS.HISTORY_BOTTOM_SPAN, next);
    set({ historyBottomSpan: next });
  },
  setHistoryHeight: (height) => {
    const raw = typeof height === "function" ? height(get().historyHeight) : height;
    const clamped = Math.max(140, Math.min(650, raw));
    if (clamped !== get().historyHeight) {
      debouncedSetItem(STORAGE_KEYS.HISTORY_HEIGHT, String(clamped));
      set({ historyHeight: clamped });
    }
  },
  setHistoryCollapsed: (collapsed) => {
    const raw = typeof collapsed === "function" ? collapsed(get().historyCollapsed) : collapsed;
    if (raw !== get().historyCollapsed) {
      localStorage.setItem(STORAGE_KEYS.HISTORY_COLLAPSED, String(raw));
      set({ historyCollapsed: raw });
    }
  },
  updateLayout: (layout) => {
    const updates: Partial<SettingsState> = {};
    const curr = get();
    if (layout.sidebarWidth !== undefined) {
      const w = Math.max(180, Math.min(450, Number(layout.sidebarWidth)));
      if (w !== curr.sidebarWidth) {
        localStorage.setItem(STORAGE_KEYS.LAYOUT_SIDEBAR_WIDTH, String(w));
        updates.sidebarWidth = w;
      }
    }
    if (layout.changesWidth !== undefined) {
      const w = Math.max(220, Math.min(550, Number(layout.changesWidth)));
      if (w !== curr.changesWidth) {
        localStorage.setItem(STORAGE_KEYS.LAYOUT_CHANGES_WIDTH, String(w));
        updates.changesWidth = w;
      }
    }
    if (layout.historyWidth !== undefined) {
      const w = Math.max(200, Math.min(650, Number(layout.historyWidth)));
      if (w !== curr.historyWidth) {
        localStorage.setItem(STORAGE_KEYS.LAYOUT_HISTORY_WIDTH, String(w));
        updates.historyWidth = w;
      }
    }
    if (layout.historyPlacement === "right" || layout.historyPlacement === "bottom") {
      if (layout.historyPlacement !== curr.historyPlacement) {
        localStorage.setItem(STORAGE_KEYS.HISTORY_PLACEMENT, layout.historyPlacement);
        updates.historyPlacement = layout.historyPlacement;
      }
    }
    if (
      layout.historyBottomSpan === "right_of_changes" ||
      layout.historyBottomSpan === "full_width" ||
      layout.historyBottomSpan === "full_window"
    ) {
      if (layout.historyBottomSpan !== curr.historyBottomSpan) {
        localStorage.setItem(STORAGE_KEYS.HISTORY_BOTTOM_SPAN, layout.historyBottomSpan);
        updates.historyBottomSpan = layout.historyBottomSpan;
      }
    }
    if (layout.historyHeight !== undefined) {
      const h = Math.max(140, Math.min(650, Number(layout.historyHeight)));
      if (h !== curr.historyHeight) {
        localStorage.setItem(STORAGE_KEYS.HISTORY_HEIGHT, String(h));
        updates.historyHeight = h;
      }
    }
    if (layout.historyCollapsed !== undefined) {
      const c = layout.historyCollapsed === "true" || layout.historyCollapsed === true;
      if (c !== curr.historyCollapsed) {
        localStorage.setItem(STORAGE_KEYS.HISTORY_COLLAPSED, String(c));
        updates.historyCollapsed = c;
      }
    }
    if (Object.keys(updates).length > 0) {
      set(updates);
    }
  },

  // History settings
  historyAllRefs: readStoredHistoryAllRefs(),
  historyDescCollapsed: readStoredHistoryDescCollapsed(),
  historyViewMode: readStoredHistoryViewMode(),
  historyDetailWidth: readStoredHistoryDetailWidth(),
  historyDetailHeight: readStoredHistoryDetailHeight(),

  setHistoryAllRefs: (val) => {
    const raw = typeof val === "function" ? val(get().historyAllRefs) : val;
    if (raw === get().historyAllRefs) return;
    localStorage.setItem(STORAGE_KEYS.HISTORY_ALL_REFS, String(raw));
    set({ historyAllRefs: raw });
  },
  setHistoryDescCollapsed: (val) => {
    const raw = typeof val === "function" ? val(get().historyDescCollapsed) : val;
    if (raw === get().historyDescCollapsed) return;
    localStorage.setItem(STORAGE_KEYS.HISTORY_DESC_COLLAPSED, String(raw));
    set({ historyDescCollapsed: raw });
  },
  setHistoryViewMode: (mode) => {
    if (mode === get().historyViewMode) return;
    localStorage.setItem(STORAGE_KEYS.HISTORY_VIEW_MODE, mode);
    set({ historyViewMode: mode });
  },
  setHistoryDetailWidth: (width) => {
    const raw = typeof width === "function" ? width(get().historyDetailWidth) : width;
    const clamped = Math.max(180, Math.min(720, Math.round(raw)));
    if (clamped !== get().historyDetailWidth) {
      localStorage.setItem(STORAGE_KEYS.HISTORY_DETAIL_WIDTH, String(clamped));
      set({ historyDetailWidth: clamped });
    }
  },
  setHistoryDetailHeight: (height) => {
    const raw = typeof height === "function" ? height(get().historyDetailHeight) : height;
    const clamped = Math.max(150, Math.min(600, Math.round(raw)));
    if (clamped !== get().historyDetailHeight) {
      localStorage.setItem(STORAGE_KEYS.HISTORY_DETAIL_HEIGHT, String(clamped));
      set({ historyDetailHeight: clamped });
    }
  },
  updateHistory: (history) => {
    const updates: Partial<SettingsState> = {};
    const curr = get();
    if (history.allRefs !== undefined) {
      const v = history.allRefs === "true" || history.allRefs === true;
      if (v !== curr.historyAllRefs) {
        localStorage.setItem(STORAGE_KEYS.HISTORY_ALL_REFS, String(v));
        updates.historyAllRefs = v;
      }
    }
    if (history.descCollapsed !== undefined) {
      const v = history.descCollapsed === "true" || history.descCollapsed === true;
      if (v !== curr.historyDescCollapsed) {
        localStorage.setItem(STORAGE_KEYS.HISTORY_DESC_COLLAPSED, String(v));
        updates.historyDescCollapsed = v;
      }
    }
    if (history.viewMode === "list" || history.viewMode === "tree") {
      if (history.viewMode !== curr.historyViewMode) {
        localStorage.setItem(STORAGE_KEYS.HISTORY_VIEW_MODE, history.viewMode);
        updates.historyViewMode = history.viewMode;
      }
    }
    if (history.detailWidth !== undefined) {
      const raw = typeof history.detailWidth === "string" ? Number(history.detailWidth) : history.detailWidth;
      if (!Number.isNaN(raw)) {
        const clamped = Math.max(180, Math.min(720, raw));
        if (clamped !== curr.historyDetailWidth) {
          localStorage.setItem(STORAGE_KEYS.HISTORY_DETAIL_WIDTH, String(clamped));
          updates.historyDetailWidth = clamped;
        }
      }
    }
    if (history.detailHeight !== undefined) {
      const raw = typeof history.detailHeight === "string" ? Number(history.detailHeight) : history.detailHeight;
      if (!Number.isNaN(raw)) {
        const clamped = Math.max(120, Math.min(500, raw));
        if (clamped !== curr.historyDetailHeight) {
          localStorage.setItem(STORAGE_KEYS.HISTORY_DETAIL_HEIGHT, String(clamped));
          updates.historyDetailHeight = clamped;
        }
      }
    }
    if (Object.keys(updates).length > 0) {
      set(updates);
    }
  },

  // Diff
  diffSideBySide: readStoredDiffSideBySide(),
  diffIgnoreWhitespace: readStoredDiffIgnoreWhitespace(),
  diffWordWrap: readStoredDiffWordWrap(),

  setDiffSideBySide: (val) => {
    if (val === get().diffSideBySide) return;
    localStorage.setItem(STORAGE_KEYS.DIFF_SIDE_BY_SIDE, String(val));
    set({ diffSideBySide: val });
  },
  setDiffIgnoreWhitespace: (val) => {
    if (val === get().diffIgnoreWhitespace) return;
    localStorage.setItem(STORAGE_KEYS.DIFF_IGNORE_WHITESPACE, String(val));
    set({ diffIgnoreWhitespace: val });
  },
  setDiffWordWrap: (val) => {
    if (val === get().diffWordWrap) return;
    localStorage.setItem(STORAGE_KEYS.DIFF_WORD_WRAP, String(val));
    set({ diffWordWrap: val });
  },
  updateDiff: (diff) => {
    const updates: Partial<SettingsState> = {};
    const curr = get();
    if (diff.sideBySide !== undefined) {
      const v = diff.sideBySide === "true" || diff.sideBySide === true;
      if (v !== curr.diffSideBySide) {
        localStorage.setItem(STORAGE_KEYS.DIFF_SIDE_BY_SIDE, String(v));
        updates.diffSideBySide = v;
      }
    }
    if (diff.ignoreWhitespace !== undefined) {
      const v = diff.ignoreWhitespace === "true" || diff.ignoreWhitespace === true;
      if (v !== curr.diffIgnoreWhitespace) {
        localStorage.setItem(STORAGE_KEYS.DIFF_IGNORE_WHITESPACE, String(v));
        updates.diffIgnoreWhitespace = v;
      }
    }
    if (diff.wordWrap !== undefined) {
      const v = diff.wordWrap === "true" || diff.wordWrap === true;
      if (v !== curr.diffWordWrap) {
        localStorage.setItem(STORAGE_KEYS.DIFF_WORD_WRAP, String(v));
        updates.diffWordWrap = v;
      }
    }
    if (Object.keys(updates).length > 0) {
      set(updates);
    }
  },
}));

// Apply on initial load
applyCustomCursors(readStoredCustomCursors());

