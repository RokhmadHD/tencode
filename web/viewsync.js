/* ==========================================================================
   viewsync.js — pure helpers to keep several editor views of one buffer in
   sync (no DOM). UMD: module.exports in Node (tools/synctest.js),
   window.ViewSync in the app.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ViewSync = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // changed window between two arrays (shared prefix/suffix compared with ===).
  // null = identical; otherwise lines [start, prevEnd) of prev became [start, nextEnd) of next
  function diffRange(prev, next) {
    const a = prev.length, b = next.length;
    const lim = Math.min(a, b);
    let s = 0;
    while (s < lim && prev[s] === next[s]) s++;
    if (s === a && s === b) return null;
    let pe = a, ne = b;
    while (pe > s && ne > s && prev[pe - 1] === next[ne - 1]) { pe--; ne--; }
    return { start: s, prevEnd: pe, nextEnd: ne };
  }

  // where a line index of the old array lives in the new one
  function mapLine(y, ch) {
    if (!ch || y < ch.start) return y;
    if (y >= ch.prevEnd) return y + (ch.nextEnd - ch.prevEnd);
    return Math.max(0, Math.min(y, ch.nextEnd - 1));
  }

  // selection { ax, ay, hx, hy } mapped through a change and clamped to `lines` (always valid)
  function mapSel(sel, ch, lines) {
    const last = Math.max(0, lines.length - 1);
    const fix = (x, y) => {
      const ny = Math.min(last, Math.max(0, mapLine(y, ch)));
      const len = (lines[ny] || '').length;
      return [Math.min(Math.max(0, x), len), ny];
    };
    const [ax, ay] = fix(sel.ax, sel.ay);
    const [hx, hy] = fix(sel.hx, sel.hy);
    return { ax, ay, hx, hy };
  }

  // Doc change record { start, removed, added } -> the diffRange shape mapLine understands
  const recChange = (r) => ({ start: r.start, prevEnd: r.start + r.removed, nextEnd: r.start + r.added });

  // line index through a sequence of Doc records, in order, WITHOUT any column clamping (F2)
  function mapLines(y, recs) {
    for (let i = 0; i < recs.length; i++) y = Math.max(0, mapLine(y, recChange(recs[i])));
    return y;
  }

  // selection through composed records: lines are mapped record by record without clamping,
  // columns are clamped ONCE against the final document (an intermediate document is not available)
  function mapSelRecs(sel, recs, lines) {
    const last = Math.max(0, lines.length - 1);
    const fix = (x, y) => {
      const ny = Math.min(last, mapLines(y, recs));
      return [Math.min(Math.max(0, x), (lines[ny] || '').length), ny];
    };
    const [ax, ay] = fix(sel.ax, sel.ay);
    const [hx, hy] = fix(sel.hx, sel.hy);
    return { ax, ay, hx, hy };
  }

  return { diffRange, mapLine, mapSel, recChange, mapLines, mapSelRecs };
});
