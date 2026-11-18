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
console.log(fail ? `FAIL: ${fail} pair(s) below 4.5` : 'OK: all pairs >= 4.5 (* = exempt black on dark)');
process.exit(fail ? 1 : 0);
