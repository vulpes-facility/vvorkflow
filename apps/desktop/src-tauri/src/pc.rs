//! The Android app holds a device key and pins, and only connects to a PC.
//! The webview gets public identifiers. It cannot choose a credential, send
//! mail, run local programs or administer the PC engine.
use crate::drafts::Drafts;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{sync::oneshot, time::timeout};
use vvorkflow_protocol::{EngineError, ErrorCode, Hello, PROTOCOL_VERSION, Request};
use vvorkflow_server::{Device, DirectClient, EngineClient, Pair, Prompt, direct_address};

#[derive(Clone, Serialize)]
pub struct Computer {
    pub id: String,
    pub name: String,
    pub address: SocketAddr,
}

#[derive(Clone, Serialize, Deserialize)]
struct Pin {
    name: String,
    address: SocketAddr,
    certificate: String,
}

impl Pin {
    fn computer(&self) -> Computer {
        Computer {
            id: format!("{:x}", Sha256::digest(self.certificate.as_bytes())),
            name: self.name.clone(),
            address: self.address,
        }
    }
}

struct Pending {
    attempt: String,
    approval: Option<oneshot::Sender<()>>,
    cancel: oneshot::Sender<()>,
}

type Current = (String, Arc<EngineClient>);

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

    pub fn address(&self, id: &str) -> Result<SocketAddr, String> {
        direct_address(&self.find(id)?.address.to_string())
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
            .is_some_and(|(key, _)| key == id)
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
        tokio::task::spawn_blocking(move || drafts.count())
            .await
            .map_err(message)?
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

    pub async fn pair(
        &self,
        attempt: String,
        name: String,
        address: SocketAddr,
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
        if pins.iter().any(|p| p.address == address) {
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
            let mut pair = timeout(HANDSHAKE, Pair::client(&device, address))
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
            address,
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

    pub async fn connect(&self, id: &str) -> Result<Value, String> {
        let _change = self
            .change
            .try_lock()
            .map_err(|_| "Finish the connection first.")?;
        let saved = self.find(id)?;
        let device = Device::from_file(self.root.join("device.json"))?;
        let client = Arc::new(EngineClient::direct(DirectClient::new(
            &device,
            self.address(id)?,
            &saved.certificate,
        )?));
        let welcome = check(&client).await?;
        *self.current.lock().unwrap() = Some((id.to_owned(), client));
        Ok(welcome)
    }

    pub async fn disconnect(&self) {
        let _change = self.change.lock().await;
        let current = self.current.lock().unwrap().take();
        if let Some((_, client)) = current {
            client.set_remote_enabled(false).await;
        }
    }

    pub async fn resume(&self) -> Result<Value, String> {
        let _change = self.change.lock().await;
        let client = self.client().map_err(|e| e.message)?;
        client.set_remote_enabled(false).await;
        client.set_remote_enabled(true).await;
        check(&client).await
    }

    pub fn client(&self) -> Result<Arc<EngineClient>, EngineError> {
        self.current
            .lock()
            .unwrap()
            .as_ref()
            .map(|(_, client)| client.clone())
            .ok_or_else(offline)
    }

    pub async fn request(&self, mut request: Request) -> Result<Value, EngineError> {
        use Request::*;
        if let ListSessions(list) = &mut request {
            list.watch_ends = Some(true);
        }
        if let CreateSession(session) = &request
            && session
                .profile
                .as_deref()
                .is_some_and(|name| name.starts_with("vvorkflow/"))
        {
            return Err(EngineError {
                code: ErrorCode::PermissionDenied,
                message: "Choose a shell profile on the PC.".into(),
            });
        }
        if !matches!(
            request,
            Hello(_)
                | ListProjects(_)
                | OpenFolder(_)
                | ListDirectory(_)
                | ReadFile(_)
                | WriteFile(_)
                | WatchWorktree(_)
                | UnwatchWorktree(_)
                | OpenWorkspace(_)
                | ListRecentWorkspaces(_)
                | SaveWorkspaceState(_)
                | ListProfiles(_)
                | ListSessions(_)
                | CreateSession(_)
                | AttachSession(_)
                | DetachSession(_)
                | HideSession(_)
                | WriteSession(_)
                | ResizeSession(_)
                | KillSession(_)
        ) {
            return Err(EngineError {
                code: ErrorCode::PermissionDenied,
                message: "This action is unavailable on Android.".into(),
            });
        }
        let (id, client) = self.current.lock().unwrap().clone().ok_or_else(offline)?;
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
