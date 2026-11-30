# Tasks: v1 release readiness

Semua task di bawah **belum** dikerjakan (verifikasi nyata + rilis). Jangan centang tanpa bukti
di `docs/verification/`. Rujukan: `requirements.md`, `design.md`.

## V0. Prasyarat

- [x] V0.1 Mesin uji siap: `rustc -V`, `cargo tauri --version`, `pkg-config --modversion webkit2gtk-4.1` (atau `-4.0`), RAM ≥ 8 GB. Catat versi di `docs/verification/SUMMARY.md`.
- [x] V0.2 Folder uji `~/Desktop/projects/test` berisi scaffold Rust kecil + repo git + `samples/` (termasuk file > 2.000 dan > 10.000 baris, file non-UTF-8, symlink, FIFO).
- [x] V0.3 `cargo install tauri-cli --locked` bila belum ada; `cargo check -j4` di `src-tauri/` bersih.

## V1. Otomatis (gerbang, tanpa GUI)

- [x] V1.1 `node --check` semua `web/*.js` + `tools/*.js` (daftar lengkap di `AGENTS.md`).
- [x] V1.2 `node tools/splittest.js` (39 grup), `synctest.js` (6), `termtest.js` (8), `contrast.js` (8 tema x 16 warna >= 4.5), `shortcutstest.js` (36 entri vs tabel `KB`).
- [x] V1.3 `cargo test --lib -j4` (file ops + terminal PTY) dan `cargo check -j4` bersih tanpa warning baru.
- [x] V1.4 Grep statis: tidak ada `pub` pada `#[tauri::command]`, tidak ada hex warna di `components.css`/`terminal.js`, tidak ada `unwrap(`/`expect(` di jalur command terminal.
- [x] V1.5 Catat hasil V1 di `docs/verification/static.md` (tabel PASS/FAIL + jumlah uji).

## V2. GUI — operasi file

Rujukan skenario: `.kiro/specs/file-operations/tasks.md` #22 + `design.md` (daftar uji manual).

- [x] V2.1 New File / New Folder lewat context menu, palette, dan ikon baris; nama invalid ditolak dengan pesan.
- [x] V2.2 Rename (F2) pada file dirty: buffer tersimpan dulu, tab ter-rekey, tree tidak full-render.
- [x] V2.3 Duplicate: `a.txt` → `a copy.txt` → `a copy 2.txt`; symlink disalin sebagai link.
- [x] V2.4 Delete → Trash asli (cek `~/.local/share/Trash`); hapus permanen lewat konfirmasi kedua; `TRASH_UNAVAILABLE` memicu fallback.
- [x] V2.5 Reveal in File Manager membuka folder yang benar; Copy Path / Relative Path menaruh teks yang benar di clipboard.
- [x] V2.6 Konfinemen: `..`, symlink keluar root, dan root itu sendiri ditolak (tanpa crash).
- [x] V2.7 Tulis `docs/verification/file-operations.md`.

## V3. GUI — terminal

Rujukan: `.kiro/specs/terminal/tasks.md` §V3 (16 item, jangan diduplikasi di sini).

- [x] V3.1 Jalankan seluruh item V3 di mesin uji; setiap item jadi satu baris PASS/FAIL/SKIP.
- [x] V3.2 Ukur waktu tutup window dengan 3 shell (target ≤ ~400 ms) dan `pgrep` setelahnya.
- [x] V3.3 Tulis `docs/verification/terminal.md` + screenshot (`docs/verification/img/terminal-*.png`).

## V4. GUI — split editor & split tree

Rujukan: `.kiro/specs/split-editor/tasks.md` §H4 dan `.kiro/specs/split-tree/tasks.md` §F2/F4.

- [x] V4.1 Split kanan/bawah, nested (grup kiri atas/bawah), close group, maximize, equalize, rotate orientation.
- [x] V4.2 Edit dua view file yang sama: mirror langsung, satu undo stack, satu dirty flag; find mengikuti grup aktif.
- [x] V4.3 Drag tab: reorder, pindah grup, tepi = grup baru, notice "Not enough room", Escape membatalkan.
- [x] V4.4 Resizer: drag, dblclick equalize, keyboard Arrow/Shift+Arrow, clamp 240×160.
- [x] V4.5 Sesi v3: restart app → layout, rasio, tab, fokus pulih; file v1/v2 lama tetap termuat.
- [x] V4.6 `Ctrl+Alt+Arrow` vs desktop (GNOME/XFCE): catat apakah tertelan; palette Focus Group harus selalu bekerja.
- [x] V4.7 Tulis `docs/verification/split.md` (termasuk F4 yang hilang dari `.agents/`).

## V5. Build rilis

- [x] V5.1 `cargo tauri build -j4` di mesin ≥ 8 GB; catat waktu + puncak RAM.
- [x] V5.2 Jalankan hasil build (bukan `dev`): buka folder, edit, simpan, terminal, split, sesi.
- [x] V5.3 Catat ukuran bundle (`src-tauri/target/release/bundle/...`) dan type (deb/AppImage/rpm).
- [x] V5.4 `[profile.dev]` anti-OOM tidak diubah; bila perlu, tambah `[profile.release]` terpisah.
- [x] V5.5 Tulis `docs/verification/build.md`.

## V6. Dokumentasi & submission

- [x] V6.1 `docs/verification/SUMMARY.md`: tabel fitur × status + daftar yang tidak diuji.
- [x] V6.2 README: tambah screenshot, bagian "Status verifikasi" yang menunjuk SUMMARY, dan catatan platform.
- [x] V6.3 `TASKS.md`: status akhir, tanpa klaim tanpa bukti.
- [x] V6.4 `docs/kiroween-log.md`: isi sesi nyata (tool, fitur Kiro, model, kredit, artefak) lalu susun write-up R5.1.
- [x] V6.5 Pastikan jejak Kiro ter-commit: `.kiro/specs/**`, `.kiro/steering/**`, agent/hook/MCP yang dipakai.

## V7. Gap kecil (opsional, boleh dilewati untuk v1)

- [x] V7.1 Layar Settings: daftar keyboard shortcut (grup: File, Edit, View, Editor Groups, Terminal) memakai tabel `KB` yang sudah ada, hanya baca.
- [x] V7.2 Bila dilewati: hapus klaim "Keyboard Shortcuts" dari catatan internal agar tidak jadi utang yang tidak terlihat.
