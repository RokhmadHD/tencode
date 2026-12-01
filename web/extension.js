/* ==========================================================================
   extension.js — extension system core: sandbox iframe, registry Maps,
   manifest validation, load/activate lifecycle. UMD: module.exports in Node,
   window.ExtensionSystem in the app.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ExtensionSystem = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TAURI = typeof window !== 'undefined' && window.__TAURI__;

  // Registry Maps
  const extensions = new Map(); // name → {manifest, state, context, permissions}
  const commands = new Map();   // id → {handler, extension}
  const languages = new Map();  // id → langDef
  const snippetProviders = []; // array of {provider, extension}
  const statusItems = new Map(); // id → {element, extension}

  // Sandbox state
  let sandbox = null;
  let messageSeq = 0;
  const pendingMessages = new Map(); // seq → {resolve, reject, timer}

  // Valid permissions whitelist
  const VALID_PERMS = new Set([
    'buffer.read', 'buffer.write',
    'commands.register', 'commands.invoke',
    'languages.register',
    'snippets.register',
    'statusBar.register',
    'messages.show',
    'files.read',
    'events.subscribe',
  ]);

  /* ------------------------------------------------------------- sandbox */

  function createSandbox() {
    if (sandbox) return sandbox;
    const iframe = document.createElement('iframe');
    iframe.id = 'ext-sandbox';
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.style.display = 'none';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = 'none';
    document.body.appendChild(iframe);
    sandbox = iframe;
    window.addEventListener('message', handleSandboxMessage);
    return sandbox;
  }

  function handleSandboxMessage(e) {
    if (!sandbox || e.source !== sandbox.contentWindow) return;
    const { type, seq, payload, error } = e.data || {};
    if (type === 'sandbox:response' || type === 'sandbox:error') {
      const pending = pendingMessages.get(seq);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingMessages.delete(seq);
      if (type === 'sandbox:error' || error) {
        pending.reject(error || new Error('Sandbox error'));
      } else {
        pending.resolve(payload);
      }
    } else if (type === 'sandbox:handler:invoke') {
      // Handler invoked from sandbox (e.g., registered command)
      const { handlerId, args } = e.data;
      const cmd = commands.get(handlerId);
      if (cmd && typeof cmd.handler === 'function') {
        try {
          const result = cmd.handler(...(args || []));
          // Send result back if needed
          if (e.ports && e.ports[0]) {
            e.ports[0].postMessage({ result });
          }
        } catch (err) {
          console.error(`Extension handler error (${handlerId}):`, err);
        }
      }
    }
  }

  function sendToSandbox(extName, method, args, handlerFn) {
    return new Promise((resolve, reject) => {
      const seq = ++messageSeq;
      const msg = { type: 'host:invoke', seq, extName, method, args };
      const timer = setTimeout(() => {
        pendingMessages.delete(seq);
        reject(new Error('Sandbox timeout'));
      }, 5000);
      pendingMessages.set(seq, { resolve, reject, timer });
      createSandbox();
      sandbox.contentWindow.postMessage(msg, '*');
    });
  }

  /* ----------------------------------------------------- manifest validation */

  const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/;
  const NAME_RE = /^[a-z][a-z0-9-]{1,49}$/;

  function validateManifest(m) {
    if (!m || typeof m !== 'object') return 'manifest must be an object';
    if (m.manifestVersion !== undefined && m.manifestVersion > 1) {
      return 'manifestVersion too high (max 1)';
    }
    if (!m.name || !NAME_RE.test(m.name)) {
      return 'invalid name (must be lowercase, start with letter, 2-50 chars)';
    }
    if (!m.version || !SEMVER_RE.test(m.version)) {
      return 'invalid version (must be semver)';
    }
    if (!m.main || typeof m.main !== 'string' || !m.main.endsWith('.js')) {
      return 'main must be a .js file path';
    }
    if (m.permissions !== undefined) {
      if (!Array.isArray(m.permissions)) return 'permissions must be an array';
      for (const p of m.permissions) {
        if (typeof p !== 'string' || !VALID_PERMS.has(p)) {
          return `invalid permission: ${p}`;
        }
      }
    }
    return null; // null = valid
  }

  /* ----------------------------------------------------- load / activate */

  function hasOpenBuffer(lang) {
    if (typeof Engine === 'undefined' || !Engine.buffers) return false;
    for (const buf of Engine.buffers.values()) {
      if (buf.lang === lang) return true;
    }
    return false;
  }

  async function loadAll() {
    if (!TAURI) return; // Browser mode: no-op
    try {
      const { invoke } = TAURI.core;
      const dirs = await invoke('list_extensions');
      if (!Array.isArray(dirs)) return;
      for (const dir of dirs) {
        try {
          await loadExtension(dir);
        } catch (err) {
          console.error(`Failed to load extension ${dir}:`, err);
          if (typeof showNotice === 'function') {
            showNotice(`Extension load failed: ${dir}`);
          }
        }
      }
    } catch (err) {
      console.error('Failed to list extensions:', err);
    }
  }

  async function loadExtension(name) {
    if (!TAURI) return;
    const { invoke } = TAURI.core;
    const manifestJson = await invoke('read_extension_file', { name, file: 'manifest.json' });
    let manifest;
    try {
      manifest = JSON.parse(manifestJson);
    } catch (e) {
      throw new Error('Invalid manifest.json');
    }
    const err = validateManifest(manifest);
    if (err) throw new Error(err);
    if (extensions.has(manifest.name)) {
      throw new Error(`Extension ${manifest.name} already loaded`);
    }
    const ext = {
      name: manifest.name,
      manifest,
      permissions: new Set(manifest.permissions || []),
      state: 'loaded',
      context: {
        subscriptions: [],
        extensionPath: name,
        contributes: manifest.contributes || {},
      },
    };
    // Pre-load snippet files if contributed
    if (manifest.contributes && manifest.contributes.snippets) {
      // Snippets will be loaded during activation
    }
    extensions.set(manifest.name, ext);
    // Check activation events
    const activation = manifest.activationEvents || [];
    let shouldActivate = false;
    for (const event of activation) {
      if (event === 'onStartup') {
        shouldActivate = true;
        break;
      }
      if (event.startsWith('onLanguage:')) {
        const lang = event.slice(11);
        if (hasOpenBuffer(lang)) {
          shouldActivate = true;
          break;
        }
      }
    }
    if (shouldActivate) {
      await activateExtension(manifest.name);
    }
  }

  async function activateExtension(name) {
    if (!TAURI) return;
    const ext = extensions.get(name);
    if (!ext) throw new Error(`Extension ${name} not found`);
    if (ext.state === 'active') return;
    ext.state = 'activating';
    const { invoke } = TAURI.core;
    const mainJs = await invoke('read_extension_file', { name, file: ext.manifest.main });
    await executeInSandbox(ext, mainJs);
    ext.state = 'active';
    registerContributions(ext);
  }

  function executeInSandbox(ext, code) {
    return new Promise((resolve, reject) => {
      createSandbox();
      const apiCode = generateSandboxAPI(ext);
      const wrappedCode = `
;(function() {
  'use strict';
  let exports = {};
  ${apiCode}
  try {
    ${code}
    if (exports.activate && typeof exports.activate === 'function') {
      const result = exports.activate(window.TenCode && window.TenCode._context);
      if (result && typeof result.then === 'function') {
        result.then(() => {
          window.parent.postMessage({ type: 'sandbox:ready', seq: 0 }, '*');
        }).catch((e) => {
          window.parent.postMessage({ type: 'sandbox:error', seq: 0, error: e && e.message }, '*');
        });
      } else {
        window.parent.postMessage({ type: 'sandbox:ready', seq: 0 }, '*');
      }
    } else {
      window.parent.postMessage({ type: 'sandbox:ready', seq: 0 }, '*');
    }
  } catch (e) {
    window.parent.postMessage({ type: 'sandbox:error', seq: 0, error: e && e.message }, '*');
  }
})();
      `;
      const blob = new Blob([wrappedCode], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      const timer = setTimeout(() => {
        URL.revokeObjectURL(url);
        reject(new Error('Sandbox activation timeout'));
      }, 5000);
      const handler = (e) => {
        if (e.source !== sandbox.contentWindow) return;
        const { type, error } = e.data || {};
        if (type === 'sandbox:ready') {
          clearTimeout(timer);
          window.removeEventListener('message', handler);
          URL.revokeObjectURL(url);
          resolve();
        } else if (type === 'sandbox:error') {
          clearTimeout(timer);
          window.removeEventListener('message', handler);
          URL.revokeObjectURL(url);
          reject(new Error(error || 'Sandbox activation failed'));
        }
      };
      window.addEventListener('message', handler);
      sandbox.srcdoc = `<!DOCTYPE html><html><head><script src="${url}"><\/script></head><body></body></html>`;
    });
  }

  function generateSandboxAPI(ext) {
    const perms = ext.permissions;
    const extName = ext.name;
    return `
window.TenCode = {
  version: '1.0.0',
  _context: null,
  registerCommand: function(id, handler) {
    postToHost({ method: 'registerCommand', args: [id] });
    window._tenHandlers = window._tenHandlers || {};
    window._tenHandlers[id] = handler;
  },
  registerLanguage: function(langDef) {
    postToHost({ method: 'registerLanguage', args: [langDef] });
  },
  registerSnippetProvider: function(provider) {
    postToHost({ method: 'registerSnippetProvider', args: [provider] });
  },
  registerStatusBarItem: function(id, opts) {
    postToHost({ method: 'registerStatusBarItem', args: [id, opts] });
  },
  getActiveBuffer: ${perms.has('buffer.read') ? `function() {
    return postToHostSync({ method: 'getActiveBuffer' });
  }` : 'function() { throw new Error("Missing permission: buffer.read"); }'},
  getSelection: ${perms.has('buffer.read') ? `function() {
    return postToHostSync({ method: 'getSelection' });
  }` : 'function() { throw new Error("Missing permission: buffer.read"); }'},
  getText: ${perms.has('buffer.read') ? `function(buf, start, end) {
    return postToHostSync({ method: 'getText', args: [buf, start, end] });
  }` : 'function() { throw new Error("Missing permission: buffer.read"); }'},
  insertText: ${perms.has('buffer.write') ? `function(text) {
    postToHost({ method: 'insertText', args: [text] });
  }` : 'function() { throw new Error("Missing permission: buffer.write"); }'},
  showMessage: function(msg, severity) {
    postToHost({ method: 'showMessage', args: [msg, severity || 'info'] });
  },
  readExtensionFile: ${perms.has('files.read') ? `function(path) {
    return postToHostSync({ method: 'readExtensionFile', args: [path] });
  }` : 'function() { throw new Error("Missing permission: files.read"); }'},
  onEvent: function(event, handler) {
    postToHost({ method: 'subscribe', args: [event] });
    window._tenEvents = window._tenEvents || {};
    window._tenEvents[event] = window._tenEvents[event] || [];
    window._tenEvents[event].push(handler);
  },
  dispose: function() {
    postToHost({ method: 'dispose' });
  }
};
function postToHost(msg) {
  window.parent.postMessage({ type: 'host:invoke', extName: '${extName}', payload: msg }, '*');
}
function postToHostSync(msg) {
  // For sync operations, we just post and return a placeholder
  // Real implementation would use MessageChannel for sync-like behavior
  postToHost(msg);
  return null;
}
window.addEventListener('message', function(e) {
  if (e.source !== window.parent) return;
  const { type, handlerId, args } = e.data || {};
  if (type === 'host:invoke:handler' && handlerId && window._tenHandlers && window._tenHandlers[handlerId]) {
    try {
      window._tenHandlers[handlerId].apply(null, args || []);
    } catch (err) {
      console.error('Handler error:', err);
    }
  }
  if (type === 'host:event' && e.data.event && window._tenEvents && window._tenEvents[e.data.event]) {
    for (const h of window._tenEvents[e.data.event]) {
      try { h(e.data.data); } catch (err) { console.error('Event handler error:', err); }
    }
  }
});
    `.trim();
  }

  function registerContributions(ext) {
    const c = ext.context.contributes;
    if (!c) return;
    // Register commands
    if (c.commands && Array.isArray(c.commands)) {
      for (const cmd of c.commands) {
        if (cmd.command && typeof cmd.handler === 'function') {
          commands.set(cmd.command, { handler: cmd.handler, extension: ext.name });
        }
      }
    }
    // Register languages
    if (c.languages && Array.isArray(c.languages)) {
      for (const lang of c.languages) {
        if (lang.id) {
          languages.set(lang.id, lang);
        }
      }
    }
    // Register snippet providers
    if (c.snippets) {
      snippetProviders.push({ provider: c.snippets, extension: ext.name });
    }
    // Register status bar items
    if (c.statusBar && Array.isArray(c.statusBar)) {
      for (const item of c.statusBar) {
        if (item.id) {
          statusItems.set(item.id, { element: null, extension: ext.name, config: item });
        }
      }
    }
  }

  function invokeHandler(handlerId, ...args) {
    const cmd = commands.get(handlerId);
    if (cmd && typeof cmd.handler === 'function') {
      try {
        return cmd.handler(...args);
      } catch (err) {
        console.error(`Extension handler error (${handlerId}):`, err);
      }
    }
  }

  async function installExtension(zipPath) {
    if (!TAURI) return { success: false, error: 'Not in Tauri' };
    const { invoke } = TAURI.core;
    try {
      const result = await invoke('install_extension', { zipPath });
      if (result.success) {
        await loadExtension(result.name);
      }
      return result;
    } catch (e) {
      return { success: false, error: typeof e === 'string' ? e : e?.message || String(e) };
    }
  }

  async function uninstallExtension(name) {
    if (!TAURI) return { success: false, error: 'Not in Tauri' };
    const { invoke } = TAURI.core;
    try {
      const result = await invoke('uninstall_extension', { name });
      if (result.success) {
        extensions.delete(name);
      }
      return result;
    } catch (e) {
      return { success: false, error: typeof e === 'string' ? e : e?.message || String(e) };
    }
  }

  async function refresh() {
    if (!TAURI) return;
    extensions.clear();
    await loadAll();
  }

  return {
    loadAll,
    loadExtension,
    activateExtension,
    extensions,
    commands,
    languages,
    snippetProviders,
    statusItems,
    validateManifest,
    invokeHandler,
    installExtension,
    uninstallExtension,
    refresh,
    _createSandbox: createSandbox,
    _sendToSandbox: sendToSandbox,
  };
});
