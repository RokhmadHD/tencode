# Changelog

All notable changes to TenCode will be documented in this file.

## [1.0.0] - 2024-12-01

### Added

#### Core Editor
- Multi-cursor editing (Alt+Click, Ctrl+D, Ctrl+Shift+L, column selection)
- Split editor with drag-and-drop tabs (max 4 groups)
- Navigation history (Alt+Left/Right)
- Tab MRU switching (Ctrl+Tab)
- Find & Replace with regex support
- Auto-pair for brackets, quotes
- Smart Home, indent guides

#### File Operations
- Create, rename, delete files/folders
- Trash support (cross-platform)
- Duplicate files
- Context menu in Explorer

#### Terminal
- Integrated terminal (xterm.js)
- Multiple terminal sessions
- Shell integration (bash, zsh, fish)
- Working directory tracking

#### Git Integration
- Git panel with staged/unstaged changes
- Gutter diff markers (added, modified, deleted)
- Branch selector in status bar
- Stage, unstage, discard changes
- Commit with message

#### Extension System
- Sandboxed extension API
- Install from ZIP files
- Commands, languages, snippets, status bar items
- Event subscriptions (buffer:open/close/save, selection:change)
- Sample extension included

#### UI/UX
- Custom title bar (Windows/Linux)
- Three themes: Dark, Light, Midnight
- Command palette (Ctrl+Shift+P)
- Minimap
- Outline panel
- Status bar with git branch, cursor position

#### Languages
- Rust syntax highlighting
- JSON syntax highlighting
- TOML syntax highlighting
- Markdown syntax highlighting
- Extension API for custom languages

### Security
- Path traversal protection for all file operations
- Symlink rejection in extension ZIP install
- Size limits for extension files (10 MB)
- No network requests at runtime

### Technical
- Tauri 2 (Rust backend)
- Vanilla JS frontend (no bundler, no npm)
- 95 JS tests + 65 Rust tests
- 85 manual GUI tests verified

## [0.1.0] - 2024-11-15

### Added
- Initial release
- Basic editor functionality
- File tree explorer
- Syntax highlighting for core languages
- Terminal integration
- Git basics
