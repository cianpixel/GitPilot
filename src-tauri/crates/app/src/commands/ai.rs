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
    /// How many recent commits are sent for style learning.
    pub style_history_count: usize,
    /// Whether commit bodies accompany those subjects.
    pub style_include_bodies: bool,
    /// How many unchanged lines are kept around each change in the diff
    /// handed to the model. `0` = changed lines only.
    pub diff_context_lines: usize,
    /// Cap on how many lines of a newly added / untracked file are shown
    /// in the diff. `0` = no cap.
    pub diff_max_new_file_lines: usize,
    /// Language the generated commit message should be written in.
    /// `None` = auto (follow the repository's recent commits).
    pub commit_message_language: Option<String>,
    /// Whether the custom User-Agent header is enabled for AI requests.
    pub user_agent_enabled: bool,
    /// Custom User-Agent header value. `None` = use the default.
    pub user_agent: Option<String>,
    /// Protocol type for OpenAI-compatible providers: "chat_completions" or "responses".
    pub api_type: Option<String>,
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
    /// Factory defaults for fields the user has never touched. Shipping
    /// these from the backend means the default lives in exactly one
    /// place (`db::ai_settings::DEFAULT_STYLE_HISTORY_COUNT`) and the
    /// frontend cannot drift from it — previously both sides hard-coded
    /// the same number and silently diverged on every change.
    pub defaults: AiSettingsDefaultsView,
}

/// Values the UI should use when a provider row predates a setting, or
/// when the user resets a field. Every number here mirrors a constant in
/// `gitpilot-db`; nothing here is user data.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AiSettingsDefaultsView {
    pub style_history_count: usize,
    pub style_history_min: usize,
    pub style_history_max: usize,
    /// Default number of unchanged context lines in the diff payload.
    pub diff_context_lines: usize,
    pub diff_context_lines_min: usize,
    pub diff_context_lines_max: usize,
    /// Default cap on newly added / untracked file lines in the diff.
    /// `0` = no cap.
    pub diff_max_new_file_lines: usize,
    pub diff_max_new_file_lines_max: usize,
    /// Default User-Agent header value for AI requests.
    pub default_user_agent: String,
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
            style_history_count: db::ai_settings::sanitise_history_count(row.style_history_count)
                as usize,
            style_include_bodies: row.style_include_bodies != 0,
            diff_context_lines: db::ai_settings::sanitise_diff_context_lines(row.diff_context_lines)
                as usize,
            diff_max_new_file_lines: db::ai_settings::sanitise_diff_max_new_file_lines(
                row.diff_max_new_file_lines,
            ) as usize,
            commit_message_language: row.commit_message_language,
            user_agent_enabled: row.user_agent_enabled != 0,
            user_agent: row.user_agent,
            api_type: row.api_type,
            has_api_key,
        });
    }
    Ok(AiSettingsBundleView {
        active_provider: active.map(|a| a.provider),
        providers,
        defaults: AiSettingsDefaultsView {
            style_history_count: db::ai_settings::DEFAULT_STYLE_HISTORY_COUNT as usize,
            style_history_min: db::ai_settings::STYLE_HISTORY_MIN as usize,
            style_history_max: db::ai_settings::STYLE_HISTORY_MAX as usize,
            diff_context_lines: db::ai_settings::DEFAULT_DIFF_CONTEXT_LINES as usize,
            diff_context_lines_min: db::ai_settings::DIFF_CONTEXT_LINES_MIN as usize,
            diff_context_lines_max: db::ai_settings::DIFF_CONTEXT_LINES_MAX as usize,
            diff_max_new_file_lines: db::ai_settings::DEFAULT_DIFF_MAX_NEW_FILE_LINES as usize,
            diff_max_new_file_lines_max: db::ai_settings::DIFF_MAX_NEW_FILE_LINES_MAX as usize,
            default_user_agent: db::ai_settings::DEFAULT_USER_AGENT.to_string(),
        },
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
    /// How many recent commits to send for style learning. Clamped to
    /// `1..=50` server-side; missing values fall back to the default.
    #[serde(default)]
    pub style_history_count: Option<usize>,
    /// Whether commit bodies accompany the subjects. Defaults to `true`
    /// so older clients keep their previous behaviour.
    #[serde(default = "default_style_include_bodies")]
    pub style_include_bodies: bool,
    /// How many unchanged lines to keep around each change in the diff
    /// sent to the model. `0` = changed lines only. Missing values fall
    /// back to the default (3, matching Git's own behaviour).
    #[serde(default)]
    pub diff_context_lines: Option<usize>,
    /// Cap on how many lines of a newly added / untracked file are shown
    /// in the diff. `0` = no cap. Missing values fall back to the
    /// default (no cap).
    #[serde(default)]
    pub diff_max_new_file_lines: Option<usize>,
    /// Language for generated commit messages. `None` = auto (match the
    /// repository's recent commits, else English).
    #[serde(default)]
    pub commit_message_language: Option<String>,
    /// Whether the custom User-Agent header is enabled. Defaults to `true`.
    #[serde(default = "default_user_agent_enabled")]
    pub user_agent_enabled: bool,
    /// Custom User-Agent value. `None` = use the built-in default.
    #[serde(default)]
    pub user_agent: Option<String>,
    /// Protocol type for OpenAI-compatible providers: "chat_completions" or "responses".
    #[serde(default)]
    pub api_type: Option<String>,
    /// Optional. When true, also rebuild the runtime LLM client and
    /// mark this provider as the active one. The frontend sets this to
    /// true when the user hits "Save" on the AI section (vs. just
    /// editing fields in a tab they don't intend to use yet).
    #[serde(default)]
    pub make_active: bool,
}

/// Serde default for [`AiSettingsInput::style_include_bodies`]: clients
/// that predate the setting get bodies included, which is how style
/// learning behaved before the budget became configurable.
fn default_style_include_bodies() -> bool {
    true
}

fn default_user_agent_enabled() -> bool {
    true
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
        style_history_count: db::ai_settings::sanitise_history_count(
            input
                .style_history_count
                .map(|n| n as i64)
                .unwrap_or(db::ai_settings::DEFAULT_STYLE_HISTORY_COUNT),
        ),
        style_include_bodies: if input.style_include_bodies { 1 } else { 0 },
        diff_context_lines: db::ai_settings::sanitise_diff_context_lines(
            input
                .diff_context_lines
                .map(|n| n as i64)
                .unwrap_or(db::ai_settings::DEFAULT_DIFF_CONTEXT_LINES),
        ),
        diff_max_new_file_lines: db::ai_settings::sanitise_diff_max_new_file_lines(
            input
                .diff_max_new_file_lines
                .map(|n| n as i64)
                .unwrap_or(db::ai_settings::DEFAULT_DIFF_MAX_NEW_FILE_LINES),
        ),
        commit_message_language: input
            .commit_message_language
            .clone()
            .map(|l| l.trim().to_lowercase())
            .filter(|l| !l.is_empty()),
        user_agent_enabled: if input.user_agent_enabled { 1 } else { 0 },
        user_agent: input.user_agent.clone().filter(|s| !s.trim().is_empty()),
        api_type: input.api_type.clone().filter(|s| !s.trim().is_empty()),
        updated_at: now,
    };
    db::ai_settings::upsert(&state.db, &row)?;

    if input.make_active {
        db::ai_settings::set_active(&state.db, &input.provider)?;
        // Resolve the effective user-agent for the runtime client.
        let effective_ua = if input.user_agent_enabled {
            Some(
                input
                    .user_agent
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| db::ai_settings::DEFAULT_USER_AGENT.to_string()),
            )
        } else {
            None
        };
        activate_ai_client(
            &state,
            kind,
            input.model.clone(),
            input.base_url.clone(),
            effective_ua,
            input.api_type.clone(),
        )
        .await?;
    }

    let _ = app.emit("ai://settings-changed", ());
    Ok(())
}

async fn activate_ai_client(
    state: &AppState,
    kind: ProviderKind,
    model: String,
    base_url: Option<String>,
    user_agent: Option<String>,
    api_type: Option<String>,
) -> CommandResult<()> {
    let key = KeyringStore::new().get(keyring_for(kind)).ok();
    let client = state.build_client(
        kind,
        model.clone(),
        base_url.clone(),
        key,
        user_agent,
        api_type,
    )?;
    let mut ai = state.ai.write().await;
    ai.provider_kind = kind;
    ai.model = model;
    ai.base_url = base_url;
    ai.client = Some(client);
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
    let effective_ua = if row.user_agent_enabled != 0 {
        Some(
            row.user_agent
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| db::ai_settings::DEFAULT_USER_AGENT.to_string()),
        )
    } else {
        None
    };
    activate_ai_client(
        &state,
        kind,
        row.model,
        row.base_url,
        effective_ua,
        row.api_type,
    )
    .await?;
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
    /// Repository path. When present, the backend builds the diff itself
    /// (with real hunks) instead of relying on the frontend payload.
    pub repo_path: Option<String>,
    /// Paths the user selected in the Changes pane. Empty / `None` means
    /// "every changed file".
    pub paths: Option<Vec<String>>,
    /// Which comparison to use. Defaults to working tree vs HEAD, i.e.
    /// everything not yet committed.
    pub target: Option<String>,
    /// Pre-built diff text. Only used as a fallback when `repo_path` is
    /// missing (e.g. non-git folders).
    #[serde(default)]
    pub diff: Option<String>,
    pub branch: Option<String>,
    pub recent_commits: Vec<String>,
    pub locale: Option<String>,
    /// Optional client-supplied correlation id echoed back on each event.
    pub correlation_id: Option<String>,
}

/// Resolve the diff target from its string representation.
fn resolve_diff_target(target: Option<&str>) -> gitpilot_git_core::diff::DiffTarget {
    match target {
        Some("index_vs_head") => gitpilot_git_core::diff::DiffTarget::IndexVsHead,
        Some("working_tree_vs_index") => gitpilot_git_core::diff::DiffTarget::WorkingTreeVsIndex,
        _ => gitpilot_git_core::diff::DiffTarget::WorkingTreeVsHead,
    }
}

/// Count how many per-file sections are present in a rendered diff.
fn count_sections(diff: &str) -> usize {
    diff.lines().filter(|l| l.starts_with("--- ")).count()
}

#[tauri::command]
pub async fn generate_commit_message(
    app: AppHandle,
    state: State<'_, AppState>,
    input: GenerateInput,
) -> CommandResult<CommitMessageResult> {
    let client = {
        let ai = state.ai.read().await;
        ai.client.clone()
    }
    .ok_or_else(|| crate::commands::CommandError::Ai("AI provider not configured yet".into()))?;

    // A correlation id ties every log line for this generation together.
    // The frontend sends one in (when present) so logs can be cross-
    // referenced with the UI; we generate one locally otherwise so the
    // log target stays useful even when the client didn't supply an id.
    let correlation = input
        .correlation_id
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    tracing::info!(
        target: "ai",
        correlation = %correlation,
        repo = ?input.repo_path.as_deref(),
        branch = ?input.branch.as_deref(),
        recent_commits_in = input.recent_commits.len(),
        fallback_diff_chars = input.diff.as_deref().map(str::len).unwrap_or(0),
        "generate_commit_message: received",
    );

    // Load the active provider's settings: style learning, diff budget and
    // the commit-message language (which is independent of the UI locale).
    let (
        style_learning_enabled,
        max_diff_chars,
        message_language,
        style_history_count,
        style_include_bodies,
        diff_context_lines,
        diff_max_new_file_lines,
    ) = db::ai_settings::get_active(&state.db)
        .ok()
        .flatten()
        .and_then(|active| {
            db::ai_settings::get_for_provider(&state.db, &active.provider)
                .ok()
                .flatten()
        })
        .map(|s| {
            (
                s.style_learning_enabled != 0,
                s.max_diff_chars as usize,
                s.commit_message_language.clone(),
                db::ai_settings::sanitise_history_count(s.style_history_count) as usize,
                s.style_include_bodies != 0,
                db::ai_settings::sanitise_diff_context_lines(s.diff_context_lines) as u32,
                db::ai_settings::sanitise_diff_max_new_file_lines(s.diff_max_new_file_lines)
                    as usize,
            )
        })
        .unwrap_or((
            true,
            16_384,
            None,
            db::ai_settings::DEFAULT_STYLE_HISTORY_COUNT as usize,
            true,
            db::ai_settings::DEFAULT_DIFF_CONTEXT_LINES as u32,
            db::ai_settings::DEFAULT_DIFF_MAX_NEW_FILE_LINES as usize,
        ));

    tracing::info!(
        target: "ai",
        correlation = %correlation,
        provider = ?client.provider_name(),
        model = client.model(),
        style_learning = style_learning_enabled,
        style_history_count,
        style_include_bodies,
        max_diff_chars,
        message_language = ?message_language,
        "generate_commit_message: budget resolved",
    );

    // The client sends whatever history it fetched; the configured budget
    // decides how much of that actually reaches the model. Applying the
    // cap here (not only in the prompt builder) means the truncation is
    // visible in one place and the client cannot widen it.
    let (recent_commits, style_history_count, style_include_bodies) = if style_learning_enabled {
        let count = style_history_count.max(1);
        (
            input.recent_commits.into_iter().take(count).collect(),
            count,
            style_include_bodies,
        )
    } else {
        (Vec::new(), 0, false)
    };

    // --- Build the diff payload ----------------------------------------
    // The backend owns diff construction so we always get real hunks. The
    // frontend's flat diff was previously missing every changed line.
    let mut diff_text = String::new();
    let mut file_overview = String::new();
    let mut omitted_files = 0usize;

    if let Some(ref repo_path) = input.repo_path {
        if gitpilot_git_core::RepoHandle::is_repo(repo_path) {
            match gitpilot_git_core::RepoHandle::open(repo_path) {
                Ok(handle) => {
                    let target = resolve_diff_target(input.target.as_deref());
                    let paths = input.paths.clone().unwrap_or_default();
                    match gitpilot_git_core::build_ai_diff_with_options(
                        &handle,
                        target,
                        &paths,
                        diff_context_lines,
                        diff_max_new_file_lines,
                    ) {
                        Ok(payload) => {
                            diff_text = payload.text;
                            file_overview = payload.file_overview;
                            omitted_files = payload
                                .file_count
                                .saturating_sub(count_sections(&diff_text));
                            tracing::info!(
                                target: "ai",
                                correlation = %correlation,
                                diff_chars = diff_text.len(),
                                file_count = payload.file_count,
                                omitted_files,
                                "build_ai_diff: ok",
                            );
                        }
                        Err(e) => {
                            tracing::warn!(
                                target: "ai",
                                correlation = %correlation,
                                error = %e,
                                "build_ai_diff failed; will fall back to frontend diff",
                            );
                        }
                    }
                }
                Err(e) => {
                    tracing::warn!(
                        target: "ai",
                        correlation = %correlation,
                        error = %e,
                        "RepoHandle::open failed",
                    );
                }
            }
        } else if !input
            .repo_path
            .as_deref()
            .map(str::is_empty)
            .unwrap_or(true)
        {
            tracing::warn!(
                target: "ai",
                correlation = %correlation,
                path = ?input.repo_path,
                "repo_path is not a git repository",
            );
        }
    }

    // Fall back to the frontend-provided diff (non-git folders, or if the
    // backend could not build one).
    let fallback_source = if diff_text.trim().is_empty() {
        let fb = input.diff.as_deref().unwrap_or_default();
        let source = if input.diff.is_some() {
            "frontend"
        } else {
            "empty"
        };
        diff_text = fb.to_string();
        tracing::info!(
            target: "ai",
            correlation = %correlation,
            chars = diff_text.len(),
            source,
            "diff_text resolved from fallback",
        );
        true
    } else {
        tracing::info!(
            target: "ai",
            correlation = %correlation,
            chars = diff_text.len(),
            source = "backend",
            "diff_text resolved from backend",
        );
        false
    };
    let _ = fallback_source;

    // --- Resolve the output language -------------------------------------
    // Priority: explicit setting > the locale the client asked for.
    let locale = message_language.or(input.locale);

    let req = CommitMessageRequest {
        diff: diff_text,
        branch: input.branch,
        recent_commits,
        max_diff_chars: if max_diff_chars > 0 {
            max_diff_chars
        } else {
            16_384
        },
        locale,
        file_overview,
        omitted_files,
        style_history_count,
        style_include_bodies,
    };

    let prompt_chars: usize = req
        .diff
        .len()
        .saturating_add(req.file_overview.len())
        .saturating_add(req.recent_commits.iter().map(String::len).sum::<usize>());
    tracing::info!(
        target: "ai",
        correlation = %correlation,
        recent_commits = req.recent_commits.len(),
        approx_prompt_chars = prompt_chars,
        "generate_commit_message: dispatching to provider",
    );

    let app_clone = app.clone();
    let correlation_clone = correlation.clone();
    let started = std::time::Instant::now();
    let result = client
        .generate(&req, &mut move |chunk: CommitMessageChunk| {
            // Surface each chunk so empty / clipped streams show up clearly
            // in the log. We never log the body bytes — commit messages
            // can contain code — only counts and the chunk kind.
            let kind_str = match &chunk {
                CommitMessageChunk::Delta { .. } => "delta",
                CommitMessageChunk::Done { .. } => "done",
                CommitMessageChunk::Warning { .. } => "warning",
                CommitMessageChunk::Error { .. } => "error",
            };
            let len = match &chunk {
                CommitMessageChunk::Delta { text } => text.len(),
                CommitMessageChunk::Done { full_text } => full_text.len(),
                _ => 0,
            };
            tracing::debug!(
                target: "ai",
                correlation = %correlation_clone,
                kind = kind_str,
                text_len = len,
                "emit ai chunk",
            );
            let _ = app_clone.emit(
                EVENT_AI_COMMIT,
                AiEvent {
                    correlation_id: correlation_clone.clone(),
                    chunk,
                },
            );
        })
        .await;

    let elapsed = started.elapsed();
    match &result {
        Ok(parsed) => {
            tracing::info!(
                target: "ai",
                correlation = %correlation,
                subject_chars = parsed.subject.len(),
                body_chars = parsed.body.as_deref().map(str::len).unwrap_or(0),
                raw_chars = parsed.raw.len(),
                elapsed_ms = elapsed.as_millis() as u64,
                "generate_commit_message: provider returned Ok",
            );
        }
        Err(e) => {
            tracing::error!(
                target: "ai",
                correlation = %correlation,
                error = %e,
                elapsed_ms = elapsed.as_millis() as u64,
                "generate_commit_message: provider returned Err",
            );
        }
    }

    Ok(result?)
}

#[derive(Debug, Serialize, Clone)]
struct AiEvent {
    correlation_id: String,
    chunk: CommitMessageChunk,
}
