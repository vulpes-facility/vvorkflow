//! The requests of files outside the worktrees and of copies of files: the
//! locate of an entry, the tabs of loose files, and the parts of a copy.

use vvorkflow_engine::Engine;
use vvorkflow_protocol::{Done, EngineError, ErrorCode, Request, Response};

use super::{Lifetime, admitted, refusal};

/// The answer of `entry.resolveLoose` for the loose file of a token, or
/// the error of a token that no longer holds.
pub(super) fn loose_entry(
    file: Option<vvorkflow_engine::locate::LooseFile>,
) -> Result<Response, EngineError> {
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
pub(super) fn loose_tab(
    engine: &Engine,
    loose: &crate::loose::LooseFiles,
    request: Request,
    now: std::time::Instant,
) -> Result<Response, EngineError> {
    let done = Response::Done(Done {});
    match request {
        Request::OpenLoose(open) => {
            loose
                .open(&open.token, engine, now)
                .ok_or_else(loose_gone)?;
            Ok(done)
        }
        Request::CloseLoose(close) => {
            loose.end(&close.token);
            Ok(done)
        }
        Request::ReadLoose(read) => {
            let file = loose
                .opened(&read.token, engine, now)
                .ok_or_else(tab_gone)?;
            Ok(Response::Text(engine.read_loose(&file)?))
        }
        Request::WriteLoose(write) => {
            let file = loose
                .opened(&write.token, engine, now)
                .ok_or_else(tab_gone)?;
            let version = engine.write_loose(&file, &write.text, &write.expected)?;
            Ok(Response::Version(version))
        }
        Request::CreateLoose(create) => {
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
        _ => Err(refusal(
            ErrorCode::InvalidArgument,
            "This is no request of a loose file.".to_owned(),
        )),
    }
}

/// A part of a file for a copy on the computer of the client. Each part
/// commits only while the connection is active, under its admission, as an
/// open does; a loose file only while its token holds.
pub(super) fn copy_range(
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
pub(super) fn loose_gone() -> EngineError {
    refusal(
        ErrorCode::NotFound,
        "The file of this link changed, or the link is too old. Point at the link again."
            .to_owned(),
    )
}

/// The error of a token of a tab that no longer holds.
pub(super) fn tab_gone() -> EngineError {
    refusal(
        ErrorCode::NotFound,
        "This tab no longer reaches its file: the file moved, another file replaced it, or the engine started again. Open it again from the terminal."
            .to_owned(),
    )
}
