use crate::commands::CommandResult;

/// Liveness check. The frontend calls this on app boot to verify the IPC
/// bridge is alive.
#[tauri::command]
pub fn ping() -> CommandResult<String> {
    Ok("pong".into())
}
