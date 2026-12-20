//! The entries of a worktree (`docs/architecture.md`, "Files", "Entries"):
//! `directory.create`, `entry.rename`, and the refusals of `entry.delete`.

use std::path::{Path, PathBuf};

use vvorkflow_engine::Engine;
use vvorkflow_protocol::{
    CreateDirectory, DeleteEntry, EngineError, ErrorCode, OpenFolder, RenameEntry,
};

/// An open folder, and its engine.
struct Place {
    _base: tempfile::TempDir,
    worktree: PathBuf,
    engine: Engine,
}

impl Place {
    fn new() -> Place {
        let base = tempfile::tempdir().unwrap();
        let worktree = base.path().join("app");
        std::fs::create_dir(&worktree).unwrap();
        let worktree = worktree.canonicalize().unwrap();
        let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
        engine
            .open_folder(OpenFolder {
                path: text(&worktree),
                ..Default::default()
            })
            .unwrap();
        Place {
            _base: base,
            worktree,
            engine,
        }
    }

    fn create(&self, path: &str) -> Result<(), EngineError> {
        self.engine.create_directory(CreateDirectory {
            worktree: text(&self.worktree),
            path: path.to_owned(),
        })
    }

    fn rename(&self, from: &str, to: &str) -> Result<(), EngineError> {
        self.engine.rename_entry(RenameEntry {
            worktree: text(&self.worktree),
            from: from.to_owned(),
            to: to.to_owned(),
        })
    }

    fn delete(&self, path: &str) -> Result<(), EngineError> {
        self.engine.delete_entry(DeleteEntry {
            worktree: text(&self.worktree),
            path: path.to_owned(),
        })
    }

    fn put(&self, path: &str, text: &str) {
        let file = self.worktree.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    }

    /// The names in a folder of the worktree, as the system lists them.
    fn names(&self, folder: &str) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(self.worktree.join(folder))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn code(result: Result<(), EngineError>) -> ErrorCode {
    result.unwrap_err().code
}

#[test]
fn a_new_folder_takes_only_a_name_that_is_not_there() {
    let place = Place::new();
    place.create("src").unwrap();
    place.create("src/lib").unwrap();
    assert!(place.worktree.join("src/lib").is_dir());
    assert_eq!(code(place.create("src")), ErrorCode::Conflict);
    place.put("a.txt", "a\n");
    assert_eq!(code(place.create("a.txt")), ErrorCode::Conflict);
    assert_eq!(code(place.create("missing/new")), ErrorCode::NotFound);
    assert_eq!(code(place.create("")), ErrorCode::InvalidArgument);
    assert_eq!(code(place.create("../out")), ErrorCode::InvalidArgument);
}

/// A rename never writes over an entry, and a change of only the letter
/// case works, also on a file system that ignores it.
#[test]
fn a_rename_never_writes_over_an_entry() {
    let place = Place::new();
    place.put("a.txt", "a\n");
    place.put("b.txt", "b\n");
    place.put("docs/guide.md", "g\n");

    place.rename("a.txt", "docs/a.txt").unwrap();
    assert_eq!(place.names("docs"), ["a.txt", "guide.md"]);
    assert_eq!(
        code(place.rename("b.txt", "docs/a.txt")),
        ErrorCode::Conflict
    );
    assert_eq!(
        std::fs::read_to_string(place.worktree.join("docs/a.txt")).unwrap(),
        "a\n"
    );
    assert_eq!(code(place.rename("b.txt", "docs")), ErrorCode::Conflict);

    place.rename("b.txt", "B.txt").unwrap();
    assert!(place.names("").contains(&"B.txt".to_owned()));
    assert!(!place.names("").contains(&"b.txt".to_owned()));

    place.rename("docs", "notes").unwrap();
    assert_eq!(place.names("notes"), ["a.txt", "guide.md"]);
    assert_eq!(
        code(place.rename("missing.txt", "x.txt")),
        ErrorCode::NotFound
    );
    assert_eq!(
        code(place.rename("notes", "notes/inner")),
        ErrorCode::InvalidArgument
    );
    assert_eq!(
        code(place.rename("B.txt", "missing/B.txt")),
        ErrorCode::NotFound
    );
}

/// A rename moves a symbolic link itself, and not its target.
#[cfg(unix)]
#[test]
fn a_rename_moves_a_link_itself() {
    let place = Place::new();
    place.put("target.txt", "t\n");
    std::os::unix::fs::symlink("target.txt", place.worktree.join("link.txt")).unwrap();
    place.rename("link.txt", "moved.txt").unwrap();
    assert!(place.worktree.join("target.txt").is_file());
    assert_eq!(
        std::fs::read_link(place.worktree.join("moved.txt")).unwrap(),
        Path::new("target.txt")
    );
}

/// Another name of the same file (a hard link) is another entry: a rename
/// onto it refuses and changes nothing, in the same folder and in another.
#[test]
fn a_rename_onto_a_hard_link_of_the_entry_is_a_conflict() {
    let place = Place::new();
    place.put("a.txt", "a\n");
    place.put("docs/guide.md", "g\n");
    let entry = place.worktree.join("a.txt");
    std::fs::hard_link(&entry, place.worktree.join("b.txt")).unwrap();
    std::fs::hard_link(&entry, place.worktree.join("docs/c.txt")).unwrap();
    assert_eq!(code(place.rename("a.txt", "b.txt")), ErrorCode::Conflict);
    assert_eq!(
        code(place.rename("a.txt", "docs/c.txt")),
        ErrorCode::Conflict
    );
    assert_eq!(place.names(""), ["a.txt", "b.txt", "docs"]);
    assert_eq!(place.names("docs"), ["c.txt", "guide.md"]);
}

/// On a file system that ignores the letter case, a new name in another case
/// of a hard link is that other entry: a rename onto it refuses. A change of
/// only the letter case of the entry itself still works.
#[test]
fn hard_link_case_alias() {
    let place = Place::new();
    place.put("a.txt", "a\n");
    let a = place.worktree.join("a.txt");
    std::fs::hard_link(a, place.worktree.join("b.txt")).unwrap();
    if place.worktree.join("B.txt").exists() {
        assert_eq!(code(place.rename("a.txt", "B.txt")), ErrorCode::Conflict);
        assert_eq!(place.names(""), ["a.txt", "b.txt"]);
    }
    place.rename("a.txt", "A.txt").unwrap();
    assert_eq!(place.names(""), ["A.txt", "b.txt"]);
}

/// A symbolic link at `link` to `target`, a file or a folder.
fn link(target: &Path, link: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    if target.is_dir() {
        std::os::windows::fs::symlink_dir(target, link).unwrap();
    } else {
        std::os::windows::fs::symlink_file(target, link).unwrap();
    }
}

/// A rename acts on a link itself, so a link to a file or a folder outside
/// the worktree moves too, and its target stays as it is.
#[test]
fn a_rename_moves_a_link_to_a_target_outside_the_worktree() {
    let place = Place::new();
    let file = place._base.path().join("outside.txt");
    let folder = place._base.path().join("outside");
    std::fs::write(&file, "o\n").unwrap();
    std::fs::create_dir(&folder).unwrap();
    link(&file, &place.worktree.join("file-link"));
    link(&folder, &place.worktree.join("folder-link"));
    place.rename("file-link", "file-moved").unwrap();
    place.rename("folder-link", "folder-moved").unwrap();
    assert_eq!(place.names(""), ["file-moved", "folder-moved"]);
    let moved = |name: &str| std::fs::read_link(place.worktree.join(name)).unwrap();
    assert_eq!(moved("file-moved"), file);
    assert_eq!(moved("folder-moved"), folder);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "o\n");
    assert!(folder.is_dir());
}

/// No request makes, renames, or deletes an entry in the git data.
#[test]
fn the_entries_of_the_git_data_are_refused() {
    let place = Place::new();
    std::fs::create_dir_all(place.worktree.join(".git/hooks")).unwrap();
    place.put("hook.sh", "#!/bin/sh\n");
    assert_eq!(code(place.create(".git/new")), ErrorCode::PermissionDenied);
    assert_eq!(
        code(place.rename("hook.sh", ".git/hooks/pre-commit")),
        ErrorCode::PermissionDenied
    );
    assert_eq!(
        code(place.rename(".git", "data")),
        ErrorCode::PermissionDenied
    );
    assert_eq!(code(place.delete(".git")), ErrorCode::PermissionDenied);
    assert_eq!(
        code(place.delete(".git/hooks")),
        ErrorCode::PermissionDenied
    );
    assert!(place.worktree.join(".git/hooks").is_dir());
    assert!(place.worktree.join("hook.sh").is_file());
}

#[test]
fn a_delete_refuses_an_entry_that_is_not_there() {
    let place = Place::new();
    assert_eq!(code(place.delete("missing.txt")), ErrorCode::NotFound);
    assert_eq!(code(place.delete("")), ErrorCode::InvalidArgument);
}

#[test]
fn the_desktop_gets_only_files_and_folders_of_an_open_worktree() {
    use vvorkflow_protocol::{EntryKind, Request, ResolveEntry};
    let place = Place::new();
    place.put("dir with space/한글.txt", "hello");
    let request = |path: &str| ResolveEntry {
        worktree: text(&place.worktree),
        path: path.to_owned(),
    };
    let resolve = |path: &str| place.engine.resolve_entry(request(path));
    for (path, kind) in [
        ("", EntryKind::Folder),
        ("dir with space", EntryKind::Folder),
        ("dir with space/한글.txt", EntryKind::File),
    ] {
        let entry = resolve(path).unwrap();
        assert_eq!(Path::new(&entry.path), place.worktree.join(path));
        assert_eq!(entry.kind, kind);
    }
    assert_eq!(
        resolve("../outside").unwrap_err().code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(resolve("missing").unwrap_err().code, ErrorCode::NotFound);
    place.put(".git/config", "test");
    assert_eq!(
        resolve(".git/config").unwrap_err().code,
        ErrorCode::PermissionDenied
    );
    assert_eq!(
        place
            .engine
            .refuse_outside_projects(&Request::ResolveEntry(request("")))
            .unwrap_err()
            .code,
        ErrorCode::PermissionDenied
    );
    let unopened = ResolveEntry {
        worktree: text(&place.worktree.join("dir with space")),
        path: "한글.txt".to_owned(),
    };
    assert_eq!(
        place.engine.resolve_entry(unopened).unwrap_err().code,
        ErrorCode::PermissionDenied
    );
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("..", place.worktree.join("outside")).unwrap();
        assert!(resolve("outside").is_err());
        std::os::unix::fs::symlink(".git", place.worktree.join("data")).unwrap();
        assert_eq!(
            resolve("data/config").unwrap_err().code,
            ErrorCode::PermissionDenied
        );
        std::fs::rename(&place.worktree, place.worktree.with_file_name("old")).unwrap();
        place.put("dir with space/한글.txt", "replaced");
        assert_eq!(
            resolve("dir with space/한글.txt").unwrap_err().code,
            ErrorCode::PermissionDenied
        );
    }
}

#[test]
fn copies_are_confined_and_never_replace_or_publish_partial_folders() {
    let place = Place::new();
    let copy = |from: &str, to: &str| {
        place.engine.copy_entry(RenameEntry {
            worktree: text(&place.worktree),
            from: from.into(),
            to: to.into(),
        })
    };
    place.put("src/nested/file", "sample");
    place.put("existing", "preserve");
    copy("src", "other").unwrap();
    assert_eq!(
        std::fs::read_to_string(place.worktree.join("other/nested/file")).unwrap(),
        "sample"
    );
    assert_eq!(code(copy("src", "src/child")), ErrorCode::InvalidArgument);
    assert_eq!(
        code(copy("src/nested/file", "existing")),
        ErrorCode::Conflict
    );
    assert_eq!(
        std::fs::read_to_string(place.worktree.join("existing")).unwrap(),
        "preserve"
    );
    assert!(copy("src", "../escape").is_err());
    assert!(copy("src", ".git").is_err());
    place.put("src/.git/config", "private");
    assert!(copy("src", "partial").is_err());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("existing", place.worktree.join("alias")).unwrap();
        assert!(copy("alias", "partial").is_err());
        std::fs::remove_file(place.worktree.join("alias")).unwrap();
    }
    assert_eq!(place.names(""), ["existing", "other", "src"]);
}
