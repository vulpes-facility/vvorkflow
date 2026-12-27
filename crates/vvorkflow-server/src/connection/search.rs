//! The searches of a connection: the list of files, and the text searches
//! whose pages the client reads.

use std::sync::Arc;

use tokio::sync::Semaphore;
use vvorkflow_protocol::{ErrorCode, Request};

use super::{Attached, admitted, refusal};

/// Runs a search on a worker, out of the requests of the connection, so
/// that the search does not take the place of a request while the client
/// reads its pages.
pub(super) fn run_search(
    engine: &Arc<vvorkflow_engine::Engine>,
    workers: &Arc<Semaphore>,
    attached: &Attached,
    text: vvorkflow_protocol::SearchText,
    search: &Arc<crate::search::TextSearch>,
) {
    let (engine, workers) = (Arc::clone(engine), Arc::clone(workers));
    let (remote, admission) = (attached.remote.is_some(), attached.admission);
    let search = Arc::clone(search);
    tokio::spawn(crate::search::TextSearch::stop_when_idle(Arc::downgrade(
        &search,
    )));
    tokio::spawn(async move {
        let Ok(worker) = workers.acquire_owned().await else {
            let message = "The engine stops.".to_owned();
            search.end(Err(refusal(ErrorCode::FailedPrecondition, message)));
            return;
        };
        let searching = Arc::clone(&search);
        let end = tokio::task::spawn_blocking(move || {
            let _worker = worker;
            admitted(&engine, admission, || {
                if remote {
                    let request = Request::SearchText(text.clone());
                    engine.refuse_outside_projects(&request)?;
                }
                engine.search_text(&text, &searching.stop, |found| searching.found(found))
            })
        })
        .await
        .unwrap_or_else(|error| {
            let message = format!("The request stopped: {error}");
            Err(refusal(ErrorCode::FailedPrecondition, message))
        });
        search.end(end);
    });
}
