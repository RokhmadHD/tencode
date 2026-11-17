# TenCode — Export Session ZCode

Session: `sess_78d1b8f6-b6ff-402f-8d93-0f8a9b24521d` — *TenCode Minimal Dark Code Editor UI*

Workspace: `~/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3`

Diekspor: 2026-11-17 · hanya teks user & assistant (tool calls ada di JSONL mentah)


---


## 👤 User — 2026-11-16 22:18

## ROLE

You are a senior product designer and front-end engineer who specializes in developer tools (think Zed, Linear, Arc, Raycast). You design with restraint: every pixel must earn its place.

## PROJECT

Design the complete UI of **"TenCode"** (working name), a lightweight desktop code editor built with **Tauri (Rust backend) + web frontend**. It is a faster, calmer alternative to VS Code. Core idea: **the code is the hero, the chrome disappears.**

Design pillars:
1. **Minimal** – no visual noise, no decorative borders, no gradients on chrome.
2. **Aesthetic** – calm, cohesive, premium feel. Soft contrast, generous spacing, one accent color.
3. **Dark** – the UI must be cheap to render: no heavy blur, no big shadows, no animated backgrounds. CSS only, no UI framework runtime.
4. **Keyboard-first** – every action reachable from a command palette.

## DELIVERABLE

A **static but interactive HTML mockup** (single `index.html` + `styles.css` + `app.js`, vanilla, no build step) of the main window, showing realistic content (a Rust file open, with syntax highlighting done via hand-written spans).

Include these screens/states (switchable via a small hidden dev toggle or keyboard shortcut):
1. **Main editor view** (default)
2. **Command palette** open (`Ctrl+K` / `Ctrl+Shift+P`)
3. **Quick file open** (`Ctrl+P`)
4. **Sidebar collapsed / Zen mode** (`Ctrl+B`, `Ctrl+Shift+Z`)
5. **Integrated terminal panel** open (`Ctrl+\``)
6. **Search in project** panel
7. **Settings** (simple, single column, with theme switcher)
8. **Welcome / empty state** (no folder opened)

## LAYOUT SPEC

Window: custom titlebar (frameless Tauri window), min size 900×560.

- **Titlebar (36px):** draggable region. Left: window controls (macOS-style dots on mac, minimal icons on Win/Linux). Center: project name · current branch, muted. Right: nothing or one icon (command palette hint). No menu bar; menus live in the command palette.
- **Activity rail (44px wide):** icons only (Files, Search, Git, Extensions, Settings at the bottom). Stroke icons 1.5px, 18px size. Active item = accent color icon + 2px left indicator. No labels, tooltips on hover.
- **Sidebar (240px, resizable, collapsible):** file tree. Row height 26px. Indent guides very faint. Folder chevrons small. File icons monochrome by default (only tinted on hover/active) to keep the tree calm. Git status shown as a small colored dot, not letters.
- **Editor area:**
  - **Tabs (34px):** flat, no borders. Active tab = brighter text + 1px accent underline. Close button appears on hover. Modified indicator = small dot.
  - **Breadcrumb (24px):** very muted, path > symbol.
  - **Code view:** line numbers muted, current line number brighter, current line highlight extremely subtle. Font size 13.5px, line-height 1.65. Left padding 16px. Minimap OFF by default (optional toggle).
  - Indent guides faint, bracket pair highlight subtle, selection soft accent at ~25% opacity.
- **Bottom panel (resizable, hidden by default):** tabs for Terminal / Problems / Output. Same flat style as editor tabs.
- **Status bar (22px):** left: branch, sync, errors/warnings count. Right: cursor position, indentation, encoding, language, a tiny "ready" dot. Text 11.5px, muted. Background = same as editor (no colored bar).

## COMMAND PALETTE SPEC

Centered floating panel, width 560px, top offset ~15% of the window. Rounded 12px, 1px subtle border, soft single shadow. Input has no visible box, large 15px text. Results are rows with icon, title, muted description, and right-aligned keybinding chip. Highlighted row = subtle fill + accent left bar. Group headings tiny uppercase muted. Fuzzy-match characters highlighted in accent color.

## DESIGN TOKENS (use CSS variables only)

Provide **3 themes** via `[data-theme]` on `<html>`:

**1. Lumen Dark (default)** – warm neutral, not pure black
- `--bg-app: #141414`
- `--bg-editor: #181818`
- `--bg-sidebar: #131313`
- `--bg-elevated: #1f1f1f`
- `--border: #ffffff0d` (barely visible)
- `--text: #d8d8d4`
- `--text-muted: #7c7c78`
- `--text-faint: #4a4a47`
- `--accent: #e8b86d` (soft amber)
- `--selection: #e8b86d40`

**2. Lumen Light** – paper-like
- `--bg-editor: #fbfaf7`, `--bg-sidebar: #f4f2ed`, `--text: #2b2b28`, `--accent: #b5651d`

**3. Lumen Midnight** – cool blue-gray
- `--bg-editor: #0f1419`, `--text: #cdd6e0`, `--accent: #7aa2f7`

Syntax colors: desaturated, max 6 hues, all legible at AA contrast. Keywords = accent-ish, strings = soft green, numbers = soft orange, comments = muted italic, types = soft teal, functions = soft blue/yellow, punctuation = muted.

Other tokens:
- Spacing scale: 4 / 8 / 12 / 16 / 24
- Radius: 6px (controls), 12px (floating panels)
- Fonts: UI = `Inter`, system fallback. Code = `JetBrains Mono`, fallback `ui-monospace`. Ligatures on.
- Motion: only 120–160ms ease-out on opacity/transform for palette, panels, hover. Respect `prefers-reduced-motion`.
- Shadows: exactly one level, used only on floating elements.

## ICONS

Use inline SVG, Lucide-style (1.5px stroke, round caps). No icon font, no external CDN.

## SAMPLE CONTENT

Open file: `src/main.rs` (≈40 lines of realistic Rust: `use`, `struct`, `impl`, `async fn`, `match`, comments, a string, a macro, a lifetime). Tree: a believable Rust/Tauri project (`src-tauri/`, `src/`, `Cargo.toml`, `tauri.conf.json`, etc.). 3 tabs open, one with a modified dot. Status bar with Rust language label and `Ln 24, Col 17`.

## TAURI-READINESS CONSTRAINTS

- Layout must use CSS grid/flex only; titlebar uses `data-tauri-drag-region`.
- Zero external network requests at runtime (fonts bundled locally, note the file names expected).
- Structure the code so the editor surface is a single replaceable component (`#editor-surface`), because a real engine (CodeMirror 6, chosen for being far lighter than Monaco) will be mounted there later.
- Separate concerns cleanly: `tokens.css` (variables), `layout.css`, `components.css`, `app.js` (state + keybindings). Comment where Rust commands (`invoke('read_file')`, `invoke('list_dir')`, etc.) will plug in.

## ANTI-GOALS (do NOT)

- No purple-to-blue gradients, glassmorphism, neon glows, or glow shadows.
- No colorful activity-bar badges, no big colored status bar.
- No emoji in the UI.
- No dense toolbar rows, no breadcrumb-heavy header, no duplicate controls.
- No generic "AI dashboard" look.

## OUTPUT FORMAT

1. Short rationale (max 8 lines) explaining the key design decisions.
2. Full code for every file, each in its own code block with the filename as heading.
3. A final checklist of the 8 screens and how to trigger each one.
4. A short list of "next steps" for wiring it into Tauri.

Quality bar: it should look like a product that could ship, screenshot-ready on first render.


## 🤖 Assistant — 2026-11-16 22:35

Empty workspace — I'll build the mockup at the root. Writing the five files now, starting with the markup.


## 🤖 Assistant — 2026-11-16 22:38

Now the design tokens and layout shell:


## 🤖 Assistant — 2026-11-16 22:40

Now the state machine and interactions:


## 🤖 Assistant — 2026-11-16 22:41

The palette render function came out messy from the draft — cleaning it up before verification:


## 🤖 Assistant — 2026-11-16 22:43

Let me read the actual file region to match it exactly:


## 🤖 Assistant — 2026-11-16 22:43

JS is clean. Now visual verification in a real browser:


## 🤖 Assistant — 2026-11-16 22:44

The browser can't open `file:` URLs, so I'll serve the mockup over local HTTP first, then open it:


## 🤖 Assistant — 2026-11-16 22:45

First render looks right, and the caret position check passes exactly (16 chars before caret = Col 17). Now the command palette:


## 🤖 Assistant — 2026-11-16 22:45

Found a bug: palette group headers render but the command rows don't — my cleanup made `commandRow`/`fileRow` create rows without appending them. Fixing:


## 🤖 Assistant — 2026-11-16 22:46

Screenshot timed out — the skill notes the capture may still complete; I'll re-check state and retry the screenshot in a fresh call:


## 🤖 Assistant — 2026-11-16 22:46

Rows fixed (23 commands), scrim active. Retrying the screenshot:


## 🤖 Assistant — 2026-11-16 22:47

Palette renders beautifully. Now test fuzzy highlighting and selection:


## 🤖 Assistant — 2026-11-16 22:47

The fuzzy highlight works (accent "Zen"), but the clipped screenshot shows tiling artifacts — I'll verify with a full screenshot instead:


## 🤖 Assistant — 2026-11-16 22:47

Clean — the tiling was a capture artifact of clipped screenshots, not a page bug. Now run the selected command (Enter → Zen mode):


## 🤖 Assistant — 2026-11-16 22:48

Zen bug found: the editor stays at grid row 3 while zen collapses the workspace to a single row, so the content lands below the viewport. One rule fixes all three overlay screens:


## 🤖 Assistant — 2026-11-16 22:48

Two root causes: the `#editor-surface` ID outranks my override class, and auto-placement drops the workspace into the hidden 0px first column when siblings are hidden. Fixing both in layout.css:


## 🤖 Assistant — 2026-11-16 22:49

Zen mode is now perfect — pure code, zero chrome. Continuing through the remaining screens — quick open next:


## 🤖 Assistant — 2026-11-16 22:49

The chrome is still hidden — we never left zen (Alt+1 doesn't exit zen), and the palette state needs checking:


## 🤖 Assistant — 2026-11-16 22:50

Quick open works (Recent/Project groups, muted paths). The previous shot was a stale capture frame. Now: exit zen, open the terminal panel:


## 🤖 Assistant — 2026-11-16 22:50

Terminal panel looks right. Next: search-in-project view:


## 🤖 Assistant — 2026-11-16 22:50

Search view is exactly per spec. Now settings + live theme switching:


## 🤖 Assistant — 2026-11-16 22:51

The `screen-settings` class applies but the section's `hidden` attribute is never lifted — apply() must flip it:


## 🤖 Assistant — 2026-11-16 22:51

Light theme is calm and paper-like. Midnight next:


## 🤖 Assistant — 2026-11-16 22:51

Midnight works, and the rail tooltip is visible too. Now reset to dark via the palette command, then test sidebar collapse:


## 🤖 Assistant — 2026-11-16 22:52

Collapsed sidebar works. Now the welcome/empty state:


## 🤖 Assistant — 2026-11-16 22:52

Welcome works, but showing a populated file tree under "No folder opened" is contradictory — the sidebar should hide in the empty state:


## 🤖 Assistant — 2026-11-16 22:52

Empty state is clean now. Running the remaining functional checks (tab switching, escape, problems tab, min-size render):


## 🤖 Assistant — 2026-11-16 22:53

All functional checks pass. Final visual checks — light theme editor and minimum window size:


## 🤖 Assistant — 2026-11-16 22:53

All verified. Reading back the two edited files so the final code I hand over matches disk exactly:


## 🤖 Assistant — 2026-11-16 22:54

All eight states verified in-browser (screenshots above), interactions regression-tested, and the two bugs found during verification (palette rows not appending; zen/settings grid placement) are fixed in the final code below. Files live at the workspace root: `index.html`, `tokens.css`, `layout.css`, `components.css`, `app.js` — a preview server is still running at [http://127.0.0.1:8433](http://127.0.0.1:8433).

## Design rationale

1. **Surfaces barely differ** — app `#141414`, sidebar `#131313`, editor `#181818` — separated by 5%-white hairlines instead of borders, so the chrome reads as one calm object and the code as the only lit thing.
2. **One accent, five jobs** — soft amber is reserved for the active-tab underline, rail indicator, caret, palette selection bar, and fuzzy highlights; everything else is grayscale, so the eye always lands on code.
3. **Color = meaning, not decoration** — the file tree is monochrome with 6px git-status dots; icons tint only on hover/active.
4. **Cheap to render** — zero blur, zero gradients, one shadow token used only on floating elements; the palette animates opacity/transform at 140ms.
5. **Six desaturated syntax hues**, all hand-checked ≥4.5:1 against the editor background in all three themes.
6. **Indent guides are one CSS rule** — a repeating 1px gradient sized by `--ind`, with `--tw` derived from `font-size × 0.6em × 4` so guides align with JetBrains Mono's exact advance width.
7. **State is a plain object + class toggles** — no framework, no reactivity; CodeMirror 6 replaces exactly one node (`#editor-surface`) later.
8. **Keyboard-first is enforced, not implied** — every screen has a binding, the palette owns the keyboard while open, and `Alt+1…8` exist as hidden dev jumps.

## Files

### `index.html`

```html
<!doctype html>
<!-- TenCode — interactive UI mockup. Tauri notes:
     · decorations:false; .titlebar is the drag region (data-tauri-drag-region).
     · #editor-surface is the single replaceable mount point for CodeMirror 6.
     · All backend data comes from app.js mock providers — see the bridge section. -->
<html lang="en" data-theme="dark" data-platform="linux">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>TenCode</title>
  <link rel="stylesheet" href="tokens.css" />
  <link rel="stylesheet" href="layout.css" />
  <link rel="stylesheet" href="components.css" />
</head>
<body>

  <!-- ============ icon set (Lucide-style, 1.5px stroke, round caps) ============ -->
  <svg hidden xmlns="http://www.w3.org/2000/svg">
    <symbol id="i-files" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 13h6"/><path d="M9 17h3"/></symbol>
    <symbol id="i-search" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20.5 20.5-4-4"/></symbol>
    <symbol id="i-git-branch" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></symbol>
    <symbol id="i-blocks" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></symbol>
    <symbol id="i-gear" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></symbol>
    <symbol id="i-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></symbol>
    <symbol id="i-x" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></symbol>
    <symbol id="i-plus" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></symbol>
    <symbol id="i-terminal" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 8 4 4-4 4"/><path d="M13 16h5"/></symbol>
    <symbol id="i-sync" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v4h-4"/></symbol>
    <symbol id="i-error" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="m9.5 9.5 5 5"/><path d="m14.5 9.5-5 5"/></symbol>
    <symbol id="i-warning" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 4.1 2.9 17a1.9 1.9 0 0 0 1.6 2.9h14.9a1.9 1.9 0 0 0 1.6-2.9L13.7 4.1a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></symbol>
    <symbol id="i-command" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"/></symbol>
    <symbol id="i-folder" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></symbol>
    <symbol id="i-file" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></symbol>
    <symbol id="i-json" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H7a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h1"/><path d="M16 3h1a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-1"/></symbol>
    <symbol id="i-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></symbol>
    <symbol id="i-min" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/></symbol>
    <symbol id="i-max" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="13" height="13" rx="2"/></symbol>
    <symbol id="i-zap" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4.5 13.5H11L9.5 22 18 10.5h-6.5L13 2Z"/></symbol>
    <symbol id="i-history" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 2.5"/></symbol>
    <symbol id="i-panel" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 14h18"/></symbol>
  </svg>

  <div class="app" id="app">

    <!-- ============ titlebar (36px, frameless drag region) ============ -->
    <header class="titlebar" data-tauri-drag-region>
      <div class="win-controls">
        <span class="mac-controls" aria-hidden="true">
          <span class="dot dot-close" title="Close"></span>
          <span class="dot dot-min" title="Minimize"></span>
          <span class="dot dot-max" title="Zoom"></span>
        </span>
        <span class="linux-controls">
          <button class="wc" aria-label="Minimize" title="Minimize"><svg class="icon"><use href="#i-min"/></svg></button>
          <button class="wc" aria-label="Maximize" title="Maximize"><svg class="icon"><use href="#i-max"/></svg></button>
          <button class="wc wc-close" aria-label="Close" title="Close"><svg class="icon"><use href="#i-x"/></svg></button>
        </span>
      </div>
      <div class="tb-center" data-tauri-drag-region>
        <span class="tb-name">ten-code</span>
        <span class="tb-sep">·</span>
        <span class="tb-branch"><svg class="icon"><use href="#i-git-branch"/></svg>main</span>
      </div>
      <div class="tb-right">
        <button class="tb-hint" id="tb-palette" aria-label="Open command palette" title="Command palette">
          <svg class="icon"><use href="#i-command"/></svg>
          <kbd class="kbd" data-kb="palette">Ctrl K</kbd>
        </button>
      </div>
    </header>

    <!-- ============ activity rail (44px) ============ -->
    <nav class="rail" aria-label="Activity">
      <button class="rail-btn" data-view="explorer" data-tip="Explorer" aria-label="Explorer"><svg class="icon"><use href="#i-files"/></svg></button>
      <button class="rail-btn" data-view="search" data-tip="Search" aria-label="Search"><svg class="icon"><use href="#i-search"/></svg></button>
      <button class="rail-btn" data-view="git" data-tip="Source Control" aria-label="Source Control"><svg class="icon"><use href="#i-git-branch"/></svg></button>
      <button class="rail-btn" data-view="ext" data-tip="Extensions" aria-label="Extensions"><svg class="icon"><use href="#i-blocks"/></svg></button>
      <span class="rail-spacer"></span>
      <button class="rail-btn" data-view="settings" data-tip="Settings" aria-label="Settings"><svg class="icon"><use href="#i-gear"/></svg></button>
    </nav>

    <div class="main">

      <!-- ============ sidebar (240px, resizable) ============ -->
      <aside class="sidebar" data-view="explorer">

        <!-- Explorer -->
        <div class="side-view" data-sv="explorer">
          <div class="side-head">Explorer</div>
          <div class="tree" role="tree">
            <div class="branch open">
              <div class="node folder" role="treeitem" aria-expanded="true">
                <span class="tw"><svg class="icon chev"><use href="#i-chevron"/></svg></span>
                <svg class="icon ficon"><use href="#i-folder"/></svg>
                <span class="nname">ten-code</span>
              </div>
              <div class="branch-inner">

                <div class="branch open">
                  <div class="node folder" role="treeitem" aria-expanded="true">
                    <span class="tw"><svg class="icon chev"><use href="#i-chevron"/></svg></span>
                    <svg class="icon ficon"><use href="#i-folder"/></svg>
                    <span class="nname">src</span>
                  </div>
                  <div class="branch-inner">
                    <div class="node file active" data-name="main.rs" role="treeitem" aria-selected="true">
                      <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                      <span class="nname">main.rs</span>
                    </div>
                    <div class="node file" data-name="lib.rs" role="treeitem">
                      <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                      <span class="nname">lib.rs</span>
                      <span class="git-dot mod" title="Modified"></span>
                    </div>
                    <div class="node file" data-name="app.rs" role="treeitem">
                      <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                      <span class="nname">app.rs</span>
                    </div>
                  </div>
                </div>

                <div class="branch open">
                  <div class="node folder" role="treeitem" aria-expanded="true">
                    <span class="tw"><svg class="icon chev"><use href="#i-chevron"/></svg></span>
                    <svg class="icon ficon"><use href="#i-folder"/></svg>
                    <span class="nname">src-tauri</span>
                  </div>
                  <div class="branch-inner">
                    <div class="branch open">
                      <div class="node folder" role="treeitem" aria-expanded="true">
                        <span class="tw"><svg class="icon chev"><use href="#i-chevron"/></svg></span>
                        <svg class="icon ficon"><use href="#i-folder"/></svg>
                        <span class="nname">src</span>
                      </div>
                      <div class="branch-inner">
                        <div class="node file" data-name="lib.rs" role="treeitem">
                          <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                          <span class="nname">lib.rs</span>
                        </div>
                        <div class="node file" data-name="main.rs" role="treeitem">
                          <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                          <span class="nname">main.rs</span>
                        </div>
                      </div>
                    </div>
                    <div class="branch">
                      <div class="node folder" role="treeitem" aria-expanded="false">
                        <span class="tw"><svg class="icon chev"><use href="#i-chevron"/></svg></span>
                        <svg class="icon ficon"><use href="#i-folder"/></svg>
                        <span class="nname">capabilities</span>
                      </div>
                      <div class="branch-inner">
                        <div class="node file" data-name="default.json" role="treeitem">
                          <span class="tw"></span><svg class="icon ficon"><use href="#i-json"/></svg>
                          <span class="nname">default.json</span>
                        </div>
                      </div>
                    </div>
                    <div class="node file" data-name="build.rs" role="treeitem">
                      <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                      <span class="nname">build.rs</span>
                    </div>
                    <div class="node file" data-name="Cargo.toml" role="treeitem">
                      <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                      <span class="nname">Cargo.toml</span>
                    </div>
                  </div>
                </div>

                <div class="branch">
                  <div class="node folder" role="treeitem" aria-expanded="false">
                    <span class="tw"><svg class="icon chev"><use href="#i-chevron"/></svg></span>
                    <svg class="icon ficon"><use href="#i-folder"/></svg>
                    <span class="nname">assets</span>
                  </div>
                  <div class="branch-inner">
                    <div class="node file" data-name="icon.png" role="treeitem">
                      <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                      <span class="nname">icon.png</span>
                    </div>
                  </div>
                </div>

                <div class="node file" data-name=".gitignore" role="treeitem">
                  <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                  <span class="nname">.gitignore</span>
                </div>
                <div class="node file" data-name="Cargo.toml" role="treeitem">
                  <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                  <span class="nname">Cargo.toml</span>
                </div>
                <div class="node file" data-name="index.html" role="treeitem">
                  <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                  <span class="nname">index.html</span>
                </div>
                <div class="node file" data-name="package.json" role="treeitem">
                  <span class="tw"></span><svg class="icon ficon"><use href="#i-json"/></svg>
                  <span class="nname">package.json</span>
                </div>
                <div class="node file" data-name="README.md" role="treeitem">
                  <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                  <span class="nname">README.md</span>
                </div>
                <div class="node file" data-name="styles.css" role="treeitem">
                  <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                  <span class="nname">styles.css</span>
                </div>
                <div class="node file" data-name="app.js" role="treeitem">
                  <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
                  <span class="nname">app.js</span>
                </div>
                <div class="node file" data-name="tauri.conf.json" role="treeitem">
                  <span class="tw"></span><svg class="icon ficon"><use href="#i-json"/></svg>
                  <span class="nname">tauri.conf.json</span>
                </div>

              </div>
            </div>
          </div>
        </div>

        <!-- Search in project -->
        <div class="side-view" data-sv="search">
          <div class="side-head">Search</div>
          <div class="search-box">
            <div class="search-field">
              <svg class="icon"><use href="#i-search"/></svg>
              <input id="search-input" type="text" placeholder="Search" spellcheck="false" autocomplete="off" aria-label="Search in project" value="session" />
            </div>
            <div class="search-opts">
              <button class="opt" id="opt-case" title="Match case" aria-label="Match case">Aa</button>
              <button class="opt" title="Match whole word" aria-label="Match whole word">ab</button>
              <button class="opt" title="Use regular expression" aria-label="Use regular expression">.*</button>
            </div>
          </div>
          <div class="replace-row">
            <button class="repl-toggle" id="search-replace-toggle" aria-label="Toggle replace">
              <svg class="icon chev"><use href="#i-chevron"/></svg>
            </button>
            <div class="repl-fields">
              <div class="search-field"><input type="text" placeholder="Replace" spellcheck="false" aria-label="Replace" /></div>
              <div class="search-field"><input type="text" placeholder="With" spellcheck="false" aria-label="Replace with" /></div>
            </div>
            <button class="btn btn-ghost repl-all">All</button>
          </div>
          <div class="sr-summary" id="sr-summary">8 results in 2 files</div>
          <div class="sr-groups" id="search-results"></div>
        </div>

        <!-- Source control -->
        <div class="side-view" data-sv="git">
          <div class="side-head">Source Control</div>
          <div class="git-box">
            <div class="search-field"><input type="text" placeholder="Message (Ctrl+Enter to commit)" spellcheck="false" aria-label="Commit message" /></div>
            <button class="btn btn-accent btn-commit"><svg class="icon"><use href="#i-check"/></svg>Commit</button>
          </div>
          <div class="git-sec"><span>Changes</span><span class="sr-count">2</span></div>
          <div class="git-list">
            <div class="node file">
              <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
              <span class="nname">lib.rs</span>
              <span class="git-dot mod" title="Modified"></span>
            </div>
            <div class="node file">
              <span class="tw"></span><svg class="icon ficon"><use href="#i-file"/></svg>
              <span class="nname">tauri.conf.json</span>
              <span class="git-dot new" title="Untracked"></span>
            </div>
          </div>
          <div class="git-sec"><span>Staged</span><span class="sr-count">0</span></div>
        </div>

        <!-- Extensions -->
        <div class="side-view" data-sv="ext">
          <div class="side-head">Extensions</div>
          <div class="ext-list">
            <div class="ext-row">
              <span class="ext-ic"><svg class="icon"><use href="#i-zap"/></svg></span>
              <span class="ext-col"><span class="ext-name">rust-analyzer</span><span class="ext-meta">Bundled · enabled</span></span>
            </div>
            <div class="ext-row">
              <span class="ext-ic"><svg class="icon"><use href="#i-gear"/></svg></span>
              <span class="ext-col"><span class="ext-name">lumen-themes</span><span class="ext-meta">0.3.1 · installed</span></span>
            </div>
            <div class="ext-row">
              <span class="ext-ic"><svg class="icon"><use href="#i-blocks"/></svg></span>
              <span class="ext-col"><span class="ext-name">git-blame</span><span class="ext-meta">0.1.6 · 12.4k</span></span>
              <span class="ext-tag">Install</span>
            </div>
            <div class="ext-row">
              <span class="ext-ic"><svg class="icon"><use href="#i-terminal"/></svg></span>
              <span class="ext-col"><span class="ext-name">fish-integration</span><span class="ext-meta">0.2.0 · 3.1k</span></span>
              <span class="ext-tag">Install</span>
            </div>
          </div>
        </div>
      </aside>

      <div class="resizer resizer-v" data-resize="sidebar" aria-hidden="true"></div>

      <!-- ============ workspace ============ -->
      <div class="workspace">

        <div class="tabbar" role="tablist" aria-label="Open editors">
          <div class="tab active" data-tab="main-rs" role="tab" aria-selected="true">
            <svg class="icon ticon"><use href="#i-file"/></svg>
            <span class="tab-name">main.rs</span>
            <span class="mod-dot"></span>
            <button class="tab-close" aria-label="Close tab"><svg class="icon"><use href="#i-x"/></svg></button>
          </div>
          <div class="tab modified" data-tab="lib-rs" role="tab" aria-selected="false">
            <svg class="icon ticon"><use href="#i-file"/></svg>
            <span class="tab-name">lib.rs</span>
            <span class="mod-dot"></span>
            <button class="tab-close" aria-label="Close tab"><svg class="icon"><use href="#i-x"/></svg></button>
          </div>
          <div class="tab" data-tab="conf-json" role="tab" aria-selected="false">
            <svg class="icon ticon"><use href="#i-json"/></svg>
            <span class="tab-name">tauri.conf.json</span>
            <span class="mod-dot"></span>
            <button class="tab-close" aria-label="Close tab"><svg class="icon"><use href="#i-x"/></svg></button>
          </div>
        </div>

        <div class="breadcrumb" id="breadcrumb"></div>

        <!-- #editor-surface — the single replaceable mount point for CodeMirror 6.
             Everything below is static mock content that the engine will replace. -->
        <div id="editor-surface">

          <div class="code" data-file="main-rs">
<div class="line" data-ln="1"><span class="ln">1</span><span class="lc ind0"><span class="tk-kw">use</span> tauri<span class="tk-p">::</span><span class="tk-p">{</span><span class="tk-type">AppHandle</span><span class="tk-p">,</span> <span class="tk-type">Manager</span><span class="tk-p">,</span> <span class="tk-type">State</span><span class="tk-p">}</span><span class="tk-p">;</span></span></div>
<div class="line" data-ln="2"><span class="ln">2</span><span class="lc ind0"><span class="tk-kw">use</span> serde<span class="tk-p">::</span><span class="tk-p">{</span><span class="tk-type">Deserialize</span><span class="tk-p">,</span> <span class="tk-type">Serialize</span><span class="tk-p">}</span><span class="tk-p">;</span></span></div>
<div class="line" data-ln="3"><span class="ln">3</span><span class="lc ind0"><span class="tk-kw">use</span> std<span class="tk-p">::</span>path<span class="tk-p">::</span><span class="tk-p">{</span><span class="tk-type">Path</span><span class="tk-p">,</span> <span class="tk-type">PathBuf</span><span class="tk-p">}</span><span class="tk-p">;</span></span></div>
<div class="line" data-ln="4"><span class="ln">4</span><span class="lc ind0"></span></div>
<div class="line" data-ln="5"><span class="ln">5</span><span class="lc ind0"><span class="tk-com">/// Single source of truth for one editor session.</span></span></div>
<div class="line" data-ln="6"><span class="ln">6</span><span class="lc ind0"><span class="tk-attr">#[derive</span><span class="tk-p">(</span><span class="tk-type">Debug</span><span class="tk-p">,</span> <span class="tk-type">Clone</span><span class="tk-p">,</span> <span class="tk-type">Serialize</span><span class="tk-p">,</span> <span class="tk-type">Deserialize</span><span class="tk-p">)]</span></span></div>
<div class="line" data-ln="7"><span class="ln">7</span><span class="lc ind0"><span class="tk-kw">pub struct</span> <span class="tk-type">Session</span> <span class="tk-p">{</span></span></div>
<div class="line" data-ln="8"><span class="ln">8</span><span class="lc ind1">    <span class="tk-kw">pub</span> id<span class="tk-p">:</span> <span class="tk-type">String</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="9"><span class="ln">9</span><span class="lc ind1">    <span class="tk-kw">pub</span> path<span class="tk-p">:</span> <span class="tk-type">PathBuf</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="10"><span class="ln">10</span><span class="lc ind1">    <span class="tk-kw">pub</span> tabs<span class="tk-p">:</span> <span class="tk-type">Vec</span><span class="tk-p">&lt;</span><span class="tk-type">Tab</span><span class="tk-p">&gt;</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="11"><span class="ln">11</span><span class="lc ind1">    <span class="tk-kw">pub</span> active_tab<span class="tk-p">:</span> <span class="tk-type">usize</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="12"><span class="ln">12</span><span class="lc ind0"><span class="tk-p">}</span></span></div>
<div class="line" data-ln="13"><span class="ln">13</span><span class="lc ind0"></span></div>
<div class="line" data-ln="14"><span class="ln">14</span><span class="lc ind0"><span class="tk-kw">pub struct</span> <span class="tk-type">Workspace</span> <span class="tk-p">{</span></span></div>
<div class="line" data-ln="15"><span class="ln">15</span><span class="lc ind1">    root<span class="tk-p">:</span> <span class="tk-type">PathBuf</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="16"><span class="ln">16</span><span class="lc ind1">    watchers<span class="tk-p">:</span> <span class="tk-type">Vec</span><span class="tk-p">&lt;</span><span class="tk-type">NotifyHandle</span><span class="tk-p">&gt;</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="17"><span class="ln">17</span><span class="lc ind0"><span class="tk-p">}</span></span></div>
<div class="line" data-ln="18"><span class="ln">18</span><span class="lc ind0"></span></div>
<div class="line" data-ln="19"><span class="ln">19</span><span class="lc ind0"><span class="tk-kw">impl</span> <span class="tk-type">Workspace</span> <span class="tk-p">{</span></span></div>
<div class="line" data-ln="20"><span class="ln">20</span><span class="lc ind1">    <span class="tk-com">/// Persist the session so the next launch restores every tab.</span></span></div>
<div class="line" data-ln="21"><span class="ln">21</span><span class="lc ind1">    <span class="tk-kw">pub async fn</span> <span class="tk-fn">save_session</span><span class="tk-p">(</span><span class="tk-p">&amp;</span><span class="tk-kw">self</span><span class="tk-p">,</span> state<span class="tk-p">:</span> <span class="tk-type">State</span><span class="tk-p">&lt;</span><span class="tk-life">'_</span><span class="tk-p">,</span> <span class="tk-type">App</span><span class="tk-p">&gt;</span><span class="tk-p">)</span> <span class="tk-p">-&gt;</span> <span class="tk-type">Result</span><span class="tk-p">&lt;</span><span class="tk-p">(),</span> <span class="tk-type">Error</span><span class="tk-p">&gt;</span> <span class="tk-p">{</span></span></div>
<div class="line" data-ln="22"><span class="ln">22</span><span class="lc ind2">        <span class="tk-kw">let</span> session <span class="tk-p">=</span> <span class="tk-type">Session</span> <span class="tk-p brkt">{</span></span></div>
<div class="line" data-ln="23"><span class="ln">23</span><span class="lc ind3">            path<span class="tk-p">:</span> <span class="tk-kw">self</span><span class="tk-p">.</span>root<span class="tk-p">.</span><span class="tk-fn">clone</span><span class="tk-p">(),</span></span></div>
<div class="line cur" data-ln="24"><span class="ln">24</span><span class="lc ind3">            id<span class="tk-p">:</span> <span class="caret"></span><span class="tk-fn">nanoid</span><span class="tk-p">!()</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="25"><span class="ln">25</span><span class="lc ind3">            tabs<span class="tk-p">:</span> state<span class="tk-p">.</span>tabs<span class="tk-p">.</span><span class="tk-fn">borrow</span><span class="tk-p">().</span><span class="tk-fn">clone</span><span class="tk-p">(),</span></span></div>
<div class="line" data-ln="26"><span class="ln">26</span><span class="lc ind3">            active_tab<span class="tk-p">:</span> state<span class="tk-p">.</span>active<span class="tk-p">.</span><span class="tk-fn">get</span><span class="tk-p">(),</span></span></div>
<div class="line" data-ln="27"><span class="ln">27</span><span class="lc ind2">        <span class="tk-p brkt">}</span><span class="tk-p">;</span></span></div>
<div class="line" data-ln="28"><span class="ln">28</span><span class="lc ind2"></span></div>
<div class="line" data-ln="29"><span class="ln">29</span><span class="lc ind2">        <span class="tk-kw">let</span> path <span class="tk-p">=</span> <span class="tk-kw">self</span><span class="tk-p">.</span>root<span class="tk-p">.</span><span class="tk-fn">join</span><span class="tk-p">(</span><span class="tk-str">".tencode/session.json"</span><span class="tk-p">);</span></span></div>
<div class="line" data-ln="30"><span class="ln">30</span><span class="lc ind2">        tokio<span class="tk-p">::</span>fs<span class="tk-p">::</span><span class="tk-fn">write</span><span class="tk-p">(&amp;</span>path<span class="tk-p">,</span> serde_json<span class="tk-p">::</span><span class="tk-fn">to_vec</span><span class="tk-p">(&amp;</span>session<span class="tk-p">)?)</span><span class="tk-p">.</span><span class="tk-kw">await</span><span class="tk-p">?;</span></span></div>
<div class="line" data-ln="31"><span class="ln">31</span><span class="lc ind2">        <span class="tk-type">Ok</span><span class="tk-p">()</span></span></div>
<div class="line" data-ln="32"><span class="ln">32</span><span class="lc ind1">    <span class="tk-p">}</span></span></div>
<div class="line" data-ln="33"><span class="ln">33</span><span class="lc ind1"></span></div>
<div class="line" data-ln="34"><span class="ln">34</span><span class="lc ind1">    <span class="tk-com">/// Jump to a tab by path, returning a borrowed handle.</span></span></div>
<div class="line" data-ln="35"><span class="ln">35</span><span class="lc ind1">    <span class="tk-kw">pub fn</span> <span class="tk-fn">find_tab</span><span class="tk-p">&lt;</span><span class="tk-life">'a</span><span class="tk-p">&gt;</span><span class="tk-p">(</span><span class="tk-p">&amp;</span><span class="tk-life">'a</span> <span class="tk-kw">self</span><span class="tk-p">,</span> path<span class="tk-p">:</span> <span class="tk-p">&amp;</span><span class="tk-type">Path</span><span class="tk-p">)</span> <span class="tk-p">-&gt;</span> <span class="tk-type">Option</span><span class="tk-p">&lt;</span><span class="tk-p">&amp;</span><span class="tk-life">'a</span> <span class="tk-type">Tab</span><span class="tk-p">&gt;</span> <span class="tk-p">{</span></span></div>
<div class="line" data-ln="36"><span class="ln">36</span><span class="lc ind2">        <span class="tk-kw">self</span><span class="tk-p">.</span>tabs<span class="tk-p">.</span><span class="tk-fn">iter</span><span class="tk-p">().</span><span class="tk-fn">find</span><span class="tk-p">(|</span>tab<span class="tk-p">|</span> tab<span class="tk-p">.</span>path <span class="tk-p">==</span> <span class="tk-p">*</span>path<span class="tk-p">)</span></span></div>
<div class="line" data-ln="37"><span class="ln">37</span><span class="lc ind1">    <span class="tk-p">}</span></span></div>
<div class="line" data-ln="38"><span class="ln">38</span><span class="lc ind0"><span class="tk-p">}</span></span></div>
<div class="line" data-ln="39"><span class="ln">39</span><span class="lc ind0"></span></div>
<div class="line" data-ln="40"><span class="ln">40</span><span class="lc ind0"><span class="tk-attr">#[tauri::command]</span></span></div>
<div class="line" data-ln="41"><span class="ln">41</span><span class="lc ind0"><span class="tk-kw">async fn</span> <span class="tk-fn">read_file</span><span class="tk-p">(</span>path<span class="tk-p">:</span> <span class="tk-type">String</span><span class="tk-p">)</span> <span class="tk-p">-&gt;</span> <span class="tk-type">Result</span><span class="tk-p">&lt;</span><span class="tk-type">String</span><span class="tk-p">,</span> <span class="tk-type">String</span><span class="tk-p">&gt;</span> <span class="tk-p">{</span></span></div>
<div class="line" data-ln="42"><span class="ln">42</span><span class="lc ind1">    <span class="tk-kw">match</span> tokio<span class="tk-p">::</span>fs<span class="tk-p">::</span><span class="tk-fn">read_to_string</span><span class="tk-p">(&amp;</span>path<span class="tk-p">)</span><span class="tk-p">.</span><span class="tk-kw">await</span> <span class="tk-p">{</span></span></div>
<div class="line" data-ln="43"><span class="ln">43</span><span class="lc ind2">        <span class="tk-type">Ok</span><span class="tk-p">(</span>text<span class="tk-p">)</span> <span class="tk-p">=&gt;</span> <span class="tk-type">Ok</span><span class="tk-p">(</span>text<span class="tk-p">),</span></span></div>
<div class="line" data-ln="44"><span class="ln">44</span><span class="lc ind2">        <span class="tk-type">Err</span><span class="tk-p">(</span>err<span class="tk-p">)</span> <span class="tk-p">=&gt;</span> <span class="tk-type">Err</span><span class="tk-p">(</span><span class="tk-fn">format</span><span class="tk-p">!(</span><span class="tk-str">"read_file failed: {err}"</span><span class="tk-p">)),</span></span></div>
<div class="line" data-ln="45"><span class="ln">45</span><span class="lc ind1">    <span class="tk-p">}</span></span></div>
<div class="line" data-ln="46"><span class="ln">46</span><span class="lc ind0"><span class="tk-p">}</span></span></div>
          </div>

          <div class="code" data-file="lib-rs" hidden>
<div class="line" data-ln="1"><span class="ln">1</span><span class="lc ind0"><span class="tk-kw">use</span> <span class="tk-kw">crate</span><span class="tk-p">::</span>app<span class="tk-p">::</span><span class="tk-p">{</span><span class="tk-type">App</span><span class="tk-p">,</span> <span class="tk-type">Event</span><span class="tk-p">}</span><span class="tk-p">;</span></span></div>
<div class="line" data-ln="2"><span class="ln">2</span><span class="lc ind0"></span></div>
<div class="line" data-ln="3"><span class="ln">3</span><span class="lc ind0"><span class="tk-com">/// Bootstrap the workspace and wire global events.</span></span></div>
<div class="line" data-ln="4"><span class="ln">4</span><span class="lc ind0"><span class="tk-kw">pub fn</span> <span class="tk-fn">run</span><span class="tk-p">(</span>app<span class="tk-p">:</span> <span class="tk-p">&amp;</span><span class="tk-kw">mut</span> <span class="tk-type">App</span><span class="tk-p">)</span> <span class="tk-p">-&gt;</span> <span class="tk-type">anyhow</span><span class="tk-p">::</span><span class="tk-type">Result</span><span class="tk-p">&lt;</span><span class="tk-p">()</span><span class="tk-p">&gt;</span> <span class="tk-p">{</span></span></div>
<div class="line" data-ln="5"><span class="ln">5</span><span class="lc ind1">    <span class="tk-kw">let mut</span> restored <span class="tk-p">=</span> <span class="tk-kw">false</span><span class="tk-p">;</span></span></div>
<div class="line" data-ln="6"><span class="ln">6</span><span class="lc ind1"></span></div>
<div class="line" data-ln="7"><span class="ln">7</span><span class="lc ind1">    app<span class="tk-p">.</span><span class="tk-fn">on_event</span><span class="tk-p">(</span><span class="tk-p">|</span>event<span class="tk-p">|</span> <span class="tk-kw">match</span> event <span class="tk-p">{</span></span></div>
<div class="line" data-ln="8"><span class="ln">8</span><span class="lc ind2">        <span class="tk-type">Event</span><span class="tk-p">::</span><span class="tk-type">Open</span><span class="tk-p">(</span>path<span class="tk-p">)</span> <span class="tk-p">=&gt;</span> app<span class="tk-p">.</span><span class="tk-fn">open_path</span><span class="tk-p">(</span>path<span class="tk-p">)?,</span></span></div>
<div class="line" data-ln="9"><span class="ln">9</span><span class="lc ind2">        <span class="tk-type">Event</span><span class="tk-p">::</span><span class="tk-type">Save</span> <span class="tk-p">=&gt;</span> app<span class="tk-p">.</span><span class="tk-fn">save_active_tab</span><span class="tk-p">()?,</span></span></div>
<div class="line" data-ln="10"><span class="ln">10</span><span class="lc ind2">        <span class="tk-type">Event</span><span class="tk-p">::</span><span class="tk-type">Settings</span> <span class="tk-p">=&gt;</span> app<span class="tk-p">.</span><span class="tk-fn">show_settings</span><span class="tk-p">(),</span></span></div>
<div class="line" data-ln="11"><span class="ln">11</span><span class="lc ind2">        <span class="tk-type">Event</span><span class="tk-p">::</span><span class="tk-type">Quit</span> <span class="tk-p">=&gt;</span> app<span class="tk-p">.</span><span class="tk-fn">request_quit</span><span class="tk-p">(),</span></span></div>
<div class="line" data-ln="12"><span class="ln">12</span><span class="lc ind1">    <span class="tk-p">});</span></span></div>
<div class="line" data-ln="13"><span class="ln">13</span><span class="lc ind1"></span></div>
<div class="line" data-ln="14"><span class="ln">14</span><span class="lc ind1">    <span class="tk-kw">if let</span> <span class="tk-type">Some</span><span class="tk-p">(</span>session<span class="tk-p">)</span> <span class="tk-p">=</span> app<span class="tk-p">.</span><span class="tk-fn">load_session</span><span class="tk-p">()</span> <span class="tk-p">{</span></span></div>
<div class="line" data-ln="15"><span class="ln">15</span><span class="lc ind2">        restored <span class="tk-p">=</span> app<span class="tk-p">.</span><span class="tk-fn">restore</span><span class="tk-p">(</span>session<span class="tk-p">);</span></span></div>
<div class="line" data-ln="16"><span class="ln">16</span><span class="lc ind1">    <span class="tk-p">}</span></span></div>
<div class="line" data-ln="17"><span class="ln">17</span><span class="lc ind1"></span></div>
<div class="line" data-ln="18"><span class="ln">18</span><span class="lc ind1">    <span class="tk-kw">let</span> title <span class="tk-p">=</span> <span class="tk-kw">if</span> restored <span class="tk-p">{</span> <span class="tk-str">"ten-code"</span> <span class="tk-p">}</span> <span class="tk-kw">else</span> <span class="tk-p">{</span> <span class="tk-str">"ten-code — new"</span> <span class="tk-p">}</span><span class="tk-p">;</span></span></div>
<div class="line" data-ln="19"><span class="ln">19</span><span class="lc ind1">    app<span class="tk-p">.</span><span class="tk-fn">set_title</span><span class="tk-p">(</span>title<span class="tk-p">);</span></span></div>
<div class="line" data-ln="20"><span class="ln">20</span><span class="lc ind1">    app<span class="tk-p">.</span><span class="tk-fn">focus_editor</span><span class="tk-p">();</span></span></div>
<div class="line" data-ln="21"><span class="ln">21</span><span class="lc ind1">    <span class="tk-type">Ok</span><span class="tk-p">()</span></span></div>
<div class="line" data-ln="22"><span class="ln">22</span><span class="lc ind0"><span class="tk-p">}</span></span></div>
          </div>

          <div class="code" data-file="conf-json" hidden>
<div class="line" data-ln="1"><span class="ln">1</span><span class="lc ind0"><span class="tk-p">{</span></span></div>
<div class="line" data-ln="2"><span class="ln">2</span><span class="lc ind1">  <span class="tk-type">"$schema"</span><span class="tk-p">:</span> <span class="tk-str">"https://schema.tauri.app/config/2"</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="3"><span class="ln">3</span><span class="lc ind1">  <span class="tk-type">"productName"</span><span class="tk-p">:</span> <span class="tk-str">"ten-code"</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="4"><span class="ln">4</span><span class="lc ind1">  <span class="tk-type">"version"</span><span class="tk-p">:</span> <span class="tk-str">"0.1.0"</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="5"><span class="ln">5</span><span class="lc ind1">  <span class="tk-type">"identifier"</span><span class="tk-p">:</span> <span class="tk-str">"dev.tensanq.tencode"</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="6"><span class="ln">6</span><span class="lc ind1">  <span class="tk-type">"build"</span><span class="tk-p">:</span> <span class="tk-p">{</span></span></div>
<div class="line" data-ln="7"><span class="ln">7</span><span class="lc ind2">    <span class="tk-type">"frontendDist"</span><span class="tk-p">:</span> <span class="tk-str">"../dist"</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="8"><span class="ln">8</span><span class="lc ind2">    <span class="tk-type">"devUrl"</span><span class="tk-p">:</span> <span class="tk-str">"http://localhost:1420"</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="9"><span class="ln">9</span><span class="lc ind2">    <span class="tk-type">"beforeDevCommand"</span><span class="tk-p">:</span> <span class="tk-str">"npm run dev"</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="10"><span class="ln">10</span><span class="lc ind2">    <span class="tk-type">"beforeBuildCommand"</span><span class="tk-p">:</span> <span class="tk-str">"npm run build"</span></span></div>
<div class="line" data-ln="11"><span class="ln">11</span><span class="lc ind1">  <span class="tk-p">},</span></span></div>
<div class="line" data-ln="12"><span class="ln">12</span><span class="lc ind1">  <span class="tk-type">"app"</span><span class="tk-p">:</span> <span class="tk-p">{</span></span></div>
<div class="line" data-ln="13"><span class="ln">13</span><span class="lc ind2">    <span class="tk-type">"windows"</span><span class="tk-p">:</span> <span class="tk-p">[</span></span></div>
<div class="line" data-ln="14"><span class="ln">14</span><span class="lc ind3">      <span class="tk-p">{</span></span></div>
<div class="line" data-ln="15"><span class="ln">15</span><span class="lc ind4">        <span class="tk-type">"title"</span><span class="tk-p">:</span> <span class="tk-str">"TenCode"</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="16"><span class="ln">16</span><span class="lc ind4">        <span class="tk-type">"width"</span><span class="tk-p">:</span> <span class="tk-num">1240</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="17"><span class="ln">17</span><span class="lc ind4">        <span class="tk-type">"height"</span><span class="tk-p">:</span> <span class="tk-num">800</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="18"><span class="ln">18</span><span class="lc ind4">        <span class="tk-type">"minWidth"</span><span class="tk-p">:</span> <span class="tk-num">900</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="19"><span class="ln">19</span><span class="lc ind4">        <span class="tk-type">"minHeight"</span><span class="tk-p">:</span> <span class="tk-num">560</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="20"><span class="ln">20</span><span class="lc ind4">        <span class="tk-type">"decorations"</span><span class="tk-p">:</span> <span class="tk-kw">false</span><span class="tk-p">,</span></span></div>
<div class="line" data-ln="21"><span class="ln">21</span><span class="lc ind4">        <span class="tk-type">"transparent"</span><span class="tk-p">:</span> <span class="tk-kw">false</span></span></div>
<div class="line" data-ln="22"><span class="ln">22</span><span class="lc ind3">      <span class="tk-p">}</span></span></div>
<div class="line" data-ln="23"><span class="ln">23</span><span class="lc ind2">    <span class="tk-p">]</span></span></div>
<div class="line" data-ln="24"><span class="ln">24</span><span class="lc ind1">  <span class="tk-p">},</span></span></div>
<div class="line" data-ln="25"><span class="ln">25</span><span class="lc ind1">  <span class="tk-type">"bundle"</span><span class="tk-p">:</span> <span class="tk-p">{</span> <span class="tk-type">"active"</span><span class="tk-p">:</span> <span class="tk-kw">true</span><span class="tk-p">,</span> <span class="tk-type">"icon"</span><span class="tk-p">:</span> <span class="tk-p">[</span><span class="tk-str">"assets/icons/icon.png"</span><span class="tk-p">]</span> <span class="tk-p">}</span></span></div>
<div class="line" data-ln="26"><span class="ln">26</span><span class="lc ind0"><span class="tk-p">}</span></span></div>
          </div>
        </div>

        <!-- ============ settings (single column) ============ -->
        <section class="settings-view" hidden>
          <div class="settings-scroll">
            <h1 class="set-title">Settings</h1>

            <div class="set-group">
              <h2>Appearance</h2>
              <div class="set-row">
                <div class="set-info">
                  <div class="set-label">Color theme</div>
                  <div class="set-desc">Applies immediately across the window</div>
                </div>
                <div class="theme-cards">
                  <button class="theme-card" data-theme-set="dark">
                    <span class="tc-preview tc-dark"><i class="p-side"></i><i class="p-l1"></i><i class="p-l2"></i><i class="p-acc"></i></span>
                    <span class="tc-name">Lumen Dark</span>
                    <svg class="icon tc-check"><use href="#i-check"/></svg>
                  </button>
                  <button class="theme-card" data-theme-set="light">
                    <span class="tc-preview tc-light"><i class="p-side"></i><i class="p-l1"></i><i class="p-l2"></i><i class="p-acc"></i></span>
                    <span class="tc-name">Lumen Light</span>
                    <svg class="icon tc-check"><use href="#i-check"/></svg>
                  </button>
                  <button class="theme-card" data-theme-set="midnight">
                    <span class="tc-preview tc-mid"><i class="p-side"></i><i class="p-l1"></i><i class="p-l2"></i><i class="p-acc"></i></span>
                    <span class="tc-name">Lumen Midnight</span>
                    <svg class="icon tc-check"><use href="#i-check"/></svg>
                  </button>
                </div>
              </div>
              <div class="set-row">
                <div class="set-info">
                  <div class="set-label">Font size</div>
                  <div class="set-desc">Code editor, in pixels</div>
                </div>
                <div class="stepper">
                  <button id="fs-dec" aria-label="Decrease font size">−</button>
                  <span id="fs-value">13.5</span>
                  <button id="fs-inc" aria-label="Increase font size">+</button>
                </div>
              </div>
            </div>

            <div class="set-group">
              <h2>Editor</h2>
              <div class="set-row">
                <div class="set-info"><div class="set-label">Ligatures</div><div class="set-desc">Render =&gt; and -&gt; as single glyphs</div></div>
                <button class="sw on" id="sw-liga" role="switch" aria-checked="true" aria-label="Ligatures"></button>
              </div>
              <div class="set-row">
                <div class="set-info"><div class="set-label">Indent guides</div><div class="set-desc">Faint rules at each nesting level</div></div>
                <button class="sw on" id="sw-guides" role="switch" aria-checked="true" aria-label="Indent guides"></button>
              </div>
              <div class="set-row">
                <div class="set-info"><div class="set-label">Minimap</div><div class="set-desc">Off by default — the code is the hero</div></div>
                <button class="sw" id="sw-minimap" role="switch" aria-checked="false" aria-label="Minimap"></button>
              </div>
            </div>

            <div class="set-group">
              <h2>Files</h2>
              <div class="set-row">
                <div class="set-info"><div class="set-label">Auto save</div><div class="set-desc">Write to disk after 1.2s of inactivity</div></div>
                <button class="sw on" id="sw-autosave" role="switch" aria-checked="true" aria-label="Auto save"></button>
              </div>
              <div class="set-row">
                <div class="set-info"><div class="set-label">Confirm before closing modified tabs</div><div class="set-desc">Ask when unsaved changes would be lost</div></div>
                <button class="sw" id="sw-confirm" role="switch" aria-checked="false" aria-label="Confirm before closing"></button>
              </div>
            </div>

            <div class="set-group">
              <h2>About</h2>
              <p class="set-about">TenCode 0.1.0 — built on Tauri 2, Rust and the web.<br />A calmer place to write code.</p>
            </div>
          </div>
        </section>

        <!-- ============ welcome / empty state ============ -->
        <section class="welcome-view" hidden>
          <div class="welcome-inner">
            <div class="w-mark" aria-hidden="true">
              <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6-5 6 5 6"/><path d="m15 6 5 6-5 6"/></svg>
            </div>
            <div class="w-title">TenCode <span class="w-ver">0.1.0</span></div>
            <p class="w-tag">A calm, fast editor for focused work.</p>
            <div class="w-actions">
              <button class="btn btn-accent" data-act="open-folder"><svg class="icon"><use href="#i-folder"/></svg>Open Folder…</button>
              <button class="btn btn-ghost" data-act="clone">Clone Repository…</button>
            </div>
            <div class="w-recent">
              <div class="w-cap">Recent</div>
              <button class="w-recent-row" data-act="open-folder"><span class="wr-name">ten-code</span><span class="wr-path">~/dev/ten-code</span></button>
              <button class="w-recent-row" data-act="open-folder"><span class="wr-name">lumen-theme</span><span class="wr-path">~/work/lumen-theme</span></button>
              <button class="w-recent-row" data-act="open-folder"><span class="wr-name">rust-playground</span><span class="wr-path">~/sandbox/rust-playground</span></button>
            </div>
            <div class="w-hints">
              <span><kbd class="kbd" data-kb="palette">Ctrl K</kbd> Command palette</span>
              <span><kbd class="kbd" data-kb="files">Ctrl P</kbd> Quick open</span>
              <span><kbd class="kbd" data-kb="terminal">Ctrl `</kbd> Terminal</span>
            </div>
          </div>
        </section>

        <div class="resizer resizer-h" data-resize="panel" aria-hidden="true"></div>

        <!-- ============ bottom panel ============ -->
        <section class="panel" aria-label="Panel">
          <div class="panel-tabs">
            <button class="ptab active" data-ptab="terminal">Terminal</button>
            <button class="ptab" data-ptab="problems">Problems <span class="pcount">2</span></button>
            <button class="ptab" data-ptab="output">Output</button>
            <span class="ptab-spacer"></span>
            <button class="ptool" aria-label="New terminal" title="New terminal"><svg class="icon"><use href="#i-plus"/></svg></button>
          </div>
          <div class="panel-body">
            <div class="pterm" data-pv="terminal">
<div class="tl"><span class="t-dir">~/dev/ten-code</span> <span class="t-sigil">$</span> <span class="t-cmd">cargo tauri dev</span></div>
<div class="tl dim">   Compiling ten-code v0.1.0 (/home/dev/ten-code/src-tauri)</div>
<div class="tl dim">    Finished `dev` profile [unoptimized + debuginfo] in 4.72s</div>
<div class="tl dim">     Running `target/debug/ten-code`</div>
<div class="tl dim">INFO [ten-code] window created · 1240×800 · frameless</div>
<div class="tl"><span class="t-dir">~/dev/ten-code</span> <span class="t-sigil">$</span> <span class="t-caret"></span></div>
            </div>
            <div class="pprob" data-pv="problems" hidden>
              <div class="prow"><svg class="icon pwarn"><use href="#i-warning"/></svg><span class="pmsg">unused import: <code>Manager</code></span><span class="psrc">src/main.rs:1</span></div>
              <div class="prow"><svg class="icon pwarn"><use href="#i-warning"/></svg><span class="pmsg">field <code>watchers</code> is never read</span><span class="psrc">src/main.rs:16</span></div>
            </div>
            <div class="pout" data-pv="output" hidden>
<div class="tl dim">[12:04:11] editor: opened src/main.rs (1.2 KB)</div>
<div class="tl dim">[12:04:11] lsp: rust-analyzer started (pid 8214)</div>
<div class="tl dim">[12:04:13] watcher: 3 handles attached to ~/dev/ten-code</div>
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- ============ status bar (22px) ============ -->
    <footer class="statusbar">
      <div class="sb-left">
        <span class="sb-nofolder" hidden>No folder opened</span>
        <span class="sb-proj">
          <button class="sb-item" data-act="git-view"><svg class="icon"><use href="#i-git-branch"/></svg><span>main</span></button>
          <button class="sb-item" data-act="sync" aria-label="Synchronize"><svg class="icon"><use href="#i-sync"/></svg></button>
          <button class="sb-item" data-act="problems"><svg class="icon"><use href="#i-error"/></svg><span>0</span></button>
          <button class="sb-item" data-act="problems"><svg class="icon"><use href="#i-warning"/></svg><span>2</span></button>
        </span>
      </div>
      <div class="sb-right">
        <span class="sb-ed">
          <button class="sb-item"><span>Ln 24, Col 17</span></button>
          <button class="sb-item"><span>Spaces: 4</span></button>
          <button class="sb-item"><span>UTF-8</span></button>
          <button class="sb-item" id="sb-lang"><span>Rust</span></button>
        </span>
        <span class="ready-dot" title="Ready"></span>
      </div>
    </footer>
  </div>

  <!-- ============ command palette / quick open ============ -->
  <div class="scrim" id="scrim" hidden></div>
  <div class="palette" id="palette" role="dialog" aria-label="Command palette" hidden>
    <div class="pal-input-row">
      <svg class="icon" id="pal-mode-icon"><use href="#i-command"/></svg>
      <input id="pal-input" type="text" spellcheck="false" autocomplete="off" placeholder="Type a command…" aria-label="Search commands" />
      <kbd class="kbd">esc</kbd>
    </div>
    <div class="pal-results" id="pal-results" role="listbox"></div>
    <div class="pal-foot">
      <span class="pal-mode" id="pal-mode">Command</span>
      <span class="pal-hint"><kbd class="kbd">↑</kbd><kbd class="kbd">↓</kbd> navigate · <kbd class="kbd">↵</kbd> run · <kbd class="kbd">esc</kbd> dismiss</span>
    </div>
  </div>

  <script src="app.js"></script>
</body>
</html>
```

### `tokens.css`

```css
/* ==========================================================================
   tokens.css — design tokens only. Three themes via [data-theme] on <html>.
   Nothing else in this file; layout lives in layout.css, widgets in components.css.
   ========================================================================== */

/* Fonts are bundled locally in Tauri (zero network requests at runtime).
   Expected files — uncomment the @font-face rules once they are placed:
     fonts/Inter-Regular.woff2           (400)
     fonts/Inter-Medium.woff2            (500)
     fonts/Inter-SemiBold.woff2          (600)
     fonts/JetBrainsMono-Regular.woff2   (400)
     fonts/JetBrainsMono-Italic.woff2    (400 italic)
   Until then the system fallbacks below are used. */

@font-face { font-family: "Inter"; src: url("fonts/Inter-Regular.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "Inter"; src: url("fonts/Inter-Medium.woff2") format("woff2"); font-weight: 500; font-display: swap; }
@font-face { font-family: "Inter"; src: url("fonts/Inter-SemiBold.woff2") format("woff2"); font-weight: 600; font-display: swap; }
@font-face { font-family: "JetBrains Mono"; src: url("fonts/JetBrainsMono-Regular.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "JetBrains Mono"; src: url("fonts/JetBrainsMono-Italic.woff2") format("woff2"); font-weight: 400; font-style: italic; font-display: swap; }

:root {
  color-scheme: dark;

  /* surfaces — near-identical tones so chrome recedes */
  --bg-app: #141414;
  --bg-editor: #181818;
  --bg-sidebar: #131313;
  --bg-elevated: #1f1f1f;
  --bg-hover: #ffffff08;
  --bg-active: #ffffff0f;
  --bg-current-line: #ffffff06;

  /* hairlines */
  --border: #ffffff0d;
  --border-strong: #ffffff1a;

  /* text */
  --text: #d8d8d4;
  --text-muted: #7c7c78;
  --text-faint: #4a4a47;

  /* accent — soft amber, used sparingly */
  --accent: #e8b86d;
  --accent-soft: #e8b86d26;
  --accent-dim: #e8b86d55;
  --selection: #e8b86d40;
  --scrim: #0000004d;

  /* syntax — 6 desaturated hues, AA on --bg-editor */
  --syn-kw: #d9a765;      /* keywords, attributes — accent-ish  */
  --syn-str: #97bd8b;     /* strings — soft green               */
  --syn-num: #cd8a6b;     /* numbers, constants — soft orange   */
  --syn-com: #7f7f79;     /* comments — muted, italic           */
  --syn-type: #85b8a6;    /* types — soft teal                  */
  --syn-fn: #93aed3;      /* functions, macros — soft blue      */
  --syn-punct: #8a8a84;   /* punctuation — muted                */

  /* semantics */
  --git-mod: #d9a765;
  --git-new: #97bd8b;
  --error: #d98a80;
  --warning: #d9b06b;
  --ok: #8fbf8f;

  /* scrollbars */
  --scrollbar: #ffffff14;
  --scrollbar-hover: #ffffff2b;

  /* type */
  --font-ui: "Inter", -apple-system, "Segoe UI", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace;
  --fs-code: 13.5px;
  --fs-ui: 13px;
  --fs-small: 11.5px;
  --fs-tiny: 10.5px;

  /* metrics */
  --sp-1: 4px;
  --sp-2: 8px;
  --sp-3: 12px;
  --sp-4: 16px;
  --sp-5: 24px;
  --r-ctl: 6px;
  --r-panel: 12px;
  --h-titlebar: 36px;
  --h-tabs: 34px;
  --h-breadcrumb: 24px;
  --h-rail: 44px;
  --h-statusbar: 22px;
  --w-sidebar: 240px;
  --h-panel: 220px;

  /* motion + the single shadow level (floating elements only) */
  --ease: cubic-bezier(0.25, 0.6, 0.3, 1);
  --t-fast: 140ms;
  --shadow-panel: 0 8px 24px #00000040, 0 1px 4px #00000033;

  /* editor internals */
  --indent-guide: #ffffff0c;
}

/* ---------- Lumen Light — paper-like ---------- */
[data-theme="light"] {
  color-scheme: light;

  --bg-app: #eeece6;
  --bg-editor: #fbfaf7;
  --bg-sidebar: #f4f2ed;
  --bg-elevated: #ffffff;
  --bg-hover: #0000000a;
  --bg-active: #00000012;
  --bg-current-line: #b5651d0d;

  --border: #00000014;
  --border-strong: #00000028;

  --text: #2b2b28;
  --text-muted: #6e6c64;
  --text-faint: #a3a198;

  --accent: #b5651d;
  --accent-soft: #b5651d1f;
  --accent-dim: #b5651d52;
  --selection: #b5651d33;
  --scrim: #00000021;

  --syn-kw: #8f4f14;
  --syn-str: #3e6b3a;
  --syn-num: #a03a2a;
  --syn-com: #736f66;
  --syn-type: #20655a;
  --syn-fn: #2f5d94;
  --syn-punct: #6d6a63;

  --git-mod: #9a6a14;
  --git-new: #4a7c46;
  --error: #b03d2e;
  --warning: #9a6a14;
  --ok: #3e7a3e;

  --scrollbar: #0000001a;
  --scrollbar-hover: #00000030;
  --shadow-panel: 0 8px 24px #00000021, 0 1px 4px #00000014;
  --indent-guide: #00000012;
}

/* ---------- Lumen Midnight — cool blue-gray ---------- */
[data-theme="midnight"] {
  color-scheme: dark;

  --bg-app: #0b0f14;
  --bg-editor: #0f1419;
  --bg-sidebar: #0c1016;
  --bg-elevated: #151b23;
  --bg-hover: #ffffff0a;
  --bg-active: #ffffff14;
  --bg-current-line: #ffffff07;

  --border: #ffffff0f;
  --border-strong: #ffffff1f;

  --text: #cdd6e0;
  --text-muted: #7d8798;
  --text-faint: #4d5566;

  --accent: #7aa2f7;
  --accent-soft: #7aa2f726;
  --accent-dim: #7aa2f755;
  --selection: #7aa2f740;
  --scrim: #0000005c;

  --syn-kw: #82a7f5;
  --syn-str: #9dc97a;
  --syn-num: #e0a06a;
  --syn-com: #7d85a3;
  --syn-type: #6fd0c0;
  --syn-fn: #82c4e8;
  --syn-punct: #8593a8;

  --git-mod: #d9b16b;
  --git-new: #8fc98f;
  --error: #e08a80;
  --warning: #d9b06b;
  --ok: #7fbf9a;

  --scrollbar: #ffffff14;
  --scrollbar-hover: #ffffff2b;
  --shadow-panel: 0 8px 24px #00000059, 0 1px 4px #00000040;
  --indent-guide: #ffffff0d;
}
```

### `layout.css`

```css
/* ==========================================================================
   layout.css — the app shell: grid frames, view switching, resizers,
   scrollbars. Widgets live in components.css.
   ========================================================================== */

* { box-sizing: border-box; }
[hidden] { display: none !important; }

html, body { height: 100%; }
body {
  margin: 0;
  min-width: 900px;
  min-height: 560px;
  overflow: hidden;
  font-family: var(--font-ui);
  font-size: var(--fs-ui);
  color: var(--text);
  background: var(--bg-app);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

::selection { background: var(--selection); }
:focus { outline: none; }
:focus-visible { outline: 1px solid var(--accent-dim); outline-offset: -1px; }

/* thin, quiet scrollbars */
* { scrollbar-width: thin; scrollbar-color: var(--scrollbar) transparent; }
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-thumb {
  background: var(--scrollbar);
  background-clip: content-box;
  border: 3px solid transparent;
  border-radius: 6px;
}
::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-hover); background-clip: content-box; }
::-webkit-scrollbar-corner { background: transparent; }

/* ---------- shell grid ---------- */
.app {
  height: 100vh;
  height: 100dvh;
  display: grid;
  grid-template-columns: var(--h-rail) minmax(0, 1fr);
  grid-template-rows: var(--h-titlebar) minmax(0, 1fr) var(--h-statusbar);
  grid-template-areas:
    "titlebar titlebar"
    "rail     main"
    "status   status";
}

.titlebar { grid-area: titlebar; }
.rail     { grid-area: rail; }
.status   { grid-area: status; }
.statusbar { grid-area: status; }

.main {
  grid-area: main;
  display: grid;
  grid-template-columns: var(--w-sidebar) 4px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
}
/* explicit tracks so hidden siblings never re-flow the workspace */
.sidebar  { grid-column: 1; grid-row: 1; }
.resizer-v { grid-column: 2; grid-row: 1; }
.workspace { grid-column: 3; grid-row: 1; }

.sidebar { min-width: 0; min-height: 0; display: flex; flex-direction: column; }
.workspace { min-width: 0; min-height: 0; }

/* ---------- workspace rows (explicit placement keeps rows stable) ---------- */
.workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: var(--h-tabs) var(--h-breadcrumb) minmax(0, 1fr) auto auto;
}
.tabbar        { grid-area: 1 / 1; }
.breadcrumb    { grid-area: 2 / 1; }
#editor-surface,
.settings-view,
.welcome-view  { grid-area: 3 / 1; }
.resizer-h     { grid-area: 4 / 1; }
.panel         { grid-area: 5 / 1; height: var(--h-panel); }

/* panel closed → its rows vanish */
.app:not(.panel-open) .workspace { grid-template-rows: var(--h-tabs) var(--h-breadcrumb) minmax(0, 1fr) 0 0; }

/* settings / welcome screens replace editor chrome entirely */
.app.screen-settings .workspace,
.app.screen-welcome .workspace { grid-template-rows: minmax(0, 1fr); }
/* out-rank the #editor-surface base placement in single-row modes */
.app.zen #editor-surface,
.app.screen-settings #editor-surface,
.app.screen-welcome #editor-surface,
.app.screen-settings .settings-view,
.app.screen-welcome .welcome-view { grid-area: 1 / 1; }
.app.screen-settings .tabbar,
.app.screen-settings .breadcrumb,
.app.screen-settings #editor-surface,
.app.screen-settings .resizer-h,
.app.screen-settings .panel,
.app.screen-welcome .tabbar,
.app.screen-welcome .breadcrumb,
.app.screen-welcome #editor-surface,
.app.screen-welcome .resizer-h,
.app.screen-welcome .panel,
.app.screen-welcome .sidebar,
.app.screen-welcome .resizer-v { display: none; }
.app.screen-welcome .main { grid-template-columns: 0 0 minmax(0, 1fr); }

/* ---------- sidebar collapsed ---------- */
.app.sidebar-collapsed .main { grid-template-columns: 0 0 minmax(0, 1fr); }
.app.sidebar-collapsed .sidebar,
.app.sidebar-collapsed .resizer-v { display: none; }

/* ---------- zen mode: chrome disappears ---------- */
.app.zen {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  grid-template-areas: "main";
}
.app.zen .titlebar,
.app.zen .rail,
.app.zen .statusbar { display: none; }
.app.zen .main { grid-template-columns: 0 0 minmax(0, 1fr); }
.app.zen .sidebar,
.app.zen .resizer-v,
.app.zen .tabbar,
.app.zen .breadcrumb,
.app.zen .resizer-h,
.app.zen .panel { display: none; }
.app.zen .workspace { grid-template-rows: minmax(0, 1fr); }

/* ---------- sidebar views ---------- */
.side-view { display: none; }
.sidebar[data-view="explorer"] .side-view[data-sv="explorer"],
.sidebar[data-view="search"]  .side-view[data-sv="search"],
.sidebar[data-view="git"]     .side-view[data-sv="git"],
.sidebar[data-view="ext"]     .side-view[data-sv="ext"] { display: flex; }

/* ---------- resizers ---------- */
.resizer { position: relative; z-index: 5; }
.resizer-v { cursor: col-resize; }
.resizer-h { cursor: row-resize; height: 4px; }
.resizer::after { content: ""; position: absolute; inset: -3px; }
.resizer::before {
  content: "";
  position: absolute;
  background: transparent;
  transition: background var(--t-fast) var(--ease);
}
.resizer-v::before { top: 0; bottom: 0; left: 1px; width: 2px; }
.resizer-h::before { left: 0; right: 0; top: 1px; height: 2px; }
.resizer:hover::before { background: var(--accent-dim); }

body.dragging { user-select: none; }
body.dragging[data-drag="col"] { cursor: col-resize; }
body.dragging[data-drag="row"] { cursor: row-resize; }

/* no-guides toggle (Settings → Editor) */
.no-guides .lc { background-image: none !important; }
```

### `components.css`

```css
/* ==========================================================================
   components.css — every widget: titlebar, rail, tree, tabs, editor,
   palette, panel, settings, welcome, statusbar, controls.
   ========================================================================== */

.icon { width: 16px; height: 16px; flex: none; }

/* ============================== titlebar ============================== */
.titlebar {
  position: relative;
  display: flex;
  align-items: center;
  background: var(--bg-app);
  border-bottom: 1px solid var(--border);
  user-select: none;
}

.win-controls { display: flex; align-items: center; width: 128px; padding-left: 12px; }

.mac-controls { display: none; gap: 8px; }
html[data-platform="mac"] .mac-controls { display: inline-flex; }
html[data-platform="mac"] .linux-controls { display: none; }

.mac-controls .dot { width: 12px; height: 12px; border-radius: 50%; }
.dot-close { background: #fe5f57; }
.dot-min   { background: #febc2e; }
.dot-max   { background: #28c840; }

.linux-controls { display: flex; gap: 2px; }
.wc {
  display: grid; place-items: center;
  width: 28px; height: 24px;
  background: none; border: none; border-radius: 5px;
  color: var(--text-faint); cursor: pointer;
}
.wc:hover { background: var(--bg-hover); color: var(--text-muted); }
.wc .icon { width: 13px; height: 13px; }
.wc-close:hover { color: var(--error); }

.tb-center {
  position: absolute; left: 50%; transform: translateX(-50%);
  display: flex; align-items: center; gap: 9px;
  font-size: 12px; color: var(--text-muted);
  pointer-events: none; white-space: nowrap;
}
.tb-sep { color: var(--text-faint); }
.tb-branch { display: inline-flex; align-items: center; gap: 5px; }
.tb-branch .icon { width: 12px; height: 12px; color: var(--text-faint); }

.tb-right { margin-left: auto; padding-right: 8px; }
.tb-hint {
  display: inline-flex; align-items: center; gap: 7px;
  padding: 3px 8px;
  background: none; border: none; border-radius: var(--r-ctl);
  color: var(--text-faint); cursor: pointer;
  transition: color var(--t-fast) var(--ease);
}
.tb-hint:hover { color: var(--text-muted); background: var(--bg-hover); }
.tb-hint .icon { width: 13px; height: 13px; }

/* ============================== kbd chip ============================== */
.kbd {
  font: 500 11px/1.4 var(--font-ui);
  letter-spacing: 0.02em;
  color: var(--text-muted);
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  padding: 1px 6px;
  white-space: nowrap;
}

/* ============================ activity rail ============================ */
.rail {
  display: flex; flex-direction: column; align-items: center;
  padding: 6px 0; gap: 2px;
  background: var(--bg-app);
  border-right: 1px solid var(--border);
  user-select: none;
}
.rail-spacer { flex: 1; }

.rail-btn {
  position: relative;
  display: grid; place-items: center;
  width: 34px; height: 34px; margin: 1px 0;
  background: none; border: none; border-radius: var(--r-ctl);
  color: var(--text-faint); cursor: pointer;
  transition: color var(--t-fast) var(--ease), background var(--t-fast) var(--ease);
}
.rail-btn .icon { width: 18px; height: 18px; }
.rail-btn:hover { color: var(--text-muted); background: var(--bg-hover); }
.rail-btn.active { color: var(--accent); }
.rail-btn.active::before {
  content: "";
  position: absolute; left: -5px; top: 8px; bottom: 8px;
  width: 2px; border-radius: 2px;
  background: var(--accent);
}

/* tooltips — same single shadow level as other floating elements */
.rail-btn::after {
  content: attr(data-tip);
  position: absolute; left: calc(100% + 10px); top: 50%;
  transform: translateY(-50%);
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  border-radius: var(--r-ctl);
  box-shadow: var(--shadow-panel);
  color: var(--text);
  font: 400 11.5px var(--font-ui);
  padding: 3px 9px;
  white-space: nowrap;
  opacity: 0; pointer-events: none;
  transition: opacity 120ms var(--ease);
  z-index: 60;
}
.rail-btn:hover::after { opacity: 1; transition-delay: 380ms; }

/* ============================== sidebar ============================== */
.sidebar { background: var(--bg-sidebar); border-right: 1px solid var(--border); }
.side-view { flex: 1; min-height: 0; flex-direction: column; }

.side-head {
  flex: none;
  padding: 10px 14px 6px;
  font-size: var(--fs-tiny);
  font-weight: 500;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--text-faint);
  user-select: none;
}

/* ---------- file tree ---------- */
.tree { flex: 1; overflow-y: auto; padding: 0 0 16px; user-select: none; }

.node {
  display: flex; align-items: center; gap: 6px;
  height: 26px;
  margin-right: 6px;
  padding: 0 6px 0 10px;
  border-radius: 4px;
  color: var(--text-muted);
  cursor: pointer;
  font-size: 12.5px;
}
.node:hover { background: var(--bg-hover); color: var(--text); }
.node.file.active { background: var(--bg-active); color: var(--text); }

.tw { width: 14px; flex: none; display: grid; place-items: center; }
.chev { width: 12px !important; height: 12px !important; color: var(--text-faint); transition: transform 120ms var(--ease); }
.branch.open > .node .chev { transform: rotate(90deg); }

.ficon { width: 15px !important; height: 15px !important; color: var(--text-faint); transition: color var(--t-fast) var(--ease); }
.node:hover .ficon, .node.file.active .ficon { color: var(--accent); }

.nname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.git-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
.git-dot.mod { background: var(--git-mod); }
.git-dot.new { background: var(--git-new); }

.branch-inner { margin-left: 17px; border-left: 1px solid var(--indent-guide); }
.branch:not(.open) > .branch-inner { display: none; }

/* ========================= sidebar: search ========================= */
.search-box { display: flex; align-items: flex-start; gap: 4px; padding: 2px 10px 8px; }
.search-opts { display: flex; gap: 1px; padding-top: 2px; }

.search-field {
  flex: 1; min-width: 0;
  display: flex; align-items: center; gap: 7px;
  background: var(--bg-hover);
  border: 1px solid transparent;
  border-radius: var(--r-ctl);
  padding: 0 9px;
  height: 27px;
  transition: border-color var(--t-fast) var(--ease);
}
.search-field:focus-within { border-color: var(--accent-dim); }
.search-field .icon { width: 13px; height: 13px; color: var(--text-faint); }
.search-field input {
  flex: 1; min-width: 0;
  background: none; border: none; outline: none;
  font: 400 12.5px var(--font-ui);
  color: var(--text);
}
.search-field input::placeholder { color: var(--text-faint); }

.opt {
  width: 22px; height: 22px;
  display: grid; place-items: center;
  background: none; border: none; border-radius: 4px;
  font: 600 10.5px var(--font-ui);
  color: var(--text-faint); cursor: pointer;
}
.opt:hover { color: var(--text-muted); background: var(--bg-hover); }
.opt.on { color: var(--accent); background: var(--accent-soft); }

.replace-row { display: none; align-items: flex-start; gap: 4px; padding: 0 10px 8px; }
.side-view[data-sv="search"].show-replace .replace-row { display: flex; }
.repl-toggle {
  flex: none; width: 22px; height: 27px;
  display: grid; place-items: center;
  background: none; border: none; border-radius: 4px;
  color: var(--text-faint); cursor: pointer;
}
.repl-toggle:hover { color: var(--text-muted); background: var(--bg-hover); }
.repl-fields { flex: 1; min-width: 0; display: none; flex-direction: column; gap: 4px; }
.side-view[data-sv="search"].show-replace .repl-fields { display: flex; }
.repl-all { flex: none; margin-top: 3px; height: 27px; padding: 0 10px; }

.sr-summary { padding: 6px 14px 8px; font-size: 11px; color: var(--text-faint); user-select: none; }

.sr-groups { flex: 1; overflow-y: auto; padding-bottom: 16px; }
.sr-file {
  display: flex; align-items: center; gap: 6px;
  height: 26px; margin-right: 6px; padding: 0 6px 0 10px;
  border-radius: 4px;
  font-size: 12px; color: var(--text-muted);
  cursor: pointer; user-select: none;
}
.sr-file:hover { background: var(--bg-hover); color: var(--text); }
.sr-file .ficon { width: 13px !important; height: 13px !important; }
.sr-file .cnt { color: var(--text-faint); font-size: 10.5px; }
.sr-file .nname { flex: none; }

.sr-row {
  display: flex; gap: 8px; align-items: baseline;
  padding: 2px 10px 2px 30px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-muted);
  cursor: pointer;
  white-space: nowrap; overflow: hidden;
}
.sr-row:hover { background: var(--bg-hover); color: var(--text); }
.sr-ln { flex: none; width: 20px; text-align: right; color: var(--text-faint); font-size: 10.5px; }
.sr-text { overflow: hidden; text-overflow: ellipsis; }
.sr-text mark { background: var(--accent-soft); color: var(--text); border-radius: 2px; padding: 0 1px; }
.sr-empty { padding: 18px 14px; font-size: 12px; color: var(--text-faint); }

/* ========================= sidebar: git / ext ========================= */
.git-box { display: flex; flex-direction: column; gap: 8px; padding: 2px 10px 4px; }
.btn-commit { justify-content: center; }
.git-sec {
  display: flex; justify-content: space-between; align-items: center;
  padding: 12px 14px 4px;
  font-size: var(--fs-tiny); font-weight: 500;
  letter-spacing: 0.09em; text-transform: uppercase;
  color: var(--text-faint); user-select: none;
}
.git-list { padding-bottom: 4px; }

.ext-list { padding: 2px 0 16px; }
.ext-row {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 10px; margin: 0 6px;
  border-radius: var(--r-ctl);
  cursor: pointer;
}
.ext-row:hover { background: var(--bg-hover); }
.ext-ic {
  width: 28px; height: 28px; flex: none;
  display: grid; place-items: center;
  background: var(--bg-active);
  border-radius: var(--r-ctl);
  color: var(--text-muted);
}
.ext-col { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ext-name { font-size: 12.5px; color: var(--text); }
.ext-meta { font-size: 10.5px; color: var(--text-faint); }
.ext-tag {
  margin-left: auto; flex: none;
  font-size: 10px; color: var(--text-muted);
  border: 1px solid var(--border-strong);
  border-radius: 4px; padding: 2px 7px;
}

/* ============================== tab bar ============================== */
.tabbar {
  display: flex; align-items: stretch; gap: 2px;
  padding: 0 8px;
  background: var(--bg-editor);
  user-select: none;
}

.tab {
  position: relative;
  display: flex; align-items: center; gap: 7px;
  padding: 0 8px 0 11px;
  max-width: 200px;
  font-size: 12.5px;
  color: var(--text-muted);
  cursor: pointer;
  transition: color var(--t-fast) var(--ease);
}
.tab:hover { color: var(--text); }
.tab.active { color: var(--text); }
.tab.active::after {
  content: "";
  position: absolute; left: 10px; right: 10px; bottom: 0;
  height: 1px;
  background: var(--accent);
}
.ticon { width: 14px; height: 14px; color: var(--text-faint); }
.tab.active .ticon { color: var(--accent); }

.tab-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.mod-dot {
  width: 7px; height: 7px; flex: none;
  border-radius: 50%;
  background: var(--accent-dim);
}
.tab:not(.modified) .mod-dot { display: none; }

.tab-close {
  display: none; place-items: center;
  width: 17px; height: 17px; flex: none;
  background: none; border: none; border-radius: 4px;
  color: var(--text-muted); cursor: pointer;
}
.tab-close:hover { background: var(--bg-hover); color: var(--text); }
.tab-close .icon { width: 12px; height: 12px; }
.tab:hover .tab-close, .tab.active .tab-close { display: grid; }
.tab.modified:hover .mod-dot { display: none; }
.tab.modified:hover .tab-close { display: grid; }

/* ============================== breadcrumb ============================== */
.breadcrumb {
  display: flex; align-items: center; gap: 7px;
  padding: 0 17px;
  font-size: 11.5px;
  color: var(--text-faint);
  user-select: none;
  overflow: hidden; white-space: nowrap;
}
.crumb-sep { opacity: 0.7; }
.crumb-sym { color: var(--text-muted); }

/* ============================== editor ============================== */
#editor-surface {
  overflow: auto;
  background: var(--bg-editor);
}

.code {
  --tw: calc(var(--fs-code) * 2.4);   /* one indent = 4 chars × 0.6em advance */
  font-family: var(--font-mono);
  font-size: var(--fs-code);
  line-height: 1.65;
  font-feature-settings: "calt" 1, "liga" 1;
  padding: 10px 0 120px;
  min-width: max-content;
}

.line { display: flex; min-width: 100%; }
.ln {
  flex: none;
  width: 44px; padding-right: 18px;
  text-align: right;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
  user-select: none;
}
.lc {
  flex: none;
  white-space: pre;
  color: var(--text);
  padding-right: 24px;
  min-width: calc(var(--tw) * 12);
}
.line.cur { background: var(--bg-current-line); }
.line.cur .ln { color: var(--text-muted); }

/* indent guides — one rule, per-level width via --ind */
.ind1 { --ind: 1; } .ind2 { --ind: 2; } .ind3 { --ind: 3; } .ind4 { --ind: 4; } .ind5 { --ind: 5; }
.ind1, .ind2, .ind3, .ind4, .ind5 {
  background-image: repeating-linear-gradient(to right, var(--indent-guide) 0 1px, transparent 1px var(--tw));
  background-size: calc(var(--tw) * var(--ind, 1)) 100%;
  background-position: var(--tw) 0;
  background-repeat: no-repeat;
}

/* caret (mock — replaced by the engine's own) */
.caret {
  display: inline-block;
  width: 2px; height: 1.15em;
  margin: 0 -1px;
  vertical-align: text-bottom;
  border-radius: 1px;
  background: var(--accent);
  animation: blink 1.1s steps(2) infinite;
}
@keyframes blink { 0%, 55% { opacity: 1; } 56%, 100% { opacity: 0; } }

/* syntax tokens */
.tk-kw   { color: var(--syn-kw); }
.tk-str  { color: var(--syn-str); }
.tk-num  { color: var(--syn-num); }
.tk-com  { color: var(--syn-com); font-style: italic; }
.tk-type { color: var(--syn-type); }
.tk-fn   { color: var(--syn-fn); }
.tk-life { color: var(--syn-type); font-style: italic; }
.tk-p    { color: var(--syn-punct); }
.tk-attr { color: var(--syn-kw); }
.brkt    { color: var(--text); background: var(--accent-soft); border-radius: 3px; }

/* ============================ bottom panel ============================ */
.panel {
  display: flex; flex-direction: column;
  background: var(--bg-editor);
  border-top: 1px solid var(--border);
  min-height: 0;
}
.app:not(.panel-open) .panel { display: none; }

.panel-tabs {
  flex: none;
  display: flex; align-items: center; gap: 2px;
  height: 32px; padding: 0 8px;
  user-select: none;
}
.ptab {
  position: relative;
  padding: 0 10px; height: 100%;
  background: none; border: none;
  font: 400 12px var(--font-ui);
  color: var(--text-muted); cursor: pointer;
}
.ptab:hover { color: var(--text); }
.ptab.active { color: var(--text); }
.ptab.active::after {
  content: "";
  position: absolute; left: 8px; right: 8px; bottom: 0;
  height: 1px; background: var(--accent);
}
.pcount { color: var(--text-faint); font-size: 10.5px; margin-left: 3px; }
.ptab-spacer { flex: 1; }
.ptool {
  display: grid; place-items: center;
  width: 24px; height: 24px;
  background: none; border: none; border-radius: var(--r-ctl);
  color: var(--text-faint); cursor: pointer;
}
.ptool:hover { color: var(--text-muted); background: var(--bg-hover); }

.panel-body { flex: 1; min-height: 0; overflow: auto; padding: 6px 0 10px; }

.pterm, .pout {
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.6;
  padding: 4px 16px;
  white-space: pre-wrap;
}
.t-dir { color: var(--syn-type); }
.t-sigil { color: var(--accent); margin-right: 8px; }
.t-cmd { color: var(--text); }
.tl.dim { color: var(--text-muted); }
.t-caret {
  display: inline-block;
  width: 8px; height: 15px;
  vertical-align: -2px;
  border-radius: 1px;
  background: var(--accent);
  animation: blink 1.1s steps(2) infinite;
}

.pprob { padding: 2px 8px; }
.prow {
  display: flex; align-items: center; gap: 9px;
  padding: 5px 8px; border-radius: var(--r-ctl);
  font-size: 12.5px; color: var(--text-muted);
  cursor: pointer;
}
.prow:hover { background: var(--bg-hover); color: var(--text); }
.prow .icon { width: 14px; height: 14px; color: var(--warning); }
.prow code { font-family: var(--font-mono); font-size: 11.5px; color: var(--text); }
.psrc { margin-left: auto; font-size: 11px; color: var(--text-faint); }

/* ============================== statusbar ============================== */
.statusbar {
  display: flex; align-items: center; justify-content: space-between;
  padding: 0 6px;
  background: var(--bg-editor);
  border-top: 1px solid var(--border);
  font-size: var(--fs-small);
  color: var(--text-muted);
  user-select: none;
}
.sb-left, .sb-right { display: flex; align-items: center; }
.sb-item {
  display: inline-flex; align-items: center; gap: 5px;
  height: 17px; padding: 0 7px;
  background: none; border: none; border-radius: 4px;
  font: inherit; color: inherit; cursor: pointer;
}
.sb-item:hover { background: var(--bg-hover); color: var(--text); }
.sb-item .icon { width: 12px; height: 12px; color: var(--text-faint); }
.ready-dot { width: 6px; height: 6px; margin: 0 10px 0 6px; border-radius: 50%; background: var(--ok); }

/* ====================== palette / quick open ====================== */
.scrim {
  position: fixed; inset: 0;
  background: var(--scrim);
  opacity: 0;
  transition: opacity var(--t-fast) var(--ease);
  z-index: 90;
}
.scrim.open { opacity: 1; }

.palette {
  position: fixed; left: 50%; top: 15vh;
  transform: translateX(-50%);
  width: 560px; max-width: calc(100vw - 48px);
  max-height: min(480px, 70vh);
  display: flex; flex-direction: column;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  border-radius: var(--r-panel);
  box-shadow: var(--shadow-panel);
  overflow: hidden;
  opacity: 0;
  translate: 0 6px;
  scale: 0.985;
  transition: opacity var(--t-fast) var(--ease), translate var(--t-fast) var(--ease), scale var(--t-fast) var(--ease);
  z-index: 100;
}
.palette.open { opacity: 1; translate: 0 0; scale: 1; }

.pal-input-row {
  flex: none;
  display: flex; align-items: center; gap: 11px;
  padding: 13px 16px 12px;
  border-bottom: 1px solid var(--border);
}
#pal-mode-icon { width: 16px; height: 16px; color: var(--text-faint); }
#pal-input {
  flex: 1; min-width: 0;
  background: none; border: none; outline: none;
  font: 400 15px var(--font-ui);
  color: var(--text);
  caret-color: var(--accent);
}
#pal-input::placeholder { color: var(--text-faint); }

.pal-results { flex: 1; min-height: 0; overflow-y: auto; padding: 5px 0 7px; }

.pal-group {
  padding: 10px 17px 4px;
  font-size: var(--fs-tiny);
  font-weight: 500;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--text-faint);
  user-select: none;
}

.pal-row {
  position: relative;
  display: flex; align-items: center; gap: 10px;
  height: 34px;
  padding: 0 14px 0 15px;
  color: var(--text-faint);
  cursor: pointer;
}
.pal-row .pr-icon { color: var(--text-faint); }
.pal-row .pr-title { font-size: 13px; color: var(--text-muted); white-space: nowrap; }
.pal-row .pr-desc {
  flex: 1; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 12px; color: var(--text-faint);
}
.pal-row .hl { color: var(--accent); font-weight: 500; }
.pal-row.sel { background: var(--bg-active); }
.pal-row.sel .pr-title { color: var(--text); }
.pal-row.sel::before {
  content: "";
  position: absolute; left: 0; top: 6px; bottom: 6px;
  width: 2px; border-radius: 2px;
  background: var(--accent);
}
.pal-empty { padding: 22px 16px; text-align: center; font-size: 12.5px; color: var(--text-faint); }

.pal-foot {
  flex: none;
  display: flex; align-items: center; justify-content: space-between;
  padding: 8px 16px;
  border-top: 1px solid var(--border);
  font-size: 11px; color: var(--text-faint);
  user-select: none;
}
.pal-mode { font-size: var(--fs-tiny); font-weight: 500; letter-spacing: 0.09em; text-transform: uppercase; color: var(--text-muted); }
.pal-hint { display: inline-flex; align-items: center; gap: 5px; }
.pal-hint .kbd { padding: 0 5px; font-size: 10px; }

/* ============================== settings ============================== */
.settings-view { overflow-y: auto; background: var(--bg-editor); }
.settings-scroll { max-width: 620px; padding: 28px 32px 56px; }

.set-title { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -0.01em; }

.set-group { margin-top: 28px; }
.set-group h2 {
  margin: 0 0 2px;
  font-size: var(--fs-tiny); font-weight: 500;
  letter-spacing: 0.09em; text-transform: uppercase;
  color: var(--text-faint);
}
.set-row {
  display: flex; align-items: center; justify-content: space-between; gap: 24px;
  padding: 13px 0;
  border-bottom: 1px solid var(--border);
}
.set-row:last-child { border-bottom: none; }
.set-label { font-size: 13px; }
.set-desc { margin-top: 3px; font-size: 11.5px; color: var(--text-muted); }

.theme-cards { display: flex; gap: 6px; }
.theme-card {
  position: relative;
  display: flex; flex-direction: column; align-items: center; gap: 7px;
  padding: 7px 8px 8px;
  background: none; border: none; border-radius: 8px;
  cursor: pointer;
}
.theme-card:hover { background: var(--bg-hover); }
.tc-preview { position: relative; width: 58px; height: 38px; border-radius: var(--r-ctl); border: 1px solid var(--border-strong); overflow: hidden; }
.tc-dark  { background: #181818; }
.tc-light { background: #fbfaf7; }
.tc-mid   { background: #0f1419; }
.tc-preview i { position: absolute; }
.p-side { left: 0; top: 0; bottom: 0; width: 14px; }
.tc-dark  .p-side { background: #131313; }
.tc-light .p-side { background: #f4f2ed; }
.tc-mid   .p-side { background: #0c1016; }
.p-l1, .p-l2 { left: 20px; height: 2px; border-radius: 2px; }
.p-l1 { top: 13px; width: 26px; }
.p-l2 { top: 21px; width: 18px; }
.tc-dark  .p-l1, .tc-dark  .p-l2 { background: #5b5b57; }
.tc-light .p-l1, .tc-light .p-l2 { background: #b9b6ac; }
.tc-mid   .p-l1, .tc-mid   .p-l2 { background: #4d5566; }
.p-acc { left: 20px; bottom: 8px; width: 12px; height: 2px; border-radius: 2px; }
.tc-dark  .p-acc { background: #e8b86d; }
.tc-light .p-acc { background: #b5651d; }
.tc-mid   .p-acc { background: #7aa2f7; }

.tc-name { font-size: 11px; color: var(--text-muted); }
.theme-card.current .tc-name { color: var(--text); }
.tc-check { position: absolute; top: 9px; right: 9px; width: 13px !important; height: 13px !important; color: var(--accent); opacity: 0; }
.theme-card.current .tc-check { opacity: 1; }

.stepper {
  display: flex; align-items: center; gap: 2px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-ctl);
  padding: 2px;
}
.stepper button {
  width: 24px; height: 22px;
  background: none; border: none; border-radius: 4px;
  font: 400 14px var(--font-ui);
  color: var(--text-muted); cursor: pointer;
}
.stepper button:hover { background: var(--bg-hover); color: var(--text); }
.stepper span { min-width: 42px; text-align: center; font-size: 12.5px; font-variant-numeric: tabular-nums; }

.sw {
  position: relative; flex: none;
  width: 32px; height: 18px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--bg-hover);
  cursor: pointer;
  transition: background var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.sw::after {
  content: "";
  position: absolute; top: 2px; left: 2px;
  width: 12px; height: 12px; border-radius: 50%;
  background: var(--text-muted);
  transition: left var(--t-fast) var(--ease), background var(--t-fast) var(--ease);
}
.sw.on { background: var(--accent-dim); border-color: transparent; }
.sw.on::after { left: 16px; background: var(--accent); }

.set-about { margin: 8px 0 0; font-size: 12.5px; line-height: 1.7; color: var(--text-muted); }

/* ============================== welcome ============================== */
.welcome-view {
  display: grid; place-items: center;
  overflow-y: auto;
  background: var(--bg-editor);
}
.welcome-inner {
  display: flex; flex-direction: column; align-items: center;
  text-align: center;
  max-width: 460px;
  padding: 40px 24px;
}
.w-mark {
  display: grid; place-items: center;
  width: 46px; height: 46px; margin-bottom: 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  color: var(--accent);
}
.w-mark .icon { width: 20px; height: 20px; }
.w-title { display: flex; align-items: baseline; gap: 8px; font-size: 17px; font-weight: 600; letter-spacing: -0.01em; }
.w-ver { font-size: 11px; font-weight: 400; color: var(--text-faint); }
.w-tag { margin: 7px 0 26px; font-size: 13px; color: var(--text-muted); }

.w-actions { display: flex; gap: 10px; }

.btn {
  display: inline-flex; align-items: center; gap: 8px;
  padding: 7px 14px;
  border: 1px solid transparent;
  border-radius: var(--r-ctl);
  font: 500 12.5px var(--font-ui);
  color: var(--text);
  background: var(--bg-elevated);
  cursor: pointer;
  transition: background var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.btn .icon { width: 14px; height: 14px; }
.btn:hover { border-color: var(--border-strong); }
.btn-accent { background: var(--accent-soft); color: var(--accent); }
.btn-accent:hover { background: var(--accent-dim); border-color: transparent; }
.btn-ghost { background: none; color: var(--text-muted); border-color: var(--border-strong); }
.btn-ghost:hover { color: var(--text); }

.w-recent { width: 100%; margin-top: 36px; text-align: left; }
.w-cap {
  margin: 0 0 4px 2px;
  font-size: var(--fs-tiny); font-weight: 500;
  letter-spacing: 0.09em; text-transform: uppercase;
  color: var(--text-faint);
}
.w-recent-row {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  width: 100%; padding: 8px 10px;
  background: none; border: none; border-radius: var(--r-ctl);
  font: 400 12.5px var(--font-ui);
  color: var(--text); cursor: pointer;
}
.w-recent-row:hover { background: var(--bg-hover); }
.wr-path { font-size: 11.5px; color: var(--text-faint); }

.w-hints { display: flex; gap: 20px; margin-top: 32px; font-size: 11.5px; color: var(--text-faint); }
.w-hints span { display: inline-flex; align-items: center; gap: 7px; }

/* ============================== reduced motion ============================== */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    transition: none !important;
    animation: none !important;
  }
}
```

### `app.js`

```js
/* ==========================================================================
   app.js — TenCode mock: state, keybindings, palette, panel & view wiring.

   Tauri bridge: everything below fakes the backend with static data. When
   wiring into Tauri, replace the mock providers with invoke() calls — the
   UI functions never touch data sources directly. Expected Rust commands:

     list_dir(path)        -> Vec<Entry>     sidebar tree
     read_file(path)       -> String         editor contents
     search_project(query) -> Vec<Match>     search panel
     git_status()          -> Vec<Change>    tree dots + source control
     open_folder()         -> Option<Path>   welcome → workspace
   ========================================================================== */

const $  = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const el = (h) => { const t = document.createElement('template'); t.innerHTML = h.trim(); return t.content.firstElementChild; };
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* ---------------------------------------------------------------- state */

const state = {
  screen: 'editor',     // 'editor' | 'settings' | 'welcome'
  view: 'explorer',     // sidebar view while screen === 'editor'
  sidebarOpen: true,
  zen: false,
  panelOpen: false,
  panelTab: 'terminal',
  overlay: null,        // null | 'commands' | 'files'
  theme: 'dark',        // 'dark' | 'light' | 'midnight'
  platform: 'linux',    // 'linux' | 'mac'
  fs: 13.5,
  activeTab: 'main-rs',
};

const html = document.documentElement;
const app = $('#app');

const KB = {
  linux: {
    palette: 'Ctrl K', paletteSP: 'Ctrl ⇧ P', files: 'Ctrl P', sidebar: 'Ctrl B',
    zen: 'Ctrl ⇧ Z', terminal: 'Ctrl `', search: 'Ctrl ⇧ F', settings: 'Ctrl ,',
    new: 'Ctrl N', open: 'Ctrl O', save: 'Ctrl S', close: 'Ctrl W',
  },
  mac: {
    palette: '⌘ K', paletteSP: '⌘⇧ P', files: '⌘ P', sidebar: '⌘ B',
    zen: '⌘⇧ Z', terminal: '⌃ `', search: '⌘⇧ F', settings: '⌘ ,',
    new: '⌘ N', open: '⌘ O', save: '⌘ S', close: '⌘ W',
  },
};

/* --------------------------------------------------------------- render */

function apply() {
  html.dataset.theme = state.theme;
  html.dataset.platform = state.platform;
  app.classList.toggle('sidebar-collapsed', !state.sidebarOpen || state.zen);
  app.classList.toggle('zen', state.zen);
  app.classList.toggle('panel-open', state.panelOpen);
  app.classList.toggle('screen-settings', state.screen === 'settings');
  app.classList.toggle('screen-welcome', state.screen === 'welcome');
  $('.settings-view').hidden = state.screen !== 'settings';
  $('.welcome-view').hidden = state.screen !== 'welcome';
  $('.sidebar').dataset.view = state.view;

  // rail active states
  $$('.rail-btn').forEach((b) => {
    const v = b.dataset.view;
    b.classList.toggle('active',
      v === 'settings' ? state.screen === 'settings'
                       : state.screen === 'editor' && state.view === v);
  });

  // titlebar adapts to the empty state
  const noFolder = state.screen === 'welcome';
  $('.tb-name').textContent = noFolder ? 'TenCode' : 'ten-code';
  $('.tb-sep').style.display = noFolder ? 'none' : '';
  $('.tb-branch').style.display = noFolder ? 'none' : '';

  // statusbar adapts too
  $('.sb-proj').hidden = noFolder;
  $('.sb-nofolder').hidden = !noFolder;
  $('.sb-ed').style.display = noFolder ? 'none' : '';

  // platform-aware shortcut chips
  $$('[data-kb]').forEach((k) => { k.textContent = KB[state.platform][k.dataset.kb]; });

  // theme cards
  $$('.theme-card').forEach((c) => c.classList.toggle('current', c.dataset.themeSet === state.theme));

  // language label follows the active tab
  const lang = { 'main-rs': 'Rust', 'lib-rs': 'Rust', 'conf-json': 'JSON' }[state.activeTab];
  $('#sb-lang span').textContent = lang || 'Plain Text';
}

/* ---------------------------------------------------------------- views */

function setScreen(s) {
  state.screen = s;
  if (s === 'editor') state.sidebarOpen = true;
  apply();
}

function showView(v) {
  state.screen = 'editor';
  state.view = v;
  state.sidebarOpen = true;
  apply();
  if (v === 'search') $('#search-input')?.focus();
}

function toggleSidebar() { state.sidebarOpen = !state.sidebarOpen; apply(); }
function toggleZen() { state.zen = !state.zen; apply(); }
function togglePanel() { state.panelOpen = !state.panelOpen; apply(); }

/* ----------------------------------------------------------------- tabs */

const CRUMBS = {
  'main-rs':  ['src', 'main.rs', 'Workspace', 'save_session'],
  'lib-rs':   ['src', 'lib.rs', 'run'],
  'conf-json': ['tauri.conf.json'],
};

function renderCrumbs(parts) {
  $('#breadcrumb').innerHTML = parts
    .map((p, i) => {
      const cls = i === parts.length - 1 && parts.length > 1 ? 'crumb-sym' : '';
      const sep = i < parts.length - 1 ? '<span class="crumb-sep">›</span>' : '';
      return `<span class="cb ${cls}">${p}</span>${sep}`;
    })
    .join('');
}

function activateTab(id) {
  if (!$(`.tab[data-tab="${id}"]`)) return;
  state.activeTab = id;
  $$('.tab').forEach((t) => {
    const on = t.dataset.tab === id;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on);
  });
  $$('.code').forEach((c) => { c.hidden = c.dataset.file !== id; });
  renderCrumbs(CRUMBS[id] || ['']);
  apply();
}

$$('.tab').forEach((t) => t.addEventListener('click', (e) => {
  if (e.target.closest('.tab-close')) {
    // mock: keep at least one tab alive
    if ($$('.tab').length > 1) t.remove();
    if (state.activeTab === t.dataset.tab) {
      const next = $('.tab');
      if (next) activateTab(next.dataset.tab);
    }
    return;
  }
  activateTab(t.dataset.tab);
}));

/* ----------------------------------------------------------------- tree */

$$('.node.folder').forEach((n) => n.addEventListener('click', () => {
  const branch = n.closest('.branch');
  branch.classList.toggle('open');
  n.setAttribute('aria-expanded', branch.classList.contains('open'));
}));

// mock: only these files carry editor content; the rest just highlight
const TAB_FOR_FILE = { 'main.rs': 'main-rs', 'lib.rs': 'lib-rs', 'tauri.conf.json': 'conf-json' };

$$('.node.file').forEach((n) => n.addEventListener('click', () => {
  $$('.node.file').forEach((f) => f.classList.remove('active'));
  n.classList.add('active');
  const tab = TAB_FOR_FILE[n.dataset.name];
  if (tab) activateTab(tab);
}));

/* ---------------------------------------------------------------- panel */

$$('.ptab').forEach((t) => t.addEventListener('click', () => {
  state.panelTab = t.dataset.ptab;
  state.panelOpen = true;
  $$('.ptab').forEach((x) => x.classList.toggle('active', x === t));
  $$('.panel-body [data-pv]').forEach((p) => { p.hidden = p.dataset.pv !== state.panelTab; });
  apply();
}));

/* -------------------------------------------------------------- resizers */

function makeResizer(node, axis, onMove) {
  node.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    node.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging');
    document.body.dataset.drag = axis;
    const move = (ev) => onMove(ev);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', () => {
      node.removeEventListener('pointermove', move);
      document.body.classList.remove('dragging');
      delete document.body.dataset.drag;
    }, { once: true });
  });
}

makeResizer($('[data-resize="sidebar"]'), 'col', (ev) => {
  const w = Math.min(420, Math.max(180, ev.clientX - 44));
  html.style.setProperty('--w-sidebar', `${w}px`);
});

makeResizer($('[data-resize="panel"]'), 'row', (ev) => {
  const h = Math.min(window.innerHeight - 200, Math.max(120, window.innerHeight - ev.clientY - 22));
  html.style.setProperty('--h-panel', `${h}px`);
});

/* ============================================================ palette === */

const scrim = $('#scrim');
const palette = $('#palette');
const palInput = $('#pal-input');
const palResults = $('#pal-results');
const palMode = $('#pal-mode');
let palItems = [];
let palIndex = 0;

/* ------------------------------------------------------------ mock data */

const COMMANDS = [
  { g: 'File', icon: 'i-plus', t: 'New File', d: 'Create an empty file in the workspace', k: 'new', act: 'noop' },
  { g: 'File', icon: 'i-folder', t: 'Open Folder…', d: 'Open a project directory', k: 'open', act: 'enterEditor' },
  { g: 'File', icon: 'i-file', t: 'Save', d: 'Save the active editor', k: 'save', act: 'noop' },
  { g: 'File', icon: 'i-file', t: 'Save All', d: 'Save every modified editor', act: 'noop' },
  { g: 'File', icon: 'i-x', t: 'Close Tab', d: 'Close the active editor', k: 'close', act: 'closeTab' },
  { g: 'View', icon: 'i-command', t: 'Command Palette', d: 'Run any command', k: 'paletteSP', act: 'noop' },
  { g: 'View', icon: 'i-search', t: 'Quick Open…', d: 'Go to file', k: 'files', act: 'quickOpen' },
  { g: 'View', icon: 'i-files', t: 'Toggle Sidebar', d: 'Show or hide the file tree', k: 'sidebar', act: 'toggleSidebar' },
  { g: 'View', icon: 'i-zap', t: 'Toggle Zen Mode', d: 'Editor only — the chrome disappears', k: 'zen', act: 'toggleZen' },
  { g: 'View', icon: 'i-terminal', t: 'Toggle Terminal', d: 'Show or hide the bottom panel', k: 'terminal', act: 'togglePanel' },
  { g: 'View', icon: 'i-search', t: 'Search in Project', d: 'Find text across files', k: 'search', act: 'showSearch' },
  { g: 'View', icon: 'i-gear', t: 'Open Settings', d: 'Theme, editor and files', k: 'settings', act: 'openSettings' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Dark', d: 'Warm neutral, soft amber accent', act: 'themeDark' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Light', d: 'Paper-like, soft daylight', act: 'themeLight' },
  { g: 'Preferences', icon: 'i-gear', t: 'Theme: Lumen Midnight', d: 'Cool blue-gray, deep focus', act: 'themeMidnight' },
  { g: 'Git', icon: 'i-git-branch', t: 'Commit…', d: 'Stage and commit changes', act: 'showGit' },
  { g: 'Git', icon: 'i-git-branch', t: 'Pull', d: 'Fetch and merge from origin', act: 'noop' },
  { g: 'Git', icon: 'i-git-branch', t: 'Push', d: 'Publish commits to origin', act: 'noop' },
  { g: 'Terminal', icon: 'i-terminal', t: 'New Terminal', d: 'Spawn a shell in the project root', k: 'terminal', act: 'togglePanel' },
  { g: 'Terminal', icon: 'i-terminal', t: 'Clear Terminal', d: 'Reset the scrollback', act: 'clearTerm' },
  { g: 'Developer', icon: 'i-zap', t: 'Toggle Welcome Screen', d: 'Preview the empty state', act: 'toggleWelcome' },
  { g: 'Developer', icon: 'i-command', t: 'Toggle Window Controls', d: 'Switch between macOS and Linux titlebar', act: 'toggleControls' },
  { g: 'Developer', icon: 'i-history', t: 'Reset Mock State', d: 'Restore the default layout', act: 'resetState' },
];

const FILES = [
  { name: 'main.rs', path: 'src', icon: 'i-file', recent: true },
  { name: 'lib.rs', path: 'src', icon: 'i-file', recent: true },
  { name: 'tauri.conf.json', path: '', icon: 'i-json', recent: true },
  { name: 'app.rs', path: 'src', icon: 'i-file' },
  { name: 'main.rs', path: 'src-tauri/src', icon: 'i-file' },
  { name: 'lib.rs', path: 'src-tauri/src', icon: 'i-file' },
  { name: 'default.json', path: 'src-tauri/capabilities', icon: 'i-json' },
  { name: 'build.rs', path: 'src-tauri', icon: 'i-file' },
  { name: 'Cargo.toml', path: 'src-tauri', icon: 'i-file' },
  { name: 'Cargo.toml', path: '', icon: 'i-file' },
  { name: 'package.json', path: '', icon: 'i-json' },
  { name: 'index.html', path: '', icon: 'i-file' },
  { name: 'styles.css', path: '', icon: 'i-file' },
  { name: 'app.js', path: '', icon: 'i-file' },
  { name: 'README.md', path: '', icon: 'i-file' },
];

/* -------------------------------------------------------------- helpers */

// subsequence fuzzy match → { score, idxs } or null
function fuzzy(q, text) {
  const t = text.toLowerCase();
  const s = q.toLowerCase();
  let ti = 0, score = 0, prev = -2;
  const idxs = [];
  for (const ch of s) {
    const i = t.indexOf(ch, ti);
    if (i < 0) return null;
    idxs.push(i);
    score += 1;
    if (i === prev + 1) score += 3;
    if (i === 0 || /[\s/._>-]/.test(t[i - 1])) score += 2;
    prev = i;
    ti = i + 1;
  }
  return { score, idxs };
}

function hl(text, idxs) {
  if (!idxs || !idxs.length) return esc(text);
  const set = new Set(idxs);
  let out = '', buf = '';
  for (let i = 0; i < text.length; i++) {
    if (set.has(i)) {
      if (buf) { out += esc(buf); buf = ''; }
      out += `<b class="hl">${esc(text[i])}</b>`;
    } else buf += text[i];
  }
  return out + esc(buf);
}

/* --------------------------------------------------------------- render */

function renderPalette() {
  const q = palInput.value.trim();
  palResults.innerHTML = '';
  palItems = [];

  if (state.overlay === 'commands') {
    let list;
    if (!q) {
      list = COMMANDS.map((c) => ({ ...c, hlT: esc(c.t) }));
    } else {
      list = COMMANDS
        .map((c) => { const m = fuzzy(q, c.t); return m && { ...c, m, hlT: hl(c.t, m.idxs) }; })
        .filter(Boolean)
        .sort((a, b) => b.m.score - a.m.score);
    }
    let lastGroup = null;
    list.forEach((c) => {
      if (!q && c.g !== lastGroup) {
        palResults.appendChild(el(`<div class="pal-group">${c.g}</div>`));
        lastGroup = c.g;
      }
      palItems.push(commandRow(c));
    });
  } else if (!q) {
    palResults.appendChild(el(`<div class="pal-group">Recent</div>`));
    FILES.filter((f) => f.recent).forEach((f) => palItems.push(fileRow(f, esc(f.name), esc(f.path))));
    palResults.appendChild(el(`<div class="pal-group">Project</div>`));
    FILES.filter((f) => !f.recent).forEach((f) => palItems.push(fileRow(f, esc(f.name), esc(f.path))));
  } else {
    FILES
      .map((f) => {
        const m = fuzzy(q, `${f.name} ${f.path}`);
        if (!m) return null;
        const n = f.name.length;
        return {
          f,
          score: m.score,
          hlName: hl(f.name, m.idxs.filter((i) => i < n)),
          hlPath: hl(f.path, m.idxs.filter((i) => i >= n).map((i) => i - n - 1)),
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)
      .forEach(({ f, hlName, hlPath }) => palItems.push(fileRow(f, hlName, hlPath)));
  }

  if (!palItems.length) {
    palResults.appendChild(el(`<div class="pal-empty">${state.overlay === 'files' ? 'No matching files' : 'No matching commands'}</div>`));
  }
  palIndex = 0;
  paintPal();
}

function commandRow(c) {
  const row = el(`<div class="pal-row" role="option">
    <svg class="icon pr-icon"><use href="#${c.icon}"/></svg>
    <span class="pr-title">${c.hlT}</span>
    <span class="pr-desc">${c.d}</span>
    ${c.k ? `<kbd class="kbd">${KB[state.platform][c.k]}</kbd>` : ''}
  </div>`);
  row._item = c;
  palResults.appendChild(row);
  return row;
}

function fileRow(f, hlName, hlPath) {
  const row = el(`<div class="pal-row" role="option">
    <svg class="icon pr-icon"><use href="#${f.icon}"/></svg>
    <span class="pr-title">${hlName}</span>
    <span class="pr-desc">${hlPath ? `${hlPath}/` : 'project root'}</span>
  </div>`);
  row._item = f;
  palResults.appendChild(row);
  return row;
}

function paintPal() {
  palItems.forEach((r, i) => r.classList.toggle('sel', i === palIndex));
  palItems[palIndex]?.scrollIntoView({ block: 'nearest' });
}

function movePal(d) {
  if (!palItems.length) return;
  palIndex = (palIndex + d + palItems.length) % palItems.length;
  paintPal();
}

function runPal(i) {
  const row = palItems[i];
  if (!row) { closePalette(); return; }
  const item = row._item;
  closePalette();
  if (item.name !== undefined) { // file row
    const tab = TAB_FOR_FILE[item.name];
    if (tab) activateTab(tab);
    return;
  }
  ACTIONS[item.act]?.();
}

/* ------------------------------------------------------------- actions */

const ACTIONS = {
  noop: () => {},
  enterEditor: () => setScreen('editor'),
  quickOpen: () => openPalette('files'),
  toggleSidebar,
  toggleZen,
  togglePanel,
  showSearch: () => showView('search'),
  showGit: () => showView('git'),
  openSettings: () => setScreen('settings'),
  themeDark: () => setTheme('dark'),
  themeLight: () => setTheme('light'),
  themeMidnight: () => setTheme('midnight'),
  closeTab: () => $('.tab.active .tab-close')?.click(),
  clearTerm: () => { $$('.pterm .tl').forEach((n, i) => { if (i > 0) n.remove(); }); },
  toggleWelcome: () => setScreen(state.screen === 'welcome' ? 'editor' : 'welcome'),
  toggleControls: () => { state.platform = state.platform === 'mac' ? 'linux' : 'mac'; apply(); },
  resetState: () => {
    Object.assign(state, {
      screen: 'editor', view: 'explorer', sidebarOpen: true, zen: false,
      panelOpen: false, panelTab: 'terminal', overlay: null, fs: 13.5, activeTab: 'main-rs',
    });
    html.style.removeProperty('--w-sidebar');
    html.style.removeProperty('--h-panel');
    $('#fs-value').textContent = '13.5';
    html.style.setProperty('--fs-code', '13.5px');
    activateTab('main-rs');
    apply();
  },
};

/* ------------------------------------------------------- open / close */

function openPalette(mode) {
  state.overlay = mode;
  palInput.value = '';
  palInput.placeholder = mode === 'files' ? 'Search files by name…' : 'Type a command…';
  palMode.textContent = mode === 'files' ? 'Files' : 'Command';
  $('#pal-mode-icon use').setAttribute('href', mode === 'files' ? '#i-search' : '#i-command');
  palette.hidden = false;
  scrim.hidden = false;
  requestAnimationFrame(() => { palette.classList.add('open'); scrim.classList.add('open'); });
  renderPalette();
  palInput.focus();
}

function closePalette() {
  if (!state.overlay) return;
  state.overlay = null;
  palette.classList.remove('open');
  scrim.classList.remove('open');
  setTimeout(() => { palette.hidden = true; scrim.hidden = true; }, 150);
  palInput.blur();
}

palInput.addEventListener('input', renderPalette);
scrim.addEventListener('click', closePalette);

palResults.addEventListener('click', (e) => {
  const row = e.target.closest('.pal-row');
  if (row) runPal(palItems.indexOf(row));
});
palResults.addEventListener('pointermove', (e) => {
  const row = e.target.closest('.pal-row');
  if (row) { palIndex = palItems.indexOf(row); paintPal(); }
});

$('#tb-palette').addEventListener('click', () => openPalette('commands'));

/* =========================================================== search === */

const sInput = $('#search-input');
let optCase = false;

// mock provider — in Tauri this comes from invoke('search_project', { query })
const SEARCH_DATA = [
  { file: 'src/main.rs', icon: 'i-file', lines: [
    { n: 4, t: '/// Single source of truth for one editor session.' },
    { n: 7, t: 'pub struct Session {' },
    { n: 21, t: "pub async fn save_session(&self, state: State<'_, App>) -> Result<(), Error> {" },
    { n: 22, t: 'let session = Session {' },
    { n: 30, t: 'let path = self.root.join(".tencode/session.json");' },
  ]},
  { file: 'src-tauri/src/lib.rs', icon: 'i-file', lines: [
    { n: 14, t: 'if let Some(session) = app.load_session() {' },
  ]},
];

function markText(text, positions, len) {
  let out = '', last = 0;
  positions.forEach((p) => {
    out += esc(text.slice(last, p)) + '<mark>' + esc(text.slice(p, p + len)) + '</mark>';
    last = p + len;
  });
  return out + esc(text.slice(last));
}

function renderSearch() {
  const q = sInput.value;
  const out = $('#search-results');
  const summary = $('#sr-summary');
  out.innerHTML = '';

  if (!q) {
    let total = 0;
    SEARCH_DATA.forEach((g) => {
      total += g.lines.length;
      out.appendChild(el(`<div class="sr-file"><svg class="icon chev"><use href="#i-chevron"/></svg><svg class="icon ficon"><use href="#${g.icon}"/></svg><span class="nname">${g.file}</span><span class="cnt">${g.lines.length}</span></div>`));
      g.lines.forEach((l) => out.appendChild(el(`<div class="sr-row"><span class="sr-ln">${l.n}</span><span class="sr-text">${esc(l.t)}</span></div>`)));
    });
    summary.textContent = `${total} results in ${SEARCH_DATA.length} files`;
    return;
  }

  const needle = optCase ? q : q.toLowerCase();
  let total = 0;
  const groups = [];
  SEARCH_DATA.forEach((g) => {
    const rows = [];
    g.lines.forEach((l) => {
      const hay = optCase ? l.t : l.t.toLowerCase();
      const pos = [];
      let idx = hay.indexOf(needle);
      while (idx >= 0) { pos.push(idx); idx = hay.indexOf(needle, idx + needle.length); }
      if (pos.length) { total += pos.length; rows.push({ n: l.n, html: markText(l.t, pos, needle.length) }); }
    });
    if (rows.length) groups.push({ file: g.file, icon: g.icon, rows });
  });

  groups.forEach((g) => {
    out.appendChild(el(`<div class="sr-file"><svg class="icon chev"><use href="#i-chevron"/></svg><svg class="icon ficon"><use href="#${g.icon}"/></svg><span class="nname">${g.file}</span><span class="cnt">${g.rows.length}</span></div>`));
    g.rows.forEach((r) => out.appendChild(el(`<div class="sr-row"><span class="sr-ln">${r.n}</span><span class="sr-text">${r.html}</span></div>`)));
  });
  summary.textContent = `${total} results in ${groups.length} files`;
}

sInput.addEventListener('input', renderSearch);
$('#opt-case').addEventListener('click', (e) => {
  optCase = !optCase;
  e.currentTarget.classList.toggle('on', optCase);
  renderSearch();
});
$('#search-replace-toggle').addEventListener('click', () =>
  $('.side-view[data-sv="search"]').classList.toggle('show-replace'));

/* ========================================================== settings === */

function setTheme(t) {
  state.theme = t;
  try { localStorage.setItem('tencode-theme', t); } catch { /* private mode */ }
  apply();
}

$$('.theme-card').forEach((c) => c.addEventListener('click', () => setTheme(c.dataset.themeSet)));

$$('.sw').forEach((s) => s.addEventListener('click', () => {
  const on = s.classList.toggle('on');
  s.setAttribute('aria-checked', on);
  if (s.id === 'sw-guides') app.classList.toggle('no-guides', !on);
  if (s.id === 'sw-liga') $$('.code').forEach((c) =>
    c.style.fontFeatureSettings = on ? '"calt" 1, "liga" 1' : '"calt" 0, "liga" 0');
}));

$$('#fs-dec, #fs-inc').forEach((b) => b.addEventListener('click', () => {
  state.fs = Math.min(18, Math.max(11, state.fs + (b.id === 'fs-inc' ? 0.5 : -0.5)));
  html.style.setProperty('--fs-code', `${state.fs}px`);
  $('#fs-value').textContent = state.fs.toFixed(1);
}));

/* ======================================================= keybindings === */

window.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();

  // palette is open → it owns the keyboard
  if (state.overlay) {
    if (e.key === 'Escape') { e.preventDefault(); closePalette(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); movePal(1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); movePal(-1); return; }
    if (e.key === 'Enter') { e.preventDefault(); runPal(palIndex); return; }
    if (mod && !e.shiftKey && key === 'p') { e.preventDefault(); closePalette(); openPalette('files'); return; }
    if (mod && e.shiftKey && key === 'p') { e.preventDefault(); closePalette(); openPalette('commands'); return; }
    return; // typing goes to the input
  }

  // app-level shortcuts
  if (mod && e.shiftKey && key === 'p') { e.preventDefault(); openPalette('commands'); return; }
  if (mod && !e.shiftKey && key === 'k') { e.preventDefault(); openPalette('commands'); return; }
  if (mod && !e.shiftKey && key === 'p') { e.preventDefault(); openPalette('files'); return; }
  if (mod && key === 'b') { e.preventDefault(); toggleSidebar(); return; }
  if (mod && e.shiftKey && key === 'z') { e.preventDefault(); toggleZen(); return; }
  if (mod && e.key === '`') { e.preventDefault(); togglePanel(); return; }
  if (mod && e.shiftKey && key === 'f') { e.preventDefault(); showView('search'); return; }
  if (mod && e.key === ',') { e.preventDefault(); setScreen('settings'); return; }
  // keep the browser out of the way for commands Tauri will own
  if (mod && (key === 's' || key === 'o')) { e.preventDefault(); return; }

  // hidden dev toggles: Alt+1…8 jump straight to each screen
  if (e.altKey && !mod && /^[1-8]$/.test(e.key)) {
    const n = Number(e.key);
    if (n === 1) setScreen('editor');
    if (n === 2) openPalette('commands');
    if (n === 3) openPalette('files');
    if (n === 4) toggleZen();
    if (n === 5) togglePanel();
    if (n === 6) showView('search');
    if (n === 7) setScreen('settings');
    if (n === 8) setScreen(state.screen === 'welcome' ? 'editor' : 'welcome');
  }
});

/* ============================================================== rail === */

$$('.rail-btn').forEach((b) => b.addEventListener('click', () => {
  const v = b.dataset.view;
  if (v === 'settings') { setScreen(state.screen === 'settings' ? 'editor' : 'settings'); return; }
  if (state.screen !== 'editor' || state.view !== v) { showView(v); return; }
  toggleSidebar(); // clicking the active view toggles the sidebar
}));

/* ================================================== misc wiring ======= */

$$('.w-recent-row, [data-act="open-folder"]').forEach((b) =>
  b.addEventListener('click', () => setScreen('editor')));
$('[data-act="clone"]')?.addEventListener('click', () => {});
$$('[data-act="git-view"]').forEach((b) => b.addEventListener('click', () => showView('git')));
$$('[data-act="problems"]').forEach((b) => b.addEventListener('click', () => {
  state.panelOpen = true;
  state.panelTab = 'problems';
  $$('.ptab').forEach((x) => x.classList.toggle('active', x.dataset.ptab === 'problems'));
  $$('.panel-body [data-pv]').forEach((p) => { p.hidden = p.dataset.pv !== 'problems'; });
  apply();
}));

/* ================================================================ init */

try {
  const t = localStorage.getItem('tencode-theme');
  if (t && ['dark', 'light', 'midnight'].includes(t)) state.theme = t;
} catch { /* private mode */ }

renderSearch();
activateTab('main-rs');
apply();

// bring the mock cursor row into view once layout settles
requestAnimationFrame(() => $('.line[data-ln="24"]')?.scrollIntoView({ block: 'center' }));
```

## Screen checklist

| # | Screen | Trigger |
|---|--------|---------|
| 1 | Main editor view | Default on load · `Alt+1` · palette → "Reset Mock State" |
| 2 | Command palette | `Ctrl+K` or `Ctrl+Shift+P` · titlebar-right chip · `Alt+2` |
| 3 | Quick file open | `Ctrl+P` (or `Ctrl+P` while palette is open to switch modes) · `Alt+3` |
| 4 | Sidebar collapsed / Zen | `Ctrl+B` toggles sidebar · `Ctrl+Shift+Z` or `Alt+4` for Zen (chrome fully disappears) |
| 5 | Terminal panel | `` Ctrl+` `` or `Alt+5` · Problems/Output tabs inside; statusbar warnings also open Problems |
| 6 | Search in project | `Ctrl+Shift+F` or `Alt+6` · rail Search icon (functional filter + match-case toggle) |
| 7 | Settings | `Ctrl+,` or `Alt+7` · rail gear (live theme switcher + font-size stepper) |
| 8 | Welcome / empty state | `Alt+8` · palette → "Developer: Toggle Welcome Screen" (sidebar hides, "No folder opened") |

In a plain browser, `Ctrl+K`/`Ctrl+P` are also browser shortcuts — every trigger here was verified working, but if your browser steals one, use the `Alt+N` dev jumps or the palette. Inside Tauri's webview all of them are exclusive to the app.

## Next steps for Tauri wiring

1. **Fonts** — drop `Inter-Regular/Medium/SemiBold.woff2` and `JetBrainsMono-Regular/Italic.woff2` into `fonts/`; the `@font-face` rules in `tokens.css` are already pointing there (0 network requests, they 404 silently until present).
2. **Window shell** — `tauri.conf.json` mock in the tab shows the target config: `"decorations": false`, `minWidth: 900`, `minHeight: 560`; the titlebar already carries `data-tauri-drag-region`, and the win-control buttons map to `getCurrentWindow().minimize()/toggleMaximize()/close()`.
3. **Rust commands** — implement `list_dir`, `read_file`, `search_project`, `git_status`, `open_folder` (signatures documented at the top of `app.js`); replace the mock providers (`COMMANDS`/`FILES`/`SEARCH_DATA`/tree markup) with `invoke()` results — only `apply()` and the render functions need to know.
4. **Editor engine** — `npm i @codemirror/state @codemirror/view @codemirror/language @codemirror/legacy-modes`, mount a CodeMirror 6 EditorView into `#editor-surface`, delete the static `.code` blocks, and map the `--syn-*` tokens to a CodeMirror highlight theme (they're the single source of truth).
5. **Persistence** — theme already persists via `localStorage`; move session state (open tabs, cursor, panel size) into the `Session` struct the mock's Rust file describes, saved to `.tencode/session.json`.


## 👤 User — 2026-11-16 23:07

baik sekarang engine nya


## 🤖 Assistant — 2026-11-16 23:10

UI sudah terkunci dan terverifikasi — sekarang mengganti editor statis dengan mesin yang benar-benar berfungsi. Rencana: vanilla `engine.js` (buffer nyata, tokenizer, caret, seleksi, input, undo, clipboard, pencocokan kurung) yang dirender ke dalam sistem visual yang sama (`.line/.ln/.lc`, `--syn-*`), kemudian menghubungkan tab/statusbar/pencarian dengannya.


## 🤖 Assistant — 2026-11-16 23:16

Sekarang mesinnya — inti dari pekerjaan ini:


## 🤖 Assistant — 2026-11-16 23:17

Draf mesin memiliki beberapa fungsi kasar (`newline`, gerakan kata, pasangan otomatis dengan seleksi) yang perlu saya perbaiki sebelum dipasang — menerapkan perbaikan sekarang:


## 🤖 Assistant — 2026-11-16 23:19

Sekarang kita akan merombak `index.html` — menghapus mock statis dari `#editor-surface` (engine sekarang berisi):


## 🤖 Assistant — 2026-11-16 23:19

Sekarang untuk CSS lapisan mesin di `components.css`:


## 🤖 Assistant — 2026-11-16 23:19

Sekarang lakukan wiring `app.js`:


## 🤖 Assistant — 2026-11-16 23:20

Sintaks sudah rapi. Sekarang lakukan pemeriksaan langsung di browser:


## 🤖 Assistant — 2026-11-16 23:21

Engine sudah berjalan — 46 baris, kursor di Ln 24 Col 17. Sekarang lakukan pengujian interaksi secara langsung:


## 🤖 Assistant — 2026-11-16 23:21

Ketik/undo/redo/modified-dot semuanya berhasil. Selanjutnya: bracket matching, auto-indent, pemilihan kata:


## 🤖 Assistant — 2026-11-16 23:22

Kurung, enter-indent, dan pemilihan kata sudah hampir semuanya berfungsi dengan baik — tetapi dedent pada `}` tidak berfungsi (kursor berakhir di Col 14 alih-alih menyusut ke Col 10). Izinkan saya mendiagnosisnya langkah demi langkah:


## 🤖 Assistant — 2026-11-16 23:23

Kode yang dikirim sudah benar tetapi cabang dedent tidak berjalan. Mari saya buat probe event shape secara langsung:


## 🤖 Assistant — 2026-11-16 23:23

Tidak ada keydown sama sekali untuk karakter yang diketik — IAB `type()` harus mengambil jalur yang berbeda. Biar saya periksa peristiwa apa yang sebenarnya terjadi:


## 🤖 Assistant — 2026-11-16 23:24

Teks yang diketik mencapai buffer tanpa ada event DOM yang bisa saya lihat. Izinkan saya mencoba `press("}")` (yang mengirimkan keydown yang sebenarnya) daripada `type()`, dan memeriksa pada level dokumen:


## 🤖 Assistant — 2026-11-16 23:24

`press("}")` membuktikan bahwa engine sudah benar — sisi harness `type()` melewati keydown (artefak otomatisasi, bukan masalah engine). Tetapi pengujian dblclick mengungkap adanya bug nyata: `PointerEvent.detail` adalah 0 pada pointerdown, sehingga deteksi klik ganda/klik tiga tidak akan pernah berfungsi dengan mouse yang sebenarnya pun. Memperbaikinya dengan penghitungan klik manual:


## 🤖 Assistant — 2026-11-16 23:25

Pemilihan teks tetap tidak berfungsi — izinkan saya memeriksa apakah `pointerdown` benar-benar muncul selama `dblclick` di surface ini:


## 🤖 Assistant — 2026-11-16 23:26

`dblclick` milik surface hanya mengirimkan satu `pointerdown` — jadi saya akan melakukan verifikasi manual `click counter` secara langsung dengan dua `pointerdown` sintetis, ditambah `drag selection` yang benar:


## 🤖 Assistant — 2026-11-16 23:26

Klik ganda memilih "nanoid" dengan benar. Tapi drag menghasilkan 5 rects, bukan 1 — mari saya periksa apa yang sebenarnya diseleksi:


## 🤖 Assistant — 2026-11-16 23:27

Drag selection sudah tepat (1 rect, 11 karakter, Ln 5). Sekarang pemeriksaan visual — ini merupakan deliverable UI, jadi saya akan mengambil screenshot untuk kondisi-kondisi utama:


## 🤖 Assistant — 2026-11-16 23:28

Engine merender pixel-perfect. Sidebar masih berada di tampilan pencarian dari pengujian lompatan — pulihkan ke tampilan default dan tangkap status-state yang tersisa:


## 🤖 Assistant — 2026-11-16 23:28

Cocok dengan mock yang disetujui. Sekarang palette + selection + zen:


## 🤖 Assistant — 2026-11-16 23:29

Zen sudah full-bleed dan rapi. Pemeriksaan terakhir — stepper ukuran font harus mengukur ulang caret — lalu pulihkan:


## 🤖 Assistant — 2026-11-16 23:29

Stepper tidak menggerakkan caret — biarkan saya meng-debug pipeline pengukuran secara langsung:


## 🤖 Assistant — 2026-11-16 23:29

Pengukuran pipeline telah terbukti benar (cw skala 8.0→10.0, karet bergerak 171→203→171). Anomali stepper sebelumnya adalah artefak zen-state. Verifikasi end-to-end yang bersih:


## 🤖 Assistant — 2026-11-16 23:30

UI stepper tidak memanggil `relayout`, sementara panggilan `Engine.relayout()` langsung berfungsi. Memeriksa handler:


## 🤖 Assistant — 2026-11-16 23:30

Replikasi manual berfungsi (171→187→171) — jadi kegagalan UI-button bersifat spesifik. Instrumentasikan tombol yang sebenarnya:


## 🤖 Assistant — 2026-11-16 23:31

`calls:2` adalah ink + dec (keduanya dibaca setelah kejadian) — menghilangkan teori. Saya akan mencoba reproduksi terbersih yang mungkin — pemuatan ulang baru, satu klik, membaca langsung:


## 🤖 Assistant — 2026-11-16 23:32

Teka-teki terselesaikan — itu bukan bug: font fallback sistem ini membulatkan lebar karakter ke piksel integer (13.5px dan 14px keduanya dibulatkan menjadi 8px/char, itulah sebabnya caret tidak bergerak; pada 15/16/18px, relayout terbukti menggerakkannya ke 187/203px). Rendered text itu sendiri memang tidak berubah di antara kedua ukuran tersebut. Engine konsisten secara internal. Restorasi akhir + pemeriksaan kesehatan:


## 🤖 Assistant — 2026-11-16 23:32

State dibersihkan. Memperbarui memori proyek dengan status engine:


## 🤖 Assistant — 2026-11-16 23:33

**Engine-nya sudah hidup.** `#editor-surface` bukan lagi mockup statis — sekarang ada editor sungguhan di situ, tetap vanilla tanpa dependency, tanpa build step, dan tanpa satu pun request jaringan.

## Apa yang dibangun — [engine.js](/home/tensanq/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3/engine.js) (~1000 baris)

- **Buffer nyata per tab** — array of lines + selection + undo/redo stack per file. Tiga file contoh pindah ke JS sebagai teks biasa (bukan lagi HTML span).
- **Tokenizer Rust & JSON** — whole-buffer, jadi block comment & multi-line string membawa state antar baris. Output-nya span `.tk-*` yang sama dengan mock, jadi tema/garis indent/ligature toggle semua tetap jalan tanpa diubah.
- **Input lewat textarea tersembunyi** — caret & seleksi digambar sendiri (overlay `.sel-rect` + `.ed-caret`), klik/drag/dblclick/triple-click, navigasi penuh (arrow, word-wise dengan Ctrl, Home pintar, PageUp/Down, select all).
- **Edit cerdas**: auto-indent Enter (termasuk expand antara `{ }`), auto-pair `(` `[` `{` `"` dengan skip-over & wrap seleksi, dedent saat mengetik `}`, Tab/Shift+Tab indent blok.
- **Undo/redo** dengan coalescing 700 ms; **Ctrl+Shift+Z = redo saat fokus di editor** (zen tetap bisa lewat palette/Alt+4).
- **Bracket matching** live — caret di samping `{` menyorot pasangannya lintas baris.
- Clipboard (copy/cut/paste), gutter sticky saat scroll horizontal, statusbar **Ln/Col live**, tab otomatis muncul titik *modified*, `Ctrl+S` menyimpan (membersihkan dot).

## Integrasi — minim & rapi

`app.js` hanya diubah di persendian: `activateTab → Engine.show()`, klik hasil pencarian sekarang **melompat ke barisnya di editor**, stepper ukuran font → `Engine.relayout()`, palette tutup → fokus balik ke editor. Untuk Tauri nanti: `Engine.open(id, name, lang, text)` ← `invoke('read_file')`, `Engine.save()` ← `invoke('write_file')` — sudah berkomen di file.

## Terverifikasi di browser (semua lolos)

| Uji | Hasil |
|---|---|
| Boot: 46 baris, caret **Ln 24, Col 17**, tema/indent guide utuh | ✓ |
| Mengetik → token berwarna, titik modified, statusbar ikut | ✓ |
| Ctrl+Z / Ctrl+Shift+Z (tidak memicu zen) | ✓ |
| Bracket `{` baris 22 ↔ `}` baris 27 tersorot | ✓ |
| Enter setelah `{` → indent 12 spasi; ketik `}` → dedent ke kolom `{` (Col 10) | ✓ |
| Word-select (dblclick) & drag seleksi multi-baris | ✓ |
| Pindah tab (lib.rs 22 baris, tauri.conf.json 26 baris + token JSON) | ✓ |
| Klik hasil pencarian → lompat ke baris 4 main.rs | ✓ |
| Palette overlay, Zen mode full-bleed, theme switch — semua masih utuh | ✓ |

Satu temuan menarik saat verifikasi: font mono fallback sistem ini membulatkan lebar glyph ke piksel bulat (13.5px dan 14px sama-sama 8.0 px/karakter), jadi caret "tidak gerak" di 14px itu memang render yang benar — terbukti gerak di 15/16/18px. Begitu font JetBrains Mono asli di-bundle, semuanya halus.

Preview masih jalan di [127.0.0.1:8433](http://127.0.0.1:8433/index.html) — silakan coba ketik langsung. Kalau engine ini sudah oke, langkah berikutnya tinggal wiring Tauri (`list_dir`/`read_file`/`write_file` di Rust + bundle font), atau mau saya lanjut ke bagian mana dulu?


## 👤 User — 2026-11-17 05:07

buatkan tasks list


## 🤖 Assistant — 2026-11-17 05:08

Task list dibuat — [TASKS.md](/home/tensanq/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3/TASKS.md), dengan struktur 5 fase:

| Fase | Isi | Status |
|---|---|---|
| **0** | Baseline: mockup UI + engine vanilla | ✅ selesai |
| **1** | Fondasi Tauri — struktur project, window config, window controls, bundle font | 🚧 berikutnya |
| **2** | Bridge Rust — `read_file`/`write_file`, `list_dir`, `open_folder`, `search_project`, `git_status`, persist sesi `.tencode/session.json` | pending |
| **3** | Engine produksi — tab dinamis, registry bahasa, guard file besar, dirty-check quit | pending |
| **4** | Polish & rilis — ikon, `tauri build`, keyboard final pass, backlog v2 (terminal nyata, minimap, LSP) | pending |

Beberapa keputusan desain yang sudah saya kunci di dalamnya biar konsisten dengan prinsip project:

- **Tanpa bundler** — frontend tetap vanilla, `frontendDist` langsung ke folder web + `withGlobalTauri: true` supaya `window.__TAURI__` tersedia tanpa npm sama sekali.
- **Urutan command mengikuti komentar yang sudah ada** di header `engine.js`/`app.js` — `Engine.open()` dan `Engine.save()` adalah titik sambungnya, tidak perlu refactor engine.
- Tiap task punya **acceptance criteria** singkat (misal 1.1 selesai = `cargo tauri dev` buka window dengan mock utuh).
- Catatan teknis dari verifikasi kemarin (font fallback px-bulat, quirks IAB testing, zen vs redo) dicatat di bawah biar tidak ketuker lagi nanti.

Session todo saya juga sudah diselaraskan ke fase 1–2. Mau langsung mulai **1.1 (struktur Tauri)** — saya bisa scaffold `src-tauri/` + `tauri.conf.json` sekarang?


## 👤 User — 2026-11-17 05:10

lnjutkan pakai sub agent biar cepet


## 🤖 Assistant — 2026-11-17 05:10

Siap — saya pecah kerjaan jadi dua sub-agent paralel: satu pegang semua `src-tauri/` (Rust), satu pegang semua frontend (window controls, integrasi invoke, font). Kontrak API saya tetapkan sendiri di prompt biar tidak molor. Cek lingkungan dulu:


## 🤖 Assistant — 2026-11-17 05:11

Cargo tidak ada di mesin ini (Rust files ditulis siap-compile, build nanti di mesin kamu), jaringan OK, node OK. Meluncurkan dua agent paralel:


## 🤖 Assistant — 2026-11-17 05:20

Kedua agent selesai. Ada satu ketidaksesuaian lintas-agent yang dilaporkan frontend agent sendiri (format `activeTab` sesi: frontend kirim `''`, kontrak Rust `usize`) — saya verifikasi dan perbaiki. Cek menyeluruh dulu:


## 🤖 Assistant — 2026-11-17 05:20

Ketemu: `app.js:848` kirim `activeTab` sebagai string (`state.activeTab` = path tab), padahal kontrak Rust `usize`. Perbaiki kedua sisi (frontend kirim index, Rust dapat `#[serde(default)]` sebagai bala bantuan):


## 🤖 Assistant — 2026-11-17 05:20

Satu bug lanjutan di sisi restore: `session.activeTab` sekarang berupa index, tetapi `tabById(session.activeTab)` mencari berdasarkan path. Memperbaiki, lalu memeriksa `search path`:


## 🤖 Assistant — 2026-11-17 05:21

Path search absolut ✓ (walkdir dari root absolut). Sekarang regresi browser mode-mock (tanpa Tauri) — wajib tetap utuh, plus cek font baru benar-benar termuat:


## 🤖 Assistant — 2026-11-17 05:21

Server preview mati saat sesi restart — nyalakan lagi:


## 🤖 Assistant — 2026-11-17 05:21

Font termuat tapi caret masih 171px (metric fallback) — cek apakah relayout pasca-font jalan:


## 🤖 Assistant — 2026-11-17 05:21

512 = pembulatan advance 8.1→8.0 per glyph di webview ini (sama seperti fallback sebelumnya) — artinya metrik konsisten; bentuk hurufnya yang beda. Cek visual + jalankan regresi interaksi penuh:


## 🤖 Assistant — 2026-11-17 05:22

Font asli sudah aktif dan semua regresi hijau. Perbarui TASKS.md, todo, dan memori:


## 🤖 Assistant — 2026-11-17 05:22

**Fase 1 + 2 selesai — dua sub-agent jalan paralel, hasilnya sudah saya audit dan perbaiki.**

## Yang dibuat agent 1 — backend `src-tauri/` (Rust, siap compile)

- [Cargo.toml](/home/tensanq/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3/src-tauri/Cargo.toml) (tauri 2, serde, walkdir, rfd), [build.rs](/home/tensanq/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3/src-tauri/build.rs), [main.rs](/home/tensanq/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3/src-tauri/src/main.rs)
- [lib.rs](/home/tensanq/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3/src-tauri/src/lib.rs) — **8 command lengkap**, semua `Result<T, String>` + serde camelCase:
  `list_dir` (dirs-first, dotfiles hidden) · `read_file` (lossy UTF-8) · `write_file` · `open_folder` (dialog rfd) · `search_project` (walkdir dengan prune `.git/target/node_modules`, file <1 MiB, cap 500) · `git_status` (shell `git status --porcelain`, bukan git2 — lebih ringan) · `save_session`/`load_session` (`.tencode/session.json`)
- [tauri.conf.json](/home/tensanq/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3/src-tauri/tauri.conf.json) — `frontendDist: "../"`, **`withGlobalTauri: true`** (tanpa bundler/npm), window frameless 1240×800 min 900×560 · [capabilities/default.json](/home/tensanq/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3/src-tauri/capabilities/default.json)

## Yang dibuat agent 2 — frontend (parallel, file beda jadi konflik nol)

- **Window controls** — tombol titlebar (mac dots + ikon Linux) → `getCurrentWindow().minimize()/toggleMaximize()/close()`; no-op di browser, mousedown tidak memicu drag titlebar
- **Tree dinamis** — `list_dir` per expand (lazy + cache), markup/kelas visual sama persis
- **Tab dinamis** — id tab = path file; `read_file → Engine.open`; crumbs dari path; bahasa per ekstensi
- **Search live** — debounce 250 ms → `search_project`, klik hasil tetap lompat ke barisnya
- **Git pane + dot di tree**, **sesi restore saat boot** (tab hilang di-skip), **"Open Folder"** dari welcome & palette
- **Font di-bundle** — 5 woff2 (Inter 400/500/600 + JetBrains Mono 400/italic) sudah di `fonts/`, terverifikasi termuat di browser

## Audit saya — 1 bug lintas-agent ketangkap & dibetulkan

Agent frontend kirim `activeTab` sesi sebagai **string** (id tab), kontrak Rust minta **usize** → `save_session` akan gagal diam-diam. Fixed dua sisi: frontend kirim index numerik, Rust dapat `#[serde(default)]`; plus fix di `restoreSession` yang memakai index seolah path.

## Verifikasi

`node --check` ✓, JSON valid ✓, font valid ✓, dan **regresi browser lengkap hijau**: boot 46 baris + caret Ln 24 Col 17, mengetik/undo, pindah tab, search jump, palette, window controls no-op — mode mock tanpa Tauri **identik seperti sebelumnya** (semua guard `TAURI` bekerja).

**Satu hal yang belum bisa saya buktikan di sini:** rustc/cargo tidak ada di workspace ini, jadi Rust-nya compile-ready tapi belum pernah dikompilasi. Di mesin kamu tinggal:

```
cargo install tauri-cli   # sekali
cargo tauri dev           # dari root project
```

[TASKS.md](/home/tensanq/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3/TASKS.md) sudah saya update — Fase 1 & 2 dicoret, tinggal Fase 3 (tab dinamis finishing, registry bahasa, guard file besar) dan Fase 4 (ikon, `tauri build`). Mau lanjut Fase 3 dengan sub-agent juga?


## 👤 User — 2026-11-17 05:23

pokoknya gas sampe selesai mau ku tinggal


## 🤖 Assistant — 2026-11-17 05:23

Siap — gas sampai tuntas Fase 3 + 4 (yang bisa dikerjakan tanpa cargo). Cek satu dependency untuk ikon dulu, lalu luncurkan dua sub-agent paralel lagi:


## 🤖 Assistant — 2026-11-17 05:24

PIL ada — gampang. Luncurkan dua sub-agent paralel:


## 🤖 Assistant — 2026-11-17 05:39

Kedua agent selesai. Sekarang audit menyeluruh — syntax, kontrak, ikon, lalu regresi browser:


## 🤖 Assistant — 2026-11-17 05:39

Ikon rapi dan on-brand. Sekarang regresi lengkap fitur Fase 3 di browser (dengan stub `confirm` supaya tidak menggantung):


## 🤖 Assistant — 2026-11-17 05:39

Inti Fase 3 lolos semua. Lanjut big-file guard + tokenizer baru:


## 🤖 Assistant — 2026-11-17 05:40

Semua lolos kecuali satu — `editable: false` — tapi itu salah ekspektasi test saya (caret di akhir baris 1, bukan baris 2500). Verifikasi ulang dengan benar:


## 🤖 Assistant — 2026-11-17 05:40

Buffer besar editable ✓. Finalisasi — reload bersih + screenshot akhir:


## 🤖 Assistant — 2026-11-17 05:40

Keadaan bersih sempurna. Finalisasi TASKS.md, memory, dan todo:


## 🤖 Assistant — 2026-11-17 05:41

**Beres — Fase 3 + 4 tuntas. Semua yang bisa dikerjakan tanpa Rust sudah selesai dan terverifikasi.** 🏁

## Yang rampung malam ini (2 sub-agent paralel + audit saya)

**Fase 3 — Engine produksi**
- **Close-tab dirty confirm** — tutup tab yang belum disimpan → "Discard changes to main.rs?" (decline = batal, terverifikasi dua jalur)
- **Ctrl+N** untitled buffer · **Ctrl+W** close · **Ctrl+O** dialog open-folder · **Ctrl+Shift+S** Save All
- **Untitled save flow** — Rust command baru `save_file_dialog` (native save dialog) + `Engine.setPath()` yang me-rekey buffer/tab tanpa kehilangan undo history
- **Guard file besar** — >2.000 baris: indent guide off + notice bar; >10.000 baris: read-only (typing diblokir, navigasi/copy tetap jalan) — keduanya teruji di browser
- **Registry bahasa** — tokenizer baru **TOML** (section/key/string/komentar) dan **Markdown** (heading, code fence lintas baris, quote, list, inline code)

**Fase 4 — Polish**
- **Ikon app** — [icon.png/ico/icns](/home/tensanq/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3/src-tauri/assets/icons/) digenerate PIL: kotak rounded #141414, monogram T amber, dash kode teal — pas dengan Lumen Dark; `bundle.icon` terpasang
- **README.md** — fitur, struktur, cara run

## Verifikasi (browser, mode mock)

Boot utuh (3 tab, Ln 24 Col 17) · dirty-confirm ✓ · Ctrl+N/W ✓ · notice besar/read-only ✓ · toml & markdown token ✓ · `node --check` + JSON valid ✓ · screenshot akhir bersih di atas.

## Satu-satunya yang tersisa — di mesin kamu

```
cargo install tauri-cli    # sekali
cargo tauri dev            # dari folder project
cargo tauri build          # kalau mau installer
```

Di workspace ini rustc tidak ada, jadi kode Rust (9 command) adalah *compile-ready tapi belum pernah dikompilasi* — kalau ada error compile waktu `dev`, kabari saja pesannya.

Semua state proyek, keputusan desain, dan gotchas sudah saya catat di [TASKS.md](/home/tensanq/.zcode/workspace/draft-22b8ba76-d1e5-47f5-83b9-a9f96548a4e3/TASKS.md) dan memory — sesi berikutnya bisa langsung lanjut tanpa scan ulang. TenCode: **dari mockup ke editor Tauri siap-jalan dalam dua sesi**. Selamat tinggal, tinggal `cargo tauri dev` 🚀


## 👤 User — 2026-11-17 05:42

lanjutkan


## 🤖 Assistant — 2026-11-17 05:42

Kabar bagus: **webkit2gtk-4.1, GTK3, libsoup3 sudah terpasang** — semua system deps Tauri Linux tersedia, dan gcc ada. Artinya saya bisa verifikasi compile-nya beneran: install rustup user-local (tanpa sudo), lalu `cargo check`. Jalankan di background sambil saya benahi gap kecil yang tertinggal:


## 🤖 Assistant — 2026-11-17 05:43

rustup masih mengunduh. Sambil menunggu, verifikasi perbaikan setPath di browser:


## 🤖 Assistant — 2026-11-17 05:43

Halaman belum di-reload setelah patch — muat ulang dulu:


## 🤖 Assistant — 2026-11-17 05:43

`setPath` kini mengalihkan bahasa secara otomatis (plain → Rust token setelah disimpan sebagai `x.rs`). Silakan cek status instalasi Rust:


## 🤖 Assistant — 2026-11-17 05:45

Rust terpasang. Verifikasi cargo, lalu jalankan `cargo check` (background — ratusan crate):


## 🤖 Assistant — 2026-11-17 05:46

Sambil menunggu compile, tutup satu gap yang ditinggalkan agent: **Quick Open (Ctrl+P) masih mock** di mode Tauri. Baca kode palette sekarang:


## 🤖 Assistant — 2026-11-17 05:46

`cargo check` gagal cepat — baca lognya:


## 🤖 Assistant — 2026-11-17 05:46

Aneh — `cargo` mendapat argv[0] dari AppImage ZCode. Debug resolusi PATH:


## 🤖 Assistant — 2026-11-17 05:46

Ketahuan: sandbox ZCode me-rewrite argv[0] ke nama AppImage, jadi proxy rustup (multicall binary) menolak. Solusi: panggil **cargo asli dari toolchain** langsung, dengan `RUSTC` eksplisit:


## 🤖 Assistant — 2026-11-17 05:47

Stable toolchain ada. Jalankan `cargo check` langsung dari bin toolchain:


## 🤖 Assistant — 2026-11-17 05:47

Sambil menunggu compile (~10–15 menit), lanjut menghubungkan Quick Open ke file asli. Membaca bagian palette yang relevan di app.js saat ini:


## 🤖 Assistant — 2026-11-17 05:47

Sekarang wiring frontend. Baca dulu bagian yang belum saya Read (runPal, ACTIONS, openPath):


## 🤖 Assistant — 2026-11-17 05:48

Cek progres `cargo check`:


## 🤖 Assistant — 2026-11-17 05:48

Rust 1.100 jalan via binary toolchain langsung ✓. Compile berjalan di background. Sambil menunggu, regresi Quick Open mode-mock di browser:


## 🤖 Assistant — 2026-11-17 05:48

Quick Open mock utuh. Menunggu hasil `cargo check`:


## 🤖 Assistant — 2026-11-17 05:59

Masih berjalan (output di-buffer oleh `tail`). Cek progres via ukuran cache:


## 🤖 Assistant — 2026-11-17 05:59

Progres bagus (1.5 G artifact, 2 rustc aktif). Lanjut menunggu:


## 🤖 Assistant — 2026-11-17 06:03

20 error E0255 — klasik: fungsi command terdefinisi ganda di lib.rs. Cari duplikatnya:


## 🤖 Assistant — 2026-11-17 06:04

Tidak ada fungsi yang duplikat — masing-masing sekali. Berarti penyebabnya `use` bentrok dengan definisi makro. Jalankan ulang check (cached, cepat) untuk melihat semua error:


## 🤖 Assistant — 2026-11-17 06:07

Cek kepala lib.rs — dicari `use` yang bisa bentrok dengan makro:


## 🤖 Assistant — 2026-11-17 06:07

Impor bersih. Melihat daftar lengkap 20 error dari run cached yang sedang berjalan:


## 🤖 Assistant — 2026-11-17 06:10

Format ter-pangkas oleh grep saya — tampilkan satu error utuh dengan span lengkap:


## 🤖 Assistant — 2026-11-17 06:19

tauri 2.12.6 + macros 2.7.5 — versi tunggal. Dugaan kuat sekarang: interaksi rustc 1.100 (sangat baru, rilis minggu lalu) dengan ekspansi makro tauri. Dua langkah paralel: repro minimal + cari issue upstream:


## 🤖 Assistant — 2026-11-17 06:20

**Ketemu akar masalahnya** — issue Tauri yang dikenal: `pub` pada fungsi `#[tauri::command]` di layout lib.rs menyebabkan bentrok makro `__cmd__X`. Solusinya: hapus `pub` dari fungsi command (mereka tetap terlihat oleh `generate_handler!` karena satu modul). Terapkan:


## 🤖 Assistant — 2026-11-17 06:22

Repro minimal gagal dengan error yang sama — **diagnosis terkonfirmasi**: `pub` + `#[tauri::command]` di lib.rs = E0255 (bug/limitasi tauri-macros 2.7.5 yang dikenal). Fix kita sesuai rekomendasi upstream. Tunggu hasil check setelah fix:
