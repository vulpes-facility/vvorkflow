//! The engine process, `vvorkflow-server`: it serves one engine on a local
//! endpoint to the app core of the desktop app. Each connection carries
//! WebSocket frames; a text frame holds one JSON message of the envelope of
//! `vvorkflow-protocol`. `docs/architecture.md` gives the rules.

pub mod agent_tools;
mod client;
mod connection;
mod direct;
mod endpoint;
pub use direct::{
    Device, DirectClient, DirectListener, Permission, Permissions, access, direct_address,
    validate_certificate,
};
mod mailbox;
pub use mailbox::{
    cli,
    peers::{Credential, configure_connections, configure_mail},
};
mod remote;
mod router;

use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::Duration;

use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Notify, Semaphore, watch};
use vvorkflow_engine::Engine;

pub use client::{EngineClient, STREAM_LIMIT};
pub use endpoint::{ClientStream, Endpoint, Listener, ServerStream};
pub use remote::{Remote, Token, loopback_endpoint};
pub use router::EngineRouter;

use crate::connection::Origin;

/// The version of the release of this engine, which names its endpoint
/// (`docs/architecture.md`, "Engine versions").
pub const ENGINE_VERSION: &str = env!("VVORKFLOW_ENGINE_VERSION");

/// The largest message that each reader of a connection takes, the engine
/// and the app core: 32 MiB, because the JSON of a text of 4 MiB, in
/// `file.write` and in the answer of `file.read`, can have 24 MiB.
pub const MAX_MESSAGE: usize = 32 * 1024 * 1024;

/// The limits of an engine process, so that it does not keep memory for
/// nobody, and no client can take all of it.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// The time without a client after which the process stops.
    pub idle: Duration,
    /// The time that a client has for the WebSocket handshake and `hello`.
    pub hello: Duration,
    /// The clients that the engine serves at the same time. The engine
    /// closes the connection of a client after them at once.
    pub clients: usize,
    /// The requests of all clients that run at the same time, each on a
    /// blocking thread.
    pub workers: usize,
}

impl Default for Limits {
    /// The limits of the binary: 5 minutes, 10 seconds, 32 clients, and 8
    /// workers.
    fn default() -> Limits {
        Limits {
            idle: Duration::from_secs(5 * 60),
            hello: Duration::from_secs(10),
            clients: 32,
            workers: 8,
        }
    }
}

/// Serves the engine on the endpoint until a client sends `shutdown`, or
/// until no client is connected and no session runs for the idle time of the
/// `limits`. With `remote`, it also serves the remote clients on
/// `127.0.0.1`, and does not stop for the idle time.
///
/// Returns after the last answer is sent, and removes the socket. Refuses an
/// endpoint whose folder is not safe, an endpoint where another engine
/// listens, and a remote port where it cannot listen.
pub async fn serve(
    endpoint: &Endpoint,
    engine: Arc<Engine>,
    limits: Limits,
    remote: Option<Remote>,
) -> Result<(), String> {
    serve_with_direct(endpoint, engine, limits, remote, None).await
}

/// Serve a standalone engine with optional direct network access.
pub async fn serve_with_direct(
    endpoint: &Endpoint,
    engine: Arc<Engine>,
    limits: Limits,
    remote: Option<Remote>,
    direct: Option<DirectListener>,
) -> Result<(), String> {
    serve_configured(endpoint, engine, limits, remote, direct, None).await
}

/// Serve a standalone or desktop-managed engine. Only a local engine
/// launched by the desktop reads the app's idle preference.
pub async fn serve_configured(
    endpoint: &Endpoint,
    engine: Arc<Engine>,
    limits: Limits,
    remote: Option<Remote>,
    mut direct: Option<DirectListener>,
    settings: Option<std::path::PathBuf>,
) -> Result<(), String> {
    endpoint.prepare()?;
    // The lock stays held until this function returns, after the listener
    // removes the socket.
    let _lock = endpoint.lock()?;
    let listener = endpoint.bind().map_err(|error| {
        format!(
            "The engine cannot listen in {}: {error}.",
            endpoint.folder().display()
        )
    })?;
    let mut remote = match remote {
        Some(Remote { port, token }) => {
            let address = (Ipv4Addr::LOCALHOST, port);
            let listener = TcpListener::bind(address).await.map_err(|error| {
                format!("The engine cannot listen on 127.0.0.1:{port}: {error}.")
            })?;
            Some((listener, token))
        }
        None => None,
    };
    let mut manager = access::Manager::start(
        engine.canonical_projects_root(),
        settings.as_deref(),
        &mut direct,
    )
    .await;
    let (access, mut commands) = tokio::sync::mpsc::channel(8);
    // The listeners go away when a client sends `shutdown`, so that no new
    // client reaches an engine that stops.
    let mut listener = Some(listener);
    let stop = Arc::new(Stop::default());
    let empty = Arc::new(Notify::new());
    {
        let wake = empty.clone();
        engine
            .sessions()
            .on_empty(Arc::new(move || wake.notify_one()));
    }
    let shared = Arc::new(connection::Shared {
        access,
        greeted: Default::default(),
        runtime: endpoint.check().map_err(|e| e.to_string())?,
        mail: Arc::new(mailbox::Mail::new(
            direct.as_ref().map(|d| d.device.clone()),
        )),
        engine,
        workers: Arc::new(Semaphore::new(limits.workers)),
        hello: limits.hello,
        stop: Arc::clone(&stop),
    });
    manager.sync(&direct, &shared.mail);
    let (clients, mut count) = watch::channel(0_usize);
    let clients = Arc::new(clients);
    let mut starting_session = false;
    loop {
        let alone = *count.borrow_and_update() == 0;
        let idle = alone
            && remote.is_none()
            && direct.is_none()
            && listener.is_some()
            && shared.engine.sessions().count() == 0;
        let can_stop_now =
            shared.greeted.load(std::sync::atomic::Ordering::Acquire) && !starting_session;
        tokio::select! {
            Some(cmd)=commands.recv(), if listener.is_some()=>manager.apply(cmd,&mut direct,&shared.mail).await,
            ()=DirectListener::trust_changed(&direct), if listener.is_some()=>manager.sync(&direct,&shared.mail),
            accepted = accept(&mut listener) => match accepted {
                Ok(stream) if *clients.borrow() < limits.clients => {
                    let client = Client::join(&clients);
                    tokio::spawn(connection::serve(stream, Arc::clone(&shared), client, Origin::Local));
                }
                // Too many clients: the stream closes when it drops.
                Ok(_) => {}
                // A failed accept, for example when the client left at once,
                // does not stop the engine; a short wait keeps an error that
                // repeats from taking a whole core.
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            },
            accepted = accept_remote(&remote) => match accepted {
                Ok((stream, token)) if *clients.borrow() < limits.clients => {
                    // A terminal sends each key in a small frame.
                    let _ = stream.set_nodelay(true);
                    let client = Client::join(&clients);
                    let origin = Origin::Remote(token);
                    tokio::spawn(connection::serve(stream, Arc::clone(&shared), client, origin));
                }
                Ok(_) => {}
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            },
            accepted = DirectListener::accept(&direct) => match accepted {
                Ok(incoming) if *clients.borrow() < limits.clients => {
                    tokio::spawn(incoming.serve(Arc::clone(&shared), Client::join(&clients)));
                }
                Ok(_) => {}
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            },
            _ = count.changed() => starting_session = false,
            () = stop.closing.notified() => {
                listener = None;
                remote = None;
                direct = None;
                stop.closed.notify_one();
            }
            () = stop.done.notified() => return Ok(()),
            () = empty.notified() => starting_session = false,
            () = idle_delay(settings.as_deref(), can_stop_now, limits.idle), if idle => {
                // Reserve the gate against a session starting on a worker
                // after its client disconnected.
                if shared.engine.sessions().close_if_idle().is_ok() {
                    return Ok(());
                }
                // Wait for the end event. Keep the normal timeout as a
                // fallback if the shell fails to start without an event.
                starting_session = true;
            }
        }
    }
}

/// Read the latest saved choice only on transition to idle. A new
/// connection cancels both the read and the delay.
async fn idle_delay(settings: Option<&std::path::Path>, can_stop_now: bool, delay: Duration) {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Preference {
        stop_engine_when_idle: bool,
    }
    if can_stop_now
        && let Some(path) = settings
        && let Ok(data) = tokio::fs::read(path).await
        && serde_json::from_slice::<Preference>(&data).is_ok_and(|p| p.stop_engine_when_idle)
    {
        return;
    }
    tokio::time::sleep(delay).await;
}

/// The stop of the engine after `shutdown`: first it stops to listen, then
/// it answers, and after the answer is written, it stops.
#[derive(Default)]
pub(crate) struct Stop {
    closing: Notify,
    closed: Notify,
    done: Notify,
}

impl Stop {
    /// Returns when the engine no longer listens, so that no new client
    /// reaches an engine that stops.
    pub(crate) async fn begin(&self) {
        self.closing.notify_one();
        self.closed.notified().await;
    }

    pub(crate) fn finish(&self) {
        self.done.notify_one();
    }
}

/// The next connection, or none while the engine does not listen.
async fn accept(listener: &mut Option<Listener>) -> std::io::Result<ServerStream> {
    match listener {
        Some(listener) => listener.accept().await,
        None => std::future::pending().await,
    }
}

/// The next remote connection, with the token that it needs, or none while
/// the engine does not listen for remote clients.
async fn accept_remote(
    remote: &Option<(TcpListener, Token)>,
) -> std::io::Result<(TcpStream, Token)> {
    match remote {
        Some((listener, token)) => {
            let (stream, _) = listener.accept().await?;
            Ok((stream, token.clone()))
        }
        None => std::future::pending().await,
    }
}

/// One connected client, which the engine counts until it leaves.
pub(crate) struct Client(Arc<watch::Sender<usize>>);

impl Client {
    fn join(clients: &Arc<watch::Sender<usize>>) -> Client {
        clients.send_modify(|count| *count += 1);
        Client(Arc::clone(clients))
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        self.0.send_modify(|count| *count -= 1);
    }
}
