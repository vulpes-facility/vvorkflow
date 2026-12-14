//! Run only on temporary repositories. No user identity, hooks or signing.
use std::{fs, process::Command};
use vvorkflow_engine::Engine;
use vvorkflow_protocol::{
    ErrorCode, GitAction::*, GitBlame, GitCommitFiles, GitPatch, GitSnapshot, GitUpdate, OpenFolder,
};

#[test]
fn git_actions_are_explicit_and_blame_follows_inserted_lines() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let tree = root.join("sample");
    fs::create_dir(&tree).unwrap();
    let git = |args: &[&str]| {
        assert!(
            Command::new("git")
                .current_dir(&tree)
                .args(args)
                .status()
                .unwrap()
                .success()
        )
    };
    git(&["init", "--quiet", "-b", "main"]);
    for (key, value) in [
        ("user.name", "Example"),
        ("user.email", "test@example.com"),
        ("commit.gpgsign", "false"),
        ("core.hooksPath", "disabled"),
        ("core.autocrlf", "false"),
    ] {
        git(&["config", key, value]);
    }
    let engine = Engine::new(&root).unwrap();
    let worktree = tree.to_string_lossy().into_owned();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
        })
        .unwrap();
    let state = || engine.git_state(&worktree).unwrap();
    let revision = state().revision;
    let path = "code [1].txt";
    fs::write(tree.join(path), "one\ntwo\n").unwrap();
    let invoke = |action, value: &str, expected: String| {
        engine.git_update(GitUpdate {
            worktree: worktree.clone(),
            action,
            value: value.to_owned(),
            expected,
        })
    };
    let run = |action, value: &str| invoke(action, value, state().revision).unwrap();
    assert_eq!(
        invoke(Stage, path, revision).unwrap_err().code,
        ErrorCode::Conflict
    );
    assert!(invoke(Stage, "../other", state().revision).is_err());
    assert!(invoke(Stage, "*", state().revision).is_err());
    assert!(invoke(Commit, "empty", state().revision).is_err());
    run(Stage, path);
    assert_eq!(state().changes[0].index, "A");
    run(Unstage, path);
    assert_eq!(state().changes[0].working, "?");
    run(Stage, path);
    run(Commit, "initial");
    assert!(state().changes.is_empty());
    let head = state().head;
    run(CreateBranch, "feature/demo");
    let blame = |line| {
        engine
            .git_blame(GitBlame {
                worktree: worktree.clone(),
                path: path.into(),
                contents: Some("new\none\ntwo\n".into()),
                version: String::new(),
                line,
            })
            .unwrap()
    };
    let disk = engine
        .read_file(vvorkflow_protocol::ReadFile {
            worktree: worktree.clone(),
            path: path.into(),
        })
        .unwrap();
    let clean = GitBlame {
        worktree: worktree.clone(),
        path: path.into(),
        contents: None,
        version: disk.version,
        line: 1,
    };
    assert_eq!(engine.git_blame(clean.clone()).unwrap().commit, head);
    let record = blame(3);
    assert_eq!(record.commit, head);
    assert_eq!(record.author, "Example");
    assert_eq!(record.summary, "initial");
    assert_eq!(record.branch, "feature/demo");
    assert_eq!(record.contains, ["feature/demo", "main"]);
    assert!(record.time > 0);
    assert!(blame(1).commit.is_empty());
    fs::write(tree.join(path), "staged\n").unwrap();
    run(Stage, path);
    fs::write(tree.join(path), "working\n").unwrap();
    let patch = |staged| {
        engine
            .git_patch(GitPatch {
                worktree: worktree.clone(),
                path: path.into(),
                staged,
            })
            .unwrap()
            .patch
    };
    let read = |revision: &str| {
        engine.git_snapshot(GitSnapshot {
            worktree: worktree.clone(),
            path: path.into(),
            revision: revision.into(),
        })
    };
    assert_eq!(read("index").unwrap().text, "staged\n");
    assert_eq!(read(&head).unwrap().text, "one\ntwo\n");
    assert_eq!(read("main").unwrap_err().code, ErrorCode::InvalidArgument);
    assert_eq!(
        read(&format!("{head}^")).unwrap_err().code,
        ErrorCode::NotFound
    );
    assert!(patch(true).contains("+staged"));
    assert!(patch(false).contains("+working"));
    assert_eq!(
        engine.git_blame(clean).unwrap_err().code,
        ErrorCode::Conflict
    );
    let snapshot = state();
    assert_eq!(snapshot.changes[0].working, "M");
    assert_eq!(snapshot.changes[0].index, "M");
    run(Stage, path);
    assert!(invoke(Commit, "stale", snapshot.revision).is_err());
    run(Unstage, path);
    run(Stage, path);
    run(Commit, "second");
    let log = engine.git_history(&worktree).unwrap();
    assert_eq!(log.len(), 2);
    assert_eq!(log[0].summary, "second");
    assert_eq!(log[1].commit, head);
    assert_eq!(
        read(&format!("{}^", log[0].commit)).unwrap().text,
        "one\ntwo\n"
    );
    for entry in log {
        let files = engine
            .git_commit_files(GitCommitFiles {
                worktree: worktree.clone(),
                commit: entry.commit,
            })
            .unwrap();
        assert_eq!(files.paths, [path]);
    }
    run(SwitchBranch, "main");
    assert_eq!(state().branch, "main");
    assert!(invoke(SwitchBranch, "--discard-changes", state().revision).is_err());
    fs::write(tree.join(path), "local changes\n").unwrap();
    assert!(invoke(SwitchBranch, "feature/demo", state().revision).is_err());
    assert_eq!(
        fs::read_to_string(tree.join(path)).unwrap(),
        "local changes\n"
    );
}
