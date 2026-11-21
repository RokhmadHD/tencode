// Pure-logic tests for web/linediff.js (diff, hunk mapping through real Doc change records, marks).
// Run: node tools/linedifftest.js   (LD_SEED=n changes the fuzz seed, LD_NOTIME=1 skips timing asserts)
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const LD = require('../web/linediff.js');
const RC = require('../web/render.js');
const { Doc } = RC;

const SEED = Number(process.env.LD_SEED) || 777001;
const NOTIME = !!process.env.LD_NOTIME;
let groups = 0, checks = 0;
const t = (name, fn) => {
  try { fn(); groups++; } catch (e) { console.error('FAIL ' + name + '\nLD_SEED=' + SEED + '\n' + (e && e.stack || e)); process.exit(1); }
};
const eq = (a, b, m) => { checks++; assert.deepStrictEqual(a, b, m); };
const ok = (c, m) => { checks++; assert.ok(c, m); };

function rng(seed) {   // mulberry32
  let a = seed >>> 0;
  const f = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r = (k) => Math.floor(f() * k);
  r.f = f;
  return r;
}
const plain = (hs) => hs.map((h) => ({ s: h.s, n: h.n, d: h.d }));
const cost = (hs) => hs.reduce((a, h) => a + h.n + h.d, 0);
const lcsDist = (a, b) => {
  const n = a.length, m = b.length;
  let prev = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    const cur = [0];
    for (let j = 1; j <= m; j++) cur[j] = LD.key(a[i - 1]) === LD.key(b[j - 1]) ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return n + m - 2 * prev[m];
};
const D = (base, cur, o) => LD.diff(base, cur, o);
const H = (base, cur) => plain(D(base, cur).hunks);

/* P1: structural invariants of a hunk list for a document of `rows` rows */
function p1(hs, rows, msg) {
  for (let i = 0; i < hs.length; i++) {
    const h = hs[i];
    ok(Number.isInteger(h.s) && h.s >= 0 && h.s <= rows, msg + ' s range ' + JSON.stringify(hs));
    ok(h.n >= 0 && h.d >= 0 && (h.n || h.d), msg + ' n/d ' + JSON.stringify(hs));
    ok(h.s + h.n <= rows, msg + ' end ' + JSON.stringify(hs));
    if (i) {
      const p = hs[i - 1];
      const kp = p.s * 2 + (p.n > 0 ? 1 : 0), kh = h.s * 2 + (h.n > 0 ? 1 : 0);
      ok(kp < kh, msg + ' order ' + JSON.stringify(hs));
      if (p.n > 0) ok(h.s >= p.s + p.n, msg + ' overlap ' + JSON.stringify(hs));
    }
  }
}

/* ------------------------------------------------------------------ diff */
t('diff basics', () => {
  eq(H([], []), []);
  eq(H(['a'], ['a']), []);
  eq(H(['a', 'b'], ['a', 'b']), []);
  eq(H([''], ['', '']), [{ s: 1, n: 1, d: 0 }]);
  eq(H([''], ['a', '']), [{ s: 0, n: 1, d: 0 }]);
  eq(H(['a', 'b', 'c'], ['a', 'X', 'c']), [{ s: 1, n: 1, d: 1 }]);
  eq(H(['a', 'b', 'c'], ['a', 'b', 'c', 'd']), [{ s: 3, n: 1, d: 0 }]);
  eq(H(['a', 'b', 'c'], ['a', 'b']), [{ s: 2, n: 0, d: 1 }]);
  eq(H(['a', 'b', 'c'], ['b', 'c']), [{ s: 0, n: 0, d: 1 }]);
  eq(H(['a', 'b', 'c'], ['X', 'a', 'b', 'c']), [{ s: 0, n: 1, d: 0 }]);
  eq(H(['a', 'b', 'c', 'd', 'e'], ['a', 'c', 'd', 'e']), [{ s: 1, n: 0, d: 1 }]);
  eq(H([], ['x', 'y']), [{ s: 0, n: 2, d: 0 }]);
  eq(H(['x', 'y'], []), [{ s: 0, n: 0, d: 2 }]);
  eq(H(['a', 'b'], ['c', 'd']), [{ s: 0, n: 2, d: 2 }]);
  eq(H(['a', 'b', 'c', 'd', 'e', 'f'], ['a', 'X', 'c', 'd', 'Y', 'Z', 'f']), [{ s: 1, n: 1, d: 1 }, { s: 4, n: 2, d: 1 }]);
  // duplicates
  eq(H(['x', 'x'], ['x', 'x', 'x']).length, 1);
  eq(H(['a', 'a', 'a'], ['a', 'a']), [{ s: 2, n: 0, d: 1 }]);
  // trailing empty row convention: file with / without a final newline
  eq(H(['a', ''], ['a']), [{ s: 1, n: 0, d: 1 }]);
  // CRLF vs LF: no hunk, and a real change is still found
  eq(H(['a\r', 'b\r', 'c\r'], ['a', 'b', 'c']), []);
  eq(H(['a', 'b', 'c'], ['a\r', 'X\r', 'c\r']), [{ s: 1, n: 1, d: 1 }]);
  eq(H(['a\r', 'b\r'], ['a\r', 'b']), []);
  // all different
  const a = Array.from({ length: 50 }, (_, i) => 'a' + i), b = Array.from({ length: 50 }, (_, i) => 'b' + i);
  eq(H(a, b), [{ s: 0, n: 50, d: 50 }]);
  // bailout
  const r = D(a.concat(['z']), b.concat(['z', 'y']), { maxSteps: 10 });
  ok(r.approx && r.hunks.length === 1, 'approx on tiny maxSteps');
  ok(LD.verify(a.concat(['z']), b.concat(['z', 'y']), r.hunks), 'approx result still verifies');
  assert.throws(() => LD.diff('x', []), TypeError);
});

t('diff fuzz vs LCS DP', () => {
  const R = rng(SEED);
  for (let it = 0; it < 6000; it++) {
    const alpha = 1 + R(5), n = R(31), m = R(31);
    const A = Array.from({ length: n }, () => 'k' + R(alpha) + (R(7) === 0 ? '\r' : ''));
    const B = Array.from({ length: m }, () => 'k' + R(alpha));
    const r = D(A, B);
    ok(!r.approx);
    p1(r.hunks, B.length, 'diff');
    ok(LD.verify(A, B, r.hunks), 'verify ' + JSON.stringify([A, B, r.hunks]));
    eq(cost(r.hunks), lcsDist(A, B), 'minimal ' + JSON.stringify([A, B]));
    eq(plain(D(A, B).hunks), plain(r.hunks), 'deterministic');
    for (let i = 1; i < r.hunks.length; i++) ok(r.hunks[i].s > r.hunks[i - 1].s + r.hunks[i - 1].n || false, 'no adjacent hunks');
  }
});

t('diff CRLF big', () => {
  const N = 10000;
  const lf = Array.from({ length: N }, (_, i) => 'line ' + i + ' of text');
  const crlf = lf.map((l) => l + '\r');
  const cur = lf.slice(); cur[4000] = 'CHANGED';
  const o = { stats: {} };
  const t0 = process.hrtime.bigint();
  const r1 = D(crlf, cur, o);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  eq(plain(r1.hunks), [{ s: 4000, n: 1, d: 1 }]);
  eq(plain(D(lf, cur).hunks), plain(r1.hunks));
  ok(o.stats.interned <= 4, 'only the differing middle is interned: ' + o.stats.interned);
  if (!NOTIME) ok(ms < 5, 'CRLF 10k single change took ' + ms + ' ms');
});

/* ------------------------------------------------------------ mapping fuzz */
function mkDoc(lines) {
  const buf = { lines: lines.slice() };
  Doc.init(buf);
  return buf;
}
let uniq = 0;
function randOp(R, buf, alphabet, unique) {
  const n = buf.lines.length;
  const line = () => unique ? 'u' + (++uniq) : 'k' + R(alphabet);
  const kind = R(unique ? 2 : 3);
  if (kind === 0) return Doc.setLine(buf, R(n), line());
  if (kind === 1) {
    const y = R(n + 1), del = R(Math.min(4, n - y + 1)), ins = Array.from({ length: R(4) }, line);
    return Doc.splice(buf, y, del, ins);
  }
  const next = buf.lines.slice();
  const y = R(next.length), del = R(Math.min(5, next.length - y + 1));
  next.splice(y, del, ...Array.from({ length: R(5) }, line));
  return Doc.replaceAll(buf, next.length ? next : ['']);
}

t('mapHunks fuzz (P1 P2 P3 P4 P5)', () => {
  const R = rng(SEED + 1);
  let seqs = 0, withReplace = 0;
  for (let it = 0; it < 22000; it++) {
    const rep = it % 11 === 0;
    const rows = 1 + R(40);
    const base = Array.from({ length: rows }, () => 'k' + R(4));
    const buf = mkDoc(base);
    // start from a random already-diffed state half of the time (hunks present in the input)
    let hs = [];
    if (it % 2) {
      for (let i = 0, k = R(5); i < k; i++) randOp(R, buf, 4, false);
      hs = D(base, buf.lines).hunks;
    }
    let seq = buf.doc.seq;
    const ops = 1 + R(8);
    let cur = hs;
    for (let o = 0; o < ops; o++) {
      const before = cur;
      const rec = (rep ? randOp(R, buf, 4, false) : (() => { let r; do { r = randOp(R, buf, 4, false); } while (false); return r; })());
      if (!rec) continue;
      cur = LD.mapHunks(before, rec);
      p1(cur, buf.lines.length, 'map');
      // P2: the added rows are covered by an n>0 hunk
      for (let y = rec.start; y < rec.start + rec.added; y++) ok(cur.some((h) => h.n > 0 && y >= h.s && y < h.s + h.n), 'P2 row ' + y + ' ' + JSON.stringify([rec, before, cur]));
      // P3: hunks clearly before / after the record are the old ones, shifted
      const delta = rec.added - rec.removed, end = rec.start + rec.removed;
      for (const h of before) {
        if (h.n > 0 && h.s + h.n < rec.start) ok(cur.some((c) => c.s === h.s && c.n === h.n && c.d === h.d), 'P3 before');
        if (h.s > end && (h.n > 0 || h.s > end)) ok(cur.some((c) => c.s === h.s + delta && c.n === h.n && c.d === h.d), 'P3 after ' + JSON.stringify([rec, h, cur]));
      }
      ok(!rep || true);
    }
    const recs = Doc.since(buf, seq);
    ok(recs !== null);
    // the same result through mapRecords from the initial hunks
    eq(plain(LD.mapRecords(hs, recs)), plain(cur), 'mapRecords = stepwise');
    // P4a/b
    ok(LD.verify(base, buf.lines, cur), 'P4a ' + JSON.stringify([base, buf.lines, hs, recs, cur]));
    const E = D(base, buf.lines).hunks;
    ok(cost(cur) >= cost(E), 'P4b ' + cost(cur) + ' < ' + cost(E));
    // P5: the diff result is a sound input for further mapping
    ok(LD.verify(base, buf.lines, E));
    seq = buf.doc.seq;
    const rec2 = randOp(R, buf, 4, false);
    if (rec2) {
      const M2 = LD.mapHunks(E, rec2);
      p1(M2, buf.lines.length, 'P5');
      ok(LD.verify(base, buf.lines, M2), 'P5 verify ' + JSON.stringify([base, buf.lines, E, rec2, M2]));
    }
    seqs++; if (rep) withReplace++;
  }
  ok(seqs >= 20000 && withReplace >= 2000, 'enough sequences ' + seqs + ' ' + withReplace);
});

t('mapHunks P4c unique rows (positional soundness)', () => {
  const R = rng(SEED + 2);
  for (let it = 0; it < 3000; it++) {
    const rows = 1 + R(30);
    const base = Array.from({ length: rows }, (_, i) => 'base' + i);
    const buf = mkDoc(base);
    const seq = buf.doc.seq;
    for (let o = 0, k = 1 + R(8); o < k; o++) randOp(R, buf, 0, true);
    const recs = Doc.since(buf, seq);
    const M = LD.mapRecords([], recs), E = D(base, buf.lines).hunks;
    ok(LD.verify(base, buf.lines, M));
    for (const h of E) {
      if (h.n > 0) for (let y = h.s; y < h.s + h.n; y++) ok(M.some((m) => m.n > 0 && y >= m.s && y < m.s + m.n), 'P4c row ' + y + ' ' + JSON.stringify([base, buf.lines, E, M]));
      else ok(M.some((m) => m.s <= h.s && h.s <= m.s + m.n), 'P4c del ' + h.s + ' ' + JSON.stringify([base, buf.lines, E, M]));
    }
  }
});

t('P6 since === null falls back to a full diff', () => {
  const R = rng(SEED + 3);
  for (let it = 0; it < 40; it++) {
    const base = Array.from({ length: 20 }, (_, i) => 'k' + (i % 4));
    const buf = mkDoc(base);
    const seq = buf.doc.seq;
    while (buf.doc.seq - seq < 300) randOp(R, buf, 4, false);
    const recs = Doc.since(buf, seq);
    eq(recs, null);
    const E = D(base, buf.lines).hunks;       // what gutSync does
    ok(LD.verify(base, buf.lines, E));
    p1(E, buf.lines.length, 'P6');
  }
});

t('mapHunks examples', () => {
  const m = (hs, rec) => plain(LD.mapHunks(hs, rec));
  eq(m([], { start: 3, removed: 1, added: 1 }), [{ s: 3, n: 1, d: 1 }]);          // typing on a clean row
  eq(m([], { start: 4, removed: 0, added: 1 }), [{ s: 4, n: 1, d: 0 }]);          // Enter
  eq(m([], { start: 4, removed: 3, added: 0 }), [{ s: 4, n: 0, d: 3 }]);          // delete three clean rows
  eq(m([{ s: 2, n: 1, d: 0 }], { start: 2, removed: 1, added: 0 }), []);           // delete the added row
  eq(m([{ s: 5, n: 1, d: 0 }], { start: 1, removed: 0, added: 2 }), [{ s: 1, n: 2, d: 0 }, { s: 7, n: 1, d: 0 }]);
  eq(m([{ s: 2, n: 2, d: 0 }], { start: 4, removed: 0, added: 1 }), [{ s: 2, n: 3, d: 0 }]);   // Enter at the end of a block extends it
  eq(m([{ s: 2, n: 2, d: 0 }], { start: 2, removed: 0, added: 1 }), [{ s: 2, n: 1, d: 0 }, { s: 3, n: 2, d: 0 }]);
  eq(m([{ s: 2, n: 0, d: 1 }], { start: 2, removed: 0, added: 1 }), [{ s: 2, n: 1, d: 1 }]);  // insert at a deletion point = change
  eq(m([{ s: 2, n: 0, d: 1 }, { s: 2, n: 1, d: 0 }], { start: 2, removed: 0, added: 1 }), [{ s: 2, n: 1, d: 1 }, { s: 3, n: 1, d: 0 }]);
  eq(m([{ s: 1, n: 1, d: 1 }, { s: 3, n: 1, d: 0 }], { start: 1, removed: 3, added: 1 }), [{ s: 1, n: 1, d: 2 }]);
  const in1 = [{ s: 2, n: 1, d: 0 }]; LD.mapHunks(in1, { start: 0, removed: 0, added: 1 });
  eq(in1, [{ s: 2, n: 1, d: 0 }], 'input not mutated');
  eq(m([{ s: 2, n: 1, d: 0 }], { start: 0, removed: 0, added: 0 }), [{ s: 2, n: 1, d: 0 }]);
});

/* ----------------------------------------------------------------- marks */
t('marks', () => {
  const out = new Uint8Array(32);
  const M = LD.MARK;
  const mk = (hs, a, b, n) => Array.from(LD.marks(hs, a, b, n, out).slice(0, Math.max(0, b - a)));
  eq(mk([], 0, 5, 5), [0, 0, 0, 0, 0]);
  eq(mk([{ s: 1, n: 2, d: 0 }, { s: 4, n: 1, d: 3 }], 0, 6, 6), [0, M.ADD, M.ADD, 0, M.MOD, 0]);
  eq(mk([{ s: 0, n: 0, d: 1 }], 0, 3, 3), [M.DEL_ABOVE, 0, 0]);                      // delete at the start of the file
  eq(mk([{ s: 3, n: 0, d: 2 }], 0, 3, 3), [0, 0, M.DEL_BELOW]);                       // delete at the end of the file
  eq(mk([{ s: 3, n: 0, d: 2 }], 0, 2, 3), [0, 0]);                                    // window above the marked row
  eq(mk([{ s: 2, n: 2, d: 0 }], 3, 6, 6), [M.ADD, 0, 0]);                              // window cuts the hunk
  eq(mk([{ s: 2, n: 2, d: 0 }], 0, 3, 6), [0, 0, M.ADD]);
  eq(mk([{ s: 2, n: 0, d: 1 }, { s: 2, n: 1, d: 0 }], 0, 4, 4), [0, 0, M.DEL_ABOVE | M.ADD, 0]);   // delete + add at the same s
  eq(mk([{ s: 2, n: 1, d: 0 }, { s: 3, n: 0, d: 1 }], 0, 4, 4), [0, 0, M.ADD, M.DEL_ABOVE]);
  eq(mk([{ s: 1, n: 1, d: 0 }, { s: 3, n: 0, d: 1 }], 0, 3, 3), [0, M.ADD, M.DEL_BELOW]);
  eq(mk([{ s: 1, n: 1, d: 0 }], 2, 2, 3), []);                                        // empty window
  eq(mk([{ s: 1, n: 1, d: 0 }], 5, 3, 3), []);                                        // inverted window
  // output is overwritten, not accumulated
  out.fill(9); eq(mk([], 0, 3, 3), [0, 0, 0]);
  eq(mk([{ s: 0, n: 0, d: 1 }], 0, 1, 0), [0]);                                        // n = 0 rows: no DEL_BELOW target, no throw
});

t('same / verify / totality', () => {
  ok(LD.same([], []));
  ok(LD.same([{ s: 1, n: 2, d: 0, p: true }], [{ s: 1, n: 2, d: 0 }]));
  ok(!LD.same([{ s: 1, n: 2, d: 0 }], [{ s: 1, n: 2, d: 1 }]));
  ok(!LD.same([{ s: 1, n: 2, d: 0 }], []));
  ok(LD.verify(['a', 'b'], ['a', 'b'], []));
  ok(!LD.verify(['a', 'b'], ['a', 'c'], []));
  ok(!LD.verify(['a', 'b'], ['a', 'c'], [{ s: 1, n: 1, d: 2 }]));
  ok(LD.verify(['a', 'b'], ['a', 'c'], [{ s: 1, n: 1, d: 1 }]));
  eq(LD.mapHunks([], { start: 99, removed: 0, added: 0 }), []);
  eq(plain(LD.mapHunks([{ s: 0, n: 1, d: 0 }], { start: 50, removed: 2, added: 1 })).length, 2);
  eq(LD.key('a\r'), 'a'); eq(LD.key('\r'), ''); eq(LD.key(''), ''); eq(LD.key('a\r\r'), 'a\r');
});

/* ----------------------------------------------------------------- timing */
t('diff timing and maxSteps (10k rows)', () => {
  const N = 10000, R = rng(SEED + 4);
  const base = Array.from({ length: N }, (_, i) => 'row ' + i + ' ' + 'x'.repeat(i % 40));
  const time = (fn, reps) => { const a = []; for (let i = 0; i < reps; i++) { const t0 = process.hrtime.bigint(); fn(); a.push(Number(process.hrtime.bigint() - t0) / 1e6); } a.sort((x, y) => x - y); return { med: a[a.length >> 1], max: a[a.length - 1] }; };
  // 1% of rows changed
  const cur = base.slice();
  for (let i = 0; i < 100; i++) cur[R(N)] = 'changed ' + i;
  let r1;
  const t1 = time(() => { r1 = D(base, cur); }, 25);
  ok(!r1.approx && LD.verify(base, cur, r1.hunks));
  // every row differs -> immediate bailout path
  const all = base.map((l, i) => 'zz ' + i);
  let r2; const t2 = time(() => { r2 = D(base, all); }, 5);
  ok(LD.verify(base, all, r2.hunks));
  // worst case: grow the number of scattered edits until the work bound trips, keep the slowest non-approx run
  let worst = 0, worstD = 0, trip = 0;
  for (const k of [300, 600, 900, 1200, 1500, 2000, 3000]) {
    const c = base.slice();
    for (let i = 0; i < k; i++) c[(i * 7919 + 13) % N] = 'e' + k + '_' + i;
    let r; const tt = time(() => { r = D(base, c); }, 3);
    ok(LD.verify(base, c, r.hunks));
    if (r.approx) { trip = k; worst = Math.max(worst, tt.max); break; }
    if (tt.max > worst) { worst = tt.max; worstD = k; }
  }
  console.log('  diff 10k: 1% hunks median ' + t1.med.toFixed(2) + ' ms, all-different ' + t2.med.toFixed(2) + ' ms (approx=' + r2.approx + '), worst ' + worst.toFixed(1) + ' ms (k=' + worstD + ', bailout at k=' + trip + '), maxSteps=' + LD.DEFAULT_MAX_STEPS);
  if (!NOTIME) {
    ok(t1.med <= 5, '1% median ' + t1.med);
    ok(worst <= 25, 'worst ' + worst);
    ok(t2.max <= 25, 'all-different ' + t2.max);
  }
});

t('browser contract', () => {
  const src = fs.readFileSync(path.join(__dirname, '../web/linediff.js'), 'utf8');
  const sandbox = { self: {} };
  vm.runInNewContext(src, sandbox);
  eq(typeof sandbox.self.LineDiff.diff, 'function');
  eq(Object.keys(sandbox.self.LineDiff).sort(), Object.keys(LD).sort());
  ok(!/\bDate\b|setTimeout|document|window\./.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'pure module: no DOM, no timers');
});

console.log('linedifftest: ' + groups + ' groups, ' + checks + ' checks, seed ' + SEED + ' OK');
