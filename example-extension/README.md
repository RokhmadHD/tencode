# Example Extension for TenCode

This is an example extension demonstrating the TenCode extension API.

## Features

### Commands

- **Show Current Time** — Displays the current time in a notification
- **Insert Timestamp** — Inserts an ISO timestamp at the cursor position

### Status Bar

- Shows a clock icon with the current time in the status bar

### Snippets

#### JavaScript
- `console.log` — Log output to console
- `arrow-function` — Arrow function expression
- `async-function` — Async function declaration
- `try-catch` — Try-catch block

#### Rust
- `fn` — Function declaration
- `pub-fn` — Public function declaration
- `struct` — Struct declaration
- `impl` — Implementation block
- `test` — Test function

## Installation

1. Copy this directory to `<workspace>/.tencode/extensions/example-extension/`
2. Restart TenCode or reload the extensions panel

## Usage

1. Open the command palette (Ctrl+Shift+P)
2. Search for commands under the "Extensions" group
3. Snippets will appear in autocomplete suggestions for JavaScript and Rust files

## API Demonstrated

- `TenCode.registerCommand()` — Register palette commands
- `TenCode.registerStatusBarItem()` — Add items to the status bar
- `TenCode.insertText()` — Insert text at cursor
- `TenCode.showMessage()` — Show notifications
- `TenCode.onEvent()` — Subscribe to editor events

## Manifest Structure

```json
{
  "manifestVersion": 1,
  "name": "example-extension",
  "version": "1.0.0",
  "main": "main.js",
  "activationEvents": ["onStartup"],
  "permissions": [
    "commands.register",
    "commands.invoke",
    "statusBar.register",
    "snippets.register",
    "messages.show",
    "buffers.read"
  ],
  "contributes": {
    "commands": [...],
    "snippets": [...]
  }
}
```

## License

MIT
