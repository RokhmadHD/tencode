/* ==========================================================================
   render.js — pure core of the incremental editor renderer (no DOM, no timers).
   UMD: module.exports in Node (tools/rendertest.js), window.RenderCore in the app.

     Doc      every mutation of buf.lines (change log, max line length, lexer sync)
     Lexer    incremental line-state store: per-line scanner end state, token arrays
              only for lines that were asked for, convergence stop
     geometry visibleRange / windowFor / docSize / gutterWidth / hit / revealScroll /
              selRects / planSplice (callers pass metrics, nothing is read from layout)

   Callers pass `now` and do their own scheduling. ViewSync (viewsync.js) is looked up
   lazily, so this file also works when only Node's require is available.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RenderCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  let _vs = null;
  const VS = () => _vs || (_vs = (typeof self !== 'undefined' && self.ViewSync) || require('./viewsync.js'));

  /* ----------------------------------------------------------- state tree */
  // a state is a plain tree of booleans, numbers, strings, null, arrays and plain objects
  function cloneState(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) { const a = new Array(v.length); for (let i = 0; i < v.length; i++) a[i] = cloneState(v[i]); return a; }
    const o = {};
    for (const k in v) o[k] = cloneState(v[k]);
    return o;
  }
  function eqState(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a)) {
      if (!Array.isArray(b) || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!eqState(a[i], b[i])) return false;
      return true;
    }
    if (Array.isArray(b)) return false;
    let n = 0;
    for (const k in a) { n++; if (!(k in b) || !eqState(a[k], b[k])) return false; }
    for (const k in b) n--;
    return n === 0;
  }

  /* --------------------------------------------------------- visual width */
  // visual columns of a line: 1 per character, tabs advance to the next multiple of 8
  function vcols(s) {
    if (s.indexOf('\t') < 0) return s.length;
    let c = 0;
    for (let i = 0; i < s.length; i++) c += s[i] === '\t' ? 8 - (c % 8) : 1;
    return c;
  }

  // longest line tracker: max visual width, how many lines have it, rescan only when the last one shrank
  const MaxLen = {
    create(lines) {
      const ml = { max: 0, cnt: 0, stale: false };
      MaxLen.rescan(ml, lines);
      return ml;
    },
    rescan(ml, lines) {
      let max = 0, cnt = 0;
      for (let i = 0; i < lines.length; i++) {
        const L = vcols(lines[i]);
        if (L > max) { max = L; cnt = 1; } else if (L === max) cnt++;
      }
      ml.max = max; ml.cnt = cnt; ml.stale = false;
    },
    add(ml, L) {
      if (L > ml.max || (ml.stale && L >= ml.max)) { ml.max = L; ml.cnt = 1; ml.stale = false; }
      else if (L === ml.max) ml.cnt++;
    },
    remove(ml, L) {
      if (ml.stale || L !== ml.max) return;
      if (--ml.cnt <= 0) { ml.cnt = 0; ml.stale = true; }
    },
    get(ml, lines) {
      if (ml.stale) MaxLen.rescan(ml, lines);
      return ml.max;
    },
  };

  /* ---------------------------------------------------------- array utils */
  const CHUNK = 4000;   // spread arguments above this size risk "too many arguments"
  function spliceIns(arr, at, del, ins) {
    if (ins.length <= CHUNK) { arr.splice(at, del, ...ins); return; }
    if (del) arr.splice(at, del);
    for (let i = 0; i < ins.length; i += CHUNK) arr.splice(at + i, 0, ...ins.slice(i, i + CHUNK));
  }
  function spliceFill(arr, at, del, count, val) {
    if (count <= CHUNK) { arr.splice(at, del, ...new Array(count).fill(val)); return; }
    if (del) arr.splice(at, del);
    for (let i = 0; i < count; i += CHUNK) arr.splice(at + i, 0, ...new Array(Math.min(CHUNK, count - i)).fill(val));
  }

  /* ------------------------------------------------------------------ Doc */
  const LOG_MAX = 256;

  const Doc = {
    // buf: { lines, ... }. Adds buf.doc; buf.lex (a Lexer) is attached by the caller and kept in sync.
    init(buf) {
      if (!buf.lines.length) buf.lines.push('');
      buf.doc = { n: buf.lines.length, seq: 0, log: [], ml: MaxLen.create(buf.lines) };
      return buf.doc;
    },
    _log(buf, start, removed, added) {
      const d = buf.doc;
      const rec = { seq: ++d.seq, start, removed, added };
      d.log.push(rec);
      if (d.log.length > LOG_MAX) d.log.splice(0, d.log.length - LOG_MAX);
      return rec;
    },
    // replace one line; null when the text is identical (nothing changed)
    setLine(buf, y, text) {
      const lines = buf.lines, old = lines[y];
      if (old === text) return null;
      const ml = buf.doc.ml;
      MaxLen.remove(ml, vcols(old));
      lines[y] = text;
      MaxLen.add(ml, vcols(text));
      if (buf.lex) Lexer.edit(buf.lex, y, 1, 1);
      return Doc._log(buf, y, 1, 1);
    },
    // replace `del` lines at y by `ins`; the equal prefix/suffix is trimmed (F3) so the record is as tight
    // as ViewSync.diffRange. Returns the record, or null when nothing changed.
    splice(buf, y, del, ins) {
      const d = buf.doc, lines = buf.lines;
      if (y > lines.length) y = lines.length;
      if (y < 0) y = 0;
      del = Math.max(0, Math.min(del, lines.length - y));
      if (lines.length - del + ins.length === 0) ins = [''];   // a document is never empty
      const gone = del ? lines.slice(y, y + del) : [];
      const m = Math.min(del, ins.length);
      let p = 0;
      while (p < m && gone[p] === ins[p]) p++;
      let q = 0;
      while (q < m - p && gone[del - 1 - q] === ins[ins.length - 1 - q]) q++;
      const start = y + p, removed = del - p - q, added = ins.length - p - q;
      if (!removed && !added) return null;
      const put = (p || q) ? ins.slice(p, ins.length - q) : ins;
      const ml = d.ml;
      for (let i = 0; i < removed; i++) MaxLen.remove(ml, vcols(gone[p + i]));
      spliceIns(lines, start, removed, put);
      for (let i = 0; i < added; i++) MaxLen.add(ml, vcols(put[i]));
      d.n = lines.length;
      if (buf.lex) Lexer.edit(buf.lex, start, removed, added);
      return Doc._log(buf, start, removed, added);
    },
    // undo / redo / Replace All: swap the content for `newLines` as one record (in place)
    replaceAll(buf, newLines) {
      const ch = VS().diffRange(buf.lines, newLines);
      if (!ch) return null;
      return Doc.splice(buf, ch.start, ch.prevEnd - ch.start, newLines.slice(ch.start, ch.nextEnd));
    },
    // records with seq > `seq`, in order; null when the log no longer reaches back that far
    since(buf, seq) {
      const d = buf.doc;
      if (seq >= d.seq) return [];
      const log = d.log;
      if (!log.length || log[0].seq > seq + 1) return null;
      return log.slice(seq + 1 - log[0].seq);
    },
    // dev/test: every derived structure agrees with buf.lines (deep = also brute-force max length)
    verify(buf, deep) {
      const d = buf.doc, n = buf.lines.length;
      if (!d || d.n !== n || n === 0) return false;
      if (buf.lex && (buf.lex.states.length !== n || buf.lex.toks.length !== n)) return false;
      if (deep) {
        const ml = d.ml;
        if (!ml.stale) {
          let max = 0, cnt = 0;
          for (const s of buf.lines) { const L = vcols(s); if (L > max) { max = L; cnt = 1; } else if (L === max) cnt++; }
          if (max !== ml.max || cnt !== ml.cnt) return false;
        }
      }
      return true;
    },
    // rebuild every derived structure from buf.lines (recovery); views see a null log and rebind
    resync(buf) {
      const d = buf.doc;
      if (!buf.lines.length) buf.lines.push('');
      d.n = buf.lines.length;
      MaxLen.rescan(d.ml, buf.lines);
      if (buf.lex) Lexer.setLang(buf.lex, buf.lex.L, d.n);
      d.log = [];
      d.seq++;
    },
    maxCols(buf) { return MaxLen.get(buf.doc.ml, buf.lines); },
  };

  /* ---------------------------------------------------------------- Lexer */
  const NOOP = () => {};
  const warned = new Set();

  // langDef = Lang.LANGS[id]: { init, scan, cap, stateless? }; n = line count
  function create(langDef, n) {
    const lx = { L: null, states: [], toks: [], resume: 0, guard: 0, pend: 0, init0: null, ntok: 0, tokLo: 0, tokHi: 0 };
    return setLang(lx, langDef, n);
  }
  function setLang(lx, langDef, n) {
    if (n === undefined) n = lx.states.length;
    lx.L = langDef;
    lx.init0 = langDef.init();
    lx.states = langDef.stateless ? new Array(n).fill(lx.init0) : new Array(n).fill(undefined);
    lx.toks = new Array(n).fill(undefined);
    lx.resume = langDef.stateless ? n : 0;
    lx.guard = 0; lx.pend = 0; lx.ntok = 0; lx.tokLo = 0; lx.tokHi = 0;
    return lx;
  }

  function scanOne(lx, s, st, push) {
    const d = lx.L;
    try {
      if (s.length > d.cap) { d.scan(s.slice(0, d.cap), st, push); push('', s.slice(d.cap)); }
      else d.scan(s, st, push);
      return true;
    } catch (e) {
      if (!warned.has(d)) { warned.add(d); if (typeof console !== 'undefined') console.warn('scanner failed, line left plain:', e); }
      return false;
    }
  }
  // tokens of one line; a failing scanner yields one plain token
  function lexLine(lx, s, st) {
    const k = [];
    const ok = scanOne(lx, s, st, (cls, text) => { if (text) k.push({ cls, text }); });
    if (!ok) { k.length = 0; if (s) k.push({ cls: '', text: s }); }
    return k;
  }

  function setTok(lx, y, v) {
    if (lx.toks[y] === undefined) {
      if (lx.ntok === 0) { lx.tokLo = y; lx.tokHi = y + 1; }
      else { if (y < lx.tokLo) lx.tokLo = y; if (y >= lx.tokHi) lx.tokHi = y + 1; }
      lx.ntok++;
    }
    lx.toks[y] = v;
  }

  // one call per Doc record: start/removed are indexes before the edit, added counts the new lines
  function edit(lx, start, removed, added) {
    const states = lx.states, toks = lx.toks;
    for (let i = start; i < start + removed; i++) if (toks[i] !== undefined) lx.ntok--;
    // F1: with removed > added keep the LAST `added` old entries as hints (delete the first extras)
    if (removed > added) { states.splice(start, removed - added); toks.splice(start, removed - added); }
    else if (added > removed) {
      spliceFill(states, start + removed, 0, added - removed, lx.L.stateless ? lx.init0 : undefined);
      spliceFill(toks, start + removed, 0, added - removed, undefined);
    }
    // text changed on every line of the edit: its token arrays are stale
    const common = Math.min(removed, added);
    for (let i = start; i < start + common; i++) toks[i] = undefined;
    const n = states.length;
    if (lx.L.stateless) { lx.resume = n; lx.pend = 0; lx.guard = 0; return; }
    if (lx.resume > start) lx.resume = start;
    const end = start + added;
    // convergence needs y >= guard - 1: the last edited line, or (pure deletion) the first line after the gap,
    // because that hint was computed from a different predecessor
    const gEnd = start + Math.max(added, 1);
    let g;
    if (lx.guard > 0) g = lx.guard >= start + removed ? lx.guard + (added - removed) : gEnd;
    else g = gEnd;
    lx.guard = Math.max(g, gEnd);
    if (lx.pend !== 0) {
      if (lx.pend >= start + removed) lx.pend += added - removed;
      else lx.pend = Math.max(lx.pend, end);
      if (lx.pend < 0) lx.pend = 0;
    }
    if (lx.ntok === 0) { lx.tokLo = 0; lx.tokHi = 0; }
  }

  const inWant = (want, y) => { for (let i = 0; i < want.length; i++) if (y >= want[i].a && y < want[i].b) return true; return false; };
  const normWant = (w) => (!w ? null : Array.isArray(w) ? (w.length ? w : null) : [w]);

  // scan from `resume` down to `to` (default: whole document). opts: { to, budgetMs, now, want }
  // want = one {a,b} or a list: token arrays are kept for those lines only. Returns { scanned, changed: {a,b}|null }
  function advance(lx, lines, opts) {
    opts = opts || {};
    const n = lines.length;
    let y = lx.resume;
    if (y >= n) return { scanned: 0, changed: null };
    const to = opts.to == null ? n : Math.min(n, opts.to);
    const budget = opts.budgetMs, now = opts.now;
    const want = normWant(opts.want);
    const t0 = budget && now ? now() : 0;
    const states = lx.states, init0 = lx.init0;
    const cur = cloneState(y === 0 ? init0 : states[y - 1]);
    let scanned = 0, changed = null;
    while (y < n && y < to) {
      if (budget && now && (scanned & 31) === 31 && now() - t0 > budget) break;
      const prev = y === 0 ? init0 : states[y - 1];
      const line = lines[y];
      if (want && inWant(want, y)) setTok(lx, y, { t: line, s: prev, k: lexLine(lx, line, cur) });
      else scanOne(lx, line, cur, NOOP);
      scanned++;
      const old = states[y];
      const eqOld = old !== undefined && eqState(cur, old);
      states[y] = eqOld ? old : (eqState(cur, prev) ? prev : cloneState(cur));
      if (!eqOld && y + 1 < n) changed = changed ? { a: changed.a, b: y + 2 } : { a: y + 1, b: y + 2 };
      if (eqOld && y >= lx.guard - 1 && y >= lx.pend) {   // converged: every state below is still exact
        lx.resume = n; lx.pend = 0; lx.guard = 0;
        return { scanned, changed };
      }
      y++;
    }
    lx.resume = y;
    if (y >= n) { lx.pend = 0; lx.guard = 0; } else lx.pend = Math.max(lx.pend, y);
    return { scanned, changed };
  }

  // tokens of line y. Exact (and cached) when the state before y is exact (y <= resume);
  // otherwise provisional: started from the nearest hint, never stored, never advances resume
  function line(lx, lines, y) {
    const text = lines[y];
    if (y <= lx.resume) {
      const s = y === 0 ? lx.init0 : lx.states[y - 1];
      const c = lx.toks[y];
      if (c !== undefined && c.t === text && c.s === s) return c.k;
      const k = lexLine(lx, text, cloneState(s));
      setTok(lx, y, { t: text, s, k });
      return k;
    }
    let j = y - 1;
    const lo = Math.max(-1, y - 65);
    while (j > lo && lx.states[j] === undefined) j--;
    let st;
    if (j > lo) st = cloneState(lx.states[j]);
    else { j = Math.max(0, y - 64) - 1; st = cloneState(lx.init0); }
    for (let i = j + 1; i < y; i++) scanOne(lx, lines[i], st, NOOP);
    return lexLine(lx, text, st);
  }

  // evict cached token arrays outside the kept intervals: trim(lx, [{a,b}, ...]) or trim(lx, a, b)
  function trim(lx, keepA, keepB) {
    const keep = Array.isArray(keepA) ? keepA : [{ a: keepA, b: keepB }];
    if (!lx.ntok) return;
    let lo = Infinity, hi = 0;
    const toks = lx.toks, end = Math.min(lx.tokHi, toks.length);
    for (let y = lx.tokLo; y < end; y++) {
      if (toks[y] === undefined) continue;
      if (inWant(keep, y)) { if (y < lo) lo = y; hi = y + 1; continue; }
      toks[y] = undefined; lx.ntok--;
    }
    if (lx.ntok <= 0) { lx.ntok = 0; lx.tokLo = 0; lx.tokHi = 0; } else { lx.tokLo = lo; lx.tokHi = hi; }
  }
  const count = (lx) => lx.ntok;

  const Lexer = { create, setLang, edit, advance, line, trim, count };

  /* ------------------------------------------------------------- geometry */
  const digits = (n) => String(Math.max(1, n)).length;

  // first line intersecting the viewport and last + 1, clamped to the document
  function visibleRange(m) {
    const top = m.sTop - m.codeTop - m.padTop;
    let a = Math.floor(top / m.lh);
    let b = Math.ceil((top + m.vh) / m.lh);
    a = Math.min(Math.max(0, a), m.n);
    b = Math.min(Math.max(a, b), m.n);
    return { a, b };
  }

  // rendered window: visible +/- one screen, capped at max(400, visible + 40); `cur` (hysteresis)
  // is kept while it still holds visible +/- half a screen. Returns { first, last } (last exclusive)
  function windowFor(vis, o) {
    const n = o.n, visible = Math.max(0, vis.b - vis.a);
    const screen = Math.max(1, o.screenLines || visible);
    const cap = Math.max(400, visible + 40);
    if (o.cur) {
      const half = Math.ceil(screen / 2);
      const first = Math.min(o.cur.first, n), last = Math.min(o.cur.last, n);
      if (first <= Math.max(0, vis.a - half) && last >= Math.min(n, vis.b + half) && last - first <= cap) return { first, last };
    }
    let first = Math.max(0, vis.a - screen), last = Math.min(n, vis.b + screen);
    if (last - first > cap) {
      const extra = Math.floor((cap - visible) / 2);
      first = Math.max(0, vis.a - extra);
      last = Math.min(n, first + cap);
      first = Math.max(0, Math.min(first, last - cap));
    }
    return { first, last };
  }

  const MAX_W = 16000000;
  // scrollable size of the .code box (padding is explicit: no CSS padding)
  function docSize(o) {
    const tw = o.tw === undefined ? o.cw : o.tw;
    const h = o.padTop + o.n * o.lh + o.padBottom;
    const w = Math.min(MAX_W, Math.max(o.vw, o.gw + Math.max(o.maxLen * o.cw, tw * 12) + 24));
    return { w, h };
  }

  // gutter width: at least 3 digits, 18px of padding
  function gutterWidth(n, cw, pad) {
    return Math.max(44, Math.ceil(Math.max(3, digits(n)) * cw) + (pad === undefined ? 18 : pad));
  }

  // pixel -> document position, same rounding as the old posFromEvent
  function hit(o) {
    let y = Math.floor((o.clientY - o.codeRect.top - o.padTop) / o.lh);
    y = Math.min(Math.max(0, y), o.n - 1);
    let x = Math.round((o.clientX - o.codeRect.left - o.gw) / o.cw);
    x = Math.min(Math.max(0, x), o.lineLen(y));
    return { x, y };
  }

  // scroll offsets that bring the caret into view (null = leave as is). mode 'center' centers the line vertically
  function revealScroll(o) {
    const yTop = o.codeTop + o.padTop + o.line * o.lh;
    let top = null, left = null;
    if (o.mode === 'center') top = Math.max(0, Math.round(yTop - (o.vh - o.lh) / 2));
    else if (yTop < o.sTop) top = Math.max(0, yTop - o.padTop);
    else if (yTop + o.lh > o.sTop + o.vh) top = yTop + o.lh - o.vh;
    const xL = o.gw + o.col * o.cw;
    if (xL < o.sLeft + o.gw) left = Math.max(0, xL - o.gw - 8);
    else if (xL + o.cw * 2 > o.sLeft + o.vw) left = xL + o.cw * 2 - o.vw + 24;
    return { top, left };
  }

  // selection rectangles for the lines in [a, b), relative to the .code box
  function selRects(sel, a, b, lineLen, g) {
    const before = sel.ay < sel.hy || (sel.ay === sel.hy && sel.ax <= sel.hx);
    const [x0, y0, x1, y1] = before ? [sel.ax, sel.ay, sel.hx, sel.hy] : [sel.hx, sel.hy, sel.ax, sel.ay];
    const out = [];
    if (x0 === x1 && y0 === y1) return out;
    for (let y = Math.max(y0, a); y <= y1 && y < b; y++) {
      const sc = y === y0 ? x0 : 0;
      const ec = y === y1 ? x1 : lineLen(y);
      let w = (ec - sc) * g.cw;
      if (w <= 0) w = g.cw * 0.6;
      out.push({ left: g.gw + sc * g.cw, top: g.padTop + y * g.lh, width: w, height: g.lh });
    }
    return out;
  }

  // node window reconciliation: nodes cover lines [first, first+count); the next window is [newFirst, newFirst+newCount).
  // Result = old nodes minus dropHead from the head and dropTail from the tail, plus addHead new nodes in front and
  // addTail at the end. shift = newFirst - first.
  function planSplice(first, count, newFirst, newCount) {
    const ia = Math.max(first, newFirst), ib = Math.min(first + count, newFirst + newCount);
    const shift = newFirst - first;
    if (ia >= ib) return { dropHead: count, dropTail: 0, addHead: 0, addTail: newCount, shift };
    return { dropHead: ia - first, dropTail: first + count - ib, addHead: ia - newFirst, addTail: newFirst + newCount - ib, shift };
  }

  return {
    cloneState, eqState, vcols, MaxLen, Doc, Lexer,
    visibleRange, windowFor, docSize, gutterWidth, hit, revealScroll, selRects, planSplice,
    LOG_MAX,
  };
});
