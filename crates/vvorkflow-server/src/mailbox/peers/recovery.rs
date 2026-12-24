//! Detect a changed host without sending traffic over the mail connection.
use std::{
    net::IpAddr,
    time::{Duration, SystemTime},
};

pub(super) const FIRST: Duration = Duration::from_millis(250);
pub(super) const MAX: Duration = Duration::from_secs(60);
/// The longest wait between dials while the runs of a lost route stay
/// present for notices, so that a link back within the grace keeps them.
pub(super) const IN_GRACE: Duration = Duration::from_secs(10);
const PERIOD: Duration = Duration::from_secs(5);
type Addresses = Vec<(String, IpAddr)>;

fn interfaces() -> Option<Addresses> {
    let mut addresses: Addresses = if_addrs::get_if_addrs()
        .ok()?
        .into_iter()
        .filter(|nic| !nic.is_loopback())
        .map(|nic| (nic.name.clone(), nic.ip()))
        .collect();
    addresses.sort_unstable();
    Some(addresses)
}

fn changed(
    last: SystemTime,
    now: SystemTime,
    before: &mut Option<Addresses>,
    current: Option<Addresses>,
) -> bool {
    // Some monotonic clocks stop during suspend. Compare wall time here,
    // never for authentication, message ordering or retry deadlines.
    if !matches!(now.duration_since(last), Ok(elapsed) if elapsed<=PERIOD+Duration::from_secs(3)) {
        return true;
    }
    if let Some(next) = current {
        let different = before.as_ref().is_some_and(|old| *old != next);
        *before = Some(next);
        return different;
    }
    false
}

pub(super) async fn host_change() {
    let mut last = SystemTime::now();
    let mut addresses = tokio::task::spawn_blocking(interfaces).await.ok().flatten();
    loop {
        tokio::time::sleep(PERIOD).await;
        let sample = tokio::task::spawn_blocking(interfaces).await.ok().flatten();
        let now = SystemTime::now();
        if changed(last, now, &mut addresses, sample) {
            return;
        }
        last = now;
    }
}

#[test]
fn a_suspend_gap_or_interface_change_invalidates_an_idle_socket() {
    let now = SystemTime::now();
    let mut addresses = Some(vec![]);
    assert!(!changed(now, now + PERIOD, &mut addresses, None));
    assert!(!changed(now, now + PERIOD, &mut addresses, Some(vec![])));
    assert!(changed(
        now,
        now + Duration::from_secs(30),
        &mut addresses,
        Some(vec![])
    ));
    assert!(changed(
        now,
        now + PERIOD,
        &mut addresses,
        Some(vec![("en1".into(), "192.0.2.1".parse().unwrap())])
    ));
}
