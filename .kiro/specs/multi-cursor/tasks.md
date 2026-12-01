# Multi-cursor: tasks (ordered, staged)

Rules for every task: no Rust changes, no commit, no new dependency, absolute paths in commands. After each stage the app must load in the browser mock (no console errors) and `node --check` passes on every changed JS file. Do not run `cargo tauri dev/build`. Write helper scripts to `/tmp` or `tools/` (no inline `python3 <<` heredocs). Design: `/home/tensanq/Desktop/TenProjects/tencode/.kiro/specs/multi-cursor/design.md`. Run the existing tools after every stage: `node tools/completetest.js`, `splittest.js`, `synctest.js`, `termtest.js`, `contrast.js`, `rendertest.js`, `langtest.js` (all in `/home/tensanq/Desktop/TenProjects/tencode/tools/`).

**Note:** Stage 0 and Stage 1-2 can proceed in parallel since Stage 0 tests pure functions that don't require engine changes.

## Stage 0: Pure core and test harness (no product change)

- [ ] **0.1 Create `tools/multicursortest.js`** (UMD, pure, Node-testable). Implement groups 1-7 from design section 6.1: `addCursor`, `mergeCursors`, `cursorLines`, `mapCursors`, `columnRectToCursors`, `editAtCursors`, property tests. All tests must pass. Export `window.MultiCursorCore` in browser.
  - Verification: `node tools/multicursortest.js` green; all 7 groups pass.

- [ ] **0.2 Benchmark baseline.** Add perf group to multicursortest.js: measure `editAtCursors` with 1, 10, 50, 100, 200 cursors on a 1000-line buffer. Record median time. Methodology: pure function execution time (no DOM), measured via `performance.now()`. Target: editAtCursors under 5 ms; full handler (keydown to afterEdit) under 10 ms; frame (rAF timing) under 50 ms.
  - Verification: Bench runs, numbers recorded in output.

## Stage 1: Data model migration (backward compatible)

- [ ] **1.1 Add `st.cursors` array to ViewState.** In `engine.js`, search "function viewState". Initialize `st.cursors = [{ ...st.sel }]` after setting `st.sel`. Add `st.columnMode = null`. Update `st.sel` assignment to `st.sel = st.cursors[st.cursors.length - 1]`.
  - Verification: App loads; existing behavior unchanged; `st.cursors[0]` equals `st.sel` after any operation.

- [ ] **1.2 Update `snapshot()` to save cursors array.** In `engine.js`, search "function snapshot". Return `{ lines, cursors: st.cursors.map(c => ({ ...c })), columnMode: st.columnMode ? { ...st.columnMode } : null }`.
  - Verification: Undo/redo still works for single cursor; snapshot contains cursors array.

- [ ] **1.3 Update `undo/redo()` to restore cursors.** In `engine.js`, search "function undo" and "function redo". After `Doc.replaceAll`, set `st.cursors = s.cursors` and `st.columnMode = s.columnMode`, then sync `st.sel = st.cursors[st.cursors.length - 1]`. Call `clampCursors()` (new helper, same as `clampSel` but for all cursors).
  - Verification: Undo/redo restores cursor position; cursors array preserved.

- [ ] **1.4 Add `clampCursors()` helper.** New function in engine.js: clamp all cursors in `st.cursors` to buffer bounds. Call after `undo/redo`, `show()`, `docChanged()`.
  - Verification: No cursor out of bounds after any operation. Test: after undo/redo, `st.cursors.every(c => c.ax >= 0 && c.ay >= 0 && c.hx >= 0 && c.hy >= 0)` from console.

- [ ] **1.5 Check:** All existing tests green; app behavior unchanged; `st.cursors.length === 1` always. No visual change.

## Stage 2: Cursor management functions

- [ ] **2.1 Implement core cursor functions in engine.js.** Add:
  - `addCursorAt(x, y)`: Add new cursor at position, clamp, dedupe, enforce limit.
  - `removeCursorAt(idx)`: Remove cursor, ensure at least one remains.
  - `collapseToPrimary()`: Set `st.cursors = [st.cursors[st.cursors.length - 1]]`, clear `st.columnMode`.
  - `mergeCursors(lines)`: Dedupe overlapping cursors after edit. Returns new array; does not mutate input.
  - `cursorLines()`: Return sorted, deduped array of line numbers touched by cursors.
  - Verification: Functions exist, callable from console; `Engine.stats` gains cursorCount accessor.

- [ ] **2.2 Update `collapse()` to reset cursors.** In `engine.js`, search "function collapse". Set `st.cursors = [{ ax: x, ay: y, hx: x, hy: y }]` and `st.columnMode = null`.
  - Verification: `collapse(0, 0)` results in single cursor at origin.

- [ ] **2.3 Update `clampSel()` to use `clampCursors()`.** Refactor: `clampCursors()` does the work, `clampSel()` calls it and syncs `st.sel`.
  - Verification: Same behavior, cleaner code.

- [ ] **2.4 Check:** `node tools/multicursortest.js` green; `node --check web/engine.js` passes; app loads unchanged.

## Stage 3: Multi-cursor rendering

- [ ] **3.1 Update `paintSel()` for multiple selections.** In `engine.js`, search "function paintSel". Loop over `st.cursors` and call `selRects()` for each with non-empty selection. Accumulate rects into `allRects` array, pass to `setRects()`:
  ```javascript
  function paintSel(a, b) {
    const buf = active;
    const allRects = [];
    for (const c of st.cursors) {
      if (c.ax !== c.hx || c.ay !== c.hy) {  // non-empty selection
        const rects = selRects(c, a, b, (y) => buf.lines[y].length, { cw: M.cw, gw: M.gw, padTop: M.padTop, lh: M.lh });
        allRects.push(...rects);
      }
    }
    selUsed = setRects(selLayer, selPool, selUsed, allRects, 'sel-rect');
  }
  ```
  Note: Overlapping rects from different cursors render on top of each other (harmless, same style). No merge needed.
  - Verification: With 2 cursors (set via console), both selection rects appear.

- [ ] **3.2 Update `paintCur()` for current line highlight.** Decision: Highlight primary cursor line only. Unchanged behavior (reads `st.sel.hy`).
  - Verification: Current line highlight at primary cursor only.

- [ ] **3.3 Update `paintCaret()` for multiple carets.** Decision: Show caret at primary cursor only. Unchanged behavior.
  - Verification: Single caret visible at primary cursor.

- [ ] **3.4 Update `paintBrk()` for bracket matching.** Unchanged: Uses `head()` which returns primary cursor.
  - Verification: Bracket match at primary cursor only.

- [ ] **3.5 Check:** Manually add 2-3 cursors via console: `view.state.cursors = [{ax:0,ay:0,hx:0,hy:0}, {ax:5,ay:0,hx:5,hy:0}]`, then call `paintAll()`. Verify selections render correctly; caret at primary.

## Stage 4: Alt+Click to add cursor

- [ ] **4.1 Add Alt+Click handler in pointerdown.** In `engine.js`, search "pointerdown" handler (inside makeView). Insert after line with `if (e.button !== 0 || !active) return;` (around line 1794), before the git marker click check:
  ```javascript
  if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
    const p = posFromEvent(e);
    addCursorAt(p.x, p.y);
    focus(); paintAll(); e.preventDefault();
    return; // Skip drag setup
  }
  ```
  - Verification: Alt+Click adds cursor; caret count increases; status bar shows "(primary of N)".

- [ ] **4.2 Update `Engine.onSel` callback.** In `app.js`, search "Engine.onSel". Receive `cursorCount` parameter:
  ```javascript
  Engine.onSel = ({ line, col, cursorCount }) => {
    if (cursorCount > 1) {
      $('#sb-pos span').textContent = `Ln ${line}, Col ${col} (primary of ${cursorCount})`;
    } else { ... }
  };
  ```
  Update both call sites in engine.js to pass `cursorCount: st.cursors.length`:
  - In `flush()`: search "Engine.onSel" call after `FL.CARET` check.
  - In `paintStatus()`: search "function paintStatus".
  - Verification: Status bar shows "Ln X, Col Y (primary of N)" when N > 1.

- [ ] **4.3 Implement cursor limit notice.** In `addCursorAt()`, check `st.cursors.length >= CURSOR_LIMIT`. If so, show notice via `showNotice()` (existing pattern), don't add cursor. Notice auto-dismisses after 2s (new timer).
  - Verification: Attempt to add cursor 201 shows notice "Maximum 200 cursors reached".

- [ ] **4.4 Check:** Alt+Click adds cursors up to 200; notice at limit; status bar correct; Escape to collapse (next stage).

## Stage 5: Escape to collapse

- [ ] **5.1 Add Escape handler for multi-cursor collapse.** In `engine.js` keydown handler, AFTER `acKey()` and `findKey()` checks:
  ```javascript
  // After acKey() and findKey() checks (those handlers return true if they consumed the key)
  if (k === 'Escape' && !handled && st.cursors.length > 1) {
    collapseToPrimary();
    paintAll();
    e.preventDefault();
    return;
  }
  ```
  Note: `acKey`/`findKey` handlers run first. If they return true (consumed), multi-cursor handler doesn't run. First Escape closes popup, second Escape collapses cursors.
  - Verification: With N cursors and no popup, Escape reduces to 1; with popup open, first Escape closes popup, second Escape collapses cursors.

- [ ] **5.2 Check:** Escape collapses multi-cursor; Escape after collapse closes autocomplete/find (existing behavior preserved).

## Stage 6: Edit at all cursors

- [ ] **6.1 Implement `editAtAllCursors(fn)` helper.** Uses Doc.since() to remap cursors (see design section 4.3 algorithm). Signature:
  ```javascript
  function editAtAllCursors(buf, cursors, editFn) {
    const seq0 = buf.doc.seq;
    const sorted = [...cursors].sort((a, b) => b.hy - a.hy || b.hx - a.hx);
    for (const c of sorted) editFn(c.hx, c.hy);
    const recs = Doc.since(buf, seq0);
    return recs?.length ? cursors.map(c => ViewSync.mapSelRecs(c, recs, buf.lines)) : cursors;
  }
  ```
  - Verification: Unit test in multicursortest.js passes.

- [ ] **6.2 Create `insertTextAt(x, y, text)` helper.** New function that:
  - Takes explicit position arguments (does NOT read st.sel).
  - Does NOT call collapse().
  - Inserts text and returns Doc records generated.
  - Prerequisite for multi-cursor insert.
  - Verification: Unit test inserts at arbitrary position without touching st.sel.

- [ ] **6.3 Update `insertText()` for multi-cursor.** In `engine.js`, search "function insertText". If `st.cursors.length > 1`:
  - Call `pushUndo()` ONCE before the edit loop.
  - Call `editAtAllCursors()` using `insertTextAt()`.
  - NO additional pushUndo inside editFn.
  - Merge cursors after via `mergeCursors()`.
  - Verification: Typing "x" with 3 cursors inserts "x" at all positions; single undo restores all.

- [ ] **6.4 Update `typeChar()` for multi-cursor.** In `engine.js`, search "function typeChar". If multiple cursors:
  - Skip auto-pair wrapping: insert just the typed character at all cursors (no paired `(`/`)` etc.).
  - Rationale: Auto-pair context checking is complex with cursors at different positions.
  - Call `insertTextAt(x, y, ch)` at each cursor.
  - Note: Backspace between empty pair at any cursor still deletes both characters at that cursor (existing behavior preserved).
  - Verification: Typing with multiple cursors works; no auto-pair wrapping.

- [ ] **6.5 Update `backspace()` for multi-cursor.** Process all cursors bottom-to-top. Call `pushUndo()` once before loop.
  - Verification: Backspace deletes at all cursor positions.

- [ ] **6.6 Update `del()` for multi-cursor.** Process all cursors. Call `pushUndo()` once before loop.
  - Verification: Delete at all cursor positions.

- [ ] **6.7 Update `newline()` for multi-cursor.** Insert newline at all cursors with auto-indent (each cursor computes its own indent). Call `pushUndo()` once before loop.
  - Verification: Enter inserts newline at all positions with correct indent.

- [ ] **6.8 Update `indentSel()` for multi-cursor.** Operate on `cursorLines()` (deduped). Each cursor's selection adjusts accordingly via ViewSync.mapSelRecs.
  - Verification: Tab indents all lines touched by cursors.

- [ ] **6.9 Check:** Typing, backspace, delete, Enter, Tab work with N cursors; undo restores all cursors; `node tools/multicursortest.js` green.

## Stage 7: Clipboard with multi-cursor

- [ ] **7.1 Update `copy` handler.** In `engine.js` keydown handler, search for copy handling. If multiple cursors with selections:
  - If all selections have identical text, copy that text.
  - Else copy empty string.
  - Verification: Copy with identical selections works; different selections copies empty.

- [ ] **7.2 Update `cut` handler.** Same logic as copy + delete all selections.
  - Verification: Cut deletes at all cursor selections.

- [ ] **7.3 Update `paste` handler.** In `engine.js` keydown handler, search for paste handling:
  - Split pasted text by newline.
  - If N lines == M cursors, distribute line i to cursor i (sorted top-to-bottom).
  - Else insert full text at each cursor.
  - Verification: Paste 3 lines to 3 cursors distributes; paste 1 line to 3 cursors inserts at all.

- [ ] **7.4 Check:** Copy/cut/paste work with multi-cursor; Playwright test case 7, 8.

## Stage 8: Ctrl+D (add cursor at next occurrence)

- [ ] **8.1 Implement `findNextOccurrence()` helper.** Given text, start position, and direction, find next occurrence in buffer (wrap around). Return position or null.
  - Verification: Unit test in multicursortest.js.

- [ ] **8.2 Add Ctrl+D handler.** In `engine.js` keydown handler:
  ```javascript
  if (mod && k === 'd' && !e.shiftKey) {
    addCursorAtNextOccurrence();
    e.preventDefault();
    return;
  }
  ```
  Implementation:
  - Get word under primary cursor (or selection text).
  - Find next occurrence after primary cursor position.
  - Add cursor there (respecting limit).
  - Verification: Ctrl+D adds cursor at next "foo"; wraps around.

- [ ] **8.3 Check:** Ctrl+D works with word and selection; wraps; respects cursor limit.

## Stage 9: Ctrl+Shift+L (add cursors at all occurrences)

- [ ] **9.1 Implement `findAllOccurrences()` helper.** Given text and optional range, return array of all positions.
  - Verification: Unit test in multicursortest.js.

- [ ] **9.2 Add Ctrl+Shift+L handler.** In `engine.js` keydown handler:
  ```javascript
  if (mod && e.shiftKey && k === 'L') {
    addCursorsAtAllOccurrences();
    e.preventDefault();
    return;
  }
  ```
  Implementation:
  - Get word under primary cursor (or selection text).
  - Find all occurrences (limit to CURSOR_LIMIT).
  - Add cursor at each (respecting limit).
  - Verification: Ctrl+Shift+L on "foo" adds cursors at all "foo".

- [ ] **9.3 Check:** Ctrl+Shift+L works with word and selection; respects cursor limit; Playwright test case 4.

## Stage 10: Column selection (Shift+Alt+drag)

- [ ] **10.1 Implement `startColumnMode()` and `updateColumnRect()`.** In pointerdown, detect Shift+Alt, set `st.columnMode = { anchorX, anchorY, goalX }`. In pointermove during column mode, update goalX and re-compute `st.cursors` from `columnRectToCursors()`.
  - Verification: Shift+Alt+drag creates column selection; cursors at each line.

- [ ] **10.2 Handle short lines.** In `columnRectToCursors()`, clamp cursor positions to line end.
  - Verification: Column selection over lines of different lengths; cursors at correct positions.

- [ ] **10.3 Handle drag beyond document.** Clamp to valid line range.
  - Verification: Drag beyond last line clamps correctly.

- [ ] **10.4 Clear columnMode on pointerup.** Set `st.columnMode = null`, keep `st.cursors`.
  - Verification: After drag, cursors persist; columnMode cleared.

- [ ] **10.5 Check:** Column selection works; Playwright test case 6.

## Stage 11: Integration with existing features

- [ ] **11.1 Disable autocomplete with multi-cursor.** In `acSchedule()` (search in engine.js), add check at top:
  ```javascript
  if (st.cursors.length > 1) return;
  ```
  In `acKey()` for Ctrl+Space (search `engine.js:2273`), add check:
  ```javascript
  if (e.code === 'Space' && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
    if (st.cursors.length > 1) return true;  // no-op, consume the key
    acSchedule('manual');
    return true;
  }
  ```
  - Verification: Ctrl+Space does nothing with multiple cursors; typing does not trigger popup.

- [ ] **11.2 Collapse on find open.** In `fOpen()`, call `collapseToPrimary()` if multiple cursors.
  - Verification: Opening find collapses multi-cursor.

- [ ] **11.3 End snippet session on cursor add.** In `addCursorAt()`, call `snipEnd()` if `SNIP` active.
  - Verification: Adding cursor ends snippet.

- [ ] **11.4 Update line commands for multi-cursor.**
  - `duplicateLines`: Use `cursorLines()` for deduped line list.
  - `moveLines`: Operate on primary cursor line only.
  - `deleteLines`: Use `cursorLines()`, collapse to nearest remaining.
  - `toggleComment`: Use `cursorLines()`.
  - `selectLine`: Expand each cursor to its line (keep multi-cursor).
  - Verification: Each command works correctly with multiple cursors.

- [ ] **11.5 Update `docChanged()` for multi-cursor remap.** In `docChanged()` (search "function docChanged"), replace:
  ```javascript
  st.sel = ViewSync.mapSelRecs(st.sel, recs, active.lines);
  ```
  with:
  ```javascript
  // mapCursors: remap through Doc records (wrapper)
  function mapCursors(cursors, recs, lines) {
    return cursors.map(c => ViewSync.mapSelRecs(c, recs, lines));
  }
  // mergeCursors: dedupe overlapping cursors (pure, no lines param)
  function mergeCursors(cursors) {
    const seen = new Set();
    return cursors.filter(c => {
      const key = `${c.ax},${c.ay},${c.hx},${c.hy}`;
      return seen.has(key) ? false : (seen.add(key), true);
    });
  }
  st.cursors = mergeCursors(mapCursors(st.cursors, recs, active.lines));
  st.sel = st.cursors[st.cursors.length - 1];
  ```
  - Verification: Edit in one view updates cursor positions in other views; overlapping cursors deduped.

- [ ] **11.6 Check:** All existing tests green; Playwright tests pass; no regression.

## Stage 12: Large-file guards

- [ ] **12.1 Allow cursor operations in read-only; block edits only.** In `addCursorAt()`, `addCursorAtNextOccurrence()`, `addCursorsAtAllOccurrences()`:
  - Do NOT check `buf.readOnly` for cursor-adding operations (they are navigation, not edits).
  - Existing edit guards (`typeChar`, `backspace`, `insertText`, etc.) already block edits when `buf.readOnly`.
  - Verification: Alt+Click/Ctrl+D/Ctrl+Shift+L work in read-only buffer; editing still blocked.

- [ ] **12.2 Keep multi-cursor above INDEX_HARD.** No change (autocomplete is off but multi-cursor still works).
  - Verification: Multi-cursor works in 15,000-line file.

- [ ] **12.3 Check:** Guards work; notices appear appropriately.

## Stage 13: Performance validation

- [ ] **13.1 Run multicursortest.js benchmark.** Verify editAtCursors with 200 cursors under 5 ms.
  - Verification: Numbers in output meet target.

- [ ] **13.2 Manual typing test.** In app, add 100 cursors, type rapidly. Verify no lag, no dropped frames.
  - Verification: Typing feels responsive.

- [ ] **13.3 Profile if needed.** Use DevTools to verify handler time under 10 ms for 200 cursors.
  - Verification: Profile shows acceptable timings.

## Stage 14: Final verification and docs

- [ ] **14.1 Run all Playwright tests.** All multi-cursor cases (1-12 from design section 6.2) pass.
  - Verification: Test output green; screenshots in `.agents/tasks/multi-cursor/`.

- [ ] **14.2 Run all existing tools.** `node tools/*.js` all green.
  - Verification: No regressions.

- [ ] **14.3 Update TASKS.md.** Add "Fase 15 — Multi-cursor" section with status and results.
  - Verification: TASKS.md updated.

- [ ] **14.4 Update gotchas.md.** Add multi-cursor notes: cursor limit, autocomplete disabled, find collapses, snippet ends, line command semantics.
  - Verification: gotchas.md updated.

- [ ] **14.5 Update README.md.** Add multi-cursor to feature list with shortcuts.
  - Verification: README.md updated.

- [ ] **14.6 Final check.** `node --check web/engine.js web/app.js`; `cargo check` in src-tauri (unchanged); all tests green; no console errors.
  - Verification: All checks pass.

---

## Notes

- Each stage is independently verifiable.
- Stage order ensures: model before rendering before interaction before integration.
- Performance validation late to avoid premature optimization.
- All changes are reversible (single commit per stage).
- No Rust changes, no new dependencies, no bundler.
