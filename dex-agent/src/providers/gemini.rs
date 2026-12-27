use std::sync::atomic::{AtomicU64, Ordering};

use async_trait::async_trait;
use reqwest::Client;
use serde_json::{json, Map, Value};

use crate::providers::{classify_http_error, redact_secret, truncate_msg, LlmProvider, ProviderError};
use crate::types::{LlmResponse, Message, Role, TokenUsage, ToolCall, ToolDefinition};

const DEFAULT_GEMINI_BASE_URL: &str = "https://generativelanguage.googleapis.com";

/// Native REST adapter for the Google Gemini `generateContent` API.
pub struct GeminiProvider {
    client: Client,
    name: String,
    model: String,
    api_key: String,
    base_url: String,
    call_counter: AtomicU64,
}

impl GeminiProvider {
    pub fn new(
        client: Client,
        name: String,
        model: String,
        api_key: String,
        base_url: Option<String>,
    ) -> Self {
        let normalized_base = base_url
            .filter(|u| !u.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_GEMINI_BASE_URL.to_string())
            .trim_end_matches('/')
            .to_string();

        Self {
            client,
            name,
            model,
            api_key,
            base_url: normalized_base,
            call_counter: AtomicU64::new(1),
        }
    }

    fn endpoint(&self) -> String {
        format!(
            "{}/v1beta/models/{}:generateContent?key={}",
            self.base_url, self.model, self.api_key
        )
    }

    /// Translate canonical conversation history into Gemini's
    /// `(system_instruction, contents)` JSON payload.
    ///
    /// Consecutive `Role::Tool` messages are automatically merged into a single
    /// `role: "user"` turn containing multiple `functionResponse` parts, which
    /// Gemini strictly requires for parallel tool calls.
    fn build_request_body(&self, messages: &[Message], tools: &[ToolDefinition]) -> Value {
        let mut system_parts: Vec<Value> = Vec::new();
        let mut contents: Vec<Value> = Vec::new();

        for msg in messages {
            match msg.role {
                Role::System => {
                    if let Some(text) = &msg.content {
                        if !text.is_empty() {
                            system_parts.push(json!({ "text": text }));
                        }
                    }
                }
                Role::User => {
                    let text = msg.content.as_deref().unwrap_or("");
                    push_or_merge_parts(&mut contents, "user", vec![json!({ "text": text })]);
                }
                Role::Assistant => {
                    let mut parts = Vec::new();
                    if let Some(text) = &msg.content {
                        if !text.is_empty() {
                            parts.push(json!({ "text": text }));
                        }
                    }
                    if let Some(calls) = &msg.tool_calls {
                        for call in calls {
                            let args = if call.arguments.is_object() {
                                call.arguments.clone()
                            } else {
                                json!({})
                            };
                            let mut part = Map::new();
                            part.insert(
                                "functionCall".to_string(),
                                json!({
                                    "name": call.name,
                                    "args": args
                                }),
                            );
                            if let Some(sig) = &call.thought_signature {
                                part.insert("thoughtSignature".to_string(), Value::String(sig.clone()));
                            }
                            parts.push(Value::Object(part));
                        }
                    }
                    if !parts.is_empty() {
                        push_or_merge_parts(&mut contents, "model", parts);
                    }
                }
                Role::Tool => {
                    let tool_name = msg.tool_name.as_deref().unwrap_or("tool");
                    let output_text = msg.content.as_deref().unwrap_or("");
                    let response_obj = json!({
                        "functionResponse": {
                            "name": tool_name,
                            "response": {
                                "result": output_text
                            }
                        }
                    });
                    // Merge consecutive tool responses into the same user turn.
                    push_or_merge_parts(&mut contents, "user", vec![response_obj]);
                }
            }
        }

        let mut body = Map::new();

        if !system_parts.is_empty() {
            body.insert(
                "system_instruction".to_string(),
                json!({ "parts": system_parts }),
            );
        }

        body.insert("contents".to_string(), Value::Array(contents));

        if !tools.is_empty() {
            let declarations: Vec<Value> = tools
                .iter()
                .map(|t| {
                    json!({
                        "name": t.name,
                        "description": t.description,
                        "parameters": sanitize_gemini_schema(&t.parameters)
                    })
                })
                .collect();
            body.insert(
                "tools".to_string(),
                json!([{ "functionDeclarations": declarations }]),
            );
        }

        Value::Object(body)
    }

    fn parse_response(&self, payload: &Value) -> Result<LlmResponse, ProviderError> {
        let candidate = payload
            .get("candidates")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .ok_or_else(|| {
                let block_reason = payload
                    .pointer("/promptFeedback/blockReason")
                    .and_then(Value::as_str)
                    .unwrap_or("empty candidates");
                ProviderError::FatalAuthOrRequest(
                    422,
                    format!("Gemini returned no candidate ({block_reason})"),
                )
            })?;

        let parts = candidate
            .pointer("/content/parts")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        let mut text_segments: Vec<String> = Vec::new();
        let mut tool_calls: Vec<ToolCall> = Vec::new();

        for part in parts {
            // Skip internal thinking-only text segments when constructing user-visible reply.
            let is_thought = part.get("thought").and_then(Value::as_bool).unwrap_or(false);
            if let Some(text) = part.get("text").and_then(Value::as_str) {
                if !is_thought && !text.is_empty() {
                    text_segments.push(text.to_string());
                }
            }

            if let Some(fc) = part.get("functionCall") {
                let name = fc
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown_tool")
                    .to_string();
                let arguments = fc
                    .get("args")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let id = fc
                    .get("id")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| {
                        let seq = self.call_counter.fetch_add(1, Ordering::Relaxed);
                        format!("gemini-call-{seq}")
                    });
                let thought_signature = part
                    .get("thoughtSignature")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);

                tool_calls.push(ToolCall {
                    id,
                    name,
                    arguments,
                    thought_signature,
                });
            }
        }

        let usage = payload.get("usageMetadata").map(|u| TokenUsage {
            prompt_tokens: u.get("promptTokenCount").and_then(Value::as_u64),
            completion_tokens: u.get("candidatesTokenCount").and_then(Value::as_u64),
            total_tokens: u.get("totalTokenCount").and_then(Value::as_u64),
        });

        let text = if text_segments.is_empty() {
            None
        } else {
            Some(text_segments.join("\n"))
        };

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
impl LlmProvider for GeminiProvider {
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

        let resp = self
            .client
            .post(self.endpoint())
            .json(&body)
            .send()
            .await
            .map_err(|err| {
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
                format!("Invalid JSON from Gemini: {}", truncate_msg(&err.to_string(), 200)),
            )
        })?;

        self.parse_response(&payload)
    }
}

/// Append parts to the previous content turn if its role matches; otherwise push a new turn.
fn push_or_merge_parts(contents: &mut Vec<Value>, role: &str, mut new_parts: Vec<Value>) {
    if let Some(last) = contents.last_mut() {
        if last.get("role").and_then(Value::as_str) == Some(role) {
            if let Some(parts) = last.get_mut("parts").and_then(Value::as_array_mut) {
                parts.append(&mut new_parts);
                return;
            }
        }
    }

    contents.push(json!({
        "role": role,
        "parts": new_parts
    }));
}

/// Strip unsupported JSON Schema keywords (`$schema`, `additionalProperties`)
/// recursively so Gemini's OpenAPI schema validator accepts tool declarations cleanly.
fn sanitize_gemini_schema(schema: &Value) -> Value {
    match schema {
        Value::Object(map) => {
            let mut clean = Map::new();
            for (k, v) in map {
                if k == "$schema" || k == "additionalProperties" {
                    continue;
                }
                clean.insert(k.clone(), sanitize_gemini_schema(v));
            }
            Value::Object(clean)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(sanitize_gemini_schema).collect()),
        other => other.clone(),
    }
}
