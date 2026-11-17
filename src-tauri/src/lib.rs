use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use walkdir::WalkDir;

/// Directory trees excluded from project search (managed/noisy output).
const SKIP_DIRS: [&str; 5] = [".git", "target", "node_modules", "dist", ".tencode"];
/// Skip big files in search so the walk stays responsive on large repos.
const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_MATCHES: usize = 500;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    /// "dir" | "file"
    pub kind: String,
    /// Git badge; list_dir always sets None, the frontend enriches via git_status.
    pub git: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub path: String,
    /// 1-based line number.
    pub line: usize,
    pub text: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitChange {
    pub path: String,
    /// "M" | "A" | "D" | "R" | "?"
    pub status: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionData {
    pub version: u32,
    /// Open file paths, in tab order.
    pub tabs: Vec<String>,
    /// Index into `tabs`; `#[serde(default)]` keeps old/empty sessions loadable.
    #[serde(default)]
    pub active_tab: usize,
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            list_dir,
            read_file,
            write_file,
            open_folder,
            save_file_dialog,
            list_files,
            search_project,
            git_status,
            load_session,
            save_session,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tencode");
}

/// One directory level for the file tree: dirs first, then files, each sorted
/// case-insensitively. Dotfiles are hidden entirely.
#[tauri::command]
fn list_dir(path: String) -> Result<Vec<DirEntry>, String> {
    let mut dirs: Vec<DirEntry> = Vec::new();
    let mut files: Vec<DirEntry> = Vec::new();
    for entry in fs::read_dir(&path).map_err(|e| e.to_string())? {
        // A single unreadable entry shouldn't fail the whole listing.
        let Ok(entry) = entry else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        // Follow symlinks so a link to a directory browses like one.
        let is_dir = fs::metadata(entry.path()).is_ok_and(|m| m.is_dir());
        let item = DirEntry {
            name: name.clone(),
            path: entry.path().to_string_lossy().into_owned(),
            kind: if is_dir { "dir" } else { "file" }.to_string(),
            git: None,
        };
        if is_dir {
            dirs.push(item);
        } else {
            files.push(item);
        }
    }
    let by_name = |a: &DirEntry, b: &DirEntry| a.name.to_lowercase().cmp(&b.name.to_lowercase());
    dirs.sort_by(by_name);
    files.sort_by(by_name);
    dirs.append(&mut files);
    Ok(dirs)
}

#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    match fs::read_to_string(&path) {
        Ok(text) => Ok(text),
        // Invalid UTF-8 shouldn't blank the editor; decode lossy instead.
        Err(_) => {
            let bytes = fs::read(&path).map_err(|e| e.to_string())?;
            Ok(String::from_utf8_lossy(&bytes).into_owned())
        }
    }
}

#[tauri::command]
fn write_file(path: String, contents: String) -> Result<(), String> {
    ensure_parent_dir(Path::new(&path))?;
    fs::write(&path, contents).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_folder() -> Result<Option<String>, String> {
    Ok(rfd::FileDialog::new()
        .set_title("Open folder")
        .pick_folder()
        .map(|p| p.to_string_lossy().into_owned()))
}

/// Recursive file list for Quick Open — absolute paths, dotfiles and build
/// output pruned, capped so huge repos stay responsive.
#[tauri::command]
fn list_files(root: String) -> Result<Vec<String>, String> {
    const MAX_FILES: usize = 5000;
    let mut out = Vec::new();
    for entry in WalkDir::new(&root)
        .into_iter()
        .filter_entry(|e| !is_pruned(e))
    {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy();
        if name.starts_with('.') {
            continue;
        }
        out.push(entry.path().to_string_lossy().into_owned());
        if out.len() >= MAX_FILES {
            break;
        }
    }
    Ok(out)
}

/// Native "save as" dialog: writes `contents` to the picked path (parent dirs
/// created like write_file) and returns it; `Ok(None)` means cancelled.
#[tauri::command]
fn save_file_dialog(default_name: String, contents: String) -> Result<Option<String>, String> {
    let Some(path) = rfd::FileDialog::new()
        .set_title("Save file")
        .set_file_name(&default_name)
        .save_file()
    else {
        return Ok(None);
    };
    ensure_parent_dir(&path)?;
    fs::write(&path, contents).map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Substring search across the project. Trees under SKIP_DIRS are pruned at
/// the walk level (not per entry) and results are capped, keeping the scan
/// bounded even in huge repositories.
#[tauri::command]
fn search_project(
    root: String,
    query: String,
    case_sensitive: bool,
) -> Result<Vec<SearchMatch>, String> {
    if query.is_empty() {
        return Ok(vec![]);
    }
    let needle = if case_sensitive { query } else { query.to_lowercase() };
    let mut matches: Vec<SearchMatch> = Vec::new();
    'walk: for entry in WalkDir::new(&root).into_iter().filter_entry(|e| !is_pruned(e)) {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_file() {
            continue;
        }
        if entry.metadata().is_ok_and(|m| m.len() >= MAX_FILE_BYTES) {
            continue;
        }
        let Ok(bytes) = fs::read(entry.path()) else { continue };
        let path = entry.path().to_string_lossy().into_owned();
        let text = String::from_utf8_lossy(&bytes);
        for (idx, line) in text.lines().enumerate() {
            let hit = if case_sensitive {
                line.contains(needle.as_str())
            } else {
                // Lower both sides so the match is Unicode-aware.
                line.to_lowercase().contains(needle.as_str())
            };
            if hit {
                matches.push(SearchMatch {
                    path: path.clone(),
                    line: idx + 1,
                    text: line.to_string(),
                });
                if matches.len() >= MAX_MATCHES {
                    break 'walk;
                }
            }
        }
    }
    Ok(matches)
}

/// filter_entry predicate: prune managed trees, never the root itself.
fn is_pruned(entry: &walkdir::DirEntry) -> bool {
    entry.depth() > 0
        && entry.file_type().is_dir()
        && SKIP_DIRS.contains(&entry.file_name().to_string_lossy().as_ref())
}

/// `git status --porcelain=v1 --untracked-files=all`, shelled out to avoid a
/// git library. Missing git or a non-repo root means "no changes", not an
/// error the UI has to handle.
#[tauri::command]
fn git_status(root: String) -> Result<Vec<GitChange>, String> {
    let output = match Command::new("git")
        .args(["-C", &root, "status", "--porcelain=v1", "--untracked-files=all"])
        .output()
    {
        Ok(out) if out.status.success() => out,
        _ => return Ok(vec![]),
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut changes: Vec<GitChange> = Vec::new();
    for line in stdout.lines() {
        // Porcelain v1 row: "XY path" — two status chars, one space, then the
        // path (quoted when it contains specials; renames join old -> new).
        if line.len() < 4 {
            continue;
        }
        let xy = &line[..2];
        let rest = line[2..].trim_start();
        if rest.is_empty() {
            continue;
        }
        // For renames keep only the new path; the UI tracks current files.
        let path = unquote(if let Some(pos) = rest.rfind(" -> ") {
            &rest[pos + 4..]
        } else {
            rest
        });
        changes.push(GitChange {
            path: path.to_string(),
            status: map_status(xy).to_string(),
        });
    }
    Ok(changes)
}

/// git quotes exotic paths; strip one pair of surrounding quotes.
fn unquote(path: &str) -> &str {
    if path.len() >= 2 && path.starts_with('"') && path.ends_with('"') {
        &path[1..path.len() - 1]
    } else {
        path
    }
}

/// Strongest-status-first mapping for the badge: M beats A beats D beats R beats ?.
fn map_status(xy: &str) -> &'static str {
    for (flag, label) in [('M', "M"), ('A', "A"), ('D', "D"), ('R', "R"), ('?', "?")] {
        if xy.contains(flag) {
            return label;
        }
    }
    "M"
}

fn session_path(root: &str) -> PathBuf {
    Path::new(root).join(".tencode").join("session.json")
}

#[tauri::command]
fn load_session(root: String) -> Result<Option<SessionData>, String> {
    // Missing or corrupt session simply means "start fresh".
    let Ok(raw) = fs::read_to_string(session_path(&root)) else {
        return Ok(None);
    };
    Ok(serde_json::from_str(&raw).ok())
}

#[tauri::command]
fn save_session(root: String, session: SessionData) -> Result<(), String> {
    let path = session_path(&root);
    ensure_parent_dir(&path)?;
    let raw = serde_json::to_string_pretty(&session).map_err(|e| e.to_string())?;
    fs::write(path, raw).map_err(|e| e.to_string())
}

fn ensure_parent_dir(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        // Guard the empty parent of a bare filename; create_dir_all("") errors.
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
