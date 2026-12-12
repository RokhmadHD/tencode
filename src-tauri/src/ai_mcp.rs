//! MCP (Model Context Protocol) module.
//!
//! Implements stdio JSON-RPC 2.0 MCP server lifecycle management.
//! Config: `<root>/.kiro/settings/mcp.json`

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

// Constants
const REQUEST_TIMEOUT_SECS: u64 = 30;
const SHUTDOWN_WAIT_SECS: u64 = 2;
const MAX_RETRIES: u32 = 3;
const RETRY_BASE_DELAY_MS: u64 = 500;

// Module-level state
lazy_static::lazy_static! {
    pub static ref MCP_MANAGER: Mutex<MCPManager> = Mutex::new(MCPManager::new());
    static ref REQUEST_ID: AtomicU64 = AtomicU64::new(1);
}

// ==================== Tool Call Types ====================

/// Tool call from AI response.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: serde_json::Value,
}

/// Pending tool call awaiting user approval.
#[derive(Debug)]
pub struct PendingApproval {
    pub request_id: String,
    pub tool_call: ToolCall,
    pub server: String,
    pub response_tx: std::sync::mpsc::Sender<ToolApprovalResponse>,
}

/// Response to a tool approval request.
#[derive(Debug)]
pub struct ToolApprovalResponse {
    pub approved: bool,
    pub result: Option<serde_json::Value>,
    pub error: Option<String>,
}

// ==================== Config ====================

/// MCP server configuration from mcp.json.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MCPServerConfig {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default)]
    pub disabled: bool,
}

/// MCP config file structure.
#[derive(Debug, Clone, Deserialize)]
struct MCPConfigFile {
    #[serde(default, rename = "mcpServers", alias = "mcp_servers")]
    mcp_servers: HashMap<String, MCPServerConfig>,
}

// ==================== Protocol Types ====================

/// JSON-RPC 2.0 request.
#[derive(Debug, Serialize)]
struct JSONRPCRequest {
    jsonrpc: &'static str,
    id: u64,
    method: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    params: Option<serde_json::Value>,
}

/// JSON-RPC 2.0 response.
#[derive(Debug, Deserialize)]
struct JSONRPCResponse {
    #[serde(default)]
    id: u64,
    #[serde(default)]
    result: Option<serde_json::Value>,
    #[serde(default)]
    error: Option<JSONRPCError>,
}

/// JSON-RPC error.
#[derive(Debug, Deserialize)]
struct JSONRPCError {
    #[allow(dead_code)]
    code: i32,
    #[allow(dead_code)]
    message: String,
}

/// MCP tool definition.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MCPToolInfo {
    pub server: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub input_schema: serde_json::Value,
}

// ==================== Server State ====================

/// State of an MCP server.
#[derive(Debug)]
enum ServerState {
    Running {
        process: Child,
        stdin: ChildStdin,
        stdout: BufReader<ChildStdout>,
        capabilities: Option<serde_json::Value>,
        protocol_version: Option<String>,
    },
    Stopped,
}

/// Running MCP server instance.
struct MCPServer {
    name: String,
    state: ServerState,
    tools: Vec<MCPToolInfo>,
    config: MCPServerConfig,
    retry_count: u32,
}

impl MCPServer {
    /// Spawn a new MCP server process.
    fn spawn(name: &str, config: MCPServerConfig) -> Result<Self, String> {
        let mut cmd = Command::new(&config.command);
        cmd.args(&config.args);
        
        // Set environment variables
        for (k, v) in &config.env {
            cmd.env(k, v);
        }
        
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null()); // Ignore stderr
        
        let mut process = cmd.spawn()
            .map_err(|e| format!("Failed to spawn MCP server '{}': {}", name, e))?;
        
        let stdin = process.stdin.take()
            .ok_or_else(|| format!("Failed to get stdin for MCP server '{}'", name))?;
        let stdout = process.stdout.take()
            .ok_or_else(|| format!("Failed to get stdout for MCP server '{}'", name))?;
        
        Ok(Self {
            name: name.to_string(),
            state: ServerState::Running {
                process,
                stdin,
                stdout: BufReader::new(stdout),
                capabilities: None,
                protocol_version: None,
            },
            tools: Vec::new(),
            config,
            retry_count: 0,
        })
    }
    
    /// Send a JSON-RPC request and wait for response.
    fn send_request(&mut self, method: &'static str, params: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
        let (stdin, stdout) = match &mut self.state {
            ServerState::Running { stdin, stdout, .. } => (stdin, stdout),
            ServerState::Stopped => return Err("Server is stopped".to_string()),
        };
        
        let id = REQUEST_ID.fetch_add(1, Ordering::Relaxed);
        let request = JSONRPCRequest {
            jsonrpc: "2.0",
            id,
            method,
            params,
        };
        
        let json = serde_json::to_string(&request)
            .map_err(|e| format!("Failed to serialize request: {}", e))?;
        
        // Write request with newline
        stdin.write_all(json.as_bytes())
            .map_err(|e| format!("Failed to write to stdin: {}", e))?;
        stdin.write_all(b"\n")
            .map_err(|e| format!("Failed to write newline: {}", e))?;
        stdin.flush()
            .map_err(|e| format!("Failed to flush stdin: {}", e))?;
        
        // Read response with timeout
        let start = std::time::Instant::now();
        let timeout = Duration::from_secs(REQUEST_TIMEOUT_SECS);
        
        loop {
            if start.elapsed() > timeout {
                return Err(format!("Request timeout after {}s", REQUEST_TIMEOUT_SECS));
            }
            
            let mut line = String::new();
            match stdout.read_line(&mut line) {
                Ok(0) => return Err("MCP server closed connection".to_string()),
                Ok(_) => {}
                Err(e) => return Err(format!("Failed to read from stdout: {}", e)),
            }
            
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            
            // Parse response
            let response: JSONRPCResponse = serde_json::from_str(line)
                .map_err(|e| format!("Invalid JSON-RPC response: {}", e))?;
            
            if response.id == id {
                if let Some(error) = response.error {
                    return Err(format!("JSON-RPC error: {} - {:?}", error.code, error.message));
                }
                return response.result.ok_or_else(|| "Empty result".to_string());
            }
            // Not our response, continue reading
        }
    }
    
    /// Run initialize handshake.
    fn initialize(&mut self) -> Result<(), String> {
        let params = serde_json::json!({
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {
                "name": "tencode",
                "version": "1.0.0"
            }
        });
        
        let result = self.send_request("initialize", Some(params))?;
        
        // Extract capabilities and protocol version
        if let ServerState::Running { capabilities, protocol_version, .. } = &mut self.state {
            if let Some(obj) = result.as_object() {
                *protocol_version = obj.get("protocolVersion")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                *capabilities = obj.get("capabilities").cloned();
            }
        }
        
        // Send initialized notification (no response expected)
        let _ = self.send_notification("notifications/initialized");
        
        Ok(())
    }
    
    /// Send a notification (no id, no response expected).
    fn send_notification(&mut self, method: &'static str) -> Result<(), String> {
        let stdin = match &mut self.state {
            ServerState::Running { stdin, .. } => stdin,
            ServerState::Stopped => return Err("Server is stopped".to_string()),
        };
        
        let notification = serde_json::json!({
            "jsonrpc": "2.0",
            "method": method,
        });
        
        let json = serde_json::to_string(&notification)
            .map_err(|e| format!("Failed to serialize notification: {}", e))?;
        
        stdin.write_all(json.as_bytes())
            .map_err(|e| format!("Failed to write notification: {}", e))?;
        stdin.write_all(b"\n")
            .map_err(|e| format!("Failed to write newline: {}", e))?;
        stdin.flush()
            .map_err(|e| format!("Failed to flush stdin: {}", e))?;
        
        Ok(())
    }
    
    /// List available tools.
    fn list_tools(&mut self) -> Result<Vec<MCPToolInfo>, String> {
        let result = self.send_request("tools/list", Some(serde_json::json!({})))?;
        
        let mut tools = Vec::new();
        if let Some(obj) = result.as_object() {
            if let Some(tools_arr) = obj.get("tools").and_then(|t| t.as_array()) {
                for tool in tools_arr {
                    if let (Some(name), Some(schema)) = (
                        tool.get("name").and_then(|n| n.as_str()),
                        tool.get("inputSchema"),
                    ) {
                        let description = tool.get("description")
                            .and_then(|d| d.as_str())
                            .unwrap_or("")
                            .to_string();
                        
                        tools.push(MCPToolInfo {
                            server: self.name.clone(),
                            name: name.to_string(),
                            description,
                            input_schema: schema.clone(),
                        });
                    }
                }
            }
        }
        
        self.tools = tools.clone();
        Ok(tools)
    }
    
    /// Call a tool with arguments.
    fn call_tool(&mut self, tool_name: &str, args: serde_json::Value) -> Result<serde_json::Value, String> {
        let params = serde_json::json!({
            "name": tool_name,
            "arguments": args,
        });
        
        let result = self.send_request("tools/call", Some(params))?;
        
        // Extract content from result
        if let Some(obj) = result.as_object() {
            if let Some(content) = obj.get("content") {
                // Content is an array of content items
                if let Some(arr) = content.as_array() {
                    let text_parts: Vec<String> = arr.iter()
                        .filter_map(|item| item.get("text").and_then(|t| t.as_str()))
                        .map(|s| s.to_string())
                        .collect();
                    return Ok(serde_json::json!({ "result": text_parts.join("\n") }));
                }
            }
        }
        
        Ok(result)
    }
    
    /// Check if process is still running.
    fn is_running(&mut self) -> bool {
        match &mut self.state {
            ServerState::Running { process, .. } => {
                process.try_wait().is_ok_and(|s| s.is_none())
            }
            ServerState::Stopped => false,
        }
    }
    
    /// Shutdown the server gracefully.
    fn shutdown(&mut self) {
        // Send shutdown notification
        let _ = self.send_notification("shutdown");
        
        // Wait for graceful exit
        let start = std::time::Instant::now();
        let timeout = Duration::from_secs(SHUTDOWN_WAIT_SECS);
        
        loop {
            match &mut self.state {
                ServerState::Running { process, .. } => {
                    if process.try_wait().is_ok_and(|s| s.is_some()) {
                        self.state = ServerState::Stopped;
                        return; // Process exited
                    }
                    if start.elapsed() >= timeout {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                ServerState::Stopped => return,
            }
        }
        
        // Force kill
        if let ServerState::Running { process, .. } = &mut self.state {
            #[cfg(unix)]
            {
                let pid = process.id();
                if pid > 0 {
                    // Send SIGTERM
                    let _ = unsafe { libc::kill(pid as i32, libc::SIGTERM) };
                    std::thread::sleep(Duration::from_millis(100));
                    // Send SIGKILL if still running
                    let _ = unsafe { libc::kill(pid as i32, libc::SIGKILL) };
                }
            }
            
            #[cfg(not(unix))]
            {
                let _ = process.kill();
            }
            
            let _ = process.wait();
        }
        
        self.state = ServerState::Stopped;
    }
}

// ==================== Manager ====================

/// Pending tool call awaiting approval.
#[derive(Debug)]
pub struct PendingToolCall {
    pub server: String,
    pub tool_name: String,
    pub args: serde_json::Value,
    pub request_id: String,
    /// Channel to send the result back to the streaming task.
    pub response_tx: Option<std::sync::mpsc::Sender<ToolApprovalResponse>>,
}

/// MCP server manager.
pub struct MCPManager {
    servers: HashMap<String, MCPServer>,
    pending_approvals: HashMap<String, PendingToolCall>,
    started: bool,
    /// Map tool name to server name for quick lookup.
    tool_to_server: HashMap<String, String>,
}

impl MCPManager {
    pub fn new() -> Self {
        Self {
            servers: HashMap::new(),
            pending_approvals: HashMap::new(),
            started: false,
            tool_to_server: HashMap::new(),
        }
    }
    
    /// Load config from file (`.tencode/mcp.json`, `.kiro/settings/mcp.json`, or global `~/.tencode/mcp.json`).
    fn load_config(root: &Path) -> Result<HashMap<String, MCPServerConfig>, String> {
        let tencode_path = root.join(".tencode/mcp.json");
        let kiro_path = root.join(".kiro/settings/mcp.json");
        let global_path = std::env::var("HOME")
            .ok()
            .map(|h| Path::new(&h).join(".tencode/mcp.json"));
        let path = if tencode_path.exists() {
            tencode_path
        } else if kiro_path.exists() {
            kiro_path
        } else if let Some(gp) = global_path.filter(|p| p.exists()) {
            gp
        } else {
            return Ok(HashMap::new());
        };
        
        let content = fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read mcp.json: {}", e))?;
        
        let config: MCPConfigFile = serde_json::from_str(&content)
            .map_err(|e| format!("Invalid mcp.json: {}", e))?;
        
        Ok(config.mcp_servers)
    }
    
    /// Start all enabled MCP servers.
    pub fn start_all(&mut self, root: &Path) -> Result<(), String> {
        if self.started {
            return Ok(());
        }
        
        let config = Self::load_config(root)?;
        
        let mut errors = Vec::new();
        
        for (name, server_config) in config {
            if server_config.disabled {
                continue;
            }
            
            // Try to spawn with retries
            let mut last_error = String::new();
            for attempt in 0..MAX_RETRIES {
                match MCPServer::spawn(&name, server_config.clone()) {
                    Ok(mut server) => {
                        // Run initialize handshake
                        match server.initialize() {
                            Ok(()) => {
                                // List tools
                                if let Err(e) = server.list_tools() {
                                    last_error = e;
                                    server.shutdown();
                                    continue;
                                }
                                self.servers.insert(name.clone(), server);
                                break;
                            }
                            Err(e) => {
                                last_error = e;
                                if let Some(s) = self.servers.get_mut(&name) {
                                    s.shutdown();
                                }
                            }
                        }
                    }
                    Err(e) => {
                        last_error = e;
                    }
                }
                
                // Exponential backoff before retry
                if attempt < MAX_RETRIES - 1 {
                    let delay = RETRY_BASE_DELAY_MS * (1 << attempt);
                    std::thread::sleep(Duration::from_millis(delay));
                }
            }
            
            // If all retries failed, record error
            if !self.servers.contains_key(&name) {
                errors.push(format!("MCP server '{}' failed after {} retries: {}", name, MAX_RETRIES, last_error));
            }
        }
        
        self.started = true;
        
        if !errors.is_empty() {
            return Err(errors.join("; "));
        }
        if self.servers.is_empty() {
            return Err(format!("No MCP servers configured (root={})", root.display()));
        }
        Ok(())
    }
    
    /// Stop all MCP servers gracefully.
    pub fn stop_all(&mut self) {
        for (_, server) in self.servers.drain() {
            let mut server = server;
            server.shutdown();
        }
        self.started = false;
    }
    
    /// List all available tools from all servers.
    pub fn list_tools(&mut self) -> Vec<MCPToolInfo> {
        // Rebuild tool_to_server map
        self.tool_to_server.clear();
        for (server_name, server) in &self.servers {
            for tool in &server.tools {
                self.tool_to_server.insert(tool.name.clone(), server_name.clone());
            }
        }
        self.servers.values().flat_map(|s| s.tools.clone()).collect()
    }
    
    /// Call a tool on a specific server.
    pub fn call_tool(&mut self, server_name: &str, tool_name: &str, args: serde_json::Value) -> Result<serde_json::Value, String> {
        let server = self.servers.get_mut(server_name)
            .ok_or_else(|| format!("MCP server '{}' not found", server_name))?;
        
        server.call_tool(tool_name, args)
    }
    
    /// Add a pending approval.
    pub fn add_pending_approval(&mut self, request_id: String, pending: PendingToolCall) {
        self.pending_approvals.insert(request_id, pending);
    }
    
    /// Respond to a pending approval.
    pub fn respond_approval(&mut self, request_id: &str, _approved: bool) -> Option<PendingToolCall> {
        self.pending_approvals.remove(request_id)
    }
    
    /// Find which server provides a tool.
    pub fn find_tool_server(&self, tool_name: &str) -> Option<&str> {
        self.tool_to_server.get(tool_name).map(String::as_str)
    }
    
    /// Create a pending tool call with response channel.
    pub fn create_pending_tool_call(
        &mut self,
        request_id: String,
        tool_call: ToolCall,
        response_tx: std::sync::mpsc::Sender<ToolApprovalResponse>,
    ) -> Result<(), String> {
        let server_name = self.find_tool_server(&tool_call.name)
            .ok_or_else(|| format!("Tool '{}' not found in any MCP server", tool_call.name))?
            .to_string();
        
        let pending = PendingToolCall {
            server: server_name,
            tool_name: tool_call.name.clone(),
            args: tool_call.arguments.clone(),
            request_id: request_id.clone(),
            response_tx: Some(response_tx),
        };
        
        self.pending_approvals.insert(request_id, pending);
        Ok(())
    }
    
    /// Handle approval response from frontend.
    pub fn handle_approval_response(&mut self, request_id: &str, approved: bool) -> Result<(), String> {
        let pending = self.pending_approvals.remove(request_id)
            .ok_or_else(|| format!("No pending approval for request '{}'", request_id))?;
        
        if let Some(tx) = pending.response_tx {
            if approved {
                // Execute the tool
                let result = self.call_tool(&pending.server, &pending.tool_name, pending.args);
                let response = match result {
                    Ok(value) => ToolApprovalResponse {
                        approved: true,
                        result: Some(value),
                        error: None,
                    },
                    Err(e) => ToolApprovalResponse {
                        approved: true,
                        result: None,
                        error: Some(e),
                    },
                };
                let _ = tx.send(response);
            } else {
                // Denied
                let _ = tx.send(ToolApprovalResponse {
                    approved: false,
                    result: None,
                    error: Some("Tool call denied by user".to_string()),
                });
            }
        }
        
        Ok(())
    }
    
    /// Check if a server is running.
    #[allow(dead_code)]
    pub fn is_server_running(&mut self, name: &str) -> bool {
        self.servers.get_mut(name).is_some_and(|s| s.is_running())
    }
}

impl Default for MCPManager {
    fn default() -> Self {
        Self::new()
    }
}

// ==================== Tests ====================

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;
    use std::fs;

    fn test_dir(name: &str) -> std::path::PathBuf {
        let tmp = env::temp_dir().join("tencode-test").join(name);
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        tmp
    }

    #[test]
    fn test_load_config_missing_file() {
        let tmp = test_dir("mcp_missing");
        let config = MCPManager::load_config(&tmp).unwrap();
        assert!(config.is_empty());
    }

    #[test]
    fn test_load_config_valid() {
        let tmp = test_dir("mcp_valid");
        let settings_dir = tmp.join(".kiro/settings");
        fs::create_dir_all(&settings_dir).unwrap();
        
        let config_content = r#"{
            "mcp_servers": {
                "test-server": {
                    "command": "node",
                    "args": ["server.js"],
                    "env": {},
                    "disabled": false
                }
            }
        }"#;
        
        fs::write(settings_dir.join("mcp.json"), config_content).unwrap();
        
        let config = MCPManager::load_config(&tmp).unwrap();
        assert_eq!(config.len(), 1);
        assert!(config.contains_key("test-server"));
        assert_eq!(config["test-server"].command, "node");
        assert!(!config["test-server"].disabled);
    }

    #[test]
    fn test_load_config_disabled() {
        let tmp = test_dir("mcp_disabled");
        let settings_dir = tmp.join(".kiro/settings");
        fs::create_dir_all(&settings_dir).unwrap();
        
        let config_content = r#"{
            "mcp_servers": {
                "disabled-server": {
                    "command": "node",
                    "args": [],
                    "disabled": true
                }
            }
        }"#;
        
        fs::write(settings_dir.join("mcp.json"), config_content).unwrap();
        
        let config = MCPManager::load_config(&tmp).unwrap();
        assert!(config["disabled-server"].disabled);
    }

    #[test]
    fn test_manager_new() {
        let manager = MCPManager::new();
        assert!(!manager.started);
        assert!(manager.servers.is_empty());
        assert!(manager.tool_to_server.is_empty());
    }

    #[test]
    fn test_tool_info_serialization() {
        let tool = MCPToolInfo {
            server: "test".to_string(),
            name: "echo".to_string(),
            description: "Echo tool".to_string(),
            input_schema: serde_json::json!({"type": "object"}),
        };
        
        let json = serde_json::to_string(&tool).unwrap();
        assert!(json.contains("\"server\":\"test\""));
        assert!(json.contains("\"name\":\"echo\""));
    }
}
