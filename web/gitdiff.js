/* ==========================================================================
   gitdiff.js — pure unified diff parser (no DOM). UMD: module.exports in Node
   (tools/gitdifftest.js), window.GitDiff in the app.
   Lines: { t: 'meta'|'hunk'|'add'|'del'|'ctx'|'note', text, oldNo, newNo }
   `text` never includes the +/-/space marker of add/del/ctx lines.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GitDiff = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
  const MAX_LINES = 5000;
  // parseDiff(text, max) -> { lines, total, truncated }; lines.length <= max
  function parseDiff(text, max = MAX_LINES) {
    const out = [];
    if (!text) return { lines: out, total: 0, truncated: false };
    const raw = text.split('\n');
    if (raw[raw.length - 1] === '') raw.pop();     // trailing newline is not a line
    let oldNo = 0, newNo = 0, inHunk = false;
    const total = raw.length;
    const n = Math.min(total, max);
    for (let i = 0; i < n; i++) {
      let l = raw[i];
      if (l.endsWith('\r') && !inHunk) l = l.slice(0, -1);
      const h = HUNK.exec(l);
      if (h) {
        oldNo = +h[1]; newNo = +h[2]; inHunk = true;
        out.push({ t: 'hunk', text: l, oldNo: 0, newNo: 0 });
        continue;
      }
      if (l.startsWith('diff --git ') || l.startsWith('diff --cc ')) {
        inHunk = false;
        out.push({ t: 'meta', text: l, oldNo: 0, newNo: 0 });
        continue;
      }
      if (!inHunk) { out.push({ t: 'meta', text: l, oldNo: 0, newNo: 0 }); continue; }
      const c = l[0];
      if (c === '+') out.push({ t: 'add', text: l.slice(1), oldNo: 0, newNo: newNo++ });
      else if (c === '-') out.push({ t: 'del', text: l.slice(1), oldNo: oldNo++, newNo: 0 });
      else if (c === '\\') out.push({ t: 'note', text: l, oldNo: 0, newNo: 0 });   // "\ No newline at end of file"
      else if (c === ' ' || l === '') out.push({ t: 'ctx', text: l.slice(1), oldNo: oldNo++, newNo: newNo++ });
      else { inHunk = false; out.push({ t: 'meta', text: l, oldNo: 0, newNo: 0 }); }
    }
    return { lines: out, total, truncated: total > n };
  }
  // count of added / removed lines
  function stat(lines) {
    let add = 0, del = 0;
    for (const l of lines) { if (l.t === 'add') add++; else if (l.t === 'del') del++; }
    return { add, del };
  }
  return { parseDiff, stat, MAX_LINES };
});
