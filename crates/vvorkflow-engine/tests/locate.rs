//! Where the path of a link is (`docs/architecture/files.md`, "Paths of
//! links"): an entry of an open worktree, a loose file outside them, or no
//! link, and for a remote client only in its reach.

use std::path::{Path, PathBuf};

use vvorkflow_engine::locate::Location;
use vvorkflow_engine::{Engine, Grant, RealPath};
use vvorkflow_protocol::{EntryKind, LocateBase, LocateEntry, OpenFolder, OpenWorkspace};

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
        find(place, terminal(&[]), path, worktrees, None)
    }
}

/// The base of a path of a terminal whose shell reported the first folder,
/// and whose session started in the second one.
fn terminal(folders: &[&Path]) -> LocateBase {
    LocateBase::Terminal {
        reported: folders.first().map(|folder| text(folder)),
        session: None,
        started: folders.get(1).map(|folder| text(folder)),
    }
}

fn find(
    place: &Place,
    base: LocateBase,
    path: &str,
    worktrees: &[String],
    grant: Option<&dyn Grant>,
) -> Location {
    let request = LocateEntry {
        base,
        paths: vec![path.to_owned()],
        worktrees: worktrees.to_vec(),
        outside: true,
    };
    let mut found = place.engine.locate_entries(&request, grant).unwrap();
    assert_eq!(found.len(), 1);
    found.remove(0)
}

/// Locates `path` as a request of the remote device `device`.
fn locate_from(place: &Place, path: &str, worktrees: &[String], device: Device) -> Location {
    let engine = &place.engine;
    engine.admitted(engine.admission(), || {
        find(place, terminal(&[]), path, worktrees, Some(&device))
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

fn entry(worktree: &Path, path: &str) -> Location {
    Location::Worktree {
        worktree: real(worktree),
        path: path.to_owned(),
        entry: if worktree.join(path).is_dir() {
            EntryKind::Folder
        } else {
            EntryKind::File
        },
    }
}

/// A relative path of a terminal starts in the folder of its shell, and the
/// deepest open worktree that holds the entry has it.
#[test]
fn a_relative_path_of_a_terminal_starts_in_its_folder() {
    let place = place();
    let (api, web) = (place.root.join("api"), place.root.join("web"));
    std::fs::create_dir_all(api.join("nested")).unwrap();
    std::fs::write(api.join("nested/c.rs"), "").unwrap();
    let mut known = vec![open(&place, &api), open(&place, &web)];
    let src = api.join("src");
    let from = |folder: &Path, path: &str, known: &[String]| {
        find(&place, terminal(&[folder]), path, known, None)
    };
    for (folder, path, found) in [
        (&api, "src/a.rs", entry(&api, "src/a.rs")),
        (&api, "./src/../src/a.rs", entry(&api, "src/a.rs")),
        (&api, "src", entry(&api, "src")),
        (&src, "a.rs", entry(&api, "src/a.rs")),
        (&src, "../../web/b.md", entry(&web, "b.md")),
        (&api, "nested/c.rs", entry(&api, "nested/c.rs")),
    ] {
        assert_eq!(from(folder, path, &known), found, "{path}");
    }
    assert!(matches!(
        from(&api, "../../outside/notes.md", &known),
        Location::Loose(file) if file.name == "notes.md"
    ));
    known.push(open(&place, &api.join("nested")));
    assert_eq!(
        from(&api, "nested/c.rs", &known),
        entry(&api.join("nested"), "c.rs")
    );
    // With no folder, and from a folder that is no path of this system, a
    // relative path is no link.
    for base in [terminal(&[]), terminal(&[Path::new("api")])] {
        assert_eq!(
            find(&place, base, "src/a.rs", &known, None),
            Location::Nothing
        );
    }
    // Windows compares the names of a path without case, and the entry has
    // the name on the disk.
    #[cfg(windows)]
    {
        assert_eq!(from(&api, r"SRC\A.rs", &known), entry(&api, "src/a.rs"));
        let upper = text(&src.join("a.rs")).to_uppercase();
        assert_eq!(from(&api, &upper, &known), entry(&api, "src/a.rs"));
        let plain = upper.trim_start_matches(r"\\?\").replace('\\', "/");
        assert_eq!(from(&api, &plain, &known), entry(&api, "src/a.rs"));
        for path in [r"C:a.rs", r"\\server\share\a.rs"] {
            assert_eq!(from(&api, path, &known), Location::Nothing, "{path}");
        }
    }
}

/// A folder that a shell reported long ago hides no file: the next folder
/// gets its turn, and a path that is nowhere is missing in the first one.
#[test]
fn a_relative_path_tries_the_next_folder() {
    let place = place();
    let (api, web) = (place.root.join("api"), place.root.join("web"));
    let known = vec![open(&place, &api), open(&place, &web)];
    let from = |folders: &[&Path], path: &str| find(&place, terminal(folders), path, &known, None);
    assert_eq!(from(&[&web, &api], "src/a.rs"), entry(&api, "src/a.rs"));
    let gone = place.root.join("gone");
    assert_eq!(from(&[&gone, &api], "src/a.rs"), entry(&api, "src/a.rs"));
    assert_eq!(
        from(&[&web, &api], "src/new.rs"),
        Location::Missing {
            worktree: real(&web),
            path: "src/new.rs".to_owned(),
        }
    );
}

/// The engine reads the folder of the foreground process of a session, after
/// the folder that the shell reported, and only for a client that may run
/// terminals.
#[cfg(unix)]
#[test]
fn a_relative_path_starts_in_the_folder_of_the_foreground_process() {
    use std::time::{Duration, Instant};
    let place = place();
    let api = place.root.join("api");
    let known = vec![open(&place, &api)];
    let profile = vvorkflow_protocol::TerminalProfile {
        name: "sh".into(),
        program: "/bin/sh".into(),
        arguments: vec!["-c".into(), "cd src && exec sleep 60".into()],
        default: false,
    };
    let sessions = place.engine.sessions();
    let session = sessions.create(&api, 80, 24, &profile, None).unwrap();
    let base = || LocateBase::Terminal {
        reported: None,
        session: Some(session.id.clone()),
        started: Some(text(&api)),
    };
    let file = |grant: Option<&dyn Grant>| find(&place, base(), "a.rs", &known, grant);
    let deadline = Instant::now() + Duration::from_secs(20);
    while file(None) != entry(&api, "src/a.rs") {
        assert!(Instant::now() < deadline, "{:?}", file(None));
        std::thread::sleep(Duration::from_millis(50));
    }
    let remote = |device: Device| {
        place
            .engine
            .admitted(place.engine.admission(), || file(Some(&device)))
    };
    assert_eq!(remote(TERMINAL), entry(&api, "src/a.rs"));
    // The folder where the session started is the next one.
    let missing = Location::Missing {
        worktree: real(&api),
        path: "a.rs".to_owned(),
    };
    assert_eq!(remote(FILES), missing);
    sessions.get(&session.id).unwrap().kill();
    // A session that ended has no process, and gives no error.
    while file(None) != missing {
        assert!(Instant::now() < deadline, "{:?}", file(None));
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// macOS finds a name in each form of Unicode, and the engine gives the form
/// of the disk, also for the worktree itself. The other systems find only the
/// form of the disk, so the terminal asks for both.
#[test]
fn a_name_in_the_other_form_of_unicode_is_the_same_entry_only_on_macos() {
    let place = place();
    let composed = "\u{AC00}";
    let decomposed = "\u{1100}\u{1161}";
    for (index, (disk, other)) in [(composed, decomposed), (decomposed, composed)]
        .into_iter()
        .enumerate()
    {
        let parent = place.root.join(format!("forms-{index}"));
        let folder = parent.join(disk);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join(format!("{disk}.md")), "a").unwrap();
        let known = vec![open(&place, &folder)];
        let path = format!("{disk}.md");
        let ask = |form: &str| {
            let full = parent.join(form).join(format!("{form}.md"));
            locate(&place, &text(&full), &known, false)
        };
        assert_eq!(ask(disk), entry(&folder, &path));
        if cfg!(target_os = "macos") {
            assert_eq!(ask(other), entry(&folder, &path));
        } else {
            assert_eq!(ask(other), Location::Nothing);
        }
    }
}

/// A path of a document starts in its folder, or in its worktree after a `/`,
/// and finds the files outside the worktrees only for a link of a click.
#[test]
fn a_path_of_a_document_starts_in_its_folder_or_in_its_worktree() {
    let place = place();
    let (api, web) = (place.root.join("api"), place.root.join("web"));
    std::fs::write(api.join("src/guide.md"), "").unwrap();
    let known = vec![open(&place, &api), open(&place, &web)];
    let base = |worktree: &str| LocateBase::Document {
        worktree: worktree.to_owned(),
        path: "src/guide.md".to_owned(),
    };
    for (path, found) in [
        ("a.rs", entry(&api, "src/a.rs")),
        ("./../src/a.rs", entry(&api, "src/a.rs")),
        ("/src/a.rs", entry(&api, "src/a.rs")),
        (r"..\src\a.rs", entry(&api, "src/a.rs")),
        ("..", entry(&api, "")),
        ("../../web/b.md", entry(&web, "b.md")),
        (
            "img/new.png",
            Location::Missing {
                worktree: real(&api),
                path: "src/img/new.png".to_owned(),
            },
        ),
        ("../../gone.md", Location::Nothing),
        (
            "~/notes.md",
            Location::Missing {
                worktree: real(&api),
                path: "src/~/notes.md".to_owned(),
            },
        ),
    ] {
        assert_eq!(
            find(&place, base(&known[0]), path, &known, None),
            found,
            "{path}"
        );
    }
    let outside = |outside: bool, grant: Option<&dyn Grant>| {
        let request = LocateEntry {
            base: base(&known[0]),
            paths: vec!["../../../outside/notes.md".to_owned()],
            worktrees: known.clone(),
            outside,
        };
        place
            .engine
            .locate_entries(&request, grant)
            .unwrap()
            .remove(0)
    };
    assert!(matches!(outside(true, None), Location::Loose(_)));
    assert_eq!(outside(false, None), Location::Nothing);
    // A document of a worktree that the client does not know has no folder.
    assert_eq!(
        find(&place, base(&known[0]), "a.rs", &known[1..], None),
        Location::Nothing
    );
}

/// A path is missing only in an open worktree: a link that leads out of it
/// to nothing, a place that the engine keeps, and each path outside the
/// worktrees give the one answer.
#[test]
fn a_path_is_missing_only_in_an_open_worktree() {
    let place = place();
    let api = place.root.join("api");
    let known = vec![open(&place, &api)];
    link_folder(&place.outside, &api.join("out"));
    for remote in [false, true] {
        let at = |path: &str| locate(&place, &text(&api.join(path)), &known, remote);
        assert_eq!(
            at("new"),
            Location::Missing {
                worktree: real(&api),
                path: "new".to_owned(),
            }
        );
        for path in ["out", ".git"] {
            assert_eq!(at(path).clone(), Location::Nothing, "{path}");
        }
        let gone = text(&place.outside.join("gone.md"));
        assert_eq!(locate(&place, &gone, &known, remote), Location::Nothing);
        let gone = text(&api.join("out").join("gone.md"));
        assert_eq!(locate(&place, &gone, &known, remote), Location::Nothing);
        let gone = text(&place.root.join("web").join("gone.md"));
        assert_eq!(locate(&place, &gone, &known, remote), Location::Nothing);
    }
}

#[test]
fn a_request_has_a_limit_of_paths_and_of_the_length_of_each_one() {
    use vvorkflow_protocol::ErrorCode;
    let place = place();
    let ask = |paths: Vec<String>| {
        place.engine.locate_entries(
            &LocateEntry {
                base: terminal(&[]),
                paths,
                worktrees: Vec::new(),
                outside: true,
            },
            None,
        )
    };
    let notes = text(&place.outside.join("notes.md"));
    let found = ask(vec![notes.clone(); LocateEntry::PATHS]).unwrap();
    assert_eq!(found.len(), LocateEntry::PATHS);
    assert!(
        found
            .iter()
            .all(|found| matches!(found, Location::Loose(_)))
    );
    // A long path is no link, and the other paths keep their answers.
    let long = "a/".repeat(LocateEntry::PATH_BYTES);
    let found = ask(vec![long, notes.clone()]).unwrap();
    assert_eq!(found[0], Location::Nothing);
    assert!(matches!(found[1], Location::Loose(_)));
    let refused = ask(vec![notes; LocateEntry::PATHS + 1]).unwrap_err();
    assert_eq!(refused.code, ErrorCode::InvalidArgument);
}
