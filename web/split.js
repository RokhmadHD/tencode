/* ==========================================================================
   split.js — editor groups: DOM, tab bars, resizers, focus, tab drag, session.
   window.Split. The pure model lives in groups.js (EditorGroups); the editor
   views live in engine.js (one view per group, shared buffers).

     Split.init({ crumbsFor, iconFor, onChange, onNotice, onLayout })
     Split.openTab / activate / closeTab / retab / rekey / closeUnder / reset
     Split.splitRight / splitDown / closeGroup / focusNext / focusPrev / focusGroup(n)
     Split.moveTabNext / toggleMaximize / equalize / toggleOrientation / grow / shrink
     Split.toSession / restore / ensureViews

   A group record has `hasView: false` until ensureViews() ran while #groups was
   visible (boot, or coming back from Settings/Welcome); until then every
   operation only changes the model and the tab bars.
   ========================================================================== */
(function () {
  'use strict';

  const G = window.EditorGroups;
  const groupsEl = document.getElementById('groups');
  if (!G || !groupsEl) return;

  const NS = 'http://www.w3.org/2000/svg';
  const SCROLL_EDGE = 36, SCROLL_MAX = 18;   // tab strip auto-scroll while dragging
  const KEY_STEP = 16, KEY_STEP_BIG = 64;

  let opts = { crumbsFor: () => [''], iconFor: () => 'i-file', onChange() {}, onNotice() {}, onLayout() {} };
  let M = G.newModel();
  const recs = new Map();            // gid -> { gid, el, tabbar, crumbs, body, tabEls: Map, hasView }
  const names = new Map();           // tab id -> display name
  const recByBar = new WeakMap();    // tab strip element -> rec
  let maxGid = null;                 // Maximize: the only visible group
  let clamped = false;               // capacity clamp ran once with a real size
  let savedDesc = null;              // session groups as saved, until the first layout/tab change
  let wasVisible = true;
  let suppressClickUntil = 0;
  let dragAC = null;                 // AbortController of an active tab drag
  let dropInd = null;
  let tabsRO = null;                 // ResizeObserver: keep the active tab visible when a strip resizes

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const baseName = (id) => id.slice(id.lastIndexOf('/') + 1);
  const nameOf = (id) => names.get(id) || baseName(id);
  const E = () => window.Engine;
  const notice = (msg) => opts.onNotice(msg);
  const rAF = (fn) => requestAnimationFrame(fn);
  const relayoutSoon = () => rAF(() => E()?.relayout());
  const layoutChanged = () => { savedDesc = null; opts.onLayout(); };

  /* ------------------------------------------------------------- records */

  function makeRec(gid) {
    const el = document.createElement('section');
    el.className = 'egroup';
    el.dataset.g = gid;
    const tabbar = document.createElement('div');
    tabbar.className = 'tabbar';
    tabbar.setAttribute('role', 'tablist');
    tabbar.setAttribute('aria-label', 'Open editors');
    const crumbs = document.createElement('div');
    crumbs.className = 'breadcrumb';
    const body = document.createElement('div');
    body.className = 'ed-body';
    el.append(tabbar, crumbs, body);
    // any pointer / focus inside the group makes it the active one (capture: tab bar clicks too)
    el.addEventListener('pointerdown', () => setActiveGroup(gid), true);
    el.addEventListener('focusin', () => setActiveGroup(gid));
    tabbar.addEventListener('wheel', (e) => wheelTabs(e, tabbar), { passive: false });
    const rec = { gid, el, tabbar, crumbs, body, tabEls: new Map(), hasView: false, seen: '' };
    if (!tabsRO && typeof ResizeObserver === 'function') {
      tabsRO = new ResizeObserver((es) => { for (const en of es) revealRec(recByBar.get(en.target), true); });
    }
    recByBar.set(tabbar, rec);
    tabsRO?.observe(tabbar);
    recs.set(gid, rec);
    return rec;
  }

  function destroyRec(gid) {
    const rec = recs.get(gid);
    if (!rec) return;
    tabsRO?.unobserve(rec.tabbar);
    if (rec.hasView) E()?.destroyView(gid);
    rec.el.remove();
    recs.delete(gid);
  }

  const modelGroup = (gid) => G.grp(M, gid);

  /* ------------------------------------------------------------ tab bars */

  function makeTab(rec, id) {
    const t = document.createElement('div');
    t.className = 'tab';
    t.setAttribute('role', 'tab');
    t.setAttribute('aria-selected', 'false');
    t.innerHTML = `<svg class="icon ticon"><use href="#${opts.iconFor(nameOf(id))}"/></svg>
    <span class="tab-name"></span>
    <span class="mod-dot"></span>
    <button class="tab-close" aria-label="Close tab"><svg class="icon"><use href="#i-x"/></svg></button>`;
    t.dataset.tab = id;
    t.addEventListener('click', (e) => {
      if (performance.now() < suppressClickUntil) return;
      const cur = t.dataset.tab;
      if (e.target.closest('.tab-close')) { if (opts.onCloseRequest) opts.onCloseRequest(rec.gid, cur); else closeTab(rec.gid, cur); return; }
      activate(rec.gid, cur);
    });
    t.addEventListener('pointerdown', (e) => startTabDrag(e, rec.gid, t));
    return t;
  }

  function renderTabs(rec) {
    const g = modelGroup(rec.gid);
    if (!g) return;
    const tb = rec.tabbar;
    const want = new Set(g.tabs);
    for (const [id, el] of rec.tabEls) if (!want.has(id)) { el.remove(); rec.tabEls.delete(id); }
    g.tabs.forEach((id, i) => {
      let el = rec.tabEls.get(id);
      if (!el) { el = makeTab(rec, id); rec.tabEls.set(id, el); }
      if (tb.children[i] !== el) tb.insertBefore(el, tb.children[i] || null);
      const on = g.active === id;
      el.classList.toggle('active', on);
      el.setAttribute('aria-selected', String(on));
      el.classList.toggle('modified', !!E()?.isDirty(id));
      const nm = nameOf(id);
      const nameEl = el.querySelector('.tab-name');
      if (nameEl.textContent !== nm) nameEl.textContent = nm;
    });
    revealRec(rec, false);
  }

  // scroll the strip so the active tab is fully visible; automatic only when the active tab,
  // the tab count or the strip size changed (so a manual scroll is not undone by every render)
  function revealRec(rec, force) {
    if (!rec) return;
    const g = modelGroup(rec.gid);
    const tb = rec.tabbar;
    const key = `${g?.active}|${g?.tabs.length}`;
    tb.classList.toggle('ovf', tb.scrollWidth > tb.clientWidth);
    if (!force && key === rec.seen) return;
    if (!tb.clientWidth) return;       // hidden / collapsed: the observer calls again when shown
    rec.seen = key;
    const el = g && g.active ? rec.tabEls.get(g.active) : null;
    if (!el) return;
    const a = el.getBoundingClientRect(), b = tb.getBoundingClientRect();
    const pad = 8;
    if (a.left < b.left + pad) tb.scrollLeft += a.left - b.left - pad;
    else if (a.right > b.right - pad) tb.scrollLeft += a.right - b.right + pad;
  }

  // vertical wheel over the strip scrolls it sideways; trackpad deltaX passes through
  function wheelTabs(e, tb) {
    if (e.ctrlKey || tb.scrollWidth <= tb.clientWidth) return;
    let d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (!d) return;
    if (e.deltaMode === 1) d *= 16; else if (e.deltaMode === 2) d *= tb.clientWidth;
    e.preventDefault();
    tb.scrollLeft += d;
  }

  function renderCrumbs(rec) {
    const g = modelGroup(rec.gid);
    const parts = g && g.active ? opts.crumbsFor(g.active) : [];
    rec.crumbs.innerHTML = parts
      .map((p, i) => {
        const cls = i === parts.length - 1 && parts.length > 1 ? 'crumb-sym' : '';
        const sep = i < parts.length - 1 ? '<span class="crumb-sep">›</span>' : '';
        return `<span class="cb ${cls}">${esc(p)}</span>${sep}`;
      })
      .join('');
  }

  function renderGroup(rec) { renderTabs(rec); renderCrumbs(rec); }
  const renderAllGroups = () => recs.forEach(renderGroup);

  /* ------------------------------------------------------- DOM structure */

  function applyRatios() {
    M.ratios.forEach((r, i) => {
      const rec = recs.get(M.groups[i].id);
      if (rec) rec.el.style.setProperty('--gr', String(Math.round(r * 1e6) / 1000));
    });
  }

  // groups in model order with a resizer between each pair; existing group nodes are never moved
  function syncDom() {
    for (const [gid] of recs) if (!G.grp(M, gid)) destroyRec(gid);
    for (const g of M.groups) if (!recs.has(g.id)) makeRec(g.id);
    groupsEl.querySelectorAll(':scope > .gresizer').forEach((r) => r.remove());
    groupsEl.dataset.dir = M.dir;
    let prev = null;
    M.groups.forEach((g, i) => {
      const rec = recs.get(g.id);
      if (i > 0) {
        const rs = makeResizer(i - 1);
        groupsEl.insertBefore(rs, prev.nextSibling);
        prev = rs;
      }
      if (rec.el.parentNode !== groupsEl) groupsEl.insertBefore(rec.el, prev ? prev.nextSibling : groupsEl.firstChild);
      prev = rec.el;
    });
    applyRatios();
    paintFocus();
    applyMax();
  }

  function paintFocus() {
    for (const [gid, rec] of recs) rec.el.classList.toggle('focused', gid === M.activeGroup);
  }

  /* --------------------------------------------------------------- views */

  const groupsSize = () => {
    const r = groupsEl.getBoundingClientRect();
    return M.dir === 'v' ? r.height : r.width;
  };
  const isVisible = () => groupsEl.getClientRects().length > 0;

  // create the editor view of every group that has none yet (idempotent; no-op while hidden)
  function ensureViews() {
    const vis = isVisible();
    if (!vis) { wasVisible = false; return; }
    const eng = E();
    if (!eng) return;
    if (!clamped) {
      const size = groupsSize();
      if (size > 0) {
        clamped = true;
        const before = G.toSession(M);
        if (G.clampOnShown(M, size, M.dir).merged) {
          savedDesc = G.fromSession(before);   // keep the layout as saved until the user changes it
          syncDom();
          renderAllGroups();
        }
      }
    }
    for (const g of M.groups) {
      const rec = recs.get(g.id);
      if (!rec || rec.hasView) continue;
      if (!eng.createView(g.id, rec.body)) continue;
      rec.hasView = true;
      if (g.id === M.activeGroup) eng.setActiveView(g.id);
      showActive(rec);
    }
    const act = recs.get(M.activeGroup);
    if (act && act.hasView) eng.setActiveView(M.activeGroup);
    if (!wasVisible) { wasVisible = true; eng.restoreScroll?.(); relayoutSoon(); }
    paintFocus();
  }

  // make the view of a group show the group's active tab (model -> view)
  function showActive(rec, from) {
    if (!rec.hasView) return;
    const eng = E();
    const id = modelGroup(rec.gid)?.active;
    if (!id) { eng.clearView(rec.gid); return; }
    if (eng.shownIn(rec.gid) === id) return;
    if (!eng.showIn(rec.gid, id, { from })) {
      // the buffer vanished: drop the tab instead of showing a stale view
      const r = G.closeTab(M, rec.gid, id);
      renderGroup(rec);
      if (r.collapsed) { syncDom(); }
      notice('Could not show that file');
    }
  }

  /* --------------------------------------------------------------- focus */

  function setActiveGroup(gid, opt = {}) {
    const g = G.grp(M, gid);
    if (!g) return false;
    const changed = M.activeGroup !== gid;
    if (changed) G.setActiveGroup(M, gid);
    if (maxGid && maxGid !== gid) { maxGid = gid; applyMax(); }
    paintFocus();
    const rec = recs.get(gid);
    if (rec && rec.hasView) E()?.setActiveView(gid);
    if (changed) opts.onChange();
    if (opt.focus) focusEditor();
    return true;
  }

  // textarea focus is deferred one frame: a just-uncollapsed group must be visible first
  function focusEditor() { rAF(() => E()?.focus()); }

  function focusNext(d = 1) { setActiveGroup(G.cycleGroup(M, d), { focus: true }); }
  function focusGroup(n) {
    const gid = G.groupAt(M, n);
    if (gid) setActiveGroup(gid, { focus: true });
  }

  /* ---------------------------------------------------------- tab commands */

  const activeRec = () => recs.get(M.activeGroup);

  // open (or focus) a tab in `gid` (default: the active group) and make that group active
  function openTab(id, name, o = {}) {
    if (!id) return false;
    if (name) names.set(id, name);
    const gid = o.gid || M.activeGroup;
    const rec = recs.get(gid);
    if (!rec) return false;
    const had = modelGroup(gid).tabs.includes(id);
    G.openTab(M, gid, id, { index: o.index ?? -1, activate: o.activate !== false });
    if (!had) savedDesc = null;
    if (o.activate !== false) { G.setActiveGroup(M, gid); paintFocus(); }
    renderGroup(rec);
    if (o.activate !== false) {
      showActive(rec, o.from);
      if (rec.hasView) E()?.setActiveView(gid);
    }
    opts.onChange();
    return true;
  }

  function activate(gid, id) {
    const rec = recs.get(gid);
    if (!rec || !modelGroup(gid).tabs.includes(id)) return false;
    G.activateTab(M, gid, id);
    G.setActiveGroup(M, gid);
    paintFocus();
    renderGroup(rec);
    showActive(rec);
    if (rec.hasView) E()?.setActiveView(gid);
    opts.onChange();
    return true;
  }

  // remove a group's tab (the caller already confirmed a dirty discard)
  function closeTab(gid, id) {
    const rec = recs.get(gid);
    if (!rec || !modelGroup(gid).tabs.includes(id)) return false;
    const wasActiveGroup = M.activeGroup === gid;
    const r = G.closeTab(M, gid, id);
    savedDesc = null;
    if (!r.collapsed) {
      renderGroup(rec);
      showActive(rec);           // switch the view away before dropping its state
      E()?.closeIn(gid, id);
    } else {
      syncDom();
      endMax();
    }
    if (G.holders(M, id) === 0) E()?.release(id);
    if (r.collapsed) {
      renderAllGroups();
      const a = activeRec();
      if (a && a.hasView) E()?.setActiveView(a.gid);
      relayoutSoon();
      if (wasActiveGroup) focusEditor();
    }
    opts.onChange();
    return true;
  }

  function retab(oldId, newId) {
    for (const rec of recs.values()) {
      const el = rec.tabEls.get(oldId);
      if (!el) continue;
      rec.tabEls.delete(oldId);
      if (rec.tabEls.has(newId)) el.remove(); else { el.dataset.tab = newId; rec.tabEls.set(newId, el); }
    }
  }

  // Save As / rename: model + tab chrome in every group (Engine.rekey is done by the caller)
  function rekey(oldId, newId) {
    if (!newId || oldId === newId) return false;
    names.set(newId, baseName(newId));
    names.delete(oldId);
    const r = G.rekey(M, oldId, newId);
    if (!r.changed) return false;
    savedDesc = null;
    retab(oldId, newId);
    for (const rec of recs.values()) {
      renderGroup(rec);
      const icon = rec.tabEls.get(newId)?.querySelector('.ticon use');
      icon?.setAttribute('href', `#${opts.iconFor(baseName(newId))}`);
    }
    opts.onChange();
    return true;
  }

  // delete from the tree (Engine.closeUnder already cleared the views that showed these buffers)
  function closeUnder(path) {
    const r = G.closeUnder(M, path);
    if (!r.removed.length) return [];
    savedDesc = null;
    const touched = new Set(r.removed.map((x) => x.gid));
    syncDom();
    if (r.collapsed.length) endMax();
    for (const rec of recs.values()) {
      renderGroup(rec);
      if (touched.has(rec.gid)) showActive(rec);
    }
    for (const x of r.removed) { names.delete(x.id); }
    const a = activeRec();
    if (a && a.hasView) E()?.setActiveView(a.gid);
    if (r.collapsed.length) relayoutSoon();
    opts.onChange();
    return r.removed.map((x) => x.id);
  }

  /* ------------------------------------------------------ group commands */

  const roomFor = (n, dir) => {
    const r = groupsEl.getBoundingClientRect();
    const size = dir === 'v' ? r.height : r.width;
    return !(size > 0) || n <= G.capacity(size, dir);
  };

  function split(dir) {
    const a = modelGroup(M.activeGroup);
    if (!a || !a.active) { notice('Open a file first'); return false; }
    if (maxGid || isZen()) { notice('Exit Zen mode to change layout'); return false; }
    if (M.groups.length >= G.MAX_GROUPS) { notice('Maximum of 4 editor groups'); return false; }
    if (M.groups.length >= 2 && M.dir !== dir) {
      notice(`Layout is ${M.dir === 'h' ? 'horizontal' : 'vertical'}; use Toggle Layout Orientation`);
      return false;
    }
    if (!roomFor(M.groups.length + 1, dir)) { notice('Not enough room for another group'); return false; }
    const src = M.activeGroup;
    const r = G.splitGroup(M, src, dir);
    if (r.error) { notice(r.error === 'empty' ? 'Open a file first' : 'Cannot split here'); return false; }
    layoutChanged();
    syncDom();
    const rec = recs.get(r.gid);
    renderGroup(rec);
    ensureViewsNow(rec, src);
    renderAllGroups();
    const view = rec.hasView;
    if (view) E().setActiveView(r.gid);
    relayoutSoon();
    focusEditor();
    opts.onChange();
    return true;
  }

  // create the view of one new group and show its tab (caret/scroll copied from `from`)
  function ensureViewsNow(rec, from) {
    if (!isVisible() || !E()) return;
    if (!E().createView(rec.gid, rec.body)) return;
    rec.hasView = true;
    showActive(rec, from);
  }

  const isZen = () => document.getElementById('app')?.classList.contains('zen');

  function closeGroup(gid = M.activeGroup) {
    if (isZen()) { notice('Exit Zen mode to change layout'); return false; }
    if (M.groups.length < 2) { notice('Only one editor group'); return false; }
    const r = G.closeGroup(M, gid);
    if (r.error) return false;
    layoutChanged();
    endMax();
    syncDom();
    renderAllGroups();
    const t = recs.get(r.target);
    if (t) showActive(t);
    const a = activeRec();
    if (a && a.hasView) E()?.setActiveView(a.gid);
    relayoutSoon();
    focusEditor();
    opts.onChange();
    return true;
  }

  // active tab of the active group -> next group (a lone group splits instead)
  function moveTabNext() {
    const gid = M.activeGroup;
    const g = modelGroup(gid);
    if (!g || !g.active) { notice('Nothing to move'); return false; }
    if (isZen()) { notice('Exit Zen mode to change layout'); return false; }
    if (M.groups.length === 1) {
      if (g.tabs.length < 2) { notice('Nothing to move'); return false; }
      if (!roomFor(2, 'h')) { notice('Not enough room for another group'); return false; }
      return splitTabAt(gid, g.active, gid, 'right');
    }
    const to = G.cycleGroup(M, 1);
    return moveTabTo(gid, to, g.active, -1);
  }

  function moveTabTo(from, to, id, index) {
    const fr = recs.get(from), tr = recs.get(to);
    if (!fr || !tr) return false;
    if (from === to) {
      G.moveTab(M, from, to, id, index);
      layoutChanged();
      renderTabs(fr);
      opts.onChange();
      return true;
    }
    const r = G.moveTab(M, from, to, id, index);
    layoutChanged();
    if (r.collapsedFrom) { endMax(); syncDom(); }
    renderGroup(tr);
    showActive(tr, from);      // the target view clones caret/scroll of the source view
    if (!r.collapsedFrom) { renderGroup(fr); showActive(fr); E()?.closeIn(from, id); }
    renderAllGroups();
    if (tr.hasView) E()?.setActiveView(to);
    paintFocus();
    if (r.collapsedFrom) relayoutSoon();
    focusEditor();
    opts.onChange();
    return true;
  }

  // drag a tab onto a group edge: it moves into a new group before/after the target group
  function splitTabAt(from, id, target, edge) {
    const r = G.splitTabAt(M, from, id, target, edge);
    if (r.error) { if (r.error !== 'single') notice(r.error === 'max' ? 'Maximum of 4 editor groups' : 'Cannot split here'); return false; }
    layoutChanged();
    endMax();
    syncDom();
    const rec = recs.get(r.gid);
    renderGroup(rec);
    ensureViewsNow(rec, from);
    const fr = recs.get(from);
    if (fr) { renderGroup(fr); showActive(fr); E()?.closeIn(from, id); }
    renderAllGroups();
    if (rec.hasView) E().setActiveView(r.gid);
    relayoutSoon();
    focusEditor();
    opts.onChange();
    return true;
  }

  /* ---------------------------------------------------- maximize / layout */

  function applyMax() {
    for (const [gid, rec] of recs) rec.el.classList.toggle('collapsed', !!maxGid && gid !== maxGid);
    groupsEl.querySelectorAll(':scope > .gresizer').forEach((r) => r.classList.toggle('collapsed', !!maxGid));
  }
  function endMax() { if (maxGid) { maxGid = null; applyMax(); relayoutSoon(); } }

  function toggleMaximize() {
    if (M.groups.length < 2) { notice('Only one editor group'); return false; }
    if (isZen()) { notice('Exit Zen mode to change layout'); return false; }
    maxGid = maxGid ? null : M.activeGroup;
    applyMax();
    relayoutSoon();
    focusEditor();
    return true;
  }

  function equalize() {
    if (M.groups.length < 2) return false;
    M.ratios = G.equalRatios(M.groups.length);
    layoutChanged();
    applyRatios();
    return true;
  }

  function toggleOrientation() {
    if (isZen()) { notice('Exit Zen mode to change layout'); return false; }
    const next = M.dir === 'v' ? 'h' : 'v';
    if (M.groups.length > 1) {
      const r = groupsEl.getBoundingClientRect();
      const size = next === 'v' ? r.height : r.width;
      if (size > 0 && M.groups.length > G.capacity(size, next)) { notice('Not enough room for this layout'); return false; }
    }
    G.toggleDir(M);
    layoutChanged();
    endMax();
    syncDom();
    relayoutSoon();
    return true;
  }

  // keyboard resize of the active group: move its far edge (near edge for the last group)
  function nudge(deltaPx) {
    const i = G.gi(M, M.activeGroup);
    if (M.groups.length < 2 || i < 0) return false;
    const b = i === M.groups.length - 1 ? i - 1 : i;
    const sign = i === M.groups.length - 1 ? -1 : 1;
    return resizeBy(b, sign * deltaPx);
  }
  const grow = () => nudge(KEY_STEP_BIG);
  const shrink = () => nudge(-KEY_STEP_BIG);

  const minPx = () => (M.dir === 'v' ? G.MIN_H : G.MIN_W);
  const sizesPx = () => M.groups.map((g) => {
    const r = recs.get(g.id).el.getBoundingClientRect();
    return M.dir === 'v' ? r.height : r.width;
  });

  function resizeBy(boundary, deltaPx) {
    const sizes = sizesPx();
    const out = G.resizeBoundary(sizes, boundary, deltaPx, minPx());
    M.ratios = G.ratiosFromPx(out);
    applyRatios();
    layoutChanged();
    updateAria();
    return true;
  }

  /* ------------------------------------------------------------ resizers */

  function makeResizer(i) {
    const r = document.createElement('div');
    r.className = 'gresizer';
    r.tabIndex = 0;
    r.setAttribute('role', 'separator');
    r.setAttribute('aria-orientation', M.dir === 'h' ? 'vertical' : 'horizontal');
    r.setAttribute('aria-label', 'Resize editor groups');
    r.dataset.i = String(i);
    r.setAttribute('aria-valuemin', '0');
    r.setAttribute('aria-valuemax', '100');
    r.setAttribute('aria-valuenow', String(Math.round((M.ratios[i] || 0) * 100)));
    r.addEventListener('pointerdown', (e) => startResize(e, r, i));
    r.addEventListener('dblclick', () => equalize());
    r.addEventListener('keydown', (e) => {
      const horizontal = M.dir === 'h';
      const step = e.shiftKey ? KEY_STEP_BIG : KEY_STEP;
      let d = 0;
      if (e.key === 'Enter') { e.preventDefault(); equalize(); return; }
      if (horizontal && e.key === 'ArrowLeft') d = -step;
      else if (horizontal && e.key === 'ArrowRight') d = step;
      else if (!horizontal && e.key === 'ArrowUp') d = -step;
      else if (!horizontal && e.key === 'ArrowDown') d = step;
      else return;
      e.preventDefault();
      resizeBy(i, d);
    });
    return r;
  }

  function updateAria() {
    groupsEl.querySelectorAll(':scope > .gresizer').forEach((r) => {
      r.setAttribute('aria-valuenow', String(Math.round((M.ratios[Number(r.dataset.i)] || 0) * 100)));
    });
  }

  function startResize(e, handle, i) {
    if (e.button !== 0) return;
    e.preventDefault();
    const sizes = sizesPx();
    const horizontal = M.dir === 'h';
    const start = horizontal ? e.clientX : e.clientY;
    const total = sizes.reduce((a, b) => a + b, 0);
    let last = sizes;
    handle.classList.add('dragging');
    document.body.classList.add('dragging');
    document.body.dataset.drag = horizontal ? 'col' : 'row';
    try { handle.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    const ac = new AbortController();
    const sig = { signal: ac.signal };
    const move = (ev) => {
      const d = (horizontal ? ev.clientX : ev.clientY) - start;
      last = G.resizeBoundary(sizes, i, d, minPx());
      last.forEach((px, k) => recs.get(M.groups[k].id).el.style.setProperty('--gr', String(Math.round((px / total) * 1e6) / 1000)));
    };
    const end = () => {
      ac.abort();
      handle.classList.remove('dragging');
      document.body.classList.remove('dragging');
      delete document.body.dataset.drag;
      M.ratios = G.ratiosFromPx(last);
      applyRatios();
      updateAria();
      layoutChanged();
    };
    handle.addEventListener('pointermove', move, sig);
    handle.addEventListener('pointerup', end, sig);
    handle.addEventListener('pointercancel', end, sig);
    handle.addEventListener('lostpointercapture', end, sig);
  }

  /* ------------------------------------------------------------ tab drag */

  function ensureDropInd() {
    if (!dropInd) {
      dropInd = document.createElement('div');
      dropInd.className = 'drop-ind';
    }
    if (dropInd.parentNode !== groupsEl) groupsEl.appendChild(dropInd);
    return dropInd;
  }

  function dropContext(fromGid) {
    const tabbars = [], bodies = [];
    const r = groupsEl.getBoundingClientRect();
    const cap = {
      h: r.width > 0 ? G.capacity(r.width, 'h') : G.MAX_GROUPS,
      v: r.height > 0 ? G.capacity(r.height, 'v') : G.MAX_GROUPS,
    };
    const canSplit = !maxGid && !isZen();
    const fromTabs = modelGroup(fromGid)?.tabs.length ?? 0;
    for (const g of M.groups) {
      const rec = recs.get(g.id);
      if (!rec || rec.el.classList.contains('collapsed')) continue;
      const tr = rec.tabbar.getBoundingClientRect();
      const mids = [...rec.tabbar.children].map((t) => { const b = t.getBoundingClientRect(); return b.left + b.width / 2; });
      tabbars.push({ gid: g.id, rect: tr, mids });
      const edges = G.dropEdges({ n: M.groups.length, dir: M.dir, fromTabs, isSource: g.id === fromGid, cap, canSplit });
      bodies.push({ gid: g.id, rect: rec.body.getBoundingClientRect(), edges });
    }
    return { tabbars, bodies, fromGid };
  }

  function showIndicator(t, ctx) {
    const ind = ensureDropInd();
    if (!t) { ind.classList.remove('on'); return; }
    const base = groupsEl.getBoundingClientRect();
    ind.dataset.kind = t.kind === 'tab' ? 'tab' : 'zone';
    ind.classList.add('on');
    let l, tp, w, h;
    if (t.kind === 'tab') {
      const tb = ctx.tabbars.find((x) => x.gid === t.gid);
      const tabs = [...recs.get(t.gid).tabbar.children];
      const ref = tabs[t.index];
      l = ref ? ref.getBoundingClientRect().left : (tabs.length ? tabs[tabs.length - 1].getBoundingClientRect().right : tb.rect.left + 8);
      l = Math.min(Math.max(l, tb.rect.left + 1), tb.rect.right - 2) - 1;   // stay inside the visible strip
      tp = tb.rect.top; w = 2; h = tb.rect.height;
    } else {
      const b = ctx.bodies.find((x) => x.gid === t.gid).rect;
      const z = G.zoneRect(b, t.kind === 'split' ? t.edge : 'center');
      l = z.left; tp = z.top; w = z.right - z.left; h = z.bottom - z.top;
    }
    ind.style.left = `${l - base.left}px`;
    ind.style.top = `${tp - base.top}px`;
    ind.style.width = `${w}px`;
    ind.style.height = `${h}px`;
  }

  function startTabDrag(e, gid, tabEl) {
    if (e.button !== 0 || e.target.closest('.tab-close') || dragAC) return;
    e.preventDefault();   // WebKitGTK: otherwise the press starts a native text selection across the page
    const id0 = tabEl.dataset.tab;
    const sx = e.clientX, sy = e.clientY;
    let started = false, target = null, pt = null, raf = 0;
    const ac = new AbortController();
    const sig = { signal: ac.signal };
    const finish = (apply) => {
      ac.abort();
      cancelAnimationFrame(raf);
      dragAC = null;
      document.body.classList.remove('dragging');
      delete document.body.dataset.drag;
      tabEl.classList.remove('dragging');
      dropInd?.classList.remove('on');
      if (!started) return;
      suppressClickUntil = performance.now() + 50;
      if (apply && target) drop(gid, tabEl.dataset.tab || id0, target);
    };
    const update = () => {
      const ctx = dropContext(gid);
      target = G.dropTarget(ctx, pt);
      showIndicator(target, ctx);
    };
    // pointer near either end of a tab strip: scroll it while the drag goes on
    const autoScroll = () => {
      raf = 0;
      if (!started || !pt) return;
      let moved = false;
      for (const rec of recs.values()) {
        const r = rec.tabbar.getBoundingClientRect();
        if (pt.y < r.top || pt.y >= r.bottom || pt.x < r.left || pt.x >= r.right) continue;
        const dl = pt.x - r.left, dr = r.right - pt.x;
        let v = 0;
        if (dl < SCROLL_EDGE) v = -Math.ceil(SCROLL_MAX * (1 - dl / SCROLL_EDGE));
        else if (dr < SCROLL_EDGE) v = Math.ceil(SCROLL_MAX * (1 - dr / SCROLL_EDGE));
        const before = rec.tabbar.scrollLeft;
        if (v) rec.tabbar.scrollLeft += v;
        if (rec.tabbar.scrollLeft !== before) moved = true;
      }
      if (moved) { update(); raf = requestAnimationFrame(autoScroll); }
    };
    const move = (ev) => {
      if (!started) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        started = true;
        dragAC = ac;
        document.body.classList.add('dragging');
        document.body.dataset.drag = 'tab';
        tabEl.classList.add('dragging');
        window.getSelection()?.removeAllRanges();
      }
      pt = { x: ev.clientX, y: ev.clientY };
      update();
      if (!raf) raf = requestAnimationFrame(autoScroll);
    };
    window.addEventListener('pointermove', move, sig);
    document.addEventListener('selectstart', (ev) => ev.preventDefault(), sig);
    window.addEventListener('pointerup', () => finish(true), sig);
    window.addEventListener('pointercancel', () => finish(false), sig);
    window.addEventListener('blur', () => finish(false), sig);
    window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); finish(false); } }, { ...sig, capture: true });
  }

  function drop(fromGid, id, t) {
    if (!G.grp(M, fromGid) || !modelGroup(fromGid).tabs.includes(id)) return;
    if (t.kind === 'tab') moveTabTo(fromGid, t.gid, id, t.index);
    else if (t.kind === 'body') moveTabTo(fromGid, t.gid, id, -1);
    else if (t.kind === 'split') splitTabAt(fromGid, id, t.gid, t.edge);
  }

  /* ------------------------------------------------------------- session */

  function toSession() { return savedDesc ? G.toSession(G.fromDesc(savedDesc)) : G.toSession(M); }

  function teardown() {
    for (const gid of [...recs.keys()]) destroyRec(gid);
    groupsEl.querySelectorAll(':scope > .gresizer').forEach((r) => r.remove());
    maxGid = null;
  }

  // fresh single empty group (open another folder, mock reset)
  function reset() {
    teardown();
    M = G.newModel();
    names.clear();
    savedDesc = null;
    syncDom();
    renderAllGroups();
    ensureViews();
  }

  // session descriptor (G.fromSession output) + the paths that could be read
  function restore(desc, loaded) {
    teardown();
    M = G.fromDesc(desc);
    if (loaded) G.pruneMissing(M, loaded);
    savedDesc = null;
    clamped = false;
    syncDom();
    renderAllGroups();
    ensureViews();
    opts.onChange();
  }

  function init(o = {}) {
    opts = { ...opts, ...o };
    if (recs.size === 0) { syncDom(); renderAllGroups(); }
    document.fonts?.ready.then(() => recs.forEach((rec) => revealRec(rec, true)));
    ensureViews();
  }

  window.Split = {
    init, ensureViews, reset, restore, toSession,
    openTab, activate, closeTab, retab, rekey, closeUnder,
    splitRight: () => split('h'), splitDown: () => split('v'), closeGroup,
    focusNext: () => focusNext(1), focusPrev: () => focusNext(-1), focusGroup,
    moveTabNext, toggleMaximize, equalize, toggleOrientation, grow, shrink,
    setActiveGroup, focusEditor,
    // queries
    tabIds: () => G.allIds(M),
    hasTab: (id) => G.holders(M, id) > 0,
    holders: (id) => G.holders(M, id),
    groupsOf: (id) => G.findTab(M, id),
    totalTabs: () => G.totalTabs(M),
    groupCount: () => M.groups.length,
    activeGroup: () => M.activeGroup,
    activeId: () => modelGroup(M.activeGroup)?.active ?? null,
    activeTab: () => ({ gid: M.activeGroup, id: modelGroup(M.activeGroup)?.active ?? null }),
    tabName: (id) => nameOf(id),
    revealActive() { recs.forEach((rec) => revealRec(rec, true)); },
    refreshTabs() { recs.forEach((rec) => { renderGroup(rec); revealRec(rec, true); }); },
    markDirty(id) {
      const d = !!E()?.isDirty(id);
      for (const rec of recs.values()) rec.tabEls.get(id)?.classList.toggle('modified', d);
    },
    get maximized() { return !!maxGid; },
  };
})();
