//! Mail between explicitly registered programs in a workspace or on trusted peer engines.
//! The registration connection owns the address. Commands use short-lived
//! connections and a separate credential, never the public address.
mod activity;
mod cli;
mod codex;
pub(crate) mod peers;
pub use cli::{cli, status_line};

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{Notify, watch};
use tokio::time::{Instant, timeout, timeout_at};
use tokio_tungstenite::{WebSocketStream, tungstenite::Message};
use uuid::Uuid;
use vvorkflow_protocol::{MailAgent as Agent, MailRun};

use crate::connection::Shared;

pub(crate) const PATH: &str = "/mailbox/v1";
const MAX_PENDING: usize = 64;
const MAX_SENT: usize = 1024;
const QUEUE_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Serialize, Deserialize)]
enum Request {
    Configure(Vec<peers::Destination>),
    ClaudeUsage {
        session: String,
        key: Uuid,
        report: crate::agent_tools::usage::ClaudeReport,
    },
    Join {
        session: String,
        key: Uuid,
        agent: Agent,
        #[serde(default)]
        native: Option<Uuid>,
    },
    Codex {
        key: Uuid,
        native: Uuid,
        turn: Uuid,
        event: codex::Event,
    },
    Monitor {
        key: Uuid,
        native: Option<Uuid>,
    },
    Plugin {
        agent: Agent,
        key: Uuid,
        native: Uuid,
        command: Option<Command>,
    },
    Call {
        access: Uuid,
        thread: Option<Uuid>,
        command: Command,
    },
}

#[derive(Serialize, Deserialize)]
enum Command {
    List,
    Send {
        target: Target,
        key: String,
        body: String,
    },
    Inbox,
    Ack(Uuid),
    Listen,
}

#[derive(Serialize, Deserialize, PartialEq)]
enum Target {
    Agent(Uuid),
    Reply(Uuid),
}

#[derive(Serialize, Deserialize)]
enum Response {
    Joined {
        id: Uuid,
        directory: std::path::PathBuf,
    },
    Data(Value),
    Notice,
    Ended,
    Queue(Uuid),
    Withdraw(Uuid),
    // The owner finished handling the preceding Withdraw on this socket.
    Settled,
    Error(String),
}

#[derive(Clone, Serialize, Deserialize)]
struct Letter {
    id: Uuid,
    from: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    reply_to: Option<Uuid>,
    body: String,
}

struct Receipt {
    // A lost response reserves the same message and destination across reconnects.
    pending: Option<(Uuid, Uuid)>,
    id: Uuid,
    target: Target,
    digest: [u8; 32],
}

// A new batch begins only on the empty-to-nonempty transition. A slow
// listener can skip a whole drained batch without missing the next one.
#[derive(Clone, Default)]
struct Signal {
    batch: Option<Uuid>,
    via_hook: bool,
    thread: Option<Uuid>,
    // A slow owner can skip a whole batch. Only the latest drain needs
    // confirmation. Replacing the sender also releases a superseded wait.
    settled: Option<watch::Sender<()>>,
}

impl Signal {
    fn drain(&mut self) -> Option<watch::Receiver<()>> {
        self.batch = None;
        if self.thread.is_none() || self.via_hook {
            return None;
        }
        let (tx, rx) = watch::channel(());
        self.settled = Some(tx);
        Some(rx)
    }
}

struct Member {
    agent: Agent,
    workspace: String,
    access: Uuid,
    binding: Option<(Uuid, Uuid)>,
    pending: VecDeque<Letter>,
    sent: HashMap<String, Receipt>,
    unconfirmed: std::collections::HashSet<(Uuid, Uuid)>,
    signal: watch::Sender<Signal>,
    turn: codex::Turn,
}

#[derive(Default)]
pub(crate) struct Mail {
    pub(crate) device: Option<Arc<crate::Device>>,
    runs: Mutex<HashMap<Uuid, Member>>,
    registered: Notify,
    peers: peers::Peers,
    activity: activity::Activity,
}

enum Answer {
    Once(Value),
    Drained(watch::Receiver<()>),
    Forward(tokio::sync::oneshot::Receiver<Result<Value, &'static str>>),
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
}

impl Member {
    fn enqueue(&mut self, letter: Letter) -> Result<(), &'static str> {
        if self.pending.len() >= MAX_PENDING {
            return Err("The inbox is full.");
        }
        let message = letter.id;
        self.pending.push_back(letter);
        if self.pending.len() == 1 {
            let via_hook = self.turn.notify();
            self.signal.send_modify(|s| {
                s.batch = Some(message);
                s.via_hook = via_hook;
            });
        }
        Ok(())
    }
}

impl Mail {
    fn members(&self) -> std::sync::MutexGuard<'_, HashMap<Uuid, Member>> {
        self.runs.lock().unwrap_or_else(|p| p.into_inner())
    }

    #[cfg(test)]
    fn join(&self, workspace: String, agent: Agent) -> (Uuid, Uuid, watch::Receiver<Signal>) {
        self.register(workspace, agent, None).unwrap()
    }

    // A repeated startup hook (for example after context compaction) must
    // neither duplicate the address nor take ownership from the first run.
    fn register(
        &self,
        workspace: String,
        agent: Agent,
        binding: Option<(Uuid, Uuid)>,
    ) -> Result<(Uuid, Uuid, watch::Receiver<Signal>), Uuid> {
        let mut members = self.members();
        if binding.is_some()
            && let Some((&id, _)) = members
                .iter()
                .find(|(_, m)| m.agent == agent && m.binding == binding)
        {
            return Err(id);
        }
        let id = Uuid::new_v4();
        let access = Uuid::new_v4();
        let thread = if agent == Agent::Codex {
            binding.map(|(_, native)| native)
        } else {
            None
        };
        let (signal, rx) = watch::channel(Signal {
            thread,
            ..Signal::default()
        });
        members.insert(
            id,
            Member {
                agent,
                workspace,
                access,
                binding,
                pending: VecDeque::new(),
                sent: HashMap::new(),
                unconfirmed: Default::default(),
                signal,
                turn: codex::Turn::default(),
            },
        );
        self.peers.changed();
        self.activity.changed();
        if agent == Agent::Claude && binding.is_some() {
            self.registered.notify_waiters();
        }
        Ok((id, access, rx))
    }

    // Claude can start its monitor before SessionStart. A monitor receives
    // only a fixed notice. Never choose between two possible conversations.
    async fn monitor(&self, key: Uuid, native: Option<Uuid>) -> Result<Answer, &'static str> {
        loop {
            let registered = self.registered.notified();
            {
                let members = self.members();
                let mut runs = members.values().filter(|m| {
                    m.agent == Agent::Claude
                        && m.binding.is_some_and(|(k, n)| {
                            k == key && native.is_none_or(|wanted| wanted == n)
                        })
                });
                if let Some(run) = runs.next() {
                    if runs.next().is_some() {
                        return Err("Ambiguous Claude Code session.");
                    }
                    return Ok(Answer::Listen(run.signal.subscribe()));
                }
            }
            registered.await;
        }
    }

    fn plugin(
        &self,
        agent: Agent,
        key: Uuid,
        native: Uuid,
        command: Option<Command>,
    ) -> Result<Answer, &'static str> {
        let (access, command) = {
            let mut members = self.members();
            let Some((&id, member)) = members
                .iter()
                .find(|(_, m)| m.agent == agent && m.binding == Some((key, native)))
            else {
                if command.is_none() {
                    return Ok(Answer::Once(Value::Null));
                }
                return Err("No registered plugin run in this terminal.");
            };
            let Some(command) = command else {
                members.remove(&id);
                self.peers.changed();
                self.activity.changed();
                return Ok(Answer::Once(Value::Null));
            };
            (member.access, command)
        };
        self.call(access, (agent == Agent::Codex).then_some(native), command)
    }

    fn call(
        &self,
        access: Uuid,
        thread: Option<Uuid>,
        command: Command,
    ) -> Result<Answer, &'static str> {
        let mut members = self.members();
        let (&id, member) = members
            .iter_mut()
            .find(|(_, m)| m.access == access)
            .ok_or("This agent run is no longer registered.")?;
        if member.agent == Agent::Codex {
            let thread = thread.ok_or("Use the vvorkflow MCP tools inside Codex.")?;
            let bound = member.signal.borrow().thread;
            match bound {
                Some(id) if id != thread => return Err("Start a separate run for this thread."),
                None if matches!(command, Command::List) => {
                    member.signal.send_modify(|s| s.thread = Some(thread))
                }
                None => return Err("Call list to subscribe first."),
                _ => {}
            }
        } else if thread.is_some() {
            return Err("This is not a Codex run.");
        }
        let value = match command {
            Command::List => {
                let workspace = member.workspace.clone();
                let mut peers: Vec<_> = members
                    .iter()
                    .filter(|(other, m)| **other != id && m.workspace == workspace)
                    .map(|(id, m)| json!({"id":id,"agent":m.agent}))
                    .collect();
                self.peers.list(&mut peers);
                json!({"self":id,"peers":peers})
            }
            Command::Inbox => {
                member.turn.read();
                json!(member.pending.iter().take(8).collect::<Vec<_>>())
            }
            Command::Ack(message) => {
                let was_empty = member.pending.is_empty();
                member.pending.retain(|m| m.id != message);
                if !was_empty && member.pending.is_empty() {
                    member.turn.drained();
                    let mut wait = None;
                    member.signal.send_modify(|s| wait = s.drain());
                    if let Some(rx) = wait {
                        return Ok(Answer::Drained(rx));
                    }
                }
                json!({"remaining":member.pending.len()})
            }
            Command::Listen => return Ok(Answer::Listen(member.signal.subscribe())),
            Command::Send { target, key, body } => {
                if key.is_empty() || key.len() > 128 || body.trim().is_empty() || body.len() > 4096
                {
                    return Err(
                        "Use a key of 1–128 bytes and a nonblank body of at most 4096 bytes.",
                    );
                }
                let digest: [u8; 32] = Sha256::digest(body.as_bytes()).into();
                let (message, to, previous) = if let Some(receipt) = member.sent.get(&key) {
                    if receipt.target != target || receipt.digest != digest {
                        return Err("This key already names a different message.");
                    }
                    let Some((link, to)) = receipt.pending else {
                        return Ok(Answer::Once(json!({"id":receipt.id,"duplicate":true})));
                    };
                    (receipt.id, to, Some(link))
                } else {
                    if member.sent.len() >= MAX_SENT {
                        return Err("This run has reached its message limit.");
                    }
                    let to = match target {
                        Target::Agent(to) => to,
                        Target::Reply(parent) => {
                            member
                                .pending
                                .iter()
                                .find(|m| m.id == parent)
                                .ok_or("Reply before acknowledging the message.")?
                                .from
                        }
                    };
                    (Uuid::new_v4(), to, None)
                };
                let reply_to = match target {
                    Target::Reply(parent) => Some(parent),
                    Target::Agent(_) => None,
                };
                let letter = Letter {
                    id: message,
                    from: id,
                    reply_to,
                    body,
                };
                let mut receipt = Receipt {
                    id: message,
                    target,
                    digest,
                    pending: None,
                };
                let sender_agent = member.agent;
                let workspace = member.workspace.clone();
                if !members.contains_key(&to) {
                    let (link, rx) = self.peers.forward(to, &key, letter, previous)?;
                    receipt.pending = Some((link, to));
                    members.get_mut(&id).unwrap().sent.insert(key, receipt);
                    return Ok(Answer::Forward(rx));
                }
                let recipient = members
                    .get_mut(&to)
                    .filter(|m| previous.is_none() && m.workspace == workspace && id != to)
                    .ok_or("No such peer in this workspace.")?;
                recipient.enqueue(letter.clone())?;
                self.activity.record(
                    &workspace,
                    activity::local(id, sender_agent),
                    activity::local(to, recipient.agent),
                    &letter,
                );
                members.get_mut(&id).unwrap().sent.insert(key, receipt);
                json!({"id":message,"duplicate":false})
            }
        };
        Ok(Answer::Once(value))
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

// The owner socket also relays Codex notices to the launcher. A monitor
// instead gets a fixed signal without the thread id or any sender text.
async fn events<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    mut rx: watch::Receiver<Signal>,
    owner: bool,
) {
    let mut delivered = None;
    loop {
        let signal = rx.borrow_and_update().clone();
        let wanted = signal
            .batch
            .filter(|_| !owner || (signal.thread.is_some() && !signal.via_hook));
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
                    return;
                }
                // A fast turn can finish and consume the notice as soon
                // as ack returns. Wait for this owner to process Withdraw,
                // including any earlier Queue still in flight.
                if withdraw && !settled(ws).await {
                    return;
                }
            }
            delivered = wanted;
        }
        if owner && let Some(done) = signal.settled {
            done.send_replace(());
        }
        tokio::select! {
            _ = ws.next() => return,
            result = rx.changed() => if result.is_err() { return; }
        }
    }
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
    if matches!(
        &request,
        Request::Plugin {
            command: Some(Command::List),
            ..
        } | Request::Call {
            command: Command::List,
            ..
        }
    ) {
        shared.mail.peers.discover().await;
    }
    let answer = match request {
        Request::ClaudeUsage {
            session,
            key,
            report,
        } => {
            if shared.engine.sessions().get(&session).is_ok_and(|s| {
                s.admits_mailbox(key) && s.info().workspace.is_some_and(|name| !name.is_empty())
            }) {
                shared.usage.report(report);
                Ok(Answer::Once(Value::Null))
            } else {
                Err("Start in an active workspace terminal.")
            }
        }
        Request::Configure(destinations) => {
            shared.mail.configure(destinations);
            Ok(Answer::Once(Value::Null))
        }
        Request::Join {
            session,
            key,
            agent,
            native,
        } => {
            let end = Arc::new(Notify::new());
            let wake = Arc::clone(&end);
            let Some((session, workspace)) = shared
                .engine
                .sessions()
                .get(&session)
                .ok()
                .filter(|s| s.admits_mailbox(key))
                .and_then(|s| s.info().workspace.filter(|w| !w.is_empty()).map(|w| (s, w)))
                .filter(|(s, _)| s.watch_end(client, Arc::new(move || wake.notify_one())))
            else {
                write(
                    &mut ws,
                    Response::Error("Start in an active workspace terminal.".into()),
                )
                .await;
                return;
            };
            // The engine owns the files so an abrupt launcher exit (including
            // a hung-up PTY) also discards its credentials and monitor.
            let (id, access, rx) =
                match shared
                    .mail
                    .register(workspace, agent, native.map(|id| (key, id)))
                {
                    Ok(registration) => registration,
                    Err(existing) => {
                        session.detach(client);
                        write(
                            &mut ws,
                            Response::Data(json!({"id":existing,"existing":true})),
                        )
                        .await;
                        return;
                    }
                };
            let files = if native.is_some() {
                Ok(None)
            } else {
                tempfile::Builder::new()
                    .prefix("agent-")
                    .tempdir_in(&shared.runtime)
                    .and_then(|dir| {
                        std::fs::write(dir.path().join("access"), access.to_string())?;
                        Ok(Some(dir))
                    })
            };
            let response = match &files {
                Ok(None) => Response::Data(json!({"id":id})),
                Ok(Some(dir)) => Response::Joined {
                    id,
                    directory: dir.path().to_owned(),
                },
                Err(e) => Response::Error(e.to_string()),
            };
            if write(&mut ws, response).await && files.is_ok() {
                tokio::select! {
                    _ = end.notified() => {}
                    _ = events(&mut ws, rx, true) => {}
                }
            }
            shared.mail.members().remove(&id);
            shared.mail.peers.changed();
            shared.mail.activity.changed();
            session.detach(client);
            return;
        }
        Request::Codex {
            key,
            native,
            turn,
            event,
        } => Ok(shared.mail.codex(key, native, turn, event)),
        Request::Monitor { key, native } => tokio::select! {
            _=ws.next()=>return,
            result=timeout(Duration::from_secs(30),shared.mail.monitor(key,native))=>result.unwrap_or(Err("Claude Code did not register.")),
        },
        Request::Plugin {
            agent,
            key,
            native,
            command,
        } => shared.mail.plugin(agent, key, native, command),
        Request::Call {
            access,
            thread,
            command,
        } => shared.mail.call(access, thread, command),
    };
    match answer {
        Ok(Answer::Drained(mut rx)) => {
            // The message is already acknowledged. A slow or unavailable
            // Codex process must not hold the caller indefinitely.
            let _ = timeout(Duration::from_secs(3), rx.changed()).await;
            write(&mut ws, Response::Data(json!({"remaining":0}))).await;
        }
        Ok(Answer::Turn(rx)) => {
            let response = tokio::select! {
                _ = ws.next() => return,
                result = rx => if result.is_ok() { Response::Notice } else { Response::Ended },
            };
            write(&mut ws, response).await;
        }
        Ok(Answer::Listen(rx)) => {
            shared.mail.peers.listening();
            events(&mut ws, rx, false).await;
            write(&mut ws, Response::Ended).await;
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
        Ok(Answer::Once(value)) => {
            write(&mut ws, Response::Data(value)).await;
        }
        Err(error) => {
            write(&mut ws, Response::Error(error.into())).await;
        }
    }
}

#[cfg(test)]
mod tests;
