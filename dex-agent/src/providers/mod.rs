pub mod gemini;
pub mod openai_compat;

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use async_trait::async_trait;
use reqwest::header::{HeaderMap, RETRY_AFTER};
use reqwest::Client;
use thiserror::Error;

use crate::config::{ProviderEntry, ProviderKind};
use crate::types::{LlmResponse, Message, ToolDefinition};

/// Typed error returned by every LLM provider adapter.
///
/// The router inspects the variant to decide whether to put the provider on
/// cooldown and fail over seamlessly, or abort on a fatal payload/auth issue.
#[derive(Debug, Clone, Error)]
pub enum ProviderError {
    #[error("rate-limited (429): {message}")]
    RateLimited {
        retry_after_secs: Option<u64>,
        message: String,
    },

    #[error("quota exceeded: {0}")]
    QuotaExceeded(String),

    #[error("server error ({0}): {1}")]
    ServerError(u16, String),

    #[error("network/timeout error: {0}")]
    NetworkTimeout(String),

    #[error("fatal auth/request error ({0}): {1}")]
    FatalAuthOrRequest(u16, String),
}

impl ProviderError {
    /// Returns true when the error is transient/capacity-related and warrants
    /// placing the provider on cooldown and routing to the next provider.
    pub fn is_failover_eligible(&self) -> bool {
        matches!(
            self,
            ProviderError::RateLimited { .. }
                | ProviderError::QuotaExceeded(_)
                | ProviderError::ServerError(_, _)
                | ProviderError::NetworkTimeout(_)
        )
    }

    /// Short human-readable reason for router notices.
    pub fn short_label(&self) -> &'static str {
        match self {
            ProviderError::RateLimited { .. } => "rate-limited (429)",
            ProviderError::QuotaExceeded(_) => "quota exceeded",
            ProviderError::ServerError(500, _) => "server error (500)",
            ProviderError::ServerError(502, _) => "bad gateway (502)",
            ProviderError::ServerError(503, _) => "service unavailable (503)",
            ProviderError::ServerError(504, _) => "gateway timeout (504)",
            ProviderError::ServerError(_, _) => "server error (5xx)",
            ProviderError::NetworkTimeout(_) => "network timeout",
            ProviderError::FatalAuthOrRequest(_, _) => "fatal auth/request error",
        }
    }

    /// Suggested cooldown override parsed from an HTTP `Retry-After` header.
    pub fn retry_after_secs(&self) -> Option<u64> {
        match self {
            ProviderError::RateLimited {
                retry_after_secs, ..
            } => *retry_after_secs,
            _ => None,
        }
    }
}

/// Pluggable provider interface.
///
/// To add a new provider (e.g., Anthropic Claude):
/// 1. Create `src/providers/anthropic.rs` implementing `LlmProvider`.
/// 2. Add `ProviderKind::Anthropic` in `src/config.rs`.
/// 3. Add a match arm in `build_provider` below.
#[async_trait]
pub trait LlmProvider: Send + Sync {
    fn name(&self) -> &str;
    fn model(&self) -> &str;

    async fn chat(
        &self,
        messages: &[Message],
        tools: &[ToolDefinition],
    ) -> Result<LlmResponse, ProviderError>;
}

/// Instantiate a concrete `LlmProvider` adapter from a TOML config entry.
pub fn build_provider(
    entry: &ProviderEntry,
    request_timeout_secs: u64,
) -> Result<Arc<dyn LlmProvider>> {
    let api_key = entry.resolve_api_key()?;
    let timeout = Duration::from_secs(request_timeout_secs.max(5));

    let client = Client::builder()
        .timeout(timeout)
        .user_agent(concat!("dex-agent/", env!("CARGO_PKG_VERSION")))
        .build()
        .context("Failed to build HTTP client")?;

    match entry.kind {
        ProviderKind::Gemini => {
            if api_key.is_empty() {
                anyhow::bail!(
                    "Gemini provider '{}' requires a non-empty api_key",
                    entry.name
                );
            }
            let adapter = gemini::GeminiProvider::new(
                client,
                entry.name.clone(),
                entry.model.clone(),
                api_key,
                entry.base_url.clone(),
            );
            Ok(Arc::new(adapter))
        }
        ProviderKind::OpenaiCompatible => {
            let base_url = entry
                .base_url
                .clone()
                .context("openai_compatible provider requires base_url")?;
            let adapter = openai_compat::OpenAiCompatProvider::new(
                client,
                entry.name.clone(),
                entry.model.clone(),
                api_key,
                base_url,
            );
            Ok(Arc::new(adapter))
        }
    }
}

/// Parse numeric HTTP `Retry-After` seconds header when present.
pub(crate) fn parse_retry_after(headers: &HeaderMap) -> Option<u64> {
    headers
        .get(RETRY_AFTER)
        .and_then(|val| val.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&secs| secs > 0)
}

/// Detect quota/billing exhaustion markers in HTTP 402/403/429 response bodies.
pub(crate) fn is_quota_body(body: &str) -> bool {
    let lower = body.to_ascii_lowercase();
    lower.contains("insufficient_quota")
        || lower.contains("resource_exhausted")
        || lower.contains("quota exceeded")
        || lower.contains("exceeded your current quota")
        || lower.contains("billing")
        || lower.contains("credit balance")
        || lower.contains("out of credits")
}

/// Classify non-2xx HTTP responses into the canonical `ProviderError` enum.
pub(crate) fn classify_http_error(
    status: u16,
    headers: &HeaderMap,
    raw_body: &str,
    secret_to_redact: &str,
) -> ProviderError {
    let clean = redact_secret(raw_body, secret_to_redact);
    let snippet = truncate_msg(&clean, 400);

    match status {
        402 => ProviderError::QuotaExceeded(snippet),
        429 => {
            if is_quota_body(&clean) {
                ProviderError::QuotaExceeded(snippet)
            } else {
                ProviderError::RateLimited {
                    retry_after_secs: parse_retry_after(headers),
                    message: snippet,
                }
            }
        }
        403 if is_quota_body(&clean) => ProviderError::QuotaExceeded(snippet),
        500..=599 => ProviderError::ServerError(status, snippet),
        _ => ProviderError::FatalAuthOrRequest(status, snippet),
    }
}

/// Prevent API keys from leaking in logs or terminal error messages.
pub(crate) fn redact_secret(input: &str, secret: &str) -> String {
    if secret.is_empty() {
        input.to_string()
    } else {
        input.replace(secret, "[REDACTED]")
    }
}

/// Safe UTF-8 truncation for HTTP error snippets.
pub(crate) fn truncate_msg(s: &str, max_chars: usize) -> String {
    let compact = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if compact.chars().count() <= max_chars {
        compact
    } else {
        let mut out: String = compact.chars().take(max_chars).collect();
        out.push_str("...");
        out
    }
}
