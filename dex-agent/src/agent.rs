use std::path::{Path, PathBuf};

use anyhow::Result;
use colored::Colorize;

use crate::router::FailoverRouter;
use crate::tools::safety::SafetyMode;
use crate::tools::{execute_tool_call, tool_definitions};
use crate::types::{Message, ToolCall, ToolDefinition};

/// Build the system prompt injected at the start of every conversation.
pub fn build_system_prompt(workdir: &Path, safety_mode: SafetyMode) -> String {
    format!(
        "You are dex-agent, a concise, senior systems and coding AI agent running directly on a Debian Linux terminal.\n\
         \n\
         Environment:\n\
         - Operating System: Debian-based Linux (shell: /bin/bash)\n\
         - Working Directory: {}\n\
         - Active Safety Mode: {}\n\
         \n\
         Working Principles:\n\
         1. Inspect before editing: use list_dir, search_files, and read_file to understand existing files.\n\
         2. Prefer safe, targeted block edits with edit_file rather than full file rewrites via write_file.\n\
         3. Never run destructive system commands (such as recursive deletes of system paths, disk formatting, or raw device writes).\n\
         4. Verify your changes when appropriate (e.g., running builds, tests, syntax checks, or systemctl/status queries via run_bash).\n\
         5. If a tool returns Denied or an Error, adapt gracefully and inform the user clearly instead of retrying blindly.\n\
         6. Respond in the exact same language the user writes in (for example, Persian if the user writes in Persian, English if in English).",
        workdir.display(),
        safety_mode
    )
}

/// Stateful ReAct conversation controller backed by `FailoverRouter`.
pub struct Agent {
    pub router: FailoverRouter,
    pub workdir: PathBuf,
    pub safety_mode: SafetyMode,
    pub max_steps_override: Option<usize>,
    tools: Vec<ToolDefinition>,
    history: Vec<Message>,
}

impl Agent {
    pub fn new(
        router: FailoverRouter,
        workdir: PathBuf,
        safety_mode: SafetyMode,
        max_steps_override: Option<usize>,
    ) -> Self {
        let system_prompt = build_system_prompt(&workdir, safety_mode);
        Self {
            router,
            workdir,
            safety_mode,
            max_steps_override,
            tools: tool_definitions(),
            history: vec![Message::system(system_prompt)],
        }
    }

    pub fn set_mode(&mut self, mode: SafetyMode) {
        self.safety_mode = mode;
        let updated_prompt = build_system_prompt(&self.workdir, self.safety_mode);
        if let Some(first) = self.history.first_mut() {
            if first.role == crate::types::Role::System {
                first.content = Some(updated_prompt);
                return;
            }
        }
        self.history.insert(0, Message::system(updated_prompt));
    }

    pub fn clear_history(&mut self) {
        let system_prompt = build_system_prompt(&self.workdir, self.safety_mode);
        self.history = vec![Message::system(system_prompt)];
    }

    pub fn history_len(&self) -> usize {
        self.history.len().saturating_sub(1)
    }

    fn effective_max_steps(&self) -> usize {
        self.max_steps_override
            .unwrap_or(self.router.settings.max_steps)
            .max(1)
    }

    /// Run a full multi-step ReAct turn for one user prompt.
    pub async fn run_turn(&mut self, user_input: &str) -> Result<Option<String>> {
        self.history.push(Message::user(user_input));
        let max_steps = self.effective_max_steps();

        for step in 1..=max_steps {
            let response = self.router.chat(&self.history, &self.tools).await?;

            // Print intermediate reasoning/progress text if present alongside tool calls.
            if let Some(text) = &response.text {
                if !text.trim().is_empty() {
                    if response.tool_calls.is_empty() {
                        println!("\n{}", text);
                    } else {
                        println!("\n{}", text.dimmed());
                    }
                }
            }

            let tool_calls = response.tool_calls.clone();
            let final_text = response.text.clone();
            let usage_str = response.usage.as_ref().and_then(|u| {
                u.total_tokens.map(|total| format!("{total} tokens"))
            });

            self.history
                .push(Message::assistant(final_text.clone(), tool_calls.clone()));

            if tool_calls.is_empty() {
                if let Some(tok) = usage_str {
                    eprintln!(
                        "{}",
                        format!(
                            "  [{}/{} · {}]",
                            response.provider_name, response.model, tok
                        )
                        .dimmed()
                    );
                } else {
                    eprintln!(
                        "{}",
                        format!("  [{}/{}]", response.provider_name, response.model).dimmed()
                    );
                }
                return Ok(final_text);
            }

            let bash_timeout = self.router.settings.bash_timeout_seconds;

            for call in &tool_calls {
                print_tool_invocation(step, max_steps, call);
                let result_text = execute_tool_call(
                    call,
                    &self.workdir,
                    self.safety_mode,
                    bash_timeout,
                )
                .await;

                print_tool_result_summary(call, &result_text);

                self.history.push(Message::tool_result(
                    call.id.clone(),
                    call.name.clone(),
                    result_text,
                ));
            }
        }

        eprintln!(
            "{} Reached max steps ({}) for this turn without a final response.",
            "⚠".yellow(),
            max_steps
        );
        Ok(None)
    }
}

fn print_tool_invocation(step: usize, max_steps: usize, call: &ToolCall) {
    let summary = match call.name.as_str() {
        "read_file" | "write_file" | "edit_file" => call
            .arguments
            .get("path")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        "list_dir" => call
            .arguments
            .get("path")
            .and_then(|v| v.as_str())
            .unwrap_or(".")
            .to_string(),
        "search_files" => call
            .arguments
            .get("pattern")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        "run_bash" => {
            let cmd = call
                .arguments
                .get("command")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if cmd.chars().count() > 72 {
                let s: String = cmd.chars().take(72).collect();
                format!("{s}...")
            } else {
                cmd.to_string()
            }
        }
        _ => String::new(),
    };

    eprintln!(
        "{} [{}/{}] {} {}",
        "→".cyan(),
        step,
        max_steps,
        call.name.bold(),
        summary.dimmed()
    );
}

fn print_tool_result_summary(call: &ToolCall, output: &str) {
    let first_line = output.lines().next().unwrap_or("");
    if output.starts_with("Denied:") {
        eprintln!("  {} {}", "denied:".yellow(), first_line.dimmed());
    } else if output.starts_with("Error") {
        eprintln!("  {} {}", "error:".red(), first_line.dimmed());
    } else if call.name == "run_bash" {
        eprintln!("  {}", first_line.dimmed());
    } else {
        let lines = output.lines().count();
        eprintln!("  {}", format!("ok ({lines} lines)").dimmed());
    }
}
