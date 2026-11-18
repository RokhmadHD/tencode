/* ==========================================================================
   groups.js — pure editor-group model (no DOM). UMD: module.exports in Node
   (tools/splittest.js), window.EditorGroups in the app.

   Model = { groups: [{ id, tabs: [pathId], active: pathId|null }],
             activeGroup: gid, dir: 'h'|'v', ratios: [number], seq }
   One global layout axis (flat list + ratios, no nested splits).
   Every mutator changes `m` in place and returns a small result object.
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

  const isId = (s) => typeof s === 'string' && s.length > 0;
  const finitePos = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;

  /* ----------------------------------------------------------- ratios */

  const equalRatios = (n) => Array.from({ length: Math.max(1, n) }, () => 1 / Math.max(1, n));

  // valid ratios (all finite > 0) scaled to sum 1, or null
  function normalizeRatios(r) {
    if (!Array.isArray(r) || !r.length || !r.every(finitePos)) return null;
    const sum = r.reduce((a, b) => a + b, 0);
    return sum > 0 && Number.isFinite(sum) ? r.map((x) => x / sum) : null;
  }

  function capacity(totalPx, dir) {
    const min = dir === 'v' ? MIN_H : MIN_W;
    if (!Number.isFinite(totalPx)) return 1;
    return Math.min(MAX_GROUPS, Math.max(1, Math.floor((totalPx + RESIZER_PX) / (min + RESIZER_PX))));
  }

  // move the boundary between group i and i+1 by deltaPx; only those two change, sum is kept
  function resizeBoundary(sizes, i, deltaPx, minPx) {
    const out = sizes.slice();
    if (i < 0 || i + 1 >= sizes.length || !Number.isFinite(deltaPx)) return out;
    const a = sizes[i], b = sizes[i + 1], sum = a + b;
    const lo = minPx, hi = sum - minPx;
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

  // ratios that do not fit minPx per group fall back to equal
  function clampRatios(r, totalPx, minPx) {
    const n = r.length;
    const norm = normalizeRatios(r) || equalRatios(n);
    if (!(totalPx > 0)) return norm;
    return norm.some((x) => x * totalPx < minPx - 0.5) ? equalRatios(n) : norm;
  }

  /* ------------------------------------------------------------ model */

  function newModel() {
    return { groups: [{ id: 'g1', tabs: [], active: null }], activeGroup: 'g1', dir: 'h', ratios: [1], seq: 2 };
  }

  const gi = (m, gid) => m.groups.findIndex((g) => g.id === gid);
  const grp = (m, gid) => m.groups.find((g) => g.id === gid) || null;
  const holders = (m, id) => m.groups.reduce((n, g) => n + (g.tabs.includes(id) ? 1 : 0), 0);
  const findTab = (m, id) => m.groups.filter((g) => g.tabs.includes(id)).map((g) => g.id);
  const allIds = (m) => [...new Set(m.groups.flatMap((g) => g.tabs))];
  const totalTabs = (m) => m.groups.reduce((n, g) => n + g.tabs.length, 0);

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

  // drop group gid; its ratio goes to the neighbour; focus moves left (or right for the first group)
  function removeGroup(m, gid) {
    const i = gi(m, gid);
    if (i < 0 || m.groups.length < 2) return { removedGid: null, newActiveGroup: null };
    const nb = i > 0 ? i - 1 : 1;
    m.ratios[nb] = (m.ratios[nb] || 0) + (m.ratios[i] || 0);
    m.groups.splice(i, 1);
    m.ratios.splice(i, 1);
    let newActiveGroup = null;
    if (m.activeGroup === gid) { m.activeGroup = m.groups[Math.min(nb, m.groups.length - 1)].id; newActiveGroup = m.activeGroup; }
    const norm = normalizeRatios(m.ratios);
    m.ratios = norm || equalRatios(m.groups.length);
    return { removedGid: gid, newActiveGroup };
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

  // merge the tabs of gid into the left neighbour (right for the first group), then drop it
  function closeGroup(m, gid) {
    const i = gi(m, gid);
    if (i < 0) return { error: 'missing' };
    if (m.groups.length < 2) return { error: 'last' };
    const g = m.groups[i];
    const t = m.groups[i > 0 ? i - 1 : 1];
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

  function axisError(m, dir) {
    if (m.groups.length >= MAX_GROUPS) return 'max';
    if (m.groups.length >= 2 && m.dir !== dir) return 'axis';
    return null;
  }

  // new group right of gid, showing a duplicate of gid's active tab; it becomes active
  function splitGroup(m, gid, dir) {
    const i = gi(m, gid);
    if (i < 0) return { error: 'missing' };
    const err = axisError(m, dir);
    if (err) return { error: err };
    const g = m.groups[i];
    if (!g.active) return { error: 'empty' };
    const ng = { id: 'g' + m.seq++, tabs: [g.active], active: g.active };
    const half = (m.ratios[i] || 1 / m.groups.length) / 2;
    m.ratios[i] = half;
    m.groups.splice(i + 1, 0, ng);
    m.ratios.splice(i + 1, 0, half);
    if (m.groups.length === 2) m.dir = dir;
    m.activeGroup = ng.id;
    return { gid: ng.id };
  }

  const EDGE_DIR = { left: 'h', right: 'h', top: 'v', bottom: 'v' };

  // drag a tab onto the edge of group targetGid: it moves into a new group before (left/top) or after
  // (right/bottom) the target, which splits in two. One group left over -> the axis follows the edge.
  function splitTabAt(m, fromGid, id, targetGid, edge) {
    const from = grp(m, fromGid), target = grp(m, targetGid);
    const dir = EDGE_DIR[edge];
    if (!from || !target || !dir || !from.tabs.includes(id)) return { error: 'missing' };
    const willCollapse = from.tabs.length === 1;
    if (willCollapse && fromGid === targetGid) return { error: 'single' };
    const rest = m.groups.length - (willCollapse ? 1 : 0);
    if (rest >= 2 && m.dir !== dir) return { error: 'axis' };
    if (rest + 1 > MAX_GROUPS) return { error: 'max' };
    const fi = from.tabs.indexOf(id);
    from.tabs.splice(fi, 1);
    if (from.active === id) from.active = pickNeighbour(from.tabs, fi);
    if (willCollapse) removeGroup(m, fromGid);
    if (rest <= 1) m.dir = dir;
    const ti = gi(m, targetGid);
    const ng = { id: 'g' + m.seq++, tabs: [id], active: id };
    const half = (m.ratios[ti] || 1 / m.groups.length) / 2;
    const at = edge === 'left' || edge === 'top' ? ti : ti + 1;
    m.ratios[ti] = half;
    m.groups.splice(at, 0, ng);
    m.ratios.splice(at, 0, half);
    m.activeGroup = ng.id;
    return { gid: ng.id };
  }

  function cycleGroup(m, d) {
    const n = m.groups.length;
    const i = Math.max(0, gi(m, m.activeGroup));
    return m.groups[(i + (d < 0 ? -1 : 1) + n) % n].id;
  }

  // 1-based
  function groupAt(m, n) {
    return Number.isInteger(n) && n >= 1 && n <= m.groups.length ? m.groups[n - 1].id : null;
  }

  function toggleDir(m) { m.dir = m.dir === 'v' ? 'h' : 'v'; return { dir: m.dir }; }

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
          // nearest survivor at or after the old position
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

  // keep only tabs whose path is in existsSet; same active/collapse rules as closeUnder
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
      let drop = empties;
      if (empties.length === m.groups.length) drop = empties.slice(1);
      if (drop.length) {
        const keepActive = m.activeGroup;
        for (const g of drop) {
          const i = gi(m, g.id);
          m.groups.splice(i, 1);
          m.ratios.splice(i, 1);
        }
        if (!grp(m, keepActive)) m.activeGroup = m.groups[0].id;
        m.ratios = equalRatios(m.groups.length);
        changed = true;
      }
    }
    return { changed };
  }

  // window too narrow for the saved groups: merge extras into the last group that fits
  function clampOnShown(m, sizePx, dir) {
    if (!(sizePx > 0)) return { merged: false };
    const cap = capacity(sizePx, dir || m.dir);
    let merged = false;
    while (m.groups.length > cap) {
      closeGroup(m, m.groups[m.groups.length - 1].id);
      merged = true;
    }
    if (merged) m.ratios = equalRatios(m.groups.length);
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

  const ZONE_FRAC = 0.3;

  // edges a dragged tab may split off on a target group: [] = center only
  //   n groups, layout axis `dir`, fromTabs tabs in the source group, isSource = target is the source,
  //   cap = { h, v } groups that fit per axis. Dragging the only tab of a group over its own edges is a no-op.
  function dropEdges({ n, dir, fromTabs, isSource, cap, canSplit = true }) {
    if (!canSplit) return [];
    const collapses = fromTabs === 1;
    if (collapses && isSource) return [];
    const rest = n - (collapses ? 1 : 0);
    if (rest + 1 > MAX_GROUPS) return [];
    const fits = (d) => rest + 1 <= (cap && Number.isFinite(cap[d]) ? cap[d] : MAX_GROUPS);
    const dirs = rest >= 2 ? [dir] : ['h', 'v'];
    const out = [];
    if (dirs.includes('h') && fits('h')) out.push('left', 'right');
    if (dirs.includes('v') && fits('v')) out.push('top', 'bottom');
    return out;
  }

  // zone under pt in rect: 'center' or the nearest allowed edge whose band (outer `frac`) holds pt
  function zoneAt(rect, pt, edges, frac = ZONE_FRAC) {
    const w = rect.right - rect.left, h = rect.bottom - rect.top;
    if (!(w > 0 && h > 0) || !inRect(rect, pt)) return null;
    const d = {
      left: (pt.x - rect.left) / w,
      right: (rect.right - pt.x) / w,
      top: (pt.y - rect.top) / h,
      bottom: (rect.bottom - pt.y) / h,
    };
    let best = null;
    for (const e of edges || []) if (d[e] !== undefined && d[e] < frac && (best === null || d[e] < d[best])) best = e;
    return best || 'center';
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

  // evaluation order: tab bars, then editor bodies (zone per body: c.bodies[i].edges)
  function dropTarget(c, pt) {
    for (const tb of c.tabbars || []) {
      if (inRect(tb.rect, pt)) return { kind: 'tab', gid: tb.gid, index: insertIndex(tb.mids || [], pt.x) };
    }
    for (const b of c.bodies || []) {
      const z = zoneAt(b.rect, pt, b.edges, c.frac);
      if (z === null) continue;
      if (z === 'center') return b.gid === c.fromGid ? null : { kind: 'body', gid: b.gid };
      return { kind: 'split', gid: b.gid, edge: z };
    }
    return null;
  }

  /* ----------------------------------------------------------- session */

  const cleanTabs = (arr) => {
    const out = [];
    for (const t of arr) if (isId(t) && !out.includes(t)) out.push(t);
    return out;
  };
  const asIndex = (v, len) => (Number.isInteger(v) && v >= 0 && v < len ? v : null);

  // raw session JSON (any shape) -> { groups:[{tabs,active}], activeGroup, ratios, dir }; never throws
  function fromSession(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const dir = r.dir === 'v' ? 'v' : 'h';
    let kept = [];                       // { tabs, activePath, orig }
    let dropped = false;
    if (Array.isArray(r.groups) && r.groups.length) {
      r.groups.forEach((g, orig) => {
        if (!g || typeof g !== 'object' || !Array.isArray(g.tabs)) { dropped = true; return; }
        const tabs = cleanTabs(g.tabs);
        if (!tabs.length) { dropped = true; return; }
        const ai = asIndex(g.active, g.tabs.length);
        const ap = ai !== null && isId(g.tabs[ai]) ? g.tabs[ai] : null;
        kept.push({ tabs, activePath: ap, orig });
      });
    }
    if (!kept.length) {
      const tabs = Array.isArray(r.tabs) ? cleanTabs(r.tabs) : [];
      const ai = asIndex(r.activeTab, Array.isArray(r.tabs) ? r.tabs.length : 0);
      const ap = ai !== null && Array.isArray(r.tabs) && isId(r.tabs[ai]) ? r.tabs[ai] : null;
      const idx = ap !== null ? tabs.indexOf(ap) : 0;
      return { groups: [{ tabs, active: idx < 0 ? 0 : idx }], activeGroup: 0, ratios: [1], dir };
    }
    // > MAX groups: the extras merge into the last allowed one
    let merged = false;
    const target = new Map();            // kept index -> final index
    const out = [];
    kept.forEach((k, ki) => {
      if (out.length < MAX_GROUPS) { out.push({ tabs: k.tabs.slice(), activePath: k.activePath }); target.set(ki, out.length - 1); }
      else {
        merged = true;
        const last = out[out.length - 1];
        for (const t of k.tabs) if (!last.tabs.includes(t)) last.tabs.push(t);
        target.set(ki, out.length - 1);
      }
    });
    let activeGroup = 0;
    const ag = asIndex(r.activeGroup, r.groups.length);
    if (ag !== null) {
      const ki = kept.findIndex((k) => k.orig === ag);
      if (ki >= 0) activeGroup = target.get(ki);
    }
    const groups = out.map((g) => {
      const i = g.activePath !== null ? g.tabs.indexOf(g.activePath) : 0;
      return { tabs: g.tabs, active: i < 0 ? 0 : i };
    });
    let ratios = null;
    if (!dropped && !merged && Array.isArray(r.ratios) && r.ratios.length === groups.length) ratios = normalizeRatios(r.ratios);
    return { groups, activeGroup, ratios: ratios || equalRatios(groups.length), dir };
  }

  // descriptor -> live model (ids g1..gN)
  function fromDesc(desc) {
    const d = desc && desc.groups && desc.groups.length ? desc : fromSession(null);
    const m = {
      groups: d.groups.map((g, i) => ({
        id: 'g' + (i + 1),
        tabs: g.tabs.slice(),
        active: g.tabs[g.active] ?? g.tabs[0] ?? null,
      })),
      activeGroup: 'g1',
      dir: d.dir === 'v' ? 'v' : 'h',
      ratios: normalizeRatios(d.ratios) && d.ratios.length === d.groups.length ? normalizeRatios(d.ratios) : equalRatios(d.groups.length),
      seq: d.groups.length + 1,
    };
    m.activeGroup = m.groups[Math.min(Math.max(0, d.activeGroup | 0), m.groups.length - 1)].id;
    return m;
  }

  const idxOr0 = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);

  function toSession(m) {
    const groups = m.groups.map((g) => ({ tabs: g.tabs.slice(), active: idxOr0(g.tabs.indexOf(g.active)) }));
    const ag = idxOr0(gi(m, m.activeGroup));
    const ratios = normalizeRatios(m.ratios) && m.ratios.length === groups.length ? normalizeRatios(m.ratios) : equalRatios(groups.length);
    const act = groups[ag] || groups[0];
    return {
      version: 2,
      tabs: act.tabs.slice(),
      activeTab: act.active,
      groups,
      activeGroup: ag,
      ratios,
      dir: m.dir === 'v' ? 'v' : 'h',
    };
  }

  return {
    MAX_GROUPS, MIN_W, MIN_H, RESIZER_PX,
    equalRatios, normalizeRatios, capacity, resizeBoundary, ratiosFromPx, clampRatios,
    newModel, holders, findTab, allIds, totalTabs, grp, gi,
    openTab, activateTab, setActiveGroup, closeTab, removeGroup, closeGroup, moveTab,
    splitGroup, splitTabAt, cycleGroup, groupAt, toggleDir, rekey, closeUnder, pruneMissing, clampOnShown,
    insertIndex, dropEdges, zoneAt, zoneRect, dropTarget, fromSession, fromDesc, toSession,
  };
});
