//! The client of the engine process, for the app core: it connects to the
//! engine of an endpoint, starts one when none listens, and matches each
//! answer to its request by id. It also connects to the engine of another
//! version for its sessions and to a remote engine with a token.
//! It never starts either of them.
//! It passes each event and each binary frame of the engine on to the stream
//! of the web UI, in the order of the connection, and stops to read while the
//! web UI did not take 1 MiB of them (`docs/architecture.md`, "Protocol").

use std::collections::HashMap;
use vvorkflow_protocol::locks;

use std::io;

use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite};
#[cfg(feature = "host")]
use tokio::net::TcpStream;
use tokio::sync::{Notify, OwnedSemaphorePermit, Semaphore, mpsc, oneshot, watch};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::StatusCode;
#[cfg(feature = "host")]
use tokio_tungstenite::tungstenite::http::header::AUTHORIZATION;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use vvorkflow_protocol::{
    ClientMessage, ConnectionClosed, EngineError, ErrorCode, Event, Frame, Hello,
    MAX_OPEN_REQUESTS, PROTOCOL_VERSION, Request, ServerMessage,
};

#[cfg(feature = "host")]
mod local;
#[cfg(feature = "host")]
mod pace;
#[cfg(feature = "host")]
mod transfer;
#[cfg(feature = "host")]
use crate::{Endpoint, Token};
#[cfg(feature = "host")]
use std::process::Command;
#[cfg(feature = "host")]
pub use transfer::{TransferClient, TransferLifetime, TransferTarget};
#[cfg(feature = "host")]
use vvorkflow_protocol::{FIRST_SESSION_PROTOCOL, Shutdown};

/// The time that a new engine process has to listen.
#[cfg(feature = "host")]
const START: Duration = Duration::from_secs(10);

/// The time that an engine has for the WebSocket handshake and its answer to
/// `hello` or to `shutdown`.
const ANSWER: Duration = Duration::from_secs(10);

/// The time that the client waits for another app that starts or replaces
/// the engine. It is longer than the longest start of this client.
#[cfg(feature = "host")]
const TURN: Duration = Duration::from_secs(60);

/// The time with no byte in either direction after which the client sends a
/// ping, and then the time in which a byte, such as of the pong, must come
/// or go before the client ends the connection. A network that drops with no
/// reset gives no error for a long time, or never on an idle connection; this
/// ends it in at most twice this time after the last byte, and a large
/// message that moves over a slow link keeps the connection
/// (`docs/architecture/limits.md`).
const KEEPALIVE: Duration = Duration::from_secs(20);

/// The stream of a connection: the local endpoint, or a TCP connection to
/// a loopback port.
pub(crate) trait Transport: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Transport for T {}

type Socket = tokio_tungstenite::WebSocketStream<Tracked>;

/// The time of the last byte that a connection read or wrote, on the clock
/// of the runtime.
struct Heard {
    start: tokio::time::Instant,
    last: AtomicU64,
}

impl Heard {
    fn mark(&self) {
        let now = self.start.elapsed().as_millis() as u64;
        self.last.store(now, Ordering::Relaxed);
    }

    /// The time since the last byte.
    fn quiet(&self) -> Duration {
        let now = self.start.elapsed().as_millis() as u64;
        Duration::from_millis(now.saturating_sub(self.last.load(Ordering::Relaxed)))
    }
}

/// A transport that marks each byte that it reads, and each byte that it
/// writes after the stream made it wait ([`Heard`]): a stream that takes
/// bytes after a wait shows that the engine took the earlier ones, while a
/// write that the buffer of the system takes at once shows nothing, such as
/// a ping to an engine that is gone.
pub(crate) struct Tracked {
    inner: Box<dyn Transport>,
    heard: Arc<Heard>,
    waited: bool,
}

impl Tracked {
    fn new(inner: Box<dyn Transport>) -> Tracked {
        Tracked {
            inner,
            heard: Arc::new(Heard {
                start: tokio::time::Instant::now(),
                last: AtomicU64::new(0),
            }),
            waited: false,
        }
    }
}

impl AsyncRead for Tracked {
    fn poll_read(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<io::Result<()>> {
        let this = self.get_mut();
        let before = buf.filled().len();
        let poll = std::pin::Pin::new(&mut this.inner).poll_read(cx, buf);
        if matches!(poll, std::task::Poll::Ready(Ok(()))) && buf.filled().len() > before {
            this.heard.mark();
        }
        poll
    }
}

impl AsyncWrite for Tracked {
    fn poll_write(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<io::Result<usize>> {
        let this = self.get_mut();
        let poll = std::pin::Pin::new(&mut this.inner).poll_write(cx, buf);
        match poll {
            std::task::Poll::Pending => this.waited = true,
            std::task::Poll::Ready(Ok(count)) if count > 0 && this.waited => {
                this.waited = false;
                this.heard.mark();
            }
            _ => {}
        }
        poll
    }

    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<io::Result<()>> {
        std::pin::Pin::new(&mut self.get_mut().inner).poll_flush(cx)
    }

    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<io::Result<()>> {
        std::pin::Pin::new(&mut self.get_mut().inner).poll_shutdown(cx)
    }
}
type Pending = Arc<Mutex<Waiting>>;

/// The bytes of the events and the frames that the web UI did not take yet,
/// from which the client stops to read the connection.
pub const STREAM_LIMIT: usize = 1024 * 1024;

/// The largest message of the engine: a screen frame of 32 MiB and its 21
/// bytes of head, with room.
const MAX_ENGINE_MESSAGE: usize = 33 * 1024 * 1024;

/// Where the client passes each event and each binary frame on: the web UI.
pub trait StreamSink: Send + Sync {
    /// Passes one event or binary frame on.
    fn send(&self, bytes: Vec<u8>);

    /// Tells that the web UI took `bytes` of what the sink passed on.
    fn taken(&self, _bytes: usize) {}
}

impl<F: Fn(Vec<u8>) + Send + Sync> StreamSink for F {
    fn send(&self, bytes: Vec<u8>) {
        self(bytes);
    }
}

type Sink = Arc<dyn StreamSink>;
type OnEnd = Arc<dyn Fn(Ended) + Send + Sync>;

/// An end that a client of an earlier engine tells its router
/// ([`EngineClient::other`]).
#[cfg_attr(
    not(feature = "host"),
    expect(dead_code, reason = "only the router of a host reads the ends")
)]
pub(crate) enum Ended {
    /// The engine sent `session.ended` for this session.
    Session(String),
    /// The connection ended: in place of `connection.closed`, the router
    /// tells the workbench which sessions to attach again.
    Connection,
}

/// The stream to the web UI, and the bytes on it that the web UI did not
/// take yet. The clients of a router share one.
#[derive(Default)]
pub(crate) struct Flow {
    sink: Mutex<Option<Sink>>,
    unread: AtomicUsize,
    room: Notify,
    #[cfg(feature = "host")]
    last_input: Mutex<Option<tokio::time::Instant>>,
    #[cfg(feature = "host")]
    image_pace: tokio::sync::Mutex<pace::Pace>,
}

impl Flow {
    fn sink(&self) -> Option<Sink> {
        locks::lock(&self.sink).clone()
    }

    /// Sets the stream of the web UI, which starts with no bytes to take.
    pub(crate) fn stream(&self, sink: Sink) {
        *locks::lock(&self.sink) = Some(sink);
        self.unread.store(0, Ordering::Release);
        self.room.notify_waiters();
    }

    /// Takes away `bytes` that the web UI took, and tells the sink.
    pub(crate) fn ack(&self, bytes: usize) {
        let _ = self
            .unread
            .try_update(Ordering::AcqRel, Ordering::Acquire, |unread| {
                Some(unread.saturating_sub(bytes))
            });
        self.room.notify_waiters();
        if let Some(sink) = self.sink() {
            sink.taken(bytes);
        }
    }

    /// Passes bytes on, and counts them until the web UI takes them.
    fn pass(&self, bytes: Vec<u8>) {
        if let Some(sink) = self.sink() {
            self.unread.fetch_add(bytes.len(), Ordering::AcqRel);
            sink.send(bytes);
        }
    }

    fn closed(&self) {
        self.event(&Event::ConnectionClosed(ConnectionClosed {}));
    }

    /// Passes an event on, as an event of a connection.
    pub(crate) fn event(&self, event: &Event) {
        // A serde type of the protocol always serializes.
        self.pass(serde_json::to_vec(event).unwrap_or_default());
    }

    /// Returns when the web UI took enough bytes for the client to read on.
    async fn wait_for_room(&self) {
        loop {
            let room = self.room.notified();
            if self.unread.load(Ordering::Acquire) < STREAM_LIMIT {
                return;
            }
            room.await;
        }
    }
}

/// Passes the events and the frames of one connection on, and then
/// `connection.closed` once, after the last of them; for a client of an
/// earlier engine, [`Ended::Connection`] to its router in place of it.
struct Relay {
    flow: Arc<Flow>,
    closed: Mutex<bool>,
    on_end: Option<OnEnd>,
    pager: Option<watch::Sender<bool>>,
}

impl Relay {
    fn pass(&self, bytes: Vec<u8>) {
        let closed = locks::lock(&self.closed);
        if !*closed {
            self.flow.pass(bytes);
        }
    }

    fn mail_changed(&self) {
        let closed = locks::lock(&self.closed);
        if !*closed && let Some(pager) = &self.pager {
            pager.send_replace(true);
        }
    }

    fn close(&self) {
        let mut closed = locks::lock(&self.closed);
        if *closed {
            return;
        }
        *closed = true;
        if let Some(pager) = &self.pager {
            pager.send_replace(false);
        }
        match &self.on_end {
            // No frame of the connection passes after this.
            Some(notify) => {
                drop(closed);
                notify(Ended::Connection);
            }
            None => self.flow.closed(),
        }
    }

    /// Ends the relay with no `connection.closed`: the connection closes on
    /// purpose, with no session of the web UI on it.
    fn silence(&self) {
        let mut closed = locks::lock(&self.closed);
        if !*closed && let Some(pager) = &self.pager {
            pager.send_replace(false);
        }
        *closed = true;
    }
}

/// The requests of a connection that wait for an answer, and whether the
/// connection is gone. A gone connection takes no new request, so that no
/// request waits for an answer that cannot come.
#[derive(Default)]
struct Waiting {
    gone: bool,
    #[cfg(feature = "host")]
    until_end: Option<tokio::sync::watch::Sender<()>>,
    answers: HashMap<u64, Open>,
}

impl Waiting {
    fn stop(&mut self) {
        self.gone = true;
        #[cfg(feature = "host")]
        self.until_end.take();
    }
}

/// One open request: where its answer goes, and its place in the open
/// requests of the client, which it keeps until the answer comes or the
/// connection ends, also when the caller no longer waits.
struct Open {
    answer: oneshot::Sender<ServerMessage<Value>>,
    // A forwarding connection queues the attach reply before the next
    // screen frame can reach its writer.
    queued: Option<oneshot::Receiver<()>>,
    _place: OwnedSemaphorePermit,
}

/// A connection to the engine process that the client opens when it needs
/// one, and opens again after the engine stops.
pub struct EngineClient {
    target: Target,
    // Per client. Earlier engines can share the flow of terminal events.
    pager: watch::Sender<bool>,
    connection: tokio::sync::Mutex<Slot>,
    /// The places of the open requests: the engine closes a connection with
    /// more than `MAX_OPEN_REQUESTS`, so a request waits here for a place.
    open: Arc<Semaphore>,
    /// The places of the requests of the terminal sessions that keep their
    /// order ([`keeps_order`]), apart from the others, so that a key never
    /// waits behind a slow request, such as a save or a search.
    ordered: Arc<Semaphore>,
    #[cfg(feature = "host")]
    start: Duration,
    flow: Arc<Flow>,
    /// The protocol version that the engine took at the last `hello`, or 0
    /// before the first one.
    spoken: AtomicU32,
}

#[derive(Default)]
struct Slot {
    current: Option<Connection>,
    paused: bool,
}

/// The engine that a client reaches.
enum Target {
    /// The engine of an endpoint on this computer. `program` makes the
    /// command that starts an engine process when none listens.
    #[cfg(feature = "host")]
    Local {
        endpoint: Endpoint,
        program: Box<dyn Fn() -> Command + Send + Sync>,
        workbench: bool,
        can_start: fn() -> bool,
    },
    /// The engine of another version on this computer, which the client
    /// never starts, and uses only for its sessions. With no scope, the
    /// client takes the engine of each profile of the user.
    #[cfg(feature = "host")]
    Other {
        endpoint: Endpoint,
        on_end: OnEnd,
        scope: Option<crate::router::Scope>,
    },
    /// A remote engine, at a loopback address.
    #[cfg(feature = "host")]
    Remote { address: String, token: Token },
    Direct {
        address: String,
        peer: crate::DirectClient,
    },
}

/// One open connection: the queue of its writer, and the requests that wait
/// for an answer. The connection closes when this value drops.
struct Connection {
    outbox: mpsc::Sender<Message>,
    pending: Pending,
    next: AtomicU64,
    relay: Arc<Relay>,
    reader: JoinHandle<()>,
    writer: JoinHandle<()>,
}

/// How a client reaches the engine of another version.
#[cfg(feature = "host")]
pub(crate) enum Reach {
    /// The client has a connection.
    Ready,
    /// No engine listens.
    Absent,
    /// The engine takes no protocol version of this client, such as an
    /// engine of a later version.
    NoProtocol,
    /// The connection failed for another reason.
    Failed,
}

/// Why a connection did not open.
enum Refused {
    /// No engine listens on the endpoint, or the engine stopped while the
    /// connection opened, for example at the end of its idle time.
    Absent,
    /// The engine takes no protocol version of this client: its refusal of
    /// the last version that the client offered, or none for an engine of
    /// another profile.
    OtherVersion(Option<EngineError>),
    Failed(EngineError),
}

impl EngineClient {
    /// A client of the engine on `endpoint`. `program` makes the command that
    /// starts an engine process on that endpoint; the client adds the
    /// standard streams.
    #[cfg(feature = "host")]
    pub fn new(
        endpoint: Endpoint,
        program: impl Fn() -> Command + Send + Sync + 'static,
    ) -> EngineClient {
        EngineClient::to(
            Target::Local {
                endpoint,
                program: Box::new(program),
                workbench: false,
                can_start: || true,
            },
            Arc::default(),
        )
    }

    /// A client of a remote engine (`docs/architecture.md`, "Remote access"):
    /// it connects to `address`, a host and a port on this computer,
    /// and sends `token` in the handshake.
    #[cfg(feature = "host")]
    pub fn remote(address: String, token: Token) -> EngineClient {
        EngineClient::to(Target::Remote { address, token }, Arc::default())
    }

    pub fn direct(peer: crate::DirectClient) -> EngineClient {
        EngineClient::to(
            Target::Direct {
                address: peer.address().to_string(),
                peer,
            },
            Arc::default(),
        )
    }

    /// A client of the engine of another version on `endpoint`, which says
    /// `hello` with each protocol version of this client down to
    /// [`FIRST_SESSION_PROTOCOL`], and passes its events and frames on to
    /// `flow`.
    #[cfg(feature = "host")]
    pub(crate) fn other(
        endpoint: Endpoint,
        flow: Arc<Flow>,
        on_end: OnEnd,
        scope: crate::router::Scope,
    ) -> EngineClient {
        EngineClient::to(
            Target::Other {
                endpoint,
                on_end,
                scope: Some(scope),
            },
            flow,
        )
    }

    /// A client of the engine of any version and profile on `endpoint`, in
    /// the runtime folder of the user, which the client never starts: for a
    /// tool of the user, such as the tray of the desktop app, that asks an
    /// engine of its sessions or stops it.
    #[cfg(feature = "host")]
    pub fn of_user(endpoint: Endpoint) -> EngineClient {
        EngineClient::to(
            Target::Other {
                endpoint,
                on_end: Arc::new(|_| ()),
                scope: None,
            },
            Arc::default(),
        )
    }

    /// Ask the local engine to include the sessions of previous releases.
    #[cfg(feature = "host")]
    pub(crate) fn workbench(mut self) -> EngineClient {
        if let Target::Local { workbench, .. } = &mut self.target {
            *workbench = true;
        }
        self
    }

    fn to(target: Target, flow: Arc<Flow>) -> EngineClient {
        EngineClient {
            target,
            pager: watch::channel(false).0,
            connection: Default::default(),
            open: Arc::new(Semaphore::new(MAX_OPEN_REQUESTS)),
            ordered: Arc::new(Semaphore::new(MAX_OPEN_REQUESTS)),
            #[cfg(feature = "host")]
            start: START,
            flow,
            spoken: AtomicU32::new(0),
        }
    }

    /// The protocol version that the engine took at the last `hello`: for
    /// an engine of an earlier version, which takes an earlier protocol.
    #[cfg(feature = "host")]
    pub(crate) fn protocol(&self) -> Option<u32> {
        Some(self.spoken.load(Ordering::Acquire)).filter(|protocol| *protocol > 0)
    }

    /// Sets the stream of the web UI: each event and each binary frame of the
    /// engine goes to `sink`, in the order of the connection, and the sink
    /// hears of each [`Self::ack`]. An event is its JSON text, and a frame is
    /// its bytes, so the first byte tells them apart: `{` starts an event. A
    /// new stream replaces the last one, and starts with no bytes to take.
    pub fn stream(&self, sink: impl StreamSink + 'static) {
        self.flow.stream(Arc::new(sink));
    }

    /// Tells the client that the web UI took `bytes` of the stream: of the
    /// frames that its terminal wrote, and of the events that it noted.
    pub fn ack(&self, bytes: usize) {
        self.flow.ack(bytes);
    }

    /// The same client with another time that a new engine process has to
    /// listen, in place of 10 seconds.
    #[must_use]
    #[cfg(feature = "host")]
    pub fn start_time(mut self, time: Duration) -> EngineClient {
        self.start = time;
        self
    }

    /// Opens the connection to the engine of another version, when it has
    /// none, and tells how that went.
    #[cfg(feature = "host")]
    pub(crate) async fn reach(&self) -> Reach {
        let mut slot = self.connection.lock().await;
        if slot
            .current
            .as_ref()
            .is_some_and(|connection| !connection.is_gone())
        {
            return Reach::Ready;
        }
        match self.open().await {
            Ok(connection) => {
                slot.current = Some(connection);
                Reach::Ready
            }
            Err(Refused::Absent) => Reach::Absent,
            Err(Refused::OtherVersion(_)) => Reach::NoProtocol,
            Err(Refused::Failed(_)) => Reach::Failed,
        }
    }

    /// Closes the connection with [`Ended::Connection`] to the router, so
    /// that the web UI attaches the sessions of that connection again.
    #[cfg(feature = "host")]
    async fn close(&self) {
        drop(self.connection.lock().await.current.take());
    }

    /// Closes the connection with no `connection.closed` on the stream, for
    /// an engine that has no session of the web UI.
    #[cfg(feature = "host")]
    pub(crate) async fn close_quietly(&self) {
        if let Some(connection) = self.connection.lock().await.current.take() {
            connection.relay.silence();
        }
    }

    /// Pause the transport without ending server sessions. Defer the stream
    /// reset until resume so that subscribers can restore their watches then.
    pub async fn set_remote_enabled(&self, enabled: bool) {
        #[cfg(feature = "host")]
        if !matches!(self.target, Target::Remote { .. } | Target::Direct { .. }) {
            return;
        }
        let mut slot = self.connection.lock().await;
        if slot.paused == enabled {
            slot.paused = !enabled;
            if enabled {
                self.flow.closed();
            } else if let Some(connection) = slot.current.take() {
                connection.relay.silence();
            }
        }
    }

    /// Sends `shutdown` without `force` to the engine of another version, on
    /// a connection of its own, before `hello`, so that it stops when it has
    /// no session (`docs/architecture.md`, "Engine versions").
    ///
    /// Returns whether the engine stops: an engine with a session refuses.
    #[cfg(feature = "host")]
    pub(crate) async fn stop_when_idle(&self) -> bool {
        let answer = tokio::time::timeout(ANSWER, async {
            let mut socket = self.handshake().await.ok()?;
            let shutdown = ClientMessage {
                id: 0,
                request: Request::Shutdown(Shutdown::default()),
            };
            send(&mut socket, &shutdown).await.ok()?;
            receive(&mut socket).await
        })
        .await;
        matches!(answer, Ok(Some(ServerMessage::Result { .. })))
    }

    /// Negotiate a session protocol without starting a host or opening a session.
    #[cfg(all(feature = "host", target_os = "linux"))]
    pub async fn local_hello(endpoint: Endpoint) -> Option<vvorkflow_protocol::Welcome> {
        let (_, welcome) = Self::of_user(endpoint).say_hello().await.ok()?;
        serde_json::from_value(welcome).ok()
    }

    /// Check the profile header before sending hello. Session routing also
    /// supports engines without this header, but administration requires it.
    #[cfg(feature = "host")]
    pub(crate) async fn profile_hello(
        endpoint: Endpoint,
        profile: String,
    ) -> Option<vvorkflow_protocol::Welcome> {
        let client = Self::other(
            endpoint,
            Arc::default(),
            Arc::new(|_| ()),
            crate::router::Scope {
                profile: Some(profile),
                require_profile: true,
            },
        );
        let (_, welcome) = client.say_hello().await.ok()?;
        serde_json::from_value(welcome).ok()
    }

    /// Check the projects root of the desktop listener of a previous
    /// release. Reuse that connection for an idle check.
    #[cfg(feature = "host")]
    pub(crate) async fn legacy(
        endpoint: Endpoint,
        root: &vvorkflow_engine::RealPath,
    ) -> Option<Self> {
        let client = Self::other(
            endpoint,
            Arc::default(),
            Arc::new(|_| ()),
            crate::router::Scope::default(),
        );
        let (socket, welcome) = client.say_hello().await.ok()?;
        // The root of a previous release is text of that release.
        let text = welcome["root"].as_str()?.to_owned();
        let folder = tokio::task::spawn_blocking(move || vvorkflow_engine::RealPath::resolve(text))
            .await
            .ok()?
            .ok()?;
        if &folder != root {
            return None;
        }
        client.connection.lock().await.current =
            Some(Connection::run(socket, client.flow.clone(), None, None));
        Some(client)
    }

    /// Sends one request to the engine, and waits for its answer.
    ///
    /// Returns the JSON value of the answer. Returns the error of the engine,
    /// or `failedPrecondition` when no engine can start or the engine stops
    /// before it answers. A request that the engine did not answer is not
    /// sent again.
    pub async fn request(&self, request: Request) -> Result<Value, EngineError> {
        #[cfg(feature = "host")]
        if matches!(self.target, Target::Remote { .. } | Target::Direct { .. }) {
            match request {
                Request::StageImage(part) => return self.stage_image(part).await,
                Request::FinishImage(_) => return self.issue(request, None, false).await,
                _ => {}
            }
        }
        self.request_before_frames(request, None).await
    }

    /// True while a connection with access to the Pager is open. A mail
    /// event signals the readers again without replacing the terminal stream.
    #[cfg(feature = "host")]
    pub fn pager(&self) -> watch::Receiver<bool> {
        self.pager.subscribe()
    }

    /// Only the base engine can start for a Pager request. A remote view
    /// must use an existing connection. The server checks each permission.
    #[cfg(feature = "host")]
    pub async fn request_mail(&self, request: Request) -> Result<Value, EngineError> {
        if !matches!(
            request,
            Request::ReadMail(_) | Request::ReadMailHistory(_) | Request::ClearMailHistory(_)
        ) {
            return Err(EngineError::denied("Use a Pager request."));
        }
        let local = matches!(self.target, Target::Local { .. });
        if !local && !*self.pager.borrow() {
            return Err(EngineError::unavailable(
                "The Pager connection is unavailable.",
            ));
        }
        self.issue(request, None, local).await
    }

    pub(crate) async fn request_before_frames(
        &self,
        request: Request,
        queued: Option<oneshot::Receiver<()>>,
    ) -> Result<Value, EngineError> {
        // No generic WebView request can run a transfer on a terminal
        // connection. Only a native transfer client sends these requests.
        if matches!(
            request,
            Request::TransferList(_)
                | Request::TransferRead(_)
                | Request::TransferReadSmall(_)
                | Request::TransferAbortRead(_)
                | Request::TransferMkdir(_)
                | Request::TransferBegin(_)
                | Request::TransferWrite(_)
                | Request::TransferCommit(_)
                | Request::TransferAbort(_)
                | Request::TransferPutSmall(_)
        ) {
            return Err(EngineError::denied("Use a transfer connection."));
        }
        let result = self.issue(request, queued, true);
        #[cfg(feature = "host")]
        if matches!(self.target, Target::Other { .. }) {
            return match tokio::time::timeout(ANSWER, result).await {
                Ok(answer) => answer,
                Err(_) => {
                    self.close().await;
                    Err(EngineError::unavailable(
                        "The earlier engine did not answer in time.",
                    ))
                }
            };
        }
        result.await
    }

    async fn issue(
        &self,
        request: Request,
        queued: Option<oneshot::Receiver<()>>,
        can_open: bool,
    ) -> Result<Value, EngineError> {
        #[cfg(feature = "host")]
        if let Request::WriteSession(input) = &request {
            self.flow.terminal_input(&input.data);
        }
        let places = if keeps_order(&request) {
            &self.ordered
        } else {
            &self.open
        };
        let place = Arc::clone(places)
            .acquire_owned()
            .await
            .map_err(|_| EngineError::failed("The client is closed."))?;
        let stops = matches!(request, Request::Shutdown(_));
        let (outbox, pending, id) = {
            let mut slot = self.connection.lock().await;
            if slot.paused {
                return Err(EngineError::unavailable("Remote connections are off."));
            }
            if slot.current.as_ref().is_none_or(Connection::is_gone) {
                if !can_open {
                    return Err(stopped());
                }
                drop(slot.current.take());
                slot.current = Some(self.establish().await?);
            }
            let open = slot.current.as_ref().expect("the slot holds a connection");
            let id = open.next.fetch_add(1, Ordering::Relaxed);
            (open.outbox.clone(), Arc::clone(&open.pending), id)
        };
        let text = serde_json::to_string(&ClientMessage { id, request }).map_err(|error| {
            EngineError::failed(format!("The request does not serialize: {error}."))
        })?;
        // The place in the queue of the writer comes first. Then nothing
        // waits between the entry of the request and its send, so a caller
        // that drops this future leaves no entry without a request.
        let Ok(permit) = outbox.reserve().await else {
            end(&pending);
            return Err(stopped());
        };
        let (answer, wait) = oneshot::channel();
        {
            let mut waiting = locks::lock(&pending);
            if waiting.gone {
                return Err(stopped());
            }
            let open = Open {
                answer,
                queued,
                _place: place,
            };
            waiting.answers.insert(id, open);
        }
        permit.send(Message::text(text));
        match wait.await {
            Ok(ServerMessage::Result { result, .. }) => {
                // The engine closes this connection now: the next request
                // opens a new one at once.
                if stops {
                    locks::lock(&pending).stop();
                }
                Ok(result)
            }
            Ok(ServerMessage::Error { error, .. }) => Err(error),
            Err(_) => Err(stopped()),
        }
    }

    /// Opens a connection: to the engine that listens, or to a new one. A
    /// connection that one side refuses fails with
    /// `connectionRefused`, so that the web UI tells it from an answer of an
    /// engine that serves the connection, and from an engine that it cannot
    /// reach (`unavailable`).
    async fn establish(&self) -> Result<Connection, EngineError> {
        self.open_connection().await.map_err(|mut error| {
            if error.code == ErrorCode::FailedPrecondition {
                error.code = ErrorCode::ConnectionRefused;
            }
            error
        })
    }

    async fn open_connection(&self) -> Result<Connection, EngineError> {
        match &self.target {
            #[cfg(feature = "host")]
            Target::Remote { address, .. } => self.establish_peer(address).await,
            Target::Direct { address, .. } => self.establish_peer(address).await,
            #[cfg(feature = "host")]
            Target::Other { endpoint, .. } => self.open().await.map_err(|refusal| match refusal {
                Refused::Failed(error) => error,
                Refused::Absent => {
                    EngineError::unavailable(format!("The engine {} stopped.", endpoint.name()))
                }
                Refused::OtherVersion(_) => EngineError::failed(format!(
                    "The engine {} takes no protocol version of this app.",
                    endpoint.name()
                )),
            }),
            #[cfg(feature = "host")]
            Target::Local { .. } => self.establish_local().await,
        }
    }

    async fn establish_peer(&self, address: &str) -> Result<Connection, EngineError> {
        self.open().await.map_err(|refusal| match refusal {
            Refused::Failed(error) => error,
            Refused::Absent => EngineError::unavailable(format!(
                "No engine answers at {address}. Check the engine and the local port."
            )),
            Refused::OtherVersion(refusal) => {
                other_protocol(refusal.as_ref(), "the engine on that computer")
            }
        })
    }

    /// Connects, and says `hello`. Fails when the engine does not answer in
    /// [`ANSWER`], so that an engine that hangs does not stop each request.
    async fn open(&self) -> Result<Connection, Refused> {
        tokio::time::timeout(ANSWER, self.greet())
            .await
            .unwrap_or_else(|_| {
                Err(Refused::Failed(EngineError::unavailable(
                    "The engine does not answer.",
                )))
            })
    }

    async fn greet(&self) -> Result<Connection, Refused> {
        let (socket, welcome) = self.say_hello().await?;
        let on_end = match &self.target {
            #[cfg(feature = "host")]
            Target::Other { on_end, .. } => Some(Arc::clone(on_end)),
            _ => None,
        };
        let admin = match &self.target {
            Target::Direct { .. } => welcome["permissions"]
                .as_array()
                .is_some_and(|grants| grants.iter().any(|grant| grant == "admin")),
            #[cfg(feature = "host")]
            Target::Other { .. } => false,
            #[cfg(feature = "host")]
            Target::Local { .. } | Target::Remote { .. } => true,
        };
        let pager = admin.then(|| self.pager.clone());
        Ok(Connection::run(
            socket,
            Arc::clone(&self.flow),
            on_end,
            pager,
        ))
    }

    /// Connects, and says `hello`: the socket of an engine that takes a
    /// protocol version of this client. The engine of this version takes
    /// [`PROTOCOL_VERSION`]; the engine of another version can take an
    /// earlier one, down to [`FIRST_SESSION_PROTOCOL`], because its session
    /// requests keep their shape. An engine closes the connection after it
    /// refuses a version, so each version gets a new connection.
    async fn say_hello(&self) -> Result<(Socket, Value), Refused> {
        #[cfg(feature = "host")]
        let lowest = if matches!(self.target, Target::Other { .. }) {
            FIRST_SESSION_PROTOCOL
        } else {
            PROTOCOL_VERSION
        };
        #[cfg(not(feature = "host"))]
        let lowest = PROTOCOL_VERSION;
        let mut refusal = None;
        for protocol in (lowest..=PROTOCOL_VERSION).rev() {
            let mut socket = self.handshake().await?;
            let hello = ClientMessage {
                id: 0,
                request: Request::Hello(Hello { protocol }),
            };
            // An engine at the end of its idle time can close the connection
            // at once: then it is absent, and the client starts a new one.
            send(&mut socket, &hello)
                .await
                .map_err(|_| Refused::Absent)?;
            match receive(&mut socket).await {
                Some(ServerMessage::Result { result, .. }) => {
                    self.spoken.store(protocol, Ordering::Release);
                    return Ok((socket, result));
                }
                Some(ServerMessage::Error { error, .. })
                    if error.code == ErrorCode::FailedPrecondition =>
                {
                    refusal = Some(error);
                }
                Some(ServerMessage::Error { error, .. }) => return Err(Refused::Failed(error)),
                // The engine left while the connection opened.
                None => return Err(Refused::Absent),
            }
        }
        Err(Refused::OtherVersion(refusal))
    }

    async fn handshake(&self) -> Result<Socket, Refused> {
        #[cfg(feature = "host")]
        let absent = |error: io::Error| match error.kind() {
            // No engine, or an engine that stops at this moment.
            io::ErrorKind::NotFound
            | io::ErrorKind::ConnectionRefused
            | io::ErrorKind::ConnectionReset
            | io::ErrorKind::ConnectionAborted
            | io::ErrorKind::BrokenPipe
            | io::ErrorKind::UnexpectedEof => Refused::Absent,
            _ => Refused::Failed(lost(error)),
        };
        let (stream, request): (Box<dyn Transport>, _) = match &self.target {
            #[cfg(feature = "host")]
            Target::Local { endpoint, .. } | Target::Other { endpoint, .. } => {
                let stream = endpoint.connect().await.map_err(absent)?;
                let path = if matches!(
                    self.target,
                    Target::Local {
                        workbench: true,
                        ..
                    }
                ) {
                    crate::router::WORKBENCH
                } else {
                    "/"
                };
                (
                    Box::new(stream),
                    format!("ws://localhost{path}").into_client_request(),
                )
            }
            Target::Direct { address, peer } => {
                let (stream, _) = peer.connect().await.map_err(|failure| {
                    Refused::Failed(match failure {
                        crate::direct::ConnectFailure::Unreachable(e) => {
                            EngineError::unavailable(format!("Cannot connect to {address}: {e}"))
                        }
                        crate::direct::ConnectFailure::Refused(e) => {
                            EngineError::failed(format!("Cannot connect to {address}: {e}"))
                        }
                    })
                })?;
                (
                    Box::new(stream),
                    format!("wss://{address}/").into_client_request(),
                )
            }
            #[cfg(feature = "host")]
            Target::Remote { address, token } => {
                let endpoint = crate::loopback_endpoint(address)
                    .map_err(|reason| Refused::Failed(EngineError::failed(reason.to_owned())))?;
                let stream = if address.starts_with("localhost:") {
                    // Keep IPv6-only local forwards working without a DNS lookup.
                    let v6 = std::net::SocketAddr::from((
                        std::net::Ipv6Addr::LOCALHOST,
                        endpoint.port(),
                    ));
                    TcpStream::connect(&[endpoint, v6][..]).await
                } else {
                    TcpStream::connect(endpoint).await
                }
                .map_err(absent)?;
                // A terminal sends each key in a small frame.
                let _ = stream.set_nodelay(true);
                let request =
                    format!("ws://{address}/")
                        .into_client_request()
                        .map(|mut request| {
                            request
                                .headers_mut()
                                .insert(AUTHORIZATION, token.header_value());
                            request
                        });
                (Box::new(stream), request)
            }
        };
        let request = request.map_err(|error| {
            Refused::Failed(EngineError::failed(format!(
                "The address of the engine is not valid: {error}."
            )))
        })?;
        let config = WebSocketConfig::default()
            .max_message_size(Some(MAX_ENGINE_MESSAGE))
            .max_frame_size(Some(MAX_ENGINE_MESSAGE));
        let (socket, _reply) = tokio_tungstenite::client_async_with_config(
            request,
            Tracked::new(stream),
            Some(config),
        )
        .await
        .map_err(|error| match error {
            tokio_tungstenite::tungstenite::Error::Http(response)
                if response.status() == StatusCode::UNAUTHORIZED =>
            {
                Refused::Failed(EngineError::failed("The remote engine refuses the token."))
            }
            tokio_tungstenite::tungstenite::Error::Http(response)
                if response.status() == StatusCode::FORBIDDEN =>
            {
                Refused::Failed(EngineError::failed(
                    "This device cannot open the workbench.",
                ))
            }
            _ => Refused::Absent,
        })?;
        #[cfg(feature = "host")]
        if let Target::Other {
            scope: Some(scope), ..
        } = &self.target
            && !scope.allows(
                _reply
                    .headers()
                    .get(crate::router::PROFILE)
                    .map(|v| v.as_bytes()),
            )
        {
            return Err(Refused::OtherVersion(None));
        }
        Ok(socket)
    }
}

impl Connection {
    fn is_gone(&self) -> bool {
        locks::lock(&self.pending).gone
    }

    /// Starts the writer and the reader of an open socket.
    fn run(
        socket: Socket,
        flow: Arc<Flow>,
        on_end: Option<OnEnd>,
        pager: Option<watch::Sender<bool>>,
    ) -> Connection {
        if let Some(pager) = &pager {
            pager.send_replace(true);
        }
        let heard = Arc::clone(&socket.get_ref().heard);
        let (mut sink, mut source) = socket.split();
        let (outbox, mut queue) = mpsc::channel::<Message>(64);
        let pending: Pending = Arc::default();
        let relay = Arc::new(Relay {
            flow: Arc::clone(&flow),
            closed: Mutex::new(false),
            on_end: on_end.clone(),
            pager,
        });
        let answers = Arc::clone(&pending);
        let ending = Arc::clone(&relay);
        let writer = tokio::spawn(async move {
            while let Some(message) = queue.recv().await {
                if sink.send(message).await.is_err() {
                    break;
                }
            }
            // `connection.closed` comes before the next request can open a
            // new connection.
            ending.close();
            end(&answers);
        });
        let answers = Arc::clone(&pending);
        let ending = Arc::clone(&relay);
        // A weak sender: the queue of the writer still closes with the
        // connection.
        let ping = outbox.downgrade();
        // The connection ends when the reader ends: the writer then stops
        // too, so that the socket closes, and the engine has its place again.
        let write = writer.abort_handle();
        let reader = tokio::spawn(async move {
            loop {
                // While the web UI did not take enough, the engine waits, so
                // that its limits apply, and no queue of the app grows.
                flow.wait_for_room().await;
                // The silence counts only while the client reads. Each byte
                // in either direction, of a pong too, shows that the engine
                // is there.
                let reading = tokio::time::Instant::now();
                let mut pinged = None;
                let next = loop {
                    let quiet = heard.quiet().min(reading.elapsed());
                    if quiet >= 2 * KEEPALIVE {
                        break None;
                    }
                    let wait = if quiet < KEEPALIVE {
                        KEEPALIVE - quiet
                    } else {
                        // One ping after each byte.
                        let last = heard.last.load(Ordering::Relaxed);
                        if pinged != Some(last) {
                            if let Some(ping) = ping.upgrade() {
                                let _ = ping.try_send(Message::Ping(Default::default()));
                            }
                            pinged = Some(last);
                        }
                        2 * KEEPALIVE - quiet
                    };
                    if let Ok(next) = tokio::time::timeout(wait, source.next()).await {
                        break next;
                    }
                };
                let Some(Ok(message)) = next else {
                    break;
                };
                let text = match message {
                    Message::Text(text) => text,
                    Message::Binary(bytes) => {
                        // A frame that is not a frame of the protocol ends the
                        // connection, as an unknown text does.
                        if Frame::decode(&bytes).is_none() {
                            break;
                        }
                        ending.pass(bytes.to_vec());
                        continue;
                    }
                    Message::Close(_) => break,
                    _ => continue,
                };
                // An engine that sends something else than an answer or an
                // event does not speak the protocol: its connection ends, so
                // that no request waits for an answer that cannot come.
                let Ok(answer) = serde_json::from_str::<ServerMessage<Value>>(&text) else {
                    if let Ok(event) = serde_json::from_str::<Event>(&text) {
                        if matches!(event, Event::MailChanged(_)) {
                            ending.mail_changed();
                        }
                        ending.pass(text.as_bytes().to_vec());
                        if let (Some(notify), Event::SessionEnded(ended)) = (&on_end, event) {
                            notify(Ended::Session(ended.session));
                        }
                        continue;
                    }
                    break;
                };
                let id = match &answer {
                    ServerMessage::Result { id, .. } | ServerMessage::Error { id, .. } => *id,
                };
                let open = locks::lock(&answers).answers.remove(&id);
                if let Some(open) = open {
                    let _ = open.answer.send(answer);
                    if let Some(queued) = open.queued {
                        let _ = queued.await;
                    }
                }
            }
            ending.close();
            end(&answers);
            write.abort();
        });
        Connection {
            outbox,
            pending,
            next: AtomicU64::new(1),
            relay,
            reader,
            writer,
        }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.reader.abort();
        self.writer.abort();
        self.relay.close();
        end(&self.pending);
    }
}

/// The end of a connection: each waiting request fails, and the next request
/// opens a new connection.
fn end(pending: &Pending) {
    let mut waiting = locks::lock(pending);
    waiting.stop();
    waiting.answers.clear();
}

async fn send(socket: &mut Socket, message: &ClientMessage) -> io::Result<()> {
    let text = serde_json::to_string(message).map_err(io::Error::other)?;
    socket
        .send(Message::text(text))
        .await
        .map_err(io::Error::other)
}

async fn receive(socket: &mut Socket) -> Option<ServerMessage<Value>> {
    while let Some(Ok(message)) = socket.next().await {
        match message {
            Message::Text(text) => return serde_json::from_str(&text).ok(),
            Message::Close(_) => return None,
            _ => {}
        }
    }
    None
}

/// Whether the engine does `request` when it reads it, in the order of the
/// requests of its session (`docs/architecture/protocol.md`, rule 10): such a
/// request never waits for a worker of the engine, and it has places of its
/// own in the client (rule 8).
fn keeps_order(request: &Request) -> bool {
    matches!(
        request,
        Request::AttachSession(_)
            | Request::DetachSession(_)
            | Request::HideSession(_)
            | Request::WriteSession(_)
            | Request::ClearSession(_)
            | Request::ResizeSession(_)
    )
}

fn stopped() -> EngineError {
    EngineError::unavailable("The engine stopped before it answered.")
}

#[cfg(feature = "host")]
fn lost(error: io::Error) -> EngineError {
    EngineError::unavailable(format!("The connection to the engine failed: {error}."))
}

/// The refusal of an engine that takes no protocol version of this client
/// (`docs/architecture/protocol.md`, rule 3): both versions, and the side to
/// update, `engine` or this app. The text starts as the refusal of the
/// engine, which the Android app reads for its update notice. `refusal` is
/// the answer of the engine to `hello`, when it gave one.
fn other_protocol(refusal: Option<&EngineError>, engine: &str) -> EngineError {
    let theirs = refusal.and_then(|refusal| engine_protocol(&refusal.message));
    let ours = PROTOCOL_VERSION;
    let side = match theirs {
        Some(theirs) if theirs < ours => format!("Update {engine}."),
        Some(theirs) if theirs > ours => "Update this app.".to_owned(),
        _ => format!("This app uses protocol {ours}: update the older one."),
    };
    EngineError::failed(match theirs {
        Some(theirs) => format!("The protocols differ: client {ours}, engine {theirs}. {side}"),
        None => match refusal {
            Some(refusal) => format!("{} {side}", refusal.message),
            None => format!("The engine takes no protocol version of this app. {side}"),
        },
    })
}

/// The protocol of the engine in its refusal of `hello`, such as 18 in
/// `The protocols differ: client 17, engine 18. Update the older one.`
fn engine_protocol(message: &str) -> Option<u32> {
    let (_, rest) = message
        .strip_prefix("The protocols differ: client ")?
        .split_once(", engine ")?;
    let digits = rest.split(|c: char| !c.is_ascii_digit()).next()?;
    digits.parse().ok()
}

#[cfg(all(test, feature = "host"))]
mod tests {
    use super::*;

    /// A WebSocket on an in-memory pipe, a transport that never resets by
    /// itself: the socket of the client, and the socket of the engine.
    async fn pipe() -> (
        Socket,
        tokio_tungstenite::WebSocketStream<tokio::io::DuplexStream>,
    ) {
        let (near, far) = tokio::io::duplex(4 * 1024 * 1024);
        let engine = tokio::spawn(tokio_tungstenite::accept_async(far));
        let near = Tracked::new(Box::new(near));
        let (client, _) = tokio_tungstenite::client_async("ws://localhost/", near)
            .await
            .unwrap();
        (client, engine.await.unwrap().unwrap())
    }

    /// An engine on a free port of 127.0.0.1 that refuses `hello` with
    /// `refusal`, as an engine of another protocol does.
    async fn refusing_engine(refusal: &'static str) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
                    while let Some(Ok(Message::Text(text))) = socket.next().await {
                        let id = serde_json::from_str::<Value>(&text).unwrap()["id"].clone();
                        let answer = serde_json::json!({
                            "id": id,
                            "error": {"code": "failedPrecondition", "message": refusal},
                        });
                        let _ = socket.send(Message::text(answer.to_string())).await;
                    }
                });
            }
        });
        address
    }

    /// Each open place of the client holds a slow request, as a save over a
    /// slow link does: a key still goes at once, because the ordered
    /// requests of the sessions have places of their own.
    #[tokio::test]
    async fn a_key_never_waits_behind_slow_requests() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        // An engine that answers `hello` and each key, and no other request.
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
            while let Some(Ok(Message::Text(text))) = socket.next().await {
                let message = serde_json::from_str::<Value>(&text).unwrap();
                let result = match message["method"].as_str() {
                    Some("hello") => serde_json::json!({"protocol": PROTOCOL_VERSION, "root": "/"}),
                    Some("session.write") => serde_json::json!({}),
                    _ => continue,
                };
                let answer = serde_json::json!({"id": message["id"], "result": result});
                socket
                    .send(Message::text(answer.to_string()))
                    .await
                    .unwrap();
            }
        });
        let client = Arc::new(EngineClient::remote(address, token()));
        client
            .request(Request::Hello(vvorkflow_protocol::Hello {
                protocol: PROTOCOL_VERSION,
            }))
            .await
            .unwrap();
        let mut slow = Vec::new();
        for _ in 0..MAX_OPEN_REQUESTS {
            let client = Arc::clone(&client);
            slow.push(tokio::spawn(async move {
                client
                    .request(Request::ListProjects(vvorkflow_protocol::ListProjects {}))
                    .await
            }));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        let key = Request::WriteSession(vvorkflow_protocol::WriteSession {
            session: "5f0c2a9e41b7d386".into(),
            data: "YQ==".into(),
        });
        let answer = tokio::time::timeout(Duration::from_secs(5), client.request(key)).await;
        assert!(matches!(answer, Ok(Ok(_))), "{answer:?}");
        for request in slow {
            request.abort();
        }
    }

    fn token() -> crate::Token {
        crate::Token::new("0123456789abcdefghijklmnopqrstuvwxyz-_ABCDEF").unwrap()
    }

    /// An engine of another protocol refuses: the client keeps both versions
    /// and names the side to update (`connectionRefused`), also for the text
    /// of an earlier engine. No engine is `unavailable`, and the web UI waits
    /// for it.
    #[tokio::test]
    async fn a_refusal_of_the_protocol_names_both_versions_and_the_side_to_update() {
        let ours = PROTOCOL_VERSION;
        for (refusal, said) in [
            (
                format!("The protocols differ: client {ours}, engine 4. Update the older one."),
                format!(
                    "The protocols differ: client {ours}, engine 4. Update the engine on that computer."
                ),
            ),
            (
                format!("The protocols differ: client {ours}, engine 999. Update the engine."),
                format!("The protocols differ: client {ours}, engine 999. Update this app."),
            ),
        ] {
            let address = refusing_engine(refusal.leak()).await;
            let client = EngineClient::remote(address, token());
            let error = client
                .request(Request::ListProjects(vvorkflow_protocol::ListProjects {}))
                .await
                .unwrap_err();
            assert_eq!(error.code, ErrorCode::ConnectionRefused);
            assert_eq!(error.message, said);
        }

        let free = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = free.local_addr().unwrap().to_string();
        drop(free);
        let error = EngineClient::remote(address, token())
            .request(Request::ListProjects(vvorkflow_protocol::ListProjects {}))
            .await
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::Unavailable, "{}", error.message);
    }

    /// A refusal that names no protocol keeps its text and adds the version
    /// of this client.
    #[test]
    fn a_refusal_with_no_protocol_keeps_its_text() {
        let refusal = EngineError::failed("Another refusal.");
        let said = other_protocol(Some(&refusal), "the engine").message;
        assert_eq!(
            said,
            format!(
                "Another refusal. This app uses protocol {PROTOCOL_VERSION}: update the older one."
            )
        );
        assert_eq!(
            engine_protocol("The protocols differ: client 3, engine 17."),
            Some(17)
        );
        assert_eq!(engine_protocol("The protocols differ: client 3."), None);
    }

    /// The stream of the web UI, and what reaches it.
    fn web_ui() -> (Arc<Flow>, mpsc::UnboundedReceiver<Vec<u8>>) {
        let flow = Arc::new(Flow::default());
        let (sink, stream) = mpsc::unbounded_channel();
        flow.stream(Arc::new(move |bytes| {
            let _ = sink.send(bytes);
        }));
        (flow, stream)
    }

    /// The sink of the web UI hears of each acknowledgment.
    #[test]
    fn the_sink_hears_of_the_bytes_that_the_web_ui_took() {
        #[derive(Default)]
        struct Taken(Mutex<Vec<usize>>);
        impl StreamSink for Taken {
            fn send(&self, _bytes: Vec<u8>) {}

            fn taken(&self, bytes: usize) {
                locks::lock(&self.0).push(bytes);
            }
        }
        let flow = Flow::default();
        let taken = Arc::new(Taken::default());
        flow.stream(taken.clone());
        flow.ack(5);
        flow.ack(7);
        assert_eq!(*locks::lock(&taken.0), [5, 7]);
    }

    fn is_closed(bytes: &[u8]) -> bool {
        serde_json::from_slice::<Value>(bytes)
            .is_ok_and(|event| event["event"] == "connection.closed")
    }

    /// The longest time from the last message of a silent engine to the end
    /// of its connection.
    const SILENT: Duration = Duration::from_secs(40);

    /// The time that a test waits for something that must not come.
    const LONG: Duration = Duration::from_secs(600);

    /// A stream that lets 1 KiB through each second, as a slow link does.
    struct Slow {
        inner: tokio::io::DuplexStream,
        wait: Option<std::pin::Pin<Box<tokio::time::Sleep>>>,
    }

    impl AsyncRead for Slow {
        fn poll_read(
            self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
            buf: &mut tokio::io::ReadBuf<'_>,
        ) -> std::task::Poll<io::Result<()>> {
            std::pin::Pin::new(&mut self.get_mut().inner).poll_read(cx, buf)
        }
    }

    impl AsyncWrite for Slow {
        fn poll_write(
            self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
            buf: &[u8],
        ) -> std::task::Poll<io::Result<usize>> {
            let this = self.get_mut();
            if let Some(wait) = &mut this.wait {
                std::task::ready!(wait.as_mut().poll(cx));
            }
            this.wait = Some(Box::pin(tokio::time::sleep(Duration::from_secs(1))));
            let part = &buf[..buf.len().min(1024)];
            std::pin::Pin::new(&mut this.inner).poll_write(cx, part)
        }

        fn poll_flush(
            self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<io::Result<()>> {
            std::pin::Pin::new(&mut self.get_mut().inner).poll_flush(cx)
        }

        fn poll_shutdown(
            self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<io::Result<()>> {
            std::pin::Pin::new(&mut self.get_mut().inner).poll_shutdown(cx)
        }
    }

    // A large event over a slow link takes longer than the silence that ends
    // a connection, but its bytes move: the connection stays, and the event
    // comes whole.
    #[tokio::test(start_paused = true)]
    async fn a_large_message_over_a_slow_link_keeps_the_connection() {
        let (near, far) = tokio::io::duplex(4 * 1024 * 1024);
        let slow = Slow {
            inner: far,
            wait: None,
        };
        let engine = tokio::spawn(tokio_tungstenite::accept_async(slow));
        let (socket, _) =
            tokio_tungstenite::client_async("ws://localhost/", Tracked::new(Box::new(near)))
                .await
                .unwrap();
        let mut engine = engine.await.unwrap().unwrap();
        let (flow, mut stream) = web_ui();
        let start = tokio::time::Instant::now();
        let connection = Connection::run(socket, flow, None, None);
        // An event of 100 KiB takes 100 seconds on this link.
        let text = serde_json::json!({
            "event": "mail.changed",
            "params": {},
            "padding": "x".repeat(100 * 1024),
        })
        .to_string();
        let sending = tokio::spawn(async move {
            engine.send(Message::text(text)).await.unwrap();
            engine
        });
        let event = tokio::time::timeout(LONG, stream.recv())
            .await
            .expect("the event comes")
            .unwrap();
        assert!(!is_closed(&event), "the connection ended");
        assert!(start.elapsed() > 2 * KEEPALIVE, "{:?}", start.elapsed());
        assert!(!connection.is_gone());
        drop(sending.await.unwrap());
    }

    // A large request over a slow link takes longer than the silence that
    // ends a connection, and the engine says nothing while it reads: the
    // bytes that the link takes keep the connection.
    #[tokio::test(start_paused = true)]
    async fn a_large_request_over_a_slow_link_keeps_the_connection() {
        let (near, far) = tokio::io::duplex(4 * 1024);
        let engine = tokio::spawn(tokio_tungstenite::accept_async(far));
        let slow = Slow {
            inner: near,
            wait: None,
        };
        let (socket, _) =
            tokio_tungstenite::client_async("ws://localhost/", Tracked::new(Box::new(slow)))
                .await
                .unwrap();
        let mut engine = engine.await.unwrap().unwrap();
        let (flow, _stream) = web_ui();
        let start = tokio::time::Instant::now();
        let connection = Connection::run(socket, flow, None, None);
        let text = "x".repeat(100 * 1024);
        connection
            .outbox
            .send(Message::text(text.clone()))
            .await
            .unwrap();
        let received = tokio::time::timeout(LONG, async {
            loop {
                match engine.next().await {
                    Some(Ok(Message::Text(got))) => return got,
                    Some(Ok(_)) => {}
                    other => panic!("the request does not come: {other:?}"),
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(received.len(), text.len());
        assert!(start.elapsed() > 2 * KEEPALIVE, "{:?}", start.elapsed());
        assert!(!connection.is_gone());
    }

    // The network drops with no reset, as a relay or a laptop that sleeps
    // can do: the engine holds its socket, and reads and writes nothing.
    #[tokio::test(start_paused = true)]
    async fn a_connection_that_stops_answering_without_a_reset_ends_with_a_notice() {
        let (socket, engine) = pipe().await;
        let (flow, mut stream) = web_ui();
        let start = tokio::time::Instant::now();
        let connection = Connection::run(socket, flow, None, None);

        let notice = tokio::time::timeout(LONG, stream.recv())
            .await
            .expect("no connection.closed in 10 minutes")
            .unwrap();

        assert!(is_closed(&notice));
        assert!(start.elapsed() <= SILENT, "{:?}", start.elapsed());
        assert!(connection.is_gone());
        drop(engine);
    }

    #[tokio::test(start_paused = true)]
    async fn a_connection_that_answers_pings_stays_open() {
        let (socket, mut engine) = pipe().await;
        let (flow, mut stream) = web_ui();
        let connection = Connection::run(socket, flow, None, None);
        // An engine that reads answers each ping with a pong, as the engine
        // does, and sends nothing else.
        let pings = tokio::spawn(async move {
            let mut pings = 0;
            while let Some(Ok(message)) = engine.next().await {
                if matches!(message, Message::Ping(_)) {
                    pings += 1;
                }
            }
            pings
        });

        tokio::time::sleep(LONG).await;

        assert!(stream.try_recv().is_err(), "the connection ended");
        assert!(!connection.is_gone());
        drop(connection);
        let pings = pings.await.unwrap();
        assert!(pings >= LONG.as_secs() / SILENT.as_secs(), "{pings} pings");
    }

    // While the web UI did not take enough, the client reads nothing, so the
    // silence of the engine counts only from the moment that it reads again.
    #[tokio::test(start_paused = true)]
    async fn a_connection_counts_the_silence_only_while_it_reads() {
        let (socket, mut engine) = pipe().await;
        let (flow, mut stream) = web_ui();
        let connection = Connection::run(socket, Arc::clone(&flow), None, None);
        let output = [0; 64 * 1024];
        let frame = Frame::Output {
            passive: false,
            session: "5f0c2a9e41b7d386",
            bytes: &output,
        }
        .encode();
        for _ in 0..=STREAM_LIMIT / output.len() {
            engine.send(Message::binary(frame.clone())).await.unwrap();
        }

        tokio::time::sleep(LONG).await;
        let mut taken = 0;
        while let Ok(bytes) = stream.try_recv() {
            assert!(!is_closed(&bytes), "the connection ended");
            taken += bytes.len();
        }
        assert!(!connection.is_gone());

        let start = tokio::time::Instant::now();
        flow.ack(taken);
        let notice = loop {
            let bytes = tokio::time::timeout(LONG, stream.recv())
                .await
                .expect("no connection.closed in 10 minutes")
                .unwrap();
            if is_closed(&bytes) {
                break bytes;
            }
        };
        assert!(is_closed(&notice));
        assert!(start.elapsed() <= SILENT, "{:?}", start.elapsed());
        drop(engine);
    }

    // The sessions of the web UI on that connection lose their output, so
    // the web UI hears the end and attaches its terminals again.
    #[tokio::test]
    async fn an_earlier_engine_that_does_not_answer_in_time_ends_with_a_notice() {
        // A Unix socket path has a short limit, and the macOS TMPDIR is long.
        #[cfg(unix)]
        let base = tempfile::tempdir_in("/tmp").unwrap();
        #[cfg(windows)]
        let base = tempfile::tempdir().unwrap();
        let endpoint = Endpoint::in_folder(base.path().join("run"));
        endpoint.prepare().unwrap();
        let _lock = endpoint.lock().unwrap();
        let mut listener = endpoint.bind().unwrap();
        let (taken, mut held) = mpsc::unbounded_channel();
        let engine = tokio::spawn(async move {
            let stream = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
            while let Some(Ok(Message::Text(text))) = socket.next().await {
                let message: Value = serde_json::from_str(&text).unwrap();
                if message["method"] != "hello" {
                    let _ = taken.send(());
                    continue;
                }
                let protocol = &message["params"]["protocol"];
                let answer =
                    serde_json::json!({"id": message["id"], "result": {"protocol": protocol}});
                socket
                    .send(Message::text(answer.to_string()))
                    .await
                    .unwrap();
            }
        });
        let flow = Arc::new(Flow::default());
        let (sink, mut stream) = mpsc::unbounded_channel();
        flow.stream(Arc::new(move |bytes| {
            let _ = sink.send(bytes);
        }));
        let scope = crate::router::Scope::default();
        let (ends, mut ended) = mpsc::unbounded_channel();
        let on_end = Arc::new(move |end| {
            if let Ended::Connection = end {
                let _ = ends.send(());
            }
        });
        let client = EngineClient::other(endpoint, flow, on_end, scope);
        let request = client.request(Request::ListSessions(Default::default()));
        tokio::pin!(request);
        tokio::select! {
            _ = &mut request => panic!("the engine never answers"),
            Some(()) = held.recv() => {}
        }
        // The clock moves on by itself to the answer time.
        tokio::time::pause();
        assert!(request.await.unwrap_err().message.contains("in time"));
        // The router hears the end, and tells the workbench which sessions
        // attach again: the connection of the workbench stays.
        assert!(ended.try_recv().is_ok(), "the router hears no end");
        assert!(
            stream.try_recv().is_err(),
            "a notice of the whole connection"
        );
        engine.abort();
    }
}
