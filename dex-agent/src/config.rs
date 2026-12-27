use std::collections::HashSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

pub const DEFAULT_COOLDOWN_SECS: u64 = 60;
pub const DEFAULT_MAX_STEPS: usize = 25;
pub const DEFAULT_BASH_TIMEOUT_SECS: u64 = 60;
pub const DEFAULT_REQUEST_TIMEOUT_SECS: u64 = 90;
pub const DEFAULT_MAX_COOLDOWN_WAIT_SECS: u64 = 30;

/// Top-level TOML configuration file structure.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default)]
    pub agent: AgentSettings,
    #[serde(default)]
    pub providers: Vec<ProviderEntry>,
}

/// Global agent loop and timeout settings.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSettings {
    #[serde(default = "default_max_steps")]
    pub max_steps: usize,
    #[serde(default = "default_bash_timeout")]
    pub bash_timeout_seconds: u64,
    #[serde(default = "default_request_timeout")]
    pub request_timeout_seconds: u64,
    #[serde(default = "default_max_cooldown_wait")]
    pub max_cooldown_wait_seconds: u64,
}

impl Default for AgentSettings {
    fn default() -> Self {
        Self {
            max_steps: DEFAULT_MAX_STEPS,
            bash_timeout_seconds: DEFAULT_BASH_TIMEOUT_SECS,
            request_timeout_seconds: DEFAULT_REQUEST_TIMEOUT_SECS,
            max_cooldown_wait_seconds: DEFAULT_MAX_COOLDOWN_WAIT_SECS,
        }
    }
}

fn default_max_steps() -> usize {
    DEFAULT_MAX_STEPS
}
fn default_bash_timeout() -> u64 {
    DEFAULT_BASH_TIMEOUT_SECS
}
fn default_request_timeout() -> u64 {
    DEFAULT_REQUEST_TIMEOUT_SECS
}
fn default_max_cooldown_wait() -> u64 {
    DEFAULT_MAX_COOLDOWN_WAIT_SECS
}
fn default_cooldown_seconds() -> u64 {
    DEFAULT_COOLDOWN_SECS
}
fn default_true() -> bool {
    true
}

/// Supported provider adapter kinds.
/// Adding a future provider (e.g., Anthropic) requires one new variant here,
/// one adapter file in `src/providers/`, and one match arm in `providers::build_provider`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    Gemini,
    OpenaiCompatible,
}

impl std::fmt::Display for ProviderKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ProviderKind::Gemini => write!(f, "gemini"),
            ProviderKind::OpenaiCompatible => write!(f, "openai_compatible"),
        }
    }
}

/// Single configured provider/API-key entry in `config.toml`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderEntry {
    pub name: String,
    pub kind: ProviderKind,
    pub model: String,
    /// Supports literal string OR `env:VAR_NAME` syntax.
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub base_url: Option<String>,
    pub priority: u32,
    #[serde(default = "default_cooldown_seconds")]
    pub cooldown_seconds: u64,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

impl ProviderEntry {
    /// Resolve `api_key`, expanding `env:VAR_NAME` from the process environment.
    /// Returns an empty string for local keyless endpoints (e.g., Ollama).
    pub fn resolve_api_key(&self) -> Result<String> {
        let trimmed = self.api_key.trim();
        if let Some(var_name) = trimmed.strip_prefix("env:") {
            let var_name = var_name.trim();
            if var_name.is_empty() {
                bail!(
                    "Provider '{}' has empty env var name in api_key ('env:')",
                    self.name
                );
            }
            let val = env::var(var_name).with_context(|| {
                format!(
                    "Environment variable '{}' required by provider '{}' is not set",
                    var_name, self.name
                )
            })?;
            if val.trim().is_empty() {
                bail!(
                    "Environment variable '{}' required by provider '{}' is empty",
                    var_name,
                    self.name
                );
            }
            Ok(val)
        } else {
            Ok(trimmed.to_string())
        }
    }
}

/// Default config path: `~/.config/dex-agent/config.toml`.
pub fn default_config_path() -> Result<PathBuf> {
    let base = dirs::config_dir()
        .context("Could not determine XDG config directory ($XDG_CONFIG_HOME or $HOME/.config)")?;
    Ok(base.join("dex-agent").join("config.toml"))
}

/// Load and validate `config.toml` from disk.
pub fn load_config(path: &Path) -> Result<AppConfig> {
    let raw = fs::read_to_string(path).with_context(|| {
        format!(
            "Failed to read config file at '{}'. Copy config.example.toml to that path or pass --config <PATH>.",
            path.display()
        )
    })?;

    let config: AppConfig = toml::from_str(&raw)
        .with_context(|| format!("Failed to parse TOML config at '{}'", path.display()))?;

    validate_config(&config)?;
    Ok(config)
}

/// Validate uniqueness, required fields, and bounds before applying config.
pub fn validate_config(config: &AppConfig) -> Result<()> {
    if config.providers.is_empty() {
        bail!("Config must define at least one [[providers]] entry");
    }

    if config.agent.max_steps == 0 {
        bail!("[agent].max_steps must be at least 1");
    }

    let mut seen_names = HashSet::new();
    let mut enabled_count = 0usize;

    for entry in &config.providers {
        if entry.name.trim().is_empty() {
            bail!("Every provider entry must have a non-empty 'name'");
        }
        if !seen_names.insert(entry.name.trim().to_string()) {
            bail!("Duplicate provider name '{}' in config.toml", entry.name);
        }
        if entry.model.trim().is_empty() {
            bail!("Provider '{}' must specify a non-empty 'model'", entry.name);
        }
        if entry.kind == ProviderKind::OpenaiCompatible {
            match entry.base_url.as_deref() {
                Some(url) if !url.trim().is_empty() => {
                    if !url.starts_with("http://") && !url.starts_with("https://") {
                        bail!(
                            "Provider '{}' base_url must start with http:// or https://",
                            entry.name
                        );
                    }
                }
                _ => bail!(
                    "Provider '{}' (kind = openai_compatible) requires a 'base_url'",
                    entry.name
                ),
            }
        }
        if entry.enabled {
            enabled_count += 1;
        }
    }

    if enabled_count == 0 {
        bail!("At least one provider must have enabled = true");
    }

    Ok(())
}
