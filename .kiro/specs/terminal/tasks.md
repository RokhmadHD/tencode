# Tasks: Terminal terintegrasi

> **Status 2026-11-22 (rekonsiliasi):** A–D dan V1–V2 selesai; checkbox dicentang dari bukti kode
> (`web/terminal.js`, `src-tauri/src/term_util.rs`, `web/vendor/xterm/`) + uji otomatis
> (`cargo test --lib` 31 lulus, `node tools/termtest.js` 8 grup, e2e stub 36 cek).
> **Sisa: V3 (GUI nyata)** — dipindah ke `.kiro/specs/v1-release/tasks.md` (V1–V3 di sana).

Rujukan: `design.md` di folder ini. Jangan commit. Command Tauri tanpa `pub`. Warna hanya di `tokens.css`.

## A. Vendor xterm
- [x] A1. Unduh tarball npm `@xterm/xterm` 5.5.x dan `@xterm/addon-fit` 0.10.x (versi stabil terbaru 5.x saat itu) ke `/tmp` (`curl` ke `registry.npmjs.org`, `tar xzf`). Tanpa `package.json`/`node_modules` di repo.
- [x] A2. Salin ke `web/vendor/xterm/`: `xterm.js` (`lib/xterm.js`), `xterm.css` (`css/xterm.css`), `addon-fit.js` (`lib/addon-fit.js`), `LICENSE` (MIT dari paket xterm; addon-fit juga MIT dengan hak cipta yang sama, cek isi `LICENSE` tarball addon dan gabungkan bila berbeda). Tanpa `.map`. Pastikan global `Terminal` dan `FitAddon.FitAddon` ada.
- [x] A3. `web/vendor/README.md`: nama paket, versi persis, URL tarball, tanggal unduh, lisensi, cara memperbarui (manual), lisensi xterm dan addon-fit (keduanya MIT), catatan "tidak ada web-links addon karena tidak ada plugin opener".

## B. Backend Rust (`src-tauri/`)
- [x] B1. `Cargo.toml`: `portable-pty = "0.9"` saja. `cargo check`, perhatikan RAM.
- [x] B2. `src/term_util.rs` (`mod term_util;` di `lib.rs`): `take_utf8`, `resolve_shell`, `resolve_cwd`, `can_reserve`, `should_wake`, `flush_delay`, `clamp_size`, `is_leaky_env` + uji unit (daftar di design, termasuk `should_wake` untuk ekor UTF-8 tak lengkap: `buf=[0xC3], held=1, eof=false` => false). Jalankan `cargo test --lib`.
- [x] B3. `lib.rs`: `TermState`, `TermInner`, `Session`, `Shared`, `Pending` (dengan `exit: Option<ExitInfo>`), `ExitInfo`, helper `lock_ok`, konstanta (`MAX_SESSIONS=8`, `PENDING_CAP=256KiB`, `WINDOW=512KiB`, `EMIT_MAX=32KiB`, `EMIT_EVERY=8ms`), `use tauri::Emitter`, `.manage(TermState::default())`.
- [x] B4. Empat thread per sesi. Reader (backpressure `PENDING_CAP`, `closed` membuang data). Wait (satu-satunya pemilik `Child`; `child.wait()` lalu isi `Pending.exit` + `notify_all`; tanpa polling `try_wait`). Emitter (predikat `should_wake` dengan `held`, batch `flush_delay`, window ack, tenggat EOF 200 ms setelah `exit` terisi, tenggat 2 s menunggu `exit` setelah EOF, set `closed`, hapus sesi, emit `term://exit` `{id, code, signal}`). Writer (`sync_channel(64)`).
- [x] B5. Helper `signal_session(pid, Sig)` (unix: `/bin/sh -c "kill -s SIG -- -PID; pkill -SIG -s PID"` via `spawn`, dipanen thread `term-N-sig`; non-unix: `killer.kill()` di thread terpisah). Command `term_spawn` (reservasi, cwd, shell, env, argumen per OS, `spawn_blocking`, `drop(slave)`, 4 thread), `term_write`, `term_resize`, `term_kill` (hapus dari map, `closed`, HUP non-blocking, thread `term-N-reap` eskalasi KILL setelah 500 ms bila `exit` None), `term_ack` (`saturating_sub` lalu `notify_all`), `term_kill_all`. Semua `async`, tanpa `pub`, tanpa `unwrap`/`expect`/`panic` di jalur command. Daftarkan di `generate_handler!`.
- [x] B6. `kill_all` (HUP ke semua sesi dulu, satu tenggat global 300 ms untuk `exit` via condvar, KILL sweep untuk yang tersisa, tunggu maks 100 ms; tanpa `killer.kill()` sinkron per sesi) + ubah `run()` ke `.build(...).run(|app, event| ...)` dengan `RunEvent::Exit`; tambahkan `.on_window_event` untuk `Destroyed`/`CloseRequested` window `main`.
- [x] B7. Uji integrasi PTY unix di `lib.rs` (`#[cfg(all(test, unix))]`): (a) spawn `/bin/sh -c 'printf "h\303\251llo"; exit 3'` (escape OKTAL, bukan `\x`, karena dash tidak mendukung `\x`), baca dan `wait` di thread, hasil lewat `mpsc`, tunggu `recv_timeout(5 s)` (timeout = gagal, bukan hang); cek `take_utf8` = `héllo` dan kode 3. (b) `sh -c 'sleep 30 & exit 0'`: `wait` kembali < 2 s walau slave masih dipegang `sleep`. Lewati bila `/bin/sh` tidak ada; bersihkan `sleep` (kill grup) di akhir uji.
- [x] B8. `cargo check` dan `cargo test --lib` bersih (tanpa warning baru). Cek `capabilities/default.json`: tambah `core:event:allow-listen`/`allow-unlisten` hanya bila `listen` ditolak saat uji GUI (C-tahap verifikasi). `tauri.conf.json` tidak berubah.

## C. Frontend (`web/`)
- [x] C1. `tokens.css`: 16 variabel `--term-*` di semua 8 blok tema (tabel di design). Jalankan skrip kontras (V1) dan sesuaikan.
- [x] C2. `index.html`: `<link>` xterm.css; `<script>` berurutan `vendor/xterm/xterm.js`, `vendor/xterm/addon-fit.js`, `engine.js`, `terminal.js`, `app.js`; markup `.tterm` (`.tbar`, `.tstack`, `.tempty`) dengan `data-pv="terminal-real" hidden`; `id="term-new"` pada `.ptool`; `.pterm` mock tetap.
- [x] C3. `components.css`: gaya `.tterm`, `.tbar`, `.tsess` (+ `x`), `.tstack`, `.tpane`, `.tempty`, `.tterm[hidden]`, `.panel-body.term-active`, override `.xterm` (padding, scrollbar). Hanya `var(--...)`.
- [x] C4. `terminal.js`: IIFE `TermPanel` sesuai design: `init({invoke, listen, getRoot, getFontSize, notice, openPanel})` (listen, kill_all, ganti markup mock->real termasuk `pterm.hidden = true` dan `tterm.hidden` sesuai `panelTab`, ready), `newTerminal` serial (`chain` + `pendingCreate`, `await ready`), `setVisible` idempoten (`wasVisible`; `visible = panelOpen && panelTab==="terminal" && screen==="editor" && !zen`; spawn pertama menunggu pane > 0, maks 10 rAF, lalu 80x24; blur + `Engine.focus()` saat disembunyikan dari fokus terminal), buat/aktifkan/tutup sesi (`closedIds`), `labelIndex`, `early[id] = {chunks, exit}` + replay, ack langsung untuk id tertutup, pipeline output rAF + ack, antrean input serial, resize (RO + rAF, debounce 50 ms), tema, font, `remeasure`, exit flow, empty state, notice batas 8, error spawn.
- [x] C5. Key handling di `terminal.js`: `passThrough(e)` (Ctrl+` via `e.code === "Backquote"`), `attachCustomKeyEventHandler` sesuai design: cek `e.type`, `return false` untuk passthrough di semua tipe event, aksi salin/tempel hanya pada keydown lalu `preventDefault` + `return false`, `isOwnAction` untuk keypress/keyup, Ctrl+Shift+V tanpa `preventDefault` bila `navigator.clipboard.readText` tidak ada, Shift+Insert, sesi exited; `owns(e)`, `hasFocus()`, `remeasure()`.
- [x] C6. `app.js` wiring (poin 1 sampai 11 di design): `TermPanel.init` di BARIS PERTAMA `bootTauri()` (sebelum cek `wsRoot`) dengan opsi `getRoot/getFontSize/notice/openPanel`, `apply()` → `setVisible`, `setTheme` → `applyTheme`, `setFontSize` → `setFontSize`, `applyZoom` → `remeasure` + `fit`, `paletteReturn` (simpan saat palette dibuka dari terminal, pulihkan di `closePalette`), Ctrl+` via `e.code`, dua gerbang keydown, `KB.newTerm` + Ctrl+Shift+Backquote, entri palette (New/Kill/Clear/Focus; ganti entri lama), item View gear menu, tombol `#term-new`.
- [x] C7. Fallback browser: tanpa `__TAURI__` tidak ada panggilan ke `TermPanel.init`; mock `.pterm` dan `clearTerm` lama tetap; periksa tidak ada galat konsol.
- [x] C8. `node --check web/engine.js web/app.js web/terminal.js`.

## D. Dokumentasi
- [x] D1. `README.md`: fitur terminal, shortcut (Ctrl+`, Ctrl+Shift+`, passthrough, salin/tempel), catatan vendor xterm dan lisensinya.
- [x] D2. `TASKS.md`: bagian "Fase 6 - Terminal" (sub-tugas di atas, hasil verifikasi, sisa/risiko; centang hanya yang benar-benar diuji).
- [x] D3. `.kiro/steering/project.md`: sebutkan `web/vendor/` (hanya file vendor, tanpa npm) dan `portable-pty`, `web/terminal.js`, `src-tauri/src/term_util.rs`; `.kiro/steering/gotchas.md`: pelajaran PTY (slave harus di-drop agar EOF; reader EIO = exit), event + carry UTF-8, window ack, urutan input serial, passthrough tombol dan gerbang `owns`, `data-pv` mock vs real, font load sebelum `open`, fit pada pane `display:none` dilewati, CSP + `<style>` xterm.

## Verifikasi

### V1. Otomatis (wajib lulus sebelum selesai)
- [x] `cd src-tauri && cargo check` bersih; `cargo test --lib` lulus semua (termasuk uji lama file ops).
- [x] `node --check web/engine.js web/app.js web/terminal.js`.
- [x] Uji Node `/tmp/termtest.js` (di luar repo): `labelIndex` (hole filling, label berbeda per shell), `passThrough` (setiap baris tabel positif; Ctrl+C/D/R/L/W/K/B/P negatif), `buildTheme` (stub), antrean tulis (digabung ≤ 64 KiB, ack hanya setelah callback, ack ≥ 32 KiB/antrean kosong), `early` buffer termasuk `exit` sebelum registrasi dan id di `closedIds` (data di-ack, exit diabaikan), input serial, `passThrough` untuk event bertipe `keypress`/`keyup`, `newTerminal` ganda (batas 8 dengan `pendingCreate`), `setVisible` idempoten (kondisi screen/zen). Semua lulus.
- [x] Skrip kontras `/tmp/contrast.js`: parse `tokens.css`, 8 tema × 16 warna, semua ≥ 4.5 kecuali pengecualian `--term-black` di tema gelap. Laporkan tabel hasil.
- [x] Pemeriksaan statis: `grep` tidak ada warna hex di `components.css`/`terminal.js` baru; tidak ada `pub` di command; tidak ada `unwrap(`/`expect(` di jalur command terminal.

### V2. Browser mock (stub, tanpa Tauri)
- [x] Buka `web/index.html` lewat server statis; tidak ada galat konsol; Ctrl+` membuka panel dengan mock lama; Clear Terminal bekerja seperti dulu; `.tterm` tidak terlihat.
- [x] Dengan stub `__TAURI__` (invoke/listen palsu): terminal dibuat, event palsu `term://data` muncul di xterm, `term_ack` dipanggil, exit menampilkan `[Process exited with code N]` dan tab menutup dengan tombol.

### V3. GUI nyata (`cargo tauri dev`, folder uji `~/Desktop/projects/test`)
- [ ] Ctrl+` pertama: panel terbuka, shell pertama berjalan di root workspace, label `zsh 1` (atau shell `$SHELL`), fokus di terminal. Ketik perintah, tab completion, panah riwayat, warna `ls --color`.
- [ ] `+` dan Ctrl+Shift+`: tab kedua `zsh 2`; ganti tab; tutup tab tengah; label terisi kembali (`zsh 2` dipakai ulang). Tab ke-9 ditolak dengan notice.
- [ ] Tutup semua tab: empty state "New Terminal", panel tetap bisa dipakai; buka panel lagi tidak spawn otomatis.
- [ ] `exit` di shell: baris `[Process exited with code 0]` + "press any key"; tombol menutup tab. `exit 7` menampilkan 7.
- [ ] Passthrough: di terminal Ctrl+C membatalkan `sleep 100`; Ctrl+D di prompt kosong keluar; Ctrl+R pencarian riwayat; Ctrl+L bersihkan layar; Ctrl+W hapus kata (tab editor tidak tertutup); Ctrl+K kill-line (palette tidak terbuka); Ctrl+B mundur satu karakter (sidebar tidak berubah). Ctrl+` tutup panel dan fokus kembali ke editor; Ctrl+Shift+P membuka palette; Alt+4 zen; Ctrl+= zoom bekerja dan terminal refit.
- [ ] Salin/tempel: pilih teks + Ctrl+Shift+C lalu tempel dengan Ctrl+Shift+V (atau Shift+Insert bila clipboard ditolak, catat hasil); Ctrl+C dengan seleksi menyalin tanpa SIGINT; tempel multi-baris di zsh memakai bracketed paste (tidak langsung dieksekusi).
- [ ] Editor tidak menerima ketikan saat terminal fokus (ketik, cek buffer editor tidak berubah).
- [ ] Beban: `yes | head -n 200000`, `cat <berkas 5 MB>`, `seq 1 500000`: UI tetap responsif (panel bisa di-drag, tab bisa diganti), selesai tanpa hang; Ctrl+C menghentikan `yes` dengan cepat.
- [ ] UTF-8: `printf 'héllo 日本語 🙂\n'`; `head -c 3000000 /dev/zero | tr '\0' 'é'` tidak menghasilkan U+FFFD.
- [ ] Resize: jalankan `htop`/`vim` lalu seret resizer panel, ubah ukuran window, toggle sidebar, zoom 70–200%; layar program ter-redraw benar, `stty size` cocok dengan tampilan, tidak ada baris korup.
- [ ] Tema: pindah ke semua 8 tema lewat menu/palette; warna latar/teks/kursor/seleksi dan `ls --color`, `printf` ANSI 16 warna terbaca di tiap tema; terminal terbuka ikut berganti tanpa restart. Font: Ctrl+wheel di editor, menu +/−, reset: ukuran terminal ikut.
- [ ] Siklus hidup: dengan 3 shell terbuka (satu menjalankan `sleep 1000 &` biasa, bukan `nohup`/`disown`), tutup window; selesai ≤ ~400 ms terlepas jumlah sesi (ukur); `pgrep -af 'zsh|sleep 1000'` tidak menyisakan proses milik sesi itu. `nohup sleep 1000 &` dan `disown` dinyatakan di luar jaminan (catat hasilnya, bukan kegagalan). Ulang dengan `kill -9` pada proses app: shell ikut mati (SIGHUP kernel). Reload webview (dev): tidak ada shell yatim. Shell dengan `nohup sleep 100 &; exit`: tab menampilkan notice exit ≤ ~1 s.
- [ ] Exit cepat: ubah sementara `$SHELL` ke skrip yang langsung `exit 5` (atau `.zshrc` dengan `exit`): tab tidak tertinggal hidup, menampilkan `[Process exited with code 5]`. `kill -9` pada shell dari luar: `[Process exited: Killed]`.
- [ ] Layar/zen: Alt+4 (zen) atau layar settings saat panel terbuka: fokus tidak tertinggal di xterm tersembunyi; kembali ke editor memulihkan fokus editor; spawn lazy pertama saat dimulai dari layar non-editor menunggu hingga terlihat. Dua klik cepat pada `+` menghasilkan dua tab berlabel berbeda, tanpa pane yatim. Ctrl+Shift+P lalu Escape dari terminal mengembalikan fokus ke terminal. Start pertama di Tauri: mock lama TIDAK terlihat. Open Folder dari welcome lalu Ctrl+` bekerja (init tidak bergantung `bootTauri` workspace).
- [ ] Capabilities: tidak ada galat izin di konsol; bila ada, tambahkan izin event seperlunya dan catat.
- [ ] Kecepatan: jeda ketikan → echo terasa instan (leading edge); `top` berjalan lancar.

Laporkan hasil V1 (angka uji, jumlah cek), dan tandai jelas pemeriksaan V3 yang tidak bisa dijalankan di lingkungan tanpa GUI sebagai "belum diverifikasi" di TASKS.md, jangan dicentang.
