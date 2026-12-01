/**
 * Example Extension for TenCode
 * Demonstrates: commands, status bar items, snippets, event handling
 */
(function() {
  'use strict';

  function activate(context) {
    // Register command: Show Current Time
    const timeCmd = TenCode.registerCommand('exampleExtension.currentTime', () => {
      const now = new Date();
      const timeStr = now.toLocaleTimeString();
      TenCode.showMessage(`Current time: ${timeStr}`, 'info');
    }, { title: 'Show Current Time' });
    context.subscriptions.push(timeCmd);

    // Register command: Insert Timestamp
    const insertCmd = TenCode.registerCommand('exampleExtension.insertTimestamp', async () => {
      const timestamp = new Date().toISOString();
      await TenCode.insertText(timestamp);
      TenCode.showMessage('Timestamp inserted!', 'info');
    }, { title: 'Insert Timestamp' });
    context.subscriptions.push(insertCmd);

    // Register status bar item
    const statusItem = TenCode.registerStatusBarItem({
      id: 'exampleExtension.clock',
      text: '🕐 ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      tooltip: 'Current time (click to refresh)',
      position: 'right',
      onClick: () => {
        TenCode.invokeHandler('statusBar:exampleExtension.clock:click');
      }
    });
    context.subscriptions.push(statusItem);

    // Update clock every minute
    const clockInterval = setInterval(() => {
      // Note: In a real extension, you'd update the status bar item text
      // This is a simplified example
    }, 60000);
    context.subscriptions.push({ dispose: () => clearInterval(clockInterval) });

    // Subscribe to buffer events
    const openHandler = TenCode.onEvent('buffer:open', (data) => {
      console.log(`[example-extension] Buffer opened: ${data.path}`);
    });
    context.subscriptions.push(openHandler);

    const saveHandler = TenCode.onEvent('buffer:save', (data) => {
      console.log(`[example-extension] Buffer saved: ${data.path}`);
    });
    context.subscriptions.push(saveHandler);

    console.log('[example-extension] Activated!');
  }

  function deactivate() {
    console.log('[example-extension] Deactivated');
  }

  return { activate, deactivate };
})();
