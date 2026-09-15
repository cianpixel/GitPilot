use thiserror::Error;

#[derive(Debug, Error)]
pub enum SftpError {
    #[error("connection error: {0}")]
    Connection(String),

    #[error("authentication error: {0}")]
    Auth(String),

    #[error("ssh error: {0}")]
    Ssh(String),

    #[error("sftp protocol error: {0}")]
    Sftp(String),

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("database error: {0}")]
    Db(#[from] gitpilot_db::DbError),

    #[error("not found: {0}")]
    NotFound(String),

    #[error("other error: {0}")]
    Other(String),
}
