//! Inspect a remote selection through its worktree. Never join an absolute
//! remote path to a local one. Only one validated leaf reaches a directory.

mod receiver;

use super::{
    Dialogs, Picker, Remote, Result, disk,
    job::{Job, component, join, suggestions},
    queue::Answer,
};
use crate::remote_copies::provenance::Provenance;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use futures_util::future::join_all;
use receiver::{Part, Receiver};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Arc;
use vvorkflow_engine::transfer::{Destination, Replacement, validate_leaf};
use vvorkflow_protocol::{
    EngineError, ErrorCode, SMALL_BATCH, SMALL_FILE, SmallRead, SmallSource, TRANSFER_DEPTH,
    TransferAbortRead, TransferItem, TransferList, TransferRead, TransferReadSmall,
};

struct Entry {
    remote: Remote,
    item: TransferItem,
}

impl Entry {
    fn name(&self) -> &str {
        match &self.item {
            TransferItem::File { name, .. }
            | TransferItem::Folder { name }
            | TransferItem::Skipped { name, .. } => name,
        }
    }

    fn small(&self) -> bool {
        matches!(&self.item,TransferItem::File{size,..} if size.parse::<u32>().is_ok_and(|n|n<=SMALL_FILE))
    }
}

struct Save {
    name: String,
    approved: Option<Replacement>,
}

impl Save {
    /// A later file can need this final name for its part, including a
    /// numbered or shortened name. Publish it before reserving more parts.
    fn ends_batch(&self) -> bool {
        self.name
            .rsplit_once('.')
            .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("part"))
    }
}

struct Frame {
    parent: Arc<Destination>,
    relative: String,
    depth: usize,
    items: VecDeque<Entry>,
    save: Option<Save>,
}

struct File {
    remote: Remote,
    path: String,
    size: u64,
    save: Save,
    part: Part,
}

fn invalid() -> EngineError {
    EngineError::failed("The engine returned an invalid transfer response.")
}

fn decode(data: &str, size: usize) -> Result<Vec<u8>> {
    if data.len() != size.div_ceil(3) * 4 {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(data).map_err(|_| invalid())?;
    if bytes.len() != size {
        return Err(invalid());
    }
    Ok(bytes)
}

pub(super) struct Choice {
    entries: Vec<Remote>,
    parent: Arc<Destination>,
    save: Option<Save>,
}

/// The Explorer supplies a hint for choosing the dialog only. Pin the
/// destination and any Save approval as soon as the user makes a choice.
pub(super) async fn choose(
    entries: Vec<Remote>,
    single_file: bool,
    dialogs: &impl Dialogs,
) -> Result<Option<Choice>> {
    let picker = if single_file {
        let [entry] = entries.as_slice() else {
            return Err(EngineError::invalid("Save needs one file."));
        };
        let leaf = entry.path.rsplit('/').next().ok_or_else(invalid)?;
        component(leaf)?;
        let name = if validate_leaf(leaf).is_ok() {
            leaf.to_owned()
        } else {
            suggestions(leaf, false)
                .find(|s| validate_leaf(s).is_ok())
                .ok_or_else(invalid)?
        };
        Picker::Save(name)
    } else {
        Picker::Destination
    };
    let Some(selected) = dialogs.choose(picker).await?.pop() else {
        return Ok(None);
    };
    disk(move || {
        let (parent, save) = if single_file {
            let name = selected
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or_else(|| EngineError::invalid("Choose a valid file name."))?
                .to_owned();
            let parent = Destination::selected(selected.parent().ok_or_else(invalid)?)?;
            let approved = parent.confirmed_save(&name)?;
            (parent, Some(Save { name, approved }))
        } else {
            (Destination::selected(&selected)?, None)
        };
        parent.check_download_volume()?;
        Ok(Some(Choice {
            entries,
            parent: Arc::new(parent),
            save,
        }))
    })
    .await
}

impl Job<'_> {
    pub async fn download<const SEALS: usize>(
        &mut self,
        choice: Choice,
        mark: Arc<dyn Provenance>,
        left: tokio::sync::mpsc::UnboundedSender<PathBuf>,
    ) -> Result<()> {
        let Choice {
            entries,
            parent,
            save,
        } = choice;
        self.count(entries.len())?;
        let mut roots = VecDeque::new();
        for remote in entries {
            let leaf = remote.path.rsplit('/').next().ok_or_else(invalid)?;
            component(leaf)?;
            if self.entries > 1 {
                self.show(leaf, None)?;
            }
            let result = self
                .client
                .list(TransferList {
                    worktree: remote.worktree.clone(),
                    path: remote.path.clone(),
                    children: false,
                    cursor: None,
                })
                .await;
            let mut page = match result {
                Ok(page) => page,
                Err(error) => {
                    self.failed(leaf, error)?;
                    continue;
                }
            };
            if page.items.len() != 1 || page.cursor.is_some() {
                return Err(invalid());
            }
            let entry = Entry {
                remote,
                item: page.items.remove(0),
            };
            if entry.remote.path.rsplit('/').next() != Some(entry.name()) {
                return Err(invalid());
            }
            if let TransferItem::Skipped { name, reason } = &entry.item {
                self.issue(name, reason, true);
            } else {
                roots.push_back(entry);
            }
        }
        let Some(first) = roots.front() else {
            return Ok(());
        };
        if self.entries == 1 && matches!(first.item, TransferItem::File { .. }) != save.is_some() {
            return Err(EngineError::conflict(
                "The selected entry changed. Choose Download again.",
            ));
        }
        let receiver = Receiver::new(mark, self.check.clone(), left);
        let mut stack = vec![Frame {
            parent,
            relative: String::new(),
            depth: 0,
            items: roots,
            save,
        }];
        while let Some(frame) = stack.last_mut() {
            let Some(entry) = frame.items.pop_front() else {
                stack.pop();
                continue;
            };
            let path = join(&frame.relative, entry.name());
            if !matches!(entry.item, TransferItem::File { .. }) {
                self.show(&path, None)?;
            }
            match entry.item {
                TransferItem::Skipped { reason, .. } => self.issue(&path, reason, true),
                TransferItem::Folder { name } => {
                    if frame.depth >= TRANSFER_DEPTH {
                        self.issue(&path, "The folder is deeper than 64 levels.", true);
                        continue;
                    }
                    let mut leaf = name;
                    let folder = loop {
                        let result = receiver.mkdir(frame.parent.clone(), leaf.clone()).await;
                        match result {
                            Ok(dir) => {
                                self.report.folders += 1;
                                break Some(dir);
                            }
                            Err(error) => {
                                let Some(next) =
                                    self.local_name(frame, &path, &leaf, true, error).await?
                                else {
                                    break None;
                                };
                                leaf = next;
                            }
                        }
                    };
                    let Some(parent) = folder else { continue };
                    let items = match self.list_children(&entry.remote).await {
                        Ok(items) => items,
                        Err(error) if error.code == ErrorCode::TooLarge => return Err(error),
                        Err(error) => {
                            self.failed(&path, error)?;
                            continue;
                        }
                    };
                    let depth = frame.depth + 1;
                    stack.push(Frame {
                        parent,
                        relative: path,
                        depth,
                        items,
                        save: None,
                    });
                }
                TransferItem::File { .. } => {
                    let small = entry.small();
                    let Some(file) = self.prepare(&receiver, frame, entry).await? else {
                        continue;
                    };
                    if small {
                        self.small_downloads::<SEALS>(&receiver, frame, file)
                            .await?;
                    } else {
                        self.stream_download(&receiver, frame, file).await?;
                    }
                }
            }
        }
        Ok(())
    }

    async fn list_children(&mut self, parent: &Remote) -> Result<VecDeque<Entry>> {
        let mut cursor = None;
        let mut items = VecDeque::new();
        loop {
            let page = self
                .client
                .list(TransferList {
                    worktree: parent.worktree.clone(),
                    path: parent.path.clone(),
                    children: true,
                    cursor,
                })
                .await?;
            if page.items.len() > vvorkflow_protocol::TRANSFER_PAGE
                || (page.items.is_empty() && page.cursor.is_some())
            {
                return Err(invalid());
            }
            self.count(page.items.len())?;
            for item in page.items {
                let remote = match &item {
                    TransferItem::File { name, .. } | TransferItem::Folder { name } => {
                        component(name)?;
                        parent.child(name)
                    }
                    TransferItem::Skipped { .. } => parent.clone(),
                };
                items.push_back(Entry { remote, item });
            }
            cursor = page.cursor;
            if cursor.is_none() {
                return Ok(items);
            }
        }
    }

    async fn local_name(
        &mut self,
        frame: &Frame,
        path: &str,
        name: &str,
        folder: bool,
        error: EngineError,
    ) -> Result<Option<String>> {
        if !matches!(error.code, ErrorCode::Conflict | ErrorCode::InvalidArgument) {
            self.failed(path, error)?;
            return Ok(None);
        }
        if frame.depth != 0 {
            self.issue(path, error.message, true);
            return Ok(None);
        }
        let parent = frame.parent.clone();
        let base = name.to_owned();
        let check = self.check.clone();
        let suggestion = disk(move || {
            for leaf in suggestions(&base, folder) {
                check.check()?;
                match parent.check_download(&leaf) {
                    Ok(()) => return Ok(leaf),
                    Err(error) if error.code == ErrorCode::Conflict => continue,
                    Err(error) => return Err(error),
                }
            }
            Err(EngineError::failed(
                "Cannot suggest a free name in this folder.",
            ))
        })
        .await?;
        let mut reason = error.message;
        loop {
            match self
                .ask(path, suggestion.clone(), reason.clone(), false)
                .await?
            {
                Answer::Rename { name } => match validate_leaf(&name) {
                    Ok(()) => return Ok(Some(name)),
                    Err(error) => reason = error.message,
                },
                _ => {
                    self.issue(path, reason, true);
                    return Ok(None);
                }
            }
        }
    }

    async fn prepare(
        &mut self,
        receiver: &Receiver,
        frame: &mut Frame,
        entry: Entry,
    ) -> Result<Option<File>> {
        let path = join(&frame.relative, entry.name());
        let TransferItem::File { name, size } = entry.item else {
            return Err(invalid());
        };
        let size = size.parse::<u64>().map_err(|_| invalid())?;
        self.show(&path, Some((0, size)))?;
        let Save { mut name, approved } = frame.save.take().unwrap_or(Save {
            name,
            approved: None,
        });
        if approved.is_none() {
            loop {
                let target = frame.parent.clone();
                let leaf = name.clone();
                match disk(move || target.check_download(&leaf)).await {
                    Ok(()) => break,
                    Err(error) => {
                        let Some(next) = self.local_name(frame, &path, &name, false, error).await?
                        else {
                            return Ok(None);
                        };
                        name = next;
                    }
                }
            }
        }
        let part = match receiver
            .begin(frame.parent.clone(), name.clone(), size)
            .await
        {
            Ok(part) => part,
            Err(error) => {
                // A failed stage preflight affects the destination. Do
                // not read any payload or repeat it for an entire folder.
                self.issue(&path, &error.message, false);
                return Err(error);
            }
        };
        Ok(Some(File {
            remote: entry.remote,
            path,
            size,
            save: Save { name, approved },
            part,
        }))
    }

    async fn small_downloads<const SEALS: usize>(
        &mut self,
        receiver: &Receiver,
        frame: &mut Frame,
        first: File,
    ) -> Result<()> {
        const { assert!(SEALS > 0 && SEALS <= super::SMALL_SEALS) }
        let worktree = first.remote.worktree.clone();
        let mut paths = first.remote.path.len();
        let mut files = vec![first];
        while files.len() < SMALL_BATCH && !files.last().is_some_and(|file| file.save.ends_batch())
        {
            let Some(entry) = frame.items.front() else {
                break;
            };
            if !entry.small() || entry.remote.worktree != worktree {
                break;
            }
            // A real "model.part" can follow "model" in the selection.
            // Publish the earlier batch before checking the next name.
            if files.iter().any(|file| file.part.occupies(entry.name())) {
                break;
            }
            paths += entry.remote.path.len();
            if paths > 64 * 1024 {
                break;
            }
            let entry = frame.items.pop_front().ok_or_else(invalid)?;
            if let Some(file) = self.prepare(receiver, frame, entry).await? {
                files.push(file);
            }
        }
        let sources = files
            .iter()
            .map(|file| SmallSource {
                path: file.remote.path.clone(),
                size: file.size as u32,
            })
            .collect();
        let batch = self
            .client
            .read_small(TransferReadSmall { worktree, sources })
            .await?;
        if files.len() != batch.reads.len() {
            return Err(invalid());
        }
        let mut reads = files.into_iter().zip(batch.reads);
        while reads.len() > 0 {
            // Keep writes and accounting in source order. Only the sync
            // and the origin service for independent files can overlap.
            let mut group = Vec::with_capacity(SEALS);
            for (file, answer) in reads.by_ref().take(SEALS) {
                self.check.check()?;
                let written = match answer {
                    SmallRead::Failed { reason } => Err(EngineError::failed(reason)),
                    SmallRead::File { data } => {
                        let bytes = decode(&data, file.size as usize)?;
                        file.part.write(0, bytes).await
                    }
                };
                if written.is_ok() {
                    self.bytes += u128::from(file.size);
                    self.show(&file.path, Some((file.size, file.size)))?;
                }
                group.push(async move {
                    let result = match written {
                        Ok(part) => receiver.seal(part).await,
                        Err(error) => Err(error),
                    };
                    (file.path, file.save, result)
                });
            }
            // join_all preserves input order. A failed check stays in its
            // slot so it cannot reorder the report or discard a sibling.
            for (path, save, result) in join_all(group).await {
                self.publish(receiver, frame, &path, save, result).await?;
            }
        }
        Ok(())
    }

    async fn stream_download(
        &mut self,
        receiver: &Receiver,
        frame: &Frame,
        mut file: File,
    ) -> Result<()> {
        let mut offset = 0;
        let mut revision = None;
        while offset < file.size {
            self.show(&file.path, Some((offset, file.size)))?;
            let read = TransferRead {
                worktree: file.remote.worktree.clone(),
                path: file.remote.path.clone(),
                offset: offset.to_string(),
                length: self.client.budget(),
                revision: revision.clone(),
            };
            let part = match self.client.read(read).await {
                Ok(part) => part,
                Err(error) => return self.failed(&file.path, error),
            };
            if part.size != file.size.to_string()
                || revision
                    .as_ref()
                    .is_some_and(|token| token != &part.revision)
            {
                self.client
                    .abort_read(TransferAbortRead {
                        worktree: file.remote.worktree.clone(),
                        token: part.revision,
                    })
                    .await?;
                self.issue(&file.path, "The source changed during the transfer.", false);
                return Ok(());
            }
            let bytes = STANDARD.decode(&part.data).map_err(|_| invalid())?;
            if bytes.is_empty()
                || bytes.len() > vvorkflow_protocol::MAX_RANGE as usize
                || bytes.len() as u64 > file.size - offset
            {
                return Err(invalid());
            }
            let count = bytes.len() as u64;
            file.part = match file.part.write(offset, bytes).await {
                Ok(part) => part,
                Err(error) => {
                    self.client
                        .abort_read(TransferAbortRead {
                            worktree: file.remote.worktree.clone(),
                            token: part.revision,
                        })
                        .await?;
                    return self.failed(&file.path, error);
                }
            };
            revision = Some(part.revision);
            self.bytes += u128::from(count);
            offset += count;
        }
        self.show(&file.path, Some((offset, file.size)))?;
        let result = receiver.seal(file.part).await;
        self.publish(receiver, frame, &file.path, file.save, result)
            .await
    }

    async fn publish(
        &mut self,
        receiver: &Receiver,
        frame: &Frame,
        path: &str,
        save: Save,
        sealed: Result<Part>,
    ) -> Result<()> {
        self.check.check()?;
        let Save {
            mut name,
            mut approved,
        } = save;
        let mut ready = match sealed {
            Ok(part) => part,
            Err(error) => return self.failed(path, error),
        };
        loop {
            let (part, result) = receiver
                .publish(ready, frame.parent.clone(), name.clone(), approved.take())
                .await?;
            match result {
                Ok(()) => {
                    self.report.files += 1;
                    return Ok(());
                }
                Err(error) => {
                    let Some(next) = self.local_name(frame, path, &name, false, error).await?
                    else {
                        return Ok(());
                    };
                    name = next;
                    ready = part;
                }
            }
        }
    }
}
