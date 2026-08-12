-- Per-provider AI settings.
--
-- The previous schema was a single-row `ai_settings` table (id = 1). That
-- design forced the user to re-enter provider-specific values every time
-- they switched tabs in Settings, because saving for one provider would
-- overwrite the row's `provider`/`model`/`base_url` columns. The new
-- schema stores one row per provider id so each tab can preserve its own
-- model + base URL across dialog sessions.
--
-- `active_provider` records which row is the currently-active generation
-- client; the runtime layer (`app::state::AppState::ai`) hydrates from
-- this on startup. The two keyring slots remain provider-scoped (see
-- `app::state::keyring_for`).

CREATE TABLE IF NOT EXISTS ai_settings_v2 (
    provider TEXT PRIMARY KEY,
    model TEXT NOT NULL,
    base_url TEXT,
    style_learning_enabled INTEGER NOT NULL DEFAULT 1,
    max_diff_chars INTEGER NOT NULL DEFAULT 8192,
    api_key_ref TEXT,
    updated_at INTEGER NOT NULL
);

-- One-row table tracking which provider is the active generation client.
-- Kept separate so we don't need to invent a "current" sentinel inside
-- the per-provider rows.
CREATE TABLE IF NOT EXISTS ai_settings_active (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    provider TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

-- Migrate the legacy singleton row into the new schema. We copy the
-- provider/model/base_url/style_learning/max_diff/api_key_ref columns
-- directly and remember which provider was active so the runtime picks
-- up the same one on next launch.
INSERT OR IGNORE INTO ai_settings_v2 (
    provider, model, base_url, style_learning_enabled, max_diff_chars, api_key_ref, updated_at
)
SELECT provider, model, base_url, style_learning_enabled, max_diff_chars, api_key_ref, updated_at
FROM ai_settings;

INSERT OR IGNORE INTO ai_settings_active (id, provider, updated_at)
SELECT 1, provider, updated_at FROM ai_settings;