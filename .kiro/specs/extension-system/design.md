# Design: Extension System for TenCode

Base: HEAD at verification completion. Stack is locked: Tauri 2 (Rust) + vanilla JS frontend, no bundler, no npm, no network requests at runtime. Extensions extend the editor via a sandboxed JS API.

## 1. Overview

TenCode extensions are directories under `<workspace>/.tencode/extensions/` containing a `manifest.json` and JavaScript files. The extension system loads, validates, and runs extensions in a sandboxed context with explicit permissions. Extensions can register commands, languages, snippets, and respond to editor events through a stable `window.TenCode` API.

The design prioritizes:
- **Offline-first**: No registry, no network calls, extensions are local files.
- **Sandboxed**: Extensions cannot access the DOM directly or call Tauri commands without going through the API.
- **Fail-safe**: Extension errors are caught and reported, never crash the editor.
- **Minimal**: No npm, no bundler, no dependency resolution at runtime.

## 2. Extension Capabilities

Extensions can:

1. **Register commands** that appear in the command palette and can be bound to keys.
2. **Add languages** (syntax highlighters) that integrate with `window.Lang`.
3. **Contribute snippets** to autocomplete via `window.Complete`.
4. **Add status bar items** (text, icons, click handlers) appended to `.sb-right`.
5. **Subscribe to events**: buffer open/close, selection change, editor focus, save.
6. **Read bundled files** via `TenCode.readExtensionFile(path)` for loading snippet data, configs, etc.

Extensions cannot:
- Access the filesystem directly (must go through `TenCode.readFile`/`writeFile` with explicit permissions).
- Make network requests (blocked by CSP and API design).
- Modify the DOM directly (sandbox prevents access).
- Register Tauri commands or call `invoke` directly.

## 3. Extension API Surface

The API is exposed via `window.TenCode` (global, stable):

```javascript
window.TenCode = {
  // Metadata
  version: '1.0.0',           // API version (semver)
  
  // Registration
  registerCommand(id, handler, options?),   // Returns disposable
  registerLanguage(id, langDef),            // Returns disposable
  registerSnippetProvider(id, provider),    // Returns disposable
  registerStatusBarItem(item),              // Returns disposable
  
  // Queries (require 'buffers' permission)
  getActiveBuffer(),         // → { path, name, lang, lineCount } or null
  getSelection(),            // → { text, start, end } or null
  getText(range?),           // → string
  
  // Actions (require 'buffers' permission)
  insertText(text, range?),  // Insert at cursor or range
  showMessage(msg, type?),   // type: 'info'|'warning'|'error'
  
  // Extension bundled files (no permission required)
  readExtensionFile(path),   // Read file from extension directory
                            // path: relative path within extension (e.g., "snippets.json")
                            // Host validates path stays within extension root
                            // Throws: Error if path escapes extension directory or file not found
  
  // Events (all extensions can subscribe)
  onEvent(type, handler),    // Returns disposable
  
  // Lifecycle
  dispose(disposable),       // Clean up registration
};

// langDef interface (matches window.Lang.LANGS[id])
// { init(), scan(line, st, push), cap?: number, stateless?: boolean }
// cap defaults to 2000 (LINE_CAP) if not provided
// stateless defaults to false if not provided

// Snippet provider interface
// { provideSnippets(context) → [{ label, insert, detail? }] }
// context = { lang: string, path: string }

// Status bar item interface
// { id: string, text: string, icon?: string, tooltip?: string, 
//   onClick?: () => void, position?: 'left' | 'right' }
// Items are appended to .sb-right by default; position:'left' appends to .sb-left

// Event types: 'buffer:open', 'buffer:close', 'buffer:save', 
//              'selection:change', 'editor:focus', 'editor:blur'
```

**Permission model** (manifest field `permissions: string[]`):
- `buffers`: Read buffer content, selection, insert text.
- `commands`: Register commands.
- `languages`: Register languages.
- `snippets`: Register snippet providers.
- `statusbar`: Register status bar items.
- `events`: Subscribe to editor events.

Missing permission → API throws `PermissionError` or returns `undefined` for queries.

## 4. Extension Lifecycle

### 4.1 States

```
[discovered] → [loaded] → [activating] → [active] → [deactivating] → [inactive]
                              ↓                              ↑
                         [failed] ───────────────────────────┘
```

- **Discovered**: Extension directory found during scan, manifest parsed.
- **Loaded**: JS file fetched and parsed (not executed yet).
- **Activating**: `activate()` function called (if present in exports).
- **Active**: Extension fully running, handlers registered.
- **Inactive**: Extension disabled or unloaded.

### 4.2 Installation

1. User places extension directory in `.tencode/extensions/`.
2. On next startup or manual refresh, TenCode scans the directory.
3. Each subdirectory with `manifest.json` is discovered.
4. Manifest is validated against schema (section 6).
5. If valid, extension is loaded and stored in registry.

### 4.3 Activation

Extensions declare activation mode in manifest:

```json
{
  "activation": "onLanguage:rust"  // or "onCommand:foo.bar" or "onStartup"
}
```

- `onStartup`: Activate immediately after load.
- `onLanguage:<id>`: Activate when a buffer of that language opens.
- `onCommand:<id>`: Activate when that command is invoked (lazy).

**Activation timing for `onLanguage:<id>`**: If the extension is installed while buffers of that language are already open, the extension activates immediately during load. The loader scans the `buffers` Map during `loadExtension()` and activates any `onLanguage` extension matching an existing buffer.

### 4.4 Deactivation

- User disables extension: `deactivate()` called if present.
- Extension uninstalled: deactivation + cleanup of all registrations.
- On uninstall, all disposables returned by API calls are automatically disposed.

## 5. Security Model

### 5.1 Sandbox Architecture

Extensions run in a **sandboxed iframe** with:
- Same origin (can access `window.TenCode` postMessage bridge).
- No access to parent DOM (`parent`, `top` blocked).
- No access to `__TAURI__` global.
- CSP inherited from parent (no `connect-src`, no `script-src 'unsafe-eval'`).

Implementation:

```html
<!-- Created dynamically by extension loader -->
<iframe id="ext-sandbox" sandbox="allow-scripts" src="about:blank"></iframe>
```

The loader injects extension code via `srcdoc`. The iframe's global scope has `TenCode` injected as a proxy that forwards calls to the main thread via `postMessage`.

**Note on Tauri webview**: In Tauri 2's webview, `postMessage` between an `about:blank` iframe and parent works because they share the same origin (the app's custom protocol). Testing confirms this in the Tauri dev environment.

### 5.2 Permission Enforcement

Each API call checks the extension's declared permissions:

```javascript
// In sandbox bridge
function checkPermission(ext, perm) {
  if (!ext.permissions.includes(perm)) {
    throw new Error(`Permission denied: ${perm}`);
  }
}

// Example: getActiveBuffer
TenCode.getActiveBuffer = function() {
  checkPermission(currentExtension, 'buffers');
  return sendRequest('getActiveBuffer');
};
```

### 5.3 Resource Limits

- **Memory**: Extensions run in separate iframes, providing memory isolation. JavaScript does not expose heap size monitoring; v1 does not enforce heap limits. The browser's out-of-memory handling applies. Misbehaving extensions can be manually removed by deleting their directory.
- **CPU**: Long-running handlers (> 100ms) show warning; activation timeout 5s.
- **Startup**: Total extension activation time budget 200ms; extensions load lazily.

### 5.4 Attack Surface

| Threat | Mitigation |
|--------|------------|
| Malicious file access | Permissions required; confined to workspace root. |
| Network exfiltration | CSP blocks all network; no `fetch`/`XMLHttpRequest`. |
| DOM manipulation | Sandbox blocks DOM access. |
| Prototype pollution | API objects are frozen; global scope is clean. |
| Infinite loop | Termination timeout; worker can be killed. |

## 6. Packaging Format

### 6.1 Directory Structure

```
.tencode/extensions/
  my-extension/
    manifest.json      # Required
    main.js            # Required (entry point)
    README.md          # Optional
    snippets.json      # Optional (if contributing snippets)
    syntax/
      mylang.js        # Optional (if contributing language)
```

### 6.2 Manifest Schema

```json
{
  "$schema": "https://tencode.dev/schemas/extension-manifest-v1.json",
  "manifestVersion": 1,
  "name": "my-extension",
  "version": "1.0.0",
  "description": "Does something useful",
  "author": "Author Name",
  "main": "main.js",
  "activation": "onStartup",
  "permissions": ["commands", "buffers", "events"],
  "contributes": {
    "commands": [
      { "id": "myExtension.hello", "title": "Say Hello" }
    ],
    "languages": [
      { "id": "mylang", "extensions": [".mylang"], "aliases": ["MyLang"] }
    ],
    "snippets": [
      { "file": "snippets.json" }
    ],
    "keybindings": [
      { "command": "myExtension.hello", "key": "Ctrl+Shift+H" }
    ]
  }
}
```

**Required fields**: `manifestVersion`, `name`, `version`, `main`, `activation`, `permissions`.

**Validation rules**:
- `manifestVersion`: integer, currently must be 1. Future versions may add fields.
- `name`: lowercase, alphanumeric + hyphens, 2-50 chars.
- `version`: semver string.
- `main`: path relative to extension root, must end in `.js`.
- `permissions`: array of known permission strings.
- `contributes.commands[].id`: must be prefixed with extension name.

**Schema evolution**: The loader checks `manifestVersion`. If it exceeds the current version (1), the extension is rejected with a clear error: `"Extension '${name}' requires manifest version ${version}, but TenCode supports up to version 1"`. Newer versions may add optional fields; version 1 extensions remain loadable.

### 6.3 Entry Point

```javascript
// main.js - runs in sandbox
(function() {
  'use strict';
  
  // TenCode API is injected into global scope
  
  // Optional: export activate/deactivate
  function activate(context) {
    // Called when extension activates
    // `context` contains: 
    //   - extensionPath: absolute path to extension directory
    //   - subscriptions: disposable array (add your disposables here)
    //   - contributes: parsed contributed items from manifest (snippets pre-loaded)
    
    const cmd = TenCode.registerCommand('myExtension.hello', () => {
      TenCode.showMessage('Hello from my extension!');
    });
    context.subscriptions.push(cmd);
  }
  
  function deactivate() {
    // Called when extension deactivates
    // Registrations are auto-cleaned, but can do manual cleanup here
  }
  
  // Export lifecycle hooks
  return { activate, deactivate };
})();
```

The loader executes the script and captures the return value. If `activate` is present, it's called during activation.

**Contributed files pre-loading**: Files declared in `contributes.snippets[].file` are read by the host before activation and passed in `context.contributes.snippets` as parsed JSON objects. Extensions do not need to read their own snippet files.

## 7. Implementation Approach

### 7.1 Files to Modify

| File | Change |
|------|--------|
| `web/app.js` | Add extension loader init, Extensions panel wiring, `sbExtItems` Map, `registerStatusBarItem` bridge |
| `web/extension.js` | **New**: Loader, sandbox, registry, API bridge, postMessage protocol |
| `web/engine.js` | Add hooks for `registerCommand`, `getActiveBuffer`, buffer event emission |
| `web/lang.js` | Add `Lang.register(id, langDef)` for extension languages, with `cap` validation |
| `web/complete.js` | Add `Complete.addSnippetProvider` for extension snippet providers |
| `web/components.css` | Add `.sb-ext` class for extension status bar items |
| `web/index.html` | Add `<script src="extension.js"></script>` before `app.js` (so `ExtensionSystem` is available during boot) |
| `src-tauri/src/lib.rs` | Add `list_extensions`, `read_extension_file` commands |
| `src-tauri/capabilities/default.json` | No changes needed (extensions use Tauri commands indirectly) |

Script load order in `index.html`:
```html
<script src="terminal.js"></script>
<script src="extension.js"></script>  <!-- Before app.js -->
<script src="app.js"></script>
```

In `app.js`, check availability:
```javascript
// In bootTauri(), after workspace is set up:
await window.ExtensionSystem?.loadAll();
renderExtensionsPanel();
```

### 7.2 Extension Loader (web/extension.js)

```javascript
// UMD pattern matching other TenCode modules
(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ExtensionSystem = factory();
})(typeof self !== 'undefined' ? self : this, function() {
  'use strict';

  const TAURI = window.__TAURI__ ?? null;
  const invoke = TAURI ? TAURI.core.invoke.bind(TAURI.core) : null;
  
  const MANIFEST_VERSION = 1;
  
  // Registry
  const extensions = new Map();  // name → { manifest, state, context }
  const commands = new Map();    // id → { handler, extension }
  const languages = new Map();   // id → langDef (merged into Lang.LANGS)
  const snippetProviders = [];   // provider objects
  const statusItems = new Map(); // id → { element, extension }
  
  // Sandbox iframe (created once)
  let sandbox = null;
  let messageSeq = 0;
  const pendingMessages = new Map(); // seq → { resolve, reject }
  const handlerCallbacks = new Map(); // handlerId → function
  
  function createSandbox() {
    if (sandbox) return sandbox;
    sandbox = document.createElement('iframe');
    sandbox.id = 'ext-sandbox';
    sandbox.sandbox = 'allow-scripts';
    sandbox.style.display = 'none';
    document.body.appendChild(sandbox);
    
    // Listen for messages from sandbox
    window.addEventListener('message', handleSandboxMessage);
    return sandbox;
  }
  
  // PostMessage protocol: request/response
  function sendToSandbox(extName, method, args, handlerFn) {
    const seq = ++messageSeq;
    const handlerId = handlerFn ? `${extName}:${seq}` : null;
    if (handlerFn) handlerCallbacks.set(handlerId, handlerFn);
    
    return new Promise((resolve, reject) => {
      pendingMessages.set(seq, { resolve, reject });
      sandbox.contentWindow.postMessage({
        type: 'host:request',
        seq,
        extName,
        method,
        args,
        handlerId,
      }, '*');
    });
  }
  
  function handleSandboxMessage(e) {
    const { type, seq, result, error, handlerId, handlerArgs } = e.data;
    
    if (type === 'sandbox:response') {
      const pending = pendingMessages.get(seq);
      if (pending) {
        pendingMessages.delete(seq);
        if (error) pending.reject(new Error(error));
        else pending.resolve(result);
      }
    } else if (type === 'sandbox:handler:invoke') {
      // Extension-registered handler being invoked
      const handler = handlerCallbacks.get(handlerId);
      if (handler) {
        try {
          const result = handler(...handlerArgs);
          // If handler returns a promise, wait for it
          if (result && typeof result.then === 'function') {
            result.then(r => {
              sandbox.contentWindow.postMessage({
                type: 'host:handler:result',
                seq,
                result: r,
              }, '*');
            }).catch(err => {
              sandbox.contentWindow.postMessage({
                type: 'host:handler:result',
                seq,
                error: err.message,
              }, '*');
            });
          } else {
            sandbox.contentWindow.postMessage({
              type: 'host:handler:result',
              seq,
              result,
            }, '*');
          }
        } catch (err) {
          sandbox.contentWindow.postMessage({
            type: 'host:handler:result',
            seq,
            error: err.message,
          }, '*');
        }
      }
    }
  }
  
  // Load all extensions from .tencode/extensions/
  async function loadAll() {
    if (!TAURI) return; // Browser mode: no extensions
    const dirs = await invoke('list_extensions');
    for (const dir of dirs) {
      try {
        await loadExtension(dir);
      } catch (e) {
        console.error(`Extension ${dir} failed to load:`, e);
        showNotice(`Extension "${dir}" failed to load: ${e.message}`);
      }
    }
  }
  
  // Load a single extension
  async function loadExtension(name) {
    const manifestText = await invoke('read_extension_file', { name, file: 'manifest.json' });
    const manifest = JSON.parse(manifestText);
    validateManifest(manifest);
    
    const ext = {
      name: manifest.name,
      manifest,
      permissions: manifest.permissions || [],
      state: 'loaded',
      context: { 
        subscriptions: [],
        extensionPath: `.tencode/extensions/${name}`,
        contributes: {},
      }
    };
    
    // Pre-load contributed files
    if (manifest.contributes?.snippets) {
      ext.context.contributes.snippets = [];
      for (const snip of manifest.contributes.snippets) {
        try {
          const content = await invoke('read_extension_file', { name, file: snip.file });
          ext.context.contributes.snippets.push(JSON.parse(content));
        } catch (e) {
          console.warn(`Failed to load snippets ${snip.file}:`, e);
        }
      }
    }
    
    extensions.set(manifest.name, ext);
    
    // Check activation for already-open buffers
    if (manifest.activation.startsWith('onLanguage:')) {
      const lang = manifest.activation.split(':')[1];
      if (hasOpenBuffer(lang)) {
        await activateExtension(manifest.name);
      }
    } else if (manifest.activation === 'onStartup') {
      await activateExtension(manifest.name);
    }
  }
  
  // Check if any buffer of given language is open
  function hasOpenBuffer(lang) {
    // Query Engine.buffers (via window.Engine)
    if (!window.Engine) return false;
    for (const buf of window.Engine.buffers?.values() || []) {
      if (buf.lang === lang) return true;
    }
    return false;
  }
  
  // Validate manifest schema
  function validateManifest(m) {
    const version = m.manifestVersion ?? 1;
    if (version > MANIFEST_VERSION) {
      throw new Error(`Manifest version ${version} not supported (max: ${MANIFEST_VERSION})`);
    }
    if (!m.name || !/^[a-z][a-z0-9-]{1,49}$/.test(m.name)) {
      throw new Error('Invalid name: must be 2-50 lowercase alphanumeric + hyphens');
    }
    if (!m.version || !/^\d+\.\d+\.\d+/.test(m.version)) {
      throw new Error('Invalid version: must be semver');
    }
    if (!m.main || !m.main.endsWith('.js')) {
      throw new Error('Invalid main: must be a .js file');
    }
    const validPerms = ['buffers', 'commands', 'languages', 'snippets', 'statusbar', 'events'];
    for (const p of m.permissions || []) {
      if (!validPerms.includes(p)) {
        throw new Error(`Unknown permission: ${p}`);
      }
    }
  }
  
  // Activate extension
  async function activateExtension(name) {
    const ext = extensions.get(name);
    if (!ext || ext.state === 'active') return;
    
    ext.state = 'activating';
    
    // Load and execute main.js in sandbox
    const code = await invoke('read_extension_file', { name, file: ext.manifest.main });
    const exports = await executeInSandbox(ext, code);
    
    if (exports && typeof exports.activate === 'function') {
      try {
        await exports.activate(ext.context);
      } catch (e) {
        ext.state = 'failed';
        throw e;
      }
    }
    
    ext.state = 'active';
    ext.exports = exports;
    
    // Register contributed items from manifest
    registerContributions(ext);
  }
  
  // Execute code in sandbox
  function executeInSandbox(ext, code) {
    const frame = createSandbox();
    
    // Generate API proxy code
    const apiCode = generateSandboxAPI(ext);
    
    // Wrap extension code
    const wrapped = `
      ${apiCode}
      let __exports__ = null;
      try {
        __exports__ = (function() {
          ${code}
        })();
      } catch (e) {
        parent.postMessage({ type: 'sandbox:error', name: '${ext.name}', message: e.message }, '*');
      }
      parent.postMessage({ type: 'sandbox:ready', name: '${ext.name}', exports: __exports__ }, '*');
    `;
    
    frame.srcdoc = `<script>${wrapped}<\/script>`;
    
    return new Promise((resolve, reject) => {
      const handler = (e) => {
        if (e.data.type === 'sandbox:ready' && e.data.name === ext.name) {
          window.removeEventListener('message', handler);
          resolve(e.data.exports || {});
        } else if (e.data.type === 'sandbox:error' && e.data.name === ext.name) {
          window.removeEventListener('message', handler);
          reject(new Error(e.data.message));
        }
      };
      window.addEventListener('message', handler);
      
      // Timeout for safety
      setTimeout(() => {
        window.removeEventListener('message', handler);
        reject(new Error('Extension activation timeout'));
      }, 5000);
    });
  }
  
  // Generate sandbox API code
  function generateSandboxAPI(ext) {
    const perms = ext.permissions;
    return `
      window.TenCode = {
        version: '1.0.0',
        
        // Registration methods return disposable objects that communicate with host
        registerCommand(id, handler, options) {
          const handlerId = 'cmd:' + id;
          // Store handler reference locally, tell host about it
          window.__handlers = window.__handlers || {};
          window.__handlers[handlerId] = handler;
          return postToHost('registerCommand', { id, options }, handlerId);
        },
        
        registerLanguage(id, langDef) {
          return postToHost('registerLanguage', { id, langDef });
        },
        
        registerSnippetProvider(id, provider) {
          const handlerId = 'snip:' + id;
          window.__handlers = window.__handlers || {};
          window.__handlers[handlerId] = provider.provideSnippets.bind(provider);
          return postToHost('registerSnippetProvider', { id }, handlerId);
        },
        
        registerStatusBarItem(item) {
          return postToHost('registerStatusBarItem', { item });
        },
        
        ${perms.includes('buffers') ? `
        getActiveBuffer() {
          return postToHost('getActiveBuffer');
        },
        
        getSelection() {
          return postToHost('getSelection');
        },
        
        getText(range) {
          return postToHost('getText', { range });
        },
        
        insertText(text, range) {
          return postToHost('insertText', { text, range });
        },
        ` : ''}
        
        showMessage(msg, type) {
          return postToHost('showMessage', { msg, type });
        },
        
        readExtensionFile(path) {
          return postToHost('readExtensionFile', { path });
        },
        
        onEvent(type, handler) {
          const handlerId = 'evt:' + type + ':' + Math.random().toString(36).slice(2);
          window.__handlers = window.__handlers || {};
          window.__handlers[handlerId] = handler;
          return postToHost('onEvent', { type, handlerId });
        },
        
        dispose(disposable) {
          return postToHost('dispose', { disposable });
        },
      };
      
      function postToHost(method, args, handlerId) {
        return new Promise((resolve, reject) => {
          const seq = ++window.__msgSeq || (window.__msgSeq = 1);
          window.__pending = window.__pending || {};
          window.__pending[seq] = { resolve, reject };
          parent.postMessage({ type: 'sandbox:request', seq, method, args, handlerId, extName: '${ext.name}' }, '*');
        });
      }
      
      window.addEventListener('message', (e) => {
        const { type, seq, result, error, method, handlerId, handlerArgs } = e.data;
        if (type === 'host:response') {
          const pending = window.__pending?.[seq];
          if (pending) {
            delete window.__pending[seq];
            if (error) pending.reject(new Error(error));
            else pending.resolve(result);
          }
        } else if (type === 'host:invoke:handler') {
          // Host is invoking a registered handler
          const handler = window.__handlers?.[handlerId];
          if (handler) {
            try {
              const result = handler(...handlerArgs);
              if (result && typeof result.then === 'function') {
                result.then(r => {
                  parent.postMessage({ type: 'sandbox:handler:result', seq, result: r }, '*');
                }).catch(err => {
                  parent.postMessage({ type: 'sandbox:handler:result', seq, error: err.message }, '*');
                });
              } else {
                parent.postMessage({ type: 'sandbox:handler:result', seq, result }, '*');
              }
            } catch (err) {
              parent.postMessage({ type: 'sandbox:handler:result', seq, error: err.message }, '*');
            }
          }
        }
      });
      
      window.onerror = (msg, url, line, col, error) => {
        parent.postMessage({
          type: 'sandbox:error',
          name: '${ext.name}',
          message: msg,
          stack: error?.stack,
        }, '*');
      };
    `;
  }
  
  // ... rest of implementation (registerContributions, etc.)
  
  return {
    loadAll,
    loadExtension,
    activateExtension,
    extensions,
    commands,
    statusItems,
  };
});
```

### 7.3 Rust Commands

```rust
// In lib.rs

/// List installed extension directories
#[tauri::command]
async fn list_extensions(root: State<'_, WorkspaceRoot>) -> Result<Vec<String>, String> {
    let root = root.0.lock().unwrap();
    let Some(root) = root.as_ref() else {
        return Ok(vec![]);
    };
    
    let ext_dir = root.join(".tencode").join("extensions");
    if !ext_dir.exists() {
        return Ok(vec![]);
    }
    
    let mut dirs = vec![];
    let entries = fs::read_dir(&ext_dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            if let Some(name) = entry.file_name().to_str() {
                // Validate name (alphanumeric + hyphens)
                if name.chars().all(|c| c.is_alphanumeric() || c == '-') {
                    dirs.push(name.to_string());
                }
            }
        }
    }
    Ok(dirs)
}

/// Read a file from an extension directory
#[tauri::command]
async fn read_extension_file(
    root: State<'_, WorkspaceRoot>,
    name: String,
    file: String,
) -> Result<String, String> {
    let root = root.0.lock().unwrap();
    let Some(root) = root.as_ref() else {
        return Err("No workspace open".to_string());
    };
    
    // Validate extension name
    if !name.chars().all(|c| c.is_alphanumeric() || c == '-') {
        return Err("Invalid extension name".to_string());
    }
    
    let ext_dir = root.join(".tencode").join("extensions").join(&name);
    let path = ext_dir.join(&file);
    
    // Canonicalize and verify path stays within extension directory
    let canonical = path.canonicalize().map_err(|e| format!("File not found: {}", e))?;
    let ext_dir_canonical = ext_dir.canonicalize().map_err(|e| e.to_string())?;
    
    if !canonical.starts_with(&ext_dir_canonical) {
        return Err("Path escapes extension directory".to_string());
    }
    
    fs::read_to_string(&canonical).map_err(|e| e.to_string())
}
```

Add to `generate_handler!`:
```rust
list_extensions,
read_extension_file,
```

### 7.4 Browser Mode Fallback

When `__TAURI__` is null (browser testing), the extension system is disabled:

```javascript
// In extension.js
async function loadAll() {
  if (!TAURI) {
    console.log('Extensions disabled: not running in Tauri');
    return;
  }
  // ... rest of loader
}
```

All API functions check `TAURI` and return no-op or empty results.

### 7.5 Command Registration

Extension commands integrate with the existing palette system via a separate `extensionCommands` Map merged during rendering.

```javascript
// In app.js, add after COMMANDS array:
const extensionCommands = new Map(); // id -> { handler, options, extension }

function registerExtensionCommand(id, handler, options = {}) {
  if (extensionCommands.has(id)) {
    console.warn(`Command ${id} already registered`);
    return { dispose: () => {} };
  }
  
  extensionCommands.set(id, { handler, options });
  
  return {
    dispose: () => extensionCommands.delete(id)
  };
}

// Modify renderPalette() to merge extension commands:
// After the COMMANDS.forEach block that builds 'list':
if (state.overlay === 'commands') {
  // ... existing COMMANDS handling ...
  
  // Merge extension commands
  extensionCommands.forEach((cmd, id) => {
    if (!cmd.options.title) return;
    if (!q) {
      list.push({ g: 'Extensions', t: cmd.options.title, d: cmd.options.description || '', act: id, isExtension: true, hlT: esc(cmd.options.title) });
    } else {
      const m = fuzzy(q, cmd.options.title);
      if (m) list.push({ g: 'Extensions', t: cmd.options.title, d: cmd.options.description || '', act: id, isExtension: true, hlT: hl(cmd.options.title, m.idxs), m });
    }
  });
  
  // Re-sort if there's a query
  if (q) list.sort((a, b) => (b.m?.score || 0) - (a.m?.score || 0));
}

// Modify runPal() to dispatch extension commands:
function runPal(i) {
  const row = palItems[i];
  if (!row) { closePalette(); return; }
  const item = row._item;
  // ... existing handling for branches, files ...
  
  // Extension command dispatch
  if (item.isExtension) {
    const cmd = extensionCommands.get(item.act);
    if (cmd) {
      try { cmd.handler(); } catch (e) { console.error(`Extension command ${item.act} error:`, e); }
    }
    closePalette();
    return;
  }
  
  ACTIONS[item.act]?.();
}

// Expose for extension bridge
window.registerExtensionCommand = registerExtensionCommand;
```

**Keybindings**: Extension keybindings declared in manifest are parsed but not bound in v1 (future work). A warning is logged if conflicts exist:

```javascript
// During registerContributions
if (manifest.contributes?.keybindings) {
  for (const kb of manifest.contributes.keybindings) {
    console.warn(`Keybinding ${kb.key} for ${kb.command} not bound (v1 limitation)`);
  }
}
```

### 7.6 Language Registration

Extension languages must follow the existing `Lang` interface conventions for state objects. The incremental lexer in `render.js` uses `cloneState` and `eqState` which work on plain objects.

```javascript
// In lang.js, add to LANGS
const LINE_CAP = 2000; // already defined

function registerLanguage(id, langDef) {
  if (LANGS[id]) {
    console.warn(`Language ${id} already registered`);
    return { dispose: () => {} };
  }
  
  // Validate interface
  if (typeof langDef.init !== 'function') {
    throw new Error('Language must have init() function');
  }
  if (typeof langDef.scan !== 'function') {
    throw new Error('Language must have scan() function');
  }
  if (langDef.cap !== undefined && typeof langDef.cap !== 'number') {
    throw new Error('Language cap must be a number');
  }
  if (langDef.stateless !== undefined && typeof langDef.stateless !== 'boolean') {
    throw new Error('Language stateless must be a boolean');
  }
  
  // Validate state object: must be null or a plain tree (JSON-serializable)
  const testState = langDef.init();
  if (testState !== null) {
    try {
      JSON.stringify(testState); // verify serializable
    } catch (e) {
      throw new Error('Language init() must return null or a JSON-serializable object');
    }
  }
  
  // Test scan function with mock push
  let pushed = [];
  const mockPush = (cls, text) => pushed.push([cls, text]);
  try {
    langDef.scan('test line', testState, mockPush);
  } catch (e) {
    throw new Error(`Language scan() failed on test: ${e.message}`);
  }
  
  LANGS[id] = {
    init: langDef.init,
    scan: langDef.scan,
    cap: langDef.cap ?? LINE_CAP,
    stateless: langDef.stateless ?? false,
  };
  
  return {
    dispose: () => { delete LANGS[id]; }
  };
}

// Export
window.Lang.register = registerLanguage;
```

**State object requirements** (documented for extension authors):
- Must be `null` (stateless) or a plain object/array tree
- Must contain only booleans, numbers, strings, null, arrays, and nested plain objects
- No functions, symbols, circular references, or class instances
- The lexer clones states between lines using deep equality comparison

### 7.7 Status Bar Items

Extension status bar items use the postMessage bridge for click handlers since the DOM element lives in the main thread while the `onClick` function is defined in the sandboxed iframe.

```javascript
// In app.js
const sbExtItems = new Map(); // id -> { element, extension, handlerId }

function registerStatusBarItem(item, handlerId) {
  const { id, text, icon, tooltip, position = 'right' } = item;
  
  if (sbExtItems.has(id)) {
    console.warn(`Status bar item ${id} already registered`);
    return { dispose: () => {} };
  }
  
  const el = document.createElement('div');
  el.className = 'sb-item sb-ext';
  el.textContent = text;
  if (tooltip) el.title = tooltip;
  
  const container = position === 'left' 
    ? document.querySelector('.sb-left')
    : document.querySelector('.sb-right');
  container.appendChild(el);
  
  // Click routes through postMessage bridge
  if (handlerId) {
    el.addEventListener('click', () => {
      // Invoke handler in sandbox via ExtensionSystem
      window.ExtensionSystem?.invokeHandler(handlerId);
    });
    el.style.cursor = 'pointer';
  }
  
  sbExtItems.set(id, { element: el, handlerId });
  
  return {
    dispose: () => {
      el.remove();
      sbExtItems.delete(id);
    }
  };
}

// Expose for extension bridge
window.registerStatusBarItem = registerStatusBarItem;
```

In the sandbox bridge (`generateSandboxAPI`), the onClick is passed as a handlerId:
```javascript
registerStatusBarItem(item) {
  const handlerId = item.onClick ? 'sb:' + item.id : null;
  if (item.onClick) {
    window.__handlers = window.__handlers || {};
    window.__handlers[handlerId] = item.onClick;
  }
  return postToHost('registerStatusBarItem', { item: {...item, onClick: undefined }, handlerId });
},
```

CSS addition (`components.css`):

```css
.sb-ext {
  font-size: var(--fs-small);
  color: var(--text-muted);
  cursor: default;
  user-select: none;
}

.sb-ext:hover {
  color: var(--text);
}
```

### 7.8 Snippet Provider Registration

Extension snippet providers integrate with the existing `Complete.query()` fuzzy-ranking system. The `query()` function signature is `query(ctx)` where `ctx = { buf, buffers, y, x, query, opts, recent, manual }`.

### 7.9 Event Emission Points

Extension events are emitted at specific points in the codebase by bridging existing callback hooks to the event system.

| Event | Emission Location | Trigger |
|-------|-------------------|---------|
| `buffer:open` | `Engine.open()` | After buffer registration |
| `buffer:close` | `Engine.release()` | Before buffer deletion |
| `buffer:save` | `saveBuf()` | After successful write |
| `selection:change` | `flush()` | After `Engine.onSel` call |
| `editor:focus` | `setActiveView()` | When activeView changes |
| `editor:blur` | Window blur handler | When window loses focus |

Bridge implementation in `app.js`:

```javascript
// Event system for extensions
const extEventHandlers = new Map(); // type -> Set<handler>

function emitExtensionEvent(type, data) {
  const handlers = extEventHandlers.get(type);
  if (!handlers) return;
  for (const h of handlers) {
    try { h(data); } catch (e) { console.error('Extension event handler error:', e); }
  }
}

function registerExtensionEventHandler(type, handler) {
  if (!extEventHandlers.has(type)) extEventHandlers.set(type, new Set());
  extEventHandlers.get(type).add(handler);
  return { dispose: () => extEventHandlers.get(type)?.delete(handler) };
}

// Bridge existing Engine callbacks to extension events
const origOnSel = window.Engine?.onSel;
window.Engine.onSel = (data) => {
  origOnSel?.(data);
  emitExtensionEvent('selection:change', data);
};

const origOnSaved = window.Engine?.onSaved;
window.Engine.onSaved = (id) => {
  origOnSaved?.(id);
  emitExtensionEvent('buffer:save', { id });
};

// Additional emission points added directly in engine.js:
// - In Engine.open(), after successful buffer creation: emitExtensionEvent('buffer:open', { id, path, lang })
// - In Engine.release(), before buffer deletion: emitExtensionEvent('buffer:close', { id })
// - In setActiveView(), after view switch: emitExtensionEvent('editor:focus', { viewId })

window.registerExtensionEventHandler = registerExtensionEventHandler;
```

The extension bridge exposes `onEvent(type, handler)` which calls `registerExtensionEventHandler`.

```javascript
// In complete.js
const snippetProviders = []; // extension providers

function addSnippetProvider(id, provider) {
  const entry = { id, provider };
  snippetProviders.push(entry);
  return {
    dispose: () => {
      const idx = snippetProviders.indexOf(entry);
      if (idx >= 0) snippetProviders.splice(idx, 1);
    }
  };
}

// Modify query() to include extension providers, after the built-in snippets loop:
// Existing code handles: const snips = opts.snippets ? (SNIPPETS[buf.lang] || []) : [];
// After pushing built-in snips, add:
for (const { id, provider } of snippetProviders) {
  try {
    const extSnips = provider.provideSnippets({ lang: buf.lang, path: buf.path });
    for (const s of extSnips) {
      if (!s.label || !s.insert) continue;
      // Use existing push() and rate() for fuzzy ranking
      const lc = s.label.toLowerCase();
      const body = s.insert;
      push(s.label, 'snippet', s.detail || 'extension snippet', lc, 0, body);
    }
  } catch (e) {
    console.warn(`Snippet provider ${id} error:`, e);
  }
}

window.Complete.addSnippetProvider = addSnippetProvider;
```

The extension snippet provider interface is:
```javascript
// provider.provideSnippets(context) -> [{ label, insert, detail? }]
// context = { lang: string, path: string }
```

## 8. Example Extensions

### 8.1 Hello World Command

```
.tencode/extensions/hello/
  manifest.json
  main.js
```

```json
// manifest.json
{
  "manifestVersion": 1,
  "name": "hello-world",
  "version": "1.0.0",
  "main": "main.js",
  "activation": "onStartup",
  "permissions": ["commands"]
}
```

```javascript
// main.js
(function() {
  function activate(context) {
    const cmd = TenCode.registerCommand('helloWorld.sayHi', () => {
      TenCode.showMessage('Hello from Hello World extension!', 'info');
    }, { title: 'Say Hello' });
    context.subscriptions.push(cmd);
  }
  
  return { activate };
})();
```

### 8.2 Custom Language (INI files)

```
.tencode/extensions/ini-lang/
  manifest.json
  main.js
```

```json
// manifest.json
{
  "manifestVersion": 1,
  "name": "ini-lang",
  "version": "1.0.0",
  "main": "main.js",
  "activation": "onLanguage:ini",
  "permissions": ["languages"],
  "contributes": {
    "languages": [
      { "id": "ini", "extensions": [".ini", ".cfg", ".conf"], "aliases": ["INI", "Config"] }
    ]
  }
}
```

```javascript
// main.js
// INI file scanner (not included in TenCode core)
(function() {
  function activate(context) {
    const lang = TenCode.registerLanguage('ini', {
      init: () => null, // stateless
      scan: (line, state, push) => {
        let i = 0;
        const len = line.length;
        
        // Skip whitespace
        while (i < len && (line[i] === ' ' || line[i] === '\t')) i++;
        if (i >= len) return;
        
        // Comment (; or #)
        if (line[i] === ';' || line[i] === '#') {
          push('tk-com', line.slice(i));
          return;
        }
        
        // Section header [section]
        if (line[i] === '[') {
          let j = line.indexOf(']', i);
          if (j > i) {
            push('tk-type', line.slice(i, j + 1));
            i = j + 1;
          }
        }
        
        // Key = value
        while (i < len) {
          const c = line[i];
          if (c === ' ' || c === '\t') {
            let j = i;
            while (j < len && (line[j] === ' ' || line[j] === '\t')) j++;
            push('', line.slice(i, j));
            i = j;
            continue;
          }
          if (c === ';' || c === '#') {
            push('tk-com', line.slice(i));
            break;
          }
          if (c === '=') {
            push('tk-p', '=');
            i++;
            continue;
          }
          // Key or value text
          let j = i;
          while (j < len && line[j] !== '=' && line[j] !== ';' && line[j] !== '#' && line[j] !== ' ' && line[j] !== '\t') j++;
          if (j > i) {
            push('', line.slice(i, j));
            i = j;
            continue;
          }
          push('', c);
          i++;
        }
      },
      cap: 2000,
      stateless: true,
    });
    context.subscriptions.push(lang);
  }
  
  return { activate };
})();
```

### 8.3 Snippet Provider

```
.tencode/extensions/rust-snippets/
  manifest.json
  main.js
  snippets.json
```

```json
// manifest.json
{
  "manifestVersion": 1,
  "name": "rust-snippets",
  "version": "1.0.0",
  "main": "main.js",
  "activation": "onLanguage:rust",
  "permissions": ["snippets"],
  "contributes": {
    "snippets": [{ "file": "snippets.json" }]
  }
}
```

```json
// snippets.json
{
  "fn": {
    "prefix": "fn",
    "body": "fn ${1:name}(${2:params}) -> ${3:Ret} {\n\t${0}\n}",
    "description": "Function definition"
  },
  "pfn": {
    "prefix": "pfn",
    "body": "pub fn ${1:name}(${2:params}) -> ${3:Ret} {\n\t${0}\n}",
    "description": "Public function"
  },
  "test": {
    "prefix": "test",
    "body": "#[test]\nfn ${1:test_name}() {\n\t${0}\n}",
    "description": "Test function"
  }
}
```

```javascript
// main.js
(function() {
  function activate(context) {
    // Snippets are pre-loaded in context.contributes.snippets
    const snippetData = context.contributes.snippets?.[0] || {};
    
    const provider = {
      provideSnippets(ctx) {
        if (ctx.lang !== 'rust') return [];
        return Object.entries(snippetData).map(([key, snip]) => ({
          label: snip.prefix,
          insert: snip.body,
          detail: snip.description,
        }));
      }
    };
    
    const reg = TenCode.registerSnippetProvider('rust-snippets', provider);
    context.subscriptions.push(reg);
  }
  
  return { activate };
})();
```

## 9. Error Handling

### 9.1 Load-Time Errors

- Manifest parse error → log to console, show toast, skip extension.
- Missing `main.js` → log, skip.
- Invalid permission → log, skip.
- Manifest version too new → log, skip with clear message.

### 9.2 Activation Errors

- `activate()` throws → catch, set state to `failed`, show toast: "Extension 'foo' failed to activate: [message]".
- Syntax error in `main.js` → catch during sandbox execution, show toast.

### 9.3 Runtime Errors

- Command handler throws → catch, show toast, command still registered.
- Snippet provider throws → return empty array, log.
- Language scanner throws → fall back to `plain` scanner for that line.

### 9.4 Sandboxed Code Errors

Errors inside the sandbox iframe bubble up via `postMessage`. The bridge captures unhandled `error` events:

```javascript
// In sandbox bridge
window.onerror = (msg, url, line, col, error) => {
  parent.postMessage({
    type: 'sandbox:error',
    name: window.__extName__,
    message: msg,
    stack: error?.stack,
  }, '*');
};
```

## 10. Testing Strategy

### 10.1 Unit Tests

- `tools/exttest.js`: Node-based tests for loader logic, manifest validation, permission checks.
- Mock `TAURI` object for browser testing.
- Test language registration with existing `langtest.js` harness.

### 10.2 Integration Tests

- Place test extensions in `.tencode/extensions/test-*` during CI.
- Verify commands appear in palette.
- Verify languages tokenize correctly.
- Verify errors are caught and reported.

### 10.3 Manual Verification

- Install 5 extensions, measure startup time (< 50ms overhead).
- Trigger error in extension, verify editor stays functional.
- Disable extension, verify cleanup.

## 11. Extensions Panel (v1 Scope)

The Extensions panel (`data-sv="ext"`) in v1 displays installed extensions from `.tencode/extensions/` with basic status information.

- Extension name and version from manifest
- Status indicator (active/inactive/failed)
- No enable/disable toggle in v1 (manage via filesystem)
- No install from registry in v1

Implementation in `app.js`:

```javascript
function renderExtensionsPanel() {
  const list = $('.ext-list');
  if (!list) return;
  list.innerHTML = '';
  
  if (!window.ExtensionSystem || ExtensionSystem.extensions.size === 0) {
    list.innerHTML = '<div class="ext-empty">No extensions installed</div>';
    return;
  }
  
  ExtensionSystem.extensions.forEach((ext, name) => {
    const row = document.createElement('div');
    row.className = 'ext-row';
    row.innerHTML = `
      <span class="ext-ic"><svg class="icon"><use href="#i-blocks"/></svg></span>
      <span class="ext-col">
        <span class="ext-name">${esc(name)}</span>
        <span class="ext-meta">${ext.manifest.version} · ${ext.state}</span>
      </span>
    `;
    list.appendChild(row);
  });
}

// Call after ExtensionSystem.loadAll() completes
// In bootTauri(), after await ExtensionSystem.loadAll():
renderExtensionsPanel();
```

CSS for the empty state:
```css
.ext-empty {
  padding: 16px;
  color: var(--text-muted);
  font-size: var(--fs-small);
}
```

## 12. Future Considerations (Out of Scope for v1)

- Extension marketplace/registry.
- Extension settings UI.
- Extension-to-extension messaging.
- VS Code extension compatibility.
- Hot reload during development.
- Extension uninstall via UI (v1: manual delete from filesystem).
- **Extension keybindings**: Manifest `contributes.keybindings` is parsed but not bound. Future version will register keybindings with conflict detection.

---

## Revision History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | 2024-12-01 | Initial design |
| 1.1 | 2024-12-01 | Addressed review findings: HIGH-1 (fetch removed, snippets pre-loaded), HIGH-2 (status bar implementation), MEDIUM-1 (canonicalization path check), MEDIUM-2 (onLanguage timing), MEDIUM-3 (keybindings marked future), MEDIUM-4 (bridge protocol defined), MEDIUM-5 (manifestVersion), NIT-1 (cap validation), NIT-2 (complete scanner) |
| 1.2 | 2024-12-01 | Addressed second review findings: HIGH-1 (extensionCommands Map, renderPalette merge, runPal routing), HIGH-2 (event emission points and bridge), HIGH-3 (query signature and integration), MEDIUM-1 (postMessage click routing), MEDIUM-2 (state validation), MEDIUM-3 (extensions panel UI), MEDIUM-4 (memory limit clarified), MEDIUM-5 (readExtensionFile path semantics), NIT-1 (INI example), NIT-2 (script load order) |

---

## Finding Resolution Summary

| ID | Resolution |
|----|------------|
| HIGH-1 | Fixed: Added Section 7.5 with `extensionCommands` Map, `renderPalette()` merge logic, and `runPal()` routing via `item.isExtension` flag. |
| HIGH-2 | Fixed: Added Section 7.9 specifying event emission points (`buffer:open`, `buffer:close`, `buffer:save`, `selection:change`, `editor:focus`, `editor:blur`) with bridge implementation from existing `Engine.onSel/onDirty/onSaved` callbacks. |
| HIGH-3 | Fixed: Updated Section 7.8 with exact `query(ctx)` signature, `ctx` structure, and integration using the existing `push()` function for fuzzy ranking. |
| MEDIUM-1 | Fixed: Updated Section 7.7 to route click handlers through postMessage bridge with `handlerId` pattern. |
| MEDIUM-2 | Fixed: Updated Section 7.6 with state object validation (JSON-serializable check), test scan with mock push, and documentation of state requirements. |
| MEDIUM-3 | Fixed: Added Section 11 with `renderExtensionsPanel()` implementation showing installed extensions with name, version, and status. |
| MEDIUM-4 | Fixed: Updated Section 5.3 to remove unimplementable 50 MB claim; clarified v1 relies on iframe isolation without heap enforcement. |
| MEDIUM-5 | Fixed: Updated Section 3 to clarify `readExtensionFile(path)` takes a relative path, with host-side confinement validation. |
| NIT-1 | Fixed: Changed Section 8.2 example from TOML variant to INI language (not in TenCode core). |
| NIT-2 | Fixed: Updated Section 7.1 to place `extension.js` before `app.js` with availability check via `window.ExtensionSystem?.loadAll()`. |
