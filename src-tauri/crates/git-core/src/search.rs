use crate::GitResult;
use ignore::overrides::OverrideBuilder;
use ignore::{WalkBuilder, WalkState};
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchProjectInput {
    pub repo_path: String,
    pub query: String,
    #[serde(default)]
    pub is_regex: bool,
    #[serde(default)]
    pub match_case: bool,
    #[serde(default)]
    pub match_whole_word: bool,
    #[serde(default)]
    pub include_pattern: Option<String>,
    #[serde(default)]
    pub exclude_pattern: Option<String>,
    #[serde(default)]
    pub max_results: Option<usize>,
    #[serde(default)]
    pub target_directory: Option<String>,
    #[serde(default)]
    pub open_files_only: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchMatch {
    pub line_number: usize,
    pub line_content: String,
    pub match_start: usize,
    pub match_end: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchFileResult {
    pub path: String,
    pub matches: Vec<SearchMatch>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchProjectResult {
    pub files: Vec<SearchFileResult>,
    pub total_matches: usize,
    pub total_files: usize,
    pub truncated: bool,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplaceProjectInput {
    pub repo_path: String,
    pub query: String,
    pub replacement: String,
    #[serde(default)]
    pub is_regex: bool,
    #[serde(default)]
    pub match_case: bool,
    #[serde(default)]
    pub match_whole_word: bool,
    #[serde(default)]
    pub files: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplaceSingleMatchInput {
    pub repo_path: String,
    pub relative_path: String,
    pub line_number: usize,
    pub match_start: usize,
    pub match_end: usize,
    pub replacement: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplaceResult {
    pub files_modified: Vec<String>,
    pub total_replacements: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewReplaceInput {
    pub repo_path: String,
    pub relative_path: String,
    pub query: String,
    pub replacement: String,
    #[serde(default)]
    pub is_regex: bool,
    #[serde(default)]
    pub match_case: bool,
    #[serde(default)]
    pub match_whole_word: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewReplaceResult {
    pub path: String,
    pub original_content: String,
    pub modified_content: String,
    pub replacement_count: usize,
}

fn build_regex(
    query: &str,
    is_regex: bool,
    match_case: bool,
    match_whole_word: bool,
) -> Result<regex::Regex, regex::Error> {
    let pattern_str = if is_regex {
        if match_whole_word {
            format!(r"\b(?:{})\b", query)
        } else {
            query.to_string()
        }
    } else {
        let escaped = regex::escape(query);
        if match_whole_word {
            format!(r"\b(?:{})\b", escaped)
        } else {
            escaped
        }
    };

    RegexBuilder::new(&pattern_str)
        .case_insensitive(!match_case)
        .multi_line(false)
        .dot_matches_new_line(false)
        .build()
}

fn build_bytes_regex(
    query: &str,
    is_regex: bool,
    match_case: bool,
    match_whole_word: bool,
) -> Result<regex::bytes::Regex, regex::Error> {
    let pattern_str = if is_regex {
        if match_whole_word {
            format!(r"\b(?:{})\b", query)
        } else {
            query.to_string()
        }
    } else {
        let escaped = regex::escape(query);
        if match_whole_word {
            format!(r"\b(?:{})\b", escaped)
        } else {
            escaped
        }
    };

    regex::bytes::RegexBuilder::new(&pattern_str)
        .case_insensitive(!match_case)
        .multi_line(false)
        .dot_matches_new_line(false)
        .build()
}

fn is_binary_content(bytes: &[u8]) -> bool {
    let check_len = bytes.len().min(1024);
    bytes[..check_len].contains(&0)
}

const MAX_MATCHES_PER_FILE: usize = 100;
const MAX_SNIPPET_LINE_LEN: usize = 350;

fn extract_matches_from_bytes(
    raw_bytes: &[u8],
    bytes_re: &regex::bytes::Regex,
    str_re: &regex::Regex,
    max_matches_remaining: usize,
) -> (Vec<SearchMatch>, usize) {
    let mut file_matches = Vec::new();
    let file_limit = MAX_MATCHES_PER_FILE.min(max_matches_remaining);

    for (line_idx, line_bytes) in raw_bytes.split(|&b| b == b'\n').enumerate() {
        let line_num = line_idx + 1;
        let clean_line = if line_bytes.ends_with(b"\r") {
            &line_bytes[..line_bytes.len() - 1]
        } else {
            line_bytes
        };

        // Ultra fast check on raw byte slice before allocating String
        if bytes_re.is_match(clean_line) {
            let line_str = match std::str::from_utf8(clean_line) {
                Ok(s) => s.to_string(),
                Err(_) => String::from_utf8_lossy(clean_line).into_owned(),
            };

            for m in str_re.find_iter(&line_str) {
                let char_start = line_str[..m.start()].chars().count();
                let match_char_len = m.as_str().chars().count();
                let char_end = char_start + match_char_len;

                // Smart truncation if line is extremely long (minified JS, data blob)
                let (snippet, adj_start, adj_end) =
                    if line_str.chars().count() > MAX_SNIPPET_LINE_LEN {
                        let chars: Vec<char> = line_str.chars().collect();
                        let total = chars.len();
                        let lead = 60.min(char_start);
                        let start_idx = char_start - lead;
                        let end_idx = (char_end + 120).min(total);
                        let sub: String = chars[start_idx..end_idx].iter().collect();
                        let prefix = if start_idx > 0 { "…" } else { "" };
                        let suffix = if end_idx < total { "…" } else { "" };
                        let snippet = format!("{}{}{}", prefix, sub, suffix);
                        let offset = prefix.chars().count() + lead;
                        (snippet, offset, offset + match_char_len)
                    } else {
                        (line_str.clone(), char_start, char_end)
                    };

                file_matches.push(SearchMatch {
                    line_number: line_num,
                    line_content: snippet,
                    match_start: adj_start,
                    match_end: adj_end,
                });

                if file_matches.len() >= file_limit {
                    let count = file_matches.len();
                    return (file_matches, count);
                }
            }
        }
    }

    let count = file_matches.len();
    (file_matches, count)
}

fn normalize_relative_path(path: &Path, root: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let s = rel.to_string_lossy();
    if s.is_empty() {
        return None;
    }
    Some(if s.contains('\\') {
        s.replace('\\', "/")
    } else {
        s.into_owned()
    })
}

pub fn search_in_project(input: SearchProjectInput) -> GitResult<SearchProjectResult> {
    let start_time = Instant::now();
    let root = Path::new(&input.repo_path);
    if !root.exists() || !root.is_dir() {
        return Ok(SearchProjectResult {
            files: Vec::new(),
            total_matches: 0,
            total_files: 0,
            truncated: false,
            duration_ms: start_time.elapsed().as_millis() as u64,
        });
    }

    if input.query.is_empty() {
        return Ok(SearchProjectResult {
            files: Vec::new(),
            total_matches: 0,
            total_files: 0,
            truncated: false,
            duration_ms: start_time.elapsed().as_millis() as u64,
        });
    }

    let str_re = match build_regex(
        &input.query,
        input.is_regex,
        input.match_case,
        input.match_whole_word,
    ) {
        Ok(r) => Arc::new(r),
        Err(e) => {
            return Err(crate::GitError::Generic(format!(
                "Invalid search pattern: {}",
                e
            )));
        }
    };

    let bytes_re = match build_bytes_regex(
        &input.query,
        input.is_regex,
        input.match_case,
        input.match_whole_word,
    ) {
        Ok(r) => Arc::new(r),
        Err(e) => {
            return Err(crate::GitError::Generic(format!(
                "Invalid search pattern: {}",
                e
            )));
        }
    };

    let max_matches = input.max_results.unwrap_or(3000);

    // Fast path: if open_files_only is specified (IntelliJ "Open Files" scope)
    if let Some(ref open_files) = input.open_files_only {
        if !open_files.is_empty() {
            let mut results = Vec::new();
            let mut total_matches = 0;
            let mut truncated = false;

            for rel_path in open_files {
                let full_path = root.join(rel_path.replace('/', std::path::MAIN_SEPARATOR_STR));
                if !full_path.exists() || !full_path.is_file() {
                    continue;
                }

                let raw_bytes = match std::fs::read(&full_path) {
                    Ok(b) => b,
                    Err(_) => continue,
                };

                if is_binary_content(&raw_bytes) {
                    continue;
                }

                if !bytes_re.is_match(&raw_bytes) {
                    continue;
                }

                let remaining = max_matches.saturating_sub(total_matches);
                let (file_matches, count) =
                    extract_matches_from_bytes(&raw_bytes, &bytes_re, &str_re, remaining);

                if !file_matches.is_empty() {
                    results.push(SearchFileResult {
                        path: rel_path.clone(),
                        matches: file_matches,
                    });
                    total_matches += count;
                }

                if total_matches >= max_matches {
                    truncated = true;
                    break;
                }
            }

            let total_files = results.len();
            return Ok(SearchProjectResult {
                files: results,
                total_matches,
                total_files,
                truncated,
                duration_ms: start_time.elapsed().as_millis() as u64,
            });
        }
    }

    // Determine root directory to search
    let search_dir = if let Some(ref target_dir) = input.target_directory {
        let trimmed = target_dir
            .trim()
            .replace('/', std::path::MAIN_SEPARATOR_STR);
        if !trimmed.is_empty() {
            root.join(trimmed)
        } else {
            root.to_path_buf()
        }
    } else {
        root.to_path_buf()
    };

    if !search_dir.exists() {
        return Ok(SearchProjectResult {
            files: Vec::new(),
            total_matches: 0,
            total_files: 0,
            truncated: false,
            duration_ms: start_time.elapsed().as_millis() as u64,
        });
    }

    let mut override_builder = OverrideBuilder::new(&search_dir);
    // Exclude version control and heavy build directories
    let _ = override_builder.add("!**/.git/**");
    let _ = override_builder.add("!**/.svn/**");
    let _ = override_builder.add("!**/.hg/**");

    // Default heavy folder exclusions (VS Code standard search.exclude)
    let explicit_include = input
        .include_pattern
        .as_deref()
        .map(|s| s.to_lowercase())
        .unwrap_or_default();

    if !explicit_include.contains("node_modules") {
        let _ = override_builder.add("!**/node_modules/**");
    }
    if !explicit_include.contains("target") {
        let _ = override_builder.add("!**/target/**");
    }
    if !explicit_include.contains("dist") {
        let _ = override_builder.add("!**/dist/**");
    }
    if !explicit_include.contains("build") {
        let _ = override_builder.add("!**/build/**");
    }
    if !explicit_include.contains(".next") {
        let _ = override_builder.add("!**/.next/**");
    }
    let _ = override_builder.add("!**/.turbo/**");
    let _ = override_builder.add("!**/.cache/**");
    let _ = override_builder.add("!**/.idea/**");
    let _ = override_builder.add("!**/.vscode/**");
    let _ = override_builder.add("!**/coverage/**");
    let _ = override_builder.add("!**/.nuxt/**");
    let _ = override_builder.add("!**/.output/**");

    // Add include patterns
    if let Some(ref inc) = input.include_pattern {
        for pattern in inc.split([',', ';', ' ']) {
            let p = pattern.trim();
            if !p.is_empty() {
                let glob = if !p.starts_with('*') && !p.contains('/') && !p.starts_with('.') {
                    format!("**/{}", p)
                } else {
                    p.to_string()
                };
                let _ = override_builder.add(&glob);
            }
        }
    }

    // Add exclude patterns
    if let Some(ref exc) = input.exclude_pattern {
        for pattern in exc.split([',', ';', ' ']) {
            let p = pattern.trim();
            if !p.is_empty() {
                let glob = if p.starts_with('!') {
                    p.to_string()
                } else if !p.starts_with('*') && !p.contains('/') && !p.starts_with('.') {
                    format!("!**/{}", p)
                } else {
                    format!("!{}", p)
                };
                let _ = override_builder.add(&glob);
            }
        }
    }

    let num_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(8)
        .min(16);

    let mut walker_builder = WalkBuilder::new(&search_dir);
    walker_builder
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .threads(num_threads);

    if let Ok(overrides) = override_builder.build() {
        walker_builder.overrides(overrides);
    }

    let shared_results = Arc::new(Mutex::new(Vec::with_capacity(512)));
    let shared_matches_count = Arc::new(AtomicUsize::new(0));
    let is_truncated = Arc::new(AtomicBool::new(false));
    let root_path_buf = root.to_path_buf();

    let parallel_walker = walker_builder.build_parallel();

    parallel_walker.run(|| {
        let str_re = Arc::clone(&str_re);
        let bytes_re = Arc::clone(&bytes_re);
        let results = Arc::clone(&shared_results);
        let matches_count = Arc::clone(&shared_matches_count);
        let truncated = Arc::clone(&is_truncated);
        let root = root_path_buf.clone();

        Box::new(move |entry_res| {
            if truncated.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }

            let entry = match entry_res {
                Ok(e) => e,
                Err(_) => return WalkState::Continue,
            };

            let file_type = match entry.file_type() {
                Some(ft) => ft,
                None => return WalkState::Continue,
            };

            if !file_type.is_file() {
                return WalkState::Continue;
            }

            let path = entry.path();
            // Skip files larger than 4MB
            if let Ok(metadata) = entry.metadata() {
                if metadata.len() > 4 * 1024 * 1024 {
                    return WalkState::Continue;
                }
            }

            let raw_bytes = match std::fs::read(path) {
                Ok(b) => b,
                Err(_) => return WalkState::Continue,
            };

            if is_binary_content(&raw_bytes) {
                return WalkState::Continue;
            }

            // Ultra-fast filter: check raw byte slice directly without UTF-8 string decoding
            if !bytes_re.is_match(&raw_bytes) {
                return WalkState::Continue;
            }

            let rel_path = match normalize_relative_path(path, &root) {
                Some(p) => p,
                None => return WalkState::Continue,
            };

            let cur_total = matches_count.load(Ordering::Relaxed);
            if cur_total >= max_matches {
                truncated.store(true, Ordering::Relaxed);
                return WalkState::Quit;
            }

            let remaining = max_matches.saturating_sub(cur_total);
            let (file_matches, count) =
                extract_matches_from_bytes(&raw_bytes, &bytes_re, &str_re, remaining);

            if !file_matches.is_empty() {
                if let Ok(mut lock) = results.lock() {
                    lock.push(SearchFileResult {
                        path: rel_path,
                        matches: file_matches,
                    });
                }

                let new_count = matches_count.fetch_add(count, Ordering::Relaxed) + count;
                if new_count >= max_matches {
                    truncated.store(true, Ordering::Relaxed);
                    return WalkState::Quit;
                }
            }

            WalkState::Continue
        })
    });

    let mut final_results = match Arc::try_unwrap(shared_results) {
        Ok(mutex) => mutex.into_inner().unwrap_or_default(),
        Err(arc) => arc.lock().map(|g| g.clone()).unwrap_or_default(),
    };

    final_results.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    let total_matches = shared_matches_count.load(Ordering::Relaxed);
    let truncated = is_truncated.load(Ordering::Relaxed);
    let total_files = final_results.len();

    Ok(SearchProjectResult {
        files: final_results,
        total_matches,
        total_files,
        truncated,
        duration_ms: start_time.elapsed().as_millis() as u64,
    })
}

pub fn replace_in_project(input: ReplaceProjectInput) -> GitResult<ReplaceResult> {
    let root = Path::new(&input.repo_path);
    if !root.exists() || !root.is_dir() {
        return Ok(ReplaceResult {
            files_modified: Vec::new(),
            total_replacements: 0,
        });
    }

    if input.query.is_empty() {
        return Ok(ReplaceResult {
            files_modified: Vec::new(),
            total_replacements: 0,
        });
    }

    let re = match build_regex(
        &input.query,
        input.is_regex,
        input.match_case,
        input.match_whole_word,
    ) {
        Ok(r) => r,
        Err(e) => {
            return Err(crate::GitError::Generic(format!(
                "Invalid replace pattern: {}",
                e
            )));
        }
    };

    let target_files: Vec<PathBuf> = if let Some(files) = input.files {
        files
            .into_iter()
            .map(|f| root.join(f.replace('/', std::path::MAIN_SEPARATOR_STR)))
            .filter(|p| p.is_file())
            .collect()
    } else {
        let search_res = search_in_project(SearchProjectInput {
            repo_path: input.repo_path.clone(),
            query: input.query.clone(),
            is_regex: input.is_regex,
            match_case: input.match_case,
            match_whole_word: input.match_whole_word,
            include_pattern: None,
            exclude_pattern: None,
            max_results: Some(10000),
            target_directory: None,
            open_files_only: None,
        })?;

        search_res
            .files
            .into_iter()
            .map(|f| root.join(f.path.replace('/', std::path::MAIN_SEPARATOR_STR)))
            .collect()
    };

    let mut files_modified = Vec::new();
    let mut total_replacements = 0;

    for file_path in target_files {
        let content = match std::fs::read_to_string(&file_path) {
            Ok(c) => c,
            Err(_) => continue,
        };

        let count = re.find_iter(&content).count();
        if count == 0 {
            continue;
        }

        let new_content = re.replace_all(&content, input.replacement.as_str());
        if new_content != content {
            if let Err(e) = std::fs::write(&file_path, new_content.as_bytes()) {
                return Err(crate::GitError::Generic(format!(
                    "Failed to write replaced file {:?}: {}",
                    file_path, e
                )));
            }

            if let Some(rel) = normalize_relative_path(&file_path, root) {
                files_modified.push(rel);
            }
            total_replacements += count;
        }
    }

    Ok(ReplaceResult {
        files_modified,
        total_replacements,
    })
}

pub fn replace_single_match(input: ReplaceSingleMatchInput) -> GitResult<bool> {
    let root = Path::new(&input.repo_path);
    let full_path = root.join(
        input
            .relative_path
            .replace('/', std::path::MAIN_SEPARATOR_STR),
    );
    if !full_path.exists() || !full_path.is_file() {
        return Err(crate::GitError::Generic(format!(
            "Target file not found: {:?}",
            full_path
        )));
    }

    let content = std::fs::read_to_string(&full_path)
        .map_err(|e| crate::GitError::Generic(format!("Failed to read file: {}", e)))?;

    let mut lines: Vec<String> = content.split('\n').map(|s| s.to_string()).collect();
    if input.line_number == 0 || input.line_number > lines.len() {
        return Err(crate::GitError::Generic(
            "Line number out of range".to_string(),
        ));
    }

    let line_idx = input.line_number - 1;
    let target_line = &lines[line_idx];

    let chars: Vec<char> = target_line.chars().collect();
    if input.match_start > chars.len()
        || input.match_end > chars.len()
        || input.match_start > input.match_end
    {
        return Err(crate::GitError::Generic(
            "Match offsets out of range".to_string(),
        ));
    }

    let prefix: String = chars[..input.match_start].iter().collect();
    let suffix: String = chars[input.match_end..].iter().collect();
    let new_line = format!("{}{}{}", prefix, input.replacement, suffix);

    lines[line_idx] = new_line;
    let new_content = lines.join("\n");

    std::fs::write(&full_path, new_content.as_bytes())
        .map_err(|e| crate::GitError::Generic(format!("Failed to write file: {}", e)))?;

    Ok(true)
}

pub fn preview_replace_file(input: PreviewReplaceInput) -> GitResult<PreviewReplaceResult> {
    let root = Path::new(&input.repo_path);
    let full_path = root.join(
        input
            .relative_path
            .replace('/', std::path::MAIN_SEPARATOR_STR),
    );
    if !full_path.exists() || !full_path.is_file() {
        return Err(crate::GitError::Generic(format!(
            "File not found: {:?}",
            full_path
        )));
    }

    let original_content = std::fs::read_to_string(&full_path)
        .map_err(|e| crate::GitError::Generic(format!("Failed to read file: {}", e)))?;

    if input.query.is_empty() {
        return Ok(PreviewReplaceResult {
            path: input.relative_path,
            original_content: original_content.clone(),
            modified_content: original_content,
            replacement_count: 0,
        });
    }

    let re = match build_regex(
        &input.query,
        input.is_regex,
        input.match_case,
        input.match_whole_word,
    ) {
        Ok(r) => r,
        Err(e) => {
            return Err(crate::GitError::Generic(format!("Invalid pattern: {}", e)));
        }
    };

    let count = re.find_iter(&original_content).count();
    let modified_content = re
        .replace_all(&original_content, input.replacement.as_str())
        .into_owned();

    Ok(PreviewReplaceResult {
        path: input.relative_path,
        original_content,
        modified_content,
        replacement_count: count,
    })
}
