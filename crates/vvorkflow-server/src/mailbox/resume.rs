//! A short, in-memory handoff between registrations. Only the engine can
//! select a saved mailbox, after it resolves the live workspace and address.
use super::*;
use vvorkflow_protocol::locks;

const LIMIT: usize = 64;
/// Claude Code starts the next conversation right after a `/clear` end.
const HANDOFF: Duration = Duration::from_secs(30);

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Saved {
    rooms: rooms::Rooms,
    #[serde(with = "handover::letters")]
    pending: VecDeque<Letter>,
    #[serde(skip)]
    marker: Option<Marker>,
    unavailable: Option<Uuid>,
    changes: VecDeque<subscriptions::Change>,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    address: Uuid,
    workspace: String,
    agent: Agent,
    saved: Saved,
    handoff: Option<Handoff>,
}

/// After `/clear` the harness starts a conversation with a new address in
/// the same terminal. Offer it the saved mailbox once, for a short time.
#[derive(Serialize, Deserialize)]
pub(super) struct Handoff {
    terminals: Vec<(String, String)>,
    verified: bool,
    #[serde(with = "handover::deadline")]
    deadline: Instant,
}

impl Handoff {
    pub(super) fn new(
        origin: Option<&registration::Workspace>,
        caller: Option<(&str, &str)>,
    ) -> Option<Self> {
        let origin = origin?;
        Some(Self {
            terminals: origin
                .terminals()
                .into_iter()
                .map(|(e, t)| (e.to_owned(), t.to_owned()))
                .collect(),
            // One terminal, and the processes of the end belong to it.
            verified: origin.terminal().is_some() && caller.is_some_and(|t| origin.includes(t)),
            deadline: Instant::now() + HANDOFF,
        })
    }
}

pub(super) enum Offer {
    Taken(Saved),
    Refused,
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Resumes(VecDeque<Entry>);

impl Resumes {
    /// Takes the saved mailboxes of a handover. Each one keeps the file of
    /// its pending letters closed, as [`Resumes::keep`] leaves it.
    pub(super) fn adopt(&mut self, endpoint: &crate::Endpoint) {
        for entry in &mut self.0 {
            entry.saved.marker = Marker::new(endpoint, entry.address, &entry.workspace).ok();
        }
    }

    /// Saves the mailbox of a run that ended. Its client is gone, so the
    /// saved mailbox keeps the file of its pending letters on the disk but
    /// closes it: the engine keeps an open file only for a live run, and the
    /// run that takes the mailbox opens the file again.
    pub(super) fn keep(&mut self, member: Member, handoff: Option<Handoff>) {
        if member.rooms.is_empty() && member.remaining() == 0 {
            return;
        }
        if self.0.len() == LIMIT {
            self.0.pop_front();
        }
        let mut marker = member.marker;
        if let Some(marker) = &mut marker {
            marker.release();
        }
        self.0.push_back(Entry {
            address: member.address,
            workspace: member.workspace,
            agent: member.agent,
            saved: Saved {
                rooms: member.rooms,
                pending: member.pending,
                marker,
                unavailable: member.unavailable,
                changes: member.changes,
            },
            handoff,
        });
    }

    pub(super) fn take(&mut self, address: Uuid, workspace: &str, agent: Agent) -> Option<Saved> {
        let index = self.0.iter().position(|item| {
            item.address == address && item.workspace == workspace && item.agent == agent
        })?;
        self.0.remove(index).map(|item| item.saved)
    }

    // The first related start takes the offer, or ends it if a condition
    // fails. A refused mailbox stays available to its own address.
    pub(super) fn claim(
        &mut self,
        agent: Agent,
        workspace: &str,
        terminals: &[(&str, &str)],
        verified: Option<(&str, &str)>,
    ) -> Option<Offer> {
        let index = self.0.iter().rposition(|item| {
            item.agent == agent
                && item.workspace == workspace
                && item.handoff.as_ref().is_some_and(|offer| {
                    offer
                        .terminals
                        .iter()
                        .any(|(e, t)| terminals.contains(&(e.as_str(), t.as_str())))
                })
        })?;
        let offer = self.0[index].handoff.take()?;
        if offer.verified
            && Instant::now() <= offer.deadline
            && verified
                == offer
                    .terminals
                    .first()
                    .map(|(e, t)| (e.as_str(), t.as_str()))
        {
            return self.0.remove(index).map(|item| Offer::Taken(item.saved));
        }
        Some(Offer::Refused)
    }
}

impl Mail {
    /// Gives a new run the mailbox of its address: from the memory, from the
    /// run before it in the same terminal, or `saved` from the history,
    /// which the registration read before it took the lock.
    pub(super) fn restore(
        &self,
        members: &mut HashMap<Uuid, Member>,
        id: Uuid,
        saved: Option<history::Restored>,
    ) {
        let member = &members[&id];
        let mut resumes = locks::lock(&self.resumes);
        let mut found = resumes
            .take(member.address, &member.workspace, member.agent)
            .map(Offer::Taken);
        let cleared = found.is_none() && member.origin.as_ref().is_some_and(|o| o.cleared());
        if cleared && let Some(origin) = &member.origin {
            found = resumes.claim(
                member.agent,
                &member.workspace,
                &origin.terminals(),
                origin.verified(),
            );
        }
        drop(resumes);
        // A saved mailbox closed the file of its pending letters.
        let taken = matches!(found, Some(Offer::Taken(_)));
        let mut saved = match found {
            Some(Offer::Taken(saved)) => saved,
            refused => {
                let member = members.get_mut(&id).unwrap();
                let recorded =
                    refused.is_some() || member.marker.as_mut().is_some_and(Marker::adopt);
                // Only a marker that another live engine holds keeps the
                // mailbox there. Without a marker nothing waits elsewhere.
                let free = refused.is_none()
                    && (!recorded || member.marker.as_ref().is_none_or(Marker::held));
                let restored = free.then_some(saved).flatten();
                if free {
                    let lost = restored.as_ref().is_some_and(|saved| saved.lost);
                    self.history.restored(&member.owner(), lost);
                }
                let Some(restored) = restored else {
                    if recorded {
                        member.warn_unavailable();
                    }
                    return;
                };
                let mut pending: VecDeque<_> = restored.letters.into();
                for letter in &mut pending {
                    let topic = if letter.room.is_some() {
                        "room.message"
                    } else {
                        "dm.received"
                    };
                    letter.muted = !member.subscriptions.contains(topic);
                }
                if !pending.is_empty() {
                    let _ = member.protect_mail();
                }
                Saved {
                    rooms: restored.rooms,
                    pending,
                    marker: member.marker.take(),
                    unavailable: restored.lost.then(Uuid::new_v4),
                    changes: VecDeque::new(),
                }
            }
        };
        // A visible room can have changed or been recreated in our absence.
        // A saved description must never overwrite the current one.
        for (name, (description, _)) in self.room_members(members) {
            if let Some(value) = saved.rooms.get_mut(&name) {
                *value = description;
            }
        }
        let member = members.get_mut(&id).unwrap();
        self.update_rooms(member, |rooms| *rooms = saved.rooms);
        member.pending = saved.pending;
        member.unavailable = saved.unavailable;
        member.changes = saved.changes;
        if cleared {
            // The letters now wait under a new address. Record them there
            // before the marker of the previous address goes away.
            let recorded = (member.pending.is_empty() && member.unavailable.is_none())
                || member.protect_mail().is_ok();
            if recorded && let Some(previous) = &mut saved.marker {
                if taken {
                    previous.adopt();
                }
                previous.clear();
            }
        } else {
            member.marker = saved.marker;
            if taken && (!member.pending.is_empty() || member.unavailable.is_some()) {
                let _ = member.protect_mail();
            }
        }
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
    pub(super) fn reopen(
        endpoint: &crate::Endpoint,
        address: Uuid,
        workspace: &str,
    ) -> Option<Self> {
        let mut marker = Self::new(endpoint, address, workspace).ok()?;
        marker.adopt();
        Some(marker)
    }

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

    fn held(&self) -> bool {
        self.held.is_some()
    }

    /// Closes the file and so releases its lock, and leaves it on the disk.
    fn release(&mut self) {
        self.held = None;
    }

    fn clear(&mut self) {
        if self.held.is_some() {
            // Failure leaves a conservative warning on the next registration.
            let _ = std::fs::remove_file(&self.path);
            self.held = None;
        }
    }
}

// The marker is the one file that the engine changes under the lock of the
// mailbox: a delivery needs the result of `acquire` at once.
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

    fn warn_unavailable(&mut self) {
        let warning = Uuid::new_v4();
        self.unavailable = Some(warning);
        self.notify(warning);
    }

    pub(super) fn warning(&self) -> Option<Value> {
        self.unavailable.map(|id| json!({
            "id": id,
            "event": "mail.unavailable",
            "warning": "Previous unacknowledged mail is unavailable in this engine. Check room membership and ask the sender to resend."
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Agent::{Claude, Codex};

    fn offer(terminals: &[&str], verified: bool, deadline: Instant) -> Resumes {
        Resumes(VecDeque::from([Entry {
            address: Uuid::new_v4(),
            workspace: "alpha".into(),
            agent: Claude,
            saved: Saved::default(),
            handoff: Some(Handoff {
                terminals: terminals
                    .iter()
                    .map(|t| ("host".into(), (*t).to_owned()))
                    .collect(),
                verified,
                deadline,
            }),
        }]))
    }

    fn claim(
        resumes: &mut Resumes,
        agent: Agent,
        workspace: &str,
        verified: Option<&str>,
    ) -> &'static str {
        let terminals: Vec<_> = verified
            .into_iter()
            .chain(["t1"])
            .map(|id| ("host", id))
            .collect();
        match resumes.claim(
            agent,
            workspace,
            &terminals,
            verified.map(|id| ("host", id)),
        ) {
            None => "none",
            Some(Offer::Taken(_)) => "taken",
            Some(Offer::Refused) => "refused",
        }
    }

    /// The file of the pending letters of a run stays open and locked only
    /// while the run lives: the saved mailbox of a run that ended keeps the
    /// file closed, and the run that takes the mailbox locks it again.
    #[test]
    fn a_saved_mailbox_keeps_the_file_of_its_letters_closed_until_a_run_takes_it() {
        let base = tempfile::tempdir().unwrap();
        let endpoint = crate::Endpoint::in_folder(base.path().join("profile"));
        endpoint.prepare().unwrap();
        let mail = Mail::default();
        let (id, _, _) = mail.join("alpha".into(), Claude);
        let (_, sender, _) = mail.join("alpha".into(), Codex);
        let address = mail.members()[&id].address;
        let marker = || Marker::new(&endpoint, address, "alpha").unwrap();
        mail.members().get_mut(&id).unwrap().marker = Some(marker());
        let path = identity::pending_path(&endpoint, address, "alpha").unwrap();
        let locked = || {
            let file = std::fs::File::options()
                .read(true)
                .write(true)
                .open(&path)
                .unwrap();
            file.try_lock().is_err()
        };
        let send = Command::Send {
            target: Target::Agent(id.to_string()),
            key: "one".into(),
            body: "wait for me".into(),
        };
        mail.call(sender, send).unwrap();
        assert!(locked());

        // The client of the run is gone.
        mail.end(&mut mail.members(), id, None);
        assert!(path.is_file());
        assert!(!locked());

        // A new run of the same address takes the saved mailbox.
        let (next, _, _) = mail.join("alpha".into(), Claude);
        {
            let mut members = mail.members();
            let member = members.get_mut(&next).unwrap();
            member.address = address;
            member.marker = Some(marker());
            mail.restore(&mut members, next, None);
            assert_eq!(members[&next].pending.len(), 1);
        }
        assert!(locked());
    }

    #[test]
    fn a_clear_offer_cannot_cross_hosts_with_the_same_session_id() {
        let mut resumes = offer(&["t1"], true, Instant::now() + HANDOFF);
        assert!(
            resumes
                .claim(Claude, "alpha", &[("other", "t1")], Some(("other", "t1")))
                .is_none()
        );
        assert_eq!(claim(&mut resumes, Claude, "alpha", Some("t1")), "taken");
    }

    // The offer works once. A refused mailbox stays for its own address.
    fn check(case: &str, mut resumes: Resumes, start: (Agent, &str, Option<&str>), want: &str) {
        let first = claim(&mut resumes, start.0, start.1, start.2);
        let again = claim(&mut resumes, Claude, "alpha", Some("t1"));
        println!(
            "{case}: first={first} again={again} kept={}",
            resumes.0.len()
        );
        assert_eq!(first, want, "{case}");
        if first != "none" {
            assert_eq!(again, "none", "{case}");
            assert_eq!(resumes.0.len(), usize::from(first == "refused"), "{case}");
        }
    }

    #[test]
    fn a_snapshot_keeps_a_clear_offer_and_does_not_extend_its_deadline() {
        for (offset, want) in [(0, "refused"), (15, "taken")] {
            let start = offer(&["t1"], true, Instant::now() + Duration::from_secs(offset));
            let bytes = serde_json::to_vec(&start).unwrap();
            let restored: Resumes = serde_json::from_slice(&bytes).unwrap();
            check("handover", restored, (Claude, "alpha", Some("t1")), want);
        }
    }

    #[test]
    fn a_clear_offer_goes_once_to_its_own_terminal_in_time() {
        let open = Instant::now() + HANDOFF;
        let late = Instant::now().checked_sub(Duration::from_secs(1)).unwrap();
        let t1 = Some("t1");
        check(
            "same terminal",
            offer(&["t1"], true, open),
            (Claude, "alpha", t1),
            "taken",
        );
        check(
            "other terminal",
            offer(&["t2"], true, open),
            (Claude, "alpha", Some("t3")),
            "none",
        );
        check(
            "other harness",
            offer(&["t1"], true, open),
            (Codex, "alpha", t1),
            "none",
        );
        check(
            "other workspace",
            offer(&["t1"], true, open),
            (Claude, "beta", t1),
            "none",
        );
        check(
            "folder match",
            offer(&["t1"], true, open),
            (Claude, "alpha", None),
            "refused",
        );
        check(
            "unverified end",
            offer(&["t1"], false, open),
            (Claude, "alpha", t1),
            "refused",
        );
        check(
            "shared end",
            offer(&["t1", "t2"], false, open),
            (Claude, "alpha", t1),
            "refused",
        );
        check(
            "expired",
            offer(&["t1"], true, late),
            (Claude, "alpha", t1),
            "refused",
        );
    }
}
