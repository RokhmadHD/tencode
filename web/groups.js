/* ==========================================================================
   groups.js — pure editor-group model (no DOM). UMD: module.exports in Node
   (tools/splittest.js), window.EditorGroups in the app.

   Model = { root: Node, groups: [Leaf] (derived, depth-first), activeGroup: gid, seq }
     Leaf   = { id, tabs: [pathId], active: pathId|null }
     Branch = { dir: 'h'|'v', children: [Node], ratios: [number] }
   'h' = children side by side, 'v' = stacked. A split tree (VS Code-style grid):
   a branch never has one child, and a child branch never has its parent's
   direction (same-direction splits flatten). Max 4 leaves. Every mutator changes
   `m` in place and returns a small result object. `m.groups` shares leaf objects
   with the tree, so the tab-level helpers work on it directly; call reindex()
   after any structural change.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.EditorGroups = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_GROUPS = 4;
  const MIN_W = 240;
  const MIN_H = 160;
  const RESIZER_PX = 4;
  const ZONE_FRAC = 0.3;
  const GAP_EPS = RESIZER_PX + 2;
  const MAX_DEPTH = 8, MAX_NODES = 64, MAX_TABS = 10000;

  const isId = (s) => typeof s === 'string' && s.length > 0;
  const finitePos = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;
  const isBranch = (n) => !!n && Array.isArray(n.children);
  const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

  /* ----------------------------------------------------------- ratios */

  const equalRatios = (n) => Array.from({ length: Math.max(1, n) }, () => 1 / Math.max(1, n));

  // valid ratios (all finite > 0) scaled to sum 1, or null
  function normalizeRatios(r) {
    if (!Array.isArray(r) || !r.length || !r.every(finitePos)) return null;
    const sum = r.reduce((a, b) => a + b, 0);
    return sum > 0 && Number.isFinite(sum) ? r.map((x) => x / sum) : null;
  }

  // move the boundary between child i and i+1 by deltaPx; only those two change, sum is kept.
  // mins: one number or one number per child
  function resizeBoundary(sizes, i, deltaPx, mins) {
    const out = sizes.slice();
    if (i < 0 || i + 1 >= sizes.length || !Number.isFinite(deltaPx)) return out;
    const mn = (k) => (Array.isArray(mins) ? mins[k] : mins) || 0;
    const a = sizes[i], b = sizes[i + 1], sum = a + b;
    const lo = mn(i), hi = sum - mn(i + 1);
    if (lo > hi) return out;
    const na = Math.min(hi, Math.max(lo, a + deltaPx));
    out[i] = na;
    out[i + 1] = sum - na;
    return out;
  }

  function ratiosFromPx(sizes) {
    const total = sizes.reduce((a, b) => a + b, 0);
    if (!(total > 0)) return equalRatios(sizes.length);
    return normalizeRatios(sizes.map((s) => s / total)) || equalRatios(sizes.length);
  }

  /* ------------------------------------------------------------- tree */

  const leaves = (node) => (isBranch(node) ? node.children.flatMap(leaves) : [node]);

  function newModel() {
    const leaf = { id: 'g1', tabs: [], active: null };
    return { root: leaf, groups: [leaf], activeGroup: 'g1', seq: 2 };
  }

  function reindex(m) {
    m.groups = leaves(m.root);
    if (!m.groups.some((g) => g.id === m.activeGroup)) m.activeGroup = m.groups[0].id;
    return m;
  }

  function parentOf(m, node) {
    const walk = (b) => {
      for (let i = 0; i < b.children.length; i++) {
        const c = b.children[i];
        if (c === node) return { parent: b, index: i };
        if (isBranch(c)) { const r = walk(c); if (r) return r; }
      }
      return null;
    };
    return isBranch(m.root) ? walk(m.root) : null;
  }

  function containsGroup(node, gid) {
    return isBranch(node) ? node.children.some((c) => containsGroup(c, gid)) : node.id === gid;
  }

  // drop empty branches, collapse single-child branches, merge same-direction nesting, fix ratios.
  // Works on live nodes and on session descriptors. Idempotent. Returns the (possibly new) node or null.
  function normalize(node) {
    if (!isBranch(node)) return node || null;
    const n0 = node.children.length;
    const rs = node.ratios && node.ratios.length === n0 ? normalizeRatios(node.ratios) : null;
    const base = rs || equalRatios(n0);
    const kids = [], rats = [];
    node.children.forEach((c, i) => {
      const nc = normalize(c);
      if (!nc) return;
      if (isBranch(nc) && nc.dir === node.dir) nc.children.forEach((cc, j) => { kids.push(cc); rats.push(base[i] * nc.ratios[j]); });
      else { kids.push(nc); rats.push(base[i]); }
    });
    if (!kids.length) return null;
    if (kids.length === 1) return kids[0];
    node.children = kids;
    node.ratios = normalizeRatios(rats) || equalRatios(kids.length);
    return node;
  }

  const gi = (m, gid) => m.groups.findIndex((g) => g.id === gid);
  const grp = (m, gid) => m.groups.find((g) => g.id === gid) || null;
  const holders = (m, id) => m.groups.reduce((n, g) => n + (g.tabs.includes(id) ? 1 : 0), 0);
  const findTab = (m, id) => m.groups.filter((g) => g.tabs.includes(id)).map((g) => g.id);
  const allIds = (m) => [...new Set(m.groups.flatMap((g) => g.tabs))];
  const totalTabs = (m) => m.groups.reduce((n, g) => n + g.tabs.length, 0);

  // violations as strings ([] = ok): I1 leaves 1..4 unique ids + groups derived, I2 branch shape,
  // I3 alternation, I4 activeGroup, I5 tabs
  function validate(m) {
    const bad = [];
    if (!m || !m.root || !Array.isArray(m.groups)) return ['no model'];
    const ls = leaves(m.root);
    if (ls.length < 1 || ls.length > MAX_GROUPS) bad.push(`I1 leaf count ${ls.length}`);
    if (new Set(ls.map((l) => l.id)).size !== ls.length) bad.push('I1 duplicate ids');
    if (ls.length !== m.groups.length || ls.some((l, i) => l !== m.groups[i])) bad.push('I1 groups not derived from root');
    const walk = (n, parentDir) => {
      if (!isBranch(n)) return;
      if (n.dir !== 'h' && n.dir !== 'v') bad.push('I2 bad dir');
      if (n.children.length < 2) bad.push('I2 branch with <2 children');
      if (!Array.isArray(n.ratios) || n.ratios.length !== n.children.length) bad.push('I2 ratios length');
      else {
        if (!n.ratios.every(finitePos)) bad.push('I2 ratio not finite > 0');
        if (Math.abs(n.ratios.reduce((a, b) => a + b, 0) - 1) > 1e-6) bad.push('I2 ratios sum');
      }
      if (n.dir === parentDir) bad.push('I3 same direction nested');
      n.children.forEach((c) => walk(c, n.dir));
    };
    walk(m.root, null);
    if (!ls.some((l) => l.id === m.activeGroup)) bad.push('I4 activeGroup missing');
    for (const l of ls) {
      if (new Set(l.tabs).size !== l.tabs.length) bad.push(`I5 duplicate tabs in ${l.id}`);
      if (l.active !== null && !l.tabs.includes(l.active)) bad.push(`I5 active not in tabs of ${l.id}`);
      if (ls.length > 1 && !l.tabs.length) bad.push(`I5 empty leaf ${l.id}`);
    }
    return bad;
  }

  /* --------------------------------------------------------- geometry */

  // smallest px a node needs
  function minSize(node) {
    if (!isBranch(node)) return { w: MIN_W, h: MIN_H };
    const ms = node.children.map(minSize);
    const gaps = (node.children.length - 1) * RESIZER_PX;
    if (node.dir === 'h') return { w: ms.reduce((a, s) => a + s.w, 0) + gaps, h: Math.max(...ms.map((s) => s.h)) };
    return { w: Math.max(...ms.map((s) => s.w)), h: ms.reduce((a, s) => a + s.h, 0) + gaps };
  }

  // a leaf of length lenPx along dir's axis can split into two valid leaves
  const fitsSplit = (lenPx, dir) => lenPx >= 2 * (dir === 'v' ? MIN_H : MIN_W) + RESIZER_PX;

  // null = ok; 'missing' | 'max' | 'room'. Unknown size (hidden screen) skips the room check.
  function canSplitLeaf(m, gid, dir, size) {
    if (!grp(m, gid)) return 'missing';
    if (m.groups.length >= MAX_GROUPS) return 'max';
    const len = size ? (dir === 'v' ? size.h : size.w) : NaN;
    if (len > 0 && !fitsSplit(len, dir)) return 'room';
    return null;
  }

  // distribute totalPx over children by ratio, freezing children below their min (CSS flex fixpoint)
  function solveSizes(totalPx, ratios, mins) {
    const n = ratios.length;
    const avail = totalPx - (n - 1) * RESIZER_PX;
    if (!(avail > mins.reduce((a, b) => a + b, 0))) return mins.slice();
    const frozen = new Array(n).fill(false);
    let out = new Array(n).fill(0);
    for (let guard = 0; guard <= n; guard++) {
      let free = avail, rsum = 0;
      for (let i = 0; i < n; i++) { if (frozen[i]) free -= mins[i]; else rsum += ratios[i]; }
      let again = false;
      for (let i = 0; i < n; i++) {
        if (frozen[i]) { out[i] = mins[i]; continue; }
        out[i] = rsum > 0 ? (free * ratios[i]) / rsum : free / n;
        if (out[i] < mins[i]) { frozen[i] = true; again = true; }
      }
      if (!again) break;
    }
    return out;
  }

  // gid -> rect for a w x h area at the origin
  function layout(m, w, h) {
    const out = new Map();
    const place = (n, l, t, ww, hh) => {
      if (!isBranch(n)) { out.set(n.id, { left: l, top: t, right: l + ww, bottom: t + hh }); return; }
      const horiz = n.dir === 'h';
      const mins = n.children.map((c) => { const s = minSize(c); return horiz ? s.w : s.h; });
      const sizes = solveSizes(horiz ? ww : hh, n.ratios, mins);
      let pos = 0;
      n.children.forEach((c, i) => {
        if (horiz) place(c, l + pos, t, sizes[i], hh); else place(c, l, t + pos, ww, sizes[i]);
        pos += sizes[i] + RESIZER_PX;
      });
    };
    place(m.root, 0, 0, w, h);
    return out;
  }

  function fits(m, w, h) {
    const s = minSize(m.root);
    return s.w <= w && s.h <= h;
  }

  // nearest leaf beyond gid on `edge` (left|right|top|bottom) by rect geometry; null when none (no wraparound)
  function neighbor(m, gid, edge, rects) {
    const src = rects.get(gid);
    if (!src || !(src.right > src.left && src.bottom > src.top)) return null;
    const horiz = edge === 'left' || edge === 'right';
    const ov = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);
    let best = null;
    m.groups.forEach((g, idx) => {
      if (g.id === gid) return;
      const c = rects.get(g.id);
      if (!c || !(c.right > c.left && c.bottom > c.top)) return;
      let gap;
      if (edge === 'right') gap = c.left - src.right;
      else if (edge === 'left') gap = src.left - c.right;
      else if (edge === 'bottom') gap = c.top - src.bottom;
      else gap = src.top - c.bottom;
      if (gap < -GAP_EPS) return;
      const cross = horiz ? ov(src.top, src.bottom, c.top, c.bottom) : ov(src.left, src.right, c.left, c.right);
      if (!(cross > 0)) return;
      if (!best || gap < best.gap - 1 || (Math.abs(gap - best.gap) <= 1 && cross > best.cross + 1e-6)) best = { id: g.id, gap, cross, idx };
    });
    return best ? best.id : null;
  }

  function setBranchRatios(branch, ratios) {
    branch.ratios = normalizeRatios(ratios) || equalRatios(branch.children.length);
  }
  function equalize(m, branch) { if (isBranch(branch)) branch.ratios = equalRatios(branch.children.length); }
  function equalizeAll(m) { const walk = (n) => { if (isBranch(n)) { n.ratios = equalRatios(n.children.length); n.children.forEach(walk); } }; walk(m.root); }

  /* ------------------------------------------------------------ model */

  // neighbour to activate after removing index i from tabs (right first, then left)
  function pickNeighbour(tabs, i) {
    if (!tabs.length) return null;
    return tabs[Math.min(i, tabs.length - 1)];
  }

  function openTab(m, gid, id, opts = {}) {
    const g = grp(m, gid);
    if (!g || !isId(id)) return { changed: false };
    const { index = -1, activate = true } = opts;
    let changed = false;
    if (!g.tabs.includes(id)) {
      if (index >= 0 && index < g.tabs.length) g.tabs.splice(index, 0, id); else g.tabs.push(id);
      changed = true;
    }
    if (activate && g.active !== id) { g.active = id; changed = true; }
    if (g.active === null && g.tabs.length) { g.active = g.tabs[0]; changed = true; }
    return { changed };
  }

  function activateTab(m, gid, id) {
    const g = grp(m, gid);
    if (!g || !g.tabs.includes(id) || g.active === id) return { changed: false };
    g.active = id;
    return { changed: true };
  }

  function setActiveGroup(m, gid) {
    if (!grp(m, gid) || m.activeGroup === gid) return { changed: false };
    m.activeGroup = gid;
    return { changed: true };
  }

  // the leaf that receives a closed leaf's space: last leaf of the previous sibling, first leaf of the next for the first child
  function receiverOf(m, leaf) {
    const p = parentOf(m, leaf);
    if (!p) return null;
    const sib = p.parent.children[p.index > 0 ? p.index - 1 : 1];
    const ls = leaves(sib);
    return p.index > 0 ? ls[ls.length - 1] : ls[0];
  }

  // drop group gid; its ratio goes to the previous sibling (next for the first child); hoist/flatten after
  function removeGroup(m, gid) {
    const leaf = grp(m, gid);
    const p = leaf && parentOf(m, leaf);
    if (!p) return { removedGid: null, newActiveGroup: null, target: null };
    const { parent, index } = p;
    const target = receiverOf(m, leaf);
    const nb = index > 0 ? index - 1 : 1;
    parent.ratios[nb] = (parent.ratios[nb] || 0) + (parent.ratios[index] || 0);
    parent.children.splice(index, 1);
    parent.ratios.splice(index, 1);
    const wasActive = m.activeGroup === gid;
    m.root = normalize(m.root);
    reindex(m);
    let newActiveGroup = null;
    if (wasActive || !grp(m, m.activeGroup)) { m.activeGroup = target.id; newActiveGroup = target.id; }
    return { removedGid: gid, newActiveGroup, target: target.id };
  }

  function closeTab(m, gid, id) {
    const g = grp(m, gid);
    if (!g) return { collapsed: false, newActiveGroup: null };
    const i = g.tabs.indexOf(id);
    if (i < 0) return { collapsed: false, newActiveGroup: null };
    g.tabs.splice(i, 1);
    if (g.active === id) g.active = pickNeighbour(g.tabs, i);
    if (!g.tabs.length && m.groups.length > 1) {
      const r = removeGroup(m, gid);
      return { collapsed: true, newActiveGroup: r.newActiveGroup };
    }
    return { collapsed: false, newActiveGroup: null };
  }

  // merge the tabs of gid into the receiving neighbour, then drop it
  function closeGroup(m, gid) {
    const g = grp(m, gid);
    if (!g) return { error: 'missing' };
    if (m.groups.length < 2) return { error: 'last' };
    const t = receiverOf(m, g);
    const wasEmpty = !t.tabs.length;
    for (const id of g.tabs) if (!t.tabs.includes(id)) t.tabs.push(id);
    if (wasEmpty || t.active === null) t.active = g.active ?? t.tabs[0] ?? null;
    const r = removeGroup(m, gid);
    return { removedGid: gid, newActiveGroup: r.newActiveGroup, target: t.id };
  }

  // move (or reorder when from === to) a tab; index -1 = end
  function moveTab(m, fromGid, toGid, id, index = -1) {
    const from = grp(m, fromGid), to = grp(m, toGid);
    if (!from || !to) return { collapsedFrom: false, merged: false };
    const fi = from.tabs.indexOf(id);
    if (fi < 0) return { collapsedFrom: false, merged: false };
    if (fromGid === toGid) {
      let at = index < 0 || index > from.tabs.length ? from.tabs.length : index;
      from.tabs.splice(fi, 1);
      if (at > fi) at--;
      from.tabs.splice(at, 0, id);
      from.active = id;
      m.activeGroup = fromGid;
      return { collapsedFrom: false, merged: false };
    }
    const merged = to.tabs.includes(id);
    from.tabs.splice(fi, 1);
    if (from.active === id) from.active = pickNeighbour(from.tabs, fi);
    let collapsedFrom = false;
    if (!from.tabs.length && m.groups.length > 1) { removeGroup(m, fromGid); collapsedFrom = true; }
    if (!merged) {
      if (index >= 0 && index < to.tabs.length) to.tabs.splice(index, 0, id); else to.tabs.push(id);
    }
    to.active = id;
    m.activeGroup = toGid;
    return { collapsedFrom, merged };
  }

  const EDGE_DIR = { left: 'h', right: 'h', top: 'v', bottom: 'v' };

  // put `leaf` on `edge` of `target`: flatten into a same-direction parent, else wrap target in a new branch
  function insertLeaf(m, target, edge, leaf) {
    const dir = EDGE_DIR[edge];
    const before = edge === 'left' || edge === 'top';
    const p = parentOf(m, target);
    if (p && p.parent.dir === dir) {
      const { parent, index } = p;
      const r = parent.ratios[index] / 2;
      parent.ratios[index] = r;
      const at = before ? index : index + 1;
      parent.children.splice(at, 0, leaf);
      parent.ratios.splice(at, 0, r);
    } else {
      const b = { dir, children: before ? [leaf, target] : [target, leaf], ratios: [0.5, 0.5] };
      if (p) p.parent.children[p.index] = b; else m.root = b;
    }
    reindex(m);
  }

  // new group beside the active group (right for 'h', below for 'v'), showing a duplicate of its active tab
  function splitGroup(m, gid, dir) {
    const g = grp(m, gid);
    if (!g) return { error: 'missing' };
    if (m.groups.length >= MAX_GROUPS) return { error: 'max' };
    if (!g.active) return { error: 'empty' };
    const ng = { id: 'g' + m.seq++, tabs: [g.active], active: g.active };
    insertLeaf(m, g, dir === 'v' ? 'bottom' : 'right', ng);
    m.activeGroup = ng.id;
    return { gid: ng.id };
  }

  // drag a tab onto an edge of targetGid: it moves into a new group on that edge. The new group is
  // inserted BEFORE the source collapses, so the target never dangles. Room is checked by the caller.
  function splitTabAt(m, fromGid, id, targetGid, edge) {
    const from = grp(m, fromGid), target = grp(m, targetGid);
    if (!from || !target || !EDGE_DIR[edge] || !from.tabs.includes(id)) return { error: 'missing' };
    const willCollapse = from.tabs.length === 1;
    if (willCollapse && fromGid === targetGid) return { error: 'single' };
    if (m.groups.length - (willCollapse ? 1 : 0) + 1 > MAX_GROUPS) return { error: 'max' };
    const fi = from.tabs.indexOf(id);
    from.tabs.splice(fi, 1);
    if (from.active === id) from.active = pickNeighbour(from.tabs, fi);
    const ng = { id: 'g' + m.seq++, tabs: [id], active: id };
    insertLeaf(m, target, edge, ng);
    if (willCollapse) removeGroup(m, fromGid);
    m.activeGroup = ng.id;
    return { gid: ng.id };
  }

  function cycleGroup(m, d) {
    const n = m.groups.length;
    const i = Math.max(0, gi(m, m.activeGroup));
    return m.groups[(i + (d < 0 ? -1 : 1) + n) % n].id;
  }

  // 1-based, depth-first order
  function groupAt(m, n) {
    return Number.isInteger(n) && n >= 1 && n <= m.groups.length ? m.groups[n - 1].id : null;
  }

  // Rotate the active group's container: flip the direction of its parent branch and of every branch below
  // it (shape kept), then normalize (the flipped branch may merge into its grandparent). Works on a clone
  // that shares the leaf objects; the model is untouched on error. Unknown area size skips the room check.
  function flipOrientation(m, gid, area) {
    const leaf = grp(m, gid);
    if (!leaf) return { error: 'missing' };
    const p = parentOf(m, leaf);
    if (!p) return { error: 'single' };
    const map = new Map();
    const clone = (n) => {
      if (!isBranch(n)) return n;
      const c = { dir: n.dir, children: n.children.map(clone), ratios: n.ratios.slice() };
      map.set(n, c);
      return c;
    };
    const root2 = clone(m.root);
    const transpose = (b) => { b.dir = b.dir === 'h' ? 'v' : 'h'; b.children.forEach((c) => { if (isBranch(c)) transpose(c); }); };
    transpose(map.get(p.parent));
    const next = normalize(root2);
    if (area && area.w > 0 && area.h > 0) {
      const s = minSize(next);
      if (s.w > area.w || s.h > area.h) return { error: 'room' };
    }
    m.root = next;
    reindex(m);
    return { changed: true };
  }

  // rename/Save As: every group; a group that already has newId drops oldId
  function rekey(m, oldId, newId) {
    let changed = false;
    if (!isId(newId) || oldId === newId) return { changed };
    for (const g of m.groups) {
      const i = g.tabs.indexOf(oldId);
      if (i < 0) continue;
      changed = true;
      if (g.tabs.includes(newId)) {
        g.tabs.splice(i, 1);
        if (g.active === oldId) g.active = newId;
      } else {
        g.tabs[i] = newId;
        if (g.active === oldId) g.active = newId;
      }
    }
    return { changed };
  }

  // delete from the tree: tabs at/under path (per component) vanish; emptied groups collapse, the last one stays
  function closeUnder(m, path) {
    const removed = [];
    const hit = (id) => id === path || id.startsWith(path + '/');
    for (const g of m.groups) {
      const keep = [];
      for (const id of g.tabs) { if (hit(id)) removed.push({ gid: g.id, id }); else keep.push(id); }
      if (keep.length !== g.tabs.length) {
        const before = g.tabs;
        g.tabs = keep;
        if (g.active !== null && hit(g.active)) {
          const idx = before.indexOf(g.active);
          const after = before.slice(idx + 1).find((x) => !hit(x));
          g.active = after ?? [...before.slice(0, idx)].reverse().find((x) => !hit(x)) ?? null;
        }
      }
    }
    const collapsed = [];
    if (removed.length) {
      const empties = m.groups.filter((g) => !g.tabs.length);
      let drop = empties;
      if (empties.length === m.groups.length) {
        const keepG = grp(m, m.activeGroup) || m.groups[0];
        drop = empties.filter((g) => g !== keepG);
      }
      for (const g of drop) { removeGroup(m, g.id); collapsed.push(g.id); }
    }
    return { removed, collapsed };
  }

  // keep only tabs whose path is in existsSet; same active/collapse rules as closeUnder; ratios are kept
  function pruneMissing(m, existsSet) {
    const has = (id) => (existsSet instanceof Set ? existsSet.has(id) : !!existsSet(id));
    let changed = false;
    for (const g of m.groups) {
      const before = g.tabs;
      const keep = before.filter(has);
      if (keep.length === before.length) continue;
      changed = true;
      if (g.active !== null && !has(g.active)) {
        const idx = before.indexOf(g.active);
        g.active = before.slice(idx + 1).find(has) ?? before.slice(0, idx).reverse().find(has) ?? null;
      }
      g.tabs = keep;
    }
    const empties = m.groups.filter((g) => !g.tabs.length);
    if (empties.length) {
      const drop = empties.length === m.groups.length ? empties.slice(1) : empties;
      for (const g of drop) { removeGroup(m, g.id); changed = true; }
    }
    return { changed };
  }

  // window too small for the layout: merge the last leaf into its neighbour until it fits; sizes reset to equal
  function clampToRect(m, w, h) {
    if (!(w > 0) || !(h > 0) || !Number.isFinite(w) || !Number.isFinite(h)) return { merged: false };
    let merged = false;
    while (!fits(m, w, h) && m.groups.length > 1) {
      closeGroup(m, m.groups[m.groups.length - 1].id);
      merged = true;
    }
    if (merged) equalizeAll(m);
    return { merged };
  }

  /* ------------------------------------------------------ drag and drop */

  // insertion index for a dragged tab: number of tab midpoints left of x
  function insertIndex(mids, x) {
    let n = 0;
    for (const mx of mids) if (x > mx) n++;
    return n;
  }

  const inRect = (r, p) => p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom;

  // why a tab drag cannot split at all: 'self' (only tab onto its own edges), 'max' (group cap), or null
  function splitDenyReason({ n, fromTabs, isSource }) {
    const collapses = fromTabs === 1;
    if (collapses && isSource) return 'self';
    if (n - (collapses ? 1 : 0) + 1 > MAX_GROUPS) return 'max';
    return null;
  }

  // edges a dragged tab may split off on a target leaf: [] = center only. leafW/leafH = the target's px size
  // (unknown = no room limit). Every leaf offers every edge that fits, regardless of the other groups
  // (the old single-axis code offered only left/right once two groups existed).
  function dropEdges({ n, fromTabs, isSource, leafW, leafH, canSplit = true }) {
    if (!canSplit) return [];
    if (splitDenyReason({ n, fromTabs, isSource })) return [];
    const out = [];
    if (!(leafW > 0) || fitsSplit(leafW, 'h')) out.push('left', 'right');
    if (!(leafH > 0) || fitsSplit(leafH, 'v')) out.push('top', 'bottom');
    return out;
  }

  const bandDist = (rect, pt) => {
    const w = rect.right - rect.left, h = rect.bottom - rect.top;
    return {
      left: (pt.x - rect.left) / w, right: (rect.right - pt.x) / w,
      top: (pt.y - rect.top) / h, bottom: (rect.bottom - pt.y) / h,
    };
  };

  // zone under pt in rect: 'center' or the nearest allowed edge whose band (outer `frac`) holds pt
  function zoneAt(rect, pt, edges, frac = ZONE_FRAC) {
    const w = rect.right - rect.left, h = rect.bottom - rect.top;
    if (!(w > 0 && h > 0) || !inRect(rect, pt)) return null;
    const d = bandDist(rect, pt);
    let best = null;
    for (const e of edges || []) if (d[e] !== undefined && d[e] < frac && (best === null || d[e] < d[best])) best = e;
    return best || 'center';
  }

  // nearest refused edge whose band holds pt (for the "cannot split here" notice), or null
  function deniedAt(rect, pt, denied, frac = ZONE_FRAC) {
    const w = rect.right - rect.left, h = rect.bottom - rect.top;
    if (!(w > 0 && h > 0) || !inRect(rect, pt)) return null;
    const d = bandDist(rect, pt);
    let best = null;
    for (const e of denied || []) if (d[e] !== undefined && d[e] < frac && (best === null || d[e] < d[best])) best = e;
    return best;
  }

  // overlay rect for a zone: center = whole body, edge = the half that the new group would take
  function zoneRect(rect, zone) {
    const w = rect.right - rect.left, h = rect.bottom - rect.top;
    const r = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    if (zone === 'left') r.right = rect.left + w / 2;
    else if (zone === 'right') r.left = rect.left + w / 2;
    else if (zone === 'top') r.bottom = rect.top + h / 2;
    else if (zone === 'bottom') r.top = rect.top + h / 2;
    return r;
  }

  // evaluation order: tab bars, then editor bodies (zone per body: c.bodies[i].edges, .denied)
  function dropTarget(c, pt) {
    for (const tb of c.tabbars || []) {
      if (inRect(tb.rect, pt)) return { kind: 'tab', gid: tb.gid, index: insertIndex(tb.mids || [], pt.x) };
    }
    for (const b of c.bodies || []) {
      const z = zoneAt(b.rect, pt, b.edges, c.frac);
      if (z === null) continue;
      if (z === 'center') {
        const dn = deniedAt(b.rect, pt, b.denied, c.frac);
        if (b.gid === c.fromGid) return dn ? { kind: 'body', gid: b.gid, denied: dn } : null;   // own center = no-op; own refused edge = notice only
        return dn ? { kind: 'body', gid: b.gid, denied: dn } : { kind: 'body', gid: b.gid };
      }
      return { kind: 'split', gid: b.gid, edge: z };
    }
    return null;
  }

  /* ----------------------------------------------------------- session */

  const cleanTabs = (arr) => {
    const out = [];
    for (const t of arr.slice(0, MAX_TABS)) if (isId(t) && !out.includes(t)) out.push(t);
    return out;
  };
  const asIndex = (v, len) => (Number.isInteger(v) && v >= 0 && v < len ? v : null);

  // raw leaf {tabs, active:index} -> descriptor leaf, or null when no valid tab remains
  function parseLeaf(raw) {
    if (!isObj(raw) || !Array.isArray(raw.tabs)) return null;
    const tabs = cleanTabs(raw.tabs);
    if (!tabs.length) return null;
    const ai = asIndex(raw.active, raw.tabs.length);
    const ap = ai !== null && isId(raw.tabs[ai]) ? raw.tabs[ai] : null;
    const idx = ap !== null ? tabs.indexOf(ap) : 0;
    return { tabs, active: idx < 0 ? 0 : idx };
  }

  // v3 raw tree -> { node, rawLeaves: [descLeaf|null per raw leaf, DFS], corrupt }
  function parseTree(rawRoot) {
    const ctx = { nodes: 0, corrupt: false, rawLeaves: [] };
    const walk = (raw, depth) => {
      if (depth > MAX_DEPTH || ++ctx.nodes > MAX_NODES) { ctx.corrupt = true; return null; }
      if (Array.isArray(raw.children)) {
        if (raw.dir !== 'h' && raw.dir !== 'v') { ctx.corrupt = true; return null; }
        const kids = []; let dropped = false;
        for (const c of raw.children) {
          if (!isObj(c)) { dropped = true; continue; }
          const k = walk(c, depth + 1);
          if (ctx.corrupt) return null;
          if (k) kids.push(k); else dropped = true;
        }
        if (!kids.length) return null;
        const ratios = !dropped && raw.ratios && raw.ratios.length === kids.length ? normalizeRatios(raw.ratios) : null;
        return { dir: raw.dir, children: kids, ratios: ratios || equalRatios(kids.length) };
      }
      const leaf = parseLeaf(raw);
      ctx.rawLeaves.push(leaf);
      return leaf;
    };
    const node = isObj(rawRoot) ? walk(rawRoot, 0) : (ctx.corrupt = true, null);
    return { node, rawLeaves: ctx.rawLeaves, corrupt: ctx.corrupt };
  }

  // more than MAX_GROUPS leaves: the extras (DFS order) merge their tabs into the last allowed leaf
  function limitLeaves(tree, merged) {
    const ls = leaves(tree);
    if (ls.length <= MAX_GROUPS) return tree;
    const last = ls[MAX_GROUPS - 1];
    const extra = new Set(ls.slice(MAX_GROUPS));
    for (const e of extra) {
      for (const t of e.tabs) if (!last.tabs.includes(t)) last.tabs.push(t);
      merged.set(e, last);
    }
    const prune = (n) => {
      if (!isBranch(n)) return n;
      const keep = [], rats = [];
      n.children.forEach((c, i) => { if (extra.has(c)) return; keep.push(prune(c)); rats.push(n.ratios[i]); });
      n.children = keep; n.ratios = rats;
      return n;
    };
    return normalize(prune(tree));
  }

  const descIdx = (tree, leaf) => leaves(tree).indexOf(leaf);

  function fromTreeRaw(raw) {
    const p = parseTree(raw.tree);
    if (p.corrupt || !p.node) return null;
    const merged = new Map();
    const tree = limitLeaves(normalize(p.node), merged);
    if (!tree) return null;
    let activeGroup = 0;
    const ag = raw.activeGroup;
    if (Number.isInteger(ag) && ag >= 0 && ag < p.rawLeaves.length && p.rawLeaves[ag]) {
      const l = p.rawLeaves[ag];
      const i = descIdx(tree, merged.get(l) || l);
      if (i >= 0) activeGroup = i;
    }
    return { tree, activeGroup };
  }

  // flat v2 groups -> descriptor with one branch (dir, ratios), or null when no usable group
  function fromFlatRaw(r) {
    if (!Array.isArray(r.groups) || !r.groups.length) return null;
    const dir = r.dir === 'v' ? 'v' : 'h';
    const kept = []; let dropped = false;
    r.groups.forEach((g, orig) => {
      const leaf = parseLeaf(g);
      if (!leaf) { dropped = true; return; }
      kept.push({ leaf, orig });
    });
    if (!kept.length) return null;
    let merged = false;
    const target = new Map();
    const out = [];
    kept.forEach((k, ki) => {
      if (out.length < MAX_GROUPS) { out.push(k.leaf); target.set(ki, out.length - 1); }
      else {
        merged = true;
        const last = out[out.length - 1];
        const lastPath = last.tabs[last.active];
        for (const t of k.leaf.tabs) if (!last.tabs.includes(t)) last.tabs.push(t);
        last.active = Math.max(0, last.tabs.indexOf(lastPath));
        target.set(ki, out.length - 1);
      }
    });
    let activeGroup = 0;
    const ag = asIndex(r.activeGroup, r.groups.length);
    if (ag !== null) { const ki = kept.findIndex((k) => k.orig === ag); if (ki >= 0) activeGroup = target.get(ki); }
    let ratios = null;
    if (!dropped && !merged && Array.isArray(r.ratios) && r.ratios.length === out.length) ratios = normalizeRatios(r.ratios);
    const tree = out.length === 1 ? out[0] : { dir, children: out, ratios: ratios || equalRatios(out.length) };
    return { tree, activeGroup };
  }

  // tabs of a corrupt tree: any object's `tabs` array, depth-first, bounded
  function gatherTabs(raw) {
    const tabs = [];
    let nodes = 0;
    const walk = (n, depth) => {
      if (!isObj(n) || depth > MAX_DEPTH + 4 || ++nodes > MAX_NODES * 4) return;
      if (Array.isArray(n.tabs)) for (const t of cleanTabs(n.tabs)) if (!tabs.includes(t)) tabs.push(t);
      if (Array.isArray(n.children)) for (const c of n.children) walk(c, depth + 1);
    };
    walk(raw, 0);
    return tabs.slice(0, MAX_TABS);
  }

  function fromV1(r) {
    const tabs = Array.isArray(r.tabs) ? cleanTabs(r.tabs) : [];
    const ai = asIndex(r.activeTab, Array.isArray(r.tabs) ? r.tabs.length : 0);
    const ap = ai !== null && isId(r.tabs[ai]) ? r.tabs[ai] : null;
    const idx = ap !== null ? tabs.indexOf(ap) : 0;
    return { tabs, active: idx < 0 ? 0 : idx };
  }

  // raw session JSON (any shape) -> { tree: DescNode, activeGroup: int }; never throws.
  // Chain: v3 tree, v2 flat groups, tabs gathered from a corrupt tree, v1 tabs, one empty group.
  function fromSession(raw) {
    const r = isObj(raw) ? raw : {};
    if (r.tree !== undefined && r.tree !== null) {
      const d = fromTreeRaw(r);
      if (d) return d;
    }
    const flat = fromFlatRaw(r);
    if (flat) return flat;
    if (r.tree !== undefined && r.tree !== null) {
      const tabs = gatherTabs(r.tree);
      if (tabs.length) return { tree: { tabs, active: 0 }, activeGroup: 0 };
    }
    return { tree: fromV1(r), activeGroup: 0 };
  }

  const descLeaves = (desc) => (desc && desc.tree ? leaves(desc.tree) : []);

  // same descriptor with every tab path passed through fn (restore: remap root, pruning is done later)
  function mapDescTabs(desc, fn) {
    const map = (n) => (isBranch(n)
      ? { dir: n.dir, children: n.children.map(map), ratios: n.ratios.slice() }
      : { tabs: n.tabs.map(fn), active: n.active });
    return { tree: map(desc.tree), activeGroup: desc.activeGroup };
  }

  // descriptor -> live model (ids g1..gN in depth-first order)
  function fromDesc(desc) {
    let seq = 1;
    const build = (n, depth) => {
      if (!isObj(n) || depth > MAX_DEPTH) return null;
      if (Array.isArray(n.children)) {
        const kids = n.children.map((c) => build(c, depth + 1)).filter(Boolean);
        if (!kids.length) return null;
        return { dir: n.dir === 'v' ? 'v' : 'h', children: kids, ratios: n.ratios && n.ratios.length === kids.length ? n.ratios.slice() : equalRatios(kids.length) };
      }
      const tabs = Array.isArray(n.tabs) ? cleanTabs(n.tabs) : [];
      return { id: 'g' + seq++, tabs, active: tabs[n.active] ?? tabs[0] ?? null };
    };
    let rootNode = normalize(build(desc && desc.tree, 0));
    if (!rootNode) { seq = 1; rootNode = build({ tabs: [], active: 0 }, 0); }
    const m = { root: rootNode, groups: [], activeGroup: '', seq: 1 };
    m.groups = leaves(m.root);
    // ids were handed out before normalize may have removed nothing: renumber to keep g1..gN dense
    m.groups.forEach((g, i) => { g.id = 'g' + (i + 1); });
    m.seq = m.groups.length + 1;
    const ai = desc && Number.isInteger(desc.activeGroup) ? desc.activeGroup : 0;
    m.activeGroup = m.groups[Math.min(Math.max(0, ai), m.groups.length - 1)].id;
    return m;
  }

  const idxOr0 = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);

  const cleanRatios = (b) => (b.ratios && b.ratios.length === b.children.length && normalizeRatios(b.ratios)) || equalRatios(b.children.length);

  function toSession(m) {
    const ser = (n) => (isBranch(n)
      ? { dir: n.dir, children: n.children.map(ser), ratios: cleanRatios(n) }
      : { tabs: n.tabs.slice(), active: idxOr0(n.tabs.indexOf(n.active)) });
    const groups = m.groups.map((g) => ({ tabs: g.tabs.slice(), active: idxOr0(g.tabs.indexOf(g.active)) }));
    const ag = idxOr0(gi(m, m.activeGroup));
    const act = groups[ag] || groups[0];
    // flat downgrade fields for older builds: root dir/ratios when the root only holds leaves
    const flatRoot = isBranch(m.root) && m.root.children.every((c) => !isBranch(c));
    return {
      version: 3,
      tree: ser(m.root),
      activeGroup: ag,
      tabs: act.tabs.slice(),
      activeTab: act.active,
      groups,
      dir: flatRoot ? m.root.dir : 'h',
      ratios: flatRoot ? cleanRatios(m.root) : equalRatios(groups.length),
    };
  }

  return {
    MAX_GROUPS, MIN_W, MIN_H, RESIZER_PX, ZONE_FRAC,
    equalRatios, normalizeRatios, resizeBoundary, ratiosFromPx,
    isBranch, leaves, newModel, reindex, parentOf, containsGroup, normalize, validate,
    holders, findTab, allIds, totalTabs, grp, gi,
    minSize, fitsSplit, canSplitLeaf, solveSizes, layout, fits, neighbor, setBranchRatios, equalize, equalizeAll,
    openTab, activateTab, setActiveGroup, closeTab, removeGroup, closeGroup, moveTab,
    insertLeaf, splitGroup, splitTabAt, cycleGroup, groupAt, flipOrientation, rekey, closeUnder, pruneMissing, clampToRect,
    insertIndex, splitDenyReason, dropEdges, zoneAt, deniedAt, zoneRect, dropTarget,
    fromSession, fromDesc, toSession, mapDescTabs, descLeaves,
  };
});
