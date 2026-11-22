# Tasks: Split editor

> **Status 2026-11-22 (rekonsiliasi):** A–G dan H1–H3 selesai; checkbox dicentang dari bukti kode
> (`groups.js`, `viewsync.js`, `engine.js` `createView`, `split.js`) + uji (`splittest` 39 grup,
> `synctest` 6 grup, `cargo test --lib`). **Sisa: H4–H5** (GUI nyata + laporan) —
> dipindah ke `.kiro/specs/v1-release/tasks.md`.
Rujukan: `design.md` di folder ini. Jangan commit. Command Tauri tanpa `pub`. Warna hanya lewat variabel `tokens.css`.
Satu tahap = aplikasi tetap memuat di browser mock tanpa galat konsol. Baca ulang region tepat sebelum tiap `str_replace`.
Setelah tiap tahap: `node --check` file JS yang berubah, `node tools/termtest.js`, `node tools/contrast.js`.

## A. Modul murni (app tidak berubah)
- [x] A1. `web/groups.js` (UMD: `module.exports` bila ada, selain itu `window.EditorGroups`): model, op grup/tab, layout, kapasitas, `dropTarget`, `clampOnShown`, sesi (design 4.2, 4.4, 9). `fromSession`/`pruneMissing`: resolusi `active`/`activeGroup` lewat path/objek lebih dulu, ratios dibuang bila grup dibuang/digabung. `MIN_H = 160`.
- [x] A2. `web/viewsync.js` (UMD, `window.ViewSync`): `diffRange(prev,next)`, `mapLine`, `mapSel(sel,ch)`, `lineSig(line,toks,lvl,laggy)`.
- [x] A3. `tools/splittest.js` dan `tools/synctest.js` (daftar uji di design 16, termasuk uji properti berbenih). Semua lulus. Tambah kasus sesi: grup 0 kosong + `activeGroup:1`; tab `active` hilang di prune; > 4 grup dengan ratios panjang 5; ratios `[null]`/NaN; `dir:5`; `toSession` tak pernah menghasilkan non-finite.

## B. Engine menjadi pabrik view (satu view, DOM lama)
- [x] B1. `makeBuffer`: hapus `sel/goalCol/scrollTop/lineEls`; tambah `sel0, rev, toksRev, vs, shadow, sigs, sigsRev`.
- [x] B2a. Bungkus badan "dom" sampai handler clipboard dalam `createView(id, host)` + empat penggantian mekanis (design 3.3); `createView` berakhir dengan `measure()` dan hanya dipanggil setelah host terpasang/terlihat. Muat di mock.
- [x] B2b. `AbortController` untuk semua listener view; `destroy()`; `pointercancel`/`lostpointercapture` pada drag seleksi. Muat di mock.
- [x] B2c. Fungsi find per-view di dalam `createView` (query/opsi tetap di modul). Muat di mock.
- [x] B3. `F.view`; widget find di modul, memanggil `activeView.find.*`; `setActiveView` memindahkan widget; `fSetCount` hanya
      menulis bila `F.view === view`.
- [x] B4. Tambah `<script src="viewsync.js">` sebelum `engine.js` di `index.html` (urutan final: viewsync, engine, groups, split, terminal, app). `afterEdit`: `rev++`, `Engine.onDirty`, `syncOthers` (guard `buf.shown > 1`); `renderAll` lewati tokenisasi bila `toksRev === rev`;
      `paintAll`: `onSel` hanya dari `activeView`; hapus `tabEl`. Gate `syncOthers`/`shadow`/`sigs` dengan `buf.shown` (bukan `vs.size`), dipelihara di `showIn/clearView/destroy`. Di tahap yang sama `app.js` memasang `Engine.onDirty = (id, d) => $$('.tab').filter(t => t.dataset.tab === id).forEach(t => t.classList.toggle('modified', d))` sebagai handler sementara (diganti `Split` di C3). Stage check: ketik di mock, titik dirty muncul; Ctrl+S menghapusnya; dirty-close prompt tetap muncul.
- [x] B5. API baru `Engine` (design 3.4): `createView, destroyView, showIn, clearView, setActiveView, closeIn, release, isDirty, onDirty`;
      kompat `show/focus/reveal/run/find/relayout/reset/rekey/closeUnder/setPath/open/activeId`; `open` tidak menimpa buffer tampil.
- [x] B6. Notice per view di engine (tombol tutup, `st.noticeOff`); hapus event `engine:notice`.
- [x] B7. Mock: engine membuat view `g1` pada `#editor-surface` yang ada. Muat di browser: perilaku identik (ketik, undo, find, perintah baris, guard besar).

## C. DOM `#groups` dengan satu grup
- [x] C1. `index.html`: ganti blok tabbar/breadcrumb/`#editor-surface`/`#ed-notice` dengan `#groups`; pindah `#find-widget` ke `#app`; tambah `<script src="groups.js">` dan `split.js` setelah `engine.js` dan sebelum `terminal.js`/`app.js` (urutan final tetap: `viewsync.js` (ditambah di B4), `engine.js`, `groups.js`, `split.js`, `terminal.js`, `app.js`).
- [x] C2. `layout.css` dan `components.css` sesuai design 4.3 (`.groups`, `.egroup`, `.ed-body`, `.ed-surface`, find-widget absolut, selector settings/welcome/zen/no-buffer).
- [x] C3. `web/split.js` (`window.Split`): record grup `view:null` + `ensureViews()` idempoten (design 9 a-f); `openTab/activate/closeTab` tidak memanggil `showIn` bila `view===null`; `init({crumbsFor,onChange,onNotice})` memanggil `ensureViews` (mock); `init(opts)`, `openTab`, `activate`, `closeTab`, `retab`, `rekey`, `closeUnder`, `reset`, `tabIds`, `hasTab`, `totalTabs`, `toSession`, `restore`; render tab bar per grup (markup tab sama dengan `ensureTab` lama), breadcrumb per grup lewat `opts.crumbsFor`, `onDirty` memperbarui semua tab ber-id itu.
- [x] C4. `app.js`: pembungkus `tabById/activateTab/ensureTab/closeTab/closeTabForce/renderCrumbs/retabDom/rekeyTab`; ganti semua call site DOM-model (daftar di design 11); mock tab dibuka lewat `Split` saat init browser; `.no-liga` menggantikan style inline; selector wheel; hapus blok `edNotice`.
- [x] C5. Verifikasi satu grup: mock browser dan e2e Tauri-stub (buka, tutup, rename, delete, sesi lama, Ctrl+W, dirty prompt, Save As untitled).

## D. Multi-grup inti
- [x] D1. Mirror sync lebih dulu (dulu D2): `syncOthers`, `ensureSigs`, `buildLine` (diekstrak dari `renderAll`), patch cermin per rAF, debounce 120 ms untuk laggy, `shadow/sigs` hidup-mati sesuai `buf.shown`; uji dengan dua view pada satu grup uji internal.
- [x] D2. `Split`: `splitRight/Down`, `closeGroup`, `focusNext/Prev/N`, `moveTabNext`, `setActiveGroup` (`pointerdown` capture + `focusin`), `createView`/`destroyView` sesuai model, `Engine.release` via holders, kapasitas; `setActiveGroup` saat Maximize memindahkan flag ke grup baru sebelum `Engine.focus()` (rAF).
- [x] D3. Find mengikuti fokus (pindah widget, recompute view baru, bersihkan layer lama); destroy memindahkan widget ke `#app` lebih dulu.
- [x] D4. `app.js`: `KB` chips (`splitRight, moveTab, focusNext, focusPrev, focusG1..4`), `ACTIONS`, entri `COMMANDS` grup "Editor Groups", pintasan di window keydown (setelah blok overlay, guard `screen==='editor'`, `e.code`), notice penolakan; `openPath` aturan R4; dirty-close hanya bila `holders===1`; Save As `untitled:N` menolak bila `Split.hasTab(p)` (design 14); `Engine.relayout()` (rAF) setelah sisip/hapus grup; chip palette `growGroup/shrinkGroup`.
- [x] D5. `terminal.js` `passThrough`: `Ctrl+Digit1` (tanpa Alt/Shift) dan `F6`/`Shift+F6`. `Ctrl+2/3/4` dan `Ctrl+\` tetap milik shell (0x1C/NUL). Tambah assert `Ctrl+1`, `F6` (passthrough) dan `Ctrl+2/3/4`, `Ctrl+\` (bukan passthrough) ke `tools/termtest.js` bersamaan dengan perubahan ini; `termtest.js` lulus.
- [x] D6. `restoreTreeMarks`, status bar (Ln/Col, bahasa), `state.activeTab` mengikuti grup aktif.
- [x] D7. Rename/delete lintas grup (`Engine.rekey` sekali per id, `Split.rekey/closeUnder`).

## E. Resizer dan sesi
- [x] E1. `.gresizer`: drag (`resizeBoundary`), dblclick/Enter equalize, keyboard (Arrow 16 px, Shift 64 px), ARIA, `pointercancel`. Jalur keyboard dari editor: perintah palette `growGroup`/`shrinkGroup` (64 px, `resizeBoundary`, clamp 240 px, simpan sesi) di `ACTIONS`/`COMMANDS`, dengan chip.
- [x] E2. `scheduleSessionSave` kirim `Split.toSession()`; `restoreSession` buka path unik sekali, `Engine.open`, lalu `Split.restore` (model + DOM saja) dan `Split.openTab/activate` eksplisit (aman: view tertunda). `Split.ensureViews()` dipanggil di akhir `apply()` bila `state.screen==='editor'` (bukan `setScreen`): `clampOnShown` sekali (flag `clamped`) dengan rect > 0, `createView`+`showIn`+pulihkan `scrollTop`+`measure`, `Engine.relayout()` rAF setelah kembali dari settings; no-op bila rect 0. `Split.savedGroups`: `toSession` menulis grup asli sampai operasi layout pertama. Uji Node untuk `clampOnShown` (ukuran 0 = no-op) dan `ensureViews` idempoten (e2e).
- [x] E3. `src-tauri/src/lib.rs`: field baru `SessionData` bertipe `serde_json::Value` (`groups, active_group, ratios, dir`) dengan `#[serde(default)]`, tanpa struct `GroupSession`; uji `cargo test --lib -j4` (v1, v2 round-trip, field asing, v2 dengan ratios/dir/activeGroup sampah tetap mengembalikan `tabs`/`activeTab`). `cargo check -j4` dengan `/home/tensanq/.cargo/bin/cargo`.

## F. Drag tab
- [x] F1. Fungsi murni `dropTarget` (urutan: tabbar, edgeZone, ed-body) di `groups.js` + uji Node; `.drop-ind{pointer-events:none}`. Drag berbasis pointer di `split.js`: reorder, pindah ke grup/tab bar, tepi untuk split baru, `.drop-ind`, Escape/cancel/blur, telan click setelah drag. `insertIndex` dan `edgeZone` dari `groups.js`.

## G. Polish dan dokumen
- [x] G1. Maximize (`.collapsed`), Zen hanya grup terfokus, Toggle Orientation, Equalize (palette). E2E: Ctrl+1..4/F6 saat Maximize dan Zen memindahkan grup terlihat dan fokus textarea berhasil.
- [x] G2. `relayout()` semua view dicek lewat zoom dan perubahan font; 8 tema diperiksa visual.
- [x] G3. README (fitur, pintasan, daftar file, catatan layout AltGr: `Ctrl+\` tak terjangkau, pakai palette), `TASKS.md` "Fase 7 - Split editor", steering `project.md` dan `gotchas.md` (design 18).

## H. Verifikasi
- [x] H1. `node --check web/*.js tools/*.js`; `node tools/splittest.js`, `synctest.js`, `termtest.js`, `contrast.js`.
- [x] H2. `cargo check -j4` dan `cargo test --lib -j4`.
- [x] H3. Playwright headless + stub Tauri (skrip di `/tmp`): daftar skenario di design 16, termasuk perbandingan jumlah listener/node DOM sebelum dan sesudah 50 siklus split/close, serta ketukan 200 karakter satu grup (waktu dibanding HEAD).
- [ ] H4. Daftar manual `cargo tauri dev` (jangan dijalankan): split/close/focus, edit dua view, undo lintas view, drag tab, resizer, sesi ulang, zoom, tema, find, rename/delete, terminal lebar penuh, `Ctrl+\` di terminal tetap SIGQUIT.
- [ ] H5. Laporan jujur: yang diverifikasi, yang tidak (GUI Tauri nyata, WebKitGTK, macOS/Windows).
