-- Migration V008: Separate SFTP servers and folder profiles

CREATE TABLE IF NOT EXISTS sftp_servers (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL DEFAULT 22,
    username TEXT NOT NULL,
    auth_type TEXT NOT NULL DEFAULT 'password', -- 'password' | 'private_key'
    key_path TEXT,
    password TEXT,
    passphrase TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Recreate sftp_profiles with server_id reference
DROP TABLE IF EXISTS sftp_profiles;

CREATE TABLE IF NOT EXISTS sftp_profiles (
    id TEXT PRIMARY KEY NOT NULL,
    server_id TEXT NOT NULL,
    repo_id TEXT,
    name TEXT NOT NULL,
    remote_path TEXT NOT NULL DEFAULT '/',
    ignore_patterns TEXT NOT NULL DEFAULT '.git,node_modules,target,dist,.DS_Store,.vscode,.idea',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (server_id) REFERENCES sftp_servers(id) ON DELETE CASCADE,
    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sftp_profiles_server_id ON sftp_profiles(server_id);
CREATE INDEX IF NOT EXISTS idx_sftp_profiles_repo_id ON sftp_profiles(repo_id);
