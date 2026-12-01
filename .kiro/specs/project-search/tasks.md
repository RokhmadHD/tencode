# Project Search & Replace: tasks (ordered)

Rules for every task: `node --check` on each changed JS file, `cargo check` di `src-tauri/` setelah
task Rust, no commit, do not run `cargo tauri dev/build`. Edit only files named below.

- [x] **1. `src-tauri/Cargo.toml`** — `regex = "1"` di `[dependencies]`. Verifikasi `cargo check`
  tidak menambah crate baru (versi sudah di lock).
- [x] **2. `src-tauri/src/search_util.rs`** (modul murni, tanpa tauri): `SearchOpts`,
  `Matcher::new(query, opts) -> Result<Matcher, String>` (escape literal, wrap whole-word,
  pola empty-match ditolak via `Regex::find("")`), `matches_in_line(line) ->
  Vec<(utf16_col, utf16_len)>` (skip zero-length), `replace_text(text, replacement) ->
  Option<(String, usize)>` (CRLF deteksi + potong/pasang `\r`, split `\n`, replace_all per
  baris, None bila 0 match), `replace_file(path, replacement) -> ReplaceFileResult`.
  Unit test di `#[cfg(test)]`: literal case on/off, whole-word (`cat` vs `category`),
  regex invalid → Err, regex valid + capture `$1` di replace, astral char (emoji sebelum match
  → col UTF-16 benar), CRLF dipertahankan + baris akhir tanpa newline, file bukan UTF-8 →
  skip binary, 0 match → file tidak ditulis, pola kosong-match ditolak.
- [x] **3. `src-tauri/src/lib.rs`** — `mod search_util;`; `SearchMatch` + field `col`/`len`;
  `search_project` rework ke kontrak v2 (opts struct, report `{matches, truncated}`, walk
  pindah ke helper `search_util::iter_files` agar dipakai replace juga); command baru
  `project_replace` (skipPaths → skip 'dirty', kumpulkan `skipped`, kembalikan report);
  keduanya terdaftar di `generate_handler!` (tanpa `pub`). Hapus duplikasi loop lama.
- [x] **4. `web/index.html`** — id `#opt-word`, `#opt-regex` pada dua tombol opsi; replace row: satu
  input `#search-replace` (hapus field "With"), tombol `#search-replace-all` (label "All",
  tambah title "Ctrl+Alt+Enter").
- [x] **5. `web/app.js`** (bagian `/* search === */`): opsi toggle generik (`setSearchOpt(id, key)`),
  `searchOpts()` kirim ke invoke; `runTauriSearch` pakai `col/len` backend + flag `truncated`
  (summary "+ more" bila truncated); regex Err → `.sr-error` di summary; klik `.sr-file` lipat;
  `openPath(path, line, col)`; Enter = search segera; replace flow lengkap (confirm → dirtyIds →
  invoke → reload buffer bersih dari `read_file` → search ulang → notice) + mock replace di
  `SEARCH_DATA`; palette `Search: Replace in Project`.
- [x] **6. `web/components.css`** — `.opt.on` (bila belum ada), `.sr-file` pointer + `.closed` lipat,
  `.sr-error`, `mark` di `.sr-text`; cek `.repl-all` ada gayanya. Extend `tools/contrast.js`
  bagian search (mark/accent di latar panel, 8 tema) dan jalankan.
- [x] **7. `src-tauri` uji** — `cargo test --lib` hijau (51 lama + baru); jalankan `cargo check`.
- [x] **8. e2e Playwright** `.agents/tasks/project-search/e2e.js` (pola git-gutter): stub Tauri +
  bridge Node yang menjalankan search/replace JS atas file nyata di temp repo. Kasus:
  (1) search literal + highlight `<mark>` posisi benar, klik buka file di line/col;
  (2) whole-word (ab) dan regex (.*), capture `$1` di replace;
  (3) regex invalid → pesan error, tanpa crash;
  (4) truncated: >500 match → summary "+";
  (5) lipat header file;
  (6) Replace All: konfirmasi ya → file berubah di disk, buffer terbuka bersih ke-reload,
      buffer dirty di-skip dengan notice;
  (7) CRLF file dipertahankan;
  (8) batal konfirmasi = tidak ada tulis;
  (9) Enter = search segera; Ctrl+Alt+Enter = replace;
  (10) screenshot 3 tema di 1240x800 + 900x560, tanpa error konsol.
  Hasil di `.agents/tasks/project-search/verification.md`.
- [x] **9. Docs**: `TASKS.md` Fase 13 (subtask + catatan), README (fitur + keys),
  `.kiro/steering/project.md` (search_util.rs, kontrak v2, tools), `.kiro/steering/gotchas.md`
  (UTF-16 col, skip dirty lewat skipPaths, CRLF potong/pasang, zero-length ditolak, cap 500 +
  truncated, replace tanpa undo proyek).
