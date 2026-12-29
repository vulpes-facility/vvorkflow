//! One rule for each request that takes a path (`docs/conventions/engine.md`):
//! no `.git` entry at any depth, no private data of the projects root in a
//! list of git, and no answer about a path outside the projects root.

// A test thread is a caller of the engine, as a thread of the engine process is.
#![allow(clippy::disallowed_methods)]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc;
use std::time::Duration;

use vvorkflow_engine::{Engine, WorkspaceWatch};
use vvorkflow_protocol::{
    CreateDirectory, EngineError, ErrorCode, GitAction, GitHistory, GitSnapshot, GitUpdate,
    ListDirectory, OpenFolder, OpenWorkspace, ReadStatus, RenameEntry, Request, WriteFile,
};

const PEER: &[u8; 32] = &[7; 32];

#[path = "support/transfer.rs"]
mod transfer;
#[path = "support/uploads.rs"]
mod uploads;

/// A projects root and a folder outside it, in a temporary folder that the
/// test keeps until it ends.
struct Place {
    _base: tempfile::TempDir,
    root: PathBuf,
    outside: PathBuf,
    engine: Engine,
}

fn place() -> Place {
    let base = tempfile::tempdir().unwrap();
    let path = base.path().canonicalize().unwrap();
    let root = path.join("projects");
    let outside = path.join("outside");
    for folder in [root.join("plain"), outside.clone()] {
        std::fs::create_dir_all(folder).unwrap();
    }
    let engine = Engine::new(&root).unwrap();
    Place {
        _base: base,
        root,
        outside,
        engine,
    }
}

fn text(path: &Path) -> String {
    path.to_str().unwrap().to_owned()
}

fn code<T>(result: Result<T, EngineError>) -> Option<ErrorCode> {
    result.err().map(|error| error.code)
}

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
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=disabled",
        ])
        .args(arguments)
        .status()
        .unwrap();
    assert!(status.success(), "git {arguments:?}");
}

/// A link to a folder: a symbolic link on Unix, and a junction on Windows,
/// which needs no privilege.
fn link_folder(target: &Path, link: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    {
        let status = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
    }
}

#[test]
fn a_peer_that_changes_files_cannot_make_or_reach_git_data() {
    let place = place();
    let plain = place.root.join("plain");
    std::fs::create_dir_all(plain.join("draft")).unwrap();
    std::fs::write(plain.join("draft/config"), "x").unwrap();
    // A nested checkout that the owner made, with no repository around it.
    std::fs::create_dir_all(plain.join("sub/.git")).unwrap();
    link_folder(&plain.join("sub/.git"), &plain.join("alias"));
    let engine = &place.engine;
    let worktree = text(&plain);
    engine
        .handle_remote(
            Request::OpenFolder(OpenFolder {
                path: worktree.clone(),
                ..Default::default()
            }),
            PEER,
        )
        .unwrap();
    let run = |request| code(engine.handle_remote(request, PEER));
    let folder = |path: &str| {
        Request::CreateDirectory(CreateDirectory {
            worktree: worktree.clone(),
            path: path.into(),
        })
    };
    let rename = |to: &str| {
        Request::RenameEntry(RenameEntry {
            worktree: worktree.clone(),
            from: "draft".into(),
            to: to.into(),
        })
    };
    let write = |path: &str| {
        Request::WriteFile(WriteFile {
            worktree: worktree.clone(),
            path: path.into(),
            text: "x".into(),
            expected: None,
        })
    };
    let results = [
        ("folder .git", run(folder(".git"))),
        ("folder .GIT", run(folder(".GIT"))),
        ("folder draft/.git", run(folder("draft/.git"))),
        ("folder .git.", run(folder(".git."))),
        ("write .git /HEAD", run(write(".git /HEAD"))),
        ("rename to .git", run(rename(".git"))),
        ("rename to .Git", run(rename(".Git"))),
        ("rename to draft2/.git", run(rename("draft2/.git"))),
        ("write sub/.git/config", run(write("sub/.git/config"))),
        ("write alias/config", run(write("alias/config"))),
    ];
    for (case, result) in &results {
        println!("{case}: {result:?}");
    }
    for (case, result) in results {
        assert_eq!(result, Some(ErrorCode::PermissionDenied), "{case}");
    }
    assert!(!plain.join(".git").exists());
    assert!(!plain.join("draft/.git").exists());
    assert!(!plain.join("sub/.git/config").exists());
    assert!(plain.join("draft/config").exists());
}

#[test]
fn a_projects_root_repository_keeps_private_data_and_nested_worktrees_out_of_git() {
    let place = place();
    let root = &place.root;
    git(root, &["init", "--quiet", "-b", "main"]);
    std::fs::write(root.join("README.md"), "projects\n").unwrap();
    git(root, &["add", "README.md"]);
    git(root, &["commit", "--quiet", "-m", "start"]);
    git(
        root,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feature",
            ".worktrees/feature",
        ],
    );
    std::fs::write(root.join(".worktrees/feature/new.txt"), "nested\n").unwrap();
    std::fs::create_dir_all(root.join(".vvorkflow/state")).unwrap();
    std::fs::write(root.join(".vvorkflow/state/draft.json"), "{}").unwrap();
    std::fs::write(root.join("notes.txt"), "shared\n").unwrap();
    let engine = &place.engine;
    let worktree = text(root);
    engine
        .handle_remote(
            Request::OpenFolder(OpenFolder {
                path: worktree.clone(),
                ..Default::default()
            }),
            PEER,
        )
        .unwrap();
    let hidden =
        |path: &str| path.starts_with(".vvorkflow") || path.starts_with(".worktrees/feature");
    let state = engine.git_state(&worktree).unwrap();
    let status = engine
        .read_status(ReadStatus {
            worktree: worktree.clone(),
        })
        .unwrap();
    let draft = ".vvorkflow/state/draft.json";
    transfer::protected(
        engine,
        &worktree,
        &[draft, ".worktrees/feature/new.txt", ".git/HEAD"],
    );
    let run = |request| code(engine.handle_remote(request, PEER));
    let stage = run(Request::GitUpdate(GitUpdate {
        rows: None,
        worktree: worktree.clone(),
        action: GitAction::Stage,
        value: draft.into(),
        expected: state.revision.clone(),
    }));
    let index = run(Request::GitSnapshot(GitSnapshot {
        worktree: worktree.clone(),
        path: draft.into(),
        revision: "index".into(),
    }));
    let history = run(Request::GitHistory(GitHistory {
        worktree: worktree.clone(),
        path: Some(".worktrees/feature/new.txt".into()),
        line: None,
        commit: None,
        graph: None,
    }));
    let state_paths: Vec<_> = state.changes.iter().map(|c| c.path.as_str()).collect();
    let status_paths: Vec<_> = status.iter().map(|c| c.path.as_str()).collect();
    println!("state={state_paths:?} status={status_paths:?}");
    println!("stage={stage:?} index={index:?} history={history:?}");
    assert!(state_paths.contains(&"notes.txt"));
    assert!(!state_paths.iter().any(|path| hidden(path)));
    assert!(!status_paths.iter().any(|path| hidden(path)));
    for result in [stage, index, history] {
        assert_eq!(result, Some(ErrorCode::PermissionDenied));
    }
}

#[test]
fn a_listing_never_opens_git_data() {
    let place = place();
    let plain = place.root.join("plain");
    std::fs::create_dir_all(plain.join(".git/refs")).unwrap();
    std::fs::create_dir_all(plain.join("sub/.git")).unwrap();
    link_folder(&plain.join(".git"), &plain.join("alias"));
    let engine = &place.engine;
    let worktree = text(&plain);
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
    let results =
        [".git", ".GIT", ".git/refs", "sub/.git", "alias"].map(|path| (path, code(list(path))));
    println!("{results:?}");
    for (path, result) in results {
        assert_eq!(result, Some(ErrorCode::PermissionDenied), "{path}");
    }
    let names: Vec<_> = list("").unwrap().into_iter().map(|e| e.name).collect();
    assert!(!names.iter().any(|name| name.eq_ignore_ascii_case(".git")));
}

#[test]
fn a_remote_workspace_watch_starts_only_inside_the_projects_root() {
    let place = place();
    let engine = &place.engine;
    let real = place.outside.join("real.vvorkflow-workspace");
    std::fs::write(&real, r#"{"projects":[]}"#).unwrap();
    let missing = place.outside.join("gone/missing.vvorkflow-workspace");
    let (tx, rx) = mpsc::channel();
    let mut watch = WorkspaceWatch::default();
    let mut read = |path: &Path| {
        let tx = tx.clone();
        let request = OpenWorkspace {
            approve: None,
            watch: Some(true),
            path: text(path),
            picked_folder_version: None,
        };
        watch.read(engine, request, true, move || {
            let _ = tx.send(());
        })
    };
    // The same answer whether or not the path outside the root exists.
    let existing = code(read(&real));
    let absent = code(read(&missing));
    let open = |path: &Path| {
        code(engine.handle_remote(
            Request::OpenFolder(OpenFolder {
                path: text(path),
                ..Default::default()
            }),
            PEER,
        ))
    };
    let folders = (open(&place.outside), open(&place.outside.join("gone")));
    // Also through a link of the owner in the root to a folder outside it.
    link_folder(&place.outside, &place.root.join("notes"));
    let notes = place.root.join("notes");
    let linked = (
        code(read(&notes.join("real.vvorkflow-workspace"))),
        code(read(&notes.join("missing.vvorkflow-workspace"))),
    );
    println!("watch existing={existing:?} absent={absent:?} open={folders:?} linked={linked:?}");
    assert_eq!(existing, Some(ErrorCode::PermissionDenied));
    assert_eq!(absent, existing);
    assert_eq!(folders, (existing, existing));
    assert_eq!(linked, (existing, existing));
    // A path in the root that does not exist is still told as missing.
    assert_eq!(open(&place.root.join("gone")), Some(ErrorCode::NotFound));
    // A workspace link to a file outside the root starts no watch.
    let link = place.root.join("link.vvorkflow-workspace");
    #[cfg(unix)]
    let linked = std::os::unix::fs::symlink(&real, &link);
    #[cfg(windows)]
    let linked = std::os::windows::fs::symlink_file(&real, &link);
    if let Err(error) = linked {
        println!("No file link on this system: {error}");
    } else {
        let refused = code(read(&link));
        std::fs::remove_file(&link).unwrap();
        std::fs::write(&link, r#"{"projects":[]}"#).unwrap();
        let notified = rx.recv_timeout(Duration::from_secs(2)).is_ok();
        println!("link={refused:?} notified={notified}");
        assert_eq!(refused, Some(ErrorCode::PermissionDenied));
        assert!(!notified);
    }
}

// Only Unix has a pipe with a path, which an open waits for by default.
#[cfg(unix)]
#[test]
fn a_workspace_pipe_does_not_hold_the_changes_lock() {
    use std::sync::Arc;

    let place = place();
    let pipe = place.root.join("pipe.vvorkflow-workspace");
    assert!(
        Command::new("mkfifo")
            .arg(&pipe)
            .status()
            .unwrap()
            .success()
    );
    let engine = Arc::new(place.engine);
    let (tx, rx) = mpsc::channel();
    let reader = Arc::clone(&engine);
    let path = text(&pipe);
    std::thread::spawn(move || {
        let request = OpenWorkspace {
            approve: None,
            watch: Some(true),
            path,
            picked_folder_version: None,
        };
        let result = WorkspaceWatch::default().read(&reader, request, true, || {});
        let _ = tx.send(code(result));
    });
    let result = rx.recv_timeout(Duration::from_secs(5));
    if result.is_err() {
        // Release an open that waits, with a writer that does not wait.
        use std::os::unix::fs::OpenOptionsExt;
        drop(
            std::fs::OpenOptions::new()
                .write(true)
                .custom_flags(libc::O_NONBLOCK)
                .open(&pipe),
        );
    }
    println!("pipe={result:?}");
    assert_eq!(result, Ok(Some(ErrorCode::InvalidArgument)));
}
