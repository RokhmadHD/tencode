#!/usr/bin/env node
// Unit tests for the pure helpers of web/terminal.js (no DOM, no npm). Usage: node tools/termtest.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'terminal.js'), 'utf8');
const win = {};
vm.runInNewContext(src, { window: win, console, setTimeout, clearTimeout, performance });
const T = win.TermPanel._t;
assert.strictEqual(win.TermPanel.available, false, 'no Tauri => unavailable');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('ok  ' + name); };

// key event factory
const ev = (o) => ({ type: 'keydown', key: '', code: '', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...o });
// same classifier as app.js zoomDir (copied here: it is a pure function there too)
const zoomDir = (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key, c = e.code;
  if (c === 'NumpadAdd' || k === '+' || k === '=' || c === 'Equal') return 1;
  if (c === 'NumpadSubtract' || k === '-' || k === '_' || c === 'Minus') return -1;
  if (c === 'Numpad0' || c === 'Digit0' || k === '0') return 0;
  return null;
};
const pt = (o) => T.passThrough(ev(o), zoomDir);

ok('labelIndex fills holes', () => {
  assert.strictEqual(T.labelIndex([]), 1);
  assert.strictEqual(T.labelIndex([1, 2]), 3);
  assert.strictEqual(T.labelIndex([2, 3]), 1);
  assert.strictEqual(T.labelIndex([1, 3]), 2);
});

ok('passThrough: app keys', () => {
  assert(pt({ key: '`', code: 'Backquote', ctrlKey: true }));
  assert(pt({ key: '~', code: 'Backquote', ctrlKey: true, shiftKey: true }));
  assert(pt({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }));
  assert(pt({ key: '1', code: 'Digit1', altKey: true }));
  assert(pt({ key: '8', code: 'Digit8', altKey: true }));
  assert(pt({ key: '=', code: 'Equal', ctrlKey: true }));
  assert(pt({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }));
  assert(pt({ key: '-', code: 'Minus', ctrlKey: true }));
  assert(pt({ key: '0', code: 'Digit0', ctrlKey: true }));
  assert(pt({ key: '+', code: 'NumpadAdd', ctrlKey: true }));
  assert(pt({ key: ',', code: 'Comma', ctrlKey: true }));
  assert(pt({ key: 's', code: 'KeyS', metaKey: true }));      // macOS Cmd is the app's
  assert(pt({ key: '1', code: 'Digit1', ctrlKey: true }));    // focus editor group 1
  assert(pt({ key: 'F6', code: 'F6' }));                      // next editor group
  assert(pt({ key: 'F6', code: 'F6', shiftKey: true }));      // previous editor group
  assert(pt({ key: '\\', code: 'Backslash', metaKey: true }));  // macOS: Cmd+\ splits
});

ok('passThrough: shell keys stay with the shell', () => {
  for (const k of 'cdrlwkbpaeuznosfh') {
    assert(!pt({ key: k, code: 'Key' + k.toUpperCase(), ctrlKey: true }), 'Ctrl+' + k);
  }
  assert(!pt({ key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true }));
  assert(!pt({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true }));
  assert(!pt({ key: '9', code: 'Digit9', altKey: true }));          // outside 1..8
  assert(!pt({ key: '1', code: 'Digit1', altKey: true, ctrlKey: true }));
  assert(!pt({ key: '\\', code: 'Backslash', ctrlKey: true, altKey: true }));   // AltGr-ish
  assert(!pt({ key: '=', code: 'Equal', ctrlKey: true, altKey: true }));        // AltGr never zooms
  assert(!pt({ key: 'c', code: 'KeyC', metaKey: true }));          // Cmd+C copy stays with xterm
  assert(!pt({ key: '2', code: 'Digit2', ctrlKey: true }));        // NUL stays with the shell
  assert(!pt({ key: '3', code: 'Digit3', ctrlKey: true }));
  assert(!pt({ key: '4', code: 'Digit4', ctrlKey: true }));        // 0x1C, same as Ctrl+\
  assert(!pt({ key: '\\', code: 'Backslash', ctrlKey: true }));     // SIGQUIT stays with the shell
  assert(!pt({ key: '1', code: 'Digit1', ctrlKey: true, shiftKey: true }));
  assert(!pt({ key: 'F5', code: 'F5' }));
  assert(!pt({ key: 'F6', code: 'F6', ctrlKey: true }));
  assert(!pt({ key: 'ArrowLeft', code: 'ArrowLeft', ctrlKey: true, altKey: true }));    // directional group focus is not passed through
  assert(!pt({ key: 'ArrowDown', code: 'ArrowDown', metaKey: true, altKey: true }));
  assert(!pt({ key: 'a', code: 'KeyA' }));
  assert(!pt({ key: '`', code: 'Backquote' }));                    // plain backtick types a backtick
});

ok('passThrough: keypress/keyup treated like keydown', () => {
  assert(T.passThrough(ev({ type: 'keypress', key: '`', code: 'Backquote', ctrlKey: true }), zoomDir));
  assert(T.passThrough(ev({ type: 'keyup', key: '`', code: 'Backquote', ctrlKey: true }), zoomDir));
});

ok('ownAction: copy/paste combos', () => {
  const a = (o, sel) => T.ownAction(ev(o), sel);
  assert.strictEqual(a({ code: 'KeyC', ctrlKey: true, shiftKey: true }, false), 'copy');
  assert.strictEqual(a({ code: 'Insert', ctrlKey: true }, false), 'copy');
  assert.strictEqual(a({ code: 'KeyV', ctrlKey: true, shiftKey: true }, false), 'paste');
  assert.strictEqual(a({ code: 'Insert', shiftKey: true }, false), 'paste-native');
  assert.strictEqual(a({ code: 'KeyC', ctrlKey: true }, true), 'copy-clear');
  assert.strictEqual(a({ code: 'KeyC', ctrlKey: true }, false), null, 'Ctrl+C without selection = SIGINT');
  assert.strictEqual(a({ code: 'KeyV', ctrlKey: true }, true), null, 'Ctrl+V goes to the shell');
  assert.strictEqual(a({ code: 'KeyC', ctrlKey: true, shiftKey: true, altKey: true }, true), null);
});

ok('buildTheme maps CSS variables', () => {
  const vars = { '--bg-editor': ' #111 ', '--text': '#eee', '--accent': '#fa0', '--selection': '#fa04' };
  for (const n of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']) {
    vars['--term-' + n] = '#' + n.length + '00';
    vars['--term-bright-' + n] = '#' + n.length + '11';
  }
  const t = T.buildTheme({ getPropertyValue: (k) => vars[k] || '' });
  assert.strictEqual(t.background, '#111');
  assert.strictEqual(t.foreground, '#eee');
  assert.strictEqual(t.cursor, '#fa0');
  assert.strictEqual(t.cursorAccent, '#111');
  assert.strictEqual(t.selectionBackground, '#fa04');
  assert.strictEqual(t.red, '#300');
  assert.strictEqual(t.brightMagenta, '#711');
  assert.strictEqual(Object.keys(t).length, 5 + 16);
});

ok('takeBatch merges up to the limit and sums n', () => {
  const q = [{ data: 'a'.repeat(40), n: 40 }, { data: 'b'.repeat(40), n: 40 }, { data: 'c'.repeat(40), n: 40 }];
  const b = T.takeBatch(q, 100);
  assert.strictEqual(b.data.length, 80);
  assert.strictEqual(b.n, 80);
  assert.strictEqual(q.length, 1);
  const big = T.takeBatch([{ data: 'x'.repeat(500), n: 500 }], 100);
  assert.strictEqual(big.n, 500, 'one oversized item is still taken whole');
  assert.strictEqual(T.takeBatch([], 100), null);
});

ok('chunkInput never splits a surrogate pair', () => {
  const s = 'a'.repeat(9) + '\u{1F600}' + 'b'.repeat(5);
  const parts = T.chunkInput(s, 10);
  assert.strictEqual(parts.join(''), s);
  for (const p of parts) assert(!/[\ud800-\udbff]$/.test(p), 'chunk ends in a lone high surrogate');
  assert.strictEqual(T.chunkInput('', 10).length, 0);
});

console.log(`\n${n} test groups passed`);
