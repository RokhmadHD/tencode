/* ==========================================================================
   app.js — TenCode: state, keybindings, palette, panel & view wiring.

   Backend: in a plain browser everything below is faked with static mock
   data. Under Tauri 2 (window.__TAURI__ present) the same UI calls Rust:

     list_dir(path)                              -> [{ name, path, kind, git }]
     read_file(path) / write_file(path, contents)
     open_folder()                               -> string | null
     search_project(root, query, caseSensitive)  -> [{ path, line, text }]
     git_status(root)                            -> [{ path, status }]
     save_session(root, session) / load_session(root)

   Every invoke() site is guarded on TAURI, so the browser mock keeps the
   exact same behavior.
   ========================================================================== */

const $  = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const el = (h) => { const t = document.createElement('template'); t.innerHTML = h.trim(); return t.content.firstElementChild; };
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* --------------------------------------------------------------- tauri */

const TAURI = window.__TAURI__ ?? null;
const invoke = TAURI ? TAURI.core.invoke.bind(TAURI.core) : null;
let wsRoot = null;   // absolute workspace root (Tauri only)
try { if (TAURI) wsRoot = localStorage.getItem('tencode-root'); } catch { /* private mode */ }

const extOf = (n) => { const i = n.lastIndexOf('.'); return i < 0 ? '' : n.slice(i + 1).toLowerCase(); };
const langFor = (n) => ({ rs: 'rust', json: 'json', toml: 'toml', md: 'markdown', markdown: 'markdown' }[extOf(n)] || 'plain');
const iconFor = (name) => (extOf(name) === 'json' ? 'i-json' : 'i-file');

/* ---------------------------------------------------------------- state */

const state = {
  screen: 'editor',     // 'editor' | 'settings' | 'welcome'
  view: 'explorer',     // sidebar view while screen === 'editor'
  sidebarOpen: true,
  zen: false,
  panelOpen: false,
  panelTab: 'terminal',
  overlay: null,        // null | 'commands' | 'files'
  theme: 'dark',        // 'dark' | 'light' | 'midnight'
  platform: 'linux',    // 'linux' | 'mac'
  fs: 13.5,
  activeTab: 'main-rs',
};

const html = document.documentElement;
const app = $('#app');

const KB = {
  linux: {
    palette: 'Ctrl K', paletteSP: 'Ctrl ⇧ P', files: 'Ctrl P', sidebar: 'Ctrl B',
    zen: 'Ctrl ⇧ Z', terminal: 'Ctrl `', search: 'Ctrl ⇧ F', settings: 'Ctrl ,',
    new: 'Ctrl N', open: 'Ctrl O', save: 'Ctrl S', close: 'Ctrl W',
  },
  mac: {
    palette: '⌘ K', paletteSP: '⌘⇧ P', files: '⌘ P', sidebar: '⌘ B',
    zen: '⌘⇧ Z', terminal: '⌃ `', search: '⌘⇧ F', settings: '⌘ ,',
    new: '⌘ N', open: '⌘ O', save: '⌘ S', close: '⌘ W',
  },
};

/* --------------------------------------------------------------- render */

function apply() {
  html.dataset.theme = state.theme;
  html.dataset.platform = state.platform;
  app.classList.toggle('sidebar-collapsed', !state.sidebarOpen || state.zen);
  app.classList.toggle('zen', state.zen);
  app.classList.toggle('panel-open', state.panelOpen);
  app.classList.toggle('screen-settings', state.screen === 'settings');
  app.classList.toggle('screen-welcome', state.screen === 'welcome');
  $('.settings-view').hidden = state.screen !== 'settings';
  $('.welcome-view').hidden = state.screen !== 'welcome';
  $('.sidebar').dataset.view = state.view;

  // rail active states
  $$('.rail-btn').forEach((b) => {
    const v = b.dataset.view;
    b.classList.toggle('active',
      v === 'settings' ? state.screen === 'settings'
                       : state.screen === 'editor' && state.view === v);
  });

  // titlebar adapts to the empty state
  const noFolder = state.screen === 'welcome';
  $('.tb-name').textContent = noFolder ? 'TenCode' : 'ten-code';
  $('.tb-sep').style.display = noFolder ? 'none' : '';
  $('.tb-branch').style.display = noFolder ? 'none' : '';

  // statusbar adapts too
  $('.sb-proj').hidden = noFolder;
  $('.sb-nofolder').hidden = !noFolder;
  $('.sb-ed').style.display = noFolder ? 'none' : '';

  // platform-aware shortcut chips
  $$('[data-kb]').forEach((k) => { k.textContent = KB[state.platform][k.dataset.kb]; });

  // theme cards
  $$('.theme-card').forEach((c) => c.classList.toggle('current', c.dataset.themeSet === state.theme));

  // language label follows the active tab (mock id, or a real file path)
  let lang = { 'main-rs': 'Rust', 'lib-rs': 'Rust', 'conf-json': 'JSON' }[state.activeTab];
  if (!lang && state.activeTab && state.activeTab.includes('/')) {
    lang = { rs: 'Rust', json: 'JSON', toml: 'TOML', md: 'Markdown', markdown: 'Markdown' }[extOf(state.activeTab)] || 'Plain Text';
  }
  $('#sb-lang span').textContent = lang || 'Plain Text';
}

/* ---------------------------------------------------------------- views */

function setScreen(s) {
  state.screen = s;
  if (s === 'editor') {
    state.sidebarOpen = true;
    requestAnimationFrame(() => window.Engine?.focus());
  }
  apply();
}

function showView(v) {
  state.screen = 'editor';
  state.view = v;
  state.sidebarOpen = true;
  apply();
  if (v === 'search') $('#search-input')?.focus();
  if (v === 'git') refreshGit();   // Tauri: live status for the pane + tree dots
}

function toggleSidebar() { state.sidebarOpen = !state.sidebarOpen; apply(); }
function toggleZen() { state.zen = !state.zen; apply(); }
function togglePanel() { state.panelOpen = !state.panelOpen; apply(); }

/* ----------------------------------------------------------------- tabs */

const CRUMBS = {
  'main-rs':  ['src', 'main.rs', 'Workspace', 'save_session'],
  'lib-rs':   ['src', 'lib.rs', 'run'],
  'conf-json': ['tauri.conf.json'],
};

function crumbsFor(id) {
  // Tauri: the tab id is an absolute path — derive crumbs relative to the root
  if (TAURI && wsRoot && id.startsWith(`${wsRoot}/`)) return id.slice(wsRoot.length + 1).split('/');
  return CRUMBS[id] || [''];
}

const tabById = (id) => $$('.tab').find((t) => t.dataset.tab === id);

function renderCrumbs(parts) {
  $('#breadcrumb').innerHTML = parts
    .map((p, i) => {
      const cls = i === parts.length - 1 && parts.length > 1 ? 'crumb-sym' : '';
      const sep = i < parts.length - 1 ? '<span class="crumb-sep">›</span>' : '';
      return `<span class="cb ${cls}">${p}</span>${sep}`;
    })
    .join('');
}

function activateTab(id) {
  const tab = tabById(id);
  if (!tab) return;
  state.activeTab = id;
  $$('.tab').forEach((t) => {
    const on = t.dataset.tab === id;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on);
  });
  if (edNotice) edNotice.hidden = true;   // re-shown only if the next buffer carries a notice
  window.Engine?.show(id);
  renderCrumbs(crumbsFor(id));
  apply();
  scheduleSessionSave();
}

function wireTab(t) {
  t.addEventListener('click', (e) => {
    if (e.target.closest('.tab-close')) { closeTab(t); return; }
    activateTab(t.dataset.tab);
  });
}

function closeTab(t) {
  if (!t) return;
  if (!TAURI && $$('.tab').length <= 1) return;   // browser mock keeps one tab alive
  // dirty buffers ask before discarding — the .modified class mirrors buf.dirty
  const name = t.querySelector('.tab-name')?.textContent || t.dataset.tab;
  if (t.classList.contains('modified') && !window.confirm(`Discard changes to ${name}?`)) return;
  const wasActive = state.activeTab === t.dataset.tab;
  t.remove();
  scheduleSessionSave();
  if (!wasActive) return;
  const next = $('.tab');
  if (next) activateTab(next.dataset.tab);
  else {
    state.activeTab = null;
    apply();
    if (TAURI) setScreen('welcome');   // Tauri may run out of tabs; browser never does
  }
}

// build a tab row from the same markup the static mock uses
function ensureTab(id, name) {
  let t = tabById(id);
  if (t) return t;
  t = el(`<div class="tab" role="tab" aria-selected="false">
    <svg class="icon ticon"><use href="#${iconFor(name)}"/></svg>
    <span class="tab-name">${esc(name)}</span>
    <span class="mod-dot"></span>
    <button class="tab-close" aria-label="Close tab"><svg class="icon"><use href="#i-x"/></svg></button>
  </div>`);
  t.dataset.tab = id;
  wireTab(t);
  $('.tabbar').appendChild(t);
  return t;
}

let untitledSeq = 0;   // Ctrl+N counter — tab id stays untitled:N until Save As assigns a path

// Ctrl+N / palette: an in-memory buffer in both modes; Tauri names it on save
function newUntitled() {
  const n = ++untitledSeq;
  const id = `untitled:${n}`;
  const name = `Untitled ${n}`;
  window.Engine?.open(id, name, 'plain', '');
  ensureTab(id, name);
  if (state.screen !== 'editor') setScreen('editor');
  activateTab(id);
}

// untitled → saved: Engine.setPath re-keyed the buffer, refresh the tab chrome
function rekeyTab(id, path) {
  if (!window.Engine?.setPath(id, path)) return;
  const t = tabById(id);
  if (t) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    t.dataset.tab = path;
    t.querySelector('.tab-name').textContent = name;
    t.querySelector('.ticon use')?.setAttribute('href', `#${iconFor(name)}`);
  }
  if (state.activeTab === id) state.activeTab = path;
  renderCrumbs(crumbsFor(path));
  scheduleSessionSave();
}

$$('.tab').forEach(wireTab);

/* ----------------------------------------------------------------- tree */

// mock: only these files carry editor content; the rest just highlight
const TAB_FOR_FILE = { 'main.rs': 'main-rs', 'lib.rs': 'lib-rs', 'tauri.conf.json': 'conf-json' };

function wireFolder(n) {
  n.addEventListener('click', () => {
    const branch = n.closest('.branch');
    const opening = !branch.classList.contains('open');
    branch.classList.toggle('open');
    n.setAttribute('aria-expanded', branch.classList.contains('open'));
    if (TAURI && opening) loadBranchChildren(branch);   // lazy children via list_dir
  });
}

function wireFile(n) {
  n.addEventListener('click', () => {
    $$('.node.file').forEach((f) => f.classList.remove('active'));
    n.classList.add('active');
    if (TAURI) { if (n.dataset.path) openPath(n.dataset.path); return; }
    const tab = TAB_FOR_FILE[n.dataset.name];
    if (tab) activateTab(tab);
  });
}

// browser keeps the static mock tree; Tauri rebuilds it in bootTauri()
if (!TAURI) {
  $$('.node.folder').forEach(wireFolder);
  $$('.node.file').forEach(wireFile);
}

/* ================================================ tauri: workspace fs === */

let gitMap = {};             // repo-relative path -> "M" | "A" | "D" | "?" | "R"
const treeCache = new Map(); // absolute dir path -> list_dir() entries
const GIT_TITLE = { M: 'Modified', A: 'Added', D: 'Deleted', '?': 'Untracked', R: 'Renamed' };

const toRel = (p) => (wsRoot && p.startsWith(`${wsRoot}/`) ? p.slice(wsRoot.length + 1) : p);
const toAbs = (p) => (wsRoot && !p.startsWith('/') ? `${wsRoot}/${p}` : p);

function gitDotHtml(p) {
  const st = gitMap[toRel(p)];
  const cls = st === 'M' ? 'mod' : st === '?' ? 'new' : '';
  return cls ? `<span class="git-dot ${cls}" title="${GIT_TITLE[st]}"></span>` : '';
}

// stamp git dots on every rendered file node (tree + source control list)
function refreshTreeDots() {
  $$('.tree .node.file[data-path], .git-list .node.file[data-path]').forEach((n) => {
    n.querySelector('.git-dot')?.remove();
    const dot = el(gitDotHtml(toAbs(n.dataset.path)));
    if (dot) n.appendChild(dot);
  });
}

// dynamic tree nodes reuse the exact static markup structure
function buildFolder(entry) {
  const b = el(`<div class="branch open">
    <div class="node folder" role="treeitem" aria-expanded="true">
      <span class="tw"><svg class="icon chev"><use href="#i-chevron"/></svg></span>
      <svg class="icon ficon"><use href="#i-folder"/></svg>
      <span class="nname">${esc(entry.name)}</span>
    </div>
    <div class="branch-inner"></div>
  </div>`);
  b.dataset.path = entry.path;
  wireFolder(b.querySelector('.node.folder'));
  return b;
}

function buildFile(entry) {
  const n = el(`<div class="node file" role="treeitem">
    <span class="tw"></span><svg class="icon ficon"><use href="#${iconFor(entry.name)}"/></svg>
    <span class="nname">${esc(entry.name)}</span>${gitDotHtml(entry.path)}
  </div>`);
  n.dataset.path = entry.path;
  wireFile(n);
  return n;
}

// rebuild the tree from the cached root listing (same shape as the mock DOM)
function renderTree() {
  const tree = $('.tree');
  tree.innerHTML = '';
  const entries = treeCache.get(wsRoot) || [];
  const root = el(`<div class="branch open">
    <div class="node folder" role="treeitem" aria-expanded="true">
      <span class="tw"><svg class="icon chev"><use href="#i-chevron"/></svg></span>
      <svg class="icon ficon"><use href="#i-folder"/></svg>
      <span class="nname">${esc(wsRoot.slice(wsRoot.lastIndexOf('/') + 1) || wsRoot)}</span>
    </div>
    <div class="branch-inner"></div>
  </div>`);
  root.dataset.path = wsRoot;
  const inner = root.querySelector('.branch-inner');
  entries.forEach((e) => inner.appendChild(e.kind === 'dir' ? buildFolder(e) : buildFile(e)));
  tree.appendChild(root);
  wireFolder(root.querySelector('.node.folder'));
}

// first expand of a folder fetches its children once and caches them
async function loadBranchChildren(branch) {
  const path = branch.dataset.path;
  if (!path || treeCache.has(path)) return;
  treeCache.set(path, []);                       // in-flight marker
  let entries;
  try { entries = await invoke('list_dir', { path }); }
  catch { treeCache.delete(path); return; }
  if (!treeCache.has(path)) return;              // workspace switched meanwhile
  treeCache.set(path, entries);
  const inner = branch.querySelector('.branch-inner');
  entries.forEach((e) => inner.appendChild(e.kind === 'dir' ? buildFolder(e) : buildFile(e)));
}

// open a file from the tree / search / git list: read -> buffer -> tab -> activate
async function openPath(path, line = null) {
  if (!TAURI || !window.Engine) return;
  const existing = tabById(path);
  if (existing) {
    if (state.screen !== 'editor') setScreen('editor');
    activateTab(path);
    if (line != null) window.Engine.reveal(line, 0);
    return;
  }
  let text;
  try { text = await invoke('read_file', { path }); }
  catch { return; }                              // unreadable — ignore
  const name = path.slice(path.lastIndexOf('/') + 1);
  window.Engine.open(path, name, langFor(name), text);
  ensureTab(path, name);
  if (state.screen !== 'editor') setScreen('editor');
  activateTab(path);
  if (line != null) window.Engine.reveal(line, 0);
  scheduleSessionSave();
}

// welcome screen / palette — pick a directory and mount it as the workspace
async function openFolder() {
  if (!TAURI) { setScreen('editor'); return; }   // browser: plain mock behavior
  let root;
  try { root = await invoke('open_folder'); } catch { return; }
  if (!root) return;                             // dialog cancelled
  wsRoot = root;
  try { localStorage.setItem('tencode-root', root); } catch { /* private mode */ }
  treeCache.clear();
  gitMap = {};
  $('.tabbar').innerHTML = '';
  window.Engine?.reset();
  if (edNotice) edNotice.hidden = true;
  state.activeTab = null;
  let entries;
  try { entries = await invoke('list_dir', { path: wsRoot }); }
  catch { entries = []; }
  treeCache.set(wsRoot, entries);
  renderTree();
  refreshGit();
  setScreen('editor');
  scheduleSessionSave();
}

/* ---------------------------------------------------------------- panel */

$$('.ptab').forEach((t) => t.addEventListener('click', () => {
  state.panelTab = t.dataset.ptab;
  state.panelOpen = true;
  $$('.ptab').forEach((x) => x.classList.toggle('active', x === t));
  $$('.panel-body [data-pv]').forEach((p) => { p.hidden = p.dataset.pv !== state.panelTab; });
  apply();
}));

/* -------------------------------------------------------------- resizers */

function makeResizer(node, axis, onMove) {
  node.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    node.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging');
    document.body.dataset.drag = axis;
    const move = (ev) => onMove(ev);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', () => {
      node.removeEventListener('pointermove', move);
      document.body.classList.remove('dragging');
      delete document.body.dataset.drag;
    }, { once: true });
  });
}

makeResizer($('[data-resize="sidebar"]'), 'col', (ev) => {
  const w = Math.min(420, Math.max(180, ev.clientX - 44));
  html.style.setProperty('--w-sidebar', `${w}px`);
});

makeResizer($('[data-resize="panel"]'), 'row', (ev) => {
  const h = Math.min(window.innerHeight - 200, Math.max(120, window.innerHeight - ev.clientY - 22));
  html.style.setProperty('--h-panel', `${h}px`);
});

/* ============================================================ palette === */

const scrim = $('#scrim');
const palette = $('#palette');
const palInput = $('#pal-input');
const palResults = $('#pal-results');
const palMode = $('#pal-mode');
let palItems = [];
let palIndex = 0;

/* ------------------------------------------------------------ mock data */

const COMMANDS = [
  { g: 'File', icon: 'i-plus', t: 'New File', d: 'Create an empty file in the workspace', k: 'new', act: 'newFile' },
  { g: 'File', icon: 'i-folder', t: 'Open Folder…', d: 'Open a project directory', k: 'open', act: 'openFolder' },
  { g: 'File', icon: 'i-file', t: 'Save', d: 'Save the active editor', k: 'save', act: 'noop' },
  { g: 'File', icon: 'i-file', t: 'Save All', d: 'Save every modified editor', act: 'saveAll' },
  { g: 'File', icon: 'i-x', t: 'Close Tab', d: 'Close the active editor', k: 'close', act: 'closeTab' },
  { g: 'View', icon: 'i-command', t: 'Command Palette', d: 'Run any command', k: 'paletteSP', act: 'noop' },
  { g: 'View', icon: 'i-search', t: 'Quick Open…', d: 'Go to file', k: 'files', act: 'quickOpen' },
  { g: 'View', icon: 'i-files', t: 'Toggle Sidebar', d: 'Show or hide the file tree', k: 'sidebar', act: 'toggleSidebar' },
  { g: 'View', icon: 'i-zap', t: 'Toggle Zen Mode', d: 'Editor only — the chrome disappears', k: 'zen', act: 'toggleZen' },
  { g: 'View', icon: 'i-terminal', t: 'Toggle Terminal', d: 'Show or hide the bottom panel', k: 'terminal', act: 'togglePanel' },
  { g: 'View', icon: 'i-search', t: 'Search in Project', d: 'Find text across files', k: 'search', act: 'showSearch' },
  { g: 'View', icon: 'i-gear', t: 'Open Settings', d: 'Theme, editor and files', k: 'settings', act: 'openSettings' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Dark', d: 'Warm neutral, soft amber accent', act: 'themeDark' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Light', d: 'Paper-like, soft daylight', act: 'themeLight' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Midnight', d: 'Cool blue-gray, deep focus', act: 'themeMidnight' },
  { g: 'Git', icon: 'i-git-branch', t: 'Commit…', d: 'Stage and commit changes', act: 'showGit' },
  { g: 'Git', icon: 'i-git-branch', t: 'Pull', d: 'Fetch and merge from origin', act: 'noop' },
  { g: 'Git', icon: 'i-git-branch', t: 'Push', d: 'Publish commits to origin', act: 'noop' },
  { g: 'Terminal', icon: 'i-terminal', t: 'New Terminal', d: 'Spawn a shell in the project root', k: 'terminal', act: 'togglePanel' },
  { g: 'Terminal', icon: 'i-terminal', t: 'Clear Terminal', d: 'Reset the scrollback', act: 'clearTerm' },
  { g: 'Developer', icon: 'i-zap', t: 'Toggle Welcome Screen', d: 'Preview the empty state', act: 'toggleWelcome' },
  { g: 'Developer', icon: 'i-command', t: 'Toggle Window Controls', d: 'Switch between macOS and Linux titlebar', act: 'toggleControls' },
  { g: 'Developer', icon: 'i-history', t: 'Reset Mock State', d: 'Restore the default layout', act: 'resetState' },
];

const FILES = [
  { name: 'main.rs', path: 'src', icon: 'i-file', recent: true },
  { name: 'lib.rs', path: 'src', icon: 'i-file', recent: true },
  { name: 'tauri.conf.json', path: '', icon: 'i-json', recent: true },
  { name: 'app.rs', path: 'src', icon: 'i-file' },
  { name: 'main.rs', path: 'src-tauri/src', icon: 'i-file' },
  { name: 'lib.rs', path: 'src-tauri/src', icon: 'i-file' },
  { name: 'default.json', path: 'src-tauri/capabilities', icon: 'i-json' },
  { name: 'build.rs', path: 'src-tauri', icon: 'i-file' },
  { name: 'Cargo.toml', path: 'src-tauri', icon: 'i-file' },
  { name: 'Cargo.toml', path: '', icon: 'i-file' },
  { name: 'package.json', path: '', icon: 'i-json' },
  { name: 'index.html', path: '', icon: 'i-file' },
  { name: 'styles.css', path: '', icon: 'i-file' },
  { name: 'app.js', path: '', icon: 'i-file' },
  { name: 'README.md', path: '', icon: 'i-file' },
];

// real project files for Quick Open (Tauri) — refreshed on every open
let projectFiles = null;
let projectFilesKey = null;
async function loadProjectFiles() {
  if (!TAURI || !wsRoot) return;
  try {
    const paths = await invoke('list_files', { root: wsRoot });
    projectFiles = paths.map((full) => {
      const name = full.slice(full.lastIndexOf('/') + 1);
      const rel = full.startsWith(wsRoot + '/') ? full.slice(wsRoot.length + 1) : full;
      const dir = rel.slice(0, rel.lastIndexOf('/'));
      return { name, path: dir, full, icon: extOf(name) === 'json' ? 'i-json' : 'i-file', real: true };
    });
  } catch { projectFiles = []; }
  projectFilesKey = wsRoot;
}
// mock list in the browser, real list once Tauri has loaded one
const quickOpenFiles = () => (TAURI && wsRoot && projectFiles !== null ? projectFiles : FILES);
const isRecentFile = (f, openPaths) => (f.real ? openPaths.includes(f.full) : f.recent);

/* -------------------------------------------------------------- helpers */

// subsequence fuzzy match → { score, idxs } or null
function fuzzy(q, text) {
  const t = text.toLowerCase();
  const s = q.toLowerCase();
  let ti = 0, score = 0, prev = -2;
  const idxs = [];
  for (const ch of s) {
    const i = t.indexOf(ch, ti);
    if (i < 0) return null;
    idxs.push(i);
    score += 1;
    if (i === prev + 1) score += 3;
    if (i === 0 || /[\s/._>-]/.test(t[i - 1])) score += 2;
    prev = i;
    ti = i + 1;
  }
  return { score, idxs };
}

function hl(text, idxs) {
  if (!idxs || !idxs.length) return esc(text);
  const set = new Set(idxs);
  let out = '', buf = '';
  for (let i = 0; i < text.length; i++) {
    if (set.has(i)) {
      if (buf) { out += esc(buf); buf = ''; }
      out += `<b class="hl">${esc(text[i])}</b>`;
    } else buf += text[i];
  }
  return out + esc(buf);
}

/* --------------------------------------------------------------- render */

function renderPalette() {
  const q = palInput.value.trim();
  palResults.innerHTML = '';
  palItems = [];

  if (state.overlay === 'commands') {
    let list;
    if (!q) {
      list = COMMANDS.map((c) => ({ ...c, hlT: esc(c.t) }));
    } else {
      list = COMMANDS
        .map((c) => { const m = fuzzy(q, c.t); return m && { ...c, m, hlT: hl(c.t, m.idxs) }; })
        .filter(Boolean)
        .sort((a, b) => b.m.score - a.m.score);
    }
    let lastGroup = null;
    list.forEach((c) => {
      if (!q && c.g !== lastGroup) {
        palResults.appendChild(el(`<div class="pal-group">${c.g}</div>`));
        lastGroup = c.g;
      }
      palItems.push(commandRow(c));
    });
  } else if (!q) {
    const files = quickOpenFiles();
    const openPaths = $$('.tab').map((t) => t.dataset.tab);
    const recents = files.filter((f) => isRecentFile(f, openPaths));
    const rest = files.filter((f) => !isRecentFile(f, openPaths));
    if (recents.length) {
      palResults.appendChild(el(`<div class="pal-group">Recent</div>`));
      recents.forEach((f) => palItems.push(fileRow(f, esc(f.name), esc(f.path))));
    }
    palResults.appendChild(el(`<div class="pal-group">Project</div>`));
    rest.forEach((f) => palItems.push(fileRow(f, esc(f.name), esc(f.path))));
  } else {
    quickOpenFiles()
      .map((f) => {
        const m = fuzzy(q, `${f.name} ${f.path}`);
        if (!m) return null;
        const n = f.name.length;
        return {
          f,
          score: m.score,
          hlName: hl(f.name, m.idxs.filter((i) => i < n)),
          hlPath: hl(f.path, m.idxs.filter((i) => i >= n).map((i) => i - n - 1)),
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)
      .forEach(({ f, hlName, hlPath }) => palItems.push(fileRow(f, hlName, hlPath)));
  }

  if (!palItems.length) {
    palResults.appendChild(el(`<div class="pal-empty">${state.overlay === 'files' ? 'No matching files' : 'No matching commands'}</div>`));
  }
  palIndex = 0;
  paintPal();
}

function commandRow(c) {
  const row = el(`<div class="pal-row" role="option">
    <svg class="icon pr-icon"><use href="#${c.icon}"/></svg>
    <span class="pr-title">${c.hlT}</span>
    <span class="pr-desc">${c.d}</span>
    ${c.k ? `<kbd class="kbd">${KB[state.platform][c.k]}</kbd>` : ''}
  </div>`);
  row._item = c;
  palResults.appendChild(row);
  return row;
}

function fileRow(f, hlName, hlPath) {
  const row = el(`<div class="pal-row" role="option">
    <svg class="icon pr-icon"><use href="#${f.icon}"/></svg>
    <span class="pr-title">${hlName}</span>
    <span class="pr-desc">${hlPath ? `${hlPath}/` : 'project root'}</span>
  </div>`);
  row._item = f;
  palResults.appendChild(row);
  return row;
}

function paintPal() {
  palItems.forEach((r, i) => r.classList.toggle('sel', i === palIndex));
  palItems[palIndex]?.scrollIntoView({ block: 'nearest' });
}

function movePal(d) {
  if (!palItems.length) return;
  palIndex = (palIndex + d + palItems.length) % palItems.length;
  paintPal();
}

function runPal(i) {
  const row = palItems[i];
  if (!row) { closePalette(); return; }
  const item = row._item;
  closePalette();
  if (item.full) { openPath(item.full); return; }   // real project file
  if (item.name !== undefined) { // mock file row
    const tab = TAB_FOR_FILE[item.name];
    if (tab) activateTab(tab);
    return;
  }
  ACTIONS[item.act]?.();
}

/* ------------------------------------------------------------- actions */

const ACTIONS = {
  noop: () => {},
  newFile: newUntitled,
  saveAll: () => window.Engine?.saveAll(),
  openFolder,
  quickOpen: () => {
    openPalette('files');
    if (TAURI && wsRoot) {
      projectFiles = null;    // refresh on every open — the list is cheap
      loadProjectFiles().then(() => { if (state.overlay === 'files') renderPalette(); });
    }
  },
  toggleSidebar,
  toggleZen,
  togglePanel,
  showSearch: () => showView('search'),
  showGit: () => showView('git'),
  openSettings: () => setScreen('settings'),
  themeDark: () => setTheme('dark'),
  themeLight: () => setTheme('light'),
  themeMidnight: () => setTheme('midnight'),
  closeTab: () => $('.tab.active .tab-close')?.click(),
  clearTerm: () => { $$('.pterm .tl').forEach((n, i) => { if (i > 0) n.remove(); }); },
  toggleWelcome: () => setScreen(state.screen === 'welcome' ? 'editor' : 'welcome'),
  toggleControls: () => { state.platform = state.platform === 'mac' ? 'linux' : 'mac'; apply(); },
  resetState: () => {
    if (TAURI) return;   // dev-only mock reset — meaningless against the real backend
    Object.assign(state, {
      screen: 'editor', view: 'explorer', sidebarOpen: true, zen: false,
      panelOpen: false, panelTab: 'terminal', overlay: null, fs: 13.5, activeTab: 'main-rs',
    });
    html.style.removeProperty('--w-sidebar');
    html.style.removeProperty('--h-panel');
    $('#fs-value').textContent = '13.5';
    html.style.setProperty('--fs-code', '13.5px');
    window.Engine?.reset();
    activateTab('main-rs');
    apply();
  },
};

/* ------------------------------------------------------- open / close */

function openPalette(mode) {
  state.overlay = mode;
  palInput.value = '';
  palInput.placeholder = mode === 'files' ? 'Search files by name…' : 'Type a command…';
  palMode.textContent = mode === 'files' ? 'Files' : 'Command';
  $('#pal-mode-icon use').setAttribute('href', mode === 'files' ? '#i-search' : '#i-command');
  palette.hidden = false;
  scrim.hidden = false;
  requestAnimationFrame(() => { palette.classList.add('open'); scrim.classList.add('open'); });
  renderPalette();
  palInput.focus();
}

function closePalette() {
  if (!state.overlay) return;
  state.overlay = null;
  palette.classList.remove('open');
  scrim.classList.remove('open');
  setTimeout(() => { palette.hidden = true; scrim.hidden = true; }, 150);
  palInput.blur();
  if (state.screen === 'editor') window.Engine?.focus();
}

palInput.addEventListener('input', renderPalette);
scrim.addEventListener('click', closePalette);

palResults.addEventListener('click', (e) => {
  const row = e.target.closest('.pal-row');
  if (row) runPal(palItems.indexOf(row));
});
palResults.addEventListener('pointermove', (e) => {
  const row = e.target.closest('.pal-row');
  if (row) { palIndex = palItems.indexOf(row); paintPal(); }
});

$('#tb-palette').addEventListener('click', () => openPalette('commands'));

/* =========================================================== search === */

const sInput = $('#search-input');
let optCase = false;
let searchTimer = null;
let searchSeq = 0;          // guards against out-of-order async results

// mock provider — in Tauri this comes from invoke('search_project', { query })
const SEARCH_DATA = [
  { file: 'src/main.rs', icon: 'i-file', lines: [
    { n: 4, t: '/// Single source of truth for one editor session.' },
    { n: 7, t: 'pub struct Session {' },
    { n: 21, t: "pub async fn save_session(&self, state: State<'_, App>) -> Result<(), Error> {" },
    { n: 22, t: 'let session = Session {' },
    { n: 30, t: 'let path = self.root.join(".tencode/session.json");' },
  ]},
  { file: 'src-tauri/src/lib.rs', icon: 'i-file', lines: [
    { n: 14, t: 'if let Some(session) = app.load_session() {' },
  ]},
];

// search hits deep-link into the editor buffers
const TAB_FOR_PATH = { 'src/main.rs': 'main-rs', 'src-tauri/src/lib.rs': 'lib-rs' };

function markText(text, positions, len) {
  let out = '', last = 0;
  positions.forEach((p) => {
    out += esc(text.slice(last, p)) + '<mark>' + esc(text.slice(p, p + len)) + '</mark>';
    last = p + len;
  });
  return out + esc(text.slice(last));
}

// every occurrence of the query in one line, honoring the case toggle
function findPositions(text, q) {
  const hay = optCase ? text : text.toLowerCase();
  const needle = optCase ? q : q.toLowerCase();
  const pos = [];
  let idx = hay.indexOf(needle);
  while (idx >= 0) { pos.push(idx); idx = hay.indexOf(needle, idx + needle.length); }
  return pos;
}

function renderSearch() {
  const q = sInput.value;
  const out = $('#search-results');
  const summary = $('#sr-summary');
  out.innerHTML = '';

  if (!q) {
    let total = 0;
    SEARCH_DATA.forEach((g) => {
      total += g.lines.length;
      out.appendChild(el(`<div class="sr-file"><svg class="icon chev"><use href="#i-chevron"/></svg><svg class="icon ficon"><use href="#${g.icon}"/></svg><span class="nname">${g.file}</span><span class="cnt">${g.lines.length}</span></div>`));
      g.lines.forEach((l) => out.appendChild(el(`<div class="sr-row" data-tab="${TAB_FOR_PATH[g.file] || ''}" data-ln="${l.n}"><span class="sr-ln">${l.n}</span><span class="sr-text">${esc(l.t)}</span></div>`)));
    });
    summary.textContent = `${total} results in ${SEARCH_DATA.length} files`;
    return;
  }

  let total = 0;
  const groups = [];
  SEARCH_DATA.forEach((g) => {
    const rows = [];
    g.lines.forEach((l) => {
      const pos = findPositions(l.t, q);
      if (pos.length) { total += pos.length; rows.push({ n: l.n, html: markText(l.t, pos, q.length) }); }
    });
    if (rows.length) groups.push({ file: g.file, icon: g.icon, rows });
  });

  groups.forEach((g) => {
    out.appendChild(el(`<div class="sr-file"><svg class="icon chev"><use href="#i-chevron"/></svg><svg class="icon ficon"><use href="#${g.icon}"/></svg><span class="nname">${g.file}</span><span class="cnt">${g.rows.length}</span></div>`));
    g.rows.forEach((r) => out.appendChild(el(`<div class="sr-row" data-tab="${TAB_FOR_PATH[g.file] || ''}" data-ln="${r.n}"><span class="sr-ln">${r.n}</span><span class="sr-text">${r.html}</span></div>`)));
  });
  summary.textContent = `${total} results in ${groups.length} files`;
}

// Tauri: backend search grouped per file, rendered like the mock
async function runTauriSearch() {
  const seq = ++searchSeq;
  const q = sInput.value;
  const out = $('#search-results');
  const summary = $('#sr-summary');
  if (!wsRoot || !q) { out.innerHTML = ''; summary.textContent = '0 results in 0 files'; return; }
  let hits;
  try { hits = await invoke('search_project', { root: wsRoot, query: q, caseSensitive: optCase }); }
  catch { return; }
  if (seq !== searchSeq) return;                 // a newer query superseded this one

  const groups = [];
  const byPath = new Map();
  hits.forEach((h) => {
    if (!byPath.has(h.path)) {
      const g = { path: h.path, icon: iconFor(h.path.slice(h.path.lastIndexOf('/') + 1)), rows: [] };
      byPath.set(h.path, g);
      groups.push(g);
    }
    const pos = findPositions(h.text, q);
    byPath.get(h.path).rows.push({ n: h.line, html: pos.length ? markText(h.text, pos, q.length) : esc(h.text) });
  });

  out.innerHTML = '';
  groups.forEach((g) => {
    out.appendChild(el(`<div class="sr-file"><svg class="icon chev"><use href="#i-chevron"/></svg><svg class="icon ficon"><use href="#${g.icon}"/></svg><span class="nname">${esc(g.path)}</span><span class="cnt">${g.rows.length}</span></div>`));
    g.rows.forEach((r) => out.appendChild(el(`<div class="sr-row" data-tab="${esc(g.path)}" data-ln="${r.n}"><span class="sr-ln">${r.n}</span><span class="sr-text">${r.html}</span></div>`)));
  });
  summary.textContent = `${hits.length} results in ${groups.length} files`;
}

sInput.addEventListener('input', () => {
  if (!TAURI) { renderSearch(); return; }
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runTauriSearch, 250);
});
$('#search-results').addEventListener('click', (e) => {
  const row = e.target.closest('.sr-row');
  if (!row || !row.dataset.tab) return;
  if (TAURI) { openPath(row.dataset.tab, Number(row.dataset.ln)); return; }
  activateTab(row.dataset.tab);
  window.Engine?.reveal(Number(row.dataset.ln), 0);
});
$('#opt-case').addEventListener('click', (e) => {
  optCase = !optCase;
  e.currentTarget.classList.toggle('on', optCase);
  if (TAURI) runTauriSearch(); else renderSearch();
});
$('#search-replace-toggle').addEventListener('click', () =>
  $('.side-view[data-sv="search"]').classList.toggle('show-replace'));

/* ============================================= tauri: git & session === */

// source control pane + tree dots; runs when the view opens and on boot
async function refreshGit() {
  if (!TAURI || !wsRoot) return;
  let changes;
  try { changes = await invoke('git_status', { root: wsRoot }); }
  catch { return; }                              // not a repo / backend error
  gitMap = {};
  changes.forEach((c) => { gitMap[c.path] = c.status; });
  const list = $('.git-list');
  list.innerHTML = '';
  changes.forEach((c) => {
    const name = c.path.slice(c.path.lastIndexOf('/') + 1);
    const n = el(`<div class="node file" role="treeitem">
      <span class="tw"></span><svg class="icon ficon"><use href="#${iconFor(name)}"/></svg>
      <span class="nname">${esc(name)}</span>${gitDotHtml(c.path)}
    </div>`);
    n.dataset.path = c.path;
    n.title = toAbs(c.path);
    n.addEventListener('click', () => openPath(toAbs(c.path)));
    list.appendChild(n);
  });
  const count = $('.git-sec .sr-count');
  if (count) count.textContent = String(changes.length);
  refreshTreeDots();
}

let sessionTimer = null;

// debounced persistence after any tab open / close / activate
function scheduleSessionSave() {
  if (!TAURI || !wsRoot) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    const tabs = $$('.tab').map((t) => t.dataset.tab);
    const idx = tabs.indexOf(state.activeTab);
    invoke('save_session', {
      root: wsRoot,
      session: { version: 1, tabs, activeTab: idx < 0 ? 0 : idx },
    }).catch(() => {});
  }, 500);
}

// reopen the persisted tabs (missing files are skipped)
async function restoreSession() {
  let session;
  try { session = await invoke('load_session', { root: wsRoot }); } catch { return; }
  if (!session || !Array.isArray(session.tabs)) return;
  for (const p of session.tabs) {
    if (typeof p !== 'string' || !p) continue;
    try {
      const text = await invoke('read_file', { path: p });
      const name = p.slice(p.lastIndexOf('/') + 1);
      window.Engine?.open(p, name, langFor(name), text);
      ensureTab(p, name);
    } catch { /* missing file — skip that tab */ }
  }
  const activePath = session.tabs[session.activeTab];
  const pick = (activePath && tabById(activePath)) ? activePath : $('.tab')?.dataset.tab;
  if (pick) activateTab(pick);
}

// startup: mount the stored root, render the tree, restore tabs — or welcome
async function bootTauri() {
  if (!wsRoot) { setScreen('welcome'); return; }
  let entries;
  try { entries = await invoke('list_dir', { path: wsRoot }); }
  catch {
    wsRoot = null;                               // stored root vanished
    try { localStorage.removeItem('tencode-root'); } catch { /* private mode */ }
    setScreen('welcome');
    return;
  }
  treeCache.set(wsRoot, entries);
  renderTree();
  refreshGit();
  await restoreSession();
  setScreen('editor');
}

/* ========================================================== settings === */

function setTheme(t) {
  state.theme = t;
  try { localStorage.setItem('tencode-theme', t); } catch { /* private mode */ }
  apply();
}

$$('.theme-card').forEach((c) => c.addEventListener('click', () => setTheme(c.dataset.themeSet)));

$$('.sw').forEach((s) => s.addEventListener('click', () => {
  const on = s.classList.toggle('on');
  s.setAttribute('aria-checked', on);
  if (s.id === 'sw-guides') app.classList.toggle('no-guides', !on);
  if (s.id === 'sw-liga') $$('.code').forEach((c) =>
    c.style.fontFeatureSettings = on ? '"calt" 1, "liga" 1' : '"calt" 0, "liga" 0');
}));

$$('#fs-dec, #fs-inc').forEach((b) => b.addEventListener('click', () => {
  state.fs = Math.min(18, Math.max(11, state.fs + (b.id === 'fs-inc' ? 0.5 : -0.5)));
  html.style.setProperty('--fs-code', `${state.fs}px`);
  $('#fs-value').textContent = state.fs.toFixed(1);
  window.Engine?.relayout();
}));

/* ======================================================= keybindings === */

window.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();

  // palette is open → it owns the keyboard
  if (state.overlay) {
    if (e.key === 'Escape') { e.preventDefault(); closePalette(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); movePal(1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); movePal(-1); return; }
    if (e.key === 'Enter') { e.preventDefault(); runPal(palIndex); return; }
    if (mod && !e.shiftKey && key === 'p') { e.preventDefault(); closePalette(); openPalette('files'); return; }
    if (mod && e.shiftKey && key === 'p') { e.preventDefault(); closePalette(); openPalette('commands'); return; }
    return; // typing goes to the input
  }

  // app-level shortcuts
  if (mod && e.shiftKey && key === 'p') { e.preventDefault(); openPalette('commands'); return; }
  if (mod && !e.shiftKey && key === 'k') { e.preventDefault(); openPalette('commands'); return; }
  if (mod && !e.shiftKey && key === 'p') { e.preventDefault(); openPalette('files'); return; }
  if (mod && key === 'b') { e.preventDefault(); toggleSidebar(); return; }
  if (mod && e.shiftKey && key === 'z') { e.preventDefault(); toggleZen(); return; }
  if (mod && e.key === '`') { e.preventDefault(); togglePanel(); return; }
  if (mod && e.shiftKey && key === 'f') { e.preventDefault(); showView('search'); return; }
  if (mod && e.key === ',') { e.preventDefault(); setScreen('settings'); return; }
  // file commands — every branch preventDefaults so the webview never acts on them
  if (mod && e.shiftKey && key === 's') { e.preventDefault(); window.Engine?.saveAll(); return; }
  if (mod && key === 's') { e.preventDefault(); window.Engine?.save(); return; }
  if (mod && key === 'n') { e.preventDefault(); newUntitled(); return; }             // browser: in-memory buffer too
  if (mod && key === 'w') { e.preventDefault(); closeTab($('.tab.active')); return; }
  if (mod && key === 'o') { e.preventDefault(); if (TAURI) openFolder(); return; }   // browser: swallow only

  // hidden dev toggles: Alt+1…8 jump straight to each screen
  if (e.altKey && !mod && /^[1-8]$/.test(e.key)) {
    const n = Number(e.key);
    if (n === 1) setScreen('editor');
    if (n === 2) openPalette('commands');
    if (n === 3) openPalette('files');
    if (n === 4) toggleZen();
    if (n === 5) togglePanel();
    if (n === 6) showView('search');
    if (n === 7) setScreen('settings');
    if (n === 8) setScreen(state.screen === 'welcome' ? 'editor' : 'welcome');
  }
});

/* ============================================================== rail === */

$$('.rail-btn').forEach((b) => b.addEventListener('click', () => {
  const v = b.dataset.view;
  if (v === 'settings') { setScreen(state.screen === 'settings' ? 'editor' : 'settings'); return; }
  if (state.screen !== 'editor' || state.view !== v) { showView(v); return; }
  toggleSidebar(); // clicking the active view toggles the sidebar
}));

/* ================================================== misc wiring ======= */

$$('.w-recent-row, [data-act="open-folder"]').forEach((b) =>
  b.addEventListener('click', () => openFolder()));
$('[data-act="clone"]')?.addEventListener('click', () => {});
$$('[data-act="git-view"]').forEach((b) => b.addEventListener('click', () => showView('git')));
$$('[data-act="problems"]').forEach((b) => b.addEventListener('click', () => {
  state.panelOpen = true;
  state.panelTab = 'problems';
  $$('.ptab').forEach((x) => x.classList.toggle('active', x.dataset.ptab === 'problems'));
  $$('.panel-body [data-pv]').forEach((p) => { p.hidden = p.dataset.pv !== 'problems'; });
  apply();
}));

/* ---------------------------------------------------- editor notice bar */

const edNotice = $('#ed-notice');

window.addEventListener('engine:notice', (e) => {
  if (!edNotice) return;
  $('.ed-notice-text', edNotice).textContent = e.detail.text || '';
  edNotice.dataset.kind = e.detail.kind === 'block' ? 'block' : 'warn';
  edNotice.hidden = false;
});

$('.ed-notice-x', edNotice)?.addEventListener('click', () => {
  edNotice.hidden = true;
  window.Engine?.dismissNotice();   // stays hidden for this buffer session
});

/* ---------------------------------------------------- window controls */

// frameless titlebar buttons: real window ops under Tauri, no-ops in browser
$$('[data-act^="win-"]').forEach((b) => b.addEventListener('click', () => {
  if (!TAURI) return;
  const win = TAURI.window.getCurrentWindow();
  if (b.dataset.act === 'win-min') win.minimize();
  else if (b.dataset.act === 'win-max') win.toggleMaximize();
  else if (b.dataset.act === 'win-close') win.close();
}));
// keep control clicks out of the titlebar drag region
$('.win-controls')?.addEventListener('mousedown', (e) => e.stopPropagation());

/* ================================================================ init */

try {
  const t = localStorage.getItem('tencode-theme');
  if (t && ['dark', 'light', 'midnight'].includes(t)) state.theme = t;
} catch { /* private mode */ }

if (window.Engine) {
  Engine.onSel = ({ line, col }) => {
    $('#sb-pos span').textContent = `Ln ${line}, Col ${col}`;
  };
  // untitled buffers under Tauri ask for a path first, then take the normal save path
  const engineSave = Engine.save.bind(Engine);
  Engine.save = async () => {
    const id = Engine.activeId;
    if (!TAURI || !id || !id.startsWith('untitled:')) return engineSave();
    const name = tabById(id)?.querySelector('.tab-name')?.textContent || 'Untitled';
    const p = await invoke('save_file_dialog', { defaultName: name }).catch(() => null);
    if (!p || tabById(p)) return;              // dialog cancelled, or that path is already open
    rekeyTab(id, p);
    return engineSave();
  };
}

if (TAURI) {
  // drop the mock chrome and boot against the real backend (or the welcome screen)
  $('.tree').innerHTML = '';
  $('.tabbar').innerHTML = '';
  state.activeTab = null;
  sInput.value = '';
  $('#sr-summary').textContent = '0 results in 0 files';
  apply();
  bootTauri();
} else {
  renderSearch();
  activateTab('main-rs');
  apply();

  // bring the mock cursor row into view once layout settles
  requestAnimationFrame(() => $('.line[data-ln="24"]')?.scrollIntoView({ block: 'center' }));
}
