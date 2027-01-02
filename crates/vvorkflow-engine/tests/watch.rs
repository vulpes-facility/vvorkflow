//! The watch of the open worktrees (`docs/architecture.md`, "Files",
//! "Changes"), with real changes of real folders and repositories.

use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use vvorkflow_engine::Engine;
use vvorkflow_engine::watch::MAX_PATHS;
use vvorkflow_protocol::{OpenFolder, ReadStatus};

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
    base: tempfile::TempDir,
    root: PathBuf,
    worktree: String,
    engine: Engine,
    /// The clients that watch the worktree.
    clients: RefCell<Vec<u64>>,
    /// The number of the next marker file of [`Place::settle`].
    markers: Cell<u32>,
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
        Self::open(base, root)
    }

    fn open(base: tempfile::TempDir, root: PathBuf) -> Place {
        let root = root.canonicalize().unwrap();
        let worktree = root.to_string_lossy().into_owned();
        let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
        engine
            .open_folder(OpenFolder {
                path: worktree.clone(),
            })
            .unwrap();
        Place {
            base,
            root,
            worktree,
            engine,
            clients: RefCell::new(Vec::new()),
            markers: Cell::new(0),
        }
    }

    /// Watches the worktree for a client, and counts the calls of its waker
    /// after the watch is ready ([`Place::settle`]).
    fn watch(&self, client: u64) -> Arc<AtomicUsize> {
        self.scope(client, false)
    }

    fn scope(&self, client: u64, registrations_only: bool) -> Arc<AtomicUsize> {
        let woken = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&woken);
        self.engine
            .watch_worktree(
                &vvorkflow_protocol::WatchWorktree {
                    worktree: self.worktree.clone(),
                    registrations_only,
                },
                client,
                Arc::new(move || {
                    count.fetch_add(1, Ordering::SeqCst);
                }),
            )
            .unwrap();
        self.clients.borrow_mut().push(client);
        if !registrations_only {
            self.settle(client);
        }
        woken.store(0, Ordering::SeqCst);
        woken
    }

    /// Waits until each event of the system from before has come, and drops
    /// the changes of each client.
    ///
    /// The system can send events late: FSEvents on macOS can send the events
    /// of the commit of the setup after the watch starts. So this writes a new
    /// marker file until a change of `client` has only that file. The events
    /// come in their order, so each event from before has come by then.
    fn settle(&self, client: u64) {
        for _ in 0..20 {
            let marker = format!("{MARKER}{}.txt", self.markers.get());
            self.markers.set(self.markers.get() + 1);
            std::fs::write(self.root.join(&marker), "").unwrap();
            let deadline = Instant::now() + Duration::from_secs(10);
            let mut only = true;
            loop {
                assert!(Instant::now() < deadline, "no change has {marker}");
                let changes = self.engine.take_changes(client);
                let seen = changes.iter().any(|change| {
                    change
                        .paths
                        .as_ref()
                        .is_none_or(|paths| paths.contains(&marker))
                });
                only &= changes
                    .iter()
                    .all(|change| change.paths.as_deref() == Some(std::slice::from_ref(&marker)));
                if seen {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            if only {
                for other in self.clients.borrow().iter() {
                    self.engine.take_changes(*other);
                }
                return;
            }
        }
        panic!("the watch never got quiet");
    }

    /// The changed paths of a client, without the markers of
    /// [`Place::settle`], once they have each path of `expected`, or none
    /// once a change has each path. It waits ten seconds at most.
    fn paths(&self, client: u64, expected: &[&str]) -> Option<Vec<String>> {
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut paths = Vec::new();
        loop {
            for change in self.engine.take_changes(client) {
                assert_eq!(change.worktree, self.worktree);
                paths.extend(without_markers(change.paths)?);
            }
            paths.sort();
            paths.dedup();
            let complete = !expected.is_empty()
                && expected
                    .iter()
                    .all(|path| paths.iter().any(|seen| seen == path));
            if complete || Instant::now() >= deadline {
                return Some(paths);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

/// The start of the name of each marker file of [`Place::settle`].
const MARKER: &str = "ready-";

fn without_markers(paths: Option<Vec<String>>) -> Option<Vec<String>> {
    paths.map(|paths| {
        paths
            .into_iter()
            .filter(|path| !path.starts_with(MARKER))
            .collect()
    })
}

fn owned(paths: &[&str]) -> Option<Vec<String>> {
    Some(paths.iter().map(|path| (*path).to_owned()).collect())
}

#[test]
fn a_change_of_a_file_tells_its_path() {
    let place = Place::new();
    let woken = place.watch(1);
    std::fs::write(place.root.join("a.txt"), "changed\n").unwrap();
    std::fs::write(place.root.join("b.txt"), "new\n").unwrap();
    assert_eq!(
        place.paths(1, &["a.txt", "b.txt"]),
        owned(&["a.txt", "b.txt"])
    );
    assert!(woken.load(Ordering::SeqCst) > 0);
}

/// An ignored folder sends nothing, and the `.git` entry is no path. The
/// events come in their order, so a change of the ignored folder would come
/// before the change of `a.txt`.
#[test]
fn an_ignored_folder_sends_no_change() {
    let place = Place::new();
    place.watch(1);
    std::fs::write(place.root.join("node_modules/lib/index.js"), "x\n").unwrap();
    std::fs::write(place.root.join("a.txt"), "changed\n").unwrap();
    assert_eq!(place.paths(1, &["a.txt"]), owned(&["a.txt"]));
}

#[test]
fn a_temporary_copy_and_its_contents_send_no_change() {
    let mut place = Place::new();
    place.engine = Engine::new(&place.root).unwrap();
    place
        .engine
        .open_folder(OpenFolder {
            path: place.worktree.clone(),
        })
        .unwrap();
    place.watch(1);
    let folder = place
        .root
        .join(".vvorkflow-copy-f7299aaaa635470b98415fc1206c157f");
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(folder.join("copy.txt"), "copy").unwrap();
    std::fs::write(place.root.join("a.txt"), "changed\n").unwrap();
    assert_eq!(place.paths(1, &["a.txt"]), owned(&["a.txt"]));
}

#[test]
fn a_user_part_file_is_an_ordinary_explorer_entry() {
    let place = Place::new();
    place.watch(1);
    std::fs::write(place.root.join("notes.part"), b"mine").unwrap();
    assert_eq!(place.paths(1, &["notes.part"]), owned(&["notes.part"]));
    let entries = place
        .engine
        .list_directory(vvorkflow_protocol::ListDirectory {
            worktree: place.worktree.clone(),
            path: String::new(),
        })
        .unwrap();
    assert!(entries.iter().any(|entry| entry.name == "notes.part"));
}

#[test]
fn explorer_status_does_not_refresh_the_watched_index() {
    let place = Place::new();
    // A different timestamp with the same content makes an ordinary git
    // status write its refreshed stat cache back to the index.
    let file = std::fs::File::options()
        .write(true)
        .open(place.root.join("a.txt"))
        .unwrap();
    file.set_modified(std::time::UNIX_EPOCH + Duration::from_secs(978_307_200))
        .unwrap();
    drop(file);
    let index = place.root.join(".git/index");
    let before = std::fs::read(&index).unwrap();
    place
        .engine
        .read_status(ReadStatus {
            worktree: place.worktree.clone(),
        })
        .unwrap();
    assert!(
        before == std::fs::read(index).unwrap(),
        "status rewrote the index"
    );
}

#[test]
fn an_external_branch_switch_notifies_the_worktree_even_at_the_same_commit() {
    let place = Place::new();
    git(&place.root, &["branch", "demo"]);
    place.watch(1);
    place.settle(1);
    let state = || place.engine.git_state(&place.worktree).unwrap();
    let before = state();
    git(&place.root, &["switch", "-q", "demo"]);
    assert_eq!(place.paths(1, &[]), None);
    let after = state();
    assert_eq!(after.branch, "demo");
    assert_eq!(after.head, before.head);
    assert_ne!(after.revision, before.revision);
}

/// A new folder, a change of the git data, and a change of an ignore rule
/// each tell that each path can be new.
#[test]
fn a_folder_the_git_data_and_an_ignore_rule_tell_each_path() {
    let place = Place::new();
    place.watch(1);
    std::fs::create_dir(place.root.join("docs")).unwrap();
    assert_eq!(place.paths(1, &[]), None);

    // A file in the new folder has a watch too.
    place.settle(1);
    std::fs::write(place.root.join("docs/guide.md"), "g\n").unwrap();
    assert_eq!(
        place.paths(1, &["docs/guide.md"]),
        owned(&["docs/guide.md"])
    );

    place.settle(1);
    git(&place.root, &["add", "docs"]);
    assert_eq!(place.paths(1, &[]), None);

    place.settle(1);
    std::fs::write(place.root.join(".gitignore"), "node_modules/\ndist/\n").unwrap();
    assert_eq!(place.paths(1, &[]), None);
}

/// The changes that wait for a client join until it takes them: more than
/// 256 paths tell each path. Client 2 takes each change as it comes, and
/// the engine gives each change to each client at once: when client 2 has
/// each path, the change that waits for client 1 has each of them too.
#[test]
fn more_than_256_paths_tell_each_path() {
    let place = Place::new();
    place.watch(1);
    place.watch(2);
    let names: Vec<String> = (0..=MAX_PATHS)
        .map(|index| format!("f{index}.txt"))
        .collect();
    for name in &names {
        std::fs::write(place.root.join(name), "x\n").unwrap();
    }
    let names: Vec<&str> = names.iter().map(String::as_str).collect();
    // More than 256 paths in one change of client 2 is each of them.
    place.paths(2, &names);
    let changes = place.engine.take_changes(1);
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].paths, None);
}

/// Each client that watches gets the change; a client that stopped does
/// not, and the changes that wait join in one. Client 3 shows when the
/// engine has the changes, as in the test of more than 256 paths.
#[test]
fn each_client_that_watches_gets_the_change() {
    let place = Place::new();
    place.watch(1);
    place.watch(2);
    place.engine.unwatch_worktree(&place.worktree, 2);
    place.engine.unwatch_worktree(&place.worktree, 2);
    place.watch(3);

    std::fs::write(place.root.join("a.txt"), "one\n").unwrap();
    // Most likely two changes of the engine, which join for client 1.
    std::thread::sleep(Duration::from_millis(400));
    std::fs::write(place.root.join("b.txt"), "two\n").unwrap();
    place.paths(3, &["a.txt", "b.txt"]);
    let changes = place.engine.take_changes(1);
    assert_eq!(changes.len(), 1);
    assert_eq!(
        without_markers(changes[0].paths.clone()),
        owned(&["a.txt", "b.txt"])
    );
    assert!(place.engine.take_changes(2).is_empty());

    place.engine.forget_watches(1);
    std::fs::write(place.root.join("a.txt"), "three\n").unwrap();
    place.paths(3, &["a.txt"]);
    assert!(place.engine.take_changes(1).is_empty());
}

#[test]
fn a_registration_watch_survives_the_last_full_watch_and_never_reports_files() {
    let place = Place::new();
    place.scope(1, true);
    place.watch(2);
    std::fs::write(place.root.join("only-2.txt"), "edit").unwrap();
    assert_eq!(place.paths(2, &["only-2.txt"]), owned(&["only-2.txt"]));
    assert!(
        place
            .engine
            .take_changes(1)
            .iter()
            .all(|change| change.paths.is_none())
    );
    place.engine.unwatch_worktree(&place.worktree, 2);
    git(&place.root, &["worktree", "add", "--detach", "../added"]);
    assert_eq!(place.paths(1, &[]), None);
    place.watch(1);
    std::fs::write(place.root.join("promoted.txt"), "edit").unwrap();
    assert_eq!(place.paths(1, &["promoted.txt"]), owned(&["promoted.txt"]));
    place.scope(1, true);
    git(&place.root, &["worktree", "remove", "../added"]);
    assert_eq!(place.paths(1, &[]), None);
    place.engine.unwatch_worktree(&place.worktree, 1);
}

#[test]
fn the_registry_reports_detached_worktrees_and_parent_events_skip_nested_files() {
    let place = Place::new();
    place.watch(1);
    let nested = ".claude/worktrees/example";
    git(&place.root, &["worktree", "add", "--detach", nested]);
    assert_eq!(place.paths(1, &[]), None);
    place.settle(1);
    std::fs::write(place.root.join(nested).join("a.txt"), "edit").unwrap();
    std::fs::write(place.root.join("b.txt"), "edit").unwrap();
    assert_eq!(place.paths(1, &["b.txt"]), owned(&["b.txt"]));
    place.settle(1);
    git(&place.root, &["worktree", "add", "--detach", "../second"]);
    assert_eq!(place.paths(1, &[]), None);
    place.settle(1);
    git(&place.root, &["worktree", "remove", "../second"]);
    assert_eq!(place.paths(1, &[]), None);
}

#[test]
fn a_recreated_folder_and_its_children_get_new_watches() {
    let place = Place::new();
    let folder = place.root.join("docs");
    std::fs::create_dir_all(folder.join("sub")).unwrap();
    place.watch(1);

    std::fs::remove_dir_all(&folder).unwrap();
    std::fs::create_dir_all(folder.join("sub")).unwrap();
    assert_eq!(place.paths(1, &[]), None);
    place.settle(1);
    std::fs::write(folder.join("sub/file"), "new").unwrap();
    assert_eq!(
        place.paths(1, &["docs/sub/file"]),
        owned(&["docs/sub/file"])
    );
}

#[test]
fn a_renamed_folder_reports_its_new_paths_until_it_leaves_the_worktree() {
    let place = Place::new();
    let folder = place.root.join("docs");
    let outside = place.base.path().join("outside");
    std::fs::create_dir_all(folder.join("sub")).unwrap();
    place.watch(1);

    let renamed = place.root.join("renamed");
    std::fs::rename(folder, &renamed).unwrap();
    assert_eq!(place.paths(1, &[]), None);
    place.settle(1);
    std::fs::write(renamed.join("sub/file"), "inside").unwrap();
    assert_eq!(
        place.paths(1, &["renamed/sub/file"]),
        owned(&["renamed/sub/file"])
    );

    place.settle(1);
    std::fs::rename(renamed, &outside).unwrap();
    assert_eq!(place.paths(1, &[]), None);
    place.settle(1);
    std::fs::write(outside.join("sub/file"), "outside").unwrap();
    std::fs::write(place.root.join("a.txt"), "inside").unwrap();
    assert_eq!(place.paths(1, &["a.txt"]), owned(&["a.txt"]));
}

#[test]
fn a_linked_checkout_uses_the_common_exclude_file() {
    let main = Place::new();
    git(&main.root, &["worktree", "add", "--detach", "../linked"]);
    let linked = main.root.with_file_name("linked");
    let place = Place::open(main.base, linked);
    let info = main.root.join(".git/info");
    std::fs::create_dir_all(&info).unwrap();
    let exclude = info.join("exclude");
    std::fs::create_dir(place.root.join("cache")).unwrap();
    std::fs::write(&exclude, "cache/\n").unwrap();
    place.watch(1);

    std::fs::remove_file(&exclude).unwrap();
    assert_eq!(place.paths(1, &[]), None);
    place.settle(1);
    std::fs::write(place.root.join("cache/file"), "visible").unwrap();
    assert_eq!(place.paths(1, &["cache/file"]), owned(&["cache/file"]));

    place.settle(1);
    std::fs::write(&exclude, "cache/\n").unwrap();
    assert_eq!(place.paths(1, &[]), None);
    place.settle(1);
    std::fs::write(place.root.join("cache/file"), "ignored").unwrap();
    std::fs::write(place.root.join("a.txt"), "visible").unwrap();
    assert_eq!(place.paths(1, &["a.txt"]), owned(&["a.txt"]));
}

#[test]
fn a_new_info_folder_can_exclude_a_folder_created_later() {
    let place = Place::new();
    let info = place.root.join(".git/info");
    if info.exists() {
        std::fs::remove_dir_all(&info).unwrap();
    }
    place.watch(1);
    std::fs::create_dir(&info).unwrap();
    assert_eq!(place.paths(1, &[]), None);
    place.settle(1);
    std::fs::write(info.join("exclude"), "cache/\n").unwrap();
    assert_eq!(place.paths(1, &[]), None);
    place.settle(1);
    std::fs::create_dir(place.root.join("cache")).unwrap();
    place.settle(1);
    std::fs::write(place.root.join("cache/file"), "ignored").unwrap();
    std::fs::write(place.root.join("a.txt"), "visible").unwrap();
    assert_eq!(place.paths(1, &["a.txt"]), owned(&["a.txt"]));
}

/// Renames a folder as the user does. Windows refuses it while a process
/// holds a handle on the folder or on an entry in it. The system can end a
/// watch a moment after its last client, so this waits five seconds at most.
fn rename(from: &Path, to: &Path) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while let Err(error) = std::fs::rename(from, to) {
        assert!(
            Instant::now() < deadline,
            "{} is in use: {error}",
            from.display()
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Uses a worktree as the Explorer, Quick Open and Source Control do.
fn read_all(place: &Place, worktree: &str) {
    let engine = &place.engine;
    engine
        .list_directory(vvorkflow_protocol::ListDirectory {
            worktree: worktree.to_owned(),
            path: String::new(),
        })
        .unwrap();
    engine
        .read_status(ReadStatus {
            worktree: worktree.to_owned(),
        })
        .unwrap();
    engine.git_state(worktree).unwrap();
    engine
        .search_files(
            &vvorkflow_protocol::SearchFiles {
                worktrees: vec![worktree.to_owned()],
                query: "a".into(),
            },
            &std::sync::atomic::AtomicBool::new(false),
        )
        .unwrap();
}

/// The engine holds a folder only while a request or a watch uses it, so
/// the user can rename or delete a folder that no window shows
/// (`docs/conventions/engine.md`, rule 3).
#[test]
fn a_folder_that_no_client_watches_is_free() {
    let place = Place::new();
    let linked = place.base.path().canonicalize().unwrap().join("linked");
    git(&place.root, &["worktree", "add", "-q", "../linked"]);
    place
        .engine
        .open_folder(OpenFolder {
            path: place.worktree.clone(),
        })
        .unwrap();
    place.watch(1);
    place.scope(2, true);
    read_all(&place, &place.worktree);
    read_all(&place, linked.to_str().unwrap());

    // A linked worktree that only its repository opened has no watch.
    let parked = place.base.path().join("parked");
    rename(&linked, &parked);
    rename(&parked, &linked);

    // One client closes the folder, and the connection of the other ends.
    place.engine.unwatch_worktree(&place.worktree, 1);
    place.engine.forget_watches(2);
    let moved = place.base.path().join("moved");
    rename(&place.root, &moved);

    // Another folder at the path is not the folder that the user opened.
    std::fs::create_dir(&place.root).unwrap();
    std::fs::write(place.root.join("other.txt"), "other\n").unwrap();
    let list = || {
        place
            .engine
            .list_directory(vvorkflow_protocol::ListDirectory {
                worktree: place.worktree.clone(),
                path: String::new(),
            })
    };
    assert_eq!(
        list().unwrap_err().code,
        vvorkflow_protocol::ErrorCode::PermissionDenied
    );
    std::fs::remove_dir_all(&place.root).unwrap();
    assert_eq!(
        list().unwrap_err().code,
        vvorkflow_protocol::ErrorCode::NotFound
    );

    // The folder at its path again serves the requests.
    rename(&moved, &place.root);
    assert!(list().unwrap().iter().any(|entry| entry.name == "a.txt"));
    std::fs::remove_dir_all(&place.root).unwrap();
}
