/**
 * Centralized registry of all localStorage keys used across GitPilot.
 * Avoid hardcoded string literals and ensure consistency across stores and backup/restore.
 */
export const STORAGE_KEYS = {
  THEME: "gitpilot.theme",
  CUSTOM_CURSORS: "gitpilot.customCursors",
  LANG: "gitpilot.lang",
  REPOS_ORDER: "gitpilot.repos.order",
  SFTP_BADGE_STYLE: "gitpilot.sftp.badgeStyle",
  SFTP_COMPARE_MODE: "gitpilot.sftp.compareMode",
  SFTP_HASH_IGNORE_EXTS: "gitpilot.sftp.hashIgnoreExts",
  SFTP_HASH_IGNORE_EXTS_ENABLED: "gitpilot.sftp.hashIgnoreExtsEnabled",
  SFTP_HASH_MAX_SIZE_MB: "gitpilot.sftp.hashMaxSizeMb",
  SFTP_HASH_MAX_SIZE_ENABLED: "gitpilot.sftp.hashMaxSizeEnabled",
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
  DIFF_SIDE_BY_SIDE: "gitpilot.diff.sideBySide",
  DIFF_IGNORE_WHITESPACE: "gitpilot.diff.ignoreWhitespace",
  DIFF_WORD_WRAP: "gitpilot.diff.wordWrap",
} as const;
