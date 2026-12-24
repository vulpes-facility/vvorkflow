//! What a remote client reaches (`docs/architecture/peers.md`, "Shared
//! workspaces"): the projects root, and the workspaces outside it that the
//! owner shared on this computer, with the projects that they showed then,
//! unless the owner hid them.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use vvorkflow_engine::{Engine, HiddenWorkspaces, RealPath, Volumes};
use vvorkflow_protocol::{
    EngineError, ErrorCode, ForgetWorkspace, ListDirectory, ListRecentWorkspaces, OpenFolder,
    OpenWorkspace, ReadFile, Request, Response, Workspace, WorkspaceSettings, WriteWorkspace,
};

const PEER: [u8; 32] = [7; 32];

/// A projects root with the project `api`, and the folders `one` and `two`
/// outside it, in a temporary folder that the test keeps until it ends. The
/// engine counts its contractions.
struct Place {
    _base: tempfile::TempDir,
    root: PathBuf,
    one: PathBuf,
    two: PathBuf,
    engine: Engine,
    contractions: Arc<AtomicUsize>,
}

fn place() -> Place {
    let base = tempfile::tempdir().unwrap();
    let base_path = base.path().canonicalize().unwrap();
    let root = base_path.join("projects");
    let (one, two) = (base_path.join("one"), base_path.join("two"));
    for folder in [root.join("api"), one.clone(), two.clone()] {
        std::fs::create_dir_all(folder).unwrap();
    }
    std::fs::write(one.join("notes.md"), "# one\n").unwrap();
    std::fs::write(two.join("notes.md"), "# two\n").unwrap();
    let engine = Engine::new(&root).unwrap();
    let contractions = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&contractions);
    engine.on_sharing_contracted(move || {
        count.fetch_add(1, Ordering::SeqCst);
    });
    Place {
        _base: base,
        root,
        one,
        two,
        engine,
        contractions,
    }
}

fn text(path: &Path) -> String {
    path.to_str().unwrap().to_owned()
}

fn open_request(path: &Path, approve: Option<bool>) -> OpenWorkspace {
    OpenWorkspace {
        approve,
        watch: None,
        path: text(path),
    }
}

/// Opens a workspace on this computer, and shares it when `share` holds.
fn open_here(place: &Place, path: &Path, share: bool) -> Workspace {
    place
        .engine
        .open_workspace(open_request(path, share.then_some(true)))
        .unwrap()
}

fn remote(place: &Place, request: Request) -> Result<Response, EngineError> {
    place.engine.handle_remote(request, &PEER)
}

fn remote_open(place: &Place, path: &Path) -> Result<Workspace, EngineError> {
    match remote(place, Request::OpenWorkspace(open_request(path, None)))? {
        Response::Workspace(workspace) => Ok(workspace),
        other => panic!("{other:?}"),
    }
}

fn remote_folder(place: &Place, path: &Path) -> Result<Response, EngineError> {
    remote(
        place,
        Request::OpenFolder(OpenFolder {
            path: text(path),
            worktree_root: None,
            approved: Vec::new(),
        }),
    )
}

fn remote_recent(place: &Place) -> Vec<String> {
    match remote(
        place,
        Request::ListRecentWorkspaces(ListRecentWorkspaces {}),
    )
    .unwrap()
    {
        Response::RecentWorkspaces(recent) => recent.into_iter().map(|entry| entry.key).collect(),
        other => panic!("{other:?}"),
    }
}

fn denied<T: std::fmt::Debug>(result: Result<T, EngineError>) {
    let refused = result.unwrap_err();
    assert_eq!(refused.code, ErrorCode::PermissionDenied, "{refused:?}");
}

fn key(path: &Path) -> String {
    RealPath::resolve(path).unwrap().as_str().to_owned()
}

/// A workspace file in `folder` with the projects `projects`.
fn workspace_file(folder: &Path, projects: &[&Path]) -> PathBuf {
    let file = folder.join("team.vvorkflow-workspace");
    let entries: Vec<_> = projects
        .iter()
        .map(|path| serde_json::json!({"path": text(path)}))
        .collect();
    std::fs::write(&file, serde_json::json!({"projects": entries}).to_string()).unwrap();
    file
}

#[test]
fn a_recent_workspace_outside_the_root_stays_unshared_until_the_owner_shares_it() {
    let place = place();
    open_here(&place, &place.one, false);
    denied(remote_open(&place, &place.one));
    denied(remote_folder(&place, &place.one));
    assert!(!remote_recent(&place).contains(&key(&place.one)));

    open_here(&place, &place.one, true);
    let workspace = remote_open(&place, &place.one).unwrap();
    assert_eq!(workspace.projects, vec![key(&place.one)]);
    remote_folder(&place, &place.one).unwrap();
    assert!(remote_recent(&place).contains(&key(&place.one)));
    // The folder of the shared workspace is in the reach; the one beside it
    // is not, with the same answer whether or not a path exists.
    denied(remote_folder(&place, &place.two));
    denied(remote_folder(&place, &place.two.join("missing")));
}

/// A remote client that asks to share gets the answer of any other remote
/// open: its flag shares nothing.
#[test]
fn a_remote_open_never_shares_a_workspace() {
    let place = place();
    open_here(&place, &place.one, false);
    let asked = remote(
        &place,
        Request::OpenWorkspace(open_request(&place.one, Some(true))),
    );
    denied(asked);
    denied(remote_open(&place, &place.one));
    let api = place.root.join("api");
    remote(
        &place,
        Request::OpenWorkspace(open_request(&api, Some(true))),
    )
    .unwrap();
    denied(remote_open(&place, &place.one));
}

#[test]
fn a_shared_workspace_file_shares_only_the_projects_that_it_listed() {
    let place = place();
    let file = workspace_file(&place.one, &[&place.two]);
    open_here(&place, &file, true);

    let workspace = remote_open(&place, &file).unwrap();
    assert_eq!(workspace.projects, vec![key(&place.two)]);
    remote_folder(&place, &place.two).unwrap();
    // The folder of the file is not a project.
    denied(remote_folder(&place, &place.one));
}

#[test]
fn a_workspace_file_that_another_program_changes_is_no_longer_shared() {
    let place = place();
    let file = workspace_file(&place.one, &[&place.two]);
    open_here(&place, &file, true);
    remote_open(&place, &file).unwrap();

    std::thread::sleep(std::time::Duration::from_millis(20));
    workspace_file(&place.one, &[&place.two, &place.root.join("api")]);
    denied(remote_open(&place, &file));
    // The next remote request makes the policy again, which ends the
    // connections of the remote clients.
    denied(remote_folder(&place, &place.two));
    assert!(place.contractions.load(Ordering::SeqCst) >= 1);
}

#[test]
fn a_remote_write_never_adds_a_project_and_keeps_the_workspace_shared() {
    let place = place();
    let file = workspace_file(&place.one, &[&place.two]);
    open_here(&place, &file, true);
    let current = remote_open(&place, &file).unwrap();
    let write = |projects: Vec<String>, version: Option<String>| {
        remote(
            &place,
            Request::WriteWorkspace(WriteWorkspace {
                expected_version: version,
                path: text(&file),
                projects,
                settings: WorkspaceSettings::default(),
            }),
        )
    };

    denied(write(
        vec![key(&place.two), key(&place.one)],
        current.version.clone(),
    ));
    let written = match write(vec![key(&place.two)], current.version).unwrap() {
        Response::Workspace(workspace) => workspace,
        other => panic!("{other:?}"),
    };
    assert_eq!(written.projects, vec![key(&place.two)]);
    remote_open(&place, &file).unwrap();
    remote_folder(&place, &place.two).unwrap();
}

#[test]
fn a_local_write_of_a_shared_workspace_shares_what_the_owner_wrote() {
    let place = place();
    let file = workspace_file(&place.one, &[&place.two]);
    let opened = open_here(&place, &file, true);
    let extra = place.one.join("extra");
    std::fs::create_dir(&extra).unwrap();
    place
        .engine
        .write_workspace(WriteWorkspace {
            expected_version: opened.version,
            path: text(&file),
            projects: vec![key(&place.two), key(&extra)],
            settings: WorkspaceSettings::default(),
        })
        .unwrap();
    remote_open(&place, &file).unwrap();
    remote_folder(&place, &extra).unwrap();
}

#[test]
fn a_forgotten_workspace_is_no_longer_shared_and_the_connections_end() {
    let place = place();
    let opened = open_here(&place, &place.one, true);
    remote_folder(&place, &place.one).unwrap();
    let before = place.contractions.load(Ordering::SeqCst);
    place
        .engine
        .forget_workspace(ForgetWorkspace { key: opened.key })
        .unwrap();
    assert_eq!(place.contractions.load(Ordering::SeqCst), before + 1);
    denied(remote_folder(&place, &place.one));
}

/// The hidden workspaces of a test.
struct Hidden(Result<BTreeSet<String>, String>);

impl HiddenWorkspaces for Hidden {
    fn hidden(&self) -> Result<BTreeSet<String>, String> {
        self.0.clone()
    }
}

#[test]
fn a_hidden_workspace_is_refused_also_in_the_root_but_its_files_stay_shared() {
    let place = place();
    let api = place.root.join("api");
    open_here(&place, &api, false);
    open_here(&place, &place.one, true);
    let hidden = BTreeSet::from([key(&api), key(&place.one)]);
    place
        .engine
        .set_hidden_workspaces(Arc::new(Hidden(Ok(hidden))));
    assert!(place.contractions.load(Ordering::SeqCst) >= 1);

    denied(remote_open(&place, &api));
    denied(remote_open(&place, &place.one));
    assert!(remote_recent(&place).is_empty());
    // Hiding hides the workspace: a folder of the projects root stays in the
    // reach, and the projects of a hidden workspace outside it leave it.
    remote_folder(&place, &api).unwrap();
    denied(remote_folder(&place, &place.one));
}

#[test]
fn a_hidden_list_that_cannot_be_read_hides_each_workspace() {
    let place = place();
    let api = place.root.join("api");
    open_here(&place, &api, false);
    place
        .engine
        .set_hidden_workspaces(Arc::new(Hidden(Err("unreadable".to_owned()))));
    denied(remote_open(&place, &api));
    assert!(remote_recent(&place).is_empty());
}

/// Volumes that are all network shares.
struct Network;

impl Volumes for Network {
    fn local(&self, _path: &RealPath) -> bool {
        false
    }
}

#[test]
fn a_workspace_on_a_network_volume_is_not_shared() {
    let place = place();
    place.engine.set_volumes(Arc::new(Network));
    open_here(&place, &place.one, true);
    denied(remote_open(&place, &place.one));
    denied(remote_folder(&place, &place.one));
}

#[test]
fn a_shared_folder_that_holds_the_projects_root_keeps_the_private_folder() {
    let place = place();
    let base = place.root.parent().unwrap().to_owned();
    // A recent workspace makes the private folder of the projects root.
    open_here(&place, &place.root.join("api"), false);
    open_here(&place, &base, true);
    let worktree = match remote_folder(&place, &base).unwrap() {
        Response::Repository(repository) => repository.worktrees[0].path.clone(),
        other => panic!("{other:?}"),
    };
    remote(
        &place,
        Request::ListDirectory(ListDirectory {
            worktree: worktree.clone(),
            path: "projects".to_owned(),
        }),
    )
    .unwrap();
    for path in [
        "projects/.vvorkflow/state/recent.json",
        "projects/.VVORKFLOW/state/recent.json",
    ] {
        denied(remote(
            &place,
            Request::ReadFile(ReadFile {
                worktree: worktree.clone(),
                path: path.to_owned(),
            }),
        ));
    }
}

#[test]
fn a_project_folder_that_another_folder_replaces_leaves_the_reach_alone() {
    let place = place();
    let extra = place.one.join("extra");
    std::fs::create_dir(&extra).unwrap();
    let file = workspace_file(&place.one, &[&place.two, &extra]);
    open_here(&place, &file, true);
    // An open root holds its folder on Windows, so the folder changes before
    // a remote client opens it.
    // The new folder exists before the old one goes, so that it never
    // reuses the identity of the old one.
    let new = place.one.join("extra-new");
    std::fs::create_dir(&new).unwrap();
    std::fs::remove_dir(&extra).unwrap();
    std::fs::rename(&new, &extra).unwrap();
    denied(remote_folder(&place, &extra));
    // The next request makes the policy again: the workspace and its other
    // project stay shared.
    remote_folder(&place, &place.two).unwrap();
    assert!(place.contractions.load(Ordering::SeqCst) >= 1);
    remote_open(&place, &file).unwrap();
    denied(remote_folder(&place, &extra));
}
