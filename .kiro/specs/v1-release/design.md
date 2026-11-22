# Design: v1 release readiness

## 1. Kenapa spec terpisah

`file-operations`, `split-editor`, `split-tree`, dan `terminal` adalah rencana implementasi.
Semuanya sudah dieksekusi dan lulus uji otomatis; yang tersisa bukan kode, melainkan
**bukti**. Menaruhnya di spec fitur membuat checkbox bercampur antara "kode ada" dan
"belum diuji di GUI", dan itu yang membuat status terlihat kacau.

Aturan: spec fitur = desain + task implementasi (sudah ditutup). Spec ini = gerbang rilis.

## 2. Mesin uji

Satu mesin dengan Rust stable + `webkit2gtk-4.1`/`gtk3` + `tauri-cli`. Build di mesin
RAM kecil sudah terbukti OOM pada codegen `tencode_lib`; jangan ulangi percobaan build
di mesin itu, pindahkan ke mesin dengan RAM memadai (≥ 8 GB, ideal 16 GB).

Folder uji fungsional: `~/Desktop/projects/test` (scaffold Rust + git kecil + `samples/`).

## 3. Urutan eksekusi

1. **V1 statis + otomatis** — cepat, tidak butuh GUI. Gagal di sini = stop.
2. **V2 file ops GUI** — paling berisiko merusak data (Trash, delete permanen).
3. **V3 terminal GUI** — paling banyak skenario; butuh clipboard dan PTY nyata.
4. **V4 split GUI** — drag di WebKitGTK, fokus setelah un-collapse.
5. **V5 build rilis** — setelah perilaku stabil, supaya tidak build berkali-kali.
6. **V6 submission** — dokumentasi dari hasil V1–V5.

Satu langkah = satu commit. Bug yang ditemukan **tidak** diperbaiki di dalam spec ini:
catat di spec fitur asalnya (atau buat spec `bugfix-<nama>`) lalu kembali ke sini.

## 4. Format bukti

`docs/verification/<fitur>.md`, satu tabel:

| Skenario | Perintah / aksi | Hasil | Bukti |
| --- | --- | --- | --- |
| Delete → Trash | Del pada `tmp/a.txt`, cek `~/.local/share/Trash` | file di Trash | `docs/verification/img/trash.png` |

Aturan isi:

- Hasil = `PASS` / `FAIL` / `SKIP (alasan)`. Tidak ada "seharusnya".
- `SKIP` wajib punya alasan teknis (mis. "butuh macOS"), bukan "belum sempat".
- Output terminal boleh diringkas, tapi perintah aslinya harus utuh.
- Screenshot disimpan di `docs/verification/img/`, nama `<fitur>-<nomor>.png`.

## 5. Risiko

| Risiko | Dampak | Mitigasi |
| --- | --- | --- |
| Build rilis OOM di mesin kecil | R2 gagal | build hanya di mesin ≥ 8 GB; `-j4`; jangan `cargo tauri build` di laptop 5,8 GB |
| Trash tidak tersedia (container/FS) | delete gagal | uji fallback `TRASH_UNAVAILABLE:` → konfirmasi kedua |
| Shortcut ditelan GNOME/XFCE (`Ctrl+Alt+Arrow`) | split terasa rusak | verifikasi lewat palette, catat di README |
| Clipboard WebKitGTK menolak | copy/paste terminal | uji Shift+Insert, catat hasil |
| `.agents/` gitignored | bukti lama hilang | semua bukti baru di `docs/verification/` |

## 6. Definition of done

- R1–R6 punya baris bukti di `docs/verification/`.
- `docs/verification/SUMMARY.md`: satu tabel fitur × status (PASS/SKIP) + daftar yang tidak diuji.
- `TASKS.md` dan README tidak mengklaim apa pun yang tidak ada buktinya.
- Semua uji otomatis hijau pada commit terakhir.
