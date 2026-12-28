use super::*;
use std::sync::atomic::{AtomicU64, Ordering};
use vvorkflow_protocol::ErrorCode;

const START: u64 = 1_800_000_000_000;

// An engine with a history whose clock moves one millisecond at each read.
fn engine(root: &tempfile::TempDir) -> Mail {
    let now = Arc::new(AtomicU64::new(START));
    let clock: Clock = Arc::new(move || now.fetch_add(1, Ordering::SeqCst));
    Mail::at(root.path().join("history"), clock)
}

fn data(mail: &Mail, access: (Agent, Uuid, Uuid), command: Command) -> Value {
    match mail.call(access, command).unwrap() {
        Answer::Once(value) | Answer::Drained(_, value) => value,
        Answer::Broadcast(results) => json!(results.len()),
        _ => panic!("missing answer"),
    }
}

// The answer of a request of the owner, which the thread of the history
// gives.
fn answer<T>(request: impl std::future::Future<Output = T>) -> T {
    let runtime = tokio::runtime::Builder::new_current_thread().build();
    runtime.unwrap().block_on(request)
}

fn dm(to: Uuid, body: &str) -> Command {
    Command::Send {
        target: Target::Agent(to.to_string()),
        key: body.into(),
        body: body.into(),
    }
}

fn join(room: &str) -> Command {
    Command::Join {
        room: room.into(),
        description: None,
    }
}

fn read(mail: &Mail, target: Option<MailHistoryTarget>, cursor: Option<String>) -> MailHistory {
    let read = ReadMailHistory {
        target,
        cursor,
        limit: Some(2),
    };
    answer(mail.read_history(&read)).unwrap()
}

fn agent(id: impl ToString) -> MailHistoryTarget {
    MailHistoryTarget {
        kind: MailHistoryKind::Agent,
        id: id.to_string(),
    }
}

fn room(id: impl ToString) -> MailHistoryTarget {
    MailHistoryTarget {
        kind: MailHistoryKind::Room,
        id: id.to_string(),
    }
}

fn kinds(history: &MailHistory) -> Vec<MailRecordKind> {
    history.records.iter().map(|record| record.kind).collect()
}

#[test]
fn the_audit_lists_each_ledger_and_room_and_pages_their_records() {
    let root = tempfile::tempdir().unwrap();
    let mail = engine(&root);
    let (first, a, _) = mail.join("/work/one".into(), Agent::Claude);
    let (second, b, _) = mail.join("/work/two".into(), Agent::Codex);
    data(&mail, a, join("ship"));
    data(&mail, b, join("ship"));
    let describe = Command::Describe {
        room: "ship".into(),
        description: "release".into(),
    };
    data(&mail, b, describe);
    let check = data(&mail, a, dm(second, "check"))["id"].clone();
    data(&mail, b, Command::Ack(check.as_str().unwrap().into()));
    let cast = Command::Broadcast {
        room: "ship".into(),
        key: "cast".into(),
        body: "ship it".into(),
    };
    data(&mail, a, cast);
    data(&mail, b, Command::Leave("ship".into()));
    // The index names each ledger and room log, newest first, without bodies.
    let index = read(&mail, None, None);
    let agents: Vec<_> = index.agents.iter().map(|agent| agent.id.clone()).collect();
    assert_eq!(agents, [second.to_string(), first.to_string()]);
    assert_eq!(
        (index.agents[0].agent, index.agents[0].messages),
        (Some(Agent::Codex), 2)
    );
    assert_eq!(index.agents[0].workspace, "two");
    assert_eq!(index.rooms.len(), 1);
    assert_eq!(
        (index.rooms[0].id.as_str(), index.rooms[0].records),
        ("ship", 5)
    );
    let text = serde_json::to_string(&index).unwrap();
    assert!(!text.contains("ship it") && !text.contains("check") && !text.contains("release"));
    assert!(index.records.is_empty() && index.next_cursor.is_none());
    // A ledger page has the messages of the agent with each delivery.
    let page = read(&mail, Some(agent(second.to_string())), None);
    assert_eq!(page.records[0].body.as_deref(), Some("ship it"));
    assert_eq!(page.records[0].room.as_deref(), Some("ship"));
    let direct = &page.records[1];
    assert_eq!(
        (direct.id.clone(), direct.from.id.clone()),
        (check.as_str().unwrap().to_owned(), first.to_string())
    );
    assert_eq!(direct.to[0].party.id, second.to_string());
    assert_eq!(direct.to[0].delivery, MailDeliveryState::Accepted);
    assert!(direct.to[0].acked_ms.is_some());
    assert!(page.next_cursor.is_none());
    // A room page has the messages and the changes of the room.
    let room = Some(room("ship"));
    let newest = read(&mail, room.clone(), None);
    assert_eq!(
        kinds(&newest),
        [MailRecordKind::Leave, MailRecordKind::Message]
    );
    assert_eq!(newest.records[0].from.id, second.to_string());
    let sent = &newest.records[1];
    assert!(sent.broadcast && sent.to.len() == 1 && sent.to[0].message.is_some());
    let older = read(&mail, room.clone(), newest.next_cursor.clone());
    assert_eq!(
        kinds(&older),
        [MailRecordKind::Describe, MailRecordKind::Join]
    );
    assert_eq!(older.records[0].description.as_deref(), Some("release"));
    assert!(older.records[0].body.is_none());
    let oldest = read(&mail, room, older.next_cursor.clone());
    assert_eq!(kinds(&oldest), [MailRecordKind::Join]);
    assert_eq!(oldest.records[0].from.id, first.to_string());
    assert!(oldest.next_cursor.is_none());
}

#[test]
fn the_audit_refuses_a_bad_request_and_a_missing_history() {
    let root = tempfile::tempdir().unwrap();
    let mail = engine(&root);
    let refused = |read: ReadMailHistory| answer(mail.read_history(&read)).unwrap_err().code;
    let room = |id: &str| Some(room(id));
    for limit in [0, LARGEST_PAGE + 1] {
        let read = ReadMailHistory {
            limit: Some(limit),
            ..ReadMailHistory::default()
        };
        assert_eq!(refused(read), ErrorCode::InvalidArgument);
    }
    for (target, cursor) in [
        (Some(agent("a1b2")), None),
        (room("-bad"), None),
        (None, Some(Uuid::new_v4().to_string())),
        (room("ship"), Some(Uuid::new_v4().to_string())),
        (room("ship"), Some("bad".into())),
    ] {
        let read = ReadMailHistory {
            target,
            cursor,
            limit: None,
        };
        assert_eq!(refused(read), ErrorCode::InvalidArgument);
    }
    let bare = Mail::default();
    let read = ReadMailHistory::default();
    assert_eq!(
        answer(bare.read_history(&read)).unwrap_err().code,
        ErrorCode::FailedPrecondition
    );
    assert_eq!(
        answer(bare.clear_history(None)).unwrap_err().code,
        ErrorCode::FailedPrecondition
    );
}

#[test]
fn a_clear_keeps_unacknowledged_mail_and_the_live_state_of_a_ledger() {
    let root = tempfile::tempdir().unwrap();
    let mail = engine(&root);
    let (first, a, _) = mail.join("one".into(), Agent::Claude);
    let (second, b, _) = mail.join("two".into(), Agent::Codex);
    data(&mail, a, join("ship"));
    data(&mail, b, join("ship"));
    let one = data(&mail, a, dm(second, "one"))["id"].clone();
    data(&mail, b, Command::Ack(one.as_str().unwrap().into()));
    data(&mail, a, dm(second, "two"));
    let cast = Command::Broadcast {
        room: "ship".into(),
        key: "cast".into(),
        body: "all".into(),
    };
    data(&mail, a, cast);
    let bodies = |history: &MailHistory| -> Vec<String> {
        let records = history.records.iter();
        records
            .map(|r| r.body.clone().unwrap_or_default())
            .collect()
    };
    let page = |target| {
        let read = ReadMailHistory {
            target: Some(target),
            cursor: None,
            limit: None,
        };
        answer(mail.read_history(&read)).unwrap()
    };
    mail.history.flush();
    let mut changes = mail.updates();
    changes.borrow_and_update();
    answer(mail.clear_history(Some(&room("ship")))).unwrap();
    assert!(changes.has_changed().unwrap());
    assert_eq!(bodies(&page(room("ship"))), ["all"]);
    answer(mail.clear_history(Some(&agent(second.to_string())))).unwrap();
    assert_eq!(bodies(&page(agent(second.to_string()))), ["all", "two"]);
    assert_eq!(
        bodies(&page(agent(first.to_string()))),
        ["all", "two", "one"]
    );
    answer(mail.clear_history(None)).unwrap();
    assert_eq!(bodies(&page(agent(first.to_string()))), ["all", "two"]);
    // The inbox and the rooms of the recipient still come back after a restart.
    let restored = mail.history.restore(second, Agent::Codex, "two").unwrap();
    let letters: Vec<_> = restored.letters.iter().map(|l| l.body.as_str()).collect();
    assert_eq!(letters, ["two", "all"]);
    assert!(restored.rooms.contains_key("ship"));
}

#[test]
fn a_read_that_expires_nothing_does_not_change_the_audit() {
    let root = tempfile::tempdir().unwrap();
    let mail = engine(&root);
    let mut changes = mail.updates();
    changes.borrow_and_update();
    read(&mail, None, None);
    assert!(!changes.has_changed().unwrap());
    // The next engine on the same root reads a fresh room for the first time.
    let (_, a, _) = mail.join("one".into(), Agent::Claude);
    data(&mail, a, join("ship"));
    drop(mail);
    let mail = engine(&root);
    let mut changes = mail.updates();
    changes.borrow_and_update();
    read(&mail, None, None);
    read(&mail, Some(room("ship")), None);
    assert!(!changes.has_changed().unwrap());
    answer(mail.clear_history(None)).unwrap();
    assert!(changes.has_changed().unwrap());
}

#[test]
fn an_acknowledgment_changes_the_audit() {
    let root = tempfile::tempdir().unwrap();
    let mail = engine(&root);
    let (_, a, _) = mail.join("one".into(), Agent::Claude);
    let (second, b, _) = mail.join("two".into(), Agent::Codex);
    let id = data(&mail, a, dm(second, "check"))["id"].clone();
    mail.history.flush();
    let mut changes = mail.updates();
    changes.borrow_and_update();
    data(&mail, b, Command::Ack(id.as_str().unwrap().into()));
    mail.history.flush();
    assert!(changes.has_changed().unwrap());
}

#[test]
fn a_full_inbox_is_a_failed_delivery_in_the_history() {
    let root = tempfile::tempdir().unwrap();
    let mail = engine(&root);
    let (first, a, _) = mail.join("one".into(), Agent::Claude);
    let (second, _, _) = mail.join("two".into(), Agent::Codex);
    for n in 0..MAX_PENDING {
        data(&mail, a, dm(second, &n.to_string()));
    }
    // The failure reaches an open audit too.
    mail.history.flush();
    let mut changes = mail.updates();
    changes.borrow_and_update();
    assert!(mail.call(a, dm(second, "full")).is_err());
    mail.history.flush();
    assert!(changes.has_changed().unwrap());
    let sent = mail.history.ledger(first);
    let last = sent.entries.back().unwrap();
    assert_eq!(
        (last.body.as_str(), last.to[0].delivery),
        ("full", Delivery::Full)
    );
    let received = mail.history.ledger(second);
    assert_eq!(received.entries.len(), MAX_PENDING);
    assert!(received.entries.iter().all(|entry| entry.body != "full"));
}

// A member that left the roster without a leave, such as the run of a lost
// peer, is a failed delivery of the room send, and the audit shows it.
#[test]
fn an_absent_member_is_a_failed_delivery_that_changes_the_audit() {
    let root = tempfile::tempdir().unwrap();
    let mail = engine(&root);
    let (first, a, _) = mail.join("one".into(), Agent::Claude);
    data(&mail, a, join("ship"));
    let lost = Uuid::new_v4();
    let mut members = mail.members();
    let known = &mut members.get_mut(&first).unwrap().subscriptions.known;
    known.entry("ship".into()).or_default().insert(lost, true);
    drop(members);
    mail.history.flush();
    let mut changes = mail.updates();
    changes.borrow_and_update();
    let cast = Command::Broadcast {
        room: "ship".into(),
        key: "cast".into(),
        body: "news".into(),
    };
    data(&mail, a, cast);
    mail.history.flush();
    assert!(changes.has_changed().unwrap());
    let sent = mail.history.ledger(first);
    let entry = sent.entries.back().unwrap();
    assert_eq!(entry.to[0].party.id, lost);
    assert_eq!(entry.to[0].delivery, Delivery::Absent);
}

// An engine with a sender, a recipient, and a letter that the recipient keeps.
fn letter_kept(root: &tempfile::TempDir) -> (Mail, (Agent, Uuid, Uuid), Uuid) {
    let mail = engine(root);
    let (_, a, _) = mail.join("one".into(), Agent::Claude);
    let (second, _, _) = mail.join("two".into(), Agent::Codex);
    data(&mail, a, dm(second, "kept"));
    (mail, a, second)
}

// The gap count and the loss of a ledger in the index of the audit.
fn gap(index: &MailHistory, address: Uuid) -> (u32, bool) {
    let ledger = index.agents.iter().find(|l| l.id == address.to_string());
    let ledger = ledger.expect("the ledger of the recipient");
    (ledger.unsaved, ledger.lost)
}

// The gap of a change that the full queue drops, and the loss that it keeps
// for an unacknowledged letter, after `earlier`: a job that the queue took
// before the change. The recipient lost a letter before. The thread of the
// history is held behind `earlier` and the rest of its queue, and then
// reaches the end of the queue.
fn gap_after(earlier: impl FnOnce(&Mail, Uuid)) -> (u32, bool) {
    let root = tempfile::tempdir().unwrap();
    let (mail, a, second) = letter_kept(&root);
    mail.history.change(Vec::new(), move |archive| {
        archive.agent(second, |ledger| ledger.lost = true);
    });
    let release = mail.history.hold();
    earlier(&mail, second);
    let end = mail.history.fill(QUEUE - 1);
    data(&mail, a, dm(second, "lost"));
    drop(release);
    end.recv().expect("the thread reaches the end of the queue");
    gap(&read(&mail, None, None), second)
}

// A gap takes its place after the jobs that the queue took before it: a clear
// that was queued earlier does not clear it.
#[test]
fn a_gap_comes_after_an_earlier_clear() {
    let gap = gap_after(|mail, _| {
        drop(mail.history.read(|archive| archive.clear(None)));
    });
    assert_eq!(gap, (1, true));
}

// A restore that was queued earlier and cleared a reported loss does not clear
// the loss of a later gap, so that the next registration hears of it.
#[test]
fn a_gap_comes_after_an_earlier_restore() {
    let gap = gap_after(|mail, address| {
        let owner = Owner {
            address,
            agent: Agent::Codex,
            workspace: "two".into(),
        };
        mail.history.restored(&owner, true);
    });
    assert_eq!(gap, (1, true));
}

// A clear that waits for a place in the full queue does not clear a gap that
// comes after it.
#[test]
fn a_gap_comes_after_a_waiting_clear() {
    let root = tempfile::tempdir().unwrap();
    let (mail, a, second) = letter_kept(&root);
    let release = mail.history.jam();
    let cleared = mail.history.read(|archive| archive.clear(None));
    data(&mail, a, dm(second, "lost"));
    drop(release);
    answer(cleared).unwrap().unwrap();
    assert_eq!(gap(&read(&mail, None, None), second), (1, true));
}

// A read that waits for a place in the full queue sees each gap before it and
// none after it.
#[test]
fn a_waiting_read_sees_only_the_gaps_before_it() {
    let root = tempfile::tempdir().unwrap();
    let (mail, a, second) = letter_kept(&root);
    let release = mail.history.jam();
    data(&mail, a, dm(second, "first"));
    let audit = mail
        .history
        .read(|archive| archive.audit(&Default::default()));
    data(&mail, a, dm(second, "second"));
    drop(release);
    let early = answer(audit).unwrap().unwrap();
    assert_eq!(gap(&early, second).0, 1);
    assert_eq!(gap(&read(&mail, None, None), second).0, 2);
}
