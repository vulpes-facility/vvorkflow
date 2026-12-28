//! A pairing socket is never promoted to a workbench or mail connection.
//! Exchange public certificates first, then prove possession on this socket.
//! The temporary TLS configuration has no grant until both owners confirm.
use super::*;
#[cfg(feature = "host")]
use vvorkflow_protocol::locks;

use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
#[cfg(feature = "host")]
use tokio::sync::oneshot;
use uuid::Uuid;

pub(super) const PREFIX: &[u8; 4] = b"VVP2";
const LABEL: &[u8] = b"EXPORTER-vvorkflow-pair-v2";
const CLOSED: &str = "Pairing was cancelled or the other device disconnected.";

#[cfg(feature = "host")]
#[derive(Default, Clone)]
pub(super) struct Slot(Arc<Mutex<Option<oneshot::Sender<TcpStream>>>>);
#[cfg(feature = "host")]
impl Slot {
    pub(super) fn waiting(&self) -> bool {
        locks::lock(&self.0)
            .as_ref()
            .is_some_and(|tx| !tx.is_closed())
    }
    pub(super) fn wait(&self) -> Result<oneshot::Receiver<TcpStream>, String> {
        let mut slot = locks::lock(&self.0);
        if slot.as_ref().is_some_and(|s| !s.is_closed()) {
            return Err("Already waiting for a device.".into());
        }
        let (tx, rx) = oneshot::channel();
        *slot = Some(tx);
        Ok(rx)
    }
    pub(super) fn offer(&self, stream: TcpStream) {
        if let Some(tx) = locks::lock(&self.0).take() {
            let _ = tx.send(stream);
        }
    }
}

fn lost(_: std::io::Error) -> String {
    CLOSED.into()
}

async fn exchange(stream: &mut TcpStream, device: &Device) -> Result<String, String> {
    let own = device.certificate().as_bytes();
    stream.write_u16(own.len() as u16).await.map_err(lost)?;
    stream.write_all(own).await.map_err(lost)?;
    let size = stream.read_u16().await.map_err(lost)?;
    if size == 0 || size > 4096 {
        return Err("Invalid pairing certificate size.".into());
    }
    let mut peer = vec![0; size.into()];
    stream.read_exact(&mut peer).await.map_err(lost)?;
    if peer == own {
        return Err("Choose a different device.".into());
    }
    String::from_utf8(peer).map_err(|_| "Invalid pairing certificate.".into())
}

// Commit before the peer chooses its nonce. Neither side can choose a
// comparison value after learning the other nonce. Bind it to this TLS
// handshake, with a separate exporter label from mail (RFC 8446, 7.5).
fn hash(key: &[u8; 32], client: &[u8; 16], server: &[u8]) -> [u8; 32] {
    Sha256::new()
        .chain_update(key)
        .chain_update(client)
        .chain_update(server)
        .finalize()
        .into()
}

fn code(key: &[u8; 32], client: &[u8; 16], server: &[u8; 16]) -> String {
    let digest = hash(key, client, server);
    let value = u64::from_be_bytes(digest[..8].try_into().unwrap()) % 100_000_000;
    format!("{:04} {:04}", value / 10_000, value % 10_000)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    pub code: String,
    pub address: String,
    #[serde(default)]
    pub client_only: bool,
}

// The transport has a dialer and a listener. After the handshake both
// owners use the same review, commit and confirmation protocol.
pub struct Pair {
    pub peer: String,
    /// The return endpoint as an IP: the address that the connection
    /// reached, or the IP that the listener saw with the port of the peer.
    pub address: Option<SocketAddr>,
    /// The host name that the owner entered to dial, if it is a name.
    pub route: Option<DirectAddress>,
    pub prompt: Prompt,
    tls: tokio_rustls::TlsStream<TcpStream>,
}

impl Pair {
    /// A client has no return route. Port zero tells the host to keep a
    /// device grant without dialing the phone or advertising a mail route.
    pub async fn client(device: &Device, address: DirectAddress) -> Result<Self, String> {
        let addresses = address
            .lookup()
            .await
            .map_err(|e| format!("Cannot reach {address}. {e}"))?;
        Self::client_at(device, address, addresses).await
    }

    /// A client of `address` that connects to `addresses`, the answer of a
    /// lookup that the caller made and checked.
    pub async fn client_at(
        device: &Device,
        address: DirectAddress,
        addresses: Vec<SocketAddr>,
    ) -> Result<Self, String> {
        let stream = address::connect_to(addresses)
            .await
            .map_err(|e| format!("Cannot reach {address}. {e}"))?;
        Self::start(stream, device, address, 0).await
    }

    #[cfg(feature = "host")]
    pub(super) async fn dial(
        device: &Device,
        local: SocketAddr,
        address: DirectAddress,
    ) -> Result<Self, String> {
        // The peer learns the IP from TCP, never from a supplied redirect,
        // so the connection leaves from the IP of the listener, and only an
        // address of its family can answer.
        let unreachable = |e: String| format!("Cannot reach {address} from {local}. {e}");
        let addresses = address
            .lookup()
            .await
            .map_err(unreachable)?
            .into_iter()
            .filter(|a| a.is_ipv4() == local.is_ipv4())
            .collect::<Vec<_>>();
        if addresses.is_empty() {
            return Err(unreachable(
                "The name has no IP address of this IP version.".into(),
            ));
        }
        let stream = first_answer(addresses, |remote| async move {
            let socket = if local.is_ipv4() {
                tokio::net::TcpSocket::new_v4()
            } else {
                tokio::net::TcpSocket::new_v6()
            }?;
            // The whole address keeps the scope of a link-local IPv6.
            let mut from = local;
            from.set_port(0);
            socket.bind(from)?;
            socket.connect(remote).await
        })
        .await
        .map_err(|e| unreachable(e.to_string()))?;
        Self::start(stream, device, address, local.port()).await
    }

    async fn start(
        mut stream: TcpStream,
        device: &Device,
        address: DirectAddress,
        port: u16,
    ) -> Result<Self, String> {
        stream.write_all(PREFIX).await.map_err(lost)?;
        let peer = exchange(&mut stream, device).await?;
        let reached = stream.peer_addr().map_err(lost)?;
        let (mut tls, key) = DirectClient::new(device, address.clone(), &peer)
            .map_err(|error| error.message)?
            .handshake(stream, LABEL)
            .await?;
        let client = *Uuid::new_v4().as_bytes();
        tls.write_all(&hash(&key, &client, &[]))
            .await
            .map_err(lost)?;
        tls.flush().await.map_err(lost)?;
        let mut server = [0; 16];
        tls.read_exact(&mut server).await.map_err(lost)?;
        tls.write_all(&client).await.map_err(lost)?;
        tls.flush().await.map_err(lost)?;
        tls.write_u16(port).await.map_err(lost)?;
        tls.flush().await.map_err(lost)?;
        Ok(Self {
            peer,
            prompt: Prompt {
                address: address.to_string(),
                client_only: false,
                code: code(&key, &client, &server),
            },
            address: Some(reached),
            route: address.socket().is_none().then_some(address),
            tls: tls.into(),
        })
    }

    #[cfg(feature = "host")]
    pub(super) async fn accept(mut stream: TcpStream, device: &Device) -> Result<Self, String> {
        let observed = stream.peer_addr().map_err(lost)?;
        let mut prefix = [0; 4];
        stream.read_exact(&mut prefix).await.map_err(lost)?;
        if prefix != *PREFIX {
            return Err("Unsupported pairing protocol.".into());
        }
        let peer = exchange(&mut stream, device).await?;
        let mut roots = RootCertStore::empty();
        let expected = certificate(&peer, &mut roots)?;
        let verifier = WebPkiClientVerifier::builder(Arc::new(roots))
            .build()
            .map_err(|e| e.to_string())?;
        let config = ServerConfig::builder_with_protocol_versions(&[&TLS13])
            .with_client_cert_verifier(verifier)
            .with_single_cert(device.chain()?, device.key()?)
            .map_err(|e| e.to_string())?;
        let mut tls = TlsAcceptor::from(Arc::new(config))
            .accept(stream)
            .await
            .map_err(lost)?;
        let session = tls.get_ref().1;
        if session.peer_certificates().and_then(|v| v.first()) != Some(&expected) {
            return Err("The pairing certificate changed.".into());
        }
        let key = session
            .export_keying_material([0; 32], LABEL, None)
            .map_err(|e| e.to_string())?;
        let mut commitment = [0; 32];
        tls.read_exact(&mut commitment).await.map_err(lost)?;
        let server = *Uuid::new_v4().as_bytes();
        tls.write_all(&server).await.map_err(lost)?;
        tls.flush().await.map_err(lost)?;
        let mut client = [0; 16];
        tls.read_exact(&mut client).await.map_err(lost)?;
        if commitment != hash(&key, &client, &[]) {
            return Err("Pairing verification failed.".into());
        }
        let port = tls.read_u16().await.map_err(lost)?;
        // The observed address with the port of the peer, scope included.
        let address = (port != 0)
            .then(|| {
                let mut route = observed;
                route.set_port(port);
                DirectAddress::try_from(route).map(|_| route)
            })
            .transpose()?;
        Ok(Self {
            peer,
            prompt: Prompt {
                address: address
                    .as_ref()
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| observed.ip().to_string()),
                client_only: address.is_none(),
                code: code(&key, &client, &server),
            },
            address,
            route: None,
            tls: tls.into(),
        })
    }

    // Signal consent only. Each device stores and enforces its own grants.
    pub async fn review<T>(
        &mut self,
        local: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let (mut incoming, mut outgoing) = tokio::io::split(&mut self.tls);
        let consent = async {
            let permissions = local.await?;
            outgoing.write_u8(1).await.map_err(lost)?;
            outgoing.flush().await.map_err(lost)?;
            Ok::<_, String>(permissions)
        };
        let peer = async {
            if incoming.read_u8().await.map_err(lost)? != 1 {
                return Err(CLOSED.into());
            }
            Ok::<_, String>(())
        };
        let (permissions, ()) = tokio::try_join!(consent, peer)?;
        Ok(permissions)
    }

    async fn exchange_step(&mut self, step: u8) -> Result<(), String> {
        self.tls.write_u8(step).await.map_err(lost)?;
        self.tls.flush().await.map_err(lost)?;
        if self.tls.read_u8().await.map_err(lost)? != step {
            return Err(CLOSED.into());
        }
        Ok(())
    }

    pub async fn ready(&mut self) -> Result<(), String> {
        self.exchange_step(2).await
    }
    pub async fn saved(&mut self) -> Result<(), String> {
        self.exchange_step(3).await
    }
}

#[cfg(all(test, feature = "host"))]
mod tests {
    use super::*;
    use std::time::Duration;
    use tokio::time::timeout;

    #[tokio::test]
    async fn symmetric_pairing_proves_both_identities_and_returns_only_local_grants() {
        timeout(Duration::from_secs(12), async {
            let left = Device::generate().unwrap();
            let right = Device::generate().unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let dest = listener.local_addr().unwrap();
            let origin: SocketAddr = "127.0.0.1:7879".parse().unwrap();
            for cancel in [true, false] {
                let (a, b) = tokio::join!(
                    Pair::dial(&left, origin, DirectAddress::try_from(dest).unwrap()),
                    async { Pair::accept(listener.accept().await.unwrap().0, &right).await }
                );
                let (mut a, mut b) = (a.unwrap(), b.unwrap());
                assert_eq!(a.peer, right.certificate());
                assert_eq!(b.peer, left.certificate());
                assert_eq!(a.address, Some(dest));
                assert_eq!((a.route.as_ref(), b.route.as_ref()), (None, None));
                assert_eq!(b.address, Some(origin));
                assert_eq!(a.prompt.code, b.prompt.code);
                let permissions = Permissions([Permission::Mail].into());
                let (x, y) = tokio::join!(
                    a.review(async { Ok(permissions.clone()) }),
                    b.review(async { Ok(Permissions::default()) })
                );
                assert_eq!(x.unwrap(), permissions);
                assert_eq!(y.unwrap(), Permissions::default());
                if cancel {
                    drop(a);
                    assert!(b.ready().await.is_err());
                } else {
                    tokio::try_join!(a.ready(), b.ready()).unwrap();
                    tokio::try_join!(a.saved(), b.saved()).unwrap();
                }
            }
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn the_dialer_keeps_the_name_and_the_listener_keeps_the_observed_ip() {
        timeout(Duration::from_secs(12), async {
            let left = Device::generate().unwrap();
            let right = Device::generate().unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let name = direct_address(&format!("LocalHost:{port}")).unwrap();
            // The IPv4 listen address allows only the IPv4 answers of the name.
            let origin: SocketAddr = "127.0.0.1:7879".parse().unwrap();
            let (a, b) = tokio::join!(Pair::dial(&left, origin, name), async {
                Pair::accept(listener.accept().await.unwrap().0, &right).await
            });
            let (a, b) = (a.unwrap(), b.unwrap());
            assert_eq!(a.route.unwrap().to_string(), format!("localhost:{port}"));
            assert_eq!(a.address, Some(SocketAddr::from(([127, 0, 0, 1], port))));
            assert_eq!(a.prompt.address, format!("localhost:{port}"));
            assert_eq!(b.address, Some(origin));
            assert_eq!(b.route, None);
            assert_eq!(a.prompt.code, b.prompt.code);
        })
        .await
        .unwrap()
    }
}
