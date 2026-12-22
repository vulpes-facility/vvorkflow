use super::*;
use std::sync::atomic::{AtomicU64, Ordering};

const START: u64 = 1_800_000_000_000;
const WORKSPACE: &str = "/work/code";

fn clock() -> (Arc<AtomicU64>, Clock) {
    let now = Arc::new(AtomicU64::new(START));
    let read = Arc::clone(&now);
    (now, Arc::new(move || read.load(Ordering::SeqCst)))
}

fn party(id: Uuid) -> Party {
    Party {
        id,
        agent: Some(Agent::Codex),
        workspace: "code".into(),
        machine: None,
    }
}

fn owner(address: Uuid) -> Owner {
    Owner {
        address,
        agent: Agent::Codex,
        workspace: WORKSPACE.into(),
    }
}

fn entry(from: Uuid, time_ms: u64, room: Option<&str>, body: &str) -> Entry {
    Entry {
        id: Uuid::new_v4(),
        time_ms,
        from: party(from),
        sender_run: Some(Uuid::new_v4()),
        to: Vec::new(),
        room: room.map(Into::into),
        broadcast: false,
        reply_to: None,
        body: body.into(),
    }
}

fn shards(folder: &std::path::Path) -> Vec<String> {
    std::fs::read_dir(folder)
        .unwrap()
        .map(|file| file.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with("agent-") || name.starts_with("room-"))
        .collect()
}

#[test]
fn shards_are_encrypted_and_a_new_engine_reads_them() {
    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("history");
    let (_, clock) = clock();
    let history = History::at(folder.clone(), clock.clone());
    let (sender, recipient) = (Uuid::new_v4(), Uuid::new_v4());
    let message = entry(sender, START, Some("plan-room"), "secret plan");
    let accepted = Recipient::new(party(recipient), Delivery::Accepted, None);
    history.record(
        &message,
        &accepted,
        Some(&owner(sender)),
        Some(&owner(recipient)),
    );
    history.flush();
    assert_eq!(shards(&folder).len(), 3);
    for name in shards(&folder) {
        let data = std::fs::read(folder.join(&name)).unwrap();
        let text = String::from_utf8_lossy(&data);
        for secret in [
            "secret plan",
            "plan-room",
            &sender.to_string(),
            &recipient.to_string(),
        ] {
            assert!(!name.contains(secret) && !text.contains(secret), "{name}");
        }
    }
    // A new engine with the same key reads it.
    drop(history);
    let next = History::at(folder.clone(), clock);
    assert_eq!(next.ledger(sender).entries[0].to, [accepted]);
    let restored = next.restore(recipient, Agent::Codex, WORKSPACE).unwrap();
    assert_eq!(restored.letters[0].body, "secret plan");
    assert!(next.restore(recipient, Agent::Claude, WORKSPACE).is_none());
    assert!(
        next.restore(recipient, Agent::Codex, "/work/other")
            .is_none()
    );
    // A shard under the name of another shard cannot be read.
    let replaced = next.wait(move |archive| {
        let store = archive.store().unwrap();
        let (theirs, mine) = (
            store.path(Kind::Agent, &sender.to_string()),
            store.path(Kind::Agent, &recipient.to_string()),
        );
        std::fs::copy(theirs, mine).unwrap();
        store.get::<Ledger>(Kind::Agent, &recipient.to_string(), START)
    });
    assert!(replaced.is_err());
}

#[test]
fn a_day_expires_at_the_next_read_or_write_without_a_timer() {
    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("history");
    let (now, clock) = clock();
    let history = History::at(folder.clone(), clock.clone());
    let (sender, recipient) = (Uuid::new_v4(), Uuid::new_v4());
    let letter = entry(sender, START, Some("team-room"), "old");
    let accepted = Recipient::new(party(recipient), Delivery::Accepted, None);
    history.record(&letter, &accepted, None, Some(&owner(recipient)));
    history.room_event(
        "team-room",
        Record::Join {
            id: Uuid::new_v4(),
            time_ms: START,
            agent: party(sender),
        },
    );
    now.store(START + DAY_MS, Ordering::SeqCst);
    assert_eq!(history.ledger(recipient).entries.len(), 1);
    assert_eq!(history.room_log("team-room").records.len(), 2);
    now.store(START + DAY_MS + 1, Ordering::SeqCst);
    assert!(history.ledger(recipient).entries.is_empty());
    assert!(history.room_log("team-room").records.is_empty());
    // The expired letter was not acknowledged, so the next run hears of it once.
    let restored = history.restore(recipient, Agent::Codex, WORKSPACE).unwrap();
    assert!(restored.lost && restored.letters.is_empty());
    assert!(
        history
            .restore(recipient, Agent::Codex, WORKSPACE)
            .is_none()
    );
    // The room log is still on disk until an engine starts with the history.
    drop(history);
    assert_eq!(shards(&folder).len(), 1);
    let next = History::at(folder.clone(), clock);
    assert!(next.room_log("team-room").records.is_empty());
    assert!(shards(&folder).is_empty());
}

#[test]
fn a_ledger_drops_the_oldest_messages_first_and_unacknowledged_letters_last() {
    let me = Uuid::new_v4();
    let other = Uuid::new_v4();
    let received = |time_ms| {
        let mut letter = entry(other, time_ms, None, "waiting");
        letter.to = vec![Recipient::new(party(me), Delivery::Accepted, None)];
        letter
    };
    let sent = |time_ms, body: &str| {
        let mut message = entry(me, time_ms, None, body);
        message.to = vec![Recipient::new(party(other), Delivery::Accepted, None)];
        message
    };
    let mut ledger = Ledger {
        address: me,
        ..Ledger::default()
    };
    ledger.entries.push_back(received(START));
    ledger
        .entries
        .extend((1..=AGENT_MESSAGES as u64).map(|i| sent(START + i, "done")));
    ledger.prune(START + 1000);
    assert_eq!(ledger.entries.len(), AGENT_MESSAGES);
    assert_eq!(ledger.entries[0].body, "waiting");
    assert_eq!(ledger.entries[1].time_ms, START + 2);
    assert!(!ledger.lost);
    // Only unacknowledged letters: the oldest goes, and the loss is kept.
    ledger.entries = (0..=AGENT_MESSAGES as u64)
        .map(|i| received(START + i))
        .collect();
    ledger.prune(START + 1000);
    assert_eq!(ledger.entries.len(), AGENT_MESSAGES);
    assert_eq!(ledger.entries[0].time_ms, START + 1);
    assert!(ledger.lost);
    // The size has a limit too.
    let mut ledger = Ledger {
        address: me,
        ..Ledger::default()
    };
    let body = "x".repeat(4096);
    ledger
        .entries
        .extend((0..400).map(|i| sent(START + i, &body)));
    ledger.prune(START + 1000);
    let size: usize = ledger.entries.iter().map(Entry::size).sum();
    assert!(size <= AGENT_BYTES && size > AGENT_BYTES - 5000, "{size}");
    assert_eq!(ledger.entries.back().unwrap().time_ms, START + 399);
}

#[test]
fn a_room_log_and_the_number_of_rooms_have_limits() {
    let mut log = RoomLog::default();
    let agent = party(Uuid::new_v4());
    log.records
        .extend((0..=ROOM_RECORDS as u64).map(|i| Record::Leave {
            id: Uuid::new_v4(),
            time_ms: START + i,
            agent: agent.clone(),
        }));
    log.prune(START + 1000);
    assert_eq!(log.records.len(), ROOM_RECORDS);
    assert_eq!(log.records[0].time_ms(), START + 1);

    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("history");
    let (_, clock) = clock();
    let history = History::at(folder.clone(), clock);
    for number in 0..=ROOMS {
        let join = Record::Join {
            id: Uuid::new_v4(),
            time_ms: START,
            agent: agent.clone(),
        };
        history.room_event(&format!("room-{number}"), join);
    }
    history.flush();
    assert_eq!(shards(&folder).len(), ROOMS);
    assert_eq!(history.room_log(&format!("room-{ROOMS}")).records.len(), 1);
}

#[test]
fn engines_of_one_profile_change_the_history_in_turn() {
    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("history");
    let (_, clock) = clock();
    let sender = Uuid::new_v4();
    std::thread::scope(|scope| {
        for _ in 0..2 {
            let history = History::at(folder.clone(), clock.clone());
            scope.spawn(move || {
                for _ in 0..25 {
                    let message = entry(sender, START, None, "turn");
                    let pending = Recipient::new(party(Uuid::new_v4()), Delivery::Pending, None);
                    history.record(&message, &pending, Some(&owner(sender)), None);
                }
            });
        }
    });
    let history = History::at(folder, clock);
    assert_eq!(history.ledger(sender).entries.len(), 50);
}

#[test]
fn an_acknowledgment_needs_the_delivery_and_reaches_the_room() {
    let root = tempfile::tempdir().unwrap();
    let (now, clock) = clock();
    let history = History::at(root.path().join("history"), clock);
    let (sender, recipient, stranger) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let message = entry(sender, START, Some("team-room"), "review");
    let accepted = Recipient::new(party(recipient), Delivery::Accepted, None);
    history.record(&message, &accepted, Some(&owner(sender)), None);
    now.store(START + 5, Ordering::SeqCst);
    // A peer names a recipient that did not get the message.
    history.acknowledge(message.id, stranger, &[sender], None);
    let Record::Message(logged) = &history.room_log("team-room").records[0] else {
        panic!()
    };
    assert_eq!(logged.to[0].acked_ms, None);
    history.acknowledge(message.id, recipient, &[sender], None);
    assert_eq!(
        history.ledger(sender).entries[0].to[0].acked_ms,
        Some(START + 5)
    );
    let Record::Message(logged) = &history.room_log("team-room").records[0] else {
        panic!()
    };
    assert_eq!(logged.to[0].acked_ms, Some(START + 5));
}

#[test]
fn a_room_send_is_one_entry_with_a_delivery_for_each_member() {
    let root = tempfile::tempdir().unwrap();
    let (_, clock) = clock();
    let mail = Mail::at(root.path().join("history"), clock);
    let (sender, from, _) = mail.join("one".into(), Agent::Claude);
    let (first, reader, _) = mail.join("two".into(), Agent::Codex);
    let (second, other, _) = mail.join("three".into(), Agent::Agy);
    for access in [from, reader, other] {
        let join = Command::Join {
            room: "team-room".into(),
            description: None,
        };
        mail.call(access, join).unwrap();
    }
    let broadcast = Command::Broadcast {
        room: "team-room".into(),
        key: "plan".into(),
        body: "ship it".into(),
    };
    let Ok(Answer::Broadcast(results)) = mail.call(from, broadcast) else {
        panic!()
    };
    assert_eq!(results.len(), 2);
    let message = |history: &History| {
        let mut log = history.room_log("team-room");
        let mut messages = log
            .messages()
            .map(|entry| entry.clone())
            .collect::<Vec<_>>();
        assert_eq!(messages.len(), 1);
        messages.remove(0)
    };
    let sent = message(&mail.history);
    assert_eq!(sent.to.len(), 2);
    assert!(
        sent.to
            .iter()
            .all(|r| r.message.is_some() && r.message != Some(sent.id))
    );
    assert_eq!(mail.history.ledger(sender).entries.len(), 1);
    assert_eq!(mail.history.ledger(sender).entries[0].to.len(), 2);
    // The first member acknowledges its own letter, and only its delivery changes.
    let Answer::Once(inbox) = mail.call(reader, Command::Inbox).unwrap() else {
        panic!()
    };
    let id = inbox[0]["id"].as_str().unwrap().to_owned();
    mail.call(reader, Command::Ack(id.clone())).unwrap();
    let acked = |entry: &Entry, member| {
        let recipient = entry.to.iter().find(|r| r.party.id == member).unwrap();
        recipient.acked_ms.is_some()
    };
    let logged = message(&mail.history);
    assert!(acked(&logged, first) && !acked(&logged, second));
    let ledger = mail.history.ledger(sender);
    assert!(acked(&ledger.entries[0], first) && !acked(&ledger.entries[0], second));
    let received = mail.history.ledger(first);
    assert_eq!(received.entries[0].id.to_string(), id);
    assert!(acked(&received.entries[0], first));
}

#[cfg(unix)]
#[test]
fn the_history_key_is_never_read_when_exposed_or_linked() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let endpoint = crate::Endpoint::in_folder(root.path().join("private"));
    endpoint.prepare().unwrap();
    let folder = root.path().join("history");
    let first = store::secret(&endpoint, &folder).unwrap();
    assert_eq!(store::secret(&endpoint, &folder).unwrap(), first);
    let key = folder.join("history.key");
    std::fs::set_permissions(&key, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(store::secret(&endpoint, &folder).is_err());
    std::fs::set_permissions(&key, std::fs::Permissions::from_mode(0o600)).unwrap();
    let target = root.path().join("elsewhere.key");
    std::fs::rename(&key, &target).unwrap();
    std::os::unix::fs::symlink(&target, &key).unwrap();
    assert!(store::secret(&endpoint, &folder).is_err());
}

// A read that meets a full queue, as when the disk does not answer, waits
// after the queued changes instead of failing, and sees them.
#[test]
fn a_read_that_meets_a_full_queue_waits_after_the_queued_changes() {
    let root = tempfile::tempdir().unwrap();
    let (_, clock) = clock();
    let history = History::at(root.path().join("history"), clock);
    let address = Uuid::new_v4();
    let release = history.hold();
    history.change(Vec::new(), move |archive| {
        archive.agent(address, |ledger| ledger.lost = true);
    });
    history.fill(QUEUE - 1);
    let read = history.read(move |archive| archive.ledger(address));
    drop(release);
    let ledger = read.blocking_recv().expect("the read waits for a place");
    assert!(ledger.lost);
}

// A gap at the end of the queue reaches its shard when the history stops.
#[test]
fn a_gap_at_the_end_of_the_queue_is_kept_when_the_history_stops() {
    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("history");
    let (_, clock) = clock();
    let history = History::at(folder.clone(), clock.clone());
    let address = Uuid::new_v4();
    let jam = history.jam();
    history.acknowledge(Uuid::new_v4(), address, &[address], None);
    drop(jam);
    drop(history);
    let history = History::at(folder, clock);
    let unsaved = history.ledger(address).unsaved.map(|unsaved| unsaved.count);
    assert_eq!(unsaved, Some(1));
}
