use crate::client::{RemoteStat, SftpConnection, SftpSessionWrapper};
use crate::error::SftpError;
use crate::gitignore::GitignoreFilter;
use crate::types::{CompareMode, FileCompareResult, RemoteFileContent, RemoteItem, SyncStatus};
use chrono::{DateTime, TimeZone, Utc};
use gitpilot_db::SftpProfileRecord;
use ignore::WalkBuilder;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub fn is_path_ignored(rel_path: &str, file_name: &str, ignore_patterns: &[String]) -> bool {
    let clean_rel = rel_path.replace('\\', "/").trim_matches('/').to_string();
    let clean_file_name = file_name.replace('\\', "/").trim_matches('/').to_string();

    ignore_patterns.iter().any(|pattern| {
        let p = pattern
            .trim()
            .replace('\\', "/")
            .trim_matches('/')
            .to_string();
        if p.is_empty() {
            return false;
        }

        clean_file_name == p
            || clean_rel == p
            || clean_rel.starts_with(&format!("{}/", p))
            || clean_rel.ends_with(&format!("/{}", p))
            || clean_rel.contains(&format!("/{}/", p))
    })
}

pub fn test_connection(profile: &SftpProfileRecord) -> Result<String, SftpError> {
    let conn = SftpConnection::connect(profile)?;
    Ok(format!(
        "Connected to {}:{} ({})",
        profile.host, profile.port, conn.server_banner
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

#[allow(clippy::too_many_arguments)]
fn collect_remote_tree(
    sftp: &SftpSessionWrapper,
    base_path: &Path,
    current_rel: &str,
    ignore_set: &[String],
    gitignore: &GitignoreFilter,
    ignored_ext_list: &[String],
    ext_fallback: &str,
    max_hash_bytes: u64,
    size_fallback: &str,
    mode: CompareMode,
    map: &mut HashMap<String, RemoteEntry>,
    depth: usize,
) -> Result<(), SftpError> {
    if depth > 12 {
        return Ok(());
    }

    let full_remote_path_str = if current_rel.is_empty() {
        base_path.to_string_lossy().replace('\\', "/")
    } else {
        format!(
            "{}/{}",
            base_path
                .to_string_lossy()
                .replace('\\', "/")
                .trim_end_matches('/'),
            current_rel.trim_start_matches('/')
        )
    };
    let full_remote_path = Path::new(&full_remote_path_str);

    let entries = match sftp.readdir(full_remote_path) {
        Ok(e) => e,
        Err(_) => return Ok(()),
    };

    for (path, stat) in entries {
        let file_name = match path.file_name().and_then(|n| n.to_str()) {
            Some(n) => n,
            None => continue,
        };

        if file_name == "." || file_name == ".." || file_name == ".git" {
            continue;
        }

        let rel_path = if current_rel.is_empty() {
            file_name.to_string()
        } else {
            format!("{}/{}", current_rel, file_name)
        };

        // Check ignore patterns
        if is_path_ignored(&rel_path, file_name, ignore_set) {
            continue;
        }

        let is_dir = stat.is_dir();
        if gitignore.is_ignored(&rel_path, is_dir) {
            continue;
        }
        let size = stat.size.unwrap_or(0);

        // Early filter in Checksum mode if excluded from comparison
        if mode == CompareMode::Checksum && !is_dir {
            if ext_fallback == "skip" && is_extension_ignored(&rel_path, ignored_ext_list) {
                continue;
            }
            if size_fallback == "skip" && size > max_hash_bytes {
                continue;
            }
        }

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
            collect_remote_tree(
                sftp,
                base_path,
                &rel_path,
                ignore_set,
                gitignore,
                ignored_ext_list,
                ext_fallback,
                max_hash_bytes,
                size_fallback,
                mode,
                map,
                depth + 1,
            )?;
        }
    }

    Ok(())
}

const MTIME_TOLERANCE_SECS: i64 = 2;

fn compare_timestamps(
    local_time: Option<DateTime<Utc>>,
    remote_time: Option<DateTime<Utc>>,
) -> (bool, Option<String>) {
    match (local_time, remote_time) {
        (Some(loc), Some(rem)) => {
            let diff = loc.signed_duration_since(rem).num_seconds();
            if diff.abs() <= MTIME_TOLERANCE_SECS {
                (true, Some("equal".into()))
            } else if diff > 0 {
                (false, Some("local".into()))
            } else {
                (false, Some("remote".into()))
            }
        }
        (Some(_), None) => (false, Some("local".into())),
        (None, Some(_)) => (false, Some("remote".into())),
        (None, None) => (true, Some("equal".into())),
    }
}

fn hash_local_file(path: &Path) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 32 * 1024];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(format!("{:x}", hasher.finalize()))
}

fn hash_remote_file(
    conn: &SftpConnection,
    remote_path: &str,
    max_stream_bytes: u64,
) -> Option<String> {
    let escaped = remote_path.replace('\'', "'\\''");
    let cmd = format!(
        "sha256sum '{}' 2>/dev/null || shasum -a 256 '{}' 2>/dev/null",
        escaped, escaped
    );
    if let Ok(output) = conn.exec_cmd(&cmd) {
        if let Some(hash) = output.split_whitespace().next() {
            if hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()) {
                return Some(hash.to_lowercase());
            }
        }
    }

    if let Ok(mut remote_file) = conn.sftp.open(Path::new(remote_path)) {
        let size = remote_file.stat().ok().and_then(|s| s.size).unwrap_or(0);
        if size <= max_stream_bytes {
            let mut hasher = Sha256::new();
            let mut buf = [0u8; 32 * 1024];
            loop {
                match remote_file.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => hasher.update(&buf[..n]),
                    Err(_) => return None,
                }
            }
            return Some(format!("{:x}", hasher.finalize()));
        }
    }

    None
}

fn normalize_remote_lookup_path(path: &str) -> String {
    let replaced = path.replace('\\', "/");
    let is_absolute = replaced.starts_with('/');
    let segments: Vec<&str> = replaced
        .split('/')
        .filter(|seg| !seg.is_empty() && *seg != ".")
        .collect();
    if is_absolute {
        format!("/{}", segments.join("/"))
    } else {
        segments.join("/")
    }
}

fn batch_hash_remote_files(
    conn: &SftpConnection,
    remote_paths: &[String],
) -> HashMap<String, String> {
    let mut results = HashMap::new();
    if remote_paths.is_empty() {
        return results;
    }

    // Process in chunks of 150 files to stay well within shell command length limits
    for chunk in remote_paths.chunks(150) {
        let mut args = String::new();
        for path in chunk {
            let escaped = path.replace('\'', "'\\''");
            args.push(' ');
            args.push('\'');
            args.push_str(&escaped);
            args.push('\'');
        }

        let cmd = format!(
            "sha256sum{} 2>/dev/null || shasum -a 256{} 2>/dev/null",
            args, args
        );

        if let Ok(output) = conn.exec_cmd(&cmd) {
            for line in output.lines() {
                let trimmed = line.trim();
                if trimmed.len() > 66 {
                    let hash = &trimmed[0..64];
                    if hash.chars().all(|c| c.is_ascii_hexdigit()) {
                        let path = trimmed[64..].trim_start_matches([' ', '*']).trim();
                        let lower_hash = hash.to_lowercase();
                        let norm_path = normalize_remote_lookup_path(path);
                        results.insert(path.to_string(), lower_hash.clone());
                        results.insert(norm_path, lower_hash);
                    }
                }
            }
        }
    }

    results
}

fn is_extension_ignored(path_str: &str, ignored_exts: &[String]) -> bool {
    if ignored_exts.is_empty() {
        return false;
    }
    let p = Path::new(path_str);
    if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
        let clean_ext = ext.trim().to_lowercase();
        return ignored_exts.iter().any(|ig| ig == &clean_ext);
    }
    false
}

fn parse_fallback_mode(fallback: Option<&str>, legacy_mtime: Option<bool>) -> &'static str {
    match fallback {
        Some("skip") | Some("none") => "skip",
        Some("size_only") | Some("size") => "size_only",
        Some("size_mtime") | Some("mtime") => "size_mtime",
        _ => {
            if legacy_mtime == Some(false) {
                "size_only"
            } else {
                "size_mtime"
            }
        }
    }
}

/// Compare local directory with remote directory.
/// Returns a list of FileCompareResult for files that differ or are unique.
#[allow(clippy::too_many_arguments)]
pub fn compare_workspace(
    profile: &SftpProfileRecord,
    local_base: &Path,
    remote_base: &str,
    compare_mode: Option<&str>,
    hash_max_size_mb: Option<u64>,
    hash_ignore_exts: Option<&str>,
    hash_fallback_mtime: Option<bool>,
    hash_max_size_fallback: Option<&str>,
    hash_ignore_exts_fallback: Option<&str>,
    hash_stream_fallback: Option<&str>,
    respect_gitignore: Option<bool>,
) -> Result<Vec<FileCompareResult>, SftpError> {
    let gitignore = Arc::new(GitignoreFilter::new(
        local_base,
        profile
            .respect_gitignore
            .or(respect_gitignore)
            .unwrap_or(true),
    )?);
    let mode = CompareMode::from(compare_mode.unwrap_or("size_mtime"));
    let size_fallback = parse_fallback_mode(hash_max_size_fallback, hash_fallback_mtime);
    let ext_fallback = parse_fallback_mode(hash_ignore_exts_fallback, hash_fallback_mtime);
    let conn = SftpConnection::connect(profile)?;

    let default_ignore_exts = "png, jpg, jpeg, gif, webp, ico, svg, mp4, mp3, zip, tar, gz, 7z, pdf, exe, bin, dmg, iso, woff, woff2";
    let exts_str = hash_ignore_exts.unwrap_or(default_ignore_exts);
    let ignored_ext_list: Vec<String> = exts_str
        .split([',', ';', ' ', '\n', '\r'])
        .map(|s| s.trim().trim_start_matches('.').to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    let max_hash_bytes = match hash_max_size_mb {
        Some(0) => u64::MAX,
        Some(mb) => mb.saturating_mul(1024 * 1024),
        None => 10 * 1024 * 1024,
    };

    let ignore_patterns: Vec<String> = profile
        .ignore_patterns
        .split([',', '\n', '\r'])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    // 1. Collect remote tree (with early filtering for excluded files)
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
        &gitignore,
        &ignored_ext_list,
        ext_fallback,
        max_hash_bytes,
        size_fallback,
        mode,
        &mut remote_map,
        0,
    )?;

    // 2. Walk local directory using ignore crate (respects .gitignore and early filters)
    let mut local_map = HashMap::new();
    let mut walker_builder = WalkBuilder::new(local_base);
    walker_builder.hidden(false);
    walker_builder.ignore(false);
    walker_builder.git_ignore(false);
    walker_builder.git_global(false);
    walker_builder.git_exclude(false);
    walker_builder.parents(false);

    let ignore_set_for_filter = ignore_patterns.clone();
    let local_base_buf = local_base.to_path_buf();
    let local_gitignore = Arc::clone(&gitignore);
    walker_builder.filter_entry(move |entry| {
        let path = entry.path();
        if path == local_base_buf {
            return true;
        }
        let file_name = entry.file_name().to_string_lossy();
        if file_name == ".git" {
            return false;
        }
        if let Ok(rel) = path.strip_prefix(&local_base_buf) {
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            let is_dir = entry.file_type().is_some_and(|kind| kind.is_dir());
            if local_gitignore.is_ignored(&rel_str, is_dir)
                || is_path_ignored(&rel_str, &file_name, &ignore_set_for_filter)
            {
                return false;
            }
        }
        true
    });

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
        if is_path_ignored(&rel, &file_name, &ignore_patterns) {
            continue;
        }

        let is_dir = entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false);
        let metadata = std::fs::metadata(path).ok();
        let size = metadata.as_ref().map(|m| m.len()).unwrap_or(0);

        // Early filter in Checksum mode if excluded from comparison
        if mode == CompareMode::Checksum && !is_dir {
            if ext_fallback == "skip" && is_extension_ignored(&rel, &ignored_ext_list) {
                continue;
            }
            if size_fallback == "skip" && size > max_hash_bytes {
                continue;
            }
        }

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

    // Pre-collect all candidate remote files that need SHA256 hashes to query in a single batch SSH command!
    let candidates_to_hash: Vec<String> = if mode == CompareMode::Checksum {
        all_keys
            .iter()
            .filter_map(|rel| {
                let local_entry = local_map.get(rel);
                let remote_entry = remote_map.get(rel);
                match (local_entry, remote_entry) {
                    (Some(&(false, local_sz, _)), Some(rem))
                        if !rem.is_dir && local_sz == rem.size =>
                    {
                        let is_ext = is_extension_ignored(rel, &ignored_ext_list);
                        let is_sz = local_sz > max_hash_bytes;
                        if !is_ext && !is_sz {
                            let rem_prefix = if remote_base.is_empty() {
                                &profile.remote_path
                            } else {
                                remote_base
                            };
                            Some(format!("{}/{}", rem_prefix.trim_end_matches('/'), rel))
                        } else {
                            None
                        }
                    }
                    _ => None,
                }
            })
            .collect()
    } else {
        Vec::new()
    };

    let remote_hashes = if !candidates_to_hash.is_empty() {
        batch_hash_remote_files(&conn, &candidates_to_hash)
    } else {
        HashMap::new()
    };

    tracing::info!(
        "Compare workspace ({}): scanned {} local files, {} remote files. Mode: {:?}",
        profile.name,
        local_map.len(),
        remote_map.len(),
        mode,
    );
    if mode == CompareMode::Checksum {
        tracing::info!(
            "Checksum comparison: {} files to hash. Batch remote hashes retrieved: {}",
            candidates_to_hash.len(),
            remote_hashes.len(),
        );
    }

    // Pre-hash candidate local files in parallel across available CPU threads
    let mut local_hashes: HashMap<String, String> = HashMap::new();
    if mode == CompareMode::Checksum && !candidates_to_hash.is_empty() {
        let files_to_hash: Vec<(String, PathBuf)> = all_keys
            .iter()
            .filter_map(|rel| {
                let local_entry = local_map.get(rel);
                let remote_entry = remote_map.get(rel);
                match (local_entry, remote_entry) {
                    (Some(&(false, local_sz, _)), Some(rem))
                        if !rem.is_dir && local_sz == rem.size =>
                    {
                        let is_ext = is_extension_ignored(rel, &ignored_ext_list);
                        let is_sz = local_sz > max_hash_bytes;
                        if !is_ext && !is_sz {
                            Some((rel.clone(), local_base.join(Path::new(rel))))
                        } else {
                            None
                        }
                    }
                    _ => None,
                }
            })
            .collect();

        let num_threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 8);

        if num_threads <= 1 || files_to_hash.len() < 10 {
            for (rel, path) in files_to_hash {
                if let Some(h) = hash_local_file(&path) {
                    local_hashes.insert(rel, h);
                }
            }
        } else {
            let chunk_size = files_to_hash.len().div_ceil(num_threads);
            let chunks: Vec<Vec<(String, PathBuf)>> = files_to_hash
                .chunks(chunk_size)
                .map(|c| c.to_vec())
                .collect();

            let mut handles = Vec::new();
            for chunk in chunks {
                let handle = std::thread::spawn(move || {
                    let mut sub = Vec::new();
                    for (rel, path) in chunk {
                        if let Some(h) = hash_local_file(&path) {
                            sub.push((rel, h));
                        }
                    }
                    sub
                });
                handles.push(handle);
            }

            for handle in handles {
                if let Ok(sub) = handle.join() {
                    for (rel, h) in sub {
                        local_hashes.insert(rel, h);
                    }
                }
            }
        }
    }

    let mut single_sftp_fallback_count = 0usize;
    let max_single_sftp_fallbacks = match hash_stream_fallback {
        Some("capped_5") => 5usize,
        Some("always_stream") => usize::MAX,
        _ => 0usize,
    };

    let mut results = Vec::new();

    for rel in all_keys {
        let local_entry = local_map.get(&rel);
        let remote_entry = remote_map.get(&rel);

        match (local_entry, remote_entry) {
            (Some(&(local_dir, local_sz, local_mtime)), Some(rem)) => {
                let is_dir = local_dir || rem.is_dir;
                if is_dir {
                    results.push(FileCompareResult {
                        relative_path: rel,
                        is_dir: true,
                        status: SyncStatus::Synced,
                        local_size: Some(local_sz),
                        local_modified_at: local_mtime,
                        remote_size: Some(rem.size),
                        remote_modified_at: rem.mtime,
                        diff_reason: None,
                        newer_side: None,
                    });
                    continue;
                }

                let is_ext = is_extension_ignored(&rel, &ignored_ext_list);
                let is_sz = local_sz > max_hash_bytes || rem.size > max_hash_bytes;

                if mode == CompareMode::Checksum
                    && ((is_ext && ext_fallback == "skip") || (is_sz && size_fallback == "skip"))
                {
                    continue;
                }

                let size_differs = local_sz != rem.size;
                let (times_match, side) = compare_timestamps(local_mtime, rem.mtime);

                let (status, diff_reason, newer_side) = match mode {
                    CompareMode::SizeOnly => {
                        if size_differs {
                            (SyncStatus::Modified, Some("size".to_string()), side)
                        } else {
                            (SyncStatus::Synced, None, side)
                        }
                    }
                    CompareMode::SizeMtime => {
                        if size_differs {
                            (SyncStatus::Modified, Some("size".to_string()), side)
                        } else if !times_match {
                            (SyncStatus::Modified, Some("timestamp".to_string()), side)
                        } else {
                            (SyncStatus::Synced, None, side)
                        }
                    }
                    CompareMode::Checksum => {
                        if size_differs {
                            (SyncStatus::Modified, Some("size".to_string()), side)
                        } else if is_ext || is_sz {
                            let active_fallback = if is_ext && ext_fallback == "size_only"
                                || is_sz && size_fallback == "size_only"
                            {
                                "size_only"
                            } else {
                                "size_mtime"
                            };

                            if active_fallback == "size_only" {
                                (SyncStatus::Synced, None, side)
                            } else if !times_match {
                                (SyncStatus::Modified, Some("timestamp".to_string()), side)
                            } else {
                                (SyncStatus::Synced, None, side)
                            }
                        } else {
                            let rem_prefix = if remote_base.is_empty() {
                                &profile.remote_path
                            } else {
                                remote_base
                            };
                            let remote_file_path =
                                format!("{}/{}", rem_prefix.trim_end_matches('/'), rel);
                            let norm_remote_path = normalize_remote_lookup_path(&remote_file_path);

                            let local_hash = local_hashes.get(&rel).cloned().or_else(|| {
                                let local_file_path = local_base.join(Path::new(&rel));
                                hash_local_file(&local_file_path)
                            });

                            let remote_hash = remote_hashes
                                .get(&remote_file_path)
                                .or_else(|| remote_hashes.get(&norm_remote_path))
                                .cloned()
                                .or_else(|| {
                                    if single_sftp_fallback_count < max_single_sftp_fallbacks {
                                        single_sftp_fallback_count += 1;
                                        tracing::warn!(
                                            "Batch hash miss for {}, streaming single file via SFTP ({}/{})",
                                            remote_file_path,
                                            single_sftp_fallback_count,
                                            if max_single_sftp_fallbacks == usize::MAX {
                                                "unlimited".to_string()
                                            } else {
                                                max_single_sftp_fallbacks.to_string()
                                            }
                                        );
                                        hash_remote_file(
                                            &conn,
                                            &remote_file_path,
                                            max_hash_bytes.min(10 * 1024 * 1024),
                                        )
                                    } else {
                                        if max_single_sftp_fallbacks > 0 {
                                            tracing::warn!(
                                                "Reached max SFTP stream hash limit ({}). Skipping slow SFTP stream hash for {}",
                                                max_single_sftp_fallbacks,
                                                remote_file_path
                                            );
                                        }
                                        None
                                    }
                                });

                            match (local_hash, remote_hash) {
                                (Some(lh), Some(rh)) => {
                                    if lh != rh {
                                        (SyncStatus::Modified, Some("checksum".to_string()), side)
                                    } else {
                                        (SyncStatus::Synced, None, side)
                                    }
                                }
                                _ => {
                                    if size_fallback == "size_only" {
                                        (SyncStatus::Synced, None, side)
                                    } else if !times_match {
                                        (SyncStatus::Modified, Some("timestamp".to_string()), side)
                                    } else {
                                        (SyncStatus::Synced, None, side)
                                    }
                                }
                            }
                        }
                    }
                };

                results.push(FileCompareResult {
                    relative_path: rel,
                    is_dir,
                    status,
                    local_size: Some(local_sz),
                    local_modified_at: local_mtime,
                    remote_size: Some(rem.size),
                    remote_modified_at: rem.mtime,
                    diff_reason,
                    newer_side,
                });
            }
            (Some(&(local_dir, local_sz, local_mtime)), None) => {
                if mode == CompareMode::Checksum && !local_dir {
                    let is_ext = is_extension_ignored(&rel, &ignored_ext_list);
                    let is_sz = local_sz > max_hash_bytes;
                    if (is_ext && ext_fallback == "skip") || (is_sz && size_fallback == "skip") {
                        continue;
                    }
                }
                results.push(FileCompareResult {
                    relative_path: rel,
                    is_dir: local_dir,
                    status: SyncStatus::LocalOnly,
                    local_size: Some(local_sz),
                    local_modified_at: local_mtime,
                    remote_size: None,
                    remote_modified_at: None,
                    diff_reason: None,
                    newer_side: Some("local".into()),
                });
            }
            (None, Some(rem)) => {
                if mode == CompareMode::Checksum && !rem.is_dir {
                    let is_ext = is_extension_ignored(&rel, &ignored_ext_list);
                    let is_sz = rem.size > max_hash_bytes;
                    if (is_ext && ext_fallback == "skip") || (is_sz && size_fallback == "skip") {
                        continue;
                    }
                }
                results.push(FileCompareResult {
                    relative_path: rel,
                    is_dir: rem.is_dir,
                    status: SyncStatus::RemoteOnly,
                    local_size: None,
                    local_modified_at: None,
                    remote_size: Some(rem.size),
                    remote_modified_at: rem.mtime,
                    diff_reason: None,
                    newer_side: Some("remote".into()),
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

#[allow(clippy::too_many_arguments)]
pub fn compare_single_file(
    profile: &SftpProfileRecord,
    local_base: &Path,
    relative_path: &str,
    compare_mode: Option<&str>,
    hash_max_size_mb: Option<u64>,
    hash_ignore_exts: Option<&str>,
    hash_fallback_mtime: Option<bool>,
    hash_max_size_fallback: Option<&str>,
    hash_ignore_exts_fallback: Option<&str>,
    respect_gitignore: Option<bool>,
) -> Result<Option<FileCompareResult>, SftpError> {
    let mode = CompareMode::from(compare_mode.unwrap_or("size_mtime"));
    let size_fallback = parse_fallback_mode(hash_max_size_fallback, hash_fallback_mtime);
    let ext_fallback = parse_fallback_mode(hash_ignore_exts_fallback, hash_fallback_mtime);
    let default_ignore_exts = "png, jpg, jpeg, gif, webp, ico, svg, mp4, mp3, zip, tar, gz, 7z, pdf, exe, bin, dmg, iso, woff, woff2";
    let exts_str = hash_ignore_exts.unwrap_or(default_ignore_exts);
    let ignored_ext_list: Vec<String> = exts_str
        .split([',', ';', ' ', '\n', '\r'])
        .map(|s| s.trim().trim_start_matches('.').to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    let max_hash_bytes = match hash_max_size_mb {
        Some(0) => u64::MAX,
        Some(mb) => mb.saturating_mul(1024 * 1024),
        None => 10 * 1024 * 1024,
    };

    let clean_rel = relative_path
        .replace('\\', "/")
        .trim_start_matches('/')
        .to_string();
    if clean_rel.is_empty() {
        return Ok(None);
    }

    let ignore_patterns: Vec<String> = profile
        .ignore_patterns
        .split([',', '\n', '\r'])
        .map(|pattern| pattern.trim().to_string())
        .filter(|pattern| !pattern.is_empty())
        .collect();
    let file_name = clean_rel.rsplit('/').next().unwrap_or("");
    if clean_rel.split('/').any(|part| part == ".git")
        || is_path_ignored(&clean_rel, file_name, &ignore_patterns)
    {
        return Ok(None);
    }
    let gitignore = GitignoreFilter::new(
        local_base,
        profile
            .respect_gitignore
            .or(respect_gitignore)
            .unwrap_or(true),
    )?;
    let local_full_path = local_base.join(Path::new(&clean_rel));
    if gitignore.is_ignored(&clean_rel, local_full_path.is_dir()) {
        return Ok(None);
    }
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

    if mode == CompareMode::Checksum && !is_dir {
        let is_ext = is_extension_ignored(&clean_rel, &ignored_ext_list);
        let is_sz =
            local_size.unwrap_or(0) > max_hash_bytes || remote_size.unwrap_or(0) > max_hash_bytes;
        if (is_ext && ext_fallback == "skip") || (is_sz && size_fallback == "skip") {
            return Ok(None);
        }
    }

    let (status, diff_reason, newer_side) = match (local_exists, remote_exists) {
        (true, true) => {
            if is_dir {
                (SyncStatus::Synced, None, None)
            } else {
                let size_differs = local_size.unwrap_or(0) != remote_size.unwrap_or(0);
                let (times_match, side) = compare_timestamps(local_mtime, remote_mtime);

                match mode {
                    CompareMode::SizeOnly => {
                        if size_differs {
                            (SyncStatus::Modified, Some("size".to_string()), side)
                        } else {
                            (SyncStatus::Synced, None, side)
                        }
                    }
                    CompareMode::SizeMtime => {
                        if size_differs {
                            (SyncStatus::Modified, Some("size".to_string()), side)
                        } else if !times_match {
                            (SyncStatus::Modified, Some("timestamp".to_string()), side)
                        } else {
                            (SyncStatus::Synced, None, side)
                        }
                    }
                    CompareMode::Checksum => {
                        if size_differs {
                            (SyncStatus::Modified, Some("size".to_string()), side)
                        } else if is_extension_ignored(&clean_rel, &ignored_ext_list)
                            || local_size.unwrap_or(0) > max_hash_bytes
                        {
                            let is_ext = is_extension_ignored(&clean_rel, &ignored_ext_list);
                            let is_sz = local_size.unwrap_or(0) > max_hash_bytes;
                            let active_fallback = if is_ext && ext_fallback == "size_only"
                                || is_sz && size_fallback == "size_only"
                            {
                                "size_only"
                            } else {
                                "size_mtime"
                            };

                            if active_fallback == "size_only" {
                                (SyncStatus::Synced, None, side)
                            } else if !times_match {
                                (SyncStatus::Modified, Some("timestamp".to_string()), side)
                            } else {
                                (SyncStatus::Synced, None, side)
                            }
                        } else {
                            let local_hash = hash_local_file(&local_full_path);
                            let remote_hash = hash_remote_file(
                                &conn,
                                &remote_target,
                                max_hash_bytes.min(10 * 1024 * 1024),
                            );
                            match (local_hash, remote_hash) {
                                (Some(lh), Some(rh)) => {
                                    if lh != rh {
                                        (SyncStatus::Modified, Some("checksum".to_string()), side)
                                    } else {
                                        (SyncStatus::Synced, None, side)
                                    }
                                }
                                _ => {
                                    if size_fallback == "size_only" {
                                        (SyncStatus::Synced, None, side)
                                    } else if !times_match {
                                        (SyncStatus::Modified, Some("timestamp".to_string()), side)
                                    } else {
                                        (SyncStatus::Synced, None, side)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        (true, false) => (SyncStatus::LocalOnly, None, Some("local".to_string())),
        (false, true) => (SyncStatus::RemoteOnly, None, Some("remote".to_string())),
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
        diff_reason,
        newer_side,
    }))
}

fn ensure_remote_parent_dirs_cached(
    sftp: &SftpSessionWrapper,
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
                let _ = sftp.mkdir(Path::new(&curr_str), 0o755);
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
    sftp: &SftpSessionWrapper,
    local_path: &Path,
    remote_path: &str,
    created_dirs: &mut std::collections::HashSet<String>,
    preserve_mtime: bool,
    mut on_progress: impl FnMut(u64, u64),
    is_cancelled: impl Fn() -> bool,
) -> Result<u64, SftpError> {
    if is_cancelled() {
        return Err(SftpError::Other("Transfer cancelled by user".to_string()));
    }
    let remote_target = Path::new(remote_path);
    ensure_remote_parent_dirs_cached(sftp, remote_target, created_dirs)?;

    let raw_file = std::fs::File::open(local_path).map_err(SftpError::Io)?;
    let total_size = raw_file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut local_file = BufReader::with_capacity(64 * 1024, raw_file);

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

    drop(remote_file);

    // Preserve local modified timestamp on remote target if enabled
    if preserve_mtime {
        if let Ok(meta) = local_path.metadata() {
            if let Ok(mtime) = meta.modified() {
                if let Ok(dur) = mtime.duration_since(std::time::UNIX_EPOCH) {
                    let secs = dur.as_secs();
                    let stat = RemoteStat {
                        size: None,
                        perm: None,
                        mtime: Some(secs),
                        is_dir: false,
                    };
                    if let Err(e) = sftp.setstat(remote_target, stat) {
                        tracing::debug!(
                            "Failed to preserve mtime on remote {}: {}",
                            remote_path,
                            e
                        );
                    }
                }
            }
        }
    }

    Ok(uploaded_bytes)
}

pub fn upload_file_with_progress(
    sftp: &SftpSessionWrapper,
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
        true,
        on_progress,
        || false,
    )
}

pub fn upload_file_with_sftp(
    sftp: &SftpSessionWrapper,
    local_path: &Path,
    remote_path: &str,
    created_dirs: &mut std::collections::HashSet<String>,
) -> Result<u64, SftpError> {
    upload_file_with_progress(sftp, local_path, remote_path, created_dirs, |_, _| {})
}

#[allow(clippy::too_many_arguments)]
pub fn upload_batch_cancel(
    profile: &SftpProfileRecord,
    local_root: &Path,
    remote_prefix: &str,
    relative_paths: &[String],
    preserve_mtime: bool,
    all_files: bool,
    mut on_progress: impl FnMut(&str, usize, usize, u32, u32, bool),
    is_cancelled: impl Fn() -> bool,
) -> Result<usize, SftpError> {
    let ignore_patterns: Vec<String> = profile
        .ignore_patterns
        .split([',', '\n', '\r'])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let mut files_to_upload = Vec::new();
    let mut empty_dirs_to_create = Vec::new();
    let mut seen_upload = std::collections::HashSet::new();
    let mut seen_dirs = std::collections::HashSet::new();

    if all_files {
        // Fast-path: When caller guarantees paths are known files (e.g. syncUp or compare selection),
        // directly inspect files locally and skip recursive directory walker entirely.
        for rel in relative_paths {
            if is_cancelled() {
                return Err(SftpError::Other("Transfer cancelled by user".to_string()));
            }
            let clean_rel = rel.replace('\\', "/").trim_start_matches('/').to_string();
            if clean_rel.is_empty() {
                continue;
            }
            let local_path = local_root.join(&clean_rel);
            if !local_path.exists() {
                return Err(SftpError::Other(format!(
                    "Local upload source does not exist: {}",
                    local_path.display()
                )));
            }

            if local_path.is_file() {
                let file_name = local_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("");
                let is_ignored = is_path_ignored(&clean_rel, file_name, &ignore_patterns);
                if !is_ignored && seen_upload.insert(clean_rel.clone()) {
                    files_to_upload.push(clean_rel);
                }
            }
        }
    } else {
        for rel in relative_paths {
            if is_cancelled() {
                return Err(SftpError::Other("Transfer cancelled by user".to_string()));
            }
            let clean_rel = rel.replace('\\', "/").trim_start_matches('/').to_string();
            if clean_rel.is_empty() {
                continue;
            }
            let local_path = local_root.join(&clean_rel);
            if !local_path.exists() {
                return Err(SftpError::Other(format!(
                    "Local upload source does not exist: {}",
                    local_path.display()
                )));
            }

            if local_path.is_file() {
                let file_name = local_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("");
                let is_ignored = is_path_ignored(&clean_rel, file_name, &ignore_patterns);
                if !is_ignored && seen_upload.insert(clean_rel.clone()) {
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
                        Err(error) => {
                            return Err(SftpError::Other(format!(
                                "Failed to list upload source: {error}"
                            )))
                        }
                    };
                    let path = entry.path();
                    if path == local_path {
                        continue;
                    }
                    let sub_rel = match path.strip_prefix(local_root) {
                        Ok(r) => r.to_string_lossy().replace('\\', "/"),
                        Err(error) => {
                            return Err(SftpError::Other(format!(
                                "Failed to list upload source: {error}"
                            )))
                        }
                    };
                    let file_name = entry.file_name().to_string_lossy();
                    if is_path_ignored(&sub_rel, &file_name, &ignore_patterns) {
                        continue;
                    }

                    if entry.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
                        has_files = true;
                        if seen_upload.insert(sub_rel.clone()) {
                            files_to_upload.push(sub_rel);
                        }
                    } else if entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false)
                        && seen_dirs.insert(sub_rel.clone())
                    {
                        empty_dirs_to_create.push(sub_rel);
                    }
                }

                if !has_files && seen_dirs.insert(clean_rel.clone()) {
                    empty_dirs_to_create.push(clean_rel);
                }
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
        ensure_remote_parent_dirs_cached(&conn.sftp, rem_target, &mut created_dirs)?;
        let rem_dir_clean = rem_dir.replace('\\', "/");
        if !created_dirs.contains(&rem_dir_clean) {
            if let Err(error) = conn.sftp.mkdir(rem_target, 0o755) {
                if !conn.sftp.stat(rem_target).is_ok_and(|stat| stat.is_dir()) {
                    return Err(error);
                }
            }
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
    let mut first_error = None;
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
            preserve_mtime,
            &mut on_byte_progress,
            &is_cancelled,
        ) {
            Ok(_) => {
                successful_count += 1;
                let overall_percent = (((idx + 1) as f64 / total as f64) * 100.0).round() as u32;
                if last_file_percent != 100 {
                    on_progress(clean_rel, idx + 1, total, 100, overall_percent, true);
                }
            }
            Err(e) => {
                if is_cancelled() {
                    return Err(e);
                }
                tracing::warn!("Failed to upload {}: {}", clean_rel, e);
                first_error.get_or_insert_with(|| format!("{}: {}", clean_rel, e));
                let overall_percent = (((idx + 1) as f64 / total as f64) * 100.0).round() as u32;
                on_progress(clean_rel, idx + 1, total, 100, overall_percent, false);
            }
        }
    }

    if let Some(error) = first_error {
        return Err(SftpError::Other(format!(
            "Transfer incomplete: {successful_count}/{total} files succeeded. {error}"
        )));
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
        true,
        false,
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
    sftp: &SftpSessionWrapper,
    remote_path: &str,
    local_path: &Path,
    preserve_mtime: bool,
    mut on_progress: impl FnMut(u64, u64),
    is_cancelled: impl Fn() -> bool,
) -> Result<u64, SftpError> {
    if is_cancelled() {
        return Err(SftpError::Other("Transfer cancelled by user".to_string()));
    }
    if sftp.stat(Path::new(remote_path))?.is_dir() {
        let plan = collect_download_tree(
            Path::new(remote_path),
            &mut |path| sftp.readdir(path),
            &is_cancelled,
        )?;
        std::fs::create_dir_all(local_path)?;
        for dir in &plan.directories {
            if is_cancelled() {
                return Err(SftpError::Other("Transfer cancelled by user".to_string()));
            }
            std::fs::create_dir_all(local_path.join(dir))?;
        }
        let total: u64 = plan.files.iter().map(|(_, size)| size).sum();
        let mut completed = 0;
        on_progress(0, total);
        for (relative, _) in plan.files {
            let remote_file = Path::new(remote_path)
                .join(&relative)
                .to_string_lossy()
                .replace('\\', "/");
            completed += download_single_file_with_progress_cancel(
                sftp,
                &remote_file,
                &local_path.join(relative),
                preserve_mtime,
                |current, _| on_progress(completed + current, total),
                &is_cancelled,
            )?;
        }
        on_progress(completed, total);
        return Ok(completed);
    }
    download_single_file_with_progress_cancel(
        sftp,
        remote_path,
        local_path,
        preserve_mtime,
        on_progress,
        is_cancelled,
    )
}

fn download_single_file_with_progress_cancel(
    sftp: &SftpSessionWrapper,
    remote_path: &str,
    local_path: &Path,
    preserve_mtime: bool,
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

    let remote_stat = remote_file.stat().ok();
    let total_size = remote_stat.as_ref().and_then(|st| st.size).unwrap_or(0);

    let raw_file = std::fs::File::create(local_path).map_err(SftpError::Io)?;
    let mut local_file = BufWriter::with_capacity(64 * 1024, raw_file);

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

    local_file.flush().map_err(SftpError::Io)?;
    drop(remote_file);
    // Preserve remote modified timestamp on local file if enabled
    if preserve_mtime {
        if let Some(stat) = remote_stat {
            if let Some(mtime_sec) = stat.mtime {
                let modified = std::time::UNIX_EPOCH + std::time::Duration::from_secs(mtime_sec);
                let _ = local_file
                    .get_ref()
                    .set_times(std::fs::FileTimes::new().set_modified(modified));
            }
        }
    }
    drop(local_file);

    Ok(downloaded_bytes)
}

pub fn download_file_with_progress(
    sftp: &SftpSessionWrapper,
    remote_path: &str,
    local_path: &Path,
    on_progress: impl FnMut(u64, u64),
) -> Result<u64, SftpError> {
    download_file_with_progress_cancel(sftp, remote_path, local_path, true, on_progress, || false)
}

pub fn download_file_with_sftp(
    sftp: &SftpSessionWrapper,
    remote_path: &str,
    local_path: &Path,
) -> Result<u64, SftpError> {
    download_file_with_progress(sftp, remote_path, local_path, |_, _| {})
}

#[derive(Default, Debug)]
struct DownloadTree {
    files: Vec<(String, u64)>,
    directories: Vec<String>,
}

fn collect_download_tree(
    remote_base: &Path,
    read_dir: &mut impl FnMut(&Path) -> Result<Vec<(PathBuf, RemoteStat)>, SftpError>,
    is_cancelled: &impl Fn() -> bool,
) -> Result<DownloadTree, SftpError> {
    let mut result = DownloadTree::default();
    let mut pending = vec![String::new()];
    while let Some(current_rel) = pending.pop() {
        if is_cancelled() {
            return Err(SftpError::Other("Transfer cancelled by user".to_string()));
        }
        let entries = read_dir(&remote_base.join(&current_rel))?;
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
                result.directories.push(rel.clone());
                pending.push(rel);
            } else {
                result.files.push((rel, stat.size.unwrap_or(0)));
            }
        }
    }
    Ok(result)
}

#[allow(clippy::too_many_arguments)]
pub fn download_batch_cancel(
    profile: &SftpProfileRecord,
    local_root: &Path,
    remote_prefix: &str,
    relative_paths: &[String],
    preserve_mtime: bool,
    all_files: bool,
    mut on_progress: impl FnMut(&str, usize, usize, u32, u32, bool),
    is_cancelled: impl Fn() -> bool,
) -> Result<usize, SftpError> {
    let conn = SftpConnection::connect(profile)?;
    let rem_prefix = remote_prefix.trim_end_matches('/');

    let mut files_to_download = Vec::with_capacity(relative_paths.len());
    let mut seen = std::collections::HashSet::with_capacity(relative_paths.len());
    let mut directories_to_create = std::collections::HashSet::new();

    if all_files {
        // Fast-path: When caller guarantees paths are files (e.g. syncDown or compare selection),
        // completely bypass sequential remote `sftp.stat()` network roundtrips.
        // This eliminates the long freeze on the first file when downloading many files.
        for rel in relative_paths {
            if is_cancelled() {
                return Err(SftpError::Other("Transfer cancelled by user".to_string()));
            }
            let clean_rel = rel.replace('\\', "/").trim_start_matches('/').to_string();
            if !clean_rel.is_empty() && seen.insert(clean_rel.clone()) {
                files_to_download.push(clean_rel);
            }
        }
    } else {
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
                    let tree = collect_download_tree(
                        rem_path,
                        &mut |path| conn.sftp.readdir(path),
                        &is_cancelled,
                    )?;
                    directories_to_create.insert(clean_rel.clone());
                    for sub in tree.directories {
                        directories_to_create.insert(format!("{}/{}", clean_rel, sub));
                    }
                    for (sub, _) in tree.files {
                        let combined_rel = format!("{}/{}", clean_rel, sub);
                        if seen.insert(combined_rel.clone()) {
                            files_to_download.push(combined_rel);
                        }
                    }
                } else if seen.insert(clean_rel.clone()) {
                    files_to_download.push(clean_rel);
                }
            } else if seen.insert(clean_rel.clone()) {
                files_to_download.push(clean_rel);
            }
        }
    }

    for relative in directories_to_create {
        if is_cancelled() {
            return Err(SftpError::Other("Transfer cancelled by user".to_string()));
        }
        std::fs::create_dir_all(local_root.join(relative))?;
    }
    let total = files_to_download.len();
    if total == 0 {
        return Ok(0);
    }

    // Emit initial progress (file 1, 0% file, 0% overall)
    on_progress(&files_to_download[0], 1, total, 0, 0, true);

    let mut successful_count = 0;
    let mut first_error = None;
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

        match download_single_file_with_progress_cancel(
            &conn.sftp,
            &rem_file,
            &local_file,
            preserve_mtime,
            &mut on_byte_progress,
            &is_cancelled,
        ) {
            Ok(_) => {
                successful_count += 1;
                let overall_percent = (((idx + 1) as f64 / total as f64) * 100.0).round() as u32;
                if last_file_percent != 100 {
                    on_progress(clean_rel, idx + 1, total, 100, overall_percent, true);
                }
            }
            Err(e) => {
                if is_cancelled() {
                    return Err(e);
                }
                tracing::warn!("Failed to download {}: {}", clean_rel, e);
                first_error.get_or_insert_with(|| format!("{}: {}", clean_rel, e));
                let overall_percent = (((idx + 1) as f64 / total as f64) * 100.0).round() as u32;
                on_progress(clean_rel, idx + 1, total, 100, overall_percent, false);
            }
        }
    }

    if let Some(error) = first_error {
        return Err(SftpError::Other(format!(
            "Transfer incomplete: {successful_count}/{total} files succeeded. {error}"
        )));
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
        true,
        false,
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

fn remove_remote_dir_recursive(sftp: &SftpSessionWrapper, dir: &Path) -> Result<(), SftpError> {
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
    conn.sftp.rename(src, dst).map_err(|e| {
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

#[cfg(test)]
mod download_tests {
    use super::*;
    use std::cell::Cell;

    fn stat(is_dir: bool, size: u64) -> RemoteStat {
        RemoteStat {
            size: Some(size),
            mtime: None,
            is_dir,
            perm: None,
        }
    }

    #[test]
    fn directory_download_keeps_nested_and_empty_folders() {
        let tree = collect_download_tree(
            Path::new("/root"),
            &mut |path| {
                Ok(
                    match path
                        .file_name()
                        .and_then(|name| name.to_str())
                        .unwrap_or("")
                    {
                        "root" => vec![
                            (PathBuf::from("nested"), stat(true, 0)),
                            (PathBuf::from("empty"), stat(true, 0)),
                            (PathBuf::from("root.txt"), stat(false, 10)),
                            (PathBuf::from("."), stat(true, 0)),
                            (PathBuf::from(".."), stat(true, 0)),
                        ],
                        "nested" => vec![
                            (PathBuf::from("file.txt"), stat(false, 20)),
                            (PathBuf::from("empty-child"), stat(true, 0)),
                        ],
                        _ => vec![],
                    },
                )
            },
            &|| false,
        )
        .unwrap();
        let mut directories = tree.directories;
        directories.sort();
        assert_eq!(directories, ["empty", "nested", "nested/empty-child"]);
        let mut files = tree.files;
        files.sort();
        assert_eq!(
            files,
            [
                ("nested/file.txt".to_string(), 20),
                ("root.txt".to_string(), 10)
            ]
        );
    }

    #[test]
    fn directory_download_does_not_hide_listing_errors() {
        let result = collect_download_tree(
            Path::new("/root"),
            &mut |_| Err(SftpError::Sftp("permission denied".to_string())),
            &|| false,
        );
        assert!(result.is_err());
    }

    #[test]
    fn directory_listing_honors_cancellation() {
        let calls = Cell::new(0);
        let result = collect_download_tree(
            Path::new("/root"),
            &mut |_| {
                calls.set(calls.get() + 1);
                Ok(vec![(PathBuf::from("nested"), stat(true, 0))])
            },
            &|| calls.get() > 0,
        );
        assert!(result.is_err());
        assert_eq!(calls.get(), 1);
    }

    #[test]
    fn empty_remote_directory_is_a_successful_empty_plan() {
        let tree =
            collect_download_tree(Path::new("/root"), &mut |_| Ok(vec![]), &|| false).unwrap();
        assert!(tree.files.is_empty());
        assert!(tree.directories.is_empty());
    }
}
