//! The folder picker of a window on another computer
//! (`docs/architecture/peers.md`, "Remote engine", rule 5): a device with no
//! terminal browses the reach of each remote request, and a device that may
//! run terminals browses each folder of a volume of this computer, except
//! the private folder of the projects root.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use vvorkflow_engine::{Engine, Grant, Handle, HiddenWorkspaces, MAX_FOLDERS, RealPath, Volumes};
use vvorkflow_protocol::{BrowseFolder, EngineError, ErrorCode, FolderListing, Request, Response};

/// A projects root with the projects `api` and `web` and its private
/// folder, and the folder `outside` with `outside/inner` next to it.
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
    for folder in [
        root.join("api"),
        root.join("web"),
        root.join(".vvorkflow").join("state"),
        outside.join("inner"),
    ] {
        std::fs::create_dir_all(folder).unwrap();
    }
    std::fs::write(root.join("notes.md"), "# notes\n").unwrap();
    let engine = Engine::new(&root).unwrap();
    Place {
        _base: base,
        root,
        outside,
        engine,
    }
}

/// The grant of a test device.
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

const FILES: Device = Device { terminal: false };
const TERMINAL: Device = Device { terminal: true };

fn key(path: &Path) -> String {
    RealPath::resolve(path).unwrap().as_str().to_owned()
}

/// The path of an answer: on Windows the plain form of the real path.
fn shown(path: &Path) -> String {
    let real = RealPath::resolve(path).unwrap();
    let plain = vvorkflow_engine::paths::external(real.as_path());
    let text = plain.to_str().unwrap().to_owned();
    assert!(!text.starts_with(r"\\?\"), "{text}");
    text
}

fn browse(path: Option<&Path>, child: Option<&str>) -> BrowseFolder {
    BrowseFolder {
        path: path.map(|path| path.to_str().unwrap().to_owned()),
        child: child.map(str::to_owned),
    }
}

fn remote(
    place: &Place,
    device: &Device,
    request: BrowseFolder,
) -> Result<FolderListing, EngineError> {
    place
        .engine
        .browse_remote(&request, place.engine.admission(), device)
}

fn names(listing: &FolderListing) -> Vec<&str> {
    listing
        .folders
        .iter()
        .map(|row| row.name.as_str())
        .collect()
}

fn code<T: std::fmt::Debug>(result: Result<T, EngineError>) -> ErrorCode {
    result.unwrap_err().code
}

#[test]
fn a_device_with_no_terminal_browses_the_projects_root_and_no_folder_above_it() {
    let place = place();
    let root = remote(&place, &FILES, browse(None, None)).unwrap();
    assert_eq!(root.path, shown(&place.root));
    assert_eq!(root.parent, None);
    // Folders only, out of the private folder.
    assert_eq!(names(&root), ["api", "web"]);
    assert_eq!(
        root.folders[0].path,
        format!("{}{}api", root.path, std::path::MAIN_SEPARATOR)
    );
    assert!(!root.truncated);

    let api = remote(&place, &FILES, browse(Some(&place.root), Some("api"))).unwrap();
    assert_eq!(api.path, shown(&place.root.join("api")));
    assert_eq!(api.parent.as_deref(), Some(root.path.as_str()));
    assert!(api.can_open);
    assert!(!api.shares_on_open);
    assert!(api.folder_version.is_some());

    // A folder out of the reach, a missing one out of it and the private
    // folder give one answer; a missing folder in the reach is not found.
    for request in [
        browse(Some(&place.outside), None),
        browse(Some(&place.outside.join("gone")), None),
        browse(Some(&place.root.join(".vvorkflow")), None),
        browse(Some(&place.root), Some(".vvorkflow")),
        browse(Some(&place.root.join(".VVORKFLOW").join("state")), None),
    ] {
        assert_eq!(
            code(remote(&place, &FILES, request)),
            ErrorCode::PermissionDenied
        );
    }
    assert_eq!(
        code(remote(
            &place,
            &FILES,
            browse(Some(&place.root), Some("gone"))
        )),
        ErrorCode::NotFound
    );
}

#[test]
fn a_device_that_may_run_terminals_browses_each_folder_but_the_private_one() {
    let place = place();
    let outside = remote(&place, &TERMINAL, browse(Some(&place.outside), None)).unwrap();
    assert_eq!(names(&outside), ["inner"]);
    assert!(outside.parent.is_some());
    // An open from the picker shares a folder out of the projects root.
    assert!(outside.can_open);
    assert!(outside.shares_on_open);
    assert!(outside.folder_version.is_some());
    let api = remote(&place, &TERMINAL, browse(Some(&place.root), Some("api"))).unwrap();
    assert!(api.can_open);
    assert!(!api.shares_on_open);

    let root = remote(&place, &TERMINAL, browse(None, None)).unwrap();
    assert_eq!(names(&root), ["api", "web"]);
    for request in [
        browse(Some(&place.root.join(".vvorkflow")), None),
        browse(Some(&place.root), Some(".vvorkflow")),
    ] {
        assert_eq!(
            code(remote(&place, &TERMINAL, request)),
            ErrorCode::PermissionDenied
        );
    }
    // The owner on this computer reads each folder.
    let Response::FolderListing(here) = place
        .engine
        .handle(Request::BrowseFolder(browse(Some(&place.outside), None)))
        .unwrap()
    else {
        unreachable!()
    };
    assert_eq!(here.path, outside.path);
}

#[test]
fn a_child_is_one_name_and_a_path_is_an_absolute_folder() {
    let place = place();
    let mut names = vec!["", ".", "..", "api/..", "a/b"];
    if cfg!(windows) {
        names.extend([r"a\b", "C:", "api:stream", "api.", "api ", "NUL"]);
    }
    for name in names {
        let result = remote(&place, &TERMINAL, browse(Some(&place.root), Some(name)));
        assert_eq!(code(result), ErrorCode::InvalidArgument, "{name:?}");
    }
    for request in [
        BrowseFolder {
            path: Some("projects".into()),
            child: None,
        },
        browse(Some(&place.root.join("notes.md")), None),
    ] {
        assert_eq!(
            code(remote(&place, &TERMINAL, request)),
            ErrorCode::InvalidArgument
        );
    }
}

/// The hidden workspaces of a test.
struct Hidden(BTreeSet<String>);

impl HiddenWorkspaces for Hidden {
    fn hidden(&self) -> Result<BTreeSet<String>, String> {
        Ok(self.0.clone())
    }

    fn set_hidden(&self, _key: &str, _hidden: bool) -> Result<(), String> {
        Err("A fixed list.".to_owned())
    }

    fn reset(&self) -> Result<(), String> {
        Err("A fixed list.".to_owned())
    }
}

// Hiding hides the workspace, not the files: a hidden folder is still
// browsed, and does not open from the picker, in any letter case.
#[test]
fn a_hidden_workspace_is_browsed_but_does_not_open() {
    let place = place();
    let hidden = [key(&place.root.join("api")), key(&place.outside)].map(|key| key.to_uppercase());
    place
        .engine
        .set_hidden_workspaces(Arc::new(Hidden(BTreeSet::from(hidden))));
    for (device, path) in [
        (&FILES, place.root.join("api")),
        (&TERMINAL, place.root.join("api")),
        (&TERMINAL, place.outside.clone()),
    ] {
        let listing = remote(&place, device, browse(Some(&path), None)).unwrap();
        assert!(!listing.can_open);
        assert!(!listing.shares_on_open);
        assert!(listing.folder_version.is_none());
        assert!(listing.reason.is_some());
    }
}

/// Volumes that are all network shares.
struct Network;

impl Volumes for Network {
    fn local(&self, _path: &RealPath) -> bool {
        false
    }

    fn local_handle(&self, _handle: Handle<'_>) -> bool {
        false
    }
}

#[test]
fn a_remote_device_browses_no_folder_on_a_network_volume() {
    let place = place();
    // A share is refused by its text, before any lookup.
    #[cfg(windows)]
    for device in [&FILES, &TERMINAL] {
        for share in [r"\\localhost\nothing\x", r"\\?\UNC\localhost\nothing\x"] {
            let request = BrowseFolder {
                path: Some(share.to_owned()),
                child: None,
            };
            assert_eq!(
                code(remote(&place, device, request)),
                ErrorCode::PermissionDenied
            );
        }
    }
    place.engine.set_volumes(Arc::new(Network));
    for device in [&FILES, &TERMINAL] {
        assert_eq!(
            code(remote(&place, device, browse(None, None))),
            ErrorCode::PermissionDenied
        );
    }
}

#[test]
fn a_large_folder_gives_its_first_folders_by_name_and_tells_that_it_has_more() {
    let place = place();
    let many = place.outside.join("many");
    for index in 0..=MAX_FOLDERS {
        std::fs::create_dir_all(many.join(format!("f{index:05}"))).unwrap();
    }
    let listing = remote(&place, &TERMINAL, browse(Some(&many), None)).unwrap();
    assert_eq!(listing.folders.len(), MAX_FOLDERS);
    assert!(listing.truncated);
    assert_eq!(listing.folders[0].name, "f00000");
    assert_eq!(
        listing.folders[MAX_FOLDERS - 1].name,
        format!("f{:05}", MAX_FOLDERS - 1)
    );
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

// A link counts only when it leads to a folder that the device reaches, so
// that no answer names a link that leads out of the reach.
#[test]
fn a_link_counts_only_when_it_leads_into_the_reach() {
    let place = place();
    link_folder(&place.outside, &place.root.join("out"));
    link_folder(&place.root.join("api"), &place.root.join("to-api"));
    link_folder(
        &place.root.join(".vvorkflow"),
        &place.outside.join("private"),
    );
    // A link to a file is no folder.
    #[cfg(unix)]
    std::os::unix::fs::symlink(place.root.join("notes.md"), place.root.join("to-notes")).unwrap();

    let root = remote(&place, &FILES, browse(None, None)).unwrap();
    assert_eq!(names(&root), ["api", "to-api", "web"]);
    assert!(root.folders[1].link);
    // Out of the reach after a link, a missing folder gives the same answer
    // as one that exists.
    for request in [
        browse(Some(&place.root), Some("out")),
        browse(Some(&place.root.join("out")), Some("inner")),
        browse(Some(&place.root.join("out")), Some("gone")),
    ] {
        assert_eq!(
            code(remote(&place, &FILES, request)),
            ErrorCode::PermissionDenied
        );
    }

    let root = remote(&place, &TERMINAL, browse(None, None)).unwrap();
    assert_eq!(names(&root), ["api", "out", "to-api", "web"]);
    let outside = remote(&place, &TERMINAL, browse(Some(&place.outside), None)).unwrap();
    assert_eq!(names(&outside), ["inner"]);
    assert_eq!(
        code(remote(
            &place,
            &TERMINAL,
            browse(Some(&place.outside), Some("private"))
        )),
        ErrorCode::PermissionDenied
    );
}

#[test]
fn a_remote_browse_with_no_grant_of_the_engine_process_reaches_as_little_as_a_device_with_no_terminal()
 {
    let place = place();
    let request = Request::BrowseFolder(browse(Some(&place.outside), None));
    let refused = place.engine.handle_remote(request, &[7; 32]).unwrap_err();
    assert_eq!(refused.code, ErrorCode::PermissionDenied);
}
