use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use regex::{Regex, RegexBuilder};
use walkdir::WalkDir;

const MAX_READ_BYTES: usize = 32 * 1024;
const MAX_SEARCH_MATCHES: usize = 100;
const MAX_LIST_ENTRIES: usize = 400;
const IGNORED_DIRS: &[&str] = &[".git", "target", "node_modules", "__pycache__", ".venv", ".cache"];

/// Resolve a relative path against `workdir`, leaving absolute paths intact.
pub fn resolve_path(workdir: &Path, input: &str) -> PathBuf {
    let p = Path::new(input);
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        workdir.join(p)
    }
}

/// Returns true if a directory name should be skipped during recursive traversal.
fn is_ignored_name(name: &str) -> bool {
    IGNORED_DIRS.iter().any(|&ignored| ignored == name)
}

/// Safely truncate a UTF-8 string to at most `max_bytes` without splitting a character.
pub fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> (String, bool) {
    if s.len() <= max_bytes {
        return (s.to_string(), false);
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    (s[..end].to_string(), true)
}

/// `read_file`: Read a file with optional 1-indexed `start_line` and `end_line`.
pub fn read_file(
    workdir: &Path,
    path_str: &str,
    start_line: Option<usize>,
    end_line: Option<usize>,
) -> Result<String> {
    let path = resolve_path(workdir, path_str);
    let bytes = fs::read(&path)
        .with_context(|| format!("Failed to read file '{}'", path.display()))?;

    if is_probably_binary(&bytes) {
        bail!("Refusing to display binary file '{}'", path.display());
    }

    let content = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = content.lines().collect();
    let total = lines.len();

    if total == 0 {
        return Ok(format!("{} (empty file, 0 lines)", path.display()));
    }

    let start = start_line.unwrap_or(1).max(1);
    let end = end_line.unwrap_or(total).min(total);

    if start > total {
        bail!(
            "start_line ({start}) exceeds total line count ({total}) in '{}'",
            path.display()
        );
    }
    if end < start {
        bail!("end_line ({end}) must be >= start_line ({start})");
    }

    let mut out = format!("{} (lines {}-{} of {}):\n", path.display(), start, end, total);
    for idx in (start - 1)..end {
        out.push_str(&format!("{:>5} | {}\n", idx + 1, lines[idx]));
    }

    let (truncated, was_truncated) = truncate_utf8_bytes(&out, MAX_READ_BYTES);
    if was_truncated {
        Ok(format!(
            "{truncated}\n... [output truncated at {} bytes; pass start_line/end_line to inspect further]",
            MAX_READ_BYTES
        ))
    } else {
        Ok(truncated)
    }
}

/// `write_file`: Create or overwrite a file, auto-creating missing parent directories.
pub fn write_file(workdir: &Path, path_str: &str, content: &str) -> Result<String> {
    let path = resolve_path(workdir, path_str);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent).with_context(|| {
                format!("Failed to create parent directory '{}'", parent.display())
            })?;
        }
    }

    let existed = path.exists();
    fs::write(&path, content)
        .with_context(|| format!("Failed to write file '{}'", path.display()))?;

    let verb = if existed { "Updated" } else { "Created" };
    Ok(format!(
        "{verb} '{}' ({} lines, {} bytes).",
        path.display(),
        content.lines().count(),
        content.len()
    ))
}

/// `edit_file`: Exact search-and-replace block edit.
/// Fails safely if `old_text` is empty, missing, or matches multiple locations ambiguously.
pub fn edit_file(
    workdir: &Path,
    path_str: &str,
    old_text: &str,
    new_text: &str,
) -> Result<String> {
    if old_text.is_empty() {
        bail!("old_text must not be empty");
    }

    let path = resolve_path(workdir, path_str);
    let original = fs::read_to_string(&path)
        .with_context(|| format!("Failed to read file '{}' for editing", path.display()))?;

    let match_indices: Vec<usize> = original.match_indices(old_text).map(|(i, _)| i).collect();

    match match_indices.len() {
        0 => bail!(
            "old_text was not found in '{}'. Verify exact whitespace/indentation using read_file first.",
            path.display()
        ),
        1 => {
            let start_byte = match_indices[0];
            let line_num = original[..start_byte].lines().count() + 1;
            let updated = original.replacen(old_text, new_text, 1);
            fs::write(&path, &updated)
                .with_context(|| format!("Failed to write edited file '{}'", path.display()))?;
            Ok(format!(
                "Edited '{}' at line {} (replaced {} byte(s) with {} byte(s)).",
                path.display(),
                line_num,
                old_text.len(),
                new_text.len()
            ))
        }
        n => {
            let sample_lines: Vec<String> = match_indices
                .iter()
                .take(8)
                .map(|&b| (original[..b].lines().count() + 1).to_string())
                .collect();
            bail!(
                "Ambiguous edit in '{}': old_text matched {n} times (around lines: {}). Provide more surrounding context so it matches exactly once.",
                path.display(),
                sample_lines.join(", ")
            )
        }
    }
}

/// `list_dir`: Render a clean directory tree with configurable depth.
pub fn list_dir(workdir: &Path, path_str: Option<&str>, max_depth: Option<usize>) -> Result<String> {
    let root = match path_str {
        Some(p) if !p.trim().is_empty() => resolve_path(workdir, p),
        _ => workdir.to_path_buf(),
    };

    if !root.exists() {
        bail!("Directory '{}' does not exist", root.display());
    }
    if !root.is_dir() {
        bail!("'{}' is not a directory", root.display());
    }

    let depth_limit = max_depth.unwrap_or(3).clamp(1, 8);
    let mut lines = vec![format!("{}/", root.display())];
    let mut count = 0usize;
    let mut truncated = false;

    let walker = WalkDir::new(&root)
        .min_depth(1)
        .max_depth(depth_limit)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|entry| {
            let name = entry.file_name().to_string_lossy();
            !(entry.file_type().is_dir() && is_ignored_name(&name))
        });

    for entry in walker.flatten() {
        if count >= MAX_LIST_ENTRIES {
            truncated = true;
            break;
        }
        let depth = entry.depth();
        let indent = "  ".repeat(depth);
        let name = entry.file_name().to_string_lossy();
        if entry.file_type().is_dir() {
            lines.push(format!("{indent}{name}/"));
        } else {
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            lines.push(format!("{indent}{name} ({size}B)"));
        }
        count += 1;
    }

    if truncated {
        lines.push(format!("... [truncated at {MAX_LIST_ENTRIES} entries]"));
    }

    Ok(lines.join("\n"))
}

/// `search_files`: Recursive regex or literal text search across non-binary files.
pub fn search_files(
    workdir: &Path,
    pattern: &str,
    path_str: Option<&str>,
    case_sensitive: bool,
    is_regex: bool,
) -> Result<String> {
    if pattern.is_empty() {
        bail!("Search pattern must not be empty");
    }

    let root = match path_str {
        Some(p) if !p.trim().is_empty() => resolve_path(workdir, p),
        _ => workdir.to_path_buf(),
    };

    if !root.exists() {
        bail!("Search path '{}' does not exist", root.display());
    }

    let re: Regex = if is_regex {
        RegexBuilder::new(pattern)
            .case_insensitive(!case_sensitive)
            .build()
            .with_context(|| format!("Invalid regex pattern: '{pattern}'"))?
    } else {
        RegexBuilder::new(&regex::escape(pattern))
            .case_insensitive(!case_sensitive)
            .build()
            .with_context(|| format!("Failed to compile literal search pattern: '{pattern}'"))?
    };

    let mut matches: Vec<String> = Vec::new();
    let mut hit_limit = false;

    let walker = WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            let name = entry.file_name().to_string_lossy();
            !(entry.file_type().is_dir() && is_ignored_name(&name))
        });

    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        // Skip oversized files (> 2MB) to stay snappy.
        if let Ok(meta) = entry.metadata() {
            if meta.len() > 2 * 1024 * 1024 {
                continue;
            }
        }
        let Ok(bytes) = fs::read(entry.path()) else {
            continue;
        };
        if is_probably_binary(&bytes) {
            continue;
        }
        let content = String::from_utf8_lossy(&bytes);
        let display_path = entry
            .path()
            .strip_prefix(workdir)
            .unwrap_or_else(|_| entry.path())
            .display()
            .to_string();

        for (idx, line) in content.lines().enumerate() {
            if re.is_match(line) {
                let preview = if line.chars().count() > 220 {
                    let s: String = line.chars().take(220).collect();
                    format!("{s}...")
                } else {
                    line.to_string()
                };
                matches.push(format!("{}:{}: {}", display_path, idx + 1, preview));
                if matches.len() >= MAX_SEARCH_MATCHES {
                    hit_limit = true;
                    break;
                }
            }
        }
        if hit_limit {
            break;
        }
    }

    if matches.is_empty() {
        return Ok(format!(
            "No matches found for '{}' under '{}'.",
            pattern,
            root.display()
        ));
    }

    let mut result = matches.join("\n");
    if hit_limit {
        result.push_str(&format!(
            "\n... [capped at {MAX_SEARCH_MATCHES} matches; refine your pattern or path]"
        ));
    }
    Ok(result)
}

/// Detect binary files by inspecting the first 8KB for null bytes.
fn is_probably_binary(bytes: &[u8]) -> bool {
    let sample_len = bytes.len().min(8192);
    bytes[..sample_len].contains(&0)
}
