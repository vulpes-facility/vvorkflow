//! The folder picker of a window on another computer
//! (`docs/architecture/peers.md`, "Remote engine", rule 5, and "Shared
//! workspaces"): a device with no terminal browses and opens the reach of
//! each remote request, and a device that may run terminals browses each
//! folder of a volume of this computer, except the private folder of the
//! projects root, and shares the folder that it picks.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use vvorkflow_engine::{Engine, Grant, Handle, HiddenWorkspaces, MAX_FOLDERS, RealPath, Volumes};
use vvorkflow_protocol::{
    BrowseFolder, EngineError, ErrorCode, FolderListing, OpenFolder, OpenWorkspace, Request,
    Response, Workspace,
};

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
    holds: bool,
}

impl Grant for Device {
    fn terminal(&self) -> bool {
        self.terminal
    }

    fn holds(&self) -> bool {
        self.holds
    }
}

const FILES: Device = Device {
    terminal: false,
    holds: true,
};
const TERMINAL: Device = Device {
    terminal: true,
    holds: true,
};
/// A device whose grant changed while its open ran.
const CHANGED: Device = Device {
    terminal: true,
    holds: false,
};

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

const PEER: [u8; 32] = [7; 32];

fn granted(place: &Place, device: &dyn Grant, request: Request) -> Result<Response, EngineError> {
    place
        .engine
        .handle_granted(request, &PEER, place.engine.admission(), device)
}

fn remote(
    place: &Place,
    device: &dyn Grant,
    request: BrowseFolder,
) -> Result<FolderListing, EngineError> {
    let listing =
        granted(place, device, Request::BrowseFolder(request)).map(|response| match response {
            Response::FolderListing(listing) => listing,
            other => panic!("{other:?}"),
        })?;
    // An answer never offers an open without its stamp.
    assert_eq!(
        listing.can_open,
        listing.folder_version.is_some(),
        "{listing:?}"
    );
    Ok(listing)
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
    assert_eq!(root.key, key(&place.root));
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
    let mut names = vec!["", ".", "..", "api/..", "a/b", "a\0b"];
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
    for index in 0..MAX_FOLDERS {
        std::fs::create_dir_all(many.join(format!("f{index:05}"))).unwrap();
    }
    // A link that does not count after the last folder is not one more.
    link_nowhere(&place.outside.join("gone"), &many.join("zz-gone"));
    let listing = remote(&place, &TERMINAL, browse(Some(&many), None)).unwrap();
    assert_eq!(listing.folders.len(), MAX_FOLDERS);
    assert!(!listing.truncated);
    std::fs::create_dir(many.join("g")).unwrap();
    let listing = remote(&place, &TERMINAL, browse(Some(&many), None)).unwrap();
    assert_eq!(listing.folders.len(), MAX_FOLDERS);
    assert!(listing.truncated);
    assert_eq!(listing.folders[0].name, "f00000");
    assert_eq!(
        listing.folders[MAX_FOLDERS - 1].name,
        format!("f{:05}", MAX_FOLDERS - 1)
    );
}

/// Makes `link` a link to `target`, which does not exist: a junction on
/// Windows.
fn link_nowhere(target: &Path, link: &Path) {
    assert!(!target.exists());
    link_folder(target, link);
}

// A link that leads nowhere gives the answer of a path out of the reach,
// whether its target would be in the reach or not, so no answer tells
// whether the target of a link exists; a missing folder under a folder in
// the reach, also after a link, is not found.
#[test]
fn a_link_that_leads_nowhere_tells_nothing_of_its_target() {
    let place = place();
    let root = &place.root;
    link_nowhere(&place.outside.join("gone"), &root.join("dangling"));
    link_folder(&place.outside.join("inner"), &root.join("existing"));
    link_nowhere(
        &root.join(".vvorkflow").join("gone"),
        &root.join("private-gone"),
    );
    link_nowhere(&root.join("api").join("gone"), &root.join("api-gone"));
    link_folder(&root.join("api"), &root.join("to-api"));
    for device in [&FILES, &TERMINAL] {
        for request in [
            browse(Some(root), Some("dangling")),
            browse(Some(&root.join("dangling")), Some("deeper")),
            browse(Some(root), Some("private-gone")),
            browse(Some(&root.join("private-gone")), Some("deeper")),
            browse(Some(root), Some("api-gone")),
        ] {
            assert_eq!(
                code(remote(&place, device, request)),
                ErrorCode::PermissionDenied
            );
        }
        for request in [
            browse(Some(root), Some("gone")),
            browse(Some(&root.join("to-api")), Some("gone")),
        ] {
            assert_eq!(code(remote(&place, device, request)), ErrorCode::NotFound);
        }
    }
    let existing = browse(Some(root), Some("existing"));
    assert_eq!(
        code(remote(&place, &FILES, existing)),
        ErrorCode::PermissionDenied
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

/// The open of the folder that a browse of `device` read, with `approve`.
fn picked(place: &Place, device: &dyn Grant, path: &Path, approve: bool) -> OpenWorkspace {
    let listing = remote(place, device, browse(Some(path), None)).unwrap();
    OpenWorkspace {
        watch: None,
        path: listing.key,
        approve: approve.then_some(true),
        picked_folder_version: listing.folder_version,
    }
}

fn open(place: &Place, device: &dyn Grant, open: OpenWorkspace) -> Result<Workspace, EngineError> {
    granted(place, device, Request::OpenWorkspace(open)).map(|response| match response {
        Response::Workspace(workspace) => workspace,
        other => panic!("{other:?}"),
    })
}

/// Whether a device with no terminal reaches the files of `path`.
fn files_reach(place: &Place, path: &Path) -> bool {
    let request = Request::OpenFolder(OpenFolder {
        path: path.to_str().unwrap().to_owned(),
        ..OpenFolder::default()
    });
    granted(place, &FILES, request).is_ok()
}

#[test]
fn a_device_that_may_run_terminals_shares_the_folder_that_it_picks() {
    let place = place();
    assert!(!files_reach(&place, &place.outside));
    let request = picked(&place, &TERMINAL, &place.outside, true);
    let workspace = open(&place, &TERMINAL, request).unwrap();
    assert_eq!(workspace.key, key(&place.outside));
    assert_eq!(workspace.file, None);
    assert_eq!(workspace.projects, [key(&place.outside)]);
    // Each device that reads files now reaches the folder, as after a share
    // of the owner.
    assert!(files_reach(&place, &place.outside));
    let listing = remote(&place, &FILES, browse(Some(&place.outside), None)).unwrap();
    assert!(listing.can_open);
    assert!(!listing.shares_on_open);
}

#[test]
fn a_picked_open_that_does_not_share_has_the_reach_of_each_remote_open() {
    let place = place();
    let outside = picked(&place, &TERMINAL, &place.outside, true);
    // With no approve, or from a device with no terminal, or with no grant
    // of the engine process, the open has the ordinary reach.
    let without_approve = OpenWorkspace {
        approve: None,
        ..outside.clone()
    };
    assert_eq!(
        code(open(&place, &TERMINAL, without_approve)),
        ErrorCode::PermissionDenied
    );
    assert_eq!(
        code(open(&place, &FILES, outside.clone())),
        ErrorCode::PermissionDenied
    );
    let refused = place
        .engine
        .handle_remote(Request::OpenWorkspace(outside), &PEER)
        .unwrap_err();
    assert_eq!(refused.code, ErrorCode::PermissionDenied);
    assert!(!files_reach(&place, &place.outside));

    // A folder of the projects root opens for each device.
    let api = place.root.join("api");
    let workspace = open(&place, &FILES, picked(&place, &FILES, &api, false)).unwrap();
    assert_eq!(workspace.key, key(&api));
}

#[test]
fn a_picked_open_refuses_a_changed_folder_a_watch_and_a_file() {
    let place = place();
    let request = picked(&place, &TERMINAL, &place.outside, true);
    let watch = OpenWorkspace {
        watch: Some(true),
        ..request.clone()
    };
    assert_eq!(
        code(open(&place, &TERMINAL, watch)),
        ErrorCode::InvalidArgument
    );
    let other = OpenWorkspace {
        picked_folder_version: Some("0:0".to_owned()),
        ..request.clone()
    };
    assert_eq!(code(open(&place, &TERMINAL, other)), ErrorCode::Conflict);
    // Another folder at the same path is not the folder that the user picked.
    std::fs::rename(&place.outside, place.outside.with_extension("old")).unwrap();
    std::fs::create_dir(&place.outside).unwrap();
    assert_eq!(
        code(open(&place, &TERMINAL, request.clone())),
        ErrorCode::Conflict
    );
    assert!(!files_reach(&place, &place.outside));
    // A workspace file is not a folder, also for the owner.
    let file = place.root.join("team.vvorkflow-workspace");
    std::fs::write(&file, "{\"projects\": []}").unwrap();
    let file_open = OpenWorkspace {
        path: file.to_str().unwrap().to_owned(),
        ..request
    };
    assert_eq!(
        code(open(&place, &TERMINAL, file_open.clone())),
        ErrorCode::InvalidArgument
    );
    let here = place.engine.handle(Request::OpenWorkspace(file_open));
    assert_eq!(code(here), ErrorCode::InvalidArgument);
}

#[test]
fn a_picked_open_shares_nothing_private_hidden_or_after_a_change_of_the_grant() {
    let place = place();
    let request = picked(&place, &TERMINAL, &place.outside, true);
    assert_eq!(
        code(open(&place, &CHANGED, request.clone())),
        ErrorCode::PermissionDenied
    );
    assert!(!files_reach(&place, &place.outside));

    let private = OpenWorkspace {
        path: place.root.join(".vvorkflow").to_str().unwrap().to_owned(),
        ..request.clone()
    };
    assert_eq!(
        code(open(&place, &TERMINAL, private)),
        ErrorCode::PermissionDenied
    );

    place
        .engine
        .set_hidden_workspaces(Arc::new(Hidden(BTreeSet::from([key(&place.outside)]))));
    assert_eq!(
        code(open(&place, &TERMINAL, request)),
        ErrorCode::PermissionDenied
    );
    assert!(!files_reach(&place, &place.outside));
}

// The owner on this computer opens a picked folder with the same checks,
// and shares it with approve.
#[test]
fn the_owner_opens_and_shares_a_picked_folder_with_the_same_checks() {
    let place = place();
    let request = picked(&place, &TERMINAL, &place.outside, true);
    let stale = OpenWorkspace {
        picked_folder_version: Some("0:0".to_owned()),
        ..request.clone()
    };
    assert_eq!(
        code(place.engine.handle(Request::OpenWorkspace(stale))),
        ErrorCode::Conflict
    );
    place
        .engine
        .handle(Request::OpenWorkspace(request))
        .unwrap();
    assert!(files_reach(&place, &place.outside));
}

/// A grant that the test can take away while a request runs.
struct Revocable(Arc<AtomicBool>);

impl Grant for Revocable {
    fn terminal(&self) -> bool {
        true
    }

    fn holds(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// Local volumes that run `act` at the check of the handle number `at`.
struct During {
    calls: AtomicUsize,
    at: usize,
    act: Box<dyn Fn() + Send + Sync>,
}

impl During {
    fn new(at: usize, act: impl Fn() + Send + Sync + 'static) -> Arc<During> {
        Arc::new(During {
            calls: AtomicUsize::new(0),
            at,
            act: Box::new(act),
        })
    }
}

impl Volumes for During {
    fn local(&self, _path: &RealPath) -> bool {
        true
    }

    fn local_handle(&self, _handle: Handle<'_>) -> bool {
        if self.calls.fetch_add(1, Ordering::SeqCst) + 1 == self.at {
            (self.act)();
        }
        true
    }
}

/// The recent workspaces of the engine.
fn recent(place: &Place) -> Vec<String> {
    place
        .engine
        .sharing_list()
        .workspaces
        .into_iter()
        .map(|entry| entry.key)
        .collect()
}

// The grant is checked once, under the lock of the changes, after each check
// of the file system and just before the approval lands: a grant that
// changes during the check of the volume under the lock shares nothing and
// adds no recent workspace.
#[test]
fn a_grant_that_changes_during_the_checks_under_the_lock_shares_nothing() {
    let place = place();
    let holds = Arc::new(AtomicBool::new(true));
    let device = Revocable(Arc::clone(&holds));
    let request = picked(&place, &device, &place.outside, true);
    // The first check of the handle is in the gate, the second one under
    // the lock of the changes.
    place.engine.set_volumes(During::new(2, move || {
        holds.store(false, Ordering::SeqCst);
    }));
    assert_eq!(
        code(open(&place, &device, request)),
        ErrorCode::PermissionDenied
    );
    assert!(recent(&place).is_empty());
    assert!(!files_reach(&place, &place.outside));
}

// The open approves the folder that its checks read: a folder that another
// one replaces at the path after the checks under the lock gives conflict,
// and nothing lands. Windows refuses to move a folder while the open holds
// its handle, so only Unix can replace it then.
#[cfg(unix)]
#[test]
fn a_folder_replaced_after_the_checks_under_the_lock_is_not_approved() {
    let place = place();
    let request = picked(&place, &TERMINAL, &place.outside, true);
    let outside = place.outside.clone();
    place.engine.set_volumes(During::new(2, move || {
        std::fs::rename(&outside, outside.with_extension("old")).unwrap();
        std::fs::create_dir(&outside).unwrap();
    }));
    assert_eq!(code(open(&place, &TERMINAL, request)), ErrorCode::Conflict);
    assert!(recent(&place).is_empty());
    assert!(!files_reach(&place, &place.outside));
}
