-- Track last usage time so the UI can restore the user's last-selected
-- account after an app restart instead of defaulting to the most-recently
-- created one.

ALTER TABLE accounts ADD COLUMN last_used_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_accounts_last_used ON accounts(last_used_at DESC);

-- Bootstrap: set last_used_at = created_at for all existing accounts so
-- the query "ORDER BY last_used_at DESC" still returns a sensible result
-- before any new "touch" writes have happened.
UPDATE accounts SET last_used_at = created_at WHERE last_used_at IS NULL;
