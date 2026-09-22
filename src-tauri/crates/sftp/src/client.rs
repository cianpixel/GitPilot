use crate::error::SftpError;
use gitpilot_db::SftpProfileRecord;
use ssh2::Session;
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::time::Duration;

pub struct SftpConnection {
    pub session: Session,
    pub sftp: ssh2::Sftp,
}

impl SftpConnection {
    pub fn connect(profile: &SftpProfileRecord) -> Result<Self, SftpError> {
        let addr_str = format!("{}:{}", profile.host, profile.port);
        let socket_addrs: Vec<_> = addr_str
            .to_socket_addrs()
            .map_err(|e| SftpError::Connection(format!("Cannot resolve host {}: {}", addr_str, e)))?
            .collect();

        if socket_addrs.is_empty() {
            return Err(SftpError::Connection(format!(
                "Host resolution returned no IP addresses for {}",
                addr_str
            )));
        }

        let tcp =
            TcpStream::connect_timeout(&socket_addrs[0], Duration::from_secs(10)).map_err(|e| {
                SftpError::Connection(format!("Failed to connect to {}: {}", addr_str, e))
            })?;

        tcp.set_nodelay(true).map_err(SftpError::Io)?;
        tcp.set_read_timeout(Some(Duration::from_secs(30)))
            .map_err(SftpError::Io)?;
        tcp.set_write_timeout(Some(Duration::from_secs(30)))
            .map_err(SftpError::Io)?;

        let mut session = Session::new()
            .map_err(|e| SftpError::Ssh(format!("Failed to initialize SSH session: {}", e)))?;

        session.set_tcp_stream(tcp);
        session
            .handshake()
            .map_err(|e| SftpError::Ssh(format!("SSH handshake failed: {}", e)))?;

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
                        "Private key file not found: {}",
                        key_path
                    )));
                }

                session
                    .userauth_pubkey_file(
                        &profile.username,
                        None,
                        path,
                        profile.passphrase.as_deref(),
                    )
                    .map_err(|e| SftpError::Auth(format!("SSH key auth failed: {}", e)))?;
            }
            _ => {
                // Password auth
                let password = profile.password.as_deref().unwrap_or_default();
                session
                    .userauth_password(&profile.username, password)
                    .map_err(|e| SftpError::Auth(format!("SSH password auth failed: {}", e)))?;
            }
        }

        if !session.authenticated() {
            return Err(SftpError::Auth("Authentication rejected by server".into()));
        }

        let sftp = session
            .sftp()
            .map_err(|e| SftpError::Sftp(format!("Failed to open SFTP subsystem: {}", e)))?;

        Ok(Self { session, sftp })
    }
}
