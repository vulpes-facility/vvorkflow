//! Only the engine chooses the directory, the session prefix and the name.
//! The file length reserves the whole upload across handovers and crashes.

use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

use tempfile::NamedTempFile;
use vvorkflow_protocol::EngineError;

const SESSION_BYTES: u64 = 64 * 1024 * 1024;
const CACHE_BYTES: u64 = 256 * 1024 * 1024;
const RANDOM: usize = 20;

pub(super) fn storage(error: io::Error) -> EngineError {
    EngineError::failed(format!(
        "Cannot store the pasted image. Check the disk space and permissions. {error}"
    ))
}

fn lock_file(path: &Path) -> io::Result<File> {
    File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
}

/// Only files with the two generated parts of our name belong to this cache.
fn owner(name: &str) -> Option<&str> {
    let (session, file) = name
        .strip_prefix("paste-")?
        .strip_suffix(".png")?
        .split_once('-')?;
    (session.len() == 32
        && session.bytes().all(|b| b.is_ascii_hexdigit())
        && file.len() == RANDOM
        && file.bytes().all(|b| b.is_ascii_alphanumeric()))
    .then_some(session)
}

fn visit(
    folder: &Path,
    mut visit: impl FnMut(&str, fs::DirEntry) -> io::Result<()>,
) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name();
        if let Some(id) = name.to_str().and_then(owner)
            && entry.file_type()?.is_file()
        {
            visit(id, entry)?;
        }
    }
    Ok(())
}

pub(in super::super) struct Cache {
    folder: PathBuf,
    _live: File,
}

impl Cache {
    pub(super) fn open(folder: PathBuf) -> io::Result<Self> {
        let live = lock_file(&folder.join("live.lock"))?;
        // Clean up after a crash only on a cold start. Other processes
        // retain their shared lock for the life of their terminals.
        if live.try_lock().is_ok() {
            visit(&folder, |_, file| {
                // A program can still hold a file on Windows. Count it below.
                let _ = fs::remove_file(file.path());
                Ok(())
            })?;
            live.unlock()?;
        }
        live.lock_shared()?;
        Ok(Self {
            folder,
            _live: live,
        })
    }

    pub(super) fn reserve(&self, session: &str, total: u32) -> Result<NamedTempFile, EngineError> {
        // A second engine can upload while the first still has terminals.
        // Serialize the count and reservation, never the subsequent writes.
        let turn = lock_file(&self.folder.join("reserve.lock")).map_err(storage)?;
        turn.lock().map_err(storage)?;
        let (mut bytes, mut count) = (u64::from(total), 1);
        let (mut all_bytes, mut all_count) = (bytes, count);
        visit(&self.folder, |id, file| {
            let size = match file.metadata() {
                Ok(meta) => meta.len(),
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
                Err(e) => return Err(e),
            };
            if id == session {
                bytes = bytes.saturating_add(size);
                count += 1;
            }
            all_bytes = all_bytes.saturating_add(size);
            all_count += 1;
            Ok(())
        })
        .map_err(storage)?;
        if bytes > SESSION_BYTES || count > 256 {
            return Err(EngineError::too_large(
                "This terminal has reached its image limit. Start a new terminal. Closing a terminal frees its pasted images.",
            ));
        }
        if all_bytes > CACHE_BYTES || all_count > 4096 {
            return Err(EngineError::too_large(
                "The image cache is full. Close a terminal that no longer needs its pasted images.",
            ));
        }
        let file = tempfile::Builder::new()
            .prefix(&format!("paste-{session}-"))
            .rand_bytes(RANDOM)
            .suffix(".png")
            .tempfile_in(&self.folder)
            .map_err(storage)?;
        file.as_file().set_len(u64::from(total)).map_err(storage)?;
        Ok(file)
    }
}
