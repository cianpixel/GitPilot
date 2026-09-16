//! AI commands: settings + commit-message streaming.
//!
//! Streaming is delivered via `App::emit` on the `ai://commit-message` event
//! channel. Each event payload is a `CommitMessageChunk` from the engine.

use crate::commands::CommandResult;
use crate::state::{keyring_for, keyring_for_id, AppState, ProviderKind};
use gitpilot_accounts::KeyringStore;
use gitpilot_ai_engine::{CommitMessageChunk, CommitMessageRequest, CommitMessageResult};
use gitpilot_db as db;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

const EVENT_AI_COMMIT: &str = "ai://commit-message";

/// One persisted AI configuration row. Returned by the list / get
/// commands and consumed by the frontend's per-tab cache. Fields map 1:1
/// to columns in `ai_settings_v2`.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AiSettingsView {
    pub provider: String,
    pub model: String,
    pub base_url: Option<String>,
    pub style_learning_enabled: bool,
    pub max_diff_chars: usize,
    /// Whether an API key is already stored in the OS keyring for this
    /// provider. We never return the key itself — only its existence —
    /// so the Settings UI can render a "saved" hint and avoid asking the
    /// user to retype it on every open.
    pub has_api_key: bool,
}

/// Aggregate view of the AI configuration: every persisted provider row
/// plus the currently-active provider id. The frontend hydrates its
/// per-tab cache from this single response on dialog open.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AiSettingsBundleView {
    pub active_provider: Option<String>,
    pub providers: Vec<AiSettingsView>,
}

/// List every persisted provider row, plus the active provider id. The
/// frontend uses this on dialog open to seed its per-tab cache so
/// switching tabs doesn't lose saved values across sessions.
#[tauri::command]
pub async fn ai_settings_list(state: State<'_, AppState>) -> CommandResult<AiSettingsBundleView> {
    let rows = db::ai_settings::list_all(&state.db)?;
    let active = db::ai_settings::get_active(&state.db)?;
    let mut providers = Vec::with_capacity(rows.len());
    for row in rows {
        let has_api_key = KeyringStore::new()
            .get(keyring_for_id(&row.provider))
            .is_ok();
        providers.push(AiSettingsView {
            provider: row.provider,
            model: row.model,
            base_url: row.base_url,
            style_learning_enabled: row.style_learning_enabled != 0,
            max_diff_chars: row.max_diff_chars as usize,
            has_api_key,
        });
    }
    Ok(AiSettingsBundleView {
        active_provider: active.map(|a| a.provider),
        providers,
    })
}

/// Probe a single provider's keyring slot. The frontend uses this when
/// the user visits a tab that wasn't in the cached list (e.g. never
/// saved a key, but might have one in the keychain from a prior
/// version of the app).
#[tauri::command]
pub async fn ai_has_api_key(provider: String) -> CommandResult<bool> {
    Ok(KeyringStore::new().get(keyring_for_id(&provider)).is_ok())
}

#[derive(Debug, Deserialize)]
pub struct AiSettingsInput {
    pub provider: String,
    pub model: String,
    pub base_url: Option<String>,
    /// API key (plain). Stored in the OS keyring slot for this provider.
    /// If `None` we leave whatever was previously stored for *this
    /// provider* alone. If `Some("")` we treat it the same as `None`
    /// — the dialog always sends the current input value, which is
    /// empty when the user hasn't typed anything.
    pub api_key: Option<String>,
    pub style_learning_enabled: bool,
    pub max_diff_chars: usize,
    /// Optional. When true, also rebuild the runtime LLM client and
    /// mark this provider as the active one. The frontend sets this to
    /// true when the user hits "Save" on the AI section (vs. just
    /// editing fields in a tab they don't intend to use yet).
    #[serde(default)]
    pub make_active: bool,
}

/// Upsert the per-provider row and optionally rebuild the runtime
/// client. The frontend drives both list-then-cache and save flows
/// through this single command so the storage layer stays the source of
/// truth for which provider is "current".
#[tauri::command]
pub async fn ai_settings_set(
    app: AppHandle,
    state: State<'_, AppState>,
    input: AiSettingsInput,
) -> CommandResult<()> {
    let kind = ProviderKind::from_db(&input.provider);
    let slot = keyring_for(kind);

    // Persist the API key into the provider-scoped keyring slot if the
    // user supplied a new non-empty value. Empty / None leaves the
    // existing slot untouched, which is the right behavior for "Save
    // without touching my key".
    if let Some(k) = &input.api_key {
        if !k.is_empty() {
            KeyringStore::new()
                .set(slot, secrecy::SecretString::new(k.clone().into_boxed_str()))
                .map_err(|e| crate::commands::CommandError::Auth(e.to_string()))?;
        }
    }

    let now = chrono::Utc::now().timestamp();
    let row = db::ai_settings::AiSettingsRow {
        provider: input.provider.clone(),
        model: input.model.clone(),
        base_url: input.base_url.clone(),
        api_key_ref: Some(slot.to_string()),
        style_learning_enabled: if input.style_learning_enabled { 1 } else { 0 },
        max_diff_chars: input.max_diff_chars as i64,
        updated_at: now,
    };
    db::ai_settings::upsert(&state.db, &row)?;

    if input.make_active {
        db::ai_settings::set_active(&state.db, &input.provider)?;
        // Rebuild the LLM client for the new active provider. We pull
        // the key from keyring so the freshly-saved value is in effect
        // immediately.
        let key = KeyringStore::new().get(slot).ok();
        let client = state.build_client(kind, input.model.clone(), input.base_url.clone(), key)?;
        let mut ai = state.ai.write().await;
        ai.provider_kind = kind;
        ai.model = input.model.clone();
        ai.base_url = input.base_url.clone();
        ai.client = Some(client);
    }

    let _ = app.emit("ai://settings-changed", ());
    Ok(())
}

/// Switch which provider is active without changing any provider's
/// configuration. Used by the "Use this provider" / provider-switch
/// controls in the UI.
#[tauri::command]
pub async fn ai_settings_set_active(
    app: AppHandle,
    state: State<'_, AppState>,
    provider: String,
) -> CommandResult<()> {
    let kind = ProviderKind::from_db(&provider);
    let row = match db::ai_settings::get_for_provider(&state.db, &provider)? {
        Some(r) => r,
        None => {
            return Err(crate::commands::CommandError::Ai(format!(
                "no saved configuration for provider '{provider}'"
            )));
        }
    };
    db::ai_settings::set_active(&state.db, &provider)?;
    let key = KeyringStore::new().get(keyring_for(kind)).ok();
    let client = state.build_client(kind, row.model.clone(), row.base_url.clone(), key)?;
    let mut ai = state.ai.write().await;
    ai.provider_kind = kind;
    ai.model = row.model;
    ai.base_url = row.base_url;
    ai.client = Some(client);
    let _ = app.emit("ai://settings-changed", ());
    Ok(())
}

/// Delete the per-provider row and its keyring entry. The frontend uses
/// this when the user explicitly wants to "forget" a provider (e.g.
/// they typed the wrong key and want to start over).
#[tauri::command]
pub async fn ai_settings_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    provider: String,
) -> CommandResult<()> {
    let kind = ProviderKind::from_db(&provider);
    db::ai_settings::delete_for_provider(&state.db, &provider)?;
    // Drop the keyring entry too. KeyringStore::delete is idempotent:
    // deleting a slot that doesn't exist returns Ok(()).
    let _ = KeyringStore::new().delete(keyring_for(kind));

    // If we just deleted the active provider, reset the runtime client
    // so generation reports "not configured" until the user picks a new
    // one. We do NOT promote any other provider automatically — the
    // frontend is expected to follow up with `ai_settings_set_active`
    // or another save.
    let active = db::ai_settings::get_active(&state.db)?;
    let active_id = active.as_ref().map(|r| r.provider.as_str());
    if active_id == Some(provider.as_str()) {
        let mut ai = state.ai.write().await;
        ai.client = None;
    }

    let _ = app.emit("ai://settings-changed", ());
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct GenerateInput {
    pub diff: String,
    pub branch: Option<String>,
    pub recent_commits: Vec<String>,
    pub locale: Option<String>,
    /// Optional client-supplied correlation id echoed back on each event.
    pub correlation_id: Option<String>,
}

#[tauri::command]
pub async fn generate_commit_message(
    app: AppHandle,
    state: State<'_, AppState>,
    input: GenerateInput,
) -> CommandResult<CommitMessageResult> {
    // Borrow the client for the duration of the call; no clone needed.
    let has_client = state.ai.read().await.client.is_some();
    if !has_client {
        return Err(crate::commands::CommandError::Ai(
            "AI provider not configured yet".into(),
        ));
    }
    let (style_learning_enabled, max_diff_chars) = db::ai_settings::get_active(&state.db)
        .ok()
        .flatten()
        .and_then(|active| {
            db::ai_settings::get_for_provider(&state.db, &active.provider)
                .ok()
                .flatten()
        })
        .map(|s| (s.style_learning_enabled != 0, s.max_diff_chars as usize))
        .unwrap_or((true, 8_192));

    let recent_commits = if style_learning_enabled {
        input.recent_commits
    } else {
        Vec::new()
    };

    let req = CommitMessageRequest {
        diff: input.diff,
        branch: input.branch,
        recent_commits,
        max_diff_chars: if max_diff_chars > 0 {
            max_diff_chars
        } else {
            8_192
        },
        locale: input.locale,
    };

    let correlation = input
        .correlation_id
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let app_clone = app.clone();
    let correlation_clone = correlation.clone();

    // Temporarily take the client out so we can call its (async, consuming
    // by ref) method without holding the read lock across await points.
    let client = state
        .ai
        .write()
        .await
        .client
        .take()
        .ok_or_else(|| crate::commands::CommandError::Ai("AI provider missing".into()))?;

    let result = client
        .generate(&req, &mut move |chunk: CommitMessageChunk| {
            let _ = app_clone.emit(
                EVENT_AI_COMMIT,
                AiEvent {
                    correlation_id: correlation_clone.clone(),
                    chunk,
                },
            );
        })
        .await;

    // Put the client back.
    state.ai.write().await.client = Some(client);

    Ok(result?)
}

#[derive(Debug, Serialize, Clone)]
struct AiEvent {
    correlation_id: String,
    chunk: CommitMessageChunk,
}
