//! The files and folders that the user drops from the system into a window
//! (`docs/architecture/workbench.md`, "Drops from the system"). Only a
//! window of the local engine takes them, and a copy goes only into a folder
//! that the engine resolves in an open worktree.

use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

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
    paths: Vec<String>,
) -> Result<Vec<DroppedPath>, EngineError> {
    tauri::async_runtime::spawn_blocking(move || paths.into_iter().map(inspect).collect())
        .await
        .map_err(|err| error(ErrorCode::FailedPrecondition, err.to_string()))?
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

/// Copies the dropped files and folders into `folder` of an open worktree of
/// the local engine of the window.
#[tauri::command]
pub(crate) async fn import_dropped_entries(
    window: tauri::Window,
    views: State<'_, Workbenches>,
    sources: Vec<String>,
    worktree: String,
    folder: String,
) -> Result<(), EngineError> {
    let router = views.router(window.label())?;
    if !router.is_local() {
        return Err(error(
            ErrorCode::PermissionDenied,
            "Local files cannot be dropped into a remote engine.".to_owned(),
        ));
    }
    let value = router
        .request(Request::ResolveEntry(ResolveEntry {
            worktree,
            path: folder,
        }))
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
            format!("{} is not a folder.", target.path),
        ));
    }
    tauri::async_runtime::spawn_blocking(move || copy_into(&sources, Path::new(&target.path)))
        .await
        .map_err(|err| error(ErrorCode::FailedPrecondition, err.to_string()))?
}

/// Copies each source into `folder` under its own name. It checks each
/// source first and copies nothing when one of them would replace an entry,
/// or would go into itself. A link inside a copied folder stays a link, so a
/// link loop never makes the copy go on.
fn copy_into(sources: &[String], folder: &Path) -> Result<(), EngineError> {
    let folder = RealPath::resolve(folder).map_err(|err| {
        error(
            ErrorCode::NotFound,
            format!("Cannot read {}: {err}.", folder.display()),
        )
    })?;
    let mut plan: Vec<(RealPath, PathBuf)> = Vec::new();
    for source in sources {
        let dropped = Path::new(source);
        let name = dropped.file_name().ok_or_else(|| {
            error(
                ErrorCode::InvalidArgument,
                format!("Cannot copy {source}, which has no name."),
            )
        })?;
        let real = RealPath::resolve(dropped)
            .map_err(|err| error(ErrorCode::NotFound, format!("Cannot read {source}: {err}.")))?;
        let target = folder.as_path().join(name);
        let shown = name.to_string_lossy();
        if real.as_path().is_dir() && folder.as_path().starts_with(real.as_path()) {
            return Err(error(
                ErrorCode::InvalidArgument,
                format!("Cannot copy the folder {shown} into itself."),
            ));
        }
        if target.symlink_metadata().is_ok() || plan.iter().any(|(_, kept)| *kept == target) {
            return Err(error(
                ErrorCode::Conflict,
                format!(
                    "{shown} already exists in {}. Nothing was copied.",
                    folder.for_external().display()
                ),
            ));
        }
        plan.push((real, target));
    }
    for (source, target) in plan {
        copy_entry(source.as_path(), &target).map_err(|err| {
            error(
                ErrorCode::FailedPrecondition,
                format!("Cannot copy {}: {err}.", source.for_external().display()),
            )
        })?;
    }
    Ok(())
}

/// Copies a file, a folder with its entries, or a link, and never replaces an
/// entry that exists.
fn copy_entry(source: &Path, target: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(source)?;
    if meta.file_type().is_symlink() {
        return copy_link(source, target);
    }
    if meta.is_dir() {
        fs::create_dir(target)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            copy_entry(&entry.path(), &target.join(entry.file_name()))?;
        }
        return Ok(());
    }
    let mut from = File::open(source)?;
    let mut to = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)?;
    io::copy(&mut from, &mut to)?;
    fs::set_permissions(target, meta.permissions())
}

#[cfg(unix)]
fn copy_link(source: &Path, target: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(fs::read_link(source)?, target)
}

#[cfg(windows)]
fn copy_link(source: &Path, target: &Path) -> io::Result<()> {
    let link = fs::read_link(source)?;
    if fs::metadata(source).is_ok_and(|meta| meta.is_dir()) {
        std::os::windows::fs::symlink_dir(link, target)
    } else {
        std::os::windows::fs::symlink_file(link, target)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(path: &Path) -> String {
        fs::read_to_string(path).unwrap()
    }

    #[test]
    fn copies_files_and_folders_under_their_names() {
        let from = tempfile::tempdir().unwrap();
        let into = tempfile::tempdir().unwrap();
        fs::write(from.path().join("a.txt"), "a").unwrap();
        fs::create_dir_all(from.path().join("docs/deep")).unwrap();
        fs::write(from.path().join("docs/deep/b.md"), "b").unwrap();
        let sources = ["a.txt", "docs"].map(|name| from.path().join(name).display().to_string());
        copy_into(&sources, into.path()).unwrap();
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
        let sources =
            ["new.txt", "same.txt"].map(|name| from.path().join(name).display().to_string());
        let refused = copy_into(&sources, into.path()).unwrap_err();
        assert_eq!(refused.code, ErrorCode::Conflict);
        assert_eq!(text(&into.path().join("same.txt")), "kept");
        assert!(!into.path().join("new.txt").exists());
    }

    #[test]
    fn refuses_a_folder_into_itself() {
        let from = tempfile::tempdir().unwrap();
        let inner = from.path().join("inner");
        fs::create_dir(&inner).unwrap();
        let refused = copy_into(&[from.path().display().to_string()], &inner).unwrap_err();
        assert_eq!(refused.code, ErrorCode::InvalidArgument);
        assert_eq!(fs::read_dir(&inner).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn keeps_a_link_loop_as_a_link() {
        let from = tempfile::tempdir().unwrap();
        let into = tempfile::tempdir().unwrap();
        let folder = from.path().join("loop");
        fs::create_dir(&folder).unwrap();
        std::os::unix::fs::symlink(&folder, folder.join("again")).unwrap();
        copy_into(&[folder.display().to_string()], into.path()).unwrap();
        let copied = into.path().join("loop/again");
        assert!(
            fs::symlink_metadata(&copied)
                .unwrap()
                .file_type()
                .is_symlink()
        );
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
