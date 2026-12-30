//! One locked record per private stage directory. No per-file journal
//! writes. The name of a part contains the identity of the new empty file
//! before it receives data. Cleanup checks the parent, folder and part.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, OpenOptions};
use serde::{Deserialize, Serialize};

use super::{Destination, Entry, changed, link, matches_file, names, remove_file, system};
use crate::io_error;
use vvorkflow_protocol::EngineError;

const LIMIT: u64 = 512 * 1024;
const EXT: &str = ".lease";

#[derive(Serialize, Deserialize)]
struct Record {
    parent: PathBuf,
    parent_id: Entry,
    entry: Registered,
}

#[derive(Serialize, Deserialize)]
enum Registered {
    Folder(Entry),
    EmptyProbe(String),
}

struct Lock {
    home: Destination,
    file: std::fs::File,
    name: String,
    id: Entry,
}

impl Drop for Lock {
    fn drop(&mut self) {
        // A child between fork and exec shares this lock. Closing our
        // descriptor alone can keep the next recovery from taking it.
        let _ = self.file.unlock();
    }
}

impl Lock {
    fn take(home: &Destination, name: String, create: bool) -> Result<Self, EngineError> {
        let fail = |e| io_error(e, "the transfer record");
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(true)
            .create_new(create)
            .follow(FollowSymlinks::No);
        #[cfg(unix)]
        {
            use cap_std::fs::OpenOptionsExt;
            options
                .mode(0o600)
                .custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32);
        }
        let home = home.copy_handle()?;
        let file = home.dir.open_with(&name, &options).map_err(fail)?;
        let id = crate::files::file_entry(&file).map_err(fail)?;
        let file = file.into_std();
        file.try_lock()
            .map_err(|_| EngineError::failed("The transfer record is in use."))?;
        let record = Self {
            home,
            file,
            name,
            id,
        };
        if !matches_file(&record.home.dir, &record.name, record.id) {
            return Err(changed());
        }
        Ok(record)
    }

    fn save(&mut self, record: &Record) -> Result<(), EngineError> {
        let fail = |e| io_error(e, "the transfer record");
        let bytes = serde_json::to_vec(record).map_err(|_| changed())?;
        if bytes.len() as u64 > LIMIT {
            return Err(changed());
        }
        self.file.write_all(&bytes).map_err(fail)?;
        self.file.sync_all().map_err(fail)?;
        system::sync(&self.home.dir).map_err(fail)
    }

    fn remove(&self) {
        remove_file(&self.home.dir, &self.name, self.id);
    }
}

/// Record the exact random leaf and the identity of its parent before the
/// empty probe can appear. No data is ever written to the probe.
pub(super) fn access(
    home: &Destination,
    target: &Destination,
) -> Result<system::Access, EngineError> {
    let fail = |e| io_error(e, "the destination permissions");
    if !system::needs_probe(&target.dir).map_err(fail)? {
        return system::access(&target.dir, None).map_err(fail);
    }
    let name = names::copy_name();
    let mut record = Lock::take(home, format!("{name}{EXT}"), true)?;
    if let Err(error) = record.save(&Record {
        parent: target.path.clone(),
        parent_id: target.id,
        entry: Registered::EmptyProbe(name.clone()),
    }) {
        record.remove();
        return Err(error);
    }
    let file = match system::probe(&target.dir, &name) {
        Ok(file) => file,
        Err(e) => {
            record.remove();
            return Err(super::access_error(e));
        }
    };
    let id = crate::files::file_entry(&file).map_err(fail)?;
    let access = system::access(&target.dir, Some(&file)).map_err(fail);
    drop(file);
    if !remove_empty(&target.dir, &name, Some(id)) {
        return Err(changed());
    }
    record.remove();
    access
}

fn remove_empty(parent: &Dir, name: &str, id: Option<Entry>) -> bool {
    parent.symlink_metadata(name).is_ok_and(|meta| {
        meta.is_file()
            && !link(&meta)
            && meta.len() == 0
            && id.is_none_or(|expected| Entry::of(&meta) == expected)
    }) && parent.remove_file(name).is_ok()
}

pub(super) struct Lease {
    parent: Destination,
    name: String,
    folder: Option<Destination>,
    record: Lock,
}

pub(super) fn part(id: Entry) -> String {
    format!("part-{}", id.key())
}

fn same_dir(dir: &Dir, name: &str, id: Entry) -> bool {
    dir.symlink_metadata(name)
        .is_ok_and(|meta| meta.is_dir() && !link(&meta) && Entry::of(&meta) == id)
}

impl Lease {
    pub(super) fn new(home: &Destination, parent: &Destination) -> Result<Self, EngineError> {
        let parent = parent.copy_handle()?;
        let name = names::copy_name();
        let record = Lock::take(home, format!("{name}{EXT}"), true)?;
        if let Err(error) = system::directory(&parent.dir, &name, true) {
            record.remove();
            return Err(io_error(error, "the temporary folder"));
        }
        let folder = parent.private(&name, false)?;
        let saved = Record {
            parent: parent.path.clone(),
            parent_id: parent.id,
            entry: Registered::Folder(folder.id),
        };
        let mut lease = Self {
            parent,
            name,
            folder: Some(folder),
            record,
        };
        system::prepare(lease.dir()).map_err(|e| io_error(e, "the temporary folder"))?;
        system::sync(&lease.parent.dir).map_err(|e| io_error(e, "the temporary folder"))?;
        lease.record.save(&saved)?;
        Ok(lease)
    }

    pub(super) fn parent(&self) -> Entry {
        self.parent.id
    }

    fn folder(&self) -> &Destination {
        self.folder.as_ref().expect("a live stage has its folder")
    }

    pub(super) fn dir(&self) -> &Dir {
        &self.folder().dir
    }

    // Only one begin operation can run at a time. Use the recorded random
    // name inside its own verified folder until the file has an identity.
    pub(super) fn empty_name(&self) -> &str {
        &self.name
    }

    pub(super) fn path(&self) -> &Path {
        &self.folder().path
    }

    pub(super) fn check(&self) -> Result<(), EngineError> {
        if !same_dir(&self.parent.dir, &self.name, self.folder().id) {
            return Err(changed());
        }
        Ok(())
    }

    /// A handle can prevent deletion on Windows. Close it after the
    /// identity check and before removing the empty directory.
    fn finish(&mut self) {
        let Some(folder) = self.folder.take() else {
            return;
        };
        let id = folder.id;
        drop(folder);
        if same_dir(&self.parent.dir, &self.name, id)
            && self.parent.dir.remove_dir(&self.name).is_ok()
        {
            self.record.remove();
        }
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.finish();
    }
}

pub(super) fn recover(home: &Destination) {
    let Ok(entries) = home.dir.entries() else {
        return;
    };
    for item in entries.flatten() {
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        let Some(stage) = name.strip_suffix(EXT) else {
            continue;
        };
        if !names::is_copy_stage(stage.as_ref())
            || !item.file_type().is_ok_and(|kind| kind.is_file())
        {
            continue;
        }
        let Ok(mut record) = Lock::take(home, name.clone(), false) else {
            continue;
        };
        let mut bytes = Vec::new();
        if Read::by_ref(&mut record.file)
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .is_err()
            || bytes.len() as u64 > LIMIT
        {
            continue;
        }
        let Ok(saved) = serde_json::from_slice::<Record>(&bytes) else {
            continue;
        };
        let Ok(parent) = Destination::open(&saved.parent) else {
            continue;
        };
        if parent.id != saved.parent_id {
            continue;
        }
        if parent
            .dir
            .symlink_metadata(stage)
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        {
            record.remove();
            continue;
        }
        let folder_id = match saved.entry {
            Registered::EmptyProbe(name) => {
                if name == stage && remove_empty(&parent.dir, stage, None) {
                    record.remove();
                }
                continue;
            }
            Registered::Folder(id) => id,
        };
        if !same_dir(&parent.dir, stage, folder_id) {
            continue;
        }
        let Ok(folder) = parent.private(stage, false) else {
            continue;
        };
        if folder.id != folder_id {
            continue;
        }
        // Never recurse, and never remove an entry on the strength of a
        // prefix. Leave inaccessible or replaced entries for a later start.
        if let Ok(parts) = folder.dir.entries() {
            for item in parts.flatten() {
                let Ok(name) = item.file_name().into_string() else {
                    continue;
                };
                let Ok(meta) = folder.dir.symlink_metadata(&name) else {
                    continue;
                };
                let id = Entry::of(&meta);
                if name == stage {
                    remove_empty(&folder.dir, &name, Some(id));
                    continue;
                }
                if meta.is_file() && !link(&meta) && name == part(id) {
                    remove_file(&folder.dir, &name, id);
                }
            }
        }
        drop(Lease {
            parent,
            name: stage.into(),
            folder: Some(folder),
            record,
        });
    }
}

#[cfg(test)]
mod tests;
