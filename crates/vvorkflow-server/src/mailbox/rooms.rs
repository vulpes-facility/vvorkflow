//! Membership belongs to a live run. Direct peers exchange only their own runs.
use super::*;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use vvorkflow_protocol::MailRoom;

const MAX_ROOMS: usize = 16;
const MAX_DESCRIPTION: usize = 256;
pub(super) type Rooms = BTreeMap<String, Description>;
pub(super) type Roster = BTreeMap<String, (Description, BTreeSet<Uuid>)>;

// A revision advances on an edit, never on a join or reconnect. Concurrent
// edits with the same revision converge by comparing the text byte for byte.
#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Description {
    revision: u64,
    text: String,
}

pub(super) fn validate(id: &str) -> Result<(), &'static str> {
    if !(3..=32).contains(&id.len())
        || !id
            .split('-')
            .all(|part| !part.is_empty() && part.bytes().all(|c| c.is_ascii_alphanumeric()))
    {
        return Err(
            "Use 3–32 ASCII letters or digits, with optional single hyphens between groups.",
        );
    }
    Ok(())
}

pub(super) fn valid(rooms: &Rooms) -> bool {
    rooms.len() <= MAX_ROOMS
        && rooms
            .iter()
            .all(|(id, value)| validate(id).is_ok() && value.text.len() <= MAX_DESCRIPTION)
}

pub(super) fn check_message(key: &str, body: &str) -> Result<(), &'static str> {
    if key.is_empty()
        || key.len() > 128
        || key.contains('\0')
        || body.trim().is_empty()
        || body.len() > 4096
    {
        return Err("Use a key of 1–128 bytes and a nonblank body of at most 4096 bytes.");
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
pub(super) struct Broadcast {
    room: String,
    digest: [u8; 32],
    // Never resolve a missing address to a new run on retry.
    recipients: Vec<(Uuid, Option<Uuid>)>,
    // One entry of the history for the whole send.
    group: Uuid,
}

impl Mail {
    pub(super) fn room_members(&self, members: &HashMap<Uuid, Member>) -> Roster {
        let mut rooms = BTreeMap::new();
        let mut add = |id: Uuid, joined: &Rooms| {
            for (room, value) in joined {
                let (latest, ids) = rooms
                    .entry(room.clone())
                    .or_insert_with(|| (value.clone(), BTreeSet::new()));
                if value > latest {
                    *latest = value.clone();
                }
                ids.insert(id);
            }
        };
        for member in members.values() {
            add(member.address, &member.rooms);
        }
        self.peers
            .each_membership(|_, address, rooms| add(address, rooms));
        rooms
    }

    // Compare only visible rooms. A fresh subscription or a newly joined
    // room starts at the current roster, without replaying previous arrivals.
    pub(super) fn refresh_rooms(&self, members: &mut HashMap<Uuid, Member>, editor: Option<Uuid>) {
        if !members.values().any(|member| {
            !member.rooms.is_empty()
                || !member.subscriptions.known.is_empty()
                || member.subscriptions.rooms.is_some()
        }) {
            return;
        }
        let current = self.room_members(members);
        let local: HashSet<Uuid> = members.values().map(|m| m.address).collect();
        let mut visible = local.clone();
        self.peers.each_membership(|_, address, _| {
            visible.insert(address);
        });
        for (&id, member) in members {
            // Remember only public IDs observed while this run belonged
            // to the room. No subscription is required for send warnings.
            // A visible run outside the room has left it. A local run never
            // loses its link, so its absence is a leave or an exit.
            let known = &mut member.subscriptions.known;
            known.retain(|name, _| member.rooms.contains_key(name));
            for name in member.rooms.keys() {
                let active = current.get(name).map(|(_, ids)| ids);
                let prior = known.entry(name.clone()).or_default();
                prior.retain(|address, remote| {
                    active.is_some_and(|ids| ids.contains(address))
                        || (*remote && !visible.contains(address))
                });
                for address in active.into_iter().flatten() {
                    if prior.len() >= MAX_SENT {
                        break;
                    }
                    if *address != member.address {
                        prior
                            .entry(*address)
                            .or_insert_with(|| !local.contains(address));
                    }
                }
            }
            let Some(mut seen) = member.subscriptions.rooms.take() else {
                continue;
            };
            seen.retain(|name, _| member.rooms.contains_key(name));
            for name in member.rooms.keys().cloned().collect::<Vec<_>>() {
                let Some((description, ids)) = current.get(&name) else {
                    continue;
                };
                if let Some((previous, before)) = seen.get(&name) {
                    for joined in ids.difference(before) {
                        member.change(Some(&name), "room.join", Some(*joined));
                    }
                    for left in before.difference(ids) {
                        member.change(Some(&name), "room.leave", Some(*left));
                    }
                    if previous.text != description.text && editor != Some(id) {
                        member.change(Some(&name), "room.describe", None);
                    }
                }
                seen.insert(name, (description.clone(), ids.clone()));
            }
            member.subscriptions.rooms = Some(seen);
        }
    }

    pub(super) fn directory(&self, members: &HashMap<Uuid, Member>) -> Vec<MailRoom> {
        self.room_members(members)
            .into_iter()
            .map(|(id, (value, ids))| MailRoom {
                id,
                description: value.text,
                members: ids.into_iter().map(|id| id.to_string()).collect(),
            })
            .collect()
    }

    /// Change the rooms of a member. Each change goes through here, so that
    /// the ledger of the member keeps its current rooms for a restart.
    pub(super) fn update_rooms(
        &self,
        member: &mut Member,
        change: impl FnOnce(&mut Rooms),
    ) -> bool {
        let before = member.rooms.clone();
        change(&mut member.rooms);
        let changed = member.rooms != before;
        if changed {
            self.history.keep_rooms(&member.owner(), &member.rooms);
        }
        changed
    }

    // Carry an edit forward while at least one local participant remains.
    // Never join a run in response to a peer's announcement.
    pub(super) fn merge_descriptions(&self, remote: &Rooms) {
        let mut changed = false;
        let mut members = self.members();
        if self.frozen() {
            return;
        }
        for member in members.values_mut() {
            changed |= self.update_rooms(member, |rooms| {
                for (name, value) in rooms {
                    if let Some(new) = remote.get(name)
                        && new > value
                    {
                        *value = new.clone();
                    }
                }
            });
        }
        self.refresh_subscriptions(&mut members, None);
        if changed {
            self.peers.changed();
        }
    }

    pub(super) fn change_room(
        &self,
        members: &mut HashMap<Uuid, Member>,
        id: Uuid,
        room: String,
        description: Option<String>,
        edit: bool,
    ) -> Result<Value, &'static str> {
        validate(&room)?;
        let mine = &members[&id].rooms;
        if edit && !mine.contains_key(&room) {
            return Err("Join this room before changing its description.");
        }
        if !mine.contains_key(&room) && mine.len() >= MAX_ROOMS {
            return Err("Leave a room first. A run can join up to 16 rooms.");
        }
        let text = description.unwrap_or_default();
        if text.len() > MAX_DESCRIPTION {
            return Err("Use a room description of up to 256 UTF-8 bytes.");
        }
        let joined = !mine.contains_key(&room);
        let existing = self.room_members(members).remove(&room);
        let create = existing.is_none();
        let mut value = existing.map(|(value, _)| value).unwrap_or_default();
        let described = (edit || create) && text != value.text;
        if described {
            value.revision = value
                .revision
                .checked_add(1)
                .ok_or("Room revision exhausted.")?;
            value.text = text;
        }
        let mut changed = false;
        for (&run, member) in members.iter_mut() {
            if id == run || member.rooms.contains_key(&room) {
                changed |= self.update_rooms(member, |rooms| {
                    rooms.insert(room.clone(), value.clone());
                });
            }
        }
        let member = &members[&id];
        let (time_ms, agent) = (self.history.now(), history::Party::local(member));
        if joined {
            let agent = agent.clone();
            self.history.room_event(
                &room,
                history::Record::Join {
                    id: Uuid::new_v4(),
                    time_ms,
                    agent,
                },
            );
        }
        if described {
            let description = value.text.clone();
            self.history.room_event(
                &room,
                history::Record::Describe {
                    id: Uuid::new_v4(),
                    time_ms,
                    agent,
                    description,
                },
            );
        }
        if changed {
            self.refresh_subscriptions(members, edit.then_some(id));
            self.peers.changed();
            self.activity.changed();
        }
        Ok(json!({"room":room,"description":value.text}))
    }

    pub(super) fn broadcast(
        &self,
        members: &mut HashMap<Uuid, Member>,
        id: Uuid,
        room: String,
        key: String,
        body: String,
    ) -> Result<Answer, &'static str> {
        validate(&room)?;
        check_message(&key, &body)?;
        let sender = &members[&id];
        if !sender.rooms.contains_key(&room) {
            return Err("Join this room before broadcasting.");
        }
        let digest = Sha256::digest(body.as_bytes()).into();
        let (group, recipients) = if let Some(batch) = sender.broadcasts.get(&key) {
            if batch.room != room || batch.digest != digest {
                return Err("This key already names a different broadcast.");
            }
            (batch.group, batch.recipients.clone())
        } else {
            if sender.sent.contains_key(&key) {
                return Err("This key already names a direct message.");
            }
            let (_, mut ids) = self.room_members(members).remove(&room).unwrap();
            ids.remove(&sender.address);
            let absent = sender
                .subscriptions
                .known
                .get(&room)
                .into_iter()
                .flat_map(|previous| previous.keys().filter(|address| !ids.contains(address)))
                .copied()
                .collect::<Vec<_>>();
            if ids.is_empty() && absent.is_empty() {
                return Err("No other members in this room.");
            }
            if sender.sent.len() + ids.len() > MAX_SENT
                || sender
                    .broadcasts
                    .values()
                    .map(|batch| batch.recipients.len())
                    .sum::<usize>()
                    + ids.len()
                    + absent.len()
                    > MAX_SENT
            {
                return Err("This run has reached its message limit.");
            }
            let mut recipients = ids
                .into_iter()
                .map(|address| {
                    self.destination(members, address)
                        .map(|run| (address, Some(run)))
                })
                .collect::<Result<Vec<_>, _>>()?;
            recipients.extend(absent.into_iter().map(|address| (address, None)));
            // The sender sends nothing to an absent member, and the history
            // keeps that failed delivery once in the entry of the send.
            let (group, sender) = (Uuid::new_v4(), &members[&id]);
            for (address, _) in recipients.iter().filter(|(_, run)| run.is_none()) {
                let entry = history::Entry {
                    id: group,
                    time_ms: self.history.now(),
                    from: history::Party::local(sender),
                    sender_run: Some(id),
                    to: Vec::new(),
                    room: Some(room.clone()),
                    broadcast: true,
                    reply_to: None,
                    body: body.clone(),
                };
                let absent = history::Recipient::new(
                    history::Party::absent(*address),
                    history::Delivery::Absent,
                    None,
                );
                self.history
                    .record(&entry, &absent, Some(&sender.owner()), None);
            }
            members.get_mut(&id).unwrap().broadcasts.insert(
                key.clone(),
                Broadcast {
                    room: room.clone(),
                    digest,
                    recipients: recipients.clone(),
                    group,
                },
            );
            (group, recipients)
        };
        // Reserve a separate, unreachable key per recipient. Reuse the direct
        // delivery path, including duplicate receipts and the lost-link retry.
        let deliveries = recipients
            .into_iter()
            .map(|(address, to)| {
                let Some(to)=to else {
                    return (address,Err("Not delivered. This member is absent from the room. Check the roster before sending again."));
                };
                let child = format!("\0{to}{key}");
                (
                    address,
                    self.send(
                        members,
                        id,
                        Target::Agent(to),
                        child,
                        body.clone(),
                        Some((&room, group)),
                    ),
                )
            })
            .collect();
        Ok(Answer::Broadcast(deliveries))
    }
}
