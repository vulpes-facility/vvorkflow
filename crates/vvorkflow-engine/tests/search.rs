//! The search of the files of a worktree (`docs/architecture.md`, "Tools",
//! "Search"), on real folders and repositories.

use std::path::Path;
use std::process::Command;

use vvorkflow_engine::Engine;
use vvorkflow_protocol::{OpenFolder, SearchResult, SearchText};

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

fn search(engine: &Engine, worktree: &str, query: &str) -> SearchResult {
    engine
        .search_text(SearchText {
            worktree: worktree.to_owned(),
            query: query.to_owned(),
            match_case: false,
            whole_word: false,
            regex: false,
        })
        .unwrap()
}

fn paths(result: &SearchResult) -> Vec<(String, u32)> {
    result
        .matches
        .iter()
        .map(|found| (found.path.clone(), found.line))
        .collect()
}

#[test]
fn a_repository_leaves_out_the_ignored_binary_large_and_linked_files() {
    let base = tempfile::tempdir().unwrap();
    let worktree = folder(base.path(), true);
    let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
        })
        .unwrap();
    let result = search(&engine, &worktree, "job");
    assert!(!result.truncated);
    let listed = engine.search_files(&worktree).unwrap();
    assert!(listed.paths.iter().any(|p| p == "src/queue.ts"));
    assert!(
        !listed
            .paths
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
        })
        .unwrap();
    let result = search(&engine, &worktree, "job");
    assert!(result.truncated);
    assert_eq!(result.matches.len(), 2_000);
}
