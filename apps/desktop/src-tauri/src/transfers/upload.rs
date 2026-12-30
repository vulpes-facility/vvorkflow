//! Upload only the paths captured by the native picker or drop. A frame
//! owns the siblings in one folder. Finished folders release their handles.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::collections::VecDeque;
use vvorkflow_engine::transfer::{LocalEntry, LocalItem};
use vvorkflow_protocol::{
    CreateDirectory, EngineError, ErrorCode, SMALL_BATCH, SMALL_FILE, SmallPut, SmallWrite,
    TRANSFER_DEPTH, TRANSFER_ENTRIES, TransferAbort, TransferBegin, TransferCommit,
};

use super::{
    Remote, Result, disk,
    job::{Job, component, join, suggestions},
    queue::Answer,
};

/// A reply can be lost before the engine reports the actual .part name.
/// A probe for a suggested name can overlap a completed upload.
#[derive(Default)]
pub(super) struct Uploads {
    pending: Option<String>,
    open: Option<(TransferAbort, String)>,
}

fn folder(parent: &Remote) -> String {
    if parent.path.is_empty() {
        parent.worktree.clone()
    } else {
        join(&parent.worktree, &parent.path)
    }
}

struct Frame {
    destination: Remote,
    relative: String,
    depth: usize,
    items: VecDeque<LocalItem>,
    checked_small: bool,
}

struct Small {
    source: LocalEntry,
    path: String,
    file: SmallPut,
}

fn collision(error: &EngineError) -> bool {
    matches!(error.code, ErrorCode::Conflict | ErrorCode::InvalidArgument)
}

impl Job<'_> {
    /// Try the owning connection only. A disconnected client cannot
    /// tell which cleanup ran on the engine.
    pub async fn finish_uploads(&mut self) {
        if let Some((abort, location)) = self.uploads.open.as_ref() {
            // Keep the name if cancellation interrupts the abort request.
            let result = self.client.abort(abort.clone()).await;
            let location = location.clone();
            self.uploads.open = None;
            if let Err(error) = result {
                if self.client.is_closed() || error.code == ErrorCode::Unavailable {
                    self.issue(
                        &location,
                        "The engine did not confirm removal of this incomplete upload.",
                        false,
                    );
                } else {
                    self.issue(&location, error.message, false);
                }
            }
        }
        if let Some(folder) = self.uploads.pending.take() {
            self.issue(
                &folder,
                "Check this folder for an incomplete upload.",
                false,
            );
        }
    }

    pub async fn upload(&mut self, destination: Remote, entries: Vec<LocalItem>) -> Result<()> {
        self.count(entries.len())?;
        let mut stack = vec![Frame {
            destination,
            relative: String::new(),
            depth: 0,
            items: entries.into(),
            checked_small: false,
        }];
        while let Some(frame) = stack.last_mut() {
            let Some(next) = frame.items.pop_front() else {
                stack.pop();
                continue;
            };
            let entry = match next {
                Ok(entry) => entry,
                Err(error) => {
                    self.issue(&join(&frame.relative, &error.name), error.reason, true);
                    continue;
                }
            };
            let path = join(&frame.relative, entry.name());
            self.show(&path, entry.size().map(|size| (0, size)))?;
            let top = frame.depth == 0;
            if let Some(size) = entry.size() {
                if size <= u64::from(SMALL_FILE) {
                    self.small_uploads(frame, entry).await?;
                } else {
                    self.upload_file(
                        &frame.destination,
                        entry.clone(),
                        &path,
                        entry.name().into(),
                        top,
                    )
                    .await?;
                }
                continue;
            }
            if frame.depth >= TRANSFER_DEPTH {
                self.issue(&path, "The folder is deeper than 64 levels.", true);
                continue;
            }
            let Some(target) = self
                .upload_folder(&frame.destination, &path, entry.name(), top)
                .await?
            else {
                continue;
            };
            let remaining = TRANSFER_ENTRIES - self.entries;
            let check = self.check.clone();
            let children = disk(move || entry.children(remaining, || check.active())).await;
            let items = match children {
                Ok(items) => items,
                Err(error) if error.code == ErrorCode::TooLarge => return Err(error),
                Err(error) => {
                    self.failed(&path, error)?;
                    continue;
                }
            };
            self.count(items.len())?;
            let depth = frame.depth + 1;
            stack.push(Frame {
                destination: target,
                relative: path,
                depth,
                items: items.into(),
                checked_small: false,
            });
        }
        Ok(())
    }

    // A zero-byte begin checks the actual server file system, including
    // case aliases, even with a write-only grant. Never publish this probe.
    async fn probe_upload(&mut self, target: Remote) -> Result<()> {
        let parent = target.path.rsplit_once('/').map_or("", |(dir, _)| dir);
        self.uploads.pending = Some(join(&target.worktree, parent));
        let result = async {
            let started = self
                .client
                .begin(TransferBegin {
                    worktree: target.worktree.clone(),
                    path: target.path,
                    size: "0".into(),
                    execute: 0,
                })
                .await?;
            self.client
                .abort(TransferAbort {
                    worktree: target.worktree,
                    upload: started.upload,
                })
                .await?;
            Ok(())
        }
        .await;
        if result.is_ok() || !self.client.is_closed() {
            self.uploads.pending = None;
        }
        result
    }

    async fn upload_name(
        &mut self,
        parent: &Remote,
        shown: &str,
        name: &str,
        folder: bool,
        top: bool,
        error: EngineError,
    ) -> Result<Option<String>> {
        if !collision(&error) {
            self.failed(shown, error)?;
            return Ok(None);
        }
        if !top {
            self.issue(shown, error.message, true);
            return Ok(None);
        }
        let mut suggestion = String::new();
        for candidate in suggestions(name, folder) {
            suggestion = candidate;
            let target = parent.child(&suggestion);
            match self.probe_upload(target).await {
                Ok(()) => break,
                Err(error) if error.code == ErrorCode::Conflict => continue,
                Err(error) if error.code == ErrorCode::InvalidArgument => break,
                Err(error) => return Err(error),
            }
        }
        let mut reason = error.message;
        loop {
            match self
                .ask(shown, suggestion.clone(), reason.clone(), false)
                .await?
            {
                Answer::Rename { name } => match component(&name) {
                    Ok(()) => return Ok(Some(name)),
                    Err(error) => reason = error.message,
                },
                Answer::Skip => {
                    self.issue(shown, reason, true);
                    return Ok(None);
                }
                _ => return Err(EngineError::invalid("Choose another name, Skip or Cancel.")),
            }
        }
    }

    async fn upload_folder(
        &mut self,
        parent: &Remote,
        path: &str,
        initial: &str,
        top: bool,
    ) -> Result<Option<Remote>> {
        let mut name = initial.to_owned();
        loop {
            let target = parent.child(&name);
            self.uncertain = vec![path.into()];
            let result = self
                .client
                .mkdir(CreateDirectory {
                    worktree: target.worktree.clone(),
                    path: target.path.clone(),
                })
                .await;
            if result.is_err() && self.client.is_closed() {
                return Err(super::disconnected());
            }
            self.uncertain.clear();
            match result {
                Ok(_) => {
                    self.report.folders += 1;
                    return Ok(Some(target));
                }
                Err(error) => {
                    let Some(next) = self
                        .upload_name(parent, path, &name, true, top, error)
                        .await?
                    else {
                        return Ok(None);
                    };
                    name = next;
                }
            }
        }
    }

    async fn small_uploads(&mut self, frame: &mut Frame, first: LocalEntry) -> Result<()> {
        // putSmall already contains the bytes. Check this destination
        // before reading the first batch. The engine checks each file too.
        if !frame.checked_small {
            let target = frame.destination.child(&super::queue::id()?);
            self.probe_upload(target).await?;
            frame.checked_small = true;
        }
        let mut sources = vec![first];
        let mut text = frame.destination.path.len() + 1 + sources[0].name().len();
        while sources.len() < SMALL_BATCH {
            let Some(Ok(item)) = frame.items.front() else {
                break;
            };
            if !item
                .size()
                .is_some_and(|size| size <= u64::from(SMALL_FILE))
            {
                break;
            }
            text += frame.destination.path.len() + 1 + item.name().len();
            if text > 64 * 1024 {
                break;
            }
            if let Some(Ok(item)) = frame.items.pop_front() {
                sources.push(item);
            }
        }
        let check = self.check.clone();
        let parent = frame.destination.clone();
        let relative = frame.relative.clone();
        let items = disk(move || {
            let mut items = Vec::new();
            for source in sources {
                check.check()?;
                let path = join(&relative, source.name());
                let read = || {
                    let mut input = source.open()?;
                    let data = STANDARD.encode(input.part(SMALL_FILE, || check.active())?);
                    Ok::<_, EngineError>(SmallPut {
                        path: join(&parent.path, source.name()),
                        data,
                        execute: input.execute(),
                    })
                };
                items.push(match read() {
                    Ok(file) => Ok(Small { source, path, file }),
                    Err(error) => Err((path, error)),
                });
            }
            Ok(items)
        })
        .await?;
        let mut inputs = Vec::new();
        let mut files = Vec::new();
        for item in items {
            match item {
                Ok(Small { source, path, file }) => {
                    inputs.push((source, path));
                    files.push(file);
                }
                Err((path, error)) => self.failed(&path, error)?,
            }
        }
        let mut start = 0;
        while start < files.len() {
            self.show(
                &inputs[start].1,
                inputs[start].0.size().map(|size| (0, size)),
            )?;
            self.uploads.pending = Some(folder(&frame.destination));
            let pending = &mut self.uncertain;
            let reply = self
                .client
                .put_next(&frame.destination.worktree, &files[start..], |n| {
                    pending.extend(
                        inputs[start..start + n]
                            .iter()
                            .map(|(_, path)| path.clone()),
                    );
                })
                .await?;
            self.uncertain.clear();
            self.uploads.pending = None;
            // The engine processed the entire prefix. Count it before a
            // question can suspend or cancel this job.
            let mut conflicts = Vec::new();
            for result in reply.writes {
                let (source, path) = &inputs[start];
                start += 1;
                match result {
                    SmallWrite::Stored => {
                        self.bytes += u128::from(source.size().unwrap_or(0));
                        self.report.files += 1;
                    }
                    SmallWrite::Failed { error } if collision(&error) && frame.depth == 0 => {
                        conflicts.push((source, path, &files[start - 1], error))
                    }
                    SmallWrite::Failed { error } if collision(&error) => {
                        self.issue(path, error.message, true)
                    }
                    SmallWrite::Failed { error } => self.failed(path, error)?,
                }
            }
            for (source, path, bytes, mut error) in conflicts {
                // The batch already holds the exact bytes. A name choice
                // must not cause a second read of a changed source.
                let mut name = source.name().to_owned();
                while let Some(next) = self
                    .upload_name(&frame.destination, path, &name, false, true, error)
                    .await?
                {
                    name = next;
                    let retry = SmallPut {
                        path: join(&frame.destination.path, &name),
                        ..bytes.clone()
                    };
                    self.uploads.pending = Some(folder(&frame.destination));
                    let pending = &mut self.uncertain;
                    let reply = self
                        .client
                        .put_next(&frame.destination.worktree, &[retry], |_| {
                            pending.push(path.clone())
                        })
                        .await?;
                    self.uploads.pending = None;
                    self.uncertain.clear();
                    match reply.writes.into_iter().next() {
                        Some(SmallWrite::Stored) => {
                            self.bytes += u128::from(source.size().unwrap_or(0));
                            self.report.files += 1;
                            break;
                        }
                        Some(SmallWrite::Failed { error: next }) => error = next,
                        None => {
                            return Err(EngineError::failed(
                                "The engine omitted the upload result.",
                            ));
                        }
                    }
                }
            }
        }
        Ok(())
    }

    pub(super) async fn begin_upload(
        &mut self,
        parent: &Remote,
        begin: TransferBegin,
    ) -> Result<String> {
        self.uploads.pending = Some(folder(parent));
        let result = self.client.begin(begin).await;
        if result.is_ok() || !self.client.is_closed() {
            self.uploads.pending = None;
        }
        let started = result?;
        let location = match started.part {
            Some(part) if component(&part).is_ok() => join(&folder(parent), &part),
            _ => folder(parent),
        };
        let id = started.upload;
        self.uploads.open = Some((
            TransferAbort {
                worktree: parent.worktree.clone(),
                upload: id.clone(),
            },
            location,
        ));
        Ok(id)
    }

    async fn upload_file(
        &mut self,
        parent: &Remote,
        source: LocalEntry,
        path: &str,
        mut name: String,
        top: bool,
    ) -> Result<()> {
        'start: loop {
            let item = source.clone();
            let mut file = match disk(move || item.open()).await {
                Ok(file) => file,
                Err(error) => return self.failed(path, error),
            };
            let size = source
                .size()
                .ok_or_else(|| EngineError::invalid("Select a regular file."))?;
            let tree = &parent.worktree;
            let begin = TransferBegin {
                worktree: tree.clone(),
                path: join(&parent.path, &name),
                size: size.to_string(),
                execute: file.execute(),
            };
            let id = match self.begin_upload(parent, begin).await {
                Ok(id) => id,
                Err(error) => {
                    let Some(next) = self
                        .upload_name(parent, path, &name, false, top, error)
                        .await?
                    else {
                        return Ok(());
                    };
                    name = next;
                    continue;
                }
            };
            let mut offset = 0;
            loop {
                self.show(path, Some((offset, size)))?;
                let length = self.client.budget();
                let check = self.check.clone();
                let read = disk(move || {
                    let bytes = file.part(length, || check.active())?;
                    Ok((file, bytes))
                })
                .await;
                let bytes;
                (file, bytes) = match read {
                    Ok(read) => read,
                    Err(error) => {
                        self.finish_uploads().await;
                        return self.failed(path, error);
                    }
                };
                if !bytes.is_empty() {
                    if let Err(error) = self.client.write(tree, &id, offset, &bytes).await {
                        self.finish_uploads().await;
                        return self.failed(path, error);
                    }
                    offset += bytes.len() as u64;
                    self.bytes += bytes.len() as u128;
                }
                if offset == size {
                    break;
                }
            }
            self.show(path, Some((offset, size)))?;
            drop(file);
            let mut replacement = None;
            loop {
                let late = replacement.is_some();
                self.uncertain = vec![path.into()];
                let result = self
                    .client
                    .commit(TransferCommit {
                        worktree: tree.clone(),
                        upload: id.clone(),
                        name: replacement.take(),
                    })
                    .await;
                if result.is_err() && self.client.is_closed() {
                    return Err(super::disconnected());
                }
                self.uncertain.clear();
                if !matches!(&result, Err(error) if error.code == ErrorCode::Conflict) {
                    self.uploads.open = None;
                }
                match result {
                    Ok(_) => {
                        self.report.files += 1;
                        return Ok(());
                    }
                    Err(error) if collision(&error) => {
                        let invalid = error.code == ErrorCode::InvalidArgument;
                        let Some(next) = self
                            .upload_name(parent, path, &name, false, top, error)
                            .await?
                        else {
                            self.finish_uploads().await;
                            return Ok(());
                        };
                        name = next;
                        if invalid {
                            // Invalid input ends the upload.
                            continue 'start;
                        }
                        replacement = Some(name.clone());
                    }
                    Err(error) if late && error.code == ErrorCode::FailedPrecondition => {
                        self.finish_uploads().await;
                        let reason =
                            "The finished upload is no longer available. Transfer the file again?";
                        if matches!(
                            self.ask(path, name.clone(), reason.into(), true).await?,
                            Answer::Retry
                        ) {
                            continue 'start;
                        }
                        self.issue(path, reason, true);
                        return Ok(());
                    }
                    Err(error) => return self.failed(path, error),
                }
            }
        }
    }
}
