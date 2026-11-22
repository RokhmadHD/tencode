# File Watcher & Auto-reload (Fase 14): tasks

## Backend

- [x] 1. Tambah dependency `notify` ke `src-tauri/Cargo.toml`
  - Jalankan `cargo search notify` untuk konfirmasi versi terbaru
  - Tambah: `notify = { version = "9.0", default-features = false, features = ["macos_fsevent"] }`
  - Verifikasi compile dengan `cargo check`

- [x] 2. Buat `src-tauri/src/watch_util.rs` dengan struktur state dan helper
  - `WatchState` struct dengan `Mutex<Option<RecommendedWatcher>>`, `root`, `written`
  - `should_skip(path, root)` untuk filter .git/target/node_modules/.tencode
  - `record_write(state, path)` untuk catat mtime
  - `is_self_write(state, path, event_mtime)` untuk cek suppress
  - Unit tests untuk `should_skip`, debounce grouping, overflow, mtime check

- [x] 3. Implementasi command `watch_start`
  - Stop watcher lama jika ada
  - Setup channel: `std::sync::mpsc::channel()`
  - Buat `RecommendedWatcher` dengan callback send ke channel
  - Spawn thread untuk `debounce_loop`
  - Simpan watcher dan root ke state, emit `watch://error` jika gagal
  - Daftarkan di `generate_handler!`
  - Pastikan function tidak `pub` (error E0255)

- [x] 4. Implementasi command `watch_stop`
  - Stop dan clear watcher dari state
  - Daftarkan di `generate_handler!`
  - Pastikan function tidak `pub`

- [x] 5. Implementasi command `watch_suppress`
  - Catat (path, mtime) ke `written` vec
  - Clean entries > 1 detik
  - Daftarkan di `generate_handler!`
  - Pastikan function tidak `pub`

- [x] 6. Implementasi debounce loop di watch_util.rs
  - HashMap untuk pending events (single-threaded, dalam dedicated thread)
  - Timer 300 ms dengan early flush 50 ms jika >= 10 events
  - Overflow detection (> 1000 events)
  - Emit `watch://batch` dengan payload `{ events, overflow }`

- [x] 7. Integrasikan WatchState ke lifecycle app di lib.rs
  - `.manage(WatchState::default())` di Builder (setelah TermState)
  - Stop watcher di `WindowEvent::Destroyed` (setelah kill_all_core)
  - Stop watcher di `RunEvent::Exit` (setelah kill_all_core)

## Frontend

- [x] 8. Implementasi setup watcher di app.js
  - Tambah modul-scope vars: `watchReady`, `suppressMap`, `zenPending`
  - Listen `watch://batch` dan `watch://error`
  - Guard dengan `if (!TAURI)`
  - Start watcher di akhir `bootTauri()` setelah `set_root`

- [x] 9. Implementasi self-write suppression di app.js
  - `suppressWatch(paths)` — catat timestamp SEBELUM invoke
  - `isSelfWrite(path)` — cek < 500 ms
  - Hook ke `Engine.onSaved = (id) => { invoke('watch_suppress', { path: id }); }`
  - Panggil `suppressWatch([path])` sebelum `write_file` di save

- [x] 10. Implementasi `onWatchBatch` di app.js
  - Filter self-writes
  - Handle overflow dengan `fullRescan()`
  - Proses modified (via `processModified`) dan removed (via `processRemoved`)
  - Refresh tree dan git setelah batch

- [x] 11. Implementasi `processModified`, `processRemoved`, `showConflictNotice` di app.js
  - `processModified`: reload clean buffer via `Engine.reload`, return 'conflict' untuk dirty
  - `processRemoved`: close clean buffer via `Split.closeUnder` + `Engine.closeUnder`
  - `showConflictNotice`: dialog confirm, Reload = close + reopen, Keep = biarkan dirty
  - Force reload dirty: `Split.closeUnder` + `Engine.closeUnder` + `Engine.open` + `Split.openTab`

- [x] 12. Implementasi `fullRescan` dan integrasi Zen mode di app.js
  - `fullRescan()`: iterate `Split.tabIds()`, skip dirty, reload clean
  - Di `toggleZen()`: jika keluar Zen dan `zenPending`, panggil `fullRescan()`
  - Di listener `watch://batch`: jika `state.zen`, set `zenPending = true` dan return

## Verifikasi

- [x] 13. Verifikasi syntax JS
  - `node --check web/engine.js web/app.js web/split.js`

- [x] 14. Verifikasi Rust compile
  - `cd src-tauri && cargo check`

- [x] 15. Run unit tests
  - `cargo test --lib` untuk watch_util.rs tests

- [ ] 16. GUI verification
  - Clean file diubah eksternal → auto-reload
  - Dirty file diubah eksternal → dialog konflik
  - File dihapus eksternal → tab tertutup/dialog
  - Rapid changes → batch tunggal
  - Zen mode → tidak ada reload, exit Zen → rescan
  - Browser mode → tidak ada error

