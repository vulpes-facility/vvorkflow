use super::*;

fn report(at: u64) -> AgentUsage {
    AgentUsage {
        agent: Agent::Codex,
        updated_at: Some(at),
        windows: vec![Allowance {
            group: None,
            period: "5h".into(),
            remaining_bps: 5000,
            resets_at: None,
        }],
        ..unavailable(Agent::Codex)
    }
}

#[tokio::test]
async fn a_warm_read_keeps_the_version_and_refresh_or_expiry_reads_again() {
    let provider = Provider::default();
    let read = |refresh| provider.read(Agent::Codex, refresh, async { Some(report(now())) });
    let (version, first) = read(false).await;
    assert_eq!(version, 1);
    assert!(fresh(&first, first.updated_at.unwrap() + 899));
    assert!(!fresh(&first, first.updated_at.unwrap() + 900));
    assert_eq!(
        provider
            .read(Agent::Codex, false, async { panic!("read twice") })
            .await,
        (1, first)
    );
    assert_eq!(read(true).await.0, 2);
    provider
        .value
        .send_modify(|(_, value)| value.as_mut().unwrap().updated_at = Some(now() - 900));
    assert_eq!(read(false).await.0, 3);
    provider
        .value
        .send_modify(|(_, value)| value.as_mut().unwrap().windows[0].resets_at = Some(now()));
    assert_eq!(read(false).await.0, 4);
}

#[tokio::test(start_paused = true)]
async fn concurrent_refreshes_share_the_deadline_and_failure_marks_the_last_report_once() {
    let provider = Provider::default();
    let initial = provider.read(Agent::Codex, false, async { None }).await;
    assert_eq!(initial, (0, unavailable(Agent::Codex)));
    let (_, mut last) = provider
        .read(Agent::Codex, false, async { Some(report(now())) })
        .await;
    let mut updates = provider.value.subscribe();
    let start = tokio::time::Instant::now();
    let (first, second) = tokio::join!(biased;
        provider.read(Agent::Codex, true, std::future::pending()),
        provider.read(Agent::Codex, true, async { panic!("duplicate fetch") }),
    );
    assert_eq!(start.elapsed(), Duration::from_secs(10));
    assert_eq!(first, second);
    last.stale = true;
    assert_eq!(first, (2, last));
    assert!(updates.has_changed().unwrap());
    updates.borrow_and_update();
    assert_eq!(
        provider.read(Agent::Codex, false, async { None }).await,
        first
    );
    assert!(!updates.has_changed().unwrap());
    assert_eq!(
        provider
            .read(Agent::Codex, false, async { Some(report(now())) })
            .await
            .0,
        3
    );
}

#[tokio::test(start_paused = true)]
async fn a_newer_report_during_a_read_survives_and_no_connection_echoes_its_own_version() {
    let usage = Usage::default();
    let mut a = usage.updates();
    let mut b = usage.updates();
    b.begin(Agent::Codex)(0);
    let first = a.begin(Agent::Codex);
    let second = a.begin(Agent::Codex);
    let fetch = || {
        usage
            .codex
            .read(Agent::Codex, true, async { Some(report(now())) })
    };
    let (v, _) = fetch().await;
    assert_eq!(b.changed().await, Agent::Codex);
    let quiet = Duration::from_millis(50);
    assert!(timeout(quiet, a.changed()).await.is_err());
    second(v);
    first(0);
    assert!(timeout(quiet, a.changed()).await.is_err());
    let pending = a.begin(Agent::Codex);
    fetch().await;
    pending(v);
    assert_eq!(a.changed().await, Agent::Codex);
    assert!(timeout(quiet, b.changed()).await.is_err());
    assert_eq!(
        usage.read(Agent::Claude, true).await,
        (0, unavailable(Agent::Claude))
    );
}
