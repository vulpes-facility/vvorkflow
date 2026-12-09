//! The watch of the open worktrees (`docs/architecture.md`, "Files",
//! "Changes"), with real changes of real folders and repositories.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use vvorkflow_engine::Engine;
use vvorkflow_engine::watch::{Change, MAX_PATHS};
use vvorkflow_protocol::OpenFolder;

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

/// A repository with one commit, which ignores `node_modules`, open in an
/// engine.
struct Place {
    _base: tempfile::TempDir,
    root: PathBuf,
    worktree: String,
    engine: Engine,
}

impl Place {
    fn new() -> Place {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("app");
        std::fs::create_dir_all(root.join("node_modules/lib")).unwrap();
        git(&root, &["init", "-q"]);
        std::fs::write(root.join(".gitignore"), "node_modules/\n").unwrap();
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "-q", "-m", "first"]);
        let root = root.canonicalize().unwrap();
        let worktree = root.to_string_lossy().into_owned();
        let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
        engine
            .open_folder(OpenFolder {
                path: worktree.clone(),
            })
            .unwrap();
        Place {
            _base: base,
            root,
            worktree,
            engine,
        }
    }

    /// Watches the worktree for a client, and counts the calls of its waker.
    fn watch(&self, client: u64) -> Arc<AtomicUsize> {
        let woken = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&woken);
        self.engine
            .watch_worktree(
                &self.worktree,
                client,
                Arc::new(move || {
                    count.fetch_add(1, Ordering::SeqCst);
                }),
            )
            .unwrap();
        // The system takes the watch at once, but its first events can come
        // from before it: wait for a quiet moment, and drop them.
        std::thread::sleep(Duration::from_millis(500));
        self.engine.take_changes(client);
        woken
    }

    /// The changes of a client, after the first one comes, and a quiet
    /// moment after it, within five seconds.
    fn changes(&self, client: u64) -> Vec<Change> {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut all = Vec::new();
        while all.is_empty() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
            all.extend(self.engine.take_changes(client));
        }
        std::thread::sleep(Duration::from_millis(300));
        all.extend(self.engine.take_changes(client));
        all
    }

    /// The changed paths of a client, or none when a change has each path.
    fn paths(&self, client: u64) -> Option<Vec<String>> {
        let mut paths = Vec::new();
        for change in self.changes(client) {
            assert_eq!(change.worktree, self.worktree);
            paths.extend(change.paths?);
        }
        paths.sort();
        paths.dedup();
        Some(paths)
    }
}

#[test]
fn a_change_of_a_file_tells_its_path() {
    let place = Place::new();
    let woken = place.watch(1);
    std::fs::write(place.root.join("a.txt"), "changed\n").unwrap();
    std::fs::write(place.root.join("b.txt"), "new\n").unwrap();
    assert_eq!(
        place.paths(1),
        Some(vec!["a.txt".to_owned(), "b.txt".to_owned()])
    );
    assert!(woken.load(Ordering::SeqCst) > 0);
}

/// An ignored folder sends nothing, and the `.git` entry is no path.
#[test]
fn an_ignored_folder_sends_no_change() {
    let place = Place::new();
    place.watch(1);
    std::fs::write(place.root.join("node_modules/lib/index.js"), "x\n").unwrap();
    std::thread::sleep(Duration::from_millis(500));
    std::fs::write(place.root.join("a.txt"), "changed\n").unwrap();
    assert_eq!(place.paths(1), Some(vec!["a.txt".to_owned()]));
}

/// A new folder, a change of the git data, and a change of an ignore rule
/// each tell that each path can be new.
#[test]
fn a_folder_the_git_data_and_an_ignore_rule_tell_each_path() {
    let place = Place::new();
    place.watch(1);
    std::fs::create_dir(place.root.join("docs")).unwrap();
    assert_eq!(place.paths(1), None);

    // A file in the new folder has a watch too.
    std::thread::sleep(Duration::from_millis(300));
    place.engine.take_changes(1);
    std::fs::write(place.root.join("docs/guide.md"), "g\n").unwrap();
    assert_eq!(place.paths(1), Some(vec!["docs/guide.md".to_owned()]));

    git(&place.root, &["add", "docs"]);
    assert_eq!(place.paths(1), None);

    std::fs::write(place.root.join(".gitignore"), "node_modules/\ndist/\n").unwrap();
    assert_eq!(place.paths(1), None);
}

/// The changes that wait for a client join until it takes them: more than
/// 256 paths tell each path.
#[test]
fn more_than_256_paths_tell_each_path() {
    let place = Place::new();
    place.watch(1);
    for index in 0..=MAX_PATHS {
        std::fs::write(place.root.join(format!("f{index}.txt")), "x\n").unwrap();
    }
    std::thread::sleep(Duration::from_secs(1));
    let changes = place.engine.take_changes(1);
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].paths, None);
}

/// Each client that watches gets the change; a client that stopped does
/// not, and the changes that wait join in one.
#[test]
fn each_client_that_watches_gets_the_change() {
    let place = Place::new();
    place.watch(1);
    place.watch(2);
    place.engine.unwatch_worktree(&place.worktree, 2);
    place.engine.unwatch_worktree(&place.worktree, 2);

    std::fs::write(place.root.join("a.txt"), "one\n").unwrap();
    std::thread::sleep(Duration::from_millis(400));
    std::fs::write(place.root.join("b.txt"), "two\n").unwrap();
    std::thread::sleep(Duration::from_millis(400));
    let changes = place.changes(1);
    assert_eq!(changes.len(), 1);
    assert_eq!(
        changes[0].paths,
        Some(vec!["a.txt".to_owned(), "b.txt".to_owned()])
    );
    assert!(place.engine.take_changes(2).is_empty());

    place.engine.forget_watches(1);
    std::fs::write(place.root.join("a.txt"), "three\n").unwrap();
    std::thread::sleep(Duration::from_millis(500));
    assert!(place.engine.take_changes(1).is_empty());
}
