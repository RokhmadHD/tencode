//! Git helpers: porcelain parsing, path confinement, capped/safe `git` runner.
//! Commands stay in lib.rs (they must not be `pub`); everything here is plain functions
//! so it can be unit tested without Tauri.

use serde::Serialize;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

pub const MAX_DIFF_BYTES: usize = 512 * 1024;
pub const MAX_PATHS: usize = 1000;
const MAX_ERR_CHARS: usize = 500;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitEntry {
    /// Relative to the workspace root (repo prefix removed).
    pub path: String,
    /// Index (X) letter, "" for none. Untracked: "".
    pub index: String,
    /// Worktree (Y) letter, "" for none. Untracked: "?".
    pub worktree: String,
    pub conflict: bool,
    /// Old path of a rename/copy ("" otherwise), relative to the workspace root.
    pub orig: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiff {
    pub text: String,
    pub binary: bool,
    pub truncated: bool,
    pub empty: bool,
}

fn letter(c: char) -> String {
    if c == ' ' {
        String::new()
    } else {
        c.to_string()
    }
}

fn is_conflict(x: char, y: char) -> bool {
    matches!((x, y), ('D', 'D') | ('A', 'U') | ('U', 'D') | ('U', 'A') | ('D', 'U') | ('A', 'A') | ('U', 'U'))
}

/// Parse `git status --porcelain=v1 -z`. Records are `XY path\0`; renames/copies add the
/// original path as the following record. Ignored (`!!`) entries are skipped.
pub fn parse_porcelain(raw: &str) -> Vec<GitEntry> {
    let mut out = Vec::new();
    let mut it = raw.split('\0');
    while let Some(rec) = it.next() {
        let mut chars = rec.chars();
        let (Some(x), Some(y), Some(sp)) = (chars.next(), chars.next(), chars.next()) else {
            continue;
        };
        if sp != ' ' {
            continue;
        }
        let path: String = chars.collect();
        if path.is_empty() || (x == '!' && y == '!') {
            continue;
        }
        let orig = if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            it.next().unwrap_or("").to_string()
        } else {
            String::new()
        };
        let untracked = x == '?' && y == '?';
        out.push(GitEntry {
            path,
            index: if untracked { String::new() } else { letter(x) },
            worktree: if untracked { "?".to_string() } else { letter(y) },
            conflict: is_conflict(x, y),
            orig,
        });
    }
    out
}

/// Remove the repo-relative workspace prefix (`sub/`, from `rev-parse --show-prefix`);
/// entries outside the workspace are dropped.
pub fn strip_prefix_entries(entries: Vec<GitEntry>, prefix: &str) -> Vec<GitEntry> {
    if prefix.is_empty() {
        return entries;
    }
    entries
        .into_iter()
        .filter_map(|mut e| {
            e.path = e.path.strip_prefix(prefix)?.to_string();
            e.orig = e.orig.strip_prefix(prefix).map(str::to_string).unwrap_or_default();
            Some(e)
        })
        .collect()
}

/// Resolve an absolute path (possibly deleted) to a path relative to `root`.
/// Only the nearest existing ancestor is canonicalized, the item itself is never followed.
pub fn resolve_git_path(root: &Path, path: &str) -> Result<String, String> {
    let p = Path::new(path);
    if !p.is_absolute() || path.contains('\0') {
        return Err("Invalid path".to_string());
    }
    if p.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err("Invalid path".to_string());
    }
    let name = p.file_name().ok_or_else(|| "Invalid path".to_string())?;
    let mut anc = p.parent().ok_or_else(|| "Invalid path".to_string())?;
    let mut rest: Vec<&std::ffi::OsStr> = vec![name];
    let canon = loop {
        if let Ok(c) = std::fs::canonicalize(anc) {
            break c;
        }
        let n = anc.file_name().ok_or_else(|| "Not found".to_string())?;
        rest.push(n);
        anc = anc.parent().ok_or_else(|| "Not found".to_string())?;
    };
    let mut full: PathBuf = canon;
    for n in rest.iter().rev() {
        full.push(n);
    }
    // The root itself canonicalizes to `root`; it is not a valid file target.
    if std::fs::canonicalize(p).is_ok_and(|c| c == root) {
        return Err("Cannot use the workspace root".to_string());
    }
    let rel = full.strip_prefix(root).map_err(|_| "Path is outside the workspace".to_string())?;
    if rel.as_os_str().is_empty() {
        return Err("Cannot use the workspace root".to_string());
    }
    rel.to_str().map(str::to_string).ok_or_else(|| "Invalid path".to_string())
}

pub fn is_binary_diff(text: &str) -> bool {
    text.lines().any(|l| l.starts_with("Binary files ") || l.starts_with("GIT binary patch"))
}

/// Lossy-decode, cutting a truncated buffer at the last full line.
pub fn cap_text(mut bytes: Vec<u8>, truncated: bool) -> String {
    if truncated {
        if let Some(pos) = bytes.iter().rposition(|&b| b == b'\n') {
            bytes.truncate(pos + 1);
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

pub fn clip_error(stderr: &str) -> String {
    let t = stderr.trim();
    if t.is_empty() {
        "git failed".to_string()
    } else {
        t.chars().take(MAX_ERR_CHARS).collect()
    }
}

const MAX_BRANCHES: usize = 2000;

/// Cheap shape check before handing a name to git (blocks options and `@{-1}` expansion).
pub fn valid_branch_shape(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("Enter a branch name".to_string());
    }
    if name.len() > 255 {
        return Err("Branch name is too long".to_string());
    }
    if name.contains('\0') || name.contains('\n') || name.contains('\r') {
        return Err("Invalid branch name".to_string());
    }
    if name.starts_with('-') {
        return Err("Branch name cannot start with '-'".to_string());
    }
    if name.trim() != name {
        return Err("Branch name cannot start or end with a space".to_string());
    }
    if name == "@" || name.contains("@{") {
        return Err(format!("'{name}' is not a valid branch name"));
    }
    Ok(())
}

/// Branch names from `for-each-ref --format=%(refname)` output, order kept, capped.
pub fn parse_for_each_ref(raw: &str) -> Vec<String> {
    raw.lines()
        .filter_map(|l| l.trim_end().strip_prefix("refs/heads/"))
        .filter(|n| !n.is_empty())
        .take(MAX_BRANCHES)
        .map(str::to_string)
        .collect()
}

/// Short, readable reason for a failed `git checkout`.
pub fn summarize_checkout_error(stderr: &str, target: &str) -> String {
    if stderr.contains("would be overwritten") {
        let files: Vec<&str> = stderr
            .lines()
            .filter_map(|l| l.strip_prefix('\t'))
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect();
        let shown: Vec<&str> = files.iter().take(5).copied().collect();
        let mut list = shown.join(", ");
        if files.len() > shown.len() {
            list.push_str(&format!(", +{} more", files.len() - shown.len()));
        }
        let list = if list.is_empty() { String::new() } else { format!(" ({list})") };
        return format!("Cannot switch to '{target}': local changes would be overwritten{list}. Commit or stash them first.");
    }
    if stderr.contains("unmerged") || stderr.contains("needs merge") {
        return "Cannot switch: resolve merge conflicts first.".to_string();
    }
    clip_error(stderr)
}

pub struct GitOut {
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub truncated: bool,
}

impl GitOut {
    pub fn ok(&self) -> bool {
        self.code == Some(0)
    }
    pub fn out_str(&self) -> String {
        String::from_utf8_lossy(&self.stdout).trim().to_string()
    }
}

pub struct Opts<'a> {
    pub stdin: Option<&'a [u8]>,
    /// Max stdout bytes kept; beyond it the child is killed and `truncated` is set.
    pub cap: Option<usize>,
    /// `GIT_OPTIONAL_LOCKS=0` for read-only calls.
    pub read_only: bool,
}

impl Opts<'_> {
    pub fn new() -> Opts<'static> {
        Opts { stdin: None, cap: None, read_only: false }
    }
}

/// Run `git -C root <args>` without a shell: separate args, no prompts, stable messages.
pub fn run_git(root: &Path, args: &[&str], opts: Opts) -> Result<GitOut, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(root)
        .args(["-c", "core.quotepath=off"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env("GIT_EDITOR", "true")
        .stdin(if opts.stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if opts.read_only {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "Git is not installed".to_string()
        } else {
            e.to_string()
        }
    })?;
    if let (Some(data), Some(mut si)) = (opts.stdin, child.stdin.take()) {
        let data = data.to_vec();
        std::thread::spawn(move || {
            let _ = si.write_all(&data);
        });
    }
    let mut se = child.stderr.take().ok_or("no stderr")?;
    let err_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = (&mut se).take(1 << 20).read_to_end(&mut buf);
        buf
    });
    let mut so = child.stdout.take().ok_or("no stdout")?;
    let mut stdout = Vec::new();
    let mut truncated = false;
    match opts.cap {
        Some(cap) => {
            let _ = (&mut so).take(cap as u64 + 1).read_to_end(&mut stdout);
            if stdout.len() > cap {
                stdout.truncate(cap);
                truncated = true;
                let _ = child.kill();
            }
        }
        None => {
            let _ = so.read_to_end(&mut stdout);
        }
    }
    drop(so);
    let status = child.wait().map_err(|e| e.to_string())?;
    let stderr = String::from_utf8_lossy(&err_thread.join().unwrap_or_default()).into_owned();
    Ok(GitOut { code: if truncated { Some(0) } else { status.code() }, stdout, stderr, truncated })
}

/* ------------------------------------------------------ HEAD baselines (gutter) */

pub const MAX_BASE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_BASE_PATHS: usize = 64;
/// Total blob bytes requested from one `cat-file --batch`.
pub const MAX_BATCH_BYTES: usize = 16 * 1024 * 1024;
const BINARY_SNIFF: usize = 8000;

/// Result per requested path. `status`: ok | missing | binary | large | skip | norepo.
/// `text` is only filled for `ok`.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitBase {
    pub status: String,
    pub text: String,
}

impl GitBase {
    pub fn new(status: &str) -> GitBase {
        GitBase { status: status.to_string(), text: String::new() }
    }
}

/// One line of `git cat-file --batch-check` output. Tree/commit/ambiguous map to `Other`.
#[derive(Debug, PartialEq)]
pub enum BatchLine {
    Blob { oid: String, size: u64 },
    Missing,
    Other,
}

fn is_hex_oid(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Parse `--batch-check` output: exactly one line per input, `None` on a count mismatch.
pub fn parse_batch_check(raw: &str, n: usize) -> Option<Vec<BatchLine>> {
    let mut lines: Vec<&str> = raw.split('\n').collect();
    if lines.last() == Some(&"") {
        lines.pop();
    }
    if lines.len() != n {
        return None;
    }
    Some(
        lines
            .into_iter()
            .map(|l| {
                let t: Vec<&str> = l.split(' ').collect();
                if t.len() == 3 && is_hex_oid(t[0]) && t[1] == "blob" {
                    if let Ok(size) = t[2].parse::<u64>() {
                        return BatchLine::Blob { oid: t[0].to_string(), size };
                    }
                }
                if l.ends_with(" missing") {
                    BatchLine::Missing
                } else {
                    BatchLine::Other
                }
            })
            .collect(),
    )
}

/// Same heuristic as git: a NUL byte in the first 8000 bytes.
pub fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(BINARY_SNIFF).any(|&b| b == 0)
}

/// Parse `cat-file --batch` output for blobs of known sizes: `<oid> blob <size>\n<bytes>\n`
/// per object, in order. `None` when a header or length does not match.
pub fn parse_batch_blobs(raw: &[u8], sizes: &[u64]) -> Option<Vec<Vec<u8>>> {
    let mut pos = 0usize;
    let mut out = Vec::with_capacity(sizes.len());
    for &size in sizes {
        let nl = raw.get(pos..)?.iter().position(|&b| b == b'\n')? + pos;
        let head = std::str::from_utf8(&raw[pos..nl]).ok()?;
        let t: Vec<&str> = head.split(' ').collect();
        if t.len() != 3 || !is_hex_oid(t[0]) || t[1] != "blob" || t[2].parse::<u64>().ok()? != size {
            return None;
        }
        let start = nl + 1;
        let end = start.checked_add(usize::try_from(size).ok()?)?;
        if raw.get(end) != Some(&b'\n') {
            return None;
        }
        out.push(raw[start..end].to_vec());
        pos = end + 1;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const OID: &str = "0123456789abcdef0123456789abcdef01234567";

    #[test]
    fn batch_check_parse() {
        let raw = format!("{OID} blob 12\nHEAD:./gone missing\n{OID} tree 0\nHEAD:./a blob 5 missing\nHEAD:./x ambiguous\n");
        let v = parse_batch_check(&raw, 5).unwrap();
        assert_eq!(v[0], BatchLine::Blob { oid: OID.to_string(), size: 12 });
        assert_eq!(v[1], BatchLine::Missing);
        assert_eq!(v[2], BatchLine::Other);
        assert_eq!(v[3], BatchLine::Missing);
        assert_eq!(v[4], BatchLine::Other);
        assert!(parse_batch_check(&raw, 4).is_none());
        assert!(parse_batch_check(&raw, 6).is_none());
        assert_eq!(parse_batch_check("", 0).unwrap().len(), 0);
    }

    #[test]
    fn batch_blobs_parse() {
        let mut raw = Vec::new();
        raw.extend_from_slice(format!("{OID} blob 5\na\nb\0c\n").as_bytes());
        raw.extend_from_slice(format!("{OID} blob 0\n\n").as_bytes());
        raw.extend_from_slice(format!("{OID} blob 2\n\n\n\n").as_bytes());
        let v = parse_batch_blobs(&raw, &[5, 0, 2]).unwrap();
        assert_eq!(v[0], b"a\nb\0c");
        assert!(v[1].is_empty());
        assert_eq!(v[2], b"\n\n");
        assert!(parse_batch_blobs(&raw, &[4, 0, 2]).is_none(), "wrong length");
        assert!(parse_batch_blobs(&raw, &[5, 0, 2, 1]).is_none(), "missing entry");
        assert!(parse_batch_blobs(b"zz blob 1\nx\n", &[1]).is_none(), "bad header");
        assert!(parse_batch_blobs(format!("{OID} blob 3\nabc").as_bytes(), &[3]).is_none(), "no trailing newline");
        assert!(parse_batch_blobs(b"", &[]).unwrap().is_empty());
    }

    #[test]
    fn binary_sniff() {
        assert!(looks_binary(&[1, 0, 2]));
        assert!(!looks_binary(b"text\nonly"));
        let mut late = vec![b'a'; 8000];
        late.push(0);
        assert!(!looks_binary(&late));
    }

    #[test]
    fn porcelain_basic() {
        let raw = " M a.rs\0A  new file.txt\0?? \u{e9}\u{e9}.txt\0D  gone\0 D gone2\0MM both\0";
        let e = parse_porcelain(raw);
        assert_eq!(e.len(), 6);
        assert_eq!((e[0].index.as_str(), e[0].worktree.as_str()), ("", "M"));
        assert_eq!(e[1].path, "new file.txt");
        assert_eq!((e[1].index.as_str(), e[1].worktree.as_str()), ("A", ""));
        assert_eq!((e[2].index.as_str(), e[2].worktree.as_str()), ("", "?"));
        assert_eq!(e[2].path, "\u{e9}\u{e9}.txt");
        assert_eq!((e[5].index.as_str(), e[5].worktree.as_str()), ("M", "M"));
        assert!(e.iter().all(|x| !x.conflict));
    }

    #[test]
    fn porcelain_rename_and_conflict() {
        let e = parse_porcelain("R  new.rs\0old.rs\0UU c.txt\0AA d.txt\0 M z\0");
        assert_eq!(e.len(), 4);
        assert_eq!((e[0].path.as_str(), e[0].orig.as_str()), ("new.rs", "old.rs"));
        assert!(e[1].conflict && e[2].conflict && !e[3].conflict);
        assert_eq!(e[3].path, "z");
    }

    #[test]
    fn porcelain_odd_names_and_ignored() {
        let e = parse_porcelain("?? -dash\0?? a\nb\0!! ign\0?? x\0");
        let paths: Vec<_> = e.iter().map(|x| x.path.as_str()).collect();
        assert_eq!(paths, vec!["-dash", "a\nb", "x"]);
        assert!(parse_porcelain("").is_empty());
        assert!(parse_porcelain("garbage\0").is_empty());
    }

    #[test]
    fn prefix_strip() {
        let e = parse_porcelain(" M sub/a\0 M other/b\0R  sub/n\0other/o\0");
        let s = strip_prefix_entries(e, "sub/");
        assert_eq!(s.len(), 2);
        assert_eq!(s[0].path, "a");
        assert_eq!((s[1].path.as_str(), s[1].orig.as_str()), ("n", ""));
    }

    #[test]
    fn binary_and_cap() {
        assert!(is_binary_diff("diff --git a/x b/x\nBinary files a/x and b/x differ\n"));
        assert!(is_binary_diff("GIT binary patch\nliteral 1\n"));
        assert!(!is_binary_diff("+Binary files in text\n"));
        assert_eq!(cap_text(b"a\nb\ncc".to_vec(), true), "a\nb\n");
        assert_eq!(cap_text(b"a\nb\ncc".to_vec(), false), "a\nb\ncc");
        assert_eq!(clip_error("  \n"), "git failed");
        assert_eq!(clip_error(&"x".repeat(900)).len(), 500);
    }

    #[test]
    fn branch_helpers() {
        for bad in ["", "-x", "@", "a@{b}", "a\0b", " x", "x ", "a\nb"] {
            assert!(valid_branch_shape(bad).is_err(), "{bad:?}");
        }
        assert!(valid_branch_shape("feat/x-1").is_ok());
        assert!(valid_branch_shape(&"a".repeat(256)).is_err());
        let l = parse_for_each_ref("refs/heads/main\nrefs/heads/feat/x\nrefs/remotes/o/y\n");
        assert_eq!(l, vec!["main", "feat/x"]);
        let one = "error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\nPlease commit";
        let m = summarize_checkout_error(one, "dev");
        assert!(m.contains("'dev'") && m.contains("(a.txt)") && m.contains("would be overwritten"));
        let many: String = (0..7).map(|i| format!("\tf{i}\n")).collect();
        let m = summarize_checkout_error(&format!("would be overwritten\n{many}"), "x");
        assert!(m.contains("f4") && !m.contains("f5") && m.contains("+2 more"));
        assert!(summarize_checkout_error("foo: needs merge", "x").contains("merge conflicts"));
        assert_eq!(summarize_checkout_error("", "x"), "git failed");
        assert_eq!(summarize_checkout_error("fatal: nope\n", "x"), "fatal: nope");
    }

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tencode-gu-{}-{tag}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        fs::canonicalize(d).unwrap()
    }

    #[test]
    fn resolve_git_path_confinement() {
        let t = tmp("resolve");
        let root = t.join("root");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("f.txt"), "x").unwrap();
        fs::write(t.join("out.txt"), "x").unwrap();
        let p = |x: &Path| x.to_string_lossy().into_owned();
        assert_eq!(resolve_git_path(&root, &p(&root.join("f.txt"))).unwrap(), "f.txt");
        // deleted file and deleted dir are fine
        assert_eq!(resolve_git_path(&root, &p(&root.join("gone.txt"))).unwrap(), "gone.txt");
        assert_eq!(resolve_git_path(&root, &p(&root.join("gone/dir/x"))).unwrap(), "gone/dir/x");
        assert_eq!(resolve_git_path(&root, &p(&root.join("-dash"))).unwrap(), "-dash");
        assert!(resolve_git_path(&root, &p(&t.join("out.txt"))).is_err());
        assert!(resolve_git_path(&root, &format!("{}/sub/../../out.txt", root.display())).is_err());
        assert!(resolve_git_path(&root, "f.txt").is_err());
        assert!(resolve_git_path(&root, &p(&root)).is_err());
        assert!(resolve_git_path(&root, "/").is_err());
        assert!(resolve_git_path(&root, &format!("{}/a\0b", root.display())).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&t, root.join("escape")).unwrap();
            assert!(resolve_git_path(&root, &p(&root.join("escape/out.txt"))).is_err());
            // the link itself is addressable (treated as a link)
            assert_eq!(resolve_git_path(&root, &p(&root.join("escape"))).unwrap(), "escape");
        }
        let _ = fs::remove_dir_all(&t);
    }
}
