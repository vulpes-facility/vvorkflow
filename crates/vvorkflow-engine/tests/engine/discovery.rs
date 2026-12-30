//! Only these disposable, trusted fixtures ask Git to list the checkouts.
//! The engine must check registration text before any target lookup.

use super::*;
use std::collections::BTreeMap;
use std::fs;
use vvorkflow_protocol::Repository;

fn opened(folder: &Path) -> Repository {
    engine()
        .open_folder(OpenFolder { path: text(folder) })
        .unwrap()
}

fn compare(folder: &Path) {
    let output = Command::new("git")
        .current_dir(folder)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args(["worktree", "list", "--porcelain", "-z"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{:?}", output.stderr);
    let stdout = std::str::from_utf8(&output.stdout).unwrap();
    let mut expected = BTreeMap::new();
    for item in stdout.split("\0\0").filter(|s| !s.is_empty()) {
        let mut fields = item.split('\0');
        let path = fields.next().unwrap().strip_prefix("worktree ").unwrap();
        let rest: Vec<_> = fields.collect();
        if rest.contains(&"bare") || rest.iter().any(|s| s.starts_with("prunable")) {
            continue;
        }
        let root = folder.join(path);
        if root.is_dir() {
            let branch = rest
                .iter()
                .find_map(|field| field.strip_prefix("branch refs/heads/"));
            expected.insert(text(&root), branch.map(str::to_owned));
        }
    }
    let result = opened(folder);
    assert_eq!(
        result
            .worktrees
            .iter()
            .filter(|t| t.current)
            .map(|t| t.path.clone())
            .collect::<Vec<_>>(),
        [text(folder)]
    );
    let count = result.worktrees.len();
    let seen: BTreeMap<_, _> = result
        .worktrees
        .into_iter()
        .map(|tree| (tree.path, tree.branch))
        .collect();
    assert_eq!(seen, expected, "{stdout:?}");
    assert_eq!(count, expected.len());
}

#[test]
fn matches_git_after_moves_locks_detach_and_removal() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let feature = base.path().join("app.feature");
    let moved = base.path().join("moved branch");
    let detached = base.path().join("detached");
    let gone = base.path().join("gone");
    for dir in [&detached, &gone] {
        assert!(git(
            &main,
            &["worktree", "add", "-q", "--detach", dir.to_str().unwrap()]
        ));
    }
    assert!(git(
        &main,
        &[
            "worktree",
            "move",
            feature.to_str().unwrap(),
            moved.to_str().unwrap()
        ]
    ));
    assert!(git(&main, &["worktree", "lock", moved.to_str().unwrap()]));
    fs::remove_dir_all(gone).unwrap();
    compare(&main);
    compare(&moved);
    compare(&detached);
}

#[test]
fn matches_git_with_relative_registration_paths() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let help = Command::new("git")
        .current_dir(&main)
        .args(["worktree", "add", "-h"])
        .output()
        .unwrap();
    if ![help.stdout, help.stderr]
        .iter()
        .any(|s| String::from_utf8_lossy(s).contains("relative-paths"))
    {
        return;
    }
    let linked = base.path().join("relative");
    assert!(git(
        &main,
        &[
            "worktree",
            "add",
            "--relative-paths",
            "-q",
            "--detach",
            linked.to_str().unwrap()
        ]
    ));
    compare(&main);
    compare(&linked);
}

#[test]
fn a_bare_main_has_no_row_but_its_linked_checkouts_do() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    assert!(git(
        base.path(),
        &["clone", "-q", "--bare", main.to_str().unwrap(), "bare.git"]
    ));
    let bare = base.path().join("bare.git");
    for name in ["first", "second"] {
        assert!(git(
            &bare,
            &[
                "worktree",
                "add",
                "-q",
                "--detach",
                base.path().join(name).to_str().unwrap()
            ]
        ));
    }
    compare(&base.path().join("first"));
}

#[test]
fn selection_does_not_need_a_registration_for_a_submodule_or_separate_git_dir() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let parent = base.path().join("parent");
    fs::create_dir(&parent).unwrap();
    assert!(git(&parent, &["init", "-q"]));
    assert!(git(
        &parent,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            "-q",
            main.to_str().unwrap(),
            "child"
        ]
    ));
    let separate = base.path().join("separate");
    fs::create_dir(&separate).unwrap();
    assert!(git(
        &separate,
        &[
            "init",
            "-q",
            "--separate-git-dir",
            base.path().join("data").to_str().unwrap()
        ]
    ));
    for selected in [&parent.join("child"), &separate] {
        let repo = opened(selected);
        assert!(repo.git);
        assert_eq!(repo.worktrees.len(), 1, "{repo:?}");
        assert_eq!(repo.worktrees[0].path, text(selected));
        assert!(repo.worktrees[0].current);
    }
}

#[test]
fn a_forged_backlink_or_an_unrelated_checkout_does_not_open_or_block_a_sibling() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let reg = main.join(".git/worktrees");
    let healthy = base.path().join("app.feature");
    let wrong = base.path().join("wrong");
    fs::create_dir(&wrong).unwrap();
    assert!(git(&wrong, &["init", "-q"]));
    let other = base.path().join("other");
    // The alleged checkout points to a real registration, but not its own.
    write(
        &other.join(".git"),
        &format!("gitdir: {}\n", reg.join("app.feature").display()),
    );
    for (name, target) in [("foreign", &wrong), ("spoof", &other)] {
        let admin = reg.join(name);
        write(
            &admin.join("gitdir"),
            &format!("{}\n", target.join(".git").display()),
        );
        write(&admin.join("commondir"), "../..\n");
        write(&admin.join("HEAD"), "ref: refs/heads/claimed\n");
    }
    let access = engine();
    let result = access
        .open_folder(OpenFolder { path: text(&main) })
        .unwrap();
    assert_eq!(
        result
            .worktrees
            .iter()
            .map(|w| w.path.clone())
            .collect::<Vec<_>>(),
        [text(&main), text(&healthy)]
    );
    for denied in [&wrong, &other] {
        assert_eq!(
            listed(&access, &text(denied)).unwrap_err().code,
            ErrorCode::PermissionDenied
        );
    }
}

#[test]
fn the_selected_checkout_is_current_even_when_the_main_is_out_of_reach() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let linked = base.path().join("app.feature");
    let engine = Engine::new(&linked.canonicalize().unwrap()).unwrap();
    let repo = engine
        .admitted(engine.admission(), || {
            engine.open_remote_folder(OpenFolder {
                path: text(&linked),
            })
        })
        .unwrap();
    assert_eq!(repo.name, "app.feature");
    assert_eq!(repo.worktrees.len(), 1);
    assert!(repo.worktrees[0].current);
    assert_eq!(repo.worktrees[0].path, text(&linked));
    assert_eq!(
        listed(&engine, &text(&main)).unwrap_err().code,
        ErrorCode::PermissionDenied
    );
}

#[test]
fn the_head_stub_of_a_reftable_repo_never_names_a_branch() {
    let base = tempfile::tempdir().unwrap();
    if !git(
        base.path(),
        &["init", "-q", "--ref-format=reftable", "repo"],
    ) {
        return;
    }
    let main = base.path().join("repo");
    assert!(git(&main, &["commit", "--allow-empty", "-qm", "initial"]));
    assert!(git(
        &main,
        &["worktree", "add", "-q", "-b", "other", "../other"]
    ));
    assert!(git(
        &main,
        &["worktree", "add", "-q", "--detach", "../detached"]
    ));
    compare(&main);
    compare(&base.path().join("other"));
}

#[test]
fn a_linked_checkout_can_have_a_head_without_a_displayable_branch() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let path = text(&base.path().join("app.feature"));
    for head in [
        b"ref: refs/tags/v1\n".as_slice(),
        b"ref: refs/heads/topic-\xff\n",
    ] {
        fs::write(main.join(".git/worktrees/app.feature/HEAD"), head).unwrap();
        let repo = opened(&main);
        assert_eq!(repo.worktrees.len(), 2);
        let linked = repo
            .worktrees
            .iter()
            .find(|tree| tree.path == path)
            .unwrap();
        assert_eq!(linked.branch, None);
    }
}

#[test]
fn invalid_or_oversized_files_skip_only_that_registration() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    for (name, file, bad) in [
        ("badhead", "HEAD", "ref: refs/heads/a..b\n"),
        ("broken", "commondir", "..\n"),
        ("has-nul", "gitdir", "bad\0path"),
        ("long", ".git", &"x".repeat(128 * 1024)),
        ("empty", "HEAD", ""),
    ] {
        let target = base.path().join(name);
        assert!(git(
            &main,
            &[
                "worktree",
                "add",
                "-q",
                "--detach",
                target.to_str().unwrap()
            ]
        ));
        let path = if file == ".git" {
            target.join(".git")
        } else {
            main.join(".git/worktrees").join(name).join(file)
        };
        write(&path, bad);
    }
    let trees = opened(&main).worktrees;
    assert_eq!(
        trees.iter().map(|t| t.path.clone()).collect::<Vec<_>>(),
        [text(&main), text(&base.path().join("app.feature"))]
    );
}

#[cfg(unix)]
#[test]
fn a_fifo_or_link_in_place_of_a_registration_cannot_open_a_root() {
    use std::os::unix::fs::symlink;
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    // Git itself can inspect earlier registrations during worktree add.
    let entries = ["gitdir", "commondir", "HEAD", ".git", "gitdir"];
    for n in 0..entries.len() {
        assert!(git(
            &main,
            &["worktree", "add", "-q", "--detach", &format!("../tree{n}")]
        ));
    }
    for (n, entry) in entries.iter().enumerate() {
        let name = format!("tree{n}");
        let target = base.path().join(&name);
        let path = if *entry == ".git" {
            target.join(".git")
        } else {
            main.join(".git/worktrees").join(name).join(entry)
        };
        let saved = path.with_extension("old");
        fs::rename(&path, &saved).unwrap();
        if n == 4 {
            symlink(&saved, &path).unwrap();
        } else {
            assert!(
                Command::new("mkfifo")
                    .arg(&path)
                    .status()
                    .unwrap()
                    .success()
            );
        }
    }
    assert_eq!(opened(&main).worktrees.len(), 2);
    let registry = main.join(".git/worktrees");
    let real = main.join(".git/other");
    fs::rename(&registry, &real).unwrap();
    symlink(&real, &registry).unwrap();
    assert_eq!(opened(&main).worktrees.len(), 1);
}

#[test]
fn a_selected_core_worktree_and_its_linked_checkout_open_without_exposing_metadata() {
    let base = tempfile::tempdir().unwrap();
    let selected = base.path().join("app");
    let data = base.path().join("metadata");
    fs::create_dir(&selected).unwrap();
    assert!(git(
        &selected,
        &["init", "-q", "--separate-git-dir", data.to_str().unwrap()]
    ));
    assert!(git(
        &selected,
        &["commit", "--allow-empty", "-qm", "initial"]
    ));
    assert!(git(
        &selected,
        &["config", "core.worktree", selected.to_str().unwrap()]
    ));
    assert!(git(
        &selected,
        &["worktree", "add", "--detach", "-q", "../linked"]
    ));
    let access = engine();
    let result = access
        .open_folder(OpenFolder {
            path: text(&selected),
        })
        .unwrap();
    assert_eq!(
        result
            .worktrees
            .iter()
            .map(|w| (w.path.clone(), w.current))
            .collect::<Vec<_>>(),
        [
            (text(&selected), true),
            (text(&base.path().join("linked")), false)
        ]
    );
    assert_eq!(
        listed(&access, &text(&data)).unwrap_err().code,
        ErrorCode::PermissionDenied
    );
}

#[test]
fn a_registration_cannot_turn_private_engine_data_into_a_root() {
    let base = tempfile::tempdir().unwrap();
    let main = repository(base.path());
    let private = base.path().join(".vvorkflow/secret");
    assert!(git(
        &main,
        &[
            "worktree",
            "add",
            "--detach",
            "-q",
            private.to_str().unwrap()
        ]
    ));
    let engine = Engine::new(&base.path().canonicalize().unwrap()).unwrap();
    let repo = engine
        .open_folder(OpenFolder { path: text(&main) })
        .unwrap();
    assert_eq!(repo.worktrees.len(), 2);
    assert_eq!(
        listed(&engine, &text(&private)).unwrap_err().code,
        ErrorCode::PermissionDenied
    );
}
