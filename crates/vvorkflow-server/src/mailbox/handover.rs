//! Private, local handover only. The snapshot contains live credentials.
//! It never enters a peer packet, the workbench, a file or a log.
use super::*;
use serde::{Deserializer, Serializer};
use std::collections::HashSet;
use std::sync::atomic::Ordering;
use vvorkflow_protocol::locks;

pub(crate) const LIMIT: usize = crate::MAX_MESSAGE;
pub(super) const BUSY: &str = "Mail is moving to the new engine. Retry with the same key.";

#[derive(Default)]
pub(super) struct Transfer {
    pub frozen: watch::Sender<bool>,
    pub committed: watch::Sender<bool>,
    pub ended: Mutex<HashSet<Uuid>>,
    pub waiting: Mutex<HashSet<Uuid>>,
}

// Keep the skipped fields of an inbox letter private on the normal wire.
pub(super) mod letters {
    use super::*;
    pub fn serialize<S: Serializer>(value: &VecDeque<Letter>, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeSeq;
        let mut seq = s.serialize_seq(Some(value.len()))?;
        for l in value {
            seq.serialize_element(&(l, l.muted, l.sender_run, l.group))?;
        }
        seq.end()
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<VecDeque<Letter>, D::Error> {
        let entries = Vec::<(Letter, bool, Option<Uuid>, Option<Uuid>)>::deserialize(d)?;
        Ok(entries
            .into_iter()
            .map(|(mut l, muted, sender, group)| {
                l.muted = muted;
                l.sender_run = sender;
                l.group = group;
                l
            })
            .collect())
    }
}

pub(super) mod signal {
    use super::*;
    pub fn serialize<S: Serializer>(
        value: &watch::Sender<Signal>,
        s: S,
    ) -> Result<S::Ok, S::Error> {
        value.borrow().serialize(s)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<watch::Sender<Signal>, D::Error> {
        Ok(watch::channel(Signal::deserialize(d)?).0)
    }
}

// Instant has no shared epoch. The two local engines share a wall clock.
pub(super) mod deadline {
    use super::*;
    pub fn serialize<S: Serializer>(value: &Instant, s: S) -> Result<S::Ok, S::Error> {
        let left = value.saturating_duration_since(Instant::now()).as_millis() as u64;
        s.serialize_u64(now_ms().saturating_add(left))
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Instant, D::Error> {
        let expires = u64::deserialize(d)?;
        let now = now_ms();
        if expires <= now {
            return Ok(Instant::now() - Duration::from_millis(1));
        }
        Ok(Instant::now() + Duration::from_millis((expires - now).min(30000)))
    }
}

#[derive(Serialize)]
struct Export<'a> {
    kind: &'static str,
    runs: &'a HashMap<Uuid, Member>,
    presence: peers::Presence,
    registrations: u64,
    origins: HashMap<Uuid, registration::Origin>,
    resumes: &'a resume::Resumes,
}

#[derive(Deserialize)]
pub(crate) struct MailboxSnapshot {
    kind: String,
    runs: HashMap<Uuid, Member>,
    #[serde(default)]
    presence: peers::Presence,
    registrations: u64,
    origins: HashMap<Uuid, registration::Origin>,
    resumes: resume::Resumes,
}

const KIND: &str = "mailbox.handover.v1";
impl MailboxSnapshot {
    #[cfg(test)]
    pub(super) fn restore_test_runs(self, mail: &Mail) {
        mail.peers.restore_presence(self.presence);
        *mail.members() = self.runs;
    }

    pub(crate) fn parse(text: &str) -> Option<Self> {
        if text.len() > LIMIT {
            return None;
        }
        let snapshot: Self = serde_json::from_str(text).ok()?;
        (snapshot.kind == KIND).then_some(snapshot)
    }
}

struct Buffer(Vec<u8>);
impl std::io::Write for Buffer {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > LIMIT - self.0.len() {
            return Err(std::io::Error::other("Mailbox snapshot too large."));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl crate::access::MailHandover for Mail {
    type Snapshot = MailboxSnapshot;

    fn parse_snapshot(text: &str) -> Option<Self::Snapshot> {
        MailboxSnapshot::parse(text)
    }

    async fn freeze(&self) -> Result<String, String> {
        self.freeze().await
    }

    fn finish_transfer(&self, commit: bool) {
        self.finish_transfer(commit);
    }

    fn set_peers(self: &Arc<Self>, enabled: bool, peers: Vec<crate::access::Peer>) {
        self.set_peers(enabled, peers);
    }

    async fn connection_status(&self, discover: bool) -> crate::access::MailStatus {
        self.connection_status(discover).await
    }
}

impl Mail {
    pub(super) fn frozen(&self) -> bool {
        *self.transfer.frozen.borrow()
    }

    fn export(&self) -> Result<String, String> {
        let members = self.members();
        let origins = members
            .iter()
            .filter_map(|(&id, m)| Some((id, m.origin.as_ref()?.export())))
            .collect();
        let mut buffer = Buffer(Vec::new());
        serde_json::to_writer(
            &mut buffer,
            &Export {
                kind: KIND,
                runs: &members,
                presence: self.peers.transfer_presence(),
                origins,
                registrations: self.registrations.load(Ordering::Relaxed),
                resumes: &locks::lock(&self.resumes),
            },
        )
        .map_err(|_| "Cannot export the mailbox within 32 MiB.")?;
        String::from_utf8(buffer.0).map_err(|_| "Invalid mail snapshot.".into())
    }

    pub(crate) async fn freeze(&self) -> Result<String, String> {
        {
            let _members = self.members();
            if self.transfer.frozen.send_replace(true) {
                return Err(BUSY.into());
            }
        }
        let result = match timeout(Duration::from_secs(1), self.credentials.after(())).await {
            Ok(Ok(())) => self.export(),
            _ => Err("Mail credential writes did not finish.".into()),
        };
        if result.is_err() {
            self.finish_transfer(false);
        }
        result
    }

    pub(crate) fn finish_transfer(&self, commit: bool) {
        let mut members = self.members();
        if !self.frozen() {
            return;
        }
        let ended = std::mem::take(&mut *locks::lock(&self.transfer.ended));
        if commit {
            // The profile stopped its writers before it released the lock.
            // Dropping a credential here cannot remove the adopted file.
            self.transfer.committed.send_replace(true);
            members.clear();
            *locks::lock(&self.resumes) = Default::default();
        } else {
            self.transfer.frozen.send_replace(false);
            for id in ended {
                self.unregister(&mut members, id);
            }
            self.refresh_subscriptions(&mut members, None);
        }
        self.activity.changed();
        self.peers.changed();
    }

    pub(crate) async fn adopt(self: &Arc<Self>, shared: &Shared, mut snapshot: MailboxSnapshot) {
        let mut ids = HashMap::<String, HashSet<String>>::new();
        for origin in snapshot.origins.values() {
            for (host, session) in &origin.sessions {
                ids.entry(host.clone()).or_default().insert(session.clone());
            }
        }
        let hosts = session_host::Hosts::restore(shared, ids).await;
        let mut watches = Vec::new();
        let ep = &shared.endpoint;
        self.registrations
            .store(snapshot.registrations, Ordering::Relaxed);
        self.peers.restore_presence(snapshot.presence);
        snapshot.resumes.adopt(ep);
        for (id, mut run) in snapshot.runs {
            run.marker = resume::Marker::reopen(ep, run.address, &run.workspace);
            run._credential = Some(self.credentials.adopt(ep, run.agent, run.binding.1));
            run.origin = snapshot
                .origins
                .remove(&id)
                .and_then(|o| o.restore(&hosts, &run.workspace));
            if run.origin.is_none() {
                snapshot.resumes.keep(run, None);
                continue;
            }
            locks::lock(&self.transfer.waiting).insert(id);
            watches.push((id, run.signal.subscribe()));
            self.members().insert(id, run);
        }
        *locks::lock(&self.resumes) = snapshot.resumes;
        for (id, mut signal) in watches {
            let weak = Arc::downgrade(self);
            let end = hosts.end.clone();
            tokio::spawn(async move {
                let grace = tokio::time::sleep(Duration::from_secs(10));
                tokio::pin!(grace);
                let mut waiting = true;
                loop {
                    // Arm every watcher before checking the terminal. A single
                    // exit can end several registrations on this shared host.
                    let changed = end.notified();
                    tokio::pin!(changed);
                    changed.as_mut().enable();
                    {
                        let Some(mail) = weak.upgrade() else { return };
                        let mut members = mail.members();
                        let Some(run) = members.get(&id) else { return };
                        if run.origin.as_ref().is_none_or(|o| o.ended()) {
                            mail.unregister(&mut members, id);
                            return;
                        }
                    }
                    tokio::select! {
                        ()=changed=>{},
                        result=signal.changed()=>if result.is_err(){return},
                        ()=&mut grace,if waiting=>{
                            waiting=false;
                            let Some(mail)=weak.upgrade() else{return};
                            let mut members=mail.members();
                            if locks::lock(&mail.transfer.waiting).remove(&id) {
                                mail.unregister(&mut members,id);
                                return;
                            }
                        }
                    }
                }
            });
        }
        self.adopted();
    }

    fn adopted(&self) {
        // Compare against the transferred roster only after all live
        // origins have been restored. Lost terminals are departures.
        self.refresh_subscriptions(&mut self.members(), None);
        self.peers.changed();
        self.activity.changed();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn snapshot_preserves_private_letter_fields_and_retry_identity_and_can_roll_back() {
        let old = Mail::default();
        let (a, sender, _) = old.join("workspace".into(), Agent::Claude);
        let (b, recipient, _) = old.join("workspace".into(), Agent::Codex);
        old.call(
            recipient,
            Command::Join {
                room: "shared".into(),
                description: Some("team".into()),
            },
        )
        .unwrap();
        old.call(
            recipient,
            Command::Subscribe {
                topic: "dm.received".into(),
                enabled: false,
            },
        )
        .unwrap();
        let send = || Command::Send {
            target: Target::Agent(b.to_string()),
            key: "retry".into(),
            body: "sample".into(),
        };
        old.call(sender, send()).unwrap();
        let id = old.members()[&b].pending[0].id;
        old.members()
            .get_mut(&b)
            .unwrap()
            .unconfirmed
            .insert((a, id));
        let text = old.freeze().await.unwrap();
        assert!(old.call(recipient, Command::Ack(id.to_string())).is_err());
        let mut value: Value = serde_json::from_str(&text).unwrap();
        value["future"] = json!(42);
        let snapshot = MailboxSnapshot::parse(&value.to_string()).unwrap();
        let run = &snapshot.runs[&b];
        assert!(run.unconfirmed.contains(&(a, id)));
        assert!(run.rooms.contains_key("shared"));
        assert!(!run.subscriptions.contains("dm.received"));
        assert!(run.pending[0].muted);
        assert_eq!(run.pending[0].sender_run, Some(a));
        assert_eq!(run.binding.0, recipient.1);
        let new = Mail::default();
        *new.members() = snapshot.runs;
        let Answer::Once(result) = new.call(sender, send()).unwrap() else {
            panic!()
        };
        assert_eq!(result["duplicate"], true);
        assert_eq!(new.members()[&b].pending.len(), 1);
        old.finish_transfer(false);
        assert!(!old.frozen());
        assert!(old.call(recipient, Command::Ack(id.to_string())).is_ok());
    }

    #[tokio::test]
    async fn adoption_reports_a_lost_origin_once_to_each_subscription() {
        let old = Mail::default();
        let (a, sender, _) = old.join("workspace".into(), Agent::Claude);
        let (b, recipient, _) = old.join("workspace".into(), Agent::Codex);
        for access in [sender, recipient] {
            old.call(
                access,
                Command::Join {
                    room: "shared".into(),
                    description: None,
                },
            )
            .unwrap();
        }
        for topic in ["room.leave", "agent.offline"] {
            old.call(
                recipient,
                Command::Subscribe {
                    topic: topic.into(),
                    enabled: true,
                },
            )
            .unwrap();
        }
        let mut snapshot = MailboxSnapshot::parse(&old.freeze().await.unwrap()).unwrap();
        // Only b's terminal was still alive when the hosts answered.
        snapshot.runs.remove(&a);
        let new = Mail::default();
        *new.members() = snapshot.runs;
        new.adopted();
        new.adopted();
        let changes = serde_json::to_value(&new.members()[&b].changes).unwrap();
        assert_eq!(changes.as_array().unwrap().len(), 2);
        for topic in ["room.leave", "agent.offline"] {
            assert!(
                changes
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|c| c["event"] == topic && c["agent"] == a.to_string())
            );
        }
    }

    #[tokio::test]
    async fn an_oversize_snapshot_leaves_the_owner_running() {
        let mail = Mail::default();
        let (id, access, _) = mail.join("a".repeat(LIMIT), Agent::Claude);
        assert!(mail.freeze().await.is_err());
        assert!(!mail.frozen());
        assert!(mail.members().contains_key(&id));
        assert!(mail.call(access, Command::Inbox).is_ok());
    }
}
