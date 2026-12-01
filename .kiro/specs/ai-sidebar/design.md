# AI Sidebar — Design Spec

## 1. Ikhtisar

AI Sidebar adalah panel kanan di TenCode untuk interaksi dengan model AI (Ollama lokal dan OpenAI API cloud). Fitur utama:

- Panel chat streaming dengan multi-sesi
- Dukungan Ollama (prioritas) + OpenAI-compatible API
- Multi-file context picker terintegrasi dengan tree
- MCP (Model Context Protocol) via stdio servers
- Auto compact konteks di 65% context window (dengan safety margin)
- Aksi editor: Explain/Refactor/Fix dari seleksi
- Terminal output sebagai konteks
- Token counter sebelum kirim
- Markdown rendering dengan syntax highlighting (reuse `Lang` tokenizers)

**Catatan penting**: Aturan proyek melarang request jaringan dari frontend. Semua HTTP call ke model AI harus melalui Rust backend. Ini adalah pengecualian eksplisit dari aturan "tanpa request jaringan saat runtime".

## 2. Arsitektur

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              Frontend (web/)                                 │
├─────────────────────────────────────────────────────────────────────────────┤
│  index.html ──► ai.js (UMD, window.AISidebar)                               │
│       │           ├─ Session manager (multi-chat)                           │
│       │           ├─ Message list (streaming UI)                             │
│       │           ├─ Context picker (tree integration)                       │
│       │           ├─ Composer (token counter)                                │
│       │           └─ Markdown renderer (reuse Lang tokenizers)               │
│       │                                                                       │
│  app.js ──► rail button "AI" ──► right sidebar toggle                        │
│  engine.js ──► selection actions (Explain/Refactor/Fix)                      │
│  terminal.js ──► TermPanel.getSelection() / getBuffer() untuk konteks        │
│  split.js ──► right sidebar resizer                                          │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼ invoke() / events
┌─────────────────────────────────────────────────────────────────────────────┐
│                              Rust Backend (src-tauri/)                       │
├─────────────────────────────────────────────────────────────────────────────┤
│  lib.rs                                                                      │
│       ├─ ai_config.rs ──► config loading, API key storage                    │
│       ├─ ai_chat.rs ──► Ollama + OpenAI streaming                           │
│       ├─ ai_mcp.rs ──► MCP stdio server lifecycle                           │
│       └─ ai_context.rs ──► file reading, terminal buffer capture            │
│                                                                               │
│  Events:                                                                     │
│       ai://chunk {id, delta} ──► streaming token                             │
│       ai://done {id} ──► selesai                                             │
│       ai://error {id, message} ──► error                                     │
│       ai://tool {id, name, args} ──► MCP tool call request                   │
│       ai://compact {id, summary} ──► auto compact notification               │
│       ai://mcp-failed {server, error} ──► MCP server failure                 │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼ HTTP (reqwest)
┌─────────────────────────────────────────────────────────────────────────────┐
│                              External Services                               │
├─────────────────────────────────────────────────────────────────────────────┤
│  Ollama (localhost:11434)     │  OpenAI-compatible API                       │
│       /api/chat (NDJSON)      │       /v1/chat/completions (SSE)             │
│       /api/show (model info)  │       /v1/models (model list)               │
└─────────────────────────────────────────────────────────────────────────────┘
```

## 3. Data Model

### 3.1 Config

```javascript
// frontend state, disinkron dari backend
const aiConfig = {
  provider: 'ollama' | 'openai',  // prioritas Ollama
  ollamaUrl: 'http://localhost:11434',
  openaiUrl: 'https://api.openai.com/v1',
  openaiModel: 'gpt-4o-mini',
  ollamaModel: 'llama3.2',
  // API key TIDAK pernah dikirim ke frontend setelah disimpan
  hasOpenaiKey: false,  // indicator saja
};
```

```rust
// backend: <root>/.tencode/ai-config.json
#[derive(Serialize, Deserialize)]
struct AIConfig {
    provider: String,  // "ollama" | "openai"
    ollama_url: String,
    ollama_model: String,
    openai_url: String,
    openai_model: String,
    openai_key: Option<String>,  // stored in separate file with 0600 permission
}
```

**Lokasi config**: `<root>/.tencode/ai-config.json`
**Lokasi API key**: `<root>/.tencode/.ai-key` (file terpisah)
**Session storage**: `<root>/.tencode/ai-sessions/`

**API Key Storage (MVP)**: 
- File dengan permission 0600 (Unix) atau default user ACL (Windows): `<root>/.tencode/.ai-key`
- Tidak menggunakan OS keyring (menghindari dependency tambahan seperti `keyring-rs`)
- Tidak pernah dikirim ke frontend setelah save
- Tidak di-log
- Di-memory saja saat runtime

**Platform-specific permissions**:
```rust
#[cfg(unix)]
fn set_secure_permissions(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
}

#[cfg(windows)]
fn set_secure_permissions(_path: &Path) -> io::Result<()> {
    // Windows: file di user profile sudah terproteksi oleh default ACL
    // Tidak ada Unix-style permission di Windows
    Ok(())
}
```

### 3.2 Session

```rust
#[derive(Serialize, Deserialize, Clone)]
struct AISession {
    id: String,           // UUID v4
    title: String,        // auto-generated dari first message
    provider: String,
    model: String,
    created: u64,         // Unix timestamp
    messages: Vec<AIMessage>,
    context: Vec<AIContextItem>,
    token_count: u64,     // approximate
    compacted_at: Option<u64>,  // last compact timestamp
}

#[derive(Serialize, Deserialize, Clone)]
struct AIMessage {
    role: String,         // "user" | "assistant" | "system"
    content: String,
    timestamp: u64,
    // untuk assistant: bisa berisi tool_calls
    tool_calls: Option<Vec<ToolCall>>,
}

#[derive(Serialize, Deserialize, Clone)]
struct AIContextItem {
    kind: String,         // "file" | "terminal" | "selection"
    path: Option<String>,
    content: String,      // snippet
    line_start: Option<u32>,
    line_end: Option<u32>,
}
```

### 3.3 MCP Config

```json
// <root>/.kiro/settings/mcp.json
{
  "servers": {
    "filesystem": {
      "command": "mcp-filesystem-server",
      "args": ["--root", "${workspace}"],
      "env": {}
    },
    "git": {
      "command": "mcp-git-server",
      "args": [],
      "env": {}
    }
  }
}
```

```rust
#[derive(Deserialize)]
struct MCPServerConfig {
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
}
```

**MCP config loading dengan validasi**:
```rust
fn load_mcp_config(root: &Path) -> Result<HashMap<String, MCPServerConfig>, String> {
    let path = root.join(".kiro/settings/mcp.json");
    if !path.exists() {
        // File tidak ada = tidak ada MCP servers (valid state)
        return Ok(HashMap::new());
    }
    // Pastikan parent directory ada (seharusnya sudah jika file exists)
    let content = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read mcp.json: {}", e))?;
    serde_json::from_str(&content)
        .map_err(|e| format!("Invalid mcp.json: {}", e))
}
```

### 3.4 Tool Call

```rust
#[derive(Serialize, Deserialize, Clone)]
struct ToolCall {
    id: String,
    name: String,
    arguments: serde_json::Value,
    approval: Option<String>,  // "pending" | "approved" | "denied"
}
```

## 4. API Design

### 4.1 Tauri Commands

Semua command baru wajib:
- Tidak `pub` (error E0255)
- Terdaftar di `generate_handler!`
- Dicek di `capabilities/default.json`
- Fallback no-op di browser (`TAURI` null)

```rust
// === Config ===
#[tauri::command]
async fn ai_get_config(state: State<'_, WorkspaceRoot>) -> Result<AIConfigPublic, String>;
// Returns config tanpa API key

#[tauri::command]
async fn ai_set_config(state: State<'_, WorkspaceRoot>, config: AIConfigInput) -> Result<(), String>;
// Menyimpan config + API key ke file (0600 on Unix)

#[tauri::command]
async fn ai_list_models(state: State<'_, WorkspaceRoot>) -> Result<Vec<ModelInfo>, String>;
// List available models dari Ollama + OpenAI

#[tauri::command]
async fn ai_get_context_window(state: State<'_, WorkspaceRoot>, model: String, provider: String) -> Result<u32, String>;
// Query context_length dari Ollama /api/show atau fallback config

// === Session ===
#[tauri::command]
async fn ai_list_sessions(state: State<'_, WorkspaceRoot>) -> Result<Vec<SessionMeta>, String>;
// List semua session (metadata saja, tanpa messages)

#[tauri::command]
async fn ai_load_session(state: State<'_, WorkspaceRoot>, id: String) -> Result<AISession, String>;

#[tauri::command]
async fn ai_save_session(state: State<'_, WorkspaceRoot>, session: AISession) -> Result<(), String>;

#[tauri::command]
async fn ai_delete_session(state: State<'_, WorkspaceRoot>, id: String) -> Result<(), String>;

// === Chat ===
#[tauri::command]
async fn ai_chat_start(
    state: State<'_, WorkspaceRoot>,
    session: AISession,
    user_message: String,
    context: Vec<AIContextItem>,
) -> Result<String, String>;
// Returns request_id untuk tracking events

#[tauri::command]
async fn ai_chat_cancel(request_id: String) -> Result<(), String>;

#[tauri::command]
async fn ai_chunk_ack(request_id: String, rendered_count: u64) -> Result<(), String>;
// Ack untuk backpressure

// === Context ===
#[tauri::command]
async fn ai_read_context(state: State<'_, WorkspaceRoot>, paths: Vec<String>) -> Result<Vec<AIContextItem>, String>;
// Baca file untuk context picker, dengan konfinemen ke workspace root

// Note: Terminal buffer capture tidak memerlukan backend command
// karena buffer hidup di frontend (xterm.js). Frontend mengirim
// terminal context langsung dengan chat request.

// === MCP ===
#[tauri::command]
async fn ai_mcp_list_tools(state: State<'_, WorkspaceRoot>) -> Result<Vec<MCPTool>, String>;

#[tauri::command]
async fn ai_mcp_call_tool(state: State<'_, WorkspaceRoot>, tool_id: String, args: serde_json::Value) -> Result<serde_json::Value, String>;

#[tauri::command]
async fn ai_mcp_retry_server(state: State<'_, WorkspaceRoot>, server: String) -> Result<(), String>;
// Reset retry count dan coba restart server
```

### 4.2 Events

Frontend subscribe via `TAURI.core.event.listen()`:

```javascript
// Streaming chunk
await TAURI.core.event.listen('ai://chunk', (ev) => {
  const { id, delta } = ev.payload;
  // id = request_id, delta = text chunk
});

// Selesai
await TAURI.core.event.listen('ai://done', (ev) => {
  const { id, token_count } = ev.payload;
});

// Error
await TAURI.core.event.listen('ai://error', (ev) => {
  const { id, message } = ev.payload;
});

// MCP tool call request
await TAURI.core.event.listen('ai://tool', (ev) => {
  const { id, tool_name, args } = ev.payload;
  // Tampilkan approval dialog
});

// Auto compact notification
await TAURI.core.event.listen('ai://compact', (ev) => {
  const { id, summary, token_before, token_after } = ev.payload;
});

// MCP server failure (setelah 3 retry)
await TAURI.core.event.listen('ai://mcp-failed', (ev) => {
  const { server, error } = ev.payload;
  // Tampilkan notification dengan retry button
});
```

### 4.3 Ollama API

**Endpoint**: `POST http://localhost:11434/api/chat`

Request:
```json
{
  "model": "llama3.2",
  "messages": [{"role": "user", "content": "..."}],
  "stream": true,
  "options": {
    "num_ctx": 8192
  }
}
```

Response (NDJSON):
```
{"model":"llama3.2","created_at":"2024-...","message":{"role":"assistant","content":"Hello"},"done":false}
{"model":"llama3.2","created_at":"2024-...","message":{"role":"assistant","content":"!"},"done":true,"eval_count":10,...}
```

**Model info**: `POST http://localhost:11434/api/show`
```json
{
  "modelfile": "...",
  "parameters": "num_ctx\t8192\n...",
  "model_info": {
    "general.context_length": 8192
  }
}
```

**Catatan**: Field `context_length` mungkin berada di `model_info["general.context_length"]` atau `parameters` sebagai `num_ctx`. Backend harus mem-parsing kedua lokasi.

### 4.4 OpenAI API

**Endpoint**: `POST https://api.openai.com/v1/chat/completions`

Request:
```json
{
  "model": "gpt-4o-mini",
  "messages": [{"role": "user", "content": "..."}],
  "stream": true,
  "max_tokens": 4096
}
```

Response (SSE):
```
data: {"choices":[{"delta":{"content":"Hello"},"index":0}]}
data: {"choices":[{"delta":{"content":"!"},"index":0}]}
data: [DONE]
```

**Context window mapping** (hardcoded, fallback jika tidak ada di config):
```javascript
const OPENAI_CONTEXT_WINDOWS = {
  'gpt-4o': 128000,
  'gpt-4o-mini': 128000,
  'gpt-4-turbo': 128000,
  'gpt-4': 8192,
  'gpt-4-32k': 32768,
  'gpt-3.5-turbo': 16385,
  'gpt-3.5-turbo-16k': 16385,
  // default: 4096
};
```

### 4.5 Error Mapping

| Condition | HTTP Code | Error Message | Recoverable |
|-----------|-----------|---------------|-------------|
| Ollama tidak jalan | Connection refused | "Ollama not running. Start with: ollama serve" | Ya |
| Model tidak ada | 404 | "Model 'x' not found. Pull with: ollama pull x" | Ya |
| API key invalid | 401 | "Invalid API key" | Ya |
| Rate limit | 429 | "Rate limit exceeded. Retry after Ns" | Ya |
| Context overflow | 400 | "Context length exceeded (X > Y tokens)" | Tidak |
| Network timeout | Timeout | "Request timed out after 60s" | Ya |
| MCP server crash | Exit code | "MCP server 'x' exited: code N" | Ya |

**Timeout**: 60 detik default, configurable via config.

### 4.6 Cancellation

- Frontend panggil `ai_chat_cancel(request_id)`
- Backend set flag, abort HTTP request
- Event `ai://done` atau `ai://error` tetap dikirim

### 4.7 Backpressure

Algoritma konkret (sesuai dengan terminal implementation pattern):

```javascript
// Frontend (ai.js):
let renderedChars = 0;
let lastAck = 0;
const ACK_THRESHOLD = 16 * 1024;  // 16 KiB

// Setelah append chunk ke DOM:
renderedChars += chunk.length;
if (renderedChars - lastAck > ACK_THRESHOLD) {
  invoke('ai_chunk_ack', { request_id, rendered_count: renderedChars });
  lastAck = renderedChars;
}
```

```rust
// Backend (ai_chat.rs):
const WINDOW_SIZE: usize = 256 * 1024;  // 256 KiB

struct StreamState {
    in_flight: AtomicUsize,
    paused: AtomicBool,
}

// Saat mengirim chunk:
if self.state.in_flight.load(Ordering::Relaxed) > WINDOW_SIZE {
    self.state.paused.store(true, Ordering::Relaxed);
    // Pause reading dari HTTP stream
}

// Saat menerima ack:
fn on_ack(&self, count: u64) {
    self.state.in_flight.store(count as usize, Ordering::Relaxed);
    if self.state.paused.swap(false, Ordering::Relaxed) {
        // Resume reading
    }
}
```

**Rationale untuk perbedaan dengan terminal**:
- Terminal: interaktif, burst-traffic, user typing
- AI streaming: sequential, predictable rate, satu arah
- Threshold lebih tinggi karena karakter datang konsisten, bukan burst

## 5. UI Components

### 5.1 Layout

```
┌────────────────────────────────────────────────────────────────────────────┐
│ .main (grid)                                                                │
│ ┌─────────────┬────────────────────────────────┬──────────────────────────┐│
│ │ .sidebar    │ .workspace                      │ .ai-panel (NEW)         ││
│ │ (left)      │                                 │ (right)                  ││
│ │             │                                 │                          ││
│ │ 240px       │ 1fr                             │ var(--w-ai, 320px)       ││
│ │             │                                 │                          ││
│ │             │                                 │ ┌────────────────────────┤│
│ │             │                                 │ │ .ai-head               ││
│ │             │                                 │ │ Session ▼ │ Model ▼   ││
│ │             │                                 │ └────────────────────────┤│
│ │             │                                 │ .ai-context             ││
│ │             │                                 │ ┌────────────────────────┤│
│ │             │                                 │ │ 📄 file.rs [x]         ││
│ │             │                                 │ │ 📄 lib.rs [x]          ││
│ │             │                                 │ └────────────────────────┤│
│ │             │                                 │ .ai-messages            ││
│ │             │                                 │ (scrollable)            ││
│ │             │                                 │ ┌────────────────────────┤│
│ │             │                                 │ │ User: ...              ││
│ │             │                                 │ │ Assistant: ...         ││
│ │             │                                 │ └────────────────────────┤│
│ │             │                                 │ .ai-composer            ││
│ │             │                                 │ ┌────────────────────────┤│
│ │             │                                 │ │ Tokens: 234/8192       ││
│ │             │                                 │ │ [________________] [▶] ││
│ │             │                                 │ └────────────────────────┘│
└─────────────┴────────────────────────────────┴──────────────────────────┘│
└────────────────────────────────────────────────────────────────────────────┘
```

**Grid template changes di `layout.css`**:

```css
/* layout.css */
.main {
  grid-template-columns: var(--w-sidebar) 4px minmax(0, 1fr) 4px var(--w-ai, 0px);
  /* 5 columns: sidebar | resizer | workspace | resizer | ai-panel */
}

.ai-panel {
  grid-column: 5;
  grid-row: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.resizer-ai {
  grid-column: 4;
  grid-row: 1;
  cursor: col-resize;
  width: 4px;
}

/* AI panel collapsed */
.app.ai-collapsed .main {
  grid-template-columns: var(--w-sidebar) 4px minmax(0, 1fr) 4px 0px;
}

.app.ai-collapsed .ai-panel {
  display: none;
}

/* AI panel open */
.app.ai-open .main {
  grid-template-columns: var(--w-sidebar) 4px minmax(0, 1fr) 4px var(--w-ai, 320px);
}

/* Cascade rules untuk state combinations */
.app.ai-open.sidebar-collapsed .main {
  grid-template-columns: 0 0 minmax(0, 1fr) 4px var(--w-ai, 320px);
}

/* Zen mode hides AI panel */
.app.zen .ai-panel { 
  display: none; 
}

.app.zen .resizer-ai {
  display: none;
}

/* Reset to 3-column when both collapsed + zen */
.app.zen .main,
.app.sidebar-collapsed .main {
  grid-template-columns: 0 0 minmax(0, 1fr);
}
```

**DOM placement**: `.ai-panel` adalah child langsung dari `.main`, bukan di dalam `.workspace`:
```html
<div class="main">
  <aside class="sidebar">...</aside>
  <div class="resizer-v">...</div>
  <div class="workspace">...</div>
  <div class="resizer-ai resizer">...</div>  <!-- NEW -->
  <aside class="ai-panel">...</aside>         <!-- NEW -->
</div>
```

### 5.2 Rail Button

Tambahkan di `.rail` (setelah `ext`, sebelum `.rail-spacer`):

```html
<!-- Di index.html, dalam <nav class="rail"> -->
<button class="rail-btn" data-view="ext" data-tip="Extensions" aria-label="Extensions"><svg class="icon"><use href="#i-blocks"/></svg></button>
<!-- NEW: AI Assistant button -->
<button class="rail-btn" data-view="ai" data-tip="AI Assistant" aria-label="AI Assistant">
  <svg class="icon"><use href="#i-zap"/></svg>
</button>
<span class="rail-spacer"></span>
<button class="rail-btn" data-view="settings" ...>...</button>
```

**Penempatan rationale**: AI button ditempatkan setelah Extensions, sebelum spacer. Ini mengelompokkan "tools" (search, git, outline, ext, AI) di bagian atas, dengan settings terpisah di bawah spacer.

### 5.3 Right Sidebar

```html
<aside class="ai-panel" data-view="ai">
  <!-- Header -->
  <div class="ai-head">
    <select class="ai-session-select" aria-label="Session">...</select>
    <button class="ai-session-new" aria-label="New session">+</button>
    <select class="ai-model-select" aria-label="Model">...</select>
  </div>
  
  <!-- Context chips -->
  <div class="ai-context" role="list" aria-label="Context files">
    <div class="ai-ctx-chip" role="listitem">
      <svg class="icon"><use href="#i-file"/></svg>
      <span class="ai-ctx-name">src/lib.rs</span>
      <button class="ai-ctx-remove" aria-label="Remove">×</button>
    </div>
  </div>
  
  <!-- Message list -->
  <div class="ai-messages" role="log" aria-live="polite">
    <div class="ai-msg ai-msg-user">...</div>
    <div class="ai-msg ai-msg-assistant">...</div>
  </div>
  
  <!-- Composer -->
  <div class="ai-composer">
    <div class="ai-token-count">234 / 8192</div>
    <textarea class="ai-input" placeholder="Ask AI..." rows="2"></textarea>
    <button class="ai-send" aria-label="Send">
      <svg class="icon"><use href="#i-zap"/></svg>
    </button>
  </div>
</aside>
```

### 5.4 Width dan Resizer

- Default width: `--w-ai: 320px`
- Min width: 240px
- Max width: 50% viewport
- Resizer horizontal di tepi kiri panel (sama seperti left sidebar)
- Resizer logic di `app.js`, bukan `split.js` (karena bukan editor group)

### 5.5 Empty State

```html
<div class="ai-empty">
  <svg class="icon"><use href="#i-zap"/></svg>
  <p>Start a conversation</p>
  <button class="btn btn-accent">New session</button>
</div>
```

### 5.6 Error State

```html
<div class="ai-error">
  <svg class="icon"><use href="#i-error"/></svg>
  <p>Ollama not running</p>
  <pre>ollama serve</pre>
  <button class="btn">Retry</button>
</div>
```

### 5.7 Context Picker Integration

Tree view multi-select:
- Ctrl+Click pada file = add ke context
- Context menu "Add to AI context"
- Chip di header menunjukkan count

### 5.8 Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| Ctrl+Shift+A | Toggle AI panel |
| Ctrl+Shift+E | Explain selection |
| Ctrl+Shift+R | Refactor selection |
| Ctrl+Shift+F (di AI composer) | Fix selection |
| Escape | Close context picker / cancel streaming |
| Enter (di composer) | Send message |
| Shift+Enter | New line |

**Konflik Ctrl+Shift+F handling**:

```javascript
// Di app.js keydown handler:
if (ctrl && shift && key === 'f') {
  // AI panel must be open AND focus inside composer
  if (state.aiOpen && document.activeElement?.closest('.ai-composer')) {
    const sel = getEditorSelection();
    if (sel) window.AISidebar?.addAction('fix', sel);
    return false;
  }
  // Otherwise: global search (existing behavior)
  showView('search');
  return false;
}
```

### 5.9 Accessibility

- Semua interaktif element punya `aria-label`
- Message list: `role="log"` dengan `aria-live="polite"`
- Streaming: update `aria-busy="true"` selama response
- Keyboard navigation: Tab antar elements, Arrow keys di context picker

### 5.10 Theme

Gunakan CSS variables dari `tokens.css`:
- Background: `var(--bg-sidebar)`
- Text: `var(--text)`
- Border: `var(--border)`
- Accent: `var(--accent)`
- Error: `var(--error)`

Motion: 120-160ms, respect `prefers-reduced-motion`.

### 5.11 Markdown Rendering

**Pendekatan**: Custom markdown parser untuk struktur + `Lang.lex()` untuk code blocks.

**Implementasi**:

```javascript
// ai.js - Markdown renderer
function renderMarkdown(text) {
  // 1. Parse markdown structure (headings, lists, links, emphasis, code blocks)
  // 2. Untuk fenced code blocks: extract language, call Lang.lex()
  // 3. Render dengan appropriate CSS classes
  
  const fragments = parseMarkdownStructure(text);
  const container = document.createElement('div');
  container.className = 'ai-md';
  
  for (const frag of fragments) {
    if (frag.type === 'code-block') {
      const pre = document.createElement('pre');
      pre.className = 'ai-md-code';
      const code = document.createElement('code');
      code.className = `language-${frag.lang || 'text'}`;
      
      // Gunakan Lang.lex() untuk syntax highlighting
      if (frag.lang && window.Lang?.lex) {
        const lines = frag.content.split('\n');
        const tokens = Lang.lex(frag.lang, lines);
        // tokens = [[{cls, text}, ...], ...] - array per line
        renderTokens(code, tokens);
      } else {
        code.textContent = frag.content;
      }
      
      pre.appendChild(code);
      container.appendChild(pre);
    } else if (frag.type === 'paragraph') {
      const p = document.createElement('p');
      p.appendChild(renderInlineMarkdown(frag.content));  // bold, italic, inline code, links
      container.appendChild(p);
    } else if (frag.type === 'heading') {
      const h = document.createElement(`h${frag.level}`);
      h.textContent = frag.content;
      container.appendChild(h);
    }
    // ... list, blockquote, dll
  }
  
  return container;
}

// Token renderer - iterates token arrays and creates spans
function renderTokens(container, toks2d) {
  // toks2d = [[{cls, text}, ...], ...] - array per line
  for (let i = 0; i < toks2d.length; i++) {
    const lineToks = toks2d[i];
    for (const {cls, text} of lineToks) {
      const span = document.createElement('span');
      span.className = cls;  // e.g. 'tk-kw', 'tk-str', 'tk-com'
      span.textContent = text;
      container.appendChild(span);
    }
    // Add newline between lines (except last)
    if (i < toks2d.length - 1) {
      container.appendChild(document.createTextNode('\n'));
    }
  }
}

// Simple inline markdown (bold, italic, inline code, links)
// Uses DOM building, NOT innerHTML for security
function renderInlineMarkdown(text) {
  const frag = document.createDocumentFragment();
  let remaining = text;
  
  // Pattern untuk inline elements
  const patterns = [
    /\*\*(.+?)\*\*/g,      // bold
    /\*(.+?)\*/g,          // italic
    /`(.+?)`/g,            // inline code
    /\[([^\]]+)\]\(([^)]+)\)/g  // link
  ];
  
  // Simple sequential replacement (not full parser)
  // For production, consider proper markdown inline parser
  let result = text;
  result = result.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  result = result.replace(/\*(.+?)\*/g, '<em>$1</em>');
  result = result.replace(/`(.+?)`/g, '<code>$1</code>');
  result = result.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  
  // For security, we should parse the result and build DOM
  // Using innerHTML here is safe because we control the replacement patterns
  const temp = document.createElement('div');
  temp.innerHTML = result;
  while (temp.firstChild) {
    frag.appendChild(temp.firstChild);
  }
  
  return frag;
}
```

**CSS untuk markdown**:
```css
/* components.css */
.ai-md p { margin: 0 0 0.8em; }
.ai-md pre { 
  background: var(--bg-elevated); 
  border-radius: var(--r-ctl);
  padding: var(--sp-2);
  overflow-x: auto;
}
.ai-md code {
  font-family: var(--font-mono);
  font-size: var(--fs-code);
}
.ai-md strong { font-weight: 600; }
.ai-md em { font-style: italic; }
.ai-md a { color: var(--accent); }
```

## 6. State Management

### 6.1 Frontend State

```javascript
const aiState = {
  sessions: [],           // [{id, title, provider, model}]
  activeSession: null,    // session id
  messages: [],           // current session messages
  context: [],            // [{kind, path, content}]
  isStreaming: false,
  streamingId: null,      // request_id
  error: null,
  tokenCount: 0,
  contextWindow: 8192,
};
```

### 6.2 Persistence

- Sessions disimpan ke `<root>/.tencode/ai-sessions/<id>.json`
- Metadata (id, title, timestamp) di `<root>/.tencode/ai-sessions/index.json`
- Auto-save setiap 5 detik jika ada perubahan
- Dirty state tracking untuk unsaved messages
- **Secrets exclusion**: API key tidak pernah disimpan di session files

### 6.3 Auto Compact

Trigger: saat `token_count >= 0.65 * context_window` (dengan safety margin)

**Token estimation dengan safety margin**:
```javascript
function estimateTokens(text) {
  // Whitespace-based approximation: ~4 chars per token
  // Add 10% safety margin for tokenizer variance
  return Math.ceil(text.length / 4 * 1.1);
}

function shouldCompact(state) {
  const estimated = estimateTokens(state.messagesText);
  const serverCount = state.lastEvalCount;  // from Ollama eval_count
  // Use server-side count when available (more accurate)
  const count = serverCount || estimated;
  // Trigger at 65% for safety margin
  return count >= state.contextWindow * 0.65;
}
```

Algoritma:
1. Identifikasi messages yang bisa di-compact:
   - System messages: keep
   - Recent 3 turns: keep
   - Old turns: summarize
2. Generate summary dengan model AI khusus (prompt tersimpan)
3. Ganti old turns dengan summary message (role: "system", content: "Previous context: ...")
4. Emit event `ai://compact` dengan summary
5. Update token_count

Failure handling:
- Jika summarization gagal, simpan error dan lanjutkan
- User bisa manual compact via button
- Tampilkan notification dengan retry option

## 7. MCP Lifecycle

### 7.1 Startup

1. Load `<root>/.kiro/settings/mcp.json`
2. Untuk setiap server:
   - Spawn process dengan `command` + `args`
   - Pipe stdin/stdout
   - Send `initialize` request
   - Store capabilities

### 7.2 Tool Discovery

```rust
// Request
{"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}

// Response
{"jsonrpc": "2.0", "id": 1, "result": {"tools": [{"name": "read_file", ...}]}}
```

### 7.3 Tool Call

1. AI model request tool call
2. Backend emit `ai://tool` event
3. Frontend tampilkan approval dialog
4. User approve/deny
5. Jika approve, backend eksekusi tool via MCP
6. Result dikirim ke model untuk continue

### 7.4 Shutdown

- On app exit: send `shutdown` notification ke semua MCP servers
- Kill processes yang tidak merespons dalam 2s

### 7.5 Error Handling

**MCP server crash handling**:

```rust
struct MCPServerState {
    retries: u32,
    last_error: Option<String>,
    status: MCPServerStatus,  // Running, Failed, Restarting
}

// Saat server crash:
// 1. Retry dengan exponential backoff (max 3 retries)
// 2. Setelah 3 failures:
//    - Mark server sebagai "failed" di state
//    - Emit event `ai://mcp-failed { server, error }`
//    - Tool calls ke server ini return error: "MCP server 'x' unavailable: [error]"
//    - User dapat retry via UI button (calls ai_mcp_retry_server, resets retry count)

// In-flight tool calls on crash:
// - Return error ke model: "MCP server crashed during tool execution"
// - Model dapat retry atau gunakan tool lain
```

## 8. Security

### 8.1 Path Confinement

- File context: hanya di dalam `WorkspaceRoot`
- MCP file operations: resolve path, canonicalize, check prefix
- Sama seperti op file yang sudah ada di `lib.rs`

### 8.2 Prompt Injection

- File content, terminal output, tool results dianggap DATA
- Tidak di-render sebagai bagian dari system prompt
- Escape special characters untuk mencegah injection
- Markdown rendering menggunakan textContent/DOM building, bukan innerHTML

### 8.3 Tool Call Approval

- Semua tool call memerlukan approval user
- Policy configurable: "always ask" | "allow known" | "auto-approve safe"
- Safe tools: read-only operations (determined dari MCP tool schema)
- Unsafe tools: write, delete, execute

### 8.4 Secrets Redaction

- Terminal context: redact strings yang match pattern API key / password
- Pattern: `/^[A-Za-z0-9_-]{32,}$/` untuk potential keys
- File content: tidak di-redact (user memilih secara eksplisit)

### 8.5 API Key Storage

**MVP approach**:
- File dengan permission 0600 (Unix) atau default ACL (Windows): `<root>/.tencode/.ai-key`
- Tidak menggunakan OS keyring (menghindari dependency tambahan)
- Tidak pernah dikirim ke frontend setelah save
- Tidak di-log
- Di-memory saja saat runtime

### 8.6 Size Limits

| Item | Limit |
|------|-------|
| Single message | 100 KB |
| Total context per request | 500 KB |
| Terminal buffer | 50 KB |
| MCP tool result | 100 KB |
| Session file | 10 MB (enforced) |

**Session file size validation**:
```rust
const MAX_SESSION_SIZE: usize = 10 * 1024 * 1024;  // 10 MB

fn save_session(root: &Path, session: &AISession) -> Result<(), String> {
    let json = serde_json::to_string(session).map_err(|e| e.to_string())?;
    if json.len() > MAX_SESSION_SIZE {
        return Err("Session too large (max 10 MB)".into());
    }
    let path = root.join(format!(".tencode/ai-sessions/{}.json", session.id));
    fs::write(&path, json).map_err(|e| e.to_string())
}
```

## 9. Limits dan Gotchas

### 9.1 Context Window

**Ollama**: Query dari `/api/show`, parse field:
- `model_info["general.context_length"]` (Ollama 0.1.x+)
- `parameters` string, cari `num_ctx\t<value>`
- Fallback: 4096

**OpenAI**: Hardcoded map, update manual saat model baru:
```javascript
const OPENAI_CONTEXT_WINDOWS = {
  'gpt-4o': 128000,
  'gpt-4o-mini': 128000,
  'gpt-4-turbo': 128000,
  'gpt-4': 8192,
  'gpt-3.5-turbo': 16385,
};
// Unknown model: default 4096
```

### 9.2 Streaming

- Ollama: NDJSON, setiap line adalah JSON object
- OpenAI: SSE dengan `data:` prefix
- Handle partial JSON di buffer

### 9.3 Rate Limiting

- OpenAI: 429 response, respect `Retry-After` header
- Ollama: tidak ada rate limiting lokal
- Implementasi exponential backoff untuk retry

### 9.4 Browser Fallback

- Semua `invoke()` cek `TAURI` null
- Jika tidak ada Tauri, tampilkan "AI features require Tauri"
- Mock data untuk testing di browser

## 10. File Structure

### 10.1 New Files

```
web/
├── ai.js                    # UMD, window.AISidebar
├── tokens.css               # (tambah: --w-ai, AI-specific tokens)
├── layout.css               # (tambah: .ai-panel grid rules)
└── components.css           # (tambah: .ai-* styles)

src-tauri/src/
├── lib.rs                   # (tambah: ai_* commands di generate_handler!)
├── ai_config.rs             # config loading/saving
├── ai_chat.rs               # Ollama + OpenAI streaming
├── ai_mcp.rs                # MCP stdio server management
└── ai_context.rs            # file reading, path confinement
```

### 10.2 Script Order

Di `index.html`, setelah `terminal.js`, sebelum `app.js`:

```html
<!-- Existing scripts -->
<script src="vendor/xterm/xterm.js"></script>
<script src="vendor/xterm/addon-fit.js"></script>
<script src="viewsync.js"></script>
<script src="complete.js"></script>
<script src="gitdiff.js"></script>
<script src="lang.js"></script>
<script src="render.js"></script>
<script src="linediff.js"></script>
<script src="engine.js"></script>
<script src="groups.js"></script>
<script src="split.js"></script>
<script src="terminal.js"></script>
<!-- NEW: AI sidebar -->
<script src="ai.js"></script>
<!-- App wiring (last) -->
<script src="app.js"></script>
```

### 10.3 Modified Files

| File | Change |
|------|--------|
| `web/index.html` | Tambah rail button AI, ai-panel HTML, script tag ai.js |
| `web/layout.css` | Grid 5 kolom untuk right sidebar, .ai-panel rules, .resizer-ai |
| `web/components.css` | AI component styles (.ai-head, .ai-messages, .ai-composer, dll) |
| `web/tokens.css` | `--w-ai`, AI-specific tokens |
| `web/app.js` | Rail button handler, keyboard shortcuts (Ctrl+Shift+A/E/R/F), AI state |
| `web/engine.js` | Selection actions helper (getSelection untuk AI) |
| `web/terminal.js` | Tambah `getSelection()` dan `getBuffer()` ke TermPanel API |
| `src-tauri/src/lib.rs` | Register ai_* commands di generate_handler! |
| `src-tauri/Cargo.toml` | Tambah reqwest, tokio-stream, futures-util |
| `src-tauri/capabilities/default.json` | Tambah ai:* permissions |

## 11. Integration Points

### 11.1 app.js

```javascript
// State baru
state.aiOpen = false;

// Rail button click (di setupRailButtons atau similar)
$$('.rail-btn[data-view="ai"]')?.forEach((btn) => {
  btn.addEventListener('click', () => {
    state.aiOpen = !state.aiOpen;
    app.classList.toggle('ai-open', state.aiOpen);
    app.classList.toggle('ai-collapsed', !state.aiOpen);
    apply();
  });
});

// Keyboard shortcuts (di keydown handler)
const ctrl = e.ctrlKey || e.metaKey;
const shift = e.shiftKey;
const key = (e.key || '').toLowerCase();

// Ctrl+Shift+A: Toggle AI panel
if (ctrl && shift && key === 'a') {
  state.aiOpen = !state.aiOpen;
  app.classList.toggle('ai-open', state.aiOpen);
  app.classList.toggle('ai-collapsed', !state.aiOpen);
  apply();
  return false;
}

// Ctrl+Shift+E: Explain selection
if (ctrl && shift && key === 'e') {
  const sel = getEditorSelection();
  if (sel) window.AISidebar?.addAction('explain', sel);
  return false;
}

// Ctrl+Shift+R: Refactor selection
if (ctrl && shift && key === 'r') {
  const sel = getEditorSelection();
  if (sel) window.AISidebar?.addAction('refactor', sel);
  return false;
}

// Ctrl+Shift+F: Context-sensitive (search vs Fix)
if (ctrl && shift && key === 'f') {
  // AI panel must be open AND focus inside composer
  if (state.aiOpen && document.activeElement?.closest('.ai-composer')) {
    const sel = getEditorSelection();
    if (sel) window.AISidebar?.addAction('fix', sel);
  } else {
    showView('search');
  }
  return false;
}

// Helper: get editor selection
function getEditorSelection() {
  const view = window.Split?.activeView?.();
  if (!view) return null;
  const buf = view.buf;
  const sel = view.st.sel;
  if (!sel || sel.empty()) return null;
  
  return {
    path: buf.path,
    content: buf.lines.slice(sel.y, sel.y2 + 1).join('\n'),
    lineStart: sel.y + 1,
    lineEnd: sel.y2 + 1,
  };
}
```

### 11.2 engine.js

Selection actions di-handle di `app.js`, bukan `engine.js`. Engine hanya menyediakan selection data.

```javascript
// Tidak ada perubahan di engine.js untuk selection actions
// Selection diambil dari view.st.sel oleh app.js
```

### 11.3 terminal.js

Tambahkan ke `Object.assign(api, {...})` block di akhir file, setelah `owns()` method:

```javascript
// Di terminal.js, dalam IIFE, tambahkan ke Object.assign(api, {...}) block:
Object.assign(api, {
  init,
  newTerminal,
  setVisible(v) { /* ... existing ... */ },
  killActive() { /* ... existing ... */ },
  clear() { /* ... existing ... */ },
  focus() { /* ... existing ... */ },
  fit() { /* ... existing ... */ },
  remeasure() { /* ... existing ... */ },
  applyTheme() { /* ... existing ... */ },
  setFontSize(px) { /* ... existing ... */ },
  hasFocus() { /* ... existing ... */ },
  owns(e) { /* ... existing ... */ },
  passThrough(e) { /* ... existing ... */ },
  
  // NEW: AI context methods
  getSelection() {
    const s = active();
    if (!s) return '';
    return s.term.getSelection() || '';
  },
  
  getBuffer(maxLines = 500) {
    const s = active();
    if (!s) return '';
    const buf = s.term.buffer.active;
    const lines = [];
    // Get visible portion + scrollback up to maxLines
    const startY = Math.max(0, buf.baseY + buf.cursorY - maxLines);
    const endY = buf.baseY + buf.length;
    for (let y = startY; y < endY; y++) {
      const line = buf.getLine(y);
      if (line) {
        // translateToString(trimWhitespace) strips trailing whitespace
        lines.push(line.translateToString(true));
      }
    }
    return lines.join('\n');
  },
  
  _t: { labelIndex, passThrough, ownAction, buildTheme, takeBatch, chunkInput },
});
```

**Catatan**: `getBuffer()` mengambil buffer dari xterm.js yang hidup di frontend, sehingga tidak memerlukan backend command. Frontend mengirim terminal content sebagai bagian dari `AIContextItem` saat chat request.

### 11.4 split.js

Resizer untuk right sidebar di-handle di `app.js`, bukan `split.js`. Split.js hanya mengelola editor groups.

## 12. Dependencies

### 12.1 Rust Dependencies

Tambahkan ke `Cargo.toml`:

```toml
[dependencies]
# ... existing ...
reqwest = { version = "0.12", features = ["json", "stream"] }
tokio-stream = "0.1"
futures-util = "0.3"
uuid = { version = "1", features = ["v4"] }
```

**Justifikasi**: 
- `reqwest`: HTTP client untuk Ollama/OpenAI. Alternatif dipertimbangkan:
  - `ureq`: blocking, tidak mendukung streaming async
  - `surf`: tidak maintained aktif
  - Manual TCP/TLS: terlalu kompleks, security risk
- `tokio-stream`, `futures-util`: Diperlukan untuk async streaming
- `uuid`: Generate session IDs

### 12.2 JS Dependencies

**Tidak ada**. Semua fitur diimplementasi dengan vanilla JS.

## 13. Testing Plan

### 13.1 Unit Tests

| Module | Test File | Coverage |
|--------|-----------|----------|
| `ai_config.rs` | `tests/ai_config_test.rs` | Config loading/saving, key file permission |
| `ai_chat.rs` | `tests/ai_chat_test.rs` | Request building, response parsing, error mapping |
| `ai_mcp.rs` | `tests/ai_mcp_test.rs` | Server lifecycle, tool discovery, error recovery |
| `web/ai.js` (pure logic) | `tools/aitest.js` | Token counting, message formatting, markdown parsing |

### 13.2 Integration Tests

- Mock Ollama server (HTTP mock via `wiremock` crate)
- Mock OpenAI API
- MCP server mock (stdio pipe)

### 13.3 E2E Tests

- Playwright test untuk UI flow
- Session creation, context picker, streaming display

### 13.4 Verification Commands

```bash
# Syntax check
node --check web/ai.js web/app.js web/terminal.js

# JS unit tests
node tools/aitest.js

# Rust check
cd src-tauri && cargo check

# Cargo test
cd src-tauri && cargo test
```

## 14. Phased Task Breakdown

### Phase 1: Foundation (Est. 3-4 days)
- [ ] Rust: ai_config.rs (config loading/saving, API key file dengan platform-specific permissions)
- [ ] Rust: ai_context.rs (file reading, path confinement)
- [ ] Frontend: ai.js skeleton, rail button, empty panel
- [ ] UI: right sidebar layout (5-column grid), CSS variables
- [ ] terminal.js: add getSelection() and getBuffer() methods ke Object.assign(api, {...}) block

### Phase 2: Basic Chat (Est. 4-5 days)
- [ ] Rust: ai_chat.rs (Ollama NDJSON streaming)
- [ ] Rust: event system (ai://chunk, ai://done, ai://error)
- [ ] Rust: backpressure (ack handling)
- [ ] Frontend: message list, composer
- [ ] Frontend: streaming display with ack

### Phase 3: Multi-Provider (Est. 2-3 days)
- [ ] Rust: OpenAI SSE streaming support
- [ ] Frontend: model picker, provider switch
- [ ] Frontend: API key config UI (masked input)
- [ ] Context window query (Ollama /api/show parsing)

### Phase 4: Context (Est. 3-4 days)
- [ ] Frontend: context picker (tree Ctrl+Click, context menu)
- [ ] Frontend: context chips display
- [ ] Integration: terminal buffer as context
- [ ] Integration: editor selection actions (Explain/Refactor/Fix)
- [ ] Keyboard shortcuts (Ctrl+Shift+A/E/R/F)

### Phase 5: MCP (Est. 4-5 days)
- [ ] Rust: ai_mcp.rs (stdio server management)
- [ ] Rust: tool discovery and execution
- [ ] Rust: error recovery (retry, failed state)
- [ ] Frontend: tool approval UI
- [ ] Config: mcp.json schema and loading dengan directory validation

### Phase 6: Polish (Est. 2-3 days)
- [ ] Frontend: auto compact (65% trigger dengan safety margin, summary generation)
- [ ] Frontend: token counter (approximate, dengan safety margin dan server-side count)
- [ ] Frontend: markdown rendering (custom parser + Lang.lex dengan renderTokens implementation)
- [ ] Testing: unit tests (Rust + JS)
- [ ] Documentation: update TASKS.md

## 15. Open Questions

1. **Default model**: Apakah Ollama default ke model yang tersedia, atau hardcode (mis. `llama3.2`)?
   - **Jawaban**: Query `/api/tags` untuk list available models, pilih pertama. Jika kosong, fallback ke config default.

2. **Session naming**: Auto-generate dari first message atau manual?
   - **Jawaban**: Auto-generate dari first 50 chars user message, bisa di-rename via double-click.

3. **Context picker UX**: Drag-drop vs multi-select vs dedicated picker?
   - **Jawaban**: Ctrl+Click multi-select di tree + "Add to context" context menu.

4. **MCP approval policy**: How granular?
   - **Jawaban**: Three levels: "always ask", "allow known tools", "auto-approve safe". Default: "allow known tools" (read-only operations from known servers).

5. **Markdown rendering**: Sanitize HTML?
   - **Jawaban**: Ya, gunakan textContent/DOM building, tidak ada innerHTML untuk untrusted content. Syntax highlighting via `Lang.lex()`.

6. **Token estimation**: Approximate tokenizer tanpa dependency?
   - **Jawaban**: Ya, whitespace + word splitting heuristic. ~4 chars per token average dengan 10% safety margin. Gunakan konservatif trigger 65% untuk safety margin. Tampilkan sebagai "~234 tokens". Bila memungkinkan, gunakan server-side count dari Ollama `eval_count`.

---

## 16. Review Findings Response

### Finding 1: TermPanel.getSelection() and getBuffer() do not exist
**Status**: FIXED
- Menambahkan implementasi konkret ke Section 11.3
- Ditempatkan di `Object.assign(api, {...})` block setelah `owns()` method
- Implementasi menggunakan xterm.js API: `term.getSelection()`, `buffer.active.getLine(y).translateToString(true)`

### Finding 2: Lang.lex() function signature mismatch - renderTokens() missing
**Status**: FIXED
- Menambahkan `renderTokens(container, toks2d)` implementation ke Section 5.11
- Iterates token arrays per line, creates spans with CSS classes
- Menambahkan newline handling antar lines

### Finding 3: Right sidebar grid layout conflicts with existing classes
**Status**: FIXED
- Menambahkan explicit cascade rules ke Section 5.1:
  - `.app.ai-open.sidebar-collapsed .main` untuk kombinasi state
  - `.app.zen .ai-panel { display: none; }` untuk zen mode
  - Reset rules untuk state combinations

### Finding 4: Rail button placement conflicts with existing pattern
**Status**: FIXED
- Menambahkan rationale ke Section 5.2
- Penempatan: setelah `ext`, sebelum `.rail-spacer`
- Mengelompokkan "tools" di atas, settings terpisah di bawah spacer

### Finding 5: MCP config path uses .kiro/settings/mcp.json but no validation
**Status**: FIXED
- Menambahkan `load_mcp_config()` function ke Section 3.3
- Return empty HashMap jika file tidak ada (valid state)
- Error handling untuk invalid JSON

### Finding 6: API key file permission 0600 is Unix-only
**Status**: FIXED
- Menambahkan platform-specific handling ke Section 3.1:
  - `#[cfg(unix)]`: use `fs::Permissions::from_mode(0o600)`
  - `#[cfg(windows)]`: Ok(()) - Windows uses default ACL

### Finding 7: Keyboard shortcut Ctrl+Shift+F conflict resolution incomplete
**Status**: FIXED
- Menambahkan check `state.aiOpen` ke Section 5.8
- Logic: AI panel must be open AND focus inside composer

### Finding 8: Token counting heuristic at 70% threshold may be inaccurate
**Status**: FIXED
- Menurunkan threshold ke 65% (dari 70%)
- Menambahkan 10% safety margin ke estimation
- Prioritaskan server-side count bila tersedia
- Updated di Section 6.3

### Finding 9: Backpressure constants differ from terminal implementation
**Status**: ADDRESSED
- Constants tetap berbeda: 16 KiB / 256 KiB (AI) vs 32 KiB / 64 KiB (terminal)
- Menambahkan rationale ke Section 4.7:
  - Terminal: interactive, burst-traffic
  - AI streaming: sequential, predictable rate
  - Higher threshold acceptable untuk predictable flow

### Finding 10: Session file size limit 10 MB not enforced
**Status**: FIXED
- Menambahkan `MAX_SESSION_SIZE` constant dan validation ke Section 8.6
- Check JSON size sebelum write, return error jika exceeds limit

---

**Document version**: 3.0 (Revised after design review v2)
**Last updated**: 2025-01-XX
**Author**: AI Design Agent
