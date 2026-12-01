/* ==========================================================================
   complete.js — autocomplete core (no DOM): per-buffer word index kept in sync
   by content diff, fuzzy ranking, snippet table / parser / expander and the
   tabstop session model. UMD: module.exports in Node (tools/completetest.js),
   window.Complete in the app. The popup and key handling live in engine.js.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./viewsync.js'));
  else root.Complete = factory(root.ViewSync);
})(typeof self !== 'undefined' ? self : this, function (ViewSync) {
  'use strict';

  // mirrors INDEX_SOFT / INDEX_HARD / LINE_CAP of engine.js (completetest.js asserts they match)
  const LIMITS = { soft: 2000, hard: 10000, lineCap: 2000 };
  const CHUNK = 400;          // lines per scan slice, and the largest window sync scans inline
  const MAX_SCAN = 20000;     // unique words looked at per query
  const MIN_WORD = 3;
  const hasWin = typeof window !== 'undefined';
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  /* ------------------------------------------------------ snippet providers (extension API) */
  const snippetProviders = [];
  function addSnippetProvider(id, provider) {
    if (!id || typeof id !== 'string') { console.warn('Complete.addSnippetProvider: invalid id'); return { dispose: () => {} }; }
    if (!provider || typeof provider.provideSnippets !== 'function') { console.warn('Complete.addSnippetProvider: provider must have provideSnippets method'); return { dispose: () => {} }; }
    const entry = { id, provider };
    snippetProviders.push(entry);
    return { dispose: () => { const i = snippetProviders.indexOf(entry); if (i >= 0) snippetProviders.splice(i, 1); } };
  }

  /* ------------------------------------------------------------- words */

  const RULES = new Map();
  const DASH = new Set(['css', 'html', 'yaml', 'shell', 'dockerfile', 'makefile', 'gitignore']);
  function wordRules(lang) {
    let r = RULES.get(lang);
    if (r) return r;
    const dollar = lang === 'javascript' || lang === 'typescript' ? '$' : '';
    const dash = DASH.has(lang) ? '-' : '';
    r = {
      start: new RegExp(`^[A-Za-z_${dollar ? '\\$' : ''}]$`),
      part: new RegExp(`^[A-Za-z0-9_${dollar ? '\\$' : ''}${dash}]$`),
      scan: new RegExp(`[A-Za-z_${dollar ? '\\$' : ''}][A-Za-z0-9_${dollar ? '\\$' : ''}${dash}]*`, 'g'),
    };
    RULES.set(lang, r);
    return r;
  }

  // words of one line; null = line too long to index
  function scanLine(line, rules) {
    if (line.length > LIMITS.lineCap) return null;
    const m = line.match(rules.scan);
    if (!m) return [];
    const out = [];
    for (let i = 0; i < m.length; i++) if (m[i].length >= MIN_WORD) out.push(m[i]);
    return out;
  }

  /* ------------------------------------------------------------- index
     lw[y]: string[] (scanned) | null (line skipped) | undefined (not scanned yet).
     idx.lines is a reference copy of buf.lines; lw[y] always describes idx.lines[y]. */

  function addWords(idx, arr, d) {
    const words = idx.words;
    for (let i = 0; i < arr.length; i++) {
      const w = arr[i];
      const e = words.get(w);
      if (d > 0) { if (e) e.n++; else words.set(w, { n: 1, lc: w.toLowerCase() }); }
      else if (e && --e.n <= 0) words.delete(w);
    }
  }

  function scanLines(idx, from, to) {
    const rules = wordRules(idx.lang);
    for (let y = from; y < to; y++) {
      if (idx.lw[y] !== undefined) continue;
      const arr = scanLine(idx.lines[y], rules);
      idx.lw[y] = arr;
      if (arr) addWords(idx, arr, 1);
    }
  }

  function markSkip(idx) {
    idx.skip = true; idx.ready = false;
    idx.lw = []; idx.words = new Map(); idx.scan = 0;
    idx.lines = [];
  }

  // one chunk of the background scan; true while lines remain
  function step(idx, budget = 8) {
    if (idx.skip || idx.ready) return false;
    const t0 = now();
    const n = idx.lines.length;
    let done = 0;
    while (idx.scan < n && done < CHUNK) {
      scanLines(idx, idx.scan, idx.scan + 1);
      idx.scan++; done++;
      if ((done & 31) === 0 && now() - t0 > budget) break;
    }
    if (idx.scan >= n) { idx.ready = true; return false; }
    return true;
  }

  function schedule(idx) {
    if (!hasWin || idx.timer || idx.ready || idx.skip) return;
    const run = () => { idx.timer = 0; if (step(idx)) schedule(idx); };
    idx.timer = 1;
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 200 });
    else setTimeout(run, 16);
  }

  function reset(idx, lines) {
    idx.lines = lines.slice();
    idx.lw = new Array(lines.length);
    idx.words = new Map();
    idx.scan = 0; idx.ready = false; idx.skip = false;
    if (lines.length > LIMITS.hard) { markSkip(idx); return; }
    if (lines.length <= LIMITS.soft) { scanLines(idx, 0, lines.length); idx.scan = lines.length; idx.ready = true; }
    else { step(idx); schedule(idx); }
  }

  function createIndex(buf) {
    const idx = { lang: buf.lang, lines: [], lw: [], words: new Map(), scan: 0, ready: false, skip: false, timer: 0 };
    idx.step = (budget) => step(idx, budget);
    reset(idx, buf.lines);
    return idx;
  }

  function setLang(idx, lang) {
    if (!idx || idx.lang === lang) return;
    idx.lang = lang;
    if (!idx.skip) reset(idx, idx.lines);
  }

  // bring the index in line with buf.lines; cost = n pointer compares + the changed lines
  function sync(buf) {
    const idx = buf.idx;
    if (!idx || idx.skip) return idx;
    const lines = buf.lines;
    if (lines.length > LIMITS.hard) { markSkip(idx); return idx; }
    const ch = ViewSync.diffRange(idx.lines, lines);
    if (!ch) return idx;
    const { start, prevEnd, nextEnd } = ch;
    const lw = idx.lw;
    for (let y = start; y < prevEnd; y++) { const a = lw[y]; if (Array.isArray(a)) addWords(idx, a, -1); }
    const delta = nextEnd - prevEnd;
    const fresh = new Array(nextEnd - start);
    if (nextEnd - start > CHUNK) {                 // big window (paste): leave it to the chunked scanner
      idx.lw = lw.slice(0, start).concat(fresh, lw.slice(prevEnd));
      idx.lines = lines.slice();
      idx.scan = Math.min(idx.scan, start);
      idx.ready = false;
      schedule(idx);
      return idx;
    }
    lw.splice(start, prevEnd - start, ...fresh);
    idx.lines = lines.slice();
    let scan = idx.ready ? lines.length : idx.scan;   // a finished index has no unscanned tail
    if (!idx.ready && start < scan) scan = Math.max(start, Math.min(scan + delta, lines.length));
    idx.scan = scan;
    const to = Math.min(nextEnd, scan);            // lines at or past the scan pointer stay for the scanner
    if (to > start) scanLines(idx, start, to);
    idx.ready = scan >= lines.length;
    if (!idx.ready) schedule(idx);
    return idx;
  }

  /* ---------------------------------------------------------- keywords */

  let KW = {};
  function setKeywords(map) {
    const out = {};
    for (const k of Object.keys(map || {})) if (map[k] instanceof Set) out[k] = [...map[k]].filter((w) => w.length >= 1);
    KW = out;
  }

  /* ----------------------------------------------------------- ranking */

  const isUp = (c) => c >= 'A' && c <= 'Z';
  const isLow = (c) => c >= 'a' && c <= 'z';
  const isDig = (c) => c >= '0' && c <= '9';
  function boundary(s, j) {
    if (j === 0) return true;
    const p = s[j - 1], c = s[j];
    if (p === '_' || p === '-' || p === '.' || p === '$') return true;
    if (isUp(c) && (isLow(p) || isDig(p))) return true;
    return isDig(c) !== isDig(p);
  }

  // positions of q in label for the best tier: 3 prefix, 2 subword starts, 1 subsequence; null = no match
  function match(q, label, lc, wantPos) {
    const n = q.length, m = label.length;
    if (n === 0) return { tier: 0, pos: [], gap: 0 };
    if (n > m) return null;
    const ql = q.toLowerCase();
    if (lc.startsWith(ql)) {
      let pos = null;
      if (wantPos) { pos = []; for (let i = 0; i < n; i++) pos.push(i); }
      return { tier: 3, pos, gap: 0 };
    }
    for (let tier = 2; tier >= 1; tier--) {
      const pos = [];
      let j = 0, gap = 0, last = -1, ok = true;
      for (let i = 0; i < n && ok; i++) {
        const c = ql[i];
        let f = -1;
        for (; j < m; j++) if (lc[j] === c && (tier === 1 || boundary(label, j) || j === last + 1)) { f = j; break; }
        if (f < 0) { ok = false; break; }
        gap += f - last - 1; last = f; j = f + 1; pos.push(f);
      }
      if (ok) return { tier, pos: wantPos ? pos : null, gap };
    }
    return null;
  }

  // allocation-free rating: -1 = no match, else tier*10000 + s (s in 0..999); empty query = 0
  function rate(q, ql, label, lc) {
    const n = q.length, m = label.length;
    if (n === 0) return 0;
    if (n > m) return -1;
    let tier = 0, gap = 0, same = 0;
    if (lc.startsWith(ql)) {
      tier = 3;
      for (let i = 0; i < n; i++) if (label[i] === q[i]) same++;
    } else {
      for (let t = 2; t >= 1 && !tier; t--) {
        let j = 0, last = -1, g = 0, sm = 0, ok = true;
        for (let i = 0; i < n; i++) {
          const c = ql[i];
          let f = -1;
          for (; j < m; j++) if (lc[j] === c && (t === 1 || j === last + 1 || boundary(label, j))) { f = j; break; }
          if (f < 0) { ok = false; break; }
          g += f - last - 1; last = f; j = f + 1;
          if (label[f] === q[i]) sm++;
        }
        if (ok) { tier = t; gap = g; same = sm; }
      }
      if (!tier) return -1;
    }
    let s = 500 + (100 * same) / n - Math.min(300, gap * 3) - 0.5 * m;
    s = s < 0 ? 0 : s > 999 ? 999 : s;
    return tier * 10000 + s;
  }

  // score(query,label) -> null | {tier, s}
  function score(q, label, lc) {
    const v = rate(q, q.toLowerCase(), label, lc || label.toLowerCase());
    if (v < 0) return null;
    const tier = Math.floor(v / 10000);
    return { tier, s: v - tier * 10000 };
  }
  function positions(q, label) {
    const r = match(q, label, label.toLowerCase(), true);
    return r ? r.pos : [];
  }

  // identifier prefix left of x (html: a lone '!' on the line is the skeleton snippet)
  function prefixAt(lang, line, x) {
    if (lang === 'html' && line.slice(0, x).trim() === '!') return { start: line.indexOf('!'), prefix: '!' };
    const part = wordRules(lang).part;
    let i = x;
    while (i > 0 && part.test(line[i - 1])) i--;
    return { start: i, prefix: line.slice(i, x) };
  }

  /* ------------------------------------------------------------- query */

  // ctx = { buf, buffers, y, x, query, opts: {snippets}, recent: string[] (most recent first), manual }
  function query(ctx) {
    const { buf, query: q, y, x } = ctx;
    const buffers = ctx.buffers || [buf];
    const opts = ctx.opts || {};
    for (const b of buffers) sync(b);
    const idx = buf.idx;
    const rules = wordRules(buf.lang);
    const kws = KW[buf.lang] || [];
    const snips = opts.snippets ? (SNIPPETS[buf.lang] || []) : [];
    const snipSet = new Set(snips.map((s) => s.label));
    const kwSet = new Set(kws);

    // the word being typed (prefix + the identifier chars right of the caret) does not suggest itself
    let caretWord = '';
    if (idx && !idx.skip && Array.isArray(idx.lw[y])) {
      const line = buf.lines[y];
      let j = x;
      while (j < line.length && rules.part.test(line[j])) j++;
      const w = line.slice(x - q.length, j);
      if (w.length >= MIN_WORD && idx.lw[y].includes(w)) caretWord = w;
    }

    const rec = new Map();
    const recent = ctx.recent || [];
    for (let i = 0; i < recent.length && i < 50; i++) if (!rec.has(recent[i])) rec.set(recent[i], 300 * (1 - i / 50));

    // proximity: nearest occurrence within 300 lines of the caret, one pass
    const prox = new Map();
    if (idx && !idx.skip) {
      const lw = idx.lw, n = lw.length;
      for (let d = 0; d <= 300; d++) {
        const a = y - d, b = y + d;
        if (a >= 0 && a < n && Array.isArray(lw[a])) for (const w of lw[a]) if (!prox.has(w)) prox.set(w, d);
        if (d && b < n && Array.isArray(lw[b])) for (const w of lw[b]) if (!prox.has(w)) prox.set(w, d);
        if (a < 0 && b >= n) break;
      }
    }

    const hasRec = rec.size > 0;
    const q0 = q ? q[0].toLowerCase() : '';
    const ql = q.toLowerCase();
    let out = [];
    let thr = -Infinity;
    const KR = { word: 0, keyword: 1, snippet: 2 };
    const cmp = (a, b) => b.score - a.score || KR[a.kind] - KR[b.kind] || a.label.length - b.label.length || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0);
    const trim = () => { out.sort(cmp); out.length = 50; thr = out[49].score; };
    // true = label matches the query (even when it did not make the cut)
    const push = (label, kind, detail, lc, extra, body) => {
      if (q0 && lc.indexOf(q0) < 0) return false;
      const base = q ? rate(q, ql, label, lc) : 0;
      if (base < 0) return false;
      const sc = base + (hasRec ? rec.get(label) || 0 : 0) + (extra || 0);
      if (sc < thr) return true;
      out.push({ label, kind, detail, body, score: sc });
      if (out.length >= 300) trim();
      return true;
    };

    for (const s of snips) {
      if (s.label === '!' && q !== '!') continue;
      push(s.label, 'snippet', 'snippet', s.label.toLowerCase(), 0, s.body);
    }
    for (const { provider } of snippetProviders) {
      let ext;
      try { ext = provider.provideSnippets({ lang: buf.lang, path: buf.path }); } catch (e) { continue; }
      if (!Array.isArray(ext)) continue;
      for (const s of ext) {
        if (!s || typeof s.label !== 'string' || typeof s.body !== 'string') continue;
        push(s.label, 'snippet', 'snippet', s.label.toLowerCase(), 0, s.body);
      }
    }
    for (const w of kws) if (!snipSet.has(w)) push(w, 'keyword', 'keyword', w.toLowerCase(), 0);

    const multi = buffers.length > 1;
    const seen = multi ? new Set() : null;
    let scanned = 0;
    const eat = (map, cur, name) => {
      for (const [w, e] of map) {
        if (++scanned > MAX_SCAN) return;
        if (q0 && e.lc.indexOf(q0) < 0) continue;
        if (kwSet.has(w) || snipSet.has(w) || (!cur && seen.has(w))) continue;
        if (cur) {
          const cnt = e.n - (w === caretWord ? 1 : 0);
          if (cnt <= 0) continue;
          const pd = prox.get(w);
          const x = (pd === undefined ? 0 : 150 * (1 - pd / 300)) + (cnt > 1 ? Math.min(50, 10 * Math.log2(cnt)) : 0);
          if (push(w, 'word', '', e.lc, x) && multi) seen.add(w);
        } else if (push(w, 'word', name, e.lc, 0)) seen.add(w);
      }
    };
    if (idx && !idx.skip) eat(idx.words, true);
    for (const b of buffers) if (b !== buf && b.idx && !b.idx.skip) eat(b.idx.words, false, b.name);

    out.sort(cmp);
    const top = out.slice(0, 50);
    for (const it of top) it.pos = q ? positions(q, it.label) : [];
    return top;
  }

  /* ---------------------------------------------------------- snippets */

  const L = (...a) => a.join('\n');
  const JS_SNIPS = [
    { label: 'fn', body: L('function ${1:name}(${2}) {', '\t$0', '}') },
    { label: 'afn', body: L('const ${1:name} = async (${2}) => {', '\t$0', '};') },
    { label: 'for', body: L('for (let ${1:i} = 0; $1 < ${2:arr}.length; $1++) {', '\t$0', '}') },
    { label: 'forof', body: L('for (const ${1:item} of ${2:items}) {', '\t$0', '}') },
    { label: 'if', body: L('if (${1:cond}) {', '\t$0', '}') },
    { label: 'ifelse', body: L('if (${1:cond}) {', '\t$2', '} else {', '\t$0', '}') },
    { label: 'try', body: L('try {', '\t$1', '} catch (${2:err}) {', '\t$0', '}') },
    { label: 'class', body: L('class ${1:Name} {', '\tconstructor(${2}) {', '\t\t$0', '\t}', '}') },
    { label: 'log', body: 'console.log($0);' },
    { label: 'imp', body: "import ${1:name} from '${2:module}';$0" },
  ];
  const TS_SNIPS = JS_SNIPS.concat([
    { label: 'interface', body: L('interface ${1:Name} {', '\t$0', '}') },
    { label: 'type', body: 'type ${1:Name} = $0;' },
  ]);
  const C_SNIPS = [
    { label: 'main', body: L('int main(int argc, char **argv) {', '\t$0', '\treturn 0;', '}') },
    { label: 'for', body: L('for (int ${1:i} = 0; $1 < ${2:n}; $1++) {', '\t$0', '}') },
    { label: 'if', body: L('if (${1:cond}) {', '\t$0', '}') },
    { label: 'struct', body: L('struct ${1:name} {', '\t$0', '};') },
    { label: 'inc', body: '#include <${1:stdio.h}>$0' },
  ];
  const SNIPPETS = {
    rust: [
      { label: 'fn', body: L('fn ${1:name}(${2}) {', '\t$0', '}') },
      { label: 'pfn', body: L('pub fn ${1:name}(${2}) {', '\t$0', '}') },
      { label: 'main', body: L('fn main() {', '\t$0', '}') },
      { label: 'impl', body: L('impl ${1:Type} {', '\t$0', '}') },
      { label: 'struct', body: L('struct ${1:Name} {', '\t$0', '}') },
      { label: 'enum', body: L('enum ${1:Name} {', '\t$0', '}') },
      { label: 'iflet', body: L('if let ${1:Some(x)} = ${2:value} {', '\t$0', '}') },
      { label: 'match', body: L('match ${1:value} {', '\t${2:_} => $0,', '}') },
      { label: 'test', body: L('#[test]', 'fn ${1:name}() {', '\t$0', '}') },
      { label: 'derive', body: '#[derive(${1:Debug, Clone})]$0' },
    ],
    javascript: JS_SNIPS,
    typescript: TS_SNIPS,
    python: [
      { label: 'def', body: L('def ${1:name}(${2}):', '\t$0') },
      { label: 'class', body: L('class ${1:Name}:', '\tdef __init__(self${2}):', '\t\t$0') },
      { label: 'if', body: L('if ${1:cond}:', '\t$0') },
      { label: 'for', body: L('for ${1:item} in ${2:items}:', '\t$0') },
      { label: 'try', body: L('try:', '\t$1', 'except ${2:Exception} as ${3:e}:', '\t$0') },
      { label: 'main', body: L("if __name__ == '__main__':", '\t$0') },
      { label: 'with', body: L('with ${1:open(path)} as ${2:f}:', '\t$0') },
    ],
    go: [
      { label: 'func', body: L('func ${1:name}(${2}) {', '\t$0', '}') },
      { label: 'main', body: L('func main() {', '\t$0', '}') },
      { label: 'for', body: L('for ${1:i} := 0; $1 < ${2:n}; $1++ {', '\t$0', '}') },
      { label: 'iferr', body: L('if err != nil {', '\treturn ${1:err}', '}$0') },
      { label: 'struct', body: L('type ${1:Name} struct {', '\t$0', '}') },
    ],
    c: C_SNIPS,
    cpp: C_SNIPS.concat([{ label: 'class', body: L('class ${1:Name} {', 'public:', '\t$0', '};') }]),
    html: [
      { label: '!', body: L('<!DOCTYPE html>', '<html lang="${1:en}">', '<head>', '\t<meta charset="UTF-8">', '\t<meta name="viewport" content="width=device-width, initial-scale=1">', '\t<title>${2:Document}</title>', '</head>', '<body>', '\t$0', '</body>', '</html>') },
      { label: 'a', body: '<a href="${1:#}">${2:text}</a>$0' },
      { label: 'img', body: '<img src="${1}" alt="${2}">$0' },
      { label: 'script', body: '<script src="${1}"></script>$0' },
      { label: 'link', body: '<link rel="stylesheet" href="${1:style.css}">$0' },
    ],
    css: [
      { label: 'media', body: L('@media (max-width: ${1:600px}) {', '\t$0', '}') },
      { label: 'grid', body: L('display: grid;', 'grid-template-columns: ${1:repeat(2, 1fr)};', 'gap: ${2:8px};$0') },
      { label: 'flex', body: L('display: flex;', 'align-items: ${1:center};', 'justify-content: ${2:center};$0') },
    ],
    shell: [
      { label: 'if', body: L('if [ ${1:cond} ]; then', '\t$0', 'fi') },
      { label: 'for', body: L('for ${1:i} in ${2:list}; do', '\t$0', 'done') },
      { label: 'fn', body: L('${1:name}() {', '\t$0', '}') },
      { label: 'case', body: L('case ${1:\\$var} in', '\t${2:pattern}) $0 ;;', 'esac') },
    ],
    toml: [
      { label: 'dep', body: '${1:name} = "${2:1.0}"$0' },
      { label: 'pkg', body: L('[package]', 'name = "${1:name}"', 'version = "${2:0.1.0}"', 'edition = "${3:2021}"$0') },
    ],
    markdown: [
      { label: 'fence', body: L('```${1:lang}', '$0', '```') },
      { label: 'link', body: '[${1:text}](${2:url})$0' },
      { label: 'table', body: L('| ${1:Column} | ${2:Column} |', '| --- | --- |', '| $0 | |') },
    ],
  };

  /* parseSnippet: never throws. -> { text, tabs: [{n, off, len}] } (offsets into text, document order) */
  function parseSnippet(body, o) {
    const unit = o && o.unit > 0 ? ' '.repeat(o.unit) : '    ';
    const src = String(body == null ? '' : body).slice(0, 4096);
    const tabs = [];
    const defs = new Map();
    let out = '';
    let i = 0;

    // returns after consuming the closing '}' when inner; null if unterminated
    function run(depth, inner, record) {
      while (i < src.length) {
        const c = src[i];
        if (c === '\\' && (src[i + 1] === '$' || src[i + 1] === '}' || src[i + 1] === '\\')) { out += src[i + 1]; i += 2; continue; }
        if (c === '}' && inner) { i++; return true; }
        if (c === '\t') { out += unit; i++; continue; }
        if (c !== '$') { out += c; i++; continue; }
        const rest = src.slice(i, i + 40);
        let m = /^\$(\d+)/.exec(rest) || /^\$\{(\d+)\}/.exec(rest);
        if (m) {
          i += m[0].length;
          const n = +m[1], d = defs.get(n) || '';
          if (record) tabs.push({ n, off: out.length, len: d.length });
          if (record) out += d;
          continue;
        }
        m = /^\$\{(\d+)\|([^|}]*)\|\}/.exec(rest);
        if (m) {
          i += m[0].length;
          const n = +m[1], d = m[2].split(',')[0];
          if (record) { tabs.push({ n, off: out.length, len: d.length }); out += d; defs.set(n, d); }
          continue;
        }
        m = /^\$\{(\d+):/.exec(rest);
        if (m && depth < 8) {
          const sOut = out.length, sTabs = tabs.length, sI = i;
          i += m[0].length;
          const n = +m[1];
          const off = out.length;
          const ok = run(depth + 1, true, false);
          if (!ok) { out = out.slice(0, sOut); tabs.length = sTabs; i = sI + 1; out += '$'; continue; }
          if (record) { const d = out.slice(off); tabs.push({ n, off, len: d.length }); defs.set(n, d); }
          continue;
        }
        out += '$'; i++;
      }
      return !inner;
    }
    try { run(0, false, true); } catch (e) { return { text: String(body || ''), tabs: [] }; }
    return { text: out, tabs };
  }

  /* expand: indent every line after the first, report stops as {n, ranges:[{line,col,len}]}
     (col is relative to the insert column on line 0, absolute on later lines). 1,2,.. then 0. */
  function expand(body, o) {
    o = o || {};
    const indent = o.indent || '';
    const p = parseSnippet(body, o);
    // indentation shifts offsets: map every offset through the inserted pad
    let text = '', map = [];
    for (let i = 0; i <= p.text.length; i++) {
      map[i] = text.length;
      if (i === p.text.length) break;
      const c = p.text[i];
      text += c;
      if (c === '\n') text += indent;
    }
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
    const where = (off) => {
      let l = 0;
      while (l + 1 < starts.length && starts[l + 1] <= off) l++;
      return { line: l, col: off - starts[l] };
    };
    const by = new Map();
    const mk = (n, off, len) => {
      const a = map[off], b = map[Math.min(off + len, p.text.length)];
      const w = where(a);
      let ln = b - a;
      const eol = text.indexOf('\n', a);
      if (eol >= 0 && a + ln > eol) ln = eol - a;     // multi-line placeholders are cut at the line end
      if (!by.has(n)) by.set(n, []);
      by.get(n).push({ line: w.line, col: w.col, len: ln });
    };
    for (const t of p.tabs) mk(t.n, t.off, t.len);
    if (!by.has(0)) mk(0, p.text.length, 0);
    const nums = [...by.keys()].filter((n) => n !== 0).sort((a, b) => a - b);
    nums.push(0);
    return { text, stops: nums.map((n) => ({ n, ranges: by.get(n) })) };
  }

  /* ---------------------------------------------------- session model */

  // origin = {x,y} where the expanded text was inserted. null when there is nothing to tab through.
  function snipStart(buf, origin, ex, extra) {
    if (!ex.stops.length || (ex.stops.length === 1 && ex.stops[0].n === 0)) return null;
    const stops = ex.stops.map((s) => ({
      n: s.n,
      ranges: s.ranges.map((r) => ({ y: origin.y + r.line, x: (r.line === 0 ? origin.x : 0) + r.col, len: r.len })),
    }));
    return Object.assign({ buf, view: null, rev: 0, stops, cur: 0, lines: buf.lines.slice() }, extra || {});
  }
  const primary = (s) => s.stops[s.cur].ranges[0];
  const snipSel = (s) => ({ y: primary(s).y, x: primary(s).x, len: primary(s).len });
  // done: the $0 stop was reached, the session is over
  function snipNext(s) {
    if (s.cur >= s.stops.length - 1) return { sel: snipSel(s), done: true };
    s.cur++;
    return { sel: snipSel(s), done: s.stops[s.cur].n === 0 };
  }
  function snipPrev(s) {
    if (s.cur === 0) return null;
    s.cur--;
    return { sel: snipSel(s), done: false };
  }
  const snipValid = (s, buf) => !!s && s.buf === buf && s.rev === buf.rev;
  function snipHull(s, y, x) {
    let lo = null, hi = null;
    for (const st of s.stops) for (const r of st.ranges) {
      if (!lo || r.y < lo.y || (r.y === lo.y && r.x < lo.x)) lo = r;
      if (!hi || r.y > hi.y || (r.y === hi.y && r.x + r.len > hi.x + hi.len)) hi = r;
    }
    if (!lo) return false;
    if (y < lo.y || (y === lo.y && x < lo.x)) return false;
    if (y > hi.y || (y === hi.y && x > hi.x + hi.len)) return false;
    return true;
  }
  // [y,x,x+len] contains the current primary range?
  function snipInPrimary(s, y, x0, x1) {
    const p = primary(s);
    return p.y === y && x0 >= p.x && x1 <= p.x + p.len;
  }

  // typing step: the buffer went from session.lines to nextLines, caret = head after the edit.
  // -> { end:true } | { edits:[{y,x,len,text}] (descending), caretDx }
  function snipUpdate(s, nextLines, caret) {
    const prev = s.lines;
    const ch = ViewSync.diffRange(prev, nextLines);
    if (!ch) return { edits: [], caretDx: 0 };
    if (ch.prevEnd - ch.start !== 1 || ch.nextEnd - ch.start !== 1) return { end: true };
    const y = ch.start;
    const P = primary(s);
    if (P.y !== y || caret.y !== y) return { end: true };
    const delta = nextLines[y].length - prev[y].length;
    // the edit must lie in (or touch) the primary range. Column comes from the caret and the length delta, never
    // from a text diff: insert = [caret.x - delta, caret.x] (auto-pair puts the caret inside it), delete = [caret.x, caret.x - delta]
    let ok;
    if (delta > 0) ok = caret.x > P.x && caret.x - delta <= P.x + P.len;
    else if (delta < 0) ok = caret.x >= P.x && caret.x - delta <= P.x + P.len;
    else ok = caret.x >= P.x && caret.x <= P.x + P.len;
    if (!ok) return { end: true };
    const oldEnd = P.x + P.len;
    const newLen = P.len + delta;
    const text = nextLines[y].slice(P.x, P.x + newLen);
    for (const st of s.stops) for (const r of st.ranges) if (r.y === y && r !== P && r.x >= oldEnd) r.x += delta;
    P.len = newLen;
    const edits = [];
    for (const r of s.stops[s.cur].ranges) if (r !== P) edits.push({ y: r.y, x: r.x, len: r.len, text, r });
    edits.sort((u, v) => v.y - u.y || v.x - u.x);
    const lines = nextLines.slice();
    let caretDx = 0;
    for (const e of edits) {
      const dd = text.length - e.len;
      lines[e.y] = lines[e.y].slice(0, e.x) + text + lines[e.y].slice(e.x + e.len);
      for (const st of s.stops) for (const r of st.ranges) if (r !== e.r && r.y === e.y && r.x >= e.x + e.len && r !== P) r.x += dd;
      if (e.y === y && e.x < P.x) { P.x += dd; caretDx += dd; }
      else if (e.y === y && e.x > P.x) { /* right of primary: caret unaffected */ }
      e.r.len = text.length;
    }
    s.lines = lines;
    return { edits: edits.map((e) => ({ y: e.y, x: e.x, len: e.len, text })), caretDx };
  }

  return {
    LIMITS, wordRules, createIndex, sync, setLang, setKeywords, step,
    score, positions, prefixAt, query, SNIPPETS,
    parseSnippet, expand, snipStart, snipSel, snipNext, snipPrev, snipValid, snipHull, snipInPrimary, snipUpdate,
    addSnippetProvider,
  };
});
