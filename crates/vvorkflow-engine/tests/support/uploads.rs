//! A transfer publishes a whole new file or keeps the old entry untouched.

use super::transfer::open;
use super::*;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use std::fs;
use std::time::Instant;
use vvorkflow_engine::transfer::{Publication, TransferWrites, Upload};
use vvorkflow_protocol::{
    MAX_RANGE, Response, SMALL_BATCH, SMALL_FILE, SmallPut, SmallWrite, TransferAbort,
    TransferBegin, TransferCommit, TransferPutSmall, TransferWrite,
};

struct Gate(bool);

impl Publication for Gate {
    fn active(&self) -> bool {
        true
    }
    fn publish<T>(&self, run: impl FnOnce() -> Result<T, EngineError>) -> Result<T, EngineError> {
        if !self.0 {
            return Err(EngineError::unavailable("Disconnected."));
        }
        run()
    }
}

fn send(
    engine: &Engine,
    state: &mut TransferWrites,
    request: Upload,
) -> Result<Response, EngineError> {
    engine.admitted(engine.admission(), || {
        state.handle(engine, request, &Gate(true))
    })
}

fn begin(tree: &str, path: &str, size: u64) -> Upload {
    Upload::Begin(TransferBegin {
        worktree: tree.into(),
        path: path.into(),
        size: size.to_string(),
        execute: 0,
    })
}

fn start(engine: &Engine, state: &mut TransferWrites, tree: &str, path: &str, size: u64) -> String {
    let Response::TransferStarted(answer) = send(engine, state, begin(tree, path, size)).unwrap()
    else {
        panic!()
    };
    answer.upload
}

fn write(tree: &str, id: &str, offset: u64, bytes: &[u8]) -> Upload {
    Upload::Write(TransferWrite {
        worktree: tree.into(),
        upload: id.into(),
        offset: offset.to_string(),
        data: STANDARD.encode(bytes),
    })
}

fn commit(tree: &str, id: &str, name: Option<&str>) -> Upload {
    Upload::Commit(TransferCommit {
        worktree: tree.into(),
        upload: id.into(),
        name: name.map(Into::into),
    })
}

fn abort(tree: &str, id: &str) -> Upload {
    Upload::Abort(TransferAbort {
        worktree: tree.into(),
        upload: id.into(),
    })
}

fn mkdir(tree: &str, path: &str) -> Upload {
    Upload::Mkdir(CreateDirectory {
        worktree: tree.into(),
        path: path.into(),
    })
}

pub(super) fn protected(engine: &Engine, tree: &str, paths: &[&str]) {
    let mut state = TransferWrites::default();
    for path in paths {
        for request in [begin(tree, path, 0), mkdir(tree, path)] {
            assert_eq!(
                code(send(engine, &mut state, request)),
                Some(ErrorCode::PermissionDenied),
                "{path}"
            );
        }
    }
}

#[test]
fn only_the_owning_connection_can_publish_a_complete_file() {
    let (place, tree) = open();
    let engine = &place.engine;
    let mut state = TransferWrites::default();
    let dir = Path::new(&tree).join("그림");
    send(engine, &mut state, mkdir(&tree, "그림")).unwrap();
    assert_eq!(
        code(send(engine, &mut state, mkdir(&tree, "그림"))),
        Some(ErrorCode::Conflict)
    );
    let file = dir.join("파일.png");
    let id = start(engine, &mut state, &tree, "그림/파일.png", 5);
    send(engine, &mut state, write(&tree, &id, 0, &[0, 255])).unwrap();
    assert_eq!(dir.read_dir().unwrap().count(), 0);
    assert!(
        send(
            engine,
            &mut TransferWrites::default(),
            write(&tree, &id, 2, b"bad")
        )
        .is_err()
    );
    assert!(
        send(
            engine,
            &mut state,
            write(&text(&place.outside), &id, 2, b"bad")
        )
        .is_err()
    );
    send(engine, &mut state, write(&tree, &id, 2, b"new")).unwrap();
    assert!(!file.exists());
    send(engine, &mut state, commit(&tree, &id, None)).unwrap();
    assert_eq!(fs::read(&file).unwrap(), b"\0\xffnew");
    assert!(send(engine, &mut state, commit(&tree, &id, None)).is_err());
    assert_eq!(
        code(send(engine, &mut state, begin(&tree, "그림/파일.png", 0))),
        Some(ErrorCode::Conflict)
    );
    assert_eq!(fs::read(&file).unwrap(), b"\0\xffnew");
}

#[test]
fn invalid_parts_and_early_commits_discard_the_upload() {
    let (place, tree) = open();
    let engine = &place.engine;
    let mut state = TransferWrites::default();
    for (offset, bytes) in [
        (1, vec![1]),
        (0, vec![]),
        (0, vec![0; 2]),
        (0, vec![0; MAX_RANGE as usize + 1]),
    ] {
        let id = start(engine, &mut state, &tree, "target", 1);
        assert!(send(engine, &mut state, write(&tree, &id, offset, &bytes)).is_err());
        assert!(send(engine, &mut state, write(&tree, &id, 0, &[1])).is_err());
    }
    let id = start(engine, &mut state, &tree, "target", u64::MAX);
    assert!(send(engine, &mut state, commit(&tree, &id, None)).is_err());
    assert!(send(engine, &mut state, write(&tree, &id, 0, &[1])).is_err());
    let id = start(engine, &mut state, &tree, "target", 0);
    assert!(send(engine, &mut state, commit(&tree, &id, Some("new"))).is_err());
    assert!(send(engine, &mut state, commit(&tree, &id, None)).is_err());
    assert_eq!(fs::read_dir(&tree).unwrap().count(), 0);
}

#[test]
fn a_late_conflict_keeps_one_sealed_file_for_a_bounded_decision() {
    let (place, tree) = open();
    let engine = &place.engine;
    let dir = Path::new(&tree);
    let mut state = TransferWrites::default();
    let late = |state: &mut TransferWrites, path: &str| {
        let id = start(engine, state, &tree, path, 3);
        fs::write(dir.join(path), b"old").unwrap();
        send(engine, state, write(&tree, &id, 0, b"new")).unwrap();
        assert_eq!(
            code(send(engine, state, commit(&tree, &id, None))),
            Some(ErrorCode::Conflict)
        );
        assert_eq!(fs::read(dir.join(path)).unwrap(), b"old");
        id
    };
    let id = late(&mut state, "a");
    state.expire(Instant::now() + Duration::from_secs(61));
    let until = state.deadline().unwrap();
    assert!(until > Instant::now() + Duration::from_secs(840));
    assert_eq!(
        code(send(engine, &mut state, commit(&tree, &id, Some("a")))),
        Some(ErrorCode::Conflict)
    );
    state.expire(Instant::now() + Duration::from_secs(61));
    assert_eq!(state.deadline(), Some(until));
    send(engine, &mut state, commit(&tree, &id, Some("b"))).unwrap();
    assert_eq!(fs::read(dir.join("b")).unwrap(), b"new");
    let id = late(&mut state, "c");
    assert!(send(engine, &mut state, commit(&tree, &id, Some("../elsewhere"))).is_err());
    assert!(!place.root.join("elsewhere").exists());
    let id = late(&mut state, "d");
    assert!(send(engine, &mut state, write(&tree, &id, 3, b"x")).is_err());
    assert!(send(engine, &mut state, commit(&tree, &id, Some("append"))).is_err());
    let id = late(&mut state, "e");
    state.expire(Instant::now() + Duration::from_secs(901));
    assert!(send(engine, &mut state, commit(&tree, &id, Some("expired"))).is_err());
}

#[test]
fn abort_timeout_and_shutdown_leave_no_partial_file() {
    let (place, tree) = open();
    let engine = &place.engine;
    let mut state = TransferWrites::default();
    let first = start(engine, &mut state, &tree, "a", 3);
    let second = start(engine, &mut state, &tree, "b", 3);
    assert!(send(engine, &mut state, begin(&tree, "c", 3)).is_err());
    for _ in 0..2 {
        send(engine, &mut state, abort(&tree, &first)).unwrap();
    }
    assert!(send(engine, &mut state, write(&tree, &first, 0, b"abc")).is_err());
    state.expire(Instant::now() + Duration::from_secs(61));
    assert!(send(engine, &mut state, write(&tree, &second, 0, b"abc")).is_err());
    let id = start(engine, &mut state, &tree, "closed", 0);
    for request in [commit(&tree, &id, None), mkdir(&tree, "closed")] {
        let result = engine.admitted(engine.admission(), || {
            state.handle(engine, request, &Gate(false))
        });
        assert_eq!(code(result), Some(ErrorCode::Unavailable));
    }
    let id = start(engine, &mut state, &tree, "partial", 100);
    send(engine, &mut state, write(&tree, &id, 0, b"abc")).unwrap();
    drop(state);
    assert_eq!(fs::read_dir(&tree).unwrap().count(), 0);
    assert_eq!(
        place
            .root
            .join(".vvorkflow/transfer-stages")
            .read_dir()
            .unwrap()
            .count(),
        0
    );
}

#[test]
fn revocation_prevents_publication_of_bytes_already_received() {
    use vvorkflow_protocol::{ForgetWorkspace, OpenWorkspace};

    let (place, tree) = open();
    let engine = &place.engine;
    let workspace = engine
        .open_workspace(OpenWorkspace {
            path: text(&place.outside),
            approve: Some(true),
            watch: None,
            picked_folder_version: None,
        })
        .unwrap();
    let outside = engine
        .open_folder(OpenFolder {
            path: text(&place.outside),
            ..Default::default()
        })
        .unwrap()
        .worktrees[0]
        .path
        .clone();
    let admission = engine.admission();
    let mut state = TransferWrites::default();
    let pending = [&tree, &outside].map(|target| {
        let id = start(engine, &mut state, target, "file", 1);
        send(engine, &mut state, write(target, &id, 0, b"x")).unwrap();
        (target, id)
    });
    engine
        .forget_workspace(ForgetWorkspace { key: workspace.key })
        .unwrap();
    assert!(!engine.admission_holds(admission));
    // Even a target that remains in reach needs a new connection.
    for (target, id) in pending {
        let result = engine.admitted(admission, || {
            state.handle(engine, commit(target, &id, None), &Gate(true))
        });
        assert_eq!(code(result), Some(ErrorCode::PermissionDenied));
        assert!(!Path::new(target).join("file").exists());
    }
    assert!(send(engine, &mut state, begin(&outside, "new", 0)).is_err());
    assert!(send(engine, &mut state, begin(&tree, "new", 0)).is_ok());
}

#[test]
fn a_link_or_a_replaced_parent_cannot_redirect_a_publication() {
    let (place, tree) = open();
    let engine = &place.engine;
    let dir = Path::new(&tree);
    let mut state = TransferWrites::default();
    fs::create_dir(dir.join("sub")).unwrap();
    let move_parent = |state: &mut TransferWrites, id: &str, name: &str| {
        let rename = || fs::rename(dir.join("sub"), dir.join(name));
        if let Err(error) = rename() {
            // Windows can deny a rename while the directory is pinned.
            // Retire the upload and the warm handles, then try it again.
            assert!(
                cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32)),
                "{error}"
            );
            send(engine, state, abort(&tree, id)).unwrap();
            state.expire(Instant::now() + Duration::from_secs(61));
            rename().unwrap();
        }
    };
    let id = start(engine, &mut state, &tree, "sub/a", 0);
    move_parent(&mut state, &id, "old");
    fs::create_dir(dir.join("sub")).unwrap();
    assert!(send(engine, &mut state, commit(&tree, &id, None)).is_err());
    let id = start(engine, &mut state, &tree, "sub/b", 0);
    move_parent(&mut state, &id, "second");
    link_folder(&place.outside, &dir.join("sub"));
    assert!(send(engine, &mut state, commit(&tree, &id, None)).is_err());
    for path in [
        "sub/a", "../b", "old//a", "old/./a", ".GIT/x", "old/../a", "/c", "d/",
    ] {
        assert!(
            send(engine, &mut state, begin(&tree, path, 0)).is_err(),
            "{path}"
        );
        assert!(
            send(engine, &mut state, mkdir(&tree, path)).is_err(),
            "{path}"
        );
    }
    for dir in [&place.outside, &dir.join("old"), &dir.join("second")] {
        assert_eq!(dir.read_dir().unwrap().count(), 0);
    }
}

#[test]
fn a_small_batch_obeys_the_limits_and_reports_each_file_in_order() {
    let (place, tree) = open();
    let engine = &place.engine;
    let dir = Path::new(&tree);
    let mut state = TransferWrites::default();
    let file = |name: &str, data: &[u8], execute| SmallPut {
        path: name.into(),
        data: STANDARD.encode(data),
        execute,
    };
    let put = |files| {
        Upload::PutSmall(TransferPutSmall {
            worktree: tree.clone(),
            files,
        })
    };
    let batch = vec![
        file("a", b"one", 0o101),
        file("a", b"two", 0),
        file("special", b"", 0o4000),
        file("long", &vec![0; SMALL_FILE as usize + 1], 0),
        file("empty", b"", 0),
    ];
    let Response::TransferWritten(answer) = send(engine, &mut state, put(batch)).unwrap() else {
        panic!()
    };
    assert!(matches!(&answer.writes[..], [
        SmallWrite::Stored, SmallWrite::Failed { error }, SmallWrite::Failed { .. },
        SmallWrite::Failed { .. }, SmallWrite::Stored
    ] if error.code == ErrorCode::Conflict));
    assert_eq!(fs::read(dir.join("a")).unwrap(), b"one");
    assert_eq!(fs::read(dir.join("empty")).unwrap(), b"");
    assert!(!dir.join("special").exists());
    assert!(!dir.join("long").exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |name| fs::metadata(dir.join(name)).unwrap().permissions().mode();
        assert_eq!(mode("a") & 0o7111, (mode("empty") >> 2) & 0o101);
        assert_eq!(mode("empty") & 0o7111, 0);
    }
    for invalid in [
        vec![],
        vec![file("a", b"", 0); SMALL_BATCH + 1],
        vec![file(&"x".repeat(65537), b"", 0)],
    ] {
        assert!(send(engine, &mut state, put(invalid)).is_err());
    }
}

#[test]
fn restart_after_exit_retains_only_completed_files_and_prior_entries() {
    const CHILD: &str = "VVORKFLOW_TEST_UNFINISHED_UPLOADS";
    if std::env::var_os(CHILD).is_some() {
        let root = std::env::current_dir().unwrap().join("projects");
        fs::create_dir(&root).unwrap();
        let dir = root.join("target");
        fs::create_dir(&dir).unwrap();
        let engine = Engine::new(&root).unwrap();
        let tree = engine
            .open_folder(OpenFolder {
                path: text(&dir),
                ..Default::default()
            })
            .unwrap()
            .worktrees[0]
            .path
            .clone();
        let mut state = TransferWrites::default();
        for name in ["done", "conflict"] {
            let id = start(&engine, &mut state, &tree, name, 4);
            send(&engine, &mut state, write(&tree, &id, 0, b"file")).unwrap();
            if name == "conflict" {
                fs::write(dir.join(name), b"old").unwrap();
            }
            let result = send(&engine, &mut state, commit(&tree, &id, None));
            assert_eq!(
                code(result),
                (name == "conflict").then_some(ErrorCode::Conflict)
            );
        }
        let id = start(&engine, &mut state, &tree, "partial", 100);
        send(&engine, &mut state, write(&tree, &id, 0, b"part")).unwrap();
        // Bypass destructors, including Drop for the two stages and lease.
        std::process::exit(52);
    }
    let base = tempfile::tempdir().unwrap();
    let child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "uploads::restart_after_exit_retains_only_completed_files_and_prior_entries",
            "--test-threads=1",
        ])
        .current_dir(base.path())
        .env(CHILD, "1")
        .output()
        .unwrap();
    assert_eq!(child.status.code(), Some(52), "{child:?}");
    let root = base.path().canonicalize().unwrap().join("projects");
    let dir = root.join("target");
    let records = root.join(".vvorkflow/transfer-stages");
    let stage = records
        .read_dir()
        .unwrap()
        .flatten()
        .find(|entry| entry.path().is_dir())
        .unwrap();
    assert_eq!(stage.path().read_dir().unwrap().count(), 2);
    let _restarted = Engine::new(&root).unwrap();
    let limit = Instant::now() + Duration::from_secs(15);
    while records.read_dir().unwrap().next().is_some() {
        assert!(Instant::now() < limit, "the recovery worker did not finish");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(dir.read_dir().unwrap().count(), 2);
    assert_eq!(fs::read(dir.join("done")).unwrap(), b"file");
    assert_eq!(fs::read(dir.join("conflict")).unwrap(), b"old");
    assert!(!dir.join("partial").exists());
}

#[test]
fn a_thousand_uploads_expose_at_most_one_empty_permission_probe() {
    use notify::Watcher;
    use std::collections::BTreeSet;
    use std::io::Write;
    let (place, tree) = open();
    let dir = Path::new(&tree);
    let mut state = TransferWrites::default();
    let (sender, events) = mpsc::channel();
    let mut watcher = notify::recommended_watcher(sender).unwrap();
    watcher
        .watch(dir, notify::RecursiveMode::NonRecursive)
        .unwrap();
    let start = Instant::now();
    for group in (0..1000).collect::<Vec<_>>().chunks(SMALL_BATCH) {
        let files = group
            .iter()
            .map(|n| SmallPut {
                path: n.to_string(),
                data: STANDARD.encode([7; 4096]),
                execute: 0,
            })
            .collect();
        let request = Upload::PutSmall(TransferPutSmall {
            worktree: tree.clone(),
            files,
        });
        let Response::TransferWritten(batch) = send(&place.engine, &mut state, request).unwrap()
        else {
            panic!();
        };
        assert_eq!(batch.writes, vec![SmallWrite::Stored; group.len()]);
    }
    drop(state);
    let elapsed = start.elapsed();
    assert_eq!(dir.read_dir().unwrap().count(), 1000);

    // Collect raw events like an external dev server. Platforms may
    // coalesce or delay events. Never gate CI on delivery time or rate.
    let mut names = BTreeSet::new();
    let mut probes = BTreeSet::new();
    while let Ok(event) = events.recv_timeout(Duration::from_millis(500)) {
        for path in event.unwrap().paths {
            let Some(name) = path.file_name() else {
                continue;
            };
            if vvorkflow_engine::names::is_copy_stage(name) {
                probes.insert(name.to_owned());
            } else if let Some(index) = name.to_str().and_then(|s| s.parse::<u16>().ok())
                && index < 1000
            {
                names.insert(index);
            }
        }
    }
    // Record counts in the test logs even when the harness captures output.
    writeln!(std::io::stderr().lock(),
        "Raw transfer watch on {}: {} final names, {} reserved names, 1000 synced files in {elapsed:?}",
        std::env::consts::OS, names.len(), probes.len()).unwrap();
    assert!(probes.len() <= 1);
}
