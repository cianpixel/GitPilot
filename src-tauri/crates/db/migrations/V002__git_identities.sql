-- Curated git identities for quick-switching in the commit dialog.
--
-- Distinct from `accounts`: an entry here is just (name, email) plus an
-- optional pointer to a GitHub/GitLab account so we can also switch
-- credentials in one click.

CREATE TABLE IF NOT EXISTS git_identities (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    avatar_url TEXT,
    -- 'github' | 'gitlab' | NULL
    provider TEXT,
    -- FK accounts.id; NULL = no linked remote account
    linked_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    last_used_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE(name, email)
);

CREATE INDEX IF NOT EXISTS idx_git_identities_last_used
    ON git_identities(last_used_at DESC);

CREATE INDEX IF NOT EXISTS idx_git_identities_linked
    ON git_identities(linked_account_id);