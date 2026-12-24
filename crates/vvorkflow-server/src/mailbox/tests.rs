use super::*;

type Access = (Agent, Uuid, Uuid);

impl Mail {
    pub(super) fn join(
        &self,
        workspace: String,
        agent: Agent,
    ) -> (Uuid, Access, watch::Receiver<Signal>) {
        let (key, native) = (Uuid::new_v4(), Uuid::new_v4());
        let (id, rx, _) = self
            .register(workspace, agent, (key, native), None, None, None)
            .unwrap();
        (id, (agent, key, native), rx.unwrap())
    }

    pub(super) fn call(
        &self,
        (agent, key, native): Access,
        command: Command,
    ) -> Result<Answer, &'static str> {
        self.plugin(agent, key, native, Some(command), None)
    }
}

fn send(id: Uuid, key: &str) -> Command {
    Command::Send {
        target: Target::Agent(id.to_string()),
        key: key.into(),
        body: "private body".into(),
    }
}

fn data(mail: &Mail, access: Access, command: Command) -> Value {
    result(mail, access, command).unwrap()
}

/// The result of a command, also of a page that the thread of the history
/// reads.
fn result(mail: &Mail, access: Access, command: Command) -> Result<Value, &'static str> {
    match mail.call(access, command)? {
        Answer::Once(value) => Ok(value),
        Answer::Later(page) => page.blocking_recv().unwrap(),
        _ => panic!("missing answer"),
    }
}

#[test]
fn discovery_is_global_but_a_new_run_gets_no_previous_membership() {
    let mail = Mail::default();
    let (first, a, _) = mail.join("one".into(), Agent::Claude);
    let (second, b, _) = mail.join("one".into(), Agent::Claude);
    let (third, c, _) = mail.join("two".into(), Agent::Agy);
    assert_ne!(first, second);
    let peers = data(&mail, a, Command::List);
    assert_eq!(peers["peers"].as_array().unwrap().len(), 2);
    assert!(
        peers["peers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["id"] == json!(third) && p["workspace"] == "two")
    );
    data(&mail, a, send(second, "no room"));
    data(&mail, b, join_room("old"));
    assert!(mail.call((a.0, first, a.2), Command::List).is_err());
    assert!(mail.call(a, send(first, "self")).is_err());
    data(&mail, a, send(third, "other"));
    assert_eq!(data(&mail, c, Command::Inbox)[0]["from"], json!(first));
    mail.members().remove(&second);
    let (new, access, _) = mail.join("one".into(), Agent::Claude);
    assert_ne!(new, second);
    assert_eq!(
        data(&mail, access, Command::Rooms(None))["joined"],
        json!([])
    );
    data(&mail, a, send(new, "new"));
    assert!(mail.call(b, Command::List).is_err());
    assert!(mail.call(a, send(second, "gone")).is_err());
}

#[test]
fn retries_are_per_sender_and_keep_the_receipt_after_ack() {
    let mail = Mail::default();
    let (first, a, _) = mail.join("w".into(), Agent::Claude);
    let (second, b, _) = mail.join("w".into(), Agent::Agy);
    let receipt = data(&mail, a, send(second, "k"));
    let id: Uuid = serde_json::from_value(receipt["id"].clone()).unwrap();
    assert_eq!(
        data(&mail, b, Command::Inbox),
        json!([{"id":id,"from":first,"body":"private body"}])
    );
    let reply = || Command::Send {
        target: Target::Reply(id.to_string()),
        key: "k".into(),
        body: "answer".into(),
    };
    let answer = data(&mail, b, reply());
    assert_eq!(data(&mail, a, Command::Inbox)[0]["reply_to"], json!(id));
    assert_eq!(data(&mail, b, Command::Ack(id.to_string()))["remaining"], 0);
    assert_eq!(data(&mail, b, reply())["id"], answer["id"]);
    assert_eq!(
        data(&mail, a, send(second, "k")),
        json!({"id":id,"duplicate":true})
    );
    assert_eq!(data(&mail, b, Command::Inbox), json!([]));
    let conflict = Command::Send {
        target: Target::Agent(second.to_string()),
        key: "k".into(),
        body: "other".into(),
    };
    assert!(mail.call(a, conflict).is_err());
}

#[test]
fn codex_registration_requires_its_private_key_and_thread() {
    let mail = Mail::default();
    let (_, a, _) = mail.join("w".into(), Agent::Claude);
    let (second, b, rx) = mail.join("w".into(), Agent::Codex);
    data(&mail, a, send(second, "before"));
    assert_eq!(rx.borrow().thread, Some(b.2));
    assert!(rx.borrow().batch.is_some());
    assert_eq!(data(&mail, b, Command::Inbox)[0]["body"], "private body");
    assert!(
        mail.call((b.0, b.1, Uuid::new_v4()), Command::List)
            .is_err()
    );
    assert!(mail.call((b.0, a.1, b.2), Command::List).is_err());
    assert!(mail.call((Agent::Claude, b.1, b.2), Command::List).is_err());
}

#[tokio::test]
async fn new_arrivals_wake_a_listener_even_with_unacknowledged_mail() {
    use tokio_tungstenite::tungstenite::protocol::Role;
    let mail = Mail::default();
    let (_, a, _) = mail.join("w".into(), Agent::Claude);
    let (second, b, _) = mail.join("w".into(), Agent::Agy);
    let first = data(&mail, a, send(second, "one"));
    let Answer::Listen(rx) = mail.call(b, Command::Listen).unwrap() else {
        panic!()
    };
    let (writer, reader) = tokio::io::duplex(1024);
    let mut reader = WebSocketStream::from_raw_socket(reader, Role::Client, None).await;
    let mut writer = WebSocketStream::from_raw_socket(writer, Role::Server, None).await;
    let task = tokio::spawn(async move { events(&mut writer, rx, false).await });
    let notice = Message::text(r#""Notice""#);
    assert_eq!(
        timeout(Duration::from_secs(2), reader.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        notice
    );
    data(&mail, b, Command::Inbox);
    let next = data(&mail, a, send(second, "two"));
    assert_eq!(
        timeout(Duration::from_secs(2), reader.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        notice
    );
    data(
        &mail,
        b,
        Command::Ack(serde_json::from_value(first["id"].clone()).unwrap()),
    );
    assert!(
        timeout(Duration::from_millis(30), reader.next())
            .await
            .is_err()
    );
    data(
        &mail,
        b,
        Command::Ack(serde_json::from_value(next["id"].clone()).unwrap()),
    );
    data(&mail, a, send(second, "three"));
    assert_eq!(
        timeout(Duration::from_secs(2), reader.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        notice
    );
    mail.members().remove(&second);
    timeout(Duration::from_secs(2), task)
        .await
        .unwrap()
        .unwrap();
}

#[test]
fn full_inboxes_refuse_delivery_without_spending_the_retry_key() {
    let mail = Mail::default();
    let (_, a, _) = mail.join("w".into(), Agent::Claude);
    let (second, b, _) = mail.join("w".into(), Agent::Agy);
    for i in 0..MAX_PENDING {
        data(&mail, a, send(second, &i.to_string()));
    }
    assert!(mail.call(a, send(second, "later")).is_err());
    let inbox = data(&mail, b, Command::Inbox);
    assert_eq!(inbox.as_array().unwrap().len(), 8);
    data(
        &mail,
        b,
        Command::Ack(serde_json::from_value(inbox[0]["id"].clone()).unwrap()),
    );
    assert_eq!(data(&mail, a, send(second, "later"))["duplicate"], false);
}

// The workbench reads the live state only, and each change notifies it. The
// messages are in the history.
#[test]
fn the_workbench_snapshot_has_live_state_and_each_delivery_changes_it() {
    let (mail, _root) = recorded();
    let mut changes = mail.updates();
    let (_, a, _) = mail.join("one".into(), Agent::Claude);
    let (second, _, _) = mail.join("one".into(), Agent::Agy);
    let (_, c, _) = mail.join("two".into(), Agent::Claude);
    assert!(changes.has_changed().unwrap());
    changes.borrow_and_update();
    assert!(mail.call(c, send(Uuid::new_v4(), "refused")).is_err());
    assert!(!changes.has_changed().unwrap());
    data(&mail, a, send(second, "private-key"));
    // The notice comes when the history keeps the delivery.
    mail.history.flush();
    assert!(changes.has_changed().unwrap());
    let view = mail.snapshot();
    assert_eq!(view.runs.len(), 3);
    // A run without one verified terminal names no terminal.
    assert!(view.runs.iter().all(|run| run.terminal.is_none()));
    assert!(!json!(view).to_string().contains("private-key"));
}

#[test]
fn codex_hooks_route_each_batch_once_and_rearm_only_after_drain() {
    use codex::Event::*;
    let mail = Mail::default();
    let (_, sender, _) = mail.join("w".into(), Agent::Claude);
    let (id, access, owner) = mail.join("w".into(), Agent::Codex);
    let (_, key, thread) = access;
    let turn = Uuid::new_v4();
    let hook = |event| mail.codex(key, thread, turn, event);
    let ack = |sent: Value| {
        let answer = mail
            .call(
                access,
                Command::Ack(serde_json::from_value(sent["id"].clone()).unwrap()),
            )
            .unwrap();
        assert!(
            matches!(answer, Answer::Once(_)),
            "no queued notice to withdraw"
        );
    };
    let ignored = |answer| assert!(matches!(answer, Answer::Once(Value::Null)));
    ignored(mail.codex(Uuid::new_v4(), thread, turn, Start));
    ignored(mail.codex(key, Uuid::new_v4(), turn, Start));
    let Answer::Turn(mut first) = hook(Start) else {
        panic!()
    };
    ignored(hook(Start));
    ignored(hook(Rearm));
    let one = data(&mail, sender, send(id, "one"));
    first.try_recv().unwrap();
    assert!(owner.borrow().via_hook);
    let two = data(&mail, sender, send(id, "two"));
    ack(one);
    ignored(hook(Rearm));
    ack(two);
    let Answer::Turn(mut next) = hook(Rearm) else {
        panic!()
    };
    data(&mail, sender, send(id, "three"));
    next.try_recv().unwrap();
    mail.call(access, Command::Inbox).unwrap();
    ignored(hook(Finish));
    assert!(
        owner.borrow().via_hook,
        "an opened batch must not queue again"
    );
    ignored(hook(Rearm));
    ignored(hook(Start));
}

#[test]
fn codex_unread_and_disconnected_turns_fall_back_to_the_owner() {
    use codex::Event::*;
    let mail = Mail::default();
    let (_, sender, _) = mail.join("w".into(), Agent::Claude);
    let (id, access, mut owner) = mail.join("w".into(), Agent::Codex);
    let (_, key, thread) = access;
    let hook = |turn, event| mail.codex(key, thread, turn, event);
    let first = Uuid::new_v4();
    let Answer::Turn(mut wait) = hook(first, Start) else {
        panic!()
    };
    data(&mail, sender, send(id, "last request"));
    wait.try_recv().unwrap();
    assert!(owner.borrow().via_hook);
    hook(first, Finish);
    let batch = owner.borrow_and_update().clone();
    assert!(!batch.via_hook);
    assert_eq!(batch.thread, Some(thread));
    hook(first, Finish);
    assert!(!owner.has_changed().unwrap());
    mail.call(access, Command::Ack(batch.batch.unwrap().to_string()))
        .unwrap();

    let next = Uuid::new_v4();
    let Answer::Turn(wait) = hook(next, Start) else {
        panic!()
    };
    assert!(matches!(hook(first, Start), Answer::Once(_)));
    hook(first, Finish);
    assert!(matches!(hook(next, Start), Answer::Once(_)));
    drop(wait);
    data(&mail, sender, send(id, "hook closed"));
    assert!(!owner.borrow().via_hook);
    hook(next, Finish);
    let late = Uuid::new_v4();
    hook(late, Finish);
    assert!(matches!(hook(late, Start), Answer::Once(_)));
}

#[test]
fn mail_between_ack_and_post_tool_use_reaches_the_active_turn_once() {
    use codex::Event::*;
    let mail = Mail::default();
    let (_, sender, _) = mail.join("w".into(), Agent::Claude);
    let (id, access, owner) = mail.join("w".into(), Agent::Codex);
    let (_, key, thread) = access;
    let turn = Uuid::new_v4();
    let hook = |event| mail.codex(key, thread, turn, event);
    let Answer::Turn(mut first) = hook(Start) else {
        panic!()
    };
    data(&mail, sender, send(id, "first"));
    first.try_recv().unwrap();
    let ack = || {
        let message = owner.borrow().batch.unwrap();
        mail.call(access, Command::Ack(message.to_string()))
            .unwrap();
    };
    ack();
    data(&mail, sender, send(id, "before the hook"));
    assert!(owner.borrow().via_hook);
    let Answer::Turn(mut next) = hook(Rearm) else {
        panic!()
    };
    next.try_recv().unwrap();
    assert!(matches!(hook(Rearm), Answer::Once(_)));
    assert!(matches!(hook(Start), Answer::Once(_)));
    ack();
    data(&mail, sender, send(id, "when the hook never comes"));
    assert!(owner.borrow().via_hook);
    hook(Finish);
    assert!(!owner.borrow().via_hook);
}

#[tokio::test]
async fn owner_withdraws_only_after_the_last_ack_and_rearms_for_the_next_batch() {
    use tokio_tungstenite::tungstenite::protocol::Role;
    let mail = Mail::default();
    let (_, a, _) = mail.join("w".into(), Agent::Claude);
    let (id, b, rx) = mail.join("w".into(), Agent::Codex);
    let thread = b.2;
    let (writer, reader) = tokio::io::duplex(1024);
    let mut reader = WebSocketStream::from_raw_socket(reader, Role::Client, None).await;
    let mut writer = WebSocketStream::from_raw_socket(writer, Role::Server, None).await;
    let task = tokio::spawn(async move { events(&mut writer, rx, true).await });
    let mut first = Some(data(&mail, a, send(id, "one-0")));
    for batch in 0..6 {
        let one = first.take().unwrap();
        let expected = |reply| Message::text(serde_json::to_string(&reply).unwrap());
        let event = timeout(Duration::from_secs(2), reader.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(event, expected(Response::Queue(thread)));
        mail.call(b, Command::Inbox).unwrap();
        // The first queue entry can already have been consumed. Ask the
        // owner to reconcile it again without withdrawing anything yet.
        let two = data(&mail, a, send(id, &format!("two-{batch}")));
        let again = timeout(Duration::from_secs(2), reader.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(again, expected(Response::Queue(thread)));
        let mut completion = None;
        for (index, letter) in [one, two].iter().enumerate() {
            let ack = Command::Ack(serde_json::from_value(letter["id"].clone()).unwrap());
            let answer = mail.call(b, ack).unwrap();
            if index == 0 {
                assert!(matches!(answer, Answer::Once(_)));
                assert!(
                    timeout(Duration::from_millis(10), reader.next())
                        .await
                        .is_err()
                );
            } else if let Answer::Drained(wait, _) = answer {
                completion = Some(wait);
            }
        }
        let event = timeout(Duration::from_secs(2), reader.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(event, expected(Response::Withdraw(thread)));
        let mut completion = completion.expect("the last ack waits for the owner");
        // The engine must accept mail while the old notice is being removed.
        if batch < 5 {
            first = Some(data(&mail, a, send(id, &format!("one-{}", batch + 1))));
        }
        assert!(!completion.has_changed().unwrap());
        assert!(write(&mut reader, Response::Settled).await);
        timeout(Duration::from_secs(2), completion.changed())
            .await
            .unwrap()
            .unwrap();
    }
    mail.members().remove(&id);
    timeout(Duration::from_secs(2), task)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn an_owner_that_skips_a_drained_batch_releases_ack_without_a_round_trip() {
    use tokio_tungstenite::tungstenite::protocol::Role;
    let mail = Mail::default();
    let (_, sender, _) = mail.join("w".into(), Agent::Claude);
    let (id, access, rx) = mail.join("w".into(), Agent::Codex);
    let delivery = data(&mail, sender, send(id, "fast"));
    let ack = Command::Ack(serde_json::from_value(delivery["id"].clone()).unwrap());
    let Answer::Drained(mut completion, _) = mail.call(access, ack).unwrap() else {
        panic!("the registration owner must resolve the pending queue operation");
    };
    let (writer, _reader) = tokio::io::duplex(1024);
    let mut writer = WebSocketStream::from_raw_socket(writer, Role::Server, None).await;
    let task = tokio::spawn(async move { events(&mut writer, rx, true).await });
    timeout(Duration::from_secs(2), completion.changed())
        .await
        .unwrap()
        .unwrap();
    mail.members().remove(&id);
    task.await.unwrap();
}

#[test]
fn members_who_leave_or_end_locally_are_not_reported_absent() {
    let mail = Mail::default();
    let (_, a, _) = mail.join("one".into(), Agent::Claude);
    let (_, b, _) = mail.join("one".into(), Agent::Codex);
    let (ended, c, _) = mail.join("two".into(), Agent::Claude);
    let (_, d, _) = mail.join("two".into(), Agent::Agy);
    for key in [a, b, c, d] {
        data(&mail, key, join_room("team"));
    }
    // A local run can leave or end, but it never loses its link.
    data(&mail, b, Command::Leave("team".into()));
    mail.unregister(&mut mail.members(), ended);
    let cast = |key: String| Command::Broadcast {
        room: "team".into(),
        key,
        body: "news".into(),
    };
    let Ok(Answer::Broadcast(first)) = mail.call(a, cast("0".into())) else {
        panic!()
    };
    let accepted = (1..600)
        .take_while(|n| mail.call(a, cast(n.to_string())).is_ok())
        .count()
        + 1;
    let errors = first.iter().filter(|(_, r)| r.is_err()).count();
    println!(
        "deliveries={} absent_errors={errors} accepted_sends={accepted}",
        first.len()
    );
    assert_eq!((first.len(), errors), (1, 0));
    assert_eq!(accepted, 600);
}

fn join_room(name: &str) -> Command {
    Command::Join {
        room: name.into(),
        description: None,
    }
}

#[test]
fn room_names_description_and_last_exit() {
    let mail = Mail::default();
    let (_, a, _) = mail.join("one".into(), Agent::Claude);
    let (_, b, _) = mail.join("two".into(), Agent::Agy);
    for bad in [
        "",
        "ab",
        "-abc",
        "abc-",
        "a--b",
        "a_b",
        "a/b",
        "a b",
        "한글",
        &"x".repeat(33),
    ] {
        assert!(mail.call(a, join_room(bad)).is_err(), "{bad}");
    }
    for name in ["a-1", &"X".repeat(32)] {
        data(&mail, a, join_room(name));
        data(&mail, a, Command::Leave(name.into()));
    }
    data(&mail, a, join_room("empty"));
    let joined = data(
        &mail,
        b,
        Command::Join {
            room: "empty".into(),
            description: Some("ignored".into()),
        },
    );
    assert_eq!(joined["description"], "");
    for access in [a, b] {
        data(&mail, access, Command::Leave("empty".into()));
    }
    let name = "Win-5358";
    let describe = |text: &str| Command::Describe {
        room: name.into(),
        description: text.into(),
    };
    data(
        &mail,
        a,
        Command::Join {
            room: name.into(),
            description: Some("first".into()),
        },
    );
    assert!(mail.call(b, describe("not joined")).is_err());
    assert_eq!(data(&mail, b, join_room(name))["description"], "first");
    data(&mail, b, describe("Windows 테스트"));
    assert_eq!(
        data(&mail, a, join_room(name))["description"],
        "Windows 테스트"
    );
    assert!(mail.call(a, describe(&"x".repeat(257))).is_err());
    assert_eq!(
        data(&mail, a, Command::Rooms(None))["rooms"][0]["members"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(data(&mail, b, Command::Leave(name.into()))["left"], true);
    assert_eq!(data(&mail, b, Command::Leave(name.into()))["left"], false);
    assert_eq!(
        data(&mail, a, Command::Rooms(None))["rooms"][0]["description"],
        "Windows 테스트"
    );
    data(&mail, a, Command::Leave(name.into()));
    assert_eq!(data(&mail, b, Command::Rooms(None))["rooms"], json!([]));
}

#[test]
fn broadcasts_snapshot_recipients_and_replies_stay_in_their_room() {
    let mail = Mail::default();
    let (from, a, _) = mail.join("/work/a".into(), Agent::Claude);
    let (to, b, _) = mail.join("/work/b".into(), Agent::Claude);
    let (_, c, _) = mail.join("/work/c".into(), Agent::Agy);
    let (_, d, _) = mail.join("/work/d".into(), Agent::Claude);
    let cast = |key: &str| Command::Broadcast {
        room: "ship".into(),
        key: key.into(),
        body: "news".into(),
    };
    assert!(mail.call(a, cast("one")).is_err());
    for key in [a, b, c] {
        data(&mail, key, join_room("ship"));
    }
    data(&mail, d, join_room("Ship"));
    let Ok(Answer::Broadcast(result)) = mail.call(a, cast("one")) else {
        panic!()
    };
    assert_eq!(result.len(), 2);
    assert!(
        result
            .iter()
            .all(|(_, r)| matches!(r,Ok(Answer::Once(v)) if v["duplicate"]==false))
    );
    assert_eq!(data(&mail, a, Command::Inbox), json!([]));
    assert_eq!(data(&mail, d, Command::Inbox), json!([]));
    let received = data(&mail, b, Command::Inbox);
    let id = received[0]["id"].as_str().unwrap();
    assert_eq!(received[0]["from"], json!(from));
    assert_eq!(received[0]["broadcast"], true);
    assert_eq!(received[0]["room"], "ship");
    assert!(!json!(mail.snapshot()).to_string().contains("/work/"));
    data(&mail, d, join_room("ship"));
    data(&mail, c, Command::Leave("ship".into()));
    let Ok(Answer::Broadcast(retry)) = mail.call(a, cast("one")) else {
        panic!()
    };
    assert_eq!(retry.len(), 2);
    assert!(
        retry
            .iter()
            .all(|(_, r)| matches!(r,Ok(Answer::Once(v)) if v["duplicate"]==true))
    );
    assert_eq!(data(&mail, d, Command::Inbox), json!([]));
    assert_eq!(data(&mail, b, Command::Inbox), received);
    assert!(mail.call(a, send(to, "one")).is_err());
    data(&mail, a, join_room("extra"));
    data(&mail, b, join_room("extra"));
    let reply = |target, key: &str| Command::Send {
        target,
        key: key.into(),
        body: "answer".into(),
    };
    assert!(
        mail.call(b, reply(Target::Reply(id.into()), "wrong"))
            .is_err()
    );
    data(&mail, b, reply(Target::RoomReply(id.into()), "reply"));
    for run in [from, to] {
        assert_eq!(
            json!(mail.members()[&run].subscriptions)["partners"],
            json!([])
        );
    }
    assert_eq!(data(&mail, a, Command::Inbox)[0]["room"], "ship");
    assert_eq!(data(&mail, d, Command::Inbox), json!([]));
    data(&mail, a, send(to, "two"));
    let combined = data(&mail, b, Command::Inbox);
    assert_eq!(combined[0], received[0]);
    assert!(combined[1].get("room").is_none());
    data(&mail, b, Command::Leave("ship".into()));
    assert!(
        mail.call(b, reply(Target::RoomReply(id.into()), "after"))
            .is_err()
    );
    assert_eq!(data(&mail, b, Command::Ack(id.into()))["remaining"], 1);
    assert_eq!(data(&mail, b, Command::Inbox)[0], combined[1]);
    assert!(mail.call(a, cast("two")).is_err());
}

// A mail with a history in a temporary folder.
fn recorded() -> (Mail, tempfile::TempDir) {
    let root = tempfile::tempdir().unwrap();
    let clock: history::Clock = Arc::new(|| 1_800_000_000_000);
    let mail = Mail::at(root.path().join("history"), clock);
    (mail, root)
}

#[test]
fn direct_history_shows_sent_and_received_mail_without_acknowledging_it() {
    let (mail, _root) = recorded();
    let (from, a, _) = mail.join("one".into(), Agent::Claude);
    let (to, b, mut signal) = mail.join("two".into(), Agent::Agy);
    let history = |cursor, limit| Command::History { cursor, limit };
    let send_one = |n: usize| -> Uuid {
        serde_json::from_value(data(&mail, a, send(to, &n.to_string()))["id"].clone()).unwrap()
    };
    let first = send_one(1);
    let second = send_one(2);
    let third = send_one(3);
    let page = data(&mail, b, history(None, 2));
    assert_eq!(page["self"], json!(to));
    assert_eq!(page["messages"][0]["id"], json!(third));
    assert_eq!(page["messages"][0]["from"], json!(from));
    assert_eq!(page["messages"][0]["body"], "private body");
    let delivered = json!([{"id": to, "delivery": "accepted"}]);
    assert_eq!(page["messages"][0]["to"], delivered);
    assert_eq!(page["next_cursor"], json!(second));
    assert_eq!(data(&mail, b, Command::Inbox).as_array().unwrap().len(), 3);
    assert_eq!(signal.borrow_and_update().batch, Some(third));
    data(&mail, b, Command::Ack(first.to_string()));
    let older = data(&mail, b, history(Some(second), 2));
    assert_eq!(older["messages"].as_array().unwrap().len(), 1);
    assert_eq!(older["messages"][0]["id"], json!(first));
    assert!(older["messages"][0]["to"][0]["acked_ms"].is_u64());
    assert!(older["next_cursor"].is_null());
    // The sender sees what it sent, with the acknowledgment of the recipient.
    let sent = data(&mail, a, history(None, MAX_PAGE));
    let sent: Vec<_> = sent["messages"].as_array().unwrap().iter().collect();
    assert_eq!(sent.len(), 3);
    assert_eq!(sent[0]["to"], delivered);
    assert_eq!(sent[2]["id"], json!(first));
    assert!(sent[2]["to"][0]["acked_ms"].is_u64());
    let reply = Command::Send {
        target: Target::Reply(second.to_string()),
        key: "reply".into(),
        body: "done".into(),
    };
    data(&mail, b, reply);
    let answer = &data(&mail, a, history(None, 1))["messages"][0];
    assert_eq!(
        (answer["from"].clone(), answer["reply_to"].clone()),
        (json!(to), json!(second))
    );
    assert!(result(&mail, b, history(Some(Uuid::new_v4()), 1)).is_err());
    for limit in [0, MAX_PAGE + 1] {
        assert!(mail.call(b, history(None, limit)).is_err());
    }
    // An engine without a history says so, instead of an empty page.
    let bare = Mail::default();
    let (_, c, _) = bare.join("three".into(), Agent::Codex);
    assert!(bare.call(c, history(None, 1)).is_err());
}

/// A send never waits for the files of the history, as when another engine
/// of the profile or a slow disk holds them: the letter arrives at once.
#[test]
fn a_send_does_not_wait_for_the_files_of_the_history() {
    let (mail, root) = recorded();
    let mail = Arc::new(mail);
    let (_, a, _) = mail.join("one".into(), Agent::Claude);
    let (to, b, _) = mail.join("two".into(), Agent::Agy);
    let folder = root.path().join("history");
    std::fs::create_dir_all(&folder).unwrap();
    let holder = std::fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(folder.join("history.lock"))
        .unwrap();
    holder.lock().unwrap();
    let (sent, answered) = std::sync::mpsc::channel();
    let sender = {
        let mail = Arc::clone(&mail);
        std::thread::spawn(move || sent.send(data(&mail, a, send(to, "held"))))
    };

    // The time limit only stops a test that would wait forever.
    let answer = answered.recv_timeout(Duration::from_secs(10));
    let inbox = answer.is_ok().then(|| data(&mail, b, Command::Inbox));
    drop(holder);
    let _ = sender.join().unwrap();
    let inbox = inbox.expect("the send waited for the files of the history");
    assert_eq!(inbox[0]["body"], "private body");
}

#[test]
fn room_history_shows_only_the_messages_of_the_agent() {
    let (mail, _root) = recorded();
    let (first, a, _) = mail.join("one".into(), Agent::Claude);
    let (second, b, _) = mail.join("two".into(), Agent::Agy);
    let (third, c, _) = mail.join("three".into(), Agent::Codex);
    let cast = |access, body: &str| {
        let send = Command::Broadcast {
            room: "ship".into(),
            key: body.into(),
            body: body.into(),
        };
        let Ok(Answer::Broadcast(results)) = mail.call(access, send) else {
            panic!()
        };
        results
    };
    let messages = |access, room: &str, cursor| {
        let command = Command::RoomHistory {
            room: room.into(),
            cursor,
            limit: 1,
        };
        data(&mail, access, command)
    };
    data(&mail, a, join_room("ship"));
    data(&mail, b, join_room("ship"));
    cast(b, "before");
    data(&mail, c, join_room("ship"));
    let describe = Command::Describe {
        room: "ship".into(),
        description: "release".into(),
    };
    data(&mail, b, describe);
    let receipts: HashMap<_, _> = cast(a, "after")
        .into_iter()
        .map(|(to, answer)| {
            let Ok(Answer::Once(receipt)) = answer else {
                panic!()
            };
            (to, receipt["id"].clone())
        })
        .collect();
    // The sender has one entry, with the message of each recipient.
    let page = messages(a, "ship", None);
    let sent = &page["messages"][0];
    assert_eq!(
        (sent["from"].clone(), sent["body"].clone()),
        (json!(first), json!("after"))
    );
    let to = sent["to"].as_array().unwrap();
    assert_eq!(to.len(), 2);
    for recipient in to {
        let id: Uuid = serde_json::from_value(recipient["id"].clone()).unwrap();
        assert!(id == second || id == third);
        assert_eq!(recipient["message"], receipts[&id]);
    }
    let older = messages(
        a,
        "ship",
        serde_json::from_value(page["next_cursor"].clone()).unwrap(),
    );
    assert_eq!(older["messages"][0]["body"], "before");
    assert!(older["next_cursor"].is_null());
    // A later member sees only what reached it: no earlier message or record.
    let page = messages(c, "ship", None);
    assert_eq!(page["messages"][0]["id"], receipts[&third]);
    assert!(page["next_cursor"].is_null());
    assert_eq!(messages(c, "other", None)["messages"], json!([]));
    assert_eq!(
        data(
            &mail,
            c,
            Command::History {
                cursor: None,
                limit: 5
            }
        )["messages"],
        json!([])
    );
    assert!(
        mail.call(
            c,
            Command::RoomHistory {
                room: "-bad".into(),
                cursor: None,
                limit: 1
            }
        )
        .is_err()
    );
}

#[test]
fn room_changes_are_opt_in_scoped_and_share_the_mail_notice() {
    let mail = Mail::default();
    let (_, a, mut signal) = mail.join("one".into(), Agent::Claude);
    let (other, b, _) = mail.join("two".into(), Agent::Agy);
    let (_, c, _) = mail.join("two".into(), Agent::Claude);
    let events = |enabled: Option<bool>| {
        data(
            &mail,
            a,
            enabled.map_or(Command::Subscriptions, |enabled| {
                subscription("room.*", enabled)
            }),
        )
    };
    let changes = || data(&mail, a, Command::Inbox);
    data(&mail, a, join_room("build"));
    data(&mail, c, join_room("build"));
    assert_eq!(
        events(None)["subscriptions"],
        json!(["dm.received", "room.message"])
    );
    assert_eq!(
        events(Some(true))["subscriptions"],
        json!([
            "dm.received",
            "room.message",
            "room.join",
            "room.leave",
            "room.describe"
        ])
    );
    data(&mail, b, join_room("other"));
    assert_eq!(changes(), json!([]));
    assert!(!signal.has_changed().unwrap());
    data(&mail, b, join_room("build"));
    data(&mail, b, join_room("build"));
    events(Some(true));
    let first = changes();
    assert_eq!(first.as_array().unwrap().len(), 1);
    assert_eq!(first[0]["agent"], json!(other));
    assert_eq!(first[0]["event"], "room.join");
    assert_eq!(first[0]["room"], "build");
    let id = serde_json::from_value(first[0]["id"].clone()).unwrap();
    assert_eq!(signal.borrow_and_update().batch, Some(id));
    assert_eq!(data(&mail, a, Command::Inbox), first);
    assert_eq!(data(&mail, c, Command::Inbox), json!([]));
    for key in [b, b, a] {
        data(
            &mail,
            key,
            Command::Describe {
                room: "build".into(),
                description: key.1.to_string(),
            },
        );
    }
    mail.unregister(&mut mail.members(), other);
    let batch = changes();
    assert_eq!(batch.as_array().unwrap().len(), 3);
    assert_eq!(batch[1]["event"], "room.describe");
    assert_eq!(batch[2]["event"], "room.leave");
    assert_eq!(batch[2]["agent"], json!(other));
    assert!(signal.has_changed().unwrap());
    assert_eq!(events(Some(false))["subscriptions"], json!(["dm.received"]));
    data(&mail, c, Command::Leave("build".into()));
    assert_eq!(changes(), batch);
    for item in batch.as_array().unwrap() {
        data(
            &mail,
            a,
            Command::Ack(serde_json::from_value(item["id"].clone()).unwrap()),
        );
    }
    assert!(signal.borrow_and_update().batch.is_none());
    data(&mail, c, join_room("build"));
    assert!(!signal.has_changed().unwrap());
    assert_eq!(changes(), json!([]));
}

#[test]
fn room_activity_cannot_fill_the_message_inbox() {
    let mail = Mail::default();
    let (recipient, a, _) = mail.join("one".into(), Agent::Claude);
    let (_, b, _) = mail.join("two".into(), Agent::Claude);
    data(&mail, a, subscription("room.*", true));
    data(&mail, a, join_room("test"));
    for _ in 0..MAX_PENDING {
        data(&mail, b, join_room("test"));
        data(&mail, b, Command::Leave("test".into()));
    }
    assert_eq!(mail.members()[&recipient].changes.len(), MAX_PENDING);
    data(&mail, b, send(recipient, "direct"));
    assert_eq!(data(&mail, a, Command::Inbox)[0]["body"], "private body");
}

fn subscription(topic: &str, enabled: bool) -> Command {
    Command::Subscribe {
        topic: topic.to_owned(),
        enabled,
    }
}

#[test]
fn group_subscriptions_expand_and_remove_only_selected_topics() {
    let mail = Mail::default();
    let (_, a, mut signal) = mail.join("one".into(), Agent::Claude);
    let (_, b, _) = mail.join("two".into(), Agent::Claude);
    data(&mail, a, join_room("build"));
    for bad in [
        "",
        "room",
        "room.xyz",
        "agent.on*",
        "*.join",
        "msg.received",
        "room.*.x",
    ] {
        assert!(mail.call(a, subscription(bad, true)).is_err());
    }
    data(&mail, a, subscription("room.*", true));
    let expected = json!(["dm.received", "room.message", "room.join", "room.leave"]);
    for _ in 0..2 {
        assert_eq!(
            data(&mail, a, subscription("room.describe", false))["subscriptions"],
            expected
        );
    }
    data(&mail, b, join_room("build"));
    data(
        &mail,
        b,
        Command::Describe {
            room: "build".into(),
            description: "new".into(),
        },
    );
    data(&mail, b, Command::Leave("build".into()));
    let changes = data(&mail, a, Command::Inbox);
    assert_eq!(changes.as_array().unwrap().len(), 2);
    assert_eq!(changes[0]["event"], "room.join");
    assert_eq!(changes[1]["event"], "room.leave");
    assert!(signal.borrow_and_update().batch.is_some());
    assert_eq!(
        data(&mail, b, Command::Subscriptions)["subscriptions"],
        json!(["dm.received", "room.message"])
    );
}

#[test]
fn muting_suppresses_wakes_without_losing_mail_or_blocking_other_events() {
    let mail = Mail::default();
    let (to, a, mut signal) = mail.join("one".into(), Agent::Claude);
    let (_, b, _) = mail.join("two".into(), Agent::Claude);
    for key in [a, b] {
        data(&mail, key, join_room("build"));
    }
    data(&mail, a, subscription("dm.received", false));
    data(&mail, a, subscription("room.*", false));
    let direct = data(&mail, b, send(to, "silent"));
    let cast = |key: &str| Command::Broadcast {
        room: "build".into(),
        key: key.into(),
        body: "text".into(),
    };
    mail.call(b, cast("silent-room")).unwrap();
    assert!(!signal.has_changed().unwrap());
    assert_eq!(data(&mail, a, Command::Inbox)[0]["id"], direct["id"]);
    assert_eq!(data(&mail, a, Command::Inbox)[1]["body"], "text");
    data(&mail, a, subscription("room.message", true));
    assert!(!signal.has_changed().unwrap());
    mail.call(b, cast("visible")).unwrap();
    let id = signal.borrow_and_update().batch.unwrap();
    assert_eq!(
        data(&mail, a, Command::Ack(id.to_string())),
        json!({"remaining":2,"drained":true})
    );
    assert!(signal.borrow_and_update().batch.is_none());
    data(&mail, a, subscription("dm.*", true));
    let fresh = data(&mail, b, send(to, "fresh"));
    assert_eq!(json!(signal.borrow_and_update().batch), fresh["id"]);
}

fn scoped(topic: &str, scopes: &[subscriptions::Scope<String>], enabled: bool) -> Command {
    Command::SubscribeScoped {
        topic: topic.to_owned(),
        scopes: scopes.to_vec(),
        enabled,
    }
}

/// The events and the agents of the pending changes of a run. The inbox
/// also gives the pending messages, which have no event.
fn changes(mail: &Mail, access: Access) -> Vec<(String, Value)> {
    data(mail, access, Command::Inbox)
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|item| Some((item["event"].as_str()?.to_owned(), item["agent"].clone())))
        .collect()
}

#[test]
fn agent_subscription_starts_now_and_tracks_other_runs_only() {
    use subscriptions::Scope;
    let mail = Mail::default();
    let (_, a, mut signal) = mail.join("one".into(), Agent::Claude);
    let (b, _, _) = mail.join("two".into(), Agent::Agy);
    data(&mail, a, scoped("agent.*", &[Scope::All], true));
    assert_eq!(data(&mail, a, Command::Inbox), json!([]));
    let (c, _, _) = mail.join("three".into(), Agent::Agy);
    mail.unregister(&mut mail.members(), b);
    let changes = data(&mail, a, Command::Inbox);
    assert_eq!(changes[0]["event"], "agent.online");
    assert_eq!(changes[0]["agent"], json!(c));
    assert_eq!(changes[1]["event"], "agent.offline");
    assert_eq!(changes[1]["agent"], json!(b));
    assert_eq!(data(&mail, a, Command::Inbox), changes);
    for change in changes.as_array().unwrap() {
        let id = serde_json::from_value(change["id"].clone()).unwrap();
        data(&mail, a, Command::Ack(id));
    }
    data(&mail, a, subscription("agent.offline", false));
    mail.unregister(&mut mail.members(), c);
    assert!(signal.borrow_and_update().batch.is_none());
    assert_eq!(data(&mail, a, Command::Inbox), json!([]));
}

#[test]
fn contacts_cover_the_workspace_the_rooms_and_the_partners_of_dms() {
    let mail = Mail::default();
    let (run, a, _) = mail.join("work".into(), Agent::Claude);
    let address = mail.members()[&run].address;
    data(&mail, a, join_room("team"));
    // A subscription without scopes covers the contacts of the run.
    let list = data(&mail, a, subscription("agent.*", true));
    assert_eq!(
        list["scopes"],
        json!({"agent.online":["contacts"],"agent.offline":["contacts"]})
    );
    let (same, _, _) = mail.join("work".into(), Agent::Codex);
    let (other, _, _) = mail.join("other".into(), Agent::Codex);
    let (member, m, _) = mail.join("far".into(), Agent::Codex);
    let (target, _, _) = mail.join("far".into(), Agent::Agy);
    let (sender, s, _) = mail.join("near".into(), Agent::Agy);
    // An agent of another workspace comes outside the scope: no change.
    assert_eq!(changes(&mail, a), [("agent.online".into(), json!(same))]);
    data(&mail, m, join_room("team"));
    data(&mail, a, send(target, "to target"));
    data(&mail, s, send(address, "to a"));
    for id in [other, member, target, sender, same] {
        mail.unregister(&mut mail.members(), id);
    }
    let gone: Vec<_> = changes(&mail, a).into_iter().skip(1).collect();
    assert_eq!(
        gone,
        [member, target, sender, same].map(|id| ("agent.offline".to_owned(), json!(id)))
    );
}

#[test]
fn a_direct_reply_restores_an_evicted_public_contact_only_once() {
    let mail = Mail::default();
    let (viewer, a, _) = mail.join("viewer".into(), Agent::Codex);
    let (sender, b, _) = mail.join("other".into(), Agent::Claude);
    let address = Uuid::new_v4();
    mail.members().get_mut(&sender).unwrap().address = address;
    let original = data(&mail, b, send(viewer, "first"));
    // The original stays in the inbox after 64 other partners displace its sender.
    for n in 0..64 {
        let (other, _, _) = mail.join(format!("other-{n}"), Agent::Claude);
        data(&mail, a, send(other, &format!("to-{n}")));
    }
    data(&mail, a, subscription("agent.offline", true));
    let reply = || Command::Send {
        target: Target::Reply(original["id"].as_str().unwrap().into()),
        key: "reply".into(),
        body: "answer".into(),
    };
    data(&mail, a, reply());
    let (next, _, _) = mail.join("next".into(), Agent::Claude);
    data(&mail, a, send(next, "next"));
    assert_eq!(data(&mail, a, reply())["duplicate"], true);
    let partners = json!(mail.members()[&viewer].subscriptions)["partners"].clone();
    assert_eq!(partners[62], json!(address));
    assert_eq!(partners[63], json!(next));
    mail.unregister(&mut mail.members(), sender);
    assert_eq!(
        changes(&mail, a),
        [("agent.offline".into(), json!(address))]
    );
}

#[test]
fn scopes_add_remove_combine_and_have_a_limit() {
    use subscriptions::Scope;
    let mail = Mail::default();
    let (_, a, _) = mail.join("one".into(), Agent::Claude);
    let (b, _, _) = mail.join("two".into(), Agent::Codex);
    let prefix = b.simple().to_string()[..8].to_owned();
    let list = data(
        &mail,
        a,
        scoped(
            "agent.online",
            &[Scope::Room("team".into()), Scope::Agent(prefix.clone())],
            true,
        ),
    );
    assert_eq!(
        list["scopes"],
        json!({"agent.online":[{"agent":b},{"room":"team"}]})
    );
    let list = data(
        &mail,
        a,
        scoped("agent.online", &[Scope::Room("team".into())], false),
    );
    assert_eq!(list["scopes"], json!({"agent.online":[{"agent":b}]}));
    // The last scope of a topic turns it off.
    let list = data(
        &mail,
        a,
        scoped("agent.online", &[Scope::Agent(prefix)], false),
    );
    assert_eq!(
        list["subscriptions"],
        json!(["dm.received", "room.message"])
    );
    // All covers each other scope.
    data(&mail, a, scoped("agent.*", &[Scope::All], true));
    let list = data(
        &mail,
        a,
        scoped("agent.online", &[Scope::Room("team".into())], true),
    );
    assert_eq!(
        list["scopes"],
        json!({"agent.online":["all"],"agent.offline":["all"]})
    );
    data(&mail, a, subscription("agent.*", false));
    // A group changes only its topics that take the scope.
    let list = data(
        &mail,
        a,
        scoped("room.*", &[Scope::Room("build".into())], true),
    );
    assert_eq!(
        list["scopes"],
        json!({"room.join":[{"room":"build"}],"room.leave":[{"room":"build"}],"room.describe":[{"room":"build"}]})
    );
    for (topic, scopes) in [
        ("agent.online", vec![Scope::All, Scope::Room("team".into())]),
        ("dm.received", vec![Scope::Room("team".into())]),
        ("room.message", vec![Scope::Room("team".into())]),
        ("room.join", vec![Scope::Contacts]),
        ("agent.online", vec![Scope::Joined]),
        ("agent.online", vec![Scope::Room("bad room".into())]),
        ("agent.online", vec![Scope::Workspace(String::new())]),
        ("agent.online", vec![Scope::Agent("zzzz".into())]),
        ("agent.nothing", vec![Scope::All]),
    ] {
        assert!(
            mail.call(a, scoped(topic, &scopes, true)).is_err(),
            "{topic}"
        );
    }
    // 3 room topics have a scope; 29 more fit, and the next one does not.
    for n in 0..29 {
        data(
            &mail,
            a,
            scoped("agent.online", &[Scope::Room(format!("room-{n}"))], true),
        );
    }
    let before = data(&mail, a, Command::Subscriptions);
    assert!(
        mail.call(
            a,
            scoped("agent.offline", &[Scope::Room("room-x".into())], true)
        )
        .is_err()
    );
    assert_eq!(data(&mail, a, Command::Subscriptions), before);
}

#[test]
fn room_scopes_narrow_the_changes_of_joined_rooms() {
    use subscriptions::Scope;
    let mail = Mail::default();
    let (_, a, _) = mail.join("one".into(), Agent::Claude);
    let (b, other, _) = mail.join("two".into(), Agent::Codex);
    for room in ["build", "chat"] {
        data(&mail, a, join_room(room));
    }
    data(
        &mail,
        a,
        scoped("room.join", &[Scope::Room("build".into())], true),
    );
    for room in ["build", "chat"] {
        data(&mail, other, join_room(room));
    }
    assert_eq!(changes(&mail, a), [("room.join".into(), json!(b))]);
}

#[test]
fn an_agent_comes_and_goes_by_its_state_then() {
    use subscriptions::Scope;
    let mail = Mail::default();
    let (_, a, _) = mail.join("one".into(), Agent::Claude);
    data(
        &mail,
        a,
        scoped("agent.offline", &[Scope::Room("team".into())], true),
    );
    data(
        &mail,
        a,
        scoped("agent.online", &[Scope::Workspace("beta".into())], true),
    );
    let (left, l, _) = mail.join("two".into(), Agent::Codex);
    let (stayed, s, _) = mail.join("/projects/beta".into(), Agent::Codex);
    for key in [l, s] {
        data(&mail, key, join_room("team"));
    }
    // The run left the room before it ended: no longer in the scope.
    data(&mail, l, Command::Leave("team".into()));
    for id in [left, stayed] {
        mail.unregister(&mut mail.members(), id);
    }
    assert_eq!(
        changes(&mail, a),
        [
            ("agent.online".into(), json!(stayed)),
            ("agent.offline".into(), json!(stayed)),
        ]
    );
}

#[test]
fn the_subscription_of_an_earlier_engine_keeps_each_agent() {
    let mail = Mail::default();
    let (run, a, _) = mail.join("one".into(), Agent::Claude);
    let (gone, _, _) = mail.join("two".into(), Agent::Codex);
    let (kept, _, _) = mail.join("three".into(), Agent::Codex);
    // The state of an earlier engine: no scopes, and only the IDs.
    let earlier: subscriptions::Subscriptions = serde_json::from_value(json!({
        "topics": ["dm.received", "room.message", "agent.offline"],
        "agents": [gone, kept, run],
        "rooms": null,
        "known": {},
    }))
    .unwrap();
    mail.members().get_mut(&run).unwrap().subscriptions = earlier;
    assert_eq!(
        data(&mail, a, Command::Subscriptions)["scopes"],
        json!({"agent.offline":["all"]})
    );
    mail.unregister(&mut mail.members(), gone);
    assert_eq!(changes(&mail, a), [("agent.offline".into(), json!(gone))]);
    // A change keeps the scope of the earlier engine.
    let list = data(&mail, a, subscription("agent.online", true));
    assert_eq!(
        list["scopes"],
        json!({"agent.online":["contacts"],"agent.offline":["all"]})
    );
}

#[test]
fn a_run_keeps_its_last_64_distinct_dm_partners() {
    let mut subscriptions = subscriptions::Subscriptions::default();
    let ids: Vec<_> = (0..65).map(|_| Uuid::new_v4()).collect();
    for id in &ids {
        subscriptions.partner(*id);
    }
    // Many messages with one partner do not displace the other 63.
    for _ in 0..64 {
        subscriptions.partner(ids[1]);
    }
    let partners = serde_json::to_value(&subscriptions).unwrap()["partners"].clone();
    let partners: Vec<Uuid> = serde_json::from_value(partners).unwrap();
    assert_eq!(partners.len(), 64);
    assert_eq!(partners[..63], ids[2..]);
    assert_eq!(partners[63], ids[1]);
}

#[test]
fn restart_removes_only_stale_credentials_from_its_own_endpoint() {
    let base = tempfile::tempdir().unwrap();
    let endpoint =
        crate::Endpoint::in_folder(base.path().canonicalize().unwrap().join("vvorkflow"));
    endpoint.prepare().unwrap();
    let _lock = endpoint.lock().unwrap();
    let stale = registration::store(
        &endpoint,
        None,
        Agent::Codex,
        Uuid::new_v4(),
        Uuid::new_v4(),
    )
    .unwrap();
    let live = registration::store(
        &endpoint.of_version("0.0.9"),
        None,
        Agent::Claude,
        Uuid::new_v4(),
        Uuid::new_v4(),
    )
    .unwrap();
    let unrelated = endpoint
        .folder()
        .join(format!("{}-mail-Codex-not-a-key", endpoint.name()));
    std::fs::write(&unrelated, "keep").unwrap();
    clear_stale_credentials(&endpoint, None).unwrap();
    assert!(!stale.exists());
    assert!(live.exists());
    assert!(unrelated.exists());
}

#[test]
fn ambiguous_prefixes_cannot_send_reply_or_remove_pending_items() {
    let mail = Mail::default();
    let (_, sender, _) = mail.join("one".into(), Agent::Codex);
    let (a, recipient, _) = mail.join("one".into(), Agent::Claude);
    let (b, _, _) = mail.join("one".into(), Agent::Agy);
    let one = Uuid::parse_str("abcd1000-0000-4000-8000-000000000001").unwrap();
    let two = Uuid::parse_str("abcd2000-0000-4000-8000-000000000002").unwrap();
    {
        let mut members = mail.members();
        let mut left = members.remove(&a).unwrap();
        left.address = one;
        let mut right = members.remove(&b).unwrap();
        right.address = two;
        members.insert(one, left);
        members.insert(two, right);
    }
    let command = |target| Command::Send {
        target,
        key: "example".into(),
        body: "hello".into(),
    };
    assert!(
        mail.call(sender, command(Target::Agent("abcd".into())))
            .is_err()
    );
    assert_eq!(data(&mail, recipient, Command::Inbox), json!([]));
    data(&mail, sender, command(Target::Agent("abcd1".into())));
    data(&mail, sender, send(one, "next"));
    {
        let mut members = mail.members();
        let pending = &mut members.get_mut(&one).unwrap().pending;
        pending[0].id = one;
        pending[1].id = two;
    }
    assert!(
        mail.call(recipient, command(Target::Reply("abcd".into())))
            .is_err()
    );
    assert!(mail.call(recipient, Command::Ack("abcd".into())).is_err());
    assert_eq!(
        data(&mail, recipient, Command::Inbox)
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        data(&mail, recipient, Command::Ack("abcd2".into()))["remaining"],
        1
    );
    assert_eq!(data(&mail, recipient, Command::Inbox)[0]["id"], json!(one));
}

#[test]
fn a_read_codex_notice_does_not_suppress_new_mail_before_ack() {
    use codex::Event::*;
    let mail = Mail::default();
    let (_, sender, _) = mail.join("a".into(), Agent::Claude);
    let (id, access, mut owner) = mail.join("b".into(), Agent::Codex);
    let turn = Uuid::new_v4();
    let hook = |event| mail.codex(access.1, access.2, turn, event);
    let Answer::Turn(mut wait) = hook(Start) else {
        panic!()
    };
    data(&mail, sender, send(id, "one"));
    wait.try_recv().unwrap();
    assert!(owner.borrow_and_update().via_hook);
    data(&mail, access, Command::Inbox);
    let next = data(&mail, sender, send(id, "two"));
    assert!(owner.has_changed().unwrap());
    let signal = owner.borrow_and_update().clone();
    assert!(!signal.via_hook);
    assert_eq!(json!(signal.batch), next["id"]);
    assert!(matches!(hook(Rearm), Answer::Once(_)));
    hook(Finish);
    assert!(!owner.has_changed().unwrap());
}

#[test]
fn recovery_requires_the_original_address_harness_and_workspace() {
    let mail = Mail::default();
    let (id, old, _) = mail.join("a/project".into(), Agent::Claude);
    let (_, sender, _) = mail.join("a/project".into(), Agent::Agy);
    data(&mail, old, join_room("example"));
    data(&mail, sender, send(id, "pending"));
    mail.unregister(&mut mail.members(), id);
    assert!(mail.call(old, Command::Inbox).is_err());
    for (workspace, agent, address) in [
        ("b/project", Agent::Claude, id),
        ("a/project", Agent::Codex, id),
        ("a/project", Agent::Claude, Uuid::new_v4()),
        ("a/project", Agent::Claude, id),
    ] {
        let (new, access, mut signal) = mail.join(workspace.into(), agent);
        {
            let mut members = mail.members();
            members.get_mut(&new).unwrap().address = address;
            mail.restore(&mut members, new, None);
        }
        let matched = workspace == "a/project" && agent == Agent::Claude && address == id;
        assert_eq!(signal.borrow_and_update().batch.is_some(), matched);
        assert_eq!(
            data(&mail, access, Command::Inbox)
                .as_array()
                .unwrap()
                .len(),
            usize::from(matched)
        );
        assert_eq!(
            data(&mail, access, Command::Rooms(None))["joined"] == json!(["example"]),
            matched
        );
        assert!(mail.call(old, Command::Inbox).is_err());
        mail.members().remove(&new);
    }
}

#[tokio::test]
async fn a_transferred_codex_wait_cannot_displace_a_newer_turn() {
    use codex::Event::*;
    let old = Mail::default();
    let (_, sender, _) = old.join("w".into(), Agent::Claude);
    let (id, (_, key, native), _) = old.join("w".into(), Agent::Codex);
    let turn = Uuid::new_v4();
    let Answer::Turn(wait) = old.codex(key, native, turn, Start) else {
        panic!()
    };
    let snapshot = handover::MailboxSnapshot::parse(&old.freeze().await.unwrap()).unwrap();
    old.finish_transfer(true);
    assert!(wait.await.is_err());
    let new = Mail::default();
    snapshot.restore_test_runs(&new);
    let Answer::Turn(resumed) = new.codex(key, native, turn, Resume) else {
        panic!()
    };
    data(&new, sender, send(id, "after transfer"));
    resumed.await.unwrap();
    assert!(new.members()[&id].signal.borrow().via_hook);
    let next = Uuid::new_v4();
    let Answer::Turn(wait) = new.codex(key, native, next, Start) else {
        panic!()
    };
    assert!(matches!(
        new.codex(key, native, turn, Resume),
        Answer::Once(Value::Null)
    ));
    data(&new, sender, send(id, "new turn"));
    wait.await.unwrap();
}

#[tokio::test]
async fn a_reattached_owner_withdraws_a_notice_drained_during_the_move() {
    use tokio_tungstenite::tungstenite::protocol::Role;
    let mail = Mail::default();
    let (_, sender, _) = mail.join("w".into(), Agent::Claude);
    let (id, access, rx) = mail.join("w".into(), Agent::Codex);
    data(&mail, sender, send(id, "before transfer"));
    let seen = rx.borrow().batch.unwrap();
    let Answer::Drained(mut completion, _) =
        mail.call(access, Command::Ack(seen.to_string())).unwrap()
    else {
        panic!()
    };
    let (writer, reader) = tokio::io::duplex(1024);
    let mut reader = WebSocketStream::from_raw_socket(reader, Role::Client, None).await;
    let mut writer = WebSocketStream::from_raw_socket(writer, Role::Server, None).await;
    let task = tokio::spawn(async move { stream_events(&mut writer, rx, true, Some(seen)).await });
    let event = timeout(Duration::from_secs(2), reader.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        event,
        Message::text(serde_json::to_string(&Response::Withdraw(access.2)).unwrap())
    );
    assert!(write(&mut reader, Response::Settled).await);
    timeout(Duration::from_secs(2), completion.changed())
        .await
        .unwrap()
        .unwrap();
    mail.members().remove(&id);
    assert_eq!(task.await.unwrap(), None);
}

#[tokio::test]
async fn holds_survive_a_snapshot_and_only_the_last_leave_wakes_the_codex_waiter() {
    use holds::{Action::*, Kind::*};
    let old = Mail::default();
    let (_, sender, _) = old.join("w".into(), Agent::Claude);
    let (id, access @ (agent, key, native), _) = old.join("w".into(), Agent::Codex);
    for (name, kind) in [("q", Question), ("p", Permission)] {
        old.hold(
            agent,
            native,
            key,
            Enter {
                id: name.into(),
                kind,
            },
        )
        .unwrap();
    }
    assert!(old.hold(agent, native, Uuid::new_v4(), ClearAll).is_err());
    let wire = old.freeze().await.unwrap();
    let mut legacy: Value = serde_json::from_str(&wire).unwrap();
    for run in legacy["runs"].as_object_mut().unwrap().values_mut() {
        run.as_object_mut().unwrap().remove("holds");
        run["signal"].as_object_mut().unwrap().remove("held");
    }
    let prior = Mail::default();
    handover::MailboxSnapshot::parse(&legacy.to_string())
        .unwrap()
        .restore_test_runs(&prior);
    assert!(prior.members()[&id].holds.is_empty());
    let mail = Mail::default();
    handover::MailboxSnapshot::parse(&wire)
        .unwrap()
        .restore_test_runs(&mail);
    let turn = Uuid::new_v4();
    let Answer::Turn(mut wake) = mail.codex(key, native, turn, codex::Event::Start) else {
        panic!()
    };
    let hold = |action| mail.hold(agent, native, key, action).unwrap();
    data(&mail, sender, send(id, "first"));
    data(&mail, sender, send(id, "second"));
    assert_eq!(
        data(&mail, access, Command::Inbox)
            .as_array()
            .unwrap()
            .len(),
        2
    );
    hold(Leave { id: "p".into() });
    hold(Leave { id: "p".into() });
    assert!(matches!(
        wake.try_recv(),
        Err(oneshot::error::TryRecvError::Empty)
    ));
    hold(Leave { id: "q".into() });
    wake.try_recv().unwrap();
    assert!(mail.members()[&id].signal.borrow().via_hook);
}

#[tokio::test]
async fn a_codex_hold_withdraws_an_existing_notice_and_requeues_once() {
    use tokio_tungstenite::tungstenite::protocol::Role;
    let mail = Mail::default();
    let (_, sender, _) = mail.join("w".into(), Agent::Claude);
    let (id, (agent, key, native), rx) = mail.join("w".into(), Agent::Codex);
    let (writer, reader) = tokio::io::duplex(1024);
    let mut reader = WebSocketStream::from_raw_socket(reader, Role::Client, None).await;
    let mut writer = WebSocketStream::from_raw_socket(writer, Role::Server, None).await;
    let task = tokio::spawn(async move { events(&mut writer, rx, true).await });
    let hold = |action| mail.hold(agent, native, key, action).unwrap();
    let enter = || holds::Action::Enter {
        id: "question".into(),
        kind: holds::Kind::UserInput,
    };
    let expected = |response| Message::text(serde_json::to_string(&response).unwrap());
    let queue = expected(Response::Queue(native));

    hold(enter());
    hold(holds::Action::ClearAll);
    assert!(
        timeout(Duration::from_millis(40), reader.next())
            .await
            .is_err()
    );
    data(&mail, sender, send(id, "one"));
    assert_eq!(
        timeout(Duration::from_secs(2), reader.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        queue
    );
    let Answer::Drained(mut done, _) = hold(enter()) else {
        panic!()
    };
    assert_eq!(
        timeout(Duration::from_secs(2), reader.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        expected(Response::Withdraw(native))
    );
    assert!(write(&mut reader, Response::Settled).await);
    timeout(Duration::from_secs(2), done.changed())
        .await
        .unwrap()
        .unwrap();
    data(&mail, sender, send(id, "two"));
    data(&mail, sender, send(id, "three"));
    assert!(
        timeout(Duration::from_millis(40), reader.next())
            .await
            .is_err()
    );
    hold(holds::Action::ClearAll);
    hold(holds::Action::ClearAll);
    assert_eq!(
        timeout(Duration::from_secs(2), reader.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        queue
    );
    assert!(
        timeout(Duration::from_millis(40), reader.next())
            .await
            .is_err()
    );
    task.abort();
}

#[tokio::test]
async fn only_the_owner_checks_a_hook_end_and_explicit_unregister_still_ends_the_run() {
    use tokio_tungstenite::tungstenite::protocol::Role;
    let mail = Mail::default();
    let (id, access @ (agent, key, native), rx) = mail.join("w".into(), Agent::Codex);
    let (writer, reader) = tokio::io::duplex(1024);
    let mut reader = WebSocketStream::from_raw_socket(reader, Role::Client, None).await;
    let mut writer = WebSocketStream::from_raw_socket(writer, Role::Server, None).await;
    let task = tokio::spawn(async move { events(&mut writer, rx, true).await });
    let expected = |event| Message::text(serde_json::to_string(&event).unwrap());
    for registration in [true, false] {
        // A second daemon can end before the next turn confirms the first
        // recovery. Both end hooks must reach the registration socket.
        for _ in 0..2 {
            data(&mail, access, Command::CheckExit);
            assert_eq!(
                timeout(Duration::from_secs(2), reader.next())
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap(),
                expected(Response::Verify)
            );
        }
        assert_eq!(data(&mail, access, Command::Whoami)["id"], id.to_string());
        if registration {
            let (same, owner, _) = mail
                .register(
                    "w".into(),
                    agent,
                    (Uuid::new_v4(), native),
                    None,
                    None,
                    None,
                )
                .unwrap();
            assert_eq!(id, same);
            assert!(owner.is_none());
        } else {
            mail.codex(key, native, Uuid::new_v4(), codex::Event::Start);
        }
        assert_eq!(
            reader.next().await.unwrap().unwrap(),
            expected(Response::Confirmed)
        );
    }
    data(&mail, access, Command::CheckExit);
    mail.plugin(agent, key, native, None, None).unwrap();
    assert!(mail.call(access, Command::Whoami).is_err());
    timeout(Duration::from_secs(2), task)
        .await
        .unwrap()
        .unwrap();
}
