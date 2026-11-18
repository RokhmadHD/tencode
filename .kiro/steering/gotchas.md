# Gotchas engine dan Tauri

- Font mono fallback membulatkan advance ke px; setelah font asli dimuat, posisi caret mengikuti `Engine.relayout()` (otomatis via `fonts.ready`).
- Input editor lewat `keydown` di textarea tersembunyi. Semua aksi edit dipanggil dari handler itu dengan `preventDefault`.
- `PAIRS` hanya `() [] {}`; kutip lewat `QUOTES` (`" ' \``). Kutip `'`/`` ` `` tidak auto-pair di sebelah huruf/angka dan setelah `&`/`<` di Rust (lifetime).
- Backspace di antara pasangan kosong menghapus kiri + kanan kursor.
- Ctrl+Shift+Z: redo menang saat editor fokus; zen mode lewat palette / Alt+4 / klik di luar editor.
- File > 2.000 baris: indent guide mati + notice; > 10.000 baris: read-only.
- Sesi disimpan di `<root>/.tencode/session.json` (tab = path berurut, activeTab = index numerik).
- Pengujian lewat automation: `locator.type()` tidak mengirim keydown; pakai `press()` per tombol.
- Sandbox ZCode menulis ulang argv[0] sehingga proxy rustup gagal; tidak berlaku di mesin sendiri.
- Hook shell mem-blokir heredoc inline (`python3 <<`) dan beberapa perintah (mis. `free`).
- Tree: "sudah dimuat" = `treeCache.has(path)`, bukan kelas `.open`. Update satu cabang lewat `reloadBranch(path)`; jangan `renderTree()` setelah op file. Setelah rebuild panggil `restoreTreeMarks()` (`.active`/`.sel`).
- Op file: path baru dihitung frontend dari path versi tree; backend memakai path kanonik dan menolak di luar root. `closeTabForce` tidak pernah pindah ke welcome.
- Rename: `Engine.saveMany(path)` harus selesai sebelum `rename_entry`; re-key tab sinkron (tanpa `await`) setelah rename.
- Root workspace disimpan di backend (`WorkspaceRoot`, path kanonik) lewat `set_root`/`open_folder`; `bootTauri` harus `await set_root` sebelum `list_dir`. Path tab sesi dipetakan per komponen bila root kanonik berbeda dari yang tersimpan.
- Konfinemen: `resolve_entry` hanya meng-canonicalize parent (item tidak diikuti, symlink diperlakukan sebagai link); root dan symlink ke root ditolak untuk rename/delete. Nama existing aneh (`a\b`, ` x`) tetap boleh; `validate_name` hanya untuk nama ketikan user.
- Tanpa overwrite: create pakai `create_new`, rename cek `dest` dulu (kecuali file sama dev/ino dan beda kapital saja; hard link ditolak). Race kecil check-lalu-rename diterima.
- `Engine.saveAll/saveBuf/saveMany` mengembalikan promise; gagal simpan = rename batal. Tab ter-rename berakhir bersih, bukan dirty.
- `Engine.closeUnder` memakai prefix per komponen (`/a/foo` ≠ `/a/foobar`); `closeTabForce` tidak pernah ke welcome (tab terakhir = `.no-buffer`).
- Semua op file lewat `runFileOp` (serial, `fileOpBusy`). Update tree hanya `reloadBranch` dengan token `treeGen` anti stale; cabang terbuka dipulihkan dari snapshot, lalu `restoreTreeMarks()`.
- Delete: Trash lewat crate `trash` (5.4.0). Error `TRASH_UNAVAILABLE:` memicu konfirmasi kedua untuk hapus permanen; hapus permanen symlink hanya menghapus link.
- Duplicate: `x copy`, `x copy 2`, `archive.tar copy.gz`; symlink disalin sebagai link, FIFO/socket dilewati, salinan parsial dibersihkan.
- F2/Delete hanya aktif saat view Explorer (id `explorer`) terbuka dan tidak ada input/overlay fokus. Context menu ditutup Escape/klik luar tanpa memindah fokus.

- Perintah baris (engine `LINE_CMDS`, `Engine.run(nama)` dari palette): Ctrl+/ komentar (`COMMENTS` per bahasa: rust `//`, toml `#`, markdown `<!-- -->`; json/plain no-op), Shift+Alt+↑/↓ duplikat, Alt+↑/↓ pindah, Ctrl+Shift+K hapus baris, Ctrl+Enter / Ctrl+Shift+Enter sisip baris bawah/atas, Ctrl+L pilih baris. Seleksi multi-baris yang berakhir di kolom 0 tidak menyertakan baris terakhir. Semua satu langkah undo; guard readOnly di keydown memblokir semuanya kecuali Ctrl+L. Cabang ini harus ada SEBELUM cabang ArrowUp/Down dan Enter di handler keydown. Smart Home sudah ada (`moveHome`).

- Terminal: PTY slave HARUS di-drop setelah spawn (kalau tidak EOF tak pernah muncul). Reader mendapat EIO/0 saat EOF; proses latar yang memegang tty membuat reader tertahan (dihitung `READERS`, batas total 16). Exit dilaporkan thread wait (satu-satunya pemanen) + tenggat EOF 200 ms.
- Terminal transport: event `term://data` berisi string UTF-8; `take_utf8` menahan ekor multibyte tak lengkap (jangan emit byte mentah). Flow control: frontend meng-ack (`term_ack`) SETELAH callback `term.write`; window 512 KiB di backend; tanpa drop. Id tertutup/belum terdaftar tetap di-ack (`closedIds`/`early`), kalau tidak shell macet.
- Terminal input: satu `term_write` in flight per sesi (command async tidak dijamin berurutan); "Terminal input busy" = coba lagi 25 ms.
- Terminal kill: sinyal lewat `libc::kill(-pid)` + sapuan session dari `/proc` (Linux); HUP lalu KILL setelah 500 ms (`kill_all_core` 300+100 ms). Dipanggil di `WindowEvent::Destroyed` dan `RunEvent::Exit`, BUKAN di `CloseRequested` (frontend bisa membatalkan close). `term_kill_all` saat boot frontend mencegah shell yatim setelah reload.
- Terminal keyboard: gerbang `TermPanel.owns(e) && !passThrough(e)` di dua listener keydown window app.js; daftar passthrough satu sumber (`passThrough` memakai `zoomDir` app.js). Ctrl+\` dicek lewat `e.code === 'Backquote'`. Jangan `preventDefault` di gerbang (xterm butuh tombolnya).
- Terminal DOM: `.tterm` butuh `position: relative` (empty state `.tempty` absolute menutupi tombol panel kalau tidak). Mock `.pterm` dan `.tterm` dibedakan lewat `data-pv`; `init` mengganti ke `terminal-mock`/`terminal`. Jangan `fit()` pada pane `display:none` (ukuran 0). Font JetBrains Mono dimuat sebelum `term.open`; `remeasure()` setelah zoom/fonts.ready.
- xterm menyisipkan elemen `<style>`; kalau CSP diketatkan nanti perlu `style-src 'unsafe-inline'`. `term.onBinary` tidak dipakai (backend menerima String UTF-8). Windows (ConPTY, powershell) belum teruji.
