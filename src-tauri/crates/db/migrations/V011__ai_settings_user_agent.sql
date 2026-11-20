-- Migration V011: Configurable User-Agent for AI providers.
ALTER TABLE ai_settings_v2 ADD COLUMN user_agent_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_settings_v2 ADD COLUMN user_agent TEXT;
