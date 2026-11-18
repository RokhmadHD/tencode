# Design review: Terminal terintegrasi

Dokumen: `design.md`, `tasks.md`. Diperiksa terhadap `web/app.js`, `web/index.html`, `web/tokens.css`, `web/engine.js`, `src-tauri/src/lib.rs`, `Cargo.toml`, `capabilities/default.json`, dan sumber `portable-pty-0.9.0` di cache registry.

Verdict: **CHANGES_REQUESTED** (0 HIGH, 5 MEDIUM, 6 NIT)

## Findings

### 1. MEDIUM: `should_wake` membuat emitter busy-loop saat `eof` atau `exit_seen` benar tetapi tidak ada yang bisa dikerjakan
Lokasi: design.md, "Thread emitter" dan "Helper murni".
Predikat `closed || eof || exit_seen || (buf_len > held && in_flight < WINDOW)` tetap `true` selama `eof` atau `exit_seen` terisi. Dua kasus:
- `eof = true`, `buf` tidak kosong, `in_flight >= WINDOW`: predikat true, tetapi emit dilarang window. Loop berputar tanpa tidur sampai frontend meng-ack.
- `exit` terisi, `eof` belum, `buf` kosong: predikat true selama sampai 200 ms (tenggat EOF). Deskripsi memakai `wait_timeout`, tetapi predikat true berarti tidak pernah menunggu.
Fix: pisahkan "wajib bangun" dari "bisa bekerja". Contoh:
```rust
fn should_wake(buf_len: usize, held: usize, in_flight: usize, eof: bool, closed: bool, exit_new: bool) -> bool {
    closed
        || (exit_new)                                   // true hanya sekali, saat exit pertama terisi; emitter lalu set exit_seen_at
        || (buf_len > 0 && in_flight < WINDOW && (buf_len > held || eof))
        || (eof && buf_len == 0)
}
```
Setelah `exit_seen_at` diset, loop memakai `wait_timeout(remaining)` dengan sisa tenggat 200 ms, bukan predikat `exit_seen`. Tambahkan uji unit: `eof=true, buf_len>0, in_flight=WINDOW => false`; `exit_seen` tanpa data baru => false setelah tenggat dimulai.

### 2. MEDIUM: Wiring `apply()` bertentangan dengan definisi visibilitas
Lokasi: design.md, "Wiring app.js" butir 2 vs "Visibilitas dan fokus".
Butir 2: `TermPanel?.setVisible(state.panelOpen && state.panelTab === 'terminal')`. Bagian Visibilitas: `visible = panelOpen && panelTab === 'terminal' && screen === 'editor' && !zen`. `tasks.md` C4 memakai versi kedua. Implementer yang mengikuti butir 2 membuat terminal "terlihat" di layar settings/zen (CSS menyembunyikan `.panel` lewat `.app.zen .panel` dan `.screen-*`), sehingga spawn lazy dan fokus terjadi pada pane tersembunyi.
Fix: ganti butir 2 menjadi `window.TermPanel?.setVisible(state.panelOpen && state.panelTab === 'terminal' && state.screen === 'editor' && !state.zen)`, atau cukup `setVisible()` tanpa argumen dan biarkan modul membaca kondisi lewat callback `getVisible` yang diberikan di `init`. Pilih satu dan hapus yang lain.

### 3. MEDIUM: Referensi global `TermPanel` dan perilaku API saat `!available` atau sebelum `init` tidak ditetapkan
Lokasi: design.md, Wiring butir 1-5, "Mock browser".
`TermPanel?.setVisible(...)` melempar `ReferenceError` bila identifier global tidak dideklarasikan (optional chaining tidak melindungi identifier tak dikenal). `bootTauri` memakai `TermPanel.available` tanpa `window.`. Selain itu `apply()` dipanggil di browser (tanpa Tauri) dan sebelum `init`, tetapi tidak ada yang menyatakan `setVisible/applyTheme/setFontSize/remeasure/fit` adalah no-op saat `!available` atau sebelum `ready`. Hanya `setVisible` yang disebut mencatat `wantVisible`.
Fix: tulis aturan: semua metode `TermPanel` aman dipanggil kapan saja; bila `!available` atau `init` belum selesai, `applyTheme/setFontSize/remeasure/fit/focus/clear` return tanpa efek, `setVisible` hanya menyimpan `wantVisible`. Di `app.js` selalu `window.TermPanel?.x()` dan `window.TermPanel?.available`. Tambahkan cek V2: mode browser memanggil `apply()` tanpa galat konsol dengan `terminal.js` termuat.

### 4. MEDIUM: Jalur `term_kill` kontradiktif tentang emitter dan `term://exit`
Lokasi: design.md, thread emitter ("bila `closed`: keluar dari loop tanpa flush") vs `term_kill` ("Emitter tetap berjalan sampai `exit` terisi lalu mengirim `term://exit`").
`term_kill` men-set `closed = true` sebelum `exit` terisi. Menurut aturan emitter, `closed` langsung keluar dari loop. Lalu "setelah loop: emit `term://exit`" memancarkan exit dengan `code: None` (bukan setelah proses mati), atau tidak, tergantung bacaan. Dua bagian dokumen menyatakan perilaku berbeda, dan invarian "exit tepat sekali, setelah semua data" tidak jelas untuk sesi yang di-kill.
Fix: pilih satu. Usulan: emitter yang keluar karena `closed` TIDAK memancarkan `term://exit` (frontend sudah memasukkan id ke `closedIds` dan mengabaikannya; untuk `kill_all` saat app mati tidak ada penerima). Tulis: "emit `term://exit` hanya bila keluar karena eof/exit, tidak bila `closed` diset oleh kill". Perbarui pernyataan invarian dan tabel keputusan frontend agar konsisten.

### 5. MEDIUM: Jaminan "tanpa shell yatim" bergantung pada `signal_session` yang tidak diuji otomatis dan memakai shell-out yang belum diverifikasi
Lokasi: design.md, "Mematikan proses"; tasks.md B5, B7, V1.
Mekanisme utama adalah `sh -c 'kill -s "$1" -- "-$2"; pkill -"$1" -s "$2"'`. Belum terverifikasi: apakah builtin `kill` di dash menerima `--` dan pid negatif dalam bentuk ini, apakah `pkill` ada di setiap target (tidak di semua image minimal), dan semantik `pkill -s` (sid). Sumber `portable-pty` memastikan `setsid` dipanggil (unix.rs:257) sehingga pid = pgid = sid, tetapi tidak ada uji yang menjalankan `signal_session` atau `kill_all`. B7 hanya menguji pembacaan UTF-8 dan `wait`. Persyaratan "no orphans" hanya dicakup oleh V3 manual yang tidak bisa dijalankan tanpa GUI.
Fix: (a) tambahkan uji integrasi unix B7(c): spawn `sh -c 'sleep 300 & (setsid-less) ; wait'` lewat portable-pty, panggil `signal_session(pid, Hup)` dan `kill_all` pada `TermState` sungguhan (atau fungsi inti yang tidak butuh `AppHandle`), lalu verifikasi dengan `kill(pid, 0)`/`pgrep -s` bahwa shell dan `sleep` (pgid berbeda via `set -m`) hilang dalam < 1 s; (b) pertimbangkan `libc::kill(-(pid as i32), sig)` langsung (crate `libc` sudah ada di Cargo.lock sebagai dependensi `portable-pty`; deklarasikan sebagai dependency langsung dan catat sebagai pengecualian persetujuan dependency), karena tanpa shell-out tidak ada risiko `PATH`/`dash`; bila tetap shell-out, uji (a) wajib dan pesan fallback bila `/bin/sh` atau `pkill` tidak ada harus ditentukan (log `eprintln!` + `killer.kill()` di thread).

### 6. NIT: Klaim "tidak pernah ada sinyal ke pid yang sudah dipanen" tidak sepenuhnya benar
Lokasi: design.md, "Mematikan proses", paragraf Aturan.
HUP dikirim "tanpa syarat", termasuk saat `exit` sudah terisi dan grup kosong. Kernel tidak mendaur ulang pid selama masih dipakai sebagai pgid/sid oleh anggota, tetapi bila grup kosong angka itu bisa dipakai ulang oleh proses lain. Peluangnya kecil, namun klaim "tidak pernah" salah.
Fix: ubah kalimat menjadi "jendela daur ulang pid diterima sebagai risiko sangat kecil", atau kirim sinyal hanya bila `exit.is_none()` atau saat sweep session diketahui masih ada anggota (`pgrep -s` dahulu).

### 7. NIT: Utas reader bisa menumpuk setelah `term_kill` karena slot dibebaskan lebih awal
Lokasi: design.md, "Thread reader" dan `term_kill`.
Slot dibebaskan segera, sementara reader yang tertahan di `read` (proses `nohup`/`setsid` memegang tty) tetap hidup beserta fd master dup. Klaim "dibatasi 8 sesi" tidak berlaku untuk sesi yang sudah di-kill. Spawn/kill berulang dengan pemegang tty kebal HUP menumpuk thread dan fd.
Fix: tambahkan penghitung atomik `lingering_readers` yang dikurangi saat reader keluar, dan `can_reserve(live + lingering + reserved, cap = 16)`; atau catat eksplisit sebagai risiko di tabel Risiko.

### 8. NIT: `passThrough` dan `zoomDir` adalah dua sumber kebenaran
Lokasi: design.md, "Passthrough tombol" vs `app.js` `zoomDir` (baris ~1642).
`zoomDir` menolak Alt dan menerima `Shift` untuk `+`/`_`; `passThrough` tidak mendefinisikan perlakuan Alt/AltGr. Kombinasi yang di-passthrough tetapi diabaikan app.js (mis. Ctrl+Alt+=) tidak menghasilkan apa-apa, dan tidak dikirim ke shell.
Fix: `passThrough` memanggil fungsi murni yang sama dengan `zoomDir` (pindahkan `zoomDir` ke modul bersama atau teruskan lewat opsi `init`), dan nyatakan Alt/AltGr tidak di-passthrough kecuali Alt+1..8 tanpa Ctrl.

### 9. NIT: `openPanel` menimpa `state.screen` langsung
Lokasi: design.md, API `TermPanel.init` (`state.screen = 'editor'; apply()`).
`app.js` memiliki `setScreen(s)` (baris 130) yang mengurus efek samping layar. Menimpa field langsung dapat melewatkan keadaan rail dan memindahkan pengguna dari layar welcome ke editor kosong.
Fix: `openPanel = () => { state.panelOpen = true; state.panelTab = 'terminal'; if (state.screen === 'settings') setScreen('editor'); apply(); }`, dan nyatakan palette "New Terminal" di layar welcome tidak membuka panel (sesuai visibilitas).

### 10. NIT: Uji Node dan skrip kontras ditaruh di `/tmp`, bukan di repo
Lokasi: tasks.md V1.
Uji tidak bisa diulang oleh pengembang berikutnya, dan "tanpa npm" tidak melarang berkas uji Node di repo. Hilang saat `/tmp` dibersihkan.
Fix: simpan di `tools/termtest.js` dan `tools/contrast.js` (di luar `web/`), jalankan dengan `node`, dan sebut di README/TASKS.md. Atau nyatakan eksplisit bahwa skrip dibuang.

### 11. NIT: Versi vendor tidak dipatok persis
Lokasi: tasks.md A1.
"5.5.x ... versi stabil terbaru 5.x saat itu" membuka dua interpretasi, dan `cursorInactiveStyle`/`allowProposedApi` bergantung pada versi.
Fix: patok `@xterm/xterm@5.5.0` dan `@xterm/addon-fit@0.10.0`, dan catat checksum SHA-256 `xterm.js` di `web/vendor/README.md`.

## Verified Assumptions
- Kerangka `run()` saat ini `.run(generate_context!())` tanpa `on_window_event` (lib.rs:65-88), jadi perubahan ke `.build().run(|app, event|)` memang diperlukan; `generate_handler!` ada di lib.rs:68; `WorkspaceRoot` di lib.rs:56; command async berpola `duplicate_entry` (lib.rs:626).
- `portable-pty-0.9.0` ada di cache registry lokal; `ExitStatus::exit_code()`/`signal()` ada, signal membawa `code = 1` dan nama dari `strsignal` (lib.rs:170-215); `process_id`, `clone_killer`, `take_writer`, `try_clone_reader` ada; `setsid` + `TIOCSCTTY` dilakukan saat spawn (unix.rs:257-271).
- Tauri 2.12.6 di Cargo.lock; `withGlobalTauri: true`, jadi `TAURI.event.listen` tersedia; `core:default` sudah di capabilities.
- Cargo.toml belum memuat `portable-pty` (satu dependency baru, sesuai klaim).
- 8 tema ada (`THEMES` app.js:39; blok `:root` + 7 `[data-theme]` di tokens.css); `[data-pv="<tema>"]` dipakai untuk pratinjau tema, tidak bentrok dengan nilai `terminal-*`.
- Handler `.ptab` (app.js:955) menyetel `hidden` lewat `data-pv` dan memanggil `apply()`; `closePalette()` memanggil `Engine.focus()` (app.js:1312-1320); handler keydown utama memakai `e.key === '`'` (app.js:1599) dan perlu diubah ke `e.code`; listener zoom capture di app.js:1675 menggunakan `stopImmediatePropagation`, sehingga zoom bekerja bahkan saat xterm fokus.
- Engine keydown terpasang pada textarea editor sendiri (engine.js), tidak ada listener global `document` keydown; `#term-new` belum ada dan tombol `+` ada di index.html:531.
- `--bg-editor`, `--selection`, `--scrollbar`, `--font-mono` ada di tokens.css.
- Docs: `README.md` dan `TASKS.md` ada; `.kiro/steering/*` ada.

## Unverified/Wrong Assumptions
- Builtin `kill`/`pkill` pada `sh -c` bekerja dengan `--` dan `-PID` di dash/macOS; belum diuji (temuan 5).
- Predikat `should_wake` tanpa busy-loop untuk `eof`/`exit_seen` (salah; temuan 1).
- "Tidak pernah ada sinyal ke pid yang sudah dipanen" (salah dalam kasus grup kosong; temuan 6).
- "Dibatasi 8 sesi" untuk thread reader (salah setelah `term_kill`; temuan 7).
- `TermPanel?.x()` aman bila global tidak ada (salah; temuan 3).
- `navigator.clipboard.readText` di WebKitGTK/WKWebView: belum terverifikasi, tetapi fallback dan verifikasi GUI sudah ada.
- Perilaku renderer DOM xterm terhadap `setZoom` dan `fontSize` pecahan (13.5): belum terverifikasi, ditutup oleh `remeasure()` dan V3.
- Kontras 8 tema × 16 warna: diserahkan ke skrip yang belum ada; nilai awal tidak dihitung ulang dalam review ini.
