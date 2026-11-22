# Ringkasan verifikasi v1

Diisi setelah menjalankan `.kiro/specs/v1-release/tasks.md`. Jangan ada klaim tanpa baris di sini.

Status: **belum dijalankan** (2026-11-22). Semua uji otomatis hijau; verifikasi GUI dan build rilis
belum dilakukan.

## Lingkungan uji

| Item | Nilai |
| --- | --- |
| OS / kernel | — |
| `rustc -V` | — |
| `cargo tauri --version` | — |
| WebKitGTK | — |
| RAM | — |

## Matriks

| Area | Otomatis | GUI | Bukti |
| --- | --- | --- | --- |
| File ops | PASS (16 unit test, stub) | belum | `file-operations.md` |
| Terminal | PASS (31 unit test, 8 grup Node, 36 cek stub) | belum | `terminal.md` |
| Split editor | PASS (39 + 6 grup Node) | belum | `split.md` |
| Build rilis | — | belum | `build.md` |

## Tidak diverifikasi (eksplisit)

- Windows dan macOS: belum pernah dijalankan.
- Drag tab di WebKitGTK nyata (sebelumnya hanya stub/Playwright).
- `Ctrl+Alt+Arrow` di desktop yang memakainya untuk workspace switching.
