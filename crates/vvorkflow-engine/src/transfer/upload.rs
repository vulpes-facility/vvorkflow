//! An upload ID belongs to one connection, one worktree and one pinned
//! parent. A name conflict is the only reason to retain a sealed stage.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use vvorkflow_protocol::{
    CreateDirectory, Done, EngineError, ErrorCode, MAX_RANGE, Response, SMALL_BATCH, SMALL_FILE,
    SmallPut, SmallWrite, TransferAbort, TransferBegin, TransferCommit, TransferPutSmall,
    TransferStarted, TransferWrite, TransferWritten,
};

use super::{Destination, IDLE, StagedFile, Staging, folder, relative, token, validate_leaf};
use crate::{Engine, Root};

const OPEN: usize = 2;
const DECISION: Duration = Duration::from_secs(15 * 60);

#[derive(Clone)]
pub enum Upload {
    Mkdir(CreateDirectory),
    Begin(TransferBegin),
    Write(TransferWrite),
    Commit(TransferCommit),
    Abort(TransferAbort),
    PutSmall(TransferPutSmall),
}

/// Serialize publication with connection shutdown. A file sync, a wait
/// for a user decision and a part write never hold this gate.
pub trait Publication {
    fn active(&self) -> bool;
    fn publish<T>(&self, run: impl FnOnce() -> Result<T, EngineError>) -> Result<T, EngineError>;
}

struct Pending {
    worktree: String,
    path: String,
    stage: StagedFile,
    until: Instant,
    conflict: bool,
}

impl Pending {
    fn write(&mut self, engine: &Engine, write: &TransferWrite) -> Result<(), EngineError> {
        let root = engine.shared_root(&write.worktree)?;
        if self.conflict || self.stage.offset().to_string() != write.offset {
            return Err(EngineError::invalid(
                "The upload cannot accept this offset.",
            ));
        }
        let bytes = decode(&write.data, MAX_RANGE)?;
        {
            let _changes = engine.changes()?;
            let (target, _) = destination(&root, &self.path)?;
            self.stage.check_parent(&target)?;
        }
        self.stage.write(self.stage.offset(), &bytes)
    }

    fn rename(&mut self, name: &str) -> Result<(), EngineError> {
        if !self.conflict {
            return Err(EngineError::invalid("Only a conflict permits a new name."));
        }
        validate_leaf(name)?;
        let start = self.path.rfind('/').map_or(0, |p| p + 1);
        self.path.replace_range(start.., name);
        Ok(())
    }
}

#[derive(Default)]
pub struct TransferWrites {
    open: HashMap<String, Pending>,
    /// One reply per timed-out upload, bounded like the open handles.
    /// The error owns no file and never causes a second removal.
    failures: Vec<(TransferAbort, EngineError)>,
    staging: Option<Staging>,
    idle: Option<Instant>,
}

fn expired() -> EngineError {
    EngineError::failed("The upload expired or ended. Start a new transfer.")
}

pub(crate) fn decode(data: &str, max: u32) -> Result<Vec<u8>, EngineError> {
    let max = max as usize;
    if data.len() > max.div_ceil(3) * 4 {
        return Err(EngineError::too_large("The transfer part is too large."));
    }
    let part = STANDARD
        .decode(data)
        .map_err(|_| EngineError::invalid("Invalid Base64 data."))?;
    if part.len() > max {
        return Err(EngineError::too_large("The transfer part is too large."));
    }
    Ok(part)
}

fn destination<'a>(root: &Root, path: &'a str) -> Result<(Destination, &'a str), EngineError> {
    let entry = relative(path)?;
    for component in path.split('/') {
        validate_leaf(component)?;
    }
    root.refuse_nested(entry)?;
    let parent = entry.parent().ok_or_else(expired)?;
    let name = entry
        .file_name()
        .and_then(|v| v.to_str())
        .ok_or_else(expired)?;
    let dir = folder(root, parent, path)?;
    let target = Destination::pinned(dir, root.path.as_path().join(parent))?;
    Ok((target, name))
}

fn free(root: &Root, path: &str, target: &Destination, name: &str) -> Result<(), EngineError> {
    target.check_free(name)?;
    root.check_entry(relative(path)?, path)
}

impl TransferWrites {
    pub fn deadline(&self) -> Option<Instant> {
        self.open.values().map(|v| v.until).chain(self.idle).min()
    }

    pub fn expire(&mut self, now: Instant) {
        for (upload, mut entry) in self.open.extract_if(|_, entry| now >= entry.until) {
            if let Err(error) = entry.stage.discard() {
                if self.failures.len() >= OPEN {
                    self.failures.remove(0);
                }
                let worktree = entry.worktree;
                self.failures
                    .push((TransferAbort { worktree, upload }, error));
            }
        }
        if self.idle.is_some_and(|at| at <= now) {
            self.staging = None;
            self.idle = None;
        }
    }

    pub fn handle(
        &mut self,
        engine: &Engine,
        request: Upload,
        gate: &impl Publication,
    ) -> Result<Response, EngineError> {
        self.expire(Instant::now());
        if !gate.active() {
            return Err(EngineError::unavailable("The transfer stopped."));
        }
        let result = self.request(engine, request, gate);
        self.idle = self.staging.as_ref().map(|_| Instant::now() + IDLE);
        result
    }

    fn request(
        &mut self,
        engine: &Engine,
        request: Upload,
        gate: &impl Publication,
    ) -> Result<Response, EngineError> {
        match request {
            Upload::Mkdir(arg) => {
                let root = engine.shared_root(&arg.worktree)?;
                let storage = self.staging.get_or_insert_default();
                let target = {
                    let _changes = engine.changes()?;
                    let (target, name) = destination(&root, &arg.path)?;
                    free(&root, &arg.path, &target, name)?;
                    gate.publish(|| target.mkdir(name))?;
                    target
                };
                storage.published(&target);
            }
            Upload::Begin(begin) => {
                if self.open.len() >= OPEN {
                    return Err(EngineError::failed("Two uploads are already open."));
                }
                let size = begin
                    .size
                    .parse::<u64>()
                    .ok()
                    .filter(|size| size.to_string() == begin.size)
                    .ok_or_else(|| EngineError::invalid("Invalid file size."))?;
                let stage =
                    self.begin(engine, &begin.worktree, &begin.path, size, begin.execute)?;
                let upload = token();
                let part = Some(stage.name().to_owned());
                self.open.insert(
                    upload.clone(),
                    Pending {
                        worktree: begin.worktree,
                        path: begin.path,
                        stage,
                        until: Instant::now() + IDLE,
                        conflict: false,
                    },
                );
                return Ok(Response::TransferStarted(TransferStarted { upload, part }));
            }
            Upload::Write(write) => {
                let mut pending = self
                    .take(&write.worktree, &write.upload)?
                    .ok_or_else(expired)?;
                if let Err(error) = pending.write(engine, &write) {
                    return Err(pending.stage.failure(error));
                }
                pending.until = Instant::now() + IDLE;
                self.open.insert(write.upload, pending);
            }
            Upload::Commit(commit) => {
                let mut pending = self
                    .take(&commit.worktree, &commit.upload)?
                    .ok_or_else(expired)?;
                if let Some(name) = commit.name
                    && let Err(error) = pending.rename(&name)
                {
                    return Err(pending.stage.failure(error));
                }
                let result = self.finish(
                    engine,
                    &pending.worktree,
                    &pending.path,
                    &mut pending.stage,
                    gate,
                );
                if matches!(&result, Err(error) if error.code == ErrorCode::Conflict) {
                    if !pending.conflict {
                        pending.conflict = true;
                        pending.until = Instant::now() + DECISION;
                    }
                    self.open.insert(commit.upload, pending);
                    result?;
                } else if let Err(error) = result {
                    return Err(pending.stage.failure(error));
                }
            }
            Upload::Abort(arg) => {
                engine.shared_folder(&arg.worktree)?;
                if let Some(mut pending) = self.take(&arg.worktree, &arg.upload)? {
                    pending.stage.discard()?;
                }
            }
            Upload::PutSmall(batch) => {
                return self
                    .small(engine, batch, gate)
                    .map(Response::TransferWritten);
            }
        }
        Ok(Response::Done(Done {}))
    }

    fn take(&mut self, tree: &str, id: &str) -> Result<Option<Pending>, EngineError> {
        if let Some(i) = self
            .failures
            .iter()
            .position(|(arg, _)| arg.worktree == tree && arg.upload == id)
        {
            return Err(self.failures.remove(i).1);
        }
        if self
            .open
            .get(id)
            .is_some_and(|entry| entry.worktree == tree)
        {
            Ok(self.open.remove(id))
        } else {
            Ok(None)
        }
    }

    fn begin(
        &mut self,
        engine: &Engine,
        tree: &str,
        path: &str,
        size: u64,
        execute: u16,
    ) -> Result<StagedFile, EngineError> {
        let root = engine.shared_root(tree)?;
        let (target, name) = {
            let _changes = engine.changes()?;
            let (target, name) = destination(&root, path)?;
            free(&root, path, &target, name)?;
            (target, name)
        };
        self.staging
            .get_or_insert_default()
            .begin(&target, name, size, execute)
    }

    fn finish(
        &mut self,
        engine: &Engine,
        tree: &str,
        path: &str,
        file: &mut StagedFile,
        gate: &impl Publication,
    ) -> Result<(), EngineError> {
        let root = engine.shared_root(tree)?;
        file.seal()?;
        let storage = self.staging.get_or_insert_default();
        let target = {
            let _changes = engine.changes()?;
            let (target, name) = destination(&root, path)?;
            file.check_parent(&target)?;
            free(&root, path, &target, name)?;
            gate.publish(|| file.publish(&target, name))?;
            target
        };
        storage.published(&target);
        Ok(())
    }

    fn small(
        &mut self,
        engine: &Engine,
        batch: TransferPutSmall,
        gate: &impl Publication,
    ) -> Result<TransferWritten, EngineError> {
        if batch.files.is_empty()
            || batch.files.len() > SMALL_BATCH
            || batch
                .files
                .iter()
                .map(|file| file.path.len())
                .sum::<usize>()
                > 64 * 1024
        {
            return Err(EngineError::invalid(
                "A batch needs 1 to 64 paths of at most 64 KiB together.",
            ));
        }
        if self.open.len() >= OPEN {
            return Err(EngineError::failed("Two uploads are already open."));
        }
        engine.shared_folder(&batch.worktree)?;
        let mut writes = Vec::with_capacity(batch.files.len());
        for SmallPut {
            path,
            data,
            execute,
        } in batch.files
        {
            if !gate.active() {
                return Err(EngineError::unavailable("The transfer stopped."));
            }
            let mut one = || {
                let bytes = decode(&data, SMALL_FILE)?;
                let mut file =
                    self.begin(engine, &batch.worktree, &path, bytes.len() as u64, execute)?;
                if !bytes.is_empty() {
                    file.write(0, &bytes).map_err(|error| file.failure(error))?;
                }
                self.finish(engine, &batch.worktree, &path, &mut file, gate)
                    .map_err(|error| file.failure(error))?;
                Ok(SmallWrite::Stored)
            };
            writes.push(one().unwrap_or_else(|mut error: EngineError| {
                error.message = error.message.chars().take(512).collect();
                SmallWrite::Failed { error }
            }));
        }
        Ok(TransferWritten { writes })
    }
}
