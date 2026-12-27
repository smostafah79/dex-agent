use std::sync::atomic::{AtomicU64, Ordering};

use async_trait::async_trait;
use reqwest::Client;
use serde_json::{json, Map, Value};

use crate::providers::{classify_http_error, redact_secret, truncate_msg, LlmProvider, ProviderError};
use crate::types::{LlmResponse, Message, Role, TokenUsage, ToolCall, ToolDefinition};

/// OpenAI-compatible Chat Completions adapter.
///
/// Works out of the box with OpenAI, DeepSeek, OpenRouter, Groq, Ollama, and vLLM.
pub struct OpenAiCompatProvider {
    client: Client,
    name: String,
    model: String,
    api_key: String,
    endpoint: String,
    call_counter: AtomicU64,
}

impl OpenAiCompatProvider {
    pub fn new(
        client: Client,
        name: String,
        model: String,
        api_key: String,
        base_url: String,
    ) -> Self {
        let trimmed = base_url.trim().trim_end_matches('/');
        let endpoint = if trimmed.ends_with("/chat/completions") {
            trimmed.to_string()
        } else {
            format!("{trimmed}/chat/completions")
        };

        Self {
            client,
            name,
            model,
            api_key,
            endpoint,
            call_counter: AtomicU64::new(1),
        }
    }

    fn build_request_body(&self, messages: &[Message], tools: &[ToolDefinition]) -> Value {
        let mut oai_messages: Vec<Value> = Vec::with_capacity(messages.len());

        for msg in messages {
            match msg.role {
                Role::System => {
                    if let Some(content) = &msg.content {
                        oai_messages.push(json!({
                            "role": "system",
                            "content": content
                        }));
                    }
                }
                Role::User => {
                    oai_messages.push(json!({
                        "role": "user",
                        "content": msg.content.as_deref().unwrap_or("")
                    }));
                }
                Role::Assistant => {
                    let mut obj = Map::new();
                    obj.insert("role".to_string(), Value::String("assistant".to_string()));
                    match &msg.content {
                        Some(text) if !text.is_empty() => {
                            obj.insert("content".to_string(), Value::String(text.clone()));
                        }
                        _ => {
                            obj.insert("content".to_string(), Value::Null);
                        }
                    }
                    if let Some(calls) = &msg.tool_calls {
                        let serialized_calls: Vec<Value> = calls
                            .iter()
                            .map(|c| {
                                let args_str = serde_json::to_string(&c.arguments)
                                    .unwrap_or_else(|_| "{}".to_string());
                                json!({
                                    "id": c.id,
                                    "type": "function",
                                    "function": {
                                        "name": c.name,
                                        "arguments": args_str
                                    }
                                })
                            })
                            .collect();
                        obj.insert("tool_calls".to_string(), Value::Array(serialized_calls));
                    }
                    oai_messages.push(Value::Object(obj));
                }
                Role::Tool => {
                    let mut obj = Map::new();
                    obj.insert("role".to_string(), Value::String("tool".to_string()));
                    obj.insert(
                        "tool_call_id".to_string(),
                        Value::String(msg.tool_call_id.clone().unwrap_or_else(|| "call-0".to_string())),
                    );
                    if let Some(name) = &msg.tool_name {
                        obj.insert("name".to_string(), Value::String(name.clone()));
                    }
                    obj.insert(
                        "content".to_string(),
                        Value::String(msg.content.clone().unwrap_or_default()),
                    );
                    oai_messages.push(Value::Object(obj));
                }
            }
        }

        let mut body = Map::new();
        body.insert("model".to_string(), Value::String(self.model.clone()));
        body.insert("messages".to_string(), Value::Array(oai_messages));

        if !tools.is_empty() {
            let oai_tools: Vec<Value> = tools
                .iter()
                .map(|t| {
                    json!({
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "description": t.description,
                            "parameters": t.parameters
                        }
                    })
                })
                .collect();
            body.insert("tools".to_string(), Value::Array(oai_tools));
            body.insert("tool_choice".to_string(), Value::String("auto".to_string()));
        }

        Value::Object(body)
    }

    fn parse_response(&self, payload: &Value) -> Result<LlmResponse, ProviderError> {
        let message = payload
            .pointer("/choices/0/message")
            .ok_or_else(|| {
                ProviderError::FatalAuthOrRequest(
                    422,
                    "OpenAI-compatible response missing choices[0].message".to_string(),
                )
            })?;

        let text = message
            .get("content")
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|s| !s.is_empty());

        let mut tool_calls = Vec::new();
        if let Some(calls) = message.get("tool_calls").and_then(Value::as_array) {
            for call in calls {
                let id = call
                    .get("id")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| {
                        let seq = self.call_counter.fetch_add(1, Ordering::Relaxed);
                        format!("oai-call-{seq}")
                    });

                let name = call
                    .pointer("/function/name")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown_tool")
                    .to_string();

                let arguments = match call.pointer("/function/arguments") {
                    Some(Value::String(raw)) => {
                        serde_json::from_str::<Value>(raw).unwrap_or_else(|_| json!({}))
                    }
                    Some(obj @ Value::Object(_)) => obj.clone(),
                    _ => json!({}),
                };

                tool_calls.push(ToolCall {
                    id,
                    name,
                    arguments,
                    thought_signature: None,
                });
            }
        }

        let usage = payload.get("usage").map(|u| TokenUsage {
            prompt_tokens: u.get("prompt_tokens").and_then(Value::as_u64),
            completion_tokens: u.get("completion_tokens").and_then(Value::as_u64),
            total_tokens: u.get("total_tokens").and_then(Value::as_u64),
        });

        Ok(LlmResponse {
            text,
            tool_calls,
            usage,
            provider_name: self.name.clone(),
            model: self.model.clone(),
        })
    }
}

#[async_trait]
impl LlmProvider for OpenAiCompatProvider {
    fn name(&self) -> &str {
        &self.name
    }

    fn model(&self) -> &str {
        &self.model
    }

    async fn chat(
        &self,
        messages: &[Message],
        tools: &[ToolDefinition],
    ) -> Result<LlmResponse, ProviderError> {
        let body = self.build_request_body(messages, tools);

        let mut req = self.client.post(&self.endpoint).json(&body);
        if !self.api_key.is_empty() {
            req = req.bearer_auth(&self.api_key);
        }

        let resp = req.send().await.map_err(|err| {
            let redacted = redact_secret(&err.to_string(), &self.api_key);
            ProviderError::NetworkTimeout(truncate_msg(&redacted, 300))
        })?;

        let status = resp.status().as_u16();
        let headers = resp.headers().clone();
        let raw_text = resp.text().await.map_err(|err| {
            let redacted = redact_secret(&err.to_string(), &self.api_key);
            ProviderError::NetworkTimeout(truncate_msg(&redacted, 300))
        })?;

        if !(200..300).contains(&status) {
            return Err(classify_http_error(status, &headers, &raw_text, &self.api_key));
        }

        let payload: Value = serde_json::from_str(&raw_text).map_err(|err| {
            ProviderError::ServerError(
                status,
                format!(
                    "Invalid JSON from OpenAI-compatible provider: {}",
                    truncate_msg(&err.to_string(), 200)
                ),
            )
        })?;

        self.parse_response(&payload)
    }
}
