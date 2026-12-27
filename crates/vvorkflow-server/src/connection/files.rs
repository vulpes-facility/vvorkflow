//! The requests of files outside the worktrees and of copies of files: the
//! locate of an entry, the tabs of loose files, and the parts of a copy.

use std::sync::Arc;

use vvorkflow_engine::Engine;
use vvorkflow_protocol::{
    CreateLoose, Done, EngineError, ErrorCode, LocateEntry, LooseRef, ReadCopyRange, Request,
    ResolveLoose, Response, WriteLoose,
};

use super::dispatch::{Handled, Reader};
use super::{Lifetime, admitted, refusal};

/// A request of a file outside the worktrees, or of a copy of a file.
pub(super) enum FileWork {
    Locate(LocateEntry),
    Resolve(ResolveLoose),
    Tab(LooseTab),
    CopyRange(ReadCopyRange),
}

/// A request of a tab of a loose file.
pub(super) enum LooseTab {
    Open(LooseRef),
    Close(LooseRef),
    Read(LooseRef),
    Write(WriteLoose),
    Create(CreateLoose),
}

impl LooseTab {
    /// The request of the protocol, for the check of the reach of the client.
    fn into_request(self) -> Request {
        match self {
            LooseTab::Open(open) => Request::OpenLoose(open),
            LooseTab::Close(close) => Request::CloseLoose(close),
            LooseTab::Read(read) => Request::ReadLoose(read),
            LooseTab::Write(write) => Request::WriteLoose(write),
            LooseTab::Create(create) => Request::CreateLoose(create),
        }
    }
}

pub(super) async fn handle(reader: &mut Reader<'_>, id: u64, work: FileWork) -> Handled {
    let (shared, attached) = (reader.shared, reader.attached);
    let engine = Arc::clone(&shared.engine);
    let loose = Arc::clone(&attached.loose);
    let (lifetime, admission) = (attached.lifetime.clone(), attached.admission);
    let remote = attached.remote.is_some();
    match work {
        FileWork::Locate(locate) => reader.on_worker(id, move || {
            let location = admitted(&engine, admission, || {
                engine.locate_entry(&locate.path, &locate.worktrees)
            });
            let issue = crate::loose::Issue {
                engine: &engine,
                admission,
                worktrees: locate.worktrees,
                now: std::time::Instant::now(),
            };
            Ok(Response::Located(loose.answer(location, issue)))
        }),
        FileWork::Resolve(resolve) if remote => {
            let request = Request::ResolveLoose(resolve);
            let value = engine.refuse_outside_projects(&request);
            reader
                .answer(id, value.map(|()| Response::Done(Done {})))
                .await
        }
        FileWork::Resolve(resolve) => reader.on_worker(id, move || {
            // The open commits only while the connection is active: its
            // cleanup runs after its end.
            let now = std::time::Instant::now();
            let file = lifetime
                .while_open(|| loose.file(&resolve.token, &engine, now))
                .flatten();
            loose_entry(file)
        }),
        // A tab of a file outside the worktrees is only of the local app.
        FileWork::Tab(tab) if remote => {
            let value = engine.refuse_outside_projects(&tab.into_request());
            reader
                .answer(id, value.map(|()| Response::Done(Done {})))
                .await
        }
        FileWork::Tab(tab) => reader.on_worker(id, move || {
            // Each request commits only while the connection is active: its
            // cleanup runs after its end.
            let now = std::time::Instant::now();
            lifetime
                .while_open(|| loose_tab(&engine, &loose, tab, now))
                .unwrap_or_else(|| {
                    let message = "The connection ended.".to_owned();
                    Err(refusal(ErrorCode::FailedPrecondition, message))
                })
        }),
        FileWork::CopyRange(read) => {
            // The worktree of an entry is in the reach of a remote client, as
            // for each request of a worktree.
            if remote
                && let Err(error) =
                    engine.refuse_outside_projects(&Request::ReadCopyRange(read.clone()))
            {
                return reader.answer(id, Err(error)).await;
            }
            let generation = attached.generation.clone();
            reader.on_worker(id, move || {
                copy_range(&engine, &loose, &lifetime, admission, &read, &generation)
                    .map(Response::CopyRange)
            })
        }
    }
}

/// The answer of `entry.resolveLoose` for the loose file of a token, or
/// the error of a token that no longer holds.
fn loose_entry(file: Option<vvorkflow_engine::locate::LooseFile>) -> Result<Response, EngineError> {
    let file = file.ok_or_else(loose_gone)?;
    let path = file.path.as_path().to_str().ok_or_else(|| {
        refusal(
            ErrorCode::InvalidArgument,
            "The path is not UTF-8.".to_owned(),
        )
    })?;
    Ok(Response::Entry(vvorkflow_protocol::ResolvedEntry {
        path: path.to_owned(),
        kind: vvorkflow_protocol::EntryKind::File,
    }))
}

/// The answer of a request of a tab of a loose file of the local app
/// (`docs/architecture/files.md`, "Files outside the worktrees"): the open
/// and the close of its token, and the read and the write of its text, only
/// through a token that the tab opened.
fn loose_tab(
    engine: &Engine,
    loose: &crate::loose::LooseFiles,
    tab: LooseTab,
    now: std::time::Instant,
) -> Result<Response, EngineError> {
    let done = Response::Done(Done {});
    match tab {
        LooseTab::Open(open) => {
            loose
                .open(&open.token, engine, now)
                .ok_or_else(loose_gone)?;
            Ok(done)
        }
        LooseTab::Close(close) => {
            loose.end(&close.token);
            Ok(done)
        }
        LooseTab::Read(read) => {
            let file = loose
                .opened(&read.token, engine, now)
                .ok_or_else(tab_gone)?;
            Ok(Response::Text(engine.read_loose(&file)?))
        }
        LooseTab::Write(write) => {
            let file = loose
                .opened(&write.token, engine, now)
                .ok_or_else(tab_gone)?;
            let version = engine.write_loose(&file, &write.text, &write.expected)?;
            Ok(Response::Version(version))
        }
        LooseTab::Create(create) => {
            let (file, version) =
                engine.create_loose(&create.path, &create.text, &create.worktrees)?;
            let name = file.name.clone();
            let token = loose
                .keep_created(file, create.worktrees, now)
                .ok_or_else(|| {
                    refusal(
                        ErrorCode::FailedPrecondition,
                        "The connection ended.".to_owned(),
                    )
                })?;
            Ok(Response::LooseCreated(vvorkflow_protocol::LooseCreated {
                token,
                name,
                version: version.version,
            }))
        }
    }
}

/// A part of a file for a copy on the computer of the client. Each part
/// commits only while the connection is active, under its admission, as an
/// open does; a loose file only while its token holds.
fn copy_range(
    engine: &Engine,
    loose: &crate::loose::LooseFiles,
    lifetime: &Lifetime,
    admission: Option<vvorkflow_engine::Admission>,
    read: &vvorkflow_protocol::ReadCopyRange,
    generation: &str,
) -> Result<vvorkflow_protocol::CopyRange, EngineError> {
    use vvorkflow_engine::copy::{CopyFile, Part};
    let part = || Part {
        offset: read.offset,
        length: read.length,
        revision: read.revision.as_deref(),
    };
    let now = std::time::Instant::now();
    lifetime
        .while_open(|| match &read.source {
            vvorkflow_protocol::CopySource::Entry { worktree, path } => {
                admitted(engine, admission, || {
                    let file = CopyFile::Entry { worktree, path };
                    engine.read_copy_range(file, part(), generation)
                })
            }
            vvorkflow_protocol::CopySource::Loose { token } => {
                let file = loose.file(token, engine, now).ok_or_else(loose_gone)?;
                admitted(engine, admission, || {
                    engine.read_copy_range(CopyFile::Loose(&file), part(), generation)
                })
            }
        })
        .unwrap_or_else(|| {
            let message = "The connection ended.".to_owned();
            Err(refusal(ErrorCode::FailedPrecondition, message))
        })
}

/// The error of a token of a loose file that no longer holds.
fn loose_gone() -> EngineError {
    refusal(
        ErrorCode::NotFound,
        "The file of this link changed, or the link is too old. Point at the link again."
            .to_owned(),
    )
}

/// The error of a token of a tab that no longer holds.
fn tab_gone() -> EngineError {
    refusal(
        ErrorCode::NotFound,
        "This tab no longer reaches its file: the file moved, another file replaced it, or the engine started again. Open it again from the terminal."
            .to_owned(),
    )
}
