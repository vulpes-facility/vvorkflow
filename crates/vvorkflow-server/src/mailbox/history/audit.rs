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
        }
    }
}

// The records after the cursor, newest first, and the cursor of the next page.
fn page<'a, T: 'a>(
    newest: impl Iterator<Item = &'a T>,
    id: impl Fn(&T) -> Uuid,
    cursor: Option<&str>,
    limit: u32,
) -> Result<(Vec<&'a T>, Option<String>), EngineError> {
    let mut newest = newest.peekable();
    if let Some(cursor) = cursor {
        let expired = || {
            refusal(
                ErrorCode::InvalidArgument,
                "Unknown or expired cursor. Read the history again without a cursor.",
            )
        };
        let cursor: Uuid = cursor.parse().map_err(|_| expired())?;
        newest
            .by_ref()
            .find(|item| id(item) == cursor)
            .ok_or_else(expired)?;
    }
    let items: Vec<_> = newest.by_ref().take(limit as usize).collect();
    let next = newest
        .peek()
        .and(items.last())
        .map(|item| id(item).to_string());
    Ok((items, next))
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

impl History {
    /// The index of the history, or one page of a ledger or a room log.
    pub(in crate::mailbox) fn audit(
        &self,
        read: &ReadMailHistory,
    ) -> Result<MailHistory, EngineError> {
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
                });
            }
            for log in store.all::<RoomLog>(Kind::Room, now).map_err(unavailable)? {
                if log.room.is_empty() {
                    continue;
                }
                history.rooms.push(MailHistoryRoom {
                    updated_ms: log.records.back().map_or(0, Record::time_ms),
                    records: log.records.len() as u32,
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
        let (records, next) = match ledgers(target)? {
            (Kind::Agent, id) => {
                let ledger: Ledger = store.get(Kind::Agent, &id, now).map_err(unavailable)?;
                let (entries, next) = page(ledger.entries.iter().rev(), |e| e.id, cursor, limit)?;
                (entries.into_iter().map(MailRecord::from).collect(), next)
            }
            (Kind::Room, id) => {
                let log: RoomLog = store.get(Kind::Room, &id, now).map_err(unavailable)?;
                let (records, next) = page(log.records.iter().rev(), Record::id, cursor, limit)?;
                (records.into_iter().map(MailRecord::from).collect(), next)
            }
        };
        history.records = records;
        history.next_cursor = next;
        Ok(history)
    }

    /// Clears one ledger or room log, or the whole history. A message that a
    /// recipient has not acknowledged stays, and so do the rooms and the loss
    /// notice of a ledger: they are live state, not records.
    pub(in crate::mailbox) fn clear(
        &self,
        target: Option<&MailHistoryTarget>,
    ) -> Result<(), EngineError> {
        let store = self
            .store()
            .ok_or_else(|| refusal(ErrorCode::FailedPrecondition, UNAVAILABLE))?;
        let now = self.now();
        let ledger = |ledger: &mut Ledger| ledger.entries.retain(Entry::unacknowledged);
        let log = |log: &mut RoomLog| {
            log.records
                .retain(|record| matches!(record, Record::Message(entry) if entry.unacknowledged()))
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

impl Mail {
    /// `mail.history` of the owner.
    pub(crate) fn read_history(&self, read: &ReadMailHistory) -> Result<MailHistory, EngineError> {
        self.history.audit(read)
    }

    /// `mail.clear` of the owner. The open audit reads the history again.
    pub(crate) fn clear_history(
        &self,
        target: Option<&MailHistoryTarget>,
    ) -> Result<(), EngineError> {
        self.history.clear(target)?;
        self.activity.changed();
        Ok(())
    }
}

#[cfg(test)]
mod tests;
