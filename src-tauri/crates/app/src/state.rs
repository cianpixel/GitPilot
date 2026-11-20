//! Application state held by Tauri: a single `AppState` instance is managed
//! under `app.manage()` and accessible from commands via `tauri::State`.

use anyhow::Context;
use gitpilot_accounts::KeyringStore;
use gitpilot_ai_engine::{
    anthropic::AnthropicProvider, gemini::GeminiProvider, ollama::OllamaProvider,
    openai::OpenAiProvider, LlmClient, LlmProvider,
};
use gitpilot_db::{self as db, Db};
use secrecy::SecretString;
use std::path::PathBuf;
use tokio::sync::RwLock;

/// Returns the keyring slot for an AI provider. Scoping keys by provider
/// means switching providers in Settings doesn't strand the previous
/// provider's credential in the wrong slot, and avoids accidentally
/// injecting an OpenAI key into a Gemini client.
///
/// The OpenAI-compatible free providers (Groq, OpenRouter, Cerebras,
/// Mistral, NVIDIA, Cloudflare) each get their own slot even though they
/// all run through the `OpenAiProvider` engine — otherwise saving a
/// Groq key with `api_key: Some(...)` while an OpenAI key was already
/// stored would overwrite the OpenAI key, and the `hasApiKey("openai")`
/// probe in the UI would lie about it.
pub fn keyring_for(kind: ProviderKind) -> &'static str {
    match kind {
        ProviderKind::OpenAi => "gitpilot:ai:openai",
        ProviderKind::OpenAiCompatible => "gitpilot:ai:openai_compatible",
        ProviderKind::Anthropic => "gitpilot:ai:anthropic",
        ProviderKind::Gemini => "gitpilot:ai:gemini",
        ProviderKind::Ollama => "gitpilot:ai:ollama",
        ProviderKind::Groq => "gitpilot:ai:groq",
        ProviderKind::OpenRouter => "gitpilot:ai:openrouter",
        ProviderKind::Cerebras => "gitpilot:ai:cerebras",
        ProviderKind::Mistral => "gitpilot:ai:mistral",
        ProviderKind::Nvidia => "gitpilot:ai:nvidia",
        ProviderKind::Cloudflare => "gitpilot:ai:cloudflare",
    }
}

/// Returns the keyring slot for a provider id string. Used by IPC
/// commands that receive a string (from the frontend) rather than a
/// typed enum value. Unknown ids fall back to the OpenAI slot, matching
/// the legacy `ProviderKind::from_db` behavior so existing call sites
/// don't break.
pub fn keyring_for_id(provider_id: &str) -> &'static str {
    keyring_for(ProviderKind::from_db(provider_id))
}

pub struct AppState {
    pub db: Db,
    pub ai: RwLock<AiConfig>,
    pub watcher: std::sync::Mutex<Option<crate::watcher::RepoWatcher>>,
    pub sftp_cancelled: std::sync::Arc<std::sync::atomic::AtomicBool>,
    /// Registry of in-flight clone operations, keyed by the per-clone
    /// token returned to the frontend. Each entry carries the cooperative
    /// cancel flag (for the libgit2 fallback) and a slot for the `git
    /// clone` subprocess PID (for the CLI path). Cleaned up automatically
    /// when the clone finishes (or when cancelled).
    pub active_clones:
        std::sync::Mutex<std::collections::HashMap<u32, crate::commands::repos::ActiveCloneHandle>>,
    pub terminals: crate::commands::terminal::TerminalRegistry,
}

pub struct AiConfig {
    pub provider_kind: ProviderKind,
    pub model: String,
    pub base_url: Option<String>,
    pub client: Option<LlmClient>,
}

/// Every AI provider the frontend may surface in the Settings dialog.
/// The OpenAI-compatible free providers all run through the
/// `OpenAiProvider` engine under the hood — they're enumerated here so
/// each one gets its own keyring slot and so the UI's provider id
/// round-trips through the IPC layer without lossy fallback.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderKind {
    OpenAi,
    OpenAiCompatible,
    Anthropic,
    Ollama,
    Gemini,
    Groq,
    OpenRouter,
    Cerebras,
    Mistral,
    Nvidia,
    Cloudflare,
}

impl ProviderKind {
    /// The stable string id the frontend uses in its provider config.
    #[allow(dead_code)]
    pub fn as_id(&self) -> &'static str {
        match self {
            ProviderKind::OpenAi => "openai",
            ProviderKind::OpenAiCompatible => "openai_compatible",
            ProviderKind::Anthropic => "anthropic",
            ProviderKind::Ollama => "ollama",
            ProviderKind::Gemini => "gemini",
            ProviderKind::Groq => "groq",
            ProviderKind::OpenRouter => "openrouter",
            ProviderKind::Cerebras => "cerebras",
            ProviderKind::Mistral => "mistral",
            ProviderKind::Nvidia => "nvidia",
            ProviderKind::Cloudflare => "cloudflare",
        }
    }

    /// Parse the persisted provider string into a `ProviderKind`. Unknown
    /// values fall back to OpenAI rather than failing startup — the Settings
    /// dialog can repair the row on next save.
    pub fn from_db(s: &str) -> Self {
        match s {
            "openai_compatible" | "openai-compatible" => Self::OpenAiCompatible,
            "anthropic" => Self::Anthropic,
            "ollama" => Self::Ollama,
            "gemini" => Self::Gemini,
            "groq" => Self::Groq,
            "openrouter" => Self::OpenRouter,
            "cerebras" => Self::Cerebras,
            "mistral" => Self::Mistral,
            "nvidia" => Self::Nvidia,
            "cloudflare" => Self::Cloudflare,
            _ => Self::OpenAi,
        }
    }
}

impl AppState {
    pub fn initialize(_data_dir: PathBuf, db_path: PathBuf) -> anyhow::Result<Self> {
        let db = Db::open(&db_path).context("opening database")?;

        // Pull the persisted AI settings and rebuild the LLM client
        // eagerly. The runtime `state.ai` would otherwise hold the OpenAI
        // default from the hardcoded initializer until the user opened
        // Settings and hit Save again — the user's saved Gemini key
        // would be ignored in the meantime.
        //
        // Lookup order on startup:
        //   1. The active-provider singleton row tells us which
        //      `ai_settings_v2` row to hydrate.
        //   2. If no active row exists (fresh install), fall back to
        //      the most recently updated `ai_settings_v2` row.
        //   3. If no rows at all, leave the client unset and let the
        //      UI surface a "not configured" state.
        let active = db::ai_settings::get_active(&db).ok().flatten();
        let active_provider_id = active.as_ref().map(|r| r.provider.clone()).or_else(|| {
            db::ai_settings::list_all(&db)
                .ok()
                .and_then(|rows| rows.into_iter().next())
                .map(|r| r.provider)
        });

        let ai = match active_provider_id {
            Some(provider_id) => {
                let row = db::ai_settings::get_for_provider(&db, &provider_id)
                    .ok()
                    .flatten();
                match row {
                    Some(row) => {
                        let kind = ProviderKind::from_db(&row.provider);
                        let key = KeyringStore::new().get(keyring_for(kind)).ok();
                        let effective_ua =
                            if row.user_agent_enabled != 0 {
                                Some(row.user_agent.clone().unwrap_or_else(|| {
                                    db::ai_settings::DEFAULT_USER_AGENT.to_string()
                                }))
                            } else {
                                None
                            };
                        let client = match Self::try_build(
                            kind,
                            row.model.clone(),
                            row.base_url.clone(),
                            key.clone(),
                            effective_ua,
                            row.api_type.clone(),
                        ) {
                            Ok(c) => Some(c),
                            Err(e) => {
                                // Key missing / model invalid — keep the
                                // row's metadata so the Settings dialog
                                // can show it, but leave the client unset
                                // so generation reports "not configured"
                                // until the user re-saves.
                                tracing::warn!(
                                    target: "app",
                                    "could not rebuild AI client from persisted settings: {e:#}"
                                );
                                None
                            }
                        };
                        AiConfig {
                            provider_kind: kind,
                            model: row.model,
                            base_url: row.base_url,
                            client,
                        }
                    }
                    None => Self::default_ai(),
                }
            }
            None => Self::default_ai(),
        };

        Ok(Self {
            db,
            ai: RwLock::new(ai),
            watcher: std::sync::Mutex::new(None),
            sftp_cancelled: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            active_clones: std::sync::Mutex::new(std::collections::HashMap::new()),
            terminals: crate::commands::terminal::new_terminal_registry(),
        })
    }

    /// Construct a fresh `AiConfig` with no client. Used as the fallback
    /// when the DB has no persisted AI rows at all.
    fn default_ai() -> AiConfig {
        AiConfig {
            provider_kind: ProviderKind::OpenAi,
            model: gitpilot_ai_engine::openai::DEFAULT_MODEL.to_string(),
            base_url: None,
            client: None,
        }
    }

    fn try_build(
        kind: ProviderKind,
        model: String,
        base_url: Option<String>,
        key: Option<SecretString>,
        user_agent: Option<String>,
        api_type: Option<String>,
    ) -> anyhow::Result<LlmClient> {
        let provider: Box<dyn LlmProvider> = match kind {
            ProviderKind::OpenAi => {
                let key = key.ok_or_else(|| anyhow::anyhow!("OpenAI requires an API key"))?;
                let mut p = OpenAiProvider::with_model(key, model);
                if let Some(url) = base_url {
                    p = p.with_base_url(url);
                }
                if let Some(ua) = user_agent {
                    p = p.with_user_agent(ua);
                }
                p = p.with_api_type(gitpilot_ai_engine::OpenAiApiType::from_str_opt(
                    api_type.as_deref(),
                ));
                Box::new(p)
            }
            ProviderKind::OpenAiCompatible => {
                let key =
                    key.ok_or_else(|| anyhow::anyhow!("OpenAI Compatible requires an API key"))?;
                let mut p = OpenAiProvider::with_model(key, model);
                if let Some(url) = base_url {
                    p = p.with_base_url(url);
                }
                if let Some(ua) = user_agent {
                    p = p.with_user_agent(ua);
                }
                p = p.with_api_type(gitpilot_ai_engine::OpenAiApiType::from_str_opt(
                    api_type.as_deref(),
                ));
                Box::new(p)
            }
            ProviderKind::Anthropic => {
                let key = key.ok_or_else(|| anyhow::anyhow!("Anthropic requires an API key"))?;
                let mut p = AnthropicProvider::with_model(key, model);
                if let Some(url) = base_url {
                    p = p.with_base_url(url);
                }
                if let Some(ua) = user_agent {
                    p = p.with_user_agent(ua);
                }
                Box::new(p)
            }
            ProviderKind::Ollama => {
                let mut p = OllamaProvider::with_model(model);
                if let Some(url) = base_url {
                    p = p.with_base_url(url);
                }
                if let Some(ua) = user_agent {
                    p = p.with_user_agent(ua);
                }
                Box::new(p)
            }
            ProviderKind::Gemini => {
                let key = key.ok_or_else(|| anyhow::anyhow!("Gemini requires an API key"))?;
                let mut p = GeminiProvider::with_model(key, model);
                if let Some(url) = base_url {
                    p = p.with_base_url(url);
                }
                if let Some(ua) = user_agent {
                    p = p.with_user_agent(ua);
                }
                Box::new(p)
            }
            // OpenAI-compatible free providers all run through the
            // OpenAiProvider engine — only the base URL differs. We
            // treat the configured base_url as authoritative so the user
            // can override the default if a provider moves endpoints.
            ProviderKind::Groq
            | ProviderKind::OpenRouter
            | ProviderKind::Cerebras
            | ProviderKind::Mistral
            | ProviderKind::Nvidia
            | ProviderKind::Cloudflare => {
                let key = key.ok_or_else(|| {
                    anyhow::anyhow!(
                        "{kind_label} requires an API key",
                        kind_label = match kind {
                            ProviderKind::Groq => "Groq",
                            ProviderKind::OpenRouter => "OpenRouter",
                            ProviderKind::Cerebras => "Cerebras",
                            ProviderKind::Mistral => "Mistral",
                            ProviderKind::Nvidia => "NVIDIA NIM",
                            ProviderKind::Cloudflare => "Cloudflare",
                            _ => unreachable!(),
                        }
                    )
                })?;
                let mut p = OpenAiProvider::with_model(key, model);
                if let Some(url) = base_url {
                    p = p.with_base_url(url);
                }
                if let Some(ua) = user_agent {
                    p = p.with_user_agent(ua);
                }
                p = p.with_api_type(gitpilot_ai_engine::OpenAiApiType::from_str_opt(
                    api_type.as_deref(),
                ));
                Box::new(p)
            }
        };
        Ok(LlmClient::new(provider))
    }

    pub fn build_client(
        &self,
        kind: ProviderKind,
        model: String,
        base_url: Option<String>,
        key: Option<SecretString>,
        user_agent: Option<String>,
        api_type: Option<String>,
    ) -> anyhow::Result<LlmClient> {
        Self::try_build(kind, model, base_url, key, user_agent, api_type)
    }
}
