# TenCode

A minimal Tauri 2 code editor — the code is the hero, the chrome disappears.

## Features

- Three themes (design tokens, switched live from the settings popover)
- Vanilla editor engine — buffers, tokenizing, undo, bracket matching
- Command palette for fast actions
- Zen mode (chrome fades out, only the buffer remains)
- Frameless window with a custom draggable titlebar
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
  Dev tools outside the app: `tools/termtest.js` (helper tests) and `tools/contrast.js` (ANSI palette contrast, WCAG AA).

## Project layout

- `web/index.html` — single-page shell and DOM scaffolding
- `web/app.js` — state, keybindings, palette, panels and view wiring
- `web/engine.js` — editor engine (vanilla, zero dependencies)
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
