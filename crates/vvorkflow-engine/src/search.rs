//! The search of the files of a worktree (`docs/architecture.md`, "Tools",
//! "Search"): the matcher of a query, the files of a plain folder through
//! its handle, the readers of the files, and the matches of the text of one
//! file.

use std::collections::BTreeMap;
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, mpsc};

use cap_std::fs::{Dir, File};
use regex::{Regex, RegexBuilder};
use vvorkflow_protocol::{EngineError, ErrorCode, SearchMatch, SearchText};

/// The most bytes of a file that the search reads: a larger file is left
/// out.
pub const FILE_LIMIT: usize = 1024 * 1024;

/// The most matches of a search.
pub const MATCH_LIMIT: usize = 2_000;

/// The most threads that read the files of a search.
const READERS: usize = 4;

/// The threads that read the files of a search on a machine of `cores`
/// cores: at most [`READERS`], and at most half of the cores, so that a
/// search never takes the whole machine.
fn readers(cores: usize) -> usize {
    (cores / 2).clamp(1, READERS)
}

/// The readers of a search on this computer.
pub(crate) fn reader_count() -> usize {
    readers(std::thread::available_parallelism().map_or(1, |cores| cores.get()))
}

/// The files that the readers of a search read ahead of the file that the
/// matcher takes next, so that at most that many texts wait in memory.
const AHEAD: usize = 16;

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

    /// Whether the folder `path`, or a folder in it, can have a file that
    /// the folder of the filter holds.
    fn may_hold(&self, path: &str) -> bool {
        path.is_empty()
            || self.folder.starts_with(&format!("{path}/"))
            || path.starts_with(&self.folder)
    }
}

/// The files of a plain folder, through its handle, with no `.git` entry in
/// any letter case and no symbolic link, that a filter accepts. It reads
/// one folder at a time, in the order of the names, and goes into each
/// folder at its place, so that the first files come before the walk ends.
/// It stops when `stop` is set.
pub struct PlainFiles<'a> {
    dir: &'a Dir,
    filter: Filter,
    stop: &'a AtomicBool,
    /// Each folder on the way to the current one, with the entries that the
    /// walk did not take yet, the last name first.
    folders: Vec<(String, Vec<(String, bool)>)>,
}

impl<'a> PlainFiles<'a> {
    pub fn new(dir: &'a Dir, filter: Filter, stop: &'a AtomicBool) -> Self {
        let mut walk = Self {
            dir,
            filter,
            stop,
            folders: Vec::new(),
        };
        walk.enter(String::new());
        walk
    }

    fn enter(&mut self, folder: String) {
        if !self.filter.may_hold(&folder) {
            return;
        }
        let opened = if folder.is_empty() {
            self.dir.try_clone()
        } else {
            self.dir.open_dir(&folder)
        };
        // A remote search leaves out a folder on a volume of another computer.
        let Ok(opened) = opened else { return };
        if crate::sharing::check_volume(&opened, &folder).is_err() {
            return;
        }
        let Ok(entries) = opened.entries() else {
            return;
        };
        let mut names: Vec<(String, bool)> = entries
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                if crate::files::is_git_name(name.as_ref()) {
                    return None;
                }
                // The type of the entry itself: a link is neither.
                let kind = entry.file_type().ok()?;
                (kind.is_dir() || kind.is_file()).then_some((name, kind.is_dir()))
            })
            .collect();
        names.sort_unstable_by(|a, b| b.0.cmp(&a.0));
        self.folders.push((folder, names));
    }
}

impl Iterator for PlainFiles<'_> {
    type Item = String;

    fn next(&mut self) -> Option<String> {
        loop {
            if self.stop.load(Ordering::Relaxed) {
                return None;
            }
            let (folder, names) = self.folders.last_mut()?;
            let Some((name, is_folder)) = names.pop() else {
                self.folders.pop();
                continue;
            };
            let path = if folder.is_empty() {
                name
            } else {
                format!("{folder}/{name}")
            };
            if is_folder {
                self.enter(path);
            } else if self.filter.accepts(&path) {
                return Some(path);
            }
        }
    }
}

/// Reads each of `paths` on [`readers`] threads, each with the reader that
/// `reader` makes for it, and gives each text to `take`, in the order of
/// the paths, while `take` returns true. At most [`AHEAD`] paths are read
/// ahead of the one that `take` waits for. Stops when `stop` is set.
pub fn in_order<R, F>(
    paths: impl Iterator<Item = String> + Send,
    stop: &AtomicBool,
    reader: impl Fn() -> F + Sync,
    mut take: impl FnMut(String, R) -> bool,
) where
    R: Send,
    F: FnMut(&str) -> Option<R>,
{
    let (jobs, queue) = mpsc::sync_channel::<(usize, String)>(AHEAD);
    let queue = Mutex::new(queue);
    let (done, results) = mpsc::channel::<(usize, String, Option<R>)>();
    // A token for each path that is out: sent to a reader, and not taken.
    let (tokens, permits) = mpsc::sync_channel::<()>(AHEAD);
    for _ in 0..AHEAD {
        let _ = tokens.send(());
    }
    // The threads of a remote search run under its admission.
    let carried = crate::sharing::carry();
    std::thread::scope(|scope| {
        let walk = carried.clone();
        scope.spawn(move || {
            walk.enter(|| {
                for job in paths.enumerate() {
                    if stop.load(Ordering::Relaxed)
                        || permits.recv().is_err()
                        || jobs.send(job).is_err()
                    {
                        break;
                    }
                }
            });
        });
        for _ in 0..reader_count() {
            let (done, queue, reader) = (done.clone(), &queue, &reader);
            let carried = carried.clone();
            scope.spawn(move || {
                carried.enter(|| {
                    let mut read = reader();
                    loop {
                        let job = queue
                            .lock()
                            .map_err(drop)
                            .and_then(|queue| queue.recv().map_err(drop));
                        let Ok((index, path)) = job else { break };
                        let text = read(&path);
                        if done.send((index, path, text)).is_err() {
                            break;
                        }
                    }
                });
            });
        }
        drop(done);
        let mut waiting = BTreeMap::new();
        let mut next = 0;
        'take: for (index, path, text) in results.iter() {
            waiting.insert(index, (path, text));
            while let Some((path, text)) = waiting.remove(&next) {
                next += 1;
                let _ = tokens.try_send(());
                if stop.load(Ordering::Relaxed) {
                    break 'take;
                }
                if let Some(text) = text
                    && !take(path, text)
                {
                    break 'take;
                }
            }
        }
        // The feeder then stops at its next token, and each reader at its
        // next job or result.
        drop(tokens);
        drop(results);
    });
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

/// Adds the matches of the text of the file `path` to `matches`, while it
/// has fewer than `limit`. Returns whether it left out a match.
pub fn find(
    matcher: &Regex,
    path: &str,
    text: &str,
    matches: &mut Vec<SearchMatch>,
    limit: usize,
) -> bool {
    let normalized = text.replace("\r\n", "\n");
    let mut version = None;
    let (mut offset, mut line, mut column) = (0, 1, 0);
    for found in matcher.find_iter(&normalized).filter(|m| !m.is_empty()) {
        if matches.len() >= limit {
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
/// original so that even mixed line endings survive a replacement. With an
/// `index`, only that match changes, and the others still count, so that a
/// file whose matches changed is refused.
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
    if edit.index.is_some_and(|index| index >= edit.count) {
        return Err(invalid("The match is not in the results.".into()));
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
        if edit.index.is_none_or(|index| index + 1 == count) {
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
        // One match needs the matches of the search only up to its count,
        // which stops at the limit of the matches; all of them need each one.
        if edit.index.is_some() && count == edit.count {
            break;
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
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use super::{AHEAD, Filter, MATCH_LIMIT, PlainFiles, find, in_order, matcher, readers};
    use cap_std::ambient_authority;
    use cap_std::fs::Dir;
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
            MATCH_LIMIT,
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
                MATCH_LIMIT,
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

    #[test]
    fn a_search_reads_with_at_most_half_of_the_cores_and_at_most_four_threads() {
        let counts: Vec<usize> = [1, 2, 3, 4, 6, 8, 16, 64].map(readers).into();
        assert_eq!(counts, [1, 1, 1, 2, 3, 4, 4, 4]);
    }

    #[test]
    fn a_limit_leaves_out_the_matches_after_it() {
        let matcher = matcher(&request("job", false, false, false)).unwrap();
        let mut matches = Vec::new();
        assert!(!find(&matcher, "a", "job job", &mut matches, 2));
        assert!(find(&matcher, "b", "job", &mut matches, 2));
        assert_eq!(matches.len(), 2);
    }

    #[test]
    fn the_readers_give_each_text_in_the_order_of_the_paths_with_no_count_of_files() {
        // More files than the old stop of the search at 20,000 files.
        let paths = || (0..30_000).map(|n| format!("{n}"));
        let stop = AtomicBool::new(false);
        let mut texts = Vec::new();
        in_order(
            paths(),
            &stop,
            // A file that a reader leaves out, such as a binary one.
            || |path: &str| path.parse::<usize>().ok().filter(|n| n % 7 != 0),
            |path, number| {
                assert_eq!(path, number.to_string());
                texts.push(number);
                true
            },
        );
        let expected: Vec<usize> = (0..30_000).filter(|n| n % 7 != 0).collect();
        assert_eq!(texts, expected);
        // The readers keep at most AHEAD texts that the matcher did not take,
        // and one more that a reader starts while the matcher takes a text.
        let (started, taken, most) = (
            AtomicUsize::new(0),
            AtomicUsize::new(0),
            AtomicUsize::new(0),
        );
        in_order(
            paths(),
            &stop,
            || {
                |path: &str| {
                    let ahead =
                        started.fetch_add(1, Ordering::SeqCst) + 1 - taken.load(Ordering::SeqCst);
                    most.fetch_max(ahead, Ordering::SeqCst);
                    Some(path.len())
                }
            },
            |_, _| {
                taken.fetch_add(1, Ordering::SeqCst);
                true
            },
        );
        assert_eq!(taken.load(Ordering::SeqCst), 30_000);
        assert!(most.load(Ordering::SeqCst) <= AHEAD + 1);
    }

    #[test]
    fn the_readers_stop_when_the_matcher_or_the_client_stops() {
        let stop = AtomicBool::new(false);
        let mut taken = 0;
        in_order(
            (0..1_000).map(|n| format!("{n}")),
            &stop,
            || |path: &str| Some(path.to_owned()),
            |_, _| {
                taken += 1;
                taken < 10
            },
        );
        assert_eq!(taken, 10);
        let mut taken = 0;
        in_order(
            (0..1_000).map(|n| format!("{n}")),
            &stop,
            || |path: &str| Some(path.to_owned()),
            |_, _| {
                taken += 1;
                stop.store(taken == 5, Ordering::SeqCst);
                true
            },
        );
        assert_eq!(taken, 5);
    }

    #[test]
    fn a_plain_folder_gives_its_files_folder_by_folder_in_the_order_of_the_names() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path();
        for folder in ["b/d", "a", ".git", "c"] {
            std::fs::create_dir_all(root.join(folder)).unwrap();
        }
        for file in [
            "z.txt",
            "b/d/e.txt",
            "b/c.txt",
            "a/x.txt",
            ".git/config",
            "c/y.md",
        ] {
            std::fs::write(root.join(file), "").unwrap();
        }
        let dir = Dir::open_ambient_dir(root, ambient_authority()).unwrap();
        let stop = AtomicBool::new(false);
        let walk = |filter: SearchText| {
            PlainFiles::new(&dir, Filter::new(&filter).unwrap(), &stop).collect::<Vec<_>>()
        };
        assert_eq!(
            walk(SearchText::default()),
            ["a/x.txt", "b/c.txt", "b/d/e.txt", "c/y.md", "z.txt"]
        );
        let scoped = SearchText {
            folder: "b".into(),
            exclude: "c.txt".into(),
            ..SearchText::default()
        };
        assert_eq!(walk(scoped), ["b/d/e.txt"]);
        stop.store(true, Ordering::SeqCst);
        assert!(walk(SearchText::default()).is_empty());
    }
}
