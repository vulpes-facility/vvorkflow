//! Mail between explicitly registered programs in a workspace or on trusted peer engines.
//! The registration connection owns the address. Commands use short-lived
//! connections and a separate credential, never the public address.
mod activity;
mod cli;
mod codex;
pub(crate) mod discovery;
pub(crate) mod handover;
mod history;
mod holds;
mod ide;
mod identity;
mod ids;
pub(crate) mod peers;
mod registration;
mod resume;
mod rooms;
mod session_host;
mod subscriptions;
pub(crate) use activity::now_ms;
pub use cli::{cli, status_line};
pub(crate) use ide::{IdeCaller, launch_fields};
pub(crate) use registration::clear_stale_credentials;

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use vvorkflow_protocol::locks;

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{Notify, oneshot, watch};
use tokio::time::{Instant, timeout, timeout_at};
use tokio_tungstenite::{WebSocketStream, tungstenite::Message};
use uuid::Uuid;
use vvorkflow_protocol::{MailAgent as Agent, MailRun};

use crate::connection::Shared;

pub(crate) const PATH: &str = "/mailbox/v1";
const MAX_PENDING: usize = 64;
const DEFAULT_PAGE: usize = 20;
const MAX_PAGE: usize = 50;
const MAX_SENT: usize = 1024;
const QUEUE_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Serialize, Deserialize)]
enum Request {
    #[serde(rename = "session.matchProcesses")]
    MatchProcesses(Box<session_host::MatchProcesses>),
    Configure(Vec<peers::Destination>),
    ClaudeUsage {
        session: String,
        key: Uuid,
        report: crate::agent_tools::usage::ClaudeReport,
    },
    QueueHeld {
        native: Uuid,
        key: Uuid,
        kind: holds::Kind,
    },
    Hold {
        agent: Agent,
        native: Uuid,
        key: Uuid,
        action: holds::Action,
    },
    Reattach {
        seen: Option<Uuid>,
        agent: Agent,
        native: Uuid,
        key: Uuid,
    },
    Register {
        scope: registration::Scope,
        monitor: Option<Uuid>,
        agent: Agent,
        native: Uuid,
    },
    Codex {
        key: Uuid,
        native: Uuid,
        turn: Uuid,
        event: codex::Event,
    },
    Monitor(ClaudeMonitor),
    Plugin {
        processes: Vec<u32>,
        agent: Agent,
        key: Uuid,
        native: Uuid,
        command: Option<Command>,
    },
    /// A `vv ide` command, only on the local endpoint. A new request, so that
    /// an earlier engine refuses it.
    Ide {
        processes: Vec<u32>,
        agent: Agent,
        key: Uuid,
        native: Uuid,
        command: crate::ide::commands::IdeCommand,
    },
}

/// The plugin monitor of a Claude Code session: the conversation that the
/// session had when it started the monitor, and the key of its terminal.
#[derive(Serialize, Deserialize, Clone, Copy)]
struct ClaudeMonitor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    seen: Option<Uuid>,
    conversation: Option<Uuid>,
    terminal: Option<Uuid>,
}

#[derive(Serialize, Deserialize)]
enum Command {
    Whoami,
    List,
    History {
        cursor: Option<Uuid>,
        limit: usize,
    },
    // A new command, so that an earlier engine refuses it.
    RoomHistory {
        room: String,
        cursor: Option<Uuid>,
        limit: usize,
    },
    Rooms(Option<String>),
    Subscriptions,
    Subscribe {
        topic: String,
        enabled: bool,
    },
    // A new command, so that an earlier engine refuses it, and a CLI never
    // turns a scoped subscription into a wider one.
    SubscribeScoped {
        topic: String,
        scopes: Vec<subscriptions::Scope<String>>,
        enabled: bool,
    },
    Join {
        room: String,
        description: Option<String>,
    },
    Leave(String),
    Describe {
        room: String,
        description: String,
    },
    Broadcast {
        room: String,
        key: String,
        body: String,
    },
    Send {
        target: Target<String>,
        key: String,
        body: String,
    },
    Inbox,
    Ack(String),
    Listen,
    ContinueListen(Uuid),
    CheckExit,
    /// End the run after `/clear` and offer its mailbox to the next
    /// conversation in the same terminal.
    Clear,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
enum Target<I = Uuid> {
    Agent(I),
    Reply(I),
    RoomReply(I),
}

#[derive(Serialize, Deserialize)]
enum Response {
    ResumeTurn {
        endpoint: String,
    },
    Redirect {
        endpoint: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        seen: Option<Uuid>,
    },
    Data(Value),
    Notice,
    Ended,
    Verify,
    Confirmed,
    Queue(Uuid),
    Withdraw(Uuid),
    // The owner finished handling the preceding Withdraw on this socket.
    Settled,
    Error(String),
}

#[derive(Clone, Serialize, Deserialize)]
struct Letter {
    // Only the receiving run decides whether to announce this delivery.
    #[serde(skip)]
    muted: bool,
    // On the wire from is the run. In a local inbox from is the stable
    // address, with the original run retained only for replies.
    #[serde(skip)]
    sender_run: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    room: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    broadcast: bool,
    id: Uuid,
    from: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    reply_to: Option<Uuid>,
    body: String,
    // The room send of this letter, for the history. Only the peer packet
    // carries it, never the inbox or the DM list of an agent.
    #[serde(skip)]
    group: Option<Uuid>,
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    room: Option<String>,
    // A lost response reserves the same message and destination across reconnects.
    pending: Option<(Uuid, Uuid)>,
    id: Uuid,
    target: Target,
    digest: [u8; 32],
}

// The latest arrival identifies a wake, independently of earlier pending mail.
// A slow listener can coalesce consecutive changes in the watch channel.
#[derive(Clone, Default, Serialize, Deserialize)]
struct Signal {
    // Only the owner interprets a hook end. A new registration supersedes it.
    #[serde(default)]
    checks: u64,
    #[serde(default)]
    confirmed: u64,
    #[serde(default)]
    held: bool,
    batch: Option<Uuid>,
    via_hook: bool,
    thread: Option<Uuid>,
    // A slow owner can skip a whole batch. Only the latest drain needs
    // confirmation. Replacing the sender also releases a superseded wait.
    #[serde(skip)]
    settled: Option<watch::Sender<()>>,
}

impl Signal {
    fn confirm(sender: &watch::Sender<Self>) {
        sender.send_if_modified(|signal| {
            if signal.confirmed == signal.checks {
                return false;
            }
            signal.confirmed = signal.checks;
            true
        });
    }

    fn drain(&mut self) -> Option<watch::Receiver<()>> {
        self.batch = None;
        if self.held {
            return None;
        }
        self.wait_for_owner()
    }

    fn wait_for_owner(&mut self) -> Option<watch::Receiver<()>> {
        if self.thread.is_none() || self.via_hook {
            return None;
        }
        let (tx, rx) = watch::channel(());
        self.settled = Some(tx);
        Some(rx)
    }
}

#[derive(Serialize, Deserialize)]
struct Member {
    #[serde(default)]
    holds: HashMap<String, holds::Kind>,
    address: Uuid,
    rooms: rooms::Rooms,
    subscriptions: subscriptions::Subscriptions,
    changes: VecDeque<subscriptions::Change>,
    broadcasts: HashMap<String, rooms::Broadcast>,
    agent: Agent,
    workspace: String,
    binding: (Uuid, Uuid),
    #[serde(skip)]
    _credential: Option<registration::Credential>,
    #[serde(skip)]
    origin: Option<registration::Workspace>,
    monitor_key: Option<Uuid>,
    // The order of the registration of a Claude Code run among all of them,
    // and the key of the terminal whose session it continues in another
    // conversation: the key that a registration from a /clear or a resume
    // validated, or none without a key. A repeated registration that
    // continues a session counts again with its own key; a compaction
    // changes nothing.
    registration: u64,
    continues: Option<Uuid>,
    #[serde(with = "handover::letters")]
    pending: VecDeque<Letter>,
    #[serde(skip)]
    marker: Option<resume::Marker>,
    unavailable: Option<Uuid>,
    sent: HashMap<String, Receipt>,
    unconfirmed: std::collections::HashSet<(Uuid, Uuid)>,
    #[serde(with = "handover::signal")]
    signal: watch::Sender<Signal>,
    turn: codex::Turn,
}

#[derive(Default)]
pub(crate) struct Mail {
    pub(crate) device: Option<Arc<crate::Device>>,
    runs: Mutex<HashMap<Uuid, Member>>,
    transfer: handover::Transfer,
    // Always take the live registry lock before this one.
    resumes: Mutex<resume::Resumes>,
    // Wakes the monitors when a Claude Code run registers or ends.
    claude_runs: Notify,
    registrations: std::sync::atomic::AtomicU64,
    peers: peers::Peers,
    activity: activity::Activity,
    history: history::History,
    // The runs give their credential files back to this one, so it goes
    // after them.
    credentials: registration::Credentials,
}

enum Answer {
    Moving,
    Once(Value),
    Drained(watch::Receiver<()>, Value),
    Forward(tokio::sync::oneshot::Receiver<Result<Value, &'static str>>),
    /// An answer that a thread of the mailbox gives after its earlier work,
    /// such as a page of the history after the earlier changes.
    Later(oneshot::Receiver<Result<Value, &'static str>>),
    Broadcast(Vec<(Uuid, Result<Answer, &'static str>)>),
    Listen(watch::Receiver<Signal>),
    Turn(tokio::sync::oneshot::Receiver<()>),
}

impl Mail {
    pub(crate) fn new(device: Option<Arc<crate::Device>>) -> Self {
        Self {
            device,
            ..Self::default()
        }
    }

    pub(crate) fn with_profile(mut self, profile: Option<Arc<crate::access::Profile>>) -> Self {
        self.credentials.profile = profile;
        self
    }

    /// Keep the mail history in the private mail profile of this endpoint.
    pub(crate) fn with_history(mut self, endpoint: &crate::Endpoint) -> Self {
        self.history = history::History::new(endpoint, self.activity.notifier());
        self
    }
}

impl Member {
    fn enqueue(&mut self, mut letter: Letter, address: Uuid) -> Result<(), &'static str> {
        if self.pending.len() >= MAX_PENDING {
            return Err("The inbox is full.");
        }
        self.protect_mail()?;
        letter.sender_run = Some(letter.from);
        letter.from = address;
        let topic = if letter.room.is_some() {
            "room.message"
        } else {
            self.confirmed_dm(address);
            "dm.received"
        };
        letter.muted = !self.subscriptions.contains(topic);
        if !letter.muted {
            self.notify(letter.id);
        }
        self.pending.push_back(letter);
        Ok(())
    }

    fn confirmed_dm(&mut self, partner: Uuid) {
        self.subscriptions.partner(partner);
    }

    /// Keeps the receipt of a send, and the partner of a DM.
    fn sent(&mut self, key: String, receipt: Receipt, partner: Option<Uuid>) {
        if let Some(partner) = partner {
            self.confirmed_dm(partner);
        }
        self.sent.insert(key, receipt);
    }

    fn remaining(&self) -> usize {
        self.pending.len() + self.changes.len() + usize::from(self.unavailable.is_some())
    }

    fn notify(&mut self, message: Uuid) {
        let via_hook = self.holds.is_empty() && self.turn.notify();
        self.signal.send_modify(|s| {
            s.batch = Some(message);
            s.via_hook = via_hook;
        });
    }
}

/// A Claude Code run that a monitor follows: its id among the members, which
/// a resume of its conversation does not reuse, its signal, its conversation,
/// and the order of its registration.
struct FollowedRun {
    id: Uuid,
    signal: watch::Receiver<Signal>,
    conversation: Uuid,
    registration: u64,
}

/// The run of a registration, the signal of a new run, and the answer of its
/// credential file, which the caller awaits after the lock of the mailbox.
type Registered = (
    Uuid,
    Option<watch::Receiver<Signal>>,
    Option<registration::Written>,
);

impl Mail {
    fn members(&self) -> std::sync::MutexGuard<'_, HashMap<Uuid, Member>> {
        locks::lock(&self.runs)
    }

    // A repeated startup hook (for example after context compaction) must
    // neither duplicate the address nor take ownership from the first run.
    fn register(
        &self,
        workspace: String,
        agent: Agent,
        binding: (Uuid, Uuid),
        local: Option<(&crate::Endpoint, registration::Workspace, Uuid)>,
        monitor_key: Option<Uuid>,
        saved: Option<history::Restored>,
    ) -> Result<Registered, &'static str> {
        // The lock guards memory only. The path of the marker comes from the
        // identity key, which is a file, and the credential file is written
        // on its own thread.
        let marker = local
            .as_ref()
            .map(|(ep, _, address)| resume::Marker::new(ep, *address, &workspace))
            .transpose()?;
        let mut members = self.members();
        if self.frozen() {
            return Err(handover::BUSY);
        }
        if let Some((&id, member)) = members
            .iter_mut()
            .find(|(_, m)| m.agent == agent && m.binding.1 == binding.1)
        {
            if member.workspace != workspace {
                return Err("This conversation is already registered in another workspace.");
            }
            if let (Some(origin), Some((_, target, _))) = (&mut member.origin, &local) {
                origin.narrow(target)?;
            }
            if agent == Agent::Claude && local.as_ref().is_some_and(|(_, w, _)| w.continues()) {
                member.registration = self.next_registration();
                member.continues = monitor_key;
                self.claude_runs.notify_waiters();
            }
            Signal::confirm(&member.signal);
            return Ok((id, None, local.map(|_| self.credentials.after(Ok(())))));
        }
        let (credential, written) = local
            .as_ref()
            .map(|(ep, _, _)| self.credentials.issue(ep, agent, binding.1, binding.0))
            .unzip();
        let id = Uuid::new_v4();
        let address = local.as_ref().map_or(id, |(_, _, address)| *address);
        let continues =
            monitor_key.filter(|_| local.as_ref().is_some_and(|(_, w, _)| w.continues()));
        let thread = (agent == Agent::Codex).then_some(binding.1);
        let (signal, rx) = watch::channel(Signal {
            thread,
            ..Signal::default()
        });
        members.insert(
            id,
            Member {
                holds: Default::default(),
                address,
                rooms: Default::default(),
                subscriptions: Default::default(),
                changes: VecDeque::new(),
                broadcasts: Default::default(),
                agent,
                workspace,
                binding,
                _credential: credential,
                origin: local.map(|(_, origin, _)| origin),
                monitor_key,
                registration: self.next_registration(),
                continues,
                pending: VecDeque::new(),
                marker,
                unavailable: None,
                sent: HashMap::new(),
                unconfirmed: Default::default(),
                signal,
                turn: codex::Turn::default(),
            },
        );
        self.restore(&mut members, id, saved);
        self.refresh_subscriptions(&mut members, None);
        self.peers.changed();
        self.activity.changed();
        if agent == Agent::Claude {
            self.claude_runs.notify_waiters();
        }
        Ok((id, Some(rx), written))
    }

    fn next_registration(&self) -> u64 {
        self.registrations
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            + 1
    }

    /// The run that a Claude Code monitor follows next, with its conversation
    /// and the order of its registration (docs/architecture/mail.md, "Agent
    /// registration"). After a run that the monitor followed, registered at
    /// the order `after`, a continuation of the session takes over at once:
    /// the latest Claude Code run with the key of the terminal of the monitor
    /// whose SessionStart came from a /clear or a resume later. Otherwise the
    /// monitor takes the run of its conversation. A monitor that knows no
    /// conversation and followed no run takes the only Claude Code run of its
    /// terminal. A run that started anew, such as a nested `claude -p`, never
    /// continues the session, and the monitor never chooses between two runs
    /// of other sessions: it waits.
    async fn monitor(&self, monitor: ClaudeMonitor, after: Option<u64>) -> FollowedRun {
        loop {
            let changed = self.claude_runs.notified();
            {
                let members = self.members();
                let claude = || members.iter().filter(|(_, m)| m.agent == Agent::Claude);
                let own = || {
                    monitor
                        .conversation
                        .and_then(|id| claude().find(|(_, m)| m.binding.1 == id))
                };
                let only = || {
                    let mut runs = claude().filter(|(_, m)| in_terminal(m, monitor));
                    runs.next().filter(|_| runs.next().is_none())
                };
                let next = match after {
                    Some(after) => continuation(&members, monitor, after).or_else(own),
                    None if monitor.conversation.is_some() => own(),
                    None => only(),
                };
                if let Some((&id, run)) = next {
                    return FollowedRun {
                        id,
                        signal: run.signal.subscribe(),
                        conversation: run.binding.1,
                        registration: run.registration,
                    };
                }
            }
            changed.await;
        }
    }

    /// Keeps the entries of the runs that are still registered.
    fn keep_live<T>(&self, runs: &mut HashMap<Uuid, T>) {
        let members = self.members();
        runs.retain(|id, _| members.contains_key(id));
    }

    /// Returns when a continuation of the session of `monitor` registered
    /// after the order `after`.
    async fn continued(&self, monitor: ClaudeMonitor, after: u64) {
        loop {
            let changed = self.claude_runs.notified();
            if continuation(&self.members(), monitor, after).is_some() {
                return;
            }
            changed.await;
        }
    }

    fn unregister(&self, members: &mut HashMap<Uuid, Member>, id: Uuid) {
        if self.frozen() {
            locks::lock(&self.transfer.ended).insert(id);
            return;
        }
        self.end(members, id, None);
    }

    fn end(&self, members: &mut HashMap<Uuid, Member>, id: Uuid, offer: Option<resume::Handoff>) {
        if let Some(member) = members.remove(&id) {
            locks::lock(&self.transfer.waiting).remove(&id);
            if member.agent == Agent::Claude {
                self.claude_runs.notify_waiters();
            }
            locks::lock(&self.resumes).keep(member, offer);
            self.refresh_subscriptions(members, None);
            self.peers.changed();
            self.activity.changed();
        }
    }

    /// The answer of an explicit unregister. It comes after the earlier work
    /// on the credential files, so after the removal that the end of the run
    /// queued, also when the run had already ended.
    fn unregistered(&self) -> Answer {
        Answer::Later(self.credentials.after(Ok(Value::Null)))
    }

    fn plugin(
        &self,
        agent: Agent,
        key: Uuid,
        native: Uuid,
        command: Option<Command>,
        caller: Option<(&str, &str)>,
    ) -> Result<Answer, &'static str> {
        let mut members = self.members();
        if self.frozen() {
            return Err(handover::BUSY);
        }
        let Some((&id, member)) = members
            .iter_mut()
            .find(|(_, m)| m.agent == agent && m.binding == (key, native))
        else {
            return match command {
                None => Ok(self.unregistered()),
                Some(Command::Clear | Command::CheckExit) => Ok(Answer::Once(Value::Null)),
                Some(_) => Err("No registered run for this conversation."),
            };
        };
        if let (Some(terminal), Some(origin)) = (caller, &member.origin)
            && !origin.includes(terminal)
        {
            return Err(registration::OTHER_TERMINAL);
        }
        let Some(command) = command else {
            self.unregister(&mut members, id);
            return Ok(self.unregistered());
        };
        let address = member.address;
        let value = match command {
            Command::Whoami => {
                json!({"id":address,"agent":agent,"workspace":activity::label(&member.workspace),
                    "machine":self.peers.machine, "terminal":member.origin.as_ref().and_then(|o| o.terminal())})
            }
            Command::History { cursor, limit } => {
                let page = self.history.page(address, None, cursor, limit);
                return page.map(Answer::Later);
            }
            Command::RoomHistory {
                room,
                cursor,
                limit,
            } => {
                rooms::validate(&room)?;
                let page = self.history.page(address, Some(&room), cursor, limit);
                return page.map(Answer::Later);
            }
            Command::Rooms(None) => {
                let joined = member.rooms.keys().collect::<Vec<_>>();
                json!({"self":address,"joined":joined,"rooms":self.directory(&members)})
            }
            Command::List | Command::Rooms(Some(_)) => {
                let room = if let Command::Rooms(Some(name)) = command {
                    rooms::validate(&name)?;
                    Some(
                        self.directory(&members)
                            .into_iter()
                            .find(|r| r.id == name)
                            .ok_or("No such room.")?,
                    )
                } else {
                    None
                };
                let mut peers: Vec<_> = members
                    .iter()
                    .filter(|(other, _)| room.is_some() || **other != id)
                    .map(|(_, m)| {
                        json!({"id":m.address,"agent":m.agent,
                        "workspace":activity::label(&m.workspace),"machine":self.peers.machine})
                    })
                    .collect();
                self.peers.list(&mut peers);
                if let Some(room) = room {
                    peers.retain(|peer| room.members.iter().any(|run| peer["id"] == *run));
                    json!({"self":address,"room":room.id,"description":room.description,"members":peers})
                } else {
                    json!({"self":address,"peers":peers})
                }
            }
            Command::Join { room, description } => {
                self.change_room(&mut members, id, room, description, false)?
            }
            Command::Describe { room, description } => {
                self.change_room(&mut members, id, room, Some(description), true)?
            }
            Command::Leave(room) => {
                rooms::validate(&room)?;
                let left = self.update_rooms(member, |rooms| {
                    rooms.remove(&room);
                });
                if left {
                    self.history.room_event(
                        &room,
                        history::Record::Leave {
                            id: Uuid::new_v4(),
                            time_ms: self.history.now(),
                            agent: history::Party::local(member),
                        },
                    );
                    self.refresh_subscriptions(&mut members, None);
                    self.peers.changed();
                    self.activity.changed();
                }
                json!({"room":room,"left":left})
            }
            Command::Broadcast { room, key, body } => {
                return self.broadcast(&mut members, id, room, key, body);
            }
            Command::Subscriptions => member.subscriptions.list(),
            Command::Subscribe { topic, enabled } => {
                member.subscriptions.update(&topic, enabled)?;
                self.refresh_subscriptions(&mut members, None);
                members[&id].subscriptions.list()
            }
            Command::SubscribeScoped {
                topic,
                scopes,
                enabled,
            } => {
                let agents = self.visible_agents(&members);
                let scopes = scopes
                    .into_iter()
                    .map(|scope| scope.resolve(&agents))
                    .collect::<Result<Vec<_>, _>>()?;
                let member = members.get_mut(&id).unwrap();
                member.subscriptions.change(&topic, &scopes, enabled)?;
                self.refresh_subscriptions(&mut members, None);
                members[&id].subscriptions.list()
            }
            Command::Inbox => {
                // Muted mail must not hide the items that triggered a wake.
                let mut batch = member
                    .warning()
                    .into_iter()
                    .chain(member.pending.iter().filter(|m| !m.muted).map(|m| json!(m)))
                    .chain(member.changes.iter().map(|c| json!(c)))
                    .take(8)
                    .collect::<Vec<_>>();
                if !batch.is_empty() {
                    member.turn.read();
                }
                batch.extend(
                    member
                        .pending
                        .iter()
                        .filter(|m| m.muted)
                        .take(8 - batch.len())
                        .map(|m| json!(m)),
                );
                Value::Array(batch)
            }
            Command::Ack(input) => {
                let message = ids::resolve(&input, member.pending_ids())?;
                if member.unavailable == Some(message) {
                    member.unavailable = None;
                } else if let Some(index) = member.pending.iter().position(|m| m.id == message) {
                    if let Some(letter) = member.pending.remove(index) {
                        self.acknowledged(id, member.address, &letter);
                    }
                } else if let Some(index) = member
                    .changes
                    .iter()
                    .position(|change| change.id == message)
                {
                    member.changes.remove(index);
                } else {
                    return Err("No pending item with this ID.");
                }
                member.clear_marker();
                let mut result = json!({"remaining":member.remaining()});
                if member.signal.borrow().batch.is_some()
                    && member.unavailable.is_none()
                    && member.changes.is_empty()
                    && member.pending.iter().all(|m| m.muted)
                {
                    // Muted mail stays readable but cannot hold a notification open.
                    if member.remaining() > 0 {
                        result["drained"] = json!(true);
                    }
                    member.turn.drained();
                    let mut wait = None;
                    member.signal.send_modify(|s| wait = s.drain());
                    if let Some(rx) = wait {
                        return Ok(Answer::Drained(rx, result));
                    }
                }
                result
            }
            Command::Listen | Command::ContinueListen(_) => {
                return Ok(Answer::Listen(member.signal.subscribe()));
            }
            Command::CheckExit => {
                member.signal.send_modify(|s| s.checks += 1);
                Value::Null
            }
            Command::Clear => {
                let offer = resume::Handoff::new(member.origin.as_ref(), caller);
                self.end(&mut members, id, offer);
                return Ok(Answer::Once(Value::Null));
            }
            Command::Send { target, key, body } => {
                rooms::check_message(&key, &body)?;
                if member.broadcasts.contains_key(&key) {
                    return Err("This key already names a broadcast.");
                }
                let target = self.resolve_target(&members, id, target, &key)?;
                return self.send(&mut members, id, target, key, body, None);
            }
        };
        Ok(Answer::Once(value))
    }

    fn send(
        &self,
        members: &mut HashMap<Uuid, Member>,
        id: Uuid,
        target: Target,
        key: String,
        body: String,
        broadcast: Option<(&str, Uuid)>,
    ) -> Result<Answer, &'static str> {
        let member = &members[&id];
        let digest: [u8; 32] = Sha256::digest(body.as_bytes()).into();
        let (message, to, previous, room, partner) = if let Some(receipt) = member.sent.get(&key) {
            if receipt.target != target || receipt.digest != digest {
                return Err("This key already names a different message.");
            }
            let Some((link, to)) = receipt.pending else {
                return Ok(Answer::Once(json!({"id":receipt.id,"duplicate":true})));
            };
            (receipt.id, to, Some(link), receipt.room.clone(), None)
        } else {
            if member.sent.len() >= MAX_SENT {
                return Err("This run has reached its message limit.");
            }
            // A reply goes to the original run, but contacts use public addresses.
            let (to, room, partner) = match target {
                Target::Agent(to) => match broadcast {
                    Some((name, _)) => (to, Some(name.to_owned()), None),
                    None => (self.destination(members, to)?, None, Some(to)),
                },
                Target::Reply(parent) | Target::RoomReply(parent) => {
                    let original = member
                        .pending
                        .iter()
                        .find(|m| m.id == parent)
                        .ok_or("Reply before acknowledging the message.")?;
                    if original.room.is_some() != matches!(target, Target::RoomReply(_)) {
                        return Err("Use the reply command for the original inbox.");
                    }
                    (
                        original.sender_run.ok_or("Unknown sender run.")?,
                        original.room.clone(),
                        original.room.is_none().then_some(original.from),
                    )
                }
            };
            (Uuid::new_v4(), to, None, room, partner)
        };
        let reply_to = match target {
            Target::Reply(parent) | Target::RoomReply(parent) => Some(parent),
            Target::Agent(_) => None,
        };
        if let Some(name) = &room
            && (!member.rooms.contains_key(name)
                || members
                    .get(&to)
                    .is_some_and(|other| !other.rooms.contains_key(name)))
        {
            return Err("Both runs must still belong to this room.");
        }
        let letter = Letter {
            muted: false,
            sender_run: None,
            room: room.clone(),
            broadcast: broadcast.is_some(),
            id: message,
            from: id,
            reply_to,
            body,
            group: broadcast.map(|(_, group)| group),
        };
        let mut receipt = Receipt {
            room,
            id: message,
            target,
            digest,
            pending: None,
        };
        let address = member.address;
        let entry = history::Entry::new(
            &letter,
            history::Party::local(member),
            id,
            self.history.now(),
        );
        let owner = member.owner();
        let own = letter.group.map(|_| message);
        if !members.contains_key(&to) {
            let recipient = self.peers.describe(to);
            let forwarded = self.peers.forward(to, &key, letter, previous);
            // A retry keeps the record of the first attempt.
            if previous.is_none()
                && let Some(run) = &recipient
            {
                let delivery = if forwarded.is_ok() {
                    history::Delivery::Pending
                } else {
                    history::Delivery::Failed
                };
                let recipient = history::Recipient::new(history::Party::of(run), delivery, own);
                self.history.record(&entry, &recipient, Some(&owner), None);
            }
            let (link, rx) = forwarded?;
            receipt.pending = Some((link, to));
            // Only a receipt from the peer confirms a new DM partner.
            members.get_mut(&id).unwrap().sent(key, receipt, None);
            return Ok(Answer::Forward(rx));
        }
        let recipient = members
            .get_mut(&to)
            .filter(|_| previous.is_none() && id != to)
            .ok_or("No such peer or cannot send to yourself.")?;
        // A refused letter is a failed delivery in the ledger of the sender.
        let full = recipient.pending.len() >= MAX_PENDING;
        let enqueued = recipient.enqueue(letter.clone(), address);
        let delivery = match (&enqueued, full) {
            (Ok(()), _) => history::Delivery::Accepted,
            (Err(_), true) => history::Delivery::Full,
            (Err(_), false) => history::Delivery::Failed,
        };
        let party = history::Party::local(recipient);
        let receiver = enqueued.is_ok().then(|| recipient.owner());
        let delivered = history::Recipient::new(party, delivery, own);
        self.history
            .record(&entry, &delivered, Some(&owner), receiver.as_ref());
        enqueued?;
        members.get_mut(&id).unwrap().sent(key, receipt, partner);
        Ok(Answer::Once(json!({"id":message,"duplicate":false})))
    }
}

async fn write<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    reply: Response,
) -> bool {
    let Ok(text) = serde_json::to_string(&reply) else {
        return false;
    };
    matches!(
        timeout(Duration::from_secs(10), ws.send(Message::text(text))).await,
        Ok(Ok(()))
    )
}

// The owner may still be adding the notice. Allow time for both queue
// operations and the reply. Only one withdrawal can be outstanding on
// this private registration socket.
async fn settled<S: AsyncRead + AsyncWrite + Unpin>(ws: &mut WebSocketStream<S>) -> bool {
    let deadline = QUEUE_TIMEOUT * 2 + Duration::from_secs(5);
    matches!(
        timeout(deadline, ws.next()).await,
        Ok(Some(Ok(Message::Text(text)))) if text.len() <= 32
            && matches!(serde_json::from_str(&text), Ok(Response::Settled))
    )
}

fn in_terminal(member: &Member, monitor: ClaudeMonitor) -> bool {
    monitor.terminal.is_some() && member.monitor_key == monitor.terminal
}

/// The latest continuation of the session of `monitor`: a Claude Code run
/// whose SessionStart came from a /clear or a resume after the order
/// `after`, with the key of the terminal of the monitor in that registration.
fn continuation(
    members: &HashMap<Uuid, Member>,
    monitor: ClaudeMonitor,
    after: u64,
) -> Option<(&Uuid, &Member)> {
    members
        .iter()
        .filter(|(_, m)| {
            m.agent == Agent::Claude
                && m.continues.is_some()
                && m.continues == monitor.terminal
                && m.registration > after
        })
        .max_by_key(|(_, m)| m.registration)
}

/// The notices of a Claude Code monitor while its session lives
/// (docs/architecture/mail.md, "Agent registration"): it follows each run of
/// its session in turn, and ends only with its connection. A run that ends
/// ends no monitor, and a batch gets its notice once: the monitor keeps the
/// last batch of each live run that it followed, by the id of the run, so a
/// return to a run gives no second notice, and a resumed conversation, a new
/// run, announces its mail.
async fn follow<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    shared: &Shared,
    mut monitor: ClaudeMonitor,
) {
    let mut delivered = HashMap::<Uuid, Option<Uuid>>::new();
    let mut after = None;
    let mut committed = shared.mail.transfer.committed.subscribe();
    let mut latest = monitor.seen;
    loop {
        let FollowedRun {
            id: run,
            signal: mut rx,
            conversation,
            registration,
        } = tokio::select! {
            _ = ws.next() => return,
            _ = async { let _ = committed.wait_for(|value| *value).await; } => {
                redirect(ws, shared, latest).await;
                return;
            },
            run = shared.mail.monitor(monitor, after) => run,
        };
        if monitor.conversation != Some(conversation) {
            monitor.conversation = Some(conversation);
            // The monitor asks for this conversation when it connects again.
            if !write(ws, Response::Data(json!({ "conversation": conversation }))).await {
                return;
            }
        }
        after = Some(registration);
        // The runs that ended forget their batches. A resumed conversation
        // is a new run with a new id.
        shared.mail.keep_live(&mut delivered);
        // A listening agent can receive the mail of the other machines.
        shared.mail.peers.listening();
        // The notices of this run, until it ends or a continuation of the
        // session takes over. A batch gets its notice only once.
        let ended = loop {
            let signal = rx.borrow_and_update().clone();
            let seen = delivered.entry(run).or_insert_with(|| monitor.seen.take());
            let batch = if signal.held { *seen } else { signal.batch };
            latest = batch;
            if batch != *seen {
                if batch.is_some() && !write(ws, Response::Notice).await {
                    return;
                }
                *seen = batch;
            }
            tokio::select! {
                _ = ws.next() => return,
                changed = rx.changed() => if changed.is_err() { break true },
                _ = async { let _ = committed.wait_for(|value| *value).await; } => {
                    redirect(ws, shared, latest).await;
                    return;
                },
                () = shared.mail.continued(monitor, registration) => break false,
            }
        };
        // A run that ends forgets its batch; a later resume is a new run.
        if ended {
            delivered.remove(&run);
        }
    }
}

// The owner socket relays Codex notices to the plugin. A monitor
// instead gets a fixed signal without the thread id or any sender text.
#[cfg(test)]
async fn events<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    rx: watch::Receiver<Signal>,
    owner: bool,
) {
    stream_events(ws, rx, owner, None).await;
}

async fn stream_events<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    mut rx: watch::Receiver<Signal>,
    owner: bool,
    mut delivered: Option<Uuid>,
) -> Option<Uuid> {
    let mut seen_checks = 0;
    let mut seen_confirmed = 0;
    loop {
        let signal = rx.borrow_and_update().clone();
        if owner {
            // A registration can supersede a check before this task wakes.
            // Send that confirmation before any newer outstanding check.
            if signal.confirmed != seen_confirmed {
                seen_confirmed = signal.confirmed;
                if !write(ws, Response::Confirmed).await {
                    return delivered;
                }
            }
            if signal.checks != seen_checks {
                seen_checks = signal.checks;
                if seen_checks > seen_confirmed && !write(ws, Response::Verify).await {
                    return delivered;
                }
            }
        }
        let wanted = if signal.held {
            // The Codex owner withdraws an outstanding notice. A listener
            // keeps its cursor so an already seen batch stays quiet.
            if owner { None } else { delivered }
        } else {
            signal
                .batch
                .filter(|_| !owner || (signal.thread.is_some() && !signal.via_hook))
        };
        if wanted != delivered {
            let reply = match (owner, signal.thread, wanted) {
                (false, _, Some(_)) => Some(Response::Notice),
                (true, Some(thread), Some(_)) => Some(Response::Queue(thread)),
                (true, Some(thread), None) => Some(Response::Withdraw(thread)),
                _ => None,
            };
            if let Some(reply) = reply {
                let withdraw = matches!(reply, Response::Withdraw(_));
                if !write(ws, reply).await {
                    return delivered;
                }
                // A fast turn can finish and consume the notice as soon
                // as ack returns. Wait for this owner to process Withdraw,
                // including any earlier Queue still in flight.
                if withdraw && !settled(ws).await {
                    return delivered;
                }
            }
            delivered = wanted;
        }
        if owner && let Some(done) = signal.settled {
            done.send_replace(());
        }
        tokio::select! {
            _ = ws.next() => return delivered,
            result = rx.changed() => if result.is_err() { return delivered; }
        }
    }
}

// The primary publishes the pointer only after it owns the profile. Wait
// for publication, including the interval before the previous owner's ACK.
async fn redirect<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    shared: &Shared,
    seen: Option<Uuid>,
) {
    let response = match successor(shared).await {
        Some(endpoint) => Response::Redirect { endpoint, seen },
        None => Response::Error(handover::BUSY.into()),
    };
    write(ws, response).await;
}

async fn successor(shared: &Shared) -> Option<String> {
    if let Some(profile) = &shared.profile {
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            if let Ok(target) =
                discovery::resolve(shared.endpoint.clone(), Some(profile.key.clone()))
                && shared.endpoint.earlier_than(&target.endpoint)
            {
                return Some(target.endpoint.name().to_owned());
            }
            if Instant::now() >= deadline || (!shared.mail.frozen() && profile.active()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }
    None
}

pub(crate) async fn serve<S: AsyncRead + AsyncWrite + Unpin>(
    mut ws: WebSocketStream<S>,
    shared: &Shared,
    deadline: Instant,
    client: u64,
) {
    let Ok(Some(Ok(Message::Text(text)))) = timeout_at(deadline, ws.next()).await else {
        return;
    };
    if text.len() > 32 * 1024 {
        return;
    }
    let Ok(request) = serde_json::from_str(&text) else {
        return;
    };
    if !matches!(&request, Request::MatchProcesses(_))
        && (shared.mail.frozen() || shared.profile.as_ref().is_some_and(|p| !p.active()))
    {
        redirect(&mut ws, shared, None).await;
        return;
    }
    let seen = match &request {
        Request::Plugin {
            command: Some(Command::ContinueListen(batch)),
            ..
        } => Some(*batch),
        _ => None,
    };
    if matches!(
        &request,
        Request::Plugin {
            command: Some(
                Command::List
                    | Command::Rooms(_)
                    | Command::Send {
                        target: Target::Agent(_),
                        ..
                    }
            ),
            ..
        }
    ) {
        shared.mail.peers.discover().await;
    }
    let answer = match request {
        // The reporting owner has already removed its queue entry.
        // Waiting here for the owner's own Withdraw would deadlock it.
        Request::QueueHeld { native, key, kind } => shared
            .mail
            .hold(
                Agent::Codex,
                native,
                key,
                holds::Action::Enter {
                    id: holds::QUEUE.into(),
                    kind,
                },
            )
            .map(|_| Answer::Once(Value::Null)),
        Request::Hold {
            agent,
            native,
            key,
            action,
        } => shared.mail.hold(agent, native, key, action),
        Request::Reattach {
            agent,
            native,
            key,
            seen,
        } => {
            registration::reattach(&mut ws, shared, agent, native, key, seen).await;
            return;
        }
        Request::MatchProcesses(request) => {
            session_host::serve(&mut ws, shared, client, *request).await;
            return;
        }
        Request::ClaudeUsage {
            session,
            key,
            report,
        } => {
            if session_host::Hosts::collect(shared, &[], Some(key), None)
                .await
                .admits(&session)
            {
                shared.usage.report(report).await;
                Ok(Answer::Once(Value::Null))
            } else {
                Err("Start in an active workspace terminal.")
            }
        }
        Request::Configure(destinations) => {
            shared.mail.configure(destinations);
            Ok(Answer::Once(Value::Null))
        }
        Request::Register {
            scope,
            monitor,
            agent,
            native,
        } => {
            if let Err(reason) =
                registration::join(&mut ws, shared, client, agent, native, scope, monitor).await
            {
                write(&mut ws, Response::Error(reason)).await;
            }
            return;
        }
        Request::Codex {
            key,
            native,
            turn,
            event,
        } => Ok(shared.mail.codex(key, native, turn, event)),
        Request::Monitor(monitor) => {
            follow(&mut ws, shared, monitor).await;
            return;
        }
        Request::Ide {
            processes,
            agent,
            key,
            native,
            command,
        } => {
            let caller = session_host::Hosts::collect(shared, &processes, None, None)
                .await
                .caller()
                .and_then(|terminal| shared.mail.ide_caller(agent, key, native, terminal));
            let response = match caller {
                Ok(caller) => match crate::ide::commands::run(shared, caller, command).await {
                    Ok(value) => Response::Data(value),
                    Err(reason) => Response::Error(reason),
                },
                Err(reason) => Response::Error(reason.into()),
            };
            write(&mut ws, response).await;
            return;
        }
        Request::Plugin {
            processes,
            agent,
            key,
            native,
            command,
        } => session_host::Hosts::collect(shared, &processes, None, None)
            .await
            .caller()
            .and_then(|caller| shared.mail.plugin(agent, key, native, command, caller)),
    };
    match answer {
        Ok(Answer::Drained(mut rx, result)) => {
            // The message is already acknowledged. A slow or unavailable
            // Codex process must not hold the caller indefinitely.
            let _ = timeout(Duration::from_secs(3), rx.changed()).await;
            write(&mut ws, Response::Data(result)).await;
        }
        Ok(Answer::Moving) => redirect(&mut ws, shared, None).await,
        Ok(Answer::Turn(rx)) => {
            let response = tokio::select! {
                _ = ws.next() => return,
                result = rx => if result.is_ok() { Response::Notice } else { Response::Ended },
            };
            // A pending hook only resumes its original turn. Repeating
            // Start here could displace a newer turn on the next engine.
            if matches!(response, Response::Ended)
                && shared.mail.frozen()
                && let Some(endpoint) = successor(shared).await
            {
                write(&mut ws, Response::ResumeTurn { endpoint }).await;
            } else {
                write(&mut ws, response).await;
            }
        }
        Ok(Answer::Listen(rx)) => {
            shared.mail.peers.listening();
            let delivered = stream_events(&mut ws, rx, false, seen).await;
            if shared.mail.frozen() {
                redirect(&mut ws, shared, delivered).await;
            } else {
                write(&mut ws, Response::Ended).await;
            }
        }
        Ok(Answer::Broadcast(deliveries)) => {
            let results = futures_util::future::join_all(deliveries.into_iter().map(
                |(to, result)| async move {
                    let result = match result {
                        Ok(Answer::Once(value)) => Ok(value),
                        Ok(Answer::Forward(rx)) => rx
                            .await
                            .unwrap_or(Err("Lost contact. Retry with the same key.")),
                        Err(reason) => Err(reason),
                        _ => unreachable!(),
                    };
                    match result {
                        Ok(receipt) => json!({"to":to, "receipt":receipt}),
                        Err(reason) => json!({"to":to, "error":reason}),
                    }
                },
            ))
            .await;
            write(&mut ws, Response::Data(json!({"deliveries":results}))).await;
        }
        Ok(Answer::Forward(rx)) => {
            let reply = match rx.await {
                Ok(Ok(value)) => Response::Data(value),
                Ok(Err(reason)) => Response::Error(reason.into()),
                Err(_) => {
                    Response::Error("Lost contact. Retry with the same key and target.".into())
                }
            };
            write(&mut ws, reply).await;
        }
        Ok(Answer::Later(rx)) => {
            let reply = match rx
                .await
                .unwrap_or(Err("The engine stopped before it answered."))
            {
                Ok(value) => Response::Data(value),
                Err(reason) => Response::Error(reason.into()),
            };
            write(&mut ws, reply).await;
        }
        Ok(Answer::Once(value)) => {
            write(&mut ws, Response::Data(value)).await;
        }
        Err(error) => {
            if error == handover::BUSY {
                redirect(&mut ws, shared, None).await;
            } else {
                write(&mut ws, Response::Error(error.into())).await;
            }
        }
    }
}

#[cfg(test)]
mod tests;
