//! The Android app holds a device key and pins, and only connects to a PC.
//! The webview gets public identifiers. It cannot choose a credential, send
//! mail, run local programs or administer the PC engine.
use crate::drafts::Drafts;
pub use crate::pc_pins::Computer;
use crate::pc_pins::Pin;
use serde_json::Value;
use std::{
    future::Future,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{sync::oneshot, time::timeout};
use vvorkflow_protocol::{EngineError, ErrorCode, Hello, PROTOCOL_VERSION, Request};
use vvorkflow_server::{Device, DirectAddress, DirectClient, EngineClient, Pair, Prompt};

struct Pending {
    attempt: String,
    approval: Option<oneshot::Sender<()>>,
    cancel: oneshot::Sender<()>,
}

// The connected PC, its client, and its direct client, which a resume gives
// the addresses of a new lookup.
type Current = (String, Arc<EngineClient>, DirectClient);

pub struct Computers {
    root: PathBuf,
    pins: Mutex<Vec<Pin>>,
    current: Mutex<Option<Current>>,
    change: tokio::sync::Mutex<()>,
    pending: Mutex<Option<Pending>>,
}

fn message(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn offline() -> EngineError {
    EngineError {
        code: ErrorCode::FailedPrecondition,
        message: "Connect to a PC first.".into(),
    }
}

const HANDSHAKE: Duration = Duration::from_secs(12);
const LOOKUP: Duration = Duration::from_secs(5);

/// One bounded lookup of the PC address for one attempt. The permission
/// check and the connection use this answer, and each later connection
/// looks the name up again.
async fn lookup(address: &DirectAddress) -> Result<Vec<SocketAddr>, String> {
    timeout(LOOKUP, address.lookup())
        .await
        .map_err(|_| format!("Cannot find {address} in time."))?
        .map_err(|e| format!("Cannot find {address}. {e}"))
}

impl Computers {
    pub fn load(root: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&root).map_err(message)?;
        let pins = match std::fs::read(root.join("pcs.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(message)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(message(e)),
        };
        Ok(Self {
            root,
            pins: Mutex::new(pins),
            current: Mutex::default(),
            change: Default::default(),
            pending: Mutex::default(),
        })
    }

    pub fn list(&self) -> Vec<Computer> {
        self.pins
            .lock()
            .unwrap()
            .iter()
            .map(Pin::computer)
            .collect()
    }

    fn find(&self, id: &str) -> Result<Pin, String> {
        self.pins
            .lock()
            .unwrap()
            .iter()
            .find(|p| p.computer().id == id)
            .cloned()
            .ok_or_else(|| "The saved PC is no longer available.".into())
    }

    fn save(&self, pins: Vec<Pin>) -> Result<(), String> {
        let mut tmp = tempfile::NamedTempFile::new_in(&self.root).map_err(message)?;
        serde_json::to_writer(&mut tmp, &pins).map_err(message)?;
        tmp.as_file().sync_all().map_err(message)?;
        tmp.persist(self.root.join("pcs.json")).map_err(message)?;
        *self.pins.lock().unwrap() = pins;
        Ok(())
    }

    pub async fn forget(&self, id: &str) -> Result<(), String> {
        let _change = self
            .change
            .try_lock()
            .map_err(|_| "Finish the connection first.")?;
        if self
            .current
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|(key, ..)| key == id)
        {
            return Err("Disconnect from this PC first.".into());
        }
        self.drafts(id)
            .forget(|| async {
                let mut pins = self.pins.lock().unwrap().clone();
                pins.retain(|p| p.computer().id != id);
                self.save(pins)
            })
            .await
    }

    /// The local backups of the workspaces of a PC.
    fn drafts(&self, id: &str) -> Drafts {
        Drafts::new(self.root.join("peer-workspaces"), id.to_owned())
    }

    /// The unsaved drafts that forgetting a PC deletes, for the question
    /// before it. Deletes nothing.
    pub async fn draft_count(&self, id: &str) -> Result<usize, String> {
        let drafts = self.drafts(id);
        crate::blocking::run(move || drafts.count())
            .await
            .map_err(|error| error.message)?
    }

    pub fn decide(&self, attempt: &str, approve: bool) -> Result<(), String> {
        let mut slot = self.pending.lock().unwrap();
        let pending = slot
            .as_mut()
            .filter(|p| p.attempt == attempt)
            .ok_or("Pairing expired.")?;
        if approve {
            pending
                .approval
                .take()
                .ok_or("Already confirmed.")?
                .send(())
                .map_err(|_| "Pairing expired.")?;
        } else if let Some(p) = slot.take() {
            let _ = p.cancel.send(());
        }
        Ok(())
    }

    /// Pairs with the PC at `address`. `permit` gets the addresses of the
    /// one lookup of this attempt, asks for the access that they need, and
    /// gives back the addresses to dial. A cancel also stops the lookup and
    /// the wait for the user.
    pub async fn pair<P: Future<Output = Result<Vec<SocketAddr>, String>>>(
        &self,
        attempt: String,
        name: String,
        address: DirectAddress,
        permit: impl FnOnce(Vec<SocketAddr>) -> P,
        show: impl FnOnce(Prompt) -> Result<(), String>,
    ) -> Result<Computer, String> {
        let _change = self
            .change
            .try_lock()
            .map_err(|_| "Finish the connection first.")?;
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 64 {
            return Err("Use a PC name of 1 to 64 characters.".into());
        }
        let mut pins = self.pins.lock().unwrap().clone();
        if pins.iter().any(|p| p.route().is_ok_and(|r| r == address)) {
            return Err("This PC address is already saved.".into());
        }
        let device = Device::from_file(self.root.join("device.json"))?;
        let (approval, answer) = oneshot::channel();
        let (cancel, cancelled) = oneshot::channel();
        *self.pending.lock().unwrap() = Some(Pending {
            attempt,
            approval: Some(approval),
            cancel,
        });
        let prepare = async {
            // The user can take time to allow access: no handshake time runs.
            let addresses = permit(lookup(&address).await?).await?;
            let mut pair = timeout(
                HANDSHAKE,
                Pair::client_at(&device, address.clone(), addresses),
            )
            .await
            .map_err(|_| "Check the PC address and select Allow pairing on the PC.")??;
            if pins.iter().any(|p| p.certificate == pair.peer) {
                return Err("This PC is already paired. Check its saved address.".to_string());
            }
            show(pair.prompt.clone())?;
            timeout(Duration::from_secs(90), async {
                pair.review(async { answer.await.map_err(|_| "Pairing cancelled.".to_string()) })
                    .await?;
                pair.ready().await
            })
            .await
            .map_err(|_| "Pairing expired. Start again on both devices.")??;
            Ok::<_, String>(pair)
        };
        let result = tokio::select! {
            biased;
            _=cancelled => Err("Pairing cancelled.".to_string()),
            result=prepare => result,
        };
        self.pending.lock().unwrap().take();
        let mut pair = result?;
        let pin = Pin {
            name: name.into(),
            address: pair.address.ok_or("Pairing found no address of the PC.")?,
            host: address.socket().is_none().then_some(address),
            certificate: pair.peer.clone(),
        };
        let pc = pin.computer();
        pins.push(pin);
        self.save(pins)?;
        if !matches!(timeout(HANDSHAKE, pair.saved()).await, Ok(Ok(()))) {
            let mut pins = self.pins.lock().unwrap().clone();
            pins.retain(|pin| pin.computer().id != pc.id);
            self.save(pins)?;
            return Err("The PC did not save the pairing. Check the PC and try again.".into());
        }
        Ok(pc)
    }

    /// Connects to a saved PC. `permit` works as in [`Self::pair`].
    pub async fn connect<P: Future<Output = Result<Vec<SocketAddr>, String>>>(
        &self,
        id: &str,
        permit: impl FnOnce(Vec<SocketAddr>) -> P,
    ) -> Result<Value, String> {
        let _change = self
            .change
            .try_lock()
            .map_err(|_| "Finish the connection first.")?;
        let saved = self.find(id)?;
        let route = saved.route()?;
        let addresses = permit(lookup(&route).await?).await?;
        let device = Device::from_file(self.root.join("device.json"))?;
        let direct = DirectClient::new(&device, route, &saved.certificate)?;
        direct.prime(addresses);
        let client = Arc::new(EngineClient::direct(direct.clone()));
        let welcome = check(&client).await?;
        *self.current.lock().unwrap() = Some((id.to_owned(), client, direct));
        Ok(welcome)
    }

    pub async fn disconnect(&self) {
        let _change = self.change.lock().await;
        let current = self.current.lock().unwrap().take();
        if let Some((_, client, _)) = current {
            client.set_remote_enabled(false).await;
        }
    }

    /// Connects again to the current PC. `permit` works as in [`Self::pair`].
    pub async fn resume<P: Future<Output = Result<Vec<SocketAddr>, String>>>(
        &self,
        permit: impl FnOnce(Vec<SocketAddr>) -> P,
    ) -> Result<Value, String> {
        let _change = self.change.lock().await;
        let current = self.current.lock().unwrap().clone();
        let (_, client, direct) = current.ok_or_else(|| offline().message)?;
        let addresses = permit(lookup(direct.address()).await?).await?;
        client.set_remote_enabled(false).await;
        direct.prime(addresses);
        client.set_remote_enabled(true).await;
        check(&client).await
    }

    /// A pending operation must never follow the user to a different PC.
    pub(crate) fn copy_client(&self, id: &str) -> Result<Arc<EngineClient>, String> {
        self.current
            .lock()
            .unwrap()
            .as_ref()
            .filter(|(current, ..)| current == id)
            .map(|(_, client, _)| client.clone())
            .ok_or_else(|| offline().message)
    }

    pub fn client(&self) -> Result<Arc<EngineClient>, EngineError> {
        self.current
            .lock()
            .unwrap()
            .as_ref()
            .map(|(_, client, _)| client.clone())
            .ok_or_else(offline)
    }

    pub async fn request(&self, mut request: Request) -> Result<Value, EngineError> {
        crate::pc_requests::admit(&mut request)?;
        let (id, client, _) = self.current.lock().unwrap().clone().ok_or_else(offline)?;
        self.drafts(&id)
            .request(request, |r| client.request(r))
            .await
    }
}

async fn check(client: &EngineClient) -> Result<Value, String> {
    timeout(
        HANDSHAKE,
        client.request(Request::Hello(Hello {
            protocol: PROTOCOL_VERSION,
        })),
    )
    .await
    .map_err(|_| "The PC did not respond. Check its network and remote connections.")?
    .map_err(|e| e.message)
}
