//! Mutual authentication on the remote engine port. A different
//! listener on a reused local port must never learn a reusable credential.
use super::*;
use snow::{Builder, TransportState};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;

const LIMIT: usize = 65535;

pub(super) struct Channel<S> {
    ws: WebSocketStream<S>,
    transport: TransportState,
    buffer: Vec<u8>,
    heard: Heard,
    /// Whether the other engine takes pings on this link: an earlier engine
    /// ends a link that gets one.
    pub(super) pings: bool,
}

/// The time of the last frame that a link read, and whether it sent a ping
/// since then.
#[derive(Clone, Copy)]
struct Heard {
    last: Instant,
    pinged: bool,
}

impl Heard {
    fn new() -> Self {
        Heard {
            last: Instant::now(),
            pinged: false,
        }
    }
}

/// The next binary frame. A ping or a pong only shows that the other engine
/// is there: the WebSocket answers a ping by itself.
async fn binary<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    heard: &mut Heard,
) -> Result<tokio_tungstenite::tungstenite::Bytes, ()> {
    loop {
        let message = ws.next().await;
        if let Some(Ok(_)) = message {
            *heard = Heard::new();
        }
        match message {
            Some(Ok(Message::Binary(bytes))) if bytes.len() <= LIMIT => return Ok(bytes),
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
            _ => return Err(()),
        }
    }
}

impl<S: AsyncRead + AsyncWrite + Unpin> Channel<S> {
    pub(super) async fn open(
        mut ws: WebSocketStream<S>,
        key: &[u8; 32],
        outbound: bool,
    ) -> Result<Self, ()> {
        let builder = Builder::new(
            "Noise_NNpsk0_25519_ChaChaPoly_SHA256"
                .parse()
                .map_err(|_| ())?,
        )
        .prologue(PATH.as_bytes())
        .map_err(|_| ())?
        .psk(0, key)
        .map_err(|_| ())?;
        let mut handshake = if outbound {
            builder.build_initiator()
        } else {
            builder.build_responder()
        }
        .map_err(|_| ())?;
        let mut buffer = vec![0; LIMIT];
        let mut heard = Heard::new();
        for sending in [outbound, !outbound] {
            if sending {
                let n = handshake.write_message(&[], &mut buffer).map_err(|_| ())?;
                ws.send(Message::binary(buffer[..n].to_vec()))
                    .await
                    .map_err(|_| ())?;
            } else {
                let frame = binary(&mut ws, &mut heard).await?;
                handshake
                    .read_message(frame.as_ref(), &mut buffer)
                    .map_err(|_| ())?;
            }
        }
        Ok(Self {
            ws,
            transport: handshake.into_transport_mode().map_err(|_| ())?,
            buffer,
            heard,
            pings: false,
        })
    }

    /// Keeps a link to an engine that takes pings ([`SILENT`]): after half
    /// of that time with no frame of the other engine, it sends one ping,
    /// and after all of it the link ends, because a network that drops with
    /// no reset leaves no error on an idle socket. Returns the time of the
    /// next check, or none for an earlier engine, which takes no ping.
    pub(super) async fn keep_alive(&mut self) -> Result<Option<Instant>, ()> {
        if !self.pings {
            return Ok(None);
        }
        let quiet = self.heard.last.elapsed();
        if quiet >= SILENT {
            return Err(());
        }
        if quiet < SILENT / 2 {
            return Ok(Some(self.heard.last + SILENT / 2));
        }
        if !self.heard.pinged {
            self.heard.pinged = true;
            timeout(DEADLINE, self.ws.send(Message::Ping(Default::default())))
                .await
                .map_err(|_| ())?
                .map_err(|_| ())?;
        }
        Ok(Some(self.heard.last + SILENT))
    }

    // Only the final Roster replaces the visible runs. Leave space for the
    // JSON envelope and Noise tag, and count escaped strings at wire size.
    pub(super) async fn send_roster(&mut self, runs: HashMap<Uuid, Run>) -> Result<(), ()> {
        let mut batch = HashMap::new();
        let mut bytes = 0;
        for (id, run) in runs {
            let size = serde_json::to_vec(&run).map_err(|_| ())?.len() + 40; // UUID key and punctuation
            if bytes + size > LIMIT - 64 {
                self.send(&Packet::RosterPart(std::mem::take(&mut batch)))
                    .await?;
                bytes = 0;
            }
            bytes += size;
            batch.insert(id, run);
        }
        self.send(&Packet::Roster(batch)).await
    }

    pub(super) async fn send(&mut self, packet: &Packet) -> Result<(), ()> {
        let data = serde_json::to_vec(packet).map_err(|_| ())?;
        let n = self
            .transport
            .write_message(&data, &mut self.buffer)
            .map_err(|_| ())?;
        timeout(
            DEADLINE,
            self.ws.send(Message::binary(self.buffer[..n].to_vec())),
        )
        .await
        .map_err(|_| ())?
        .map_err(|_| ())
    }

    pub(super) async fn read(&mut self) -> Result<Packet, ()> {
        let frame = binary(&mut self.ws, &mut self.heard).await?;
        let n = self
            .transport
            .read_message(frame.as_ref(), &mut self.buffer)
            .map_err(|_| ())?;
        serde_json::from_slice(&self.buffer[..n]).map_err(|_| ())
    }
}

pub(super) async fn connect(
    dest: &Destination,
    device: Option<Arc<crate::Device>>,
) -> Result<(WebSocketStream<Box<dyn crate::client::Transport>>, [u8; 32]), ()> {
    let address = &dest.address;
    let loopback = address.socket().filter(|a| a.ip().is_loopback());
    let (scheme, stream, key): (_, Box<dyn crate::client::Transport>, _) = match &dest.key {
        MailKey::Loopback(key) => {
            let stream = tokio::net::TcpStream::connect(loopback.ok_or(())?)
                .await
                .map_err(|_| ())?;
            ("ws", Box::new(stream), *key)
        }
        MailKey::Direct(cert) => {
            let device = match device {
                Some(device) => device,
                None => Arc::new(
                    tokio::task::spawn_blocking(crate::Device::load)
                        .await
                        .map_err(|_| ())?
                        .map_err(|_| ())?,
                ),
            };
            let peer = crate::DirectClient::new(&device, address.clone(), cert).map_err(|_| ())?;
            let (stream, key) = peer.connect().await.map_err(|_| ())?;
            ("wss", Box::new(stream), key)
        }
    };
    let config = WebSocketConfig::default()
        .max_message_size(Some(LIMIT))
        .max_frame_size(Some(LIMIT));
    tokio_tungstenite::client_async_with_config(
        format!("{scheme}://{address}{PATH}"),
        stream,
        Some(config),
    )
    .await
    .map(|(ws, _)| (ws, key))
    .map_err(|_| ())
}
