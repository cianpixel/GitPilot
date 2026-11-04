//! Integrated PTY Terminal commands: shell discovery, local PTY & remote SSH PTY
//! session lifecycle, stdin writing, window resizing, and asynchronous output streaming.

use crate::commands::{blocking, CommandError, CommandResult};
use crate::state::AppState;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::{Deserialize, Serialize};
use ssh2::{ExtendedData, Session};
use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellInfo {
    pub id: String,
    pub name: String,
    pub path: String,
    pub args: Vec<String>,
    pub is_default: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateTerminalInput {
    pub session_id: Option<String>,
    pub cwd: Option<String>,
    pub shell_id: Option<String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
}

#[derive(Debug, Deserialize)]
pub struct CreateSshTerminalInput {
    pub session_id: Option<String>,
    pub profile_id: Option<String>,
    pub server_id: Option<String>,
    pub remote_path: Option<String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalSessionInfo {
    pub session_id: String,
    pub shell_id: String,
    pub shell_name: String,
    pub cwd: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TerminalOutputEvent {
    pub session_id: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TerminalExitEvent {
    pub session_id: String,
    pub exit_code: Option<u32>,
}

pub enum SshControlMsg {
    Write(Vec<u8>),
    Resize { cols: u32, rows: u32 },
    Kill,
}

pub enum TerminalSessionHandle {
    Local {
        master: Mutex<Box<dyn portable_pty::MasterPty + Send>>,
        writer: Mutex<Box<dyn Write + Send>>,
        killer: Mutex<Box<dyn portable_pty::ChildKiller + Send + Sync>>,
    },
    Ssh {
        tx: Mutex<Sender<SshControlMsg>>,
    },
}

impl TerminalSessionHandle {
    pub fn kill(&self) {
        match self {
            Self::Local { killer, .. } => {
                if let Ok(mut k) = killer.lock() {
                    let _ = k.kill();
                }
            }
            Self::Ssh { tx } => {
                if let Ok(sender) = tx.lock() {
                    let _ = sender.send(SshControlMsg::Kill);
                }
            }
        }
    }
}

pub type TerminalRegistry = Arc<Mutex<HashMap<String, Arc<TerminalSessionHandle>>>>;

pub fn new_terminal_registry() -> TerminalRegistry {
    Arc::new(Mutex::new(HashMap::new()))
}

#[cfg(target_os = "windows")]
fn find_executable_in_path(exe_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(exe_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub fn detect_available_shells() -> Vec<ShellInfo> {
    let mut shells = Vec::new();

    #[cfg(target_os = "windows")]
    {
        // 1. Windows PowerShell (Default on Windows)
        let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        let win_ps =
            PathBuf::from(&sys_root).join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
        let ps_path = if win_ps.is_file() {
            Some(win_ps)
        } else {
            find_executable_in_path("powershell.exe")
        };
        if let Some(p) = ps_path {
            shells.push(ShellInfo {
                id: "powershell".to_string(),
                name: "PowerShell".to_string(),
                path: p.to_string_lossy().to_string(),
                args: vec!["-NoLogo".to_string()],
                is_default: true,
            });
        }

        // 2. PowerShell 7 (pwsh.exe) if installed
        let pwsh_candidates = [
            PathBuf::from("C:\\Program Files\\PowerShell\\7\\pwsh.exe"),
            PathBuf::from("C:\\Program Files (x86)\\PowerShell\\7\\pwsh.exe"),
        ];
        let pwsh_path = pwsh_candidates
            .into_iter()
            .find(|p| p.is_file())
            .or_else(|| find_executable_in_path("pwsh.exe"));
        if let Some(p) = pwsh_path {
            shells.push(ShellInfo {
                id: "pwsh".to_string(),
                name: "PowerShell 7".to_string(),
                path: p.to_string_lossy().to_string(),
                args: vec!["-NoLogo".to_string()],
                is_default: shells.is_empty(),
            });
        }

        // 3. Git Bash
        let mut git_bash_candidates = vec![
            PathBuf::from("C:\\Program Files\\Git\\bin\\bash.exe"),
            PathBuf::from("C:\\Program Files\\Git\\usr\\bin\\bash.exe"),
            PathBuf::from("C:\\Program Files (x86)\\Git\\bin\\bash.exe"),
        ];
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            git_bash_candidates
                .push(PathBuf::from(local_app_data).join("Programs\\Git\\bin\\bash.exe"));
        }
        if let Some(p) = git_bash_candidates.into_iter().find(|p| p.is_file()) {
            shells.push(ShellInfo {
                id: "git-bash".to_string(),
                name: "Git Bash".to_string(),
                path: p.to_string_lossy().to_string(),
                args: vec!["--login".to_string(), "-i".to_string()],
                is_default: shells.is_empty(),
            });
        }

        // 4. Command Prompt (cmd.exe)
        let comspec = std::env::var("COMSPEC")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from(&sys_root).join("System32\\cmd.exe"));
        if comspec.is_file() {
            shells.push(ShellInfo {
                id: "cmd".to_string(),
                name: "Command Prompt".to_string(),
                path: comspec.to_string_lossy().to_string(),
                args: Vec::new(),
                is_default: shells.is_empty(),
            });
        }

        // 5. WSL (Windows Subsystem for Linux)
        let wsl_path = PathBuf::from(&sys_root).join("System32\\wsl.exe");
        if wsl_path.is_file() {
            shells.push(ShellInfo {
                id: "wsl".to_string(),
                name: "WSL".to_string(),
                path: wsl_path.to_string_lossy().to_string(),
                args: Vec::new(),
                is_default: false,
            });
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let env_shell = std::env::var("SHELL").ok();
        let candidates = [
            ("zsh", "Zsh", "/bin/zsh", vec!["-l"]),
            ("bash", "Bash", "/bin/bash", vec!["-l"]),
            ("sh", "POSIX sh", "/bin/sh", vec![]),
        ];
        for (id, name, path, args) in candidates {
            if Path::new(path).is_file() {
                let is_default = env_shell
                    .as_deref()
                    .map(|s| s == path)
                    .unwrap_or(shells.is_empty());
                shells.push(ShellInfo {
                    id: id.to_string(),
                    name: name.to_string(),
                    path: path.to_string(),
                    args: args.into_iter().map(String::from).collect(),
                    is_default,
                });
            }
        }
        if shells.iter().all(|s| !s.is_default) {
            if let Some(first) = shells.first_mut() {
                first.is_default = true;
            }
        }
    }

    shells
}

fn resolve_working_directory(requested_cwd: Option<&str>) -> PathBuf {
    if let Some(raw) = requested_cwd {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_dir() {
                return p;
            }
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        let p = PathBuf::from(home);
        if p.is_dir() {
            return p;
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// Decodes raw bytes into valid UTF-8, preserving incomplete trailing multi-byte sequences in `pending`.
fn decode_utf8_streaming(pending: &mut Vec<u8>, chunk: &[u8]) -> String {
    pending.extend_from_slice(chunk);
    let mut emitted = String::new();

    loop {
        match std::str::from_utf8(pending) {
            Ok(valid) => {
                if !valid.is_empty() {
                    emitted.push_str(valid);
                }
                pending.clear();
                break;
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    if let Ok(valid) = std::str::from_utf8(&pending[..valid_up_to]) {
                        emitted.push_str(valid);
                    }
                    pending.drain(..valid_up_to);
                }
                match err.error_len() {
                    Some(invalid_len) => {
                        emitted.push('\u{FFFD}');
                        pending.drain(..invalid_len);
                    }
                    None => {
                        // Incomplete multi-byte UTF-8 sequence at buffer end; wait for next read
                        break;
                    }
                }
            }
        }
    }

    emitted
}

#[tauri::command]
pub async fn terminal_list_shells() -> CommandResult<Vec<ShellInfo>> {
    blocking(move || -> CommandResult<_> { Ok(detect_available_shells()) }).await
}

#[tauri::command]
pub async fn terminal_create(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateTerminalInput,
) -> CommandResult<TerminalSessionInfo> {
    let registry = state.terminals.clone();

    blocking(move || -> CommandResult<_> {
        let shells = detect_available_shells();
        let chosen_shell = input
            .shell_id
            .as_deref()
            .and_then(|id| shells.iter().find(|s| s.id == id).cloned())
            .or_else(|| shells.iter().find(|s| s.is_default).cloned())
            .or_else(|| shells.into_iter().next())
            .ok_or_else(|| CommandError::Internal("No available system shell found".to_string()))?;

        let session_id = input
            .session_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let cols = input.cols.unwrap_or(80).max(10);
        let rows = input.rows.unwrap_or(24).max(4);
        let cwd = resolve_working_directory(input.cwd.as_deref());

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| CommandError::Internal(format!("Failed to open PTY: {e}")))?;

        let mut cmd = CommandBuilder::new(&chosen_shell.path);
        for arg in &chosen_shell.args {
            cmd.arg(arg);
        }
        cmd.cwd(&cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| CommandError::Internal(format!("Failed to spawn shell: {e}")))?;
        // Drop slave in parent so EOF is detected cleanly when child exits
        drop(pair.slave);

        let killer = child.clone_killer();
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| CommandError::Internal(format!("Failed to clone PTY reader: {e}")))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| CommandError::Internal(format!("Failed to acquire PTY writer: {e}")))?;

        let handle = Arc::new(TerminalSessionHandle::Local {
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            killer: Mutex::new(killer),
        });

        // If a session with the same ID existed, kill and replace it
        if let Ok(mut map) = registry.lock() {
            if let Some(old) = map.insert(session_id.clone(), handle) {
                old.kill();
            }
        }

        let reader_session_id = session_id.clone();
        let reader_app = app.clone();
        let reader_registry = registry.clone();

        std::thread::Builder::new()
            .name(format!("gitpilot-pty-{reader_session_id}"))
            .spawn(move || {
                let mut buf = [0u8; 8192];
                let mut pending = Vec::with_capacity(16);

                loop {
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            let emitted = decode_utf8_streaming(&mut pending, &buf[..n]);
                            if !emitted.is_empty() {
                                let _ = reader_app.emit(
                                    "terminal://output",
                                    TerminalOutputEvent {
                                        session_id: reader_session_id.clone(),
                                        data: emitted,
                                    },
                                );
                            }
                        }
                        Err(_) => break,
                    }
                }

                let exit_code = child.wait().ok().map(|status| status.exit_code());
                if let Ok(mut map) = reader_registry.lock() {
                    map.remove(&reader_session_id);
                }
                let _ = reader_app.emit(
                    "terminal://exit",
                    TerminalExitEvent {
                        session_id: reader_session_id,
                        exit_code,
                    },
                );
            })
            .map_err(|e| {
                CommandError::Internal(format!("Failed to spawn PTY reader thread: {e}"))
            })?;

        Ok(TerminalSessionInfo {
            session_id,
            shell_id: chosen_shell.id,
            shell_name: chosen_shell.name,
            cwd: cwd.to_string_lossy().to_string(),
        })
    })
    .await
}

#[tauri::command]
pub async fn terminal_create_ssh(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateSshTerminalInput,
) -> CommandResult<TerminalSessionInfo> {
    let mut profile = if let Some(ref pid) = input.profile_id {
        let mut p =
            gitpilot_db::sftp::get_profile(&state.db, pid)?.ok_or(CommandError::NotFound)?;
        crate::commands::sftp::hydrate_profile_secrets(&mut p);
        p
    } else if let Some(ref sid) = input.server_id {
        let mut s = gitpilot_db::sftp::get_server(&state.db, sid)?.ok_or(CommandError::NotFound)?;
        crate::commands::sftp::hydrate_server_secrets(&mut s);
        s.to_dummy_profile()
    } else {
        return Err(CommandError::Invalid(
            "Either profile_id or server_id is required for SSH terminal".into(),
        ));
    };

    if let Some(ref custom_path) = input.remote_path {
        if !custom_path.trim().is_empty() {
            profile.remote_path = custom_path.trim().to_string();
        }
    }

    let registry = state.terminals.clone();

    blocking(move || -> CommandResult<_> {
        let session_id = input
            .session_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let cols = input.cols.unwrap_or(80).max(10) as u32;
        let rows = input.rows.unwrap_or(24).max(4) as u32;

        // 1. Resolve and connect TCP socket
        let addr_str = format!("{}:{}", profile.host, profile.port);
        let socket_addrs: Vec<_> = addr_str
            .to_socket_addrs()
            .map_err(|e| CommandError::Io(format!("Cannot resolve host {addr_str}: {e}")))?
            .collect();

        if socket_addrs.is_empty() {
            return Err(CommandError::Io(format!(
                "Host resolution returned no IP addresses for {addr_str}"
            )));
        }

        let tcp = TcpStream::connect_timeout(&socket_addrs[0], Duration::from_secs(10))
            .map_err(|e| CommandError::Io(format!("Failed to connect to {addr_str}: {e}")))?;
        let _ = tcp.set_nodelay(true);

        // 2. Establish SSH session & authenticate
        let mut ssh_sess = Session::new()
            .map_err(|e| CommandError::Auth(format!("Failed to initialize SSH session: {e}")))?;
        ssh_sess.set_tcp_stream(tcp);
        ssh_sess
            .handshake()
            .map_err(|e| CommandError::Auth(format!("SSH handshake failed: {e}")))?;

        match profile.auth_type.as_str() {
            "private_key" => {
                let key_path = profile
                    .key_path
                    .as_ref()
                    .ok_or_else(|| CommandError::Auth("Private key path not specified".into()))?;
                let path = Path::new(key_path);
                if !path.exists() {
                    return Err(CommandError::Auth(format!(
                        "Private key file not found: {key_path}"
                    )));
                }
                ssh_sess
                    .userauth_pubkey_file(
                        &profile.username,
                        None,
                        path,
                        profile.passphrase.as_deref(),
                    )
                    .map_err(|e| CommandError::Auth(format!("SSH key auth failed: {e}")))?;
            }
            _ => {
                let password = profile.password.as_deref().unwrap_or_default();
                ssh_sess
                    .userauth_password(&profile.username, password)
                    .map_err(|e| CommandError::Auth(format!("SSH password auth failed: {e}")))?;
            }
        }

        if !ssh_sess.authenticated() {
            return Err(CommandError::Auth(
                "Authentication rejected by SSH server".into(),
            ));
        }

        // 3. Open interactive PTY shell channel
        let mut channel = ssh_sess
            .channel_session()
            .map_err(|e| CommandError::Internal(format!("Failed to open SSH channel: {e}")))?;

        let _ = channel.handle_extended_data(ExtendedData::Merge);
        channel
            .request_pty("xterm-256color", None, Some((cols, rows, 0, 0)))
            .map_err(|e| CommandError::Internal(format!("Failed to request SSH PTY: {e}")))?;
        channel
            .shell()
            .map_err(|e| CommandError::Internal(format!("Failed to start SSH shell: {e}")))?;

        // Automatically cd into the configured remote directory if provided
        let remote_dir = profile.remote_path.trim().to_string();
        if !remote_dir.is_empty() && remote_dir != "/" {
            let escaped = remote_dir.replace('\'', "'\\''");
            let cd_cmd = format!("cd '{escaped}'\n");
            let _ = channel.write_all(cd_cmd.as_bytes());
            let _ = channel.flush();
        }

        // Switch session to non-blocking mode for multiplexed read/write/resize loop
        ssh_sess.set_blocking(false);

        let (tx, rx) = mpsc::channel::<SshControlMsg>();
        let handle = Arc::new(TerminalSessionHandle::Ssh { tx: Mutex::new(tx) });

        if let Ok(mut map) = registry.lock() {
            if let Some(old) = map.insert(session_id.clone(), handle) {
                old.kill();
            }
        }

        // Emit initial connection banner to terminal
        let banner = format!(
            "\x1b[36m● Connected via SSH to {}@{}:{}{}\x1b[0m\r\n",
            profile.username,
            profile.host,
            profile.port,
            if !remote_dir.is_empty() {
                format!(" ({remote_dir})")
            } else {
                String::new()
            }
        );
        let _ = app.emit(
            "terminal://output",
            TerminalOutputEvent {
                session_id: session_id.clone(),
                data: banner,
            },
        );

        let worker_session_id = session_id.clone();
        let worker_app = app.clone();
        let worker_registry = registry.clone();

        std::thread::Builder::new()
            .name(format!("gitpilot-ssh-pty-{worker_session_id}"))
            .spawn(move || {
                // Keep ssh_sess alive for the lifetime of the channel
                let _sess_guard = ssh_sess;
                let mut buf = [0u8; 8192];
                let mut pending = Vec::with_capacity(16);

                'outer: loop {
                    // 1. Drain outgoing write/resize/kill commands
                    while let Ok(msg) = rx.try_recv() {
                        match msg {
                            SshControlMsg::Kill => {
                                let _ = channel.close();
                                break 'outer;
                            }
                            SshControlMsg::Resize { cols, rows } => {
                                let _ = channel.request_pty_size(cols, rows, None, None);
                            }
                            SshControlMsg::Write(bytes) => {
                                let mut offset = 0;
                                while offset < bytes.len() {
                                    match channel.write(&bytes[offset..]) {
                                        Ok(0) => break,
                                        Ok(n) => offset += n,
                                        Err(e) if e.kind() == ErrorKind::WouldBlock => {
                                            std::thread::sleep(Duration::from_millis(2));
                                        }
                                        Err(_) => break 'outer,
                                    }
                                }
                                let _ = channel.flush();
                            }
                        }
                    }

                    // 2. Read incoming PTY output from remote server
                    match channel.read(&mut buf) {
                        Ok(0) => break 'outer,
                        Ok(n) => {
                            let emitted = decode_utf8_streaming(&mut pending, &buf[..n]);
                            if !emitted.is_empty() {
                                let _ = worker_app.emit(
                                    "terminal://output",
                                    TerminalOutputEvent {
                                        session_id: worker_session_id.clone(),
                                        data: emitted,
                                    },
                                );
                            }
                        }
                        Err(e) if e.kind() == ErrorKind::WouldBlock => {
                            if channel.eof() {
                                break 'outer;
                            }
                            std::thread::sleep(Duration::from_millis(8));
                        }
                        Err(_) => break 'outer,
                    }
                }

                let exit_code = channel.exit_status().ok().map(|c| c as u32);
                if let Ok(mut map) = worker_registry.lock() {
                    map.remove(&worker_session_id);
                }
                let _ = worker_app.emit(
                    "terminal://exit",
                    TerminalExitEvent {
                        session_id: worker_session_id,
                        exit_code,
                    },
                );
            })
            .map_err(|e| CommandError::Internal(format!("Failed to spawn SSH PTY thread: {e}")))?;

        let shell_name = format!("SSH: {}@{}", profile.username, profile.host);
        Ok(TerminalSessionInfo {
            session_id,
            shell_id: "ssh".to_string(),
            shell_name,
            cwd: if remote_dir.is_empty() {
                "/".to_string()
            } else {
                remote_dir
            },
        })
    })
    .await
}

#[tauri::command]
pub async fn terminal_write(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> CommandResult<()> {
    let handle = {
        let map = state
            .terminals
            .lock()
            .map_err(|_| CommandError::Internal("Terminal registry lock poisoned".to_string()))?;
        map.get(&session_id).cloned()
    };

    let Some(handle) = handle else {
        return Err(CommandError::NotFound);
    };

    blocking(move || -> CommandResult<_> {
        match handle.as_ref() {
            TerminalSessionHandle::Local { writer, .. } => {
                let mut w = writer.lock().map_err(|_| {
                    CommandError::Internal("Terminal writer lock poisoned".to_string())
                })?;
                w.write_all(data.as_bytes())?;
                w.flush()?;
            }
            TerminalSessionHandle::Ssh { tx } => {
                let sender = tx.lock().map_err(|_| {
                    CommandError::Internal("SSH terminal sender lock poisoned".to_string())
                })?;
                sender
                    .send(SshControlMsg::Write(data.into_bytes()))
                    .map_err(|_| CommandError::Io("SSH channel closed".to_string()))?;
            }
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn terminal_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> CommandResult<()> {
    let handle = {
        let map = state
            .terminals
            .lock()
            .map_err(|_| CommandError::Internal("Terminal registry lock poisoned".to_string()))?;
        map.get(&session_id).cloned()
    };

    let Some(handle) = handle else {
        return Ok(());
    };

    let cols = cols.max(10);
    let rows = rows.max(4);

    blocking(move || -> CommandResult<_> {
        match handle.as_ref() {
            TerminalSessionHandle::Local { master, .. } => {
                let m = master.lock().map_err(|_| {
                    CommandError::Internal("Terminal master lock poisoned".to_string())
                })?;
                m.resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| CommandError::Internal(format!("Failed to resize PTY: {e}")))?;
            }
            TerminalSessionHandle::Ssh { tx } => {
                if let Ok(sender) = tx.lock() {
                    let _ = sender.send(SshControlMsg::Resize {
                        cols: cols as u32,
                        rows: rows as u32,
                    });
                }
            }
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn terminal_kill(state: State<'_, AppState>, session_id: String) -> CommandResult<()> {
    let handle = {
        let mut map = state
            .terminals
            .lock()
            .map_err(|_| CommandError::Internal("Terminal registry lock poisoned".to_string()))?;
        map.remove(&session_id)
    };

    if let Some(handle) = handle {
        blocking(move || -> CommandResult<_> {
            handle.kill();
            Ok(())
        })
        .await?;
    }

    Ok(())
}
