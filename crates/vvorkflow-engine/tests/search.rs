//! The search of the files of a worktree (`docs/architecture.md`, "Tools",
//! "Search"), on real folders and repositories.

use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};

use vvorkflow_engine::Engine;
use vvorkflow_protocol::{OpenFolder, SearchFiles, SearchMatch, SearchText};

fn git(directory: &Path, arguments: &[&str]) {
    let status = Command::new("git")
        .current_dir(directory)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args([
            "-c",
            "user.name=vvorkflow",
            "-c",
            "user.email=vvorkflow@example.com",
            "-c",
            "init.defaultBranch=main",
        ])
        .args(arguments)
        .status()
        .expect("git runs");
    assert!(status.success(), "git {arguments:?}");
}

/// A folder with a text file, an ignored folder, a binary file, a file of
/// more than 1 MiB, and a symbolic link to a file outside it.
fn folder(base: &Path, repository: bool) -> String {
    let root = base.join("app");
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::create_dir_all(root.join("node_modules/lib")).unwrap();
    std::fs::write(root.join("src/queue.ts"), "const job = 1\n// Job done\n").unwrap();
    std::fs::write(root.join("notes.md"), "a job\n").unwrap();
    std::fs::write(root.join("node_modules/lib/index.js"), "job\n").unwrap();
    std::fs::write(root.join("image.bin"), b"job\0job").unwrap();
    std::fs::write(root.join("big.log"), "job\n".repeat(300_000)).unwrap();
    std::fs::write(base.join("secret.txt"), "job\n").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(base.join("secret.txt"), root.join("secret.txt")).unwrap();
    std::fs::write(root.join(".gitignore"), "node_modules/\n").unwrap();
    if repository {
        git(&root, &["init", "-q"]);
        git(&root, &["add", "src", ".gitignore"]);
        git(&root, &["commit", "-q", "-m", "first"]);
    }
    root.canonicalize().unwrap().to_string_lossy().into_owned()
}

/// Each match of a search, and whether it stopped before the end.
struct Found {
    matches: Vec<SearchMatch>,
    truncated: bool,
}

/// The matches of a search, which come one file at a time.
fn collect(engine: &Engine, request: &SearchText) -> Found {
    let mut matches: Vec<SearchMatch> = Vec::new();
    let truncated = engine
        .search_text(request, &AtomicBool::new(false), |found| {
            assert!(found.iter().all(|one| one.path == found[0].path));
            assert!(matches.iter().all(|one| one.path != found[0].path));
            matches.extend(found);
        })
        .unwrap();
    Found { matches, truncated }
}

fn search(engine: &Engine, worktree: &str, query: &str) -> Found {
    let request = SearchText {
        worktree: worktree.to_owned(),
        query: query.to_owned(),
        ..SearchText::default()
    };
    collect(engine, &request)
}

/// The paths that Quick Open lists for `query`, the best first.
fn quick_open(engine: &Engine, worktree: &str, query: &str) -> Vec<String> {
    let request = SearchFiles {
        worktrees: vec![worktree.to_owned()],
        query: query.to_owned(),
    };
    let found = engine
        .search_files(&request, &AtomicBool::new(false))
        .unwrap();
    found.files.into_iter().map(|file| file.path).collect()
}

fn paths(result: &Found) -> Vec<(String, u32)> {
    result
        .matches
        .iter()
        .map(|found| (found.path.clone(), found.line))
        .collect()
}

#[test]
fn temporary_copy_names_are_private_in_plain_folders_and_repositories() {
    use vvorkflow_protocol::{ListDirectory, ReadStatus};
    for repository in [false, true] {
        let base = tempfile::tempdir().unwrap();
        let worktree = folder(base.path(), repository);
        let root = Path::new(&worktree);
        let reserved = ".vvorkflow-copy-f7299aaaa635470b98415fc1206c157f";
        let ordinary = ".vvorkflow-copy-notes";
        for name in [reserved, ordinary] {
            std::fs::create_dir(root.join(name)).unwrap();
            std::fs::write(root.join(name).join("part-test.txt"), "partial content").unwrap();
        }
        let engine = Engine::new(&base.path().canonicalize().unwrap()).unwrap();
        engine
            .open_folder(OpenFolder {
                path: worktree.clone(),
                ..Default::default()
            })
            .unwrap();
        let list = |path: &str| {
            engine.list_directory(ListDirectory {
                worktree: worktree.clone(),
                path: path.into(),
            })
        };
        let entries = list("").unwrap();
        assert!(!entries.iter().any(|v| v.name == reserved));
        assert!(entries.iter().any(|v| v.name == ordinary));
        assert!(list(reserved).is_err());
        let expected = format!("{ordinary}/part-test.txt");
        assert_eq!(
            quick_open(&engine, &worktree, "part-test"),
            std::slice::from_ref(&expected)
        );
        assert_eq!(
            paths(&search(&engine, &worktree, "partial content")),
            [(expected, 1)]
        );
        if repository {
            let status = engine
                .read_status(ReadStatus {
                    worktree: worktree.clone(),
                })
                .unwrap();
            let state = engine.git_state(&worktree).unwrap();
            assert!(!status.iter().any(|v| v.path.starts_with(reserved)));
            assert!(!state.changes.iter().any(|v| v.path.starts_with(reserved)));
            assert!(state.changes.iter().any(|v| v.path.starts_with(ordinary)));
        }
    }
}

#[test]
fn a_repository_leaves_out_the_ignored_binary_large_and_linked_files() {
    let base = tempfile::tempdir().unwrap();
    let worktree = folder(base.path(), true);
    let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
            ..Default::default()
        })
        .unwrap();
    let result = search(&engine, &worktree, "job");
    assert!(!result.truncated);
    let listed = quick_open(&engine, &worktree, "");
    assert!(listed.iter().any(|p| p == "src/queue.ts"));
    assert!(
        !listed
            .iter()
            .any(|p| p.starts_with("node_modules/") || p == "secret.txt")
    );
    // The untracked notes count; the ignored folder does not.
    assert_eq!(
        paths(&result),
        [
            ("notes.md".to_owned(), 1),
            ("src/queue.ts".to_owned(), 1),
            ("src/queue.ts".to_owned(), 2)
        ]
    );
}

#[test]
fn a_plain_folder_leaves_out_the_git_entry_but_not_the_ignore_rules() {
    let base = tempfile::tempdir().unwrap();
    let worktree = folder(base.path(), false);
    std::fs::create_dir(Path::new(&worktree).join(".git")).unwrap();
    std::fs::write(Path::new(&worktree).join(".git/config"), "job\n").unwrap();
    let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
            ..Default::default()
        })
        .ok();
    let result = search(&engine, &worktree, "job");
    assert_eq!(
        paths(&result),
        [
            ("node_modules/lib/index.js".to_owned(), 1),
            ("notes.md".to_owned(), 1),
            ("src/queue.ts".to_owned(), 1),
            ("src/queue.ts".to_owned(), 2)
        ]
    );
}

#[test]
fn the_search_stops_at_2000_matches() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("many");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.txt"), "job job\n".repeat(1_500)).unwrap();
    let worktree = root.canonicalize().unwrap().to_string_lossy().into_owned();
    let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
            ..Default::default()
        })
        .unwrap();
    let result = search(&engine, &worktree, "job");
    assert!(result.truncated);
    assert_eq!(result.matches.len(), 2_000);
}

#[test]
fn one_match_of_a_file_past_the_limit_is_replaced_but_not_all_of_them() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("many");
    std::fs::create_dir(&root).unwrap();
    let file = root.join("a.txt");
    std::fs::write(&file, "job job\r\n".repeat(1_250)).unwrap();
    let worktree = root.canonicalize().unwrap().to_string_lossy().into_owned();
    let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
            ..Default::default()
        })
        .unwrap();
    // The search stops at 2,000 of the 2,500 matches of the file.
    let result = search(&engine, &worktree, "job");
    assert!(result.truncated);
    assert_eq!(result.matches.len(), 2_000);
    let all = vvorkflow_protocol::ReplaceMatches {
        search: SearchText {
            worktree: worktree.clone(),
            query: "job".into(),
            ..Default::default()
        },
        path: "a.txt".into(),
        replacement: "task".into(),
        expected: result.matches[0].version.clone(),
        count: 2_000,
        index: None,
    };
    // All of them need each match of the file.
    assert_eq!(
        engine.replace_matches(all.clone()).unwrap_err().code,
        vvorkflow_protocol::ErrorCode::InvalidArgument
    );
    // The last match of the results is the second match of line 1,000.
    let after = engine
        .replace_matches(vvorkflow_protocol::ReplaceMatches {
            index: Some(1_999),
            ..all
        })
        .unwrap();
    let text = std::fs::read_to_string(&file).unwrap();
    let lines: Vec<&str> = text.split("\r\n").collect();
    assert_eq!(lines[998], "job job");
    assert_eq!(lines[999], "job task");
    assert_eq!(lines[1_000], "job job");
    assert_eq!(text.matches("task").count(), 1);
    assert!(after.truncated);
    assert_eq!(after.matches.len(), 2_000);
}

#[test]
fn filters_and_confirmed_multiline_replacement_keep_other_bytes_and_refuse_stale_files() {
    let base = tempfile::tempdir().unwrap();
    let worktree = folder(base.path(), true);
    let engine = Engine::new(base.path()).unwrap();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
            ..Default::default()
        })
        .unwrap();
    let mut search = SearchText {
        worktree: worktree.clone(),
        query: "job".into(),
        include: "**/*.{ts,js}, *.md".into(),
        exclude: "notes.md".into(),
        include_ignored: true,
        ..Default::default()
    };
    let result = collect(&engine, &search);
    assert_eq!(result.matches.len(), 3);
    search.folder = "src".into();
    assert_eq!(collect(&engine, &search).matches.len(), 2);
    search.query = r"(job)\nnext".into();
    search.regex = true;
    let file = Path::new(&worktree).join("src/queue.ts");
    std::fs::write(&file, "😀 job\r\nnext\nrest\r\njob\nnext\n").unwrap();
    let result = collect(&engine, &search);
    assert_eq!(result.matches.len(), 2);
    assert_eq!(
        (
            result.matches[0].column,
            result.matches[0].length,
            result.matches[1].line
        ),
        (3, 8, 4)
    );
    let edit = vvorkflow_protocol::ReplaceMatches {
        search: search.clone(),
        path: "src/queue.ts".into(),
        replacement: "[$1]".into(),
        expected: result.matches[0].version.clone(),
        count: 2,
        index: None,
    };
    let after = engine.replace_matches(edit.clone()).unwrap();
    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        "😀 [job]\nrest\r\n[job]\n"
    );
    assert!(after.matches.is_empty() && after.done && !after.truncated);
    assert_eq!(
        engine.replace_matches(edit).unwrap_err().code,
        vvorkflow_protocol::ErrorCode::Conflict
    );

    // One match: the second of three, with the line endings of the file. The
    // answer has the matches of the written file, with its version.
    std::fs::write(&file, "job\r\nnext\njob\nnext\r\njob\nnext\n").unwrap();
    let result = collect(&engine, &search);
    assert_eq!(result.matches.len(), 3);
    let one = vvorkflow_protocol::ReplaceMatches {
        search: search.clone(),
        path: "src/queue.ts".into(),
        replacement: "<$1>".into(),
        expected: result.matches[0].version.clone(),
        count: 3,
        index: Some(1),
    };
    let after = engine.replace_matches(one.clone()).unwrap();
    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        "job\r\nnext\n<job>\r\njob\nnext\n"
    );
    assert_eq!(
        after.matches.iter().map(|m| m.line).collect::<Vec<_>>(),
        [1, 4]
    );
    assert_eq!(after.matches, collect(&engine, &search).matches);
    // A match out of the results, and results that changed, are refused.
    for (index, count) in [(Some(2), 2), (Some(0), 3)] {
        let edit = vvorkflow_protocol::ReplaceMatches {
            expected: after.matches[0].version.clone(),
            count,
            index,
            ..one.clone()
        };
        assert_eq!(
            engine.replace_matches(edit).unwrap_err().code,
            vvorkflow_protocol::ErrorCode::InvalidArgument
        );
    }
}

#[test]
fn a_search_gives_the_matches_of_each_file_as_it_reads_it_and_stops_when_asked() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("files");
    std::fs::create_dir(&root).unwrap();
    for n in 0..50 {
        std::fs::write(root.join(format!("f{n:02}.txt")), "job\n").unwrap();
    }
    let worktree = root.canonicalize().unwrap().to_string_lossy().into_owned();
    let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
            ..Default::default()
        })
        .unwrap();
    let request = SearchText {
        worktree,
        query: "job".into(),
        ..SearchText::default()
    };
    let stop = AtomicBool::new(false);
    let mut files = Vec::new();
    let truncated = engine
        .search_text(&request, &stop, |found| {
            files.push(found[0].path.clone());
            stop.store(files.len() == 3, Ordering::SeqCst);
        })
        .unwrap();
    assert!(truncated);
    assert_eq!(files, ["f00.txt", "f01.txt", "f02.txt"]);
}

#[test]
fn quick_open_ranks_in_the_engine_and_a_listed_file_that_is_gone_gives_its_place() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("ranked");
    std::fs::create_dir_all(root.join("src")).unwrap();
    for file in ["main.rs", "src/main.rs", "src/domain.rs", "notes.md"] {
        std::fs::write(root.join(file), "fn main() {}\n").unwrap();
    }
    git(&root, &["init", "-q"]);
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-q", "-m", "first"]);
    // Git still lists a file of its index that is gone.
    std::fs::remove_file(root.join("main.rs")).unwrap();
    let worktree = root.canonicalize().unwrap().to_string_lossy().into_owned();
    let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        quick_open(&engine, &worktree, "main"),
        ["src/main.rs", "src/domain.rs"]
    );
    assert_eq!(quick_open(&engine, &worktree, "zzz"), Vec::<String>::new());
    // A newer text stops the list.
    let request = SearchFiles {
        worktrees: vec![worktree.clone()],
        query: "main".into(),
    };
    let stopped = engine.search_files(&request, &AtomicBool::new(true));
    assert_eq!(
        stopped.unwrap_err().code,
        vvorkflow_protocol::ErrorCode::FailedPrecondition
    );
    // A stopped list looks at no worktree: a worktree that is not open
    // gives no refusal of its own.
    let closed = base.path().join("closed").to_string_lossy().into_owned();
    let request = SearchFiles {
        worktrees: vec![worktree.clone(), closed.clone()],
        query: "main".into(),
    };
    let stopped = engine.search_files(&request, &AtomicBool::new(true));
    assert_eq!(
        stopped.unwrap_err().code,
        vvorkflow_protocol::ErrorCode::FailedPrecondition
    );
    let request = SearchFiles {
        worktrees: vec![worktree.clone(), closed],
        query: "main".into(),
    };
    let refused = engine.search_files(&request, &AtomicBool::new(false));
    assert_eq!(
        refused.unwrap_err().code,
        vvorkflow_protocol::ErrorCode::PermissionDenied
    );
    let long = SearchFiles {
        worktrees: vec![worktree],
        query: "a".repeat(1_001),
    };
    let refused = engine.search_files(&long, &AtomicBool::new(false));
    assert_eq!(
        refused.unwrap_err().code,
        vvorkflow_protocol::ErrorCode::InvalidArgument
    );
}

#[test]
fn quick_open_ranks_the_files_of_each_worktree_in_one_list() {
    let base = tempfile::tempdir().unwrap();
    let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
    let mut worktrees = Vec::new();
    for (name, filler) in [("a", 1_000), ("b", 0)] {
        let root = base.path().join(name);
        std::fs::create_dir_all(root.join("fill")).unwrap();
        std::fs::write(root.join("needle.txt"), "").unwrap();
        for n in 0..filler {
            std::fs::write(root.join(format!("fill/{n}.txt")), "").unwrap();
        }
        let worktree = root.canonicalize().unwrap().to_string_lossy().into_owned();
        engine
            .open_folder(OpenFolder {
                path: worktree.clone(),
                ..Default::default()
            })
            .unwrap();
        worktrees.push(worktree);
    }
    let request = SearchFiles {
        worktrees: worktrees.clone(),
        query: "needle".into(),
    };
    let found = engine
        .search_files(&request, &AtomicBool::new(false))
        .unwrap();
    let found: Vec<(&str, &str)> = found
        .files
        .iter()
        .map(|file| (file.worktree.as_str(), file.path.as_str()))
        .collect();
    assert_eq!(
        found,
        [
            (worktrees[0].as_str(), "needle.txt"),
            (worktrees[1].as_str(), "needle.txt")
        ]
    );
}

#[test]
fn a_watched_worktree_keeps_its_list_until_a_change_and_an_unwatched_one_lists_each_time() {
    let base = tempfile::tempdir().unwrap();
    let worktree = folder(base.path(), true);
    let root = Path::new(&worktree).to_path_buf();
    let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
            ..Default::default()
        })
        .unwrap();
    let (wake, woken) = std::sync::mpsc::channel();
    let wake = std::sync::Mutex::new(wake);
    engine
        .watch_worktree(
            &worktree,
            1,
            std::sync::Arc::new(move || {
                let _ = wake.lock().unwrap().send(());
            }),
        )
        .unwrap();
    assert_eq!(
        quick_open(&engine, &worktree, "later"),
        Vec::<String>::new()
    );
    // A new untracked file is a change of the watch, which makes the list
    // stale: the next use lists it, and the search reads it.
    std::fs::write(root.join("later.md"), "a later job\n").unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while engine.take_changes(1).is_empty() {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        assert!(woken.recv_timeout(left).is_ok(), "no change of the watch");
    }
    assert_eq!(quick_open(&engine, &worktree, "later"), ["later.md"]);
    assert!(paths(&search(&engine, &worktree, "later job")).contains(&("later.md".into(), 1)));
    // With no watch, each use lists the files again, with no change to wait
    // for.
    engine.unwatch_worktree(&worktree, 1);
    std::fs::write(root.join("fresh.md"), "a fresh job\n").unwrap();
    assert_eq!(quick_open(&engine, &worktree, "fresh"), ["fresh.md"]);
}
