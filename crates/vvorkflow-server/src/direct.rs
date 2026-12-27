//! Direct WebSockets. Trust an exact device certificate independent of its
//! route. Both sides also check the certificate chain and proof of possession.
#[cfg(feature = "host")]
pub mod access;
mod address;
mod device;
mod pairing;
#[cfg(feature = "host")]
mod permissions;
pub use address::DirectAddress;
#[cfg(feature = "host")]
pub(crate) use address::first_answer;
pub use device::Device;
pub use pairing::{Pair, Prompt};
#[cfg(feature = "host")]
pub use permissions::{Permission, Permissions};

#[cfg(feature = "host")]
use std::collections::HashMap;
use std::net::SocketAddr;
#[cfg(feature = "host")]
use std::path::{Path, PathBuf};
use std::sync::Arc;
#[cfg(feature = "host")]
use std::sync::{Mutex, MutexGuard};
use vvorkflow_protocol::{EngineError, locks};

#[cfg(feature = "host")]
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
#[cfg(feature = "host")]
use sha2::{Digest, Sha256};
#[cfg(feature = "host")]
use tokio::net::TcpListener;
use tokio::net::TcpStream;
#[cfg(feature = "host")]
use tokio::sync::watch;
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::{
    ClientConfig, RootCertStore, pki_types::CertificateDer, version::TLS13,
};
#[cfg(feature = "host")]
use tokio_rustls::{
    TlsAcceptor,
    rustls::{ServerConfig, server::WebPkiClientVerifier},
};

const MAIL_LABEL: &[u8] = b"EXPORTER-vvorkflow-mail-v1";

/// The route to another engine (`DirectAddress`). Refuses a text that is no
/// route (`invalidArgument`).
pub fn direct_address(value: &str) -> Result<DirectAddress, EngineError> {
    value.parse().map_err(EngineError::invalid)
}

/// The address of a listener: one IP of this computer and a port.
pub fn listen_address(value: &str) -> Result<SocketAddr, String> {
    value
        .parse::<SocketAddr>()
        .ok()
        .filter(|a| {
            let ip = a.ip().to_canonical();
            !ip.is_unspecified() && !ip.is_multicast() && a.port() != 0
        })
        .ok_or_else(|| "Choose a specific IP address and port, such as 100.64.0.2:7879.".into())
}

fn certificate(text: &str, roots: &mut RootCertStore) -> Result<CertificateDer<'static>, String> {
    let der = device::decode(text)?;
    roots
        .add(der.clone())
        .map_err(|_| "Invalid device certificate.")?;
    Ok(der)
}

/// Refuses a text that is not a device certificate (`invalidArgument`).
pub fn validate_certificate(text: &str) -> Result<(), EngineError> {
    certificate(text, &mut RootCertStore::empty())
        .map(|_| ())
        .map_err(EngineError::invalid)
}

/// Why a connection to a paired engine did not open.
#[derive(Debug)]
pub(crate) enum ConnectFailure {
    /// The network did not lead to the engine: the lookup, the connection
    /// or the TLS stream failed, and a later try can succeed.
    Unreachable(String),
    /// The engine answered, but not as the pinned engine: its certificate
    /// changed, or the TLS handshake refused.
    Refused(String),
}

impl From<ConnectFailure> for String {
    fn from(failure: ConnectFailure) -> String {
        match failure {
            ConnectFailure::Unreachable(text) | ConnectFailure::Refused(text) => text,
        }
    }
}

#[derive(Clone)]
pub struct DirectClient {
    address: DirectAddress,
    // The addresses of one lookup that a caller already checked, for the
    // next connection only. Each later connection looks the name up again.
    primed: Arc<std::sync::Mutex<Option<Vec<SocketAddr>>>>,
    expected: CertificateDer<'static>,
    tls: TlsConnector,
}

impl DirectClient {
    /// The client of the engine at `address` with the certificate `peer`.
    /// The device and the certificate were checked when they were saved, so
    /// a failure is `failedPrecondition`.
    pub fn new(device: &Device, address: DirectAddress, peer: &str) -> Result<Self, EngineError> {
        let mut roots = RootCertStore::empty();
        let expected = certificate(peer, &mut roots).map_err(EngineError::failed)?;
        let config = ClientConfig::builder_with_protocol_versions(&[&TLS13])
            .with_root_certificates(roots)
            .with_client_auth_cert(
                device.chain().map_err(EngineError::failed)?,
                device.key().map_err(EngineError::failed)?,
            )
            .map_err(|error| EngineError::failed(error.to_string()))?;
        Ok(Self {
            address,
            primed: Arc::default(),
            expected,
            tls: TlsConnector::from(Arc::new(config)),
        })
    }

    pub fn address(&self) -> &DirectAddress {
        &self.address
    }

    /// Gives the next connection these addresses of this route, from a
    /// lookup that the caller made and checked, so that the check and the
    /// connection use one answer.
    pub fn prime(&self, addresses: Vec<SocketAddr>) {
        *locks::lock(&self.primed) = Some(addresses);
    }

    pub(crate) async fn connect(
        &self,
    ) -> Result<(tokio_rustls::client::TlsStream<TcpStream>, [u8; 32]), ConnectFailure> {
        let primed = locks::lock(&self.primed).take();
        let addresses = match primed {
            Some(addresses) => addresses,
            None => self
                .address
                .lookup()
                .await
                .map_err(ConnectFailure::Unreachable)?,
        };
        let stream = address::connect_to(addresses)
            .await
            .map_err(ConnectFailure::Unreachable)?;
        self.handshake(stream, MAIL_LABEL).await
    }

    async fn handshake(
        &self,
        stream: TcpStream,
        label: &[u8],
    ) -> Result<(tokio_rustls::client::TlsStream<TcpStream>, [u8; 32]), ConnectFailure> {
        let _ = stream.set_nodelay(true);
        let stream = self
            .tls
            .connect(device::NAME.try_into().unwrap(), stream)
            .await
            .map_err(|e| {
                // rustls gives each refusal of the handshake as invalid
                // data; another error is the network.
                if e.kind() == std::io::ErrorKind::InvalidData {
                    ConnectFailure::Refused(e.to_string())
                } else {
                    ConnectFailure::Unreachable(e.to_string())
                }
            })?;
        let session = stream.get_ref().1;
        if session.peer_certificates().and_then(|chain| chain.first()) != Some(&self.expected) {
            return Err(ConnectFailure::Refused(
                "The engine certificate changed.".into(),
            ));
        }
        let key = session
            .export_keying_material([0; 32], label, None)
            .map_err(|e| ConnectFailure::Refused(e.to_string()))?;
        Ok((stream, key))
    }
}

#[cfg(feature = "host")]
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Entry {
    #[serde(
        default,
        rename = "clientOnly",
        skip_serializing_if = "std::ops::Not::not"
    )]
    client_only: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    name: String,
    certificate: String,
    // Legacy grants and mobile clients have no return endpoint. The file
    // keeps an IP, so an earlier engine of the same profile reads it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    address: Option<SocketAddr>,
    permissions: Permissions,
    /// A host name for the return endpoint, which the routes file keeps
    /// beside the trust file (`routes`).
    #[serde(skip)]
    name_route: Option<DirectAddress>,
}

#[cfg(feature = "host")]
impl Entry {
    /// The return endpoint: the host name, or else the IP. A saved IP that
    /// cannot be a route makes the trust file invalid, as before.
    fn route(&self) -> Result<Option<DirectAddress>, String> {
        let Some(socket) = self.address else {
            return Ok(None);
        };
        let ip = DirectAddress::try_from(socket)?;
        Ok(Some(self.name_route.clone().unwrap_or(ip)))
    }
}

/// The host names of the return endpoints, in `routes.json` beside the trust
/// file. An earlier engine refuses each unknown field of the trust file, so a
/// name stays out of it, and the trust file keeps an IP of the same endpoint.
/// Each name is bound to the device and to its exact IP: it counts only while
/// the trust file has the same device with the same IP.
///
/// A save is a [`Plan`] of atomic writes. A save fails only before the
/// trust file changes, and each prefix of it leaves a state that the trust
/// file and the routes file agree on.
#[cfg(feature = "host")]
mod routes {
    use super::*;
    use std::collections::BTreeMap;

    #[derive(Clone, PartialEq, Serialize, Deserialize)]
    pub(super) struct Binding {
        address: SocketAddr,
        name: DirectAddress,
    }

    /// The bindings of each device fingerprint.
    pub(super) type Names = BTreeMap<String, Vec<Binding>>;

    pub(super) fn path(trust: &Path) -> PathBuf {
        trust.with_file_name("routes.json")
    }

    /// The bindings in the routes file. A file that cannot be read is an
    /// error, never an empty map.
    pub(super) fn load(trust: &Path) -> Result<Names, String> {
        let file = path(trust);
        match std::fs::read(&file) {
            Ok(data) => serde_json::from_slice(&data)
                .map_err(|e| format!("Cannot read {}: {e}", file.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Names::new()),
            Err(e) => Err(format!("Cannot read {}: {e}", file.display())),
        }
    }

    /// The entries of a trust file with the names that are bound to their
    /// exact IPs.
    pub(super) fn read(trust: &Path, mut entries: Vec<Entry>) -> Result<Vec<Entry>, String> {
        let names = load(trust)?;
        if names.is_empty() {
            return Ok(entries);
        }
        for entry in &mut entries {
            let Some(address) = entry.address else {
                continue;
            };
            entry.name_route = names
                .get(&access::fingerprint(entry)?)
                .and_then(|bound| bound.iter().find(|b| b.address == address))
                .map(|b| b.name.clone());
        }
        Ok(entries)
    }

    /// The binding of each entry that has a name and an IP.
    fn bindings(entries: &[Entry]) -> Result<Names, String> {
        let mut names = Names::new();
        for entry in entries {
            if let (Some(name), Some(address)) = (&entry.name_route, entry.address) {
                names.insert(
                    access::fingerprint(entry)?,
                    vec![Binding {
                        address,
                        name: name.clone(),
                    }],
                );
            }
        }
        Ok(names)
    }

    /// The writes of one save, in order.
    /// One write of a save.
    pub(super) enum Step<'a> {
        Routes(&'a Names),
        Trust,
    }

    /// The writes of a save. A save that changes the grants makes the trust
    /// file its last write that can fail it: before it, one write of the
    /// routes file puts each name of the new entries in force, and keeps
    /// each name of the old entries, so that the old trust and the new trust
    /// both read their names. After it, one more write drops the names that
    /// no entry uses any longer; that write cannot fail the save, because a
    /// name counts only for the same device with the same IP. A save that
    /// keeps the trust file is one write of the routes file, or none.
    pub(super) struct Plan {
        steps: Vec<Option<Names>>,
        cleanup: Option<Names>,
    }

    impl Plan {
        /// The number of writes, the cleanup included.
        #[cfg(test)]
        pub(super) fn writes(&self) -> usize {
            self.steps.len() + usize::from(self.cleanup.is_some())
        }

        /// Makes each write in order with `write`, and stops at the first
        /// one that fails. A cleanup that fails leaves the saved state.
        pub(super) fn run(
            &self,
            mut write: impl FnMut(Step<'_>) -> Result<(), String>,
        ) -> Result<(), String> {
            for step in &self.steps {
                write(step.as_ref().map_or(Step::Trust, Step::Routes))?;
            }
            if let Some(cleanup) = &self.cleanup {
                let _ = write(Step::Routes(cleanup));
            }
            Ok(())
        }
    }

    /// The plan to go from the saved entries `current`, with the names in
    /// force, to `next`. `disk` is the whole routes file: also a name that
    /// no entry uses now, which a stopped save or a failed cleanup left, and
    /// which a new trust file could put in force again; so the routes file
    /// that the trust file meets is always the staged one. With no trust
    /// file yet (`None`), the save writes it, also with no grant, because
    /// the listener reads it.
    pub(super) fn plan(
        current: Option<&[Entry]>,
        disk: &Names,
        next: &[Entry],
    ) -> Result<Plan, String> {
        let names = bindings(next)?;
        let Some(current) = current else {
            let mut steps = Vec::new();
            if &names != disk {
                steps.push(Some(names));
            }
            steps.push(None);
            return Ok(Plan {
                steps,
                cleanup: None,
            });
        };
        let in_force = bindings(current)?;
        let same = serde_json::to_value(current).map_err(|e| e.to_string())?
            == serde_json::to_value(next).map_err(|e| e.to_string())?;
        if same {
            // A change of names only: one write, which can fail the save.
            return Ok(Plan {
                steps: if names == in_force {
                    Vec::new()
                } else {
                    vec![Some(names)]
                },
                cleanup: None,
            });
        }
        // The names in force, without each one whose device keeps its IP
        // with no name or a new name, and then each name of the new entries.
        let mut staged = in_force.clone();
        for entry in next {
            let Some(address) = entry.address else {
                continue;
            };
            if let Some(list) = staged.get_mut(&access::fingerprint(entry)?) {
                list.retain(|binding| binding.address != address);
            }
        }
        staged.retain(|_, list| !list.is_empty());
        for (device, bound) in &names {
            staged
                .entry(device.clone())
                .or_default()
                .extend(bound.iter().cloned());
        }
        let mut steps = Vec::new();
        if staged != in_force || &staged != disk {
            steps.push(Some(staged.clone()));
        }
        steps.push(None);
        Ok(Plan {
            steps,
            cleanup: (staged != names).then_some(names),
        })
    }

    pub(super) fn store(trust: &Path, names: &Names) -> Result<(), String> {
        let file = path(trust);
        if names.is_empty() && !file.try_exists().map_err(|e| e.to_string())? {
            return Ok(());
        }
        access::write(&file, names)
    }
}

#[cfg(feature = "host")]
struct Grant {
    route: Option<DirectAddress>,
    permissions: Permissions,
    // Removal closes the channel, even if the same device is added back.
    active: watch::Sender<()>,
}

#[cfg(feature = "host")]
#[derive(Default)]
struct Trust {
    tls: Option<TlsAcceptor>,
    grants: HashMap<CertificateDer<'static>, Grant>,
    peers: Vec<access::Peer>,
}

// The trust lock guards memory only. A handshake takes it, so a read or a
// write of the trust file happens outside it, and the lock is held only to
// build the next trust from the current one and to put it in place. The
// file lock of the listener covers each read or write of the file and the
// swap that follows it. The swaps then happen in the order of the file, so
// the trust of an earlier read never replaces the trust of a later write.
// The file lock also keeps Windows from refusing to replace a file that
// another handle reads.
#[cfg(feature = "host")]
impl Trust {
    /// The grants of a trust file, with the names of their routes.
    fn entries(path: &Path) -> Result<Vec<Entry>, String> {
        let data =
            std::fs::read(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
        routes::read(
            path,
            serde_json::from_slice(&data).map_err(|e| e.to_string())?,
        )
    }

    /// Writes the grants of a trust file and the names of their routes, by
    /// the plan from the saved state (`routes`).
    fn write(path: &Path, entries: &[Entry]) -> Result<(), String> {
        let current = match path.try_exists() {
            Ok(true) => Some(Self::entries(path)?),
            Ok(false) => None,
            Err(e) => return Err(format!("Cannot read {}: {e}", path.display())),
        };
        let disk = routes::load(path)?;
        routes::plan(current.as_deref(), &disk, entries)?.run(|step| match step {
            routes::Step::Routes(names) => routes::store(path, names),
            routes::Step::Trust => access::write(path, &entries),
        })
    }
    /// The trust of `entries`. A grant that does not change keeps its state.
    fn next(&self, entries: Vec<Entry>, device: &Device) -> Result<Self, String> {
        if entries.is_empty() {
            return Ok(Self::default());
        }
        self.build(entries, device)
    }
    fn build(&self, entries: Vec<Entry>, device: &Device) -> Result<Self, String> {
        let peers = access::routes(&entries)?;
        let mut roots = RootCertStore::empty();
        let mut grants = HashMap::new();
        for entry in entries {
            if entry.client_only {
                entry.permissions.check_client()?;
                if entry.address.is_some() {
                    return Err("A client cannot have a return address.".into());
                }
            }
            let route = entry.route()?;
            let Entry {
                certificate: text,
                permissions,
                ..
            } = entry;
            let der = certificate(&text, &mut roots)?;
            if grants.contains_key(&der) || (permissions.is_empty() && route.is_none()) {
                return Err(
                    "Check for duplicate devices and empty grants without a return address.".into(),
                );
            }
            let active = self
                .grants
                .get(&der)
                .filter(|old| old.permissions == permissions && old.route == route)
                .map(|old| old.active.clone())
                .unwrap_or_else(|| watch::channel(()).0);
            grants.insert(
                der,
                Grant {
                    route,
                    permissions,
                    active,
                },
            );
        }
        let verifier = WebPkiClientVerifier::builder(Arc::new(roots))
            .build()
            .map_err(|e| e.to_string())?;
        let config = ServerConfig::builder_with_protocol_versions(&[&TLS13])
            .with_client_cert_verifier(verifier)
            .with_single_cert(device.chain()?, device.key()?)
            .map_err(|e| e.to_string())?;
        Ok(Self {
            tls: Some(TlsAcceptor::from(Arc::new(config))),
            grants,
            peers,
        })
    }
}

/// A read of the trust file, which `put` turns into the trust of the listener.
/// It holds the file lock until its trust is in place (`Trust`).
#[cfg(feature = "host")]
struct Reading<'a> {
    entries: Result<Vec<Entry>, String>,
    _file: MutexGuard<'a, ()>,
}

#[cfg(feature = "host")]
impl<'a> Reading<'a> {
    /// Reads `path` with `read` under the file lock.
    fn new(
        file: &'a Mutex<()>,
        path: &Path,
        read: impl FnOnce(&Path) -> Result<Vec<Entry>, String>,
    ) -> Self {
        let _file = locks::lock(file);
        Self {
            entries: read(path),
            _file,
        }
    }

    /// Puts the trust of the read in place. A file that is not valid gives the
    /// default trust, which refuses every device.
    fn put(self, trust: &Mutex<Trust>, device: &Device) -> Result<(), String> {
        let mut current = locks::lock(trust);
        let next = self
            .entries
            .and_then(|entries| current.next(entries, device));
        match next {
            Ok(next) => {
                *current = next;
                Ok(())
            }
            Err(e) => {
                *current = Trust::default();
                Err(e)
            }
        }
    }
}

#[cfg(feature = "host")]
pub struct DirectListener {
    listener: TcpListener,
    trust: Arc<Mutex<Trust>>,
    // The listener reads its grants from this file and never from another.
    path: PathBuf,
    /// Orders the reads and the writes of `path` (`Trust`).
    file: Arc<Mutex<()>>,
    pub(crate) device: Arc<Device>,
    _watch: RecommendedWatcher,
    changed: Arc<tokio::sync::Notify>,
    pairing: pairing::Slot,
    lifetime: watch::Sender<()>,
}

#[cfg(feature = "host")]
impl DirectListener {
    pub async fn from_env(projects: &Path) -> Result<Option<Self>, String> {
        let Some(address) = std::env::var_os("VVORKFLOW_DIRECT_ADDR").filter(|v| !v.is_empty())
        else {
            return Ok(None);
        };
        let address = listen_address(&address.to_string_lossy())?;
        Self::open(projects, address, false).await.map(Some)
    }

    async fn open(projects: &Path, address: SocketAddr, initialize: bool) -> Result<Self, String> {
        let listener = TcpListener::bind(address)
            .await
            .map_err(|e| format!("Cannot listen on {address}: {e}"))?;
        Self::from_bound(projects, listener, initialize)
    }

    fn from_bound(
        projects: &Path,
        listener: TcpListener,
        initialize: bool,
    ) -> Result<Self, String> {
        let path = Device::trust_path()?;
        let folder = vvorkflow_engine::RealPath::resolve(path.parent().unwrap())
            .map_err(|e| e.to_string())?;
        let root = vvorkflow_engine::RealPath::resolve(projects).map_err(|e| e.to_string())?;
        if folder.starts_with(&root) || root.starts_with(&folder) {
            return Err("Keep the device configuration outside the projects root.".into());
        }
        if initialize && !path.try_exists().map_err(|e| e.to_string())? {
            Trust::write(&path, &[])?;
        }
        Self::new(
            listener,
            Device::load().map_err(|error| error.message)?,
            path,
        )
    }

    pub fn new(listener: TcpListener, device: Device, path: PathBuf) -> Result<Self, String> {
        let trust = Arc::new(Mutex::new(Trust::default()));
        let file = Arc::new(Mutex::new(()));
        let folder = path.parent().ok_or("Missing trust directory.")?.to_owned();
        let device = Arc::new(device);
        let (state, lock, watched, identity) =
            (trust.clone(), file.clone(), path.clone(), device.clone());
        let changed = Arc::new(tokio::sync::Notify::new());
        let wake = changed.clone();
        let mut watcher =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                if matches!(&event, Ok(event) if matches!(event.kind, EventKind::Access(_))) {
                    return;
                }
                let read = |path: &Path| {
                    event
                        .map_err(|e| e.to_string())
                        .and_then(|_| Trust::entries(path))
                };
                if let Err(e) = Reading::new(&lock, &watched, read).put(&state, &identity) {
                    eprintln!("Direct access disabled: {e}");
                }
                wake.notify_one();
            })
            .map_err(|e| e.to_string())?;
        watcher
            .watch(&folder, RecursiveMode::NonRecursive)
            .map_err(|e| e.to_string())?;
        Reading::new(&file, &path, Trust::entries).put(&trust, &device)?;
        Ok(Self {
            listener,
            trust,
            path,
            file,
            device,
            _watch: watcher,
            changed,
            pairing: Default::default(),
            lifetime: watch::channel(()).0,
        })
    }

    pub(crate) async fn trust_changed(direct: &Option<Self>) {
        match direct {
            Some(d) => d.changed.notified().await,
            None => std::future::pending().await,
        }
    }

    pub(crate) async fn accept(direct: &Option<Self>) -> std::io::Result<Incoming> {
        let Some(direct) = direct else {
            return std::future::pending().await;
        };
        let (stream, _) = direct.listener.accept().await?;
        Ok(Incoming {
            stream,
            trust: direct.trust.clone(),
            pairing: direct.pairing.clone(),
            closed: direct.lifetime.subscribe(),
        })
    }
}

#[cfg(feature = "host")]
pub(crate) struct Incoming {
    stream: TcpStream,
    trust: Arc<Mutex<Trust>>,
    pairing: pairing::Slot,
    closed: watch::Receiver<()>,
}

#[cfg(feature = "host")]
impl Incoming {
    pub(crate) async fn serve(self, shared: Arc<crate::connection::Shared>, client: crate::Client) {
        let mut byte = [0];
        if !matches!(
            tokio::time::timeout_at(client.deadline, self.stream.peek(&mut byte)).await,
            Ok(Ok(1))
        ) {
            return;
        }
        if byte[0] == pairing::PREFIX[0] {
            self.pairing.offer(self.stream);
            return;
        }
        let Some(tls) = locks::lock(&self.trust).tls.clone() else {
            return;
        };
        let _ = self.stream.set_nodelay(true);
        let Ok(Ok(stream)) =
            tokio::time::timeout_at(client.deadline, tls.accept(self.stream)).await
        else {
            return;
        };
        let session = stream.get_ref().1;
        let Some(leaf) = session.peer_certificates().and_then(|chain| chain.first()) else {
            return;
        };
        let Ok(mail_key) = session.export_keying_material([0; 32], MAIL_LABEL, None) else {
            return;
        };
        let device = Sha256::digest(leaf).into();
        // Recheck the current grant after the handshake, including resumed TLS.
        let origin = {
            let trust = locks::lock(&self.trust);
            if self.closed.has_changed().is_err() {
                return;
            }
            let Some(grant) = trust.grants.get(leaf) else {
                return;
            };
            crate::connection::Origin::Direct {
                permissions: grant.permissions.clone(),
                mail_key,
                device,
                active: grant.active.subscribe(),
                address: grant.route.clone(),
            }
        };
        crate::connection::serve(stream, shared, client, origin).await;
    }
}
