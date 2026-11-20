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

- Split editor: model tab/grup ada di `groups.js` (diubah lewat `Split`), BUKAN di DOM. `state.activeTab` turunan dari `Split.activeId()` (di-set di `onChange`). Tidak ada lagi `$$('.tab')` sebagai model.
- Layout = pohon split (`groups.js`): leaf = grup, branch = `{dir, children, ratios}`, arah bergantian (split searah diratakan, branch satu anak runtuh via `normalize`). `m.groups` TURUNAN (DFS): ubah pohon lalu `reindex(m)`; jangan push ke `m.groups`. Maks 4 grup; tiap leaf min 240x160 px (split butuh 484 px lebar / 324 px tinggi; panel terminal terbuka di 900x560 menyembunyikan top/bottom). `splitTabAt` menyisipkan leaf baru SEBELUM sumber runtuh. Toggle Layout Orientation = `flipOrientation` (putar branch induk grup aktif). Split Down hanya lewat palette; `Ctrl+Shift+\` = Move Tab to Next Group.
- DOM pohon: `#groups` berisi SATU elemen node (+ `.drop-ind`; `applyPlan` hanya mengelola node). Elemen grup dipindah (`insertBefore`), tidak dibuat ulang; pemindahan membuang scroll dan fokus textarea, jadi `syncDom` memakai `Engine.snapshotScroll` + `beginReparent` (token, scroll event diabaikan) + `restoreScroll(snap)` sinkron dan di rAF. Pemindahan saat `#groups` tersembunyi menandai `restoreOnShow` (offset scroll hilang). `--mw/--mh` per branch dan reset min di maximize/Zen (`.has-max`, `.fpath`).
- `Ctrl+Alt+Arrow` = fokus grup tetangga (engine return awal tanpa preventDefault; AltGr dikecualikan); bisa ditelan desktop (GNOME/XFCE), palette selalu bisa. Rust `SessionData.tree` wajib, kalau tidak hilang saat save.
- State tampilan (sel, goalCol, scroll) per (view, buffer) di `buf.vs`; buffer hanya isi/undo/dirty/token. `buf.shown` = jumlah view yang menampilkannya; `shadow/sigs` hanya ada bila `shown > 1` (jalur satu grup tidak berubah). Kunci koalesensi undo diawali id view.
- `Engine.open` TIDAK menimpa buffer yang sedang tampil dan TIDAK menampilkan buffer; pemanggil wajib `Split.openTab/activate`. Umur buffer = jumlah tab pemegang (`Split.closeTab` -> `Engine.release` bila holders 0).
- Rekey/rename: `Engine.rekey` sekali per id, lalu `Split.rekey` (semua grup). Hapus: `Engine.closeUnder` lalu `Split.closeUnder`.
- View dibuat lazy oleh `Split.ensureViews()` (akhir `apply()`, hanya bila `#groups` terlihat); selama `hasView=false` operasi hanya mengubah model. Offset scroll hilang di `display:none`: engine mengingatnya per view dan `restoreScroll()` dipanggil saat tampil lagi.
- `.collapsed` (Maximize/Zen) memakai ukuran 0 + `visibility:hidden`, bukan `display:none` (scroll tetap). Fokus textarea ditunda satu frame (`focusEditor`).
- Widget find satu elemen, dipindah ke `.ed-body` grup aktif; dipindah ke `#app` sebelum view dihancurkan. Query/opsi dibagi; hanya `F.view` yang menggambar highlight.
- `Ctrl+\` milik shell (SIGQUIT), jadi tidak di-passthrough dari terminal; hanya `Ctrl+1` dan `F6`. Layout papan ketik yang butuh AltGr untuk `\`: pakai palette. Ctrl+Shift+Z di editor tetap redo.
- Split menduplikasi tab aktif ke grup baru yang disisipkan tepat setelah grup sumber; drag tab memakai pointer events (bukan HTML5 DnD) dan menghitung target dari geometri (`dropTarget`), bukan `elementFromPoint`.
- Sesi v2: `fromSession` tidak pernah melempar (field buruk -> default); Rust menyimpan field grup sebagai `Value`.

- Tab strip: `*{scrollbar-width:thin}` di layout.css mematikan styling `::-webkit-scrollbar`; `.tabbar` harus set `scrollbar-width:auto; scrollbar-color:auto`. Scrollbar 3px selalu dicadangkan (`.tabbar:not(.ovf){padding-bottom:3px}`) agar tinggi tab tidak berubah. Playwright headless menyembunyikan scrollbar kecuali `ignoreDefaultArgs:['--hide-scrollbars']`. Tab aktif di-reveal hanya saat aktif/jumlah/ukuran berubah (`revealRec`), bukan tiap render.
- Drop zone: tiap leaf menawarkan semua tepi yang muat (`G.dropEdges` per-leaf `leafW/leafH`), tanpa pembatasan sumbu; tepi yang ditolak (kapasitas/maks 4) melapor notice saat drop (`denied`). `dropTarget` memakai `bodies[i].edges/denied` dari `dropContext`.

- Autocomplete: indeks kata per buffer dibangun dari diff isi (`Complete.sync` saat query), bukan hook edit; `sync` no-op bila `idx.skip` (> 10.000 baris), jendela perubahan > 400 baris dipindah ke pemindai chunk. Baris di/atas `idx.scan` dipindai langsung, sisanya `undefined` sampai `step()`.
- Popup: kerja dijadwalkan rAF + setTimeout 0 setelah karakter digambar; `acKey` jalan SEBELUM `findKey` (Escape menutup popup dulu, find di Escape kedua; Zen tidak punya handler Escape). Sesi snippet yang tak terlihat tetap menelan satu Escape.
- Sesi snippet: `snipSync` di `afterEdit` hanya bila `SNIP.view===view && SNIP.buf===buf && SNIP.rev+1===buf.rev`; selain itu sesi berakhir. Kolom edit dari `caret.x` + delta panjang baris, bukan diff teks. Accept kata biasa di dalam sesi mempertahankan sesi (mirror ikut); accept snippet mengakhiri sesi lama. Undo/redo/paste/cut mengakhiri sesi.
- Popup menutup saat scroll yang menyembunyikan caret, ResizeObserver pada surface, window resize, relayout, reparent, ganti view/buffer, blur (cek `document.activeElement` saat dijalankan). Palette "Trigger Suggestions" memanggil `focus()` dulu lalu menjadwalkan.
- `clsAt` memakai token (`tk-com`/`tk-str`) hanya bila total panjang token = panjang baris; fence markdown = `tk-str` (tanpa popup otomatis). Snippet menang atas keyword bila snippet aktif (`fn`, `if`...). Zoom mode mock (`html.style.zoom`) bisa menggeser popup fixed: best effort.
- `insertText` memecah teks multi-baris menjadi baris (dulu menaruh \n di satu baris).
