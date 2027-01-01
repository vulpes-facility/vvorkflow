//! One desktop restoration request. A missing optional section must not
//! prevent a workspace from opening, or make its saved terminals look dead.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{StreamExt, stream};
use tokio::sync::Semaphore;
use tokio::time::timeout;
use vvorkflow_engine::{Admission, Engine, Grant};
use vvorkflow_protocol::{
    EngineError, ErrorCode, ListRecentWorkspaces, ListSessions, OpenFolder, OpenWorkspace, Request,
    Response, ResumeProject, ResumeProjects, ResumeSessions, ResumeTarget, ResumeWorkspace,
    Resumed, ResumedWorkspace, ServerMessage, Workspace, locks,
};

use super::dispatch::{Handled, Reader};
use super::workspace::LastOpen;
use super::{ConnectionGrant, Lifetime, engine, sessions, stopped};

const SECTION: Duration = Duration::from_secs(2);
const PARALLEL: usize = 4;

// Only a missing local path needs the session list before it can open.
// Ordinary project reads and the session list still run in parallel.
enum Attempt<T> {
    Ready(Option<T>),
    Missing { path: String, error: EngineError },
}

pub(super) fn handle(reader: &mut Reader<'_>, id: u64, request: ResumeWorkspace) -> Handled {
    let attached = reader.attached;
    let access = Access {
        engine: Arc::clone(&reader.shared.engine),
        workers: Arc::clone(&reader.shared.workers),
        remote: attached.remote,
        admission: attached.admission,
        grant: attached.grant(),
        lifetime: attached.lifetime.clone(),
    };
    let last = Arc::clone(&reader.last_open);
    // Queue in reader order, before another list or terminal operation.
    let sessions = session_list(reader, access.grant.terminal());
    reader.spawn(id, async move {
        let (opened, sessions) = tokio::join!(access.open(request, last), sessions);
        let opened = match opened? {
            Attempt::Ready(opened) => opened,
            Attempt::Missing { path, error } => {
                let running = matches!(&sessions, ResumeSessions::Listed { value }
                    if value.iter().any(|session| session.workspace.as_deref() == Some(&path)));
                let workspace = access
                    .worker(move |access| {
                        access
                            .engine
                            .recover_missing_folder(&path, running)?
                            .ok_or(error)
                    })
                    .await?;
                Some(ResumedWorkspace {
                    workspace,
                    projects: ResumeProjects::Entries {
                        entries: Vec::new(),
                    },
                })
            }
        };
        let result = Resumed { opened, sessions };
        // Like answer(), count bytes on the spawned task. Never queue
        // behind a repository that still holds the last blocking permit.
        let answer = bounded(id, result, crate::MAX_MESSAGE)?;
        access.check()?;
        Ok(Response::Resumed(answer))
    })
}

fn session_list(
    reader: &Reader<'_>,
    allowed: bool,
) -> impl Future<Output = ResumeSessions> + Send + 'static {
    enum Source {
        Local(Vec<vvorkflow_protocol::SessionInfo>),
        Routed(tokio::sync::oneshot::Receiver<Vec<vvorkflow_protocol::SessionInfo>>),
    }
    let list = allowed.then(|| {
        let own = sessions::local_sessions(
            reader,
            ListSessions {
                watch_ends: Some(true),
            },
        );
        match &reader.routing {
            Some(router) => Source::Routed(router.resume(own)),
            None => Source::Local(own),
        }
    });
    async move {
        match list {
            None => ResumeSessions::Failed {
                error: EngineError::denied("Device access denied."),
            },
            Some(Source::Local(value)) => ResumeSessions::Listed { value },
            Some(Source::Routed(receive)) => match timeout(SECTION, receive).await {
                Ok(Ok(value)) => ResumeSessions::Listed { value },
                _ => ResumeSessions::Failed {
                    error: EngineError::unavailable("The engine could not list all sessions."),
                },
            },
        }
    }
}

#[derive(Clone)]
struct Access {
    engine: Arc<Engine>,
    workers: Arc<Semaphore>,
    remote: Option<[u8; 32]>,
    admission: Option<Admission>,
    grant: ConnectionGrant,
    lifetime: Lifetime,
}

impl Access {
    fn check(&self) -> Result<(), EngineError> {
        if !self.grant.holds()
            || self
                .admission
                .is_some_and(|a| !self.engine.admission_holds(a))
        {
            return Err(EngineError::denied("Device access changed."));
        }
        self.lifetime
            .while_open(|| ())
            .ok_or_else(|| EngineError::unavailable("The connection ended."))
    }

    fn read(&self, request: Request) -> Result<Response, EngineError> {
        self.check()?;
        engine::answer(
            &self.engine,
            request,
            self.remote,
            self.admission,
            &self.grant,
        )
    }

    // A timed-out blocking call keeps its worker permit until it actually exits.
    async fn worker<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Self) -> Result<T, EngineError> + Send + 'static,
    ) -> Result<T, EngineError> {
        let permit = Arc::clone(&self.workers)
            .acquire_owned()
            .await
            .map_err(|_| EngineError::unavailable("The engine stopped."))?;
        let access = self.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            access.check()?;
            work(&access)
        })
        .await
        .map_err(stopped)?
    }

    fn workspace(
        &self,
        target: ResumeTarget,
        last: &Mutex<LastOpen>,
    ) -> Result<Attempt<Workspace>, EngineError> {
        let (path, approve, picked_folder_version) = match target {
            ResumeTarget::Last => {
                let Response::RecentWorkspaces(recent) =
                    self.read(Request::ListRecentWorkspaces(ListRecentWorkspaces {}))?
                else {
                    return Err(EngineError::failed("Unexpected reply to workspace.recent."));
                };
                let Some(entry) = recent.into_iter().next() else {
                    return Ok(Attempt::Ready(None));
                };
                (entry.key, None, None)
            }
            ResumeTarget::Path {
                path,
                approve,
                picked_folder_version,
            } => (path, approve, picked_folder_version),
        };
        let mut last = locks::lock(last);
        let local = self.remote.is_none() && picked_folder_version.is_none();
        let mut workspace = match self.read(Request::OpenWorkspace(OpenWorkspace {
            path: path.clone(),
            approve,
            picked_folder_version,
            watch: None,
        })) {
            Ok(Response::Workspace(workspace)) => workspace,
            Ok(_) => return Err(EngineError::failed("Unexpected reply to workspace.open.")),
            Err(error) if local && error.code == ErrorCode::NotFound => {
                return Ok(Attempt::Missing { path, error });
            }
            Err(error) => return Err(error),
        };
        if self.remote.is_some() {
            workspace.state = None;
        }
        *last = Some((workspace.key.clone(), workspace.version.clone()));
        Ok(Attempt::Ready(Some(workspace)))
    }

    async fn open(
        &self,
        request: ResumeWorkspace,
        last: Arc<Mutex<LastOpen>>,
    ) -> Result<Attempt<ResumedWorkspace>, EngineError> {
        let ResumeWorkspace { target } = request;
        let workspace = match self
            .worker(move |access| access.workspace(target, &last))
            .await?
        {
            Attempt::Ready(Some(workspace)) => workspace,
            Attempt::Ready(None) => return Ok(Attempt::Ready(None)),
            Attempt::Missing { path, error } => return Ok(Attempt::Missing { path, error }),
        };
        let projects = stream::iter(0..workspace.projects.len())
            .map(|i| {
                let path = &workspace.projects[i];
                let open = OpenFolder { path: path.clone() };
                async move {
                    self.worker(move |access| {
                        let value = match access.read(Request::OpenFolder(open)) {
                            Ok(Response::Repository(value)) => ResumeProject::Opened { value },
                            Ok(_) => ResumeProject::Failed {
                                error: EngineError::failed("Unexpected reply to folder.open."),
                            },
                            Err(error) => ResumeProject::Failed { error },
                        };
                        Ok((i, size(&value), value))
                    })
                    .await
                }
            })
            .buffer_unordered(PARALLEL);
        let projects = repositories(workspace.projects.len(), projects, SECTION).await?;
        Ok(Attempt::Ready(Some(ResumedWorkspace {
            workspace,
            projects,
        })))
    }
}

type Slot = Result<(usize, usize, ResumeProject), EngineError>;

async fn repositories(
    count: usize,
    reads: impl futures_util::Stream<Item = Slot>,
    deadline: Duration,
) -> Result<ResumeProjects, EngineError> {
    let mut entries = vec![ResumeProject::Deferred { deferred: true }; count];
    let mut left = crate::MAX_MESSAGE;
    tokio::pin!(reads);
    let collect = async {
        while let Some(slot) = reads.next().await {
            let (index, bytes, value) = slot?;
            let Some(remaining) = left.checked_sub(bytes) else {
                return Ok(true);
            };
            left = remaining;
            entries[index] = value;
        }
        Ok::<_, EngineError>(false)
    };
    if timeout(deadline, collect).await.unwrap_or(Ok(false))? {
        Ok(ResumeProjects::Deferred { deferred: true })
    } else {
        Ok(ResumeProjects::Entries { entries })
    }
}

// Count the encoded bytes without allocating another copy of the saved state.
fn size(value: &impl serde::Serialize) -> usize {
    #[derive(Default)]
    struct Count(usize);
    impl std::io::Write for Count {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut count = Count::default();
    serde_json::to_writer(&mut count, value).map_or(usize::MAX, |()| count.0)
}

fn bounded(id: u64, mut result: Resumed, limit: usize) -> Result<Resumed, EngineError> {
    let fits = |value: &Resumed| size(&ServerMessage::Result { id, result: value }) <= limit;
    if fits(&result) {
        return Ok(result);
    }
    if let Some(opened) = &mut result.opened {
        opened.projects = ResumeProjects::Deferred { deferred: true };
        if fits(&result) {
            return Ok(result);
        }
    }
    if matches!(result.sessions, ResumeSessions::Listed { .. }) {
        result.sessions = ResumeSessions::Failed {
            error: EngineError::too_large("The list of sessions is too large."),
        };
        if fits(&result) {
            return Ok(result);
        }
    }
    Err(EngineError::too_large("The workspace reply is too large."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use vvorkflow_protocol::ErrorCode;

    fn example() -> Resumed {
        serde_json::from_value(json!({
            "opened": {
                "workspace": {"key":"/app","name":"app","projects":["/app"],"settings":{},"state":{"tab":"🥝"}},
                "projects":{"entries":[{"error":{"code":"notFound","message":"x".repeat(800)}}]}
            },
            "sessions":{"value":[{"id":"old","title":"x".repeat(800),"folder":"/","rows":24,"columns":80}]}
        })).unwrap()
    }

    #[test]
    fn budget_keeps_the_whole_state_and_counts_the_envelope() {
        let full = example();
        let id = u64::MAX;
        let bytes = serde_json::to_vec(&ServerMessage::Result { id, result: &full })
            .unwrap()
            .len();
        assert_eq!(bounded(id, full.clone(), bytes).unwrap(), full);
        let smaller = bounded(id, full.clone(), bytes - 1).unwrap();
        assert_eq!(smaller.sessions, full.sessions);
        assert!(matches!(
            smaller.opened.unwrap().projects,
            ResumeProjects::Deferred { deferred: true }
        ));
        let minimal = bounded(id, full.clone(), 512).unwrap();
        assert!(
            matches!(minimal.sessions,ResumeSessions::Failed { error } if error.code == ErrorCode::TooLarge)
        );
        assert_eq!(
            minimal.opened.unwrap().workspace,
            full.opened.as_ref().unwrap().workspace
        );
        assert_eq!(bounded(id, full, 32).unwrap_err().code, ErrorCode::TooLarge);
    }

    #[tokio::test(start_paused = true)]
    async fn one_slow_project_does_not_hide_a_ready_neighbor() {
        let slot = ResumeProject::Failed {
            error: EngineError::not_found("Missing."),
        };
        let reads = stream::iter([Ok((1, size(&slot), slot.clone()))]).chain(stream::pending());
        let result = repositories(2, reads, SECTION).await.unwrap();
        assert_eq!(
            result,
            ResumeProjects::Entries {
                entries: vec![ResumeProject::Deferred { deferred: true }, slot]
            }
        );
    }

    #[tokio::test]
    async fn disconnected_or_revoked_requests_cannot_open_a_project() {
        let root = tempfile::tempdir().unwrap();
        let (active, grant) = tokio::sync::watch::channel(());
        let lifetime = Lifetime::open();
        let access = Access {
            engine: Arc::new(Engine::new(root.path()).unwrap()),
            workers: Arc::new(Semaphore::new(1)),
            remote: Some([1; 32]),
            admission: None,
            grant: ConnectionGrant::new(None, Some(grant)),
            lifetime: lifetime.clone(),
        };
        access.check().unwrap();
        lifetime.close(|| {});
        let err: Result<(), EngineError> = access.worker(|_| panic!("must not run")).await;
        assert_eq!(err.unwrap_err().code, ErrorCode::Unavailable);
        drop(active);
        assert_eq!(
            access.check().unwrap_err().code,
            ErrorCode::PermissionDenied
        );
    }
}
