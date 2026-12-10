//! The search of the files of a worktree (`docs/architecture.md`, "Tools",
//! "Search"): the matcher of a query, the files of a plain folder through
//! its handle, and the matches of the text of one file.

use std::io::Read;
use std::path::Path;

use cap_std::fs::{Dir, File};
use regex::{Regex, RegexBuilder};
use vvorkflow_protocol::{EngineError, ErrorCode, SearchMatch, SearchText};

/// The most bytes of a file that the search reads: a larger file is left
/// out.
pub const FILE_LIMIT: usize = 1024 * 1024;

/// The most matches of a search.
pub const MATCH_LIMIT: usize = 2_000;

/// The most files of a search.
pub const FILES_LIMIT: usize = 20_000;

/// The characters of a preview on each side of the match.
const CONTEXT: usize = 200;

/// The bytes at the start of a file in which a NUL byte tells a binary file.
const BINARY_PROBE: usize = 8 * 1024;

fn invalid(message: String) -> EngineError {
    EngineError {
        code: ErrorCode::InvalidArgument,
        message,
    }
}

/// The matcher of a query. Refuses a query of no character or of more than
/// 1,000, and a regular expression that is not valid (`invalidArgument`).
pub fn matcher(request: &SearchText) -> Result<Regex, EngineError> {
    let count = request.query.chars().count();
    if count == 0 || count > 1_000 {
        return Err(invalid(
            "The query must have 1 to 1,000 characters.".to_owned(),
        ));
    }
    let pattern = if request.regex {
        request.query.clone()
    } else {
        regex::escape(&request.query)
    };
    let pattern = if request.whole_word {
        format!(r"\b(?:{pattern})\b")
    } else {
        pattern
    };
    RegexBuilder::new(&pattern)
        .case_insensitive(!request.match_case)
        .build()
        .map_err(|error| invalid(format!("The query is not a valid expression: {error}")))
}

/// The files of a plain folder, through its handle, sorted, with no `.git`
/// entry and no symbolic link. Returns whether the folder has more than
/// [`FILES_LIMIT`] files, which are left out.
pub fn plain_files(dir: &Dir) -> (Vec<String>, bool) {
    let mut files = Vec::new();
    let mut folders = vec![String::new()];
    while let Some(folder) = folders.pop() {
        let entries = if folder.is_empty() {
            dir.entries()
        } else {
            dir.read_dir(&folder)
        };
        let Ok(entries) = entries else { continue };
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name == ".git" {
                continue;
            }
            let path = if folder.is_empty() {
                name
            } else {
                format!("{folder}/{name}")
            };
            // The type of the entry itself: a link is neither.
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => folders.push(path),
                Ok(kind) if kind.is_file() => files.push(path),
                _ => {}
            }
        }
        if files.len() > FILES_LIMIT {
            break;
        }
    }
    files.sort();
    let truncated = files.len() > FILES_LIMIT;
    files.truncate(FILES_LIMIT);
    (files, truncated)
}

/// Whether the entry at `path` is a symbolic link, which the search does not
/// follow, or is gone.
pub fn is_link(dir: &Dir, path: &Path) -> bool {
    dir.symlink_metadata(path)
        .map_or(true, |data| data.file_type().is_symlink())
}

/// The text of a file to search: none for a file of more than
/// [`FILE_LIMIT`] bytes, and for a binary file.
pub fn text_of(file: File) -> Option<String> {
    let mut bytes = Vec::new();
    file.take(FILE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > FILE_LIMIT || bytes[..bytes.len().min(BINARY_PROBE)].contains(&0) {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn units(text: &str) -> u32 {
    u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX)
}

/// Adds the matches of the text of the file `path` to `matches`, up to
/// [`MATCH_LIMIT`]. Returns whether it reached the limit.
pub fn find(matcher: &Regex, path: &str, text: &str, matches: &mut Vec<SearchMatch>) -> bool {
    for (index, line) in text.split('\n').enumerate() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        // A match of no character, as of `a*`, shows nothing.
        for found in matcher.find_iter(line).filter(|found| !found.is_empty()) {
            if matches.len() >= MATCH_LIMIT {
                return true;
            }
            let from = line[..found.start()]
                .char_indices()
                .rev()
                .nth(CONTEXT - 1)
                .map_or(0, |(at, _)| at);
            let to = line[found.end()..]
                .char_indices()
                .nth(CONTEXT)
                .map_or(line.len(), |(at, _)| found.end() + at);
            matches.push(SearchMatch {
                path: path.to_owned(),
                line: u32::try_from(index + 1).unwrap_or(u32::MAX),
                column: units(&line[..found.start()]),
                preview: line[from..to].to_owned(),
                start: units(&line[from..found.start()]),
                length: units(found.as_str()),
            });
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::{find, matcher};
    use vvorkflow_protocol::SearchText;

    fn request(query: &str, match_case: bool, whole_word: bool, regex: bool) -> SearchText {
        SearchText {
            worktree: "/w".to_owned(),
            query: query.to_owned(),
            match_case,
            whole_word,
            regex,
        }
    }

    #[test]
    fn a_match_counts_utf16_units_and_keeps_its_context() {
        let matcher = matcher(&request("job", false, false, false)).unwrap();
        let mut matches = Vec::new();
        let long = format!("{}JOB{}", "가".repeat(250), "😀".repeat(250));
        find(
            &matcher,
            "a.md",
            &format!("😀 a job\r\n{long}\n"),
            &mut matches,
        );
        assert_eq!(matches.len(), 2);
        let first = &matches[0];
        assert_eq!(
            (first.line, first.column, first.start, first.length),
            (1, 5, 5, 3)
        );
        assert_eq!(first.preview, "😀 a job");
        let second = &matches[1];
        assert_eq!((second.line, second.column, second.length), (2, 250, 3));
        // 200 characters on each side: a smiley is two UTF-16 units.
        assert_eq!(second.start, 200);
        assert_eq!(second.preview.chars().count(), 403);
    }

    #[test]
    fn the_case_the_whole_word_and_the_expression_count() {
        let text = "Job jobs job\n";
        let count = |query: &str, case: bool, word: bool, regex: bool| {
            let mut matches = Vec::new();
            find(
                &matcher(&request(query, case, word, regex)).unwrap(),
                "a",
                text,
                &mut matches,
            );
            matches.len()
        };
        assert_eq!(count("job", false, false, false), 3);
        assert_eq!(count("job", true, false, false), 2);
        assert_eq!(count("job", false, true, false), 2);
        assert_eq!(count("jobs?", false, false, false), 0);
        assert_eq!(count("jobs?", false, true, true), 3);
        assert_eq!(count("x*", false, false, true), 0);
    }

    #[test]
    fn a_query_that_is_empty_too_long_or_not_valid_is_refused() {
        assert!(matcher(&request("", false, false, false)).is_err());
        assert!(matcher(&request(&"a".repeat(1_001), false, false, false)).is_err());
        assert!(matcher(&request("(", false, false, true)).is_err());
        assert!(matcher(&request("(", false, false, false)).is_ok());
    }
}
