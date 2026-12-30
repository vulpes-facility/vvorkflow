//! Native selections. The page never supplies a path on this computer.
//! Siblings share a pinned parent. Only a current file has a read handle.

use super::{Destination, Entry, changed, names, source, validate_leaf};
use crate::{files, io_error, sharing};
use cap_std::fs::Metadata;
use std::path::Path;
use std::sync::Arc;
use vvorkflow_protocol::EngineError;

fn allowed(path: &Path) -> Result<(), EngineError> {
    if path.iter().any(names::is_git) || names::in_stage(path) {
        return Err(EngineError::denied(
            "Git data and temporary copies are protected.",
        ));
    }
    if path.iter().any(names::is_private) {
        let root = crate::projects_root_from_env()?;
        let root = root.canonicalize().unwrap_or(root);
        if crate::starts_with_any_case(path, &root.join(names::PRIVATE)) {
            return Err(EngineError::denied(
                "The private engine folder is protected.",
            ));
        }
    }
    Ok(())
}

impl Destination {
    /// Resolve the folder chosen by a native picker, or the parent of
    /// a chosen entry. A link above the selection can point to another
    /// volume. Never resolve a source or Save leaf or any descendant.
    pub fn selected(path: &Path) -> Result<Self, EngineError> {
        if !path.is_absolute() {
            return Err(changed());
        }
        allowed(path)?;
        let real = path
            .canonicalize()
            .map_err(|e| io_error(e, "the selected folder"))?;
        allowed(&real)?;
        Self::open(&real)
    }

    pub fn check_download(&self, name: &str) -> Result<(), EngineError> {
        validate_leaf(name)?;
        allowed(&self.path.join(name))?;
        self.check_free(name)
    }

    /// Windows stores the origin in a named stream. Reject volumes that
    /// lack this capability before asking the engine for any file bytes.
    pub fn check_download_volume(&self) -> Result<(), EngineError> {
        self.current()?;
        #[cfg(windows)]
        if !super::system::supports_zone(&self.dir).map_err(|_| {
            EngineError::failed("Cannot check if this drive can store the Windows Internet zone. Choose another drive.")
        })? {
            return Err(EngineError::failed("This drive cannot store the Windows Internet zone. Choose a drive that supports named streams, such as NTFS."));
        }
        Ok(())
    }

    pub(super) fn current(&self) -> Result<(), EngineError> {
        if !crate::same_folder(&self.dir, &self.path) {
            return Err(changed());
        }
        Ok(())
    }
}

#[derive(Clone)]
pub struct LocalEntry {
    parent: Arc<Destination>,
    name: String,
    id: Entry,
    size: Option<u64>,
}

pub struct SkippedEntry {
    pub name: String,
    pub reason: String,
}

pub type LocalItem = Result<LocalEntry, SkippedEntry>;

impl LocalEntry {
    /// Each distinct parent in a picker or drop is resolved and pinned
    /// once. Siblings share a handle while they wait for the transfer.
    pub fn pick_many<'a>(paths: impl IntoIterator<Item = &'a Path>) -> Vec<LocalItem> {
        let mut parents = std::collections::HashMap::new();
        paths
            .into_iter()
            .map(|path| {
                let leaf = path.file_name().unwrap_or_default();
                let mut select = || {
                    let container = path.parent().ok_or_else(changed)?;
                    let parent = parents
                        .entry(container)
                        .or_insert_with(|| Destination::selected(container).map(Arc::new))
                        .clone()?;
                    Self::inspect(parent, leaf)
                };
                select().map_err(|e| SkippedEntry {
                    name: leaf.to_string_lossy().into_owned(),
                    reason: e.message,
                })
            })
            .collect()
    }

    #[cfg(test)]
    fn pick(path: &Path) -> LocalItem {
        Self::pick_many([path]).pop().unwrap()
    }

    fn inspect(parent: Arc<Destination>, leaf: &std::ffi::OsStr) -> Result<Self, EngineError> {
        let name = leaf
            .to_str()
            .ok_or_else(|| EngineError::invalid("The name is not UTF-8."))?;
        allowed(&parent.path.join(leaf))?;
        validate_leaf(name)?;
        let meta = parent
            .dir
            .symlink_metadata(leaf)
            .map_err(|e| io_error(e, name))?;
        if source::link(&parent.dir, leaf, &meta) {
            return Err(EngineError::denied("The entry is a link."));
        }
        if !meta.is_file() && !meta.is_dir() {
            return Err(EngineError::invalid("The entry is a special file."));
        }
        Ok(Self {
            parent,
            name: name.to_owned(),
            id: Entry::of(&meta),
            size: meta.is_file().then(|| meta.len()),
        })
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    /// A folder has no file length. An empty file has length zero.
    pub fn size(&self) -> Option<u64> {
        self.size
    }

    fn current(&self) -> Result<Metadata, EngineError> {
        self.parent.current()?;
        let meta = self
            .parent
            .dir
            .symlink_metadata(&self.name)
            .map_err(|e| io_error(e, &self.name))?;
        if source::link(&self.parent.dir, self.name.as_ref(), &meta)
            || Entry::of(&meta) != self.id
            || self.size != meta.is_file().then(|| meta.len())
        {
            return Err(EngineError::conflict(
                "The source changed during the transfer.",
            ));
        }
        Ok(meta)
    }

    /// Enumerate just one directory. The caller counts skipped names and
    /// limits depth before opening a subdirectory.
    pub fn children(
        &self,
        remaining: usize,
        active: impl Fn() -> bool,
    ) -> Result<Vec<LocalItem>, EngineError> {
        let _reach = sharing::local();
        self.current()?;
        let parent = Arc::new(self.parent.child(&self.name)?);
        if parent.id != self.id {
            return Err(changed());
        }
        let mut result = Vec::new();
        let fail = |e| io_error(e, &self.name);
        for entry in parent.dir.entries().map_err(fail)? {
            if !active() {
                return Err(EngineError::unavailable("The transfer stopped."));
            }
            if result.len() >= remaining {
                return Err(EngineError::too_large(
                    "The transfer exceeds 100,000 entries.",
                ));
            }
            let name = entry.map_err(fail)?.file_name();
            result.push(
                Self::inspect(Arc::clone(&parent), &name).map_err(|error| SkippedEntry {
                    name: name.to_string_lossy().into_owned(),
                    reason: error.message,
                }),
            );
        }
        self.current()?;
        Ok(result)
    }

    pub fn open(&self) -> Result<LocalRead, EngineError> {
        let _reach = sharing::local();
        let meta = self.current()?;
        let source = source::Source::open(&self.parent.dir, Path::new(&self.name), &self.name)?;
        if !source.matches(&meta) || Some(source.size()) != self.size {
            return Err(changed());
        }
        #[cfg(unix)]
        let execute = {
            use cap_std::fs::MetadataExt;
            (meta.mode() & 0o111) as u16
        };
        #[cfg(windows)]
        let execute = 0;
        Ok(LocalRead {
            entry: self.clone(),
            source,
            execute,
        })
    }
}

pub struct LocalRead {
    entry: LocalEntry,
    source: source::Source,
    execute: u16,
}

impl LocalRead {
    pub fn execute(&self) -> u16 {
        self.execute
    }

    pub fn part(&mut self, length: u32, active: impl Fn() -> bool) -> Result<Vec<u8>, EngineError> {
        let _reach = sharing::local();
        self.entry.current()?;
        let bytes = self.source.part(length, &self.entry.name, &active)?;
        if !self.source.matches(&self.entry.current()?) {
            return Err(changed());
        }
        Ok(bytes)
    }
}

/// An existing regular file that a native Save dialog approved. The open
/// handle prevents reuse of its identity while the file is in flight.
pub struct Replacement {
    parent: Entry,
    name: String,
    file: cap_std::fs::File,
    revision: String,
}

impl Destination {
    pub fn confirmed_save(&self, name: &str) -> Result<Option<Replacement>, EngineError> {
        use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
        validate_leaf(name)?;
        allowed(&self.path.join(name))?;
        self.current()?;
        let meta = match self.dir.symlink_metadata(name) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(io_error(e, name)),
            Ok(meta) => meta,
        };
        if !meta.is_file() || source::link(&self.dir, name.as_ref(), &meta) {
            return Err(EngineError::denied("Save can replace only a regular file."));
        }
        let mut options = files::options(false);
        options.follow(FollowSymlinks::No);
        let file = self
            .dir
            .open_with(name, &options)
            .map_err(|e| io_error(e, name))?;
        if files::file_entry(&file).map_err(|_| changed())? != Entry::of(&meta) {
            return Err(changed());
        }
        let revision = files::revision(&file).map_err(|_| changed())?.0;
        Ok(Some(Replacement {
            parent: self.id,
            name: name.to_owned(),
            file,
            revision,
        }))
    }
}

impl Replacement {
    pub(super) fn check(&self, target: &Destination, name: &str) -> Result<(), EngineError> {
        if self.parent != target.id || self.name != name {
            return Err(changed());
        }
        let meta = target
            .dir
            .symlink_metadata(name)
            .map_err(|_| super::collision(name))?;
        if !meta.is_file()
            || source::link(&target.dir, name.as_ref(), &meta)
            || files::file_entry(&self.file).map_err(|_| changed())? != Entry::of(&meta)
            || files::revision(&self.file).map_err(|_| changed())?.0 != self.revision
        {
            return Err(EngineError::conflict("The file selected in Save changed."));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transfer::Staging;
    use std::fs;
    use vvorkflow_protocol::ErrorCode;

    #[cfg(unix)]
    #[test]
    fn a_native_selection_resolves_only_the_picked_directory_once() {
        use std::os::unix::fs::symlink;

        let base = tempfile::tempdir().unwrap();
        let root = base.path().canonicalize().unwrap();
        let real = root.join("real");
        let other = root.join("other");
        let home = root.join("home");
        for dir in [&real, &other] {
            fs::create_dir_all(dir.join("code")).unwrap();
            fs::create_dir(dir.join(".git")).unwrap();
            fs::write(dir.join(".git/config"), b"protected").unwrap();
        }
        fs::write(real.join("code/file"), b"picked").unwrap();
        fs::write(other.join("code/file"), b"wrong").unwrap();
        symlink(&real, &home).unwrap();
        symlink(real.join(".git"), root.join("hidden")).unwrap();
        symlink("file", real.join("code/link")).unwrap();

        let chosen = home.join("code");
        let destination = Destination::selected(&chosen).unwrap();
        let file = LocalEntry::pick(&chosen.join("file"))
            .map_err(|e| e.reason)
            .unwrap();
        let folder = LocalEntry::pick(&chosen).map_err(|e| e.reason).unwrap();
        let siblings = LocalEntry::pick_many([chosen.as_path(), chosen.as_path()]);
        assert!(matches!(&siblings[..], [Ok(a), Ok(b)] if Arc::ptr_eq(&a.parent, &b.parent)));
        assert_eq!(Destination::selected(&home).unwrap().path, real);
        assert!(Destination::open(&chosen).is_err());
        assert!(Destination::selected(&root.join("hidden")).is_err());
        assert!(LocalEntry::pick(&root.join("hidden/config")).is_err());
        assert!(LocalEntry::pick(&home).is_err());
        assert!(LocalEntry::pick(&chosen.join("link")).is_err());
        assert!(destination.confirmed_save("link").is_err());
        fs::remove_file(&home).unwrap();
        symlink(&other, &home).unwrap();

        let children = folder.children(10, || true).unwrap();
        assert_eq!(children.iter().filter(|item| item.is_ok()).count(), 1);
        assert!(
            children
                .iter()
                .any(|item| matches!(item, Err(skip) if skip.name == "link"))
        );
        assert_eq!(file.open().unwrap().part(6, || true).unwrap(), b"picked");
        let mut stage = Staging::default();
        let mut out = stage.begin(&destination, "new", 3, 0).unwrap();
        out.write(0, b"new").unwrap();
        out.seal().unwrap();
        out.publish(&destination, "new").unwrap();
        assert_eq!(fs::read(real.join("code/new")).unwrap(), b"new");
        assert!(!other.join("code/new").exists());
    }

    #[test]
    fn native_entries_skip_git_and_links_and_stop_on_a_change() {
        let base = tempfile::tempdir().unwrap();
        let path = base.path().canonicalize().unwrap();
        let dir = path.join("그림");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("파일.png"), b"abc").unwrap();
        fs::create_dir(dir.join(".git")).unwrap();
        fs::write(dir.join(".git/config"), b"private").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("파일.png", dir.join("link")).unwrap();
        assert!(LocalEntry::pick(&dir.join(".git/config")).is_err());
        let folder = LocalEntry::pick(&dir).ok().unwrap();
        assert!(folder.children(1, || true).is_err());
        assert!(folder.children(10, || false).is_err());
        let children = folder.children(10, || true).unwrap();
        assert_eq!(children.iter().filter(|item| item.is_ok()).count(), 1);
        let input = children.into_iter().find_map(Result::ok).unwrap();
        assert_eq!(input.name(), "파일.png");
        let mut file = input.open().unwrap();
        assert_eq!(file.part(1, || true).unwrap(), b"a");
        fs::rename(dir.join("파일.png"), dir.join("old")).unwrap();
        fs::write(dir.join("파일.png"), b"xyz").unwrap();
        assert!(file.part(2, || true).is_err());
        assert!(input.open().is_err());
    }

    #[test]
    fn only_the_unchanged_file_approved_by_save_can_be_replaced() {
        use std::io::Read;

        let base = tempfile::tempdir().unwrap();
        let path = base.path().canonicalize().unwrap();
        let dir = Destination::selected(&path).unwrap();
        let mut stage = Staging::default();
        let name = "existing";
        let original = path.join(name);
        assert!(dir.confirmed_save(name).unwrap().is_none());
        fs::write(&original, b"before").unwrap();
        let saved = dir.confirmed_save(name).unwrap().unwrap();
        let mut file = stage
            .begin(&dir, original.file_name().unwrap().to_str().unwrap(), 3, 0)
            .unwrap();
        file.write(0, b"new").unwrap();
        file.seal().unwrap();
        assert!(file.replace(&dir, "other", &saved).is_err());
        assert_eq!(fs::read(&original).unwrap(), b"before");
        fs::rename(&original, path.join("prior")).unwrap();
        fs::write(&original, b"mine").unwrap();
        assert_eq!(
            file.replace(&dir, name, &saved).unwrap_err().code,
            ErrorCode::Conflict
        );
        assert_eq!(fs::read(&original).unwrap(), b"mine");
        let again = dir.confirmed_save(name).unwrap().unwrap();
        file.replace(&dir, name, &again).unwrap();
        // The checked handle must still refer to the previous file.
        let mut old = Vec::new();
        (&again.file).read_to_end(&mut old).unwrap();
        assert_eq!(old, b"mine");
        assert_eq!(fs::read(&original).unwrap(), b"new");
        assert_eq!(fs::read(path.join("prior")).unwrap(), b"before");
        fs::create_dir(path.join("folder")).unwrap();
        assert!(dir.confirmed_save("folder").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(name, path.join("link")).unwrap();
            assert!(dir.confirmed_save("link").is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn save_does_not_override_the_windows_read_only_attribute() {
        let base = tempfile::tempdir().unwrap();
        let path = base.path().canonicalize().unwrap();
        let dir = Destination::selected(&path).unwrap();
        let original = path.join("read-only");
        fs::write(&original, b"keep").unwrap();
        let writable = fs::metadata(&original).unwrap().permissions();
        let mut readonly = writable.clone();
        readonly.set_readonly(true);
        fs::set_permissions(&original, readonly).unwrap();
        let saved = dir.confirmed_save("read-only").unwrap().unwrap();
        let mut stage = Staging::default();
        let mut file = stage
            .begin(&dir, original.file_name().unwrap().to_str().unwrap(), 3, 0)
            .unwrap();
        file.write(0, b"new").unwrap();
        file.seal().unwrap();
        let result = file.replace(&dir, "read-only", &saved);
        fs::set_permissions(&original, writable).unwrap();
        assert!(result.is_err());
        assert_eq!(fs::read(&original).unwrap(), b"keep");
        file.publish(&dir, "elsewhere").unwrap();
        assert_eq!(fs::read(path.join("elsewhere")).unwrap(), b"new");
    }
}
