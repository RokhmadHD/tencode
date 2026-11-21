// Hermetic tests for web/lang.js: Lang.lex must equal the golden tokens recorded from the original
// whole-buffer tokenizers (tools/golden, generated once by tools/goldentok.js). Run: node tools/langtest.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Lang = require('../web/lang.js');

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error('FAIL ' + name + '\n' + (e && e.stack || e)); process.exit(1); } };

const gdir = path.join(__dirname, 'golden');
const golden = JSON.parse(fs.readFileSync(path.join(gdir, 'tokens.json'), 'utf8'));
const IDS = ['rust', 'json', 'toml', 'markdown', 'plain', 'javascript', 'typescript', 'python', 'html', 'css', 'shell', 'yaml', 'go', 'c', 'cpp', 'java', 'sql', 'dockerfile', 'makefile', 'gitignore'];

t('registry has the 20 languages', () => {
  assert.deepStrictEqual(Object.keys(Lang.LANGS).sort(), IDS.slice().sort());
  for (const id of IDS) {
    const d = Lang.LANGS[id];
    assert.strictEqual(typeof d.init, 'function');
    assert.strictEqual(typeof d.scan, 'function');
    assert.ok(d.cap === Infinity || d.cap === Lang.LINE_CAP, id);
  }
});
t('every language has a golden fixture', () => {
  for (const id of IDS) assert.ok(golden[id + '.txt'], 'missing fixture for ' + id);
});
for (const rel of Object.keys(golden)) {
  t('golden ' + rel, () => {
    const g = golden[rel];
    const lines = fs.readFileSync(path.join(gdir, 'inputs', rel), 'utf8').split('\n');
    assert.deepStrictEqual(Lang.lex(g.lang, lines), g.tokens);
  });
}
t('init() returns fresh independent states', () => {
  for (const id of IDS) {
    const a = Lang.LANGS[id].init(), b = Lang.LANGS[id].init();
    assert.notStrictEqual(a, b);
    assert.deepStrictEqual(a, b);
  }
});
t('stateless flag matches scanner behaviour', () => {
  for (const id of IDS) {
    const d = Lang.LANGS[id];
    const st = d.init(), before = JSON.stringify(st);
    Lang.scanLine(id, '/* " ` """ <<EOF # x { <!-- ``` | > ', st, () => {});
    if (d.stateless) assert.strictEqual(JSON.stringify(st), before, id + ' must stay stateless');
  }
});
t('LINE_CAP: capped languages end with one plain token, uncapped scan everything', () => {
  assert.strictEqual(Lang.LINE_CAP, 2000);
  const long = 'x'.repeat(2500);
  const js = Lang.lex('javascript', [long])[0];
  assert.deepStrictEqual(js[js.length - 1], { cls: '', text: 'x'.repeat(500) });
  const rs = Lang.lex('rust', [long])[0];
  assert.strictEqual(rs.map((x) => x.text).join(''), long);
  assert.strictEqual(Lang.def('nope'), Lang.LANGS.plain);
});
t('KW sets are the sets the scanners use', () => {
  for (const id of ['rust', 'javascript', 'python', 'sql']) assert.ok(Lang.KW[id] instanceof Set && Lang.KW[id].size > 5, id);
});
console.log('langtest: ' + n + ' checks passed');
