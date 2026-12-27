use super::*;
use std::net::SocketAddr;
use tokio_tungstenite::tungstenite::protocol::Role;
use vvorkflow_protocol::locks;

#[tokio::test]
async fn mismatched_keys_and_self_connections_publish_nothing() {
    for same_engine in [false, true] {
        let a = Mail::default();
        let b = Mail::default();
        let other = if same_engine { &a } else { &b };
        let (left, right) = tokio::io::duplex(4096);
        let client = WebSocketStream::from_raw_socket(left, Role::Client, None).await;
        let server = WebSocketStream::from_raw_socket(right, Role::Server, None).await;
        let key = if same_engine { [1; 32] } else { [2; 32] };
        let (outgoing, incoming) = tokio::join!(
            Link::open(&a, client, &[1; 32], Some(Uuid::new_v4()), None),
            Link::open(other, server, &key, None, None)
        );
        assert!(outgoing.is_err() && incoming.is_err());
        assert!(a.peers.routes().live.is_empty() && b.peers.routes().live.is_empty());
    }
}

fn delivery(queued: Option<Queued>) -> Outgoing {
    match queued {
        Some(Queued::Deliver(out)) => *out,
        _ => panic!("expected a delivery"),
    }
}

fn route(mail: &Mail, peer: Uuid) -> Link<'_> {
    let id = Uuid::new_v4();
    let (tx, outgoing) = mpsc::channel(1);
    mail.peers.routes().live.insert(
        id,
        Route {
            destination: None,
            ready: true,
            address: None,
            engine: Uuid::new_v4(),
            platform: "windows".into(),
            machine: Some("build-pc".into()),
            owner: None,
            acks: true,
            tx,
            replaced: VecDeque::new(),
            runs: HashMap::from([(
                peer,
                Run {
                    address: None,
                    rooms: rooms::Rooms::from([("test".into(), Default::default())]),
                    agent: Agent::Claude,
                    workspace: "other".into(),
                },
            )]),
        },
    );
    Link { mail, id, outgoing }
}

#[tokio::test]
async fn lost_receipt_after_ack_retries_the_same_id_without_waking_twice() {
    let a = Mail::default();
    let b = Mail::default();
    let (from, access, _) = a.join("first".into(), Agent::Claude);
    let (to, reader, mut signal) = b.join("other".into(), Agent::Claude);
    let send = |to: Uuid| {
        a.call(
            access,
            Command::Send {
                target: Target::Agent(to.to_string()),
                key: "review".into(),
                body: "ready".into(),
            },
        )
    };
    let mut left = route(&a, to);
    let right = route(&b, from);
    let Ok(Answer::Forward(rx)) = send(to) else {
        panic!()
    };
    let out = delivery(left.outgoing.recv().await);
    let id = out.letter.id;
    assert!(matches!(
        right.deliver(to, out.letter),
        Ok(Delivery::Accepted)
    ));
    assert_eq!(signal.borrow_and_update().batch, Some(id));
    b.call(reader, Command::Ack(id.to_string())).unwrap();
    assert_eq!(signal.borrow_and_update().batch, None);
    drop(out.reply);
    drop(left);
    drop(right);
    assert!(rx.await.is_err());
    let mut left = route(&a, to);
    let right = route(&b, from);
    let replacement = Uuid::new_v4();
    let _new = route(&a, replacement);
    assert!(send(replacement).is_err());
    let Ok(Answer::Forward(rx)) = send(to) else {
        panic!()
    };
    let out = delivery(left.outgoing.recv().await);
    assert_eq!(out.letter.id, id);
    let result = right.deliver(to, out.letter.clone()).unwrap();
    left.finish(out, result);
    assert_eq!(
        rx.await.unwrap().unwrap(),
        json!({"id":id,"duplicate":true})
    );
    assert!(!signal.has_changed().unwrap());
    assert!(b.members()[&to].pending.is_empty());
}

#[tokio::test]
async fn only_a_confirmed_remote_dm_adds_its_public_address_to_contacts() {
    for result in [
        Delivery::Full,
        Delivery::Gone,
        Delivery::Accepted,
        Delivery::Duplicate,
    ] {
        let mail = Mail::default();
        let (viewer, access, _) = mail.join("viewer".into(), Agent::Codex);
        let (run, address) = (Uuid::new_v4(), Uuid::new_v4());
        let mut link = route(&mail, run);
        mail.peers
            .routes()
            .live
            .get_mut(&link.id)
            .unwrap()
            .runs
            .get_mut(&run)
            .unwrap()
            .address = Some(address);
        mail.call(
            access,
            Command::Subscribe {
                topic: "agent.offline".into(),
                enabled: true,
            },
        )
        .unwrap();
        let send = || Command::Send {
            target: Target::Agent(address.to_string()),
            key: "review".into(),
            body: "ready".into(),
        };
        let Ok(Answer::Forward(rx)) = mail.call(access, send()) else {
            panic!()
        };
        let out = delivery(link.outgoing.recv().await);
        let partners = || json!(mail.members()[&viewer].subscriptions)["partners"].clone();
        assert_eq!(partners(), json!([]));
        let accepted = matches!(result, Delivery::Accepted | Delivery::Duplicate);
        link.finish(out, result);
        assert_eq!(rx.await.unwrap().is_ok(), accepted);
        if accepted {
            assert_eq!(partners(), json!([address]));
            let next = Uuid::new_v4();
            mail.members()
                .get_mut(&viewer)
                .unwrap()
                .subscriptions
                .partner(next);
            assert!(matches!(mail.call(access, send()), Ok(Answer::Once(_))));
            assert_eq!(partners(), json!([address, next]));
        }
        publish(&link, HashMap::new());
        assert_eq!(
            departures(&mail, viewer),
            if accepted { vec![address] } else { vec![] }
        );
    }
}

#[tokio::test]
async fn a_confirmed_remote_room_reply_does_not_add_a_dm_partner() {
    let mail = Mail::default();
    let (viewer, access, _) = mail.join("viewer".into(), Agent::Codex);
    let from = Uuid::new_v4();
    let mut link = route(&mail, from);
    mail.call(
        access,
        Command::Join {
            room: "test".into(),
            description: None,
        },
    )
    .unwrap();
    let id = Uuid::new_v4();
    let letter = Letter {
        muted: false,
        sender_run: None,
        room: Some("test".into()),
        broadcast: true,
        from,
        id,
        reply_to: None,
        body: "question".into(),
        group: None,
    };
    assert!(matches!(
        link.deliver(viewer, letter),
        Ok(Delivery::Accepted)
    ));
    let reply = Command::Send {
        target: Target::RoomReply(id.to_string()),
        key: "reply".into(),
        body: "answer".into(),
    };
    let Ok(Answer::Forward(rx)) = mail.call(access, reply) else {
        panic!()
    };
    let out = delivery(link.outgoing.recv().await);
    link.finish(out, Delivery::Accepted);
    assert!(rx.await.unwrap().is_ok());
    assert_eq!(
        json!(mail.members()[&viewer].subscriptions)["partners"],
        json!([])
    );
}

#[tokio::test]
async fn a_peer_acknowledgment_reaches_the_history_of_the_sender() {
    let root = tempfile::tempdir().unwrap();
    let clock: history::Clock = Arc::new(|| 1_800_000_000_000);
    let engine = |name: &str| Mail::at(root.path().join(name), clock.clone());
    let (a, b) = (engine("a"), engine("b"));
    let (from, access, _) = a.join("first".into(), Agent::Claude);
    let (to, reader, _) = b.join("other".into(), Agent::Claude);
    let mut left = route(&a, to);
    let mut right = route(&b, from);
    let send = Command::Send {
        target: Target::Agent(to.to_string()),
        key: "review".into(),
        body: "ready".into(),
    };
    let Ok(Answer::Forward(_receipt)) = a.call(access, send) else {
        panic!()
    };
    let pending = a.history.ledger(from);
    assert_eq!(
        pending.entries[0].to[0].delivery,
        history::Delivery::Pending
    );
    let out = delivery(left.outgoing.recv().await);
    let id = out.letter.id;
    let result = right.deliver(to, out.letter.clone()).unwrap();
    left.finish(out, result);
    let sent = a.history.ledger(from);
    assert_eq!(sent.entries[0].to[0].delivery, history::Delivery::Accepted);
    b.call(reader, Command::Ack(id.to_string())).unwrap();
    let Some(Queued::Acknowledged {
        to: sender,
        from: recipient,
        id: acked,
    }) = right.outgoing.recv().await
    else {
        panic!()
    };
    assert_eq!((sender, recipient, acked), (from, to, id));
    assert!(b.history.ledger(to).entries[0].to[0].acked_ms.is_some());
    left.acknowledged(sender, recipient, acked);
    assert!(a.history.ledger(from).entries[0].to[0].acked_ms.is_some());
}

// A peer that refuses a letter is a failed delivery, and the audit of the
// sender shows it.
#[tokio::test]
async fn a_failed_peer_receipt_changes_the_audit_of_the_sender() {
    let root = tempfile::tempdir().unwrap();
    let clock: history::Clock = Arc::new(|| 1_800_000_000_000);
    let a = Mail::at(root.path().join("a"), clock);
    let (from, access, _) = a.join("first".into(), Agent::Claude);
    let to = Uuid::new_v4();
    let mut left = route(&a, to);
    let send = Command::Send {
        target: Target::Agent(to.to_string()),
        key: "review".into(),
        body: "ready".into(),
    };
    let Ok(Answer::Forward(_receipt)) = a.call(access, send) else {
        panic!()
    };
    let out = delivery(left.outgoing.recv().await);
    a.history.flush();
    let mut changes = a.updates();
    changes.borrow_and_update();
    left.finish(out, Delivery::Full);
    a.history.flush();
    assert!(changes.has_changed().unwrap());
    let sent = a.history.ledger(from);
    assert_eq!(sent.entries[0].to[0].delivery, history::Delivery::Full);
}

// The receiving engine keeps a room send of a peer as one entry too. Only
// the peer packet carries the group, never the inbox of an agent.
#[tokio::test]
async fn a_peer_room_send_is_one_entry_on_the_receiving_engine() {
    let root = tempfile::tempdir().unwrap();
    let clock: history::Clock = Arc::new(|| 1_800_000_000_000);
    let b = Mail::at(root.path().join("b"), clock);
    let (first, reader, _) = b.join("two".into(), Agent::Codex);
    let (second, other, _) = b.join("three".into(), Agent::Agy);
    for access in [reader, other] {
        let join = Command::Join {
            room: "test".into(),
            description: None,
        };
        b.call(access, join).unwrap();
    }
    let (from, group) = (Uuid::new_v4(), Uuid::new_v4());
    let (left, right) = tokio::io::duplex(65536);
    let client = WebSocketStream::from_raw_socket(left, Role::Client, None).await;
    let server = WebSocketStream::from_raw_socket(right, Role::Server, None).await;
    let (tx, rx) = tokio::join!(
        wire::Channel::open(client, &[1; 32], true),
        wire::Channel::open(server, &[1; 32], false)
    );
    let mut tx = tx.unwrap();
    let link = route(&b, from);
    tokio::select! {
        result = link.exchange(rx.unwrap(), None) => panic!("{result:?}"),
        () = async {
            for to in [first, second] {
                let letter = Letter {
                    muted: false,
                    sender_run: None,
                    room: Some("test".into()),
                    broadcast: true,
                    from,
                    id: Uuid::new_v4(),
                    reply_to: None,
                    body: "ship it".into(),
                    group: Some(group),
                };
                let packet = Packet::Deliver { to, group: letter.group, letter };
                let wire = serde_json::to_value(&packet).unwrap();
                assert_eq!(wire["Deliver"]["group"], json!(group));
                assert!(wire["Deliver"]["letter"].get("group").is_none());
                tx.send(&packet).await.unwrap();
                while !matches!(
                    tx.read().await.unwrap(),
                    Packet::Receipt { result: Delivery::Accepted, .. }
                ) {}
            }
        } => {}
    }
    let mut log = b.history.room_log("test");
    let entries: Vec<_> = log.messages().map(|entry| entry.clone()).collect();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].id, group);
    let members: Vec<_> = entries[0].to.iter().map(|r| r.party.id).collect();
    assert_eq!(members.len(), 2);
    assert!(members.contains(&first) && members.contains(&second));
    let Answer::Once(inbox) = b.call(reader, Command::Inbox).unwrap() else {
        panic!()
    };
    assert_eq!(inbox[0]["body"], "ship it");
    assert!(inbox[0].get("group").is_none());
    assert_eq!(
        b.history.ledger(first).entries[0].id.to_string(),
        inbox[0]["id"].as_str().unwrap()
    );
}

#[test]
fn direct_peers_cannot_relay_to_another_engine_or_a_revoked_link() {
    let b = Mail::default();
    let (to, _, _) = b.join("second".into(), Agent::Claude);
    let from = Uuid::new_v4();
    let other = Uuid::new_v4();
    let left = route(&b, from);
    let _right = route(&b, other);
    let runs = b.roster();
    assert_eq!(runs.keys().copied().collect::<Vec<_>>(), [to]);
    let letter = Letter {
        muted: false,
        sender_run: None,
        room: Some("test".into()),
        broadcast: false,
        from,
        id: Uuid::new_v4(),
        reply_to: None,
        body: "hello".into(),
        group: None,
    };
    assert!(matches!(
        left.deliver(other, letter.clone()),
        Ok(Delivery::Gone)
    ));
    // Room mail still requires both members.
    assert!(matches!(
        left.deliver(to, letter.clone()),
        Ok(Delivery::Gone)
    ));
    b.peers.routes().live.remove(&left.id);
    assert!(left.deliver(to, letter).is_err());
    assert!(b.members()[&to].pending.is_empty());
}

#[test]
fn machine_labels_are_optional_and_do_not_include_the_domain() {
    let old: Packet = serde_json::from_value(json!({
        "Hello": {"engine":Uuid::new_v4(), "platform":"windows"}
    }))
    .unwrap();
    assert!(matches!(
        old,
        Packet::Hello {
            machine: None,
            acks: false,
            pings: false,
            ..
        }
    ));
    assert_eq!(
        machine_name("build-pc.office.example").as_deref(),
        Some("build-pc")
    );
    assert!(machine_name("bad/name").is_none());
    assert!(machine_name("a\nb").is_none());
    let mail = Mail::default();
    let _link = route(&mail, Uuid::new_v4());
    let snapshot = mail.snapshot();
    assert_eq!(snapshot.machine, mail.peers.machine);
    let peer = snapshot.runs[0].remote.as_ref().unwrap();
    assert_eq!(peer.machine.as_deref(), Some("build-pc"));
    assert_eq!(peer.workspace, "other");
    // The terminal and the launch of a run stay on its engine.
    assert_eq!(snapshot.runs[0].terminal, None);
    assert_eq!(snapshot.runs[0].launched_by, None);
}

#[tokio::test]
async fn large_room_rosters_arrive_as_one_update() {
    let sender = Mail::default();
    let receiver = Mail::default();
    for run in 0..20 {
        let (id, _, _) = sender.join(format!("work-{run}"), Agent::Claude);
        let mut members = sender.members();
        for number in 0..16 {
            sender
                .change_room(
                    &mut members,
                    id,
                    format!("room-{number}"),
                    Some("x".repeat(256)),
                    false,
                )
                .unwrap();
        }
    }
    assert!(serde_json::to_vec(&sender.roster()).unwrap().len() > 65535);
    let (left, right) = tokio::io::duplex(4096);
    let client = WebSocketStream::from_raw_socket(left, Role::Client, None).await;
    let server = WebSocketStream::from_raw_socket(right, Role::Server, None).await;
    let (tx, rx) = tokio::join!(
        wire::Channel::open(client, &[1; 32], true),
        wire::Channel::open(server, &[1; 32], false)
    );
    let mut tx = tx.unwrap();
    let link = route(&receiver, Uuid::new_v4());
    let (ready, mut observed) = watch::channel(false);
    tokio::select! {
        result = link.exchange(rx.unwrap(), Some(&ready)) => panic!("{result:?}"),
        _ = async {
            tx.send_roster(sender.roster()).await.unwrap();
            observed.changed().await.unwrap();
            let snapshot = receiver.snapshot();
            assert_eq!(snapshot.runs.len(), 20);
            let rooms = snapshot.rooms.unwrap();
            assert_eq!(rooms.len(), 16);
            assert!(rooms.iter().all(|room| room.members.len() == 20));
        } => {}
    }
}

type Accepted<'a> = Result<(Link<'a>, wire::Channel<tokio::io::DuplexStream>), ()>;

// Play the remote engine of a paired device: authenticate and greet.
async fn try_accept_engine(
    mail: &Mail,
    engine: Uuid,
    saved: SocketAddr,
) -> (Accepted<'_>, wire::Channel<tokio::io::DuplexStream>) {
    greet_engine(mail, engine, saved, false).await
}

// Play the remote engine of a paired device, which takes pings or not.
async fn greet_engine(
    mail: &Mail,
    engine: Uuid,
    saved: SocketAddr,
    pings: bool,
) -> (Accepted<'_>, wire::Channel<tokio::io::DuplexStream>) {
    let (left, right) = tokio::io::duplex(65536);
    let client = WebSocketStream::from_raw_socket(left, Role::Client, None).await;
    let server = WebSocketStream::from_raw_socket(right, Role::Server, None).await;
    let remote = async {
        let mut channel = wire::Channel::open(client, &[1; 32], true).await.unwrap();
        let hello = Packet::Hello {
            engine,
            platform: "macos".into(),
            machine: None,
            acks: true,
            pings,
        };
        channel.send(&hello).await.unwrap();
        assert!(matches!(
            channel.read().await.unwrap(),
            Packet::Hello { .. }
        ));
        channel
    };
    tokio::join!(
        Link::open(
            mail,
            server,
            &[1; 32],
            None,
            Some(DirectAddress::try_from(saved).unwrap())
        ),
        remote
    )
}

async fn accept_engine(
    mail: &Mail,
    engine: Uuid,
    saved: SocketAddr,
) -> (
    Link<'_>,
    wire::Channel<tokio::io::DuplexStream>,
    wire::Channel<tokio::io::DuplexStream>,
) {
    let (local, remote) = try_accept_engine(mail, engine, saved).await;
    let (link, channel) = local.unwrap();
    (link, channel, remote)
}

fn watch_agents(mail: &Mail) -> Uuid {
    let (id, access, _) = mail.join("viewer".into(), Agent::Codex);
    // Each visible agent: the remote runs are no contacts of the viewer.
    mail.call(
        access,
        Command::SubscribeScoped {
            topic: "agent.*".into(),
            scopes: vec![subscriptions::Scope::All],
            enabled: true,
        },
    )
    .unwrap();
    id
}

fn departures(mail: &Mail, viewer: Uuid) -> Vec<Uuid> {
    let changes = serde_json::to_value(&mail.members()[&viewer].changes).unwrap();
    changes
        .as_array()
        .unwrap()
        .iter()
        .map(|change| {
            assert_eq!(change["event"], "agent.offline");
            serde_json::from_value(change["agent"].clone()).unwrap()
        })
        .collect()
}

fn publish(link: &Link<'_>, runs: HashMap<Uuid, Run>) {
    link.mail.peers.routes().publish(link.id, runs).unwrap();
    link.mail.merge_descriptions(&rooms::Rooms::new());
}

#[tokio::test(start_paused = true)]
async fn a_roster_published_during_a_presence_read_cannot_hide_a_scoped_arrival() {
    let mail = Mail::default();
    let (viewer, access, _) = mail.join("viewer".into(), Agent::Codex);
    let lost = Uuid::new_v4();
    drop(route(&mail, lost));
    let live = Uuid::new_v4();
    let link = route(&mail, live);
    mail.call(
        access,
        Command::SubscribeScoped {
            topic: "agent.online".into(),
            scopes: vec![subscriptions::Scope::Workspace("other".into())],
            enabled: true,
        },
    )
    .unwrap();

    let remote = Mail::default();
    let (arrival, _, _) = remote.join("other".into(), Agent::Claude);
    let mut roster = remote.roster();
    // Try to publish after the last live run, before reading lost addresses.
    let mut visited = Vec::new();
    let grace = mail.peers.visit_presence(|address, _, _| {
        visited.push(address);
        if let Ok(mut routes) = mail.peers.routes.try_lock() {
            routes
                .publish(link.id, std::mem::take(&mut roster))
                .unwrap();
        }
    });
    assert_eq!(visited, [live]);
    assert_eq!(grace.into_iter().collect::<Vec<_>>(), [lost]);
    assert!(roster.contains_key(&arrival));
    publish(&link, roster);
    mail.refresh_subscriptions(&mut mail.members(), None);
    let changes = json!(mail.members()[&viewer].changes);
    assert_eq!(changes.as_array().unwrap().len(), 1);
    assert_eq!(changes[0]["event"], "agent.online");
    assert_eq!(changes[0]["agent"], json!(arrival));
}

#[tokio::test(start_paused = true)]
async fn a_missing_run_leaves_only_with_the_complete_roster_after_a_drop() {
    let mail = Mail::default();
    let remote = Mail::default();
    let (a, _, _) = remote.join("a".into(), Agent::Claude);
    let (b, _, _) = remote.join("b".into(), Agent::Claude);
    let saved = "127.0.0.1:7879".parse().unwrap();
    let (old, _, _) = accept_engine(&mail, Uuid::new_v4(), saved).await;
    publish(&old, remote.roster());
    let viewer = watch_agents(&mail);
    drop(old);
    assert!(mail.peers.visible_runs().is_empty());
    assert!(mail.peers.describe(a).is_none());
    assert!(departures(&mail, viewer).is_empty());

    tokio::time::advance(Duration::from_secs(59)).await;
    let (link, channel, mut peer) = accept_engine(&mail, Uuid::new_v4(), saved).await;
    remote.unregister(&mut remote.members(), b);
    let (ready, mut complete) = watch::channel(false);
    tokio::select! {
        biased;
        result = link.exchange(channel, Some(&ready)) => panic!("{result:?}"),
        () = async {
            peer.send(&Packet::RosterPart(remote.roster())).await.unwrap();
            tokio::task::yield_now().await;
            assert!(departures(&mail, viewer).is_empty());
            assert!(mail.peers.visible_runs().is_empty());
            peer.send(&Packet::Roster(HashMap::new())).await.unwrap();
            complete.changed().await.unwrap();
            assert_eq!(departures(&mail, viewer), [b]);
            assert!(mail.peers.describe(a).is_some());
        } => {}
    }
}

/// A link to an engine that takes pings and then goes silent, as a laptop
/// that sleeps does, sends one ping after half of [`SILENT`], and ends after
/// all of it.
#[tokio::test(start_paused = true)]
async fn a_silent_link_ends_after_a_ping() {
    let mail = Mail::default();
    let saved: SocketAddr = "127.0.0.1:4100".parse().unwrap();
    let (local, mut remote) = greet_engine(&mail, Uuid::new_v4(), saved, true).await;
    let (link, channel) = local.unwrap();
    // The complete roster ends the first deadline of the link.
    remote.send_roster(HashMap::new()).await.unwrap();
    let start = Instant::now();
    // The other engine reads nothing more.
    let ended = timeout(2 * SILENT, link.exchange(channel, None)).await;
    assert_eq!(ended, Ok(Err(())));
    assert!(start.elapsed() >= SILENT, "{:?}", start.elapsed());
    drop(remote);
}

/// A link to an engine that reads, and so answers each ping, stays while
/// nothing else moves on it; an earlier engine gets no ping.
#[tokio::test(start_paused = true)]
async fn a_quiet_link_that_answers_pings_stays() {
    for pings in [true, false] {
        let mail = Mail::default();
        let saved: SocketAddr = "127.0.0.1:4100".parse().unwrap();
        let (local, mut remote) = greet_engine(&mail, Uuid::new_v4(), saved, pings).await;
        let (link, mut channel) = local.unwrap();
        // An earlier engine ends a link that gets a ping: it gets none.
        assert_eq!(channel.keep_alive().await.unwrap().is_some(), pings);
        remote.send_roster(HashMap::new()).await.unwrap();
        let reading = async {
            loop {
                remote.read().await.unwrap();
            }
        };
        tokio::select! {
            ended = link.exchange(channel, None) => panic!("the link ended: {ended:?}"),
            () = reading => {}
            () = tokio::time::sleep(4 * SILENT) => {}
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_lost_peer_expires_after_sixty_seconds_without_a_packet() {
    let mail = Mail::default();
    let (run, public) = (Uuid::new_v4(), Uuid::new_v4());
    let link = route(&mail, run);
    mail.peers
        .routes()
        .live
        .get_mut(&link.id)
        .unwrap()
        .runs
        .get_mut(&run)
        .unwrap()
        .address = Some(public);
    let viewer = watch_agents(&mail);
    let timer = mail.expire_presence();
    tokio::pin!(timer);
    tokio::select! {
        biased;
        () = &mut timer => panic!("no lost peer yet"),
        () = tokio::task::yield_now() => {}
    }
    drop(link);
    assert!(timeout(Duration::from_secs(59), &mut timer).await.is_err());
    assert!(departures(&mail, viewer).is_empty());
    timeout(Duration::from_secs(1), timer).await.unwrap();
    assert_eq!(departures(&mail, viewer), [public]);
    assert!(mail.peers.visit_presence(|_, _, _| {}).is_empty());
}

#[tokio::test(start_paused = true)]
async fn restored_presence_wakes_an_idle_timer_and_can_shorten_an_existing_wait() {
    for already_waiting in [false, true] {
        let old = Mail::default();
        let run = Uuid::new_v4();
        drop(route(&old, run));
        tokio::time::advance(Duration::from_secs(50)).await;
        let next = Mail::default();
        let other = Uuid::new_v4();
        if already_waiting {
            drop(route(&next, other));
        }
        let timer = next.expire_presence();
        tokio::pin!(timer);
        tokio::select! {
            biased;
            () = &mut timer => panic!("no run is due yet"),
            () = tokio::task::yield_now() => {}
        }

        next.peers.restore_presence(old.peers.transfer_presence());
        let viewer = watch_agents(&next);
        let start = Instant::now();
        timeout(Duration::from_secs(11), timer).await.unwrap();
        assert_eq!(start.elapsed(), Duration::from_secs(10));
        assert_eq!(departures(&next, viewer), [run]);
        assert_eq!(
            next.peers.visit_presence(|_, _, _| {}).contains(&other),
            already_waiting
        );
    }
}

#[tokio::test(start_paused = true)]
async fn a_new_engine_without_a_return_address_only_settles_matching_runs() {
    let mail = Mail::default();
    let remote = Mail::default();
    let (back, _, _) = remote.join("back".into(), Agent::Claude);
    let (missing, _, _) = remote.join("missing".into(), Agent::Claude);
    let old = route(&mail, back);
    publish(&old, remote.roster());
    let viewer = watch_agents(&mail);
    drop(old);
    let start = Instant::now();
    tokio::time::advance(Duration::from_secs(15)).await;

    remote.unregister(&mut remote.members(), missing);
    let new = route(&mail, back);
    publish(&new, remote.roster());
    assert!(departures(&mail, viewer).is_empty());
    publish(&new, HashMap::new());
    assert_eq!(departures(&mail, viewer), [back]);
    timeout(Duration::from_secs(46), mail.expire_presence())
        .await
        .unwrap();
    assert_eq!(start.elapsed(), Duration::from_secs(60));
    assert_eq!(departures(&mail, viewer), [back, missing]);
}

/// The agent notices of a viewer, in order.
fn notices(mail: &Mail, viewer: Uuid) -> Vec<(String, Uuid)> {
    let changes = serde_json::to_value(&mail.members()[&viewer].changes).unwrap();
    changes
        .as_array()
        .unwrap()
        .iter()
        .map(|change| {
            let event = change["event"].as_str().unwrap().to_owned();
            (
                event,
                serde_json::from_value(change["agent"].clone()).unwrap(),
            )
        })
        .collect()
}

// While the runs of a lost route stay present, a redial of its address comes
// at most ten seconds apart, so a link back within the grace gives no notice.
// After the grace, the backoff applies again, and the run goes and comes back.
#[tokio::test(start_paused = true)]
async fn a_redial_lands_inside_the_grace_and_a_later_link_gives_offline_then_online() {
    let backoff = Duration::from_secs(32);
    for (after, expired) in [(40, false), (61, true)] {
        let mail = Mail::default();
        let remote = Mail::default();
        let (run, _, _) = remote.join("a".into(), Agent::Claude);
        let saved: SocketAddr = "127.0.0.1:7879".parse().unwrap();
        let address = DirectAddress::try_from(saved).unwrap();
        let (old, _, _) = accept_engine(&mail, Uuid::new_v4(), saved).await;
        publish(&old, remote.roster());
        let viewer = watch_agents(&mail);
        assert_eq!(mail.peers.redial_wait(&address, backoff), backoff);
        drop(old);
        assert_eq!(
            mail.peers.redial_wait(&address, backoff),
            recovery::IN_GRACE
        );
        let start = Instant::now();
        if expired {
            mail.expire_presence().await;
            assert_eq!(start.elapsed(), Duration::from_secs(60));
            assert_eq!(mail.peers.redial_wait(&address, backoff), backoff);
        }
        tokio::time::advance(Duration::from_secs(after) - start.elapsed()).await;
        let (again, _, _) = accept_engine(&mail, Uuid::new_v4(), saved).await;
        publish(&again, remote.roster());
        let expected = if expired {
            vec![("agent.offline".into(), run), ("agent.online".into(), run)]
        } else {
            vec![]
        };
        assert_eq!(notices(&mail, viewer), expected, "after {after} s");
    }
}

#[tokio::test(start_paused = true)]
async fn a_reconnection_cancels_only_its_own_deadline() {
    let mail = Mail::default();
    let first = Mail::default();
    let second = Mail::default();
    let (a, _, _) = first.join("a".into(), Agent::Claude);
    let (b, _, _) = second.join("b".into(), Agent::Claude);
    let saved = "127.0.0.1:7879".parse().unwrap();
    let (left, _, _) = accept_engine(&mail, Uuid::new_v4(), saved).await;
    let (right, _, _) =
        accept_engine(&mail, Uuid::new_v4(), "127.0.0.1:7880".parse().unwrap()).await;
    publish(&left, first.roster());
    publish(&right, second.roster());
    let viewer = watch_agents(&mail);
    drop(left);
    tokio::time::advance(Duration::from_secs(10)).await;
    drop(right);
    tokio::time::advance(Duration::from_secs(10)).await;
    let (again, _, _) = accept_engine(&mail, Uuid::new_v4(), saved).await;
    publish(&again, first.roster());
    assert!(departures(&mail, viewer).is_empty());
    drop(again);
    let start = Instant::now();
    mail.expire_presence().await;
    assert_eq!(start.elapsed(), Duration::from_secs(50));
    assert_eq!(departures(&mail, viewer), [b]);
    mail.expire_presence().await;
    assert_eq!(start.elapsed(), Duration::from_secs(60));
    assert_eq!(departures(&mail, viewer), [b, a]);
}

#[tokio::test]
async fn a_half_open_link_and_a_local_handover_preserve_the_runs_for_notices() {
    let mail = Mail::default();
    let remote = Mail::default();
    let (id, _, _) = remote.join("a".into(), Agent::Claude);
    let saved = "127.0.0.1:7879".parse().unwrap();
    let (old, _, _) = accept_engine(&mail, Uuid::new_v4(), saved).await;
    publish(&old, remote.roster());
    let viewer = watch_agents(&mail);
    let (new, _, _) = accept_engine(&mail, Uuid::new_v4(), saved).await;
    drop(old);
    assert!(mail.peers.visible_runs().is_empty());
    mail.refresh_subscriptions(&mut mail.members(), None);
    assert!(departures(&mail, viewer).is_empty());
    publish(&new, remote.roster());
    assert!(departures(&mail, viewer).is_empty());

    let snapshot = handover::MailboxSnapshot::parse(&mail.freeze().await.unwrap()).unwrap();
    let next = Mail::default();
    snapshot.restore_test_runs(&next);
    next.refresh_subscriptions(&mut next.members(), None);
    assert!(next.peers.visible_runs().is_empty());
    assert!(departures(&next, viewer).is_empty());
    let (link, _, _) = accept_engine(&next, Uuid::new_v4(), saved).await;
    publish(&link, remote.roster());
    assert!(departures(&next, viewer).is_empty());
    publish(&link, HashMap::new());
    assert_eq!(departures(&next, viewer), [id]);
    drop(link);
    assert_eq!(departures(&next, viewer), [id]);
}

#[tokio::test]
async fn a_second_link_to_the_same_engine_keeps_the_first_until_its_roster_is_complete() {
    let mail = Mail::default();
    let (_, access, _) = mail.join("local".into(), Agent::Claude);
    let remote = Mail::default();
    let (first, _, _) = remote.join("first".into(), Agent::Codex);
    let saved = "127.0.0.1:7879".parse().unwrap();
    let engine = remote.peers.instance;
    let (mut old, _, _) = accept_engine(&mail, engine, saved).await;
    publish(&old, remote.roster());
    let (link, channel, mut peer) = accept_engine(&mail, engine, saved).await;
    let (ready, mut complete) = watch::channel(false);
    tokio::select! {
        biased;
        result = link.exchange(channel, Some(&ready)) => panic!("{result:?}"),
        () = async {
            remote.unregister(&mut remote.members(), first);
            let (second, _, _) = remote.join("second".into(), Agent::Codex);
            peer.send(&Packet::RosterPart(remote.roster())).await.unwrap();
            tokio::task::yield_now().await;
            let Answer::Once(list) = mail.call(access, Command::List).unwrap() else {
                panic!("missing agent list")
            };
            assert_eq!(list["peers"][0]["id"], json!(first));
            assert!(mail.peers.describe(second).is_none());
            let send = Command::Send {
                target: Target::Agent(first.to_string()),
                key: "before".into(),
                body: "hello".into(),
            };
            let Answer::Forward(receipt) = mail.call(access, send).unwrap() else {
                panic!("missing delivery")
            };
            let out = delivery(old.outgoing.try_recv().ok());
            assert_eq!(out.to, first);
            old.finish(out, Delivery::Accepted);
            assert!(receipt.await.unwrap().is_ok());

            peer.send(&Packet::Roster(HashMap::new())).await.unwrap();
            complete.changed().await.unwrap();
            assert!(old.outgoing.is_closed());
            assert!(mail.peers.describe(first).is_none());
            assert!(mail.peers.describe(second).is_some());
        } => {}
    }
}

#[tokio::test]
async fn both_engines_can_send_when_only_one_has_the_replacement_roster() {
    let a = Mail::default();
    let b = Mail::default();
    // Both engines prefer the dial from the lower instance ID.
    let (a, b) = if a.peers.instance < b.peers.instance {
        (a, b)
    } else {
        (b, a)
    };
    let (alice, left, _) = a.join("first".into(), Agent::Claude);
    let (bob, right, _) = b.join("other".into(), Agent::Codex);
    let worker = |mail: &Mail, address: &str| {
        let saved: DirectAddress = address.parse().unwrap();
        let id = Uuid::new_v4();
        locks::lock(&mail.peers.workers).insert(
            saved.clone(),
            Worker {
                id,
                key: MailKey::Direct(String::new()),
                ready: watch::channel(false).1,
                _stop: oneshot::channel().0,
            },
        );
        (id, saved)
    };
    let (dial_a, to_b) = worker(&a, "127.0.0.1:7879");
    let (dial_b, to_a) = worker(&b, "127.0.0.1:7880");
    // Relay only the bytes from A to B. After the greeting we can hold
    // back A's roster without stopping B from sending its own.
    let connect = async |a_dials: bool| {
        let (socket, peer) = tokio::io::duplex(65536);
        let (mut from_a, back) = tokio::io::split(peer);
        let (input, mut forward) = tokio::io::duplex(65536);
        let (role_a, role_b) = if a_dials {
            (Role::Client, Role::Server)
        } else {
            (Role::Server, Role::Client)
        };
        let first = WebSocketStream::from_raw_socket(socket, role_a, None).await;
        let second =
            WebSocketStream::from_raw_socket(tokio::io::join(input, back), role_b, None).await;
        let mut relay = Box::pin(async move { tokio::io::copy(&mut from_a, &mut forward).await });
        let (first, second) = tokio::select! {
            _ = &mut relay => panic!("closed during greeting"),
            pair = async { tokio::join!(
                Link::open(&a, first, &[1; 32], a_dials.then_some(dial_a), Some(to_b.clone())),
                Link::open(&b, second, &[1; 32], (!a_dials).then_some(dial_b), Some(to_a.clone())),
            ) } => pair,
        };
        (first.unwrap(), second.unwrap(), relay)
    };
    let ((first, tx), (second, rx), relay) = connect(false).await;
    let (one, mut sent) = watch::channel(false);
    let (two, mut received) = watch::channel(false);
    let original = async {
        let _ = tokio::join!(
            first.exchange(tx, Some(&one)),
            second.exchange(rx, Some(&two)),
            relay
        );
    };
    tokio::pin!(original);
    tokio::select! {
        _ = &mut original => panic!("first link closed"),
        _ = tokio::time::sleep(DEADLINE) => panic!("first link did not start"),
        () = async {
            sent.changed().await.unwrap();
            received.changed().await.unwrap();
        } => {}
    }
    let ((outgoing, tx), (incoming, rx), relay) = connect(true).await;
    let (ready, complete) = watch::channel(false);
    let send = |mail: &Mail, access, to: Uuid| {
        let Answer::Once(list) = mail.call(access, Command::List).unwrap() else {
            panic!("missing agent list")
        };
        assert_eq!(list["peers"][0]["id"], json!(to));
        let command = Command::Send {
            target: Target::Agent(to.to_string()),
            key: "during".into(),
            body: "hello".into(),
        };
        let Answer::Forward(receipt) = mail.call(access, command).unwrap() else {
            panic!("missing delivery")
        };
        receipt
    };
    tokio::select! {
        _ = outgoing.exchange(tx, None) => panic!("outgoing link closed"),
        _ = incoming.exchange(rx, Some(&ready)) => panic!("incoming link closed"),
        _ = tokio::time::sleep(DEADLINE) => panic!("mail did not arrive"),
        () = async {
            original.await;
            assert!(!*complete.borrow());
            let receipts = [send(&a, left, bob), send(&b, right, alice)];
            assert_eq!(b.connection_status(false).await.connected, [format!("wss://{to_a}")]);
            tokio::select! {
                _ = relay => panic!("relay closed"),
                () = async {
                    for receipt in receipts {
                        assert_eq!(receipt.await.unwrap().unwrap()["duplicate"], false);
                    }
                    assert!(*complete.borrow());
                    assert_eq!(a.members()[&alice].pending.len(), 1);
                    assert_eq!(b.members()[&bob].pending.len(), 1);
                } => {}
            }
        } => {}
    }
}

#[tokio::test(start_paused = true)]
async fn a_replacement_must_complete_its_own_roster_before_the_deadline() {
    let mail = Mail::default();
    let (_, access, _) = mail.join("local".into(), Agent::Claude);
    let remote = Mail::default();
    let (run, _, _) = remote.join("remote".into(), Agent::Codex);
    let engine = remote.peers.instance;
    let saved = "127.0.0.1:7879".parse().unwrap();
    let (old, channel, mut peer) = accept_engine(&mail, engine, saved).await;
    let (ready, mut complete) = watch::channel(false);
    let original = old.exchange(channel, Some(&ready));
    tokio::pin!(original);
    let ((next, channel, mut other), receipt) = tokio::select! {
        biased;
        _ = &mut original => panic!("an idle link with a roster must stay open"),
        result = async {
            peer.send_roster(remote.roster()).await.unwrap();
            complete.changed().await.unwrap();
            tokio::time::advance(DEADLINE * 2).await;
            let send = Command::Send {
                target: Target::Agent(run.to_string()),
                key: "unanswered".into(),
                body: "hello".into(),
            };
            let Answer::Forward(receipt) = mail.call(access, send).unwrap() else {
                panic!("missing delivery")
            };
            while !matches!(peer.read().await.unwrap(), Packet::Deliver { .. }) {}
            // The replacement opens halfway through the wait for a receipt.
            tokio::time::advance(DEADLINE / 2).await;
            (accept_engine(&mail, engine, saved).await, receipt)
        } => result,
    };
    let replacement = next.exchange(channel, None);
    tokio::pin!(replacement);
    tokio::select! {
        biased;
        _ = &mut replacement => panic!("replacement closed early"),
        () = async {
            assert!(matches!(other.read().await.unwrap(), Packet::Roster(_)));
            assert!(timeout(DEADLINE, original).await.unwrap().is_err());
            assert!(receipt.await.is_err());
            assert!(mail.peers.describe(run).is_some());
            assert_eq!(mail.connection_status(false).await.connected.len(), 1);
            // A partial roster cannot extend the deadline.
            other.send(&Packet::RosterPart(remote.roster())).await.unwrap();
        } => {}
    }
    assert!(
        timeout(DEADLINE * 3 / 4, &mut replacement)
            .await
            .unwrap()
            .is_err()
    );
    assert!(mail.peers.visible_runs().is_empty());
    assert!(mail.connection_status(false).await.connected.is_empty());
    assert!(
        mail.peers
            .visit_presence(|_, _, _| unreachable!())
            .contains(&run)
    );
}

#[tokio::test]
async fn a_pending_link_cannot_restore_a_revoked_or_restarted_peer() {
    for revoke in [true, false] {
        let mail = Arc::new(Mail::default());
        let peer = Mail::default();
        let (inherited, _, _) = peer.join("initial".into(), Agent::Codex);
        let saved = "127.0.0.1:7879".parse().unwrap();
        let engine = peer.peers.instance;
        let (first, _, _) = accept_engine(&mail, engine, saved).await;
        publish(&first, peer.roster());
        let (old, _, _) = accept_engine(&mail, engine, saved).await;
        drop(first);
        // Another dial must not discard the roster this link inherited.
        let (pending, _, _) = accept_engine(&mail, engine, saved).await;
        assert!(mail.peers.describe(inherited).is_some());
        // Its own first roster replaces the inherited runs and keeps
        // the third link pending.
        peer.unregister(&mut peer.members(), inherited);
        let (run, _, _) = peer.join("remote".into(), Agent::Codex);
        publish(&old, peer.roster());
        assert!(!pending.outgoing.is_closed());
        assert!(mail.peers.describe(inherited).is_none());
        assert!(mail.peers.describe(run).is_some());

        let _new = if revoke {
            mail.set_peers(false, Vec::new());
            None
        } else {
            Some(accept_engine(&mail, Uuid::new_v4(), saved).await)
        };
        assert!(old.outgoing.is_closed());
        assert!(mail.peers.describe(run).is_none());
        assert!(
            mail.peers
                .routes()
                .publish(pending.id, peer.roster())
                .is_err()
        );
    }
}

#[tokio::test]
async fn a_restarted_engine_replaces_the_runs_of_its_previous_instance() {
    let mail = Mail::default();
    let (_, access, _) = mail.join("local".into(), Agent::Claude);
    let saved = "192.0.2.7:7879".parse().unwrap();
    // A resumed agent keeps its public address with a new run.
    let agent = Uuid::new_v4();
    let roster = |run| {
        HashMap::from([(
            run,
            Run {
                address: Some(agent),
                rooms: rooms::Rooms::new(),
                agent: Agent::Claude,
                workspace: "remote".into(),
            },
        )])
    };
    // The previous instance never closes its socket: a half-open link.
    let (link, channel, mut previous) = accept_engine(&mail, Uuid::new_v4(), saved).await;
    let (ready, mut arrived) = watch::channel(false);
    let stale = link.exchange(channel, Some(&ready));
    tokio::pin!(stale);
    tokio::select! {
        result = &mut stale => panic!("{result:?}"),
        () = async {
            previous.send_roster(roster(Uuid::new_v4())).await.unwrap();
            arrived.changed().await.unwrap();
        } => {}
    }
    let run = Uuid::new_v4();
    let (link, channel, mut restarted) = accept_engine(&mail, Uuid::new_v4(), saved).await;
    let (ready, mut arrived) = watch::channel(false);
    let live = link.exchange(channel, Some(&ready));
    tokio::pin!(live);
    tokio::select! {
        result = &mut live => panic!("{result:?}"),
        () = async {
            restarted.send_roster(roster(run)).await.unwrap();
            arrived.changed().await.unwrap();
        } => {}
    }
    let send = mail.call(
        access,
        Command::Send {
            target: Target::Agent(agent.to_string()),
            key: "after restart".into(),
            body: "hello".into(),
        },
    );
    let _receipt = match send {
        Ok(Answer::Forward(receipt)) => receipt,
        other => panic!("{:?}", other.err()),
    };
    tokio::select! {
        result = &mut live => panic!("{result:?}"),
        to = async {
            loop {
                if let Packet::Deliver { to, .. } = restarted.read().await.unwrap() {
                    break to;
                }
            }
        } => assert_eq!(to, run),
    }
    // The replaced route took its sender with it, so its link ends too.
    assert!(stale.await.is_err());
    assert_eq!(mail.peers.visible_runs().len(), 1);
}

// An engine outside app management can run next to the desktop engine with
// the same device identity. The newest one keeps the address, and the
// other one cannot take it back while that route lives.
#[tokio::test]
async fn a_replaced_instance_cannot_take_the_address_back_while_its_replacement_lives() {
    let mail = Mail::default();
    let saved = "192.0.2.7:7879".parse().unwrap();
    let (first, second) = (Uuid::new_v4(), Uuid::new_v4());
    let _previous = accept_engine(&mail, first, saved).await;
    let newer = accept_engine(&mail, second, saved).await;
    for _ in 0..2 {
        assert!(try_accept_engine(&mail, first, saved).await.0.is_err());
    }
    // The same instance can still replace a half-open socket of its own.
    let newer_again = accept_engine(&mail, second, saved).await;
    drop(newer);
    assert!(try_accept_engine(&mail, first, saved).await.0.is_err());
    // A failed handover: the replacement ends, and the previous engine takes
    // the address back.
    drop(newer_again);
    assert!(mail.peers.routes().live.is_empty());
    assert!(try_accept_engine(&mail, first, saved).await.0.is_ok());
}

#[tokio::test]
async fn ambiguous_addresses_and_replaced_runs_cannot_redirect_a_send() {
    let mail = Mail::default();
    let (_, access, _) = mail.join("first".into(), Agent::Codex);
    let address = Uuid::new_v4();
    let connect = |id| {
        let link = route(&mail, id);
        mail.peers
            .routes()
            .live
            .get_mut(&link.id)
            .unwrap()
            .runs
            .get_mut(&id)
            .unwrap()
            .address = Some(address);
        link
    };
    let old = Uuid::new_v4();
    let mut original = connect(old);
    let send = |key: &str| {
        mail.call(
            access,
            Command::Send {
                target: Target::Agent(address.to_string()),
                key: key.into(),
                body: "hello".into(),
            },
        )
    };
    let Ok(Answer::Forward(_)) = send("original") else {
        panic!()
    };
    assert_eq!(delivery(original.outgoing.recv().await).to, old);
    let new = Uuid::new_v4();
    let mut replacement = connect(new);
    assert!(matches!(
        send("other"),
        Err("Multiple active runs for this agent.")
    ));
    drop(original);
    assert!(send("original").is_err());
    assert!(replacement.outgoing.try_recv().is_err());
    assert!(matches!(send("new"), Ok(Answer::Forward(_))));
    assert_eq!(delivery(replacement.outgoing.recv().await).to, new);
}

#[tokio::test]
async fn a_peer_retries_an_unconfirmed_delivery_across_a_live_handover() {
    let sender = Mail::default();
    let old = Mail::default();
    let new = Mail::default();
    let (_, access, _) = sender.join("first".into(), Agent::Claude);
    let (to, _, _) = old.join("second".into(), Agent::Claude);
    let send = || {
        sender.call(
            access,
            Command::Send {
                target: Target::Agent(to.to_string()),
                key: "retry".into(),
                body: "during update".into(),
            },
        )
    };
    let saved = "192.0.2.7:7879".parse().unwrap();
    let mut original = None;
    for (mail, retry) in [(&old, false), (&new, true)] {
        let mut outgoing = route(&sender, to);
        let Ok(Answer::Forward(receipt)) = send() else {
            panic!()
        };
        let out = delivery(outgoing.outgoing.recv().await);
        let id = out.letter.id;
        assert_eq!(*original.get_or_insert(id), id);
        let (link, channel, mut peer) = accept_engine(mail, sender.peers.instance, saved).await;
        let exchange = link.exchange(channel, None);
        tokio::pin!(exchange);
        let deliver = async {
            peer.send_roster(sender.roster()).await.unwrap();
            peer.send(&Packet::Deliver {
                to,
                letter: out.letter.clone(),
                group: None,
            })
            .await
            .unwrap();
            loop {
                if let Packet::Receipt {
                    id: received,
                    result,
                } = peer.read().await.unwrap()
                {
                    assert_eq!(received, id);
                    break result;
                }
            }
        };
        let result = tokio::select! {
            result = deliver => result,
            _ = &mut exchange => panic!("peer link closed before receipt"),
            _ = tokio::time::sleep(Duration::from_secs(3)) => panic!("no receipt"),
        };
        if retry {
            assert!(matches!(result, Delivery::Duplicate));
            outgoing.finish(out, result);
            assert_eq!(receipt.await.unwrap().unwrap()["duplicate"], true);
        } else {
            assert!(matches!(result, Delivery::Accepted));
            // The link ends before the receipt reaches the sending engine.
            let snapshot = handover::MailboxSnapshot::parse(&old.freeze().await.unwrap()).unwrap();
            assert!(
                timeout(Duration::from_secs(2), exchange)
                    .await
                    .unwrap()
                    .is_err()
            );
            drop(out);
            assert!(receipt.await.is_err());
            old.finish_transfer(true);
            snapshot.restore_test_runs(&new);
        }
    }
    let members = new.members();
    assert_eq!(members[&to].pending.len(), 1);
    assert_eq!(members[&to].signal.borrow().batch, original);
}
