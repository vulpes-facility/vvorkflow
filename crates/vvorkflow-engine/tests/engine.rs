//! The behavior of the engine on real git repositories in temporary folders.

use std::path::Path;
use std::process::Command;

use vvorkflow_engine::{Engine, projects_root};
use vvorkflow_protocol::{
    ChangedPath, CreateProject, DirectoryEntry, EntryKind, ErrorCode, GitStatus, Hello,
    ListDirectory, ListProjects, OpenFolder, PROTOCOL_VERSION, Project, ReadStatus, Request,
    Response,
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

/// Runs git in `directory` without the global or system settings of the
/// machine, such as commit signing. An argument need not be UTF-8.
fn git<S: AsRef<std::ffi::OsStr>>(directory: &Path, arguments: &[S]) -> bool {
    Command::new("git")
        .current_dir(directory)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args([
            "-c",
            "user.name=vvorkflow",
            "-c",
            "user.email=vvorkflow@example.com",
            "-c",
            "init.defaultBranch=main",
        ])
        .args(arguments)
        .output()
        .expect("git runs")
        .status
        .success()
}

/// An engine for the tests that open folders, which do not use its projects
/// root.
fn engine() -> Engine {
    Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap()
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn text(path: &Path) -> String {
    path.canonicalize().unwrap().to_string_lossy().into_owned()
}

/// A repository `app` with one commit, and a linked worktree `app.feature` on
/// the branch `feat/x`.
fn repository(base: &Path) -> std::path::PathBuf {
    let main = base.join("app");
    std::fs::create_dir(&main).unwrap();
    assert!(git(&main, &["init", "-q"]));
    write(&main.join("README.md"), "one\n");
    write(&main.join("src/lib.rs"), "fn a() {}\n");
    write(&main.join(".gitignore"), "node_modules/\n");
    assert!(git(&main, &["add", "."]));
    assert!(git(&main, &["commit", "-q", "-m", "first"]));
    let linked = base.join("app.feature");
    assert!(git(
        &main,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "feat/x",
            linked.to_str().unwrap()
        ]
    ));
    main
}

#[test]
fn a_repository_opens_with_its_worktrees_and_the_current_one() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let engine = engine();

    let sibling = text(&base.path().join("app.feature"));
    let initial = engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(initial.pending, std::slice::from_ref(&sibling));
    assert_eq!(initial.worktrees.len(), 1);
    assert_eq!(
        listed(&engine, &sibling).unwrap_err().code,
        ErrorCode::PermissionDenied
    );

    let opened = engine
        .open_folder(OpenFolder {
            path: text(&main.join("src")),
            approved: vec![sibling.clone()],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(opened.name, "app");
    assert!(opened.git);
    let worktrees: Vec<_> = opened
        .worktrees
        .iter()
        .map(|w| (w.path.clone(), w.branch.clone(), w.current))
        .collect();
    assert_eq!(
        worktrees,
        vec![
            (text(&main), Some("main".to_owned()), true),
            (
                text(&base.path().join("app.feature")),
                Some("feat/x".to_owned()),
                false
            ),
        ]
    );

    let linked = engine
        .open_folder(OpenFolder {
            path: sibling,
            approved: vec![text(&main)],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(linked.name, "app");
    assert_eq!(
        linked
            .worktrees
            .iter()
            .map(|w| w.current)
            .collect::<Vec<_>>(),
        vec![false, true]
    );
}

#[test]
fn a_plain_folder_opens_as_one_worktree_without_git() {
    let base = tempfile::tempdir().unwrap();
    let folder = base.path().join("notes");
    write(&folder.join("a.md"), "a\n");
    let engine = engine();

    let opened = engine
        .open_folder(OpenFolder {
            path: text(&folder),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(opened.name, "notes");
    assert!(!opened.git);
    assert_eq!(opened.worktrees.len(), 1);
    assert!(opened.worktrees[0].current);
    assert_eq!(opened.worktrees[0].branch, None);
    let status = engine
        .read_status(ReadStatus {
            worktree: text(&folder),
        })
        .unwrap();
    assert_eq!(status, vec![]);
}

#[test]
fn open_folder_refuses_a_relative_or_a_missing_path() {
    let engine = engine();
    let relative = engine
        .open_folder(OpenFolder {
            path: "app".into(),
            ..Default::default()
        })
        .unwrap_err();
    assert_eq!(relative.code, ErrorCode::InvalidArgument);
    let base = tempfile::tempdir().unwrap();
    let missing = engine
        .open_folder(OpenFolder {
            path: base.path().join("missing").to_string_lossy().into_owned(),
            ..Default::default()
        })
        .unwrap_err();
    assert_eq!(missing.code, ErrorCode::NotFound);
}

/// The engine keeps the verbatim form of each path of Windows as its value,
/// and a message shows the plain form that a person reads: a request in
/// either form gets one answer. A long path keeps working, and keeps the
/// prefix, without which Windows cannot name it.
#[cfg(windows)]
#[test]
fn a_message_shows_the_plain_form_of_a_path_of_windows() {
    let engine = engine();
    let base = tempfile::tempdir().unwrap();
    let plain = std::path::absolute(base.path()).unwrap();
    let plain = plain.to_str().unwrap();
    assert!(!plain.starts_with(r"\\?\"), "{plain}");
    let verbatim = format!(r"\\?\{plain}");
    let missing = |root: &str| {
        engine
            .open_folder(OpenFolder {
                path: format!(r"{root}\missing"),
                ..Default::default()
            })
            .unwrap_err()
    };
    for root in [plain, verbatim.as_str()] {
        let refused = missing(root);
        assert_eq!(refused.code, ErrorCode::NotFound);
        assert_eq!(refused.message, format!(r"{plain}\missing does not exist."));
    }

    // A folder in either form opens as one worktree, whose key is verbatim.
    std::fs::create_dir(base.path().join("app")).unwrap();
    let opened: Vec<String> = [format!(r"{plain}\app"), format!(r"{verbatim}\app")]
        .into_iter()
        .map(|path| {
            let repository = engine
                .open_folder(OpenFolder {
                    path,
                    ..Default::default()
                })
                .unwrap();
            repository.worktrees[0].path.clone()
        })
        .collect();
    assert_eq!(opened[0], opened[1]);
    // The key is the real path, whose names can differ from the text of the
    // temporary folder, such as a short 8.3 name.
    let real = std::fs::canonicalize(base.path().join("app")).unwrap();
    assert_eq!(opened[0], real.to_str().unwrap());
    assert!(opened[0].starts_with(r"\\?\"), "{}", opened[0]);
    let closed = engine
        .list_directory(ListDirectory {
            worktree: format!(r"\\?\{plain}"),
            path: String::new(),
        })
        .unwrap_err();
    assert_eq!(closed.message, format!("{plain} is not an open folder."));

    // A path longer than the limit of a plain path of Windows.
    let long = base.path().join("l".repeat(200)).join("o".repeat(200));
    std::fs::create_dir_all(&long).unwrap();
    let key = engine
        .open_folder(OpenFolder {
            path: long.to_str().unwrap().to_owned(),
            ..Default::default()
        })
        .unwrap()
        .worktrees[0]
        .path
        .clone();
    assert!(key.starts_with(r"\\?\") && key.len() > 400, "{key}");
    let listed = engine
        .list_directory(ListDirectory {
            worktree: key.clone(),
            path: String::new(),
        })
        .unwrap();
    assert!(listed.is_empty());
    let gone = engine
        .list_directory(ListDirectory {
            worktree: key.clone(),
            path: "gone".into(),
        })
        .unwrap_err();
    assert_eq!(gone.code, ErrorCode::NotFound);
}

#[test]
fn a_folder_lists_its_folders_first_without_the_git_folder() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    write(&main.join("b.txt"), "b\n");
    write(&main.join("Assets/icon.svg"), "<svg/>\n");
    let engine = engine();
    engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();

    let listed = engine
        .list_directory(ListDirectory {
            worktree: text(&main),
            path: String::new(),
        })
        .unwrap();
    let entry = |name: &str, kind| DirectoryEntry {
        name: name.into(),
        kind,
    };
    assert_eq!(
        listed,
        vec![
            entry("Assets", EntryKind::Folder),
            entry("src", EntryKind::Folder),
            entry(".gitignore", EntryKind::File),
            entry("b.txt", EntryKind::File),
            entry("README.md", EntryKind::File),
        ]
    );
    let nested = engine
        .list_directory(ListDirectory {
            worktree: text(&main),
            path: "src".into(),
        })
        .unwrap();
    assert_eq!(nested, vec![entry("lib.rs", EntryKind::File)]);
}

#[test]
fn a_request_cannot_leave_the_open_folders() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let outside = base.path().join("secret");
    write(&outside.join("key"), "k\n");
    let engine = engine();

    let closed = engine
        .list_directory(ListDirectory {
            worktree: text(&main),
            path: String::new(),
        })
        .unwrap_err();
    assert_eq!(closed.code, ErrorCode::PermissionDenied);

    engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();
    let up = engine
        .list_directory(ListDirectory {
            worktree: text(&main),
            path: "../secret".into(),
        })
        .unwrap_err();
    assert_eq!(up.code, ErrorCode::InvalidArgument);
    let status = engine
        .read_status(ReadStatus {
            worktree: text(&outside),
        })
        .unwrap_err();
    assert_eq!(status.code, ErrorCode::PermissionDenied);
}

#[cfg(unix)]
#[test]
fn a_symbolic_link_cannot_lead_a_request_out_of_the_open_folder() {
    use std::os::unix::fs::symlink;
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let outside = base.path().join("secret");
    write(&outside.join("key"), "k\n");
    symlink(&outside, main.join("link")).unwrap();
    let engine = engine();
    engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();

    let linked = engine
        .list_directory(ListDirectory {
            worktree: text(&main),
            path: "link".into(),
        })
        .unwrap_err();
    assert_eq!(linked.code, ErrorCode::PermissionDenied);

    // The open folder moves away, and a link to another folder takes its
    // path: a read stays in the folder that the user opened, and git does
    // not run on the other one.
    let path = text(&main);
    std::fs::rename(&main, base.path().join("moved")).unwrap();
    symlink(&outside, &main).unwrap();
    let listed = engine
        .list_directory(ListDirectory {
            worktree: path.clone(),
            path: String::new(),
        })
        .unwrap();
    assert!(listed.iter().all(|entry| entry.name != "key"));
    let status = engine
        .read_status(ReadStatus { worktree: path })
        .unwrap_err();
    assert_eq!(status.code, ErrorCode::PermissionDenied);
}

#[test]
fn git_does_not_look_above_an_open_repository() {
    let base = tempfile::tempdir().unwrap();
    let parent = repository(base.path());
    write(&parent.join("parent-change.rs"), "p\n");
    let nested = parent.join("vendor");
    std::fs::create_dir(&nested).unwrap();
    assert!(git(&nested, &["init", "-q"]));
    let engine = engine();
    engine
        .open_folder(OpenFolder {
            path: text(&nested),
            ..Default::default()
        })
        .unwrap();

    // Without its git folder, the nested folder would belong to the parent.
    std::fs::remove_dir_all(nested.join(".git")).unwrap();
    let status = engine
        .read_status(ReadStatus {
            worktree: text(&nested),
        })
        .unwrap_err();
    assert_eq!(status.code, ErrorCode::FailedPrecondition);
}

#[test]
fn the_status_has_each_kind_of_change_and_short_folder_entries() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    write(&main.join("old.rs"), "old\n");
    assert!(git(&main, &["add", "old.rs"]));
    assert!(git(&main, &["commit", "-q", "-m", "old"]));
    // A conflict: two branches change the same line.
    assert!(git(&main, &["checkout", "-q", "-b", "other"]));
    write(&main.join("README.md"), "other\n");
    assert!(git(&main, &["commit", "-q", "-am", "other"]));
    assert!(git(&main, &["checkout", "-q", "main"]));
    write(&main.join("README.md"), "main\n");
    assert!(git(&main, &["commit", "-q", "-am", "main"]));
    assert!(!git(&main, &["merge", "-q", "other"]));
    // The other kinds.
    write(&main.join("src/lib.rs"), "fn b() {}\n");
    write(&main.join("new.rs"), "new\n");
    assert!(git(&main, &["add", "new.rs"]));
    std::fs::remove_file(main.join("old.rs")).unwrap();
    write(&main.join("scratch/a.md"), "a\n");
    write(&main.join("scratch/b.md"), "b\n");
    write(&main.join("node_modules/x/index.js"), "x\n");
    let engine = engine();
    engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();

    let mut status = engine
        .read_status(ReadStatus {
            worktree: text(&main),
        })
        .unwrap();
    status.sort_by(|a, b| a.path.cmp(&b.path));
    let changed = |path: &str, status| ChangedPath {
        path: path.into(),
        status,
    };
    assert_eq!(
        status,
        vec![
            changed("README.md", GitStatus::Conflict),
            changed("new.rs", GitStatus::Added),
            changed("node_modules/", GitStatus::Ignored),
            changed("old.rs", GitStatus::Deleted),
            changed("scratch/", GitStatus::Untracked),
            changed("src/lib.rs", GitStatus::Modified),
        ]
    );
}

#[test]
fn a_repository_opens_without_a_worktree_whose_folder_is_gone() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    // The folder of the linked worktree is gone, but git still lists it.
    std::fs::remove_dir_all(base.path().join("app.feature")).unwrap();
    let engine = engine();

    let opened = engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        opened
            .worktrees
            .iter()
            .map(|worktree| worktree.path.clone())
            .collect::<Vec<_>>(),
        vec![text(&main)]
    );
}

#[cfg(unix)]
#[test]
fn a_link_to_a_folder_in_the_root_lists_as_a_folder() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    write(&main.join("shared/a.rs"), "a\n");
    std::os::unix::fs::symlink("../shared", main.join("src/link")).unwrap();
    let engine = engine();
    engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();

    let listed = engine
        .list_directory(ListDirectory {
            worktree: text(&main),
            path: "src".into(),
        })
        .unwrap();
    assert!(listed.contains(&DirectoryEntry {
        name: "link".into(),
        kind: EntryKind::Folder,
    }));
    let inside = engine
        .list_directory(ListDirectory {
            worktree: text(&main),
            path: "src/link".into(),
        })
        .unwrap();
    assert_eq!(
        inside,
        vec![DirectoryEntry {
            name: "a.rs".into(),
            kind: EntryKind::File,
        }]
    );
}

#[test]
fn a_branch_keeps_a_name_that_starts_like_a_reference() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let linked = base.path().join("app.topic");
    assert!(git(
        &main,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "refs/heads/topic",
            linked.to_str().unwrap()
        ]
    ));
    let opened = engine()
        .open_folder(OpenFolder {
            path: text(&main),
            worktree_root: Some(text(base.path())),
            ..Default::default()
        })
        .unwrap();
    let topic = opened
        .worktrees
        .iter()
        .find(|worktree| worktree.path == text(&linked))
        .unwrap();
    assert_eq!(topic.branch.as_deref(), Some("refs/heads/topic"));
}

#[test]
fn the_projects_are_the_folders_in_the_root() {
    let base = tempfile::tempdir().unwrap();
    // Git on Windows does not take the `\\?\` form of a canonical path.
    repository(base.path());
    let root = base.path().canonicalize().unwrap();
    std::fs::create_dir(root.join("Notes")).unwrap();
    std::fs::create_dir(root.join(".cache")).unwrap();
    write(&root.join("todo.txt"), "one\n");
    let engine = Engine::new(&root).unwrap();

    let projects = engine.list_projects(ListProjects {}).unwrap();
    let project = |name: &str, git: bool| Project {
        name: name.to_owned(),
        path: root.join(name).to_string_lossy().into_owned(),
        git,
    };
    // The linked worktree has a `.git` file, and is a project of its own.
    assert_eq!(
        projects,
        vec![
            project("app", true),
            project("app.feature", true),
            project("Notes", false),
        ]
    );
}

#[test]
fn a_new_project_is_an_empty_folder_in_the_root() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().canonicalize().unwrap();
    let engine = Engine::new(&root).unwrap();
    let create = |name: &str| {
        engine.create_project(CreateProject {
            name: name.to_owned(),
        })
    };

    let project = create("Field notes").unwrap();
    assert_eq!(
        project,
        Project {
            name: "Field notes".to_owned(),
            path: root.join("Field notes").to_string_lossy().into_owned(),
            git: false,
        }
    );
    assert_eq!(
        std::fs::read_dir(root.join("Field notes")).unwrap().count(),
        0
    );
    assert_eq!(engine.list_projects(ListProjects {}).unwrap(), [project]);

    // The folder of the first project stays as it is.
    write(&root.join("Field notes/todo.txt"), "one\n");
    let again = create("Field notes").unwrap_err();
    assert_eq!(again.code, ErrorCode::FailedPrecondition);
    assert!(root.join("Field notes/todo.txt").is_file());
    // A file with the name is in the root already, too.
    write(&root.join("todo.txt"), "one\n");
    assert_eq!(
        create("todo.txt").unwrap_err().code,
        ErrorCode::FailedPrecondition
    );
}

#[test]
fn a_project_name_is_one_name_that_each_system_accepts() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().canonicalize().unwrap().join("root");
    std::fs::create_dir(&root).unwrap();
    let engine = Engine::new(&root).unwrap();
    let long = "a".repeat(256);
    for name in [
        "",
        ".",
        "..",
        ".cache",
        "../away",
        "a/b",
        "a\\b",
        "/tmp/away",
        "C:",
        "what?",
        "a\nb",
        " app",
        "app ",
        "app.",
        "nul",
        "COM1.txt",
        "COM¹",
        "com².log",
        "Lpt³",
        "LPT¹.tar.gz",
        "com0",
        "LPt0.LOG",
        "conin$ .tar.gz",
        "CONOUT$",
        long.as_str(),
    ] {
        let refused = engine
            .create_project(CreateProject {
                name: name.to_owned(),
            })
            .expect_err(name);
        assert_eq!(refused.code, ErrorCode::InvalidArgument, "{name:?}");
    }
    // No refused name made a folder, in the root or next to it.
    assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
    assert_eq!(
        std::fs::read_dir(root.parent().unwrap()).unwrap().count(),
        1
    );

    for name in [
        "app",
        "app.feature",
        "my app",
        "앱",
        "console",
        "COM10",
        "LPT00",
        "CONIN",
        "a.b.c",
        "COM⁴",
    ] {
        engine
            .create_project(CreateProject {
                name: name.to_owned(),
            })
            .expect(name);
        assert!(root.join(name).is_dir(), "{name}");
    }
}

#[cfg(unix)]
#[test]
fn a_root_that_moved_takes_no_new_project() {
    let base = tempfile::tempdir().unwrap();
    let base = base.path().canonicalize().unwrap();
    let root = base.join("root");
    std::fs::create_dir(&root).unwrap();
    let engine = Engine::new(&root).unwrap();
    // The path of the root leads to another folder now, so the path of a
    // new project would not be the folder that the engine makes.
    std::fs::rename(&root, base.join("moved")).unwrap();
    std::fs::create_dir(&root).unwrap();

    let refused = engine
        .create_project(CreateProject {
            name: "app".to_owned(),
        })
        .unwrap_err();
    assert_eq!(refused.code, ErrorCode::FailedPrecondition);
    assert!(!base.join("moved/app").exists());
    assert!(!root.join("app").exists());

    // The root at its path again takes the project, with its path.
    std::fs::remove_dir(&root).unwrap();
    std::fs::rename(base.join("moved"), &root).unwrap();
    let project = engine
        .create_project(CreateProject {
            name: "app".to_owned(),
        })
        .unwrap();
    assert!(Path::new(&project.path).is_dir());
    assert_eq!(Path::new(&project.path), root.join("app"));
}

#[cfg(unix)]
#[test]
fn a_link_out_of_the_root_is_not_a_project() {
    let base = tempfile::tempdir().unwrap();
    let base = base.path().canonicalize().unwrap();
    let root = base.join("root");
    std::fs::create_dir_all(root.join("inside")).unwrap();
    std::fs::create_dir(base.join("outside")).unwrap();
    std::os::unix::fs::symlink(base.join("outside"), root.join("away")).unwrap();
    std::os::unix::fs::symlink("inside", root.join("near")).unwrap();
    let engine = Engine::new(&root).unwrap();

    let names: Vec<String> = engine
        .list_projects(ListProjects {})
        .unwrap()
        .into_iter()
        .map(|project| project.name)
        .collect();
    assert_eq!(names, ["inside", "near"]);
}

#[test]
fn hello_answers_the_root_and_refuses_another_protocol() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().canonicalize().unwrap();
    let engine = Engine::new(&root).unwrap();

    let Response::Welcome(welcome) = engine
        .handle(Request::Hello(Hello {
            protocol: PROTOCOL_VERSION,
        }))
        .unwrap()
    else {
        panic!("hello answers a welcome");
    };
    assert_eq!(welcome.protocol, PROTOCOL_VERSION);
    assert_eq!(welcome.root, root.to_string_lossy());

    // The error names both versions and the side to update.
    for (protocol, older) in [
        (PROTOCOL_VERSION - 1, "client"),
        (PROTOCOL_VERSION + 1, "engine"),
    ] {
        let refused = engine.hello(Hello { protocol }).unwrap_err();
        assert_eq!(refused.code, ErrorCode::FailedPrecondition);
        assert_eq!(
            refused.message,
            format!(
                "The protocols differ: client {protocol}, engine {PROTOCOL_VERSION}. Update the {older}."
            )
        );
    }
}

#[test]
fn the_root_comes_from_the_variable_or_the_home_folder() {
    let base = tempfile::tempdir().unwrap();
    let base = base.path().canonicalize().unwrap();

    // A set value MUST be an absolute path to a folder.
    let set = base.join("projects");
    std::fs::create_dir(&set).unwrap();
    assert_eq!(projects_root(Some(set.clone().into()), None).unwrap(), set);
    for value in [
        "relative/projects",
        &*base.join("missing").to_string_lossy(),
    ] {
        let refused = projects_root(Some(value.into()), Some(base.clone())).unwrap_err();
        assert_eq!(refused.code, ErrorCode::FailedPrecondition, "{value}");
    }

    // Else the root is `vvorkflow` in the home folder, which the engine makes.
    let home = base.join("home");
    std::fs::create_dir(&home).unwrap();
    for value in [None, Some("".into())] {
        assert_eq!(
            projects_root(value, Some(home.clone())).unwrap(),
            home.join("vvorkflow")
        );
    }
    assert!(home.join("vvorkflow").is_dir());

    // A file in its place, or no home folder, stops the engine.
    let other = base.join("other");
    std::fs::create_dir(&other).unwrap();
    write(&other.join("vvorkflow"), "not a folder\n");
    for home in [Some(other), None] {
        let refused = projects_root(None, home).unwrap_err();
        assert_eq!(refused.code, ErrorCode::FailedPrecondition);
    }
}

#[cfg(unix)]
#[test]
fn a_project_with_a_broken_git_link_is_still_git() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().canonicalize().unwrap();
    std::fs::create_dir(root.join("app")).unwrap();
    std::os::unix::fs::symlink("../gone", root.join("app/.git")).unwrap();
    let projects = Engine::new(&root)
        .unwrap()
        .list_projects(ListProjects {})
        .unwrap();
    assert!(projects[0].git);
}

// macOS refuses a file name that is not UTF-8, so only Linux can make one.
#[cfg(target_os = "linux")]
#[test]
fn a_name_that_is_not_utf8_is_not_a_project() {
    use std::os::unix::ffi::OsStrExt;
    let base = tempfile::tempdir().unwrap();
    let root = base.path().canonicalize().unwrap();
    std::fs::create_dir(root.join(std::ffi::OsStr::from_bytes(b"bad\xff"))).unwrap();
    std::fs::create_dir(root.join("bad\u{fffd}")).unwrap();
    let names: Vec<String> = Engine::new(&root)
        .unwrap()
        .list_projects(ListProjects {})
        .unwrap()
        .into_iter()
        .map(|project| project.name)
        .collect();
    assert_eq!(names, ["bad\u{fffd}"]);

    let not_text = root.join(std::ffi::OsStr::from_bytes(b"root\xff"));
    std::fs::create_dir(&not_text).unwrap();
    let refused = projects_root(Some(not_text.into()), None).unwrap_err();
    assert_eq!(refused.code, ErrorCode::FailedPrecondition);
}

/// A name with no exact text as UTF-8: a byte that is not UTF-8 on Linux,
/// and a surrogate with no pair on Windows. macOS refuses such a name.
#[cfg(target_os = "linux")]
fn not_utf8(name: &str) -> std::ffi::OsString {
    use std::os::unix::ffi::OsStringExt;
    let mut bytes = name.as_bytes().to_vec();
    bytes.push(0xff);
    std::ffi::OsString::from_vec(bytes)
}

#[cfg(windows)]
fn not_utf8(name: &str) -> std::ffi::OsString {
    use std::os::windows::ffi::OsStringExt;
    let mut units: Vec<u16> = name.encode_utf16().collect();
    units.push(0xd800);
    std::ffi::OsString::from_wide(&units)
}

/// A listing leaves out a name that is not UTF-8, so that no two entries
/// have one name in the protocol, and `folder.open` refuses a folder whose
/// path is not UTF-8, also through a link with a UTF-8 name.
#[cfg(any(target_os = "linux", windows))]
#[test]
fn a_name_that_is_not_utf8_never_reaches_the_protocol() {
    let base = tempfile::tempdir().unwrap();
    let folder = base.path().join("notes");
    let bad = folder.join(not_utf8("bad"));
    std::fs::create_dir_all(&bad).unwrap();
    std::fs::create_dir(folder.join("bad\u{fffd}")).unwrap();
    write(&folder.join("a.md"), "a\n");
    let engine = engine();
    engine
        .open_folder(OpenFolder {
            path: text(&folder),
            ..Default::default()
        })
        .unwrap();
    let names: Vec<String> = engine
        .list_directory(ListDirectory {
            worktree: text(&folder),
            path: String::new(),
        })
        .unwrap()
        .into_iter()
        .map(|entry| entry.name)
        .collect();
    assert_eq!(names, ["bad\u{fffd}", "a.md"]);

    let link = base.path().canonicalize().unwrap().join("link");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&bad, &link).unwrap();
    #[cfg(windows)]
    std::os::windows::fs::symlink_dir(&bad, &link).unwrap();
    let refused = engine
        .open_folder(OpenFolder {
            path: link.to_str().unwrap().to_owned(),
            ..Default::default()
        })
        .unwrap_err();
    assert_eq!(refused.code, ErrorCode::InvalidArgument);
}

/// Git status leaves out a path that is not UTF-8. Git for Windows cannot
/// write a surrogate with no pair as UTF-8, so only Linux checks it.
#[cfg(target_os = "linux")]
#[test]
fn git_status_leaves_out_a_path_that_is_not_utf8() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    write(&main.join(not_utf8("bad")), "a\n");
    write(&main.join("bad\u{fffd}"), "b\n");
    let engine = engine();
    engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();
    let paths: Vec<String> = engine
        .read_status(ReadStatus {
            worktree: text(&main),
        })
        .unwrap()
        .into_iter()
        .map(|changed| changed.path)
        .collect();
    assert_eq!(paths, ["bad\u{fffd}"]);
}

#[test]
fn linked_checkouts_are_separate_from_their_parent_and_git_data() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let nested = main.join(".claude/worktrees/task");
    let managed = base.path().join(".worktrees/app/test");
    for path in [&nested, &managed] {
        assert!(git(
            &main,
            &["worktree", "add", "--detach", path.to_str().unwrap()]
        ));
    }
    write(&main.join(".claude/worktrees/notes.txt"), "unrelated");
    let engine = Engine::new(&base.path().canonicalize().unwrap()).unwrap();
    let opened = engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(opened.worktrees.len(), 3);
    for path in [&nested, &managed] {
        assert!(
            listed(&engine, &text(path))
                .unwrap()
                .contains(&"README.md".into())
        );
    }
    assert_eq!(
        engine
            .read_file(vvorkflow_protocol::ReadFile {
                worktree: text(&main),
                path: ".claude/worktrees/task/README.md".into()
            })
            .unwrap_err()
            .code,
        ErrorCode::PermissionDenied
    );
    let entries = engine
        .list_directory(ListDirectory {
            worktree: text(&main),
            path: ".claude/worktrees".into(),
        })
        .unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].name, "notes.txt");
    assert!(
        !listed(&engine, &text(&main))
            .unwrap()
            .iter()
            .any(|p| p.starts_with(".claude/worktrees/task/"))
    );
    assert_eq!(
        engine
            .open_folder(OpenFolder {
                path: text(&main.join(".git/worktrees")),
                ..Default::default()
            })
            .unwrap_err()
            .code,
        ErrorCode::PermissionDenied
    );
    assert_eq!(
        engine
            .delete_entry(vvorkflow_protocol::DeleteEntry {
                worktree: text(&main),
                path: ".claude".into()
            })
            .unwrap_err()
            .code,
        ErrorCode::PermissionDenied
    );
}

/// A link at `link` to the folder `target`, relative to the folder of the
/// link: a relative symbolic link on Unix, which the handle of the root
/// follows, and on Windows a junction, which needs no privilege and holds
/// the full path of its target.
fn link_folder(target: &str, link: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    {
        let status = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(link.parent().unwrap().join(target.replace('/', "\\")))
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
    }
}

/// A nested worktree is out of reach by each name of it, as the private
/// folder is: another letter case, a name with a dot at its end, which
/// Windows reads as the same name, and a link or a junction into it or into
/// a folder above it. A delete or a move of a folder above it, also in
/// another letter case, never takes it along.
#[test]
fn a_nested_worktree_is_out_of_reach_by_each_name_and_each_link() {
    use vvorkflow_protocol::{DeleteEntry, ReadFile, RenameEntry, WriteFile};
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let nested = main.join("sub").join("wt");
    assert!(git(
        &main,
        &["worktree", "add", "--detach", nested.to_str().unwrap()]
    ));
    // A name that only the file system reads in another letter case.
    let unicode = main.join("\u{e4}");
    assert!(git(
        &main,
        &["worktree", "add", "--detach", unicode.to_str().unwrap()]
    ));
    write(
        &main.join("sub").join("notes.txt"),
        "a file of the main worktree",
    );
    link_folder("sub/wt", &main.join("into"));
    link_folder("sub", &main.join("up"));
    let engine = Engine::new(&base.path().canonicalize().unwrap()).unwrap();
    engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();
    let worktree = text(&main);
    let refused = |result: Result<(), vvorkflow_protocol::EngineError>, case: &str| {
        assert_eq!(
            result.unwrap_err().code,
            ErrorCode::PermissionDenied,
            "{case}"
        );
    };
    for path in [
        "sub/wt/README.md",
        "SUB/WT/README.md",
        "sub/Wt/README.md",
        "sub/wt./README.md",
        "sub/wt /README.md",
        "into/README.md",
        "up/wt/README.md",
    ] {
        let read = engine.read_file(ReadFile {
            worktree: worktree.clone(),
            path: path.into(),
        });
        refused(read.map(drop), &format!("read {path}"));
        let write = engine.write_file(WriteFile {
            worktree: worktree.clone(),
            path: path.replace("README.md", "new.txt"),
            text: "x".into(),
            expected: None,
        });
        refused(write.map(drop), &format!("write {path}"));
    }
    for path in ["SUB/WT", "into", "up/wt"] {
        let list = engine.list_directory(ListDirectory {
            worktree: worktree.clone(),
            path: path.into(),
        });
        refused(list.map(drop), &format!("list {path}"));
    }
    for path in ["sub", "Sub", "SUB", "up/wt", "into/README.md"] {
        let delete = engine.delete_entry(DeleteEntry {
            worktree: worktree.clone(),
            path: path.into(),
        });
        refused(delete, &format!("delete {path}"));
        let rename = engine.rename_entry(RenameEntry {
            worktree: worktree.clone(),
            from: path.into(),
            to: "moved".into(),
        });
        refused(rename, &format!("rename {path}"));
    }
    // ASCII letters compare in the text, and other letters as entries of a
    // file system that reads them in any letter case.
    let read = engine.read_file(ReadFile {
        worktree: worktree.clone(),
        path: "\u{c4}/README.md".into(),
    });
    if cfg!(any(windows, target_os = "macos")) {
        refused(
            read.map(drop),
            "read the other letter case of a nested worktree",
        );
    } else {
        assert_eq!(read.unwrap_err().code, ErrorCode::NotFound);
    }
    // The main worktree keeps its own files beside the nested worktree.
    assert!(
        engine
            .read_file(ReadFile {
                worktree: worktree.clone(),
                path: "sub/notes.txt".into(),
            })
            .is_ok()
    );
    assert!(nested.join("README.md").exists());
    assert!(!nested.join("new.txt").exists());
    assert!(!main.join("moved").exists());
}

/// Adds a linked worktree at a path that need not be UTF-8.
#[cfg(target_os = "linux")]
fn add_worktree(main: &Path, path: &Path) {
    use std::ffi::OsStr;
    let arguments = [
        OsStr::new("worktree"),
        OsStr::new("add"),
        OsStr::new("--detach"),
    ];
    assert!(git(main, &[&arguments[..], &[path.as_os_str()]].concat()));
}

/// The engine never reads a path that git writes with a replacement
/// character, and leaves out a worktree whose path is not UTF-8. So a
/// registered worktree whose path is not UTF-8 never stands for an ordinary
/// folder whose name has a replacement character in its place.
#[cfg(target_os = "linux")]
#[test]
fn a_worktree_that_is_not_utf8_never_stands_for_another_folder() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    add_worktree(&main, &base.path().join(not_utf8("bad")));
    std::fs::create_dir(base.path().join("bad\u{fffd}")).unwrap();
    let opened = engine()
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(opened.pending, [text(&base.path().join("app.feature"))]);
}

/// A folder whose name is the path of a nested worktree with a replacement
/// character is not that worktree, so the listing shows it.
#[cfg(target_os = "linux")]
#[test]
fn a_folder_named_like_a_nested_worktree_that_is_not_utf8_is_listed() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    add_worktree(&main, &main.join(not_utf8("bad")));
    std::fs::create_dir(main.join("bad\u{fffd}")).unwrap();
    let engine = engine();
    engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();
    let names: Vec<String> = engine
        .list_directory(ListDirectory {
            worktree: text(&main),
            path: String::new(),
        })
        .unwrap()
        .into_iter()
        .map(|entry| entry.name)
        .collect();
    assert!(names.contains(&"bad\u{fffd}".to_owned()), "{names:?}");
}

/// Git status never reads the original path of a rename as a record of its
/// own when the new path is not UTF-8, also when it looks like a record.
#[cfg(target_os = "linux")]
#[test]
fn git_status_skips_the_original_path_of_a_rename_that_is_not_utf8() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    write(&main.join("? ghost"), "old\n");
    assert!(git(&main, &["add", "."]));
    assert!(git(&main, &["commit", "-qm", "old"]));
    std::fs::rename(main.join("? ghost"), main.join(not_utf8("new"))).unwrap();
    assert!(git(&main, &["add", "-A"]));
    write(&main.join("normal"), "ok\n");
    let engine = engine();
    engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();
    let paths: Vec<String> = engine
        .read_status(ReadStatus {
            worktree: text(&main),
        })
        .unwrap()
        .into_iter()
        .map(|changed| changed.path)
        .collect();
    assert_eq!(paths, ["normal"]);
}

/// A checkout whose git directory is not UTF-8 opens, and two such
/// directories get two repository IDs.
#[cfg(target_os = "linux")]
#[test]
fn checkouts_with_git_directories_that_are_not_utf8_open_with_their_own_ids() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStringExt;
    let base = tempfile::tempdir().unwrap();
    let ids: Vec<String> = [0xfe_u8, 0xff]
        .into_iter()
        .enumerate()
        .map(|(index, last)| {
            let project = base.path().join(format!("project{index}"));
            std::fs::create_dir(&project).unwrap();
            let data = base
                .path()
                .join(std::ffi::OsString::from_vec(vec![b'g', last]));
            let init = [
                OsStr::new("init"),
                OsStr::new("-q"),
                OsStr::new("--separate-git-dir"),
            ];
            assert!(git(&project, &[&init[..], &[data.as_os_str()]].concat()));
            engine()
                .open_folder(OpenFolder {
                    path: text(&project),
                    ..Default::default()
                })
                .unwrap()
                .repository_id
                .unwrap()
        })
        .collect();
    assert_ne!(ids[0], ids[1]);
}

/// A worktree keeps each registered worktree inside it out of its requests,
/// also after a sibling opens with the main worktree approved and that
/// nested worktree still pending.
#[test]
fn a_sibling_open_keeps_the_nested_worktrees_of_the_main_worktree() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let nested = main.join("wt/task");
    assert!(git(
        &main,
        &["worktree", "add", "--detach", nested.to_str().unwrap()]
    ));
    let engine = engine();
    let read = || {
        engine.read_file(vvorkflow_protocol::ReadFile {
            worktree: text(&main),
            path: "wt/task/README.md".into(),
        })
    };
    engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(read().unwrap_err().code, ErrorCode::PermissionDenied);
    let sibling = engine
        .open_folder(OpenFolder {
            path: text(&base.path().join("app.feature")),
            approved: vec![text(&main)],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(sibling.pending, [text(&nested)]);
    assert_eq!(read().unwrap_err().code, ErrorCode::PermissionDenied);
}

#[test]
fn remote_discovery_omits_even_approved_paths_outside_the_projects_root() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let engine = Engine::new(&main.canonicalize().unwrap()).unwrap();
    let outside = text(&base.path().join("app.feature"));
    let request = OpenFolder {
        path: text(&main),
        worktree_root: Some(text(base.path())),
        approved: vec![outside.clone()],
    };
    // A remote request that the engine process did not admit is refused.
    assert_eq!(
        engine.open_remote_folder(request.clone()).unwrap_err().code,
        ErrorCode::PermissionDenied
    );
    let opened = engine
        .admitted(engine.admission(), || engine.open_remote_folder(request))
        .unwrap();
    assert_eq!(opened.worktrees.len(), 1);
    assert!(opened.pending.is_empty());
    assert_eq!(
        listed(&engine, &outside).unwrap_err().code,
        ErrorCode::PermissionDenied
    );
}

#[cfg(unix)]
#[test]
fn a_symlink_cannot_expand_the_managed_root() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let engine = Engine::new(base.path()).unwrap();
    std::os::unix::fs::symlink(base.path(), base.path().join(".worktrees")).unwrap();
    let opened = engine
        .open_folder(OpenFolder {
            path: text(&main),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(opened.worktrees.len(), 1);
    assert_eq!(opened.pending, [text(&base.path().join("app.feature"))]);
}
