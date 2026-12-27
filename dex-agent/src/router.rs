use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use colored::Colorize;

use crate::config::{load_config, AppConfig, ProviderEntry};
use crate::providers::{build_provider, LlmProvider, ProviderError};
use crate::types::{LlmResponse, Message, ToolDefinition};

/// Runtime health and cooldown metrics for a single configured provider.
#[derive(Debug, Clone, Default)]
pub struct ProviderStats {
    pub cooldown_until: Option<Instant>,
    pub requests_ok: u64,
    pub failures: u64,
    pub last_error: Option<String>,
}

impl ProviderStats {
    pub fn remaining_cooldown(&self, now: Instant) -> Option<Duration> {
        self.cooldown_until.and_then(|until| {
            if until > now {
                Some(until - now)
            } else {
                None
            }
        })
    }
}

/// Snapshot row rendered by `/status`.
#[derive(Debug, Clone)]
pub struct ProviderStatusRow {
    pub name: String,
    pub kind: String,
    pub model: String,
    pub priority: u32,
    pub enabled: bool,
    pub pinned: bool,
    pub cooldown_remaining_secs: u64,
    pub requests_ok: u64,
    pub failures: u64,
    pub last_error: Option<String>,
}

struct ManagedProvider {
    entry: ProviderEntry,
    adapter: Option<Arc<dyn LlmProvider>>,
    stats: ProviderStats,
}

/// Dynamic failover router supporting unlimited providers, priority ordering,
/// cooldown tracking, manual pinning (`/switch`), and hot-reload (`/reload`).
pub struct FailoverRouter {
    config_path: PathBuf,
    pub settings: crate::config::AgentSettings,
    providers: Vec<ManagedProvider>,
    pinned_name: Option<String>,
}

impl FailoverRouter {
    pub fn from_config_path(config_path: PathBuf) -> Result<Self> {
        let config = load_config(&config_path)?;
        let providers = Self::build_managed_list(&config, HashMap::new())?;
        Ok(Self {
            config_path,
            settings: config.agent,
            providers,
            pinned_name: None,
        })
    }

    fn build_managed_list(
        config: &AppConfig,
        mut old_stats: HashMap<String, ProviderStats>,
    ) -> Result<Vec<ManagedProvider>> {
        let mut entries = config.providers.clone();
        entries.sort_by_key(|e| e.priority);

        let mut list = Vec::with_capacity(entries.len());
        let mut usable_count = 0usize;

        for entry in entries {
            let stats = old_stats.remove(&entry.name).unwrap_or_default();
            if !entry.enabled {
                list.push(ManagedProvider {
                    entry,
                    adapter: None,
                    stats,
                });
                continue;
            }

            match build_provider(&entry, config.agent.request_timeout_seconds) {
                Ok(adapter) => {
                    usable_count += 1;
                    list.push(ManagedProvider {
                        entry,
                        adapter: Some(adapter),
                        stats,
                    });
                }
                Err(err) => {
                    // Keep the entry visible in /status with the configuration error
                    // instead of crashing if one optional key env var is missing.
                    let mut s = stats;
                    s.last_error = Some(err.to_string());
                    eprintln!(
                        "{} Skipping provider [{}] during initialization: {}",
                        "⚠".yellow(),
                        entry.name.bold(),
                        err
                    );
                    list.push(ManagedProvider {
                        entry,
                        adapter: None,
                        stats: s,
                    });
                }
            }
        }

        if usable_count == 0 {
            bail!(
                "No enabled provider could be initialized. Check API keys and environment variables in config.toml."
            );
        }

        Ok(list)
    }

    /// Hot-reload `config.toml` without dropping conversation history.
    /// Existing provider stats and active cooldowns are preserved by name.
    pub fn reload(&mut self) -> Result<usize> {
        let config = load_config(&self.config_path)
            .with_context(|| format!("Reload failed for '{}'", self.config_path.display()))?;

        let prev_stats: HashMap<String, ProviderStats> = self
            .providers
            .iter()
            .map(|p| (p.entry.name.clone(), p.stats.clone()))
            .collect();

        let new_list = Self::build_managed_list(&config, prev_stats)?;
        let active_count = new_list.iter().filter(|p| p.adapter.is_some()).count();

        self.settings = config.agent;
        self.providers = new_list;

        if let Some(pinned) = &self.pinned_name {
            let still_exists = self
                .providers
                .iter()
                .any(|p| p.entry.name == *pinned && p.adapter.is_some());
            if !still_exists {
                self.pinned_name = None;
            }
        }

        Ok(active_count)
    }

    /// Manually pin/prioritize a specific provider via `/switch <name>`.
    pub fn switch_provider(&mut self, name: &str) -> Result<()> {
        let found = self
            .providers
            .iter()
            .find(|p| p.entry.name == name)
            .with_context(|| format!("Unknown provider '{name}'. Use /status to list providers."))?;

        if !found.entry.enabled {
            bail!("Provider '{name}' is disabled in config.toml");
        }
        if found.adapter.is_none() {
            bail!("Provider '{name}' failed initialization (check /status)");
        }

        self.pinned_name = Some(name.to_string());
        Ok(())
    }

    /// Ordered indices of usable providers: pinned provider first, then priority order.
    fn ordered_usable_indices(&self) -> Vec<usize> {
        let mut indices: Vec<usize> = self
            .providers
            .iter()
            .enumerate()
            .filter(|(_, p)| p.entry.enabled && p.adapter.is_some())
            .map(|(idx, _)| idx)
            .collect();

        indices.sort_by_key(|&idx| {
            let p = &self.providers[idx];
            let pin_rank = match &self.pinned_name {
                Some(pin) if pin == &p.entry.name => 0u8,
                _ => 1u8,
            };
            (pin_rank, p.entry.priority, idx)
        });

        indices
    }

    /// Execute a chat completion with automatic seamless failover and cooldown routing.
    pub async fn chat(
        &mut self,
        messages: &[Message],
        tools: &[ToolDefinition],
    ) -> Result<LlmResponse> {
        let mut waited_once = false;

        loop {
            let order = self.ordered_usable_indices();
            if order.is_empty() {
                bail!("No usable LLM providers available.");
            }

            let now = Instant::now();
            let ready: Vec<usize> = order
                .iter()
                .copied()
                .filter(|&idx| self.providers[idx].stats.remaining_cooldown(now).is_none())
                .collect();

            if ready.is_empty() {
                if waited_once {
                    bail!("All providers remain in cooldown after waiting. Run /status for details.");
                }

                // Pick the provider whose cooldown expires soonest.
                let (soonest_idx, shortest) = order
                    .iter()
                    .copied()
                    .filter_map(|idx| {
                        self.providers[idx]
                            .stats
                            .remaining_cooldown(now)
                            .map(|d| (idx, d))
                    })
                    .min_by_key(|&(_, d)| d)
                    .unwrap_or((order[0], Duration::from_secs(1)));

                let wait_secs = shortest.as_secs().max(1);
                let soonest_name = self.providers[soonest_idx].entry.name.clone();

                if wait_secs <= self.settings.max_cooldown_wait_seconds {
                    eprintln!(
                        "{} All providers in cooldown. Shortest wait is {}s for [{}]...",
                        "⏳".yellow(),
                        wait_secs,
                        soonest_name.bold()
                    );
                    for remaining in (1..=wait_secs).rev() {
                        eprint!("\r  Retrying [{}] in {:>2}s... ", soonest_name, remaining);
                        let _ = std::io::Write::flush(&mut std::io::stderr());
                        tokio::time::sleep(Duration::from_secs(1)).await;
                    }
                    eprintln!("\r  Cooldown elapsed for [{}]. Retrying...       ", soonest_name);
                    waited_once = true;
                    continue;
                } else {
                    bail!(
                        "All providers are currently in cooldown. Shortest remaining: [{}] ({}s). Wait briefly or add another provider/key with /reload.",
                        soonest_name,
                        wait_secs
                    );
                }
            }

            for (pos, &idx) in ready.iter().enumerate() {
                let (name, cooldown_default, adapter) = {
                    let p = &self.providers[idx];
                    (
                        p.entry.name.clone(),
                        p.entry.cooldown_seconds,
                        Arc::clone(p.adapter.as_ref().expect("ready provider has adapter")),
                    )
                };

                match adapter.chat(messages, tools).await {
                    Ok(response) => {
                        let p = &mut self.providers[idx];
                        p.stats.requests_ok += 1;
                        p.stats.cooldown_until = None;
                        p.stats.last_error = None;
                        return Ok(response);
                    }
                    Err(err) => {
                        let p = &mut self.providers[idx];
                        p.stats.failures += 1;
                        p.stats.last_error = Some(err.to_string());

                        if !err.is_failover_eligible() {
                            if let ProviderError::FatalAuthOrRequest(code, ref msg) = err {
                                eprintln!(
                                    "{} [{}] fatal request/auth error ({}): {}",
                                    "✖".red(),
                                    name.bold(),
                                    code,
                                    msg
                                );
                            }
                            return Err(err.into());
                        }

                        let cooldown_secs = err.retry_after_secs().unwrap_or(cooldown_default).max(1);
                        p.stats.cooldown_until =
                            Some(Instant::now() + Duration::from_secs(cooldown_secs));

                        let next_label = ready
                            .get(pos + 1)
                            .map(|&next_idx| self.providers[next_idx].entry.name.clone());

                        match next_label {
                            Some(next_name) => {
                                eprintln!(
                                    "{} [{}] {}. Cooldown {}s -> switching to [{}]...",
                                    "⚠".yellow(),
                                    name.bold(),
                                    err.short_label(),
                                    cooldown_secs,
                                    next_name.cyan().bold()
                                );
                            }
                            None => {
                                eprintln!(
                                    "{} [{}] {}. Cooldown {}s (no remaining ready providers in this pass).",
                                    "⚠".yellow(),
                                    name.bold(),
                                    err.short_label(),
                                    cooldown_secs
                                );
                            }
                        }
                    }
                }
            }

            // If every ready provider failed this pass, loop once to check shortest cooldown wait.
            if waited_once {
                bail!("All providers failed during failover retry. Check /status for details.");
            }
        }
    }

    /// Snapshot current provider table for `/status`.
    pub fn status_rows(&self) -> Vec<ProviderStatusRow> {
        let now = Instant::now();
        self.providers
            .iter()
            .map(|p| {
                let remaining = p
                    .stats
                    .remaining_cooldown(now)
                    .map(|d| d.as_secs().max(1))
                    .unwrap_or(0);
                let pinned = self.pinned_name.as_deref() == Some(p.entry.name.as_str());

                ProviderStatusRow {
                    name: p.entry.name.clone(),
                    kind: p.entry.kind.to_string(),
                    model: p.entry.model.clone(),
                    priority: p.entry.priority,
                    enabled: p.entry.enabled && p.adapter.is_some(),
                    pinned,
                    cooldown_remaining_secs: remaining,
                    requests_ok: p.stats.requests_ok,
                    failures: p.stats.failures,
                    last_error: p.stats.last_error.clone(),
                }
            })
            .collect()
    }

    pub fn config_path(&self) -> &PathBuf {
        &self.config_path
    }
}
