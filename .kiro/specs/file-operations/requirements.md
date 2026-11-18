# Requirements: Operasi file di tree

## Pengantar
User bisa membuat, mengganti nama, menghapus, menduplikat, dan menyalin path file/folder langsung dari file tree TenCode, tanpa keluar ke terminal. Semua aksi juga tersedia lewat command palette (keyboard-first). Berlaku hanya saat berjalan di Tauri dengan folder terbuka; di mode browser (mock) aksi ini tidak aktif.

## Di luar cakupan
- Drag and drop untuk memindahkan file.
- Undo/redo operasi file.
- Multi-select di tree.
- Watcher perubahan file dari luar (refresh tree otomatis).

## Requirements

### 1. Membuat file dan folder
**User story:** Sebagai user, saya ingin membuat file atau folder baru di lokasi tertentu di tree.

Acceptance criteria:
1. WHEN user memilih "New File" atau "New Folder" pada folder di tree, THEN tree SHALL menampilkan baris input inline di dalam folder itu dengan fokus.
2. WHEN user memilih aksi yang sama pada sebuah file, THEN lokasinya SHALL folder induk file itu. WHEN tidak ada item terpilih, lokasinya SHALL root folder.
3. WHEN user menekan Enter dengan nama valid, THEN sistem SHALL membuat file kosong atau folder di disk, memperbarui tree, dan (untuk file) membukanya di tab baru.
4. WHEN user menekan Escape atau input kehilangan fokus (setelah fokus pertamanya; berlaku juga untuk rename), THEN sistem SHALL membatalkan tanpa mengubah disk.
5. IF nama sudah ada di folder itu, THEN sistem SHALL menampilkan pesan "already exists" dan tidak menimpa.
6. IF nama berisi `/`, `\`, NUL, atau hanya `.`/`..`, atau nama kosong, lebih dari 255 byte, atau diawali/diakhiri spasi, THEN sistem SHALL menolaknya dengan pesan error. Nama berisi `/` yang disengaja untuk membuat subfolder bertingkat TIDAK didukung.

### 2. Mengganti nama
**User story:** Sebagai user, saya ingin mengganti nama file atau folder.

Acceptance criteria:
1. WHEN user memilih "Rename" (menu, palette, atau F2 pada item terpilih), THEN nama item SHALL berubah menjadi input inline dengan nama lama terpilih (tanpa ekstensi untuk file).
2. WHEN user menekan Enter dengan nama valid dan berbeda, THEN sistem SHALL mengganti nama di disk dan memperbarui tree.
3. WHEN item yang diganti (atau file di dalam folder yang diganti) sedang terbuka di tab, THEN tab SHALL ikut berpindah ke path baru dengan isi, status dirty, dan posisi kursor tetap, dan bahasa highlight SHALL mengikuti ekstensi baru.
4. IF nama tujuan sudah ada, THEN sistem SHALL menolak dan tidak menimpa. Aturan validasi nama sama dengan requirement 1.6.

### 3. Menghapus
**User story:** Sebagai user, saya ingin menghapus file atau folder dengan aman.

Acceptance criteria:
1. WHEN user memilih "Delete" (menu, palette, atau tombol Delete pada item terpilih), THEN sistem SHALL meminta konfirmasi yang menyebut nama item.
2. WHEN user mengonfirmasi, THEN sistem SHALL memindahkan item ke Trash sistem; IF Trash tidak tersedia, THEN sistem SHALL meminta konfirmasi kedua sebelum menghapus permanen.
3. WHEN item (atau isi folder) sedang terbuka di tab, THEN tab itu SHALL ditutup tanpa prompt dirty, karena user sudah mengonfirmasi penghapusan.
4. IF penghapusan gagal, THEN sistem SHALL menampilkan error dan tree SHALL tetap konsisten dengan disk.

### 4. Menduplikat
**User story:** Sebagai user, saya ingin menduplikat file atau folder.

Acceptance criteria:
1. WHEN user memilih "Duplicate", THEN sistem SHALL menyalin item ke folder yang sama dengan nama `<nama> copy` (lalu `copy 2`, dst. bila bentrok) dan masuk mode rename inline pada salinan.
2. WHEN item adalah folder, THEN sistem SHALL menyalin isinya secara rekursif dan MUST NOT mengikuti symlink keluar dari folder itu.

### 5. Menyalin path dan membuka di file manager
**User story:** Sebagai user, saya ingin cepat mendapatkan path sebuah item.

Acceptance criteria:
1. WHEN user memilih "Copy Path" atau "Copy Relative Path", THEN clipboard SHALL berisi path absolut atau relatif terhadap root folder.
2. WHEN user memilih "Reveal in File Manager", THEN sistem SHALL membuka file manager sistem pada lokasi item.

### 6. Akses dan keamanan
Acceptance criteria:
1. WHEN user klik kanan item di tree, THEN sistem SHALL menampilkan context menu dengan aksi di atas; menu tertutup dengan Escape atau klik di luar.
2. WHEN user membuka command palette, THEN semua aksi SHALL tersedia dan bekerja pada item terpilih di tree (atau root bila tidak ada).
3. Backend SHALL menolak operasi di luar root folder yang sedang terbuka dan MUST menolak operasi pada root itu sendiri (rename/hapus root).
4. Setelah operasi sukses, indikator git di tree SHALL diperbarui.
5. Aksi SHALL memakai gaya UI yang ada (token CSS, tanpa dependency JS/bundler/jaringan baru) dan tidak menambah request jaringan. Satu crate Rust (`trash`) diizinkan untuk Trash sistem (persetujuan lewat delegasi penuh dari pemilik).
