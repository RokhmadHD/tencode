# Verifikasi statis & otomatis (V1)

Dijalankan 2026-11-22 di laptop pengembangan. GUI nyata **belum** (lihat `SUMMARY.md`).

## Lingkungan

| Item | Nilai |
| --- | --- |
| OS | Linux (laptop pengembangan) |
| `rustc` / `cargo` | cargo 1.100.0 (3acc79c0c 2026-11-05) |
| WebKitGTK | libwebkit2gtk-4.1 (0.24.3) |
| RAM | 5 GB |
| `tauri-cli` | tidak terpasang |

## Hasil

| # | Perintah | Hasil |
| --- | --- | --- |
| V1.1 | `node --check` pada `web/*.js` + `tools/*.js` (12 berkas) | PASS |
| V1.2 | `node tools/splittest.js` | PASS — 39 groups |
| V1.2 | `node tools/synctest.js` | PASS — 6 groups |
| V1.2 | `node tools/termtest.js` | PASS — 8 groups |
| V1.2 | `node tools/contrast.js` | PASS — `OK: all pairs >= 4.5 (* = exempt black on dark)`, 8 tema |
| V1.2 | `node tools/shortcutstest.js` | PASS — 36 entri, 6 grup, 36 kunci KB, kedua platform |
| V1.3 | `cargo test --lib -j4` | PASS — 39 passed, 0 failed (file ops, sesi v1/v2/v3, PTY) |
| V1.3 | `cargo check -j4` | PASS — `Finished dev profile`, 0 warning |
| V1.4 | `grep -c 'pub fn'` sebelum `#[tauri::command]` | PASS — 0 |
| V1.4 | hex color di `web/terminal.js` | PASS — 0 |
| V1.4 | `unwrap(`/`expect(` di jalur command terminal | PASS — 0 |
| V1.4 | hex color di `web/components.css` | 3 — **diterima**: `.dot-close/.dot-min/.dot-max` (lampu titlebar macOS, warna sistem, bukan token tema) |

## Catatan

- `contrast.js` menandai `--term-black` pada tema gelap sebagai pengecualian resmi (`*`), sesuai desain.
- Uji otomatis berjalan tanpa GUI; klaim UI tetap harus lewat V2–V4 sebelum masuk `SUMMARY.md`.
- `cargo test` dan `cargo check` dijalankan dengan `-j4` karena RAM 5 GB; build rilis (V5) **tidak** dicoba di mesin ini.
