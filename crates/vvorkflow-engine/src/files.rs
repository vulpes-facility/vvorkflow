//! The files of a worktree (`docs/architecture.md`, "Files"): the paths that
//! a request can reach, the text of a file and its version, and the write
//! that checks that version.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};

use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, OpenOptions};
use sha2::{Digest, Sha256};
use vvorkflow_protocol::{EngineError, ErrorCode, windows_names};

use crate::io_error;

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
        return Err(EngineError::invalid(format!(
            "{relative} is not a plain relative path of a file."
        )));
    }
    if cfg!(windows) {
        for name in relative.split(['/', '\\']) {
            if name.contains(':') || windows_names::is_device_name(name) {
                return Err(EngineError::invalid(format!(
                    "{name} is not a name that the engine takes on Windows."
                )));
            }
        }
    }
    Ok(path)
}

/// Refuses (`permissionDenied`) a path that reaches a `.git` entry at any
/// depth, or an entry in one, also a `.git` entry that does not exist yet.
/// Each name of the request and each name after the links in the worktree
/// is compared in each letter case. Each entry on the resolved path is also
/// compared, as an entry of the file system, with the `.git` entry of its
/// folder, so another name of the system for that entry is refused too.
///
/// A path whose entry does not exist yet is checked through its folder. The
/// check fails closed: an entry beside a `.git` entry whose identity the
/// engine cannot read is refused, because it can be that entry.
pub(crate) fn refuse_git(dir: &Dir, path: &Path, shown: &str) -> Result<(), EngineError> {
    refuse_reserved_name(path, shown)?;
    if path.as_os_str().is_empty() {
        return Ok(());
    }
    let real = resolved(dir, path, shown)?;
    refuse_reserved_name(&real, shown)?;
    let mut folder = PathBuf::new();
    for part in real.components() {
        let entry = folder.join(part);
        let git = match identity(dir, &folder.join(".git")) {
            Ok(git) => Some(git),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(io_error(error, shown)),
        };
        if let Some(git) = git {
            match identity(dir, &entry) {
                Ok(found) if found == git => return Err(in_git_data(shown)),
                Ok(_) => {}
                // A new entry is not there yet: only its folders can be `.git`.
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(unchecked(error, shown)),
            }
        }
        folder = entry;
    }
    Ok(())
}

/// The checks of [`refuse_git`] for many files of one folder handle, as a
/// search makes them: each folder is resolved and checked once, so a file
/// costs one open, which also gives the check of its own entry.
pub(crate) struct GitChecks<'a> {
    dir: &'a Dir,
    /// The real path of each folder, as a request names it.
    real: HashMap<PathBuf, PathBuf>,
    /// Whether each real folder, and each one above it, is no git data.
    clean: HashMap<PathBuf, bool>,
    /// The identity of the `.git` entry of each real folder, if it has one.
    gits: HashMap<PathBuf, Option<Entry>>,
    /// The identity of an open file: [`file_entry`], which a test replaces.
    entry_of: fn(&File) -> io::Result<Entry>,
}

impl<'a> GitChecks<'a> {
    pub(crate) fn new(dir: &'a Dir) -> Self {
        Self {
            dir,
            real: HashMap::new(),
            clean: HashMap::new(),
            gits: HashMap::new(),
            entry_of: file_entry,
        }
    }

    /// Opens `path` to read, when a search reads it: a regular file, not a
    /// link, that [`refuse_git`] does not refuse. One handle gives the kind
    /// and the identity of the file and then its text, so the file is
    /// opened once. The file takes the real path of its folder, which each
    /// later file of that folder takes too.
    pub(crate) fn open(&mut self, path: &Path, shown: &str) -> Option<File> {
        refuse_reserved_name(path, shown).ok()?;
        let mut options = options(false);
        options.follow(FollowSymlinks::No);
        let file = self.dir.open_with(path, &options).ok()?;
        crate::sharing::check_volume(&file, shown).ok()?;
        let metadata = file.metadata().ok()?;
        if !metadata.is_file() || self.refuse_file(path, &file, shown).is_err() {
            return None;
        }
        #[cfg(windows)]
        let file = self.through_reparse_point(path, shown, file, &metadata)?;
        Some(file)
    }

    /// Windows opens a file with a reparse point that is not a link, such as
    /// a file of a cloud folder, as its reparse point, which may not give the
    /// text of the file. Such a file opens again through its reparse point,
    /// only as the same entry.
    #[cfg(windows)]
    fn through_reparse_point(
        &self,
        path: &Path,
        shown: &str,
        file: File,
        metadata: &cap_std::fs::Metadata,
    ) -> Option<File> {
        use cap_fs_ext::OsMetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
            return Some(file);
        }
        let again = open_file(self.dir, path, shown, false).ok()?;
        let entry = |file: &File| (self.entry_of)(file).ok();
        (entry(&file)? == entry(&again)?).then_some(again)
    }

    /// The checks of `file`, the regular file at `path`, which is not a link.
    fn refuse_file(&mut self, path: &Path, file: &File, shown: &str) -> Result<(), EngineError> {
        let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
            return refuse_git(self.dir, path, shown);
        };
        let folder = match self.real.get(parent) {
            Some(real) => real.clone(),
            None => {
                let real = if parent.as_os_str().is_empty() {
                    PathBuf::new()
                } else {
                    self.dir
                        .canonicalize(parent)
                        .map_err(|error| io_error(error, shown))?
                };
                self.real.insert(parent.to_owned(), real.clone());
                real
            }
        };
        let real = folder.join(name);
        refuse_reserved_name(&real, shown)?;
        let failed = |error: io::Error| io_error(error, shown);
        if !self.clean(&folder).map_err(failed)? {
            return Err(in_git_data(shown));
        }
        // Only a folder with a `.git` entry has a file that can be that
        // entry under another name. A file with no identity can be that
        // entry, so the check fails closed and refuses it.
        if let Some(git) = self.git(&folder).map_err(failed)?
            && (self.entry_of)(file).map_err(|error| unchecked(error, shown))? == git
        {
            return Err(in_git_data(shown));
        }
        Ok(())
    }

    /// The identity of the `.git` entry of a real folder, if it has one.
    fn git(&mut self, folder: &Path) -> io::Result<Option<Entry>> {
        if let Some(known) = self.gits.get(folder) {
            return Ok(*known);
        }
        let git = match identity(self.dir, &folder.join(".git")) {
            Ok(git) => Some(git),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };
        self.gits.insert(folder.to_owned(), git);
        Ok(git)
    }

    /// Whether a real folder, and each folder above it, is not the `.git`
    /// entry of the folder above it.
    fn clean(&mut self, folder: &Path) -> io::Result<bool> {
        if folder.as_os_str().is_empty() {
            return Ok(true);
        }
        if let Some(known) = self.clean.get(folder) {
            return Ok(*known);
        }
        let parent = folder.parent().unwrap_or(Path::new(""));
        // A folder with no identity can be the `.git` entry: the check fails
        // closed, as for a file.
        let clean = self.clean(parent)?
            && match self.git(parent)? {
                Some(git) => identity(self.dir, folder)? != git,
                None => true,
            };
        self.clean.insert(folder.to_owned(), clean);
        Ok(clean)
    }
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

/// The index of the folder of `folders`, each relative to the root, that
/// holds the entry of `path`, or none. Each folder on the path after the
/// links in the root is compared, as an entry of the file system, with each
/// of `folders`, so another letter case, another name of the system for one
/// of them, and a link or a junction into one are found. A folder of
/// `folders` that is not there holds nothing, and a new last part of `path`
/// is checked through its folder.
///
/// The check fails closed: an entry whose identity the engine cannot read
/// gives an error, and a path whose folder is not there gives `notFound`,
/// as the request itself would, also for another letter case on a system
/// that keeps the letter case of names, such as Linux.
pub(crate) fn protected_folder(
    dir: &Dir,
    path: &Path,
    shown: &str,
    folders: &[&Path],
) -> Result<Option<usize>, EngineError> {
    let protected = identities(dir, folders)?;
    if protected.is_empty() {
        return Ok(None);
    }
    let real = resolved(dir, path, shown)?;
    let mut prefix = PathBuf::new();
    for part in real.components() {
        prefix.push(part);
        match identity(dir, &prefix) {
            Ok(entry) => {
                if let Some((index, _)) = protected.iter().find(|(_, folder)| *folder == entry) {
                    return Ok(Some(*index));
                }
            }
            // A new entry: the folders before it are checked.
            Err(error) if error.kind() == io::ErrorKind::NotFound => break,
            Err(error) => return Err(io_error(error, shown)),
        }
    }
    Ok(None)
}

/// The index of the folder of `folders` that the entry of `path` itself
/// holds, or is: the entry, with no link at its end followed, is compared
/// with each folder on the way to each of `folders`, as an entry of the file
/// system. So a delete or a move of a folder in another letter case or under
/// another name of the system never takes a protected folder along, and a
/// link to such a folder, which a delete or a move takes alone, holds none.
pub(crate) fn holds_protected(
    dir: &Dir,
    path: &Path,
    shown: &str,
    folders: &[&Path],
) -> Result<Option<usize>, EngineError> {
    let entry = match dir.symlink_metadata(path) {
        Ok(metadata) => Entry::of(&metadata),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_error(error, shown)),
    };
    for (index, folder) in folders.iter().enumerate() {
        let mut prefix = PathBuf::new();
        for part in folder.components() {
            prefix.push(part);
            match identity(dir, &prefix) {
                Ok(found) if found == entry => return Ok(Some(index)),
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => break,
                Err(error) => return Err(io_error(error, shown)),
            }
        }
    }
    Ok(None)
}

/// The identity of each folder of `folders` that is there, with its index.
fn identities(dir: &Dir, folders: &[&Path]) -> Result<Vec<(usize, Entry)>, EngineError> {
    let mut found = Vec::with_capacity(folders.len());
    for (index, folder) in folders.iter().enumerate() {
        match identity(dir, folder) {
            Ok(entry) => found.push((index, entry)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(io_error(error, &folder.to_string_lossy())),
        }
    }
    Ok(found)
}

/// Refuses (`permissionDenied`) a path with a copy stage or a `.git` name
/// ([`crate::names::is_git`]), for a request that reaches no entry of the
/// worktree, such as `git.show`.
pub(crate) fn refuse_reserved_name(path: &Path, shown: &str) -> Result<(), EngineError> {
    if crate::names::in_stage(path) {
        return Err(EngineError::denied("A temporary copy is private."));
    }
    if path
        .components()
        .any(|part| crate::names::is_git(part.as_os_str()))
    {
        return Err(in_git_data(shown));
    }
    Ok(())
}

fn in_git_data(shown: &str) -> EngineError {
    EngineError::denied(format!(
        "{} is in the git data of the worktree.",
        crate::paths::shown(shown)
    ))
}

/// The refusal of an entry beside the git data whose identity the engine
/// could not read, with the error of the system as its detail.
fn unchecked(cause: io::Error, shown: &str) -> EngineError {
    EngineError::denied(format!(
        "The engine could not check that {shown} is not the git data of the worktree, so it does not use it ({cause})."
    ))
}

/// The identity of an entry of the file system, which does not change with
/// its name: the device and the inode, or on Windows the volume and the
/// file index.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Entry {
    device: u64,
    inode: u64,
}

impl Entry {
    pub(crate) fn same_volume(self, other: Self) -> bool {
        self.device == other.device
    }

    pub(crate) fn key(self) -> String {
        format!("{:x}-{:x}", self.device, self.inode)
    }

    pub(crate) fn of(metadata: &cap_std::fs::Metadata) -> Self {
        use cap_fs_ext::MetadataExt;
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
        }
    }
}

/// The identity of an open file, as [`identity`] gives it for a path.
pub(crate) fn file_entry(file: &File) -> io::Result<Entry> {
    Ok(Entry::of(&file.metadata()?))
}

/// The identity of the entry that a path reaches in the root, through the
/// links in it, as git reads a `.git` link. It reads only the metadata of
/// the entry, so it never needs the permission to read the entry, and it
/// does not wait for a pipe. On Windows, it opens the entry with no access
/// to its content, which no sharing mode of another program blocks.
fn identity(dir: &Dir, path: &Path) -> io::Result<Entry> {
    Ok(Entry::of(&dir.metadata(path)?))
}

/// A symbolic link or a Windows reparse point.
pub(crate) fn indirect(meta: &cap_std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use cap_fs_ext::OsMetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

/// The options that open a file to read, or to read and write. On Unix, the
/// open does not wait for a pipe or a device, which the engine then refuses.
pub(crate) fn options(write: bool) -> OpenOptions {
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
    let not_regular = || EngineError::invalid(format!("{shown} is not a regular file."));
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
            (true, io::ErrorKind::PermissionDenied) => {
                EngineError::denied(format!("The engine cannot write {shown}."))
            }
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
    crate::sharing::check_volume(&file, shown)?;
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
    EngineError::too_large(format!("{shown} is larger than 4 MiB."))
}

/// The text of the bytes. Refuses bytes that are not UTF-8 or that have a
/// NUL byte (`notText`).
pub(crate) fn text(bytes: Vec<u8>, shown: &str) -> Result<String, EngineError> {
    let refused = || EngineError::not_text(format!("{shown} is not a text file."));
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
/// when its bytes have the version `expected`. A file that already has the
/// text passes with no write, as for a save that the client sends again
/// after it lost the answer. Refuses a file with another version or of more
/// than [`TEXT_LIMIT`] bytes (`conflict`), and a file with more than one name
/// (`permissionDenied`), and changes nothing then.
pub(crate) fn write_over(
    file: &mut File,
    text: &[u8],
    expected: &str,
    shown: &str,
) -> Result<(), EngineError> {
    if links(file).map_err(|error| io_error(error, shown))? > 1 {
        return Err(EngineError::denied(format!(
            "{shown} has more than one name, and another name can be outside the worktree."
        )));
    }
    let changed = || EngineError::conflict(format!("{shown} changed after the app read it."));
    let current = match read_limited(file, shown) {
        Ok(current) => current,
        Err(refused) if refused.code == ErrorCode::TooLarge => return Err(changed()),
        Err(refused) => return Err(refused),
    };
    if current == text {
        return Ok(());
    }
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
                EngineError::conflict(format!("{shown} is there already."))
            }
            io::ErrorKind::PermissionDenied => {
                EngineError::denied(format!("The engine cannot write {shown}."))
            }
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
    /// Whether the file has an execute bit of Unix, or none on Windows,
    /// which has no such bit.
    pub(crate) executable: Option<bool>,
}

impl Range {
    /// The bytes of the part, in Base64.
    pub(crate) fn data(&self) -> String {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD.encode(&self.bytes)
    }
}

/// Refuses a part that starts after 2^53 − 1 or has more than 1 MiB.
pub(crate) fn check_part(offset: u64, length: u32) -> Result<(), EngineError> {
    if offset > vvorkflow_protocol::MAX_OFFSET || length > vvorkflow_protocol::MAX_RANGE {
        return Err(EngineError::invalid(
            "A part starts at most at 2^53 − 1, and has at most 1 MiB.",
        ));
    }
    Ok(())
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
    let changed = || EngineError::conflict(format!("{shown} changed after the app read it."));
    let expected = expected.unwrap_or(&before);
    if before != expected {
        return Err(changed());
    }
    if offset > size {
        return Err(EngineError::invalid(format!(
            "The offset {offset} is after the end of {shown}, at {size}."
        )));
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
        executable: executable(file).map_err(|error| io_error(error, shown))?,
    })
}

/// Whether an open file has an execute bit of Unix, for the owner, the group
/// or the others. Windows has no such bit.
fn executable(file: &File) -> io::Result<Option<bool>> {
    #[cfg(unix)]
    {
        use cap_std::fs::PermissionsExt;
        Ok(Some(file.metadata()?.permissions().mode() & 0o111 != 0))
    }
    #[cfg(windows)]
    {
        let _ = file;
        Ok(None)
    }
}

/// The revision of an open file, and its size: the entry of the file
/// system, the size, and the time of the last change. It is not a hash, so
/// the first part of a large file comes at once.
pub(crate) fn revision(file: &File) -> io::Result<(String, u64)> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use cap_std::ambient_authority;

    /// A link to a folder: a symbolic link on Unix, and a junction on
    /// Windows, which needs no privilege.
    fn link_folder(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        {
            let status = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
        }
    }

    /// A protected folder is found by the entries of the file system: in
    /// each letter case that the system reads, through a link into it, and
    /// in each folder on the way to it, but not as a link to it or as a
    /// folder beside it.
    #[test]
    fn a_protected_folder_is_found_as_an_entry_of_the_file_system() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path();
        std::fs::create_dir_all(root.join("sub/wt/inner")).unwrap();
        std::fs::create_dir_all(root.join("other")).unwrap();
        // A relative symbolic link on Unix, which the handle of the root
        // follows; a junction on Windows holds the full path of its target,
        // which the handle never follows, so the check fails closed there.
        #[cfg(unix)]
        std::os::unix::fs::symlink("sub/wt", root.join("into")).unwrap();
        #[cfg(windows)]
        link_folder(&root.join("sub").join("wt"), &root.join("into"));
        let dir = Dir::open_ambient_dir(root, ambient_authority()).unwrap();
        let folders = [Path::new("sub/wt")];
        let found = |path: &str| protected_folder(&dir, Path::new(path), path, &folders);
        let inside = |path: &str| found(path).unwrap();
        let holds = |path: &str| holds_protected(&dir, Path::new(path), path, &folders).unwrap();
        let other_case = cfg!(any(windows, target_os = "macos"));
        assert_eq!(inside("sub/wt/inner"), Some(0));
        assert_eq!(inside("sub/wt/new.txt"), Some(0));
        if cfg!(unix) {
            assert_eq!(inside("into/inner"), Some(0));
        } else {
            assert_eq!(
                found("into/inner").unwrap_err().code,
                ErrorCode::PermissionDenied
            );
        }
        // Linux keeps the letter case: there `SUB` is not there.
        if other_case {
            assert_eq!(inside("SUB/WT"), Some(0));
        } else {
            assert_eq!(found("SUB/WT").unwrap_err().code, ErrorCode::NotFound);
        }
        assert_eq!(inside("sub/other.txt"), None);
        assert_eq!(inside("other"), None);
        assert_eq!(holds("sub"), Some(0));
        assert_eq!(holds("sub/wt"), Some(0));
        assert_eq!(holds("Sub"), other_case.then_some(0));
        assert_eq!(holds("into"), None);
        assert_eq!(holds("other"), None);
        assert_eq!(holds("missing"), None);
    }

    #[test]
    fn a_search_reads_the_regular_files_that_one_check_allows() {
        let _reach = crate::sharing::local();
        let base = tempfile::tempdir().unwrap();
        let root = base.path();
        for folder in [".git", "src", "sub", "deep/x/y"] {
            std::fs::create_dir_all(root.join(folder)).unwrap();
        }
        for file in [
            ".git/config",
            ".git/HEAD",
            "src/a.txt",
            "sub/b.txt",
            "deep/x/y/c.txt",
        ] {
            std::fs::write(root.join(file), "text").unwrap();
        }
        // A linked worktree or a submodule has a `.git` file.
        std::fs::write(root.join("sub/.git"), "gitdir: ../.git").unwrap();
        // A link to the git data that stays in the root. Windows makes a
        // junction, with the full path of its target, which the handle of the
        // root refuses.
        #[cfg(unix)]
        std::os::unix::fs::symlink("../.git", root.join("src/into-git")).unwrap();
        #[cfg(windows)]
        link_folder(&root.join(".git"), &root.join("src").join("into-git"));
        let dir = Dir::open_ambient_dir(root, ambient_authority()).unwrap();
        let mut checks = GitChecks::new(&dir);
        for (path, allowed) in [
            ("src/a.txt", true),
            ("sub/b.txt", true),
            ("deep/x/y/c.txt", true),
            (".git/config", false),
            (".GIT/config", false),
            ("src/into-git/config", false),
            ("src/into-git/HEAD", false),
            ("sub/.git", false),
            ("src/a.txt", true),
        ] {
            let one = refuse_git(&dir, Path::new(path), path).is_ok();
            let many = checks.open(Path::new(path), path).is_some();
            assert_eq!((one, many), (allowed, allowed), "{path}");
        }
        // A search reads no link and no folder.
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("a.txt", root.join("src/link.txt")).unwrap();
            assert!(
                checks
                    .open(Path::new("src/link.txt"), "src/link.txt")
                    .is_none()
            );
        }
        assert!(
            checks
                .open(Path::new("src/into-git"), "src/into-git")
                .is_none()
        );
        assert!(checks.open(Path::new("deep/x"), "deep/x").is_none());
    }

    #[test]
    fn a_search_refuses_a_file_whose_identity_it_cannot_read_beside_a_git_entry() {
        let _reach = crate::sharing::local();
        let base = tempfile::tempdir().unwrap();
        let root = base.path();
        for folder in [".git", "src", "sub"] {
            std::fs::create_dir_all(root.join(folder)).unwrap();
        }
        for file in ["top.txt", "src/a.txt", "sub/b.txt"] {
            std::fs::write(root.join(file), "text").unwrap();
        }
        std::fs::write(root.join("sub/.git"), "gitdir: ../.git").unwrap();
        let dir = Dir::open_ambient_dir(root, ambient_authority()).unwrap();
        let mut checks = GitChecks::new(&dir);
        // A failure of the stat of the file.
        checks.entry_of = |_| Err(io::Error::other("no identity"));
        // A file beside a `.git` entry can be that entry under another name,
        // so with no identity the check refuses it. A folder with no `.git`
        // entry needs no identity of its files.
        for (path, allowed) in [
            ("top.txt", false),
            ("sub/b.txt", false),
            ("src/a.txt", true),
        ] {
            let shown = path;
            let path = Path::new(path);
            assert_eq!(checks.open(path, shown).is_some(), allowed, "{shown}");
            let checked = checks.refuse_file(path, &dir.open(path).unwrap(), shown);
            assert_eq!(checked.is_ok(), allowed, "{shown}");
            if let Err(refused) = checked {
                assert!(
                    refused.message.starts_with(&format!(
                        "The engine could not check that {shown} is not the git data"
                    )),
                    "{}",
                    refused.message
                );
            }
        }
    }

    /// A file beside the git data of the root, and the handle of the root.
    fn beside_git() -> (tempfile::TempDir, Dir) {
        let base = tempfile::tempdir().unwrap();
        std::fs::create_dir(base.path().join(".git")).unwrap();
        std::fs::write(base.path().join("a.txt"), "text").unwrap();
        let dir = Dir::open_ambient_dir(base.path(), ambient_authority()).unwrap();
        (base, dir)
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_another_program_holds_has_its_identity() {
        use std::os::windows::fs::OpenOptionsExt;
        let (base, dir) = beside_git();
        // Another program holds the file with no sharing at all.
        let _held = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(base.path().join("a.txt"))
            .unwrap();
        assert!(std::fs::read(base.path().join("a.txt")).is_err());
        refuse_git(&dir, Path::new("a.txt"), "a.txt").unwrap();
        assert!(refuse_git(&dir, Path::new(".git"), ".git").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn an_entry_that_the_user_cannot_read_has_its_identity() {
        use std::os::unix::fs::PermissionsExt;
        let (base, dir) = beside_git();
        let file = base.path().join("a.txt");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
        refuse_git(&dir, Path::new("a.txt"), "a.txt").unwrap();
        // A new entry has no identity yet, and only its folder counts.
        refuse_git(&dir, Path::new("new.txt"), "new.txt").unwrap();
        assert!(refuse_git(&dir, Path::new(".git"), ".git").is_err());
    }

    // A junction of Windows has an absolute target, which the handle of the
    // root does not follow.
    #[cfg(unix)]
    #[test]
    fn the_folder_that_a_git_link_leads_to_is_git_data() {
        let (base, dir) = beside_git();
        std::fs::remove_dir(base.path().join(".git")).unwrap();
        std::fs::create_dir(base.path().join("data")).unwrap();
        std::fs::write(base.path().join("data/config"), "[core]").unwrap();
        link_folder(Path::new("data"), &base.path().join(".git"));
        for path in ["data", "data/config", "data/new"] {
            let refused = refuse_git(&dir, Path::new(path), path).unwrap_err();
            assert_eq!(
                refused.message,
                format!("{path} is in the git data of the worktree.")
            );
        }
        refuse_git(&dir, Path::new("a.txt"), "a.txt").unwrap();
    }

    #[test]
    fn a_folder_that_becomes_a_link_after_the_check_never_leads_out_of_the_root() {
        let _reach = crate::sharing::local();
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("root");
        let outside = base.path().join("outside");
        for folder in [root.join("src"), outside.clone()] {
            std::fs::create_dir_all(folder).unwrap();
        }
        std::fs::write(root.join("src").join("a.txt"), "inside").unwrap();
        std::fs::write(outside.join("a.txt"), "outside").unwrap();
        let dir = Dir::open_ambient_dir(&root, ambient_authority()).unwrap();
        let mut checks = GitChecks::new(&dir);
        let path = Path::new("src/a.txt");
        let mut read = || {
            checks.open(path, "src/a.txt").map(|mut file| {
                let mut text = String::new();
                file.read_to_string(&mut text).unwrap();
                text
            })
        };
        assert_eq!(read().as_deref(), Some("inside"));
        // Another process swaps the folder for a link out of the root after
        // the checks of the folder: the path now leads out of the root, and
        // the open through the handle of the root refuses it, whatever the
        // checks keep.
        std::fs::remove_dir_all(root.join("src")).unwrap();
        link_folder(&outside, &root.join("src"));
        let swapped = std::fs::read_to_string(root.join("src").join("a.txt"));
        assert_eq!(swapped.unwrap(), "outside");
        assert_eq!(read(), None, "the search read a file outside the root");
    }
}
