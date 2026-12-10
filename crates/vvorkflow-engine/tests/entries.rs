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
