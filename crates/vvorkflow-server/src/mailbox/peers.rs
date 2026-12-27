//! Direct, bidirectional mail between the owner's registered engines.
//! Never advertise a route received from another engine.
mod presence;
mod recovery;
mod wire;
use super::*;
use crate::DirectAddress;
use crate::{Endpoint, Token};
pub(super) use presence::Presence;
use presence::Routes;
use tokio::sync::{mpsc, oneshot};

pub(crate) const PATH: &str = "/mailbox/peers/v1";
const DEADLINE: Duration = Duration::from_secs(10);
/// The time with no frame of the other engine after which a link ends, as
/// a network client does ([`crate::Limits::silent`]). After half of it, the
/// link sends a ping, which a live engine answers.
const SILENT: Duration = crate::host::SILENT;
const MAX_REPLACED: usize = 16;
type Reply = Result<Value, &'static str>;

#[derive(Debug, Clone)]
pub enum Credential {
    Loopback(Token),
    Direct(String),
}

// Keep the existing on-wire representation for local forwards.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
enum MailKey {
    Loopback([u8; 32]),
    Direct(String),
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Destination {
    address: DirectAddress,
    key: MailKey,
}

/// Give the local daemon only mail keys. The native app owns the keychain.
pub async fn configure_mail(
    endpoint: &Endpoint,
    engines: Vec<(String, Token)>,
) -> Result<(), String> {
    configure_connections(
        endpoint,
        engines
            .into_iter()
            .map(|(a, t)| (a, Credential::Loopback(t)))
            .collect(),
    )
    .await
}

pub async fn configure_connections(
    endpoint: &Endpoint,
    engines: Vec<(String, Credential)>,
) -> Result<(), String> {
    let mut targets = Vec::new();
    for (address, credential) in engines {
        let (address, key) = match credential {
            Credential::Loopback(token) => (
                DirectAddress::try_from(crate::loopback_endpoint(&address)?)?,
                MailKey::Loopback(token.mail_key()),
            ),
            Credential::Direct(cert) => {
                crate::validate_certificate(&cert)?;
                (
                    crate::direct_address(
                        address.strip_prefix("wss://").ok_or("Expected wss://")?,
                    )?,
                    MailKey::Direct(cert),
                )
            }
        };
        targets.push(Destination { address, key });
    }
    timeout(Duration::from_secs(2), async {
        let mut socket = cli::request(endpoint, Request::Configure(targets)).await?;
        cli::read(&mut socket).await.map(|_| ())
    })
    .await
    .map_err(|_| "The engine did not accept mail configuration.")?
}

#[derive(Serialize, Deserialize)]
struct Run {
    // Older peers use the run itself as the public address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    address: Option<Uuid>,
    #[serde(default, skip_serializing_if = "rooms::Rooms::is_empty")]
    rooms: rooms::Rooms,
    agent: Agent,
    workspace: String,
}

#[derive(Serialize, Deserialize)]
enum Packet {
    Hello {
        engine: Uuid,
        platform: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        machine: Option<String>,
        // The engine reads Acknowledged. Earlier engines leave it out.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        acks: bool,
        // The engine takes WebSocket pings on this link, and sends them.
        // Earlier engines leave it out, and end a link that gets a ping.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        pings: bool,
    },
    RosterPart(HashMap<Uuid, Run>),
    Roster(HashMap<Uuid, Run>),
    Deliver {
        to: Uuid,
        letter: Letter,
        // The room send of the letter. Earlier engines leave it out.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        group: Option<Uuid>,
    },
    Receipt {
        id: Uuid,
        result: Delivery,
    },
    Confirm {
        to: Uuid,
        from: Uuid,
        id: Uuid,
    },
    /// The recipient `from` acknowledged the letter `id` of the run `to`.
    Acknowledged {
        to: Uuid,
        from: Uuid,
        id: Uuid,
    },
}

#[derive(Serialize, Deserialize)]
enum Delivery {
    Accepted,
    Duplicate,
    Full,
    Gone,
}

enum Queued {
    Deliver(Box<Outgoing>),
    Acknowledged { to: Uuid, from: Uuid, id: Uuid },
}

struct Outgoing {
    recipient: MailRun,
    to: Uuid,
    key: String,
    letter: Letter,
    reply: oneshot::Sender<Reply>,
    expires: Instant,
}

struct Route {
    address: Option<DirectAddress>,
    // Also identify a dialed loopback destination, without making it a direct route.
    destination: Option<DirectAddress>,
    // This route has a complete roster from the current engine instance.
    // It may have inherited that roster when the previous link closed.
    ready: bool,
    engine: Uuid,
    platform: String,
    machine: Option<String>,
    runs: HashMap<Uuid, Run>,
    tx: mpsc::Sender<Queued>,
    owner: Option<Uuid>,
    acks: bool,
    // The instances that this route and its predecessors at the same
    // address replaced, newest last.
    replaced: VecDeque<Uuid>,
}

impl Route {
    fn describe(&self, id: Uuid, run: &Run) -> MailRun {
        MailRun {
            id: run.address.unwrap_or(id).to_string(),
            agent: run.agent,
            workspace: None,
            remote: Some(vvorkflow_protocol::MailPeer {
                engine: self.engine.to_string(),
                machine: self.machine.clone(),
                platform: self.platform.clone(),
                workspace: run.workspace.clone(),
            }),
            // The terminal and the launch of a run stay on its engine.
            launched_by: None,
            terminal: None,
            launch: None,
        }
    }
}

struct Worker {
    ready: watch::Receiver<bool>,
    id: Uuid,
    key: MailKey,
    // Dropping this sender cancels an in-progress dial or connection.
    _stop: oneshot::Sender<()>,
}

// The daemon owns peer links. A second desktop window or a stale local
// Configure request must not re-enable a revoked connection.
#[derive(Default)]
struct Sources {
    manual: Vec<Destination>,
    disabled: bool,
    paired: Vec<crate::access::Peer>,
}
impl Sources {
    fn targets(&self) -> Vec<Destination> {
        if self.disabled {
            return Vec::new();
        }
        let mut targets = self
            .paired
            .iter()
            .filter(|peer| peer.permissions.mail())
            .map(|peer| Destination {
                address: peer.address.clone(),
                key: MailKey::Direct(peer.certificate.clone()),
            })
            .collect::<Vec<_>>();
        targets.extend(
            self.manual
                .iter()
                .filter(|d| {
                    !self.paired.iter().any(|p| {
                        p.address == d.address
                            || matches!(&d.key,MailKey::Direct(cert) if cert==&p.certificate)
                    })
                })
                .cloned(),
        );
        targets
    }
}

pub(super) struct Peers {
    sources: Mutex<Sources>,
    instance: Uuid,
    pub(super) machine: Option<String>,
    workers: Mutex<HashMap<DirectAddress, Worker>>,
    routes: Mutex<Routes>,
    roster: watch::Sender<()>,
    dial: watch::Sender<()>,
}

// Only share a short display name, without the DNS suffix. Routing uses the engine UUID.
fn machine_name(host: &str) -> Option<String> {
    let name = host.split('.').next()?.trim();
    (!name.is_empty()
        && name.len() <= 255
        && !name.contains(['/', '\\'])
        && !name.contains(char::is_control))
    .then(|| name.to_owned())
}

impl Default for Peers {
    fn default() -> Self {
        Self {
            sources: Mutex::default(),
            instance: Uuid::new_v4(),
            machine: hostname::get()
                .ok()
                .and_then(|name| machine_name(name.to_str()?)),
            workers: Mutex::default(),
            routes: Mutex::default(),
            roster: watch::channel(()).0,
            dial: watch::channel(()).0,
        }
    }
}

impl Peers {
    fn routes(&self) -> std::sync::MutexGuard<'_, Routes> {
        self.routes.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub(super) fn changed(&self) {
        self.roster.send_replace(());
        self.listening();
    }

    pub(super) fn listening(&self) {
        self.dial.send_replace(());
    }

    // An explicit list after a tunnel opens should see the first roster.
    // An unreachable machine must not block local discovery indefinitely.
    pub(super) async fn discover(&self) {
        let live = self
            .routes()
            .live
            .values()
            .filter(|r| r.ready)
            .filter_map(|r| r.address.clone())
            .collect::<std::collections::HashSet<_>>();
        let mut attempts: Vec<_> = self
            .workers
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .iter()
            .filter(|(address, _)| !live.contains(*address))
            .map(|(_, w)| w.ready.clone())
            .collect();
        attempts.retain_mut(|ready| !*ready.borrow_and_update());
        if attempts.is_empty() {
            return;
        }
        self.listening();
        let _ = timeout(Duration::from_secs(1), async {
            for mut attempt in attempts {
                let _ = attempt.changed().await;
            }
        })
        .await;
    }

    pub(super) fn each_membership(&self, mut visit: impl FnMut(Uuid, Uuid, &rooms::Rooms)) {
        for route in self.routes().live.values() {
            for (&id, run) in &route.runs {
                visit(id, run.address.unwrap_or(id), &run.rooms);
            }
        }
    }

    pub(super) fn describe(&self, run: Uuid) -> Option<MailRun> {
        let routes = self.routes();
        routes
            .live
            .values()
            .find_map(|route| Some(route.describe(run, route.runs.get(&run)?)))
    }

    /// Sends an acknowledgment to the engine of a remote sender, if that
    /// engine reads it. Whether the sender is remote.
    pub(super) fn acknowledge(&self, to: Uuid, from: Uuid, id: Uuid) -> bool {
        let routes = self.routes();
        let Some(route) = routes
            .live
            .values()
            .find(|route| route.runs.contains_key(&to))
        else {
            return false;
        };
        if route.acks {
            // A full queue loses only this record of the acknowledgment.
            let _ = route.tx.try_send(Queued::Acknowledged { to, from, id });
        }
        true
    }

    pub(super) fn visible_runs(&self) -> Vec<MailRun> {
        let mut peers = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for route in self.routes().live.values() {
            for (id, run) in &route.runs {
                if seen.insert(*id) {
                    peers.push(route.describe(*id, run));
                }
            }
        }
        peers
    }

    pub(super) fn list(&self, peers: &mut Vec<Value>) {
        for run in self.visible_runs() {
            if let Some(peer) = run.remote {
                peers.push(json!({"id":run.id,"agent":run.agent,"engine":peer.engine,
                        "machine":peer.machine,"platform":peer.platform,"workspace":peer.workspace}));
            }
        }
    }

    pub(super) fn forward(
        &self,
        to: Uuid,
        key: &str,
        letter: Letter,
        previous: Option<Uuid>,
    ) -> Result<(Uuid, oneshot::Receiver<Reply>), &'static str> {
        let routes = self.routes();
        if previous.is_some_and(|link| routes.live.contains_key(&link)) {
            return Err("Delivery pending. Retry with the same key.");
        }
        let (&link, route) = routes
            .live
            .iter()
            .find(|(_, r)| {
                r.runs.get(&to).is_some_and(|run| {
                    letter
                        .room
                        .as_ref()
                        .is_none_or(|name| run.rooms.contains_key(name))
                })
            })
            .ok_or("No such peer at this destination.")?;
        let (reply, response) = oneshot::channel();
        route
            .tx
            .try_send(Queued::Deliver(Box::new(Outgoing {
                recipient: route.describe(to, &route.runs[&to]),
                to,
                key: key.into(),
                letter,
                reply,
                expires: Instant::now() + DEADLINE,
            })))
            .map_err(|_| "Peer engine unavailable or busy.")?;
        Ok((link, response))
    }
}

impl Mail {
    // An empty roster is still a live link, whichever end dialed it.
    pub(crate) async fn connection_status(&self, discover: bool) -> crate::access::MailStatus {
        if discover && !self.members().is_empty() {
            self.peers.discover().await;
        }
        let active = !self.members().is_empty();
        let workers = self.peers.workers.lock().unwrap_or_else(|p| p.into_inner());
        let mut connected = workers
            .iter()
            .filter(|(_, worker)| *worker.ready.borrow())
            .map(|(address, worker)| match worker.key {
                MailKey::Direct(_) => format!("wss://{address}"),
                MailKey::Loopback(_) => address.to_string(),
            })
            .collect::<std::collections::BTreeSet<_>>();
        for route in self.peers.routes().live.values().filter(|r| r.ready) {
            if let Some(address) = &route.address {
                connected.insert(format!("wss://{address}"));
            }
        }
        crate::access::MailStatus {
            active,
            connected: connected.into_iter().collect(),
        }
    }

    pub(crate) fn set_peers(self: &Arc<Self>, enabled: bool, peers: Vec<crate::access::Peer>) {
        let mut sources = self.peers.sources.lock().unwrap();
        sources.disabled = !enabled;
        if !enabled {
            sources.manual.clear();
        }
        sources.paired = peers;
        self.reconcile(sources.targets());
    }

    pub(crate) fn configure(self: &Arc<Self>, targets: Vec<Destination>) {
        let mut sources = self.peers.sources.lock().unwrap();
        if !sources.disabled {
            sources.manual = targets;
        }
        self.reconcile(sources.targets());
    }

    fn reconcile(self: &Arc<Self>, targets: Vec<Destination>) {
        let mut workers = self.peers.workers.lock().unwrap_or_else(|p| p.into_inner());
        workers.retain(|address, w| {
            targets
                .iter()
                .any(|d| d.address == *address && d.key == w.key)
        });
        {
            let mut routes = self.peers.routes();
            let before = routes.live.len();
            routes.retain(|r| {
                r.owner
                    .is_none_or(|id| workers.values().any(|w| w.id == id))
                    && r.address.as_ref().is_none_or(|a| workers.contains_key(a))
            });
            if routes.live.len() != before {
                drop(routes);
                self.refresh_subscriptions(&mut self.members(), None);
                self.activity.changed();
            }
        }
        for dest in targets.into_iter().filter(|d| {
            d.address.port() != 0
                && (matches!(d.key, MailKey::Direct(_))
                    || d.address.socket().is_some_and(|a| a.ip().is_loopback()))
        }) {
            workers.entry(dest.address.clone()).or_insert_with(|| {
                let (stop, closed) = oneshot::channel();
                let (notify, ready) = watch::channel(false);
                let id = Uuid::new_v4();
                let mail = Arc::clone(self);
                let key = dest.key.clone();
                tokio::spawn(async move {
                    tokio::select! {
                        biased;
                        _ = closed => (),
                        _ = mail.dial(dest, id, notify) => (),
                    }
                });
                Worker {
                    ready,
                    id,
                    key,
                    _stop: stop,
                }
            });
        }
        self.peers.dial.send_replace(());
    }

    async fn dial(&self, dest: Destination, owner: Uuid, ready: watch::Sender<bool>) {
        let mut wake = self.peers.dial.subscribe();
        let mut delay = recovery::FIRST;
        loop {
            wake.borrow_and_update();
            let connected = self
                .peers
                .routes()
                .live
                .values()
                .any(|r| r.address.as_ref() == Some(&dest.address));
            if !connected && !self.frozen() && !self.members().is_empty() {
                let open = async {
                    let (socket, key) = wire::connect(&dest, self.device.clone()).await?;
                    Link::open(
                        self,
                        socket,
                        &key,
                        Some(owner),
                        matches!(dest.key, MailKey::Direct(_)).then(|| dest.address.clone()),
                    )
                    .await
                };
                if let Ok(Ok((link, channel))) = timeout(DEADLINE, open).await {
                    // Changes during a live connection are already on its
                    // roster stream. Only wait for the next discovery event.
                    let exchange = link.exchange(channel, Some(&ready));
                    tokio::pin!(exchange);
                    loop {
                        tokio::select! {
                            _ = &mut exchange => break,
                            _ = wake.changed() => {
                                if self.members().is_empty() { break; }
                            }
                        }
                    }
                }
            }
            if ready.send_replace(false) {
                delay = recovery::FIRST;
            }
            // No timer on a live route, including a connection initiated
            // by the other engine. Only failed connections need backoff.
            let retry = !self.frozen()
                && !self.members().is_empty()
                && !self
                    .peers
                    .routes()
                    .live
                    .values()
                    .any(|r| r.address.as_ref() == Some(&dest.address));
            tokio::select! {
                result = wake.changed() => {
                    if result.is_err() {break;}
                    delay = recovery::FIRST;
                }
                _ = tokio::time::sleep(self.peers.redial_wait(&dest.address, delay)), if retry => {
                    delay = (delay*2).min(recovery::MAX);
                }
            }
        }
    }

    fn roster(&self) -> HashMap<Uuid, Run> {
        self.members()
            .iter()
            .map(|(&id, member)| {
                let workspace = activity::label(&member.workspace);
                (
                    id,
                    Run {
                        address: Some(member.address),
                        agent: member.agent,
                        rooms: member.rooms.clone(),
                        workspace,
                    },
                )
            })
            .collect()
    }
}

/// Serves a link that another engine opened. The link proves that it has
/// the mail key by `deadline`, the end of the handshake time of its
/// connection, and only then takes its place from `admit`, which gives none
/// when the mail connections are full.
pub(crate) async fn accept<S: AsyncRead + AsyncWrite + Unpin, P>(
    ws: WebSocketStream<S>,
    mail: &Mail,
    key: [u8; 32],
    address: Option<DirectAddress>,
    deadline: Instant,
    admit: impl FnOnce() -> Option<P>,
) {
    let Ok(Ok((channel, hello))) = timeout_at(deadline, Link::prove(mail, ws, &key, false)).await
    else {
        return;
    };
    let Some(_place) = admit() else {
        return;
    };
    if let Ok((link, channel)) = Link::register(mail, channel, hello, None, address) {
        let _ = link.exchange(channel, None).await;
    }
}

fn append_roster(runs: &mut HashMap<Uuid, Run>, batch: HashMap<Uuid, Run>) -> Result<(), ()> {
    if runs.len() + batch.len() > 256 {
        return Err(());
    }
    for (id, run) in batch {
        if run.workspace.len() > 512 || !rooms::valid(&run.rooms) || runs.insert(id, run).is_some()
        {
            return Err(());
        }
    }
    Ok(())
}

struct Link<'a> {
    mail: &'a Mail,
    id: Uuid,
    outgoing: mpsc::Receiver<Queued>,
}

impl Drop for Link<'_> {
    fn drop(&mut self) {
        let removed = self.mail.peers.routes().remove(self.id);
        if let Some(route) = removed {
            // A saved destination may have been using the inbound half
            // of a simultaneous dial. Its worker has no socket to wake it.
            if route.owner.is_none() && route.address.is_some() && route.ready {
                self.mail.peers.listening();
            }
            self.mail
                .refresh_subscriptions(&mut self.mail.members(), None);
            self.mail.activity.changed();
        }
    }
}

/// The `hello` of the other engine of a link.
struct Greeting {
    engine: Uuid,
    platform: String,
    machine: Option<String>,
    acks: bool,
    pings: bool,
}

impl<'a> Link<'a> {
    async fn open<S: AsyncRead + AsyncWrite + Unpin>(
        mail: &'a Mail,
        ws: WebSocketStream<S>,
        key: &[u8; 32],
        owner: Option<Uuid>,
        address: Option<DirectAddress>,
    ) -> Result<(Self, wire::Channel<S>), ()> {
        let (channel, hello) = Self::prove(mail, ws, key, owner.is_some()).await?;
        Self::register(mail, channel, hello, owner, address)
    }

    /// The handshake of a link: both engines prove that they have the mail
    /// key, and say `hello`.
    async fn prove<S: AsyncRead + AsyncWrite + Unpin>(
        mail: &Mail,
        ws: WebSocketStream<S>,
        key: &[u8; 32],
        outbound: bool,
    ) -> Result<(wire::Channel<S>, Greeting), ()> {
        let mut channel = wire::Channel::open(ws, key, outbound).await?;
        channel
            .send(&Packet::Hello {
                engine: mail.peers.instance,
                machine: mail.peers.machine.clone(),
                platform: std::env::consts::OS.into(),
                acks: true,
                pings: true,
            })
            .await?;
        let Packet::Hello {
            engine,
            platform,
            machine,
            acks,
            pings,
        } = channel.read().await?
        else {
            return Err(());
        };
        if engine == mail.peers.instance || platform.len() > 32 {
            return Err(());
        }
        let hello = Greeting {
            engine,
            platform,
            machine,
            acks,
            pings,
        };
        Ok((channel, hello))
    }

    /// Adds the route of a link whose engine proved the mail key.
    fn register<S>(
        mail: &'a Mail,
        mut channel: wire::Channel<S>,
        hello: Greeting,
        owner: Option<Uuid>,
        address: Option<DirectAddress>,
    ) -> Result<(Self, wire::Channel<S>), ()> {
        let Greeting {
            engine,
            platform,
            machine,
            acks,
            pings,
        } = hello;
        channel.pings = pings;
        let id = Uuid::new_v4();
        let (tx, outgoing) = mpsc::channel(MAX_PENDING);
        let workers = mail.peers.workers.lock().unwrap_or_else(|p| p.into_inner());
        let destination = match owner {
            Some(id) => Some(
                workers
                    .iter()
                    .find(|(_, w)| w.id == id)
                    .ok_or(())?
                    .0
                    .clone(),
            ),
            None => address.clone(),
        };
        let mut routes = mail.peers.routes();
        let mut replaced = VecDeque::new();
        if let Some(peer) = &address {
            // Keep one full-duplex link. For simultaneous dials between the
            // same instances both ends prefer the same direction. A replaced
            // instance cannot take the address back while its replacement
            // lives, so two engines with one device identity cannot loop.
            let prefer_dial = mail.peers.instance < engine;
            if routes.live.values().any(|r| {
                r.address.as_ref() == Some(peer)
                    && (r.replaced.contains(&engine)
                        || r.engine == engine
                            && r.owner.is_some() != owner.is_some()
                            && owner.is_some() != prefer_dial)
            }) {
                return Err(());
            }
            // At most one ready link and one waiting for its first roster
            // share this address. Both belong to the same engine and keep
            // the same history of earlier instances.
            if let Some(current) = routes
                .live
                .values()
                .find(|r| r.address.as_ref() == Some(peer))
            {
                replaced.clone_from(&current.replaced);
                if current.engine != engine {
                    replaced.push_back(current.engine);
                    if replaced.len() > MAX_REPLACED {
                        replaced.pop_front();
                    }
                }
            }
            // A restart or handover invalidates the old runs at once. For
            // the same instance, keep routing over the ready link until
            // publish receives the complete roster on its replacement.
            routes.retain(|r| r.address.as_ref() != Some(peer) || r.engine == engine && r.ready);
        }
        routes.live.insert(
            id,
            Route {
                address,
                destination,
                ready: false,
                engine,
                platform,
                machine: machine.as_deref().and_then(machine_name),
                runs: HashMap::new(),
                tx,
                owner,
                acks,
                replaced,
            },
        );
        Ok((Self { mail, id, outgoing }, channel))
    }

    async fn exchange<S: AsyncRead + AsyncWrite + Unpin>(
        mut self,
        mut channel: wire::Channel<S>,
        mut ready: Option<&watch::Sender<bool>>,
    ) -> Result<(), ()> {
        let mut freeze = self.mail.transfer.frozen.subscribe();
        if *freeze.borrow() {
            return Err(());
        }
        let mut roster = self.mail.peers.roster.subscribe();
        let mut parts = HashMap::new();
        channel.send_roster(self.mail.roster()).await?;
        // A route can inherit a complete roster while this link is silent.
        // Only a complete roster on this link cancels its first deadline.
        let mut first_roster = Some(Instant::now() + DEADLINE);
        let mut pending = HashMap::<Uuid, Outgoing>::new();
        let changed = recovery::host_change();
        tokio::pin!(changed);
        loop {
            let alive = channel.keep_alive().await?;
            let expiry = pending
                .values()
                .map(|out| out.expires)
                .chain(first_roster)
                .min();
            tokio::select! {
                _ = freeze.changed()=>return Err(()),
                _ = &mut changed => return Err(()),
                _ = tokio::time::sleep_until(expiry.unwrap_or_else(Instant::now)), if expiry.is_some() => return Err(()),
                () = tokio::time::sleep_until(alive.unwrap_or_else(Instant::now)), if alive.is_some() => {}
                _ = roster.changed() => channel.send_roster(self.mail.roster()).await?,
                queued = self.outgoing.recv(), if pending.len() < MAX_PENDING => {
                    let out = match queued.ok_or(())? {
                        Queued::Deliver(out) => *out,
                        Queued::Acknowledged { to, from, id } => {
                            channel.send(&Packet::Acknowledged { to, from, id }).await?;
                            continue;
                        }
                    };
                    if roster.has_changed().unwrap_or(false) {
                        roster.borrow_and_update();
                        channel.send_roster(self.mail.roster()).await?;
                    }
                    let id = out.letter.id;
                    let packet = Packet::Deliver {
                        to: out.to,
                        letter: out.letter.clone(),
                        group: out.letter.group,
                    };
                    channel.send(&packet).await?;
                    pending.insert(id, out);
                }
                packet = channel.read() => match packet? {
                    Packet::Hello { .. } => return Err(()),
                    Packet::RosterPart(batch) => {
                        if batch.is_empty() { return Err(()) }
                        append_roster(&mut parts, batch)?;
                    }
                    Packet::Roster(batch) => {
                        append_roster(&mut parts, batch)?;
                        let runs = std::mem::take(&mut parts);
                        let mut edits = rooms::Rooms::new();
                        for run in runs.values() {
                            for (name, value) in &run.rooms {
                                let latest = edits.entry(name.clone()).or_default();
                                if value > latest { *latest = value.clone(); }
                            }
                        }
                        self.mail.peers.routes().publish(self.id, runs)?;
                        first_roster = None;
                        self.mail.merge_descriptions(&edits);
                        self.mail.activity.changed();
                        if let Some(notify) = ready.take() {
                            notify.send_replace(true);
                        }
                    }
                    Packet::Deliver { to, mut letter, group } => {
                        letter.group = group;
                        let id = letter.id;
                        let result = self.deliver(to,letter)?;
                        channel.send(&Packet::Receipt { id, result }).await?;
                    }
                    Packet::Receipt { id, result } => {
                        let out = pending.remove(&id).ok_or(())?;
                        let confirm = Packet::Confirm { to: out.to, from: out.letter.from, id };
                        self.finish(out,result);
                        channel.send(&confirm).await?;
                    }
                    Packet::Confirm { to, from, id } => {
                        let mut members=self.mail.members();
                        if self.mail.frozen(){return Err(())}
                        if let Some(recipient) = members.get_mut(&to) {
                            recipient.unconfirmed.remove(&(from, id));
                        }
                    }
                    Packet::Acknowledged { to, from, id } => self.acknowledged(to, from, id),
                }
            }
        }
    }

    fn deliver(&self, to: Uuid, letter: Letter) -> Result<Delivery, ()> {
        let mut members = self.mail.members();
        if self.mail.frozen() {
            return Err(());
        }
        let routes = self.mail.peers.routes();
        let route = routes.live.get(&self.id).ok_or(())?;
        if letter.body.len() > 4096
            || letter.body.trim().is_empty()
            || members.contains_key(&letter.from)
        {
            return Err(());
        }
        let Some(recipient) = members.get_mut(&to) else {
            return Ok(Delivery::Gone);
        };
        let stamp = (letter.from, letter.id);
        // A letter that the history restored after a restart is also known.
        if recipient.unconfirmed.contains(&stamp)
            || recipient.pending.iter().any(|known| known.id == letter.id)
        {
            return Ok(Delivery::Duplicate);
        }
        let Some(sender) = route.runs.get(&letter.from) else {
            return Ok(Delivery::Gone);
        };
        if letter.broadcast && letter.room.is_none() {
            return Err(());
        }
        if let Some(room) = &letter.room
            && (!recipient.rooms.contains_key(room) || !sender.rooms.contains_key(room))
        {
            return Ok(Delivery::Gone);
        }
        if recipient.unconfirmed.len() >= MAX_SENT
            || recipient
                .enqueue(letter.clone(), sender.address.unwrap_or(letter.from))
                .is_err()
        {
            return Ok(Delivery::Full);
        }
        recipient.unconfirmed.insert(stamp);
        let from = route.describe(letter.from, sender);
        self.mail.history.record(
            &history::Entry::new(
                &letter,
                history::Party::of(&from),
                letter.from,
                self.mail.history.now(),
            ),
            &history::Recipient::new(
                history::Party::local(recipient),
                history::Delivery::Accepted,
                letter.group.map(|_| letter.id),
            ),
            None,
            Some(&recipient.owner()),
        );
        Ok(Delivery::Accepted)
    }

    // Only a sender on this engine and a recipient on this link count.
    fn acknowledged(&self, to: Uuid, from: Uuid, id: Uuid) {
        let recipient = {
            let routes = self.mail.peers.routes();
            let Some(run) = routes
                .live
                .get(&self.id)
                .and_then(|route| route.runs.get(&from))
            else {
                return;
            };
            run.address.unwrap_or(from)
        };
        let Some(sender) = self.mail.members().get(&to).map(|member| member.address) else {
            return;
        };
        self.mail
            .history
            .acknowledge(id, recipient, &[sender], None);
    }

    fn finish(&self, out: Outgoing, result: Delivery) {
        let mut members = self.mail.members();
        if self.mail.frozen() {
            return;
        }
        let Some(sender) = members.get_mut(&out.letter.from) else {
            return;
        };
        let (party, owner) = (history::Party::local(sender), sender.owner());
        let Some(receipt) = sender.sent.get_mut(&out.key) else {
            return;
        };
        if receipt.pending != Some((self.id, out.to)) || receipt.id != out.letter.id {
            return;
        }
        let delivery = match result {
            Delivery::Accepted => history::Delivery::Accepted,
            Delivery::Duplicate => history::Delivery::Duplicate,
            Delivery::Full => history::Delivery::Full,
            Delivery::Gone => history::Delivery::Gone,
        };
        let now = self.mail.history.now();
        let recipient = history::Recipient::new(
            history::Party::of(&out.recipient),
            delivery,
            out.letter.group.map(|_| out.letter.id),
        );
        self.mail.history.record(
            &history::Entry::new(&out.letter, party, out.letter.from, now),
            &recipient,
            Some(&owner),
            None,
        );
        let reply = match result {
            Delivery::Accepted | Delivery::Duplicate => {
                receipt.pending = None;
                let id = receipt.id;
                if out.letter.room.is_none() {
                    sender.confirmed_dm(recipient.party.id);
                }
                Ok(json!({"id":id,"duplicate":matches!(result,Delivery::Duplicate)}))
            }
            Delivery::Gone | Delivery::Full => {
                sender.sent.remove(&out.key);
                Err(if matches!(result, Delivery::Gone) {
                    "The run ended or left the room."
                } else {
                    "The inbox is full."
                })
            }
        };
        let _ = out.reply.send(reply);
    }
}

#[cfg(test)]
mod tests;
