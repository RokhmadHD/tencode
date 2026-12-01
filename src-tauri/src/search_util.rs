//! Project search & replace helpers: matcher compilation (literal / whole-word / regex),
//! UTF-16 match columns for the frontend, and per-file replace with CRLF preservation.
//! Commands stay in lib.rs (they must not be `pub`); everything here is plain functions
//! so it can be unit tested without Tauri.

use regex::{Regex, RegexBuilder};
use std::fs;
use std::path::Path;
use walkdir::WalkDir;

/// Directory trees excluded from walk-based commands (managed/noisy output).
pub const SKIP_DIRS: [&str; 5] = [".git", "target", "node_modules", "dist", ".tencode"];
/// Files at or above this size are skipped by search and replace.
pub const MAX_FILE_BYTES: u64 = 1024 * 1024;

/// Search/replace options as sent by the frontend (camelCase JSON).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct SearchOpts {
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
}

pub struct Matcher {
    re: Regex,
}

impl Matcher {
    /// Compile the query into one `Regex`: literal queries are escaped, whole-word wraps the
    /// pattern in `\b`, regex passes through as-is. Patterns able to match the empty string
    /// are rejected — `replace_all` would otherwise insert at every position in every line.
    pub fn new(query: &str, opts: SearchOpts) -> Result<Matcher, String> {
        if query.is_empty() {
            return Err("Empty query".into());
        }
        let core = if opts.regex {
            query.to_string()
        } else {
            regex::escape(query)
        };
        let pattern = if opts.whole_word {
            format!(r"\b(?:{})\b", core)
        } else {
            core
        };
        let re = RegexBuilder::new(&pattern)
            .case_insensitive(!opts.case_sensitive)
            .build()
            .map_err(|e| e.to_string())?;
        if re.find("").is_some() {
            return Err("Pattern can match an empty string".into());
        }
        Ok(Matcher { re })
    }

    /// All non-overlapping matches in one line as `(utf16_col, utf16_len)`. Columns are in
    /// UTF-16 code units (0-based), the same unit as JS string indices, so the frontend can
    /// highlight without recomputing. Zero-length matches are skipped.
    pub fn matches_in_line(&self, line: &str) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        for m in self.re.find_iter(line) {
            let (s, e) = (m.start(), m.end());
            if s == e {
                continue;
            }
            let col = line[..s].encode_utf16().count();
            let len = line[s..e].encode_utf16().count();
            out.push((col, len));
        }
        out
    }

    /// Replace every match in one whole-file text. Returns `None` when nothing matches so the
    /// caller never writes unchanged files. CRLF is preserved: a trailing `\r` of each
    /// `\n`-split line is cut out of the match window and reattached. Replacement follows the
    /// regex crate's expansion syntax (`$0`, `$1`, …). The joined text keeps the original
    /// missing-final-newline.
    pub fn replace_text(&self, text: &str, replacement: &str) -> Option<(String, usize)> {
        let crlf = text.contains("\r\n");
        let mut out = String::with_capacity(text.len());
        let mut count = 0usize;
        let mut changed = false;
        let mut lines = text.split('\n').peekable();
        while let Some(line) = lines.next() {
            let (body, tail) = if crlf && line.ends_with('\r') {
                (&line[..line.len() - 1], "\r")
            } else {
                (line, "")
            };
            let n = self.re.find_iter(body).count();
            if n > 0 {
                changed = true;
                count += n;
                out.push_str(&self.re.replace_all(body, replacement));
            } else {
                out.push_str(body);
            }
            out.push_str(tail);
            if lines.peek().is_some() {
                out.push('\n');
            }
        }
        if !changed {
            return None;
        }
        Some((out, count))
    }
}

/// Walk that prunes `SKIP_DIRS` at the walk level (never the root itself); shared by
/// `list_files`, `search_project` and `project_replace`.
pub fn walk_files(
    root: &Path,
) -> impl Iterator<Item = Result<walkdir::DirEntry, walkdir::Error>> {
    WalkDir::new(root)
        .into_iter()
        .filter_entry(|e| !is_pruned(e))
}

fn is_pruned(entry: &walkdir::DirEntry) -> bool {
    entry.depth() > 0
        && entry.file_type().is_dir()
        && SKIP_DIRS.contains(&entry.file_name().to_string_lossy().as_ref())
}

/// Replace in one file on disk. `Ok(0)` = no match (file untouched); `Err` is a short skip
/// reason (`large` | `binary` | `io: …`) for the frontend report.
pub fn replace_file(path: &Path, m: &Matcher, replacement: &str) -> Result<usize, String> {
    let bytes = fs::read(path).map_err(|e| format!("io: {}", e))?;
    if bytes.len() as u64 >= MAX_FILE_BYTES {
        return Err("large".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "binary".to_string())?;
    let Some((out, count)) = m.replace_text(&text, replacement) else {
        return Ok(0);
    };
    fs::write(path, out.as_bytes()).map_err(|e| format!("io: {}", e))?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;
    use std::fs;

    fn m(query: &str, case_sensitive: bool, whole_word: bool, regex: bool) -> Matcher {
        Matcher::new(
            query,
            SearchOpts { case_sensitive, whole_word, regex },
        )
        .expect("matcher")
    }

    fn cols(mt: &Matcher, line: &str) -> Vec<(usize, usize)> {
        mt.matches_in_line(line)
    }

    #[test]
    fn literal_case_toggles() {
        let ci = m("Cat", false, false, false);
        assert_eq!(cols(&ci, "cat Cat caT"), vec![(0, 3), (4, 3), (8, 3)]);
        let cs = m("Cat", true, false, false);
        assert_eq!(cols(&cs, "cat Cat caT"), vec![(4, 3)]);
    }

    #[test]
    fn whole_word_borders() {
        let mt = m("cat", true, true, false);
        assert_eq!(cols(&mt, "cat category scatter"), vec![(0, 3)]);
        // underscore counts as a word char for \b
        assert!(cols(&mt, "my_cat").is_empty());
    }

    #[test]
    fn regex_and_captures() {
        let mt = m(r"h(i)", true, false, true);
        assert_eq!(cols(&mt, "hi HI hi!"), vec![(0, 2), (6, 2)]);
        let (out, n) = mt.replace_text("hi hi", "<$1>").expect("changed");
        assert_eq!(out, "<i> <i>");
        assert_eq!(n, 2);
    }

    #[test]
    fn invalid_regex_is_err() {
        let o = SearchOpts { regex: true, ..SearchOpts::default() };
        assert!(Matcher::new("(", o).is_err());
        // the same text as a literal is fine
        assert!(Matcher::new("(", SearchOpts::default()).is_ok());
    }

    #[test]
    fn empty_match_rejected() {
        let o = SearchOpts { case_sensitive: false, whole_word: false, regex: true };
        assert!(Matcher::new("a*", o).is_err());
        assert!(Matcher::new("^", o).is_err());
        // literal and whole-word are never empty
        assert!(Matcher::new("a", SearchOpts { whole_word: true, ..o }).is_ok());
    }

    #[test]
    fn utf16_columns() {
        // emoji is 2 UTF-16 units, 4 UTF-8 bytes
        let mt = m("ok", true, false, false);
        assert_eq!(cols(&mt, "a\u{1F600}ok"), vec![(3, 2)]);
    }

    #[test]
    fn replace_preserves_crlf_and_final_newline() {
        let mt = m("a", true, false, false);
        // CRLF body + final newline missing
        let (out, n) = mt.replace_text("a\r\nb\r\na", "X").expect("changed");
        assert_eq!(out, "X\r\nb\r\nX");
        assert_eq!(n, 2);
        // LF body, no final newline
        let (out, n) = mt.replace_text("a\naa", "X").expect("changed");
        assert_eq!(out, "X\nXX");
        assert_eq!(n, 3);
    }

    #[test]
    fn replace_without_match_is_none() {
        let mt = m("zz", true, false, false);
        assert!(mt.replace_text("a\nb\n", "X").is_none());
    }

    #[test]
    fn replace_file_skips_large_binary_and_writes() {
        let dir = env::temp_dir().join(format!("tencode-search-{}", std::process::id()));
        fs::create_dir_all(&dir).expect("mkdir");
        let path = dir.join("f.txt");
        fs::write(&path, "go go go\n").expect("write");
        let mt = m("go", true, false, false);
        assert_eq!(replace_file(&path, &mt, "stop").expect("replaced"), 3);
        assert_eq!(fs::read_to_string(&path).expect("read"), "stop stop stop\n");

        // no match: untouched, Ok(0)
        assert_eq!(replace_file(&path, &m("zzz", true, false, false), "X").expect("none"), 0);
        assert_eq!(fs::read_to_string(&path).expect("read"), "stop stop stop\n");

        // binary: invalid UTF-8 skipped
        let bin = dir.join("b.bin");
        fs::write(&bin, [0, 159, 146, 150]).expect("write");
        assert_eq!(replace_file(&bin, &mt, "X"), Err("binary".into()));

        // large: at or above MAX_FILE_BYTES skipped
        let big = dir.join("big.txt");
        fs::write(&big, "x".repeat(MAX_FILE_BYTES as usize)).expect("write");
        assert_eq!(replace_file(&big, &mt, "X"), Err("large".into()));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn walk_prunes_skip_dirs_but_not_root() {
        let dir = env::temp_dir().join(format!("tencode-walk-{}", std::process::id()));
        let root = dir.join("proj");
        fs::create_dir_all(root.join(".git")).expect("mkdir");
        fs::create_dir_all(root.join("target")).expect("mkdir");
        fs::create_dir_all(root.join("src")).expect("mkdir");
        fs::write(root.join(".git/config"), "x").expect("write");
        fs::write(root.join("target/a.rs"), "x").expect("write");
        fs::write(root.join("src/a.rs"), "x").expect("write");
        let files: Vec<String> = walk_files(&root)
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_file())
            .map(|e| e.path().file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert!(files.contains(&"a.rs".to_string()));
        assert_eq!(files.len(), 1, "pruned trees must not leak: {:?}", files);
        let _ = fs::remove_dir_all(&dir);
    }
}
