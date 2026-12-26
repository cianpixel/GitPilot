/**
 * Centralized registry of all localStorage keys used across GitPilot.
 * Avoid hardcoded string literals and ensure consistency across stores and backup/restore.
 */
export const STORAGE_KEYS = {
  THEME: "gitpilot.theme",
  CUSTOM_CURSORS: "gitpilot.customCursors",
  LANG: "gitpilot.lang",
  APP_UPDATE_LAST_CHECK: "gitpilot.updates.lastCheck",
  REPOS_ORDER: "gitpilot.repos.order",
  SFTP_BADGE_STYLE: "gitpilot.sftp.badgeStyle",
  SFTP_RESPECT_GITIGNORE: "gitpilot.sftp.respectGitignore",
  SFTP_COMPARE_MODE: "gitpilot.sftp.compareMode",
  SFTP_HASH_IGNORE_EXTS: "gitpilot.sftp.hashIgnoreExts",
  SFTP_HASH_IGNORE_EXTS_ENABLED: "gitpilot.sftp.hashIgnoreExtsEnabled",
  SFTP_HASH_MAX_SIZE_MB: "gitpilot.sftp.hashMaxSizeMb",
  SFTP_HASH_MAX_SIZE_ENABLED: "gitpilot.sftp.hashMaxSizeEnabled",
  SFTP_HASH_FALLBACK_MTIME: "gitpilot.sftp.hashFallbackMtime",
  SFTP_HASH_MAX_SIZE_FALLBACK: "gitpilot.sftp.hashMaxSizeFallback",
  SFTP_HASH_IGNORE_EXTS_FALLBACK: "gitpilot.sftp.hashIgnoreExtsFallback",
  SFTP_HASH_STREAM_FALLBACK: "gitpilot.sftp.hashStreamFallback",
  SFTP_PRESERVE_MTIME: "gitpilot.sftp.preserveMtime",
  CHANGES_VIEW_MODE: "gitpilot.changes.viewMode",
  CLONE_BASE_DIR: "gitpilot.clone.baseDir",
  LAYOUT_SIDEBAR_WIDTH: "gitpilot.layout.sidebarWidth",
  LAYOUT_CHANGES_WIDTH: "gitpilot.layout.changesWidth",
  LAYOUT_HISTORY_WIDTH: "gitpilot.layout.historyWidth",
  HISTORY_PLACEMENT: "gitpilot.history.placement",
  HISTORY_BOTTOM_SPAN: "gitpilot.history.bottomSpan",
  HISTORY_HEIGHT: "gitpilot.history.height",
  HISTORY_COLLAPSED: "gitpilot.history.collapsed",
  HISTORY_VIEW_MODE: "gitpilot.history.viewMode",
  HISTORY_ALL_REFS: "gitpilot.history.allRefs",
  HISTORY_DESC_COLLAPSED: "gitpilot.commitDetail.descCollapsed",
  HISTORY_DETAIL_WIDTH: "gitpilot.commitDetail.width",
  HISTORY_DETAIL_HEIGHT: "gitpilot.commitDetail.height",
  DIFF_SIDE_BY_SIDE: "gitpilot.diff.sideBySide",
  DIFF_IGNORE_WHITESPACE: "gitpilot.diff.ignoreWhitespace",
  DIFF_WORD_WRAP: "gitpilot.diff.wordWrap",
  EXPLORER_SHOW_CHECKBOXES: "gitpilot.explorer.showCheckboxes",
  SFTP_REMOTE_TREE_SHOW_CHECKBOXES: "gitpilot.sftp.remoteTreeShowCheckboxes",
  BROWSE_UNINITIALIZED: "gitpilot.repos.browseUninitialized",
  TERMINAL_PREFERRED_SHELL: "gitpilot.terminal.preferredShell",
  BOTTOM_DOCK_ACTIVE_TAB: "gitpilot.bottomDock.activeTab",
  TERMINAL_OPEN_WHEN_RIGHT: "gitpilot.terminal.openWhenRight",
  TERMINAL_HEIGHT: "gitpilot.terminal.height",
  BOTTOM_SPLIT_RATIO: "gitpilot.bottomDock.splitRatio",
  TERMINAL_SHOW_SESSION_LIST: "gitpilot.terminal.showSessionList",
  TERMINAL_SESSION_LIST_WIDTH: "gitpilot.terminal.sessionListWidth",
} as const;

const debouncedStorageTimers: Record<string, ReturnType<typeof setTimeout>> = {};

/**
 * Persists a key-value pair to localStorage with debounce to avoid blocking synchronous I/O
 * during rapid high-frequency UI events like panel dragging and window resizing.
 */
export function debouncedSetItem(key: string, value: string, delay = 300): void {
  if (debouncedStorageTimers[key]) {
    clearTimeout(debouncedStorageTimers[key]);
  }
  debouncedStorageTimers[key] = setTimeout(() => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
    delete debouncedStorageTimers[key];
  }, delay);
}
