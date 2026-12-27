//! Run only on temporary repositories. No user identity or signing, and no
//! hook but the one of a test repository.

// A test thread is a caller of the engine, as a thread of the engine process is.
#![allow(clippy::disallowed_methods)]

use std::time::{Duration, Instant};
use std::{fs, process::Command};
use vvorkflow_engine::Engine;
use vvorkflow_protocol::{
    ErrorCode, GitAction::*, GitBlame, GitCommitFiles, GitPatch, GitSnapshot, GitUpdate,
    OpenFolder, ReadFile, WriteFile,
};

/// A commit runs outside the lock of the changes: while a hook of Git waits,
/// a read and a write of a file go on, and another change of Git in the
/// worktree is refused with the reason, until the commit ends.
#[test]
fn a_commit_that_waits_for_a_hook_holds_no_other_read_or_write() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let tree = root.join("sample");
    fs::create_dir_all(tree.join("hooks")).unwrap();
    let git = |args: &[&str]| {
        let status = Command::new("git")
            .current_dir(&tree)
            .args(args)
            .status()
            .unwrap();
        assert!(status.success());
    };
    git(&["init", "--quiet", "-b", "main"]);
    for (key, value) in [
        ("user.name", "Example"),
        ("user.email", "test@example.com"),
        ("commit.gpgsign", "false"),
        ("core.hooksPath", "hooks"),
        ("core.autocrlf", "false"),
    ] {
        git(&["config", key, value]);
    }
    // The hook tells that it runs, and waits until the test lets it go.
    let hook = tree.join("hooks").join("pre-commit");
    fs::write(
        &hook,
        "#!/bin/sh\n: > started\nwhile [ ! -f release ]; do sleep 0.05; done\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    fs::write(tree.join("a.txt"), "one\n").unwrap();
    let engine = Engine::new(&root).unwrap();
    let worktree = tree.to_string_lossy().into_owned();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
            ..Default::default()
        })
        .unwrap();
    let update = |action, value: &str| {
        engine.git_update(GitUpdate {
            worktree: worktree.clone(),
            action,
            value: value.to_owned(),
            expected: engine.git_state(&worktree).unwrap().revision,
            rows: None,
        })
    };
    update(Stage, "a.txt").unwrap();
    std::thread::scope(|scope| {
        let commit = scope.spawn(|| update(Commit, "first"));
        let started = Instant::now();
        while !tree.join("started").exists() {
            assert!(started.elapsed() < Duration::from_secs(20), "the hook runs");
            std::thread::sleep(Duration::from_millis(20));
        }
        // A read and a write that waited for the commit would never end:
        // the test lets the hook go then, and fails.
        let (done, answer) = std::sync::mpsc::channel();
        let (engine, worktree) = (&engine, &worktree);
        scope.spawn(move || {
            let read = engine.read_file(ReadFile {
                worktree: worktree.clone(),
                path: "a.txt".into(),
            });
            let write = engine.write_file(WriteFile {
                worktree: worktree.clone(),
                path: "b.txt".into(),
                text: "two\n".into(),
                expected: None,
            });
            let _ = done.send((read.map(drop), write.map(drop)));
        });
        let Ok((read, write)) = answer.recv_timeout(Duration::from_secs(10)) else {
            fs::write(tree.join("release"), "").unwrap();
            panic!("a read and a write wait for the commit");
        };
        assert!(read.is_ok(), "{read:?}");
        assert!(write.is_ok(), "{write:?}");
        let refused = update(Stage, "b.txt").unwrap_err();
        assert_eq!(refused.code, ErrorCode::FailedPrecondition);
        assert!(refused.message.contains("Git hook"), "{}", refused.message);
        fs::write(tree.join("release"), "").unwrap();
        commit.join().unwrap().unwrap();
    });
    // The commit ended, and Git changes go on.
    update(Stage, "b.txt").unwrap();
    assert!(engine.git_state(&worktree).unwrap().head.len() >= 7);
}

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
            ..Default::default()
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
            rows: None,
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
    let previous = state().revision;
    git(&["switch", "-q", "-c", "feature/demo"]);
    assert_eq!(state().branch, "feature/demo");
    assert_eq!(
        invoke(Stage, path, previous).unwrap_err().code,
        ErrorCode::Conflict
    );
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
    run(Commit, "second\n\nThe body of the second commit.");
    let log = engine
        .git_history(vvorkflow_protocol::GitHistory {
            worktree: worktree.clone(),
            path: None,
            commit: None,
            line: None,
            graph: None,
        })
        .unwrap();
    assert_eq!(log.len(), 2);
    assert_eq!(log[0].summary, "second");
    assert_eq!(
        log[0].message.as_deref(),
        Some("second\n\nThe body of the second commit.")
    );
    assert_eq!(log[1].commit, head);
    assert_eq!(log[1].message.as_deref(), Some("initial"));
    assert_eq!(
        read(&format!("{}^", log[0].commit)).unwrap().text,
        "one\ntwo\n"
    );
    for entry in log {
        let files = engine
            .git_commit_files(GitCommitFiles {
                worktree: worktree.clone(),
                commit: entry.commit,
                base: None,
            })
            .unwrap();
        assert_eq!(files.paths, [path]);
    }
    let history = |path: Option<String>, line, commit, graph| {
        engine
            .git_history(vvorkflow_protocol::GitHistory {
                worktree: worktree.clone(),
                path,
                line,
                commit,
                graph: Some(graph),
            })
            .unwrap()
    };
    assert_eq!(record.original, 2);
    assert_eq!(record.path, path);
    let line_history = history(
        Some(record.path),
        Some(record.original),
        Some(record.commit),
        false,
    );
    assert_eq!(line_history.len(), 1);
    assert_eq!(line_history[0].commit, head);
    let revisions = history(Some(path.into()), None, None, false);
    assert_eq!(revisions.len(), 2);
    assert_eq!(revisions[0].parents, std::slice::from_ref(&head));
    let target = revisions[0].commit.clone();
    let line_commits = history(Some(path.into()), Some(1), Some(target.clone()), false);
    assert_eq!(line_commits, revisions);
    let diff = engine
        .git_commit_files(GitCommitFiles {
            worktree: worktree.clone(),
            commit: target.clone(),
            base: Some(head.clone()),
        })
        .unwrap();
    assert_eq!(diff.paths, [path]);
    let baseline = "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl";
    fs::write(tree.join(path), baseline).unwrap();
    run(Stage, path);
    run(Commit, "more lines");
    let edited = "a\nnew\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nlast";
    fs::write(tree.join(path), edited).unwrap();
    let review = |staged| {
        engine
            .git_patch(GitPatch {
                worktree: worktree.clone(),
                path: path.into(),
                staged,
            })
            .unwrap()
    };
    let select = |action, patch: &vvorkflow_protocol::Patch, lines: &[&str]| {
        let rows = patch
            .patch
            .lines()
            .enumerate()
            .filter(|(_, line)| lines.contains(line))
            .map(|(i, _)| i as u32)
            .collect::<Vec<_>>();
        assert_eq!(rows.len(), lines.len());
        engine.git_update(GitUpdate {
            worktree: worktree.clone(),
            action,
            value: path.into(),
            expected: patch.revision.clone(),
            rows: Some(rows),
        })
    };
    let stale = review(false);
    fs::write(tree.join(path), "different").unwrap();
    assert_eq!(
        select(Stage, &stale, &["+new"]).unwrap_err().code,
        ErrorCode::Conflict
    );
    fs::write(tree.join(path), edited).unwrap();
    assert!(select(Stage, &review(false), &[" a"]).is_err());
    select(Stage, &review(false), &["-l", "+last"]).unwrap();
    assert_eq!(read("index").unwrap().text, baseline.to_owned() + "ast");
    select(Stage, &review(false), &["+new"]).unwrap();
    assert_eq!(read("index").unwrap().text, edited);
    select(Unstage, &review(true), &["+new"]).unwrap();
    assert_eq!(read("index").unwrap().text, baseline.to_owned() + "ast");
    select(Unstage, &review(true), &["-l", "+last"]).unwrap();
    assert_eq!(read("index").unwrap().text, baseline);
    assert_eq!(fs::read_to_string(tree.join(path)).unwrap(), edited);
    // Select two replacements across hunks and skip changes in the same hunk.
    let mixed = edited.replace("c\n", "C\n");
    fs::write(tree.join(path), &mixed).unwrap();
    select(Stage, &review(false), &["-c", "+C", "-l", "+last"]).unwrap();
    assert_eq!(
        read("index").unwrap().text,
        edited.replace("new\n", "").replace("c\n", "C\n")
    );
    select(Unstage, &review(true), &["-c", "+C", "-l", "+last"]).unwrap();
    assert_eq!(read("index").unwrap().text, baseline);
    assert_eq!(fs::read_to_string(tree.join(path)).unwrap(), mixed);
    git(&["restore", "--", path]);
    git(&["switch", "-q", "main"]);
    let graph = history(None, None, None, true);
    assert!(graph.iter().any(|entry| entry.commit == target));
    assert!(
        graph
            .iter()
            .any(|entry| entry.refs.contains("feature/demo"))
    );
    assert_eq!(state().branch, "main");
    assert_eq!(state().head, head);
    git(&[
        "merge",
        "--no-ff",
        "--quiet",
        "-m",
        "merge demo",
        "feature/demo",
    ]);
    let merged = history(None, None, None, true);
    assert_eq!(merged[0].parents.len(), 2);
    assert_eq!(merged[0].parents[0], head);
    assert_eq!(state().branch, "main");
}
