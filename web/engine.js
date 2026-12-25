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

  const { Doc, Lexer, visibleRange, windowFor, docSize, gutterWidth, hit, revealScroll, selRects, planSplice } = RenderCore;   // render.js: every buf.lines mutation goes through Doc, tokens come from Lexer

  const PAIRS  = { '(': ')', '[': ']', '{': '}' };
  const CLOSER = { ')': '(', ']': '[', '}': '{' };
  const QUOTES = new Set(['"', "'", '`']);
  const IS_WORD = (c) => /[A-Za-z0-9_]/.test(c);

  // big-file guards: INDEX_SOFT/INDEX_HARD are the autocomplete index limits (mirror complete.js LIMITS);
  // past INDEX_HARD autocomplete is off (notice), past READONLY_LINES the buffer is read-only (chosen by tools bench, see TASKS.md 9)
  const INDEX_SOFT = 2000;
  const INDEX_HARD = 10000;
  const READONLY_LINES = 100000;
  const FIND_DEBOUNCE = 100, FIND_DEBOUNCE_BIG = 250;   // ms; the long one applies above INDEX_HARD lines
  const UNDO_BUDGET = 3000000;                          // total snapshot lines kept in one undo stack
  const CURSOR_LIMIT = 200;                             // maximum cursors in multi-cursor mode
  const PAD_TOP = 10, PAD_BOTTOM = 120;   // the old .code padding, now explicit geometry
  const NOTICE_H = 28;                    // height of the in-flow .ed-notice bar (components.css)
  const MAX_BRK_SCAN = 5000;              // lines scanned in each direction for the bracket match
  // scheduler flags of a view flush (OR-ed)
  const FL = {
    REBIND: 1, DECOR: 2, CARET: 4, SEL: 8, FIND: 16, REVEAL: 32, CENTER: 64, METRICS: 128,
    RESTORE: 256, RELAYOUT: 512, SCROLLTO: 1024, GUT: 2048,   // GUT only wakes the flush (not part of DECOR_ALL)
  };
  const DECOR_ALL = FL.DECOR | FL.CARET | FL.SEL | FL.FIND;
  // test hook (Engine.stats): counters + forced failure of the next bind() calls
  const STATS = {
    binds: 0, flushes: 0, flushErrors: 0, inject: 0,
    get nodes() { return activeView ? activeView.nodeCount() : 0; },
    verify(id) { const b = buffers.get(id ?? activeView?.buf?.id); return !!b && Doc.verify(b, true); },
    docLines(id) { const b = buffers.get(id ?? activeView?.buf?.id); return b ? b.lines.length : 0; },
    docText(id) { const b = buffers.get(id ?? activeView?.buf?.id); return b ? b.lines.slice() : []; },
    docLang(id) { const b = buffers.get(id ?? activeView?.buf?.id); return b?.lang || 'plain'; },
    seq(id) { const b = buffers.get(id ?? activeView?.buf?.id); return b ? b.doc.seq : 0; },
  };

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

  /* ------------------------------------------------------ language data */
  // scanners live in lang.js (window.Lang); this is the metadata the editor needs per language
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
  // line-comment syntax per language: [open] or [open, close]; absent = toggle is a no-op
  const COMMENTS = { rust: ['//'], toml: ['#'], markdown: ['<!--', '-->'], ...EXTRA_COMMENTS };
  Complete.setKeywords(Lang.KW);   // keyword lists shared with the scanners (the same Sets)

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

  // big-file guards (see INDEX_HARD / READONLY_LINES); also re-run when a buffer is reloaded from disk
  function applySizeGuards(buf) {
    const nl = buf.lines.length;
    buf.readOnly = false;
    buf.notice = null;
    if (nl > READONLY_LINES) {
      buf.readOnly = true;
      buf.notice = { text: 'Read-only — file exceeds ' + READONLY_LINES.toLocaleString('en-US') + ' lines', kind: 'block' };
    } else if (nl > INDEX_HARD) {
      buf.notice = { text: 'Autocomplete off — file exceeds ' + INDEX_HARD.toLocaleString('en-US') + ' lines', kind: 'warn' };
    }
  }
  /* ============================================================ git gutter ==
     Change markers vs the HEAD baseline. The baseline text comes from app.js (Engine.gutter.setBase); the hunk
     model lives per buffer (buf.gut) and follows edits through Doc.since (gutSync, called from the flush, never
     from the keydown path). A debounced full diff (150 ms) replaces the provisional mapping. Rows get their marker
     as data-g / data-gd on the pooled .line node, written by one pass at the end of the flush (paintGut). */
  const LineDiff = window.LineDiff;
  const GUT_DEBOUNCE = 150;
  const GUT_MAX_LINES = INDEX_HARD;        // above this the gutter is off (no baseline fetch, no markers)
  const GUT = { on: true, canAsk: false, epoch: 0, reqCounter: 0, queue: [], queued: false };
  const NO_HUNKS = Object.freeze([]);
  const ABS_PATH = /^(\/|[A-Za-z]:[\\/])/;

  function newGut() {
    return {
      state: 'unknown',   // unknown | ok (HEAD blob) | added (file not in HEAD) | none (no gutter)
      base: null, baseText: null, hunks: [], seq: 0, ver: 0,
      timer: 0, due: 0, fire: 0, need: false, epoch: -1, asked: false, tried: false, big: false,
      reqSeq: 0, approx: false, lastMs: 0, dead: false,
    };
  }
  // one predicate for "may this buffer ask git for a baseline" (model only: no layout, no git)
  function gutEligible(buf) {
    const located = buf.path ? ABS_PATH.test(buf.path) : !TAURI && !!SAMPLES[buf.id];   // browser preview: the mock sample tabs
    return GUT.canAsk && located && !buf.readOnly && buf.lines.length <= GUT_MAX_LINES;
  }
  function gutNotify(buf, except) {
    for (const v of views.values()) if (v !== except && v.buf === buf) v.gutChanged();
  }
  function gutKill(g) {
    g.dead = true;
    g.hunks = [];
    g.ver++;
    if (!gutKill.warned) { gutKill.warned = true; console.warn('git gutter disabled for a buffer after an error'); }
  }
  function gutArm(buf, ms) {
    const g = buf.gut, now = performance.now();
    g.due = now + ms;
    if (g.timer && g.fire <= g.due) return;   // the pending timer fires early enough; it re-arms itself if still early
    clearTimeout(g.timer);
    g.fire = g.due;
    g.timer = setTimeout(() => gutTick(buf), ms);
  }
  function gutTick(buf) {
    const g = buf.gut;
    g.timer = 0;
    if (buffers.get(buf.id) !== buf) return;
    const now = performance.now();
    if (now < g.due) { g.fire = g.due; g.timer = setTimeout(() => gutTick(buf), g.due - now); return; }
    gutRun(buf);
  }
  function gutDispose(buf) {
    clearTimeout(buf.gut.timer);
    buf.gut.timer = 0;
  }
  // a baseline request goes out at most once per generation (asked) and per activation (tried)
  function needSoon(buf, why) {
    const g = buf.gut;
    if (!gutEligible(buf) || g.asked || g.tried) return;
    g.asked = g.tried = true;
    GUT.queue.push({ id: buf.id, entries: why === 'unknown' });
    if (!GUT.queued) {
      GUT.queued = true;
      queueMicrotask(() => {
        GUT.queued = false;
        const q = GUT.queue.splice(0);
        if (!q.length) return;
        const ids = [...new Set(q.map((x) => x.id))];
        const entries = q.some((x) => x.entries);
        if (!Engine.onGutterNeed) { Engine.gutter.clearAsked(ids); return; }
        try {
          Promise.resolve(Engine.onGutterNeed(ids, entries)).catch(() => Engine.gutter.clearAsked(ids));
        } catch { Engine.gutter.clearAsked(ids); }
      });
    }
  }
  // maps pending Doc records onto the hunks (provisional) or hands over to a full diff; idempotent
  function gutSync(buf, from) {
    const g = buf.gut, doc = buf.doc;
    if (!GUT.on || g.dead) { g.seq = doc.seq; return; }
    try {
      if (buf.lines.length > GUT_MAX_LINES) {   // no provisional markers above the limit, not even for a moment
        g.big = true;
        if (g.hunks.length) { g.hunks = []; g.ver++; if (buf.shown > 1) gutNotify(buf, from); }
        g.seq = doc.seq;
        return;
      }
      if (g.big) {                                // back under the limit: one fresh attempt
        g.big = false; g.tried = false;
        g.hunks = []; g.ver++; g.need = true;
        if (g.state === 'ok' || g.state === 'added') { g.seq = doc.seq; gutArm(buf, 0); return; }
      }
      if (g.state === 'unknown') {
        if (buf.shown && !g.asked && !g.tried && gutEligible(buf)) needSoon(buf, 'unknown');
        g.seq = doc.seq;
        return;
      }
      if (g.state === 'none') { g.seq = doc.seq; return; }
      if (g.seq === doc.seq) return;
      const recs = Doc.since(buf, g.seq);
      if (recs === null) { g.hunks = []; g.ver++; gutArm(buf, 0); }
      else { g.hunks = LineDiff.mapRecords(g.hunks, recs); g.ver++; gutArm(buf, GUT_DEBOUNCE); }
      g.seq = doc.seq;
      if (buf.shown > 1) gutNotify(buf, from);
    } catch (err) { console.warn('gutSync', err); gutKill(g); g.seq = doc.seq; }
  }
  // the debounced exact diff against the baseline (always the CURRENT baseline, whatever order reload/setBase came in)
  function gutRun(buf) {
    const g = buf.gut;
    if (!GUT.on || g.dead || (g.state !== 'ok' && g.state !== 'added')) return;
    if (!buf.shown) { g.need = true; return; }
    g.need = false;
    if (buf.lines.length > GUT_MAX_LINES) { gutSync(buf); return; }
    if (g.big) { g.big = false; g.tried = false; }
    let hunks = NO_HUNKS, approx = false;
    const t0 = performance.now();
    try {
      if (!(g.state === 'added' && buf.lines.length === 1 && buf.lines[0] === '')) {   // a new empty file has no marker
        const r = LineDiff.diff(g.base, buf.lines);
        hunks = r.hunks; approx = r.approx;
      }
    } catch (err) { console.warn('gutRun', err); gutKill(g); gutNotify(buf, null); return; }
    g.lastMs = performance.now() - t0;
    g.approx = approx;
    const changed = !LineDiff.same(g.hunks, hunks);
    g.hunks = hunks === NO_HUNKS ? [] : hunks;
    g.seq = buf.doc.seq;
    if (changed) { g.ver++; gutNotify(buf, null); }
  }
  function gutReset(buf) {   // rekey: the baseline belonged to the old path
    const g = buf.gut;
    gutDispose(buf);
    Object.assign(g, { state: 'unknown', base: null, baseText: null, hunks: [], epoch: -1, need: false, asked: false, tried: false, big: false, dead: false, approx: false });
    g.ver++;
    g.seq = buf.doc.seq;
    if (buf.shown) { gutNotify(buf, null); needSoon(buf, 'unknown'); }
  }
  function gutOnShow(buf) {   // a view started showing this buffer
    const g = buf.gut;
    if (g.need) gutArm(buf, 0);
    if (!gutEligible(buf)) return;
    g.tried = false;
    if (g.state === 'unknown') needSoon(buf, 'unknown');
    else if (g.epoch !== GUT.epoch) needSoon(buf, 'stale');
  }

  const gutter = {
    // baseline for one buffer; req = { seq, epoch } from begin() (omitted by tests)
    setBase(id, payload, req) {
      const buf = buffers.get(id);
      if (!buf || !payload) return false;
      const g = buf.gut;
      let state = payload.state, text = typeof payload.text === 'string' ? payload.text : '';
      if (state !== 'ok' && state !== 'added' && state !== 'none') return false;
      if (req && req.seq !== g.reqSeq) return false;   // an older answer for the same buffer
      g.asked = false; g.tried = false;
      g.epoch = req ? req.epoch : GUT.epoch;
      let base = null;
      if (state === 'ok') {
        base = text.split('\n');
        if (base.length > GUT_MAX_LINES) { state = 'none'; base = null; }   // too big: never cut into a partial diff
      } else if (state === 'added') base = [];
      if (state !== 'ok') text = '';
      if (state === g.state && text === g.baseText) {
        if (g.need) gutArm(buf, 0);
        return false;
      }
      g.state = state; g.base = base; g.baseText = text; g.dead = false;
      if (state === 'none') {
        if (g.hunks.length) { g.hunks = []; g.ver++; gutNotify(buf, null); }
        g.seq = buf.doc.seq;
      } else gutArm(buf, 0);
      return true;
    },
    setEnabled(on) {
      GUT.on = !!on;
      for (const buf of buffers.values()) {
        const g = buf.gut;
        gutDispose(buf);
        if (g.hunks.length) { g.hunks = []; g.ver++; }
        g.seq = buf.doc.seq;
        if (GUT.on && (g.state === 'ok' || g.state === 'added')) { g.need = true; gutArm(buf, 0); }
        gutNotify(buf, null);
      }
    },
    invalidate() { GUT.epoch++; },
    begin(ids) {
      return ids.map((id) => {
        const buf = buffers.get(id);
        if (buf) buf.gut.reqSeq = ++GUT.reqCounter;
        return { seq: buf ? buf.gut.reqSeq : -1, epoch: GUT.epoch };
      });
    },
    setCanAsk(v) { GUT.canAsk = !!v; },
    clearAsked(ids) { for (const id of ids) { const b = buffers.get(id); if (b) b.gut.asked = false; } },   // tried stays: no retry from the flush
    wanted() { return [...buffers.values()].filter((b) => b.shown > 0 && gutEligible(b)).map((b) => b.id); },
    debug(id) {
      const b = buffers.get(id ?? activeView?.buf?.id);
      if (!b) return null;
      const g = b.gut;
      return {
        state: g.state, hunks: g.hunks.map((h) => ({ s: h.s, n: h.n, d: h.d })), ver: g.ver, seq: g.seq, docSeq: b.doc.seq,
        pending: !!g.timer, need: g.need, epoch: g.epoch, lastMs: g.lastMs, approx: g.approx, dead: g.dead,
        asked: g.asked, tried: g.tried, big: g.big, baseLines: g.base ? g.base.length : -1,
      };
    },
    get epoch() { return GUT.epoch; },
    get enabled() { return GUT.on; },
  };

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
      rev: 0,                     // content revision
      vs: new Map(),              // viewId → { sel, goalCol, scrollTop, scrollLeft, noticeOff, seen, mapped }
      shown: 0,                   // views whose current buffer is this one
      bg: 0,                      // background lexing timer
      _coal: null, _coalAt: 0,
    };
    applySizeGuards(buf);
    Doc.init(buf);                         // change log + max line length; also guarantees at least one line
    buf.gut = newGut();                    // git gutter model (see /* git gutter */)
    buf.lex = Lexer.create(Lang.def(buf.lang), buf.lines.length);   // incremental per-line tokenizer state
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

  // Clamp all cursors to buffer bounds
  function clampCursors(st, lines) {
    const last = lines.length - 1;
    for (const c of st.cursors) {
      c.ay = Math.min(Math.max(0, c.ay), last);
      c.hy = Math.min(Math.max(0, c.hy), last);
      c.ax = Math.min(Math.max(0, c.ax), lines[c.ay].length);
      c.hx = Math.min(Math.max(0, c.hx), lines[c.hy].length);
    }
  }

  // per (view, buffer) state; a view opened from another view starts at that view's caret/scroll
  function viewState(buf, vid, from) {
    let s = buf.vs.get(vid);
    if (!s) {
      const src = from ? buf.vs.get(from) : null;
      const sel = { ...(src ? src.sel : buf.sel0) };
      s = {
        sel, goalCol: null,
        cursors: [sel],  // multi-cursor array, primary (last) is aliased by sel
        columnMode: null,       // { anchorX, anchorY, goalX } when in column selection mode
        scrollTop: src ? src.scrollTop : null, scrollLeft: src ? src.scrollLeft : null, noticeOff: false,
        seen: -1,                                       // last Doc seq this view rendered (forces a rebind)
        mapped: src ? src.mapped : buf.doc.seq,         // last Doc seq its selection was remapped through
      };
      buf.vs.set(vid, s);
    }
    if (s.mapped !== buf.doc.seq) {   // edits made through other views while this one showed another buffer
      const recs = Doc.since(buf, s.mapped);
      if (recs && recs.length) {
        // Remap all cursors through Doc records; keep sel aliased to primary
        s.cursors = s.cursors.map(c => ViewSync.mapSelRecs(c, recs, buf.lines));
        if (!s.cursors.length) s.cursors = [ViewSync.mapSelRecs(s.sel, recs, buf.lines)];
        s.sel = s.cursors[s.cursors.length - 1];
        s.goalCol = null;
      }
      s.mapped = buf.doc.seq;
    }
    clampSelObj(s.sel, buf.lines);
    clampCursors(s, buf.lines);
    return s;
  }

  // indent level the line before `y` leaves for blank lines (bounded look-up)
  function levelBefore(buf, y) {
    for (let i = y - 1, k = 0; i >= 0 && k < 1000; i--, k++) {
      const l = buf.lines[i];
      if (l.trim()) return Math.floor((l.match(/^[ \t]*/) || [''])[0].length / buf.unit);
    }
    return 0;
  }

  // background lexing of one buffer: 5 ms slices, only while a view shows it; `want` = every view's window
  function bgSchedule(buf) {
    if (buf.bg || !buf.shown || buf.lex.resume >= buf.lines.length) return;
    buf.bg = setTimeout(() => bgRun(buf), 0);
  }
  function bgRun(buf) {
    buf.bg = 0;
    if (!buf.shown || !Doc.verify(buf)) return;
    const vs = viewsShowing(buf).filter((v) => v.visible);
    const want = vs.map((v) => v.winRange());
    const r = Lexer.advance(buf.lex, buf.lines, { budgetMs: 5, now: () => performance.now(), want });
    if (r.changed) for (const v of vs) v.lexChanged(r.changed);
    bgSchedule(buf);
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
    if (y > buf.lex.resume) return '';   // tokens not exact yet
    const toks = Lexer.line(buf.lex, buf.lines, y);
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
    let view = null;

  /* ----------------------------------------------------------------- dom */

  const codeEl = document.createElement('div');
  codeEl.className = 'code';
  const vp = document.createElement('div');          // the window of rendered lines (absolute, in flow inside)
  vp.className = 'vp';
  const brkLayer = document.createElement('div');
  brkLayer.className = 'brk-layer';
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

  // stacking (components.css): .vp 0, find 1, bracket 1, selection 2, caret 3
  codeEl.append(vp, findLayer, brkLayer, selLayer, caretEl);
  surface.append(noticeEl, codeEl, ta, probe);
  host.appendChild(surface);

  /* ------------------------------------------------------------- metrics */

  // cache of everything geometry needs; written by the scroll listener, the ResizeObserver, measure() and flush
  // (never read from the DOM on the keystroke path). lh is an integer so that y * lh is exact.
  const M = {
    visible: false, dirty: true, sTop: 0, sLeft: 0, vw: 0, vh: 0, codeTop: 0,
    lh: 22, cw: 8, fs: 13.5, gw: 44, padTop: PAD_TOP,
  };
  const last = { n: -1, gw: -1, w: -1, h: -1, vpTop: -1, caretH: -1 };   // last written sizes

  // font metrics: layout reads, only from show(), relayout() and the flush read phase
  function measure() {
    probe.textContent = '0'.repeat(64);
    const r = probe.getBoundingClientRect();
    const f = parseFloat(getComputedStyle(codeEl).fontSize);
    let ok = true;
    if (r.width > 0) M.cw = r.width / 64; else ok = false;
    if (f > 0) M.fs = f; else ok = false;
    M.lh = Math.max(1, Math.round(M.fs * 1.65));
    M.dirty = !ok;   // hidden / font not ready: measure again in the next visible flush
    codeEl.style.setProperty('--lh', M.lh + 'px');
  }

  /* ------------------------------------------------------ window of lines */

  let nodes = [];              // nodes[i] shows line first + i
  let first = 0;
  const pool = [];             // recycled line nodes
  let curEl = null;            // node carrying .cur
  let lexDirty = [];           // lexer `changed` ranges to patch in the next flush
  let scrollReq = null;        // pending Engine.scrollToLine target

  function mkNode() {
    const el = document.createElement('div');
    el.className = 'line';
    const ln = document.createElement('span');
    ln.className = 'ln';
    const t = document.createTextNode('');
    ln.appendChild(t);
    const lc = document.createElement('span');
    lc.className = 'lc ind0';
    el.append(ln, lc);
    el._ln = t; el._lc = lc; el._y = -1; el._tk = null; el._lvl = 0; el._g = 0;   // _g = gutter marker bits on this node
    return el;
  }
  const takeNode = () => pool.pop() || mkNode();
  // marker bits (LineDiff.MARK) -> data-g (a/m) and data-gd (u/b) on the row
  function writeMark(el, code) {
    const ds = el.dataset, a = code & 3, d = code & 12;
    if (a === 1) ds.g = 'a'; else if (a === 2) ds.g = 'm'; else delete ds.g;
    if (d & 4) ds.gd = 'u'; else if (d & 8) ds.gd = 'b'; else delete ds.gd;
    el._g = code;
  }
  function giveNode(el) {
    el.remove();
    if (el._g) writeMark(el, 0);
    if (el === curEl) { el.classList.remove('cur'); curEl = null; }
    el._y = -1; el._tk = null;
    if (pool.length < 600) pool.push(el);
  }

  function setLvl(el, lvl) {
    el._lvl = lvl;
    el._lc.className = 'lc ind' + Math.min(lvl, 5);
  }
  function levelAt(buf, y) {
    const l = buf.lines[y];
    if (l.trim()) return Math.floor((l.match(/^[ \t]*/) || [''])[0].length / buf.unit);
    const p = nodes[y - 1 - first];
    return p && p._y === y - 1 ? p._lvl : levelBefore(buf, y);
  }
  // tokens → spans, reusing the child spans (only changed class/text is written)
  function reconcile(lc, toks) {
    const ch = lc.children;
    let i = 0;
    for (; i < toks.length; i++) {
      let sp = ch[i];
      if (!sp) { sp = document.createElement('span'); lc.appendChild(sp); }
      const c = toks[i].cls || '';
      if (sp.className !== c) sp.className = c;
      if (sp.textContent !== toks[i].text) sp.textContent = toks[i].text;
    }
    while (lc.children.length > i) lc.lastChild.remove();
  }
  // show line y in node el (cheap when nothing differs)
  function bind(el, y) {
    if (STATS.inject > 0) { STATS.inject--; throw new Error('injected bind failure'); }
    STATS.binds++;
    const buf = active;
    if (el._y !== y) { el._y = y; el._ln.nodeValue = y + 1; el.dataset.ln = y + 1; }
    const toks = Lexer.line(buf.lex, buf.lines, y);
    if (el._tk !== toks) { el._tk = toks; reconcile(el._lc, toks); }
    const lvl = levelAt(buf, y);
    if (el._lvl !== lvl) setLvl(el, lvl);
  }

  // make the node list cover [nf, nf + nl): drop nodes at the ends into the pool, take for the other end
  function setWindow(nf, nl) {
    const cnt = nodes.length;
    const plan = planSplice(first, cnt, nf, nl);
    const fresh = (k) => { const a = []; for (let i = 0; i < k; i++) a.push(takeNode()); return a; };
    if (cnt && plan.dropHead === cnt && plan.addHead === 0) {   // no overlap: keep the nodes, rebind in place
      if (nl < cnt) for (const el of nodes.splice(nl)) giveNode(el);
      else if (nl > cnt) { const a = fresh(nl - cnt); vp.append(...a); nodes.push(...a); }
    } else {
      if (plan.dropHead) for (const el of nodes.splice(0, plan.dropHead)) giveNode(el);
      if (plan.dropTail) for (const el of nodes.splice(nodes.length - plan.dropTail, plan.dropTail)) giveNode(el);
      if (plan.addHead) {
        const a = fresh(plan.addHead);
        vp.insertBefore(frag(a), vp.firstChild);
        nodes.unshift(...a);
      }
      if (plan.addTail) { const a = fresh(plan.addTail); vp.append(...a); nodes.push(...a); }
    }
    first = nf;
    const top = M.padTop + first * M.lh;
    if (last.vpTop !== top) { vp.style.top = top + 'px'; last.vpTop = top; }
  }
  function frag(list) {
    const f = document.createDocumentFragment();
    for (const el of list) f.appendChild(el);
    return f;
  }
  // a record with a line-count change fully inside the window: swap its nodes (the lines below keep theirs and are
  // only renumbered by the bind pass). false = not applicable, caller rebinds the window
  function applySplice(r) {
    const len = nodes.length, delta = r.added - r.removed;
    if (r.start + r.removed <= first) { first += delta; return true; }   // above: the window follows its lines
    if (r.start >= first + len) return true;                              // below: untouched
    if (Math.max(r.added, r.removed) > 200 || r.start < first || r.start + r.removed > first + len) return false;
    const i = r.start - first;
    for (const el of nodes.splice(i, r.removed)) giveNode(el);
    const a = [];
    for (let k = 0; k < r.added; k++) a.push(takeNode());
    const ref = nodes[i] || null;
    nodes.splice(i, 0, ...a);
    vp.insertBefore(frag(a), ref);
    return true;
  }
  function dropWindow() {
    for (const el of nodes) giveNode(el);
    nodes = [];
    first = 0;
    last.vpTop = -1;
    curEl = null;
    clearFind(); clearBrk(); clearSel();
  }

  // git gutter pass: marker bits for the window rows from the buffer's hunk model, written to nodes whose bits differ
  let gOut = new Uint8Array(256);
  function paintGut(buf) {
    const len = nodes.length;
    if (!len) return;
    const g = buf.gut;
    try {
      if (gOut.length < len) gOut = new Uint8Array(len * 2);
      LineDiff.marks(GUT.on ? g.hunks : NO_HUNKS, first, first + len, buf.lines.length, gOut);
      for (let i = 0; i < len; i++) {
        const el = nodes[i], code = gOut[i];
        if (el._g !== code) writeMark(el, code);
      }
    } catch (err) {
      console.warn('paintGut', err);
      gutKill(g);
    }
  }

  /* ----------------------------------------------------------- scheduling */

  let flags = 0, raf = 0, errs = 0, errLogged = false, dead = false;

  function schedule(fl) {
    flags |= fl;
    if (raf || dead || !M.visible) return;   // hidden views keep their flags; the ResizeObserver wakes them
    raf = requestAnimationFrame(() => { raf = 0; runFlush(); });
  }
  function flushNow() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    runFlush();
  }
  function flushPending() { if (raf) flushNow(); }   // callers about to read geometry (autocomplete placement)

  function runFlush() {
    const f = flags;
    flags = 0;
    STATS.flushes++;
    try {
      flushBody(f);
      errs = 0;
    } catch (err) {
      STATS.flushErrors++;
      errs++;
      if (!errLogged) { errLogged = true; console.error('flush', err); }
      flags |= f | FL.REBIND | DECOR_ALL | FL.METRICS;
      if (errs >= 2) dropWindow();   // failed twice in a row: stop retrying until the next user-visible event
      else schedule(0);
    }
  }

  const inRanges = (rs, y) => { for (let i = 0; i < rs.length; i++) if (y >= rs[i][0] && y < rs[i][1]) return true; return false; };

  function flushBody(f) {
    const buf = active;
    if (!buf || !st) return;
    if (!M.visible) { flags |= f | FL.REBIND; return; }
    const lx = buf.lex;
    let scrollWrite = false;

    // 1. read phase (layout reads only when something asked for them)
    if (f & FL.RESTORE) {
      M.sTop = Number.isFinite(st.scrollTop) ? st.scrollTop : 0;
      M.sLeft = Number.isFinite(st.scrollLeft) ? st.scrollLeft : 0;
      scrollWrite = true;
    }
    if (M.dirty || (f & FL.RELAYOUT)) {
      const oldLh = M.lh, anchor = Math.round((M.sTop - M.codeTop - M.padTop) / oldLh);
      measure();
      if (M.lh !== oldLh) {   // font size changed: keep the top line
        M.sTop = Math.max(0, M.codeTop + M.padTop + anchor * M.lh);
        scrollWrite = true;
      }
      f |= DECOR_ALL;
    }
    if (f & (FL.METRICS | FL.RESTORE | FL.RELAYOUT) || !M.vh) { M.vw = surface.clientWidth; M.vh = surface.clientHeight; }
    if (!M.vw || !M.vh) { M.visible = false; flags |= f | FL.REBIND; return; }
    M.codeTop = noticeEl.hidden ? 0 : NOTICE_H;

    // 2. the document
    if (!Doc.verify(buf)) { Doc.resync(buf); f |= FL.REBIND; }
    const doc = buf.doc, n = buf.lines.length;

    // 3. what changed since this view last rendered
    let all = !!(f & FL.REBIND) || st.seen < 0;
    let recs = null;
    if (!all) { recs = Doc.since(buf, st.seen); if (recs === null) all = true; }
    st.seen = doc.seq;
    gutSync(buf, view);   // every state: size limit, first baseline request, hunk mapping (model only)
    const dirty = [], fix = [];
    let splice = null;
    if (!all && recs.length) {
      let count = false;
      for (const r of recs) if (r.added !== r.removed) count = true;
      if (!count) for (const r of recs) { dirty.push([r.start, r.start + r.added]); fix.push(r.start + r.added); }
      else if (recs.length === 1) splice = recs[0];
      else all = true;
    }
    if (lexDirty.length) {
      if (splice) { splice = null; all = true; }
      if (!all) for (const r of lexDirty) { dirty.push([r.a, r.b]); fix.push(r.b); }
      lexDirty = [];
    }

    // 4. sizes (before any scroll write, so the browser never clamps to the old height)
    const lh = M.lh, padTop = M.padTop;
    const gw = gutterWidth(n, M.cw);
    if (gw !== M.gw) { M.gw = gw; f |= DECOR_ALL; }
    if (last.gw !== gw) { codeEl.style.setProperty('--gw', gw + 'px'); last.gw = gw; }
    const size = docSize({ n, lh, cw: M.cw, maxLen: Doc.maxCols(buf), gw, vw: M.vw, tw: M.fs * 2.4, padTop, padBottom: PAD_BOTTOM });
    const w = Math.ceil(size.w);
    if (last.h !== size.h) { codeEl.style.height = size.h + 'px'; last.h = size.h; }
    if (last.w !== w) { codeEl.style.width = w + 'px'; last.w = w; }
    const maxTop = Math.max(0, M.codeTop + size.h - M.vh);
    if (M.sTop > maxTop) { M.sTop = maxTop; scrollWrite = true; }   // bulk delete: the document got shorter

    // 5. reveal / scrollToLine targets (from the cached metrics)
    const h = head();
    if (f & FL.REVEAL) {
      const r = revealScroll({
        line: h.y, col: h.x, sTop: M.sTop, sLeft: M.sLeft, vw: M.vw, vh: M.vh, codeTop: M.codeTop, padTop, lh, cw: M.cw, gw,
        mode: f & FL.CENTER ? 'center' : 'nearest',
      });
      if (r.top !== null) { const t = Math.min(maxTop, Math.max(0, r.top)); if (t !== M.sTop) { M.sTop = t; scrollWrite = true; } }
      if (r.left !== null) { const l = Math.max(0, r.left); if (l !== M.sLeft) { M.sLeft = l; scrollWrite = true; } }
    }
    if ((f & FL.SCROLLTO) && scrollReq) {
      const { line, align } = scrollReq;
      scrollReq = null;
      const yTop = M.codeTop + padTop + Math.min(line, n - 1) * lh;
      let t = null;
      if (align === 'start') t = yTop;
      else if (align === 'nearest') { if (yTop < M.sTop) t = yTop - padTop; else if (yTop + lh > M.sTop + M.vh) t = yTop + lh - M.vh; }
      else t = yTop - (M.vh - lh) / 2;
      if (t !== null) { t = Math.min(maxTop, Math.max(0, Math.round(t))); if (t !== M.sTop) { M.sTop = t; scrollWrite = true; } }
    }

    // 6. node window
    const prevFirst = first;
    if (splice && !applySplice(splice)) all = true;
    const vis = visibleRange({ sTop: M.sTop, vh: M.vh, codeTop: M.codeTop, padTop, lh, n });
    const screen = Math.max(1, Math.ceil(M.vh / lh));
    const cur = nodes.length && first + nodes.length <= n ? { first, last: first + nodes.length } : null;
    const win = windowFor(vis, { n, screenLines: screen, cur });
    const moved = win.first !== first || win.last - win.first !== nodes.length;
    setWindow(win.first, win.last - win.first);

    // 7. tokens for the window (budgeted; the rest is provisional and finished by the background pass)
    const r = Lexer.advance(lx, buf.lines, { to: win.last, budgetMs: 4, now: () => performance.now(), want: [{ a: win.first, b: win.last }] });
    if (r.changed) {
      dirty.push([r.changed.a, r.changed.b]); fix.push(r.changed.b);
      for (const v of viewsShowing(buf)) if (v !== view) v.lexChanged(r.changed);
    }
    if (moved && Math.abs(win.first - prevFirst) > screen) {
      const keep = [];
      for (const v of viewsShowing(buf)) keep.push(v.keepRange());
      Lexer.trim(lx, keep);
    }

    // 8. patch the nodes
    const len = nodes.length;
    for (let i = 0; i < len; i++) {
      const y = first + i, el = nodes[i];
      if (all || el._y !== y || (dirty.length && inRanges(dirty, y))) bind(el, y);
    }
    if (splice) fix.push(splice.start + splice.added);
    for (const e of fix) {   // blank lines below a changed line inherit its indent level
      for (let y = Math.max(e, first); y < first + len && !buf.lines[y].trim(); y++) {
        const el = nodes[y - first], lvl = levelAt(buf, y);
        if (el._lvl !== lvl) setLvl(el, lvl);
      }
    }
    paintGut(buf);   // always: compares every window node with the model, so recycled/rebound nodes self-correct

    // 9. decorations (computed geometry, visible lines only)
    const wf = first, wl = first + len;
    const redraw = moved || all || (f & FL.SEL) || (f & FL.DECOR);
    paintCur();
    paintCaret();
    if (redraw) paintSel(wf, wl);
    if (f & (FL.CARET | FL.DECOR | FL.REBIND)) paintBrk(wf, wl);
    if (F.open && F.view === view) {
      if (f & FL.CARET) fSetCount();
      if (redraw || (f & (FL.FIND | FL.CARET))) paintFind();
    }

    // 10. scroll write (sizes are already right)
    if (scrollWrite) {
      surface.scrollTop = M.sTop;
      surface.scrollLeft = M.sLeft;
    }
    if ((f & FL.CARET) && view === activeView && Engine.onSel) Engine.onSel({ line: st.sel.hy + 1, col: st.sel.hx + 1, cursorCount: st.cursors.length });   // status bar follows the focused group only
    if (lx.resume < n) bgSchedule(buf);
  }

  /* --------------------------------------------------------------- paint */

  function head() { return { x: st.sel.hx, y: st.sel.hy }; }

  // [x0, y0, x1, y1] in document order
  function ord() {
    const s = st.sel;
    const aBefore = s.ay < s.hy || (s.ay === s.hy && s.ax <= s.hx);
    return aBefore ? [s.ax, s.ay, s.hx, s.hy] : [s.hx, s.hy, s.ax, s.ay];
  }

  function paintCur() {
    const y = st.sel.hy;
    const want = y >= first && y < first + nodes.length ? nodes[y - first] : null;
    if (curEl && curEl !== want) curEl.classList.remove('cur');
    if (want && want !== curEl) want.classList.add('cur');
    curEl = want;
  }

  function paintCaret() {
    const { x, y } = head();
    const hgt = M.fs * 1.15;
    if (last.caretH !== hgt) { caretEl.style.height = `${hgt}px`; last.caretH = hgt; }
    const t = `translate(${M.gw + x * M.cw - 1}px, ${M.padTop + y * M.lh + (M.lh - hgt) / 2}px)`;
    caretEl.style.transform = t;
    ta.style.transform = t;   // the hidden input follows the caret (IME popup, no scroll jumps)
  }

  // pooled rect layers: only the visible lines have rects; unused pooled rects are detached
  function setRects(layer, poolArr, used, rects, cls) {
    for (let i = 0; i < rects.length; i++) {
      let el = poolArr[i];
      if (!el) { el = document.createElement('div'); el.className = cls; poolArr[i] = el; }
      if (!el.parentNode) layer.appendChild(el);
      const rc = rects[i];
      const key = `${rc.left},${rc.top},${rc.width},${rc.height}`;
      if (el._k !== key) {
        el._k = key;
        el.style.left = `${rc.left}px`; el.style.top = `${rc.top}px`;
        el.style.width = `${rc.width}px`; el.style.height = `${rc.height}px`;
      }
    }
    for (let i = rects.length; i < used; i++) poolArr[i].remove();
    return rects.length;
  }

  const selPool = [];
  let selUsed = 0;
  function paintSel(a, b) {
    const buf = active;
    // Accumulate rects from all cursors
    const allRects = [];
    for (const cursor of st.cursors) {
      const rects = selRects(cursor, a, b, (y) => buf.lines[y].length, { cw: M.cw, gw: M.gw, padTop: M.padTop, lh: M.lh });
      allRects.push(...rects);
    }
    selUsed = setRects(selLayer, selPool, selUsed, allRects, 'sel-rect');
  }
  function clearSel() { for (let i = 0; i < selUsed; i++) selPool[i].remove(); selUsed = 0; }

  const findPool = [];
  let findUsed = 0;
  function paintFind() {
    const buf = active;
    if (!F.open || F.view !== view || !buf || F.buf !== buf || !F.matches.length) { clearFind(); return; }
    const wl = first + nodes.length;
    const cur = fSelIdx();
    const rects = [], idx = [];
    for (let i = fLower(first, 0); i < F.matches.length; i++) {
      const m = F.matches[i];
      if (m.y >= wl) break;
      rects.push({ left: M.gw + m.x * M.cw, top: M.padTop + m.y * M.lh, width: Math.max(m.len * M.cw, 2), height: M.lh });
      idx.push(i);
    }
    findUsed = setRects(findLayer, findPool, findUsed, rects, 'find-rect');
    for (let k = 0; k < idx.length; k++) {
      const c = idx[k] === cur ? 'find-rect cur' : 'find-rect';
      if (findPool[k].className !== c) findPool[k].className = c;
    }
  }
  function clearFind() { for (let i = 0; i < findUsed; i++) findPool[i].remove(); findUsed = 0; }

  // scan for the matching bracket, skipping strings/comments crudely; bounded to MAX_BRK_SCAN lines each way
  function scanMatch(buf, y, x, open, shut, dir) {
    let depth = 0;
    const step = dir;
    for (let yy = y; yy >= 0 && yy < buf.lines.length && Math.abs(yy - y) <= MAX_BRK_SCAN; yy += step) {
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

  const brkPool = [];
  let brkUsed = 0;
  const brkCache = { buf: null, rev: -1, y: -1, x: -1, res: null };
  function clearBrk() { for (let i = 0; i < brkUsed; i++) brkPool[i].remove(); brkUsed = 0; }
  function paintBrk(a, b) {
    const buf = active;
    const { x, y } = head();
    const line = buf.lines[y] || '';
    let ch = null, px = null, dir = 0;
    if (x < line.length && (PAIRS[line[x]] || CLOSER[line[x]])) { ch = line[x]; px = x; dir = PAIRS[ch] ? 1 : -1; }
    else if (x > 0 && (PAIRS[line[x - 1]] || CLOSER[line[x - 1]])) { ch = line[x - 1]; px = x - 1; dir = PAIRS[ch] ? 1 : -1; }
    if (!ch) { clearBrk(); return; }
    let m;
    if (brkCache.buf === buf && brkCache.rev === buf.rev && brkCache.y === y && brkCache.x === px) m = brkCache.res;
    else {
      const open = dir > 0 ? ch : CLOSER[ch];
      const shut = dir > 0 ? PAIRS[ch] : ch;
      m = scanMatch(buf, y, px, open, shut, dir);
      brkCache.buf = buf; brkCache.rev = buf.rev; brkCache.y = y; brkCache.x = px; brkCache.res = m;
    }
    if (!m || (m.y === y && m.x === px)) { clearBrk(); return; }
    const rects = [];
    for (const p of [{ y, x: px }, m]) {
      if (p.y >= a && p.y < b) rects.push({ left: M.gw + p.x * M.cw, top: M.padTop + p.y * M.lh, width: M.cw, height: M.lh });
    }
    brkUsed = setRects(brkLayer, brkPool, brkUsed, rects, 'brk-rect');
  }

  // reveal the caret on the next flush (scroll = false: decorations only)
  function paintAll(scroll = true) {
    if (!active) return;   // all tabs closed (delete in the tree): nothing to paint
    schedule(DECOR_ALL | (scroll ? FL.REVEAL : 0));
  }

  /* ---------------------------------------------------------------- edit */

  function snapshot(buf) {
    return {
      lines: buf.lines.slice(),
      cursors: st.cursors.map(c => ({ ...c })),
      columnMode: st.columnMode ? { ...st.columnMode } : null,
    };
  }

  function pushUndo(coalesceKey) {
    const buf = active;
    if (coalesceKey) coalesceKey = id + ':' + coalesceKey;   // two views typing alternately never merge
    const now = Date.now();
    if (coalesceKey && buf._coal === coalesceKey && now - buf._coalAt < 700) { buf._coalAt = now; return; }
    buf.undo.push(snapshot(buf));
    if (buf.undo.length > 200) buf.undo.shift();
    let tot = 0;   // snapshot-lines budget: drop the oldest entries, always keep the newest 3
    for (const u of buf.undo) tot += u.lines.length;
    while (tot > UNDO_BUDGET && buf.undo.length > 3) tot -= buf.undo.shift().lines.length;
    buf.redo.length = 0;
    buf._coal = coalesceKey || null;
    buf._coalAt = now;
  }

  function afterEdit() {
    const buf = active;
    buf.rev++;
    if (SNIP) snipSync(buf);   // mirror writes go through Doc too
    if (!buf.dirty) {
      buf.dirty = true;
      Engine.onDirty?.(buf.id, true);
    }
    st.mapped = buf.doc.seq;   // this view's selection was set by the command itself
    schedule(DECOR_ALL | FL.REVEAL);   // the Doc records say what to patch
    if (buf.shown > 1) for (const v of viewsShowing(buf)) if (v !== view) v.docChanged();   // other views: remap, then patch their own window
    findOnRender();
  }

  function selText() {
    const buf = active;
    const [x0, y0, x1, y1] = ord();
    if (x0 === x1 && y0 === y1) return '';
    if (y0 === y1) return buf.lines[y0].slice(x0, x1);
    const mid = buf.lines.slice(y0 + 1, y1);
    return [buf.lines[y0].slice(x0), ...mid, buf.lines[y1].slice(0, x1)].join('\n');
  }

  // Keep st.sel strictly aliased to the single primary cursor in st.cursors
  function setSingleSel(ax, ay, hx, hy) {
    const c = { ax, ay, hx, hy };
    st.cursors = [c];
    st.sel = c;
  }

  function collapse(x, y) {
    setSingleSel(x, y, x, y);
    st.columnMode = null;
    st.goalCol = null;
  }

  function clampSel() {
    const s = st.sel;
    s.ay = Math.min(Math.max(0, s.ay), active.lines.length - 1);
    s.hy = Math.min(Math.max(0, s.hy), active.lines.length - 1);
    s.ax = Math.min(Math.max(0, s.ax), active.lines[s.ay].length);
    s.hx = Math.min(Math.max(0, s.hx), active.lines[s.hy].length);
  }

  // Add cursor at position, clamp, dedupe, enforce CURSOR_LIMIT
  function addCursorAt(x, y) {
    if (st.cursors.length >= CURSOR_LIMIT) {
      showNotice('Maximum ' + CURSOR_LIMIT + ' cursors reached');
      return false;
    }
    const newCursor = { ax: x, ay: y, hx: x, hy: y };
    // Clamp
    const last = active.lines.length - 1;
    newCursor.ay = Math.min(Math.max(0, newCursor.ay), last);
    newCursor.hy = Math.min(Math.max(0, newCursor.hy), last);
    newCursor.ax = Math.min(Math.max(0, newCursor.ax), active.lines[newCursor.ay].length);
    newCursor.hx = Math.min(Math.max(0, newCursor.hx), active.lines[newCursor.hy].length);
    // Check for duplicate
    const key = `${newCursor.ax},${newCursor.ay},${newCursor.hx},${newCursor.hy}`;
    for (const c of st.cursors) {
      if (`${c.ax},${c.ay},${c.hx},${c.hy}` === key) return false;
    }
    snipEnd();
    st.cursors.push(newCursor);
    st.sel = st.cursors[st.cursors.length - 1];
    schedule(FL.SEL | FL.CARET);
    return true;
  }

  // Remove cursor at index, ensure at least one remains
  function removeCursorAt(idx) {
    if (idx < 0 || idx >= st.cursors.length || st.cursors.length <= 1) return;
    st.cursors.splice(idx, 1);
    st.sel = st.cursors[st.cursors.length - 1];
    schedule(FL.SEL | FL.CARET);
  }

  // Collapse to single primary cursor
  function collapseToPrimary() {
    if (st.cursors.length <= 1) return;
    st.cursors = [st.cursors[st.cursors.length - 1]];
    st.columnMode = null;
    st.sel = st.cursors[0];
    schedule(FL.SEL | FL.CARET);
  }

  // Start column selection mode
  function startColumnMode(x, y) {
    if (SNIP) snipEnd();
    st.columnMode = { anchorX: x, anchorY: y, goalX: x };
    // Create initial cursor at anchor
    st.cursors = [{ ax: x, ay: y, hx: x, hy: y }];
    st.sel = st.cursors[0];
    schedule(FL.SEL | FL.CARET);
  }

  // Column selection: create cursors for a rectangular region
  // x0, y0: anchor corner, x1, y1: opposite corner
  function columnRectToCursors(x0, y0, x1, y1, lines) {
    const cursors = [];
    const [leftX, rightX] = x0 <= x1 ? [x0, x1] : [x1, x0];
    const [topY, bottomY] = y0 <= y1 ? [y0, y1] : [y1, y0];
    const xReversed = x0 > x1;
    // Limit to CURSOR_LIMIT lines
    const maxLines = Math.min(bottomY - topY + 1, CURSOR_LIMIT);
    for (let i = 0; i < maxLines; i++) {
      const y = topY + i;
      const lineLen = lines[y].length;
      const startCol = Math.min(leftX, lineLen);
      const endCol = Math.min(rightX, lineLen);
      if (xReversed) {
        cursors.push({ ax: endCol, ay: y, hx: startCol, hy: y });
      } else {
        cursors.push({ ax: startCol, ay: y, hx: endCol, hy: y });
      }
    }
    return cursors;
  }

  // Insert text at explicit position without calling collapse()
  function insertTextAt(x, y, text) {
    const buf = active;
    const line = buf.lines[y];
    const parts = text.split('\n');
    if (parts.length === 1) {
      Doc.setLine(buf, y, line.slice(0, x) + text + line.slice(x));
    } else {
      const ins = parts.slice();
      ins[0] = line.slice(0, x) + ins[0];
      ins[ins.length - 1] += line.slice(x);
      Doc.splice(buf, y, 1, ins);
    }
  }

  // Merge overlapping cursors (same ax/ay/hx/hy). Returns new deduped array.
  function mergeCursors(cursors) {
    const seen = new Set();
    return cursors.filter(c => {
      const key = `${c.ax},${c.ay},${c.hx},${c.hy}`;
      return seen.has(key) ? false : (seen.add(key), true);
    });
  }

  // Get lines touched by any cursor (deduped, sorted)
  function cursorLines() {
    const lines = new Set();
    for (const c of st.cursors) {
      const [y0, y1] = c.ay <= c.hy ? [c.ay, c.hy] : [c.hy, c.ay];
      for (let y = y0; y <= y1; y++) lines.add(y);
    }
    return [...lines].sort((a, b) => a - b);
  }

  // Edit at all cursors: apply editFn at each cursor position, tracking offsets via Doc.since
  // editFn: (x, y) => void, applied bottom-to-top, right-to-left
  function editAtAllCursors(editFn) {
    if (st.cursors.length <= 1) return;
    const buf = active;
    const seq0 = buf.doc.seq;
    // Sort cursors bottom-to-top, right-to-left
    const sorted = [...st.cursors].sort((a, b) => b.hy - a.hy || b.hx - a.hx);
    // Apply edits
    for (const c of sorted) {
      editFn(c.hx, c.hy);
    }
    // Remap all cursors through Doc records
    const recs = Doc.since(buf, seq0);
    if (recs && recs.length) {
      st.cursors = st.cursors.map(c => ViewSync.mapSelRecs(c, recs, buf.lines));
    }
    // Merge overlapping cursors
    st.cursors = mergeCursors(st.cursors);
    st.sel = st.cursors[st.cursors.length - 1];
  }

  // Find next occurrence of text in lines, starting from position with wrap
  // text: string to find, startX/startY: position to start searching after
  // direction: 1 for forward, -1 for backward
  // Returns {x, y} of match start, or null if not found
  function findNextOccurrence(text, startX, startY, direction) {
    const lines = active.lines;
    if (!text || !lines.length) return null;
    const lineCount = lines.length;

    if (direction > 0) {
      // Search forward: check rest of current line, then subsequent lines, then wrap
      const startLine = lines[startY];
      const idxFromCurrent = startLine.indexOf(text, startX + 1);
      if (idxFromCurrent >= 0) return { x: idxFromCurrent, y: startY };
      for (let y = startY + 1; y < lineCount; y++) {
        const idx = lines[y].indexOf(text);
        if (idx >= 0) return { x: idx, y };
      }
      for (let y = 0; y < startY; y++) {
        const idx = lines[y].indexOf(text);
        if (idx >= 0) return { x: idx, y };
      }
      const idxWrap = startLine.indexOf(text);
      if (idxWrap >= 0 && idxWrap <= startX) return { x: idxWrap, y: startY };
    } else {
      // Search backward
      const startLine = lines[startY];
      let lastIdx = -1;
      let idx = startLine.indexOf(text);
      while (idx >= 0 && idx < startX) {
        lastIdx = idx;
        idx = startLine.indexOf(text, idx + 1);
      }
      if (lastIdx >= 0) return { x: lastIdx, y: startY };
      for (let y = startY - 1; y >= 0; y--) {
        const line = lines[y];
        let last = -1;
        let i = line.indexOf(text);
        while (i >= 0) {
          last = i;
          i = line.indexOf(text, i + 1);
        }
        if (last >= 0) return { x: last, y };
      }
      for (let y = lineCount - 1; y > startY; y--) {
        const line = lines[y];
        let last = -1;
        let i = line.indexOf(text);
        while (i >= 0) {
          last = i;
          i = line.indexOf(text, i + 1);
        }
        if (last >= 0) return { x: last, y };
      }
      let lastWrap = -1;
      let iWrap = startLine.indexOf(text);
      while (iWrap >= 0) {
        lastWrap = iWrap;
        iWrap = startLine.indexOf(text, iWrap + 1);
      }
      if (lastWrap >= 0) return { x: lastWrap, y: startY };
    }
    return null;
  }

  // Find all occurrences of text in lines
  // text: string to find, range: optional {y0, y1} to limit search
  // Returns array of {x, y} positions sorted by document order
  function findAllOccurrences(text, range) {
    const lines = active.lines;
    if (!text || !lines.length) return [];
    const results = [];
    const y0 = range ? range.y0 : 0;
    const y1 = range ? range.y1 : lines.length - 1;
    for (let y = y0; y <= y1 && y < lines.length; y++) {
      const line = lines[y];
      let x = line.indexOf(text);
      while (x >= 0) {
        results.push({ x, y });
        x = line.indexOf(text, x + 1);
      }
    }
    return results;
  }

  // Get word or selection under primary cursor
  // Returns {text, x, y} for word start, or null
  function getTextUnderCursor() {
    const { x, y } = head();
    const line = active.lines[y];
    // Check if there's a selection
    const primary = st.cursors[st.cursors.length - 1];
    if (primary.ax !== primary.hx || primary.ay !== primary.hy) {
      // Return selected text
      const [ax, ay, hx, hy] = ord();
      if (ay === hy) {
        return { text: line.slice(ax, hx), x: ax, y };
      }
      // Multi-line selection not supported for Ctrl+D
      return null;
    }
    // Get word under cursor
    if (!line.length) return null;
    if (x > 0 && x <= line.length && IS_WORD(line[x - 1])) {
      let a = x - 1;
      while (a > 0 && IS_WORD(line[a - 1])) a--;
      let b = x;
      while (b < line.length && IS_WORD(line[b])) b++;
      return { text: line.slice(a, b), x: a, y };
    }
    if (x < line.length && IS_WORD(line[x])) {
      let a = x;
      let b = x + 1;
      while (a > 0 && IS_WORD(line[a - 1])) a--;
      while (b < line.length && IS_WORD(line[b])) b++;
      return { text: line.slice(a, b), x: a, y };
    }
    return null;
  }

  // Add cursor at next occurrence of word/selection under cursor (Ctrl+D)
  function addCursorAtNextOccurrence() {
    if (!active) return;
    const wordInfo = getTextUnderCursor();
    if (!wordInfo) return;
    const { text, x, y } = wordInfo;
    // Find next occurrence after current position
    const next = findNextOccurrence(text, x, y, 1);
    if (next) {
      if (addCursorAt(next.x, next.y)) {
        // Selection will be the word
        const cursor = st.cursors[st.cursors.length - 1];
        cursor.ax = next.x;
        cursor.hx = next.x + text.length;
        schedule(FL.SEL | FL.CARET);
      }
    }
  }

  // Add cursors at all occurrences of word/selection under cursor (Ctrl+Shift+L)
  function addCursorsAtAllOccurrences() {
    if (!active) return;
    const wordInfo = getTextUnderCursor();
    if (!wordInfo) return;
    const { text, x, y } = wordInfo;
    // Find all occurrences
    const all = findAllOccurrences(text);
    if (all.length <= 1) return; // Only current position
    // Add cursors at each occurrence (up to limit)
    const primary = st.cursors[st.cursors.length - 1];
    // Start fresh from primary cursor position
    const firstMatch = all.find(p => p.x === x && p.y === y) || all[0];
    // Collapse to single cursor first
    st.cursors = [{ ax: firstMatch.x, ay: firstMatch.y, hx: firstMatch.x + text.length, hy: firstMatch.y }];
    st.sel = st.cursors[0];
    // Add cursors at other occurrences
    for (const pos of all) {
      if (pos.x === firstMatch.x && pos.y === firstMatch.y) continue;
      if (st.cursors.length >= CURSOR_LIMIT) {
        showNotice('Maximum ' + CURSOR_LIMIT + ' cursors reached');
        break;
      }
      st.cursors.push({ ax: pos.x, ay: pos.y, hx: pos.x + text.length, hy: pos.y });
    }
    st.sel = st.cursors[st.cursors.length - 1];
    schedule(FL.SEL | FL.CARET);
  }

  // replace the selected range with text; caretOffset puts the caret inside it
  function insertText(text, caretOffset = null) {
    const buf = active;
    // Multi-cursor: apply at all cursors
    if (st.cursors.length > 1) {
      editAtAllCursors((x, y) => insertTextAt(x, y, text));
      clampSel();
      afterEdit();
      return;
    }
    const [x0, y0, x1, y1] = ord();
    const parts = text.split('\n');
    if (parts.length === 1) {
      if (y0 === y1) Doc.setLine(buf, y0, buf.lines[y0].slice(0, x0) + text + buf.lines[y0].slice(x1));
      else Doc.splice(buf, y0, y1 - y0 + 1, [buf.lines[y0].slice(0, x0) + text + buf.lines[y1].slice(x1)]);
    } else {   // multi-line text becomes real lines (paste, snippets)
      const tail = buf.lines[y1].slice(x1);
      const ins = parts.slice();
      ins[0] = buf.lines[y0].slice(0, x0) + ins[0];
      ins[ins.length - 1] += tail;
      Doc.splice(buf, y0, y1 - y0 + 1, ins);
    }
    const cy = y0 + parts.length - 1;
    const cx = parts.length === 1 ? x0 + text.length : parts[parts.length - 1].length;
    collapse(cx, cy);
    if (caretOffset !== null && parts.length === 1) collapse(x0 + caretOffset, y0);
    clampSel();
    afterEdit();
  }

  function deleteSel() { if (selText()) insertText(''); }

  /* ---- selection / edit surface for app commands (AI sidebar actions) ---- */

  // 0-based selection snapshot; text is exactly what a copy would put on the clipboard
  function selectionInfo() {
    if (!active || !st) return null;
    const [x0, y0, x1, y1] = ord();
    return {
      id: active.id, path: active.path, name: active.name,
      startLine: y0, startCol: x0, endLine: y1, endCol: x1,
      text: selText(), empty: x0 === x1 && y0 === y1,
    };
  }

  // replace the selection with a captured one (no edit); returns false when the buffer is read-only
  function setSelectionRange(ay, ax, hy, hx) {
    if (!active || !st || active.readOnly) return false;
    const last = active.lines.length - 1;
    ay = Math.min(Math.max(0, ay | 0), last); hy = Math.min(Math.max(0, hy | 0), last);
    ax = Math.min(Math.max(0, ax | 0), active.lines[ay].length);
    hx = Math.min(Math.max(0, hx | 0), active.lines[hy].length);
    st.cursors = [{ ax, ay, hx, hy }];
    st.sel = st.cursors[0];
    st.columnMode = null;
    st.goalCol = null;
    schedule(DECOR_ALL | FL.REVEAL);
    if (M.visible) flushNow();
    return true;
  }

  function replaceSelectionText(text) {
    if (!active || !st || active.readOnly) return false;
    pushUndo();
    insertText(String(text));
    focus();
    return true;
  }

  function insertAtCursorText(text) {
    if (!active || !st || active.readOnly) return false;
    pushUndo();
    insertText(String(text));
    focus();
    return true;
  }

  function typeChar(ch) {
    const buf = active;
    // Multi-cursor: skip auto-pair, just insert char at all cursors
    if (st.cursors.length > 1) {
      pushUndo('type');
      editAtAllCursors((x, y) => insertTextAt(x, y, ch));
      clampSel();
      afterEdit();
      return;
    }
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
      Doc.setLine(buf, y, line.slice(buf.unit));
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
      setSingleSel(ox0 + 1, oy0, ox1 + 1, oy1);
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
    // Multi-cursor: insert newline at all cursors with auto-indent per cursor
    if (st.cursors.length > 1) {
      editAtAllCursors((x, y) => {
        const line = buf.lines[y];
        const before = line.slice(0, x);
        const after = line.slice(x);
        const indent = (before.match(/^[ \t]*/) || [''])[0];
        const endsOpen = /[([{]\s*$/.test(before);
        const opener = before.trimEnd().slice(-1);
        const pad = ' '.repeat(buf.unit);
        let lines;
        if (endsOpen && after[0] && PAIRS[opener] === after[0]) {
          lines = [before, indent + pad, indent + after];
        } else if (endsOpen) {
          lines = [before, indent + pad + after];
        } else {
          lines = [before, indent + after];
        }
        Doc.splice(buf, y, 1, lines);
      });
      clampSel();
      afterEdit();
      return;
    }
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
    Doc.splice(buf, y0, y1 - y0 + 1, lines);
    collapse(cx, cy);
    clampSel();
    afterEdit();
  }

  function backspace(mod) {
    const buf = active;
    if (selText()) { pushUndo(); insertText(''); return; }
    // Multi-cursor: process all cursors
    if (st.cursors.length > 1) {
      pushUndo();
      editAtAllCursors((x, y) => {
        if (x === 0 && y === 0) return;
        if (mod) {
          const line = buf.lines[y];
          const nx = wordBoundary(line, x, -1);
          Doc.setLine(buf, y, line.slice(0, nx) + line.slice(x));
        } else if (x > 0) {
          const line = buf.lines[y];
          const a = line[x - 1], b = line[x];
          const isPair = b !== undefined && (PAIRS[a] === b || (QUOTES.has(a) && a === b));
          Doc.setLine(buf, y, line.slice(0, x - 1) + line.slice(isPair ? x + 1 : x));
        } else {
          const prev = buf.lines[y - 1];
          Doc.splice(buf, y - 1, 2, [prev + buf.lines[y]]);
        }
      });
      clampSel();
      afterEdit();
      return;
    }
    const { x, y } = head();
    if (x === 0 && y === 0) return;
    pushUndo();
    if (mod) { // ctrl+backspace: delete word left
      const line = buf.lines[y];
      const nx = wordBoundary(line, x, -1);
      Doc.setLine(buf, y, line.slice(0, nx) + line.slice(x));
      collapse(nx, y);
      afterEdit();
      return;
    }
    if (x > 0) {
      const line = buf.lines[y];
      const a = line[x - 1], b = line[x];
      const isPair = b !== undefined && (PAIRS[a] === b || (QUOTES.has(a) && a === b));   // empty pair: delete both sides
      Doc.setLine(buf, y, line.slice(0, x - 1) + line.slice(isPair ? x + 1 : x));
      collapse(x - 1, y);
    } else { // join with previous line
      const prev = buf.lines[y - 1];
      Doc.splice(buf, y - 1, 2, [prev + buf.lines[y]]);
      collapse(prev.length, y - 1);
    }
    afterEdit();
  }

  function del() {
    const buf = active;
    if (selText()) { pushUndo(); insertText(''); return; }
    // Multi-cursor: process all cursors
    if (st.cursors.length > 1) {
      pushUndo();
      editAtAllCursors((x, y) => {
        const line = buf.lines[y];
        if (x < line.length) {
          Doc.setLine(buf, y, line.slice(0, x) + line.slice(x + 1));
        } else if (y < buf.lines.length - 1) {
          Doc.splice(buf, y, 2, [line + buf.lines[y + 1]]);
        }
      });
      clampSel();
      afterEdit();
      return;
    }
    const { x, y } = head();
    const line = buf.lines[y];
    if (x === line.length && y === buf.lines.length - 1) return;
    pushUndo();
    if (x < line.length) {
      Doc.setLine(buf, y, line.slice(0, x) + line.slice(x + 1));
    } else {
      Doc.splice(buf, y, 2, [line + buf.lines[y + 1]]);
    }
    afterEdit();
  }

  function deleteWordRight() {
    const buf = active;
    if (selText()) { pushUndo(); insertText(''); return; }
    const { x, y } = head();
    const line = buf.lines[y];
    if (x >= line.length) {
      if (y < buf.lines.length - 1) { pushUndo(); Doc.splice(buf, y, 2, [line + buf.lines[y + 1]]); afterEdit(); }
      return;
    }
    pushUndo();
    const nx = wordBoundary(line, x, 1);
    Doc.setLine(buf, y, line.slice(0, x) + line.slice(nx));
    afterEdit();
  }

  // Get lines touched by any cursor (deduped, sorted)
  function cursorLines() {
    const lines = new Set();
    for (const c of st.cursors) {
      const [y0, y1] = c.ay <= c.hy ? [c.ay, c.hy] : [c.hy, c.ay];
      for (let y = y0; y <= y1; y++) lines.add(y);
    }
    return [...lines].sort((a, b) => a - b);
  }

  function indentSel(dedent) {
    const buf = active;
    pushUndo();
    // Multi-cursor: use cursorLines() for deduped line list
    if (st.cursors.length > 1) {
      const pad = ' '.repeat(buf.unit);
      const lines = cursorLines();
      for (const y of lines) {
        if (dedent) {
          const m = buf.lines[y].match(new RegExp(`^ {1,${buf.unit}}`));
          const n = m ? m[0].length : 0;
          Doc.setLine(buf, y, buf.lines[y].slice(n));
        } else {
          Doc.setLine(buf, y, pad + buf.lines[y]);
        }
      }
      // Remap cursors for column shifts
      for (let i = 0; i < st.cursors.length; i++) {
        const c = st.cursors[i];
        if (dedent) {
          const m = buf.lines[c.hy].match(new RegExp(`^ {1,${buf.unit}}`));
          const n = m ? m[0].length : 0;
          c.hx = Math.max(0, c.hx - n);
          c.ax = Math.max(0, c.ax - n);
        } else {
          c.hx += buf.unit;
          c.ax += buf.unit;
        }
      }
      st.sel = st.cursors[st.cursors.length - 1];
      clampSel();
      afterEdit();
      return;
    }
    const [x0, y0, x1, y1] = ord();
    const pad = ' '.repeat(buf.unit);
    let dHead = 0;
    for (let y = y0; y <= y1; y++) {
      if (dedent) {
        const m = buf.lines[y].match(new RegExp(`^ {1,${buf.unit}}`));
        const n = m ? m[0].length : 0;
        Doc.setLine(buf, y, buf.lines[y].slice(n));
        if (y === y0) dHead = -n;
      } else {
        Doc.setLine(buf, y, pad + buf.lines[y]);
        if (y === y0) dHead = buf.unit;
      }
    }
    if (y0 === y1) { collapse(Math.max(0, x1 + dHead), y0); }
    else {
      setSingleSel(
        Math.max(0, x0 + (y0 === 0 ? dHead : 0)), y0,
        Math.max(0, x1 + (dedent ? -buf.unit : buf.unit)), y1,
      );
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
    // Use cursorLines() for multi-cursor, lineRange() for single cursor
    const ys = st.cursors.length > 1 ? cursorLines() : (() => {
      const [y0, y1] = lineRange();
      let lines = [];
      for (let y = y0; y <= y1; y++) if (buf.lines[y].trim()) lines.push(y);
      if (!lines.length) {
        if (y0 !== y1) return [];
        lines = [y0];   // a single blank line still takes a comment marker
      }
      return lines;
    })();
    if (!ys.length) return;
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
        Doc.setLine(buf, y, line.slice(0, at) + rest);
        pos[y] = at; delta[y] = -removed;
      }
    } else {
      const m = Math.min(...ys.map((y) => indentOf(buf.lines[y]).length));
      const pre = open + ' ';
      for (const y of ys) {
        const line = buf.lines[y];
        Doc.setLine(buf, y, line.slice(0, m) + pre + line.slice(m) + (close ? ' ' + close : ''));
        pos[y] = m; delta[y] = pre.length;
      }
    }
    // Adjust all cursor positions
    for (const c of st.cursors) {
      const adj = (x, y) => (y in pos && x >= pos[y] ? Math.max(pos[y], x + delta[y]) : x);
      c.ax = adj(c.ax, c.ay);
      c.hx = adj(c.hx, c.hy);
    }
    st.sel = st.cursors[st.cursors.length - 1];
    st.goalCol = null;
    clampCursors(st, buf.lines);
    afterEdit();
  }

  function duplicateLines(dir) {
    const buf = active;
    // Multi-cursor: duplicate lines touched by any cursor
    const [y0, y1] = st.cursors.length > 1 ? [Math.min(...cursorLines()), Math.max(...cursorLines())] : lineRange();
    const block = buf.lines.slice(y0, y1 + 1);
    pushUndo();
    if (dir > 0) {
      Doc.splice(buf, y1 + 1, 0, block);
      // Adjust all cursor positions
      for (const c of st.cursors) { c.ay += block.length; c.hy += block.length; }
    } else {
      Doc.splice(buf, y0, 0, block);
      // Cursors stay on upper copy
    }
    st.sel = st.cursors[st.cursors.length - 1];
    st.goalCol = null;
    afterEdit();
  }

  function moveLines(dir) {
    const buf = active;
    const [y0, y1] = lineRange();
    if (dir < 0 ? y0 === 0 : y1 === buf.lines.length - 1) return;
    pushUndo();
    if (dir < 0) {
      const moved = buf.lines[y0 - 1];
      Doc.splice(buf, y0 - 1, y1 - y0 + 2, [...buf.lines.slice(y0, y1 + 1), moved]);
    } else {
      const moved = buf.lines[y1 + 1];
      Doc.splice(buf, y0, y1 - y0 + 2, [moved, ...buf.lines.slice(y0, y1 + 1)]);
    }
    st.sel.ay += dir; st.sel.hy += dir;
    afterEdit();
  }

  function deleteLines() {
    const buf = active;
    // Multi-cursor: delete lines touched by any cursor
    const [y0, y1] = st.cursors.length > 1 ? [Math.min(...cursorLines()), Math.max(...cursorLines())] : lineRange();
    const x = st.sel.hx;
    pushUndo();
    Doc.splice(buf, y0, y1 - y0 + 1, []);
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
    Doc.splice(buf, at, 0, [ind]);
    collapse(ind.length, at);
    afterEdit();
  }

  function selectLine() {
    const buf = active;
    const last = buf.lines.length - 1;
    // Multi-cursor: expand each cursor to its line
    if (st.cursors.length > 1) {
      for (const c of st.cursors) {
        const ay = c.ay <= c.hy ? c.ay : c.hy;
        const by = c.ay <= c.hy ? c.hy : c.ay;
        c.ax = 0;
        c.hx = buf.lines[by].length;
        c.ay = ay;
        c.hy = by;
      }
    } else {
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
      setSingleSel(0, ay, hx, hy);
    }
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
    const lines = Math.max(1, Math.floor(M.vh / M.lh) - 2);
    moveV(d * lines, extend);
  }

  function selectAll() {
    const buf = active;
    const last = buf.lines.length - 1;
    setSingleSel(0, 0, buf.lines[last].length, last);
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
    setSingleSel(a, y, b, y);
    paintAll();
  }

  function undo() {
    acClose(); snipEnd();
    const buf = active;
    const s = buf.undo.pop();
    if (!s) return;
    buf.redo.push(snapshot(buf));
    Doc.replaceAll(buf, s.lines);
    // Restore cursors from snapshot
    if (s.cursors) {
      st.cursors = s.cursors.map(c => ({ ...c }));
    } else {
      // Legacy snapshot: create cursors from sel
      st.cursors = [{ ...s.sel }];
    }
    st.columnMode = s.columnMode ? { ...s.columnMode } : null;
    st.sel = st.cursors[st.cursors.length - 1];
    clampCursors(st, buf.lines);
    afterEdit();
  }

  function redo() {
    acClose(); snipEnd();
    const buf = active;
    const s = buf.redo.pop();
    if (!s) return;
    buf.undo.push(snapshot(buf));
    Doc.replaceAll(buf, s.lines);
    // Restore cursors from snapshot
    if (s.cursors) {
      st.cursors = s.cursors.map(c => ({ ...c }));
    } else {
      // Legacy snapshot: create cursors from sel
      st.cursors = [{ ...s.sel }];
    }
    st.columnMode = s.columnMode ? { ...s.columnMode } : null;
    st.sel = st.cursors[st.cursors.length - 1];
    clampCursors(st, buf.lines);
    afterEdit();
  }

  /* ------------------------------------------------------------- pointer */

  function posFromEvent(ev) {
    const buf = active;
    return hit({
      clientX: ev.clientX, clientY: ev.clientY, codeRect: codeEl.getBoundingClientRect(),
      padTop: M.padTop, lh: M.lh, cw: M.cw, gw: M.gw, n: buf.lines.length, lineLen: (y) => buf.lines[y].length,
    });
  }

  // manual multi-click tracking — PointerEvent.detail is 0 on pointerdown
  let lastClick = { t: 0, x: 0, y: 0, n: 0 };
  let dragEnd = null;   // stops the running selection drag (pointerup / cancel / destroy)
  const DRAG_BAND = 24; // CSS px from the surface edge where a drag starts scrolling

  on(codeEl, 'pointerdown', (e) => {
    if (e.button !== 0 || !active) return;
    // click on a git marker (left 10 px of the gutter of a marked row): open the diff; selection and lastClick stay
    const gln = e.target.closest?.('.ln');
    if (gln && gln.parentNode._g && Engine.onGutterClick && e.clientX - gln.getBoundingClientRect().left <= 10) {
      e.preventDefault();
      Engine.onGutterClick(active.id);
      return;
    }
    // Alt+Click to add cursor (no drag)
    if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
      const p = posFromEvent(e);
      addCursorAt(p.x, p.y);
      focus(); paintAll();
      e.preventDefault();
      return;
    }
    // Shift+Alt+drag for column selection
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
      const p = posFromEvent(e);
      startColumnMode(p.x, p.y);
      // Set up column-mode drag
      dragEnd?.();
      const pos = { x: e.clientX, y: e.clientY };
      const buf0 = active, st0 = st;
      let loopRaf = 0;
      const apply = () => {
        if (active !== buf0 || st !== st0) { up(); return; }
        const q = posFromEvent({ clientX: pos.x, clientY: pos.y });
        st.columnMode.goalX = q.x;
        // Clamp y to buffer bounds
        const y0 = st.columnMode.anchorY;
        const y1 = Math.min(Math.max(0, q.y), active.lines.length - 1);
        st.cursors = columnRectToCursors(st.columnMode.anchorX, y0, q.x, y1, active.lines);
        st.sel = st.cursors[st.cursors.length - 1];
        st.goalCol = null;
        paintAll(false);
      };
      const move = (ev) => {
        if (ev.buttons === 0) { up(); return; }
        pos.x = ev.clientX; pos.y = ev.clientY; apply();
      };
      const loop = () => {
        loopRaf = 0;
        if (!active || dead || active !== buf0) { up(); return; }
        const r = surface.getBoundingClientRect();
        let dy = 0, dx = 0;
        if (pos.y < r.top + DRAG_BAND) dy = -Math.min(40, (r.top + DRAG_BAND - pos.y) / 2);
        else if (pos.y > r.bottom - DRAG_BAND) dy = Math.min(40, (pos.y - (r.bottom - DRAG_BAND)) / 2);
        if (pos.x > r.right - DRAG_BAND) dx = Math.min(40, (pos.x - (r.right - DRAG_BAND)) / 2);
        else if (pos.x < r.left + M.gw && M.sLeft > 0) dx = -Math.min(40, (r.left + M.gw - pos.x) / 2 + 1);
        if (dy || dx) {
          surface.scrollTop += dy;
          surface.scrollLeft += dx;
          M.sTop = surface.scrollTop; M.sLeft = surface.scrollLeft;
          if (st) { st.scrollTop = M.sTop; st.scrollLeft = M.sLeft; }
          apply();
        }
        loopRaf = requestAnimationFrame(loop);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        window.removeEventListener('blur', up);
        if (loopRaf) cancelAnimationFrame(loopRaf);
        loopRaf = 0;
        try { codeEl.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
        if (dragEnd === up) dragEnd = null;
        // Clear columnMode, keep cursors
        st.columnMode = null;
      };
      dragEnd = up;
      try { codeEl.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      on(window, 'pointermove', move);
      on(window, 'pointerup', up);
      on(window, 'pointercancel', up);
      on(window, 'blur', up);
      loopRaf = requestAnimationFrame(loop);
      focus(); paintAll();
      e.preventDefault();
      return;
    }
    dragEnd?.();
    const now = performance.now();
    const same = now - lastClick.t < 400
      && Math.abs(e.clientX - lastClick.x) < 5
      && Math.abs(e.clientY - lastClick.y) < 5;
    lastClick = { t: now, x: e.clientX, y: e.clientY, n: same ? lastClick.n + 1 : 1 };
    const clicks = Math.max(lastClick.n, e.detail || 0);

    const p = posFromEvent(e);
    if (clicks >= 3) {
      setSingleSel(0, p.y, active.lines[p.y].length, p.y);
    } else if (clicks === 2) {
      selectWordAt(p.x, p.y);
    } else {
      collapse(p.x, p.y);
    }
    focus();
    paintAll();
    e.preventDefault();

    // drag: the last pointer position is re-hit every frame; ONE rAF loop is the only scroll writer while it runs
    const pos = { x: e.clientX, y: e.clientY };
    const buf0 = active, st0 = st;
    let loopRaf = 0;
    const apply = () => {
      if (active !== buf0 || st !== st0) { up(); return; }   // the view moved on to another buffer: the drag is over
      const q = posFromEvent({ clientX: pos.x, clientY: pos.y });
      st.sel.hx = q.x; st.sel.hy = q.y;
      st.goalCol = null;
      paintAll(false);
    };
    const move = (ev) => {
      if (ev.buttons === 0) { up(); return; }   // the release was missed (outside the window, synthetic events)
      pos.x = ev.clientX; pos.y = ev.clientY; apply();
    };
    const loop = () => {
      loopRaf = 0;
      if (!active || dead || active !== buf0) { up(); return; }
      const r = surface.getBoundingClientRect();
      let dy = 0, dx = 0;
      if (pos.y < r.top + DRAG_BAND) dy = -Math.min(40, (r.top + DRAG_BAND - pos.y) / 2);
      else if (pos.y > r.bottom - DRAG_BAND) dy = Math.min(40, (pos.y - (r.bottom - DRAG_BAND)) / 2);
      if (pos.x > r.right - DRAG_BAND) dx = Math.min(40, (pos.x - (r.right - DRAG_BAND)) / 2);
      else if (pos.x < r.left + M.gw && M.sLeft > 0) dx = -Math.min(40, (r.left + M.gw - pos.x) / 2 + 1);
      if (dy || dx) {
        surface.scrollTop += dy;
        surface.scrollLeft += dx;
        M.sTop = surface.scrollTop; M.sLeft = surface.scrollLeft;
        if (st) { st.scrollTop = M.sTop; st.scrollLeft = M.sLeft; }
        apply();
      }
      loopRaf = requestAnimationFrame(loop);
    };
    // pointerup / pointercancel end the selection drag
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('blur', up);
      if (loopRaf) cancelAnimationFrame(loopRaf);
      loopRaf = 0;
      try { codeEl.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
      if (dragEnd === up) dragEnd = null;
    };
    dragEnd = up;
    try { codeEl.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    on(window, 'pointermove', move);
    on(window, 'pointerup', up);
    on(window, 'pointercancel', up);
    on(window, 'blur', up);
    loopRaf = requestAnimationFrame(loop);
  });

  on(ta, 'focus', () => caretEl.classList.remove('off'));
  on(ta, 'blur', () => caretEl.classList.add('off'));

  /* ------------------------------------------------------------- input */

  on(ta, 'keydown', (e) => {
    if (e.isComposing) return;
    if (!M.visible) return;   // editor hidden (settings/welcome)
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

    // Escape to collapse multi-cursor (after acKey/findKey checks)
    if (k === 'Escape' && st.cursors.length > 1) {
      collapseToPrimary();
      paintAll();
      e.preventDefault();
      return;
    }

    if (findKey(e)) { /* find widget shortcut */ }
    else if (mod && e.shiftKey && (k === 'z' || k === 'Z')) { redo(); e.stopPropagation(); }   // redo wins over zen while editing
    else if (mod && !e.shiftKey && (k === 'z' || k === 'Z')) undo();
    else if (mod && (k === 'y' || k === 'Y')) redo();
    else if (mod && (k === 'a' || k === 'A')) selectAll();
    else if (mod && !e.altKey && k === '/') toggleComment();
    else if (mod && !e.altKey && e.shiftKey && (k === 'k' || k === 'K')) deleteLines();
    else if (mod && !e.altKey && (k === 'l' || k === 'L') && !e.shiftKey) selectLine();
    else if (mod && k === 'd' && !e.shiftKey) addCursorAtNextOccurrence();  // Ctrl+D: add cursor at next occurrence
    else if (mod && e.shiftKey && k === 'L') addCursorsAtAllOccurrences();  // Ctrl+Shift+L: add cursors at all occurrences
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
    // Multi-cursor: copy only if all selections are identical
    if (st.cursors.length > 1) {
      let t = null;
      for (const c of st.cursors) {
        const [ax, ay, hx, hy] = c.ay <= c.hy && (c.ay < c.hy || c.ax <= c.hx)
          ? [c.ax, c.ay, c.hx, c.hy]
          : [c.hx, c.hy, c.ax, c.ay];
        if (ay !== hy) { t = null; break; } // Multi-line selections: copy nothing
        const line = active.lines[ay];
        const selT = line.slice(ax, hx);
        if (t === null) t = selT;
        else if (t !== selT) { t = null; break; }
      }
      if (t) { e.clipboardData.setData('text/plain', t); e.preventDefault(); }
      return;
    }
    const t = selText();
    if (!t) return;
    e.clipboardData.setData('text/plain', t);
    e.preventDefault();
  });
  on(ta, 'cut', (e) => {
    // Multi-cursor: cut only if all selections are identical
    if (st.cursors.length > 1) {
      let t = null;
      for (const c of st.cursors) {
        const [ax, ay, hx, hy] = c.ay <= c.hy && (c.ay < c.hy || c.ax <= c.hx)
          ? [c.ax, c.ay, c.hx, c.hy]
          : [c.hx, c.hy, c.ax, c.ay];
        if (ay !== hy) { t = null; break; }
        const line = active.lines[ay];
        const selT = line.slice(ax, hx);
        if (t === null) t = selT;
        else if (t !== selT) { t = null; break; }
      }
      if (t) {
        e.clipboardData.setData('text/plain', t);
        e.preventDefault();
        acClose(); snipEnd();
        pushUndo();
        // Delete selection at each cursor
        editAtAllCursors((x, y) => {
          const line = active.lines[y];
          Doc.setLine(active, y, line.slice(0, x) + line.slice(x + t.length));
        });
        clampSel();
        afterEdit();
      }
      return;
    }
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
    // Multi-cursor: N lines to N cursors if counts match
    const lines = t.replace(/\r\n?/g, '\n').split('\n');
    if (st.cursors.length > 1 && lines.length === st.cursors.length) {
      // Distribute line i to cursor i (sorted top-to-bottom)
      const sorted = [...st.cursors].sort((a, b) => a.hy - b.hy || a.hx - b.hx);
      for (let i = 0; i < sorted.length; i++) {
        insertTextAt(sorted[i].hx, sorted[i].hy, lines[i]);
      }
      clampSel();
      afterEdit();
    } else {
      insertText(t.replace(/\r\n?/g, '\n'));
    }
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
  function fPaint() { schedule(FL.FIND); }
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
    F.timer = setTimeout(fRecompute, active && active.lines.length > INDEX_HARD ? FIND_DEBOUNCE_BIG : FIND_DEBOUNCE);
  }
  function findOnRender() {   // content or buffer of this view changed
    if (!F.open || F.view !== view) return;
    if (F.buf !== active) { F.matches = []; F.buf = active; fRecompute(); } else fSchedule();
  }
  // bring a match into view: centered when it is off screen, minimal otherwise (the flush applies it)
  function fReveal(m) {
    const top = M.codeTop + M.padTop + m.y * M.lh;
    const out = top < M.sTop + 40 || top + M.lh > M.sTop + M.vh;
    schedule(FL.REVEAL | FL.FIND | (out ? FL.CENTER : 0));
  }
  function fSelect(m) {
    setSingleSel(m.x, m.y, m.x + m.len, m.y);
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
    Doc.replaceAll(active, r.lines);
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
    if (!active || !fwEl || !M.visible) return;
    // Collapse multi-cursor when find opens
    if (st.cursors.length > 1) collapseToPrimary();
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
    clearFind();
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
    // caret box in viewport coordinates, from geometry (one codeEl rect read; flush first so sizes are current)
    caretRect: () => {
      flushPending();
      const r = codeEl.getBoundingClientRect();
      const { x, y } = head();
      const h = M.fs * 1.15;
      const left = r.left + M.gw + x * M.cw - 1, top = r.top + M.padTop + y * M.lh + (M.lh - h) / 2;
      return { left, top, right: left + 2, bottom: top + h, width: 2, height: h };
    },
    surfRect: () => surface.getBoundingClientRect(),
    cw: () => M.cw,
  };
  const AC_NAV = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);

  // everything after the keystroke has been painted: flag + rAF + timeout, never work on the typing path
  function acSchedule(kind) {
    const buf = active;
    if (!buf || buf.readOnly || document.activeElement !== ta) return;
    if (st.cursors.length > 1) return;  // no autocomplete with multi-cursor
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
    setSingleSel(start, y, x, y);
    st.goalCol = null;
    if (!isSnip) { insertText(item.label); return; }
    const ws = buf.lines[y].match(/^[ \t]*/)[0];
    const ex = Complete.expand(item.body, { indent: ws.slice(0, start), unit: buf.unit });
    insertText(ex.text);
    SNIP = Complete.snipStart(buf, { x: start, y }, ex, { view, rev: buf.rev });
    if (SNIP) {
      const s = Complete.snipSel(SNIP);
      setSingleSel(s.x, s.y, s.x + s.len, s.y);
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
    setSingleSel(r.sel.x, r.sel.y, r.sel.x + r.sel.len, r.sel.y);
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
    for (const m of r.edits) Doc.setLine(buf, m.y, buf.lines[m.y].slice(0, m.x) + m.text + buf.lines[m.y].slice(m.x + m.len));
    if (r.caretDx) { st.sel.ax += r.caretDx; st.sel.hx += r.caretDx; }
    SNIP.rev = buf.rev;
  }

  // keys while a popup or a snippet session exists; true = consumed. Never consumes keys it has no state for.
  function acKey(e) {
    const buf = active;
    if (!buf || buf.readOnly || (buf.idx && buf.idx.skip && !SNIP)) return false;   // index off: Ctrl+Space passes through
    const k = e.key;
    const mod = e.ctrlKey || e.metaKey;
    if (e.code === 'Space' && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
      if (st.cursors.length > 1) return true;  // consume, no popup with multi-cursor
      acSchedule('manual'); return true;
    }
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
      const r = acOps.caretRect(), g = surface.getBoundingClientRect();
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
  // one observer: visibility (hidden / collapsed groups have no size), window growth, popup placement
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver((ents) => {
    const cr = ents[ents.length - 1].contentRect;
    const vis = cr.width > 0 && cr.height > 0;
    const was = M.visible;
    M.visible = vis;
    if (AC.view === view) acClose();
    if (!active || !vis) return;
    if (!was) { M.dirty = true; schedule(FL.RESTORE | FL.REBIND | DECOR_ALL | FL.METRICS); }   // shown again: re-measure, restore scroll
    else schedule(FL.METRICS);
  }) : null;
  ro?.observe(surface);
  on(surface, 'scroll', () => {
    if (reparenting) return;
    M.sTop = surface.scrollTop; M.sLeft = surface.scrollLeft;
    if (st) { st.scrollTop = M.sTop; st.scrollLeft = M.sLeft; }
    schedule(0);   // the flush moves the window and redraws the visible decorations
  }, { passive: true });

  /* ------------------------------------------------------- view services */

  function paintStatus() {
    if (active && st && Engine.onSel) Engine.onSel({ line: st.sel.hy + 1, col: st.sel.hx + 1, cursorCount: st.cursors.length });
  }

  function showNoticeBar() {
    const n = active && active.notice;
    if (n && st && !st.noticeOff) {
      noticeText.textContent = n.text || '';
      noticeEl.dataset.kind = n.kind === 'block' ? 'block' : 'warn';
      noticeEl.hidden = false;
    } else noticeEl.hidden = true;
    M.codeTop = noticeEl.hidden ? 0 : NOTICE_H;
  }
  on(noticeX, 'click', () => {
    if (st) st.noticeOff = true;
    noticeEl.hidden = true;
    M.codeTop = 0;
    schedule(FL.METRICS);
  });

  // stop showing the current buffer (switch / clear / destroy)
  function unshow() {
    if (!active) return;
    if (AC.view === view) acClose();
    if (SNIP && SNIP.view === view) snipEnd();
    if (M.visible) { st.scrollTop = M.sTop; st.scrollLeft = M.sLeft; }
    active.shown = Math.max(0, active.shown - 1);
    if (!active.shown) Lexer.trim(active.lex, 0, 0);   // nobody shows it: drop the cached token arrays
    active = null; st = null;
    lexDirty = [];
  }

  function show(bufId, opts = {}) {
    const buf = buffers.get(bufId);
    if (!buf) return false;
    if (active !== buf) {
      unshow();
      active = buf;
      active.shown++;
      st = viewState(buf, id, opts.from);
      gutOnShow(buf);
    } else if (M.visible) {
      st.scrollTop = M.sTop;
      st.scrollLeft = M.sLeft;
    }
    clampSel();
    showNoticeBar();                      // codeTop first: sizes and scroll depend on it
    measure();                            // the one place besides relayout() that reads layout on purpose
    M.visible = surface.clientWidth > 0 && surface.clientHeight > 0;
    findOnRender();
    schedule(FL.REBIND | DECOR_ALL | FL.RESTORE | FL.METRICS);
    if (M.visible) flushNow();            // painted synchronously; hidden views finish on the observer's transition
    bgSchedule(buf);
    return true;
  }

  function clear() {
    unshow();
    flags = 0;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    dropWindow();
    noticeEl.hidden = true;
    M.codeTop = 0; M.sTop = 0; M.sLeft = 0;
    codeEl.style.height = '0px'; codeEl.style.width = '0px';
    last.h = 0; last.w = 0; last.n = -1;
    surface.scrollTop = 0;
    if (F.view === view) { clearFind(); F.buf = null; F.matches = []; }
  }

  function focus() {
    if (surface.offsetParent === null) return;
    ta.focus({ preventScroll: true });
  }

  // font size / zoom / fonts.ready: re-measure in the flush and keep the top line
  function relayout() {
    if (AC.view === view) acClose();
    M.dirty = true;
    schedule(FL.RELAYOUT | DECOR_ALL | FL.METRICS);
    if (M.visible && active) flushNow();
  }

  function restoreScroll() {
    if (!st) return;
    if (st.scrollTop != null) { M.sTop = st.scrollTop; if (surface.scrollTop !== st.scrollTop) surface.scrollTop = st.scrollTop; }
    if (st.scrollLeft != null) { M.sLeft = st.scrollLeft; if (surface.scrollLeft !== st.scrollLeft) surface.scrollLeft = st.scrollLeft; }
    schedule(0);
  }

  // visible surfaces only: hidden / collapsed views keep their saved offsets untouched
  function snapScroll() {
    if (!st || surface.offsetParent === null || surface.clientHeight === 0) return null;
    return { top: surface.scrollTop, left: surface.scrollLeft };
  }
  function applyScroll(sn) {
    if (!st || !sn) return;
    st.scrollTop = sn.top; st.scrollLeft = sn.left;
    M.sTop = sn.top; M.sLeft = sn.left;
    if (surface.scrollTop !== sn.top) surface.scrollTop = sn.top;
    if (surface.scrollLeft !== sn.left) surface.scrollLeft = sn.left;
    schedule(FL.METRICS | DECOR_ALL);
  }

  function reveal(line, col = 0) {
    if (!active || !Number.isFinite(line) || !Number.isFinite(col)) return;
    const y = Math.min(Math.max(0, line - 1), active.lines.length - 1);
    const x = Math.min(Math.max(0, col), active.lines[y].length);
    collapse(x, y);
    schedule(DECOR_ALL | FL.REVEAL | FL.CENTER);
    if (M.visible) flushNow();
    focus();
  }

  // scroll a line into view without moving the caret; align = center | start | nearest
  function scrollToLine(line, align = 'center') {
    if (!active || !Number.isFinite(line)) return;
    const y = Math.min(Math.max(0, Math.round(line) - 1), active.lines.length - 1);
    scrollReq = { line: y, align: align === 'start' || align === 'nearest' ? align : 'center' };
    schedule(FL.SCROLLTO);
    if (M.visible) flushNow();
  }

  // another view of this buffer edited it: remap this selection through the new records, patch on the next flush
  function docChanged() {
    if (!active || !st) return;
    const recs = Doc.since(active, st.mapped);
    st.mapped = active.doc.seq;
    if (recs === null) clampCursors(st, active.lines);
    else if (recs.length) {
      // Remap all cursors through Doc records
      st.cursors = mergeCursors(st.cursors.map(c => ViewSync.mapSelRecs(c, recs, active.lines)));
      st.sel = st.cursors[st.cursors.length - 1];
      st.goalCol = null;
    }
    schedule(DECOR_ALL);
    if (F.view === view) fSchedule();
  }
  // the lexer finished lines of this buffer (background pass / another view's flush): repaint those lines
  function lexChanged(r) {
    if (!active) return;
    lexDirty.push({ a: r.a, b: r.b });
    schedule(0);
  }

  // language / name changed (rekey): rebuild this view's window from the buffer
  function refresh() {
    if (!active) return;
    schedule(FL.REBIND | DECOR_ALL);
    if (M.visible) flushNow();
    bgSchedule(active);
  }

  function destroy() {
    dead = true;
    dragEnd?.();
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (fwEl && fwEl.parentNode && host.contains(fwEl)) (document.getElementById('app') || document.body).appendChild(fwEl);
    ro?.disconnect();
    ac.abort();                                  // every listener of this view
    if (F.view === view) {
      clearTimeout(F.timer); F.timer = 0;
      F.view = null; F.buf = null; F.matches = [];
    }
    unshow();
    for (const b of buffers.values()) b.vs.delete(id);
    nodes = []; pool.length = 0; curEl = null;
    codeEl.replaceChildren();
    surface.replaceChildren();
    surface.remove();
  }

  view = {
    id, host, surface, ta,
    get buf() { return active; },
    get state() { return st; },
    get visible() { return M.visible; },
    show, clear, focus, relayout, restoreScroll, snapScroll, applyScroll, run: runLineCmd, reveal, scrollToLine, refresh, paintStatus,
    docChanged, lexChanged, flushPending, destroy,
    selection: selectionInfo, setSelectionRange,
    replaceSelection: replaceSelectionText, insertAtCursor: insertAtCursorText,
    gutChanged() { schedule(FL.GUT); },
    nodeCount: () => nodes.length,
    winRange: () => ({ a: first, b: first + nodes.length }),
    keepRange: () => { const sc = Math.max(1, Math.ceil(M.vh / M.lh)); return { a: Math.max(0, first - 2 * sc), b: first + nodes.length + 2 * sc }; },
    find: {
      open: fOpen, close: fClose, step: fStep, incremental: fIncremental,
      replaceOne: fReplaceOne, replaceAll: fReplaceAll, recompute: fRecompute,
      clearLayer: clearFind,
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
    // Pre-suppress self-write BEFORE invoke
    window.suppressWatch?.([buf.path]);
    return invoke('write_file', { path: buf.path, contents: buf.lines.join('\n') })
      .then(
        () => { try { Engine.onSaved?.(buf.id); } catch (err) { console.warn('onSaved', err); } },
        (e) => { buf.dirty = true; Engine.onDirty?.(buf.id, true); throw e; },
      );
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
    Lexer.setLang(buf.lex, Lang.def(buf.lang), buf.lines.length);   // the language may have changed
    const stale = buffers.get(newId);
    if (stale && stale !== buf) gutDispose(stale);
    buffers.set(newId, buf);          // overwrites a stale buffer left by a closed tab
    gutReset(buf);                    // the HEAD baseline belonged to the old path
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
        gutDispose(buf);
        buffers.delete(id);
        removed.push(id);
      }
    }
    return removed;
  }

  // ids of modified buffers that live on disk (untitled ones are skipped)
  function dirtyIds() {
    return [...buffers.values()].filter((b) => b.dirty && b.path).map((b) => b.id);
  }
  // replace a CLEAN buffer's text with what is on disk (after a branch switch); never touches a dirty one.
  // → 'reloaded' | 'same' | 'dirty' | 'missing'
  function reload(id, text) {
    const buf = buffers.get(id);
    if (!buf) return 'missing';
    if (buf.dirty) return 'dirty';
    if (buf.lines.join('\n') === text) return 'same';
    const wasGuard = (buf.readOnly ? 2 : 0) | (buf.notice ? 1 : 0);
    Doc.replaceAll(buf, text.split('\n'));
    buf.undo.length = 0; buf.redo.length = 0; buf._coal = null;
    buf.rev++;
    applySizeGuards(buf);
    if (buf.gut.state === 'ok' || buf.gut.state === 'added') { buf.gut.need = true; gutArm(buf, 0); }   // diff the new text against the current baseline
    const guard = (buf.readOnly ? 2 : 0) | (buf.notice ? 1 : 0);
    for (const s of buf.vs.values()) { clampSelObj(s.sel, buf.lines); clampCursors(s, buf.lines); s.goalCol = null; }
    clampSelObj(buf.sel0, buf.lines);
    for (const v of viewsShowing(buf)) {
      v.docChanged();
      if (guard !== wasGuard) v.refresh();
    }
    return 'reloaded';
  }
  function reset() {
    for (const b of buffers.values()) gutDispose(b);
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
    // Emit editor:focus event for extensions
    if (window.emitExtensionEvent) window.emitExtensionEvent('editor:focus', { viewId: id });
    return true;
  }

  function closeIn(viewId, bufId) { buffers.get(bufId)?.vs.delete(viewId); }

  // forget a buffer nobody holds a tab for; refused while a view still shows it
  function release(id) {
    const buf = buffers.get(id);
    if (!buf || buf.shown > 0) return false;
    // Emit buffer:close event for extensions before deletion
    if (window.emitExtensionEvent) window.emitExtensionEvent('buffer:close', { id });
    gutDispose(buf);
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
    // selection of the focused view: { id, path, name, startLine, startCol, endLine, endCol, text, empty }
    getSelection() { return activeView ? activeView.selection() : null; },
    getCurrentFile() { return activeView?.buf?.path ?? null; },
    getContent() { const b = activeView?.buf; return b ? b.lines.join('\n') : null; },
    insertAtCursor(text) { return activeView ? activeView.insertAtCursor(text) : false; },
    replaceSelection(text) { return activeView ? activeView.replaceSelection(text) : false; },
    // apply a captured selection edit (AI "apply"); picks a view showing that buffer, switching groups if needed
    applySelection(sel, text) {
      if (!sel || !text) return { ok: false, reason: 'empty' };
      const buf = buffers.get(sel.id);
      if (!buf) return { ok: false, reason: 'closed' };
      if (buf.readOnly) return { ok: false, reason: 'readonly' };
      // the buffer may have changed while the AI replied — refuse rather than overwrite the wrong lines
      const last = Math.max(0, buf.lines.length - 1);
      const a = Math.min(sel.startLine, last), b = Math.min(sel.endLine, last);
      const cur = a === b
        ? (buf.lines[a] || '').slice(sel.startCol, sel.endCol)
        : [(buf.lines[a] || '').slice(sel.startCol), ...buf.lines.slice(a + 1, b), (buf.lines[b] || '').slice(0, sel.endCol)].join('\n');
      if (cur !== sel.text) return { ok: false, reason: 'changed' };
      const shown = viewsShowing(buf);
      const v = shown.find((x) => x === activeView) || shown.find((x) => x.visible) || shown[0];
      if (!v) return { ok: false, reason: 'closed' };
      if (activeView !== v) setActiveView(v.id);
      if (!v.setSelectionRange(sel.startLine, sel.startCol, sel.endLine, sel.endCol)) return { ok: false, reason: 'readonly' };
      return v.replaceSelection(text) ? { ok: true } : { ok: false, reason: 'readonly' };
    },
    // { auto, snippets }: autocomplete switches (app.js owns persistence); any open popup closes
    setCompleteOptions(o) {
      if (o && typeof o.auto === 'boolean') AC.opts.auto = o.auto;
      if (o && typeof o.snippets === 'boolean') AC.opts.snippets = o.snippets;
      acClose();
    },
    find: FindAPI,
    // test hook: counters and model reads that do not depend on the DOM (see STATS)
    stats: STATS,
    scrollToLine(line, align) { activeView?.scrollToLine(line, align); },
    rekey, closeUnder, saveMany, detectLang, langLabel, dirtyIds, reload,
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
      // Emit buffer:open event for extensions
      if (window.emitExtensionEvent) window.emitExtensionEvent('buffer:open', { id, path: buf.path, name, lang });
      return true;
    },
    gutter,
    onSel: null,
    onDirty: null,
    onSaved: null,         // (id) after a successful write_file
    onGutterNeed: null,    // (ids, needEntries) => Promise: a shown buffer needs its HEAD baseline (app.js)
    onGutterClick: null,   // (id): click on a gutter marker (app.js opens the diff)
    get activeView() { return activeView?.id ?? null; },
    get activeId() { return activeView?.buf?.id ?? null; },
  };

  // Helper for extensions: get active buffer info
  window.getActiveBuffer = function() {
    const buf = activeView?.buf;
    if (!buf) return null;
    return { path: buf.path, name: buf.name, lang: buf.lang, lineCount: buf.lines.length };
  };

  window.Engine = Engine;

  document.fonts?.ready.then(relayout);
})();
