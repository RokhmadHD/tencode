# File Watcher & Auto-reload (Fase 14): design

File watcher memantau workspace root, mendeteksi perubahan file di luar editor, dan
memperbarui buffer bersih secara otomatis. Buffer dirty memunculkan dialog konflik.
Menggunakan crate `notify` 9.0 (baru, belum ada di `Cargo.toml`) dengan debounce 300 ms
dan rate limiting untuk mencegah flooding. Watcher dimulai saat root di-set, di-restart
saat root berubah, dan dihentikan saat app keluar. Tidak ada watcher di Zen mode atau
browser (TAURI null).

## Overview

Backend menjalankan satu watcher per workspace root (canonical path). Event filesystem
dikelompokkan per path, di-debounce 300 ms, dan dikirim ke frontend dalam batch melalui
event Tauri `watch://batch`. Frontend memproses batch: buffer bersih di-reload otomatis,
buffer dirty memunculkan notice dengan pilihan Reload/Keep.

Self-write suppression menggunakan dua mekanisme:
1. Frontend: timestamp check (event yang tiba < 500 ms setelah operasi internal diabaikan)
2. Backend: mtime comparison (event dengan mtime yang sama dengan write tercatat diabaikan)

Zen mode: watcher tetap berjalan, tapi frontend mengabaikan event. Saat keluar Zen,
`fullRescan()` memuat ulang semua buffer bersih yang terbuka.

## Verified integration points

### Backend (lib.rs)

- `WorkspaceRoot` struct (l.112): `struct WorkspaceRoot(Mutex<Option<PathBuf>>);`
- `pub fn run()` (l.124-182): builder dengan `.manage()`, `.on_window_event()`, `.invoke_handler()`, `app.run()`
- `RunEvent::Exit` (l.180-184): cleanup terminal via `kill_all_core(&s)`
- `WindowEvent::Destroyed` (l.128-133): cleanup terminal
- `invoke_handler` (l.135-170): daftar command saat ini
- `capabilities/default.json`: sudah punya `core:default`

### Frontend (app.js)

- `toggleZen()` (l.231): `state.zen = !state.zen; apply();`
- `state.zen`: flag Zen mode
- `TAURI` constant: null di browser, object di Tauri — guard untuk semua invoke
- `refreshGit()`: memanggil `git_changes` dan update tree dots + gutter baselines
- `showNotice(text)`: menampilkan toast di `.tree-toast`
- `reloadBranch(path)`: refresh satu cabang tree dari disk

### Frontend (engine.js)

- `Engine.reload(id, text)` (l.2794): mengganti teks buffer bersih, return `'reloaded'|'same'|'dirty'|'missing'`
- `Engine.dirtyIds()` (l.2789): mengembalikan array id buffer dirty yang punya path
- `Engine.onSaved` (l.2941): callback setelah `write_file` sukses — hook untuk suppression
- `Engine.onDirty` (l.2940): callback saat dirty state berubah
- `saveBuf(buf)` internal (l.2720): menyimpan buffer ke disk via `write_file`
- `Engine.saveAll()` (l.2737): menyimpan semua buffer dirty
- `Engine.saveMany(path)` (l.2745): menyimpan buffer di/under path sebelum rename

### Frontend (split.js)

- `Split.closeUnder(path)` (l.520): menutup semua tab di/under path di semua grup
- `Split.rekey(oldId, newId)` (l.513): mengubah id tab di semua grup
- `Split.tabIds()` (l.1051): `tabIds: () => G.allIds(M)`
- `Split.hasTab(id)`: cek apakah tab dengan id tertentu ada
- `Split.holders(id)`: jumlah grup yang memegang tab dengan id tertentu

## Crate `notify` dan konfigurasi

Menambah dependency baru di `src-tauri/Cargo.toml`:

```toml
notify = { version = "9.0", default-features = false, features = ["macos_fsevent"] }
```

- Versi 9.0: stabil terbaru (cargo search mengembalikan `notify = "9.0.0"`)
- `default-features = false`: tidak perlu semua backend, mengurangi compile time
- `macos_fsevent`: backend macOS (lebih stabil dari kqueue di 9.0)
- Backend Linux: inotify (otomatis terpilih tanpa feature flag khusus)

## Backend: struktur dan command

### State

```rust
struct WatchState {
    watcher: Mutex<Option<RecommendedWatcher>>,
    root: Mutex<Option<PathBuf>>,
    // Self-write suppression: (path, mtime) dari write terakhir
    written: Mutex<Vec<(PathBuf, SystemTime)>>,
}

impl WatchState {
    fn default() -> Self { ... }
}
```

### Event payload

```rust
#[derive(Serialize, Clone)]
struct WatchEvent {
    path: String,      // absolute path
    kind: String,      // "create" | "modify" | "remove"
}

#[derive(Serialize, Clone)]
struct WatchBatch {
    events: Vec<WatchEvent>,
    overflow: bool,    // true jika event melebihi MAX_EVENTS
}

#[derive(Serialize, Clone)]
struct WatchError {
    message: String,
}
```

### Konstanta

```rust
const DEBOUNCE_MS: u64 = 300;        // waktu tunggu setelah event terakhir
const EARLY_FLUSH_MS: u64 = 50;      // flush lebih cepat jika banyak event
const EARLY_FLUSH_COUNT: usize = 10; // threshold untuk early flush
const MAX_EVENTS: usize = 1000;      // batas event per batch
const MTIME_TOLERANCE_MS: u64 = 100; // toleransi perbandingan mtime
```

### Skip list

Watcher mengabaikan path yang matching pola berikut (relatif terhadap root):

```rust
fn should_skip(path: &Path, root: &Path) -> bool {
    let rel = path.strip_prefix(root).ok()?;
    let segs = rel.components().collect::<Vec<_>>();
    
    // Abaikan .git internals kecuali index dan HEAD
    if segs.get(0)?.as_os_str() == ".git" {
        let name = segs.last()?.as_os_str();
        return name != "index" && name != "HEAD";
    }
    
    // Abaikan direktori build/cache
    for seg in &segs {
        let s = seg.as_os_str().to_string_lossy();
        if s == "target" || s == "node_modules" || s == ".tencode" { return true; }
    }
    
    false
}
```

### Command: watch_start

```rust
#[tauri::command]
fn watch_start(
    state: State<'_, WatchState>,
    app: AppHandle,
    root: String,
) -> Result<(), String> {
    // 1. Stop watcher lama jika ada
    // 2. Validasi root adalah direktori yang valid
    // 3. Buat watcher baru dengan callback yang emit watch://batch
    // 4. Simpan watcher dan root ke state
    // 5. Return Ok(())
}
```

### Command: watch_stop

```rust
#[tauri::command]
fn watch_stop(state: State<'_, WatchState>) -> Result<(), String> {
    // 1. Ambil watcher dari state
    // 2. Stop watcher jika ada
    // 3. Clear state
    // 4. Return Ok(())
}
```

### Command: watch_suppress (internal)

```rust
#[tauri::command]
fn watch_suppress(
    state: State<'_, WatchState>,
    path: String,
) -> Result<(), String> {
    // Catat (path, mtime) untuk self-write suppression
    // Dipanggil oleh frontend setelah write_file, rename, dll.
}
```

### Debounce logic

Event dikumpulkan dalam `HashMap<PathBuf, EventKind>` selama debounce window.
Debounce loop berjalan di dedicated thread:

```rust
fn debounce_loop(
    rx: Receiver<notify::Event>,
    app: AppHandle,
    root: PathBuf,
) {
    let mut pending: HashMap<PathBuf, String> = HashMap::new();
    let mut timer = Instant::now();
    let mut count = 0;
    
    loop {
        match rx.try_recv() {
            Ok(event) => {
                if should_skip(&event.path, &root) { continue; }
                let kind = match event.kind {
                    EventKind::Create(_) => "create",
                    EventKind::Modify(_) => "modify",
                    EventKind::Remove(_) => "remove",
                    _ => continue,
                };
                pending.insert(event.path, kind.to_string());
                count += 1;
                
                // Early flush jika banyak event
                if count >= EARLY_FLUSH_COUNT && timer.elapsed().as_millis() > EARLY_FLUSH_MS as u128 {
                    flush(&mut pending, &app, false);
                    count = 0;
                    timer = Instant::now();
                }
            }
            Err(_) => {
                // Check debounce timeout
                if !pending.is_empty() && timer.elapsed().as_millis() > DEBOUNCE_MS as u128 {
                    let overflow = pending.len() > MAX_EVENTS;
                    flush(&mut pending, &app, overflow);
                    count = 0;
                }
                sleep(Duration::from_millis(10));
            }
        }
    }
}
```

Setup channel di `watch_start`:

```rust
let (tx, rx) = std::sync::mpsc::channel();
let root_path = PathBuf::from(&root);
let watcher = RecommendedWatcher::new(
    move |res: Result<notify::Event, notify::Error>| {
        if let Ok(event) = res { tx.send(event).ok(); }
    },
    Config::default(),
)?;
std::thread::spawn(move || debounce_loop(rx, app_handle, root_path));
```

### Self-write suppression

Backend mencatat mtime setelah operasi tulis:

```rust
fn record_write(state: &WatchState, path: &Path) {
    let mtime = fs::metadata(path).ok()?.modified().ok()?;
    state.written.lock().ok()?.push((path.to_path_buf(), mtime));
    
    // Clean old entries (> 1 detik)
    let now = SystemTime::now();
    state.written.lock().ok()?.retain(|(_, t)| {
        now.duration_since(*t).ok()?.as_secs() < 1
    });
}

fn is_self_write(state: &WatchState, path: &Path, event_mtime: SystemTime) -> bool {
    state.written.lock().ok()?.iter().any(|(p, t)| {
        p == path && event_mtime.duration_since(*t).ok()?.as_millis() < MTIME_TOLERANCE_MS as u128
    })
}
```

**Known limitation (race window):** Event inotify dapat tiba SEBELUM `watch_suppress` dipanggil.
Frontend harus memanggil `suppressWatch([path])` SEBELUM invoke `write_file` untuk meminimalkan
window. Fallback: backend mtime check. Jika external modification terjadi dalam window yang sama,
user dapat manual reload via palette atau save ulang.

### Error handling

- `watch://error` event dikirim jika watcher gagal start atau crashes
- Inotify limit exhaustion: emit error, notice di frontend "File watcher disabled: system limit reached"
- Watcher error tidak crash app, hanya menonaktifkan fitur

### Integration dengan lifecycle

```rust
pub fn run() {
    let app = tauri::Builder::default()
        .manage(WorkspaceRoot(Mutex::new(None)))
        .manage(TermState::default())
        .manage(WatchState::default())  // Tambah state watcher
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) && window.label() == "main" {
                if let Some(s) = window.app_handle().try_state::<TermState>() {
                    kill_all_core(&s);
                }
                // Stop watcher juga
                if let Some(w) = window.app_handle().try_state::<WatchState>() {
                    stop_watcher(&w);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            // ... command yang ada ...
            watch_start,
            watch_stop,
            watch_suppress,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tencode");
    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(s) = app_handle.try_state::<TermState>() {
                kill_all_core(&s);
            }
            // Stop watcher juga
            if let Some(w) = app_handle.try_state::<WatchState>() {
                stop_watcher(&w);
            }
        }
    });
}
```

**Note:** Watcher tidak perlu cleanup saat boot karena:
1. notify watchers adalah process-scoped (kernel cleans up on process exit)
2. Tidak ada persistent state (inotify watches, bukan background processes)

## Frontend: event handling

### Setup listener

```javascript
// app.js, di akhir bootTauri() setelah set_root
let watchReady = false;
let suppressMap = new Map(); // path -> timestamp of last internal write
let zenPending = false;

async function setupWatcher() {
    if (!TAURI) return;
    
    // Listen untuk batch events
    TAURI.event.listen('watch://batch', (event) => {
        if (state.zen) { zenPending = true; return; }
        onWatchBatch(event.payload);
    });
    
    // Listen untuk errors
    TAURI.event.listen('watch://error', (event) => {
        showNotice(`File watcher error: ${event.payload.message}`);
        watchReady = false;
    });
    
    // Start watcher
    try {
        await invoke('watch_start', { root: wsRoot });
        watchReady = true;
    } catch (e) {
        console.warn('Watcher failed to start:', e);
    }
}
```

### Self-write suppression

Frontend suppression menggunakan `preSuppress` pattern: catat timestamp SEBELUM invoke:

```javascript
const SUPPRESS_WINDOW_MS = 500;

// Dipanggil SEBELUM operasi tulis internal
function suppressWatch(paths) {
    const now = Date.now();
    for (const p of paths) {
        suppressMap.set(p, now);
    }
    // Clean old entries
    for (const [p, ts] of suppressMap) {
        if (now - ts > SUPPRESS_WINDOW_MS) suppressMap.delete(p);
    }
}

function isSelfWrite(path) {
    const ts = suppressMap.get(path);
    return ts && (Date.now() - ts < SUPPRESS_WINDOW_MS);
}

// Hook ke Engine.onSaved
Engine.onSaved = (id) => {
    invoke('watch_suppress', { path: id }).catch(() => {});
};
```

### Process batch

```javascript
async function onWatchBatch(batch) {
    if (!watchReady || !TAURI) return;
    
    const { events, overflow } = batch;
    
    // Overflow: full rescan daripada proses event individual
    if (overflow) {
        await fullRescan();
        return;
    }
    
    // Filter self-writes
    const external = events.filter(e => !isSelfWrite(e.path));
    if (external.length === 0) return;
    
    // Group by kind
    const modified = external.filter(e => e.kind === 'modify');
    const removed = external.filter(e => e.kind === 'remove');
    
    // Process modifications
    const conflictPaths = [];
    for (const e of modified) {
        const result = await processModified(e.path);
        if (result === 'conflict') conflictPaths.push(e.path);
    }
    
    // Process removals
    for (const e of removed) {
        await processRemoved(e.path);
    }
    
    // Show conflict dialog for dirty buffers
    if (conflictPaths.length > 0) {
        await showConflictNotices(conflictPaths);
    }
    
    // Refresh tree and git (batched)
    await refreshTreeAndGit(external);
}
```

### Process modified

`Engine.reload` REFUSES dirty buffers. Untuk dirty buffer yang berubah eksternal,
tampilkan dialog konflik. User memilih:
- **Reload**: buang perubahan, muat dari disk
- **Keep**: pertahankan perubahan, buffer tetap dirty

Implementasi menggunakan close + reopen untuk force reload dirty buffer:

```javascript
async function processModified(path) {
    // Check if buffer exists via Split.tabIds (tanpa ekspos internal buffers Map)
    if (!Split.hasTab(path)) return 'none';
    
    // Check if dirty
    if (Engine.isDirty(path)) {
        return 'conflict';
    }
    
    // Reload clean buffer
    try {
        const text = await invoke('read_file', { path });
        const result = Engine.reload(path, text);
        return result === 'reloaded' ? 'reloaded' : 'none';
    } catch (e) {
        console.warn('Failed to reload', path, e);
        return 'error';
    }
}
```

### Process removed

```javascript
async function processRemoved(path) {
    if (!Split.hasTab(path)) return;
    
    // Clean buffer: close tab
    if (!Engine.isDirty(path)) {
        Split.closeUnder(path);
        Engine.closeUnder(path);
        return;
    }
    
    // Dirty buffer: show conflict
    await showConflictNotice(path, { deleted: true });
}
```

### Show conflict notices

```javascript
async function showConflictNotices(paths) {
    for (const path of paths) {
        await showConflictNotice(path);
    }
}

async function showConflictNotice(path, opts = {}) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const deleted = opts.deleted;
    
    const msg = deleted
        ? `${name} was deleted. Keep unsaved changes?`
        : `${name} changed on disk. Reload or keep your changes?`;
    
    const action = confirm(msg + '\n\nOK = Reload from disk\nCancel = Keep your changes');
    
    if (action) {
        // Reload: close dirty buffer, reopen fresh
        try {
            if (deleted) {
                // File deleted: close tab, buffer di-release
                Split.closeUnder(path);
                Engine.closeUnder(path);
            } else {
                // Force reload dirty: close + reopen
                const scroll = Engine.snapshotScroll();
                Split.closeUnder(path);
                Engine.closeUnder(path);
                const text = await invoke('read_file', { path });
                Engine.open(path, text);
                Split.openTab(path, name);
                Engine.restoreScroll(scroll);
            }
        } catch (e) {
            showNotice(`Failed to reload ${name}: ${errText(e)}`);
        }
    }
    // else: Keep changes, buffer tetap dirty
}
```

### Full rescan

```javascript
async function fullRescan() {
    if (!TAURI || !wsRoot) return;
    
    // Get all open tab paths via Split.tabIds()
    const allTabs = Split.tabIds();
    const dirtySet = new Set(Engine.dirtyIds());
    
    // Reload clean buffers
    for (const id of allTabs) {
        if (dirtySet.has(id)) continue;
        
        try {
            const text = await invoke('read_file', { path: id });
            Engine.reload(id, text);
        } catch (e) {
            // File might be deleted
            if (!Engine.isDirty(id)) {
                Split.closeUnder(id);
                Engine.closeUnder(id);
            }
        }
    }
    
    // Refresh tree and git
    await reloadBranch(wsRoot);
    refreshGit();
}
```

### Zen mode handling

Integrasi dengan `toggleZen()` yang sudah ada:

```javascript
// Di toggleZen(), tambahkan setelah state change:
function toggleZen() {
    const wasZen = state.zen;
    state.zen = !state.zen;
    apply();
    
    // Jika keluar dari Zen dan ada pending events, rescan
    if (wasZen && !state.zen && zenPending) {
        zenPending = false;
        fullRescan();
    }
}
```

### Tree and git refresh

```javascript
async function refreshTreeAndGit(events) {
    // Collect affected directories
    const dirs = new Set();
    for (const e of events) {
        const dir = e.path.slice(0, e.path.lastIndexOf('/'));
        if (dir) dirs.add(dir);
    }
    
    // Reload affected branches
    for (const dir of dirs) {
        await reloadBranch(dir);
    }
    
    // Refresh git status
    refreshGit();
}
```

## Zen mode dan browser mode

### Zen mode

- Watcher tetap berjalan di background
- Frontend mengabaikan semua `watch://batch` events (return early jika `state.zen`)
- Flag `zenPending` di-set saat ada event yang diabaikan
- Saat keluar Zen: jika `zenPending`, panggil `fullRescan()`
- Integrasi di `toggleZen()` setelah `state.zen = !state.zen`

### Browser mode

- `TAURI` adalah null, semua invoke dan event listener tidak dijalankan
- `watchReady` tetap false
- Tidak ada error, semua guard dengan `if (!TAURI)` atau `if (!watchReady)`

## Edge cases

### Deleted files

- Buffer bersih: tab ditutup via `Split.closeUnder`, buffer di-release via `Engine.closeUnder`
- Buffer dirty: dialog konflik "deleted on disk, keep unsaved changes?"

### Renamed/moved files

- Event `rename` diperlakukan sebagai `remove` + `create`
- Tab dengan path lama: ditutup (clean) atau dialog konflik (dirty)
- File baru: muncul di tree setelah refresh

### Directories created/removed

- Event directory tidak mempengaruhi buffer langsung
- Tree di-refresh via `reloadBranch()` untuk parent directory

### Symlinks

- Watcher mengikuti symlink (default `notify` behavior)
- Symlink ke file di luar root: diabaikan (tidak di-watch)
- Symlink yang broken: event removal

### Files over READONLY_LINES

`Engine.reload` tidak mengecek `READONLY_LINES` saat reload. Untuk file yang tumbuh melewati
batas setelah dibuka:

- `Engine.reload` akan mengganti teks
- `applySizeGuards` dipanggil dan men-set `buf.readOnly = true` + notice
- User mendapat notice "File became too large, now read-only"
- Tidak ada penolakan reload, tapi buffer jadi read-only setelahnya

### Binary/non-UTF-8 files

- `read_file` sudah handle dengan `String::from_utf8_lossy`
- Tidak ada special handling, buffer di-reload dengan lossy decode

### Undo history after reload

- `Engine.reload` mengosongkan undo/redo stack
- User tidak bisa undo setelah reload
- Ini perilaku yang diharapkan (seperti VS Code)

### Caret/scroll preservation

- `Engine.reload` menjaga caret position (di-clamp ke valid range via `clampSelObj`)
- Scroll position di-preserve via view state
- Split views sharing one buffer: semua view di-update via `viewsShowing(buf)`

### Watcher errors / inotify limit

- Error "too many open files" atau inotify watch limit:
  - Emit `watch://error`
  - Frontend menampilkan notice "File watcher disabled: system limit reached"
  - User dapat meningkatkan limit dengan `fs.inotify.max_user_watches`
  - Tidak crash app, fitur watcher dinonaktifkan gracefully

## New Engine methods

Tidak ada method baru yang perlu ditambahkan. Design menggunakan API yang sudah ada:
- `Split.hasTab(id)` — sudah ada
- `Split.tabIds()` — sudah ada
- `Split.closeUnder(path)` — sudah ada
- `Engine.isDirty(id)` — sudah ada
- `Engine.dirtyIds()` — sudah ada
- `Engine.reload(id, text)` — sudah ada
- `Engine.closeUnder(path)` — sudah ada
- `Engine.snapshotScroll()` / `Engine.restoreScroll()` — sudah ada
- `Engine.onSaved` callback — sudah ada

## Test plan

### Rust unit tests

File baru `src-tauri/src/watch_util.rs` untuk logic murni:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    
    #[test]
    fn test_should_skip_git_internals() {
        // .git/objects, .git/refs → skip
        // .git/index, .git/HEAD → keep
    }
    
    #[test]
    fn test_should_skip_build_dirs() {
        // target/, node_modules/, .tencode/ → skip
    }
    
    #[test]
    fn test_debounce_grouping() {
        // Multiple events on same path → single entry in batch
    }
    
    #[test]
    fn test_overflow_detection() {
        // > MAX_EVENTS → overflow: true
    }
    
    #[test]
    fn test_self_write_mtime_check() {
        // Mtime within tolerance → suppressed
    }
}
```

### Node test (tools/watchtest.js)

Test untuk logic frontend murni:

```javascript
// Test isSelfWrite logic
// Test conflict dialog flow (mock)
// Test fullRescan logic
```

### GUI verification checklist

1. Clean file diubah eksternal → auto-reload, caret tetap
2. Dirty file diubah eksternal → dialog konflik muncul
3. File dihapus eksternal (buffer clean) → tab tertutup
4. File dihapus eksternal (buffer dirty) → dialog konflik
5. Rapid changes (save 10x dalam 1 detik) → batch tunggal
6. Rename file dengan tab terbuka → tab di-rekey
7. Zen mode → tidak ada reload, keluar Zen → rescan
8. Browser mode → tidak ada error
9. Inotify limit exceeded → notice tanpa crash
10. Split views sharing buffer → semua view ter-update

## Risks

1. **Race condition**: Event tiba sebelum suppress dicatat
   - Mitigasi: `preSuppress` pattern (record timestamp before invoke), backend mtime check
   
2. **Performance pada repo besar**: Ribuan file berubah (git checkout)
   - Mitigasi: Overflow detection, full rescan sebagai fallback
   
3. **Memory leak di watcher state**: `written` vec tidak di-clean
   - Mitigasi: Retain entries < 1 detik, periodic cleanup
   
4. **Inotify limit**: Default 8192 watches, repo besar bisa exceed
   - Mitigasi: Graceful degradation, notice dengan instruksi
   
5. **Network filesystem**: Watcher mungkin tidak reliable
   - Mitigasi: Tidak ada special handling, user aware via notice

## Responses to design review findings

### Finding 1 (HIGH): notify crate NOT in Cargo.toml
**Response:** Fixed. Menggunakan `notify = "9.0"` (versi terbaru dari `cargo search notify`).
Task 1 diperbarui dengan langkah verifikasi: `cargo search notify` sebelum menambah dependency.

### Finding 2 (HIGH): Split.closeTabForce vs existing closeUnder
**Response:** Fixed. Tidak menambah `closeTabForce`. Menggunakan `Split.closeUnder(path)` yang sudah ada.
Task 11 dihapus karena tidak diperlukan.

### Finding 3 (HIGH): Engine.getBuffer/allIds expose internal buffers Map
**Response:** Fixed. Tidak menambah `Engine.getBuffer` atau `Engine.allIds`. Menggunakan API yang sudah ada:
- `Split.hasTab(id)` untuk cek tab ada
- `Split.tabIds()` untuk daftar semua tab
- `Engine.isDirty(id)` dan `Engine.dirtyIds()` untuk cek dirty
Task 8 dan 9 dihapus karena tidak diperlukan.

### Finding 4 (MEDIUM): Self-write suppression race condition
**Response:** Fixed. Menggunakan `preSuppress` pattern: `suppressWatch([path])` dipanggil SEBELUM `invoke('write_file')`.
Hook ke `Engine.onSaved` untuk memanggil backend `watch_suppress` setelah sukses.
Task 13 diperbarui dengan implementasi konkret.

### Finding 5 (MEDIUM): Debounce logic thread safety
**Response:** Fixed. Menambahkan setup channel dengan `std::sync::mpsc::channel()` dan dedicated thread.
`pending` HashMap hanya diakses di single thread (debounce_loop).

### Finding 6 (MEDIUM): Zen mode exit handling integration
**Response:** Fixed. Integrasi di `toggleZen()` setelah `state.zen = !state.zen`.
Task 18 diperbarui dengan kode konkret.

### Finding 7 (MEDIUM): onSaveComplete/onRenameComplete hooks don't exist
**Response:** Fixed. Menggunakan `Engine.onSaved` callback yang sudah ada.
Untuk rename dan file ops, hook ke `runFileOp` atau panggil `suppressWatch` langsung setelah invoke.

### Finding 8 (MEDIUM): processModified returns 'conflict' but Engine.reload refuses dirty
**Response:** Fixed. Untuk dirty buffer, dialog konflik menawarkan Reload/Keep.
Reload menggunakan pattern close + reopen (bukan `Engine.reload` yang menolak dirty).
`Engine.closeUnder` + `Engine.open` + `Split.openTab`.

### Finding 9 (MEDIUM): watch_suppress timing vs file write
**Response:** Accepted as known limitation. Documented: "External modifications yang terjadi
dalam window yang sama mungkin salah suppress. User dapat manual reload via palette atau save ulang."

### Finding 10 (MEDIUM): READONLY_LINES handling incomplete
**Response:** Fixed. `Engine.reload` sudah memanggil `applySizeGuards` yang men-set readOnly.
File yang tumbuh melewati batas akan jadi read-only setelah reload dengan notice otomatis.

### Finding 11 (NIT): Task count mismatch
**Response:** Fixed. Task direorganisasi menjadi 12 item implementasi + 4 verifikasi = 16 total.

### Finding 12 (NIT): notify version lacks patch
**Response:** Fixed. Menggunakan `"9.0"` yang akan pick latest 9.0.x (semver).

## Task checklist

Lihat `tasks.md` untuk daftar task terperinci.
