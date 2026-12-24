//! Where a path that a terminal names is (`docs/architecture/terminals.md`,
//! "Links"): an entry of an open worktree, a loose file outside them, or no
//! link, and for a remote client only in its reach.

use std::path::{Path, PathBuf};

use vvorkflow_engine::locate::Location;
use vvorkflow_engine::{Engine, RealPath};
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

fn open(place: &Place, folder: &Path) {
    place
        .engine
        .open_folder(OpenFolder {
            path: text(folder),
            worktree_root: None,
            approved: Vec::new(),
        })
        .unwrap();
}

fn real(path: &Path) -> RealPath {
    RealPath::resolve(path).unwrap()
}

#[test]
fn an_entry_of_an_open_worktree_is_its_path_in_the_worktree() {
    let place = place();
    let api = place.root.join("api");
    open(&place, &api);
    for remote in [false, true] {
        assert_eq!(
            place
                .engine
                .locate_entry(&text(&api.join("src").join("a.rs")), remote),
            Location::Worktree {
                worktree: real(&api),
                path: "src/a.rs".to_owned(),
                entry: EntryKind::File,
            }
        );
        assert_eq!(
            place.engine.locate_entry(&text(&api.join("src")), remote),
            Location::Worktree {
                worktree: real(&api),
                path: "src".to_owned(),
                entry: EntryKind::Folder,
            }
        );
    }
}

#[test]
fn a_file_outside_the_worktrees_is_loose_only_in_the_reach() {
    let place = place();
    let notes = text(&place.outside.join("notes.md"));
    match place.engine.locate_entry(&notes, false) {
        Location::Loose(file) => {
            assert_eq!(file.name, "notes.md");
            assert!(place.engine.loose_file_holds(&file, false));
            assert!(!place.engine.loose_file_holds(&file, true));
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(place.engine.locate_entry(&notes, true), Location::Nothing);
    // A file of the projects root that no worktree holds is in the reach.
    let b = text(&place.root.join("web").join("b.md"));
    assert!(matches!(
        place.engine.locate_entry(&b, true),
        Location::Loose(_)
    ));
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
    ] {
        assert_eq!(
            place.engine.locate_entry(&path, false),
            Location::Nothing,
            "{path}"
        );
    }
}

#[test]
fn a_remote_client_never_locates_in_a_worktree_out_of_its_reach() {
    let place = place();
    open(&place, &place.outside);
    let notes = text(&place.outside.join("notes.md"));
    assert!(matches!(
        place.engine.locate_entry(&notes, false),
        Location::Worktree { .. }
    ));
    assert_eq!(place.engine.locate_entry(&notes, true), Location::Nothing);
}

#[test]
fn the_private_folder_of_the_projects_root_is_no_link() {
    let place = place();
    // A recent workspace makes the private folder.
    place
        .engine
        .open_workspace(OpenWorkspace {
            watch: None,
            path: text(&place.root.join("api")),
        })
        .unwrap();
    open(&place, &place.root);
    let recent = place
        .root
        .join(".vvorkflow")
        .join("state")
        .join("recent.json");
    assert!(recent.exists());
    for remote in [false, true] {
        assert_eq!(
            place.engine.locate_entry(&text(&recent), remote),
            Location::Nothing
        );
    }
}
