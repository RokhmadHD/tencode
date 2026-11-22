# Kiroween 2026 — log penggunaan Kiro & anggaran kredit

Berkas bukti untuk write-up submission ("how Kiro was used"). Isi tiap sesi
setelah selesai, jangan di akhir (kredit menipis ≠ waktu menipis).

## Aturan main (ringkas)

- Submission harus **aplikasi yang dibangun dengan Kiro** (IDE/CLI/Web/Crew);
  terlalu sedikit pemakaian Kiro = bisa didiskualifikasi.
- Juri menilai **seberapa dalam & terampil** Kiro dipakai, bukan jumlah baris kode.
- Yang dinilai dari write-up: pemakaian IDE/CLI/Web/Crew, **custom agents**,
  **MCP**, **Kiro powers**, plus spec/steering/hooks.
- Tool lain boleh, tapi harus **dinyatakan jujur**. Yang didiskualifikasi adalah
  menyembunyikan, bukan memakai.

## Pembagian kerja

| Peran | Tool | Model |
| --- | --- | --- |
| Requirements, design, tasks, steering, hooks, custom agent, MCP config | Kiro | termurah: Qwen3 Coder Next 0.05x / MiniMax M2.1 0.15x |
| Implementasi task, refactor, uji | OpenCode | provider gratis (freellmapi/zgateway) |
| Review desain, verifikasi akhir, demo | Kiro | DeepSeek 3.2 0.25x |

Effort selalu **low/minimal** di Kiro. Jangan pernah Opus/GPT-5.6 Sol.

## Anggaran

Sisa ±3000 kredit (1 kredit ≈ 1 unit Auto).

| Kegiatan | Model | Perkiraan |
| --- | --- | --- |
| 4 spec (req+design+tasks) | 0.05x | 200–400 |
| Review + revisi spec | 0.25x | 150–250 |
| Hooks, custom agent, MCP, steering | 0.05–0.25x | 100–200 |
| Verifikasi + demo + screenshot | 0.25x | 150–250 |
| Cadangan | — | ≥1500 |

Kunci hemat: `design.md` per fitur 45–55 KB. Jangan buka sesi spec panjang —
setiap turn mengirim ulang seluruh konteks. Satu sesi = satu bagian design.

## Log sesi

| Tanggal | Tool | Fitur Kiro dipakai | Model | Kredit | Artefak |
| --- | --- | --- | --- | --- | --- |
| 2026-11-__ | IDE | spec `terminal` + steering | Qwen3 Coder Next | __ | `.kiro/specs/terminal/*` |

## Bahan write-up

- **IDE vs CLI**: apa yang beda saat dipakai (spec session, terminal, hooks).
- **Custom agents**: nama, prompt, dipakai di mana, efeknya ke hasil.
- **MCP**: server apa, kemampuan baru apa yang muncul.
- **Powers**: power apa, best practice apa yang ikut terbawa.
- **Batasan**: sebutkan bagian yang dieksekusi agent lain + alasannya (kredit).
- Bukti: commit yang berisi `.kiro/specs/**`, screenshot sesi spec, `~/.kiro/session-index/*.jsonl`.
