use crate::client::SftpConnection;
use crate::error::SftpError;
use crate::types::{FileCompareResult, RemoteFileContent, RemoteItem, SyncStatus};
use chrono::{DateTime, TimeZone, Utc};
use gitpilot_db::SftpProfileRecord;
use ignore::WalkBuilder;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub fn test_connection(profile: &SftpProfileRecord) -> Result<String, SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let banner = conn
        .session
        .banner()
        .unwrap_or("SSH server connected successfully");
    Ok(format!("Connected to {}:{} ({})", profile.host, profile.port, banner))
}

pub fn list_remote_dir(
    profile: &SftpProfileRecord,
    remote_dir: &str,
) -> Result<Vec<RemoteItem>, SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let target_path = if remote_dir.is_empty() {
        Path::new(&profile.remote_path)
    } else {
        Path::new(remote_dir)
    };

    let entries = conn
        .sftp
        .readdir(target_path)
        .map_err(|e| SftpError::Sftp(format!("Failed to read remote dir {:?}: {}", target_path, e)))?;

    let mut items = Vec::new();
    for (path, stat) in entries {
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();

        if file_name == "." || file_name == ".." {
            continue;
        }

        let is_dir = stat.is_dir();
        let size = stat.size.unwrap_or(0);
        let modified_at = stat
            .mtime
            .and_then(|t| Utc.timestamp_opt(t as i64, 0).single());

        let path_str = path.to_string_lossy().replace('\\', "/");

        items.push(RemoteItem {
            name: file_name,
            path: path_str,
            is_dir,
            size,
            modified_at,
            permissions: stat.perm,
        });
    }

    items.sort_by(|a, b| {
        if a.is_dir != b.is_dir {
            b.is_dir.cmp(&a.is_dir)
        } else {
            a.name.to_lowercase().cmp(&b.name.to_lowercase())
        }
    });

    Ok(items)
}

struct RemoteEntry {
    is_dir: bool,
    size: u64,
    mtime: Option<DateTime<Utc>>,
}

fn collect_remote_tree(
    sftp: &ssh2::Sftp,
    base_path: &Path,
    current_rel: &str,
    ignore_set: &[String],
    map: &mut HashMap<String, RemoteEntry>,
    depth: usize,
) -> Result<(), SftpError> {
    if depth > 12 {
        return Ok(());
    }

    let full_remote_path = if current_rel.is_empty() {
        base_path.to_path_buf()
    } else {
        base_path.join(current_rel)
    };

    let entries = match sftp.readdir(&full_remote_path) {
        Ok(e) => e,
        Err(_) => return Ok(()),
    };

    for (path, stat) in entries {
        let file_name = match path.file_name().and_then(|n| n.to_str()) {
            Some(n) => n,
            None => continue,
        };

        if file_name == "." || file_name == ".." {
            continue;
        }

        let rel_path = if current_rel.is_empty() {
            file_name.to_string()
        } else {
            format!("{}/{}", current_rel, file_name)
        };

        // Check ignore patterns
        let is_ignored = ignore_set.iter().any(|pattern| {
            let p = pattern.trim();
            if p.is_empty() {
                return false;
            }
            if file_name == p || rel_path == p || rel_path.starts_with(&format!("{}/", p)) {
                return true;
            }
            false
        });

        if is_ignored {
            continue;
        }

        let is_dir = stat.is_dir();
        let size = stat.size.unwrap_or(0);
        let mtime = stat
            .mtime
            .and_then(|t| Utc.timestamp_opt(t as i64, 0).single());

        map.insert(
            rel_path.clone(),
            RemoteEntry {
                is_dir,
                size,
                mtime,
            },
        );

        if is_dir {
            let _ = collect_remote_tree(sftp, base_path, &rel_path, ignore_set, map, depth + 1);
        }
    }

    Ok(())
}

pub fn compare_workspace(
    profile: &SftpProfileRecord,
    local_base: &Path,
    remote_base: &str,
) -> Result<Vec<FileCompareResult>, SftpError> {
    let conn = SftpConnection::connect(profile)?;

    let ignore_patterns: Vec<String> = profile
        .ignore_patterns
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    // 1. Collect remote tree
    let mut remote_map = HashMap::new();
    let remote_path_buf = PathBuf::from(if remote_base.is_empty() {
        &profile.remote_path
    } else {
        remote_base
    });

    collect_remote_tree(
        &conn.sftp,
        &remote_path_buf,
        "",
        &ignore_patterns,
        &mut remote_map,
        0,
    )?;

    // 2. Walk local directory using ignore crate (respects .gitignore)
    let mut local_map = HashMap::new();
    let mut walker_builder = WalkBuilder::new(local_base);
    walker_builder.hidden(false);
    walker_builder.git_ignore(true);
    walker_builder.git_global(true);
    walker_builder.git_exclude(true);

    for result in walker_builder.build() {
        let entry = match result {
            Ok(e) => e,
            Err(_) => continue,
        };

        let path = entry.path();
        if path == local_base {
            continue;
        }

        let rel = match path.strip_prefix(local_base) {
            Ok(r) => r.to_string_lossy().replace('\\', "/"),
            Err(_) => continue,
        };

        let file_name = entry.file_name().to_string_lossy();
        let is_ignored = ignore_patterns.iter().any(|pattern| {
            let p = pattern.trim();
            if p.is_empty() {
                return false;
            }
            file_name == p || rel == *p || rel.starts_with(&format!("{}/", p))
        });

        if is_ignored {
            continue;
        }

        let is_dir = entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false);
        let metadata = std::fs::metadata(path).ok();
        let size = metadata.as_ref().map(|m| m.len()).unwrap_or(0);
        let mtime = metadata.and_then(|m| m.modified().ok()).map(|st| {
            let dur = st
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default();
            Utc.timestamp_opt(dur.as_secs() as i64, dur.subsec_nanos())
                .single()
                .unwrap_or_else(|| Utc::now())
        });

        local_map.insert(
            rel,
            (
                is_dir,
                size,
                mtime,
            ),
        );
    }

    // 3. Combine and classify
    let mut all_keys: std::collections::BTreeSet<String> =
        local_map.keys().cloned().collect();
    for k in remote_map.keys() {
        all_keys.insert(k.clone());
    }

    let mut results = Vec::new();

    for rel in all_keys {
        let local_entry = local_map.get(&rel);
        let remote_entry = remote_map.get(&rel);

        match (local_entry, remote_entry) {
            (Some(&(local_dir, local_sz, local_mtime)), Some(rem)) => {
                let is_dir = local_dir || rem.is_dir;
                let status = if is_dir {
                    SyncStatus::Synced
                } else if local_sz == rem.size {
                    SyncStatus::Synced
                } else {
                    SyncStatus::Modified
                };

                results.push(FileCompareResult {
                    relative_path: rel,
                    is_dir,
                    status,
                    local_size: Some(local_sz),
                    local_modified_at: local_mtime,
                    remote_size: Some(rem.size),
                    remote_modified_at: rem.mtime,
                });
            }
            (Some(&(local_dir, local_sz, local_mtime)), None) => {
                results.push(FileCompareResult {
                    relative_path: rel,
                    is_dir: local_dir,
                    status: SyncStatus::LocalOnly,
                    local_size: Some(local_sz),
                    local_modified_at: local_mtime,
                    remote_size: None,
                    remote_modified_at: None,
                });
            }
            (None, Some(rem)) => {
                results.push(FileCompareResult {
                    relative_path: rel,
                    is_dir: rem.is_dir,
                    status: SyncStatus::RemoteOnly,
                    local_size: None,
                    local_modified_at: None,
                    remote_size: Some(rem.size),
                    remote_modified_at: rem.mtime,
                });
            }
            (None, None) => {}
        }
    }

    results.sort_by(|a, b| {
        if a.is_dir != b.is_dir {
            b.is_dir.cmp(&a.is_dir)
        } else {
            a.relative_path.cmp(&b.relative_path)
        }
    });

    Ok(results)
}

fn ensure_remote_parent_dirs(sftp: &ssh2::Sftp, remote_path: &Path) -> Result<(), SftpError> {
    if let Some(parent) = remote_path.parent() {
        if parent.as_os_str().is_empty() || parent == Path::new("/") {
            return Ok(());
        }
        let mut curr = PathBuf::new();
        for comp in parent.components() {
            curr.push(comp);
            let _ = sftp.mkdir(&curr, 0o755);
        }
    }
    Ok(())
}

pub fn upload_file(
    profile: &SftpProfileRecord,
    local_path: &Path,
    remote_path: &str,
) -> Result<u64, SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let remote_target = Path::new(remote_path);

    ensure_remote_parent_dirs(&conn.sftp, remote_target)?;

    let mut local_file = std::fs::File::open(local_path)
        .map_err(|e| SftpError::Io(e))?;

    let mut remote_file = conn
        .sftp
        .create(remote_target)
        .map_err(|e| SftpError::Sftp(format!("Failed to create remote file {}: {}", remote_path, e)))?;

    let mut buf = [0u8; 64 * 1024];
    let mut total_bytes = 0u64;

    loop {
        let n = local_file
            .read(&mut buf)
            .map_err(|e| SftpError::Io(e))?;
        if n == 0 {
            break;
        }
        remote_file
            .write_all(&buf[..n])
            .map_err(|e| SftpError::Sftp(format!("Failed to write to remote file {}: {}", remote_path, e)))?;
        total_bytes += n as u64;
    }

    Ok(total_bytes)
}

pub fn download_file(
    profile: &SftpProfileRecord,
    remote_path: &str,
    local_path: &Path,
) -> Result<u64, SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let remote_target = Path::new(remote_path);

    if let Some(parent) = local_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let mut remote_file = conn
        .sftp
        .open(remote_target)
        .map_err(|e| SftpError::Sftp(format!("Failed to open remote file {}: {}", remote_path, e)))?;

    let mut local_file = std::fs::File::create(local_path)
        .map_err(|e| SftpError::Io(e))?;

    let mut buf = [0u8; 64 * 1024];
    let mut total_bytes = 0u64;

    loop {
        let n = remote_file
            .read(&mut buf)
            .map_err(|e| SftpError::Sftp(format!("Failed to read remote file {}: {}", remote_path, e)))?;
        if n == 0 {
            break;
        }
        local_file
            .write_all(&buf[..n])
            .map_err(|e| SftpError::Io(e))?;
        total_bytes += n as u64;
    }

    Ok(total_bytes)
}

pub fn read_remote_file(
    profile: &SftpProfileRecord,
    remote_path: &str,
    max_bytes: Option<usize>,
) -> Result<RemoteFileContent, SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let remote_target = Path::new(remote_path);

    let stat = conn
        .sftp
        .stat(remote_target)
        .map_err(|e| SftpError::Sftp(format!("Failed to stat remote file {}: {}", remote_path, e)))?;

    let file_size = stat.size.unwrap_or(0);
    let mut remote_file = conn
        .sftp
        .open(remote_target)
        .map_err(|e| SftpError::Sftp(format!("Failed to open remote file {}: {}", remote_path, e)))?;

    let limit = max_bytes.unwrap_or(2 * 1024 * 1024); // 2MB default limit for diff/preview
    let mut data = Vec::with_capacity(std::cmp::min(file_size as usize, limit));

    let mut buf = [0u8; 32 * 1024];
    while data.len() < limit {
        let to_read = std::cmp::min(buf.len(), limit - data.len());
        let n = remote_file
            .read(&mut buf[..to_read])
            .map_err(|e| SftpError::Sftp(format!("Error reading {}: {}", remote_path, e)))?;
        if n == 0 {
            break;
        }
        data.extend_from_slice(&buf[..n]);
    }

    // Check if binary
    let is_binary = data.iter().take(1024).any(|&b| b == 0);
    let content = if is_binary {
        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &data)
    } else {
        String::from_utf8_lossy(&data).into_owned()
    };

    Ok(RemoteFileContent {
        path: remote_path.to_string(),
        content,
        is_binary,
        size: file_size,
    })
}

pub fn delete_remote_item(
    profile: &SftpProfileRecord,
    remote_path: &str,
    is_dir: bool,
) -> Result<(), SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let target = Path::new(remote_path);

    if is_dir {
        conn.sftp
            .rmdir(target)
            .map_err(|e| SftpError::Sftp(format!("Failed to delete remote dir {}: {}", remote_path, e)))?;
    } else {
        conn.sftp
            .unlink(target)
            .map_err(|e| SftpError::Sftp(format!("Failed to delete remote file {}: {}", remote_path, e)))?;
    }
    Ok(())
}

pub fn create_remote_dir(
    profile: &SftpProfileRecord,
    remote_path: &str,
) -> Result<(), SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let target = Path::new(remote_path);
    ensure_remote_parent_dirs(&conn.sftp, target)?;
    let _ = conn.sftp.mkdir(target, 0o755);
    Ok(())
}
