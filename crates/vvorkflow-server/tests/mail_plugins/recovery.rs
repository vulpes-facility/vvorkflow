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
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let right = Terminal::new(
        "remote",
        Some(Remote {
            port,
            token: token.clone(),
        }),
    )
    .await;
    let b = Uuid::new_v4().to_string();
    right.hook(&b, "SessionStart");
    execute(right.agent(&b), &["room", "join", "checks"], None);
    (right, port)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn idle_engine_recovers_after_loss_and_restart_without_discovery() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let token = Token::new(&Uuid::new_v4().to_string()).unwrap();
    let left = Terminal::new("local", None).await;
    let (right, port) = remote(&token).await;
    let viewer = EngineClient::new(left.endpoint.clone(), || panic!("already running"));
    let viewer = &viewer;
    let roster = |count: usize| async move {
        timeout(Duration::from_secs(3), async {
            loop {
                let value = viewer
                    .request(Request::ReadMail(ReadMail {
                        workspace: "local".into(),
                    }))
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
    };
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
