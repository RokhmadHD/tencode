# TenCode — Task List

Status (2026-11-17): **Fase 0–3 selesai, Fase 4 tinggal compile di mesin Rust.**
File: `index.html`, `tokens.css`, `layout.css`, `components.css`, `engine.js`, `app.js`,
`src-tauri/` (Rust backend), `fonts/` (vendored), `README.md`.

---

## Fase 0 — Baseline ✅ (selesai)

- [x] Mockup UI 8 layar (editor, palette, quick open, zen, terminal, search, settings, welcome)
- [x] 3 tema via `[data-theme]` (Lumen Dark / Light / Midnight)
- [x] Editor engine vanilla: buffer, tokenisasi Rust/JSON, caret, seleksi, undo, clipboard,
      auto-pair, auto-indent, bracket matching, gutter sticky, statusbar Ln/Col live
- [x] Verifikasi browser semua layar + interaksi editor

## Fase 1 — Fondasi Tauri ✅ (kode siap, compile menunggu mesin Rust)

- [x] **1.1 Struktur project Tauri 2** — tanpa bundler (frontend tetap vanilla)
      - `src-tauri/`: `Cargo.toml` (tauri 2, serde, serde_json, walkdir, rfd), `build.rs`,
        `src/main.rs` + `src/lib.rs` (semua command sudah di dalamnya, lihat Fase 2)
      - `tauri.conf.json`: `frontendDist: "../"`, `withGlobalTauri: true`, window frameless
        1240×800 min 900×560, `identifier dev.tensanq.tencode`
      - `capabilities/default.json`: `core:default` + minimize/toggle-maximize/close/dragging
      - Acceptance: `cargo tauri dev` (atau `cargo run` di src-tauri) membuka window dengan
        UI mock utuh — **belum bisa dijalankan di workspace ini (rustc tidak ada)**
- [x] **1.2 Window config** — `decorations: false`, ukuran & min-size sesuai spec
- [x] **1.3 Window controls** — tombol titlebar (mac dots + ikon Linux) terpasang
      `data-act="win-min|win-max|win-close"` → `getCurrentWindow().minimize()/toggleMaximize()/close()`;
      no-op di browser; mousedown di controls tidak memicu drag titlebar
- [x] **1.4 Bundle font** — 5 woff2 (Inter 400/500/600 + JetBrains Mono 400/italic)
      sudah di `fonts/` via jsdelivr; `@font-face` tokens.css langsung aktif;
      terverifikasi termuat di browser

## Fase 2 — Bridge Rust (perintah backend) ✅ (kode siap, uji setelah compile)

- [x] **2.1 `read_file(path) -> String`** — lossy UTF-8 fallback
- [x] **2.2 `write_file(path, contents)`** — buat parent dir otomatis;
      `Engine.save()` invoke saat Tauri, restore dirty bila gagal
- [x] **2.3 `list_dir(path) -> Vec<DirEntry>`** — dirs-first case-insensitive, dotfiles
      disembunyikan; tree frontend lazy-load per expand dengan cache
- [x] **2.4 `open_folder() -> Option<String>`** — dialog rfd; welcome/palette → tree
      dirender, root disimpan di `localStorage['tencode-root']`
- [x] **2.5 `search_project(root, query, caseSensitive) -> Vec<SearchMatch>`** — walkdir
      prune `.git/target/node_modules/dist/.tencode`, file < 1 MiB, cap 500; frontend
      debounce 250 ms + guard stale response
- [x] **2.6 `git_status(root) -> Vec<GitChange>`** — shell `git status --porcelain=v1`;
      feed dot M/? di tree + panel Git sidebar; path dinormalisasi rel↔abs
- [x] **2.7 Persist sesi** — `save_session`/`load_session` ke `<root>/.tencode/session.json`
      (tabs = path urut, activeTab = index); restore saat boot, tab hilang di-skip;
      fix lintas-agent: frontend kirim index numerik (bukan string), Rust `#[serde(default)]`

## Fase 3 — Engine ke produksi ✅

- [x] **3.1 Tab dinamis + keyboard** — close-tab dirty confirm (`Discard changes to …?`),
      `Ctrl+W` close, `Ctrl+N` untitled buffer, `Ctrl+O` dialog open-folder (Tauri);
      palette "New File" ikut terhubung
- [x] **3.2 Registry bahasa** — `TOKENIZERS` di engine.js: rust, json, plain, **toml**
      (section/key/string/number/komentar) dan **markdown** (heading, fence, quote, list,
      inline code); `langFor()` per ekstensi
- [x] **3.3 Guard file besar** — >2.000 baris: indent guide dimatikan + notice bar
      "Large file…"; >10.000 baris: read-only + notice; tetap bisa dinavigasi/dicopy;
      terverifikasi di browser (notice tampil, typing diblokir, buffer 2.500 baris masih editable)
- [x] **3.4 Save & quit** — `Engine.saveAll()` + palette "Save All" + `Ctrl+Shift+S`;
      untitled → dialog save (`save_file_dialog`) lalu rekey tab; dirty-check saat
      quit via `onCloseRequested` (Tauri)

## Fase 4 — Polish & rilis

- [x] **4.1 Ikon app** — `src-tauri/assets/icons/`: icon.png 1024, 128@2x/128/32 PNG,
      icon.ico (5 ukuran), icon.icns (PIL); desain: kotak rounded #141414 + monogram T
      amber #e8b86d + dash kode teal; `bundle.icon` terpasang di tauri.conf.json
- [ ] **4.2 `cargo tauri dev` / `cargo tauri build`** — jalankan di mesin dengan Rust:
      `cargo install tauri-cli` (sekali) → `cargo tauri dev` dari root; bundle:
      `cargo tauri build`
      **Status (2026-11-17):** di laptop (RAM 5,8 GB) build di-skip karena OOM berulang —
      dep webkit2gtk/gtk3 OK, dependency tree kelar, yang berat hanya codegen `tencode_lib`.
      Lanjutkan di PC: `cargo build` di `src-tauri/` dulu (cek error), lalu `cargo tauri dev`.
      Catatan: `crate-type` disederhanakan ke `["lib"]` (desktop-only) dan `[profile.dev]`
      `incremental=false` + `debug=0` untuk hemat RAM — kembalikan
      `["staticlib","cdylib","rlib"]` jika mau build Android/iOS.
- [x] **4.3 Keyboard final pass** — Ctrl+N/W/O/S/Shift+S/P/K/B/`/,/F + Alt+1…8;
      semua preventDefault agar webview tidak menelan (Ctrl+P print dsb.)
- [x] **4.4 README.md** — fitur, layout, cara run, catatan (no bundler, sesi, font)

---

### Catatan teknis penting (dari verifikasi engine)

- Font mono fallback membulatkan advance ke px bulat — setelah font asli di-bundle,
  posisi caret/palette mengikuti `Engine.relayout()` (sudah otomatis via `fonts.ready`).
- IAB test: `locator.type()` tidak mengirim keydown — gunakan `press()` per tombol saat
  menguji interaksi editor lewat automation.
- Zen mode & Ctrl+Shift+Z: redo menang saat editor fokus (engine stopPropagation);
  zen tetap via palette / Alt+4 / klik di luar editor.
