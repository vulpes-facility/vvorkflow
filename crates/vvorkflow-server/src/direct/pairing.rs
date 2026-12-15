//! A pairing socket is never promoted to a workbench or mail connection.
//! Exchange public certificates first, then prove possession on this socket.
//! The temporary TLS configuration has no grant until both owners confirm.
use super::*;
use access::{Prompt, Review};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;
use uuid::Uuid;

pub(super) const PREFIX: &[u8; 4] = b"VVP1";
const LABEL: &[u8] = b"EXPORTER-vvorkflow-pair-v1";
const CLOSED: &str = "Pairing was cancelled or the other device disconnected.";

#[derive(Default, Clone)]
pub(super) struct Slot(Arc<Mutex<Option<oneshot::Sender<TcpStream>>>>);
impl Slot {
    pub(super) fn wait(&self) -> Result<oneshot::Receiver<TcpStream>, String> {
        let mut slot = self.0.lock().unwrap();
        if slot.as_ref().is_some_and(|s| !s.is_closed()) {
            return Err("Already waiting for a device.".into());
        }
        let (tx, rx) = oneshot::channel();
        *slot = Some(tx);
        Ok(rx)
    }
    pub(super) fn offer(&self, stream: TcpStream) {
        if let Some(tx) = self.0.lock().unwrap().take() {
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

pub(super) async fn dial(
    device: &Device,
    address: SocketAddr,
    review: Review,
) -> Result<String, String> {
    let (mut tls, peer, code) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        let mut stream = TcpStream::connect(address)
            .await
            .map_err(|e| format!("Cannot connect to {address}: {e}"))?;
        stream.write_all(PREFIX).await.map_err(lost)?;
        let peer = exchange(&mut stream, device).await?;
        let (mut tls, key) = DirectClient::new(device, address, &peer)?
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
        Ok::<_, String>((tls, peer, code(&key, &client, &server)))
    })
    .await
    .map_err(|_| "Cannot pair. Check the address and open pairing on the other device.")??;
    let prompt = Prompt {
        address: address.to_string(),
        code,
    };
    tokio::select! {
        _ = tls.read_u8() => return Err(CLOSED.into()),
        result = review.confirm(prompt) => { result?; }
    }
    tls.write_u8(1).await.map_err(lost)?;
    tls.flush().await.map_err(lost)?;
    // Keep the first approval cancellable while the other device reviews.
    if tls.read_u8().await.map_err(lost)? != 2 {
        return Err(CLOSED.into());
    }
    tls.write_u8(2).await.map_err(lost)?;
    tls.flush().await.map_err(lost)?;
    if tls.read_u8().await.map_err(lost)? != 1 {
        return Err(CLOSED.into());
    }
    Ok(peer)
}

pub(super) struct IncomingPair {
    pub peer: String,
    pub prompt: Prompt,
    tls: tokio_rustls::server::TlsStream<TcpStream>,
}

impl IncomingPair {
    pub async fn accept(mut stream: TcpStream, device: &Device) -> Result<Self, String> {
        let address = stream.peer_addr().map_err(lost)?.ip().to_string();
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
        Ok(Self {
            peer,
            prompt: Prompt {
                address,
                code: code(&key, &client, &server),
            },
            tls,
        })
    }
    pub async fn approved(&mut self) -> Result<(), String> {
        if self.tls.read_u8().await.map_err(lost)? != 1 {
            return Err(CLOSED.into());
        }
        Ok(())
    }
    pub async fn commit(&mut self) -> Result<(), String> {
        self.tls.write_u8(2).await.map_err(lost)?;
        self.tls.flush().await.map_err(lost)?;
        if self.tls.read_u8().await.map_err(lost)? != 2 {
            return Err(CLOSED.into());
        }
        Ok(())
    }
    pub async fn finish(&mut self) -> Result<(), String> {
        self.tls.write_u8(1).await.map_err(lost)?;
        self.tls.flush().await.map_err(lost)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use tokio::time::timeout;

    // Both ends run on every CI platform without using the OS credential store.
    #[tokio::test]
    async fn direct_pairing_proves_both_certificates_and_detects_cancellation() {
        timeout(Duration::from_secs(12), async {
            let host = Device::generate().unwrap();
            let peer = Arc::new(Device::generate().unwrap());
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            for cancel in [true, false] {
                let (prompt, shown) = oneshot::channel();
                let (decision, answer) = oneshot::channel();
                let guest = peer.clone();
                let dialing =
                    tokio::spawn(
                        async move { dial(&guest, address, Review { prompt, answer }).await },
                    );
                let mut pair = IncomingPair::accept(listener.accept().await.unwrap().0, &host)
                    .await
                    .unwrap();
                assert_eq!(pair.peer, peer.certificate());
                assert_eq!(pair.prompt.code, shown.await.unwrap().code);
                decision.send(Permissions::default()).unwrap();
                pair.approved().await.unwrap();
                if cancel {
                    dialing.abort();
                    assert!(dialing.await.unwrap_err().is_cancelled());
                    assert!(pair.commit().await.is_err());
                } else {
                    pair.commit().await.unwrap();
                    pair.finish().await.unwrap();
                    assert_eq!(dialing.await.unwrap().unwrap(), host.certificate());
                }
            }
        })
        .await
        .unwrap()
    }
}
