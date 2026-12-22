//! The text searches and the Quick Open lists of a connection
//! (`docs/architecture/tools.md`, "Search"). A search runs on a worker, and
//! keeps the matches that it finds until the client asks for the next page,
//! so the client sees the first matches before the search ends. A
//! connection has one search: a new one, `search.cancel`, the end of the
//! connection, and [`IDLE`] with no request for a page stop it. A new Quick
//! Open list, and the end of the connection, stop the list before it.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Duration;

use tokio::sync::Notify;
use tokio::time::Instant;
use vvorkflow_protocol::{EngineError, SearchMatch, SearchResult};

/// A page with matches waits this long after the page before it, so that
/// the matches of many small files come in a few pages.
pub(crate) const PAGE: Duration = Duration::from_millis(100);

/// A search that no client asks a page of for this long stops, so that a
/// view that left it leaves no work.
pub(crate) const IDLE: Duration = Duration::from_secs(30);

/// One search of a connection.
pub(crate) struct TextSearch {
    id: u32,
    /// Set to stop the search.
    pub(crate) stop: AtomicBool,
    state: Mutex<State>,
    changed: Notify,
}

struct State {
    /// The matches that no page took yet. The limit of the matches of a
    /// search bounds them.
    matches: Vec<SearchMatch>,
    /// Whether the search stopped before the end, or its error, when it
    /// ended.
    end: Option<Result<bool, EngineError>>,
    /// The answer of the page before, or the start of the search.
    last: Instant,
    /// The requests for a page that wait.
    pulling: usize,
}

/// A request for a page while it waits.
struct Pulling<'a>(&'a TextSearch);

impl Drop for Pulling<'_> {
    fn drop(&mut self) {
        let mut state = self.0.state();
        state.pulling -= 1;
        state.last = Instant::now();
    }
}

impl TextSearch {
    fn new(id: u32) -> Self {
        Self {
            id,
            stop: AtomicBool::new(false),
            state: Mutex::new(State {
                matches: Vec::new(),
                end: None,
                last: Instant::now(),
                pulling: 0,
            }),
            changed: Notify::new(),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .expect("the state of a search is never poisoned")
    }

    /// Keeps the matches of a file for the next page.
    pub(crate) fn found(&self, matches: Vec<SearchMatch>) {
        self.state().matches.extend(matches);
        self.changed.notify_waiters();
    }

    /// Keeps the end of the search for the next page.
    pub(crate) fn end(&self, end: Result<bool, EngineError>) {
        self.state().end = Some(end);
        self.changed.notify_waiters();
    }

    /// The next page: the matches since the page before, when the search
    /// ended, or when it has matches and [`PAGE`] passed since that page.
    pub(crate) async fn page(&self) -> Result<SearchResult, EngineError> {
        self.state().pulling += 1;
        let _pulling = Pulling(self);
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            let wait = {
                let mut state = self.state();
                let since = state.last.elapsed();
                let ready = match &state.end {
                    Some(end) => Some((true, end.clone()?)),
                    None if !state.matches.is_empty() && since >= PAGE => Some((false, false)),
                    None => None,
                };
                if let Some((done, truncated)) = ready {
                    state.last = Instant::now();
                    return Ok(SearchResult {
                        search: self.id,
                        matches: std::mem::take(&mut state.matches),
                        done,
                        truncated,
                    });
                }
                (!state.matches.is_empty()).then(|| PAGE - since)
            };
            match wait {
                Some(wait) => {
                    let _ = tokio::time::timeout(wait, changed).await;
                }
                None => changed.await,
            }
        }
    }

    /// Stops the search after [`IDLE`] with no request for a page. Returns
    /// when the search ends, stops, or is gone. It holds the search only
    /// while it looks at it, so that the matches of a search that ended or
    /// that a connection dropped go at once.
    pub(crate) async fn stop_when_idle(search: Weak<TextSearch>) {
        loop {
            let wake = {
                let Some(search) = search.upgrade() else {
                    return;
                };
                let state = search.state();
                if state.end.is_some() {
                    return;
                }
                if state.pulling > 0 {
                    Instant::now() + IDLE
                } else if state.last.elapsed() >= IDLE {
                    search.stop.store(true, Ordering::Relaxed);
                    return;
                } else {
                    state.last + IDLE
                }
            };
            tokio::time::sleep_until(wake).await;
        }
    }
}

/// The search and the Quick Open list of a connection.
#[derive(Default)]
pub(crate) struct Searches {
    count: u32,
    current: Option<Arc<TextSearch>>,
    /// The stop of the Quick Open list that runs.
    listing: Option<Arc<AtomicBool>>,
}

impl Searches {
    /// The stop of a new Quick Open list, which stops the list before it.
    pub(crate) fn list(&mut self) -> Arc<AtomicBool> {
        let stop = Arc::new(AtomicBool::new(false));
        if let Some(before) = self.listing.replace(Arc::clone(&stop)) {
            before.store(true, Ordering::Relaxed);
        }
        stop
    }

    /// A new search, which stops the search before it.
    pub(crate) fn start(&mut self) -> Arc<TextSearch> {
        self.stop_current();
        self.count = self.count.wrapping_add(1);
        let search = Arc::new(TextSearch::new(self.count));
        self.current = Some(Arc::clone(&search));
        search
    }

    /// The search with this id, if it is the search of the connection.
    pub(crate) fn get(&self, id: u32) -> Option<Arc<TextSearch>> {
        self.current
            .as_ref()
            .filter(|search| search.id == id)
            .map(Arc::clone)
    }

    /// Stops the search with this id, if it is the search of the connection.
    pub(crate) fn stop(&mut self, id: u32) {
        if self.get(id).is_some() {
            self.stop_current();
        }
    }

    fn stop_current(&mut self) {
        if let Some(search) = self.current.take() {
            search.stop.store(true, Ordering::Relaxed);
        }
    }
}

impl Drop for Searches {
    fn drop(&mut self) {
        self.stop_current();
        if let Some(listing) = &self.listing {
            listing.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(path: &str) -> SearchMatch {
        SearchMatch {
            version: String::new(),
            path: path.into(),
            line: 1,
            column: 0,
            preview: String::new(),
            start: 0,
            length: 1,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_page_waits_a_moment_for_more_matches_and_takes_each_one_once() {
        let search = TextSearch::new(7);
        search.found(vec![found("a")]);
        let start = Instant::now();
        let page = search.page().await.unwrap();
        assert!(start.elapsed() >= PAGE);
        assert_eq!((page.search, page.matches.len(), page.done), (7, 1, false));
        // The end comes at once, with the matches before it.
        search.found(vec![found("b")]);
        search.end(Ok(false));
        let start = Instant::now();
        let page = search.page().await.unwrap();
        assert_eq!(start.elapsed(), Duration::ZERO);
        assert_eq!(page.matches, [found("b")]);
        assert_eq!((page.done, page.truncated), (true, false));
    }

    #[tokio::test(start_paused = true)]
    async fn a_search_that_no_client_pulls_stops_and_a_waiting_page_keeps_it() {
        let search = Arc::new(TextSearch::new(1));
        let idle = tokio::spawn(TextSearch::stop_when_idle(Arc::downgrade(&search)));
        // A page waits for 40 seconds, with no match.
        let waiting = tokio::spawn({
            let search = Arc::clone(&search);
            async move { search.page().await }
        });
        tokio::time::sleep(Duration::from_secs(40)).await;
        assert!(!search.stop.load(Ordering::Relaxed));
        search.found(vec![found("a")]);
        assert_eq!(waiting.await.unwrap().unwrap().matches.len(), 1);
        // Then no client asks for 30 seconds.
        tokio::time::sleep(IDLE - Duration::from_secs(1)).await;
        assert!(!search.stop.load(Ordering::Relaxed));
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(search.stop.load(Ordering::Relaxed));
        idle.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn the_idle_timer_keeps_no_search_that_ended_or_that_its_owner_dropped() {
        let search = Arc::new(TextSearch::new(1));
        let gone = Arc::downgrade(&search);
        let idle = tokio::spawn(TextSearch::stop_when_idle(Arc::downgrade(&search)));
        tokio::time::sleep(Duration::from_secs(1)).await;
        search.found(vec![found("a")]);
        search.end(Ok(false));
        drop(search);
        // The matches go at once, while the timer still sleeps.
        assert!(gone.upgrade().is_none());
        tokio::time::sleep(IDLE).await;
        idle.await.unwrap();
    }

    #[tokio::test]
    async fn a_page_with_no_match_waits_for_the_end_with_its_error() {
        let search = Arc::new(TextSearch::new(1));
        let waiting = tokio::spawn({
            let search = Arc::clone(&search);
            async move { search.page().await }
        });
        tokio::task::yield_now().await;
        search.end(Err(EngineError {
            code: vvorkflow_protocol::ErrorCode::InvalidArgument,
            message: "The query is not valid.".into(),
        }));
        let refused = waiting.await.unwrap().unwrap_err();
        assert_eq!(refused.message, "The query is not valid.");
    }

    #[test]
    fn a_new_search_or_list_and_the_end_of_the_connection_stop_the_one_before() {
        let mut searches = Searches::default();
        let first = searches.start();
        let second = searches.start();
        assert!(first.stop.load(Ordering::Relaxed));
        assert!(searches.get(first.id).is_none());
        // A late `search.cancel` of the first search leaves the second one.
        searches.stop(first.id);
        assert!(!second.stop.load(Ordering::Relaxed));
        assert!(searches.get(second.id).is_some());
        // A new Quick Open list stops the one before, and only that one.
        let (older, newer) = (searches.list(), searches.list());
        assert!(older.load(Ordering::Relaxed) && !newer.load(Ordering::Relaxed));
        assert!(!second.stop.load(Ordering::Relaxed));
        drop(searches);
        assert!(second.stop.load(Ordering::Relaxed));
        assert!(newer.load(Ordering::Relaxed));
    }
}
