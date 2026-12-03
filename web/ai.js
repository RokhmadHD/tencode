/**
 * AI Sidebar Module (Phase 2 - Streaming Chat Infrastructure)
 * UMD module: window.AISidebar
 *
 * Provides streaming chat for Ollama and OpenAI-compatible APIs.
 * All HTTP calls go through Rust backend.
 */

(function(global) {
  'use strict';

  // ==================== Constants ====================
  const ACK_THRESHOLD = 16 * 1024; // 16 KB

  // ==================== State ====================
  const state = {
    sessions: [],
    activeSession: null,
    config: null,
    isStreaming: false,
    streamingId: null,
    streamingContent: '',
    messages: [],
    context: [],
    tokenCount: 0,
    contextWindow: 8192,
    renderedChars: 0,
    lastAck: 0,
    // MCP state
    mcpTools: [],
    mcpPendingApproval: null,
    mcpStarted: false,
  };

  // Event unsubs
  let unsubs = [];

  // ==================== Tauri Helpers ====================
  const TAURI = global.__TAURI__;
  const invoke = TAURI ? TAURI.core.invoke : () => Promise.reject('No Tauri');
  const listen = TAURI ? TAURI.core.event.listen : () => () => {};

  // ==================== Config ====================
  async function loadConfig() {
    if (!TAURI) return null;
    try {
      state.config = await invoke('ai_config_get');
      return state.config;
    } catch (e) {
      console.error('Failed to load AI config:', e);
      return null;
    }
  }

  async function saveConfig(config) {
    if (!TAURI) return;
    try {
      await invoke('ai_config_set', { config });
      state.config = await invoke('ai_config_get');
    } catch (e) {
      console.error('Failed to save AI config:', e);
      throw e;
    }
  }

  // ==================== Sessions ====================
  async function listSessions() {
    if (!TAURI) return [];
    try {
      state.sessions = await invoke('ai_session_list');
      return state.sessions;
    } catch (e) {
      console.error('Failed to list sessions:', e);
      return [];
    }
  }

  async function loadSession(id) {
    if (!TAURI) return null;
    try {
      const session = await invoke('ai_session_load', { id });
      state.activeSession = session;
      state.messages = session.messages || [];
      state.context = session.context || [];
      state.tokenCount = session.tokenCount || 0;
      return session;
    } catch (e) {
      console.error('Failed to load session:', e);
      return null;
    }
  }

  async function saveCurrentSession() {
    if (!TAURI || !state.activeSession) return;
    try {
      const session = {
        ...state.activeSession,
        messages: state.messages,
        context: state.context,
        tokenCount: state.tokenCount,
      };
      await invoke('ai_session_save', { session });
    } catch (e) {
      console.error('Failed to save session:', e);
    }
  }

  async function createSession() {
    const id = generateId();
    const session = {
      id,
      title: 'New conversation',
      provider: state.config?.provider || 'ollama',
      model: state.config?.provider === 'ollama'
        ? (state.config?.ollamaModel || 'llama3.2')
        : (state.config?.openaiModel || 'gpt-4o-mini'),
      created: Date.now(),
      messages: [],
      context: [],
      tokenCount: 0,
    };
    state.activeSession = session;
    state.messages = [];
    state.context = [];
    state.tokenCount = 0;
    await saveCurrentSession();
    await listSessions();
    renderSessionSelector();
    renderMessages();
    return session;
  }

  function generateId() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }

  // ==================== Models ====================
  async function listModels() {
    if (!TAURI) return [];
    try {
      return await invoke('ai_models_list');
    } catch (e) {
      console.error('Failed to list models:', e);
      return [];
    }
  }

  async function getContextWindow(model, provider) {
    if (!TAURI) return 8192;
    try {
      return await invoke('ai_model_get_context', { model, provider });
    } catch (e) {
      console.error('Failed to get context window:', e);
      return 8192;
    }
  }

  // ==================== Streaming ====================
  async function sendMessage(content) {
    if (!TAURI || state.isStreaming || !content.trim()) return;

    // Check token limit before sending
    const shouldBlock = checkAndCompact();
    if (shouldBlock) {
      showError('Context exceeds 80% of token limit. Remove some context items.');
      return;
    }

    // Add user message
    const userMsg = {
      role: 'user',
      content: content.trim(),
      timestamp: Date.now(),
    };
    state.messages.push(userMsg);
    state.tokenCount += estimateTokens(content);

    // Prepare request
    const request = {
      provider: state.activeSession?.provider || state.config?.provider || 'ollama',
      model: state.activeSession?.model || state.config?.ollamaModel || 'llama3.2',
      messages: state.messages.slice(), // copy
      context: state.context,
    };

    // Clear input
    const input = document.getElementById('ai-input');
    if (input) input.value = '';

    // Render user message
    renderMessages();

    // Start streaming
    state.isStreaming = true;
    state.streamingContent = '';
    state.renderedChars = 0;
    state.lastAck = 0;
    updateSendButton();

    try {
      state.streamingId = await invoke('ai_chat_send', { request });
    } catch (e) {
      console.error('Failed to send message:', e);
      showError(e);
      state.isStreaming = false;
      updateSendButton();
    }
  }

  function cancelRequest() {
    if (!TAURI || !state.streamingId) return;
    invoke('ai_chat_cancel', { requestId: state.streamingId }).catch(console.error);
    state.isStreaming = false;
    state.streamingId = null;
    updateSendButton();
  }

  function handleChunk(payload) {
    if (payload.id !== state.streamingId) return;

    state.streamingContent += payload.delta;

    // Update or add assistant message
    const lastMsg = state.messages[state.messages.length - 1];
    if (lastMsg && lastMsg.role === 'assistant') {
      lastMsg.content = state.streamingContent;
    } else {
      state.messages.push({
        role: 'assistant',
        content: state.streamingContent,
        timestamp: Date.now(),
      });
    }

    // Render
    renderMessages();

    // ACK for backpressure
    state.renderedChars += payload.delta.length;
    if (state.renderedChars - state.lastAck > ACK_THRESHOLD) {
      invoke('ai_chunk_ack', {
        requestId: state.streamingId,
        renderedCount: state.renderedChars
      }).catch(() => {});
      state.lastAck = state.renderedChars;
    }
  }

  function handleDone(payload) {
    if (payload.id !== state.streamingId) return;

    state.isStreaming = false;
    state.streamingId = null;
    state.streamingContent = '';

    // Update token count if provided
    if (payload.tokenCount) {
      state.tokenCount = payload.tokenCount;
    } else {
      // Estimate
      const lastMsg = state.messages[state.messages.length - 1];
      if (lastMsg && lastMsg.role === 'assistant') {
        state.tokenCount += estimateTokens(lastMsg.content);
      }
    }

    // Update session title if first exchange
    if (state.messages.length === 2 && state.activeSession) {
      state.activeSession.title = state.messages[0].content.slice(0, 50);
    }

    updateSendButton();
    updateTokenCount();
    saveCurrentSession();
    listSessions().then(renderSessionSelector);
  }

  function handleError(payload) {
    if (payload.id !== state.streamingId) return;

    state.isStreaming = false;
    state.streamingId = null;
    state.streamingContent = '';

    showError(payload.message);
    updateSendButton();
  }

  // ==================== Token Estimation ====================
  function estimateTokens(text) {
    // Whitespace-based approximation: ~4 chars per token
    // Add 10% safety margin
    return Math.ceil(text.length / 4 * 1.1);
  }

  // ==================== Context ====================
  function addContext(item) {
    state.context.push(item);
    state.tokenCount += estimateTokens(item.content || '');
    renderContext();
    updateTokenCount();
  }

  function removeContext(index) {
    const item = state.context[index];
    if (item) {
      state.tokenCount -= estimateTokens(item.content || '');
    }
    state.context.splice(index, 1);
    renderContext();
    updateTokenCount();
  }

  function clearContext() {
    state.context = [];
    renderContext();
    updateTokenCount();
  }

  // ==================== Context Picker ====================
  async function addFileContext(path) {
    if (!TAURI) return;
    try {
      const content = await invoke('ai_context_read_file', { path });
      const name = path.split('/').pop();
      addContext({ kind: 'file', path, content });
    } catch (e) {
      console.error('Failed to add file context:', e);
      showError(e);
    }
  }

  function addSelectionContext() {
    // Get selection from editor
    const selection = window.Engine?.getSelection?.();
    if (!selection || !selection.text) {
      showError('No selection available');
      return;
    }
    const path = window.Engine?.getCurrentFile?.() || 'selection';
    const lineStart = selection.startLine || 1;
    const lineEnd = selection.endLine || 1;
    addContext({
      kind: 'selection',
      path: path + `:${lineStart}-${lineEnd}`,
      content: selection.text,
      lineStart,
      lineEnd,
    });
  }

  function addTerminalContext(maxLines = 500) {
    // Get terminal buffer from TermPanel
    const buffer = window.TermPanel?.getBuffer?.(maxLines);
    if (!buffer) {
      showError('No terminal content available');
      return;
    }
    addContext({ kind: 'terminal', content: buffer });
  }

  // ==================== Token Count ====================
  function updateTokenCount() {
    const el = document.getElementById('ai-tokens');
    if (!el) return;

    const limit = state.activeSession?.contextWindow || state.contextWindow || 4096;
    const count = state.tokenCount;
    const percent = Math.round((count / limit) * 100);

    // Build display text
    el.textContent = `~${count} / ${limit} (${percent}%)`;

    // Update warning/error classes
    const container = el.closest('.ai-token-count');
    if (container) {
      container.classList.remove('warn', 'error');
      if (percent >= 80) {
        container.classList.add('error');
      } else if (percent >= 65) {
        container.classList.add('warn');
      }
    }
  }

  function checkAndCompact() {
    const limit = state.activeSession?.contextWindow || state.contextWindow || 4096;
    const percent = Math.round((state.tokenCount / limit) * 100);
    
    if (percent >= 65) {
      // Show compact notice
      const container = document.querySelector('.ai-token-count');
      if (container) {
        container.classList.add('compact-notice');
      }
      // Future: if config.autoCompact, run compactContext()
    }
    return percent >= 80; // Return true if we should block sending
  }

  // ==================== UI Rendering ====================
  function renderMessages() {
    const container = document.getElementById('ai-messages');
    if (!container) return;

    // Keep empty state if no messages
    if (state.messages.length === 0) {
      container.innerHTML = `
        <div class="ai-empty" id="ai-empty">
          <svg class="icon"><use href="#i-ai"/></svg>
          <p>Start a conversation</p>
          <button class="btn btn-ghost" id="ai-ask-file">Ask about current file</button>
        </div>
      `;
      wireEmptyState();
      return;
    }

    container.innerHTML = state.messages.map(msg => {
      const isStreaming = state.isStreaming && msg.role === 'assistant' &&
        msg === state.messages[state.messages.length - 1];
      return `
        <div class="ai-msg ai-msg-${msg.role}${isStreaming ? ' ai-msg-streaming' : ''}">
          <div class="ai-msg-content">${escapeHtml(msg.content)}</div>
        </div>
      `;
    }).join('');

    // Scroll to bottom
    container.scrollTop = container.scrollHeight;
  }

  function renderContext() {
    const container = document.getElementById('ai-context');
    if (!container) return;

    if (state.context.length === 0) {
      container.innerHTML = '';
      return;
    }

    container.innerHTML = state.context.map((item, i) => {
      const icon = item.kind === 'file' ? 'i-file' :
        item.kind === 'selection' ? 'i-file' : 'i-terminal';
      const label = item.path || item.kind;
      return `
        <div class="ai-ctx-chip" role="listitem">
          <svg class="icon"><use href="#${icon}"/></svg>
          <span class="ai-ctx-name">${escapeHtml(label)}</span>
          <button class="ai-ctx-remove" data-idx="${i}" aria-label="Remove">×</button>
        </div>
      `;
    }).join('');

    // Wire remove buttons
    container.querySelectorAll('.ai-ctx-remove').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.idx, 10);
        removeContext(idx);
      });
    });
  }

  function renderSessionSelector() {
    const select = document.getElementById('ai-session');
    if (!select) return;

    const currentId = state.activeSession?.id || '';
    select.innerHTML = '<option value="">New session</option>' +
      state.sessions.map(s => `
        <option value="${s.id}" ${s.id === currentId ? 'selected' : ''}>
          ${escapeHtml(s.title || 'Untitled')}
        </option>
      `).join('');
  }

  function renderComposer() {
    const container = document.querySelector('.ai-composer');
    if (!container) return;

    // Already rendered in HTML, just update state
    updateTokenCount();
    updateSendButton();
  }

  function updateSendButton() {
    const btn = document.getElementById('ai-send');
    if (btn) {
      btn.disabled = state.isStreaming;
      btn.innerHTML = state.isStreaming
        ? '<svg class="icon ai-spinner"><use href="#i-sync"/></svg>'
        : '<svg class="icon"><use href="#i-ai"/></svg>';
    }
  }

  function showError(message) {
    const container = document.getElementById('ai-messages');
    if (!container) return;

    container.innerHTML += `
      <div class="ai-error">
        <svg class="icon"><use href="#i-error"/></svg>
        <p>${escapeHtml(message)}</p>
        <button class="btn btn-ghost ai-retry">Retry</button>
      </div>
    `;

    const retryBtn = container.querySelector('.ai-retry');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        container.querySelector('.ai-error')?.remove();
      });
    }
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  // ==================== Panel Toggle ====================
  function toggle() {
    const app = document.getElementById('app');
    const panel = document.getElementById('ai-panel');
    if (!app) return;

    const isOpen = app.classList.contains('ai-open');
    if (isOpen) {
      app.classList.remove('ai-open');
      app.classList.add('ai-collapsed');
      if (panel) panel.hidden = true;
    } else {
      app.classList.remove('ai-collapsed');
      app.classList.add('ai-open');
      if (panel) panel.hidden = false;
      
      // Start MCP servers when panel opens for the first time
      if (!state.mcpStarted) {
        startMCPServers();
      }
    }
  }

  function isOpen() {
    const app = document.getElementById('app');
    return app?.classList.contains('ai-open') || false;
  }

  // ==================== Event Wiring ====================
  function wireEvents() {
    // Send button
    const sendBtn = document.getElementById('ai-send');
    if (sendBtn) {
      sendBtn.addEventListener('click', () => {
        const input = document.getElementById('ai-input');
        if (input) sendMessage(input.value);
      });
    }

    // Input textarea
    const input = document.getElementById('ai-input');
    if (input) {
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendMessage(input.value);
        }
      });
    }

    // Session selector
    const sessionSelect = document.getElementById('ai-session');
    if (sessionSelect) {
      sessionSelect.addEventListener('change', e => {
        const id = e.target.value;
        if (id) {
          loadSession(id);
        } else {
          createSession();
        }
      });
    }

    // New session button
    const newBtn = document.getElementById('ai-new');
    if (newBtn) {
      newBtn.addEventListener('click', createSession);
    }
  }

  function wireEmptyState() {
    const askFileBtn = document.getElementById('ai-ask-file');
    if (askFileBtn) {
      askFileBtn.addEventListener('click', () => {
        // Request current file from editor
        if (global.Engine?.getCurrentFile) {
          const path = global.Engine.getCurrentFile();
          const content = global.Engine.getContent?.();
          if (path && content) {
            addContext({ kind: 'file', path, content });
          }
        }
      });
    }
  }

  function wireTauriEvents() {
    if (!TAURI) return;

    unsubs.push(listen('ai://chunk', ev => handleChunk(ev.payload)));
    unsubs.push(listen('ai://done', ev => handleDone(ev.payload)));
    unsubs.push(listen('ai://error', ev => handleError(ev.payload)));
    unsubs.push(listen('ai://tool', ev => handleToolRequest(ev.payload)));
    unsubs.push(listen('ai://mcp-failed', ev => handleMCPFailed(ev.payload)));
  }

  // ==================== MCP ====================
  async function startMCPServers() {
    if (!TAURI || state.mcpStarted) return;
    try {
      await invoke('ai_mcp_start');
      state.mcpStarted = true;
      await listMCPTools();
    } catch (e) {
      console.error('Failed to start MCP servers:', e);
    }
  }

  async function stopMCPServers() {
    if (!TAURI) return;
    try {
      await invoke('ai_mcp_stop');
      state.mcpStarted = false;
      state.mcpTools = [];
    } catch (e) {
      console.error('Failed to stop MCP servers:', e);
    }
  }

  async function listMCPTools() {
    if (!TAURI) return;
    try {
      state.mcpTools = await invoke('ai_mcp_list_tools');
      return state.mcpTools;
    } catch (e) {
      console.error('Failed to list MCP tools:', e);
      return [];
    }
  }

  function handleToolRequest(payload) {
    // { id, server, name, args }
    state.mcpPendingApproval = payload;
    renderToolApprovalModal();
  }

  function handleMCPFailed(payload) {
    // { server, error }
    console.error('MCP server failed:', payload);
    showError(`MCP server '${payload.server}' failed: ${payload.error}`);
  }

  function renderToolApprovalModal() {
    const modal = document.getElementById('ai-tool-modal');
    if (!modal || !state.mcpPendingApproval) return;

    const { id, requestId, server, name, args } = state.mcpPendingApproval;
    
    // Update modal content
    const serverEl = modal.querySelector('.ai-tool-server');
    const nameEl = modal.querySelector('.ai-tool-name');
    const argsEl = modal.querySelector('.ai-tool-args');
    
    if (serverEl) serverEl.textContent = server;
    if (nameEl) nameEl.textContent = name;
    if (argsEl) argsEl.textContent = typeof args === 'object' ? JSON.stringify(args, null, 2) : String(args);
    
    // Store request id on modal for buttons to access (use requestId, not id)
    // requestId = chat stream ID (used as key in pending_approvals)
    // id = tool call ID (unique per tool call)
    modal.dataset.requestId = requestId;
    
    // Show modal
    modal.hidden = false;
    
    // Focus deny button (safer default)
    const denyBtn = modal.querySelector('.ai-tool-deny');
    if (denyBtn) denyBtn.focus();
  }

  function hideToolApprovalModal() {
    const modal = document.getElementById('ai-tool-modal');
    if (modal) {
      modal.hidden = true;
      delete modal.dataset.requestId;
    }
    state.mcpPendingApproval = null;
  }

  async function approveTool() {
    const modal = document.getElementById('ai-tool-modal');
    if (!modal || !modal.dataset.requestId) return;
    
    const requestId = modal.dataset.requestId;
    hideToolApprovalModal();
    
    try {
      await invoke('ai_mcp_tool_respond', { requestId, approved: true });
    } catch (e) {
      console.error('Failed to approve tool:', e);
    }
  }

  async function denyTool() {
    const modal = document.getElementById('ai-tool-modal');
    if (!modal || !modal.dataset.requestId) return;
    
    const requestId = modal.dataset.requestId;
    hideToolApprovalModal();
    
    try {
      await invoke('ai_mcp_tool_respond', { requestId, approved: false });
    } catch (e) {
      console.error('Failed to deny tool:', e);
    }
  }

  function wireToolApprovalModal() {
    const modal = document.getElementById('ai-tool-modal');
    if (!modal) return;
    
    const approveBtn = modal.querySelector('.ai-tool-approve');
    const denyBtn = modal.querySelector('.ai-tool-deny');
    
    if (approveBtn) {
      approveBtn.addEventListener('click', approveTool);
    }
    if (denyBtn) {
      denyBtn.addEventListener('click', denyTool);
    }
    
    // Escape key = deny
    modal.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        denyTool();
      }
    });
  }

  // ==================== Init ====================
  async function init() {
    await loadConfig();
    await listSessions();

    // Get context window
    if (state.config) {
      state.contextWindow = await getContextWindow(
        state.config.provider === 'ollama'
          ? state.config.ollamaModel
          : state.config.openaiModel,
        state.config.provider
      );
    }

    wireEvents();
    wireTauriEvents();
    wireToolApprovalModal();
    renderSessionSelector();
    renderMessages();
    renderContext();
    renderComposer();

    // Create initial session if none active
    if (!state.activeSession && state.sessions.length > 0) {
      await loadSession(state.sessions[0].id);
    } else if (!state.activeSession) {
      await createSession();
    }

    // Start MCP servers when AI panel opens for the first time
    // (called from toggle() when panel becomes visible)
  }

  // ==================== Public API ====================
  global.AISidebar = {
    init,
    toggle,
    isOpen,
    loadConfig,
    saveConfig,
    listSessions,
    loadSession,
    createSession,
    sendMessage,
    cancelRequest,
    listModels,
    addContext,
    removeContext,
    clearContext,
    addFileContext,
    addSelectionContext,
    addTerminalContext,
    updateTokenCount,
    checkAndCompact,
    getState: () => state,
    // MCP functions
    startMCPServers,
    stopMCPServers,
    listMCPTools,
    approveTool,
    denyTool,
  };

})(window);
