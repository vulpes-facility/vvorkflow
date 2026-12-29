//! Transfer cursors belong to one connection. No token authorizes a path.

use super::*;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use std::fs;
use std::time::Instant;
use vvorkflow_engine::transfer::{Download, TransferReads};
use vvorkflow_protocol::{
    MAX_RANGE, Response, SMALL_BATCH, SMALL_FILE, SmallRead, SmallSource, TRANSFER_PAGE,
    TransferAbortRead, TransferItem, TransferList, TransferPage, TransferPart, TransferRead,
    TransferReadSmall,
};

pub(super) fn open() -> (Place, String) {
    let place = place();
    let tree = place
        .engine
        .open_folder(OpenFolder {
            path: text(&place.root.join("plain")),
            ..Default::default()
        })
        .unwrap()
        .worktrees[0]
        .path
        .clone();
    (place, tree)
}

fn run(
    engine: &Engine,
    state: &mut TransferReads,
    request: Download,
) -> Result<Response, EngineError> {
    engine.admitted(engine.admission(), || {
        state.handle(engine, request, || true)
    })
}

fn part(tree: &str, path: &str, offset: &str, revision: Option<&str>) -> Download {
    Download::Read(TransferRead {
        worktree: tree.into(),
        path: path.into(),
        offset: offset.into(),
        revision: revision.map(str::to_owned),
        length: 2,
    })
}

fn first(engine: &Engine, state: &mut TransferReads, tree: &str, path: &str) -> TransferPart {
    let Response::TransferPart(first) = run(engine, state, part(tree, path, "0", None)).unwrap()
    else {
        panic!()
    };
    first
}

fn list(tree: &str, path: &str, cursor: Option<String>) -> Download {
    Download::List(TransferList {
        worktree: tree.into(),
        path: path.into(),
        children: true,
        cursor,
    })
}

fn page(engine: &Engine, state: &mut TransferReads, request: Download) -> TransferPage {
    let Response::TransferPage(page) = run(engine, state, request).unwrap() else {
        panic!()
    };
    page
}

pub(super) fn protected(engine: &Engine, tree: &str, paths: &[&str]) {
    super::uploads::protected(engine, tree, paths);
    let mut state = TransferReads::default();
    for path in paths {
        assert_eq!(
            code(run(engine, &mut state, part(tree, path, "0", None))),
            Some(ErrorCode::PermissionDenied),
            "{path}"
        );
    }
    let root = page(engine, &mut state, list(tree, "", None));
    for entry in [".git", ".vvorkflow"] {
        assert!(
            root.items
                .iter()
                .any(|v| matches!(v, TransferItem::Skipped { name, .. } if name == entry))
        );
    }
    let nested = page(engine, &mut state, list(tree, ".worktrees", None));
    assert!(
        matches!(nested.items.as_slice(), [TransferItem::Skipped { name, .. }] if name == "feature")
    );
}

#[test]
fn a_cursor_is_single_use_and_dies_with_its_folder_or_the_connection() {
    let (place, tree) = open();
    let dir = Path::new(&tree).join("many");
    fs::create_dir(&dir).unwrap();
    for i in 0..TRANSFER_PAGE + 3 {
        fs::write(dir.join(i.to_string()), [i as u8]).unwrap();
    }
    let engine = &place.engine;
    let mut state = TransferReads::default();
    let first = page(engine, &mut state, list(&tree, "many", None));
    assert_eq!(first.items.len(), TRANSFER_PAGE);
    let next = list(&tree, "many", Some(first.cursor.unwrap()));
    assert!(run(engine, &mut TransferReads::default(), next.clone()).is_err());
    let last = page(engine, &mut state, next.clone());
    assert_eq!(last.items.len(), 3);
    assert!(last.cursor.is_none());
    assert!(run(engine, &mut state, next).is_err());
    let first = page(engine, &mut state, list(&tree, "many", None));
    let next = list(&tree, "many", first.cursor);
    state.expire(state.deadline().unwrap());
    assert!(state.deadline().is_none());
    assert!(run(engine, &mut state, next).is_err());

    let first = page(engine, &mut state, list(&tree, "many", None));
    let next = list(&tree, "many", first.cursor);
    let moved = fs::rename(&dir, Path::new(&tree).join("other"));
    // A Windows directory handle can prevent the swap itself.
    #[cfg(windows)]
    if moved
        .as_ref()
        .is_err_and(|e| matches!(e.raw_os_error(), Some(5 | 32)))
    {
        state.expire(state.deadline().unwrap());
        assert!(run(engine, &mut state, next).is_err());
        return;
    }
    moved.unwrap();
    fs::create_dir(&dir).unwrap();
    assert!(run(engine, &mut state, next).is_err());
}

#[test]
fn a_read_needs_the_right_connection_revision_name_and_next_byte_until_eof() {
    let (place, tree) = open();
    let engine = &place.engine;
    let dir = Path::new(&tree);
    fs::write(dir.join("a"), [0, 255, 7]).unwrap();
    fs::write(dir.join("b"), []).unwrap();
    let mut state = TransferReads::default();
    let start = first(engine, &mut state, &tree, "a");
    assert_eq!(start.size, "3");
    assert_eq!(STANDARD.decode(start.data).unwrap(), [0, 255]);
    let request = |path, offset| part(&tree, path, offset, Some(&start.revision));
    assert!(run(engine, &mut TransferReads::default(), request("a", "2")).is_err());
    for wrong in [
        request("b", "2"),
        request("a", "02"),
        request("a", "1"),
        request("a", "18446744073709551616"),
    ] {
        assert!(run(engine, &mut state, wrong).is_err());
    }
    let Response::TransferPart(end) = run(engine, &mut state, request("a", "2")).unwrap() else {
        panic!()
    };
    assert_eq!(STANDARD.decode(end.data).unwrap(), [7]);
    assert_eq!(end.revision, start.revision);
    assert!(run(engine, &mut state, request("a", "2")).is_err());
    assert_eq!(first(engine, &mut state, &tree, "b").size, "0");
    assert!(state.deadline().is_none());

    for expire in [true, false] {
        let token = first(engine, &mut state, &tree, "a").revision;
        if expire {
            state.expire(Instant::now() + Duration::from_secs(61));
        } else {
            run(
                engine,
                &mut state,
                Download::Abort(TransferAbortRead {
                    worktree: tree.clone(),
                    token: token.clone(),
                }),
            )
            .unwrap();
        }
        assert!(run(engine, &mut state, part(&tree, "a", "2", Some(&token))).is_err());
    }
    for length in [0, MAX_RANGE + 1] {
        let Download::Read(mut read) = part(&tree, "a", "0", None) else {
            panic!()
        };
        read.length = length;
        assert!(run(engine, &mut state, Download::Read(read)).is_err());
    }
}

#[test]
fn changes_and_link_swaps_discard_the_read_even_inside_the_same_worktree() {
    let (place, tree) = open();
    let engine = &place.engine;
    let parent = Path::new(&tree).join("sub");
    let other = Path::new(&tree).join("moved");
    fs::create_dir(&parent).unwrap();
    let file = parent.join("a");
    fs::write(&file, b"good").unwrap();
    let mut state = TransferReads::default();
    let token = first(engine, &mut state, &tree, "sub/a").revision;
    fs::write(&file, b"longer").unwrap();
    assert!(run(engine, &mut state, part(&tree, "sub/a", "2", Some(&token))).is_err());
    let token = first(engine, &mut state, &tree, "sub/a").revision;
    fs::rename(&file, parent.join("old")).unwrap();
    fs::write(&file, b"secret").unwrap();
    assert!(run(engine, &mut state, part(&tree, "sub/a", "2", Some(&token))).is_err());
    let token = first(engine, &mut state, &tree, "sub/a").revision;
    // Windows does not move a folder with an open child. Move the same
    // file out first, then put a junction to its new folder at the old name.
    fs::create_dir(&other).unwrap();
    fs::rename(&file, other.join("a")).unwrap();
    fs::rename(&parent, Path::new(&tree).join("previous")).unwrap();
    link_folder(&other, &parent);
    assert!(run(engine, &mut state, part(&tree, "sub/a", "2", Some(&token))).is_err());
    assert!(run(engine, &mut state, list(&tree, "sub", None)).is_err());
    let root = page(engine, &mut state, list(&tree, "", None));
    assert!(
        root.items
            .iter()
            .any(|item| matches!(item, TransferItem::Skipped { name, .. } if name == "sub"))
    );
    for invalid in [
        "sub/a",
        "../plain/moved/a",
        "moved//a",
        "moved/./a",
        "moved/a/",
        "/moved/a",
        "moved/a\0",
        ".GIT/config",
    ] {
        assert!(
            run(engine, &mut state, part(&tree, invalid, "0", None)).is_err(),
            "{invalid}"
        );
    }
}

#[test]
fn a_small_batch_preserves_order_and_never_returns_more_than_the_listed_sizes() {
    let (place, tree) = open();
    let dir = Path::new(&tree);
    fs::write(dir.join("a"), b"ok").unwrap();
    fs::write(dir.join("large"), vec![0; SMALL_FILE as usize + 1]).unwrap();
    let item = |path: &str, size| SmallSource {
        path: path.into(),
        size,
    };
    let mut state = TransferReads::default();
    let mut batch = |sources| {
        run(
            &place.engine,
            &mut state,
            Download::Small(TransferReadSmall {
                worktree: tree.clone(),
                sources,
            }),
        )
    };
    let Response::TransferFiles(files) = batch(vec![
        item("gone", 2),
        item("a", 2),
        item("a", 1),
        item("large", SMALL_FILE + 1),
    ])
    .unwrap() else {
        panic!()
    };
    assert!(matches!(files.reads.as_slice(), [
        SmallRead::Failed { .. }, SmallRead::File { data }, SmallRead::Failed { .. }, SmallRead::Failed { .. }
    ] if data == "b2s="));
    assert!(batch(Vec::new()).is_err());
    assert!(batch(vec![item("a", 2); SMALL_BATCH + 1]).is_err());
    assert!(batch(vec![item(&"x".repeat(65537), 0)]).is_err());
}

#[cfg(unix)]
#[test]
fn a_link_a_socket_and_unsupported_names_are_visible_skips() {
    use std::os::unix::net::UnixListener;
    let (place, tree) = open();
    let dir = Path::new(&tree);
    fs::write(dir.join("source"), b"ok").unwrap();
    std::os::unix::fs::symlink("source", dir.join("alias")).unwrap();
    let _socket = UnixListener::bind(dir.join("socket")).unwrap();
    // APFS refuses the name before the transfer can see it.
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::ffi::OsStrExt;
        fs::write(dir.join(std::ffi::OsStr::from_bytes(&[255])), []).unwrap();
    }
    let mut state = TransferReads::default();
    let root = page(&place.engine, &mut state, list(&tree, "", None));
    assert_eq!(
        root.items
            .iter()
            .filter(|v| matches!(v, TransferItem::Skipped { .. }))
            .count(),
        2 + usize::from(cfg!(target_os = "linux"))
    );
    assert!(run(&place.engine, &mut state, part(&tree, "alias", "0", None)).is_err());
}
