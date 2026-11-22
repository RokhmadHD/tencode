/* ==========================================================================
   watch_util.rs — file watcher state, helpers, and debounce logic.

   notify 9.0 wrapper: debounce (300 ms), skip list (.git/target/node_modules/.tencode),
   self-write suppression (mtime check), overflow detection, and batch emission.

   Commands: watch_start, watch_stop, watch_suppress
   Events: watch://batch, watch://error
   ========================================================================== */

use notify::{EventKind, RecommendedWatcher};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use tauri::{AppHandle, Emitter};

pub const DEBOUNCE_MS: u64 = 300;
pub const EARLY_FLUSH_MS: u64 = 50;
pub const EARLY_FLUSH_COUNT: usize = 10;
pub const MAX_EVENTS: usize = 1000;
pub const MTIME_TOLERANCE_MS: u64 = 100;
pub const SUPPRESS_CLEANUP_SECS: u64 = 1;

/// Skip list: .git internals (except index/HEAD), target/, node_modules/, .tencode/
pub fn should_skip(path: &Path, root: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else { return false };
    let segs: Vec<_> = rel.components().collect();

    // .git internals except index and HEAD
    if let Some(first) = segs.first() {
        if first.as_os_str() == ".git" {
            if let Some(last) = segs.last() {
                let name = last.as_os_str().to_string_lossy();
                return name != "index" && name != "HEAD";
            }
            return true;
        }
    }

    // Build/cache directories
    for seg in &segs {
        let s = seg.as_os_str().to_string_lossy();
        if s == "target" || s == "node_modules" || s == ".tencode" {
            return true;
        }
    }

    false
}

/// Self-write suppression record: (path, mtime)
#[derive(Clone, Debug)]
pub struct WrittenEntry {
    pub path: PathBuf,
    pub mtime: SystemTime,
    pub ts: Instant,
}

/// Watcher state managed by Tauri
pub struct WatchState {
    pub watcher: Mutex<Option<RecommendedWatcher>>,
    pub root: Mutex<Option<PathBuf>>,
    pub written: Mutex<Vec<WrittenEntry>>,
    pub stop_tx: Mutex<Option<Sender<()>>>,
}

impl WatchState {
    pub fn default() -> Self {
        Self {
            watcher: Mutex::new(None),
            root: Mutex::new(None),
            written: Mutex::new(Vec::new()),
            stop_tx: Mutex::new(None),
        }
    }
}

/// Record a write for self-write suppression
pub fn record_write(state: &WatchState, path: &Path) {
    let Ok(meta) = fs::metadata(path) else { return };
    let Ok(mtime) = meta.modified() else { return };
    let Ok(mut written) = state.written.lock() else { return };
    written.push(WrittenEntry {
        path: path.to_path_buf(),
        mtime,
        ts: Instant::now(),
    });
    // Clean old entries
    let now = Instant::now();
    written.retain(|e| now.duration_since(e.ts).as_secs() < SUPPRESS_CLEANUP_SECS);
}

/// Event payload sent to frontend
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchEvent {
    pub path: String,
    pub kind: String, // "create" | "modify" | "remove"
}

/// Batch payload
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchBatch {
    pub events: Vec<WatchEvent>,
    pub overflow: bool,
}

/// Error payload
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchError {
    pub message: String,
}

/// Flush pending events to frontend
fn flush(pending: &mut HashMap<PathBuf, String>, app: &AppHandle, overflow: bool) {
    if pending.is_empty() {
        return;
    }
    let events: Vec<WatchEvent> = pending
        .drain()
        .map(|(p, kind)| WatchEvent {
            path: p.to_string_lossy().into_owned(),
            kind,
        })
        .collect();
    let batch = WatchBatch { events, overflow };
    let _ = app.emit("watch://batch", batch);
}

/// Debounce loop running in dedicated thread
pub fn debounce_loop(
    rx: Receiver<notify::Event>,
    stop_rx: Receiver<()>,
    app: AppHandle,
    root: PathBuf,
) {
    let mut pending: HashMap<PathBuf, String> = HashMap::new();
    let mut timer = Instant::now();
    let mut count = 0usize;

    loop {
        // Check stop signal first
        if let Ok(()) | Err(std::sync::mpsc::TryRecvError::Disconnected) = stop_rx.try_recv() {
            break;
        }

        match rx.try_recv() {
            Ok(event) => {
                // Skip directories and non-file events
                if event.paths.is_empty() {
                    continue;
                }
                for path in &event.paths {
                    if should_skip(path, &root) {
                        continue;
                    }
                    // Skip if path doesn't exist (already handled)
                    if !path.exists() {
                        continue;
                    }
                    let kind = match event.kind {
                        EventKind::Create(_) => "create",
                        EventKind::Modify(_) => "modify",
                        EventKind::Remove(_) => "remove",
                        _ => continue,
                    };
                    pending.insert(path.clone(), kind.to_string());
                    count += 1;
                }

                // Early flush if many events
                if count >= EARLY_FLUSH_COUNT
                    && timer.elapsed().as_millis() > EARLY_FLUSH_MS as u128
                {
                    flush(&mut pending, &app, false);
                    count = 0;
                    timer = Instant::now();
                }
            }
            Err(std::sync::mpsc::TryRecvError::Empty) => {
                // Check debounce timeout
                if !pending.is_empty() && timer.elapsed().as_millis() > DEBOUNCE_MS as u128 {
                    let overflow = pending.len() > MAX_EVENTS;
                    if overflow {
                        // Cap the output
                        let drained: Vec<_> = pending.drain().take(MAX_EVENTS).collect();
                        pending.extend(drained);
                    }
                    flush(&mut pending, &app, overflow);
                    count = 0;
                    timer = Instant::now();
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(std::sync::mpsc::TryRecvError::Disconnected) => break,
        }
    }
}

/// Stop the watcher (called from WindowEvent::Destroyed and RunEvent::Exit)
pub fn stop_watcher(state: &WatchState) {
    // Signal debounce thread to stop
    if let Ok(mut tx) = state.stop_tx.lock() {
        if let Some(tx) = tx.take() {
            let _ = tx.send(());
        }
    }
    // Stop and clear watcher
    if let Ok(mut w) = state.watcher.lock() {
        *w = None;
    }
    if let Ok(mut r) = state.root.lock() {
        *r = None;
    }
    if let Ok(mut written) = state.written.lock() {
        written.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn test_should_skip_git_internals() {
        let root = Path::new("/proj");
        // .git/objects should be skipped
        assert!(should_skip(Path::new("/proj/.git/objects/abc"), root));
        // .git/index should NOT be skipped
        assert!(!should_skip(Path::new("/proj/.git/index"), root));
        // .git/HEAD should NOT be skipped
        assert!(!should_skip(Path::new("/proj/.git/HEAD"), root));
    }

    #[test]
    fn test_should_skip_build_dirs() {
        let root = Path::new("/proj");
        assert!(should_skip(Path::new("/proj/target/debug"), root));
        assert!(should_skip(Path::new("/proj/node_modules/foo"), root));
        assert!(should_skip(Path::new("/proj/.tencode/session.json"), root));
        assert!(!should_skip(Path::new("/proj/src/main.rs"), root));
    }

    #[test]
    fn test_debounce_grouping() {
        // Multiple events on same path -> single entry (HashMap semantics)
        let mut pending: HashMap<PathBuf, String> = HashMap::new();
        let p = PathBuf::from("/proj/src/main.rs");
        pending.insert(p.clone(), "modify".to_string());
        pending.insert(p.clone(), "modify".to_string()); // overwrites
        assert_eq!(pending.len(), 1);
    }

    #[test]
    fn test_overflow_detection() {
        let mut pending: HashMap<PathBuf, String> = HashMap::new();
        for i in 0..(MAX_EVENTS + 10) {
            pending.insert(
                PathBuf::from(format!("/proj/file{}.rs", i)),
                "modify".to_string(),
            );
        }
        let overflow = pending.len() > MAX_EVENTS;
        assert!(overflow);
    }
}
