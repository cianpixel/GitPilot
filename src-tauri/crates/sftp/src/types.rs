use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteItem {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_at: Option<DateTime<Utc>>,
    pub permissions: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncStatus {
    Synced,
    Modified,
    LocalOnly,
    RemoteOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompareMode {
    SizeMtime,
    SizeOnly,
    Checksum,
}

impl Default for CompareMode {
    fn default() -> Self {
        Self::SizeMtime
    }
}

impl From<&str> for CompareMode {
    fn from(s: &str) -> Self {
        match s {
            "size_only" | "size" => Self::SizeOnly,
            "checksum" | "hash" => Self::Checksum,
            _ => Self::SizeMtime,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileCompareResult {
    pub relative_path: String,
    pub is_dir: bool,
    pub status: SyncStatus,
    pub local_size: Option<u64>,
    pub local_modified_at: Option<DateTime<Utc>>,
    pub remote_size: Option<u64>,
    pub remote_modified_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub newer_side: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteFileContent {
    pub path: String,
    pub content: String,
    pub is_binary: bool,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferProgress {
    pub file_path: String,
    pub bytes_transferred: u64,
    pub total_bytes: u64,
    pub percent: f32,
    pub direction: String, // "upload" | "download"
}
