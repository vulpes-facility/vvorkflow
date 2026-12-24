//! Local desktop control. Never route these operations over a remote engine,
//! even for devices that can administer the workbench.
use super::*;
use crate::{ClientStream, Endpoint};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tokio::{
    io::{AsyncRead, AsyncWrite},
    sync::{mpsc, oneshot},
    time::timeout,
};
use tokio_tungstenite::{WebSocketStream, tungstenite::Message};
use uuid::Uuid;
use vvorkflow_engine::RealPath;
mod primary;
pub(crate) use primary::{Profile, SECONDARY};

pub(crate) const PATH: &str = "/access/v1";
const STOPPED: &str = "The local engine is unavailable. Connect to the local engine first.";
const EXPIRED: &str = "Pairing expired. Start again on both devices.";
const WAIT: Duration = Duration::from_secs(120);
const REVIEW: Duration = Duration::from_secs(90);

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Action {
    Read,
    Bind {
        address: Option<String>,
    },
    Forget {
        id: String,
    },
    Update {
        id: String,
        permissions: Permissions,
    },
}
#[derive(Serialize, Deserialize)]
pub struct State {
    /// The saved choice is independent of a successful bind. Earlier
    /// engines report only the address that is currently listening.
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub retrying: bool,
    // Older engines omit the release and the connection snapshot.
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default, rename = "buildLabel")]
    pub build_label: Option<String>,
    #[serde(default)]
    pub mail: Option<MailStatus>,
    /// The local engine must support symmetric pairing before a new app
    /// can change connection settings. Older engines omit this flag.
    #[serde(default)]
    pub peers: bool,
    #[serde(default)]
    pub waiting: bool,
    #[serde(default, rename = "preferredAddress")]
    pub preferred_address: Option<String>,
    pub address: Option<String>,
    pub addresses: Vec<String>,
    pub devices: Vec<PairedDevice>,
    pub managed: bool,
    pub problem: Option<String>,
}
#[derive(Serialize, Deserialize)]
pub struct MailStatus {
    pub active: bool,
    pub connected: Vec<String>,
}
#[derive(Serialize, Deserialize)]
pub struct PairedDevice {
    #[serde(default, rename = "clientOnly")]
    pub client_only: bool,
    #[serde(default)]
    pub address: Option<String>,
    pub id: String,
    pub name: String,
    pub permissions: Permissions,
}
pub use super::Prompt;
pub struct Review {
    pub prompt: oneshot::Sender<Prompt>,
    pub answer: oneshot::Receiver<Permissions>,
}
impl Review {
    pub(super) async fn confirm(self, info: Prompt) -> Result<Permissions, String> {
        self.prompt.send(info).map_err(|_| EXPIRED)?;
        self.answer.await.map_err(|_| "Pairing cancelled.".into())
    }
}
#[derive(Serialize, Deserialize)]
struct Handover {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mail_handover: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    host_proof: Option<Vec<u8>>,
    profile: String,
    release: String,
    first: u32,
    protocol: u32,
}

#[derive(Serialize, Deserialize)]
enum Local {
    Settings(Action),
    Handover(Handover),
    Listen,
    Dial { name: String, address: SocketAddr },
}
enum Change {
    Settings(Action),
    Handover(Handover),
    Finish(bool),
    Begin {
        listen: bool,
    },
    Check {
        generation: Uuid,
        entry: Entry,
    },
    Pair {
        generation: Uuid,
        pairing: Uuid,
        entry: Entry,
    },
    Settle {
        pairing: Uuid,
        saved: bool,
    },
}
// A saved grant whose other engine has not confirmed its own save. The
// device and the pairing identify it, so an edit keeps it unconfirmed, and
// the end of an earlier exchange never names a new pairing of the device.
struct Unconfirmed {
    pairing: Uuid,
    device: String,
}
struct Waiting {
    device: Arc<Device>,
    generation: Uuid,
    address: SocketAddr,
    incoming: Option<oneshot::Receiver<TcpStream>>,
    closed: watch::Receiver<()>,
}
enum Reply {
    View(State),
    Released(bool),
    Transfer(String, primary::Grants),
    Hosts(primary::Grants),
    Ready(Waiting),
    Done,
}
pub(crate) struct Command {
    change: Change,
    reply: oneshot::Sender<Result<Reply, String>>,
}
pub(crate) type Sender = mpsc::Sender<Command>;

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn fingerprint(entry: &Entry) -> Result<String, String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(device::decode(&entry.certificate)?)
    ))
}

pub(super) fn write(path: &Path, value: &impl Serialize) -> Result<(), String> {
    std::fs::create_dir_all(path.parent().ok_or("Invalid settings path.")?).map_err(error)?;
    let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid settings path.")?)
        .map_err(error)?;
    serde_json::to_writer_pretty(&mut file, value).map_err(error)?;
    file.as_file().sync_all().map_err(error)?;
    file.persist(path).map_err(error)?;
    Ok(())
}
// A listener keeps its grants in its own file. Without a listener, the
// grants are in the trust file of this user.
fn trust_file(direct: Option<&DirectListener>) -> Result<PathBuf, String> {
    direct.map_or_else(Device::trust_path, |d| Ok(d.path.clone()))
}
fn entries(direct: Option<&DirectListener>) -> Result<Vec<Entry>, String> {
    match std::fs::read(trust_file(direct)?) {
        Ok(data) => serde_json::from_slice(&data).map_err(error),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(error(e)),
    }
}

/// This native type has no Serialize implementation. Only the public route
/// and the device fingerprint go to the webview.
#[derive(Clone)]
pub struct Peer {
    pub id: String,
    pub name: String,
    pub address: SocketAddr,
    pub certificate: String,
    pub permissions: Permissions,
}

pub fn peers() -> Result<Vec<Peer>, String> {
    routes(&entries(None)?)
}

pub(super) fn routes(entries: &[Entry]) -> Result<Vec<Peer>, String> {
    entries
        .iter()
        .filter_map(|entry| {
            let address = entry.address?;
            Some(fingerprint(entry).and_then(|id| {
                Ok(Peer {
                    id,
                    name: entry.name.clone(),
                    address: direct_address(&address.to_string())?,
                    certificate: entry.certificate.clone(),
                    permissions: entry.permissions.clone(),
                })
            }))
        })
        .collect()
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Preference {
    Remote {
        enabled: bool,
        address: Option<SocketAddr>,
    },
    Listener(Option<SocketAddr>),
}
impl Preference {
    fn read(path: &Path) -> Result<(bool, Option<SocketAddr>), String> {
        let raw = match std::fs::read(path) {
            Ok(data) => data,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((false, None)),
            Err(e) => return Err(error(e)),
        };
        let (enabled, address) = match serde_json::from_slice(&raw).map_err(error)? {
            Self::Remote { enabled, address } => (enabled, address),
            Self::Listener(address) => (address.is_some(), address),
        };
        if let Some(a) = address {
            direct_address(&a.to_string())?;
        }
        Ok((enabled, address))
    }
}

pub fn configured(settings: &Path) -> bool {
    matches!(
        Preference::read(&settings.with_file_name("listener.json")),
        Ok((true, Some(_)))
    )
}

fn addresses() -> Vec<String> {
    let mut ips = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .map(|a| a.ip())
        .filter(|ip| {
            !ip.is_loopback()
                && !ip.is_unspecified()
                && !ip.is_multicast()
                && !matches!(ip,std::net::IpAddr::V6(addr) if addr.is_unicast_link_local())
        })
        .collect::<Vec<_>>();
    // Prefer a private overlay address, then LAN, before public interfaces.
    ips.sort_unstable_by_key(|ip| {
        use std::net::IpAddr;
        let rank = match ip {
            IpAddr::V4(v) if v.octets()[0] == 100 && (64..128).contains(&v.octets()[1]) => 0,
            IpAddr::V4(v) if v.is_private() => 1,
            IpAddr::V6(v) if v.is_unique_local() => 2,
            _ => 3,
        };
        (rank, *ip)
    });
    ips.dedup();
    ips.into_iter()
        .map(|ip| SocketAddr::new(ip, 7879).to_string())
        .collect()
}

// Access owns the transport and the lock. The mail implementation validates
// the private snapshot before the previous engine can give up ownership.
pub(crate) trait MailHandover: Send + Sync + Sized {
    type Snapshot: Send + Sync;
    fn parse_snapshot(text: &str) -> Option<Self::Snapshot>;
    fn freeze(&self) -> impl Future<Output = Result<String, String>> + Send;
    fn finish_transfer(&self, commit: bool);
    fn set_peers(self: &Arc<Self>, enabled: bool, peers: Vec<Peer>);
    fn connection_status(&self, discover: bool) -> impl Future<Output = MailStatus> + Send;
}

pub(crate) struct Manager<M: MailHandover> {
    pub(crate) profile: Option<Arc<Profile>>,
    primary: Option<std::fs::File>,
    pub(crate) cold: bool,
    pub(crate) snapshot: Option<M::Snapshot>,
    transferring: bool,
    retired: Option<(RecommendedWatcher, RecommendedWatcher)>,
    file: Option<PathBuf>,
    preferred: Option<SocketAddr>,
    enabled: bool,
    retry: Option<(tokio::time::Instant, std::io::ErrorKind)>,
    delay: u64,
    generation: Uuid,
    problem: Option<String>,
    root: RealPath,
    // An unconfirmed grant never survives a handover.
    unconfirmed: Vec<Unconfirmed>,
}
impl<M: MailHandover> Manager<M> {
    pub async fn start(
        endpoint: Option<&Endpoint>,
        root: &RealPath,
        settings: Option<&Path>,
        direct: &mut Option<DirectListener>,
    ) -> Result<Self, String> {
        let file = settings
            .filter(|_| direct.is_none())
            .map(|p| p.with_file_name("listener.json"));
        let mut manager = Self {
            profile: endpoint
                .zip(file.as_deref())
                .map(|(ep, path)| Arc::new(Profile::new(ep, root.as_path(), path))),
            primary: None,
            cold: true,
            snapshot: None,
            transferring: false,
            retired: None,
            file,
            preferred: None,
            enabled: direct.is_some(),
            retry: None,
            delay: 1,
            generation: Uuid::new_v4(),
            problem: None,
            root: root.clone(),
            unconfirmed: Vec::new(),
        };
        manager.start_primary(direct).await?;
        Ok(manager)
    }

    pub fn pending(&self) -> bool {
        self.retry.is_some() || self.transferring
    }

    pub async fn retry_due(&self) {
        match self.retry {
            Some((at, _)) => {
                tokio::time::sleep_until(at).await;
                let _ = timeout(Duration::from_secs(1), async {
                    if let Some((_, client)) = self.legacy().await {
                        let _ = client
                            .request(vvorkflow_protocol::Request::Shutdown(Default::default()))
                            .await;
                    }
                })
                .await;
            }
            None => std::future::pending().await,
        }
    }

    // Read the preference again on every attempt. Another instance can
    // turn access off or select a different address while this one waits.
    pub async fn restore(&mut self, direct: &mut Option<DirectListener>) {
        let Some(path) = &self.file else { return };
        self.retry = None;
        self.problem = async {
            (self.enabled, self.preferred) = Preference::read(path)?;
            if !self.enabled {
                return Ok(());
            }
            let address = self.preferred.ok_or("Select a network address.")?;
            let listener = TcpListener::bind(address).await.map_err(|e| {
                use std::io::ErrorKind::{AddrInUse, AddrNotAvailable};
                if matches!(e.kind(), AddrInUse | AddrNotAvailable) {
                    self.retry = Some((
                        tokio::time::Instant::now() + Duration::from_secs(self.delay),
                        e.kind(),
                    ));
                    self.delay = (self.delay * 2).min(15);
                    return if e.kind() == AddrInUse {
                        format!("Another process is using {address}.")
                    } else {
                        format!("This device cannot use {address} yet.")
                    };
                }
                format!("Cannot listen on {address}: {e}")
            })?;
            *direct = Some(DirectListener::from_bound(
                self.root.as_path(),
                listener,
                false,
            )?);
            self.delay = 1;
            Ok::<(), String>(())
        }
        .await
        .err();
    }

    pub fn sync(&self, direct: &Option<DirectListener>, mail: &Arc<M>) {
        if self.file.is_some() {
            // A malformed trust file revokes routes in both directions.
            let peers = direct
                .as_ref()
                .map(|d| d.trust.lock().unwrap().peers.clone());
            mail.set_peers(peers.is_some(), peers.unwrap_or_default());
        }
    }

    pub async fn apply(
        &mut self,
        cmd: Command,
        direct: &mut Option<DirectListener>,
        mail: &Arc<M>,
    ) {
        if !cmd.reply.is_closed() {
            let changed = !matches!(
                cmd.change,
                Change::Settings(Action::Read) | Change::Begin { .. } | Change::Check { .. }
            );
            let transfer = matches!(&cmd.change, Change::Handover(h) if h.mail_handover==Some(1)
                && self.owner_for(h).is_ok());
            let finishing = matches!(cmd.change, Change::Finish(_));
            let result = if transfer {
                match mail.freeze().await {
                    Ok(snapshot) => match self.change(cmd.change, direct).await {
                        Ok(Reply::Hosts(grants)) => Ok(Reply::Transfer(snapshot, grants)),
                        other => {
                            mail.finish_transfer(false);
                            other
                        }
                    },
                    Err(e) => Err(e),
                }
            } else {
                self.change(cmd.change, direct).await
            };
            if finishing {
                // A failed confirmation can still leave the new engine holding the lock.
                mail.finish_transfer(self.secondary());
            }
            if changed && result.is_ok() {
                self.sync(direct, mail);
            }
            let _ = cmd.reply.send(result);
        }
    }

    async fn change(
        &mut self,
        change: Change,
        direct: &mut Option<DirectListener>,
    ) -> Result<Reply, String> {
        let managed = self.file.is_some();
        match change {
            Change::Handover(claim) => return self.release(claim, direct).await,
            Change::Finish(success) => return self.finish(success, direct).await,
            Change::Settle { pairing, saved } => {
                return self.settle(pairing, saved, direct.as_ref());
            }
            Change::Settings(Action::Read) => {}
            _ if self.secondary() => return Err(primary::SECONDARY.into()),
            _ => {}
        }
        if !managed && !matches!(change, Change::Settings(Action::Read)) {
            return Err("This engine is managed outside the app.".into());
        }
        let persist = match &change {
            Change::Pair { pairing, .. } => Some(*pairing),
            _ => None,
        };
        match change {
            Change::Handover(_) | Change::Finish(_) | Change::Settle { .. } => unreachable!(),
            Change::Settings(Action::Read) => {}
            Change::Settings(Action::Bind { address }) => {
                let next = address.as_deref().map(direct_address).transpose()?;
                let current = direct
                    .as_ref()
                    .map(|d| d.listener.local_addr())
                    .transpose()
                    .map_err(error)?;
                if current != next || self.problem.is_some() || self.enabled != next.is_some() {
                    // Only an explicit user change may disable the old
                    // listener. A handover must never change this file. The
                    // legacy engine frees its address first, and listens
                    // again if the change fails, so a failed change takes
                    // nothing away.
                    let legacy = timeout(Duration::from_secs(2), self.legacy())
                        .await
                        .ok()
                        .flatten()
                        .map(|(ep, _)| ep);
                    if let Some(ep) = &legacy {
                        settings(ep, Action::Bind { address: None }).await?;
                    }
                    let preferred = next.or(self.preferred);
                    let changed = async {
                        let listener = match next {
                            Some(address) => Some(
                                DirectListener::open(self.root.as_path(), address, true).await?,
                            ),
                            None => None,
                        };
                        let preference = Preference::Remote {
                            enabled: next.is_some(),
                            address: preferred,
                        };
                        write(self.file.as_ref().unwrap(), &preference)?;
                        Ok::<_, String>(listener)
                    };
                    let listener = match changed.await {
                        Ok(listener) => listener,
                        Err(problem) => {
                            if let Some(ep) = &legacy {
                                let address = self.preferred.map(|a| a.to_string());
                                let _ = settings(ep, Action::Bind { address }).await;
                            }
                            return Err(problem);
                        }
                    };
                    self.preferred = preferred;
                    self.enabled = next.is_some();
                    self.retry = None;
                    self.delay = 1;
                    // End each grant through the connection's own cleanup path.
                    // A normal engine shutdown instead drains the admin reply.
                    if let Some(previous) = direct.take() {
                        let trust = previous.trust.clone();
                        drop(previous);
                        *trust.lock().unwrap() = Trust::default();
                    }
                    *direct = listener;
                    self.generation = Uuid::new_v4();
                    self.problem = None;
                }
            }
            Change::Settings(action @ (Action::Update { .. } | Action::Forget { .. })) => {
                let (id, update) = match action {
                    Action::Update { id, permissions } => (id, Some(permissions)),
                    Action::Forget { id } => (id, None),
                    _ => unreachable!(),
                };
                let mut all = entries(direct.as_ref())?;
                let index = all
                    .iter()
                    .position(|e| fingerprint(e).as_ref() == Ok(&id))
                    .ok_or("Device not found.")?;
                if let Some(permissions) = &update
                    && all[index].client_only
                {
                    permissions.check_client()?;
                }
                let removed = match update {
                    Some(permissions)
                        if !permissions.is_empty() || all[index].address.is_some() =>
                    {
                        all[index].permissions = permissions;
                        false
                    }
                    _ => {
                        all.remove(index);
                        true
                    }
                };
                save(all, direct.as_ref())?;
                // A removed grant has nothing left to confirm.
                if removed {
                    self.unconfirmed.retain(|grant| grant.device != id);
                }
            }
            Change::Begin { listen } => {
                let d = direct.as_ref().ok_or("Turn on remote connections first.")?;
                return Ok(Reply::Ready(Waiting {
                    address: d.listener.local_addr().map_err(error)?,
                    incoming: listen.then(|| d.pairing.wait()).transpose()?,
                    device: d.device.clone(),
                    generation: self.generation,
                    closed: d.lifetime.subscribe(),
                }));
            }
            Change::Check { generation, entry }
            | Change::Pair {
                generation, entry, ..
            } => {
                if self.generation != generation || direct.is_none() {
                    return Err(EXPIRED.into());
                }
                let mut all = entries(direct.as_ref())?;
                if all.iter().any(|e| {
                    e.certificate == entry.certificate
                        || (entry.address.is_some() && e.address == entry.address)
                }) {
                    return Err("This device or address is already paired. Remove the previous pairing first.".into());
                }
                if let Some(pairing) = persist {
                    let device = fingerprint(&entry)?;
                    all.push(entry);
                    save(all, direct.as_ref())?;
                    self.unconfirmed.push(Unconfirmed { pairing, device });
                }
                return Ok(Reply::Done);
            }
        }
        let devices = entries(direct.as_ref()).and_then(|items| {
            items
                .into_iter()
                .map(|entry| {
                    Ok(PairedDevice {
                        client_only: entry.client_only,
                        id: fingerprint(&entry)?,
                        address: entry.address.map(|a| a.to_string()),
                        name: entry.name,
                        permissions: entry.permissions,
                    })
                })
                .collect::<Result<Vec<_>, String>>()
        });
        let problem = self
            .problem
            .clone()
            .or_else(|| devices.as_ref().err().cloned());
        Ok(Reply::View(State {
            enabled: Some(self.enabled),
            retrying: self.retry.is_some(),
            version: Some(crate::ENGINE_VERSION.to_owned()),
            build_label: Some(crate::BUILD_LABEL.to_owned()),
            mail: None,
            peers: true,
            waiting: direct.as_ref().is_some_and(|d| d.pairing.waiting()),
            preferred_address: self.preferred.map(|a| a.to_string()),
            address: direct
                .as_ref()
                .map(|d| d.listener.local_addr().map(|a| a.to_string()))
                .transpose()
                .map_err(error)?,
            devices: devices.unwrap_or_default(),
            addresses: addresses(),
            managed: managed && !self.secondary(),
            problem,
        }))
    }

    // Each pairing settles once: the other engine saved its grant, or the
    // exchange failed. Only an unconfirmed grant of this engine goes. After
    // a handover there is none, and the pairing has expired.
    fn settle(
        &mut self,
        pairing: Uuid,
        saved: bool,
        direct: Option<&DirectListener>,
    ) -> Result<Reply, String> {
        let Some(index) = self.unconfirmed.iter().position(|g| g.pairing == pairing) else {
            return if saved {
                Err(EXPIRED.into())
            } else {
                Ok(Reply::Done)
            };
        };
        if !saved {
            revoke(&[self.unconfirmed[index].device.as_str()], direct)?;
        }
        self.unconfirmed.remove(index);
        Ok(Reply::Done)
    }

    // Remove every unconfirmed grant, whatever edit it got.
    fn revoke_unconfirmed(&mut self, direct: Option<&DirectListener>) -> Result<(), String> {
        let devices: Vec<&str> = self.unconfirmed.iter().map(|g| g.device.as_str()).collect();
        revoke(&devices, direct)?;
        self.unconfirmed.clear();
        Ok(())
    }
}

// Remove the grants of these devices.
fn revoke(devices: &[&str], direct: Option<&DirectListener>) -> Result<(), String> {
    if devices.is_empty() {
        return Ok(());
    }
    let mut all = entries(direct)?;
    let count = all.len();
    all.retain(|entry| {
        fingerprint(entry)
            .ok()
            .is_none_or(|id| !devices.contains(&id.as_str()))
    });
    if all.len() == count {
        return Ok(());
    }
    save(all, direct)
}

fn save(all: Vec<Entry>, direct: Option<&DirectListener>) -> Result<(), String> {
    save_with(all, direct, write)
}

/// Writes the grants with `write`, which a test can replace, and gives the
/// listener its new trust.
fn save_with(
    all: Vec<Entry>,
    direct: Option<&DirectListener>,
    write: impl FnOnce(&Path, &Vec<Entry>) -> Result<(), String>,
) -> Result<(), String> {
    let path = trust_file(direct)?;
    let Some(d) = direct else {
        return write(&path, &all);
    };
    // The file lock covers the write and the swap. The write ends with an
    // fsync, so it happens between two short holds of the trust lock, which
    // a handshake takes (`Trust`).
    let _file = d.file.lock().unwrap();
    let next = d.trust.lock().unwrap().next(all.clone(), &d.device)?;
    write(&path, &all)?;
    *d.trust.lock().unwrap() = next;
    Ok(())
}

async fn dispatch(tx: &Sender, change: Change) -> Result<Reply, String> {
    let (send, receive) = oneshot::channel();
    tx.send(Command {
        change,
        reply: send,
    })
    .await
    .map_err(|_| STOPPED)?;
    receive.await.map_err(|_| STOPPED)?
}

async fn send<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    msg: &impl Serialize,
) -> Result<(), String> {
    ws.send(Message::text(serde_json::to_string(msg).map_err(error)?))
        .await
        .map_err(error)
}
async fn read<S: AsyncRead + AsyncWrite + Unpin, T: DeserializeOwned>(
    ws: &mut WebSocketStream<S>,
) -> Result<T, String> {
    let Some(Ok(Message::Text(text))) = ws.next().await else {
        return Err("The pairing connection closed.".into());
    };
    if text.len() > 128 * 1024 {
        return Err("Access message too large.".into());
    }
    serde_json::from_str(&text).map_err(error)
}

async fn pair_device<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    tx: &Sender,
    target: Option<(String, SocketAddr)>,
) -> Result<(), String> {
    let Reply::Ready(Waiting {
        incoming,
        device,
        generation,
        mut closed,
        address,
    }) = dispatch(
        tx,
        Change::Begin {
            listen: target.is_none(),
        },
    )
    .await?
    else {
        unreachable!()
    };
    let establish = async {
        let handshake = Duration::from_secs(10);
        let (mut connection, alias) = match (incoming, target) {
            (Some(incoming), None) => {
                let stream = tokio::select! {
                    result=timeout(WAIT,incoming)=>result.map_err(|_|EXPIRED)?.map_err(|_|EXPIRED)?,
                    _=ws.next()=>return Err(EXPIRED.to_string()),
                };
                (
                    timeout(handshake, pairing::Pair::accept(stream, &device))
                        .await
                        .map_err(|_| EXPIRED)??,
                    None,
                )
            }
            (None, Some((name, remote))) => {
                if name.trim().is_empty() || name.chars().count() > 64 {
                    return Err("Use a name of 1 to 64 characters.".to_string());
                }
                let remote = direct_address(&remote.to_string())?;
                (timeout(handshake,pairing::Pair::dial(&device,address,remote)).await.map_err(|_|"Cannot connect. Check the address and open pairing on the other device.")??,Some(name.trim().to_string()))
            }
            _ => unreachable!(),
        };
        let mut entry = Entry {
            client_only: connection.prompt.client_only,
            name: alias.unwrap_or_else(|| connection.prompt.address.clone()),
            certificate: connection.peer.clone(),
            permissions: Permissions::default(),
            address: connection.address,
        };
        dispatch(
            tx,
            Change::Check {
                generation,
                entry: entry.clone(),
            },
        )
        .await?;
        send(ws, &Ok::<_, String>(&connection.prompt)).await?;
        timeout(REVIEW, async {
            entry.permissions = connection.review(read::<_, Permissions>(ws)).await?;
            if entry.client_only {
                entry.permissions.check_client()?;
            }
            tokio::select! {
                biased;
                _=ws.next()=>Err(EXPIRED.to_owned()),
                result=connection.ready()=>result,
            }
        })
        .await
        .map_err(|_| EXPIRED)??;
        Ok::<_, String>((entry, connection))
    };
    let (entry, mut connection) = tokio::select! {
        biased;
        _=closed.changed()=>return Err(EXPIRED.into()),
        result=establish=>result?,
    };
    // The commit point is after both owners accepted. Roll back this grant
    // if the other engine fails to save.
    let pairing = Uuid::new_v4();
    dispatch(
        tx,
        Change::Pair {
            generation,
            pairing,
            entry,
        },
    )
    .await?;
    let result = tokio::select! {
        biased;
        _=closed.changed()=>Err(EXPIRED.to_string()),
        result=timeout(Duration::from_secs(5),connection.saved())=>result.unwrap_or_else(|_|Err(EXPIRED.into())),
    };
    let saved = result.is_ok();
    dispatch(tx, Change::Settle { pairing, saved }).await?;
    result
}
pub(crate) async fn serve<S: AsyncRead + AsyncWrite + Unpin>(
    mut ws: WebSocketStream<S>,
    tx: &Sender,
    mail: &Arc<impl MailHandover>,
) {
    match timeout(Duration::from_secs(5), read(&mut ws)).await {
        Ok(Ok(Local::Handover(claim))) => {
            let deadline = tokio::time::Instant::now() + primary::DEADLINE;
            let Ok(reply) = dispatch(tx, Change::Handover(claim)).await else {
                return;
            };
            let transfer = matches!(reply, Reply::Transfer(..));
            let result = tokio::time::timeout_at(deadline, async {
                match reply {
                    Reply::Released(listening) => send(&mut ws, &listening).await?,
                    Reply::Hosts(grants) => send(&mut ws, &grants).await?,
                    Reply::Transfer(snapshot, grants) => {
                        ws.send(Message::text(snapshot)).await.map_err(error)?;
                        send(&mut ws, &grants).await?
                    }
                    _ => return Err("Invalid handover.".into()),
                }
                read::<_, bool>(&mut ws).await
            })
            .await;
            let accepted = matches!(result, Ok(Ok(true)));
            if dispatch(tx, Change::Finish(accepted)).await.is_ok() && transfer && accepted {
                let _ = send(&mut ws, &true).await;
            }
        }
        Ok(Ok(Local::Settings(action))) => {
            let discover = matches!(action, Action::Read);
            let mut result = dispatch(tx, Change::Settings(action))
                .await
                .map(|r| match r {
                    Reply::View(state) => state,
                    _ => unreachable!(),
                });
            if let Ok(state) = &mut result {
                state.mail = Some(mail.connection_status(discover).await);
            }
            let _ = send(&mut ws, &result).await;
        }
        Ok(Ok(action)) => {
            let target = match action {
                Local::Dial { name, address } => Some((name, address)),
                Local::Listen => None,
                Local::Settings(_) | Local::Handover(_) => unreachable!(),
            };
            let result = pair_device(&mut ws, tx, target).await;
            let _ = send(&mut ws, &result).await;
        }
        _ => {}
    }
}

async fn connect(
    endpoint: &Endpoint,
    action: Local,
) -> Result<WebSocketStream<ClientStream>, String> {
    let stream = endpoint.connect().await.map_err(|_| STOPPED)?;
    let config = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(Some(crate::MAX_MESSAGE))
        .max_frame_size(Some(crate::MAX_MESSAGE));
    let (mut ws, _) = tokio_tungstenite::client_async_with_config(
        format!("ws://localhost{PATH}"),
        stream,
        Some(config),
    )
    .await
    .map_err(error)?;
    send(&mut ws, &action).await?;
    Ok(ws)
}
pub async fn settings(endpoint: &Endpoint, action: Action) -> Result<State, String> {
    timeout(Duration::from_secs(12), async {
        let mut ws = connect(endpoint, Local::Settings(action)).await?;
        read::<_, Result<State, String>>(&mut ws).await?
    })
    .await
    .map_err(|_| STOPPED)?
}
pub async fn receive(endpoint: &Endpoint, review: Review) -> Result<(), String> {
    review_pair(endpoint, Local::Listen, review).await
}

pub async fn pair(
    endpoint: &Endpoint,
    name: String,
    address: &str,
    review: Review,
) -> Result<(), String> {
    let address = direct_address(address.strip_prefix("wss://").unwrap_or(address))?;
    review_pair(endpoint, Local::Dial { name, address }, review).await
}

async fn review_pair(endpoint: &Endpoint, action: Local, review: Review) -> Result<(), String> {
    let mut ws = connect(endpoint, action).await?;
    let prompt = read::<_, Result<Prompt, String>>(&mut ws).await??;
    let answer = tokio::select! {
        value=review.confirm(prompt)=>value?,
        refused=read::<_,Result<(),String>>(&mut ws)=>return refused?,
    };
    send(&mut ws, &answer).await?;
    read::<_, Result<(), String>>(&mut ws).await?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::direct::{Permission, Permissions, Reading};
    use notify::Watcher;
    use tokio::net::TcpListener;

    /// A listener with its trust file in `folder`, which no watcher reads, and
    /// a grant for another device.
    async fn listener(folder: &Path) -> (DirectListener, Entry) {
        let trust = folder.join("direct/trusted.json");
        std::fs::create_dir_all(trust.parent().unwrap()).unwrap();
        std::fs::write(&trust, "[]").unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut direct =
            DirectListener::new(listener, Device::generate().unwrap(), trust.clone()).unwrap();
        // Each test reads the file itself, at the step that it tests.
        direct._watch.unwatch(trust.parent().unwrap()).unwrap();
        let entry = Entry {
            client_only: false,
            name: "peer".into(),
            certificate: Device::generate().unwrap().certificate().into(),
            address: Some("127.0.0.1:7879".parse().unwrap()),
            permissions: Permissions([Permission::Read].into()),
        };
        (direct, entry)
    }

    // A handshake takes the trust lock, so the lock MUST stay free while the
    // trust file is written: the write ends with an fsync.
    #[tokio::test]
    async fn the_trust_lock_is_free_while_the_trust_file_is_written() {
        let folder = tempfile::tempdir().unwrap();
        let (direct, entry) = listener(folder.path()).await;
        let mut free = None;
        save_with(vec![entry], Some(&direct), |path, all| {
            free = Some(direct.trust.try_lock().is_ok());
            write(path, all)
        })
        .unwrap();
        assert_eq!(free, Some(true), "the trust lock was held during the write");
        // The listener takes the new trust after the write.
        assert_eq!(direct.trust.lock().unwrap().grants.len(), 1);
    }

    // A revocation can come between a read of the watcher and the swap of
    // that read. The swaps MUST happen in the order of the file, so the trust
    // of the earlier read never replaces the trust of the revocation.
    #[tokio::test]
    async fn a_revocation_during_a_read_of_the_watcher_stays() {
        let folder = tempfile::tempdir().unwrap();
        let (direct, entry) = listener(folder.path()).await;
        let device = fingerprint(&entry).unwrap();
        save(vec![entry], Some(&direct)).unwrap();
        let revocation = || revoke(&[&device], Some(&direct)).unwrap();
        // The watcher reads the file while the device has its grant.
        let reading = Reading::new(&direct.file, &direct.path, Trust::entries);
        // The revocation takes the file as soon as the file is free.
        let early = direct.file.try_lock().is_ok();
        if early {
            revocation();
        }
        reading.put(&direct.trust, &direct.device).unwrap();
        if !early {
            revocation();
        }
        assert!(
            direct.trust.lock().unwrap().grants.is_empty(),
            "the revoked device has its grant again"
        );
    }
}
