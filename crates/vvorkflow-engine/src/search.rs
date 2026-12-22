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
        .multi_line(true)
        .case_insensitive(!request.match_case)
        .build()
        .map_err(|error| invalid(format!("The query is not a valid expression: {error}")))
}

pub struct Filter {
    include: globset::GlobSet,
    exclude: globset::GlobSet,
    folder: String,
}

fn globs(text: &str) -> Result<globset::GlobSet, EngineError> {
    if text.len() > 4096 {
        return Err(invalid("Path filters are limited to 4096 bytes.".into()));
    }
    let mut set = globset::GlobSetBuilder::new();
    // Commas inside braces and character classes belong to the glob.
    let mut depth = 0usize;
    let fail = |e: globset::Error| invalid(format!("Invalid file pattern. {e}"));
    for part in text.split(|ch| match ch {
        '{' | '[' => {
            depth += 1;
            false
        }
        '}' | ']' => {
            depth = depth.saturating_sub(1);
            false
        }
        ',' => depth == 0,
        _ => false,
    }) {
        let part = part.trim().trim_end_matches('/');
        if part.is_empty() {
            continue;
        }
        let pattern = if part.contains('/') {
            part.trim_start_matches("./").to_owned()
        } else {
            format!("**/{part}")
        };
        for value in [&pattern, &format!("{pattern}/**")] {
            set.add(
                globset::GlobBuilder::new(value)
                    .literal_separator(true)
                    .build()
                    .map_err(fail)?,
            );
        }
    }
    set.build().map_err(fail)
}
impl Filter {
    pub fn new(options: &SearchText) -> Result<Self, EngineError> {
        let folder = options.folder.trim().trim_end_matches('/');
        if !folder.is_empty() {
            crate::files::file_path(folder)?;
        }
        Ok(Self {
            include: globs(&options.include)?,
            exclude: globs(&options.exclude)?,
            folder: if folder.is_empty() {
                String::new()
            } else {
                format!("{folder}/")
            },
        })
    }
    pub fn accepts(&self, path: &str) -> bool {
        path.starts_with(&self.folder)
            && (self.include.is_empty() || self.include.is_match(path))
            && !self.exclude.is_match(path)
    }
}

/// The files of a plain folder, through its handle, sorted, with no `.git`
/// entry in any letter case and no symbolic link. Returns whether the folder has more than
/// [`FILES_LIMIT`] files, which are left out.
pub fn plain_files(dir: &Dir, filter: &Filter) -> (Vec<String>, bool) {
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
            if crate::files::is_git_name(name.as_ref()) {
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
                Ok(kind) if kind.is_file() && filter.accepts(&path) => files.push(path),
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
    let normalized = text.replace("\r\n", "\n");
    let mut version = None;
    let (mut offset, mut line, mut column) = (0, 1, 0);
    for found in matcher.find_iter(&normalized).filter(|m| !m.is_empty()) {
        if matches.len() >= MATCH_LIMIT {
            return true;
        }
        let prefix = &normalized[offset..found.start()];
        let lines = prefix.matches('\n').count() as u32;
        line += lines;
        column = if lines == 0 {
            column + units(prefix)
        } else {
            units(prefix.rsplit('\n').next().unwrap_or_default())
        };
        offset = found.start();
        let before = normalized[..offset].rsplit('\n').next().unwrap_or_default();
        let before = &before[before
            .char_indices()
            .rev()
            .nth(CONTEXT - 1)
            .map_or(0, |(at, _)| at)..];
        let after = normalized[found.end()..]
            .split('\n')
            .next()
            .unwrap_or_default();
        let mut preview = before.to_string();
        preview.extend(found.as_str().chars().take(600));
        if found.as_str().chars().nth(600).is_none() {
            preview.extend(after.chars().take(CONTEXT));
        }
        matches.push(SearchMatch {
            version: version
                .get_or_insert_with(|| crate::files::version(text.as_bytes()))
                .clone(),
            path: path.to_owned(),
            line,
            column,
            preview,
            start: units(before),
            length: units(found.as_str()),
        });
    }
    false
}

/// Search uses the LF offsets of the editor. Copy untouched bytes from the
/// original so that even mixed line endings survive a replacement.
pub fn replace(
    edit: &vvorkflow_protocol::ReplaceMatches,
    original: &str,
) -> Result<String, EngineError> {
    let matcher = matcher(&edit.search)?;
    let normalized = original.replace("\r\n", "\n");
    let replacement = &edit.replacement;
    let too_large = || invalid("The replacement is too large.".into());
    if edit.count == 0
        || edit.count as usize > MATCH_LIMIT
        || original.len() > FILE_LIMIT
        || replacement.len() > FILE_LIMIT
    {
        return Err(too_large());
    }
    let crlf = original.contains("\r\n");
    let mut breaks = original.match_indices("\r\n").map(|(at, _)| at).peekable();
    let mut extra = 0;
    let mut raw = |offset: usize| {
        while breaks.peek().is_some_and(|&at| at < offset + extra) {
            extra += 1;
            breaks.next();
        }
        offset + extra
    };
    let mut result = String::new();
    let mut last = 0;
    let mut count = 0;
    let refs = replacement.matches('$').count();
    for captures in matcher.captures_iter(&normalized) {
        let m = captures.get(0).unwrap();
        if m.is_empty() {
            continue;
        }
        count += 1;
        if count > edit.count {
            break;
        }
        result.push_str(&original[last..raw(m.start())]);
        last = raw(m.end());
        let mut expanded = String::new();
        let value = if edit.search.regex {
            if refs.saturating_mul(m.len()) > crate::TEXT_LIMIT {
                return Err(too_large());
            }
            captures.expand(replacement, &mut expanded);
            &expanded
        } else {
            replacement
        };
        if crlf {
            result.push_str(&value.replace('\n', "\r\n"));
        } else {
            result.push_str(value);
        }
        if result.len() > crate::TEXT_LIMIT {
            return Err(too_large());
        }
    }
    if count != edit.count {
        return Err(invalid("The results changed. Search again.".into()));
    }
    result.push_str(&original[last..]);
    Ok(result)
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
            ..SearchText::default()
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
