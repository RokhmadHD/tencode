# TenCode — instruksi agent (OpenCode)

Baca ini dulu. Detail proyek ada di `.kiro/steering/project.md` (dimuat otomatis),
jebakan teknis di `.kiro/steering/gotchas.md` (**baca saat menyentuh** `engine.js`,
`terminal.js`, `split.js`, `groups.js`, atau op file Rust).

## Peran

Kiro = penulis spec. Kamu = pelaksana. Jangan mengubah isi `.kiro/specs/**`
selain mencentang `[x]` dan menambah catatan penyimpangan di bawah task terkait.

## Alur kerja (satu task per langkah)

1. Pilih satu task belum selesai dari `.kiro/specs/<fitur>/tasks.md`.
2. Baca `design.md` **per bagian** yang relevan (file 45–55 KB; jangan baca utuh).
3. Implementasi. Diff sekecil mungkin, ikuti pola yang sudah ada.
4. Verifikasi (lihat bawah), lalu centang `[x]` di `tasks.md` + perbarui `TASKS.md`.
5. Satu task = satu commit (`feat:`, `fix:`, `chore:`). Bahasa commit: Inggris.

Urutan fitur: `file-operations` → `split-tree` → `split-editor` → `terminal`.
Sisa kerja (verifikasi GUI, build rilis, bukti) ada di `.kiro/specs/v1-release/tasks.md`.
Kalau spec dan kode berbeda, kode yang sudah jalan menang; catat di `tasks.md`.

## Aturan keras

- Hanya file frontend di `web/`; `frontendDist` tetap `"../web"`.
- `#[tauri::command]` tidak boleh `pub` (E0255).
- Tanpa request jaringan saat runtime; font/ikon lokal.
- Warna hanya via variabel `tokens.css`; motion 120–160 ms, hormati `prefers-reduced-motion`.
- Command Tauri baru: daftar di `generate_handler!`, cek `capabilities/default.json`,
  beri fallback no-op saat `__TAURI__` null (mode browser).
- Tanpa dependency JS/bundler/npm baru. Tanpa `package.json`, tanpa `node_modules`.
- Jangan menyentuh `target/`, `.tencode/`, `web/vendor/` (kecuali spec menyuruh).

## Verifikasi

```sh
node --check web/engine.js web/app.js web/terminal.js web/split.js web/groups.js
node tools/splittest.js && node tools/synctest.js && node tools/termtest.js && node tools/shortcutstest.js
cd src-tauri && cargo check          # bila rustc ada
```

Semua harus lulus sebelum task dicentang. Uji UI di browser butuh `python3 -m http.server`
dari root (bukan `file://`).
