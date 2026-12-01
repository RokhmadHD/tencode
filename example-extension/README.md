# Example TenCode Extension

This is a sample extension demonstrating the TenCode extension API.

## Structure

```
example-extension/
├── manifest.json   # Extension metadata and contributions
├── main.js         # Extension entry point
└── README.md       # This file
```

## manifest.json

The manifest defines:
- Extension metadata (name, version, description, author, license)
- Entry point (`main.js`)
- Contributed commands
- Keybindings

## Installation

1. Package as ZIP:
   ```bash
   zip -r example-extension.zip manifest.json main.js README.md
   ```

2. In TenCode, open Extensions panel (Ctrl+Shift+X)

3. Click "Install from ZIP" and select the ZIP file

## Commands

- `example.hello` (Ctrl+Shift+H): Shows a hello message
- `example.showTime`: Shows the current time

## Extension API

Extensions receive an `api` object in `activate(api)` with:
- `registerCommand(id, handler)`: Register a command
- `registerKeybinding(commandId, key)`: Register a keybinding
- `showNotice(message, severity)`: Show a notification

## License

MIT
