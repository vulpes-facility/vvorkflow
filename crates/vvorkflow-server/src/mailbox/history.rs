//! The encrypted mail history of this engine (docs/architecture/mail.md,
//! "History"). Each engine records only the mail that crossed it.
//!
//! An agent ledger keeps the messages that one public address sent and
//! received, with their delivery and acknowledgment, and the rooms of the
//! address. Its unacknowledged letters are the pending inbox after a restart.
//! A room log keeps the messages, joins, leaves and description changes of a
//! room for the person who audits the mail, never for an agent.
mod audit;
mod store;
#[cfg(test)]
mod tests;

use super::*;
use std::sync::OnceLock;
use store::{Kind, Shard, Store};

pub(super) const DAY_MS: u64 = 24 * 60 * 60 * 1000;
const AGENT_MESSAGES: usize = 512;
const AGENT_BYTES: usize = 3 * 512 * 1024;
const ROOM_RECORDS: usize = 512;
const ROOM_BYTES: usize = 1024 * 1024;
const ROOMS: usize = 64;
const TOTAL_BYTES: u64 = 32 * 1024 * 1024;
const UNAVAILABLE: &str = "The mail history is not available on this engine.";

/// The items after the cursor, newest first, at most `limit`, and the ID of
/// the last one when more follow. An unknown cursor gives none.
fn paged<'a, T: 'a>(
    newest: impl Iterator<Item = &'a T>,
    id: impl Fn(&T) -> Uuid,
    cursor: Option<Uuid>,
    limit: usize,
) -> Option<(Vec<&'a T>, Option<Uuid>)> {
    let mut newest = newest.peekable();
    if let Some(cursor) = cursor {
        newest.by_ref().find(|item| id(item) == cursor)?;
    }
    let items: Vec<_> = newest.by_ref().take(limit).collect();
    let next = newest.peek().and(items.last()).map(|item| id(item));
    Some((items, next))
}

/// The time in milliseconds since the Unix epoch. Tests give their own.
pub(super) type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Party {
    pub(super) id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) agent: Option<Agent>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(super) workspace: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) machine: Option<String>,
}

impl Party {
    pub(super) fn local(member: &Member) -> Self {
        Self {
            id: member.address,
            agent: Some(member.agent),
            workspace: activity::label(&member.workspace),
            machine: None,
        }
    }

    pub(super) fn of(run: &MailRun) -> Self {
        Self {
            id: run.id.parse().unwrap_or_default(),
            agent: Some(run.agent),
            workspace: match &run.remote {
                Some(peer) => peer.workspace.clone(),
                None => run.workspace.clone().unwrap_or_default(),
            },
            machine: run.remote.as_ref().and_then(|peer| peer.machine.clone()),
        }
    }

    /// A room member that the sender saw, without its current run.
    pub(super) fn absent(address: Uuid) -> Self {
        Self {
            id: address,
            agent: None,
            workspace: String::new(),
            machine: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Delivery {
    /// Sent, with no receipt yet.
    Pending,
    Accepted,
    Duplicate,
    Full,
    Gone,
    /// A room member that left the roster. The sender did not send it.
    Absent,
    /// The engine could not send it to the peer engine.
    Failed,
}

impl Delivery {
    fn accepted(self) -> bool {
        matches!(self, Self::Accepted | Self::Duplicate)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Recipient {
    pub(super) party: Party,
    /// The message of this recipient in a room send, which has one message
    /// for each recipient. Without it, the message is the entry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) message: Option<Uuid>,
    pub(super) delivery: Delivery,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) acked_ms: Option<u64>,
}

impl Recipient {
    pub(super) fn new(party: Party, delivery: Delivery, message: Option<Uuid>) -> Self {
        Self {
            party,
            message,
            delivery,
            acked_ms: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Entry {
    pub(super) id: Uuid,
    pub(super) time_ms: u64,
    pub(super) from: Party,
    /// The run that sent it, for a reply after a restart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) sender_run: Option<Uuid>,
    pub(super) to: Vec<Recipient>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) room: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(super) broadcast: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) reply_to: Option<Uuid>,
    pub(super) body: String,
}

impl Entry {
    /// The record of a send. A room send keeps one entry, its group, for
    /// all its recipients.
    pub(super) fn new(letter: &Letter, from: Party, sender_run: Uuid, time_ms: u64) -> Self {
        Self {
            id: letter.group.unwrap_or(letter.id),
            time_ms,
            from,
            sender_run: Some(sender_run),
            to: Vec::new(),
            room: letter.room.clone(),
            broadcast: letter.broadcast,
            reply_to: letter.reply_to,
            body: letter.body.clone(),
        }
    }

    // The first record keeps its time and its acknowledgments.
    fn add(&mut self, recipient: &Recipient) {
        match self
            .to
            .iter_mut()
            .find(|r| r.party.id == recipient.party.id)
        {
            Some(known) => {
                known.party = recipient.party.clone();
                known.delivery = recipient.delivery;
            }
            None => self.to.push(recipient.clone()),
        }
    }

    /// A recipient has not acknowledged it yet, or its receipt is pending.
    /// A clear keeps it.
    fn unacknowledged(&self) -> bool {
        self.to.iter().any(|r| {
            r.delivery == Delivery::Pending || r.delivery.accepted() && r.acked_ms.is_none()
        })
    }

    fn has(&self, message: Uuid) -> bool {
        self.id == message || self.to.iter().any(|r| r.message == Some(message))
    }

    fn acknowledge(&mut self, recipient: Uuid, message: Uuid, now: u64) -> bool {
        let own = self.id;
        self.to
            .iter_mut()
            .find(|r| {
                r.party.id == recipient
                    && r.message.unwrap_or(own) == message
                    && r.delivery.accepted()
                    && r.acked_ms.is_none()
            })
            .map(|r| r.acked_ms = Some(now))
            .is_some()
    }

    fn letter(&self) -> Letter {
        Letter {
            muted: false,
            sender_run: self.sender_run,
            room: self.room.clone(),
            broadcast: self.broadcast,
            id: self.id,
            from: self.from.id,
            reply_to: self.reply_to,
            body: self.body.clone(),
            group: None,
        }
    }

    fn size(&self) -> usize {
        serde_json::to_vec(self).map_or(0, |data| data.len())
    }
}

fn upsert(entries: &mut VecDeque<Entry>, entry: &Entry, recipient: &Recipient) {
    match entries.iter_mut().rev().find(|known| known.id == entry.id) {
        Some(known) => known.add(recipient),
        None => {
            let mut new = entry.clone();
            new.to.clear();
            new.add(recipient);
            entries.push_back(new);
        }
    }
}

/// A letter that the owner received and has not acknowledged.
fn waiting(owner: Uuid, entry: &Entry) -> bool {
    entry.from.id != owner
        && entry
            .to
            .iter()
            .any(|r| r.party.id == owner && r.delivery.accepted() && r.acked_ms.is_none())
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Ledger {
    #[serde(default)]
    pub(super) address: Uuid,
    #[serde(default)]
    pub(super) agent: Option<Agent>,
    #[serde(default)]
    pub(super) workspace: String,
    #[serde(default)]
    pub(super) entries: VecDeque<Entry>,
    #[serde(default)]
    pub(super) rooms: rooms::Rooms,
    /// The last change. The rooms end a day after it.
    #[serde(default)]
    pub(super) updated_ms: u64,
    /// A limit or the end of the day dropped an unacknowledged letter.
    #[serde(default)]
    pub(super) lost: bool,
}

impl Shard for Ledger {
    // Drop the oldest messages first, and the unacknowledged letters last.
    fn prune(&mut self, now: u64) {
        let (owner, oldest) = (self.address, now.saturating_sub(DAY_MS));
        if self.updated_ms < oldest {
            self.rooms.clear();
        }
        let mut lost = false;
        self.entries.retain(|entry| {
            let keep = entry.time_ms >= oldest;
            lost |= !keep && waiting(owner, entry);
            keep
        });
        let mut sizes: VecDeque<_> = self.entries.iter().map(Entry::size).collect();
        let mut total: usize = sizes.iter().sum();
        while self.entries.len() > AGENT_MESSAGES || total > AGENT_BYTES {
            let index = self
                .entries
                .iter()
                .position(|entry| !waiting(owner, entry))
                .unwrap_or(0);
            lost |= waiting(owner, &self.entries[index]);
            self.entries.remove(index);
            total -= sizes.remove(index).unwrap_or_default();
        }
        self.lost |= lost;
    }

    fn is_empty(&self) -> bool {
        self.entries.is_empty() && self.rooms.is_empty() && !self.lost
    }
}

/// What an agent sees of its own message: never the party details, the
/// sender run or the room log.
#[derive(Serialize)]
struct View<'a> {
    id: Uuid,
    time_ms: u64,
    from: Uuid,
    to: Vec<Delivered>,
    #[serde(skip_serializing_if = "Option::is_none")]
    room: Option<&'a str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    broadcast: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reply_to: Option<Uuid>,
    body: &'a str,
}

#[derive(Serialize)]
struct Delivered {
    id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<Uuid>,
    delivery: Delivery,
    #[serde(skip_serializing_if = "Option::is_none")]
    acked_ms: Option<u64>,
}

impl<'a> From<&'a Entry> for View<'a> {
    fn from(entry: &'a Entry) -> Self {
        let to = entry.to.iter().map(|recipient| Delivered {
            id: recipient.party.id,
            message: recipient.message,
            delivery: recipient.delivery,
            acked_ms: recipient.acked_ms,
        });
        Self {
            id: entry.id,
            time_ms: entry.time_ms,
            from: entry.from.id,
            to: to.collect(),
            room: entry.room.as_deref(),
            broadcast: entry.broadcast,
            reply_to: entry.reply_to,
            body: &entry.body,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum Record {
    Message(Entry),
    Join {
        #[serde(default)]
        id: Uuid,
        time_ms: u64,
        agent: Party,
    },
    Leave {
        #[serde(default)]
        id: Uuid,
        time_ms: u64,
        agent: Party,
    },
    Describe {
        #[serde(default)]
        id: Uuid,
        time_ms: u64,
        agent: Party,
        description: String,
    },
}

impl Record {
    fn id(&self) -> Uuid {
        match self {
            Self::Message(entry) => entry.id,
            Self::Join { id, .. } | Self::Leave { id, .. } | Self::Describe { id, .. } => *id,
        }
    }

    fn time_ms(&self) -> u64 {
        match self {
            Self::Message(entry) => entry.time_ms,
            Self::Join { time_ms, .. }
            | Self::Leave { time_ms, .. }
            | Self::Describe { time_ms, .. } => *time_ms,
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct RoomLog {
    /// The room, for the index: the file name does not show it.
    #[serde(default)]
    pub(super) room: String,
    #[serde(default)]
    pub(super) records: VecDeque<Record>,
}

impl RoomLog {
    pub(super) fn messages(&mut self) -> impl Iterator<Item = &mut Entry> {
        self.records
            .iter_mut()
            .rev()
            .filter_map(|record| match record {
                Record::Message(entry) => Some(entry),
                _ => None,
            })
    }
}

impl Shard for RoomLog {
    fn prune(&mut self, now: u64) {
        let oldest = now.saturating_sub(DAY_MS);
        self.records.retain(|record| record.time_ms() >= oldest);
        let size = |record: &Record| serde_json::to_vec(record).map_or(0, |data| data.len());
        let mut total: usize = self.records.iter().map(size).sum();
        while self.records.len() > ROOM_RECORDS || total > ROOM_BYTES {
            let Some(record) = self.records.pop_front() else {
                break;
            };
            total -= size(&record);
        }
    }

    fn is_empty(&self) -> bool {
        self.records.is_empty()
    }
}

/// A local address whose ledger keeps a record.
pub(super) struct Owner {
    pub(super) address: Uuid,
    pub(super) agent: Agent,
    pub(super) workspace: String,
}

impl Member {
    pub(super) fn owner(&self) -> Owner {
        Owner {
            address: self.address,
            agent: self.agent,
            workspace: self.workspace.clone(),
        }
    }
}

/// The saved part of a mailbox after a restart.
pub(super) struct Restored {
    pub(super) rooms: rooms::Rooms,
    pub(super) letters: Vec<Letter>,
    pub(super) lost: bool,
}

enum Source {
    Profile(crate::Endpoint),
    #[cfg(test)]
    Folder(std::path::PathBuf, [u8; 32]),
}

/// The mail history of an engine. Without a profile, as in most tests, it
/// records nothing.
#[derive(Default)]
pub(super) struct History {
    source: Option<Source>,
    clock: Option<Clock>,
    store: OnceLock<Option<Store>>,
    changes: Option<watch::Sender<()>>,
}

fn report(error: std::io::Error) {
    eprintln!("Mail history: {error}");
}

impl History {
    /// The history of an endpoint. Each write sends `changes`.
    pub(super) fn new(endpoint: &crate::Endpoint, changes: watch::Sender<()>) -> Self {
        Self {
            source: Some(Source::Profile(endpoint.clone())),
            changes: Some(changes),
            ..Self::default()
        }
    }

    #[cfg(test)]
    pub(super) fn at(folder: std::path::PathBuf, clock: Clock) -> Self {
        Self {
            source: Some(Source::Folder(folder, [7; 32])),
            clock: Some(clock),
            ..Self::default()
        }
    }

    pub(super) fn now(&self) -> u64 {
        self.clock
            .as_ref()
            .map_or_else(activity::now_ms, |clock| clock())
    }

    // Open the store on its first use, and expire each shard once.
    fn store(&self) -> Option<&Store> {
        self.store
            .get_or_init(|| {
                let opened = match self.source.as_ref()? {
                    Source::Profile(endpoint) => identity::directory(endpoint).and_then(|base| {
                        let folder = base.join("history");
                        store::secret(endpoint, &folder)
                            .and_then(|secret| Store::open(folder, &secret, self.changes.clone()))
                    }),
                    #[cfg(test)]
                    Source::Folder(folder, secret) => {
                        Store::open(folder.clone(), secret, self.changes.clone())
                    }
                };
                let store = opened.map_err(report).ok()?;
                let _ = store.sweep(self.now()).map_err(report);
                Some(store)
            })
            .as_ref()
    }

    fn agent<R>(&self, owner: Uuid, change: impl FnOnce(&mut Ledger) -> R) -> Option<R> {
        let store = self.store()?;
        let (id, now) = (owner.to_string(), self.now());
        store
            .update(Kind::Agent, &id, now, |ledger: &mut Ledger| {
                ledger.address = owner;
                ledger.updated_ms = now;
                change(ledger)
            })
            .map_err(report)
            .ok()
    }

    fn room<R>(&self, room: &str, change: impl FnOnce(&mut RoomLog) -> R) -> Option<R> {
        let store = self.store()?;
        store
            .update(Kind::Room, room, self.now(), |log: &mut RoomLog| {
                log.room.clear();
                log.room.push_str(room);
                change(log)
            })
            .map_err(report)
            .ok()
    }

    /// A delivery or its result. The ledger of a local sender and the log of
    /// the room keep one entry for each send, with each recipient. The ledger
    /// of a local recipient keeps the letter that it received.
    pub(super) fn record(
        &self,
        entry: &Entry,
        recipient: &Recipient,
        sender: Option<&Owner>,
        receiver: Option<&Owner>,
    ) {
        let mut received = entry.clone();
        received.id = recipient.message.unwrap_or(entry.id);
        let own = Recipient {
            message: None,
            ..recipient.clone()
        };
        for (owner, entry, recipient) in [(sender, entry, recipient), (receiver, &received, &own)] {
            let Some(owner) = owner else {
                continue;
            };
            self.agent(owner.address, |ledger| {
                ledger.agent = Some(owner.agent);
                ledger.workspace.clone_from(&owner.workspace);
                upsert(&mut ledger.entries, entry, recipient);
            });
        }
        if let Some(room) = &entry.room {
            self.room(room, |log| {
                if let Some(known) = log.messages().find(|known| known.id == entry.id) {
                    known.add(recipient);
                    return;
                }
                let mut new = entry.clone();
                new.to = vec![recipient.clone()];
                log.records.push_back(Record::Message(new));
            });
        }
    }

    /// An acknowledgment of a recipient. Only a ledger that has the delivery
    /// takes it, and the room log only after such a ledger or the inbox of
    /// the recipient confirms the room.
    pub(super) fn acknowledge(
        &self,
        id: Uuid,
        recipient: Uuid,
        ledgers: &[Uuid],
        room: Option<&str>,
    ) {
        let now = self.now();
        let mut room = room.map(str::to_owned);
        for owner in ledgers {
            let found = self.agent(*owner, |ledger| {
                let entry = ledger
                    .entries
                    .iter_mut()
                    .rev()
                    .find(|entry| entry.has(id))?;
                entry
                    .acknowledge(recipient, id, now)
                    .then(|| entry.room.clone())
            });
            if let Some(Some(found)) = found {
                room = room.or(found);
            }
        }
        if let Some(room) = room {
            self.room(&room, |log| {
                if let Some(entry) = log.messages().find(|entry| entry.has(id)) {
                    entry.acknowledge(recipient, id, now);
                }
            });
        }
    }

    pub(super) fn room_event(&self, room: &str, record: Record) {
        self.room(room, |log| log.records.push_back(record));
    }

    pub(super) fn keep_rooms(&self, owner: &Owner, rooms: &rooms::Rooms) {
        self.agent(owner.address, |ledger| {
            ledger.agent = Some(owner.agent);
            ledger.workspace.clone_from(&owner.workspace);
            ledger.rooms.clone_from(rooms);
        });
    }

    /// The rooms and the unacknowledged letters of an address in the same
    /// workspace and harness. A loss stays reported only once.
    pub(super) fn restore(&self, owner: Uuid, agent: Agent, workspace: &str) -> Option<Restored> {
        self.agent(owner, |ledger| {
            if ledger.agent != Some(agent) || ledger.workspace != workspace {
                return None;
            }
            Some(Restored {
                rooms: ledger.rooms.clone(),
                letters: ledger
                    .entries
                    .iter()
                    .filter(|entry| waiting(owner, entry))
                    .map(Entry::letter)
                    .collect(),
                lost: std::mem::take(&mut ledger.lost),
            })
        })
        .flatten()
    }

    /// Reads a shard as it is now. A read changes nothing.
    fn shard<T: Shard>(&self, kind: Kind, id: &str) -> Result<T, &'static str> {
        let store = self.store().ok_or(UNAVAILABLE)?;
        store.get(kind, id, self.now()).map_err(|error| {
            report(error);
            UNAVAILABLE
        })
    }

    /// A page of the messages that an address sent and received, newest
    /// first: its DMs, or its messages in one room.
    pub(super) fn page(
        &self,
        owner: Uuid,
        room: Option<&str>,
        cursor: Option<Uuid>,
        limit: usize,
    ) -> Result<Value, &'static str> {
        if !(1..=MAX_PAGE).contains(&limit) {
            return Err("Use a limit between 1 and 50.");
        }
        let ledger: Ledger = self.shard(Kind::Agent, &owner.to_string())?;
        let entries = ledger.entries.iter().rev();
        let mine = entries.filter(|entry| entry.room.as_deref() == room);
        let (entries, next) = paged(mine, |entry| entry.id, cursor, limit)
            .ok_or("Unknown or expired cursor. Start again without --cursor.")?;
        let page: Vec<View> = entries.into_iter().map(View::from).collect();
        Ok(json!({"self":owner, "messages":page, "next_cursor":next}))
    }

    #[cfg(test)]
    pub(super) fn ledger(&self, owner: Uuid) -> Ledger {
        self.store()
            .unwrap()
            .get(Kind::Agent, &owner.to_string(), self.now())
            .unwrap()
    }

    #[cfg(test)]
    pub(super) fn room_log(&self, room: &str) -> RoomLog {
        self.store()
            .unwrap()
            .get(Kind::Room, room, self.now())
            .unwrap()
    }
}

impl Mail {
    // The ledgers of the recipient and of a local sender, and the room, keep
    // an acknowledgment. A peer engine gets it for its own sender.
    pub(super) fn acknowledged(&self, run: Uuid, address: Uuid, letter: &Letter) {
        let remote = letter
            .sender_run
            .is_some_and(|sender| self.peers.acknowledge(sender, run, letter.id));
        let mut ledgers = vec![address];
        if !remote {
            ledgers.push(letter.from);
        }
        self.history
            .acknowledge(letter.id, address, &ledgers, letter.room.as_deref());
    }

    /// An engine with its history in a folder, which sends the notice of
    /// this engine at each write.
    #[cfg(test)]
    pub(super) fn at(folder: std::path::PathBuf, clock: Clock) -> Self {
        let mut mail = Self::default();
        mail.history = History {
            changes: Some(mail.activity.notifier()),
            ..History::at(folder, clock)
        };
        mail
    }
}
