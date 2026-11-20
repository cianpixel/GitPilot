//! Tauri commands for backup and restore of GitPilot data.

use crate::commands::CommandResult;
use crate::state::{keyring_for_id, AppState};
use gitpilot_accounts::KeyringStore;
use gitpilot_db::{
    decrypt_backup_json, encrypt_backup_json, export_backup, import_backup, is_encrypted_backup,
    validate_backup, BackupAiSettingItem, BackupDataV1, BackupSummary, ImportMode, ImportOptions,
    ImportReport,
};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use tauri::State;

const ALL_AI_PROVIDERS: &[&str] = &[
    "openai",
    "gemini",
    "anthropic",
    "groq",
    "openrouter",
    "cerebras",
    "mistral",
    "nvidia",
    "cloudflare",
    "ollama",
];

#[derive(Debug, Deserialize)]
pub struct ImportBackupInput {
    pub content: String,
    pub mode: ImportMode,
    #[serde(default)]
    pub options: ImportOptions,
    pub password: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct BackupFileContent {
    pub content: String,
    pub summary: BackupSummary,
}

#[derive(Debug, Serialize)]
pub struct BackupExportResponse {
    pub content: String,
    pub is_encrypted: bool,
    pub summary: BackupSummary,
}

fn fetch_first_non_empty_secret(keyring: &KeyringStore, slots: &[&str]) -> Option<String> {
    for slot in slots {
        if let Ok(key) = keyring.get(slot) {
            let s = key.expose_secret();
            if !s.trim().is_empty() {
                return Some(s.to_string());
            }
        }
    }
    None
}

fn fetch_ai_key(keyring: &KeyringStore, provider: &str) -> Option<String> {
    let s1 = keyring_for_id(provider);
    let s2 = format!("gitpilot:ai:{provider}");
    let s3 = format!("gitpilot:ai_api_key:{provider}");
    fetch_first_non_empty_secret(keyring, &[s1, &s2, &s3])
}

fn fetch_sftp_password(keyring: &KeyringStore, server_id: &str) -> Option<String> {
    let s1 = crate::commands::sftp::sftp_keyring_password_key(server_id);
    let s2 = format!("gitpilot:sftp:{server_id}:password");
    fetch_first_non_empty_secret(keyring, &[&s1, &s2])
}

fn fetch_sftp_passphrase(keyring: &KeyringStore, server_id: &str) -> Option<String> {
    let s1 = crate::commands::sftp::sftp_keyring_passphrase_key(server_id);
    let s2 = format!("gitpilot:sftp:{server_id}:passphrase");
    fetch_first_non_empty_secret(keyring, &[&s1, &s2])
}

fn fetch_account_token(keyring: &KeyringStore, provider: &str, id: &str) -> Option<String> {
    let s1 = gitpilot_accounts::Account::keyring_key_for(provider, id);
    let s2 = format!("gitpilot:account_token:{provider}:{id}");
    fetch_first_non_empty_secret(keyring, &[&s1, &s2])
}

#[tauri::command]
pub async fn export_backup_data(
    state: State<'_, AppState>,
    preferences: Option<serde_json::Value>,
    password: Option<String>,
    include_secrets: Option<bool>,
) -> CommandResult<BackupExportResponse> {
    let mut backup = export_backup(&state.db, preferences)?;
    let keyring = KeyringStore::new();

    let should_include_secrets = include_secrets.unwrap_or(true);

    if should_include_secrets {
        // 1. AI API Keys for configured providers
        for ai in &mut backup.ai_settings {
            if let Some(key) = fetch_ai_key(&keyring, &ai.provider) {
                ai.api_key = Some(key);
            }
        }

        // Also check all standard providers if any has a key stored in OS Keyring
        for &prov in ALL_AI_PROVIDERS {
            if !backup.ai_settings.iter().any(|a| a.provider == prov) {
                if let Some(key) = fetch_ai_key(&keyring, prov) {
                    backup.ai_settings.push(BackupAiSettingItem {
                        provider: prov.to_string(),
                        model: String::new(),
                        base_url: None,
                        style_learning_enabled: true,
                        max_diff_chars: 5000,
                        // No stored row for this provider, so use the
                        // app defaults rather than inventing a budget.
                        style_history_count: None,
                        style_include_bodies: None,
                        diff_context_lines: None,
                        diff_max_new_file_lines: None,
                        commit_message_language: None,
                        user_agent_enabled: Some(true),
                        user_agent: None,
                        api_type: None,
                        api_key: Some(key),
                    });
                }
            }
        }

        // 2. SFTP Passwords & Passphrases
        for sftp in &mut backup.sftp_servers {
            if let Some(pass) = fetch_sftp_password(&keyring, &sftp.id) {
                sftp.password = Some(pass);
            }
            if let Some(phrase) = fetch_sftp_passphrase(&keyring, &sftp.id) {
                sftp.passphrase = Some(phrase);
            }
        }

        // 3. Git Accounts PAT tokens
        for acc in &mut backup.accounts {
            if let Some(tok) = fetch_account_token(&keyring, &acc.provider, &acc.id) {
                acc.token = Some(tok);
            }
        }
    }

    let is_pwd_provided = password
        .as_ref()
        .map(|p| !p.trim().is_empty())
        .unwrap_or(false);

    let json_str = serde_json::to_string_pretty(&backup)?;

    if is_pwd_provided {
        let pwd = password.unwrap();
        let encrypted_str = encrypt_backup_json(&json_str, &pwd)?;
        let summary = validate_backup(&encrypted_str, Some(&pwd))?;

        Ok(BackupExportResponse {
            content: encrypted_str,
            is_encrypted: true,
            summary,
        })
    } else {
        let summary = validate_backup(&json_str, None)?;

        Ok(BackupExportResponse {
            content: json_str,
            is_encrypted: false,
            summary,
        })
    }
}

#[tauri::command]
pub async fn save_backup_to_file(
    state: State<'_, AppState>,
    file_path: String,
    preferences: Option<serde_json::Value>,
    password: Option<String>,
    include_secrets: Option<bool>,
) -> CommandResult<BackupSummary> {
    let res = export_backup_data(state, preferences, password, include_secrets).await?;
    crate::commands::blocking(move || -> CommandResult<_> {
        std::fs::write(&file_path, &res.content)?;
        Ok(res.summary)
    })
    .await
}

#[tauri::command]
pub async fn read_backup_file(
    file_path: String,
    password: Option<String>,
) -> CommandResult<BackupFileContent> {
    crate::commands::blocking(move || -> CommandResult<_> {
        let content = std::fs::read_to_string(&file_path)?;
        let summary = validate_backup(&content, password.as_deref())?;
        Ok(BackupFileContent { content, summary })
    })
    .await
}

#[tauri::command]
pub async fn validate_backup_content(
    content: String,
    password: Option<String>,
) -> CommandResult<BackupSummary> {
    let summary = validate_backup(&content, password.as_deref())?;
    Ok(summary)
}

fn restore_secret_if_present(
    keyring: &KeyringStore,
    slot: &str,
    secret: Option<&str>,
    count: &mut usize,
) {
    if let Some(val) = secret {
        if !val.trim().is_empty() {
            let _ = keyring.set(slot, SecretString::new(val.to_string().into_boxed_str()));
            *count += 1;
        }
    }
}

#[tauri::command]
pub async fn import_backup_data(
    state: State<'_, AppState>,
    input: ImportBackupInput,
) -> CommandResult<ImportReport> {
    let json_str = if is_encrypted_backup(&input.content) {
        let pwd = input.password.as_deref().unwrap_or("").trim();
        if pwd.is_empty() {
            return Err(crate::commands::CommandError::Internal(
                "Vui lòng nhập mật khẩu để giải mã bản sao lưu".to_string(),
            ));
        }
        decrypt_backup_json(&input.content, pwd)?
    } else {
        input.content.clone()
    };

    let backup: BackupDataV1 = serde_json::from_str(&json_str)?;

    let mut report = import_backup(&state.db, backup.clone(), input.mode, input.options.clone())?;

    // Restore secrets to OS Keyring if present
    let keyring = KeyringStore::new();

    if input.options.include_ai {
        for ai in &backup.ai_settings {
            restore_secret_if_present(
                &keyring,
                keyring_for_id(&ai.provider),
                ai.api_key.as_deref(),
                &mut report.secrets_restored,
            );
        }
    }

    if input.options.include_sftp {
        for sftp in &backup.sftp_servers {
            restore_secret_if_present(
                &keyring,
                &crate::commands::sftp::sftp_keyring_password_key(&sftp.id),
                sftp.password.as_deref(),
                &mut report.secrets_restored,
            );
            restore_secret_if_present(
                &keyring,
                &crate::commands::sftp::sftp_keyring_passphrase_key(&sftp.id),
                sftp.passphrase.as_deref(),
                &mut report.secrets_restored,
            );
        }
    }

    if input.options.include_accounts {
        for acc in &backup.accounts {
            restore_secret_if_present(
                &keyring,
                &gitpilot_accounts::Account::keyring_key_for(&acc.provider, &acc.id),
                acc.token.as_deref(),
                &mut report.secrets_restored,
            );
        }
    }

    Ok(report)
}
