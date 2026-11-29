// Pure-logic tests for multi-cursor core functions. Run: node tools/multicursortest.js
'use strict';
const assert = require('assert');

/* ==========================================================================
   MultiCursorCore: pure helpers for multi-cursor editing. UMD: module.exports
   in Node (this test), window.MultiCursorCore in the app (engine.js).
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MultiCursorCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CURSOR_LIMIT = 200;

  // Add cursor, clamp to buffer, dedupe overlapping. Returns new array.
  // cursors: array of {ax, ay, hx, hy}, sel: new cursor, lines: buffer lines
  function addCursor(cursors, sel, lines) {
    if (cursors.length >= CURSOR_LIMIT) return cursors;
    const clamped = clampSelObj({ ...sel }, lines);
    // Check for duplicate (same ax, ay, hx, hy)
    const key = `${clamped.ax},${clamped.ay},${clamped.hx},${clamped.hy}`;
    for (const c of cursors) {
      if (`${c.ax},${c.ay},${c.hx},${c.hy}` === key) return cursors;
    }
    return [...cursors, clamped];
  }

  // Clamp a single selection object to buffer bounds
  function clampSelObj(s, lines) {
    const last = lines.length - 1;
    s.ay = Math.min(Math.max(0, s.ay), last);
    s.hy = Math.min(Math.max(0, s.hy), last);
    s.ax = Math.min(Math.max(0, s.ax), lines[s.ay].length);
    s.hx = Math.min(Math.max(0, s.hx), lines[s.hy].length);
    return s;
  }

  // Merge overlapping cursors (same ax/ay/hx/hy). Returns new deduped array.
  function mergeCursors(cursors) {
    const seen = new Set();
    return cursors.filter(c => {
      const key = `${c.ax},${c.ay},${c.hx},${c.hy}`;
      return seen.has(key) ? false : (seen.add(key), true);
    });
  }

  // Get lines touched by any cursor (deduped, sorted)
  function cursorLines(cursors) {
    const lines = new Set();
    for (const c of cursors) {
      const [y0, y1] = c.ay <= c.hy ? [c.ay, c.hy] : [c.hy, c.ay];
      for (let y = y0; y <= y1; y++) lines.add(y);
    }
    return [...lines].sort((a, b) => a - b);
  }

  // Map cursors through Doc records using ViewSync.mapSelRecs
  // recs: array of {start, removed, added}, lines: final buffer lines
  function mapCursors(cursors, recs, lines, mapSelRecs) {
    if (!recs || !recs.length) return cursors.map(c => ({ ...c }));
    return cursors.map(c => mapSelRecs(c, recs, lines));
  }

  // Column selection: create cursors for a rectangular region
  // x0, y0: anchor corner, x1, y1: opposite corner
  function columnRectToCursors(x0, y0, x1, y1, lines) {
    const cursors = [];
    const [leftX, rightX] = x0 <= x1 ? [x0, x1] : [x1, x0];
    const [topY, bottomY] = y0 <= y1 ? [y0, y1] : [y1, y0];
    const xReversed = x0 > x1;

    for (let y = topY; y <= bottomY; y++) {
      const lineLen = lines[y].length;
      const startCol = Math.min(leftX, lineLen);
      const endCol = Math.min(rightX, lineLen);

      if (xReversed) {
        // Right-to-left drag: anchor at right, head at left
        cursors.push({ ax: endCol, ay: y, hx: startCol, hy: y });
      } else {
        // Left-to-right drag: anchor at left, head at right
        cursors.push({ ax: startCol, ay: y, hx: endCol, hy: y });
      }
    }
    return cursors;
  }

  // Edit at all cursors: apply editFn at each cursor position, tracking offsets
  // Returns new cursors array with positions remapped through Doc records
  // editFn: (x, y) => void, applied bottom-to-top, right-to-left
  // getRecs: () => recs after all edits, mapSelRecs: remap function
  function editAtCursors(cursors, editFn, getRecs, lines, mapSelRecs) {
    if (!cursors.length) return cursors;

    // Sort cursors bottom-to-top, right-to-left (so earlier edits don't invalidate later positions)
    const sorted = [...cursors].sort((a, b) => b.hy - a.hy || b.hx - a.hx);

    // Apply edits in order
    for (const c of sorted) {
      editFn(c.hx, c.hy);
    }

    // Remap all cursors through Doc records
    const recs = getRecs();
    if (recs && recs.length) {
      return mapCursors(cursors, recs, lines, mapSelRecs);
    }
    return cursors.map(c => ({ ...c }));
  }

  // Remove cursor at index, ensure at least one remains
  function removeCursor(cursors, idx) {
    if (idx < 0 || idx >= cursors.length) return cursors;
    if (cursors.length <= 1) return cursors;
    return cursors.slice(0, idx).concat(cursors.slice(idx + 1));
  }

  // Collapse to single primary cursor (last in array)
  function collapseToPrimary(cursors) {
    if (!cursors.length) return [{ ax: 0, ay: 0, hx: 0, hy: 0 }];
    const primary = cursors[cursors.length - 1];
    return [{ ...primary }];
  }

  // Find next occurrence of text in lines, starting from position with wrap
  // text: string to find, startX/startY: position to start searching after
  // direction: 1 for forward, -1 for backward
  // Returns {x, y} of match start, or null if not found
  function findNextOccurrence(text, startX, startY, direction, lines) {
    if (!text || !lines.length) return null;
    const lineCount = lines.length;
    
    if (direction > 0) {
      // Search forward: check rest of current line, then subsequent lines, then wrap
      // Check from startX+1 to end of current line
      const startLine = lines[startY];
      const idxFromCurrent = startLine.indexOf(text, startX + 1);
      if (idxFromCurrent >= 0) {
        return { x: idxFromCurrent, y: startY };
      }
      // Check subsequent lines
      for (let y = startY + 1; y < lineCount; y++) {
        const idx = lines[y].indexOf(text);
        if (idx >= 0) return { x: idx, y };
      }
      // Wrap: check from beginning to startX on starting line
      for (let y = 0; y < startY; y++) {
        const idx = lines[y].indexOf(text);
        if (idx >= 0) return { x: idx, y };
      }
      // Check start line from beginning to startX
      const idxWrap = startLine.indexOf(text);
      if (idxWrap >= 0 && idxWrap <= startX) {
        return { x: idxWrap, y: startY };
      }
    } else {
      // Search backward: check from beginning of current line to startX-1, then previous lines, then wrap
      const startLine = lines[startY];
      // Find all occurrences before startX
      let lastIdx = -1;
      let idx = startLine.indexOf(text);
      while (idx >= 0 && idx < startX) {
        lastIdx = idx;
        idx = startLine.indexOf(text, idx + 1);
      }
      if (lastIdx >= 0) return { x: lastIdx, y: startY };
      // Check previous lines (find last occurrence on each)
      for (let y = startY - 1; y >= 0; y--) {
        const line = lines[y];
        let last = -1;
        let i = line.indexOf(text);
        while (i >= 0) {
          last = i;
          i = line.indexOf(text, i + 1);
        }
        if (last >= 0) return { x: last, y };
      }
      // Wrap: check lines after start
      for (let y = lineCount - 1; y > startY; y--) {
        const line = lines[y];
        let last = -1;
        let i = line.indexOf(text);
        while (i >= 0) {
          last = i;
          i = line.indexOf(text, i + 1);
        }
        if (last >= 0) return { x: last, y };
      }
      // Check start line from end
      let lastWrap = -1;
      let iWrap = startLine.indexOf(text);
      while (iWrap >= 0) {
        lastWrap = iWrap;
        iWrap = startLine.indexOf(text, iWrap + 1);
      }
      if (lastWrap >= 0) return { x: lastWrap, y: startY };
    }
    return null;
  }

  // Find all occurrences of text in lines, optionally within range
  // text: string to find, lines: buffer lines
  // range: optional {y0, y1} to limit search to line range
  // Returns array of {x, y} positions (sorted by position in document)
  function findAllOccurrences(text, lines, range) {
    if (!text || !lines.length) return [];
    const results = [];
    const y0 = range ? range.y0 : 0;
    const y1 = range ? range.y1 : lines.length - 1;
    for (let y = y0; y <= y1 && y < lines.length; y++) {
      const line = lines[y];
      let x = line.indexOf(text);
      while (x >= 0) {
        results.push({ x, y });
        x = line.indexOf(text, x + 1);
      }
    }
    return results;
  }

  // Get word under cursor position
  // x, y: cursor position, lines: buffer lines
  // isWord: function to test if char is word character
  // Returns {text, x, y} or null if no word
  function wordUnderCursor(x, y, lines, isWord) {
    if (y < 0 || y >= lines.length) return null;
    const line = lines[y];
    if (!line.length || x < 0 || x > line.length) return null;
    
    // Cursor position can be 0 to line.length (inclusive)
    // If at end of line (x === line.length), we need to check the last char
    // Otherwise, we check if cursor is within or at boundary of a word
    
    // Find word boundaries - check if cursor is inside or at end of a word
    // First, check if the char before cursor position is a word char
    // (cursor can be at end of word - position after last char)
    if (x > 0 && x <= line.length && isWord(line[x - 1])) {
      // Cursor is at or after a word char - expand left
      let a = x - 1;
      while (a > 0 && isWord(line[a - 1])) a--;
      // Expand right from original position
      let b = x;
      while (b < line.length && isWord(line[b])) b++;
      return { text: line.slice(a, b), x: a, y };
    }
    // Check if cursor is before a word char (at start of word)
    if (x < line.length && isWord(line[x])) {
      let a = x;
      let b = x + 1;
      while (a > 0 && isWord(line[a - 1])) a--;
      while (b < line.length && isWord(line[b])) b++;
      return { text: line.slice(a, b), x: a, y };
    }
    return null;
  }

  return {
    CURSOR_LIMIT,
    addCursor,
    clampSelObj,
    mergeCursors,
    cursorLines,
    mapCursors,
    columnRectToCursors,
    editAtCursors,
    removeCursor,
    collapseToPrimary,
    findNextOccurrence,
    findAllOccurrences,
    wordUnderCursor,
  };
});

// ============================================================================
// Tests
// ============================================================================
const MC = typeof module !== 'undefined' && module.exports
  ? require('../tools/multicursortest.js')
  : window.MultiCursorCore;

let n = 0;
const t = (name, fn) => { fn(); n++; };

// Group 1: addCursor
t('addCursor: adds cursor to empty array', () => {
  const lines = ['abc', 'def'];
  const cursors = [];
  const result = MC.addCursor(cursors, { ax: 1, ay: 0, hx: 1, hy: 0 }, lines);
  assert.strictEqual(result.length, 1);
  assert.deepStrictEqual(result[0], { ax: 1, ay: 0, hx: 1, hy: 0 });
});

t('addCursor: clamps to line length', () => {
  const lines = ['abc', 'def'];
  const cursors = [];
  const result = MC.addCursor(cursors, { ax: 10, ay: 0, hx: 10, hy: 0 }, lines);
  assert.strictEqual(result[0].ax, 3);
  assert.strictEqual(result[0].hx, 3);
});

t('addCursor: clamps to buffer lines', () => {
  const lines = ['abc', 'def'];
  const cursors = [];
  const result = MC.addCursor(cursors, { ax: 0, ay: 10, hx: 0, hy: 10 }, lines);
  assert.strictEqual(result[0].ay, 1);
  assert.strictEqual(result[0].hy, 1);
});

t('addCursor: dedupes identical cursors', () => {
  const lines = ['abc', 'def'];
  const cursors = [{ ax: 1, ay: 0, hx: 1, hy: 0 }];
  const result = MC.addCursor(cursors, { ax: 1, ay: 0, hx: 1, hy: 0 }, lines);
  assert.strictEqual(result.length, 1);
});

t('addCursor: adds different cursors', () => {
  const lines = ['abc', 'def'];
  const cursors = [{ ax: 0, ay: 0, hx: 0, hy: 0 }];
  const result = MC.addCursor(cursors, { ax: 1, ay: 1, hx: 1, hy: 1 }, lines);
  assert.strictEqual(result.length, 2);
  assert.deepStrictEqual(result[1], { ax: 1, ay: 1, hx: 1, hy: 1 });
});

t('addCursor: respects CURSOR_LIMIT', () => {
  const lines = ['abc'];
  const cursors = Array.from({ length: MC.CURSOR_LIMIT }, (_, i) => ({ ax: i % 2, ay: 0, hx: i % 2, hy: 0 }));
  const result = MC.addCursor(cursors, { ax: 1, ay: 0, hx: 1, hy: 0 }, lines);
  assert.strictEqual(result.length, MC.CURSOR_LIMIT);
});

// Group 2: mergeCursors
t('mergeCursors: removes duplicates', () => {
  const cursors = [
    { ax: 0, ay: 0, hx: 0, hy: 0 },
    { ax: 1, ay: 0, hx: 1, hy: 0 },
    { ax: 0, ay: 0, hx: 0, hy: 0 },
  ];
  const result = MC.mergeCursors(cursors);
  assert.strictEqual(result.length, 2);
});

t('mergeCursors: keeps order', () => {
  const cursors = [
    { ax: 0, ay: 0, hx: 0, hy: 0 },
    { ax: 1, ay: 1, hx: 1, hy: 1 },
    { ax: 2, ay: 2, hx: 2, hy: 2 },
  ];
  const result = MC.mergeCursors(cursors);
  assert.strictEqual(result.length, 3);
  assert.strictEqual(result[0].ax, 0);
  assert.strictEqual(result[1].ax, 1);
  assert.strictEqual(result[2].ax, 2);
});

t('mergeCursors: empty array returns empty', () => {
  const result = MC.mergeCursors([]);
  assert.strictEqual(result.length, 0);
});

// Group 3: cursorLines
t('cursorLines: returns unique sorted lines', () => {
  const cursors = [
    { ax: 0, ay: 2, hx: 0, hy: 2 },
    { ax: 0, ay: 0, hx: 0, hy: 0 },
    { ax: 0, ay: 2, hx: 0, hy: 2 },
  ];
  const result = MC.cursorLines(cursors);
  assert.deepStrictEqual(result, [0, 2]);
});

t('cursorLines: handles multi-line selections', () => {
  const cursors = [
    { ax: 0, ay: 0, hx: 0, hy: 2 },
  ];
  const result = MC.cursorLines(cursors);
  assert.deepStrictEqual(result, [0, 1, 2]);
});

t('cursorLines: handles reversed selection', () => {
  const cursors = [
    { ax: 0, ay: 3, hx: 0, hy: 1 },
  ];
  const result = MC.cursorLines(cursors);
  assert.deepStrictEqual(result, [1, 2, 3]);
});

// Group 4: mapCursors
t('mapCursors: identity when no records', () => {
  const cursors = [{ ax: 0, ay: 0, hx: 0, hy: 0 }];
  const lines = ['abc'];
  const mapSelRecs = (s) => s;
  const result = MC.mapCursors(cursors, [], lines, mapSelRecs);
  assert.strictEqual(result.length, 1);
  assert.deepStrictEqual(result[0], { ax: 0, ay: 0, hx: 0, hy: 0 });
});

t('mapCursors: maps through records', () => {
  const cursors = [{ ax: 0, ay: 2, hx: 0, hy: 2 }];
  const lines = ['a', 'b', 'c'];
  const recs = [{ start: 0, removed: 1, added: 2 }]; // line 0 becomes lines 0-1
  // Simple mapSelRecs that shifts y by +1 for lines below removed
  const mapSelRecs = (sel, recs, lines) => {
    const r = recs[0];
    const delta = r.added - r.removed;
    if (sel.ay >= r.start + r.removed) sel.ay += delta;
    if (sel.hy >= r.start + r.removed) sel.hy += delta;
    return sel;
  };
  const result = MC.mapCursors(cursors, recs, lines, mapSelRecs);
  assert.strictEqual(result[0].ay, 3); // 2 + (2-1) = 3
});

// Group 5: columnRectToCursors
t('columnRectToCursors: creates cursor per line', () => {
  const lines = ['abc', 'def', 'ghi'];
  const result = MC.columnRectToCursors(0, 0, 2, 2, lines);
  assert.strictEqual(result.length, 3);
  assert.deepStrictEqual(result[0], { ax: 0, ay: 0, hx: 2, hy: 0 });
  assert.deepStrictEqual(result[1], { ax: 0, ay: 1, hx: 2, hy: 1 });
  assert.deepStrictEqual(result[2], { ax: 0, ay: 2, hx: 2, hy: 2 });
});

t('columnRectToCursors: clamps to line length', () => {
  const lines = ['abc', 'd', 'efghij'];
  const result = MC.columnRectToCursors(0, 0, 5, 2, lines);
  assert.strictEqual(result[0].hx, 3); // 'abc' length
  assert.strictEqual(result[1].hx, 1); // 'd' length
  assert.strictEqual(result[2].hx, 5); // 'efghij' clamped to 5
});

t('columnRectToCursors: handles reversed x direction', () => {
  const lines = ['abc', 'def'];
  const result = MC.columnRectToCursors(2, 0, 0, 1, lines);
  assert.strictEqual(result[0].ax, 2);
  assert.strictEqual(result[0].hx, 0);
});

t('columnRectToCursors: handles reversed y direction', () => {
  const lines = ['abc', 'def'];
  const result = MC.columnRectToCursors(0, 1, 2, 0, lines);
  assert.strictEqual(result.length, 2);
  assert.strictEqual(result[0].ay, 0);
  assert.strictEqual(result[1].ay, 1);
});

// Group 6: editAtCursors
t('editAtCursors: applies edits bottom-to-top', () => {
  const lines = ['a', 'b', 'c'];
  const cursors = [
    { ax: 0, ay: 0, hx: 0, hy: 0 },
    { ax: 0, ay: 2, hx: 0, hy: 2 },
  ];
  const order = [];
  const editFn = (x, y) => { order.push(y); };
  const getRecs = () => [];
  const mapSelRecs = (s) => s;
  MC.editAtCursors(cursors, editFn, getRecs, lines, mapSelRecs);
  assert.deepStrictEqual(order, [2, 0]); // bottom-to-top
});

// Group 7: removeCursor
t('removeCursor: removes at index', () => {
  const cursors = [
    { ax: 0, ay: 0, hx: 0, hy: 0 },
    { ax: 1, ay: 1, hx: 1, hy: 1 },
  ];
  const result = MC.removeCursor(cursors, 0);
  assert.strictEqual(result.length, 1);
  assert.deepStrictEqual(result[0], { ax: 1, ay: 1, hx: 1, hy: 1 });
});

t('removeCursor: keeps at least one cursor', () => {
  const cursors = [{ ax: 0, ay: 0, hx: 0, hy: 0 }];
  const result = MC.removeCursor(cursors, 0);
  assert.strictEqual(result.length, 1);
});

t('removeCursor: ignores invalid index', () => {
  const cursors = [{ ax: 0, ay: 0, hx: 0, hy: 0 }];
  const result = MC.removeCursor(cursors, 5);
  assert.strictEqual(result.length, 1);
});

// Group 8: collapseToPrimary
t('collapseToPrimary: keeps last cursor', () => {
  const cursors = [
    { ax: 0, ay: 0, hx: 0, hy: 0 },
    { ax: 1, ay: 1, hx: 1, hy: 1 },
    { ax: 2, ay: 2, hx: 2, hy: 2 },
  ];
  const result = MC.collapseToPrimary(cursors);
  assert.strictEqual(result.length, 1);
  assert.deepStrictEqual(result[0], { ax: 2, ay: 2, hx: 2, hy: 2 });
});

t('collapseToPrimary: handles empty array', () => {
  const result = MC.collapseToPrimary([]);
  assert.strictEqual(result.length, 1);
  assert.deepStrictEqual(result[0], { ax: 0, ay: 0, hx: 0, hy: 0 });
});

// Property tests
t('addCursor + mergeCursors: never produces duplicates', () => {
  const lines = ['abc', 'def', 'ghi'];
  let cursors = [];
  const positions = [
    [0, 0], [1, 0], [2, 0],
    [0, 1], [1, 1], [2, 1],
    [0, 2], [1, 2], [2, 2],
  ];
  // Shuffle and add
  for (let i = 0; i < 100; i++) {
    const [x, y] = positions[i % positions.length];
    cursors = MC.addCursor(cursors, { ax: x, ay: y, hx: x, hy: y }, lines);
    cursors = MC.mergeCursors(cursors);
    // Check no duplicates
    const keys = new Set(cursors.map(c => `${c.ax},${c.ay},${c.hx},${c.hy}`));
    assert.strictEqual(keys.size, cursors.length);
  }
});

t('columnRectToCursors: always produces valid cursors', () => {
  const lines = ['a', 'bb', 'ccc', 'dddd', 'eeeee'];
  for (let x0 = 0; x0 <= 5; x0++) {
    for (let y0 = 0; y0 <= 4; y0++) {
      for (let x1 = 0; x1 <= 5; x1++) {
        for (let y1 = 0; y1 <= 4; y1++) {
          const result = MC.columnRectToCursors(x0, y0, x1, y1, lines);
          for (const c of result) {
            assert.ok(c.ay >= 0 && c.ay < lines.length);
            assert.ok(c.hy >= 0 && c.hy < lines.length);
            assert.ok(c.ax >= 0 && c.ax <= lines[c.ay].length);
            assert.ok(c.hx >= 0 && c.hx <= lines[c.hy].length);
          }
        }
      }
    }
  }
});

// Group 9: findNextOccurrence
t('findNextOccurrence: finds next occurrence forward', () => {
  const lines = ['foo bar foo'];
  const result = MC.findNextOccurrence('foo', 0, 0, 1, lines);
  assert.ok(result);
  assert.strictEqual(result.x, 8);
  assert.strictEqual(result.y, 0);
});

t('findNextOccurrence: wraps around forward', () => {
  const lines = ['foo bar foo'];
  const result = MC.findNextOccurrence('foo', 8, 0, 1, lines);
  assert.ok(result);
  assert.strictEqual(result.x, 0);
  assert.strictEqual(result.y, 0);
});

t('findNextOccurrence: finds across lines', () => {
  const lines = ['foo', 'bar', 'foo'];
  const result = MC.findNextOccurrence('foo', 0, 0, 1, lines);
  assert.ok(result);
  assert.strictEqual(result.x, 0);
  assert.strictEqual(result.y, 2);
});

t('findNextOccurrence: returns null when not found', () => {
  const lines = ['foo bar'];
  const result = MC.findNextOccurrence('baz', 0, 0, 1, lines);
  assert.strictEqual(result, null);
});

t('findNextOccurrence: handles backward search', () => {
  const lines = ['foo bar foo'];
  const result = MC.findNextOccurrence('foo', 8, 0, -1, lines);
  assert.ok(result);
  assert.strictEqual(result.x, 0);
  assert.strictEqual(result.y, 0);
});

t('findNextOccurrence: backward wraps around', () => {
  const lines = ['foo bar foo'];
  const result = MC.findNextOccurrence('foo', 0, 0, -1, lines);
  assert.ok(result);
  assert.strictEqual(result.x, 8);
  assert.strictEqual(result.y, 0);
});

// Group 10: findAllOccurrences
t('findAllOccurrences: finds all occurrences', () => {
  const lines = ['foo bar foo baz foo'];
  const result = MC.findAllOccurrences('foo', lines);
  assert.strictEqual(result.length, 3);
  assert.deepStrictEqual(result[0], { x: 0, y: 0 });
  assert.deepStrictEqual(result[1], { x: 8, y: 0 });
  assert.deepStrictEqual(result[2], { x: 16, y: 0 });
});

t('findAllOccurrences: finds across lines', () => {
  const lines = ['foo', 'bar', 'foo'];
  const result = MC.findAllOccurrences('foo', lines);
  assert.strictEqual(result.length, 2);
  assert.deepStrictEqual(result[0], { x: 0, y: 0 });
  assert.deepStrictEqual(result[1], { x: 0, y: 2 });
});

t('findAllOccurrences: respects range', () => {
  const lines = ['foo', 'foo', 'foo'];
  const result = MC.findAllOccurrences('foo', lines, { y0: 1, y1: 1 });
  assert.strictEqual(result.length, 1);
  assert.deepStrictEqual(result[0], { x: 0, y: 1 });
});

t('findAllOccurrences: handles multiple per line', () => {
  const lines = ['foofoo'];
  const result = MC.findAllOccurrences('foo', lines);
  assert.strictEqual(result.length, 2);
  assert.strictEqual(result[0].x, 0);
  assert.strictEqual(result[1].x, 3);
});

t('findAllOccurrences: returns empty when not found', () => {
  const lines = ['bar baz'];
  const result = MC.findAllOccurrences('foo', lines);
  assert.strictEqual(result.length, 0);
});

// Group 11: wordUnderCursor
t('wordUnderCursor: returns word at cursor', () => {
  const lines = ['foo bar'];
  const isWord = (c) => /[A-Za-z0-9_]/.test(c);
  const result = MC.wordUnderCursor(2, 0, lines, isWord);
  assert.ok(result);
  assert.strictEqual(result.text, 'foo');
  assert.strictEqual(result.x, 0);
  assert.strictEqual(result.y, 0);
});

t('wordUnderCursor: returns null in whitespace', () => {
  const lines = ['foo   bar'];
  const isWord = (c) => /[A-Za-z0-9_]/.test(c);
  const result = MC.wordUnderCursor(4, 0, lines, isWord);
  assert.strictEqual(result, null);
});

t('wordUnderCursor: handles cursor at end of word', () => {
  const lines = ['foo bar'];
  const isWord = (c) => /[A-Za-z0-9_]/.test(c);
  const result = MC.wordUnderCursor(3, 0, lines, isWord);
  assert.ok(result);
  assert.strictEqual(result.text, 'foo');
});

t('wordUnderCursor: handles cursor at end of line', () => {
  const lines = ['foo'];
  const isWord = (c) => /[A-Za-z0-9_]/.test(c);
  const result = MC.wordUnderCursor(3, 0, lines, isWord);
  assert.ok(result);
  assert.strictEqual(result.text, 'foo');
});

console.log(`multicursortest: ${n} groups passed`);
