//! Each workbench connects to one engine. It opens one private connection
//! per earlier release that owns a terminal. A request on that connection
//! sees only that process, so a third release never adds a forwarding hop.
use std::collections::{HashMap, HashSet};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use vvorkflow_protocol::locks;

use serde_json::Value;
use tokio::sync::{Notify, mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;
use vvorkflow_protocol::{
    CLEAR_SESSION_PROTOCOL, EngineError, Event, ListSessions, MAX_OPEN_REQUESTS, Request, Response,
    SESSION_IMAGE_PROTOCOL, SessionDetached, SessionInfo,
};

use crate::client::{Ended, Flow, Reach};
use crate::{Endpoint, EngineClient, Token};

pub(crate) const WORKBENCH: &str = "/workbench/v1";
pub(crate) const PROFILE: &str = "x-vvorkflow-profile";

pub(crate) const STANDALONE: &str = "standalone";

#[derive(Clone, Default)]
pub(crate) struct Scope {
    pub(crate) profile: Option<String>,
    pub(crate) require_profile: bool,
}

impl Scope {
    pub(crate) fn allows(&self, reported: Option<&[u8]>) -> bool {
        match reported {
            Some(key) => self.profile.as_deref().unwrap_or(STANDALONE).as_bytes() == key,
            // Keep the previous local behavior for pre-handover releases.
            // Never extend a remote grant to an unidentified local engine.
            None => !self.require_profile,
        }
    }
}

/// A client of the workbench. The engine owns routing even when its
/// desktop app has exited and only a remote workbench remains.
pub struct EngineRouter {
    own: EngineClient,
    local: bool,
}

impl EngineRouter {
    /// Starts the local engine when no process listens on its endpoint.
    pub fn new(
        endpoint: Endpoint,
        program: impl Fn() -> Command + Send + Sync + 'static,
    ) -> EngineRouter {
        EngineRouter {
            own: EngineClient::new(endpoint, program).workbench(),
            local: true,
        }
    }

    /// Check just before spawning a local engine, after acquiring its turn.
    #[must_use]
    pub fn start_when(mut self, allowed: fn() -> bool) -> Self {
        self.own = self.own.start_when(allowed);
        self
    }

    pub fn remote(address: String, token: Token) -> EngineRouter {
        Self {
            own: EngineClient::remote(address, token),
            local: false,
        }
    }

    pub fn direct(peer: crate::DirectClient) -> EngineRouter {
        Self {
            own: EngineClient::direct(peer),
            local: false,
        }
    }

    /// Only a local engine can supply a path to an app on this computer.
    pub fn is_local(&self) -> bool {
        self.local
    }

    /// The same router with another time that a new engine process has to
    /// listen, in place of 10 seconds.
    #[must_use]
    pub fn start_time(mut self, time: Duration) -> EngineRouter {
        self.own = self.own.start_time(time);
        self
    }
}

impl std::ops::Deref for EngineRouter {
    type Target = EngineClient;
    fn deref(&self) -> &EngineClient {
        &self.own
    }
}

/// The earlier engines by their endpoints, and the owner of each of their
/// sessions by the name of its endpoint.
#[derive(Default)]
struct Routes {
    others: tokio::sync::Mutex<Vec<(Endpoint, EngineClient)>>,
    owners: Mutex<HashMap<String, String>>,
}

/// Each workbench has independent attachments, watches and flow control.
pub(crate) struct SessionRouter {
    endpoint: Endpoint,
    scope: Scope,
    routes: Arc<Routes>,
    ignored: Mutex<HashSet<String>>,
    flow: Arc<Flow>,
    frames: Arc<Mutex<Vec<Vec<u8>>>>,
}

impl SessionRouter {
    /// A router to the earlier engines of the user, which keep their
    /// sessions during a handover, for a read of those sessions. None while
    /// the profile of this engine is not active.
    pub(crate) fn earlier(shared: &crate::connection::Shared) -> Option<Self> {
        if shared.profile.as_ref().is_some_and(|p| !p.active()) {
            return None;
        }
        Some(Self::new(
            shared.endpoint.clone(),
            Scope {
                profile: shared.profile.as_ref().map(|p| p.key.clone()),
                require_profile: false,
            },
            Arc::new(Notify::new()),
        ))
    }

    pub(crate) fn new(endpoint: Endpoint, scope: Scope, wake: Arc<Notify>) -> Self {
        let flow = Arc::new(Flow::default());
        let frames = Arc::new(Mutex::new(Vec::new()));
        let queue = frames.clone();
        flow.stream(Arc::new(move |bytes| {
            locks::lock(&queue).push(bytes);
            wake.notify_one();
        }));
        Self {
            endpoint,
            scope,
            routes: Arc::default(),
            ignored: Mutex::default(),
            flow,
            frames,
        }
    }

    pub(crate) fn take(&self, messages: &mut Vec<Message>) {
        let frames = std::mem::take(&mut *locks::lock(&self.frames));
        if frames.is_empty() {
            return;
        }
        self.flow.ack(frames.iter().map(Vec::len).sum());
        for bytes in frames {
            if bytes.first() == Some(&b'{') {
                if let Ok(text) = String::from_utf8(bytes) {
                    messages.push(Message::text(text));
                }
            } else {
                messages.push(Message::binary(bytes));
            }
        }
    }

    /// Forward only the terminal operations of an older session. The
    /// caller checks the grant, the greeting and local ownership first.
    pub(crate) async fn forward(
        &self,
        session: &str,
        request: &Request,
        send: &mpsc::Sender<Message>,
        id: u64,
    ) -> bool {
        if !self.routes.owners().contains_key(session) {
            self.list_sessions(Vec::new()).await;
        }
        let Some(name) = self.routes.owners().get(session).cloned() else {
            return false;
        };
        let others = self.routes.others.lock().await;
        let Some((_, client)) = others.iter().find(|(other, _)| other.name() == name) else {
            return false;
        };
        if matches!(request, Request::StageImage(_) | Request::FinishImage(_))
            && client
                .protocol()
                .is_none_or(|protocol| protocol < SESSION_IMAGE_PROTOCOL)
        {
            let refusal = EngineError::failed(
                "The engine of this terminal cannot paste images. Start a new terminal on the updated engine.",
            );
            crate::connection::reply(send, id, Err::<Value, _>(refusal)).await;
            return true;
        }
        // An engine of an earlier protocol does not know `session.clear`:
        // the answer is fixed, and the web UI clears only its view.
        if matches!(request, Request::ClearSession(_))
            && client
                .protocol()
                .is_some_and(|protocol| protocol < CLEAR_SESSION_PROTOCOL)
        {
            let refusal = EngineError::failed(
                "The engine of this terminal is of an earlier version, which cannot \
                          clear it: only this view clears.",
            );
            crate::connection::reply(send, id, Err::<Value, _>(refusal)).await;
            return true;
        }
        let (queued, wait) = oneshot::channel();
        let barrier = matches!(request, Request::AttachSession(_)).then_some(wait);
        let value = client.request_before_frames(request.clone(), barrier).await;
        crate::connection::reply(send, id, value).await;
        drop(queued);
        true
    }

    /// An id shared by two versions always names the primary's session.
    pub(crate) async fn list_sessions(&self, own: Vec<SessionInfo>) -> Vec<SessionInfo> {
        self.collect_sessions(own).await.0
    }

    // The ordinary list can still show the engines that answered. Resume
    // must distinguish a partial answer from an authoritative empty list.
    async fn collect_sessions(&self, own: Vec<SessionInfo>) -> (Vec<SessionInfo>, bool) {
        let mut complete = true;
        let mut sessions = Vec::new();
        let mut owners = HashMap::new();
        let mut others = self.routes.others.lock().await;
        let endpoint = &self.endpoint;
        let endpoints = endpoint.others().unwrap_or_else(|_| {
            complete = false;
            Vec::new()
        });
        for found in endpoints {
            let name = found.name().to_owned();
            let known = others.iter().any(|(other, _)| other.name() == name)
                || self.ignored().contains(&name);
            if known {
                continue;
            }
            let routes = Arc::downgrade(&self.routes);
            let flow = Arc::downgrade(&self.flow);
            let source = name.clone();
            let on_end = Arc::new(move |ended| {
                let Some(routes) = routes.upgrade() else {
                    return;
                };
                match ended {
                    // Never wait for the router lock in the socket reader:
                    // it may be reading the answer that releases that lock.
                    Ended::Session(session) => {
                        let source = source.clone();
                        tokio::spawn(async move { routes.ended(source, session).await });
                    }
                    // Only the sessions of this engine lost their
                    // attachments: the connection of the workbench stays.
                    Ended::Connection => {
                        let sessions = routes.owned_by(&source);
                        if let Some(flow) = flow.upgrade()
                            && !sessions.is_empty()
                        {
                            flow.event(&Event::SessionDetached(SessionDetached { sessions }));
                        }
                    }
                }
            });
            let older = found.earlier_than(endpoint);
            if self.scope.profile.is_some() && !older {
                continue;
            }
            let client = EngineClient::other(
                found.clone(),
                Arc::clone(&self.flow),
                on_end,
                self.scope.clone(),
            );
            match client.reach().await {
                Reach::Ready if older => others.push((found, client)),
                Reach::Ready => client.close_quietly().await,
                Reach::NoProtocol => {
                    self.ignored().insert(name);
                }
                // A socket that no engine holds is left from an engine
                // that stopped.
                Reach::Absent => {}
                Reach::Failed => complete = false,
            }
        }

        // A deadline can cancel this future at any await. Keep existing
        // connections and ownership intact until a pass finishes.
        let mut remove = HashSet::new();
        let mut seen: HashSet<_> = own.iter().map(|item| item.id.clone()).collect();
        for (found, client) in others.iter() {
            match client.request(watch_sessions()).await {
                Ok(Value::Array(list)) if !list.is_empty() => {
                    // The workbench shows the release of the engine of a
                    // terminal; an earlier engine does not tell it itself.
                    let release = found.version().map(|version| version.to_string());
                    for item in list {
                        let Ok(mut info) = serde_json::from_value::<SessionInfo>(item) else {
                            complete = false;
                            continue;
                        };
                        if seen.insert(info.id.clone()) {
                            info.engine_version.clone_from(&release);
                            owners.insert(info.id.clone(), found.name().to_owned());
                            sessions.push(info);
                        }
                    }
                }
                Ok(Value::Array(_)) => {
                    client.close_quietly().await;
                    if client.stop_when_idle().await {
                        remove.insert(found.name().to_owned());
                    }
                }
                _ => {
                    complete = false;
                    client.close_quietly().await;
                    remove.insert(found.name().to_owned());
                }
            }
        }
        others.retain(|(found, _)| !remove.contains(found.name()));
        *self.routes.owners() = owners;
        sessions.extend(own);
        (sessions, complete)
    }

    fn ignored(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        locks::lock(&self.ignored)
    }
}

/// A request of a workbench for the earlier engines.
enum Job {
    /// A terminal operation of a session that this engine does not have.
    Forward {
        id: u64,
        session: String,
        request: Box<Request>,
    },
    /// The sessions of this engine, which the sessions of the earlier
    /// engines go before.
    List { id: u64, own: Vec<SessionInfo> },
    Resume {
        own: Vec<SessionInfo>,
        reply: oneshot::Sender<Vec<SessionInfo>>,
    },
}

/// The requests of one workbench for the earlier engines, in the order that
/// the workbench sent them. One task sends them, so the reader of the
/// workbench never waits for an earlier engine, and a slow earlier engine
/// holds only the requests for its sessions.
pub(crate) struct Routing {
    jobs: mpsc::Sender<Job>,
    unrouted: mpsc::Receiver<(u64, Request)>,
    worker: tokio::task::AbortHandle,
}

impl Routing {
    /// Starts the task that answers on `answers`. It ends with the routing.
    pub(crate) fn start(router: Arc<SessionRouter>, answers: mpsc::Sender<Message>) -> Routing {
        // The ordered requests of the sessions have places of their own in
        // the client, apart from the other requests (`client.rs`).
        let (jobs, queue) = mpsc::channel(2 * MAX_OPEN_REQUESTS);
        let (back, unrouted) = mpsc::channel(MAX_OPEN_REQUESTS);
        let worker = tokio::spawn(route(router, queue, answers, back)).abort_handle();
        Routing {
            jobs,
            unrouted,
            worker,
        }
    }

    /// Queues a terminal operation of `session`. Returns false when the
    /// queue is full: the workbench has too many open requests.
    pub(crate) fn forward(&self, id: u64, session: String, request: Request) -> bool {
        let job = Job::Forward {
            id,
            session,
            request: Box::new(request),
        };
        self.jobs.try_send(job).is_ok()
    }

    /// Queues the answer to `session.list`, as [`Routing::forward`] does.
    pub(crate) fn list(&self, id: u64, own: Vec<SessionInfo>) -> bool {
        self.jobs.try_send(Job::List { id, own }).is_ok()
    }

    /// Preserve the order with respect to other terminal operations. The
    /// caller drops the receiver at its deadline or on disconnect.
    pub(crate) fn resume(&self, own: Vec<SessionInfo>) -> oneshot::Receiver<Vec<SessionInfo>> {
        let (reply, receive) = oneshot::channel();
        let _ = self.jobs.try_send(Job::Resume { own, reply });
        receive
    }

    /// The next request that no earlier engine has, which the reader then
    /// answers as a request of this engine.
    pub(crate) async fn unrouted(routing: &mut Option<Routing>) -> Option<(u64, Request)> {
        match routing {
            Some(routing) => routing.unrouted.recv().await,
            None => std::future::pending().await,
        }
    }
}

impl Drop for Routing {
    fn drop(&mut self) {
        self.worker.abort();
    }
}

async fn route(
    router: Arc<SessionRouter>,
    mut queue: mpsc::Receiver<Job>,
    answers: mpsc::Sender<Message>,
    back: mpsc::Sender<(u64, Request)>,
) {
    while let Some(job) = queue.recv().await {
        match job {
            Job::Forward {
                id,
                session,
                request,
            } => {
                if !router.forward(&session, &request, &answers, id).await
                    && back.send((id, *request)).await.is_err()
                {
                    return;
                }
            }
            Job::Resume { own, mut reply } => {
                tokio::select! {
                    biased;
                    () = reply.closed() => {}
                    (sessions, complete) = router.collect_sessions(own) => {
                        if complete {
                            let _ = reply.send(sessions);
                        }
                    }
                }
            }
            Job::List { id, own } => {
                let sessions = Response::Sessions(router.list_sessions(own).await);
                crate::connection::reply(&answers, id, Ok::<_, EngineError>(sessions)).await;
            }
        }
    }
}

fn watch_sessions() -> Request {
    Request::ListSessions(ListSessions {
        watch_ends: Some(true),
    })
}

impl Routes {
    fn owners(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        locks::lock(&self.owners)
    }

    /// The sessions of the earlier engine of the endpoint `name`, in order.
    fn owned_by(&self, name: &str) -> Vec<String> {
        let mut sessions: Vec<String> = self
            .owners()
            .iter()
            .filter(|(_, owner)| *owner == name)
            .map(|(session, _)| session.clone())
            .collect();
        sessions.sort();
        sessions
    }

    /// The last observed end can retire this engine without a new UI
    /// request. Never let a stale event stop a different session's engine.
    async fn ended(&self, name: String, session: String) {
        let mut others = self.others.lock().await;
        let Some(index) = others.iter().position(|(other, _)| other.name() == name) else {
            return;
        };
        {
            let mut owners = self.owners();
            let owner = name.clone();
            if owners.get(&session) != Some(&owner) {
                return;
            }
            owners.remove(&session);
            if owners.values().any(|value| *value == owner) {
                return;
            }
        }
        // Another app may have opened a session since the last list.
        // Only the engine can decide whether it is safe to stop.
        let client = &others[index].1;
        client.close_quietly().await;
        if client.stop_when_idle().await {
            others.remove(index);
        } else if let Ok(Value::Array(live)) = client.request(watch_sessions()).await {
            // A refused shutdown can reveal sessions that another app
            // started. Watch them once, without a periodic list request.
            let mut owners = self.owners();
            for id in live.iter().filter_map(|item| item["id"].as_str()) {
                owners.entry(id.to_owned()).or_insert_with(|| name.clone());
            }
        }
    }
}
