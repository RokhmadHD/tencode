/* ==========================================================================
   linediff.js — pure line diff for the git gutter (no DOM, no timers, no git).
   UMD: module.exports in Node (tools/linedifftest.js), window.LineDiff in the app.

     diff(base, cur)         Myers (bounded work) -> hunks vs the HEAD baseline
     mapHunks(hunks, rec)    move/merge hunks across one Doc change record {start, removed, added}
     marks(hunks, a, b, n)   per-row marker bits for a window of rows

   Hunk { s, n, d, p } in CURRENT document coordinates:
     s  first changed row (pure deletion: the row just below the deletion point; s = rows = end)
     n  changed rows now, d baseline rows replaced/removed, p = provisional (mapped, not diffed)
     n>0 && d==0 add, n>0 && d>0 change, n==0 && d>0 delete
   Hunks are sorted by (s, n>0); a deletion sorts before an n>0 hunk with the same s.
   Rows compare equal when they match after dropping one trailing "\r" (CRLF vs LF).
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LineDiff = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MARK = { ADD: 1, MOD: 2, DEL_ABOVE: 4, DEL_BELOW: 8 };
  // work bound of Myers (diagonal evaluations + snake steps); tuned in tools/linedifftest.js
  const DEFAULT_MAX_STEPS = 1000000;

  function key(line) {
    return line.length && line.charCodeAt(line.length - 1) === 13 ? line.slice(0, -1) : line;
  }
  function eq(a, b) { return a === b || key(a) === key(b); }

  /* ------------------------------------------------------------------ diff */
  function diff(base, cur, opts) {
    if (!Array.isArray(base) || !Array.isArray(cur)) throw new TypeError('LineDiff.diff: arrays expected');
    const maxSteps = (opts && opts.maxSteps) || DEFAULT_MAX_STEPS;
    const nb = base.length, nc = cur.length;
    let a = 0;
    while (a < nb && a < nc && eq(base[a], cur[a])) a++;
    let e = 0;
    while (e < nb - a && e < nc - a && eq(base[nb - 1 - e], cur[nc - 1 - e])) e++;
    const N = nb - a - e, M = nc - a - e;
    if (opts && opts.stats) opts.stats.interned = 0;
    if (!N && !M) return { hunks: [], approx: false };
    if (!N) return { hunks: [{ s: a, n: M, d: 0 }], approx: false };
    if (!M) return { hunks: [{ s: a, n: 0, d: N }], approx: false };

    // intern the differing middle (ids by key, so ids agree with eq)
    const ids = new Map();
    const A = new Int32Array(N), B = new Int32Array(M);
    const id = (line) => {
      const k = key(line);
      let v = ids.get(k);
      if (v === undefined) { v = ids.size; ids.set(k, v); }
      return v;
    };
    for (let i = 0; i < N; i++) A[i] = id(base[a + i]);
    for (let i = 0; i < M; i++) B[i] = id(cur[a + i]);
    if (opts && opts.stats) opts.stats.interned = N + M;

    const MAX = N + M, off = MAX + 1;
    const V = new Int32Array(2 * MAX + 3);
    const trace = [];
    let steps = 0, found = -1;
    outer:
    for (let d = 0; d <= MAX; d++) {
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && V[off + k - 1] < V[off + k + 1])) ? V[off + k + 1] : V[off + k - 1] + 1;
        let y = x - k;
        while (x < N && y < M && A[x] === B[y]) { x++; y++; steps++; }
        V[off + k] = x;
        steps++;
        if (x >= N && y >= M) { found = d; break outer; }
      }
      trace.push(V.slice(off - d, off + d + 1));
      if (steps > maxSteps) return { hunks: [{ s: a, n: M, d: N }], approx: true };
    }
    if (found < 0) return { hunks: [{ s: a, n: M, d: N }], approx: true };

    // backtrack: edits as (px, py, mx, my) segments, newest first
    const edits = [];
    let x = N, y = M;
    for (let d = found; d > 0; d--) {
      const prev = trace[d - 1], pd = d - 1, k = x - y;
      const pk = (k === -d || (k !== d && prev[k - 1 + pd] < prev[k + 1 + pd])) ? k + 1 : k - 1;
      const px = prev[pk + pd], py = px - pk;
      if (pk === k + 1) edits.push(px, py, px, py + 1); else edits.push(px, py, px + 1, py);
      x = px; y = py;
    }
    const hunks = [];
    let h = null, lx = -1, ly = -1;
    for (let i = edits.length - 4; i >= 0; i -= 4) {
      const px = edits[i], py = edits[i + 1], mx = edits[i + 2], my = edits[i + 3];
      if (!h || px !== lx || py !== ly) { h = { s: a + py, n: 0, d: 0 }; hunks.push(h); }
      if (my > py) h.n++; else h.d++;
      lx = mx; ly = my;
    }
    return { hunks, approx: false };
  }

  /* -------------------------------------------------------------- mapHunks */
  function touches(h, start, end, removed) {
    if (h.n > 0) {
      return removed > 0 ? (start < h.s + h.n && end > h.s) : (start > h.s && start <= h.s + h.n);
    }
    return h.s >= start && h.s <= end;
  }

  function mapHunks(hunks, rec) {
    const start = rec.start, removed = rec.removed, added = rec.added;
    if (!removed && !added) return hunks.slice();
    const end = start + removed, delta = added - removed, len = hunks.length;
    // first hunk that can still reach the record (s + n is non-decreasing)
    let lo = 0, hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (hunks[mid].s + hunks[mid].n >= start) hi = mid; else lo = mid + 1;
    }
    const out = hunks.slice(0, lo);
    const touched = [];
    const after = [];
    let i = lo;
    for (; i < len && hunks[i].s <= end; i++) {
      const h = hunks[i];
      if (touches(h, start, end, removed)) touched.push(h);
      else if (h.s + h.n <= start) out.push(h);
      else after.push(h);
    }
    if (!touched.length) {
      if (removed || added) out.push({ s: start, n: added, d: removed, p: true });
    } else {
      let l = start, hh = end, sn = 0, sd = 0;
      for (const t of touched) {
        if (t.s < l) l = t.s;
        if (t.s + t.n > hh) hh = t.s + t.n;
        sn += t.n; sd += t.d;
      }
      const n = (hh - l) - removed + added, d = sd + ((hh - l) - sn);
      if (n > 0 || d > 0) out.push({ s: l, n, d, p: true });
    }
    for (const h of after) out.push({ s: h.s + delta, n: h.n, d: h.d, p: h.p });
    for (; i < len; i++) { const h = hunks[i]; out.push({ s: h.s + delta, n: h.n, d: h.d, p: h.p }); }
    return out;
  }

  function mapRecords(hunks, recs) {
    let r = hunks;
    for (let i = 0; i < recs.length; i++) r = mapHunks(r, recs[i]);
    return r;
  }

  /* ----------------------------------------------------------------- marks */
  // out[0..b-a) = OR of MARK bits for rows a..b-1 of a document with n rows. Fills out (no allocation).
  function marks(hunks, a, b, n, out) {
    const w = b - a;
    for (let i = 0; i < w; i++) out[i] = 0;
    if (w <= 0 || !hunks.length) return out;
    let lo = 0, hi = hunks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (hunks[mid].s + hunks[mid].n >= a) hi = mid; else lo = mid + 1;
    }
    for (let i = lo; i < hunks.length; i++) {
      const h = hunks[i];
      if (h.s > b) break;
      if (h.n > 0) {
        const f = Math.max(h.s, a), t = Math.min(h.s + h.n, b), bit = h.d > 0 ? MARK.MOD : MARK.ADD;
        for (let r = f; r < t; r++) out[r - a] |= bit;
      } else if (h.s < n) {
        if (h.s >= a && h.s < b) out[h.s - a] |= MARK.DEL_ABOVE;
      } else if (n > 0 && n - 1 >= a && n - 1 < b) {
        out[n - 1 - a] |= MARK.DEL_BELOW;
      }
    }
    return out;
  }

  function same(h1, h2) {
    if (h1 === h2) return true;
    if (h1.length !== h2.length) return false;
    for (let i = 0; i < h1.length; i++) {
      if (h1[i].s !== h2[i].s || h1[i].n !== h2[i].n || h1[i].d !== h2[i].d) return false;
    }
    return true;
  }

  // dev/test: rows outside the hunks match the baseline in order, and the counts add up
  function verify(base, cur, hunks) {
    let i = 0, j = 0;
    for (const h of hunks) {
      if (h.s < i || h.n < 0 || h.d < 0 || (!h.n && !h.d)) return false;
      const gap = h.s - i;
      if (j + gap > base.length || h.s + h.n > cur.length) return false;
      for (let g = 0; g < gap; g++) if (!eq(cur[i + g], base[j + g])) return false;
      i = h.s + h.n; j += gap + h.d;
    }
    const rest = cur.length - i;
    if (rest !== base.length - j || rest < 0) return false;
    for (let g = 0; g < rest; g++) if (!eq(cur[i + g], base[j + g])) return false;
    return true;
  }

  return { MARK, DEFAULT_MAX_STEPS, key, diff, mapHunks, mapRecords, marks, same, verify };
});
