# Changelog

All notable changes to TenCode will be documented in this file.

## [1.1.1] - 2026-12-22

### Fixed
- Sidebar (Explorer/Search/Source Control/Outline), AI panel, zen mode, and welcome screen now use independent grid track variables, so collapsing a sidebar no longer leaves its layout width reserved when the AI panel has been opened/closed before.

## [1.1.0] - 2026-12-22

### Added

#### AI Sidebar
- Right sidebar AI panel with streaming chat (Ollama local + OpenAI-compatible cloud)
- Selection actions: Explain, Refactor, Fix, Ask about file
- Markdown rendering in chat messages
- Chat context compaction and chat history search
- Provider settings drawer with model listing
- MCP server lifecycle, tool approval infrastructure and tool calls
- AI session persistence (save/load/delete per workspace)

#### Welcome Screen
- Real recent workspaces list persisted in app config (`recent.json`, max 10)
- Click a recent workspace to reopen it directly

### Fixed
- AI panel now fully collapses its layout column and hides the panel/resizer after closing

### Technical
- New Tauri commands: `recent_get`, `recent_add`
- Bundled binary remains `ten-code` 1.1.0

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
