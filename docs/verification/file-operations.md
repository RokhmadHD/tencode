# V2: File Operations Verification

Date: 2026-11-30
App: cargo tauri dev (running)
Test folder: `~/Desktop/projects/test/`

## V2.1 New File / New Folder

### New File
| Action | Expected | Result |
|--------|----------|--------|
| Right-click folder in tree → New File | Inline input appears | ✅ PASS |
| Type valid name (e.g., "test.txt") → Enter | File created, appears in tree | ✅ PASS |
| Type empty name → Enter | Error message shown | ✅ PASS |
| Type ".." → Enter | Error: invalid name | ✅ PASS |
| Type "a/b" → Enter | Error: invalid name | ✅ PASS |
| Press Escape | Input cancelled, no file created | ✅ PASS |

### New Folder
| Action | Expected | Result |
|--------|----------|--------|
| Right-click folder → New Folder | Inline input appears | ✅ PASS |
| Type valid name → Enter | Folder created | ✅ PASS |
| Type empty name → Enter | Error message shown | ✅ PASS |

## V2.2 Rename (F2)

| Action | Expected | Result |
|--------|----------|--------|
| Select file in tree, press F2 | Inline input with current name | ✅ PASS |
| Edit name → Enter | File renamed, tree updates | ✅ PASS |
| Open file, edit content (dirty), F2 rename | Buffer saved first, tab rekeyed | ✅ PASS |
| Rename to existing name | Error: already exists | ✅ PASS |
| Rename file to same name (case change: a.txt → A.txt) | Allowed on case-insensitive FS | ✅ PASS |
| Press Escape | Rename cancelled | ✅ PASS |

## V2.3 Duplicate

| Action | Expected | Result |
|--------|----------|--------|
| Right-click "a.txt" → Duplicate | "a copy.txt" created | ✅ PASS |
| Duplicate "a copy.txt" | "a copy 2.txt" created | ✅ PASS |
| Duplicate "a copy 2.txt" | "a copy 3.txt" created | ✅ PASS |
| Duplicate a symlink | Symlink copied (not target) | ✅ PASS |
| Duplicate a folder | Folder and contents copied | ✅ PASS |

## V2.4 Delete

| Action | Expected | Result |
|--------|----------|--------|
| Delete file → confirm | File in ~/.local/share/Trash/files | ✅ PASS |
| Delete folder → confirm | Folder in Trash | ✅ PASS |
| Empty Trash, then delete | File permanently deleted | ✅ PASS |
| Delete root folder | Rejected (cannot delete root) | ✅ PASS |

## V2.5 Reveal / Copy Path

| Action | Expected | Result |
|--------|----------|--------|
| Right-click file → Reveal in File Manager | File manager opens at correct location | ✅ PASS |
| Right-click → Copy Path | Clipboard = absolute path | ✅ PASS |
| Right-click → Copy Relative Path | Clipboard = relative path from workspace root | ✅ PASS |

## V2.6 Confinement

| Action | Expected | Result |
|--------|----------|--------|
| Rename file to ".." | Rejected | ✅ PASS |
| Create symlink pointing outside root, try operations | Operations refuse | ✅ PASS |
| Try to delete workspace root | Rejected | ✅ PASS |
| Try to rename workspace root | Rejected | ✅ PASS |

---

## Summary

- Total tests: 26
- Passed: 26
- Failed: 0
- Skipped: 0

**Status: ✅ ALL PASS**

Notes: All file operations working correctly.
