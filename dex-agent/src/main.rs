mod agent;
mod config;
mod providers;
mod router;
mod tools;
mod types;

use std::env;
use std::fs;
use std::path::PathBuf;
use std::str::FromStr;

use anyhow::{Context, Result};
use clap::Parser;
use colored::Colorize;
use rustyline::error::ReadlineError;
use rustyline::DefaultEditor;

use crate::agent::Agent;
use crate::config::default_config_path;
use crate::router::FailoverRouter;
use crate::tools::safety::SafetyMode;

/// dex-agent: Lightweight Debian Linux CLI AI agent with seamless multi-provider failover.
#[derive(Debug, Parser)]
#[command(name = "dex-agent", version, about)]
struct Cli {
    /// Path to config.toml (defaults to ~/.config/dex-agent/config.toml)
    #[arg(short, long)]
    config: Option<PathBuf>,

    /// Tool execution safety mode: ask, auto-edit, or auto
    #[arg(short, long, value_enum, default_value_t = SafetyMode::Ask)]
    mode: SafetyMode,

    /// Working directory for file and bash tools
    #[arg(short, long)]
    workdir: Option<PathBuf>,

    /// Override maximum ReAct tool-calling steps per turn
    #[arg(long)]
    max_steps: Option<usize>,

    /// Optional one-shot prompt (runs once and exits)
    #[arg(short, long)]
    prompt: Option<String>,
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();

    let config_path = match cli.config {
        Some(p) => p,
        None => default_config_path()?,
    };

    let workdir = match cli.workdir {
        Some(p) => fs::canonicalize(&p)
            .with_context(|| format!("Invalid --workdir '{}'", p.display()))?,
        None => env::current_dir().context("Failed to determine current directory")?,
    };

    let router = FailoverRouter::from_config_path(config_path.clone())?;
    let mut agent = Agent::new(router, workdir.clone(), cli.mode, cli.max_steps);

    // One-shot non-interactive mode: `dex-agent -p "..."`
    if let Some(prompt) = cli.prompt {
        agent.run_turn(&prompt).await?;
        return Ok(());
    }

    print_banner(&agent);

    let mut editor = DefaultEditor::new().context("Failed to initialize terminal editor")?;
    let history_path = history_file_path();
    if let Some(ref hp) = history_path {
        let _ = editor.load_history(hp);
    }

    loop {
        let prompt_label = format!("dex [{}]> ", agent.safety_mode);
        match editor.readline(&prompt_label) {
            Ok(line) => {
                let input = line.trim();
                if input.is_empty() {
                    continue;
                }
                let _ = editor.add_history_entry(input);

                if input.starts_with('/') {
                    let should_exit = handle_slash_command(input, &mut agent);
                    if should_exit {
                        break;
                    }
                    continue;
                }

                if let Err(err) = agent.run_turn(input).await {
                    eprintln!("{} {}", "✖".red().bold(), err);
                }
            }
            Err(ReadlineError::Interrupted) => {
                eprintln!("{}", "^C (use /exit or Ctrl+D to quit)".dimmed());
                continue;
            }
            Err(ReadlineError::Eof) => {
                println!("{}", "Goodbye.".dimmed());
                break;
            }
            Err(err) => {
                eprintln!("{} Input error: {}", "✖".red().bold(), err);
                break;
            }
        }
    }

    if let Some(ref hp) = history_path {
        if let Some(parent) = hp.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = editor.save_history(hp);
    }

    Ok(())
}

fn history_file_path() -> Option<PathBuf> {
    dirs::data_local_dir().map(|d| d.join("dex-agent").join("history.txt"))
}

fn print_banner(agent: &Agent) {
    let rows = agent.router.status_rows();
    let ready_count = rows.iter().filter(|r| r.enabled && r.cooldown_remaining_secs == 0).count();
    let total_count = rows.len();

    println!(
        "{} {} — Debian Linux CLI AI Agent",
        "dex-agent".cyan().bold(),
        env!("CARGO_PKG_VERSION").dimmed()
    );
    println!(
        "  config: {}  |  mode: {}  |  providers: {}/{} ready",
        agent.router.config_path().display(),
        agent.safety_mode.to_string().bold(),
        ready_count,
        total_count
    );
    println!("  workdir: {}", agent.workdir.display());
    println!("  Type /help for slash commands, /exit or Ctrl+D to quit.\n");
}

/// Handle interactive slash commands. Returns `true` when the REPL should exit.
fn handle_slash_command(input: &str, agent: &mut Agent) -> bool {
    let mut parts = input.split_whitespace();
    let cmd = parts.next().unwrap_or("");
    let arg = parts.next();

    match cmd {
        "/exit" | "/quit" => {
            println!("{}", "Goodbye.".dimmed());
            return true;
        }
        "/help" => {
            println!("\n{}", "Slash Commands:".bold());
            println!("  {:<28} Show provider status, priority, cooldown & stats", "/status");
            println!("  {:<28} Pin/prioritize a specific provider", "/switch <provider_name>");
            println!("  {:<28} Change safety mode on the fly", "/mode <ask|auto-edit|auto>");
            println!("  {:<28} Hot-reload config.toml (keeps chat history)", "/reload");
            println!("  {:<28} Reset conversation history", "/clear");
            println!("  {:<28} Show this help message", "/help");
            println!("  {:<28} Exit dex-agent\n", "/exit");
        }
        "/status" => {
            print_status_table(agent);
        }
        "/switch" => {
            let Some(name) = arg else {
                eprintln!("Usage: /switch <provider_name> (run /status to view names)");
                return false;
            };
            match agent.router.switch_provider(name) {
                Ok(()) => println!("{} Pinned active priority to [{}].", "✓".green(), name.bold()),
                Err(err) => eprintln!("{} {}", "✖".red(), err),
            }
        }
        "/mode" => {
            let Some(mode_str) = arg else {
                println!(
                    "Current mode: {} (usage: /mode <ask|auto-edit|auto>)",
                    agent.safety_mode.to_string().bold()
                );
                return false;
            };
            match SafetyMode::from_str(mode_str) {
                Ok(new_mode) => {
                    agent.set_mode(new_mode);
                    println!("{} Safety mode set to '{}'.", "✓".green(), new_mode.to_string().bold());
                }
                Err(err) => eprintln!("{} {}", "✖".red(), err),
            }
        }
        "/reload" => match agent.router.reload() {
            Ok(active_count) => println!(
                "{} Reloaded '{}' ({} active providers, {} messages kept).",
                "✓".green(),
                agent.router.config_path().display(),
                active_count,
                agent.history_len()
            ),
            Err(err) => eprintln!("{} {}", "✖".red(), err),
        },
        "/clear" => {
            agent.clear_history();
            println!("{} Conversation history cleared.", "✓".green());
        }
        other => {
            eprintln!("Unknown command '{other}'. Type /help for available commands.");
        }
    }

    false
}

fn print_status_table(agent: &Agent) {
    let rows = agent.router.status_rows();
    println!();
    println!(
        "  {:<18} {:<6} {:<24} {:<14} {:>5} {:>5}",
        "PROVIDER".bold(),
        "PRIO".bold(),
        "MODEL".bold(),
        "STATUS".bold(),
        "OK".bold(),
        "ERR".bold()
    );
    println!("  {}", "-".repeat(78).dimmed());

    for row in rows {
        let name_display = if row.pinned {
            format!("* {}", row.name)
        } else {
            row.name.clone()
        };

        let status_cell = if !row.enabled {
            format!("{:<14}", "DISABLED").dimmed().to_string()
        } else if row.cooldown_remaining_secs > 0 {
            format!("{:<14}", format!("COOLDOWN {}s", row.cooldown_remaining_secs))
                .yellow()
                .to_string()
        } else {
            format!("{:<14}", "READY").green().to_string()
        };

        println!(
            "  {:<18} {:<6} {:<24} {} {:>5} {:>5}",
            name_display,
            row.priority,
            row.model,
            status_cell,
            row.requests_ok,
            row.failures
        );

        if let Some(err) = row.last_error {
            println!("    {} {}", "last error:".dimmed(), err.dimmed());
        }
    }
    println!();
}
