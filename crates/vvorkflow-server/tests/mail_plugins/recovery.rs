//! Interpose only on a disposable loopback link. No agent command or explicit
//! discovery may help the sender while it waits for a new peer roster.
use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::{sleep, timeout},
};

async fn relay(
    listener: &TcpListener,
    port: u16,
    bytes: Arc<AtomicUsize>,
) -> tokio::task::JoinHandle<()> {
    let (mut front, _) = listener.accept().await.unwrap();
    let mut back = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    tokio::spawn(async move {
        let mut a = [0; 8192];
        let mut b = [0; 8192];
        loop {
            tokio::select! {
                result = front.read(&mut a) => {
                    let Ok(n) = result else { break };
                    if n == 0 || back.write_all(&a[..n]).await.is_err() { break; }
                    bytes.fetch_add(n, Ordering::Relaxed);
                }
                result = back.read(&mut b) => {
                    let Ok(n) = result else { break };
                    if n == 0 || front.write_all(&b[..n]).await.is_err() { break; }
                    bytes.fetch_add(n, Ordering::Relaxed);
                }
            }
        }
    })
}

async fn remote(token: &Token) -> (Terminal, u16) {
    let (listener, port) = remote_listener(token).await;
    let right = Terminal::new("remote", Some(listener)).await;
    let b = Uuid::new_v4().to_string();
    right.hook(&b, "SessionStart");
    execute(right.agent(&b), &["room", "join", "checks"], None);
    (right, port)
}

async fn roster(terminal: &Terminal, count: usize) -> Value {
    let viewer = EngineClient::new(terminal.endpoint.clone(), || panic!("already running"));
    timeout(Duration::from_secs(3), async {
        loop {
            let value = viewer
                .request(Request::ReadMail(ReadMail {}))
                .await
                .unwrap();
            if value["runs"].as_array().unwrap().len() == count {
                break value;
            }
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn a_reconnected_mail_link_does_not_announce_the_same_agents_again() {
    check_presence(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
#[ignore = "Wait for macOS idle sleep with --nocapture, then wake the computer"]
async fn the_same_agents_return_after_idle_sleep_without_notices() {
    check_presence(true).await;
}

async fn check_presence(wait_for_sleep: bool) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let token = Token::new(&Uuid::new_v4().to_string()).unwrap();
    let (remote, port) = remote_listener(&token).await;
    let left = Terminal::new("local", None).await;
    let right = Terminal::new("remote", Some(remote)).await;
    let a = Uuid::new_v4().to_string();
    let b = Uuid::new_v4().to_string();
    left.hook(&a, "SessionStart");
    right.hook(&b, "SessionStart");
    configure_mail(&left.endpoint, vec![(address, token)])
        .await
        .unwrap();
    let connect = || {
        timeout(
            Duration::from_secs(5),
            relay(&listener, port, Arc::default()),
        )
    };
    let link = connect().await.unwrap();
    let agents = [(&left, &a), (&right, &b)];
    for (engine, id) in agents {
        roster(engine, 2).await;
        execute(engine.event(id), &["sub", "agent.*", "--all"], None);
    }

    // The workbench sees the loss on both ends. ReadMail does not dial.
    if wait_for_sleep {
        println!("The link is ready for idle sleep.");
        link.await.unwrap();
    } else {
        link.abort();
        let _ = link.await;
    }
    for (engine, _) in agents {
        roster(engine, 1).await;
    }
    let next = connect().await.unwrap();
    for (engine, id) in agents {
        roster(engine, 2).await;
        assert_eq!(execute(engine.agent(id), &["inbox"], None), json!([]));
    }
    configure_mail(&left.endpoint, vec![]).await.unwrap();
    next.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn idle_engine_recovers_after_loss_and_restart_without_discovery() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let token = Token::new(&Uuid::new_v4().to_string()).unwrap();
    let left = Terminal::new("local", None).await;
    let (right, port) = remote(&token).await;
    let roster = |count| roster(&left, count);
    let a = Uuid::new_v4().to_string();
    let other = Uuid::new_v4().to_string();
    for agent in [&a, &other] {
        left.hook(agent, "SessionStart");
        execute(left.agent(agent), &["room", "join", "checks"], None);
    }
    configure_mail(&left.endpoint, vec![(address, token.clone())])
        .await
        .unwrap();
    let bytes = Arc::new(AtomicUsize::new(0));
    let connect = |port| {
        timeout(
            Duration::from_secs(5),
            relay(&listener, port, bytes.clone()),
        )
    };
    let link = connect(port).await.unwrap();
    let first = roster(3).await;
    let peer = first["runs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["remote"].is_object())
        .unwrap()["id"]
        .as_str()
        .unwrap();
    sleep(Duration::from_millis(150)).await;
    let before = bytes.load(Ordering::Relaxed);
    sleep(Duration::from_millis(5500)).await;
    let delta = bytes.load(Ordering::Relaxed) - before;
    println!("idle_ms=5500 idle_bytes={delta}");
    assert_eq!(delta, 0);
    link.abort();
    let _ = link.await;
    roster(2).await;
    let partial = execute(
        left.agent(&a),
        &["room", "send", "checks", "offline", "--key", "partial"],
        None,
    );
    println!(
        "online_deliveries={} absent_warning={}",
        partial["deliveries"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|v| v["receipt"].is_object())
            .count(),
        partial["deliveries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["to"] == peer && v["error"].is_string())
    );
    // Reject the first retry. The second must come without a list, a listener
    // or another send, even if the remote engine has a new instance ID.
    let retry = timeout(Duration::from_secs(3), listener.accept()).await;
    println!("automatic_retry={}", retry.is_ok());
    drop(retry.unwrap().unwrap());
    let link = connect(port).await.unwrap();
    roster(3).await;
    println!("recovered_after_refusal=true");
    let run = |args: &[&str]| execute(left.agent(&a), args, None);
    let repeated = run(&["room", "send", "checks", "offline", "--key", "partial"]);
    assert!(
        repeated["deliveries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["to"] == peer && v["error"].is_string())
    );
    let fresh = run(&["room", "send", "checks", "online"]);
    assert!(
        fresh["deliveries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["to"] == peer && v["receipt"].is_object())
    );
    println!("retry_kept_absent_target=true new_send_after_recovery=true");
    drop(right);
    link.abort();
    let _ = link.await;
    roster(2).await;
    let (_replacement, new_port) = remote(&token).await;
    let last = connect(new_port).await.unwrap();
    let current = roster(3).await;
    assert!(
        !current["runs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == peer)
    );
    println!("recovered_after_engine_restart=true");
    let delivered = partial["deliveries"].as_array().unwrap();
    assert_eq!(delivered.len(), 2);
    assert!(
        delivered
            .iter()
            .any(|v| v["to"] == peer && v["error"].is_string())
    );
    assert!(delivered.iter().any(|v| v["receipt"].is_object()));
    configure_mail(&left.endpoint, vec![]).await.unwrap();
    last.abort();
    roster(2).await;
    let failure = left
        .agent(&a)
        .args(["dm", "send", peer, "unreachable", "--key", "offline-dm"])
        .output()
        .unwrap();
    assert!(!failure.status.success());
    assert!(String::from_utf8_lossy(&failure.stderr).contains("offline-dm"));
    assert!(
        timeout(Duration::from_millis(700), listener.accept())
            .await
            .is_err()
    );
    println!("dm_failed_with_retry_key=true removed_destination_redial=false");
}
