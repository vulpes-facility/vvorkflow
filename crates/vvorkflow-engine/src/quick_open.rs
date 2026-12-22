//! Quick Open (`docs/architecture/tools.md`, "Search"): the rank of a
//! path for the text of Quick Open, and the best paths of a list, which the
//! engine keeps in a bounded heap, so a worktree of each size costs the
//! memory of the paths that Quick Open shows.

use std::collections::BinaryHeap;
use std::sync::atomic::{AtomicBool, Ordering};

use vvorkflow_protocol::FileMatch;

/// The files that Quick Open shows for each worktree.
pub const SHOWN: usize = 100;

/// The text of Quick Open as the rank compares it: with no space at its
/// ends, in lower case, and with `/` for `\`.
pub fn needle(query: &str) -> String {
    query.trim().to_lowercase().replace('\\', "/")
}

/// The count of UTF-16 code units of a text, as the web UI counts.
fn units(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// The rank of `path` for `needle` ([`FileMatch::score`]): for the letters
/// in order, 4 and the place after the last letter, in UTF-16 code units.
/// None when the path does not have the letters of the needle in order.
pub fn score(needle: &str, path: &str) -> Option<u32> {
    let value = path.to_lowercase();
    let name = &value[value.rfind('/').map_or(0, |at| at + 1)..];
    let fixed = if name == needle {
        0
    } else if name.starts_with(needle) {
        1
    } else if name.contains(needle) {
        2
    } else if value.contains(needle) {
        3
    } else {
        let mut letters = value.char_indices();
        let mut end = 0;
        for wanted in needle.chars() {
            let (at, found) = letters.find(|(_, letter)| *letter == wanted)?;
            end = at + found.len_utf8();
        }
        return u32::try_from(4 + units(&value[..end])).ok();
    };
    Some(fixed)
}

/// A path in the heap of the best ones: the worst one on top.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Ranked {
    score: u32,
    length: usize,
    index: usize,
    path: String,
}

/// The best `count` of `paths` of `worktree` for `needle`, the best first:
/// a lower score, then a shorter path, then the earlier path. Stops when
/// `stop` is set.
pub fn best<P: AsRef<str>>(
    needle: &str,
    worktree: &str,
    paths: impl Iterator<Item = P>,
    count: usize,
    stop: &AtomicBool,
) -> Vec<FileMatch> {
    let mut heap = BinaryHeap::<Ranked>::with_capacity(count + 1);
    for (index, path) in paths.enumerate() {
        if index % 1024 == 0 && stop.load(Ordering::Relaxed) {
            break;
        }
        let path = path.as_ref();
        let Some(score) = score(needle, path) else {
            continue;
        };
        // The index of a path is its own, so the path never decides the
        // order, and only a path that goes into the heap is copied.
        let length = units(path);
        let better =
            |worst: &Ranked| (score, length, index) < (worst.score, worst.length, worst.index);
        if heap.len() >= count {
            if !heap.peek().is_some_and(better) {
                continue;
            }
            heap.pop();
        }
        heap.push(Ranked {
            score,
            length,
            index,
            path: path.to_owned(),
        });
    }
    heap.into_sorted_vec()
        .into_iter()
        .map(|ranked| FileMatch {
            worktree: worktree.to_owned(),
            path: ranked.path,
            score: ranked.score,
        })
        .collect()
}

/// The best [`SHOWN`] files of the lists of the worktrees, each list the best
/// first: a lower score, then a shorter path, then the earlier worktree, then
/// the earlier path.
pub fn merge(lists: Vec<Vec<FileMatch>>) -> Vec<FileMatch> {
    let mut files: Vec<FileMatch> = lists.into_iter().flatten().collect();
    // A stable sort keeps the order of the worktrees and of their paths.
    files.sort_by_key(|file| (file.score, units(&file.path)));
    files.truncate(SHOWN);
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_name_its_start_a_part_of_it_and_the_path_rank_before_scattered_letters() {
        let rank = |query: &str, path: &str| score(&needle(query), path);
        assert_eq!(rank("Main.rs", "src/main.rs"), Some(0));
        assert_eq!(rank("main", "src/main.rs"), Some(1));
        assert_eq!(rank("ain", "src/main.rs"), Some(2));
        assert_eq!(rank(r"src\ma", "src/main.rs"), Some(3));
        // s, m and r in order: r ends at 10 of "src/main.rs".
        assert_eq!(rank("smr", "src/main.rs"), Some(4 + 10));
        // A letter of two UTF-16 units counts two.
        assert_eq!(rank("😀x", "😀/a/x.md"), Some(4 + 6));
        assert_eq!(rank("zz", "src/main.rs"), None);
        assert_eq!(rank("  ", "src/main.rs"), Some(1));
    }

    #[test]
    fn the_best_paths_keep_a_bounded_heap_and_find_a_path_past_any_count() {
        let stop = AtomicBool::new(false);
        let paths = (0..30_000).map(|n| format!("tree/file-{n:05}.txt"));
        let found = best(&needle("file-25000"), "/w", paths, SHOWN, &stop);
        assert_eq!(found[0].path, "tree/file-25000.txt");
        assert_eq!(found[0].score, 1);
        // A tie goes to the shorter path, then to the earlier one.
        let paths = ["b/long-name.md", "a/name.md", "c/name.md", "name.md.bak"];
        let found = best(
            &needle("name.md"),
            "/w",
            paths.map(String::from).into_iter(),
            3,
            &stop,
        );
        let found: Vec<_> = found.iter().map(|m| (m.path.as_str(), m.score)).collect();
        assert_eq!(
            found,
            [("a/name.md", 0), ("c/name.md", 0), ("name.md.bak", 1)]
        );
        stop.store(true, Ordering::Relaxed);
        let paths = (0..10).map(|n| format!("{n}"));
        assert!(best("", "/w", paths, SHOWN, &stop).is_empty());
    }

    #[test]
    fn the_worktrees_merge_by_score_then_length_then_their_order() {
        let stop = AtomicBool::new(false);
        let list = |worktree: &str, paths: &[&str]| {
            let paths = paths.iter().map(|path| path.to_string());
            best(&needle("main.rs"), worktree, paths, SHOWN, &stop)
        };
        let merged = merge(vec![
            list("/a", &["src/main.rs", "main.rs.bak"]),
            list("/b", &["main.rs", "lib/main.rs"]),
        ]);
        let merged: Vec<_> = merged
            .iter()
            .map(|file| format!("{}:{}", file.worktree, file.path))
            .collect();
        assert_eq!(
            merged,
            [
                "/b:main.rs",
                "/a:src/main.rs",
                "/b:lib/main.rs",
                "/a:main.rs.bak"
            ]
        );
        let many: Vec<String> = (0..150).map(|n| format!("main.rs/{n}")).collect();
        let many: Vec<&str> = many.iter().map(String::as_str).collect();
        assert_eq!(
            merge(vec![list("/a", &many), list("/b", &many)]).len(),
            SHOWN
        );
    }
}
