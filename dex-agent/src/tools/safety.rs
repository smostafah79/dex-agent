use std::fmt;
use std::io::{self, Write};
use std::str::FromStr;

use clap::ValueEnum;
use colored::Colorize;
use regex::Regex;

/// Tool execution safety mode controlled via `--mode` or `/mode`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, ValueEnum)]
pub enum SafetyMode {
    /// Auto-approve read-only tools; prompt [y/N] before write_file, edit_file, or run_bash.
    #[default]
    Ask,
    /// Auto-approve read and file-write/edit tools; prompt [y/N] only before run_bash.
    AutoEdit,
    /// Auto-approve all tools except catastrophic shell commands in the hardcoded denylist.
    Auto,
}

impl fmt::Display for SafetyMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SafetyMode::Ask => write!(f, "ask"),
            SafetyMode::AutoEdit => write!(f, "auto-edit"),
            SafetyMode::Auto => write!(f, "auto"),
        }
    }
}

impl FromStr for SafetyMode {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "ask" => Ok(SafetyMode::Ask),
            "auto-edit" | "auto_edit" | "autoedit" => Ok(SafetyMode::AutoEdit),
            "auto" => Ok(SafetyMode::Auto),
            other => Err(format!(
                "Invalid mode '{other}'. Expected one of: ask, auto-edit, auto"
            )),
        }
    }
}

/// Risk classification of a tool invocation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolRisk {
    ReadOnly,
    FileModify,
    ShellExec,
}

/// Decision returned by `check_approval`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApprovalOutcome {
    Approved,
    Denied(String),
}

/// Classify a tool by its name.
pub fn tool_risk(tool_name: &str) -> ToolRisk {
    match tool_name {
        "read_file" | "list_dir" | "search_files" => ToolRisk::ReadOnly,
        "write_file" | "edit_file" => ToolRisk::FileModify,
        "run_bash" => ToolRisk::ShellExec,
        _ => ToolRisk::ShellExec,
    }
}

/// Hardcoded catastrophic shell pattern check applied in ALL safety modes (including `auto`).
pub fn check_catastrophic_bash(command: &str) -> Option<&'static str> {
    let normalized = command.trim();

    let patterns: &[(&str, &'static str)] = &[
        // rm -rf / or /* or ~ (with safe boundary so /tmp/foo is allowed)
        (
            r"(?i)\brm\s+(-[a-z]*[rf][a-z]*\s+){1,3}(/\s*$|/\s*[;&|]|/\*|~/?\s*$|~/?\s*[;&|]|/boot\b|/etc\b|/usr\b|/bin\b|/lib\b|/sbin\b|/var\s*$|/home\s*$)",
            "Recursive/forced deletion targeting root or critical system directory",
        ),
        // rm -rf --no-preserve-root
        (
            r"(?i)\brm\b.*--no-preserve-root",
            "Deletion command using --no-preserve-root",
        ),
        // mkfs.* formatting block devices
        (
            r"(?i)\bmkfs(\.[a-z0-9]+)?\b",
            "Filesystem formatting command (mkfs)",
        ),
        // Raw block device overwrite with dd
        (
            r"(?i)\bdd\b.*\bof=/dev/(sd[a-z]|nvme\d+n\d+|vd[a-z]|hd[a-z]|mmcblk\d+)",
            "Raw disk write via dd targeting a block device",
        ),
        // Direct redirection to raw block device
        (
            r">\s*/dev/(sd[a-z]|nvme\d+n\d+|vd[a-z]|hd[a-z])",
            "Direct write redirection to a raw block device",
        ),
        // Classic Bash fork bomb
        (
            r":\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:",
            "Detected fork bomb pattern",
        ),
        // Recursive 777 on root
        (
            r"(?i)\bchmod\s+-R\s+777\s+/(\s|$|;|&|\|)",
            "Recursive world-writable permission change on root filesystem",
        ),
        // Recursive chown on root
        (
            r"(?i)\bchown\s+-R\s+\S+\s+/(\s|$|;|&|\|)",
            "Recursive ownership change on root filesystem",
        ),
        // Immediate host shutdown/reboot
        (
            r"(?i)(^|[;&|\s])(shutdown|poweroff|halt|reboot)\b",
            "Host shutdown or reboot command",
        ),
    ];

    for (pat, reason) in patterns {
        if let Ok(re) = Regex::new(pat) {
            if re.is_match(normalized) {
                return Some(reason);
            }
        }
    }

    None
}

/// Evaluate whether a tool call should proceed, be blocked, or prompt the user interactively.
pub fn authorize_tool_call(
    mode: SafetyMode,
    tool_name: &str,
    preview_details: &str,
    raw_bash_command: Option<&str>,
) -> ApprovalOutcome {
    // Hard denylist applies even under `auto`.
    if let Some(cmd) = raw_bash_command {
        if let Some(reason) = check_catastrophic_bash(cmd) {
            eprintln!(
                "{} Blocked dangerous command: {}\n  {}",
                "✖".red().bold(),
                reason.red(),
                cmd.dimmed()
            );
            return ApprovalOutcome::Denied(format!(
                "Blocked by safety denylist: {reason}. Refuse to run destructive system commands."
            ));
        }
    }

    let risk = tool_risk(tool_name);
    let needs_prompt = match (mode, risk) {
        (_, ToolRisk::ReadOnly) => false,
        (SafetyMode::Ask, ToolRisk::FileModify | ToolRisk::ShellExec) => true,
        (SafetyMode::AutoEdit, ToolRisk::FileModify) => false,
        (SafetyMode::AutoEdit, ToolRisk::ShellExec) => true,
        (SafetyMode::Auto, ToolRisk::FileModify | ToolRisk::ShellExec) => false,
    };

    if !needs_prompt {
        return ApprovalOutcome::Approved;
    }

    println!();
    println!(
        "{} Tool approval required: {} (mode: {})",
        "?".yellow().bold(),
        tool_name.cyan().bold(),
        mode
    );
    println!("{}", preview_details);
    print!("Approve execution? [y/N]: ");
    let _ = io::stdout().flush();

    let mut input = String::new();
    match io::stdin().read_line(&mut input) {
        Ok(0) => ApprovalOutcome::Denied("User closed stdin (default deny).".to_string()),
        Ok(_) => {
            let answer = input.trim().to_ascii_lowercase();
            if answer == "y" || answer == "yes" {
                ApprovalOutcome::Approved
            } else {
                ApprovalOutcome::Denied("User declined this action.".to_string())
            }
        }
        Err(err) => ApprovalOutcome::Denied(format!("Failed to read approval input: {err}")),
    }
}

/// Build a readable inline preview for `edit_file` confirmations.
pub fn format_edit_preview(path: &str, old_text: &str, new_text: &str) -> String {
    let mut out = String::new();
    out.push_str(&format!("  File: {}\n", path.bold()));
    out.push_str(&format!("  {}\n", "--- remove ---".red()));
    for line in old_text.lines().take(25) {
        out.push_str(&format!("  {} {}\n", "-".red(), line.red()));
    }
    if old_text.lines().count() > 25 {
        out.push_str("  ... (truncated)\n");
    }
    out.push_str(&format!("  {}\n", "+++ insert +++".green()));
    for line in new_text.lines().take(25) {
        out.push_str(&format!("  {} {}\n", "+".green(), line.green()));
    }
    if new_text.lines().count() > 25 {
        out.push_str("  ... (truncated)\n");
    }
    out
}

/// Build a readable inline preview for `write_file` confirmations.
pub fn format_write_preview(path: &str, content: &str, exists: bool) -> String {
    let verb = if exists { "overwrite" } else { "create" };
    let line_count = content.lines().count();
    let byte_count = content.len();
    let mut out = format!(
        "  Action: {} {} ({} lines, {} bytes)\n",
        verb.bold(),
        path.bold(),
        line_count,
        byte_count
    );
    for line in content.lines().take(12) {
        out.push_str(&format!("  | {line}\n"));
    }
    if line_count > 12 {
        out.push_str(&format!("  | ... ({} more lines)\n", line_count - 12));
    }
    out
}
