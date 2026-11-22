# Tasks: Operasi file di tree

> **Status 2026-11-22 (rekonsiliasi):** 1–21 dan 23 selesai (kode + 16 unit test Rust + uji stub).
> **Sisa: 22** (uji manual `cargo tauri dev`) — dipindah ke `.kiro/specs/v1-release/tasks.md` (V2).
## Backend (`src-tauri/`)
- [x] 1. `Cargo.toml`: tambah `trash = "5.3"`; jangan ubah profil dev. Jalankan `cargo check` dan perhatikan RAM. (Req 6.5 sudah diubah)
- [x] 2. `lib.rs`: `WorkspaceRoot` state + `.manage()`; `state_root`; `set_root`; `open_folder` mengisi root dan mengembalikan path kanonik. (Req 6.3)
- [x] 3. Helper privat: `validate_name` (nama ketikan user saja), `resolve_entry(root, path, allow_root)` (cek root lebih dulu, dilewati bila canonicalize gagal; cek nama ringan, bukan `validate_name`), `resolve_parent_dir(root, path)`. (Req 1.6, 6.3)
- [x] 4. `create_entry` (file `create_new`, folder `create_dir`). (Req 1)
- [x] 5. `rename_entry`: nama sama → `Ok(path)`; tolak bila `dest` ada kecuali file yang sama (dev/ino) DAN nama beda-kapital saja (hard link ditolak). (Req 2)
- [x] 6. `delete_entry` async: `Err("Not found")` bila tak ada; Trash; `match trash::delete` dari design: `TargetedRoot`/`CouldNotAccess`/`CanonicalizePath` → `Err` biasa, selain itu `TRASH_UNAVAILABLE: <e>`; mode permanen. (Req 3)
- [x] 7. `duplicate_entry` async: nama copy/copy 2, rekursif per `file_type`, izin dijaga, symlink disalin (cfg unix), tipe lain dilewati, bersihkan salinan parsial. (Req 4)
- [x] 8. `reveal_in_file_manager` (`allow_root=true`, xdg-open/open/explorer, tanpa shell, `child.wait()` di thread). (Req 5.2)
- [x] 9. Daftarkan semua di `generate_handler!`; tanpa `pub` pada command. Cek `capabilities/default.json` tidak perlu diubah.
- [x] 10. Helper `create_in`, `rename_in`, `copy_tree`, `next_copy_name` dengan signature di design; unit test Rust (termasuk `a`/`A`, hard link, `a\b`, FIFO). `cargo check` dan `cargo test --lib`; laporkan hasil link.
## Engine (`web/engine.js`)
- [x] 11. `Engine.rekey(oldId, newId)`: jaga dirty/kursor/undo, `lang`/`unit` selalu diperbarui, render ulang hanya bila buffer aktif (latar: `tokensStale`, di-tokenize di `show()`), timpa `newId` yang sudah ada; `setPath` mendelegasikan. (Req 2.3)
- [x] 12. `Engine.closeUnder(path)` (`id === path || id.startsWith(path + '/')`, termasuk buffer basi) tanpa prompt dirty; tangani buffer aktif. (Req 3.3)
## Frontend (`web/`)
- [x] 13. `bootTauri()`: `await set_root` sebelum `list_dir` (gagal = root hilang); `wsRoot` = path kanonik; bila beda dari tersimpan, tulis ulang localStorage dan petakan prefix path tab sesi sebelum `read_file`. `openFolder()` memakai hasil `open_folder`. Path baru op file dihitung dari parent versi tree.
- [x] 14. Seleksi tree (`state.selPath`, `.node.sel` hanya seleksi, `.active` tetap marker file terbuka); tabel target aksi (null/root/folder/file) dengan `showNotice` untuk target tak valid.
- [x] 15. `inlineInput` + CSS `.tree-input`, `.tree-input-err` (token saja): fokus via `requestAnimationFrame`, `blur` diabaikan sebelum fokus pertama lalu membatalkan (walau terisi), error pakai `textContent`. (Req 1.1-1.6, 2.1)
- [x] 16. Tree: `buildFolder` tanpa `.open` awal dan `aria-expanded="false"`; `branchByPath`/`nodeByPath` (tanpa selector); `ensureLoaded`, `invalidate(p)`, `reloadBranch(path)` (return bila belum dimuat; snapshot `treeCache.has && .open`, cek `wsRoot` setelah await, muat ulang berurutan); tanpa `renderTree()`.
- [x] 17. `runFileOp` + `fileOpBusy` (serialisasi, notice bila sibuk); simpan tab dirty terdampak sebelum rename. Tabel `FILE_ACTIONS` (semua `invoke` lewat `runFileOp`): new file/folder, rename, duplicate (lalu rename inline), delete (confirm + fallback permanen + `invalidate`), copy path/relative, reveal. Re-key tab sinkron sebelum `await` (`dataset.tab`, nama, ikon, activeTab, crumbs); `closeTabForce`. Dotfile: notice dan `selPath = null`. (Req 1-5)
- [x] 18. Context menu `#ctx-menu` (HTML `index.html`, CSS `components.css`: `--shadow-panel`, radius 12/6, motion 120ms, reduced-motion, keyboard nav, dismiss tanpa memindahkan fokus, label `textContent`). (Req 6.1)
- [x] 19. Entri palette grup File menggantikan `New File` lama (satu entri) + shortcut F2/Delete (guard fokus/overlay). (Req 6.2, 2.1, 3.1)
- [x] 20. `showNotice` (`textContent`) untuk error non-input; `refreshGit()` setelah op sukses; `renderCrumbs` memakai `esc()`. (Req 6.4)
- [x] 21. Mode browser mock: semua guard `TAURI`, tanpa error konsol. (Pengantar)
## Verifikasi dan dokumentasi
- [ ] 22. `node --check web/engine.js web/app.js`; `cargo check`; uji manual di `~/Desktop/projects/test` (daftar di design). (Sebagian: `node --check`, `cargo check`/`cargo test`, dan uji headless dengan stub Tauri sudah hijau; uji manual `cargo tauri dev` belum dijalankan.)
- [x] 23. Perbarui `TASKS.md` (fase baru "Operasi file") dan README bila menyebut fitur.
