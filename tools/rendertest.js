// Pure-logic tests for web/render.js (Doc, Lexer, geometry) against the real scanners in web/lang.js.
// Run: node tools/rendertest.js   (RENDER_SEED=n replays/changes the fuzz seed, RENDER_SEEDS=n sets seeds per language)
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Lang = require('../web/lang.js');
const V = require('../web/viewsync.js');
const RC = require('../web/render.js');
const { Doc, Lexer, MaxLen, vcols } = RC;

const SEED = Number(process.env.RENDER_SEED) || 20240607;
const SEEDS = Number(process.env.RENDER_SEEDS) || 500;
const STEPS = 40;
let groups = 0, checks = 0;
const t = (name, fn) => {
  try { fn(); groups++; } catch (e) { console.error('FAIL ' + name + '\nRENDER_SEED=' + SEED + '\n' + (e && e.stack || e)); process.exit(1); }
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
const IDS = Object.keys(Lang.LANGS);

function mkBuf(lang, lines) {
  const buf = { lines: lines.slice(), lang };
  Doc.init(buf);
  buf.lex = Lexer.create(Lang.LANGS[lang], buf.lines.length);
  return buf;
}
const all = (buf) => [{ a: 0, b: buf.lines.length }];
function full(buf, lx) {
  lx = lx || buf.lex;
  const res = Lexer.advance(lx, buf.lines, { want: all(buf) });
  return res;
}
function toksOf(buf, lx) {
  lx = lx || buf.lex;
  return buf.lines.map((_, y) => Lexer.line(lx, buf.lines, y));
}
// copy of a lexer whose arrays can be advanced without touching the real one
function cloneLex(lx) { return { ...lx, states: lx.states.slice(), toks: lx.toks.slice() }; }
function checkEq(buf, msg) {
  const c = cloneLex(buf.lex);
  Lexer.advance(c, buf.lines, { want: all(buf) });
  eq(toksOf(buf, c), Lang.lex(buf.lang, buf.lines), msg);
}

/* ------------------------------------------------------- group 1: equivalence */
const SNIPS = {
  common: ['/*', '*/', '"', "'", '`', '${', '}', '{', '(', ')', '\\', '//', '#', ' ', '\t', 'x', 'let ', '1', '/', '*', '<', '>', '|', ':', '-', '=', '\n'],
  javascript: ['`', '${', '}', '/*', '*/', '/re/g', "'"],
  typescript: ['`', '${', '}', '/*', '*/', '@dec'],
  python: ['"""', "'''", 'f"""{', '"', '#'],
  java: ['"""', '/*', '*/', '@Ann'],
  go: ['`', '/*', '*/'],
  rust: ['/*', '*/', '"', "'a", '#['],
  html: ['<script>', '</script>', '<style>', '</style>', '<!--', '-->', '<div ', '>', '"', '/>'],
  css: ['/*', '*/', '{', '}', '@media ', ':', ';', '"'],
  shell: ['<<EOF', 'EOF', '"', "'", '$(', '$X', '#'],
  dockerfile: ['RUN ', 'FROM ', '"', '\\'],
  makefile: ['all:', '\t', '$(X)', 'ifeq ', 'endif'],
  yaml: ['a: |', '  text', '- ', 'k: v', '"', '#', '---'],
  sql: ['/*', '*/', "'", '-- '],
  markdown: ['```', '~~~', '# ', '> ', '- ', '`x`', '[a](b)'],
  json: ['"', '{', '}', '[', ']', ':', 'true'],
  toml: ['[t]', 'k = ', '"', '#'],
  c: ['/*', '*/', '#include <a>', '"'],
  cpp: ['/*', '*/', '#define ', '"'],
  gitignore: ['#', '!', '*'],
  plain: ['x', ' '],
};
const WORDS = ['let a = 1;', 'x', '', '  y', 'fn main() {', '}', 'const s = "t";', '// c', 'a: b', '- item', '"q"', 'EOF', '<div>', 'end'];

function randLine(r, lang) {
  let s = '';
  for (let k = r(4); k >= 0; k--) {
    const pool = r(3) ? SNIPS[lang] || SNIPS.common : SNIPS.common;
    s += r(2) ? pool[r(pool.length)] : WORDS[r(WORDS.length)];
  }
  return s.replace(/\n/g, '');
}

// one random edit through Doc; returns a label
function randomEdit(buf, r, lang) {
  const n = buf.lines.length, y = r(n), line = buf.lines[y];
  const op = r(10);
  if (op <= 2) {   // typing: insert a snippet / char inside a line
    const pool = r(3) ? (SNIPS[lang] || SNIPS.common) : SNIPS.common, ins = pool[r(pool.length)].replace(/\n/g, '');
    const x = r(line.length + 1);
    Doc.setLine(buf, y, line.slice(0, x) + ins + line.slice(x));
    return 'type';
  }
  if (op === 3) { const x = r(line.length + 1); Doc.splice(buf, y, 1, [line.slice(0, x), line.slice(x)]); return 'newline'; }
  if (op === 4) { if (y + 1 < n) Doc.splice(buf, y, 2, [line + buf.lines[y + 1]]); else Doc.setLine(buf, y, line.slice(1)); return 'join'; }
  if (op === 5) { Doc.splice(buf, y, Math.min(n - y, 1 + r(5)), []); return 'delete block'; }
  if (op === 6) {   // removed > added replace (F1 territory)
    const del = Math.min(n - y, 2 + r(4));
    Doc.splice(buf, y, del, [randLine(r, lang)]);
    return 'replace fewer';
  }
  if (op === 7) { const k = 1 + r(6); Doc.splice(buf, y, r(2), Array.from({ length: k }, () => randLine(r, lang))); return 'paste'; }
  if (op === 8) { const next = buf.lines.map((l) => (r(4) ? l : randLine(r, lang))); Doc.replaceAll(buf, next); return 'replaceAll'; }
  Doc.setLine(buf, y, randLine(r, lang)); return 'setLine';
}

t('1 lexer equivalence: seeded fuzz over all 20 languages, incremental == batch after every edit', () => {
  for (const lang of IDS) {
    for (let s = 0; s < SEEDS; s++) {
      const r = rng(SEED * 7919 + s * 131 + IDS.indexOf(lang));
      const buf = mkBuf(lang, Array.from({ length: 3 + r(14) }, () => randLine(r, lang)));
      if (r(2)) full(buf);
      for (let e = 0; e < STEPS; e++) {
        const label = randomEdit(buf, r, lang);
        ok(Doc.verify(buf, true), lang + ' verify after ' + label);
        const m = r(4);
        if (m === 0) Lexer.advance(buf.lex, buf.lines, { to: r(buf.lines.length + 1), want: all(buf) });   // partial pass: pend frontier
        else if (m === 1) full(buf);
        else if (m === 2) toksOf(buf);   // provisional tokens must not disturb anything
        checkEq(buf, `${lang} seed ${s} step ${e} (${label})`);
      }
      full(buf);
      eq(toksOf(buf), Lang.lex(lang, buf.lines), lang + ' final');
      eq(buf.lex.states.length, buf.lines.length);
    }
  }
});

t('1b F1 regression: removed > added keeps the LAST old entries as hints', () => {
  const buf = mkBuf('javascript', ['/*', 'x', '*/', 'z', 'w']);
  full(buf);
  Doc.splice(buf, 0, 3, ['/*']);
  full(buf);
  const toks = toksOf(buf);
  eq(buf.lines, ['/*', 'z', 'w']);
  eq(toks[1], [{ cls: 'tk-com', text: 'z' }]);
  eq(toks[2], [{ cls: 'tk-com', text: 'w' }]);
  eq(toks, Lang.lex('javascript', buf.lines));
  // targeted generator: many multi-line deletes/replaces with removed > added, comments toggling
  const r = rng(SEED + 99);
  for (let s = 0; s < 400; s++) {
    const b = mkBuf('javascript', Array.from({ length: 8 + r(10) }, () => ['/*', '*/', 'a', '`', 'b /* c', 'd */', '${', '}'][r(8)]));
    full(b);
    for (let e = 0; e < 12; e++) {
      const y = r(b.lines.length), del = Math.min(b.lines.length - y, 2 + r(5));
      Doc.splice(b, y, del, r(2) ? [] : [['/*', '*/', 'q', '`'][r(4)]]);
      if (r(2)) Lexer.advance(b.lex, b.lines, { to: r(b.lines.length + 1), want: all(b) });
      checkEq(b, 'F1 gen ' + s + ':' + e);
    }
  }
});

/* ---------------------------------------------------- group 2: convergence counts */
t('2 convergence: a letter scans one line; open/close block comment counts', () => {
  const code = Array.from({ length: 50 }, (_, i) => `let v${i} = ${i};`);
  const buf = mkBuf('javascript', code);
  full(buf);
  Doc.setLine(buf, 20, 'let v20x = 20;');
  let res = Lexer.advance(buf.lex, buf.lines, { want: all(buf) });
  eq(res.scanned, 1); eq(res.changed, null);
  checkEq(buf, 'letter');
  Doc.setLine(buf, 10, '/* let v10 = 10;');
  res = Lexer.advance(buf.lex, buf.lines, { want: all(buf) });
  eq(res.scanned, 40, 'open comment scans to the end');
  ok(res.changed && res.changed.a === 11);
  Doc.setLine(buf, 20, 'let v20x = 20; */');
  res = Lexer.advance(buf.lex, buf.lines, { want: all(buf) });
  eq(res.scanned, 30, 'close comment scans from the closing line to the end');
  checkEq(buf, 'closed');
  // typing inside a comment converges at once
  Doc.setLine(buf, 15, 'let v15y = 15;');
  eq(Lexer.advance(buf.lex, buf.lines, { want: all(buf) }).scanned, 1);
  // stateless language: nothing to scan
  const j = mkBuf('json', ['{', '"a": 1', '}']);
  eq(Lexer.advance(j.lex, j.lines, {}).scanned, 0);
  Doc.setLine(j, 1, '"a": 2');
  eq(Lexer.advance(j.lex, j.lines, {}).scanned, 0);
  eq(toksOf(j), Lang.lex('json', j.lines));
});

/* ----------------------------------------------------------- group 3: slicing */
t('3 slicing with a fake clock and the pend frontier', () => {
  const n = 20000;
  const lines = Array.from({ length: n }, (_, i) => `let v${i} = ${i};`);
  const buf = mkBuf('javascript', lines);
  let clock = 0;
  const now = () => (clock += 0.2);
  let passes = 0, total = 0;
  for (;;) {
    const res = Lexer.advance(buf.lex, buf.lines, { budgetMs: 5, now });
    total += res.scanned; passes++;
    if (buf.lex.resume >= n) break;
    ok(passes < 2000);
  }
  ok(passes > 1, 'budget actually slices the pass');
  eq(total, n);
  // "/*" on line 10, pass stopped at 5000, retype
  Doc.setLine(buf, 10, '/* c');
  Lexer.advance(buf.lex, buf.lines, { to: 5000 });
  eq(buf.lex.resume, 5000); eq(buf.lex.pend, 5000);
  Doc.setLine(buf, 10, '/* cc');
  const res = Lexer.advance(buf.lex, buf.lines, { to: 5000 });
  ok(res.scanned >= 4990, 'the second pass must not converge below the frontier');
  eq(buf.lex.resume, 5000);
  Doc.setLine(buf, 10, 'let v10 = 10;');                 // comment removed again
  Lexer.advance(buf.lex, buf.lines, { want: [{ a: 0, b: n }] });
  const ref = Lang.lex('javascript', buf.lines);
  for (const y of [0, 9, 10, 11, 4999, 5000, 5001, n - 1]) eq(Lexer.line(buf.lex, buf.lines, y), ref[y], 'line ' + y);
  eq(buf.lex.pend, 0);
  // close a comment past the frontier
  Doc.setLine(buf, 10, '/* c');
  Lexer.advance(buf.lex, buf.lines, { to: 3000 });
  Doc.setLine(buf, 4000, 'x */');
  Lexer.advance(buf.lex, buf.lines, {});
  for (const y of [10, 11, 2999, 3000, 3999, 4000, 4001, n - 1]) eq(Lexer.line(buf.lex, buf.lines, y), Lang.lex('javascript', buf.lines.slice(0, 4002))[y] || Lexer.line(buf.lex, buf.lines, y));
  eq(toksOf(buf).length, n);
});

t('3b trim / count with an interval list (F4)', () => {
  const n = 12000;
  const buf = mkBuf('rust', Array.from({ length: n }, (_, i) => `let v${i} = ${i};`));
  Lexer.advance(buf.lex, buf.lines, { want: [{ a: 100, b: 200 }, { a: 9000, b: 9100 }] });
  eq(Lexer.count(buf.lex), 200);
  Lexer.trim(buf.lex, [{ a: 100, b: 200 }, { a: 9000, b: 9100 }]);
  eq(Lexer.count(buf.lex), 200);
  Lexer.trim(buf.lex, [{ a: 100, b: 150 }]);
  eq(Lexer.count(buf.lex), 50);
  Lexer.trim(buf.lex, 0, 0);
  eq(Lexer.count(buf.lex), 0);
  eq(Lexer.line(buf.lex, buf.lines, 9000), Lang.lex('rust', buf.lines.slice(8999, 9001))[1]);
  eq(Lexer.count(buf.lex), 1);
});

/* --------------------------------------------------- group 4: provisional tokens */
t('4 provisional tokens are never stored and never advance resume', () => {
  const buf = mkBuf('javascript', Array.from({ length: 300 }, (_, i) => (i === 5 ? '/*' : i === 200 ? '*/' : 'let a = 1;')));
  eq(buf.lex.resume, 0);
  const a = Lexer.line(buf.lex, buf.lines, 150);   // beyond resume: provisional, started cold
  eq(Lexer.count(buf.lex), 0); eq(buf.lex.resume, 0);
  eq(buf.lex.states.filter((s) => s !== undefined).length, 0);
  ok(Array.isArray(a));
  Lexer.advance(buf.lex, buf.lines, { to: 100 });
  eq(buf.lex.resume, 100);
  const b = Lexer.line(buf.lex, buf.lines, 150);   // started from the hint at 99 ... still not stored
  eq(Lexer.count(buf.lex), 0); eq(buf.lex.resume, 100);
  eq(b, [{ cls: 'tk-com', text: 'let a = 1;' }], 'hint carries the open comment');
  Lexer.line(buf.lex, buf.lines, 100);             // exact (y <= resume): stored
  eq(Lexer.count(buf.lex), 1);
  Lexer.advance(buf.lex, buf.lines, { want: all(buf) });
  eq(toksOf(buf), Lang.lex('javascript', buf.lines));
});

/* ------------------------------------------------------------ group 5: Doc */
t('5 Doc vs array model, MaxLen vs brute force with tabs, records, F3 trimming', () => {
  const r = rng(SEED + 5);
  for (let s = 0; s < 300; s++) {
    const model = Array.from({ length: 1 + r(12) }, () => ['', 'a', 'bb\tc', '\t\tx', 'long long line', 'é'][r(6)] + (r(3) ? '' : 'q'));
    const buf = mkBuf('plain', model);
    let seq0 = buf.doc.seq;
    const before0 = model.slice();
    for (let e = 0; e < 25; e++) {
      const y = r(model.length + 1), del = r(4);
      const ins = Array.from({ length: r(4) }, () => ['', 'a', 'x\ty', 'u'.repeat(r(30))][r(4)]);
      const d = Math.min(del, model.length - Math.min(y, model.length));
      const yy = Math.min(y, model.length);
      let want = ins;
      if (model.length - d + ins.length === 0) want = [''];
      model.splice(yy, d, ...want);
      const rec = Doc.splice(buf, y, del, ins);
      eq(buf.lines, model);
      ok(Doc.verify(buf, true));
      eq(Doc.maxCols(buf), Math.max(...model.map(vcols)));
      if (rec) ok(rec.removed + rec.added > 0);
    }
    // records replay: apply them to the first document with placeholders; every non-null entry equals the final line
    const recs = Doc.since(buf, seq0);
    ok(recs !== null);
    const view = before0.slice();
    for (const rec of recs) view.splice(rec.start, rec.removed, ...new Array(rec.added).fill(null));
    eq(view.length, buf.lines.length);
    view.forEach((v, i) => { if (v !== null) eq(v, buf.lines[i]); });
  }
  // F3: Enter at column 0 is the tightest record, same as diffRange
  const b = mkBuf('plain', ['a', 'bcd', 'e']);
  const rec = Doc.splice(b, 1, 1, ['', 'bcd']);
  eq([rec.start, rec.removed, rec.added], [1, 0, 1]);
  const pre = ['a', 'bcd', 'e'], post = b.lines.slice();
  eq(V.diffRange(pre, post), { start: 1, prevEnd: 1, nextEnd: 2 });
  // Enter at the end of a line and at the middle: the first line keeps its text or changes
  const b2 = mkBuf('plain', ['abc', 'z']);
  eq(Doc.splice(b2, 0, 1, ['abc', '']), { seq: 1, start: 1, removed: 0, added: 1 });
  const b3 = mkBuf('plain', ['abcd', 'z']);
  eq((({ start, removed, added }) => [start, removed, added])(Doc.splice(b3, 0, 1, ['ab', 'cd'])), [0, 1, 2]);
  eq(Doc.setLine(b3, 0, 'ab'), null, 'identical text is not a change');
  // never empty
  const b4 = mkBuf('plain', ['a', 'b']);
  Doc.splice(b4, 0, 2, []);
  eq(b4.lines, ['']); ok(Doc.verify(b4, true));
  Doc.replaceAll(b4, []);
  eq(b4.lines, ['']);
  eq(Doc.replaceAll(b4, ['']), null);
  // the log is bounded; since() gives null once it no longer reaches back
  const b5 = mkBuf('plain', ['a']);
  for (let i = 0; i < 400; i++) Doc.setLine(b5, 0, 'x' + i);
  eq(b5.doc.log.length, RC.LOG_MAX);
  eq(Doc.since(b5, 400), []);
  eq(Doc.since(b5, 399).length, 1);
  eq(Doc.since(b5, 100), null);
  eq(Doc.since(b5, b5.doc.seq - RC.LOG_MAX).length, RC.LOG_MAX);
  // resync after corruption
  b5.lines.push('rogue');
  ok(!Doc.verify(b5));
  const sq = b5.doc.seq;
  Doc.resync(b5);
  ok(Doc.verify(b5, true));
  eq(Doc.since(b5, sq), null);
  // a huge insert keeps array identity and every derived structure aligned
  const b6 = mkBuf('javascript', ['a', 'b']);
  const ref = b6.lines;
  Doc.splice(b6, 1, 0, Array.from({ length: 30000 }, (_, i) => 'l' + i));
  ok(b6.lines === ref); eq(b6.lines.length, 30002); ok(Doc.verify(b6, true));
  eq(b6.lex.states.length, 30002);
  Doc.splice(b6, 0, 29000, []);
  eq(b6.lines.length, 1002); ok(Doc.verify(b6, true));
});

t('5b MaxLen shrink: last longest line shortened or deleted', () => {
  const buf = mkBuf('plain', ['aa', 'bbbbbb', 'c', 'dddddd']);
  eq(Doc.maxCols(buf), 6);
  Doc.setLine(buf, 1, 'b'); eq(Doc.maxCols(buf), 6);
  Doc.setLine(buf, 3, 'd'); eq(Doc.maxCols(buf), 2);
  Doc.splice(buf, 0, 1, []); eq(Doc.maxCols(buf), 1);
  Doc.setLine(buf, 0, '\tx'); eq(Doc.maxCols(buf), 9);
  eq(vcols('ab\tc'), 9); eq(vcols('\t'), 8); eq(vcols('abcdefgh\t'), 16); eq(vcols(''), 0);
});

t('5c selection remap through composed records follows the text (F2)', () => {
  const r = rng(SEED + 55);
  for (let s = 0; s < 600; s++) {
    const buf = mkBuf('plain', Array.from({ length: 4 + r(10) }, (_, i) => 'unique-' + i + '-' + 'x'.repeat(r(8))));
    const y0 = r(buf.lines.length), tag = buf.lines[y0];
    const sel = { ax: r(tag.length + 1), ay: y0, hx: r(tag.length + 1), hy: y0 };
    const seq0 = buf.doc.seq;
    for (let e = 1 + r(5); e > 0; e--) {
      const y = r(buf.lines.length + 1), del = r(3);
      Doc.splice(buf, y, del, Array.from({ length: r(3) }, (_, i) => 'new-' + s + '-' + e + '-' + i));
    }
    const at = buf.lines.indexOf(tag);
    if (at < 0) continue;
    const out = V.mapSelRecs(sel, Doc.since(buf, seq0), buf.lines);
    eq(out.ay, at); eq(out.hy, at);
    eq(out.ax, Math.min(sel.ax, tag.length));
  }
});

/* -------------------------------------------------------- group 6: geometry */
t('6 geometry invariants', () => {
  const cw = 8.1;
  const g = (n) => RC.gutterWidth(n, cw);
  eq(g(1), 44); eq(g(999), 44); ok(g(1000) > g(999)); eq(g(9999), g(1000)); ok(g(10000) > g(9999)); eq(g(99999), g(10000)); ok(g(100000) > g(99999));
  ok(g(99999) < g(100000) && g(100000) - g(99999) === Math.ceil(6 * cw) - Math.ceil(5 * cw));
  // visibleRange / windowFor
  const r = rng(SEED + 6);
  for (let k = 0; k < 2000; k++) {
    const m = { n: 1 + r(100000), lh: 22, padTop: 10, codeTop: r(2) ? 28 : 0, vh: 100 + r(900) };
    m.sTop = r(m.n * 22 + 200);
    const v = RC.visibleRange(m);
    ok(v.a >= 0 && v.a <= v.b && v.b <= m.n);
    if (v.a < v.b) {
      const first = m.codeTop + m.padTop + v.a * m.lh, last = m.codeTop + m.padTop + (v.b - 1) * m.lh;
      ok(first < m.sTop + m.vh && last + m.lh > m.sTop, 'range intersects the viewport');
    }
    const w = RC.windowFor(v, { n: m.n, screenLines: Math.ceil(m.vh / m.lh) });
    ok(w.first >= 0 && w.last <= m.n && w.first <= v.a && w.last >= v.b, 'window contains visible');
    ok(w.last - w.first <= Math.max(400, (v.b - v.a) + 40));
    ok(w.last - w.first <= 3 * Math.ceil(m.vh / m.lh) + 4);
    // hysteresis: a window that still holds visible +/- half a screen is kept
    const same = RC.windowFor(v, { n: m.n, screenLines: Math.ceil(m.vh / m.lh), cur: w });
    eq(same, w);
  }
  // docSize
  const sz = RC.docSize({ n: 1000, lh: 22, cw: 8, maxLen: 100, gw: 51, vw: 600, padTop: 10, padBottom: 120 });
  eq(sz.h, 10 + 22000 + 120); eq(sz.w, 51 + 800 + 24);
  eq(RC.docSize({ n: 1, lh: 22, cw: 8, maxLen: 1, gw: 44, vw: 600, padTop: 10, padBottom: 120 }).w, 600);
  eq(RC.docSize({ n: 1, lh: 22, cw: 8, maxLen: 1e9, gw: 44, vw: 600, padTop: 10, padBottom: 120 }).w, 16000000);
  // hit round trip
  for (let k = 0; k < 2000; k++) {
    const lines = Array.from({ length: 1 + r(40) }, () => 'x'.repeat(r(30)));
    const geo = { padTop: 10, lh: 22, cw, gw: 44 + r(30), n: lines.length };
    const codeRect = { left: r(200) - 100, top: r(500) - 250 };
    const y = r(lines.length), x = r(lines[y].length + 1);
    const p = RC.hit({ ...geo, codeRect, lineLen: (yy) => lines[yy].length, clientX: codeRect.left + geo.gw + x * cw + (r(7) - 3) * 0.1, clientY: codeRect.top + geo.padTop + y * geo.lh + r(22) });
    eq(p, { x, y });
    const far = RC.hit({ ...geo, codeRect, lineLen: (yy) => lines[yy].length, clientX: -1e6, clientY: 1e6 });
    eq(far, { x: 0, y: lines.length - 1 });
  }
  // revealScroll: applying the result puts the caret inside the viewport
  for (let k = 0; k < 3000; k++) {
    const o = { line: r(5000), col: r(200), sTop: r(100000), sLeft: r(3000), vw: 400 + r(800), vh: 200 + r(600), codeTop: r(2) * 28, padTop: 10, lh: 22, cw, gw: 51 };
    const out = RC.revealScroll(o);
    const top = out.top === null ? o.sTop : out.top, left = out.left === null ? o.sLeft : out.left;
    const yTop = o.codeTop + o.padTop + o.line * o.lh;
    ok(yTop >= top - 0.001, 'line top inside');
    ok(yTop + o.lh <= top + o.vh + 0.001, 'line bottom inside');
    const xL = o.gw + o.col * o.cw;
    ok(xL >= left + o.gw - 8.001 || left === 0, 'caret right of gutter');
    ok(xL <= left + o.vw + 0.001, 'caret inside width');
  }
  const cen = RC.revealScroll({ line: 100, col: 0, sTop: 0, sLeft: 0, vw: 800, vh: 400, codeTop: 0, padTop: 10, lh: 22, cw, gw: 51, mode: 'center' });
  eq(cen.top, Math.round(10 + 2200 - (400 - 22) / 2));
  // selRects
  const lines = ['abc', '', 'defgh', 'i'];
  const rects = RC.selRects({ ax: 1, ay: 0, hx: 2, hy: 2 }, 0, 10, (y) => lines[y].length, { lh: 22, cw: 8, gw: 44, padTop: 10 });
  eq(rects.map((q) => [q.left, q.top, q.width]), [[52, 10, 16], [44, 32, 4.8], [44, 54, 16]]);
  eq(RC.selRects({ ax: 2, ay: 2, hx: 1, hy: 0 }, 1, 2, (y) => lines[y].length, { lh: 22, cw: 8, gw: 44, padTop: 10 }).length, 1);
  eq(RC.selRects({ ax: 1, ay: 1, hx: 1, hy: 1 }, 0, 4, (y) => lines[y].length, { lh: 22, cw: 8, gw: 44, padTop: 10 }), []);
  // planSplice: applying the plan reproduces the new window
  for (let k = 0; k < 5000; k++) {
    const first = r(50), count = r(40), nf = r(60), nc = r(40);
    const p = RC.planSplice(first, count, nf, nc);
    const nodes = Array.from({ length: count }, (_, i) => first + i);
    const res = nodes.slice(p.dropHead, count - p.dropTail);
    const out = [];
    for (let i = 0; i < p.addHead; i++) out.push(-1);
    out.push(...res);
    for (let i = 0; i < p.addTail; i++) out.push(-1);
    eq(out.length, nc);
    eq(p.shift, nf - first);
    out.forEach((v, i) => { if (v !== -1) eq(v, nf + i, 'recycled node keeps its line'); });
    eq(out.filter((v) => v !== -1).length, nc - p.addHead - p.addTail);
  }
});

t('6b cloneState / eqState on every language state', () => {
  for (const id of IDS) {
    const a = Lang.LANGS[id].init(), b = RC.cloneState(a);
    ok(RC.eqState(a, b));
    if (a && typeof a === 'object') ok(a !== b);
  }
  ok(!RC.eqState({ a: 1 }, { a: 2 })); ok(!RC.eqState([1], [1, 2])); ok(!RC.eqState({ a: null }, { a: {} })); ok(!RC.eqState({ a: 1 }, { b: 1 })); ok(RC.eqState({ a: [{ b: 1 }] }, { a: [{ b: 1 }] }));
});

/* ------------------------------------------- group 8: grep gate (F10), no direct mutation */
t('8 no direct buf.lines mutation outside render.js', () => {
  const GATE = /\.lines\s*(\[[^\]]+\]\s*(=(?![=>])|\+=|\|\|=)|\.(splice|push|unshift|pop|shift|sort|reverse|fill)\b|\.length\s*=(?!=)|\s*=(?![=>]))/;
  // the gate itself must catch every listed operator and ignore reads
  for (const bad of ['buf.lines[y] = a;', 'buf.lines[y] += a;', 'buf.lines[y] ||= a;', 'buf.lines.splice(1, 2);', 'buf.lines.push(a);', 'buf.lines.unshift(a);',
    'buf.lines.pop();', 'buf.lines.shift();', 'buf.lines.sort();', 'buf.lines.reverse();', 'buf.lines.fill(0);', 'buf.lines.length = 0;', 'active.lines = r.lines;']) ok(GATE.test(bad), 'gate misses: ' + bad);
  for (const good of ['const a = buf.lines[y];', 'if (buf.lines.length === 1) {}', 'buf.lines.slice(1)', 'x(buf.lines[y] == 2)', 'buf.lines.map((l) => l)', 'a.lines.length >= 2', 'f(l => l.lines => 1)']) ok(!GATE.test(good), 'gate flags a read: ' + good);
  // complete.js keeps private copies of the lines in its index and in a snippet session; those are not the buffer
  const PRIVATE = /\b(idx|s)\.lines\b/;
  for (const f of ['engine', 'app', 'complete', 'split']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'web', f + '.js'), 'utf8').split('\n');
    src.forEach((l, i) => {
      if (/^\s*\/\//.test(l)) return;
      if (GATE.test(l) && !(f === 'complete' && PRIVATE.test(l))) assert.fail(`${f}.js:${i + 1} mutates lines directly: ${l.trim()}`);
    });
    checks++;
  }
});

/* ------------------------------------------------------------ group 7: perf */
{
  const n = 100000;
  const lines = Array.from({ length: n }, (_, i) => `  const v${i} = fn(${i}, "s${i}"); // c`);
  const buf = mkBuf('javascript', lines);
  let t0 = process.hrtime.bigint();
  Lexer.advance(buf.lex, buf.lines, {});
  const lexMs = Number(process.hrtime.bigint() - t0) / 1e6;
  t0 = process.hrtime.bigint();
  const K = 2000;
  for (let i = 0; i < K; i++) { Doc.setLine(buf, 50000, `  const v = ${i};`); Lexer.advance(buf.lex, buf.lines, { to: 50040, want: [{ a: 50000, b: 50040 }] }); }
  const typeUs = Number(process.hrtime.bigint() - t0) / 1e3 / K;
  t0 = process.hrtime.bigint();
  for (let i = 0; i < 200; i++) { Doc.splice(buf, 50000, 1, ['', buf.lines[50000]]); Doc.splice(buf, 50000, 2, [buf.lines[50001]]); }
  const enterUs = Number(process.hrtime.bigint() - t0) / 1e3 / 400;
  console.log(`perf (100,000 lines JS): full lex ${lexMs.toFixed(0)} ms, letter edit+advance ${typeUs.toFixed(1)} us, Enter/join splice ${enterUs.toFixed(1)} us`);
}

console.log(`rendertest: ${groups} groups, ${checks} checks passed (seed ${SEED}, ${SEEDS} seeds/lang)`);
