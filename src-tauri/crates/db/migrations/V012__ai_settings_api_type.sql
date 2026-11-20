-- Migration V012: Configurable API type for OpenAI-compatible providers (chat_completions vs responses)
ALTER TABLE ai_settings_v2 ADD COLUMN api_type TEXT;
