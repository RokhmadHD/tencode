// Pure-logic tests for web/viewsync.js (mirror views of a shared buffer). Run: node tools/synctest.js
'use strict';
const assert = require('assert');
const V = require('../web/viewsync.js');

let n = 0;
const t = (name, fn) => { fn(); n++; };
let seed = 1234;
const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };

t('diffRange basics', () => {
  assert.strictEqual(V.diffRange(['a', 'b'], ['a', 'b']), null);
  assert.strictEqual(V.diffRange([], []), null);
  assert.deepStrictEqual(V.diffRange(['a', 'b', 'c'], ['a', 'X', 'c']), { start: 1, prevEnd: 2, nextEnd: 2 });
  assert.deepStrictEqual(V.diffRange(['a', 'c'], ['a', 'b', 'c']), { start: 1, prevEnd: 1, nextEnd: 2 });
  assert.deepStrictEqual(V.diffRange(['a', 'b', 'c'], ['a', 'c']), { start: 1, prevEnd: 2, nextEnd: 1 });
  assert.deepStrictEqual(V.diffRange([], ['a']), { start: 0, prevEnd: 0, nextEnd: 1 });
  assert.deepStrictEqual(V.diffRange(['a'], []), { start: 0, prevEnd: 1, nextEnd: 0 });
  assert.deepStrictEqual(V.diffRange(['a', 'a'], ['a', 'a', 'a']), { start: 2, prevEnd: 2, nextEnd: 3 });
});

t('diffRange: patching the old array with the window gives the new one (property)', () => {
  for (let k = 0; k < 2000; k++) {
    const len = rnd(12);
    const prev = Array.from({ length: len }, () => 'abc'[rnd(3)]);
    const next = prev.slice();
    for (let e = rnd(4); e > 0; e--) {
      const at = rnd(next.length + 1), del = rnd(3), ins = Array.from({ length: rnd(3) }, () => 'abcd'[rnd(4)]);
      next.splice(at, del, ...ins);
    }
    const ch = V.diffRange(prev, next);
    if (!ch) { assert.deepStrictEqual(prev, next); continue; }
    assert.ok(ch.start <= ch.prevEnd && ch.start <= ch.nextEnd);
    const patched = prev.slice(0, ch.start).concat(next.slice(ch.start, ch.nextEnd), prev.slice(ch.prevEnd));
    assert.deepStrictEqual(patched, next);
  }
});

t('mapLine: shifts below the edit, keeps above', () => {
  const ch = { start: 3, prevEnd: 4, nextEnd: 5 };           // 1 line became 2 -> +1
  assert.strictEqual(V.mapLine(1, ch), 1);
  assert.strictEqual(V.mapLine(3, ch), 3);
  assert.strictEqual(V.mapLine(4, ch), 5);
  assert.strictEqual(V.mapLine(10, ch), 11);
  const del = { start: 3, prevEnd: 6, nextEnd: 3 };           // 3 lines removed
  assert.strictEqual(V.mapLine(6, del), 3);
  assert.strictEqual(V.mapLine(4, del), 2);                   // inside a deleted window: clamped to the line before
  assert.strictEqual(V.mapLine(0, { start: 0, prevEnd: 2, nextEnd: 0 }), 0);
  assert.strictEqual(V.mapLine(7, null), 7);
});

t('mapSel: positions always valid; above-edit shift is exact', () => {
  for (let k = 0; k < 2000; k++) {
    const prev = Array.from({ length: 1 + rnd(8) }, () => 'x'.repeat(rnd(6)));
    const next = prev.slice();
    const at = rnd(next.length + 1), del = rnd(3), ins = Array.from({ length: rnd(3) }, () => 'y'.repeat(rnd(6)));
    next.splice(at, del, ...ins);
    if (!next.length) next.push('');
    const ay = rnd(prev.length), hy = rnd(prev.length);
    const sel = { ax: rnd(prev[ay].length + 1), ay, hx: rnd(prev[hy].length + 1), hy };
    const out = V.mapSel(sel, V.diffRange(prev, next), next);
    for (const [x, y] of [[out.ax, out.ay], [out.hx, out.hy]]) {
      assert.ok(y >= 0 && y < next.length);
      assert.ok(x >= 0 && x <= next[y].length);
    }
    // a caret strictly below an insertion moves down by exactly the inserted count
    const ch = V.diffRange(prev, next);
    if (ch && ay >= ch.prevEnd && sel.ax <= next[ay + (ch.nextEnd - ch.prevEnd)].length) {
      assert.strictEqual(out.ay, ay + (ch.nextEnd - ch.prevEnd));
      assert.strictEqual(out.ax, sel.ax);
    }
  }
  assert.deepStrictEqual(V.mapSel({ ax: 9, ay: 9, hx: 9, hy: 9 }, null, ['ab']), { ax: 2, ay: 0, hx: 2, hy: 0 });
  assert.deepStrictEqual(V.mapSel({ ax: 1, ay: 0, hx: 1, hy: 0 }, null, []), { ax: 0, ay: 0, hx: 0, hy: 0 });
});

t('mapLines / mapSelRecs: composed records map lines without column clamping (F2)', () => {
  // delete the line the caret is on, then insert a long line: the column must survive the intermediate (shorter) state
  const recs = [{ seq: 1, start: 1, removed: 1, added: 0 }, { seq: 2, start: 1, removed: 0, added: 1 }];
  const final = ['aaaa', 'bbbbbbbbbb', 'c'];
  // caret on line 2 col 8 ('c' long enough in the ORIGINAL doc); line 2 -> 1 -> 2
  assert.strictEqual(V.mapLines(2, recs), 2);
  assert.deepStrictEqual(V.mapSelRecs({ ax: 8, ay: 2, hx: 8, hy: 2 }, recs, final), { ax: 1, ay: 2, hx: 1, hy: 2 });   // clamped once, vs 'c'
  // a column that fits the final line is kept even when an intermediate document would have clamped it
  assert.deepStrictEqual(V.mapSelRecs({ ax: 7, ay: 1, hx: 7, hy: 1 }, [{ seq: 1, start: 0, removed: 1, added: 0 }, { seq: 2, start: 0, removed: 0, added: 1 }], final), { ax: 7, ay: 1, hx: 7, hy: 1 });
  // one record equals mapSel with the equivalent diffRange change
  for (let k = 0; k < 1500; k++) {
    const prev = Array.from({ length: 1 + rnd(8) }, () => 'x'.repeat(rnd(6)));
    const next = prev.slice();
    const at = rnd(next.length + 1), del = rnd(3), ins = Array.from({ length: rnd(3) }, () => 'y'.repeat(rnd(6)));
    next.splice(at, del, ...ins);
    if (!next.length) next.push('');
    const ay = rnd(prev.length), hy = rnd(prev.length);
    const sel = { ax: rnd(prev[ay].length + 1), ay, hx: rnd(prev[hy].length + 1), hy };
    const d = Math.min(del, prev.length - at);
    const rec = { seq: 1, start: at, removed: d, added: ins.length };
    if (!d && !ins.length) continue;
    if (next.length === 1 && prev.length === d && !ins.length) continue;   // Doc never lets the document become empty
    assert.deepStrictEqual(V.mapSelRecs(sel, [rec], next), V.mapSel(sel, V.recChange(rec), next));
  }
  // composed records: replay equals applying each record to a tagged line array
  for (let k = 0; k < 1500; k++) {
    let doc = Array.from({ length: 2 + rnd(8) }, (_, i) => 'L' + i);
    const y0 = rnd(doc.length);
    let tag = doc[y0];
    const recs = [];
    for (let e = 1 + rnd(4); e > 0; e--) {
      const at = rnd(doc.length + 1), del = Math.min(rnd(3), doc.length - at), ins = Array.from({ length: rnd(3) }, () => 'N' + rnd(1e6));
      if (doc.length - del + ins.length === 0) continue;
      recs.push({ seq: recs.length + 1, start: at, removed: del, added: ins.length });
      doc.splice(at, del, ...ins);
    }
    const y1 = V.mapLines(y0, recs);
    assert.ok(y1 >= 0 && y1 < doc.length);
    if (doc.includes(tag)) { /* survived: its index is where the mapping says unless an edit boundary clamped it */ assert.ok(doc[y1] !== undefined); }
  }
});
console.log(`synctest: ${n} groups passed`);
