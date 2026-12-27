//! One connection of a client: the WebSocket handshake, `hello`, the
//! requests, and the terminal sessions that the connection attaches to.
//!
//! Most requests run on a blocking thread, with their answers in any order.
//! The requests of a terminal session that keep their order (attach, detach,
//! write, and resize) run when the engine reads them, and never wait for the
//! pseudo-terminal. When the writer of the connection is ready, it takes what
//! the attached sessions have: a screen, the output, and the events.
//!
//! Each wait of a connection has a limit, so that a client that stops to
//! read or to write cannot keep its place or its work in the engine: the
//! handshake and `hello` have one deadline, the writer stops when the client
//! takes no byte for a time, and when the connection ends, its queued
//! requests end too.

use std::collections::HashMap;
use std::io;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use base64::Engine as _;
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::{Notify, OwnedSemaphorePermit, Semaphore, mpsc};
use tokio::task::JoinSet;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{
    ErrorResponse, Request as HandshakeRequest, Response as HandshakeResponse,
};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::http::header::AUTHORIZATION;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::protocol::frame::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use vvorkflow_engine::Engine;
use vvorkflow_engine::session::{ClientId, Delivery, Session};
use vvorkflow_protocol::{
    ClientMessage, Done, EngineError, ErrorCode, Event, Frame, MAX_OPEN_REQUESTS, Request,
    Response, ServerMessage, SessionEnded, SessionResized, WatchIde, WorktreeChanged,
};

use crate::{Client, MAX_MESSAGE, Stop, Token};

/// The time that the engine waits for the client to take a byte. A client
/// that takes none for this time loses its connection; a large frame that
/// moves is not a reason.
const WRITE_TIME: Duration = Duration::from_secs(30);

/// The time that the engine waits for the last frames of a connection that
/// ends.
const CLOSE_TIME: Duration = Duration::from_secs(1);

/// The most output of one session in one take of the writer: the sessions
/// take turns, so the echo of one terminal waits behind at most this much of
/// the output of each other one.
const TURN: usize = 16 * 1024;

/// The id of the next connection, as a client of the sessions.
static NEXT_CLIENT: AtomicU64 = AtomicU64::new(1);

/// Local clients and loopback token holders have owner access. Direct
/// connections have a revocable grant tied to their client certificate.
pub(crate) enum Origin {
    Local,
    Remote(Token),
    Direct {
        permissions: crate::direct::Permissions,
        /// The key of this TLS session, which a peer mail link compares.
        mail_key: [u8; 32],
        /// The SHA-256 of the device certificate, the same on each connection.
        device: [u8; 32],
        active: tokio::sync::watch::Receiver<()>,
        address: Option<crate::DirectAddress>,
    },
}

impl Origin {
    async fn revoked(&self) {
        if let Self::Direct { active, .. } = self {
            let _ = active.clone().changed().await;
        } else {
            std::future::pending().await
        }
    }
}

/// The id of a message that is not a request of the protocol.
#[derive(Deserialize)]
struct Id {
    id: u64,
}

/// The things that one connection shares with the engine.
pub(crate) struct Shared {
    pub(crate) retired: tokio::sync::watch::Sender<bool>,
    pub(crate) endpoint: crate::Endpoint,
    pub(crate) display: Arc<Mutex<crate::display::Store>>,
    pub(crate) profile: Option<Arc<crate::access::Profile>>,
    pub(crate) access: crate::access::Sender,
    // An endpoint probe during startup must not trigger an immediate stop.
    pub(crate) greeted: AtomicBool,
    pub(crate) mail: Arc<crate::mailbox::Mail>,
    pub(crate) usage: Arc<crate::agent_tools::usage::Usage>,
    pub(crate) launch: Arc<crate::agent_tools::launch::LaunchPolicy>,
    pub(crate) catalog: Arc<crate::agent_tools::catalog::Catalog>,
    pub(crate) ide: Arc<crate::ide::Ide>,
    /// The settings file of the app (`--app-settings`), with the commands of
    /// the agent programs that the owner set, or none.
    pub(crate) settings: Option<std::path::PathBuf>,
    pub(crate) engine: Arc<Engine>,
    /// Changes after each contraction of what the engine shares with remote
    /// clients, which ends each remote connection (`sharing.rs` of the
    /// engine).
    pub(crate) contracted: Arc<tokio::sync::watch::Sender<u64>>,
    /// The live remote connections, which a hide waits for.
    pub(crate) remotes: Arc<crate::sharing::Remotes>,
    /// The blocking threads of all clients.
    pub(crate) workers: Arc<Semaphore>,
    pub(crate) places: Places,
    /// The time with no byte from a network client after which its
    /// connection ends ([`crate::Limits::silent`]).
    pub(crate) silent: Duration,
    pub(crate) stop: Arc<Stop>,
}

impl Drop for Shared {
    fn drop(&mut self) {
        self.mail.set_peers(false, Vec::new());
    }
}

/// The sessions that one connection attached to, and the signal that one of
/// them, or a watched worktree, has something for it.
struct Attached {
    local_workbench: bool,
    router: Option<Arc<crate::router::SessionRouter>>,
    client: ClientId,
    /// The device fingerprint, or one shared scope for legacy token clients.
    remote: Option<[u8; 32]>,
    permissions: Option<crate::direct::Permissions>,
    /// The grant that the connection of a paired device started with, which
    /// a change of the grant closes.
    active: Option<tokio::sync::watch::Receiver<()>>,
    engine: Arc<Engine>,
    /// The admission of a remote connection (`sharing.rs` of the engine):
    /// each request of it runs under it, and the connection delivers nothing
    /// after a contraction.
    admission: Option<vvorkflow_engine::Admission>,
    /// The lifetime of the connection, for a watch that a worker registers.
    lifetime: Lifetime,
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    wake: Arc<Notify>,
    /// The loose files that `entry.locate` found for this connection.
    loose: Arc<crate::loose::LooseFiles>,
    /// The generation of the connection, which `file.readCopyRange` gives.
    generation: String,
}

/// Whether a connection is open, for the work that a blocking thread does
/// for it: work that would outlive the cleanup of the connection runs only
/// while it is open, and the cleanup waits for work that runs.
#[derive(Clone, Default)]
struct Lifetime(Arc<Mutex<bool>>);

impl Lifetime {
    fn open() -> Lifetime {
        Lifetime(Arc::new(Mutex::new(true)))
    }

    /// Runs `run` when the connection is still open, and keeps the cleanup
    /// waiting until it ends.
    fn while_open<T>(&self, run: impl FnOnce() -> T) -> Option<T> {
        let open = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        open.then(run)
    }

    /// Ends the connection for its workers, and then runs `cleanup`.
    fn close(&self, cleanup: impl FnOnce()) {
        let mut open = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *open = false;
        cleanup();
    }
}

/// Runs `run` as a request of a connection with `admission`: a remote one
/// runs under it.
pub(crate) fn admitted<T>(
    engine: &Engine,
    admission: Option<vvorkflow_engine::Admission>,
    run: impl FnOnce() -> T,
) -> T {
    match admission {
        Some(admission) => engine.admitted(admission, run),
        None => run(),
    }
}

/// The grant of a connection for the engine (`vvorkflow_engine::Grant`):
/// the permissions that it started with, which stay until the grant
/// changes, because each change of the grant ends the connection. A client
/// with a loopback token has each permission.
#[derive(Clone)]
struct ConnectionGrant {
    terminal: bool,
    active: Option<tokio::sync::watch::Receiver<()>>,
}

impl ConnectionGrant {
    /// The grant of a paired device with `permissions`, or of a client with
    /// a loopback token, which has none to check.
    fn new(
        permissions: Option<&crate::direct::Permissions>,
        active: Option<tokio::sync::watch::Receiver<()>>,
    ) -> Self {
        ConnectionGrant {
            terminal: permissions
                .is_none_or(|rights| rights.0.contains(&crate::Permission::Terminal)),
            active,
        }
    }
}

impl vvorkflow_engine::Grant for ConnectionGrant {
    fn terminal(&self) -> bool {
        self.terminal
    }

    fn holds(&self) -> bool {
        // The grant store drops the sender when the grant changes.
        self.active
            .as_ref()
            .is_none_or(|active| active.has_changed().is_ok())
    }
}

impl Attached {
    /// The grant of this connection for a request of the engine.
    fn grant(&self) -> ConnectionGrant {
        ConnectionGrant::new(self.permissions.as_ref(), self.active.clone())
    }

    /// Whether the connection may still deliver: a remote one only while no
    /// contraction came after its admission.
    fn holds(&self) -> bool {
        self.admission
            .is_none_or(|admission| self.engine.admission_holds(admission))
    }

    fn sessions(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Session>>> {
        self.sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Tells the writer of the connection that something waits for it.
    fn waker(&self) -> Arc<dyn Fn() + Send + Sync> {
        let wake = Arc::clone(&self.wake);
        Arc::new(move || wake.notify_one())
    }

    /// The frames and the events that the attached sessions and the watched
    /// worktrees have now, and the first time at which a session has a
    /// delivery that waits for its time. A session that ended is no longer
    /// attached.
    fn take(&self) -> (Vec<Message>, Option<Instant>) {
        let mut messages = Vec::new();
        let mut due: Option<Instant> = None;
        let mut more = false;
        let mut sessions = self.sessions();
        sessions.retain(|id, session| {
            let mut attached = true;
            let (deliveries, rest) = session.take_turn(self.client, TURN);
            more |= rest;
            for delivery in deliveries {
                messages.push(match delivery {
                    Delivery::Screen {
                        columns,
                        rows,
                        bytes,
                    } => Message::binary(
                        Frame::Screen {
                            session: id,
                            columns,
                            rows,
                            bytes: &bytes,
                        }
                        .encode(),
                    ),
                    Delivery::Output { bytes, passive } => Message::binary(
                        Frame::Output {
                            passive,
                            session: id,
                            bytes: &bytes,
                        }
                        .encode(),
                    ),
                    Delivery::Resized { columns, rows } => {
                        event(Event::SessionResized(SessionResized {
                            session: id.clone(),
                            columns,
                            rows,
                        }))
                    }
                    Delivery::Ended(exit) => {
                        attached = false;
                        event(Event::SessionEnded(SessionEnded {
                            session: id.clone(),
                            exit_code: exit.code,
                            signal: exit.signal,
                        }))
                    }
                });
            }
            if attached && let Some(time) = session.due(self.client) {
                due = Some(due.map_or(time, |earlier| earlier.min(time)));
            }
            attached
        });
        drop(sessions);
        if let Some(router) = &self.router {
            router.take(&mut messages);
        }
        for change in self.engine.take_changes(self.client) {
            messages.push(event(Event::WorktreeChanged(WorktreeChanged {
                worktree: change.worktree,
                paths: change.paths,
            })));
        }
        // The writer takes the rest at the next turn, after the answers that
        // wait.
        if more {
            self.wake.notify_one();
        }
        (messages, due)
    }
}

fn event(event: Event) -> Message {
    // A serde type of the protocol always serializes.
    Message::text(serde_json::to_string(&event).unwrap_or_default())
}

/// The time of the last byte that the client took.
#[derive(Debug)]
struct Progress {
    start: Instant,
    last: AtomicU64,
}

impl Progress {
    fn new() -> Self {
        Progress {
            start: Instant::now(),
            last: AtomicU64::new(0),
        }
    }

    fn mark(&self) {
        let now = self.start.elapsed().as_millis() as u64;
        self.last.store(now, Ordering::Relaxed);
    }

    fn idle(&self) -> Duration {
        let now = self.start.elapsed().as_millis() as u64;
        Duration::from_millis(now.saturating_sub(self.last.load(Ordering::Relaxed)))
    }
}

/// A stream that marks each byte that it writes, and each byte that it
/// reads.
struct Tracked<S> {
    stream: S,
    progress: Arc<Progress>,
    heard: Arc<Progress>,
}

impl<S: AsyncRead + Unpin> AsyncRead for Tracked<S> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        let before = buf.filled().len();
        let poll = Pin::new(&mut this.stream).poll_read(cx, buf);
        if matches!(poll, Poll::Ready(Ok(()))) && buf.filled().len() > before {
            this.heard.mark();
        }
        poll
    }
}

/// Returns when a network client sent no byte for `limit`
/// ([`crate::Limits::silent`]): a laptop that sleeps or a phone that changes
/// its network leaves no error on the socket, and its connection would keep
/// a place, its watches and the answers of the terminal queries. After half
/// of `limit` with no byte, it sends the client a ping, on the queue of the
/// writer, and waits for any byte, such as the pong.
async fn silent(heard: &Progress, send: &mpsc::Sender<Message>, limit: Duration) {
    let ping = limit / 2;
    // The time of the last byte before the last ping.
    let mut pinged = None;
    loop {
        let idle = heard.idle();
        if idle >= limit {
            return;
        }
        if idle < ping {
            tokio::time::sleep(ping - idle).await;
            continue;
        }
        // One ping after each byte: a client that answered gets the next.
        let last = heard.last.load(Ordering::Relaxed);
        if pinged != Some(last) {
            // A full queue already waits for the client.
            let _ = send.try_send(Message::Ping(Default::default()));
            pinged = Some(last);
        }
        tokio::time::sleep(limit - idle).await;
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Tracked<S> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        let poll = Pin::new(&mut this.stream).poll_write(cx, buf);
        if let Poll::Ready(Ok(count)) = poll
            && count > 0
        {
            this.progress.mark();
        }
        poll
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stream).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stream).poll_shutdown(cx)
    }
}

/// The places of the clients after their handshake, in the pool of their
/// path. The mail of agents and of other engines has a pool of its own, so
/// that the lasting mail connections of many agents never take the place of
/// a workbench or of the vv CLI.
pub(crate) struct Places {
    clients: Arc<Semaphore>,
    mail: Arc<Semaphore>,
}

impl Places {
    pub(crate) fn new(limits: &crate::Limits) -> Self {
        Self {
            clients: Arc::new(Semaphore::new(limits.clients)),
            mail: Arc::new(Semaphore::new(limits.mail)),
        }
    }

    /// A place in the pool of `path`, or the reason when the pool is full.
    fn take(&self, path: &str) -> Result<OwnedSemaphorePermit, &'static str> {
        let (pool, full) = if path == crate::mailbox::PATH || path == crate::mailbox::peers::PATH {
            (&self.mail, "Too many mail connections.")
        } else {
            (&self.clients, "Too many clients.")
        };
        Arc::clone(pool).try_acquire_owned().map_err(|_| full)
    }
}

/// A handshake that the engine refuses, with its status and the reason.
fn refused(status: StatusCode, reason: &str) -> ErrorResponse {
    let mut refusal = ErrorResponse::new(Some(reason.to_owned()));
    *refusal.status_mut() = status;
    refusal
}

/// Serves one client until it leaves, until `hello` fails or does not come
/// in the `hello` time, until the client takes no byte for [`WRITE_TIME`],
/// or until it sends `shutdown`, which then stops the engine after the
/// answer. Then the connection detaches from its sessions, which continue.
pub(crate) async fn serve<S>(stream: S, shared: Arc<Shared>, mut client: Client, origin: Origin)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let deadline = client.deadline;
    let progress = Arc::new(Progress::new());
    let heard = Arc::new(Progress::new());
    let stream = Tracked {
        stream,
        progress: Arc::clone(&progress),
        heard: Arc::clone(&heard),
    };
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE));
    let mut access = false;
    let mut workbench = matches!(origin, Origin::Direct { .. }) && shared.profile.is_some();
    let mut mailbox = false;
    let mut peer = None;
    let mut place = None;
    // A remote client shows its token in the handshake, before any message.
    #[allow(
        clippy::result_large_err,
        reason = "the handshake callback of tungstenite has this error type"
    )]
    let admit = |request: &HandshakeRequest, mut response: HandshakeResponse| {
        let response = match &origin {
            // This path authenticates both engines with the mail key before
            // exchanging any data. It cannot reach app or local CLI requests.
            Origin::Remote(token) if request.uri().path() == crate::mailbox::peers::PATH => {
                peer = Some((token.mail_key(), None));
                Ok(response)
            }
            Origin::Remote(token)
                if !token.admits(
                    request
                        .headers()
                        .get(AUTHORIZATION)
                        .map(|value| value.as_bytes()),
                ) =>
            {
                Err(refused(
                    StatusCode::UNAUTHORIZED,
                    "The token is missing or wrong.",
                ))
            }
            Origin::Direct {
                permissions,
                mail_key,
                address,
                ..
            } if request.uri().path() == crate::mailbox::peers::PATH && permissions.mail() => {
                peer = Some((*mail_key, address.clone()));
                Ok(response)
            }
            Origin::Direct { permissions, .. }
                if request.uri().path() == "/" && permissions.app() =>
            {
                Ok(response)
            }
            Origin::Direct { .. } => Err(refused(StatusCode::FORBIDDEN, "Device access denied.")),
            Origin::Local if request.uri().path() == crate::access::PATH => {
                access = true;
                Ok(response)
            }
            Origin::Local if request.uri().path() == crate::mailbox::PATH => {
                mailbox = true;
                Ok(response)
            }
            Origin::Local => {
                workbench = request.uri().path() == crate::router::WORKBENCH;
                let scope = shared
                    .profile
                    .as_ref()
                    .map_or(crate::router::STANDALONE, |profile| profile.key.as_str());
                if let Ok(key) = scope.parse() {
                    response.headers_mut().insert(crate::router::PROFILE, key);
                }
                Ok(response)
            }
            _ => Ok(response),
        }?;
        // The pool of the path has a place for the connection until it ends.
        // A mail link of another engine takes its place only after it
        // proved the mail key, below.
        if peer.is_none() {
            let taken = shared.places.take(request.uri().path());
            place = Some(taken.map_err(|full| refused(StatusCode::SERVICE_UNAVAILABLE, full))?);
        }
        Ok(response)
    };
    let handshake = tokio_tungstenite::accept_hdr_async_with_config(stream, admit, Some(config));
    let result = tokio::select! {
        biased;
        () = origin.revoked() => return,
        result = tokio::time::timeout_at(deadline, handshake) => result,
    };
    let Ok(Ok(socket)) = result else {
        return;
    };
    let _place = place;
    if let Some((key, address)) = peer {
        // Until it proves the mail key, by the deadline of its handshake,
        // the link keeps its place for handshakes, and takes no mail place:
        // a peer that proves nothing never keeps out the mail of the agents.
        let admit = || {
            client.shook_hands();
            shared.places.take(crate::mailbox::peers::PATH).ok()
        };
        tokio::select! {
            biased;
            () = origin.revoked() => (),
            () = crate::mailbox::peers::accept(socket, &shared.mail, key, address, deadline, admit) => (),
        }
        return;
    }
    client.shook_hands();
    if access {
        crate::access::serve(
            socket,
            &shared.access,
            &shared.mail,
            (&shared.engine, &shared.remotes),
        )
        .await;
        return;
    }
    if mailbox {
        crate::mailbox::serve(
            socket,
            &shared,
            deadline,
            NEXT_CLIENT.fetch_add(1, Ordering::Relaxed),
        )
        .await;
        return;
    }
    let (sink, mut source) = socket.split();
    // The subscription comes before the admission, so that each contraction
    // after the admission ends the connection.
    let mut contracted = shared.contracted.subscribe();
    let client = NEXT_CLIENT.fetch_add(1, Ordering::Relaxed);
    // A hide waits until this connection is gone: the admission and the
    // registration are one step, and the registration stays until the
    // writer stopped and the socket closed.
    let (admission, registration) = match origin {
        Origin::Local => (None, None),
        _ => {
            let (engine, remotes) = (Arc::clone(&shared.engine), Arc::clone(&shared.remotes));
            match tokio::task::spawn_blocking(move || remotes.admit(&engine, client)).await {
                Ok((admission, registration)) => (Some(admission), Some(registration)),
                Err(_) => (None, None),
            }
        }
    };
    let (send, outbox) = mpsc::channel::<Message>(64);
    let wake = Arc::new(Notify::new());
    let router = (workbench && shared.profile.as_ref().is_none_or(|p| p.active())).then(|| {
        Arc::new(crate::router::SessionRouter::new(
            shared.endpoint.clone(),
            crate::router::Scope {
                profile: shared.profile.as_ref().map(|p| p.key.clone()),
                require_profile: !matches!(origin, Origin::Local),
            },
            wake.clone(),
        ))
    });
    let attached = Arc::new(Attached {
        local_workbench: workbench && matches!(origin, Origin::Local) && shared.profile.is_some(),
        router,
        client,
        remote: match &origin {
            Origin::Local => None,
            Origin::Remote(_) => Some([0; 32]),
            Origin::Direct { device, .. } => Some(*device),
        },
        permissions: match &origin {
            Origin::Direct { permissions, .. } => Some(permissions.clone()),
            _ => None,
        },
        active: match &origin {
            Origin::Direct { active, .. } => Some(active.clone()),
            _ => None,
        },
        engine: Arc::clone(&shared.engine),
        admission,
        lifetime: Lifetime::open(),
        sessions: Mutex::default(),
        wake,
        loose: Arc::default(),
        generation: uuid::Uuid::new_v4().simple().to_string(),
    });
    let mut writer = tokio::spawn(write(sink, outbox, Arc::clone(&attached), progress));
    let mut requests = JoinSet::new();
    let greeted = AtomicBool::new(false);
    let stopping = AtomicBool::new(false);

    // A local client keeps its connection when the sharing contracts. A
    // remote one with no admission ends at once.
    let remote = !matches!(origin, Origin::Local);
    if remote && admission.is_none() {
        contracted.mark_changed();
    }
    let mut retired = shared.retired.subscribe();
    let writer_state = tokio::select! {
        biased;
        () = origin.revoked() => { writer.abort(); Writer::Aborted },
        Ok(()) = contracted.changed(), if remote => { writer.abort(); Writer::Aborted },
        // After a final handover of the primary role, a client of another
        // device connects again, to the new primary, which serves its files
        // and forwards the sessions of this engine. A local workbench gets
        // `engine.retired` instead.
        () = handed_over(&mut retired), if remote => {
            close(&send, CloseCode::Restart, "A newer engine serves this computer. Connect again.").await;
            Writer::Running
        }
        () = read(&mut source, &send, &mut requests, &greeted, &stopping, &shared, &attached) => Writer::Running,
        () = hello_expires(&greeted, deadline) => Writer::Running,
        // A network client that answers no ping is gone: nothing more goes
        // to it.
        () = silent(&heard, &send, shared.silent), if remote => { writer.abort(); Writer::Aborted },
        _ = &mut writer => Writer::Stopped,
    };
    // The requests that wait or run end with the connection. A request on a
    // blocking thread finishes there, and keeps its worker until it ends.
    requests.abort_all();
    for (_, session) in attached.sessions().drain() {
        session.detach(attached.client);
    }
    // A watch that a worker registers after this never comes, and no token
    // of a loose file is issued or used after this.
    attached.lifetime.close(|| {
        shared.engine.forget_watches(attached.client);
        attached.loose.close();
    });
    drop(send);
    stop_writer(writer, writer_state).await;
    // The socket closes before the registration goes.
    drop(source);
    drop(registration);
    if stopping.load(Ordering::Acquire) {
        shared.stop.finish();
    }
}

/// The writer of a connection when its reads end.
enum Writer {
    /// It sends what is left, for [`CLOSE_TIME`] at most.
    Running,
    /// It stops at its next await, and sends nothing more: the device lost
    /// its access.
    Aborted,
    /// It already stopped.
    Stopped,
}

/// Returns when the writer stopped and dropped its half of the socket. An
/// aborted task stops at its next await, so the wait for it is short.
async fn stop_writer(mut writer: tokio::task::JoinHandle<()>, state: Writer) {
    match state {
        Writer::Stopped => return,
        Writer::Running => {
            if tokio::time::timeout(CLOSE_TIME, &mut writer).await.is_ok() {
                return;
            }
        }
        Writer::Aborted => {}
    }
    writer.abort();
    let _ = writer.await;
}

/// Reads the requests of the client until the connection ends. Sets
/// `stopping` at `shutdown`, before the answer.
async fn read<S>(
    source: &mut SplitStream<WebSocketStream<S>>,
    send: &mpsc::Sender<Message>,
    requests: &mut JoinSet<()>,
    greeted: &AtomicBool,
    stopping: &AtomicBool,
    shared: &Shared,
    attached: &Attached,
) where
    S: AsyncRead + AsyncWrite + Unpin,
{
    // Only clients that read mail receive an invalidation. Coalesce all
    // changes until the next read, including while the view is closed.
    let mut mail = shared.mail.updates();
    let mut watching_mail = false;
    let mut usage = shared.usage.updates();
    // The launch policy and the catalog work as the mail does.
    let mut launch = shared.launch.updates();
    let mut watching_launch = false;
    let mut catalog = shared.catalog.updates();
    let mut watching_catalog = false;
    // The IDE events stay on until the connection ends or watches again.
    let mut ide = None;
    let mut searches = crate::search::Searches::default();
    let workspace = Arc::new(Mutex::new(vvorkflow_engine::WorkspaceWatch::default()));
    let changed = Arc::new(Notify::new());
    let mut watching_workspace = false;
    let mut retired = shared.retired.subscribe();
    let mut announced = false;
    // Earlier protocol 12 clients do not echo the version they opened.
    let last_open = Arc::new(Mutex::new(None::<(String, Option<String>)>));
    let mut routing = attached
        .router
        .as_ref()
        .map(|router| crate::router::Routing::start(Arc::clone(router), send.clone()));
    loop {
        // A request that no earlier engine has comes back here once.
        let (id, request, returned) = tokio::select! {
            next = source.next() => match next {
                Some(Ok(message)) => match request_of(message, send).await {
                    Read::Request(id, request) => (id, *request, false),
                    Read::Next => continue,
                    Read::End => return,
                },
                _ => return,
            },
            Some((id, request)) = crate::router::Routing::unrouted(&mut routing) => {
                (id, request, true)
            }
            () = async { drop(retired.wait_for(|done| *done).await) },
                if attached.local_workbench && !announced && greeted.load(Ordering::Acquire) => {
                announced = true;
                if send.send(event(Event::EngineRetired(Done {}))).await.is_err() { return; }
                continue;
            }
            () = changed.notified(), if watching_workspace => {
                watching_workspace = false;
                if send.send(event(Event::WorkspaceChanged(Done {}))).await.is_err() { return; }
                continue;
            }
            agent = usage.changed() => {
                let changed = vvorkflow_protocol::AgentUsageChanged { agent };
                if send.send(event(Event::AgentUsageChanged(changed))).await.is_err() { return; }
                continue;
            }
            _ = mail.changed(), if watching_mail => {
                watching_mail = false;
                if send.send(event(Event::MailChanged(vvorkflow_protocol::MailChanged {}))).await.is_err() { return; }
                continue;
            }
            _ = launch.changed(), if watching_launch => {
                watching_launch = false;
                let changed = Event::LaunchPolicyChanged(vvorkflow_protocol::LaunchPolicyChanged {});
                if send.send(event(changed)).await.is_err() { return; }
                continue;
            }
            _ = catalog.changed(), if watching_catalog => {
                watching_catalog = false;
                let changed = Event::AgentCatalogChanged(vvorkflow_protocol::AgentCatalogChanged {});
                if send.send(event(changed)).await.is_err() { return; }
                continue;
            }
            next = crate::ide::next(&mut ide) => {
                let Some(next) = next else {
                    ide = None;
                    continue;
                };
                if send.send(event(next)).await.is_err() { return; }
                continue;
            }
        };
        // Forget the requests that ended, so that the set stays small.
        while requests.try_join_next().is_some() {}
        // Only /workbench/v1 on the local endpoint of a desktop profile.
        // A direct peer can have a router too. A token has no grant list.
        let display = if matches!(
            request,
            Request::ReadDisplay(_) | Request::PublishDisplay(_) | Request::InvalidateDisplay(_)
        ) {
            let Some(profile) = shared
                .profile
                .as_ref()
                .filter(|_| attached.remote.is_none() && attached.router.is_some())
            else {
                answer(
                    send,
                    id,
                    Err(refusal(
                        ErrorCode::PermissionDenied,
                        "Local display only.".into(),
                    )),
                )
                .await;
                continue;
            };
            Some((Arc::clone(&shared.display), Arc::clone(profile)))
        } else {
            None
        };
        if attached
            .permissions
            .as_ref()
            .is_some_and(|rights| !rights.allows(&request))
        {
            answer(
                send,
                id,
                Err(refusal(
                    ErrorCode::PermissionDenied,
                    "Device access denied.".into(),
                )),
            )
            .await;
            continue;
        }
        let target = match &request {
            Request::AttachSession(r) => Some(&r.session),
            Request::DetachSession(r) | Request::ClearSession(r) | Request::KillSession(r) => {
                Some(&r.session)
            }
            Request::ResizeSession(r) => Some(&r.session),
            Request::WriteSession(r) => Some(&r.session),
            _ => None,
        }
        .cloned();
        if !returned
            && greeted.load(Ordering::Acquire)
            && let Some(routing) = &routing
            && let Some(target) = &target
            && shared.engine.sessions().get(target).is_err()
        {
            if !routing.forward(id, target.clone(), request) {
                close(send, CloseCode::Policy, "Too many open requests.").await;
                return;
            }
            continue;
        }
        match request {
            Request::Hello(hello) => match shared.engine.hello(hello) {
                Ok(mut welcome) => {
                    welcome.engine_version = Some(crate::ENGINE_VERSION.into());
                    welcome.build_label = Some(crate::BUILD_LABEL.into());
                    welcome.permissions = attached
                        .permissions
                        .as_ref()
                        .map(|rights| rights.0.iter().copied().collect());
                    greeted.store(true, Ordering::Release);
                    shared.greeted.store(true, Ordering::Release);
                    answer(send, id, Ok(Response::Welcome(welcome))).await;
                }
                Err(error) => {
                    answer(send, id, Err(error)).await;
                    close(send, CloseCode::Policy, "The protocol versions differ.").await;
                    return;
                }
            },
            Request::Shutdown(shutdown) => {
                let sessions = Arc::clone(shared.engine.sessions());
                let force = shutdown.force == Some(true);
                if !force && let Err(error) = sessions.close_if_idle() {
                    answer(send, id, Err(error)).await;
                    continue;
                }
                stopping.store(true, Ordering::Release);
                shared.stop.begin().await;
                if force {
                    let _ = tokio::task::spawn_blocking(move || sessions.end_all()).await;
                }
                answer(send, id, Ok(Response::Done(Done {}))).await;
                close(send, CloseCode::Away, "The engine stops.").await;
                return;
            }
            _ if !greeted.load(Ordering::Acquire) => {
                let message = "Send hello first.".to_owned();
                answer(
                    send,
                    id,
                    Err(refusal(ErrorCode::FailedPrecondition, message)),
                )
                .await;
            }
            _ if target.is_none()
                && !matches!(request, Request::ListSessions(_))
                && shared.profile.as_ref().is_some_and(|p| !p.active()) =>
            {
                answer(
                    send,
                    id,
                    Err(refusal(
                        ErrorCode::FailedPrecondition,
                        crate::access::SECONDARY.into(),
                    )),
                )
                .await;
            }
            Request::ReadMail(_) => {
                mail.borrow_and_update();
                watching_mail = true;
                let snapshot = shared.mail.snapshot();
                answer(send, id, Ok(Response::Mail(snapshot))).await;
            }
            Request::ReadLaunchPolicy(_) => {
                launch.borrow_and_update();
                watching_launch = true;
                answer(send, id, Ok(Response::LaunchPolicy(shared.launch.get()))).await;
            }
            Request::WatchIde(WatchIde { workspace: None }) => {
                // A watch of no workspace ends the watch of the connection.
                ide = None;
                answer(send, id, Ok(Response::Done(Done {}))).await;
            }
            Request::WatchIde(watch) => {
                // The check of a remote client resolves the path of the
                // workspace: it runs on a blocking thread under the admission
                // of the connection, as the other checks do, and the reader
                // waits for it so that the next request sees the watch.
                let value = if attached.remote.is_some() {
                    let request = Request::WatchIde(watch.clone());
                    let (engine, admission) = (Arc::clone(&shared.engine), attached.admission);
                    tokio::task::spawn_blocking(move || {
                        admitted(&engine, admission, || {
                            engine.refuse_outside_projects(&request)
                        })
                    })
                    .await
                    .unwrap_or_else(|error| {
                        let message = format!("The request stopped: {error}");
                        Err(refusal(ErrorCode::FailedPrecondition, message))
                    })
                } else {
                    Ok(())
                }
                .map(|()| {
                    // A peer gets `session.created` only with the terminal
                    // grant; a local client has each grant.
                    let terminal = attached
                        .permissions
                        .as_ref()
                        .is_none_or(|rights| rights.0.contains(&crate::Permission::Terminal));
                    let scope = crate::ide::IdeScope {
                        workspace: watch.workspace.unwrap_or_default(),
                        terminal,
                    };
                    ide = Some(shared.ide.watch(scope));
                    Response::Done(Done {})
                });
                answer(send, id, value).await;
            }
            Request::ListSessions(list) => {
                // Register before returning each id. A shell that already
                // ended belongs neither in the answer nor in a new watch.
                let watch = list.watch_ends == Some(true);
                let mut live = shared.engine.list_sessions(list);
                if watch {
                    let mut watched = attached.sessions();
                    live.retain(|info| {
                        let Ok(session) = shared.engine.sessions().get(&info.id) else {
                            return false;
                        };
                        if !session.watch_end(attached.client, attached.waker()) {
                            return false;
                        }
                        watched.insert(info.id.clone(), session);
                        true
                    });
                }
                if let Some(routing) = &routing {
                    if !routing.list(id, live) {
                        close(send, CloseCode::Policy, "Too many open requests.").await;
                        return;
                    }
                    continue;
                }
                answer(send, id, Ok(Response::Sessions(live))).await;
            }
            Request::AttachSession(target) => {
                let value = shared
                    .engine
                    .sessions()
                    .get(&target.session)
                    .and_then(|session| {
                        let info = session.attach_with_options(
                            attached.client,
                            attached.waker(),
                            target.passive_output.unwrap_or(false),
                        )?;
                        attached.sessions().insert(target.session, session);
                        Ok(Response::Session(vvorkflow_engine::session_info(info)))
                    });
                let attached_now = value.is_ok();
                answer(send, id, value).await;
                // The screen goes after the answer: the answer is in the
                // outbox, which the writer takes first.
                if attached_now {
                    attached.wake.notify_one();
                }
            }
            Request::DetachSession(target) => {
                {
                    let mut sessions = attached.sessions();
                    if let Some(session) = sessions.get(&target.session)
                        && !session.detach_output(attached.client)
                    {
                        sessions.remove(&target.session);
                    }
                }
                answer(send, id, Ok(Response::Done(Done {}))).await;
            }
            Request::HideSession(target) => {
                let hidden = attached
                    .sessions()
                    .get(&target.session)
                    .is_some_and(|session| session.hide(attached.client));
                let value = if hidden {
                    Ok(Response::Done(Done {}))
                } else {
                    Err(refusal(
                        ErrorCode::NotFound,
                        "The connection is not attached to this session.".into(),
                    ))
                };
                answer(send, id, value).await;
            }
            Request::WriteSession(write) => {
                let value = base64::engine::general_purpose::STANDARD
                    .decode(&write.data)
                    .map_err(|error| {
                        refusal(
                            ErrorCode::InvalidArgument,
                            format!("The data is not Base64: {error}."),
                        )
                    })
                    .and_then(|data| {
                        vvorkflow_engine::input_trace::mark("engine", &data);
                        let session = shared.engine.sessions().get(&write.session)?;
                        session.write(&data)?;
                        // The client that types answers the queries.
                        session.note_active(attached.client);
                        Ok(())
                    })
                    .map(|()| Response::Done(Done {}));
                answer(send, id, value).await;
            }
            Request::UnwatchWorktree(target) => {
                let value = if attached.remote.is_some() {
                    let request = Request::UnwatchWorktree(target.clone());
                    shared.engine.refuse_outside_projects(&request)
                } else {
                    Ok(())
                }
                .map(|()| {
                    shared
                        .engine
                        .unwatch_worktree(&target.worktree, attached.client);
                    Response::Done(Done {})
                });
                answer(send, id, value).await;
            }
            Request::ClearSession(clear) => {
                let value = shared
                    .engine
                    .sessions()
                    .get(&clear.session)
                    .and_then(|session| {
                        session.clear()?;
                        session.note_active(attached.client);
                        Ok(())
                    })
                    .map(|()| Response::Done(Done {}));
                answer(send, id, value).await;
            }
            Request::ResizeSession(resize) => {
                let value = shared
                    .engine
                    .sessions()
                    .get(&resize.session)
                    .and_then(|session| {
                        session.resize(resize.columns, resize.rows, resize.pixels)?;
                        session.note_active(attached.client);
                        Ok(())
                    })
                    .map(|()| Response::Done(Done {}));
                answer(send, id, value).await;
            }
            request => {
                // The reader never waits for a place, so that it always sees
                // the end of the connection.
                if requests.len() >= MAX_OPEN_REQUESTS {
                    close(send, CloseCode::Policy, "Too many open requests.").await;
                    return;
                }
                if let Request::SearchFiles(files) = request {
                    let stop = searches.list();
                    let engine = Arc::clone(&shared.engine);
                    let workers = Arc::clone(&shared.workers);
                    let (send, remote) = (send.clone(), attached.remote.is_some());
                    let admission = attached.admission;
                    requests.spawn(async move {
                        let Ok(worker) = workers.acquire_owned().await else {
                            return;
                        };
                        let value = tokio::task::spawn_blocking(move || {
                            let _worker = worker;
                            admitted(&engine, admission, || {
                                if remote {
                                    let request = Request::SearchFiles(files.clone());
                                    engine.refuse_outside_projects(&request)?;
                                }
                                engine.search_files(&files, &stop)
                            })
                        })
                        .await
                        .unwrap_or_else(|error| {
                            let message = format!("The request stopped: {error}");
                            Err(refusal(ErrorCode::FailedPrecondition, message))
                        });
                        answer(&send, id, value.map(Response::FileMatches)).await;
                    });
                    continue;
                }
                if let Request::SearchText(_) | Request::SearchMore(_) | Request::CancelSearch(_) =
                    &request
                {
                    let search = match request {
                        Request::SearchText(text) => {
                            let search = searches.start();
                            run_search(&shared.engine, &shared.workers, attached, text, &search);
                            Some(search)
                        }
                        Request::SearchMore(more) => searches.get(more.search),
                        Request::CancelSearch(cancel) => {
                            searches.stop(cancel.search);
                            answer(send, id, Ok(Response::Done(Done {}))).await;
                            continue;
                        }
                        _ => unreachable!(),
                    };
                    let Some(search) = search else {
                        let message = "The search ended.".to_owned();
                        answer(send, id, Err(refusal(ErrorCode::NotFound, message))).await;
                        continue;
                    };
                    let send = send.clone();
                    requests.spawn(async move {
                        answer(&send, id, search.page().await.map(Response::Search)).await;
                    });
                    continue;
                }
                if let Request::ReadMailHistory(_) | Request::ClearMailHistory(_) = &request {
                    // A read arms the same `mail.changed` as `mail.read`.
                    if let Request::ReadMailHistory(_) = &request {
                        mail.borrow_and_update();
                        watching_mail = true;
                    }
                    // The thread of the history reads its encrypted files.
                    let history = Arc::clone(&shared.mail);
                    let send = send.clone();
                    requests.spawn(async move {
                        let value = match request {
                            Request::ReadMailHistory(read) => {
                                history.read_history(&read).await.map(Response::MailHistory)
                            }
                            Request::ClearMailHistory(clear) => history
                                .clear_history(clear.target.as_ref())
                                .await
                                .map(|()| Response::Done(Done {})),
                            _ => unreachable!(),
                        };
                        answer(&send, id, value).await;
                    });
                    continue;
                }
                if let Request::SetLaunchPolicy(_) | Request::ReadAgentCatalog(_) = &request {
                    if let Request::ReadAgentCatalog(_) = &request {
                        catalog.borrow_and_update();
                        watching_catalog = true;
                    }
                    // A write of a private file, or a refresh that runs the
                    // agent programs, waits on a blocking thread.
                    let (launch, catalog) =
                        (Arc::clone(&shared.launch), Arc::clone(&shared.catalog));
                    let settings = shared.settings.clone();
                    let send = send.clone();
                    requests.spawn(async move {
                        let value = tokio::task::spawn_blocking(move || match request {
                            Request::SetLaunchPolicy(policy) => {
                                // The arguments that the owner set for each
                                // agent program in the settings of the app.
                                let owner = |agent: &str| {
                                    let settings = settings.as_deref();
                                    let (_, args) =
                                        crate::ide::commands::owner_command(settings, agent);
                                    crate::ide::spawn::owner_choices(&args)
                                };
                                launch.set(policy, &owner).map(Response::LaunchPolicySaved)
                            }
                            Request::ReadAgentCatalog(read) if read.refresh == Some(true) => {
                                Ok(Response::AgentCatalogs(catalog.refresh()))
                            }
                            // A read reads a program again after its update.
                            Request::ReadAgentCatalog(_) => {
                                Ok(Response::AgentCatalogs(catalog.read_current()))
                            }
                            _ => unreachable!(),
                        })
                        .await
                        .unwrap_or_else(|error| {
                            let message = format!("The request stopped: {error}");
                            Err(refusal(ErrorCode::FailedPrecondition, message))
                        });
                        answer(&send, id, value).await;
                    });
                    continue;
                }
                if let Request::ReadAgentUsage(query) = request {
                    let complete = usage.begin(query.agent);
                    // Each provider allows one in-flight read. Keep the
                    // worker pool and this connection free for terminal I/O.
                    let usage = Arc::clone(&shared.usage);
                    let send = send.clone();
                    requests.spawn(async move {
                        let (version, value) = usage.read(query.agent, query.refresh).await;
                        answer(&send, id, Ok(Response::AgentUsage(value))).await;
                        // Queue this reply before an event for a newer version.
                        complete(version);
                    });
                    continue;
                }
                if let Request::LocateEntry(locate) = request {
                    let engine = Arc::clone(&shared.engine);
                    let workers = Arc::clone(&shared.workers);
                    let (send, loose) = (send.clone(), Arc::clone(&attached.loose));
                    let admission = attached.admission;
                    requests.spawn(async move {
                        let Ok(worker) = workers.acquire_owned().await else {
                            return;
                        };
                        let value = tokio::task::spawn_blocking(move || {
                            let _worker = worker;
                            let location = admitted(&engine, admission, || {
                                engine.locate_entry(&locate.path, &locate.worktrees)
                            });
                            let issue = crate::loose::Issue {
                                engine: &engine,
                                admission,
                                worktrees: locate.worktrees,
                                now: std::time::Instant::now(),
                            };
                            Response::Located(loose.answer(location, issue))
                        })
                        .await
                        .map_err(|error| {
                            let message = format!("The request stopped: {error}");
                            refusal(ErrorCode::FailedPrecondition, message)
                        });
                        answer(&send, id, value).await;
                    });
                    continue;
                }
                if let Request::ResolveLoose(resolve) = request {
                    if attached.remote.is_some() {
                        let request = Request::ResolveLoose(resolve);
                        let value = shared.engine.refuse_outside_projects(&request);
                        answer(send, id, value.map(|()| Response::Done(Done {}))).await;
                        continue;
                    }
                    let engine = Arc::clone(&shared.engine);
                    let workers = Arc::clone(&shared.workers);
                    let (send, loose) = (send.clone(), Arc::clone(&attached.loose));
                    let lifetime = attached.lifetime.clone();
                    requests.spawn(async move {
                        let Ok(worker) = workers.acquire_owned().await else {
                            return;
                        };
                        let value = tokio::task::spawn_blocking(move || {
                            let _worker = worker;
                            // The open commits only while the connection is
                            // active: its cleanup runs after its end.
                            let now = std::time::Instant::now();
                            let file = lifetime
                                .while_open(|| loose.file(&resolve.token, &engine, now))
                                .flatten();
                            loose_entry(file)
                        })
                        .await
                        .map_err(|error| {
                            let message = format!("The request stopped: {error}");
                            refusal(ErrorCode::FailedPrecondition, message)
                        })
                        .and_then(|value| value);
                        answer(&send, id, value).await;
                    });
                    continue;
                }
                if let Request::OpenLoose(_)
                | Request::CloseLoose(_)
                | Request::ReadLoose(_)
                | Request::WriteLoose(_)
                | Request::CreateLoose(_) = &request
                {
                    // A tab of a file outside the worktrees is only of the
                    // local app.
                    if attached.remote.is_some() {
                        let value = shared.engine.refuse_outside_projects(&request);
                        answer(send, id, value.map(|()| Response::Done(Done {}))).await;
                        continue;
                    }
                    let engine = Arc::clone(&shared.engine);
                    let workers = Arc::clone(&shared.workers);
                    let (send, loose) = (send.clone(), Arc::clone(&attached.loose));
                    let lifetime = attached.lifetime.clone();
                    requests.spawn(async move {
                        let Ok(worker) = workers.acquire_owned().await else {
                            return;
                        };
                        let value = tokio::task::spawn_blocking(move || {
                            let _worker = worker;
                            // Each request commits only while the connection
                            // is active: its cleanup runs after its end.
                            let now = std::time::Instant::now();
                            lifetime
                                .while_open(|| loose_tab(&engine, &loose, request, now))
                                .unwrap_or_else(|| {
                                    let message = "The connection ended.".to_owned();
                                    Err(refusal(ErrorCode::FailedPrecondition, message))
                                })
                        })
                        .await
                        .map_err(|error| {
                            let message = format!("The request stopped: {error}");
                            refusal(ErrorCode::FailedPrecondition, message)
                        })
                        .and_then(|value| value);
                        answer(&send, id, value).await;
                    });
                    continue;
                }
                if let Request::ReadCopyRange(read) = request {
                    // The worktree of an entry is in the reach of a remote
                    // client, as for each request of a worktree.
                    if attached.remote.is_some()
                        && let Err(error) = shared
                            .engine
                            .refuse_outside_projects(&Request::ReadCopyRange(read.clone()))
                    {
                        answer(send, id, Err(error)).await;
                        continue;
                    }
                    let engine = Arc::clone(&shared.engine);
                    let workers = Arc::clone(&shared.workers);
                    let (send, loose) = (send.clone(), Arc::clone(&attached.loose));
                    let (lifetime, admission) = (attached.lifetime.clone(), attached.admission);
                    let generation = attached.generation.clone();
                    requests.spawn(async move {
                        let Ok(worker) = workers.acquire_owned().await else {
                            return;
                        };
                        let value = tokio::task::spawn_blocking(move || {
                            let _worker = worker;
                            copy_range(&engine, &loose, &lifetime, admission, &read, &generation)
                                .map(Response::CopyRange)
                        })
                        .await
                        .map_err(|error| {
                            let message = format!("The request stopped: {error}");
                            refusal(ErrorCode::FailedPrecondition, message)
                        })
                        .and_then(|value| value);
                        answer(&send, id, value).await;
                    });
                    continue;
                }
                if let Request::ForgetWorkspace(forget) = request {
                    let earlier = crate::router::SessionRouter::earlier(shared);
                    let (engine, ide) = (Arc::clone(&shared.engine), Arc::clone(&shared.ide));
                    let (send, admission) = (send.clone(), attached.admission);
                    requests.spawn(async move {
                        let value =
                            forget_workspace(engine, &ide, earlier, forget, admission).await;
                        answer(&send, id, value).await;
                    });
                    continue;
                }
                let engine = Arc::clone(&shared.engine);
                let workers = Arc::clone(&shared.workers);
                let send = send.clone();
                // A watch starts on a blocking thread too: it reads the git
                // status and the folders of the worktree.
                let (client, wake) = (attached.client, attached.waker());
                if matches!(&request, Request::OpenWorkspace(open) if open.watch == Some(true)) {
                    watching_workspace = true;
                }
                let last_open = Arc::clone(&last_open);
                let workspace = Arc::clone(&workspace);
                let changed = Arc::clone(&changed);
                let (remote, admission) = (attached.remote, attached.admission);
                let grant = attached.grant();
                let lifetime = attached.lifetime.clone();
                requests.spawn(async move {
                    let Ok(worker) = workers.acquire_owned().await else {
                        return;
                    };
                    let value = tokio::task::spawn_blocking(move || {
                        let _worker = worker;
                        if let Some((display, profile)) = display {
                            let mut store = display.lock().unwrap();
                            let _primary = profile.writing().map_err(|_| {
                                refusal(
                                    ErrorCode::FailedPrecondition,
                                    crate::access::SECONDARY.into(),
                                )
                            })?;
                            return store.request(request);
                        }
                        match (request, remote) {
                            (Request::OpenWorkspace(target), remote)
                                if target.watch == Some(true) =>
                            {
                                admitted(&engine, admission, || {
                                    workspace
                                        .lock()
                                        .unwrap()
                                        .read(&engine, target, remote.is_some(), move || {
                                            changed.notify_one()
                                        })
                                        .map(Response::Workspace)
                                })
                            }
                            (Request::WatchWorktree(target), remote) => {
                                admitted(&engine, admission, || {
                                    if remote.is_some() {
                                        engine.refuse_outside_projects(&Request::WatchWorktree(
                                            target.clone(),
                                        ))?;
                                    }
                                    // A watch registers only while the
                                    // connection is open; the engine
                                    // refuses one after a contraction.
                                    lifetime
                                        .while_open(|| {
                                            engine.watch_worktree(&target.worktree, client, wake)
                                        })
                                        .unwrap_or_else(|| {
                                            let message = "The connection ended.".to_owned();
                                            Err(refusal(ErrorCode::FailedPrecondition, message))
                                        })
                                        .map(|()| Response::Done(Done {}))
                                })
                            }
                            (
                                mut request @ (Request::OpenWorkspace(_)
                                | Request::WriteWorkspace(_)),
                                peer,
                            ) => {
                                let mut last = last_open.lock().unwrap();
                                if let Request::WriteWorkspace(write) = &mut request
                                    && write.expected_version.is_none()
                                    && let Some((key, version)) = &*last
                                    && key == &write.path
                                {
                                    write.expected_version.clone_from(version);
                                }
                                let response = match peer {
                                    Some(peer) => engine.handle_granted(
                                        request,
                                        &peer,
                                        admission.unwrap_or_else(|| engine.admission()),
                                        &grant,
                                    ),
                                    None => engine.handle(request),
                                }?;
                                if let Response::Workspace(current) = &response {
                                    *last = Some((current.key.clone(), current.version.clone()));
                                }
                                Ok(response)
                            }
                            // The grant of the device decides what the folder
                            // picker reaches (`vvorkflow_engine::Grant`).
                            (request, Some(peer)) => engine.handle_granted(
                                request,
                                &peer,
                                admission.unwrap_or_else(|| engine.admission()),
                                &grant,
                            ),
                            (request, None) => engine.handle(request),
                        }
                    })
                    .await
                    .unwrap_or_else(|error| {
                        let message = format!("The request stopped: {error}");
                        Err(refusal(ErrorCode::FailedPrecondition, message))
                    });
                    answer(&send, id, value).await;
                });
            }
        }
    }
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

/// Runs a search on a worker, out of the requests of the connection, so
/// that the search does not take the place of a request while the client
/// reads its pages.
fn run_search(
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

/// What the reader does with a message of the client.
enum Read {
    Request(u64, Box<Request>),
    Next,
    End,
}

/// The request in a message of the client. Answers a request that is not
/// valid, and closes the connection for a message that is not a request.
async fn request_of(message: Message, send: &mpsc::Sender<Message>) -> Read {
    let text = match message {
        Message::Text(text) => text,
        Message::Close(_) => return Read::End,
        // Tungstenite answers a ping by itself.
        Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => return Read::Next,
        Message::Binary(_) => {
            close(send, CloseCode::Unsupported, "A request is a text frame.").await;
            return Read::End;
        }
    };
    match serde_json::from_str::<ClientMessage>(&text) {
        Ok(ClientMessage { id, request }) => Read::Request(id, Box::new(request)),
        Err(error) => match serde_json::from_str::<Id>(&text) {
            Ok(Id { id }) => {
                let message = format!("The request is not valid: {error}.");
                answer(send, id, Err(refusal(ErrorCode::InvalidArgument, message))).await;
                Read::Next
            }
            Err(_) => {
                let reason = "A message is a request with an id.";
                close(send, CloseCode::Policy, reason).await;
                Read::End
            }
        },
    }
}

/// Returns at the deadline when the client did not say `hello` before it.
/// Returns when the engine handed the primary role over for good.
async fn handed_over(retired: &mut tokio::sync::watch::Receiver<bool>) {
    if retired.wait_for(|done| *done).await.is_err() {
        std::future::pending::<()>().await;
    }
}

async fn hello_expires(greeted: &AtomicBool, deadline: tokio::time::Instant) {
    tokio::time::sleep_until(deadline).await;
    if greeted.load(Ordering::Acquire) {
        std::future::pending::<()>().await;
    }
}

/// Waits until `due`, or forever without it.
async fn until(due: Option<Instant>) {
    match due {
        Some(due) => tokio::time::sleep_until(due.into()).await,
        None => std::future::pending().await,
    }
}

/// How a frame went.
enum Sent {
    Done,
    Refused,
    Stalled,
}

/// Sends one frame, while the client takes its bytes.
async fn send_frame<S>(
    sink: &mut SplitSink<WebSocketStream<S>, Message>,
    message: Message,
    progress: &Progress,
) -> Sent
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    progress.mark();
    let send = sink.send(message);
    tokio::pin!(send);
    loop {
        tokio::select! {
            result = &mut send => return if result.is_ok() { Sent::Done } else { Sent::Refused },
            () = tokio::time::sleep(Duration::from_secs(1)) => {
                if progress.idle() > WRITE_TIME {
                    return Sent::Stalled;
                }
            }
        }
    }
}

/// Writes each answer of the outbox, and what the attached sessions have,
/// until the outbox closes, until a close frame, or until the client takes no
/// byte for [`WRITE_TIME`]. Then sends the close frame, also the answer to a
/// close of the client, and flushes it.
async fn write<S>(
    mut sink: SplitSink<WebSocketStream<S>, Message>,
    mut outbox: mpsc::Receiver<Message>,
    attached: Arc<Attached>,
    progress: Arc<Progress>,
) where
    S: AsyncRead + AsyncWrite + Unpin,
{
    // The first time at which a session has a delivery that waits for it.
    let mut due = None;
    'frames: loop {
        // The outbox first: the answer of a request goes before the frames
        // that the request causes, such as the screen of `session.attach`.
        let messages = tokio::select! {
            biased;
            message = outbox.recv() => match message {
                Some(message) => vec![message],
                None => break,
            },
            () = attached.wake.notified() => {
                let (messages, next) = attached.take();
                due = next;
                messages
            }
            () = until(due) => {
                let (messages, next) = attached.take();
                due = next;
                messages
            }
        };
        for message in messages {
            // A remote connection delivers nothing after a contraction, also
            // a page or an event that waited for it.
            if !attached.holds() {
                break 'frames;
            }
            let close = matches!(message, Message::Close(_));
            match send_frame(&mut sink, message, &progress).await {
                Sent::Done if !close => {}
                // A close frame, or a frame that the closing connection refuses:
                // the rest of the outbox does not go out, but the close does.
                Sent::Done | Sent::Refused => break 'frames,
                // A client that does not read gets no close frame.
                Sent::Stalled => return,
            }
        }
    }
    let _ = tokio::time::timeout(CLOSE_TIME, sink.close()).await;
}

async fn answer(send: &mpsc::Sender<Message>, id: u64, value: Result<Response, EngineError>) {
    reply(send, id, value).await;
}

pub(crate) async fn reply<T: serde::Serialize>(
    send: &mpsc::Sender<Message>,
    id: u64,
    value: Result<T, EngineError>,
) {
    let message = match value {
        Ok(result) => ServerMessage::Result { id, result },
        Err(error) => ServerMessage::Error { id, error },
    };
    // A serde type of the protocol always serializes.
    if let Ok(text) = serde_json::to_string(&message) {
        let _ = send.send(Message::text(text)).await;
    }
}

async fn close(send: &mpsc::Sender<Message>, code: CloseCode, reason: &'static str) {
    let frame = CloseFrame {
        code,
        reason: reason.into(),
    };
    let _ = send.send(Message::Close(Some(frame))).await;
}

/// The answer of `entry.resolveLoose` for the loose file of a token, or
/// the error of a token that no longer holds.
fn loose_entry(file: Option<vvorkflow_engine::locate::LooseFile>) -> Result<Response, EngineError> {
    let file = file.ok_or_else(loose_gone)?;
    let path = file.path.as_path().to_str().ok_or_else(|| {
        refusal(
            ErrorCode::InvalidArgument,
            "The path is not UTF-8.".to_owned(),
        )
    })?;
    Ok(Response::Entry(vvorkflow_protocol::ResolvedEntry {
        path: path.to_owned(),
        kind: vvorkflow_protocol::EntryKind::File,
    }))
}

/// The answer of a request of a tab of a loose file of the local app
/// (`docs/architecture/files.md`, "Files outside the worktrees"): the open
/// and the close of its token, and the read and the write of its text, only
/// through a token that the tab opened.
fn loose_tab(
    engine: &Engine,
    loose: &crate::loose::LooseFiles,
    request: Request,
    now: std::time::Instant,
) -> Result<Response, EngineError> {
    let done = Response::Done(Done {});
    match request {
        Request::OpenLoose(open) => {
            loose
                .open(&open.token, engine, now)
                .ok_or_else(loose_gone)?;
            Ok(done)
        }
        Request::CloseLoose(close) => {
            loose.end(&close.token);
            Ok(done)
        }
        Request::ReadLoose(read) => {
            let file = loose
                .opened(&read.token, engine, now)
                .ok_or_else(tab_gone)?;
            Ok(Response::Text(engine.read_loose(&file)?))
        }
        Request::WriteLoose(write) => {
            let file = loose
                .opened(&write.token, engine, now)
                .ok_or_else(tab_gone)?;
            let version = engine.write_loose(&file, &write.text, &write.expected)?;
            Ok(Response::Version(version))
        }
        Request::CreateLoose(create) => {
            let (file, version) =
                engine.create_loose(&create.path, &create.text, &create.worktrees)?;
            let name = file.name.clone();
            let token = loose
                .keep_created(file, create.worktrees, now)
                .ok_or_else(|| {
                    refusal(
                        ErrorCode::FailedPrecondition,
                        "The connection ended.".to_owned(),
                    )
                })?;
            Ok(Response::LooseCreated(vvorkflow_protocol::LooseCreated {
                token,
                name,
                version: version.version,
            }))
        }
        _ => Err(refusal(
            ErrorCode::InvalidArgument,
            "This is no request of a loose file.".to_owned(),
        )),
    }
}

/// A part of a file for a copy on the computer of the client. Each part
/// commits only while the connection is active, under its admission, as an
/// open does; a loose file only while its token holds.
fn copy_range(
    engine: &Engine,
    loose: &crate::loose::LooseFiles,
    lifetime: &Lifetime,
    admission: Option<vvorkflow_engine::Admission>,
    read: &vvorkflow_protocol::ReadCopyRange,
    generation: &str,
) -> Result<vvorkflow_protocol::CopyRange, EngineError> {
    use vvorkflow_engine::copy::{CopyFile, Part};
    let part = || Part {
        offset: read.offset,
        length: read.length,
        revision: read.revision.as_deref(),
    };
    let now = std::time::Instant::now();
    lifetime
        .while_open(|| match &read.source {
            vvorkflow_protocol::CopySource::Entry { worktree, path } => {
                admitted(engine, admission, || {
                    let file = CopyFile::Entry { worktree, path };
                    engine.read_copy_range(file, part(), generation)
                })
            }
            vvorkflow_protocol::CopySource::Loose { token } => {
                let file = loose.file(token, engine, now).ok_or_else(loose_gone)?;
                admitted(engine, admission, || {
                    engine.read_copy_range(CopyFile::Loose(&file), part(), generation)
                })
            }
        })
        .unwrap_or_else(|| {
            let message = "The connection ended.".to_owned();
            Err(refusal(ErrorCode::FailedPrecondition, message))
        })
}

/// The error of a token of a loose file that no longer holds.
fn loose_gone() -> EngineError {
    refusal(
        ErrorCode::NotFound,
        "The file of this link changed, or the link is too old. Point at the link again."
            .to_owned(),
    )
}

/// The error of a token of a tab that no longer holds.
fn tab_gone() -> EngineError {
    refusal(
        ErrorCode::NotFound,
        "This tab no longer reaches its file: the file moved, another file replaced it, or the engine started again. Open it again from the terminal."
            .to_owned(),
    )
}

fn refusal(code: ErrorCode, message: String) -> EngineError {
    EngineError { code, message }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Barrier};

    use super::{ConnectionGrant, Lifetime, Writer, stop_writer};
    use vvorkflow_engine::Grant;

    /// Only a device with the terminal permission, or a client with the
    /// token, reaches each folder; the grant of a connection holds until the
    /// grant store drops its sender, as it does for each change of the grant
    /// of the device.
    #[test]
    fn a_connection_grant_holds_until_the_grant_changes() {
        use crate::Permission;
        use crate::direct::Permissions;
        let (sender, active) = tokio::sync::watch::channel(());
        let files = Permissions([Permission::Read, Permission::Write].into());
        let grant = ConnectionGrant::new(Some(&files), Some(active));
        assert!(!grant.terminal());
        assert!(grant.holds());
        drop(sender);
        assert!(!grant.holds());
        let terminal = Permissions([Permission::Read, Permission::Terminal].into());
        assert!(ConnectionGrant::new(Some(&terminal), None).terminal());
        let token = ConnectionGrant::new(None, None);
        assert!(token.terminal() && token.holds());
    }

    /// The half of a socket in a writer: it tells when it drops.
    struct Half(Arc<AtomicBool>);

    impl Drop for Half {
        fn drop(&mut self) {
            self.0.store(true, Ordering::Release);
        }
    }

    /// A writer that never ends, with its half of the socket.
    fn stuck() -> (tokio::task::JoinHandle<()>, Arc<AtomicBool>) {
        let dropped = Arc::new(AtomicBool::new(false));
        let half = Half(Arc::clone(&dropped));
        let writer = tokio::spawn(async move {
            let _half = half;
            std::future::pending::<()>().await;
        });
        (writer, dropped)
    }

    /// The end of a connection waits until its writer dropped the socket,
    /// also after an abort, so the registration of the connection goes
    /// only after it.
    #[tokio::test(start_paused = true)]
    async fn the_writer_drops_its_socket_before_the_end_of_its_connection() {
        let (writer, dropped) = stuck();
        tokio::task::yield_now().await;
        writer.abort();
        stop_writer(writer, Writer::Aborted).await;
        assert!(dropped.load(Ordering::Acquire));
        let (writer, dropped) = stuck();
        tokio::task::yield_now().await;
        stop_writer(writer, Writer::Running).await;
        assert!(dropped.load(Ordering::Acquire));
    }

    /// A watch that a worker registers while the connection ends either
    /// lands before the cleanup, which then removes it, or never runs.
    #[test]
    fn a_late_watch_never_outlives_the_cleanup_of_its_connection() {
        let lifetime = Lifetime::open();
        let (inside, go) = (Arc::new(Barrier::new(2)), Arc::new(Barrier::new(2)));
        let registered = Arc::new(std::sync::Mutex::new(Vec::new()));
        let worker = {
            let (lifetime, inside, go) = (lifetime.clone(), inside.clone(), go.clone());
            let registered = Arc::clone(&registered);
            std::thread::spawn(move || {
                lifetime.while_open(|| {
                    inside.wait();
                    go.wait();
                    registered.lock().unwrap().push("watch");
                })
            })
        };
        inside.wait();
        let closing = {
            let (lifetime, registered) = (lifetime.clone(), Arc::clone(&registered));
            std::thread::spawn(move || {
                lifetime.close(|| registered.lock().unwrap().push("cleanup"));
            })
        };
        go.wait();
        assert!(worker.join().unwrap().is_some());
        closing.join().unwrap();
        assert_eq!(*registered.lock().unwrap(), ["watch", "cleanup"]);
        assert!(lifetime.while_open(|| ()).is_none());
    }
}
