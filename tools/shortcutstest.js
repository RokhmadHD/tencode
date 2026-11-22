#!/usr/bin/env node
/* Guards the Settings > Keyboard shortcuts list against drift from the KB table.
   Pure source inspection: no DOM, no browser. Run: node tools/shortcutstest.js */

const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');

function literalAfter(marker) {
  const start = src.indexOf(marker);
  if (start < 0) throw new Error(`not found: ${marker}`);
  let open = -1;
  for (let i = start + marker.length; i < src.length; i++) {
    if (src[i] === '{' || src[i] === '[') { open = i; break; }
  }
  if (open < 0) throw new Error(`no literal after: ${marker}`);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  throw new Error(`unbalanced literal: ${marker}`);
}

const KB = eval(`(${literalAfter('const KB = ')})`);
const GROUPS = eval(`(${literalAfter('const SHORTCUT_GROUPS = ')})`);

let fail = 0;
function check(name, ok, detail) {
  if (ok) console.log(`ok   ${name}`);
  else { fail++; console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
}

const linux = Object.keys(KB.linux);
const mac = Object.keys(KB.mac);

check('KB has both platforms', !!KB.linux && !!KB.mac);
check('platform key sets match', linux.length === mac.length && linux.every((k) => k in KB.mac),
  `${linux.length} vs ${mac.length}`);

const listed = GROUPS.flatMap(([, items]) => items.map(([k]) => k));
const dupes = listed.filter((k, i) => listed.indexOf(k) !== i);
check('no duplicate entries', dupes.length === 0, dupes.join(', '));

const unknown = listed.filter((k) => !(k in KB.linux));
check('every listed key exists in KB', unknown.length === 0, unknown.join(', '));

const missing = linux.filter((k) => !listed.includes(k));
check('every KB key is listed', missing.length === 0, missing.join(', '));

const emptyLabels = GROUPS.flatMap(([, items]) => items.filter(([, label]) => !label || !label.trim()));
check('every entry has a label', emptyLabels.length === 0);

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} shortcuts: ${listed.length} entries, ${GROUPS.length} groups, ${linux.length} KB keys`);
process.exit(fail === 0 ? 0 : 1);
