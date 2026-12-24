//! The audit of the mail history for the owner of the engine: the protocol
//! methods `mail.history` and `mail.clear` (docs/architecture/workbench.md,
//! "Pager view"). An agent never reaches them.
use super::*;
use vvorkflow_protocol::{
    EngineError, ErrorCode, MailDelivery, MailDeliveryState, MailHistory, MailHistoryAgent,
    MailHistoryKind, MailHistoryRoom, MailHistoryTarget, MailParty, MailRecord, MailRecordKind,
    ReadMailHistory,
};

const PAGE: u32 = 50;
const LARGEST_PAGE: u32 = 100;

fn refusal(code: ErrorCode, message: &str) -> EngineError {
    EngineError {
        code,
        message: message.to_owned(),
    }
}

fn unavailable(error: std::io::Error) -> EngineError {
    report(error);
    refusal(ErrorCode::FailedPrecondition, UNAVAILABLE)
}

const EXPIRED: &str = "Unknown or expired cursor. Read the history again without a cursor.";

fn party(party: &Party) -> MailParty {
    MailParty {
        id: party.id.to_string(),
        agent: party.agent,
        workspace: party.workspace.clone(),
        machine: party.machine.clone(),
    }
}

fn state(delivery: Delivery) -> MailDeliveryState {
    match delivery {
        Delivery::Pending => MailDeliveryState::Pending,
        Delivery::Accepted => MailDeliveryState::Accepted,
        Delivery::Duplicate => MailDeliveryState::Duplicate,
        Delivery::Full => MailDeliveryState::Full,
        Delivery::Gone => MailDeliveryState::Gone,
        Delivery::Absent => MailDeliveryState::Absent,
        Delivery::Failed => MailDeliveryState::Failed,
    }
}

impl From<&Entry> for MailRecord {
    fn from(entry: &Entry) -> Self {
        let to = entry.to.iter().map(|recipient| MailDelivery {
            party: party(&recipient.party),
            message: recipient.message.map(|id| id.to_string()),
            delivery: state(recipient.delivery),
            acked_ms: recipient.acked_ms,
        });
        Self {
            kind: MailRecordKind::Message,
            id: entry.id.to_string(),
            time_ms: entry.time_ms,
            from: party(&entry.from),
            to: to.collect(),
            room: entry.room.clone(),
            broadcast: entry.broadcast,
            reply_to: entry.reply_to.map(|id| id.to_string()),
            body: Some(entry.body.clone()),
            description: None,
            launch: None,
        }
    }
}

impl From<&LaunchEntry> for MailRecord {
    fn from(launch: &LaunchEntry) -> Self {
        Self {
            kind: MailRecordKind::Launch,
            id: launch.id.to_string(),
            time_ms: launch.time_ms,
            from: party(&launch.from),
            to: Vec::new(),
            room: None,
            broadcast: false,
            reply_to: None,
            body: None,
            description: None,
            launch: Some(launch.launch.clone()),
        }
    }
}

/// A record of a ledger: a message or a launch.
enum LedgerItem<'a> {
    Message(&'a Entry),
    Launch(&'a LaunchEntry),
}

impl LedgerItem<'_> {
    fn id(&self) -> Uuid {
        match self {
            Self::Message(entry) => entry.id,
            Self::Launch(launch) => launch.id,
        }
    }

    fn time_ms(&self) -> u64 {
        match self {
            Self::Message(entry) => entry.time_ms,
            Self::Launch(launch) => launch.time_ms,
        }
    }
}

impl From<&LedgerItem<'_>> for MailRecord {
    fn from(item: &LedgerItem<'_>) -> Self {
        match item {
            LedgerItem::Message(entry) => (*entry).into(),
            LedgerItem::Launch(launch) => (*launch).into(),
        }
    }
}

impl From<&Record> for MailRecord {
    fn from(record: &Record) -> Self {
        let (kind, agent, description) = match record {
            Record::Message(entry) => return entry.into(),
            Record::Join { agent, .. } => (MailRecordKind::Join, agent, None),
            Record::Leave { agent, .. } => (MailRecordKind::Leave, agent, None),
            Record::Describe {
                agent, description, ..
            } => (MailRecordKind::Describe, agent, Some(description.clone())),
        };
        Self {
            kind,
            id: record.id().to_string(),
            time_ms: record.time_ms(),
            from: party(agent),
            to: Vec::new(),
            room: None,
            broadcast: false,
            reply_to: None,
            body: None,
            description,
            launch: None,
        }
    }
}

// One page of records as the protocol gives them.
fn page<'a, T: 'a>(
    newest: impl Iterator<Item = &'a T>,
    id: impl Fn(&T) -> Uuid,
    cursor: Option<&str>,
    limit: u32,
) -> Result<(Vec<MailRecord>, Option<String>), EngineError>
where
    MailRecord: From<&'a T>,
{
    let expired = || refusal(ErrorCode::InvalidArgument, EXPIRED);
    let cursor = cursor
        .map(str::parse::<Uuid>)
        .transpose()
        .map_err(|_| expired())?;
    let (items, next) = paged(newest, id, cursor, limit as usize).ok_or_else(expired)?;
    let records = items.into_iter().map(MailRecord::from).collect();
    Ok((records, next.map(|id| id.to_string())))
}

fn ledgers(target: &MailHistoryTarget) -> Result<(Kind, String), EngineError> {
    let id = &target.id;
    match target.kind {
        MailHistoryKind::Agent => id
            .parse::<Uuid>()
            .map(|id| (Kind::Agent, id.to_string()))
            .map_err(|_| refusal(ErrorCode::InvalidArgument, "Use the full ID of an agent.")),
        MailHistoryKind::Room => rooms::validate(id)
            .map(|()| (Kind::Room, id.clone()))
            .map_err(|message| refusal(ErrorCode::InvalidArgument, message)),
    }
}

impl Archive {
    /// The index of the history, or one page of a ledger or a room log.
    fn audit(&self, read: &ReadMailHistory) -> Result<MailHistory, EngineError> {
        let store = self
            .store()
            .ok_or_else(|| refusal(ErrorCode::FailedPrecondition, UNAVAILABLE))?;
        let now = self.now();
        let limit = read.limit.unwrap_or(PAGE);
        if !(1..=LARGEST_PAGE).contains(&limit) {
            return Err(refusal(
                ErrorCode::InvalidArgument,
                "Use a limit between 1 and 100.",
            ));
        }
        let mut history = MailHistory {
            agents: Vec::new(),
            rooms: Vec::new(),
            records: Vec::new(),
            next_cursor: None,
        };
        let Some(target) = &read.target else {
            if read.cursor.is_some() {
                return Err(refusal(
                    ErrorCode::InvalidArgument,
                    "A cursor needs the target of its page.",
                ));
            }
            for ledger in store.all::<Ledger>(Kind::Agent, now).map_err(unavailable)? {
                history.agents.push(MailHistoryAgent {
                    id: ledger.address.to_string(),
                    agent: ledger.agent,
                    // The name of the workspace, as in the records.
                    workspace: activity::label(&ledger.workspace),
                    updated_ms: ledger.updated_ms,
                    lost: ledger.lost,
                    messages: ledger.entries.len() as u32,
                    unsaved: ledger.unsaved.map_or(0, |unsaved| unsaved.count),
                });
            }
            for log in store.all::<RoomLog>(Kind::Room, now).map_err(unavailable)? {
                if log.room.is_empty() {
                    continue;
                }
                history.rooms.push(MailHistoryRoom {
                    updated_ms: log.records.back().map_or(0, Record::time_ms),
                    records: log.records.len() as u32,
                    unsaved: log.unsaved.map_or(0, |unsaved| unsaved.count),
                    id: log.room,
                });
            }
            // The latest activity first.
            history
                .agents
                .sort_by(|a, b| (b.updated_ms, &a.id).cmp(&(a.updated_ms, &b.id)));
            history
                .rooms
                .sort_by(|a, b| (b.updated_ms, &a.id).cmp(&(a.updated_ms, &b.id)));
            return Ok(history);
        };
        let cursor = read.cursor.as_deref();
        let shard = |message| refusal(ErrorCode::FailedPrecondition, message);
        let (records, next) = match ledgers(target)? {
            (Kind::Agent, id) => {
                let ledger: Ledger = self.shard(Kind::Agent, &id).map_err(shard)?;
                // The messages and the launches, the newest first.
                let mut items: Vec<LedgerItem<'_>> = ledger
                    .entries
                    .iter()
                    .map(LedgerItem::Message)
                    .chain(ledger.launches.iter().map(LedgerItem::Launch))
                    .collect();
                // A stable sort keeps the later of two records at one time
                // first, as the ledger has them.
                items.reverse();
                items.sort_by_key(|item| std::cmp::Reverse(item.time_ms()));
                page(items.iter(), LedgerItem::id, cursor, limit)?
            }
            (Kind::Room, id) => {
                let log: RoomLog = self.shard(Kind::Room, &id).map_err(shard)?;
                page(log.records.iter().rev(), Record::id, cursor, limit)?
            }
        };
        history.records = records;
        history.next_cursor = next;
        Ok(history)
    }

    /// Clears one ledger or room log, or the whole history, with the gaps of
    /// its records. A message that a recipient has not acknowledged stays,
    /// and so do the rooms and the loss notice of a ledger: they are live
    /// state, not records.
    fn clear(&self, target: Option<&MailHistoryTarget>) -> Result<(), EngineError> {
        let store = self
            .store()
            .ok_or_else(|| refusal(ErrorCode::FailedPrecondition, UNAVAILABLE))?;
        let now = self.now();
        let ledger = |ledger: &mut Ledger| {
            ledger.entries.retain(Entry::unacknowledged);
            ledger.unsaved = None;
        };
        let log = |log: &mut RoomLog| {
            log.records.retain(
                |record| matches!(record, Record::Message(entry) if entry.unacknowledged()),
            );
            log.unsaved = None;
        };
        match target.map(ledgers).transpose()? {
            None => store
                .each(Kind::Agent, now, ledger)
                .and_then(|()| store.each(Kind::Room, now, log)),
            Some((Kind::Agent, id)) => store.update(Kind::Agent, &id, now, ledger),
            Some((Kind::Room, id)) => store.update(Kind::Room, &id, now, log),
        }
        .map_err(unavailable)
    }
}

impl History {
    /// A request of the owner, which the thread of the history answers after
    /// the earlier changes.
    async fn owner<T: Send + 'static>(
        &self,
        request: impl FnOnce(&Archive) -> Result<T, EngineError> + Send + 'static,
    ) -> Result<T, EngineError> {
        let answer = self.read(request).await;
        answer.unwrap_or_else(|_| Err(refusal(ErrorCode::FailedPrecondition, UNAVAILABLE)))
    }
}

impl Mail {
    /// `mail.history` of the owner.
    pub(crate) async fn read_history(
        &self,
        read: &ReadMailHistory,
    ) -> Result<MailHistory, EngineError> {
        let read = read.clone();
        self.history
            .owner(move |archive| archive.audit(&read))
            .await
    }

    /// `mail.clear` of the owner. The open audit reads the history again.
    pub(crate) async fn clear_history(
        &self,
        target: Option<&MailHistoryTarget>,
    ) -> Result<(), EngineError> {
        let target = target.cloned();
        let clear = move |archive: &Archive| archive.clear(target.as_ref());
        self.history.owner(clear).await
    }
}

#[cfg(test)]
mod tests;
