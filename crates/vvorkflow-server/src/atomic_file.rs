//! The one way of the engine process and the app core to put a file in its
//! place at once (`docs/conventions/engineering.md`, "Write a file at
//! once"): a new file with a unique name in the folder of the file, written
//! and synced to the disk, takes the place of the file. So a reader never
//! sees half of it, a stop leaves the old file or the new one, and two
//! writers never share a temporary file. The new file is private to the user
//! on Unix (0600), as each file that this code writes stays.

use std::io::{self, Write};
use std::path::Path;

/// A new file in the folder of its place, written and synced, that takes no
/// place yet. It goes when it drops.
pub struct Staged(tempfile::NamedTempFile);

impl Staged {
    /// Writes `bytes` to a new file with a unique name in the folder of
    /// `path`, which only the user can read on Unix, and syncs it to the
    /// disk. The folder MUST be there.
    pub fn new(path: &Path, bytes: &[u8]) -> io::Result<Staged> {
        let folder = match path.parent() {
            Some(folder) if !folder.as_os_str().is_empty() => folder,
            _ => Path::new("."),
        };
        let mut file = tempfile::NamedTempFile::new_in(folder)?;
        file.write_all(bytes)?;
        file.as_file().sync_all()?;
        Ok(Staged(file))
    }

    /// Puts the file in the place of `path`, also over a file that is there.
    pub fn replace(self, path: &Path) -> io::Result<()> {
        self.try_replace(path).map_err(|(error, _)| error)
    }

    /// Keeps the same synced file on failure for a caller that can retry.
    pub(crate) fn try_replace(self, path: &Path) -> Result<(), (io::Error, Self)> {
        self.0
            .persist(path)
            .map(drop)
            .map_err(|failed| (failed.error, Self(failed.file)))
    }

    /// Puts the file at `path` only when no entry is there; else fails with
    /// `io::ErrorKind::AlreadyExists` and leaves that entry.
    pub fn create(self, path: &Path) -> io::Result<()> {
        self.0
            .persist_noclobber(path)
            .map(drop)
            .map_err(|failed| failed.error)
    }
}

/// Writes `bytes` to `path` at once ([`Staged`]), over the file that is
/// there. The folder MUST be there.
pub fn write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    Staged::new(path, bytes)?.replace(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_write_replaces_the_file_at_once_and_leaves_no_temporary_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("settings.json");
        write(&path, b"one").unwrap();
        write(&path, b"two").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"two");
        let names: Vec<_> = std::fs::read_dir(folder.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, ["settings.json"]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn a_create_never_replaces_an_entry_and_a_dropped_file_goes() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("key");
        Staged::new(&path, b"first").unwrap().create(&path).unwrap();
        let second = Staged::new(&path, b"second").unwrap().create(&path);
        assert_eq!(second.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&path).unwrap(), b"first");
        // Two writers at once each have their own temporary file.
        let (one, two) = (
            Staged::new(&path, b"one").unwrap(),
            Staged::new(&path, b"two").unwrap(),
        );
        drop(one);
        two.replace(&path).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"two");
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
    }
}
