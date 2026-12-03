/* terminal.js — integrated terminal (xterm.js + Tauri PTY backend). Exposes window.TermPanel.
   Only active under Tauri; the browser keeps the old mock terminal (see index.html .pterm).
   Backend contract (src-tauri/src/lib.rs): term_spawn/term_write/term_resize/term_kill/term_ack/
   term_kill_all, events term://data {id,data,n} and term://exit {id,code,signal}. */
(() => {
  'use strict';
  const MAX_TABS = 8;
  const WRITE_CHUNK = 64 * 1024;   // max chars handed to xterm.write per animation frame
  const ACK_AT = 32 * 1024;        // ack to the backend once this many bytes were parsed by xterm
  const INPUT_CHUNK = 16 * 1024;   // max chars per term_write
  const RESIZE_DEBOUNCE = 50;
  const BUSY_RETRY = 25;
  const BUSY_GIVE_UP = 2000;

  /* ------------------------------------------------------------ pure helpers */
  // smallest positive integer not in `used`
  function labelIndex(used) {
    const set = new Set(used);
    let n = 1;
    while (set.has(n)) n++;
    return n;
  }
  const MODS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'OS']);
  // Keys the app keeps while the terminal is focused; everything else belongs to the shell.
  // `zoomDir` is app.js's zoom classifier (one source of truth for the zoom shortcuts).
  function passThrough(e, zoomDir) {
    const ctrl = !!e.ctrlKey, meta = !!e.metaKey, alt = !!e.altKey, shift = !!e.shiftKey;
    const mod = ctrl || meta;
    const key = (e.key || '').toLowerCase();
    if (mod && !alt && e.code === 'Backquote') return true;                      // toggle panel / new terminal
    if (mod && !alt && shift && (key === 'p' || e.code === 'KeyP')) return true; // command palette
    if (alt && !mod && !shift && /^Digit[1-8]$/.test(e.code || '')) return true; // dev screens
    if (alt && !mod && !shift && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return true; // navigation history
    if (zoomDir && zoomDir(e) !== null) return true;                              // zoom in/out/reset
    if (mod && !alt && !shift && e.key === ',') return true;                      // settings
    // editor groups: Ctrl+1 and F6 are the way back to the editor; Ctrl+2/3/4 and Ctrl+\ are shell control bytes (NUL, FS)
    if (ctrl && !meta && !alt && !shift && e.code === 'Digit1') return true;
    if (!mod && !alt && e.code === 'F6') return true;
    if (meta && !ctrl && !alt && !['c', 'v', 'x', 'a'].includes(key)) return true; // macOS: Cmd is the app's
    return false;
  }
  // combos handled by the terminal itself: copy / paste (never forwarded to the shell)
  function ownAction(e, hasSelection) {
    const ctrl = !!e.ctrlKey, shift = !!e.shiftKey, alt = !!e.altKey, meta = !!e.metaKey;
    if (alt) return null;
    if (ctrl && shift && !meta && e.code === 'KeyC') return 'copy';
    if (ctrl && !shift && !meta && e.code === 'Insert') return 'copy';
    if (ctrl && shift && !meta && e.code === 'KeyV') return 'paste';
    if (shift && !ctrl && !meta && e.code === 'Insert') return 'paste-native';
    if (ctrl && !shift && !meta && e.code === 'KeyC' && hasSelection) return 'copy-clear';
    if (meta && !ctrl && !shift && e.code === 'KeyC' && hasSelection) return 'copy-clear';
    return null;
  }
  // xterm theme from the active CSS variables (colors live only in tokens.css)
  function buildTheme(cs) {
    const v = (k) => cs.getPropertyValue(k).trim();
    const t = {
      background: v('--bg-editor'), foreground: v('--text'), cursor: v('--accent'),
      cursorAccent: v('--bg-editor'), selectionBackground: v('--selection'),
    };
    const names = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
    for (const n of names) {
      t[n] = v(`--term-${n}`);
      t[`bright${n[0].toUpperCase()}${n.slice(1)}`] = v(`--term-bright-${n}`);
    }
    return t;
  }
  // take up to `max` chars from the front of a queue of {data, n}; merges items (n sums up)
  function takeBatch(queue, max) {
    let data = '', n = 0;
    while (queue.length && (data.length === 0 || data.length + queue[0].data.length <= max)) {
      const q = queue.shift();
      data += q.data; n += q.n;
    }
    return data ? { data, n } : null;
  }
  // split user input into chunks <= max chars without cutting a surrogate pair
  function chunkInput(str, max) {
    const out = [];
    let i = 0;
    while (i < str.length) {
      let end = Math.min(str.length, i + max);
      if (end < str.length) {
        const c = str.charCodeAt(end - 1);
        if (c >= 0xd800 && c <= 0xdbff) end--;
      }
      out.push(str.slice(i, end));
      i = end;
    }
    return out;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ------------------------------------------------------------------ state */
  const TAURI = window.__TAURI__ ?? null;
  const api = {
    available: !!(TAURI && typeof window.Terminal === 'function' && window.FitAddon && window.FitAddon.FitAddon),
  };
  let opts = null;
  let ready = null, readyResolve = null;
  let tterm, pterm, tbar, tstack, tempty, panelBody;
  const sessions = new Map();        // id -> session
  const early = new Map();           // id -> { chunks: [{data,n}], exit }  (events before term_spawn returned)
  const closedIds = new Set();       // ids closed by the UI: data is acked and dropped, exit ignored
  let chain = Promise.resolve();     // serial term_spawn
  let pendingCreate = 0;
  let activeId = null;
  let autoSpawned = false;
  let wantVisible = false, wasVisible = false;
  let fitQueued = false;
  let failSeq = 0;

  ready = new Promise((r) => { readyResolve = r; });

  const notice = (m) => { try { opts?.notice?.(m); } catch { /* ignore */ } };
  const active = () => sessions.get(activeId) || null;
  const cssMono = () => getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace';
  const theme = () => buildTheme(getComputedStyle(document.documentElement));

  /* ------------------------------------------------------------- output path */
  function flushAck(s) {
    if (!s.ackPending || s.id == null) return;
    const n = s.ackPending;
    s.ackPending = 0;
    opts.invoke('term_ack', { id: s.id, n }).catch(() => { /* session already gone */ });
  }
  function schedulePump(s) {
    if (s.pumpQueued || s.writing || s.disposed || !s.queue.length) return;
    s.pumpQueued = true;
    requestAnimationFrame(() => pump(s));
  }
  function pump(s) {
    s.pumpQueued = false;
    if (s.writing || s.disposed) return;
    const b = takeBatch(s.queue, WRITE_CHUNK);
    if (!b) { maybeExit(s); return; }
    s.writing = true;
    s.term.write(b.data, () => {
      s.writing = false;
      s.ackPending += b.n;
      // xterm has parsed this batch: only now free window space in the backend
      if (s.ackPending >= ACK_AT || !s.queue.length) flushAck(s);
      if (s.queue.length) schedulePump(s); else maybeExit(s);
    });
  }
  function onData(p) {
    if (!p) return;
    const s = sessions.get(p.id);
    if (s) { s.queue.push({ data: p.data, n: p.n }); schedulePump(s); return; }
    if (closedIds.has(p.id)) { opts.invoke('term_ack', { id: p.id, n: p.n }).catch(() => {}); return; }
    let e = early.get(p.id);
    if (!e) { e = { chunks: [], exit: null }; early.set(p.id, e); }
    e.chunks.push({ data: p.data, n: p.n });
  }
  function onExit(p) {
    if (!p) return;
    const s = sessions.get(p.id);
    if (s) { s.pendingExit = p; maybeExit(s); return; }
    if (closedIds.has(p.id)) return;
    let e = early.get(p.id);
    if (!e) { e = { chunks: [], exit: null }; early.set(p.id, e); }
    e.exit = p;
  }
  // runs once the write queue is drained, so the last output line appears before the notice
  function maybeExit(s) {
    if (!s.pendingExit || s.exited || s.disposed || s.writing || s.queue.length) return;
    const p = s.pendingExit;
    s.pendingExit = null;
    const why = p.signal ? `Process exited: ${p.signal}` : `Process exited with code ${p.code == null ? '?' : p.code}`;
    s.term.write(`\r\n\x1b[90m[${why}]\r\nPress any key to close\x1b[0m`);
    markExited(s);
  }
  function markExited(s) {
    s.exited = true;
    s.term.options.disableStdin = true;
    renderTabs();
  }

  /* -------------------------------------------------------------- input path */
  function sendInput(s, d) {
    if (s.exited || s.id == null) return;
    s.inputQueue += d;
    pumpInput(s);
  }
  function pumpInput(s) {
    if (s.inputBusy || !s.inputQueue || s.disposed) return;
    const chunk = chunkInput(s.inputQueue, INPUT_CHUNK)[0];
    s.inputQueue = s.inputQueue.slice(chunk.length);
    s.inputBusy = true;
    opts.invoke('term_write', { id: s.id, data: chunk }).then(() => {
      s.inputBusy = false; s.busySince = 0;
      pumpInput(s);
    }).catch((err) => {
      if (/busy/i.test(String(err))) {
        s.busySince = s.busySince || performance.now();
        if (performance.now() - s.busySince < BUSY_GIVE_UP) {
          s.inputQueue = chunk + s.inputQueue;     // keep order, retry shortly
          setTimeout(() => { s.inputBusy = false; pumpInput(s); }, BUSY_RETRY);
          return;
        }
        console.warn('terminal input dropped: backend busy');
      }
      // closed / not found: the exit event follows; just discard pending input
      s.inputQueue = ''; s.inputBusy = false; s.busySince = 0;
    });
  }

  /* ---------------------------------------------------------------- keyboard */
  async function copySel(s) {
    const t = s.term.getSelection();
    if (!t) return false;
    try { await navigator.clipboard.writeText(t); } catch { notice('Copy blocked by the webview'); }
    return true;
  }
  function pasteFromClipboard(s, e) {
    if (!navigator.clipboard || !navigator.clipboard.readText) return false;   // let the native paste event run
    e.preventDefault();
    navigator.clipboard.readText().then((t) => { if (t) s.term.paste(t); })
      .catch(() => notice('Clipboard blocked, use Shift+Insert'));
    return true;
  }
  function onKey(s, e) {
    if (passThrough(e, opts.zoomDir)) return false;     // bubbles to app.js; xterm sends nothing
    if (s.exited) {
      if (e.type === 'keydown' && !MODS.has(e.key)) { closeTab(s); }
      return false;
    }
    const act = ownAction(e, s.term.hasSelection());
    if (!act) return true;
    if (e.type !== 'keydown') return false;             // keypress/keyup of the same combo: no leak, no repeat
    if (act === 'copy' || act === 'copy-clear') {
      e.preventDefault();
      copySel(s).then((had) => { if (had && act === 'copy-clear') s.term.clearSelection(); });
      return false;
    }
    if (act === 'paste') { pasteFromClipboard(s, e); return false; }
    return false;                                       // paste-native (Shift+Insert): native paste event
  }

  /* -------------------------------------------------------------- fit/resize */
  function fitSession(s) {
    if (!s || s.disposed || s.pane.hidden) return;
    if (!s.pane.clientWidth || !s.pane.clientHeight) return;   // display:none / collapsed: keep old size
    try { s.fit.fit(); } catch { /* not laid out yet */ }
  }
  function scheduleFit() {
    if (fitQueued) return;
    fitQueued = true;
    requestAnimationFrame(() => { fitQueued = false; if (wasVisible) fitSession(active()); });
  }
  function onResized(s, cols, rows) {
    clearTimeout(s.resizeTimer);
    s.resizeTimer = setTimeout(() => {
      if (s.id == null || s.exited || s.disposed) return;
      opts.invoke('term_resize', { id: s.id, cols, rows }).catch(() => {});
    }, RESIZE_DEBOUNCE);
  }

  /* -------------------------------------------------------------------- tabs */
  function renderTabs() {
    if (!tbar) return;
    tbar.textContent = '';
    for (const s of sessions.values()) {
      const t = document.createElement('div');
      t.className = 'tsess' + (s.exited ? ' exited' : '');
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(s.id === activeId));
      t.tabIndex = -1;
      t.title = s.title || s.label;
      const l = document.createElement('span');
      l.className = 'tsess-label';
      l.textContent = s.label;
      const x = document.createElement('span');
      x.className = 'tsess-x';
      x.setAttribute('role', 'button');
      x.setAttribute('aria-label', `Kill ${s.label}`);
      x.innerHTML = '<svg class="icon"><use href="#i-x"/></svg>';
      x.addEventListener('click', (ev) => { ev.stopPropagation(); closeTab(s); });
      t.append(l, x);
      t.addEventListener('click', () => activate(s.id, true));
      t.addEventListener('auxclick', (ev) => { if (ev.button === 1) closeTab(s); });
      s.tabEl = t;
      tbar.appendChild(t);
    }
    renderEmpty();
  }
  function renderEmpty() {
    if (!tempty) return;
    tempty.hidden = !(autoSpawned && sessions.size === 0 && pendingCreate === 0);
  }
  function activate(id, focus) {
    const s = sessions.get(id);
    if (!s) return;
    activeId = id;
    for (const o of sessions.values()) o.pane.hidden = o !== s;
    renderTabs();
    fitSession(s);
    if (focus && wasVisible) s.term.focus();
  }
  function closeTab(s) {
    if (s.disposed) return;
    s.disposed = true;
    if (s.id != null) {
      closedIds.add(s.id);
      if (!s.exited) opts.invoke('term_kill', { id: s.id }).catch(() => {});
      flushAckClosed(s);
    }
    clearTimeout(s.resizeTimer);
    const ids = [...sessions.keys()];
    const wasActive = s.id === activeId;
    sessions.delete(s.id);
    const next = wasActive ? sessions.get(ids[ids.indexOf(s.id) + 1] ?? ids[ids.indexOf(s.id) - 1]) : null;
    setTimeout(() => { try { s.term.dispose(); } catch { /* ignore */ } s.pane.remove(); }, 0);
    s.pane.hidden = true;
    if (wasActive) { activeId = null; if (next) activate(next.id, true); }
    renderTabs();
    if (wasActive && !next) { try { opts.restoreFocus?.(); } catch { /* ignore */ } }
  }
  // bytes still queued for a closed session were never acked: free the backend window
  function flushAckClosed(s) {
    const n = s.ackPending + s.queue.reduce((a, q) => a + q.n, 0);
    s.queue.length = 0; s.ackPending = 0;
    if (n && s.id != null) opts.invoke('term_ack', { id: s.id, n }).catch(() => {});
  }

  /* ------------------------------------------------------------ create/spawn */
  async function fontsReady() {
    try {
      await Promise.race([document.fonts.load('13px "JetBrains Mono"'), sleep(1000)]);
    } catch { /* no font API */ }
  }
  async function layoutReady() {
    for (let i = 0; i < 10 && !(tstack.clientWidth > 0 && tstack.clientHeight > 0); i++) {
      await new Promise((r) => requestAnimationFrame(r));
    }
  }
  function newSession() {
    const pane = document.createElement('div');
    pane.className = 'tpane';
    tstack.appendChild(pane);
    const term = new window.Terminal({
      fontFamily: cssMono(), fontSize: opts.getFontSize(), lineHeight: 1.35,
      cursorBlink: false, cursorStyle: 'block', cursorInactiveStyle: 'outline',
      scrollback: 5000, allowProposedApi: false, theme: theme(), macOptionIsMeta: false,
    });
    const fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    const s = {
      id: null, label: 'shell', title: '', term, fit, pane, tabEl: null, exited: false, disposed: false,
      queue: [], writing: false, pumpQueued: false, ackPending: 0, resizeTimer: 0,
      inputQueue: '', inputBusy: false, busySince: 0, pendingExit: null,
    };
    for (const o of sessions.values()) o.pane.hidden = true;
    term.open(pane);
    term.attachCustomKeyEventHandler((e) => onKey(s, e));
    term.onData((d) => sendInput(s, d));
    term.onResize(({ cols, rows }) => onResized(s, cols, rows));
    term.onTitleChange((t) => { s.title = t; if (s.tabEl) s.tabEl.title = t; });
    return s;
  }
  async function createTerminal() {
    await ready;
    autoSpawned = true;
    opts.openPanel();
    await layoutReady();
    await fontsReady();
    const s = newSession();
    fitSession(s);
    let info = null;
    const cols = s.term.cols || 80, rows = s.term.rows || 24;
    try {
      info = await opts.invoke('term_spawn', { cols, rows, cwd: opts.getRoot() || null });
    } catch (err) {
      const msg = String(err);
      s.id = --failSeq;                    // negative ids never collide with backend ids
      s.label = 'error';
      s.exited = true;
      s.term.options.disableStdin = true;
      s.term.write(`\x1b[31m[Failed to start shell: ${msg.replace(/[\x00-\x1f]/g, ' ')}]\x1b[0m\r\n\x1b[90mPress any key to close\x1b[0m`);
      sessions.set(s.id, s);
      activate(s.id, true);
      if (/limit/i.test(msg)) notice(msg);
      return;
    }
    s.id = info.id;
    const used = [...sessions.values()].filter((o) => o.shell === info.shell).map((o) => o.n);
    s.shell = info.shell;
    s.n = labelIndex(used);
    s.label = `${info.shell} ${s.n}`;
    sessions.set(s.id, s);
    const e = early.get(s.id);
    early.delete(s.id);
    if (e) {
      for (const c of e.chunks) s.queue.push(c);
      if (e.exit) s.pendingExit = e.exit;
    }
    activate(s.id, true);
    // a resize that happened while term_spawn was in flight had no id to go to
    if (s.term.cols !== cols || s.term.rows !== rows) onResized(s, s.term.cols, s.term.rows);
    schedulePump(s);
    if (!s.queue.length) maybeExit(s);
  }
  function newTerminal() {
    if (!api.available || !opts) return Promise.resolve();
    if (sessions.size + pendingCreate >= MAX_TABS) {
      notice(`Terminal limit reached (${MAX_TABS}). Close a terminal first.`);
      return Promise.resolve();
    }
    pendingCreate++;
    autoSpawned = true;
    const run = chain.then(createTerminal).catch((e) => console.warn('terminal create failed', e))
      .finally(() => { pendingCreate--; renderEmpty(); });
    chain = run;
    return run;
  }

  /* -------------------------------------------------------------- public API */
  async function init(o) {
    if (!api.available || opts) return;
    opts = o;
    try {
      tterm = document.querySelector('.tterm');
      pterm = document.querySelector('.pterm');
      tbar = tterm.querySelector('.tbar');
      tstack = tterm.querySelector('.tstack');
      tempty = tterm.querySelector('.tempty');
      panelBody = tterm.closest('.panel-body');
      await opts.listen('term://data', (ev) => onData(ev.payload));
      await opts.listen('term://exit', (ev) => onExit(ev.payload));
      await opts.invoke('term_kill_all');            // a reloaded webview must not leave orphan shells
    } catch (err) {
      console.warn('terminal unavailable:', err);
      api.available = false;
      opts = null;
      return;
    }
    // swap the mock for the real terminal (the .ptab handler toggles by data-pv)
    if (pterm) { pterm.dataset.pv = 'terminal-mock'; pterm.hidden = true; }
    tterm.dataset.pv = 'terminal';
    tterm.hidden = opts.getPanelTab() !== 'terminal';
    tempty.querySelector('.tempty-btn').addEventListener('click', () => { newTerminal(); });
    if (window.ResizeObserver) new ResizeObserver(scheduleFit).observe(tstack);
    window.addEventListener('resize', scheduleFit);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => api.remeasure());
    renderEmpty();
    readyResolve();
    api.setVisible(wantVisible);
  }

  Object.assign(api, {
    init,
    newTerminal,
    // visible = panelOpen && panelTab==='terminal' && screen==='editor' && !zen (computed by app.js)
    setVisible(v) {
      wantVisible = !!v;
      if (!opts || !tterm) return;                    // before init: remembered only
      if (wantVisible === wasVisible) return;           // apply() runs often: act on changes only
      wasVisible = wantVisible;
      panelBody.classList.toggle('term-active', wasVisible);
      if (wasVisible) {
        if (!autoSpawned && sessions.size === 0) { newTerminal(); return; }
        const s = active();
        if (s) { fitSession(s); s.term.focus(); }
        renderEmpty();
      } else if (tterm.contains(document.activeElement)) {
        document.activeElement.blur();
        try { opts.restoreFocus?.(); } catch { /* ignore */ }
      }
    },
    killActive() { const s = active(); if (s) closeTab(s); },
    clear() { const s = active(); if (s) s.term.clear(); },
    focus() { const s = active(); if (s && wasVisible) s.term.focus(); },
    fit() { if (opts) scheduleFit(); },
    // force xterm to re-measure its cells (font loaded late, zoom changed)
    remeasure() {
      if (!opts) return;
      const f = cssMono();
      for (const s of sessions.values()) {
        s.term.options.fontFamily = 'monospace';
        s.term.options.fontFamily = f;
      }
      scheduleFit();
    },
    applyTheme() {
      if (!opts) return;
      const t = theme();
      for (const s of sessions.values()) s.term.options.theme = t;
    },
    setFontSize(px) {
      if (!opts) return;
      for (const s of sessions.values()) s.term.options.fontSize = px;
      scheduleFit();
    },
    hasFocus() { return !!tterm && tterm.contains(document.activeElement); },
    owns(e) { return !!(e && e.target && e.target.closest && e.target.closest('.tterm')); },
    passThrough(e) { return passThrough(e, opts && opts.zoomDir); },
    // context capture for AI sidebar
    getSelection() {
      const s = active();
      if (!s || s.exited) return null;
      return s.term.getSelection() || null;
    },
    getBuffer(maxLines = 500) {
      const s = active();
      if (!s || s.exited) return null;
      // xterm.js doesn't expose full buffer directly; return active line + selection
      const sel = s.term.getSelection();
      if (sel) return sel;
      // Return current line as fallback
      const buffer = s.term.buffer.active;
      const lineY = buffer.baseY + buffer.cursorY;
      const line = buffer.getLine(lineY);
      return line ? line.translateToString(true) : '';
    },
    _t: { labelIndex, passThrough, ownAction, buildTheme, takeBatch, chunkInput },
  });
  window.TermPanel = api;
})();
