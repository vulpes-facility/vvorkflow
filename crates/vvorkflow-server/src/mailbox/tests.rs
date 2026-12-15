use super::*;

fn send(id: Uuid, key: &str) -> Command {
    Command::Send {
        target: Target::Agent(id),
        key: key.into(),
        body: "private body".into(),
    }
}

fn data(mail: &Mail, access: Uuid, command: Command) -> Value {
    let Answer::Once(v) = mail.call(access, None, command).unwrap() else {
        panic!("missing answer")
    };
    v
}

#[test]
fn runs_are_private_and_a_new_run_does_not_take_the_old_address() {
    let mail = Mail::default();
    let (first, a, _) = mail.join("one".into(), Agent::Claude);
    let (second, b, _) = mail.join("one".into(), Agent::Claude);
    let (third, c, _) = mail.join("two".into(), Agent::Agy);
    assert_ne!(first, second);
    assert_eq!(
        data(&mail, a, Command::List)["peers"],
        json!([{"agent":"claude","id":second}])
    );
    assert!(mail.call(first, None, Command::List).is_err());
    assert!(mail.call(a, None, send(first, "self")).is_err());
    assert!(mail.call(a, None, send(third, "other")).is_err());
    assert_eq!(data(&mail, c, Command::Inbox), json!([]));
    mail.members().remove(&second);
    let (new, _, _) = mail.join("one".into(), Agent::Claude);
    assert_ne!(new, second);
    assert!(mail.call(b, None, Command::List).is_err());
    assert!(mail.call(a, None, send(second, "gone")).is_err());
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
        target: Target::Reply(id),
        key: "k".into(),
        body: "answer".into(),
    };
    let answer = data(&mail, b, reply());
    assert_eq!(data(&mail, a, Command::Inbox)[0]["reply_to"], json!(id));
    assert_eq!(data(&mail, b, Command::Ack(id))["remaining"], 0);
    assert_eq!(data(&mail, b, reply())["id"], answer["id"]);
    assert_eq!(
        data(&mail, a, send(second, "k")),
        json!({"id":id,"duplicate":true})
    );
    assert_eq!(data(&mail, b, Command::Inbox), json!([]));
    let conflict = Command::Send {
        target: Target::Agent(second),
        key: "k".into(),
        body: "other".into(),
    };
    assert!(mail.call(a, None, conflict).is_err());
}

#[test]
fn codex_uses_only_its_first_subscribed_thread_and_delivers_backlog() {
    let mail = Mail::default();
    let (_, a, _) = mail.join("w".into(), Agent::Claude);
    let (second, b, rx) = mail.join("w".into(), Agent::Codex);
    data(&mail, a, send(second, "before"));
    assert!(rx.borrow().thread.is_none());
    let thread = Uuid::new_v4();
    assert!(mail.call(b, None, Command::List).is_err());
    assert!(mail.call(b, Some(thread), Command::Inbox).is_err());
    mail.call(b, Some(thread), Command::List).unwrap();
    assert_eq!(rx.borrow().thread, Some(thread));
    assert!(rx.borrow().batch.is_some());
    assert!(mail.call(b, Some(Uuid::new_v4()), Command::List).is_err());
    assert!(mail.call(a, Some(thread), Command::List).is_err());
}

#[tokio::test]
async fn notices_coalesce_until_drained_and_do_not_contain_mail() {
    use tokio_tungstenite::tungstenite::protocol::Role;
    let mail = Mail::default();
    let (_, a, _) = mail.join("w".into(), Agent::Claude);
    let (second, b, _) = mail.join("w".into(), Agent::Agy);
    let first = data(&mail, a, send(second, "one"));
    let Answer::Listen(rx) = mail.call(b, None, Command::Listen).unwrap() else {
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
    let next = data(&mail, a, send(second, "two"));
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
    assert!(mail.call(a, None, send(second, "later")).is_err());
    let inbox = data(&mail, b, Command::Inbox);
    assert_eq!(inbox.as_array().unwrap().len(), 8);
    data(
        &mail,
        b,
        Command::Ack(serde_json::from_value(inbox[0]["id"].clone()).unwrap()),
    );
    assert_eq!(data(&mail, a, send(second, "later"))["duplicate"], false);
}

#[test]
fn workbench_history_is_scoped_bounded_and_independent_of_inbox_state() {
    let mail = Mail::default();
    let mut changes = mail.updates();
    let (first, a, _) = mail.join("one".into(), Agent::Claude);
    let (second, b, _) = mail.join("one".into(), Agent::Agy);
    let (_, c, _) = mail.join("two".into(), Agent::Claude);
    assert!(changes.has_changed().unwrap());
    changes.borrow_and_update();
    assert!(mail.call(c, None, send(first, "refused")).is_err());
    assert!(!changes.has_changed().unwrap());
    let sent = data(&mail, a, send(second, "private-key"));
    data(&mail, a, send(second, "private-key"));
    assert!(changes.has_changed().unwrap());
    let view = mail.snapshot("one");
    assert_eq!(view.runs.len(), 2);
    assert_eq!(view.messages.len(), 1);
    let message = &view.messages[0];
    assert_eq!(message.from.id, first.to_string());
    assert_eq!(message.to.id, second.to_string());
    assert_eq!(message.id, sent["id"]);
    assert!(!json!(view).to_string().contains("private-key"));
    assert_eq!(mail.snapshot("two").runs.len(), 1);
    assert!(mail.snapshot("two").messages.is_empty());
    assert_eq!(data(&mail, b, Command::Inbox)[0]["id"], message.id);
    data(&mail, b, Command::Ack(message.id.parse().unwrap()));
    assert_eq!(mail.snapshot("one"), view);
    for n in 0..256 {
        let sent = data(&mail, a, send(second, &n.to_string()));
        data(
            &mail,
            b,
            Command::Ack(serde_json::from_value(sent["id"].clone()).unwrap()),
        );
    }
    let recent = mail.snapshot("one");
    assert_eq!(recent.messages.len(), 256);
    assert!(!recent.messages.contains(message));
}

#[test]
fn codex_hooks_route_each_batch_once_and_rearm_only_after_drain() {
    use codex::Event::*;
    let mail = Mail::default();
    let (_, sender, _) = mail.join("w".into(), Agent::Claude);
    let (key, thread, turn) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let (id, access, owner) = mail
        .register("w".into(), Agent::Codex, Some((key, thread)))
        .unwrap();
    let hook = |event| mail.codex(key, thread, turn, event);
    let ack = |sent: Value| {
        let answer = mail
            .call(
                access,
                Some(thread),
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
    mail.call(access, Some(thread), Command::Inbox).unwrap();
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
    let (key, thread) = (Uuid::new_v4(), Uuid::new_v4());
    let (id, access, mut owner) = mail
        .register("w".into(), Agent::Codex, Some((key, thread)))
        .unwrap();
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
    mail.call(access, Some(thread), Command::Ack(batch.batch.unwrap()))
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
    let (key, thread, turn) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let (id, access, owner) = mail
        .register("w".into(), Agent::Codex, Some((key, thread)))
        .unwrap();
    let hook = |event| mail.codex(key, thread, turn, event);
    let Answer::Turn(mut first) = hook(Start) else {
        panic!()
    };
    data(&mail, sender, send(id, "first"));
    first.try_recv().unwrap();
    let ack = || {
        let message = owner.borrow().batch.unwrap();
        mail.call(access, Some(thread), Command::Ack(message))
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
    let thread = Uuid::new_v4();
    let (id, b, rx) = mail
        .register("w".into(), Agent::Codex, Some((Uuid::new_v4(), thread)))
        .unwrap();
    let (writer, reader) = tokio::io::duplex(1024);
    let mut reader = WebSocketStream::from_raw_socket(reader, Role::Client, None).await;
    let mut writer = WebSocketStream::from_raw_socket(writer, Role::Server, None).await;
    let task = tokio::spawn(async move { events(&mut writer, rx, true).await });
    let mut first = Some(data(&mail, a, send(id, "one-0")));
    for batch in 0..6 {
        let one = first.take().unwrap();
        let two = data(&mail, a, send(id, &format!("two-{batch}")));
        let expected = |reply| Message::text(serde_json::to_string(&reply).unwrap());
        let event = timeout(Duration::from_secs(2), reader.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(event, expected(Response::Queue(thread)));
        mail.call(b, Some(thread), Command::Inbox).unwrap();
        let mut completion = None;
        for (index, letter) in [one, two].iter().enumerate() {
            let ack = Command::Ack(serde_json::from_value(letter["id"].clone()).unwrap());
            let answer = mail.call(b, Some(thread), ack).unwrap();
            if index == 0 {
                assert!(matches!(answer, Answer::Once(_)));
                assert!(
                    timeout(Duration::from_millis(10), reader.next())
                        .await
                        .is_err()
                );
            } else if let Answer::Drained(wait) = answer {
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
    let thread = Uuid::new_v4();
    mail.call(access, Some(thread), Command::List).unwrap();
    let delivery = data(&mail, sender, send(id, "fast"));
    let ack = Command::Ack(serde_json::from_value(delivery["id"].clone()).unwrap());
    let Answer::Drained(mut completion) = mail.call(access, Some(thread), ack).unwrap() else {
        panic!("the launcher must resolve the pending queue operation");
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
