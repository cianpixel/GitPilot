-- Migration V007: SFTP connection profiles
CREATE TABLE IF NOT EXISTS sftp_profiles (
    id TEXT PRIMARY KEY NOT NULL,
    repo_id TEXT,
    name TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL DEFAULT 22,
    username TEXT NOT NULL,
    auth_type TEXT NOT NULL DEFAULT 'password', -- 'password' | 'private_key'
    key_path TEXT,
    password TEXT,
    passphrase TEXT,
    remote_path TEXT NOT NULL DEFAULT '/',
    ignore_patterns TEXT NOT NULL DEFAULT '.git,node_modules,target,dist,.DS_Store,.vscode,.idea',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sftp_profiles_repo_id ON sftp_profiles(repo_id);
