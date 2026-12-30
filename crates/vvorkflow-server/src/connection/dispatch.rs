//! The reader of a connection: it takes the next request, and sends the
//! events of the watches that come before it. After the gates of
//! [`super::read`], [`route`] matches each kind of request once, and
//! [`Reader::dispatch`] gives its work to the handler of its domain, which
//! says what it did ([`Handled`]).

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::StreamExt;
use futures_util::stream::SplitStream;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{Notify, Semaphore, mpsc, watch};
use tokio::task::JoinSet;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use vvorkflow_engine::transfer::{Download, Upload};
use vvorkflow_protocol::{
    AgentCatalogChanged, AgentUsageChanged, Done, EngineError, Event, Hello, LaunchPolicyChanged,
    MAX_OPEN_REQUESTS, MailChanged, Request, Response, Shutdown, WatchIde,
};

use super::agents::AgentWork;
use super::files::{FileWork, LooseTab};
use super::mail::MailWork;
use super::search::SearchWork;
use super::sessions::SessionWork;
use super::transfer;
use super::workspace::WorkspaceWork;
use super::{Attached, Read, Shared, answer, close, event, request_of, stopped};
use super::{agents, display, engine, files, ide, mail, search, sessions, workspace};
use crate::display::DisplayRequest;

/// The time in which the lookup of a path that a terminal names answers.
const LOOKUP_TIME: Duration = Duration::from_secs(2);

/// What a handler did with a request.
pub(super) enum Handled {
    /// It answered before the reader takes the next request.
    Answered,
    /// It started work that answers later.
    Spawned,
    /// The connection ends.
    Close,
}

/// A request in the step that handles it: `hello` and `shutdown` before the
/// check that the client said `hello`, and the work of a domain after it.
#[allow(
    clippy::large_enum_variant,
    reason = "a request moves once, from the reader to its handler"
)]
pub(super) enum Routed {
    Hello(Hello),
    Shutdown(Shutdown),
    Work(Work),
}

/// The work of a request, in the domain whose handler runs it.
pub(super) enum Work {
    Sessions(SessionWork),
    Mail(MailWork),
    Agents(AgentWork),
    Ide(WatchIde),
    Search(SearchWork),
    Files(FileWork),
    Transfer(transfer::Work),
    Workspace(WorkspaceWork),
    Display(DisplayRequest),
    /// A request that the engine answers by itself.
    Engine(Request),
}

impl Work {
    /// Whether the request takes a place of the open requests of the
    /// connection ([`MAX_OPEN_REQUESTS`]). A request that keeps its order
    /// runs when the reader takes it, and takes no place.
    fn takes_place(&self) -> bool {
        match self {
            Work::Sessions(_) | Work::Ide(_) => false,
            Work::Mail(work) => work.takes_place(),
            Work::Agents(work) => work.takes_place(),
            Work::Workspace(work) => work.takes_place(),
            Work::Search(_)
            | Work::Files(_)
            | Work::Transfer(_)
            | Work::Display(_)
            | Work::Engine(_) => true,
        }
    }

    /// Whether the request lists the sessions, which a secondary engine
    /// still answers.
    pub(super) fn lists_sessions(&self) -> bool {
        matches!(self, Work::Sessions(SessionWork::List(_)))
    }
}

/// The domain of each kind of request: the one match of a request.
pub(super) fn route(request: Request) -> Routed {
    use Request as R;
    let work = match request {
        R::Hello(hello) => return Routed::Hello(hello),
        R::Shutdown(shutdown) => return Routed::Shutdown(shutdown),
        R::ListSessions(list) => Work::Sessions(SessionWork::List(list)),
        R::AttachSession(attach) => Work::Sessions(SessionWork::Attach(attach)),
        R::DetachSession(target) => Work::Sessions(SessionWork::Detach(target)),
        R::HideSession(target) => Work::Sessions(SessionWork::Hide(target)),
        R::WriteSession(write) => Work::Sessions(SessionWork::Write(write)),
        R::ClearSession(target) => Work::Sessions(SessionWork::Clear(target)),
        R::ResizeSession(resize) => Work::Sessions(SessionWork::Resize(resize)),
        R::ReadMail(_) => Work::Mail(MailWork::Read),
        R::ReadMailHistory(read) => Work::Mail(MailWork::History(read)),
        R::ClearMailHistory(clear) => Work::Mail(MailWork::Clear(clear)),
        R::ReadLaunchPolicy(_) => Work::Agents(AgentWork::ReadLaunchPolicy),
        R::SetLaunchPolicy(policy) => Work::Agents(AgentWork::SetLaunchPolicy(policy)),
        R::SetAgentCommands(commands) => Work::Agents(AgentWork::SetCommands(commands)),
        R::ReadAgentCatalog(read) => Work::Agents(AgentWork::ReadCatalog(read)),
        R::ReadAgentUsage(query) => Work::Agents(AgentWork::ReadUsage(query)),
        R::WatchIde(watch) => Work::Ide(watch),
        R::SearchFiles(files) => Work::Search(SearchWork::Files(files)),
        R::SearchText(text) => Work::Search(SearchWork::Text(text)),
        R::SearchMore(more) => Work::Search(SearchWork::More(more)),
        R::CancelSearch(cancel) => Work::Search(SearchWork::Cancel(cancel)),
        R::LocateEntry(locate) => Work::Files(FileWork::Locate(locate)),
        R::ResolveLoose(resolve) => Work::Files(FileWork::Resolve(resolve)),
        R::OpenLoose(open) => Work::Files(FileWork::Tab(LooseTab::Open(open))),
        R::CloseLoose(close) => Work::Files(FileWork::Tab(LooseTab::Close(close))),
        R::ReadLoose(read) => Work::Files(FileWork::Tab(LooseTab::Read(read))),
        R::WriteLoose(write) => Work::Files(FileWork::Tab(LooseTab::Write(write))),
        R::CreateLoose(create) => Work::Files(FileWork::Tab(LooseTab::Create(create))),
        R::ReadCopyRange(read) => Work::Files(FileWork::CopyRange(read)),
        R::TransferList(list) => Work::Transfer(transfer::Work::Read(Download::List(list))),
        R::TransferRead(read) => Work::Transfer(transfer::Work::Read(Download::Read(read))),
        R::TransferReadSmall(read) => Work::Transfer(transfer::Work::Read(Download::Small(read))),
        R::TransferAbortRead(abort) => Work::Transfer(transfer::Work::Read(Download::Abort(abort))),
        R::TransferMkdir(arg) => Work::Transfer(transfer::Work::Write(Upload::Mkdir(arg))),
        R::TransferBegin(arg) => Work::Transfer(transfer::Work::Write(Upload::Begin(arg))),
        R::TransferWrite(arg) => Work::Transfer(transfer::Work::Write(Upload::Write(arg))),
        R::TransferCommit(arg) => Work::Transfer(transfer::Work::Write(Upload::Commit(arg))),
        R::TransferAbort(arg) => Work::Transfer(transfer::Work::Write(Upload::Abort(arg))),
        R::TransferPutSmall(arg) => Work::Transfer(transfer::Work::Write(Upload::PutSmall(arg))),
        R::WatchWorktree(target) => Work::Workspace(WorkspaceWork::Watch(target)),
        R::UnwatchWorktree(target) => Work::Workspace(WorkspaceWork::Unwatch(target)),
        R::OpenWorkspace(open) => Work::Workspace(WorkspaceWork::Open(open)),
        R::ResumeWorkspace(resume) => Work::Workspace(WorkspaceWork::Resume(resume)),
        R::WriteWorkspace(write) => Work::Workspace(WorkspaceWork::Write(write)),
        R::ForgetWorkspace(forget) => Work::Workspace(WorkspaceWork::Forget(forget)),
        R::ReadDisplay(read) => Work::Display(DisplayRequest::Read(read)),
        R::PublishDisplay(write) => Work::Display(DisplayRequest::Publish(write)),
        R::InvalidateDisplay(drop) => Work::Display(DisplayRequest::Invalidate(drop)),
        request @ (R::ListProjects(_)
        | R::CreateProject(_)
        | R::OpenFolder(_)
        | R::BrowseFolder(_)
        | R::ListDirectory(_)
        | R::ResolveEntry(_)
        | R::ReadStatus(_)
        | R::GitState(_)
        | R::GitUpdate(_)
        | R::GitPatch(_)
        | R::GitHistory(_)
        | R::GitCommitFiles(_)
        | R::GitSnapshot(_)
        | R::GitBlame(_)
        | R::CreateSession(_)
        | R::ListProfiles(_)
        | R::ListAgents(_)
        | R::KillSession(_)
        | R::ReadFile(_)
        | R::WriteFile(_)
        | R::ShowFile(_)
        | R::ReadRange(_)
        | R::CreateDirectory(_)
        | R::RenameEntry(_)
        | R::CopyEntry(_)
        | R::DeleteEntry(_)
        | R::ReplaceMatches(_)
        | R::ListRecentWorkspaces(_)
        | R::SaveWorkspaceState(_)) => Work::Engine(request),
    };
    Routed::Work(work)
}

/// A watch that sends one event at its first change after a read armed it:
/// the changes until the next read coalesce, also while the view is closed.
pub(super) struct Armed {
    updates: watch::Receiver<()>,
    armed: bool,
}

impl Armed {
    fn new(updates: watch::Receiver<()>) -> Armed {
        Armed {
            updates,
            armed: false,
        }
    }

    /// Arms the watch at a read: only a change after it sends the event.
    pub(super) fn arm(&mut self) {
        self.updates.borrow_and_update();
        self.armed = true;
    }

    /// Returns at the first change after the read that armed the watch.
    async fn fired(&mut self) {
        let _ = self.updates.changed().await;
        self.armed = false;
    }
}

/// The next request that the reader takes.
pub(super) struct Next {
    pub(super) id: u64,
    pub(super) request: Request,
    /// A request that no earlier engine has comes back here once.
    pub(super) returned: bool,
}

/// What the reader of a connection keeps between its requests: the watches
/// that send events, the searches, and the open requests.
pub(super) struct Reader<'c> {
    pub(super) send: &'c mpsc::Sender<Message>,
    pub(super) shared: &'c Shared,
    pub(super) attached: &'c Attached,
    pub(super) requests: &'c mut JoinSet<()>,
    greeted: &'c AtomicBool,
    stopping: &'c AtomicBool,
    // Only clients that read mail receive an invalidation. The launch policy
    // and the catalog work as the mail does.
    pub(super) mail: Armed,
    pub(super) launch: Armed,
    pub(super) catalog: Armed,
    pub(super) usage: crate::agent_tools::usage::UsageWatches,
    /// The IDE events stay on until the connection ends or watches again.
    pub(super) ide: Option<crate::ide::IdeWatch>,
    pub(super) searches: crate::search::Searches,
    pub(super) workspace: Arc<Mutex<vvorkflow_engine::WorkspaceWatch>>,
    pub(super) workspace_changed: Arc<Notify>,
    pub(super) watching_workspace: bool,
    pub(super) last_open: Arc<Mutex<workspace::LastOpen>>,
    pub(super) routing: Option<crate::router::Routing>,
    retired: watch::Receiver<bool>,
    announced: bool,
}

impl<'c> Reader<'c> {
    pub(super) fn new(
        send: &'c mpsc::Sender<Message>,
        requests: &'c mut JoinSet<()>,
        greeted: &'c AtomicBool,
        stopping: &'c AtomicBool,
        shared: &'c Shared,
        attached: &'c Attached,
    ) -> Self {
        Reader {
            send,
            shared,
            attached,
            requests,
            greeted,
            stopping,
            mail: Armed::new(shared.mail.updates()),
            launch: Armed::new(shared.launch.updates()),
            catalog: Armed::new(shared.catalog.updates()),
            usage: shared.usage.updates(),
            ide: None,
            searches: crate::search::Searches::default(),
            workspace: Arc::default(),
            workspace_changed: Arc::new(Notify::new()),
            watching_workspace: false,
            last_open: Arc::new(Mutex::new(None)),
            routing: attached
                .router
                .as_ref()
                .map(|router| crate::router::Routing::start(Arc::clone(router), send.clone())),
            retired: shared.retired.subscribe(),
            announced: false,
        }
    }

    /// Whether the client said `hello`.
    pub(super) fn greeted(&self) -> bool {
        self.greeted.load(Ordering::Acquire)
    }

    /// The next request of the client, or one that came back from the
    /// earlier engines, after the events that come before it; none when the
    /// connection ends.
    pub(super) async fn next<S>(
        &mut self,
        source: &mut SplitStream<WebSocketStream<S>>,
    ) -> Option<Next>
    where
        S: AsyncRead + AsyncWrite + Unpin,
    {
        loop {
            let announce = self.attached.local_workbench && !self.announced && self.greeted();
            let retired = &mut self.retired;
            let next = tokio::select! {
                next = source.next() => match next {
                    Some(Ok(message)) => match request_of(message, self.send).await {
                        Read::Request(id, request) => {
                            return Some(Next { id, request: *request, returned: false });
                        }
                        Read::Next => continue,
                        Read::End => return None,
                    },
                    _ => return None,
                },
                Some((id, request)) = crate::router::Routing::unrouted(&mut self.routing) => {
                    return Some(Next { id, request, returned: true });
                }
                () = async { drop(retired.wait_for(|done| *done).await) }, if announce => {
                    self.announced = true;
                    Event::EngineRetired(Done {})
                }
                () = self.workspace_changed.notified(), if self.watching_workspace => {
                    self.watching_workspace = false;
                    Event::WorkspaceChanged(Done {})
                }
                agent = self.usage.changed() => Event::AgentUsageChanged(AgentUsageChanged { agent }),
                () = self.mail.fired(), if self.mail.armed => Event::MailChanged(MailChanged {}),
                () = self.launch.fired(), if self.launch.armed => {
                    Event::LaunchPolicyChanged(LaunchPolicyChanged {})
                }
                () = self.catalog.fired(), if self.catalog.armed => {
                    Event::AgentCatalogChanged(AgentCatalogChanged {})
                }
                next = crate::ide::next(&mut self.ide) => {
                    let Some(next) = next else {
                        self.ide = None;
                        continue;
                    };
                    next
                }
            };
            if self.send.send(event(next)).await.is_err() {
                return None;
            }
        }
    }

    /// `hello`: the welcome, or the refusal of the protocol version, after
    /// which the connection ends.
    pub(super) async fn hello(&mut self, id: u64, hello: Hello) -> Handled {
        match self.shared.engine.hello(hello) {
            Ok(mut welcome) => {
                welcome.engine_version = Some(crate::ENGINE_VERSION.into());
                welcome.build_label = Some(crate::BUILD_LABEL.into());
                welcome.permissions = self
                    .attached
                    .permissions
                    .as_ref()
                    .map(|rights| rights.0.iter().copied().collect());
                self.greeted.store(true, Ordering::Release);
                self.shared.greeted.store(true, Ordering::Release);
                answer(self.send, id, Ok(Response::Welcome(welcome))).await;
                Handled::Answered
            }
            Err(error) => {
                answer(self.send, id, Err(error)).await;
                close(
                    self.send,
                    CloseCode::Policy,
                    "The protocol versions differ.",
                )
                .await;
                Handled::Close
            }
        }
    }

    /// `shutdown`: the engine stops after the answer, and a forced stop ends
    /// the sessions first. Sets `stopping` before the answer.
    pub(super) async fn shutdown(&mut self, id: u64, shutdown: Shutdown) -> Handled {
        let sessions = Arc::clone(self.shared.engine.sessions());
        let force = shutdown.force == Some(true);
        if !force && let Err(error) = sessions.close_if_idle() {
            answer(self.send, id, Err(error)).await;
            return Handled::Answered;
        }
        self.stopping.store(true, Ordering::Release);
        self.shared.stop.begin().await;
        if force {
            let _ = tokio::task::spawn_blocking(move || sessions.end_all()).await;
        }
        answer(self.send, id, Ok(Response::Done(Done {}))).await;
        close(self.send, CloseCode::Away, "The engine stops.").await;
        Handled::Close
    }

    /// Gives the work of a request to the handler of its domain. `display`
    /// is the grant that the display gate gave a display request.
    pub(super) async fn dispatch(
        &mut self,
        id: u64,
        work: Work,
        display: Option<display::DisplayGrant>,
    ) -> Handled {
        // The reader never waits for a place, so that it always sees the end
        // of the connection.
        if work.takes_place() && self.requests.len() >= MAX_OPEN_REQUESTS {
            close(self.send, CloseCode::Policy, "Too many open requests.").await;
            return Handled::Close;
        }
        match work {
            Work::Sessions(work) => sessions::handle(self, id, work).await,
            Work::Mail(work) => mail::handle(self, id, work).await,
            Work::Agents(work) => agents::handle(self, id, work).await,
            Work::Ide(watch) => ide::handle(self, id, watch).await,
            Work::Search(work) => search::handle(self, id, work).await,
            Work::Transfer(request) => super::transfer::handle(self, id, request).await,
            Work::Files(work) => files::handle(self, id, work).await,
            Work::Workspace(work) => workspace::handle(self, id, work).await,
            Work::Display(request) => display::handle(self, id, request, display).await,
            Work::Engine(request) => engine::handle(self, id, request),
        }
    }

    /// Runs `work` as a request of the connection, and answers with its
    /// value.
    pub(super) fn spawn(
        &mut self,
        id: u64,
        work: impl Future<Output = Result<Response, EngineError>> + Send + 'static,
    ) -> Handled {
        let send = self.send.clone();
        self.requests.spawn(async move {
            answer(&send, id, work.await).await;
        });
        Handled::Spawned
    }

    /// Runs `work` as a request of the connection on a blocking thread, with
    /// a place in the worker pool of all clients, and answers with its value.
    /// A request that gets no place, because the engine stops, gets no
    /// answer.
    pub(super) fn on_worker(
        &mut self,
        id: u64,
        work: impl FnOnce() -> Result<Response, EngineError> + Send + 'static,
    ) -> Handled {
        let workers = Arc::clone(&self.shared.workers);
        let send = self.send.clone();
        self.requests.spawn(async move {
            if let Some(value) = blocking(workers, work).await {
                answer(&send, id, value).await;
            }
        });
        Handled::Spawned
    }

    /// Runs `work`, the lookup of a path that a terminal names, as
    /// [`Reader::on_worker`] does, but with a place of its own pool and only
    /// for [`LOOKUP_TIME`]: a file system that does not answer holds no
    /// worker of the other requests.
    pub(super) fn on_lookup(
        &mut self,
        id: u64,
        work: impl FnOnce() -> Result<Response, EngineError> + Send + 'static,
    ) -> Handled {
        let lookups = Arc::clone(&self.shared.lookups);
        self.spawn(id, async move {
            let value = tokio::time::timeout(LOOKUP_TIME, blocking(lookups, work)).await;
            value.ok().flatten().unwrap_or_else(|| {
                Err(EngineError::failed("The lookup of the path took too long."))
            })
        })
    }

    /// Answers now with `value`.
    pub(super) async fn answer(&self, id: u64, value: Result<Response, EngineError>) -> Handled {
        answer(self.send, id, value).await;
        Handled::Answered
    }
}

/// Runs `work` on a blocking thread with a place in `pool`, which it keeps
/// until it ends, also when the caller no longer waits. None when the pool
/// is closed, because the engine stops.
async fn blocking(
    pool: Arc<Semaphore>,
    work: impl FnOnce() -> Result<Response, EngineError> + Send + 'static,
) -> Option<Result<Response, EngineError>> {
    let place = pool.acquire_owned().await.ok()?;
    let value = tokio::task::spawn_blocking(move || {
        let _place = place;
        work()
    });
    Some(value.await.unwrap_or_else(|error| Err(stopped(error))))
}

#[cfg(test)]
mod tests {
    use vvorkflow_protocol::{
        ListProjects, ListSessions, ReadAgentCatalog, ReadLaunchPolicy, ReadMail, ReadMailHistory,
        Request, SearchRef, SessionRef, WatchIde, WorktreeRef,
    };

    use super::{Routed, Work, route};

    fn work(request: Request) -> Work {
        match route(request) {
            Routed::Work(work) => work,
            Routed::Hello(_) | Routed::Shutdown(_) => panic!("the request is no work"),
        }
    }

    /// The requests that keep their order run when the reader takes them,
    /// and take no place of the open requests of the connection; each other
    /// request takes one.
    #[test]
    fn only_the_requests_that_keep_their_order_run_on_the_reader() {
        let session = || SessionRef {
            session: "a".into(),
        };
        let worktree = || WorktreeRef {
            worktree: "w".into(),
        };
        for request in [
            Request::ListSessions(ListSessions::default()),
            Request::DetachSession(session()),
            Request::HideSession(session()),
            Request::ClearSession(session()),
            Request::ReadMail(ReadMail {}),
            Request::ReadLaunchPolicy(ReadLaunchPolicy {}),
            Request::WatchIde(WatchIde::default()),
            Request::UnwatchWorktree(worktree()),
        ] {
            assert!(!work(request).takes_place());
        }
        for request in [
            Request::KillSession(session()),
            Request::ListProjects(ListProjects {}),
            Request::ReadMailHistory(ReadMailHistory::default()),
            Request::ReadAgentCatalog(ReadAgentCatalog::default()),
            Request::CancelSearch(SearchRef { search: 1 }),
            Request::WatchWorktree(vvorkflow_protocol::WatchWorktree {
                worktree: "w".into(),
                ..Default::default()
            }),
        ] {
            assert!(work(request).takes_place());
        }
    }
}
