#!/usr/bin/env node
// Unit tests for web/gitdiff.js (pure parser). Usage: node tools/gitdifftest.js
const assert = require('assert');
const { parseDiff, stat, MAX_LINES } = require('../web/gitdiff.js');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok', name); };

const SAMPLE = [
  'diff --git a/a.txt b/a.txt', 'index 1..2 100644', '--- a/a.txt', '+++ b/a.txt',
  '@@ -1,3 +1,3 @@ fn x', ' one', '-two', '+TWO', ' three', '@@ -10 +10,2 @@', '-x', '+y', '+z',
].join('\n') + '\n';

t('empty', () => assert.deepStrictEqual(parseDiff(''), { lines: [], total: 0, truncated: false }));
t('hunks and numbering', () => {
  const { lines } = parseDiff(SAMPLE);
  assert.deepStrictEqual(lines.map((l) => l.t), ['meta', 'meta', 'meta', 'meta', 'hunk', 'ctx', 'del', 'add', 'ctx', 'hunk', 'del', 'add', 'add']);
  assert.strictEqual(lines[5].oldNo, 1); assert.strictEqual(lines[5].newNo, 1);
  assert.strictEqual(lines[6].oldNo, 2); assert.strictEqual(lines[6].newNo, 0);
  assert.strictEqual(lines[7].newNo, 2);
  assert.strictEqual(lines[8].oldNo, 3); assert.strictEqual(lines[8].newNo, 3);
  assert.strictEqual(lines[10].oldNo, 10); assert.strictEqual(lines[12].newNo, 11);
  assert.strictEqual(lines[6].text, 'two');
  assert.deepStrictEqual(stat(lines), { add: 3, del: 2 });
});
t('--- and +++ headers are meta, not del/add', () => {
  const { lines } = parseDiff('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n');
  assert.deepStrictEqual(lines.map((l) => l.t), ['meta', 'meta', 'hunk', 'del', 'add']);
});
t('"--- foo" inside a hunk is a deletion of "-- foo"', () => {
  const { lines } = parseDiff('@@ -1 +1 @@\n--- foo\n+++ bar\n');
  assert.deepStrictEqual(lines.map((l) => l.t), ['hunk', 'del', 'add']);
  assert.strictEqual(lines[1].text, '-- foo');
});
t('no newline marker', () => {
  const { lines } = parseDiff('@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n');
  assert.deepStrictEqual(lines.map((l) => l.t), ['hunk', 'del', 'note', 'add']);
  assert.strictEqual(lines[3].newNo, 1);
});
t('rename header', () => {
  const { lines } = parseDiff('diff --git a/o b/n\nsimilarity index 90%\nrename from o\nrename to n\n');
  assert.ok(lines.every((l) => l.t === 'meta') && lines.length === 4);
});
t('binary line is meta', () => {
  const { lines } = parseDiff('diff --git a/x b/x\nBinary files a/x and b/x differ\n');
  assert.ok(lines.every((l) => l.t === 'meta'));
});
t('CRLF content kept in hunks, stripped in headers', () => {
  const { lines } = parseDiff('diff --git a/x b/x\r\n@@ -1 +1 @@\n-a\r\n+b\r\n');
  assert.strictEqual(lines[0].text, 'diff --git a/x b/x');
  assert.strictEqual(lines[2].text, 'a\r');
});
t('blank context line (stripped trailing space)', () => {
  const { lines } = parseDiff('@@ -1,3 +1,3 @@\n a\n\n c\n');
  assert.deepStrictEqual(lines.map((l) => l.t), ['hunk', 'ctx', 'ctx', 'ctx']);
  assert.strictEqual(lines[2].oldNo, 2);
});
t('cap at max lines', () => {
  const big = '@@ -1 +1 @@\n' + '+x\n'.repeat(MAX_LINES + 50);
  const r = parseDiff(big);
  assert.strictEqual(r.lines.length, MAX_LINES);
  assert.strictEqual(r.truncated, true);
  assert.strictEqual(r.total, MAX_LINES + 51);
  assert.strictEqual(parseDiff('@@ -1 +1 @@\n+a\n', 10).truncated, false);
});
t('very long line', () => {
  const l = 'x'.repeat(2_000_000);
  const r = parseDiff('@@ -1 +1 @@\n+' + l + '\n');
  assert.strictEqual(r.lines[1].text.length, l.length);
});
t('hostile text stays text', () => {
  const r = parseDiff('@@ -1 +1 @@\n+<img src=x onerror=alert(1)>\n');
  assert.strictEqual(r.lines[1].text, '<img src=x onerror=alert(1)>');
});
console.log(`${n} tests passed`);
