# TenCode

A minimal Tauri 2 code editor — the code is the hero, the chrome disappears.

![TenCode editor](docs/assets/screenshot.png)

## Features

- Three themes (design tokens, switched live from the settings popover)
- Vanilla editor engine — buffers, tokenizing, undo, bracket matching
- Large files: virtualized rendering (about 100 line nodes whatever the file size), incremental syntax highlighting (an edit re-lexes only until the lexer state converges), files up to 100,000 lines editable (read-only above), indent guides and bracket matching at every size. Over 10,000 lines autocomplete is off (notice) and find re-counts after 250 ms.
- Command palette for fast actions
- Zen mode (chrome fades out, only the buffer remains)
- Frameless window with a custom draggable titlebar
- Split editor: up to 4 editor groups in a nested split layout (any group can be split in any direction, e.g. the left group top/bottom while the right one stays whole), each with its own tab bar, breadcrumb, caret and
  scroll. The same file in two groups is one shared buffer (live mirror, one undo stack, one dirty flag).
  `Ctrl+\` split right, `Ctrl+Shift+\` move the active tab to the next group, `Ctrl+1..4` focus group N,
  `F6` / `Shift+F6` next / previous group. Drag a tab onto another tab bar, onto another group's body (center = move), or onto the
  left/right/top/bottom part of a group's body to open a new group on that side (a translucent overlay previews the
  half the new group takes). Every group offers every edge whose split fits (240 px wide / 160 px tall per group, 4 groups max); if not, dropping on that band shows "Not enough room to split here". The tab strip scrolls with the mouse wheel. Every branch has its own dividers: drag to resize (min 240 px wide / 160 px tall), double-click or Enter equalizes that branch, arrows resize.
  `Ctrl+Alt+Arrow` (`Cmd+Alt+Arrow` on macOS) focuses the neighbouring group by geometry (best effort: GNOME/XFCE/MATE bind it to workspace switching; use the palette entries Focus Group Left/Right/Up/Down there).
  Palette (`Editor Groups`): Move Tab to Left/Right/Up/Down Group, Split Down, Close Group, Maximize, Equalize, Toggle Layout Orientation (rotates the active group's split), Increase / Decrease
  Group Size. Layout is saved in `.tencode/session.json` as a v3 tree (v1 and v2 sessions still load).
- **Autocomplete** (no LSP): word completion from every open buffer plus the language keywords, fuzzy ranked (prefix, then camelCase/underscore boundary, then subsequence; recent and nearby words first). Opens automatically after 2 identifier characters, never inside comments or strings. `Ctrl+Space` (`⌃ Space` on macOS) opens it manually anywhere; if IBus or the OS grabs that key, use the palette entry "Editor: Trigger Suggestions". `Up/Down/PageUp/PageDown/Home/End` move, `Enter` or `Tab` accept (replaces the typed prefix as one undo step), `Escape` closes. Enter inserts a newline instead when the list was opened automatically and you already typed the exact word. Snippets (rust, js/ts, python, go, c/cpp, html, css, shell, toml, markdown) are VS Code style (`$1`, `${1:placeholder}`, `$0`): `Tab` / `Shift+Tab` jump between stops, same-number stops mirror, `Escape` ends the session; type `fn`, `for`, `if`, `!` (html, Ctrl+Space) and press Tab. Switches in Settings and the palette: "Editor: Toggle Autocomplete" and "Editor: Toggle Snippets in Suggestions" (stored in localStorage, both on by default). Files over 2,000 lines index in the background; over 10,000 lines (autocomplete off, notice) and lines over 2,000 characters are skipped.
  With a keyboard layout where `\` needs AltGr, use the palette entry "Split Editor Right".
  In the terminal, only `Ctrl+1` and `F6` reach the app; `Ctrl+\` and `Ctrl+2/3/4` stay with the shell.
- Line editing: toggle comment (`Ctrl+/`), duplicate (`Shift+Alt+Up/Down`), move (`Alt+Up/Down`),
  delete line (`Ctrl+Shift+K`), insert line below/above (`Ctrl+Enter` / `Ctrl+Shift+Enter`),
  select line (`Ctrl+L`)
- Find / replace in file: `Ctrl+F` find, `Ctrl+H` replace, `Enter`/`F3` next, `Shift+Enter`/`Shift+F3` previous,
  `Alt+C` case, `Alt+W` whole word, `Alt+R` regex, `Esc` close. Search per line (no multi-line matches).
  Project search stays on `Ctrl+Shift+F`.
- Zoom: `Ctrl+=` / `Ctrl++` in, `Ctrl+-` out, `Ctrl+0` reset (70–200%, whole UI, remembered). `Ctrl+wheel`
  over the editor changes the code font size.
- File tree, project-wide search, git status badges, native save/open dialogs
- Integrated terminal (real PTY, Tauri only): multiple tabs in the bottom panel, xterm.js, theme-aware ANSI
  colors, 5000 lines of scrollback. `Ctrl+\`` toggles the panel (first open starts a shell in the workspace root),
  `Ctrl+Shift+\`` new terminal, `Ctrl+Shift+C` / `Ctrl+Shift+V` copy / paste (`Ctrl+C` copies only when text is
  selected, otherwise it is SIGINT), palette: Terminal: New / Kill / Clear / Focus. While the terminal has focus the
  shell owns all keys except `Ctrl+\``, `Ctrl+Shift+P`, `Alt+1..8`, zoom keys and `Ctrl+,`. Max 8 terminals. The browser
  mock mode keeps the old fake terminal.
- Vendored libraries: `web/vendor/xterm/` (@xterm/xterm 5.5.0 + addon-fit 0.10.0, MIT, see `web/vendor/README.md`).
  Dev tools outside the app: `tools/termtest.js` (helper tests), `tools/splittest.js` + `tools/synctest.js` (split editor logic), `tools/langtest.js` + `tools/rendertest.js` (tokenizers, incremental render core) and `tools/contrast.js` (ANSI palette contrast, WCAG AA).

## Project layout

- `web/index.html` — single-page shell and DOM scaffolding
- `web/app.js` — state, keybindings, palette, panels and view wiring
- `web/engine.js` — editor engine (vanilla, zero dependencies): shared buffers + one editor view per group
- `web/groups.js` — pure split-tree model (leaf/branch tree, layout, drop zones, tab moves, session v3); tested by `tools/splittest.js`
- `web/viewsync.js` — pure helpers that remap selections between views of one buffer; tested by `tools/synctest.js`
- `web/lang.js` — tokenizers of all languages behind one per-line interface (`window.Lang`); tested by `tools/langtest.js`
- `web/render.js` — pure render core: change log `Doc`, incremental `Lexer`, window geometry (`window.RenderCore`); tested by `tools/rendertest.js` (seeded fuzz against full re-lex)
- `web/split.js` — group DOM, tab bars, resizers, tab drag, focus (`window.Split`)
- `web/layout.css` — app shell grid, view switching, resizers, scrollbars
- `web/components.css` — widgets: titlebar, rail, tree, tabs, editor, palette
- `web/tokens.css` — design tokens only; three themes via `[data-theme]`
- `web/fonts/` — vendored Inter and JetBrains Mono (no CDN at runtime)
- `src-tauri/` — Rust backend (Tauri 2)

### Backend commands (`src-tauri/src/lib.rs`)

`list_dir` · `read_file` · `write_file` · `save_file_dialog` · `open_folder` ·
`search_project` · `git_status` · `load_session` · `save_session`

## Run

```sh
cargo install tauri-cli   # once
cargo tauri dev           # from the project root
```

Release bundle:

```sh
cargo tauri build
```

## Notes

- No bundler: `withGlobalTauri` exposes the Tauri API and the vanilla frontend
  is served straight from the web root (`frontendDist: "../web"`).
- The session persists to `.tencode/session.json` inside the opened folder.
- App icons live in `src-tauri/assets/icons/` (referenced by `tauri.conf.json`).

## Verification Status

All v1 release verification passed (2026-11-30):

| Phase | Description | Status |
|-------|-------------|--------|
| V1 | Automated checks | ✅ 95 JS + 65 Rust tests |
| V2 | File operations | ✅ 26/26 tests |
| V3 | Terminal | ✅ 32/32 tests |
| V4 | Split editor | ✅ 27/27 tests |
| V5 | Build release | ✅ deb 6MB, AppImage 83MB |

See `docs/verification/` for detailed results.

**Platform:** Linux (webkit2gtk). macOS/Windows not yet tested.

## License

MIT
