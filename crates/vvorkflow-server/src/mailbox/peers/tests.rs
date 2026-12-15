use super::*;
use tokio_tungstenite::tungstenite::protocol::Role;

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
        assert!(a.peers.routes().is_empty() && b.peers.routes().is_empty());
    }
}

fn route(mail: &Mail, peer: Uuid) -> Link<'_> {
    let id = Uuid::new_v4();
    let (tx, outgoing) = mpsc::channel(1);
    mail.peers.routes().insert(
        id,
        Route {
            ready: true,
            address: None,
            engine: Uuid::new_v4(),
            platform: "windows".into(),
            owner: None,
            tx,
            runs: HashMap::from([(
                peer,
                Run {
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
    let send = |to| {
        a.call(
            access,
            None,
            Command::Send {
                target: Target::Agent(to),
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
    let out = left.outgoing.recv().await.unwrap();
    let id = out.letter.id;
    assert!(matches!(
        right.deliver(to, out.letter),
        Ok(Delivery::Accepted)
    ));
    assert_eq!(signal.borrow_and_update().batch, Some(id));
    b.call(reader, None, Command::Ack(id)).unwrap();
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
    let out = left.outgoing.recv().await.unwrap();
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

#[test]
fn direct_peers_cannot_relay_to_another_engine_or_a_revoked_link() {
    let b = Mail::default();
    let (to, _, _) = b.join("second".into(), Agent::Claude);
    let from = Uuid::new_v4();
    let other = Uuid::new_v4();
    let left = route(&b, from);
    let _right = route(&b, other);
    let Packet::Roster(runs) = b.roster() else {
        panic!()
    };
    assert_eq!(runs.keys().copied().collect::<Vec<_>>(), [to]);
    let letter = Letter {
        from,
        id: Uuid::new_v4(),
        reply_to: None,
        body: "hello".into(),
    };
    assert!(matches!(
        left.deliver(other, letter.clone()),
        Ok(Delivery::Gone)
    ));
    b.peers.routes().remove(&left.id);
    assert!(left.deliver(to, letter).is_err());
    assert!(b.members()[&to].pending.is_empty());
}
