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
pub(super) const UNAVAILABLE: &str = "The mail history is not available on this engine.";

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
    entry.to.iter().any(|r| waits(owner, entry.from.id, r))
}

/// Whether the delivery to a recipient is a letter that waits for the
/// acknowledgment of the owner.
fn waits(owner: Uuid, from: Uuid, recipient: &Recipient) -> bool {
    from != owner
        && recipient.party.id == owner
        && recipient.delivery.accepted()
        && recipient.acked_ms.is_none()
}

/// The changes of a shard that the history could not queue: their number,
/// and the time of the latest. It ends a day after that time, as the
/// records would have.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(super) struct Unsaved {
    pub(super) count: u32,
    pub(super) time_ms: u64,
}

impl Unsaved {
    fn add(unsaved: Option<Unsaved>, gap: &Gap) -> Option<Unsaved> {
        let before = unsaved.unwrap_or_default();
        Some(Unsaved {
            count: before.count.saturating_add(gap.count),
            time_ms: before.time_ms.max(gap.time_ms),
        })
    }

    fn expired(unsaved: Option<Unsaved>, oldest: u64) -> Option<Unsaved> {
        unsaved.filter(|unsaved| unsaved.time_ms >= oldest)
    }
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
    /// The terminals that the agent launched. An earlier engine skips them.
    #[serde(default, skip_serializing_if = "VecDeque::is_empty")]
    pub(super) launches: VecDeque<LaunchEntry>,
    #[serde(default)]
    pub(super) rooms: rooms::Rooms,
    /// The last change. The rooms end a day after it.
    #[serde(default)]
    pub(super) updated_ms: u64,
    /// A limit, the end of the day, or a full queue of the history dropped
    /// an unacknowledged letter.
    #[serde(default)]
    pub(super) lost: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) unsaved: Option<Unsaved>,
}

impl Shard for Ledger {
    // Drop the oldest messages first, and the unacknowledged letters last.
    fn prune(&mut self, now: u64) {
        let (owner, oldest) = (self.address, now.saturating_sub(DAY_MS));
        if self.updated_ms < oldest {
            self.rooms.clear();
        }
        self.launches.retain(|launch| launch.time_ms >= oldest);
        while self.launches.len() > AGENT_LAUNCHES {
            self.launches.pop_front();
        }
        self.unsaved = Unsaved::expired(self.unsaved, oldest);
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
        self.entries.is_empty()
            && self.launches.is_empty()
            && self.rooms.is_empty()
            && !self.lost
            && self.unsaved.is_none()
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) unsaved: Option<Unsaved>,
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
        self.unsaved = Unsaved::expired(self.unsaved, oldest);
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
        self.records.is_empty() && self.unsaved.is_none()
    }
}

/// The most launches that a ledger keeps.
const AGENT_LAUNCHES: usize = 64;

/// A terminal that an agent launched, in the ledger of the agent.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct LaunchEntry {
    pub(super) id: Uuid,
    pub(super) time_ms: u64,
    pub(super) from: Party,
    pub(super) launch: vvorkflow_protocol::MailLaunch,
}

/// A local address whose ledger keeps a record.
#[derive(Clone)]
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

/// The jobs that wait for the files of the history. A change that the full
/// queue cannot take is lost, so that the mailbox never waits for the files.
const QUEUE: usize = 1024;

/// The mail history of an engine. One thread reads and writes its files,
/// each change and read in the order that it came. The mailbox only queues
/// a change, so no lock of the mailbox waits for a slow disk or for another
/// engine of the profile, and a read sees each earlier change. Without a
/// profile, as in most tests, it records nothing.
#[derive(Default)]
pub(super) struct History {
    clock: Option<Clock>,
    writer: Option<Writer>,
}

type Job = Box<dyn FnOnce(&Archive) + Send>;

/// A ledger or a room log.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum ShardName {
    Ledger(Uuid),
    Room(String),
}

/// A shard that a change writes. When the queue is full, the change leaves
/// a gap there instead.
struct Touch {
    target: ShardName,
    /// The harness and the workspace of a ledger, when the change names them.
    owner: Option<(Agent, String)>,
    /// Whether the change keeps an unacknowledged letter in the ledger.
    letter: bool,
}

impl Touch {
    fn ledger(address: Uuid) -> Self {
        Self {
            target: ShardName::Ledger(address),
            owner: None,
            letter: false,
        }
    }

    fn owner(owner: &Owner, letter: bool) -> Self {
        Self {
            target: ShardName::Ledger(owner.address),
            owner: Some((owner.agent, owner.workspace.clone())),
            letter,
        }
    }

    fn room(room: &str) -> Self {
        Self {
            target: ShardName::Room(room.to_owned()),
            owner: None,
            letter: false,
        }
    }
}

/// The changes of one shard that the queue did not take, until a write
/// keeps them in the shard.
#[derive(Default)]
struct Gap {
    count: u32,
    time_ms: u64,
    owner: Option<(Agent, String)>,
    letter: bool,
}

impl Gap {
    fn add(&mut self, other: Gap) {
        self.count = self.count.saturating_add(other.count);
        self.time_ms = self.time_ms.max(other.time_ms);
        self.owner = other.owner.or(self.owner.take());
        self.letter |= other.letter;
    }
}

/// What came while the queue was full, in its order: the gaps of the lost
/// changes, and the jobs that someone waits for, such as reads, which are
/// never lost. A job keeps the gaps that came before it, so that it sees
/// each of them and no later one. It all goes after each job that the queue
/// took before it.
#[derive(Default)]
struct Waiting {
    /// Each job that someone waits for, after the gaps that came before it.
    asked: Vec<(HashMap<ShardName, Gap>, u64, Job)>,
    /// The gaps after the last of these jobs.
    gaps: HashMap<ShardName, Gap>,
}

/// A job with the time when the mailbox queued it, so that a change keeps
/// the time when it happened, and with what waited before it.
struct Queued {
    time: u64,
    job: Job,
    waited: Waiting,
}

fn lock(waiting: &Mutex<Waiting>) -> std::sync::MutexGuard<'_, Waiting> {
    waiting.lock().unwrap_or_else(|p| p.into_inner())
}

/// The thread of the files of the history. The queue and what waits change
/// under one lock, so that what waits goes after each job that the queue
/// took before it: with the next job that the queue takes, or when the
/// thread empties the queue.
struct Writer {
    jobs: Option<std::sync::mpsc::SyncSender<Queued>>,
    waiting: Arc<Mutex<Waiting>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Writer {
    fn start(mut archive: Archive) -> Self {
        use std::sync::mpsc::TryRecvError;
        let (jobs, queue) = std::sync::mpsc::sync_channel::<Queued>(QUEUE);
        let waiting = Arc::<Mutex<Waiting>>::default();
        let shared = Arc::clone(&waiting);
        let thread = std::thread::Builder::new()
            .name("mail history".into())
            .spawn(move || {
                let mut unwritten = HashMap::new();
                loop {
                    let next = {
                        let mut waiting = lock(&shared);
                        let next = queue.try_recv();
                        next.map_err(|end| (end, std::mem::take(&mut *waiting)))
                    };
                    let queued = match next {
                        Ok(queued) => queued,
                        Err((end, waited)) => {
                            archive.catch_up(waited, &mut unwritten);
                            let next = match end {
                                TryRecvError::Empty => queue.recv().ok(),
                                TryRecvError::Disconnected => None,
                            };
                            let Some(queued) = next else { break };
                            queued
                        }
                    };
                    archive.catch_up(queued.waited, &mut unwritten);
                    archive.time = queued.time;
                    (queued.job)(&archive);
                }
            })
            .map_err(report)
            .ok();
        Self {
            jobs: Some(jobs),
            waiting,
            thread,
        }
    }

    /// Queues a change. When the queue is full, the change is lost, and each
    /// shard that it would write keeps a gap instead.
    fn change(&self, time: u64, job: Job, touches: Vec<Touch>) {
        let lost = |waiting: &mut Waiting, _| {
            for touch in touches {
                let gap = Gap {
                    count: 1,
                    time_ms: time,
                    owner: touch.owner,
                    letter: touch.letter,
                };
                waiting.gaps.entry(touch.target).or_default().add(gap);
            }
        };
        if !self.queue(time, job, lost) {
            report(std::io::Error::other(
                "The queue is full; the history keeps a gap for a change.",
            ));
        }
    }

    /// Queues a job that someone waits for. When the queue is full, the job
    /// waits: the limits of the connections bound such jobs.
    fn ask(&self, time: u64, job: Job) {
        self.queue(time, job, |waiting, job| {
            let gaps = std::mem::take(&mut waiting.gaps);
            waiting.asked.push((gaps, time, job));
        });
    }

    /// Queues a job with what waits. When the queue is full, it gives the job
    /// to `full` and returns false.
    fn queue(&self, time: u64, job: Job, full: impl FnOnce(&mut Waiting, Job)) -> bool {
        use std::sync::mpsc::TrySendError;
        let Some(jobs) = &self.jobs else {
            return true;
        };
        let mut waiting = lock(&self.waiting);
        let waited = std::mem::take(&mut *waiting);
        let Err(TrySendError::Full(queued)) = jobs.try_send(Queued { time, job, waited }) else {
            return true;
        };
        *waiting = queued.waited;
        full(&mut waiting, queued.job);
        false
    }
}

impl Drop for Writer {
    // The queued changes reach the files before the engine stops.
    fn drop(&mut self) {
        drop(self.jobs.take());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// The files of the history, which only the thread of the history uses.
#[derive(Default)]
pub(super) struct Archive {
    source: Option<Source>,
    store: OnceLock<Option<Store>>,
    changes: Option<watch::Sender<()>>,
    /// The time of the current job.
    time: u64,
}

fn report(error: std::io::Error) {
    eprintln!("Mail history: {error}");
}

impl History {
    fn of(archive: Archive, clock: Option<Clock>) -> Self {
        Self {
            clock,
            writer: Some(Writer::start(archive)),
        }
    }

    /// The history of an endpoint. Each write sends `changes`.
    pub(super) fn new(endpoint: &crate::Endpoint, changes: watch::Sender<()>) -> Self {
        let archive = Archive {
            source: Some(Source::Profile(endpoint.clone())),
            changes: Some(changes),
            ..Archive::default()
        };
        Self::of(archive, None)
    }

    #[cfg(test)]
    pub(super) fn at(folder: std::path::PathBuf, clock: Clock) -> Self {
        Self::of(Archive::at(folder), Some(clock))
    }

    pub(super) fn now(&self) -> u64 {
        self.clock
            .as_ref()
            .map_or_else(activity::now_ms, |clock| clock())
    }

    /// Queues a change of the files at this time, which writes the shards of
    /// `touches`.
    fn change(&self, touches: Vec<Touch>, change: impl FnOnce(&Archive) + Send + 'static) {
        if let Some(writer) = &self.writer {
            writer.change(self.now(), Box::new(change), touches);
        }
    }

    /// Queues a job that someone waits for, after the earlier changes.
    fn ask(&self, job: impl FnOnce(&Archive) + Send + 'static) {
        if let Some(writer) = &self.writer {
            writer.ask(self.now(), Box::new(job));
        }
    }

    /// Queues a read after the earlier changes. The channel closes with no
    /// answer when the history cannot read.
    fn read<R: Send + 'static>(
        &self,
        read: impl FnOnce(&Archive) -> R + Send + 'static,
    ) -> oneshot::Receiver<R> {
        let (answer, answered) = oneshot::channel();
        self.ask(move |archive| {
            let _ = answer.send(read(archive));
        });
        answered
    }

    /// Waits on this thread for a read after the earlier changes.
    #[cfg(test)]
    pub(super) fn wait<R: Send + 'static>(
        &self,
        read: impl FnOnce(&Archive) -> R + Send + 'static,
    ) -> R {
        let (answer, answered) = std::sync::mpsc::channel();
        self.ask(move |archive| {
            let _ = answer.send(read(archive));
        });
        answered.recv().expect("the history answers")
    }

    /// Holds the thread of the history after the earlier changes, as a disk
    /// that does not answer does. The thread goes on when the sender drops.
    #[cfg(test)]
    pub(super) fn hold(&self) -> std::sync::mpsc::Sender<()> {
        let (release, held) = std::sync::mpsc::channel::<()>();
        let (started, holding) = std::sync::mpsc::channel();
        self.change(Vec::new(), move |_| {
            let _ = started.send(());
            let _ = held.recv();
        });
        holding.recv().expect("the history holds");
        release
    }

    /// Fills the places of the queue that are free while the thread is held,
    /// the last one with a job that answers when the thread reaches it.
    #[cfg(test)]
    pub(super) fn fill(&self, places: usize) -> std::sync::mpsc::Receiver<()> {
        for _ in 1..places {
            self.change(Vec::new(), |_| ());
        }
        let (reached, end) = std::sync::mpsc::channel();
        self.change(Vec::new(), move |_| {
            let _ = reached.send(());
        });
        end
    }

    /// Holds the thread of the history and fills its queue.
    #[cfg(test)]
    pub(super) fn jam(&self) -> std::sync::mpsc::Sender<()> {
        let release = self.hold();
        self.fill(QUEUE);
        release
    }

    /// Waits until the queued changes are in the files.
    #[cfg(test)]
    pub(super) fn flush(&self) {
        self.wait(|_| ());
    }

    /// A delivery or its result ([`Archive::record`]).
    pub(super) fn record(
        &self,
        entry: &Entry,
        recipient: &Recipient,
        sender: Option<&Owner>,
        receiver: Option<&Owner>,
    ) {
        let mut touches: Vec<_> = [sender, receiver]
            .into_iter()
            .flatten()
            .map(|owner| Touch::owner(owner, waits(owner.address, entry.from.id, recipient)))
            .collect();
        touches.extend(entry.room.as_deref().map(Touch::room));
        let (entry, recipient) = (entry.clone(), recipient.clone());
        let (sender, receiver) = (sender.cloned(), receiver.cloned());
        self.change(touches, move |archive| {
            archive.record(&entry, &recipient, sender.as_ref(), receiver.as_ref());
        });
    }

    pub(super) fn acknowledge(
        &self,
        id: Uuid,
        recipient: Uuid,
        ledgers: &[Uuid],
        room: Option<&str>,
    ) {
        let mut touches: Vec<_> = ledgers.iter().copied().map(Touch::ledger).collect();
        touches.extend(room.map(Touch::room));
        let (ledgers, room) = (ledgers.to_vec(), room.map(str::to_owned));
        self.change(touches, move |archive| {
            archive.acknowledge(id, recipient, &ledgers, room.as_deref());
        });
    }

    /// A terminal that `owner` launched, in its ledger.
    pub(super) fn launched(&self, owner: &Owner, launch: LaunchEntry) {
        let touches = vec![Touch::owner(owner, false)];
        let owner = owner.clone();
        self.change(touches, move |archive| archive.launched(&owner, launch));
    }

    pub(super) fn room_event(&self, room: &str, record: Record) {
        let room = room.to_owned();
        let touches = vec![Touch::room(&room)];
        self.change(touches, move |archive| archive.room_event(&room, record));
    }

    pub(super) fn keep_rooms(&self, owner: &Owner, rooms: &rooms::Rooms) {
        let touches = vec![Touch::owner(owner, false)];
        let (owner, rooms) = (owner.clone(), rooms.clone());
        self.change(touches, move |archive| archive.keep_rooms(&owner, &rooms));
    }

    /// The rooms and the unacknowledged letters of an address in the same
    /// workspace and harness, which a registration reads before it takes
    /// the lock of the mailbox. The channel closes when the history cannot
    /// read.
    pub(super) fn saved(
        &self,
        owner: Uuid,
        agent: Agent,
        workspace: String,
    ) -> oneshot::Receiver<Option<Restored>> {
        self.read(move |archive| archive.saved(owner, agent, &workspace))
    }

    /// A registration took the mailbox of its address from the history. The
    /// ledger keeps it as a change, and a loss that the registration
    /// reported stays reported only once.
    pub(super) fn restored(&self, owner: &Owner, reported_loss: bool) {
        let touches = vec![Touch::owner(owner, false)];
        let address = owner.address;
        self.change(touches, move |archive| {
            archive.agent(address, |ledger| {
                if reported_loss {
                    ledger.lost = false;
                }
            });
        });
    }

    /// The restore of a registration, as the mailbox does it.
    #[cfg(test)]
    pub(super) fn restore(&self, owner: Uuid, agent: Agent, workspace: &str) -> Option<Restored> {
        let named = workspace.to_owned();
        let saved = self.wait(move |archive| archive.saved(owner, agent, &named));
        let lost = saved.as_ref().is_some_and(|saved| saved.lost);
        let owner = Owner {
            address: owner,
            agent,
            workspace: workspace.to_owned(),
        };
        self.restored(&owner, lost);
        saved
    }

    /// A page of the messages of an address, which the thread of the history
    /// answers ([`Archive::page`]).
    pub(super) fn page(
        &self,
        owner: Uuid,
        room: Option<&str>,
        cursor: Option<Uuid>,
        limit: usize,
    ) -> Result<oneshot::Receiver<Result<Value, &'static str>>, &'static str> {
        if !(1..=MAX_PAGE).contains(&limit) {
            return Err("Use a limit between 1 and 50.");
        }
        if self.writer.is_none() {
            return Err(UNAVAILABLE);
        }
        let room = room.map(str::to_owned);
        Ok(self.read(move |archive| archive.page(owner, room.as_deref(), cursor, limit)))
    }

    #[cfg(test)]
    pub(super) fn ledger(&self, owner: Uuid) -> Ledger {
        self.wait(move |archive| archive.ledger(owner))
    }

    #[cfg(test)]
    pub(super) fn room_log(&self, room: &str) -> RoomLog {
        let room = room.to_owned();
        self.wait(move |archive| archive.room_log(&room))
    }
}

impl Archive {
    #[cfg(test)]
    pub(super) fn at(folder: std::path::PathBuf) -> Self {
        Self {
            source: Some(Source::Folder(folder, [7; 32])),
            ..Self::default()
        }
    }

    /// The time when the mailbox queued the current job.
    fn now(&self) -> u64 {
        self.time
    }

    /// Runs what waited for a place in the queue, in its order: the gaps
    /// before each job that someone waits for, that job, and then the gaps
    /// after the last job.
    fn catch_up(&mut self, waited: Waiting, unwritten: &mut HashMap<ShardName, Gap>) {
        for (gaps, time, job) in waited.asked {
            self.write(gaps, unwritten);
            self.time = time;
            job(self);
        }
        self.write(waited.gaps, unwritten);
    }

    /// Writes gaps after each gap that an earlier write could not keep. A gap
    /// that cannot be written waits for the next time.
    fn write(&mut self, gaps: HashMap<ShardName, Gap>, unwritten: &mut HashMap<ShardName, Gap>) {
        for (target, gap) in gaps {
            unwritten.entry(target).or_default().add(gap);
        }
        unwritten.retain(|target, gap| {
            self.time = gap.time_ms;
            self.keep(target, gap).is_none()
        });
    }

    /// Keeps a gap in its shard, or `None` when the shard cannot be written.
    fn keep(&self, target: &ShardName, gap: &Gap) -> Option<()> {
        match target {
            ShardName::Ledger(address) => self.agent(*address, |ledger| {
                if let Some((agent, workspace)) = &gap.owner {
                    ledger.agent = Some(*agent);
                    ledger.workspace.clone_from(workspace);
                }
                ledger.lost |= gap.letter;
                ledger.unsaved = Unsaved::add(ledger.unsaved, gap);
            }),
            ShardName::Room(room) => self.room(room, |log| {
                log.unsaved = Unsaved::add(log.unsaved, gap);
            }),
        }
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
    fn acknowledge(&self, id: Uuid, recipient: Uuid, ledgers: &[Uuid], room: Option<&str>) {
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

    fn launched(&self, owner: &Owner, launch: LaunchEntry) {
        self.agent(owner.address, |ledger| {
            ledger.agent = Some(owner.agent);
            ledger.workspace.clone_from(&owner.workspace);
            ledger.launches.push_back(launch);
        });
    }

    pub(super) fn keep_rooms(&self, owner: &Owner, rooms: &rooms::Rooms) {
        self.agent(owner.address, |ledger| {
            ledger.agent = Some(owner.agent);
            ledger.workspace.clone_from(&owner.workspace);
            ledger.rooms.clone_from(rooms);
        });
    }

    /// The rooms and the unacknowledged letters of an address in the same
    /// workspace and harness, and whether it lost one. A read changes
    /// nothing; [`History::restored`] keeps the restore.
    fn saved(&self, owner: Uuid, agent: Agent, workspace: &str) -> Option<Restored> {
        let ledger: Ledger = self.shard(Kind::Agent, &owner.to_string()).ok()?;
        if ledger.agent != Some(agent) || ledger.workspace != workspace {
            return None;
        }
        Some(Restored {
            letters: ledger
                .entries
                .iter()
                .filter(|entry| waiting(owner, entry))
                .map(Entry::letter)
                .collect(),
            rooms: ledger.rooms,
            lost: ledger.lost,
        })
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
    fn page(
        &self,
        owner: Uuid,
        room: Option<&str>,
        cursor: Option<Uuid>,
        limit: usize,
    ) -> Result<Value, &'static str> {
        let ledger: Ledger = self.shard(Kind::Agent, &owner.to_string())?;
        let entries = ledger.entries.iter().rev();
        let mine = entries.filter(|entry| entry.room.as_deref() == room);
        let (entries, next) = paged(mine, |entry| entry.id, cursor, limit)
            .ok_or("Unknown or expired cursor. Start again without --cursor.")?;
        let page: Vec<View> = entries.into_iter().map(View::from).collect();
        Ok(json!({"self":owner, "messages":page, "next_cursor":next}))
    }

    #[cfg(test)]
    fn ledger(&self, owner: Uuid) -> Ledger {
        self.store()
            .unwrap()
            .get(Kind::Agent, &owner.to_string(), self.now())
            .unwrap()
    }

    #[cfg(test)]
    fn room_log(&self, room: &str) -> RoomLog {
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
        let archive = Archive {
            changes: Some(mail.activity.notifier()),
            ..Archive::at(folder)
        };
        mail.history = History::of(archive, Some(clock));
        mail
    }
}
