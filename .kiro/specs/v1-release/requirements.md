# Requirements: v1 release readiness

Spec ini bukan fitur baru. Isinya **sisa kerja nyata** setelah 4 spec fitur selesai:
verifikasi GUI nyata, build rilis, bukti yang tersimpan, dan kesiapan submission.
Semua task fitur lain yang masih terbuka dipindah ke sini supaya tidak tersebar.

## R1 — Verifikasi GUI nyata (Tauri, bukan stub)

Semua klaim README harus dibuktikan minimal sekali di `cargo tauri dev` pada satu mesin
dengan Rust + WebKitGTK:

- R1.1 Operasi file: New/Rename/Duplicate/Delete (Trash asli + fallback permanen), Reveal, dialog native.
- R1.2 Terminal: spawn shell, label, siklus tab, exit code, passthrough tombol, clipboard, UTF-8, resize, tema, beban 200k baris, tidak ada shell yatim saat window ditutup.
- R1.3 Split: split/close/focus, edit dua view (mirror + satu undo), drag tab ke tepi, resizer, sesi setelah restart, zoom, find, rename/delete, `Ctrl+\` di terminal tetap SIGQUIT.
- R1.4 Jalur browser mock tetap tanpa galat konsol (regresi).

## R2 — Build rilis

- R2.1 `cargo check -j4` dan `cargo test --lib` bersih di mesin uji.
- R2.2 `cargo tauri build` selesai tanpa OOM; hasil bundle bisa dijalankan dari hasil build (bukan hanya `dev`).
- R2.3 Ukuran bundle dan waktu build dicatat; `[profile.dev]` anti-OOM tidak diubah demi build rilis (`[profile.release]` terpisah).

## R3 — Bukti verifikasi masuk repo

- R3.1 Hasil verifikasi ditulis di `docs/verification/<fitur>.md` (di-commit), bukan `.agents/` yang di-gitignore.
- R3.2 Tiap klaim punya bukti: perintah + output ringkas, atau path screenshot.
- R3.3 Yang **tidak** diverifikasi ditulis eksplisit (Windows, macOS, WebKitGTK drag, shortcut yang ditelan desktop).

## R4 — Tanpa regresi

- R4.1 `node tools/splittest.js`, `synctest.js`, `termtest.js`, `contrast.js` lulus.
- R4.2 `node --check` semua JS di `web/` dan `tools/`.
- R4.3 Tidak ada warna hardcode baru, tidak ada `pub` pada `#[tauri::command]`, tidak ada dependency baru.

## R5 — Kesiapan submission Kiroween

- R5.1 Write-up "how Kiro was used" terisi dari `docs/kiroween-log.md` (IDE/CLI, custom agents, MCP, powers, batasan).
- R5.2 Jejak Kiro terlihat di repo: `.kiro/specs/**` + steering + hooks/agent yang dipakai.
- R5.3 README memuat cara run, fitur, dan screenshot; demo singkat tersedia.

## R6 — Gap kecil yang sudah tercatat

- R6.1 Layar Settings belum punya daftar keyboard shortcut (dicatat di `TASKS.md` 5.6).
- R6.2 Verifikasi lintas platform (Windows/macOS) dinyatakan out of scope untuk v1, bukan diklaim.

## Non-goals

- Fitur produk baru (spec terpisah bila ada).
- Refactor kosmetik, dependency baru, bundler/npm.
- Build Android/iOS (`crate-type` sengaja `["lib"]`).
