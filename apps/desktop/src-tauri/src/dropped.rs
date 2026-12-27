//! The files and folders that the user drops from the system into a window
//! (`docs/architecture/workbench.md`, "Drops from the system"). Only a
//! window of the local engine takes them, and a copy goes only into a folder
//! that the engine resolves in an open worktree, through a handle of it.

use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

use cap_std::ambient_authority;
use cap_std::fs::Dir;

use serde::Serialize;
use tauri::State;
use vvorkflow_engine::RealPath;
use vvorkflow_protocol::{EngineError, EntryKind, ErrorCode, Request, ResolveEntry, ResolvedEntry};

use super::Workbenches;

fn error(code: ErrorCode, message: String) -> EngineError {
    EngineError { code, message }
}

/// A dropped path, as the system gave it, with its real path and its kind.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DroppedPath {
    path: String,
    real: String,
    kind: EntryKind,
}

/// Tells the real path and the kind of each dropped path, so that the web UI
/// can find the worktree of a file and tell a folder from a file.
#[tauri::command]
pub(crate) async fn inspect_dropped_paths(
    window: tauri::Window,
    views: State<'_, Workbenches>,
    paths: Vec<String>,
    for_copy: bool,
) -> Result<Vec<DroppedPath>, EngineError> {
    let selection = views.inspect_drop(window.label(), &paths)?;
    let result =
        tauri::async_runtime::spawn_blocking(move || paths.into_iter().map(inspect).collect())
            .await
            .unwrap_or_else(|err| Err(error(ErrorCode::FailedPrecondition, err.to_string())));
    if !for_copy || result.is_err() {
        views.end_drop(window.label(), selection);
    }
    result
}

fn inspect(path: String) -> Result<DroppedPath, EngineError> {
    let real = RealPath::resolve(&path).map_err(|err| {
        error(
            ErrorCode::NotFound,
            format!("Cannot read the dropped path {path}: {err}."),
        )
    })?;
    let kind = if real.as_path().is_dir() {
        EntryKind::Folder
    } else {
        EntryKind::File
    };
    Ok(DroppedPath {
        path,
        real: real.as_str().to_owned(),
        kind,
    })
}

/// Copies the dropped files and folders into an open worktree of the local
/// engine. No destination means that the user cancelled the question.
#[tauri::command]
pub(crate) async fn import_dropped_entries(
    window: tauri::Window,
    views: State<'_, Workbenches>,
    sources: Vec<String>,
    destination: Option<ResolveEntry>,
) -> Result<(), EngineError> {
    let selection = views.copy_drop(window.label(), &sources)?;
    let Some(destination) = destination else {
        views.end_drop(window.label(), selection);
        return Ok(());
    };
    let value = selection
        .router
        .request(Request::ResolveEntry(destination))
        .await?;
    let target: ResolvedEntry = serde_json::from_value(value).map_err(|err| {
        error(
            ErrorCode::FailedPrecondition,
            format!("The engine did not return a folder: {err}."),
        )
    })?;
    if target.kind != EntryKind::Folder {
        return Err(error(
            ErrorCode::InvalidArgument,
            format!(
                "{} is not a folder.",
                vvorkflow_engine::paths::shown(&target.path)
            ),
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        copy_into(&sources, Path::new(&target.path), Limits::DROP)
    })
    .await
    .map_err(|err| error(ErrorCode::FailedPrecondition, err.to_string()))??;
    views.end_drop(window.label(), selection);
    Ok(())
}

/// The bounds of a dropped tree, which the check before a copy keeps.
#[derive(Clone, Copy)]
struct Limits {
    /// The depth of a folder in a dropped folder.
    depth: usize,
    /// The entries of all the dropped paths.
    entries: usize,
}

impl Limits {
    const DROP: Limits = Limits {
        depth: 64,
        entries: 100_000,
    };
}

/// An entry to copy: its path on this computer, and its path in the folder
/// of the copy.
struct Planned {
    source: PathBuf,
    target: PathBuf,
    folder: bool,
}

/// Whether two names are the same entry: in any letter case on Windows and
/// macOS, whose file systems ignore it.
fn same_name(a: &OsStr, b: &OsStr) -> bool {
    if cfg!(any(windows, target_os = "macos")) {
        a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
    } else {
        a == b
    }
}

/// Adds `source` and, for a folder, each entry in it to `plan`. It takes only
/// files and folders, never a link or a special file such as a FIFO, never
/// an entry named `.git` ([`vvorkflow_engine::names::is_git`]), and stops at
/// the bounds.
fn preflight(
    source: &Path,
    target: PathBuf,
    depth: usize,
    limits: Limits,
    plan: &mut Vec<Planned>,
) -> Result<(), EngineError> {
    let shown = source.display();
    let refuse = |message: String| Err(error(ErrorCode::InvalidArgument, message));
    if source
        .file_name()
        .is_some_and(vvorkflow_engine::names::is_git)
    {
        return refuse(format!(
            "Cannot copy {shown}: the IDE never makes a .git entry."
        ));
    }
    if depth > limits.depth || plan.len() >= limits.entries {
        return refuse(format!(
            "Cannot copy {shown}: a drop copies at most {} entries, {} folders deep.",
            limits.entries, limits.depth
        ));
    }
    let meta = fs::symlink_metadata(source)
        .map_err(|err| error(ErrorCode::NotFound, format!("Cannot read {shown}: {err}.")))?;
    if meta.is_file() {
        plan.push(Planned {
            source: source.to_owned(),
            target,
            folder: false,
        });
        return Ok(());
    }
    if !meta.is_dir() {
        return refuse(format!(
            "Cannot copy {shown}: only files and folders can be copied, not a link or a special file."
        ));
    }
    plan.push(Planned {
        source: source.to_owned(),
        target: target.clone(),
        folder: true,
    });
    let entries = fs::read_dir(source)
        .map_err(|err| error(ErrorCode::NotFound, format!("Cannot read {shown}: {err}.")))?;
    for entry in entries {
        let entry = entry
            .map_err(|err| error(ErrorCode::NotFound, format!("Cannot read {shown}: {err}.")))?;
        preflight(
            &entry.path(),
            target.join(entry.file_name()),
            depth + 1,
            limits,
            plan,
        )?;
    }
    Ok(())
}

/// Copies each source into `folder` under its own name. It checks the whole
/// tree of each source first (`preflight`), and copies nothing when one of
/// them would replace an entry or go into itself. Each folder and file comes
/// through a handle of `folder`, so no path of it is read again between the
/// check and the copy, and nothing replaces an entry that is there.
fn copy_into(sources: &[String], folder: &Path, limits: Limits) -> Result<(), EngineError> {
    let real = RealPath::resolve(folder).map_err(|err| {
        error(
            ErrorCode::NotFound,
            format!(
                "Cannot read {}: {err}.",
                vvorkflow_engine::paths::external(folder).display()
            ),
        )
    })?;
    let into = Dir::open_ambient_dir(real.as_path(), ambient_authority()).map_err(|err| {
        error(
            ErrorCode::NotFound,
            format!("Cannot read {}: {err}.", real.for_external().display()),
        )
    })?;
    let mut plan: Vec<Planned> = Vec::new();
    let mut names: Vec<&OsStr> = Vec::new();
    for source in sources {
        let dropped = Path::new(source);
        let name = dropped.file_name().ok_or_else(|| {
            error(
                ErrorCode::InvalidArgument,
                format!("Cannot copy {source}, which has no name."),
            )
        })?;
        let shown = name.to_string_lossy();
        if dropped.is_dir()
            && RealPath::resolve(dropped)
                .is_ok_and(|source| real.as_path().starts_with(source.as_path()))
        {
            return Err(error(
                ErrorCode::InvalidArgument,
                format!("Cannot copy the folder {shown} into itself."),
            ));
        }
        if into.symlink_metadata(name).is_ok() || names.iter().any(|kept| same_name(kept, name)) {
            return Err(error(
                ErrorCode::Conflict,
                format!(
                    "{shown} already exists in {}. Nothing was copied.",
                    real.for_external().display()
                ),
            ));
        }
        names.push(name);
        preflight(dropped, PathBuf::from(name), 0, limits, &mut plan)?;
    }
    for entry in plan {
        copy_entry(&into, &entry).map_err(|err| {
            error(
                ErrorCode::FailedPrecondition,
                format!("Cannot copy {}: {err}.", entry.source.display()),
            )
        })?;
    }
    Ok(())
}

/// Makes a folder, or copies a file, in `into`, and never replaces an entry.
fn copy_entry(into: &Dir, entry: &Planned) -> io::Result<()> {
    if entry.folder {
        return into.create_dir(&entry.target);
    }
    let mut from = open_source(&entry.source)?;
    let mut to = into.open_with(
        &entry.target,
        cap_std::fs::OpenOptions::new().write(true).create_new(true),
    )?;
    io::copy(&mut from, &mut to)?;
    // The mode of a script stays executable.
    #[cfg(unix)]
    to.set_permissions(cap_std::fs::Permissions::from_std(
        from.metadata()?.permissions(),
    ))?;
    Ok(())
}

/// Opens a file that the check took as a regular file: it does not follow a
/// link, does not wait on a FIFO, and refuses an entry that is no longer a
/// regular file.
fn open_source(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT: the link itself, not its target.
        options.custom_flags(0x0020_0000);
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "it is no longer a regular file",
        ));
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(path: &Path) -> String {
        fs::read_to_string(path).unwrap()
    }

    fn paths(folder: &Path, names: &[&str]) -> Vec<String> {
        names
            .iter()
            .map(|name| folder.join(name).display().to_string())
            .collect()
    }

    #[test]
    fn copies_files_and_folders_under_their_names() {
        let from = tempfile::tempdir().unwrap();
        let into = tempfile::tempdir().unwrap();
        fs::write(from.path().join("a.txt"), "a").unwrap();
        fs::create_dir_all(from.path().join("docs/deep")).unwrap();
        fs::write(from.path().join("docs/deep/b.md"), "b").unwrap();
        copy_into(
            &paths(from.path(), &["a.txt", "docs"]),
            into.path(),
            Limits::DROP,
        )
        .unwrap();
        assert_eq!(text(&into.path().join("a.txt")), "a");
        assert_eq!(text(&into.path().join("docs/deep/b.md")), "b");
        assert_eq!(text(&from.path().join("a.txt")), "a");
    }

    #[test]
    fn copies_nothing_when_a_name_exists() {
        let from = tempfile::tempdir().unwrap();
        let into = tempfile::tempdir().unwrap();
        fs::write(from.path().join("new.txt"), "new").unwrap();
        fs::write(from.path().join("same.txt"), "dropped").unwrap();
        fs::write(into.path().join("same.txt"), "kept").unwrap();
        let refused = copy_into(
            &paths(from.path(), &["new.txt", "same.txt"]),
            into.path(),
            Limits::DROP,
        )
        .unwrap_err();
        assert_eq!(refused.code, ErrorCode::Conflict);
        assert_eq!(text(&into.path().join("same.txt")), "kept");
        assert!(!into.path().join("new.txt").exists());
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn copies_nothing_for_two_names_that_differ_in_letter_case_only() {
        let from = tempfile::tempdir().unwrap();
        let into = tempfile::tempdir().unwrap();
        for (folder, name) in [("a", "Foo.txt"), ("b", "foo.txt")] {
            fs::create_dir(from.path().join(folder)).unwrap();
            fs::write(from.path().join(folder).join(name), name).unwrap();
        }
        let refused = copy_into(
            &paths(from.path(), &["a/Foo.txt", "b/foo.txt"]),
            into.path(),
            Limits::DROP,
        )
        .unwrap_err();
        assert_eq!(refused.code, ErrorCode::Conflict);
        assert_eq!(fs::read_dir(into.path()).unwrap().count(), 0);
    }

    #[test]
    fn refuses_a_folder_into_itself() {
        let from = tempfile::tempdir().unwrap();
        let inner = from.path().join("inner");
        fs::create_dir(&inner).unwrap();
        let refused =
            copy_into(&[from.path().display().to_string()], &inner, Limits::DROP).unwrap_err();
        assert_eq!(refused.code, ErrorCode::InvalidArgument);
        assert_eq!(fs::read_dir(&inner).unwrap().count(), 0);
    }

    #[test]
    fn copies_nothing_with_a_git_entry_at_any_depth() {
        // Windows drops a dot or a space at the end of a name, so only a
        // system that keeps them can make `.git.` and `.git ` beside `.GIT`.
        let names: &[&str] = if cfg!(windows) {
            &[".GIT"]
        } else {
            &[".GIT", ".git.", ".git "]
        };
        for name in names {
            let from = tempfile::tempdir().unwrap();
            let into = tempfile::tempdir().unwrap();
            fs::create_dir_all(from.path().join("app/src").join(name)).unwrap();
            fs::write(from.path().join("app/readme.md"), "r").unwrap();
            let refused =
                copy_into(&paths(from.path(), &["app"]), into.path(), Limits::DROP).unwrap_err();
            assert_eq!(refused.code, ErrorCode::InvalidArgument, "{name}");
            assert_eq!(fs::read_dir(into.path()).unwrap().count(), 0, "{name}");
        }
    }

    #[test]
    fn copies_nothing_past_the_bounds_of_a_drop() {
        let from = tempfile::tempdir().unwrap();
        let into = tempfile::tempdir().unwrap();
        fs::create_dir_all(from.path().join("a/b/c")).unwrap();
        for limits in [
            Limits {
                depth: 1,
                entries: 100,
            },
            Limits {
                depth: 10,
                entries: 2,
            },
        ] {
            assert!(copy_into(&paths(from.path(), &["a"]), into.path(), limits).is_err());
        }
        assert_eq!(fs::read_dir(into.path()).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn copies_nothing_with_a_link_or_a_fifo() {
        let from = tempfile::tempdir().unwrap();
        let into = tempfile::tempdir().unwrap();
        let linked = from.path().join("linked");
        fs::create_dir(&linked).unwrap();
        std::os::unix::fs::symlink(&linked, linked.join("again")).unwrap();
        let piped = from.path().join("piped");
        fs::create_dir(&piped).unwrap();
        let fifo = std::ffi::CString::new(piped.join("queue").display().to_string()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        for folder in ["linked", "piped"] {
            let refused =
                copy_into(&paths(from.path(), &[folder]), into.path(), Limits::DROP).unwrap_err();
            assert_eq!(refused.code, ErrorCode::InvalidArgument);
        }
        assert_eq!(fs::read_dir(into.path()).unwrap().count(), 0);
    }

    #[test]
    fn tells_a_folder_from_a_file() {
        let from = tempfile::tempdir().unwrap();
        fs::write(from.path().join("a.txt"), "a").unwrap();
        let folder = inspect(from.path().display().to_string()).unwrap();
        let file = inspect(from.path().join("a.txt").display().to_string()).unwrap();
        assert_eq!(
            (folder.kind, file.kind),
            (EntryKind::Folder, EntryKind::File)
        );
        assert!(inspect(from.path().join("gone").display().to_string()).is_err());
    }
}
