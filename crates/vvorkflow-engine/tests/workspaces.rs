//! The workspaces of the engine (`docs/architecture.md`, "Workspaces"): a
//! folder or a workspace file opens as a workspace, a workspace file keeps
//! its projects relative to its folder, the engine keeps the state of the
//! tabs and the recent workspaces in the projects root, a remote client
//! reaches only the workspaces in the projects root, and a session keeps the
//! key of its workspace.

// A test thread is a caller of the engine, as a thread of the engine process is.
#![allow(clippy::disallowed_methods)]

use std::path::{Path, PathBuf};

use serde_json::json;
use vvorkflow_engine::Engine;
use vvorkflow_protocol::{
    CreateSession, ErrorCode, ForgetWorkspace, ListProjects, ListRecentWorkspaces, ListSessions,
    OpenWorkspace, Request, SaveWorkspaceState, WorkspaceSettings, WriteWorkspace,
};

/// The paths that Quick Open lists with no text, or its error.
fn listed(engine: &Engine, worktree: &str) -> Result<Vec<String>, vvorkflow_protocol::EngineError> {
    let request = vvorkflow_protocol::SearchFiles {
        worktrees: vec![worktree.to_owned()],
        query: String::new(),
    };
    let stop = std::sync::atomic::AtomicBool::new(false);
    let found = engine.search_files(&request, &stop)?;
    Ok(found.files.into_iter().map(|file| file.path).collect())
}

/// A projects root with the projects `api` and `web`, and a folder outside
/// it, in a temporary folder that the test keeps until it ends.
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
    for folder in [root.join("api"), root.join("web"), outside.clone()] {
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

fn open(place: &Place, path: &Path) -> vvorkflow_protocol::Workspace {
    place
        .engine
        .open_workspace(OpenWorkspace {
            approve: None,
            watch: None,
            path: text(path),
            picked_folder_version: None,
        })
        .unwrap()
}

fn write(place: &Place, file: &Path, projects: &[&Path], profile: Option<&str>) {
    place
        .engine
        .write_workspace(WriteWorkspace {
            expected_version: file.exists().then(|| open(place, file).version.unwrap()),
            path: text(file),
            projects: projects.iter().map(|project| text(project)).collect(),
            settings: WorkspaceSettings {
                terminal_profile: profile.map(str::to_owned),
                ..WorkspaceSettings::default()
            },
        })
        .unwrap();
}

#[test]
fn editor_overrides_round_trip_and_an_invalid_width_cannot_replace_them() {
    let place = place();
    let file = place.root.join("editor.vvorkflow-workspace");
    let settings = WorkspaceSettings {
        editor_tab_size: Some(8),
        editor_word_wrap: Some(false),
        editor_whitespace: Some(vvorkflow_protocol::EditorWhitespace::Selection),
        terminal_profile: Some("sh".to_owned()),
    };
    let mut request = WriteWorkspace {
        path: text(&file),
        projects: vec![text(&place.root.join("api"))],
        expected_version: None,
        settings: settings.clone(),
    };
    let saved = place.engine.write_workspace(request.clone()).unwrap();
    assert_eq!(open(&place, &file).settings, settings);
    request.expected_version = saved.version;
    request.settings.editor_tab_size = Some(9);
    assert_eq!(
        place.engine.write_workspace(request).unwrap_err().code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(open(&place, &file).settings, settings);
}

#[test]
fn opening_a_workspace_ignores_only_the_invalid_tab_size() {
    let place = place();
    let file = place.root.join("editor.vvorkflow-workspace");
    for width in [0, 9] {
        let content = json!({
            "projects": [{"path": "api"}],
            "settings": {"editorTabSize": width, "editorWordWrap": true, "terminalProfile": "sh"}
        });
        std::fs::write(&file, content.to_string()).unwrap();
        let settings = open(&place, &file).settings;
        assert_eq!(settings.editor_tab_size, None);
        assert_eq!(settings.editor_word_wrap, Some(true));
        assert_eq!(settings.terminal_profile.as_deref(), Some("sh"));
    }
}

#[test]
fn only_one_save_can_replace_the_same_workspace_version() {
    let place = place();
    let file = place.root.join("shared.vvorkflow-workspace");
    write(&place, &file, &[&place.root.join("api")], None);
    let before = open(&place, &file);
    let save = |profile: &str| {
        place.engine.write_workspace(WriteWorkspace {
            path: before.key.clone(),
            expected_version: before.version.clone(),
            projects: before.projects.clone(),
            settings: WorkspaceSettings {
                terminal_profile: Some(profile.to_owned()),
                ..WorkspaceSettings::default()
            },
        })
    };
    let (first, second) = std::thread::scope(|scope| {
        let a = scope.spawn(|| save("sh"));
        let b = scope.spawn(|| save("bash"));
        (a.join().unwrap(), b.join().unwrap())
    });
    let (Ok(saved), Err(conflict)) = (if first.is_ok() {
        (first, second)
    } else {
        (second, first)
    }) else {
        panic!("exactly one save must succeed");
    };
    assert_eq!(conflict.code, ErrorCode::Conflict);
    assert_eq!(open(&place, &file), saved);
    std::fs::remove_file(&file).unwrap();
    assert_eq!(save("editor").unwrap_err().code, ErrorCode::Conflict);
    assert!(!file.exists());
}

#[test]
fn a_partial_remote_workspace_cannot_replace_the_owners_list() {
    let place = place();
    let file = place.root.join("shared.vvorkflow-workspace");
    write(
        &place,
        &file,
        &[&place.root.join("api"), &place.outside],
        None,
    );
    let before = open(&place, &file);
    let request = Request::WriteWorkspace(WriteWorkspace {
        path: before.key.clone(),
        expected_version: before.version.clone(),
        projects: vec![text(&place.root.join("api"))],
        settings: WorkspaceSettings::default(),
    });
    assert_eq!(
        place
            .engine
            .handle_remote(request, &[0; 32])
            .unwrap_err()
            .code,
        ErrorCode::Conflict
    );
    assert_eq!(open(&place, &file), before);
}

#[test]
fn a_folder_is_a_workspace_of_one_project() {
    let place = place();
    let api = place.root.join("api");
    let workspace = open(&place, &api);
    assert_eq!(workspace.key, text(&api));
    assert_eq!(workspace.name, "api");
    assert_eq!(workspace.file, None);
    assert_eq!(workspace.projects, [text(&api)]);
    assert_eq!(workspace.settings, WorkspaceSettings::default());
    assert_eq!(workspace.state, None);
}

#[test]
fn a_workspace_file_keeps_its_projects_relative_to_its_folder() {
    let place = place();
    let file = place.root.join("app.vvorkflow-workspace");
    write(
        &place,
        &file,
        &[&place.root.join("api"), &place.outside],
        Some("zsh"),
    );

    let written: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(
        written,
        json!({
            "projects": [{"path": "api"}, {"path": text(&place.outside)}],
            "settings": {"terminalProfile": "zsh"},
        })
    );

    let workspace = open(&place, &file);
    assert_eq!(workspace.key, text(&file));
    assert_eq!(workspace.name, "app");
    assert_eq!(workspace.file, Some(text(&file)));
    assert_eq!(
        workspace.projects,
        [text(&place.root.join("api")), text(&place.outside)]
    );
    assert_eq!(workspace.settings.terminal_profile.as_deref(), Some("zsh"));
}

#[test]
fn a_project_that_is_gone_stays_in_its_workspace() {
    let place = place();
    let file = place.root.join("app.vvorkflow-workspace");
    std::fs::write(
        &file,
        r#"{"projects": [{"path": "web"}, {"path": "./gone/../lost"}]}"#,
    )
    .unwrap();
    let workspace = open(&place, &file);
    assert_eq!(
        workspace.projects,
        [
            text(&place.root.join("web")),
            text(&place.root.join("lost"))
        ]
    );
}

/// A project that is gone on this computer keeps the exact entry of the file
/// when the workspace saves, so that a file that other computers share or
/// that git tracks does not change.
#[test]
fn a_save_keeps_the_entry_of_a_gone_project_as_the_file_has_it() {
    let place = place();
    let file = place.root.join("app.vvorkflow-workspace");
    std::fs::write(
        &file,
        r#"{"projects": [{"path": "api"}, {"path": "web"}, {"path": "./gone/../lost"}]}"#,
    )
    .unwrap();
    std::fs::remove_dir(place.root.join("web")).unwrap();
    let before = open(&place, &file);
    place
        .engine
        .write_workspace(WriteWorkspace {
            path: before.key.clone(),
            expected_version: before.version.clone(),
            projects: before.projects.clone(),
            settings: WorkspaceSettings {
                terminal_profile: Some("sh".to_owned()),
                ..WorkspaceSettings::default()
            },
        })
        .unwrap();
    let written: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(
        written,
        json!({
            "projects": [{"path": "api"}, {"path": "web"}, {"path": "./gone/../lost"}],
            "settings": {"terminalProfile": "sh"},
        })
    );
    assert_eq!(open(&place, &file).projects, before.projects);
}

/// A remote client gets a gone project in the projects root, as the owner
/// does, with the version of the file, and can save that list back. Only a
/// project outside the root leaves its list.
#[test]
fn a_remote_client_keeps_a_gone_project_in_the_projects_root() {
    use vvorkflow_protocol::Response;
    let place = place();
    let file = place.root.join("app.vvorkflow-workspace");
    let (web, api) = (place.root.join("web"), place.root.join("api"));
    write(&place, &file, &[&web, &api], None);
    std::fs::remove_dir(&api).unwrap();
    let owner = open(&place, &file);
    let opened = OpenWorkspace {
        approve: None,
        watch: None,
        path: text(&file),
        picked_folder_version: None,
    };
    let Response::Workspace(remote) = place
        .engine
        .handle_remote(Request::OpenWorkspace(opened), &[0; 32])
        .unwrap()
    else {
        panic!("a workspace");
    };
    assert_eq!(remote.projects, owner.projects);
    assert_eq!(remote.version, owner.version);
    let save = WriteWorkspace {
        path: remote.key.clone(),
        expected_version: remote.version.clone(),
        projects: remote.projects.clone(),
        settings: WorkspaceSettings {
            terminal_profile: Some("sh".to_owned()),
            ..WorkspaceSettings::default()
        },
    };
    place
        .engine
        .handle_remote(Request::WriteWorkspace(save), &[0; 32])
        .unwrap();
    let saved = open(&place, &file);
    assert_eq!(saved.projects, owner.projects);
    assert_eq!(saved.settings.terminal_profile.as_deref(), Some("sh"));
}

#[test]
fn the_state_of_a_workspace_comes_back_with_it_and_only_with_it() {
    let place = place();
    let api = place.root.join("api");
    let key = open(&place, &api).key;
    let state = json!({"groups": [{"tabs": ["file:README.md", "terminal:5f0c2a9e41b7d386"]}]});
    place
        .engine
        .save_workspace_state(SaveWorkspaceState {
            key: key.clone(),
            state: state.clone(),
            drafts: None,
        })
        .unwrap();

    assert_eq!(open(&place, &api).state, Some(state));
    assert_eq!(open(&place, &place.root.join("web")).state, None);
    // The state is in the projects root, which is no project.
    assert!(place.root.join(".vvorkflow/state").is_dir());
    let projects = place.engine.list_projects(ListProjects {}).unwrap();
    let names: Vec<&str> = projects
        .iter()
        .map(|project| project.name.as_str())
        .collect();
    assert_eq!(names, ["api", "web"]);
}

/// Each save of a state with a long draft adds only its changes to the
/// journal of the state, the file of the state stays until a compaction, and
/// a later engine reads the last save, also when a stop cut the record of a
/// save that never returned.
#[test]
fn a_save_writes_only_the_changes_of_the_state_and_a_later_engine_reads_them() {
    let place = place();
    let api = place.root.join("api");
    let key = open(&place, &api).key;
    let mut draft = "fn main() {}\n".repeat(20_000);
    let state = |draft: &str, at: usize| {
        json!({"groups": [{"tabs": [{
            "kind": "file",
            "worktree": text(&api),
            "path": "src/main.rs",
            "editor": {"anchor": at, "head": at, "top": 0, "left": 0,
                "draft": {"text": draft, "expected": "v1"}},
        }]}]})
    };
    let save = |state: serde_json::Value| {
        place
            .engine
            .save_workspace_state(SaveWorkspaceState {
                key: key.clone(),
                state,
                drafts: Some(1),
            })
            .unwrap();
    };
    save(state(&draft, 0));
    let folder = place.root.join(".vvorkflow/state");
    let file = std::fs::read_dir(&folder)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
                && path.file_name().is_some_and(|name| name != "recent.json")
        })
        .unwrap();
    let journal = PathBuf::from(format!("{}.journal", file.display()));
    let whole = std::fs::read(&file).unwrap();
    assert!(whole.len() > 200_000);
    let mut at = 0;
    for _ in 0..20 {
        draft.insert(at, 'x');
        at += 1;
        save(state(&draft, at));
    }
    assert_eq!(std::fs::read(&file).unwrap(), whole);
    let records = std::fs::read(&journal).unwrap();
    assert!(records.len() < 20 * 400, "{} bytes", records.len());
    assert_eq!(open(&place, &api).state, Some(state(&draft, at)));

    // A stop during the next save leaves a part of its record.
    let mut cut = records.clone();
    cut.extend_from_slice(br#"[{"splice":{"path":["state""#);
    std::fs::write(&journal, cut).unwrap();
    let later = Engine::new(&place.root).unwrap();
    let opened = later
        .open_workspace(OpenWorkspace {
            approve: None,
            watch: None,
            path: text(&api),
            picked_folder_version: None,
        })
        .unwrap();
    assert_eq!(opened.state, Some(state(&draft, at)));
}

/// An engine that stops leaves whole state files, so that an engine of an
/// earlier version, which reads only the file, reads the last state.
#[test]
fn a_stop_leaves_the_last_state_in_the_file_alone() {
    let place = place();
    let api = place.root.join("api");
    let key = open(&place, &api).key;
    let save = |text: &str| {
        place
            .engine
            .save_workspace_state(SaveWorkspaceState {
                key: key.clone(),
                // A long state with a small change, which goes to the journal.
                state: json!({"groups": [{"tabs": [], "note": format!("{}{text}", "x".repeat(2000))}]}),
                drafts: None,
            })
            .unwrap();
    };
    save("first");
    save("second");
    let file_alone = || {
        let file = std::fs::read_dir(place.root.join(".vvorkflow/state"))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| {
                path.extension()
                    .is_some_and(|extension| extension == "json")
                    && path.file_name().is_some_and(|name| name != "recent.json")
            })
            .unwrap();
        let kept: serde_json::Value =
            serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        kept["state"]["groups"][0]["note"].clone()
    };
    let note = |text: &str| json!(format!("{}{text}", "x".repeat(2000)));
    assert_eq!(file_alone(), note("first"));
    place.engine.compact_states();
    assert_eq!(file_alone(), note("second"));
}

/// A temporary file that a stopped engine with the same process id left in
/// the state folder never stops a write: each write takes a new name.
#[test]
fn a_temporary_file_that_a_stopped_engine_left_never_stops_a_write() {
    let place = place();
    let state = place.root.join(".vvorkflow/state");
    std::fs::create_dir_all(&state).unwrap();
    let left = state.join(format!(".recent.json.{}", std::process::id()));
    std::fs::write(&left, "{").unwrap();
    let api = open(&place, &place.root.join("api"));
    let recent = place.engine.list_recent_workspaces(ListRecentWorkspaces {});
    assert_eq!(recent[0].key, api.key);
}

#[test]
fn a_state_of_more_than_16_mib_is_refused() {
    let place = place();
    let refused = place
        .engine
        .save_workspace_state(SaveWorkspaceState {
            key: text(&place.root.join("api")),
            state: json!("x".repeat(16 * 1024 * 1024)),
            drafts: None,
        })
        .unwrap_err();
    assert_eq!(refused.code, ErrorCode::TooLarge);
}

#[test]
fn the_recent_workspaces_have_the_last_one_first_and_each_one_once() {
    let place = place();
    let api = place.root.join("api");
    let web = place.root.join("web");
    open(&place, &api);
    open(&place, &web);
    open(&place, &api);
    let recent = place.engine.list_recent_workspaces(ListRecentWorkspaces {});
    let keys: Vec<&str> = recent
        .iter()
        .map(|workspace| workspace.key.as_str())
        .collect();
    assert_eq!(keys, [text(&api), text(&web)]);
    assert_eq!(recent[0].name, "api");
    assert_eq!(recent[0].file, None);
}

#[test]
fn a_path_that_is_not_a_workspace_is_refused() {
    let place = place();
    let notes = place.root.join("notes.txt");
    std::fs::write(&notes, "{}").unwrap();
    let broken = place.root.join("broken.vvorkflow-workspace");
    std::fs::write(&broken, "not json").unwrap();
    for (path, code) in [
        (text(&notes), ErrorCode::InvalidArgument),
        (text(&broken), ErrorCode::InvalidArgument),
        (
            "relative/app.vvorkflow-workspace".to_owned(),
            ErrorCode::InvalidArgument,
        ),
        (text(&place.root.join("missing")), ErrorCode::NotFound),
    ] {
        let refused = place
            .engine
            .open_workspace(OpenWorkspace {
                approve: None,
                watch: None,
                path,
                picked_folder_version: None,
            })
            .unwrap_err();
        assert_eq!(refused.code, code, "{}", refused.message);
    }
    let refused = place
        .engine
        .write_workspace(WriteWorkspace {
            expected_version: None,
            path: text(&place.root.join("app.json")),
            projects: Vec::new(),
            settings: WorkspaceSettings::default(),
        })
        .unwrap_err();
    assert_eq!(refused.code, ErrorCode::InvalidArgument);
}

#[test]
fn a_remote_client_reaches_only_the_workspaces_in_the_projects_root() {
    let place = place();
    let inside = place.root.join("app.vvorkflow-workspace");
    let outside = place.outside.join("app.vvorkflow-workspace");
    std::fs::write(&inside, "{}").unwrap();
    std::fs::write(&outside, "{}").unwrap();
    let engine = &place.engine;
    let open = |path: &Path| {
        Request::OpenWorkspace(OpenWorkspace {
            approve: None,
            watch: None,
            path: text(path),
            picked_folder_version: None,
        })
    };
    let write = |path: &Path| {
        Request::WriteWorkspace(WriteWorkspace {
            expected_version: None,
            path: text(path),
            projects: Vec::new(),
            settings: WorkspaceSettings::default(),
        })
    };

    assert!(engine.refuse_outside_projects(&open(&inside)).is_ok());
    assert!(
        engine
            .refuse_outside_projects(&open(&place.root.join("api")))
            .is_ok()
    );
    assert!(engine.refuse_outside_projects(&write(&inside)).is_ok());
    for request in [open(&outside), open(&place.outside), write(&outside)] {
        let refused = engine.refuse_outside_projects(&request).unwrap_err();
        assert_eq!(refused.code, ErrorCode::PermissionDenied);
    }
}

/// The recent workspaces of the engine.
fn recent(place: &Place) -> Vec<vvorkflow_protocol::RecentWorkspace> {
    place.engine.list_recent_workspaces(ListRecentWorkspaces {})
}

fn save(place: &Place, key: &str, drafts: Option<u32>) {
    place
        .engine
        .save_workspace_state(SaveWorkspaceState {
            key: key.to_owned(),
            state: json!({"groups": []}),
            drafts,
        })
        .unwrap();
}

/// A recent workspace keeps the count of the drafts of the last state that a
/// client on this computer kept, also after it opens again. The state of a
/// remote client changes no count, and a remote client gets no count.
#[test]
fn a_recent_workspace_keeps_the_draft_count_of_its_last_local_state() {
    use vvorkflow_protocol::Response;
    let place = place();
    let api = place.root.join("api");
    let key = open(&place, &api).key;
    assert_eq!(recent(&place)[0].drafts, None);
    save(&place, &key, Some(2));
    assert_eq!(recent(&place)[0].drafts, Some(2));
    // A save that gives no count, as an older client does, keeps the count.
    save(&place, &key, None);
    open(&place, &place.root.join("web"));
    open(&place, &api);
    assert_eq!(recent(&place)[0].key, key);
    assert_eq!(recent(&place)[0].drafts, Some(2));

    let peer = [7; 32];
    let remote = |request| place.engine.handle_remote(request, &peer).unwrap();
    remote(Request::SaveWorkspaceState(SaveWorkspaceState {
        key: key.clone(),
        state: json!({}),
        drafts: Some(9),
    }));
    assert_eq!(recent(&place)[0].drafts, Some(2));
    let Response::RecentWorkspaces(listed) =
        remote(Request::ListRecentWorkspaces(ListRecentWorkspaces {}))
    else {
        panic!("the recent workspaces");
    };
    assert!(listed.iter().all(|entry| entry.drafts.is_none()));
}

/// Only a resume with work to recover gets the backup, without a root.
#[test]
fn a_missing_recent_folder_neither_opens_nor_shares_or_loses_work() {
    let place = place();
    let path = place.root.join("api");
    let key = open(&place, &path).key;
    let open_again = |approve| OpenWorkspace {
        path: key.clone(),
        watch: None,
        approve,
        picked_folder_version: None,
    };
    let forget = || {
        place
            .engine
            .forget_workspace(ForgetWorkspace { key: key.clone() })
    };
    let moved = place.root.join("moved");
    std::fs::rename(&path, &moved).unwrap();
    for (drafts, terminal) in [(0, false), (1, false), (1, true), (0, true)] {
        save(&place, &key, Some(drafts));
        let session = terminal.then(|| {
            let info = place
                .engine
                .create_session(CreateSession {
                    columns: 80,
                    rows: 24,
                    worktree: None,
                    profile: None,
                    workspace: Some(key.clone()),
                })
                .unwrap();
            place.engine.sessions().get(&info.id).unwrap()
        });
        for approve in [None, Some(true)] {
            let error = place
                .engine
                .open_workspace(open_again(approve))
                .unwrap_err();
            assert_eq!(error.code, ErrorCode::NotFound);
        }
        let recovered = place.engine.recover_missing_folder(&key, terminal).unwrap();
        if drafts > 0 || terminal {
            let workspace = recovered.unwrap();
            assert_eq!(workspace.key, key);
            assert!(workspace.projects.is_empty() && workspace.file.is_none());
            assert_eq!(workspace.state, Some(json!({"groups":[]})));
            let error = forget().unwrap_err();
            assert_eq!(error.code, ErrorCode::FailedPrecondition);
        } else {
            assert!(recovered.is_none());
        }
        assert!(!path.exists());
        if let Some(session) = session {
            session.kill();
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
            while !session.has_ended() {
                assert!(std::time::Instant::now() < deadline);
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        }
    }
    std::fs::rename(&moved, &path).unwrap();
    assert!(
        place
            .engine
            .recover_missing_folder(&key, true)
            .unwrap()
            .is_none()
    );
    assert_eq!(open(&place, &path).projects, std::slice::from_ref(&key));
    forget().unwrap();
}

/// Forget takes a workspace out of the recent workspaces and keeps its
/// state, so that its tabs come back when it opens again. It refuses while
/// a terminal of the workspace runs, and while its last state has a draft.
#[test]
fn forget_keeps_the_state_and_waits_for_the_terminals_and_the_drafts() {
    let place = place();
    let key = open(&place, &place.root.join("api")).key;
    let forget = || {
        place
            .engine
            .forget_workspace(ForgetWorkspace { key: key.clone() })
    };
    save(&place, &key, Some(1));
    assert_eq!(forget().unwrap_err().code, ErrorCode::FailedPrecondition);
    save(&place, &key, Some(0));
    let created = place
        .engine
        .create_session(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: None,
            workspace: Some(key.clone()),
        })
        .unwrap();
    assert_eq!(forget().unwrap_err().code, ErrorCode::FailedPrecondition);
    let session = place.engine.sessions().get(&created.id).unwrap();
    session.kill();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !session.has_ended() {
        assert!(std::time::Instant::now() < deadline, "the terminal ends");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(
        place
            .engine
            .list_sessions(ListSessions::default())
            .is_empty()
    );
    forget().unwrap();
    assert!(recent(&place).is_empty());
    // A key that is not in the list changes nothing.
    forget().unwrap();
    let again = open(&place, &place.root.join("api"));
    assert_eq!(again.state, Some(json!({"groups": []})));
    // Only the engine process takes a workspace out of the list, because
    // it checks the terminals of the earlier engines first.
    let request = Request::ForgetWorkspace(ForgetWorkspace { key });
    assert_eq!(
        place.engine.handle(request).unwrap_err().code,
        ErrorCode::FailedPrecondition
    );
}

#[test]
fn a_session_keeps_the_key_of_its_workspace() {
    let place = place();
    let key = text(&place.root.join("api"));
    let created = place
        .engine
        .create_session(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: None,
            workspace: Some(key.clone()),
        })
        .unwrap();
    assert_eq!(created.workspace, Some(key.clone()));
    let listed = place.engine.list_sessions(ListSessions::default());
    assert_eq!(listed[0].workspace, Some(key));
    place.engine.sessions().get(&created.id).unwrap().kill();
}

#[test]
fn a_remote_workspace_shares_only_its_project_paths_and_never_the_owners_drafts() {
    use vvorkflow_protocol::{OpenFolder, Response};
    let place = place();
    let engine = &place.engine;
    let file = place.root.join("group.vvorkflow-workspace");
    let project = place.root.join("api");
    write(&place, &file, &[&project, &place.outside], None);
    open(&place, &place.outside);
    let key = text(&file);
    let state = |body: &str| SaveWorkspaceState {
        key: key.clone(),
        state: json!({"draft":body}),
        drafts: None,
    };
    engine.save_workspace_state(state("local")).unwrap();
    let a = &[1; 32];
    let b = &[2; 32];
    let from = |peer| {
        let request = Request::OpenWorkspace(OpenWorkspace {
            approve: None,
            watch: None,
            path: key.clone(),
            picked_folder_version: None,
        });
        let Response::Workspace(workspace) = engine.handle_remote(request, peer).unwrap() else {
            panic!("expected workspace")
        };
        workspace
    };
    let Response::RecentWorkspaces(recent) = engine
        .handle_remote(Request::ListRecentWorkspaces(ListRecentWorkspaces {}), a)
        .unwrap()
    else {
        panic!("expected recents")
    };
    assert_eq!(recent.len(), 1);
    assert_eq!(recent[0].key, key);
    assert_eq!(from(a).projects, [text(&project)]);
    assert_eq!(from(a).state, None);
    engine
        .handle_remote(Request::SaveWorkspaceState(state("from a")), a)
        .unwrap();
    assert_eq!(from(b).state, None);
    let local = open(&place, &file);
    assert_eq!(local.state, Some(state("local").state));
    assert_eq!(local.projects, [text(&project), text(&place.outside)]);
    assert_eq!(from(a).state, Some(state("from a").state));
    let root = text(&place.root);
    engine
        .handle_remote(Request::OpenFolder(OpenFolder { path: root.clone() }), a)
        .unwrap();
    let listing = engine
        .list_directory(vvorkflow_protocol::ListDirectory {
            worktree: root.clone(),
            path: String::new(),
        })
        .unwrap();
    assert!(!listing.iter().any(|e| e.name == ".vvorkflow"));
    assert!(
        listed(engine, &root)
            .unwrap()
            .iter()
            .all(|p| !p.starts_with(".vvorkflow/"))
    );
    let read = |name: &str| {
        engine
            .read_file(vvorkflow_protocol::ReadFile {
                worktree: root.clone(),
                path: name.to_string(),
            })
            .unwrap_err()
            .code
    };
    assert_eq!(
        read(".vvorkflow/state/recent.json"),
        ErrorCode::PermissionDenied
    );
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(".vvorkflow", place.root.join("alias")).unwrap();
        assert_eq!(read("alias/state/recent.json"), ErrorCode::PermissionDenied);
    }
    for folder in [
        &place.root.join(".vvorkflow"),
        &place.root.join(".vvorkflow/state"),
    ] {
        let open = Request::OpenFolder(OpenFolder { path: text(folder) });
        assert_eq!(
            engine.handle_remote(open, a).unwrap_err().code,
            ErrorCode::PermissionDenied
        );
    }
    let outside = SaveWorkspaceState {
        key: text(&place.outside),
        state: json!({}),
        drafts: None,
    };
    assert_eq!(
        engine
            .handle_remote(Request::SaveWorkspaceState(outside), a)
            .unwrap_err()
            .code,
        ErrorCode::PermissionDenied
    );
}

#[test]
fn remote_terminals_reject_retired_installer_profiles() {
    let place = place();
    let request = |profile: &str| {
        Request::CreateSession(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            workspace: Some(text(&place.root.join("api"))),
            profile: Some(profile.into()),
        })
    };
    let engine = &place.engine;
    assert!(engine.refuse_outside_projects(&request("zsh")).is_ok());
    for name in ["claude", "codex", "agy", "setup/claude,codex,agy"] {
        let req = request(&format!("vvorkflow/plugin/{name}"));
        assert_eq!(
            engine.handle_remote(req, &[0; 32]).unwrap_err().code,
            ErrorCode::InvalidArgument
        );
    }
}
