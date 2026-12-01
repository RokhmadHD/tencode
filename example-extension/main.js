/**
 * Example TenCode Extension
 * Demonstrates the extension API and command registration
 */

// Extension activation - called when extension is loaded
function activate(api) {
  console.log('[example-extension] Activated');

  // Register a simple command
  api.registerCommand('example.hello', () => {
    api.showNotice('Hello from Example Extension!', 'info');
  });

  // Register a command that shows current time
  api.registerCommand('example.showTime', () => {
    const now = new Date().toLocaleTimeString();
    api.showNotice(`Current time: ${now}`, 'info');
  });

  // Register a keybinding
  api.registerKeybinding('example.hello', 'Ctrl+Shift+H');
}

// Extension deactivation - called when extension is unloaded
function deactivate() {
  console.log('[example-extension] Deactivated');
}

// Export the extension interface
module.exports = { activate, deactivate };
