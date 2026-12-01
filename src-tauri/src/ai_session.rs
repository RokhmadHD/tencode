//! AI session module.
//!
//! Sessions stored in `<root>/.tencode/ai-sessions/<id>.json`
//! Max session size: 10 MB

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

/// Maximum session file size (10 MB).
const MAX_SESSION_SIZE: usize = 10 * 1024 * 1024;

/// Full session with messages.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AISession {
    /// UUID v4.
    pub id: String,
    /// Auto-generated from first message.
    pub title: String,
    /// "ollama" | "openai".
    pub provider: String,
    /// Model name.
    pub model: String,
    /// Unix timestamp (ms).
    pub created: u64,
    /// Message history.
    pub messages: Vec<AIMessage>,
    /// Context items attached to session.
    #[serde(default)]
    pub context: Vec<AIContextItem>,
    /// Approximate token count.
    #[serde(default)]
    pub token_count: u64,
    /// Last compact timestamp.
    #[serde(default)]
    pub compacted_at: Option<u64>,
}

/// A message in a session.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AIMessage {
    /// "user" | "assistant" | "system".
    pub role: String,
    /// Message content.
    pub content: String,
    /// Unix timestamp (ms).
    pub timestamp: u64,
}

/// Context item attached to a session.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AIContextItem {
    /// "file" | "terminal" | "selection".
    pub kind: String,
    /// File path (for file/selection).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Content snippet.
    pub content: String,
    /// Line range start (1-based).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_start: Option<u32>,
    /// Line range end (1-based).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_end: Option<u32>,
}

/// Session metadata (without full messages).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AISessionMeta {
    pub id: String,
    pub title: String,
    pub provider: String,
    pub model: String,
    pub created: u64,
    /// Message count.
    pub message_count: usize,
}

impl From<&AISession> for AISessionMeta {
    fn from(session: &AISession) -> Self {
        Self {
            id: session.id.clone(),
            title: session.title.clone(),
            provider: session.provider.clone(),
            model: session.model.clone(),
            created: session.created,
            message_count: session.messages.len(),
        }
    }
}

/// Validate session ID: no path separators, no traversal, no empty.
fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty() {
        return Err("Session ID cannot be empty".to_string());
    }
    if id.contains('/') || id.contains('\\') {
        return Err("Session ID cannot contain path separators".to_string());
    }
    if id == "." || id == ".." {
        return Err("Invalid session ID".to_string());
    }
    if id.len() > 64 {
        return Err("Session ID too long (max 64)".to_string());
    }
    // Only allow alphanumeric, hyphen, underscore
    if !id.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_') {
        return Err("Session ID can only contain alphanumeric, hyphen, underscore".to_string());
    }
    Ok(())
}

fn sessions_dir(root: &Path) -> std::path::PathBuf {
    root.join(".tencode").join("ai-sessions")
}

fn session_path(root: &Path, id: &str) -> std::path::PathBuf {
    sessions_dir(root).join(format!("{}.json", id))
}

fn ensure_parent(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// List all sessions (metadata only).
pub fn list_sessions(root: &Path) -> Result<Vec<AISessionMeta>, String> {
    let dir = sessions_dir(root);
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut metas: Vec<AISessionMeta> = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| format!("Failed to read sessions directory: {}", e))? {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        // Only process .json files
        if path.extension().map_or(false, |e| e == "json") {
            // Read with size limit
            let metadata = match fs::metadata(&path) {
                Ok(m) => m,
                Err(_) => continue,
            };
            if metadata.len() as usize > MAX_SESSION_SIZE {
                continue; // Skip oversized files
            }
            // Try to parse as session
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(session) = serde_json::from_str::<AISession>(&raw) {
                    metas.push(AISessionMeta::from(&session));
                }
            }
        }
    }
    // Sort by created descending (newest first)
    metas.sort_by(|a, b| b.created.cmp(&a.created));
    Ok(metas)
}

/// Load a session by ID.
pub fn load_session(root: &Path, id: &str) -> Result<AISession, String> {
    validate_id(id)?;
    let path = session_path(root, id);
    if !path.exists() {
        return Err(format!("Session '{}' not found", id));
    }
    // Check size before reading
    let metadata = fs::metadata(&path).map_err(|e| format!("Failed to read session: {}", e))?;
    if metadata.len() as usize > MAX_SESSION_SIZE {
        return Err(format!("Session '{}' exceeds maximum size ({} bytes)", id, MAX_SESSION_SIZE));
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("Failed to read session: {}", e))?;
    serde_json::from_str(&raw).map_err(|e| format!("Invalid session file: {}", e))
}

/// Save a session.
pub fn save_session(root: &Path, session: &AISession) -> Result<(), String> {
    validate_id(&session.id)?;
    // Validate size before writing
    let raw = serde_json::to_string_pretty(session).map_err(|e| format!("Failed to serialize session: {}", e))?;
    if raw.len() > MAX_SESSION_SIZE {
        return Err(format!("Session exceeds maximum size ({} bytes)", MAX_SESSION_SIZE));
    }
    let path = session_path(root, &session.id);
    ensure_parent(&path)?;
    fs::write(&path, raw).map_err(|e| format!("Failed to write session: {}", e))
}

/// Delete a session by ID.
pub fn delete_session(root: &Path, id: &str) -> Result<(), String> {
    validate_id(id)?;
    let path = session_path(root, id);
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("Failed to delete session: {}", e))?;
    }
    Ok(())
}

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

    fn make_session(id: &str) -> AISession {
        AISession {
            id: id.to_string(),
            title: "Test session".to_string(),
            provider: "ollama".to_string(),
            model: "llama3.2".to_string(),
            created: 1700000000000,
            messages: vec![AIMessage {
                role: "user".to_string(),
                content: "Hello".to_string(),
                timestamp: 1700000000000,
            }],
            context: vec![],
            token_count: 10,
            compacted_at: None,
        }
    }

    #[test]
    fn test_validate_id_ok() {
        assert!(validate_id("abc123").is_ok());
        assert!(validate_id("session-with-hyphens").is_ok());
        assert!(validate_id("session_with_underscores").is_ok());
    }

    #[test]
    fn test_validate_id_rejects_path_sep() {
        assert!(validate_id("abc/def").is_err());
        assert!(validate_id("abc\\def").is_err());
    }

    #[test]
    fn test_validate_id_rejects_traversal() {
        assert!(validate_id(".").is_err());
        assert!(validate_id("..").is_err());
    }

    #[test]
    fn test_validate_id_rejects_special() {
        assert!(validate_id("abc:def").is_err());
        assert!(validate_id("abc def").is_err());
    }

    #[test]
    fn test_roundtrip() {
        let tmp = test_dir("ai_session_roundtrip");
        let session = make_session("test-session-1");
        save_session(&tmp, &session).unwrap();
        let loaded = load_session(&tmp, "test-session-1").unwrap();
        assert_eq!(loaded.id, "test-session-1");
        assert_eq!(loaded.messages.len(), 1);
    }

    #[test]
    fn test_list_sessions() {
        let tmp = test_dir("ai_session_list");
        let s1 = make_session("session-1");
        let mut s2 = make_session("session-2");
        s2.created = 1700000001000; // Newer
        save_session(&tmp, &s1).unwrap();
        save_session(&tmp, &s2).unwrap();
        let list = list_sessions(&tmp).unwrap();
        assert_eq!(list.len(), 2);
        // Newest first
        assert_eq!(list[0].id, "session-2");
        assert_eq!(list[1].id, "session-1");
    }

    #[test]
    fn test_delete_session() {
        let tmp = test_dir("ai_session_delete");
        let session = make_session("to-delete");
        save_session(&tmp, &session).unwrap();
        delete_session(&tmp, "to-delete").unwrap();
        assert!(load_session(&tmp, "to-delete").is_err());
    }

    #[test]
    fn test_size_limit() {
        let tmp = test_dir("ai_session_size");
        let mut session = make_session("large");
        // Create a session that exceeds the size limit
        session.messages.push(AIMessage {
            role: "user".to_string(),
            content: "x".repeat(MAX_SESSION_SIZE + 1000),
            timestamp: 0,
        });
        let result = save_session(&tmp, &session);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("exceeds maximum size"));
    }

    #[test]
    fn test_missing_session() {
        let tmp = test_dir("ai_session_missing");
        let result = load_session(&tmp, "nonexistent");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not found"));
    }
}
