use crate::error::SftpError;
use gitpilot_db::SftpProfileRecord;
use russh_sftp::protocol::FileAttributes;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub struct ClientHandler;

impl russh::client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        Ok(true)
    }
}

fn get_or_create_tokio_handle() -> tokio::runtime::Handle {
    if let Ok(h) = tokio::runtime::Handle::try_current() {
        h
    } else {
        static RUNTIME: std::sync::OnceLock<tokio::runtime::Runtime> = std::sync::OnceLock::new();
        RUNTIME
            .get_or_init(|| {
                tokio::runtime::Builder::new_multi_thread()
                    .enable_all()
                    .build()
                    .expect("Failed to initialize Tokio runtime for SFTP")
            })
            .handle()
            .clone()
    }
}

#[derive(Debug, Clone)]
pub struct RemoteStat {
    pub size: Option<u64>,
    pub mtime: Option<u64>,
    pub is_dir: bool,
    pub perm: Option<u32>,
}

impl RemoteStat {
    pub fn is_dir(&self) -> bool {
        self.is_dir
    }
}

pub struct SyncRemoteFile {
    file: russh_sftp::client::fs::File,
    handle: tokio::runtime::Handle,
}

impl SyncRemoteFile {
    pub fn stat(&mut self) -> Result<RemoteStat, SftpError> {
        let meta = self
            .handle
            .block_on(self.file.metadata())
            .map_err(|e| SftpError::Sftp(format!("Failed to stat remote file: {e}")))?;
        Ok(RemoteStat {
            size: meta.size,
            mtime: meta.mtime.map(|m| m as u64),
            is_dir: meta.is_dir(),
            perm: meta.permissions,
        })
    }

    pub fn setstat(&mut self, stat: RemoteStat) -> Result<(), SftpError> {
        let mut attrs = FileAttributes::default();
        if let Some(m) = stat.mtime {
            attrs.mtime = Some(m as u32);
            attrs.atime = Some(m as u32);
        }
        if let Some(p) = stat.perm {
            attrs.permissions = Some(p);
        }
        self.handle
            .block_on(self.file.set_metadata(attrs))
            .map_err(|e| SftpError::Sftp(format!("Failed to setstat remote file: {e}")))?;
        Ok(())
    }
}

impl Read for SyncRemoteFile {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.handle.block_on(self.file.read(buf))
    }
}

impl Write for SyncRemoteFile {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.handle.block_on(self.file.write(buf))
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.handle.block_on(self.file.flush())
    }
}

#[derive(Clone)]
pub struct SftpSessionWrapper {
    sftp: Arc<russh_sftp::client::SftpSession>,
    handle: tokio::runtime::Handle,
}

impl SftpSessionWrapper {
    pub fn readdir(&self, path: &Path) -> Result<Vec<(PathBuf, RemoteStat)>, SftpError> {
        let path_str = path.to_string_lossy().replace('\\', "/");
        let entries = self
            .handle
            .block_on(self.sftp.read_dir(&path_str))
            .map_err(|e| SftpError::Sftp(format!("Failed to read remote dir {path_str}: {e}")))?;

        let mut list = Vec::new();
        for entry in entries {
            let name = entry.file_name();
            let meta = entry.metadata();
            let full_path = if path_str == "/" || path_str.is_empty() {
                PathBuf::from(format!("/{}", name.trim_start_matches('/')))
            } else {
                path.join(&name)
            };
            list.push((
                full_path,
                RemoteStat {
                    size: meta.size,
                    mtime: meta.mtime.map(|m| m as u64),
                    is_dir: meta.is_dir(),
                    perm: meta.permissions,
                },
            ));
        }
        Ok(list)
    }

    pub fn open(&self, path: &Path) -> Result<SyncRemoteFile, SftpError> {
        let path_str = path.to_string_lossy().replace('\\', "/");
        let file = self
            .handle
            .block_on(self.sftp.open(&path_str))
            .map_err(|e| SftpError::Sftp(format!("Failed to open remote file {path_str}: {e}")))?;
        Ok(SyncRemoteFile {
            file,
            handle: self.handle.clone(),
        })
    }

    pub fn create(&self, path: &Path) -> Result<SyncRemoteFile, SftpError> {
        let path_str = path.to_string_lossy().replace('\\', "/");
        let file = self
            .handle
            .block_on(self.sftp.create(&path_str))
            .map_err(|e| {
                SftpError::Sftp(format!("Failed to create remote file {path_str}: {e}"))
            })?;
        Ok(SyncRemoteFile {
            file,
            handle: self.handle.clone(),
        })
    }

    pub fn mkdir(&self, path: &Path, _mode: i32) -> Result<(), SftpError> {
        let path_str = path.to_string_lossy().replace('\\', "/");
        self.handle
            .block_on(self.sftp.create_dir(&path_str))
            .map_err(|e| SftpError::Sftp(format!("Failed to create remote dir {path_str}: {e}")))?;
        Ok(())
    }

    pub fn rmdir(&self, path: &Path) -> Result<(), SftpError> {
        let path_str = path.to_string_lossy().replace('\\', "/");
        self.handle
            .block_on(self.sftp.remove_dir(&path_str))
            .map_err(|e| SftpError::Sftp(format!("Failed to remove remote dir {path_str}: {e}")))?;
        Ok(())
    }

    pub fn unlink(&self, path: &Path) -> Result<(), SftpError> {
        let path_str = path.to_string_lossy().replace('\\', "/");
        self.handle
            .block_on(self.sftp.remove_file(&path_str))
            .map_err(|e| {
                SftpError::Sftp(format!("Failed to remove remote file {path_str}: {e}"))
            })?;
        Ok(())
    }

    pub fn rename(&self, src: &Path, dst: &Path) -> Result<(), SftpError> {
        let src_str = src.to_string_lossy().replace('\\', "/");
        let dst_str = dst.to_string_lossy().replace('\\', "/");
        self.handle
            .block_on(self.sftp.rename(&src_str, &dst_str))
            .map_err(|e| {
                SftpError::Sftp(format!("Failed to rename {src_str} to {dst_str}: {e}"))
            })?;
        Ok(())
    }

    pub fn stat(&self, path: &Path) -> Result<RemoteStat, SftpError> {
        let path_str = path.to_string_lossy().replace('\\', "/");
        let meta = self
            .handle
            .block_on(self.sftp.metadata(&path_str))
            .map_err(|e| SftpError::Sftp(format!("Failed to stat remote file {path_str}: {e}")))?;
        Ok(RemoteStat {
            size: meta.size,
            mtime: meta.mtime.map(|m| m as u64),
            is_dir: meta.is_dir(),
            perm: meta.permissions,
        })
    }

    pub fn setstat(&self, path: &Path, stat: RemoteStat) -> Result<(), SftpError> {
        let path_str = path.to_string_lossy().replace('\\', "/");
        let mut attrs = FileAttributes::default();
        if let Some(m) = stat.mtime {
            attrs.mtime = Some(m as u32);
            attrs.atime = Some(m as u32);
        }
        if let Some(p) = stat.perm {
            attrs.permissions = Some(p);
        }
        self.handle
            .block_on(self.sftp.set_metadata(&path_str, attrs))
            .map_err(|e| SftpError::Sftp(format!("Failed to setstat {path_str}: {e}")))?;
        Ok(())
    }
}

pub struct SftpConnection {
    pub session: russh::client::Handle<ClientHandler>,
    pub sftp: SftpSessionWrapper,
    pub server_banner: String,
    handle: tokio::runtime::Handle,
}

impl SftpConnection {
    pub fn connect(profile: &SftpProfileRecord) -> Result<Self, SftpError> {
        let handle = get_or_create_tokio_handle();
        handle.clone().block_on(async {
            let config = Arc::new(russh::client::Config::default());
            let addr = (profile.host.as_str(), profile.port);
            let mut session = tokio::time::timeout(
                Duration::from_secs(10),
                russh::client::connect(config, addr, ClientHandler),
            )
            .await
            .map_err(|_| {
                SftpError::Connection(format!(
                    "Connection timeout to {}:{}",
                    profile.host, profile.port
                ))
            })?
            .map_err(|e| {
                SftpError::Connection(format!("Failed to connect to {}: {e}", profile.host))
            })?;

            // Authenticate
            match profile.auth_type.as_str() {
                "private_key" => {
                    let key_path = profile
                        .key_path
                        .as_ref()
                        .ok_or_else(|| SftpError::Auth("Private key path not specified".into()))?;
                    let path = Path::new(key_path);
                    if !path.exists() {
                        return Err(SftpError::Auth(format!(
                            "Private key file not found: {key_path}"
                        )));
                    }

                    let key = russh::keys::load_secret_key(path, profile.passphrase.as_deref())
                        .map_err(|e| SftpError::Auth(format!("Failed to load private key: {e}")))?;
                    let rsa_hash = session
                        .best_supported_rsa_hash()
                        .await
                        .ok()
                        .flatten()
                        .flatten();
                    let key_with_alg =
                        russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key), rsa_hash);
                    let auth_res = session
                        .authenticate_publickey(&profile.username, key_with_alg)
                        .await
                        .map_err(|e| SftpError::Auth(format!("SSH key auth failed: {e}")))?;

                    if !auth_res.success() {
                        return Err(SftpError::Auth(
                            "SSH key authentication rejected by server".into(),
                        ));
                    }
                }
                _ => {
                    let password = profile.password.as_deref().unwrap_or_default();
                    let auth_res = session
                        .authenticate_password(&profile.username, password)
                        .await
                        .map_err(|e| SftpError::Auth(format!("SSH password auth failed: {e}")))?;

                    if !auth_res.success() {
                        return Err(SftpError::Auth(
                            "SSH password authentication rejected by server".into(),
                        ));
                    }
                }
            }

            let channel = session
                .channel_open_session()
                .await
                .map_err(|e| SftpError::Sftp(format!("Failed to open channel for SFTP: {e}")))?;
            channel
                .request_subsystem(true, "sftp")
                .await
                .map_err(|e| SftpError::Sftp(format!("Failed to request SFTP subsystem: {e}")))?;

            let sftp = russh_sftp::client::SftpSession::new(channel.into_stream())
                .await
                .map_err(|e| SftpError::Sftp(format!("Failed to initialize SFTP session: {e}")))?;

            let wrapper = SftpSessionWrapper {
                sftp: Arc::new(sftp),
                handle: handle.clone(),
            };

            let server_banner = format!(
                "SSH-2.0-Russh (Connected to {}:{})",
                profile.host, profile.port
            );

            Ok(Self {
                session,
                sftp: wrapper,
                server_banner,
                handle,
            })
        })
    }

    pub fn exec_cmd(&self, cmd: &str) -> Result<String, SftpError> {
        self.handle.block_on(async {
            let mut channel = self
                .session
                .channel_open_session()
                .await
                .map_err(|e| SftpError::Ssh(format!("Failed to open SSH channel: {e}")))?;
            channel
                .exec(true, cmd)
                .await
                .map_err(|e| SftpError::Ssh(format!("Failed to exec command: {e}")))?;

            let mut output = Vec::new();
            while let Some(msg) = channel.wait().await {
                match msg {
                    russh::ChannelMsg::Data { ref data } => {
                        output.extend_from_slice(data);
                    }
                    russh::ChannelMsg::Eof | russh::ChannelMsg::Close => {
                        break;
                    }
                    _ => {}
                }
            }
            Ok(String::from_utf8_lossy(&output).to_string())
        })
    }
}
