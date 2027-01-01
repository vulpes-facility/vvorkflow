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
use vvorkflow_protocol::{EngineError, locks};
mod primary;
pub use primary::managed;
pub(crate) use primary::{Profile, SECONDARY, profile_key};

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
    /// The address of a paired device that its owner enters on this
    /// computer: a host name or an IP, with the port. Pairing never sends
    /// one, and the pinned certificate still identifies the device.
    Route {
        id: String,
        address: String,
    },
}
/// A change of what the owner shares from this computer, on the local
/// access endpoint only (`docs/architecture/peers.md`, "Shared workspaces").
#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum SharingAction {
    ReadSharing,
    HideWorkspace {
        key: String,
    },
    ShowWorkspace {
        key: String,
    },
    /// Shares a recent workspace with the projects that it shows now.
    ShareWorkspace {
        key: String,
    },
    /// Replaces a list of hidden workspaces that cannot be read with an
    /// empty one, as the owner confirmed.
    ResetHidden,
}

/// The recent workspaces of the local engine with what the other devices
/// see of each one, and the problem of the list of the hidden workspaces.
#[derive(Serialize, Deserialize)]
pub struct SharingState {
    pub problem: Option<String>,
    pub workspaces: Vec<SharedWorkspace>,
}

#[derive(Serialize, Deserialize)]
pub struct SharedWorkspace {
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub file: Option<String>,
    pub status: ShareStatus,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ShareStatus {
    Shared,
    Hidden,
    NotShared,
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
    Sharing(SharingAction),
    Handover(Handover),
    Listen,
    Dial {
        name: String,
        address: DirectAddress,
    },
}
/// A change of the settings of remote access, with the address of a route
/// that the engine resolved before the manager gets it.
enum Setting {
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
    Route {
        id: String,
        socket: SocketAddr,
        name: Option<DirectAddress>,
    },
}
/// A change of what this computer shares with the other devices. Only the
/// primary engine makes it, between the handovers of the manager, so that
/// the next owner reads it after its claim.
pub(crate) type SharingChange = Box<dyn FnOnce() -> Result<(), String> + Send>;
// A saved grant whose other engine has not confirmed its own save. The
// device and the pairing identify it, so an edit keeps it unconfirmed, and
// the end of an earlier exchange never names a new pairing of the device.
struct Unconfirmed {
    pairing: Uuid,
    device: String,
}
/// Where a pairing meets the other device.
enum Contact {
    /// The connection of the other device, when it comes.
    Incoming(oneshot::Receiver<TcpStream>),
    /// The other device at `address`, with the name that the owner gave it.
    Dial {
        name: String,
        address: DirectAddress,
    },
}
/// A pairing that starts: the listener of this engine and where it meets
/// the other device.
struct Waiting {
    device: Arc<Device>,
    generation: Uuid,
    address: SocketAddr,
    contact: Contact,
    closed: watch::Receiver<()>,
}
/// What this engine gives a newer engine of the profile that claims it.
enum Handed {
    /// The release of its listener, and whether it listened.
    Released(bool),
    /// The tokens of the session hosts, for a proven successor.
    Hosts(primary::Grants),
    /// The snapshot of the mail, and the tokens of the session hosts.
    Transfer(String, primary::Grants),
}
/// The sender of the answer to a command.
type Reply<T> = oneshot::Sender<Result<T, String>>;
/// A change that the access manager makes, or a read, with the sender of
/// its own answer.
enum Change {
    Settings {
        setting: Setting,
        reply: Reply<State>,
    },
    Handover {
        claim: Handover,
        reply: Reply<Handed>,
    },
    Finish {
        success: bool,
        reply: Reply<()>,
    },
    Begin {
        dial: Option<(String, DirectAddress)>,
        reply: Reply<Waiting>,
    },
    Check {
        generation: Uuid,
        entry: Entry,
        reply: Reply<()>,
    },
    Pair {
        generation: Uuid,
        pairing: Uuid,
        entry: Entry,
        reply: Reply<()>,
    },
    Settle {
        pairing: Uuid,
        saved: bool,
        reply: Reply<()>,
    },
    Sharing {
        change: SharingChange,
        reply: Reply<()>,
    },
}
impl Change {
    /// Whether the asker no longer waits for the answer.
    fn closed(&self) -> bool {
        match self {
            Change::Settings { reply, .. } => reply.is_closed(),
            Change::Handover { reply, .. } => reply.is_closed(),
            Change::Begin { reply, .. } => reply.is_closed(),
            Change::Finish { reply, .. }
            | Change::Check { reply, .. }
            | Change::Pair { reply, .. }
            | Change::Settle { reply, .. }
            | Change::Sharing { reply, .. } => reply.is_closed(),
        }
    }
}
/// A command of the access manager.
pub(crate) struct Command(Change);
pub(crate) type Sender = mpsc::Sender<Command>;

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub(super) fn fingerprint(entry: &Entry) -> Result<String, String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(device::decode(&entry.certificate)?)
    ))
}

pub(super) fn write(path: &Path, value: &impl Serialize) -> Result<(), String> {
    std::fs::create_dir_all(path.parent().ok_or("Invalid settings path.")?).map_err(error)?;
    let bytes = serde_json::to_vec_pretty(value).map_err(error)?;
    crate::atomic_file::write(path, &bytes).map_err(error)
}
// A listener keeps its grants in its own file. Without a listener, the
// grants are in the trust file of this user.
fn trust_file(direct: Option<&DirectListener>) -> Result<PathBuf, String> {
    direct.map_or_else(Device::trust_path, |d| Ok(d.path.clone()))
}
fn entries(direct: Option<&DirectListener>) -> Result<Vec<Entry>, String> {
    let path = trust_file(direct)?;
    match std::fs::read(&path) {
        Ok(data) => super::routes::read(&path, serde_json::from_slice(&data).map_err(error)?),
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
    pub address: DirectAddress,
    pub certificate: String,
    pub permissions: Permissions,
}

/// The paired devices of the trust file. A file that the app cannot read
/// gives `failedPrecondition`.
pub fn peers() -> Result<Vec<Peer>, EngineError> {
    entries(None)
        .and_then(|entries| routes(&entries))
        .map_err(EngineError::failed)
}

pub(super) fn routes(entries: &[Entry]) -> Result<Vec<Peer>, String> {
    entries
        .iter()
        .filter_map(|entry| {
            let route = entry.route().transpose()?;
            Some(route.and_then(|address| {
                Ok(Peer {
                    id: fingerprint(entry)?,
                    name: entry.name.clone(),
                    address,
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
            listen_address(&a.to_string())?;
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
    primary: Option<crate::endpoint::HeldLock>,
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
            let peers = direct.as_ref().map(|d| locks::lock(&d.trust).peers.clone());
            mail.set_peers(peers.is_some(), peers.unwrap_or_default());
        }
    }

    pub async fn apply(
        &mut self,
        cmd: Command,
        direct: &mut Option<DirectListener>,
        mail: &Arc<M>,
    ) {
        let change = cmd.0;
        if change.closed() {
            return;
        }
        match change {
            Change::Settings { setting, reply } => {
                let changed = !matches!(setting, Setting::Read);
                let result = self.change_settings(setting, direct).await;
                self.answer(reply, result, changed, direct, mail);
            }
            Change::Handover { claim, reply } => {
                let result = self.hand_over(claim, direct, mail).await;
                self.answer(reply, result, true, direct, mail);
            }
            Change::Finish { success, reply } => {
                let result = self.finish(success, direct).await;
                // A failed confirmation can still leave the new engine holding the lock.
                mail.finish_transfer(self.secondary());
                self.answer(reply, result, true, direct, mail);
            }
            Change::Begin { dial, reply } => {
                let result = self.begin(dial, direct.as_ref());
                self.answer(reply, result, false, direct, mail);
            }
            Change::Check {
                generation,
                entry,
                reply,
            } => {
                let result = self.check_pairing(generation, entry, None, direct.as_ref());
                self.answer(reply, result, false, direct, mail);
            }
            Change::Pair {
                generation,
                pairing,
                entry,
                reply,
            } => {
                let result = self.check_pairing(generation, entry, Some(pairing), direct.as_ref());
                self.answer(reply, result, true, direct, mail);
            }
            Change::Settle {
                pairing,
                saved,
                reply,
            } => {
                let result = self.settle(pairing, saved, direct.as_ref());
                self.answer(reply, result, true, direct, mail);
            }
            Change::Sharing { change, reply } => {
                let result = self.share(change).await;
                self.answer(reply, result, true, direct, mail);
            }
        }
    }

    /// Sends the answer of a change, after the peers of the mail follow a
    /// change that succeeded.
    fn answer<T>(
        &self,
        reply: Reply<T>,
        result: Result<T, String>,
        changed: bool,
        direct: &Option<DirectListener>,
        mail: &Arc<M>,
    ) {
        if changed && result.is_ok() {
            self.sync(direct, mail);
        }
        let _ = reply.send(result);
    }

    /// Refuses a change on a secondary engine.
    fn primary_only(&self) -> Result<(), String> {
        if self.secondary() {
            return Err(primary::SECONDARY.into());
        }
        Ok(())
    }

    /// Refuses a change on a secondary engine, and on an engine that the app
    /// does not manage.
    fn managed_only(&self) -> Result<(), String> {
        self.primary_only()?;
        if self.file.is_none() {
            return Err("This engine is managed outside the app.".into());
        }
        Ok(())
    }

    /// Releases this engine to a newer engine of the profile. A proven claim
    /// of the mail takes the snapshot of the mail with the release.
    async fn hand_over(
        &mut self,
        claim: Handover,
        direct: &mut Option<DirectListener>,
        mail: &Arc<M>,
    ) -> Result<Handed, String> {
        let transfer = claim.mail_handover == Some(1) && self.owner_for(&claim).is_ok();
        if !transfer {
            return self.release(claim, direct).await;
        }
        let snapshot = mail.freeze().await?;
        match self.release(claim, direct).await {
            Ok(Handed::Hosts(grants)) => Ok(Handed::Transfer(snapshot, grants)),
            other => {
                mail.finish_transfer(false);
                other
            }
        }
    }

    /// Makes a change of what this computer shares. An engine with explicit
    /// listeners also keeps its shared workspaces. The manager waits for the
    /// change, so a handover comes before it or after it.
    async fn share(&mut self, change: SharingChange) -> Result<(), String> {
        self.primary_only()?;
        tokio::task::spawn_blocking(change)
            .await
            .map_err(|failure| format!("The change stopped: {failure}"))?
    }

    /// Changes the settings of remote access, or reads them.
    async fn change_settings(
        &mut self,
        setting: Setting,
        direct: &mut Option<DirectListener>,
    ) -> Result<State, String> {
        if !matches!(setting, Setting::Read) {
            self.managed_only()?;
        }
        match setting {
            Setting::Read => {}
            Setting::Bind { address } => self.bind(address, direct).await?,
            Setting::Update { id, permissions } => {
                self.edit(id, Some(permissions), direct.as_ref())?;
            }
            Setting::Forget { id } => self.edit(id, None, direct.as_ref())?,
            Setting::Route { id, socket, name } => {
                let mut all = entries(direct.as_ref())?;
                set_route(&mut all, &id, socket, name)?;
                save(all, direct.as_ref())?;
            }
        }
        self.view(direct)
    }

    /// Listens on `address`, or on none.
    async fn bind(
        &mut self,
        address: Option<String>,
        direct: &mut Option<DirectListener>,
    ) -> Result<(), String> {
        let next = address.as_deref().map(listen_address).transpose()?;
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
                settings(ep, Action::Bind { address: None })
                    .await
                    .map_err(|error| error.message)?;
            }
            let preferred = next.or(self.preferred);
            let changed = async {
                let listener = match next {
                    Some(address) => {
                        Some(DirectListener::open(self.root.as_path(), address, true).await?)
                    }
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
                *locks::lock(&trust) = Trust::default();
            }
            *direct = listener;
            self.generation = Uuid::new_v4();
            self.problem = None;
        }
        Ok(())
    }

    /// Gives the paired device `id` new permissions, or forgets it.
    fn edit(
        &mut self,
        id: String,
        update: Option<Permissions>,
        direct: Option<&DirectListener>,
    ) -> Result<(), String> {
        let mut all = entries(direct)?;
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
            Some(permissions) if !permissions.is_empty() || all[index].address.is_some() => {
                all[index].permissions = permissions;
                false
            }
            _ => {
                all.remove(index);
                true
            }
        };
        save(all, direct)?;
        // A removed grant has nothing left to confirm.
        if removed {
            self.unconfirmed.retain(|grant| grant.device != id);
        }
        Ok(())
    }

    /// Starts a pairing: the listener of this engine, and the connection of
    /// the other device that it waits for, or the device to dial.
    fn begin(
        &self,
        dial: Option<(String, DirectAddress)>,
        direct: Option<&DirectListener>,
    ) -> Result<Waiting, String> {
        self.managed_only()?;
        let d = direct.ok_or("Turn on remote connections first.")?;
        let address = d.listener.local_addr().map_err(error)?;
        let contact = match dial {
            None => Contact::Incoming(d.pairing.wait()?),
            Some((name, address)) => Contact::Dial { name, address },
        };
        Ok(Waiting {
            address,
            contact,
            device: d.device.clone(),
            generation: self.generation,
            closed: d.lifetime.subscribe(),
        })
    }

    /// Checks the device of a pairing of this generation. With `pairing`, it
    /// saves its grant, which stays unconfirmed until the other engine saved
    /// its own.
    fn check_pairing(
        &mut self,
        generation: Uuid,
        entry: Entry,
        pairing: Option<Uuid>,
        direct: Option<&DirectListener>,
    ) -> Result<(), String> {
        self.managed_only()?;
        if self.generation != generation || direct.is_none() {
            return Err(EXPIRED.into());
        }
        let mut all = entries(direct)?;
        let route = entry.route()?;
        if all.iter().any(|e| e.certificate == entry.certificate)
            || route.is_some_and(|route| taken(&all, None, entry.address, &route))
        {
            return Err(
                "This device or address is already paired. Remove the previous pairing first."
                    .into(),
            );
        }
        if let Some(pairing) = pairing {
            let device = fingerprint(&entry)?;
            all.push(entry);
            save(all, direct)?;
            self.unconfirmed.push(Unconfirmed { pairing, device });
        }
        Ok(())
    }

    /// The settings of remote access and the paired devices.
    fn view(&self, direct: &Option<DirectListener>) -> Result<State, String> {
        let managed = self.file.is_some();
        let devices = entries(direct.as_ref()).and_then(|items| {
            items
                .into_iter()
                .map(|entry| {
                    Ok(PairedDevice {
                        client_only: entry.client_only,
                        id: fingerprint(&entry)?,
                        address: entry.route()?.map(|a| a.to_string()),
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
        Ok(State {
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
        })
    }

    // Each pairing settles once: the other engine saved its grant, or the
    // exchange failed. Only an unconfirmed grant of this engine goes. After
    // a handover there is none, and the pairing has expired.
    fn settle(
        &mut self,
        pairing: Uuid,
        saved: bool,
        direct: Option<&DirectListener>,
    ) -> Result<(), String> {
        let Some(index) = self.unconfirmed.iter().position(|g| g.pairing == pairing) else {
            return if saved { Err(EXPIRED.into()) } else { Ok(()) };
        };
        if !saved {
            revoke(&[self.unconfirmed[index].device.as_str()], direct)?;
        }
        self.unconfirmed.remove(index);
        Ok(())
    }

    // Remove every unconfirmed grant, whatever edit it got.
    fn revoke_unconfirmed(&mut self, direct: Option<&DirectListener>) -> Result<(), String> {
        let devices: Vec<&str> = self.unconfirmed.iter().map(|g| g.device.as_str()).collect();
        revoke(&devices, direct)?;
        self.unconfirmed.clear();
        Ok(())
    }
}

/// Gives the paired device `id` the return address that its owner entered.
/// The trust file keeps the IP, and a name goes with it (`routes`).
fn set_route(
    all: &mut [Entry],
    id: &str,
    socket: SocketAddr,
    name: Option<DirectAddress>,
) -> Result<(), String> {
    let index = all
        .iter()
        .position(|e| fingerprint(e).is_ok_and(|f| f == id))
        .ok_or("Device not found.")?;
    if all[index].client_only {
        return Err("A client device has no return address.".into());
    }
    let ip = DirectAddress::try_from(socket)?;
    let route = name.clone().unwrap_or(ip);
    if taken(all, Some(index), Some(socket), &route) {
        return Err("Another paired device uses this address.".into());
    }
    all[index].address = Some(socket);
    all[index].name_route = name;
    Ok(())
}

/// Whether a device other than the one at `skip` has this IP or this
/// route. The Pager workers are keyed by route, so two devices never share
/// one, also when a name now resolves to the IP of another.
fn taken(
    all: &[Entry],
    skip: Option<usize>,
    socket: Option<SocketAddr>,
    route: &DirectAddress,
) -> bool {
    all.iter().enumerate().any(|(i, e)| {
        Some(i) != skip
            && ((socket.is_some() && e.address == socket)
                || e.route().ok().flatten().as_ref() == Some(route))
    })
}

/// The IP and, for a host name, the name of an address that the owner
/// entered. A name resolves now, so that the trust file, which an earlier
/// engine of this profile also reads, keeps an IP of it.
async fn resolve_route(text: &str) -> Result<(SocketAddr, Option<DirectAddress>), String> {
    let text = text.trim();
    let route = direct_address(text.strip_prefix("wss://").unwrap_or(text))
        .map_err(|error| error.message)?;
    if let Some(socket) = route.socket() {
        return Ok((socket, None));
    }
    let found = timeout(Duration::from_secs(5), route.lookup())
        .await
        .map_err(|_| format!("Cannot find {route} in time."))?
        .map_err(|e| format!("Cannot find {route}. {e}"))?;
    Ok((found[0], Some(route)))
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
    save_with(all, direct, |path, all| Trust::write(path, all))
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
    let _file = locks::lock(&d.file);
    let next = locks::lock(&d.trust).next(all.clone(), &d.device)?;
    write(&path, &all)?;
    *locks::lock(&d.trust) = next;
    Ok(())
}

/// Sends the change that `change` makes with the sender of its answer to the
/// manager, and waits for the answer.
async fn ask<T>(tx: &Sender, change: impl FnOnce(Reply<T>) -> Change) -> Result<T, String> {
    let (reply, receive) = oneshot::channel();
    tx.send(Command(change(reply))).await.map_err(|_| STOPPED)?;
    receive.await.map_err(|_| STOPPED)?
}

/// Makes a change of what this computer shares on the primary engine, in
/// the order of its handovers. A secondary engine refuses it.
pub(crate) async fn on_owner(tx: &Sender, change: SharingChange) -> Result<(), String> {
    ask(tx, |reply| Change::Sharing { change, reply }).await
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
    dial: Option<(String, DirectAddress)>,
) -> Result<(), String> {
    let Waiting {
        contact,
        device,
        generation,
        mut closed,
        address,
    } = ask(tx, |reply| Change::Begin { dial, reply }).await?;
    let establish = async {
        let handshake = Duration::from_secs(10);
        let (mut connection, alias) = match contact {
            Contact::Incoming(incoming) => {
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
            Contact::Dial {
                name,
                address: remote,
            } => {
                if name.trim().is_empty() || name.chars().count() > 64 {
                    return Err("Use a name of 1 to 64 characters.".to_string());
                }
                (timeout(handshake,pairing::Pair::dial(&device,address,remote)).await.map_err(|_|"Cannot connect. Check the address and open pairing on the other device.")??,Some(name.trim().to_string()))
            }
        };
        let mut entry = Entry {
            client_only: connection.prompt.client_only,
            name: alias.unwrap_or_else(|| connection.prompt.address.clone()),
            certificate: connection.peer.clone(),
            permissions: Permissions::default(),
            address: connection.address,
            name_route: connection.route.clone(),
        };
        let checked = entry.clone();
        ask(tx, |reply| Change::Check {
            generation,
            entry: checked,
            reply,
        })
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
    ask(tx, |reply| Change::Pair {
        generation,
        pairing,
        entry,
        reply,
    })
    .await?;
    let result = tokio::select! {
        biased;
        _=closed.changed()=>Err(EXPIRED.to_string()),
        result=timeout(Duration::from_secs(5),connection.saved())=>result.unwrap_or_else(|_|Err(EXPIRED.into())),
    };
    let saved = result.is_ok();
    ask(tx, |reply| Change::Settle {
        pairing,
        saved,
        reply,
    })
    .await?;
    result
}
pub(crate) async fn serve<S: AsyncRead + AsyncWrite + Unpin>(
    mut ws: WebSocketStream<S>,
    tx: &Sender,
    mail: &Arc<impl MailHandover>,
    sharing: (&Arc<vvorkflow_engine::Engine>, &crate::sharing::Remotes),
) {
    match timeout(Duration::from_secs(5), read(&mut ws)).await {
        Ok(Ok(Local::Handover(claim))) => {
            let deadline = tokio::time::Instant::now() + primary::DEADLINE;
            let Ok(handed) = ask(tx, |reply| Change::Handover { claim, reply }).await else {
                return;
            };
            let transfer = matches!(handed, Handed::Transfer(..));
            let result = tokio::time::timeout_at(deadline, async {
                match handed {
                    Handed::Released(listening) => send(&mut ws, &listening).await?,
                    Handed::Hosts(grants) => send(&mut ws, &grants).await?,
                    Handed::Transfer(snapshot, grants) => {
                        ws.send(Message::text(snapshot)).await.map_err(error)?;
                        send(&mut ws, &grants).await?
                    }
                }
                read::<_, bool>(&mut ws).await
            })
            .await;
            let accepted = matches!(result, Ok(Ok(true)));
            let finish = |reply| Change::Finish {
                success: accepted,
                reply,
            };
            if ask(tx, finish).await.is_ok() && transfer && accepted {
                let _ = send(&mut ws, &true).await;
            }
        }
        Ok(Ok(Local::Sharing(action))) => {
            let (engine, remotes) = sharing;
            let result = crate::sharing::apply(engine, remotes, tx, action).await;
            let _ = send(&mut ws, &result).await;
        }
        Ok(Ok(Local::Settings(action))) => {
            let discover = matches!(action, Action::Read);
            let setting = match action {
                Action::Read => Ok(Setting::Read),
                Action::Bind { address } => Ok(Setting::Bind { address }),
                Action::Forget { id } => Ok(Setting::Forget { id }),
                Action::Update { id, permissions } => Ok(Setting::Update { id, permissions }),
                Action::Route { id, address } => resolve_route(&address)
                    .await
                    .map(|(socket, name)| Setting::Route { id, socket, name }),
            };
            let mut result = match setting {
                Ok(setting) => ask(tx, |reply| Change::Settings { setting, reply }).await,
                Err(e) => Err(e),
            };
            if let Ok(state) = &mut result {
                state.mail = Some(mail.connection_status(discover).await);
            }
            let _ = send(&mut ws, &result).await;
        }
        Ok(Ok(Local::Listen)) => {
            let result = pair_device(&mut ws, tx, None).await;
            let _ = send(&mut ws, &result).await;
        }
        Ok(Ok(Local::Dial { name, address })) => {
            let result = pair_device(&mut ws, tx, Some((name, address))).await;
            let _ = send(&mut ws, &result).await;
        }
        _ => {}
    }
}

/// The local engine does not run or does not answer in time
/// (`unavailable`).
fn stopped() -> EngineError {
    EngineError::unavailable(STOPPED)
}

async fn connect(
    endpoint: &Endpoint,
    action: Local,
) -> Result<WebSocketStream<ClientStream>, EngineError> {
    let stream = endpoint.connect().await.map_err(|_| stopped())?;
    let config = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(Some(crate::MAX_MESSAGE))
        .max_frame_size(Some(crate::MAX_MESSAGE));
    let (mut ws, _) = tokio_tungstenite::client_async_with_config(
        format!("ws://localhost{PATH}"),
        stream,
        Some(config),
    )
    .await
    .map_err(|e| EngineError::failed(e.to_string()))?;
    send(&mut ws, &action).await.map_err(EngineError::failed)?;
    Ok(ws)
}

/// The next answer of the local engine. The local access wire carries a
/// refusal as text, which gives `failedPrecondition`, as does a connection
/// that closes or a message that does not decode.
async fn answer<T: DeserializeOwned>(
    ws: &mut WebSocketStream<ClientStream>,
) -> Result<T, EngineError> {
    read::<_, Result<T, String>>(ws)
        .await
        .map_err(EngineError::failed)?
        .map_err(EngineError::failed)
}

pub async fn settings(endpoint: &Endpoint, action: Action) -> Result<State, EngineError> {
    timeout(Duration::from_secs(12), async {
        let mut ws = connect(endpoint, Local::Settings(action)).await?;
        answer(&mut ws).await
    })
    .await
    .map_err(|_| stopped())?
}
/// Changes or reads what the local engine shares with the other devices.
pub async fn sharing(
    endpoint: &Endpoint,
    action: SharingAction,
) -> Result<SharingState, EngineError> {
    timeout(Duration::from_secs(30), async {
        let mut ws = connect(endpoint, Local::Sharing(action)).await?;
        answer(&mut ws).await
    })
    .await
    .map_err(|_| stopped())?
}
pub async fn receive(endpoint: &Endpoint, review: Review) -> Result<(), EngineError> {
    review_pair(endpoint, Local::Listen, review).await
}

pub async fn pair(
    endpoint: &Endpoint,
    name: String,
    address: &str,
    review: Review,
) -> Result<(), EngineError> {
    let address = direct_address(address.strip_prefix("wss://").unwrap_or(address))?;
    review_pair(endpoint, Local::Dial { name, address }, review).await
}

async fn review_pair(
    endpoint: &Endpoint,
    action: Local,
    review: Review,
) -> Result<(), EngineError> {
    let mut ws = connect(endpoint, action).await?;
    let prompt = answer::<Prompt>(&mut ws).await?;
    let permissions = tokio::select! {
        value=review.confirm(prompt)=>value.map_err(EngineError::failed)?,
        refused=answer::<()>(&mut ws)=>return refused,
    };
    send(&mut ws, &permissions)
        .await
        .map_err(EngineError::failed)?;
    answer(&mut ws).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::direct::{Permission, Permissions, Reading};
    use notify::Watcher;
    use tokio::net::TcpListener;
    use vvorkflow_protocol::ErrorCode;

    #[tokio::test]
    async fn a_local_engine_that_does_not_listen_is_unavailable() {
        let folder = tempfile::tempdir().unwrap();
        let endpoint = Endpoint::in_folder(folder.path().join("run"));
        let Err(read) = settings(&endpoint, Action::Read).await else {
            panic!("an engine answered");
        };
        assert_eq!(read.code, ErrorCode::Unavailable);
        assert_eq!(read.message, STOPPED);
        let Err(shared) = sharing(&endpoint, SharingAction::ReadSharing).await else {
            panic!("an engine answered");
        };
        assert_eq!(shared.code, ErrorCode::Unavailable);
    }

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
            name_route: None,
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

    fn device(name: &str, address: Option<&str>, client_only: bool) -> Entry {
        Entry {
            client_only,
            name: name.into(),
            certificate: Device::generate().unwrap().certificate().into(),
            address: address.map(|a| a.parse().unwrap()),
            permissions: Permissions([Permission::Read].into()),
            name_route: None,
        }
    }

    fn named(entry: &mut Entry, name: &str) {
        entry.name_route = Some(direct_address(name).unwrap());
    }

    fn shown(trust: &Path) -> Vec<Option<String>> {
        Trust::entries(trust)
            .unwrap()
            .iter()
            .map(|e| e.route().unwrap().map(|r| r.to_string()))
            .collect()
    }

    // The trust entry of 0.17.0, which refuses each unknown field. An
    // earlier engine of the same profile reads the file while its sessions
    // last (`docs/architecture/engine.md`, "Engine versions").
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    #[allow(dead_code)]
    struct EarlierEntry {
        #[serde(default, rename = "clientOnly")]
        client_only: bool,
        #[serde(default)]
        name: String,
        certificate: String,
        #[serde(default)]
        address: Option<SocketAddr>,
        permissions: Permissions,
    }

    #[test]
    fn a_host_name_stays_out_of_the_trust_file_that_an_earlier_engine_reads() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        let mut all = vec![
            device("named", Some("100.64.0.2:7879"), false),
            device("ip", Some("100.64.0.3:7879"), false),
            device("phone", None, true),
        ];
        named(&mut all[0], "build-box:7879");
        Trust::write(&trust, &all).unwrap();
        let earlier: Vec<EarlierEntry> =
            serde_json::from_slice(&std::fs::read(&trust).unwrap()).unwrap();
        let addresses: Vec<_> = earlier.iter().map(|e| e.address).collect();
        assert_eq!(
            addresses,
            [
                Some("100.64.0.2:7879".parse().unwrap()),
                Some("100.64.0.3:7879".parse().unwrap()),
                None
            ]
        );
        assert_eq!(
            shown(&trust),
            [
                Some("build-box:7879".to_string()),
                Some("100.64.0.3:7879".to_string()),
                None
            ]
        );
        // Without the name, the routes file keeps no binding of the device.
        all[0].name_route = None;
        Trust::write(&trust, &all).unwrap();
        assert!(routes::load(&trust).unwrap().is_empty());
        assert_eq!(shown(&trust)[0].as_deref(), Some("100.64.0.2:7879"));
    }

    /// Makes the first `steps` writes of the save of `next`, as a save that
    /// stops there, and gives the number of writes of the whole save.
    fn stop_after(trust: &Path, next: &[Entry], steps: usize) -> usize {
        let current = Trust::entries(trust).unwrap();
        let disk = routes::load(trust).unwrap();
        let plan = routes::plan(Some(&current), &disk, next).unwrap();
        let mut done = 0;
        let _ = plan.run(|step| {
            if done == steps {
                return Err("stopped".into());
            }
            done += 1;
            match step {
                routes::Step::Routes(names) => routes::store(trust, names),
                routes::Step::Trust => write(trust, &next),
            }
        });
        plan.writes()
    }

    fn committed(trust: &Path, first: &str) -> Vec<Entry> {
        let mut all = vec![device("box", Some("127.0.0.1:7879"), false)];
        named(&mut all[0], first);
        Trust::write(trust, &all).unwrap();
        all
    }

    /// The first save makes the trust file, also with no grant, because
    /// the listener reads it.
    #[test]
    fn the_first_save_makes_the_trust_file_also_with_no_grant() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        Trust::write(&trust, &[]).unwrap();
        assert!(Trust::entries(&trust).unwrap().is_empty());
        assert!(!routes::path(&trust).exists());
    }

    #[test]
    fn a_new_name_of_the_same_ip_commits_with_one_write() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        let mut all = committed(&trust, "first:7879");
        named(&mut all[0], "second:7879");
        assert_eq!(stop_after(&trust, &all, 0), 1);
        assert_eq!(shown(&trust), [Some("first:7879".to_string())]);
        stop_after(&trust, &all, 1);
        assert_eq!(shown(&trust), [Some("second:7879".to_string())]);
    }

    #[test]
    fn a_literal_of_the_same_ip_drops_the_name_only_at_its_commit() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        let mut all = committed(&trust, "first:7879");
        all[0].name_route = None;
        assert_eq!(stop_after(&trust, &all, 0), 1);
        assert_eq!(shown(&trust), [Some("first:7879".to_string())]);
        stop_after(&trust, &all, 1);
        assert_eq!(shown(&trust), [Some("127.0.0.1:7879".to_string())]);
    }

    #[test]
    fn interrupted_edits_never_drop_the_name_in_force() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        let all = committed(&trust, "first:7879");
        for port in 8000..8006 {
            let mut edited = all.clone();
            edited[0].address = Some(format!("127.0.0.1:{port}").parse().unwrap());
            named(&mut edited[0], &format!("second:{port}"));
            stop_after(&trust, &edited, 1);
            assert_eq!(shown(&trust), [Some("first:7879".to_string())], "{port}");
            // The staged file has the binding in force and the new one only.
            let staged = routes::load(&trust).unwrap();
            assert_eq!(staged.values().map(Vec::len).sum::<usize>(), 2);
        }
    }

    #[test]
    fn a_save_stopped_at_any_write_gives_the_old_or_the_new_state() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        let other = device("other", Some("127.0.0.1:7880"), false);
        let mut all = committed(&trust, "first:7879");
        all.push(other.clone());
        Trust::write(&trust, &all).unwrap();
        let old = shown(&trust);
        // A new IP with a new name: in force once the trust file has it.
        let mut edited = all.clone();
        edited[0].address = Some("127.0.0.1:8000".parse().unwrap());
        named(&mut edited[0], "second:8000");
        let new = vec![Some("second:8000".to_string()), old[1].clone()];
        for steps in 0..=3 {
            Trust::write(&trust, &all).unwrap();
            assert_eq!(stop_after(&trust, &edited, steps), 3);
            let state = shown(&trust);
            assert_eq!(
                state,
                if steps < 2 { old.clone() } else { new.clone() },
                "{steps}"
            );
        }
        // A removal: the trust file first, and then the cleanup of the
        // name that no entry uses.
        for steps in 0..=2 {
            Trust::write(&trust, &all).unwrap();
            assert_eq!(stop_after(&trust, std::slice::from_ref(&other), steps), 2);
            let state = shown(&trust);
            let expected = if steps < 1 {
                old.clone()
            } else {
                vec![old[1].clone()]
            };
            assert_eq!(state, expected, "{steps}");
        }
    }

    /// The trust file is the last write that can fail a save of new
    /// grants, so a new name of the same IP goes in force before it.
    #[test]
    fn a_new_name_of_the_same_ip_with_new_grants_comes_before_the_grants() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        let mut all = committed(&trust, "first:7879");
        all[0].permissions = Permissions([Permission::Read, Permission::Mail].into());
        named(&mut all[0], "second:7879");
        assert_eq!(stop_after(&trust, &all, 1), 2);
        assert!(!Trust::entries(&trust).unwrap()[0].permissions.mail());
        assert_eq!(shown(&trust), [Some("second:7879".to_string())]);
        stop_after(&trust, &all, 2);
        assert!(Trust::entries(&trust).unwrap()[0].permissions.mail());
        assert_eq!(shown(&trust), [Some("second:7879".to_string())]);
    }

    /// A name that a save staged and that then stopped before the trust
    /// file never comes back with a later literal of the same IP.
    #[test]
    fn a_name_of_a_stopped_save_never_comes_back_with_a_later_literal() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        let all = vec![device("box", Some("127.0.0.1:7879"), false)];
        Trust::write(&trust, &all).unwrap();
        let mut staged = all.clone();
        staged[0].address = Some("127.0.0.1:8000".parse().unwrap());
        named(&mut staged[0], "second:8000");
        stop_after(&trust, &staged, 1);
        assert_eq!(shown(&trust), [Some("127.0.0.1:7879".to_string())]);
        let mut literal = all.clone();
        literal[0].address = Some("127.0.0.1:8000".parse().unwrap());
        Trust::write(&trust, &literal).unwrap();
        assert_eq!(shown(&trust), [Some("127.0.0.1:8000".to_string())]);
    }

    /// A name that the failed cleanup of a forget left never comes back
    /// when the same device pairs again with a literal of the same IP.
    #[test]
    fn a_name_of_a_failed_cleanup_never_comes_back_with_the_same_device() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        let all = committed(&trust, "first:7879");
        // The forget writes the trust file, and its cleanup stops.
        assert_eq!(stop_after(&trust, &[], 1), 2);
        assert!(Trust::entries(&trust).unwrap().is_empty());
        assert!(!routes::load(&trust).unwrap().is_empty());
        let mut again = all.clone();
        again[0].name_route = None;
        Trust::write(&trust, &again).unwrap();
        assert_eq!(shown(&trust), [Some("127.0.0.1:7879".to_string())]);
    }

    /// A save that fails at any write leaves the old grants, and a save that
    /// returns success has the new ones: a new device after a named one,
    /// as a pairing adds it, a forget, a new IP with a new name, and new
    /// permissions.
    #[test]
    fn a_failed_save_never_leaves_the_new_grants() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        let all = committed(&trust, "first:7879");
        let mut paired = all.clone();
        paired.push(device("other", Some("127.0.0.1:7880"), false));
        let mut moved = all.clone();
        moved[0].address = Some("127.0.0.1:8000".parse().unwrap());
        named(&mut moved[0], "second:8000");
        let mut granted = all.clone();
        granted[0].permissions = Permissions([Permission::Read, Permission::Mail].into());
        let grants = |entries: &[Entry]| serde_json::to_value(entries).unwrap();
        let routes_of = |entries: &[Entry]| -> Vec<Option<String>> {
            entries
                .iter()
                .map(|e| e.route().unwrap().map(|r| r.to_string()))
                .collect()
        };
        for next in [paired, Vec::new(), moved, granted] {
            let disk = routes::load(&trust).unwrap();
            let count = routes::plan(Some(&all), &disk, &next).unwrap().writes();
            for failing in 0..=count {
                Trust::write(&trust, &all).unwrap();
                let before = Trust::entries(&trust).unwrap();
                let disk = routes::load(&trust).unwrap();
                let plan = routes::plan(Some(&before), &disk, &next).unwrap();
                let mut made = 0;
                let result = plan.run(|step| {
                    made += 1;
                    if made - 1 == failing {
                        return Err("the disk is full".into());
                    }
                    match step {
                        routes::Step::Routes(names) => routes::store(&trust, names),
                        routes::Step::Trust => write(&trust, &next),
                    }
                });
                let after = Trust::entries(&trust).unwrap();
                if result.is_err() {
                    assert_eq!(grants(&after), grants(&before), "{failing}");
                    assert_eq!(shown(&trust), routes_of(&before), "{failing}");
                } else {
                    assert_eq!(grants(&after), grants(&next), "{failing}");
                    assert_eq!(shown(&trust), routes_of(&next), "{failing}");
                }
            }
        }
    }

    #[test]
    fn an_unreadable_routes_file_fails_the_read_and_the_save() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        let all = committed(&trust, "first:7879");
        std::fs::write(routes::path(&trust), "not json").unwrap();
        assert!(Trust::entries(&trust).is_err());
        assert!(Trust::write(&trust, &all).is_err());
    }

    #[test]
    fn a_saved_ip_that_cannot_be_a_route_makes_the_trust_file_invalid() {
        let folder = tempfile::tempdir().unwrap();
        let trust = folder.path().join("trusted.json");
        for address in [
            "0.0.0.0:7879",
            "[::ffff:0.0.0.0]:7879",
            "[ff02::1]:7879",
            "127.0.0.1:0",
        ] {
            write(&trust, &vec![device("bad", Some(address), false)]).unwrap();
            let entries = Trust::entries(&trust).unwrap();
            assert!(routes(&entries).is_err(), "{address}");
        }
    }

    #[test]
    fn the_owner_sets_the_address_of_a_paired_device_on_this_computer() {
        let mut all = vec![
            device("box", Some("100.64.0.2:7879"), false),
            device("other", Some("100.64.0.3:7879"), false),
            device("phone", None, true),
        ];
        let id = fingerprint(&all[0]).unwrap();
        let ip: SocketAddr = "100.64.0.9:7879".parse().unwrap();
        let name = direct_address("build-box:7879").unwrap();
        set_route(&mut all, &id, ip, Some(name.clone())).unwrap();
        assert_eq!(
            (all[0].address, all[0].route().unwrap()),
            (Some(ip), Some(name.clone()))
        );
        set_route(&mut all, &id, ip, None).unwrap();
        assert_eq!(all[0].route().unwrap().unwrap().to_string(), ip.to_string());
        let taken = "100.64.0.3:7879".parse().unwrap();
        assert_eq!(
            set_route(&mut all, &id, taken, None).unwrap_err(),
            "Another paired device uses this address."
        );
        // A name of another device is taken too, also with a new IP.
        let other = fingerprint(&all[1]).unwrap();
        set_route(&mut all, &other, taken, Some(name.clone())).unwrap();
        assert!(set_route(&mut all, &id, ip, Some(name)).is_err());
        let wildcard = "0.0.0.0:7879".parse().unwrap();
        assert!(set_route(&mut all, &id, wildcard, None).is_err());
        let phone = fingerprint(&all[2]).unwrap();
        assert!(set_route(&mut all, &phone, ip, None).is_err());
        assert!(set_route(&mut all, "unknown", ip, None).is_err());
        assert_eq!(all[2].address, None);
    }

    #[tokio::test]
    async fn an_entered_address_resolves_a_name_to_an_ip_for_the_trust_file() {
        let (ip, name) = resolve_route(" wss://100.64.0.2:7879 ").await.unwrap();
        assert_eq!((ip, name), ("100.64.0.2:7879".parse().unwrap(), None));
        let (ip, name) = resolve_route("LocalHost:7879").await.unwrap();
        assert!(ip.ip().is_loopback());
        assert_eq!(ip.port(), 7879);
        assert_eq!(name.unwrap().to_string(), "localhost:7879");
        assert!(resolve_route("0.0.0.0:7879").await.is_err());
    }
}
