//! Native daemon startup and connection lifetimes.
use super::*;
use crate::connection::Origin;
use crate::endpoint::HeldLock;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use vvorkflow_protocol::locks;

use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Notify, OwnedSemaphorePermit, Semaphore, watch};
use vvorkflow_engine::Engine;

/// The limits of an engine process, so that it does not keep memory for
/// nobody, and no client can take all of it.
/// The default of [`Limits::silent`], which the mail links of other engines
/// also use.
pub(crate) const SILENT: Duration = Duration::from_secs(45);

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// The time without a client after which the process stops.
    pub idle: Duration,
    /// The time that a client has from its accept to `hello`.
    pub hello: Duration,
    /// The time with no byte from a network client, remote or direct, after
    /// which the engine ends its connection; after half of it, the engine
    /// sends a ping, which a live client answers.
    pub silent: Duration,
    /// The clients other than mail that the engine serves at the same time.
    /// The handshake of a client after them gets the status 503 with the
    /// reason. At most as many local connections wait for their handshake,
    /// and the engine closes a local connection after them at once.
    pub clients: usize,
    /// The network connections, remote and direct, that wait for their
    /// handshake at the same time, apart from the local ones, so that peers
    /// that prove nothing never keep out the local app and the hooks of the
    /// agents. The engine closes a network connection after them at once.
    pub peers: usize,
    /// The mail connections that the engine serves at the same time: the
    /// hooks and commands of agents, each of which keeps two while it runs,
    /// and the mail links of other engines. The handshake of a mail
    /// connection after them gets the status 503 with the reason.
    pub mail: usize,
    /// The requests of all clients that run at the same time, each on a
    /// blocking thread.
    pub workers: usize,
}

impl Default for Limits {
    /// The limits of the binary: 5 minutes, 10 seconds, 32 clients, 128
    /// mail connections (two for each agent of 64 sessions), and 8 workers.
    fn default() -> Limits {
        Limits {
            idle: Duration::from_secs(5 * 60),
            hello: Duration::from_secs(10),
            silent: SILENT,
            clients: 32,
            peers: 8,
            mail: 128,
            workers: 8,
        }
    }
}

/// The blocking threads that the engine keeps for its own work, such as the
/// workspace check of a mail registration or the device identity of a mail
/// link, so that the requests of the workers never take all of them.
const ENGINE_THREADS: usize = 8;

/// The lookups of the paths that terminals name that run at the same time,
/// for all clients: a hover asks for them, so they never take the place of
/// another request.
const LOOKUPS: usize = 2;

impl Limits {
    /// The runtime of an engine process: two threads for the connections,
    /// the blocking threads for the requests of the workers and for the
    /// [`LOOKUPS`], and [`ENGINE_THREADS`] more for the work of the engine.
    pub fn runtime(&self) -> std::io::Result<tokio::runtime::Runtime> {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .max_blocking_threads(self.workers + LOOKUPS + ENGINE_THREADS)
            .enable_all()
            .build()
    }
}

/// Serves the engine on the endpoint until a client sends `shutdown`, or
/// until no client is connected and no session runs for the idle time of the
/// `limits`. With `remote`, it also serves the remote clients on its
/// loopback listener ([`RemoteListener`]), and does not stop for the idle
/// time.
///
/// Returns after the last answer is sent, and removes the socket. Refuses an
/// endpoint whose folder is not safe, and an endpoint where another engine
/// listens.
pub async fn serve(
    endpoint: &Endpoint,
    engine: Arc<Engine>,
    limits: Limits,
    remote: Option<RemoteListener>,
) -> Result<(), String> {
    serve_with_direct(endpoint, engine, limits, remote, None).await
}

/// Serve a standalone engine with optional direct network access.
pub async fn serve_with_direct(
    endpoint: &Endpoint,
    engine: Arc<Engine>,
    limits: Limits,
    remote: Option<RemoteListener>,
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
    remote: Option<RemoteListener>,
    direct: Option<DirectListener>,
    settings: Option<std::path::PathBuf>,
) -> Result<(), String> {
    endpoint.prepare()?;
    // The lock stays held until this function returns, after the listener
    // removes the socket.
    let _lock = take_lock(endpoint).await?;
    run_host(endpoint, engine, limits, remote, direct, settings, false).await
}

/// A service holds the endpoint lock through local shutdown. Dropping the
/// host future closes the listeners and the pending pairing even during a
/// handover or a request to the access manager.
#[cfg(target_os = "linux")]
pub async fn serve_service(
    endpoint: &Endpoint,
    engine: Arc<Engine>,
    limits: Limits,
    settings: PathBuf,
) -> Result<(), String> {
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate()).map_err(|e| e.to_string())?;
    endpoint.prepare()?;
    let _lock = take_lock(endpoint).await?;
    let sessions = Arc::clone(engine.sessions());
    let deadline = tokio::select! {
        biased;
        _ = term.recv() => std::time::Instant::now() + vvorkflow_engine::session::KILL_TIME,
        result = run_host(endpoint, engine, limits, None, None, Some(settings), true) => return result,
    };
    // Connection workers can still occupy the entire blocking pool.
    let (done, ended) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("end-sessions".into())
        .spawn(move || {
            sessions.end_all_until(deadline);
            let _ = done.send(());
        })
        .map_err(|e| e.to_string())?;
    ended.await.map_err(|e| e.to_string())
}

/// The service launcher distinguishes an occupied endpoint from a crash.
#[cfg(target_os = "linux")]
pub fn endpoint_busy(message: &str) -> bool {
    message.starts_with(crate::endpoint::BUSY)
}

/// A standalone command, including a local forward, has no app settings.
/// Give only its usage reports a persistent folder. The Unix runtime
/// directory goes away at logout. Isolated endpoints must never fall back
/// to the user's data.
fn usage_folder(endpoint: &Endpoint, root: &Path, settings: Option<&Path>) -> Option<PathBuf> {
    if let Some(path) = settings {
        return path.parent().map(Path::to_path_buf);
    }
    if !endpoint.is_of_user() {
        return None;
    }
    #[cfg(unix)]
    let data = dirs::data_local_dir()?.join(PROFILE_DIR);
    #[cfg(windows)]
    let data = endpoint.folder().to_owned();
    let base = data.join("standalone");
    let key = access::profile_key(root, &base);
    Some(base.join(key))
}

/// A disk cache for terminal images, separate from the Unix socket volume.
/// The profile ACL protects the Windows folder. On Unix use the same owner
/// and mode checks as the private endpoint. Tests with a custom endpoint
/// keep all files under that endpoint.
fn image_cache(endpoint: &Endpoint, engine: &Engine) -> Result<(), String> {
    let folder = endpoint
        .check()
        .map_err(|e| e.to_string())?
        .join("terminal-images");
    #[cfg(unix)]
    let folder = if endpoint.is_of_user() {
        let base = dirs::cache_dir()
            .filter(|p| p.is_absolute())
            .ok_or("Cannot find the user cache directory.")?;
        std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
        base.join("vvorkflow-terminal-images")
    } else {
        folder
    };
    let private = Endpoint::in_folder(folder);
    private.prepare()?;
    engine
        .sessions()
        .set_image_cache(private.check().map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

async fn run_host(
    endpoint: &Endpoint,
    engine: Arc<Engine>,
    limits: Limits,
    remote: Option<RemoteListener>,
    mut direct: Option<DirectListener>,
    settings: Option<PathBuf>,
    keep_running: bool,
) -> Result<(), String> {
    // Each way out, also a drop of this future, leaves whole state files.
    let _states = WholeStates(Arc::clone(&engine));
    // The status file goes before the lock, when this function returns. A
    // status that a crashed engine left goes at once.
    let mut status = crate::local_engines::StatusFile::new(endpoint).map_err(|error| {
        format!(
            "The engine cannot use {}: {error}.",
            endpoint.folder().display()
        )
    })?;
    let listener = endpoint.bind().map_err(|error| {
        format!(
            "The engine cannot listen in {}: {error}.",
            endpoint.folder().display()
        )
    })?;
    // The login shell that started a shared daemon may never have seen
    // VVORKFLOW_CLI. Publish only a path, never a shell script or a key.
    let _cli_dir = match workspace_cli(endpoint) {
        Ok(Some(dir)) => {
            engine.sessions().set_cli_dir(dir.path());
            Some(dir)
        }
        Ok(None) => None,
        Err(error) => {
            eprintln!("Could not provide vv in workspace terminals: {error}");
            None
        }
    };
    let mut remote = remote.map(|remote| (remote.listener, remote.token));
    let mut manager = access::Manager::<mailbox::Mail>::start(
        remote.is_none().then_some(endpoint),
        engine.canonical_projects_root(),
        settings.as_deref(),
        &mut direct,
    )
    .await?;
    // An earlier engine served until this one took over, and may have
    // changed what this computer shares since this engine read it.
    refresh_sharing(&engine).await;
    if !manager.secondary() {
        let key = manager.profile.as_ref().map(|p| p.key.as_str());
        if manager.cold
            && let Err(error) = mailbox::clear_stale_credentials(endpoint, key)
        {
            eprintln!("Could not remove stale workspace mail credentials: {error}");
        }
        let ep = endpoint.clone();
        let profile = key.map(str::to_owned);
        let publication = tokio::task::spawn_blocking(move || {
            mailbox::discovery::publish(&ep, profile.as_deref())
        })
        .await
        .unwrap_or_else(|error| Err(std::io::Error::other(error)));
        match publication {
            Ok(profile) => engine.sessions().set_mail_profile(profile),
            Err(error) => eprintln!("Could not publish the mail profile: {error}"),
        }
    }
    // Only the engine of the user's endpoint that takes new connections names
    // the CLI for hooks. An isolated endpoint, an earlier release or a failed
    // handover leaves the file of the user as it is.
    if endpoint.is_of_user()
        && !manager.secondary()
        && let Err(error) = mail_cli_target().and_then(|target| {
            target.map_or(Ok(()), |(folder, program)| {
                publish_mail_cli(&folder, &program)
            })
        })
    {
        eprintln!("Could not publish the workspace mail CLI path: {error}");
    }
    let (access, mut commands) = tokio::sync::mpsc::channel(8);
    // The listeners go away when a client sends `shutdown`, so that no new
    // client reaches an engine that stops.
    let mut listener = Some(listener);
    let stop = Arc::new(Stop::default());
    // Each start and end of a shell wakes the engine, also without a client,
    // for its status and its idle stop.
    let sessions_changed = Arc::new(Notify::new());
    {
        let wake = sessions_changed.clone();
        engine
            .sessions()
            .on_ended(Arc::new(move || wake.notify_one()));
    }
    let ide = Arc::new(crate::ide::Ide::default());
    {
        let ide = Arc::clone(&ide);
        let wake = sessions_changed.clone();
        engine.sessions().on_created(Arc::new(move |info| {
            ide.send(crate::ide::IdeEvent::session_created(
                vvorkflow_engine::session_info(info),
            ));
            wake.notify_one();
        }));
    }
    // A contraction of what the engine shares ends each remote connection.
    let contracted = Arc::new(watch::channel(0_u64).0);
    {
        let contracted = Arc::clone(&contracted);
        engine.on_sharing_contracted(move || contracted.send_modify(|count| *count += 1));
    }
    // A check that finds a shared entry that changed makes the policy again
    // at once, on a blocking thread: the check may hold the lock of it.
    {
        let weak = Arc::downgrade(&engine);
        let runtime = tokio::runtime::Handle::current();
        engine.on_sharing_stale(move || {
            if let Some(engine) = weak.upgrade() {
                runtime.spawn_blocking(move || engine.refresh_sharing());
            }
        });
    }
    // A hide on the primary engine reaches the connections that this
    // engine keeps after a handover.
    let _hidden = crate::hidden::watch(&engine);
    // Managed engines keep private agent files beside `listener.json`.
    let beside = |name: &str| settings.as_ref().map(|path| path.with_file_name(name));
    let owner_commands = Arc::new(crate::agent_tools::owner_commands::OwnerCommands::load(
        beside(crate::agent_tools::owner_commands::FILE),
    ));
    let usage = {
        let endpoint = endpoint.clone();
        let root = engine.canonical_projects_root().clone();
        let settings = settings.clone();
        let profile = manager.profile.clone();
        let engine = Arc::clone(&engine);
        tokio::task::spawn_blocking(move || {
            if let Err(error) = image_cache(&endpoint, &engine) {
                eprintln!("Cannot prepare the terminal image cache. {error}");
            }
            usage_folder(&endpoint, root.as_path(), settings.as_deref())
                .map(|folder| crate::agent_tools::usage::Usage::load(&folder, profile))
                .unwrap_or_default()
        })
        .await
        .unwrap_or_default()
    };
    let shared = Arc::new(connection::Shared {
        retired: watch::channel(false).0,
        endpoint: endpoint.clone(),
        profile: manager.profile.clone(),
        display: Arc::default(),
        access,
        greeted: Default::default(),
        usage: Arc::new(usage),
        launch: Arc::new(crate::agent_tools::launch::LaunchPolicy::load(beside(
            crate::agent_tools::launch::FILE,
        ))),
        catalog: Arc::new(crate::agent_tools::catalog::Catalog::load(
            beside(crate::agent_tools::catalog::FILE),
            Some(Box::new(crate::agent_tools::discovery::Discovery::new(
                Arc::clone(&owner_commands),
            ))),
        )),
        ide,
        commands: owner_commands,
        mail: Arc::new(
            mailbox::Mail::new(direct.as_ref().map(|d| d.device.clone()))
                .with_profile(manager.profile.clone())
                .with_history(endpoint),
        ),
        engine,
        contracted,
        remotes: Arc::default(),
        workers: Arc::new(Semaphore::new(limits.workers)),
        lookups: Arc::new(Semaphore::new(LOOKUPS)),
        places: connection::Places::new(&limits),
        silent: limits.silent,
        stop: Arc::clone(&stop),
    });
    if let Some(snapshot) = manager.snapshot.take() {
        shared.mail.adopt(&shared, snapshot).await;
    }
    manager.sync(&direct, &shared.mail);
    let (clients, mut count) = watch::channel(0_usize);
    let clients = Clients {
        count: Arc::new(clients),
        local: Arc::new(Semaphore::new(limits.clients)),
        network: Arc::new(Semaphore::new(limits.peers)),
        hello: limits.hello,
    };
    let mut starting_session = false;
    let mut retire_at = None;
    // Keep the same local deadline across unrelated work on the listener.
    let presence = shared.mail.expire_presence();
    tokio::pin!(presence);
    loop {
        status.update(crate::EngineStatus {
            version: crate::ENGINE_VERSION.to_owned(),
            primary: !manager.secondary(),
            sessions: shared.engine.sessions().count(),
        });
        let alone = *count.borrow_and_update() == 0;
        let draining = manager.secondary() && !manager.pending();
        // A release can still roll back until the new owner confirms.
        if draining && !*shared.retired.borrow() {
            *locks::lock(&shared.display) = Default::default();
            shared.retired.send_replace(true);
            // The newer engine keeps the workspaces now.
            let engine = Arc::clone(&shared.engine);
            tokio::task::spawn_blocking(move || engine.compact_states());
        }
        let idle = (draining || (alone && !keep_running))
            && remote.is_none()
            && direct.is_none()
            && !manager.pending()
            && listener.is_some()
            && shared.engine.sessions().count() == 0;
        let can_stop_now = !draining
            && shared.greeted.load(std::sync::atomic::Ordering::Acquire)
            && !starting_session;
        // A workbench can disappear before the last session. Leave time
        // for the exit event, then retire even without a router watching.
        let delay = if idle && draining {
            let at = retire_at
                .get_or_insert_with(|| tokio::time::Instant::now() + Duration::from_secs(1));
            at.saturating_duration_since(tokio::time::Instant::now())
        } else {
            retire_at = None;
            limits.idle
        };
        tokio::select! {
            () = manager.retry_due(), if listener.is_some() => {
                let work = manager.restore(&mut direct);
                accepting(work, &mut listener, &remote, &clients, &shared).await;
                refresh_sharing(&shared.engine).await;
                manager.sync(&direct, &shared.mail);
            }
            Some(cmd) = commands.recv(), if listener.is_some() => {
                let work = manager.apply(cmd, &mut direct, &shared.mail);
                accepting(work, &mut listener, &remote, &clients, &shared).await;
            }
            ()=DirectListener::trust_changed(&direct), if listener.is_some()=>manager.sync(&direct,&shared.mail),
            accepted = accept_any(&mut listener, &remote) => welcome(accepted, &clients, &shared).await,
            // The manager replaces the direct listener, so its connections
            // wait for the work of the manager.
            accepted = DirectListener::accept(&direct) => match accepted {
                Ok(incoming) => {
                    if let Some(client) = clients.join(Network::Peer) {
                        tokio::spawn(incoming.serve(Arc::clone(&shared), client));
                    }
                }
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
            () = sessions_changed.notified() => starting_session = false,
            () = &mut presence => presence.set(shared.mail.expire_presence()),
            () = idle_delay(settings.as_deref(), can_stop_now, delay), if idle => {
                // Reserve the gate against a session starting on a worker
                // after its client disconnected.
                if shared.engine.sessions().close_if_idle().is_ok() {
                    return Ok(());
                }
                // Wait for the end event. Keep the normal timeout as a
                // fallback if the shell fails to start without an event.
                starting_session = true;
                retire_at = None;
            }
        }
    }
}

/// Writes the whole state of each workspace when the host stops, so that an
/// engine that reads only the state files, as an earlier version does after
/// a downgrade, reads the last state (`docs/architecture/workspaces.md`,
/// "Workspace backups").
struct WholeStates(Arc<Engine>);

impl Drop for WholeStates {
    fn drop(&mut self) {
        self.0.compact_states();
    }
}

/// Makes the sharing policy of the engine again from the files of the
/// state, on a blocking thread.
async fn refresh_sharing(engine: &Arc<Engine>) {
    let engine = Arc::clone(engine);
    let _ = tokio::task::spawn_blocking(move || engine.refresh_sharing()).await;
}

/// Takes the lock of the endpoint, as [`Endpoint::lock`] does. A reader
/// that probes the lock ([`Endpoint::is_running`]) holds it for a moment, so
/// a busy lock gets a few short waits before the engine gives up.
/// The lock unlocks when the host stops, also while a child between fork
/// and exec still has a copy of its descriptor ([`HeldLock`]).
async fn take_lock(endpoint: &Endpoint) -> Result<HeldLock, String> {
    for _ in 0..4 {
        if let Some(lock) = endpoint.try_take()? {
            return Ok(HeldLock::new(lock));
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    endpoint.lock().map(HeldLock::new)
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

/// A new local or remote connection.
enum Accepted {
    Local(ServerStream),
    Remote(TcpStream, Token),
}

/// The next local or remote connection, or none while the engine listens
/// for neither.
async fn accept_any(
    listener: &mut Option<Listener>,
    remote: &Option<(TcpListener, Token)>,
) -> std::io::Result<Accepted> {
    tokio::select! {
        accepted = accept(listener) => accepted.map(Accepted::Local),
        accepted = accept_remote(remote) => {
            accepted.map(|(stream, token)| Accepted::Remote(stream, token))
        }
    }
}

/// Serves a new local or remote connection that has a place.
async fn welcome(
    accepted: std::io::Result<Accepted>,
    clients: &Clients,
    shared: &Arc<connection::Shared>,
) {
    let Ok(accepted) = accepted else {
        // A failed accept, for example when the client left at once, does
        // not stop the engine; a short wait keeps an error that repeats from
        // taking a whole core.
        return tokio::time::sleep(Duration::from_millis(100)).await;
    };
    let network = match accepted {
        Accepted::Local(_) => Network::Local,
        Accepted::Remote(..) => Network::Peer,
    };
    // With no place, the stream closes when it drops.
    let Some(client) = clients.join(network) else {
        return;
    };
    let shared = Arc::clone(shared);
    match accepted {
        Accepted::Local(stream) => {
            tokio::spawn(connection::serve(stream, shared, client, Origin::Local));
        }
        Accepted::Remote(stream, token) => {
            // A terminal sends each key in a small frame.
            let _ = stream.set_nodelay(true);
            let origin = Origin::Remote(token);
            tokio::spawn(connection::serve(stream, shared, client, origin));
        }
    }
}

/// Does the work of the manager of the listener while the local and remote
/// listeners take new connections, so that no client waits for the manager,
/// also while it waits for an engine of an earlier release.
async fn accepting<T>(
    work: impl Future<Output = T>,
    listener: &mut Option<Listener>,
    remote: &Option<(TcpListener, Token)>,
    clients: &Clients,
    shared: &Arc<connection::Shared>,
) -> T {
    let mut work = std::pin::pin!(work);
    loop {
        tokio::select! {
            biased;
            output = &mut work => return output,
            accepted = accept_any(listener, remote) => welcome(accepted, clients, shared).await,
        }
    }
}

/// The connections of the engine, which it counts from their accept until
/// they leave. The local connections and the network connections each have
/// their places for the handshake ([`Limits::clients`], [`Limits::peers`]),
/// and the engine closes a connection after them at once. After its
/// handshake, which proves the identity of a network peer, a connection has
/// a place in the pool of its path ([`connection::Places`]).
struct Clients {
    count: Arc<watch::Sender<usize>>,
    local: Arc<Semaphore>,
    network: Arc<Semaphore>,
    hello: Duration,
}

/// Where a new connection comes from.
#[derive(Clone, Copy)]
enum Network {
    /// The local endpoint: the app, the vv CLI and the hooks of the agents.
    Local,
    /// The remote or the direct listener.
    Peer,
}

impl Clients {
    /// A new connection, with its deadline for `hello` from now, or none when
    /// the places for the handshakes of its kind are taken.
    fn join(&self, network: Network) -> Option<Client> {
        let places = match network {
            Network::Local => &self.local,
            Network::Peer => &self.network,
        };
        let handshake = Arc::clone(places).try_acquire_owned().ok()?;
        self.count.send_modify(|count| *count += 1);
        Some(Client {
            count: Arc::clone(&self.count),
            handshake: Some(handshake),
            deadline: tokio::time::Instant::now() + self.hello,
        })
    }
}

/// One connection, which the engine counts until it leaves. Until its
/// handshake ends, it also takes a place for handshakes.
pub(crate) struct Client {
    count: Arc<watch::Sender<usize>>,
    handshake: Option<OwnedSemaphorePermit>,
    /// The end of the time for `hello`, from the accept: the TLS handshake of
    /// a direct peer, the WebSocket handshake and `hello` all fit in it
    /// (`docs/architecture/engine.md`, "Engine process", rule 7).
    pub(crate) deadline: tokio::time::Instant,
}

impl Client {
    /// Frees the place for handshakes after the handshake.
    pub(crate) fn shook_hands(&mut self) {
        self.handshake = None;
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        self.count.send_modify(|count| *count -= 1);
    }
}

// Only the standalone server provides the CLI. Embedded engines do not
// replace it with their own binary.
fn mail_cli_target() -> std::io::Result<Option<(PathBuf, String)>> {
    let exe = std::env::current_exe()?;
    if exe.file_stem().and_then(|s| s.to_str()) != Some("vvorkflow-server")
        || PROFILE_DIR != "vvorkflow"
    {
        return Ok(None);
    }
    let Some(program) = exe.to_str().filter(|path| !path.contains(['\n', '\r'])) else {
        return Ok(None);
    };
    Ok(mail_cli_folder().map(|folder| (folder, program.to_owned())))
}

/// The folder of `mail-cli` as the shell commands of the hooks name it:
/// `${XDG_RUNTIME_DIR:-$HOME/.local/share}/vvorkflow` on macOS and Linux, and
/// `%LOCALAPPDATA%\vvorkflow`, the endpoint folder of the user, on Windows.
fn mail_cli_folder() -> Option<PathBuf> {
    #[cfg(unix)]
    let base = match std::env::var_os("XDG_RUNTIME_DIR").filter(|dir| !dir.is_empty()) {
        Some(dir) => PathBuf::from(dir),
        None => std::env::home_dir()?.join(".local/share"),
    };
    #[cfg(windows)]
    let base = PathBuf::from(std::env::var_os("LOCALAPPDATA")?);
    Some(base.join(PROFILE_DIR)).filter(|folder| folder.is_absolute())
}

/// Writes the path of `program` to the file `mail-cli` in `folder`, in place
/// of the last one. The path is not secret, but a hook runs the program that
/// it names, so no other user can change the folder. On Windows the folder
/// is in the profile of the user.
fn publish_mail_cli(folder: &Path, program: &str) -> std::io::Result<()> {
    #[cfg(unix)]
    let folder = &crate::endpoint::owned_folder(folder)?;
    crate::atomic_file::write(&folder.join("mail-cli"), format!("{program}\n").as_bytes())
}

// Keep the engine's exact version on the shell PATH, without exposing the
// other executables next to it or modifying any system or login profile.
fn workspace_cli(endpoint: &Endpoint) -> std::io::Result<Option<tempfile::TempDir>> {
    let exe = std::env::current_exe()?;
    if exe.file_stem().and_then(|s| s.to_str()) != Some("vvorkflow-server") {
        return Ok(None);
    }
    let dir = tempfile::Builder::new()
        .prefix("cli-")
        .tempdir_in(endpoint.check()?)?;
    #[cfg(unix)]
    std::os::unix::fs::symlink(&exe, dir.path().join("vv"))?;
    #[cfg(windows)]
    {
        let target = dir.path().join("vv.exe");
        // A hard link needs no symlink privilege. A portable installation
        // may be on a different volume from the local runtime directory.
        if std::fs::hard_link(&exe, &target).is_err() {
            std::fs::copy(exe, target)?;
        }
    }
    Ok(Some(dir))
}

#[cfg(all(test, unix))]
mod tests {
    use super::{Endpoint, publish_mail_cli, take_lock};
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    #[tokio::test]
    async fn an_inherited_descriptor_does_not_keep_the_endpoint_locked() {
        let base = tempfile::tempdir().unwrap();
        let endpoint = Endpoint::in_folder(base.path().canonicalize().unwrap().join("run"));
        endpoint.prepare().unwrap();
        let lock = take_lock(&endpoint).await.unwrap();
        let inherited = lock.file().try_clone().unwrap();
        assert!(endpoint.is_running().unwrap());
        drop(lock);
        assert!(!endpoint.is_running().unwrap());
        let _next = endpoint.lock().unwrap();
        drop(inherited);
    }

    fn mode(path: &Path) -> u32 {
        std::fs::symlink_metadata(path)
            .unwrap()
            .permissions()
            .mode()
            & 0o777
    }

    fn set_mode(path: &Path, mode: u32) {
        std::fs::create_dir(path).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    fn published(folder: &Path) -> Option<String> {
        std::fs::read_to_string(folder.join("mail-cli")).ok()
    }

    // The path is not secret. Who can replace the file is what matters.
    #[test]
    fn only_this_user_can_replace_the_published_mail_cli_path() {
        let base = tempfile::tempdir().unwrap();
        let base = base.path().canonicalize().unwrap();
        let new = base.join("data/vvorkflow");
        publish_mail_cli(&new, "/opt/vv").unwrap();
        assert_eq!(published(&new).as_deref(), Some("/opt/vv\n"));
        assert_eq!(mode(&new), 0o700);

        // An earlier release made the folder that other users can read.
        let readable = base.join("readable");
        set_mode(&readable, 0o755);
        publish_mail_cli(&readable, "/opt/vv").unwrap();
        assert_eq!(published(&readable).as_deref(), Some("/opt/vv\n"));
        assert_eq!(mode(&readable), 0o755);

        let writable = base.join("writable");
        set_mode(&writable, 0o775);
        assert!(publish_mail_cli(&writable, "/opt/vv").is_err());
        assert_eq!(published(&writable), None);

        // A link is refused, even to a private folder of this user.
        let target = base.join("target");
        set_mode(&target, 0o700);
        std::os::unix::fs::symlink(&target, base.join("link")).unwrap();
        assert!(publish_mail_cli(&base.join("link"), "/opt/vv").is_err());
        assert_eq!(published(&target), None);
    }
}
