//! `entry.delete` moves an entry to the freedesktop trash, also with no
//! desktop (`docs/architecture.md`, "Files", "Entries", rule 3). The test
//! has a trash of its own, in a binary of its own, because it sets the
//! environment of the process.

#[cfg(target_os = "linux")]
#[test]
fn a_delete_moves_the_entry_to_the_freedesktop_trash() {
    use vvorkflow_engine::Engine;
    use vvorkflow_protocol::{DeleteEntry, OpenFolder};

    let base = tempfile::tempdir().unwrap();
    let data = base.path().join("data");
    std::fs::create_dir(&data).unwrap();
    // SAFETY: this binary has one test, so no other thread reads the
    // environment at the same time.
    unsafe { std::env::set_var("XDG_DATA_HOME", &data) };
    let worktree = base.path().join("app");
    std::fs::create_dir_all(worktree.join("docs")).unwrap();
    std::fs::write(worktree.join("docs/old.md"), "old\n").unwrap();
    let worktree = worktree
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
    engine
        .open_folder(OpenFolder {
            path: worktree.clone(),
            ..Default::default()
        })
        .unwrap();

    engine
        .delete_entry(DeleteEntry {
            worktree: worktree.clone(),
            path: "docs/old.md".to_owned(),
        })
        .unwrap();
    assert!(!std::path::Path::new(&worktree).join("docs/old.md").exists());
    assert_eq!(
        std::fs::read_to_string(data.join("Trash/files/old.md")).unwrap(),
        "old\n"
    );
    assert!(data.join("Trash/info/old.md.trashinfo").is_file());

    // A delete acts on a link itself, also with a target outside the
    // worktree, and the target stays as it is.
    let outside = base.path().join("outside.md");
    std::fs::write(&outside, "outside\n").unwrap();
    let link = std::path::Path::new(&worktree).join("docs/link.md");
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    engine
        .delete_entry(DeleteEntry {
            worktree: worktree.clone(),
            path: "docs/link.md".to_owned(),
        })
        .unwrap();
    assert!(link.symlink_metadata().is_err());
    assert_eq!(
        std::fs::read_link(data.join("Trash/files/link.md")).unwrap(),
        outside
    );
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "outside\n");
}
