# TenCode: konteks proyek

Editor kode desktop ringan. Tauri 2 (Rust) + frontend vanilla (tanpa bundler, tanpa Vite, tanpa npm).
Prinsip desain: minimal, gelap, keyboard-first, kode adalah fokus. Satu warna aksen, CSS only, tanpa blur/shadow berat.

## Struktur
- `web/` frontend statis (`frontendDist: "../web"`). Hanya isi folder ini yang disematkan ke binary.
  - `index.html` shell DOM
  - `app.js` state, keybinding, palette, panel, wiring view
  - `engine.js` engine editor: buffer bersama per path, tokenizer, `makeView` (satu EditorView per grup: caret, seleksi, undo, auto-pair, find), save
  - `groups.js` model pohon split murni (leaf/branch, `m.groups` turunan DFS, layout/minSize, drop zone, sesi v3; UMD, `window.EditorGroups`; uji Node); `split.js` memetakan pohon ke flex `.gbranch` bersarang; `viewsync.js` sinkron view cermin (UMD, `window.ViewSync`); `split.js` DOM grup/tab/resizer/drag (`window.Split`)
  - `complete.js` inti autocomplete murni (indeks kata, ranking, snippet, sesi tabstop; UMD, `window.Complete`; uji `tools/completetest.js`); popup dan tombol ada di bagian `/* autocomplete */` engine.js
  - `lang.js` semua tokenizer bahasa dengan antarmuka per baris (`window.Lang`, `LINE_CAP`; uji `tools/langtest.js`, golden `tools/golden/`)
  - `linediff.js` diff baris murni untuk gutter git (`window.LineDiff`: Myers dengan batas kerja, `mapHunks` lewat record `Doc`, `marks`; uji `tools/linedifftest.js`)
  - `render.js` inti render murni (`window.RenderCore`: `Doc` change log + MaxLen, `Lexer` inkremental dengan state per baris, geometri window; uji `tools/rendertest.js`)
  - Arsitektur render: buffer = `Doc` (semua mutasi `buf.lines` lewat `Doc.setLine/splice/replaceAll`) + `Lexer` (token per baris, berhenti saat state konvergen, background slice 5 ms). Tiap view merender hanya window baris terlihat +/- satu layar (`.vp`, node dipool, tinggi baris integer, ukuran `.code` eksplisit); `schedule`/`flush` per rAF, view lain memakai `Doc.since` (rekam perubahan) bukan diff. Batas: `INDEX_SOFT` 2.000, `INDEX_HARD` 10.000 (autocomplete mati + notice), `READONLY_LINES` 100.000, `UNDO_BUDGET` 3.000.000 baris snapshot. `Engine.stats` = hook uji.
  - urutan skrip di `index.html`: xterm, addon-fit, `viewsync.js`, `complete.js`, `gitdiff.js`, `lang.js`, `render.js`, `linediff.js`, `engine.js`, `groups.js`, `split.js`, `terminal.js`, `app.js`
  - `tokens.css` design token + 3 tema via `[data-theme]` (Lumen Dark/Light/Midnight). Hanya variabel di sini.
  - `layout.css` grid shell, resizer, scrollbar
  - `components.css` titlebar, rail, tree, tab, editor, palette
  - `fonts/` Inter + JetBrains Mono (lokal, tanpa CDN)
  - `terminal.js` terminal terintegrasi (`window.TermPanel`, xterm.js); `vendor/xterm/` xterm 5.5.0 + addon-fit 0.10.0 (di-vendor, versi di `vendor/README.md`; update manual, tanpa npm)
- `src-tauri/` backend Rust: `src/lib.rs` (semua command), `tauri.conf.json`, `capabilities/default.json`
- `src-tauri/src/term_util.rs` helper murni terminal (UTF-8 carry, shell/cwd, wake predicate); command PTY ada di `lib.rs`. Dependency Rust tambahan: `portable-pty` dan `libc` (unix, sinyal grup).
- `tools/` skrip dev di luar `web/` (`termtest.js`, `contrast.js`, `splittest.js`, `synctest.js`, `completetest.js`, `langtest.js`, `rendertest.js`, `linedifftest.js`, `goldentok.js`), tidak ikut binary.
- `TASKS.md` status fase dan catatan teknis. Perbarui setelah menyelesaikan pekerjaan.

## Aturan
- Jangan menaruh file non-frontend di `web/`, dan jangan arahkan `frontendDist` ke root (menyematkan `target/` 11 GB, RAM build meledak).
- Fungsi `#[tauri::command]` di `lib.rs` TIDAK boleh `pub` (error E0255 di tauri-macros).
- Tanpa request jaringan saat runtime. Font dan ikon (SVG inline, gaya Lucide 1.5px) lokal.
- Warna hanya lewat CSS variable dari `tokens.css`. Motion 120-160ms, hormati `prefers-reduced-motion`.
- Command Tauri baru: daftarkan di `generate_handler!`, cek `capabilities/default.json`, dan beri fallback no-op di browser (`TAURI` null).
- Jangan menambah dependency JS/bundler tanpa persetujuan user.

## Cara jalan dan verifikasi
- Dev: `cargo tauri dev` dari root. Cek Rust cepat: `cargo check` di `src-tauri/`.
- Cek syntax JS: `node --check web/engine.js web/app.js`.
- Folder uji: `~/Desktop/projects/test` (scaffold Rust, repo git kecil).
- Build rilis (`cargo tauri build`) ditunda sampai fitur lebih matang.
