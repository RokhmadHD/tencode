# Design: Terminal terintegrasi

## Ringkasan

Terminal nyata di panel bawah menggantikan mock. Backend Rust membuka PTY lewat crate `portable-pty` 0.9
(sudah ada di cache registry lokal, satu-satunya dependency Rust baru). Output PTY dibaca satu thread std per
sesi, digabung (coalesce) oleh thread emitter, lalu dikirim ke webview lewat event Tauri `term://data`. Frontend
memakai xterm.js 5.x yang di-vendor di `web/vendor/xterm/` (tanpa npm, tanpa CDN), satu instance per tab, semua
dikelola modul baru `web/terminal.js` (`window.TermPanel`). Panel, resizer, dan tab Problems/Output tidak berubah.
Di browser tanpa Tauri, mock lama tetap tampil.

Stack terkunci: Tauri 2 (2.12.x), `portable-pty = "0.9"`, `@xterm/xterm` 5.5.x (renderer DOM bawaan),
`@xterm/addon-fit` 0.10.x, JS vanilla. Tidak ada addon webgl/canvas, tidak ada addon web-links (tidak ada plugin
opener di proyek, jadi tidak ada gunanya; dilewati sesuai brief).

## Keputusan utama

**Transport: event + string UTF-8 dengan carry-over (bukan base64, bukan Channel).** Alasan: event `term://data`
adalah yang diminta brief, API-nya sederhana dan stabil. `xterm.write(string)` menerima string langsung tanpa
decode manual di JS. Base64 menambah 33% ukuran dan satu putaran `atob` di JS; JSON string dengan ESC (`\u001b`)
membengkak untuk output ANSI berat, tetapi masih dalam batas wajar karena payload dibatasi 32 KiB per event.
Pembelahan di tengah karakter multibyte ditangani di Rust oleh `take_utf8` (di bawah). Byte yang memang
tidak valid menjadi U+FFFD (sama dengan perilaku terminal biasa). `ipc::Channel` dengan body raw lebih efisien
(tanpa JSON); dicatat sebagai optimasi masa depan bila profil menunjukkan JSON sebagai bottleneck, bukan sekarang.

**Command (semua `async fn`, tanpa `pub`, didaftarkan di `generate_handler!`).** Brief meminta empat; dua
ditambah karena diperlukan flow control dan reload webview:

| Command | Signature | Catatan |
|---|---|---|
| `term_spawn` | `(app, state, root_state, cols: u16, rows: u16, cwd: Option<String>) -> Result<SpawnInfo, String>` | `SpawnInfo { id: u32, shell: String }` (label shell dibutuhkan tab; id tetap yang utama) |
| `term_write` | `(state, id: u32, data: String) -> Result<(), String>` | maks 1 MiB per panggilan, non-blocking (`try_send`) |
| `term_resize` | `(state, id, cols, rows) -> Result<(), String>` | clamp, lewati bila ukuran sama |
| `term_kill` | `(state, id) -> Result<(), String>` | idempoten: id tidak dikenal = `Ok(())` |
| `term_ack` | `(state, id, n: u32) -> Result<(), String>` | flow control (tambahan): `in_flight = in_flight.saturating_sub(n)` lalu `shared.cv.notify_all()` (membangunkan emitter yang tidur di window penuh) |
| `term_kill_all` | `(state) -> Result<(), String>` | dipanggil frontend saat boot agar reload webview (dev) tidak meninggalkan shell yatim (tambahan) |

Semua command async agar tidak berjalan di main thread (command sync Tauri berjalan di main thread). `term_spawn`
memakai `spawn_blocking` untuk `openpty` + fork. Pola ini sama dengan `delete_entry` di file-operations.
Command tetap di `lib.rs` (aturan proyek; command di modul lain butuh `pub`, bentrok dengan E0255). Helper murni
masuk file baru `src-tauri/src/term_util.rs` (fungsi `pub(crate)`, bukan command), supaya `lib.rs` tidak
membengkak dan helper bisa diuji.

**Event** (keduanya lewat `app.emit`, `use tauri::Emitter`; broadcast, hanya ada satu window):
- `term://data` payload `{ id: u32, data: String, n: u32 }`. `n` = jumlah byte UTF-8 `data`; frontend memakainya untuk ack tanpa menghitung ulang.
- `term://exit` payload `{ id: u32, code: Option<i32>, signal: Option<String> }`. `code` = `exit_code()` portable-pty apa adanya (`null` bila `wait` gagal); `signal` = nama sinyal bila proses mati karena sinyal (portable-pty melaporkan code 1 + nama sinyal; UI menampilkan nama sinyal). Dikirim tepat sekali per sesi, selalu setelah semua `term://data` sesi itu.

Nama event memakai karakter yang diizinkan Tauri 2 (alfanumerik, `-`, `/`, `:`, `_`); `cargo check` + uji runtime memastikannya.

## Backend

### State

```text
struct TermState { inner: Mutex<TermInner> }          // .manage(TermState::default())
struct TermInner { sessions: HashMap<u32, Arc<Session>>, reserved: usize, next_id: u32 }
const MAX_SESSIONS: usize = 8;

struct Session {
    shared: Arc<Shared>,                       // buffer output + flow control + status exit
    master: Mutex<Box<dyn MasterPty + Send>>,  // resize
    input: SyncSender<Vec<u8>>,                // ke writer thread, kapasitas 64 pesan
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,   // cadangan; jalur utama kill = sinyal grup (di bawah)
    pid: Option<u32>,                          // pid = pgid = sid (spawn_command memanggil setsid)
    size: Mutex<(u16, u16)>,                   // dedup term_resize
}
struct Shared { m: Mutex<Pending>, cv: Condvar }
struct Pending {
    buf: Vec<u8>,
    eof: bool,                    // reader melihat EOF/EIO
    closed: bool,                 // sesi dimatikan / emitter selesai: reader dan emitter harus keluar
    in_flight: usize,             // byte yang sudah di-emit tetapi belum di-ack
    exit: Option<ExitInfo>,       // diisi thread wait; None = shell masih hidup
}
struct ExitInfo { code: Option<i32>, signal: Option<String> }
```

ID memakai counter `u32` yang naik terus (tidak dipakai ulang), sehingga event terlambat dari sesi lama tidak
pernah bentrok dengan sesi baru. Mutex diambil lewat helper `lock_ok(&m)` = `m.lock().unwrap_or_else(|e| e.into_inner())`
(tanpa `unwrap`/`expect` di jalur command; mutex beracun tetap dipakai, karena state tetap konsisten).
`Shared.cv` adalah satu Condvar untuk semua pihak (reader, emitter, kill_all); setiap perubahan status memakai
`notify_all`, dan setiap penunggu memeriksa ulang predikatnya.

### Locking (urutan dan aturan)

1. `TermState.inner` hanya dipegang untuk lookup/insert/remove/reserve. Tidak pernah dipegang saat I/O, spawn, atau emit. Command mengkloning `Arc<Session>` lalu melepas lock.
2. Lock per-sesi (`master`, `killer`, `size`, `shared.m`) tidak pernah dipegang bersamaan dengan lock lain. Tidak ada urutan lock bertingkat, jadi tidak ada deadlock.
3. `shared.m` hanya dipegang untuk operasi buffer, tidak pernah melewati `emit` atau `read`.
4. `kill_all` memindahkan semua sesi keluar dari map di bawah lock, lalu mematikannya di luar lock.

### Siklus hidup sesi

`term_spawn`:
1. Validasi: `cols`/`rows` di-clamp (`clamp_size`: cols 2..=1000, rows 1..=500); `cwd` opsional, panjang ≤ 4096 (lebih = `Err("Invalid cwd")`).
2. Di bawah lock: `can_reserve(live = sessions.len(), reserved, MAX_SESSIONS)`; bila penuh `Err("Terminal limit reached (8)")` (recoverable, ditampilkan frontend sebagai notice). Bila ok, `reserved += 1` dan alokasikan id. Reservasi mencegah dua spawn paralel melewati batas.
3. Hitung cwd (`resolve_cwd(requested, root, home, is_dir)`): kandidat berurutan `cwd` yang diminta, root workspace (`WorkspaceRoot`, dibaca lalu lock dilepas), `$HOME`/`USERPROFILE`, lalu `/` (unix) atau `.`; kandidat pertama yang `is_dir()`. Direktori tidak ada bukan error (jatuh ke kandidat berikut).
4. `resolve_shell(...)` (lihat di bawah), bangun `CommandBuilder`: env bawaan proses diwarisi, lalu `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM=TenCode`, `TERM_PROGRAM_VERSION=<CARGO_PKG_VERSION>`. Hapus variabel milik toolchain (`env_remove` untuk kunci berawalan `TAURI_`, `WEBKIT_`, serta `COLUMNS`/`LINES` basi; predikat murni `is_leaky_env`). Bila `LC_ALL`, `LC_CTYPE`, `LANG` semuanya kosong, set `LANG=en_US.UTF-8` (macOS) / `C.UTF-8` (lain) agar shell memakai UTF-8 (app yang dibuka dari launcher sering tanpa LANG).
5. Argumen shell: macOS `-l` (login, konvensi Terminal.app/VS Code). Linux tanpa argumen (non-login interaktif, seperti VS Code Linux; PTY otomatis membuatnya interaktif). Windows: `powershell.exe -NoLogo`, fallback ke `%COMSPEC%`/`cmd.exe` bila spawn gagal (Windows tidak bisa diuji di mesin ini; dicatat sebagai risiko).
6. `openpty(PtySize{rows, cols, 0, 0})`, `spawn_command`, lalu `drop(pair.slave)` (wajib agar EOF terdeteksi saat shell keluar). Ambil `try_clone_reader`, `take_writer`, `clone_killer`, `process_id`.
7. Mulai empat thread std (`term-N-read`, `-emit`, `-wait`, `-write`; `Child` dipindah ke thread wait), buat `Session`, insert ke map, `reserved -= 1`. Gagal di langkah mana pun: `reserved -= 1` dan `Err("Failed to start shell '<path>': <err>")` (recoverable; frontend menampilkan baris error di panel tab dan menandai tab selesai). Dicatat dengan `eprintln!` (stderr, tanpa isi input pengguna).

Empat thread std per sesi (nama `term-N-read`, `-emit`, `-wait`, `-write`).

Thread **reader**: buffer baca 16 KiB. Loop: `read`; `Ok(0)` atau `Err` = set `eof = true`, `notify_all`, selesai. Di Linux, `Err(EIO)` muncul bila semua fd slave sudah tertutup; reader memegang fd hasil `try_clone_reader` (dup), jadi menutup/drop objek master saja TIDAK membuat read berhenti. Jalur menuju EOF hanya: semua pemegang slave mati. Setelah membaca: kunci `shared.m`, tunggu di condvar selama `buf.len() >= PENDING_CAP (256 KiB)` dan `!closed` (di sini backpressure terjadi), lalu bila `closed` buang data dan keluar, selain itu `buf.extend` dan `notify_all`. Thread ini bisa tertahan di `read` bila proses latar masih memegang tty setelah shell keluar; ia akan keluar sendiri pada read berikut atau saat pemegang terakhir mati (memori: satu thread + buffer 16 KiB; dicatat sebagai batas). `closed` mencegah ia menambah data setelah sesi dilaporkan selesai.

Thread **wait** (satu-satunya pemilik `Child`, satu-satunya pemanen): `child.wait()` (blocking), lalu di bawah `shared.m` set `exit = Some(ExitInfo { code: Some(status.exit_code() as i32), signal: status.signal().map(String::from) })` dan `notify_all`. `Err` dari `wait` = `ExitInfo { code: None, signal: None }`. Tidak ada polling `try_wait`. Catatan portable-pty 0.9: untuk proses yang mati karena sinyal, `exit_code()` bernilai 1 dan nama sinyal ada di `signal()`; `code` dilaporkan apa adanya dan UI menampilkan nama sinyal bila ada (bukan "kode sinyal").

Thread **emitter** (tidak memiliki Child): variabel lokal `held: usize = 0` (panjang `buf` saat terakhir `take_utf8` mengembalikan kosong karena hanya ada ekor UTF-8 tidak lengkap) dan `exit_seen_at: Option<Instant>`. Loop di bawah `shared.m`, predikat bangun dihitung oleh fungsi murni `should_wake(buf_len, held, in_flight, eof, closed, exit_seen)` (diuji unit):
- bangun bila: `closed`; atau `eof`; atau `buf.len() > held && in_flight < WINDOW (512 KiB)` (strict `>`: ekor tak lengkap yang tidak bertambah TIDAK membangunkan loop, jadi tidak ada busy-loop; `held` di-reset ke 0 setiap `take_utf8` menghasilkan data); atau `exit` sudah terisi (untuk memulai tenggat EOF). Selain itu `cv.wait` tanpa timeout. `term_ack` memanggil `notify_all` sehingga `in_flight` yang turun membangunkan emitter.
- bila `closed`: keluar dari loop tanpa flush.
- penundaan batch `flush_delay(buf.len(), since_last_emit)`: nol bila `buf.len() >= 32 KiB` atau sudah ≥ 8 ms sejak emit terakhir (leading edge, echo ketikan tidak tertunda); selain itu sisa ke 8 ms lewat `wait_timeout` (data baru boleh menambah buffer selama menunggu).
- ambil potongan ≤ 32 KiB lewat `take_utf8(&mut buf, 32 KiB, eof)`. Hasil kosong dan `!eof`: `held = buf.len()`, kembali ke tunggu (bukan emit string kosong). Hasil tidak kosong: `in_flight += n`, `held = 0`, lepas lock, `app.emit("term://data", ...)`. Kegagalan emit hanya dicatat dengan `eprintln!` (webview mungkin sedang reload); data dianggap hilang dan `in_flight -= n` agar tidak macet.
- **Deteksi exit**: bila `exit` terisi dan `eof` belum: emitter tetap mengosongkan `buf` (semua potongan di atas, tunduk pada window), lalu menunggu `eof` paling lama 200 ms sejak `exit` pertama terlihat (`exit_seen_at`; `wait_timeout`) agar sisa output terakhir ikut terbaca. Setelah EOF atau tenggat: flush tail (`take_utf8(.., flush_tail = true)`), lalu keluar dari loop. Jadi shell yang keluar sementara proses latar (`nohup x &`, `disown`) masih memegang tty tetap dilaporkan selesai ≤ ~200 ms setelah exit (+ drain). Bila `eof` terjadi sebelum `exit` terisi (normal di Linux: EIO muncul sesaat sebelum `wait` kembali), emitter menunggu `exit` paling lama 2 s (tenggat yang sama; setelah itu `code: None`) dan lanjut.
- setelah loop: set `closed = true` + `notify_all` (reader keluar), hapus sesi dari map (bila masih ada), emit `term://exit` `{ id, code, signal }`. Urutan di thread yang sama menjamin `exit` tiba setelah semua `data`.

Thread **writer**: memiliki `Box<dyn Write + Send>`; `for msg in rx { write_all; flush }`, berhenti saat channel ditutup (sesi di-drop) atau tulis gagal. Urutan penekanan tombol terjaga karena satu antrean FIFO per sesi. `term_write` memakai `try_send`: `Full` = `Err("Terminal input busy")` (recoverable, frontend mencoba lagi), `Disconnected` = `Err("Terminal closed")`.

**Mematikan proses (tanpa memblokir, tanpa pid reuse).** `ChildKiller::kill()` milik portable-pty di unix mengirim SIGHUP lalu tidur hingga 5 x 50 ms sebelum SIGKILL; ia memblokir, jadi TIDAK dipakai di `term_kill`/`kill_all` jalur utama (hanya di thread pendek terpisah sebagai cadangan di platform non-unix). Di unix, helper `signal_session(pid: u32, sig: Sig)` (`Sig::Hup` atau `Sig::Kill`) mengirim sinyal tanpa menunggu: `std::process::Command::new("/bin/sh").args(["-c", "kill -s \"$1\" -- \"-$2\" 2>/dev/null; pkill -\"$1\" -s \"$2\" 2>/dev/null; true", "sh", "HUP"|"KILL", "<pid>"])`, lalu `spawn()` tanpa menunggu di thread pemanggil; hasil `spawn` dipanen oleh thread kecil `term-N-sig` (`wait`), jadi tidak ada zombie dan pemanggil tidak pernah memblokir. `pid` selalu angka `u32` dari `process_id()` dan nama sinyal literal, bukan input pengguna, jadi tidak ada risiko injeksi. Arti: `kill -s SIG -- -PID` = seluruh process group shell (pid = pgid karena `setsid`); `pkill -SIG -s PID` = seluruh session (Linux; pekerjaan latar interaktif punya pgid sendiri tetapi sid sama). Di macOS `pkill -s` ada tetapi semantik session berbeda; yang dijamin hanya sinyal grup (batas yang dicatat). Windows: `killer.kill()` di thread terpisah (ConPTY menutup proses anak saat pseudoconsole ditutup; tidak teruji).
Aturan: SIGHUP dikirim ke grup dan session tanpa syarat. SIGKILL (eskalasi) hanya bila `exit` masih `None` (thread wait belum memanen). Karena thread wait adalah satu-satunya pemanen dan status dibaca di bawah `shared.m`, tidak pernah ada sinyal ke pid yang sudah dipanen: `kill(-pgid)` pada grup yang masih punya anggota aman karena Linux tidak mendaur ulang angka yang masih dipakai sebagai pgid/sid.

`term_kill(id)`: ambil sesi dari map (hilang dari map = id tidak bisa dipakai lagi), set `closed = true` + `notify_all`, `signal_session(pid, HUP)` (non-blocking), lalu spawn satu thread kecil `term-N-reap` yang menunggu `exit` lewat condvar hingga 500 ms dan bila belum terisi mengirim SIGKILL (grup + session sweep); command langsung mengembalikan `Ok(())`. Emitter tetap berjalan sampai `exit` terisi lalu mengirim `term://exit`; frontend sudah menandai id itu di `closedIds` sehingga event tersebut diabaikan. Slot sesi dibebaskan saat sesi dihapus dari map di `term_kill` (langsung), jadi tab baru bisa dibuat segera.

`kill_all(&TermState)`: (1) kosongkan map di bawah lock; (2) untuk tiap sesi `closed = true` dan `signal_session(.., HUP)` (semua dikirim dulu, paralel karena non-blocking, bukan satu per satu); (3) tunggu semua `exit` terisi lewat condvar masing-masing dengan SATU tenggat global 300 ms (`deadline = now + 300 ms`, tiap sesi `wait_timeout(deadline - now)`); (4) sesi yang `exit` masih `None` setelah tenggat menerima `signal_session(.., KILL)` (grup + session sweep), lalu tunggu paling lama 100 ms lagi. Total terburuk ≈ 400 ms, tidak bergantung jumlah sesi. Idempoten. Dipanggil dari tiga tempat: `on_window_event` (`WindowEvent::Destroyed` dan `CloseRequested` untuk window `main`; `CloseRequested` tidak mencegah penutupan), `RunEvent::Exit`, dan `term_kill_all` (command; tidak dipanggil dari jalur window sehingga tidak memblokir worker lama). Untuk itu `run()` berubah dari `.run(generate_context!())` menjadi `.build(generate_context!()).expect(..).run(|app, event| ...)` (`expect` hanya di `run()` startup, bukan jalur command). Cakupan jaminan: shell dan pekerjaan di session-nya yang tidak mengabaikan SIGHUP. Proses yang sengaja lepas atau kebal HUP (`nohup`, `disown`, `setsid`) di luar jaminan bila shell sudah exit (VS Code berperilaku sama); bila shell masih hidup setelah tenggat, KILL sweep membunuh seluruh session. Bila app mati mendadak (SIGKILL), kernel menutup master dan shell menerima SIGHUP.


### Backpressure dan memori (semuanya terbatas, tanpa drop data)

Antrean terbatas bertingkat: kernel PTY buffer → `Pending.buf` ≤ 256 KiB (reader berhenti membaca, sehingga shell terblokir pada `write`, ini backpressure alami PTY) → `in_flight` ≤ 512 KiB (emitter berhenti emit sampai frontend mengirim `term_ack`). Webview yang macet atau tersembunyi (rAF berhenti) hanya membuat shell berhenti sementara; tidak ada data hilang dan memori backend maksimal sekitar 256 KiB + 512 KiB per sesi. Kebijakan "drop-oldest" tidak dipakai karena kehilangan byte di tengah escape sequence merusak layar; window ack sudah cukup. Invarian ack: setiap byte yang di-emit akhirnya di-ack oleh frontend, termasuk byte untuk id yang sudah ditutup atau belum terdaftar (frontend langsung meng-ack-nya, lihat `closedIds` dan `early`); `term_ack` selalu `notify_all`. Risiko ack hilang (bug) = shell macet; dimitigasi: ack dari dua tempat yang terdefinisi saja (callback `write` xterm dan jalur buang untuk id tertutup), `term_kill_all` saat boot, dan uji `yes | head` yang menguji siklus ack berulang.

### Helper murni (`term_util.rs`) dan uji unit

- `take_utf8(buf: &mut Vec<u8>, max: usize, flush_tail: bool) -> String`: ambil dari depan paling banyak `max` byte. Memakai `std::str::from_utf8`; pada `Err(e)`: bila `error_len() == None` (urutan terpotong di akhir potongan) potong di `valid_up_to` dan tinggalkan ekor (≤ 3 byte) di `buf` untuk panggilan berikut, kecuali `flush_tail` (EOF) yang mengubahnya menjadi U+FFFD; bila `error_len() == Some(k)` sisipkan U+FFFD dan lewati `k` byte lalu lanjut. Hasil kosong dengan buf hanya berisi ekor tak lengkap (1 sampai 3 byte) berarti "tunggu data lagi": emitter mencatat `held = buf.len()` dan hanya bangun lagi bila `buf.len() > held` (lihat `should_wake`), jadi tidak ada busy-loop.
- `resolve_shell(shell_env: Option<&str>, comspec: Option<&str>, windows: bool, exists: &dyn Fn(&str)->bool) -> ShellSpec { program, args, label }`. Unix: `$SHELL` bila tidak kosong, absolut, dan ada; selain itu `/bin/sh`. Label = nama file tanpa ekstensi (`zsh`, `bash`, `powershell`).
- `resolve_cwd(requested, root, home, is_dir) -> PathBuf`.
- `can_reserve(live, reserved, cap) -> bool` (`live + reserved < cap`).
- `flush_delay(pending_len, since_last: Duration) -> Duration`.
- `should_wake(buf_len, held, in_flight, eof, closed, exit_seen) -> bool`: predikat bangun emitter (`closed || eof || exit_seen || (buf_len > held && in_flight < WINDOW)`).
- `clamp_size(cols, rows) -> (u16, u16)`.
- `is_leaky_env(key) -> bool`.

Uji `cargo test --lib`: `take_utf8` (ASCII, 2/3/4-byte dibelah di setiap offset, urutan invalid di tengah, ekor di EOF, `max` jatuh di tengah karakter, buf kosong), `resolve_shell` (SHELL valid/kosong/relatif/tidak ada/Windows), `resolve_cwd` (urutan fallback), `can_reserve` (batas 7/8/8, reservasi dihitung), `should_wake` (termasuk kasus `buf = [0xC3]`, `held = 1`, `eof = false` => `false`, dan setelah `buf` bertambah => `true`; window penuh => `false` sampai in_flight turun), `flush_delay`, `clamp_size` (0, nilai besar), `is_leaky_env`. Bagian PTY nyata: satu uji integrasi `#[cfg(all(test, unix))]` di `lib.rs` yang menjalankan `/bin/sh -c 'printf "h\303\251llo"; exit 3'` (escape OKTAL, portabel di dash; `\x..` tidak dipakai) lewat `portable-pty`; pembacaan dan `wait` dilakukan di thread dan hasilnya dikirim lewat `mpsc`, uji menunggu dengan `recv_timeout(5 s)` (timeout = uji gagal, bukan hang); memeriksa teks `héllo` (lewat `take_utf8`) dan kode 3. Dilewati bila `/bin/sh` tidak ada. Uji kedua: shell `sh -c 'sleep 30 & exit 0'` memastikan jalur "shell exit tetapi tty masih dipegang proses latar" menghasilkan exit dalam < 2 s lewat thread wait.

### Validasi input (ringkas)

| Input | Aturan | Gagal |
|---|---|---|
| `cols`, `rows` | wajib, `u16`, di-clamp | tidak pernah gagal (clamp) |
| `cwd` | opsional, ≤ 4096 char, harus direktori | tidak direktori: fallback; terlalu panjang: `Err` |
| `id` | wajib, `u32` | tidak dikenal: `Err("Terminal not found")` (write/resize/ack), `Ok` (kill) |
| `data` (write) | wajib, ≤ 1 MiB | `Err("Input too large")` |
| `n` (ack) | `u32`, `saturating_sub`, selalu diikuti `notify_all` | id tidak dikenal: `Err` (diabaikan frontend) |

Invarian "maks 8 sesi" ditegakkan di backend (`can_reserve`), karena frontend bisa di-reload atau dimanipulasi; frontend hanya mencerminkan pesan error. Invarian "tidak ada shell yatim" ditegakkan di backend (`kill_all` dengan tenggat global, sinyal grup/session, HUP kernel bila app mati mendadak). Invarian "tidak ada exit yang hilang" ditegakkan di backend (thread wait + tenggat EOF 200 ms) dan di frontend (`early[id].exit`).

### Capabilities dan CSP

Command milik aplikasi tidak butuh izin ACL (tidak ada `AppManifest` di `build.rs`); `listen` dan `unlisten` event tercakup `core:default` (`core:event:default`); `app.emit` dari Rust tidak memakai ACL. Tugas verifikasi: `cargo check`, lalu uji GUI. Hanya bila `listen` ditolak, tambahkan `core:event:allow-listen` dan `core:event:allow-unlisten` ke `capabilities/default.json`. `tauri.conf.json` tidak diubah (`csp: null`). Catatan: xterm menyisipkan elemen `<style>`; bila CSP diketatkan nanti, perlu `style-src 'unsafe-inline'` (dicatat di gotchas).

## Frontend

### Berkas

- `web/vendor/xterm/`: `xterm.js` (`lib/xterm.js`, UMD, global `Terminal`), `xterm.css`, `addon-fit.js` (global `FitAddon.FitAddon`), `LICENSE`. `web/vendor/README.md` mencatat versi persis, URL tarball, dan tanggal. Diunduh ke `/tmp` dari tarball registry npm (`npm view` hanya untuk membaca versi; tanpa `package.json` di repo). Tanpa sourcemap.
- `web/terminal.js` (baru): semua logika terminal. Dimuat sebelum `app.js` agar `window.TermPanel` ada saat `app.js` berjalan. Urutan script: `vendor/xterm/xterm.js`, `vendor/xterm/addon-fit.js`, `engine.js`, `terminal.js`, `app.js`. `<link rel="stylesheet" href="vendor/xterm/xterm.css">` sebelum `components.css`.
- `index.html`: tambahkan `.tterm` (di dalam `.panel-body`, berdampingan dengan mock `.pterm`), tombol `+` yang sudah ada (`.ptool`) diberi `id="term-new"`.
- `components.css`: gaya `.tterm`, `.tbar`, `.tsess`, `.tempty`, override xterm. Tanpa warna literal.
- `tokens.css`: variabel `--term-*` untuk 8 tema.
- `app.js`: hook kecil (daftar di bawah). Logika terminal tidak ditaruh di `app.js`.

### API `window.TermPanel` (terminal.js, IIFE, tanpa dependensi global selain `Terminal`, `FitAddon`, `__TAURI__`)

```text
TermPanel.available      // true bila TAURI && typeof Terminal === 'function' && FitAddon
TermPanel.init({ invoke, listen, getRoot, getFontSize, notice, openPanel })
                         // dipanggil sekali di AWAL bootTauri(); async; memasang listener, term_kill_all, mengganti markup mock->real
                         // getRoot: () => wsRoot | getFontSize: () => state.fs | notice: showNotice
                         // openPanel: () => { state.panelOpen = true; state.panelTab = 'terminal'; state.screen = 'editor'; apply(); }
TermPanel.setVisible(bool)           // dari apply(); idempoten (menyimpan wasVisible, hanya bertindak saat berubah)
TermPanel.newTerminal()              // async, serial; memanggil openPanel() dulu, lalu await ready
TermPanel.killActive()  TermPanel.clear()  TermPanel.focus()
TermPanel.fit()  TermPanel.remeasure()   // fit: rAF-coalesced, tab aktif saja
TermPanel.applyTheme()  TermPanel.setFontSize(px)
TermPanel.hasFocus()                 // document.activeElement berada di .tterm
TermPanel.owns(e)                    // e.target.closest('.tterm') !== null
TermPanel.passThrough(e)             // tabel passthrough (satu sumber kebenaran)
TermPanel._t                         // fungsi murni untuk uji Node (labelIndex, passThrough, buildTheme, Queue)
```

`init` dipanggil di BARIS PERTAMA `bootTauri()` (sebelum cek `wsRoot` dan sebelum `set_root`): `bootTauri` langsung `return` ke layar welcome bila belum ada root, dan alur Open Folder tidak memanggil `bootTauri` lagi, jadi pemasangan setelah `set_root` akan melewatkan terminal pada jalur itu. `term_spawn` tidak butuh root (backend jatuh ke `$HOME`). Urutan di dalam `init`: `await listen('term://data')`, `await listen('term://exit')`, `await invoke('term_kill_all')`, lalu ganti markup (lihat Mock browser) dan resolve promise `ready`. `newTerminal()` dan `setVisible` selalu `await ready` lebih dulu; bila `init` gagal (listen ditolak), `console.warn`, `available` menjadi false, mock lama tetap tampil. Bila Ctrl+` dipakai sebelum `ready`, `setVisible` hanya mencatat `wantVisible` dan menjalankannya setelah `ready`.

### Sesi di frontend

```text
sess = { id, label, shell, n, term, fit, pane, tabEl, exited, queue: [], writing: false,
         ackPending: 0, inQueueBytes: 0, resizeTimer, dirtyFit, inputQueue: '', inputBusy: false, pendingExit: null }
early = Map<id, { chunks: [{data, n}], exit: null | {code, signal} }>   // event yang tiba sebelum term_spawn kembali
closedIds = Set<id>        // id yang ditutup frontend (closeTab); data-nya langsung di-ack, exit-nya diabaikan
chain = Promise            // rantai serial untuk newTerminal (pola runFileOp)
pendingCreate = 0          // jumlah newTerminal yang sedang berjalan, ikut dihitung di cek batas
```

Membuat terminal baru (`newTerminal`):
0. `newTerminal()` menjalankan tubuhnya lewat `chain = chain.then(body)` (serial, satu pada satu waktu); `pendingCreate++` saat masuk, `--` di `finally`. `await ready` + `openPanel()` dulu.
1. Bila `tabs.length + pendingCreate > 8` (setelah menghitung dirinya): `notice("Terminal limit reached (8). Close a terminal first.")`, selesai. Frontend menghitung SEMUA tab termasuk yang sudah `exited` (membatasi jumlah instance xterm di memori); backend hanya menghitung sesi hidup, jadi batas frontend selalu sama atau lebih ketat. Pesan error backend tetap ditampilkan bila terjadi.
2. `await fontsReady()`: `Promise.race([document.fonts.load('13px "JetBrains Mono"'), timeout 1000 ms])`, supaya pengukuran sel xterm memakai font asli (gotcha font fallback di `gotchas.md`).
3. Buat `.tpane` (tampil, tab lain disembunyikan), `new Terminal(opts)`, `loadAddon(fit)`, `term.open(pane)`, `fit.fit()`, ambil `cols/rows`.
4. `invoke('term_spawn', { cols, rows, cwd: getRoot() })` (cwd null di luar folder; backend memakai root-nya sendiri). Hasil `{id, shell}` didaftarkan di `sessions`. Listener `term://data` dan `term://exit` memakai tabel keputusan: id ∈ `sessions` => proses normal; id ∈ `closedIds` => `data` langsung di-ack (`invoke('term_ack', {id, n}).catch(()=>{})`), `exit` diabaikan; id lain (belum terdaftar) => `early[id] ??= {chunks: [], exit: null}`; `data` ditambahkan ke `chunks` (TANPA drop: jumlahnya sudah dibatasi window 512 KiB backend karena belum ada ack, jadi tidak ada byte yang membocorkan `in_flight`), `exit` disimpan di `early[id].exit`. Setelah `term_spawn` kembali dan sesi terdaftar: putar ulang `chunks` ke antrean tulis, lalu bila `early[id].exit` ada jalankan alur exit (di bawah); hapus `early[id]`.
5. Gagal spawn (termasuk `Err` batas 8 dari backend): tulis `\x1b[31m[Failed to start shell: <err>]\x1b[0m` di pane, tab ditandai `exited`.

Opsi xterm: `{ fontFamily: <--font-mono computed>, fontSize: state.fs, lineHeight: 1.35, cursorBlink: false, cursorStyle: 'block', cursorInactiveStyle: 'outline', scrollback: 5000, allowProposedApi: false, theme: buildTheme(), macOptionIsMeta: false, minimumContrastRatio: 1 }`. `cursorBlink` selalu false (default, juga memenuhi `prefers-reduced-motion`; tidak ada opsi untuk mengaktifkannya sekarang). Sinkron label: `label = "<shell> <n>"` dengan `n` = bilangan bulat positif terkecil yang belum dipakai tab hidup dengan shell sama (`labelIndex`, murni, diuji). Judul OSC (`term.onTitleChange`) hanya masuk ke atribut `title` tab (tooltip).

Tab ganti (`activate(id)`): sembunyikan pane lain (`display:none`, instance xterm tetap hidup), tampilkan pane ini, `fit` (bila `clientWidth > 0`), `term.focus()`, perbarui `aria-selected`. Pane tersembunyi yang ukurannya berubah ditandai `dirtyFit` dan di-fit saat ditampilkan; `fit()` di pane `display:none` dilewati (ukuran 0 akan merusak cols/rows).

Menutup tab (tombol `x` atau palette `Terminal: Kill Terminal`; tidak ada shortcut khusus): `closedIds.add(id)`, `invoke('term_kill')` (fire-and-forget; hasil diabaikan), `term.dispose()`, hapus `pane`/`tab`, aktifkan tetangga; tab terakhir yang ditutup menampilkan empty state (`.tempty`: ikon, "No terminal open", tombol "New Terminal" + chip shortcut). Panel tetap terbuka dan bisa dipakai. Spawn lazy hanya sekali per sesi aplikasi (`autoSpawned`), jadi membuka panel lagi setelah semua tab ditutup menampilkan empty state, tidak memunculkan shell otomatis. Untuk tab yang sudah `exited`, `term_kill` tidak dipanggil (sesi sudah dihapus backend); `closedIds` tetap diisi.

Shell keluar (`term://exit`, atau `early[id].exit` yang diputar ulang): alur exit ditunda sampai antrean tulis sesi itu kosong dan callback terakhir selesai (supaya baris terakhir muncul dulu), lalu tulis `\r\n\x1b[2m[Process exited with code N]\x1b[0m\r\n\x1b[2mPress any key to close\x1b[0m`. Bila payload membawa `signal`: `[Process exited: <signal>]` (mis. `Hangup`); `N` = `?` bila `code` null. Lalu `exited = true`, `term.options.disableStdin = true`. Shell yang langsung mati sebelum `term_spawn` kembali ditangani lewat `early[id].exit`, jadi tab tidak tertinggal hidup tanpa shell. Handler tombol: sesi `exited` + keydown non-modifier = tutup tab (`return false`).

### Pipeline output (tanpa per-byte IPC, flow control)

Handler `term://data`: `sess.queue.push({data, n})`. Tulis ke xterm dijalankan satu per satu dari `requestAnimationFrame`: ambil dari antrean hingga ~64 KiB string per frame digabung, `term.write(chunk, cb)`, `writing = true`. `cb`: `ackPending += n_total`; `writing = false`; bila antrean tidak kosong jadwalkan frame berikut. `term_ack` dikirim bila `ackPending >= 32 KiB` atau antrean kosong (satu `invoke` per kondisi, tanpa menunggu hasil). Karena `cb` baru dipanggil setelah xterm benar-benar mem-parse chunk, window 512 KiB di backend membatasi jumlah data di antrean JS. Tab tersembunyi tetap diproses (xterm di `display:none` hanya tidak merender). Bila jendela diminimalkan dan rAF berhenti, backend berhenti di window, tanpa kehilangan data.

### Input

`term.onData(d)` menambahkan ke `inputQueue`; satu `term_write` in-flight per sesi (`inputBusy`), data yang datang selama itu digabung dan dikirim berikutnya (menjaga urutan karena command async tidak dijamin berurutan; sekaligus menggabung ketikan cepat dan paste). Potongan > 16 KiB dipecah. `Err("Terminal input busy")` = coba lagi setelah 25 ms (hingga 2 s, lalu buang dengan `console.warn`). `Err` lain: tab ditandai exited tanpa pesan ganda. `term.onBinary` dikirim sebagai string latin1 (jarang dipakai; diabaikan bila kosong). Paste memakai `term.paste()` (bracketed paste otomatis bila program mengaktifkannya).

### Resize

Satu `ResizeObserver` pada `.tterm` ( menangkap drag resizer panel, resize window, toggle sidebar/zen, dan perubahan zoom) memanggil `scheduleFit()` (rAF, satu per frame, tab aktif saja). Pemicu eksplisit tambahan: ganti tab, `setFontSize`, dan `applyZoom` (di `.then` dari `setZoom`, karena metrik sel berubah tanpa tentu mengubah ukuran kontainer). `term.onResize` mengatur timer debounce 50 ms (trailing) per sesi yang memanggil `term_resize`; panggilan identik dengan ukuran terakhir dilewati juga di backend. Reflow xterm terjadi segera; PTY menyusul ≤ 50 ms, tidak merusak output karena program menerima SIGWINCH sekali dengan ukuran akhir.

### Tema dan font

`buildTheme()` membaca `getComputedStyle(document.documentElement)`: `background` = `--bg-editor` (latar `.panel`), `foreground` = `--text`, `cursor` = `--accent`, `cursorAccent` = `--bg-editor`, `selectionBackground` = `--selection`, 16 warna ANSI dari `--term-*`. `applyTheme()` dipanggil di akhir `setTheme()` (dan sekali setelah boot memulihkan tema tersimpan; terminal baru selalu membaca nilai terkini) dan mengatur `term.options.theme` pada semua sesi. `setFontSize(px)` dipanggil dari `setFontSize` di app.js (menu/stepper/Ctrl+wheel/reset) dan menimpa `term.options.fontSize` di semua sesi lalu `fit`. Font keluarga dari `--font-mono`. Bila `document.fonts.ready` baru selesai setelah terminal dibuat, `remeasure()` menyetel `options.fontFamily` ke `monospace` lalu kembali ke nilai semula agar xterm mengukur ulang sel.

### Variabel warna terminal (`tokens.css`, di dalam blok tema yang sudah ada, termasuk selector `[data-pv]`)

Nama: `--term-black`, `--term-red`, `--term-green`, `--term-yellow`, `--term-blue`, `--term-magenta`, `--term-cyan`, `--term-white`, dan versi `--term-bright-*`. Kontras (WCAG) dihitung oleh skrip uji terhadap `--bg-editor`: target ≥ 4.5 untuk red..white dan semua bright-*, termasuk bright-black (dipakai untuk teks redup). `--term-black` dikecualikan (latar gelap by design di tema gelap; di tema terang ≥ 4.5 karena berfungsi sebagai teks).

| Tema | black | red | green | yellow | blue | magenta | cyan | white |
|---|---|---|---|---|---|---|---|---|
| dark | #2a2a28 | #d98a80 | #97bd8b | #d9b06b | #93aed3 | #c39ac0 | #85b8a6 | #c4c4be |
| light | #2b2b28 | #b3392f | #3f7a35 | #8a6100 | #2b5fa8 | #8a4a8c | #1d7a73 | #6b6b66 |
| midnight | #1d2530 | #e08a8f | #8fc49a | #dcc07a | #7aa2f7 | #bb9af7 | #7dcfe0 | #b4c0cf |
| nord | #3b4252 | #d6828a | #a3be8c | #ebcb8b | #81a1c1 | #b48ead | #88c0d0 | #c5cdd9 |
| rose | #2e252d | #e08c9a | #9fc190 | #dcb676 | #94a8d6 | #d393ad | #8ec0bd | #c9bfc5 |
| forest | #26302a | #d98b82 | #a3c293 | #d6bb74 | #8fb0cc | #bf9bb8 | #86c1ae | #c3cbbf |
| graphite | #2c2c2c | #e08b8b | #8fc79a | #dcc27a | #8ab4e8 | #c5a0dc | #7fd0e0 | #cfcfcf |
| dawn | #2e2c28 | #b03a2e | #3d7a3a | #8a5f00 | #2a5f9e | #864a86 | #1d7373 | #6a665c |

| Tema | bright-black | bright-red | bright-green | bright-yellow | bright-blue | bright-magenta | bright-cyan | bright-white |
|---|---|---|---|---|---|---|---|---|
| dark | #8a8a84 | #e6a39a | #aed1a2 | #ecc88a | #adc5e4 | #d8b3d5 | #9fd0be | #ecece8 |
| light | #6e6e68 | #c9483c | #4f8f44 | #9c6e00 | #3d73c0 | #a05ca2 | #2a8f87 | #55554f |
| midnight | #7d8ba0 | #f0a3a8 | #a9d9b3 | #efd596 | #9dbcfa | #ceb4fa | #9ae0ee | #e2e9f2 |
| nord | #7b88a1 | #e0959c | #b5d09f | #f0d9a3 | #9bb5d1 | #c6a5c0 | #a3d1de | #eceff4 |
| rose | #8a7a86 | #eba5b0 | #b6d3a8 | #ebcd96 | #adbfe4 | #e3adc3 | #a8d3d0 | #ece4e9 |
| forest | #7b8a7e | #e8a69e | #b9d6aa | #e8d08f | #aac6dd | #d3b3cc | #a2d4c3 | #e8eee4 |
| graphite | #8a8a8a | #f0a5a5 | #a9dbb2 | #eed796 | #a8c9f0 | #d8b8ea | #9ee0ec | #f5f5f5 |
| dawn | #6b675e | #c44a3d | #4e8c4a | #9c6d00 | #3b73b5 | #9a5c9a | #2a8686 | #524e45 |

Nilai di atas adalah titik awal. Bila skrip kontras menemukan pasangan < 4.5 (kecuali pengecualian di atas), implementer menyesuaikan kecerahan nilai itu saja (tetap di keluarga hue yang sama) dan mencatat perubahan di TASKS.md. Mock lama di `components.css` tetap memakai variabel tema yang sudah ada.

### Passthrough tombol

Prinsip: saat fokus ada di dalam `.tterm`, shell memiliki semua tombol kecuali daftar berikut. Satu fungsi `passThrough(e)` dipakai dua tempat: `attachCustomKeyEventHandler` (kembalikan `false` agar xterm tidak mengirim ke PTY dan tidak `preventDefault`, sehingga event naik ke handler window `app.js`) dan gerbang di `app.js`.

| Tombol | Aksi | Alasan |
|---|---|---|
| Ctrl+\` (cek `e.code === 'Backquote' && !e.shiftKey`) | toggle panel | xterm akan mengirim NUL; ini cara keluar dari terminal. Pakai `e.code`, bukan `e.key`, agar tata letak non-US bekerja |
| Ctrl+Shift+\` (cek `e.code === 'Backquote' && e.shiftKey`) | terminal baru | konvensi VS Code |
| Ctrl+Shift+P | command palette | tidak ada binding shell |
| Alt+1..8 | layar dev/aksi app | sesuai brief; Alt+angka jarang dipakai readline |
| Ctrl+=, Ctrl++, Ctrl+-, Ctrl+0 (termasuk numpad) | zoom | `Ctrl+-` readline (undo) jarang dipakai; zoom harus selalu bisa |
| Ctrl+, | settings | tidak ada binding shell |

Tidak di-passthrough (milik shell): Ctrl+C/D/R/L/W/K/B/P/A/E/U/Z/N/O/S/F/H, Ctrl+Shift+F, Ctrl+Shift+Z. Ctrl+B tidak dipassthrough karena bentrok (readline mundur satu karakter; prefix tmux); sidebar tetap bisa lewat palette/menu. Ctrl+K tidak membuka palette di terminal (kill-line); palette lewat Ctrl+Shift+P.

Handler lengkap `attachCustomKeyEventHandler(e => ...)` (xterm memanggilnya untuk `keydown`, `keypress`, dan `keyup`; `false` = xterm tidak memproses dan tidak mengirim apa pun ke PTY):
1. `if (passThrough(e)) return false;` untuk SEMUA tipe event (tidak ada karakter bocor ke PTY; tanpa `preventDefault`, sehingga keydown naik ke window dan ditangani `app.js`).
2. Aksi sendiri hanya untuk `e.type === 'keydown'`; dijalankan SATU kali, lalu `e.preventDefault()` dan `return false`. Untuk `keypress`/`keyup` dari kombinasi yang sama (`isOwnAction(e)`): `return false` tanpa aksi, supaya salin/tempel tidak jalan dua kali dan tidak ada `\x03`/`\x16` bocor (xterm memetakan Ctrl+Shift+C sebagai Ctrl+C).
3. Selain itu `return true` (xterm yang mengolah).

Aksi sendiri (keydown):
- Ctrl+Shift+C, Ctrl+Insert: salin seleksi (`navigator.clipboard.writeText`); tanpa seleksi tidak melakukan apa pun tetapi tetap `return false` (tidak mengirim `\x03`).
- Ctrl+C dengan seleksi: salin lalu `term.clearSelection()`, `return false`. Tanpa seleksi: `return true` (xterm mengirim `\x03` = SIGINT).
- Ctrl+Shift+V: hanya bila `navigator.clipboard?.readText` ada: `e.preventDefault(); readText().then(t => term.paste(t))`, `return false`; bila promise ditolak (WebKitGTK bisa menolak tanpa izin) tampilkan notice "Clipboard blocked, use Shift+Insert". Bila API tidak ada: JANGAN `preventDefault` dan `return false`, sehingga event `paste` native tetap terpicu (xterm menanganinya dengan bracketed paste). Shift+Insert: `return false` tanpa `preventDefault` agar event `paste` bawaan WebKit mengalir ke handler paste xterm. Fallback ini diperlukan karena `preventDefault` pada Ctrl+Shift+V membatalkan event `paste` native.
- Sesi `exited`: tombol non-modifier menutup tab.

Gerbang di `app.js`: di awal dua listener `keydown` window (listener utama dan listener zoom fase capture) tambahkan `if (window.TermPanel?.owns(e) && !TermPanel.passThrough(e)) return;`. Gerbang hanya `return`; TIDAK memanggil `preventDefault`/`stopPropagation`, jadi xterm tetap menerima tombolnya. Dengan itu Ctrl+W (tutup tab editor), Ctrl+S/N/O/K/B, Ctrl+Shift+F, F2/Delete tidak mencuri tombol saat terminal fokus. Handler keydown engine ada di textarea editor sendiri, jadi tidak aktif saat fokus di textarea xterm; verifikasi bahwa tidak ada `Engine.focus()` yang mencuri fokus saat panel dibuka/klik (`app.js` baris 134 dan 1319 hanya dari alur tab/screen). Handler Ctrl+` di `app.js` diubah ke `mod && !e.shiftKey && (e.code === 'Backquote' || e.key === '`')`.

**Visibilitas dan fokus.** `apply()` memanggil `TermPanel.setVisible(visible)` dengan `visible = state.panelOpen && state.panelTab === 'terminal' && state.screen === 'editor' && !state.zen` (CSS menyembunyikan panel pada layar settings/welcome dan zen walau `panelOpen` true). `setVisible` idempoten karena `apply()` dipanggil sangat sering: ia membandingkan dengan `wasVisible` dan hanya bertindak saat berubah. Menjadi true: set `.panel-body.term-active`, spawn pertama bila `!autoSpawned`, `fit` tab aktif, `focus()`. Menjadi false: hapus `term-active`; bila `document.activeElement` ada di `.tterm`, `blur()` lalu `Engine.focus()` hanya bila `state.screen === 'editor'` dan bukan zen (selain itu fokus dilepas saja). Spawn pertama (lazy): `autoSpawned = true` diset sebelum `await` (cegah spawn ganda dari `apply()` beruntun), lalu menunggu `tstack.clientWidth > 0 && clientHeight > 0` lewat rAF maksimal 10 frame; bila tetap 0, spawn dengan 80x24 dan ResizeObserver mengoreksi begitu pane berukuran (resize PTY menyusul).

**Fokus palette.** Saat palette dibuka sementara `TermPanel.hasFocus()`, `app.js` menyimpan `paletteReturn = 'terminal'`; `closePalette()` (yang saat ini memanggil `Engine.focus()`) memulihkan fokus ke terminal bila `paletteReturn === 'terminal'` (rAF). Aksi palette `termFocus`/`termNew` memanggil `TermPanel.focus()` di rAF setelah `closePalette()` (runPal menutup palette lebih dulu).

### Wiring `app.js` (perubahan minimal)

1. `bootTauri()`: BARIS PERTAMA fungsi (sebelum `if (!wsRoot)`): `if (TermPanel.available) await TermPanel.init({ invoke, listen: TAURI.event.listen, getRoot: () => wsRoot, getFontSize: () => state.fs, notice: showNotice, openPanel })` dengan `openPanel` seperti di API; `try/catch` dengan `console.warn`, mock tetap tampil bila gagal. `init` tidak menunggu workspace.
2. `apply()`: akhir fungsi memanggil `TermPanel?.setVisible(state.panelOpen && state.panelTab === 'terminal')`.
3. `setTheme()`: setelah `apply()` panggil `TermPanel?.applyTheme()`.
4. `setFontSize()`: panggil `TermPanel?.setFontSize(state.fs)`.
5. `applyZoom()`: di `.then` dan di cabang CSS zoom, panggil `TermPanel?.remeasure()` lalu `TermPanel?.fit()` (via `requestAnimationFrame`). `setZoom` mengubah `devicePixelRatio` tanpa tentu mengubah ukuran kontainer, dan perilaku renderer DOM xterm terhadap perubahan itu belum terverifikasi; `remeasure()` (toggle `options.fontFamily` ke `monospace` lalu kembali, memaksa pengukuran ulang sel) adalah langkah cadangan yang sengaja dipanggil dan diperiksa di V3 (zoom 70 sampai 200%).
6. Dua gerbang keydown (di atas), plus entri `KB.newTerm` (`'Ctrl ⇧ `'` / `'⌃ ⇧ `'`) dan handler Ctrl+Shift+Backquote di listener utama.
7. Palette (baris ~1050): `Terminal: New Terminal` (`act: 'termNew'`), `Terminal: Kill Terminal` (`termKill`), `Terminal: Clear` (`clearTerm`, kini `TermPanel.available ? TermPanel.clear() : <mock lama>`), `Terminal: Focus Terminal` (`termFocus`). Entri lama 'New Terminal'/'Clear Terminal' diganti, bukan digandakan. `termNew`/`termFocus` membuka panel dan tab Terminal terlebih dahulu (`state.panelOpen = true; state.panelTab = 'terminal'; apply()`).
8. Gear menu: grup View mendapat item "New Terminal" (ikon `i-plus`, chip `KB.newTerm`).
9. Tombol `#term-new` (`.ptool`): klik = `termNew`; di mode browser tidak melakukan apa-apa (seperti sekarang).
10. `.ptab` click handler tidak diubah: node mock dan `.tterm` dipisah lewat atribut `data-pv` (lihat berikut). Handler itu memanggil `apply()`, yang meneruskan ke `setVisible`; kelas `term-active` TIDAK diatur di handler `.ptab`, hanya di `setVisible`.
11. `openPalette`/`closePalette`: simpan dan pulihkan `paletteReturn` (lihat Fokus palette); `runPal` untuk aksi terminal memanggil `TermPanel.focus()` di rAF.

### Mock browser (fallback)

`index.html` mempertahankan blok `.pterm` mock. Markup `.tterm` diberi `data-pv="terminal-real" hidden`. Di `TermPanel.init` yang sukses (hanya Tauri) langsung dijalankan: `pterm.dataset.pv = 'terminal-mock'; pterm.hidden = true; tterm.dataset.pv = 'terminal'; tterm.hidden = (state.panelTab !== 'terminal')`. Atribut `hidden` hanya dievaluasi ulang oleh klik `.ptab` dan tab `problems`, jadi tanpa penetapan eksplisit ini mock lama tetap terlihat di start pertama; sesudahnya klik `.ptab` membandingkan `data-pv` dengan tab aktif (`terminal-mock` tidak pernah cocok, jadi mock tetap tersembunyi). Di browser, `init` tidak pernah dipanggil, jadi markup tidak berubah dan perilaku lama persis sama; tidak ada akses ke `TAURI`/`invoke`, tidak ada galat konsol. `.tterm[hidden] { display: none }` ditulis eksplisit karena `.tterm` memakai `display: flex`. Perintah palette `clearTerm` cabang mock memakai kode lama.

### Layout CSS

`.panel-body` saat `.tterm` aktif: padding 0, `overflow: hidden` (kelas `term-active` pada `.panel-body` HANYA diatur oleh `setVisible`). `.tterm { display:flex; flex-direction:column; height:100% }`; `.tbar` (tinggi 26px, tab `.tsess` gaya `.ptab` yang lebih kecil dengan tombol `x` muncul saat hover/aktif); `.tstack { position:relative; flex:1; min-height:0 }`; `.tpane { position:absolute; inset:0 }`; `.tpane .xterm { padding: 4px 12px }` (padding di elemen xterm sesuai ketentuan fit addon, bukan di kontainer); scrollbar `.xterm-viewport` memakai `--scrollbar`/`--scrollbar-hover`; `.tempty` di tengah. Transisi ≤ 140 ms, `prefers-reduced-motion` dihormati (tanpa animasi lain).

## Kasus tepi

- Event data tiba sebelum `term_spawn` kembali: `early[id]` (di atas).
- Resize 0 (pane tersembunyi, panel ditutup): fit dilewati; ukuran terakhir dipertahankan.
- Ctrl+C tanpa seleksi saat program mengabaikan SIGINT: bukan urusan kita.
- Folder workspace berganti (`open_folder`): sesi berjalan tidak dipindah; terminal baru memakai root baru.
- Reload webview (dev): `term_kill_all` saat `init` mencegah shell yatim.
- Output sangat cepat (`yes | head -n 200000`, `cat` 5 MB): lihat pipeline (rAF + window ack).
- Karakter multibyte/emoji dibelah di batas 16 KiB baca atau 32 KiB emit: `take_utf8`.
- Shell dibunuh dari luar (mis. `kill -9`): thread wait mengisi `exit` (portable-pty: code 1 + nama sinyal), tab menampilkan `[Process exited: Killed]`.
- Shell exit sementara proses latar masih memegang tty: dilaporkan ≤ ~200 ms setelah exit lewat thread wait (reader bisa tetap tertahan di `read`; lihat Risiko).
- Shell mati sebelum `invoke('term_spawn')` kembali: `early[id].exit` diputar ulang.
- Dua klik cepat pada `+`: dirangkai serial oleh `chain` dan dihitung lewat `pendingCreate`.
- Panel disembunyikan zen/settings saat spawn lazy: spawn menunggu `setVisible(true)` dan pane berukuran > 0.
- Batas 8 sesi: backend `Err`, frontend notice; tombol `+` tetap bisa diklik ulang.
- Berkas > 10.000 baris atau mode read-only editor: tidak berhubungan.

## Pengujian

Unit (Rust, `cargo test --lib`): semua helper di `term_util.rs` plus satu uji integrasi PTY unix (`/bin/sh -c 'printf héllo; exit 3'`, baca sampai EOF, cek kode 3 dan teks). Unit (Node, stub DOM, `/tmp/termtest.js`, bukan bagian repo): `labelIndex`, `passThrough` untuk semua baris tabel (positif dan negatif), `buildTheme` dengan stub `getComputedStyle`, antrean tulis (penggabungan 64 KiB, ack setelah callback), `early` buffer, urutan `inputQueue`. Skrip kontras Node memeriksa 8 tema terhadap `--bg-editor` dengan mem-parse `tokens.css`. Integrasi/manual (GUI, `cargo tauri dev`): daftar di `tasks.md`.

## Risiko

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Clipboard `readText` ditolak di WebKitGTK | Ctrl+Shift+V gagal | fallback Shift+Insert (paste native); notice; diverifikasi di GUI |
| Font belum dimuat saat xterm mengukur sel | kursor/teks bergeser | `await fonts.load` sebelum `open`, `remeasure()` setelah `fonts.ready` |
| Renderer DOM lambat pada output sangat berat | UI tersendat | batch rAF 64 KiB, window ack, scrollback 5000; bila masih lambat, vendor addon canvas dengan try/catch (di luar lingkup awal) |
| Ack hilang menyebabkan shell macet | terminal beku | satu titik ack, uji beban, `term_kill` selalu membuka reader |
| Windows tidak teruji (ConPTY, PowerShell) | bug di Windows | kode lewat `portable-pty`; dicatat belum diverifikasi |
| Shell mengabaikan SIGHUP | proses sisa | eskalasi SIGKILL grup + session sweep setelah tenggat global 300 ms (hanya bila thread wait belum memanen) |
| Proses latar memegang tty setelah shell exit | thread reader (buffer 16 KiB) tertahan | exit tetap dilaporkan lewat thread wait; reader berhenti pada read berikut karena `closed`; dibatasi 8 sesi |
| `/bin/sh`, `kill`, atau `pkill` tidak tersedia | sinyal grup/session gagal | HUP kernel saat master ditutup + `killer.kill()` cadangan di thread terpisah; dicatat di gotchas |
| Aturan nama event Tauri | `emit` gagal | diverifikasi di build pertama; bila ditolak pakai `term-data`/`term-exit` dan perbarui dokumen |
| `cargo` build RAM 5.8 GB | OOM | `portable-pty` kecil; tanpa fitur tambahan; build tetap profil dev saat ini |
| Event global (bukan per window) | bocor bila nanti ada multi-window | sekarang satu window; frontend memfilter berdasarkan `id` |

## Tanggapan terhadap design review

Semua temuan ditangani; tidak ada yang di-backlog atau diabaikan.

1. Exit tergantung EOF: ditangani. Thread `wait` keempat memiliki `Child`; emitter menguras buffer lalu menunggu EOF paling lama 200 ms setelah `exit` terisi (bagian Thread wait/emitter).
2. Busy-loop ekor UTF-8: ditangani. `held` + predikat `should_wake` dengan `buf_len > held`; uji unit `[0xC3]` ditambahkan.
3. Ack dan `in_flight`: ditangani. `term_ack` selalu `notify_all`; tidak ada drop di `early` (dibatasi window), data id tertutup langsung di-ack.
4. Exit sebelum registrasi: ditangani. `early[id] = {chunks, exit}` diputar ulang; `closedIds` membedakan id tertutup dari id belum terdaftar.
5. Cleanup yatim: ditangani. Satu pemanen, tenggat global 300 ms, sinyal non-blocking ke grup dan session, eskalasi hanya bila `exit` None, klaim EIO dikoreksi, V3 disesuaikan (`nohup`/`disown` di luar jaminan).
6. Wiring init: ditangani. `init` di baris pertama `bootTauri()`, opsi `getRoot/getFontSize/notice/openPanel`, `newTerminal` menunggu `ready`.
7. `setVisible`: ditangani. Kondisi mencakup screen dan zen, idempoten, spawn menunggu pane berukuran, fokus dilepas dengan benar.
8. Handler tombol: ditangani. Cek `e.type`, `return false` untuk passthrough dan aksi sendiri, Ctrl+Shift+V tanpa `preventDefault` bila `readText` tidak ada, `paletteReturn` memulihkan fokus.
9. Mock vs real: ditangani. `init` menetapkan `hidden` eksplisit; `term-active` hanya di `setVisible`.
10. Uji PTY: ditangani. Escape oktal dan `recv_timeout(5 s)`.
11. Kode sinyal: ditangani. `code` apa adanya, `signal` ditampilkan.
12. `newTerminal` konkuren: ditangani. `chain` serial + `pendingCreate`.
13. Detail kecil: ditangani. Rujukan V1, lisensi addon-fit, `e.code === "Backquote"`, batas 8 frontend menghitung tab exited (backend hanya sesi hidup). `remeasure()` pada zoom ditambahkan sebagai langkah cadangan.
