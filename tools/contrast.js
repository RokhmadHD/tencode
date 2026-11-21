#!/usr/bin/env node
// WCAG contrast check of the 16 terminal ANSI colors against --bg-editor, per theme.
// Usage: node tools/contrast.js   (exit 1 when a pair is < 4.5, except --term-black on dark themes)
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '..', 'web', 'tokens.css'), 'utf8');

const THEMES = ['dark', 'light', 'midnight', 'nord', 'rose', 'forest', 'graphite', 'dawn'];
const NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

function block(theme) {
  const sel = theme === 'dark' ? ':root, [data-pv="dark"]' : `[data-theme="${theme}"], [data-pv="${theme}"]`;
  const i = css.indexOf(sel + ' {');
  if (i < 0) throw new Error('no block for ' + theme);
  return css.slice(i, css.indexOf('\n}', i));
}
const hex = (b, k) => {
  const m = new RegExp(`--${k}:\\s*(#[0-9a-fA-F]{6})`).exec(b);
  if (!m) throw new Error('missing --' + k);
  return m[1];
};
const lum = (h) => {
  const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

let fail = 0;
for (const t of THEMES) {
  const b = block(t);
  const bg = hex(b, 'bg-editor');
  const dark = lum(bg) < 0.3;
  const cells = [];
  for (const pre of ['term-', 'term-bright-']) {
    for (const n of NAMES) {
      const c = hex(b, pre + n);
      const r = ratio(c, bg);
      const exempt = pre === 'term-' && n === 'black' && dark;
      const bad = r < 4.5 && !exempt;
      if (bad) fail++;
      cells.push(`${pre === 'term-' ? '' : 'b.'}${n}=${r.toFixed(1)}${bad ? '!' : exempt ? '*' : ''}`);
    }
  }
  console.log(t.padEnd(9), bg, cells.join(' '));
}
// autocomplete popup (#ac-pop): matched chars (accent), detail text (muted) and label (text) on the popup
// background and on the selected row (--accent-soft composited over --bg-elevated)
const hex8 = (b, k) => {
  const m = new RegExp(`--${k}:\\s*#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?\\b`).exec(b);
  if (!m) throw new Error('missing --' + k);
  return { rgb: '#' + m[1], a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
};
const over = (top, a, bot) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(top.slice(i, i + 2), 16) * a + parseInt(bot.slice(i, i + 2), 16) * (1 - a)).toString(16).padStart(2, '0')).join('');
console.log('popup');
for (const t of THEMES) {
  const b = block(t);
  const el = hex(b, 'bg-elevated');
  const soft = hex8(b, 'accent-soft');
  const selBg = over(soft.rgb, soft.a, el);
  const acc = hex(b, 'accent'), mut = hex(b, 'text-muted'), txt = hex(b, 'text');
  // CSS: .ac-lab b { color: color-mix(in srgb, var(--accent) 65%, var(--text)) } (tokens only; --accent alone misses 4.5 on light themes)
  const hi = over(txt, 0.35, acc);
  const pairs = { 'hi/pop': [hi, el], 'hi/sel': [hi, selBg], 'text/pop': [txt, el], 'text/sel': [txt, selBg], 'icon-muted/pop (>=3)': [mut, el] };
  const cells = [];
  for (const [k, [fg, bg]] of Object.entries(pairs)) {
    const r = ratio(fg, bg);
    const bad = r < (k.startsWith('icon') ? 3 : 4.5);
    if (bad) fail++;
    cells.push(`${k}=${r.toFixed(1)}${bad ? '!' : ''}`);
  }
  console.log(t.padEnd(9), cells.join(' '));
}
// git diff overlay: tokens.css derives --diff-add-bg / --diff-del-bg as 16% git-new / error over the editor
// background and --diff-hunk-bg = --accent-soft. Code text and line numbers on those rows.
console.log('diff');
for (const t of THEMES) {
  const b = block(t);
  const ed = hex(b, 'bg-editor');
  const addBg = over(hex(b, 'git-new'), 0.16, ed), delBg = over(hex(b, 'error'), 0.16, ed);
  const soft = hex8(b, 'accent-soft');
  const hunkBg = over(soft.rgb, soft.a, ed);
  const txt = hex(b, 'text'), mut = hex(b, 'text-muted');
  const pairs = {
    'text/add': [txt, addBg], 'text/del': [txt, delBg], 'text/ctx': [txt, ed],
    'hunk/text': [txt, hunkBg], 'lineno/add (>=3)': [mut, addBg], 'lineno/del (>=3)': [mut, delBg],
  };
  const cells = [];
  for (const [k, [fg, bg]] of Object.entries(pairs)) {
    const r = ratio(fg, bg);
    const bad = r < (k.includes('>=3') ? 3 : 4.5);
    if (bad) fail++;
    cells.push(`${k}=${r.toFixed(1)}${bad ? '!' : ''}`);
  }
  console.log(t.padEnd(9), cells.join(' '));
}
// editor gutter markers (--gutter-add/mod/del alias --git-new/--git-mod/--error): non-text contrast >= 3 (WCAG 1.4.11)
// against --bg-editor; they are 3 px wide shapes, so check the aliases are still plain var() references too.
console.log('gutter');
const aliases = { 'gutter-add': 'git-new', 'gutter-mod': 'git-mod', 'gutter-del': 'error' };
for (const [tok, src] of Object.entries(aliases)) {
  if (!new RegExp(`--${tok}:\\s*var\\(--${src}\\)`).test(css)) { fail++; console.log(`--${tok} must be var(--${src})!`); }
}
for (const t of THEMES) {
  const b = block(t);
  const ed = hex(b, 'bg-editor');
  const cells = [];
  for (const [tok, src] of Object.entries(aliases)) {
    const r = ratio(hex(b, src), ed);
    const bad = r < 3;
    if (bad) fail++;
    cells.push(`${tok}=${r.toFixed(1)}${bad ? '!' : ''}`);
  }
  console.log(t.padEnd(9), cells.join(' '));
}
console.log(fail ? `FAIL: ${fail} pair(s) below 4.5` : 'OK: all pairs >= 4.5 (* = exempt black on dark)');
process.exit(fail ? 1 : 0);
