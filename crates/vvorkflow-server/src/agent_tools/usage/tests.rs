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
async fn a_restart_keeps_the_last_complete_reading_and_does_not_extend_its_lifetime() {
    let root = tempfile::tempdir().unwrap();
    let settings = root.path().join("config/listener.json");
    let open = || Usage::load(&settings, None);
    let original = report(now() - 30);
    let first = open();
    first
        .codex
        .read(Agent::Codex, false, async { Some(original.clone()) })
        .await;
    let claude = |value| serde_json::from_value::<ClaudeReport>(value).unwrap();
    first
        .report(claude(serde_json::json!({
            "rate_limits": {"five_hour": {"used_percentage": 100}},
            "session_id": "private-session",
            "workspace": {"current_dir": "private-folder"}
        })))
        .await;
    let before = first.read(Agent::Claude, false).await.1;
    drop(first);

    let second = open();
    let cached = second
        .codex
        .read(Agent::Codex, false, async { panic!("already fresh") })
        .await;
    assert_eq!(cached.1, original);
    second
        .report(claude(serde_json::json!({"cost": {"total_cost_usd": 0.1}})))
        .await;
    assert_eq!(second.read(Agent::Claude, false).await.1, before);
    assert_eq!(before.windows[0].remaining_bps, 0);
    let saved =
        std::fs::read_to_string(settings.with_file_name("agent-usage-claude.json")).unwrap();
    assert!(!saved.contains("private"));
    let tokens = UsageDetails {
        lifetime_tokens: Some(500),
        ..Default::default()
    };
    second
        .codex
        .read(Agent::Codex, true, async {
            available(Agent::Codex, vec![], tokens)
        })
        .await;
    drop(second);

    let third = open();
    let mut expected = original;
    expected.stale = true;
    let mut programs = vvorkflow_engine::detected_agents();
    third.for_display(&mut programs);
    let last = |name| {
        programs
            .iter()
            .find(|p| p.command == name)
            .unwrap()
            .usage
            .clone()
    };
    assert_eq!(last("codex"), Some(expected));
    assert_eq!(last("claude"), Some(before));
    assert_eq!(last("agy"), None);
    let replacement = report(now());
    assert_eq!(
        third
            .codex
            .read(Agent::Codex, false, async { Some(replacement.clone()) })
            .await
            .1,
        replacement
    );
    assert_eq!(open().codex.value.borrow().1.as_ref(), Some(&replacement));
}

#[tokio::test]
async fn a_bad_file_affects_only_its_provider_and_a_failed_write_keeps_memory() {
    use crate::agent_tools::private_file;
    let root = tempfile::tempdir().unwrap();
    let settings = root.path().join("config/listener.json");
    let file = settings.with_file_name("agent-usage-codex.json");
    let initial = report(now());
    let write = |version, report: &AgentUsage| {
        private_file::write(
            &file,
            &serde_json::json!({"version": version, "report": report}),
        )
        .unwrap();
    };
    let load = || Usage::load(&settings, None);
    let good = load();
    let agy = AgentUsage {
        agent: Agent::Agy,
        ..initial.clone()
    };
    good.agy
        .read(Agent::Agy, true, async { Some(agy.clone()) })
        .await;
    let check = || {
        let usage = load();
        assert!(usage.codex.value.borrow().1.is_none());
        assert_eq!(usage.agy.value.borrow().1.as_ref(), Some(&agy));
    };
    write(2, &initial);
    check();
    write(1, &agy);
    check();
    let mut invalid = initial.clone();
    invalid.windows[0].remaining_bps = 10_001;
    write(1, &invalid);
    check();
    std::fs::write(&file, "{").unwrap();
    check();
    write(1, &initial);
    let mut padded = std::fs::read(&file).unwrap();
    padded.resize(70_000, b' ');
    std::fs::write(&file, padded).unwrap();
    check();
    std::fs::remove_file(&file).unwrap();
    std::fs::create_dir(&file).unwrap();
    let offline = load();
    assert_eq!(
        offline
            .codex
            .read(Agent::Codex, true, async { Some(initial.clone()) })
            .await
            .1,
        initial
    );
    assert_eq!(
        offline
            .codex
            .read(Agent::Codex, false, async { panic!("retained") })
            .await
            .1,
        initial
    );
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
