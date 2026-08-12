-- Initial schema for GitPilot.

CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    username TEXT NOT NULL,
    email TEXT NOT NULL,
    display_name TEXT,
    avatar_url TEXT,
    keyring_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_accounts_provider ON accounts(provider);

CREATE TABLE IF NOT EXISTS repos (
    id TEXT PRIMARY KEY,
    path TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    settings_json TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    last_scanned_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_repos_added_at ON repos(added_at);

CREATE TABLE IF NOT EXISTS ai_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    api_key_ref TEXT,
    base_url TEXT,
    style_learning_enabled INTEGER NOT NULL DEFAULT 1,
    max_diff_chars INTEGER NOT NULL DEFAULT 8192,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS commit_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_id TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    sha TEXT NOT NULL,
    message TEXT,
    ai_generated INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_commit_history_repo ON commit_history(repo_id, created_at DESC);
