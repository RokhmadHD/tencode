// Pure-logic tests for web/groups.js (editor groups). Run: node tools/splittest.js
'use strict';
const assert = require('assert');
const G = require('../web/groups.js');

let n = 0;
const t = (name, fn) => { fn(); n++; };
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≈ ${b}`);
const sum = (r) => r.reduce((a, b) => a + b, 0);
const ids = (m) => m.groups.map((g) => g.tabs.join(','));

function mk(spec) {   // spec: [[tabs], [tabs]] ; active = first tab
  const m = G.newModel();
  spec.forEach((tabs, i) => {
    if (i) { m.groups.push({ id: 'g' + m.seq++, tabs: [], active: null }); }
    const g = m.groups[i];
    g.tabs = tabs.slice(); g.active = tabs[0] ?? null;
  });
  m.ratios = G.equalRatios(m.groups.length);
  return m;
}
const invariants = (m) => {
  assert.ok(m.groups.length >= 1 && m.groups.length <= 4);
  assert.strictEqual(m.ratios.length, m.groups.length);
  near(sum(m.ratios), 1, 1e-6);
  assert.ok(m.ratios.every((r) => r > 0 && Number.isFinite(r)));
  assert.ok(m.groups.some((g) => g.id === m.activeGroup));
  for (const g of m.groups) {
    assert.strictEqual(new Set(g.tabs).size, g.tabs.length);
    assert.ok(g.active === null || g.tabs.includes(g.active));
  }
};

t('openTab / activate', () => {
  const m = G.newModel();
  assert.deepStrictEqual(G.openTab(m, 'g1', 'a'), { changed: true });
  G.openTab(m, 'g1', 'b');
  assert.strictEqual(m.groups[0].active, 'b');
  assert.deepStrictEqual(G.openTab(m, 'g1', 'b'), { changed: false });
  G.openTab(m, 'g1', 'c', { index: 0, activate: false });
  assert.deepStrictEqual(m.groups[0].tabs, ['c', 'a', 'b']);
  assert.strictEqual(m.groups[0].active, 'b');
  assert.deepStrictEqual(G.activateTab(m, 'g1', 'a'), { changed: true });
  assert.deepStrictEqual(G.activateTab(m, 'g1', 'zzz'), { changed: false });
  assert.deepStrictEqual(G.openTab(m, 'nope', 'x'), { changed: false });
  invariants(m);
});

t('closeTab picks right neighbour then left, collapse rules', () => {
  const m = mk([['a', 'b', 'c']]);
  m.groups[0].active = 'b';
  assert.deepStrictEqual(G.closeTab(m, 'g1', 'b'), { collapsed: false, newActiveGroup: null });
  assert.strictEqual(m.groups[0].active, 'c');
  G.closeTab(m, 'g1', 'c');
  assert.strictEqual(m.groups[0].active, 'a');
  G.closeTab(m, 'g1', 'a');            // last group never collapses
  assert.strictEqual(m.groups.length, 1);
  assert.strictEqual(m.groups[0].active, null);
  const m2 = mk([['a'], ['b']]);
  m2.activeGroup = 'g2';
  const r = G.closeTab(m2, 'g2', 'b');
  assert.deepStrictEqual(r, { collapsed: true, newActiveGroup: 'g1' });
  assert.strictEqual(m2.groups.length, 1);
  assert.deepStrictEqual(m2.ratios, [1]);
  const m3 = mk([['a'], ['b']]);       // first group empties while another is active
  m3.activeGroup = 'g2';
  assert.deepStrictEqual(G.closeTab(m3, 'g1', 'a'), { collapsed: true, newActiveGroup: null });
  assert.strictEqual(m3.activeGroup, 'g2');
  invariants(m3);
});

t('splitGroup', () => {
  const m = mk([['a', 'b']]);
  m.groups[0].active = 'b';
  const r = G.splitGroup(m, 'g1', 'h');
  assert.strictEqual(r.gid, 'g2');
  assert.deepStrictEqual(ids(m), ['a,b', 'b']);
  assert.strictEqual(m.activeGroup, 'g2');
  near(m.ratios[0], 0.5);
  assert.strictEqual(G.splitGroup(m, 'g2', 'v').error, 'axis');
  G.splitGroup(m, 'g2', 'h'); G.splitGroup(m, 'g3', 'h');
  assert.strictEqual(m.groups.length, 4);
  assert.strictEqual(G.splitGroup(m, 'g4', 'h').error, 'max');
  invariants(m);
  const e = G.newModel();
  assert.strictEqual(G.splitGroup(e, 'g1', 'h').error, 'empty');
  const one = mk([['a']]);
  G.splitGroup(one, 'g1', 'v');
  assert.strictEqual(one.dir, 'v');
});

t('splitTabAt', () => {
  const m = mk([['a', 'b']]);                       // one group: any edge, axis follows
  const r = G.splitTabAt(m, 'g1', 'b', 'g1', 'left');
  assert.deepStrictEqual(ids(m), ['b', 'a']);
  assert.strictEqual(m.dir, 'h');
  assert.strictEqual(m.activeGroup, r.gid);
  invariants(m);
  const v = mk([['a', 'b']]);
  G.splitTabAt(v, 'g1', 'b', 'g1', 'bottom');
  assert.deepStrictEqual(ids(v), ['a', 'b']);
  assert.strictEqual(v.dir, 'v');
  const v2 = mk([['a', 'b']]);
  G.splitTabAt(v2, 'g1', 'b', 'g1', 'top');
  assert.deepStrictEqual(ids(v2), ['b', 'a']);
  assert.strictEqual(v2.dir, 'v');
  assert.strictEqual(G.splitTabAt(mk([['a']]), 'g1', 'a', 'g1', 'right').error, 'single');
  const two = mk([['a'], ['b']]);                   // source collapses, one group left: axis switches
  G.splitTabAt(two, 'g1', 'a', 'g2', 'bottom');
  assert.deepStrictEqual(ids(two), ['b', 'a']);
  assert.strictEqual(two.dir, 'v');
  invariants(two);
  const three = mk([['a', 'x'], ['b'], ['c']]);     // 2+ groups left: only the layout axis
  assert.strictEqual(G.splitTabAt(three, 'g1', 'x', 'g2', 'top').error, 'axis');
  G.splitTabAt(three, 'g1', 'x', 'g2', 'left');
  assert.deepStrictEqual(ids(three), ['a', 'x', 'b', 'c']);
  invariants(three);
  const mid = mk([['a'], ['b'], ['c']]);            // sole tab of a middle group onto the last group's right
  G.splitTabAt(mid, 'g2', 'b', 'g3', 'right');
  assert.deepStrictEqual(ids(mid), ['a', 'c', 'b']);
  invariants(mid);
  const full = mk([['a', 'x'], ['b'], ['c'], ['d']]);
  assert.strictEqual(G.splitTabAt(full, 'g1', 'x', 'g2', 'right').error, 'max');
  const full2 = mk([['a'], ['b'], ['c'], ['d']]);   // collapse frees a slot
  assert.ok(G.splitTabAt(full2, 'g1', 'a', 'g4', 'right').gid);
  assert.strictEqual(full2.groups.length, 4);
  invariants(full2);
});
t('dropEdges / zoneAt / zoneRect', () => {
  const cap = { h: 4, v: 4 };
  const all = ['left', 'right', 'top', 'bottom'];
  assert.deepStrictEqual(G.dropEdges({ n: 1, dir: 'h', fromTabs: 2, isSource: true, cap }), all);
  assert.deepStrictEqual(G.dropEdges({ n: 1, dir: 'h', fromTabs: 1, isSource: true, cap }), []);
  assert.deepStrictEqual(G.dropEdges({ n: 2, dir: 'h', fromTabs: 1, isSource: false, cap }), all);   // leaves one group
  assert.deepStrictEqual(G.dropEdges({ n: 2, dir: 'h', fromTabs: 2, isSource: false, cap }), ['left', 'right']);
  assert.deepStrictEqual(G.dropEdges({ n: 3, dir: 'v', fromTabs: 1, isSource: false, cap }), ['top', 'bottom']);
  assert.deepStrictEqual(G.dropEdges({ n: 4, dir: 'h', fromTabs: 2, isSource: false, cap }), []);
  assert.deepStrictEqual(G.dropEdges({ n: 4, dir: 'h', fromTabs: 1, isSource: false, cap }), ['left', 'right']);
  assert.deepStrictEqual(G.dropEdges({ n: 2, dir: 'h', fromTabs: 2, isSource: false, cap: { h: 2, v: 4 } }), []);
  assert.deepStrictEqual(G.dropEdges({ n: 1, dir: 'h', fromTabs: 2, isSource: true, cap: { h: 1, v: 3 } }), ['top', 'bottom']);
  assert.deepStrictEqual(G.dropEdges({ n: 1, dir: 'h', fromTabs: 2, isSource: true, cap, canSplit: false }), []);
  const r = { left: 0, top: 0, right: 1000, bottom: 500 };
  assert.strictEqual(G.zoneAt(r, { x: 500, y: 250 }, all), 'center');
  assert.strictEqual(G.zoneAt(r, { x: 100, y: 250 }, all), 'left');
  assert.strictEqual(G.zoneAt(r, { x: 900, y: 250 }, all), 'right');
  assert.strictEqual(G.zoneAt(r, { x: 500, y: 40 }, all), 'top');
  assert.strictEqual(G.zoneAt(r, { x: 500, y: 460 }, all), 'bottom');
  assert.strictEqual(G.zoneAt(r, { x: 20, y: 60 }, all), 'left');            // corner: nearest band wins (0.02 < 0.12)
  assert.strictEqual(G.zoneAt(r, { x: 500, y: 40 }, ['left', 'right']), 'center');
  assert.strictEqual(G.zoneAt(r, { x: 100, y: 250 }, []), 'center');
  assert.strictEqual(G.zoneAt(r, { x: 1000, y: 250 }, all), null);
  assert.deepStrictEqual(G.zoneRect(r, 'left'), { left: 0, top: 0, right: 500, bottom: 500 });
  assert.deepStrictEqual(G.zoneRect(r, 'bottom'), { left: 0, top: 250, right: 1000, bottom: 500 });
  assert.deepStrictEqual(G.zoneRect(r, 'center'), r);
});
t('moveTab: dedupe, reorder, collapse', () => {
  const m = mk([['a', 'b'], ['c']]);
  assert.deepStrictEqual(G.moveTab(m, 'g1', 'g2', 'b'), { collapsedFrom: false, merged: false });
  assert.deepStrictEqual(ids(m), ['a', 'c,b']);
  assert.strictEqual(m.activeGroup, 'g2');
  assert.strictEqual(m.groups[1].active, 'b');
  const dup = mk([['a', 'b'], ['b']]);
  assert.deepStrictEqual(G.moveTab(dup, 'g1', 'g2', 'b'), { collapsedFrom: false, merged: true });
  assert.deepStrictEqual(ids(dup), ['a', 'b']);
  const col = mk([['a'], ['c']]);
  assert.deepStrictEqual(G.moveTab(col, 'g1', 'g2', 'a', 0), { collapsedFrom: true, merged: false });
  assert.deepStrictEqual(ids(col), ['a,c']);
  assert.strictEqual(col.activeGroup, 'g2');
  const re = mk([['a', 'b', 'c']]);
  G.moveTab(re, 'g1', 'g1', 'a', 3);
  assert.deepStrictEqual(re.groups[0].tabs, ['b', 'c', 'a']);
  G.moveTab(re, 'g1', 'g1', 'a', 0);
  assert.deepStrictEqual(re.groups[0].tabs, ['a', 'b', 'c']);
  invariants(m); invariants(dup); invariants(col); invariants(re);
});

t('closeGroup merges left (right for the first), no duplicates', () => {
  const m = mk([['a', 'b'], ['b', 'c'], ['d']]);
  m.activeGroup = 'g2';
  const r = G.closeGroup(m, 'g2');
  assert.deepStrictEqual(ids(m), ['a,b,c', 'd']);
  assert.strictEqual(r.newActiveGroup, 'g1');
  const first = mk([['a'], ['b']]);
  G.closeGroup(first, 'g1');
  assert.deepStrictEqual(ids(first), ['b,a']);
  assert.strictEqual(G.closeGroup(mk([['a']]), 'g1').error, 'last');
  invariants(m); invariants(first);
});

t('removeGroup gives ratio to the neighbour', () => {
  const m = mk([['a'], ['b'], ['c']]);
  m.ratios = [0.2, 0.3, 0.5];
  G.removeGroup(m, 'g2');
  near(m.ratios[0], 0.5); near(m.ratios[1], 0.5);
  const m2 = mk([['a'], ['b'], ['c']]);
  m2.ratios = [0.2, 0.3, 0.5];
  G.removeGroup(m2, 'g1');
  near(m2.ratios[0], 0.5);
  assert.strictEqual(G.removeGroup(mk([['a']]), 'g1').removedGid, null);
});

t('cycle / groupAt', () => {
  const m = mk([['a'], ['b'], ['c']]);
  assert.strictEqual(G.cycleGroup(m, 1), 'g2');
  m.activeGroup = 'g3';
  assert.strictEqual(G.cycleGroup(m, 1), 'g1');
  assert.strictEqual(G.cycleGroup(m, -1), 'g2');
  assert.strictEqual(G.groupAt(m, 3), 'g3');
  assert.strictEqual(G.groupAt(m, 4), null);
  assert.strictEqual(G.groupAt(m, 0), null);
});

t('holders / findTab / totals', () => {
  const m = mk([['a', 'b'], ['b']]);
  assert.strictEqual(G.holders(m, 'b'), 2);
  assert.deepStrictEqual(G.findTab(m, 'b'), ['g1', 'g2']);
  assert.deepStrictEqual(G.allIds(m), ['a', 'b']);
  assert.strictEqual(G.totalTabs(m), 3);
});

t('rekey across groups with dedupe', () => {
  const m = mk([['/r/a', '/r/b'], ['/r/a']]);
  m.groups[0].active = '/r/a';
  assert.deepStrictEqual(G.rekey(m, '/r/a', '/r/c'), { changed: true });
  assert.deepStrictEqual(ids(m), ['/r/c,/r/b', '/r/c']);
  assert.strictEqual(m.groups[0].active, '/r/c');
  const d = mk([['x', 'y']]);
  G.rekey(d, 'x', 'y');
  assert.deepStrictEqual(d.groups[0].tabs, ['y']);
  assert.strictEqual(d.groups[0].active, 'y');
  assert.deepStrictEqual(G.rekey(d, 'q', 'r'), { changed: false });
  invariants(m); invariants(d);
});

t('closeUnder: prefix per component, collapse, last group stays', () => {
  const m = mk([['/a/foo/x', '/a/foobar', '/a/foo'], ['/a/foo/y']]);
  m.groups[0].active = '/a/foo/x';
  const r = G.closeUnder(m, '/a/foo');
  assert.deepStrictEqual(r.removed.map((x) => x.id).sort(), ['/a/foo', '/a/foo/x', '/a/foo/y']);
  assert.deepStrictEqual(r.collapsed, ['g2']);
  assert.deepStrictEqual(ids(m), ['/a/foobar']);
  assert.strictEqual(m.groups[0].active, '/a/foobar');
  const all = mk([['/a/foo/x'], ['/a/foo/y']]);
  all.activeGroup = 'g2';
  const r2 = G.closeUnder(all, '/a/foo');
  assert.strictEqual(all.groups.length, 1);
  assert.strictEqual(all.groups[0].id, 'g2');
  assert.strictEqual(all.groups[0].active, null);
  assert.strictEqual(r2.collapsed.length, 1);
  assert.deepStrictEqual(G.closeUnder(mk([['/z']]), '/q'), { removed: [], collapsed: [] });
  invariants(m); invariants(all);
});

t('pruneMissing', () => {
  const m = mk([['a', 'b', 'c'], ['x']]);
  m.groups[0].active = 'b';
  assert.deepStrictEqual(G.pruneMissing(m, new Set(['a', 'c'])), { changed: true });
  assert.strictEqual(m.groups[0].active, 'c');       // right neighbour first
  assert.strictEqual(m.groups.length, 1);
  assert.deepStrictEqual(m.ratios, [1]);
  const l = mk([['a', 'b']]);
  l.groups[0].active = 'b';
  G.pruneMissing(l, new Set(['a']));
  assert.strictEqual(l.groups[0].active, 'a');
  const none = mk([['a'], ['b']]);
  G.pruneMissing(none, new Set());
  assert.strictEqual(none.groups.length, 1);
  assert.strictEqual(none.groups[0].active, null);
  invariants(m); invariants(none);
});

t('toggleDir / clampOnShown', () => {
  const m = mk([['a'], ['b'], ['c'], ['d']]);
  assert.strictEqual(G.toggleDir(m).dir, 'v');
  assert.deepStrictEqual(G.clampOnShown(m, 0, 'h'), { merged: false });   // hidden: no-op
  assert.strictEqual(m.groups.length, 4);
  m.dir = 'h';
  assert.deepStrictEqual(G.clampOnShown(m, 500, 'h'), { merged: true });  // 500px fits 2 x 240
  assert.strictEqual(m.groups.length, 2);
  assert.deepStrictEqual(ids(m), ['a', 'b,c,d']);
  invariants(m);
  assert.deepStrictEqual(G.clampOnShown(m, 3000, 'h'), { merged: false });
});

t('capacity', () => {
  assert.strictEqual(G.capacity(0, 'h'), 1);
  assert.strictEqual(G.capacity(239, 'h'), 1);
  assert.strictEqual(G.capacity(484, 'h'), 2);
  assert.strictEqual(G.capacity(483, 'h'), 1);
  assert.strictEqual(G.capacity(5000, 'h'), 4);
  assert.strictEqual(G.capacity(330, 'v'), 2);
  assert.strictEqual(G.capacity(NaN, 'h'), 1);
});

t('resizeBoundary: clamp, sum kept, only two change', () => {
  assert.deepStrictEqual(G.resizeBoundary([400, 400, 400], 0, 100, 240), [500, 300, 400]);
  assert.deepStrictEqual(G.resizeBoundary([400, 400, 400], 0, 500, 240), [560, 240, 400]);
  assert.deepStrictEqual(G.resizeBoundary([400, 400, 400], 1, -500, 240), [400, 240, 560]);
  assert.deepStrictEqual(G.resizeBoundary([300, 300], 0, 50, 240), [350, 250]);
  assert.deepStrictEqual(G.resizeBoundary([200, 200], 0, 50, 240), [200, 200]);   // cannot fit: unchanged
  assert.deepStrictEqual(G.resizeBoundary([400, 400], 5, 10, 240), [400, 400]);
  assert.deepStrictEqual(G.resizeBoundary([400, 400], 0, NaN, 240), [400, 400]);
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let k = 0; k < 500; k++) {
    const sizes = [0, 0, 0].map(() => 240 + rnd() * 600);
    const i = Math.floor(rnd() * 2), d = (rnd() - 0.5) * 2000;
    const out = G.resizeBoundary(sizes, i, d, 240);
    near(sum(out), sum(sizes), 1e-6);
    assert.ok(out[i] >= 240 - 1e-9 && out[i + 1] >= 240 - 1e-9);
    out.forEach((v, j) => { if (j !== i && j !== i + 1) assert.strictEqual(v, sizes[j]); });
  }
});

t('ratios helpers', () => {
  assert.deepStrictEqual(G.equalRatios(2), [0.5, 0.5]);
  assert.strictEqual(G.normalizeRatios([1, NaN]), null);
  assert.strictEqual(G.normalizeRatios([0, 1]), null);
  assert.strictEqual(G.normalizeRatios([]), null);
  near(sum(G.normalizeRatios([2, 6])), 1);
  near(G.ratiosFromPx([300, 100])[0], 0.75);
  assert.deepStrictEqual(G.ratiosFromPx([0, 0]), [0.5, 0.5]);
  assert.deepStrictEqual(G.clampRatios([0.9, 0.1], 800, 240), [0.5, 0.5]);
  assert.deepStrictEqual(G.clampRatios([0.6, 0.4], 800, 240), [0.6, 0.4]);
});

t('insertIndex / dropTarget', () => {
  assert.strictEqual(G.insertIndex([50, 150, 250], 10), 0);
  assert.strictEqual(G.insertIndex([50, 150, 250], 200), 2);
  assert.strictEqual(G.insertIndex([50, 150, 250], 999), 3);
  assert.strictEqual(G.insertIndex([], 5), 0);
  const all = ['left', 'right', 'top', 'bottom'];
  const ctx = {
    tabbars: [{ gid: 'g1', rect: { left: 0, top: 0, right: 500, bottom: 35 }, mids: [40, 120] },
              { gid: 'g2', rect: { left: 500, top: 0, right: 1000, bottom: 35 }, mids: [540] }],
    bodies: [{ gid: 'g1', rect: { left: 0, top: 35, right: 500, bottom: 635 }, edges: ['left', 'right'] },
             { gid: 'g2', rect: { left: 500, top: 35, right: 1000, bottom: 635 }, edges: ['left', 'right'] }],
    fromGid: 'g1',
  };
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 100, y: 10 }), { kind: 'tab', gid: 'g1', index: 1 });
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 990, y: 10 }), { kind: 'tab', gid: 'g2', index: 1 });   // tab bar beats zones
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 990, y: 300 }), { kind: 'split', gid: 'g2', edge: 'right' });
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 520, y: 300 }), { kind: 'split', gid: 'g2', edge: 'left' });
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 750, y: 300 }), { kind: 'body', gid: 'g2' });
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 750, y: 60 }), { kind: 'body', gid: 'g2' });            // top not offered -> center
  assert.strictEqual(G.dropTarget(ctx, { x: 250, y: 300 }), null);                                      // own body center
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 10, y: 300 }), { kind: 'split', gid: 'g1', edge: 'left' });
  ctx.bodies[1].edges = [];
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 990, y: 300 }), { kind: 'body', gid: 'g2' });
  ctx.bodies[1].edges = all;
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 750, y: 60 }), { kind: 'split', gid: 'g2', edge: 'top' });
  assert.strictEqual(G.dropTarget(ctx, { x: 2000, y: 300 }), null);
});

t('session: old format -> one group', () => {
  const d = G.fromSession({ version: 1, tabs: ['/a', '/b', '/c'], activeTab: 1 });
  assert.deepStrictEqual(d, { groups: [{ tabs: ['/a', '/b', '/c'], active: 1 }], activeGroup: 0, ratios: [1], dir: 'h' });
  assert.deepStrictEqual(G.fromSession({ tabs: ['/a'], activeTab: 9 }).groups[0], { tabs: ['/a'], active: 0 });
  assert.deepStrictEqual(G.fromSession({ tabs: [1, '', '/ok', '/ok'], activeTab: 2 }).groups[0], { tabs: ['/ok'], active: 0 });
  assert.deepStrictEqual(G.fromSession(null).groups, [{ tabs: [], active: 0 }]);
  assert.deepStrictEqual(G.fromSession('x').groups, [{ tabs: [], active: 0 }]);
  assert.deepStrictEqual(G.fromSession({}).groups, [{ tabs: [], active: 0 }]);
});

t('session: v2 round trip', () => {
  const m = mk([['/a', '/b'], ['/b', '/c']]);
  m.groups[0].active = '/b'; m.groups[1].active = '/c'; m.activeGroup = 'g2'; m.dir = 'v';
  m.ratios = [0.3, 0.7];
  const s = G.toSession(m);
  assert.strictEqual(s.version, 2);
  assert.deepStrictEqual(s.tabs, ['/b', '/c']);          // legacy fields = active group
  assert.strictEqual(s.activeTab, 1);
  const back = G.fromSession(JSON.parse(JSON.stringify(s)));
  assert.strictEqual(back.activeGroup, 1);
  assert.strictEqual(back.dir, 'v');
  near(back.ratios[0], 0.3);
  const m2 = G.fromDesc(back);
  assert.deepStrictEqual(ids(m2), ['/a,/b', '/b,/c']);
  assert.strictEqual(m2.activeGroup, 'g2');
  assert.strictEqual(m2.groups[0].active, '/b');
  assert.strictEqual(m2.groups[1].active, '/c');
  invariants(m2);
});

t('session: hostile input', () => {
  // group 0 empty + activeGroup:1 -> group 0 dropped, active follows the object
  let d = G.fromSession({ groups: [{ tabs: [], active: 0 }, { tabs: ['/a', '/b'], active: 1 }], activeGroup: 1, ratios: [0.5, 0.5] });
  assert.strictEqual(d.groups.length, 1);
  assert.strictEqual(d.activeGroup, 0);
  assert.deepStrictEqual(d.groups[0], { tabs: ['/a', '/b'], active: 1 });
  assert.deepStrictEqual(d.ratios, [1]);
  // active path dropped via dedupe/cleaning keeps pointing at the same path
  d = G.fromSession({ groups: [{ tabs: [5, '/a', '/b'], active: 2 }] });
  assert.deepStrictEqual(d.groups[0], { tabs: ['/a', '/b'], active: 1 });
  // more than 4 groups: extras merge into the 4th, ratios (length 5) discarded
  d = G.fromSession({ groups: ['1', '2', '3', '4', '5'].map((x, i) => ({ tabs: ['/' + x], active: 0 })), activeGroup: 4, ratios: [0.2, 0.2, 0.2, 0.2, 0.2] });
  assert.strictEqual(d.groups.length, 4);
  assert.deepStrictEqual(d.groups[3].tabs, ['/4', '/5']);
  assert.strictEqual(d.activeGroup, 3);
  assert.strictEqual(d.ratios.length, 4);
  // garbage ratios / dir / activeGroup
  for (const bad of [[null], [NaN, 1], ['x', 'y'], [0, 1], [1], [-1, 2], 'z']) {
    d = G.fromSession({ groups: [{ tabs: ['/a'], active: 0 }, { tabs: ['/b'], active: 0 }], ratios: bad });
    assert.deepStrictEqual(d.ratios, [0.5, 0.5]);
  }
  d = G.fromSession({ groups: [{ tabs: ['/a'], active: 0 }], dir: 5, activeGroup: 'x' });
  assert.strictEqual(d.dir, 'h'); assert.strictEqual(d.activeGroup, 0);
  d = G.fromSession({ groups: [{ tabs: ['/a'], active: -1 }, { tabs: ['/b'], active: 1.5 }] });
  assert.deepStrictEqual(d.groups.map((g) => g.active), [0, 0]);
  // all groups dropped -> legacy tabs, then one empty group
  d = G.fromSession({ groups: [{ tabs: [] }, 7], tabs: ['/x', '/y'], activeTab: 1 });
  assert.deepStrictEqual(d.groups, [{ tabs: ['/x', '/y'], active: 1 }]);
  d = G.fromSession({ groups: [{ tabs: [] }, null] });
  assert.deepStrictEqual(d.groups, [{ tabs: [], active: 0 }]);
  d = G.fromSession({ groups: 'nope', tabs: 'nope' });
  assert.deepStrictEqual(d.groups, [{ tabs: [], active: 0 }]);
  // a dropped group invalidates ratios even when the count matches nothing else
  d = G.fromSession({ groups: [{ tabs: ['/a'] }, { tabs: [] }, { tabs: ['/b'] }], ratios: [0.2, 0.3, 0.5] });
  assert.deepStrictEqual(d.ratios, [0.5, 0.5]);
  // valid ratios normalised
  d = G.fromSession({ groups: [{ tabs: ['/a'] }, { tabs: ['/b'] }], ratios: [1, 3] });
  near(d.ratios[0], 0.25);
  // toSession never emits non-finite numbers
  const m = mk([['/a'], ['/b']]);
  m.ratios = [NaN, Infinity];
  m.activeGroup = 'ghost';
  const s = JSON.parse(JSON.stringify(G.toSession(m)));
  assert.deepStrictEqual(s.ratios, [0.5, 0.5]);
  assert.strictEqual(s.activeGroup, 0);
  assert.ok(Number.isInteger(s.activeTab) && s.activeTab >= 0);
  assert.strictEqual(G.fromDesc(null).groups.length, 1);
});

t('random op sequences keep the invariants', () => {
  let seed = 42;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
  const names = ['a', 'b', 'c', 'd', 'e', '/p/x', '/p/y'];
  for (let run = 0; run < 200; run++) {
    const m = G.newModel();
    for (let step = 0; step < 40; step++) {
      const g = m.groups[rnd(m.groups.length)].id;
      const id = names[rnd(names.length)];
      switch (rnd(10)) {
        case 0: case 1: case 2: G.openTab(m, g, id); break;
        case 3: G.closeTab(m, g, id); break;
        case 4: G.splitGroup(m, g, 'h'); break;
        case 5: G.moveTab(m, g, m.groups[rnd(m.groups.length)].id, id, rnd(3) - 1); break;
        case 6: G.closeGroup(m, g); break;
        case 7: G.splitTabAt(m, g, id, m.groups[rnd(m.groups.length)].id, ['left', 'right', 'top', 'bottom'][rnd(4)]); break;
        case 8: G.rekey(m, id, names[rnd(names.length)]); break;
        case 9: G.closeUnder(m, '/p'); break;
      }
      invariants(m);
    }
  }
});

console.log(`splittest: ${n} groups passed`);
