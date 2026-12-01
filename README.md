# TenCode

A lightweight, keyboard-first code editor built with Tauri 2 and vanilla JavaScript.

![TenCode Screenshot](docs/screenshot.png)

## Features

### Editor
- **Multi-cursor editing** — Alt+Click to add cursors, Ctrl+D select next occurrence, Ctrl+Shift+L select all occurrences
- **Split editor** — Drag tabs to split, max 4 groups
- **Find & Replace** — Regex support, match case, whole word
- **Auto-pair** — Brackets, quotes automatically paired
- **Indent guides** — Visual indentation markers

### File Operations
- Create, rename, delete files and folders
- Trash support (cross-platform)
- Duplicate files with one click
- Context menu in Explorer

### Terminal
- Integrated terminal with xterm.js
- Multiple terminal sessions
- Shell integration (bash, zsh, fish)
- Working directory tracks active file

### Git Integration
- Git panel showing staged/unstaged changes
- Gutter diff markers (added, modified, deleted lines)
- Branch selector in status bar
- Stage, unstage, discard changes
- Commit with message

### Extension System
- Sandboxed extension API
- Install from ZIP files
- Register commands, languages, snippets, status bar items
- Subscribe to editor events

### UI/UX
- Custom title bar (Windows/Linux)
- Three themes: Dark, Light, Midnight
- Command palette (Ctrl+Shift+P)
- Minimap
- Outline panel
- Keyboard-first design

## Installation

### Download
Download the latest release for your platform:
- **Linux**: `.AppImage` or `.deb`
- **Windows**: `.msi` or `.exe`
- **macOS**: `.dmg` or `.app`

### Build from Source

```bash
# Clone the repository
git clone https://github.com/RokhmadHD/tencode.git
cd tencode

# Install Rust if not already installed
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# Build
cargo tauri build

# The binaries will be in src-tauri/target/release/bundle/
```

## Usage

### Keyboard Shortcuts

| Action | Shortcut |
|--------|----------|
| Command Palette | Ctrl+Shift+P |
| Find | Ctrl+F |
| Replace | Ctrl+H |
| Save | Ctrl+S |
| Save All | Ctrl+Shift+S |
| New File | Ctrl+N |
| Open File | Ctrl+O |
| Close Tab | Ctrl+W |
| Toggle Terminal | Ctrl+\` |
| Split Editor | Drag tab to edge |
| Next Tab | Ctrl+Tab |
| Navigate Back | Alt+Left |
| Navigate Forward | Alt+Right |
| Go to Symbol | Ctrl+Shift+O |

### Extensions

Extensions are stored in `<workspace>/.tencode/extensions/`. Each extension is a directory containing:
- `manifest.json` — Extension metadata
- `main.js` — Entry point

See `example-extension/` for a complete example.

## Development

### Prerequisites
- Rust 1.70+
- Node.js (for tests only)

### Run in Development

```bash
cargo tauri dev
```

### Run Tests

```bash
# JavaScript tests
node tools/langtest.js
node tools/completetest.js
node tools/splittest.js
node tools/synctest.js

# Rust tests
cd src-tauri && cargo test
```

## Architecture

- **Backend**: Rust with Tauri 2
- **Frontend**: Vanilla JavaScript (no bundler, no npm)
- **Terminal**: xterm.js 5.5.0
- **Extension API**: Sandboxed iframe with postMessage

## License

MIT

## Contributing

Contributions are welcome! Please read the contributing guidelines before submitting a PR.

## Acknowledgments

- [Tauri](https://tauri.app/) — Cross-platform desktop apps
- [xterm.js](https://xtermjs.org/) — Terminal emulator
- [Inter](https://rsms.me/inter/) — UI font
- [JetBrains Mono](https://www.jetbrains.com/lp/mono/) — Monospace font
