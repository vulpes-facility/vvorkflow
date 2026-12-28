//! What a remote client reaches (`docs/architecture/peers.md`, "Shared
//! workspaces"): the projects root, and the workspaces outside it that the
//! owner shared on this computer, with the projects that they showed then,
//! unless the owner hid them.

// A test thread is a caller of the engine, as a thread of the engine process is.
#![allow(clippy::disallowed_methods)]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Barrier};

use vvorkflow_engine::{Engine, Handle, HiddenWorkspaces, RealPath, SharingStatus, Volumes};
use vvorkflow_protocol::{
    CreateProject, DeleteEntry, EngineError, ErrorCode, ForgetWorkspace, ListDirectory,
    ListRecentWorkspaces, OpenFolder, OpenWorkspace, ReadFile, RenameEntry, Request, Response,
    Workspace, WorkspaceSettings, WriteFile, WriteWorkspace,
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
        picked_folder_version: None,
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

    fn set_hidden(&self, _key: &str, _hidden: bool) -> Result<(), String> {
        Err("A fixed list.".to_owned())
    }

    fn reset(&self) -> Result<(), String> {
        Err("A fixed list.".to_owned())
    }
}

/// A list of hidden workspaces in memory, which the owner changes.
#[derive(Default)]
struct Memory(std::sync::Mutex<BTreeSet<String>>);

impl HiddenWorkspaces for Memory {
    fn hidden(&self) -> Result<BTreeSet<String>, String> {
        Ok(self.0.lock().unwrap().clone())
    }

    fn set_hidden(&self, key: &str, hidden: bool) -> Result<(), String> {
        let mut keys = self.0.lock().unwrap();
        if hidden {
            keys.insert(key.to_owned());
        } else {
            keys.remove(key);
        }
        Ok(())
    }

    fn reset(&self) -> Result<(), String> {
        self.0.lock().unwrap().clear();
        Ok(())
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

    fn local_handle(&self, _handle: Handle<'_>) -> bool {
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
    // A copy, a move or a delete of a folder that holds the private folder
    // never takes it along.
    let entry = |from: &str, to: &str| RenameEntry {
        worktree: worktree.clone(),
        from: from.to_owned(),
        to: to.to_owned(),
    };
    denied(remote(
        &place,
        Request::CopyEntry(entry("projects", "copy")),
    ));
    denied(remote(
        &place,
        Request::CopyEntry(entry("projects/.vvorkflow", "copy")),
    ));
    denied(remote(
        &place,
        Request::RenameEntry(entry("projects", "moved")),
    ));
    denied(remote(
        &place,
        Request::DeleteEntry(DeleteEntry {
            worktree: worktree.clone(),
            path: "projects".to_owned(),
        }),
    ));
    assert!(!base.join("copy").exists() && !base.join("moved").exists());
    assert!(place.root.join(".vvorkflow").exists());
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

/// A file of the state folder of the projects root.
fn state_file(place: &Place, name: &str) -> PathBuf {
    place.root.join(".vvorkflow").join("state").join(name)
}

/// The path of the first worktree of a folder that a remote client opens.
fn remote_worktree(place: &Place, path: &Path) -> String {
    match remote_folder(place, path).unwrap() {
        Response::Repository(repository) => repository.worktrees[0].path.clone(),
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_hidden_or_missing_workspace_gives_one_answer_before_any_lookup() {
    let place = place();
    let gone = place.root.join("gone.vvorkflow-workspace");
    let hidden = BTreeSet::from([text(&gone)]);
    place
        .engine
        .set_hidden_workspaces(Arc::new(Hidden(Ok(hidden))));
    // A hidden key that does not exist gets the answer of a hidden one.
    denied(remote_open(&place, &gone));
    let missing = place.root.join("missing.vvorkflow-workspace");
    let refused = remote_open(&place, &missing).unwrap_err();
    assert_eq!(refused.code, ErrorCode::NotFound, "{refused:?}");
    // Out of the reach, a missing key gets the answer of an unshared one.
    denied(remote_open(
        &place,
        &place.one.join("missing.vvorkflow-workspace"),
    ));
    // A folder that is not open has that answer too out of the reach.
    let list = |worktree: &Path| {
        remote(
            &place,
            Request::ListDirectory(ListDirectory {
                worktree: text(worktree),
                path: String::new(),
            }),
        )
        .unwrap_err()
        .message
    };
    assert!(list(&place.two).contains("is not shared"));
    assert!(list(&place.root.join("api")).contains("is not an open folder"));
}

#[test]
fn a_hidden_list_that_cannot_be_read_refuses_a_new_workspace_file_in_the_root() {
    let place = place();
    place
        .engine
        .set_hidden_workspaces(Arc::new(Hidden(Err("unreadable".to_owned()))));
    let file = place.root.join("new.vvorkflow-workspace");
    denied(remote(
        &place,
        Request::WriteWorkspace(WriteWorkspace {
            expected_version: None,
            path: text(&file),
            projects: vec![key(&place.root.join("api"))],
            settings: WorkspaceSettings::default(),
        }),
    ));
    assert!(!file.exists());
}

/// An approval of a workspace that is no longer recent never shares it,
/// also when a change stopped between the two files before a restart.
#[test]
fn an_approval_of_a_workspace_that_is_not_recent_shares_nothing_after_a_restart() {
    let place = place();
    open_here(&place, &place.one, true);
    remote_open(&place, &place.one).unwrap();
    std::fs::write(state_file(&place, "recent.json"), r#"{"workspaces":[]}"#).unwrap();
    let again = Engine::new(&place.root).unwrap();
    let opened = again.handle_remote(
        Request::OpenWorkspace(open_request(&place.one, None)),
        &PEER,
    );
    denied(opened);
    let store = std::fs::read_to_string(state_file(&place, "shared.json")).unwrap();
    assert!(!store.contains("one"), "{store}");
}

#[test]
fn a_store_that_cannot_be_read_shares_nothing_until_the_owner_shares_again() {
    let place = place();
    open_here(&place, &place.one, true);
    remote_folder(&place, &place.one).unwrap();
    std::fs::write(state_file(&place, "shared.json"), "not json").unwrap();
    place.engine.refresh_sharing();
    denied(remote_folder(&place, &place.one));
    open_here(&place, &place.one, true);
    remote_folder(&place, &place.one).unwrap();
}

/// A workspace in the projects root is visible, but its projects outside
/// the root are in the reach only after the owner shares them.
#[test]
fn the_projects_outside_the_root_of_a_root_workspace_need_an_approval() {
    let place = place();
    let file = workspace_file(&place.root, &[&place.one]);
    open_here(&place, &file, false);
    assert!(remote_open(&place, &file).unwrap().projects.is_empty());
    denied(remote_folder(&place, &place.one));

    open_here(&place, &file, true);
    assert_eq!(
        remote_open(&place, &file).unwrap().projects,
        vec![key(&place.one)]
    );
    remote_folder(&place, &place.one).unwrap();
}

/// Local volumes that stop the next check of an open entry, after
/// [`Gate::arm`], until the test lets it go on: the request is then past
/// its admission.
struct Gate {
    armed: AtomicBool,
    reached: Barrier,
}

impl Gate {
    fn new() -> Arc<Gate> {
        Arc::new(Gate {
            armed: AtomicBool::new(false),
            reached: Barrier::new(2),
        })
    }

    fn arm(&self) {
        self.armed.store(true, Ordering::SeqCst);
    }

    /// Waits until the request and the test both reach this point.
    fn meet(&self) {
        self.reached.wait();
    }
}

impl Volumes for Gate {
    fn local(&self, _path: &RealPath) -> bool {
        true
    }

    fn local_handle(&self, _handle: Handle<'_>) -> bool {
        if self.armed.swap(false, Ordering::SeqCst) {
            self.meet();
            self.meet();
        }
        true
    }
}

/// Runs `request` as a remote request that a forget of the workspace comes
/// after, while the request is past its admission, and gives its answer.
fn race_with_forget(
    place: &Place,
    gate: &Gate,
    key: &str,
    request: Request,
) -> Result<Response, EngineError> {
    gate.arm();
    std::thread::scope(|scope| {
        let worker = scope.spawn(|| remote(place, request));
        gate.meet();
        place
            .engine
            .forget_workspace(ForgetWorkspace {
                key: key.to_owned(),
            })
            .unwrap();
        gate.meet();
        worker.join().unwrap()
    })
}

#[test]
fn a_remote_write_past_its_admission_never_lands_after_a_contraction() {
    let place = place();
    let gate = Gate::new();
    place.engine.set_volumes(gate.clone());
    let opened = open_here(&place, &place.one, true);
    let worktree = remote_worktree(&place, &place.one);
    let write = Request::WriteFile(WriteFile {
        worktree,
        path: "new.md".to_owned(),
        text: "late\n".to_owned(),
        expected: None,
    });
    denied(race_with_forget(&place, &gate, &opened.key, write));
    assert!(!place.one.join("new.md").exists());
}

#[test]
fn a_remote_read_past_its_admission_gives_no_answer_after_a_contraction() {
    let place = place();
    let gate = Gate::new();
    place.engine.set_volumes(gate.clone());
    let opened = open_here(&place, &place.one, true);
    let worktree = remote_worktree(&place, &place.one);
    let list = Request::ListDirectory(ListDirectory {
        worktree,
        path: String::new(),
    });
    denied(race_with_forget(&place, &gate, &opened.key, list));
}

/// An engine that takes over makes its policy again, so a remote request
/// that it admitted before fails when the engine before it ended a share.
#[test]
fn a_handover_makes_the_policy_again_and_fails_a_request_past_its_admission() {
    let place = place();
    let opened = open_here(&place, &place.one, true);
    let next = Engine::new(&place.root).unwrap();
    let gate = Gate::new();
    next.set_volumes(gate.clone());
    let worktree = match next
        .handle_remote(
            Request::OpenFolder(OpenFolder {
                path: text(&place.one),
                worktree_root: None,
                approved: Vec::new(),
            }),
            &PEER,
        )
        .unwrap()
    {
        Response::Repository(repository) => repository.worktrees[0].path.clone(),
        other => panic!("{other:?}"),
    };
    gate.arm();
    std::thread::scope(|scope| {
        let worker = scope.spawn(|| {
            next.handle_remote(
                Request::WriteFile(WriteFile {
                    worktree,
                    path: "new.md".to_owned(),
                    text: "late\n".to_owned(),
                    expected: None,
                }),
                &PEER,
            )
        });
        gate.meet();
        // The engine before it ends the share; the claim makes the policy
        // of the next engine again.
        place
            .engine
            .forget_workspace(ForgetWorkspace { key: opened.key })
            .unwrap();
        next.refresh_sharing();
        gate.meet();
        denied(worker.join().unwrap());
    });
    assert!(!place.one.join("new.md").exists());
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

// A remote open of a link that leads nowhere gives the answer of a path out
// of the reach, whether its target exists or not.
#[test]
fn a_remote_open_of_a_link_that_leads_nowhere_tells_nothing_of_its_target() {
    let place = place();
    link_folder(&place.one, &place.root.join("existing"));
    link_folder(&place.two.join("gone"), &place.root.join("dangling"));
    denied(remote_folder(&place, &place.root.join("existing")));
    denied(remote_folder(&place, &place.root.join("dangling")));
    denied(remote_open(&place, &place.root.join("dangling")));
}

/// A hidden key in another letter case hides the workspace, and the policy
/// leaves out its projects too: both use one comparison.
#[test]
fn a_hidden_key_in_another_letter_case_also_hides_the_projects() {
    let place = place();
    open_here(&place, &place.one, true);
    remote_folder(&place, &place.one).unwrap();
    let upper = key(&place.one).to_uppercase();
    place
        .engine
        .set_hidden_workspaces(Arc::new(Hidden(Ok(BTreeSet::from([upper])))));
    denied(remote_open(&place, &place.one));
    denied(remote_folder(&place, &place.one));
}

/// A remote request that a contraction came before makes no project.
#[test]
fn a_stale_admission_makes_no_project() {
    let place = place();
    let opened = open_here(&place, &place.one, true);
    let admission = place.engine.admission();
    place
        .engine
        .forget_workspace(ForgetWorkspace { key: opened.key })
        .unwrap();
    let made = place.engine.handle_admitted(
        Request::CreateProject(CreateProject {
            name: "late".to_owned(),
        }),
        &PEER,
        admission,
    );
    denied(made);
    assert!(!place.root.join("late").exists());
}

/// On a volume of another computer, a remote client reads no workspace
/// file, makes none, and opens no folder, also in the projects root.
#[test]
fn a_network_volume_refuses_workspace_files_and_folders_in_the_root() {
    let place = place();
    let api = place.root.join("api");
    let file = workspace_file(&api, &[&api]);
    place.engine.set_volumes(Arc::new(Network));
    denied(remote_open(&place, &file));
    denied(remote_open(&place, &api));
    let new = api.join("new.vvorkflow-workspace");
    denied(remote(
        &place,
        Request::WriteWorkspace(WriteWorkspace {
            expected_version: None,
            path: text(&new),
            projects: vec![key(&api)],
            settings: WorkspaceSettings::default(),
        }),
    ));
    assert!(!new.exists());
    denied(remote_folder(&place, &api));
}

/// A remote client names a workspace file and its projects by their text
/// in the reach: a link out of the reach that leads into it is refused, and
/// the engine looks it up for no remote client.
#[test]
fn a_remote_text_out_of_the_reach_is_refused_also_through_a_link_into_it() {
    let place = place();
    let api = place.root.join("api");
    let file = workspace_file(&api, &[]);
    let link = place.one.join("into-root");
    link_folder(&api, &link);
    let through = link.join("team.vvorkflow-workspace");
    let current = remote_open(&place, &file).unwrap();
    denied(remote(
        &place,
        Request::WriteWorkspace(WriteWorkspace {
            expected_version: current.version,
            path: text(&through),
            projects: Vec::new(),
            settings: WorkspaceSettings::default(),
        }),
    ));
    // A project of a workspace file in the root, named by a link out of the
    // reach, is left out of the remote list, which then has no version.
    let listing = workspace_file(&place.root, &[&link]);
    let seen = remote_open(&place, &listing).unwrap();
    assert!(seen.projects.is_empty());
    assert_eq!(seen.version, None);
    assert_eq!(open_here(&place, &listing, false).projects, vec![key(&api)]);
}

/// The owner hides a workspace on this computer: the policy contracts, and
/// a show shares it again.
#[test]
fn a_hide_of_the_owner_contracts_and_a_show_shares_again() {
    let place = place();
    place
        .engine
        .set_hidden_workspaces(Arc::new(Memory::default()));
    let opened = open_here(&place, &place.one, true);
    remote_folder(&place, &place.one).unwrap();
    let before = place.contractions.load(Ordering::SeqCst);
    place
        .engine
        .change_hidden(|store| store.set_hidden(&opened.key, true))
        .unwrap();
    assert_eq!(place.contractions.load(Ordering::SeqCst), before + 1);
    denied(remote_open(&place, &place.one));
    denied(remote_folder(&place, &place.one));
    place
        .engine
        .change_hidden(|store| store.set_hidden(&opened.key, false))
        .unwrap();
    assert_eq!(place.contractions.load(Ordering::SeqCst), before + 1);
    remote_open(&place, &place.one).unwrap();
    // An engine with no list refuses a change.
    let other = Engine::new(&place.root).unwrap();
    let refused = other
        .change_hidden(|store| store.set_hidden(&opened.key, true))
        .unwrap_err();
    assert_eq!(refused.code, ErrorCode::FailedPrecondition);
}

/// The owner shares a recent workspace on this computer without an open,
/// and it stays where it is in the recent workspaces.
#[test]
fn the_owner_shares_a_recent_workspace_without_an_open() {
    let place = place();
    open_here(&place, &place.one, false);
    open_here(&place, &place.root.join("api"), false);
    denied(remote_folder(&place, &place.one));
    place.engine.share_recent(&key(&place.one)).unwrap();
    remote_folder(&place, &place.one).unwrap();
    let recent = place.engine.list_recent_workspaces(ListRecentWorkspaces {});
    assert_eq!(recent[0].key, key(&place.root.join("api")));
    let refused = place.engine.share_recent(&key(&place.two)).unwrap_err();
    assert_eq!(refused.code, ErrorCode::NotFound);
}

/// The owner sees what the other devices see of each recent workspace.
#[test]
fn the_sharing_list_tells_what_the_other_devices_see() {
    let place = place();
    let store = Arc::new(Memory::default());
    place.engine.set_hidden_workspaces(store.clone());
    let api = place.root.join("api");
    let listing = workspace_file(&place.root, &[&place.one]);
    open_here(&place, &api, false);
    open_here(&place, &listing, false);
    open_here(&place, &place.one, true);
    open_here(&place, &place.two, false);
    let status = |path: &Path| {
        let list = place.engine.sharing_list();
        assert_eq!(list.problem, None);
        list.workspaces
            .into_iter()
            .find(|entry| entry.key == key(path))
            .unwrap()
            .status
    };
    assert_eq!(status(&api), SharingStatus::Shared);
    assert_eq!(status(&listing), SharingStatus::NotShared);
    assert_eq!(status(&place.one), SharingStatus::Shared);
    assert_eq!(status(&place.two), SharingStatus::NotShared);
    place
        .engine
        .change_hidden(|store| store.set_hidden(&key(&api), true))
        .unwrap();
    assert_eq!(status(&api), SharingStatus::Hidden);

    place
        .engine
        .set_hidden_workspaces(Arc::new(Hidden(Err("unreadable".to_owned()))));
    let list = place.engine.sharing_list();
    assert_eq!(list.problem.as_deref(), Some("unreadable"));
    assert!(
        list.workspaces
            .iter()
            .all(|entry| entry.status == SharingStatus::Hidden)
    );
}
