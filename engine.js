/* ==========================================================================
   engine.js — TenCode editor engine (vanilla, zero dependencies).

   Owns #editor-surface: real buffers, tokenization, caret, selection,
   typing, auto-indent, auto-pairs, undo/redo, clipboard, bracket matching
   and indent guides — rendered with the exact visual system of the mock
   (.line / .ln / .lc, --syn-* token colors, --indent-guide guides).

   Tauri wiring: Engine.open(id, name, lang, text) registers a real buffer
   (id = the file's absolute path, kept as buf.path); SAMPLES stays a
   browser-only fallback for the three mock tabs. save() writes the active
   buffer back through invoke('write_file') when Tauri is present.

     Engine.open(id, name, lang, text, caret)   ← invoke('read_file')
     Engine.save() / Engine.saveAll()           → invoke('write_file', ...)
     Engine.setPath(id, path)                   ← Save As result for untitled buffers
     Engine.reveal(line, col)                   ← search results / goto

   and the hidden textarea keeps receiving keyboard input as usual.
   ========================================================================== */

(function () {
  'use strict';

  const surface = document.getElementById('editor-surface');
  if (!surface) return;

  const TAURI = window.__TAURI__ ?? null;
  const invoke = TAURI ? TAURI.core.invoke.bind(TAURI.core) : null;

  const PAIRS  = { '(': ')', '[': ']', '{': '}' };
  const CLOSER = { ')': '(', ']': '[', '}': '{' };
  const IS_WORD = (c) => /[A-Za-z0-9_]/.test(c);

  // big-file guard — the per-line guide gradient and bracket scanning are the
  // expensive parts; past SOFT they are skipped, past HARD the buffer locks
  const SOFT_LINES = 2000;
  const HARD_LINES = 10000;

  function notice(text, kind) {
    window.dispatchEvent(new CustomEvent('engine:notice', { detail: { text, kind } }));
  }

  /* ------------------------------------------------------------- samples */
  // Mock payloads — in Tauri these come from invoke('read_file') via Engine.open().
  const SAMPLES = {
    'main-rs': {
      name: 'main.rs', lang: 'rust', unit: 4,
      caret: { x: 16, y: 23 },   // Ln 24, Col 17
      text:
`use tauri::{AppHandle, Manager, State};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Single source of truth for one editor session.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    pub id: String,
    pub path: PathBuf,
    pub tabs: Vec<Tab>,
    pub active_tab: usize,
}

pub struct Workspace {
    root: PathBuf,
    watchers: Vec<NotifyHandle>,
}

impl Workspace {
    /// Persist the session so the next launch restores every tab.
    pub async fn save_session(&self, state: State<'_, App>) -> Result<(), Error> {
        let session = Session {
            path: self.root.clone(),
            id: nanoid!(),
            tabs: state.tabs.borrow().clone(),
            active_tab: state.active.get(),
        };

        let path = self.root.join(".tencode/session.json");
        tokio::fs::write(&path, serde_json::to_vec(&session)?).await?;
        Ok(())
    }

    /// Jump to a tab by path, returning a borrowed handle.
    pub fn find_tab<'a>(&'a self, path: &Path) -> Option<&'a Tab> {
        self.tabs.iter().find(|tab| tab.path == *path)
    }
}

#[tauri::command]
async fn read_file(path: String) -> Result<String, String> {
    match tokio::fs::read_to_string(&path).await {
        Ok(text) => Ok(text),
        Err(err) => Err(format!("read_file failed: {err}")),
    }
}`,
    },
    'lib-rs': {
      name: 'lib.rs', lang: 'rust', unit: 4,
      dirty: true,               // the mock ships this tab as modified
      text:
`use crate::app::{App, Event};

/// Bootstrap the workspace and wire global events.
pub fn run(app: &mut App) -> anyhow::Result<()> {
    let mut restored = false;

    app.on_event(|event| match event {
        Event::Open(path) => app.open_path(path)?,
        Event::Save => app.save_active_tab()?,
        Event::Settings => app.show_settings(),
        Event::Quit => app.request_quit(),
    });

    if let Some(session) = app.load_session() {
        restored = app.restore(session);
    }

    let title = if restored { "ten-code" } else { "ten-code — new" };
    app.set_title(title);
    app.focus_editor();
    Ok(())
}`,
    },
    'conf-json': {
      name: 'tauri.conf.json', lang: 'json', unit: 2,
      text:
`{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "ten-code",
  "version": "0.1.0",
  "identifier": "dev.tensanq.tencode",
  "build": {
    "frontendDist": "../dist",
    "devUrl": "http://localhost:1420",
    "beforeDevCommand": "npm run dev",
    "beforeBuildCommand": "npm run build"
  },
  "app": {
    "windows": [
      {
        "title": "TenCode",
        "width": 1240,
        "height": 800,
        "minWidth": 900,
        "minHeight": 560,
        "decorations": false,
        "transparent": false
      }
    ]
  },
  "bundle": { "active": true, "icon": ["assets/icons/icon.png"] }
}`,
    },
  };

  /* -------------------------------------------------------- tokenization */

  const RUST_KW = new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else',
    'enum', 'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop',
    'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self',
    'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use',
    'where', 'while',
  ]);

  // Tokenizes whole buffers so block comments / multi-line strings carry state.
  // Returns per-line arrays of { cls, text } — punctuation is per-char so
  // bracket matching can target single spans.
  function tokenizeRust(lines) {
    const out = [];
    let inBlock = false, inStr = false;
    const wsRun = (s, i) => { let j = i; while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++; return j; };
    const strEnd = (s, i) => { let j = i + 1; while (j < s.length) { if (s[j] === '\\') { j += 2; continue; } if (s[j] === '"') return j; j++; } return -1; };

    for (const s of lines) {
      const toks = [];
      const push = (cls, text) => { if (text) toks.push({ cls, text }); };
      let i = 0;

      if (inStr) {
        const e = strEnd(s, -1);
        if (e < 0) { push('tk-str', s); out.push(toks); continue; }
        push('tk-str', s.slice(0, e + 1)); i = e + 1; inStr = false;
      }
      if (inBlock) {
        const e = s.indexOf('*/');
        if (e < 0) { push('tk-com', s); out.push(toks); continue; }
        push('tk-com', s.slice(0, e + 2)); i = e + 2; inBlock = false;
      }

      while (i < s.length) {
        const c = s[i];
        if (c === ' ' || c === '\t') { const j = wsRun(s, i); push('', s.slice(i, j)); i = j; continue; }
        if (c === '/' && s[i + 1] === '/') { push('tk-com', s.slice(i)); i = s.length; continue; }
        if (c === '/' && s[i + 1] === '*') {
          const e = s.indexOf('*/', i + 2);
          if (e < 0) { push('tk-com', s.slice(i)); inBlock = true; i = s.length; }
          else { push('tk-com', s.slice(i, e + 2)); i = e + 2; }
          continue;
        }
        if (c === '"') {
          const e = strEnd(s, i);
          if (e < 0) { push('tk-str', s.slice(i)); inStr = true; i = s.length; }
          else { push('tk-str', s.slice(i, e + 1)); i = e + 1; }
          continue;
        }
        if (c === "'") {
          const chr = /^'(\\.|[^\\'])'/.exec(s.slice(i));
          if (chr) { push('tk-str', chr[0]); i += chr[0].length; continue; }
          const life = /^'[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
          if (life) { push('tk-life', life[0]); i += life[0].length; continue; }
          push('tk-p', c); i++; continue;
        }
        if (c === '#' && s[i + 1] === '[') {
          const m = /^#\[([A-Za-z_][A-Za-z0-9_]*)?/.exec(s.slice(i));
          push('tk-attr', m[0]); i += m[0].length; continue;
        }
        if (/[0-9]/.test(c)) {
          const m = /^[0-9][0-9_]*(\.[0-9_]+)?([uif](8|16|32|64|128|size)?)?/.exec(s.slice(i));
          push('tk-num', m[0]); i += m[0].length; continue;
        }
        if (/[A-Za-z_]/.test(c)) {
          const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
          const w = m[0]; i += w.length;
          const nx = s[i] || '';
          if (RUST_KW.has(w)) push('tk-kw', w);
          else if (nx === '!' || nx === '(') push('tk-fn', w);
          else if (nx === '<' && !/^[A-Z]/.test(w)) push('tk-fn', w);
          else if (/^[A-Z]/.test(w)) push('tk-type', w);
          else push('', w);
          continue;
        }
        push('tk-p', c); i++;
      }
      out.push(toks);
    }
    return out;
  }

  function tokenizeJson(lines) {
    return lines.map((s) => {
      const toks = [];
      let i = 0;
      while (i < s.length) {
        const c = s[i];
        if (c === ' ' || c === '\t') { let j = i; while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++; toks.push({ cls: '', text: s.slice(i, j) }); i = j; continue; }
        if (c === '"') {
          let j = i + 1;
          while (j < s.length && s[j] !== '"') { if (s[j] === '\\') j++; j++; }
          const text = s.slice(i, Math.min(j + 1, s.length));
          let k = j + 1; while (k < s.length && s[k] === ' ') k++;
          toks.push({ cls: s[k] === ':' ? 'tk-type' : 'tk-str', text });
          i = j + 1; continue;
        }
        if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(s[i + 1] || ''))) {
          const m = /^-?[0-9]+(\.[0-9]+)?/.exec(s.slice(i));
          toks.push({ cls: 'tk-num', text: m[0] }); i += m[0].length; continue;
        }
        const lit = /^(true|false|null)/.exec(s.slice(i));
        if (lit) { toks.push({ cls: 'tk-kw', text: lit[0] }); i += lit[0].length; continue; }
        toks.push({ cls: 'tk-p', text: c }); i++;
      }
      return toks;
    });
  }

  // plain — no tokens; one span per line keeps renderAll's loop simple
  function tokenizePlain(lines) {
    return lines.map((s) => (s ? [{ cls: '', text: s }] : []));
  }

  // TOML — stateless per line: [table] header, key = value, # comment,
  // quoted strings, numbers/dates, bare true|false; everything else plain
  function tokenizeToml(lines) {
    return lines.map((s) => {
      const toks = [];
      const push = (cls, text) => { if (text) toks.push({ cls, text }); };
      let i = 0;
      const head = /^(\s*)(\[[^\]]*\]|([A-Za-z0-9_.-]+)(\s*)(=))/.exec(s);
      if (head) {
        push('', head[1]);
        if (head[2][0] === '[') push('tk-type', head[2]);
        else { push('tk-kw', head[3]); push('', head[4]); push('tk-p', '='); }
        i = head[0].length;
      }
      while (i < s.length) {
        const c = s[i];
        if (c === ' ' || c === '\t') { let j = i; while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++; push('', s.slice(i, j)); i = j; continue; }
        if (c === '#') { push('tk-com', s.slice(i)); break; }
        if (c === '"' || c === "'") {
          let j = i + 1;
          while (j < s.length && s[j] !== c) { if (s[j] === '\\') j++; j++; }
          push('tk-str', s.slice(i, Math.min(j + 1, s.length)));
          i = j + 1; continue;
        }
        if (/[0-9]/.test(c)) {
          // dates first so 1979-05-27 doesn't split into bare numbers; hex before decimal
          const m = /^(?:[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[Tt ][0-9]{2}:[0-9]{2}(?::[0-9]{2})?(?:\.[0-9]+)?(?:[Zz]|[+-][0-9]{2}:[0-9]{2})?)?|0[xob][0-9a-fA-F_]+|[0-9]{2}:[0-9]{2}(?::[0-9]{2})?|[0-9][0-9_]*(?:\.[0-9_]+)*(?:[eE][+-]?[0-9]+)?)/.exec(s.slice(i));
          push('tk-num', m[0]); i += m[0].length; continue;
        }
        const lit = /^(true|false)\b/.exec(s.slice(i));
        if (lit) { push('tk-kw', lit[0]); i += lit[0].length; continue; }
        if (/[A-Za-z_]/.test(c)) {
          const m = /^[A-Za-z0-9_.-]+/.exec(s.slice(i));
          push('', m[0]); i += m[0].length; continue;
        }
        push('tk-p', c); i++;
      }
      return toks;
    });
  }

  // inline pass: `code` spans and [text](url) links on the remaining text
  function mdInline(s, toks) {
    const push = (cls, text) => { if (text) toks.push({ cls, text }); };
    const re = /`([^`]+)`|\[([^\]]*)\]\(([^)]*)\)/g;
    let last = 0, m;
    while ((m = re.exec(s))) {
      push('', s.slice(last, m.index));
      if (m[1] !== undefined) push('tk-str', m[0]);
      else { push('', `[${m[2]}](`); push('tk-life', m[3]); push('', ')'); }
      last = m.index + m[0].length;
    }
    push('', s.slice(last));
  }

  // Markdown — line-level rules; only the fence flag carries across lines
  function tokenizeMarkdown(lines) {
    const out = [];
    let inFence = false;
    for (const s of lines) {
      const toks = [];
      const push = (cls, text) => { if (text) toks.push({ cls, text }); };
      if (inFence) {
        push('tk-str', s);
        if (/^\s*(```|~~~)/.test(s)) inFence = false;
        out.push(toks); continue;
      }
      if (/^\s*(```|~~~)/.test(s)) { inFence = true; push('tk-str', s); out.push(toks); continue; }
      if (/^#{1,6} /.test(s)) { push('tk-kw', s); out.push(toks); continue; }
      if (/^>/.test(s)) { push('tk-com', s); out.push(toks); continue; }
      const li = /^(\s*)([-*+] |\d+\. )/.exec(s);
      if (li) { push('', li[1]); push('tk-p', li[2]); mdInline(s.slice(li[0].length), toks); out.push(toks); continue; }
      mdInline(s, toks);
      out.push(toks);
    }
    return out;
  }

  // language registry — unknown langs fall back to plain
  const TOKENIZERS = {
    rust: tokenizeRust,
    json: tokenizeJson,
    toml: tokenizeToml,
    markdown: tokenizeMarkdown,
    plain: tokenizePlain,
  };
  const tokenize = (lang, lines) => (TOKENIZERS[lang] || tokenizePlain)(lines);

  // file extension → language, so Save As can re-target highlighting
  const EXT_LANG = { rs: 'rust', json: 'json', toml: 'toml', md: 'markdown', markdown: 'markdown' };

  /* --------------------------------------------------------------- state */

  const buffers = new Map();   // tabId → buffer
  let activeId = null;
  let active = null;

  function makeBuffer(id, spec) {
    const buf = {
      id,
      name: spec.name,
      lang: spec.lang || 'plain',
      unit: spec.unit || 4,
      lines: spec.text.split('\n'),
      sel: spec.caret
        ? { ax: spec.caret.x, ay: spec.caret.y, hx: spec.caret.x, hy: spec.caret.y }
        : { ax: 0, ay: 0, hx: 0, hy: 0 },
      undo: [], redo: [],
      dirty: !!spec.dirty,
      scrollTop: null,
      lineEls: [],
      toks: [],
      goalCol: null,
      _coal: null, _coalAt: 0,
    };
    // big-file guard (see SOFT_LINES / HARD_LINES)
    if (buf.lines.length > HARD_LINES) {
      buf.laggy = buf.readOnly = true;
      buf.notice = { text: 'Read-only — file exceeds 10,000 lines', kind: 'block' };
    } else if (buf.lines.length > SOFT_LINES) {
      buf.laggy = true;
      buf.notice = { text: 'Large file — indent guides disabled for performance', kind: 'warn' };
    }
    return buf;
  }

  /* ----------------------------------------------------------------- dom */

  const codeEl = document.createElement('div');
  codeEl.className = 'code';
  const selLayer = document.createElement('div');
  selLayer.className = 'sel-layer';
  const caretEl = document.createElement('div');
  caretEl.className = 'ed-caret';
  const probe = document.createElement('span');
  probe.className = 'metric-probe';
  probe.setAttribute('aria-hidden', 'true');

  const ta = document.createElement('textarea');
  ta.className = 'ed-input';
  ta.setAttribute('aria-label', 'Editor');
  ta.setAttribute('autocapitalize', 'off');
  ta.setAttribute('autocomplete', 'off');
  ta.setAttribute('spellcheck', 'false');

  surface.append(codeEl, ta, probe);

  /* ------------------------------------------------------------- metrics */

  let cw = 8, lh = 22, fs = 13.5, contentX = 44, padTop = 10;

  function measure() {
    probe.textContent = '0'.repeat(64);
    const r = probe.getBoundingClientRect();
    if (r.width > 0) cw = r.width / 64;
    if (r.height > 0) lh = r.height;
    fs = parseFloat(getComputedStyle(codeEl).fontSize) || 13.5;
    const lnEl = codeEl.querySelector('.ln');
    if (lnEl) contentX = lnEl.offsetWidth;
    padTop = parseFloat(getComputedStyle(codeEl).paddingTop) || 10;
  }

  /* -------------------------------------------------------------- render */

  function renderAll() {
    const buf = active;
    buf.toks = tokenize(buf.lang, buf.lines);
    buf.lineEls = [];

    const frag = document.createDocumentFragment();
    frag.appendChild(selLayer);

    let prevLevel = 0;
    for (let y = 0; y < buf.lines.length; y++) {
      const line = document.createElement('div');
      line.className = 'line';
      line.dataset.ln = y + 1;

      const ln = document.createElement('span');
      ln.className = 'ln';
      ln.textContent = y + 1;

      const lc = document.createElement('span');
      lc.className = 'lc';
      const ws = (buf.lines[y].match(/^[ \t]*/) || [''])[0].length;
      const lvl = buf.lines[y].trim() ? Math.floor(ws / buf.unit) : prevLevel;
      if (!buf.laggy) lc.classList.add('ind' + Math.min(lvl, 5));   // the per-line gradient is the cost
      prevLevel = lvl;

      let x = 0;
      for (const t of buf.toks[y]) {
        const sp = document.createElement('span');
        if (t.cls) sp.className = t.cls;
        sp.textContent = t.text;
        sp.dataset.x = x;
        lc.appendChild(sp);
        x += t.text.length;
      }

      line.append(ln, lc);
      frag.appendChild(line);
      buf.lineEls.push(line);
    }

    frag.appendChild(caretEl);
    codeEl.replaceChildren(frag);
    measure();
  }

  /* --------------------------------------------------------------- paint */

  let brkEls = [];

  function head() { return { x: active.sel.hx, y: active.sel.hy }; }

  // [x0, y0, x1, y1] in document order
  function ord() {
    const s = active.sel;
    const aBefore = s.ay < s.hy || (s.ay === s.hy && s.ax <= s.hx);
    return aBefore ? [s.ax, s.ay, s.hx, s.hy] : [s.hx, s.hy, s.ax, s.ay];
  }

  function paintCur() {
    const buf = active;
    buf.lineEls.forEach((l) => l.classList.remove('cur'));
    buf.lineEls[buf.sel.hy]?.classList.add('cur');
  }

  function paintCaret() {
    const { x, y } = head();
    const h = fs * 1.15;
    caretEl.style.height = `${h}px`;
    caretEl.style.left = `${contentX + x * cw - 1}px`;
    caretEl.style.top = `${padTop + y * lh + (lh - h) / 2}px`;
  }

  function paintSel() {
    const buf = active;
    selLayer.replaceChildren();
    const [x0, y0, x1, y1] = ord();
    if (x0 === x1 && y0 === y1) return;
    for (let y = y0; y <= y1; y++) {
      const sc = y === y0 ? x0 : 0;
      const ec = y === y1 ? x1 : buf.lines[y].length;
      let w = (ec - sc) * cw;
      if (w <= 0) w = cw * 0.6;                    // empty line / newline sliver
      const r = document.createElement('div');
      r.className = 'sel-rect';
      r.style.left = `${contentX + sc * cw}px`;
      r.style.top = `${padTop + y * lh}px`;
      r.style.width = `${w}px`;
      r.style.height = `${lh}px`;
      selLayer.appendChild(r);
    }
  }

  function tokElAt(buf, y, x) {
    const lc = buf.lineEls[y]?.querySelector('.lc');
    if (!lc) return null;
    for (const sp of lc.children) {
      const sx = Number(sp.dataset.x);
      if (x >= sx && x < sx + sp.textContent.length) return sp;
    }
    return null;
  }

  // scan for the matching bracket, skipping strings/comments crudely
  function scanMatch(buf, y, x, open, shut, dir) {
    let depth = 0;
    const step = dir;
    for (let yy = y; yy >= 0 && yy < buf.lines.length; yy += step) {
      const s = buf.lines[yy];
      const start = yy === y ? x : (dir > 0 ? 0 : s.length - 1);
      const end = dir > 0 ? s.length : -1;
      for (let i = start; i !== end; i += step) {
        const ch = s[i];
        if (ch === open) { if (dir > 0) depth++; else { depth--; if (depth === 0) return { y: yy, x: i }; } }
        else if (ch === shut) { if (dir > 0) { depth--; if (depth === 0) return { y: yy, x: i }; } else depth++; }
      }
    }
    return null;
  }

  function paintBrk() {
    if (active.laggy) return;                    // big file: scanning every line is too slow
    const buf = active;
    brkEls.forEach((e) => e.classList.remove('brkt'));
    brkEls = [];
    const { x, y } = head();
    const line = buf.lines[y] || '';
    let ch = null, px = null, dir = 0;
    if (x < line.length && (PAIRS[line[x]] || CLOSER[line[x]])) { ch = line[x]; px = x; dir = PAIRS[ch] ? 1 : -1; }
    else if (x > 0 && (PAIRS[line[x - 1]] || CLOSER[line[x - 1]])) { ch = line[x - 1]; px = x - 1; dir = PAIRS[ch] ? 1 : -1; }
    if (!ch) return;
    const open = dir > 0 ? ch : CLOSER[ch];
    const shut = dir > 0 ? PAIRS[ch] : ch;
    const m = scanMatch(buf, y, px, open, shut, dir);
    if (!m || (m.y === y && m.x === px)) return;
    const a = tokElAt(buf, y, px);
    const b = tokElAt(buf, m.y, m.x);
    if (a) { a.classList.add('brkt'); brkEls.push(a); }
    if (b) { b.classList.add('brkt'); brkEls.push(b); }
  }

  function paintAll(scroll = true) {
    paintCur();
    paintCaret();
    paintSel();
    paintBrk();
    if (Engine.onSel) Engine.onSel({ line: active.sel.hy + 1, col: active.sel.hx + 1 });
    if (scroll) ensureVisible();
  }

  function ensureVisible() {
    const st = surface.scrollTop, sl = surface.scrollLeft;
    const vh = surface.clientHeight, vw = surface.clientWidth;
    const yTop = padTop + head().y * lh;
    if (yTop < st) surface.scrollTop = Math.max(0, yTop - padTop);
    else if (yTop + lh > st + vh) surface.scrollTop = yTop + lh - vh;
    const xL = contentX + head().x * cw;
    if (xL < sl + contentX) surface.scrollLeft = Math.max(0, xL - contentX - 8);
    else if (xL + cw * 2 > sl + vw) surface.scrollLeft = xL + cw * 2 - vw + 24;
  }

  /* ---------------------------------------------------------------- edit */

  function snapshot(buf) { return { lines: buf.lines.slice(), sel: { ...buf.sel } }; }

  function pushUndo(coalesceKey) {
    const buf = active;
    const now = Date.now();
    if (coalesceKey && buf._coal === coalesceKey && now - buf._coalAt < 700) { buf._coalAt = now; return; }
    buf.undo.push(snapshot(buf));
    if (buf.undo.length > 200) buf.undo.shift();
    buf.redo.length = 0;
    buf._coal = coalesceKey || null;
    buf._coalAt = now;
  }

  function afterEdit() {
    const buf = active;
    if (!buf.dirty) {
      buf.dirty = true;
      tabEl(buf.id)?.classList.add('modified');
    }
    renderAll();
    paintAll();
  }

  const $ = (s) => document.querySelector(s);
  // tab ids are arbitrary paths — never splice them into a selector
  const tabEl = (id) => [...document.querySelectorAll('.tab')].find((t) => t.dataset.tab === id);

  function selText() {
    const buf = active;
    const [x0, y0, x1, y1] = ord();
    if (x0 === x1 && y0 === y1) return '';
    if (y0 === y1) return buf.lines[y0].slice(x0, x1);
    const mid = buf.lines.slice(y0 + 1, y1);
    return [buf.lines[y0].slice(x0), ...mid, buf.lines[y1].slice(0, x1)].join('\n');
  }

  function collapse(x, y) { active.sel = { ax: x, ay: y, hx: x, hy: y }; active.goalCol = null; }

  function clampSel() {
    const s = active.sel;
    s.ay = Math.min(Math.max(0, s.ay), active.lines.length - 1);
    s.hy = Math.min(Math.max(0, s.hy), active.lines.length - 1);
    s.ax = Math.min(Math.max(0, s.ax), active.lines[s.ay].length);
    s.hx = Math.min(Math.max(0, s.hx), active.lines[s.hy].length);
  }

  // replace the selected range with text; caretOffset puts the caret inside it
  function insertText(text, caretOffset = null) {
    const buf = active;
    const [x0, y0, x1, y1] = ord();
    const parts = text.split('\n');
    if (y0 === y1) {
      buf.lines[y0] = buf.lines[y0].slice(0, x0) + text + buf.lines[y0].slice(x1);
    } else {
      buf.lines.splice(y0, y1 - y0 + 1, buf.lines[y0].slice(0, x0) + text + buf.lines[y1].slice(x1));
    }
    const cy = y0 + parts.length - 1;
    const cx = parts.length === 1 ? x0 + text.length : parts[parts.length - 1].length;
    collapse(cx, cy);
    if (caretOffset !== null && parts.length === 1) collapse(x0 + caretOffset, y0);
    clampSel();
    afterEdit();
  }

  function deleteSel() { if (selText()) insertText(''); }

  function typeChar(ch) {
    const buf = active;
    const { x, y } = head();
    const line = buf.lines[y];
    const isOpener = !!PAIRS[ch] || ch === '"';
    const closer = ch === '"' ? '"' : PAIRS[ch];

    // skip over an existing closer / closing quote
    if ((CLOSER[ch] || ch === '"') && line[x] === ch) { moveH(1); return; }

    // dedent a closer typed on an indentation-only line
    if (CLOSER[ch] && !selText() && line.slice(0, x).trim() === '' && x >= buf.unit) {
      pushUndo();
      buf.lines[y] = line.slice(buf.unit);
      collapse(x - buf.unit, y);
      insertText(ch);
      return;
    }

    // wrap a selection in a pair
    if (isOpener && selText()) {
      pushUndo();
      const [ox0, oy0, ox1, oy1] = ord();
      const t = selText();
      insertText(ch + t + closer);
      active.sel = { ax: ox0 + 1, ay: oy0, hx: ox1 + 1, hy: oy1 };
      clampSel();
      paintAll();
      return;
    }

    // auto-pair
    if (isOpener) { pushUndo(); insertText(ch + closer, 1); return; }

    pushUndo('type');
    insertText(ch);
  }

  function newline() {
    const buf = active;
    pushUndo();
    const [x0, y0, x1, y1] = ord();
    const before = buf.lines[y0].slice(0, x0);
    const after = buf.lines[y1].slice(x1);
    const indent = (before.match(/^[ \t]*/) || [''])[0];
    const endsOpen = /[([{]\s*$/.test(before);
    const opener = before.trimEnd().slice(-1);
    const pad = ' '.repeat(buf.unit);

    let lines, cy, cx;
    if (endsOpen && after[0] && PAIRS[opener] === after[0]) {
      // expand between an empty pair
      lines = [before, indent + pad, indent + after];
      cy = y0 + 1;
      cx = indent.length + buf.unit;
    } else if (endsOpen) {
      lines = [before, indent + pad + after];
      cy = y0 + 1;
      cx = indent.length + buf.unit;
    } else {
      lines = [before, indent + after];
      cy = y0 + 1;
      cx = indent.length;
    }
    buf.lines.splice(y0, y1 - y0 + 1, ...lines);
    collapse(cx, cy);
    clampSel();
    afterEdit();
  }

  function backspace(mod) {
    const buf = active;
    if (selText()) { pushUndo(); insertText(''); return; }
    const { x, y } = head();
    if (x === 0 && y === 0) return;
    pushUndo();
    if (mod) { // ctrl+backspace: delete word left
      const line = buf.lines[y];
      const nx = wordBoundary(line, x, -1);
      buf.lines[y] = line.slice(0, nx) + line.slice(x);
      collapse(nx, y);
      afterEdit();
      return;
    }
    if (x > 0) {
      const line = buf.lines[y];
      const a = line[x - 1], b = line[x];
      const cut = PAIRS[a] === b ? 2 : 1;   // delete empty pairs together
      buf.lines[y] = line.slice(0, x - cut) + line.slice(x);
      collapse(x - cut, y);
    } else { // join with previous line
      const prev = buf.lines[y - 1];
      buf.lines.splice(y - 1, 2, prev + buf.lines[y]);
      collapse(prev.length, y - 1);
    }
    afterEdit();
  }

  function del() {
    const buf = active;
    if (selText()) { pushUndo(); insertText(''); return; }
    const { x, y } = head();
    const line = buf.lines[y];
    if (x === line.length && y === buf.lines.length - 1) return;
    pushUndo();
    if (x < line.length) {
      buf.lines[y] = line.slice(0, x) + line.slice(x + 1);
    } else {
      buf.lines.splice(y, 2, line + buf.lines[y + 1]);
    }
    afterEdit();
  }

  function deleteWordRight() {
    const buf = active;
    if (selText()) { pushUndo(); insertText(''); return; }
    const { x, y } = head();
    const line = buf.lines[y];
    if (x >= line.length) {
      if (y < buf.lines.length - 1) { pushUndo(); buf.lines.splice(y, 2, line + buf.lines[y + 1]); afterEdit(); }
      return;
    }
    pushUndo();
    const nx = wordBoundary(line, x, 1);
    buf.lines[y] = line.slice(0, x) + line.slice(nx);
    afterEdit();
  }

  function indentSel(dedent) {
    const buf = active;
    pushUndo();
    const [x0, y0, x1, y1] = ord();
    const pad = ' '.repeat(buf.unit);
    let dHead = 0;
    for (let y = y0; y <= y1; y++) {
      if (dedent) {
        const m = buf.lines[y].match(new RegExp(`^ {1,${buf.unit}}`));
        const n = m ? m[0].length : 0;
        buf.lines[y] = buf.lines[y].slice(n);
        if (y === y0) dHead = -n;
      } else {
        buf.lines[y] = pad + buf.lines[y];
        if (y === y0) dHead = buf.unit;
      }
    }
    if (y0 === y1) { collapse(Math.max(0, x1 + dHead), y0); }
    else {
      active.sel = {
        ax: Math.max(0, x0 + (y0 === 0 ? dHead : 0)), ay: y0,
        hx: Math.max(0, x1 + (dedent ? -buf.unit : buf.unit)), hy: y1,
      };
    }
    clampSel();
    afterEdit();
  }

  /* ------------------------------------------------------------- motion */

  // next word boundary on a line: word clusters and punct clusters hop as units
  function wordBoundary(line, x, dir) {
    if (dir > 0) {
      let i = x;
      if (i < line.length && !IS_WORD(line[i]) && line[i] !== ' ' && line[i] !== '\t') {
        while (i < line.length && !IS_WORD(line[i]) && line[i] !== ' ' && line[i] !== '\t') i++;
      } else {
        while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++;
        while (i < line.length && IS_WORD(line[i])) i++;
      }
      return i;
    }
    let i = x;
    while (i > 0 && (line[i - 1] === ' ' || line[i - 1] === '\t')) i--;
    if (i > 0 && IS_WORD(line[i - 1])) {
      while (i > 0 && IS_WORD(line[i - 1])) i--;
    } else {
      while (i > 0 && !IS_WORD(line[i - 1]) && line[i - 1] !== ' ' && line[i - 1] !== '\t') i--;
    }
    return i;
  }

  function moveH(d, extend = false) {
    const buf = active;
    const s = buf.sel;
    buf.goalCol = null;
    if (!extend && (s.ax !== s.hx || s.ay !== s.hy)) { collapse(s.hx, s.hy); paintAll(); return; }
    let { x, y } = head();
    x += d;
    if (x < 0) { if (y > 0) { y--; x = buf.lines[y].length; } else x = 0; }
    else if (x > buf.lines[y].length) { if (y < buf.lines.length - 1) { y++; x = 0; } else x = buf.lines[y].length; }
    if (extend) { s.hx = x; s.hy = y; } else collapse(x, y);
    clampSel();
    paintAll();
  }

  function moveV(d, extend = false) {
    const buf = active;
    const s = buf.sel;
    const { x, y } = head();
    if (buf.goalCol === null) buf.goalCol = x;
    let ny = Math.min(Math.max(0, y + d), buf.lines.length - 1);
    if (extend) {
      s.hy = ny;
      s.hx = Math.min(buf.goalCol, buf.lines[ny].length);
    } else {
      collapse(Math.min(buf.goalCol, buf.lines[ny].length), ny);
    }
    clampSel();
    paintAll();
  }

  function moveHome(extend) {
    const buf = active;
    const { x, y } = head();
    const line = buf.lines[y];
    const first = (line.match(/^[ \t]*/) || [''])[0].length;
    const target = x === first ? 0 : first;
    if (extend) { buf.sel.hx = target; buf.goalCol = target; } else collapse(target, y);
    paintAll();
  }

  function moveEnd(extend) {
    const buf = active;
    const { y } = head();
    const target = buf.lines[y].length;
    if (extend) { buf.sel.hx = target; buf.goalCol = target; } else collapse(target, y);
    paintAll();
  }

  function moveWord(d, extend) {
    const buf = active;
    let { x, y } = head();
    const nx = wordBoundary(buf.lines[y], x, d);
    if (nx === x) {
      if (d > 0 && y < buf.lines.length - 1) { y++; x = wordBoundary(buf.lines[y], 0, 1); }
      else if (d < 0 && y > 0) { y--; x = wordBoundary(buf.lines[y], buf.lines[y].length, -1); }
    } else x = nx;
    if (extend) { buf.sel.hx = x; buf.sel.hy = y; } else collapse(x, y);
    clampSel();
    paintAll();
  }

  function page(d, extend) {
    const lines = Math.max(1, Math.floor(surface.clientHeight / lh) - 2);
    moveV(d * lines, extend);
  }

  function selectAll() {
    const buf = active;
    const last = buf.lines.length - 1;
    buf.sel = { ax: 0, ay: 0, hx: buf.lines[last].length, hy: last };
    paintAll();
  }

  function selectWordAt(x, y) {
    const buf = active;
    const line = buf.lines[y];
    if (!line.length) return;
    let a = Math.min(x, line.length - 1), b = Math.min(x + 1, line.length);
    if (!IS_WORD(line[a]) && line[a] !== ' ' && line[a] !== '\t') {
      while (a > 0 && !IS_WORD(line[a - 1]) && line[a - 1] !== ' ' && line[a - 1] !== '\t') a--;
      while (b < line.length && !IS_WORD(line[b]) && line[b] !== ' ' && line[b] !== '\t') b++;
    } else {
      while (a > 0 && IS_WORD(line[a - 1])) a--;
      while (b < line.length && IS_WORD(line[b])) b++;
    }
    if (a === b) return;
    buf.sel = { ax: a, ay: y, hx: b, hy: y };
    paintAll();
  }

  function undo() {
    const buf = active;
    const s = buf.undo.pop();
    if (!s) return;
    buf.redo.push(snapshot(buf));
    buf.lines = s.lines;
    buf.sel = s.sel;
    clampSel();
    afterEdit();
  }

  function redo() {
    const buf = active;
    const s = buf.redo.pop();
    if (!s) return;
    buf.undo.push(snapshot(buf));
    buf.lines = s.lines;
    buf.sel = s.sel;
    clampSel();
    afterEdit();
  }

  /* ------------------------------------------------------------- pointer */

  function posFromEvent(ev) {
    const r = codeEl.getBoundingClientRect();
    let y = Math.floor((ev.clientY - r.top - padTop) / lh);
    y = Math.min(Math.max(0, y), active.lines.length - 1);
    let x = Math.round((ev.clientX - r.left - contentX) / cw);
    x = Math.min(Math.max(0, x), active.lines[y].length);
    return { x, y };
  }

  // manual multi-click tracking — PointerEvent.detail is 0 on pointerdown
  let lastClick = { t: 0, x: 0, y: 0, n: 0 };

  codeEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const now = performance.now();
    const same = now - lastClick.t < 400
      && Math.abs(e.clientX - lastClick.x) < 5
      && Math.abs(e.clientY - lastClick.y) < 5;
    lastClick = { t: now, x: e.clientX, y: e.clientY, n: same ? lastClick.n + 1 : 1 };
    const clicks = Math.max(lastClick.n, e.detail || 0);

    const p = posFromEvent(e);
    if (clicks >= 3) {
      active.sel = { ax: 0, ay: p.y, hx: active.lines[p.y].length, hy: p.y };
    } else if (clicks === 2) {
      selectWordAt(p.x, p.y);
    } else {
      collapse(p.x, p.y);
    }
    focus();
    paintAll();
    e.preventDefault();

    const move = (ev) => {
      const q = posFromEvent(ev);
      active.sel.hx = q.x; active.sel.hy = q.y;
      active.goalCol = null;
      paintAll();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  });

  ta.addEventListener('focus', () => caretEl.classList.remove('off'));
  ta.addEventListener('blur', () => caretEl.classList.add('off'));

  /* ------------------------------------------------------------- input */

  ta.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (surface.offsetParent === null) return;   // editor hidden (settings/welcome)
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    let handled = true;

    // read-only buffer: motion / selection / copy still pass, everything that edits is dropped
    if (active?.readOnly &&
        ((mod && (k === 'z' || k === 'Z' || k === 'y' || k === 'Y' || k === 'x' || k === 'v')) ||
         k === 'Backspace' || k === 'Delete' || k === 'Enter' || k === 'Tab' ||
         (!mod && !e.altKey && k.length === 1))) {
      e.preventDefault();
      return;
    }

    if (mod && e.shiftKey && (k === 'z' || k === 'Z')) { redo(); e.stopPropagation(); }   // redo wins over zen while editing
    else if (mod && !e.shiftKey && (k === 'z' || k === 'Z')) undo();
    else if (mod && (k === 'y' || k === 'Y')) redo();
    else if (mod && (k === 'a' || k === 'A')) selectAll();
    else if (k === 'Backspace') backspace(mod);
    else if (k === 'Delete') mod ? deleteWordRight() : del();
    else if (k === 'Enter') newline();
    else if (k === 'Tab') {
      const [x0, y0, x1, y1] = ord();
      if (e.shiftKey) indentSel(true);
      else if (y0 !== y1) indentSel(false);
      else { pushUndo(); insertText(' '.repeat(active.unit - (x1 % active.unit))); }
    }
    else if (k === 'ArrowLeft') moveH(-1, e.shiftKey);
    else if (k === 'ArrowRight') moveH(1, e.shiftKey);
    else if (k === 'ArrowUp') moveV(-1, e.shiftKey);
    else if (k === 'ArrowDown') moveV(1, e.shiftKey);
    else if (mod && k === 'ArrowLeft') moveWord(-1, e.shiftKey);
    else if (mod && k === 'ArrowRight') moveWord(1, e.shiftKey);
    else if (k === 'Home') moveHome(e.shiftKey);
    else if (k === 'End') moveEnd(e.shiftKey);
    else if (k === 'PageUp') page(-1, e.shiftKey);
    else if (k === 'PageDown') page(1, e.shiftKey);
    else if (!mod && !e.altKey && k.length === 1) { typeChar(k); }
    else if (mod && (k === 'c' || k === 'x' || k === 'v')) handled = false;  // clipboard events
    else handled = false;

    if (handled) e.preventDefault();
  });

  ta.addEventListener('copy', (e) => {
    const t = selText();
    if (!t) return;
    e.clipboardData.setData('text/plain', t);
    e.preventDefault();
  });
  ta.addEventListener('cut', (e) => {
    const t = selText();
    if (!t) return;
    e.clipboardData.setData('text/plain', t);
    e.preventDefault();
    pushUndo();
    insertText('');
  });
  ta.addEventListener('paste', (e) => {
    const t = e.clipboardData.getData('text/plain');
    if (!t) return;
    e.preventDefault();
    pushUndo();
    insertText(t.replace(/\r\n?/g, '\n'));
  });

  /* ------------------------------------------------------------- engine */

  function show(id) {
    if (!buffers.has(id) && !SAMPLES[id]) return;
    if (active) active.scrollTop = surface.scrollTop;
    if (!buffers.has(id)) buffers.set(id, makeBuffer(id, SAMPLES[id]));
    active = buffers.get(id);
    activeId = id;
    renderAll();
    surface.scrollTop = active.scrollTop ?? surface.scrollTop;
    paintAll(false);
    if (active.notice) notice(active.notice.text, active.notice.kind);   // banner for this buffer session
  }

  function focus() {
    if (surface.offsetParent === null) return;
    ta.focus({ preventScroll: true });
  }

  // one save routine shared by save() and saveAll(); untitled buffers under
  // Tauri have no real path yet — app.js routes the active one through Save As
  function saveBuf(buf) {
    if (!buf || (TAURI && !buf.path)) return;
    buf.dirty = false;
    tabEl(buf.id)?.classList.remove('modified');
    if (TAURI) {
      invoke('write_file', { path: buf.path, contents: buf.lines.join('\n') })
        .catch(() => { buf.dirty = true; tabEl(buf.id)?.classList.add('modified'); });
    }
  }

  function save() { saveBuf(active); }

  function saveAll() {
    for (const buf of buffers.values()) {
      if (buf.dirty) saveBuf(buf);
    }
  }

  function reveal(line, col = 0) {
    if (!active) return;
    const y = Math.min(Math.max(0, line - 1), active.lines.length - 1);
    const x = Math.min(col, active.lines[y].length);
    collapse(x, y);
    paintAll();
    surface.scrollTop = Math.max(0, padTop + y * lh - surface.clientHeight / 2 + lh);
    focus();
  }

  function reset() {
    buffers.clear();
    active = null;
    activeId = null;
    surface.scrollTop = 0;
  }

  function relayout() { measure(); paintAll(false); }

  const Engine = {
    show, focus, save, saveAll, reveal, reset, relayout,
    setPath(id, path) {                       // untitled → real path; keeps lines/sel/undo/dirty
      const buf = buffers.get(id);
      if (!buf || !path || id === path) return false;
      buffers.delete(id);
      buf.id = buf.path = path;
      // re-derive language from the saved extension so highlighting follows
      buf.name = path.slice(path.lastIndexOf('/') + 1);
      const lang = EXT_LANG[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] || 'plain';
      if (lang !== buf.lang) {
        buf.lang = lang;
        buf.unit = lang === 'json' ? 2 : 4;
        renderAll();
        paintAll(false);
      }
      buffers.set(path, buf);
      if (activeId === id) activeId = path;
      return true;
    },
    dismissNotice() { if (active) active.notice = null; },   // banner stays hidden for this buffer session
    open(id, name, lang, text, caret) {      // Tauri entry point — registers a real buffer
      const buf = makeBuffer(id, { name, lang, unit: lang === 'json' ? 2 : 4, text, caret });
      // the tab id doubles as the file path — except untitled buffers, which
      // only get a real path through Save As
      buf.path = id.startsWith('untitled:') ? null : id;
      buffers.set(id, buf);
      if (activeId === id) show(id);
    },
    onSel: null,
    get activeId() { return activeId; },
  };

  window.Engine = Engine;

  measure();
  document.fonts?.ready.then(relayout);
})();
