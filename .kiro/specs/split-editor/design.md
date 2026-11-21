> Superseded in part by `.kiro/specs/incremental-render/design.md`: rendering, viewsync signatures and the large-file limits.

# Design: Split editor (editor groups)

Rujukan: `.agents/tasks/split-editor/brief.md`. Semua klaim di bawah diverifikasi terhadap kode di HEAD `b4ee8a0`
(`web/engine.js` 2401 baris, `web/app.js` 1979 baris, `web/index.html`, `layout.css`, `components.css`,
`src-tauri/src/lib.rs`). Nama fungsi dikutip apa adanya. Tidak ada kode yang ditulis di tahap ini.

## 1. Ringkasan

`engine.js` hari ini adalah satu editor: satu `active` buffer, satu `surface`/`codeEl`/`ta`/`caretEl`/`selLayer`/`findLayer`,
satu set metrik (`cw, lh, fs, contentX, padTop`), satu widget find. Model tab tidak ada di engine: tab adalah elemen DOM
`.tab` di `.tabbar` dan `app.js` memakai `$$('.tab')` sebagai model (`tabById`, `activateTab`, `closeTab`, `ensureTab`,
`retabDom`, sesi). Buffer menyimpan state tampilan (`sel`, `goalCol`, `scrollTop`, `lineEls`) di objek yang sama dengan
isi file, jadi dua view atas satu file mustahil tanpa memisahkannya.

Keputusan utama (semua final, tidak ada "A atau B"):

1. **EditorView = fungsi pabrik `createView(id, host)` di dalam `engine.js`** (closure, bukan `class`). Seluruh badan
   fungsi editing yang ada (render, paint, edit, perintah baris, gerak, undo, pointer, keydown, find per-view) pindah ke
   dalam closure itu tanpa diubah selain empat penggantian mekanis (bagian 3.3). Buffer tetap di registry modul.
2. **State tampilan pindah dari buffer ke `ViewState` per (view, buffer)**: `{ sel, goalCol, scrollTop, scrollLeft, noticeOff }`,
   disimpan di `buf.vs: Map<viewId, ViewState>`. Isi file, undo/redo, dirty, token, lang, `laggy`, `readOnly` tetap di buffer.
3. **File**: `engine.js` tidak dipecah dan tokenizer tidak dipindah (tidak perlu berubah). Tiga file baru:
   `web/groups.js` (model grup + layout, murni), `web/viewsync.js` (diff/pemetaan posisi, murni), `web/split.js` (glue DOM:
   grup, tab bar, resizer, drag, fokus, perintah). Dua yang murni memakai pembungkus UMD supaya `require()`-able dari Node.
4. **Layout = daftar datar grup + satu sumbu global (`dir: 'h' | 'v'`) + rasio**. Bukan pohon. Alasan di bagian 4.
5. **Model tab dimiliki `groups.js` (via `split.js`)**, bukan lagi DOM. `state.activeTab` di `app.js` tetap ada sebagai
   nilai turunan (tab aktif milik grup aktif) sehingga `apply()`, `restoreTreeMarks()`, label bahasa tidak berubah.
6. **Sinkronisasi view lain atas buffer yang sama**: view asal edit memakai jalur `renderAll()` lama persis (jalur cepat
   satu grup tidak berubah); view lain di-patch lewat diff signature per baris, digabung per `requestAnimationFrame`.
7. **Drag tab berbasis pointer events**, bukan HTML5 DnD (bagian 7).
8. **Sesi v2 kompatibel mundur** (`groups`, `activeGroup`, `ratios`, `dir`), struct Rust diperluas dengan `#[serde(default)]`.

Stack terkunci: Tauri 2, JS vanilla tanpa bundler/npm/dependency baru, CSS dengan token yang ada, Rust: tidak ada crate baru.

### 1.1 Temuan penting dari kode (mengubah desain)

- `afterEdit()` memanggil `renderAll()` (bangun ulang seluruh DOM buffer) di setiap ketukan. Tidak ada "incremental paint"
  untuk isi baris: yang incremental hanya `paintCur/paintCaret/paintSel/paintBrk`. Jadi "render hanya baris yang berubah" di
  view lain harus dibangun baru (bagian 5); jalur view asal sengaja dibiarkan sama dengan sekarang.
- Buffer tidak pernah dibuang saat tab ditutup (`closeTabForce` hanya `t.remove()`); hanya `closeUnder`/`reset` yang
  menghapus dari `buffers`. Dengan buffer bersama, umur buffer harus ditentukan oleh jumlah pemegang tab (bagian 3.5).
- `tabEl(id)` di engine (`afterEdit`, `saveBuf`) menyentuh DOM tab langsung dan hanya menemukan tab pertama dengan id itu.
  Dengan dua tab untuk satu id, ini harus menjadi callback `Engine.onDirty`.
- `Engine.open` menimpa buffer lama dengan id sama tanpa syarat. Dengan view hidup yang menampilkannya, ini harus ditolak.
- Pengaturan "ligatures" (`#sw-liga`) menulis style inline ke semua `.code` yang ada saat itu; view baru tidak mewarisinya.
- Notice besar-file memakai satu `#ed-notice` global dan event `engine:notice`; perlu per view.
- `fwKey` (widget find) dan `findKey` bergantung pada satu `active`; widget adalah satu elemen DOM di `.workspace`.
- `makeResizer` (app.js) tidak menangani `pointercancel`; resizer grup memakai pola sendiri yang aman.
- Zoom di mock browser memakai `html.style.zoom`; di Tauri `setZoom` webview. Hitungan px resizer grup memakai
  `getBoundingClientRect` dan delta `clientX`, sama seperti resizer sidebar (galat kecil hanya di mock browser ber-zoom).

## 2. Requirements (ringkas, bernomor; rujuk brief untuk teks penuh)

R1 Grup 1 sampai 4, tiap grup punya tab bar, breadcrumb, gutter, surface, caret/seleksi, tab aktif sendiri.
R2 Buffer dibagi per path; isi live di semua view; satu `dirty`, satu undo stack per buffer; scroll/caret per view.
R3 Perintah: Split Right, Split Down, Close Group, Focus Next/Prev, Focus Group 1..4, Move Tab to Next Group, drag tab,
   Toggle Maximize, Equalize, Toggle Orientation. Menutup tab terakhir grup non-terakhir meruntuhkan grup.
R4 Buka file selalu ke grup aktif; bila sudah terbuka di grup lain, fokuskan tab itu (tidak duplikat), kecuali Split eksplisit.
R5 Resizer: drag, min 240 px (horizontal) atau 160 px (vertikal), dblclick menyamakan, dapat difokus keyboard, disimpan.
R6 Semua fitur lama tetap jalan terhadap grup aktif (find, Ctrl+/, perintah baris, auto-pair, guard file besar, zoom, font,
   8 tema, rename/delete tree, save/save all, dirty-close, status bar, breadcrumb per grup, terminal selebar penuh).
R7 Sesi lama (`tabs` + `activeTab`) tetap termuat jadi satu grup; sesi baru menyimpan grup, grup aktif, rasio, sumbu.
R8 Performa: latensi ketukan satu grup tidak naik; tanpa render ulang penuh view lain per ketukan; memori datar saat
   buka/tutup grup.
R9 Mode browser (tanpa `__TAURI__`) tetap jalan, termasuk split.
R10 Docs: README, TASKS.md "Fase 7 - Split editor", steering project.md dan gotchas.md.

Asumsi yang diputuskan: (a) Split Down hanya bila sumbu layout belum berbeda (satu sumbu global); (b) Close Group
menggabungkan tab ke tetangga, tidak menutup tab; (c) Zen menampilkan hanya grup terfokus; (d) maksimum 4 grup juga
dibatasi kapasitas lebar (bagian 4.3).

## 3. Arsitektur engine

### 3.1 Pembagian modul vs view

Tetap di lingkup modul `engine.js` (dibagi semua view): `SAMPLES`, semua tokenizer, `detectLang/unitFor/langLabel`,
`makeBuffer`, `buffers` (registry), konstanta `PAIRS/CLOSER/QUOTES/SOFT_LINES/HARD_LINES`, helper find murni
(`fEscape ... fReplaceLines`, di antara marker `find:pure`), objek `F` (state find bersama), elemen widget
(`fwEl, fIn, fRepl, fCount, fExpandBtn, fRepBtns`), `fOpts`, `fSetReplace`, `fSetOpt`, `fToggle`, `fAltToggle`, `fwKey`,
listener widget, `saveBuf/saveAll/saveMany/rekey/closeUnder`, objek `Engine`.

Pindah ke dalam `createView(id, host)` (badan tidak diubah kecuali 3.3): pembuatan DOM (`codeEl, selLayer, caretEl, probe,
ta, findLayer`), metrik (`cw, lh, fs, contentX, padTop`, `measure`), `renderAll`, `brkEls`, `head/ord/paintCur/paintCaret/
paintSel/tokElAt/scanMatch/paintBrk/paintAll/ensureVisible`, `snapshot/pushUndo/afterEdit/selText/collapse/clampSel/
insertText/deleteSel/typeChar/newline/backspace/del/deleteWordRight/indentSel/lineRange/toggleComment/duplicateLines/
moveLines/deleteLines/insertLine/selectLine/runLineCmd/wordBoundary/moveH/moveV/moveHome/moveEnd/moveWord/page/selectAll/
selectWordAt/undo/redo/posFromEvent`, `lastClick`, listener `pointerdown/focus/blur/keydown/copy/cut/paste`, `focus`,
dan fungsi find yang membaca `active/ord/head/surface`: `fLower, fSelIdx, fDisplayIdx, fSetCount, fPaint, fButtons,
fRecompute, fSchedule, findOnRender, findOnPaint, fReveal, fSelect, fStep, fIncremental, fReplaceOne, fReplaceAll, fSeed,
fOpen, fClose, findKey`, dan `reveal`.

Alasan closure, bukan `class` dengan `this.`: badan fungsi ~1.000 baris yang sudah teruji tidak perlu ditulis ulang; V8
mengoptimalkan variabel closure sama baiknya dengan field; diff `git diff -w` hanya menunjukkan penggantian nyata.
Kekurangan: satu set closure per view (~90 fungsi x maks 4 view), diabaikan.

Objek view yang dikembalikan (kontrak ke modul dan `Engine`):
`{ id, host, surface, ta, get buf(), show(bufId, opts), clear(), focus(), relayout(), run(name), reveal(line,col),
 syncFromBuffer(), paintStatus(), find: { open, close, step, incremental, replaceOne, replaceAll, recompute, paint },
 destroy() }`.

### 3.2 DOM per view

Dibuat oleh `createView` di dalam `host` (elemen `.ed-body` milik grup): `.ed-surface` (scroll container, pengganti
`#editor-surface`, `position: relative; overflow: auto`) berisi `.ed-notice` (per view, sticky seperti sekarang),
`.code`, `textarea.ed-input` (`aria-label="Editor group N"`), `.metric-probe`. `findLayer`, `selLayer`, `caretEl` tetap
anak `.code` seperti `renderAll` hari ini. Tombol tutup notice ditangani di engine (per view, `st.noticeOff = true`).
`createView` hanya dipanggil setelah `host` terpasang di DOM dan terlihat (bukan `display:none`/layar welcome); fungsi ini
berakhir dengan `measure()` agar `cw/ch` view baru valid. `Split` memanggil `Engine.relayout()` (rAF) setelah menyisipkan atau
menghapus grup, karena lebar grup lain berubah.

### 3.3 Empat penggantian mekanis di badan yang dipindah

| Dari | Ke | Jumlah (grep) |
|---|---|---|
| `buf.sel` / `active.sel` | `st.sel` (ViewState view ini) | 29 |
| `buf.goalCol` / `active.goalCol` | `st.goalCol` | dalam kelompok di atas |
| `buf.lineEls` | `lineEls` (variabel closure view) | `paintCur`, `tokElAt`, `renderAll` |
| `buf.scrollTop` | `st.scrollTop` | `show` |

`snapshot(buf)` menyimpan `st.sel`. `makeBuffer` kehilangan `sel/goalCol/scrollTop/lineEls`, mendapat `sel0` (caret awal
dari `spec.caret`), `rev: 0`, `toksRev: -1`, `vs: new Map()`, `shadow: null`, `sigs: null`, `sigsRev: -1`.

### 3.4 Registry dan siklus hidup view

`const views = new Map()` (id -> view), `let activeView = null`. API baru di `Engine`:

| API | Perilaku |
|---|---|
| `createView(id, host)` | buat view; view pertama menjadi `activeView`. Id ganda: abaikan, return false. |
| `destroyView(id)` | lihat 3.6; idempoten. |
| `showIn(viewId, bufId, { from })` | tampilkan buffer di view; `from` = id view sumber untuk meng-clone `sel/scroll`. Return false bila view/buffer tidak ada (tidak melempar). |
| `clearView(viewId)` | view tanpa buffer (`active = null`), DOM `.code` dikosongkan. |
| `setActiveView(id)` | ganti `activeView`, pindahkan widget find, `paintStatus()` (memicu `Engine.onSel`). |
| `closeIn(viewId, bufId)` | hapus ViewState view itu untuk buffer itu (tab ditutup di grup itu). |
| `release(id)` | hapus buffer dari registry; ditolak bila ada view yang sedang menampilkannya. Dipanggil Split bila model tidak punya pemegang lagi. |
| `isDirty(id)` | `buffers.get(id)?.dirty`, untuk id `SAMPLES` yang belum dibuat: `!!SAMPLES[id].dirty`. |
| `onDirty = (id, dirty) => {}` | callback; app.js/split.js memperbarui semua tab ber-id itu. |
| `onFocusWanted` | tidak ada; fokus grup ditangani `split.js` lewat `focusin` (bagian 8). |

Kompat lama tetap ada (bagian 11). `activeId` = id buffer di `activeView` atau `null`.

### 3.5 Umur buffer (shared Buffer registry)

Pemegang buffer = jumlah tab ber-id itu di seluruh grup (model `groups.js`: `holders(m, id)`). `Split.closeTab` melakukan:
model `closeTab` -> `Engine.showIn/clearView` untuk tab pengganti -> `Engine.closeIn(gid, id)` -> bila `holders === 0`
maka `Engine.release(id)`. Dengan begitu: tidak ada kebocoran buffer (lebih baik dari sekarang), dan `Engine.open` tidak
akan menimpa buffer yang ditampilkan. `Engine.open(id, ...)` menimpa hanya bila tidak ada view yang `cur === buf`
(perilaku lama untuk jalur restore/reopen), jika tidak mengembalikan false tanpa mengubah apa pun.
Perubahan perilaku: kode lama menampilkan ulang buffer bila `activeId === id`; `Engine.open` baru TIDAK pernah menampilkan
buffer. Jalur restore (`restoreSession`) dan reopen wajib memanggil `Split.openTab`/`Split.activate` sesudah `Engine.open`
agar buffer tampil di view grupnya.
Catatan: tab latar (tidak pernah ditampilkan di grupnya) tidak punya ViewState; itu sebabnya `release` memakai model,
bukan `buf.vs.size` atau `buf.shown`.

ViewState baru untuk (view, buffer): clone dari `from` bila diberikan, selain itu salinan `buf.sel0` yang di-`clampSel`
(posisi awal bisa kedaluwarsa bila buffer sudah diedit view lain; di-clamp, bukan dipetakan).

### 3.6 Pembersihan `destroy()` (memori datar)

Semua listener view (pada `codeEl`, `ta`, `surface`, `window` untuk drag seleksi) didaftarkan dengan
`{ signal: ac.signal }` dari satu `AbortController` per view; `destroy()` memanggil `ac.abort()`, membatalkan `F.timer`/`F.raf`
bila `F.view === this`, menghapus entri `buf.vs` view ini di semua buffer, `lineEls.length = 0`, `codeEl.replaceChildren()`,
`host.replaceChildren()`, `views.delete(id)`. Bila widget find sedang menjadi anak host yang dihancurkan, ia dipindah dulu ke
`#app` (rumah sementara, tersembunyi oleh kelas) sebelum DOM dihapus, lalu `setActiveView` ke grup baru memindahkannya.
Drag seleksi aktif saat destroy: handler `move/up` dihapus oleh `abort()`; tambahan `pointercancel` dan `lostpointercapture`
menutup drag seleksi (celah di kode lama). Tidak ada `ResizeObserver` di engine (metrik bergantung font, bukan
ukuran kontainer), jadi tidak ada observer untuk dilepas.

### 3.7 Jalur cepat satu grup (tidak boleh regresi)

Penambahan di jalur ketukan hanya: `buf.rev++` dan `if (buf.shown > 1) syncOthers(...)` di `afterEdit`; satu
perbandingan `v === activeView` sebelum `Engine.onSel` di `paintAll`; `if (!buf.dirty) { buf.dirty = true; Engine.onDirty?.(...) }`
mengganti `tabEl(...).classList.add`; pada `renderAll`, tokenisasi dilewati bila `buf.toksRev === buf.rev` (hanya
mempercepat). `renderAll()`, `paintAll()` urutan dan isinya sama. `buf.shown === 1` untuk kasus default sehingga `syncOthers`
tidak pernah jalan, `shadow/sigs` tidak pernah dibuat.

## 4. Layout grup

### 4.1 Struktur data (`groups.js`, murni)

```
Model = { groups: [{ id: 'g1', tabs: [pathId], active: pathId|null }], activeGroup: 'g1',
          dir: 'h'|'v', ratios: [number], seq: 2 }
```
`ratios` sejajar `groups`, jumlah 1, tiap elemen > 0. Id grup stabil selama sesi proses (`'g' + seq++`), tidak disimpan
di sesi (sesi memakai indeks). Konstanta: `MAX_GROUPS = 4`, `MIN_W = 240`, `MIN_H = 160` (tinggi editor yang terpakai = 160 - `--h-tabs` - `--h-breadcrumb`, kira-kira 100 px), `RESIZER_PX = 4`.

Keputusan "Split Down": **layak dan murah, dengan batasan satu sumbu global.** Pohon penuh (split bersarang) ditolak: ia
melipatgandakan kode hit-test, resizer, serialisasi, dan fokus untuk nilai yang tidak diminta. Dengan satu sumbu, `dir`
satu flag CSS (`flex-direction`) dan semua matematika resizer identik untuk kedua sumbu (dimensi diganti lebar/tinggi).
Aturan: `Split Right` memakai sumbu `h`, `Split Down` sumbu `v`. Bila ada >= 2 grup dan sumbu perintah berbeda dari `dir`,
perintah ditolak dengan notice "Layout is horizontal/vertical; use Toggle Layout Orientation". Dengan 1 grup, perintah
menetapkan `dir`. `Toggle Layout Orientation` membalik `dir` untuk semua grup (rasio tetap).

### 4.2 Fungsi murni (semua diuji Node)

`newModel()`, `holders(m,id)`, `findTab(m,id)` -> `[gid]`, `allIds(m)`, `totalTabs(m)`, `openTab(m,gid,id,{index,activate})`,
`activateTab(m,gid,id)`, `setActiveGroup(m,gid)`, `closeTab(m,gid,id)` -> `{ next, collapsed, newActiveGroup }`,
`moveTab(m,fromGid,toGid,id,index)` -> `{ collapsedFrom, merged }`, `splitGroup(m,gid,dir)` -> `{ gid }|{ error }`
(duplikat tab aktif; `error: 'max'|'axis'|'empty'`), `splitWithTab(m,fromGid,id,dir)` (drag ke tepi; grup baru di
ujung), `closeGroup(m,gid)` (gabung tab ke tetangga kiri, selain itu kanan, tanpa duplikat; tab aktif tetangga tetap),
`removeGroup(m,gid)` (rasio grup dibuang diberikan ke tetangga), `cycleGroup(m,d)`, `groupAt(m,n)`, `rekey(m,old,new)`
(dedupe per grup), `closeUnder(m,path)` (prefix per komponen: `/a/foo` tidak cocok `/a/foobar`) -> `{ removed:[{gid,id}],
collapsed:[gid] }` (grup terakhir tidak runtuh), `pruneMissing(m, existsSet)`, `toggleDir(m)`.
Layout: `equalRatios(n)`, `normalizeRatios(r)`, `capacity(totalPx, dir)` = `clamp(floor((total+R)/(min+R)), 1, 4)`,
`resizeBoundary(sizesPx, i, deltaPx, minPx)` (menggeser batas antara grup `i` dan `i+1`, hanya dua grup itu berubah,
dijepit ke `minPx`, jumlah tetap), `ratiosFromPx(sizes)`, `clampRatios(r, totalPx, minPx)` (bila tidak muat, samakan).
Sesi: `toSession(m)` dan `fromSession(raw)` (bagian 9). Interaksi drag: `insertIndex(mids, x)` (indeks sisip dari titik
tengah tab) dan `edgeZone(rect, pt, dir, px)` (true bila titik berada di `px` terakhir sumbu layout).

Aturan runtuh (R3): `closeTab` yang mengosongkan grup ketika `groups.length > 1` memanggil `removeGroup`; grup aktif
pindah ke tetangga kiri (atau kanan bila grup pertama), tab aktif tetangga dipertahankan. Grup terakhir tidak pernah runtuh
(boleh kosong: `.no-buffer`, perilaku Tauri sekarang).

### 4.3 DOM dan CSS

`index.html`: `tabbar`, `breadcrumb`, `#editor-surface`, dan `#ed-notice` (baris 316-349) diganti satu
`<div id="groups" class="groups" data-dir="h"></div>`; widget find tetap elemen yang sama tetapi dipindah dari anak
`.workspace` menjadi anak `#app` (rumah) dan dipasang ulang ke `.ed-body` grup aktif oleh engine. Isi tab statis mock
dihapus; `app.js` mengisi tab mock lewat `Split` (bagian 12). Struktur yang dibangun `split.js`:

```
#groups.groups[data-dir]
  section.egroup[data-g][style=--gr:<rasio>]            grid rows: var(--h-tabs) var(--h-breadcrumb) minmax(0,1fr)
    .tabbar[role=tablist]   .breadcrumb   .ed-body (position:relative; overflow:hidden; min-height:0)
  .gresizer[role=separator][tabindex=0][aria-orientation]   (di antara dua grup)
  .drop-ind[hidden]                                          (satu overlay indikator drop)
```
Aturan `layout.css` yang diubah (nomor baris saat ini): `.workspace` rows (baris 77, 88) menjadi
`minmax(0,1fr) auto auto`; `.tabbar/.breadcrumb` grid-area 1/1 dan 2/1 tetap valid (kini anak `.egroup`);
`#editor-surface,.settings-view,.welcome-view {grid-area:3/1}` menjadi `#groups,.settings-view,.welcome-view {grid-area:1/1}`;
`.resizer-h` 2/1, `.panel` 3/1; `.app:not(.panel-open) .workspace` rows `minmax(0,1fr) 0 0`; selector settings/welcome
(baris 81, 91-109) menyembunyikan `#groups` (bukan tiga elemen terpisah); zen (baris 119-137) menyembunyikan `.gresizer` dan
menambahkan `.egroup:not(.focused)` ke aturan runtuh di bawah. `components.css`: `#editor-surface` (baris 438) menjadi
`.ed-surface`; `.app.no-buffer #editor-surface` (baris 946) menjadi `.app.no-buffer .ed-surface`; `.find-widget`
(baris 887-903) dari `grid-area` menjadi `position:absolute; top:0; right:0` dengan margin yang sama (di dalam `.ed-body`);
aturan `.app.zen .find-widget {grid-area:1/1}` dihapus. Tambahan baru: `.groups`, `.egroup`, `.gresizer`, `.drop-ind`,
`.egroup.collapsed`, `.tab.dragging`, dan isyarat fokus `.egroup:not(.focused) .tab.active::after { background: var(--border-strong) }`
dan `.egroup:not(.focused) .sel-rect { opacity: .6 }`. Hanya `var(--...)` yang sudah ada (tidak ada token baru, jadi
`tools/contrast.js` tidak terpengaruh).

```
.groups { display:flex; min-width:0; min-height:0; overflow:hidden }
.groups[data-dir=h] { flex-direction:row }  .groups[data-dir=v] { flex-direction:column }
.egroup { flex: var(--gr,1) 1 0; min-width:240px; min-height:0; display:grid; ... }
.groups[data-dir=v] .egroup { min-width:0; min-height:160px }
.egroup.collapsed { flex:0 0 0; min-width:0; min-height:0; overflow:hidden; visibility:hidden }
```
`.collapsed` (dipakai Zen dan Maximize) menjaga kotak tetap ada dengan ukuran 0 sehingga `scrollTop` surface tidak hilang
(`display:none` mereset offset scroll); `measure()` sudah menjaga `r.width > 0`.

Kapasitas: `Split` menolak split bila `groups.length + 1 > capacity(groupsRectSize, dir)` (notice
"Not enough room for another group"). Pada restore sesi, grup berlebih dari kapasitas digabung ke grup terakhir yang
muat. Bila jendela menyusut sesudahnya, `.groups` `overflow:hidden` memotong (minimum jendela 900 px dengan sidebar
terbuka menampung 2 grup; diterima dan dicatat di gotchas).


### 4.4 Tanda tangan fungsi murni (kontrak untuk implementasi dan uji)

```
diffRange(prev, next)            -> null | { start, prevEnd, nextEnd }   // array elemen; null = identik; prefix/suffix dengan ===
mapLine(y, ch)                   -> number            // y<start tetap; y>=prevEnd -> y+(nextEnd-prevEnd); di dalam -> min(y, nextEnd-1) (>=0)
mapSel(sel, ch, lines)           -> sel baru yang valid (baris/kolom di-clamp ke lines)
lineSig(line, toks, lvl, laggy)  -> string
openTab(m, gid, id, { index = -1, activate = true }) -> m   // index -1 = tambah di akhir; id sudah ada di grup: hanya aktifkan
moveTab(m, fromGid, toGid, id, index = -1) -> { m, collapsedFrom: bool, merged: bool }   // -1 = akhir
closeUnder(m, path)              -> { m, removed: [{ gid, id }], collapsed: [gid] }      // id (path), bukan elemen DOM
dropTarget({ tabbars: [{ gid, rect, mids:[x] }], bodies: [{ gid, rect }], groups: rect, dir, fromGid, canSplit, edgePx = 56 }, { x, y })
                                 -> null | { kind: 'tab', gid, index } | { kind: 'body', gid } | { kind: 'edge' }
                                 // rect = { left, top, right, bottom }; urutan evaluasi: tabbars, edge, bodies
                                 // 'edge' hanya bila canSplit; 'body' null bila gid === fromGid
clampOnShown(m, sizePx, dir)     -> { m, merged: bool }   // sizePx <= 0: no-op; satu-satunya pemilik klem kapasitas (di groups.js)
fromSession(raw)                 -> { groups:[{tabs,active}], activeGroup, ratios, dir }   // tak pernah melempar
toSession(m)                     -> objek v2; semua angka finite (rasio non-finite -> equalRatios)
Split.init({ crumbsFor(id) -> [string], onChange(), onNotice(msg) })
```
`mapSel` menerima `lines` agar clamp kolom benar tanpa membaca buffer global. `Split.openTab(id, name, { gid, index, activate })`
default grup aktif, `index = -1`.

## 5. Sinkronisasi view atas buffer bersama

### 5.1 Alur satu edit

1. View asal menjalankan kode edit lama; `pushUndo` -> mutasi `buf.lines` -> `afterEdit()`.
2. `afterEdit`: `buf.rev++`, `dirty` + `Engine.onDirty`, `renderAll()` (retokenisasi `buf.toks`, `toksRev = rev`) dan
   `paintAll()` seperti sekarang; lalu, hanya bila `buf.shown > 1`, `syncOthers(buf, originView)`.
3. `syncOthers`: (a) `ch = diffRange(buf.shadow, buf.lines)` (prefix/suffix per elemen `===`), `buf.shadow = buf.lines.slice()`;
   (b) untuk setiap `[vid, st]` di `buf.vs` selain asal: `st.sel = mapSel(st.sel, ch)`, `clampSel` versinya; `st.goalCol = null`;
   (c) untuk setiap view lain dengan `cur === buf`, tandai stale dan jadwalkan satu `requestAnimationFrame` bersama.
4. rAF flush: untuk tiap view stale `syncFromBuffer()`:
   `next = ensureSigs(buf)` (`lineSig` per baris dari `buf.toks` dan level indent, dihitung sekali per `rev`);
   bila `v.sigs === null` -> `renderAll()` penuh sekali; selain itu `plan = diffRange(v.sigs, next)`; `null` = tidak ada
   perubahan DOM; jendela > 400 baris atau `lineEls.length !== v.sigs.length` -> `renderAll()` penuh; selain itu patch:
   hapus `lineEls[start..prevEnd)`, bangun elemen baru untuk `[start..nextEnd)` dengan potongan kode sama dengan
   `renderAll` (diekstrak jadi `buildLine(y, prevLevel)`, dipakai kedua jalur), sisipkan; bila `nextEnd-prevEnd !== 0`
   nomor baris `[nextEnd..)` ditulis ulang (`ln.textContent`, `dataset.ln`). Lalu `v.sigs = next`, `paintAll(false)`
   (kursor/seleksi/bracket milik view itu; `Engine.onSel` tidak terpanggil karena bukan `activeView`) dan, bila
   `F.view === v`, `fSchedule()`.
5. Buffer `laggy` (> 2.000 baris): flush ditunda 120 ms debounce, bukan per frame.
6. `buf.shown` = jumlah view dengan `cur === buf` (bukan `vs.size`; `vs` menyimpan ViewState usang dari view yang pernah
   menampilkan buffer lalu pindah). `shown` naik di `showIn` dan turun di `showIn` (buffer lain), `clearView` dan `destroy`.
   `shadow` dan `sigs` dibuat saat `shown` naik 1 -> 2 dan di-`null`-kan saat turun 2 -> 1; `renderAll` meng-`null`-kan
   `v.sigs` bila `buf.shown === 1`, sehingga jalur satu view tidak pernah menghitung signature. ViewState usang di `vs`
   tidak ikut `mapSel` kecuali view itu menampilkan buffer; entri usang dipetakan ulang secara lazy di `showIn`
   (hanya di-`clampSel`, seperti 3.5). Edit saat `shown === 1` tidak menyentuh `vs` sama sekali.

`lineSig(line, toks, lvl, laggy)` = `lvl` (kecuali laggy) + `|` + gabungan `cls:text` token. Level indent baris kosong
bergantung `prevLevel`, jadi `lvl` ikut signature supaya perubahan kelas `indN` terdeteksi. Perubahan token jauh di luar
jendela edit (mis. `/*` membuka komentar) terdeteksi karena diff dilakukan pada signature, bukan pada teks baris.

### 5.2 Semantik per view

| Hal | Aturan |
|---|---|
| Undo/redo | Satu stack per buffer, bersama. `undo()` di view B membalik edit terakhir siapa pun. Snapshot menyimpan `sel` view asal; `undo/redo` menerapkan `sel` itu (di-clamp) hanya ke view yang memanggil; view lain dipetakan lewat `syncOthers`. Kunci koalesensi `pushUndo('type')` diberi awalan id view (`${viewId}:type`) supaya ketukan bergantian dua view tidak menyatu. |
| Dirty | Satu flag per buffer; titik modified muncul di setiap tab ber-id itu (`onDirty` -> semua `.tab` dengan `data-tab`). |
| Seleksi/caret | Per view (`ViewState`). Edit view lain memetakan posisi lewat `mapSel`: baris `< start` tetap, `>= prevEnd` bergeser `nextEnd-prevEnd`, di dalam jendela dijepit ke baris terdekat di jendela baru, kolom di-clamp. |
| Scroll | Per view; edit view lain tidak mengubah `scrollTop` (tidak mengikuti pergeseran baris; diterima). |
| Bracket match (`.brkt`) | Per view (`brkEls` di closure), dihitung dari caret view itu; view mirror memanggil ulang `paintBrk` setelah patch. Dilewati bila `laggy`. |
| Baris aktif (`.cur`) | Per view. Grup tidak fokus: caret `.off` (sudah lewat `blur`), seleksi redup (`opacity .6`). |
| Find highlight | Hanya di view aktif (`F.view`); view lain `findLayer` kosong. |
| Guard file besar | Atribut buffer (`laggy`, `readOnly`, `notice`) dibagi; `noticeOff` per view. Tombol `readOnly` menolak edit di semua view (guard keydown yang sama). |
| Perubahan bahasa (`rekey`) | `toksRev = -1`, semua view yang menampilkan buffer `renderAll()` + `paintAll(false)`. |

## 6. Resizer

Satu `.gresizer` di antara tiap pasang grup (elemen `div`, `flex:none`, 4 px pada sumbu layout, area klik diperluas
oleh `::after inset:-3px` seperti `.resizer`; kursor `col-resize`/`row-resize`; hover `var(--accent-dim)` seperti
`.resizer-v::before`). Drag: `pointerdown` (tombol 0) -> `setPointerCapture`, ukur px aktual semua grup dengan
`getBoundingClientRect`, `body.dragging[data-drag=col|row]`; `pointermove` -> `resizeBoundary(sizes, i, delta, MIN)` lalu tulis
`--gr` = ukuran/total tiap grup (flex-grow), tanpa `renderAll` (metrik font tidak berubah); `pointerup`/`pointercancel`/
`lostpointercapture` -> bersihkan, simpan rasio ke model, `scheduleSessionSave()`. `dblclick` dan `Enter` pada resizer
terfokus: `equalRatios`. Keyboard: `tabindex="0"`, `role="separator"`, `aria-orientation`, `aria-valuenow` (persen grup
kiri), `ArrowLeft/Right` (atau `Up/Down` di sumbu `v`) menggeser 16 px, `Shift+Arrow` 64 px, memakai `resizeBoundary` yang sama.
Urutan Tab/Shift+Tab mengikuti urutan DOM: tab bar grup 1 (tab tidak fokusable, sama seperti sekarang) -> editor grup 1
(`ta`) -> resizer 1 -> editor grup 2 ... Karena `Tab` di editor menyisipkan indentasi (handler keydown engine), perpindahan
antar grup lewat keyboard disediakan oleh `F6`/`Ctrl+1..4`. Keputusan aksesibilitas resizer: karena Tab di editor menyisipkan
indentasi, resizer praktis tidak terjangkau lewat Tab dari editor. Jalur keyboard yang dipilih: perintah palette
"Increase Group Size" / "Decrease Group Size" (`growGroup`, `shrinkGroup`) yang menggeser batas akhir grup aktif (batas awal
bila grup terakhir) sebesar 64 px lewat `resizeBoundary` yang sama, dengan clamp min 240 px dan simpan sesi. Atribut
`tabindex=0`/ARIA/Arrow pada resizer tetap ada untuk fokus lewat klik atau Tab dari luar editor (tab bar/status). F6 tidak
melewati resizer.

## 7. Drag and drop tab (pointer events)

HTML5 DnD ditolak: opsi window Tauri `dragDropEnabled` mengintersepsi DnD di sebagian platform (Windows) dan perilaku
`webkit2gtk` tidak dapat diverifikasi di sini. Pointer events identik di semua platform dan dapat diuji Playwright.
`split.js` memasang `pointerdown` per tab (tombol 0, bukan `.tab-close`): catat `{gid,id,x,y}`; setelah gerak > 5 px mulai drag:
`setPointerCapture`, `body.dragging[data-drag=tab]`, kelas `.tab.dragging` (opacity), satu `AbortController` untuk listener
`pointermove/pointerup/pointercancel/keydown(Escape)/blur`. `.drop-ind { pointer-events: none }` (indikator tidak boleh menjadi hasil `elementFromPoint`). Target dievaluasi BERURUTAN (yang
pertama cocok menang): (1) `.tabbar`, (2) `edgeZone`, (3) `.ed-body`. Zona tepi menang atas `.ed-body` grup terakhir yang
ditimpanya; geometri dihitung dari koordinat pointer terhadap rect `#groups` (fungsi murni `dropTarget`, diuji Node), bukan dari
elemen yang ditimpa, hanya `.tabbar`/`.ed-body` yang dicari lewat `elementFromPoint`:

| Titik di | Hasil (`drop`) | Indikator `.drop-ind` |
|---|---|---|
| `.tabbar` grup G | `moveTab(from, G, id, insertIndex(mids, x))` (sama grup = reorder) | garis vertikal 2 px `var(--accent)` di celah tab |
| `.ed-body` grup G (bukan G asal) | `moveTab(from, G, id, end)` | kotak `var(--accent-soft)` menutupi `.ed-body` |
| `edgeZone` 56 px ujung sumbu `#groups` | `splitWithTab(from, id, dir)` bila `groups < MAX` dan muat `capacity` | strip `var(--accent-soft)` 40% di ujung |
| lainnya / Escape / pointercancel | batal, tidak ada perubahan | disembunyikan |

Guard: menjatuhkan satu-satunya tab dari satu-satunya grup ke tepi = tidak ada indikator (hasil akan no-op). Setelah drag,
`click` yang menyusul ditelan (`suppressClickUntil = performance.now()+50`). Tab yang di-render ulang saat drag tidak
memengaruhi drag karena state drag menyimpan `gid/id`, bukan elemen. Tab ber-id sama sudah ada di grup tujuan:
tab sumber dihapus, tab tujuan diaktifkan (tanpa duplikat). Sumber kosong dan `groups > 1`: runtuh.

## 8. Model fokus

Tepat satu grup aktif (`m.activeGroup`) dan satu `Engine.activeView` dengan id sama. `split.js` memasang pada tiap `.egroup`
listener `pointerdown` (capture, sehingga klik tab bar juga mengaktifkan grup) dan `focusin` -> `Split.setActiveGroup(gid)`;
no-op bila sudah aktif (mencegah ping-pong). `setActiveGroup`: update model, kelas `.focused`, `Engine.setActiveView(gid)`,
turunkan `state.activeTab`, panggil `opts.onChange()` (app.js: `apply()`, `restoreTreeMarks()`, `scheduleSessionSave()`).
`Engine.focus()` memfokuskan `ta` view aktif. Fokus dipulihkan setelah palette dan terminal lewat jalur yang sama
(`Engine.focus()`; `restoreFocus` terminal tidak berubah). Pembuatan grup baru memfokuskannya. Runtuh grup: fokus ke
tetangga (4.2) lalu `Engine.focus()`. `setActiveGroup` saat Maximize aktif memindahkan flag maximize ke grup baru (grup lama menjadi `.collapsed`, grup baru dibuka)
sebelum `Engine.focus()` (dipanggil di rAF, setelah kelas dihapus), sehingga `ta.focus()` tidak pernah menyasar grup
`visibility:hidden`. Zen mengikuti `.focused` lewat CSS, jadi pindah fokus otomatis memindahkan grup yang terlihat; `Engine.focus()`
di rAF juga. Perintah fokus: `F6`/`Shift+F6` siklus, `Ctrl+1..4` ke grup N (abaikan bila N > jumlah).

### Widget find

Satu elemen `#find-widget`, satu `F`. `Engine.setActiveView` memindahkan elemen dengan `host.appendChild(fwEl)` (listener
dan nilai input utuh), membersihkan `findLayer` view lama, menetapkan `F.view`, dan bila `F.open` memanggil `recompute()`
view baru (matches dihitung untuk buffer baru; `F.buf !== active` sudah menjadi pemicu di `findOnRender`). Query, opsi,
isi replace, dan anchor dibagi. Replace/Replace All/step bekerja pada `F.view` (selalu view aktif). `fSeed` memakai seleksi
view aktif. Edit dari view lain pada buffer yang sama menjadwalkan `fSchedule` lewat patch (5.1 langkah 4). Hanya satu
timer/raf karena hanya satu `F.view`; saat ganti view, `clearTimeout(F.timer)`.

## 9. Sesi

Skema baru (JSON, `version: 2`), field lama dipertahankan:
```
{ "version": 2,
  "tabs": [...],            // tab grup AKTIF (agar binary lama masih menampilkan sesuatu yang masuk akal)
  "activeTab": 0,           // indeks di atas
  "groups": [ { "tabs": ["/abs/a.rs"], "active": 0 }, ... ],
  "activeGroup": 0,
  "ratios": [0.5, 0.5],
  "dir": "h" }
```
`fromSession(raw)` (murni, tak pernah melempar) bekerja dalam urutan tetap: (1) dari array mentah, ubah `active` menjadi PATH
(`tabs[active]` bila valid) dan `activeGroup` menjadi OBJEK grup (`groups[activeGroup]` bila valid); (2) filter (tab non-string,
dedupe per grup, grup kosong dibuang), gabung > 4 grup ke grup ke-4; (3) petakan balik: `active` = indeks path tadi di grup akhir
(fallback 0), `activeGroup` = indeks objek grup tadi (fallback 0; grup yang tergabung memetakan ke grup tujuan); (4) bila ada grup
yang dibuang atau digabung, `ratios` dibuang dan `equalRatios` dipakai. `pruneMissing` mengikuti aturan yang sama: `active` dijaga
lewat path, bila path hilang pilih tetangga (kanan, lalu kiri); grup kosong dibuang; ratios dibuang bila ada grup dibuang.
Aturan validasi: `groups` harus array tak kosong, tiap elemen objek dengan `tabs` array string non-kosong
(selain itu elemen dibuang), dedupe per grup, `active` integer di-clamp ke `[0, tabs-1]` (default 0), grup kosong dibuang, > 4 grup
digabung ke grup ke-4, `activeGroup` di-clamp, `ratios` dipakai hanya bila panjang sama jumlah grup akhir dan semua finite > 0
(dinormalisasi jumlah 1), selain itu `equalRatios`; `dir` selain `'v'` menjadi `'h'`. Tanpa `groups` (sesi lama):
satu grup dari `tabs` + `activeTab` (string non-kosong saja, `activeTab` di-clamp). Kegagalan apa pun = jatuh ke default yang
bersangkutan, tidak pernah melempar. `restoreSession` (app.js) membaca setiap path unik satu kali, `Engine.open` sekali,
lalu `Split.restore(desc, loadedSet)`: `pruneMissing`, grup yang menjadi kosong dibuang (rasio dinormalisasi ulang), minimal
satu grup. Boot dan view tertunda (aturan "pending view"): `state.screen` bernilai awal `'editor'` dan `apply()` berjalan sebelum `bootTauri()`
(app.js 1970-1971), jadi `#groups` terlihat saat `restoreSession`; ia tersembunyi hanya setelah kembali dari layar welcome/settings,
dan `showView` (app.js 144) serta `openTerminalPanel` (app.js 964) mengubah `state.screen` langsung tanpa `setScreen`. Karena itu tidak
ada hook di `setScreen`. Aturannya: (a) record grup punya `view: null` sampai `Split.ensureViews()` berjalan; (b) selama `view === null`,
`Split.openTab/activate/closeTab` hanya mengubah model dan DOM tab bar dan TIDAK memanggil `Engine.showIn/clearView`; (c) `ensureViews()`
idempoten: untuk tiap grup tanpa view, jika rect `#groups` > 0, memanggil `createView(gid, body)`, `showIn(gid, group.active)`, memulihkan
`st.scrollTop` (display:none mereset offset scroll surface) dan `measure()`; tidak melakukan apa pun bila rect 0; (d) `ensureViews()`
dipanggil di akhir `apply()` bila `state.screen === 'editor'` (semua jalur melewatinya, termasuk `showView` dan `openTerminalPanel`)
dan di `Split.init` untuk mock; (e) `clampOnShown` (satu kali, flag `clamped`) berjalan di panggilan pertama `ensureViews` dengan rect
> 0, sebelum `createView`; panggilan berikutnya tidak pernah menggabung grup lagi; setelah kembali dari settings,
`ensureViews` memanggil `Engine.relayout()` di rAF; (f) `Engine.showIn(...) === false` hanya menyebabkan tab dibuang dari model bila grup
punya view hidup (bagian 13), tidak pernah saat `view === null`. `Split.restore` membangun model dan DOM grup saja; E2 memanggil
`Split.openTab/activate` (aman karena aturan b) lalu `ensureViews()` terjadi lewat `apply()`.
Klem kapasitas tidak langsung disimpan: grup asli sesi disimpan di memori (`Split.savedGroups`) dan `toSession()` menulis grup asli
tersebut sampai pengguna melakukan operasi layout pertama (split, close group, move tab, resize, orientasi); ini mencegah jendela kecil
menghapus layout tersimpan secara permanen (4.3). Tab yang dibuka/ditutup tanpa mengubah struktur grup tetap tersimpan ke grup hasil klem
(`savedGroups` dibuang pada operasi layout pertama atau bila tab dibuka/ditutup pada grup yang tergabung).
File hilang dilewati seperti sekarang. `remap` (root kanonik beda) dipakai pada semua path grup.
`scheduleSessionSave` mengirim `Split.toSession()`; juga dipanggil setelah drag resizer, split, close, move, orientasi.

Rust (`lib.rs`, `SessionData`): field baru bertipe `serde_json::Value` dengan `#[serde(default)]`:
`groups: Value`, `active_group: Value`, `ratios: Value`, `dir: Value` (`rename_all = "camelCase"`; `Value::Null` bila tidak ada, dan
`skip_serializing_if = "Value::is_null"`). Alasan: `load_session` (lib.rs 341-347) memakai `serde_json::from_str(&raw).ok()`; field
bertipe ketat membuat SATU nilai buruk (`"active": -1`, `"ratios": [null]`, `"dir": 5`) menggagalkan seluruh struct sehingga `tabs` lama
ikut hilang. Dengan `Value`, Rust tidak pernah menolak field baru dan validasi dilakukan `fromSession` di JS (satu sumber). Field
lama `version/tabs/active_tab` tidak berubah. Ini juga menjaga `save_session` agar tidak membuang field baru. Sisi tulis: `toSession()`
menjamin semua angka finite (`JSON.stringify(NaN)` menjadi `null` dan akan membuat deserialisasi gagal diam-diam); rasio non-finite diganti
`equalRatios`, indeks dibulatkan ke integer >= 0. `load_session` tetap `Ok(None)` hanya untuk JSON yang bukan objek/rusak secara
sintaks. Uji `cargo test --lib`: (a) JSON lama v1 termuat dengan field baru `Null`; (b) JSON v2 round-trip (field baru terjaga);
(c) field tak dikenal diabaikan; (d) v2 dengan `ratios` sampah (`[null,"x"]`), `activeGroup: "x"`, `dir: 5` tetap mengembalikan
`tabs`/`activeTab`. Tidak ada command baru, jadi `capabilities/default.json` dan `generate_handler!` tidak berubah.

## 10. Pintasan keyboard: tabel konflik (diperiksa terhadap kode)

Jalur: `ta keydown` engine (rantai `findKey` ... `handled=false`) -> window `keydown` app.js (terminal gate paling awal; overlay
palette; pintasan app; `Alt+1..8`) -> window capture zoom (`zoomDir` hanya `+ = - _ 0`). Pintasan baru ditaruh setelah blok
overlay dan sebelum "file commands", dengan guard `state.screen === 'editor'`.

| Perintah | Pintasan | Bukti bebas | Terminal terfokus |
|---|---|---|---|
| Split Right | `Ctrl+\` (`e.code === 'Backslash'`, tanpa Alt/Shift) | engine keydown tak punya cabang `\`; app.js tak punya; `zoomDir` tak menyentuh | TIDAK di-passthrough: `Ctrl+\` di shell = SIGQUIT (0x1C), harus tetap milik shell |
| Move Tab to Next Group | `Ctrl+Shift+\` | engine: cabang `mod+shift` hanya `z`, `k`; app.js: `p z f s` | tidak di-passthrough |
| Focus Group 1..4 | `Ctrl+1..4` (`e.code` `Digit1..4`, tanpa Alt/Shift) | app.js hanya `Alt+1..8`; zoom hanya `Digit0`; engine `!mod` untuk karakter | Hanya `Ctrl+1` di-passthrough (satu baris di `passThrough`, uji di `termtest.js`); `Ctrl+2/3/4` TIDAK (di terminal `Ctrl+4` = 0x1C sama dengan `Ctrl+\` dan `Ctrl+2` = NUL, jadi tetap milik shell, konsisten dengan alasan `Ctrl+\`). Dari terminal, pakai `F6` (passthrough) lalu `Ctrl+N` |
| Focus Next / Previous Group | `F6` / `Shift+F6` | engine tidak menangani F6; `F3`/`F2` dipakai di tempat lain | di-passthrough (F6 jarang dipakai shell; satu-satunya jalan keluar keyboard ke grup dari terminal) |
| Split Down, Close Group, Toggle Maximize, Equalize, Toggle Orientation | palette saja | n/a | n/a |

Ditolak: `Ctrl+Alt+Arrow` (dicadangkan manajer jendela Linux), `Ctrl+PageUp/Down` (cabang `PageUp/PageDown` engine tidak
memeriksa `mod`, akan menggeser halaman), chord `Ctrl+K Ctrl+...` (tidak ada infrastruktur chord; `Ctrl+K` = palette).
Layout dengan `\` di AltGr (Jerman, Nordik): `e.code === 'Backslash'` plus `!altKey` membuat `Ctrl+\` tak terjangkau; didokumentasikan di README, gunakan palette "Split Editor Right" atau `F6`/`Ctrl+1..4`. Mac: `mod` mencakup Cmd (`Cmd+\`, `Cmd+1..4`), tetap lolos lewat aturan `meta` yang ada. Chip palette: `KB.linux/mac` mendapat
`splitRight`, `moveTab`, `focusNext`, `focusPrev`, `focusG1..4`. README dan palette dimutakhirkan.

## 11. Kompatibilitas API `Engine` dan seluruh call site

`terminal.js` tidak memanggil `Engine` sama sekali (grep: hanya `restoreFocus` opsi dari app.js dan `passThrough`). Perubahan
terminal.js: `passThrough` ditambah `Ctrl+Digit1` (tanpa Alt/Shift) dan `F6`/`Shift+F6` (aturan tunggal, `zoomDir` tidak berubah). `Ctrl+Digit2..4` dan `Ctrl+\` tetap milik shell.

| API | Perilaku baru | Call site (app.js) | Tindakan |
|---|---|---|---|
| `detectLang`, `langLabel` | sama | 34, 125 | tetap |
| `focus()` | `ta` view aktif | 138, 1351, 1570 | tetap |
| `show(id)` | = `showIn(activeView.id, id)` | 192 (`activateTab`) | diganti `Split` yang memanggil `showIn` |
| `open(id,name,lang,text,caret)` | daftar buffer; tidak menimpa buffer yang sedang tampil; tak auto-show | 251, 506, 1553 | tetap; 506 dan 1553 mengikuti urutan baru (buka dulu, lalu `Split.openTab`) |
| `setPath(id,path)` | `rekey` | 259 (`rekeyTab`) | tetap; `retabDom` -> `Split.retab` semua grup |
| `reveal(line,col)` | view aktif | 499, 510, 1488 | tetap (grup aktif sudah benar setelah `activateTab`) |
| `reset()` | kosongkan registry + semua view | 527, 1317 | ditambah `Split.reset()` (satu grup kosong) |
| `saveMany(path)`, `saveAll()`, `save()` | registry / buffer view aktif | 734, 1260, 1658, 1659, 1951-1957 | tetap; wrapper `Engine.save` memakai `Engine.activeId` |
| `rekey(old,new)` | satu buffer, semua view yang menampilkannya dirender ulang | 744 | dipanggil sekali per id unik |
| `closeUnder(path)` | buang buffer, `clearView` view yang menampilkannya, bersihkan `vs`; return id | 800 | tetap, lalu `Split.closeUnder(path)` |
| `find.open/close/next/prev/isOpen` | `F.view` = view aktif | 1273, 1274 | tetap |
| `run(name)` | view aktif | 1290 | tetap |
| `relayout()` | semua view: `measure(); paintAll(false)` | 1719, 1757, `document.fonts.ready` di engine | tetap |
| `dismissNotice()` | no-op kompat (notice per view ditangani engine) | 1917 | dihapus bersama blok `edNotice` |
| `onSel` | hanya dari `activeView` | 1947 | tetap |
| `activeId` | id buffer view aktif | 1953 | tetap |
| baru: `createView, destroyView, showIn, clearView, setActiveView, closeIn, release, isDirty, onDirty` | bagian 3.4 | `split.js` | baru |

Sisa referensi DOM-sebagai-model di `app.js` yang harus dipindah ke `Split` (nomor baris saat ini): 170 `tabById`,
173 `renderCrumbs` (`#breadcrumb` tunggal -> per grup), 183-195 `activateTab`, 200-214 `wireTab/closeTab`, 217-226
`closeTabForce`, 229-241 `ensureTab` (`.tabbar` tunggal), 244-252 `newUntitled`, 257-272 `rekeyTab/retabDom`, 275
`$$('.tab').forEach(wireTab)`, 495 `openPath` (cek tab ada), 526 dan 1966 `$('.tabbar').innerHTML=''`, 739-749 rename
(`$$('.tab').map`), 801 delete (`$$('.tab').filter(...closeTabForce)`), 1172 `openPaths` (Quick Open "Recent"), 1285
`closeTab` aksi (`$('.tab.active .tab-close')`), 1311 `resetState`, 1485-1487 klik hasil search mock, 1533-1558 sesi,
1661 `Ctrl+W`, 1978 scroll mock `.line[data-ln="24"]`. Selain itu: 1613 sakelar ligature (`$$('.code').forEach(style)`)
menjadi kelas `no-liga` pada `.app` + aturan CSS (view baru ikut otomatis); 1737 `closest('#editor-surface')` menjadi
`closest('.ed-surface')`; 1906-1917 blok `edNotice` + `engine:notice` dihapus (notice per view di engine) beserta
`edNotice.hidden` di `activateTab` (192) dan `openFolder` (528).

Fungsi app.js yang dipertahankan sebagai pembungkus tipis atas `Split` (supaya call site lain tidak berubah): `tabById(id)`
(tab milik grup aktif bila ada, selain itu tab pertama ber-id itu), `activateTab(id)` (aktifkan di grup aktif bila ada,
selain itu fokuskan grup yang memegangnya), `ensureTab(id,name)`, `closeTab(t)`, `closeTabForce(t)`, `renderCrumbs`,
`retabDom`. Aturan membuka file (R4), `openPath`: tab ada di grup aktif -> aktifkan; ada di grup lain -> fokus grup itu +
aktifkan; selain itu baca file -> `Engine.open` -> `Split.openTab(id, name)` di grup aktif. Berlaku sama untuk klik tree,
Quick Open (`runPal` -> `openPath`), hasil search (1486), git list. Split eksplisit duplikat tab (id sama di dua grup).
Dirty-close: `closeTab` meminta konfirmasi hanya bila `holders(id) === 1 && Engine.isDirty(id)`. `closeTab` mock browser menolak
bila `totalTabs <= 1`. Tauri: `totalTabs === 0` -> `setScreen('welcome')` (tetap).

## 12. Perintah dan palette

`ACTIONS` + `COMMANDS` (grup baru "Editor Groups"): `splitRight`, `splitDown`, `closeGroup`, `focusNextGroup`, `focusPrevGroup`,
`focusGroup1..4`, `moveTabNext`, `toggleMaximize`, `equalizeGroups`, `toggleOrientation`. Semua mengembalikan notice
(`showNotice`) pada penolakan, bukan galat: "Maximum of 4 editor groups", "Not enough room for another group", "Open a file
first", "Layout is horizontal; use Toggle Layout Orientation", "Exit Zen mode to change layout", "Nothing to move".
Perintah struktur diblokir di Zen. Toggle Maximize: kelas `.collapsed` pada grup lain, flag runtime (tidak disimpan); keluar dari
maximize atau grup baru membuka semua dan memanggil `Engine.relayout()` di rAF. Zen: grup `:not(.focused)` mendapat
`.collapsed` lewat CSS `.app.zen`. Mock browser: `Split.init` membuat grup 1 lalu app.js membuka tiga tab mock
(`main-rs`, `lib-rs`, `conf-json`; label dari `CRUMBS`), titik modified `lib-rs` dari `Engine.isDirty`.

## 13. Penanganan galat (konkret)

| Operasi | Kegagalan | Kelas | Hasil ke pemanggil | Log |
|---|---|---|---|---|
| `Split.split*` | max 4 / kapasitas / sumbu / grup kosong | dapat dipulihkan | `{error}` -> `showNotice` | tidak |
| `Engine.showIn` | view/buffer tak ada | bug internal | `false`; bila grup punya view hidup `Split` membuang tab dari model dan memberi notice; bila `view === null` (tertunda, 9) tidak melakukan apa pun | `console.warn` |
| `Engine.open` buffer sedang tampil | tolak | dapat dipulihkan | `false`; `openPath` lalu hanya mengaktifkan | tidak |
| `read_file` gagal di `openPath`/restore | tidak terbaca | dapat dipulihkan | tab dilewati (perilaku lama) | tidak |
| `saveBuf` gagal | I/O | dapat dipulihkan | promise reject; `dirty` dikembalikan + `onDirty(id,true)` (perilaku lama) | tidak |
| `fromSession` | field rusak (Rust meneruskan `Value`) | dapat dipulihkan | default per field, tak pernah melempar | tidak |
| `save_session` rejected | I/O | diabaikan | `.catch(() => {})` (lama) | tidak |
| Drag tab | target tidak valid, Escape, cancel | dapat dipulihkan | batalkan tanpa perubahan | tidak |
| Rename saat dua grup memegang file | `saveMany` gagal | dapat dipulihkan | rename batal (lama) | tidak |

Validasi input eksternal: `groups/tabs/active/activeGroup/ratios/dir` (bagian 9; semua opsional, tipe diperiksa, batas 4
grup, rasio finite > 0). Path tab yang tidak string/kosong dibuang. `id` tab tidak pernah dimasukkan ke selector
(`dataset.tab` dibandingkan di JS, seperti `tabById` sekarang). Teks nama tab lewat `textContent`/`esc`.

Penegak invarian: (1) "satu tab per (grup,id), >= 1 grup, tepat satu grup aktif, rasio jumlah 1" = `groups.js` (satu sumber,
diuji murni); (2) "buffer hidup selama ada pemegang tab" = `Split` (memanggil `Engine.release`) karena hanya model tahu tab
latar; engine menolak `release/open` yang membahayakan view hidup; (3) "min lebar" = `resizeBoundary` + CSS `min-width` (tabir
ganda: matematika benar, CSS mencegah overflow); (4) "satu `F.view`" = engine.

## 14. Edge case

Rename file yang terbuka di dua grup: `Engine.rekey` sekali, `groups.rekey` semua grup, `retab` semua tab; grup yang sudah punya
id tujuan mendedupe. Hapus folder: `Engine.closeUnder` lalu `Split.closeUnder` (grup yang jadi kosong runtuh kecuali yang
terakhir); tab pengganti diaktifkan lewat `showIn`. Save As untuk `untitled:N` saat path tujuan terbuka di grup mana pun:
dibatalkan (`Split.hasTab(p)`). Buka folder lain: `Split.reset()` (destroy semua view kecuali satu, model baru). Tab terakhir
Tauri ditutup: grup kosong + `.no-buffer`, `Engine.clearView`. Zoom/ukuran font: `relayout()` semua view; grup collapsed tetap
diukur (probe tidak bergantung ukuran kontainer). Buffer read-only (> 10.000 baris) di dua view: kedua view menolak edit.
Tema: hanya variabel CSS. Window kecil: bagian 4.3. Drag seleksi mouse lintas grup: `pointermove` window milik view asal,
berhenti saat `pointerup`/`cancel`.

## 15. Performa

Ketukan satu grup: jalur sama (3.7). Dua view atas satu buffer: view asal sama; view lain 1 patch per frame (jendela diff
biasanya 1 baris), dihitung O(n) perbandingan pointer string + O(token) pembangunan signature sekali per revisi; DOM disentuh
hanya pada jendela. Buka view kedua = biaya satu `renderAll` (sama dengan pindah tab sekarang). Memori: `shadow` dan `sigs`
hanya ada saat >= 2 view; `destroy()` (3.6). Pengukuran di e2e: hitung node DOM dan jumlah listener (bungkus
`addEventListener/removeEventListener`) sebelum dan sesudah 50 siklus split/close; harus kembali ke nilai awal.

## 16. Strategi uji

Murni, dapat diuji Node (`tools/`, tanpa npm; pola `termtest.js`: `require` file UMD):
- `tools/splittest.js` -> `groups.js`: openTab/activate/close/collapse (aturan runtuh, grup terakhir), moveTab (dedupe, reorder,
  runtuh sumber), splitGroup (max, axis, empty), splitWithTab, closeGroup (gabung kiri/kanan, tanpa duplikat), removeGroup (rasio
  ke tetangga), cycle/groupAt, rekey (dedupe), closeUnder (prefix per komponen), pruneMissing, holders/refcount, resizeBoundary
  (clamp min, jumlah tetap, properti acak), ratios/capacity/clampRatios, insertIndex/edgeZone, `toSession/fromSession` (sesi lama
  -> satu grup; tabs hilang; ratios rusak; > 4 grup; dir buruk; round-trip; tabs = grup aktif).
- `tools/synctest.js` -> `viewsync.js`: `diffRange`, `mapSel`, `lineSig`; uji properti dengan PRNG berbenih: edit acak (splice)
  lalu patch simulasi array signature harus sama dengan array target; posisi terpetakan selalu valid; edit di atas menggeser
  selisih tepat.
- `tools/termtest.js`: tambah assert passthrough `Ctrl+1` dan `F6` (benar), `Ctrl+2/3/4` dan `Ctrl+\` (salah).
- Tetap dijalankan: `node tools/contrast.js`, `node --check` semua JS yang berubah.
Tidak dapat diuji Node (butuh DOM): engine view, find attach, DnD, fokus. Itu lewat Playwright headless dengan backend Tauri
tiruan (pola `.agents/tasks/terminal/verification.md`): split/close/focus, edit di satu view tampil di yang lain, undo lintas
view, dirty dot di dua tab, find mengikuti fokus, rename/delete lintas grup, drag tab (mouse), resizer (drag, dblclick,
keyboard), persist sesi (reload), zoom/font, 8 tema, mock browser, hitungan listener/DOM. Rust: `cargo check -j4`,
`cargo test --lib -j4`. Yang tidak terverifikasi tanpa `cargo tauri dev` dicatat jujur di laporan akhir.

## 17. Migrasi bertahap (aplikasi memuat setelah tiap tahap)

1. **Murni**: `groups.js`, `viewsync.js` + tes Node. App tidak berubah.
2. **Engine -> pabrik satu view**: `createView('g1', surface)`, ViewState, `Engine.*` baru, `onDirty`, find per view dengan `F.view`.
   DOM lama (`#editor-surface`) tetap; hanya satu view. Perilaku identik.
3. **DOM `#groups` satu grup**: `split.js` membangun grup 1 dan tab bar; app.js memakai pembungkus `Split`; CSS dimigrasi;
   notice per view; kelas `no-liga`; selector wheel. Masih satu grup.
4. **Multi-grup inti**: sinkronisasi cermin LEBIH DULU (D1), lalu split/close/focus/move (D2), find attach, pintasan, palette, passthrough terminal.
5. **Resizer + sesi** (+ Rust dan tesnya).
6. **Drag tab**.
7. **Maximize/Zen/orientasi, dokumen, tes e2e**.

Setiap tahap diakhiri `node --check`, tes Node yang ada, dan muat di browser mock tanpa galat konsol.

## 18. Dokumen

README (fitur + tabel pintasan + daftar file), `TASKS.md` "Fase 7 - Split editor", steering `project.md` (struktur modul: tiga
file baru, `web/` tetap satu-satunya yang disematkan) dan `gotchas.md` (satu sumbu layout; `release` bergantung model;
`Engine.open` tidak menimpa; `.collapsed` bukan `display:none`; `Ctrl+\` milik shell; widget find dipindah sebelum destroy;
kapasitas lebar; ViewState di `buf.vs`; mock tab dibuat lewat `Split`).

## 19. Di luar cakupan

Split bersarang; drag file dari tree ke grup; sinkron scroll antar grup; diff view; render editor tervirtualisasi (tetap
seluruh baris seperti sekarang); render incremental pada view asal; tombol/ikon split di tab bar; menyimpan keadaan maximize.
## 20. Tanggapan terhadap review
Fungsi murni tambahan di `groups.js`: `dropTarget(rects, point)` (urutan tabbar, edgeZone, ed-body) dan `clampOnShown(m, size, dir)` (no-op bila `size <= 0`); keduanya diuji di `tools/splittest.js`.
1. Diterima: restore membangun model/DOM saja; kapasitas dan view ditunda ke `Split.ensureViews()` di akhir `apply()` (diganti di ronde 2) (bagian 9; tasks E2).
2. Diterima: urutan skrip tetap `viewsync, engine, groups, split, terminal, app`; `viewsync` ditambah di B4 (tasks B4, C1).
3. Diterima: assert termtest dipindah ke D5 (tasks).
4. Diterima: urutan tabbar, edgeZone, ed-body; `.drop-ind` `pointer-events:none`; `dropTarget` murni diuji (bagian 7; tasks F1).
5. Diterima: perintah palette `growGroup`/`shrinkGroup` sebagai jalur keyboard resizer (bagian 6; tasks E1).
6. Diterima: `setActiveGroup` memindahkan flag maximize sebelum fokus; Zen via CSS `.focused` (bagian 8; tasks D1, G1).
7. Diterima: `createView` berakhir dengan `measure()`, dipanggil setelah host terlihat; `relayout()` setelah sisip grup (bagian 3.2).
8. Diterima: B2 dipecah menjadi B2a/B2b/B2c (tasks).
9. Diterima: perubahan `Engine.open` dan kewajiban `Split.openTab/activate` pada restore didokumentasikan (bagian 3.5; tasks E2).

### Ronde 2 (design-review.json, 13 temuan, semua diterima)
1. HIGH: aturan view tertunda + `Split.ensureViews()` idempoten (bagian 9 a-f, 13; tasks C3, E2).
2. Premis salah dikoreksi; hook di akhir `apply()`, flag `clamped`, pemulihan scroll, relayout setelah settings (bagian 9 d-e).
3. Rust memakai `serde_json::Value` untuk field baru, uji sampah, `toSession` finite (bagian 9; tasks E3).
4. `fromSession`/`pruneMissing` memetakan lewat path/objek grup, ratios dibuang saat gabung (bagian 9; tasks A1, A3).
5. B4 memasang `Engine.onDirty` sementara di app.js; stage check titik dirty (tasks B4).
6. Blok tanda tangan 4.4; `clampOnShown` milik `groups.js` (bagian 4.4, 20).
7. `buf.shown` menggantikan `vs.size` (3.7, 5.1).
8. Passthrough hanya `Ctrl+1` dan `F6`; trade-off dinyatakan (bagian 10; tasks D5).
9. Urutan D1/D2 ditukar (tasks D1 sinkron cermin, D2 multi-grup; bagian 17).
10. Tasks D4/E1 ditambah Save As guard, relayout, chip grow/shrink.
11. `savedGroups` ditulis sampai operasi layout pertama (bagian 9).
12. `MIN_H = 160` (bagian 4.1).
13. Dokumentasi AltGr (bagian 10; tasks G3).
