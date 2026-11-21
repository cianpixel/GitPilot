use crate::commands::{CommandError, CommandResult};
use clipboard_rs::{Clipboard, ClipboardContext};
use std::path::Path;

fn decode_percent(s: &str) -> String {
    let mut result = Vec::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    result.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        result.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&result).to_string()
}

fn clean_path_candidate(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() {
        return None;
    }

    let decoded = if let Some(stripped) = trimmed.strip_prefix("file:///") {
        decode_percent(stripped)
    } else if let Some(stripped) = trimmed.strip_prefix("file://") {
        decode_percent(stripped)
    } else {
        trimmed.to_string()
    };

    let normalized = decoded.replace('/', "\\");
    let p = Path::new(&normalized);
    if p.exists() {
        return Some(p.to_string_lossy().to_string());
    }

    let p_orig = Path::new(&decoded);
    if p_orig.exists() {
        return Some(decoded);
    }

    None
}

#[tauri::command]
pub fn clipboard_set_files(paths: Vec<String>) -> CommandResult<()> {
    let ctx = ClipboardContext::new().map_err(|e| CommandError::Internal(e.to_string()))?;
    ctx.set_files(paths)
        .map_err(|e| CommandError::Internal(e.to_string()))?;
    Ok(())
}

#[tauri::command]
pub fn clipboard_get_files() -> CommandResult<Vec<String>> {
    let mut files = Vec::new();

    // 1. Try reading OS file list (CF_HDROP), retrying a few times in case
    // Windows Explorer or another app briefly locked the clipboard.
    for _ in 0..5 {
        if let Ok(ctx) = ClipboardContext::new() {
            if let Ok(f) = ctx.get_files() {
                if !f.is_empty() {
                    files = f;
                    break;
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }

    // 2. Validate and clean file candidates from OS file list
    let mut cleaned_files = Vec::new();
    for f in &files {
        if let Some(cleaned) = clean_path_candidate(f) {
            cleaned_files.push(cleaned);
        } else if Path::new(f).exists() {
            cleaned_files.push(f.clone());
        }
    }

    if !cleaned_files.is_empty() {
        return Ok(cleaned_files);
    }

    // 3. Fallback: If no files in CF_HDROP, check if clipboard text contains
    // file paths (e.g. Windows "Copy as path", copied file paths from terminal or editor).
    for _ in 0..3 {
        if let Ok(ctx) = ClipboardContext::new() {
            if let Ok(text) = ctx.get_text() {
                for line in text.lines() {
                    if let Some(cleaned) = clean_path_candidate(line) {
                        if !cleaned_files.contains(&cleaned) {
                            cleaned_files.push(cleaned);
                        }
                    }
                }
                if !cleaned_files.is_empty() {
                    return Ok(cleaned_files);
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }

    Ok(cleaned_files)
}

#[tauri::command]
pub fn clipboard_has_files() -> CommandResult<bool> {
    match clipboard_get_files() {
        Ok(files) => Ok(!files.is_empty()),
        Err(_) => Ok(false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_decode_percent() {
        assert_eq!(decode_percent("Hello%20World"), "Hello World");
        assert_eq!(
            decode_percent("C:/My%20Folder/file.txt"),
            "C:/My Folder/file.txt"
        );
    }

    #[test]
    fn test_clean_path_candidate() {
        assert!(clean_path_candidate("").is_none());
        assert!(clean_path_candidate("\"   \"").is_none());
    }
}
