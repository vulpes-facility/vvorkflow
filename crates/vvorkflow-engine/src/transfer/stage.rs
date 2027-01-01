//! Receive uploads and downloads in ordinary .part files next to the
//! selected destination. Only a complete file gets the final name.

mod local;
pub use local::{LocalEntry, LocalItem, LocalRead, Replacement, SkippedEntry};
#[cfg(unix)]
mod unix;
#[cfg(windows)]
use super::windows as system;
#[cfg(unix)]
use unix as system;

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use cap_std::fs::{Dir, File};
use vvorkflow_protocol::EngineError;

use super::source::{self, indirect as link};
use crate::{files::Entry, io_error, names, sharing};

fn changed() -> EngineError {
    EngineError::failed("The transfer folder or temporary file changed.")
}

fn collision(name: &str) -> EngineError {
    EngineError::conflict(format!("{name} is there already."))
}

fn access_error(error: io::Error) -> EngineError {
    match error.kind() {
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => {
            EngineError::denied("The destination folder is not writable. Choose another folder.")
        }
        _ => io_error(error, "the destination folder"),
    }
}

fn unsupported_rename(error: &io::Error) -> bool {
    if matches!(
        error.kind(),
        io::ErrorKind::Unsupported | io::ErrorKind::InvalidInput
    ) {
        return true;
    }
    #[cfg(unix)]
    {
        // On Darwin ENOTSUP differs from EOPNOTSUPP. An exFAT volume
        // reports the former without the standard Unsupported kind.
        error
            .raw_os_error()
            .is_some_and(|code| [libc::ENOTSUP, libc::EOPNOTSUPP, libc::ENOSYS].contains(&code))
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED};
        error
            .raw_os_error()
            .is_some_and(|code| matches!(code as u32, ERROR_INVALID_FUNCTION | ERROR_NOT_SUPPORTED))
    }
}

fn creation(error: io::Error, name: &str) -> EngineError {
    if error.kind() == io::ErrorKind::AlreadyExists {
        collision(name)
    } else {
        io_error(error, name)
    }
}

/// A received name is one leaf on the receiving system. Inspect it before
/// joining it to anything, even for a suggestion after a conflict.
pub fn validate_leaf(name: &str) -> Result<(), EngineError> {
    let valid = !matches!(name, "" | "." | "..") && !name.contains(['/', '\0']);
    #[cfg(windows)]
    let valid = valid && !name.contains('\\') && crate::paths::plain_name(name);
    #[cfg(any(windows, target_os = "macos"))]
    let valid = valid && name.encode_utf16().count() <= 255;
    #[cfg(all(unix, not(target_os = "macos")))]
    let valid = valid && name.len() <= 255;
    if !valid {
        return Err(EngineError::invalid(
            "Choose a valid file name on this computer.",
        ));
    }
    if names::is_git(name.as_ref()) || names::is_copy_stage(name.as_ref()) {
        return Err(EngineError::denied("This name is reserved."));
    }
    Ok(())
}

/// An existing destination folder. Only native pickers and the engine can
/// supply a root. All children use single names relative to its handle.
pub struct Destination {
    dir: Dir,
    path: PathBuf,
    id: Entry,
}

impl Destination {
    pub(super) fn pinned(dir: Dir, path: PathBuf) -> Result<Self, EngineError> {
        let meta = dir
            .dir_metadata()
            .map_err(|e| io_error(e, "the transfer folder"))?;
        if source::opened_link(&dir, &meta) {
            return Err(changed());
        }
        let target = Self {
            dir,
            path,
            id: Entry::of(&meta),
        };
        target.current()?;
        Ok(target)
    }

    fn current(&self) -> Result<(), EngineError> {
        // The handle pins the stored identity. Unix can compare it with
        // the directory entry without opening it again for each check.
        #[cfg(unix)]
        let same = std::fs::symlink_metadata(&self.path)
            .map(cap_std::fs::Metadata::from_just_metadata)
            .is_ok_and(|meta| meta.is_dir() && Entry::of(&meta) == self.id);
        #[cfg(windows)]
        let same = crate::same_folder(&self.dir, &self.path);
        same.then_some(()).ok_or_else(changed)
    }

    /// Check each component of a path approved by the native client.
    pub fn open(path: &Path) -> Result<Self, EngineError> {
        let _reach = sharing::local();
        if !path.is_absolute() {
            return Err(changed());
        }
        let base = path.ancestors().last().ok_or_else(changed)?;
        let rest = path.strip_prefix(base).map_err(|_| changed())?;
        if rest
            .components()
            .any(|part| !matches!(part, std::path::Component::Normal(_)))
        {
            return Err(changed());
        }
        let dir = source::folder(&crate::open_dir(base)?, rest, "the transfer folder")?;
        Self::pinned(dir, path.to_owned())
    }

    fn copy_handle(&self) -> Result<Self, EngineError> {
        let dir = self
            .dir
            .try_clone()
            .map_err(|e| io_error(e, "the transfer folder"))?;
        Ok(Self {
            dir,
            path: self.path.clone(),
            id: self.id,
        })
    }

    fn child(&self, name: &str) -> Result<Self, EngineError> {
        let _reach = sharing::local();
        let dir = source::folder(&self.dir, Path::new(name), name)?;
        Self::pinned(dir, self.path.join(name))
    }

    pub fn check_free(&self, name: &str) -> Result<(), EngineError> {
        validate_leaf(name)?;
        match self.dir.symlink_metadata(name) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(io_error(e, name)),
            Ok(_) => Err(collision(name)),
        }
    }

    pub fn mkdir(&self, name: &str) -> Result<Self, EngineError> {
        self.check_free(name)?;
        system::writable(&self.dir, true).map_err(access_error)?;
        system::directory(&self.dir, name).map_err(|e| creation(e, name))?;
        self.child(name)
    }
}

/// Consecutive files share the directory sync and the result of the first
/// no-replace rename. Each create still checks access and the actual name.
#[derive(Default)]
pub struct Staging {
    checked: Option<Entry>,
    pending: Option<(Destination, usize)>,
}

// Keep complete Unicode scalar values. The system limit is in UTF-16 units
// on Windows and APFS, and bytes on Linux.
fn part_name(name: &str, suffix: &str) -> String {
    let mut end = name.len();
    let mut left = 255 - suffix.len();
    for (index, ch) in name.char_indices() {
        #[cfg(any(windows, target_os = "macos"))]
        let width = ch.len_utf16();
        #[cfg(all(unix, not(target_os = "macos")))]
        let width = ch.len_utf8();
        if width > left {
            end = index;
            break;
        }
        left -= width;
    }
    format!("{}{suffix}", &name[..end])
}

fn candidates(name: &str) -> impl Iterator<Item = String> + '_ {
    (0..64)
        .map(move |attempt| match attempt {
            0 => part_name(name, ".part"),
            1..=9 => part_name(name, &format!(".{}.part", attempt + 1)),
            _ => part_name(name, &format!(".{}.part", super::token())),
        })
        .filter(|part| !part.eq_ignore_ascii_case(name))
}

fn occupied(dir: &Dir, name: &str, error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::AlreadyExists
        || (error.kind() == io::ErrorKind::PermissionDenied && dir.symlink_metadata(name).is_ok())
}

fn no_name() -> EngineError {
    EngineError::failed("Cannot find a free name for the incomplete file.")
}

type Rename = fn(&Dir, &str, &File, &str, bool) -> io::Result<()>;

impl Staging {
    pub fn begin(
        &mut self,
        target: &Destination,
        name: &str,
        size: u64,
        execute: u16,
    ) -> Result<StagedFile, EngineError> {
        self.begin_with(target, name, size, execute, system::move_file)
    }

    fn begin_with(
        &mut self,
        target: &Destination,
        name: &str,
        size: u64,
        execute: u16,
        move_empty: Rename,
    ) -> Result<StagedFile, EngineError> {
        validate_leaf(name)?;
        if execute & !0o111 != 0 {
            return Err(EngineError::invalid(
                "Only Unix execute bits can be transferred.",
            ));
        }
        target.current()?;
        system::writable(&target.dir, false).map_err(access_error)?;
        let original = target.copy_handle()?;
        let first = self.checked != Some(target.id);
        // Move the first empty file to its .part name before taking data.
        // Subsequent files in this folder can use exclusive creation alone.
        let mut names = candidates(name);
        for _ in 0..64 {
            let initial = if first {
                part_name(name, &format!(".{}.part", super::token()))
            } else {
                names.next().ok_or_else(no_name)?
            };
            let file = match system::create(&target.dir, &initial) {
                Ok(file) => file,
                Err(e) if occupied(&target.dir, &initial, &e) => continue,
                Err(e) => return Err(access_error(e)),
            };
            let id = crate::files::file_entry(&file).map_err(|_| leftover(&initial))?;
            let mut stage = StagedFile {
                name: initial,
                id,
                target: Arc::new(original),
                cleanup_on_drop: true,
                file: Some(file),
                size,
                written: 0,
                execute,
                state: State::Writing,
            };
            if first {
                if let Err(error) = stage.choose_name(name, move_empty) {
                    return Err(stage.failure(error));
                }
                self.checked = Some(target.id);
            }
            if let Err(error) = stage.check() {
                return Err(stage.failure(error));
            }
            return Ok(stage);
        }
        Err(no_name())
    }

    /// File contents have already been synced. Group directory flushes to
    /// avoid a directory sync for every small file in a batch.
    pub fn published(&mut self, target: &Destination) {
        if self
            .pending
            .as_ref()
            .is_some_and(|(dir, _)| dir.id != target.id)
        {
            self.flush();
        }
        if self.pending.is_none() {
            self.pending = target.copy_handle().ok().map(|dir| (dir, 0));
        }
        if let Some((_, count)) = &mut self.pending {
            *count += 1;
            if *count >= 32 {
                self.flush();
            }
        }
    }

    fn flush(&mut self) {
        if let Some((dir, _)) = self.pending.take() {
            let _ = system::sync(&dir.dir);
        }
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        self.flush();
    }
}

fn matches_file(dir: &Dir, name: &str, id: Entry) -> bool {
    dir.symlink_metadata(name)
        .is_ok_and(|meta| meta.is_file() && !link(&meta) && Entry::of(&meta) == id)
}

fn leftover(name: &str) -> EngineError {
    EngineError::denied(format!(
        "Could not remove {name}. Check the destination folder."
    ))
}

/// A missing name needs no action. Leave replacements for the user.
fn discard(dir: &Dir, name: &str, id: Entry) -> Result<(), EngineError> {
    match dir.symlink_metadata(name) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Ok(meta) if meta.is_file() && !link(&meta) && Entry::of(&meta) == id => {}
        _ => return Err(leftover(name)),
    }
    match dir.remove_file(name) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(leftover(name)),
    }
}

#[must_use = "discard an unpublished download on error or cancellation"]
pub struct DownloadPart {
    target: Arc<Destination>,
    name: String,
    id: Entry,
}

impl DownloadPart {
    pub fn discard(self) -> Result<(), PathBuf> {
        discard(&self.target.dir, &self.name, self.id).map_err(|_| self.target.path.join(self.name))
    }
}

#[derive(PartialEq)]
enum State {
    Writing,
    Sealed,
    Failed,
    Finished,
}

/// A failed write invalidates this file. A sealed stage can only be
/// published in its original parent or discarded.
pub struct StagedFile {
    name: String,
    id: Entry,
    target: Arc<Destination>,
    cleanup_on_drop: bool,
    file: Option<File>,
    size: u64,
    written: u64,
    execute: u16,
    state: State,
}

impl StagedFile {
    fn check(&self) -> Result<(), EngineError> {
        self.target.current()?;
        if !matches_file(&self.target.dir, &self.name, self.id) {
            return Err(changed());
        }
        Ok(())
    }

    fn choose_name(&mut self, name: &str, move_empty: Rename) -> Result<(), EngineError> {
        let dir = &self.target.dir;
        let file = self.file.as_ref().ok_or_else(changed)?;
        for candidate in candidates(name) {
            self.check()?;
            match move_empty(dir, &self.name, file, &candidate, false) {
                Ok(()) => {
                    self.name = candidate;
                    return Ok(());
                }
                Err(e) if unsupported_rename(&e) => {
                    return Err(EngineError::failed(
                        "This volume cannot rename a file safely without replacement. Choose another folder.",
                    ));
                }
                Err(e) if occupied(dir, &candidate, &e) => continue,
                Err(e) => return Err(io_error(e, &candidate)),
            }
        }
        Err(no_name())
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    fn path(&self) -> PathBuf {
        self.target.path.join(&self.name)
    }

    pub fn discard(&mut self) -> Result<(), EngineError> {
        if self.state == State::Finished {
            return Ok(());
        }
        self.state = State::Finished;
        discard(&self.target.dir, &self.name, self.id)
    }

    pub(super) fn failure(&mut self, error: EngineError) -> EngineError {
        match self.discard() {
            Ok(()) => error,
            Err(left) => EngineError::new(left.code, format!("{} {}", left.message, error.message)),
        }
    }

    /// The async caller owns cleanup while a system service can still
    /// have the file on a blocking worker.
    pub fn prepare_download(&mut self) -> Result<DownloadPart, EngineError> {
        if self.state != State::Writing || self.written != 0 || !self.cleanup_on_drop {
            return Err(changed());
        }
        #[cfg(windows)]
        {
            if let Err(error) = self.check() {
                return Err(self.failure(error));
            }
            if system::mark_download(&self.target.dir, &self.name, self.id).is_err() {
                return Err(self.failure(EngineError::failed(
                    "Cannot mark the download with the Windows Internet zone.",
                )));
            }
        }
        self.cleanup_on_drop = false;
        Ok(DownloadPart {
            target: self.target.clone(),
            name: self.name.clone(),
            id: self.id,
        })
    }

    pub fn offset(&self) -> u64 {
        self.written
    }

    pub(super) fn check_parent(&self, target: &Destination) -> Result<(), EngineError> {
        if self.target.id == target.id {
            Ok(())
        } else {
            Err(changed())
        }
    }

    pub fn write(&mut self, offset: u64, bytes: &[u8]) -> Result<(), EngineError> {
        if self.state != State::Writing {
            return Err(changed());
        }
        // Keep the handle pinned on failure. A replacement must not
        // acquire this file's identity before the discard check.
        self.state = State::Failed;
        if offset != self.written
            || bytes.is_empty()
            || bytes.len() > vvorkflow_protocol::MAX_RANGE as usize
            || bytes.len() as u64 > self.size - self.written
        {
            return Err(EngineError::invalid(
                "The transfer part has the wrong offset or length.",
            ));
        }
        self.check()?;
        self.file
            .as_mut()
            .ok_or_else(changed)?
            .write_all(bytes)
            .map_err(|e| io_error(e, "the temporary file"))?;
        self.written += bytes.len() as u64;
        self.state = State::Writing;
        Ok(())
    }

    pub fn seal(&mut self) -> Result<(), EngineError> {
        match self.state {
            State::Sealed => return self.check(),
            State::Writing => self.state = State::Failed,
            _ => return Err(changed()),
        }
        // Size and sync use only the open handle. The mark and rename
        // each check the directory and filename before using them.
        let file = self.file.as_ref().ok_or_else(changed)?;
        if self.written != self.size || file.metadata().map_err(|_| changed())?.len() != self.size {
            return Err(EngineError::invalid("The transfer is incomplete."));
        }
        file.sync_all()
            .map_err(|e| io_error(e, "the temporary file"))?;
        self.state = State::Sealed;
        Ok(())
    }

    /// Apply a system mark to an already sealed file. Refuse replacement
    /// by the system service or another process. An error disables publish.
    pub fn mark(
        &mut self,
        apply: impl FnOnce(&Path) -> Result<(), EngineError>,
    ) -> Result<(), EngineError> {
        if self.state != State::Sealed {
            return Err(changed());
        }
        self.state = State::Failed;
        self.check()?;
        #[cfg(windows)]
        drop(self.file.take());
        apply(&self.path())?;
        self.check()?;
        #[cfg(windows)]
        {
            let file = system::reopen(&self.target.dir, &self.name).map_err(|_| changed())?;
            if crate::files::file_entry(&file).map_err(|_| changed())? != self.id {
                return Err(changed());
            }
            self.file = Some(file);
        }
        self.state = State::Sealed;
        Ok(())
    }

    pub fn publish(&mut self, target: &Destination, name: &str) -> Result<(), EngineError> {
        self.finish(target, name, None)
    }

    /// Only the desktop Save selection supplies a replacement permit.
    pub fn replace(
        &mut self,
        target: &Destination,
        name: &str,
        saved: &Replacement,
    ) -> Result<(), EngineError> {
        self.finish(target, name, Some(saved))
    }

    fn finish(
        &mut self,
        target: &Destination,
        name: &str,
        saved: Option<&Replacement>,
    ) -> Result<(), EngineError> {
        self.check_parent(target)?;
        if self.state != State::Sealed {
            return Err(changed());
        }
        self.check()?;
        let file = self.file.as_ref().ok_or_else(changed)?;
        if file.metadata().map_err(|_| changed())?.len() != self.size {
            return Err(changed());
        }
        match saved {
            Some(saved) => saved.check(target, name)?,
            None => target.check_free(name)?,
        }
        system::permissions(file, self.execute).map_err(|e| io_error(e, "the file permissions"))?;
        system::move_file(&target.dir, &self.name, file, name, saved.is_some()).or_else(
            |error| {
                if self.execute != 0 {
                    system::permissions(file, 0)
                        .map_err(|e| io_error(e, "the file permissions"))?;
                }
                Err(if saved.is_some() && unsupported_rename(&error) {
                    EngineError::conflict("This volume cannot safely replace the selected file.")
                } else if saved.is_some() && error.kind() == io::ErrorKind::PermissionDenied {
                    EngineError::denied(
                        "Cannot replace the selected file. Save with a different name.",
                    )
                } else {
                    creation(error, name)
                })
            },
        )?;
        self.state = State::Finished;
        Ok(())
    }
}

impl Drop for StagedFile {
    fn drop(&mut self) {
        if self.cleanup_on_drop {
            let _ = self.discard();
        }
    }
}

#[cfg(test)]
mod tests;
