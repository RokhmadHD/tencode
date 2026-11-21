> Superseded in part by `.kiro/specs/incremental-render/design.md`: rendering, viewsync signatures and the large-file limits.

# Design: nested split tree (VS Code-style grid) for editor groups

Base: HEAD 537d6ea (flat single-axis groups). Stack is locked: Tauri 2 (Rust) + vanilla JS, no bundler, no npm, no new dependencies. Pure logic stays in `web/groups.js` (UMD, Node-tested). No commit.

## 1. Requirements

Summary: replace the flat group list (`m.groups`, one global `m.dir`, one ratio array) with an n-ary split tree so any group can be split in any direction, e.g. the left group split top/bottom while the right group stays whole.

Reported bug (root cause confirmed in code): `dropEdges()` in groups.js has `const dirs = rest >= 2 ? [dir] : ['h','v']`. With two side-by-side groups only `left/right` are offered, so the top/bottom band of a group is treated as center and the drop moves the tab instead of splitting. A second, independent cause also looks like "sometimes does not trigger": a vertical split needs the target leaf to be at least `2*MIN_H + RESIZER_PX = 324px` tall. With the terminal panel open (`--h-panel: 220px`) in the minimum window (900x560) the editor area is about 250px, so top/bottom are correctly not offered. The design keeps that rule and tells the user (section 7.4).

Functional requirements (FR):
- FR1 Tree model: leaf = group, branch = `{dir, children, ratios}`, alternating directions (same-direction splits flatten), single-child branches collapse, ratios renormalized, max 4 groups, min leaf 240x160 px.
- FR2 Every leaf offers center plus each edge whose split fits (per leaf, plus group cap), independent of other groups' layout.
- FR3 Split Right / Split Down split the active group. Toggle Layout Orientation is kept and redefined (section 9).
- FR4 Nested flex DOM, one resizer between each pair of siblings of every branch, pointer + keyboard resize, double-click equalizes that branch. Editor views are never recreated on tree changes.
- FR5 Session schema v3, loader accepts v3, v2, v1 and corrupt input without losing tabs.
- FR6 Keyboard: existing shortcuts unchanged; add directional focus and Move Tab to Left/Right/Up/Down Group.
- FR7 Docs: README, TASKS.md, steering `project.md`, `gotchas.md`.

Non-functional: single-group path as fast as now (no extra wrappers: `#groups > .egroup`); tree operations O(groups) with groups <= 4; no listener leaks.

Acceptance criteria (numbered, each is verified in tasks.md):
1. AC1 `splitTabAt` / `splitGroup` on a leaf inside a same-direction branch inserts a sibling (no nesting); on a different direction it wraps the leaf in a new branch.
2. AC2 Closing/emptying a group never leaves a branch with one child, never leaves two nested branches with the same direction, and keeps ratios summing to 1.
3. AC3 User case: two side-by-side groups, drag a tab to the top or bottom band of either group. Overlay shows the half, drop creates a vertical split inside that group only. The other group is untouched.
4. AC4 `dropEdges` offers `left/right` iff leaf width >= 484, `top/bottom` iff leaf height >= 324, and nothing when the resulting group count would exceed 4. Dragging the only tab of a group onto its own edges or center is a no-op.
5. AC5 Resizing a boundary changes only the two adjacent children of one branch and respects each child's minimum size (a nested child's minimum is the sum of its leaves' minimums).
6. AC6 After any split/close/move/flip, each pre-existing view keeps scroll offset, caret and selection, and no `Engine.createView` call is made for an existing group (spy in Playwright). Find: query, options and open/closed state are unchanged. The single find widget is parented to the ACTIVE leaf's `.ed-body`, so after a split (the new leaf becomes active) it moves to the new leaf; for a wrap or hoist that does not change the active group (e.g. closing a non-active group, `flipOrientation`, a resize) it stays on the same leaf. Both cases are tested.
7. AC7 Session: v3 round-trips exactly; v2 flat file loads as one branch; v1 loads as one group; corrupt tree loads one group containing every recoverable tab; missing files are skipped without dropping other tabs.
8. AC8 Ctrl+1..4 / F6 / Shift+F6 follow depth-first order. `Ctrl+Alt+Arrow` focuses the geometric neighbour. Palette has Move Tab to Left/Right/Up/Down Group, Focus Group Left/Right/Up/Down.
9. AC9 After 50 split/close/drag cycles the number of live window/document/element listeners and the DOM node count are the same as before (instrumented, asserted).
10. AC10 `node --check`, `node tools/splittest.js`, `synctest.js`, `termtest.js`, `contrast.js` pass; `cargo check -j4` and `cargo test --lib -j4` pass (lib.rs changes).

Assumptions (the brief said "if that is what exists"): `Ctrl+Shift+\` is today "Move Tab to Next Group" (app.js line 1623), not Split Down. It stays as is. Split Down stays palette-only; adding a shortcut is out of scope.

Out of scope: more than 4 groups, dragging whole groups to rearrange the tree, floating windows, persisting maximize state, new JS dependencies, Windows/macOS GUI verification, a separate shortcut for Split Down.

## 2. Overview of the approach

The tree is the single source of truth, `groups.js` stays DOM-free. A derived flat array `m.groups` (depth-first leaves) is rebuilt by `reindex(m)` at the end of every structural mutator. Leaf objects are shared between tree and array, so all existing tab-level functions (`openTab`, `holders`, `findTab`, `rekey`, `pruneMissing`...) keep working on `m.groups` unchanged. Alternatives considered:
- Binary tree (VS Code's `SplitView` per grid cell): simpler recursion but needs ratio re-derivation when flattening, and three same-direction groups become two nested branches with unequal resize semantics. Rejected.
- Keep flat list + per-group nested "sub-axis": cannot express 2x2 with independent rows. Rejected.
- n-ary alternating tree (chosen): matches the CSS flexbox nesting 1:1, one resizer per sibling pair, equalize per branch is trivial.

`split.js` mirrors the tree into nested flex containers and reconciles the DOM by moving existing elements (`insertBefore`), never recreating a leaf element. Because the editor view's DOM lives inside the leaf's `.egroup` element (`rec.body` is the host passed to `Engine.createView`), moving the leaf element moves the whole view.

## 3. Data model (groups.js)

```
Leaf   = { id: 'g3', tabs: [pathId], active: pathId|null }
Branch = { dir: 'h'|'v', children: [Node], ratios: [number] }     // discriminated by `children`
Model  = { root: Node, groups: [Leaf] /* derived, DFS */, activeGroup: gid, seq: number }
// Maximize is NOT model state: `maxGid` stays a module variable of split.js, as today (split.js:32).
```
`h` = children side by side (resizers vertical), `v` = stacked. Ids are never reused (`'g'+seq++`). Leaf discriminator: `isBranch(n) = Array.isArray(n.children)`.

Invariants (checked by `validate(m)` which returns an array of violation strings, `[]` = ok; used by every test and, when `window.__TENCODE_DEBUG` is set, after each mutator in the browser):
- I1 leaf count in 1..4; ids unique; `m.groups` equals `leaves(m.root)` by identity and order.
- I2 every branch has >= 2 children, `ratios.length === children.length`, all finite > 0, sum within 1e-6 of 1.
- I3 alternation: a child branch's `dir` differs from its parent's `dir`.
- I4 `activeGroup` is a leaf id.
- I5 within a leaf: tabs unique, `active` is null or in `tabs`. Every leaf except possibly the only one has >= 1 tab after any public mutator (empty leaves collapse).
- I6 (geometric, only when ops were gated by `canSplitLeaf`) `layout(m, w, h)` gives each leaf >= MIN_W x MIN_H when `minSize(root) <= {w,h}`.

### 3.1 Exact exported API (new or changed; everything else keeps its current name and signature)

Constants: `MAX_GROUPS = 4`, `MIN_W = 240`, `MIN_H = 160`, `RESIZER_PX = 4`, `ZONE_FRAC = 0.3` (new export), `GAP_EPS = RESIZER_PX + 2` (internal).

Structure helpers
- `isBranch(n): boolean`, `leaves(node): Leaf[]` (DFS, left/top first).
- `newModel(): Model` (one leaf `g1`, `root === groups[0]`, `seq = 2`).
- `reindex(m): Model` rebuilds `m.groups`; if `activeGroup` no longer exists, `activeGroup = groups[0].id`.
- `parentOf(m, node): { parent: Branch, index: number } | null` (walk from root, O(groups)).
- `containsGroup(node, gid): boolean`.
- `grp(m,gid)`, `gi(m,gid)` (DFS index), `holders`, `findTab`, `allIds`, `totalTabs`: unchanged semantics.
- `normalize(node): Node | null`: recursively drops empty branches, collapses single-child branches (hoisting; a hoisted branch child always has the grandparent's direction by I3, so it is spliced into the grandparent with ratios multiplied by the removed branch's share), merges same-direction nested branches, renormalizes ratios (invalid -> equal). Idempotent. Used by `removeGroup`, `flipOrientation`, `fromDesc` and as test oracle.

Geometry (pure, px)
- `minSize(node): {w, h}`. Leaf `{MIN_W, MIN_H}`. Branch `h`: `w = sum(child.w) + (n-1)*RESIZER_PX`, `h = max(child.h)`. Branch `v`: transposed.
- `fitsSplit(lenPx, dir): boolean` = `lenPx >= 2*(dir==='v' ? MIN_H : MIN_W) + RESIZER_PX`. Replaces `capacity()` (removed together with `clampRatios`; their only callers are in split.js/groups.js and are rewritten).
- `canSplitLeaf(m, gid, dir, sizePx: {w,h}|null): null | 'missing' | 'max' | 'room'`. `'max'` iff `m.groups.length >= MAX_GROUPS`; `'room'` iff `sizePx` is known (>0) and `!fitsSplit(dir==='v' ? sizePx.h : sizePx.w, dir)`. Unknown size (hidden screen) returns null, matching today's `roomFor`.
- `solveSizes(totalPx, ratios, mins: number[]): number[]` distributes `totalPx - (n-1)*RESIZER_PX` by ratio, freezing every child below its min at the min and re-spreading the rest, repeated until stable (same fixpoint as the CSS flex algorithm for `flex: r 1 0` with `min-*`). If the mins alone exceed the space the result is the mins.
- `layout(m, w, h): Map<gid, {left, top, right, bottom}>` recursive use of `solveSizes` with `minSize(child)` along the branch axis. Used by tests, by restore-time clamping and when the DOM is unavailable.
- `fits(m, w, h): boolean` = `minSize(root).w <= w && minSize(root).h <= h`.
- `clampToRect(m, w, h): { merged: boolean }`: while `!fits && groups.length > 1`, `closeGroup` the last DFS leaf (tabs merge into its nearest leaf); after any merge `equalizeAll(m)`. `w/h <= 0` or non-finite: no-op. Replaces `clampOnShown`.
- `neighbor(m, gid, edge, rects: Map): gid|null`. `rects` are real DOM rects (or `layout()` output). Candidates are leaves whose rect lies fully beyond the source on `edge` (`c.left >= src.right - GAP_EPS` for right, etc.) and overlap the source on the cross axis by > 0. Choose the smallest gap; tie -> largest cross overlap; tie -> lower DFS index. No wraparound. Zero-size rects (collapsed) are skipped.

Mutators (all return small result objects, all end with `reindex`, none throws)
- `openTab`, `activateTab`, `setActiveGroup`, `rekey`: unchanged.
- `insertLeaf(m, targetGid, edge, leaf): void` (internal, exported for tests). `dir = EDGE_DIR[edge]`, `before = edge==='left'||edge==='top'`. Let `p = parentOf(target)`. If `p && p.parent.dir === dir`: insert `leaf` at `index` or `index+1`; the target's ratio `r` becomes `r/2` for both (flatten). Else build `B = {dir, children: before ? [leaf,target] : [target,leaf], ratios:[.5,.5]}` and put `B` in the target's slot (same ratio in the parent) or as `root` when the target is the root.
- `splitGroup(m, gid, dir): {gid} | {error:'missing'|'empty'|'max'}`. New leaf after the active leaf (edge `right` for `h`, `bottom` for `v`), seeded with a duplicate of the active tab; becomes active. Capacity by room is checked by the caller with `canSplitLeaf` (needs DOM size); `splitGroup` itself only enforces `max`.
- `splitTabAt(m, fromGid, id, targetGid, edge): {gid} | {error:'missing'|'single'|'max'}`. Steps: validate; `willCollapse = from.tabs.length === 1`; `single` if `willCollapse && from === target`; `max` if `groups.length - (willCollapse?1:0) + 1 > MAX_GROUPS`; remove `id` from the source (neighbour becomes active); `insertLeaf(target, edge, newLeaf)` FIRST (target still exists, so nothing dangles); then if `willCollapse`, `removeGroup(from)` (this may hoist/flatten, never touches the new leaf or the target by identity); `activeGroup = new leaf`. Room is not checked here (the caller gates with `dropEdges`/`canSplitLeaf`).
- `removeGroup(m, gid): {removedGid, newActiveGroup, target} | {removedGid: null}` (no-op on the only leaf). Remove child `i` of parent `p`; its ratio goes to the previous sibling (next if `i === 0`); renormalize; then `normalize` upward (collapse + splice, see I3). `target` = nearest leaf of the receiving sibling (last DFS leaf of the previous sibling, first DFS leaf of the next one). If the removed leaf was active, `activeGroup = target`.
- `closeTab`, `closeGroup` (tabs merged into `target`), `moveTab`, `closeUnder`, `pruneMissing`: same behaviour as today, with `removeGroup` for collapses. `pruneMissing` no longer resets ratios to equal (it keeps `removeGroup`'s redistribution).
- `moveTabDir`-support is in split.js (needs rects). Pure helper `neighbor` above.
- `cycleGroup(m, d)`, `groupAt(m, n)`: operate on DFS `m.groups`.
- `flipOrientation(m, gid): {changed} | {error:'single'|'room'}`: see section 9.
- `equalize(m, branch)`: `branch.ratios = equalRatios(n)`. `equalizeAll(m)`: every branch.
- `resizeBoundary(sizes, i, deltaPx, mins)`: now `mins` may be a number or an array (one per child); otherwise as today (only children `i` and `i+1` change, sum kept, clamp to `[mins, sum - mins]`). `ratiosFromPx` unchanged.
- `setBranchRatios(branch, ratios)`: assigns `normalizeRatios(ratios) || equalRatios(n)`.
- No maximize API in groups.js (`setMax/toggleMax/visibleGroups` are not part of the design). split.js owns `maxGid` (section 5.3).

Drop zones (section 6): `dropEdges`, `zoneAt`, `zoneRect`, `insertIndex`, `dropTarget` (changed signatures there).

Session: `fromSession(raw)`, `fromDesc(desc)`, `toSession(m)` (section 8).

Removed exports: `capacity`, `clampRatios`, `clampOnShown`, `toggleDir`, and the `m.dir` / `m.ratios` fields. Callers (split.js, app.js, splittest.js) are updated in the same change. app.js uses only `EditorGroups.fromSession`.

## 4. Capacity and rect algorithm

Per-leaf capacity: a leaf of size `{w,h}` can host a split in direction `d` iff its length along that axis is `>= 2*min + RESIZER_PX`; the new pair then each get `(len - 4)/2 >= min`. This is true for both insertion shapes (flatten into the parent, or wrap in a new branch) because both halve only the target leaf's own space, and the cross-axis size is unchanged and already valid. The group cap is `groups.length (minus 1 when the dragged tab's group collapses) + 1 <= 4`.

The source group collapsing during a drag can only give its freed space to a neighbour (sizes never shrink), so using the current rect is conservative, never optimistic.

Where sizes come from: in the browser `getBoundingClientRect()` of the leaf element (`rec.el`) at decision time; in tests and before the editor screen is first shown `layout(m, w, h)`. The `ensureViews` first-show clamp uses `G.clampToRect(M, rect.width, rect.height)` of `#groups` (once per restore, `clamped` flag as today; `savedDesc` keeps the saved layout until the user changes layout, as today).

Stacked layouts are also guarded by CSS: leaves have `min-width: 240px; min-height: 160px`, branches get `--mw/--mh` from `minSize(branch)` (section 5.3), so the browser never lays a leaf below its minimum even if ratios say so.

## 5. DOM structure and reparenting (split.js, CSS)

### 5.1 Structure

```
#groups.groups                      display:flex; contains exactly one node element + .drop-ind
  .gbranch[data-dir=h|v]            display:flex; flex-direction row|column; style --gr, --mw, --mh
    .egroup[data-g=g1]              unchanged element (tabbar, breadcrumb, .ed-body -> editor view)
    .gresizer                       between each pair of siblings
    .gbranch[data-dir=v] ...
```
A single-group layout is `#groups > .egroup` (no wrapper), identical to today. `data-dir` on `#groups` is removed (index.html and CSS selectors `.groups[data-dir...]` are replaced by `.gbranch[data-dir...]`). Each node element (leaf or branch) gets `--gr = ratio*1000` (flex-grow, `flex: var(--gr,1000) 1 0`) from its position in the parent's `ratios`. The root element uses `flex: 1 1 0`.

Branch elements are cached in a `WeakMap<branchObject, HTMLElement>`; leaf elements are `rec.el` (persistent per gid). Resizer elements are reused by index per branch element (array kept in the WeakMap value) and `dataset.i` is rewritten.

### 5.2 Reconcile (replaces `syncDom`)

`syncDom()`:
1. `before = snapRects()` is taken by the caller before the model mutation (map gid -> `{w,h,parentEl}`) for visible leaves with views (<= 4 `getBoundingClientRect` calls).
2. Destroy records for leaves that left the model (`destroyRec`: unobserve tabbar, `Engine.destroyView`, `el.remove()`), create records for new leaves (`makeRec`, as now).
3. `const snap = Engine.snapshotScroll()` (new): returns `Map<viewId, {top, left}>` read from each view's live `surface.scrollTop/Left` BEFORE any DOM move. It is a separate map, not `st`, because `insertBefore` of an existing element detaches its subtree and WebKitGTK/Chromium may fire a `scroll` event with offset 0 whose handler (`st.scrollTop = surface.scrollTop`, engine.js:2299) would overwrite `st`. While `reparenting` is true (set by `Engine.beginReparent()` before step 4, cleared by `Engine.restoreScroll(snap)` after the second restore) the engine's scroll handler returns early and does not touch `st`.
4. `mount(node, parentEl)` recursive, O(groups): the wanted child list of a branch element is `[el(c0), rs0, el(c1), rs1, ...]`. For `k` in order: `if (parentEl.children[k] !== want) parentEl.insertBefore(want, parentEl.children[k] || null)`. Surplus trailing children (old resizers, removed branch elements) are removed. Only elements whose parent or position changed are touched, so a same-direction split moves nothing that already exists.
5. Set `--gr`, `--mw/--mh` (from `minSize`), `data-dir`, resizer ARIA, `applyMax()`, `paintFocus()` (adds `.focused` to the leaf and `.fpath` to every branch containing it).
6. If any existing leaf element changed parent, restore state that DOM detachment loses. Before step 4 record `focusKind`: `'editor'` if `document.activeElement` is a view textarea inside `#groups`, `'find'` if it is the find input, else `'none'`. After step 5: force layout (`groupsEl.getBoundingClientRect()`), call `Engine.restoreScroll(snap)` synchronously (writes `st.scrollTop/Left` from `snap` first, then applies to `surface`), and again in `requestAnimationFrame`, which then clears `reparenting`. Focus: `'editor'` -> `focusEditor()`; `'find'` -> refocus the find input (and keep its selection range); `'none'` -> leave focus alone (tab bar, palette, terminal, rename input are never stolen). Caret, selection and undo are model state (`buf.vs[viewId]`) and are repainted, not lost. The find widget is a child of the active leaf's `.ed-body`: it moves with the active leaf (to the new leaf after a split, see AC6); query/options/open state are module state and unchanged.
7. `relayoutDelta(before)`: for each leaf with a view whose size or parent changed (new leaves included) call `Engine.relayoutView(gid)` (new thin wrapper over `views.get(id).relayout()`) in one `requestAnimationFrame`. Leaves whose rect is unchanged are not relaid out. Resize drags never relayout (as today).

Why moving a node is safe here: the browser drops scroll offsets of a detached subtree and the textarea loses focus, but the engine keeps scroll in `st` and DOM focus is re-requested (steps 3, 6). No view is destroyed or recreated; `Engine.createView` is called only for leaves with `hasView === false` (ensureViews rule). Pending-view rule is unchanged: while `#groups` is hidden (`isVisible()` false) every operation edits the model and tab bars only, `ensureViews()` later iterates `M.groups` (DFS) and creates missing views.

### 5.3 Min sizes and maximize / zen

- Branch element style: `--mw`, `--mh` = `minSize(branch)` in px; CSS `min-width: var(--mw,0); min-height: var(--mh,0)`. Recomputed on every `syncDom`, not on resize.
- Maximize (split.js module variable `maxGid`, unchanged location; `Split.maximized` getter stays): `applyMax()` adds `.collapsed` to every leaf element `!= maxGid` and to every branch element with `!G.containsGroup(branch, maxGid)`; adds `.has-max` to `#groups`. CSS `.groups .egroup.collapsed, .groups .gbranch.collapsed { flex:0 0 0; min-width:0; min-height:0; overflow:hidden; visibility:hidden }` and `.groups.has-max .gresizer { display:none }`, `.groups.has-max .gbranch, .groups.has-max .egroup { min-width:0; min-height:0 }`. Hidden nodes keep their DOM and size 0, so scroll offsets survive (same trick as today). Ancestors of the maximized leaf stay normal and expand.
- Zen mode is CSS only (as today): `.app.zen .egroup:not(.focused), .app.zen .gbranch:not(.fpath)` get the collapsed rule; `.app.zen .gresizer` hidden.
- Maximize/zen policy (one rule, decided): split commands, `splitTabAt` by drag, `moveTabDir` splitting, `flipOrientation` and `equalize` are REFUSED while maximized (notice A: "Restore the maximized group first") or in Zen (notice B, text unchanged from today: "Exit Zen mode to change layout"); `dropContext.canSplit` is false in both states, as today (`!maxGid && !isZen()`). `endMax()` is called only on paths that remain reachable while maximized and change the leaf set: `closeGroup`, the `closeTab` collapse path, `closeUnder` and `restore/teardown` (today's lines 343, 391, 495, 513, 564, 805). It is NOT called from `splitTabAt`, `split` or `flipOrientation` (they refuse first). After every `syncDom` (step 5), if `maxGid` is no longer a leaf id in `M.groups`, set `maxGid = null` (this is the `reindex` rule, expressed in split.js). Tab-level ops (open/activate/rekey) keep `maxGid`; `setActiveGroup` to another leaf while maximized moves the maximize to it (today's line 275).
- Zen with nested layouts: the Zen rules also reset minimums, otherwise `.fpath` branches keep `min-width: var(--mw)` (sum of ALL their leaves) and can overflow while only one leaf is visible: `.app.zen .gbranch, .app.zen .egroup { min-width:0; min-height:0 }`, `.app.zen .egroup:not(.focused), .app.zen .gbranch:not(.fpath) { flex:0 0 0; overflow:hidden; visibility:hidden }`, `.app.zen .gresizer { display:none }`. Playwright check at 900x560 with `h[A, v[B,C]]` and B focused in Zen: `#groups` has no horizontal overflow (`scrollWidth <= clientWidth`) and B's rect fills `#groups`.

## 6. Drop zones

`dropEdges({ n, fromTabs, isSource, leafW, leafH, canSplit = true }): string[]`
```
if (!canSplit) return []
collapses = fromTabs === 1
if (collapses && isSource) return []                 // only tab onto its own edges: no-op
if (n - (collapses ? 1 : 0) + 1 > MAX_GROUPS) return []
out = []
if (fitsSplit(leafW,'h')) out.push('left','right')
if (fitsSplit(leafH,'v')) out.push('top','bottom')
return out
```
`dir` and `cap` parameters are gone; the single-axis restriction is removed. Because of that, with two side-by-side groups and the cursor on the top band of group 2 the zone is `top`, which fixes the reported bug.

`zoneAt(rect, pt, edges, frac)` is unchanged (nearest allowed edge whose band, outer 30%, holds the point; else `center`). New: `zoneAt` also takes an optional 5th argument `deniedEdges`; if the pointer is in a denied band (outer 30%, edge not in `edges`, edge not already the nearest allowed) the result stays `center` but `dropTarget` adds `denied: edge` to the body target. On drop, if `denied` is set, split.js shows a notice: "Maximum of 4 editor groups" (when `n+...>MAX`) or "Not enough room to split here" (otherwise). The drop still behaves as today (center = move into the group, no-op on the source group). This tells the user why nothing split instead of silently moving.

`zoneRect`, `insertIndex`: unchanged. The overlay uses the target's `.ed-body` rect and shows the half the new group takes (kept).

`dropTarget(c, pt)`: unchanged evaluation order (tab bars first, then bodies); bodies come from visible leaves in DFS order and never overlap. `dropContext` in split.js builds, for each visible leaf: `edges = G.dropEdges({n, fromTabs, isSource, leafW, leafH, canSplit})` with `leafW/H` from `rec.el.getBoundingClientRect()`.

`startTabDrag` is kept verbatim: `e.preventDefault()` on pointerdown, `selectstart` blocked during the drag (AbortController `sig`), Escape aborts, `suppressClickUntil`. Only `dropContext`/`drop` change.

## 7. Group commands in split.js

All layout-changing commands are gated by `maxGid`/`isZen()` (notice A / notice B, section 5.3). Each mutating command follows the same recipe: `before = snapRects()`, mutate model, `layoutChanged()`, `syncDom()`, render affected tab bars, `showActive` for affected leaves, `relayoutDelta(before)`, `focusEditor()`, `opts.onChange()`.

7.1 `split(dir)` (palette Split Right/Down, Ctrl+\\): active leaf only; error order: no active tab -> "Open a file first"; `canSplitLeaf` -> `'max'`: "Maximum of 4 editor groups", `'room'`: "Not enough room for another group". The leaf size is `rec.el.getBoundingClientRect()`.

7.2 `splitTabAt(from, id, target, edge)`: wraps `G.splitTabAt`; `single` is silent, `max` shows the max notice, anything else "Cannot split here". The new leaf gets a view via `ensureViewsNow(rec, from)` (copies caret/scroll from the source view), the source view drops the tab (`Engine.closeIn`). No `endMax()` here: the command was refused earlier while maximized (section 5.3).

7.3 `moveTabTo` (tab bar / center drops): as today. `moveTabNext()`: DFS next group (`G.cycleGroup`), a lone group splits right (as today, uses `canSplitLeaf`).

7.4 New `moveTabDir(edge)`: `to = G.neighbor(M, active, edge, domRects())`. If found: `moveTabTo(active, to, id, -1)`. If not found: split off a new group on that edge when the group has >= 2 tabs and `canSplitLeaf` allows (`splitTabAt(active, id, active, edge)`); otherwise notice "Nothing to move" / the capacity notice.

7.5 New `focusDir(edge)`: `neighbor` -> `setActiveGroup(gid, {focus:true})`; none -> silent no-op. While maximized or zen: notice "Restore the maximized group first" / no-op (hidden leaves have zero rects).

7.6 `closeGroup`, `closeTab` collapse paths call `G.removeGroup`/`closeGroup`, then `syncDom()`; the receiving leaf is re-rendered and `showActive` is called for it.

7.7 `equalize()` (palette "Equalize Group Sizes"): `G.equalizeAll`, `applyRatios()`. `grow/shrink` (palette): act on the boundary of the active leaf's DIRECT parent branch: boundary index `i` if the leaf is not the last child, else `i-1` (sign flipped); step 64px, mins from `minSize(child)`. A leaf with no parent: no-op. This limits grow/shrink to the parent's axis (documented).

## 8. Session

### 8.1 Schema v3 (written going forward)

```
{ "version": 3,
  "tree": Node,                  // Node = leaf {tabs:[path], active:int} | branch {dir:'h'|'v', children:[Node], ratios:[number]}
  "activeGroup": int,            // index in DFS leaf order of `tree` as written
  "tabs": [...], "activeTab": int,        // active group's tabs, for old builds (Rust struct requires `tabs`)
  "groups": [{tabs,active}...],           // flat DFS list, downgrade compatibility only
  "dir": "h"|"v", "ratios": [...] }       // root branch dir/ratios if root is a branch with only leaf children, else 'h' + equal ratios
```
Tabs are project-root paths as today. Active is an index into that leaf's `tabs`.

### 8.2 Loader `fromSession(raw) -> desc` (never throws)

`desc = { tree: DescNode, activeGroup: int }` with `DescNode` = `{tabs, active}` | `{dir, children, ratios}`. Order of attempts, first that yields >= 1 leaf wins:
1. v3: `raw.tree` is a plain object. Parse recursively with limits: depth <= 8, total nodes <= 64, each `tabs` array <= 10,000 entries (`cleanTabs`: strings, non-empty, deduped per leaf). Leaf with no valid tabs: dropped. Branch: `dir` must be `'h'` or `'v'`; `children` entries that are not objects are skipped; a branch with 0 children is dropped; ratios kept iff `children` had no dropped/skipped entries and `normalizeRatios` accepts them, else equal. Result passes through `normalize` (collapses single-child branches, merges same-direction nesting). More than 4 leaves: extra leaves (DFS order after the 4th) merge their tabs into the 4th, their ratios vanish. `activeGroup`: index into the RAW DFS leaf order (dropped leaves counted), mapped to the surviving leaf (merged -> the 4th), fallback 0. A structurally invalid tree (non-object root, bad `dir`, depth/node limits exceeded) is "corrupt": step 4 applies to it.
2. v2: `raw.groups` non-empty array: existing parsing (keep the current `fromSession` code for `dropped`, `merged`, `ratios`, `dir`) producing `{groups, ratios, dir, activeGroup}`, then `flatToTree`: 1 group -> leaf; n groups -> `{dir, children: leaves, ratios}`.
3. v1: `raw.tabs`/`raw.activeTab` -> one leaf (existing logic, `active` resolved through the path so a bad `activeTab` falls back to 0).
4. Corrupt tree (v3 file whose `tree` failed step 1): first try step 2 on `raw.groups` when it is a non-empty array (v3 also writes the flat downgrade list, which keeps the group structure); only when that yields no leaf, `gatherTabs(raw.tree)` walks the raw tree breadth-first with the same limits (any object's `tabs` array, in DFS order), dedups, and returns ONE leaf with those tabs; if that is empty, falls through to 2/3 above; if all fail: one empty leaf. Active index: 0.

`fromDesc(desc) -> Model` builds leaves with ids `g1..gN` assigned in DFS order, `seq = N+1`, `activeGroup` from the index (clamped), then `normalize` + `reindex`. `toSession(m)` writes the v3 document of 8.1. `pruneMissing(m, existsSet)` runs after `fromDesc`; empties are removed with `removeGroup`.

Restore flow (app.js `restoreSession`) is unchanged: it maps tabs through `remap` over `desc` — the mapping loop currently reads `desc.groups`; it must walk `desc.tree` leaves instead (helper `G.mapDescTabs(desc, fn)`, pure, tested). Each file is read once; failures only skip that tab. `Split.restore(desc, loaded)` then `teardown()`, `fromDesc`, `pruneMissing`, `syncDom`, `ensureViews` (views only created when `#groups` is visible).

### 8.3 Rust (`src-tauri/src/lib.rs`)

Required: serde ignores unknown fields, so without a field the `tree` would be dropped on `save_session`. Add to `SessionData`
```
#[serde(default, skip_serializing_if = "serde_json::Value::is_null")]
pub tree: serde_json::Value,
```
(raw JSON, validated only by groups.js, same philosophy as `groups`). No command signature change, no new command, `capabilities` untouched. New tests in the existing `mod tests`: v3 round-trips byte-equal as JSON `Value`; v2 file still loads and does not gain a `tree`; garbage `tree` (number, array) does not break deserialization (it deserializes as `Value`). Verify with `/home/tensanq/.cargo/bin/cargo check -j4` and `cargo test --lib -j4` in `src-tauri/`.

## 9. Toggle Layout Orientation (decision: keep, redefine as "rotate the active group's container")

`flipOrientation(m, gid)`: `p = parentOf(leaf gid)`. No parent -> `{error:'single'}`, notice "Only one editor group". Otherwise work on a deep clone: flip `dir` of `p.parent` AND of every branch below it (transpose, so the shape is preserved), then `normalize` (by I3 the flipped branch now has the grandparent's direction, so it is spliced into the grandparent; if it is the root nothing merges). If `fits(clone, areaW, areaH)` fails (`areaW/areaH` come from `groupsEl.getBoundingClientRect()` in split.js; if the size is unknown, i.e. `<= 0` or non-finite because the screen is hidden, the check is skipped, like `canSplitLeaf`) -> `{error:'room'}`, notice "Not enough room for this layout", model untouched. Else adopt the clone's `root` (leaf objects are shared with the clone, so ids/tabs are intact) and `reindex`. Examples: `h[A,B]` -> `v[A,B]` (identical to today's two-group behavior); `h[A, v[B,C]]` with B active -> `h[A,B,C]`; with A active -> `v[A, h[B,C]]`.
Why not remove it: with a tree it is the only way to change a layout without drag; the old behavior is a special case. Palette description changes to "Rotate the active group's split (side by side <-> stacked)". Resizing state: ratios are preserved per branch (spliced branches multiply by the parent share).

## 10. Resizers

Element per sibling pair in each branch: `.gresizer` (`tabindex=0`, `role=separator`, `aria-orientation` = vertical for `h` branches, horizontal for `v`; `aria-valuenow` = percent of child `i`). Styles are the existing ones with the selector `.groups[data-dir="h"] > .gresizer` replaced by `.gbranch[data-dir="h"] > .gresizer` (and `v`).
- Pointer: `startResize(e, handle, branch, i)`. On down: `sizes = children el rects along the axis`, `mins = children.map(c => axisMin(minSize(c)))`. Moves: `last = G.resizeBoundary(sizes, i, delta, mins)`, set `--gr` on all children of THIS branch from `px/total`. On end: `G.setBranchRatios(branch, G.ratiosFromPx(last))`, `updateAria()`, `layoutChanged()`. Listeners on the handle with an `AbortController` (kept: `pointermove/up/cancel/lostpointercapture`). No relayout, no DOM restructure during a drag.
- Keyboard: arrows along the branch axis (16px, Shift 64px) call `resizeBy(branch, i, d)`; Enter and double-click call `G.equalize(m, branch)` for that branch only; Home/End not added.
- A resizer inside a collapsed (maximized) branch is hidden by CSS; resizers never appear for a branch of one child (I2).

## 11. Keyboard decisions

| Binding | Action | Notes |
|---|---|---|
| `Ctrl+\` | Split right (active group) | unchanged |
| `Ctrl+Shift+\` | Move tab to next group | unchanged (not Split Down) |
| `Ctrl+1..4` | Focus group N | N = DFS order (reading order for alternating trees) |
| `F6` / `Shift+F6` | Next / previous group (DFS cyclic) | unchanged |
| `Ctrl+Alt+Arrow` (⌘⌥Arrow on macOS) | Focus neighbour group by geometry | new, see below |
| Palette | Focus Group Left/Right/Up/Down, Move Tab to Left/Right/Up/Down Group, Equalize, Rotate Orientation | new/changed entries |

Why `Ctrl+Alt+Arrow`: every plain-arrow family is taken inside the editor. `Alt+Up/Down` move line, `Shift+Alt+Up/Down` duplicate, `Ctrl+Shift+Arrow` extends selection by word, `Alt+Left/Right` is history navigation in WebKitGTK, `Ctrl+K` is the palette (a Ctrl+K chord, as VS Code uses, would add latency to the palette). Honest caveat: GNOME, Cinnamon, XFCE and MATE bind `Ctrl+Alt+Arrow` to workspace switching by default, so on those desktops the key may never reach the webview. `Ctrl+Alt+Shift+Arrow` is worse (move window to workspace), Super is the window manager's. No arrow chord is free on every Linux desktop, so the design adds the palette entries (always work), keeps `Ctrl+1..4`/`F6` as the guaranteed keyboard path, and binds `Ctrl+Alt+Arrow` as best effort (free on Windows, macOS and KDE). Move Tab to Left/Right/Up/Down Group has palette entries only (no key), as requested.

Wiring details (checked against code):
- app.js 1622: the group block is guarded by `!e.altKey`; add a separate branch before it: `state.screen === 'editor' && mod && e.altKey && !e.shiftKey && !e.getModifierState?.('AltGraph') && /^Arrow(Left|Right|Up|Down)$/.test(e.key)` -> `preventDefault`, `Split.focusDir(edge)`.
- engine.js textarea keydown (line ~1944) handles `ArrowLeft/Right/Up/Down` before checking modifiers, so it would move the caret first. Add at the top of that handler: `if (mod && e.altKey && !e.shiftKey && !e.getModifierState?.('AltGraph') && k.startsWith('Arrow')) return;` (on Windows/Linux layouts AltGr reports `ctrlKey && altKey`; the AltGraph guard keeps caret movement for those layouts in both places) (no `preventDefault`, no `stopPropagation`; the event then bubbles to the window listener). Alt+Up/Down line editing is untouched because those require `!mod`.
- Terminal passthrough list (`terminal.js` `passThrough`) is NOT extended: Ctrl+Alt+Arrow stays with the shell (readline word moves), so `termtest.js` expectations stay the same plus one new negative assertion for `Ctrl+Alt+ArrowLeft`.
- Shortcut tables (app.js lines 68/80) get `focusDir` display text `Ctrl Alt ←↑↓→` / `⌘⌥ ←↑↓→`.
- Palette actions are generated in the existing `Object.fromEntries` block (app.js ~1251) by adding rows `['focusLeft','focusLeft']...` mapped to new `Split` methods.

## 12. Performance and listener cleanup

- Single group: `#groups > .egroup`, no branch element, keydown path untouched (the new engine early-return costs one boolean test). Re-check with the median keydown measurement of `/tmp/extra_e2e.js` (2.8 ms baseline).
- All tree functions are recursive walks over <= 4 leaves / <= 3 branches; no caches except `m.groups`. `parentOf` is a walk, no parent pointers (avoids stale pointers, JSON-cloning problems).
- DOM: `syncDom` touches only changed positions; `relayoutDelta` relays out only leaves whose rect/parent changed.
- Listener ownership: leaf and branch elements, resizers and tab elements own element-level listeners that die with the element (`destroyRec` removes `rec.el`; branch elements are removed in `mount`). Window/document listeners exist only inside `startTabDrag` (one `AbortController`, aborted in `finish`) and during a resize drag (listeners on the handle with an `AbortController`). `tabsRO` observes each tabbar and `unobserve`s in `destroyRec`. Engine views use their own AbortController (`destroy()` aborts). Verification: Playwright monkey-patches `EventTarget.prototype.addEventListener/removeEventListener` (counting by target, type, handler, honoring `signal`) and asserts net zero live listeners on window/document and an unchanged DOM node count after 50 cycles of split, drag-split, resize drag, close.
- `Split.debugTree()` (read-only, used by tests): returns `{model: nested leaf ids/dirs, dom: nested from data-g/data-dir}` so Playwright can assert DOM mirrors the model.

## 13. Error handling

| Operation | Failure | Class | Caller gets | Log |
|---|---|---|---|---|
| `splitGroup` | missing id, no active tab, max groups | recoverable | `{error}` | none; split.js shows a notice |
| `canSplitLeaf` | no room | recoverable | `'room'` | none; notice |
| `splitTabAt` | missing, single, max | recoverable | `{error}`; model unchanged (all checks run before any mutation) | none |
| `removeGroup` on last leaf | invalid | recoverable | `{removedGid:null}` | none |
| `flipOrientation` | single / room | recoverable | `{error}`, model untouched (works on a clone) | none |
| `fromSession` / `fromDesc` | any shape | never throws | fallback chain of 8.2 | none |
| `Engine.showIn` fails in `showActive` | buffer vanished | recoverable | tab removed, notice "Could not show that file" (unchanged) | `console.warn` from engine (unchanged) |
| `save_session` invoke fails | disk | recoverable | swallowed (`.catch(()=>{})`, as today) | none |
| `Engine.createView` returns false | host missing | recoverable | `hasView` stays false; retried by next `ensureViews` | none |
| invariant violation (bug) | `validate` non-empty | fatal in tests; in the app only when `window.__TENCODE_DEBUG` | `console.error` with violations | console.error |

Input validation (trust boundary = session file and DOM geometry): session fields as in 8.2 (all optional, wrong types fall back, size limits stated); geometry numbers must be finite and > 0 or the capacity check treats the size as unknown; `resizeBoundary` ignores non-finite deltas; `splitTabAt` validates that `id` is in the source group. Enforcement layers: structural invariants (I1-I5) live in groups.js (pure, one place, tested); CSS enforces min sizes visually; split.js only gates user commands with `canSplitLeaf`/`dropEdges` and shows notices.

## 14. Risks

1. Scroll/focus loss when a leaf is re-parented (wrapping a leaf in a new branch, hoisting on collapse). Mitigation: snapshot before, restore after, plus rAF repeat; Playwright asserts `scrollTop`, caret position and that focus is back on the textarea. If a WebKitGTK difference shows up in `cargo tauri dev` (not testable here), fall back is `Engine.restoreScroll()` already called on every show. A Playwright assertion uses a scrolled view that is wrapped (split of a sibling) and hoisted (closing a sibling) and checks `scrollTop` equal before/after in both the synchronous and the next-frame state.
2. CSS min-size resolution in nested flex differs from `solveSizes` in rare cases (rounding). `solveSizes` is only used for tests, restore clamping and neighbor tests with a tolerance (`GAP_EPS`); live decisions use DOM rects.
3. Session downgrade: older builds read `groups/dir/ratios` (flat approximation) so tabs are never lost.
4. `Ctrl+Alt+Arrow` may be swallowed by the desktop (section 11); palette entries cover it.
5. Hoisting on collapse changes sizes of siblings proportionally (ratios multiply). Accepted; matches VS Code.
6. A leaf has `min-height: 160px` even in the lone-group case (before: only in stacked layouts). The editor area is already >= 250px in the 900x560 minimum window with the panel open, so nothing clips. Noted in gotchas.
7. Capacity with the terminal panel open can hide top/bottom zones at small window heights (324px needed). Surfaced by the denied-zone notice (section 6).

## 15. Testability

Unit (Node, `tools/splittest.js`, pure): tree split/flatten/wrap, collapse/hoist/splice, ratios, `normalize` idempotence, `minSize`, `solveSizes`, `layout`, `canSplitLeaf`, `fitsSplit` boundaries (483/484, 323/324), `dropEdges` in mixed layouts including the exact user case, `dropTarget` with denied band, `neighbor` (grids, T-shapes, ties, collapsed), `splitTabAt` with source collapse in every sibling arrangement, `flipOrientation`, `clampToRect`, session v1/v2/v3/corrupt, `mapDescTabs`, 500+ seeded random op sequences with `validate` after each op, tab multiset conservation.
Integration (Playwright, browser mock + Tauri stub as in `.agents/tasks/split-editor/verification.md`, scripts under `/tmp`, not in repo, windows 1240x800 and 900x560): DOM mirrors model, user case drag, overlay geometry, views preserved (spy on `Engine.createView`), scroll/caret/find preserved after wrap and hoist, resizers (pointer, keyboard, dblclick per branch), maximize/zen with nested layout, session round trip, listener leak counts, keyboard (Ctrl+1..4, F6, Ctrl+Alt+Arrow, terminal passthrough still blocks it).
Not testable here: real WebKitGTK behavior and desktop-level shortcut capture (listed in verification as unverified).

## 16. Files touched

`web/groups.js` (rewrite of model/layout/drop/session, keep UMD), `web/split.js` (records unchanged; syncDom/mount, commands, resizers, dropContext, session glue, new `focusDir`, `moveTabDir`, `debugTree`), `web/engine.js` (add `snapshotScroll`, `relayoutView`, `restoreScroll(viewId?)`, early return for Ctrl+Alt+Arrow; nothing else), `web/app.js` (palette entries, shortcut text, keydown branch, `restoreSession` uses `mapDescTabs`, `Split.init` unchanged), `web/index.html` (remove `data-dir` on `#groups`), `web/layout.css` (group/branch/resizer/collapsed/zen rules), `web/components.css` (`.egroup:not(.focused)` rules stay; `.drop-ind` unchanged), `web/terminal.js` (no change; test addition only), `src-tauri/src/lib.rs` (`tree` field + tests), tools `splittest.js`, `termtest.js`, docs `README.md`, `TASKS.md`, `.kiro/steering/project.md`, `.kiro/steering/gotchas.md`. `viewsync.js`, `synctest.js`: no change (run unchanged).

## 17. Responses to design review (iteration 2)

1. Scroll restore (MEDIUM): addressed. `snapshotScroll()` returns a separate `Map<viewId,{top,left}>`; the engine scroll handler ignores events while `reparenting`; `restoreScroll(snap)` writes `st` from the map before applying, sync and in rAF. Playwright assertion with a synthetic offset-0 scroll event (tasks D1).
2. Existing splittest migration (MEDIUM): addressed in new task A0 (baseline 22 tests, `mk`/`invariants` rewrite, port-or-replace table for removed exports, count check).
3. Zen minimums (MEDIUM): addressed in 5.3 (reset min-width/min-height on `.gbranch`/`.egroup` in Zen) and a 900x560 nested-Zen check (tasks C1).
4. Maximize location (MEDIUM): addressed. `maxGid` stays in split.js; `m.max/setMax/toggleMax/visibleGroups` removed from groups.js. One policy in 5.3: split, drag-split, flip and equalize are refused while maximized (notice A) or in Zen (notice B, unchanged text); `endMax()` only on close/collapse/restore paths and removed from 7.2. New task D0.
5. AC6 find widget (MEDIUM): addressed by rewording AC6 (state unchanged, widget parented to the active leaf; both cases tested).
6. `flipOrientation` area size (LOW): addressed in section 9 (from `groupsEl.getBoundingClientRect()`, skipped when unknown).
7. Corrupt tree vs `groups` (LOW): addressed in 8.2 step 4 and tasks A5/D5.
8. AltGr (LOW): addressed in section 11 (engine early return and app.js branch) and tasks C2/E1.
9. Focus restore (LOW): addressed in 5.2 step 6 (`focusKind` rule).
