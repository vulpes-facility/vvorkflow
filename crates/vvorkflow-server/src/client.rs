//! The client of the engine process, for the app core: it connects to the
//! engine of an endpoint, starts one when none listens, and matches each
//! answer to its request by id. It also connects to the engine of another
//! version for its sessions and to a remote engine with a token.
//! It never starts either of them.
//! It passes each event and each binary frame of the engine on to the stream
//! of the web UI, in the order of the connection, and stops to read while the
//! web UI did not take 1 MiB of them (`docs/architecture.md`, "Protocol").

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::{Notify, OwnedSemaphorePermit, Semaphore, mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::http::header::AUTHORIZATION;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use vvorkflow_protocol::{
    ClientMessage, ConnectionClosed, EngineError, ErrorCode, Event, FIRST_SESSION_PROTOCOL, Frame,
    Hello, MAX_OPEN_REQUESTS, PROTOCOL_VERSION, Request, ServerMessage, Shutdown,
};

use crate::endpoint::BUSY;
use crate::{Endpoint, Token};

/// The time that a new engine process has to listen.
const START: Duration = Duration::from_secs(10);

/// The time that an engine has for the WebSocket handshake and its answer to
/// `hello` or to `shutdown`.
const ANSWER: Duration = Duration::from_secs(10);

/// The time that the client waits for another app that starts or replaces
/// the engine. It is longer than the longest start of this client.
const TURN: Duration = Duration::from_secs(60);

/// The stream of a connection: the local endpoint, or a TCP connection to
/// a loopback port.
pub(crate) trait Transport: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Transport for T {}

type Socket = tokio_tungstenite::WebSocketStream<Box<dyn Transport>>;
type Pending = Arc<Mutex<Waiting>>;

/// The bytes of the events and the frames that the web UI did not take yet,
/// from which the client stops to read the connection.
pub const STREAM_LIMIT: usize = 1024 * 1024;

/// The largest message of the engine: a screen frame of 32 MiB and its 21
/// bytes of head, with room.
const MAX_ENGINE_MESSAGE: usize = 33 * 1024 * 1024;

/// Where the client passes each event and each binary frame on: the web UI.
type Sink = Arc<dyn Fn(Vec<u8>) + Send + Sync>;
type OnEnd = Arc<dyn Fn(String) + Send + Sync>;

/// The stream to the web UI, and the bytes on it that the web UI did not
/// take yet. The clients of a router share one.
#[derive(Default)]
pub(crate) struct Flow {
    sink: Mutex<Option<Sink>>,
    unread: AtomicUsize,
    room: Notify,
}

impl Flow {
    fn sink(&self) -> Option<Sink> {
        self.sink
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// Sets the stream of the web UI, which starts with no bytes to take.
    pub(crate) fn stream(&self, sink: Sink) {
        *self
            .sink
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(sink);
        self.unread.store(0, Ordering::Release);
        self.room.notify_waiters();
    }

    /// Takes away `bytes` that the web UI took.
    pub(crate) fn ack(&self, bytes: usize) {
        let _ = self
            .unread
            .try_update(Ordering::AcqRel, Ordering::Acquire, |unread| {
                Some(unread.saturating_sub(bytes))
            });
        self.room.notify_waiters();
    }

    /// Passes bytes on, and counts them until the web UI takes them.
    fn pass(&self, bytes: Vec<u8>) {
        if let Some(sink) = self.sink() {
            self.unread.fetch_add(bytes.len(), Ordering::AcqRel);
            sink(bytes);
        }
    }

    fn closed(&self) {
        let event = Event::ConnectionClosed(ConnectionClosed {});
        self.pass(serde_json::to_vec(&event).unwrap_or_default());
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
/// `connection.closed` once, after the last of them.
struct Relay {
    flow: Arc<Flow>,
    closed: Mutex<bool>,
}

impl Relay {
    fn pass(&self, bytes: Vec<u8>) {
        let closed = self
            .closed
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !*closed {
            self.flow.pass(bytes);
        }
    }

    fn close(&self) {
        let mut closed = self
            .closed
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !*closed {
            *closed = true;
            self.flow.closed();
        }
    }

    /// Ends the relay with no `connection.closed`: the connection closes on
    /// purpose, with no session of the web UI on it.
    fn silence(&self) {
        *self
            .closed
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = true;
    }
}

/// The requests of a connection that wait for an answer, and whether the
/// connection is gone. A gone connection takes no new request, so that no
/// request waits for an answer that cannot come.
#[derive(Default)]
struct Waiting {
    gone: bool,
    answers: HashMap<u64, Open>,
}

/// One open request: where its answer goes, and its place in the open
/// requests of the client, which it keeps until the answer comes or the
/// connection ends, also when the caller no longer waits.
struct Open {
    answer: oneshot::Sender<ServerMessage<Value>>,
    _place: OwnedSemaphorePermit,
}

/// A connection to the engine process that the client opens when it needs
/// one, and opens again after the engine stops.
pub struct EngineClient {
    target: Target,
    connection: tokio::sync::Mutex<Slot>,
    /// The places of the open requests: the engine closes a connection with
    /// more than `MAX_OPEN_REQUESTS`, so a request waits here for a place.
    open: Arc<Semaphore>,
    start: Duration,
    flow: Arc<Flow>,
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
    Local {
        endpoint: Endpoint,
        program: Box<dyn Fn() -> Command + Send + Sync>,
    },
    /// The engine of another version on this computer, which the client
    /// never starts, and uses only for its sessions.
    Other { endpoint: Endpoint, on_end: OnEnd },
    /// A remote engine, at a loopback address.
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
    /// The engine takes no protocol version of this client.
    OtherVersion,
    Failed(EngineError),
}

impl EngineClient {
    /// A client of the engine on `endpoint`. `program` makes the command that
    /// starts an engine process on that endpoint; the client adds the
    /// standard streams.
    pub fn new(
        endpoint: Endpoint,
        program: impl Fn() -> Command + Send + Sync + 'static,
    ) -> EngineClient {
        EngineClient::to(
            Target::Local {
                endpoint,
                program: Box::new(program),
            },
            Arc::default(),
        )
    }

    /// A client of a remote engine (`docs/architecture.md`, "Remote access"):
    /// it connects to `address`, a host and a port on this computer,
    /// and sends `token` in the handshake.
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
    pub(crate) fn other(endpoint: Endpoint, flow: Arc<Flow>, on_end: OnEnd) -> EngineClient {
        EngineClient::to(Target::Other { endpoint, on_end }, flow)
    }

    /// The same client, with the stream `flow` of a router.
    pub(crate) fn sharing(mut self, flow: Arc<Flow>) -> EngineClient {
        self.flow = flow;
        self
    }

    fn to(target: Target, flow: Arc<Flow>) -> EngineClient {
        EngineClient {
            target,
            connection: Default::default(),
            open: Arc::new(Semaphore::new(MAX_OPEN_REQUESTS)),
            start: START,
            flow,
        }
    }

    /// Sets the stream of the web UI: each event and each binary frame of the
    /// engine goes to `sink`, in the order of the connection. An event is its
    /// JSON text, and a frame is its bytes, so the first byte tells them
    /// apart: `{` starts an event. A new stream replaces the last one, and
    /// starts with no bytes to take.
    pub fn stream(&self, sink: impl Fn(Vec<u8>) + Send + Sync + 'static) {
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
    pub fn start_time(mut self, time: Duration) -> EngineClient {
        self.start = time;
        self
    }

    /// Opens the connection to the engine of another version, when it has
    /// none, and tells how that went.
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
            Err(Refused::OtherVersion) => Reach::NoProtocol,
            Err(Refused::Failed(_)) => Reach::Failed,
        }
    }

    /// Closes the connection with no `connection.closed` on the stream, for
    /// an engine that has no session of the web UI.
    pub(crate) async fn close_quietly(&self) {
        if let Some(connection) = self.connection.lock().await.current.take() {
            connection.relay.silence();
        }
    }

    /// Pause the transport without ending server sessions. Defer the stream
    /// reset until resume so that subscribers can restore their watches then.
    pub async fn set_remote_enabled(&self, enabled: bool) {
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

    /// Sends one request to the engine, and waits for its answer.
    ///
    /// Returns the JSON value of the answer. Returns the error of the engine,
    /// or `failedPrecondition` when no engine can start or the engine stops
    /// before it answers. A request that the engine did not answer is not
    /// sent again.
    pub async fn request(&self, request: Request) -> Result<Value, EngineError> {
        let place = Arc::clone(&self.open)
            .acquire_owned()
            .await
            .map_err(|_| refused("The client is closed.".to_owned()))?;
        let stops = matches!(request, Request::Shutdown(_));
        let (outbox, pending, id) = {
            let mut slot = self.connection.lock().await;
            if slot.paused {
                return Err(refused("Remote connections are off.".into()));
            }
            if slot.current.as_ref().is_none_or(Connection::is_gone) {
                slot.current = Some(self.establish().await?);
            }
            let open = slot.current.as_ref().expect("the slot holds a connection");
            let id = open.next.fetch_add(1, Ordering::Relaxed);
            (open.outbox.clone(), Arc::clone(&open.pending), id)
        };
        let text = serde_json::to_string(&ClientMessage { id, request })
            .map_err(|error| refused(format!("The request does not serialize: {error}.")))?;
        // The place in the queue of the writer comes first. Then nothing
        // waits between the entry of the request and its send, so a caller
        // that drops this future leaves no entry without a request.
        let Ok(queued) = outbox.reserve().await else {
            end(&pending);
            return Err(stopped());
        };
        let (answer, wait) = oneshot::channel();
        {
            let mut waiting = pending.lock().expect("the pending lock is never poisoned");
            if waiting.gone {
                return Err(stopped());
            }
            let open = Open {
                answer,
                _place: place,
            };
            waiting.answers.insert(id, open);
        }
        queued.send(Message::text(text));
        match wait.await {
            Ok(ServerMessage::Result { result, .. }) => {
                // The engine closes this connection now: the next request
                // opens a new one at once.
                if stops {
                    pending
                        .lock()
                        .expect("the pending lock is never poisoned")
                        .gone = true;
                }
                Ok(result)
            }
            Ok(ServerMessage::Error { error, .. }) => Err(error),
            Err(_) => Err(stopped()),
        }
    }

    /// Opens a connection: to the engine that listens, or to a new one.
    async fn establish(&self) -> Result<Connection, EngineError> {
        match &self.target {
            Target::Remote { address, .. } | Target::Direct { address, .. } => {
                return self.open().await.map_err(|refusal| match refusal {
                    Refused::Failed(error) => error,
                    Refused::Absent => refused(format!(
                        "No engine answers at {address}. Check the engine and the local port."
                    )),
                    Refused::OtherVersion => refused(
                        "The remote engine uses another protocol version: update vvorkflow-server on that machine."
                            .to_owned(),
                    ),
                });
            }
            Target::Other { endpoint, .. } => {
                return self.open().await.map_err(|refusal| match refusal {
                    Refused::Failed(error) => error,
                    Refused::Absent => refused(format!("The engine {} stopped.", endpoint.name())),
                    Refused::OtherVersion => refused(format!(
                        "The engine {} takes no protocol version of this app.",
                        endpoint.name()
                    )),
                });
            }
            Target::Local { .. } => {}
        }
        let other_version = || {
            refused(
                "An engine of another protocol version listens on the endpoint of this version."
                    .to_owned(),
            )
        };
        match self.open().await {
            Ok(connection) => return Ok(connection),
            Err(Refused::Failed(error)) => return Err(error),
            Err(Refused::OtherVersion) => return Err(other_version()),
            Err(Refused::Absent) => {}
        }
        // Another app can start the engine while this one waits for its
        // turn: ask again, and use the engine of that app.
        let _turn = self.turn().await?;
        match self.open().await {
            Ok(connection) => return Ok(connection),
            Err(Refused::Failed(error)) => return Err(error),
            Err(Refused::OtherVersion) => return Err(other_version()),
            Err(Refused::Absent) => {}
        }
        self.start().await?;
        match self.open().await {
            Ok(connection) => Ok(connection),
            Err(Refused::Failed(error)) => Err(error),
            Err(Refused::Absent | Refused::OtherVersion) => Err(refused(
                "The engine that the app started does not answer.".to_owned(),
            )),
        }
    }

    /// Waits for the turn of this app to start the engine.
    async fn turn(&self) -> Result<File, EngineError> {
        let (endpoint, _) = self.local()?;
        endpoint.prepare().map_err(refused)?;
        let deadline = tokio::time::Instant::now() + TURN;
        loop {
            if let Some(turn) = endpoint.turn().map_err(refused)? {
                return Ok(turn);
            }
            if tokio::time::Instant::now() > deadline {
                return Err(refused(
                    "Another app starts the engine, and does not finish.".to_owned(),
                ));
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Connects, and says `hello`. Fails when the engine does not answer in
    /// [`ANSWER`], so that an engine that hangs does not stop each request.
    async fn open(&self) -> Result<Connection, Refused> {
        tokio::time::timeout(ANSWER, self.greet())
            .await
            .unwrap_or_else(|_| {
                Err(Refused::Failed(refused(
                    "The engine does not answer.".to_owned(),
                )))
            })
    }

    async fn greet(&self) -> Result<Connection, Refused> {
        let socket = self.say_hello().await?;
        let on_end = match &self.target {
            Target::Other { on_end, .. } => Some(Arc::clone(on_end)),
            _ => None,
        };
        Ok(Connection::run(socket, Arc::clone(&self.flow), on_end))
    }

    /// Connects, and says `hello`: the socket of an engine that takes a
    /// protocol version of this client. The engine of this version takes
    /// [`PROTOCOL_VERSION`]; the engine of another version can take an
    /// earlier one, down to [`FIRST_SESSION_PROTOCOL`], because its session
    /// requests keep their shape. An engine closes the connection after it
    /// refuses a version, so each version gets a new connection.
    async fn say_hello(&self) -> Result<Socket, Refused> {
        let lowest = if matches!(self.target, Target::Other { .. }) {
            FIRST_SESSION_PROTOCOL
        } else {
            PROTOCOL_VERSION
        };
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
                Some(ServerMessage::Result { .. }) => return Ok(socket),
                Some(ServerMessage::Error { error, .. })
                    if error.code == ErrorCode::FailedPrecondition => {}
                Some(ServerMessage::Error { error, .. }) => return Err(Refused::Failed(error)),
                // The engine left while the connection opened.
                None => return Err(Refused::Absent),
            }
        }
        Err(Refused::OtherVersion)
    }

    async fn handshake(&self) -> Result<Socket, Refused> {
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
            Target::Local { endpoint, .. } | Target::Other { endpoint, .. } => {
                let stream = endpoint.connect().await.map_err(absent)?;
                (Box::new(stream), "ws://localhost/".into_client_request())
            }
            Target::Direct { address, peer } => {
                let (stream, _) = peer.connect().await.map_err(|e| {
                    Refused::Failed(refused(format!("Cannot connect to {address}: {e}")))
                })?;
                (
                    Box::new(stream),
                    format!("wss://{address}/").into_client_request(),
                )
            }
            Target::Remote { address, token } => {
                let endpoint = crate::loopback_endpoint(address)
                    .map_err(|reason| Refused::Failed(refused(reason.to_owned())))?;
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
        let request = request.map_err(|error| Refused::Failed(lost(io::Error::other(error))))?;
        let config = WebSocketConfig::default()
            .max_message_size(Some(MAX_ENGINE_MESSAGE))
            .max_frame_size(Some(MAX_ENGINE_MESSAGE));
        tokio_tungstenite::client_async_with_config(request, stream, Some(config))
            .await
            .map(|(socket, _)| socket)
            .map_err(|error| match error {
                tokio_tungstenite::tungstenite::Error::Http(response)
                    if response.status() == StatusCode::UNAUTHORIZED =>
                {
                    Refused::Failed(refused("The remote engine refuses the token.".to_owned()))
                }
                tokio_tungstenite::tungstenite::Error::Http(response)
                    if response.status() == StatusCode::FORBIDDEN =>
                {
                    Refused::Failed(refused("This device cannot open the workbench.".into()))
                }
                _ => Refused::Absent,
            })
    }

    /// The endpoint and the program of the engine of this version. Refuses
    /// the engine of another version and a remote engine, which the app never
    /// starts.
    fn local(&self) -> Result<(&Endpoint, &(dyn Fn() -> Command + Send + Sync)), EngineError> {
        match &self.target {
            Target::Local { endpoint, program } => Ok((endpoint, program.as_ref())),
            Target::Other { .. } | Target::Remote { .. } | Target::Direct { .. } => Err(refused(
                "The app starts only the engine of its own version.".to_owned(),
            )),
        }
    }

    /// Starts an engine process, detached from the app, with its stderr in
    /// the log of the endpoint, and waits until it listens.
    ///
    /// Fails with the last line of the log when the process stops first, for
    /// example because the projects root is not correct. When the process
    /// does not listen in the start time, or when the caller no longer
    /// waits, the client stops the process.
    async fn start(&self) -> Result<(), EngineError> {
        // An engine at the end of its idle time can still hold the lock for a
        // moment: then the new engine stops at once, and the client tries
        // again.
        for _ in 0..2 {
            match self.start_once().await {
                Err(error) if error.message.starts_with(BUSY) => {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
                other => return other,
            }
        }
        self.start_once().await
    }

    async fn start_once(&self) -> Result<(), EngineError> {
        let (endpoint, program) = self.local()?;
        endpoint.prepare().map_err(refused)?;
        let log_path = endpoint.log().map_err(lost)?;
        let mut log = std::fs::File::options()
            .create(true)
            .truncate(true)
            .read(true)
            .write(true)
            .open(&log_path)
            .map_err(|error| {
                refused(format!(
                    "The app cannot open {}: {error}.",
                    log_path.display()
                ))
            })?;
        let mut command = program();
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log.try_clone().map_err(lost)?);
        detach(&mut command);
        let mut process =
            Starting(Some(command.spawn().map_err(|error| {
                refused(format!("The app cannot start the engine: {error}."))
            })?));
        let deadline = tokio::time::Instant::now() + self.start;
        loop {
            if endpoint.connect().await.is_ok() {
                break;
            }
            if let Some(status) = process.stopped() {
                // Another engine can start at the same time, for example from
                // a command line: when this one stops because the other
                // listens, use the other one.
                if endpoint.connect().await.is_ok() {
                    break;
                }
                let mut text = String::new();
                let _ = log.seek(SeekFrom::Start(0));
                let _ = log.read_to_string(&mut text);
                let message = text
                    .lines()
                    .rev()
                    .find(|line| !line.trim().is_empty())
                    .map_or_else(
                        || format!("The engine stopped at start ({status})."),
                        str::to_owned,
                    );
                return Err(refused(message));
            }
            if tokio::time::Instant::now() > deadline {
                return Err(refused("The engine did not start in time.".to_owned()));
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        process.keep();
        Ok(())
    }
}

/// An engine process that does not listen yet. When this value drops, for
/// example because the start time is over or the caller no longer waits, the
/// process stops.
struct Starting(Option<Child>);

impl Starting {
    /// The exit status, when the process stopped.
    fn stopped(&mut self) -> Option<ExitStatus> {
        let status = self.0.as_mut()?.try_wait().ok()??;
        self.0 = None;
        Some(status)
    }

    /// Lets the process continue after this value drops.
    fn keep(mut self) {
        if let Some(child) = self.0.take() {
            collect(child);
        }
    }
}

impl Drop for Starting {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            collect(child);
        }
    }
}

/// Collects the exit status of the process when it stops, so that it does
/// not stay as a zombie while the app runs.
fn collect(mut child: Child) {
    std::thread::spawn(move || child.wait());
}

impl Connection {
    fn is_gone(&self) -> bool {
        self.pending
            .lock()
            .expect("the pending lock is never poisoned")
            .gone
    }

    /// Starts the writer and the reader of an open socket.
    fn run(socket: Socket, flow: Arc<Flow>, on_end: Option<OnEnd>) -> Connection {
        let (mut sink, mut source) = socket.split();
        let (outbox, mut queue) = mpsc::channel::<Message>(64);
        let pending: Pending = Arc::default();
        let relay = Arc::new(Relay {
            flow: Arc::clone(&flow),
            closed: Mutex::new(false),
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
        // The connection ends when the reader ends: the writer then stops
        // too, so that the socket closes, and the engine has its place again.
        let write = writer.abort_handle();
        let reader = tokio::spawn(async move {
            loop {
                // While the web UI did not take enough, the engine waits, so
                // that its limits apply, and no queue of the app grows.
                flow.wait_for_room().await;
                let Some(Ok(message)) = source.next().await else {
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
                        ending.pass(text.as_bytes().to_vec());
                        if let (Some(notify), Event::SessionEnded(ended)) = (&on_end, event) {
                            notify(ended.session);
                        }
                        continue;
                    }
                    break;
                };
                let id = match &answer {
                    ServerMessage::Result { id, .. } | ServerMessage::Error { id, .. } => *id,
                };
                let open = answers
                    .lock()
                    .expect("the pending lock is never poisoned")
                    .answers
                    .remove(&id);
                if let Some(open) = open {
                    let _ = open.answer.send(answer);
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
    let mut waiting = pending.lock().expect("the pending lock is never poisoned");
    waiting.gone = true;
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

/// Starts the process in a group of its own, so that it continues when the
/// app, or the terminal that started the app, stops.
fn detach(command: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
}

fn refused(message: String) -> EngineError {
    EngineError {
        code: ErrorCode::FailedPrecondition,
        message,
    }
}

fn stopped() -> EngineError {
    refused("The engine stopped before it answered.".to_owned())
}

fn lost(error: io::Error) -> EngineError {
    refused(format!("The connection to the engine failed: {error}."))
}
