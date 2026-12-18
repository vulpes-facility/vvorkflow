//! A short, in-memory handoff between registrations. Only the engine can
//! select a saved mailbox, after it resolves the live workspace and address.
use super::*;

const LIMIT: usize = 64;

#[derive(Default)]
pub(super) struct Saved {
    rooms: rooms::Rooms,
    pending: VecDeque<Letter>,
    changes: VecDeque<subscriptions::Change>,
}

struct Entry {
    address: Uuid,
    workspace: String,
    agent: Agent,
    saved: Saved,
}

#[derive(Default)]
pub(super) struct Resumes(VecDeque<Entry>);

impl Resumes {
    pub(super) fn keep(&mut self, member: Member) {
        if member.rooms.is_empty() && member.remaining() == 0 {
            return;
        }
        if self.0.len() == LIMIT {
            self.0.pop_front();
        }
        self.0.push_back(Entry {
            address: member.address,
            workspace: member.workspace,
            agent: member.agent,
            saved: Saved {
                rooms: member.rooms,
                pending: member.pending,
                changes: member.changes,
            },
        });
    }

    pub(super) fn take(&mut self, address: Uuid, workspace: &str, agent: Agent) -> Option<Saved> {
        let index = self.0.iter().position(|item| {
            item.address == address && item.workspace == workspace && item.agent == agent
        })?;
        self.0.remove(index).map(|item| item.saved)
    }
}

impl Mail {
    pub(super) fn restore(&self, members: &mut HashMap<Uuid, Member>, id: Uuid) {
        let member = &members[&id];
        let Some(mut saved) =
            self.resumes
                .lock()
                .unwrap()
                .take(member.address, &member.workspace, member.agent)
        else {
            return;
        };
        // A visible room can have changed or been recreated in our absence.
        // A saved description must never overwrite the current one.
        for (name, (description, _)) in self.room_members(members) {
            if let Some(value) = saved.rooms.get_mut(&name) {
                *value = description;
            }
        }
        let member = members.get_mut(&id).unwrap();
        member.rooms = saved.rooms;
        member.pending = saved.pending;
        member.changes = saved.changes;
        let wake = member
            .pending
            .iter()
            .find(|m| !m.muted)
            .map(|m| m.id)
            .or_else(|| member.changes.front().map(|m| m.id));
        if let Some(message) = wake {
            member.notify(message);
        }
    }
}
