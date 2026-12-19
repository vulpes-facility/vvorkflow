//! The files of a worktree (`docs/architecture.md`, "Files"): the paths that
//! a request can reach, the text of a file and its version, and the write
//! that checks that version.

use std::fmt::Write as _;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};

use cap_std::fs::{Dir, File, OpenOptions};
use sha2::{Digest, Sha256};
use vvorkflow_protocol::{EngineError, ErrorCode};

use crate::{DEVICE_NAMES, error, io_error};

/// The largest text that the engine reads or writes: 4 MiB.
pub const TEXT_LIMIT: usize = 4 * 1024 * 1024;

/// The path of a file in a worktree: a plain relative path that is not empty.
/// On Windows, it refuses a name with a colon, which can name another stream
/// of a file, and the name of a device.
pub(crate) fn file_path(relative: &str) -> Result<&Path, EngineError> {
    let path = Path::new(relative);
    let plain = path
        .components()
        .all(|part| matches!(part, Component::Normal(_)));
    if relative.is_empty() || !plain {
        return Err(error(
            ErrorCode::InvalidArgument,
            format!("{relative} is not a plain relative path of a file."),
        ));
    }
    if cfg!(windows) {
        for name in relative.split(['/', '\\']) {
            if name.contains(':') || is_device_name(name) {
                return Err(error(
                    ErrorCode::InvalidArgument,
                    format!("{name} is not a name that the engine takes on Windows."),
                ));
            }
        }
    }
    Ok(path)
}

/// Whether Windows keeps this name for a device, with each extension.
pub(crate) fn is_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    DEVICE_NAMES
        .iter()
        .any(|device| device.eq_ignore_ascii_case(stem))
}

/// Refuses (`permissionDenied`) a path that reaches a `.git` entry at any
/// depth, or an entry in one, also a `.git` entry that does not exist yet.
/// Each name of the request and each name after the links in the worktree
/// is compared in each letter case. Each entry on the resolved path is also
/// compared, as an entry of the file system, with the `.git` entry of its
/// folder, so another name of the system for that entry is refused too.
///
/// A path whose entry does not exist yet is checked through its folder.
pub(crate) fn refuse_git(dir: &Dir, path: &Path, shown: &str) -> Result<(), EngineError> {
    refuse_git_name(path, shown)?;
    if path.as_os_str().is_empty() {
        return Ok(());
    }
    let real = resolved(dir, path, shown)?;
    refuse_git_name(&real, shown)?;
    let mut folder = PathBuf::new();
    for part in real.components() {
        let entry = folder.join(part);
        let git = match identity(dir, &folder.join(".git")) {
            Ok(git) => Some(git),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(io_error(error, shown)),
        };
        // A new entry is not there yet: only its folders can be `.git`.
        if git.is_some_and(|git| identity(dir, &entry).is_ok_and(|found| found == git)) {
            return Err(in_git_data(shown));
        }
        folder = entry;
    }
    Ok(())
}

/// The path after the links in the worktree, or the path of the folder of an
/// entry with its name, for a new entry and for an entry that is not a file
/// or a folder. Such an entry, as a pipe, is not resolved, because on some
/// systems the open that resolves it waits; a request then refuses it as an
/// entry that is not a regular file.
fn resolved(dir: &Dir, path: &Path, shown: &str) -> Result<PathBuf, EngineError> {
    let through_folder = match dir.metadata(path) {
        Ok(metadata) => !metadata.is_file() && !metadata.is_dir(),
        Err(missing) if missing.kind() == io::ErrorKind::NotFound => true,
        Err(error) => return Err(io_error(error, shown)),
    };
    if !through_folder {
        return dir
            .canonicalize(path)
            .map_err(|error| io_error(error, shown));
    }
    let parent = path.parent().unwrap_or(Path::new(""));
    let folder = if parent.as_os_str().is_empty() {
        PathBuf::new()
    } else {
        dir.canonicalize(parent)
            .map_err(|error| io_error(error, shown))?
    };
    Ok(folder.join(path.file_name().unwrap_or_default()))
}

/// Protect a reserved directory, including links that resolve into it.
pub(crate) fn refuse_internal(
    dir: &Dir,
    path: &Path,
    shown: &str,
    name: &str,
) -> Result<(), EngineError> {
    let reserved = match identity(dir, Path::new(name)) {
        Ok(entry) => entry,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(io_error(error, name)),
    };
    let real = resolved(dir, path, shown)?;
    let mut prefix = PathBuf::new();
    for part in real.components() {
        prefix.push(part);
        match identity(dir, &prefix) {
            Ok(entry) if entry == reserved => {
                return Err(error(
                    ErrorCode::PermissionDenied,
                    format!("{shown} is in the protected folder {name}."),
                ));
            }
            Ok(_) => {}
            // A new file: the folders before it are checked.
            Err(error) if error.kind() == io::ErrorKind::NotFound => break,
            Err(error) => return Err(io_error(error, shown)),
        }
    }
    Ok(())
}

/// Refuses (`permissionDenied`) a path with a `.git` name in any letter case,
/// for a request that reaches no entry of the worktree, such as `git.show`.
pub(crate) fn refuse_git_name(path: &Path, shown: &str) -> Result<(), EngineError> {
    if path.components().any(|part| is_git_name(part.as_os_str())) {
        return Err(in_git_data(shown));
    }
    Ok(())
}

/// Whether a name is `.git` in any letter case. Windows drops the dots and
/// the spaces at the end of a name, so, as git does, each system also refuses
/// such a name.
pub(crate) fn is_git_name(name: &std::ffi::OsStr) -> bool {
    let bytes = name.as_encoded_bytes();
    let end = bytes
        .iter()
        .rposition(|byte| !matches!(byte, b'.' | b' '))
        .map_or(0, |last| last + 1);
    bytes[..end].eq_ignore_ascii_case(b".git")
}

fn in_git_data(shown: &str) -> EngineError {
    error(
        ErrorCode::PermissionDenied,
        format!("{shown} is in the git data of the worktree."),
    )
}

/// The entry of the file system that a path reaches, which does not change
/// with its name. Opening it does not wait, also for a pipe.
fn identity(dir: &Dir, path: &Path) -> io::Result<same_file::Handle> {
    let file = match dir.open_dir(path) {
        Ok(folder) => folder.into_std_file(),
        Err(_) => dir.open_with(path, &options(false))?.into_std(),
    };
    same_file::Handle::from_file(file)
}

/// The options that open a file to read, or to read and write. On Unix, the
/// open does not wait for a pipe or a device, which the engine then refuses.
fn options(write: bool) -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true).write(write);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32);
    }
    options
}

/// Opens a regular file to read, or to read and write. Refuses each other
/// kind, such as a folder or a pipe (`invalidArgument`), and a path that does
/// not exist (`notFound`).
pub(crate) fn open_file(
    dir: &Dir,
    path: &Path,
    shown: &str,
    write: bool,
) -> Result<File, EngineError> {
    let not_regular = || {
        error(
            ErrorCode::InvalidArgument,
            format!("{shown} is not a regular file."),
        )
    };
    let file = dir.open_with(path, &options(write)).map_err(|failed| {
        // Windows opens no folder as a file, and tells it as a missing
        // permission: the kind of the entry tells the true reason. A link
        // keeps the reason of the open, such as a link out of the worktree.
        if dir.symlink_metadata(path).is_ok_and(|metadata| {
            let kind = metadata.file_type();
            !kind.is_file() && !kind.is_symlink()
        }) {
            return not_regular();
        }
        match (write, failed.kind()) {
            (true, io::ErrorKind::PermissionDenied) => error(
                ErrorCode::PermissionDenied,
                format!("The engine cannot write {shown}."),
            ),
            _ => io_error(failed, shown),
        }
    })?;
    let regular = file
        .metadata()
        .map_err(|error| io_error(error, shown))?
        .is_file();
    if !regular {
        return Err(not_regular());
    }
    Ok(file)
}

/// Reads the whole file, at most [`TEXT_LIMIT`] bytes. Refuses a larger file
/// (`tooLarge`) when it reaches the limit, without reading more.
pub(crate) fn read_limited(file: &mut File, shown: &str) -> Result<Vec<u8>, EngineError> {
    let mut bytes = Vec::new();
    file.take(TEXT_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| io_error(error, shown))?;
    if bytes.len() > TEXT_LIMIT {
        return Err(too_large(shown));
    }
    Ok(bytes)
}

pub(crate) fn too_large(shown: &str) -> EngineError {
    error(
        ErrorCode::TooLarge,
        format!("{shown} is larger than 4 MiB."),
    )
}

/// The text of the bytes. Refuses bytes that are not UTF-8 or that have a
/// NUL byte (`notText`).
pub(crate) fn text(bytes: Vec<u8>, shown: &str) -> Result<String, EngineError> {
    let refused = || error(ErrorCode::NotText, format!("{shown} is not a text file."));
    if bytes.contains(&0) {
        return Err(refused());
    }
    String::from_utf8(bytes).map_err(|_| refused())
}

/// The version of a text: the SHA-256 of its bytes, as 64 lowercase
/// hexadecimal characters.
pub(crate) fn version(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        let _ = write!(text, "{byte:02x}");
    }
    text
}

/// Writes the text into a file that the engine opened to read and write,
/// when its bytes have the version `expected`. Refuses a file with another
/// version or of more than [`TEXT_LIMIT`] bytes (`conflict`), and a file with
/// more than one name (`permissionDenied`), and changes nothing then.
pub(crate) fn write_over(
    file: &mut File,
    text: &[u8],
    expected: &str,
    shown: &str,
) -> Result<(), EngineError> {
    if links(file).map_err(|error| io_error(error, shown))? > 1 {
        return Err(error(
            ErrorCode::PermissionDenied,
            format!(
                "{shown} has more than one name, and another name can be outside the worktree."
            ),
        ));
    }
    let changed = || {
        error(
            ErrorCode::Conflict,
            format!("{shown} changed after the app read it."),
        )
    };
    let current = match read_limited(file, shown) {
        Ok(current) => current,
        Err(refused) if refused.code == ErrorCode::TooLarge => return Err(changed()),
        Err(refused) => return Err(refused),
    };
    if version(&current) != expected {
        return Err(changed());
    }
    let written = (|| {
        file.seek(SeekFrom::Start(0))?;
        file.write_all(text)?;
        file.set_len(text.len() as u64)?;
        file.sync_all()
    })();
    written.map_err(|error| io_error(error, shown))
}

/// Makes a new file with the text. Refuses a name that is there, also as a
/// link with no target (`conflict`).
pub(crate) fn write_new(
    dir: &Dir,
    path: &Path,
    text: &[u8],
    shown: &str,
) -> Result<(), EngineError> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    let mut file = dir
        .open_with(path, &options)
        .map_err(|made| match made.kind() {
            io::ErrorKind::AlreadyExists => {
                error(ErrorCode::Conflict, format!("{shown} is there already."))
            }
            io::ErrorKind::PermissionDenied => error(
                ErrorCode::PermissionDenied,
                format!("The engine cannot write {shown}."),
            ),
            _ => io_error(made, shown),
        })?;
    let written = file.write_all(text).and_then(|()| file.sync_all());
    written.map_err(|error| io_error(error, shown))
}

/// The number of names of a file.
fn links(file: &File) -> io::Result<u64> {
    #[cfg(unix)]
    {
        use cap_std::fs::MetadataExt;
        Ok(file.metadata()?.nlink())
    }
    #[cfg(windows)]
    {
        let handle = file.try_clone()?.into_std();
        Ok(winapi_util::file::information(&handle)?.number_of_links())
    }
}

/// A part of a file, its size, and its revision.
pub(crate) struct Range {
    pub(crate) bytes: Vec<u8>,
    pub(crate) size: u64,
    pub(crate) revision: String,
}

/// Reads at most `length` bytes from `offset`, through the handle of the
/// file, between two checks of its revision (`docs/architecture.md`,
/// "Files", "Ranges", rules 1 and 2). An offset at the size answers no
/// bytes, and a part that goes over the end is cut at the end.
///
/// Refuses an offset after the size (`invalidArgument`), and a file whose
/// revision, before or after the read, is not `expected`, or changes during
/// the read when nothing is expected (`conflict`).
pub(crate) fn read_range(
    file: &mut File,
    offset: u64,
    length: u32,
    expected: Option<&str>,
    shown: &str,
) -> Result<Range, EngineError> {
    let (before, size) = revision(file).map_err(|error| io_error(error, shown))?;
    let changed = || {
        error(
            ErrorCode::Conflict,
            format!("{shown} changed after the app read it."),
        )
    };
    let expected = expected.unwrap_or(&before);
    if before != expected {
        return Err(changed());
    }
    if offset > size {
        return Err(error(
            ErrorCode::InvalidArgument,
            format!("The offset {offset} is after the end of {shown}, at {size}."),
        ));
    }
    let wanted = u64::from(length).min(size - offset);
    let mut bytes = Vec::with_capacity(usize::try_from(wanted).unwrap_or(0));
    let read = (|| {
        file.seek(SeekFrom::Start(offset))?;
        file.take(wanted).read_to_end(&mut bytes)
    })();
    read.map_err(|error| io_error(error, shown))?;
    let (after, _) = revision(file).map_err(|error| io_error(error, shown))?;
    if after != expected {
        return Err(changed());
    }
    Ok(Range {
        bytes,
        size,
        revision: before,
    })
}

/// The revision of an open file, and its size: the entry of the file
/// system, the size, and the time of the last change. It is not a hash, so
/// the first part of a large file comes at once.
fn revision(file: &File) -> io::Result<(String, u64)> {
    let data = file.metadata()?;
    let size = data.len();
    let changed = data
        .modified()?
        .into_std()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_nanos());
    #[cfg(unix)]
    let entry = {
        use cap_std::fs::MetadataExt;
        (data.dev(), data.ino())
    };
    #[cfg(windows)]
    let entry = {
        let handle = file.try_clone()?.into_std();
        let information = winapi_util::file::information(&handle)?;
        (information.volume_serial_number(), information.file_index())
    };
    Ok((
        format!("{:x}-{:x}-{size:x}-{changed:x}", entry.0, entry.1),
        size,
    ))
}
