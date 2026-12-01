//! AI chat streaming module.
//!
//! Implements streaming chat for Ollama and OpenAI-compatible APIs.
//! All HTTP calls happen here (frontend never makes network requests).

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

use crate::ai_config::AIConfig;  // used in lib.rs commands

// Constants
pub const ACK_THRESHOLD: usize = 16 * 1024; // 16 KB
pub const WINDOW_SIZE: usize = 256 * 1024; // 256 KB
pub const DEFAULT_TIMEOUT_SECS: u64 = 60;

// Module-level state for stream management
lazy_static::lazy_static! {
    pub static ref STREAMS: Mutex<HashMap<String, StreamState>> = Mutex::new(HashMap::new());
}

pub struct StreamState {
    pub cancelled: AtomicBool,
    pub in_flight: AtomicUsize,
    pub paused: AtomicBool,
}

impl StreamState {
    pub fn new() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
            in_flight: AtomicUsize::new(0),
            paused: AtomicBool::new(false),
        }
    }
}

// ==================== DTOs ====================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    pub provider: String,
    pub model: String,
    pub messages: Vec<ChatMessage>,
    #[serde(default)]
    pub context: Vec<AIContextItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AIContextItem {
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_start: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_end: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub name: String,
    #[serde(default)]
    pub context_length: u32,
    #[serde(default)]
    pub modified_at: Option<String>,
}

// ==================== Ollama ====================

#[derive(Debug, Deserialize)]
struct OllamaChatResponse {
    message: Option<OllamaMessage>,
    done: bool,
    #[serde(default)]
    eval_count: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct OllamaMessage {
    #[allow(dead_code)]
    role: String,
    content: String,
}

#[derive(Debug, Deserialize)]
struct OllamaModelsResponse {
    models: Vec<OllamaModel>,
}

#[derive(Debug, Deserialize)]
struct OllamaModel {
    name: String,
    #[serde(default)]
    modified_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OllamaShowResponse {
    #[serde(default)]
    model_info: Option<HashMap<String, serde_json::Value>>,
    #[serde(default)]
    parameters: Option<String>,
}

/// Stream chat from Ollama (localhost:11434).
pub async fn chat_ollama_stream(
    app: AppHandle,
    url: String,
    model: String,
    messages: Vec<ChatMessage>,
    request_id: String,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(DEFAULT_TIMEOUT_SECS))
        .build()
        .map_err(|e| e.to_string())?;

    let body = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": true,
    });

    let response = client
        .post(format!("{}/api/chat", url))
        .json(&body)
        .send()
        .await
        .map_err(|e| {
            let msg = if e.is_connect() {
                "Ollama not running. Start with: ollama serve".to_string()
            } else {
                format!("Ollama request failed: {}", e)
            };
            msg
        })?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format!("Ollama error ({}): {}", status, body));
    }

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    let mut eval_count: Option<u64> = None;

    while let Some(chunk) = stream.next().await {
        // Check cancellation
        {
            let streams = STREAMS.lock().map_err(|e| e.to_string())?;
            if let Some(state) = streams.get(&request_id) {
                if state.cancelled.load(Ordering::Relaxed) {
                    let _ = app.emit("ai://done", serde_json::json!({ "id": request_id }));
                    return Ok(());
                }
            }
        }

        let chunk = chunk.map_err(|e| e.to_string())?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));

        // Process complete lines (NDJSON)
        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim().to_string();
            buffer = buffer[pos + 1..].to_string();

            if line.is_empty() {
                continue;
            }

            match serde_json::from_str::<OllamaChatResponse>(&line) {
                Ok(resp) => {
                    if let Some(msg) = resp.message {
                        let delta = msg.content;
                        if !delta.is_empty() {
                            // Update in_flight
                            {
                                let streams = STREAMS.lock().map_err(|e| e.to_string())?;
                                if let Some(state) = streams.get(&request_id) {
                                    state.in_flight.fetch_add(delta.len(), Ordering::Relaxed);
                                    // Pause if window exceeded
                                    if state.in_flight.load(Ordering::Relaxed) > WINDOW_SIZE {
                                        state.paused.store(true, Ordering::Relaxed);
                                    }
                                }
                            }
                            let _ = app.emit("ai://chunk", serde_json::json!({ "id": request_id, "delta": delta }));
                        }
                    }
                    if resp.done {
                        eval_count = resp.eval_count;
                    }
                }
                Err(_) => continue,
            }
        }
    }

    let _ = app.emit("ai://done", serde_json::json!({ "id": request_id, "tokenCount": eval_count }));
    Ok(())
}

/// List Ollama models.
pub async fn ollama_list_models(url: &str) -> Result<Vec<ModelInfo>, String> {
    let client = reqwest::Client::new();
    let response = client
        .get(format!("{}/api/tags", url))
        .send()
        .await
        .map_err(|e| {
            if e.is_connect() {
                "Ollama not running. Start with: ollama serve".to_string()
            } else {
                format!("Failed to list Ollama models: {}", e)
            }
        })?;

    if !response.status().is_success() {
        return Err(format!("Ollama error: {}", response.status()));
    }

    let data: OllamaModelsResponse = response.json().await.map_err(|e| e.to_string())?;

    Ok(data
        .models
        .into_iter()
        .map(|m| ModelInfo {
            name: m.name,
            context_length: 8192, // Default, will be queried separately
            modified_at: m.modified_at,
        })
        .collect())
}

/// Get model context length from Ollama.
pub async fn ollama_get_context_length(url: &str, model: &str) -> Result<u32, String> {
    let client = reqwest::Client::new();
    let response = client
        .post(format!("{}/api/show", url))
        .json(&serde_json::json!({ "name": model }))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !response.status().is_success() {
        return Ok(8192); // Default fallback
    }

    let data: OllamaShowResponse = response.json().await.map_err(|e| e.to_string())?;

    // Check model_info["general.context_length"]
    if let Some(info) = &data.model_info {
        if let Some(v) = info.get("general.context_length") {
            if let Some(n) = v.as_u64() {
                return Ok(n as u32);
            }
        }
    }

    // Check parameters for num_ctx
    if let Some(params) = &data.parameters {
        for line in params.lines() {
            if line.starts_with("num_ctx") {
                let parts: Vec<&str> = line.split_whitespace().collect();
                if parts.len() >= 2 {
                    if let Ok(n) = parts[1].parse::<u32>() {
                        return Ok(n);
                    }
                }
            }
        }
    }

    Ok(8192) // Default fallback
}

// ==================== OpenAI ====================

#[derive(Debug, Deserialize)]
struct OpenAIChatChunk {
    choices: Vec<OpenAIChoice>,
}

#[derive(Debug, Deserialize)]
struct OpenAIChoice {
    delta: OpenAIDelta,
    #[allow(dead_code)]
    finish_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenAIDelta {
    #[serde(default)]
    content: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenAIModelsResponse {
    data: Vec<OpenAIModel>,
}

#[derive(Debug, Deserialize)]
struct OpenAIModel {
    id: String,
}

// Context window mapping for OpenAI models
const OPENAI_CONTEXT_WINDOWS: &[(&str, u32)] = &[
    ("gpt-4o", 128000),
    ("gpt-4o-mini", 128000),
    ("gpt-4-turbo", 128000),
    ("gpt-4-32k", 32768),
    ("gpt-4", 8192),
    ("gpt-3.5-turbo", 16385),
    ("gpt-3.5-turbo-16k", 16385),
];

/// Stream chat from OpenAI-compatible API.
pub async fn chat_openai_stream(
    app: AppHandle,
    url: String,
    model: String,
    messages: Vec<ChatMessage>,
    api_key: String,
    request_id: String,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(DEFAULT_TIMEOUT_SECS))
        .build()
        .map_err(|e| e.to_string())?;

    let body = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": true,
    });

    let response = client
        .post(format!("{}/v1/chat/completions", url))
        .header("Authorization", format!("Bearer {}", api_key))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("OpenAI request failed: {}", e))?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        let msg = if status.as_u16() == 401 {
            "Invalid API key".to_string()
        } else if status.as_u16() == 429 {
            "Rate limit exceeded".to_string()
        } else {
            format!("OpenAI error ({}): {}", status, body)
        };
        return Err(msg);
    }

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();

    while let Some(chunk) = stream.next().await {
        // Check cancellation
        {
            let streams = STREAMS.lock().map_err(|e| e.to_string())?;
            if let Some(state) = streams.get(&request_id) {
                if state.cancelled.load(Ordering::Relaxed) {
                    let _ = app.emit("ai://done", serde_json::json!({ "id": request_id }));
                    return Ok(());
                }
            }
        }

        let chunk = chunk.map_err(|e| e.to_string())?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));

        // Process SSE format: "data: {...}\n\n"
        while let Some(pos) = buffer.find("\n\n") {
            let lines_str = buffer[..pos].to_string();
            buffer = buffer[pos + 2..].to_string();

            for line in lines_str.lines() {
                let line = line.trim();
                if !line.starts_with("data: ") {
                    continue;
                }

                let data = &line[6..];
                if data == "[DONE]" {
                    let _ = app.emit("ai://done", serde_json::json!({ "id": request_id }));
                    return Ok(());
                }

                match serde_json::from_str::<OpenAIChatChunk>(data) {
                    Ok(chunk) => {
                        if let Some(choice) = chunk.choices.first() {
                            if let Some(content) = &choice.delta.content {
                                // Update in_flight
                                {
                                    let streams = STREAMS.lock().map_err(|e| e.to_string())?;
                                    if let Some(state) = streams.get(&request_id) {
                                        state.in_flight.fetch_add(content.len(), Ordering::Relaxed);
                                        if state.in_flight.load(Ordering::Relaxed) > WINDOW_SIZE {
                                            state.paused.store(true, Ordering::Relaxed);
                                        }
                                    }
                                }
                                let _ = app.emit("ai://chunk", serde_json::json!({ "id": request_id, "delta": content }));
                            }
                        }
                    }
                    Err(_) => continue,
                }
            }
        }
    }

    let _ = app.emit("ai://done", serde_json::json!({ "id": request_id }));
    Ok(())
}

/// List OpenAI models.
pub async fn openai_list_models(url: &str, api_key: &str) -> Result<Vec<ModelInfo>, String> {
    let client = reqwest::Client::new();
    let response = client
        .get(format!("{}/v1/models", url))
        .header("Authorization", format!("Bearer {}", api_key))
        .send()
        .await
        .map_err(|e| format!("Failed to list OpenAI models: {}", e))?;

    if !response.status().is_success() {
        return Err(format!("OpenAI error: {}", response.status()));
    }

    let data: OpenAIModelsResponse = response.json().await.map_err(|e| e.to_string())?;

    Ok(data
        .data
        .into_iter()
        .map(|m| {
            let context_length = OPENAI_CONTEXT_WINDOWS
                .iter()
                .find(|(prefix, _)| m.id.starts_with(prefix))
                .map(|(_, len)| *len)
                .unwrap_or(4096);
            ModelInfo {
                name: m.id,
                context_length,
                modified_at: None,
            }
        })
        .collect())
}

pub fn get_openai_context_length(model: &str) -> u32 {
    OPENAI_CONTEXT_WINDOWS
        .iter()
        .find(|(prefix, _)| model.starts_with(prefix))
        .map(|(_, len)| *len)
        .unwrap_or(4096)
}

/// Build messages with context prefix.
pub fn build_messages_with_context(
    messages: Vec<ChatMessage>,
    context: &[AIContextItem],
) -> Vec<ChatMessage> {
    let mut full_messages = Vec::new();

    // Add context as system message if present
    if !context.is_empty() {
        let mut context_text = String::from("Context:\n");
        for item in context {
            match item.kind.as_str() {
                "file" => {
                    if let Some(path) = &item.path {
                        context_text.push_str(&format!("\n### File: {}\n```\n{}\n```\n", path, item.content));
                    }
                }
                "selection" => {
                    if let Some(path) = &item.path {
                        context_text.push_str(&format!(
                            "\n### Selection from {} (lines {}-{}):\n```\n{}\n```\n",
                            path,
                            item.line_start.unwrap_or(1),
                            item.line_end.unwrap_or(1),
                            item.content
                        ));
                    }
                }
                "terminal" => {
                    context_text.push_str(&format!("\n### Terminal output:\n```\n{}\n```\n", item.content));
                }
                _ => {}
            }
        }
        full_messages.push(ChatMessage {
            role: "system".to_string(),
            content: context_text,
        });
    }

    full_messages.extend(messages);
    full_messages
}
