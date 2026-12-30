//! The requests of files outside the worktrees and of copies of files: the
//! locate of an entry, the tabs of loose files, and the parts of a copy.

use std::sync::Arc;

use vvorkflow_engine::Engine;
use vvorkflow_engine::locate::LooseFile;
use vvorkflow_protocol::{
    CreateLoose, Done, EngineError, LocateEntry, Located, LooseRef, ReadCopyRange, Request,
    ResolveLoose, Response, WriteLoose,
};

use super::dispatch::{Handled, Reader};
use super::{Lifetime, admitted};
use crate::loose::Holder;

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
    /// Whether the request changes a file, which only the local app does.
    fn changes(&self) -> bool {
        matches!(self, LooseTab::Write(_) | LooseTab::Create(_))
    }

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
    let grant = Arc::new(attached.grant());
    let remote = attached.remote.is_some();
    match work {
        FileWork::Locate(locate) => reader.on_lookup(id, move || {
            let found = admitted(&engine, admission, || {
                engine.locate_entries(&locate, Some(&*grant))
            })?;
            let issue = crate::loose::Issue {
                engine: &engine,
                holder: Holder {
                    admission,
                    grant,
                    worktrees: locate.worktrees,
                },
                now: std::time::Instant::now(),
            };
            let answer = |location| loose.answer(location, &issue);
            let located = found.into_iter().map(answer).collect();
            Ok(Response::Located(Located { located }))
        }),
        FileWork::Resolve(resolve) if remote => {
            let request = Request::ResolveLoose(resolve);
            let value = engine.refuse_outside_projects(&request);
            reader
                .answer(id, value.map(|()| Response::Done(Done {})))
                .await
        }
        FileWork::Resolve(resolve) => reader.on_worker(id, move || {
            let now = std::time::Instant::now();
            let file = loose
                .file(&resolve.token, &engine, now)
                .ok_or_else(loose_gone)?;
            commit(&lifetime, || Ok(loose_entry(file)))
        }),
        // A remote tab only reads a file outside the worktrees.
        FileWork::Tab(tab) if remote && tab.changes() => {
            let value = engine.refuse_outside_projects(&tab.into_request());
            reader
                .answer(id, value.map(|()| Response::Done(Done {})))
                .await
        }
        FileWork::Tab(tab) => reader.on_worker(id, move || {
            let holder = Holder {
                admission,
                grant,
                worktrees: Vec::new(),
            };
            loose_tab(&engine, &loose, &lifetime, tab, holder)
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

/// Runs the use of a file only while the connection is active, because the
/// cleanup of a connection runs after its end. The lookup of a token comes
/// before it, so a slow one does not hold the other requests.
fn commit<T>(
    lifetime: &Lifetime,
    run: impl FnOnce() -> Result<T, EngineError>,
) -> Result<T, EngineError> {
    lifetime
        .while_open(run)
        .unwrap_or_else(|| Err(EngineError::failed("The connection ended.")))
}

/// The path of the loose file of a token.
fn loose_entry(file: LooseFile) -> Response {
    Response::Entry(vvorkflow_protocol::ResolvedEntry {
        path: file.path.as_str().to_owned(),
        kind: vvorkflow_protocol::EntryKind::File,
    })
}

/// The answer of a request of a tab of a loose file
/// (`docs/architecture/files.md`, "Files outside the worktrees"): the open
/// and the close of its token, and the read and the write of its text, only
/// through a token that the tab opened. `holder` is the client, which knows
/// no worktree for this request.
fn loose_tab(
    engine: &Engine,
    loose: &crate::loose::LooseFiles,
    lifetime: &Lifetime,
    tab: LooseTab,
    holder: Holder,
) -> Result<Response, EngineError> {
    let now = std::time::Instant::now();
    match tab {
        LooseTab::Open(open) => {
            let file = loose.open(&open.token, engine, now);
            Ok(loose_entry(file.ok_or_else(loose_gone)?))
        }
        LooseTab::Close(close) => {
            loose.end(&close.token);
            Ok(Response::Done(Done {}))
        }
        LooseTab::Read(read) => {
            let file = loose.opened(&read.token, engine, now);
            let file = file.ok_or_else(tab_gone)?;
            commit(lifetime, || {
                admitted(engine, holder.admission, || engine.read_loose(&file))
            })
            .map(Response::Text)
        }
        LooseTab::Write(write) => {
            let file = loose.opened(&write.token, engine, now);
            let file = file.ok_or_else(tab_gone)?;
            commit(lifetime, || {
                engine.write_loose(&file, &write.text, &write.expected)
            })
            .map(Response::Version)
        }
        LooseTab::Create(create) => commit(lifetime, || {
            let (file, version) =
                engine.create_loose(&create.path, &create.text, &create.worktrees)?;
            let name = file.name.clone();
            let holder = Holder {
                worktrees: create.worktrees,
                ..holder
            };
            let token = loose
                .keep_created(file, holder, now)
                .ok_or_else(|| EngineError::failed("The connection ended."))?;
            Ok(Response::LooseCreated(vvorkflow_protocol::LooseCreated {
                token,
                name,
                version: version.version,
            }))
        }),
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
    let found;
    let file = match &read.source {
        vvorkflow_protocol::CopySource::Entry { worktree, path } => {
            CopyFile::Entry { worktree, path }
        }
        vvorkflow_protocol::CopySource::Loose { token } => {
            let now = std::time::Instant::now();
            found = loose.file(token, engine, now).ok_or_else(loose_gone)?;
            CopyFile::Loose(&found)
        }
    };
    commit(lifetime, || {
        admitted(engine, admission, || {
            engine.read_copy_range(file, part(), generation)
        })
    })
}

/// The error of a token of a loose file that no longer holds.
fn loose_gone() -> EngineError {
    EngineError::not_found(
        "The file of this link changed, or the link is too old. Point at the link again.",
    )
}

/// The error of a token of a tab that no longer holds.
fn tab_gone() -> EngineError {
    EngineError::not_found(
        "This tab no longer reaches its file: the file moved, another file replaced it, or the engine started again. Open it again from the terminal.",
    )
}
