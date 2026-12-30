//! The requests of the workspaces and the watches of their worktrees.

use std::sync::Arc;
use vvorkflow_protocol::locks;

use vvorkflow_engine::Engine;
use vvorkflow_protocol::{
    Done, EngineError, ForgetWorkspace, OpenWorkspace, Request, Response, WatchWorktree,
    WorktreeRef, WriteWorkspace,
};

use super::dispatch::{Handled, Reader};
use super::{admitted, engine, stopped};

/// The key and the version of the workspace that the connection opened
/// last: earlier protocol 12 clients do not echo the version they opened.
pub(super) type LastOpen = Option<(String, Option<String>)>;

/// A request of a workspace, or of the watch of a worktree.
pub(super) enum WorkspaceWork {
    Watch(WatchWorktree),
    Unwatch(WorktreeRef),
    Open(OpenWorkspace),
    Resume(vvorkflow_protocol::ResumeWorkspace),
    Write(WriteWorkspace),
    Forget(ForgetWorkspace),
}

impl WorkspaceWork {
    /// Whether the request takes a place of the open requests: the end of a
    /// watch runs on the reader.
    pub(super) fn takes_place(&self) -> bool {
        match self {
            WorkspaceWork::Unwatch(_) => false,
            WorkspaceWork::Watch(_)
            | WorkspaceWork::Resume(_)
            | WorkspaceWork::Open(_)
            | WorkspaceWork::Write(_)
            | WorkspaceWork::Forget(_) => true,
        }
    }
}

pub(super) async fn handle(reader: &mut Reader<'_>, id: u64, work: WorkspaceWork) -> Handled {
    let (shared, attached) = (reader.shared, reader.attached);
    let engine = Arc::clone(&shared.engine);
    let (remote, admission) = (attached.remote, attached.admission);
    match work {
        WorkspaceWork::Unwatch(target) => {
            let value = if remote.is_some() {
                let request = Request::UnwatchWorktree(target.clone());
                engine.refuse_outside_projects(&request)
            } else {
                Ok(())
            }
            .map(|()| {
                engine.unwatch_worktree(&target.worktree, attached.client);
                Response::Done(Done {})
            });
            reader.answer(id, value).await
        }
        // A watch starts on a blocking thread too: it reads the git status
        // and the folders of the worktree.
        WorkspaceWork::Watch(target) => {
            let (client, wake) = (attached.client, attached.waker());
            let lifetime = attached.lifetime.clone();
            reader.on_worker(id, move || {
                admitted(&engine, admission, || {
                    if remote.is_some() {
                        engine.refuse_outside_projects(&Request::WatchWorktree(target.clone()))?;
                    }
                    // A watch registers only while the connection is open;
                    // the engine refuses one after a contraction.
                    lifetime
                        .watch_while_open(|| engine.watch_worktree(&target, client, wake))
                        .unwrap_or_else(|| {
                            let message = "The connection ended.".to_owned();
                            Err(EngineError::failed(message))
                        })
                        .map(|()| Response::Done(Done {}))
                })
            })
        }
        WorkspaceWork::Resume(request) => super::resume::handle(reader, id, request),
        WorkspaceWork::Open(target) if target.watch == Some(true) => {
            reader.watching_workspace = true;
            let workspace = Arc::clone(&reader.workspace);
            let changed = Arc::clone(&reader.workspace_changed);
            reader.on_worker(id, move || {
                admitted(&engine, admission, || {
                    locks::lock(&workspace)
                        .read(&engine, target, remote.is_some(), move || {
                            changed.notify_one()
                        })
                        .map(Response::Workspace)
                })
            })
        }
        WorkspaceWork::Open(open) => remembered(reader, id, |_| Request::OpenWorkspace(open)),
        WorkspaceWork::Write(mut write) => remembered(reader, id, move |last| {
            if write.expected_version.is_none()
                && let Some((key, version)) = last
                && key == &write.path
            {
                write.expected_version.clone_from(version);
            }
            Request::WriteWorkspace(write)
        }),
        WorkspaceWork::Forget(forget) => {
            let earlier = crate::router::SessionRouter::earlier(shared);
            let ide = Arc::clone(&shared.ide);
            reader.spawn(id, async move {
                forget_workspace(engine, &ide, earlier, forget, admission).await
            })
        }
    }
}

/// Answers an open or a write of a workspace, and keeps the version of the
/// workspace that the connection opened last, which a write of an earlier
/// protocol 12 client that does not echo it gets.
fn remembered(
    reader: &mut Reader<'_>,
    id: u64,
    request: impl FnOnce(&LastOpen) -> Request + Send + 'static,
) -> Handled {
    let engine = Arc::clone(&reader.shared.engine);
    let last_open = Arc::clone(&reader.last_open);
    let attached = reader.attached;
    let (remote, admission, grant) = (attached.remote, attached.admission, attached.grant());
    reader.on_worker(id, move || {
        let mut last = locks::lock(&last_open);
        let request = request(&last);
        let response = engine::answer(&engine, request, remote, admission, &grant)?;
        if let Response::Workspace(current) = &response {
            *last = Some((current.key.clone(), current.version.clone()));
        }
        Ok(response)
    })
}

/// A part of a request that a blocking thread runs on the engine.
type EngineWork = dyn FnOnce(&Engine) -> Result<(), EngineError> + Send;

/// Takes a workspace out of the recent workspaces of the engine, after the
/// checks that only the engine process can do: no workbench shows it, and no
/// terminal of an earlier engine runs in it. The engine checks its own
/// terminals and drafts. A remote client gets no answer about a workspace
/// out of its reach.
async fn forget_workspace(
    engine: Arc<Engine>,
    ide: &crate::ide::Ide,
    earlier: Option<crate::router::SessionRouter>,
    forget: vvorkflow_protocol::ForgetWorkspace,
    admission: Option<vvorkflow_engine::Admission>,
) -> Result<Response, EngineError> {
    // The check and the commit run on their threads under the admission of
    // the connection.
    let blocking = |work: Box<EngineWork>| {
        let engine = Arc::clone(&engine);
        async move {
            tokio::task::spawn_blocking(move || admitted(&engine, admission, || work(&engine)))
                .await
                .unwrap_or_else(|error| Err(stopped(error)))
        }
    };
    if admission.is_some() {
        let request = Request::ForgetWorkspace(forget.clone());
        blocking(Box::new(move |engine| {
            engine.refuse_outside_projects(&request)
        }))
        .await?;
    }
    let refused = |message: &str| Err(EngineError::failed(message));
    if ide.watched(&forget.key) {
        return refused("A workbench shows this workspace.");
    }
    if let Some(router) = earlier
        && router
            .list_sessions(Vec::new())
            .await
            .iter()
            .any(|info| info.workspace.as_deref() == Some(forget.key.as_str()))
    {
        return refused("A terminal of this workspace runs.");
    }
    blocking(Box::new(move |engine| engine.forget_workspace(forget))).await?;
    Ok(Response::Done(Done {}))
}
