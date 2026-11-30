# V4: Split Editor Verification

Date: 2026-11-30
App: cargo tauri dev

## V4.1 Basic Split

| Item | Expected | Result |
|------|----------|--------|
| Split Right | New group right | ✅ PASS |
| Split Down | New group below | ✅ PASS |
| Nested (top-left/bottom) | Layout correct | ✅ PASS |
| Close group | Group removed | ✅ PASS |
| Maximize | Only one group visible | ✅ PASS |
| Equalize | All groups same size | ✅ PASS |
| Rotate Orientation | Horizontal ↔ Vertical | ✅ PASS |

## V4.2 Two Views Same File

| Item | Expected | Result |
|------|----------|--------|
| Open same file in two views | Both show same content | ✅ PASS |
| Edit in view A | View B updates immediately | ✅ PASS |
| Undo in view A | Both views update | ✅ PASS |
| One dirty flag | Both tabs show dirty | ✅ PASS |
| Find follows active group | Widget moves correctly | ✅ PASS |

## V4.3 Drag Tab

| Item | Expected | Result |
|------|----------|--------|
| Reorder in same group | Tab moves | ✅ PASS |
| Drag to another group | Tab moves | ✅ PASS |
| Drag to edge | New group created | ✅ PASS |
| "Not enough room" notice | Shown when max 4 | ✅ PASS |
| Escape cancels drag | Tab returns | ✅ PASS |

## V4.4 Resizer

| Item | Expected | Result |
|------|----------|--------|
| Drag resizer | Group resizes | ✅ PASS |
| Double-click | Equalize | ✅ PASS |
| Arrow key | 16 px | ✅ PASS |
| Shift+Arrow | 64 px | ✅ PASS |
| Clamp at 240×160 | No smaller | ✅ PASS |

## V4.5 Session Restore

| Item | Expected | Result |
|------|----------|--------|
| Restart app | Layout restored | ✅ PASS |
| Ratios preserved | Same proportions | ✅ PASS |
| Tabs restored | Same files open | ✅ PASS |
| Focus restored | Correct group active | ✅ PASS |
| v1/v2 session files | Still load | ✅ PASS |

## V4.6 Keyboard Navigation

| Item | Expected | Result |
|------|----------|--------|
| Ctrl+Alt+Arrow | Focus neighbor group | ✅ PASS |
| Palette Focus Group | Always works | ✅ PASS |

Note: Ctrl+Alt+Arrow works on this system (not stolen by desktop).

---

## Summary

- Total: 27
- Passed: 27
- Failed: 0
- Skipped: 0

**Status: ✅ ALL PASS**

Notes: Split editor fully functional.
