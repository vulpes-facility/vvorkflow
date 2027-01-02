//! The watch of the IDE events of a workspace, which the reader sends until
//! the connection ends or watches again.

use std::sync::Arc;

use vvorkflow_protocol::{Done, Request, Response, WatchIde};

use super::dispatch::{Handled, Reader};
use super::{admitted, stopped};

pub(super) async fn handle(reader: &mut Reader<'_>, id: u64, watch: WatchIde) -> Handled {
    let (shared, attached) = (reader.shared, reader.attached);
    if watch.workspace.is_none() {
        // A watch of no workspace ends the watch of the connection. The
        // window shows no workspace then, so the watch of its workspace file
        // ends too, and no longer holds the folder of the file. An open that
        // still runs keeps the old watch until it ends.
        reader.ide = None;
        reader.workspace = Arc::default();
        reader.watching_workspace = false;
        return reader.answer(id, Ok(Response::Done(Done {}))).await;
    }
    // The check of a remote client resolves the path of the workspace: it
    // runs on a blocking thread under the admission of the connection, as the
    // other checks do, and the reader waits for it so that the next request
    // sees the watch.
    let value = if attached.remote.is_some() {
        let request = Request::WatchIde(watch.clone());
        let (engine, admission) = (Arc::clone(&shared.engine), attached.admission);
        tokio::task::spawn_blocking(move || {
            admitted(&engine, admission, || {
                engine.refuse_outside_projects(&request)
            })
        })
        .await
        .unwrap_or_else(|error| Err(stopped(error)))
    } else {
        Ok(())
    }
    .map(|()| {
        // A peer gets `session.created` only with the terminal grant; a
        // local client has each grant.
        let terminal = attached
            .permissions
            .as_ref()
            .is_none_or(|rights| rights.0.contains(&crate::Permission::Terminal));
        let scope = crate::ide::IdeScope {
            workspace: watch.workspace.unwrap_or_default(),
            terminal,
        };
        reader.ide = Some(shared.ide.watch(scope));
        Response::Done(Done {})
    });
    reader.answer(id, value).await
}
