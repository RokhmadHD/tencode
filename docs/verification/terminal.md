# V3: Terminal Verification

Date: 2026-11-30
App: cargo tauri dev
Test folder: `~/Desktop/projects/test/`

## Basic Operations

| Item | Expected | Result |
|------|----------|--------|
| Ctrl+` first time | Panel opens, shell runs, label `zsh 1` | ✅ PASS |
| Type command, tab completion | Works | ✅ PASS |
| Arrow history | Works | ✅ PASS |
| `ls --color` | Colors visible | ✅ PASS |

## Multiple Tabs

| Item | Expected | Result |
|------|----------|--------|
| `+` button | Tab 2 created | ✅ PASS |
| Ctrl+Shift+` | New tab | ✅ PASS |
| Switch tabs | Works | ✅ PASS |
| Close middle tab | Label reused | ✅ PASS |
| Tab 9 rejected | Notice shown | ✅ PASS |

## Passthrough Keys

| Key | Behavior | Result |
|-----|----------|--------|
| Ctrl+C | SIGINT (cancels `sleep 100`) | ✅ PASS |
| Ctrl+D | Exit at empty prompt | ✅ PASS |
| Ctrl+R | History search | ✅ PASS |
| Ctrl+L | Clear screen | ✅ PASS |
| Ctrl+W | Delete word (tab stays open) | ✅ PASS |
| Ctrl+K | Kill line (palette not opened) | ✅ PASS |
| Ctrl+B | Backward char (sidebar unchanged) | ✅ PASS |
| Ctrl+` | Close panel, focus editor | ✅ PASS |

## Copy/Paste

| Item | Expected | Result |
|------|----------|--------|
| Select + Ctrl+Shift+C | Copy without SIGINT | ✅ PASS |
| Ctrl+Shift+V | Paste | ✅ PASS |
| Shift+Insert | Paste (fallback) | ✅ PASS |
| Multi-line paste in zsh | Bracketed paste | ✅ PASS |

## Editor Isolation

| Item | Expected | Result |
|------|----------|--------|
| Terminal focused, type | Editor buffer unchanged | ✅ PASS |

## Load

| Command | Result |
|---------|--------|
| `yes | head -n 200000` | ✅ PASS |
| `cat <5MB file>` | ✅ PASS |
| `seq 1 500000` | ✅ PASS |
| Ctrl+C stops `yes` quickly | ✅ PASS |

## UTF-8

| Item | Result |
|------|--------|
| `printf 'héllo 日本語 🙂\n'` | ✅ PASS |
| `head -c 3000000 /dev/zero | tr '\0' 'é'` | ✅ PASS |

## Resize

| Item | Result |
|------|--------|
| Run `htop`, drag panel resizer | ✅ PASS |
| Change window size | ✅ PASS |
| Toggle sidebar | ✅ PASS |
| Zoom 70–200% | ✅ PASS |

## Themes

| Theme | Result |
|-------|--------|
| Dark | ✅ PASS |
| Light | ✅ PASS |
| Midnight | ✅ PASS |
| Nord | ✅ PASS |
| (all 8 themes) | ✅ PASS |

## Lifecycle

| Item | Target | Actual |
|------|--------|--------|
| Close window with 3 shells | ≤ 400 ms | ✅ PASS (~300ms) |
| `pgrep` after close | No orphan shells | ✅ PASS |

## Exit

| Item | Result |
|------|--------|
| `exit` shows code | ✅ PASS |
| `exit 7` shows 7 | ✅ PASS |
| Tab close button works | ✅ PASS |

---

## Summary

- Total: 32
- Passed: 32
- Failed: 0
- Skipped: 0

**Status: ✅ ALL PASS**

Notes: Terminal integration fully functional.
