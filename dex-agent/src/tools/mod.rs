pub mod bash;
pub mod fs;
pub mod safety;

use std::path::Path;

use serde_json::{json, Value};

use crate::tools::safety::{
    authorize_tool_call, format_edit_preview, format_write_preview, ApprovalOutcome, SafetyMode,
};
use crate::types::{ToolCall, ToolDefinition};

/// Return the JSON Schema tool definitions exposed to every LLM provider.
pub fn tool_definitions() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "read_file".to_string(),
            description: "Read a UTF-8 text file with line numbers. Use start_line/end_line (1-indexed inclusive) for large files.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Relative or absolute path to the file."
                    },
                    "start_line": {
                        "type": "integer",
                        "description": "Optional 1-indexed start line."
                    },
                    "end_line": {
                        "type": "integer",
                        "description": "Optional 1-indexed inclusive end line."
                    }
                },
                "required": ["path"]
            }),
        },
        ToolDefinition {
            name: "write_file".to_string(),
            description: "Create a new file or overwrite an existing file. Missing parent directories are created automatically. Prefer edit_file for small changes to existing files.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Relative or absolute path to write."
                    },
                    "content": {
                        "type": "string",
                        "description": "Complete file contents."
                    }
                },
                "required": ["path", "content"]
            }),
        },
        ToolDefinition {
            name: "edit_file".to_string(),
            description: "Perform an exact search-and-replace edit in an existing file. Fails safely if old_text is not found or matches more than once.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Path to the file to edit."
                    },
                    "old_text": {
                        "type": "string",
                        "description": "Exact existing text block to replace (must match uniquely)."
                    },
                    "new_text": {
                        "type": "string",
                        "description": "Replacement text block."
                    }
                },
                "required": ["path", "old_text", "new_text"]
            }),
        },
        ToolDefinition {
            name: "list_dir".to_string(),
            description: "List directory tree entries up to a configurable depth. Automatically skips .git, target, node_modules, __pycache__, and .venv.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Optional directory path (defaults to current working directory)."
                    },
                    "depth": {
                        "type": "integer",
                        "description": "Traversal depth between 1 and 8 (default: 3)."
                    }
                }
            }),
        },
        ToolDefinition {
            name: "search_files".to_string(),
            description: "Recursively search non-binary files for a regex or literal text pattern, skipping ignored directories.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "pattern": {
                        "type": "string",
                        "description": "Text or regex pattern to match."
                    },
                    "path": {
                        "type": "string",
                        "description": "Optional root directory to search (defaults to working directory)."
                    },
                    "regex": {
                        "type": "boolean",
                        "description": "Treat pattern as a regular expression (default: true)."
                    },
                    "case_sensitive": {
                        "type": "boolean",
                        "description": "Match case strictly (default: false)."
                    }
                },
                "required": ["pattern"]
            }),
        },
        ToolDefinition {
            name: "run_bash".to_string(),
            description: "Execute a command on Debian Linux using /bin/bash -c. Captures stdout, stderr, and exit code with timeout and output truncation.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "command": {
                        "type": "string",
                        "description": "Shell command line to run."
                    },
                    "workdir": {
                        "type": "string",
                        "description": "Optional working directory override."
                    },
                    "timeout_seconds": {
                        "type": "integer",
                        "description": "Optional timeout override in seconds (1-600)."
                    }
                },
                "required": ["command"]
            }),
        },
    ]
}

/// Dispatch a canonical `ToolCall` through the safety gate and execute it.
/// Errors are returned as readable strings so the model can recover gracefully.
pub async fn execute_tool_call(
    call: &ToolCall,
    workdir: &Path,
    safety_mode: SafetyMode,
    default_bash_timeout_secs: u64,
) -> String {
    let args = &call.arguments;

    match call.name.as_str() {
        "read_file" => {
            let Some(path) = get_str(args, "path") else {
                return "Error: missing required string argument 'path'.".to_string();
            };
            let start = get_usize(args, "start_line");
            let end = get_usize(args, "end_line");
            match fs::read_file(workdir, path, start, end) {
                Ok(out) => out,
                Err(err) => format!("Error reading file: {err}"),
            }
        }

        "list_dir" => {
            let path = get_str(args, "path");
            let depth = get_usize(args, "depth");
            match fs::list_dir(workdir, path, depth) {
                Ok(out) => out,
                Err(err) => format!("Error listing directory: {err}"),
            }
        }

        "search_files" => {
            let Some(pattern) = get_str(args, "pattern") else {
                return "Error: missing required string argument 'pattern'.".to_string();
            };
            let path = get_str(args, "path");
            let is_regex = get_bool(args, "regex").unwrap_or(true);
            let case_sensitive = get_bool(args, "case_sensitive").unwrap_or(false);
            match fs::search_files(workdir, pattern, path, case_sensitive, is_regex) {
                Ok(out) => out,
                Err(err) => format!("Error searching files: {err}"),
            }
        }

        "write_file" => {
            let Some(path) = get_str(args, "path") else {
                return "Error: missing required string argument 'path'.".to_string();
            };
            let Some(content) = get_str(args, "content") else {
                return "Error: missing required string argument 'content'.".to_string();
            };
            let resolved = fs::resolve_path(workdir, path);
            let preview = format_write_preview(&resolved.display().to_string(), content, resolved.exists());
            if let ApprovalOutcome::Denied(reason) =
                authorize_tool_call(safety_mode, "write_file", &preview, None)
            {
                return format!("Denied: {reason}");
            }
            match fs::write_file(workdir, path, content) {
                Ok(out) => out,
                Err(err) => format!("Error writing file: {err}"),
            }
        }

        "edit_file" => {
            let Some(path) = get_str(args, "path") else {
                return "Error: missing required string argument 'path'.".to_string();
            };
            let Some(old_text) = get_str(args, "old_text") else {
                return "Error: missing required string argument 'old_text'.".to_string();
            };
            let Some(new_text) = get_str(args, "new_text") else {
                return "Error: missing required string argument 'new_text'.".to_string();
            };
            let resolved = fs::resolve_path(workdir, path);
            let preview = format_edit_preview(&resolved.display().to_string(), old_text, new_text);
            if let ApprovalOutcome::Denied(reason) =
                authorize_tool_call(safety_mode, "edit_file", &preview, None)
            {
                return format!("Denied: {reason}");
            }
            match fs::edit_file(workdir, path, old_text, new_text) {
                Ok(out) => out,
                Err(err) => format!("Error editing file: {err}"),
            }
        }

        "run_bash" => {
            let Some(command) = get_str(args, "command") else {
                return "Error: missing required string argument 'command'.".to_string();
            };
            let override_dir = get_str(args, "workdir");
            let timeout_secs = get_u64(args, "timeout_seconds").unwrap_or(default_bash_timeout_secs);
            let dir_label = override_dir.unwrap_or_else(|| workdir.to_str().unwrap_or("."));
            let preview = format!("  CWD: {dir_label}\n  CMD: {command}");
            if let ApprovalOutcome::Denied(reason) =
                authorize_tool_call(safety_mode, "run_bash", &preview, Some(command))
            {
                return format!("Denied: {reason}");
            }
            match bash::run_bash(workdir, command, override_dir, timeout_secs).await {
                Ok(output) => output.format_for_model(),
                Err(err) => format!("Error running bash command: {err}"),
            }
        }

        other => format!("Error: unknown tool '{other}'."),
    }
}

fn get_str<'a>(val: &'a Value, key: &str) -> Option<&'a str> {
    val.get(key).and_then(Value::as_str)
}

fn get_u64(val: &Value, key: &str) -> Option<u64> {
    val.get(key).and_then(Value::as_u64)
}

fn get_usize(val: &Value, key: &str) -> Option<usize> {
    val.get(key)
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok())
}

fn get_bool(val: &Value, key: &str) -> Option<bool> {
    val.get(key).and_then(Value::as_bool)
}
