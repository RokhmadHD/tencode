# Design: incremental, virtualized rendering for the editor engine

Base: HEAD 37ec306. Stack is locked: Tauri 2 (Rust, untouched) + vanilla JS, no bundler, no npm, no new dependencies. Pure logic goes into UMD files that Node can load (`window.Lang`, `window.RenderCore`), like `groups.js` and `viewsync.js`. Nothing is committed by this work.

## 1. Requirements

Summary: typing latency grows linearly with the line count because every keystroke rebuilds and re-lays-out the whole document (`.agents/tasks/incremental-render/profiling.md`). Make the cost depend on the size of the edit and of the viewport only.

Functional requirements:
- FR1 Incremental tokenization. Per line, cache the end state of the scanner ("carry state"). On an edit, re-scan only the changed lines and keep going downward only while the end state differs from the cached one (stop on convergence). Block comments, template literals (`${}` nesting), triple-quoted strings, heredocs, YAML block scalars, HTML `<script>`/`<style>` and markdown fences stay correct. Long-line cap preserved.
- FR2 Virtualized DOM. Render only the lines in the viewport plus about one screen above and below. Fixed integer line height, re-measured on relayout / zoom / font change. A fixed-size `.code` box keeps both scrollbars correct. The gutter is part of each line node, so it is virtualized in sync. Line nodes are recycled and patched, never rebuilt wholesale. Changed lines are patched only when visible. The gutter width follows the digit count of the line count. The horizontal scroll width follows the longest line (tracked incrementally).
- FR3 Every consumer of line DOM or layout geometry uses computed geometry (section 7): caret, selection, hit testing, drag selection with auto-scroll, word double-click, bracket match, current-line highlight, indent guides, find highlights and reveal, autocomplete popup, snippet placeholders, breadcrumb, Ctrl+wheel font size, PageUp/PageDown, goto line, sticky gutter. Decorations exist only for visible lines.
- FR4 Several views of one buffer. An edit records its line range on the shared buffer. Each view patches only its own visible changed lines in its own rAF. Correct for many-line inserts/deletes, undo/redo of large changes, a 5,000-line paste and Replace All.
- FR5 Keystroke path: keydown, buffer edit, dirty range, one rAF render per view. No synchronous layout read in the hot path. Caret moves without edits do not touch line nodes.
- FR6 Large files. Opening 50,000 lines does not freeze the UI. With virtualization the 2,000-line indent-guide cutoff is removed. The 10,000-line read-only guard is raised to 100,000, gated by the measurements in section 12 (fallback value 50,000).
- FR7 Public `Engine` API stays stable (section 9). Vanilla JS, no new dependency. Pure parts testable in Node.
- FR8 Docs: README, `TASKS.md` "Fase 9 - Incremental render", steering `project.md` and `gotchas.md`.

Performance targets (Playwright harness `.agents/tasks/incremental-render/bench.js`, chrome-headless-shell, caret mid-buffer, autocomplete on):
- Keydown handler plus paint (frame) per typed character on 2,000, 10,000 (and 50,000 / 100,000) lines: median 2 to 4 ms, p95 under 8 ms. Handler alone under 1.5 ms.
- Caret move (ArrowRight/Left) task time under 3 ms at every size.
- Open (sync part) of 10,000 lines under 40 ms, of 50,000 lines under 100 ms, with no long task over 50 ms. DOM node count independent of N (about 1.6k to 4.5k line-related nodes).
- Split view (same buffer in two groups): extra task time per keystroke under 1 ms.

Assumptions: mono font, 1 column per character (tabs included, as today); `white-space: pre`; Tauri on WebKitGTK behaves like Chromium for the used CSS/DOM features (ratios hold, absolute numbers differ, see profiling caveats); autocomplete keeps its own 10,000-line index limit.

Acceptance criteria (each verified in tasks.md):
1. AC1 After typing a letter on the 10,000-line buffer, the number of `.line` nodes in the view is at most `max(400, visible + 40)` (about 110 at 1240x800), and the typed line is the only node re-bound (`Engine.stats.binds` delta is 1, lexer `scanned` is 1, `changed` is empty). Enter re-binds at most the window.
2. AC2 Median handler+paint latency meets the targets above on 2,000 and 10,000 lines at 1240x800 and 900x560; same for 50,000 and 100,000 if the read-only limit is raised.
3. AC3 Caret move: `Engine.stats.binds` delta is 0; task under 3 ms.
4. AC4 Incremental tokens equal batch tokens (`Lang.lex`) after every edit of a seeded random edit sequence, for every language, including edits that open/close block comments, template literals, triple quotes, fences. Convergence stops the pass (counted).
5. AC5 Scrollbar: `.ed-surface.scrollHeight` equals `codeTop + padTop + N*lh + 120`, where `codeTop` is 28 while the in-flow notice bar is visible (read-only or large-file notice) and 0 otherwise. Scrolling to the end shows the last line. Scrolling to line 50,000 of 100,000 renders line numbers 49,9xx to 50,1xx with correct highlighting once the background pass reaches it.
6. AC6 Horizontal scroll width equals gutter + longest line in visual columns (tab stops of 8, as the browser renders them today) + padding (within one character), also after deleting or shortening the longest line. For wide characters (CJK, emoji) one character counts as one column; the rendered lines extend the scrollable area themselves (`.line` is `width: max-content`), so the range can only grow while such lines are in the window. This is a documented approximation.
7. AC7 Gutter width grows when the line count crosses 999 to 1,000 and 9,999 to 10,000 (caret, selection and find rects stay aligned with the text).
8. AC8 Two groups on one buffer: typing, Enter, 5,000-line paste, undo of it, Replace All, delete of 3,000 lines in group A leave group B with the correct text, line numbers, selection remap and highlighting, at different scroll positions.
9. AC9 Click and drag select by geometry at any scroll position; drag below the bottom edge scrolls and extends the selection; double-click selects a word; Shift+click remains unsupported (the pointerdown handler has no shift branch today).
10. AC10 Bracket highlight, current-line highlight, indent guides, find highlights, `Ctrl+G`-style reveal (`Engine.reveal`), `scrollToLine`, PageUp/PageDown, Ctrl+wheel font size and browser zoom keep the caret and text aligned. The autocomplete popup anchors at the caret, also near the viewport edges and in a split group.
11. AC11 Opening a 50,000-line file: first paint of the viewport within 100 ms of `Engine.showIn`, UI input stays responsive during the background pass (longest task under 50 ms).
12. AC12 No regressions: `tools/completetest.js`, `splittest.js`, `termtest.js`, `contrast.js` pass; `tools/synctest.js`, `rendertest.js`, `langtest.js` pass; the Playwright suites of split-tree (97 checks) and autocomplete (140 checks) pass after the explicit harness changes listed in section 13 ("Harness changes": they replace DOM-position reads by model reads and assert the same behaviour) and the limit-dependent cases listed in section 10; no console errors.

Out of scope: Rust changes; word wrap; multi-cursor; minimap; changing tokenizer output (classes, tokens, line caps) for any existing language (the quadratic `s.slice(i)` cost of the Rust, JSON, TOML and Markdown scanners on one huge line stays as today, documented in gotchas); changing how tabs render or how the caret is placed after a tab (as today the caret treats a tab as one column); a real line-state tokenizer for multi-line regex constructs not handled today; replacing the hidden-textarea input model; WebKitGTK GUI verification (stays an open item like 6.4 / 7.7 / 8.5).

## 2. Profiling-based rationale

Source: `.agents/tasks/incremental-render/profiling.md` (HEAD 37ec306, chrome-headless-shell, 1240x800 unless noted).

| Measured fact | Number | Consequence for the design |
|---|---|---|
| Typing handler grows with N | 1.5 ms (10 lines), 124.8 (2,000), 578.2 (10,000) | cost must not depend on N |
| Forced style+layout of the new tree in `measure()` | 75.2 ms of 125.4 (60%) at 2,000; 372 ms (65%) at 10,000 | never rebuild the tree; keep the DOM at about 2k nodes (30,811 / 150,811 nodes today) |
| `buildLine` x N | 26.8 ms (21%) / 88.3 ms | build only changed lines |
| `replaceChildren` of the whole `.code` | 14.5 ms / 74.9 ms | recycle nodes, patch in place |
| Style+layout+paint after the handler | 34 ms / 138 ms (frame minus handler) | follows from node count |
| Tokenize whole buffer | 4.3 ms (3.4%) / 14.4 ms (2.5%) | small today, but linear: 100,000 lines would cost about 150 ms, so make it incremental |
| `paintCur` (clears `.cur` on every line) | 0.9 / 4.8 ms | track one previous node |
| `ensureVisible` (layout read after a class toggle) | 2.1 / 14.5 ms (caret move: 6.3 / 19.4) | cached metrics, no layout read |
| Caret move only | 8.3 ms at 2,000, 18.7 at 10,000 (27.1 at 900x560), 96 to 105 at 50,000 (task 267 to 273 ms) | caret move must be O(1) |
| Viewsync `ensureSigs` and other-view sync | 0.8 / 4.7 ms and 1.1 / 4.6 ms; split adds 12 ms (2,000) and 100 ms (10,000) of task time | signatures are O(N) per revision; replace by a change log |
| Open | 164 ms (2,000), 699 (10,000), 3,707 (50,000, 750,811 nodes) | open cost bounded by the viewport plus a chunked background pass |
| Autocomplete cost | 0.2 ms (deferred), not a factor | keep its hooks, no changes to its algorithms |
| `HARD_LINES` 10,000 read-only; 50,000 lines cannot be edited today | | raising the guard only becomes meaningful after this work |

Dominant cost = DOM built and laid out per key, not an algorithm. Virtualization plus in-place patching removes items 1 to 4 of the profile ("Where the 160 to 190 ms goes"). Tokenization is 2.5 to 3.4 % today and needs to be incremental only to reach 50,000 to 100,000 lines and to make the cost independent of N. Measured per-line scan cost is about 1.5 microseconds (14.4 ms for 10,000 lines, 4.3 ms for 2,000). Expected result per keystroke at any N: one `lines[y]` write, one scan of one line (a few microseconds), one node patch, caret/status writes: well under 1 ms handler, 1 to 3 ms frame. A background pass over 50,000 lines is about 75 ms of CPU; in 5 ms slices with the browser's `setTimeout` clamp (4 ms minimum after five nested calls, so roughly 55 % duty) that is about 140 ms of wall time, and 100,000 lines about 280 ms. The caret-move figure at 1240x800 is 18.7 ms handler at 10,000 lines (27.1 ms is the 900x560 row).

## 3. Architecture overview

New and changed files:

| File | Role |
|---|---|
| `web/lang.js` (new, UMD `window.Lang`) | All scanners and keyword sets moved out of `engine.js`, exposed through one per-line interface: `LANGS[id] = { init(), scan(line, st, push), cap }`. Plus `lex(id, lines)` (batch, used by tests and as the reference), `KW` (keyword sets for `Complete.setKeywords`), `LINE_CAP`. Pure, no DOM. |
| `web/render.js` (new, UMD `window.RenderCore`) | Pure core: `Doc` (every buffer mutation, change log, max line length), `Lexer` (incremental line-state store), geometry (`visibleRange`, `windowFor`, `docSize`, `gutterWidth`, `hit`, `revealScroll`, `selRects`), `planSplice` (node window reconciliation math). No DOM, no timers (callers pass `now` and schedule). |
| `web/engine.js` | Keeps SAMPLES, `LANG_META`, `EXT_LANG`, `detectLang`, `COMMENTS`, editing commands, find, autocomplete glue, public `Engine`. The view (`makeView`) drops `renderAll/buildLine/lineEls/sigs` and gets the flush pipeline (section 6). |
| `web/viewsync.js` | Keeps `diffRange`, `mapLine`, `mapSel` (used by `complete.js` and selection remap). `lineSig` removed in stage 5 (its use is gone in stage 4). |
| `web/components.css`, `layout.css` | Window container `.vp`, fixed height/width `.code`, `--lh`, `--gw`, bracket overlay layer, `overflow-anchor: none`. |
| `web/index.html` | Script order below. |
| `web/app.js` | One call site changed (mock-mode scroll to line 24). |
| `tools/langtest.js`, `tools/rendertest.js`, `tools/goldentok.js`, `tools/golden/` (inputs + `tokens.json`) (new), `tools/synctest.js`, `tools/completetest.js` (updated) | Node tests and hermetic golden fixtures. |

Script order in `index.html` (decision: both new files load before `engine.js`, after `complete.js`, because `engine.js` consumes them at load time and `complete.js` has no dependency on them): xterm, addon-fit, `viewsync.js`, `complete.js`, **`lang.js`**, **`render.js`**, `engine.js`, `groups.js`, `split.js`, `terminal.js`, `app.js`. `render.js` references `window.ViewSync` (for `diffRange`) lazily at call time, so it works in Node via `require('./viewsync.js')`.

Why two files instead of one: the scanners are about 900 lines of pure code that must be exercised against the incremental driver in Node (equivalence tests need the real scanners). `render.js` stays small and language independent (fake langs in tests).

Data flow per keystroke:

```
keydown (engine handler)
  -> command (typeChar, newline, ...) mutates through Doc.setLine / Doc.splice  [O(edit)]
       Doc: updates lines, MaxLen, Lexer (states/toks splice, resume/guard), pushes change record
  -> afterEdit: rev++, dirty flag, snipSync, remap other views' selections, schedule(view) and schedule(other views)
rAF (one per view)
  -> flush(): read phase (only if metrics dirty) -> consume change records -> lex needed lines
     -> write phase: size, window nodes, patched lines, decorations, status
```

## 4. Decisions

D1. Fixed integer line height. `lh = Math.round(fs * 1.65)`, written to `--lh` on `.code`; `.line { height: var(--lh) }`, `.code { line-height: var(--lh) }`. Reason: Blink/WebKit store layout in 1/64 px, so stacking 22.275 px lines drifts by about 0.01 px per line (940 px at 100,000 lines) and the caret math `y * lh` would not match the text. Integer `lh` keeps `y * lh` exact. Visual change: 22.275 px becomes 22 px at 13.5 px font (about 1 %).

D2. Window container with in-flow lines. `.code` has explicit `height` and `width`. Inside it, `.vp` is `position:absolute; left:0; top: padTop + first*lh; width:100%` and holds the line nodes in normal flow. Moving the window is one `top` write plus node moves at the ends. Alternative considered: absolute `top` per line (one write per rebind, no benefit). Alternative considered: `content-visibility:auto` over all lines (still needs 150k nodes in the tree, rejected).

D3. Gutter stays inside each line (`.ln`, `position: sticky; left:0`). It therefore is virtualized with the lines and stays pinned on horizontal scroll without extra layers. `.line` is `width: max-content; min-width: 100%` (the width of `.vp`, which is `.code` width), so sticky has room to work even for a line wider than `docW` (D9). Gutter width is `--gw` (D8).

D4. Change log instead of line signatures. `Doc` records every mutation as `{start, removed, added}` (line indices before/after). Views consume records. Replaces `ViewSync.lineSig`, `buf.shadow`, `buf.sigs`, `ensureSigs`, `syncOthers`, `syncFromBuffer`. Justification: signatures cost O(N) per revision (4.7 ms at 10,000, about 50 ms at 100,000) and allocate a string per line, while the exact range is known at the edit site. Wholesale replacements (undo, redo, Replace All, paste of 5,000+ lines) produce one record via `diffRange(old, new)` (a pointer-compare scan, O(N) but about 0.3 ms at 100,000 lines because unchanged lines share string references). Any record wider than the window simply rebinds the whole window, which is bounded.

D5. Tokens are not cached for the whole file. Cache per line only the end state of the scanner (`states[y]`, de-duplicated, small) and keep token arrays only for lines that were displayed (`toks[y] = {t, s, k}`: text, start state, tokens). Any line can be tokenized from `states[y-1]` alone, so the viewport can be lexed without materializing 100,000 token arrays (about 60 MB). Requirement "cache per-line tokens and end state" is met: end state for all scanned lines, tokens for lines that were needed. The token cache is bounded: `Lexer.trim` evicts token arrays outside the union of the views' windows plus two screens (section 5.3), so scrolling through a 100,000-line file or pressing Ctrl+End does not accumulate the 60 MB this decision avoids, and unshown buffers hold no token arrays.

D6. Hit testing, selection and caret use computed geometry from `lh`, `cw`, `gw`, `padTop`, `sTop`, `sLeft`, never line nodes (section 7).

D7. Bracket highlight becomes an overlay rect layer (`.brk-layer`, `.brk-rect`, background `--accent-soft`, radius 3px) positioned from geometry instead of toggling `.brkt` on token spans (`tokElAt` read DOM and is lost when a node is recycled). Difference: the bracket glyph keeps its token colour instead of `--text`. Accepted. `.brkt` CSS rule is deleted.

D8. Gutter width `gw = max(44, ceil(max(3, digits(N)) * cw) + 18)` (18 = existing `.ln` padding-right). At 3 digits and cw 8.1 it is 44 px (unchanged look). `--gw` on `.code`, `.ln { width: var(--gw, 44px) }`. `contentX = gw`. When digits(N) changes, all decorations are re-laid out in the same flush.

D9. Horizontal size: `docW = min(16,000,000, max(vw, gw + max(maxCols * cw, tw * 12) + 24))` where 24 is `.lc` padding-right and `tw*12` the existing min-width of `.lc`. `maxCols` is the longest line in VISUAL columns: `vcols(line)` is `line.length` when the line has no `\t`, else the width after expanding tabs to stops of 8 (the browser's default `tab-size`; the project CSS sets none, so this matches what is drawn). `MaxLen` tracks `vcols` (max and how many lines have it; rescans lazily only when the last longest line shrinks). Wide characters (CJK, emoji) count as one column: documented approximation. Because `.line` is `width: max-content; min-width: 100%` (D3), a rendered line that is wider than `docW` extends the scrollable area itself and its sticky gutter keeps working inside its own box, so the approximation can only make the range grow while such lines are in the window, never cut text off. The 16 M px clamp stays below the 33.5 M LayoutUnit limit; a longer single line is scrollable up to the clamp and the rest is reachable with the End key because the caret reveal sets `scrollLeft` (browser clamps to the real overflow). `.code { min-width: 100% }`.

D10. Vertical size: `docH = padTop + N * lh + 120` (the old `padding: 10px 0 120px`; padding removed from CSS, constants `PAD_TOP = 10`, `PAD_BOTTOM = 120`, `NOTICE_H = 28` in engine; `NOTICE_H` is a constant copied from `.ed-notice` in `components.css`, not measured, because the bar is hidden when `measure()` runs). The in-flow notice bar adds `codeTop` (28 or 0) above `.code`, so `scrollHeight = codeTop + docH`. Heights up to about 2.2 M px (100,000 lines) are below the limits of Chromium and WebKit (about 16 to 33 M px).

D11. Scheduling model. One rAF per view (`view.schedule(flags)`), flags OR-ed: `rebind` (window), `decor`, `caret`, `sel`, `find`, `reveal`, `metrics`, `size`. `flushNow()` exists for show/restore paths that need a painted result synchronously (first paint of a tab switch, reveal after open) and `flushPending()` is called by the autocomplete placement rAF before it reads geometry. All DOM writes happen in `flush`. Reads happen only at the start of `flush` (batched), only if `metrics` is set (scroll event, ResizeObserver, relayout).

D12. Metrics cache per view: `sTop, sLeft, vw, vh, codeTop` (28 when the notice bar is visible, else 0), `lh, cw, fs, gw, padTop`. Updated by the passive `scroll` listener, one `ResizeObserver` on the surface (the existing one for the popup is merged into it), and `measure()` (relayout only). The keystroke path never reads layout.

D13. Raise limits. `READONLY_LINES = 100000` (replaces `HARD_LINES = 10000` as the read-only guard), only if the bench in section 12 passes; otherwise 50,000 (then 10,000) per the decision rule, and the number is recorded in TASKS.md. The old `SOFT_LINES` is renamed `INDEX_SOFT` (value 2000) and `HARD_LINES` is split: its autocomplete role becomes `INDEX_HARD` (value 10000, unchanged), its read-only role becomes `READONLY_LINES`. The 2,000-line cutoff for indent guides, bracket matching, the 120 ms viewsync debounce and the `laggy` flag is deleted (those uses go away; only the autocomplete index keeps the two limits, mirroring `complete.js LIMITS`, so `tools/completetest.js` still asserts equality and is edited to read the new names).

D16. Hot-path visibility flag. `M.visible` (boolean) is the only visibility test in the keystroke path and in `flush`. It is set by the single `ResizeObserver` (`entry.contentRect.width > 0 && height > 0`) and by `show()`/`clear()`/`destroy()`. `offsetParent` is never read in the hot path (it forces style and layout, FR5); it stays only inside `snapScroll`, which is not hot.

D14. Undo memory. Snapshots keep `lines.slice()` (pointer copy). At 100,000 lines, 200 snapshots would be 160 MB. Add a per-buffer budget: drop the oldest snapshots while the sum of snapshot line counts exceeds `UNDO_BUDGET = 3,000,000` (keep at least 3 entries, count limit 200 unchanged). At 10,000 lines or fewer behavior is unchanged (200 x 10,000 = 2 M).

D15. Alternatives rejected: (a) keep `renderAll` but diff the DOM (still 150k nodes); (b) canvas rendering (loses native selection/IME/font behavior, big rewrite); (c) tokens for all lines cached (memory); (d) timing-based provisional tokens only without line state (wrong for block comments).

## 5. Data structures and APIs

### 5.1 `Lang` (`web/lang.js`, pure)

```
Lang.LANGS[id] = { init(): State, scan(s, st, push), cap: number }   // push(cls, text)
Lang.KW        = { rust: Set, javascript: Set, ... }                // same Sets the scanners use
Lang.LINE_CAP  = 2000
Lang.scanLine(id, s, st, push)   // applies the cap, calls scan
Lang.lex(id, lines) -> Array<Array<{cls,text}>>                     // batch reference, state carried line to line
```

State rule: a state is a plain tree of booleans, numbers, strings, null, arrays of those, and nested plain objects (e.g. `htmlInit` holds the `js` and `css` states). That makes `cloneState` and `eqState` (deep, in `render.js`) generic and keeps scanners untouched. Stateless languages (`json`, `toml`, `plain`, `gitignore`) return `{}` and set `stateless: true` so the lexer sets `resume = n` after an edit and keeps `states` as an array of the shared `init0` (the length invariant of section 5.3 still holds).

Moved from `engine.js` (cut by markers, text unchanged except the signatures): `RUST_KW`, `tokenizeRust` (loop variables `inBlock`, `inStr` become `st.blk`, `st.str`), `tokenizeJson`, `tokenizePlain`, `tokenizeToml`, `mdInline`, `tokenizeMarkdown` (`st.fence`), everything between `/* ===== extra languages (BEGIN)` and `EXTRA_TOK`, `mkTok` (becomes the cap wrapper). `engine.js` keeps `LANG_META`, `EXTRA_COMMENTS`, `EXTRA_EXT`, `NAME_LANG`, `EXT_LANG`, `detectLang`, `unitFor`, `langLabel`, `COMMENTS`, and calls `Complete.setKeywords(Lang.KW)`.

Cap rule: unchanged. Only `mkTok` languages cap at 2,000 characters (first 2,000 scanned, the rest one plain token); `cap` is `LINE_CAP` for them and `Infinity` for Rust, JSON, TOML, Markdown, plain. Decision (review F12): this work does NOT add a cap for the uncapped languages, because tokenizer output is out of scope. The known quadratic cost (`s.slice(i)` per token on a single very long Rust/JSON/TOML/Markdown line, for example a 1 MB minified JSON) is therefore unchanged; it is recorded as a gotcha and as a follow-up candidate (a cap would be a separate, explicitly tested behaviour change). The virtualized view makes it cheaper than today anyway: only visible lines are scanned on demand.

Equivalence guarantee: `Lang.lex(id, lines)` must equal the old `tokenize(id, lines)` for every fixture. Stage 0 records golden JSON from HEAD before any code moves. Hermetic: the inputs are stored in the repository next to the outputs, `tools/golden/inputs/<id>.txt` (one per language id, all 20: rust, json, toml, markdown, plain, javascript, typescript, python, html, css, shell, yaml, go, c, cpp, java, sql, dockerfile, makefile, gitignore) plus `tools/golden/inputs/_extra/*.txt` for cross-line constructs and long lines (nested template literal, triple quotes, heredoc, YAML block scalar, HTML with `<script>`/`<style>`, markdown fence, 2,001-character line for a capped language and for an uncapped one, empty file). The nine files in `~/Desktop/projects/test/samples/` (c, css, go, html, py, sh, sql, ts, yml, Dockerfile) are copied in as the inputs of c, css, go, html, python, shell, sql, typescript, yaml, dockerfile; the other ten ids get small hand-written fixtures. `tools/golden/tokens.json` holds the outputs keyed by fixture file name. `langtest.js` reads only repository files.

### 5.2 `RenderCore.Doc` (mutations, change log, max length)

Per-buffer fields, created by `Doc.init(buf)` (called in `makeBuffer`): `buf.doc = { n, seq, log: [], logBase, ml: MaxLen }`, `buf.lex = Lexer`. Replaced fields: `toks`, `toksRev`, `shadow`, `sigs`, `sigsRev`, `laggy` are removed.

```
Doc.setLine(buf, y, text)                 // lines[y] = text; record {y,1,1}
Doc.splice(buf, y, del, ins[])            // replaces del lines at y by ins (may be empty); ins of any size (>4000: concat instead of spread); Doc never leaves n = 0 (appends '')
Doc.replaceAll(buf, newLines)             // undo/redo/Replace All: one record from ViewSync.diffRange(old, new), or none if identical
Doc.since(buf, seq) -> records[] | null   // records with seq > given, in order; null = log trimmed past seq (caller rebinds everything)
Doc.verify(buf) -> bool                   // lines.length === doc.n and lex arrays aligned (dev/test)
Doc.resync(buf)                           // full reset when verify fails
```

Each call: (1) captures the removed lines (for `MaxLen`), (2) mutates `buf.lines`, (3) `MaxLen.edit` (on `vcols`, D9), (4) `Lexer.edit(start, removed, added)`, (5) pushes `{seq, start, removed, added}`, `doc.n`, `doc.seq++`.

Record coordinates and composition (one rule, review F3). A record is `{seq, start, removed, added}`: `start` and `removed` are line indexes in the document as it was immediately before this record; `added` and every later record are relative to the document after it. Records are therefore applied strictly in order. Consumers never apply a record at its raw `start` to a structure that already absorbed a later line-count change. Rules:
- Selection remap (every view of the buffer, including hidden ones): each view keeps `vs.mapped` (the last `doc.seq` its selection was remapped through). `afterEdit` runs `Doc.since(buf, vs.mapped)` for each OTHER view and applies `ViewSync.mapSel` record by record in order, then sets `vs.mapped = doc.seq`; the editing view just sets `vs.mapped = doc.seq` (its command already set the selection). Several `afterEdit` calls before another view flushes are fine because each call consumes what is new. `null` (more than 256 records unseen) falls back to `clampSel`.
- Rendering: the view keeps a different cursor, `vs.seen` (last `doc.seq` rendered), consumed in `flush`. Composition in the flush: with one record, the node splice path (6.2 step 8b) applies; with several records whose `added - removed` are all 0, the dirty interval is the union of their `[start, start + added)` ranges (coordinates are unchanged because counts do not change); with several records and any non-zero count change, the window is rebound (about 110 nodes, bounded, correct by construction). A `changed` range from the lexer or a pending background-lex notification combined with a count change also rebinds the window. A rendertest property (section 13 group 5b) replays random record sequences against a view model (array of line ids per node) and compares with a naive recompute. Log is trimmed to the last 256 records; a view that fell behind gets `null` and rebinds its window.

`MaxLen`: `{max, cnt, stale}` over `vcols` (visual columns, D9; `vcols` is O(1) for a line without a tab and O(length) otherwise). Remove a line of length L (in `vcols`): if `L === max` then `cnt--`, and if `cnt === 0` set `stale`. Add a line: `L > max` gives `max = L, cnt = 1`, `L === max` gives `cnt++`. `MaxLen.get(lines)` rescans (one pass over `length`) only when `stale`, which only follows shortening or deleting the last longest line. About 0.2 ms per 100,000 lines.

### 5.3 `RenderCore.Lexer` (incremental line-state store)

```
lx = Lexer.create(langDef)        // { L, states: [], toks: [], resume: 0, guard: 0, pend: 0, init0, ntok: 0, tokLo: 0, tokHi: 0 }
Lexer.setLang(lx, langDef)        // reset: states, toks, resume = guard = pend = 0
Lexer.edit(lx, start, removed, added)
Lexer.advance(lx, lines, { to, budgetMs, now, want }) -> { scanned, changed: {a, b} | null }
Lexer.line(lx, lines, y) -> tokens[]          // exact when y <= resume, provisional (not cached) otherwise
Lexer.trim(lx, keepA, keepB)                  // evicts cached token arrays outside [keepA, keepB)
Lexer.count(lx) -> number                     // defined toks entries (memory proxy, tests)
```

Invariants (`Doc.verify` checks the lengths):
- `states.length === toks.length === lines.length` for every language. Stateless languages (`json`, `toml`, `plain`, `gitignore`) keep `states` as an array filled with the shared `init0` object; `edit` sets `resume = n` for them (nothing to scan for state) and `Lexer.line` scans the line on demand from `init0`.
- `states[y]` is the end state of line `y` and is exact for `y < resume`. For `y >= resume` it is a hint from an older text version (`undefined` for newly inserted lines).
- `guard` is the index just after the last edited line, in current coordinates. `pend` is the frontier of an unfinished pass: the lowest index from which the hints are inconsistent with the states above it (0 = none). Hints at indexes `>= pend` come from an older version of the text than the states below `pend`.
- Convergence at line `y` (end state equal to the hint) is allowed only when `old !== undefined && y >= guard - 1 && y >= pend`. Past the frontier the hints are mutually consistent and belong to the text that the unchanged lines below still have, so equality of one end state proves every later state.

`edit(start, removed, added)` (coordinates: line indexes before the edit for `start`/`removed`, after it for `added`; one call per `Doc` record):
1. `common = min(removed, added)`. The first `common` replaced lines KEEP their old end states as hints (typing a letter keeps the hint of that line, which is what lets the pass converge on the edited line itself). If `removed > added`, delete the extra `removed - added` entries from `states` and `toks`. If `added > removed`, insert `added - removed` `undefined` entries at `start + common`. For counts above about 4,000 use concat, not spread. `toks[start .. start+added)` is set to `undefined` (text changed); `ntok` is adjusted.
2. `resume = min(resume, start)`.
3. `guard`: `g = guard >= start + removed ? guard + (added - removed) : start + added` when `guard > 0`, else `start + added`; then `guard = max(g, start + added)`.
4. `pend`: if `pend === 0` leave it. If `pend >= start + removed` then `pend += added - removed`. Otherwise (frontier inside or above the edit) `pend = max(pend, start + added)`. Never negative.
5. Stateless languages: `resume = n`, `pend = 0`.

`advance(lx, lines, opts)` (the pass):
```
y = lx.resume; if (y >= n) return { scanned: 0, changed: null }
cur = clone(y === 0 ? init0 : states[y-1])             // exact: y-1 < resume
loop while y < n and y < to (default n) and time left (clock checked every 32 lines):
  collect = want && y >= want.a && y < want.b           // token arrays only for lines a view shows
  s = y === 0 ? init0 : states[y-1]
  k = Lang.scanLine(id, lines[y], cur, push)            // push is a no-op when !collect
  scanned++
  old = states[y]
  eqOld = old !== undefined && eq(cur, old)
  store = eqOld ? old : (y > 0 && eq(cur, states[y-1]) ? states[y-1] : clone(cur))
  states[y] = store
  if (collect) toks[y] = { t: lines[y], s, k }
  if (!eqOld && y + 1 < n) changed = extend(changed, y + 1)   // start state of line y+1 changed (identity)
  y++
  if (eqOld && y - 1 >= guard - 1 && y - 1 >= pend) {         // converged on line y-1
      resume = n; pend = 0; guard = 0; return                   // lines below keep exact states
  }
resume = y
if (y >= n) { pend = 0; guard = 0 }
else pend = max(pend, y)                                       // early stop: hints from y on are stale
```
`changed` is the range of lines (not counting the edited lines, which the view gets from the `Doc` records) whose start state changed. Engine merges it into the dirty ranges of every view of the buffer. Typing a letter in plain code: `scanned === 1`, `changed === null`, one node patched.

`line(lx, lines, y)`: exact when `y <= resume` (the state before `y` is exact). Then `s = y ? states[y-1] : init0`; if `toks[y]` exists with `toks[y].t === lines[y]` and `toks[y].s === s` return `toks[y].k`; otherwise scan the line from `clone(s)`, store `{t, s, k}` (update `ntok`, `tokLo/tokHi`) and return. When `y > resume` the line is provisional: start from the hint `states[y-1]` if defined, otherwise scan up to 64 preceding lines from the nearest defined hint, otherwise `init0`; the result is NOT stored. It is replaced by an exact one when the pass reaches the line, and the view is told through `changed` / the background notification (section 6.4) because that pass stores states for lines it covers. A provisional result is wrong only in the same cases as a cold start, which is acceptable for a few frames.

`trim(lx, keepA, keepB)` (memory, review F11): clears `toks[y]` for defined entries in `[tokLo, keepA)` and `[keepB, tokHi)` and sets `tokLo/tokHi = keepA/keepB` clipped to the previous extent. Cost is proportional to the previous cached span, not to `n`. Engine calls it from the flush when a view's window moved by more than one screen, with `[unionA - 2*screen, unionB + 2*screen)` over all views showing the buffer, and with `(0, 0)` when `buf.shown` drops to 0. `states` is never trimmed: one shared object reference per line (de-duplicated by identity, about 0.8 MB at 100,000 lines).

Scanner exceptions: `scanLine` is wrapped; on throw the line yields one plain token and the state is left unchanged; `console.warn` once per language. Never fatal.

Cost per keystroke (typing a letter): `edit` O(1) for equal counts; at flush `advance(to = window end)` scans one line and converges at once. Enter/Backspace joining lines: splice on three arrays (memmove, microseconds at 100,000 lines), 2 to 3 lines scanned.

Why convergence is sound, including after an unfinished pass. The scanner is a pure function of `(line text, start state)`. Take the case of the review (`/*` typed on line 10 of a 100,000-line JS file, pass stopped at line 5,000): after pass 1, `pend = 5000`, states in `[10, 5000)` are the "inside comment" world, hints from 5000 on are the "idle" world. A later keystroke on line 10 gives `resume = 10`, `guard = 11`, `pend` unchanged (5000, above the edit, shifted by 0). Pass 2 rescans line 10, then line 11: `old` defined and equal, but `y = 11 < pend`, so no convergence; it continues. At `y = 5000` the hint is "idle", `cur` is "inside comment", not equal, so it continues until the closing `*/` (or `to`/budget, setting `pend = max(pend, y)` again). Convergence is therefore only possible at a line where the old hint belongs to the consistent region below the frontier. Tests in section 13 group 2 and 3 include exactly this sequence.

### 5.4 Geometry (pure functions in `RenderCore`)

```
visibleRange({sTop, vh, codeTop, padTop, lh, n}) -> { a, b }                 // first line intersecting, last+1 (clamped to 0..n)
windowFor(vis, {n, screenLines, cur?}) -> { first, last }                    // vis +/- screenLines, max 400 lines, keeps cur if still inside vis +/- 0.5 screen (hysteresis)
docSize({n, lh, cw, maxLen, gw, vw, tw, padTop, padBottom}) -> { w, h }
gutterWidth(n, cw, pad = 18) -> px
hit({clientX, clientY, codeRect, padTop, lh, cw, gw, n, lineLen(y)}) -> { x, y }   // clamped, same rounding as today (Math.round on x)
revealScroll({line, col, len, sTop, sLeft, vw, vh, codeTop, padTop, lh, cw, gw, mode}) -> { top|null, left|null }
selRects(sel, a, b, lineLen, {lh, cw, gw, padTop}) -> [{left, top, width, height}]   // only lines in [a, b)
planSplice(first, count, newFirst, newCount) -> { dropHead, dropTail, addHead, addTail, shift }   // node recycling plan
```

### 5.5 `Engine` view internals (new or changed, inside `makeView`)

```
nodes: HTMLElement[]        // the rendered window, nodes[i] shows line (first + i)
first: number               // line index of nodes[0]
pool: HTMLElement[]         // recycled line nodes
curEl: HTMLElement | null   // node with .cur
seen, mapped: number        // last Doc seq rendered / last Doc seq the selection was remapped through (both kept in st, per view and buffer)
flags, raf, errs            // scheduler; errs = consecutive flush failures (8)
M = { visible, sTop, sLeft, vw, vh, codeTop, lh, cw, fs, gw, padTop, dirty }   // metrics cache; dirty = measure() must run in the next read phase
last = { n, gw, w, h, vpTop }                                    // last written sizes (skip equal writes)
stats = { binds, flushes, flushErrors, nodes, verify(), docLines() }   // exposed as Engine.stats (test hook, see section 9)
```
Line node: `div.line > span.ln(text node) + span.lc`; expandos `_y` (bound line), `_tk` (token array identity bound), `_lvl` (indent level class). `data-ln` is KEPT and written only when `_y` changes (one attribute write per rebound line, negligible; the Playwright harnesses and the mock-mode scroll in `app.js` read it). `data-x` is dropped (only `tokElAt` read it).

View methods that change: `show` (unchanged signature, ends with `flushNow()`), `clear`, `relayout`, `restoreScroll`, `snapScroll`, `applyScroll`, `reveal`, `refresh`, `destroy`, `paintStatus`. Removed from the view object (used only inside `engine.js`): `markStale`, `remap` (replaced by internal `onDocChange`), `flushSync`, `syncFromBuffer`. New: `flushPending`, `scrollToLine`, `visibleLines()` (used by find and autocomplete).

## 6. Render pipeline

### 6.1 Edit entry points

All mutation sites go through `Doc` (list: `insertText` (3 branches), `typeChar` auto-dedent `lines[y] = ...`, `newline`, `backspace` (3), `del` (2), `deleteWordRight`, `indentSel`, `toggleComment` (2), `duplicateLines`, `moveLines`, `deleteLines`, `insertLine`, `undo`, `redo`, `fReplaceAll`, `snipSync` mirror writes). Verified by a grep gate in the tests: `lines\[[^]]+\] *=[^=]|\.lines\.(splice|push|unshift|pop)|\.lines *=` must match only inside `render.js`. `moveLines` and `duplicateLines` become one `Doc.splice` over the affected block. `deleteLines` keeps its "never empty" guard (`Doc.splice(buf, 0, 0, [''])` when it empties the buffer).

`afterEdit()` becomes: `buf.rev++`; `snipSync` if a session exists; dirty flag; for each other view of the buffer (shown or not), remap its selection through the records it has not seen (`Doc.since(buf, vs.mapped)`, `ViewSync.mapSel` with `ch = {start, prevEnd: start+removed, nextEnd: start+added}` per record in order, see 5.2) and `schedule({rebind})`; for this view set `vs.mapped = doc.seq` and `schedule({decor, caret, sel, reveal, rebind})`; `fSchedule()` for find. `afterEdit` no longer renders or paints.

`paintAll(scroll)` keeps its name and meaning for callers but only schedules (`decor | caret | sel` plus `reveal` if `scroll`). `renderAll()` becomes `schedule({rebind, size})`; callers: `show`, `refresh`, `relayout`.

### 6.2 `flush()` (one per view per frame)

Scheduling contract (review F8): `schedule(flags)` ORs the flags and queues `requestAnimationFrame(flush)` if `view.raf === 0`. `flush` starts with `view.raf = 0; const f = view.flags; view.flags = 0;` and runs its body inside try/catch.
- On an exception: `console.error('flush', err)` once per view, `view.flags |= f | rebind | decor | size`, `view.errs++`, `Engine.stats.flushErrors++`, and `schedule` again (one retry on the next frame). If `view.errs >= 2` (it failed twice in a row), drop the window (`nodes` go to `pool`, `curEl = null`, `first = 0`), clear the decoration layers, stop retrying until the next user-visible event (`show`, scroll, edit, resize) and keep the textarea and the buffer fully functional (typing still edits the buffer, `Doc` is independent of the view). A successful flush resets `errs = 0`.
- The scheduler can therefore never be left with `raf` set and flags lost.

Steps of the body:
1. Bail out (flags kept in `view.flags |= f`, no work) if there is no active buffer or `!M.visible` (hidden or collapsed; `M.visible` is the cached ResizeObserver result, D16, never `offsetParent`). The observer schedules a flush when the surface becomes visible. Model state (selection, `st.seen`, `st.mapped`) is never lost.
2. Read phase, only when `f.metrics`, `M.dirty` or the first flush after `show`: `sTop, sLeft = surface.scrollTop/Left`, `vw, vh = surface.clientWidth/Height`; if `M.dirty` (set by `relayout()` when the probe width was 0, by the hidden-to-visible observer transition and by `show()`), run `measure()` first (it re-reads `cw`, `fs`, `lh`; it is the only other layout read and never runs on a plain keystroke). `codeTop = noticeEl.hidden ? 0 : NOTICE_H` (constant 28). No other reads in the frame.
3. `Doc.verify(buf)`; on mismatch `Doc.resync` and `f.rebind`.
4. `recs = Doc.since(buf, st.seen)`; `st.seen = doc.seq`. `null` means rebind. Composition rule: section 5.2 (one record: node splice; several records with no count change: union interval; several records with a count change: rebind; any pending lexer `changed`/background interval together with a count change: rebind).
5. Clamp: `M.sTop = clamp(M.sTop, 0, max(0, codeTop + docH - vh))` and the same for `sLeft` BEFORE planning (after a bulk delete the browser clamps `scrollTop`, so the cached value would otherwise point past the end). If the clamp changed the value the scroll write of step 9 is forced. Reveal: if `f.reveal`, `revealScroll` from the cached metrics gives a target scroll; update `M.sTop/sLeft` immediately (applied to the DOM in step 9).
6. Plan: `vis = visibleRange(M)` (defined for `n >= 1`; always true because `Doc` never leaves `n = 0`; `a` is clamped to `[0, n-1]`, `b` to `[a+1, n]`; if `n === 0` ever happens it is `{0,0}` and nothing renders), `win = windowFor(vis, ...)` (hysteresis keeps the current window if it still covers vis +/- 0.5 screen). If the window moved by more than one screen, `Lexer.trim` (section 5.3).
7. Lex: `Lexer.advance(lx, lines, { to: win.last, budgetMs: 4, want: {a: win.first, b: win.last}, now })`; merge its `changed` range and the pending background interval into `dirty` ranges (final coordinates, per the composition rule).
8. Write phase, in this order:
   a. Sizes: if `n` changed: gutter `gw` (`--gw`), `docH`; if `maxCols` changed: `docW`. Write `codeEl.style.height/width` and `--gw` only if different from `last`. A `gw` change sets `f.decor`. (Sizes are written before any scroll write so the browser does not clamp to the old height.)
   b. Nodes for a line-count change (single-record case only): splice `nodes` with recycled nodes for the record when it intersects the window (removed lines' nodes go to `pool`, new nodes are bound), shifting `first` when the record lies above the window; then renumber the nodes below (`ln` text and `_y` only). All of this happens before 8c, in the coordinates of the single record; a record that straddles the window edge is treated as "rebind" (simple and bounded).
   c. Window move: `planSplice` from `(first, nodes.length)` to `win`: drop nodes at one end into `pool`, take from `pool` (or create) for the other end, bind them. If there is no overlap, rebind every existing node in place (no create/destroy). `vp.style.top = padTop + first*lh` only if changed.
   d. Patch: for each dirty range intersecting the window, `bind(node, y)` per line; then walk forward over consecutive blank lines (they inherit the indent level) and update their level class if it changed.
   e. Decorations (below).
9. Scroll write: if reveal, restore or the clamp changed the scroll target, write `surface.scrollTop/Left` once (`M.sTop/sLeft` already set). A later `scroll` event with a different value (browser clamp) re-flushes harmlessly.
10. `Engine.onSel` for the focused view if the selection or caret moved. `afterFlush` callbacks (autocomplete) run last.

`show(buf)` ordering (review F9b): (1) `M.visible = true` tentatively and `M.dirty = true`; (2) `measure()` (this is the one place a layout read is allowed; the group is visible by contract); (3) seed `M.sTop/sLeft` from `st.scrollTop/scrollLeft` (non-finite means 0); (4) compute sizes from the buffer and write `.code` height/width/`--gw`/`--lh` first; (5) write `surface.scrollTop/Left` (the size is already right, so no clamp); (6) `flushNow()`, which runs the body synchronously (planning from the seeded `M`). The `ResizeObserver` then confirms `M.visible`. If `measure()` reports a zero-size surface (collapsed group), `M.visible = false`, the scroll values stay in `st`, and the restore happens on the observer's hidden-to-visible transition, which sets `M.dirty` and schedules a flush that repeats steps 2 to 6.

`bind(node, y)`: if `_y !== y` set `_y`, the `ln` text and `data-ln`; `toks = Lexer.line(...)`; if `_tk !== toks` reconcile spans (reuse existing child spans: set `className` and `textContent` only when different, append or remove the difference); compute the indent level (`floor(leading whitespace / unit)`; blank lines take `prevLevel`, taken from the previous node's `_lvl` or `levelBefore(y)` limited to 1,000 lines upward, then 0) and set the `indN` class only when it changed; set `.cur` if `y === sel.hy`. `stats.binds++`.

Overscan: window = visible +/- one screen, `screenLines = ceil(vh / lh)`, total capped at `max(400, visible + 40)` lines (so a very tall editor, for example 4K portrait, never goes below the visible lines plus 20 above and below; AC1 uses the same bound). Hysteresis avoids DOM work on every scroll tick: a scroll event only changes the window when the visible range leaves `[win.first + 0.5 screen, win.last - 0.5 screen]` (clamped at the document edges). Fast scrolling can show blank space for a frame at most; with one screen of overscan a 120 Hz wheel flick does not outrun it. `overflow-anchor: none` on `.ed-surface` disables browser scroll anchoring against the moving window.

### 6.3 Decorations (all computed, all visible-only)

- Current line: `curEl?.classList.remove('cur')`, then the node for `sel.hy` if inside the window (`nodes[hy - first]`). O(1).
- Caret: `left = gw + x*cw - 1`, `top = padTop + y*lh + (lh - h)/2`, written with `style.transform = translate(...)` (no layout invalidation of siblings).
- Selection: one rect per selected line intersecting `[win.first, win.last)` from `selRects`; rects are pooled divs in `.sel-layer` (unused pooled rects are detached from the DOM, so `.sel-rect` count equals the visible rects), so select-all on 100,000 lines draws about 110 rects. Redrawn on scroll while the selection is multi-line (flag `sel` from the scroll listener).
- Bracket: `scanMatch` as today but bounded to `MAX_BRK_SCAN = 5,000` lines in each direction (the old `laggy` switch is gone), run only when the caret is next to a bracket AND the flush carries `caret` or `rebind` (never on a scroll-only flush); the result is cached per `(buf.rev, y, x)` so a flush that only moves decorations reuses it (a 5,000-line scan of 40-character lines is about 200,000 steps, roughly 0.5 to 1 ms, so it must not repeat); result drawn as up to two `.brk-rect` in `.brk-layer` if visible. Skips the whole routine when the buffer has no bracket under the caret (cheap string checks).
- Find: `fPaint` draws rects for matches whose `y` is inside the window using `F.matches` (sorted, binary search `fLower`), pooled the same way. Scroll no longer needs its own rAF (`F.raf` removed): the view flush does it (`flags.find` on scroll and on `F` changes).
- Indent guides: the existing `.indN` classes. Only about 110 nodes carry the gradient, so the 2,000-line cutoff is removed. The `Settings` switch (`.no-guides` on `html`) stays.
- Snippet placeholders: there is no placeholder decoration today; the active stop is the selection (`st.sel`), drawn by the selection layer, and mirror writes go through `Doc`. Nothing else to migrate.
- Notice bar: unchanged DOM; showing/hiding it changes `codeTop` (`flags.metrics`).

### 6.4 Time slicing and opening large files

`makeBuffer` does `text.split('\n')`, `Doc.init` (one pass over lengths for `MaxLen`, about 1 ms at 50,000 lines), no tokenization. `show` renders through `flushNow()`: `advance(to = window end)` lexes about 110 lines. After that, `Engine` schedules a background pass for the buffer if `resume < n` and any view shows it: `setTimeout(run, 0)` slices, each `advance(lx, lines, { budgetMs: 5, want: union of windows })`, stopping when `resume >= n`. A slice never exceeds about 6 ms, so input is handled between slices. `changed` ranges notify views (`schedule({rebind})` if they intersect the window). An edit lowers `resume`; the same loop continues. Unshown buffers are not lexed in the background.

Provisional tokens: when a view needs lines beyond `resume` (restored scroll deep in a 50,000-line file, `reveal`, scrollbar drag), `Lexer.line` gives provisional tokens from the nearest known state (`init0` at worst). The background pass and the `changed` notification replace them. Worst visible effect: a block comment starting above the first visible line is shown uncolored for a few frames (50,000 lines is about 75 ms of CPU, about 140 ms of wall time in 5 ms slices because of the 4 ms `setTimeout` clamp). `Lexer.advance` called with `to = win.last` and a 4 ms budget from the flush also catches up quickly when the gap is small (typical case: an edit lowered `resume` near the viewport).

### 6.5 Undo and wholesale operations

`undo/redo`: `buf.lines` is replaced by the snapshot array, so they call `Doc.replaceAll(buf, s.lines)` which diffs the old and new arrays by reference and logs one record; `Lexer.edit` uses that range. Paste of `ins.length >= 5000` lines uses `Doc.splice` with the concat path. Replace All uses `Doc.replaceAll`. In every case a view only rebinds its window.

## 7. Every geometry consumer, migrated

| Consumer (today) | Today | New |
|---|---|---|
| `measure()` | probe `getBoundingClientRect` for `cw`, `lh`; `lnEl.offsetWidth` for `contentX`; computed padding | at construction, in `show()`, in `relayout()`, and in the flush read phase when `M.dirty` is set (hidden-to-visible observer transition, or `relayout()` that found the probe width 0): `cw` from the probe (width only), `fs` from `getComputedStyle(codeEl).fontSize`, `lh = round(fs*1.65)`, `gw` from `gutterWidth`, `padTop` constant. Guards: `cw <= 0` or `fs` NaN keep previous values AND set `M.dirty` so the next visible flush re-measures (this replaces the silent repair that the old per-render `measure()` gave). Never on a plain keystroke. Writes `--lh`, `--gw`. After a font/zoom change the top visible line is preserved: `anchor = round((sTop - padTop)/oldLh)`, new `sTop = padTop + anchor*newLh`. |
| `renderAll` + `buildLine` + `lineEls` | whole document | window `nodes` + `bind` (6.2). `lineEls` deleted. |
| `paintCur` | clear on every line | `curEl` swap |
| `paintCaret` | `contentX`, `padTop`, `lh` math | same math with `gw`; `transform` write; independent of nodes |
| `paintSel` | one rect per selected line | visible lines only, pooled, repainted on scroll |
| `tokElAt` / `paintBrk` | reads `.lc` children | overlay rects from geometry; scan bounded |
| `ensureVisible` | reads `scrollTop/clientHeight`, forces layout (a `M.visible` guard replaces the `offsetParent` check in the keydown guard) | `revealScroll` on cached `M`; result written once per flush |
| `posFromEvent` (click, drag, double-click, triple-click) | `codeEl.getBoundingClientRect()` | still one `codeEl.getBoundingClientRect()` per pointer event (not the typing path, and the layout is clean), fed to `RenderCore.hit`; no node access. Word selection (`selectWordAt`) uses `buf.lines` only. |
| drag selection | no auto-scroll today; drag works by geometry within the visible rows | hit testing by geometry (stage 4, needed for correctness). Auto-scroll is requested by the task and is new behaviour, so it is isolated as the last item of stage 7 (task 7.3) and can be dropped without affecting anything else: while a drag is active, a rAF loop scrolls by `min(40, dist/2)` CSS px per frame when the pointer is within 24 CSS px of, or beyond, the surface edge, re-hitting with the LAST pointermove `clientX/clientY` (pointer capture keeps delivering moves outside the window; when the pointer is stationary the last known position is reused); stops on `pointerup/cancel/lostpointercapture` and on view destroy. Selection head is updated via the flush. |
| `page()` | `surface.clientHeight` | `M.vh`/`lh` |
| `reveal(line, col)` (goto, search results) | `surface.scrollTop = ...` | `revealScroll(mode:'center')`, then `flushNow()` when the view is visible; works for lines that are not rendered |
| `Engine.scrollToLine` (new) | n/a | replaces `$('.line[data-ln="24"]').scrollIntoView` in `app.js` (mock boot) |
| `fPaint`, `fReveal` | read `scrollTop`, `clientHeight` per call | `visibleLines()` and `revealScroll` on `M` |
| Autocomplete `ops.caretRect/surfRect/cw` | `caretEl.getBoundingClientRect()` | `caretRect()` = `codeEl.getBoundingClientRect()` (one read inside `acPlace`, after `flushPending()`) plus computed `gw + x*cw`, `padTop + y*lh`. `acScroll` hidden test uses `M.sTop/vh`. The placement rAF calls `AC.view.flushPending()` first so it never reads a stale layout. |
| `clsAt(buf, y, c)` (autocomplete context) | `buf.toks`, `toksRev` | `Lexer.line(lx, lines, y)` (budget-limited provisional is acceptable; a miss returns `''` as today) |
| Breadcrumb (`split.js`, `crumbsFor`) | path only | no geometry; unchanged |
| Ctrl+wheel font size, zoom | `Engine.relayout()` | `relayout()` per view as above |
| Sticky gutter | `.ln` sticky per line | unchanged; works because `.line` is as wide as `.code` |
| Scroll save/restore, reparent (`snapScroll`, `applyScroll`, `beginReparent`) | read/write `surface.scrollTop` | same, plus update `M.sTop/sLeft`; scroll events under `reparenting` are ignored for the cache too |
| Status bar `Engine.onSel` | in `paintAll` | in `flush` |
| `unshow` / `clear` / `destroy` | clear `lineEls`, `sigs` | return nodes to `pool` or drop them, clear `curEl`, cancel the rAF and the drag loop |

## 8. Multiple views

- One `Doc` and `Lexer` per buffer (shared), one window and metrics cache per view. Edits in view A: `Doc` mutates once, A schedules itself with `decor/caret/sel/reveal`, every other view of the buffer remaps its selection (`mapSel` per record, same semantics as today: lines map, columns clamp) and schedules `rebind`. In B's flush `Doc.since(buf, B.st.seen)` yields the records; B patches only records that intersect its window and splices nodes for line-count changes.
- Hidden views (display none, or size 0 in Maximize/Zen; `M.visible === false`) do not flush; `st.seen` falls behind while `st.mapped` keeps advancing (selection remap runs in `afterEdit` regardless of visibility); on show the view takes the `show()` path of 6.2 (its first flush after becoming visible always rebinds the window, which makes records irrelevant) and `Doc.since` is only used for the incremental path while visible. No work happens per keystroke for hidden views except the selection remap.
- Large changes (many-line insert/delete, 5,000-line paste, undo of it, Replace All): one record (or, for several records with a count change, a rebind), so the window is rebound (about 110 nodes): bounded cost, correct by construction. Coordinate and cursor rules: section 5.2.
- Lex: the lexer is per buffer, so the same tokens serve both views. A `changed` range wakes every view of the buffer.
- Removed: `buf.shadow`, `buf.sigs`, `ensureSigs`, `syncOthers`, `flushSync`, the 120 ms laggy debounce, the 400-line fallback. `ViewSync.lineSig` is deleted and its two tests in `tools/synctest.js` are removed. `ViewSync.diffRange/mapLine/mapSel` stay (complete.js and snippets use `diffRange`; selection remap uses `mapSel`).

## 9. Public API compatibility

`Engine` object is unchanged: `createView, destroyView, showIn, clearView, setActiveView, closeIn, release, isDirty, show, focus, save, saveAll, reset, relayout, restoreScroll, snapshotScroll, beginReparent, endReparent, relayoutView, shownIn, reveal, run, setCompleteOptions, find, rekey, closeUnder, saveMany, detectLang, langLabel, setPath, dismissNotice, open, onSel, onDirty, activeView, activeId`.
Additions: `Engine.scrollToLine(line, align = 'center')` (align in `center | start | nearest`; line clamped; non-finite ignored) and `Engine.stats` (test hook, the single one: getters `binds`, `flushes`, `flushErrors`, `nodes`, plus functions `verify()` -> `Doc.verify` of the active buffer, and `docLines()` -> copy of the active buffer's `lines`, used by the Playwright harnesses instead of reading `.line .lc`).
Call sites to update: `app.js:2002` (mock scroll to line 24 uses `Engine.scrollToLine(24)`). Verified unaffected callers: `split.js` (`Engine.rekey`, `closeUnder`, `snapshotScroll`, `beginReparent`, `endReparent`, `restoreScroll`, `relayoutView`, `createView`, `destroyView`, `showIn`, `clearView`), `app.js` (`Engine.open/reveal/save/setPath/rekey/onSel/onDirty/detectLang/langLabel/activeId`, `relayout` via `setFontSize`), `terminal.js` (no Engine use), `complete.js` (reads only `buf.lines`, `buf.lang`, `buf.rev`).
Internal view methods removed (`markStale`, `remap`, `flushSync`, `syncFromBuffer`) are called only inside `engine.js` (`syncOthers`, `flushSync`).
`tools/completetest.js` parses engine constants and `LINE_CAP`: update to the new names (`INDEX_SOFT`, `INDEX_HARD` in `engine.js`, `LINE_CAP` in `lang.js`).
Rust and `tauri.conf.json` unchanged; no new Tauri command; no network.

## 10. Large-file guards, notices, behaviors that change

| Guard | Before | After |
|---|---|---|
| Indent guides / bracket matching | off above 2,000 lines (`laggy`) | always on; bracket scan bounded by 5,000 lines each way |
| Notice for 2,001 to 10,000 lines | "Large file — indent guides disabled for performance" | none |
| Autocomplete | indexed in chunks above 2,000, skipped above 10,000 | unchanged (`INDEX_SOFT/INDEX_HARD`). New notice (kind `warn`, per view dismissable) for 10,001 to `READONLY_LINES`: "Large file — autocomplete is off" |
| Read-only | above 10,000 lines: "Read-only — file exceeds 10,000 lines" | above `READONLY_LINES` (100,000 if the bench passes, else 50,000): "Read-only — file exceeds 100,000 lines" (text built from the constant) |
| Find | match cap 10,000, recompute debounce 100 ms | cap unchanged; debounce 250 ms when N > 10,000 so a full regex pass is never on the typing path; `Replace` still refused when read-only |
| Undo | 200 snapshots | plus `UNDO_BUDGET` (D14) |
| Line cap | `mkTok` languages 2,000 chars, others uncapped | unchanged (no cap change, section 5.1) |
| Ctrl+Space with no index (10,001 to `READONLY_LINES` lines) | popup closes silently, key swallowed (`acKey` returns true) | `acKey` returns false when the index is off for the buffer, so the key passes through exactly as it does for read-only buffers today; asserted by case 12 |

The Playwright cases that encoded the old limits change: autocomplete case 11 ("> 10,000 lines read-only, no popup, Ctrl+Space not consumed (and, for 10,001 to `READONLY_LINES` lines, also passes through, review F20)") now means "above `READONLY_LINES`"; the 10,001 to 100,000 range is editable with no popup. Notice-text assertions are updated.

## 11. Error handling and validation

| Operation | Failure | Class | Caller receives | Log |
|---|---|---|---|---|
| Scanner throws on a line | bug in a language scanner | recoverable | line is one plain token, state unchanged, rendering continues | `console.warn('lex', lang, y, err)` once per language |
| `Doc.verify` fails (line count or array alignment differs from `doc.n`) | a mutation bypassed `Doc` | recoverable | `Doc.resync`: `MaxLen` rescan, lexer reset (`resume = 0`), full window rebind | `console.warn` once; tests fail via grep gate and `verify` assertion |
| `Doc.since` seq older than the log | view hidden for a long time | recoverable, expected | `null`, caller rebinds the window | none |
| `measure()` gets `cw <= 0`, `fs` NaN, `lh < 1` (hidden, font not loaded) | transient | recoverable | previous metrics kept, `relayout` retried by `fonts.ready` and the next ResizeObserver tick | none |
| Surface size 0 (display none, collapsed) | expected | recoverable | flush skipped (`!M.visible`), flags kept; scroll restored on the hidden-to-visible transition (6.2 `show` ordering) | none |
| Exception inside `flush` (bind, planSplice, Doc.since, decorations) | bug | recoverable once, then degrade | flags and `raf` are always reset at the start of `flush`; the first failure retries with a full rebind on the next frame; a second consecutive failure drops the window and stops retrying until the next user event; buffer and textarea keep working | `console.error('flush', err)` once per view, `Engine.stats.flushErrors++` |
| `scrollTop` beyond the new document height after a bulk delete | expected | recoverable | `M.sTop` clamped to `[0, codeTop + docH - vh]` before planning, scroll write forced | none |
| `reveal/scrollToLine` with non-finite line or col | caller bug | recoverable | ignored (no scroll, no throw); finite values clamped to `[1, N]` and `[0, len]` | none |
| Background pass slice exceeds budget | slow machine | recoverable | the slice yields at the next 32-line check; remaining work continues in the next slice | none |
| Window request larger than 400 lines (very tall surface) | expected | recoverable | window is capped at `max(400, visible + 40)` lines (visible lines plus 20 above and below when the surface is taller than about 360 lines) | none |
| `text.split` / memory on huge files | out of memory | fatal, outside the design (same as today) | n/a | n/a |

Validation of inputs at trust boundaries:
- File text (`Engine.open`): required string; `lines.length > READONLY_LINES` sets `readOnly`; lines are not trimmed; a single line of any length is accepted (token cap, section 5.1).
- `Engine.reveal(line, col)`: numbers, optional `col` default 0; non-finite ignored; clamped.
- `docW`: clamped at 16,000,000 px (below the 33.5 M px LayoutUnit limit); lines longer than that are still editable, the caret reveal relies on the browser clamping `scrollLeft`.
- `Engine.scrollToLine(line, align)`: `align` outside `{center, start, nearest}` falls back to `center`.
- `Doc.splice(buf, y, del, ins)`: `0 <= y <= n`, `del >= 0`, `y + del <= n`; out-of-range arguments are clamped (never throw); `ins` may be empty; the buffer always keeps at least one line (`n >= 1` is enforced in `Doc`, which appends `''` if a splice would leave zero lines, so `deleteLines` needs no special case).
- Session `scrollTop/scrollLeft` from `st`: non-finite treated as 0; clamped by the browser.

Invariant ownership:
- Buffer content, `n`, `MaxLen`, lexer alignment and the change log: `Doc` (render.js). One choke point, testable in Node, guarded by the grep gate.
- Selection validity: engine `clampSel` per view (unchanged), remap on other views at `afterEdit`.
- Window and node mapping (`nodes[i]` shows `first + i`): the view flush only; nothing else touches `.vp`.
- Exact tokens up to `resume`: `Lexer`.
- `buf.readOnly`: `makeBuffer` plus the existing keydown guard.

## 12. Verification of the targets and the guard decision

Bench: `node .agents/tasks/incremental-render/bench.js --web /home/tensanq/Desktop/TenProjects/tencode/web --tag after --lines 10,2000,10000,50000,100000 --viewports 1240x800,900x560 [--lang rust] [--split]`; results to `.agents/tasks/incremental-render/data/after*.json` and a new `after.md` with the same table layout as the BEFORE table. Decision rule for `READONLY_LINES`: if at 100,000 lines the type handler median is at most 4 ms, p95 under 8 ms, open sync part under 150 ms and the longest task during open under 50 ms, set 100,000. Otherwise try 50,000 with the same rule, otherwise keep 10,000. The chosen value, the numbers and the notice text go into TASKS.md and `gotchas.md`. The harness is chrome-headless-shell (see profiling caveats); WebKitGTK numbers will differ and stay an open verification item.

## 13. Test plan

Unit (Node, no DOM): `node tools/rendertest.js`, `node tools/langtest.js`, plus the existing tools.
- `langtest.js` (hermetic: inputs are `tools/golden/inputs/` in the repository, not `~/Desktop/projects/test/samples/`): for every one of the 20 language ids and the extra fixtures (nested template literals, triple quotes, heredocs, YAML block scalars, HTML with script/style, markdown fences, 2,001-char and 20,001-char lines): `Lang.lex(id, lines)` deep-equals the golden output recorded from HEAD `tokenize` (stage 0). `cloneState`/`eqState` round-trip on every `init()`. Every `init()` state is a plain tree.
- `rendertest.js` groups:
  1. Lexer equivalence: seeded random edit sequences (single char, newline, join lines, block delete, multi-line paste, undo-style wholesale replace) over every language; after each edit and a full `advance`, tokens for every line equal `Lang.lex`. 500 seeds x 40 edits, `RENDER_SEED` env var for replay.
  2. Convergence: edit a letter in a 10,000-line file with no multi-line constructs: `advance` scans exactly 1 line (`scanned === 1`, `changed === null`; the edited line keeps its old state as a hint and converges on itself); Enter in plain code scans at most 3 lines. Open `/*` in line 5 of a 10,000-line JS file: scans to the closing `*/`; remove it: scans back and stops at the old convergence line; scanned-line counts asserted.
  3. Time slicing: budgeted `advance` calls (fake `now`) reach the same final state as one unbounded call; an edit in the middle of a sliced pass converges to the batch result. Regression for review F1 (frontier `pend`): JS file of 20,000 lines, type `/*` on line 10, run `advance` with a fake clock that stops at line 5,000 (`pend` becomes 5,000), type another character on line 10, finish the pass: states and tokens equal `Lang.lex` for every line, including lines 5,000 and below that must be inside the comment. Also: stop twice at different frontiers, edit above the lower one, edit between them, edit below the higher one; every sequence is checked against the batch result.
  3b. Token cache eviction (review F11): scan a whole 50,000-line file with `want` = everything, then `trim` to a 300-line span: `Lexer.count` is at most 300 plus the span; `Lexer.line` for an evicted line rebuilds the same tokens; `trim(0,0)` empties the cache.
  4. Provisional: `Lexer.line` below `resume` returns a result and never stores it; after the pass reaches it, `changed` covers the line.
  5. `Doc`: random splice/setLine/replaceAll sequences compared with a plain array model (`lines`, `n`, records replay to the same array, `MaxLen` equals brute force), `Doc.since` trimming, 5,000-line insert via the concat path, never-empty rule, `vcols` with tabs (stops of 8) and `MaxLen` equal to brute force over visual columns.
  5b. Records composition (review F3): random sequences of 1 to 6 records (mixed count-preserving and count-changing) applied to a view model (array of line ids standing for the node window plus `first`) using the flush rules of 5.2 and 6.2; the resulting model must equal the naive recompute (`ids = lines.map(identity)` over the window). Also `mapSel` replay: for random selections and record sequences, remapping record by record (`vs.mapped` cursor, with several `afterEdit` calls before a flush) equals remapping through `diffRange(old, new)` of the net change for selection endpoints that were outside the edited lines, and always stays inside the document.
  6. Geometry: `visibleRange/windowFor` invariants (window covers visible, within 400 lines, clamped, hysteresis), `docSize`, `gutterWidth` at 999/1,000/9,999/10,000/99,999/100,000, `hit` round trip with `selRects` and caret positions, `revealScroll` (center, nearest, edges), `planSplice` equals naive recompute (property test applying the plan to an array).
  7. Perf prints (not asserted tightly): `edit+advance` on 100,000 lines under 0.5 ms median in Node, `Doc.replaceAll` of 100,000 lines under 5 ms, `MaxLen` rescan under 1 ms.
- `synctest.js`: remove the `lineSig` groups; add mapSel through composed records.
- `completetest.js`: constants parsed from the new names; everything else unchanged.

Integration (Playwright, `.agents/tasks/split-tree/verification.md` harness, Tauri stub, `press()` per key, 1240x800 and 900x560, dark plus one more theme). Results to `.agents/tasks/incremental-render/verification.md`. Cases:
1. Window size: 10,000 lines, `document.querySelectorAll('.vp .line').length <= 400` and `Engine.stats.nodes` constant while scrolling top to bottom (AC1, AC5).
2. Scrollbar and last line: `scrollHeight` formula; scroll to bottom, last line visible and numbered N.
3. Typing at lines 5, 5,000 and 9,990 of 10,000: text correct, `binds` delta 1, no scroll jump (textarea stays focused; contingency if Chrome scrolls the hidden textarea: position it at the caret in the flush).
4. Enter in the middle (node splice), Backspace joining lines, Delete across lines, 3,000-line delete, Ctrl+A then type, 5,000-line paste, undo, redo.
5. Caret moves (ArrowRight/Left/Up/Down, Home/End, PageUp/PageDown, Ctrl+Arrows): `binds` delta 0, handler and task times (AC3); selection with Shift, Ctrl+A on 100,000 lines draws at most about 110 rects.
6. Pointer: click, drag by geometry, double and triple click, at scrollTop 0 and at 50 % (AC9, stage 4). Drag beyond the bottom edge auto-scrolls and extends the selection (stage 7 only, task 7.3).
7. Gutter digits and `--gw` at 999/1,000 and 9,999/10,000 lines, alignment of caret over the correct glyph by pixel comparison (AC7).
8. Longest line: scrollWidth, shorten it, delete it (AC6).
9. Syntax correctness while editing: type `/*` at the top of a 2,000-line JS file, check visible colors change and, after scrolling to the bottom, that the first lines below the comment close are colored correctly; remove it; template literal and triple quote cases; markdown fence.
10. Find: Ctrl+F in a 10,000-line file, highlights only for visible matches, Enter reveals a match that is not rendered, replace one, Replace All (one undo), Escape.
11. Bracket highlight at both ends, with the match off-screen (no highlight, no error), inside bound.
12. Autocomplete: popup anchored at the caret at top, bottom and right edges, in a split group; typing in a buffer of 10,001+ lines (no popup, editable); read-only above the limit.
13. Snippet session (`fn`, `for`): tabstops, mirrors, Escape.
14. Split: same buffer in two groups at different scrolls: every edit kind from AC8; selection remap; group closed and reopened; Maximize and Zen (collapsed views) then restore; reparent (Split Down / orientation flip) keeps scroll and caret.
15. Zoom (Ctrl+= / Ctrl+-) and Ctrl+wheel font size: caret and selection stay aligned, the top visible line is preserved; browser `fonts.ready` relayout.
16. Open timing: 50,000 lines (JS and Rust) first paint, long-task observer (`PerformanceObserver` `longtask`), typing while the background pass runs, undo while it runs.
17. Mock tab switching and session restore keep scroll offsets; Settings screen toggle and return.
18. Console: no errors or warnings; `grep` gate on `engine.js`.
19. Regression suites: split-tree (97 checks, `.agents/tasks/split-tree/tree_e2e.js`) and autocomplete (140 checks, `.agents/tasks/autocomplete/ac_e2e.js`) re-run after the harness changes below.
20. Maximize then restore with a pending edit in the other group: the hidden group keeps `st.mapped` current, and on restore (ResizeObserver hidden-to-visible) it re-measures, restores scroll and shows the edit (review F9 unverified item). Font-size change and Zen toggle while a group is collapsed: after restore the caret overlays the right glyph.
21. Failure path: force an exception in `bind` through a test hook (`Engine.stats.flushErrors` increases once, the view repaints on the next frame; a second consecutive failure leaves the textarea working and the buffer intact).

Harness changes (review F6). The harnesses are edited so that they read the model or the new DOM contract instead of positions that no longer exist; each rewritten check keeps its original assertion:
- `ac_e2e.js:34` (reads every document line through `.ed-surface .line .lc`): replace by `Engine.stats.docLines()` (copy of the active buffer lines); index-based assertions on the 2,000, 4,000 and 10,001-line buffers keep working because they now compare model lines.
- `ac_e2e.js:276` (indexes `.line .lc` by absolute row): select the node by `.line[data-ln="<y+1>"] .lc` after `Engine.scrollToLine`, or read `docLines()[y]`, depending on whether the check is about text or about rendering.
- `tree_e2e.js:382` (reads `.line.cur` dataset.ln): works unchanged because `data-ln` is kept (D5 data-ln decision, 5.5); the check only runs while the caret line is in the window, which it always is.
- `.sel-rect` counts in `tree_e2e.js`: the selection layer holds one rect per selected line that intersects the window; unused pooled rects are detached from the DOM, so the count is `min(selected lines, window lines)`. Checks that count rects for a multi-line selection are rewritten as `Engine`-level selection assertions (selected line range from the status bar / `Engine.onSel`) plus a rect count over the visible part.
- Limit-dependent cases: autocomplete case 11 and the 10,001-line cases (section 10); notice-text assertions.
- The 97 and 140 check counts are recorded before and after; the verification report lists every rewritten check by id with its old and new form, and any check that is removed (expected: none).
Performance: `bench.js` before/after tables (section 12), typing and move rows at 10, 2,000, 10,000, 50,000, 100,000 lines for both viewports, `--split` and `--lang rust`.

## 14. Rollout stages (the app loads and works after each stage)

0. Baseline and golden. No product code. Copy fixtures into `tools/golden/inputs/` and record golden tokens from HEAD (`tools/goldentok.js`); keep the BEFORE bench data.
1. Extract `lang.js`: scanners moved with the per-line interface; `engine.js` calls `Lang.lex` where it called `tokenize`; `index.html` loads `lang.js`; `completetest.js` constant names; `langtest.js` green. Behavior identical (no cap change).
2. `render.js` pure core and `tools/rendertest.js` green; script tag added; engine does not use it yet.
3. `Doc` plumbing: all mutation sites go through `Doc`; `buf.toks` is still produced by `Lang.lex` per `renderAll`; the grep gate passes; `Doc.verify` asserted in tests; `renderAll`, viewsync signatures and `laggy` still in place. Performance unchanged.
4. Virtualized view (single and multiple views): window nodes, `.vp`, `--lh`, `--gw`, sizes, scheduler and flush (with the failure path), `M.visible`, all geometry consumers of section 7 except drag auto-scroll, bracket overlay, find and autocomplete anchoring, `Engine.scrollToLine`, `Engine.stats`, `app.js:2002`. Tokens come from `Lexer` with a synchronous `advance(to = n)` on first show and `advance(to = window end)` on edits. Multi-view handling in this stage (explicit, review F4): `buf.shadow` and `ViewSync.diffRange` stay ONLY to compute the range for selection remap (`mapSel`), and every other view of the shared buffer gets `schedule({rebind})` on any change (bounded, correct). In this stage the following are DELETED: `renderAll` body, `buildLine`, `lineEls`, `tokElAt`, `buf.toks/toksRev`, `laggy` uses in the renderer, `lineSig` USE (`ensureSigs`, `buf.sigs/sigsRev`, `markStale`, `syncFromBuffer`, `syncOthers` rendering part, `flushSync`). `ViewSync.lineSig` itself stays exported until stage 5.
5. Change log: `Doc.since`, node splicing for a single line-count record, per-view `seen` and `mapped` cursors, selection remap through records, then delete `buf.shadow`, the remap use of `diffRange` in `afterEdit`, `ViewSync.lineSig`, and edit `tools/synctest.js`.
6. Time-sliced lexing: background pass, provisional tokens, `changed` notifications, `Lexer.trim`, `clsAt` on `Lexer.line`, `Lexer` budgets.
7. Guards and polish: `READONLY_LINES` decision, notices, find debounce, undo budget, bracket scan bound and cache, Ctrl+Space pass-through, 50,000-line open check, and LAST the optional drag auto-scroll (task 7.3).
8. Verification and docs: all Node tools, Playwright suites with the harness changes of section 13, bench AFTER tables, README, `TASKS.md` Fase 9, steering `project.md` and `gotchas.md`, rewrites of stale statements (section 15).

Checkpoints and revert (review F5). Nothing is committed (project rule: the user decides), so reverting cannot rely on git history. After each green stage N run, from the repository root: `git diff HEAD -- web tools > /home/tensanq/Desktop/TenProjects/tencode/.agents/tasks/incremental-render/stage-N.patch` and copy every untracked new file (`web/lang.js`, `web/render.js`, `tools/rendertest.js`, `tools/langtest.js`, `tools/goldentok.js`, `tools/golden/`) into `.agents/tasks/incremental-render/stage-N/` keeping relative paths. Patches are cumulative against HEAD. To revert stage N: `git checkout HEAD -- web tools`, delete the untracked new files, re-apply `stage-(N-1).patch` with `git apply`, copy back `stage-(N-1)/`. Stage 0 has no patch (no product code). A failed stage 6 therefore costs only stage 6.

## 15. Docs plan

- `README.md`: feature bullet ("Large files: virtualized rendering, incremental syntax highlighting, files up to N lines editable, indent guides and bracket matching on all sizes"), project layout entries for `lang.js`, `render.js`, new tools, updated autocomplete line (limits unchanged, read-only limit changed).
- `TASKS.md`: "Fase 9 - Incremental render" with tasks 9.1 to 9.8 matching the stages, results table (before/after), open item "9.9 Verifikasi GUI (WebKitGTK)".
- `.kiro/steering/project.md`: new files in the structure list and the script order; render architecture paragraph (Doc, Lexer, window, flush); `tools/rendertest.js`, `tools/langtest.js`.
- `.kiro/steering/gotchas.md`, ADD: integer line height and why; `.code` size is explicit (not content-driven); never read layout in the keystroke path, only in `flush` read phase, `show()` and `measure()`; `M.visible` instead of `offsetParent`; every mutation through `Doc` (grep gate); `buf.toks`/`laggy`/`lineEls` no longer exist; `data-ln` kept, `data-x` removed; lexer states plain-tree rule for new scanners; token cache identity, eviction and provisional tokens; convergence guard and `pend` frontier; `overflow-anchor: none`; hidden/collapsed views skip flush and keep flags; autocomplete placement must call `flushPending`; bracket overlay replaced `.brkt`; limits (`READONLY_LINES`, `INDEX_*`, `UNDO_BUDGET`), notice texts; `Engine.stats` test hook; tab and wide-character width approximation; the unchanged quadratic scan of uncapped languages on huge lines; testing note that rAF-based paint needs a frame wait in automation.
- `.kiro/steering/gotchas.md`, REWRITE or REMOVE statements that become false (exact lines, matched by their text): "File > 2.000 baris: indent guide mati + notice; > 10.000 baris: read-only" (becomes the new limits and notice texts); "State tampilan (sel, goalCol, scroll) per (view, buffer) di `buf.vs`; buffer hanya isi/undo/dirty/token ... `shadow/sigs` hanya ada bila `shown > 1`" (shadow/sigs are gone; replaced by the `Doc` change log and per-view windows; "token" becomes the per-buffer `Lexer`); the "View dibuat lazy ... offset scroll hilang di `display:none`" entry gets the `show()` ordering; the "Widget find ... hanya `F.view` yang menggambar highlight" entry loses `F.raf`; the autocomplete entry "`clsAt` memakai token (`tk-com`/`tk-str`) ..." (token source is `Lexer.line`) and the "Popup menutup saat scroll ... ResizeObserver pada surface" entry (single merged observer); the "Input editor ... textarea" and keydown-guard text gets `M.visible` instead of `offsetParent`. `TASKS.md` 7.3 ("120 ms untuk file > 2.000 baris", `shadow/sigs`) is left as history and marked superseded by Fase 9. `tools/` list in `project.md` gains the new tools.
- Older specs: add one line at the top of `.kiro/specs/split-editor/design.md` (the `laggy` and 120 ms debounce text at about lines 299 and 319), `.kiro/specs/split-tree/design.md` and `.kiro/specs/autocomplete/design.md`: "Superseded in part by `.kiro/specs/incremental-render/design.md`: rendering, viewsync signatures and the large-file limits." Their bodies are not rewritten.

## 16. Testability summary

Unit-testable in Node: scanners and their per-line state (`Lang`), incremental lexer, convergence, slicing, `Doc` (mutations, log, `MaxLen`), geometry, node splice plan, selection remap through records. Integration-only (Playwright): DOM window and recycling, scroll behavior, pointer and drag auto-scroll, decorations, popup anchoring, multi-view patching, timing. The split keeps the correctness-critical logic out of the DOM so most regressions are caught by seeded property tests.

## 17. Responses to the design review (iteration 2)

Source: `.agents/tasks/incremental-render/design-review.md` (1 HIGH, 11 MEDIUM, 8 NIT). All findings are addressed; none ignored, none backlogged except the optional part of F13.

| Finding | Response | Where |
|---|---|---|
| F1 HIGH convergence after an unfinished pass | Fixed. Added the frontier `pend` (shifted by edits, raised when a pass stops early, cleared on completion or convergence); convergence needs `y >= max(guard-1, pend)`. The review's `/*` sequence is a named test. | 5.3, 13 group 3 |
| F2 edited lines lose old state | Fixed. Edited lines keep their old end state as hints (`common = min(removed, added)`), only extra inserted lines get `undefined`; a letter scans 1 line, `changed` is empty, binds delta 1. | 5.3, AC1, 13 group 2 |
| F3 records coordinates and cursors | Fixed. One composition rule (single record: splice; several with no count change: union; any count change: rebind), second cursor `vs.mapped` for selection remap advanced in `afterEdit`, `vs.seen` for rendering; property test 5b. | 5.2, 6.2 step 4, 8, 13 |
| F4 stage 4/5 contradiction | Fixed. Stage 4 keeps `buf.shadow` + `diffRange` only for selection remap and rebinds other views; signature rendering code is deleted in stage 4; `shadow` and `lineSig` go in stage 5; auto-scroll moved to stage 7. | 14, tasks.md |
| F5 revert without commits | Fixed. Per-stage cumulative patches plus copies of untracked files under `.agents/tasks/incremental-render/stage-N/`; revert procedure written. | 14, tasks.md |
| F6 harness dependencies | Fixed. `data-ln` kept; `Engine.stats.docLines()`; each harness read listed with its rewrite; `.sel-rect` semantics defined; old/new check list required in the verification report. | 5.5, 9, 13 |
| F7 `offsetParent` in hot path | Fixed. `M.visible` from the ResizeObserver and `show/clear/destroy` (D16); `offsetParent` only in `snapScroll`. | D16, 6.2 |
| F8 flush failure path | Fixed. Flags reset first, try/catch, one retry with full rebind, second failure drops the window, `Engine.stats.flushErrors`, case 21. | 6.2, 11 |
| F9 metrics, show order, clamp | Fixed. `measure()` in `show()` and when `M.dirty`; explicit `show()` ordering; scroll clamp before planning; `visibleRange` definition for `a >= n`; case 20. | 6.2, 7, 11 |
| F10 docW for tabs, notice bar | Fixed. `MaxLen` in visual columns (tab stops of 8, matching the unchanged browser rendering); `.line` is `max-content` so wider lines extend the scroll area and keep the sticky gutter; wide characters documented as an approximation; `NOTICE_H = 28` constant; AC5 includes `codeTop`; 16 M px clamp. | D9, D10, AC5, AC6 |
| F11 token cache growth | Fixed. `Lexer.trim` driven by the flush and by `shown -> 0`; `Lexer.count` test. | 5.3, 13 group 3b |
| F12 20,000 cap and golden inputs | Fixed by dropping the cap change (tokenizer output stays out of scope; quadratic risk documented). Golden inputs and outputs live in `tools/golden/`, one fixture per each of the 20 ids. | 5.1, tasks 0.x |
| F13 drag auto-scroll is new scope | Kept because the task statement lists it, but isolated as the last task of stage 7 with defined units (24 CSS px band, last `pointermove` position); can be dropped without effect on anything else. | 7, tasks 7.3 |
| F14 time figures | Fixed: 1.5 microseconds per line, 140 ms wall time for 50,000 lines with the timer clamp, 18.7 ms at 1240x800. | 2 |
| F15 stateless invariant, `stateBefore` | Fixed: stateless languages keep `states` filled with `init0`; `stateBefore` removed from the API. | 5.1, 5.3 |
| F16 window cap vs AC1 | Fixed: `max(400, visible + 40)` in AC1, 6.2 and section 11. | AC1, 6.2, 11 |
| F17 wording | Fixed: `Doc.splice` validation, `SOFT_LINES` renamed `INDEX_SOFT` (value 2000) and `HARD_LINES` split into `INDEX_HARD` and `READONLY_LINES`, Shift+click remains unsupported, `Engine.stats.verify()` chosen, `docW` clamp. | D13, AC9, 9, 11 |
| F18 stale docs | Fixed: list of gotchas lines to rewrite, older specs get a one-line "superseded in part" note. | 15 |
| F19 bracket scan | Fixed: only on `caret|rebind` flushes, cached per `(rev, y, x)`. | 6.3 |
| F20 Ctrl+Space | Fixed: pass-through when the index is off, asserted in case 12. | 10, 13 |

Unverified items from the review that stay open and are covered by tests or the open item for WebKitGTK: ResizeObserver behaviour for `.collapsed` groups (case 20); WebKitGTK behaviour for a 2.2 M px tall `.code` (open item 9.9, decision rule for `READONLY_LINES` is Chromium only); `snipSync` calls `diffRange` (O(N), about 0.3 ms at 100,000 lines) on every keystroke of an active snippet session; this is counted in the bench as a separate row ("typing in an active snippet session at 100,000 lines") with a budget of 2 ms handler, outside the 1.5 ms typing target.
