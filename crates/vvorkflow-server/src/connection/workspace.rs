//! The requests of the workspaces and the watches of their worktrees.

use std::sync::Arc;

use vvorkflow_engine::Engine;
use vvorkflow_protocol::{Done, EngineError, ErrorCode, Request, Response};

use super::{admitted, refusal};

/// A part of a request that a blocking thread runs on the engine.
type EngineWork = dyn FnOnce(&Engine) -> Result<(), EngineError> + Send;

/// Takes a workspace out of the recent workspaces of the engine, after the
/// checks that only the engine process can do: no workbench shows it, and no
/// terminal of an earlier engine runs in it. The engine checks its own
/// terminals and drafts. A remote client gets no answer about a workspace
/// out of its reach.
pub(super) async fn forget_workspace(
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
                .unwrap_or_else(|error| {
                    let message = format!("The request stopped: {error}");
                    Err(refusal(ErrorCode::FailedPrecondition, message))
                })
        }
    };
    if admission.is_some() {
        let request = Request::ForgetWorkspace(forget.clone());
        blocking(Box::new(move |engine| {
            engine.refuse_outside_projects(&request)
        }))
        .await?;
    }
    let refused = |message: &str| Err(refusal(ErrorCode::FailedPrecondition, message.into()));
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
