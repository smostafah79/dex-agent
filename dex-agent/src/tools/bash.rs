use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, Result};
use tokio::process::Command;
use tokio::time::timeout;

use crate::tools::fs::{resolve_path, truncate_utf8_bytes};

const MAX_BASH_OUTPUT_BYTES: usize = 16 * 1024;
const MAX_ALLOWED_TIMEOUT_SECS: u64 = 600;

/// Result returned by `run_bash`.
pub struct BashOutput {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

impl BashOutput {
    pub fn format_for_model(&self) -> String {
        let mut out = String::new();
        if self.timed_out {
            out.push_str("status: timed_out\n");
        } else {
            let code_label = self
                .exit_code
                .map(|c| c.to_string())
                .unwrap_or_else(|| "terminated_by_signal".to_string());
            out.push_str(&format!("exit_code: {code_label}\n"));
        }

        if !self.stdout.is_empty() {
            out.push_str("--- stdout ---\n");
            out.push_str(&self.stdout);
            if !self.stdout.ends_with('\n') {
                out.push('\n');
            }
        }
        if !self.stderr.is_empty() {
            out.push_str("--- stderr ---\n");
            out.push_str(&self.stderr);
            if !self.stderr.ends_with('\n') {
                out.push('\n');
            }
        }
        if self.stdout.is_empty() && self.stderr.is_empty() && !self.timed_out {
            out.push_str("(no output)\n");
        }

        let (capped, was_capped) = truncate_utf8_bytes(&out, MAX_BASH_OUTPUT_BYTES);
        if was_capped {
            format!(
                "{capped}\n... [combined bash output truncated at {} bytes]",
                MAX_BASH_OUTPUT_BYTES
            )
        } else {
            capped
        }
    }
}

/// Execute a command via `/bin/bash -c` inside `workdir` (or an optional override).
pub async fn run_bash(
    default_workdir: &Path,
    command: &str,
    override_workdir: Option<&str>,
    timeout_secs: u64,
) -> Result<BashOutput> {
    let cwd = match override_workdir {
        Some(dir) if !dir.trim().is_empty() => resolve_path(default_workdir, dir),
        _ => default_workdir.to_path_buf(),
    };

    let bounded_timeout = Duration::from_secs(timeout_secs.clamp(1, MAX_ALLOWED_TIMEOUT_SECS));

    let mut cmd = Command::new("/bin/bash");
    cmd.arg("-c")
        .arg(command)
        .current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let child = cmd
        .spawn()
        .with_context(|| format!("Failed to spawn /bin/bash in '{}'", cwd.display()))?;

    match timeout(bounded_timeout, child.wait_with_output()).await {
        Ok(Ok(output)) => {
            let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
            let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
            Ok(BashOutput {
                exit_code: output.status.code(),
                stdout,
                stderr,
                timed_out: false,
            })
        }
        Ok(Err(err)) => Err(err).context("Error waiting for bash process"),
        Err(_) => Ok(BashOutput {
            exit_code: None,
            stdout: String::new(),
            stderr: format!(
                "Command exceeded timeout of {}s and was terminated.",
                bounded_timeout.as_secs()
            ),
            timed_out: true,
        }),
    }
}
