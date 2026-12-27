//! The searches of a connection: the list of files, and the text searches
//! whose pages the client reads.

use std::sync::Arc;

use tokio::sync::Semaphore;
use vvorkflow_protocol::{Done, ErrorCode, Request, Response, SearchFiles, SearchRef, SearchText};

use super::dispatch::{Handled, Reader};
use super::{Attached, admitted, refusal, stopped};

/// A request of a search.
pub(super) enum SearchWork {
    Files(SearchFiles),
    Text(SearchText),
    More(SearchRef),
    Cancel(SearchRef),
}

pub(super) async fn handle(reader: &mut Reader<'_>, id: u64, work: SearchWork) -> Handled {
    let (shared, attached) = (reader.shared, reader.attached);
    match work {
        SearchWork::Files(files) => {
            let stop = reader.searches.list();
            let engine = Arc::clone(&shared.engine);
            let (remote, admission) = (attached.remote.is_some(), attached.admission);
            reader.on_worker(id, move || {
                admitted(&engine, admission, || {
                    if remote {
                        let request = Request::SearchFiles(files.clone());
                        engine.refuse_outside_projects(&request)?;
                    }
                    engine.search_files(&files, &stop)
                })
                .map(Response::FileMatches)
            })
        }
        SearchWork::Text(text) => {
            let search = reader.searches.start();
            run_search(&shared.engine, &shared.workers, attached, text, &search);
            page(reader, id, search)
        }
        SearchWork::More(more) => match reader.searches.get(more.search) {
            Some(search) => page(reader, id, search),
            None => {
                let message = "The search ended.".to_owned();
                reader
                    .answer(id, Err(refusal(ErrorCode::NotFound, message)))
                    .await
            }
        },
        SearchWork::Cancel(cancel) => {
            reader.searches.stop(cancel.search);
            reader.answer(id, Ok(Response::Done(Done {}))).await
        }
    }
}

/// Answers with the next page of a text search, when it has one.
fn page(reader: &mut Reader<'_>, id: u64, search: Arc<crate::search::TextSearch>) -> Handled {
    reader.spawn(id, async move { search.page().await.map(Response::Search) })
}

/// Runs a search on a worker, out of the requests of the connection, so
/// that the search does not take the place of a request while the client
/// reads its pages.
fn run_search(
    engine: &Arc<vvorkflow_engine::Engine>,
    workers: &Arc<Semaphore>,
    attached: &Attached,
    text: SearchText,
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
        .unwrap_or_else(|error| Err(stopped(error)));
        search.end(end);
    });
}
