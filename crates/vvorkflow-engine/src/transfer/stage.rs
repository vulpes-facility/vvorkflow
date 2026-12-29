//! One staged writer for remote uploads and local downloads. Capture the
//! access of a new file once per destination. Create all parts in private.

mod local;
mod recovery;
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
use crate::{Engine, files::Entry, io_error, names, sharing};
use recovery::Lease;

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
        if source::opened_link(&dir, &meta) || !crate::same_folder(&dir, &path) {
            return Err(changed());
        }
        Ok(Self {
            dir,
            path,
            id: Entry::of(&meta),
        })
    }

    /// A path approved by the native client, or the canonical path in a
    /// recovery record. Refuse every changed component before using it.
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

    fn private(&self, name: &str, create: bool) -> Result<Self, EngineError> {
        if create
            && let Err(error) = system::directory(&self.dir, name, true)
            && error.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(creation(error, name));
        }
        let child = self.child(name)?;
        if link(&child.dir.dir_metadata().map_err(|_| changed())?) {
            return Err(changed());
        }
        Ok(child)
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
        system::directory(&self.dir, name, false).map_err(|e| creation(e, name))?;
        self.child(name)
    }
}

/// The engine keeps records below its private folder. The desktop gives
/// its own private storage root to the same writer.
pub struct Staging {
    home: Destination,
    primary: Option<Arc<Lease>>,
    fallback: Option<Arc<Lease>>,
    access: Option<(Destination, system::Access)>,
    pending: Option<(Destination, usize)>,
}

const REGISTRY: &str = "transfer-stages";

fn registry(engine: &Engine, create: bool) -> Result<Destination, EngineError> {
    let projects = Destination::pinned(
        engine
            .projects
            .dir
            .try_clone()
            .map_err(|e| io_error(e, names::PRIVATE))?,
        engine.projects.canonical.as_path().to_owned(),
    )?;
    projects
        .private(names::PRIVATE, create)?
        .private(REGISTRY, create)
}

pub(crate) fn recover(engine: &Engine) {
    if let Ok(home) = registry(engine, false) {
        // A record can name a detached volume or an unresponsive share.
        // No request or engine startup waits for it to come back.
        sharing::spawn(move || recovery::recover(&home));
    }
}

impl Staging {
    fn new(home: Destination) -> Self {
        Self {
            home,
            primary: None,
            fallback: None,
            access: None,
            pending: None,
        }
    }

    pub(super) fn engine(engine: &Engine) -> Result<Self, EngineError> {
        registry(engine, true).map(Self::new)
    }

    pub fn local(private: &Path) -> Result<Self, EngineError> {
        let home = Destination::open(private)?.private(REGISTRY, true)?;
        Ok(Self::new(home))
    }

    pub fn recover_local(private: &Path) {
        let _reach = sharing::local();
        let private = private.to_owned();
        sharing::spawn(move || {
            if let Ok(home) =
                Destination::open(&private).and_then(|dir| dir.private(REGISTRY, false))
            {
                recovery::recover(&home);
            }
        });
    }

    /// At most one warm lease per location, in addition to those held by
    /// the files in flight. A fallback belongs to its specific parent.
    fn lease(&mut self, target: &Destination, fallback: bool) -> Result<Arc<Lease>, EngineError> {
        let (slot, parent) = if fallback {
            (&mut self.fallback, target)
        } else {
            (&mut self.primary, &self.home)
        };
        if let Some(lease) = slot
            && lease.parent() == parent.id
        {
            return Ok(Arc::clone(lease));
        }
        let lease = Arc::new(Lease::new(&self.home, parent)?);
        *slot = Some(Arc::clone(&lease));
        Ok(lease)
    }

    pub fn begin(
        &mut self,
        target: &Destination,
        size: u64,
        execute: u16,
    ) -> Result<StagedFile, EngineError> {
        if execute & !0o111 != 0 {
            return Err(EngineError::invalid(
                "Only Unix execute bits can be transferred.",
            ));
        }
        // The cached access template describes a new file's mode or ACL.
        // The permission to create it can change between any two files.
        system::writable(&target.dir, false).map_err(access_error)?;
        let fallback = !self.home.id.same_volume(target.id)
            || !system::same_mount(&self.home.dir, &target.dir)
            || self
                .fallback
                .as_ref()
                .is_some_and(|lease| lease.parent() == target.id);
        self.begin_in(target, size, execute, fallback)
    }

    fn begin_in(
        &mut self,
        target: &Destination,
        size: u64,
        execute: u16,
        fallback: bool,
    ) -> Result<StagedFile, EngineError> {
        let lease = self.lease(target, fallback)?;
        if self
            .access
            .as_ref()
            .is_none_or(|(parent, _)| parent.id != target.id)
        {
            self.access = Some((target.copy_handle()?, recovery::access(&self.home, target)?));
        }
        let (_, access) = self.access.as_ref().ok_or_else(changed)?;
        // Keep the original handle open until commit or abort. A removed
        // directory must not give its identity to a replacement in that time.
        let original = target.copy_handle()?;
        let pending = lease.empty_name();
        let file = system::create(lease.dir(), pending).map_err(|e| io_error(e, "the new file"))?;
        let id = crate::files::file_entry(&file).map_err(|e| io_error(e, "the new file"))?;
        let name = recovery::part(id);
        if let Err(error) =
            system::move_file(lease.dir(), pending, &file, lease.dir(), &name, false)
        {
            drop(file);
            remove_file(lease.dir(), pending, id);
            if unsupported_rename(&error) {
                return Err(EngineError::failed(
                    "This volume cannot rename a file safely without replacement. Choose another folder.",
                ));
            }
            return Err(io_error(error, "the temporary file"));
        }
        let stage = StagedFile {
            lease,
            name,
            id,
            target: original,
            file: Some(file),
            size,
            written: 0,
            execute,
            sealed: false,
            published: false,
        };
        stage.check()?;
        let file = stage.file.as_ref().ok_or_else(changed)?;
        if let Err(error) = system::apply(file, access) {
            // An ordinary create can inherit a group that this account
            // cannot assign. Retry once there, before taking any bytes.
            #[cfg(unix)]
            if !fallback && system::needs_inheritance(&error, file, access) {
                drop(stage);
                return self.begin_in(target, size, execute, true);
            }
            #[cfg(windows)]
            if error.kind() == io::ErrorKind::PermissionDenied {
                return Err(EngineError::denied(
                    "This volume cannot keep the destination file permissions. Choose another folder.",
                ));
            }
            return Err(io_error(error, "the destination permissions"));
        }
        Ok(stage)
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

fn remove_file(dir: &Dir, name: &str, id: Entry) {
    if matches_file(dir, name, id) {
        let _ = dir.remove_file(name);
    }
}

/// A failed write invalidates this file. A sealed stage can only be
/// published in its original parent or discarded.
pub struct StagedFile {
    lease: Arc<Lease>,
    name: String,
    id: Entry,
    target: Destination,
    file: Option<File>,
    size: u64,
    written: u64,
    execute: u16,
    sealed: bool,
    published: bool,
}

impl StagedFile {
    fn check(&self) -> Result<(), EngineError> {
        self.lease.check()?;
        if !matches_file(self.lease.dir(), &self.name, self.id) {
            return Err(changed());
        }
        Ok(())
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
        let mut file = self.file.take().ok_or_else(changed)?;
        if self.sealed
            || offset != self.written
            || bytes.is_empty()
            || bytes.len() > vvorkflow_protocol::MAX_RANGE as usize
            || bytes.len() as u64 > self.size - self.written
        {
            return Err(EngineError::invalid(
                "The transfer part has the wrong offset or length.",
            ));
        }
        self.check()?;
        file.write_all(bytes)
            .map_err(|e| io_error(e, "the temporary file"))?;
        self.written += bytes.len() as u64;
        self.file = Some(file);
        Ok(())
    }

    pub fn seal(&mut self) -> Result<(), EngineError> {
        if self.sealed {
            return self.check();
        }
        let file = self.file.take().ok_or_else(changed)?;
        self.check()?;
        if self.written != self.size || file.metadata().map_err(|_| changed())?.len() != self.size {
            return Err(EngineError::invalid("The transfer is incomplete."));
        }
        system::permissions(&file, self.execute)
            .map_err(|e| io_error(e, "the file permissions"))?;
        file.sync_all()
            .map_err(|e| io_error(e, "the temporary file"))?;
        self.file = Some(file);
        self.sealed = true;
        Ok(())
    }

    /// Apply a system mark to an already sealed file. Refuse replacement
    /// by the system service or another process. An error disables publish.
    pub fn mark(
        &mut self,
        apply: impl FnOnce(&Path) -> Result<(), EngineError>,
    ) -> Result<(), EngineError> {
        if !self.sealed {
            return Err(changed());
        }
        let file = self.file.take().ok_or_else(changed)?;
        self.check()?;
        #[cfg(windows)]
        drop(file);
        if !crate::same_folder(self.lease.dir(), self.lease.path()) {
            return Err(changed());
        }
        apply(&self.lease.path().join(&self.name))?;
        self.check()?;
        #[cfg(windows)]
        let file = system::reopen(self.lease.dir(), &self.name).map_err(|_| changed())?;
        if crate::files::file_entry(&file).map_err(|_| changed())? != self.id {
            return Err(changed());
        }
        self.file = Some(file);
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
        if !self.sealed
            || self.published
            || !crate::same_folder(&self.target.dir, &self.target.path)
        {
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
        system::move_file(
            self.lease.dir(),
            &self.name,
            file,
            &target.dir,
            name,
            saved.is_some(),
        )
        .map_err(|error| {
            if saved.is_some() && unsupported_rename(&error) {
                EngineError::conflict("This volume cannot safely replace the selected file.")
            } else if saved.is_some() && error.kind() == io::ErrorKind::PermissionDenied {
                EngineError::denied("Cannot replace the selected file. Save with a different name.")
            } else {
                creation(error, name)
            }
        })?;
        self.published = true;
        Ok(())
    }
}

impl Drop for StagedFile {
    fn drop(&mut self) {
        self.file.take();
        if !self.published {
            remove_file(self.lease.dir(), &self.name, self.id);
        }
    }
}

#[cfg(test)]
mod tests;
