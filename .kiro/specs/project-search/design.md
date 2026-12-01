# Project Search & Replace (Fase 13): design

Search & replace di seluruh proyek. Backend Rust (crate `regex` — sudah ada di `Cargo.lock`
sebagai dependency transitive, jadi tidak menambah crate baru) + upgrade panel Search yang sudah
ada di sidebar. Frontend vanilla, tanpa bundler, tanpa dependency JS.

## Overview

`search_project` diganti kontrak v2: opsi case/whole-word/regex, setiap match membawa `col`+`len`
dalam UTF-16 code units (satuan yang sama dengan indeks string JS, jadi highlight tidak perlu
komputasi ulang di frontend), dan flag `truncated`. Command baru `project_replace` menghitung ulang
match di backend (sumber kebenaran tunggal — frontend tidak pernah mengirim daftar match), menulis
file yang berubah, melewati file yang tidak aman, dan melapor per file. Frontend mengirim daftar
path buffer dirty agar backend melewatkannya; buffer bersih yang terbuka di-reload dari disk
setelah replace.

Matcher dikompilasi di `search_util.rs` (modul murni + uji unit, pola `git_util.rs`). Semua
pencarian memakai satu `Regex`:
- literal: `regex::escape(query)`
- whole-word: `\b(?:<pattern>)\b` (literal di-escape dulu)
- regex: pola pengguna apa adanya; `case_insensitive` lewat `RegexBuilder`

Pola yang bisa cocok dengan string kosong (`a*`, `^`, `(?:)`) ditolak saat kompilasi matcher
(dicek `Regex::find("")`) — mencegah replace_all menyisipkan teks di setiap posisi.

## Verified integration points (current code)

- `lib.rs` l.13-17: `SKIP_DIRS` (5 entri), `MAX_FILE_BYTES` 1 MiB, `MAX_MATCHES` 500. `is_pruned`
  (l.~315) memangkas di level walk; root tidak pernah dipangkas.
- `search_project` (l.~256): loop `WalkDir::new(&root).into_iter().filter_entry(|e| !is_pruned(e))`,
  file >= `MAX_FILE_BYTES` dilewati, `String::from_utf8_lossy`, per baris `contains`,
  `break 'walk` saat cap. Return `Vec<SearchMatch>` `{ path, line, text }`.
- `SearchMatch` (l.30) `#[serde(rename_all = "camelCase")]` — field baru `col`/`len` otomatis
  jadi `col`/`len` di JSON.
- Frontend `app.js` bagian `/* search === */` (~l.1445): `sInput`, `optCase`, `searchTimer`
  (debounce 250 ms), `searchSeq` (guard jawaban basi), `SEARCH_DATA` mock, `markText(text,
  positions, len)` (menghasilkan `<mark>` di-escape), `findPositions` (khusus mock),
  `renderSearch()` (mock), `runTauriSearch()` (Tauri: group per path berurutan kemunculan).
  Listener: input → debounce, klik `.sr-row` → `openPath(path, line)` (Tauri) atau
  `activateTab` + `Engine.reveal` (mock), `#opt-case` toggle, `#search-replace-toggle` →
  `.show-replace` di `.side-view`.
- `index.html` l.285-312: `.side-view[data-sv="search"]` sudah punya `#opt-case` dan DUA tombol
  opsi tanpa id (`ab` whole-word, `.*` regex), replace row: `#search-replace-toggle`,
  `.repl-fields` berisi dua `.search-field` ("Replace", "With") dan tombol `.repl-all` ("All").
  Dua field diganti SATU input `#search-replace` (semantik VS Code).
- `openPath(path, line)` app.js l.461 membuka file lalu `Engine.reveal(line, 0)`. Kolom match:
  panggil `reveal(line, col)`; `Engine.reveal(line, col)` engine.js l.2462 menerima kolom.
- `Engine.dirtyIds()` engine.js l.2789 → id buffer dirty yang punya path; di Tauri id buffer =
  path file (mock memakai id sampel seperti `main-rs`, mock tidak memanggil backend).
- `Engine.reload(id, text)` engine.js l.2794: hanya buffer bersih, mengembalikan
  `'reloaded'|'same'|'dirty'|'missing'`; otomatis mengatur ulang gutter (`buf.gut.need`),
  seleksi di-clamp, dan me-render ulang view yang menampilkan buffer.
- `invoke()` helper di app.js dipakai dengan `try/catch`; semua jalur browser (TAURI null)
  tetap hidup lewat mock (`SEARCH_DATA`).
- Regex crate: `regex = "1"` ditambahkan ke `[dependencies]` `src-tauri/Cargo.toml`; versi sudah
  ada di `Cargo.lock` l.3049 sehingga tidak ada crate baru yang dikompilasi.
- `cargo test --lib` saat ini 51 lulus; modul uji `search_util.rs` menambah unit test sendiri.
- e2e: pola `.agents/tasks/git-gutter/e2e.js` — Playwright `file://web/index.html`, stub
  `window.__TAURI__` yang menjalankan operasi nyata lewat bridge Node (untuk fase ini: JS mirror
  kontrak `search_project`/`project_replace` atas file nyata di temp dir).

## Kontrak backend

```
search_project(root, query, opts { caseSensitive, wholeWord, regex })
  → { matches: [{ path, line, col, len, text }], truncated: bool }
  Err(String) bila pola regex tidak valid / matcher kosong.

project_replace(root, query, replacement, opts, skipPaths: [String])
  → { filesChanged, replacements,
      skipped: [{ path, reason: 'dirty'|'large'|'binary'|'read-only' }] }
  Err(String) untuk pola tidak valid. skipPaths = path buffer dirty (frontend).
```

- `col`/`len`: UTF-16 code units (0-based) dalam teks baris APA ADIKA (termasuk `\r` bila ada).
- Match tidak tumpang tindih (`Regex::find_iter`); match zero-length dilewati di search dan
  jadi error di replace (matcher sudah menolaknya).
- Walk sama dengan search (SKIP_DIRS, < 1 MiB, cap 500 match). Replace TIDAK dibatasi 500 —
  backend menghitung penuh per file yang diberikan oleh matcher di seluruh file yang memuat
  match; file tanpa match tidak disentuh dan tidak dihitung.
- Replace per file: baca bytes → `String::from_utf8` (gagal = skip 'binary'); proses baris:
  `text.split('\n')`, potong `\r` ekor bila file pakai CRLF (dideteksi dari keberadaan
  `"\r\n"`; lone `\r` di tengah baris diperlakukan isi baris biasa), `replace_all` per baris
  dengan ekspansi `$0..$9` milik crate regex, gabung kembali dengan terminator asli; file tanpa
  newline akhir tetap tanpa newline akhir. Tidak ada yang ditulis bila 0 match.
- Write = `fs::write` langsung (atomik tmp+rename ditunda ke Fase 20). Permission file tidak
  berubah.
- Frontend WAJIB mengirim `skipPaths` dari `Engine.dirtyIds()`; backend memverifikasi ulang
  tidak masuk akal di Rust (frontend pemilik kebenaran dirty) — backend hanya menghormati daftar
  itu dan menandai `skipped: 'dirty'`.

## Frontend

- Toggle `#opt-word` / `#opt-regex` (id baru) dan `#opt-case`: kelas `.on`, perilaku sama
  seperti `#opt-case` (langsung jalankan ulang search). Regex tidak valid: backend balik Err →
  summary menampilkan pesan pola (kelas `.sr-error`, warna `--err`), hasil dikosongkan; input
  tidak di-redupkan.
- `runTauriSearch`: highlight langsung dari `col`/`len` backend lewat `markText(text, [col], len)`
  (single source); `findPositions` hanya untuk mock. Klik baris: `openPath(path, line, col)`.
- Header file `.sr-file` bisa diklik → lipat/entak anak (kelas `.closed`; chevron rotate; hanya
  menyembunyikan `.sr-row` milik file itu; hitungan tetap).
- Replace row: satu input `#search-replace`; tombol `All` (`#search-replace-all`) aktif hanya
  bila ada hasil. Alur: `confirm("Replace N occurrence(s) in M file(s)?")` → kumpulkan dirty
  (`Engine.dirtyIds()` → path) → `project_replace` → reload buffer bersih yang file-nya berubah
  (`read_file` per path, `Engine.reload(id, text)`; hasil `'reloaded'` dihitung) → search ulang →
  notice ringkas: `Replaced X in Y files` + daftar skip (`unsaved: path1, path2`; `binary: …`).
  Batal confirm = tidak ada apa pun yang ditulis.
- Keyboard dalam panel search: Enter di `#search-input` = search segera (bypass debounce);
  Ctrl+Alt+Enter = Replace All. Fokus kembali ke input setelah replace.
- Mock browser: replace memutasi `SEARCH_DATA` di memori (string.replace sederhana, case
  sensitif mengikuti toggle) supaya alur UI bisa dipreview dan di-screenshot; tidak ada backend.
- Palette: `Search: Replace in Project` (menampilkan view search + buka replace row).
- CSS: `components.css` — `.opt.on` sudah ada untuk case (cek ulang), `.sr-file` cursor pointer,
  `.closed` menyembunyikan row, `.repl-all` pakai `.btn-ghost` yang ada, `.sr-error` warna
  `--err`, `mark` di `.sr-text` (cek token warna: `mark` di results memakai `--accent-soft`
  latar + `--text`; kontras dicek `tools/contrast.js` bagian search untuk 8 tema).

## Batas (dokumentasi eksplisit)

- Tanpa regex look-around di balik `(?x)` panjang; pola regex didokumenkan mengikuti crate
  `regex` (tidak ada backreference).
- Whole-word = `\b` Unicode crate regex; underscore dianggap word char.
- File >= 1 MiB dan direktori `SKIP_DIRS` tidak pernah dicari/diganti (sama dengan search).
- CRLF: baris akhir `\r` tidak pernah ikut match (dipotong sebelum match, dipasang kembali).
  File dengan campuran EOL mengikuti mayoritas `"\r\n"` deteksi (ada `"\r\n"` = CRLF file).
- Replace tidak menyentuh file yang tidak memuat match; tidak ada undo proyek (per-file undo di
  editor hanya untuk buffer yang terbuka; file lain lewat git).
- Tanpa file watcher: hasil search tidak mengikuti perubahan di luar (Fase 14).
