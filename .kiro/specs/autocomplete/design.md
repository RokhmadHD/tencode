> Superseded in part by `.kiro/specs/incremental-render/design.md`: rendering, viewsync signatures and the large-file limits.

# Autocomplete (word completion + snippets): design

Frontend only (vanilla JS, no bundler, no LSP, no Rust changes). Stack is locked: new pure module `web/complete.js` (UMD like `groups.js`/`viewsync.js`, `window.Complete`, required from Node in `tools/completetest.js`), plus a glue section in `web/engine.js`, popup CSS in `components.css`, settings wiring in `app.js`/`index.html`.

## Overview

`Complete` owns everything that has no DOM: per-buffer word index, fuzzy matching and ranking, snippet data, snippet parsing/expansion, and the tabstop-session model. `engine.js` owns what needs views: the keydown insertion points, the single popup element, caret anchoring, accept (undo-integrated) and snippet-session upkeep. `app.js` owns the two settings, palette entries and docs chips. Everything is computed in a task scheduled after the keystroke has been rendered, so the typing path only pays for setting a flag.

## Verified integration points (current code)

- `engine.js` keydown handler `on(ta, 'keydown', ...)` (~l.1949): order today is `isComposing` return, hidden-editor return, Ctrl+Alt+Arrow return, read-only guard, then the else-if chain starting with `findKey(e)` (its `Escape` calls `fClose()`), then Backspace/Delete/Enter/Tab/arrows/`typeChar`.
- `typeChar` (auto-pair, `PAIRS`, `QUOTES`, `IS_WORD`), `insertText`, `pushUndo(coalesceKey)` (key is prefixed with view id; `null` key resets `buf._coal`), `afterEdit` (`rev++`, `renderAll`, `paintAll`, `syncOthers` when `buf.shown > 1`), `snapshot` (copies `lines`, so every edit including undo/redo replaces or mutates `buf.lines` but strings keep identity).
- Token kinds: `buf.toks[y]` = `[{cls, text}]`, rebuilt in `renderAll` when `toksRev !== rev`, so it is fresh after any edit. Comment/string classes are `tk-com` and `tk-str`.
- Keywords exist only as file-local `Set`s in `engine.js`: `RUST_KW`, `JS_KW`, `TS_KW`, `GO_KW`, `C_KW`, `CPP_KW`, `JAVA_KW`, `PY_KW`, `SH_KW`, `DOCKER_KW`, `SQL_KW`, `Y_KW`. They are reused, not copied: engine builds `KEYWORDS = {rust: RUST_KW, javascript: JS_KW, ...}` and calls `Complete.setKeywords(KEYWORDS)` once. Only values that are `Set`s are accepted. `MAKE_KW` is a RegExp, `REGEX_KW`/`SH_CMD_KW` are internal helper sets, and html, css, json, toml, markdown, makefile, gitignore, plain have no list: those languages get no keyword rows. `Y_KW` (yaml: `true false null yes no on off ~ ...`) is registered for yaml.
- Language metadata: `LANG_META` (rust, json, toml, markdown, plain, javascript, typescript, python, html, css, shell, yaml, go, c, cpp, java, sql, dockerfile, makefile, gitignore), `detectLang`, `unitFor`; `buf.unit` is the indent unit (spaces). Guards are file-local consts in `engine.js` (`SOFT_LINES=2000` l.43, `HARD_LINES=10000` l.44 read-only, `LINE_CAP=2000` l.357). `complete.js` loads first and cannot see them, so it exports its own `Complete.LIMITS = {soft:2000, hard:10000, lineCap:2000}` and `completetest.js` asserts the three values equal the ones parsed (regex `const NAME = (\d+)`) from `engine.js`.
- View-closure vs module scope: `active`, `st`, `ord()`, `insertText`, `pushUndo`, `afterEdit`, `undo/redo`, `typeChar`, `caretEl`, `surface` live inside `makeView` (one closure per group). The new `acKey/acPost/acSchedule/acAccept/acPlace/snip*` therefore go inside `makeView` next to `findKey`; only the `AC` state object, `SNIP` session holder, the `#ac-pop` element and its render function live at module scope (shared by all views).
- `runLineCmd(name)` (engine l.~1745) returns when `!LINE_CMDS[name]`, so `'complete'` is handled at the top of `runLineCmd`, before that lookup, then calls `focus()` like the other palette commands.
- `buf` lifecycle: `makeBuffer` creates it (also called from `Engine.open`); `release`, `closeUnder` and `reset` just delete it from `buffers`, so a `buf.idx` field is freed with it and needs no hook. `rekey` changes `buf.lang`, so it is the only place that touches the index (`Complete.setLang(buf.idx, lang)`, rebuild only when the language changed).
- `ViewSync.diffRange(prev, next)` already returns the changed window by `===` prefix/suffix comparison. The index reuses it (no new diff code).
- Caret pixels: `paintCaret()` writes `caretEl` position; `cw`, `lh`, `contentX`, `padTop` are per view. The popup reads `caretEl.getBoundingClientRect()` (scroll-correct).
- `Ctrl+Space`: no other binding exists (`grep` of `web/*.js` finds no Space shortcut; the only `' '` check is the gear menu in `app.js` l.1862). The window keydown handlers in `app.js` (l.1605, 1723) do not handle it. In the engine chain `Ctrl+Space` matches no branch (`k === ' '` with `mod` skips `typeChar`) and ends as `handled = false`, so it is safe to consume before the chain. The terminal owns its keys separately (`TermPanel.owns`).
- Read-only guard (engine l.~1955): it drops only editing keys (Ctrl+Z/Y/X/V, `/`, Shift+K, Alt+Up/Down, Backspace/Delete/Enter/Tab, printable chars). Escape, arrows, Home/End, Ctrl+Space and Ctrl+L still pass it, so autocomplete must gate itself (see `acKey`).
- IME: `engine.js` has no `compositionstart/compositionend/input` listener on `ta` and never reads `ta.value`; the keydown handler returns on `isComposing`, so composed text is not inserted by the editor today. Autocomplete only avoids making this worse (see "Triggering").
- Scroll/layout events: `surface` scroll does not call `paintCaret` (caret is in content coordinates). The surface rect also changes with sidebar/terminal toggles, resizers, split changes, maximize/Zen, zoom and window resize, none of which go through `showIn/clearView/closeIn/destroyView`.
- Themes: eight (`dark`, `light`, `midnight`, `nord`, `rose`, `forest`, `graphite`, `dawn`) via `[data-theme]` in `tokens.css`. `tools/contrast.js` only checks terminal colours today.
- Escape today: `findKey` closes the find widget only when `F.open`; `app.js` has Escape handling only for the palette (l.1613), ctx menu, gear menu and rename inputs, none for the editor. Linux IBus may grab it; the palette command "Editor: Trigger Suggestions" (`Engine.run('complete')`) is the fallback.
- z-index (components.css): rail tooltip 60, find widget 6, palette scrim 90 / palette 100, `.ctx` 110, `#zoom-hint` 120. Popup uses 80 (above groups, below overlays). Motion token `--t-fast`, easing `--ease`, radius `--r-ctl` (6px) for container and rows (within the 6-12px floating-panel range; `--r-panel` 12px is too round for a compact list), shadow `--shadow-panel`.

## Data model (`complete.js`)

```
Index  { lang, lines: string[] /*ref copy of buf.lines*/, lw: (string[]|null|undefined)[] /*words per line*/,
         words: Map<string, number> /*count*/, scan: number /*next unscanned line*/, ready: bool, skip: bool }
Candidate { label, kind: 'word'|'keyword'|'snippet', detail, score, pos:int[] , body? }
Session (snippet) { view, buf, rev, stops:[{n, ranges:[{y,x,len}]}], cur:int, lines: string[] /*prev copy*/ }
AC (engine, one object, shared by all views) { view, buf, items, sel, top, start /*prefix start col*/, y, auto, navigated, gen, open }
```

Per-buffer index is stored on the buffer (`buf.idx`), created in `makeBuffer` via `Complete.createIndex(buf)`, and rebuilt when `buf.lang` changes (`rekey`) because the identifier regex is per language. It is freed together with the buffer. `Complete.createIndex` must tolerate `typeof requestIdleCallback === 'undefined'` (Node): chunking then only runs when a test calls `idx.step()`.

### Identifier rules
`Complete.wordRules(lang)` returns cached `{start, part}` compiled ASCII `RegExp`s (single-char tests; the engine's own `IS_WORD` is language-independent and is not reused for this): default `[A-Za-z_]` / `[A-Za-z0-9_]`; js/ts add `$`; css/html/yaml/shell/dockerfile/makefile/gitignore allow `-` as a part char. Min word length 3 (words only; keywords and snippets bypass it). Non-ASCII letters are not identifier chars (documented limitation).

### Incremental maintenance
No hooks in `afterEdit` for the index. `Complete.sync(buf)` is called at query time for every open buffer: `ch = ViewSync.diffRange(idx.lines, buf.lines)`; `null` is the common case for untouched buffers (n pointer compares, microseconds). Otherwise only lines `[ch.start, ch.nextEnd)` are re-scanned: old words of `[start, prevEnd)` are decremented (entry deleted at 0, which is how "word removed when last occurrence deleted" holds), `lw.splice` makes room/removes lines, new words of the window are incremented, then `idx.lines = buf.lines.slice()`. Rules for the chunked scan (`lw[y] === undefined` = unscanned, `null` = skipped long line):
- (a) Decrement old words only for `lw` entries that are arrays; `undefined`/`null` entries contribute nothing, so counts never go negative.
- (b) `idx.scan` is the single next-unscanned pointer, scanning sequentially from line 0 (no caret-first window). After a splice with `ch.start < idx.scan`, `scan` moves by `(ch.nextEnd - ch.prevEnd)` and is clamped to `[ch.start, lines.length]`; new lines inserted before `scan` are scanned by the sync itself, so they are never `undefined` there.
- (c) The slice and `sync` both skip entries that are already arrays or `null`, so edits during the scan neither restart nor double count.
This is O(n) compares plus O(changed lines). It covers typing, paste, undo/redo, find-replace, disk reload and line moves with one code path, so no edit site can forget to notify. Any edit that changes the buffer content therefore also fixes any mirror view of the same buffer (indexes are per buffer, not per view).

### Initial scan and limits
- `lines.length > HARD_LINES`: `idx.skip = true`, never scanned, no popup (buffer is read-only anyway).
- Lines longer than `LINE_CAP` (2,000 chars): `lw[y] = null`, skipped.
- `<= SOFT_LINES`: scanned synchronously in `createIndex` (target < 8 ms for 2,000 lines, reported by the test).
- `SOFT_LINES < n <= HARD_LINES`: chunked, 400 lines per slice via `requestIdleCallback` (fallback `setTimeout(…, 16)`), 8 ms budget per slice. `lw[y] === undefined` means unscanned; the slice and `sync` both skip scanned entries, so edits during the scan neither restart it nor double count. Queries use whatever is indexed so far (the index is complete after about 25 slices for 10,000 lines).

### Candidate gathering
`Complete.query(ctx)` with `ctx = {buf, buffers, y, x, query, rules, manual, opts, recent}`:
1. `sync` all buffers (cheap path above).
2. Caret word = identifier chars around the caret (prefix left plus suffix right). Subtract one occurrence of that whole word from its count in the current buffer; entries whose total count becomes 0 are dropped. The subtraction happens only if `lw[y]` of the caret line is an array that contains the word (a `null`/unscanned caret line never counted it, so another occurrence is not hidden). This excludes the word being typed but still suggests it if it also exists elsewhere.
3. Words from the current buffer, then other buffers (first other buffer containing the word gives `detail = buf.name`; current buffer words have empty detail). Dedup by `(kind,label)`. Keywords of `buf.lang` (kind `keyword`) and snippets (kind `snippet`, only if `opts.snippets`) are added. Same-label precedence: when `opts.snippets` is true, a snippet wins over a keyword and a word with the same label (`fn`, `if`, `for`, `class`, `struct`, `enum`, `match`, `def`, `try`, `with`, `case`, `func`, `type`, `interface`), so Tab expands the snippet; with snippets off the keyword stays. A word identical to a keyword is shown once, as keyword.
4. Fast reject before scoring: first query char (lowercased) must occur in the label (`indexOf` on a lowered copy cached in the Map entry). Scan cap: 50,000 unique words total.
5. Keep the best 50, sort, return.

### Ranking (pure, `Complete.score(query, label)` returns `null` or `{tier, s}`; `Complete.positions` returns highlight indexes, computed for the final ≤50 only)
- `tier 3`: case-insensitive prefix. `tier 2`: every query char starts a subword (camelCase hump, `_`/`-` boundary, digit boundary) in order (`gUI` → `getUserId`). `tier 1`: plain subsequence. Else `null`.
- `s` (0..999): +exact-case bonus (up to 100, scaled by the share of chars matching case), minus gap penalty (subsequence), minus `0.5 * label.length`.
- Final = `tier*10000 + s + recency + proximity + freq`. `recency` 0..300 from the session `recent` list (most recent accepted label = 300, linearly down over 50 entries; never persisted). `proximity` 0..150 for current-buffer words by distance from caret line (scan at most 300 lines each way over `lw`, nearest hit wins: `150 * (1 - d/300)`). `freq` = `min(50, 10*log2(count))`. Because tier dominates and the bonuses are bounded, a prefix match always beats a boundary match, and a recently accepted item beats an equal-tier older one only when fuzzy scores are close.
- Empty query (manual Ctrl+Space with 0 chars): no tier, rank by recency, proximity, freq; show top 50 (words first, then keywords, then snippets on ties).
- Tie-break: shorter label, then alphabetical (stable and deterministic for tests).

## Snippets

Built-in table in `complete.js`: `SNIPPETS = {lang: [{label, body}]}`; triggers are the labels. Fixed minimum set (implementer may add, not drop):
- rust: `fn`, `pfn`, `main`, `impl`, `struct`, `enum`, `iflet`, `match`, `test`, `derive`
- javascript: `fn`, `afn`, `for`, `forof`, `if`, `ifelse`, `try`, `class`, `log`, `imp`; typescript = javascript + `interface`, `type`
- python: `def`, `class`, `if`, `for`, `try`, `main`, `with`
- go: `func`, `main`, `for`, `iferr`, `struct`
- c / cpp: `main`, `for`, `if`, `struct`, `inc`; cpp adds `class`
- html: `!` (document skeleton), `a`, `img`, `script`, `link`
- css: `media`, `grid`, `flex`
- shell: `if`, `for`, `fn`, `case`
- toml: `dep`, `pkg`; markdown: `fence`, `link`, `table`.
- `!` (html skeleton) is the only non-identifier label. It is Ctrl+Space only: `Complete.prefixAt(lang, line, x)` returns prefix `!` for `html` when `line.slice(0, x).trim() === '!'`, otherwise the identifier prefix per `wordRules`. Typing `!` never auto-opens the popup (it is not an identifier char, so `acPost` closes). `prefixAt` is also what the engine uses everywhere a prefix/`start` is needed.

`Complete.parseSnippet(body)` is a small hand-written scanner producing a segment list; it never throws (malformed input degrades to literal text):
- `$1`, `$12`, `${1}`, `${1:text}`, `$0`, `\$ \} \\` escapes. `${1|a,b|}` choices: first choice, no menu. `$NAME` and `${NAME}`: literal text (variables unsupported).
- Nested placeholders `${1:${2:x}}`: the inner `${2:x}` is flattened to its default text `x`; the inner tabstop is dropped. Depth cap 8, input cap 4 KB. Documented unsupported, tested not to crash.
- `Complete.expand(body, {indent, unit})`: `\t` becomes `unit` spaces (buffer's indent unit), every line after the first is prefixed with the current line's leading whitespace, and tabstop ranges are reported as `{n, ranges:[{line, col, len}]}` relative to the inserted text (`col` is relative to the insert column on line 0, absolute on later lines). Order: 1, 2, … then 0; missing `$0` is appended at the end of the text.
- Mirrors: all ranges of one `n` form a stop. The first range is primary (selected, user types there). Other ranges mirror the primary's current text. Default text of `${1:name}` also fills `$1` mirrors. This is cheap and in scope.

### Session model (pure)
`Complete.snipStart(buf, caretOrigin, expanded)` returns a Session. `Complete.snipNext/snipPrev(session)` return `{sel:{y,x,len}, done}` (`done` when the `$0` stop is reached, session then ends and caret is a plain collapsed caret at `$0`). `Complete.snipUpdate(session, nextLines)`:
- Compares `session.lines` to `nextLines` with `diffRange`. Single-line edit whose columns lie in or touch the current stop's primary range: `len` of the primary changes by the delta, every other range on the same line at `x >= old end` shifts, and mirror edits are returned as `[{y,x,len,text}]` sorted descending by position so the engine can apply them without recomputing offsets.
- Anything else (multi-line change, edit outside the stop, edit by another view: `session.rev !== buf.rev` before our edit) returns `{end:true}`.

Engine applies mirror edits to `buf.lines` inside `afterEdit`. `afterEdit` is a per-view closure while `SNIP` is module scope, so the hook is gated: `SNIP && SNIP.view === view && SNIP.buf === buf && SNIP.rev + 1 === buf.rev` (checked right after `buf.rev++`, before `renderAll()`). If it holds, `snipSync()` runs: it applies the mirror edits to `buf.lines`, shifts the caret by the delta of mirrors on the caret line that lie left of it, and sets `SNIP.rev = buf.rev`. If `SNIP` exists but the condition fails (an `afterEdit` from another view of the same buffer, or any edit not routed through the typing path), `snipEnd()` is called and lines are not touched. `renderAll` re-tokenizes when `toksRev !== rev`, so mirrors are painted with no extra pass and `syncOthers` at the end sees the final lines. Mirrors belong to the user's typing undo step (snapshot pushed before the keystroke; coalesced typing keeps folding into it), so undo reverts primary and mirrors together. `snipNext/snipPrev` set `buf._coal = null` so typing in the next stop starts a new undo group. Calls that reach `afterEdit` outside typing (`undo`, `redo`, accept of another completion, paste/cut) call `snipEnd()` first. Accepting a snippet while a session is active ends the old session first (no nesting).

Session end rules (so Tab is never hijacked by an abandoned session): the session ends on Escape, on `ta` `blur`, on `setActiveView`/buffer switch, when the caret leaves the hull of all ranges (`snipCheck`, run from `acPost` and pointer moves), on Enter (a newline is a multi-line change, `snipUpdate` returns `{end:true}`), on any foreign edit, and on Shift+Tab when there is no previous stop (it ends the session and falls through to outdent). Tab at the last stop ends the session at `$0`.

Known limits: typing an opener while a placeholder is selected wraps the selection (existing `typeChar` behaviour); multi-cursor does not exist so no interaction.

## Popup UI

One `div#ac-pop` (created once, appended to `document.body`, `position: fixed; z-index: 80`), `role="listbox"`, rows `role="option"` with ids `ac-opt-N`; on open the owning view's textarea gets `role="combobox"`, `aria-autocomplete="list"`, `aria-haspopup="listbox"`, `aria-controls`, `aria-expanded="true"` and `aria-activedescendant` (its original attributes are saved and restored on close). A visually hidden `role="status"` live region inside `#ac-pop` announces "N suggestions" on open and when the count changes. Row = 22px: kind icon (inline `<symbol>`s `i-ac-word`, `i-ac-keyword`, `i-ac-snippet` added to the sprite in `index.html`, Lucide style, stroke 1.5), label with `<b>` for fuzzy-matched chars (accent colour), right-aligned muted detail (`snippet`, `keyword`, or file name). Container: `--bg-elevated`, `1px solid var(--border-strong)`, `--r-ctl` radius, `--shadow-panel`, selected row = `--accent-soft` background plus a 2px `--accent` inset left edge (`--bg-active` is translucent and nearly invisible on `--bg-elevated`), max-height 8 rows + padding, `overflow-y: auto`, thin scrollbar per layout.css, `opacity` transition `var(--t-fast) var(--ease)` (open: add `.open`; close: remove then `hidden` after 160 ms); `@media (prefers-reduced-motion: reduce)` removes the transition. Detail text uses `--text-muted` only if it reaches 4.5:1 on `--bg-elevated` in all eight themes (`#7c7c78` on `#1f1f1f` is about 3.9:1 in dark), otherwise `--text`; the contrast script decides (task 9). Only variables from `tokens.css`; no new tokens needed. `tools/contrast.js` gets a `popup` section (accent on elevated for highlighted chars, muted on elevated, text on `--accent-soft` composited over elevated) for all eight themes.

Placement (`acPlace()`, called from a scheduled rAF, never measured synchronously): `paintCaret()` only sets `AC.placeDirty = true` and registers one rAF for `acPlace()` (it runs inside `afterEdit` right after `renderAll()` replaced `codeEl`, so reading `getBoundingClientRect()` there would force layout on the keystroke path). Open and every filter update also go through that rAF. Environment changes the popup cannot follow are handled by closing: `acClose()` on `surface` `scroll` (rAF-throttled: `acPlace()` while the caret stays inside the surface, close when it leaves), `Engine.relayout`/`relayoutView`, window `resize`, `Split` DOM apply (`beginReparent`), the `.collapsed`/Zen/maximize toggles, sidebar/terminal toggles and zoom (all reach `relayout` or `beginReparent`; the implementer also hooks the app.js handlers that change these when they do not). the measure is `r = caretEl.getBoundingClientRect()`; `left = r.left - (x - start) * cw` (aligned to word start); `g = surface.getBoundingClientRect()` intersected with the viewport; width = clamp(longest row, 220, 380, g.width - 8); below if `r.bottom + h + 4 <= g.bottom`, else above (`r.top - h - 4`), else whichever side has more space, with height reduced (rows still scroll). `left` is clamped to `[g.left + 4, g.right - w - 4]`. Selected row scrolled into view with `scrollIntoView({block:'nearest'})`.

Click on a row: `pointerdown` with `preventDefault()` (keeps textarea focus) then accept. Hover does not change selection.

## Triggering and keys

Ownership: only `AC.view` (the focused view) has a popup. Opening in another view closes the previous. Other views of the same buffer only repaint text via the existing `syncOthers`.

### Insertion points in the keydown handler (exact order)
1. existing: `isComposing` return; hidden-editor return; Ctrl+Alt+Arrow return; read-only guard. The guard drops only editing keys, so Ctrl+Space, Escape and arrows still arrive at step 2: `acKey` returns false immediately when `!active` or `active.readOnly` (not consumed; a read-only buffer never opens or holds a popup/session).
2. **NEW `if (acKey(e)) { e.preventDefault(); e.stopPropagation(); return; }`** immediately after the read-only guard and before `findKey(e)`. `acKey` returns true only when it consumed the key:
   - popup open: `Escape` close; `ArrowUp/Down` move (wrap), `PageUp/PageDown` ±8, `Home/End` first/last (only without Ctrl/Alt/Shift; `Shift+Home/End` closes and falls through); `Enter` accept unless the Enter rule below; `Tab` accept (`Shift+Tab` closes and falls through to outdent); `Ctrl+Space` re-run query. Any other key returns false.
   - popup closed, snippet session active: `Tab` next stop, `Shift+Tab` previous stop, `Escape` end session. (If there is no further stop, Tab ends the session at `$0`.)
   - popup closed: `Ctrl+Space` (`e.code === 'Space' && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey`) opens manually, with 0 chars allowed, anywhere including comments/strings.
   `acKey` must not consume keys when it has no state to act on (e.g. Escape with no popup and no session returns false, so `findKey` still closes the find widget). Escape is thus consumed before `findKey` only when a popup/session exists, so one Escape never closes both popup and find widget (second Escape closes find); `stopPropagation` keeps it from `app.js` window handlers (zen, overlays).
3. existing chain runs unchanged (`findKey` … `typeChar`).
4. **NEW after the chain, before `if (handled) e.preventDefault()`: `acPost(e)`** classifies what just happened and schedules work, never doing work synchronously:
   - printable char (`k.length === 1`, no ctrl/alt/meta) that is an identifier part char for `buf.lang`: `acSchedule('type')`.
   - printable char that is not an identifier char: `acClose()` (the char was already inserted by `typeChar`, auto-pair intact).
   - `Backspace` (no mod): if open `acSchedule('refilter')`, else nothing. Refilter rules: `start` is recomputed from the caret via `prefixAt` on every refilter; an empty result list closes the popup; an auto popup closes when the prefix length drops to 0; a manual (Ctrl+Space) popup stays open at length 0 (ranked by recency/proximity/freq) and closes only on an empty result. Typing a char that matches nothing in a manual popup also closes it (empty result). `Backspace` with Ctrl, `Delete`, `Enter`, any arrow/Home/End/Page key, undo/redo/comment/line commands: `acClose()`. With a snippet session active, `snipCheck()` runs here (end session if the caret left the hull of all ranges, or `session.rev` is stale after a foreign edit).
5. Other close triggers: `ta` `blur`, `ta` `pointerdown`/selection by mouse, `paste`/`cut` handlers, a new `compositionstart` listener on `ta` (calls `acClose()` only; no IME insertion is added, out of scope), `setActiveView`, `showIn`/`clearView`/`closeIn`/`destroyView`, buffer switch, `undo()`/`redo()` internals, window resize while closed is a no-op. Pointer moves also run `snipCheck()`.

### Scheduling
`acSchedule(kind)`: sets `AC.gen++` and, if no task is pending, `requestAnimationFrame(() => setTimeout(run, 0))` (runs after the frame with the new character was painted). `run` checks `gen`, buffer identity, `rev`, and that the caret is still collapsed on the same line, then computes. Fast typing coalesces into one run. `acSchedule('type')` auto-opens only if all hold: `opts.auto`, prefix length >= 2, prefix starts with an identifier start char (digits-only prefix never triggers), selection collapsed, `!buf.readOnly`, `!buf.idx.skip`, `clsAt(buf, y, x-1)` is not `tk-com`/`tk-str`. `clsAt` is an engine helper that walks `buf.toks[y]` summing `text.length` and returns `''` (treated as plain code) when the sum differs from `buf.lines[y].length` (long lines past `LINE_CAP`, any tokenizer that does not cover the whole line). In markdown a fenced block is `tk-str`, so there is no auto popup inside fences (Ctrl+Space still works). `Ctrl+Space` skips `auto`/token/length checks. Not in the table of triggers: find input focus (those keys never reach this handler), terminal (its own listeners), IME (`isComposing` returns at the top; the editor has no composition insertion path today, see integration points). Linux IBus/macOS can grab Ctrl+Space (`⌃ Space` is the macOS input-source shortcut), so the palette command is the documented fallback (README keys section).

### Enter rule (documented, simple)
Enter accepts when the popup is open, except: popup was auto-triggered, the user has not pressed Up/Down/Page/Home/End (`AC.navigated === false`), and the text left of the caret equals the selected label exactly (case-sensitive). Then the popup closes and Enter inserts a newline normally. Tab always accepts (this also lets a snippet whose trigger equals the typed word expand).

### Accept semantics
Replace only the prefix (VS Code `insert` mode): identifier chars to the right of the caret stay. Steps: `pushUndo()` (no coalesce key, so it is its own undo step and later typing starts a fresh group), set selection to `[start, caret]` on the line, `insertText(label)` for words/keywords; for snippets `Complete.expand` with the line's leading whitespace and `buf.unit`, `insertText(text)` then `snipStart` and select the first stop. One `pushUndo` plus one `insertText` equals one undo step. `recent` is updated. Multi-view: `insertText` → `afterEdit` → `syncOthers` already updates other views of the buffer.

### Key conflict table

| Key | Popup open | Snippet session | Otherwise (unchanged) |
|---|---|---|---|
| Up/Down/PgUp/PgDn/Home/End | list navigation | caret moves, `snipCheck` | caret/page move |
| Enter | accept (Enter rule) | newline, session ends | newline |
| Tab | accept | next stop (last stop: end session) | indent / `indentSel` |
| Shift+Tab | close, outdent | previous stop (none: end session, outdent) | `indentSel(true)` |
| Escape | close popup only | end session (popup closed) | find close (if find open) |
| Ctrl+Space | refresh | opens popup | opens popup |
| Ctrl+Z / Ctrl+Y | close then undo/redo, ends session | same | undo/redo |
| Backspace | refilter | normal typing step | delete |
| `(` `[` `{` quotes | close, then `typeChar` auto-pair | normal | auto-pair |

## Settings and palette (`app.js`, `index.html`)

Two switches in the existing Editor settings group (`index.html` l.~429, after "Indent guides"; markup as the siblings: `.set-row` > `.set-info` (`.set-label`, `.set-desc`) + `button.sw.on` with `role="switch"`, `aria-checked`, `aria-label`; ids `sw-ac-auto`, `sw-ac-snip`). The shared `$$('.sw')` click handler (app.js l.1594, which only toggles `.on`/`aria-checked` and handles `sw-guides`/`sw-liga`) is extended: `sw-ac-auto` → `setAc('auto', on)`, `sw-ac-snip` → `setAc('snip', on)`. Existing switches are not persisted; these two are, so boot must also set `.on` and `aria-checked` from the stored value (the markup default is on). Persistence keys `tencode-ac-auto` and `tencode-ac-snip`, value `'1'`/`'0'`; reading validates strictly (`'0'` is off, anything else, missing or storage error is on), writes in `try/catch` like `tencode-fs`. State is applied at boot and on toggle through `Engine.setCompleteOptions({auto, snippets})`; turning auto off closes any open popup, turning snippets off removes snippet rows from an open popup (re-query). Palette entries are added to the `COMMANDS` array (app.js l.971, shape `{g, icon, t, d, k, act}`) with group `g: 'Edit'`: `t: 'Editor: Toggle Autocomplete'` (`act: 'toggleAcAuto'`), `t: 'Editor: Toggle Snippets in Suggestions'` (`act: 'toggleAcSnip'`), `t: 'Editor: Trigger Suggestions'` (`act: 'complete'`, `k: 'suggest'`, with `suggest: 'Ctrl Space'` in `KB.linux` and `'⌃ Space'` in `KB.mac`). The handlers go in the `ACTIONS` map (l.1231); `complete` does `if (state.screen === 'editor') window.Engine?.run('complete')`. The toggles flip the matching switch through the same `setAc` path and keep the `.sw` button state in sync. In the engine, `complete` is a no-op when `active.readOnly`. Browser fallback: no Tauri dependency, localStorage only.

## Error handling

- `parseSnippet`/`expand`: pure, never throw; malformed → literal text; over-cap input truncated. Built-in snippets validated by a test.
- `sync`/`query`: wrapped by the engine in one `try/catch` around `acRun`; on exception: `console.warn` once, `AC` closed, `idx` rebuilt on next query. Typing is never affected because failure happens after the edit is applied.
- Keys with no state (no popup, no session, read-only): `acKey` returns false and the chain runs unchanged.
- Settings read errors (private mode): defaults (on/on). Write errors swallowed.
- Stale async work (buffer closed, view destroyed, view switched, line changed): `gen` and identity checks drop the result silently.
- Invariants and owners: undo integrity is owned by the engine (`pushUndo` once per accept, session mirrors inside the user's step); index correctness by `Complete.sync` (content-diff based, so no edit path can desync it); single popup by the `AC` singleton.

## Performance budget

- Keystroke path adds: `acPost` classification and one `acSchedule` (flag, rAF registration): < 0.05 ms. No index work, no DOM work synchronously.
- Scheduled run (after paint): `sync` incremental < 1 ms avg on a 2,000-line buffer (O(n) pointer compares + one line scan); query over ≤ 20k unique words < 4 ms; popup render ≤ 50 rows reused DOM nodes (< 1 ms). Initial index 2,000 lines < 8 ms sync; 10,000 lines chunked at ≤ 8 ms slices.
- Memory: per line a small string array; skipped lines/files cost nothing.

## Testability

Node (`tools/completetest.js`, require `web/complete.js`, `web/viewsync.js`; no DOM): incremental insert/delete/replace of lines and multi-line paste; word dropped when its last occurrence is deleted; current caret word excluded but kept if elsewhere; ranking order (prefix > boundary > subsequence, case bonus, recency, proximity); `positions`; snippet parse incl. `\$`, `${1:${2:x}}`, unterminated `${`, choice; expand multi-line indentation and `\t`; session next/prev, mirrors, `$0`, foreign-edit end; limits (10,001-line buffer skipped, 3,000-char line skipped, 5,000-line chunk completes via a manual `idx.step()` driver); perf prints (index 2,000 lines ms, avg per-keystroke `sync` on a 2,000-line buffer, asserts < 1 ms avg with generous CI margin and prints the number). Node also covers: `prefixAt` (`!` in html, identifier prefix elsewhere); snippet-over-keyword precedence with `snippets` on/off (rust `fn`); sync with an edit inside an unscanned region, an insert above `scan`, caret on a null (>2,000-char) line; session invalidation by a foreign `rev`; token texts concatenate to the line for one sample line per supported language (using the engine tokenizer if loadable in Node, otherwise in Playwright). Integration (Playwright with the existing Tauri stub harness from `.agents/tasks/split-tree/verification.md`) covers DOM, focus, clamping, undo and no console errors; screenshots to `.agents/tasks/autocomplete/` (dark plus light and one more theme). The Playwright case list is in tasks.md task 11 and includes two groups on one buffer, Escape/find/Zen ordering, Shift+Tab, Enter rule, snippet undo, accept undo, 2,000-10,000-line chunked scan, read-only Ctrl+Space, `compositionstart`, foreign-view edit ending a session, Ctrl+Space in a comment.

## Decisions and rejected alternatives

- Index by content diff at query time rather than hooks in `afterEdit`: slightly more compare work, but one code path for every edit source and no coupling to the ~20 edit functions.
- Per-buffer `idx` rather than per view: split views share buffers; ownership matches existing buffer/view split.
- Pure logic in `complete.js`, DOM in `engine.js`: keeps `engine.js` growth to the glue (~250 lines) and the logic Node-testable. Rejected a separate DOM file (needs view internals `active/st/insertText`).
- One shared popup element instead of one per view: only one view is focused; avoids per-group DOM and ids.
- Mirrors implemented because the diff-based session update makes it ~40 lines; nested placeholders and variables are explicitly unsupported.

## Out of scope

LSP/type-aware completion, documentation/preview tooltip, snippet variables (`$TM_*`), choices menu, user-defined snippets, multi-cursor, persisting `recent`, non-ASCII identifiers, Windows IME verification.

## Implementation notes (binding overrides applied)
- `sync` is a no-op when `idx.skip`; a changed window over 400 lines is left to the chunked scanner; lines at or past `idx.scan` stay `undefined` until `step()`.
- Popup keys act only without ctrl/meta/alt (Shift only for Tab); modified variants close the popup and run the normal command. Plain accept inside a snippet session keeps the session. `snipUpdate(session, nextLines, caret)` takes the column from the caret and the length delta. Index: `words: Map<string,{n,lc}>`, 20,000 words scanned per query, one proximity map per query. Layout changes close the popup (ResizeObserver on the surface + window resize). Palette Trigger Suggestions focuses first, then schedules.
- Deviations: highlight colour is `color-mix(accent 65%, text)` and detail text uses `--text` (contrast); `insertText` now splits multi-line text into lines.
