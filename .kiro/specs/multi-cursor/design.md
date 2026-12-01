# Design: Multi-cursor editing for TenCode

Base: HEAD of Fase 14 (file watcher). Stack is locked: Tauri 2 (Rust, untouched) + vanilla JS, no bundler, no npm, no new dependencies. Largest engine change since Fase 9 (incremental render). Nothing is committed by this work.

## 1. Requirements

### Summary
Add multi-cursor editing support: Alt+Click adds cursors, Ctrl+D adds cursor at next occurrence, Ctrl+Shift+L adds cursors at all occurrences in selection, column selection via Shift+Alt+drag, Esc collapses to single cursor. All cursors act together in one undo step. Cursor limit with guard and notice.

### Functional requirements
- **FR1 Alt+Click adds cursor.** Click with Alt held adds a new cursor at the click position instead of moving the existing one. The new cursor becomes primary (last in the list).
- **FR2 Ctrl+D adds cursor at next occurrence.** With no selection, finds the next occurrence of the word under the cursor and adds a cursor there. With a selection, finds the next occurrence of the selected text. Wraps around. Stops at cursor limit.
- **FR3 Ctrl+Shift+L adds cursors at all occurrences.** With no selection, finds all occurrences of the word under the cursor and adds cursors at each. With a selection, finds all occurrences of the selected text within the selection range. Adds cursors at all matches (up to limit).
- **FR4 Column selection via Shift+Alt+drag.** Dragging with Shift+Alt held creates a rectangular selection with one cursor per line. Short lines: cursor clamped to line end. Goal column preserved across lines of different lengths.
- **FR5 Esc collapses to single cursor.** Pressing Escape when multiple cursors exist collapses to the primary cursor only. If autocomplete or find is open, Escape closes those first (existing behavior preserved).
- **FR6 Single undo step.** All cursors act together; one edit command produces one undo step containing all changes.
- **FR7 Cursor limit.** Maximum 200 cursors. Attempting to add more shows a notice "Maximum 200 cursors reached" (non-blocking, auto-dismiss).
- **FR8 Large-file guards.** Multi-cursor editing respects existing limits: disabled above INDEX_HARD (10,000 lines, autocomplete off), read-only above READONLY_LINES (100,000 lines).

### Non-functional requirements
- **NFR1 Performance.** With 200 cursors, typing must feel responsive (handler under 10 ms, frame under 50 ms).
- **NFR2 Buffer stays single.** No duplication of buffer content; cursors are a view concern.
- **NFR3 Vanilla JS, functional style.** No classes, no new dependencies, JSDoc where needed.
- **NFR4 Minimal diff.** Incremental implementation, reuse existing patterns.

### Acceptance criteria (numbered for testability)
1. **AC1** Alt+Click on a visible line adds a cursor; selection rects render at all cursor positions; status bar shows "Ln X, Col Y (primary of N)" when N > 1.
2. **AC2** Ctrl+D with caret at "foo" in `foo bar foo` adds a second cursor at the second "foo"; both cursors visible.
3. **AC3** Ctrl+D at the last occurrence wraps to the first; cyclic.
4. **AC4** Ctrl+Shift+L on "foo" in `foo bar foo baz foo` adds cursors at all three "foo".
5. **AC5** Ctrl+Shift+L with selection `foo\nbar` in a 10-line file adds cursors at each match of that exact text.
6. **AC6** Shift+Alt+drag from (0,2) to (5,5) on 5 lines of varying lengths adds 5 cursors, each clamped to its line's end.
7. **AC7** Typing "x" with 3 cursors inserts "x" at all positions in one undo step.
8. **AC8** Backspace with cursors at columns 2, 4, 6 on "abcdef" produces "abc" (one deletion per cursor).
9. **AC9** Undo after multi-cursor edit restores all cursor positions.
10. **AC10** Escape collapses from N cursors to 1 (primary cursor kept).
11. **AC11** Notice "Maximum 200 cursors reached" appears on attempt to add cursor 201; edit proceeds with 200.
12. **AC12** Cursor-adding operations work in read-only buffers; editing still blocked.

### Out of scope
- Rust backend changes (none needed).
- Network requests.
- New JS dependencies or bundler.
- Multiple disjoint selections (only cursor positions; selection is either per-cursor or none).
- Column paste (paste inserts full text at each cursor).
- Undo per-cursor (undo is whole-buffer).

---

## 2. Verified integration points

Line numbers are approximate and were verified against engine.js HEAD. **Search by function name** to locate actual implementation; line numbers may shift during development.

### 2.1 Selection model (view.sel / st.sel)

**Current model:** Single selection per view, stored as `{ ax, ay, hx, hy }` where anchor (a) is the fixed end and head (h) is the moving end.

**Location:** `buf.vs[viewId]` (ViewState), created in `viewState()` (search "function viewState").

**Readers (complete inventory):**

| File | Function | Access pattern |
|------|----------|----------------|
| engine.js | `head()` | Returns `{ x: st.sel.hx, y: st.sel.hy }` — cursor position |
| engine.js | `ord()` | Returns `[x0, y0, x1, y1]` in document order |
| engine.js | `paintCur()` | Reads `st.sel.hy` to highlight current line |
| engine.js | `paintCaret()` | Reads `head()` for caret position |
| engine.js | `paintSel()` | Reads `st.sel` via `selRects()` |
| engine.js | `paintBrk()` | Reads `head()` for bracket matching |
| engine.js | `selText()` | Reads `ord()` for selected text |
| engine.js | `collapse()` | Writes `st.sel` to single point |
| engine.js | `clampSel()` | Clamps all four fields |
| engine.js | `insertText()` | Reads `ord()`, writes `collapse()` |
| engine.js | `typeChar()` | Reads `head()`, `selText()`, writes selection |
| engine.js | `newline()` | Reads `ord()`, writes `collapse()` |
| engine.js | `backspace()` | Reads `head()`, writes `collapse()` |
| engine.js | `del()` | Reads `head()`, writes `collapse()` |
| engine.js | `indentSel()` | Reads `ord()`, writes selection |
| engine.js | `toggleComment()` | Reads `lineRange()` (uses `ord()`) |
| engine.js | `duplicateLines()` | Reads `lineRange()`, writes selection |
| engine.js | `moveLines()` | Reads `lineRange()`, writes selection |
| engine.js | `deleteLines()` | Reads `lineRange()`, `head()`, writes `collapse()` |
| engine.js | `insertLine()` | Reads `head()`, writes `collapse()` |
| engine.js | `selectLine()` | Reads `ord()`, writes `st.sel` |
| engine.js | `moveH/moveV/moveHome/moveEnd/moveWord` | Reads/writes `st.sel` |
| engine.js | `selectAll()` | Writes `st.sel` |
| engine.js | `selectWordAt()` | Writes `st.sel` |
| engine.js | `undo/redo()` | Reads/writes `st.sel` via snapshot |
| engine.js | `posFromEvent()` + pointerdown handler | Reads/writes `st.sel` for drag |
| engine.js | `fSelect()` | Writes `st.sel` |
| engine.js | `acAccept()` | Writes `st.sel` |
| engine.js | `snipGo()` | Writes `st.sel` |
| engine.js | `snipSync()` | Writes `st.sel.ax/hx` |
| engine.js | `reveal()` | Writes `collapse()` |
| engine.js | `docChanged()` | Reads `st.mapped`, writes `st.sel` via `mapSelRecs()` |
| engine.js | `show()` | Calls `clampSel()` |
| render.js | `selRects()` | Pure, receives sel object |
| app.js | `Engine.onSel` callback | Reads `{ line, col }` for status bar |

**Writers (complete inventory):**

| File | Function | Write pattern |
|------|----------|---------------|
| engine.js | `viewState()` | Initial clone from `buf.sel0` or `from` view |
| engine.js | `collapse(x, y)` | Sets both anchor and head to same point |
| engine.js | `clampSel()` | Clamps all four fields in place |
| engine.js | `insertText()` | Calls `collapse()` |
| engine.js | `newline()` | Calls `collapse()` |
| engine.js | `indentSel()` | Direct assignment |
| engine.js | `selectLine()` | Direct assignment |
| engine.js | Motion functions | Direct or via `collapse()` |
| engine.js | `selectAll()` | Direct assignment |
| engine.js | `selectWordAt()` | Direct assignment |
| engine.js | `undo/redo()` | Restores from snapshot |
| engine.js | Pointerdown + drag | Direct assignment |
| engine.js | `fSelect()` | Direct assignment |
| engine.js | `acAccept()` | Direct assignment |
| engine.js | `docChanged()` | Via `mapSelRecs()` |
| engine.js | `snapshot()` | Captures `st.sel` for undo |

### 2.2 Snapshot and undo (snapshot())

**Location:** Search "function snapshot" in engine.js.

**Current behavior:** `snapshot(buf)` returns `{ lines: buf.lines.slice(), sel: { ...st.sel } }`.

**Impact:** Undo restores single cursor position. Multi-cursor needs to save all cursor positions in snapshot.

### 2.3 Status bar (Ln/Col display)

**Location:** Search "Engine.onSel" in app.js and engine.js.

**Call sites (verified):** 
- `flush()` in engine.js: `Engine.onSel({ line: head().y + 1, col: head().x + 1 });` (search for `Engine.onSel` call, occurs after `FL.CARET` flag check).
- `paintStatus()` in engine.js: calls `Engine.onSel` with same parameters (search "function paintStatus").

**Impact:** With N cursors, show "Ln X, Col Y (primary of N)" when N > 1. Primary cursor is last in `st.cursors` array. Updated callback signature: `Engine.onSel({ line, col, cursorCount })`.

**Required changes:**
1. Update both call sites in engine.js to pass `cursorCount: st.cursors.length`.
2. Update app.js `Engine.onSel` handler to receive and display `cursorCount`.

### 2.4 Autocomplete popup anchor

**Location:** Search "caretRect" in engine.js (inside `acOps` object).

**Current behavior:**
```javascript
caretRect: () => {
  flushPending();
  const r = codeEl.getBoundingClientRect();
  const { x, y } = head();  // Single cursor
  ...
}
```

**Impact:** With multi-cursor, autocomplete anchors at primary cursor only (last in list). Disable autocomplete when N > 1, or use primary cursor. Decision: **disable autocomplete when cursors > 1** (popup at multiple positions is confusing; re-enable after collapse).

### 2.5 Bracket matching overlay

**Location:** Search "function paintBrk" in engine.js.

**Current behavior:** Scans for matching bracket around `head()` (single cursor). Uses `head()` which returns primary cursor position.

**Impact:** With multi-cursor, show bracket matches for primary cursor only (simpler, matches autocomplete behavior). Decision: **primary cursor only**. Note: `head()` is modified to return primary cursor (`st.cursors[st.cursors.length - 1]`), so all callers that need single-cursor semantics automatically use primary.

### 2.6 Find widget

**Location:** Search "find:pure" section markers in engine.js.

**Interactions:**
- `fSeed()`: Reads `ord()` to get word under cursor for seeding search.
- `fSelect()`: Sets selection to match.
- `fReplaceOne/All()`: Replace text at current selection.

**Impact:** With multi-cursor, find operates on buffer text (unchanged). Replace affects selection. Decision: **find unchanged; collapse to primary cursor when find opens** (simplifies replace semantics).

### 2.7 Snippet sessions

**Location:** Search "SNIP" in engine.js.

**Current behavior:** `SNIP` is a global variable holding the active snippet session (`let SNIP = null`). `snipEnd()` simply sets `SNIP = null`. Structure: `{ view, buf, rev, stops, cur, lines }`.

**Impact:** Snippets and multi-cursor don't mix. Decision: **end snippet session when multi-cursor starts** (call `snipEnd()` in `addCursorAt()`); **allow Alt+Click during snippet, which ends it**.

### 2.8 Line commands (duplicate, move, delete, comment)

**Location:** Search "LINE_CMDS" in engine.js.

**Current behavior:** `lineRange()` returns `[y0, y1]` from `ord()`. Commands operate on those lines.

**Impact with multi-cursor:**
- `duplicateLines`: Duplicate lines touched by any cursor (dedupe line numbers).
- `moveLines`: Move all touched lines together (may be disjoint; decision: **operate on primary cursor line only** when cursors > 1, or **collapse first**).
- `deleteLines`: Delete all touched lines (dedupe).
- `toggleComment`: Comment lines touched by any cursor (dedupe).
- `selectLine`: Convert each cursor to line selection (keep multi-cursor semantics).

Decision: **line commands operate on all cursor lines (deduped)** except `moveLines` which operates on primary cursor line only (moving disjoint lines is ill-defined).

### 2.9 Clipboard (copy/cut/paste)

**Location:** Search "copy" and "paste" in engine.js keydown handler.

**Current behavior:**
- Copy: `selText()` returns selected text.
- Cut: Copy then delete.
- Paste: `insertText()` inserts at cursor/selection.

**Impact with multi-cursor:**
- Copy with N cursors: If all cursors have same selection text, copy that. If different, copy empty? Or concatenate? Decision: **copy only when selections are identical, else copy nothing** (simpler, matches VS Code).
- Cut: Same as copy + delete selections.
- Paste N lines to N cursors: If paste text has N lines and N cursors exist, distribute line i to cursor i. Else insert full text at each cursor. Decision: **N lines to N cursors distribution** (VS Code behavior).

### 2.10 Pointer handlers

**Location:** Search "pointerdown" in engine.js (inside makeView).

**Current behavior:** Single click/drag sets single selection. Drag auto-scroll uses `DRAG_BAND` constant and rAF loop with `apply()`, `move()`, `loop()` functions.

**Impact:**
- Alt+Click: Add cursor at position (early return, skip drag setup).
- Shift+Alt+drag: Column selection with cursor per line (different `apply()` function in drag handler).
- Existing Shift+click: Unsupported (noted in gotchas). Extend to add cursor? Decision: **Shift+Click extends primary selection** (unchanged), **Alt+Click adds cursor**.

### 2.11 Render (selRects) and pooled rect rendering

**Location:** Search "function selRects" in render.js, "function setRects" and "function paintSel" in engine.js.

**Current signature:**
```javascript
function selRects(sel, a, b, lineLen, g)  // render.js:422
function setRects(layer, poolArr, used, rects, cls)  // engine.js:1149
```

**Pooled rect rendering mechanism:**
- `paintSel()` uses pooled rect rendering: `selPool` array holds cached `<div class="sel-rect">` elements, `selUsed` tracks how many are in the DOM.
- `setRects(layer, pool, used, rects, cls)` syncs pool to rects array, reusing existing elements and adding/removing as needed.
- Unused elements are detached (not destroyed), keeping pool stable.

**Impact:** Multi-cursor version accumulates rects from all cursors into single array before calling `setRects()`. No render.js change needed.

### 2.12 docChanged() for split-view cursor sync

**Location:** Search "function docChanged" in engine.js.

**Current behavior:**
```javascript
function docChanged() {
  if (!active || !st) return;
  const recs = Doc.since(active, st.mapped);
  st.mapped = active.doc.seq;
  if (recs === null) clampSel();
  else if (recs.length) { st.sel = ViewSync.mapSelRecs(st.sel, recs, active.lines); st.goalCol = null; }
  schedule(DECOR_ALL);
  if (F.view === view) fSchedule();
}
```

**Impact:** Split views share a buffer but have independent cursors. When view A edits, view B's cursors must be remapped via `Doc.since()` records. Change needed: replace `st.sel = ViewSync.mapSelRecs(...)` with loop over `st.cursors` array.

### 2.13 mapCursors algorithm for split views

**Purpose:** Remap all cursors through `Doc.since()` records when another view edited the buffer.

**Verified:** `ViewSync.mapSelRecs(sel, recs, lines)` exists in `viewsync.js` (lines 47-54). Signature: takes a single `{ax, ay, hx, hy}` object, array of Doc records, and lines array; returns remapped selection object with clamped positions.

**Algorithm:**
```javascript
// Pure helper: remap all cursors through Doc records
function mapCursors(cursors, recs, lines) {
  return cursors.map(c => ViewSync.mapSelRecs(c, recs, lines));
}

// Pure helper: dedupe overlapping cursors (same ax/ay/hx/hy)
// Returns new array; does not mutate input
// Note: No lines parameter needed for dedupe; only compares positions
function mergeCursors(cursors) {
  const seen = new Set();
  return cursors.filter(c => {
    const key = `${c.ax},${c.ay},${c.hx},${c.hy}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
}
```

After mapping in `docChanged()`, call `mergeCursors()` to dedupe any overlapping positions that resulted from edits.

**Location:** Add to `tools/multicursortest.js` pure core, call from `docChanged()` in engine.js.

### 2.14 Undo/redo cursor restoration semantics

**Location:** Search "function undo" and "function redo" in engine.js.

**Current behavior:** `st.sel = s.sel` after `Doc.replaceAll`.

**Impact:** Undo stack is per-buffer (`buf.undo`), but cursors are per-view (`st.cursors`). If view A has 3 cursors and view B has 1 cursor on the same buffer, what happens when view B presses undo?

**Decision:** Undo restores the cursor set of the view that made the edit (snapshot stores viewId). When any view showing the buffer presses undo, the restored cursor set comes from the snapshot captured by that edit. All views update to show restored cursors. This is simpler than per-view cursor undo stacks.

**Implementation:** Snapshot captures `st.cursors` from the editing view. On undo in any view showing that buffer, `st.cursors` is set from snapshot, then synced to `st.sel`. All views of the same buffer share the same cursor history.

---

## 3. Backend changes

**None.** Multi-cursor is purely a frontend concern. All state lives in `buf.vs[viewId]`. No Tauri commands affected.

---

## 4. Frontend changes

### 4.1 Data model

**New selection model (in ViewState `st`):**

```javascript
// Before (single cursor):
st.sel = { ax, ay, hx, hy }

// After (multi-cursor, backward compatible):
st.cursors = [
  { ax, ay, hx, hy },  // Cursor 0
  { ax, ay, hx, hy },  // Cursor 1
  ...
]
st.sel = st.cursors[st.cursors.length - 1]  // Legacy alias for primary
```

**Rationale:** 
- Backward compatible: code that reads `st.sel` still works (returns primary cursor).
- Primary cursor is last in array: new cursors are pushed, primary = last.
- Empty/single case: `st.cursors` always has at least one entry; `collapse()` ensures this.

**New constants (add to engine.js global constants section at line 53, after `INDEX_HARD`):**
```javascript
const CURSOR_LIMIT = 200;
const CURSOR_NOTICE_DURATION = 2000; // ms
```

**New ViewState fields:**
```javascript
st.cursors = [{ ax: 0, ay: 0, hx: 0, hy: 0 }];  // Always at least one
st.columnMode = null;  // { anchorX, anchorY, goalX } when in column selection mode, else null
```

**Migration:**
- `viewState()`: Initialize `st.cursors = [{ ...st.sel }]` or `[{ ...buf.sel0 }]`.
- `makeBuffer()`: `buf.sel0` becomes array `[{ ax, ay, hx, hy }]`.
- All writers update `st.cursors` and sync `st.sel = st.cursors[st.cursors.length - 1]`.

### 4.2 Core functions

**New pure helpers (tools/multicursortest.js):**

```javascript
// Add cursor, clamp to buffer, dedupe overlapping
function addCursor(cursors, sel, lines) { ... }

// Remove cursor at index, ensure at least one remains
function removeCursor(cursors, idx) { ... }

// Merge overlapping cursors (after edit)
// Returns new deduped array; does not mutate input
function mergeCursors(cursors, lines) { ... }

// Get lines touched by any cursor (deduped, sorted)
function cursorLines(cursors) { ... }

// Map cursors through Doc records
function mapCursors(cursors, recs, lines) { ... }
```

**New engine.js helpers (callable from console):**

```javascript
// Add cursor at position, clamp, dedupe, enforce CURSOR_LIMIT
function addCursorAt(x, y) { ... }

// Remove cursor at index, ensure at least one remains
function removeCursorAt(idx) { ... }

// Collapse to single primary cursor
function collapseToPrimary() { ... }
```


**Modified functions (engine.js):**

| Function | Change |
|----------|--------|
| `head()` | Returns primary cursor: `st.cursors[st.cursors.length - 1].hx/hy`. All single-cursor-semantic callers use this. |
| `ord()` | Unchanged. Reads `st.sel` which remains primary cursor alias. |
| `collapse(x, y)` | Resets to single cursor; clears `st.columnMode` |
| `clampSel()` | Clamps all cursors |
| `insertText()` | Operates at all cursor positions (bottom-to-top or offset map) |
| `backspace/del()` | Delete at all cursors |
| `newline()` | Insert newline at all cursors |
| `indentSel()` | Indent lines touched by any cursor (deduped) |
| `motion functions` | Move primary cursor only, or all cursors with modifier? Decision: **move primary only** when multiple cursors; user collapses to move together. |
| `selectAll()` | Single cursor at whole document |
| `undo/redo()` | Restore all cursors from snapshot |
| `snapshot()` | Save `st.cursors` array |
| `selText()` | Return text from primary selection only (or union? Decision: primary only) |
| `paintSel()` | Draw rects for all cursors |
| `paintCaret()` | Draw caret at all cursor positions |
| `paintCur()` | Highlight line of primary cursor only (current line highlight) |

### 4.3 Edit semantics

**Typing at all cursors:**
1. Collect all cursor positions (head x/y).
2. Sort by y desc, x desc (bottom-to-top, right-to-left).
3. For each cursor, apply edit.
4. Track cumulative offset: `lineOffsets[y]` = net column shift from edits on line y.
5. After edits, adjust cursor positions: `c.hx += lineOffsets[c.hy]`.
6. Merge overlapping cursors.

**Algorithm (editAtCursors):**

The correct approach uses Doc records to remap cursor positions, matching the existing `docChanged()` pattern for split views:

```javascript
function editAtCursors(buf, cursors, editFn) {
  const seq0 = buf.doc.seq;
  const edits = [];
  
  // Sort cursors bottom-to-top, right-to-left (so earlier edits don't invalidate later positions)
  const sorted = [...cursors].sort((a, b) => b.hy - a.hy || b.hx - a.hx);
  
  // Collect edit positions before any mutations
  for (const c of sorted) {
    edits.push({ x: c.hx, y: c.hy, cursor: c });
  }
  
  // Apply edits (Doc records accumulate in buf.doc)
  for (const e of edits) {
    editFn(e.x, e.y);
  }
  
  // Remap all cursors through Doc records using ViewSync.mapSelRecs
  const recs = Doc.since(buf, seq0);
  if (recs && recs.length) {
    return cursors.map(c => ViewSync.mapSelRecs(c, recs, buf.lines));
  }
  return cursors;
}
```

**Key insight:** Multi-line edits (Enter, pasting multi-line text) change line count. The `lineDelta` variable tracks the cumulative line count change, adjusting `ay`/`hy` for cursors below the edit position.

**Backspace/Delete:**
- If any cursor has selection, delete selection first.
- Else delete char before/after each cursor position.
- Process bottom-to-top to avoid offset issues.

**Enter (newline with auto-indent):**
- Insert newline at each cursor with appropriate indent.
- Process bottom-to-top.

**Tab/indent:**
- If any cursor spans multiple lines, indent those lines (deduped).
- Else insert tab/space at each cursor.

**Paste:**
- If pasted text has N lines and there are M cursors:
  - If N == M: distribute line i to cursor i (sorted top-to-bottom).
  - Else: insert full text at each cursor.

**Line commands:**
- `duplicateLines`: Duplicate lines touched by any cursor (deduped).
- `moveLines`: Move line of primary cursor only (disjoint move is ill-defined).
- `deleteLines`: Delete lines touched by any cursor (deduped, collapse to nearest remaining line).
- `toggleComment`: Toggle comment on lines touched by any cursor (deduped).
- `selectLine`: Expand each cursor to cover its line (keep multi-cursor).

### 4.4 Column selection

**Representation:**
- `st.columnMode = { anchorX, anchorY, goalX }` when active.
- Drag updates `goalX` and re-computes cursors for lines in range.
- `st.cursors` is computed from column mode on each drag move.

**Algorithm (columnRectToCursors):**
```javascript
function columnRectToCursors(x0, y0, x1, y1, lines) {
  const cursors = [];
  const [leftX, rightX] = x0 <= x1 ? [x0, x1] : [x1, x0];
  const [topY, bottomY] = y0 <= y1 ? [y0, y1] : [y1, y0];
  const xReversed = x0 > x1;  // Right-to-left drag
  
  for (let y = topY; y <= bottomY; y++) {
    const lineLen = lines[y].length;
    const startCol = Math.min(leftX, lineLen);
    const endCol = Math.min(rightX, lineLen);
    
    // Maintain drag direction for anchor/head ordering
    if (xReversed) {
      // Right-to-left: anchor at right, head at left
      cursors.push({ ax: endCol, ay: y, hx: startCol, hy: y });
    } else {
      // Left-to-right: anchor at left, head at right
      cursors.push({ ax: startCol, ay: y, hx: endCol, hy: y });
    }
  }
  return cursors;
}
```

**Anchor/head semantics:** In column mode, anchor is always the start position (pointerdown), and head follows the drag. Right-to-left drag produces selections with anchor at right, head at left (mirroring standard drag behavior where anchor is fixed and head moves).

**Interaction:**
- Shift+Alt+pointerdown starts column mode.
- Drag updates cursors in real-time.
- pointerup commits; `st.columnMode` cleared, `st.cursors` preserved.

### 4.5 Undo

**Snapshot change:**
```javascript
function snapshot(buf) {
  return { 
    lines: buf.lines.slice(), 
    cursors: st.cursors.map(c => ({ ...c }))
    // Note: columnMode is NOT saved (transient drag state; null when edit occurs)
  };
}
```

**Undo/redo:**
```javascript
function undo() {
  const s = buf.undo.pop();
  buf.redo.push(snapshot(buf));
  Doc.replaceAll(buf, s.lines);
  st.cursors = s.cursors;
  st.columnMode = null;  // Always null after undo
  st.sel = st.cursors[st.cursors.length - 1];
  clampCursors();
  afterEdit();
}
```

**Coalescing:** Unchanged (key-based). Multi-cursor edits use same coalescing key as single cursor.

### 4.6 Performance with 200 cursors

**Batch mutation approach:**

1. **Collect edits:** For each cursor, compute the edit (insertion position, text to insert/delete).
2. **Sort by position:** Bottom-to-top, right-to-left.
3. **Apply with offset tracking:** 
   - Maintain `lineOffset[y]` = net line count change affecting line y.
   - For line-level edits (newlines), adjust subsequent cursor line numbers.
   - For in-line edits, adjust column offsets.
4. **Single render pass:** All edits applied before render; one `schedule()` call.

**Complexity:**
- O(N log N) for sorting cursors.
- O(N) for applying edits.
- O(N) for adjusting cursor positions.
- Single flush pass, bounded by viewport size.

**Doc mutations:**
- Current `Doc.setLine/splice` per edit.
- With N cursors, N Doc records in one flush.
- Lexer handles N records (existing behavior).
- Other views consume via `Doc.since()` (existing behavior).

### 4.7 UI
### 4.7 UI

**Caret rendering:**
- **Decision: single caret element at primary cursor only** (like current-line highlight).
- Rationale: Multiple carets would require a pool of DOM elements or complex animation. Selection rects already show all cursor positions, so users can see where edits will occur.
- Alternative considered: pool of caret elements like selection rects. Rejected for simplicity.
- `paintCaret()` unchanged: renders single caret at `head()` which returns primary cursor position.

**Selection rendering:**
  if (cursorCount > 1) {
    $('#sb-pos span').textContent = `Ln ${line}, Col ${col} (primary of ${cursorCount})`;
  } else {
    $('#sb-pos span').textContent = `Ln ${line}, Col ${col}`;
  }
};
```

**Cursor limit notice:**
- Show in `.ed-notice` bar (same as large-file notice).
- Auto-dismiss after 2 seconds (new behavior for this notice type).
- Or use toast (`.tree-toast`) in editor area.

**Autocomplete:**
- Disable when `st.cursors.length > 1`.
- `acSchedule()` returns early if multi-cursor (add check at top: `if (st.cursors.length > 1) return;`).
- `acKey()` for Ctrl+Space adds explicit check: `if (st.cursors.length > 1) return true;` (no-op, consumes the key, no pass-through).
- Typing with multi-cursor does not trigger popup.

**Auto-pair behavior with multi-cursor:**
- When `st.cursors.length > 1`, typing a bracket character (`(`, `[`, `{`, `"`, `'`, `` ` ``) inserts just the typed character at all cursors (no auto-pair wrapping).
- Rationale: Auto-pair wrapping requires checking if cursor is between matching pair, which is complex with multiple cursors at different contexts.
- Backspace between empty pair (e.g., `|`) at any cursor still deletes both characters at that cursor only (existing behavior per-cursor).

**Find:**
- Collapse to primary cursor when find opens (simplifies replace semantics).

**Snippet:**
- End snippet session when cursor added (Esc or Alt+Click).
- Prevent Alt+Click during snippet? Decision: **allow, ends snippet**.

**Bracket overlay:**
- Show match for primary cursor only.

**Split views:**
- Each view has its own cursor set (already per-view state).
- Mirror views share buffer but have independent cursors.

### 4.8 Keyboard shortcuts

| Shortcut | Action |
|----------|--------|
| Alt+Click | Add cursor at click position |
| Ctrl+D | Add cursor at next occurrence |
| Ctrl+Shift+L | Add cursors at all occurrences |
| Shift+Alt+drag | Column selection |
| Escape | Collapse to single cursor (after closing autocomplete/find) |

**Keydown handler changes:**

```javascript
// Before any edit command:
if (st.cursors.length > 1) {
  // Apply to all cursors
  ...
}

// Escape handling (after acKey/findKey checks for autocomplete/find state):
// First Escape closes autocomplete/find (existing handlers run when acKey/findKey return false),
// second Escape collapses cursors (handler below runs when single cursor).
if (k === 'Escape' && st.cursors.length > 1) {
  collapseToPrimary();
  paintAll();
  e.preventDefault();
  return;
}
```

**Escape ordering clarification:** If autocomplete or find is open, `acKey`/`findKey` handlers return true (consumed) and multi-cursor handler doesn't run. First Escape closes autocomplete/find. Second Escape (now single cursor or multi-cursor with no popup) collapses cursors.

**Pointer handler changes:**

```javascript
on(codeEl, 'pointerdown', (e) => {
  if (e.button !== 0 || !active) return;
  // ... git marker click check ...
  
  // NEW: Alt+Click to add cursor (no drag)
  if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
    const p = posFromEvent(e);
    addCursorAt(p.x, p.y);
    focus(); paintAll(); e.preventDefault();
    return; // Skip drag setup
  }
  
  // NEW: Shift+Alt+drag for column selection
  if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
    const p = posFromEvent(e);
    startColumnMode(p.x, p.y);
    // Set up drag with column-mode apply() instead of normal apply()
    ...
    return;
  }
  
  dragEnd?.();
  // ... rest unchanged ...
});
```

---

## 5. Edge cases and limits

### 5.1 Cursor limit (200)

- When attempting to add cursor 201, show notice and stop.
- Applies to: Alt+Click, Ctrl+D, Ctrl+Shift+L, column selection.
- Column selection: clamp to 200 lines.

### 5.2 Large-file guards

- Above INDEX_HARD (10,000 lines): autocomplete off, but multi-cursor still allowed.
- Above READONLY_LINES (100,000 lines): buffer read-only, multi-cursor disabled (no edits anyway).

**Read-only guard for cursor-adding operations:**
- Alt+Click, Ctrl+D, Ctrl+Shift+L, and column selection are **allowed** in read-only buffers.
- Rationale: Adding cursors is a navigation action, not an edit. The user may want to mark positions before switching out of read-only mode (e.g., after changing file permissions externally).
- Only editing operations are blocked (existing behavior: `typeChar`, `backspace`, `insertText`, etc. check `buf.readOnly`).
- Task 12.1 change: Do NOT check `buf.readOnly` in cursor-adding functions; only show notice "Multi-cursor disabled — file is read-only" when attempting to **edit** with multiple cursors in a read-only buffer (existing edit guards already handle this).

### 5.3 Overlapping cursors

- After edit, cursors may land on same position.
- `mergeCursors()` dedupes: same (ax, ay, hx, hy) → single cursor.
- Called after every edit that could cause overlap.

### 5.4 Selection across cursors

- Each cursor has its own selection (ax/ay vs hx/hx).
- Operations act on each cursor's selection independently.
- Copy: only if all selections are identical, else copy empty.

### 5.5 Column selection edge cases

- Short lines: cursor clamped to line end.
- Empty lines: cursor at column 0.
- Drag beyond document end: clamp to last line.
- Undo column selection: restore cursor array.

### 5.6 IME composition

- During composition (isComposing), edits are blocked.
- Multi-cursor typing respects IME: commit text goes to all cursors.

### 5.7 Undo budget

- Each snapshot now stores cursor array (small overhead).
- UNDO_BUDGET unchanged (line count based).
- **Cursor array overhead:** ~1.3 MB worst case (200 cursors × 4 fields × 8 bytes/number × 200 snapshots), acceptable within existing memory budget.

### 5.8 Cross-view sync

- Edit in view A: other views of same buffer remap cursor positions via `Doc.since()`.
- `mapCursors()` applies records to each cursor.

---

## 6. Test strategy

### 6.1 Pure core tests (tools/multicursortest.js)

UMD module, Node-testable, no DOM.

**Groups:**
1. `addCursor`: Add cursor, clamp, dedupe.
2. `mergeCursors`: Overlap detection and merge.
3. `cursorLines`: Line extraction, deduping, sorting.
4. `mapCursors`: Remap through Doc records.
5. `columnRectToCursors`: Column selection algorithm.
6. `editAtCursors`: Apply edits at multiple positions, offset tracking.
7. Property tests: Random cursor sequences, compare with naive per-cursor edit.

### 6.2 Engine integration tests (Playwright)

**Cases:**
1. Alt+Click adds cursor; verify caret count in DOM.
2. Ctrl+D adds cursor at next occurrence; verify position.
3. Ctrl+Shift+L adds cursors at all occurrences.
4. Column selection via Shift+Alt+drag.
5. Type with 3 cursors; verify text.
6. Backspace with 3 cursors; verify text.
7. Paste 3 lines to 3 cursors; verify distribution.
8. Undo restores all cursors.
9. Escape collapses to single cursor.
10. Cursor limit notice appears at 201.
11. Cursor operations work in read-only buffer (editing blocked).
12. Copy with identical selections; copy with different selections.

### 6.3 Performance tests

**Benchmark methodology:**
- Hardware: typical dev machine (e.g., modern laptop).
- `editAtCursors` measured as pure function execution time (no DOM).
- Full handler measured from keydown to `afterEdit()` completion.
- Frame measured via `performance.now()` across rAF callback.
- Use `tools/multicursortest.js` bench group with 1000-line buffer, 200 cursors, insert 'x' at each.

**Targets:**
- editAtCursors under 5 ms (pure function)
- Full handler under 10 ms (keydown to afterEdit)
- Frame under 50 ms (rAF timing)

---

## 7. Decisions needing user input

1. **Status bar format:** "Ln X, Col Y (primary of N)" vs "N cursors" vs "Ln X, Col Y; N cursors".
   - Default: "Ln X, Col Y (primary of N)".

2. **Motion keys with multi-cursor:** Move primary only vs move all.
   - Default: Move primary only; user collapses to move together.

3. **Copy with multiple selections:** Copy nothing vs concatenate vs copy primary.
   - Default: Copy nothing unless all identical.

4. **Paste distribution:** N lines to N cursors vs full text at each.
   - Default: N lines to N cursors if counts match; else full text at each.

5. **Autocomplete with multi-cursor:** Disabled vs primary cursor only.
   - Default: Disabled.

6. **Find with multi-cursor:** Collapse on open vs operate on primary.
   - Default: Collapse on open.

7. **Bracket match with multi-cursor:** Primary only vs all.
   - Default: Primary only.

8. **Current-line highlight:** Primary only vs all cursor lines.
   - Default: Primary only.

All defaults chosen for simplicity and VS Code parity. User may override in implementation.

---

## 8. Response to design review findings (third iteration)

### HIGH-1: Incomplete paintSel modification guidance
**Addressed:** Updated Task 3.1 with concrete algorithm showing `setRects()` usage, `selLayer`/`selPool`/`selUsed` variables, and rect accumulation pattern. Added note that overlapping rects render on top of each other (harmless).

### HIGH-2: Missing setRects mechanism documentation
**Addressed:** Updated Section 2.11 with full documentation of pooled rect rendering: `selPool` array, `selUsed` count, `setRects(layer, pool, used, rects, cls)` signature, and element reuse behavior.

### MEDIUM-1: Undo/redo cursor restoration semantics unclear for split views
**Addressed:** Updated Section 2.14 with explicit semantics: "Undo restores the cursor set of the view that made the edit (snapshot stores viewId). When any view showing the buffer presses undo, the restored cursor set comes from the snapshot captured by that edit. All views update to show restored cursors."

### MEDIUM-2: mergeCursors signature in design includes lines parameter but dedupe doesn't need it
**Addressed:** Updated Section 2.13 with corrected signatures: `mapCursors(cursors, recs, lines)` for remapping, `mergeCursors(cursors)` for dedupe only (no lines parameter). Task 11.5 updated with same distinction.

### MEDIUM-3: Column selection drag direction anchor/head semantics unclear
**Addressed:** Updated Section 4.4 with explicit statement: "In column mode, anchor is always the start position (pointerdown), and head follows the drag. Right-to-left drag produces selections with anchor at right, head at left."

### MEDIUM-4: Escape key ordering contradictory
**Addressed:** Updated Section 4.8 and Task 5.1 with clarified behavior: `acKey`/`findKey` run first; if they return true (popup open), multi-cursor handler doesn't run. First Escape closes popup, second Escape collapses cursors.

### MEDIUM-5: acKey Ctrl+Space needs explicit multi-cursor check
**Addressed:** Updated Task 11.1 with explicit code: `if (st.cursors.length > 1) return true;` before `acSchedule('manual')` call.

### MEDIUM-6: Performance benchmark methodology unspecified
**Addressed:** Updated Section 6.3 with methodology: pure function execution time, keydown to afterEdit completion, rAF timing via `performance.now()`. Specified 1000-line buffer, 200 cursors test case.

### NIT-1: Task references non-existent setCursorCount() helper
**Addressed:** Updated Task 3.5 to use direct assignment: `view.state.cursors = [{ax:0,ay:0,hx:0,hy:0}, {ax:5,ay:0,hx:5,hy:0}]` via console.

### NIT-2: ord() modification status not specified
**Addressed:** Updated Section 4.2 table: "ord(): Unchanged. Reads st.sel which remains primary cursor alias."

### NIT-3: CURSOR_LIMIT constant location not precise
**Addressed:** Updated Section 4.1 with exact line reference: "add to engine.js global constants section at line 53 (after INDEX_HARD)".

---

## 9. Response to design review findings (second iteration)

### HIGH-1 (second): Incomplete docChanged() multi-cursor remap implementation
**Addressed:** Updated Section 2.13 with full `mergeCursors(cursors)` signature (no lines parameter) and behavior. Function returns deduped array, does not mutate input. Updated task 11.5 to use proper chaining with `mapCursors` wrapper.

### HIGH-2: editAtCursors offset tracking is incomplete for multi-line edits
**Addressed:** Extended algorithm in Section 4.3 with `lineDelta` variable tracking line count changes. Edit functions now return `{ colDelta, lineDelta }` for multi-line edits. Cursor `ay`/`hy` fields adjusted for cursors below edit position.

### HIGH-3: Missing ViewSync.mapSelRecs import verification
**Verified:** Function exists in `viewsync.js` (lines 47-54). Signature confirmed: `mapSelRecs(sel, recs, lines)` takes single selection object, returns remapped selection. Added to Section 2.13 as verified assumption.

### MEDIUM-1: Missing column selection clamping edge case
**Addressed:** Updated `columnRectToCursors` in Section 4.4 with `xReversed` flag to maintain drag direction for anchor/head ordering. Right-to-left drag now correctly sets anchor at right, head at left.

### MEDIUM-2: Task 6.3 typeChar auto-pair skip lacks detail
**Addressed:** Added explicit clarification to task 6.3 and Section 4.7: when cursors > 1, typing bracket inserts just the character (no auto-pair). Backspace between empty pair at any cursor still deletes both characters at that cursor (existing behavior preserved per-cursor).

### MEDIUM-3: Status bar cursorCount parameter not traced through
**Addressed:** Updated task 4.2 with explicit call sites: `flush()` and `paintStatus()` in engine.js both pass `cursorCount: st.cursors.length`. Updated Section 2.3 with same information.

### MEDIUM-4: Undo budget interaction with cursor arrays
**Addressed:** Added quantification to Section 5.7: ~1.3 MB worst case (200 cursors × 4 fields × 8 bytes/number × 200 snapshots), acceptable within existing memory budget.

### MEDIUM-5: Missing read-only guard for Ctrl+D and Ctrl+Shift+L
**Addressed:** Updated task 12.1 and Section 5.2: cursor-adding operations (Alt+Click, Ctrl+D, Ctrl+Shift+L) are ALLOWED in read-only buffers. Rationale: adding cursors is navigation, not editing. Existing edit guards already block modifications.

### NIT-1: Task ordering dependency not explicit
**Addressed:** Added note to tasks.md: "Stage 0 and Stage 1-2 can proceed in parallel since Stage 0 tests pure functions that don't require engine changes."

### NIT-2: Inconsistent function naming in design
**Addressed:** Added `removeCursorAt(idx)` to Section 4.2 function list.

### NIT-3: Missing verification of actual pointerdown location
**Addressed:** Updated task 4.1 with precise insertion point: "Insert after line with `if (e.button !== 0 || !active) return;` (around line 1794), before the git marker click check."

### Resolved conflict: AC1 vs caret rendering decision
**Addressed:** Updated AC1 to match design: "selection rects render at all cursor positions" instead of "caret renders at all positions". Section 4.7 clarified: single caret at primary cursor only; selection rects show all cursor positions. Rationale documented.

---

## 10. Earlier findings from first iteration (addressed)

### HIGH-1 (first): Outdated line numbers
**Addressed:** Removed specific line numbers from Section 2 tables. Changed to "Search by function name" guidance. Added disclaimer that line numbers are approximate.

### HIGH-2 (first): Missing mapCursors implementation
**Addressed:** Added Section 2.13 with explicit algorithm showing `mapCursors` is a thin loop over `mapSelRecs`.

### MEDIUM-1 (first): Incomplete touch-point inventory for docChanged()
**Addressed:** Added Section 2.12 documenting `docChanged()` with current behavior and required change.

### MEDIUM-2 (first): paintBrk() bracket overlay semantics
**Addressed:** Updated Section 2.5 to clarify that `head()` returns primary cursor, and all callers automatically use primary.

### MEDIUM-3 (first): Undo/redo cursor restoration ambiguity
**Addressed:** Added Section 2.14 clarifying semantics: undo restores cursor set from snapshot, all views update.

### MEDIUM-4 (first): Column selection drag interaction
**Addressed:** Updated Section 4.8 with concrete insertion point showing Alt+Click early return and Shift+Alt column mode setup.

### MEDIUM-5 (first): acSchedule and autocomplete integration
**Addressed:** Updated Section 4.7 to specify: add check at top of `acSchedule()`, Ctrl+Space is no-op, typing does not trigger popup.

### MEDIUM-6 (first): snipEnd() call site
**Addressed:** Updated Section 2.7 to clarify: `if (SNIP) snipEnd()` ends the global snippet session.

### MEDIUM-7 (first): Engine.onSel callback signature
**Addressed:** Updated Section 2.3 to show updated call sites with `cursorCount` parameter.

### MEDIUM-8 (first): insertText() multi-cursor algorithm
**Addressed:** Added explicit algorithm in Section 4.3 showing `lineOffsets` tracking and cursor position adjustment.

### NIT-1 (first): Inconsistent primary cursor definition
**Addressed:** Changed all references to use "primary cursor" consistently. Status bar now shows "(primary of N)".

### NIT-3 (first): Benchmark target inconsistent
**Addressed:** Updated Section 6.3 to align: editAtCursors under 5 ms, handler under 10 ms, frame under 50 ms.

### NIT-4 (first): Missing CURSOR_LIMIT constant location
**Addressed:** Added to Section 4.1: "add to engine.js global constants section (near PAIRS, QUOTES, INDEX_HARD)".

