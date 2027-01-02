//! Remote Explorer transfers. One connection owns one directory cursor,
//! one sequential read and at most two open uploads. No ID grants a path.

mod source;
mod stage;
mod upload;
#[cfg(windows)]
mod windows;
pub use source::{Source, link};
pub use stage::{
    Destination, DownloadPart, LocalEntry, LocalItem, LocalRead, Replacement, SkippedEntry,
    StagedFile, Staging, validate_leaf,
};
pub(crate) use upload::decode;
pub use upload::{Publication, TransferWrites, Upload};

use std::path::Path;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use cap_std::fs::{Dir, ReadDir};
use vvorkflow_protocol::{
    Done, EngineError, Response, SMALL_BATCH, SMALL_FILE, SmallRead, TRANSFER_ENTRIES,
    TRANSFER_PAGE, TransferAbortRead, TransferFiles, TransferItem, TransferList, TransferPage,
    TransferPart, TransferRead, TransferReadSmall,
};

use crate::{Engine, Root, files, io_error};

pub(crate) const IDLE: Duration = Duration::from_secs(60);

struct Listing {
    worktree: String,
    path: String,
    token: String,
    folder: files::Entry,
    entries: ReadDir,
    count: usize,
    used: Instant,
}

struct Reading {
    worktree: String,
    path: String,
    revision: String,
    source: Source,
    used: Instant,
}

/// The read operations of a transfer connection, after its permission gate.
#[derive(Clone)]
pub enum Download {
    List(TransferList),
    Read(TransferRead),
    Small(TransferReadSmall),
    Abort(TransferAbortRead),
}

#[derive(Default)]
pub struct TransferReads {
    listing: Option<Listing>,
    reading: Option<Reading>,
}

fn stale() -> EngineError {
    EngineError::conflict("The transfer source changed or the read expired.")
}

pub(crate) fn token() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

fn relative(shown: &str) -> Result<&Path, EngineError> {
    if shown.len() > 64 * 1024 || shown.contains('\0') {
        return Err(EngineError::invalid(
            "The transfer path is too long or has a null byte.",
        ));
    }
    let path = files::file_path(shown)?;
    if shown
        .split('/')
        .any(|s| s.is_empty() || matches!(s, "." | ".."))
        || cfg!(windows) && shown.contains('\\')
    {
        return Err(EngineError::invalid("Use one relative transfer path."));
    }
    Ok(path)
}

fn folder(root: &Root, path: &Path, shown: &str) -> Result<Dir, EngineError> {
    files::refuse_reserved_name(path, shown)?;
    root.refuse_nested(path)?;
    let dir = source::folder(&root.dir, path, shown)?;
    root.check_entry(path, shown)?;
    Ok(dir)
}

fn parent(root: &Root, shown: &str) -> Result<Dir, EngineError> {
    let path = relative(shown)?;
    files::refuse_reserved_name(path, shown)?;
    root.refuse_nested(path)?;
    let dir = source::folder(&root.dir, path.parent().ok_or_else(stale)?, shown)?;
    let leaf = path.file_name().ok_or_else(stale)?;
    if link(
        &dir,
        leaf,
        &dir.symlink_metadata(leaf).map_err(|e| io_error(e, shown))?,
    ) {
        return Err(EngineError::denied("The entry is a link."));
    }
    root.check_entry(path, shown)?;
    Ok(dir)
}

fn inspect(root: &Root, dir: &Dir, shown: &str, name: String) -> TransferItem {
    let classify = || {
        let path = relative(shown)?;
        let meta = dir
            .symlink_metadata(&name)
            .map_err(|e| io_error(e, shown))?;
        if link(dir, name.as_ref(), &meta) {
            return Err(EngineError::denied("The entry is a link."));
        }
        root.check_entry(path, shown)?;
        if meta.is_dir() {
            source::folder(dir, Path::new(&name), shown)?;
            Ok(TransferItem::Folder { name: name.clone() })
        } else if meta.is_file() {
            let opened = Source::open(dir, Path::new(&name), shown)?;
            if !opened.matches(
                &root
                    .dir
                    .symlink_metadata(path)
                    .map_err(|e| io_error(e, shown))?,
            ) {
                return Err(stale());
            }
            Ok(TransferItem::File {
                name: name.clone(),
                size: opened.size().to_string(),
            })
        } else {
            Err(EngineError::invalid("The entry is a special file."))
        }
    };
    classify().unwrap_or_else(|err| TransferItem::Skipped {
        name,
        reason: err.message.chars().take(512).collect(),
    })
}

impl TransferReads {
    pub fn deadline(&self) -> Option<Instant> {
        self.reading
            .as_ref()
            .map(|v| v.used)
            .into_iter()
            .chain(self.listing.as_ref().map(|v| v.used))
            .min()
            .map(|t| t + IDLE)
    }

    /// Drop idle handles even if this connection stays open for terminals.
    pub fn expire(&mut self, now: Instant) {
        self.listing
            .take_if(|entry| now.saturating_duration_since(entry.used) >= IDLE);
        self.reading
            .take_if(|entry| now.saturating_duration_since(entry.used) >= IDLE);
    }

    /// Run under the admission of this remote connection. Each request
    /// checks its own reach, including each continuation.
    pub fn handle(
        &mut self,
        engine: &Engine,
        request: Download,
        active: impl Fn() -> bool,
    ) -> Result<Response, EngineError> {
        self.expire(Instant::now());
        match request {
            Download::List(list) => self.list(engine, list, &active).map(Response::TransferPage),
            Download::Read(read) => self.read(engine, read, &active).map(Response::TransferPart),
            Download::Small(read) => {
                Self::small(engine, read, &active).map(Response::TransferFiles)
            }
            Download::Abort(abort) => {
                engine.shared_folder(&abort.worktree)?;
                self.listing.take_if(|entry| {
                    entry.token == abort.token && entry.worktree == abort.worktree
                });
                self.reading.take_if(|entry| {
                    entry.revision == abort.token && entry.worktree == abort.worktree
                });
                Ok(Response::Done(Done {}))
            }
        }
    }

    fn list(
        &mut self,
        engine: &Engine,
        list: TransferList,
        active: &impl Fn() -> bool,
    ) -> Result<TransferPage, EngineError> {
        let root = engine.shared_root(&list.worktree)?;
        let path = list.path.as_str();
        let dir = {
            let _changes = engine.changes()?;
            if !list.children {
                if list.cursor.is_some() {
                    return Err(stale());
                }
                let entry = relative(path)?;
                let leaf = entry.file_name().ok_or_else(stale)?;
                let dir = folder(&root, entry.parent().ok_or_else(stale)?, path)?;
                return Ok(TransferPage {
                    items: vec![inspect(
                        &root,
                        &dir,
                        path,
                        leaf.to_string_lossy().into_owned(),
                    )],
                    cursor: None,
                });
            }
            let relative = if path.is_empty() {
                Path::new("")
            } else {
                relative(path)?
            };
            folder(&root, relative, path)?
        };
        let fail = |e| io_error(e, path);
        let identity = files::Entry::of(&dir.dir_metadata().map_err(fail)?);
        let mut listing = if let Some(cursor) = list.cursor {
            self.listing
                .take_if(|entry| {
                    entry.token == cursor
                        && entry.worktree == list.worktree
                        && entry.path == list.path
                        && entry.folder == identity
                })
                .ok_or_else(stale)?
        } else {
            self.listing = None;
            Listing {
                worktree: list.worktree,
                path: list.path.clone(),
                folder: identity,
                token: String::new(),
                entries: dir.entries().map_err(fail)?,
                count: 0,
                used: Instant::now(),
            }
        };
        let mut items = Vec::new();
        let mut more = true;
        for _ in 0..TRANSFER_PAGE {
            if !active() {
                return Err(EngineError::unavailable("The transfer stopped."));
            }
            let Some(child) = listing.entries.next() else {
                more = false;
                break;
            };
            listing.count += 1;
            if listing.count > TRANSFER_ENTRIES {
                return Err(EngineError::too_large(
                    "The transfer has more than 100,000 entries.",
                ));
            }
            let name = match child.map_err(fail)?.file_name().into_string() {
                Ok(name) => name,
                Err(name) => {
                    items.push(TransferItem::Skipped {
                        name: name.to_string_lossy().into_owned(),
                        reason: "The name is not UTF-8.".into(),
                    });
                    continue;
                }
            };
            let shown = if path.is_empty() {
                name.clone()
            } else {
                format!("{path}/{name}")
            };
            let _changes = engine.changes()?;
            items.push(inspect(&root, &dir, &shown, name));
        }
        let _changes = engine.changes()?;
        let current = folder(&root, Path::new(path), path)?;
        if files::Entry::of(&current.dir_metadata().map_err(fail)?) != identity {
            return Err(stale());
        }
        if !more {
            return Ok(TransferPage {
                items,
                cursor: None,
            });
        }
        listing.used = Instant::now();
        listing.token = token();
        let cursor = Some(listing.token.clone());
        self.listing = Some(listing);
        Ok(TransferPage { items, cursor })
    }

    fn read(
        &mut self,
        engine: &Engine,
        read: TransferRead,
        active: &impl Fn() -> bool,
    ) -> Result<TransferPart, EngineError> {
        let root = engine.shared_root(&read.worktree)?;
        let shown = &read.path;
        let mut reading = if let Some(revision) = read.revision {
            self.reading
                .take_if(|entry| {
                    entry.revision == revision
                        && entry.worktree == read.worktree
                        && entry.path == read.path
                        && entry.source.offset().to_string() == read.offset
                })
                .ok_or_else(stale)?
        } else {
            if read.offset != "0" {
                return Err(stale());
            }
            self.reading = None;
            let _changes = engine.changes()?;
            let dir = parent(&root, shown)?;
            let leaf = Path::new(shown).file_name().ok_or_else(stale)?;
            Reading {
                worktree: read.worktree,
                path: shown.clone(),
                revision: token(),
                source: Source::open(&dir, Path::new(leaf), shown)?,
                used: Instant::now(),
            }
        };
        let checked = || {
            let _changes = engine.changes()?;
            let dir = parent(&root, shown)?;
            let leaf = Path::new(shown).file_name().ok_or_else(stale)?;
            dir.symlink_metadata(leaf).map_err(|e| io_error(e, shown))
        };
        if !reading.source.matches(&checked()?) {
            return Err(stale());
        }
        let bytes = reading.source.part(read.length, shown, active)?;
        if !reading.source.matches(&checked()?) {
            return Err(stale());
        }
        let part = TransferPart {
            data: STANDARD.encode(bytes),
            size: reading.source.size().to_string(),
            revision: reading.revision.clone(),
        };
        if reading.source.offset() < reading.source.size() {
            reading.used = Instant::now();
            self.reading = Some(reading);
        }
        Ok(part)
    }

    fn small(
        engine: &Engine,
        read: TransferReadSmall,
        active: &impl Fn() -> bool,
    ) -> Result<TransferFiles, EngineError> {
        if read.sources.is_empty()
            || read.sources.len() > SMALL_BATCH
            || read
                .sources
                .iter()
                .map(|file| file.path.len())
                .sum::<usize>()
                > 64 * 1024
        {
            return Err(EngineError::invalid(
                "A batch needs 1 to 64 paths of at most 64 KiB together.",
            ));
        }
        let root = engine.shared_root(&read.worktree)?;
        let mut results = Vec::with_capacity(read.sources.len());
        for item in read.sources {
            let path = item.path;
            if !active() {
                return Err(EngineError::unavailable("The transfer stopped."));
            }
            let one = || {
                let leaf = Path::new(&path).file_name().ok_or_else(stale)?;
                let mut source = {
                    let _changes = engine.changes()?;
                    let dir = parent(&root, &path)?;
                    Source::open(&dir, Path::new(leaf), &path)?
                };
                if source.size() > u64::from(SMALL_FILE) {
                    return Err(EngineError::too_large("The file exceeds 16 KiB."));
                }
                if source.size() != u64::from(item.size) {
                    return Err(stale());
                }
                let data = source.part(SMALL_FILE, &path, active)?;
                let _changes = engine.changes()?;
                let dir = parent(&root, &path)?;
                if !source.matches(&dir.symlink_metadata(leaf).map_err(|e| io_error(e, &path))?) {
                    return Err(stale());
                }
                Ok(SmallRead::File {
                    data: STANDARD.encode(data),
                })
            };
            results.push(one().unwrap_or_else(|err| SmallRead::Failed {
                reason: err.message.chars().take(512).collect(),
            }));
        }
        Ok(TransferFiles { reads: results })
    }
}
