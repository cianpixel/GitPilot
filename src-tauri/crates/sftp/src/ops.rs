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
    Ok(format!(
        "Connected to {}:{} ({})",
        profile.host, profile.port, banner
    ))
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

    let entries = conn.sftp.readdir(target_path).map_err(|e| {
        SftpError::Sftp(format!(
            "Failed to read remote dir {:?}: {}",
            target_path, e
        ))
    })?;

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
            let dur = st.duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
            Utc.timestamp_opt(dur.as_secs() as i64, dur.subsec_nanos())
                .single()
                .unwrap_or_else(Utc::now)
        });

        local_map.insert(rel, (is_dir, size, mtime));
    }

    // 3. Combine and classify
    let mut all_keys: std::collections::BTreeSet<String> = local_map.keys().cloned().collect();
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
                let status = if is_dir || local_sz == rem.size {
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

pub fn compare_single_file(
    profile: &SftpProfileRecord,
    local_base: &Path,
    relative_path: &str,
) -> Result<Option<FileCompareResult>, SftpError> {
    let clean_rel = relative_path
        .replace('\\', "/")
        .trim_start_matches('/')
        .to_string();
    if clean_rel.is_empty() {
        return Ok(None);
    }

    let local_full_path = local_base.join(Path::new(&clean_rel));
    let local_meta = std::fs::metadata(&local_full_path).ok();
    let local_exists = local_meta.is_some();
    let local_is_dir = local_meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
    let local_size = local_meta.as_ref().map(|m| m.len());
    let local_mtime = local_meta.and_then(|m| m.modified().ok()).map(|st| {
        let dur = st.duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
        Utc.timestamp_opt(dur.as_secs() as i64, dur.subsec_nanos())
            .single()
            .unwrap_or_else(Utc::now)
    });

    // Remote stat
    let conn = SftpConnection::connect(profile)?;
    let rem_prefix = profile.remote_path.trim_end_matches('/');
    let remote_target = format!("{}/{}", rem_prefix, clean_rel);
    let rem_stat = conn.sftp.stat(Path::new(&remote_target)).ok();
    let remote_exists = rem_stat.is_some();
    let remote_is_dir = rem_stat.as_ref().map(|s| s.is_dir()).unwrap_or(false);
    let remote_size = rem_stat.as_ref().map(|s| s.size.unwrap_or(0));
    let remote_mtime = rem_stat.and_then(|s| {
        s.mtime.map(|sec| {
            Utc.timestamp_opt(sec as i64, 0)
                .single()
                .unwrap_or_else(Utc::now)
        })
    });

    if !local_exists && !remote_exists {
        return Ok(None);
    }

    let is_dir = local_is_dir || remote_is_dir;
    let status = match (local_exists, remote_exists) {
        (true, true) => {
            if is_dir || local_size == remote_size {
                SyncStatus::Synced
            } else {
                SyncStatus::Modified
            }
        }
        (true, false) => SyncStatus::LocalOnly,
        (false, true) => SyncStatus::RemoteOnly,
        (false, false) => unreachable!(),
    };

    Ok(Some(FileCompareResult {
        relative_path: clean_rel,
        is_dir,
        status,
        local_size,
        local_modified_at: local_mtime,
        remote_size,
        remote_modified_at: remote_mtime,
    }))
}

fn ensure_remote_parent_dirs_cached(
    sftp: &ssh2::Sftp,
    remote_path: &Path,
    created_dirs: &mut std::collections::HashSet<String>,
) -> Result<(), SftpError> {
    if let Some(parent) = remote_path.parent() {
        if parent.as_os_str().is_empty() || parent == Path::new("/") {
            return Ok(());
        }
        let parent_str = parent.to_string_lossy().replace('\\', "/");
        if created_dirs.contains(&parent_str) {
            return Ok(());
        }
        let mut curr = PathBuf::new();
        for comp in parent.components() {
            curr.push(comp);
            let curr_str = curr.to_string_lossy().replace('\\', "/");
            if !curr_str.is_empty() && curr_str != "/" && !created_dirs.contains(&curr_str) {
                let _ = sftp.mkdir(&curr, 0o755);
                created_dirs.insert(curr_str);
            }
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
    let mut created_dirs = std::collections::HashSet::new();
    upload_file_with_sftp(&conn.sftp, local_path, remote_path, &mut created_dirs)
}

pub fn upload_file_with_progress_cancel(
    sftp: &ssh2::Sftp,
    local_path: &Path,
    remote_path: &str,
    created_dirs: &mut std::collections::HashSet<String>,
    mut on_progress: impl FnMut(u64, u64),
    is_cancelled: impl Fn() -> bool,
) -> Result<u64, SftpError> {
    if is_cancelled() {
        return Err(SftpError::Other("Transfer cancelled by user".to_string()));
    }
    let remote_target = Path::new(remote_path);
    ensure_remote_parent_dirs_cached(sftp, remote_target, created_dirs)?;

    let mut local_file = std::fs::File::open(local_path).map_err(SftpError::Io)?;
    let total_size = local_file.metadata().map(|m| m.len()).unwrap_or(0);

    let mut remote_file = sftp.create(remote_target).map_err(|e| {
        SftpError::Sftp(format!(
            "Failed to create remote file {}: {}",
            remote_path, e
        ))
    })?;

    let mut buf = [0u8; 64 * 1024];
    let mut uploaded_bytes = 0u64;

    on_progress(0, total_size);

    loop {
        if is_cancelled() {
            return Err(SftpError::Other("Transfer cancelled by user".to_string()));
        }
        let n = local_file.read(&mut buf).map_err(SftpError::Io)?;
        if n == 0 {
            break;
        }
        remote_file.write_all(&buf[..n]).map_err(|e| {
            SftpError::Sftp(format!(
                "Failed to write to remote file {}: {}",
                remote_path, e
            ))
        })?;
        uploaded_bytes += n as u64;
        on_progress(uploaded_bytes, total_size);
    }

    Ok(uploaded_bytes)
}

pub fn upload_file_with_progress(
    sftp: &ssh2::Sftp,
    local_path: &Path,
    remote_path: &str,
    created_dirs: &mut std::collections::HashSet<String>,
    on_progress: impl FnMut(u64, u64),
) -> Result<u64, SftpError> {
    upload_file_with_progress_cancel(
        sftp,
        local_path,
        remote_path,
        created_dirs,
        on_progress,
        || false,
    )
}

pub fn upload_file_with_sftp(
    sftp: &ssh2::Sftp,
    local_path: &Path,
    remote_path: &str,
    created_dirs: &mut std::collections::HashSet<String>,
) -> Result<u64, SftpError> {
    upload_file_with_progress(sftp, local_path, remote_path, created_dirs, |_, _| {})
}

pub fn upload_batch_cancel(
    profile: &SftpProfileRecord,
    local_root: &Path,
    remote_prefix: &str,
    relative_paths: &[String],
    mut on_progress: impl FnMut(&str, usize, usize, u32, u32, bool),
    is_cancelled: impl Fn() -> bool,
) -> Result<usize, SftpError> {
    let ignore_patterns: Vec<String> = profile
        .ignore_patterns
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let mut files_to_upload = Vec::new();
    let mut empty_dirs_to_create = Vec::new();

    for rel in relative_paths {
        if is_cancelled() {
            return Err(SftpError::Other("Transfer cancelled by user".to_string()));
        }
        let clean_rel = rel.replace('\\', "/").trim_start_matches('/').to_string();
        if clean_rel.is_empty() {
            continue;
        }
        let local_path = local_root.join(&clean_rel);

        if local_path.is_file() {
            let file_name = local_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("");
            let is_ignored = ignore_patterns.iter().any(|pattern| {
                let p = pattern.trim();
                !p.is_empty()
                    && (file_name == p
                        || clean_rel == *p
                        || clean_rel.starts_with(&format!("{}/", p)))
            });
            if !is_ignored && !files_to_upload.contains(&clean_rel) {
                files_to_upload.push(clean_rel);
            }
        } else if local_path.is_dir() {
            let mut walker_builder = WalkBuilder::new(&local_path);
            walker_builder.hidden(false);
            walker_builder.git_ignore(true);
            walker_builder.git_global(true);
            walker_builder.git_exclude(true);

            let mut has_files = false;

            for result in walker_builder.build() {
                let entry = match result {
                    Ok(e) => e,
                    Err(_) => continue,
                };
                let path = entry.path();
                if path == local_path {
                    continue;
                }
                let sub_rel = match path.strip_prefix(local_root) {
                    Ok(r) => r.to_string_lossy().replace('\\', "/"),
                    Err(_) => continue,
                };
                let file_name = entry.file_name().to_string_lossy();
                let is_ignored = ignore_patterns.iter().any(|pattern| {
                    let p = pattern.trim();
                    !p.is_empty()
                        && (file_name == *p
                            || sub_rel == *p
                            || sub_rel.starts_with(&format!("{}/", p)))
                });
                if is_ignored {
                    continue;
                }

                if entry.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
                    has_files = true;
                    if !files_to_upload.contains(&sub_rel) {
                        files_to_upload.push(sub_rel);
                    }
                } else if entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false)
                    && !empty_dirs_to_create.contains(&sub_rel)
                {
                    empty_dirs_to_create.push(sub_rel);
                }
            }

            if !has_files {
                empty_dirs_to_create.push(clean_rel);
            }
        }
    }

    let conn = SftpConnection::connect(profile)?;
    let rem_prefix = remote_prefix.trim_end_matches('/');
    let mut created_dirs = std::collections::HashSet::new();

    // Ensure empty directories are created on remote
    for dir_rel in &empty_dirs_to_create {
        if is_cancelled() {
            return Err(SftpError::Other("Transfer cancelled by user".to_string()));
        }
        let rem_dir = if rem_prefix.is_empty() {
            format!("/{}", dir_rel)
        } else {
            format!("{}/{}", rem_prefix, dir_rel)
        };
        let rem_target = Path::new(&rem_dir);
        let _ = ensure_remote_parent_dirs_cached(&conn.sftp, rem_target, &mut created_dirs);
        let rem_dir_clean = rem_dir.replace('\\', "/");
        if !created_dirs.contains(&rem_dir_clean) {
            let _ = conn.sftp.mkdir(rem_target, 0o755);
            created_dirs.insert(rem_dir_clean);
        }
    }

    let total = files_to_upload.len();
    if total == 0 {
        return Ok(empty_dirs_to_create.len());
    }

    // Emit initial progress (file 1, 0% file, 0% overall)
    on_progress(&files_to_upload[0], 1, total, 0, 0, true);

    let mut successful_count = 0;
    for (idx, clean_rel) in files_to_upload.iter().enumerate() {
        if is_cancelled() {
            return Err(SftpError::Other("Transfer cancelled by user".to_string()));
        }
        let local_file = local_root.join(clean_rel);
        let rem_file = if rem_prefix.is_empty() {
            format!("/{}", clean_rel)
        } else {
            format!("{}/{}", rem_prefix, clean_rel)
        };

        let mut last_file_percent = 0;
        let mut on_byte_progress = |cur_b: u64, tot_b: u64| {
            let file_ratio = if tot_b > 0 {
                (cur_b as f64 / tot_b as f64).min(1.0)
            } else {
                1.0
            };
            let file_percent = (file_ratio * 100.0).round() as u32;
            let overall_percent =
                (((idx as f64 + file_ratio) / total as f64) * 100.0).round() as u32;
            if file_percent != last_file_percent {
                last_file_percent = file_percent;
                on_progress(
                    clean_rel,
                    idx + 1,
                    total,
                    file_percent,
                    overall_percent,
                    true,
                );
            }
        };

        match upload_file_with_progress_cancel(
            &conn.sftp,
            &local_file,
            &rem_file,
            &mut created_dirs,
            &mut on_byte_progress,
            &is_cancelled,
        ) {
            Ok(_) => {
                successful_count += 1;
                let overall_percent = (((idx + 1) as f64 / total as f64) * 100.0).round() as u32;
                on_progress(clean_rel, idx + 1, total, 100, overall_percent, true);
            }
            Err(e) => {
                if is_cancelled() {
                    return Err(e);
                }
                tracing::warn!("Failed to upload {}: {}", clean_rel, e);
                let overall_percent = (((idx + 1) as f64 / total as f64) * 100.0).round() as u32;
                on_progress(clean_rel, idx + 1, total, 100, overall_percent, false);
            }
        }
    }

    Ok(successful_count)
}

pub fn upload_batch(
    profile: &SftpProfileRecord,
    local_root: &Path,
    remote_prefix: &str,
    relative_paths: &[String],
    on_progress: impl FnMut(&str, usize, usize, u32, u32, bool),
) -> Result<usize, SftpError> {
    upload_batch_cancel(
        profile,
        local_root,
        remote_prefix,
        relative_paths,
        on_progress,
        || false,
    )
}

pub fn download_file(
    profile: &SftpProfileRecord,
    remote_path: &str,
    local_path: &Path,
) -> Result<u64, SftpError> {
    let conn = SftpConnection::connect(profile)?;
    download_file_with_sftp(&conn.sftp, remote_path, local_path)
}

pub fn download_file_with_progress_cancel(
    sftp: &ssh2::Sftp,
    remote_path: &str,
    local_path: &Path,
    mut on_progress: impl FnMut(u64, u64),
    is_cancelled: impl Fn() -> bool,
) -> Result<u64, SftpError> {
    if is_cancelled() {
        return Err(SftpError::Other("Transfer cancelled by user".to_string()));
    }
    let remote_target = Path::new(remote_path);

    if let Some(parent) = local_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let mut remote_file = sftp.open(remote_target).map_err(|e| {
        SftpError::Sftp(format!("Failed to open remote file {}: {}", remote_path, e))
    })?;

    let total_size = remote_file
        .stat()
        .map(|st| st.size.unwrap_or(0))
        .unwrap_or(0);

    let mut local_file = std::fs::File::create(local_path).map_err(SftpError::Io)?;

    let mut buf = [0u8; 64 * 1024];
    let mut downloaded_bytes = 0u64;

    on_progress(0, total_size);

    loop {
        if is_cancelled() {
            return Err(SftpError::Other("Transfer cancelled by user".to_string()));
        }
        let n = remote_file.read(&mut buf).map_err(|e| {
            SftpError::Sftp(format!("Failed to read remote file {}: {}", remote_path, e))
        })?;
        if n == 0 {
            break;
        }
        local_file.write_all(&buf[..n]).map_err(SftpError::Io)?;
        downloaded_bytes += n as u64;
        on_progress(downloaded_bytes, total_size);
    }

    Ok(downloaded_bytes)
}

pub fn download_file_with_progress(
    sftp: &ssh2::Sftp,
    remote_path: &str,
    local_path: &Path,
    on_progress: impl FnMut(u64, u64),
) -> Result<u64, SftpError> {
    download_file_with_progress_cancel(sftp, remote_path, local_path, on_progress, || false)
}

pub fn download_file_with_sftp(
    sftp: &ssh2::Sftp,
    remote_path: &str,
    local_path: &Path,
) -> Result<u64, SftpError> {
    download_file_with_progress(sftp, remote_path, local_path, |_, _| {})
}

fn collect_remote_file_paths(
    sftp: &ssh2::Sftp,
    remote_base: &Path,
    current_rel: &str,
    out: &mut Vec<String>,
) -> Result<(), SftpError> {
    let full = if current_rel.is_empty() {
        remote_base.to_path_buf()
    } else {
        remote_base.join(current_rel)
    };
    if let Ok(entries) = sftp.readdir(&full) {
        for (path, stat) in entries {
            let name = match path.file_name().and_then(|n| n.to_str()) {
                Some(n) => n,
                None => continue,
            };
            if name == "." || name == ".." {
                continue;
            }
            let rel = if current_rel.is_empty() {
                name.to_string()
            } else {
                format!("{}/{}", current_rel, name)
            };
            if stat.is_dir() {
                let _ = collect_remote_file_paths(sftp, remote_base, &rel, out);
            } else {
                out.push(rel);
            }
        }
    }
    Ok(())
}

pub fn download_batch_cancel(
    profile: &SftpProfileRecord,
    local_root: &Path,
    remote_prefix: &str,
    relative_paths: &[String],
    mut on_progress: impl FnMut(&str, usize, usize, u32, u32, bool),
    is_cancelled: impl Fn() -> bool,
) -> Result<usize, SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let rem_prefix = remote_prefix.trim_end_matches('/');

    let mut files_to_download = Vec::new();

    for rel in relative_paths {
        if is_cancelled() {
            return Err(SftpError::Other("Transfer cancelled by user".to_string()));
        }
        let clean_rel = rel.replace('\\', "/").trim_start_matches('/').to_string();
        if clean_rel.is_empty() {
            continue;
        }
        let rem_target = if rem_prefix.is_empty() {
            format!("/{}", clean_rel)
        } else {
            format!("{}/{}", rem_prefix, clean_rel)
        };

        let rem_path = Path::new(&rem_target);
        if let Ok(stat) = conn.sftp.stat(rem_path) {
            if stat.is_dir() {
                let mut out = Vec::new();
                let _ = collect_remote_file_paths(&conn.sftp, rem_path, "", &mut out);
                for sub in out {
                    let combined_rel = format!("{}/{}", clean_rel, sub);
                    if !files_to_download.contains(&combined_rel) {
                        files_to_download.push(combined_rel);
                    }
                }
            } else {
                if !files_to_download.contains(&clean_rel) {
                    files_to_download.push(clean_rel);
                }
            }
        } else {
            if !files_to_download.contains(&clean_rel) {
                files_to_download.push(clean_rel);
            }
        }
    }

    let total = files_to_download.len();
    if total == 0 {
        return Ok(0);
    }

    // Emit initial progress (file 1, 0% file, 0% overall)
    on_progress(&files_to_download[0], 1, total, 0, 0, true);

    let mut successful_count = 0;
    for (idx, clean_rel) in files_to_download.iter().enumerate() {
        if is_cancelled() {
            return Err(SftpError::Other("Transfer cancelled by user".to_string()));
        }
        let local_file = local_root.join(clean_rel);
        let rem_file = if rem_prefix.is_empty() {
            format!("/{}", clean_rel)
        } else {
            format!("{}/{}", rem_prefix, clean_rel)
        };

        let mut last_file_percent = 0;
        let mut on_byte_progress = |cur_b: u64, tot_b: u64| {
            let file_ratio = if tot_b > 0 {
                (cur_b as f64 / tot_b as f64).min(1.0)
            } else {
                1.0
            };
            let file_percent = (file_ratio * 100.0).round() as u32;
            let overall_percent =
                (((idx as f64 + file_ratio) / total as f64) * 100.0).round() as u32;
            if file_percent != last_file_percent {
                last_file_percent = file_percent;
                on_progress(
                    clean_rel,
                    idx + 1,
                    total,
                    file_percent,
                    overall_percent,
                    true,
                );
            }
        };

        match download_file_with_progress_cancel(
            &conn.sftp,
            &rem_file,
            &local_file,
            &mut on_byte_progress,
            &is_cancelled,
        ) {
            Ok(_) => {
                successful_count += 1;
                let overall_percent = (((idx + 1) as f64 / total as f64) * 100.0).round() as u32;
                on_progress(clean_rel, idx + 1, total, 100, overall_percent, true);
            }
            Err(e) => {
                if is_cancelled() {
                    return Err(e);
                }
                tracing::warn!("Failed to download {}: {}", clean_rel, e);
                let overall_percent = (((idx + 1) as f64 / total as f64) * 100.0).round() as u32;
                on_progress(clean_rel, idx + 1, total, 100, overall_percent, false);
            }
        }
    }

    Ok(successful_count)
}

pub fn download_batch(
    profile: &SftpProfileRecord,
    local_root: &Path,
    remote_prefix: &str,
    relative_paths: &[String],
    on_progress: impl FnMut(&str, usize, usize, u32, u32, bool),
) -> Result<usize, SftpError> {
    download_batch_cancel(
        profile,
        local_root,
        remote_prefix,
        relative_paths,
        on_progress,
        || false,
    )
}

pub fn read_remote_file(
    profile: &SftpProfileRecord,
    remote_path: &str,
    max_bytes: Option<usize>,
) -> Result<RemoteFileContent, SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let remote_target = Path::new(remote_path);

    let stat = conn.sftp.stat(remote_target).map_err(|e| {
        SftpError::Sftp(format!("Failed to stat remote file {}: {}", remote_path, e))
    })?;

    let file_size = stat.size.unwrap_or(0);
    let mut remote_file = conn.sftp.open(remote_target).map_err(|e| {
        SftpError::Sftp(format!("Failed to open remote file {}: {}", remote_path, e))
    })?;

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

fn remove_remote_dir_recursive(sftp: &ssh2::Sftp, dir: &Path) -> Result<(), SftpError> {
    if let Ok(entries) = sftp.readdir(dir) {
        for (child_path, stat) in entries {
            let file_name = match child_path.file_name().and_then(|n| n.to_str()) {
                Some(n) => n,
                None => continue,
            };
            if file_name == "." || file_name == ".." {
                continue;
            }
            if stat.is_dir() {
                remove_remote_dir_recursive(sftp, &child_path)?;
            } else {
                let _ = sftp.unlink(&child_path);
            }
        }
    }
    sftp.rmdir(dir).map_err(|e| {
        SftpError::Sftp(format!(
            "Failed to delete remote dir {}: {}",
            dir.display(),
            e
        ))
    })?;
    Ok(())
}

pub fn delete_remote_item(
    profile: &SftpProfileRecord,
    remote_path: &str,
    is_dir: bool,
) -> Result<(), SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let target = Path::new(remote_path);

    if is_dir {
        remove_remote_dir_recursive(&conn.sftp, target)?;
    } else {
        conn.sftp.unlink(target).map_err(|e| {
            SftpError::Sftp(format!(
                "Failed to delete remote file {}: {}",
                remote_path, e
            ))
        })?;
    }
    Ok(())
}

pub fn create_remote_dir(profile: &SftpProfileRecord, remote_path: &str) -> Result<(), SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let target = Path::new(remote_path);
    let mut created = std::collections::HashSet::new();
    ensure_remote_parent_dirs_cached(&conn.sftp, target, &mut created)?;
    let _ = conn.sftp.mkdir(target, 0o755);
    Ok(())
}

pub fn rename_remote_item(
    profile: &SftpProfileRecord,
    old_path: &str,
    new_path: &str,
) -> Result<(), SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let src = Path::new(old_path);
    let dst = Path::new(new_path);
    conn.sftp.rename(src, dst, None).map_err(|e| {
        SftpError::Sftp(format!(
            "Failed to rename remote item from {} to {}: {}",
            old_path, new_path, e
        ))
    })?;
    Ok(())
}

pub fn create_remote_file(profile: &SftpProfileRecord, remote_path: &str) -> Result<(), SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let target = Path::new(remote_path);
    let mut created = std::collections::HashSet::new();
    ensure_remote_parent_dirs_cached(&conn.sftp, target, &mut created)?;
    let _ = conn.sftp.create(target).map_err(|e| {
        SftpError::Sftp(format!(
            "Failed to create remote file {}: {}",
            remote_path, e
        ))
    })?;
    Ok(())
}

pub fn write_remote_file(
    profile: &SftpProfileRecord,
    remote_path: &str,
    content: &str,
) -> Result<(), SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let target = Path::new(remote_path);
    let mut created = std::collections::HashSet::new();
    ensure_remote_parent_dirs_cached(&conn.sftp, target, &mut created)?;
    let mut file = conn.sftp.create(target).map_err(|e| {
        SftpError::Sftp(format!(
            "Failed to open remote file {} for writing: {}",
            remote_path, e
        ))
    })?;
    file.write_all(content.as_bytes()).map_err(|e| {
        SftpError::Sftp(format!(
            "Failed to write content to remote file {}: {}",
            remote_path, e
        ))
    })?;
    Ok(())
}
