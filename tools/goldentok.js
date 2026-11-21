// Generates tools/golden/tokens.json from the ORIGINAL whole-buffer tokenizers in git HEAD web/engine.js.
// Run once, before the scanners move to web/lang.js; never regenerate from a modified engine.
// Usage: node tools/goldentok.js [gitRef=HEAD] [out=tools/golden/tokens.json]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const ref = process.argv[2] || 'HEAD';
const out = process.argv[3] || path.join(__dirname, 'golden', 'tokens.json');
const src = execFileSync('git', ['show', ref + ':web/engine.js'], { cwd: root, maxBuffer: 1 << 26 }).toString();
const a = src.indexOf('  const RUST_KW');
const b = src.indexOf('  // keyword lists shared with the tokenizers');
if (a < 0 || b < 0) throw new Error('markers not found in ' + ref + ':web/engine.js');
const TOKENIZERS = new Function(src.slice(a, b) + '\nreturn TOKENIZERS;')();

const dir = path.join(__dirname, 'golden', 'inputs');
const res = {};
function run(file, rel) {
  const lang = path.basename(file, '.txt').split('-')[0];
  if (!TOKENIZERS[lang]) throw new Error('no tokenizer for ' + rel);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  res[rel] = { lang, tokens: TOKENIZERS[lang](lines) };
}
for (const f of fs.readdirSync(dir).sort()) if (f.endsWith('.txt')) run(path.join(dir, f), f);
const ex = path.join(dir, '_extra');
for (const f of fs.readdirSync(ex).sort()) if (f.endsWith('.txt')) run(path.join(ex, f), '_extra/' + f);
fs.writeFileSync(out, JSON.stringify(res));
console.log('golden', Object.keys(res).length, 'fixtures ->', path.relative(root, out));
