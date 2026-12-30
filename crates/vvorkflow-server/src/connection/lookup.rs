//! The lookup of the paths of one `entry.locate`
//! (`docs/architecture/files.md`, "Paths of links"), on blocking threads of
//! its own, so that a file system that does not answer holds no worker of the
//! other requests. The paths share the time of the request: when it ends,
//! each path that has its place keeps it, and each other one is late.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::task::JoinSet;
use vvorkflow_engine::Engine;
use vvorkflow_protocol::{EngineError, LocateEntry, Located, Location, locks};

use super::{admitted, stopped};
use crate::loose::{Holder, Issue, LooseFiles};

/// The time in which a request answers.
const TIME: Duration = Duration::from_secs(2);

/// The time after which one path takes so long that a second thread takes the
/// paths that are left, when the pool has a place for it.
const SLOW: Duration = Duration::from_millis(500);

/// The places that the threads of a request found.
struct Progress {
    /// The next path that no thread took.
    next: usize,
    found: Vec<Option<Location>>,
    /// The request has its answer.
    answered: bool,
}

pub(super) struct Lookup {
    engine: Arc<Engine>,
    loose: Arc<LooseFiles>,
    holder: Holder,
    request: LocateEntry,
    progress: Mutex<Progress>,
}

impl Lookup {
    pub(super) fn new(
        engine: Arc<Engine>,
        loose: Arc<LooseFiles>,
        holder: Holder,
        request: LocateEntry,
    ) -> Arc<Lookup> {
        let progress = Mutex::new(Progress {
            next: 0,
            found: vec![None; request.paths.len()],
            answered: false,
        });
        Arc::new(Lookup {
            engine,
            loose,
            holder,
            request,
            progress,
        })
    }

    /// The place of each path, on at most two threads, each with a place of
    /// `pool`.
    pub(super) async fn answer(
        self: Arc<Self>,
        pool: Arc<Semaphore>,
    ) -> Result<Located, EngineError> {
        let mut threads = JoinSet::new();
        let in_time = tokio::time::timeout(TIME, async {
            self.start(&mut threads, pool.clone().acquire_owned().await);
            let more = async {
                tokio::time::sleep(SLOW).await;
                pool.acquire_owned().await
            };
            tokio::pin!(more);
            let mut alone = true;
            loop {
                tokio::select! {
                    ended = threads.join_next() => match ended {
                        Some(ended) => ended.map_err(stopped)??,
                        None => return Ok(()),
                    },
                    place = &mut more, if alone => {
                        alone = false;
                        self.start(&mut threads, place);
                    }
                }
            }
        });
        in_time.await.unwrap_or(Ok(()))?;
        Ok(self.take())
    }

    /// Starts a thread that keeps `place` until it ends, also when nobody
    /// waits for it. A pool that is closed has no place, because the engine
    /// stops.
    fn start(
        self: &Arc<Self>,
        threads: &mut JoinSet<Result<(), EngineError>>,
        place: Result<OwnedSemaphorePermit, tokio::sync::AcquireError>,
    ) {
        if let Ok(place) = place {
            let lookup = Arc::clone(self);
            threads.spawn_blocking(move || {
                let _place = place;
                lookup.run()
            });
        }
    }

    /// Finds the paths that are left, until the request has its answer.
    fn run(&self) -> Result<(), EngineError> {
        let issue = Issue {
            engine: &self.engine,
            holder: self.holder.clone(),
            now: std::time::Instant::now(),
        };
        let next = std::iter::from_fn(|| self.next());
        admitted(&self.engine, self.holder.admission, || {
            let grant = Some(&*self.holder.grant);
            self.engine
                .locate_each(&self.request, grant, next, |index, location| {
                    self.put(index, || self.loose.answer(location, &issue));
                })
        })
    }

    fn next(&self) -> Option<usize> {
        let mut progress = locks::lock(&self.progress);
        let next = progress.next;
        if progress.answered || next == progress.found.len() {
            return None;
        }
        progress.next += 1;
        Some(next)
    }

    /// Keeps the place of a path. After the answer of the request nobody gets
    /// it, so a file then gets no token, which would end the oldest one.
    fn put(&self, index: usize, place: impl FnOnce() -> Location) {
        let mut progress = locks::lock(&self.progress);
        if !progress.answered {
            progress.found[index] = Some(place());
        }
    }

    fn take(&self) -> Located {
        let mut progress = locks::lock(&self.progress);
        progress.answered = true;
        let found = std::mem::take(&mut progress.found);
        let located = found
            .into_iter()
            .map(|place| place.unwrap_or(Location::Late));
        Located {
            located: located.collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_protocol::LocateBase;

    #[test]
    fn a_path_that_is_found_after_the_answer_gets_no_token() {
        struct Local;
        impl vvorkflow_engine::Grant for Local {
            fn terminal(&self) -> bool {
                true
            }
            fn holds(&self) -> bool {
                true
            }
        }
        let root = tempfile::tempdir().unwrap();
        let request = LocateEntry {
            base: LocateBase::Terminal {
                reported: None,
                session: None,
                started: None,
            },
            paths: vec!["a.md".into(), "b.md".into(), "c.md".into()],
            worktrees: Vec::new(),
            outside: true,
        };
        let holder = Holder {
            admission: None,
            grant: Arc::new(Local),
            worktrees: Vec::new(),
        };
        let engine = Arc::new(Engine::new(root.path()).unwrap());
        let lookup = Lookup::new(engine, Arc::default(), holder, request);
        assert_eq!((lookup.next(), lookup.next()), (Some(0), Some(1)));
        lookup.put(1, || Location::None);
        let located = lookup.take().located;
        assert_eq!(located, [Location::Late, Location::None, Location::Late]);
        lookup.put(0, || panic!("nobody gets this token"));
        assert_eq!(lookup.next(), None);
    }
}
