/* ==========================================================================
   lang.js — per-line scanners for every language (pure, no DOM). UMD:
   module.exports in Node (tools/langtest.js, tools/rendertest.js),
   window.Lang in the app.

   Interface: LANGS[id] = { init(), scan(line, st, push), cap, stateless? }
   - init() returns the start state (a plain tree of booleans, numbers, strings,
     null, arrays and nested plain objects: cloneState/eqState in render.js are
     generic)
   - scan(line, st, push) mutates st and calls push(cls, text) per token
   - cap: lines longer than cap characters are scanned up to cap, the rest is
     one plain token (Infinity = uncapped; the old whole-buffer tokenizers had
     the same rule)
   Lang.lex(id, lines) is the batch reference (state carried line to line).
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Lang = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RUST_KW = new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else',
    'enum', 'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop',
    'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self',
    'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use',
    'where', 'while',
  ]);

  // Rust: block comment / string carry across lines (st.blk, st.str)
  const rustInit = () => ({ blk: false, str: false });
  const rsWs = (s, i) => { let j = i; while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++; return j; };
  const rsStrEnd = (s, i) => { let j = i + 1; while (j < s.length) { if (s[j] === '\\') { j += 2; continue; } if (s[j] === '"') return j; j++; } return -1; };
  function scanRust(s, st, push) {
    let i = 0;
    if (st.str) {
      const e = rsStrEnd(s, -1);
      if (e < 0) { push('tk-str', s); return; }
      push('tk-str', s.slice(0, e + 1)); i = e + 1; st.str = false;
    }
    if (st.blk) {
      const e = s.indexOf('*/');
      if (e < 0) { push('tk-com', s); return; }
      push('tk-com', s.slice(0, e + 2)); i = e + 2; st.blk = false;
    }
    while (i < s.length) {
      const c = s[i];
      if (c === ' ' || c === '\t') { const j = rsWs(s, i); push('', s.slice(i, j)); i = j; continue; }
      if (c === '/' && s[i + 1] === '/') { push('tk-com', s.slice(i)); i = s.length; continue; }
      if (c === '/' && s[i + 1] === '*') {
        const e = s.indexOf('*/', i + 2);
        if (e < 0) { push('tk-com', s.slice(i)); st.blk = true; i = s.length; }
        else { push('tk-com', s.slice(i, e + 2)); i = e + 2; }
        continue;
      }
      if (c === '"') {
        const e = rsStrEnd(s, i);
        if (e < 0) { push('tk-str', s.slice(i)); st.str = true; i = s.length; }
        else { push('tk-str', s.slice(i, e + 1)); i = e + 1; }
        continue;
      }
      if (c === "'") {
        const chr = /^'(\\.|[^\\'])'/.exec(s.slice(i));
        if (chr) { push('tk-str', chr[0]); i += chr[0].length; continue; }
        const life = /^'[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
        if (life) { push('tk-life', life[0]); i += life[0].length; continue; }
        push('tk-p', c); i++; continue;
      }
      if (c === '#' && s[i + 1] === '[') {
        const m = /^#\[([A-Za-z_][A-Za-z0-9_]*)?/.exec(s.slice(i));
        push('tk-attr', m[0]); i += m[0].length; continue;
      }
      if (/[0-9]/.test(c)) {
        const m = /^[0-9][0-9_]*(\.[0-9_]+)?([uif](8|16|32|64|128|size)?)?/.exec(s.slice(i));
        push('tk-num', m[0]); i += m[0].length; continue;
      }
      if (/[A-Za-z_]/.test(c)) {
        const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
        const w = m[0]; i += w.length;
        const nx = s[i] || '';
        if (RUST_KW.has(w)) push('tk-kw', w);
        else if (nx === '!' || nx === '(') push('tk-fn', w);
        else if (nx === '<' && !/^[A-Z]/.test(w)) push('tk-fn', w);
        else if (/^[A-Z]/.test(w)) push('tk-type', w);
        else push('', w);
        continue;
      }
      push('tk-p', c); i++;
    }
  }

  // JSON: stateless
  function scanJson(s, st, push) {
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === ' ' || c === '\t') { let j = i; while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++; push('', s.slice(i, j)); i = j; continue; }
      if (c === '"') {
        let j = i + 1;
        while (j < s.length && s[j] !== '"') { if (s[j] === '\\') j++; j++; }
        const text = s.slice(i, Math.min(j + 1, s.length));
        let k = j + 1; while (k < s.length && s[k] === ' ') k++;
        push(s[k] === ':' ? 'tk-type' : 'tk-str', text);
        i = j + 1; continue;
      }
      if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(s[i + 1] || ''))) {
        const m = /^-?[0-9]+(\.[0-9]+)?/.exec(s.slice(i));
        push('tk-num', m[0]); i += m[0].length; continue;
      }
      const lit = /^(true|false|null)/.exec(s.slice(i));
      if (lit) { push('tk-kw', lit[0]); i += lit[0].length; continue; }
      push('tk-p', c); i++;
    }
  }

  // plain: one span per line
  function scanPlain(s, st, push) { push('', s); }

  // TOML: stateless per line: [table] header, key = value, # comment,
  // quoted strings, numbers/dates, bare true|false; everything else plain
  function scanToml(s, st, push) {
    let i = 0;
    const head = /^(\s*)(\[[^\]]*\]|([A-Za-z0-9_.-]+)(\s*)(=))/.exec(s);
    if (head) {
      push('', head[1]);
      if (head[2][0] === '[') push('tk-type', head[2]);
      else { push('tk-kw', head[3]); push('', head[4]); push('tk-p', '='); }
      i = head[0].length;
    }
    while (i < s.length) {
      const c = s[i];
      if (c === ' ' || c === '\t') { let j = i; while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++; push('', s.slice(i, j)); i = j; continue; }
      if (c === '#') { push('tk-com', s.slice(i)); break; }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < s.length && s[j] !== c) { if (s[j] === '\\') j++; j++; }
        push('tk-str', s.slice(i, Math.min(j + 1, s.length)));
        i = j + 1; continue;
      }
      if (/[0-9]/.test(c)) {
        // dates first so 1979-05-27 doesn't split into bare numbers; hex before decimal
        const m = /^(?:[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[Tt ][0-9]{2}:[0-9]{2}(?::[0-9]{2})?(?:\.[0-9]+)?(?:[Zz]|[+-][0-9]{2}:[0-9]{2})?)?|0[xob][0-9a-fA-F_]+|[0-9]{2}:[0-9]{2}(?::[0-9]{2})?|[0-9][0-9_]*(?:\.[0-9_]+)*(?:[eE][+-]?[0-9]+)?)/.exec(s.slice(i));
        push('tk-num', m[0]); i += m[0].length; continue;
      }
      const lit = /^(true|false)\b/.exec(s.slice(i));
      if (lit) { push('tk-kw', lit[0]); i += lit[0].length; continue; }
      if (/[A-Za-z_]/.test(c)) {
        const m = /^[A-Za-z0-9_.-]+/.exec(s.slice(i));
        push('', m[0]); i += m[0].length; continue;
      }
      push('tk-p', c); i++;
    }
  }

  // inline pass: `code` spans and [text](url) links on the remaining text
  function mdInline(s, push) {
    const re = /`([^`]+)`|\[([^\]]*)\]\(([^)]*)\)/g;
    let last = 0, m;
    while ((m = re.exec(s))) {
      push('', s.slice(last, m.index));
      if (m[1] !== undefined) push('tk-str', m[0]);
      else { push('', `[${m[2]}](`); push('tk-life', m[3]); push('', ')'); }
      last = m.index + m[0].length;
    }
    push('', s.slice(last));
  }

  // Markdown: line-level rules; only the fence flag carries across lines
  function scanMarkdown(s, st, push) {
    if (st.fence) {
      push('tk-str', s);
      if (/^\s*(```|~~~)/.test(s)) st.fence = false;
      return;
    }
    if (/^\s*(```|~~~)/.test(s)) { st.fence = true; push('tk-str', s); return; }
    if (/^#{1,6} /.test(s)) { push('tk-kw', s); return; }
    if (/^>/.test(s)) { push('tk-com', s); return; }
    const li = /^(\s*)([-*+] |\d+\. )/.exec(s);
    if (li) { push('', li[1]); push('tk-p', li[2]); mdInline(s.slice(li[0].length), push); return; }
    mdInline(s, push);
  }

  /* ===== extra languages (BEGIN)
     Hand-written, single pass per line; multi-line state carries in `st`.
     Lines > LINE_CAP chars: first LINE_CAP are scanned, the rest is emitted
     as one plain token (Lang.scanLine). */
  const LINE_CAP = 2000;
  const setOf = (s) => new Set(s.split(' '));
  const R_ID = /[A-Za-z_$][\w$]*/y;
  const R_NUM = /0[xX][0-9a-fA-F_]+[nlLuU]*|0[bB][01_]+[nlLuU]*|0[oO][0-7_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?[nfFdDlLuUjJ]*/y;
  const mt = (re, s, i) => { re.lastIndex = i; return re.exec(s); };
  const isDigit = (c) => c >= '0' && c <= '9';
  const wsEnd = (s, i) => { let j = i; while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++; return j; };
  const nextCh = (s, i) => s[wsEnd(s, i)] || '';
  // index of closing quote q (backslash escapes), or -1
  const qEnd = (s, i, q) => { for (let j = i + 1; j < s.length; j++) { if (s[j] === '\\') j++; else if (s[j] === q) return j; } return -1; };
  const isUp = (w) => w[0] >= 'A' && w[0] <= 'Z';

  /* --- C-like family: js ts go c cpp java --- */
  const JS_KW = setOf('async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield get set');
  const TS_KW = setOf([...JS_KW].join(' ') + ' abstract as declare enum implements interface is keyof namespace override private protected public readonly satisfies type unique infer module');
  const TS_TYPES = setOf('string number boolean any void never unknown object symbol bigint');
  const GO_KW = setOf('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil iota');
  const GO_TYPES = setOf('string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr byte rune float32 float64 complex64 complex128 bool error any');
  const C_KW = setOf('auto break case const continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef union volatile while true false NULL nullptr');
  const C_TYPES = setOf('int char short long float double void signed unsigned size_t ssize_t bool uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t FILE');
  const CPP_KW = setOf([...C_KW].join(' ') + ' alignas alignof and catch class concept constexpr consteval constinit decltype delete explicit export friend mutable namespace new noexcept not operator or override private protected public requires static_assert template this throw try typename using virtual final');
  const CPP_TYPES = setOf([...C_TYPES].join(' ') + ' string wchar_t auto');
  const JAVA_KW = setOf('abstract assert break case catch class continue default do else enum extends final finally for if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try volatile while true false null var record sealed permits yield');
  const JAVA_TYPES = setOf('int long short byte float double boolean char void String Object');
  const REGEX_KW = setOf('return typeof case in of delete void throw yield await instanceof do else');
  const TYPE_AFTER = setOf('class interface enum extends implements new struct namespace type');

  function mkCLike(cfg) {
    // template text: returns the new index; st.tpl stays true when unterminated
    const tplBody = (s, i, st, push) => {
      const n = s.length;
      for (let j = i; j < n; j++) {
        const ch = s[j];
        if (ch === '\\') { j++; continue; }
        if (ch === '`') { push('tk-str', s.slice(i, j + 1)); st.tpl = false; return j + 1; }
        if (ch === '$' && s[j + 1] === '{') {
          push('tk-str', s.slice(i, j)); push('tk-p', '${');
          st.stack.push(0); st.tpl = false; return j + 2;
        }
      }
      push('tk-str', s.slice(i)); return n;
    };
    return function scan(s, st, push) {
      const n = s.length;
      let i = 0;
      if (st.blk) {
        const e = s.indexOf('*/');
        if (e < 0) { push('tk-com', s); return; }
        push('tk-com', s.slice(0, e + 2)); i = e + 2; st.blk = false;
      } else if (st.raw) {
        const e = s.indexOf(st.raw);
        if (e < 0) { push('tk-str', s); return; }
        push('tk-str', s.slice(0, e + st.raw.length)); i = e + st.raw.length; st.raw = null;
      } else if (st.tpl) i = tplBody(s, 0, st, push);
      const lead = i === 0 ? wsEnd(s, 0) : -1;
      let prev = '', pw = '';
      while (i < n) {
        const c = s[i];
        if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
        if (c === '/') {
          if (s[i + 1] === '/') { push('tk-com', s.slice(i)); return; }
          if (s[i + 1] === '*') {
            const e = s.indexOf('*/', i + 2);
            if (e < 0) { push('tk-com', s.slice(i)); st.blk = true; return; }
            push('tk-com', s.slice(i, e + 2)); i = e + 2; continue;
          }
          if (cfg.regex && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev) || (prev === 'k' && REGEX_KW.has(pw)))) {
            let j = i + 1, cls = false;
            for (; j < n; j++) {
              const ch = s[j];
              if (ch === '\\') j++;
              else if (ch === '[') cls = true;
              else if (ch === ']') cls = false;
              else if (ch === '/' && !cls) break;
            }
            if (j < n) {
              j++; while (j < n && /[a-z]/.test(s[j])) j++;
              push('tk-str', s.slice(i, j)); i = j; prev = 'n'; continue;
            }
          }
        }
        if (c === '#' && cfg.pp && i === lead) {
          const m = mt(/#[ \t]*\w*/y, s, i);
          push('tk-attr', m[0]); i += m[0].length;
          const inc = mt(/[ \t]*<[^>\n]*>/y, s, i);
          if (inc && /include/.test(m[0])) { push('', inc[0].slice(0, inc[0].indexOf('<'))); push('tk-str', inc[0].slice(inc[0].indexOf('<'))); i += inc[0].length; }
          continue;
        }
        if (c === '"' || c === "'") {
          if (cfg.tb && c === '"' && s.startsWith('"""', i)) {
            const e = s.indexOf('"""', i + 3);
            if (e < 0) { push('tk-str', s.slice(i)); st.raw = '"""'; return; }
            push('tk-str', s.slice(i, e + 3)); i = e + 3; prev = 'n'; continue;
          }
          const e = qEnd(s, i, c);
          if (e < 0) { push('tk-str', s.slice(i)); return; }
          push('tk-str', s.slice(i, e + 1)); i = e + 1; prev = 'n'; continue;
        }
        if (c === '`') {
          if (cfg.tpl) { push('tk-str', '`'); st.tpl = true; i = tplBody(s, i + 1, st, push); prev = 'n'; continue; }
          if (cfg.rawTick) {
            const e = s.indexOf('`', i + 1);
            if (e < 0) { push('tk-str', s.slice(i)); st.raw = '`'; return; }
            push('tk-str', s.slice(i, e + 1)); i = e + 1; prev = 'n'; continue;
          }
        }
        if (cfg.tpl && st.stack.length) {
          if (c === '{') { st.stack[st.stack.length - 1]++; push('tk-p', c); i++; prev = c; continue; }
          if (c === '}') {
            const top = st.stack.length - 1;
            if (st.stack[top] === 0) { st.stack.pop(); push('tk-p', c); st.tpl = true; i = tplBody(s, i + 1, st, push); prev = 'n'; continue; }
            st.stack[top]--; push('tk-p', c); i++; prev = c; continue;
          }
        }
        if (c === '@' && cfg.at) {
          const m = mt(/@[A-Za-z_$][\w$.]*/y, s, i);
          if (m) { push('tk-attr', m[0]); i += m[0].length; prev = 'n'; continue; }
        }
        if (isDigit(c) || (c === '.' && isDigit(s[i + 1] || ''))) {
          const m = mt(R_NUM, s, i);
          push('tk-num', m[0]); i += m[0].length; prev = 'n'; continue;
        }
        const m = mt(R_ID, s, i);
        if (m) {
          const w = m[0]; i += w.length;
          const nx = nextCh(s, i);
          const member = prev === '.';
          if (!member && cfg.kw.has(w)) { push('tk-kw', w); prev = 'k'; }
          else if (!member && cfg.fnKw && pw === cfg.fnKw) { push('tk-fn', w); prev = 'w'; }
          else if (!member && TYPE_AFTER.has(pw) && cfg.kw.has(pw)) { push('tk-type', w); prev = 'w'; }
          else if (nx === '(') { push('tk-fn', w); prev = 'w'; }
          else if (cfg.types.has(w)) { push('tk-type', w); prev = 'w'; }
          else if (isUp(w) && !(w.length > 1 && /^[A-Z0-9_]+$/.test(w))) { push('tk-type', w); prev = 'w'; }
          else { push('', w); prev = 'w'; }
          pw = w; continue;
        }
        push('tk-p', c); i++; prev = c;
      }
    };
  }
  const cInit = () => ({ blk: false, raw: null, tpl: false, stack: [] });
  const scanJs = mkCLike({ kw: JS_KW, types: new Set(), fnKw: 'function', tpl: true, regex: true });
  const scanTs = mkCLike({ kw: TS_KW, types: TS_TYPES, fnKw: 'function', tpl: true, regex: true, at: true });
  const scanGo = mkCLike({ kw: GO_KW, types: GO_TYPES, fnKw: 'func', rawTick: true });
  const scanC = mkCLike({ kw: C_KW, types: C_TYPES, fnKw: '', pp: true });
  const scanCpp = mkCLike({ kw: CPP_KW, types: CPP_TYPES, fnKw: '', pp: true });
  const scanJava = mkCLike({ kw: JAVA_KW, types: JAVA_TYPES, fnKw: '', at: true, tb: true });

  /* --- Python --- */
  const PY_KW = setOf('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None');
  const PY_TY = setOf('int str float list dict set tuple bool bytes object frozenset complex bytearray Exception');
  function pyStr(push, text, f) {
    if (!f) { push('tk-str', text); return; }
    const re = /\{\{|\{[^{}\n]*\}/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m[0] === '{{') continue;
      push('tk-str', text.slice(last, m.index)); push('tk-p', '{');
      push('', m[0].slice(1, -1)); push('tk-p', '}');
      last = re.lastIndex;
    }
    push('tk-str', text.slice(last));
  }
  const pyEnd = (s, from, t) => { for (let j = from; j < s.length; j++) { if (s[j] === '\\') j++; else if (s.startsWith(t, j)) return j; } return -1; };
  function scanPy(s, st, push) {
    const n = s.length;
    let i = 0;
    if (st.tq) {
      const e = pyEnd(s, 0, st.tq);
      if (e < 0) { pyStr(push, s, st.f); return; }
      pyStr(push, s.slice(0, e + 3), st.f); i = e + 3; st.tq = null;
    }
    const lead = i === 0 ? wsEnd(s, 0) : -1;
    let prev = '', pw = '';
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
      if (c === '#') { push('tk-com', s.slice(i)); return; }
      if (c === '@' && i === lead) {
        const m = mt(/@[\w.]+/y, s, i);
        if (m) { push('tk-attr', m[0]); i += m[0].length; continue; }
      }
      const pm = (c === '"' || c === "'") ? null : (/[rRbBuUfF]/.test(c) ? mt(/[rRbBuUfF]{1,2}(?=["'])/y, s, i) : null);
      if (c === '"' || c === "'" || pm) {
        const pre = pm ? pm[0] : '';
        const q = i + pre.length, qc = s[q], f = /[fF]/.test(pre);
        if (s.startsWith(qc + qc + qc, q)) {
          const t = qc + qc + qc;
          const e = pyEnd(s, q + 3, t);
          if (e < 0) { pyStr(push, s.slice(i), f); st.tq = t; st.f = f; return; }
          pyStr(push, s.slice(i, e + 3), f); i = e + 3;
        } else {
          const e = qEnd(s, q, qc);
          if (e < 0) { pyStr(push, s.slice(i), f); return; }
          pyStr(push, s.slice(i, e + 1), f); i = e + 1;
        }
        prev = 'n'; continue;
      }
      if (isDigit(c) || (c === '.' && isDigit(s[i + 1] || ''))) {
        const m = mt(R_NUM, s, i); push('tk-num', m[0]); i += m[0].length; prev = 'n'; continue;
      }
      const m = mt(R_ID, s, i);
      if (m) {
        const w = m[0]; i += w.length;
        const nx = nextCh(s, i), member = prev === '.';
        if (!member && PY_KW.has(w)) push('tk-kw', w);
        else if (pw === 'def') push('tk-fn', w);
        else if (pw === 'class') push('tk-type', w);
        else if (w === 'self' || w === 'cls') push('tk-life', w);
        else if (nx === '(') push('tk-fn', w);
        else if (!member && PY_TY.has(w)) push('tk-type', w);
        else if (isUp(w) && !(w.length > 1 && /^[A-Z0-9_]+$/.test(w))) push('tk-type', w);
        else push('', w);
        prev = 'w'; pw = w; continue;
      }
      push('tk-p', c); i++; prev = c;
    }
  }

  /* --- CSS --- */
  const R_CSSID = /-*[A-Za-z_][\w-]*/y;
  const R_CSSNUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:%|[A-Za-z]+)?/y;
  function scanCss(s, st, push) {
    const n = s.length;
    let i = 0;
    if (st.blk) {
      const e = s.indexOf('*/');
      if (e < 0) { push('tk-com', s); return; }
      push('tk-com', s.slice(0, e + 2)); i = e + 2; st.blk = false;
    }
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
      if (c === '/' && s[i + 1] === '*') {
        const e = s.indexOf('*/', i + 2);
        if (e < 0) { push('tk-com', s.slice(i)); st.blk = true; return; }
        push('tk-com', s.slice(i, e + 2)); i = e + 2; continue;
      }
      if (c === '"' || c === "'") {
        const e = qEnd(s, i, c);
        if (e < 0) { push('tk-str', s.slice(i)); return; }
        push('tk-str', s.slice(i, e + 1)); i = e + 1; continue;
      }
      if (c === '{') { st.stack.push(st.nest ? 'n' : 'd'); st.nest = false; st.val = false; st.paren = 0; push('tk-p', c); i++; continue; }
      if (c === '}') { st.stack.pop(); st.val = false; st.paren = 0; push('tk-p', c); i++; continue; }
      if (c === ';') { st.val = false; st.nest = false; push('tk-p', c); i++; continue; }
      if (c === '@') {
        const m = mt(/@[\w-]+/y, s, i);
        if (m) { st.nest = /^@(media|supports|layer|container|document|scope|starting-style)$/.test(m[0]); push('tk-attr', m[0]); i += m[0].length; continue; }
      }
      const decl = st.stack.length > 0 && st.stack[st.stack.length - 1] === 'd';
      if (decl) {
        if (c === ':' && !st.val && st.paren === 0) { st.val = true; push('tk-p', c); i++; continue; }
        if (c === '#') {
          const m = mt(/#[0-9a-fA-F]+/y, s, i);
          if (m) { push('tk-num', m[0]); i += m[0].length; continue; }
        }
        if (isDigit(c) || ((c === '.' || c === '-' || c === '+') && (isDigit(s[i + 1] || '') || (s[i + 1] === '.' && isDigit(s[i + 2] || ''))))) {
          const m = mt(R_CSSNUM, s, i);
          if (m) { push('tk-num', m[0]); i += m[0].length; continue; }
        }
        if (c === '!') {
          const m = mt(/!\s*important/y, s, i);
          if (m) { push('tk-kw', m[0]); i += m[0].length; continue; }
        }
        const m = mt(R_CSSID, s, i);
        if (m) {
          const w = m[0]; i += w.length;
          const nx = nextCh(s, i);
          if (!st.val) push(nx === ':' ? (w.startsWith('--') ? 'tk-life' : 'tk-type') : '', w);
          else if (w.startsWith('--')) push('tk-life', w);
          else if (w === 'url' && s[i] === '(' && s[i + 1] !== '"' && s[i + 1] !== "'") {
            push('tk-fn', w); push('tk-p', '(');
            const e = s.indexOf(')', i + 1);
            const stop = e < 0 ? n : e;
            push('tk-str', s.slice(i + 1, stop)); i = stop;
          } else push(nx === '(' ? 'tk-fn' : '', w);
          continue;
        }
        if (c === '(') st.paren++; else if (c === ')' && st.paren > 0) st.paren--;
        push('tk-p', c); i++; continue;
      }
      // selector / at-rule prelude
      if ((c === '.' || c === '#') && s[i + 1] !== undefined) {
        const m = mt(/-*[A-Za-z_][\w-]*/y, s, i + 1);
        if (m) { push(c === '.' ? 'tk-type' : 'tk-fn', c + m[0]); i += 1 + m[0].length; continue; }
      }
      if (c === ':') {
        const m = mt(/::?-*[A-Za-z_][\w-]*/y, s, i);
        if (m) { push('tk-life', m[0]); i += m[0].length; continue; }
      }
      if (c === '[') {
        const e = s.indexOf(']', i);
        const stop = e < 0 ? n : e + 1;
        push('tk-attr', s.slice(i, stop)); i = stop; continue;
      }
      if (isDigit(c) || (c === '.' && isDigit(s[i + 1] || ''))) {
        const m = mt(R_CSSNUM, s, i); push('tk-num', m[0]); i += m[0].length; continue;
      }
      const m = mt(R_CSSID, s, i);
      if (m) { push(m[0].startsWith('--') ? 'tk-life' : 'tk-kw', m[0]); i += m[0].length; continue; }
      push('tk-p', c); i++;
    }
  }
  const cssInit = () => ({ blk: false, stack: [], nest: false, val: false, paren: 0 });

  /* --- HTML (+ embedded <script>/<style>, best effort) --- */
  const jsScanFn = scanJs;
  function scanHtml(s, st, push) {
    const n = s.length;
    let i = 0;
    while (i < n) {
      if (st.com) {
        const e = s.indexOf('-->', i);
        if (e < 0) { push('tk-com', s.slice(i)); return; }
        push('tk-com', s.slice(i, e + 3)); i = e + 3; st.com = false; continue;
      }
      if (st.q) {
        const e = s.indexOf(st.q, i);
        if (e < 0) { push('tk-str', s.slice(i)); return; }
        push('tk-str', s.slice(i, e + 1)); i = e + 1; st.q = null; continue;
      }
      if (st.inTag) {
        const c = s[i];
        if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
        if (c === '>') {
          push('tk-p', c); i++; st.inTag = false;
          if (!st.closing && !st.selfc && (st.name === 'script' || st.name === 'style')) st.raw = st.name;
          continue;
        }
        if (c === '/' && s[i + 1] === '>') { push('tk-p', '/>'); i += 2; st.inTag = false; continue; }
        if (c === '"' || c === "'") {
          const e = s.indexOf(c, i + 1);
          if (e < 0) { push('tk-str', s.slice(i)); st.q = c; return; }
          push('tk-str', s.slice(i, e + 1)); i = e + 1; continue;
        }
        if (c === '=') { push('tk-p', c); i++; continue; }
        const m = mt(/[^\s=>\/"']+/y, s, i);
        if (m) { push('tk-type', m[0]); i += m[0].length; } else { push('tk-p', c); i++; }
        continue;
      }
      if (st.raw) {
        const e = s.toLowerCase().indexOf('</' + st.raw, i);
        const stop = e < 0 ? n : e;
        if (stop > i) {
          const seg = s.slice(i, stop);
          if (st.raw === 'script') jsScanFn(seg, st.js, push); else scanCss(seg, st.css, push);
        }
        if (e < 0) return;
        i = e; st.raw = null; continue;
      }
      const lt = s.indexOf('<', i);
      if (lt < 0) { push('', s.slice(i)); return; }
      if (lt > i) push('', s.slice(i, lt));
      i = lt;
      if (s.startsWith('<!--', i)) { push('tk-com', '<!--'); st.com = true; i += 4; continue; }
      if (s[i + 1] === '!') {
        const e = s.indexOf('>', i);
        const stop = e < 0 ? n : e + 1;
        push('tk-kw', s.slice(i, stop)); i = stop; continue;
      }
      const m = mt(/<(\/?)([A-Za-z][\w:-]*)/y, s, i);
      if (m) {
        push('tk-p', '<' + m[1]); push('tk-kw', m[2]);
        st.name = m[2].toLowerCase(); st.closing = !!m[1]; st.selfc = false; st.inTag = true;
        i += m[0].length; continue;
      }
      push('tk-p', '<'); i++;
    }
  }
  const htmlInit = () => ({ com: false, q: null, inTag: false, closing: false, selfc: false, name: '', raw: null, js: cInit(), css: cssInit() });

  /* --- Shell / Dockerfile / Makefile (+ .env) --- */
  const SH_KW = setOf('if then else elif fi for while until do done case esac in function select time export local declare readonly return exit break continue source alias unset set shift trap eval exec');
  const SH_CMD_KW = setOf('if then else elif do while until time export local declare readonly');
  const DOCKER_KW = setOf('FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL MAINTAINER AS');
  const MAKE_KW = /^(ifeq|ifneq|ifdef|ifndef|else|endif|include|-include|sinclude|define|endef|export|unexport|override|vpath)\b/;
  const R_SHVAR = /\$(?:\{[^}]*\}|[A-Za-z_]\w*|[0-9@#?$!*-])/y;
  const R_MKVAR = /\$(?:\([^)]*\)|\{[^}]*\}|[@<^?*%+]|[A-Za-z])/y;
  function mkShell(mode) {
    const R_VAR = mode === 'make' ? R_MKVAR : R_SHVAR;
    // string body from `from`; `start` = where the emitted piece begins
    const shStr = (s, start, from, q, st, push) => {
      const n = s.length;
      let j = from, st0 = start;
      while (j < n) {
        const ch = s[j];
        if (q === '"' && ch === '\\') { j += 2; continue; }
        if (ch === q) { push('tk-str', s.slice(st0, j + 1)); st.q = null; return j + 1; }
        if (q === '"' && ch === '$') {
          const m = mt(R_VAR, s, j);
          if (m) { push('tk-str', s.slice(st0, j)); push('tk-life', m[0]); j += m[0].length; st0 = j; continue; }
        }
        j++;
      }
      push('tk-str', s.slice(st0)); st.q = q; return n;
    };
    return function scan(s, st, push) {
      const n = s.length;
      let i = 0, cmd = true, lead = true;
      if (st.hd !== null) {
        push('tk-str', s);
        if ((st.hdTab ? s.replace(/^\t+/, '') : s) === st.hd) st.hd = null;
        return;
      }
      if (st.q) { i = shStr(s, 0, 0, st.q, st, push); lead = false; }
      else if (mode === 'make' && s[0] !== '\t') {
        const kw = MAKE_KW.exec(s);
        if (kw) { push('tk-kw', kw[0]); i = kw[0].length; cmd = false; }
        else {
          const as = mt(/([A-Za-z_][\w.]*)([ \t]*)([:?+]?=)/y, s, 0);
          if (as) { push('tk-type', as[1]); push('', as[2]); push('tk-p', as[3]); i = as[0].length; cmd = false; }
          else {
            const tg = mt(/([\w.\/%$()-]+(?:[ \t]+[\w.\/%$()-]+)*)([ \t]*):(?!=)/y, s, 0);
            if (tg) { push('tk-type', tg[1]); push('', tg[2]); push('tk-p', ':'); i = tg[0].length; cmd = false; }
          }
        }
      }
      while (i < n) {
        const c = s[i];
        if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
        if (c === '#' && (i === 0 || s[i - 1] === ' ' || s[i - 1] === '\t')) { push('tk-com', s.slice(i)); return; }
        if (c === '"' || c === "'") { i = shStr(s, i, i + 1, c, st, push); lead = false; cmd = false; continue; }
        if (c === '$') {
          const m = mt(R_VAR, s, i);
          if (m) { push('tk-life', m[0]); i += m[0].length; lead = false; cmd = false; continue; }
          if (mode !== 'make' && s[i + 1] === '(') { push('tk-p', '$('); i += 2; cmd = true; lead = false; continue; }
        }
        if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<' && mode === 'sh') {
          const m = mt(/<<(-?)[ \t]*(["']?)([A-Za-z_]\w*)\2/y, s, i);
          if (m) { push('tk-p', m[0]); st.hd = m[3]; st.hdTab = !!m[1]; i += m[0].length; lead = false; continue; }
        }
        if ('|&;(){}[]<>='.includes(c) || c === '`') {
          push('tk-p', c); i++; lead = false;
          if ('|&;({`'.includes(c)) cmd = true;
          continue;
        }
        if (c === '\\') { push('', s.slice(i, i + 2)); i += 2; continue; }
        if (c === '-' && (i === 0 || s[i - 1] === ' ' || s[i - 1] === '\t') && /[-A-Za-z0-9]/.test(s[i + 1] || '')) {
          const m = mt(/--?[A-Za-z0-9][\w-]*/y, s, i);
          if (m) { push('tk-attr', m[0]); i += m[0].length; lead = false; continue; }
        }
        const m = mt(/[^\s"'$`|&;()<>#=\\{}[\]]+/y, s, i);
        if (m) {
          const w = m[0]; const e = i + w.length;
          i = e;
          if (s[e] === '=' && cmd && /^[A-Za-z_]\w*$/.test(w)) { push('tk-type', w); push('tk-p', '='); i++; lead = false; continue; }
          if (mode === 'docker' && lead && DOCKER_KW.has(w.toUpperCase()) && w === w.toUpperCase()) {
            push('tk-kw', w); cmd = w === 'RUN' || w === 'CMD' || w === 'ENTRYPOINT'; lead = false; continue;
          }
          lead = false;
          if (mode !== 'make' && SH_KW.has(w) && (mode !== 'docker' || cmd)) { push('tk-kw', w); cmd = SH_CMD_KW.has(w); continue; }
          if (mode === 'docker' && w === 'AS') { push('tk-kw', w); cmd = false; continue; }
          if (/^[0-9]+$/.test(w)) { push('tk-num', w); cmd = false; continue; }
          if (cmd) { push('tk-fn', w); cmd = false; continue; }
          push('', w); continue;
        }
        push('', c); i++; lead = false;
      }
    };
  }
  const shInit = () => ({ q: null, hd: null, hdTab: false });

  /* --- YAML --- */
  const R_YNUM = /^[-+]?(?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$|^0x[0-9a-fA-F]+$/;
  const Y_KW = setOf('true false null yes no on off ~ True False Null TRUE FALSE NULL Yes No');
  function scanYaml(s, st, push) {
    const n = s.length;
    const ind = wsEnd(s, 0);
    if (st.bs >= 0) {
      if (ind === n || ind > st.bs) { push('tk-str', s); return; }
      st.bs = -1;
    }
    if (ind === n) { push('', s); return; }
    let i = ind, base = ind;
    push('', s.slice(0, ind));
    if (s[i] === '#') { push('tk-com', s.slice(i)); return; }
    if ((s.startsWith('---', i) || s.startsWith('...', i)) && (n - i === 3 || s[i + 3] === ' ')) { push('tk-p', s.slice(i, i + 3)); i += 3; }
    while (s[i] === '-' && (i + 1 === n || s[i + 1] === ' ')) {
      push('tk-p', '-'); i++;
      const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; base = i;
    }
    // key: quoted or plain up to ': ' (comment-aware)
    if (i < n && !'[{&*!|>#%@`'.includes(s[i])) {
      let colon = -1;
      if (s[i] === '"' || s[i] === "'") {
        const e = qEnd(s, i, s[i]);
        if (e > 0) { const k = wsEnd(s, e + 1); if (s[k] === ':' && (k + 1 === n || s[k + 1] === ' ')) colon = k; }
      } else {
        for (let j = i; j < n; j++) {
          const ch = s[j];
          if (ch === ':' && (j + 1 === n || s[j + 1] === ' ' || s[j + 1] === '\t')) { colon = j; break; }
          if (ch === '#' && (s[j - 1] === ' ' || s[j - 1] === '\t')) break;
        }
      }
      if (colon > 0) {
        const key = s.slice(i, colon), t = key.trimEnd();
        push('tk-type', t); push('', key.slice(t.length)); push('tk-p', ':');
        i = colon + 1;
      }
    }
    let first = true;
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
      if (c === '#' && (i === 0 || s[i - 1] === ' ' || s[i - 1] === '\t')) { push('tk-com', s.slice(i)); return; }
      if (c === '"') {
        const e = qEnd(s, i, c);
        if (e < 0) { push('tk-str', s.slice(i)); return; }
        push('tk-str', s.slice(i, e + 1)); i = e + 1; first = false; continue;
      }
      if (c === "'") {
        let j = i + 1;
        for (; j < n; j++) { if (s[j] === "'") { if (s[j + 1] === "'") j++; else break; } }
        push('tk-str', s.slice(i, Math.min(j + 1, n))); i = j + 1; first = false; continue;
      }
      if ('[]{},'.includes(c)) { push('tk-p', c); i++; first = false; continue; }
      if (c === '&' || c === '*' || c === '!') {
        const m = mt(/[&*!][^\s,\[\]{}]*/y, s, i);
        push('tk-attr', m[0]); i += m[0].length; first = false; continue;
      }
      if (first && (c === '|' || c === '>')) {
        const m = mt(/[|>][+-]?\d?(?=\s|$)/y, s, i);
        if (m) { push('tk-p', m[0]); i += m[0].length; st.bs = base; first = false; continue; }
      }
      const m = mt(/[^\s,\[\]{}]+/y, s, i);
      const w = m[0]; i += w.length; first = false;
      if (w.length > 1 && w[w.length - 1] === ':') { push('tk-type', w.slice(0, -1)); push('tk-p', ':'); }
      else if (R_YNUM.test(w)) push('tk-num', w);
      else if (Y_KW.has(w)) push('tk-kw', w);
      else push('', w);
    }
  }

  /* --- SQL --- */
  const SQL_KW = setOf('SELECT FROM WHERE AND OR NOT NULL IS IN LIKE BETWEEN EXISTS INSERT INTO VALUES UPDATE SET DELETE CREATE ALTER DROP TABLE VIEW INDEX DATABASE SCHEMA JOIN INNER LEFT RIGHT FULL OUTER CROSS ON USING AS GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL DISTINCT CASE WHEN THEN ELSE END ASC DESC PRIMARY KEY FOREIGN REFERENCES UNIQUE DEFAULT CHECK CONSTRAINT ADD COLUMN TRUE FALSE BEGIN COMMIT ROLLBACK TRANSACTION WITH RECURSIVE RETURNING TRIGGER PROCEDURE FUNCTION IF REPLACE TRUNCATE GRANT REVOKE EXPLAIN OVER PARTITION CASCADE RESTRICT AUTOINCREMENT AUTO_INCREMENT ENGINE TEMPORARY TEMP PRAGMA');
  const SQL_TY = setOf('INT INTEGER BIGINT SMALLINT TINYINT SERIAL BIGSERIAL DECIMAL NUMERIC FLOAT REAL DOUBLE BOOLEAN BOOL CHAR VARCHAR TEXT BLOB DATE TIME TIMESTAMP TIMESTAMPTZ DATETIME JSON JSONB UUID BYTEA');
  function scanSql(s, st, push) {
    const n = s.length;
    let i = 0;
    if (st.blk) {
      const e = s.indexOf('*/');
      if (e < 0) { push('tk-com', s); return; }
      push('tk-com', s.slice(0, e + 2)); i = e + 2; st.blk = false;
    } else if (st.q) {
      let j = 0;
      for (; j < n; j++) { if (s[j] === "'") { if (s[j + 1] === "'") j++; else break; } }
      if (j >= n) { push('tk-str', s); return; }
      push('tk-str', s.slice(0, j + 1)); i = j + 1; st.q = false;
    }
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t') { const j = wsEnd(s, i); push('', s.slice(i, j)); i = j; continue; }
      if (c === '-' && s[i + 1] === '-') { push('tk-com', s.slice(i)); return; }
      if (c === '/' && s[i + 1] === '*') {
        const e = s.indexOf('*/', i + 2);
        if (e < 0) { push('tk-com', s.slice(i)); st.blk = true; return; }
        push('tk-com', s.slice(i, e + 2)); i = e + 2; continue;
      }
      if (c === "'") {
        let j = i + 1;
        for (; j < n; j++) { if (s[j] === "'") { if (s[j + 1] === "'") j++; else break; } }
        if (j >= n) { push('tk-str', s.slice(i)); st.q = true; return; }
        push('tk-str', s.slice(i, j + 1)); i = j + 1; continue;
      }
      if (c === '"' || c === '`') {
        const e = s.indexOf(c, i + 1);
        const stop = e < 0 ? n : e + 1;
        push('tk-type', s.slice(i, stop)); i = stop; continue;
      }
      if (isDigit(c)) { const m = mt(R_NUM, s, i); push('tk-num', m[0]); i += m[0].length; continue; }
      const m = mt(R_ID, s, i);
      if (m) {
        const w = m[0]; i += w.length;
        const u = w.toUpperCase();
        if (SQL_KW.has(u)) push('tk-kw', w);
        else if (SQL_TY.has(u)) push('tk-type', w);
        else if (nextCh(s, i) === '(') push('tk-fn', w);
        else push('', w);
        continue;
      }
      push('tk-p', c); i++;
    }
  }

  /* --- ignore files: '#' comments only --- */
  function scanIgnore(s, st, push) {
    const k = wsEnd(s, 0);
    if (s[k] === '#') { push('', s.slice(0, k)); push('tk-com', s.slice(k)); }
    else if (s[0] === '!') { push('tk-kw', '!'); push('', s.slice(1)); }
    else push('', s);
  }

  /* ===== extra languages (END) ===== */

  const emptyInit = () => ({});
  const LANGS = {
    rust: { init: rustInit, scan: scanRust, cap: Infinity },
    json: { init: emptyInit, scan: scanJson, cap: Infinity, stateless: true },
    toml: { init: emptyInit, scan: scanToml, cap: Infinity, stateless: true },
    markdown: { init: () => ({ fence: false }), scan: scanMarkdown, cap: Infinity },
    plain: { init: emptyInit, scan: scanPlain, cap: Infinity, stateless: true },
    javascript: { init: cInit, scan: scanJs, cap: LINE_CAP },
    typescript: { init: cInit, scan: scanTs, cap: LINE_CAP },
    python: { init: () => ({ tq: null, f: false }), scan: scanPy, cap: LINE_CAP },
    html: { init: htmlInit, scan: scanHtml, cap: LINE_CAP },
    css: { init: cssInit, scan: scanCss, cap: LINE_CAP },
    shell: { init: shInit, scan: mkShell('sh'), cap: LINE_CAP },
    dockerfile: { init: shInit, scan: mkShell('docker'), cap: LINE_CAP },
    makefile: { init: shInit, scan: mkShell('make'), cap: LINE_CAP },
    yaml: { init: () => ({ bs: -1 }), scan: scanYaml, cap: LINE_CAP },
    go: { init: cInit, scan: scanGo, cap: LINE_CAP },
    c: { init: cInit, scan: scanC, cap: LINE_CAP },
    cpp: { init: cInit, scan: scanCpp, cap: LINE_CAP },
    java: { init: cInit, scan: scanJava, cap: LINE_CAP },
    sql: { init: () => ({ blk: false, q: false }), scan: scanSql, cap: LINE_CAP },
    gitignore: { init: emptyInit, scan: scanIgnore, cap: LINE_CAP, stateless: true },
  };

  // keyword lists shared with the scanners (the same Sets) for autocomplete; languages without a list get none
  const KW = {
    rust: RUST_KW, javascript: JS_KW, typescript: TS_KW, go: GO_KW, c: C_KW, cpp: CPP_KW, java: JAVA_KW,
    python: PY_KW, shell: SH_KW, dockerfile: DOCKER_KW, sql: SQL_KW, yaml: Y_KW,
  };

  const def = (id) => LANGS[id] || LANGS.plain;

  // scan one line with the long-line cap applied; unknown ids scan as plain
  function scanLine(id, s, st, push) {
    const d = def(id);
    if (s.length > d.cap) { d.scan(s.slice(0, d.cap), st, push); push('', s.slice(d.cap)); }
    else d.scan(s, st, push);
  }

  // batch reference: per-line arrays of { cls, text }, state carried from line to line
  function lex(id, lines) {
    const d = def(id);
    const st = d.init(), out = new Array(lines.length);
    for (let y = 0; y < lines.length; y++) {
      const toks = [];
      scanLine(id, lines[y], st, (cls, text) => { if (text) toks.push({ cls, text }); });
      out[y] = toks;
    }
    return out;
  }

  /* ===== Symbol extraction (Stage 0) ===== */
  const SYMBOL_PARSERS = {};

  // Helper: strip comments/strings best-effort for regex-based parsing
  const stripRustComments = (text) => {
    // Remove block comments, line comments, and strings
    let out = '', i = 0;
    while (i < text.length) {
      if (text[i] === '/' && text[i + 1] === '/') {
        while (i < text.length && text[i] !== '\n') i++;
      } else if (text[i] === '/' && text[i + 1] === '*') {
        i += 2;
        while (i < text.length - 1 && !(text[i] === '*' && text[i + 1] === '/')) i++;
        i += 2;
      } else if (text[i] === '"') {
        i++;
        while (i < text.length && text[i] !== '"') { if (text[i] === '\\') i++; i++; }
        i++;
      } else {
        out += text[i];
        i++;
      }
    }
    return out;
  };

  SYMBOL_PARSERS.rust = (text) => {
    const cleaned = stripRustComments(text);
    const lines = cleaned.split('\n');
    const syms = [];
    for (let y = 0; y < lines.length; y++) {
      const line = lines[y];
      const m = /^(?:\s*(?:pub\s+)?)(fn|struct|enum|impl|trait|const|static)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (m) {
        const kind = m[1] === 'fn' ? 'function' :
                     m[1] === 'struct' ? 'struct' :
                     m[1] === 'enum' ? 'enum' :
                     m[1] === 'impl' ? 'impl' :
                     m[1] === 'trait' ? 'trait' : 'constant';
        syms.push({ kind, name: m[2], line: y, col: 0 });
      }
    }
    return syms;
  };

  // Helper: strip JS/TS comments/strings
  const stripJsComments = (text) => {
    let out = '', i = 0;
    while (i < text.length) {
      if (text[i] === '/' && text[i + 1] === '/') {
        while (i < text.length && text[i] !== '\n') i++;
      } else if (text[i] === '/' && text[i + 1] === '*') {
        i += 2;
        while (i < text.length - 1 && !(text[i] === '*' && text[i + 1] === '/')) i++;
        i += 2;
      } else if (text[i] === '"' || text[i] === "'") {
        const q = text[i];
        i++;
        while (i < text.length && text[i] !== q) { if (text[i] === '\\') i++; i++; }
        i++;
      } else if (text[i] === '`') {
        i++;
        while (i < text.length && text[i] !== '`') { if (text[i] === '\\') i++; else if (text[i] === '$' && text[i + 1] === '{') { i += 2; let depth = 1; while (i < text.length && depth > 0) { if (text[i] === '{') depth++; else if (text[i] === '}') depth--; i++; } } else i++; }
        i++;
      } else {
        out += text[i];
        i++;
      }
    }
    return out;
  };

  SYMBOL_PARSERS.javascript = SYMBOL_PARSERS.typescript = (text) => {
    const cleaned = stripJsComments(text);
    const lines = cleaned.split('\n');
    const syms = [];
    for (let y = 0; y < lines.length; y++) {
      const line = lines[y];
      // function name
      let m = /^(?:\s*)(function\s+([A-Za-z_$][A-Za-z0-9_$]*))/.exec(line);
      if (m) { syms.push({ kind: 'function', name: m[2], line: y, col: 0 }); continue; }
      // class Name
      m = /^(?:\s*)(class\s+([A-Za-z_$][A-Za-z0-9_$]*))/.exec(line);
      if (m) { syms.push({ kind: 'class', name: m[2], line: y, col: 0 }); continue; }
      // const/let/var name = (arrow function or value)
      // Handle TS type annotations: const name: Type = ...
      m = /^(?:\s*)(const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:\s*[^=]+)?\s*=\s*(\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/.exec(line);
      if (m) { syms.push({ kind: 'function', name: m[2], line: y, col: 0 }); continue; }
      m = /^(?:\s*)(const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:\s*[^=]+)?\s*=/.exec(line);
      if (m) {
        const kind = m[1] === 'const' ? 'constant' : 'variable';
        syms.push({ kind, name: m[2], line: y, col: 0 });
      }
    }
    return syms;
  };

  // Helper: strip Python comments/strings
  const stripPyComments = (text) => {
    let out = '', i = 0;
    while (i < text.length) {
      if (text[i] === '#') {
        while (i < text.length && text[i] !== '\n') i++;
      } else if (text[i] === '"' || text[i] === "'") {
        const q = text[i];
        if (text.slice(i, i + 3) === q + q + q) {
          const tq = q + q + q;
          i += 3;
          while (i < text.length - 2 && text.slice(i, i + 3) !== tq) i++;
          i += 3;
        } else {
          i++;
          while (i < text.length && text[i] !== q) { if (text[i] === '\\') i++; i++; }
          i++;
        }
      } else {
        out += text[i];
        i++;
      }
    }
    return out;
  };

  SYMBOL_PARSERS.python = (text) => {
    const cleaned = stripPyComments(text);
    const lines = cleaned.split('\n');
    const syms = [];
    for (let y = 0; y < lines.length; y++) {
      const line = lines[y];
      let m = /^(\s*)(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (m) {
        // Skip nested definitions (indented) - only top-level
        const kind = m[2] === 'def' ? 'function' : 'class';
        syms.push({ kind, name: m[3], line: y, col: m[1].length });
      }
    }
    return syms;
  };

  SYMBOL_PARSERS.go = (text) => {
    const cleaned = stripJsComments(text); // Go uses same // /* */ comments
    const lines = cleaned.split('\n');
    const syms = [];
    for (let y = 0; y < lines.length; y++) {
      const line = lines[y];
      // func name or func (recv) name
      let m = /^(\s*)func\s+(\([A-Za-z_*][^)]*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (m) {
        const kind = m[2] ? 'method' : 'function';
        syms.push({ kind, name: m[3], line: y, col: m[1].length });
        continue;
      }
      // type Name struct/interface
      m = /^(\s*)type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)/.exec(line);
      if (m) {
        const kind = m[3] === 'struct' ? 'struct' : 'interface';
        syms.push({ kind, name: m[2], line: y, col: m[1].length });
        continue;
      }
      // const name
      m = /^(\s*)const\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (m) { syms.push({ kind: 'constant', name: m[2], line: y, col: m[1].length }); }
    }
    return syms;
  };

  SYMBOL_PARSERS.markdown = (text) => {
    const lines = text.split('\n');
    const syms = [];
    for (let y = 0; y < lines.length; y++) {
      const line = lines[y];
      const m = /^(\s*)(#{1,6})\s+(.+)$/.exec(line);
      if (m) {
        const level = m[2].length;
        syms.push({ kind: 'heading', name: m[3].trim(), line: y, col: m[1].length, level });
      }
    }
    return syms;
  };

  function symbols(text, langId) {
    const parser = SYMBOL_PARSERS[langId];
    return parser ? parser(text) : [];
  }

  /* ===== extension API ===== */
  function register(id, langDef) {
    if (!id || typeof id !== 'string') { console.warn('Lang.register: invalid id'); return { dispose: () => {} }; }
    if (LANGS[id]) { console.warn('Lang.register: ' + id + ' already registered'); return { dispose: () => {} }; }
    if (!langDef || typeof langDef !== 'object') { console.warn('Lang.register: invalid langDef'); return { dispose: () => {} }; }
    if (typeof langDef.init !== 'function') { console.warn('Lang.register: init must be a function'); return { dispose: () => {} }; }
    if (typeof langDef.scan !== 'function') { console.warn('Lang.register: scan must be a function'); return { dispose: () => {} }; }
    if (langDef.cap !== undefined && typeof langDef.cap !== 'number') { console.warn('Lang.register: cap must be a number'); return { dispose: () => {} }; }
    if (langDef.stateless !== undefined && typeof langDef.stateless !== 'boolean') { console.warn('Lang.register: stateless must be a boolean'); return { dispose: () => {} }; }
    let state;
    try { state = langDef.init(); } catch (e) { console.warn('Lang.register: init() threw:', e); return { dispose: () => {} }; }
    try { JSON.stringify(state); } catch (e) { console.warn('Lang.register: state is not JSON-serializable'); return { dispose: () => {} }; }
    try {
      const mockPush = () => {};
      langDef.scan('test line', state, mockPush);
    } catch (e) { console.warn('Lang.register: scan test failed:', e); return { dispose: () => {} }; }
    LANGS[id] = {
      init: langDef.init,
      scan: langDef.scan,
      cap: langDef.cap !== undefined ? langDef.cap : LINE_CAP,
      stateless: !!langDef.stateless
    };
    return { dispose: () => { delete LANGS[id]; } };
  }

  return { LANGS, KW, LINE_CAP, scanLine, lex, def, symbols, register };
});
