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
    Update {
        id: String,
        permissions: Permissions,
    },
}
#[derive(Serialize, Deserialize)]
pub struct State {
    // Older engines omit the release and the connection snapshot.
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub mail: Option<MailStatus>,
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
    pub id: String,
    pub name: String,
    pub permissions: Permissions,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Prompt {
    pub code: String,
    pub address: String,
}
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
enum Local {
    Settings(Action),
    Listen,
}
enum Change {
    Settings(Action),
    Listen,
    Pair { generation: Uuid, entry: Entry },
}
struct Waiting {
    device: Arc<Device>,
    generation: Uuid,
    incoming: oneshot::Receiver<TcpStream>,
    closed: watch::Receiver<()>,
}
enum Reply {
    View(State),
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
fn entries() -> Result<Vec<Entry>, String> {
    match std::fs::read(Device::trust_path()?) {
        Ok(data) => serde_json::from_slice(&data).map_err(error),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(error(e)),
    }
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

pub(crate) struct Manager {
    file: Option<PathBuf>,
    generation: Uuid,
    problem: Option<String>,
    root: PathBuf,
}
impl Manager {
    pub async fn start(
        root: &Path,
        settings: Option<&Path>,
        direct: &mut Option<DirectListener>,
    ) -> Self {
        let file = settings
            .filter(|_| direct.is_none())
            .map(|p| p.with_file_name("listener.json"));
        let mut manager = Self {
            file,
            generation: Uuid::new_v4(),
            problem: None,
            root: root.to_owned(),
        };
        if let Some(path) = &manager.file {
            match std::fs::read(path) {
                Ok(data) => {
                    let restore = async {
                        if let Some(address) =
                            serde_json::from_slice::<Option<String>>(&data).map_err(error)?
                        {
                            *direct = Some(
                                DirectListener::open(root, direct_address(&address)?, false)
                                    .await?,
                            );
                        }
                        Ok::<(), String>(())
                    }
                    .await;
                    manager.problem = restore.err();
                }
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    manager.problem = Some(error(e))
                }
                _ => {}
            }
        }
        manager
    }

    pub async fn apply(&mut self, cmd: Command, direct: &mut Option<DirectListener>) {
        if !cmd.reply.is_closed() {
            let _ = cmd.reply.send(self.change(cmd.change, direct).await);
        }
    }

    async fn change(
        &mut self,
        change: Change,
        direct: &mut Option<DirectListener>,
    ) -> Result<Reply, String> {
        let managed = self.file.is_some();
        if !managed && !matches!(change, Change::Settings(Action::Read)) {
            return Err("This engine is managed outside the app.".into());
        }
        match change {
            Change::Settings(Action::Read) => {}
            Change::Settings(Action::Bind { address }) => {
                let next = address.as_deref().map(direct_address).transpose()?;
                let current = direct
                    .as_ref()
                    .map(|d| d.listener.local_addr())
                    .transpose()
                    .map_err(error)?;
                if current != next || self.problem.is_some() {
                    let listener = match next {
                        Some(address) => {
                            Some(DirectListener::open(&self.root, address, true).await?)
                        }
                        None => None,
                    };
                    write(self.file.as_ref().unwrap(), &next)?;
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
            Change::Settings(Action::Update { id, permissions }) => {
                let mut all = entries()?;
                let index = all
                    .iter()
                    .position(|e| fingerprint(e).as_ref() == Ok(&id))
                    .ok_or("Device not found.")?;
                if permissions.is_empty() {
                    all.remove(index);
                } else {
                    all[index].permissions = permissions;
                }
                save(all, direct.as_ref())?;
            }
            Change::Listen => {
                let d = direct
                    .as_ref()
                    .ok_or("Enable external connections first.")?;
                return Ok(Reply::Ready(Waiting {
                    incoming: d.pairing.wait()?,
                    device: d.device.clone(),
                    generation: self.generation,
                    closed: d.lifetime.subscribe(),
                }));
            }
            Change::Pair { generation, entry } => {
                if entry.permissions.is_empty() || self.generation != generation || direct.is_none()
                {
                    return Err(EXPIRED.into());
                }
                let mut all = entries()?;
                if all.iter().any(|e| e.certificate == entry.certificate) {
                    return Err(
                        "This device is paired. Remove the old pairing before pairing again."
                            .into(),
                    );
                }
                all.push(entry);
                save(all, direct.as_ref())?;
                return Ok(Reply::Done);
            }
        }
        let devices = entries().and_then(|items| {
            items
                .into_iter()
                .map(|entry| {
                    Ok(PairedDevice {
                        id: fingerprint(&entry)?,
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
            version: Some(crate::ENGINE_VERSION.to_owned()),
            mail: None,
            address: direct
                .as_ref()
                .map(|d| d.listener.local_addr().map(|a| a.to_string()))
                .transpose()
                .map_err(error)?,
            devices: devices.unwrap_or_default(),
            addresses: addresses(),
            managed,
            problem,
        }))
    }
}

fn save(all: Vec<Entry>, direct: Option<&DirectListener>) -> Result<(), String> {
    let path = Device::trust_path()?;
    if let Some(d) = direct {
        let mut active = d.trust.lock().unwrap();
        let next = if all.is_empty() {
            Trust::default()
        } else {
            active.build(all.clone(), &d.device)?
        };
        write(&path, &all)?;
        *active = next;
        Ok(())
    } else {
        write(&path, &all)
    }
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

async fn listen<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    tx: &Sender,
) -> Result<(), String> {
    let Reply::Ready(Waiting {
        incoming,
        device,
        generation,
        mut closed,
    }) = dispatch(tx, Change::Listen).await?
    else {
        unreachable!()
    };
    let pair = async {
        let stream = tokio::select! {
            result=timeout(WAIT,incoming)=>result.map_err(|_|EXPIRED)?.map_err(|_|EXPIRED)?,
            _=ws.next()=>return Err(EXPIRED.to_owned()),
        };
        let mut connection = timeout(
            Duration::from_secs(10),
            pairing::IncomingPair::accept(stream, &device),
        )
        .await
        .map_err(|_| EXPIRED)??;
        send(ws, &Ok::<_, String>(&connection.prompt)).await?;
        timeout(REVIEW, async {
            let (permissions, ()) =
                tokio::try_join!(read::<_, Permissions>(ws), connection.approved())?;
            tokio::select! {
                biased;
                _ = ws.next() => return Err(EXPIRED.to_owned()),
                result = connection.commit() => result?,
            }
            let entry = Entry {
                name: connection.prompt.address.clone(),
                certificate: connection.peer.clone(),
                permissions,
            };
            dispatch(tx, Change::Pair { generation, entry }).await?;
            connection.finish().await
        })
        .await
        .map_err(|_| EXPIRED)?
    };
    tokio::select! {
        biased;
        _=closed.changed()=>Err(EXPIRED.into()),
        result=pair=>result,
    }
}
pub(crate) async fn serve<S: AsyncRead + AsyncWrite + Unpin>(
    mut ws: WebSocketStream<S>,
    tx: &Sender,
    mail: &crate::mailbox::Mail,
) {
    match timeout(Duration::from_secs(5), read(&mut ws)).await {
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
        Ok(Ok(Local::Listen)) => {
            let result = listen(&mut ws, tx).await;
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
    let (mut ws, _) = tokio_tungstenite::client_async(format!("ws://localhost{PATH}"), stream)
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
    let mut ws = connect(endpoint, Local::Listen).await?;
    let prompt = read::<_, Result<Prompt, String>>(&mut ws).await??;
    let answer = tokio::select! {
        value=review.confirm(prompt)=>value?,
        refused=read::<_,Result<(),String>>(&mut ws)=>return refused?,
    };
    send(&mut ws, &answer).await?;
    read::<_, Result<(), String>>(&mut ws).await?
}
pub async fn pair(device: &Device, address: &str, review: Review) -> Result<String, String> {
    let address = direct_address(address.strip_prefix("wss://").unwrap_or(address))?;
    timeout(REVIEW, pairing::dial(device, address, review))
        .await
        .map_err(|_| EXPIRED)?
}
