# Symbol Navigation: tasks (ordered, staged)

Rules: no Rust changes, no commit, no new dependency, absolute paths in commands. After each stage: app loads in browser mock (no console errors), `node --check` passes on every changed JS file. Do not run `cargo tauri dev/build`. Design: `/home/tensanq/Desktop/TenProjects/tencode/.kiro/specs/symbol-navigation/design.md`. Run existing tools after every stage: `node tools/completetest.js`, `splittest.js`, `synctest.js`, `termtest.js`, `contrast.js`, `rendertest.js`, `langtest.js`.

## Stage 0: Symbol extraction core

- [x] **0.1 Add `Lang.symbols()` interface in `web/lang.js`.** Add function:
  ```javascript
  Lang.symbols = function(text, langId) {
    const parser = SYMBOL_PARSERS[langId];
    return parser ? parser(text) : [];
  };
  ```
  Add empty `SYMBOL_PARSERS = {}` object.
  - Verification: `Lang.symbols('fn foo() {}', 'rust')` returns `[]` (no parser yet); no error.

- [x] **0.2 Implement Rust symbol parser.** Add to `SYMBOL_PARSERS`:
  - `fn name` → kind: 'function'
  - `struct name` → kind: 'struct'
  - `enum name` → kind: 'enum'
  - `impl Name` → kind: 'impl'
  - `trait Name` → kind: 'trait'
  - `const NAME` → kind: 'constant'
  - `static NAME` → kind: 'constant'
  - Return: `[{kind, name, line, col}]` (col always 0 for Rust)
  - Verification: Test file `tools/symboltest.js` passes.

- [x] **0.3 Implement JavaScript/TypeScript symbol parser.** Add to `SYMBOL_PARSERS`:
  - `function name` → kind: 'function'
  - `const name =` → kind: 'constant'
  - `let name =` → kind: 'variable'
  - `var name =` → kind: 'variable'
  - `class Name` → kind: 'class'
  - Arrow functions: `const name = ()` → kind: 'function'
  - Verification: Test file passes.

- [x] **0.4 Implement Python symbol parser.** Add to `SYMBOL_PARSERS`:
  - `def name` → kind: 'function'
  - `class Name` → kind: 'class'
  - Verification: Test file passes.

- [x] **0.5 Implement Go symbol parser.** Add to `SYMBOL_PARSERS`:
  - `func name` → kind: 'function'
  - `func (t T) name` → kind: 'method'
  - `type Name struct` → kind: 'struct'
  - `type Name interface` → kind: 'interface'
  - `const name` → kind: 'constant'
  - Verification: Test file passes.

- [x] **0.6 Implement Markdown heading parser.** Add to `SYMBOL_PARSERS['markdown']`:
  - `# Heading` → kind: 'heading', name: 'Heading', level: 1
  - `## Heading` → kind: 'heading', name: 'Heading', level: 2
  - etc.
  - Verification: Test file passes.

- [x] **0.7 Create `tools/symboltest.js`.** UMD, pure, Node-testable. Test all parsers with sample code. Export `window.SymbolCore` in browser.
  - Verification: `node tools/symboltest.js` green.

## Stage 1: Go to Line (Ctrl+G)

- [ ] **1.1 Add `line` palette mode in `web/app.js`.** Add to `PAL_MODES`:
  ```javascript
  line: {
    placeholder: 'Go to line...',
    noMatch: 'Invalid line number',
    complete: (q) => { ... }  // parse "123" or "123:45"
  }
  ```
  - Verification: Ctrl+G opens palette with "Go to line..." placeholder.

- [ ] **1.2 Implement line number parsing.** Parse input:
  - `123` → line 123, col 0
  - `123:45` → line 123, col 45
  - Invalid → show noMatch message
  - Verification: Valid input accepts; invalid shows error.

- [ ] **1.3 Implement jump to line.** On accept:
  - Get buffer from active view
  - Clamp line to valid range
  - Move caret to line (and col if specified)
  - Reveal line in view
  - Close palette
  - Verification: Jump works; caret at correct position.

- [ ] **1.4 Add Ctrl+G shortcut.** In keydown handler:
  ```javascript
  if (mod && k === 'g' && !e.shiftKey) {
    openPalette('line');
    e.preventDefault();
    return;
  }
  ```
  - Verification: Ctrl+G opens palette in line mode.

- [ ] **1.5 Check:** Ctrl+G → type line → Enter → jump works; invalid input shows error.

## Stage 2: Go to Symbol (Ctrl+Shift+O)

- [ ] **2.1 Add `symbols` palette mode in `web/app.js`.** Add to `PAL_MODES`:
  ```javascript
  symbols: {
    placeholder: 'Go to symbol...',
    noMatch: 'No symbols found',
    complete: (q) => { ... }  // filter symbols from active buffer
  }
  ```
  - Verification: Ctrl+Shift+O opens palette with "Go to symbol..." placeholder.

- [ ] **2.2 Implement symbol list population.** On palette open:
  - Get active buffer
  - Call `Lang.symbols(buf.lines.join('\n'), buf.lang)`
  - Store in `state.symbolList`
  - Render items: `kind name (line N)`
  - Verification: Symbols appear in palette.

- [ ] **2.3 Implement symbol filtering.** Fuzzy match name:
  - Query `foo` matches `foo`, `foobar`, `barfoo`
  - Query `@fn` filters to kind 'function' only
  - Verification: Filter works.

- [ ] **2.4 Implement jump to symbol.** On accept:
  - Get symbol from selected item
  - Move caret to symbol line
  - Reveal in view
  - Close palette
  - Verification: Jump works.

- [ ] **2.5 Add Ctrl+Shift+O shortcut.** In keydown handler:
  ```javascript
  if (mod && e.shiftKey && k === 'o') {
    openPalette('symbols');
    e.preventDefault();
    return;
  }
  ```
  - Verification: Ctrl+Shift+O opens palette in symbols mode.

- [ ] **2.6 Check:** Ctrl+Shift+O → type query → Enter → jump to symbol.

## Stage 3: Navigation history (Alt+←/→)

- [ ] **3.1 Add navigation history state in `web/app.js`.** Add:
  ```javascript
  state.navHistory = [];
  state.navIndex = -1;
  const NAV_HISTORY_MAX = 100;
  ```
  - Verification: State exists.

- [ ] **3.2 Implement `pushNavHistory(viewId, line, col, path)`.** 
  - If same as current top, skip
  - If navIndex < length - 1, truncate forward history
  - Push entry
  - Enforce max length
  - Verification: Push works; history grows.

- [ ] **3.3 Hook navigation events.** Call `pushNavHistory` on:
  - Go to Symbol accept
  - Go to Line accept
  - Tree item click (file open)
  - Outline item click
  - Quick Open file select
  - NOT on regular cursor movement
  - Verification: History updated on explicit navigation.

- [ ] **3.4 Implement `navBack()`.** Alt+←:
  - If navIndex > 0, decrement and jump to entry
  - Verification: Back works.

- [ ] **3.5 Implement `navForward()`.** Alt+→:
  - If navIndex < length - 1, increment and jump to entry
  - Verification: Forward works.

- [ ] **3.6 Add Alt+←/→ shortcuts.** In keydown handler:
  ```javascript
  if (e.altKey && !mod && k === 'ArrowLeft') { navBack(); e.preventDefault(); return; }
  if (e.altKey && !mod && k === 'ArrowRight') { navForward(); e.preventDefault(); return; }
  ```
  - Verification: Alt+←/→ works.

- [ ] **3.7 Check:** Navigate to file A, then B; Alt+← returns to A; Alt+→ goes to B.

## Stage 4: Tab MRU (Ctrl+Tab)

- [ ] **4.1 Add tab MRU state in `web/app.js`.** Add:
  ```javascript
  state.tabMRU = [];  // paths in MRU order
  ```
  - Verification: State exists.

- [ ] **4.2 Update MRU on tab activation.** In `onChange` (tab change handler):
  - Get active tab path
  - Remove from MRU if present
  - Push to front
  - Verification: MRU updated on tab switch.

- [ ] **4.3 Remove from MRU on tab close.** In `Split.closeTab`:
  - Remove path from MRU
  - Verification: Closed tab removed from MRU.

- [ ] **4.4 Implement `switchToPrevTab()`.** Ctrl+Tab:
  - If MRU length < 2, no-op
  - Else activate MRU[1] (second most recent)
  - Verification: Ctrl+Tab switches to previous tab.

- [ ] **4.5 Implement `switchToNextTab()`.** Ctrl+Shift+Tab:
  - If MRU length < 2, no-op
  - Else activate MRU[MRU.length - 1] (oldest)
  - Verification: Ctrl+Shift+Tab cycles.

- [ ] **4.6 Add Ctrl+Tab / Ctrl+Shift+Tab shortcuts.** In keydown handler:
  ```javascript
  if (mod && k === 'Tab' && !e.altKey) {
    if (e.shiftKey) switchToNextTab();
    else switchToPrevTab();
    e.preventDefault();
    return;
  }
  ```
  - Verification: Shortcuts work.

- [ ] **4.7 Check:** Open 3 tabs; switch between them; Ctrl+Tab goes to previous.

## Stage 5: Outline panel

- [ ] **5.1 Add outline panel DOM in `web/index.html`.** Add inside `#sidebar`:
  ```html
  <div id="outline-panel" class="panel" hidden>
    <div class="panel-header">
      <span>Outline</span>
      <button class="panel-close" data-act="toggle-outline">×</button>
    </div>
    <div class="outline-body"></div>
  </div>
  ```
  - Verification: DOM exists (hidden).

- [ ] **5.2 Add outline panel styles in `web/components.css`.** Style:
  - `.panel` base
  - `.panel-header`
  - `.outline-body` (scrollable)
  - `.outline-item` (symbol row)
  - Verification: Styles applied.

- [ ] **5.3 Implement `renderOutline()` in `web/app.js`.** 
  - Get active buffer
  - Call `Lang.symbols()`
  - Render list of symbols
  - Click handler to jump
  - Verification: Symbols appear in panel.

- [ ] **5.4 Implement `toggleOutline()` in `web/app.js`.** 
  - Toggle `hidden` on `#outline-panel`
  - Update rail icon state
  - Verification: Toggle works.

- [ ] **5.5 Update outline on tab change.** In `onChange`:
  - Call `renderOutline()`
  - Verification: Outline updates when switching tabs.

- [ ] **5.6 Update outline on save.** Hook `Engine.onSaved`:
  - If saved buffer is active, call `renderOutline()`
  - Verification: Outline updates after save.

- [ ] **5.7 Add outline toggle to palette and rail.** 
  - Palette: "View: Toggle Outline"
  - Rail: icon button (list icon)
  - Verification: Toggle from palette and rail.

- [ ] **5.8 Check:** Toggle outline; symbols appear; click to jump; updates on tab change.

## Stage 6: Integration and testing

- [ ] **6.1 Run all existing tools.** `node tools/*.js` all green.
  - Verification: No regressions.

- [ ] **6.2 Create `tools/symboltest.js`.** Test:
  - All symbol parsers
  - Navigation history push/pop
  - Tab MRU update
  - Verification: `node tools/symboltest.js` green.

- [ ] **6.3 Create `.agents/tasks/symbol-navigation/e2e.js`.** Playwright tests for:
  - Go to Line
  - Go to Symbol
  - Navigate back/forward
  - Ctrl+Tab MRU
  - Outline panel
  - Verification: E2E tests pass.

- [ ] **6.4 Update TASKS.md.** Add Fase 16 section with status.
  - Verification: TASKS.md updated.

- [ ] **6.5 Update gotchas.md.** Add notes:
  - Symbol parsers are regex-based (not full AST)
  - Navigation history max 100
  - Tab MRU behavior
  - Verification: gotchas.md updated.

- [ ] **6.6 Final check.** 
  - `node --check web/engine.js web/app.js web/lang.js`
  - All tests green
  - No console errors in browser
  - Verification: All checks pass.

---

## Notes

- Each stage independently verifiable.
- No Rust changes, no new dependencies.
- Symbol parsers are regex-based (not full AST) — good enough for navigation.
- History and MRU are per-root (stored in app.js state).
