//! Where a path that a terminal names is (`docs/architecture/terminals.md`,
//! "Links"): an entry of an open worktree, a loose file outside them, or no
//! link, and for a remote client only in its reach.

use std::path::{Path, PathBuf};

use vvorkflow_engine::locate::Location;
use vvorkflow_engine::{Engine, Grant, RealPath};
use vvorkflow_protocol::{EntryKind, OpenFolder, OpenWorkspace};

/// A projects root with the projects `api`, with `src/a.rs`, and `web`, with
/// `b.md`, and a folder `outside` with `notes.md` and a folder `docs`.
struct Place {
    _base: tempfile::TempDir,
    root: PathBuf,
    outside: PathBuf,
    engine: Engine,
}

fn place() -> Place {
    let base = tempfile::tempdir().unwrap();
    let base_path = base.path().canonicalize().unwrap();
    let root = base_path.join("projects");
    let outside = base_path.join("outside");
    for folder in [root.join("api/src"), root.join("web"), outside.join("docs")] {
        std::fs::create_dir_all(folder).unwrap();
    }
    std::fs::write(root.join("api/src/a.rs"), "fn main() {}\n").unwrap();
    std::fs::write(root.join("web/b.md"), "# b\n").unwrap();
    std::fs::write(outside.join("notes.md"), "# notes\n").unwrap();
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

/// Opens `folder`, and gives the path of its worktree.
fn open(place: &Place, folder: &Path) -> String {
    place
        .engine
        .open_folder(OpenFolder { path: text(folder) })
        .unwrap()
        .worktrees[0]
        .path
        .clone()
}

/// The grant of a remote test device, which may run terminals or not.
#[derive(Clone, Copy)]
struct Device {
    terminal: bool,
}

impl Grant for Device {
    fn terminal(&self) -> bool {
        self.terminal
    }

    fn holds(&self) -> bool {
        true
    }
}

const TERMINAL: Device = Device { terminal: true };
const FILES: Device = Device { terminal: false };

/// Locates `path` for a client that knows `worktrees`, as a request of a
/// remote device with no terminal when `remote` holds.
fn locate(place: &Place, path: &str, worktrees: &[String], remote: bool) -> Location {
    if remote {
        locate_from(place, path, worktrees, FILES)
    } else {
        place.engine.locate_entry(path, worktrees, None)
    }
}

/// Locates `path` as a request of the remote device `device`.
fn locate_from(place: &Place, path: &str, worktrees: &[String], device: Device) -> Location {
    let engine = &place.engine;
    engine.admitted(engine.admission(), || {
        engine.locate_entry(path, worktrees, Some(&device))
    })
}

/// Makes `link` a link to the folder `target`: a junction on Windows.
fn link_folder(target: &Path, link: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    {
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
    }
}

fn real(path: &Path) -> RealPath {
    RealPath::resolve(path).unwrap()
}

#[test]
fn an_entry_of_a_known_worktree_is_its_path_in_the_worktree() {
    let place = place();
    let api = place.root.join("api");
    let known = vec![open(&place, &api)];
    for remote in [false, true] {
        let file = text(&api.join("src").join("a.rs"));
        assert_eq!(
            locate(&place, &file, &known, remote),
            Location::Worktree {
                worktree: real(&api),
                path: "src/a.rs".to_owned(),
                entry: EntryKind::File,
            }
        );
        assert_eq!(
            locate(&place, &text(&api.join("src")), &known, remote),
            Location::Worktree {
                worktree: real(&api),
                path: "src".to_owned(),
                entry: EntryKind::Folder,
            }
        );
        // The worktree itself is an entry too.
        assert_eq!(
            locate(&place, &text(&api), &known, remote),
            Location::Worktree {
                worktree: real(&api),
                path: String::new(),
                entry: EntryKind::Folder,
            }
        );
    }
}

/// An open worktree that the client does not know is not one of its
/// worktrees: a file in it is outside them.
#[test]
fn a_worktree_that_the_client_does_not_know_is_no_worktree_of_it() {
    let place = place();
    let api = place.root.join("api");
    open(&place, &api);
    let file = text(&api.join("src").join("a.rs"));
    for remote in [false, true] {
        assert!(
            matches!(locate(&place, &file, &[], remote), Location::Loose(_)),
            "{remote}"
        );
    }
    let web = vec![open(&place, &place.root.join("web"))];
    assert!(matches!(
        locate(&place, &file, &web, false),
        Location::Loose(_)
    ));
}

#[test]
fn a_file_outside_the_worktrees_is_loose_only_in_the_reach() {
    let place = place();
    let engine = &place.engine;
    let notes = text(&place.outside.join("notes.md"));
    match locate(&place, &notes, &[], false) {
        Location::Loose(file) => {
            assert_eq!(file.name, "notes.md");
            assert!(engine.loose_file_holds(&file, &[], None));
            for (grant, holds) in [
                (None, false),
                (Some(&FILES), false),
                (Some(&TERMINAL), true),
            ] {
                let grant = grant.map(|device| device as &dyn Grant);
                let held = engine.admitted(engine.admission(), || {
                    engine.loose_file_holds(&file, &[], grant)
                });
                assert_eq!(held, holds);
            }
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(locate(&place, &notes, &[], true), Location::Nothing);
    // A file of the projects root that no worktree holds is in the reach.
    let b = text(&place.root.join("web").join("b.md"));
    assert!(matches!(locate(&place, &b, &[], true), Location::Loose(_)));
}

/// A remote path whose text is out of the reach is no link, also when a
/// link in it leads into the reach: the engine looks up no such path.
#[test]
fn a_remote_path_out_of_the_reach_by_its_text_is_no_link() {
    let place = place();
    let link = place.outside.join("web-link");
    link_folder(&place.root.join("web"), &link);
    let through = text(&link.join("b.md"));
    assert!(matches!(
        locate(&place, &through, &[], false),
        Location::Loose(_)
    ));
    assert_eq!(locate(&place, &through, &[], true), Location::Nothing);
}

#[test]
fn each_other_path_is_no_link() {
    let place = place();
    let git = place.outside.join(".git");
    std::fs::create_dir(&git).unwrap();
    std::fs::write(git.join("config"), "[core]\n").unwrap();
    for path in [
        text(&place.outside.join("docs")),
        text(&place.outside.join("missing.md")),
        text(&git.join("config")),
        "notes.md".to_owned(),
        "./notes.md".to_owned(),
        "~user/notes.md".to_owned(),
        format!("~/{}", text(&place.outside.join("notes.md"))),
    ] {
        assert_eq!(
            locate(&place, &path, &[], false),
            Location::Nothing,
            "{path}"
        );
    }
}

#[test]
fn a_remote_client_never_locates_in_a_worktree_out_of_its_reach() {
    let place = place();
    let known = vec![open(&place, &place.outside)];
    let notes = text(&place.outside.join("notes.md"));
    assert!(matches!(
        locate(&place, &notes, &known, false),
        Location::Worktree { .. }
    ));
    assert_eq!(locate(&place, &notes, &known, true), Location::Nothing);
}

/// A device that may run terminals reaches a file outside the shared
/// projects, as the terminal itself does: only as a loose file, also in an
/// open worktree out of the reach of the other requests.
#[test]
fn a_device_with_terminals_locates_a_file_out_of_the_shared_projects() {
    let place = place();
    let notes = text(&place.outside.join("notes.md"));
    let known = vec![open(&place, &place.outside)];
    for worktrees in [&[][..], &known] {
        assert!(matches!(
            locate_from(&place, &notes, worktrees, TERMINAL),
            Location::Loose(file) if file.name == "notes.md"
        ));
        assert_eq!(
            locate_from(&place, &notes, worktrees, FILES),
            Location::Nothing
        );
    }
    let api = vec![open(&place, &place.root.join("api"))];
    let entry = text(&place.root.join("api").join("src").join("a.rs"));
    assert!(matches!(
        locate_from(&place, &entry, &api, TERMINAL),
        Location::Worktree { .. }
    ));
}

/// What no device reaches: a folder, a `.git` name, the private folder of
/// the projects root, also through a link to it, a share, and a file on a
/// volume that is not of this computer.
#[test]
fn no_device_locates_an_entry_that_no_request_reaches() {
    let place = place();
    let git = place.outside.join(".git");
    let private = place.root.join(".vvorkflow");
    for folder in [&git, &private] {
        std::fs::create_dir_all(folder).unwrap();
        std::fs::write(folder.join("config"), "x\n").unwrap();
    }
    let link = place.outside.join("private-link");
    link_folder(&private, &link);
    let mut paths = vec![
        text(&place.outside.join("docs")),
        text(&place.outside.join("missing.md")),
        text(&git.join("config")),
        text(&private.join("config")),
        text(&link.join("config")),
    ];
    if cfg!(windows) {
        paths.push(r"\\vvorkflow.invalid\share\notes.md".to_owned());
        paths.push(r"\\.\pipe\vvorkflow".to_owned());
        paths.push(format!("{}:stream", text(&place.outside.join("notes.md"))));
    }
    for path in paths {
        for device in [TERMINAL, FILES] {
            assert_eq!(
                locate_from(&place, &path, &[], device),
                Location::Nothing,
                "{path}"
            );
        }
        assert_eq!(
            locate(&place, &path, &[], false),
            Location::Nothing,
            "{path}"
        );
    }

    struct Away;
    impl vvorkflow_engine::Volumes for Away {
        fn local(&self, _path: &RealPath) -> bool {
            false
        }

        fn local_handle(&self, _handle: vvorkflow_engine::Handle<'_>) -> bool {
            false
        }
    }
    let notes = text(&place.outside.join("notes.md"));
    assert!(matches!(
        locate_from(&place, &notes, &[], TERMINAL),
        Location::Loose(_)
    ));
    place.engine.set_volumes(std::sync::Arc::new(Away));
    assert_eq!(
        locate_from(&place, &notes, &[], TERMINAL),
        Location::Nothing
    );
}

/// A pipe and a device are no files: the engine opens neither, so a lookup
/// of a pipe with no writer ends.
#[cfg(unix)]
#[test]
fn a_pipe_and_a_device_are_no_link() {
    let place = place();
    let pipe = place.outside.join("pipe");
    let status = std::process::Command::new("mkfifo").arg(&pipe).status();
    assert!(status.unwrap().success());
    for path in [text(&pipe), "/dev/null".to_owned()] {
        assert_eq!(
            locate(&place, &path, &[], false),
            Location::Nothing,
            "{path}"
        );
        assert_eq!(
            locate_from(&place, &path, &[], TERMINAL),
            Location::Nothing,
            "{path}"
        );
    }
}

/// The private folder of the projects root is no link, whether or not a
/// worktree that holds it is open.
#[test]
fn the_private_folder_of_the_projects_root_is_no_link() {
    let place = place();
    // A recent workspace makes the private folder.
    place
        .engine
        .open_workspace(OpenWorkspace {
            approve: None,
            watch: None,
            path: text(&place.root.join("api")),
            picked_folder_version: None,
        })
        .unwrap();
    let recent = place
        .root
        .join(".vvorkflow")
        .join("state")
        .join("recent.json");
    assert!(recent.exists());
    let upper = text(
        &place
            .root
            .join(".VVORKFLOW")
            .join("state")
            .join("recent.json"),
    );
    for known in [Vec::new(), vec![open(&place, &place.root)]] {
        for remote in [false, true] {
            for path in [text(&recent), upper.clone()] {
                assert_eq!(
                    locate(&place, &path, &known, remote),
                    Location::Nothing,
                    "{path} {remote}"
                );
            }
        }
    }
}

/// A file that the user saves outside the worktrees from a save dialog of
/// the system is new: it is never written over a file that is there, never
/// in a worktree that the client knows, and only with a name and in a folder
/// that the engine takes (`docs/architecture/files.md`, "Files outside the
/// worktrees").
#[test]
fn a_new_file_outside_the_worktrees_is_made_only_where_the_rules_allow() {
    use vvorkflow_protocol::ErrorCode;
    let place = place();
    let api = open(&place, &place.root.join("api"));
    let path = place.outside.join("untitled.txt");
    let (file, version) = place
        .engine
        .create_loose(&text(&path), "one\n", std::slice::from_ref(&api))
        .unwrap();
    assert_eq!(file.name, "untitled.txt");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "one\n");
    assert_eq!(
        place.engine.read_loose(&file).unwrap().version,
        version.version
    );
    assert!(matches!(
        locate(&place, &text(&path), std::slice::from_ref(&api), false),
        Location::Loose(found) if found == file
    ));

    let again = place
        .engine
        .create_loose(&text(&path), "two\n", &[])
        .unwrap_err();
    assert_eq!(again.code, ErrorCode::Conflict, "{again:?}");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "one\n");

    let inside = place.root.join("api/src/new.rs");
    let refused = place
        .engine
        .create_loose(&text(&inside), "", std::slice::from_ref(&api))
        .unwrap_err();
    assert_eq!(refused.code, ErrorCode::InvalidArgument, "{refused:?}");
    assert!(!inside.exists());

    // The private folder of the projects root is refused also when it is there.
    std::fs::create_dir_all(place.root.join(".vvorkflow")).unwrap();
    let mut others = vec![
        "untitled.txt".to_owned(),
        text(&place.outside.join("missing").join("a.txt")),
        text(&place.outside.join(".git")),
        text(&place.root.join(".vvorkflow").join("a.txt")),
    ];
    if cfg!(windows) {
        others.push(text(&place.outside.join("NUL.txt")));
        others.push(text(&place.outside.join("a:b.txt")));
    }
    for other in others {
        assert!(
            place.engine.create_loose(&other, "", &[]).is_err(),
            "{other}"
        );
    }
}
