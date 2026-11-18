// Pure-logic tests for web/groups.js (editor groups = nested split tree). Run: node tools/splittest.js
// Seed for the random sequences: SPLIT_SEED=<n> (default 42).
//
// Port table from the flat-model suite (22 tests at HEAD 537d6ea):
//   ported:   openTab/activate, closeTab, splitGroup, splitTabAt, dropEdges/zoneAt/zoneRect, moveTab, closeGroup,
//             removeGroup ratios, cycle/groupAt, holders, rekey, closeUnder, pruneMissing, resizeBoundary,
//             ratios helpers, insertIndex/dropTarget, session old format / v2 / hostile, random sequences
//   deleted:  toggleDir / clampOnShown (-> flipOrientation / clampToRect), capacity (-> fitsSplit / canSplitLeaf),
//             clampRatios (CSS min sizes + solveSizes), the 'axis' error cases (single axis no longer exists)
'use strict';
const assert = require('assert');
const G = require('../web/groups.js');

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≈ ${b}`);
const sum = (r) => r.reduce((a, b) => a + b, 0);
const ids = (m) => m.groups.map((g) => g.tabs.join(','));
const ALL = ['left', 'right', 'top', 'bottom'];

// tree spec: leaf = ['tab', ...]; branch = { dir, c: [...], r?: [...] }
const toDesc = (s) => (Array.isArray(s) ? { tabs: s.slice(), active: 0 } : { dir: s.dir, children: s.c.map(toDesc), ratios: s.r || G.equalRatios(s.c.length) });
function mkT(spec, activeGroup = 0) { return G.fromDesc({ tree: toDesc(spec), activeGroup }); }
function mk(spec) {   // flat: [[tabs], [tabs]] -> h branch (or single leaf)
  return mkT(spec.length === 1 ? spec[0] : { dir: 'h', c: spec });
}
// compact shape, e.g. h[g1,v[g2,g3]]
const shape = (n) => (G.isBranch(n) ? `${n.dir}[${n.children.map(shape).join(',')}]` : n.id);
const sh = (m) => shape(m.root);
const invariants = (m) => {
  assert.deepStrictEqual(G.validate(m), []);
  assert.ok(m.groups.length >= 1 && m.groups.length <= 4);
  for (const g of m.groups) {
    assert.strictEqual(new Set(g.tabs).size, g.tabs.length);
    assert.ok(g.active === null || g.tabs.includes(g.active));
  }
};
const clone = (m) => JSON.parse(JSON.stringify(m));

/* ===================================================== tree core */

t('newModel / validate / each invariant is detected', () => {
  const m = G.newModel();
  assert.deepStrictEqual(G.validate(m), []);
  assert.strictEqual(sh(m), 'g1');
  const ok = () => mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });
  assert.deepStrictEqual(G.validate(ok()), []);
  let b = ok(); b.root.children.pop(); b.root.ratios.pop(); b.root.ratios = [1];     // I2: one child
  assert.ok(G.validate(b).some((s) => s.startsWith('I2')));
  b = ok(); b.root.ratios = [0.5, 0.2];                                            // I2: sum
  assert.ok(G.validate(b).some((s) => s.startsWith('I2')));
  b = ok(); b.root.ratios = [1.5, -0.5];                                           // I2: negative
  assert.ok(G.validate(b).some((s) => s.startsWith('I2')));
  b = ok(); b.root.children[1].dir = 'h';                                          // I3
  assert.ok(G.validate(b).some((s) => s.startsWith('I3')));
  b = ok(); b.activeGroup = 'zz';                                                  // I4
  assert.ok(G.validate(b).some((s) => s.startsWith('I4')));
  b = ok(); b.groups[0].tabs = ['x', 'x'];                                         // I5
  assert.ok(G.validate(b).some((s) => s.startsWith('I5')));
  b = ok(); b.groups.pop();                                                        // I1: derived list stale
  assert.ok(G.validate(b).some((s) => s.startsWith('I1')));
  b = ok(); b.groups[1].id = 'g1';                                                 // I1: duplicate ids
  assert.ok(G.validate(b).some((s) => s.startsWith('I1')));
  const five = mkT({ dir: 'h', c: [['a'], ['b'], ['c'], ['d']] });
  five.root.children.push({ id: 'g9', tabs: ['e'], active: 'e' }); five.root.ratios = G.equalRatios(5); G.reindex(five);
  assert.ok(G.validate(five).some((s) => s.startsWith('I1')));
});

t('normalize: collapse, merge same direction (ratios multiply), idempotent', () => {
  const A = (id) => ({ id, tabs: [id], active: id });
  // single-child branch collapses
  let r = G.normalize({ dir: 'h', children: [A('a')], ratios: [1] });
  assert.strictEqual(r.id, 'a');
  // nested same direction merges, ratios multiplied
  r = G.normalize({ dir: 'h', children: [A('a'), { dir: 'h', children: [A('b'), A('c')], ratios: [0.25, 0.75] }], ratios: [0.4, 0.6] });
  assert.strictEqual(shape(r), 'h[a,b,c]');
  near(r.ratios[0], 0.4); near(r.ratios[1], 0.15); near(r.ratios[2], 0.45);
  // single-child chain hoists and merges
  r = G.normalize({ dir: 'h', children: [A('a'), { dir: 'v', children: [{ dir: 'h', children: [A('b'), A('c')], ratios: [0.5, 0.5] }], ratios: [1] }], ratios: [0.5, 0.5] });
  assert.strictEqual(shape(r), 'h[a,b,c]');
  // invalid ratios -> equal; empty branch dropped
  r = G.normalize({ dir: 'v', children: [A('a'), { dir: 'h', children: [], ratios: [] }, A('b')], ratios: [NaN, 1, 1] });
  assert.strictEqual(shape(r), 'v[a,b]');
  assert.deepStrictEqual(r.ratios, [0.5, 0.5]);
  assert.strictEqual(G.normalize({ dir: 'h', children: [], ratios: [] }), null);
  const again = JSON.stringify(G.normalize(r));
  assert.strictEqual(again, JSON.stringify(r));
});

t('leaves / parentOf / containsGroup / gi', () => {
  const m = mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });
  assert.deepStrictEqual(G.leaves(m.root).map((l) => l.id), ['g1', 'g2', 'g3']);
  const p = G.parentOf(m, m.groups[2]);
  assert.strictEqual(p.index, 1); assert.strictEqual(p.parent.dir, 'v');
  assert.strictEqual(G.parentOf(m, m.root), null);
  assert.ok(G.containsGroup(m.root.children[1], 'g3'));
  assert.ok(!G.containsGroup(m.root.children[1], 'g1'));
  assert.strictEqual(G.gi(m, 'g3'), 2);
});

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

/* ================================================== geometry */

t('minSize / fitsSplit boundaries (483/484, 323/324)', () => {
  assert.deepStrictEqual(G.minSize(G.newModel().root), { w: 240, h: 160 });
  const m = mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });
  assert.deepStrictEqual(G.minSize(m.root), { w: 240 + 4 + 240, h: 160 + 4 + 160 });
  assert.deepStrictEqual(G.minSize(m.root.children[1]), { w: 240, h: 324 });
  assert.ok(!G.fitsSplit(483, 'h')); assert.ok(G.fitsSplit(484, 'h'));
  assert.ok(!G.fitsSplit(323, 'v')); assert.ok(G.fitsSplit(324, 'v'));
});

t('canSplitLeaf', () => {
  const m = mk([['a']]);
  assert.strictEqual(G.canSplitLeaf(m, 'g1', 'h', { w: 484, h: 500 }), null);
  assert.strictEqual(G.canSplitLeaf(m, 'g1', 'h', { w: 483, h: 500 }), 'room');
  assert.strictEqual(G.canSplitLeaf(m, 'g1', 'v', { w: 100, h: 324 }), null);
  assert.strictEqual(G.canSplitLeaf(m, 'g1', 'v', { w: 900, h: 323 }), 'room');
  assert.strictEqual(G.canSplitLeaf(m, 'g1', 'v', null), null);
  assert.strictEqual(G.canSplitLeaf(m, 'g1', 'v', { w: 0, h: 0 }), null);
  assert.strictEqual(G.canSplitLeaf(m, 'zz', 'v', null), 'missing');
  assert.strictEqual(G.canSplitLeaf(mk([['a'], ['b'], ['c'], ['d']]), 'g1', 'h', { w: 5000, h: 5000 }), 'max');
});

t('solveSizes: ratios, freeze at min, mins exceed space', () => {
  assert.deepStrictEqual(G.solveSizes(1004, [0.5, 0.5], [240, 240]), [500, 500]);
  const s = G.solveSizes(804, [0.9, 0.1], [240, 240]);          // second would be 80 -> frozen at 240
  near(s[1], 240); near(s[0], 560);
  assert.deepStrictEqual(G.solveSizes(300, [0.5, 0.5], [240, 240]), [240, 240]);
  const three = G.solveSizes(1008, [0.1, 0.1, 0.8], [240, 240, 240]);
  near(sum(three) + 8, 1008); assert.ok(three.every((x) => x >= 240 - 1e-9));
});

t('layout tiles the area minus resizers', () => {
  const m = mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });
  const L = G.layout(m, 1000, 600);
  assert.deepStrictEqual(L.get('g1'), { left: 0, top: 0, right: 498, bottom: 600 });
  assert.deepStrictEqual(L.get('g2'), { left: 502, top: 0, right: 1000, bottom: 298 });
  assert.deepStrictEqual(L.get('g3'), { left: 502, top: 302, right: 1000, bottom: 600 });
  assert.ok(G.fits(m, 484, 324)); assert.ok(!G.fits(m, 483, 324)); assert.ok(!G.fits(m, 484, 323));
});

t('neighbor: 2x2 grid, T-shape, ties, no wraparound, zero rect', () => {
  const grid = mkT({ dir: 'v', c: [{ dir: 'h', c: [['a'], ['b']] }, { dir: 'h', c: [['c'], ['d']] }] });
  const L = G.layout(grid, 1000, 700);
  assert.strictEqual(G.neighbor(grid, 'g1', 'right', L), 'g2');
  assert.strictEqual(G.neighbor(grid, 'g1', 'bottom', L), 'g3');
  assert.strictEqual(G.neighbor(grid, 'g4', 'left', L), 'g3');
  assert.strictEqual(G.neighbor(grid, 'g4', 'top', L), 'g2');
  assert.strictEqual(G.neighbor(grid, 'g1', 'left', L), null);
  assert.strictEqual(G.neighbor(grid, 'g1', 'top', L), null);
  assert.strictEqual(G.neighbor(grid, 'g2', 'right', L), null);
  const T = mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });
  const R = G.layout(T, 1000, 600);
  assert.strictEqual(G.neighbor(T, 'g1', 'right', R), 'g2');        // equal overlap -> lower DFS index (B)
  assert.strictEqual(G.neighbor(T, 'g3', 'left', R), 'g1');
  assert.strictEqual(G.neighbor(T, 'g2', 'bottom', R), 'g3');
  assert.strictEqual(G.neighbor(T, 'g3', 'top', R), 'g2');
  assert.strictEqual(G.neighbor(T, 'g3', 'right', R), null);
  T.root.children[1].ratios = [0.2, 0.8];                           // C is taller: larger overlap wins
  assert.strictEqual(G.neighbor(T, 'g1', 'right', G.layout(T, 1000, 600)), 'g3');
  const Z = G.layout(T, 1000, 600); Z.set('g2', { left: 0, top: 0, right: 0, bottom: 0 });
  assert.strictEqual(G.neighbor(T, 'g1', 'right', Z), 'g3');         // collapsed (zero) rects skipped
  assert.strictEqual(G.neighbor(T, 'g2', 'bottom', Z), null);
  assert.strictEqual(G.neighbor(T, 'nope', 'right', R), null);
});

t('resizeBoundary: clamp, sum kept, only two change, per-child mins', () => {
  assert.deepStrictEqual(G.resizeBoundary([400, 400, 400], 0, 100, 240), [500, 300, 400]);
  assert.deepStrictEqual(G.resizeBoundary([400, 400, 400], 0, 500, 240), [560, 240, 400]);
  assert.deepStrictEqual(G.resizeBoundary([400, 400, 400], 1, -500, 240), [400, 240, 560]);
  assert.deepStrictEqual(G.resizeBoundary([300, 300], 0, 50, 240), [350, 250]);
  assert.deepStrictEqual(G.resizeBoundary([200, 200], 0, 50, 240), [200, 200]);
  assert.deepStrictEqual(G.resizeBoundary([400, 400], 5, 10, 240), [400, 400]);
  assert.deepStrictEqual(G.resizeBoundary([400, 400], 0, NaN, 240), [400, 400]);
  assert.deepStrictEqual(G.resizeBoundary([400, 400], 0, -300, [244, 484]), [244, 556]);   // nested child needs 484
  assert.deepStrictEqual(G.resizeBoundary([400, 600], 0, 300, [240, 484]), [516, 484]);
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

t('ratios helpers / setBranchRatios / equalize', () => {
  assert.deepStrictEqual(G.equalRatios(2), [0.5, 0.5]);
  assert.strictEqual(G.normalizeRatios([1, NaN]), null);
  assert.strictEqual(G.normalizeRatios([0, 1]), null);
  assert.strictEqual(G.normalizeRatios([]), null);
  near(sum(G.normalizeRatios([2, 6])), 1);
  near(G.ratiosFromPx([300, 100])[0], 0.75);
  assert.deepStrictEqual(G.ratiosFromPx([0, 0]), [0.5, 0.5]);
  const m = mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']], r: [0.2, 0.8] }], r: [0.3, 0.7] });
  G.setBranchRatios(m.root, [1, 3]);
  near(m.root.ratios[0], 0.25);
  G.setBranchRatios(m.root, [NaN, 1]);
  assert.deepStrictEqual(m.root.ratios, [0.5, 0.5]);
  m.root.ratios = [0.3, 0.7];
  G.equalize(m, m.root.children[1]);                                 // only that branch
  assert.deepStrictEqual(m.root.children[1].ratios, [0.5, 0.5]);
  assert.deepStrictEqual(m.root.ratios, [0.3, 0.7]);
  G.equalizeAll(m);
  assert.deepStrictEqual(m.root.ratios, [0.5, 0.5]);
  invariants(m);
});

/* =================================================== mutators */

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
  assert.deepStrictEqual(G.closeTab(m2, 'g2', 'b'), { collapsed: true, newActiveGroup: 'g1' });
  assert.strictEqual(sh(m2), 'g1');
  const m3 = mk([['a'], ['b']]);
  m3.activeGroup = 'g2';
  assert.deepStrictEqual(G.closeTab(m3, 'g1', 'a'), { collapsed: true, newActiveGroup: null });
  assert.strictEqual(m3.activeGroup, 'g2');
  invariants(m2); invariants(m3);
});

t('splitGroup: flatten same direction, wrap on a different one', () => {
  const m = mk([['a', 'b']]);
  m.groups[0].active = 'b';
  const r = G.splitGroup(m, 'g1', 'h');
  assert.strictEqual(r.gid, 'g2');
  assert.deepStrictEqual(ids(m), ['a,b', 'b']);
  assert.strictEqual(m.activeGroup, 'g2');
  assert.strictEqual(sh(m), 'h[g1,g2]');
  near(m.root.ratios[0], 0.5);
  G.splitGroup(m, 'g2', 'h');                                      // AC1 flatten: three in one h branch
  assert.strictEqual(sh(m), 'h[g1,g2,g3]');
  near(m.root.ratios[1], 0.25); near(m.root.ratios[2], 0.25);
  const w = mk([['a'], ['b']]);
  assert.strictEqual(G.splitGroup(w, 'g2', 'v').gid, 'g3');        // AC1 wrap: different direction
  assert.strictEqual(sh(w), 'h[g1,v[g2,g3]]');
  invariants(m); invariants(w);
  G.splitGroup(w, 'g3', 'h');                                      // inside the v branch: wraps again
  assert.strictEqual(sh(w), 'h[g1,v[g2,h[g3,g4]]]');
  assert.strictEqual(G.splitGroup(w, 'g4', 'h').error, 'max');
  assert.strictEqual(G.splitGroup(G.newModel(), 'g1', 'h').error, 'empty');
  assert.strictEqual(G.splitGroup(mk([['a']]), 'zz', 'h').error, 'missing');
  const one = mk([['a']]);
  G.splitGroup(one, 'g1', 'v');
  assert.strictEqual(sh(one), 'v[g1,g2]');
  invariants(w); invariants(one);
});

t('splitTabAt: single leaf, every edge', () => {
  for (const [edge, want, order] of [['left', 'h[g2,g1]', ['b', 'a']], ['right', 'h[g1,g2]', ['a', 'b']],
    ['top', 'v[g2,g1]', ['b', 'a']], ['bottom', 'v[g1,g2]', ['a', 'b']]]) {
    const m = mk([['a', 'b']]);
    const r = G.splitTabAt(m, 'g1', 'b', 'g1', edge);
    assert.strictEqual(sh(m), want, edge);
    assert.deepStrictEqual(ids(m), edge === 'left' || edge === 'top' ? ['b', 'a'] : order);
    assert.strictEqual(m.activeGroup, r.gid);
    invariants(m);
  }
  assert.strictEqual(G.splitTabAt(mk([['a']]), 'g1', 'a', 'g1', 'right').error, 'single');
  assert.strictEqual(G.splitTabAt(mk([['a', 'b']]), 'g1', 'zz', 'g1', 'right').error, 'missing');
  assert.strictEqual(G.splitTabAt(mk([['a', 'b']]), 'g1', 'a', 'g1', 'middle').error, 'missing');
  const bad = mk([['a']]);
  const before = JSON.stringify(bad);
  G.splitTabAt(bad, 'g1', 'a', 'g1', 'right');
  assert.strictEqual(JSON.stringify(bad), before);                 // error leaves the model untouched
});

t('splitTabAt: sole tab as sibling of the target on each edge, source collapses', () => {
  for (const edge of ALL) {
    const m = mk([['a'], ['b']]);
    G.splitTabAt(m, 'g1', 'a', 'g2', edge);                        // g1 disappears, new group next to g2
    const want = { left: 'h[g3,g2]', right: 'h[g2,g3]', top: 'v[g3,g2]', bottom: 'v[g2,g3]' }[edge];
    assert.strictEqual(sh(m), want, edge);
    invariants(m);
  }
  const mid = mk([['a'], ['b'], ['c']]);                           // middle sole tab onto the last group's right
  G.splitTabAt(mid, 'g2', 'b', 'g3', 'right');
  assert.deepStrictEqual(ids(mid), ['a', 'c', 'b']);
  assert.strictEqual(sh(mid), 'h[g1,g3,g4]');
  invariants(mid);
  const full = mk([['a', 'x'], ['b'], ['c'], ['d']]);
  assert.strictEqual(G.splitTabAt(full, 'g1', 'x', 'g2', 'right').error, 'max');
  const full2 = mk([['a'], ['b'], ['c'], ['d']]);                  // collapse frees a slot
  assert.ok(G.splitTabAt(full2, 'g1', 'a', 'g4', 'right').gid);
  assert.strictEqual(full2.groups.length, 4);
  invariants(full2);
});

t('splitTabAt: THE USER CASE — two side-by-side groups, drag to bottom/top of the left group', () => {
  const m = mk([['a', 'x'], ['b']]);                               // g1 left (2 tabs), g2 right
  const r = G.splitTabAt(m, 'g1', 'x', 'g1', 'bottom');
  assert.strictEqual(sh(m), `h[v[g1,${r.gid}],g2]`);              // left column splits, right group untouched
  assert.deepStrictEqual(ids(m), ['a', 'x', 'b']);
  assert.deepStrictEqual(m.groups[2].tabs, ['b']);
  invariants(m);
  const m2 = mk([['a'], ['b', 'y']]);                              // drag y to the top of the RIGHT group's... own
  const r2 = G.splitTabAt(m2, 'g2', 'y', 'g2', 'top');
  assert.strictEqual(sh(m2), `h[g1,v[${r2.gid},g2]]`);
  invariants(m2);
  const m3 = mk([['a'], ['b', 'y']]);                              // from the right onto the left group's bottom
  const r3 = G.splitTabAt(m3, 'g2', 'y', 'g1', 'bottom');
  assert.strictEqual(sh(m3), `h[v[g1,${r3.gid}],g2]`);
  invariants(m3);
});

t('splitTabAt: source collapse hoists / flattens in every arrangement', () => {
  // h[A, v[B,C]]: drag C (sole) onto A's right -> v collapses to B, C joins the h row
  const m = mkT({ dir: 'h', c: [['a', 'x'], { dir: 'v', c: [['b'], ['c']] }] });
  G.splitTabAt(m, 'g3', 'c', 'g1', 'right');
  assert.strictEqual(sh(m), 'h[g1,g4,g2]');
  invariants(m);
  const m2 = mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });
  G.splitTabAt(m2, 'g1', 'a', 'g3', 'bottom');                    // A sole -> below C: A vanishes, v[B, v[C,N]] flattens
  assert.strictEqual(sh(m2), 'v[g2,g3,g4]');
  invariants(m2);
});

t('removeGroup / close in every order on h[A, v[B,C]]', () => {
  const mk3 = () => mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });
  const orders = [['g1', 'g2', 'g3'], ['g1', 'g3', 'g2'], ['g2', 'g1', 'g3'], ['g2', 'g3', 'g1'], ['g3', 'g1', 'g2'], ['g3', 'g2', 'g1']];
  for (const ord of orders) {
    const m = mk3();
    for (const gid of ord.slice(0, 2)) { assert.ok(G.removeGroup(m, gid).removedGid); invariants(m); }
    assert.strictEqual(m.groups.length, 1, ord.join());
    assert.strictEqual(sh(m), ord[2]);
    assert.strictEqual(G.removeGroup(m, ord[2]).removedGid, null);
  }
  const m = mk3();
  G.removeGroup(m, 'g2');                                          // B closes: C hoists, h[A,C]
  assert.strictEqual(sh(m), 'h[g1,g3]');
  const m2 = mk3(); m2.activeGroup = 'g1';
  const r = G.removeGroup(m2, 'g1');                               // A (first child) closes: ratio to the next sibling
  assert.strictEqual(sh(m2), 'v[g2,g3]');
  assert.strictEqual(r.target, 'g2');
  assert.strictEqual(m2.activeGroup, 'g2');
  const m3 = mk3(); m3.activeGroup = 'g3';
  assert.strictEqual(G.removeGroup(m3, 'g3').target, 'g2');
});

t('removeGroup gives the ratio to the previous sibling (next for the first), nested hoist multiplies', () => {
  const m = mk([['a'], ['b'], ['c']]);
  m.root.ratios = [0.2, 0.3, 0.5];
  G.removeGroup(m, 'g2');
  near(m.root.ratios[0], 0.5); near(m.root.ratios[1], 0.5);
  const m2 = mk([['a'], ['b'], ['c']]);
  m2.root.ratios = [0.2, 0.3, 0.5];
  G.removeGroup(m2, 'g1');
  near(m2.root.ratios[0], 0.5);
  const m3 = mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], { dir: 'h', c: [['c'], ['d']], r: [0.25, 0.75] }], r: [0.5, 0.5] }], r: [0.4, 0.6] });
  G.removeGroup(m3, 'g2');                                         // v[B, h[C,D]] -> h[C,D] spliced into the root h
  assert.strictEqual(sh(m3), 'h[g1,g3,g4]');
  near(m3.root.ratios[0], 0.4); near(m3.root.ratios[1], 0.15); near(m3.root.ratios[2], 0.45);
  invariants(m3);
});

t('moveTab: dedupe, reorder, collapse', () => {
  const m = mk([['a', 'b'], ['c']]);
  assert.deepStrictEqual(G.moveTab(m, 'g1', 'g2', 'b'), { collapsedFrom: false, merged: false });
  assert.deepStrictEqual(ids(m), ['a', 'c,b']);
  assert.strictEqual(m.activeGroup, 'g2');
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
  const nest = mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });   // sole tab moves, nested branch hoists
  G.moveTab(nest, 'g3', 'g1', 'c');
  assert.strictEqual(sh(nest), 'h[g1,g2]');
  invariants(m); invariants(dup); invariants(col); invariants(re); invariants(nest);
});

t('closeGroup merges into the neighbour, no duplicates', () => {
  const m = mk([['a', 'b'], ['b', 'c'], ['d']]);
  m.activeGroup = 'g2';
  const r = G.closeGroup(m, 'g2');
  assert.deepStrictEqual(ids(m), ['a,b,c', 'd']);
  assert.strictEqual(r.newActiveGroup, 'g1');
  const first = mk([['a'], ['b']]);
  G.closeGroup(first, 'g1');
  assert.deepStrictEqual(ids(first), ['b,a']);
  assert.strictEqual(G.closeGroup(mk([['a']]), 'g1').error, 'last');
  const nest = mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });
  assert.strictEqual(G.closeGroup(nest, 'g3').target, 'g2');
  assert.deepStrictEqual(ids(nest), ['a', 'b,c']);
  invariants(m); invariants(first); invariants(nest);
});

t('cycle / groupAt follow depth-first order', () => {
  const m = mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });
  assert.strictEqual(G.cycleGroup(m, 1), 'g2');
  m.activeGroup = 'g3';
  assert.strictEqual(G.cycleGroup(m, 1), 'g1');
  assert.strictEqual(G.cycleGroup(m, -1), 'g2');
  assert.strictEqual(G.groupAt(m, 3), 'g3');
  assert.strictEqual(G.groupAt(m, 4), null);
  assert.strictEqual(G.groupAt(m, 0), null);
  assert.strictEqual(G.groupAt(m, 1.5), null);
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
  const nest = mkT({ dir: 'h', c: [['/p/a'], { dir: 'v', c: [['/q/b'], ['/p/c']] }] });
  G.closeUnder(nest, '/p');
  assert.strictEqual(sh(nest), 'g2');                              // everything collapses into the survivor
  invariants(m); invariants(all); invariants(nest);
});

t('pruneMissing keeps ratios', () => {
  const m = mk([['a', 'b', 'c'], ['x']]);
  m.groups[0].active = 'b';
  assert.deepStrictEqual(G.pruneMissing(m, new Set(['a', 'c'])), { changed: true });
  assert.strictEqual(m.groups[0].active, 'c');
  assert.strictEqual(m.groups.length, 1);
  const l = mk([['a', 'b']]);
  l.groups[0].active = 'b';
  G.pruneMissing(l, new Set(['a']));
  assert.strictEqual(l.groups[0].active, 'a');
  const none = mk([['a'], ['b']]);
  G.pruneMissing(none, new Set());
  assert.strictEqual(none.groups.length, 1);
  assert.strictEqual(none.groups[0].active, null);
  const r = mkT({ dir: 'h', c: [['a'], ['b'], ['c']], r: [0.5, 0.3, 0.2] });
  G.pruneMissing(r, new Set(['a', 'c']));                          // b gone: its share goes to the previous sibling
  near(r.root.ratios[0], 0.8); near(r.root.ratios[1], 0.2);
  invariants(m); invariants(none); invariants(r);
});

t('flipOrientation: D9 examples, single, room, model untouched on error', () => {
  const two = mk([['a'], ['b']]);
  assert.deepStrictEqual(G.flipOrientation(two, 'g1', null), { changed: true });
  assert.strictEqual(sh(two), 'v[g1,g2]');
  G.flipOrientation(two, 'g1', null);
  assert.strictEqual(sh(two), 'h[g1,g2]');
  const mkTee = () => mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });
  const b = mkTee();
  G.flipOrientation(b, 'g2', null);                                // B active: v[B,C] -> h[B,C] merges into the root
  assert.strictEqual(sh(b), 'h[g1,g2,g3]');
  near(sum(b.root.ratios), 1);
  const a = mkTee();
  G.flipOrientation(a, 'g1', null);                                // A active: everything transposes
  assert.strictEqual(sh(a), 'v[g1,h[g2,g3]]');
  assert.deepStrictEqual(G.flipOrientation(mk([['a']]), 'g1', null), { error: 'single' });
  const ok484 = mkTee();
  assert.deepStrictEqual(G.flipOrientation(ok484, 'g1', { w: 484, h: 324 }), { changed: true });   // v[A,h[B,C]] needs exactly 484 x 324
  assert.deepStrictEqual(G.flipOrientation(mkTee(), 'g1', { w: 483, h: 324 }), { error: 'room' });
  const tiny = mkTee();
  assert.deepStrictEqual(G.flipOrientation(tiny, 'g1', { w: 300, h: 330 }), { error: 'room' });
  assert.strictEqual(JSON.stringify(tiny), JSON.stringify(mkTee()));
  assert.deepStrictEqual(G.flipOrientation(mkTee(), 'g1', { w: 0, h: 0 }), { changed: true });   // unknown size: no check
  assert.deepStrictEqual(G.flipOrientation(mkTee(), 'zz', null), { error: 'missing' });
  invariants(a); invariants(b); invariants(two);
});

t('clampToRect', () => {
  const m = mk([['a'], ['b'], ['c'], ['d']]);
  assert.deepStrictEqual(G.clampToRect(m, 0, 500), { merged: false });          // hidden: no-op
  assert.deepStrictEqual(G.clampToRect(m, NaN, 500), { merged: false });
  assert.strictEqual(m.groups.length, 4);
  assert.deepStrictEqual(G.clampToRect(m, 500, 400), { merged: true });         // 500 px fits 2 x 240
  assert.strictEqual(m.groups.length, 2);
  assert.deepStrictEqual(ids(m), ['a', 'b,c,d']);
  invariants(m);
  assert.deepStrictEqual(G.clampToRect(m, 3000, 3000), { merged: false });
  const tee = mkT({ dir: 'h', c: [['a'], { dir: 'v', c: [['b'], ['c']] }] });
  assert.deepStrictEqual(G.clampToRect(tee, 900, 300), { merged: true });       // 324 tall needed for the v pair
  invariants(tee);
  assert.ok(G.fits(tee, 900, 300));
});

/* ============================================= drop zones */

t('dropEdges: user case, caps, sole tab rules, canSplit', () => {
  // old single-axis code returned only ['left','right'] for two side-by-side groups; the tree offers every edge that fits
  assert.deepStrictEqual(G.dropEdges({ n: 2, fromTabs: 2, isSource: false, leafW: 600, leafH: 500 }), ALL);
  assert.deepStrictEqual(G.dropEdges({ n: 2, fromTabs: 2, isSource: true, leafW: 600, leafH: 500 }), ALL);
  assert.deepStrictEqual(G.dropEdges({ n: 1, fromTabs: 1, isSource: true, leafW: 900, leafH: 600 }), []);
  assert.deepStrictEqual(G.dropEdges({ n: 4, fromTabs: 1, isSource: false, leafW: 600, leafH: 500 }), ALL);   // collapse frees a slot
  assert.deepStrictEqual(G.dropEdges({ n: 4, fromTabs: 2, isSource: false, leafW: 600, leafH: 500 }), []);
  assert.deepStrictEqual(G.dropEdges({ n: 3, fromTabs: 2, isSource: false, leafW: 483, leafH: 500 }), ['top', 'bottom']);
  assert.deepStrictEqual(G.dropEdges({ n: 3, fromTabs: 2, isSource: false, leafW: 484, leafH: 323 }), ['left', 'right']);
  assert.deepStrictEqual(G.dropEdges({ n: 1, fromTabs: 2, isSource: true, leafW: 100, leafH: 100 }), []);
  assert.deepStrictEqual(G.dropEdges({ n: 1, fromTabs: 2, isSource: true, leafW: 900, leafH: 600, canSplit: false }), []);
  assert.deepStrictEqual(G.dropEdges({ n: 2, fromTabs: 2, isSource: false }), ALL);                           // unknown size
  assert.strictEqual(G.splitDenyReason({ n: 4, fromTabs: 2, isSource: false }), 'max');
  assert.strictEqual(G.splitDenyReason({ n: 4, fromTabs: 1, isSource: false }), null);
  assert.strictEqual(G.splitDenyReason({ n: 1, fromTabs: 1, isSource: true }), 'self');
  assert.strictEqual(G.splitDenyReason({ n: 2, fromTabs: 3, isSource: true }), null);
});

t('zoneAt / deniedAt / zoneRect', () => {
  const r = { left: 0, top: 0, right: 1000, bottom: 500 };
  assert.strictEqual(G.zoneAt(r, { x: 500, y: 250 }, ALL), 'center');
  assert.strictEqual(G.zoneAt(r, { x: 100, y: 250 }, ALL), 'left');
  assert.strictEqual(G.zoneAt(r, { x: 900, y: 250 }, ALL), 'right');
  assert.strictEqual(G.zoneAt(r, { x: 500, y: 40 }, ALL), 'top');
  assert.strictEqual(G.zoneAt(r, { x: 500, y: 460 }, ALL), 'bottom');
  assert.strictEqual(G.zoneAt(r, { x: 20, y: 60 }, ALL), 'left');
  assert.strictEqual(G.zoneAt(r, { x: 500, y: 40 }, ['left', 'right']), 'center');
  assert.strictEqual(G.zoneAt(r, { x: 100, y: 250 }, []), 'center');
  assert.strictEqual(G.zoneAt(r, { x: 1000, y: 250 }, ALL), null);
  assert.strictEqual(G.deniedAt(r, { x: 500, y: 40 }, ['top', 'bottom']), 'top');
  assert.strictEqual(G.deniedAt(r, { x: 500, y: 250 }, ['top', 'bottom']), null);
  assert.deepStrictEqual(G.zoneRect(r, 'left'), { left: 0, top: 0, right: 500, bottom: 500 });
  assert.deepStrictEqual(G.zoneRect(r, 'bottom'), { left: 0, top: 250, right: 1000, bottom: 500 });
  assert.deepStrictEqual(G.zoneRect(r, 'center'), r);
  assert.strictEqual(G.ZONE_FRAC, 0.3);
});

t('insertIndex / dropTarget (mixed layout, denied band)', () => {
  assert.strictEqual(G.insertIndex([50, 150, 250], 10), 0);
  assert.strictEqual(G.insertIndex([50, 150, 250], 200), 2);
  assert.strictEqual(G.insertIndex([50, 150, 250], 999), 3);
  assert.strictEqual(G.insertIndex([], 5), 0);
  const ctx = {
    tabbars: [{ gid: 'g1', rect: { left: 0, top: 0, right: 500, bottom: 35 }, mids: [40, 120] },
              { gid: 'g2', rect: { left: 500, top: 0, right: 1000, bottom: 35 }, mids: [540] }],
    bodies: [{ gid: 'g1', rect: { left: 0, top: 35, right: 500, bottom: 635 }, edges: ALL },
             { gid: 'g2', rect: { left: 500, top: 35, right: 1000, bottom: 635 }, edges: ALL }],
    fromGid: 'g1',
  };
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 100, y: 10 }), { kind: 'tab', gid: 'g1', index: 1 });
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 990, y: 10 }), { kind: 'tab', gid: 'g2', index: 1 });
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 990, y: 300 }), { kind: 'split', gid: 'g2', edge: 'right' });
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 520, y: 300 }), { kind: 'split', gid: 'g2', edge: 'left' });
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 750, y: 300 }), { kind: 'body', gid: 'g2' });
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 750, y: 60 }), { kind: 'split', gid: 'g2', edge: 'top' });
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 750, y: 620 }), { kind: 'split', gid: 'g2', edge: 'bottom' });   // USER CASE zone
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 250, y: 620 }), { kind: 'split', gid: 'g1', edge: 'bottom' });
  assert.strictEqual(G.dropTarget(ctx, { x: 250, y: 300 }), null);                                              // own body center
  ctx.bodies[1].edges = [];
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 990, y: 300 }), { kind: 'body', gid: 'g2' });
  ctx.bodies[1].edges = ['left', 'right']; ctx.bodies[1].denied = ['top', 'bottom'];
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 750, y: 60 }), { kind: 'body', gid: 'g2', denied: 'top' });
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 750, y: 300 }), { kind: 'body', gid: 'g2' });
  assert.strictEqual(G.dropTarget(ctx, { x: 2000, y: 300 }), null);
  // the source group's own refused band reports the notice; its plain center stays a no-op
  ctx.bodies[0].edges = ['left', 'right']; ctx.bodies[0].denied = ['top', 'bottom'];
  assert.deepStrictEqual(G.dropTarget(ctx, { x: 250, y: 60 }), { kind: 'body', gid: 'g1', denied: 'top' });
  assert.strictEqual(G.dropTarget(ctx, { x: 250, y: 300 }), null);
});

/* ================================================== session */

t('session: v1 -> one group', () => {
  const d = G.fromSession({ version: 1, tabs: ['/a', '/b', '/c'], activeTab: 1 });
  assert.deepStrictEqual(d, { tree: { tabs: ['/a', '/b', '/c'], active: 1 }, activeGroup: 0 });
  assert.deepStrictEqual(G.fromSession({ tabs: ['/a'], activeTab: 9 }).tree, { tabs: ['/a'], active: 0 });
  assert.deepStrictEqual(G.fromSession({ tabs: [1, '', '/ok', '/ok'], activeTab: 2 }).tree, { tabs: ['/ok'], active: 0 });
  for (const bad of [null, 'x', {}, 5, [], undefined]) assert.deepStrictEqual(G.fromSession(bad).tree, { tabs: [], active: 0 });
});

t('session: v2 flat groups -> single branch (sample from the Rust test)', () => {
  const raw = { version: 2, tabs: ['/a'], activeTab: 0, groups: [{ tabs: ['/a'], active: 0 }, { tabs: ['/b', '/a'], active: 1 }], activeGroup: 1, ratios: [0.3, 0.7], dir: 'v' };
  const d = G.fromSession(raw);
  assert.strictEqual(d.tree.dir, 'v');
  near(d.tree.ratios[0], 0.3);
  assert.strictEqual(d.activeGroup, 1);
  const m = G.fromDesc(d);
  assert.strictEqual(sh(m), 'v[g1,g2]');
  assert.deepStrictEqual(ids(m), ['/a', '/b,/a']);
  assert.strictEqual(m.activeGroup, 'g2');
  assert.strictEqual(m.groups[1].active, '/a');
  invariants(m);
  const one = G.fromSession({ groups: [{ tabs: ['/a'], active: 0 }] });
  assert.deepStrictEqual(one.tree, { tabs: ['/a'], active: 0 });
});

const roundTrip = (m) => G.fromDesc(G.fromSession(JSON.parse(JSON.stringify(G.toSession(m)))));
t('session: v3 round trip for 5 trees', () => {
  const trees = [
    mk([['/a']]),
    mk([['/a', '/b'], ['/c']]),
    mkT({ dir: 'h', c: [['/a'], { dir: 'v', c: [['/b'], ['/c']], r: [0.3, 0.7] }], r: [0.4, 0.6] }, 2),
    mkT({ dir: 'v', c: [{ dir: 'h', c: [['/a'], ['/b']] }, { dir: 'h', c: [['/c'], ['/d']] }] }, 3),
    mkT({ dir: 'h', c: [{ dir: 'v', c: [['/a', '/b'], ['/c']], r: [0.6, 0.4] }, ['/d']] }, 1),
  ];
  for (const m of trees) {
    m.groups[0].active = m.groups[0].tabs[m.groups[0].tabs.length - 1];
    const s = G.toSession(m);
    assert.strictEqual(s.version, 3);
    const back = roundTrip(m);
    assert.deepStrictEqual(back.root, m.root);
    assert.strictEqual(back.activeGroup, m.activeGroup);
    invariants(back);
    // downgrade fields present for older builds
    assert.deepStrictEqual(s.groups.map((g) => g.tabs), m.groups.map((g) => g.tabs));
    const act = s.groups[G.gi(m, m.activeGroup)];
    assert.deepStrictEqual(s.tabs, act.tabs);
    assert.strictEqual(s.activeTab, act.active);
    assert.ok(s.dir === 'h' || s.dir === 'v');
    assert.strictEqual(s.ratios.length, s.groups.length);
    near(sum(s.ratios), 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s)), s);
  }
  const f = G.toSession(mk([['/a'], ['/b']]));
  assert.strictEqual(f.dir, 'h');
});

t('session: v3 limits, dropped leaves, corrupt tree', () => {
  // 6 leaves merge into 4
  const six = { version: 3, tree: { dir: 'h', children: ['/1', '/2', '/3', '/4', '/5', '/6'].map((p) => ({ tabs: [p], active: 0 })), ratios: [1, 1, 1, 1, 1, 1] }, activeGroup: 5 };
  let d = G.fromSession(six);
  let m = G.fromDesc(d);
  assert.strictEqual(m.groups.length, 4);
  assert.deepStrictEqual(m.groups[3].tabs, ['/4', '/5', '/6']);
  assert.strictEqual(m.activeGroup, 'g4');
  invariants(m);
  // a dropped (empty) leaf collapses; active index counts raw leaves
  d = G.fromSession({ tree: { dir: 'h', children: [{ tabs: [], active: 0 }, { tabs: ['/a'], active: 0 }, { tabs: ['/b'], active: 0 }], ratios: [0.2, 0.3, 0.5] }, activeGroup: 2 });
  m = G.fromDesc(d);
  assert.strictEqual(sh(m), 'h[g1,g2]');
  assert.deepStrictEqual(m.root.ratios, [0.5, 0.5]);
  assert.strictEqual(G.grp(m, m.activeGroup).tabs[0], '/b');
  // single child collapses
  d = G.fromSession({ tree: { dir: 'h', children: [{ tabs: ['/a'], active: 0 }] } });
  assert.deepStrictEqual(d.tree, { tabs: ['/a'], active: 0 });
  // same-direction nesting merges
  m = G.fromDesc(G.fromSession({ tree: { dir: 'h', children: [{ tabs: ['/a'] }, { dir: 'h', children: [{ tabs: ['/b'] }, { tabs: ['/c'] }] }] } }));
  assert.strictEqual(sh(m), 'h[g1,g2,g3]');
  // bad ratios / dir
  m = G.fromDesc(G.fromSession({ tree: { dir: 'v', children: [{ tabs: ['/a'] }, { tabs: ['/b'] }], ratios: [1, 'x'] } }));
  assert.deepStrictEqual(m.root.ratios, [0.5, 0.5]);
  // corrupt tree + valid flat groups keeps the flat groups
  d = G.fromSession({ version: 3, tree: { dir: 'zzz', children: [] }, tabs: ['/a'], groups: [{ tabs: ['/a'], active: 0 }, { tabs: ['/b'], active: 0 }], dir: 'h', ratios: [0.5, 0.5] });
  assert.strictEqual(sh(G.fromDesc(d)), 'h[g1,g2]');
  // corrupt tree without groups: one group, tabs in DFS order
  d = G.fromSession({ version: 3, tree: { dir: 'sideways', children: [{ tabs: ['/a', '/b'] }, { dir: 'h', children: [{ tabs: ['/c', '/a'] }] }] } });
  assert.deepStrictEqual(d.tree, { tabs: ['/a', '/b', '/c'], active: 0 });
  // depth / node limits are corrupt, but tabs survive
  let deep = { tabs: ['/deep'] };
  for (let i = 0; i < 12; i++) deep = { dir: i % 2 ? 'h' : 'v', children: [deep, { tabs: ['/x' + i] }] };
  d = G.fromSession({ tree: deep });
  assert.ok(G.descLeaves(d).length >= 1);
  assert.ok(G.descLeaves(d).some((l) => l.tabs.includes('/deep')));
  // a tree that is not an object
  for (const bad of [5, 'x', [], [{ tabs: ['/a'] }], true]) assert.ok(G.fromSession({ tree: bad, tabs: ['/z'], activeTab: 0 }).tree.tabs.includes('/z'));
  // valid v1 tabs behind a null tree
  assert.deepStrictEqual(G.fromSession({ tree: null, tabs: ['/z'], activeTab: 0 }).tree, { tabs: ['/z'], active: 0 });
});

t('session: hostile input never throws and always validates', () => {
  const hostile = [
    null, undefined, 0, '', 'tree', [], [1, 2], { tree: null }, { tree: {} }, { tree: { children: 'x' } }, { tree: { children: [null, 3, 'x'] } },
    { tree: { dir: 'h', children: [null] } }, { tree: { dir: 'h', children: [{}, {}] } }, { tree: { tabs: 5 } }, { tree: { tabs: [null, 1, {}] } },
    { tree: { dir: 'v', children: [{ tabs: ['/a'] }, { tabs: ['/b'] }], ratios: 'x' }, activeGroup: 'q' },
    { groups: [null, 'x', { tabs: 'y' }, { tabs: ['/a'], active: -3 }], activeGroup: 99, dir: [], ratios: {} },
    { groups: [{ tabs: ['/a'] }], tabs: { length: 5 }, activeTab: 'z' },
    { tree: { tabs: ['/a'], active: 99 }, activeGroup: -1 },
    { tree: { dir: 'h', children: [{ tabs: ['/a'], active: 1.5 }, { tabs: ['/b'], active: NaN }], ratios: [NaN, 5] }, activeGroup: 1e9 },
  ];
  for (const h of hostile) {
    const d = G.fromSession(h);
    const m = G.fromDesc(d);
    assert.deepStrictEqual(G.validate(m), []);
    JSON.stringify(G.toSession(m));
  }
  assert.deepStrictEqual(G.validate(G.fromDesc(null)), []);
  assert.deepStrictEqual(G.validate(G.fromDesc({ tree: 7 })), []);
  assert.deepStrictEqual(G.validate(G.fromDesc({ tree: { dir: 'h', children: [] } })), []);
  // v2 specifics (ported)
  let d = G.fromSession({ groups: [{ tabs: [], active: 0 }, { tabs: ['/a', '/b'], active: 1 }], activeGroup: 1, ratios: [0.5, 0.5] });
  assert.deepStrictEqual(d, { tree: { tabs: ['/a', '/b'], active: 1 }, activeGroup: 0 });
  d = G.fromSession({ groups: [{ tabs: [5, '/a', '/b'], active: 2 }] });
  assert.deepStrictEqual(d.tree, { tabs: ['/a', '/b'], active: 1 });
  d = G.fromSession({ groups: ['1', '2', '3', '4', '5'].map((x) => ({ tabs: ['/' + x], active: 0 })), activeGroup: 4, ratios: [0.2, 0.2, 0.2, 0.2, 0.2] });
  assert.strictEqual(d.tree.children.length, 4);
  assert.deepStrictEqual(d.tree.children[3].tabs, ['/4', '/5']);
  assert.strictEqual(d.activeGroup, 3);
  assert.deepStrictEqual(d.tree.ratios, [0.25, 0.25, 0.25, 0.25]);
  for (const bad of [[null], [NaN, 1], ['x', 'y'], [0, 1], [1], [-1, 2], 'z']) {
    d = G.fromSession({ groups: [{ tabs: ['/a'], active: 0 }, { tabs: ['/b'], active: 0 }], ratios: bad });
    assert.deepStrictEqual(d.tree.ratios, [0.5, 0.5]);
  }
  d = G.fromSession({ groups: [{ tabs: ['/a'] }, { tabs: [] }, { tabs: ['/b'] }], ratios: [0.2, 0.3, 0.5] });
  assert.deepStrictEqual(d.tree.ratios, [0.5, 0.5]);
  d = G.fromSession({ groups: [{ tabs: [] }, 7], tabs: ['/x', '/y'], activeTab: 1 });
  assert.deepStrictEqual(d.tree, { tabs: ['/x', '/y'], active: 1 });
  const bm = mk([['/a'], ['/b']]);
  bm.root.ratios = [NaN, Infinity];
  bm.activeGroup = 'ghost';
  const s = JSON.parse(JSON.stringify(G.toSession(bm)));
  assert.strictEqual(s.activeGroup, 0);
  assert.ok(Number.isInteger(s.activeTab) && s.activeTab >= 0);
  assert.deepStrictEqual(s.ratios, [0.5, 0.5]);                    // non-finite ratios never reach the file
});

t('mapDescTabs / descLeaves', () => {
  const d = G.fromSession({ tree: { dir: 'h', children: [{ tabs: ['/a', '/b'] }, { dir: 'v', children: [{ tabs: ['/c'] }, { tabs: ['/a'] }] }] } });
  const mapped = G.mapDescTabs(d, (p) => '/r' + p);
  assert.deepStrictEqual(G.descLeaves(mapped).map((l) => l.tabs), [['/r/a', '/r/b'], ['/r/c'], ['/r/a']]);
  assert.deepStrictEqual(G.descLeaves(d).map((l) => l.tabs), [['/a', '/b'], ['/c'], ['/a']]);   // input untouched
  assert.strictEqual(mapped.activeGroup, d.activeGroup);
  assert.deepStrictEqual(G.descLeaves(null), []);
});

/* ================================================ property */

t('random op sequences keep the invariants (500 x 40, SPLIT_SEED)', () => {
  let seed = Number(process.env.SPLIT_SEED || 42) >>> 0;
  const rnd = (k) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % k; };
  const names = ['a', 'b', 'c', 'd', 'e', '/p/x', '/p/y'];
  const W = 1240, H = 700;
  for (let run = 0; run < 500; run++) {
    const m = G.newModel();
    for (let step = 0; step < 40; step++) {
      const rects = G.layout(m, W, H);
      const rect = (gid) => { const r = rects.get(gid); return { w: r.right - r.left, h: r.bottom - r.top }; };
      const g = m.groups[rnd(m.groups.length)].id;
      const id = names[rnd(names.length)];
      const other = m.groups[rnd(m.groups.length)].id;
      const before = G.allIds(m);
      switch (rnd(12)) {
        case 0: case 1: case 2: G.openTab(m, g, id); break;
        case 3: G.closeTab(m, g, id); break;
        case 4: { const dir = rnd(2) ? 'h' : 'v'; if (!G.canSplitLeaf(m, g, dir, rect(g))) G.splitGroup(m, g, dir); break; }
        case 5: G.moveTab(m, g, other, id, rnd(3) - 1); break;
        case 6: G.closeGroup(m, g); break;
        case 7: {
          const gr = G.grp(m, g);
          const edges = G.dropEdges({ n: m.groups.length, fromTabs: gr.tabs.length, isSource: g === other, leafW: rect(other).w, leafH: rect(other).h });
          const edge = ALL[rnd(4)];
          if (edges.includes(edge) && gr.tabs.length) G.splitTabAt(m, g, gr.tabs[rnd(gr.tabs.length)], other, edge);
          break;
        }
        case 8: G.rekey(m, id, names[rnd(names.length)]); break;
        case 9: G.closeUnder(m, '/p'); break;
        case 10: G.flipOrientation(m, g, { w: W, h: H }); break;
        case 11: G.pruneMissing(m, new Set(names.filter((_, i) => i !== rnd(7)))); break;
      }
      assert.deepStrictEqual(G.validate(m), [], `run ${run} step ${step}`);
      invariants(m);
      // geometry: gated ops keep every leaf at least 240 x 160
      assert.ok(G.fits(m, W, H), `run ${run} step ${step} minSize ${JSON.stringify(G.minSize(m.root))} ${sh(m)}`);
      for (const r of G.layout(m, W, H).values()) assert.ok(r.right - r.left >= 240 - 1e-6 && r.bottom - r.top >= 160 - 1e-6, `run ${run} step ${step} ${sh(m)}`);
      void before;
    }
  }
});

t('property: tab multiset is conserved except removals', () => {
  let seed = (Number(process.env.SPLIT_SEED || 42) + 1000) >>> 0;
  const rnd = (k) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % k; };
  for (let run = 0; run < 300; run++) {
    const m = mkT({ dir: 'h', c: [['a', 'b'], { dir: 'v', c: [['c', 'd'], ['e']] }] });
    const set = new Set(G.allIds(m));
    for (let step = 0; step < 30; step++) {
      const g = m.groups[rnd(m.groups.length)];
      const other = m.groups[rnd(m.groups.length)].id;
      const id = g.tabs[rnd(Math.max(1, g.tabs.length))];
      const op = rnd(5);
      if (op === 0 && id) G.moveTab(m, g.id, other, id, -1);
      else if (op === 1) G.closeGroup(m, g.id);
      else if (op === 2 && id) G.splitTabAt(m, g.id, id, other, ALL[rnd(4)]);
      else if (op === 3) G.flipOrientation(m, g.id, null);
      else if (op === 4) G.splitGroup(m, g.id, rnd(2) ? 'h' : 'v');
      assert.deepStrictEqual(G.validate(m), []);
      assert.deepStrictEqual(new Set(G.allIds(m)), set);           // nothing lost or invented
    }
  }
});

console.log(`splittest: ${n} groups passed`);
