//! Tauri commands for backup and restore of GitPilot data.

use crate::commands::CommandResult;
use crate::state::AppState;
use gitpilot_db::{
    export_backup, import_backup, validate_backup, BackupDataV1, BackupSummary, ImportMode,
    ImportOptions, ImportReport,
};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Deserialize)]
pub struct ImportBackupInput {
    pub content: String,
    pub mode: ImportMode,
    #[serde(default)]
    pub options: ImportOptions,
}

#[derive(Debug, Serialize)]
pub struct BackupFileContent {
    pub content: String,
    pub summary: BackupSummary,
}

#[tauri::command]
pub async fn export_backup_data(
    state: State<'_, AppState>,
    preferences: Option<serde_json::Value>,
) -> CommandResult<BackupDataV1> {
    let backup = export_backup(&state.db, preferences)?;
    Ok(backup)
}

#[tauri::command]
pub async fn save_backup_to_file(
    state: State<'_, AppState>,
    file_path: String,
    preferences: Option<serde_json::Value>,
) -> CommandResult<()> {
    let backup = export_backup(&state.db, preferences)?;
    let json_str = serde_json::to_string_pretty(&backup).map_err(|e| {
        crate::commands::CommandError::Internal(format!("JSON serialization error: {e}"))
    })?;
    std::fs::write(&file_path, json_str)?;
    Ok(())
}

#[tauri::command]
pub async fn read_backup_file(file_path: String) -> CommandResult<BackupFileContent> {
    let content = std::fs::read_to_string(&file_path)?;
    let summary = validate_backup(&content)?;
    Ok(BackupFileContent { content, summary })
}

#[tauri::command]
pub async fn validate_backup_content(content: String) -> CommandResult<BackupSummary> {
    let summary = validate_backup(&content)?;
    Ok(summary)
}

#[tauri::command]
pub async fn import_backup_data(
    state: State<'_, AppState>,
    input: ImportBackupInput,
) -> CommandResult<ImportReport> {
    let backup: BackupDataV1 = serde_json::from_str(&input.content)
        .map_err(|e| crate::commands::CommandError::Internal(format!("JSON parse error: {e}")))?;

    let report = import_backup(&state.db, backup, input.mode, input.options)?;
    Ok(report)
}
