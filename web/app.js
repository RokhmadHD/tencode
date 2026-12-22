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
     set_root(path)                              -> canonical root (confines file ops)
     create_entry / rename_entry / delete_entry / duplicate_entry
     reveal_in_file_manager(path)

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
let branchInfo = null;   // last git_branches result while inside a repo (null = hidden indicator)
let branchGen = 0;       // anti-stale token for refreshBranch
let palHideTimer = null; // pending hide of the palette after close (cleared when it reopens)
let wsRoot = null;   // absolute workspace root (Tauri only)
try { if (TAURI) wsRoot = localStorage.getItem('tencode-root'); } catch { /* private mode */ }

const extOf = (n) => { const i = n.lastIndexOf('.'); return i < 0 ? '' : n.slice(i + 1).toLowerCase(); };
const langFor = (n) => (window.Engine?.detectLang ? window.Engine.detectLang(n) : 'plain');
const iconFor = (name) => (extOf(name) === 'json' ? 'i-json' : 'i-file');

/* ---------------------------------------------------------------- state */

const THEMES = ['dark', 'light', 'midnight', 'nord', 'rose', 'forest', 'graphite', 'dawn'];
const NAV_HISTORY_MAX = 100;
const state = {
  screen: 'editor',     // 'editor' | 'settings' | 'welcome'
  view: 'explorer',     // sidebar view while screen === 'editor'
  sidebarOpen: true,
  zen: false,
  panelOpen: false,
  panelTab: 'terminal',
  overlay: null,        // null | 'commands' | 'files' | 'branches' | 'branch-name'
  theme: 'dark',        // id di THEMES
  platform: 'linux',    // 'linux' | 'mac'
  fs: 13.5,
  activeTab: 'main-rs',
  selPath: null,        // file tree selection (Tauri): absolute path or null
  navHistory: [],       // [{path, line, col}] navigation history stack
  navIndex: -1,         // current position in navHistory
  tabMRU: [],           // paths in MRU (most recently used) order
  contextPaths: new Set(), // paths selected for AI context (Ctrl+Click on tree)
};

const html = document.documentElement;
const app = $('#app');

const KB = {
  linux: {
    palette: 'Ctrl K', paletteSP: 'Ctrl ⇧ P', files: 'Ctrl P', sidebar: 'Ctrl B',
    zen: 'Ctrl ⇧ Z', terminal: 'Ctrl `', search: 'Ctrl ⇧ F', settings: 'Ctrl ,',
    new: 'Ctrl N', open: 'Ctrl O', save: 'Ctrl S', close: 'Ctrl W',
    comment: 'Ctrl /', dupDown: 'Shift Alt ↓', dupUp: 'Shift Alt ↑', moveUp: 'Alt ↑', moveDown: 'Alt ↓',
    delLine: 'Ctrl ⇧ K', lineBelow: 'Ctrl Enter', lineAbove: 'Ctrl ⇧ Enter', selLine: 'Ctrl L',
    find: 'Ctrl F', replace: 'Ctrl H', gotoLine: 'Ctrl G', gotoSymbol: 'Ctrl ⇧ O',
    zoomIn: 'Ctrl +', zoomOut: 'Ctrl -', zoomReset: 'Ctrl 0',
    newTerm: 'Ctrl ⇧ `',
    splitRight: 'Ctrl \\', moveTab: 'Ctrl ⇧ \\', focusNext: 'F6', focusPrev: 'Shift F6',
    focusG1: 'Ctrl 1', focusG2: 'Ctrl 2', focusG3: 'Ctrl 3', focusG4: 'Ctrl 4',
    focusDir: 'Ctrl Alt ←↑↓→',
    navBack: 'Alt ←', navForward: 'Alt →',
    suggest: 'Ctrl Space',
    prevTab: 'Ctrl Tab', nextTab: 'Ctrl ⇧ Tab',
    aiToggle: 'Ctrl ⇧ A', aiExplain: 'Ctrl ⇧ E', aiRefactor: 'Ctrl ⇧ R', aiFix: 'Ctrl ⇧ F',
  },
  mac: {
    palette: '⌘ K', paletteSP: '⌘⇧ P', files: '⌘ P', sidebar: '⌘ B',
    zen: '⌘⇧ Z', terminal: '⌃ `', search: '⌘⇧ F', settings: '⌘ ,',
    new: '⌘ N', open: '⌘ O', save: '⌘ S', close: '⌘ W',
    comment: '⌘ /', dupDown: '⇧⌥ ↓', dupUp: '⇧⌥ ↑', moveUp: '⌥ ↑', moveDown: '⌥ ↓',
    delLine: '⌘⇧ K', lineBelow: '⌘ Enter', lineAbove: '⌘⇧ Enter', selLine: '⌘ L',
    find: '⌘ F', replace: '⌘ H', gotoLine: '⌘ G', gotoSymbol: '⌘⇧ O',
    zoomIn: '⌘ +', zoomOut: '⌘ -', zoomReset: '⌘ 0',
    newTerm: '⌃ ⇧ `',
    splitRight: '⌘ \\', moveTab: '⌘⇧ \\', focusNext: 'F6', focusPrev: '⇧ F6',
    focusG1: '⌘ 1', focusG2: '⌘ 2', focusG3: '⌘ 3', focusG4: '⌘ 4',
    focusDir: '⌘⌥ ←↑↓→',
    navBack: '⌥ ←', navForward: '⌥ →',
    suggest: '⌃ Space',
    prevTab: '⌃ Tab', nextTab: '⌃⇧ Tab',
    aiToggle: '⌘⇧ A', aiExplain: '⌘⇧ E', aiRefactor: '⌘⇧ R', aiFix: '⌘⇧ F',
  },
};

/* Settings > Keyboard shortcuts. Built from KB so the list can never drift from
   the real bindings; labels only, nothing is rebindable. */
const SHORTCUT_GROUPS = [
  ['General', [
    ['palette', 'Command palette'], ['paletteSP', 'Command palette (alternate)'],
    ['files', 'Quick open file'], ['search', 'Search project'],
    ['settings', 'Settings'], ['sidebar', 'Toggle sidebar'], ['zen', 'Zen mode'],
  ]],
  ['File', [
    ['new', 'New file'], ['open', 'Open folder'], ['save', 'Save'], ['close', 'Close tab'],
  ]],
  ['Edit', [
    ['find', 'Find in file'], ['replace', 'Replace in file'], ['comment', 'Toggle comment'],
    ['dupUp', 'Duplicate line up'], ['dupDown', 'Duplicate line down'],
    ['moveUp', 'Move line up'], ['moveDown', 'Move line down'],
    ['delLine', 'Delete line'], ['lineBelow', 'Insert line below'], ['lineAbove', 'Insert line above'],
    ['selLine', 'Select line'], ['gotoLine', 'Go to line'], ['gotoSymbol', 'Go to symbol'], ['suggest', 'Trigger suggestions'],
  ]],
  ['View', [
    ['zoomIn', 'Zoom in'], ['zoomOut', 'Zoom out'], ['zoomReset', 'Reset zoom'],
  ]],
  ['Navigation', [
    ['navBack', 'Go back'], ['navForward', 'Go forward'],
    ['prevTab', 'Switch to previous tab'], ['nextTab', 'Switch to next tab'],
  ]],
  ['Editor groups', [
    ['splitRight', 'Split editor right'], ['moveTab', 'Move tab to next group'],
    ['focusNext', 'Focus next group'], ['focusPrev', 'Focus previous group'],
    ['focusDir', 'Focus group by direction'],
    ['focusG1', 'Focus group 1'], ['focusG2', 'Focus group 2'],
    ['focusG3', 'Focus group 3'], ['focusG4', 'Focus group 4'],
  ]],
  ['Terminal', [
    ['terminal', 'Toggle terminal panel'], ['newTerm', 'New terminal'],
  ]],
  ['AI', [
    ['aiToggle', 'Toggle AI panel'], ['aiExplain', 'Explain selection'],
    ['aiRefactor', 'Refactor selection'], ['aiFix', 'Fix selection (in AI composer)'],
  ]],
];

let kbPlatform = null;   // last platform rendered into the settings list

function renderShortcuts() {
  const host = $('#set-keys');
  if (!host) return;
  const kb = KB[state.platform] || KB.linux;
  const frag = document.createDocumentFragment();
  SHORTCUT_GROUPS.forEach(([title, items]) => {
    const h = document.createElement('div');
    h.className = 'set-keys-title';
    h.textContent = title;
    frag.appendChild(h);
    items.forEach(([key, label]) => {
      if (!kb[key]) return;
      const row = document.createElement('div');
      row.className = 'set-key';
      const name = document.createElement('span');
      name.className = 'set-key-name';
      name.textContent = label;
      const chip = document.createElement('kbd');
      chip.className = 'kbd';
      chip.textContent = kb[key];
      row.append(name, chip);
      frag.appendChild(row);
    });
  });
  host.replaceChildren(frag);
}

/* --------------------------------------------------------------- render */

function apply() {
  html.dataset.theme = state.theme;
  html.dataset.platform = state.platform;
  app.classList.toggle('sidebar-collapsed', !state.sidebarOpen || state.zen);
  app.classList.toggle('zen', state.zen);
  app.classList.toggle('panel-open', state.panelOpen);
  app.classList.toggle('screen-settings', state.screen === 'settings');
  app.classList.toggle('screen-welcome', state.screen === 'welcome');
  // Tauri: all tabs closed but still on the editor screen — nothing to type into
  app.classList.toggle('no-buffer', !!TAURI && state.screen === 'editor' && !state.activeTab);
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
  paintBranch();

  // statusbar adapts too
  $('.sb-proj').hidden = noFolder;
  $('.sb-nofolder').hidden = !noFolder;
  $('.sb-ed').style.display = noFolder ? 'none' : '';

  // platform-aware shortcut chips
  $$('[data-kb]').forEach((k) => { k.textContent = KB[state.platform][k.dataset.kb]; });
  // settings shortcut list is rebuilt only when the platform actually changes
  if (kbPlatform !== state.platform) { kbPlatform = state.platform; renderShortcuts(); }

  // theme cards
  $$('.theme-card').forEach((c) => c.classList.toggle('current', c.dataset.themeSet === state.theme));

  // language label follows the active tab (mock id, or a real file path)
  let lang = { 'main-rs': 'Rust', 'lib-rs': 'Rust', 'conf-json': 'JSON' }[state.activeTab];
  if (!lang && state.activeTab && state.activeTab.includes('/')) {
    lang = window.Engine?.langLabel ? window.Engine.langLabel(state.activeTab) : 'Plain Text';
  }
  $('#sb-lang span').textContent = lang || 'Plain Text';
  // real terminal: visible only when its panel tab is showing on the editor screen (idempotent)
  window.TermPanel?.setVisible(state.panelOpen && state.panelTab === 'terminal' && state.screen === 'editor' && !state.zen);
  // editor groups: views are created lazily, once #groups is visible (boot, back from Settings/Welcome)
  if (state.screen === 'editor') window.Split?.ensureViews();
}

/* ---------------------------------------------------------------- views */

function setScreen(s) {
  state.screen = s;
  if (s === 'editor') {
    state.sidebarOpen = true;
    requestAnimationFrame(() => window.Engine?.focus());
  }
  if (s === 'welcome' && TAURI) loadRecentWorkspaces();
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
function toggleZen() {
  const wasZen = state.zen;
  state.zen = !state.zen;
  apply();
  // File watcher: rescan on exit from Zen
  if (wasZen && !state.zen && zenPending) {
    zenPending = false;
    fullRescan();
  }
}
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

const hasTab = (id) => !!window.Split?.hasTab(id);

// focus a tab: in the active group when it holds the file, otherwise in the first group that does
function activateTab(id) {
  closeDiff();                                   // the editor comes back over the git diff
  const S = window.Split;
  const gids = S ? S.groupsOf(id) : [];
  if (!gids.length) return;
  S.activate(gids.includes(S.activeGroup()) ? S.activeGroup() : gids[0], id);
}

// close a tab (default: the active group's active tab); a dirty buffer held by this tab alone asks first
function closeTab(gid, id) {
  const S = window.Split;
  if (!S) return;
  if (!id) ({ gid, id } = S.activeTab());
  if (!id) return;
  if (!TAURI && S.totalTabs() <= 1) return;   // browser mock keeps one tab alive
  if (S.holders(id) === 1 && window.Engine?.isDirty(id) && !window.confirm(`Discard changes to ${S.tabName(id)}?`)) return;
  S.closeTab(gid, id);
  removeFromTabMRU(id);
  if (TAURI && S.totalTabs() === 0) setScreen('welcome');   // Tauri may run out of tabs; browser never does
}
// register a tab in the active group without switching to it
function ensureTab(id, name) { window.Split?.openTab(id, name, { activate: false }); }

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

// untitled → saved: Engine.setPath re-keyed the buffer, every group's tab follows
function rekeyTab(id, path) {
  if (!window.Engine?.setPath(id, path)) return;
  rekeyTabMRU(id, path);
  window.Split?.rekey(id, path);
  restoreTreeMarks();
  scheduleSessionSave();
}

// browser mock: the three sample tabs
function openMockTabs() {
  const S = window.Split;
  if (!S) return;
  S.openTab('main-rs', 'main.rs', { activate: false });
  S.openTab('lib-rs', 'lib.rs', { activate: false });
  S.openTab('conf-json', 'tauri.conf.json', { activate: false });
  activateTab('main-rs');
}

/* ----------------------------------------------------------------- tree */

// mock: only these files carry editor content; the rest just highlight
const TAB_FOR_FILE = { 'main.rs': 'main-rs', 'lib.rs': 'lib-rs', 'tauri.conf.json': 'conf-json' };

function wireFolder(n) {
  n.addEventListener('click', () => {
    const branch = n.closest('.branch');
    const opening = !branch.classList.contains('open');
    branch.classList.toggle('open');
    n.setAttribute('aria-expanded', branch.classList.contains('open'));
    if (TAURI) setSel(branch.dataset.path);
    if (TAURI && opening) loadBranchChildren(branch);   // lazy children via list_dir
  });
}

function wireFile(n) {
  n.addEventListener('click', (e) => {
    // Ctrl+Click: toggle context selection for AI
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      if (!TAURI || !n.dataset.path) return;
      const path = n.dataset.path;
      if (state.contextPaths.has(path)) {
        state.contextPaths.delete(path);
        n.classList.remove('ctx-sel');
      } else {
        state.contextPaths.add(path);
        n.classList.add('ctx-sel');
      }
      return;
    }
    
    // Normal click: open file
    if (TAURI) {
      if (!n.dataset.path) return;
      setSel(n.dataset.path);
      openPath(n.dataset.path);   // activateTab re-marks .active
      return;
    }
    $$('.node.file').forEach((f) => f.classList.remove('active'));
    n.classList.add('active');
    const tab = TAB_FOR_FILE[n.dataset.name];
    if (tab) activateTab(tab);
  });
}

// browser keeps the static mock tree; Tauri rebuilds it in bootTauri()
if (!TAURI) {
  $$('.node.folder').forEach(wireFolder);
  $$('.node.file:not(.git-row)').forEach(wireFile);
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
  $$('.tree .node.file[data-path]').forEach((n) => {
    n.querySelector('.git-dot')?.remove();
    const dot = el(gitDotHtml(toAbs(n.dataset.path)));
    if (dot) n.appendChild(dot);
  });
}

// hover action icons (VS Code style); only rendered when file ops work (Tauri + open folder)
const ROW_ACTS = {
  fileNew: ['New File', 'i-file-plus'],
  fileNewFolder: ['New Folder', 'i-folder-plus'],
  fileRename: ['Rename', 'i-pencil'],
  fileDelete: ['Delete', 'i-trash'],
};
function rowActsHtml(kind, isRoot = false) {
  if (!fileReady()) return '';
  const acts = kind === 'dir'
    ? (isRoot ? ['fileNew', 'fileNewFolder'] : ['fileNew', 'fileNewFolder', 'fileRename', 'fileDelete'])
    : ['fileRename', 'fileDelete'];
  const btns = acts.map((a) => `<button type="button" class="row-act${a === 'fileDelete' ? ' danger' : ''}" data-act="${a}" title="${ROW_ACTS[a][0]}" aria-label="${ROW_ACTS[a][0]}"><svg class="icon"><use href="#${ROW_ACTS[a][1]}"/></svg></button>`).join('');
  return `<span class="row-acts">${btns}</span>`;
}
// dynamic tree nodes reuse the exact static markup structure
function buildFolder(entry) {
  // closed until opened: "loaded" means treeCache.has(path), never the .open class
  const b = el(`<div class="branch">
    <div class="node folder" role="treeitem" aria-expanded="false">
      <span class="tw"><svg class="icon chev"><use href="#i-chevron"/></svg></span>
      <svg class="icon ficon"><use href="#i-folder"/></svg>
      <span class="nname">${esc(entry.name)}</span>${rowActsHtml('dir')}
    </div>
    <div class="branch-inner"></div>
  </div>`);
  b.dataset.path = entry.path;
  b.querySelector('.node.folder').dataset.path = entry.path;
  wireFolder(b.querySelector('.node.folder'));
  return b;
}

function buildFile(entry) {
  const n = el(`<div class="node file" role="treeitem">
    <span class="tw"></span><svg class="icon ficon"><use href="#${iconFor(entry.name)}"/></svg>
    <span class="nname">${esc(entry.name)}</span>${rowActsHtml('file')}${gitDotHtml(entry.path)}
  </div>`);
  n.dataset.path = entry.path;
  wireFile(n);
  return n;
}

// rebuild the tree from the cached root listing (same shape as the mock DOM)
// explorer header buttons: New File/Folder only when file ops work; Open Folder always
function syncHeadActs() {
  const ok = fileReady();
  $$('.head-act[data-hact^="fileNew"]').forEach((b) => { b.hidden = !ok; });
}
function renderTree() {
  syncHeadActs();
  const tree = $('.tree');
  tree.innerHTML = '';
  const entries = treeCache.get(wsRoot) || [];
  const root = el(`<div class="branch open">
    <div class="node folder" role="treeitem" aria-expanded="true">
      <span class="tw"><svg class="icon chev"><use href="#i-chevron"/></svg></span>
      <svg class="icon ficon"><use href="#i-folder"/></svg>
      <span class="nname">${esc(wsRoot.slice(wsRoot.lastIndexOf('/') + 1) || wsRoot)}</span>${rowActsHtml('dir', true)}
    </div>
    <div class="branch-inner"></div>
  </div>`);
  root.dataset.path = wsRoot;
  root.querySelector('.node.folder').dataset.path = wsRoot;
  fillBranch(root.querySelector('.branch-inner'), entries);
  tree.appendChild(root);
  wireFolder(root.querySelector('.node.folder'));
  restoreTreeMarks();
}
const fillBranch = (inner, entries) => {
  inner.textContent = '';
  entries.forEach((e) => inner.appendChild(e.kind === 'dir' ? buildFolder(e) : buildFile(e)));
};

/* ---- tree lookup, selection, partial reload ---- */

// paths are never spliced into selectors: compare dataset.path instead
const branchByPath = (p) => $$('.tree .branch').find((b) => b.dataset.path === p) || null;
const nodeByPath = (p) => (p ? $$('.tree .node').find((n) => n.dataset.path === p) || null : null);
// re-apply .active (open file) and .sel (selection) after any rebuild or tab change
function restoreTreeMarks() {
  if (!TAURI) return;
  const act = state.activeTab && state.activeTab.startsWith('/') ? state.activeTab : null;
  for (const n of $$('.tree .node')) {
    const p = n.dataset.path;
    if (!p) continue;
    n.classList.toggle('sel', p === state.selPath);
    if (n.classList.contains('file')) n.classList.toggle('active', p === act);
  }
}
function setSel(p) {
  state.selPath = p || null;
  restoreTreeMarks();
}
const treeGen = new Map();       // path -> generation; bumped by invalidate() so stale loads are dropped
const treeLoading = new Map();   // path -> in-flight load promise
// forget the cached listing of `p` and everything below it
function invalidate(p) {
  treeGen.set(p, (treeGen.get(p) || 0) + 1);
  for (const k of [...treeCache.keys()]) {
    if (k === p || k.startsWith(`${p}/`)) {
      treeCache.delete(k);
      treeGen.set(k, (treeGen.get(k) || 0) + 1);
    }
  }
}
const openBranchDom = (b) => {
  b.classList.add('open');
  $('.node.folder', b)?.setAttribute('aria-expanded', 'true');
};
async function ensureLoaded(branch) {
  await loadBranchChildren(branch);
  openBranchDom(branch);
}
// refresh one branch from disk, touching only its own .branch-inner
async function reloadBranch(path) {
  if (!TAURI || !treeCache.has(path)) return;     // never loaded: nothing to refresh
  const branch = branchByPath(path);
  const wasLoaded = branch
    ? $$('.branch', branch).filter((b) => b.dataset.path !== path && treeCache.has(b.dataset.path) && b.classList.contains('open')).map((b) => b.dataset.path)
    : [];
  invalidate(path);
  const root0 = wsRoot;
  let entries;
  try { entries = await invoke('list_dir', { path }); }
  catch { return; }                               // folder is gone; its parent reload will show that
  if (wsRoot !== root0) return;
  treeCache.set(path, entries);
  const b = branchByPath(path);
  if (!b) return;
  fillBranch($('.branch-inner', b), entries);
  for (const p of wasLoaded) {                    // shallow to deep (document order)
    const sub = branchByPath(p);
    if (!sub) continue;
    await loadBranchChildren(sub);
    openBranchDom(sub);
  }
  restoreTreeMarks();
}

// first expand of a folder fetches its children once and caches them
function loadBranchChildren(branch) {
  const path = branch.dataset.path;
  if (!path) return Promise.resolve();
  if (treeCache.has(path)) return treeLoading.get(path) || Promise.resolve();
  const job = fetchBranch(branch, path).finally(() => { if (treeLoading.get(path) === job) treeLoading.delete(path); });
  treeLoading.set(path, job);
  return job;
}
async function fetchBranch(branch, path) {
  treeCache.set(path, []);                       // in-flight marker
  const gen = treeGen.get(path) || 0;
  let entries;
  try { entries = await invoke('list_dir', { path }); }
  catch { if ((treeGen.get(path) || 0) === gen) treeCache.delete(path); return; }
  // workspace switched or invalidated meanwhile: drop this result
  if (!treeCache.has(path) || (treeGen.get(path) || 0) !== gen) return;
  treeCache.set(path, entries);
  fillBranch($('.branch-inner', branch), entries);
  restoreTreeMarks();
}
// open a file from the tree / search / git list: read -> buffer -> tab -> activate
async function openPath(path, line = null) {
  if (!TAURI || !window.Engine) return;
  closeDiff();
  // push current position before navigation (if switching files)
  const activeId = window.Split?.activeId?.();
  if (activeId && activeId !== path) {
    // Record current position in the active file
    // We don't have direct access to caret, but we'll record destination after jump
  }
  if (hasTab(path)) {
    if (state.screen !== 'editor') setScreen('editor');
    activateTab(path);
    if (line != null) {
      pushNavHistory(path, line, 0);
      window.Engine.reveal(line, 0);
    }
    return;
  }
  let text;
  try { text = await invoke('read_file', { path }); }
  catch { return; }                              // unreadable — ignore
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (hasTab(path)) { activateTab(path); return; }   // opened while the read was in flight
  window.Engine.open(path, name, langFor(name), text);
  window.Split.openTab(path, name);                     // active group, activates
  if (state.screen !== 'editor') setScreen('editor');
  if (line != null) {
    pushNavHistory(path, line, 0);
    window.Engine.reveal(line, 0);
  }
  scheduleSessionSave();
}

// welcome screen / palette — pick a directory and mount it as the workspace
async function openFolder() {
  if (!TAURI) { setScreen('editor'); return; }   // browser: plain mock behavior
  let root;
  try { root = await invoke('open_folder'); } catch { return; }
  if (!root) return;                             // dialog cancelled
  await mountWorkspace(root);
}

async function mountWorkspace(root) {
  // Stop old watcher before switching root
  await stopWatcher();
  wsRoot = root;                                 // canonical path; the backend already mounted it
  closeInput?.();
  state.selPath = null;
  try { localStorage.setItem('tencode-root', root); } catch { /* private mode */ }
  treeCache.clear();
  gitMap = {};
  gitEntries = [];
  closeDiff();
  renderGitPanel();
  window.Engine?.reset();
  window.Split?.reset();
  state.activeTab = null;
  let entries;
  try { entries = await invoke('list_dir', { path: wsRoot }); }
  catch { entries = []; }
  treeCache.set(wsRoot, entries);
  renderTree();
  refreshGit();
  // Start watcher for new root
  await startWatcher();
  setScreen('editor');
  scheduleSessionSave();
  // Add to recent workspaces
  invoke('recent_add', { path: root }).catch(() => {});
}

// Load and render recent workspaces in welcome screen
async function loadRecentWorkspaces() {
  if (!TAURI) return;
  try {
    const recent = await invoke('recent_get');
    const container = $('#w-recent');
    if (!container) return;
    if (!recent.length) {
      container.innerHTML = '<div class="w-cap">Recent</div><p class="w-empty">No recent projects</p>';
      return;
    }
    container.innerHTML = '<div class="w-cap">Recent</div>' + recent.map((p) => {
      const name = p.split('/').pop() || p;
      return `<button class="w-recent-row" data-act="open-recent" data-path="${p}"><span class="wr-name">${esc(name)}</span><span class="wr-path">${esc(p)}</span></button>`;
    }).join('');
    // Bind click handlers
    $$('#w-recent .w-recent-row').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const path = btn.dataset.path;
        if (!path) return;
        try {
          const root = await invoke('set_root', { path });
          await mountWorkspace(root);
        } catch (e) {
          showNotice('Failed to open project: ' + e);
        }
      });
    });
  } catch (e) {
    console.warn('Failed to load recent workspaces:', e);
  }
}

/* ===================================================== tauri: file ops === */
// Create / rename / delete / duplicate / copy path / reveal, driven from the
// tree context menu, the palette and F2 / Delete. Every entry point is a
// no-op without Tauri and an open folder, so the browser mock stays silent.

const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
const dirName = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
const joinPath = (dir, name) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
const errText = (e) => (typeof e === 'string' ? e : e?.message || String(e));
const fileReady = () => !!(TAURI && wsRoot);
const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
// re-point `p` when `oldP` (a file or a folder above it) moved to `newP`
const remapPath = (p, oldP, newP) =>
  (p === oldP ? newP : p.startsWith(`${oldP}/`) ? newP + p.slice(oldP.length) : p);

// a single toast element, reused; text is always set via textContent
let noticeTimer = null;
function showNotice(text) {
  const ts = $$('.tree-toast');            // one per sidebar view that has one (Explorer, Source Control)
  if (!ts.length) return;
  ts.forEach((t) => { t.textContent = text; t.hidden = false; });
  requestAnimationFrame(() => ts.forEach((t) => t.classList.add('show')));
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    ts.forEach((t) => t.classList.remove('show'));
    noticeTimer = setTimeout(() => ts.forEach((t) => { t.hidden = true; }), 160);
  }, 4000);
}

// one file operation at a time; wraps only invoke + tree update, never the input's lifetime
let fileOpBusy = false;
async function runFileOp(fn, onError = showNotice) {
  if (fileOpBusy) { showNotice('Another file operation is running'); return false; }
  fileOpBusy = true;
  try { await fn(); return true; }
  catch (e) { onError(errText(e)); return false; }
  finally { fileOpBusy = false; }
}

// mirrors the backend's validate_name (UX only; Rust re-validates)
function checkName(name) {
  if (!name) return 'Name cannot be empty';
  if (name === '.' || name === '..') return `Invalid name: "${name}"`;
  if (/[/\\\0]/.test(name)) return 'Invalid name: cannot contain / \\ or NUL';
  if (new TextEncoder().encode(name).length > 255) return 'Name is too long (max 255 bytes)';
  if (name.startsWith(' ') || name.endsWith(' ')) return 'Name cannot start or end with a space';
  return '';
}

/* ---- inline input ---- */

let closeInput = null;   // closes the active inline input (at most one)

// create: a new row at the top of `inner`; rename: replaces `node`'s label.
// onCommit(name) runs the op and throws on failure; the message shows under the input.
function inlineInput({ inner, node, icon = 'i-file', initial = '', selectEnd = 0, onCommit }) {
  closeInput?.();
  const input = document.createElement('input');
  input.className = 'tree-input';
  input.value = initial;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', node ? 'Rename' : 'New name');
  const err = document.createElement('div');
  err.className = 'tree-input-err';
  err.setAttribute('role', 'alert');
  err.hidden = true;
  let row = null;
  let label = null;
  let host;
  if (node) {
    host = node;
    label = $('.nname', node);
    label.hidden = true;
    label.after(input);
  } else {
    row = el(`<div class="node tree-row"><span class="tw"></span><svg class="icon ficon"><use href="#${icon}"/></svg></div>`);
    host = row;
    row.appendChild(input);
    inner.prepend(row);
  }
  host.classList.add('tree-row');
  host.appendChild(err);

  let focused = false;   // blur before the first focus (menu / palette hand-off) must not cancel
  let busy = false;
  const close = () => {
    if (closeInput !== close) return;
    closeInput = null;
    input.remove();
    err.remove();
    if (row) row.remove();
    else { label.hidden = false; host.classList.remove('tree-row'); }
  };
  const showErr = (msg) => { err.textContent = msg; err.hidden = false; };
  const commit = async () => {
    if (busy) return;
    const name = input.value;
    if (node && name === initial) { close(); return; }
    const bad = checkName(name);
    if (bad) { showErr(bad); return; }
    busy = true;
    input.disabled = true;
    err.hidden = true;
    const ok = await runFileOp(() => onCommit(name), showErr);
    busy = false;
    if (ok) { close(); return; }
    if (closeInput !== close) return;   // tree was rebuilt meanwhile
    input.disabled = false;
    input.focus();
  };
  input.addEventListener('focus', () => { focused = true; });
  input.addEventListener('blur', () => { if (focused && !busy) close(); });
  input.addEventListener('input', () => { err.hidden = true; });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();   // app shortcuts must not fire while naming
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Enter') { e.preventDefault(); commit(); }
  });
  closeInput = close;
  requestAnimationFrame(() => {
    if (closeInput !== close) return;
    input.focus();
    input.setSelectionRange(0, selectEnd);
  });
}

/* ---- target resolution ---- */

// the item actions apply to: selection, else the root
function selTarget() {
  const path = state.selPath || wsRoot;
  return { path, isRoot: path === wsRoot, isDir: path === wsRoot || !!branchByPath(path) };
}
// make the tree visible (sidebar open, Explorer view) before showing anything in it
async function showTree() {
  state.zen = false;
  showView('explorer');
  await nextFrame();
}
// target for rename / duplicate / delete: a real item, never the root
function itemTarget() {
  if (!state.selPath) { showNotice('Select an item first'); return null; }
  if (state.selPath === wsRoot) { showNotice('Cannot modify the workspace root'); return null; }
  return selTarget();
}
// after a create/rename/duplicate: select the new path, or explain why it is not in the tree
function selectNew(path) {
  if (nodeByPath(path)) { setSel(path); return; }
  setSel(null);
  showNotice(`"${baseName(path)}" is hidden in the tree (dotfile)`);
}

/* ---- actions ---- */

async function fileNew(kind) {
  if (!fileReady()) return;
  const t = selTarget();
  const dir = t.isDir ? t.path : dirName(t.path);
  await showTree();
  const branch = branchByPath(dir);
  if (!branch) return;
  await ensureLoaded(branch);
  inlineInput({
    inner: $('.branch-inner', branch),
    icon: kind === 'dir' ? 'i-folder' : 'i-file',
    onCommit: async (name) => {
      await invoke('create_entry', { parent: dir, name, kind });
      const full = joinPath(dir, name);
      await reloadBranch(dir);
      if (kind === 'file') await openPath(full);
      selectNew(full);
      refreshGit();
    },
  });
}

async function fileRename(pathOverride) {
  if (!fileReady()) return;
  let path = pathOverride;
  if (!path) { const t = itemTarget(); if (!t) return; path = t.path; }
  await showTree();
  const node = nodeByPath(path);
  if (!node) return;
  const name = baseName(path);
  const isFile = node.classList.contains('file');
  const dot = name.lastIndexOf('.');
  inlineInput({
    node,
    initial: name,
    selectEnd: isFile && dot > 0 ? dot : name.length,
    onCommit: async (newName) => {
      // pending writes must land before the move, or they would recreate the old path
      try { await window.Engine?.saveMany(path); }
      catch (e) { throw new Error(`Save failed: ${errText(e)}`); }
      await invoke('rename_entry', { path, newName });
      const parent = dirName(path);
      const dest = joinPath(parent, newName);
      // re-key synchronously: Engine.rekey once per file, then the tab in every group that holds it
      window.Split.tabIds()
        .filter((id) => id === path || id.startsWith(`${path}/`))
        .forEach((id) => {
          const nid = remapPath(id, path, dest);
          rekeyTabMRU(id, nid);
          window.Engine?.rekey(id, nid);
          window.Split.rekey(id, nid);
        });
      if (state.selPath) state.selPath = remapPath(state.selPath, path, dest);
      state.activeTab = window.Split.activeId();
      apply();
      scheduleSessionSave();
      invalidate(path);
      await reloadBranch(parent);
      selectNew(dest);
      refreshGit();
    },
  });
}

async function fileDuplicate() {
  if (!fileReady()) return;
  const t = itemTarget();
  if (!t) return;
  await showTree();
  let copy = null;
  await runFileOp(async () => {
    const full = await invoke('duplicate_entry', { path: t.path });
    copy = joinPath(dirName(t.path), baseName(full));
    await reloadBranch(dirName(t.path));
    refreshGit();
  });
  if (!copy) return;
  selectNew(copy);
  if (nodeByPath(copy)) fileRename(copy);
}

async function fileDelete() {
  if (!fileReady()) return;
  const t = itemTarget();
  if (!t) return;
  const name = baseName(t.path);
  const what = t.isDir ? `"${name}" and its contents` : `"${name}"`;
  if (!window.confirm(`Move ${what} to Trash?`)) return;
  const parent = dirName(t.path);
  await runFileOp(async () => {
    let deleted = false;
    try {
      try { await invoke('delete_entry', { path: t.path, permanent: false }); }
      catch (e) {
        const msg = errText(e);
        if (!msg.startsWith('TRASH_UNAVAILABLE:')) throw e;
        const detail = msg.slice('TRASH_UNAVAILABLE:'.length).trim();
        if (!window.confirm(`Trash unavailable (${detail}). Delete "${name}" permanently? This cannot be undone.`)) return;
        await invoke('delete_entry', { path: t.path, permanent: true });
      }
      deleted = true;
    } finally {
      // success or not, the tree must match the disk again
      if (deleted) {
        window.Engine?.closeUnder(t.path);
        window.Split?.closeUnder(t.path);   // every group; emptied groups collapse, never leaves the editor screen
        invalidate(t.path);
        if (state.selPath === t.path || state.selPath?.startsWith(`${t.path}/`)) state.selPath = null;
      }
      await reloadBranch(parent);
      refreshGit();
    }
  });
}

async function writeClipboard(text) {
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
async function copyPath(relative) {
  if (!fileReady()) return;
  const p = state.selPath || wsRoot;
  const text = relative ? (p === wsRoot ? '.' : toRel(p)) : p;
  if (!(await writeClipboard(text))) showNotice('Could not copy to the clipboard');
}

async function revealPath() {
  if (!fileReady()) return;
  await runFileOp(() => invoke('reveal_in_file_manager', { path: state.selPath || wsRoot }));
}

const FILE_ACTIONS = {
  fileNew: () => fileNew('file'),
  fileNewFolder: () => fileNew('dir'),
  fileRename: () => fileRename(),
  fileDuplicate,
  fileDelete,
  copyPath: () => copyPath(false),
  copyRelPath: () => copyPath(true),
  reveal: revealPath,
  aiAddContext: () => {
    const path = state.selPath;
    if (path && !state.contextPaths.has(path)) {
      state.contextPaths.add(path);
      // Add to AI sidebar context
      window.AISidebar?.addFileContext(path);
      // Update visual
      const node = nodeByPath(path);
      if (node) node.classList.add('ctx-sel');
    }
  },
};

/* ---- context menu ---- */

const ctxMenu = $('#ctx-menu');
const MENU_ITEMS = [
  { act: 'fileNew', label: 'New File' },
  { act: 'fileNewFolder', label: 'New Folder' },
  { sep: true },
  { act: 'fileRename', label: 'Rename', key: 'F2', item: true },
  { act: 'fileDuplicate', label: 'Duplicate', item: true },
  { act: 'fileDelete', label: 'Delete', key: 'Del', item: true, danger: true },
  { sep: true },
  { act: 'copyPath', label: 'Copy Path' },
  { act: 'copyRelPath', label: 'Copy Relative Path' },
  { act: 'aiAddContext', label: 'Add to AI Context', item: true },
  { sep: true },
  { act: 'reveal', label: 'Reveal in File Manager' },
];
let menuRows = [];
let menuIdx = -1;
const ctxOpen = () => !!ctxMenu && !ctxMenu.hidden;

function paintMenu() { menuRows.forEach((r, i) => r.classList.toggle('focus', i === menuIdx)); }
function closeCtxMenu() {
  if (!ctxOpen()) return;
  ctxMenu.classList.remove('open');
  ctxMenu.hidden = true;
  menuRows = [];
  menuIdx = -1;
}
function openCtxMenu(x, y, isRoot, items, dispatch) {
  ctxMenu.textContent = '';
  menuRows = [];
  (items || MENU_ITEMS).forEach((m) => {
    if (m.sep) { if (!ctxMenu.lastElementChild?.classList.contains('ctx-sep')) ctxMenu.appendChild(el('<div class="ctx-sep" role="separator"></div>')); return; }
    if (m.item && isRoot) return;   // the root cannot be renamed, duplicated or deleted
    const row = el(`<div class="ctx-item${m.danger ? ' danger' : ''}${m.disabled ? ' disabled' : ''}" role="menuitem"${m.disabled ? ' aria-disabled="true"' : ''}><span class="ctx-label"></span><span class="ctx-key"></span></div>`);
    $('.ctx-label', row).textContent = m.label;
    $('.ctx-key', row).textContent = m.key || '';
    row.dataset.act = m.act;
    if (dispatch) row.dataset.menu = 'ed';
    if (m.disabled) row.dataset.disabled = '1';
    ctxMenu.appendChild(row);
    menuRows.push(row);
  });
  const last = ctxMenu.lastElementChild;
  if (last?.classList.contains('ctx-sep')) last.remove();
  ctxMenu.hidden = false;
  const w = ctxMenu.offsetWidth;
  const h = ctxMenu.offsetHeight;
  ctxMenu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - w - 4))}px`;
  ctxMenu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - h - 4))}px`;
  menuIdx = -1;
  paintMenu();
  requestAnimationFrame(() => ctxMenu.classList.add('open'));
}
function runMenuRow(row) {
  if (!row || row.dataset.disabled) return;
  const act = row.dataset.act;
  const ed = row.dataset.menu === 'ed';
  closeCtxMenu();
  (ed ? ED_ACTIONS : FILE_ACTIONS)[act]?.();
}

// Editor context menu (right-click in any editor group)
const ED_ACTIONS = {
  aiExplain: () => aiSelection('explain'),
  aiRefactor: () => aiSelection('refactor'),
  aiFix: () => aiSelection('fix'),
  aiAddSelection: () => {
    const sel = window.Engine?.getSelection?.();
    if (!sel || sel.empty) { showNotice('Select some code first'); return; }
    const base = sel.name || String(sel.path || 'selection').split(/[\\/]/).pop();
    const lineStart = sel.startLine + 1, lineEnd = sel.endLine + 1;
    aiOpenPanel();
    const ai = window.AISidebar;
    const dup = ai?.getState?.().context.some((c) => c.kind === 'selection' && c.sourceId === sel.id &&
      c.lineStart === lineStart && c.lineEnd === lineEnd);
    if (dup) { showNotice('Selection already in AI context'); return; }
    ai?.addContext({ kind: 'selection', path: `${base}:${lineStart}-${lineEnd}`, sourceId: sel.id, content: sel.text, lineStart, lineEnd });
  },
};
function edMenuItems(hasSel) {
  const kb = KB[state.platform];
  return [
    { act: 'aiExplain', label: 'Explain Selection', key: kb.aiExplain, disabled: !hasSel },
    { act: 'aiRefactor', label: 'Refactor Selection…', key: kb.aiRefactor, disabled: !hasSel },
    { act: 'aiFix', label: 'Fix Selection', key: kb.aiFix, disabled: !hasSel },
    { sep: true },
    { act: 'aiAddSelection', label: 'Add Selection to AI Context', disabled: !hasSel },
  ];
}

if (ctxMenu) {
  ctxMenu.addEventListener('click', (e) => runMenuRow(e.target.closest('.ctx-item')));
  ctxMenu.addEventListener('contextmenu', (e) => e.preventDefault());
  ctxMenu.addEventListener('pointermove', (e) => {
    const row = e.target.closest('.ctx-item');
    if (row) { menuIdx = menuRows.indexOf(row); paintMenu(); }
  });
  // capture phase: while the menu is open it owns the keyboard, focus stays where it was
  window.addEventListener('keydown', (e) => {
    if (!ctxOpen()) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCtxMenu(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopPropagation();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      menuIdx = menuIdx < 0 ? (d > 0 ? 0 : menuRows.length - 1) : (menuIdx + d + menuRows.length) % menuRows.length;
      paintMenu();
      return;
    }
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); runMenuRow(menuRows[menuIdx]); }
  }, true);
  window.addEventListener('pointerdown', (e) => { if (ctxOpen() && !ctxMenu.contains(e.target)) closeCtxMenu(); }, true);
  window.addEventListener('scroll', () => closeCtxMenu(), true);
  window.addEventListener('blur', closeCtxMenu);
  // row action icons: one capturing listener so the row's own click (toggle / open) never fires
  $('.tree').addEventListener('click', (e) => {
    const btn = e.target.closest('.row-act');
    if (!btn) return;
    e.stopPropagation();
    e.preventDefault();
    const node = btn.closest('.node');
    const path = node?.dataset.path;
    if (!fileReady() || !path || closeInput) return;
    setSel(path);
    FILE_ACTIONS[btn.dataset.act]?.();
  }, true);
  $$('.head-act').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const act = b.dataset.hact;
    if (act === 'openFolder') { openFolder(); return; }
    if (act === 'toggleOutline') { toggleOutline(); return; }
    if (!fileReady() || closeInput) return;
    FILE_ACTIONS[act]?.();
  }));
  syncHeadActs();
  $('.tree').addEventListener('contextmenu', (e) => {
    if (!fileReady() || e.target.closest('.tree-input')) return;   // browser mock: native menu
    e.preventDefault();
    const node = e.target.closest('.node');
    setSel(node?.dataset.path || null);
    openCtxMenu(e.clientX, e.clientY, selTarget().isRoot);
  });
  // right-click inside an editor group: selection actions for the AI sidebar
  $('#groups')?.addEventListener('contextmenu', (e) => {
    if (!e.target.closest('.ed-surface')) return;
    const sel = window.Engine?.getSelection?.();
    if (!sel) return;              // empty group: leave the native menu alone
    e.preventDefault();
    openCtxMenu(e.clientX, e.clientY, false, edMenuItems(!sel.empty), ED_ACTIONS);
  });
}

// F2 / Delete act on the tree selection, only when the tree is what the user is looking at
function treeKeysOk() {
  if (!fileReady() || !state.selPath || closeInput) return false;
  if (state.screen !== 'editor' || state.view !== 'explorer' || !state.sidebarOpen || state.zen) return false;
  const a = document.activeElement;
  return !(a && (a.matches('input, textarea, select') || a.isContentEditable));
}

/* ---------------------------------------------------------------- panel */
// open the bottom panel on the Terminal tab (used by the real terminal and palette actions)
function openTerminalPanel() {
  state.panelOpen = true;
  state.panelTab = 'terminal';
  if (state.screen === 'settings') state.screen = 'editor';
  $$('.ptab').forEach((x) => x.classList.toggle('active', x.dataset.ptab === 'terminal'));
  $$('.panel-body [data-pv]').forEach((p) => { p.hidden = p.dataset.pv !== 'terminal'; });
  apply();
}

$$('.ptab').forEach((t) => t.addEventListener('click', () => {
  state.panelTab = t.dataset.ptab;
  state.panelOpen = true;
  $$('.ptab').forEach((x) => x.classList.toggle('active', x === t));
  $$('.panel-body [data-pv]').forEach((p) => { p.hidden = p.dataset.pv !== state.panelTab; });
  apply();
}));

$('#term-new')?.addEventListener('click', () => { if (window.TermPanel?.available) window.TermPanel.newTerminal(); });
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

if ($('[data-resize="ai"]')) {
  makeResizer($('[data-resize="ai"]'), 'col', (ev) => {
    const w = Math.min(600, Math.max(240, window.innerWidth - ev.clientX));
    html.style.setProperty('--w-ai', `${w}px`);
  });
}

/* ============================================================ palette === */

const scrim = $('#scrim');
const palette = $('#palette');
const palInput = $('#pal-input');
const palResults = $('#pal-results');
const palMode = $('#pal-mode');
let palItems = [];
let palIndex = 0;

/* ------------------------------------------------------------ mock data */

// Extension system integration
const extensionCommands = new Map();  // id → {handler, options, extension}
const sbExtItems = new Map();         // id → {element, extension, handlerId}
const extEventHandlers = new Map();   // type → Set<handler>

function registerExtensionCommand(id, handler, options = {}) {
  extensionCommands.set(id, { handler, options, extension: options.extension || null });
  return { dispose: () => extensionCommands.delete(id) };
}

function registerStatusBarItem(item, handlerId) {
  const el = document.createElement('div');
  el.className = 'sb-item sb-ext';
  el.textContent = item.text || '';
  if (item.tooltip) el.title = item.tooltip;
  if (item.position === 'left') $('.sb-left')?.appendChild(el);
  else $('.sb-right')?.appendChild(el);
  if (handlerId) {
    el.addEventListener('click', () => window.ExtensionSystem?.invokeHandler(handlerId));
  }
  sbExtItems.set(item.id || `ext-${Date.now()}`, { element: el, extension: item.extension, handlerId });
  return { dispose: () => { el.remove(); sbExtItems.delete(item.id); } };
}

function emitExtensionEvent(type, data) {
  const handlers = extEventHandlers.get(type);
  if (!handlers) return;
  for (const h of handlers) {
    try { h(data); } catch (e) { console.warn('extension event handler error:', e); }
  }
}

function registerExtensionEventHandler(type, handler) {
  if (!extEventHandlers.has(type)) extEventHandlers.set(type, new Set());
  extEventHandlers.get(type).add(handler);
  return { dispose: () => extEventHandlers.get(type)?.delete(handler) };
}

async function installExtensionFromZip() {
  if (!TAURI) { showNotice('Extension install requires Tauri'); return; }
  const { invoke } = TAURI.core;
  try {
    const zipPath = await invoke('plugin:dialog|open', {
      options: {
        title: 'Install Extension',
        filters: [{ name: 'ZIP', extensions: ['zip'] }],
        multiple: false,
      },
    });
    if (!zipPath) return;
    const result = await window.ExtensionSystem?.installExtension(zipPath);
    if (result?.success) {
      showNotice(`Extension "${result.name}" installed`);
      renderExtensionsPanel();
    } else {
      showNotice(result?.error || 'Installation failed');
    }
  } catch (e) {
    showNotice(typeof e === 'string' ? e : e?.message || 'Installation failed');
  }
}

async function uninstallExtension(name) {
  if (!TAURI) return;
  if (!window.confirm(`Uninstall extension "${name}"?`)) return;
  try {
    const result = await window.ExtensionSystem?.uninstallExtension(name);
    if (result?.success) {
      showNotice(`Extension "${name}" uninstalled`);
      renderExtensionsPanel();
    } else {
      showNotice(result?.error || 'Uninstall failed');
    }
  } catch (e) {
    showNotice(typeof e === 'string' ? e : e?.message || 'Uninstall failed');
  }
}

function renderExtensionsPanel() {
  const list = $('.ext-list');
  if (!list) return;
  list.textContent = '';
  
  // Install button at top
  const installBtn = el('<button type="button" class="btn btn-ghost ext-install-btn" title="Install from ZIP"><svg class="icon"><use href="#i-plus"/></svg>Install from ZIP</button>');
  installBtn.addEventListener('click', installExtensionFromZip);
  list.appendChild(installBtn);
  
  const ext = window.ExtensionSystem;
  if (!ext || !ext.extensions || ext.extensions.size === 0) {
    list.appendChild(el('<div class="ext-empty">No extensions installed</div>'));
    return;
  }
  for (const [id, info] of ext.extensions) {
    const row = el(`<div class="ext-row"><span class="ext-ic"><svg class="icon"><use href="#i-blocks"/></svg></span><span class="ext-col"><span class="ext-name"></span><span class="ext-meta"></span></span><button type="button" class="ext-uninstall" title="Uninstall"><svg class="icon"><use href="#i-trash"/></svg></button></div>`);
    row.querySelector('.ext-name').textContent = info.name || id;
    const version = info.manifest?.version || '';
    const state = info.state || 'inactive';
    row.querySelector('.ext-meta').textContent = version ? `${version} · ${state}` : state;
    row.querySelector('.ext-uninstall').addEventListener('click', (e) => { e.stopPropagation(); uninstallExtension(info.name || id); });
    list.appendChild(row);
  }
}

// Expose extension registration functions on window
window.registerExtensionCommand = registerExtensionCommand;
window.registerStatusBarItem = registerStatusBarItem;
window.registerExtensionEventHandler = registerExtensionEventHandler;

const COMMANDS = [
  { g: 'File', icon: 'i-plus', t: 'New File', d: 'Create an empty file in the workspace', k: 'new', act: 'fileNew' },
  { g: 'File', icon: 'i-folder', t: 'New Folder', d: 'Create a folder in the tree', act: 'fileNewFolder' },
  { g: 'File', icon: 'i-file', t: 'Rename', d: 'Rename the selected file or folder', act: 'fileRename' },
  { g: 'File', icon: 'i-file', t: 'Duplicate', d: 'Copy the selected item next to itself', act: 'fileDuplicate' },
  { g: 'File', icon: 'i-x', t: 'Delete', d: 'Move the selected item to Trash', act: 'fileDelete' },
  { g: 'File', icon: 'i-file', t: 'Copy Path', d: 'Absolute path of the selected item', act: 'copyPath' },
  { g: 'File', icon: 'i-file', t: 'Copy Relative Path', d: 'Path relative to the workspace root', act: 'copyRelPath' },
  { g: 'File', icon: 'i-folder', t: 'Reveal in File Manager', d: 'Show the selected item in the system file manager', act: 'reveal' },
  { g: 'File', icon: 'i-folder', t: 'Open Folder…', d: 'Open a project directory', k: 'open', act: 'openFolder' },
  { g: 'File', icon: 'i-file', t: 'Save', d: 'Save the active editor', k: 'save', act: 'noop' },
  { g: 'File', icon: 'i-file', t: 'Save All', d: 'Save every modified editor', act: 'saveAll' },
  { g: 'File', icon: 'i-x', t: 'Close Tab', d: 'Close the active editor', k: 'close', act: 'closeTab' },
  { g: 'Edit', icon: 'i-file', t: 'Toggle Line Comment', d: 'Comment or uncomment the selected lines', k: 'comment', act: 'toggleComment' },
  { g: 'Edit', icon: 'i-file', t: 'Duplicate Line Down', d: 'Copy the line or selection below', k: 'dupDown', act: 'duplicateDown' },
  { g: 'Edit', icon: 'i-file', t: 'Duplicate Line Up', d: 'Copy the line or selection above', k: 'dupUp', act: 'duplicateUp' },
  { g: 'Edit', icon: 'i-file', t: 'Move Line Up', d: 'Swap the selected lines with the one above', k: 'moveUp', act: 'moveUp' },
  { g: 'Edit', icon: 'i-file', t: 'Move Line Down', d: 'Swap the selected lines with the one below', k: 'moveDown', act: 'moveDown' },
  { g: 'Edit', icon: 'i-x', t: 'Delete Line', d: 'Remove the selected lines', k: 'delLine', act: 'deleteLine' },
  { g: 'Edit', icon: 'i-plus', t: 'Insert Line Below', d: 'Open a new indented line below', k: 'lineBelow', act: 'insertBelow' },
  { g: 'Edit', icon: 'i-plus', t: 'Insert Line Above', d: 'Open a new indented line above', k: 'lineAbove', act: 'insertAbove' },
  { g: 'Edit', icon: 'i-search', t: 'Find in File', d: 'Search the active file; F3 / Shift+F3 step through matches', k: 'find', act: 'findInFile' },
  { g: 'Edit', icon: 'i-search', t: 'Replace in File', d: 'Find and replace in the active file', k: 'replace', act: 'replaceInFile' },
  { g: 'Edit', icon: 'i-file', t: 'Editor: Trigger Suggestions', d: 'Open the autocomplete list at the caret', k: 'suggest', act: 'complete' },
  { g: 'Edit', icon: 'i-file', t: 'Editor: Toggle Autocomplete', d: 'Turn automatic suggestions on or off (Ctrl+Space still works)', act: 'toggleAcAuto' },
  { g: 'Edit', icon: 'i-file', t: 'Editor: Toggle Snippets in Suggestions', d: 'Show or hide code templates in the suggestion list', act: 'toggleAcSnip' },
  { g: 'Edit', icon: 'i-file', t: 'Select Line', d: 'Select the current line; repeat to extend', k: 'selLine', act: 'selectLine' },
  { g: 'Edit', icon: 'i-hash', t: 'Go to Line…', d: 'Jump to a specific line number', k: 'gotoLine', act: 'gotoLine' },
  { g: 'Edit', icon: 'i-hash', t: 'Go to Symbol…', d: 'Jump to a symbol in the active file', k: 'gotoSymbol', act: 'gotoSymbol' },
  { g: 'Navigation', icon: 'i-chevron', t: 'Go Back', d: 'Return to the previous cursor position', k: 'navBack', act: 'navBack' },
  { g: 'Navigation', icon: 'i-chevron', t: 'Go Forward', d: 'Move to the next cursor position', k: 'navForward', act: 'navForward' },
  { g: 'Navigation', icon: 'i-chevron', t: 'Switch to Previous Tab', d: 'Activate the previously open tab (MRU)', k: 'prevTab', act: 'prevTab' },
  { g: 'Navigation', icon: 'i-chevron', t: 'Switch to Next Tab', d: 'Cycle through tabs in MRU order', k: 'nextTab', act: 'nextTab' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Split Editor Right', d: 'Open the active file in a new group on the right', k: 'splitRight', act: 'splitRight' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Split Editor Down', d: 'Open the active file in a new group below', act: 'splitDown' },
  { g: 'Editor Groups', icon: 'i-x', t: 'Close Editor Group', d: 'Merge the tabs into the neighbouring group', act: 'closeGroup' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Focus Next Group', d: 'Move focus to the next editor group', k: 'focusNext', act: 'focusNextGroup' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Focus Previous Group', d: 'Move focus to the previous editor group', k: 'focusPrev', act: 'focusPrevGroup' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Focus Group 1', d: 'Jump to the first editor group', k: 'focusG1', act: 'focusGroup1' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Focus Group 2', d: 'Jump to the second editor group', k: 'focusG2', act: 'focusGroup2' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Focus Group 3', d: 'Jump to the third editor group', k: 'focusG3', act: 'focusGroup3' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Focus Group 4', d: 'Jump to the fourth editor group', k: 'focusG4', act: 'focusGroup4' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Move Tab to Next Group', d: 'Send the active tab to the next group', k: 'moveTab', act: 'moveTabNext' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Focus Group Left', d: 'Focus the group to the left of the active one', k: 'focusDir', act: 'focusLeft' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Focus Group Right', d: 'Focus the group to the right of the active one', k: 'focusDir', act: 'focusRight' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Focus Group Up', d: 'Focus the group above the active one', k: 'focusDir', act: 'focusUp' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Focus Group Down', d: 'Focus the group below the active one', k: 'focusDir', act: 'focusDown' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Move Tab to Left Group', d: 'Send the active tab to the group on the left (or split one off)', act: 'moveTabLeft' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Move Tab to Right Group', d: 'Send the active tab to the group on the right (or split one off)', act: 'moveTabRight' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Move Tab to Up Group', d: 'Send the active tab to the group above (or split one off)', act: 'moveTabUp' },
  { g: 'Editor Groups', icon: 'i-file', t: 'Move Tab to Down Group', d: 'Send the active tab to the group below (or split one off)', act: 'moveTabDown' },
  { g: 'Editor Groups', icon: 'i-zap', t: 'Toggle Maximize Group', d: 'Show only the active group', act: 'toggleMaximize' },
  { g: 'Editor Groups', icon: 'i-reset', t: 'Equalize Group Sizes', d: 'Give every group the same share', act: 'equalizeGroups' },
  { g: 'Editor Groups', icon: 'i-reset', t: 'Toggle Layout Orientation', d: "Rotate the active group's split (side by side <-> stacked)", act: 'toggleOrientation' },
  { g: 'Editor Groups', icon: 'i-plus', t: 'Increase Group Size', d: 'Grow the active group by 64 px', act: 'growGroup' },
  { g: 'Editor Groups', icon: 'i-minus', t: 'Decrease Group Size', d: 'Shrink the active group by 64 px', act: 'shrinkGroup' },
  { g: 'View', icon: 'i-command', t: 'Command Palette', d: 'Run any command', k: 'paletteSP', act: 'noop' },
  { g: 'View', icon: 'i-search', t: 'Quick Open…', d: 'Go to file', k: 'files', act: 'quickOpen' },
  { g: 'View', icon: 'i-files', t: 'Toggle Sidebar', d: 'Show or hide the file tree', k: 'sidebar', act: 'toggleSidebar' },
  { g: 'View', icon: 'i-hash', t: 'Toggle Outline', d: 'Show or hide the symbol outline', act: 'toggleOutline' },
  { g: 'View', icon: 'i-zap', t: 'Toggle Zen Mode', d: 'Editor only — the chrome disappears', k: 'zen', act: 'toggleZen' },
  { g: 'View', icon: 'i-terminal', t: 'Toggle Terminal', d: 'Show or hide the bottom panel', k: 'terminal', act: 'togglePanel' },
  { g: 'View', icon: 'i-search', t: 'Search in Project', d: 'Find text across files', k: 'search', act: 'showSearch' },
  { g: 'View', icon: 'i-plus', t: 'View: Zoom In', d: 'Scale the whole interface up', k: 'zoomIn', act: 'zoomIn' },
  { g: 'View', icon: 'i-minus', t: 'View: Zoom Out', d: 'Scale the whole interface down', k: 'zoomOut', act: 'zoomOut' },
  { g: 'View', icon: 'i-reset', t: 'View: Reset Zoom', d: 'Back to 100%', k: 'zoomReset', act: 'zoomReset' },
  { g: 'View', icon: 'i-gear', t: 'Open Settings', d: 'Theme, editor and files', k: 'settings', act: 'openSettings' },
  { g: 'AI', icon: 'i-ai', t: 'AI: Toggle Panel', d: 'Show or hide the AI sidebar', k: 'aiToggle', act: 'aiToggle' },
  { g: 'AI', icon: 'i-ai', t: 'AI: Explain Selection', d: 'Ask for an explanation of the selected code', k: 'aiExplain', act: 'aiExplain' },
  { g: 'AI', icon: 'i-ai', t: 'AI: Refactor Selection', d: 'Ask for a refactor and review it as a diff', k: 'aiRefactor', act: 'aiRefactor' },
  { g: 'AI', icon: 'i-ai', t: 'AI: Fix Selection', d: 'Ask for a bug fix in the selected code', k: 'aiFix', act: 'aiFix' },
  { g: 'AI', icon: 'i-search', t: 'AI: Search Chat History', d: 'Find a phrase in this conversation', act: 'aiSearchHistory' },
  { g: 'AI', icon: 'i-reset', t: 'AI: Compact Context', d: 'Summarize older messages to free tokens', act: 'aiCompact' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Dark', d: 'Warm neutral, soft amber accent', act: 'themeDark' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Light', d: 'Paper-like, soft daylight', act: 'themeLight' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Midnight', d: 'Cool blue-gray, deep focus', act: 'themeMidnight' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Nord', d: 'Cool arctic blue-gray', act: 'themeNord' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Rose', d: 'Dark plum, rose accent', act: 'themeRose' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Forest', d: 'Green-tinted dark, sage accent', act: 'themeForest' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Graphite', d: 'Neutral gray, high contrast', act: 'themeGraphite' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Dawn', d: 'Warm cream light, teal accent', act: 'themeDawn' },
  { g: 'Git', icon: 'i-git-branch', t: 'Git: Commit', d: 'Focus the commit message (Ctrl+Enter commits)', act: 'gitCommit' },
  { g: 'Git', icon: 'i-plus', t: 'Git: Stage All', d: 'Stage every change in the workspace', act: 'gitStageAll' },
  { g: 'Git', icon: 'i-minus', t: 'Git: Unstage All', d: 'Remove everything from the staging area', act: 'gitUnstageAll' },
  { g: 'Git', icon: 'i-plus', t: 'Git: Stage Current File', d: 'Stage the active file', act: 'gitStageFile' },
  { g: 'Git', icon: 'i-minus', t: 'Git: Unstage Current File', d: 'Unstage the active file', act: 'gitUnstageFile' },
  { g: 'Git', icon: 'i-git-branch', t: 'Git: Open Diff of Current File', d: 'Read-only diff of the active file', act: 'gitOpenDiff' },
  { g: 'Git', icon: 'i-x', t: 'Git: Close Diff', d: 'Return to the editor', act: 'gitCloseDiff' },
  { g: 'Git', icon: 'i-git-branch', t: 'Git: Checkout to...', d: 'Switch to another local branch', act: 'gitCheckout' },
  { g: 'Git', icon: 'i-plus', t: 'Git: Create Branch...', d: 'Create a branch from HEAD and switch to it', act: 'gitCreateBranch' },
  { g: 'Git', icon: 'i-reset', t: 'Git: Refresh', d: 'Reload the change list', act: 'gitRefresh' },
  { g: 'Git', icon: 'i-git-branch', t: 'Git: Toggle Gutter Indicators', d: 'Show or hide change markers in the editor gutter', act: 'toggleGutter' },
  { g: 'Git', icon: 'i-git-branch', t: 'Git: Show Source Control', d: 'Open the Source Control view', act: 'showGit' },
  { g: 'Git', icon: 'i-git-branch', t: 'Pull', d: 'Fetch and merge from origin', act: 'noop' },
  { g: 'Git', icon: 'i-git-branch', t: 'Push', d: 'Publish commits to origin', act: 'noop' },
  { g: 'Terminal', icon: 'i-terminal', t: 'Terminal: New Terminal', d: 'Spawn a shell in the project root', k: 'newTerm', act: 'termNew' },
  { g: 'Terminal', icon: 'i-terminal', t: 'Terminal: Kill Terminal', d: 'Close the active terminal', act: 'termKill' },
  { g: 'Terminal', icon: 'i-terminal', t: 'Terminal: Clear', d: 'Clear the terminal scrollback', act: 'clearTerm' },
  { g: 'Terminal', icon: 'i-terminal', t: 'Terminal: Focus Terminal', d: 'Move the cursor into the terminal', act: 'termFocus' },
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

  if (state.overlay === 'branches') { renderBranchPicker(q); return; }
  if (state.overlay === 'branch-name') {
    palResults.appendChild(el('<div class="pal-empty">Enter a branch name, then press Enter</div>'));
    palIndex = 0;
    return;
  }
  if (state.overlay === 'line') {
    renderLinePicker(q);
    return;
  }
  if (state.overlay === 'symbols') {
    renderSymbolPicker(q);
    return;
  }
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
    // Add extension commands under 'Extensions' group
    if (extensionCommands.size > 0) {
      const extList = [...extensionCommands.entries()].map(([id, cmd]) => ({
        g: 'Extensions', icon: 'i-zap', t: cmd.options.title || id, d: cmd.options.description || '', isExtension: true, extId: id, handler: cmd.handler,
      }));
      if (q) {
        const filtered = extList.map((c) => { const m = fuzzy(q, c.t); return m && { ...c, m, hlT: hl(c.t, m.idxs) }; })
          .filter(Boolean).sort((a, b) => b.m.score - a.m.score);
        filtered.forEach((c) => palItems.push(commandRow(c)));
      } else {
        if (!q && lastGroup !== 'Extensions') {
          palResults.appendChild(el(`<div class="pal-group">Extensions</div>`));
        }
        extList.forEach((c) => palItems.push(commandRow(c)));
      }
    }
  } else if (!q) {
    const files = quickOpenFiles();
    const openPaths = window.Split ? window.Split.tabIds() : [];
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
  if (item.newBranch) { switchPaletteMode('branch-name'); return; }
  if (item.branch !== undefined) { closePalette(); switchBranch(item.branch, false); return; }
  closePalette();
  if (item.full) { openPath(item.full); return; }   // real project file
  if (item.name !== undefined) { // mock file row
    const tab = TAB_FOR_FILE[item.name];
    if (tab) activateTab(tab);
    return;
  }
  if (item.isExtension) {
    try { item.handler?.(); } catch (e) { console.warn('extension command error:', e); }
    return;
  }
  ACTIONS[item.act]?.();
}

/* ------------------------------------------------------------- actions */

// AI selection actions: the editor owns the selection, the sidebar owns the request
function aiSelection(type) {
  if (!TAURI) { showNotice('The AI sidebar needs the desktop app'); return; }
  const sel = window.Engine?.getSelection?.();
  if (!sel || sel.empty) { showNotice('Select some code first'); return; }
  window.AISidebar?.addAction(type, sel);
}
function aiOpenPanel() {
  if (!window.AISidebar?.isOpen?.()) window.AISidebar?.toggle?.();
}

const ACTIONS = {
  noop: () => {},
  aiToggle: () => window.AISidebar?.toggle(),
  aiExplain: () => aiSelection('explain'),
  aiRefactor: () => aiSelection('refactor'),
  aiFix: () => aiSelection('fix'),
  aiCompact: () => { aiOpenPanel(); window.AISidebar?.compactContext?.(); },
  aiSearchHistory: () => { aiOpenPanel(); window.AISidebar?.searchToggle?.(true); },
  // New File: tree action in Tauri with a folder open, otherwise the old in-memory buffer
  fileNew: () => (fileReady() ? FILE_ACTIONS.fileNew() : newUntitled()),
  saveAll: () => window.Engine?.saveAll(),
  openFolder,
  quickOpen: () => {
    openPalette('files');
    if (TAURI && wsRoot) {
      projectFiles = null;    // refresh on every open — the list is cheap
      loadProjectFiles().then(() => { if (state.overlay === 'files') renderPalette(); });
    }
  },
  gotoLine: () => openPalette('line'),
  gotoSymbol: () => openPalette('symbols'),
  navBack,
  navForward,
  prevTab: switchToPrevTab,
  nextTab: switchToNextTab,
  toggleSidebar,
  toggleOutline,
  toggleZen,
  togglePanel,
  showSearch: () => showView('search'),
  complete: () => { if (state.screen === 'editor') window.Engine?.run('complete'); },
  toggleAcAuto: () => setAc('auto', !acState.auto),
  toggleAcSnip: () => setAc('snip', !acState.snip),
  findInFile: () => window.Engine?.find.open(false),
  replaceInFile: () => window.Engine?.find.open(true),
  showGit: () => showView('git'),
  gitCommit: () => { showView('git'); $('#git-msg')?.focus(); },
  gitStageAll: () => stageAll(),
  gitUnstageAll: () => unstageAll(),
  gitStageFile: () => gitCurrentFile((e) => e.worktree && !e.conflict, (e) => stageFiles([e]), 'Nothing to stage for'),
  gitUnstageFile: () => gitCurrentFile((e) => e.index && !e.conflict, (e) => unstageFiles([e]), 'Nothing staged for'),
  gitOpenDiff: () => gitCurrentFile(() => true, (e) => {
    showView('git');
    openDiff(e, !(e.worktree || e.conflict));
  }, 'No changes in'),
  gitCloseDiff: () => closeDiff(),
  gitRefresh: () => refreshGit(),
  toggleGutter: () => setGutter(!gutterOn),
  gitCheckout: () => openBranchPicker(),
  gitCreateBranch: () => openBranchPicker(true),
  openSettings: (window.openSettings = () => setScreen('settings')),
  themeDark: () => setTheme('dark'),
  themeLight: () => setTheme('light'),
  themeMidnight: () => setTheme('midnight'),
  themeNord: () => setTheme('nord'),
  themeRose: () => setTheme('rose'),
  themeForest: () => setTheme('forest'),
  themeGraphite: () => setTheme('graphite'),
  themeDawn: () => setTheme('dawn'),
  closeTab: () => closeTab(),
  ...Object.fromEntries([
    ['splitRight', 'splitRight'], ['splitDown', 'splitDown'], ['closeGroup', 'closeGroup'],
    ['focusNextGroup', 'focusNext'], ['focusPrevGroup', 'focusPrev'], ['moveTabNext', 'moveTabNext'],
    ['toggleMaximize', 'toggleMaximize'], ['equalizeGroups', 'equalize'], ['toggleOrientation', 'toggleOrientation'],
    ['growGroup', 'grow'], ['shrinkGroup', 'shrink'],
  ].map(([act, fn]) => [act, () => { if (state.screen !== 'editor') setScreen('editor'); window.Split?.[fn](); }])),
  ...Object.fromEntries([['Left', 'left'], ['Right', 'right'], ['Up', 'top'], ['Down', 'bottom']].flatMap(([nm, edge]) => [
    [`focus${nm}`, () => { if (state.screen !== 'editor') setScreen('editor'); window.Split?.focusDir(edge); }],
    [`moveTab${nm}`, () => { if (state.screen !== 'editor') setScreen('editor'); window.Split?.moveTabDir(edge); }],
  ])),
  ...Object.fromEntries([1, 2, 3, 4].map((n) => [`focusGroup${n}`, () => {
    if (state.screen !== 'editor') setScreen('editor');
    window.Split?.focusGroup(n);
  }])),
  zoomIn: () => stepZoom(1),
  zoomOut: () => stepZoom(-1),
  zoomReset: () => stepZoom(0),
  ...Object.fromEntries(['toggleComment', 'duplicateDown', 'duplicateUp', 'moveUp', 'moveDown', 'deleteLine',
    'insertBelow', 'insertAbove', 'selectLine'].map((n) => [n, () => window.Engine?.run(n)])),
  clearTerm: () => {
    if (window.TermPanel?.available) { window.TermPanel.clear(); requestAnimationFrame(() => window.TermPanel.focus()); return; }
    $$('.pterm .tl').forEach((n, i) => { if (i > 0) n.remove(); });   // browser mock
  },
  termNew: () => {
    if (window.TermPanel?.available) { window.TermPanel.newTerminal(); return; }
    state.panelOpen = true; state.panelTab = 'terminal'; apply();      // browser mock: just show the panel
  },
  termKill: () => window.TermPanel?.killActive(),
  termFocus: () => {
    if (!window.TermPanel?.available) return;
    openTerminalPanel();
    requestAnimationFrame(() => window.TermPanel.focus());
  },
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
    window.Split?.reset();
    openMockTabs();
    apply();
  },
};

// file actions are meaningless without Tauri and a folder; fileNew above handles its own fallback
for (const [k, fn] of Object.entries(FILE_ACTIONS)) { if (k !== 'fileNew') ACTIONS[k] = fn; }

/* ------------------------------------------------------- open / close */

let paletteReturn = null;   // 'terminal' when the palette was opened from the terminal
const PAL_MODES = {
  commands: ['Type a command…', 'Command', '#i-command'],
  files: ['Search files by name…', 'Files', '#i-search'],
  branches: ['Select a branch to checkout…', 'Branch', '#i-git-branch'],
  'branch-name': ['New branch name (Enter to create)…', 'New Branch', '#i-git-branch'],
  line: ['Go to line…', 'Line', '#i-hash'],
  symbols: ['Go to symbol…', 'Symbol', '#i-hash'],
};
function paintPalMode(mode) {
  const [ph, label, icon] = PAL_MODES[mode] || PAL_MODES.commands;
  palInput.placeholder = ph;
  palMode.textContent = label;
  $('#pal-mode-icon use').setAttribute('href', icon);
}
// change the open palette's mode in place (no close/reopen)
function switchPaletteMode(mode) {
  state.overlay = mode;
  palInput.value = '';
  paintPalMode(mode);
  renderPalette();
  palInput.focus();
}
function openPalette(mode) {
  paletteReturn = window.TermPanel?.hasFocus() ? 'terminal' : null;
  clearTimeout(palHideTimer);   // a close a moment ago must not hide the palette we are opening
  state.overlay = mode;
  palInput.value = '';
  paintPalMode(mode);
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
  palHideTimer = setTimeout(() => { palette.hidden = true; scrim.hidden = true; }, 150);
  palInput.blur();
  if (paletteReturn === 'terminal') { paletteReturn = null; requestAnimationFrame(() => window.TermPanel?.focus()); return; }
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
// Search & replace in project (Fase 13). Tauri: search_project(root, query, opts) →
// { matches: [{ path, line, col, len, text }], truncated } and project_replace(root, query,
// replacement, opts, skipPaths) → { filesChanged, replacements, changedPaths, skipped }.
// col/len are UTF-16 code units — highlight straight from the backend. Browser: mock data,
// literal search only.

const sInput = $('#search-input');
const searchOpts = { caseSensitive: false, wholeWord: false, regex: false };
let searchTimer = null;
let searchSeq = 0;          // guards against out-of-order async results
let srStats = { total: 0, files: 0, truncated: false };   // what Replace All confirms against

// mock provider — in Tauri this comes from invoke('search_project', { opts })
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

// every literal occurrence of the query in one line, honoring the case toggle (mock only)
function findPositions(text, q) {
  const hay = searchOpts.caseSensitive ? text : text.toLowerCase();
  const needle = searchOpts.caseSensitive ? q : q.toLowerCase();
  const pos = [];
  let idx = hay.indexOf(needle);
  while (idx >= 0) { pos.push(idx); idx = hay.indexOf(needle, idx + needle.length); }
  return pos;
}

function setSummary(text, isError = false) {
  const summary = $('#sr-summary');
  summary.textContent = text;
  summary.classList.toggle('sr-error', isError);
}

function srGroupEl(file, icon, count) {
  return el(`<div class="sr-group"><div class="sr-file" role="button"><svg class="icon chev"><use href="#i-chevron"/></svg><svg class="icon ficon"><use href="#${icon}"/></svg><span class="nname">${esc(file)}</span><span class="cnt">${count}</span></div></div>`);
}

function srRowEl({ key, line, col, html }) {
  return el(`<div class="sr-row" data-key="${esc(key)}" data-ln="${line}" data-col="${col}"><span class="sr-ln">${line}</span><span class="sr-text">${html}</span></div>`);
}

function renderSearch() {
  const q = sInput.value;
  const out = $('#search-results');
  out.innerHTML = '';

  if (!q) {
    let total = 0;
    SEARCH_DATA.forEach((g) => {
      total += g.lines.length;
      const grp = srGroupEl(g.file, g.icon, g.lines.length);
      g.lines.forEach((l) => grp.appendChild(srRowEl({ key: TAB_FOR_PATH[g.file] || '', line: l.n, col: 0, html: esc(l.t) })));
      out.appendChild(grp);
    });
    srStats = { total, files: SEARCH_DATA.length, truncated: false };
    setSummary(`${total} results in ${SEARCH_DATA.length} files`);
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
    const grp = srGroupEl(g.file, g.icon, g.rows.length);
    g.rows.forEach((r) => grp.appendChild(srRowEl({ key: TAB_FOR_PATH[g.file] || '', line: r.n, col: 0, html: r.html })));
    out.appendChild(grp);
  });
  srStats = { total, files: groups.length, truncated: false };
  setSummary(`${total} results in ${groups.length} files`);
}

// Tauri: backend search grouped per file, highlighted from backend col/len
async function runTauriSearch() {
  const seq = ++searchSeq;
  const q = sInput.value;
  const out = $('#search-results');
  if (!wsRoot || !q) { out.innerHTML = ''; srStats = { total: 0, files: 0, truncated: false }; setSummary('0 results in 0 files'); return; }
  let report;
  try { report = await invoke('search_project', { root: wsRoot, query: q, opts: { ...searchOpts } }); }
  catch (err) { setSummary(`Search: ${String(err)}`, true); return; }
  if (seq !== searchSeq) return;                 // a newer query superseded this one

  const groups = [];
  const byPath = new Map();
  report.matches.forEach((h) => {
    if (!byPath.has(h.path)) {
      const g = { path: h.path, icon: iconFor(h.path.slice(h.path.lastIndexOf('/') + 1)), grp: null };
      g.grp = srGroupEl(h.path, g.icon, 0);
      byPath.set(h.path, g);
      groups.push(g);
    }
    const g = byPath.get(h.path);
    g.grp.appendChild(srRowEl({ key: h.path, line: h.line, col: h.col, html: markText(h.text, [h.col], h.len) }));
    g.grp.querySelector('.cnt').textContent = g.grp.querySelectorAll('.sr-row').length;
  });

  out.innerHTML = '';
  groups.forEach((g) => out.appendChild(g.grp));
  srStats = { total: report.matches.length, files: groups.length, truncated: report.truncated };
  setSummary(`${report.matches.length} results in ${groups.length} files${report.truncated ? ' (more — cap reached)' : ''}`);
}

function runSearch() {
  clearTimeout(searchTimer);
  if (!TAURI) { renderSearch(); return; }
  searchTimer = setTimeout(runTauriSearch, 250);
}

function runSearchNow() {
  clearTimeout(searchTimer);
  if (!TAURI) { renderSearch(); return; }
  runTauriSearch();
}

function openRow(row) {
  const key = row.dataset.key;
  const line = Number(row.dataset.ln);
  const col = Number(row.dataset.col || 0);
  if (!key) return;
  if (TAURI) { openPath(key, line, col); return; }
  activateTab(key);
  window.Engine?.reveal(line, col);
}

async function runReplaceAll() {
  const q = sInput.value;
  const rep = $('#search-replace').value;
  if (!q) return;
  if (!TAURI) { mockReplaceAll(q, rep); return; }
  if (!wsRoot) { showNotice('Open a folder first'); return; }
  const { total, files, truncated } = srStats;
  if (!total) { showNotice('No matches to replace'); return; }
  const scope = truncated ? ' (results truncated — more files may be affected)' : '';
  if (!confirm(`Replace ${total} occurrence(s) in ${files} file(s)${scope}?`)) return;

  const dirty = window.Engine ? Engine.dirtyIds() : [];
  let report;
  try {
    report = await invoke('project_replace', { root: wsRoot, query: q, replacement: rep, opts: { ...searchOpts }, skipPaths: dirty });
  } catch (err) { setSummary(`Replace: ${String(err)}`, true); return; }

  // clean open buffers must follow the disk (reload is a no-op for dirty/missing ones)
  for (const path of report.changedPaths) {
    if (!hasTab(path) || dirty.includes(path)) continue;
    try {
      const text = await invoke('read_file', { path });
      Engine.reload(path, text);
    } catch { /* keep the old buffer; the next save would overwrite the change */ }
  }

  runSearchNow();
  const parts = [`Replaced ${report.replacements} in ${report.filesChanged} file(s)`];
  const skips = report.skipped.slice(0, 3).map((s) =>
    `${s.path.slice(s.path.lastIndexOf('/') + 1)} (${s.reason === 'dirty' ? 'unsaved' : s.reason})`);
  if (report.skipped.length > 3) skips.push('…');
  if (skips.length) parts.push(`skipped: ${skips.join(', ')}`);
  showNotice(parts.join('; '));
}

// mock replace mutates the in-memory sample so the UI flow can be previewed
function mockReplaceAll(q, rep) {
  const escRe = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let total = 0, files = 0;
  SEARCH_DATA.forEach((g) => {
    let touched = 0;
    g.lines.forEach((l) => {
      const n = findPositions(l.t, q).length;
      if (!n) return;
      total += n;
      touched++;
      l.t = searchOpts.caseSensitive
        ? l.t.split(q).join(rep)
        : l.t.replace(new RegExp(escRe, 'gi'), () => rep);
    });
    if (touched) files++;
  });
  renderSearch();
  showNotice(`Replaced ${total} in ${files} file(s) (mock)`);
}

sInput.addEventListener('input', runSearch);
sInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.ctrlKey && !e.altKey) { e.preventDefault(); runSearchNow(); }
  if (e.ctrlKey && e.altKey && e.key === 'Enter') { e.preventDefault(); runReplaceAll(); }
});
$('#search-replace').addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.altKey && e.key === 'Enter') { e.preventDefault(); runReplaceAll(); }
});
$('#search-replace-all').addEventListener('click', runReplaceAll);
$('#search-results').addEventListener('click', (e) => {
  const row = e.target.closest('.sr-row');
  if (row) { openRow(row); return; }
  const file = e.target.closest('.sr-file');
  if (file) file.closest('.sr-group').classList.toggle('closed');
});
['#opt-case', '#opt-word', '#opt-regex'].forEach((sel, i) => {
  const key = ['caseSensitive', 'wholeWord', 'regex'][i];
  $(sel).addEventListener('click', (e) => {
    searchOpts[key] = !searchOpts[key];
    e.currentTarget.classList.toggle('on', searchOpts[key]);
    runSearchNow();
  });
});
$('#search-replace-toggle').addEventListener('click', () =>
  $('.side-view[data-sv="search"]').classList.toggle('show-replace'));

/* ============================================= tauri: file watcher === */

// Self-write suppression: paths written by the editor, suppressed for 500 ms
const SUPPRESS_WINDOW_MS = 500;
let suppressMap = new Map();  // path -> timestamp of last internal write
let watchReady = false;
let zenPending = false;

// Record timestamp BEFORE invoke to suppress self-writes
function suppressWatch(paths) {
  const now = Date.now();
  for (const p of paths) suppressMap.set(p, now);
  // Clean old entries
  for (const [p, ts] of suppressMap) {
    if (now - ts > SUPPRESS_WINDOW_MS) suppressMap.delete(p);
  }
}
// Expose globally for engine.js
window.suppressWatch = suppressWatch;

function isSelfWrite(path) {
  const ts = suppressMap.get(path);
  return ts && (Date.now() - ts < SUPPRESS_WINDOW_MS);
}

// Process a batch of filesystem events
async function onWatchBatch(batch) {
  if (!watchReady || !TAURI) return;
  const { events, overflow } = batch;

  // Overflow: full rescan instead of individual events
  if (overflow) {
    await fullRescan();
    return;
  }

  // Filter self-writes
  const external = events.filter((e) => !isSelfWrite(e.path));
  if (external.length === 0) return;

  // Group by kind
  const modified = external.filter((e) => e.kind === 'modify' || e.kind === 'create');
  const removed = external.filter((e) => e.kind === 'remove');

  // Process modifications
  const conflictPaths = [];
  for (const e of modified) {
    const result = await processModified(e.path);
    if (result === 'conflict') conflictPaths.push(e.path);
  }

  // Process removals
  for (const e of removed) {
    await processRemoved(e.path);
  }

  // Show conflict dialog for dirty buffers
  if (conflictPaths.length > 0) {
    await showConflictNotices(conflictPaths);
  }

  // Refresh tree and git (batched)
  await refreshTreeAndGit(external);
}

// Reload clean buffer, return 'conflict' for dirty
async function processModified(path) {
  if (!window.Split?.hasTab(path)) return 'none';

  // Check if dirty
  if (window.Engine?.isDirty(path)) {
    return 'conflict';
  }

  // Reload clean buffer
  try {
    const text = await invoke('read_file', { path });
    const result = window.Engine?.reload(path, text);
    return result === 'reloaded' ? 'reloaded' : 'none';
  } catch (e) {
    console.warn('Failed to reload', path, e);
    return 'error';
  }
}

// Close clean tab, prompt for dirty
async function processRemoved(path) {
  if (!window.Split?.hasTab(path)) return;

  // Clean buffer: close tab
  if (!window.Engine?.isDirty(path)) {
    window.Engine?.closeUnder(path);
    window.Split?.closeUnder(path);
    return;
  }

  // Dirty buffer: show conflict
  await showConflictNotice(path, { deleted: true });
}

// Show conflict notices for multiple paths
async function showConflictNotices(paths) {
  for (const path of paths) {
    await showConflictNotice(path);
  }
}

// Show conflict dialog (Reload/Keep)
async function showConflictNotice(path, opts = {}) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const deleted = opts.deleted;

  const msg = deleted
    ? `${name} was deleted. Keep unsaved changes?`
    : `${name} changed on disk. Reload or keep your changes?`;

  const action = window.confirm(msg + '\n\nOK = Reload from disk\nCancel = Keep your changes');

  if (action) {
    // Reload: close dirty buffer, reopen fresh
    try {
      if (deleted) {
        // File deleted: close tab, buffer released
        window.Engine?.closeUnder(path);
        window.Split?.closeUnder(path);
      } else {
        // Force reload dirty: close + reopen
        const scroll = window.Engine?.snapshotScroll();
        window.Engine?.closeUnder(path);
        window.Split?.closeUnder(path);
        const text = await invoke('read_file', { path });
        const lang = window.Engine?.detectLang ? window.Engine.detectLang(name) : 'plain';
        window.Engine?.open(path, name, lang, text);
        window.Split?.openTab(path, name);
        window.Engine?.restoreScroll(scroll);
      }
    } catch (e) {
      showNotice(`Failed to reload ${name}: ${errText(e)}`);
    }
  }
  // else: Keep changes, buffer stays dirty
}

// Full rescan: reload all clean buffers
async function fullRescan() {
  if (!TAURI || !wsRoot) return;

  // Get all open tab paths
  const allTabs = window.Split?.tabIds() ?? [];
  const dirtySet = new Set(window.Engine?.dirtyIds() ?? []);

  // Reload clean buffers
  for (const id of allTabs) {
    if (dirtySet.has(id)) continue;

    try {
      const text = await invoke('read_file', { path: id });
      window.Engine?.reload(id, text);
    } catch {
      // File might be deleted
      if (!window.Engine?.isDirty(id)) {
        window.Engine?.closeUnder(id);
        window.Split?.closeUnder(id);
      }
    }
  }

  // Refresh tree and git
  await reloadBranch(wsRoot);
  refreshGit();
}

// Refresh tree branches and git status
async function refreshTreeAndGit(events) {
  // Collect affected directories
  const dirs = new Set();
  for (const e of events) {
    const dir = e.path.slice(0, e.path.lastIndexOf('/'));
    if (dir) dirs.add(dir);
  }

  // Reload affected branches
  for (const dir of dirs) {
    await reloadBranch(dir);
  }

  // Refresh git status
  refreshGit();
}

// Setup file watcher event listeners
function setupWatcher() {
  if (!TAURI) return;

  // Listen for batch events
  TAURI.event.listen('watch://batch', (event) => {
    if (state.zen) { zenPending = true; return; }
    onWatchBatch(event.payload);
  });

  // Listen for errors
  TAURI.event.listen('watch://error', (event) => {
    showNotice(`File watcher error: ${event.payload.message}`);
    watchReady = false;
  });
}

// Start the watcher for the current workspace root
async function startWatcher() {
  if (!TAURI || !wsRoot) return;

  try {
    await invoke('watch_start', { root: wsRoot });
    watchReady = true;
  } catch (e) {
    console.warn('Watcher failed to start:', e);
  }
}

// Stop the watcher
async function stopWatcher() {
  if (!TAURI) return;

  watchReady = false;
  try {
    await invoke('watch_stop');
  } catch { /* ignore */ }
}

// Hook Engine.onSaved for backend suppression
function initWatcherHooks() {
  if (!TAURI) return;

  if (window.Engine) {
    const origOnSaved = Engine.onSaved;
    Engine.onSaved = (id) => {
      invoke('watch_suppress', { path: id }).catch(() => {});
      if (origOnSaved) origOnSaved(id);
    };
  }
}

/* ============================================= tauri: git & session === */

/* ------------------------------------------------------- source control */
// Panel (Staged Changes / Changes), diff overlay, commit. Backend commands: git_changes, git_diff, git_stage,
// git_unstage, git_stage_all, git_unstage_all, git_discard, git_commit. In the browser (TAURI null) the same code
// runs against an in-memory mock repo (`mockGitCall`) so the panel and overlay can be previewed and screenshotted.
// Every write goes through gitOp -> runFileOp (serial with file ops), then ALWAYS refreshes the status.

let gitEntries = [];         // [{ path (relative), index, worktree, conflict, orig }]
let gitGen = 0;              // anti-stale token for refreshGit
let diffGen = 0;             // anti-stale token for the diff overlay
let diffState = null;        // { path, staged, untracked, text } while the overlay is open
let gitBusy = false;
const GIT_ORDER = ['M', 'A', 'D', 'R', '?'];
const GIT_LETTER = { M: 'm', A: 'a', D: 'd', R: 'r', C: 'r', T: 'm', '?': 'u', '!': 'x' };
const GIT_NAME = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', '?': 'Untracked', '!': 'Merge conflict' };
const GIT_ACTS = {
  open: ['Open File', 'i-file'], discard: ['Discard Changes', 'i-undo'], stage: ['Stage', 'i-plus'], unstage: ['Unstage', 'i-minus'],
};
const gitReady = () => !TAURI || fileReady();
const gitCall = (cmd, args) => (TAURI ? invoke(cmd, args) : mockGitCall(cmd, args || {}));
const lastDir = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');

// one badge letter per file for the tree dots (same precedence the backend's git_status used)
function gitStatusOf(e) {
  const s = e.index + e.worktree;
  for (const f of GIT_ORDER) if (s.includes(f)) return f;
  return 'M';
}
const stagedOf = () => gitEntries.filter((e) => e.index && !e.conflict);
const changesOf = () => gitEntries.filter((e) => e.conflict || e.worktree);

// source control pane + tree dots; runs when the view opens, on boot and after every git op
// opts.keep: refresh the status only (gutter baselines stay valid); every other caller may have changed HEAD
async function refreshGit(opts = {}) {
  syncGutterAsk();
  if (!opts.keep) window.Engine?.gutter?.invalidate();   // sync, before any await: a refresh that loses to a newer one still marks baselines stale
  if (!gitReady()) { refreshBranch(); return; }
  refreshBranch();
  const gen = ++gitGen;
  const root = wsRoot;
  let entries;
  try { entries = await gitCall('git_changes'); }
  catch { return; }                              // backend error: keep what is shown (and the gutter as it is)
  if (gen !== gitGen || root !== wsRoot) return; // a newer refresh or another folder won
  gitEntries = entries;
  if (TAURI) {
    gitMap = {};
    entries.forEach((e) => { gitMap[e.path] = gitStatusOf(e); });
  }
  renderGitPanel();
  if (TAURI) refreshTreeDots();
  syncDiff();
  refreshBases().catch(() => {});                // not awaited: the panel and gitOp never wait for the gutter
}

/* ---- gutter baselines (the engine owns the hunks; this file owns every git call) ---- */
let gutterOn = true;                             // 'tencode-git-gutter': '0' = off
function syncGutterAsk() { window.Engine?.gutter?.setCanAsk(gitReady() && gutterOn); }

// HEAD text for the shown buffers (or `only` ids). Per-buffer request numbers in the engine drop stale answers.
async function refreshBases({ ids: only } = {}) {
  const G = window.Engine?.gutter;
  if (!gutterOn || !G) return;
  const ids = only ?? G.wanted();
  if (!ids.length) return;
  const reqs = G.begin(ids), root = wsRoot;
  // a staged rename exists in HEAD under its old name
  const paths = ids.map((id) => { const e = gitEntryFor(id); return e?.orig ? gitAbs(e.orig) : id; });
  const res = [];
  try {
    for (let i = 0; i < paths.length; i += 64) res.push(...await gitCall('git_head_bases', { paths: paths.slice(i, i + 64) }));
  } catch { G.clearAsked(ids); return; }          // all or nothing: keep the last state
  if (root !== wsRoot) return;
  if (res.length !== ids.length) { G.clearAsked(ids); return; }
  ids.forEach((id, i) => {
    const r = res[i], e = gitEntryFor(id);
    const isNew = !!e && (e.worktree === '?' || e.index === 'A');
    const state = r?.status === 'ok' ? 'ok' : r?.status === 'missing' && isNew ? 'added' : 'none';
    G.setBase(id, { state, text: r?.text ?? '' }, reqs[i]);
  });
}

function setGutter(on) {
  gutterOn = !!on;
  try { localStorage.setItem('tencode-git-gutter', gutterOn ? '1' : '0'); } catch { /* private mode */ }
  syncGutterAsk();
  window.Engine?.gutter?.setEnabled(gutterOn);
  if (gutterOn) refreshBases().catch(() => {});
  showNotice(`Git gutter indicators ${gutterOn ? 'on' : 'off'}`);
}

// a shown buffer has no (fresh) baseline: status first for new files, otherwise just the baselines
async function gutterNeed(ids, withEntries) {
  try { await (withEntries ? refreshGit({ keep: true }) : refreshBases()); }
  finally { window.Engine?.gutter?.clearAsked(ids); }
}

// save: HEAD did not change, so refetch only the saved buffers (no status) when they have a baseline
const savedIds = new Set();
let savedTimer = 0;
function gutterSaved(id) {
  if (!TAURI || !fileReady() || !gutterOn) return;
  savedIds.add(id);
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => {
    const G = window.Engine?.gutter, ids = [...savedIds];
    savedIds.clear();
    if (!G || !gitReady() || fileOpBusy) return;
    const shown = new Set(G.wanted());
    const have = [], need = [];
    for (const sid of ids) {
      if (!shown.has(sid)) continue;
      const st = G.debug(sid)?.state;
      (st === 'ok' || st === 'added' ? have : need).push(sid);
    }
    if (need.length) refreshGit({ keep: true });
    if (have.length) refreshBases({ ids: have }).catch(() => {});
  }, 400);
  // Update outline on save for active buffer
  if (id === window.Split?.activeId?.()) scheduleOutlineUpdate();
}

// click on a marker: open that file's diff (id comes from the clicked view, not from the active tab)
function gutterClick(id) {
  if (!gitReady()) return;
  const e = gitEntryFor(id);
  if (!e) { showNotice(`No changes in ${id.slice(id.lastIndexOf('/') + 1)}`); return; }
  showView('git');
  openDiff(e, !(e.worktree || e.conflict));
}

function gitRowEl(e, staged) {
  const name = e.path.slice(e.path.lastIndexOf('/') + 1);
  const dir = lastDir(e.path);
  const letter = staged ? e.index : e.conflict ? '!' : e.worktree;
  const acts = staged ? ['unstage'] : e.conflict ? [] : ['discard', 'stage'];
  if (letter !== 'D' && !(staged && e.index === 'D')) acts.unshift('open');
  const btns = acts.map((a) => `<button type="button" class="row-act${a === 'discard' ? ' danger' : ''}" data-gact="${a}" tabindex="-1" title="${GIT_ACTS[a][0]}" aria-label="${GIT_ACTS[a][0]}"><svg class="icon"><use href="#${GIT_ACTS[a][1]}"/></svg></button>`).join('');
  const orig = e.orig ? ` (from ${e.orig})` : '';
  const row = el(`<div class="node file git-row${e.conflict ? ' conflict' : ''}" role="listitem" tabindex="-1" title="${esc(e.path + orig)}">
    <span class="tw"></span><svg class="icon ficon"><use href="#${iconFor(name)}"/></svg>
    <span class="nname">${esc(name)}</span>${dir ? `<span class="gdir">${esc(dir)}</span>` : ''}
    <span class="row-acts">${btns}</span>
    <span class="gst ${GIT_LETTER[letter] || 'm'}" title="${GIT_NAME[letter] || 'Modified'}">${letter === '?' ? 'U' : esc(letter)}</span>
  </div>`);
  row.dataset.path = e.path;
  row.dataset.staged = staged ? '1' : '';
  return row;
}

function paintDiffSel() {
  $$('.git-row').forEach((r) => {
    r.classList.toggle('sel', !!diffState && r.dataset.path === diffState.path && !!r.dataset.staged === diffState.staged);
  });
}

function renderGitPanel() {
  const staged = stagedOf();
  const changes = changesOf();
  const prevFocus = document.activeElement?.closest?.('.git-row');
  const focusKey = prevFocus ? `${prevFocus.dataset.staged}|${prevFocus.dataset.path}` : null;
  const fill = (id, list, isStaged) => {
    const box = $(id);
    box.textContent = '';
    list.forEach((e) => box.appendChild(gitRowEl(e, isStaged)));
  };
  fill('#git-staged', staged, true);
  fill('#git-changes', changes, false);
  $('#git-staged-grp').hidden = !staged.length;
  $('#git-changes-grp').hidden = !changes.length;
  $('#git-staged-n').textContent = String(staged.length);
  $('#git-changes-n').textContent = String(changes.length);
  const empty = $('#git-empty');
  empty.hidden = !!(staged.length || changes.length);
  empty.textContent = gitReady() ? 'No changes' : 'Open a folder to use Git';
  const first = $('.git-row');
  if (first) first.tabIndex = 0;
  if (focusKey) {
    const again = $$('.git-row').find((r) => `${r.dataset.staged}|${r.dataset.path}` === focusKey);
    (again || first)?.focus({ preventScroll: true });
  }
  paintDiffSel();
  updateCommitBtn();
}

function setGitBusy(b) {
  gitBusy = b;
  $('.side-view[data-sv="git"]').classList.toggle('busy', b);
  updateCommitBtn();
}

function commitBlocker() {
  if (!gitReady()) return 'Open a folder to use Git';
  if (gitBusy) return 'Working…';
  if (!$('#git-msg').value.trim()) return 'Enter a commit message';
  if (!stagedOf().length) return 'Nothing staged to commit';
  return '';
}
function updateCommitBtn() {
  const btn = $('#git-commit');
  const why = commitBlocker();
  btn.disabled = !!why;
  btn.title = why || 'Commit staged changes (Ctrl+Enter)';
  $('#git-stage-all').disabled = gitBusy || !changesOf().some((e) => !e.conflict);
  $('#git-unstage-all').disabled = gitBusy;
}

// serial git write: no overlap with another file op, errors become a notice, the status is always refreshed
async function gitOp(fn) {
  if (!gitReady()) { showNotice('Open a folder to use Git'); return false; }
  if (fileOpBusy) { showNotice('Another file operation is running'); return false; }
  const root = wsRoot;
  setGitBusy(true);
  try {
    const ok = await runFileOp(fn);
    if (root === wsRoot) await refreshGit();
    return ok;
  } finally { setGitBusy(false); }
}

/* ------------------------------------------------- branch indicator + picker */
// status bar / titlebar indicator; hidden outside a repo. Ahead/behind come from refs that already exist locally.
async function refreshBranch() {
  if (!gitReady()) { branchInfo = null; paintBranch(); return; }
  const gen = ++branchGen;
  const root = wsRoot;
  let info;
  try { info = await gitCall('git_branches'); }
  catch { return; }                               // keep what is shown
  if (gen !== branchGen || root !== wsRoot) return;
  branchInfo = info && info.inRepo ? info : null;
  paintBranch();
}
function paintBranch() {
  const b = branchInfo;
  const btn = $('#sb-branch');
  const tb = $('#tb-branch');
  if (!btn || !tb) return;
  btn.hidden = !b;
  tb.hidden = !b || state.screen === 'welcome';
  if (!b) return;
  const name = b.detached ? (b.head || 'HEAD') : b.current;
  $('#sb-bname').textContent = name;
  $('#tb-bname').textContent = name;
  btn.classList.toggle('detached', !!b.detached);
  const sync = $('#sb-sync');
  const parts = [];
  const words = [];
  if (b.upstream && b.ahead) { parts.push(`↑${b.ahead}`); words.push(`${b.ahead} ahead`); }
  if (b.upstream && b.behind) { parts.push(`↓${b.behind}`); words.push(`${b.behind} behind`); }
  sync.hidden = !parts.length;
  sync.textContent = parts.join(' ');
  const syncWords = words.length ? `${words.join(', ')} ${b.upstream}` : '';
  sync.title = syncWords;
  const what = b.detached ? `Detached HEAD at ${b.head}` : `Branch ${b.current}`;
  btn.title = `${what}${syncWords ? ` (${syncWords})` : ''} - click to switch branch`;
  btn.setAttribute('aria-label', `${what}${syncWords ? `, ${syncWords}` : ''}. Switch branch`);
}
async function openBranchPicker(create = false) {
  if (!gitReady()) { showNotice('Open a folder to use Git'); return; }
  await refreshBranch();
  if (!branchInfo) { showNotice('Not a git repository'); return; }
  openPalette(create ? 'branch-name' : 'branches');
}
function renderBranchPicker(q) {
  const b = branchInfo;
  if (!b) return;
  const mk = (cls, html, item) => {
    const row = el(`<div class="pal-row ${cls}" role="option">${html}</div>`);
    row._item = item;
    palResults.appendChild(row);
    palItems.push(row);
    return row;
  };
  mk('', '<svg class="icon pr-icon"><use href="#i-plus"/></svg><span class="pr-title">Create new branch…</span>', { newBranch: true });
  if (b.detached) {
    palResults.appendChild(el(`<div class="pal-row info" role="note">HEAD detached at ${esc(b.head || '')}</div>`));
  }
  let list = b.branches.map((n) => ({ n, hlN: esc(n), score: 0 }));
  if (q) {
    list = b.branches
      .map((n) => { const m = fuzzy(q, n); return m && { n, hlN: hl(n, m.idxs), score: m.score }; })
      .filter(Boolean)
      .sort((x, y) => y.score - x.score);
  }
  let curRow = -1;
  list.forEach(({ n, hlN }) => {
    const cur = !b.detached && n === b.current;
    const row = mk(`br${cur ? ' cur' : ''}`,
      `<svg class="icon pr-icon"><use href="#i-git-branch"/></svg><span class="pr-title">${hlN}</span>${cur ? '<span class="pr-check" aria-label="current branch"><svg class="icon"><use href="#i-check"/></svg></span>' : ''}`,
      { branch: n });
    row.setAttribute('aria-selected', cur ? 'true' : 'false');
    if (cur) curRow = palItems.length - 1;
  });
  if (!list.length) palResults.appendChild(el('<div class="pal-empty">No matching branches</div>'));
  palIndex = !q && curRow >= 0 ? curRow : (q && list.length ? 1 : 0);
  paintPal();
}

// Go to Line picker: parse "123" or "123:45" (1-based line, 0-based col)
function renderLinePicker(q) {
  if (!q) {
    palResults.appendChild(el('<div class="pal-empty">Enter a line number (e.g. 42 or 42:10)</div>'));
    palIndex = 0;
    return;
  }
  const m = /^(\d+)(?::(\d+))?$/.exec(q);
  if (!m) {
    palResults.appendChild(el('<div class="pal-err">Invalid line number</div>'));
    palIndex = 0;
    return;
  }
  const line = Number(m[1]);
  const col = m[2] !== undefined ? Number(m[2]) : 0;
  const row = el('<div class="pal-row" role="option"><svg class="icon pr-icon"><use href="#i-hash"/></svg><span class="pr-title">Go to line ' + line + (m[2] ? ', column ' + col : '') + '</span></div>');
  row._item = { gotoLine: true, line, col };
  palResults.appendChild(row);
  palItems.push(row);
  palIndex = 0;
  paintPal();
}

function acceptGoToLine() {
  const q = palInput.value.trim();
  if (!q) return false;
  const m = /^(\d+)(?::(\d+))?$/.exec(q);
  if (!m) return false;
  const line = Number(m[1]);
  const col = m[2] !== undefined ? Number(m[2]) : 0;
  closePalette();
  // push current position before jumping
  const activeId = window.Split?.activeId?.();
  if (activeId) pushNavHistory(activeId, line, col);
  window.Engine?.reveal(line, col);
  return true;
}

// Go to Symbol picker: fuzzy filter symbols from active buffer
function renderSymbolPicker(q) {
  const activeId = window.Split?.activeId?.();
  const buf = activeId ? window.Engine?.stats?.docText?.(activeId) : null;
  const lang = activeId ? window.Engine?.stats?.docLang?.(activeId) : 'plain';
  if (!buf) {
    palResults.appendChild(el('<div class="pal-empty">No file open</div>'));
    palIndex = 0;
    return;
  }
  const syms = window.Lang?.symbols?.(buf.join('\n'), lang) || [];
  if (!syms.length) {
    palResults.appendChild(el('<div class="pal-empty">No symbols found</div>'));
    palIndex = 0;
    return;
  }
  let list = syms;
  if (q) {
    list = syms
      .map((s) => { const m = fuzzy(q, s.name); return m && { ...s, m, hlName: hl(s.name, m.idxs) }; })
      .filter(Boolean)
      .sort((a, b) => b.m.score - a.m.score);
    if (!list.length) {
      palResults.appendChild(el('<div class="pal-empty">No symbols found</div>'));
      palIndex = 0;
      return;
    }
  }
  list.forEach((s) => {
    const hlName = s.hlName || esc(s.name);
    const kindIcon = s.kind === 'function' ? 'fn' : s.kind === 'method' ? 'fn' : s.kind === 'class' ? 'class' : s.kind === 'struct' ? 'struct' : s.kind === 'enum' ? 'enum' : s.kind === 'constant' ? 'const' : s.kind === 'variable' ? 'var' : s.kind === 'heading' ? 'h' : 'sym';
    const row = el(`<div class="pal-row" role="option"><svg class="icon pr-icon"><use href="#i-hash"/></svg><span class="pr-title">${hlName}</span><span class="pr-desc">${kindIcon} (line ${s.line + 1})</span></div>`);
    row._item = { symbol: true, line: s.line + 1, col: s.col + 1 };
    palResults.appendChild(row);
    palItems.push(row);
  });
  palIndex = 0;
  paintPal();
}

function acceptGoToSymbol() {
  const row = palItems[palIndex];
  if (!row || !row._item?.symbol) return false;
  const { line, col } = row._item;
  closePalette();
  // push current position before jumping
  const activeId = window.Split?.activeId?.();
  if (activeId) pushNavHistory(activeId, line, col);
  window.Engine?.reveal(line, col);
  return true;
}

/* ------------------------------------------------- navigation history */

// Record current caret position before a navigation jump
function pushNavHistoryCurrent() {
  const activeId = window.Split?.activeId?.();
  if (!activeId) return;
  const st = window.Engine?.stats;
  if (!st) return;
  // Get caret position from the active view (line/col are 1-indexed in API)
  const sel = window.Engine?.activeView && window.Engine?.stats?.docText?.(activeId);
  if (sel === undefined) return;
  // We need to get the caret position - use a callback approach via onSel or query active state
  // For now, record via Engine.reveal which uses the active view's state
  // The active view stores caret in st.sel.hy/hx (0-indexed)
  // We can't access this directly, so we'll record position after reveal
}

// Record destination position after a navigation jump
function pushNavHistoryDest() {
  const activeId = window.Split?.activeId?.();
  if (!activeId) return;
  // The reveal() sets caret, we read it back via Engine's internal state
  // This is called immediately after reveal, so the position is current
}

// Push a navigation entry: called with explicit path, line, col
function pushNavHistory(path, line, col) {
  if (!path) return;
  // Skip if identical to current entry at navIndex
  const cur = state.navHistory[state.navIndex];
  if (cur && cur.path === path && cur.line === line && cur.col === col) return;
  // Truncate forward history if we're not at the end
  if (state.navIndex < state.navHistory.length - 1) {
    state.navHistory = state.navHistory.slice(0, state.navIndex + 1);
  }
  // Push new entry
  state.navHistory.push({ path, line, col });
  // Enforce max length (drop oldest)
  if (state.navHistory.length > NAV_HISTORY_MAX) {
    state.navHistory.shift();
  } else {
    state.navIndex++;
  }
  // Keep navIndex in sync
  state.navIndex = state.navHistory.length - 1;
}

// Navigate back in history (Alt+Left)
function navBack() {
  if (state.navIndex <= 0) return;
  state.navIndex--;
  const entry = state.navHistory[state.navIndex];
  if (!entry) return;
  jumpToHistoryEntry(entry);
}

// Navigate forward in history (Alt+Right)
function navForward() {
  if (state.navIndex >= state.navHistory.length - 1) return;
  state.navIndex++;
  const entry = state.navHistory[state.navIndex];
  if (!entry) return;
  jumpToHistoryEntry(entry);
}

// Jump to a history entry (opens file if needed, places caret)
function jumpToHistoryEntry(entry) {
  const { path, line, col } = entry;
  // Check if file is still open
  if (!hasTab(path)) {
    // File was closed - try to reopen it
    if (TAURI) {
      // Use openPath to read and open the file
      openPath(path, line).then(() => {
        // After open, place caret at exact position
        window.Engine?.reveal(line, col);
      });
      return;
    }
    // Browser mock: file no longer available, skip with notice
    showNotice('File no longer open');
    return;
  }
  // File is open - activate tab and place caret
  if (state.screen !== 'editor') setScreen('editor');
  activateTab(path);
  window.Engine?.reveal(line, col);
}

/* ------------------------------------------------------- tab MRU */

// Update MRU when a tab is activated
function updateTabMRU(path) {
  if (!path) return;
  // Remove if already present
  const idx = state.tabMRU.indexOf(path);
  if (idx >= 0) state.tabMRU.splice(idx, 1);
  // Push to front
  state.tabMRU.unshift(path);
}

// Remove path from MRU (tab closed)
function removeFromTabMRU(path) {
  const idx = state.tabMRU.indexOf(path);
  if (idx >= 0) state.tabMRU.splice(idx, 1);
}

// Rekey path in MRU (rename)
function rekeyTabMRU(oldPath, newPath) {
  const idx = state.tabMRU.indexOf(oldPath);
  if (idx >= 0) state.tabMRU[idx] = newPath;
}

// Get valid MRU tabs (skip paths no longer open)
function validMRUTabs() {
  const openTabs = window.Split?.tabIds?.() ?? [];
  const openSet = new Set(openTabs);
  return state.tabMRU.filter((p) => openSet.has(p));
}

// Switch to previous tab in MRU order (Ctrl+Tab)
function switchToPrevTab() {
  const mru = validMRUTabs();
  if (mru.length < 2) return;
  // MRU[0] is current, MRU[1] is previous
  const prev = mru[1];
  if (state.screen !== 'editor') setScreen('editor');
  activateTab(prev);
}

// Switch to next tab in MRU order (Ctrl+Shift+Tab)
function switchToNextTab() {
  const mru = validMRUTabs();
  if (mru.length < 2) return;
  // MRU[0] is current, last is oldest
  const next = mru[mru.length - 1];
  if (state.screen !== 'editor') setScreen('editor');
  activateTab(next);
}

/* ------------------------------------------------------- outline panel */

let outlineDebounceTimer = null;
const OUTLINE_DEBOUNCE_MS = 150;

// Render outline panel with symbols from active buffer
function renderOutline() {
  const body = $('#outline-body');
  if (!body) return;
  body.textContent = '';

  // Check if we have an active buffer
  const activeId = window.Split?.activeId?.();
  if (!activeId) {
    body.appendChild(el('<div class="outline-empty">No file open</div>'));
    return;
  }

  // Get buffer content and language
  const st = window.Engine?.stats;
  if (!st) {
    body.appendChild(el('<div class="outline-empty">No file open</div>'));
    return;
  }

  const lines = st.docText(activeId);
  if (!lines || lines.length === 0) {
    body.appendChild(el('<div class="outline-empty">Empty file</div>'));
    return;
  }

  // Determine language from file path
  const lang = window.Engine?.langLabel?.(activeId) || 'plain';
  const langId = lang.toLowerCase().replace(/[^a-z]/g, '');

  // Get symbols
  const symbols = window.Lang?.symbols?.(lines.join('\n'), langId) || [];
  if (symbols.length === 0) {
    body.appendChild(el('<div class="outline-empty">No symbols found</div>'));
    return;
  }

  // Render symbol list (textContent only, no innerHTML with file data)
  const frag = document.createDocumentFragment();
  symbols.forEach((s) => {
    const kindLabel = s.kind === 'function' ? 'fn' : s.kind === 'method' ? 'fn' : s.kind === 'class' ? 'C' : s.kind === 'struct' ? 'S' : s.kind === 'enum' ? 'E' : s.kind === 'constant' ? 'K' : s.kind === 'variable' ? 'v' : s.kind === 'heading' ? 'H' : '•';
    const item = el(`<div class="outline-item" role="button" tabindex="0"><span class="outline-kind"></span><span class="outline-name"></span><span class="outline-line"></span></div>`);
    item.querySelector('.outline-kind').textContent = kindLabel;
    item.querySelector('.outline-name').textContent = s.name;
    item.querySelector('.outline-line').textContent = s.line + 1;
    item.dataset.line = s.line + 1;
    item.dataset.col = s.col + 1;
    item.addEventListener('click', () => {
      const line = Number(item.dataset.line);
      const col = Number(item.dataset.col);
      pushNavHistory(activeId, line, col);
      window.Engine?.reveal(line, col);
    });
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        item.click();
      }
    });
    frag.appendChild(item);
  });
  body.appendChild(frag);
}

// Schedule outline update with debounce (called on tab change / save)
function scheduleOutlineUpdate() {
  clearTimeout(outlineDebounceTimer);
  outlineDebounceTimer = setTimeout(renderOutline, OUTLINE_DEBOUNCE_MS);
}

// Toggle outline panel visibility
function toggleOutline() {
  if (state.view !== 'outline') {
    showView('outline');
    renderOutline();
  } else {
    toggleSidebar();
  }
}

async function submitBranchName() {
  const name = palInput.value.trim();
  const fail = (m) => {
    palResults.innerHTML = '';
    palResults.appendChild(el(`<div class="pal-err" role="alert" aria-live="polite">${esc(m)}</div>`));
    palInput.focus();
  };
  if (!name) { fail('Enter a branch name'); return; }
  if (name.startsWith('-')) { fail("Branch name cannot start with '-'"); return; }
  try { await gitCall('git_check_branch', { name }); }
  catch (e) { if (state.overlay === 'branch-name') fail(errText(e)); return; }
  if (state.overlay !== 'branch-name') return;
  closePalette();
  switchBranch(name, true);
}
let branchSubmitting = false;
const submitBranchNameOnce = async () => {
  if (branchSubmitting) return;                    // double Enter while the check is in flight
  branchSubmitting = true;
  try { await submitBranchName(); }
  finally { branchSubmitting = false; }
};
// checkout (create=false) or create+checkout (create=true); serial with other file ops, status always refreshed
async function switchBranch(target, create) {
  if (!gitReady()) { showNotice('Open a folder to use Git'); return false; }
  if (fileOpBusy) { showNotice('Another file operation is running'); return false; }
  if (!create && branchInfo && !branchInfo.detached && target === branchInfo.current) {
    showNotice(`Already on '${target}'`);
    return true;
  }
  let saveFirst = false;
  if (!create) {
    const dirty = window.Engine?.dirtyIds() ?? [];
    if (dirty.length) {
      const n = dirty.length;
      if (!window.confirm(`${n} modified file${n > 1 ? 's' : ''} will be saved to disk before switching to '${target}'. If the switch is refused, the file${n > 1 ? 's stay' : ' stays'} saved. Continue?`)) return false;
      if (fileOpBusy) { showNotice('Another file operation is running'); return false; }   // a file op may have started during the confirm
      saveFirst = true;
    }
  }
  closeDiff();
  let report = null;
  // save + checkout + sync run inside one runFileOp (via gitOp), so no file op can interleave
  const ok = await gitOp(async () => {
    let saved = false;
    if (saveFirst) {
      try { await window.Engine.saveAll(); saved = true; }
      catch (e) { throw new Error(`Could not save: ${errText(e)}. Branch not changed.`); }
    }
    try { await gitCall(create ? 'git_create_branch' : 'git_checkout', { name: target }); }
    catch (e) { throw saved ? new Error(`${errText(e)} (files were already saved)`) : e; }
    if (!create && TAURI) report = await syncAfterCheckout();
  });
  if (!ok) return false;
  if (create) { showNotice(`Created and switched to '${target}'`); return true; }
  const bits = [`Switched to '${target}'`];
  if (report?.reloaded) bits.push(`reloaded ${report.reloaded}`);
  if (report?.closed.length) bits.push(`closed ${report.closed.length} missing: ${report.closed.slice(0, 3).join(', ')}${report.closed.length > 3 ? ', …' : ''}`);
  if (report?.unsaved.length) bits.push(`${report.unsaved.length} unsaved not reloaded`);
  if (report?.other) bits.push(`${report.other} could not be read`);
  showNotice(bits.join(' · '));
  return true;
}
// after a checkout: refresh open buffers from disk, close clean tabs whose file is gone, reload the tree
async function syncAfterCheckout() {
  const report = { reloaded: 0, closed: [], unsaved: [], other: 0 };
  const root = wsRoot;
  const ids = (window.Split?.tabIds() ?? []).filter((id) => id.startsWith('/'));
  for (const id of new Set(ids)) {
    if (root !== wsRoot) return report;
    const name = id.slice(id.lastIndexOf('/') + 1);
    let text;
    try { text = await invoke('read_file', { path: id }); }
    catch (e) {
      if (/No such file|not found|os error 2/i.test(errText(e)) && !window.Engine?.isDirty(id)) {
        window.Engine?.closeUnder(id);
        window.Split?.closeUnder(id);
        report.closed.push(name);
      } else if (/No such file|not found|os error 2/i.test(errText(e))) report.unsaved.push(name);
      else report.other++;
      continue;
    }
    const r = window.Engine?.reload(id, text);
    if (r === 'reloaded') report.reloaded++;
    else if (r === 'dirty') report.unsaved.push(name);
  }
  if (report.closed.length) scheduleSessionSave();
  if (root === wsRoot) await reloadBranch(wsRoot);
  return report;
}
// window regains focus (external `git checkout` in a terminal, another tool): refresh status + indicator
let focusRefreshTimer = null;
function focusRefresh() {
  clearTimeout(focusRefreshTimer);
  focusRefreshTimer = setTimeout(() => {
    if (TAURI && fileReady() && !fileOpBusy && !document.hidden) refreshGit();
  }, 300);
}
window.addEventListener('focus', focusRefresh);
document.addEventListener('visibilitychange', focusRefresh);
const gitAbs = (rel) => toAbs(rel);
const stageFiles = (entries) => gitOp(() => gitCall('git_stage', { paths: entries.map((e) => gitAbs(e.path)) }));
// a staged rename needs both sides unstaged, otherwise the old path stays staged as a deletion
const unstageFiles = (entries) => gitOp(() => gitCall('git_unstage', {
  paths: [...new Set(entries.flatMap((e) => (e.orig ? [gitAbs(e.path), gitAbs(e.orig)] : [gitAbs(e.path)])))],
}));
const stageAll = () => gitOp(() => gitCall('git_stage_all'));
const unstageAll = () => gitOp(() => gitCall('git_unstage_all'));

async function discardFile(e) {
  const untracked = e.worktree === '?';
  const name = e.path.slice(e.path.lastIndexOf('/') + 1);
  const q = untracked ? `Delete untracked file ${name}? This cannot be undone.` : `Discard changes to ${name}? This cannot be undone.`;
  if (!window.confirm(q)) return;
  const abs = gitAbs(e.path);
  const ok = await gitOp(() => gitCall('git_discard', { path: abs, untracked }));
  // there is no buffer-reload path in the engine: never touch the buffer, just say so
  if (ok && TAURI && hasTab(abs)) {
    showNotice(window.Engine?.isDirty(abs) ? `${name} has unsaved edits; the editor was not changed` : `${name} is open in the editor; reopen it to see the discarded state`);
  }
}

async function commitStaged() {
  const ta = $('#git-msg');
  const why = commitBlocker();
  if (why) { showNotice(why); if (why === 'Enter a commit message') ta.focus(); return; }
  const sent = ta.value;
  let summary = '';
  const ok = await gitOp(async () => { summary = await gitCall('git_commit', { message: sent }); });
  if (!ok) return;
  if (ta.value === sent) { ta.value = ''; autosizeMsg(); updateCommitBtn(); }
  showNotice(`Committed ${summary}`);
}

function autosizeMsg() {
  const ta = $('#git-msg');
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight + 2, 104)}px`;
}

/* -------------------------------------------------------- diff overlay */

const diffOpen = () => !$('#diffview').hidden;

function closeDiff() {
  if (!diffState && !diffOpen()) return;
  diffGen++;
  diffState = null;
  $('#diffview').hidden = true;
  $('#dv-body').textContent = '';
  paintDiffSel();
}

function diffMessage(text) {
  const body = $('#dv-body');
  body.textContent = '';
  const m = document.createElement('div');
  m.className = 'dv-msg';
  m.textContent = text;
  body.appendChild(m);
}

function diffNotice(text) {
  const n = $('#dv-notice');
  n.textContent = text || '';
  n.hidden = !text;
}

// textContent only: file contents never reach innerHTML
function renderDiff(res) {
  const body = $('#dv-body');
  const keep = body.scrollTop;
  diffNotice('');
  $('#dv-stat').textContent = '';
  if (res.binary) { diffMessage('Binary file not shown'); return; }
  if (res.empty) { diffMessage('No differences to show'); return; }
  const G = window.GitDiff;
  const { lines, total, truncated } = G.parseDiff(res.text);
  const st = G.stat(lines);
  $('#dv-stat').textContent = `+${st.add} −${st.del}`;
  const frag = document.createDocumentFragment();
  const wrap = document.createElement('div');
  wrap.className = 'dv-lines';
  for (const l of lines) {
    const row = document.createElement('div');
    row.className = `dl ${l.t}`;
    const mk = (cls, txt) => { const s = document.createElement('span'); s.className = cls; s.textContent = txt; row.appendChild(s); };
    mk('dn', l.oldNo ? String(l.oldNo) : '');
    mk('dn', l.newNo ? String(l.newNo) : '');
    mk('dg', l.t === 'add' ? '+' : l.t === 'del' ? '−' : '');
    mk('dt', l.text);
    wrap.appendChild(row);
  }
  frag.appendChild(wrap);
  body.textContent = '';
  body.appendChild(frag);
  body.scrollTop = keep;
  if (res.truncated) diffNotice('Diff truncated: only the first 512 KiB are shown');
  else if (truncated) diffNotice(`Diff truncated: first ${lines.length.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} lines shown`);
}

async function openDiff(entry, staged) {
  if (!gitReady()) return;
  const untracked = !staged && entry.worktree === '?';
  const same = diffState && diffState.path === entry.path && diffState.staged === staged;
  const gen = ++diffGen;
  diffState = { path: entry.path, staged, untracked, text: same ? diffState.text : null, tab: state.activeTab };
  $('#diffview').hidden = false;
  $('#dv-path').textContent = entry.orig ? `${entry.orig} → ${entry.path}` : entry.path;
  $('#dv-badge').textContent = staged ? 'Staged' : untracked ? 'Untracked' : 'Working tree';
  $('#dv-open').disabled = (staged ? entry.index : entry.worktree) === 'D';
  if (!same) { $('#dv-body').scrollTop = 0; diffMessage('Loading…'); diffNotice(''); $('#dv-stat').textContent = ''; }
  paintDiffSel();
  let res;
  try { res = await gitCall('git_diff', { path: gitAbs(entry.path), staged, untracked }); }
  catch (err) {
    if (gen !== diffGen) return;
    diffState.text = null;
    diffMessage(errText(err));
    showNotice(errText(err));
    return;
  }
  if (gen !== diffGen) return;
  const sig = `${res.binary}|${res.empty}|${res.truncated}|${res.text}`;
  if (same && diffState.text === sig) return;     // unchanged: keep scroll and DOM
  diffState.text = sig;
  renderDiff(res);
}

// after a status refresh: reload the open diff, move it to the other side or close it when the file left that list
function syncDiff() {
  if (!diffState) return;
  const { path, staged } = diffState;
  const e = gitEntries.find((x) => x.path === path);
  if (!e) { closeDiff(); return; }
  const inStaged = !!e.index && !e.conflict;
  const inChanges = e.conflict || !!e.worktree;
  if (staged ? inStaged : inChanges) { openDiff(e, staged); return; }
  if (staged ? inChanges : inStaged) { openDiff(e, !staged); return; }
  closeDiff();
}

function gitEntryFor(abs) {
  const rel = toRel(abs);
  return gitEntries.find((e) => e.path === rel);
}
function activeFilePath() { return state.activeTab && !String(state.activeTab).startsWith('untitled:') ? state.activeTab : null; }

// palette actions on the active tab's file: `ok(entry)` picks usable entries, otherwise a notice names the file
function gitCurrentFile(ok, run, none) {
  if (!gitReady()) { showNotice('Open a folder to use Git'); return; }
  const abs = activeFilePath();
  if (!abs) { showNotice('No file open'); return; }
  const e = gitEntryFor(abs);
  if (e && ok(e)) run(e);
  else showNotice(`${none} ${abs.slice(abs.lastIndexOf('/') + 1)}`);
}

function wireGitPanel() {
  const ta = $('#git-msg');
  ta.addEventListener('input', () => { autosizeMsg(); updateCommitBtn(); });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) { e.preventDefault(); commitStaged(); }
  });
  $('#git-commit').addEventListener('click', commitStaged);
  $('#git-stage-all').addEventListener('click', stageAll);
  $('#git-unstage-all').addEventListener('click', unstageAll);
  $('#git-refresh').addEventListener('click', () => refreshGit());
  const entryOf = (row) => gitEntries.find((x) => x.path === row.dataset.path);
  const list = $('.git-scroll');
  list.addEventListener('click', (ev) => {
    const row = ev.target.closest('.git-row');
    if (!row) return;
    const e = entryOf(row);
    if (!e) return;
    const btn = ev.target.closest('.row-act');
    if (!btn) { row.focus({ preventScroll: true }); openDiff(e, !!row.dataset.staged); return; }
    ev.stopPropagation();
    if (gitBusy) return;
    const act = btn.dataset.gact;
    if (act === 'stage') stageFiles([e]);
    else if (act === 'unstage') unstageFiles([e]);
    else if (act === 'discard') discardFile(e);
    else if (act === 'open') { if (TAURI) openPath(gitAbs(e.path)); else showNotice('Open File works in the desktop app'); }
  });
  list.addEventListener('keydown', (ev) => {
    const row = ev.target.closest?.('.git-row');
    if (!row) return;
    if (ev.target.closest('.row-act')) return;
    const rows = $$('.git-row');
    const i = rows.indexOf(row);
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const nx = rows[Math.max(0, Math.min(rows.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)))];
      rows.forEach((r) => { r.tabIndex = -1; });
      nx.tabIndex = 0;
      nx.focus();
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      const e = entryOf(row);
      if (e) openDiff(e, !!row.dataset.staged);
    }
  });
  $('#dv-close').addEventListener('click', () => closeDiff());
  $('#dv-open').addEventListener('click', () => {
    if (!diffState) return;
    const p = gitAbs(diffState.path);
    closeDiff();
    if (TAURI) openPath(p);
  });
  // Escape closes the overlay while focus is in it or in the source control list (palette / menus handle theirs first)
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !diffOpen() || state.overlay || e.defaultPrevented) return;
    const a = document.activeElement;
    if (!a?.closest?.('#diffview, .git-scroll')) return;
    e.preventDefault();
    const inDiff = !!a.closest('#diffview');
    closeDiff();
    if (inDiff && state.screen === 'editor' && !state.zen) window.Engine?.focus();
  });
  renderGitPanel();
}

/* ---- browser mock repo (TAURI null): same panel code, in-memory state ---- */
const MOCK_DIFF = `diff --git a/src/lib.rs b/src/lib.rs
index 3f2a1c4..9be07d2 100644
--- a/src/lib.rs
+++ b/src/lib.rs
@@ -12,7 +12,9 @@ pub fn run() {
     let app = tauri::Builder::default()
         .manage(WorkspaceRoot(Mutex::new(None)))
-        .manage(TermState::default())
+        .manage(TermState::default())
+        .manage(GitState::default())
         .invoke_handler(tauri::generate_handler![
             list_dir,
             read_file,
@@ -40,6 +42,8 @@ fn git_status(root: String) -> Result<Vec<GitChange>, String> {
     let output = match Command::new("git")
-        .args(["-C", &root, "status", "--porcelain=v1"])
+        .args(["-C", &root, "status", "--porcelain=v1", "-z"])
+        .env("LC_ALL", "C")
         .output()
     {
         Ok(out) if out.status.success() => out,
`;
const mockBases = new Map();   // buffer id -> baseline text handed out by the mock git_head_bases
let mockEntries = [
  { path: 'README.md', index: 'A', worktree: '', conflict: false, orig: '' },
  { path: 'src/lib.rs', index: 'M', worktree: 'M', conflict: false, orig: '' },
  { path: 'src/main.rs', index: '', worktree: 'M', conflict: false, orig: '' },
  { path: 'tauri.conf.json', index: '', worktree: '?', conflict: false, orig: '' },
];
const mockBranch = {
  current: 'main', detached: false, head: 'a1b2c3d', upstream: 'origin/main', ahead: 2, behind: 0,
  branches: ['main', 'feat/palette', 'fix/tree-dots'],
};
function mockGitCall(cmd, a) {
  const find = (p) => mockEntries.find((e) => e.path === p);
  const stage = (e) => { if (e && e.worktree) { e.index = e.worktree === '?' ? 'A' : e.worktree; e.worktree = ''; } };
  const unstage = (e) => { if (e && e.index) { e.worktree = e.index === 'A' ? '?' : (e.worktree || e.index); e.index = ''; } };
  const prune = () => { mockEntries = mockEntries.filter((e) => e.index || e.worktree); };
  switch (cmd) {
    case 'git_changes': return Promise.resolve(mockEntries.map((e) => ({ ...e })));
    case 'git_diff': return Promise.resolve({ text: MOCK_DIFF, binary: false, truncated: false, empty: false });
    case 'git_head_bases':   // preview only: a baseline derived once from the buffer (row 5 changed, row 9 new, two rows near 15 removed)
      return Promise.resolve((a.paths || []).map((p) => {
        if (!mockBases.has(p)) {
          const lines = window.Engine?.stats.docText(p) ?? [];
          if (!lines.length) return { status: 'missing', text: '' };
          const b = lines.slice();
          b.splice(15, 0, '    // removed in the working tree', '    let gone = true;');
          b.splice(8, 1);
          b[4] += ' // old';
          mockBases.set(p, b.join('\n'));
        }
        return { status: 'ok', text: mockBases.get(p) };
      }));
    case 'git_stage': a.paths.forEach((p) => stage(find(p))); break;
    case 'git_unstage': a.paths.forEach((p) => unstage(find(p))); prune(); break;
    case 'git_stage_all': mockEntries.forEach(stage); break;
    case 'git_unstage_all': mockEntries.forEach(unstage); prune(); break;
    case 'git_discard': mockEntries = mockEntries.filter((e) => e.path !== a.path || e.index); mockEntries.forEach((e) => { if (e.path === a.path) e.worktree = ''; }); break;
    case 'git_commit': {
      const msg = String(a.message || '').trim();
      if (!msg) return Promise.reject('Commit message is empty');
      if (!mockEntries.some((e) => e.index)) return Promise.reject('Nothing staged to commit');
      mockEntries.forEach((e) => { e.index = ''; });
      prune();
      return Promise.resolve(`a1b2c3d ${msg.split('\n')[0]}`);
    }
    case 'git_branches': return Promise.resolve({ inRepo: true, ...mockBranch, branches: [...mockBranch.branches] });
    case 'git_check_branch': {
      const n = String(a.name || '');
      if (!n) return Promise.reject('Enter a branch name');
      if (/^-|\s|\.\.|[~^:?*[\\]|\.lock$|\/$|^@$|@\{/.test(n)) return Promise.reject(`'${n}' is not a valid branch name`);
      if (mockBranch.branches.includes(n)) return Promise.reject(`Branch '${n}' already exists`);
      return Promise.resolve();
    }
    case 'git_checkout':
      if (!mockBranch.branches.includes(a.name)) return Promise.reject(`Branch '${a.name}' does not exist`);
      mockBranch.current = a.name;
      mockBranch.detached = false;
      return Promise.resolve();
    case 'git_create_branch':
      mockBranch.branches.unshift(a.name);
      mockBranch.current = a.name;
      mockBranch.detached = false;
      mockBranch.ahead = 0;
      return Promise.resolve();
    default: break;
  }
  return Promise.resolve();
}

let sessionTimer = null;

// debounced persistence after any tab open / close / activate
function scheduleSessionSave() {
  if (!TAURI || !wsRoot) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    // v3: split tree; `tabs`/`activeTab`/`groups`/`dir`/`ratios` stay as a flat approximation for older builds
    if (!window.Split) return;
    invoke('save_session', { root: wsRoot, session: window.Split.toSession() }).catch(() => {});
  }, 500);
}

// reopen the persisted groups and tabs (missing files are skipped; old sessions load into one group)
async function restoreSession(remap = (p) => p) {
  let session;
  try { session = await invoke('load_session', { root: wsRoot }); } catch { return; }
  if (!session || typeof session !== 'object' || !window.Split) return;
  const EG = window.EditorGroups;
  const desc = EG.mapDescTabs(EG.fromSession(session), remap);
  const loaded = new Set();
  for (const p of new Set(EG.descLeaves(desc).flatMap((g) => g.tabs))) {   // each file is read once, however many groups show it
    try {
      const text = await invoke('read_file', { path: p });
      const name = p.slice(p.lastIndexOf('/') + 1);
      window.Engine?.open(p, name, langFor(name), text);
      loaded.add(p);
    } catch { /* missing file — skip that tab */ }
  }
  window.Split.restore(desc, loaded);
}
// startup: mount the stored root, render the tree, restore tabs — or welcome
async function bootTauri() {
  // first, before the welcome early-return: the terminal does not need a workspace
  if (window.TermPanel?.available) {
    try {
      await window.TermPanel.init({
        invoke, listen: TAURI.event.listen.bind(TAURI.event), getRoot: () => wsRoot, getFontSize: () => state.fs,
        getPanelTab: () => state.panelTab, notice: showNotice, openPanel: openTerminalPanel, zoomDir,
        restoreFocus: () => { if (state.screen === 'editor' && !state.zen) window.Engine?.focus(); },
      });
    } catch (err) { console.warn('terminal init failed', err); }
  }
  // Load recent workspaces for welcome screen
  await loadRecentWorkspaces();
  if (!wsRoot) { setScreen('welcome'); return; }
  const stored = wsRoot;
  let entries;
  try {
    wsRoot = await invoke('set_root', { path: stored });   // canonical; confines file ops to it
    entries = await invoke('list_dir', { path: wsRoot });
  } catch {
    wsRoot = null;                               // stored root vanished
    try { localStorage.removeItem('tencode-root'); } catch { /* private mode */ }
    setScreen('welcome');
    return;
  }
  // a symlinked or non-canonical stored root: rewrite it and map restored tab paths (per component)
  if (wsRoot !== stored) {
    try { localStorage.setItem('tencode-root', wsRoot); } catch { /* private mode */ }
  }
  treeCache.set(wsRoot, entries);
  renderTree();
  refreshGit();
  await restoreSession((p) => remapPath(p, stored, wsRoot));
  // File watcher: setup listeners and start after root is set
  setupWatcher();
  initWatcherHooks();
  await startWatcher();
  setScreen('editor');
  // Add to recent workspaces
  invoke('recent_add', { path: wsRoot }).catch(() => {});
  // Load extensions after workspace is ready
  if (window.ExtensionSystem?.loadAll) {
    await window.ExtensionSystem.loadAll();
    renderExtensionsPanel();
  }
}

/* ========================================================== settings === */

function setTheme(t) {
  if (!THEMES.includes(t)) t = 'dark';
  state.theme = t;
  try { localStorage.setItem('tencode-theme', t); } catch { /* private mode */ }
  apply();
  window.TermPanel?.applyTheme();
}

$$('.theme-card').forEach((c) => c.addEventListener('click', () => setTheme(c.dataset.themeSet)));

/* autocomplete switches: persisted ('0' = off; anything else, missing or a storage error = on) */
const AC_KEYS = { auto: 'tencode-ac-auto', snip: 'tencode-ac-snip' };
const AC_SW = { auto: '#sw-ac-auto', snip: '#sw-ac-snip' };
const acState = { auto: true, snip: true };
function syncAc() {
  for (const k of Object.keys(AC_KEYS)) {
    const sw = $(AC_SW[k]);
    if (!sw) continue;
    sw.classList.toggle('on', acState[k]);
    sw.setAttribute('aria-checked', String(acState[k]));
  }
  window.Engine?.setCompleteOptions({ auto: acState.auto, snippets: acState.snip });
}
function setAc(which, on) {
  acState[which] = !!on;
  try { localStorage.setItem(AC_KEYS[which], on ? '1' : '0'); } catch { /* private mode */ }
  syncAc();
}
for (const k of Object.keys(AC_KEYS)) {
  try { acState[k] = localStorage.getItem(AC_KEYS[k]) !== '0'; } catch { /* private mode */ }
}
$$('.sw').forEach((s) => s.addEventListener('click', () => {
  const on = s.classList.toggle('on');
  s.setAttribute('aria-checked', on);
  if (s.id === 'sw-guides') app.classList.toggle('no-guides', !on);
  if (s.id === 'sw-liga') app.classList.toggle('no-liga', !on);
  if (s.id === 'sw-ac-auto') setAc('auto', on);
  if (s.id === 'sw-ac-snip') setAc('snip', on);
}));

$$('#fs-dec, #fs-inc').forEach((b) => b.addEventListener('click', () => setFontSize(state.fs + (b.id === 'fs-inc' ? 0.5 : -0.5))));

/* ======================================================= keybindings === */

window.addEventListener('keydown', (e) => {
  // terminal focused: the shell owns every key except the pass-through list
  if (window.TermPanel?.owns(e) && !window.TermPanel.passThrough(e)) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();

  // palette is open → it owns the keyboard
  if (state.overlay) {
    if (e.key === 'Escape') { e.preventDefault(); closePalette(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); movePal(1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); movePal(-1); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (state.overlay === 'branch-name') submitBranchNameOnce();
      else if (state.overlay === 'line') acceptGoToLine();
      else if (state.overlay === 'symbols') acceptGoToSymbol();
      else runPal(palIndex);
      return;
    }
    if (mod && !e.shiftKey && key === 'p') { e.preventDefault(); closePalette(); openPalette('files'); return; }
    if (mod && e.shiftKey && key === 'p') { e.preventDefault(); closePalette(); openPalette('commands'); return; }
    return; // typing goes to the input
  }

  // app-level shortcuts
  if (mod && e.shiftKey && key === 'p') { e.preventDefault(); openPalette('commands'); return; }
  if (mod && !e.shiftKey && key === 'k') { e.preventDefault(); openPalette('commands'); return; }
  if (mod && !e.shiftKey && key === 'p') { e.preventDefault(); openPalette('files'); return; }
  if (mod && !e.shiftKey && key === 'g') { e.preventDefault(); openPalette('line'); return; }
  if (mod && e.shiftKey && key === 'o') { e.preventDefault(); openPalette('symbols'); return; }
  if (mod && key === 'b') { e.preventDefault(); toggleSidebar(); return; }
  if (mod && e.shiftKey && key === 'z') { e.preventDefault(); toggleZen(); return; }
  if (mod && !e.altKey && (e.code === 'Backquote' || e.key === '`' || e.key === '~')) {
    e.preventDefault();
    if (e.shiftKey) ACTIONS.termNew(); else togglePanel();
    return;
  }
  if (mod && e.shiftKey && key === 'a') { e.preventDefault(); window.AISidebar?.toggle(); return; }
  if (mod && e.shiftKey && key === 'e') { e.preventDefault(); aiSelection('explain'); return; }
  if (mod && e.shiftKey && key === 'r') { e.preventDefault(); aiSelection('refactor'); return; }
  // Ctrl+Shift+F is Search unless focus is in the AI composer (then it is "fix selection")
  if (mod && e.shiftKey && key === 'f') {
    e.preventDefault();
    if (window.AISidebar?.isOpen?.() && document.activeElement?.closest?.('.ai-composer')) aiSelection('fix');
    else showView('search');
    return;
  }
  if (mod && e.key === ',') { e.preventDefault(); setScreen('settings'); return; }
  // Ctrl+Tab / Ctrl+Shift+Tab: switch tabs in MRU order (no Alt, editor screen only)
  if (state.screen === 'editor' && mod && !e.altKey && key === 'tab') {
    e.preventDefault();
    if (e.shiftKey) switchToNextTab(); else switchToPrevTab();
    return;
  }
  // Ctrl/Cmd+Alt+Arrow: focus the neighbouring group. Chosen because Alt+Up/Down and Shift+Alt+Up/Down are line
  // commands, Ctrl+Shift+Arrow selects words, Alt+Left/Right is history and Ctrl+K is the palette. Desktops that
  // bind it to workspace switching never deliver it (palette entries "Focus Group Left/Right/Up/Down" always work).
  // AltGr layouts report ctrl+alt: they keep their characters/caret.
  // Alt+Left/Right: navigation history (when editor focused, no Ctrl/Cmd)
  if (state.screen === 'editor' && e.altKey && !mod && !e.shiftKey && !e.getModifierState?.('AltGraph')) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); navBack(); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); navForward(); return; }
  }
  if (state.screen === 'editor' && window.Split && mod && e.altKey && !e.shiftKey && !e.getModifierState?.('AltGraph') && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
    e.preventDefault();
    window.Split.focusDir({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' }[e.key]);
    return;
  }
  // editor groups (editor screen only). Ctrl+\ is SIGQUIT in a shell, so the terminal gate above never lets it through
  if (state.screen === 'editor' && window.Split && !e.altKey) {
    if (mod && e.code === 'Backslash') { e.preventDefault(); if (e.shiftKey) ACTIONS.moveTabNext(); else ACTIONS.splitRight(); return; }
    if (mod && !e.shiftKey && /^Digit[1-4]$/.test(e.code)) { e.preventDefault(); window.Split.focusGroup(Number(e.code.slice(5))); return; }
    if (!mod && e.key === 'F6') { e.preventDefault(); if (e.shiftKey) window.Split.focusPrev(); else window.Split.focusNext(); return; }
  }
  // tree file ops on the selected item
  if (!mod && !e.altKey && !e.shiftKey && (e.key === 'F2' || e.key === 'Delete') && treeKeysOk()) {
    e.preventDefault();
    if (e.key === 'F2') fileRename(); else fileDelete();
    return;
  }
  // file commands — every branch preventDefaults so the webview never acts on them
  if (mod && e.shiftKey && key === 's') { e.preventDefault(); window.Engine?.saveAll(); return; }
  if (mod && key === 's') { e.preventDefault(); window.Engine?.save(); return; }
  if (mod && key === 'n') { e.preventDefault(); newUntitled(); return; }             // browser: in-memory buffer too
  if (mod && key === 'w') { e.preventDefault(); closeTab(); return; }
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

/* ================================================================ zoom === */
const ZOOM_STEPS = [70, 80, 90, 100, 110, 125, 150, 175, 200];
const ZOOM_KEY = 'tencode-zoom';
// pure: stored/arbitrary value -> a valid step (default 100)
const validZoom = (v) => { const n = Number(v); return ZOOM_STEPS.includes(n) ? n : 100; };
// pure: next step in direction dir (+1/-1), clamped; 0 resets
function nextZoom(cur, dir) {
  if (dir === 0) return 100;
  let i = ZOOM_STEPS.indexOf(cur);
  if (i < 0) i = ZOOM_STEPS.indexOf(100);
  return ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, i + dir))];
}
// pure: key event -> 1 (in) / -1 (out) / 0 (reset) / null. Ctrl or Cmd only, no Alt (AltGr).
function zoomDir(e) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key, c = e.code;
  if (c === 'NumpadAdd' || k === '+' || k === '=' || c === 'Equal') return 1;
  if (c === 'NumpadSubtract' || k === '-' || k === '_' || c === 'Minus') return -1;
  if (c === 'Numpad0' || c === 'Digit0' || k === '0') return 0;
  return null;
}
let zoomPct = 100;
let zoomHintTimer = null;
function showZoomHint(text) {
  let h = $('#zoom-hint');
  if (!h) { h = el('<div id="zoom-hint" role="status"></div>'); document.body.appendChild(h); }
  h.textContent = text;
  requestAnimationFrame(() => h.classList.add('show'));
  clearTimeout(zoomHintTimer);
  zoomHintTimer = setTimeout(() => h.classList.remove('show'), 1000);
}
function applyZoom(pct, hint) {
  zoomPct = validZoom(pct);
  const wv = TAURI?.webview?.getCurrentWebview?.();
  if (wv?.setZoom) {
    html.style.removeProperty('zoom');
    Promise.resolve(wv.setZoom(zoomPct / 100)).catch(() => { html.style.zoom = String(zoomPct / 100); });
  } else {
    html.style.zoom = String(zoomPct / 100);   // browser mock mode
  }
  try { localStorage.setItem(ZOOM_KEY, String(zoomPct)); } catch { /* private mode */ }
  requestAnimationFrame(() => { window.Engine?.relayout(); window.TermPanel?.remeasure(); window.Split?.revealActive?.(); });
  if (hint) showZoomHint(`Zoom ${zoomPct}%`);
}
function stepZoom(dir) { closeGearMenu(false); applyZoom(nextZoom(zoomPct, dir), true); }
// capture phase: wins over the editor, find widget and palette inputs, and over the webview's own zoom
window.addEventListener('keydown', (e) => {
  if (window.TermPanel?.owns(e) && !window.TermPanel.passThrough(e)) return;
  const d = zoomDir(e);
  if (d === null) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (!e.repeat || d !== 0) stepZoom(d);
}, true);
// Ctrl+wheel: over the editor change the code font size, elsewhere just block the webview zoom
let wheelAt = 0;
window.addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  if (!e.target.closest?.('.ed-surface') || !e.deltaY) return;
  const now = performance.now();
  if (now - wheelAt < 50) return;
  wheelAt = now;
  setFontSize(state.fs + (e.deltaY < 0 ? 1 : -1));
}, { passive: false, capture: true });
/* ============================================================ gear menu === */
const gearBtn = $('.rail-btn[data-view="settings"]');
const gearMenu = $('#gear-menu');
const THEME_NAMES = { dark: 'Lumen Dark', light: 'Lumen Light', midnight: 'Midnight', nord: 'Nord', rose: 'Rose',
  forest: 'Forest', graphite: 'Graphite', dawn: 'Dawn' };
// pure: keep a w×h box at (x,y) fully inside the viewport with margin m
function clampPos(x, y, w, h, vw, vh, m = 8) {
  return { x: Math.max(m, Math.min(x, vw - w - m)), y: Math.max(m, Math.min(y, vh - h - m)) };
}
function setFontSize(v) {
  state.fs = Math.min(18, Math.max(11, v));
  html.style.setProperty('--fs-code', `${state.fs}px`);
  $('#fs-value').textContent = state.fs.toFixed(1);
  try { localStorage.setItem('tencode-fs', String(state.fs)); } catch { /* private mode */ }
  window.Engine?.relayout();
  window.TermPanel?.setFontSize(state.fs);
}
const gearOpen = () => !!gearMenu && !gearMenu.hidden;
function gearItems() {
  const kb = KB[state.platform];
  const items = [
    { head: 'Quick' },
    { label: 'Command Palette', icon: 'i-command', key: kb.palette, run: () => openPalette('commands') },
    { label: 'Quick Open File', icon: 'i-search', key: kb.files, run: () => ACTIONS.quickOpen() },
  ];
  if (TAURI) items.push({ label: 'Open Folder…', icon: 'i-folder', key: kb.open, run: () => openFolder() });
  items.push({ label: 'Settings', icon: 'i-gear', key: kb.settings, run: () => setScreen('settings') },
    { sep: true }, { head: 'View' },
    { label: 'Toggle Sidebar', icon: 'i-sidebar', key: kb.sidebar, check: state.sidebarOpen && !state.zen, run: toggleSidebar },
    { label: 'Toggle Terminal Panel', icon: 'i-terminal', key: kb.terminal, check: state.panelOpen, run: togglePanel },
    { label: 'New Terminal', icon: 'i-plus', key: kb.newTerm, run: () => ACTIONS.termNew() },
    { label: 'Zen Mode', icon: 'i-focus', key: kb.zen, check: state.zen, run: toggleZen },
    { sep: true }, { head: `Zoom · ${zoomPct}%` },
    { label: 'Zoom In', icon: 'i-plus', key: kb.zoomIn, run: () => stepZoom(1) },
    { label: 'Zoom Out', icon: 'i-minus', key: kb.zoomOut, run: () => stepZoom(-1) },
    { label: 'Reset Zoom', icon: 'i-reset', key: kb.zoomReset, run: () => stepZoom(0) },
    { sep: true }, { head: 'Color Theme' });
  THEMES.forEach((t) => items.push({ label: THEME_NAMES[t] || t, theme: t, radio: true, check: state.theme === t, run: () => setTheme(t) }));
  items.push({ sep: true }, { head: `Font Size · ${state.fs.toFixed(1)}px` },
    { label: 'Increase Font Size', icon: 'i-plus', run: () => setFontSize(state.fs + 0.5) },
    { label: 'Decrease Font Size', icon: 'i-minus', run: () => setFontSize(state.fs - 0.5) },
    { label: 'Reset Font Size', icon: 'i-reset', run: () => setFontSize(13.5) });
  return items;
}
let gearRows = [];
function closeGearMenu(refocus = true) {
  if (!gearOpen()) return;
  gearMenu.classList.remove('open');
  gearMenu.hidden = true;
  gearRows = [];
  gearBtn.classList.remove('menu-open');
  gearBtn.setAttribute('aria-expanded', 'false');
  if (refocus) gearBtn.focus();
}
function positionGearMenu() {
  const r = gearBtn.getBoundingClientRect();
  const w = gearMenu.offsetWidth;
  const h = gearMenu.offsetHeight;
  const p = clampPos(r.right + 6, r.bottom - h, w, h, window.innerWidth, window.innerHeight);
  gearMenu.style.left = `${p.x}px`;
  gearMenu.style.top = `${p.y}px`;
}
function openGearMenu() {
  closeCtxMenu();
  gearMenu.textContent = '';
  gearRows = [];
  gearItems().forEach((m) => {
    if (m.sep) { gearMenu.appendChild(el('<div class="ctx-sep" role="separator"></div>')); return; }
    if (m.head) { const h = el('<div class="gm-head" role="presentation"></div>'); h.textContent = m.head; gearMenu.appendChild(h); return; }
    const role = m.radio ? 'menuitemradio' : m.check !== undefined ? 'menuitemcheckbox' : 'menuitem';
    const lead = m.theme ? `<i class="gm-dot" data-pv="${m.theme}"></i>` : `<svg class="icon"><use href="#${m.icon}"/></svg>`;
    const row = el(`<div class="ctx-item" role="${role}" tabindex="-1">${lead}<span class="ctx-label"></span></div>`);
    $('.ctx-label', row).textContent = m.label;
    if (m.key) { const k = el('<span class="kbd"></span>'); k.textContent = m.key; row.appendChild(k); }
    if (m.check !== undefined) {
      row.setAttribute('aria-checked', String(!!m.check));
      row.appendChild(el('<svg class="icon gm-check"><use href="#i-check"/></svg>'));
    }
    row.fn = m.run;
    gearMenu.appendChild(row);
    gearRows.push(row);
  });
  gearMenu.hidden = false;
  positionGearMenu();
  gearBtn.classList.add('menu-open');
  gearBtn.setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => gearMenu.classList.add('open'));
}
function runGearRow(row) {
  if (!row?.fn) return;
  const fn = row.fn;
  closeGearMenu(true);
  fn();
}
function focusGearRow(i) {
  if (gearRows.length) gearRows[(i + gearRows.length) % gearRows.length].focus();
}
// keyboard-initiated opens (Enter/Space on the focused gear) land on the first row
function toggleGearMenu(viaKeyboard) {
  if (gearOpen()) { closeGearMenu(true); return; }
  openGearMenu();
  if (viaKeyboard) focusGearRow(0);
}
if (gearMenu) {
  gearMenu.tabIndex = -1;
  gearMenu.addEventListener('click', (e) => runGearRow(e.target.closest('.ctx-item')));
  gearMenu.addEventListener('pointermove', (e) => {
    const row = e.target.closest('.ctx-item');
    if (row && document.activeElement !== row) row.focus({ preventScroll: true });
  });
  // capture phase: while open the menu owns the keyboard
  window.addEventListener('keydown', (e) => {
    if (!gearOpen()) return;
    const i = gearRows.indexOf(document.activeElement);
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape' || e.key === 'Tab') { stop(); closeGearMenu(true); return; }
    if (e.key === 'ArrowDown') { stop(); focusGearRow(i < 0 ? 0 : i + 1); return; }
    if (e.key === 'ArrowUp') { stop(); focusGearRow(i < 0 ? -1 : i - 1); return; }
    if (e.key === 'Home') { stop(); focusGearRow(0); return; }
    if (e.key === 'End') { stop(); focusGearRow(-1); return; }
    if (e.key === 'Enter' || e.key === ' ') { stop(); if (i >= 0) runGearRow(gearRows[i]); return; }
    // type-to-jump: next row whose label starts with the typed letter
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const c = e.key.toLowerCase();
      const n = gearRows.length;
      for (let k = 1; k <= n; k++) {
        const r = gearRows[(i + k + n) % n];
        if (r.textContent.trim().toLowerCase().startsWith(c)) { r.focus(); break; }
      }
      stop();
    }
  }, true);
  window.addEventListener('pointerdown', (e) => {
    if (gearOpen() && !gearMenu.contains(e.target) && !gearBtn.contains(e.target)) closeGearMenu(false);
  }, true);
  window.addEventListener('blur', () => closeGearMenu(false));
  window.addEventListener('resize', () => closeGearMenu(false));
}
/* ============================================================== rail === */

$$('.rail-btn').forEach((b) => b.addEventListener('click', (e) => {
  const v = b.dataset.view;
  if (v === 'settings') { toggleGearMenu(e.detail === 0); return; }
  if (v === 'ai') { window.AISidebar?.toggle(); return; }  // AI is a right sidebar, not in the left sidebar
  if (state.screen !== 'editor' || state.view !== v) { showView(v); return; }
  toggleSidebar(); // clicking the active view toggles the sidebar
}));

/* ================================================== misc wiring ======= */

$$('[data-act="open-folder"]').forEach((b) =>
  b.addEventListener('click', () => openFolder()));
$('[data-act="clone"]')?.addEventListener('click', () => {});
$$('[data-act="branch-pick"]').forEach((b) => b.addEventListener('click', () => openBranchPicker()));
$$('[data-act="problems"]').forEach((b) => b.addEventListener('click', () => {
  state.panelOpen = true;
  state.panelTab = 'problems';
  $$('.ptab').forEach((x) => x.classList.toggle('active', x.dataset.ptab === 'problems'));
  $$('.panel-body [data-pv]').forEach((p) => { p.hidden = p.dataset.pv !== 'problems'; });
  apply();
}));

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
  if (t && THEMES.includes(t)) state.theme = t;
} catch { /* private mode */ }

try { zoomPct = validZoom(localStorage.getItem(ZOOM_KEY)); } catch { /* private mode */ }
if (zoomPct !== 100) applyZoom(zoomPct, false);
try {
  const f = parseFloat(localStorage.getItem('tencode-fs'));
  if (Number.isFinite(f) && f >= 11 && f <= 18) setFontSize(f);
} catch { /* private mode */ }
syncAc();
try { gutterOn = localStorage.getItem('tencode-git-gutter') !== '0'; } catch { /* private mode */ }
if (window.Engine) {
  if (Engine.gutter) {
    Engine.gutter.setEnabled(gutterOn);
    syncGutterAsk();
    Engine.onGutterNeed = gutterNeed;
    Engine.onGutterClick = gutterClick;
    Engine.onSaved = (id) => {
      gutterSaved(id);
      emitExtensionEvent('buffer:save', { id });
    };
  }
  Engine.onSel = (data) => {
    const { line, col, cursorCount } = data;
    const text = cursorCount > 1 ? `Ln ${line}, Col ${col} (primary of ${cursorCount})` : `Ln ${line}, Col ${col}`;
    $('#sb-pos span').textContent = text;
    emitExtensionEvent('selection:change', data);
  };
  Engine.onDirty = (id) => window.Split?.markDirty(id);   // every tab of this file, in every group
  // untitled buffers under Tauri ask for a path first, then take the normal save path
  const engineSave = Engine.save.bind(Engine);
  Engine.save = async () => {
    const id = Engine.activeId;
    if (!TAURI || !id || !id.startsWith('untitled:')) return engineSave();
    const name = window.Split?.tabName(id) || 'Untitled';
    const p = await invoke('save_file_dialog', { defaultName: name }).catch(() => null);
    if (!p || hasTab(p)) return;               // dialog cancelled, or that path is already open in some group
    rekeyTab(id, p);
    return engineSave();
  };
}

wireGitPanel();
window.Split?.init({
  crumbsFor, iconFor, onNotice: showNotice, onCloseRequest: closeTab, onLayout: scheduleSessionSave,
  onChange: () => {
    state.activeTab = window.Split.activeId();
    updateTabMRU(state.activeTab);
    if (diffState && diffState.tab !== state.activeTab) closeDiff();   // another tab was activated
    apply();
    restoreTreeMarks();
    scheduleSessionSave();
    scheduleOutlineUpdate();  // update outline on tab change
  },
});
if (TAURI) {
  // drop the mock chrome and boot against the real backend (or the welcome screen)
  $('.tree').innerHTML = '';
  state.activeTab = null;
  sInput.value = '';
  $('#sr-summary').textContent = '0 results in 0 files';
  apply();
  bootTauri();
} else {
  renderSearch();
  openMockTabs();
  apply();
  refreshGit();                                  // in-memory mock repo

  // bring the mock cursor row into view once layout settles
  requestAnimationFrame(() => window.Engine?.scrollToLine(24, 'center'));
}
// Initialize AI sidebar (no-op in browser if TAURI is null)
window.AISidebar?.init();