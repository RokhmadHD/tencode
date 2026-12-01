# Fase 16 — Navigasi Simbol: Design

## 1. Overview

Fase 16 menambahkan fitur navigasi simbol di TenCode:

1. **Outline panel** — daftar fungsi/class/struct per file, klik untuk lompat
2. **Go to Symbol** (Ctrl+Shift+O) — palette mode symbol, filter dan lompat
3. **Go to Line** (Ctrl+G) — palette mode line number
4. **Navigasi riwayat** — Alt+←/→ untuk mundur/maju posisi caret
5. **Tab MRU** — Ctrl+Tab beralih antar tab terakhir diakses

Semua fitur tanpa dependency baru, tanpa LSP, menggunakan parser regex per bahasa.

## 2. Arsitektur

### 2.1 Symbol extraction

**Lokasi:** `web/lang.js` — tambahkan fungsi `Lang.symbols(text, langId)` per bahasa.

**Interface:**
```javascript
Lang.symbols = function(text, langId) {
  const parser = SYMBOL_PARSERS[langId];
  return parser ? parser(text) : [];
}
```

**Return type:**
```javascript
[
  { kind: 'function', name: 'foo', line: 10, col: 0, endLine: 15 },
  { kind: 'class', name: 'Bar', line: 20, col: 0, endLine: 45 },
  ...
]
```

**Kinds:** `function`, `class`, `struct`, `enum`, `interface`, `method`, `property`, `constant`, `variable`, `heading` (markdown), `section` (toml).

**Bahasa didukung:**
- JavaScript/TypeScript: `function`, `class`, `const`, `let`, `var`
- Rust: `fn`, `struct`, `enum`, `impl`, `trait`, `const`, `static`
- Python: `def`, `class`
- Go: `func`, `type`, `const`, `var`
- Java: `class`, `interface`, `enum`, `method`
- HTML: `<h1>-<h6>` sebagai `heading`
- Markdown: `#`, `##`, `###` sebagai `heading`
- TOML: `[section]` sebagai `section`
- CSS: selector blocks

### 2.2 Outline panel

**UI:** Panel di sidebar (di bawah tree), toggle dengan ikon atau palette.

**DOM:**
```html
<div id="outline-panel" class="panel" hidden>
  <div class="panel-header">
    <span>Outline</span>
    <button class="panel-close">×</button>
  </div>
  <div class="outline-body"></div>
</div>
```

**Isi:** Tree datar dari simbol file aktif, grup per kind, klik untuk lompat ke baris.

**Update:** Saat tab aktif berubah atau file disimpan, panggil `Lang.symbols()` dan render ulang.

### 2.3 Go to Symbol (Ctrl+Shift+O)

**Mekanisme:** Palette mode `symbols`.

**Data source:** `Lang.symbols(text, langId)` dari buffer aktif.

**Tampilan:**
```
fn foo (line 10)
class Bar (line 20)
struct Baz (line 30)
```

**Filter:** Fuzzy match nama simbol, filter kind dengan prefix `@` (misal `@fn foo`).

### 2.4 Go to Line (Ctrl+G)

**Mekanisme:** Palette mode `line`.

**Input:** Angka atau `angka:kolom`.

**Aksi:** Lompat ke baris (dan kolom opsional).

### 2.5 Navigasi riwayat (Alt+←/→)

**Model:** Stack posisi caret per root.

**Data:**
```javascript
state.navHistory = [];  // [{viewId, line, col, path}]
state.navIndex = -1;    // posisi saat ini di stack
```

**Trigger:**
- Navigasi eksplisit: Go to Symbol, Go to Line, klik tree, klik outline, palette file
- BUKAN: gerakan caret biasa, scroll, selection

**Alt+←:** Mundur ke posisi sebelumnya (navIndex--)
**Alt+→:** Maju ke posisi berikutnya (navIndex++)

**Batas:** Maks 100 entri, buang terlama saat penuh.

### 2.6 Tab MRU (Ctrl+Tab)

**Model:** Stack MRU (most recently used) per root.

**Data:**
```javascript
state.tabMRU = [];  // [path1, path2, ...]
```

**Update:** Saat tab diaktifkan, pindah ke depan stack.

**Ctrl+Tab:** Aktifkan tab sebelumnya di MRU.

**Ctrl+Shift+Tab:** Aktifkan tab berikutnya di MRU (reverse).

## 3. Integration points

### 3.1 File yang diubah

| File | Perubahan |
|------|-----------|
| `web/lang.js` | Tambah `Lang.symbols()` dan parser per bahasa |
| `web/app.js` | Outline panel, Go to Symbol/Line, nav history, tab MRU |
| `web/index.html` | DOM outline panel |
| `web/components.css` | Styling outline panel |

### 3.2 Palette modes baru

```javascript
PAL_MODES = {
  ...
  symbols: { ... },
  line: { ... }
}
```

### 3.3 Keyboard shortcuts

| Shortcut | Aksi |
|----------|------|
| Ctrl+Shift+O | Go to Symbol |
| Ctrl+G | Go to Line |
| Alt+← | Navigate back |
| Alt+→ | Navigate forward |
| Ctrl+Tab | Switch to previous tab (MRU) |
| Ctrl+Shift+Tab | Switch to next tab (MRU) |

### 3.4 Engine hooks

```javascript
Engine.onJump = (viewId, line, col) => { ... };  // dipanggil saat navigasi eksplisit
```

## 4. Edge cases

### 4.1 File tanpa simbol
- Outline kosong, pesan "No symbols found"
- Go to Symbol kosong

### 4.2 File besar
- Batasi ekstraksi simbol ke 10.000 baris pertama
- Simbol di luar batas tidak ditampilkan

### 4.3 Bahasa tidak didukung
- Outline kosong, pesan "No symbol parser for this language"
- Go to Symbol kosong

### 4.4 Navigasi history
- Jangan duplikat entri berturut-turut di posisi yang sama
- Reset index saat push baru (cabang dari history)

### 4.5 Tab MRU
- Tab tertutup dihapus dari MRU
- Tab baru ditambah ke depan MRU

## 5. Testing

### 5.1 Unit tests

Buat `tools/symboltest.js`:
- Parser simbol untuk tiap bahasa
- History push/pop
- MRU update

### 5.2 E2E tests

Buat `.agents/tasks/symbol-navigation/e2e.js`:
- Outline panel toggle dan lompat
- Go to Symbol filter dan pilih
- Go to Line valid dan invalid
- Navigate back/forward
- Ctrl+Tab MRU

## 6. Timeline

**Estimasi:** 2-3 hari kerja.

**Urutan:**
1. Hari 1: Symbol extraction + Go to Symbol/Line
2. Hari 2: Outline panel + navigasi history
3. Hari 3: Tab MRU + testing + docs

## 7. Success criteria

- [ ] Outline panel menampilkan simbol file aktif
- [ ] Go to Symbol (Ctrl+Shift+O) berfungsi
- [ ] Go to Line (Ctrl+G) berfungsi
- [ ] Alt+←/→ navigasi history bekerja
- [ ] Ctrl+Tab MRU bekerja
- [ ] Semua uji lulus
- [ ] Tidak ada regresi di fitur lain
