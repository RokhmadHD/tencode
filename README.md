# TenCode

A minimal Tauri 2 code editor — the code is the hero, the chrome disappears.

## Features

- Three themes (design tokens, switched live from the settings popover)
- Vanilla editor engine — buffers, tokenizing, undo, bracket matching
- Command palette for fast actions
- Zen mode (chrome fades out, only the buffer remains)
- Frameless window with a custom draggable titlebar
- File tree, project-wide search, git status badges, native save/open dialogs

## Project layout

- `index.html` — single-page shell and DOM scaffolding
- `app.js` — state, keybindings, palette, panels and view wiring
- `engine.js` — editor engine (vanilla, zero dependencies)
- `layout.css` — app shell grid, view switching, resizers, scrollbars
- `components.css` — widgets: titlebar, rail, tree, tabs, editor, palette
- `tokens.css` — design tokens only; three themes via `[data-theme]`
- `fonts/` — vendored Inter and JetBrains Mono (no CDN at runtime)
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
  is served straight from the web root (`frontendDist: "../"`).
- The session persists to `.tencode/session.json` inside the opened folder.
- App icons live in `src-tauri/assets/icons/` (referenced by `tauri.conf.json`).
