//! The entries of a worktree (`docs/architecture.md`, "Files", "Entries"):
//! a new folder, a rename that never writes over an entry, and a delete that
//! moves the entry to the trash of the machine.
//!
//! On Unix, a rename goes through the handles of the two folders. The trash,
//! and a rename on Windows, take paths: the engine then makes the path of
//! the entry from the folders that its handles reach, just after it checked
//! that the path of the worktree still leads to the handle of the worktree
//! (`docs/conventions/engine.md`, rules 4, 5, and 8).

use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};

use cap_std::fs::Dir;
use vvorkflow_protocol::{EngineError, ErrorCode};

use crate::{error, io_error, same_folder};

/// Makes a folder. Refuses a name that is there (`conflict`) and a folder
/// that is not there for it (`notFound`).
pub(crate) fn create_directory(dir: &Dir, path: &Path, shown: &str) -> Result<(), EngineError> {
    dir.create_dir(path).map_err(|made| match made.kind() {
        io::ErrorKind::AlreadyExists => {
            error(ErrorCode::Conflict, format!("{shown} is there already."))
        }
        _ => io_error(made, shown),
    })
}

/// The folder of an entry, through the handle of the worktree, and the name
/// of the entry in it.
#[cfg(unix)]
fn folder_of<'a>(dir: &Dir, path: &'a Path, shown: &str) -> Result<(Dir, &'a OsStr), EngineError> {
    let name = path
        .file_name()
        .ok_or_else(|| error(ErrorCode::InvalidArgument, format!("{shown} has no name.")))?;
    let folder = match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => dir.open_dir(parent),
        _ => dir.try_clone(),
    };
    Ok((folder.map_err(|error| io_error(error, shown))?, name))
}

/// The path of an entry on the machine, from the folders that the handle of
/// the worktree reaches, with no link in them. Refuses a worktree whose path
/// no longer leads to its handle (`permissionDenied`).
fn system_path(dir: &Dir, root: &Path, path: &Path, shown: &str) -> Result<PathBuf, EngineError> {
    let name = path
        .file_name()
        .ok_or_else(|| error(ErrorCode::InvalidArgument, format!("{shown} has no name.")))?;
    let folder = match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => dir
            .canonicalize(parent)
            .map_err(|error| io_error(error, shown))?,
        _ => PathBuf::new(),
    };
    if !same_folder(dir, root) {
        return Err(error(
            ErrorCode::PermissionDenied,
            format!(
                "{} is no longer the open folder.",
                crate::paths::external(root).display()
            ),
        ));
    }
    Ok(root.join(folder).join(name))
}

fn conflict(shown: &str) -> EngineError {
    error(ErrorCode::Conflict, format!("{shown} is another entry."))
}

fn other_system(shown: &str) -> EngineError {
    error(
        ErrorCode::FailedPrecondition,
        format!("{shown} is on another file system: the engine does not copy and delete."),
    )
}

/// Gives an entry a new path, with an operation that cannot write over an
/// entry: the link itself for a symbolic link. A change of only the letter
/// case of a name works. Another name of the same file, a hard link, is
/// another entry. Refuses a new path that is another entry
/// (`conflict`), a folder that moves into itself (`invalidArgument`), a new
/// path on another file system (`failedPrecondition`), and an entry that is
/// not there (`notFound`).
#[cfg(unix)]
pub(crate) fn rename(
    dir: &Dir,
    _root: &Path,
    from: (&Path, &str),
    to: (&Path, &str),
) -> Result<(), EngineError> {
    use rustix::fs::{AtFlags, RenameFlags, Stat, fstat, renameat, renameat_with, statat};
    use rustix::io::Errno;

    let (from_folder, from_name) = folder_of(dir, from.0, from.1)?;
    let (to_folder, to_name) = folder_of(dir, to.0, to.1)?;
    let renamed = renameat_with(
        &from_folder,
        from_name,
        &to_folder,
        to_name,
        RenameFlags::NOREPLACE,
    );
    let result = match renamed {
        // On a file system that ignores the letter case, the new name of a
        // change of case is the entry itself.
        Err(Errno::EXIST) => {
            let id = |stat: Stat| (stat.st_dev, stat.st_ino);
            let entry = |folder: &Dir, name: &OsStr| {
                statat(folder, name, AtFlags::SYMLINK_NOFOLLOW).map(id)
            };
            let itself = matches!(
                (entry(&from_folder, from_name), entry(&to_folder, to_name)),
                (Ok(old), Ok(new)) if old == new
            ) && matches!(
                (fstat(&from_folder), fstat(&to_folder)),
                (Ok(old), Ok(new)) if id(old) == id(new)
            ) && in_other_case(from_name, to_name)
                && (from_name == to_name
                    || to_folder.entries().is_ok_and(|mut entries| {
                        entries.all(|entry| entry.is_ok_and(|entry| entry.file_name() != to_name))
                    }));
            if itself {
                renameat(&from_folder, from_name, &to_folder, to_name)
            } else {
                Err(Errno::EXIST)
            }
        }
        other => other,
    };
    result.map_err(|failed| match failed {
        Errno::EXIST | Errno::NOTEMPTY => conflict(to.1),
        Errno::XDEV => other_system(to.1),
        Errno::NOENT => error(ErrorCode::NotFound, format!("{} does not exist.", from.1)),
        Errno::INVAL => error(
            ErrorCode::InvalidArgument,
            format!("{} cannot move into itself.", from.1),
        ),
        _ => io_error(failed.into(), from.1),
    })
}

/// Gives an entry a new path, with `MoveFileExW` and no flag, which never
/// writes over an entry or copies to another volume, and moves a link
/// itself. Refuses as the rename on Unix does.
///
/// `MoveFileExW` has no error of its own for a folder that moves into
/// itself, so the engine checks that first, as the kernel does on Unix.
#[cfg(windows)]
pub(crate) fn rename(
    dir: &Dir,
    root: &Path,
    from: (&Path, &str),
    to: (&Path, &str),
) -> Result<(), EngineError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{
        ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_NOT_SAME_DEVICE,
        ERROR_PATH_NOT_FOUND,
    };
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;

    let old = system_path(dir, root, from.0, from.1)?;
    let new = system_path(dir, root, to.0, to.1)?;
    if into_itself(&old, &new, root) {
        return Err(error(
            ErrorCode::InvalidArgument,
            format!("{} cannot move into itself.", from.1),
        ));
    }
    // `MoveFileExW` also moves an entry onto another name of the same file,
    // and removes the old name.
    if std::fs::symlink_metadata(&new).is_ok() && !new_case(&old, &new) {
        return Err(conflict(to.1));
    }
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>()
    };
    let (old_wide, new_wide) = (wide(&old), wide(&new));
    // SAFETY: both are paths that end with a NUL, and live during the call.
    if unsafe { MoveFileExW(old_wide.as_ptr(), new_wide.as_ptr(), 0) } != 0 {
        return Ok(());
    }
    let failed = io::Error::last_os_error();
    Err(match failed.raw_os_error().map(|code| code as u32) {
        Some(ERROR_ALREADY_EXISTS | ERROR_FILE_EXISTS) => conflict(to.1),
        Some(ERROR_NOT_SAME_DEVICE) => other_system(to.1),
        Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND) => {
            error(ErrorCode::NotFound, format!("{} does not exist.", from.1))
        }
        _ => io_error(failed, from.1),
    })
}

/// Whether `new`, which is there, is the entry `old` itself with a change of
/// the letter case: the same entry in the same folder, two names that differ
/// only in the letter case, and no entry of that folder has exactly the new
/// name.
#[cfg(windows)]
fn new_case(old: &Path, new: &Path) -> bool {
    let same = |a: &Path, b: &Path| {
        matches!(
            (same_file::Handle::from_path(a), same_file::Handle::from_path(b)),
            (Ok(a), Ok(b)) if a == b
        )
    };
    let (Some(folder), Some(old_name), Some(new_name)) =
        (new.parent(), old.file_name(), new.file_name())
    else {
        return false;
    };
    same(old, new)
        && old
            .parent()
            .is_some_and(|old_folder| same(old_folder, folder))
        && in_other_case(old_name, new_name)
        && (old_name == new_name
            || std::fs::read_dir(folder).is_ok_and(|mut entries| {
                entries.all(|entry| entry.is_ok_and(|entry| entry.file_name() != new_name))
            }))
}

/// Whether two names differ only in the letter case. A new name that is
/// there and that differs in more, as the name of another hard link of the
/// file in another case, is another entry.
fn in_other_case(old: &OsStr, new: &OsStr) -> bool {
    matches!(
        (old.to_str(), new.to_str()),
        (Some(old), Some(new)) if old.to_lowercase() == new.to_lowercase()
    )
}

/// Whether `new` is in the folder `entry`. The folders compare by their
/// identity on the volume, and not by their names, because each folder can
/// compare the letter case of names in its own way.
#[cfg(windows)]
fn into_itself(entry: &Path, new: &Path, root: &Path) -> bool {
    // A link moves itself, never into its target.
    if !std::fs::symlink_metadata(entry).is_ok_and(|metadata| metadata.is_dir()) {
        return false;
    }
    let Ok(entry) = same_file::Handle::from_path(entry) else {
        return false;
    };
    new.ancestors()
        .skip(1)
        .take_while(|folder| *folder != root)
        .any(|folder| same_file::Handle::from_path(folder).is_ok_and(|handle| handle == entry))
}

/// Moves an entry to the trash of the machine: the freedesktop trash on
/// Linux, also with no desktop, the Trash on macOS, and the Recycle Bin on
/// Windows. A link moves itself, and not its target. Refuses an entry that
/// is not there (`notFound`), and an entry that the trash cannot take
/// (`failedPrecondition`), which then stays.
pub(crate) fn delete(dir: &Dir, root: &Path, path: &Path, shown: &str) -> Result<(), EngineError> {
    dir.symlink_metadata(path)
        .map_err(|error| io_error(error, shown))?;
    let entry = system_path(dir, root, path, shown)?;
    #[allow(unused_mut)]
    let mut trash = trash::TrashContext::default();
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        // The file manager of the system, which needs no Finder.
        trash.set_delete_method(DeleteMethod::NsFileManager);
    }
    trash.delete(&entry).map_err(|failed| {
        error(
            ErrorCode::FailedPrecondition,
            format!("The trash cannot take {shown}: {failed}."),
        )
    })
}

// Publish the completed copy with the same no-replace operation as a move.
// Reject links and compare directory identities, including on case-insensitive volumes.
pub(crate) fn copy(dir: &Dir, root: &Path, from: &Path, to: &Path) -> Result<(), EngineError> {
    let shown = to.to_string_lossy();
    let parent = to.parent().unwrap_or(Path::new(""));
    let fail = |e| io_error(e, &shown);
    if dir.symlink_metadata(to).is_ok() {
        return Err(conflict(&shown));
    }
    let mut prefix = PathBuf::new();
    for path in [from, parent] {
        prefix.clear();
        for part in path.components() {
            prefix.push(part);
            if dir.symlink_metadata(&prefix).map_err(fail)?.is_symlink() {
                return Err(error(
                    ErrorCode::PermissionDenied,
                    "Copy does not follow symbolic links.".into(),
                ));
            }
        }
    }
    if dir.symlink_metadata(from).map_err(fail)?.is_dir() {
        let source =
            same_file::Handle::from_file(dir.open_dir(from).map_err(fail)?.into_std_file())
                .map_err(fail)?;
        for ancestor in parent.ancestors().filter(|p| !p.as_os_str().is_empty()) {
            let dest =
                same_file::Handle::from_file(dir.open_dir(ancestor).map_err(fail)?.into_std_file())
                    .map_err(fail)?;
            if dest == source {
                return Err(error(
                    ErrorCode::InvalidArgument,
                    "A folder cannot contain its own copy.".into(),
                ));
            }
        }
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tmp = parent.join(format!(".vvorkflow-copy-{stamp}"));
    dir.create_dir(&tmp).map_err(fail)?;
    let item = tmp.join("entry");
    let result = copy_tree(dir, from, &item, 0)
        .and_then(|()| rename(dir, root, (&item, &shown), (to, &shown)));
    let _ = dir.remove_dir_all(tmp);
    result
}

fn copy_tree(dir: &Dir, from: &Path, to: &Path, depth: usize) -> Result<(), EngineError> {
    let shown = from.to_string_lossy();
    let fail = |e| io_error(e, &shown);
    crate::files::refuse_git_name(from, &shown)?;
    if depth > 128 {
        return Err(error(
            ErrorCode::TooLarge,
            "The folder is too deep to copy.".into(),
        ));
    }
    let meta = dir.symlink_metadata(from).map_err(fail)?;
    if meta.is_dir() {
        dir.create_dir(to).map_err(fail)?;
        for child in dir.read_dir(from).map_err(fail)? {
            let name = child.map_err(fail)?.file_name();
            copy_tree(dir, &from.join(&name), &to.join(name), depth + 1)?;
        }
    } else if meta.is_file() {
        let mut input = crate::files::open_file(dir, from, &shown, false)?;
        let mut options = cap_std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use cap_std::fs::{OpenOptionsExt, PermissionsExt};
            options.mode(meta.permissions().mode() & 0o777);
        }
        let mut output = dir.open_with(to, &options).map_err(fail)?;
        io::copy(&mut input, &mut output).map_err(fail)?;
    } else {
        return Err(error(
            ErrorCode::PermissionDenied,
            format!("Cannot copy a link or special file at {shown}."),
        ));
    }
    Ok(())
}
