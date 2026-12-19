//! A short, in-memory handoff between registrations. Only the engine can
//! select a saved mailbox, after it resolves the live workspace and address.
use super::*;

const LIMIT: usize = 64;

#[derive(Default)]
pub(super) struct Saved {
    rooms: rooms::Rooms,
    pending: VecDeque<Letter>,
    marker: Option<Marker>,
    unavailable: Option<Uuid>,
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
                marker: member.marker,
                unavailable: member.unavailable,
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
            let member = members.get_mut(&id).unwrap();
            if member.marker.as_mut().is_some_and(Marker::adopt) {
                let warning = Uuid::new_v4();
                member.unavailable = Some(warning);
                member.notify(warning);
            }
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
        member.marker = saved.marker;
        member.unavailable = saved.unavailable;
        member.changes = saved.changes;
        let wake = member
            .pending
            .iter()
            .find(|m| !m.muted)
            .map(|m| m.id)
            .or_else(|| member.changes.front().map(|m| m.id))
            .or(member.unavailable);
        if let Some(message) = wake {
            member.notify(message);
        }
    }
}

// The private profile can outlive the engine and the bounded in-memory cache.
// Only an empty file with an opaque name crosses that boundary. No run,
// conversation, workspace, body, credential or room is written to it.
pub(super) struct Marker {
    path: std::path::PathBuf,
    held: Option<std::fs::File>,
}

const RECORD_ERROR: &str = "Cannot record pending mail. Check the local mail profile.";

impl Marker {
    pub(super) fn new(
        endpoint: &crate::Endpoint,
        address: Uuid,
        workspace: &str,
    ) -> Result<Self, &'static str> {
        let path =
            identity::pending_path(endpoint, address, workspace).map_err(|_| RECORD_ERROR)?;
        Ok(Self { path, held: None })
    }

    fn acquire(&mut self) -> Result<(), &'static str> {
        // An existing marker already records pending mail for this address,
        // also while another live engine holds it. Create one only if absent.
        if self.held.is_none() && !self.adopt() {
            let file = std::fs::File::create_new(&self.path).map_err(|_| RECORD_ERROR)?;
            file.try_lock().map_err(|_| RECORD_ERROR)?;
            self.held = Some(file);
        }
        Ok(())
    }

    // Reports an existing marker and takes ownership of it if it is free.
    fn adopt(&mut self) -> bool {
        let meta = std::fs::symlink_metadata(&self.path);
        if matches!(&meta, Err(e) if e.kind()==std::io::ErrorKind::NotFound) {
            return false;
        }
        // A different engine can still own this marker. Never clear it while
        // that engine holds the lock.
        if meta.is_ok_and(|m| m.is_file() && m.len() == 0)
            && let Ok(file) = std::fs::File::options()
                .read(true)
                .write(true)
                .open(&self.path)
            && file.try_lock().is_ok()
        {
            self.held = Some(file);
        }
        true
    }

    fn clear(&mut self) {
        if self.held.is_some() {
            // Failure leaves a conservative warning on the next registration.
            let _ = std::fs::remove_file(&self.path);
            self.held = None;
        }
    }
}

impl Member {
    pub(super) fn protect_mail(&mut self) -> Result<(), &'static str> {
        if let Some(marker) = &mut self.marker {
            marker.acquire()?;
        }
        Ok(())
    }

    pub(super) fn clear_marker(&mut self) {
        if self.pending.is_empty()
            && self.unavailable.is_none()
            && let Some(marker) = &mut self.marker
        {
            marker.clear();
        }
    }

    pub(super) fn warning(&self) -> Option<Value> {
        self.unavailable.map(|id| json!({
            "id": id,
            "event": "mail.unavailable",
            "warning": "Previous unacknowledged mail is unavailable in this engine. Check room membership and ask the sender to resend."
        }))
    }
}
