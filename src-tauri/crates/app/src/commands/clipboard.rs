use crate::commands::{CommandError, CommandResult};
use clipboard_rs::{Clipboard, ClipboardContext};

#[tauri::command]
pub fn clipboard_set_files(paths: Vec<String>) -> CommandResult<()> {
    let ctx = ClipboardContext::new().map_err(|e| CommandError::Internal(e.to_string()))?;
    ctx.set_files(paths)
        .map_err(|e| CommandError::Internal(e.to_string()))?;
    Ok(())
}

#[tauri::command]
pub fn clipboard_get_files() -> CommandResult<Vec<String>> {
    let ctx = ClipboardContext::new().map_err(|e| CommandError::Internal(e.to_string()))?;
    match ctx.get_files() {
        Ok(files) => Ok(files),
        Err(_) => Ok(Vec::new()),
    }
}

#[tauri::command]
pub fn clipboard_has_files() -> CommandResult<bool> {
    let ctx = ClipboardContext::new().map_err(|e| CommandError::Internal(e.to_string()))?;
    match ctx.get_files() {
        Ok(files) => Ok(!files.is_empty()),
        Err(_) => Ok(false),
    }
}
