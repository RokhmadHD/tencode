//! AI chat streaming module.
//!
//! Implements streaming chat for Ollama and OpenAI-compatible APIs.
//! All HTTP calls happen here (frontend never makes network requests).

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

// AIConfig is used in lib.rs commands, not directly here

// Constants
pub const ACK_THRESHOLD: usize = 16 * 1024; // 16 KB
pub const WINDOW_SIZE: usize = 256 * 1024; // 256 KB
pub const DEFAULT_TIMEOUT_SECS: u64 = 60;
const PAUSE_POLL_INTERVAL_MS: u64 = 10;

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

/// Take UTF-8 from byte buffer without splitting multibyte sequences.
/// Incomplete sequences stay in the buffer for the next call.
/// Invalid bytes become U+FFFD replacement character.
fn take_utf8_from_bytes(buf: &mut Vec<u8>) -> String {
    let mut out = String::new();
    let mut pos = 0;
    let end = buf.len();

    while pos < end {
        match std::str::from_utf8(&buf[pos..end]) {
            Ok(s) => {
                out.push_str(s);
                pos = end;
            }
            Err(e) => {
                let valid = e.valid_up_to();
                out.push_str(std::str::from_utf8(&buf[pos..pos + valid]).unwrap_or(""));
                pos += valid;
                match e.error_len() {
                    Some(k) => {
                        // Invalid byte sequence in the middle
                        out.push('\u{FFFD}');
                        pos += k;
                    }
                    None => {
                        // Incomplete sequence at the end - keep in buffer
                        break;
                    }
                }
            }
        }
    }
    buf.drain(..pos);
    out
}

/// Check if paused (for backpressure). Returns (should_wait, cancelled).
/// Does NOT hold the lock - safe to call before await.
fn check_paused(request_id: &str) -> (bool, bool) {
    let Ok(streams) = STREAMS.lock() else { return (false, true) };
    if let Some(state) = streams.get(request_id) {
        let cancelled = state.cancelled.load(Ordering::Relaxed);
        let paused = state.paused.load(Ordering::Relaxed);
        (paused && !cancelled, cancelled)
    } else {
        (false, true) // State removed = treat as cancelled
    }
}

// ==================== DTOs ====================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<ToolCall>>,
}

impl ChatMessage {
    /// Create a simple message without tool calls.
    pub fn simple(role: &str, content: &str) -> Self {
        Self {
            role: role.to_string(),
            content: content.to_string(),
            tool_calls: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    #[serde(rename = "type", default = "default_tool_type")]
    pub tool_type: String,
    pub function: ToolFunction,
}

fn default_tool_type() -> String { "function".to_string() }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolFunction {
    pub name: String,
    #[serde(default)]
    pub arguments: String, // JSON string, needs parsing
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
    #[serde(default)]
    tool_calls: Vec<OllamaToolCall>,
}

#[derive(Debug, Deserialize)]
struct OllamaToolCall {
    #[serde(default)]
    id: String,
    function: OllamaToolFunction,
}

#[derive(Debug, Deserialize)]
struct OllamaToolFunction {
    name: String,
    arguments: serde_json::Value,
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
fn mcp_tools_json() -> Vec<serde_json::Value> {
    let Ok(mut mgr) = crate::ai_mcp::MCP_MANAGER.lock() else {
        return Vec::new();
    };
    mgr.list_tools()
        .into_iter()
        .map(|t| {
            serde_json::json!({
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.input_schema,
                }
            })
        })
        .collect()
}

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

    let mut body = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": true,
    });
    let tools = mcp_tools_json();
    if !tools.is_empty() {
        body["tools"] = serde_json::Value::Array(tools);
    }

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
    let mut byte_buf: Vec<u8> = Vec::new(); // Byte buffer for UTF-8 safety
    let mut line_buf = String::new();
    let mut eval_count: Option<u64> = None;

    while let Some(chunk) = stream.next().await {
        // Check cancellation and backpressure pause
        let (paused, cancelled) = check_paused(&request_id);
        if cancelled {
            let _ = app.emit("ai://done", serde_json::json!({ "id": request_id }));
            return Ok(());
        }
        // Backpressure: skip reading if paused, wait a bit and retry
        if paused {
            std::thread::sleep(Duration::from_millis(PAUSE_POLL_INTERVAL_MS));
            continue;
        }

        let chunk = chunk.map_err(|e| e.to_string())?;
        byte_buf.extend_from_slice(&chunk);

        // Convert bytes to string safely (handles multibyte splits)
        let text = take_utf8_from_bytes(&mut byte_buf);
        line_buf.push_str(&text);

        // Process complete lines (NDJSON)
        while let Some(pos) = line_buf.find('\n') {
            let line = line_buf[..pos].trim().to_string();
            line_buf = line_buf[pos + 1..].to_string();

            if line.is_empty() {
                continue;
            }

            match serde_json::from_str::<OllamaChatResponse>(&line) {
                Ok(resp) => {
                    if let Some(msg) = resp.message {
                        // Check for tool calls
                        if !msg.tool_calls.is_empty() {
                            // Convert Ollama tool calls to common format
                            let tool_calls: Vec<crate::ai_mcp::ToolCall> = msg.tool_calls.iter().map(|tc| {
                                crate::ai_mcp::ToolCall {
                                    id: if tc.id.is_empty() {
                                        format!("tc-{}", uuid::Uuid::new_v4())
                                    } else {
                                        tc.id.clone()
                                    },
                                    name: tc.function.name.clone(),
                                    arguments: tc.function.arguments.clone(),
                                }
                            }).collect();
                            
                            // Handle tool calls - emit event and wait for approval
                            if let Err(e) = handle_tool_calls(&app, &request_id, tool_calls).await {
                                let _ = app.emit("ai://error", serde_json::json!({ "id": request_id, "message": e }));
                            }
                            continue;
                        }
                        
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
    #[serde(default)]
    tool_calls: Vec<OpenAIToolCallDelta>,
}

#[derive(Debug, Deserialize)]
struct OpenAIToolCallDelta {
    #[serde(default)]
    index: usize,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    function: Option<OpenAIToolFunctionDelta>,
}

#[derive(Debug, Deserialize)]
struct OpenAIToolFunctionDelta {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    arguments: Option<String>,
}

/// Accumulated tool call state for OpenAI streaming.
#[derive(Default)]
struct AccumulatedToolCall {
    id: String,
    name: String,
    arguments: String,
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

    let mut body = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": true,
    });
    let tools = mcp_tools_json();
    if !tools.is_empty() {
        body["tools"] = serde_json::Value::Array(tools);
    }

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
    let mut byte_buf: Vec<u8> = Vec::new(); // Byte buffer for UTF-8 safety
    let mut line_buf = String::new();
    
    // Accumulate tool calls by index
    let mut accumulated_tool_calls: std::collections::HashMap<usize, AccumulatedToolCall> = std::collections::HashMap::new();

    while let Some(chunk) = stream.next().await {
        // Check cancellation and backpressure pause
        let (paused, cancelled) = check_paused(&request_id);
        if cancelled {
            let _ = app.emit("ai://done", serde_json::json!({ "id": request_id }));
            return Ok(());
        }
        // Backpressure: skip reading if paused, wait a bit and retry
        if paused {
            std::thread::sleep(Duration::from_millis(PAUSE_POLL_INTERVAL_MS));
            continue;
        }

        let chunk = chunk.map_err(|e| e.to_string())?;
        byte_buf.extend_from_slice(&chunk);

        // Convert bytes to string safely (handles multibyte splits)
        let text = take_utf8_from_bytes(&mut byte_buf);
        line_buf.push_str(&text);

        // Process SSE format: "data: {...}\n\n"
        while let Some(pos) = line_buf.find("\n\n") {
            let lines_str = line_buf[..pos].to_string();
            line_buf = line_buf[pos + 2..].to_string();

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
                            // Handle content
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
                            
                            // Handle tool calls (streamed incrementally)
                            for tc_delta in &choice.delta.tool_calls {
                                let idx = tc_delta.index;
                                
                                // Get or create entry for this index
                                let entry = accumulated_tool_calls.entry(idx).or_insert_with(AccumulatedToolCall::default);
                                
                                // Accumulate id, name, and arguments
                                if let Some(id) = &tc_delta.id {
                                    entry.id = id.clone();
                                }
                                if let Some(func) = &tc_delta.function {
                                    if let Some(name) = &func.name {
                                        entry.name = name.clone();
                                    }
                                    if let Some(args) = &func.arguments {
                                        entry.arguments.push_str(args);
                                    }
                                }
                            }
                            
                            // Check if we have complete tool calls (finish_reason indicates completion)
                            if choice.finish_reason.as_deref() == Some("tool_calls") || 
                               choice.finish_reason.as_deref() == Some("stop") {
                                // Process accumulated tool calls
                                for (_idx, accumulated) in accumulated_tool_calls.drain() {
                                    // Parse arguments JSON
                                    let args: serde_json::Value = serde_json::from_str(&accumulated.arguments)
                                        .unwrap_or(serde_json::json!({}));
                                    
                                    let tc = crate::ai_mcp::ToolCall {
                                        id: if accumulated.id.is_empty() {
                                            format!("tc-{}", uuid::Uuid::new_v4())
                                        } else {
                                            accumulated.id
                                        },
                                        name: accumulated.name,
                                        arguments: args,
                                    };
                                    
                                    // Handle tool call
                                    if let Err(e) = handle_tool_calls(&app, &request_id, vec![tc]).await {
                                        let _ = app.emit("ai://error", serde_json::json!({ "id": request_id, "message": e }));
                                    }
                                }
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

/// Tool call result with context for follow-up request.
struct ToolCallResult {
    tool_call_id: String,
    tool_name: String,
    result: Result<serde_json::Value, String>,
}

/// Handle tool calls by emitting event and waiting for approval.
/// Returns tool results for follow-up chat request.
async fn handle_tool_calls(
    app: &AppHandle,
    request_id: &str,
    tool_calls: Vec<crate::ai_mcp::ToolCall>,
) -> Result<Vec<ToolCallResult>, String> {
    use crate::ai_mcp::{MCP_MANAGER, ToolApprovalResponse};
    use std::sync::mpsc;
    
    let mut results = Vec::new();
    
    for tc in tool_calls {
        let tc_id = tc.id.clone();
        let tc_name = tc.name.clone();
        
        // Create response channel
        let (tx, rx) = mpsc::channel::<ToolApprovalResponse>();
        
        // Create pending tool call in manager
        {
            let mut manager = MCP_MANAGER.lock().map_err(|e| e.to_string())?;
            manager.create_pending_tool_call(request_id.to_string(), tc.clone(), tx)?;
        }
        
        // Emit event to frontend
        let _ = app.emit("ai://tool", serde_json::json!({
            "id": tc_id,
            "requestId": request_id,
            "server": "mcp", // Will be determined by tool name
            "name": tc.name,
            "args": tc.arguments,
        }));
        
        // Wait for response with timeout (5 minutes)
        let timeout = Duration::from_secs(300);
        let response = rx.recv_timeout(timeout);
        
        match response {
            Ok(resp) => {
                if !resp.approved {
                    let error = resp.error.clone().unwrap_or_else(|| "Tool call denied".to_string());
                    // Emit denial as tool-result
                    let _ = app.emit("ai://tool-result", serde_json::json!({
                        "id": request_id,
                        "toolCallId": tc_id,
                        "error": error.clone(),
                    }));
                    results.push(ToolCallResult {
                        tool_call_id: tc_id,
                        tool_name: tc_name,
                        result: Err(error),
                    });
                } else {
                    // Tool was executed
                    if let Some(result) = &resp.result {
                        let _ = app.emit("ai://tool-result", serde_json::json!({
                            "id": request_id,
                            "toolCallId": tc_id,
                            "result": result,
                        }));
                    } else if let Some(error) = &resp.error {
                        let _ = app.emit("ai://tool-result", serde_json::json!({
                            "id": request_id,
                            "toolCallId": tc_id,
                            "error": error,
                        }));
                    }
                    results.push(ToolCallResult {
                        tool_call_id: tc_id,
                        tool_name: tc_name,
                        result: if let Some(r) = resp.result {
                            Ok(r)
                        } else {
                            Err(resp.error.unwrap_or_else(|| "Tool execution failed".to_string()))
                        },
                    });
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                // Clean up stale pending approval
                {
                    let mut manager = MCP_MANAGER.lock().map_err(|e| e.to_string())?;
                    manager.respond_approval(request_id, false);
                }
                let error = "Tool approval timeout (5 minutes)".to_string();
                let _ = app.emit("ai://tool-result", serde_json::json!({
                    "id": request_id,
                    "toolCallId": tc_id,
                    "error": error.clone(),
                }));
                return Err(error);
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("Tool approval channel closed".to_string());
            }
        }
    }
    
    Ok(results)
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
            tool_calls: None,
        });
    }

    full_messages.extend(messages);
    full_messages
}

#[cfg(test)]
mod tests {
    use super::*;

    // ========== UTF-8 take_utf8_from_bytes tests ==========

    #[test]
    fn utf8_ascii_and_empty() {
        let mut buf = b"hello".to_vec();
        assert_eq!(take_utf8_from_bytes(&mut buf), "hello");
        assert!(buf.is_empty());

        let mut empty: Vec<u8> = vec![];
        assert_eq!(take_utf8_from_bytes(&mut empty), "");
    }

    #[test]
    fn utf8_multibyte_preserved() {
        // Test that multibyte characters split across chunks are preserved
        let text = "hello世界";
        let bytes = text.as_bytes();

        // Split after "hello" (within first 5 bytes)
        let mut buf = bytes[..5].to_vec();
        assert_eq!(take_utf8_from_bytes(&mut buf), "hello");
        assert!(buf.is_empty());

        // Add the rest (世 = E4 B8 96, 界 = E4 B8 8C)
        buf.extend_from_slice(&bytes[5..]);
        assert_eq!(take_utf8_from_bytes(&mut buf), "世界");
        assert!(buf.is_empty());
    }

    #[test]
    fn utf8_split_mid_sequence() {
        // 世 is UTF-8 E4 B8 96 (3 bytes)
        // Split after first byte
        let mut buf = vec![0xE4];
        let s = take_utf8_from_bytes(&mut buf);
        assert_eq!(s, ""); // Nothing taken, incomplete sequence stays
        assert_eq!(buf, vec![0xE4]);

        // Add remaining bytes
        buf.extend_from_slice(&[0xB8, 0x96]);
        assert_eq!(take_utf8_from_bytes(&mut buf), "世");
        assert!(buf.is_empty());
    }

    #[test]
    fn utf8_invalid_sequence() {
        // Invalid byte 0xFF in the middle
        let mut buf = vec![b'a', 0xFF, b'b'];
        assert_eq!(take_utf8_from_bytes(&mut buf), "a\u{FFFD}b");
        assert!(buf.is_empty());
    }

    #[test]
    fn utf8_split_at_every_offset() {
        // Test splitting text at every possible byte offset
        let text = "a\u{e9}\u{20ac}\u{1F600}z"; // a + é + € + 😀 + z
        let bytes = text.as_bytes();

        for cut in 0..=bytes.len() {
            let mut buf = bytes[..cut].to_vec();
            let mut got = take_utf8_from_bytes(&mut buf);
            buf.extend_from_slice(&bytes[cut..]);
            got.push_str(&take_utf8_from_bytes(&mut buf));
            assert_eq!(got, text, "cut at {}", cut);
            assert!(buf.is_empty());
        }
    }

    // ========== Context window mapping tests ==========

    #[test]
    fn openai_context_window() {
        assert_eq!(get_openai_context_length("gpt-4o"), 128000);
        assert_eq!(get_openai_context_length("gpt-4o-mini"), 128000);
        assert_eq!(get_openai_context_length("gpt-4-turbo"), 128000);
        assert_eq!(get_openai_context_length("gpt-4-32k"), 32768);
        assert_eq!(get_openai_context_length("gpt-4"), 8192);
        assert_eq!(get_openai_context_length("gpt-3.5-turbo"), 16385);
        assert_eq!(get_openai_context_length("gpt-3.5-turbo-16k"), 16385);
        // Unknown model gets default
        assert_eq!(get_openai_context_length("unknown-model"), 4096);
        // Prefix matching
        assert_eq!(get_openai_context_length("gpt-4o-2024-05-13"), 128000);
    }

    // ========== Build messages with context tests ==========

    #[test]
    fn messages_with_file_context() {
        let messages = vec![ChatMessage {
            role: "user".to_string(),
            content: "Explain this".to_string(),
            tool_calls: None,
        }];
        let context = vec![AIContextItem {
            kind: "file".to_string(),
            path: Some("src/lib.rs".to_string()),
            content: "fn main() {}".to_string(),
            line_start: None,
            line_end: None,
        }];

        let result = build_messages_with_context(messages, &context);
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].role, "system");
        assert!(result[0].content.contains("src/lib.rs"));
        assert!(result[0].content.contains("fn main()"));
        assert_eq!(result[1].role, "user");
    }

    #[test]
    fn messages_with_selection_context() {
        let messages = vec![ChatMessage {
            role: "user".to_string(),
            content: "Fix this".to_string(),
            tool_calls: None,
        }];
        let context = vec![AIContextItem {
            kind: "selection".to_string(),
            path: Some("src/lib.rs".to_string()),
            content: "let x = 1".to_string(),
            line_start: Some(10),
            line_end: Some(12),
        }];

        let result = build_messages_with_context(messages, &context);
        assert_eq!(result[0].role, "system");
        assert!(result[0].content.contains("lines 10-12"));
    }

    #[test]
    fn messages_with_terminal_context() {
        let messages = vec![ChatMessage {
            role: "user".to_string(),
            content: "Debug this".to_string(),
            tool_calls: None,
        }];
        let context = vec![AIContextItem {
            kind: "terminal".to_string(),
            path: None,
            content: "error: missing semicolon".to_string(),
            line_start: None,
            line_end: None,
        }];

        let result = build_messages_with_context(messages, &context);
        assert!(result[0].content.contains("Terminal output"));
    }

    #[test]
    fn messages_without_context() {
        let messages = vec![ChatMessage {
            role: "user".to_string(),
            content: "Hello".to_string(),
            tool_calls: None,
        }];
        let result = build_messages_with_context(messages.clone(), &[]);
        assert_eq!(result, messages);
    }

    // ========== StreamState tests ==========

    #[test]
    fn stream_state_defaults() {
        let state = StreamState::new();
        assert!(!state.cancelled.load(Ordering::Relaxed));
        assert!(!state.paused.load(Ordering::Relaxed));
        assert_eq!(state.in_flight.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn stream_state_cancellation() {
        let state = StreamState::new();
        assert!(!state.cancelled.load(Ordering::Relaxed));
        state.cancelled.store(true, Ordering::Relaxed);
        assert!(state.cancelled.load(Ordering::Relaxed));
    }

    #[test]
    fn stream_state_backpressure() {
        let state = StreamState::new();
        state.in_flight.store(WINDOW_SIZE + 1, Ordering::Relaxed);
        assert!(state.in_flight.load(Ordering::Relaxed) > WINDOW_SIZE);
        state.paused.store(true, Ordering::Relaxed);
        assert!(state.paused.load(Ordering::Relaxed));
    }
}
