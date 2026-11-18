//! Pure helpers for the integrated terminal (no I/O except `session_members`/`signal_group`).
//! Kept separate from `lib.rs` so they can be unit-tested without a Tauri runtime.

use std::path::PathBuf;
use std::time::Duration;

/// Hard cap on live terminal sessions (enforced in the backend).
pub(crate) const MAX_SESSIONS: usize = 8;
/// Reader backpressure: the reader stops reading (and the shell blocks on write) above this.
pub(crate) const PENDING_CAP: usize = 256 * 1024;
/// Max un-acked bytes in the webview. The emitter pauses at this window; nothing is dropped.
pub(crate) const WINDOW: usize = 512 * 1024;
/// Max bytes per `term://data` event.
pub(crate) const EMIT_MAX: usize = 32 * 1024;
/// Coalescing interval for output events.
pub(crate) const EMIT_EVERY: Duration = Duration::from_millis(8);
/// Max wait for EOF after the shell exited / for exit after EOF.
pub(crate) const EXIT_GRACE: Duration = Duration::from_millis(200);
pub(crate) const EXIT_WAIT_MAX: Duration = Duration::from_secs(2);

/// Take up to `max` bytes from the front of `buf` as a `String`, never splitting a UTF-8
/// sequence: an incomplete sequence at the end of the taken range stays in `buf` for the next call.
/// Invalid bytes become U+FFFD. With `flush_tail` (EOF) a trailing incomplete sequence is
/// converted to U+FFFD instead of being kept.
pub(crate) fn take_utf8(buf: &mut Vec<u8>, max: usize, flush_tail: bool) -> String {
    let mut end = buf.len().min(max);
    // If the cut lands inside a multi-byte sequence, the loop below keeps the tail.
    let mut out = String::new();
    let mut pos = 0;
    while pos < end {
        match std::str::from_utf8(&buf[pos..end]) {
            Ok(s) => {
                out.push_str(s);
                pos = end;
            }
            Err(e) => {
                let valid = e.valid_up_to();
                out.push_str(std::str::from_utf8(&buf[pos..pos + valid]).unwrap_or(""));
                pos += valid;
                match e.error_len() {
                    Some(k) => {
                        out.push('\u{FFFD}');
                        pos += k;
                    }
                    None => {
                        // Truncated sequence at the end of the range.
                        if flush_tail && end == buf.len() {
                            out.push('\u{FFFD}');
                            pos = end;
                        } else if end < buf.len() {
                            // Cut was ours (max): try to extend the range to finish the sequence.
                            let want = utf8_seq_len(buf[pos]);
                            let new_end = (pos + want).min(buf.len());
                            if new_end > end {
                                end = new_end;
                                continue;
                            }
                            break;
                        } else {
                            break;
                        }
                    }
                }
            }
        }
    }
    buf.drain(..pos);
    out
}

fn utf8_seq_len(first: u8) -> usize {
    match first {
        0xC0..=0xDF => 2,
        0xE0..=0xEF => 3,
        0xF0..=0xF7 => 4,
        _ => 1,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ShellSpec {
    pub program: String,
    pub args: Vec<String>,
    /// Short name for tab labels (`zsh`, `bash`, `powershell`).
    pub label: String,
}

fn label_of(program: &str) -> String {
    let base = program.rsplit(['/', '\\']).next().unwrap_or(program);
    let base = base.strip_suffix(".exe").unwrap_or(base);
    if base.is_empty() { "shell".to_string() } else { base.to_string() }
}

/// Unix: `$SHELL` if non-empty, absolute and existing, else `/bin/sh`. `login` adds `-l` (macOS).
/// Windows: `powershell.exe -NoLogo` (see `windows_fallback` for the second choice).
pub(crate) fn resolve_shell(
    shell_env: Option<&str>,
    windows: bool,
    login: bool,
    exists: &dyn Fn(&str) -> bool,
) -> ShellSpec {
    if windows {
        return ShellSpec {
            program: "powershell.exe".into(),
            args: vec!["-NoLogo".into()],
            label: "powershell".into(),
        };
    }
    let program = match shell_env {
        Some(s) if !s.is_empty() && s.starts_with('/') && exists(s) => s.to_string(),
        _ => "/bin/sh".to_string(),
    };
    let label = label_of(&program);
    ShellSpec { program, args: if login { vec!["-l".into()] } else { vec![] }, label }
}

/// Windows second choice when PowerShell cannot be started: `%COMSPEC%` or `cmd.exe`.
pub(crate) fn windows_fallback(comspec: Option<&str>) -> ShellSpec {
    let program = match comspec {
        Some(s) if !s.is_empty() => s.to_string(),
        _ => "cmd.exe".to_string(),
    };
    let label = label_of(&program);
    ShellSpec { program, args: vec![], label }
}

/// First existing directory among: requested, workspace root, home, `/` (or `.`).
pub(crate) fn resolve_cwd(
    requested: Option<&str>,
    root: Option<&str>,
    home: Option<&str>,
    is_dir: &dyn Fn(&str) -> bool,
) -> PathBuf {
    for c in [requested, root, home].into_iter().flatten() {
        if !c.is_empty() && is_dir(c) {
            return PathBuf::from(c);
        }
    }
    PathBuf::from(if cfg!(windows) { "." } else { "/" })
}

/// Live sessions plus pending spawns must stay below `cap`; sessions whose reader thread still
/// lingers (a background process holds the tty) count against a hard total of `2 * cap`.
pub(crate) fn can_reserve(live: usize, reserved: usize, lingering: usize, cap: usize) -> bool {
    live + reserved < cap && live + reserved + lingering < cap * 2
}

/// Delay before the next flush: zero for a full batch or when the last emit was long enough ago
/// (so a keystroke echo is not delayed), otherwise the rest of `EMIT_EVERY`.
pub(crate) fn flush_delay(pending_len: usize, since_last: Duration) -> Duration {
    if pending_len >= EMIT_MAX || since_last >= EMIT_EVERY {
        Duration::ZERO
    } else {
        EMIT_EVERY - since_last
    }
}

/// Emitter wake-up predicate. `held` = buffer length when the last `take_utf8` returned empty
/// because only an incomplete UTF-8 tail was present (so it must not wake until more arrives).
/// `exit_new` is true only on the first pass that sees the child's exit status.
pub(crate) fn should_wake(
    buf_len: usize,
    held: usize,
    in_flight: usize,
    eof: bool,
    closed: bool,
    exit_new: bool,
) -> bool {
    closed
        || exit_new
        || (buf_len > 0 && in_flight < WINDOW && (buf_len > held || eof))
        || (eof && buf_len == 0)
}

pub(crate) fn clamp_size(cols: u16, rows: u16) -> (u16, u16) {
    (cols.clamp(2, 1000), rows.clamp(1, 500))
}

/// Environment variables of the host app that must not leak into the user's shell.
pub(crate) fn is_leaky_env(key: &str) -> bool {
    key.starts_with("TAURI_") || key.starts_with("WEBKIT_") || key == "COLUMNS" || key == "LINES"
}

/// Parse a `/proc/<pid>/stat` line into `(pid, session id)`. The command name is in parentheses
/// and may itself contain spaces or parentheses, so fields are counted after the LAST `)`.
pub(crate) fn parse_stat_sid(line: &str) -> Option<(u32, u32)> {
    let pid: u32 = line.split_whitespace().next()?.parse().ok()?;
    let rest = &line[line.rfind(')')? + 1..];
    // state ppid pgrp session ...
    let sid: u32 = rest.split_whitespace().nth(3)?.parse().ok()?;
    Some((pid, sid))
}

/// Pids of every process in session `sid` (Linux `/proc`; empty elsewhere).
pub(crate) fn session_members(sid: u32) -> Vec<u32> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir("/proc") else { return out };
    for e in rd.flatten() {
        let name = e.file_name();
        let Some(name) = name.to_str() else { continue };
        if !name.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(stat) = std::fs::read_to_string(format!("/proc/{name}/stat")) else { continue };
        if let Some((pid, s)) = parse_stat_sid(&stat) {
            if s == sid {
                out.push(pid);
            }
        }
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Sig {
    Hup,
    Kill,
}

/// Signal the shell's process group, plus every process of its session (Linux). Never blocks.
/// `pid` is the shell pid, which is also its pgid and sid (portable-pty calls `setsid`).
/// Returns true if anything may still be alive afterwards (best effort).
#[cfg(unix)]
pub(crate) fn signal_session(pid: u32, sig: Sig) {
    if pid <= 1 || pid > i32::MAX as u32 {
        return;
    }
    let s = match sig {
        Sig::Hup => libc::SIGHUP,
        Sig::Kill => libc::SIGKILL,
    };
    // SAFETY: plain kill(2) on a negative pid (process group); no memory is touched.
    unsafe {
        libc::kill(-(pid as i32), s);
    }
    for m in session_members(pid) {
        if m > 1 && m != std::process::id() {
            // SAFETY: as above, positive pid taken from /proc and checked against our own.
            unsafe {
                libc::kill(m as i32, s);
            }
        }
    }
}

#[cfg(not(unix))]
pub(crate) fn signal_session(_pid: u32, _sig: Sig) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn take_all(bytes: &[u8], max: usize) -> (String, Vec<u8>) {
        let mut v = bytes.to_vec();
        let s = take_utf8(&mut v, max, false);
        (s, v)
    }

    #[test]
    fn utf8_ascii_and_empty() {
        assert_eq!(take_all(b"hello", 100), ("hello".into(), vec![]));
        assert_eq!(take_all(b"", 100), (String::new(), vec![]));
        assert_eq!(take_all(b"hello", 3), ("hel".into(), b"lo".to_vec()));
    }

    #[test]
    fn utf8_split_at_every_offset() {
        let text = "a\u{e9}\u{20ac}\u{1F600}z";
        let bytes = text.as_bytes();
        for cut in 0..=bytes.len() {
            let mut buf = bytes[..cut].to_vec();
            let mut got = take_utf8(&mut buf, 1 << 20, false);
            buf.extend_from_slice(&bytes[cut..]);
            got.push_str(&take_utf8(&mut buf, 1 << 20, false));
            assert_eq!(got, text, "cut at {cut}");
            assert!(buf.is_empty());
        }
    }

    #[test]
    fn utf8_max_inside_char_finishes_sequence() {
        // max=2 cuts the 3-byte euro sign after 1 byte; the sequence is completed, not split.
        let mut v = "a\u{20ac}b".as_bytes().to_vec();
        assert_eq!(take_utf8(&mut v, 2, false), "a\u{20ac}");
        assert_eq!(v, b"b".to_vec());
    }

    #[test]
    fn utf8_incomplete_tail_kept_or_flushed() {
        let (s, rest) = take_all(&[b'a', 0xC3], 100);
        assert_eq!((s.as_str(), rest), ("a", vec![0xC3]));
        let mut v = vec![b'a', 0xC3];
        assert_eq!(take_utf8(&mut v, 100, true), "a\u{FFFD}");
        assert!(v.is_empty());
    }

    #[test]
    fn utf8_invalid_in_middle() {
        let (s, rest) = take_all(&[b'a', 0xFF, b'b'], 100);
        assert_eq!(s, "a\u{FFFD}b");
        assert!(rest.is_empty());
        // Invalid lead followed by ASCII.
        let (s, _) = take_all(&[0xC3, b'x'], 100);
        assert_eq!(s, "\u{FFFD}x");
    }

    #[test]
    fn shell_resolution() {
        let yes = |_: &str| true;
        let no = |_: &str| false;
        assert_eq!(resolve_shell(Some("/bin/zsh"), false, false, &yes).program, "/bin/zsh");
        assert_eq!(resolve_shell(Some("/bin/zsh"), false, false, &yes).label, "zsh");
        assert_eq!(resolve_shell(Some("/bin/zsh"), false, true, &yes).args, vec!["-l"]);
        assert_eq!(resolve_shell(Some(""), false, false, &yes).program, "/bin/sh");
        assert_eq!(resolve_shell(None, false, false, &yes).program, "/bin/sh");
        assert_eq!(resolve_shell(Some("zsh"), false, false, &yes).program, "/bin/sh");
        assert_eq!(resolve_shell(Some("/nope/zsh"), false, false, &no).program, "/bin/sh");
        let w = resolve_shell(Some("/bin/zsh"), true, false, &yes);
        assert_eq!((w.program.as_str(), w.label.as_str()), ("powershell.exe", "powershell"));
        assert_eq!(windows_fallback(Some("C:\\Windows\\System32\\cmd.exe")).label, "cmd");
        assert_eq!(windows_fallback(None).program, "cmd.exe");
    }

    #[test]
    fn cwd_fallback_order() {
        let dirs = |p: &str| p == "/root" || p == "/home/u";
        assert_eq!(resolve_cwd(Some("/gone"), Some("/root"), Some("/home/u"), &dirs), PathBuf::from("/root"));
        assert_eq!(resolve_cwd(Some("/root"), None, None, &dirs), PathBuf::from("/root"));
        assert_eq!(resolve_cwd(None, Some("/gone"), Some("/home/u"), &dirs), PathBuf::from("/home/u"));
        let none = |_: &str| false;
        assert_eq!(resolve_cwd(None, None, None, &none), PathBuf::from(if cfg!(windows) { "." } else { "/" }));
    }

    #[test]
    fn session_cap() {
        assert!(can_reserve(7, 0, 0, 8));
        assert!(!can_reserve(8, 0, 0, 8));
        assert!(!can_reserve(7, 1, 0, 8));
        assert!(can_reserve(6, 1, 0, 8));
        // Lingering readers count against the hard total of 16.
        assert!(can_reserve(2, 0, 13, 8));
        assert!(!can_reserve(2, 0, 14, 8));
    }

    #[test]
    fn wake_predicate() {
        let w = |b, h, f, eof, closed, ex| should_wake(b, h, f, eof, closed, ex);
        assert!(!w(0, 0, 0, false, false, false));
        assert!(w(10, 0, 0, false, false, false));
        // Incomplete tail that did not grow must not wake (no busy loop); growth does.
        assert!(!w(1, 1, 0, false, false, false));
        assert!(w(2, 1, 0, false, false, false));
        // Full window blocks, even at EOF with data (ack wakes it again).
        assert!(!w(10, 0, WINDOW, false, false, false));
        assert!(!w(10, 0, WINDOW, true, false, false));
        assert!(w(10, 0, WINDOW - 1, false, false, false));
        // EOF flushes a held tail; EOF with empty buffer finishes.
        assert!(w(1, 1, 0, true, false, false));
        assert!(w(0, 0, 0, true, false, false));
        assert!(w(0, 0, WINDOW, false, true, false));
        assert!(w(0, 0, 0, false, false, true));
    }

    #[test]
    fn flush_and_clamp() {
        assert_eq!(flush_delay(EMIT_MAX, Duration::ZERO), Duration::ZERO);
        assert_eq!(flush_delay(1, EMIT_EVERY), Duration::ZERO);
        assert_eq!(flush_delay(1, Duration::from_millis(3)), Duration::from_millis(5));
        assert_eq!(clamp_size(0, 0), (2, 1));
        assert_eq!(clamp_size(60000, 60000), (1000, 500));
        assert_eq!(clamp_size(80, 24), (80, 24));
    }

    #[test]
    fn leaky_env() {
        assert!(is_leaky_env("TAURI_ENV_DEBUG"));
        assert!(is_leaky_env("WEBKIT_DISABLE_COMPOSITING_MODE"));
        assert!(is_leaky_env("COLUMNS"));
        assert!(!is_leaky_env("PATH"));
        assert!(!is_leaky_env("HOME"));
    }

    #[test]
    fn stat_parser() {
        let l = "1234 (my (weird) cmd) S 1 1234 4321 34816 1234 4194304 100 0 0 0 0 0";
        assert_eq!(parse_stat_sid(l), Some((1234, 4321)));
        assert_eq!(parse_stat_sid("garbage"), None);
        assert_eq!(parse_stat_sid("1 (a) S 1"), None);
    }
}
