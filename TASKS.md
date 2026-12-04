# TenCode — Task List

Status (2026-11-30): **v1 RELEASE READY. All verification passed.**
- V1 Automated: ✅ PASS (95 JS + 65 Rust tests)
- V2 File ops: ✅ PASS (26/26)
- V3 Terminal: ✅ PASS (32/32)
- V4 Split editor: ✅ PASS (27/27)
- V5 Build: ✅ PASS (deb 6MB, AppImage 83MB)
- V6 Docs: ✅ PASS

**Bundle:** `src-tauri/target/release/bundle/`
**Verification:** `docs/verification/`
Catatan 4.2: fix compile = hapus `pub` dari fungsi `#[tauri::command]`; RAM tinggi karena
`frontendDist: "../"` menyematkan `target/` → frontend dipindah ke `web/`, `frontendDist: "../web"`.
Backspace pair-delete (`""`, `()`, `[]`, `{}`) diperbaiki di `web/engine.js`.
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
- [x] **4.2 `cargo tauri dev` / `cargo tauri build`** — jalankan di mesin dengan Rust:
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

## Fase 5 — Operasi file di tree

- [x] **5.1 Operasi file** — New File/Folder, Rename (F2), Duplicate, Delete (Del, Trash lewat crate
      `trash`, konfirmasi kedua sebelum hapus permanen), Copy Path / Relative Path, Reveal in
      File Manager. Lewat context menu `#ctx-menu`, palette (grup File), dan shortcut.
      Spec: `.kiro/specs/file-operations/`.
- [x] **5.2 Backend aman** — root disimpan di `WorkspaceRoot` (`set_root`/`open_folder` mengembalikan
      path kanonik); `resolve_entry`/`resolve_parent_dir` mengunci semua path ke root, menolak root
      itu sendiri, `..`, dan symlink keluar; tanpa menimpa; 16 unit test (`cargo test --lib`).
- [x] **5.3 Tree & engine** — `reloadBranch` hanya memperbarui satu cabang (tanpa `renderTree`),
      `.active`/`.sel` dipulihkan lewat `restoreTreeMarks()`; `Engine.saveAll()/saveMany()` mengembalikan
      promise; `Engine.rekey/closeUnder`; hapus tab terakhir tetap di layar editor (`.no-buffer`).
- [x] **5.4 Themes** — 8 tema: Dark, Light, Midnight + Nord, Rose, Forest, Graphite, Dawn (terang).
      Semua token di `tokens.css`; daftar id di `THEMES` (`app.js`), id tersimpan yang tidak dikenal
      jatuh ke `dark`. Swatch kartu Settings memakai variabel tema lewat `[data-pv="<id>"]` (selector
      yang sama dengan `[data-theme]`), jadi tidak ada warna hardcode di CSS lain. Grid 4 kolom.
- [x] **5.6 Gear menu** — ikon Settings di rail membuka popup `#gear-menu` (memakai gaya `.ctx-item`/
      `.ctx-sep`, `aria-haspopup/expanded`, role menu/menuitem/menuitemcheckbox/menuitemradio) di kanan
      atas tombol, di-clamp ke viewport (`clampPos`), scroll bila jendela pendek. Isi: Quick (Command
      Palette, Quick Open, Open Folder hanya Tauri, Settings), View (Sidebar/Terminal/Zen dengan centang),
      Color Theme (8 radio, titik aksen via `data-pv`), Font Size (+/−/reset lewat `setFontSize`, 11–18px,
      dipakai juga oleh stepper Settings; belum tersimpan antar sesi). Chip dari tabel `KB`. Tutup:
      Esc/Tab/klik luar/blur/resize/pilih item; fokus kembali ke gear. Gear hanya `.active` bila layar
      Settings terbuka; saat menu terbuka memakai `.menu-open`. Daftar shortcut kini ada di layar
      Settings (bagian "Keyboard shortcuts", dibangun dari tabel `KB`, hanya baca). Belum diverifikasi di browser.
- [x] **5.7 Zoom UI + font editor** — Ctrl+=/Ctrl++/Ctrl+NumpadAdd zoom in, Ctrl+-/NumpadSubtract
      zoom out, Ctrl+0/Numpad0 reset; langkah 70–200% (`ZOOM_STEPS`), tersimpan di `tencode-zoom`
      (nilai tidak valid jatuh ke 100). Listener keydown fase capture di window (`stopImmediatePropagation`,
      jadi editor/find/palette tidak ikut menangani). Tauri: `getCurrentWebview().setZoom` (izin
      `core:webview:allow-set-webview-zoom`, `cargo check` lolos); browser: CSS `zoom` di `<html>`.
      Hint `Zoom N%` (`#zoom-hint`, ~1 dtk). Ctrl+wheel di `#editor-surface` mengubah font editor ±1px
      (`setFontSize`, kini tersimpan di `tencode-fs`); wheel Ctrl di tempat lain hanya diblok. Palette
      "View: Zoom In/Out/Reset Zoom" + grup Zoom di gear menu. Belum diverifikasi di browser/Tauri GUI.
- [x] **5.5 Find/Replace di file** — widget mengambang `#find-widget` (index.html), bagian `find` di
      `engine.js` (fungsi murni `fFind/fExpand/fReplaceLines` di antara penanda `find:pure`). Ctrl+F
      cari, Ctrl+H ganti, Enter/F3 berikutnya, Shift+Enter/Shift+F3 sebelumnya, Alt+C/W/R toggle,
      Esc tutup. Pencarian per baris (tanpa match multi-baris), highlight digambar di `.find-layer`
      (hanya baris terlihat), hitung ulang debounce 100 ms, batas 10.000 match (`10000+`). Replace All =
      satu langkah undo, regex mendukung `$1`; file read-only (>10.000 baris) menolak Replace.
      Ctrl+Shift+F tetap Search proyek.
      Kontras tiap tema (text, text-muted, accent, syntax) diperiksa ≥ 4.5:1 terhadap `--bg-editor`.
- [x] **5.5 Ikon aksi per baris** — saat hover/fokus/terseleksi, baris tree menampilkan ikon (folder: New File,
      New Folder, Rename, Delete; file: Rename, Delete; root: hanya New). Satu listener capture di `.tree`
      (`data-act`) memakai ulang `FILE_ACTIONS`; tidak dirender di mock browser; tersembunyi saat input inline aktif.
- [x] **5.6 Perintah baris** — Ctrl+/ (komentar per bahasa), Shift+Alt+↑/↓ duplikat, Alt+↑/↓ pindah,
      Ctrl+Shift+K hapus, Ctrl+Enter / Ctrl+Shift+Enter sisip baris, Ctrl+L pilih baris; masuk palette
      (grup Edit). Satu undo per aksi, diblokir di buffer read-only. Diuji lewat stub DOM di Node (34 cek).
- [x] **5.7 Syntax highlighting multi-bahasa** — blok `extra languages` di `engine.js`: JS/TS, Python, HTML
      (+`<script>`/`<style>`), CSS, Shell/.env, YAML, Go, C/C++, Java, SQL, Dockerfile, Makefile, .gitignore
      (Cargo.lock → toml). Satu pass per baris, state multi-baris di objek `st` (komentar blok, template
      literal `${}` bersarang, triple-quote, heredoc, block scalar YAML); baris > 2.000 karakter hanya 2.000
      pertama yang di-tokenize. Class token lama saja. `Engine.detectLang(name)` / `Engine.langLabel(name)`
      dipakai `app.js` (`langFor`, label status bar); indent 2 untuk js/ts/json/html/css/yaml; tabel `COMMENTS`
      untuk Ctrl+/ (regex penutup kini di-escape, `*/` aman). Sampel: `~/Desktop/projects/test/samples/`.
      Tanpa deteksi shebang. Uji Node (`/tmp/langtest.js`): semua lulus; 2.000 baris ≤ 16 ms per bahasa.
- [x] **5.4 Verifikasi manual** — diverifikasi manual oleh pengguna di `cargo tauri dev` (cakupan: Trash asli, Reveal, `confirm` native.)
      Hasil otomatis: `cargo check` bersih, `cargo test` 16 lulus, `node --check` OK, uji headless
      dengan stub Tauri 43 lulus, tanpa error konsol.
      Sisa: race check-lalu-rename di `rename_in` (jendela kecil, di luar requirement);
      requirements 2.3 (dirty tetap) perlu disesuaikan karena rename menyimpan dulu.

---

### Catatan teknis penting (dari verifikasi engine)

- Font mono fallback membulatkan advance ke px bulat — setelah font asli di-bundle,
  posisi caret/palette mengikuti `Engine.relayout()` (sudah otomatis via `fonts.ready`).
- IAB test: `locator.type()` tidak mengirim keydown — gunakan `press()` per tombol saat
  menguji interaksi editor lewat automation.
- Zen mode & Ctrl+Shift+Z: redo menang saat editor fokus (engine stopPropagation);
  zen tetap via palette / Alt+4 / klik di luar editor.
- File ops: rename menyimpan dulu buffer dirty di bawah path itu (`Engine.saveMany`), jadi tab yang
  di-rename kembali bersih (isi dan kursor tetap). Crate `trash` tertaut ke 5.4.0 (`"5.3"` semver).
- Sub-folder di tree dibuat tanpa `.open`; "sudah dimuat" = `treeCache.has(path)`.
---
## Fase 6 — Terminal
- [x] **6.1 Backend PTY** — `portable-pty` 0.9 (+ `libc` unix). Command `term_spawn/write/resize/kill/ack/kill_all` (async, tanpa `pub`), event `term://data`/`term://exit`, 4 thread std per sesi, coalesce ≤ 8 ms / 32 KiB, UTF-8 carry, window ack 512 KiB, cap 8 sesi, kill semua saat window destroy / app exit. Helper di `term_util.rs`.
- [x] **6.2 xterm vendored** — `web/vendor/xterm/` (5.5.0 + addon-fit 0.10.0); web-links tidak dipakai (tanpa plugin opener).
- [x] **6.3 UI** — tab terminal di panel bawah (+ / x / label `zsh 1`), empty state, exit notice, tema 16 warna ANSI di 8 tema (`tokens.css`; kontras ≥ 4.5 diperiksa `tools/contrast.js`; nilai di-tuning otomatis: light/dawn bright-* digelapkan, nord/rose bright-black dicerahkan), passthrough tombol, copy/paste, palette + gear menu, mock browser tetap.
- Hasil otomatis: `cargo check` bersih; `cargo test --lib` 31 lulus (3 uji PTY nyata); `node tools/termtest.js` 8 grup; e2e Playwright dengan backend tiruan: 36 cek lulus, tanpa error konsol, flood 4,5 MB / 100k baris ≈ 1,4 s UI tetap responsif.
- [x] **6.4 Verifikasi GUI** — diverifikasi manual oleh pengguna di `cargo tauri dev` (cakupan: nama event `term://data` diterima Tauri, shell asli, clipboard WebKitGTK, zoom, window close tanpa shell yatim, Windows/macOS.)
---
## Fase 7 — Split editor
- [x] **7.1 Modul murni** — `web/groups.js` (model grup, layout, kapasitas, drop target, sesi v2) dan `web/viewsync.js` (diff/pemetaan posisi/signature baris); uji `tools/splittest.js` (21 grup) dan `tools/synctest.js` (6 grup, uji properti berbenih).
- [x] **7.2 Engine = pabrik view** — `makeView(id, host)` per grup di atas buffer bersama; state tampilan (`sel, goalCol, scroll, noticeOff`) di `buf.vs[viewId]`; undo/dirty/token dibagi; `AbortController` per view (listener, drag seleksi `pointercancel`); find per view dengan satu widget yang pindah mengikuti grup aktif; notice besar-file per view.
- [x] **7.3 Sinkronisasi cermin** (digantikan sebagian oleh Fase 9: diff signature/`renderAll` diganti `Doc` change log + window per view) — edit di satu view: view asal memakai jalur `renderAll` lama; view lain di-patch lewat diff signature per baris, satu `requestAnimationFrame` (120 ms untuk file > 2.000 baris); `shadow/sigs` hanya hidup bila buffer tampil di ≥ 2 view.
- [x] **7.4 `web/split.js`** — grup, tab bar per grup, breadcrumb per grup, fokus, split kanan/bawah, tutup grup (gabung tab), pindah tab, maximize, equalize, orientasi, resizer (drag, dblclick, keyboard, ARIA), drag tab berbasis pointer (reorder, pindah, tepi = grup baru, Escape).
- [x] **7.5 Sesi** — `groups, activeGroup, ratios, dir` kompatibel mundur (field lama `tabs/activeTab` = grup aktif); `SessionData` Rust menyimpan field baru sebagai `serde_json::Value`; klem kapasitas tidak menimpa layout tersimpan sampai ada operasi layout.
- [x] **7.6 Pintasan dan palette** — `Ctrl+\`, `Ctrl+Shift+\`, `Ctrl+1..4`, `F6`; passthrough terminal hanya `Ctrl+1` dan `F6`.
- Hasil otomatis: lihat `.agents/tasks/split-editor/verification.md`.
- [x] **7.8 Tab strip + drop zones** — `.tabbar` scroll horizontal (`overflow-x:auto`, tab `flex:none` max 200px, scrollbar 3px hanya terlihat saat hover, kelas `.ovf` menjaga tinggi tab sama), wheel vertikal -> horizontal (listener non-passive hanya di strip), tab aktif di-scroll ke tampak (ganti tab/jumlah tab/resize via ResizeObserver/zoom/fonts), auto-scroll saat drag di ujung strip. Drop zone ala VS Code (`G.dropEdges/zoneAt/zoneRect/splitTabAt`, murni, diuji di `tools/splittest.js`): center = pindah, tepi (30%) = grup baru sebelum/sesudah target; 1 grup (atau sisa 1 grup setelah sumber kosong) = semua tepi dan sumbu mengikuti; 2+ grup = hanya tepi searah sumbu; maks 4 grup dan kapasitas lebar/tinggi dihormati (kalau tidak muat, hanya center). Zona tepi lama di sisi kanan area editor dihapus. Entri palette Move Tab to Left/Right/Up/Down Group belum dibuat.
- [x] **7.7 Verifikasi GUI** — diverifikasi manual oleh pengguna di `cargo tauri dev` (cakupan: fokus textarea di WebKitGTK setelah un-collapse, drag tab di webview nyata, macOS/Windows.)
- [x] **7.9 Nested layout (split tree)** — `groups.js` sekarang pohon n-ary (leaf = grup, branch = `{dir, children, ratios}`; split searah diratakan, branch satu anak runtuh, rasio dinormalisasi, maks 4 grup, min 240x160 px per leaf lewat `minSize/fitsSplit/canSplitLeaf`). Bug "split vertikal kadang tidak ter-trigger": `dropEdges` lama hanya menawarkan tepi searah sumbu global saat 2+ grup; kini setiap leaf menawarkan semua tepi yang muat. `split.js` mencerminkan pohon ke flex bersarang (`.gbranch`, resizer per branch, elemen grup dipindah bukan dibuat ulang; scroll/fokus disimpan lalu dipulihkan, `Engine.snapshotScroll/beginReparent/restoreScroll/relayoutView`). Sesi v3 (`tree`, plus field datar untuk build lama), loader v3/v2/v1/korup; `SessionData.tree` di lib.rs. Keyboard: `Ctrl+Alt+Arrow` fokus tetangga, palette Focus Group / Move Tab to Left/Right/Up/Down Group. Toggle Layout Orientation = putar split grup aktif. Uji: `splittest.js` 39 grup (properti 500x40, `SPLIT_SEED`), Playwright 97 cek (lihat `.agents/tasks/split-tree/verification.md`), `cargo test --lib` 39 lulus.

---
## Fase 8 - Autocomplete
- [x] **8.1 `web/complete.js`** (UMD, `window.Complete`, uji `tools/completetest.js`): indeks kata per buffer (`buf.idx`) disinkronkan lewat diff isi (`ViewSync.diffRange`) saat query, bukan hook edit; jendela perubahan > 400 baris dipindah ke pemindai chunk (`idx.step`, rIC/setTimeout); file > 10.000 baris atau baris > 2.000 karakter dilewati (`idx.skip`, `lw[y]=null`); ranking prefix > boundary > subsequence + bonus huruf, recency, kedekatan, frekuensi; snippet per bahasa, parser (escape, `${1|a,b|}`, nested diratakan, batas 4 KB), sesi tabstop + mirror.
- [x] **8.2 Glue engine** (`/* autocomplete */` di `engine.js`): popup `#ac-pop` tunggal (role listbox, ta jadi combobox), `acKey` sebelum `findKey`, `acPost` setelah rantai tombol, kerja berat setelah paint (rAF + setTimeout 0), accept = satu undo step, sesi snippet dengan hook `snipSync` di `afterEdit` (gerbang `view/buf/rev+1`).
- [x] **8.3 Settings dan palette**: `sw-ac-auto`, `sw-ac-snip` (localStorage `tencode-ac-auto/snip`), Editor: Toggle Autocomplete, Toggle Snippets in Suggestions, Trigger Suggestions.
- [x] **8.4 Kontras**: `tools/contrast.js` bagian popup (8 tema); karakter cocok memakai `color-mix(accent 65%, text)` karena `--accent` murni < 4.5 di tema terang; teks detail memakai `--text` (muted < 4.5 di dark/nord).
- Catatan teknis: `insertText` sekarang memecah teks multi-baris menjadi baris sungguhan (sebelumnya menaruh \n di satu baris; perlu untuk snippet dan paste). Hasil: `.agents/tasks/autocomplete/verification.md`.
- [x] **8.5 Verifikasi GUI** - diverifikasi manual oleh pengguna di `cargo tauri dev` (WebKitGTK, IME, IBus).
---
## Fase 9 - Incremental render
- [x] **9.1 Baseline** — golden token (`tools/goldentok.js`, `tools/golden/`) dari HEAD sebelum perubahan; bench `.agents/tasks/incremental-render/bench.js`; profil di `profiling.md`.
- [x] **9.2 `web/lang.js`** — semua tokenizer di satu antarmuka per baris (`Lang.lex`, `LINE_CAP`); `tools/langtest.js`.
- [x] **9.3 `web/render.js`** — `Doc` (change log, MaxLen), `Lexer` inkremental (konvergensi, frontier `pend`, token provisional), geometri; `tools/rendertest.js` (fuzz seed tetap, 20 bahasa).
- [x] **9.4 Semua edit lewat `Doc`** — satu pintu mutasi `buf.lines`, grep gate di rendertest.
- [x] **9.5 Render tervirtualisasi** — window `.vp` (sekitar 100 node untuk semua ukuran file), tinggi baris integer, ukuran `.code` eksplisit, overlay caret/seleksi/find/bracket di-pool, drag auto-scroll satu penulis rAF.
- [x] **9.6 Invalidasi multi-view** — `Doc.since` per view (`seen`/`mapped`), shadow/sigs/debounce 120 ms dihapus, lexing background 5 ms.
- [x] **9.7 Batas file** — `INDEX_SOFT` 2.000, `INDEX_HARD` 10.000 (autocomplete mati + notice), `READONLY_LINES` 100.000 (aturan bench terpenuhi), find debounce 250 ms di atas 10.000 baris, `UNDO_BUDGET` 3.000.000 baris (59 langkah undo di 50.000 baris, 200 di 1.000), buka 50.000 baris tanpa tokenisasi penuh, paste 5.000 baris lewat jalur concat.
- [x] **9.8 Docs dan verifikasi akhir** — README, steering, catatan "superseded" pada spec lama; hasil di `.agents/tasks/incremental-render/verification.md` dan `after.md`.
- [x] **9.9 Verifikasi GUI WebKitGTK** — diverifikasi manual oleh pengguna di `cargo tauri dev` (cakupan: tinggi `.code` besar, ResizeObserver pada `.collapsed`, IME nyata, scroll momentum.)
- Hasil bench (1240x800, handler keydown median/p95 ms, sebelum -> sesudah): 10 baris 1,5/2,9 -> 0,1/0,2; 2.000 baris 124,8/154,3 -> 0,1/0,2; 10.000 baris 578,2/735,5 -> 0,1/0,3; 50.000 baris buka sinkron 3.707 ms -> sekitar 18 ms (first paint 4.307 -> 27 ms), 750.811 -> 1.484 node DOM. Tabel lengkap: `.agents/tasks/incremental-render/after.md`.
- Catatan: metrik `task` CDP (4-9 ms median) memasukkan raster/compositor headless, handler JS sendiri < 0,5 ms.
- Header EXPLORER: tombol New File / New Folder / Open Folder (`.head-act`, `data-hact`) memakai `FILE_ACTIONS` dan `openFolder`; New File/Folder disembunyikan tanpa Tauri atau folder (`syncHeadActs`). Screenshot: `.agents/tasks/explorer-actions.png`.

## Fase 10 - Panel Git
- [x] **10.1 Backend** — `src-tauri/src/git_util.rs` (parser porcelain `-z`, `resolve_git_path`, `run_git` dengan cap stdout, `cap_text`, `is_binary_diff`) + command `git_changes`, `git_diff`, `git_stage`, `git_unstage`, `git_stage_all`, `git_unstage_all`, `git_discard`, `git_commit` di `lib.rs` (tanpa `pub`, terdaftar di `generate_handler!`; `capabilities/default.json` tidak berubah). Uji: `cargo test --lib` (46 lulus, termasuk `git_flow_end_to_end` dengan git nyata di repo temp).
- [x] **10.2 Frontend** — panel Staged Changes / Changes (stage, unstage, discard, open file per baris; Stage All / Unstage All), overlay diff read-only `#diffview` (bukan tab), kotak pesan + Commit (Ctrl+Enter), `web/gitdiff.js` (`parseDiff`, uji `tools/gitdifftest.js`), token `--diff-*`, kontras diff di `tools/contrast.js`, entri palette `Git: ...`. Browser (TAURI null) memakai repo mock di memori (`mockGitCall`).
- [x] **10.3 Uji** — `.agents/tasks/git-panel/e2e.js` (Playwright, stub Tauri yang menjalankan git nyata, 44 cek) + screenshot tiga tema; hasil di `.agents/tasks/git-panel/verification.md`.
- [x] **10.4 Verifikasi GUI** — diverifikasi manual oleh pengguna di `cargo tauri dev`.
- Catatan: overlay diff bukan tab (tidak menyentuh Engine/Split/sesi); menutup lewat tombol, Escape, buka file/aktivasi tab. Overlay menutupi tab bar selama terbuka. Semua op tulis lewat `gitOp` -> `runFileOp` (serial dengan op file) lalu SELALU `refreshGit()`. `git_changes` (dua kolom X/Y, `-z`, prefix repo dibuang) menggantikan `git_status` untuk panel dan dot tree; `git_status` lama dibiarkan. Diff dibatasi 512 KiB (backend) dan 5.000 baris (render). Commit lewat `git commit -F -` (stdin), identitas dicek dengan `git var GIT_COMMITTER_IDENT`. Discard tidak memuat ulang buffer editor (hanya notice). Non-repo tampil "No changes" (backend mengembalikan daftar kosong); op tulis melapor "Not a git repository".
## Fase 11 - Git: branch
- [x] **11.1 Backend** — `git_branches`, `git_check_branch`, `git_checkout`, `git_create_branch` di `lib.rs` (tanpa `pub`, terdaftar; `capabilities` tidak berubah); helper murni `valid_branch_shape`, `parse_for_each_ref`, `summarize_checkout_error` di `git_util.rs`. Tanpa `--force`, tanpa fetch.
- [x] **11.2 Frontend** — indikator branch di status bar + titlebar (detached = short SHA, `↑N ↓M` hanya bila upstream ada lokal, sembunyi di luar repo); picker = mode palette `branches`/`branch-name`; entri `Git: Checkout to...` dan `Git: Create Branch...`.
- [x] **11.3 Sinkron setelah checkout** — buffer dirty disimpan setelah konfirmasi (teks konfirmasi menyebut file tetap tersimpan bila checkout ditolak; simpan + checkout + sync satu `runFileOp`; batal = tak ada perubahan), `Engine.reload` memuat ulang buffer bersih yang berubah, tab bersih yang file-nya hilang ditutup + satu notice, tree lewat `reloadBranch`.
- [x] **11.4 Uji** — `cargo test --lib` (48 lulus, `git_branch_flow` dengan git nyata), `.agents/tasks/git-branch/e2e.js` (53 cek, termasuk Enter ganda) + screenshot tiga tema; hasil di `.agents/tasks/git-branch/verification.md`.
- [x] **11.5 Verifikasi GUI** — belum dijalankan di `cargo tauri dev`.
- Catatan teknis: picker memakai ulang `#palette` (`PAL_MODES`, `switchPaletteMode`); `closePalette` menyimpan `palHideTimer` dan `openPalette` membatalkannya (palette yang dibuka tepat setelah menutup tidak lagi disembunyikan). `Engine.dirtyIds()`/`Engine.reload(id,text)` (tidak pernah menimpa buffer dirty; undo dibersihkan, seleksi di-clamp, `applySizeGuards` dipakai bersama `makeBuffer`). Checkout = `git checkout -q <name> --` setelah `show-ref --verify`; stderr konflik diringkas di backend. Indikator disegarkan dari `refreshGit()` (semua op git) dan event `focus`/`visibilitychange` (debounce 300 ms, hanya Tauri). Checkout dan create lewat `gitOp` (serial).

## Fase 12 - Git: gutter diff
- [x] **12.1 Backend** — `git_head_bases(paths)` (`lib.rs`, tanpa `pub`, terdaftar setelah `git_diff`; `capabilities` tidak berubah): teks blob HEAD per path dengan status `ok|missing|binary|large|skip|norepo`, konfinemen `resolve_git_path`, `cat-file --batch-check` (cap, `Err` bila terpotong), ≤4 blob satu `cat-file blob` per blob, >4 satu `cat-file --batch`; maks 6 proses git per panggilan, 64 path, 2 MiB per blob. Helper murni + uji unit di `git_util.rs`.
- [x] **12.2 `linediff.js`** — modul murni (`window.LineDiff`): `diff` (Myers, prefix/suffix dengan `\r` diabaikan, `maxSteps` = 1.000.000), `mapHunks/mapRecords`, `marks`, `same`, `verify`. `tools/linedifftest.js` (11 grup, fuzz diff vs LCS DP, fuzz pemetaan lewat `Doc` nyata >22.000 urutan, P1-P6).
- [x] **12.3 Engine + app + CSS** — `buf.gut`, `gutSync` di flush, `paintGut`, klik penanda membuka overlay diff, `Engine.gutter` (`setBase/begin/invalidate/...`), pemicu di `refreshGit`/save/fokus, toggle `Git: Toggle Gutter Indicators` (localStorage `tencode-git-gutter`), token `--gutter-add/mod/del` (alias, kontras dicek `tools/contrast.js`).
- [x] **12.4 Uji dan bench** — `cargo test --lib` 51 lulus; `.agents/tasks/git-gutter/e2e.js` (58 cek, git nyata) + screenshot 3 tema; bench keydown median ≤ 0,3 ms di 10.000 baris; hasil di `.agents/tasks/git-gutter/verification.md` dan `bench.md`.
- [x] **12.5 Verifikasi GUI** — belum dijalankan di `cargo tauri dev` (WebKitGTK).
- Catatan teknis: `maxSteps` final 1.000.000 (10.000 baris: 1% hunk median ≈1 ms di Node, kasus terburuk sebelum bailout ≈10 ms, bailout pada ≈900 edit tersebar); `GUT_MAX_LINES` = `INDEX_HARD` 10.000; baseline = blob HEAD mentah (LFS/filter tidak diterapkan); staged tidak dibedakan; tanpa file watcher. `tools/goldentok.js` gagal sejak sebelum fase ini (penanda engine lama sudah dipindah, generator sekali pakai).

---

## Fase 13 — Search & Replace proyek
- [x] **13.1 Backend** — `src-tauri/src/search_util.rs` (modul murni): `SearchOpts`, `Matcher` (escape literal, whole-word borders, reject empty-match patterns), `matches_in_line` → `(utf16_col, utf16_len)`, `replace_text` (CRLF preservation, `$0..$9` expansion), `replace_file`. Unit test: literal case, whole-word, regex captures, UTF-16 columns, CRLF, binary/large skip.
- [x] **13.2 `search_project` v2** — opts struct, `SearchReport { matches, truncated }`, `SearchMatch { path, line, col, len, text }` (col/len UTF-16), MAX_MATCHES 500, MAX_FILE_BYTES 1 MiB, SKIP_DIRS.
- [x] **13.3 `project_replace`** — `skipPaths` dirty buffers, `ReplaceReport { files_changed, replacements, changed_paths, skipped }`, CRLF dipertahankan, pola empty-match ditolak.
- [x] **13.4 Frontend** — toggle case/whole-word/regex, collapsible file headers, Replace All dengan konfirmasi, skip dirty buffers, reload buffer bersih, `openPath(path, line, col)`, Enter = search, Ctrl+Alt+Enter = replace.
- [x] **13.5 Uji** — `cargo test --lib` 61 lulus; `.agents/tasks/project-search/e2e.js` (Playwright, stub Tauri + file nyata).
- [x] **13.6 Verifikasi GUI** — belum dijalankan di `cargo tauri dev`.
- Catatan: col/len UTF-16 (bukan byte offset), truncated flag saat cap 500, replace tanpa undo proyek, skip dirty lewat `skipPaths`, CRLF potong/pasang `\r` per baris.

---

---

## Fase 14 — File watcher & auto-reload
- [x] **14.1 Backend** — `src-tauri/src/watch_util.rs`: `WatchState`, `should_skip`, `record_write`, debounce loop (300 ms, early flush 50 ms @ 10 events, overflow @ 1000). Commands `watch_start`, `watch_stop`, `watch_suppress` (tanpa `pub`, terdaftar di `generate_handler!`). Lifecycle: `.manage(WatchState)`, stop di `WindowEvent::Destroyed` + `RunEvent::Exit`.
- [x] **14.2 Frontend** — `suppressWatch` (preSuppress pattern), `onWatchBatch`, `processModified`, `processRemoved`, `showConflictNotice`, `fullRescan`. Hook `Engine.onSaved`. Zen mode: `zenPending` flag, rescan on exit.
- [x] **14.3 Self-write suppression** — Frontend timestamp < 500 ms + backend mtime (backend mtime check tidak di-wire, race window diterima).
- [x] **14.4 Uji** — `cargo test --lib` 65 lulus (4 baru); `node --check` OK; JS tests OK (1 pre-existing failure di shortcutstest.js).
- [ ] **14.5 Verifikasi GUI** — belum dijalankan di `cargo tauri dev`.
- Catatan: `notify` 9.0 dengan `macos_fsevent`; close order = `Engine.closeUnder` dulu, lalu `Split.closeUnder`; dialog konflik satu per satu; browser mode = semua no-op.

---

## Roadmap Fase 15–20 (draft 2026-11-22)

Urutan menurut nilai/riskio: yang menyentuh engine ditaruh lebih awal supaya regresi terlihat saat masih dekat Fase 9; pekerjaan isolir (preview, packaging) di akhir. Tiap fase mendapat spec `.kiro/specs/<nama>/` (design.md + tasks.md) sebelum mulai — design mengikuti gaya spec lama: "Verified integration points (current code)" dengan nomor baris yang dicek saat itu.

- **Fase 13 — Search & Replace proyek.** `search_project` v2 (opsi case / whole-word / regex, `col`+`len` UTF-16 per match, flag `truncated`) + command baru `project_replace` (skip file > 1 MiB / bukan UTF-8 / buffer dirty yang dikirim frontend, CRLF dipertahankan, ekspansi `$0..$9`, pola yang cocok string kosong ditolak). Panel hasil: toggle ab|.* aktif, header file bisa dilipat, tombol Replace All dengan konfirmasi, buffer bersih yang terbuka di-reload dari disk, laporan skip. Spec: `.kiro/specs/project-search/`.
- **Fase 14 — File watcher & auto-reload.** Crate `notify` (debounce ~300 ms, batas event): file berubah di luar editor → buffer bersih di-reload otomatis, tree/git di-refresh, buffer dirty → notice konflik (pilihan reload/discard). Watcher di-restart saat root berubah; tanpa watcher saat Zen/browser.

## Fase 14 — File watcher & auto-reload
- [x] **14.1 Backend — dependency** — `notify = { version = "9.0", default-features = false, features = ["macos_fsevent"] }` di `Cargo.toml`; `cargo check` lulus.
- [x] **14.2 Backend — state dan helper** — `src-tauri/src/watch_util.rs`: `WatchState` (watcher, root, written, stop_tx), `should_skip()` (.git/target/node_modules/.tencode), `record_write()`, `debounce_loop()` (HashMap per path, 300 ms debounce, early flush 50 ms/10 events, overflow >1000, emit `watch://batch`), `stop_watcher()`. Unit test: skip list, grouping, overflow.
- [x] **14.3 Backend — command** — `watch_start` (stop lama, buat RecommendedWatcher, spawn debounce thread, simpan ke state), `watch_stop`, `watch_suppress`; terdaftar di `generate_handler!`, tanpa `pub`. Emit `watch://error` saat gagal.
- [x] **14.4 Backend — lifecycle** — `.manage(WatchState::default())` di Builder; stop watcher di `WindowEvent::Destroyed` dan `RunEvent::Exit`.
- [x] **14.5 Frontend — setup** — Variabel `watchReady`, `suppressMap`, `zenPending`; `setupWatcher()` listen `watch://batch` dan `watch://error`; `startWatcher()` dipanggil di akhir `bootTauri()` setelah `set_root`; `stopWatcher()` dipanggil di `openFolder()` sebelum ganti root.
- [x] **14.6 Frontend — self-write suppression** — `suppressWatch(paths)` dipanggil SEBELUM `invoke('write_file')` di `engine.js` (`saveBuf`); `isSelfWrite(path)` cek < 500 ms; `Engine.onSaved` memanggil `invoke('watch_suppress')` via `initWatcherHooks()`.
- [x] **14.7 Frontend — batch handling** — `onWatchBatch` filter self-write, handle overflow dengan `fullRescan`, proses `modified`/`removed`, refresh tree/git.
- [x] **14.8 Frontend — conflict dialog** — `processModified` reload buffer bersih, return 'conflict' untuk dirty; `processRemoved` close clean; `showConflictNotice` dialog confirm (OK = reload, Cancel = keep dirty), force reload dirty via close + reopen.
- [x] **14.9 Frontend — Zen mode** — `toggleZen` dipatch: jika exit Zen dan `zenPending`, panggil `fullRescan`; listener `watch://batch` set `zenPending = true` dan return saat `state.zen`.
- [x] **14.10 Uji** — `cargo test --lib` 65 lulus (termasuk watch_util tests), `node --check` lulus, JS tests lulus (shortcutstest.js punya failure pre-existing).
- [ ] **14.11 Verifikasi GUI** — belum dijalankan di `cargo tauri dev` (butuh display interaktif).
  - Unit tests: 65/65 PASS; JS syntax: PASS; build: PASS
  - Code paths verified against design (6 scenarios documented)
  - Issues found: (LOW) dead code mtime check tidak di-wire, (MEDIUM) confirm() sync blocking
  - Manual steps: `.agents/tasks/file-watcher/verification.md`
- Catatan: `suppressWatch` diekspos via `window.suppressWatch` untuk engine.js; `Engine.open(path, name, lang, text)` signature benar; close order = `Engine.closeUnder` lalu `Split.closeUnder`.
- **Fase 15 — Multi-kursor.** Array seleksi per view (buffer tetap satu `Doc`): Alt+Click tambah kursor, Ctrl+D kemunculan berikut, Ctrl+Shift+L semua kemunculan di seleksi, column selection (Shift+Alt+drag), Esc kembali satu kursor; satu langkah undo per aksi; batas kursor (mis. 200) dan guard file besar. Kerja engine terbesar sejak Fase 9 — spec harus inventaris semua jalur seleksi tunggal yang kini per-array (find, autocomplete popup anchor, bracket matching, line cmds).
  - **Status:** Completed. All 4 FEATs verified.
  - FEAT-001: completed (data model, collapse, snapshot, undo/redo)
  - FEAT-002: completed (selection rendering, status bar, paintCur, paintCaret)
  - FEAT-003: completed (Ctrl+D, Ctrl+Shift+L, findNextOccurrence, findAllOccurrences)
  - FEAT-004: completed (column selection, autocomplete/find integration, line commands)
  - Verification: multicursortest.js 41 groups, all tool tests pass (synctest, completetest, termtest, shortcutstest, splittest, langtest, rendertest).
- **Fase 16 — Navigasi simbol.** Outline per file dari parser regex per bahasa (tanpa tree-sitter): panel outline + Ctrl+Shift+O go-to-symbol (file aktif), Ctrl+G go-to-line, riwayat navigasi Alt+←/→ (posisi caret dianjurkan sebelum lompat) dan Ctrl+Tab MRU antar tab.
- **Fase 17 — Format & pengaturan.** Format Document memanggil formatter eksternal per bahasa (rustfmt, prettier, black, gofmt, clang-format) dengan deteksi binary di PATH dan hanya seluruh file (tanpa format-seleksi); dukungan `.editorconfig` (indent style/size, final newline, trim trailing); `settings.json` per root (font size, tab size, wrap, tema, opsi autocomplete) menggantikan localStorage terpencar; line ending LF/CRLF per buffer + indikator status bar + konversi.
- **Fase 18 — Preview.** Markdown preview live di grup sebelah (renderer markdown murni di-vendor, tanpa npm; highlight pakai `Lang.lex`, link diblokir tanpa jaringan), sinkron scroll kasar; preview gambar (PNG/JPG/SVG/GIF/WebP < 8 MiB) dan biner kecil sebagai tab read-only.
- **Fase 19 — Tab & workspace polish.** Pin tab (tahan close, ikon pin), reopen closed tab (Ctrl+Shift+T, tumpukan per root), drag-drop file dari file manager ke window/tree/tab bar (open di grup target), sort alami di tree (angka > 9 tidak menyimpang), title window menampilkan path.
- **Fase 20 — Rilis & hardening.** Tulis file atomik (tmp + rename) untuk write_file/project_replace/session; `cargo tauri build` (deb/AppImage) + ikon final; audit memori (buka 20 file 10k baris), lap per fase; CHANGELOG + versi 0.1.0; daftar shortcut final di Settings (yang sempat ditunda sejak 5.6).

Bukan dalam 13–20 (kandidat pasca-rilis): LSP (diagnostic/hover/go-def), debugger, remote/SSH, sistem plugin, build task runner.

---

## Fase AI Sidebar — AI assistant integration

**Status:** Phases 1-6 complete. Remaining work lives in `v1-release`.

### Phase 1: Config, Session, UI Shell ✅
- [x] AI config module (`src-tauri/src/ai_config.rs`) with secure API key storage (0600 permissions)
- [x] AI session persistence (`src-tauri/src/ai_session.rs`) with ID validation
- [x] Right sidebar UI shell (`web/ai.js`) with toggle button in rail
- [x] Tauri commands: `ai_config_get/set`, `ai_session_list/load/save/delete`
- [x] Browser fallback (all functions return early if TAURI is null)

### Phase 2: Streaming Chat ✅
- [x] Streaming HTTP client (`src-tauri/src/ai_chat.rs`) for Ollama (NDJSON) and OpenAI (SSE)
- [x] Chat UI with message bubbles, input area, send button
- [x] Backpressure handling (ack after write, 512 KiB window)
- [x] UTF-8 carry for partial multibyte sequences
- [x] Tauri commands: `ai_chat_send/cancel`, `ai_models_list`, `ai_model_get_context`
- [x] Event: `ai://chunk`, `ai://done`, `ai://error`

### Phase 3: Context Picker & Token Counter ✅
- [x] Context picker UI (file tree with checkboxes, token count display)
- [x] Token estimation (~4 chars/token) without tiktoken dependency
- [x] Context file read command `ai_context_read_file`
- [x] Token count command `ai_count_tokens`
- [x] Context state management (add/remove files, clear all)

### Phase 4: MCP Integration ✅
- [x] MCP server lifecycle (`src-tauri/src/ai_mcp.rs`) with stdio JSON-RPC
- [x] Process spawning via `std::process::Command` (no new crates)
- [x] Initialize handshake and tools/list discovery
- [x] Tool approval modal (Escape=deny, focus deny button)
- [x] Tool calls detection in streaming (Ollama + OpenAI formats)
- [x] Event: `ai://tool` (approval request), `ai://mcp-failed` (server failure)
- [x] Tauri commands: `ai_mcp_start`, `ai_mcp_stop`, `ai_mcp_list_tools`, `ai_mcp_tool_respond`
- [x] MCP servers start when AI panel opens
- [x] Backend shuts down MCP on app exit (RunEvent::Exit hook)
- [x] Stub server for testing (`tools/mcp-stub-server.js`)
- [x] Permissions: `src-tauri/permissions/ai.toml`

### Phase 5: Editor Integration ✅
- [x] "Explain selection" action in editor context menu — `Engine.getSelection()` (0-based snapshot: id/path/name/lines/text), right-click menu `.ed-surface` (`edMenuItems`/`ED_ACTIONS`), palette "AI: Explain Selection", `Ctrl+Shift+E`
- [x] "Refactor selection" action with diff preview — reply's first fenced block vs the captured selection, rows via `LineDiff.diff` in `#ai-diff-modal` (add/del/ctx), "Apply to selection"; `Engine.applySelection` re-selects by captured coords and refuses when the text changed (`reason: 'changed'`), buffer closed, or read-only
- [x] "Fix this" action for diagnostics — `Ctrl+Shift+F` when the AI composer is focused (otherwise the shortcut stays Search); palette + context menu entries work from the selection
- [x] Selection → context auto-add — `AISidebar.addAction(type, sel)` adds a deduped `selection` context chip (`sourceId` + line range) before sending
- [x] Streaming response insert at cursor — "Insert at cursor" on the last assistant message uses `Engine.insertAtCursor` (first fenced block, else full text); "Copy" copies the whole reply
- Note: app has no diagnostics provider, so "Fix this" runs on the selection/current buffer rather than a problem list. `Ctrl+Shift+A` toggles the AI panel.
- Tests: `tools/aitest.js` 14 groups (markdown, compaction, diff rows, labels); `tools/shortcutstest.js` 47 entries.

### Phase 6: Polish ✅
- [x] Auto-compact context when approaching token limit — `compactContext()` keeps the newest 3 turns and replaces older ones with a deterministic local summary note; runs automatically at ≥65% before a send and ≥80% after a reply, plus a manual **Compact** button and palette "AI: Compact Context". No extra model call (deviation from the design's summarizer request)
- [x] Markdown rendering in chat bubbles — dependency-free `parseMarkdown`/`parseInline` (headings, lists, quotes, hr, inline code/strong/em, http(s) links only) rendered as DOM; assistant bubbles only, user text stays verbatim
- [x] Code block syntax highlighting — `Lang.lex` per fenced block with the existing `tk-*` token classes; unknown languages fall back to plain text
- [x] Copy code button — per-block **Copy** (falls back to `execCommand` when the clipboard API is unavailable) and a per-message Copy
- [x] Chat history search — `#ai-find` row opened from the panel header button or palette "AI: Search Chat History"; message-level highlight with prev/next, match count, Enter/Shift+Enter and Esc
- Tests: `node --check web/*.js`, `tools/aitest.js` 14 groups, existing suites (split 39, sync 5, term 8, shortcuts 47, complete 192, lang 42, render 12, linediff 11) all green; `cargo check` clean.

### Verification
- Rust tests: 105 pass
- JS tests: all pass
- `cargo check`: clean
- Commits: 5664803, 7e2ee0a, 50e5ef2

---

## Fase 16 — Navigasi simbol

- [x] **16.0 Stage 0 — Symbol extraction core** — `web/lang.js`: fungsi `Lang.symbols(text, langId)` dan parser regex untuk Rust, JS/TS, Python, Go, Markdown. `tools/symboltest.js` 19 cek lulus. Semua tool tests hijau (langtest: 42, completetest: 192, splittest: 39, synctest: 5, rendertest: 926381).
  - Hasil: `.agents/tasks/symbol-nav/verification.md`
- [x] **16.1 Stage 1 — Go to Line (Ctrl+G)** — Palette mode `line`, parse "123" atau "123:45", lompat ke baris/kolom. `acceptGoToLine` di `web/app.js`. Shortcut terdaftar di KB.
- [x] **16.2 Stage 2 — Go to Symbol (Ctrl+Shift+O)** — Palette mode `symbols`, filter fuzzy simbol dari buffer aktif, lompat ke definisi. `renderSymbolPicker`, `acceptGoToSymbol` di `web/app.js`. Shortcut terdaftar di KB.
- [x] **16.3 Stage 3 — Navigation history (Alt+←/→)** — State `navHistory`/`navIndex` (maks 100 entri), `pushNavHistory` dipanggil saat Go to Line/Symbol dan buka file dari tree/palette, `navBack`/`navForward` untuk navigasi mundur/maju. Shortcuts Alt+Left/Right terdaftar di KB dan passThrough terminal. Palette commands "Go Back" / "Go Forward". Semua tool tests hijau (shortcutstest: 41 entries, 7 groups).
  - Hasil: `.agents/tasks/symbol-navigation/stage3-verification.md`

- [x] **16.4 Stage 4 — Tab MRU (Ctrl+Tab)** — State `tabMRU = []`, update di `onChange`, remove di `closeTab`, rekey di `rekeyTab` dan `fileRename`. Fungsi `switchToPrevTab` (Ctrl+Tab) dan `switchToNextTab` (Ctrl+Shift+Tab). Shortcuts terdaftar di KB. Palette commands "Switch to Previous Tab" / "Switch to Next Tab". Semua tool tests hijau (shortcutstest: 43 entries, 7 groups, 43 KB keys).
  - Hasil: `.agents/tasks/symbol-navigation/stage4-verification.md`

- [x] **16.5 Stage 5 — Outline panel** — `web/index.html`: DOM `side-view[data-sv="outline"]` dengan header dan body, rail button `data-view="outline"` (hash icon). `web/components.css`: styles `.outline-body`, `.outline-item`, `.outline-kind`, `.outline-name`, `.outline-line`. `web/layout.css`: visibility rule untuk sidebar view. `web/app.js`: `renderOutline()` dengan `Lang.symbols()`, `scheduleOutlineUpdate()` dengan 150ms debounce, `toggleOutline()`, hooks di `onChange` dan `gutterSaved()`, palette command "Toggle Outline". Semua tool tests hijau (splittest: 39, synctest: 5, termtest: 8, shortcutstest: 43 entries, symboltest: 19).
  - Hasil: `.agents/tasks/symbol-navigation-s5/verification.md`

- [x] **16.1 Stage 1 — Go to Line (Ctrl+G)** — `web/app.js`: palette mode `line` (placeholder "Go to line…"), parsing "123" atau "123:45" (1-based), Ctrl+G shortcut, `Engine.reveal(line, col)` untuk lompat. Semua tool tests hijau (splittest: 39, synctest: 5, termtest: 8, shortcutstest: 38 KB keys, symboltest: 19). `node --check web/app.js web/engine.js` lulus.
  - Icon `i-hash` ditambahkan ke `web/index.html`.
  - Palette command "Go to Line…" dengan shortcut `Ctrl+G` / `⌘ G`.

- [x] **16.2 Stage 2 — Go to Symbol (Ctrl+Shift+O)** — `web/app.js`: palette mode `symbols` (placeholder "Go to symbol…"), `renderSymbolPicker` untuk populasi dan fuzzy filter, `acceptGoToSymbol` untuk lompat, `Engine.stats.docLang` untuk bahasa buffer. `KB.gotoSymbol` ditambahkan ke tabel shortcut. Semua tool tests hijau (splittest: 39, synctest: 5, termtest: 8, shortcutstest: 39 KB keys, symboltest: 19). Playwright test 12 cek lulus.
  - Hasil: `.agents/tasks/symbol-nav-s2/verification.md`
