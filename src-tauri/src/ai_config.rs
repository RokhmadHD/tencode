//! AI configuration module.
//!
//! Config file: `<root>/.tencode/ai-config.json`
//! API key file: `<root>/.tencode/.ai-key` (0600 on Unix)

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

/// AI provider configuration (stored in ai-config.json).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AIConfig {
    /// "ollama" | "openai"
    pub provider: String,
    /// Ollama server URL.
    #[serde(default = "default_ollama_url")]
    pub ollama_url: String,
    /// Ollama model name.
    #[serde(default = "default_ollama_model")]
    pub ollama_model: String,
    /// OpenAI-compatible API URL.
    #[serde(default = "default_openai_url")]
    pub openai_url: String,
    /// OpenAI model name.
    #[serde(default = "default_openai_model")]
    pub openai_model: String,
}

fn default_ollama_url() -> String {
    "http://localhost:11434".to_string()
}

fn default_ollama_model() -> String {
    "llama3.2".to_string()
}

fn default_openai_url() -> String {
    "https://api.openai.com/v1".to_string()
}

fn default_openai_model() -> String {
    "gpt-4o-mini".to_string()
}

impl Default for AIConfig {
    fn default() -> Self {
        Self {
            provider: "ollama".to_string(),
            ollama_url: default_ollama_url(),
            ollama_model: default_ollama_model(),
            openai_url: default_openai_url(),
            openai_model: default_openai_model(),
        }
    }
}

/// Public config sent to frontend (no API key).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AIConfigPublic {
    pub provider: String,
    pub ollama_url: String,
    pub ollama_model: String,
    pub openai_url: String,
    pub openai_model: String,
    /// Indicator that an OpenAI key is stored.
    pub has_openai_key: bool,
}

impl AIConfig {
    /// Load config from `<root>/.tencode/ai-config.json`.
    /// Returns default config if file doesn't exist.
    pub fn load(root: &Path) -> Result<Self, String> {
        let path = config_path(root);
        if !path.exists() {
            return Ok(Self::default());
        }
        let raw = fs::read_to_string(&path).map_err(|e| format!("Failed to read AI config: {}", e))?;
        let mut config: Self = serde_json::from_str(&raw)
            .map_err(|e| format!("Invalid AI config: {}", e))?;
        // Apply defaults for missing fields
        if config.ollama_url.is_empty() {
            config.ollama_url = default_ollama_url();
        }
        if config.ollama_model.is_empty() {
            config.ollama_model = default_ollama_model();
        }
        if config.openai_url.is_empty() {
            config.openai_url = default_openai_url();
        }
        if config.openai_model.is_empty() {
            config.openai_model = default_openai_model();
        }
        Ok(config)
    }

    /// Save config to `<root>/.tencode/ai-config.json`.
    pub fn save(&self, root: &Path) -> Result<(), String> {
        let path = config_path(root);
        ensure_parent(&path)?;
        let raw = serde_json::to_string_pretty(self).map_err(|e| format!("Failed to serialize AI config: {}", e))?;
        fs::write(&path, raw).map_err(|e| format!("Failed to write AI config: {}", e))
    }

    /// Load API key from `<root>/.tencode/.ai-key`.
    /// Returns None if file doesn't exist.
    pub fn load_api_key(root: &Path) -> Result<Option<String>, String> {
        let path = key_path(root);
        if !path.exists() {
            return Ok(None);
        }
        let key = fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read API key: {}", e))?;
        Ok(Some(key.trim().to_string()))
    }

    /// Save API key to `<root>/.tencode/.ai-key` with secure permissions.
    pub fn save_api_key(root: &Path, key: &str) -> Result<(), String> {
        let path = key_path(root);
        ensure_parent(&path)?;
        fs::write(&path, key).map_err(|e| format!("Failed to write API key: {}", e))?;
        // Set secure permissions on Unix
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600))
                .map_err(|e| format!("Failed to set API key permissions: {}", e))?;
        }
        Ok(())
    }

    /// Delete API key file.
    pub fn delete_api_key(root: &Path) -> Result<(), String> {
        let path = key_path(root);
        if path.exists() {
            fs::remove_file(&path).map_err(|e| format!("Failed to delete API key: {}", e))?;
        }
        Ok(())
    }

    /// Convert to public config (without API key).
    pub fn to_public(&self, root: &Path) -> Result<AIConfigPublic, String> {
        let has_openai_key = Self::load_api_key(root)?.is_some();
        Ok(AIConfigPublic {
            provider: self.provider.clone(),
            ollama_url: self.ollama_url.clone(),
            ollama_model: self.ollama_model.clone(),
            openai_url: self.openai_url.clone(),
            openai_model: self.openai_model.clone(),
            has_openai_key,
        })
    }
}

fn config_path(root: &Path) -> std::path::PathBuf {
    root.join(".tencode").join("ai-config.json")
}

fn key_path(root: &Path) -> std::path::PathBuf {
    root.join(".tencode").join(".ai-key")
}

fn ensure_parent(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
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

    #[test]
    fn test_default_config() {
        let config = AIConfig::default();
        assert_eq!(config.provider, "ollama");
        assert_eq!(config.ollama_url, "http://localhost:11434");
        assert_eq!(config.ollama_model, "llama3.2");
    }

    #[test]
    fn test_roundtrip() {
        let tmp = test_dir("ai_config_roundtrip");
        let config = AIConfig {
            provider: "openai".to_string(),
            ollama_url: "http://localhost:11434".to_string(),
            ollama_model: "llama3.2".to_string(),
            openai_url: "https://api.openai.com/v1".to_string(),
            openai_model: "gpt-4o".to_string(),
        };
        config.save(&tmp).unwrap();
        let loaded = AIConfig::load(&tmp).unwrap();
        assert_eq!(loaded.provider, "openai");
        assert_eq!(loaded.openai_model, "gpt-4o");
    }

    #[test]
    fn test_missing_file_returns_default() {
        let tmp = test_dir("ai_config_missing");
        let config = AIConfig::load(&tmp).unwrap();
        assert_eq!(config.provider, "ollama");
    }

    #[test]
    fn test_api_key_roundtrip() {
        let tmp = test_dir("ai_config_key");
        AIConfig::save_api_key(&tmp, "sk-test-123").unwrap();
        let key = AIConfig::load_api_key(&tmp).unwrap();
        assert_eq!(key, Some("sk-test-123".to_string()));
    }

    #[test]
    fn test_api_key_secure_permissions() {
        let tmp = test_dir("ai_config_perms");
        AIConfig::save_api_key(&tmp, "sk-secret").unwrap();
        let path = tmp.join(".tencode").join(".ai-key");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn test_public_config_no_key() {
        let tmp = test_dir("ai_config_public_no");
        let config = AIConfig::default();
        let public = config.to_public(&tmp).unwrap();
        assert!(!public.has_openai_key);
    }

    #[test]
    fn test_public_config_with_key() {
        let tmp = test_dir("ai_config_public_yes");
        AIConfig::save_api_key(&tmp, "sk-test").unwrap();
        let config = AIConfig::default();
        let public = config.to_public(&tmp).unwrap();
        assert!(public.has_openai_key);
    }
}
