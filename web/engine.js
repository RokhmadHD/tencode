/* ==========================================================================
   engine.js — TenCode editor engine (vanilla, zero dependencies).

   Real buffers (shared per file path), tokenization, and one EditorView per
   editor group (makeView): caret, selection, typing, auto-indent, auto-pairs,
   undo/redo, clipboard, bracket matching, indent guides and find — rendered
   with the visual system of the mock (.line / .ln / .lc, --syn-* token colors,
   --indent-guide guides). Buffers hold content/undo/dirty; per-view state
   (selection, scroll) lives in buf.vs[viewId]. split.js owns groups and tabs.

   Tauri wiring: Engine.open(id, name, lang, text) registers a real buffer
   (id = the file's absolute path, kept as buf.path); SAMPLES stays a
   browser-only fallback for the three mock tabs. save() writes the active
   buffer back through invoke('write_file') when Tauri is present.

     Engine.open(id, name, lang, text, caret)   ← invoke('read_file')
     Engine.save() / Engine.saveAll()           → invoke('write_file', ...)
     Engine.setPath(id, path)                   ← Save As result for untitled buffers
     Engine.rekey(oldId, newId)                 ← rename in the file tree (keeps buffer state)
     Engine.closeUnder(path) / saveMany(path)   ← delete / save-before-rename in the file tree
     Engine.reveal(line, col)                   ← search results / goto
     Engine.createView / showIn / setActiveView ← split.js (one view per editor group)

   and the hidden textarea keeps receiving keyboard input as usual.
   ========================================================================== */

(function () {
  'use strict';

  // the editor mounts into #groups (built by split.js); #editor-surface only in a legacy page
  if (!document.getElementById('groups') && !document.getElementById('editor-surface')) return;

  const TAURI = window.__TAURI__ ?? null;
  const invoke = TAURI ? TAURI.core.invoke.bind(TAURI.core) : null;

  const PAIRS  = { '(': ')', '[': ']', '{': '}' };
  const CLOSER = { ')': '(', ']': '[', '}': '{' };
  const QUOTES = new Set(['"', "'", '`']);
  const IS_WORD = (c) => /[A-Za-z0-9_]/.test(c);

  // big-file guard — the per-line guide gradient and bracket scanning are the
  // expensive parts; past SOFT they are skipped, past HARD the buffer locks
  const SOFT_LINES = 2000;
  const HARD_LINES = 10000;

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

  /* ===== extra languages (BEGIN) =====
     Hand-written, single pass per line; multi-line state carries in `st`
     (same idea as inBlock/inStr in tokenizeRust). Lines > LINE_CAP chars:
     first LINE_CAP are tokenized, the rest is emitted as one plain token. */
  const LINE_CAP = 2000;
  const mkTok = (scan, init) => (lines) => {
    const st = init(), out = [];
    for (const s of lines) {
      const toks = [];
      const push = (cls, text) => { if (text) toks.push({ cls, text }); };
      if (s.length > LINE_CAP) { scan(s.slice(0, LINE_CAP), st, push); push('', s.slice(LINE_CAP)); }
      else scan(s, st, push);
      out.push(toks);
    }
    return out;
  };
  const setOf = (s) => new Set(s.split(' '));
  const R_ID = /[A-Za-z_$][\w$]*/y;
  const R_NUM = /0[xX][0-9a-fA-F_]+[nlLuU]*|0[bB][01_]+[nlLuU]*|0[oO][0-7_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?[nfFdDlLuUjJ]*/y;
  const mt = (re, s, i) => { re.lastIndex = i; return re.exec(s); };
  const isDigit = (c) => c >= '0' && c <= '9';
  const wsEnd = (s, i) => { let j = i; while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++; return j; };
  const nextCh = (s, i) => s[wsEnd(s, i)] || '';
  // index of closing quote q (backslash escapes), or -1
  const qEnd = (s, i, q) => { for (let j = i + 1; j < s.length; j++) { if (s[j] === '\\') j++; else if (s[j] === q) return j; } return -1; };
  const isUp = (w) => w[0] >= 'A' && w[0] <= 'Z';

  /* --- C-like family: js ts go c cpp java --- */
  const JS_KW = setOf('async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield get set');
  const TS_KW = setOf([...JS_KW].join(' ') + ' abstract as declare enum implements interface is keyof namespace override private protected public readonly satisfies type unique infer module');
  const TS_TYPES = setOf('string number boolean any void never unknown object symbol bigint');
  const GO_KW = setOf('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil iota');
  const GO_TYPES = setOf('string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr byte rune float32 float64 complex64 complex128 bool error any');
  const C_KW = setOf('auto break case const continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef union volatile while true false NULL nullptr');
  const C_TYPES = setOf('int char short long float double void signed unsigned size_t ssize_t bool uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t FILE');
  const CPP_KW = setOf([...C_KW].join(' ') + ' alignas alignof and catch class concept constexpr consteval constinit decltype delete explicit export friend mutable namespace new noexcept not operator or override private protected public requires static_assert template this throw try typename using virtual final');
  const CPP_TYPES = setOf([...C_TYPES].join(' ') + ' string wchar_t auto');
  const JAVA_KW = setOf('abstract assert break case catch class continue default do else enum extends final finally for if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try volatile while true false null var record sealed permits yield');
  const JAVA_TYPES = setOf('int long short byte float double boolean char void String Object');
  const REGEX_KW = setOf('return typeof case in of delete void throw yield await instanceof do else');
  const TYPE_AFTER = setOf('class interface enum extends implements new struct namespace type');

  function mkCLike(cfg) {
    // template text: returns the new index; st.tpl stays true when unterminated
    const tplBody = (s, i, st, push) => {
      const n = s.length;
      for (let j = i; j < n; j++) {
        const ch = s[j];
        if (ch === '\\') { j++; continue; }
        if (ch === '`') { push('tk-str', s.slice(i, j + 1)); st.tpl = false; return j + 1; }
        if (ch === '$' && s[j + 1] === '{') {
          push('tk-str', s.slice(i, j)); push('tk-p', '${');
          st.stack.push(0); st.tpl = false; return j + 2;
        }
      }
      push('tk-str', s.slice(i)); return n;
    };
    return function scan(s, st, push) {
      const n = s.length;
      let i = 0;
      if (st.blk) {
        const e = s.indexOf('*/');
        if (e < 0) { push('tk-com', s); return; }
        push('tk-com', s.slice(0, e + 2)); i = e + 2; st.blk = false;
      } else if (st.raw) {
        const e = s.indexOf(st.raw);
        if (e < 0) { push('tk-str', s); return; }
        push('tk-str', s.slice(0, e + st.raw.length)); i = e + st.raw.length; st.raw = null;
      } else if (st.tpl) i = tplBody(s, 0, st, push);
      const lead = i === 0 ? wsEnd(s, 0) : -1;
      let prev = '', pw = '';
      while (i < n) {
        const c = s[i];
        if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
        if (c === '/') {
          if (s[i + 1] === '/') { push('tk-com', s.slice(i)); return; }
          if (s[i + 1] === '*') {
            const e = s.indexOf('*/', i + 2);
            if (e < 0) { push('tk-com', s.slice(i)); st.blk = true; return; }
            push('tk-com', s.slice(i, e + 2)); i = e + 2; continue;
          }
          if (cfg.regex && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev) || (prev === 'k' && REGEX_KW.has(pw)))) {
            let j = i + 1, cls = false;
            for (; j < n; j++) {
              const ch = s[j];
              if (ch === '\\') j++;
              else if (ch === '[') cls = true;
              else if (ch === ']') cls = false;
              else if (ch === '/' && !cls) break;
            }
            if (j < n) {
              j++; while (j < n && /[a-z]/.test(s[j])) j++;
              push('tk-str', s.slice(i, j)); i = j; prev = 'n'; continue;
            }
          }
        }
        if (c === '#' && cfg.pp && i === lead) {
          const m = mt(/#[ \t]*\w*/y, s, i);
          push('tk-attr', m[0]); i += m[0].length;
          const inc = mt(/[ \t]*<[^>\n]*>/y, s, i);
          if (inc && /include/.test(m[0])) { push('', inc[0].slice(0, inc[0].indexOf('<'))); push('tk-str', inc[0].slice(inc[0].indexOf('<'))); i += inc[0].length; }
          continue;
        }
        if (c === '"' || c === "'") {
          if (cfg.tb && c === '"' && s.startsWith('"""', i)) {
            const e = s.indexOf('"""', i + 3);
            if (e < 0) { push('tk-str', s.slice(i)); st.raw = '"""'; return; }
            push('tk-str', s.slice(i, e + 3)); i = e + 3; prev = 'n'; continue;
          }
          const e = qEnd(s, i, c);
          if (e < 0) { push('tk-str', s.slice(i)); return; }
          push('tk-str', s.slice(i, e + 1)); i = e + 1; prev = 'n'; continue;
        }
        if (c === '`') {
          if (cfg.tpl) { push('tk-str', '`'); st.tpl = true; i = tplBody(s, i + 1, st, push); prev = 'n'; continue; }
          if (cfg.rawTick) {
            const e = s.indexOf('`', i + 1);
            if (e < 0) { push('tk-str', s.slice(i)); st.raw = '`'; return; }
            push('tk-str', s.slice(i, e + 1)); i = e + 1; prev = 'n'; continue;
          }
        }
        if (cfg.tpl && st.stack.length) {
          if (c === '{') { st.stack[st.stack.length - 1]++; push('tk-p', c); i++; prev = c; continue; }
          if (c === '}') {
            const top = st.stack.length - 1;
            if (st.stack[top] === 0) { st.stack.pop(); push('tk-p', c); st.tpl = true; i = tplBody(s, i + 1, st, push); prev = 'n'; continue; }
            st.stack[top]--; push('tk-p', c); i++; prev = c; continue;
          }
        }
        if (c === '@' && cfg.at) {
          const m = mt(/@[A-Za-z_$][\w$.]*/y, s, i);
          if (m) { push('tk-attr', m[0]); i += m[0].length; prev = 'n'; continue; }
        }
        if (isDigit(c) || (c === '.' && isDigit(s[i + 1] || ''))) {
          const m = mt(R_NUM, s, i);
          push('tk-num', m[0]); i += m[0].length; prev = 'n'; continue;
        }
        const m = mt(R_ID, s, i);
        if (m) {
          const w = m[0]; i += w.length;
          const nx = nextCh(s, i);
          const member = prev === '.';
          if (!member && cfg.kw.has(w)) { push('tk-kw', w); prev = 'k'; }
          else if (!member && cfg.fnKw && pw === cfg.fnKw) { push('tk-fn', w); prev = 'w'; }
          else if (!member && TYPE_AFTER.has(pw) && cfg.kw.has(pw)) { push('tk-type', w); prev = 'w'; }
          else if (nx === '(') { push('tk-fn', w); prev = 'w'; }
          else if (cfg.types.has(w)) { push('tk-type', w); prev = 'w'; }
          else if (isUp(w) && !(w.length > 1 && /^[A-Z0-9_]+$/.test(w))) { push('tk-type', w); prev = 'w'; }
          else { push('', w); prev = 'w'; }
          pw = w; continue;
        }
        push('tk-p', c); i++; prev = c;
      }
    };
  }
  const cInit = () => ({ blk: false, raw: null, tpl: false, stack: [] });
  const scanJs = mkCLike({ kw: JS_KW, types: new Set(), fnKw: 'function', tpl: true, regex: true });
  const scanTs = mkCLike({ kw: TS_KW, types: TS_TYPES, fnKw: 'function', tpl: true, regex: true, at: true });
  const scanGo = mkCLike({ kw: GO_KW, types: GO_TYPES, fnKw: 'func', rawTick: true });
  const scanC = mkCLike({ kw: C_KW, types: C_TYPES, fnKw: '', pp: true });
  const scanCpp = mkCLike({ kw: CPP_KW, types: CPP_TYPES, fnKw: '', pp: true });
  const scanJava = mkCLike({ kw: JAVA_KW, types: JAVA_TYPES, fnKw: '', at: true, tb: true });

  /* --- Python --- */
  const PY_KW = setOf('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None');
  const PY_TY = setOf('int str float list dict set tuple bool bytes object frozenset complex bytearray Exception');
  function pyStr(push, text, f) {
    if (!f) { push('tk-str', text); return; }
    const re = /\{\{|\{[^{}\n]*\}/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m[0] === '{{') continue;
      push('tk-str', text.slice(last, m.index)); push('tk-p', '{');
      push('', m[0].slice(1, -1)); push('tk-p', '}');
      last = re.lastIndex;
    }
    push('tk-str', text.slice(last));
  }
  const pyEnd = (s, from, t) => { for (let j = from; j < s.length; j++) { if (s[j] === '\\') j++; else if (s.startsWith(t, j)) return j; } return -1; };
  function scanPy(s, st, push) {
    const n = s.length;
    let i = 0;
    if (st.tq) {
      const e = pyEnd(s, 0, st.tq);
      if (e < 0) { pyStr(push, s, st.f); return; }
      pyStr(push, s.slice(0, e + 3), st.f); i = e + 3; st.tq = null;
    }
    const lead = i === 0 ? wsEnd(s, 0) : -1;
    let prev = '', pw = '';
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
      if (c === '#') { push('tk-com', s.slice(i)); return; }
      if (c === '@' && i === lead) {
        const m = mt(/@[\w.]+/y, s, i);
        if (m) { push('tk-attr', m[0]); i += m[0].length; continue; }
      }
      const pm = (c === '"' || c === "'") ? null : (/[rRbBuUfF]/.test(c) ? mt(/[rRbBuUfF]{1,2}(?=["'])/y, s, i) : null);
      if (c === '"' || c === "'" || pm) {
        const pre = pm ? pm[0] : '';
        const q = i + pre.length, qc = s[q], f = /[fF]/.test(pre);
        if (s.startsWith(qc + qc + qc, q)) {
          const t = qc + qc + qc;
          const e = pyEnd(s, q + 3, t);
          if (e < 0) { pyStr(push, s.slice(i), f); st.tq = t; st.f = f; return; }
          pyStr(push, s.slice(i, e + 3), f); i = e + 3;
        } else {
          const e = qEnd(s, q, qc);
          if (e < 0) { pyStr(push, s.slice(i), f); return; }
          pyStr(push, s.slice(i, e + 1), f); i = e + 1;
        }
        prev = 'n'; continue;
      }
      if (isDigit(c) || (c === '.' && isDigit(s[i + 1] || ''))) {
        const m = mt(R_NUM, s, i); push('tk-num', m[0]); i += m[0].length; prev = 'n'; continue;
      }
      const m = mt(R_ID, s, i);
      if (m) {
        const w = m[0]; i += w.length;
        const nx = nextCh(s, i), member = prev === '.';
        if (!member && PY_KW.has(w)) push('tk-kw', w);
        else if (pw === 'def') push('tk-fn', w);
        else if (pw === 'class') push('tk-type', w);
        else if (w === 'self' || w === 'cls') push('tk-life', w);
        else if (nx === '(') push('tk-fn', w);
        else if (!member && PY_TY.has(w)) push('tk-type', w);
        else if (isUp(w) && !(w.length > 1 && /^[A-Z0-9_]+$/.test(w))) push('tk-type', w);
        else push('', w);
        prev = 'w'; pw = w; continue;
      }
      push('tk-p', c); i++; prev = c;
    }
  }

  /* --- CSS --- */
  const R_CSSID = /-*[A-Za-z_][\w-]*/y;
  const R_CSSNUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:%|[A-Za-z]+)?/y;
  function scanCss(s, st, push) {
    const n = s.length;
    let i = 0;
    if (st.blk) {
      const e = s.indexOf('*/');
      if (e < 0) { push('tk-com', s); return; }
      push('tk-com', s.slice(0, e + 2)); i = e + 2; st.blk = false;
    }
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
      if (c === '/' && s[i + 1] === '*') {
        const e = s.indexOf('*/', i + 2);
        if (e < 0) { push('tk-com', s.slice(i)); st.blk = true; return; }
        push('tk-com', s.slice(i, e + 2)); i = e + 2; continue;
      }
      if (c === '"' || c === "'") {
        const e = qEnd(s, i, c);
        if (e < 0) { push('tk-str', s.slice(i)); return; }
        push('tk-str', s.slice(i, e + 1)); i = e + 1; continue;
      }
      if (c === '{') { st.stack.push(st.nest ? 'n' : 'd'); st.nest = false; st.val = false; st.paren = 0; push('tk-p', c); i++; continue; }
      if (c === '}') { st.stack.pop(); st.val = false; st.paren = 0; push('tk-p', c); i++; continue; }
      if (c === ';') { st.val = false; st.nest = false; push('tk-p', c); i++; continue; }
      if (c === '@') {
        const m = mt(/@[\w-]+/y, s, i);
        if (m) { st.nest = /^@(media|supports|layer|container|document|scope|starting-style)$/.test(m[0]); push('tk-attr', m[0]); i += m[0].length; continue; }
      }
      const decl = st.stack.length > 0 && st.stack[st.stack.length - 1] === 'd';
      if (decl) {
        if (c === ':' && !st.val && st.paren === 0) { st.val = true; push('tk-p', c); i++; continue; }
        if (c === '#') {
          const m = mt(/#[0-9a-fA-F]+/y, s, i);
          if (m) { push('tk-num', m[0]); i += m[0].length; continue; }
        }
        if (isDigit(c) || ((c === '.' || c === '-' || c === '+') && (isDigit(s[i + 1] || '') || (s[i + 1] === '.' && isDigit(s[i + 2] || ''))))) {
          const m = mt(R_CSSNUM, s, i);
          if (m) { push('tk-num', m[0]); i += m[0].length; continue; }
        }
        if (c === '!') {
          const m = mt(/!\s*important/y, s, i);
          if (m) { push('tk-kw', m[0]); i += m[0].length; continue; }
        }
        const m = mt(R_CSSID, s, i);
        if (m) {
          const w = m[0]; i += w.length;
          const nx = nextCh(s, i);
          if (!st.val) push(nx === ':' ? (w.startsWith('--') ? 'tk-life' : 'tk-type') : '', w);
          else if (w.startsWith('--')) push('tk-life', w);
          else if (w === 'url' && s[i] === '(' && s[i + 1] !== '"' && s[i + 1] !== "'") {
            push('tk-fn', w); push('tk-p', '(');
            const e = s.indexOf(')', i + 1);
            const stop = e < 0 ? n : e;
            push('tk-str', s.slice(i + 1, stop)); i = stop;
          } else push(nx === '(' ? 'tk-fn' : '', w);
          continue;
        }
        if (c === '(') st.paren++; else if (c === ')' && st.paren > 0) st.paren--;
        push('tk-p', c); i++; continue;
      }
      // selector / at-rule prelude
      if ((c === '.' || c === '#') && s[i + 1] !== undefined) {
        const m = mt(/-*[A-Za-z_][\w-]*/y, s, i + 1);
        if (m) { push(c === '.' ? 'tk-type' : 'tk-fn', c + m[0]); i += 1 + m[0].length; continue; }
      }
      if (c === ':') {
        const m = mt(/::?-*[A-Za-z_][\w-]*/y, s, i);
        if (m) { push('tk-life', m[0]); i += m[0].length; continue; }
      }
      if (c === '[') {
        const e = s.indexOf(']', i);
        const stop = e < 0 ? n : e + 1;
        push('tk-attr', s.slice(i, stop)); i = stop; continue;
      }
      if (isDigit(c) || (c === '.' && isDigit(s[i + 1] || ''))) {
        const m = mt(R_CSSNUM, s, i); push('tk-num', m[0]); i += m[0].length; continue;
      }
      const m = mt(R_CSSID, s, i);
      if (m) { push(m[0].startsWith('--') ? 'tk-life' : 'tk-kw', m[0]); i += m[0].length; continue; }
      push('tk-p', c); i++;
    }
  }
  const cssInit = () => ({ blk: false, stack: [], nest: false, val: false, paren: 0 });

  /* --- HTML (+ embedded <script>/<style>, best effort) --- */
  const jsScanFn = scanJs;
  function scanHtml(s, st, push) {
    const n = s.length;
    let i = 0;
    while (i < n) {
      if (st.com) {
        const e = s.indexOf('-->', i);
        if (e < 0) { push('tk-com', s.slice(i)); return; }
        push('tk-com', s.slice(i, e + 3)); i = e + 3; st.com = false; continue;
      }
      if (st.q) {
        const e = s.indexOf(st.q, i);
        if (e < 0) { push('tk-str', s.slice(i)); return; }
        push('tk-str', s.slice(i, e + 1)); i = e + 1; st.q = null; continue;
      }
      if (st.inTag) {
        const c = s[i];
        if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
        if (c === '>') {
          push('tk-p', c); i++; st.inTag = false;
          if (!st.closing && !st.selfc && (st.name === 'script' || st.name === 'style')) st.raw = st.name;
          continue;
        }
        if (c === '/' && s[i + 1] === '>') { push('tk-p', '/>'); i += 2; st.inTag = false; continue; }
        if (c === '"' || c === "'") {
          const e = s.indexOf(c, i + 1);
          if (e < 0) { push('tk-str', s.slice(i)); st.q = c; return; }
          push('tk-str', s.slice(i, e + 1)); i = e + 1; continue;
        }
        if (c === '=') { push('tk-p', c); i++; continue; }
        const m = mt(/[^\s=>\/"']+/y, s, i);
        if (m) { push('tk-type', m[0]); i += m[0].length; } else { push('tk-p', c); i++; }
        continue;
      }
      if (st.raw) {
        const e = s.toLowerCase().indexOf('</' + st.raw, i);
        const stop = e < 0 ? n : e;
        if (stop > i) {
          const seg = s.slice(i, stop);
          if (st.raw === 'script') jsScanFn(seg, st.js, push); else scanCss(seg, st.css, push);
        }
        if (e < 0) return;
        i = e; st.raw = null; continue;
      }
      const lt = s.indexOf('<', i);
      if (lt < 0) { push('', s.slice(i)); return; }
      if (lt > i) push('', s.slice(i, lt));
      i = lt;
      if (s.startsWith('<!--', i)) { push('tk-com', '<!--'); st.com = true; i += 4; continue; }
      if (s[i + 1] === '!') {
        const e = s.indexOf('>', i);
        const stop = e < 0 ? n : e + 1;
        push('tk-kw', s.slice(i, stop)); i = stop; continue;
      }
      const m = mt(/<(\/?)([A-Za-z][\w:-]*)/y, s, i);
      if (m) {
        push('tk-p', '<' + m[1]); push('tk-kw', m[2]);
        st.name = m[2].toLowerCase(); st.closing = !!m[1]; st.selfc = false; st.inTag = true;
        i += m[0].length; continue;
      }
      push('tk-p', '<'); i++;
    }
  }
  const htmlInit = () => ({ com: false, q: null, inTag: false, closing: false, selfc: false, name: '', raw: null, js: cInit(), css: cssInit() });

  /* --- Shell / Dockerfile / Makefile (+ .env) --- */
  const SH_KW = setOf('if then else elif fi for while until do done case esac in function select time export local declare readonly return exit break continue source alias unset set shift trap eval exec');
  const SH_CMD_KW = setOf('if then else elif do while until time export local declare readonly');
  const DOCKER_KW = setOf('FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL MAINTAINER AS');
  const MAKE_KW = /^(ifeq|ifneq|ifdef|ifndef|else|endif|include|-include|sinclude|define|endef|export|unexport|override|vpath)\b/;
  const R_SHVAR = /\$(?:\{[^}]*\}|[A-Za-z_]\w*|[0-9@#?$!*-])/y;
  const R_MKVAR = /\$(?:\([^)]*\)|\{[^}]*\}|[@<^?*%+]|[A-Za-z])/y;
  function mkShell(mode) {
    const R_VAR = mode === 'make' ? R_MKVAR : R_SHVAR;
    // string body from `from`; `start` = where the emitted piece begins
    const shStr = (s, start, from, q, st, push) => {
      const n = s.length;
      let j = from, st0 = start;
      while (j < n) {
        const ch = s[j];
        if (q === '"' && ch === '\\') { j += 2; continue; }
        if (ch === q) { push('tk-str', s.slice(st0, j + 1)); st.q = null; return j + 1; }
        if (q === '"' && ch === '$') {
          const m = mt(R_VAR, s, j);
          if (m) { push('tk-str', s.slice(st0, j)); push('tk-life', m[0]); j += m[0].length; st0 = j; continue; }
        }
        j++;
      }
      push('tk-str', s.slice(st0)); st.q = q; return n;
    };
    return function scan(s, st, push) {
      const n = s.length;
      let i = 0, cmd = true, lead = true;
      if (st.hd !== null) {
        push('tk-str', s);
        if ((st.hdTab ? s.replace(/^\t+/, '') : s) === st.hd) st.hd = null;
        return;
      }
      if (st.q) { i = shStr(s, 0, 0, st.q, st, push); lead = false; }
      else if (mode === 'make' && s[0] !== '\t') {
        const kw = MAKE_KW.exec(s);
        if (kw) { push('tk-kw', kw[0]); i = kw[0].length; cmd = false; }
        else {
          const as = mt(/([A-Za-z_][\w.]*)([ \t]*)([:?+]?=)/y, s, 0);
          if (as) { push('tk-type', as[1]); push('', as[2]); push('tk-p', as[3]); i = as[0].length; cmd = false; }
          else {
            const tg = mt(/([\w.\/%$()-]+(?:[ \t]+[\w.\/%$()-]+)*)([ \t]*):(?!=)/y, s, 0);
            if (tg) { push('tk-type', tg[1]); push('', tg[2]); push('tk-p', ':'); i = tg[0].length; cmd = false; }
          }
        }
      }
      while (i < n) {
        const c = s[i];
        if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
        if (c === '#' && (i === 0 || s[i - 1] === ' ' || s[i - 1] === '\t')) { push('tk-com', s.slice(i)); return; }
        if (c === '"' || c === "'") { i = shStr(s, i, i + 1, c, st, push); lead = false; cmd = false; continue; }
        if (c === '$') {
          const m = mt(R_VAR, s, i);
          if (m) { push('tk-life', m[0]); i += m[0].length; lead = false; cmd = false; continue; }
          if (mode !== 'make' && s[i + 1] === '(') { push('tk-p', '$('); i += 2; cmd = true; lead = false; continue; }
        }
        if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<' && mode === 'sh') {
          const m = mt(/<<(-?)[ \t]*(["']?)([A-Za-z_]\w*)\2/y, s, i);
          if (m) { push('tk-p', m[0]); st.hd = m[3]; st.hdTab = !!m[1]; i += m[0].length; lead = false; continue; }
        }
        if ('|&;(){}[]<>='.includes(c) || c === '`') {
          push('tk-p', c); i++; lead = false;
          if ('|&;({`'.includes(c)) cmd = true;
          continue;
        }
        if (c === '\\') { push('', s.slice(i, i + 2)); i += 2; continue; }
        if (c === '-' && (i === 0 || s[i - 1] === ' ' || s[i - 1] === '\t') && /[-A-Za-z0-9]/.test(s[i + 1] || '')) {
          const m = mt(/--?[A-Za-z0-9][\w-]*/y, s, i);
          if (m) { push('tk-attr', m[0]); i += m[0].length; lead = false; continue; }
        }
        const m = mt(/[^\s"'$`|&;()<>#=\\{}[\]]+/y, s, i);
        if (m) {
          const w = m[0]; const e = i + w.length;
          i = e;
          if (s[e] === '=' && cmd && /^[A-Za-z_]\w*$/.test(w)) { push('tk-type', w); push('tk-p', '='); i++; lead = false; continue; }
          if (mode === 'docker' && lead && DOCKER_KW.has(w.toUpperCase()) && w === w.toUpperCase()) {
            push('tk-kw', w); cmd = w === 'RUN' || w === 'CMD' || w === 'ENTRYPOINT'; lead = false; continue;
          }
          lead = false;
          if (mode !== 'make' && SH_KW.has(w) && (mode !== 'docker' || cmd)) { push('tk-kw', w); cmd = SH_CMD_KW.has(w); continue; }
          if (mode === 'docker' && w === 'AS') { push('tk-kw', w); cmd = false; continue; }
          if (/^[0-9]+$/.test(w)) { push('tk-num', w); cmd = false; continue; }
          if (cmd) { push('tk-fn', w); cmd = false; continue; }
          push('', w); continue;
        }
        push('', c); i++; lead = false;
      }
    };
  }
  const shInit = () => ({ q: null, hd: null, hdTab: false });

  /* --- YAML --- */
  const R_YNUM = /^[-+]?(?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$|^0x[0-9a-fA-F]+$/;
  const Y_KW = setOf('true false null yes no on off ~ True False Null TRUE FALSE NULL Yes No');
  function scanYaml(s, st, push) {
    const n = s.length;
    const ind = wsEnd(s, 0);
    if (st.bs >= 0) {
      if (ind === n || ind > st.bs) { push('tk-str', s); return; }
      st.bs = -1;
    }
    if (ind === n) { push('', s); return; }
    let i = ind, base = ind;
    push('', s.slice(0, ind));
    if (s[i] === '#') { push('tk-com', s.slice(i)); return; }
    if ((s.startsWith('---', i) || s.startsWith('...', i)) && (n - i === 3 || s[i + 3] === ' ')) { push('tk-p', s.slice(i, i + 3)); i += 3; }
    while (s[i] === '-' && (i + 1 === n || s[i + 1] === ' ')) {
      push('tk-p', '-'); i++;
      const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; base = i;
    }
    // key: quoted or plain up to ': ' (comment-aware)
    if (i < n && !'[{&*!|>#%@`'.includes(s[i])) {
      let colon = -1;
      if (s[i] === '"' || s[i] === "'") {
        const e = qEnd(s, i, s[i]);
        if (e > 0) { const k = wsEnd(s, e + 1); if (s[k] === ':' && (k + 1 === n || s[k + 1] === ' ')) colon = k; }
      } else {
        for (let j = i; j < n; j++) {
          const ch = s[j];
          if (ch === ':' && (j + 1 === n || s[j + 1] === ' ' || s[j + 1] === '\t')) { colon = j; break; }
          if (ch === '#' && (s[j - 1] === ' ' || s[j - 1] === '\t')) break;
        }
      }
      if (colon > 0) {
        const key = s.slice(i, colon), t = key.trimEnd();
        push('tk-type', t); push('', key.slice(t.length)); push('tk-p', ':');
        i = colon + 1;
      }
    }
    let first = true;
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
      if (c === '#' && (i === 0 || s[i - 1] === ' ' || s[i - 1] === '\t')) { push('tk-com', s.slice(i)); return; }
      if (c === '"') {
        const e = qEnd(s, i, c);
        if (e < 0) { push('tk-str', s.slice(i)); return; }
        push('tk-str', s.slice(i, e + 1)); i = e + 1; first = false; continue;
      }
      if (c === "'") {
        let j = i + 1;
        for (; j < n; j++) { if (s[j] === "'") { if (s[j + 1] === "'") j++; else break; } }
        push('tk-str', s.slice(i, Math.min(j + 1, n))); i = j + 1; first = false; continue;
      }
      if ('[]{},'.includes(c)) { push('tk-p', c); i++; first = false; continue; }
      if (c === '&' || c === '*' || c === '!') {
        const m = mt(/[&*!][^\s,\[\]{}]*/y, s, i);
        push('tk-attr', m[0]); i += m[0].length; first = false; continue;
      }
      if (first && (c === '|' || c === '>')) {
        const m = mt(/[|>][+-]?\d?(?=\s|$)/y, s, i);
        if (m) { push('tk-p', m[0]); i += m[0].length; st.bs = base; first = false; continue; }
      }
      const m = mt(/[^\s,\[\]{}]+/y, s, i);
      const w = m[0]; i += w.length; first = false;
      if (w.length > 1 && w[w.length - 1] === ':') { push('tk-type', w.slice(0, -1)); push('tk-p', ':'); }
      else if (R_YNUM.test(w)) push('tk-num', w);
      else if (Y_KW.has(w)) push('tk-kw', w);
      else push('', w);
    }
  }

  /* --- SQL --- */
  const SQL_KW = setOf('SELECT FROM WHERE AND OR NOT NULL IS IN LIKE BETWEEN EXISTS INSERT INTO VALUES UPDATE SET DELETE CREATE ALTER DROP TABLE VIEW INDEX DATABASE SCHEMA JOIN INNER LEFT RIGHT FULL OUTER CROSS ON USING AS GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL DISTINCT CASE WHEN THEN ELSE END ASC DESC PRIMARY KEY FOREIGN REFERENCES UNIQUE DEFAULT CHECK CONSTRAINT ADD COLUMN TRUE FALSE BEGIN COMMIT ROLLBACK TRANSACTION WITH RECURSIVE RETURNING TRIGGER PROCEDURE FUNCTION IF REPLACE TRUNCATE GRANT REVOKE EXPLAIN OVER PARTITION CASCADE RESTRICT AUTOINCREMENT AUTO_INCREMENT ENGINE TEMPORARY TEMP PRAGMA');
  const SQL_TY = setOf('INT INTEGER BIGINT SMALLINT TINYINT SERIAL BIGSERIAL DECIMAL NUMERIC FLOAT REAL DOUBLE BOOLEAN BOOL CHAR VARCHAR TEXT BLOB DATE TIME TIMESTAMP TIMESTAMPTZ DATETIME JSON JSONB UUID BYTEA');
  function scanSql(s, st, push) {
    const n = s.length;
    let i = 0;
    if (st.blk) {
      const e = s.indexOf('*/');
      if (e < 0) { push('tk-com', s); return; }
      push('tk-com', s.slice(0, e + 2)); i = e + 2; st.blk = false;
    } else if (st.q) {
      let j = 0;
      for (; j < n; j++) { if (s[j] === "'") { if (s[j + 1] === "'") j++; else break; } }
      if (j >= n) { push('tk-str', s); return; }
      push('tk-str', s.slice(0, j + 1)); i = j + 1; st.q = false;
    }
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
      if (c === '-' && s[i + 1] === '-') { push('tk-com', s.slice(i)); return; }
      if (c === '/' && s[i + 1] === '*') {
        const e = s.indexOf('*/', i + 2);
        if (e < 0) { push('tk-com', s.slice(i)); st.blk = true; return; }
        push('tk-com', s.slice(i, e + 2)); i = e + 2; continue;
      }
      if (c === "'") {
        let j = i + 1;
        for (; j < n; j++) { if (s[j] === "'") { if (s[j + 1] === "'") j++; else break; } }
        if (j >= n) { push('tk-str', s.slice(i)); st.q = true; return; }
        push('tk-str', s.slice(i, j + 1)); i = j + 1; continue;
      }
      if (c === '"' || c === '`') {
        const e = s.indexOf(c, i + 1);
        const stop = e < 0 ? n : e + 1;
        push('tk-type', s.slice(i, stop)); i = stop; continue;
      }
      if (isDigit(c)) { const m = mt(R_NUM, s, i); push('tk-num', m[0]); i += m[0].length; continue; }
      const m = mt(R_ID, s, i);
      if (m) {
        const w = m[0]; i += w.length;
        const u = w.toUpperCase();
        if (SQL_KW.has(u)) push('tk-kw', w);
        else if (SQL_TY.has(u)) push('tk-type', w);
        else if (nextCh(s, i) === '(') push('tk-fn', w);
        else push('', w);
        continue;
      }
      push('tk-p', c); i++;
    }
  }

  /* --- ignore files: '#' comments only --- */
  function scanIgnore(s, st, push) {
    const k = wsEnd(s, 0);
    if (s[k] === '#') { push('', s.slice(0, k)); push('tk-com', s.slice(k)); }
    else if (s[0] === '!') { push('tk-kw', '!'); push('', s.slice(1)); }
    else push('', s);
  }

  const EXTRA_TOK = {
    javascript: mkTok(scanJs, cInit),
    typescript: mkTok(scanTs, cInit),
    python: mkTok(scanPy, () => ({ tq: null, f: false })),
    html: mkTok(scanHtml, htmlInit),
    css: mkTok(scanCss, cssInit),
    shell: mkTok(mkShell('sh'), shInit),
    dockerfile: mkTok(mkShell('docker'), shInit),
    makefile: mkTok(mkShell('make'), shInit),
    yaml: mkTok(scanYaml, () => ({ bs: -1 })),
    go: mkTok(scanGo, cInit),
    c: mkTok(scanC, cInit),
    cpp: mkTok(scanCpp, cInit),
    java: mkTok(scanJava, cInit),
    sql: mkTok(scanSql, () => ({ blk: false, q: false })),
    gitignore: mkTok(scanIgnore, () => ({})),
  };
  // id → [status-bar label, indent unit, comment tokens]
  const LANG_META = {
    rust: ['Rust', 4], json: ['JSON', 2], toml: ['TOML', 4], markdown: ['Markdown', 4], plain: ['Plain Text', 4],
    javascript: ['JavaScript', 2, ['//']], typescript: ['TypeScript', 2, ['//']],
    python: ['Python', 4, ['#']], html: ['HTML', 2, ['<!--', '-->']], css: ['CSS', 2, ['/*', '*/']],
    shell: ['Shell', 4, ['#']], yaml: ['YAML', 2, ['#']], go: ['Go', 4, ['//']],
    c: ['C', 4, ['//']], cpp: ['C++', 4, ['//']], java: ['Java', 4, ['//']], sql: ['SQL', 4, ['--']],
    dockerfile: ['Dockerfile', 4, ['#']], makefile: ['Makefile', 4, ['#']], gitignore: ['Ignore', 4, ['#']],
  };
  const EXTRA_COMMENTS = {};
  for (const k in LANG_META) if (LANG_META[k][2]) EXTRA_COMMENTS[k] = LANG_META[k][2];
  const EXTRA_EXT = {
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
    ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript',
    py: 'python', pyw: 'python', html: 'html', htm: 'html', css: 'css',
    sh: 'shell', bash: 'shell', zsh: 'shell', yml: 'yaml', yaml: 'yaml', go: 'go',
    c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cc: 'cpp', cxx: 'cpp', hh: 'cpp', hxx: 'cpp',
    java: 'java', sql: 'sql', mk: 'makefile', dockerfile: 'dockerfile',
  };
  const NAME_LANG = {
    dockerfile: 'dockerfile', makefile: 'makefile', gnumakefile: 'makefile',
    '.gitignore': 'gitignore', '.dockerignore': 'gitignore', '.gitattributes': 'gitignore',
    'cargo.lock': 'toml', '.env': 'shell', '.bashrc': 'shell', '.zshrc': 'shell',
    '.profile': 'shell', '.bash_profile': 'shell', '.zprofile': 'shell',
  };
  /* ===== extra languages (END) ===== */
  // language registry — unknown langs fall back to plain
  const TOKENIZERS = {
    rust: tokenizeRust,
    json: tokenizeJson,
    toml: tokenizeToml,
    markdown: tokenizeMarkdown,
    plain: tokenizePlain,
    ...EXTRA_TOK,
  };
  // line-comment syntax per language: [open] or [open, close]; absent = toggle is a no-op
  const COMMENTS = { rust: ['//'], toml: ['#'], markdown: ['<!--', '-->'], ...EXTRA_COMMENTS };
  const tokenize = (lang, lines) => (TOKENIZERS[lang] || tokenizePlain)(lines);
  // keyword lists shared with the tokenizers (the same Sets) for autocomplete; languages without a list get none
  Complete.setKeywords({
    rust: RUST_KW, javascript: JS_KW, typescript: TS_KW, go: GO_KW, c: C_KW, cpp: CPP_KW, java: JAVA_KW,
    python: PY_KW, shell: SH_KW, dockerfile: DOCKER_KW, sql: SQL_KW, yaml: Y_KW,
  });

  // file extension → language, so Save As can re-target highlighting
  const EXT_LANG = { rs: 'rust', json: 'json', toml: 'toml', md: 'markdown', markdown: 'markdown', ...EXTRA_EXT };
  // file name (or path) → language id: special names first, then extension
  function detectLang(name) {
    const base = String(name).slice(String(name).lastIndexOf('/') + 1).toLowerCase();
    if (NAME_LANG[base]) return NAME_LANG[base];
    if (base.startsWith('.env.')) return 'shell';
    if (base.startsWith('dockerfile.')) return 'dockerfile';
    const d = base.lastIndexOf('.');
    return (d > 0 && EXT_LANG[base.slice(d + 1)]) || 'plain';
  }
  const unitFor = (lang) => (LANG_META[lang] ? LANG_META[lang][1] : 4);
  const langLabel = (name) => (LANG_META[detectLang(name)] || LANG_META.plain)[0];

  /* --------------------------------------------------------------- state */

  const buffers = new Map();   // tabId → buffer (shared by every view that shows it)
  const views = new Map();     // viewId → view
  let reparenting = false;     // a group element is being moved in the DOM: scroll events are noise (offset reset to 0)
  let reparentGen = 0;
  let activeView = null;

  function makeBuffer(id, spec) {
    const buf = {
      id,
      name: spec.name,
      lang: spec.lang || 'plain',
      unit: spec.unit || 4,
      lines: spec.text.split('\n'),
      sel0: spec.caret
        ? { ax: spec.caret.x, ay: spec.caret.y, hx: spec.caret.x, hy: spec.caret.y }
        : { ax: 0, ay: 0, hx: 0, hy: 0 },   // initial caret for views that open it fresh
      undo: [], redo: [],
      dirty: !!spec.dirty,
      toks: [],
      rev: 0, toksRev: -1,        // content revision / revision toks were computed for
      vs: new Map(),              // viewId → { sel, goalCol, scrollTop, scrollLeft, noticeOff }
      shown: 0,                   // views whose current buffer is this one
      shadow: null, sigs: null, sigsRev: -1,   // only alive while shown > 1 (mirror sync)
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
    buf.idx = Complete.createIndex(buf);   // autocomplete word index (freed with the buffer)
    return buf;
  }

  // keep a selection inside the buffer
  function clampSelObj(s, lines) {
    s.ay = Math.min(Math.max(0, s.ay), lines.length - 1);
    s.hy = Math.min(Math.max(0, s.hy), lines.length - 1);
    s.ax = Math.min(Math.max(0, s.ax), lines[s.ay].length);
    s.hx = Math.min(Math.max(0, s.hx), lines[s.hy].length);
  }

  // per (view, buffer) state; a view opened from another view starts at that view's caret/scroll
  function viewState(buf, vid, from) {
    let s = buf.vs.get(vid);
    if (!s) {
      const src = from ? buf.vs.get(from) : null;
      s = {
        sel: { ...(src ? src.sel : buf.sel0) }, goalCol: null,
        scrollTop: src ? src.scrollTop : null, scrollLeft: src ? src.scrollLeft : null, noticeOff: false,
      };
      buf.vs.set(vid, s);
    }
    clampSelObj(s.sel, buf.lines);
    return s;
  }

  // one rendered line (shared by renderAll and the mirror patch)
  function buildLine(buf, y, prevLevel) {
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
    return { el: line, lvl };
  }

  // indent level the line before `y` leaves for blank lines
  function levelBefore(buf, y) {
    for (let i = y - 1; i >= 0; i--) {
      const l = buf.lines[i];
      if (l.trim()) return Math.floor((l.match(/^[ \t]*/) || [''])[0].length / buf.unit);
    }
    return 0;
  }

  // per-line signatures of what is rendered (computed once per revision, only for shared buffers)
  function ensureSigs(buf) {
    if (buf.sigs && buf.sigsRev === buf.rev && buf.sigs.length === buf.lines.length) return buf.sigs;
    const out = new Array(buf.lines.length);
    let prev = 0;
    for (let y = 0; y < buf.lines.length; y++) {
      const line = buf.lines[y];
      const ws = (line.match(/^[ \t]*/) || [''])[0].length;
      const lvl = line.trim() ? Math.floor(ws / buf.unit) : prev;
      prev = lvl;
      out[y] = ViewSync.lineSig(line, buf.toks[y], lvl, buf.laggy);
    }
    buf.sigs = out;
    buf.sigsRev = buf.rev;
    return out;
  }

  // an edit in `origin` changed a shared buffer: remap the other views' selections, repaint them once per frame
  let syncRaf = 0, syncTimer = 0;
  function flushSync() {
    syncRaf = 0; syncTimer = 0;
    for (const v of views.values()) v.flushSync();
  }
  function syncOthers(buf, origin) {
    if (!buf.shadow) buf.shadow = buf.lines.slice();
    const ch = ViewSync.diffRange(buf.shadow, buf.lines);
    buf.shadow = buf.lines.slice();
    for (const v of views.values()) {
      if (v === origin || v.buf !== buf) continue;
      if (ch) v.remap(ch);
      v.markStale();
    }
    if (buf.laggy) { clearTimeout(syncTimer); syncTimer = setTimeout(flushSync, 120); }
    else if (!syncRaf) syncRaf = requestAnimationFrame(flushSync);
  }

  /* ======================================================== autocomplete ==
     Shared popup (one element, one owner view) and the snippet-session holder. The pure logic is in
     complete.js; the per-view glue (acKey, acPost, acSchedule, acAccept, snippet sync) lives inside
     makeView, next to findKey. */
  const AC = {
    view: null, ops: null, ta: null, saved: null, accept: null,
    open: false, auto: false, navigated: false,
    items: [], sel: 0, start: 0, x: 0, y: 0,
    gen: 0, job: null, pending: false, placeRaf: 0, scrollRaf: 0, hideTimer: 0, lastCount: -1,
    opts: { auto: true, snippets: true }, recent: [], warned: false,
  };
  let SNIP = null;   // the active snippet session (one for the whole app): { view, buf, rev, stops, cur, lines }
  const AC_ARIA = ['role', 'aria-autocomplete', 'aria-haspopup', 'aria-controls', 'aria-expanded', 'aria-activedescendant'];
  const AC_ROWS = [];
  let acPop = null, acLive = null;

  function acEnsure() {
    if (acPop) return;
    acPop = document.createElement('div');
    acPop.id = 'ac-pop';
    acPop.hidden = true;
    acPop.setAttribute('role', 'listbox');
    acPop.setAttribute('aria-label', 'Suggestions');
    acLive = document.createElement('div');
    acLive.id = 'ac-live';
    acLive.setAttribute('role', 'status');
    // pointerdown + preventDefault keeps the textarea focused
    acPop.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const row = e.target.closest('.ac-row');
      if (row && AC.open && AC.accept) AC.accept(+row.dataset.i);
    });
    document.body.append(acPop, acLive);
    window.addEventListener('resize', () => acClose());
  }

  function acRow(i) {
    let r = AC_ROWS[i];
    if (r) return r;
    r = document.createElement('div');
    r.className = 'ac-row';
    r.id = 'ac-opt-' + i;
    r.dataset.i = i;
    r.setAttribute('role', 'option');
    r.innerHTML = '<svg class="ac-ico" aria-hidden="true"><use href="#i-ac-word"/></svg><span class="ac-lab"></span><span class="ac-det"></span>';
    return (AC_ROWS[i] = r);
  }

  // label with the fuzzy-matched characters wrapped in <b>
  function acFill(el, label, pos) {
    el.textContent = '';
    if (!pos.length) { el.textContent = label; return; }
    let i = 0, p = 0;
    while (i < label.length) {
      if (p < pos.length && pos[p] === i) {
        let j = i;
        while (p < pos.length && pos[p] === j) { j++; p++; }
        const b = document.createElement('b');
        b.textContent = label.slice(i, j);
        el.appendChild(b);
        i = j;
      } else {
        const j = p < pos.length ? pos[p] : label.length;
        el.appendChild(document.createTextNode(label.slice(i, j)));
        i = j;
      }
    }
  }

  function acRender() {
    const n = AC.items.length;
    const rows = [];
    for (let i = 0; i < n; i++) {
      const it = AC.items[i], r = acRow(i);
      r.firstChild.firstChild.setAttribute('href', '#i-ac-' + it.kind);
      acFill(r.children[1], it.label, it.pos || []);
      r.children[2].textContent = it.detail || '';
      r.classList.toggle('sel', i === AC.sel);
      r.setAttribute('aria-selected', i === AC.sel ? 'true' : 'false');
      rows.push(r);
    }
    acPop.replaceChildren(...rows);
    acPop.scrollTop = 0;
    if (n !== AC.lastCount) { AC.lastCount = n; acLive.textContent = `${n} suggestion${n === 1 ? '' : 's'}`; }
  }

  function acSetSel(i) {
    const n = AC.items.length;
    if (!n) return;
    i = ((i % n) + n) % n;
    AC.navigated = true;
    const prev = AC_ROWS[AC.sel], next = AC_ROWS[i];
    if (prev) { prev.classList.remove('sel'); prev.setAttribute('aria-selected', 'false'); }
    AC.sel = i;
    next.classList.add('sel');
    next.setAttribute('aria-selected', 'true');
    next.scrollIntoView({ block: 'nearest' });
    AC.ta?.setAttribute('aria-activedescendant', next.id);
  }

  function acPlace() {
    if (!AC.open || !AC.ops) return;
    const ops = AC.ops;
    const r = ops.caretRect(), sr = ops.surfRect();
    const g = { l: Math.max(sr.left, 0), t: Math.max(sr.top, 0), r: Math.min(sr.right, innerWidth), b: Math.min(sr.bottom, innerHeight) };
    if (g.r - g.l <= 0 || g.b - g.t <= 0) { acClose(); return; }
    acPop.style.maxWidth = Math.max(120, Math.min(380, g.r - g.l - 8)) + 'px';
    acPop.style.maxHeight = '';
    acPop.hidden = false;
    const pw = acPop.offsetWidth;
    let ph = acPop.offsetHeight;
    const left = Math.max(g.l + 4, Math.min(r.left - (AC.x - AC.start) * ops.cw(), g.r - pw - 4));
    const below = g.b - r.bottom - 6, above = r.top - g.t - 6;
    let top;
    if (ph <= below) top = r.bottom + 4;
    else if (ph <= above) top = r.top - ph - 4;
    else {
      const useBelow = below >= above;
      acPop.style.maxHeight = Math.max(44, useBelow ? below : above) + 'px';
      ph = acPop.offsetHeight;
      top = useBelow ? r.bottom + 4 : r.top - ph - 4;
    }
    acPop.style.left = left + 'px';
    acPop.style.top = top + 'px';
    acPop.classList.add('open');
  }
  function acPlaceSoon() {
    if (AC.placeRaf) return;
    AC.placeRaf = requestAnimationFrame(() => { AC.placeRaf = 0; acPlace(); });
  }

  function acShow(ops) {
    acEnsure();
    if (AC.open && AC.view !== ops.view) acClose();
    clearTimeout(AC.hideTimer);
    const ta = ops.ta;
    if (!AC.open) {
      AC.open = true;
      AC.view = ops.view; AC.ops = ops; AC.ta = ta;
      AC.saved = AC_ARIA.map((a) => ta.getAttribute(a));
      ta.setAttribute('role', 'combobox');
      ta.setAttribute('aria-autocomplete', 'list');
      ta.setAttribute('aria-haspopup', 'listbox');
      ta.setAttribute('aria-controls', 'ac-pop');
      ta.setAttribute('aria-expanded', 'true');
      acPop.hidden = false;
    }
    acRender();
    ta.setAttribute('aria-activedescendant', 'ac-opt-' + AC.sel);
    acPlaceSoon();
  }

  function acClose() {
    AC.gen++;
    AC.job = null;
    if (!AC.open) return;
    AC.open = false;
    const ta = AC.ta;
    if (ta && AC.saved) AC_ARIA.forEach((a, i) => (AC.saved[i] === null ? ta.removeAttribute(a) : ta.setAttribute(a, AC.saved[i])));
    AC.saved = null; AC.view = null; AC.ops = null; AC.ta = null; AC.accept = null; AC.items = []; AC.lastCount = -1;
    acPop.classList.remove('open');
    clearTimeout(AC.hideTimer);
    AC.hideTimer = setTimeout(() => { if (!AC.open) acPop.hidden = true; }, 160);
  }

  function acTick() {
    AC.pending = false;
    const job = AC.job;
    if (job && job.gen === AC.gen) job.run(job);
  }

  function snipEnd() { SNIP = null; }

  // class of the character at index c of line y ('' = plain code or unknown; the tokens must cover the whole line)
  function clsAt(buf, y, c) {
    const toks = buf.toks[y];
    if (!toks || buf.toksRev !== buf.rev) return '';
    let pos = 0, hit = '';
    for (let i = 0; i < toks.length; i++) {
      const len = toks[i].text.length;
      if (c >= pos && c < pos + len) hit = toks[i].cls;
      pos += len;
    }
    return pos === buf.lines[y].length ? hit : '';
  }

  /* ============================================================== view ==
     One editor view per group: its own DOM (surface, code, caret, selection,
     hidden textarea), metrics, per-view state and find layer, over shared buffers. */
  function makeView(id, host) {
    const ac = new AbortController();
    const on = (target, type, fn, opts) => target.addEventListener(type, fn, { ...opts, signal: ac.signal });

    const surface = document.createElement('div');
    surface.className = 'ed-surface';
    const noticeEl = document.createElement('div');
    noticeEl.className = 'ed-notice';
    noticeEl.hidden = true;
    const noticeText = document.createElement('span');
    noticeText.className = 'ed-notice-text';
    const noticeX = document.createElement('button');
    noticeX.className = 'ed-notice-x';
    noticeX.setAttribute('aria-label', 'Dismiss notice');
    noticeX.textContent = '×';
    noticeEl.append(noticeText, noticeX);
    const findLayer = document.createElement('div');
    findLayer.className = 'find-layer';

    let active = null;           // buffer shown in this view
    let st = null;               // this view's state for `active`
    let lineEls = [];
    let sigs = null;             // signatures of the rendered lines (shared buffers only)
    let stale = false;
    let view = null;

  /* ----------------------------------------------------------------- dom */

  const codeEl = document.createElement('div');
  codeEl.className = 'code';
  const selLayer = document.createElement('div');
  selLayer.className = 'sel-layer';
  const caretEl = document.createElement('div');
  caretEl.className = 'ed-caret';
  if (activeView) caretEl.classList.add('off');   // only the focused group blinks
  const probe = document.createElement('span');
  probe.className = 'metric-probe';
  probe.setAttribute('aria-hidden', 'true');

  const ta = document.createElement('textarea');
  ta.className = 'ed-input';
  ta.setAttribute('aria-label', 'Editor ' + id);
  ta.setAttribute('autocapitalize', 'off');
  ta.setAttribute('autocomplete', 'off');
  ta.setAttribute('spellcheck', 'false');

  surface.append(noticeEl, codeEl, ta, probe);
  host.appendChild(surface);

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
    if (buf.toksRev !== buf.rev) { buf.toks = tokenize(buf.lang, buf.lines); buf.toksRev = buf.rev; }
    lineEls = [];

    const frag = document.createDocumentFragment();
    frag.appendChild(findLayer);
    frag.appendChild(selLayer);

    let prevLevel = 0;
    for (let y = 0; y < buf.lines.length; y++) {
      const b = buildLine(buf, y, prevLevel);
      prevLevel = b.lvl;
      frag.appendChild(b.el);
      lineEls.push(b.el);
    }

    frag.appendChild(caretEl);
    codeEl.replaceChildren(frag);
    sigs = buf.shown > 1 ? ensureSigs(buf) : null;   // only shared buffers pay for signatures
    measure();
    findOnRender();
  }

  /* --------------------------------------------------------------- paint */

  let brkEls = [];

  function head() { return { x: st.sel.hx, y: st.sel.hy }; }

  // [x0, y0, x1, y1] in document order
  function ord() {
    const s = st.sel;
    const aBefore = s.ay < s.hy || (s.ay === s.hy && s.ax <= s.hx);
    return aBefore ? [s.ax, s.ay, s.hx, s.hy] : [s.hx, s.hy, s.ax, s.ay];
  }

  function paintCur() {
    const buf = active;
    lineEls.forEach((l) => l.classList.remove('cur'));
    lineEls[st.sel.hy]?.classList.add('cur');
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
    const lc = lineEls[y]?.querySelector('.lc');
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
    if (!active) return;   // all tabs closed (delete in the tree): nothing to paint
    paintCur();
    paintCaret();
    paintSel();
    paintBrk();
    findOnPaint();
    if (view === activeView && Engine.onSel) Engine.onSel({ line: st.sel.hy + 1, col: st.sel.hx + 1 });   // status bar follows the focused group only
    if (scroll) ensureVisible();
  }

  function ensureVisible() {
    const sTop = surface.scrollTop, sl = surface.scrollLeft;
    const vh = surface.clientHeight, vw = surface.clientWidth;
    const yTop = padTop + head().y * lh;
    if (yTop < sTop) surface.scrollTop = Math.max(0, yTop - padTop);
    else if (yTop + lh > sTop + vh) surface.scrollTop = yTop + lh - vh;
    const xL = contentX + head().x * cw;
    if (xL < sl + contentX) surface.scrollLeft = Math.max(0, xL - contentX - 8);
    else if (xL + cw * 2 > sl + vw) surface.scrollLeft = xL + cw * 2 - vw + 24;
  }

  /* ---------------------------------------------------------------- edit */

  function snapshot(buf) { return { lines: buf.lines.slice(), sel: { ...st.sel } }; }

  function pushUndo(coalesceKey) {
    const buf = active;
    if (coalesceKey) coalesceKey = id + ':' + coalesceKey;   // two views typing alternately never merge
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
    buf.rev++;
    if (SNIP) snipSync(buf);   // before renderAll: mirrors paint in the same pass
    if (!buf.dirty) {
      buf.dirty = true;
      Engine.onDirty?.(buf.id, true);
    }
    renderAll();
    paintAll();
    if (buf.shown > 1) syncOthers(buf, view);   // other views of this buffer: patch the changed lines
  }

  function selText() {
    const buf = active;
    const [x0, y0, x1, y1] = ord();
    if (x0 === x1 && y0 === y1) return '';
    if (y0 === y1) return buf.lines[y0].slice(x0, x1);
    const mid = buf.lines.slice(y0 + 1, y1);
    return [buf.lines[y0].slice(x0), ...mid, buf.lines[y1].slice(0, x1)].join('\n');
  }

  function collapse(x, y) { st.sel = { ax: x, ay: y, hx: x, hy: y }; st.goalCol = null; }

  function clampSel() {
    const s = st.sel;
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
    if (parts.length === 1) {
      if (y0 === y1) buf.lines[y0] = buf.lines[y0].slice(0, x0) + text + buf.lines[y0].slice(x1);
      else buf.lines.splice(y0, y1 - y0 + 1, buf.lines[y0].slice(0, x0) + text + buf.lines[y1].slice(x1));
    } else {   // multi-line text becomes real lines (paste, snippets)
      const tail = buf.lines[y1].slice(x1);
      const ins = parts.slice();
      ins[0] = buf.lines[y0].slice(0, x0) + ins[0];
      ins[ins.length - 1] += tail;
      if (ins.length < 5000) buf.lines.splice(y0, y1 - y0 + 1, ...ins);
      else buf.lines = buf.lines.slice(0, y0).concat(ins, buf.lines.slice(y1 + 1));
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
    const isQuote = QUOTES.has(ch);
    const prev = line[x - 1], next = line[x];
    // ' and ` only auto-pair away from words (don't, it's) and Rust lifetimes (&'a, <'a)
    const quoteOk = ch === '"' || (
      !(prev && IS_WORD(prev)) && !(next && IS_WORD(next)) &&
      !(ch === "'" && buf.lang === 'rust' && (prev === '&' || prev === '<')));
    const isOpener = !!PAIRS[ch] || isQuote;
    const closer = isQuote ? ch : PAIRS[ch];

    // skip over an existing closer / closing quote
    if ((CLOSER[ch] || isQuote) && line[x] === ch) { moveH(1); return; }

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
      st.sel = { ax: ox0 + 1, ay: oy0, hx: ox1 + 1, hy: oy1 };
      clampSel();
      paintAll();
      return;
    }

    // auto-pair
    if (isOpener && (!isQuote || quoteOk)) { pushUndo(); insertText(ch + closer, 1); return; }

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
      const isPair = b !== undefined && (PAIRS[a] === b || (QUOTES.has(a) && a === b));   // empty pair: delete both sides
      buf.lines[y] = line.slice(0, x - 1) + line.slice(isPair ? x + 1 : x);
      collapse(x - 1, y);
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
      st.sel = {
        ax: Math.max(0, x0 + (y0 === 0 ? dHead : 0)), ay: y0,
        hx: Math.max(0, x1 + (dedent ? -buf.unit : buf.unit)), hy: y1,
      };
    }
    clampSel();
    afterEdit();
  }

  /* ------------------------------------------------------- line commands */

  // lines touched by the selection; a multi-line selection ending at column 0 leaves that last line out
  function lineRange() {
    let [, y0, x1, y1] = ord();
    if (y1 > y0 && x1 === 0) y1--;
    return [y0, y1];
  }

  const indentOf = (line) => (line.match(/^[ \t]*/) || [''])[0];

  function toggleComment() {
    const buf = active;
    const tok = COMMENTS[buf.lang];
    if (!tok) return;
    const [open, close] = tok;
    const [y0, y1] = lineRange();
    let ys = [];
    for (let y = y0; y <= y1; y++) if (buf.lines[y].trim()) ys.push(y);
    if (!ys.length) {
      if (y0 !== y1) return;
      ys = [y0];   // a single blank line still takes a comment marker
    }
    const un = ys.every((y) => {
      const t = buf.lines[y].trim();
      return t.startsWith(open) && (!close || (t.endsWith(close) && t.length >= open.length + close.length));
    });
    const pos = {}, delta = {};
    pushUndo();
    if (un) {
      for (const y of ys) {
        const line = buf.lines[y];
        const at = indentOf(line).length;
        let rest = line.slice(at + open.length);
        const removed = rest.startsWith(' ') ? open.length + 1 : open.length;
        if (rest.startsWith(' ')) rest = rest.slice(1);
        if (close) rest = rest.replace(new RegExp(`\\s?${close.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`), '');
        buf.lines[y] = line.slice(0, at) + rest;
        pos[y] = at; delta[y] = -removed;
      }
    } else {
      const m = Math.min(...ys.map((y) => indentOf(buf.lines[y]).length));
      const pre = open + ' ';
      for (const y of ys) {
        const line = buf.lines[y];
        buf.lines[y] = line.slice(0, m) + pre + line.slice(m) + (close ? ' ' + close : '');
        pos[y] = m; delta[y] = pre.length;
      }
    }
    const s = st.sel;
    const adj = (x, y) => (y in pos && x >= pos[y] ? Math.max(pos[y], x + delta[y]) : x);
    s.ax = adj(s.ax, s.ay);
    s.hx = adj(s.hx, s.hy);
    st.goalCol = null;
    clampSel();
    afterEdit();
  }

  function duplicateLines(dir) {
    const buf = active;
    const [y0, y1] = lineRange();
    const block = buf.lines.slice(y0, y1 + 1);
    pushUndo();
    if (dir > 0) {
      buf.lines.splice(y1 + 1, 0, ...block);
      st.sel.ay += block.length; st.sel.hy += block.length;   // selection follows the lower copy
    } else {
      buf.lines.splice(y0, 0, ...block);                        // selection stays on the upper copy
    }
    st.goalCol = null;
    afterEdit();
  }

  function moveLines(dir) {
    const buf = active;
    const [y0, y1] = lineRange();
    if (dir < 0 ? y0 === 0 : y1 === buf.lines.length - 1) return;
    pushUndo();
    if (dir < 0) {
      const [moved] = buf.lines.splice(y0 - 1, 1);
      buf.lines.splice(y1, 0, moved);
    } else {
      const [moved] = buf.lines.splice(y1 + 1, 1);
      buf.lines.splice(y0, 0, moved);
    }
    st.sel.ay += dir; st.sel.hy += dir;
    afterEdit();
  }

  function deleteLines() {
    const buf = active;
    const [y0, y1] = lineRange();
    const x = st.sel.hx;
    pushUndo();
    buf.lines.splice(y0, y1 - y0 + 1);
    if (!buf.lines.length) buf.lines.push('');
    const ny = Math.min(y0, buf.lines.length - 1);
    collapse(Math.min(x, buf.lines[ny].length), ny);
    afterEdit();
  }

  function insertLine(below) {
    const buf = active;
    const y = st.sel.hy;
    const ind = indentOf(buf.lines[y]);
    pushUndo();
    const at = below ? y + 1 : y;
    buf.lines.splice(at, 0, ind);
    collapse(ind.length, at);
    afterEdit();
  }

  function selectLine() {
    const buf = active;
    const last = buf.lines.length - 1;
    const [x0, y0, x1, y1] = ord();
    let ay = y0, hy, hx = 0;
    if (x0 === 0 && x1 === 0 && y1 > y0) {              // already whole lines: grow by one
      hy = Math.min(y1 + 1, last);
      if (y1 === last) hx = buf.lines[last].length;
    } else if (y1 < last) {
      hy = y1 + 1;
    } else {
      hy = last; hx = buf.lines[last].length;
    }
    st.sel = { ax: 0, ay, hx, hy };
    st.goalCol = null;
    paintAll();
  }

  const LINE_CMDS = {
    toggleComment, selectLine,
    duplicateDown: () => duplicateLines(1), duplicateUp: () => duplicateLines(-1),
    moveUp: () => moveLines(-1), moveDown: () => moveLines(1),
    deleteLine: deleteLines,
    insertBelow: () => insertLine(true), insertAbove: () => insertLine(false),
  };
  const LINE_EDITS = new Set(Object.keys(LINE_CMDS).filter((n) => n !== 'selectLine'));

  // palette entry point: same guards as the keydown path
  function runLineCmd(name) {
    if (name === 'complete') {   // palette "Trigger Suggestions": focus first, the popup opens after the palette closed
      if (!active || active.readOnly) return;
      focus();
      acSchedule('manual');
      return;
    }
    if (!active || !LINE_CMDS[name]) return;
    if (active.readOnly && LINE_EDITS.has(name)) return;
    LINE_CMDS[name]();
    focus();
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
    const s = st.sel;
    st.goalCol = null;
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
    const s = st.sel;
    const { x, y } = head();
    if (st.goalCol === null) st.goalCol = x;
    let ny = Math.min(Math.max(0, y + d), buf.lines.length - 1);
    if (extend) {
      s.hy = ny;
      s.hx = Math.min(st.goalCol, buf.lines[ny].length);
    } else {
      collapse(Math.min(st.goalCol, buf.lines[ny].length), ny);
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
    if (extend) { st.sel.hx = target; st.goalCol = target; } else collapse(target, y);
    paintAll();
  }

  function moveEnd(extend) {
    const buf = active;
    const { y } = head();
    const target = buf.lines[y].length;
    if (extend) { st.sel.hx = target; st.goalCol = target; } else collapse(target, y);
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
    if (extend) { st.sel.hx = x; st.sel.hy = y; } else collapse(x, y);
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
    st.sel = { ax: 0, ay: 0, hx: buf.lines[last].length, hy: last };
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
    st.sel = { ax: a, ay: y, hx: b, hy: y };
    paintAll();
  }

  function undo() {
    acClose(); snipEnd();
    const buf = active;
    const s = buf.undo.pop();
    if (!s) return;
    buf.redo.push(snapshot(buf));
    buf.lines = s.lines;
    st.sel = s.sel;
    clampSel();
    afterEdit();
  }

  function redo() {
    acClose(); snipEnd();
    const buf = active;
    const s = buf.redo.pop();
    if (!s) return;
    buf.undo.push(snapshot(buf));
    buf.lines = s.lines;
    st.sel = s.sel;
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

  on(codeEl, 'pointerdown', (e) => {
    if (e.button !== 0 || !active) return;
    const now = performance.now();
    const same = now - lastClick.t < 400
      && Math.abs(e.clientX - lastClick.x) < 5
      && Math.abs(e.clientY - lastClick.y) < 5;
    lastClick = { t: now, x: e.clientX, y: e.clientY, n: same ? lastClick.n + 1 : 1 };
    const clicks = Math.max(lastClick.n, e.detail || 0);

    const p = posFromEvent(e);
    if (clicks >= 3) {
      st.sel = { ax: 0, ay: p.y, hx: active.lines[p.y].length, hy: p.y };
    } else if (clicks === 2) {
      selectWordAt(p.x, p.y);
    } else {
      collapse(p.x, p.y);
    }
    focus();
    paintAll();
    e.preventDefault();

    const move = (ev) => {
      if (!active) return;
      const q = posFromEvent(ev);
      st.sel.hx = q.x; st.sel.hy = q.y;
      st.goalCol = null;
      paintAll();
    };
    // pointerup, pointercancel and lostpointercapture all end the selection drag
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('lostpointercapture', up);
    };
    on(window, 'pointermove', move);
    on(window, 'pointerup', up);
    on(window, 'pointercancel', up);
    on(window, 'lostpointercapture', up);
  });

  on(ta, 'focus', () => caretEl.classList.remove('off'));
  on(ta, 'blur', () => caretEl.classList.add('off'));

  /* ------------------------------------------------------------- input */

  on(ta, 'keydown', (e) => {
    if (e.isComposing) return;
    if (surface.offsetParent === null) return;   // editor hidden (settings/welcome)
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    // Ctrl/Cmd+Alt+Arrow = focus the neighbouring group (app.js): never a caret move. AltGr layouts report
    // ctrl+alt, so they keep moving the caret. No preventDefault: the event bubbles to the window handler.
    if (mod && e.altKey && !e.shiftKey && !e.getModifierState?.('AltGraph') && k.startsWith('Arrow')) return;
    let handled = true;

    // read-only buffer: motion / selection / copy still pass, everything that edits is dropped
    if (active?.readOnly &&
        ((mod && (k === 'z' || k === 'Z' || k === 'y' || k === 'Y' || k === 'x' || k === 'v')) ||
         (mod && (k === '/' || (e.shiftKey && (k === 'k' || k === 'K')))) ||
         (e.altKey && !mod && (k === 'ArrowUp' || k === 'ArrowDown')) ||
         k === 'Backspace' || k === 'Delete' || k === 'Enter' || k === 'Tab' ||
         (!mod && !e.altKey && k.length === 1))) {
      e.preventDefault();
      return;
    }

    // popup / snippet session keys first: Escape closes the popup before the find widget sees it
    if (acKey(e)) { e.preventDefault(); e.stopPropagation(); return; }

    if (findKey(e)) { /* find widget shortcut */ }
    else if (mod && e.shiftKey && (k === 'z' || k === 'Z')) { redo(); e.stopPropagation(); }   // redo wins over zen while editing
    else if (mod && !e.shiftKey && (k === 'z' || k === 'Z')) undo();
    else if (mod && (k === 'y' || k === 'Y')) redo();
    else if (mod && (k === 'a' || k === 'A')) selectAll();
    else if (mod && !e.altKey && k === '/') toggleComment();
    else if (mod && !e.altKey && e.shiftKey && (k === 'k' || k === 'K')) deleteLines();
    else if (mod && !e.altKey && (k === 'l' || k === 'L') && !e.shiftKey) selectLine();
    else if (mod && !e.altKey && k === 'Enter') insertLine(!e.shiftKey);
    else if (e.altKey && !mod && e.shiftKey && (k === 'ArrowUp' || k === 'ArrowDown')) duplicateLines(k === 'ArrowDown' ? 1 : -1);
    else if (e.altKey && !mod && !e.shiftKey && (k === 'ArrowUp' || k === 'ArrowDown')) moveLines(k === 'ArrowDown' ? 1 : -1);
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

    acPost(e);
    if (handled) e.preventDefault();
  });

  on(ta, 'copy', (e) => {
    const t = selText();
    if (!t) return;
    e.clipboardData.setData('text/plain', t);
    e.preventDefault();
  });
  on(ta, 'cut', (e) => {
    const t = selText();
    if (!t) return;
    e.clipboardData.setData('text/plain', t);
    e.preventDefault();
    acClose(); snipEnd();
    pushUndo();
    insertText('');
  });
  on(ta, 'paste', (e) => {
    const t = e.clipboardData.getData('text/plain');
    if (!t) return;
    e.preventDefault();
    acClose(); snipEnd();
    pushUndo();
    insertText(t.replace(/\r\n?/g, '\n'));
  });
  // index of the match that is exactly the current selection, else -1
  function fSelIdx() {
    if (!active) return -1;
    const [x0, y0, x1, y1] = ord();
    if (y0 !== y1) return -1;
    const i = fLower(y0, x0), m = F.matches[i];
    return m && m.y === y0 && m.x === x0 && m.x + m.len === x1 ? i : -1;
  }
  function fDisplayIdx() {
    const s = fSelIdx();
    if (s >= 0) return s;
    const [x0, y0] = ord();
    const i = fLower(y0, x0);
    return i < F.matches.length ? i : 0;
  }
  function fSetCount() {
    if (F.view !== view) return;   // the shared counter belongs to the focused group's view
    const n = F.matches.length;
    let t = '', none = false;
    if (F.error) { t = 'Invalid regex'; none = true; }
    else if (F.q) {
      if (!n) { t = 'No results'; none = true; }
      else t = `${fDisplayIdx() + 1} of ${F.capped ? `${FIND_CAP}+` : n}`;
    }
    fIn.classList.toggle('invalid', !!F.error);
    fIn.title = F.error || '';
    fCount.textContent = t;
    fCount.classList.toggle('none', none);
  }
  function fPaint() {
    findLayer.replaceChildren();
    if (!F.open || F.view !== view || !active || F.buf !== active || !F.matches.length) return;
    const sTop = surface.scrollTop, vh = surface.clientHeight;
    const y0 = Math.max(0, Math.floor((sTop - padTop) / lh) - 1);
    const y1 = Math.ceil((sTop + vh - padTop) / lh) + 1;
    const cur = fSelIdx();
    const frag = document.createDocumentFragment();
    for (let i = fLower(y0, 0); i < F.matches.length; i++) {
      const m = F.matches[i];
      if (m.y > y1) break;
      const r = document.createElement('div');
      r.className = i === cur ? 'find-rect cur' : 'find-rect';
      r.style.left = `${contentX + m.x * cw}px`;
      r.style.top = `${padTop + m.y * lh}px`;
      r.style.width = `${Math.max(m.len * cw, 2)}px`;
      r.style.height = `${lh}px`;
      frag.appendChild(r);
    }
    findLayer.appendChild(frag);
  }
  function fButtons() {
    if (F.view !== view) return;
    const ro = !!active?.readOnly;
    for (const b of fRepBtns) b.disabled = ro;
    fRepl.disabled = ro;
    fRepl.title = ro ? 'Read-only file' : '';
  }
  function fRecompute() {
    clearTimeout(F.timer); F.timer = 0;
    if (!F.open || !active || F.view !== view) return;
    const r = fFind(active.lines, F.q, fOpts(), FIND_CAP);
    F.matches = r.matches; F.capped = r.capped; F.error = r.error; F.buf = active;
    fSetCount(); fPaint(); fButtons();
  }
  // edits only re-count after a short pause so typing is never blocked
  function fSchedule() {
    if (!F.open || F.view !== view) return;
    clearTimeout(F.timer);
    F.timer = setTimeout(fRecompute, 100);
  }
  function findOnRender() {   // end of renderAll
    if (!F.open || F.view !== view) return;
    if (F.buf !== active) { F.matches = []; F.buf = active; fRecompute(); } else fSchedule();
  }
  function findOnPaint() {    // end of paintAll: caret moved → current match / counter
    if (!F.open || F.view !== view) return;
    fSetCount(); fPaint();
  }
  on(surface, 'scroll', () => {
    if (!F.open || F.view !== view || F.raf) return;
    F.raf = requestAnimationFrame(() => { F.raf = 0; fPaint(); });
  }, { passive: true });
  function fReveal(m) {
    const top = padTop + m.y * lh, sTop = surface.scrollTop, vh = surface.clientHeight;
    if (top < sTop + 40 || top + lh > sTop + vh) surface.scrollTop = Math.max(0, top - vh / 2 + lh);
    const xl = contentX + m.x * cw, xr = xl + m.len * cw;
    const sl = surface.scrollLeft, vw = surface.clientWidth;
    if (xl < sl + contentX) surface.scrollLeft = Math.max(0, xl - contentX - 8);
    else if (xr > sl + vw) surface.scrollLeft = xr - vw + 40;
    fPaint();
  }
  function fSelect(m) {
    st.sel = { ax: m.x, ay: m.y, hx: m.x + m.len, hy: m.y };
    st.goalCol = null;
    F.anchor = { x: m.x, y: m.y };
    paintAll(false);
    fReveal(m);
  }
  function fStep(dir) {
    if (!active) return;
    if (F.buf !== active || F.timer) fRecompute();
    const n = F.matches.length;
    if (!n) return;
    const s = fSelIdx();
    const [x0, y0] = ord();
    let i;
    if (dir > 0) { i = s >= 0 ? (s + 1) % n : fLower(y0, x0); if (i >= n) i = 0; }
    else { i = s >= 0 ? (s - 1 + n) % n : fLower(y0, x0) - 1; if (i < 0) i = n - 1; }
    fSelect(F.matches[i]);
  }
  // query / option change: recount, then jump to the first match from the anchor
  function fIncremental() {
    fRecompute();
    if (!F.matches.length) return;
    let i = fLower(F.anchor.y, F.anchor.x);
    if (i >= F.matches.length) i = 0;
    fSelect(F.matches[i]);
  }
  function fReplaceOne() {
    if (!active || active.readOnly) return;
    fRecompute();
    if (!F.matches.length) return;
    const s = fSelIdx();
    if (s < 0) { fStep(1); return; }
    const m = F.matches[s];
    const b = fBuild(F.q, fOpts());
    if (b.error) return;
    const line = active.lines[m.y];
    let rep = fRepl.value;
    if (F.regex) {
      for (const mm of fIter(b.re, line, F.word)) {
        if (mm.index === m.x) { rep = fExpand(rep, mm, line); break; }
      }
    }
    pushUndo();
    insertText(rep);
    if (m.len === 0) {   // step past an empty match so the next one is a different position
      const sl = st.sel, ll = active.lines[sl.hy].length;
      if (sl.hx < ll) collapse(sl.hx + 1, sl.hy);
      else if (sl.hy + 1 < active.lines.length) collapse(0, sl.hy + 1);
    }
    paintAll(false);
    fRecompute();
    fStep(1);
  }
  function fReplaceAll() {
    if (!active || active.readOnly || !F.q) return;
    const r = fReplaceLines(active.lines, F.q, fOpts(), fRepl.value);
    if (r.error || !r.count) return;
    pushUndo();                 // one snapshot → the whole replace is one undo step
    active.lines = r.lines;
    collapse(st.sel.hx, st.sel.hy);
    clampSel();
    afterEdit();
    fRecompute();
  }
  function fSeed(wasOpen) {
    const [x0, y0, x1, y1] = ord();
    let seed = '';
    if (y0 === y1 && x1 > x0) seed = active.lines[y0].slice(x0, x1);
    else if (!wasOpen) {
      const { x, y } = head(), line = active.lines[y];
      let a = x, b = x;
      while (a > 0 && IS_WORD(line[a - 1])) a--;
      while (b < line.length && IS_WORD(line[b])) b++;
      seed = line.slice(a, b);
    }
    if (seed) { F.q = F.regex ? fEscape(seed) : seed; fIn.value = F.q; }
    F.anchor = { x: x0, y: y0 };
  }
  function fOpen(rep) {
    if (!active || !fwEl || surface.offsetParent === null) return;
    const wasOpen = F.open;
    if (F.view && F.view !== view) { F.view.find.clearLayer(); clearTimeout(F.timer); F.timer = 0; }
    F.view = view;                                     // the widget follows the view it searches
    if (fwEl.parentNode !== host) host.appendChild(fwEl);
    F.open = true;
    fwEl.classList.add('open');
    if (rep) fSetReplace(true);
    fSeed(wasOpen);
    fRecompute();
    const target = rep && F.q ? fRepl : fIn;
    target.focus();
    target.select();
  }
  function fClose() {
    if (!F.open) return;
    F.open = false;
    clearTimeout(F.timer); F.timer = 0;
    fwEl.classList.remove('open');
    findLayer.replaceChildren();
    F.matches = [];
    focus();
  }
  // shortcuts while the editor textarea has focus; true = consumed
  function findKey(e) {
    if (!fwEl) return false;
    const mod = e.ctrlKey || e.metaKey, k = e.key;
    if (mod && !e.altKey && !e.shiftKey && (k === 'f' || k === 'F')) { fOpen(false); return true; }
    if (mod && !e.altKey && !e.shiftKey && (k === 'h' || k === 'H')) { fOpen(true); return true; }
    if (!mod && !e.altKey && k === 'F3') { if (F.open) fStep(e.shiftKey ? -1 : 1); else fOpen(false); return true; }
    if (!F.open) return false;
    if (k === 'Escape') { fClose(); return true; }
    return fAltToggle(e);
  }

  /* autocomplete (view part) ---------------------------------------------- */

  const acOps = {
    get view() { return view; }, ta,
    caretRect: () => caretEl.getBoundingClientRect(),
    surfRect: () => surface.getBoundingClientRect(),
    cw: () => cw,
  };
  const AC_NAV = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);

  // everything after the keystroke has been painted: flag + rAF + timeout, never work on the typing path
  function acSchedule(kind) {
    const buf = active;
    if (!buf || buf.readOnly || document.activeElement !== ta) return;
    const { x, y } = head();
    AC.job = { gen: ++AC.gen, run: acRun, view, buf, rev: buf.rev, x, y, kind };
    if (AC.pending) return;
    AC.pending = true;
    requestAnimationFrame(() => setTimeout(acTick, 0));
  }

  function acRun(job) {
    const buf = active;
    if (!buf || job.buf !== buf || buf.rev !== job.rev || document.activeElement !== ta) return;
    const { x, y } = head();
    const [x0, y0, x1, y1] = ord();
    if (x0 !== x1 || y0 !== y1 || x !== job.x || y !== job.y) return;
    if (buf.readOnly || buf.idx.skip) { acClose(); return; }
    try {
      const manual = job.kind === 'manual';
      const open = AC.open && AC.view === view;
      if (job.kind === 'refilter' && !open) return;
      const rules = Complete.wordRules(buf.lang);
      const pf = Complete.prefixAt(buf.lang, buf.lines[y], x);
      if (job.kind === 'type' && !open) {
        const c = clsAt(buf, y, x - 1);
        if (!AC.opts.auto || pf.prefix.length < 2 || !rules.start.test(pf.prefix[0]) || c === 'tk-com' || c === 'tk-str') return;
      }
      const items = Complete.query({
        buf, buffers: [...buffers.values()], y, x, query: pf.prefix, manual, opts: AC.opts, recent: AC.recent,
      });
      if (!items.length || (job.kind === 'refilter' && AC.auto && !pf.prefix.length)) { acClose(); return; }
      if (manual) AC.auto = false; else if (!open) AC.auto = true;
      AC.items = items; AC.sel = 0; AC.navigated = false;
      AC.start = pf.start; AC.x = x; AC.y = y;
      AC.accept = (i) => acAccept(AC.items[i]);
      acShow(acOps);
    } catch (err) {
      acClose();
      if (!AC.warned) { AC.warned = true; console.warn('autocomplete failed', err); }
    }
  }

  function acMove(k) {
    const n = AC.items.length;
    if (k === 'ArrowDown') acSetSel(AC.sel + 1);
    else if (k === 'ArrowUp') acSetSel(AC.sel - 1);
    else if (k === 'PageDown') acSetSel(Math.min(n - 1, AC.sel + 8));
    else if (k === 'PageUp') acSetSel(Math.max(0, AC.sel - 8));
    else if (k === 'Home') acSetSel(0);
    else acSetSel(n - 1);
  }

  // replace the typed prefix only (identifier chars right of the caret stay): one undo step
  function acAccept(item) {
    const buf = active;
    if (!item || !buf || buf.readOnly) { acClose(); return; }
    const { x, y } = head();
    const start = AC.start;
    acClose();
    const isSnip = item.kind === 'snippet';
    if (isSnip) snipEnd();
    else if (SNIP && !(SNIP.view === view && Complete.snipValid(SNIP, buf) && Complete.snipInPrimary(SNIP, y, start, x))) snipEnd();
    AC.recent = [item.label, ...AC.recent.filter((l) => l !== item.label)].slice(0, 50);
    pushUndo();
    st.sel = { ax: start, ay: y, hx: x, hy: y };
    st.goalCol = null;
    if (!isSnip) { insertText(item.label); return; }
    const ws = buf.lines[y].match(/^[ \t]*/)[0];
    const ex = Complete.expand(item.body, { indent: ws.slice(0, start), unit: buf.unit });
    insertText(ex.text);
    SNIP = Complete.snipStart(buf, { x: start, y }, ex, { view, rev: buf.rev });
    if (SNIP) {
      const s = Complete.snipSel(SNIP);
      st.sel = { ax: s.x, ay: s.y, hx: s.x + s.len, hy: s.y };
    } else {
      const z = ex.stops[ex.stops.length - 1].ranges[0];
      collapse((z.line === 0 ? start : 0) + z.col, y + z.line);
    }
    paintAll();
  }

  function snipGo(dir) {
    const r = dir > 0 ? Complete.snipNext(SNIP) : Complete.snipPrev(SNIP);
    if (!r) return false;
    active._coal = null;   // typing in the next stop starts a new undo group
    st.sel = { ax: r.sel.x, ay: r.sel.y, hx: r.sel.x + r.sel.len, hy: r.sel.y };
    st.goalCol = null;
    if (r.done) snipEnd();
    paintAll();
    return true;
  }

  function snipCheck() {
    if (!SNIP || SNIP.view !== view) return;
    if (!active || !Complete.snipValid(SNIP, active)) { snipEnd(); return; }
    const { x, y } = head();
    if (!Complete.snipHull(SNIP, y, x)) snipEnd();
  }

  // typing step inside a snippet session: keep mirrors in step (called from afterEdit before renderAll)
  function snipSync(buf) {
    if (SNIP.view !== view || SNIP.buf !== buf || SNIP.rev + 1 !== buf.rev) { snipEnd(); return; }
    const r = Complete.snipUpdate(SNIP, buf.lines, head());
    if (r.end) { snipEnd(); return; }
    for (const m of r.edits) buf.lines[m.y] = buf.lines[m.y].slice(0, m.x) + m.text + buf.lines[m.y].slice(m.x + m.len);
    if (r.caretDx) { st.sel.ax += r.caretDx; st.sel.hx += r.caretDx; }
    SNIP.rev = buf.rev;
  }

  // keys while a popup or a snippet session exists; true = consumed. Never consumes keys it has no state for.
  function acKey(e) {
    const buf = active;
    if (!buf || buf.readOnly) return false;
    const k = e.key;
    const mod = e.ctrlKey || e.metaKey;
    if (e.code === 'Space' && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) { acSchedule('manual'); return true; }
    if (AC.open && AC.view === view) {
      const plain = !mod && !e.altKey && !e.shiftKey;
      if (k === 'Escape') { acClose(); return true; }
      if (k === 'Tab' && plain) { acAccept(AC.items[AC.sel]); return true; }
      if (k === 'Enter' && plain) {
        const it = AC.items[AC.sel];
        const { x, y } = head();
        if (AC.auto && !AC.navigated && it && buf.lines[y].slice(AC.start, x) === it.label) { acClose(); return false; }
        acAccept(it);
        return true;
      }
      if (AC_NAV.has(k) && plain) { acMove(k); return true; }
      if (k === 'Tab' || k === 'Enter' || AC_NAV.has(k)) acClose();   // modified variants run the normal command
      return false;
    }
    if (SNIP && SNIP.view === view) {
      if (!Complete.snipValid(SNIP, buf)) { snipEnd(); return false; }
      if (k === 'Escape') { snipEnd(); return true; }
      if (k === 'Tab' && !mod && !e.altKey) {
        if (!e.shiftKey) { snipGo(1); return true; }
        if (snipGo(-1)) return true;
        snipEnd();   // no previous stop: fall through to outdent
      }
    }
    return false;
  }

  // after the normal key chain ran: decide what the key means for the popup (scheduling only)
  function acPost(e) {
    const buf = active;
    if (!buf) return;
    const k = e.key;
    if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta' || k === 'CapsLock' || k === 'AltGraph') return;
    const open = AC.open && AC.view === view;
    const mod = e.ctrlKey || e.metaKey || e.altKey;
    if (!mod && k.length === 1) {
      if (Complete.wordRules(buf.lang).part.test(k)) { if (open || AC.opts.auto) acSchedule('type'); }
      else acClose();
    } else if (k === 'Backspace' && !mod) {
      if (open) acSchedule('refilter');
    } else if (open) acClose();
    if (SNIP) snipCheck();
  }

  let acScrollRaf = 0;
  function acScroll() {
    if (AC.view !== view || acScrollRaf) return;
    acScrollRaf = requestAnimationFrame(() => {
      acScrollRaf = 0;
      if (AC.view !== view) return;
      const r = caretEl.getBoundingClientRect(), g = surface.getBoundingClientRect();
      if (r.bottom < g.top || r.top > g.bottom) acClose(); else acPlace();
    });
  }
  on(surface, 'scroll', acScroll, { passive: true });
  on(codeEl, 'pointerdown', () => { acClose(); snipCheck(); });
  on(ta, 'blur', () => {
    setTimeout(() => {
      if (document.activeElement === ta) return;
      if (AC.view === view) acClose();
      if (SNIP && SNIP.view === view) snipEnd();
    }, 0);
  });
  on(ta, 'compositionstart', () => acClose());
  const acRo = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (AC.view === view) acClose(); }) : null;
  acRo?.observe(surface);

  /* ------------------------------------------------------- view services */

  function paintStatus() {
    if (active && st && Engine.onSel) Engine.onSel({ line: st.sel.hy + 1, col: st.sel.hx + 1 });
  }

  function showNoticeBar() {
    const n = active && active.notice;
    if (n && st && !st.noticeOff) {
      noticeText.textContent = n.text || '';
      noticeEl.dataset.kind = n.kind === 'block' ? 'block' : 'warn';
      noticeEl.hidden = false;
    } else noticeEl.hidden = true;
  }
  on(noticeX, 'click', () => {
    if (st) st.noticeOff = true;
    noticeEl.hidden = true;
  });

  // stop showing the current buffer (switch / clear / destroy)
  function unshow() {
    if (!active) return;
    if (AC.view === view) acClose();
    if (SNIP && SNIP.view === view) snipEnd();
    st.scrollTop = surface.scrollTop;
    st.scrollLeft = surface.scrollLeft;
    active.shown = Math.max(0, active.shown - 1);
    if (active.shown < 2) { active.shadow = null; active.sigs = null; active.sigsRev = -1; }
    active = null; st = null;
  }

  function show(bufId, opts = {}) {
    const buf = buffers.get(bufId);
    if (!buf) return false;
    if (active !== buf) {
      unshow();
      active = buf;
      active.shown++;
      if (active.shown === 2) active.shadow = active.lines.slice();
      st = viewState(buf, id, opts.from);
    } else {
      st.scrollTop = surface.scrollTop;
      st.scrollLeft = surface.scrollLeft;
    }
    clampSel();
    renderAll();
    surface.scrollTop = st.scrollTop ?? surface.scrollTop;
    if (st.scrollLeft != null) surface.scrollLeft = st.scrollLeft;
    paintAll(false);
    showNoticeBar();
    return true;
  }

  function clear() {
    unshow();
    lineEls = [];
    sigs = null;
    stale = false;
    brkEls = [];
    codeEl.replaceChildren();
    noticeEl.hidden = true;
    surface.scrollTop = 0;
    if (F.view === view) { findLayer.replaceChildren(); F.buf = null; F.matches = []; }
  }

  function focus() {
    if (surface.offsetParent === null) return;
    ta.focus({ preventScroll: true });
  }

  function relayout() { if (AC.view === view) acClose(); measure(); paintAll(false); }

  on(surface, 'scroll', () => { if (reparenting) return; if (st) { st.scrollTop = surface.scrollTop; st.scrollLeft = surface.scrollLeft; } }, { passive: true });
  function restoreScroll() {
    if (!st) return;
    if (st.scrollTop != null && surface.scrollTop !== st.scrollTop) surface.scrollTop = st.scrollTop;
    if (st.scrollLeft != null && surface.scrollLeft !== st.scrollLeft) surface.scrollLeft = st.scrollLeft;
  }

  // visible surfaces only: hidden / collapsed views keep their saved offsets untouched
  function snapScroll() {
    if (!st || surface.offsetParent === null || surface.clientHeight === 0) return null;
    return { top: surface.scrollTop, left: surface.scrollLeft };
  }
  function applyScroll(sn) {
    if (!st || !sn) return;
    st.scrollTop = sn.top; st.scrollLeft = sn.left;
    if (surface.scrollTop !== sn.top) surface.scrollTop = sn.top;
    if (surface.scrollLeft !== sn.left) surface.scrollLeft = sn.left;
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

  // content changed through another view: repaint only the lines that differ
  function markStale() { stale = true; }
  function remap(ch) {
    if (!active || !st) return;
    st.sel = ViewSync.mapSel(st.sel, ch, active.lines);
    st.goalCol = null;
  }
  function flushSync() {
    if (!stale) return;
    stale = false;
    syncFromBuffer();
  }
  function syncFromBuffer() {
    const buf = active;
    if (!buf) return;
    const next = buf.shown > 1 ? ensureSigs(buf) : null;
    if (!next || !sigs || lineEls.length !== sigs.length) { renderAll(); paintAll(false); return; }
    const ch = ViewSync.diffRange(sigs, next);
    if (ch && Math.max(ch.prevEnd - ch.start, ch.nextEnd - ch.start) > 400) { renderAll(); paintAll(false); return; }
    if (ch) {
      let prevLevel = levelBefore(buf, ch.start);
      const fresh = [];
      for (let y = ch.start; y < ch.nextEnd; y++) {
        const b = buildLine(buf, y, prevLevel);
        prevLevel = b.lvl;
        fresh.push(b.el);
      }
      const anchor = lineEls[ch.prevEnd] || caretEl;
      for (let y = ch.start; y < ch.prevEnd; y++) lineEls[y].remove();
      for (const el of fresh) codeEl.insertBefore(el, anchor);
      lineEls.splice(ch.start, ch.prevEnd - ch.start, ...fresh);
      if (ch.nextEnd !== ch.prevEnd) {
        for (let y = ch.nextEnd; y < lineEls.length; y++) {
          const el = lineEls[y];
          el.dataset.ln = y + 1;
          el.firstChild.textContent = y + 1;
        }
      }
      sigs = next;
    }
    paintAll(false);
    if (F.view === view) fSchedule();
  }

  // language / name changed (rekey): rebuild this view's DOM from the buffer
  function refresh() {
    if (!active) return;
    renderAll();
    paintAll(false);
  }

  function destroy() {
    if (fwEl && fwEl.parentNode && host.contains(fwEl)) (document.getElementById('app') || document.body).appendChild(fwEl);
    acRo?.disconnect();
    ac.abort();                                  // every listener of this view
    if (F.view === view) {
      clearTimeout(F.timer); F.timer = 0;
      if (F.raf) cancelAnimationFrame(F.raf);
      F.raf = 0; F.view = null; F.buf = null; F.matches = [];
    }
    unshow();
    for (const b of buffers.values()) b.vs.delete(id);
    lineEls.length = 0;
    sigs = null;
    brkEls = [];
    codeEl.replaceChildren();
    surface.replaceChildren();
    surface.remove();
  }

  view = {
    id, host, surface, ta,
    get buf() { return active; },
    get state() { return st; },
    show, clear, focus, relayout, restoreScroll, snapScroll, applyScroll, run: runLineCmd, reveal, refresh, paintStatus,
    markStale, remap, flushSync, syncFromBuffer, destroy,
    find: {
      open: fOpen, close: fClose, step: fStep, incremental: fIncremental,
      replaceOne: fReplaceOne, replaceAll: fReplaceAll, recompute: fRecompute,
      clearLayer: () => findLayer.replaceChildren(),
    },
  };
  measure();
  return view;
  }   // makeView

  /* ============================================================== find (shared) == */

  /* ================================================================ find ==
     In-file Find / Replace. Search runs per line (no multi-line matches).
     The pure helpers between the find:pure markers have no DOM access and are
     unit-tested from /tmp; the rest wires the floating #find-widget, the
     highlight layer (.find-layer inside .code) and the shortcuts. */
  /* find:pure:start */
  function fEscape(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function fBuild(q, o) {
    try { return { re: new RegExp(o.regex ? q : fEscape(q), o.cs ? 'g' : 'gi') }; }
    catch (err) { return { error: String(err && err.message || err) }; }
  }
  const F_WORD = /[A-Za-z0-9_]/;
  // every match in one line as exec results; an empty match always advances
  // lastIndex so ^, x*, \b can never loop forever
  function* fIter(re, line, whole) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(line))) {
      const len = m[0].length;
      if (len === 0) { re.lastIndex = m.index + 1; if (whole) continue; }
      else if (whole) {
        const a = line[m.index - 1], b = line[m.index + len];
        if ((a && F_WORD.test(a)) || (b && F_WORD.test(b))) { re.lastIndex = m.index + 1; continue; }
      }
      yield m;
    }
  }
  function fFind(lines, q, o, cap) {
    if (!q) return { matches: [], capped: false, error: null };
    const b = fBuild(q, o);
    if (b.error) return { matches: [], capped: false, error: b.error };
    const out = [];
    let capped = false;
    outer: for (let y = 0; y < lines.length; y++) {
      for (const m of fIter(b.re, lines[y], o.word)) {
        if (out.length >= cap) { capped = true; break outer; }
        out.push({ y, x: m.index, len: m[0].length });
      }
    }
    return { matches: out, capped, error: null };
  }
  // JS-style replacement patterns: $$ $& $` $' $1..$99 $<name>
  function fExpand(repl, m, line) {
    let out = '';
    for (let i = 0; i < repl.length; i++) {
      const c = repl[i];
      if (c !== '$' || i === repl.length - 1) { out += c; continue; }
      const n = repl[i + 1];
      if (n === '$') { out += '$'; i++; }
      else if (n === '&') { out += m[0]; i++; }
      else if (n === '`') { out += line.slice(0, m.index); i++; }
      else if (n === "'") { out += line.slice(m.index + m[0].length); i++; }
      else if (n >= '0' && n <= '9') {
        const two = Number(repl.slice(i + 1, i + 3));
        const one = Number(n);
        if (/^\d\d$/.test(repl.slice(i + 1, i + 3)) && two >= 1 && two < m.length) { out += m[two] ?? ''; i += 2; }
        else if (one >= 1 && one < m.length) { out += m[one] ?? ''; i++; }
        else out += '$';
      } else if (n === '<' && m.groups) {
        const end = repl.indexOf('>', i + 2);
        const name = end > 0 ? repl.slice(i + 2, end) : null;
        if (name !== null && name in m.groups) { out += m.groups[name] ?? ''; i = end; } else out += '$';
      } else out += '$';
    }
    return out;
  }
  function fReplaceLine(re, line, o, repl) {
    let out = '', last = 0, n = 0;
    for (const m of fIter(re, line, o.word)) {
      out += line.slice(last, m.index) + (o.regex ? fExpand(repl, m, line) : repl);
      last = m.index + m[0].length;
      n++;
    }
    return n ? { text: out + line.slice(last), count: n } : { text: line, count: 0 };
  }
  function fReplaceLines(lines, q, o, repl) {
    const b = q ? fBuild(q, o) : { error: 'empty' };
    if (b.error) return { lines, count: 0, error: b.error };
    const next = lines.slice();
    let count = 0;
    for (let y = 0; y < next.length; y++) {
      const r = fReplaceLine(b.re, next[y], o, repl);
      if (r.count) { next[y] = r.text; count += r.count; }
    }
    return { lines: next, count, error: null };
  }
  /* find:pure:end */
  const FIND_CAP = 10000;
  const F = {
    open: false, rep: false, q: '', cs: false, word: false, regex: false,
    matches: [], capped: false, error: null, buf: null,
    timer: 0, raf: 0, anchor: { x: 0, y: 0 }, view: null,
  };
  const fwEl = document.getElementById('find-widget');
  const fIn = document.getElementById('fw-find');
  const fRepl = document.getElementById('fw-repl');
  const fCount = document.getElementById('fw-count');
  const fExpandBtn = document.getElementById('fw-expand');
  const fRepBtns = [document.getElementById('fw-rep-one'), document.getElementById('fw-rep-all')];
  const fOpts = () => ({ cs: F.cs, word: F.word, regex: F.regex });
  // first match at or after (y, x) in document order (matches are sorted)
  function fLower(y, x) {
    let lo = 0, hi = F.matches.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1, m = F.matches[mid];
      if (m.y < y || (m.y === y && m.x < x)) lo = mid + 1; else hi = mid;
    }
    return lo;
  }
  function fSetReplace(v) {
    F.rep = v;
    fwEl.classList.toggle('replace', v);
    fExpandBtn.setAttribute('aria-expanded', String(v));
  }
  function fSetOpt(name, v) {
    F[name] = v;
    const b = fwEl.querySelector(`[data-fw="${name}"]`);
    b.classList.toggle('on', v);
    b.setAttribute('aria-pressed', String(v));
  }
  // the widget acts on the view it is attached to (F.view = the focused group's view)
  const fv = () => F.view;
  function fToggle(name) { fSetOpt(name, !F[name]); if (F.open) fv()?.find.incremental(); }
  function fAltToggle(e) {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    const name = { KeyC: 'cs', KeyW: 'word', KeyR: 'regex' }[e.code];
    if (!name) return false;
    fToggle(name);
    return true;
  }
  // keys typed inside the widget inputs: handled here, never forwarded
  function fwKey(e, isRepl) {
    const mod = e.ctrlKey || e.metaKey, k = e.key;
    const eat = () => { e.preventDefault(); e.stopPropagation(); };
    if (k === 'Escape') { eat(); fv()?.find.close(); return; }
    if (k === 'Enter') {
      eat();
      if (mod && e.altKey) fv()?.find.replaceAll();
      else if (isRepl) fv()?.find.replaceOne();
      else fv()?.find.step(e.shiftKey ? -1 : 1);
      return;
    }
    if (k === 'F3') { eat(); fv()?.find.step(e.shiftKey ? -1 : 1); return; }
    if (fAltToggle(e)) { eat(); return; }
    if (mod && !e.altKey && !e.shiftKey && (k === 'f' || k === 'F')) { eat(); fIn.focus(); fIn.select(); return; }
    if (mod && !e.altKey && !e.shiftKey && (k === 'h' || k === 'H')) { eat(); fSetReplace(true); fRepl.focus(); fRepl.select(); return; }
    // native input undo/redo must not reach the app (Ctrl+Shift+Z = zen)
    if (mod && (k === 'z' || k === 'Z' || k === 'y' || k === 'Y')) e.stopPropagation();
  }
  if (fwEl) {
    fIn.addEventListener('input', () => { F.q = fIn.value; fv()?.find.incremental(); });
    fIn.addEventListener('keydown', (e) => fwKey(e, false));
    fRepl.addEventListener('keydown', (e) => fwKey(e, true));
    // buttons never steal focus from the input
    fwEl.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
    fwEl.querySelectorAll('[data-fw]').forEach((b) => b.addEventListener('click', () => fToggle(b.dataset.fw)));
    document.getElementById('fw-next').addEventListener('click', () => fv()?.find.step(1));
    document.getElementById('fw-prev').addEventListener('click', () => fv()?.find.step(-1));
    document.getElementById('fw-close').addEventListener('click', () => fv()?.find.close());
    fRepBtns[0].addEventListener('click', () => fv()?.find.replaceOne());
    fRepBtns[1].addEventListener('click', () => fv()?.find.replaceAll());
    fExpandBtn.addEventListener('click', () => { fSetReplace(!F.rep); (F.rep ? fRepl : fIn).focus(); });
  }
  const FindAPI = {
    open: (rep) => activeView?.find.open(rep), close: () => fv()?.find.close(),
    next: () => fv()?.find.step(1), prev: () => fv()?.find.step(-1),
    get isOpen() { return F.open; },
  };

  /* ------------------------------------------------------------- engine */

  function saveBuf(buf) {
    if (!buf || (TAURI && !buf.path)) return Promise.resolve();
    buf.dirty = false;
    Engine.onDirty?.(buf.id, false);
    if (!TAURI) return Promise.resolve();
    return invoke('write_file', { path: buf.path, contents: buf.lines.join('\n') })
      .catch((e) => { buf.dirty = true; Engine.onDirty?.(buf.id, true); throw e; });
  }

  // fire-and-forget callers: failure is already reflected by the restored dirty dot
  function save() { return saveBuf(activeView?.buf).catch(() => {}); }

  function saveAll() {
    const jobs = [];
    for (const buf of buffers.values()) {
      if (buf.dirty) jobs.push(saveBuf(buf));
    }
    return Promise.all(jobs).then(() => {});
  }

  // save dirty buffers at `path` or under it; rejects if any write fails
  function saveMany(path) {
    const jobs = [];
    for (const buf of buffers.values()) {
      if (buf.dirty && (buf.id === path || buf.id.startsWith(`${path}/`))) jobs.push(saveBuf(buf));
    }
    return Promise.all(jobs).then(() => {});
  }

  const viewsShowing = (buf) => [...views.values()].filter((v) => v.buf === buf);

  // move a buffer to a new id/path (rename, Save As); keeps lines/undo/dirty and every view's state
  function rekey(oldId, newId) {
    const buf = buffers.get(oldId);
    if (!buf || !newId || oldId === newId) return false;
    buffers.delete(oldId);
    buf.id = buf.path = newId;
    buf.name = newId.slice(newId.lastIndexOf('/') + 1);
    buf.lang = detectLang(newId);
    Complete.setLang(buf.idx, buf.lang);   // identifier rules are per language
    buf.unit = unitFor(buf.lang);
    buf.toksRev = -1;                 // the language may have changed
    buf.sigs = null; buf.sigsRev = -1;
    buffers.set(newId, buf);          // overwrites a stale buffer left by a closed tab
    for (const v of viewsShowing(buf)) v.refresh();
    return true;
  }

  // drop buffers at/under `path` without a dirty prompt; returns the removed ids
  function closeUnder(path) {
    const removed = [];
    for (const id of [...buffers.keys()]) {
      if (id === path || id.startsWith(`${path}/`)) {
        const buf = buffers.get(id);
        for (const v of viewsShowing(buf)) v.clear();
        buffers.delete(id);
        removed.push(id);
      }
    }
    return removed;
  }

  function reset() {
    buffers.clear();
    for (const v of views.values()) v.clear();
  }

  function relayout() { for (const v of views.values()) v.relayout(); }
  // snap = Map<viewId,{top,left}> from snapshotScroll(); no arg = re-apply every view's saved offsets
  function restoreScroll(snap) {
    if (!snap) { for (const v of views.values()) v.restoreScroll(); return; }
    for (const [id, sn] of snap) views.get(id)?.applyScroll(sn);
  }
  // scroll offsets of the visible views, taken BEFORE a DOM move (insertBefore detaches the subtree)
  function snapshotScroll() {
    const out = new Map();
    for (const [id, v] of views) { const sn = v.snapScroll(); if (sn) out.set(id, sn); }
    return out;
  }
  // returns a token; the matching restore (rAF) calls endReparent(token), which only clears for the latest token
  function beginReparent() { acClose(); reparenting = true; return ++reparentGen; }
  function endReparent(gen) { if (gen === reparentGen) reparenting = false; }
  function relayoutView(id) { views.get(id)?.relayout(); }

  function createView(id, host) {
    if (views.has(id) || !host) return false;
    const v = makeView(id, host);
    views.set(id, v);
    if (!activeView) setActiveView(id);
    return true;
  }

  function destroyView(id) {
    const v = views.get(id);
    if (!v) return false;
    views.delete(id);
    if (activeView === v) activeView = null;
    v.destroy();
    return true;
  }

  // buffer `bufId` into view `viewId`; opts.from = view to copy caret/scroll from
  function showIn(viewId, bufId, opts = {}) {
    const v = views.get(viewId);
    if (!v) { console.warn('showIn: no view', viewId); return false; }
    if (!buffers.has(bufId)) {
      if (!SAMPLES[bufId]) { console.warn('showIn: no buffer', bufId); return false; }
      buffers.set(bufId, makeBuffer(bufId, SAMPLES[bufId]));
    }
    return v.show(bufId, opts);
  }

  function clearView(viewId) { views.get(viewId)?.clear(); }

  // the focused group: the find widget moves into it and follows
  function setActiveView(id) {
    const v = views.get(id);
    if (!v) return false;
    if (activeView === v) {
      if (fwEl && fwEl.parentNode !== v.host) v.host.appendChild(fwEl);
      return true;
    }
    acClose(); snipEnd();
    activeView = v;
    if (fwEl && fwEl.parentNode !== v.host) v.host.appendChild(fwEl);
    if (F.open && F.view !== v) {
      const old = F.view;
      F.view = v;
      clearTimeout(F.timer); F.timer = 0;
      old?.find.clearLayer();
      v.find.recompute();
    }
    v.paintStatus();
    return true;
  }

  function closeIn(viewId, bufId) { buffers.get(bufId)?.vs.delete(viewId); }

  // forget a buffer nobody holds a tab for; refused while a view still shows it
  function release(id) {
    const buf = buffers.get(id);
    if (!buf || buf.shown > 0) return false;
    buffers.delete(id);
    return true;
  }

  function isDirty(id) {
    const b = buffers.get(id);
    return b ? !!b.dirty : !!SAMPLES[id]?.dirty;
  }

  const Engine = {
    createView, destroyView, showIn, clearView, setActiveView, closeIn, release, isDirty,
    show(id) { return activeView ? showIn(activeView.id, id) : false; },
    focus() { activeView?.focus(); },
    save, saveAll, reset, relayout, restoreScroll, snapshotScroll, beginReparent, endReparent, relayoutView,
    shownIn(viewId) { return views.get(viewId)?.buf?.id ?? null; },
    reveal(line, col) { activeView?.reveal(line, col); },
    run(name) { activeView?.run(name); },
    // { auto, snippets }: autocomplete switches (app.js owns persistence); any open popup closes
    setCompleteOptions(o) {
      if (o && typeof o.auto === 'boolean') AC.opts.auto = o.auto;
      if (o && typeof o.snippets === 'boolean') AC.opts.snippets = o.snippets;
      acClose();
    },
    find: FindAPI,
    rekey, closeUnder, saveMany, detectLang, langLabel,
    setPath(id, path) { return !!path && rekey(id, path); },   // untitled → real path
    dismissNotice() {},   // per-view since split editor: the bar closes itself
    // Tauri entry point — registers a real buffer. A buffer a view is showing is never replaced (returns false)
    open(id, name, lang, text, caret) {
      const cur = buffers.get(id);
      if (cur && cur.shown > 0) return false;
      const buf = makeBuffer(id, { name, lang, unit: unitFor(lang), text, caret });
      // the tab id doubles as the file path — except untitled buffers, which
      // only get a real path through Save As
      buf.path = id.startsWith('untitled:') ? null : id;
      buffers.set(id, buf);
      return true;
    },
    onSel: null,
    onDirty: null,
    get activeView() { return activeView?.id ?? null; },
    get activeId() { return activeView?.buf?.id ?? null; },
  };

  window.Engine = Engine;

  document.fonts?.ready.then(relayout);
})();
