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
    // Editor integration (Phase 5) + history search / diff preview (Phase 6)
    pendingAction: null,        // { type, id, path, name, startLine, startCol, endLine, endCol, text }
    diff: null,                 // { sel, replacement } shown in #ai-diff-modal
    search: { open: false, q: '', hits: [], at: -1 },
    autoCompact: true,
  };

  // Event unsubs
  let unsubs = [];

  // ==================== Tauri Helpers ====================
  const TAURI = global.__TAURI__;
  const invoke = TAURI ? TAURI.core.invoke : () => Promise.reject('No Tauri');
  const listen = TAURI?.event?.listen || (() => () => {});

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
      if (state.activeSession && state.config) {
        state.activeSession.provider = state.config.provider;
        state.activeSession.model = state.config.provider === 'ollama'
          ? state.config.ollamaModel
          : state.config.openaiModel;
      }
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
  async function sendMessage(content, keepAction = false) {
    if (!TAURI || state.isStreaming || !content.trim()) return;
    if (!keepAction) state.pendingAction = null;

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

    // Prepare request (always prefer current saved provider/model config)
    const activeProv = state.config?.provider || state.activeSession?.provider || 'ollama';
    const activeModel = state.config
      ? (activeProv === 'ollama' ? state.config.ollamaModel : state.config.openaiModel)
      : (state.activeSession?.model || 'llama3.2');
    const request = {
      provider: activeProv,
      model: activeModel || 'llama3.2',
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
    lastPatchAt = 0;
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

    // Render (tail only while streaming)
    patchStreamingMessage();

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
    renderMessages();
    if (tokenPercent() >= 80 && state.autoCompact) compactContext();
    saveCurrentSession();
    listSessions().then(renderSessionSelector);
  }

  function handleError(payload) {
    if (payload.id !== state.streamingId) return;

    state.isStreaming = false;
    state.streamingId = null;
    state.streamingContent = '';
    state.pendingAction = null;

    showError(payload.message);
    updateSendButton();
  }

  // ==================== Pure helpers (tested by tools/aitest.js) ====================

  function estimateTokens(text) {
    // Whitespace-based approximation: ~4 chars per token
    // Add 10% safety margin
    return Math.ceil(String(text || '').length / 4 * 1.1);
  }

  // Markdown structure parser: returns plain fragments, no DOM. Fenced code is kept verbatim.
  function parseMarkdown(src) {
    const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let para = [];
    const flush = () => { if (para.length) { out.push({ type: 'paragraph', text: para.join('\n') }); para = []; } };
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/.exec(line);
      if (fence) {
        flush();
        const mark = fence[1][0];
        const need = fence[1].length;
        const lang = (fence[2] || '').toLowerCase();
        const code = [];
        i++;
        while (i < lines.length) {
          const close = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[i]);
          if (close && close[1][0] === mark && close[1].length >= need) { i++; break; }
          code.push(lines[i]);
          i++;
        }
        out.push({ type: 'code', lang, content: code.join('\n') });
        continue;
      }
      if (!line.trim()) { flush(); i++; continue; }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) { flush(); out.push({ type: 'heading', level: h[1].length, text: h[2] }); i++; continue; }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flush(); out.push({ type: 'hr' }); i++; continue; }
      if (/^\s*>\s?/.test(line)) {
        flush();
        const quote = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        out.push({ type: 'quote', text: quote.join('\n') });
        continue;
      }
      const li = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
      if (li) {
        flush();
        const ordered = !!li[2];
        const items = [];
        while (i < lines.length) {
          const m = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(lines[i]);
          if (!m || !!m[2] !== ordered) break;
          items.push(m[3]);
          i++;
        }
        out.push({ type: 'list', ordered, items });
        continue;
      }
      para.push(line);
      i++;
    }
    flush();
    return out;
  }

  // Inline markdown: [{ type: 'text'|'strong'|'em'|'code'|'link', text, href? }]
  function parseInline(text) {
    const out = [];
    let rest = String(text || '');
    const re = /(\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/;
    while (rest) {
      const m = re.exec(rest);
      if (!m) { out.push({ type: 'text', text: rest }); break; }
      if (m.index) out.push({ type: 'text', text: rest.slice(0, m.index) });
      const tok = m[0];
      if (tok.startsWith('**') || tok.startsWith('__')) out.push({ type: 'strong', text: tok.slice(2, -2) });
      else if (tok.startsWith('`')) out.push({ type: 'code', text: tok.slice(1, -1) });
      else if (tok.startsWith('[')) {
        const mm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
        out.push({ type: 'link', text: mm[1], href: mm[2] });
      } else out.push({ type: 'em', text: tok.slice(1, -1) });
      rest = rest.slice(m.index + tok.length);
    }
    return out;
  }

  // First fenced code block (``` or ~~~, length-matched), trailing newline removed; null when absent.
  function extractCode(text) {
    const src = String(text || '');
    const open = /(^|\n)(`{3,}|~{3,})[^\n]*\n/.exec(src);
    if (!open) return null;
    const mark = open[2][0];
    const need = open[2].length;
    const start = open.index + open[0].length;
    const rest = src.slice(start);
    const close = new RegExp('(^|\\n)' + (mark === '`' ? '`' : '~') + '{' + need + ',}\\s*(\\n|$)').exec(rest);
    const body = close ? rest.slice(0, close.index) : rest;
    return body.replace(/\n$/, '');
  }

  // Local compaction: keep the newest keepTurns exchanges, replace older ones with an excerpt note.
  // Deterministic and network-free; the server-side token budget is never required to shrink the list.
  function compactMessages(messages, keepTurns = 3, maxChars = 1200) {
    const list = Array.isArray(messages) ? messages : [];
    const keepFrom = Math.max(0, list.length - keepTurns * 2);
    const old = list.slice(0, keepFrom);
    if (old.length < 2) return { messages: list.slice(), compacted: 0, summary: '' };
    const lines = [];
    for (const m of old) {
      const role = m.role === 'user' ? 'User' : m.role === 'assistant' ? 'Assistant' : 'System';
      const text = String(m.content || '').replace(/\s+/g, ' ').trim();
      if (text) lines.push(`${role}: ${text.slice(0, 240)}${text.length > 240 ? '…' : ''}`);
    }
    let summary = lines.join('\n');
    if (summary.length > maxChars) summary = summary.slice(0, maxChars).replace(/\s+\S*$/, '') + '…';
    const note = {
      role: 'system',
      content: `Earlier conversation (compacted, ${old.length} messages):\n${summary}`,
      timestamp: Date.now(),
      compacted: true,
    };
    return { messages: [note, ...list.slice(keepFrom)], compacted: old.length, summary };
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
    const sel = window.Engine?.getSelection?.();
    if (!sel || !sel.text) {
      showError('No selection available');
      return;
    }
    addContext({
      kind: 'selection',
      path: selectionLabel(sel),
      content: sel.text,
      lineStart: sel.startLine + 1,
      lineEnd: sel.endLine + 1,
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

    const limit = tokenLimit();
    const count = state.tokenCount;
    const percent = limit ? Math.round((count / limit) * 100) : 0;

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
    const btn = document.getElementById('ai-compact');
    if (btn) btn.hidden = state.isStreaming || state.messages.length < 4;
  }

  function tokenLimit() {
    return state.activeSession?.contextWindow || state.contextWindow || 4096;
  }

  function tokenPercent() {
    const limit = tokenLimit();
    return limit ? Math.round((state.tokenCount / limit) * 100) : 0;
  }

  function recountTokens() {
    let n = 0;
    for (const m of state.messages) n += estimateTokens(m.content);
    for (const c of state.context) n += estimateTokens(c.content || '');
    state.tokenCount = n;
  }

  // Summarize older turns in place (deterministic local compaction, no extra request)
  function compactContext() {
    if (state.isStreaming || state.messages.length < 4) return false;
    const res = compactMessages(state.messages, 3);
    if (!res.compacted) return false;
    state.messages = res.messages;
    recountTokens();
    if (state.activeSession) state.activeSession.compactedAt = Date.now();
    updateTokenCount();
    renderMessages();
    saveCurrentSession();
    return true;
  }

  function checkAndCompact() {
    let percent = tokenPercent();
    if (percent >= 65 && state.autoCompact) {
      compactContext();
      percent = tokenPercent();
    }
    return percent >= 80; // true = refuse to send; the user still has the manual Compact button
  }

  // ==================== Editor actions (Phase 5) ====================
  // pick a fence longer than any backtick run in the code, so pasted markdown never closes it early
  function pickFence(text) {
    let max = 2;
    for (const run of String(text).match(/`+/g) || []) max = Math.max(max, run.length);
    return '`'.repeat(Math.max(3, max + 1));
  }

  const ACTION_PROMPTS = {
    explain: (sel) => {
      const f = pickFence(sel.text);
      return `Explain this ${sel.name ? sel.name + ' ' : ''}selection. Point out what it does, any risks, and anything surprising:\n\n${f}\n${sel.text}\n${f}`;
    },
    refactor: (sel) => {
      const f = pickFence(sel.text);
      return `Refactor this ${sel.name ? sel.name + ' ' : ''}selection. Keep behavior identical, improve clarity, and return only the complete replacement code in one fenced code block:\n\n${f}\n${sel.text}\n${f}`;
    },
    fix: (sel) => {
      const f = pickFence(sel.text);
      return `Find and fix the bug in this ${sel.name ? sel.name + ' ' : ''}selection. Explain the cause briefly, then return only the corrected code in one fenced code block:\n\n${f}\n${sel.text}\n${f}`;
    },
  };

  function selectionLabel(sel) {
    const base = sel.name || (sel.path ? String(sel.path).split(/[\\/]/).pop() : 'selection');
    return `${base}:${sel.startLine + 1}-${sel.endLine + 1}`;
  }

  function addAction(type, sel) {
    if (!TAURI) { showError('The AI sidebar needs the desktop app'); return; }
    ensureOpen();
    if (!sel || sel.empty || !sel.text) { showError('Select some code first'); return; }
    const lineStart = sel.startLine + 1, lineEnd = sel.endLine + 1;
    const already = state.context.some((c) => c.kind === 'selection' && c.sourceId === sel.id &&
      c.lineStart === lineStart && c.lineEnd === lineEnd);
    if (!already) {
      addContext({
        kind: 'selection', path: selectionLabel(sel), sourceId: sel.id, content: sel.text,
        lineStart, lineEnd,
      });
    }
    state.pendingAction = { type, ...sel };
    sendMessage(ACTION_PROMPTS[type]?.(sel) || sel.text, true);
  }

  function lastAssistantText() {
    for (let i = state.messages.length - 1; i >= 0; i--) {
      if (state.messages[i].role === 'assistant') return state.messages[i].content;
    }
    return '';
  }

  function replyCode() {
    const text = lastAssistantText();
    return extractCode(text) ?? text;
  }

  function insertReplyAtCursor() {
    const text = replyCode();
    if (!text) return;
    if (!global.Engine?.insertAtCursor) { showError('No active editor'); return; }
    if (!global.Engine.insertAtCursor(text)) { showError('Cannot edit this file (read-only or closed)'); return; }
  }

  // Unified rows from LineDiff hunks: [{ kind: 'ctx'|'add'|'del', text }]
  function diffRows(origText, nextText) {
    const a = String(origText ?? '').split('\n');
    const b = String(nextText ?? '').split('\n');
    if (!global.LineDiff?.diff) {
      return [...a.map((t) => ({ kind: 'del', text: t })), ...b.map((t) => ({ kind: 'add', text: t }))];
    }
    const res = global.LineDiff.diff(a, b);
    if (res.approx) {
      return [...a.map((t) => ({ kind: 'del', text: t })), ...b.map((t) => ({ kind: 'add', text: t }))];
    }
    const rows = [];
    let cur = 0, base = 0, delta = 0;
    for (const h of res.hunks.slice().sort((x, y) => x.s - y.s)) {
      const baseStart = h.s - delta;
      while (cur < h.s) { rows.push({ kind: 'ctx', text: b[cur] ?? '' }); cur++; base++; }
      for (let k = 0; k < h.d; k++) rows.push({ kind: 'del', text: a[baseStart + k] ?? '' });
      for (let k = 0; k < h.n; k++) rows.push({ kind: 'add', text: b[h.s + k] ?? '' });
      cur = h.s + h.n;
      base = baseStart + h.d;
      delta += h.n - h.d;
    }
    while (cur < b.length) { rows.push({ kind: 'ctx', text: b[cur] }); cur++; }
    return rows;
  }

  function openDiff() {
    const act = state.pendingAction;
    const modal = document.getElementById('ai-diff-modal');
    const body = document.getElementById('ai-diff-body');
    if (!act || !modal || !body) return;
    const replacement = replyCode();
    if (!replacement) { showError('The reply has no code to apply'); return; }
    state.diff = { sel: { ...act }, replacement };

    const title = document.getElementById('ai-diff-title');
    if (title) title.textContent = `Review changes · ${selectionLabel(act)}`;
    body.textContent = '';
    const rows = diffRows(act.text, replacement);
    const cap = 3000;
    rows.slice(0, cap).forEach((r) => {
      const row = mdEl('div', `ai-diff-row ${r.kind}`);
      row.appendChild(mdEl('span', 'ai-diff-sign', r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ' '));
      row.appendChild(mdEl('span', 'ai-diff-text', r.text));
      body.appendChild(row);
    });
    if (rows.length > cap) body.appendChild(mdEl('div', 'ai-diff-more', `… ${rows.length - cap} more lines`));
    modal.hidden = false;
    document.getElementById('ai-diff-cancel')?.focus();
  }

  function closeDiff() {
    const modal = document.getElementById('ai-diff-modal');
    if (modal) modal.hidden = true;
    state.diff = null;
  }

  function applyDiff() {
    const d = state.diff;
    if (!d) return;
    const res = global.Engine?.applySelection?.(d.sel, d.replacement);
    const name = d.sel.name || d.sel.path || 'file';
    closeDiff();
    if (!res || !res.ok) {
      const why = res?.reason;
      showError(why === 'readonly' ? 'Could not apply: the file is read-only'
        : why === 'changed' ? 'The code changed since you asked. Select it again and repeat the request.'
        : 'Could not apply: the file is closed or the selection is gone');
      if (why === 'changed' || why === 'closed') state.pendingAction = null;
      return;
    }
    state.pendingAction = null;
    state.messages.push({
      role: 'system',
      content: `Applied AI changes to ${name} (lines ${d.sel.startLine + 1}–${d.sel.endLine + 1}).`,
      timestamp: Date.now(),
    });
    recountTokens();
    renderMessages();
    updateTokenCount();
    saveCurrentSession();
  }

  // ==================== Chat history search (Phase 6) ====================
  function recomputeHits() {
    const q = state.search.q.toLowerCase();
    state.search.hits = [];
    if (!q) return;
    state.messages.forEach((m, i) => {
      if (String(m.content || '').toLowerCase().includes(q)) state.search.hits.push(i);
    });
    if (!state.search.hits.includes(state.search.at)) state.search.at = state.search.hits.length ? 0 : -1;
  }

  function paintSearch(scroll) {
    const container = document.getElementById('ai-messages');
    if (!container) return;
    const cur = state.search.hits[state.search.at];
    container.querySelectorAll('.ai-msg').forEach((el) => {
      const i = Number(el.dataset.i);
      el.classList.toggle('ai-msg-hit', state.search.hits.includes(i));
      el.classList.toggle('ai-msg-current', i === cur);
    });
    const count = document.getElementById('ai-search-count');
    if (count) {
      count.textContent = state.search.q
        ? `${state.search.hits.length ? state.search.at + 1 : 0}/${state.search.hits.length}`
        : '';
    }
    if (scroll) container.querySelector('.ai-msg-current')?.scrollIntoView({ block: 'center' });
  }

  function searchStep(d) {
    if (!state.search.hits.length) return;
    const n = state.search.hits.length;
    state.search.at = (state.search.at + d + n) % n;
    paintSearch(true);
  }

  function searchToggle(force) {
    const row = document.getElementById('ai-find');
    const btn = document.getElementById('ai-find-btn');
    const input = document.getElementById('ai-search');
    if (!row) return;
    const open = typeof force === 'boolean' ? force : row.hidden;
    row.hidden = !open;
    state.search.open = open;
    btn?.setAttribute('aria-expanded', String(open));
    if (open) {
      input?.focus();
      input?.select();
    } else {
      state.search.q = '';
      state.search.hits = [];
      state.search.at = -1;
      if (input) input.value = '';
      paintSearch();
    }
  }

  // ==================== UI Rendering ====================
  const LANG_ALIAS = {
    js: 'javascript', ts: 'typescript', py: 'python', sh: 'shell', bash: 'shell',
    yml: 'yaml', rs: 'rust', md: 'markdown', docker: 'dockerfile', 'c++': 'cpp',
  };

  function mdEl(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function safeHref(href) {
    return /^(https?:\/\/|mailto:)/i.test(String(href || '')) ? href : null;
  }

  function renderInlineInto(parent, text) {
    for (const tok of parseInline(text)) {
      if (tok.type === 'strong') parent.appendChild(mdEl('strong', '', tok.text));
      else if (tok.type === 'em') parent.appendChild(mdEl('em', '', tok.text));
      else if (tok.type === 'code') parent.appendChild(mdEl('code', 'ai-inline-code', tok.text));
      else if (tok.type === 'link') {
        const href = safeHref(tok.href);
        if (href) {
          const a = mdEl('a', '', tok.text);
          a.href = href;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          parent.appendChild(a);
        } else parent.appendChild(mdEl('span', '', tok.text));
      } else parent.appendChild(document.createTextNode(tok.text));
    }
    return parent;
  }

  function renderCodeBlock(frag) {
    const wrap = mdEl('div', 'ai-code');
    const head = mdEl('div', 'ai-code-head');
    head.appendChild(mdEl('span', 'ai-code-lang', frag.lang || 'text'));
    const copy = mdEl('button', 'ai-code-copy', 'Copy');
    copy.type = 'button';
    copy.dataset.aiAct = 'copy-code';
    head.appendChild(copy);
    wrap.appendChild(head);

    const pre = mdEl('pre', 'ai-md-pre');
    const code = mdEl('code', 'ai-md-code');
    const lang = LANG_ALIAS[frag.lang] || frag.lang;
    // huge fences are common in AI replies; skip the highlighter past a sane size
    if (lang && global.Lang?.lex && frag.content.length <= 20000 && frag.content.split('\n').length <= 400) {
      try {
        const toks = global.Lang.lex(lang, frag.content.split('\n'));
        toks.forEach((lineToks, li) => {
          for (const t of lineToks) code.appendChild(mdEl('span', t.cls || '', t.text));
          if (li < toks.length - 1) code.appendChild(document.createTextNode('\n'));
        });
      } catch {
        code.textContent = frag.content;
      }
    } else {
      code.textContent = frag.content;
    }
    code.dataset.raw = frag.content;
    pre.appendChild(code);
    wrap.appendChild(pre);
    return wrap;
  }

  function renderMarkdownInto(container, text) {
    container.textContent = '';
    container.classList.add('ai-md');
    const frags = parseMarkdown(text);
    if (!frags.length) { container.textContent = ''; return container; }
    for (const frag of frags) {
      if (frag.type === 'heading') container.appendChild(mdEl(`h${Math.min(6, Math.max(1, frag.level))}`, '', frag.text));
      else if (frag.type === 'paragraph') container.appendChild(renderInlineInto(mdEl('p'), frag.text));
      else if (frag.type === 'quote') container.appendChild(renderInlineInto(mdEl('blockquote'), frag.text));
      else if (frag.type === 'hr') container.appendChild(mdEl('hr'));
      else if (frag.type === 'code') container.appendChild(renderCodeBlock(frag));
      else if (frag.type === 'list') {
        const list = mdEl(frag.ordered ? 'ol' : 'ul');
        for (const item of frag.items) list.appendChild(renderInlineInto(mdEl('li'), item));
        container.appendChild(list);
      }
    }
    return container;
  }

  function buildActions(msg, isLast) {
    if (msg.role !== 'assistant' || state.isStreaming || !isLast) return null;
    const row = mdEl('div', 'ai-msg-actions');
    const copy = mdEl('button', 'ai-act', 'Copy');
    copy.type = 'button'; copy.dataset.aiAct = 'copy-msg';
    row.appendChild(copy);
    if (global.Engine?.getSelection) {
      const ins = mdEl('button', 'ai-act', 'Insert at cursor');
      ins.type = 'button'; ins.dataset.aiAct = 'insert';
      row.appendChild(ins);
    }
    if (state.pendingAction) {
      const apply = mdEl('button', 'ai-act ai-act-accent', 'Review & apply');
      apply.type = 'button'; apply.dataset.aiAct = 'review';
      row.appendChild(apply);
    }
    return row;
  }

  function buildMessageEl(msg, idx) {
    const isLast = idx === state.messages.length - 1;
    const isStreaming = state.isStreaming && msg.role === 'assistant' && isLast;
    const el = mdEl('div', `ai-msg ai-msg-${msg.role}${isStreaming ? ' ai-msg-streaming' : ''}`);
    el.dataset.i = String(idx);
    const content = mdEl('div', 'ai-msg-content');
    if (msg.role === 'assistant') renderMarkdownInto(content, msg.content);
    else content.textContent = msg.content;
    el.appendChild(content);
    if (msg.compacted) el.classList.add('ai-msg-compacted');
    const actions = buildActions(msg, isLast);
    if (actions) el.appendChild(actions);
    return el;
  }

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

    const stick = container.scrollHeight - container.scrollTop - container.clientHeight < 64;
    container.textContent = '';
    state.messages.forEach((msg, idx) => container.appendChild(buildMessageEl(msg, idx)));
    if (stick) container.scrollTop = container.scrollHeight;
    if (state.search.q) recomputeHits();
    paintSearch();
  }

  // Streaming chunks redraw only the tail message (markdown re-parse per chunk stays cheap)
  let lastPatchAt = 0;
  function patchStreamingMessage() {
    const now = Date.now();
    if (now - lastPatchAt < 60) return;   // chunks arrive faster than the eye; throttle re-parse
    lastPatchAt = now;
    const container = document.getElementById('ai-messages');
    if (!container) return;
    const last = container.lastElementChild;
    if (!last || !last.classList.contains('ai-msg-assistant')) { renderMessages(); return; }
    const content = last.querySelector('.ai-msg-content');
    const stick = container.scrollHeight - container.scrollTop - container.clientHeight < 64;
    if (content) renderMarkdownInto(content, state.streamingContent);
    if (stick) container.scrollTop = container.scrollHeight;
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

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* unsupported */ }
    ta.remove();
    return ok;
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

  function ensureOpen() {
    if (!isOpen()) toggle();
  }

  // ==================== Event Wiring ====================
  function wireEvents() {
    // Provider settings drawer
    const cfgBtn = document.getElementById('ai-cfg-btn');
    const cfgBox = document.getElementById('ai-cfg');
    const cfgProv = document.getElementById('ai-cfg-provider');
    const cfgOllama = document.getElementById('ai-cfg-ollama');
    const cfgOpenai = document.getElementById('ai-cfg-openai');
    const syncProvFields = () => {
      const isOpenai = cfgProv?.value === 'openai';
      if (cfgOllama) cfgOllama.hidden = isOpenai;
      if (cfgOpenai) cfgOpenai.hidden = !isOpenai;
    };
    const getCfgPayload = () => {
      const key = document.getElementById('ai-cfg-openai-key')?.value.trim();
      const payload = {
        provider: cfgProv?.value || 'ollama',
        ollamaUrl: document.getElementById('ai-cfg-ollama-url')?.value.trim() || 'http://localhost:11434',
        ollamaModel: document.getElementById('ai-cfg-ollama-model')?.value.trim() || 'llama3.2',
        openaiUrl: document.getElementById('ai-cfg-openai-url')?.value.trim() || 'https://api.openai.com/v1',
        openaiModel: document.getElementById('ai-cfg-openai-model')?.value.trim() || 'gpt-4o-mini',
      };
      if (key) payload.openaiKey = key;
      return payload;
    };
    const fetchModelsList = async () => {
      const dl = document.getElementById('ai-cfg-models');
      const status = document.getElementById('ai-cfg-status');
      if (!dl || !TAURI) return;
      if (status) status.textContent = 'Fetching models…';
      try {
        await saveConfig(getCfgPayload());
        const models = await invoke('ai_models_list');
        dl.innerHTML = '';
        (models || []).forEach((m) => {
          const opt = document.createElement('option');
          opt.value = m.id || m.name || '';
          if (opt.value) dl.appendChild(opt);
        });
        const targetId = cfgProv?.value === 'openai' ? 'ai-cfg-openai-model' : 'ai-cfg-ollama-model';
        const inp = document.getElementById(targetId);
        if (inp && !inp.value.trim() && models?.[0]) {
          inp.value = models[0].id || models[0].name || '';
        }
        if (status) status.textContent = models?.length ? `Loaded ${models.length} models` : 'No models found';
      } catch (err) {
        if (status) status.textContent = `Error: ${err}`;
      }
    };
    const populateCfgForm = async () => {
      const c = state.config || await loadConfig();
      if (c && cfgProv) {
        cfgProv.value = c.provider || 'ollama';
        document.getElementById('ai-cfg-ollama-url').value = c.ollamaUrl || '';
        document.getElementById('ai-cfg-ollama-model').value = c.ollamaModel || '';
        document.getElementById('ai-cfg-openai-url').value = c.openaiUrl || '';
        document.getElementById('ai-cfg-openai-model').value = c.openaiModel || '';
        document.getElementById('ai-cfg-openai-key').value = '';
        syncProvFields();
      }
    };
    populateCfgForm();
    document.getElementById('ai-cfg-fetch')?.addEventListener('click', fetchModelsList);
    cfgProv?.addEventListener('change', syncProvFields);
    cfgBtn?.addEventListener('click', async () => {
      window.openSettings?.();
      await populateCfgForm();
      document.getElementById('set-ai')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    document.getElementById('ai-cfg-save')?.addEventListener('click', async () => {
      const status = document.getElementById('ai-cfg-status');
      try {
        await saveConfig(getCfgPayload());
        if (status) status.textContent = 'Saved ✓';
      } catch (err) {
        if (status) status.textContent = `Error: ${err}`;
      }
    });

    const refreshMcpTools = async () => {
      const box = document.getElementById('ai-mcp-tools');
      const st = document.getElementById('ai-mcp-status');
      const q = (document.getElementById('ai-mcp-search')?.value || '').trim().toLowerCase();
      if (!box || !TAURI) return;
      try {
        const tools = await invoke('ai_mcp_list_tools');
        const byServer = {};
        (tools || []).forEach((t) => {
          const s = t.server || 'mcp';
          if (!byServer[s]) byServer[s] = [];
          byServer[s].push(t);
        });
        const servers = Object.keys(byServer).filter((s) =>
          !q || s.toLowerCase().includes(q) || byServer[s].some((t) => t.name.toLowerCase().includes(q))
        );
        if (!servers.length) {
          box.textContent = tools?.length ? 'No matching MCP.' : 'Disconnected';
        } else {
          box.innerHTML = servers.map((s) =>
            `<div><strong>${escapeHtml(s)}</strong> <span style="color:var(--accent)">Connected ✓</span> (${byServer[s].length} tools)</div>`
          ).join('');
        }
        if (st) st.textContent = `${tools?.length || 0} tools active`;
      } catch (err) {
        if (st) st.textContent = `Error: ${err}`;
      }
    };
    document.getElementById('ai-mcp-search')?.addEventListener('input', refreshMcpTools);
    // Auto-connect MCP on load
    if (TAURI) {
      invoke('ai_mcp_start').then(() => {
        state.mcpStarted = true;
        refreshMcpTools();
      }).catch(() => refreshMcpTools());
    }
    document.getElementById('ai-mcp-start')?.addEventListener('click', async () => {
      const st = document.getElementById('ai-mcp-status');
      if (st) st.textContent = 'Starting MCP…';
      try {
        await invoke('ai_mcp_start');
        state.mcpStarted = true;
        await refreshMcpTools();
      } catch (err) {
        if (st) st.textContent = `Error: ${err}`;
      }
    });
    document.getElementById('ai-mcp-stop')?.addEventListener('click', async () => {
      const st = document.getElementById('ai-mcp-status');
      try {
        await invoke('ai_mcp_stop');
        state.mcpStarted = false;
        if (st) st.textContent = 'MCP stopped';
        const box = document.getElementById('ai-mcp-tools');
        if (box) box.textContent = '';
      } catch (err) {
        if (st) st.textContent = `Error: ${err}`;
      }
    });
    document.getElementById('ai-mcp-refresh')?.addEventListener('click', refreshMcpTools);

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

    // Message actions (copy, insert at cursor, review diff) — one delegated listener
    const list = document.getElementById('ai-messages');
    if (list) {
      list.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-ai-act]');
        if (!btn) return;
        const act = btn.dataset.aiAct;
        if (act === 'copy-code') {
          const raw = btn.closest('.ai-code')?.querySelector('code')?.dataset.raw ?? '';
          copyText(raw).then((ok) => { if (ok) { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy'; }, 1200); } });
        } else if (act === 'copy-msg') {
          const text = lastAssistantText();
          copyText(text).then((ok) => { if (ok) { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy'; }, 1200); } });
        } else if (act === 'insert') {
          insertReplyAtCursor();
        } else if (act === 'review') {
          openDiff();
        }
      });
    }

    // Manual compaction
    document.getElementById('ai-compact')?.addEventListener('click', () => {
      if (!compactContext()) showError('Nothing to compact yet');
    });

    // Chat history search
    document.getElementById('ai-find-btn')?.addEventListener('click', () => searchToggle());
    const searchInput = document.getElementById('ai-search');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        state.search.q = searchInput.value.trim();
        state.search.at = -1;
        recomputeHits();
        paintSearch();
      });
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); searchStep(e.shiftKey ? -1 : 1); }
        if (e.key === 'Escape') { e.preventDefault(); searchToggle(false); }
      });
    }
    document.getElementById('ai-search-prev')?.addEventListener('click', () => searchStep(-1));
    document.getElementById('ai-search-next')?.addEventListener('click', () => searchStep(1));
    document.getElementById('ai-search-close')?.addEventListener('click', () => searchToggle(false));

    // Diff preview
    document.getElementById('ai-diff-close')?.addEventListener('click', closeDiff);
    document.getElementById('ai-diff-cancel')?.addEventListener('click', closeDiff);
    document.getElementById('ai-diff-apply')?.addEventListener('click', applyDiff);
    const diffModal = document.getElementById('ai-diff-modal');
    if (diffModal) {
      diffModal.addEventListener('click', (e) => { if (e.target === diffModal) closeDiff(); });
      diffModal.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDiff(); }
      });
    }
  }

  function wireEmptyState() {
    const askFileBtn = document.getElementById('ai-ask-file');
    if (askFileBtn) {
      askFileBtn.addEventListener('click', () => {
        const path = global.Engine?.getCurrentFile?.();
        const content = global.Engine?.getContent?.();
        if (!path || !content) { showError('Open a file first'); return; }
        if (!state.context.some((c) => c.kind === 'file' && c.path === path)) {
          addContext({ kind: 'file', path, content });
        }
        document.getElementById('ai-input')?.focus();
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
    try {
      const v = localStorage.getItem('tencode-ai-compact');
      if (v !== null) state.autoCompact = v !== '0';
    } catch { /* private mode */ }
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
    compactContext,
    addAction,
    insertReplyAtCursor,
    openDiff,
    applyDiff,
    closeDiff,
    searchToggle,
    searchStep,
    getState: () => state,
    // pure helpers exposed for tools/aitest.js
    __test: { parseMarkdown, parseInline, extractCode, compactMessages, estimateTokens, diffRows, selectionLabel, pickFence, renderMarkdownInto },
    // MCP functions
    startMCPServers,
    stopMCPServers,
    listMCPTools,
    approveTool,
    denyTool,
  };

})(window);
