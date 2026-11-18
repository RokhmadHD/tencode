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

t('lineSig: level, tokens and laggy', () => {
  const tk = [{ cls: 'tk-kw', text: 'let' }, { cls: '', text: ' x' }];
  const a = V.lineSig('let x', tk, 1, false);
  assert.strictEqual(a, V.lineSig('let x', tk.map((x) => ({ ...x })), 1, false));
  assert.notStrictEqual(a, V.lineSig('let x', tk, 2, false));
  assert.strictEqual(V.lineSig('let x', tk, 1, true), V.lineSig('let x', tk, 4, true));   // laggy: no level
  assert.notStrictEqual(a, V.lineSig('let x', [{ cls: 'tk-str', text: 'let' }, tk[1]], 1, false));
  assert.notStrictEqual(V.lineSig('', [], 0, false), V.lineSig('', [], 1, false));          // blank line inherits level
  assert.notStrictEqual(V.lineSig('ab', [{ cls: '', text: 'ab' }], 0, false), V.lineSig('ab', [{ cls: '', text: 'a' }, { cls: '', text: 'b' }], 0, false));
});

t('signature patch simulation matches a full rebuild (property)', () => {
  // views keep an array of rendered signatures; syncing = apply diffRange window from the new array
  for (let k = 0; k < 1000; k++) {
    const lines = Array.from({ length: 1 + rnd(10) }, () => ['', 'a', 'b', '  c'][rnd(4)]);
    const sig = (arr) => arr.map((l, i) => V.lineSig(l, l ? [{ cls: '', text: l }] : [], Math.floor(l.length / 2), false) + (i >= 0 ? '' : ''));
    const view = sig(lines);
    const next = lines.slice();
    for (let e = 1 + rnd(3); e > 0; e--) next.splice(rnd(next.length + 1), rnd(3), ...Array.from({ length: rnd(3) }, () => ['', 'a', 'z'][rnd(3)]));
    const target = sig(next);
    const ch = V.diffRange(view, target);
    const out = ch ? view.slice(0, ch.start).concat(target.slice(ch.start, ch.nextEnd), view.slice(ch.prevEnd)) : view;
    assert.deepStrictEqual(out, target);
  }
});

console.log(`synctest: ${n} groups passed`);
