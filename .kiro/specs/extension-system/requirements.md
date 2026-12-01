# Requirements: Extension System for TenCode

Summary: Enable third-party extensions to extend TenCode without requiring network access, npm, or bundler at runtime. Extensions run in sandboxed JS contexts with explicit permissions, loaded from local `.tencode/extensions/`.

## Functional Requirements

- FR1 Extension lifecycle. Install, activate, deactivate, uninstall extensions. Installed extensions persist across sessions and can be enabled/disabled per workspace.
- FR2 Extension capabilities: add syntax highlighters (lang.js interface), register commands (palette), contribute status bar items, define keybindings, extend autocomplete (snippets, providers).
- FR3 Extension API surface. JS-only API exposed via `window.TenCode` with stable methods: `registerCommand`, `registerLanguage`, `registerSnippetProvider`, `showMessage`, `getActiveBuffer`, `onEvent`.
- FR4 Packaging. Each extension is a directory with `manifest.json` + JS files. No bundling required—plain JS that imports TenCode API.
- FR5 Security model. Explicit permissions in manifest. No filesystem access unless granted. No network requests (policy enforced, no escape hatch). Extensions run in same-origin but isolated global scope (sandboxed iframe or proxy boundary).
- FR6 Hot reload during development. Detect changes to extension files, reload extension without restart (optional, dev-mode only).
- FR7 Offline-first. No remote registry required. Extensions are directories on disk. Future: optional registry support (out of scope for v1).

## Non-Functional Requirements

- NFR1 Zero impact on startup time when no extensions installed. Lazy load on demand.
- NFR2 Extension errors must not crash the editor. All API calls wrapped in try/catch; errors shown in status bar or dedicated Extension panel.
- NFR3 API stability. `window.TenCode` follows semver-like contract. Breaking changes require major version bump.
- NFR4 No npm/node_modules in runtime path. Extensions are plain JS files, loaded via `<script>` or `Function` constructor in sandbox.

## Acceptance Criteria

1. AC1 User can place a directory in `.tencode/extensions/hello/` with `manifest.json` declaring name, version, permissions, and `main.js` that calls `TenCode.registerCommand('hello', () => TenCode.showMessage('Hello!'))`. The command appears in palette and executes on invoke.
2. AC2 An extension can register a new language via `TenCode.registerLanguage('mylang', { init, scan, cap })` matching `window.Lang` interface. Files with `.mylang` extension are tokenized correctly.
3. AC3 Extension error in `activate()` shows a non-blocking toast "Extension 'foo' failed: [error message]" and the editor remains fully functional.
4. AC4 Extension with `permissions: ['buffers']` can call `TenCode.getActiveBuffer()` and read text; extension without permission gets `undefined` or throws.
5. AC5 Uninstalling extension removes its commands, languages, and keybindings. Editor state is clean.
6. AC6 No extension code runs until user activates it (explicit enable or auto-activate per manifest setting).
7. AC7 Extension loading adds < 50ms to startup when 5 extensions are installed.

## Out of Scope

- Remote extension registry or marketplace.
- Extension settings UI (extensions are configured by editing manifest or config file manually for v1).
- Extensions that bundle native binaries.
- Extension-to-extension communication (message passing).
- VS Code extension compatibility layer.
- Runtime dependency resolution (extensions must bundle all code).
