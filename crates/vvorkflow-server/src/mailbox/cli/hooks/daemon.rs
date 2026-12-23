//! A hook can end because the daemon is replacing itself. Only the owner
//! checks the local daemon. The hook returns without delaying shutdown.
use crate::agent_tools::{codex::Server, program};
use serde_json::json;
use std::{future::pending, time::Duration};
use tokio::time::{Instant, sleep_until, timeout, timeout_at};
use uuid::Uuid;

const SETTLE: Duration = Duration::from_secs(2);
const RECOVERY: Duration = Duration::from_secs(15);
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Clone, Copy)]
pub(super) enum Snapshot {
    Running { pid: u64, loaded: bool },
    Unavailable,
}

pub(super) trait DaemonProbe {
    async fn snapshot(&mut self, thread: Uuid) -> Snapshot;
    async fn changed(&mut self, thread: Uuid);
    async fn disconnect(&mut self);
}

#[derive(Default)]
pub(super) struct Local(Option<Server>);

impl Local {
    async fn read(&mut self, thread: Uuid) -> Option<Snapshot> {
        let mut server = Server::proxy(&program("codex")?).await.ok()?;
        let pid = server.request("server/diagnostics", json!({})).await.ok()?["process"]["id"]
            .as_u64()?;
        // No page size asks for all loaded threads. Never read any turns.
        let list = server.request("thread/loaded/list", json!({})).await.ok()?;
        let loaded = list["data"]
            .as_array()?
            .iter()
            .any(|id| id.as_str().and_then(|s| s.parse().ok()) == Some(thread));
        if !loaded && !list["nextCursor"].is_null() {
            return None;
        }
        self.0 = Some(server);
        Some(Snapshot::Running { pid, loaded })
    }
}

impl DaemonProbe for Local {
    async fn snapshot(&mut self, thread: Uuid) -> Snapshot {
        self.disconnect().await;
        timeout(PROBE_TIMEOUT, self.read(thread))
            .await
            .ok()
            .flatten()
            .unwrap_or(Snapshot::Unavailable)
    }

    // A proxy receives thread/closed without subscribing. A disconnected
    // observer also needs another check in case the daemon restarted again.
    async fn changed(&mut self, thread: Uuid) {
        let Some(server) = &mut self.0 else { return };
        let id = thread.to_string();
        while let Ok(event) = server.receive().await {
            if event["method"] == "thread/closed" && event["params"]["threadId"] == id {
                return;
            }
        }
    }

    async fn disconnect(&mut self) {
        if let Some(server) = self.0.take() {
            server.close().await;
        }
    }
}

enum Phase {
    Hooked,
    Checking {
        start: Instant,
        next: Instant,
        delay: Duration,
    },
    Watching,
}

pub(super) struct Owner<P = Local> {
    probe: P,
    thread: Uuid,
    pid: Option<u64>,
    phase: Phase,
    deferred: bool,
}

impl Owner {
    pub(super) async fn start(thread: Uuid, codex: bool) -> Self {
        let mut owner = Self {
            probe: Local::default(),
            thread,
            pid: None,
            phase: Phase::Hooked,
            deferred: false,
        };
        if codex {
            owner.confirm().await;
        }
        owner
    }
}

impl<P: DaemonProbe> Owner<P> {
    pub(super) async fn confirm(&mut self) {
        self.pid = match self.probe.snapshot(self.thread).await {
            Snapshot::Running { pid, loaded } => loaded.then_some(pid),
            // A short probe failure cannot disprove an earlier attachment.
            Snapshot::Unavailable => self.pid,
        };
        self.probe.disconnect().await;
        self.phase = Phase::Hooked;
    }

    pub(super) fn daemon(&self) -> bool {
        self.pid.is_some()
    }

    pub(super) fn verify(&mut self) -> bool {
        if !self.daemon() {
            return false;
        }
        if !matches!(self.phase, Phase::Checking { .. }) {
            let start = Instant::now();
            self.phase = Phase::Checking {
                start,
                next: start,
                delay: Duration::from_millis(100),
            };
        }
        true
    }

    // A later Withdraw cancels a deferred Queue and still gets its Settled
    // response. Multiple arrivals belong to one pending notification.
    pub(super) fn defer(&mut self, needed: bool) -> bool {
        self.deferred = needed && matches!(self.phase, Phase::Checking { .. });
        self.deferred
    }

    pub(super) fn ready(&mut self) -> bool {
        !matches!(self.phase, Phase::Checking { .. }) && std::mem::take(&mut self.deferred)
    }

    /// Race one timer or observer event against the registration socket.
    /// The deadline survives new mail and repeated verification requests.
    pub(super) async fn advance(&mut self) -> bool {
        let Phase::Checking { start, next, delay } = self.phase else {
            if matches!(self.phase, Phase::Hooked) {
                return pending().await;
            }
            self.probe.changed(self.thread).await;
            return self.verify();
        };
        let deadline = start + RECOVERY;
        sleep_until(next.min(deadline)).await;
        if Instant::now() >= deadline {
            return false;
        }
        let Ok(snapshot) = timeout_at(deadline, self.probe.snapshot(self.thread)).await else {
            return false;
        };
        if let Snapshot::Running { pid, loaded } = snapshot {
            let same = Some(pid) == self.pid;
            if !same || Instant::now() >= start + SETTLE {
                if loaded {
                    self.pid = Some(pid);
                    self.phase = Phase::Watching;
                    return true;
                }
                if same {
                    self.probe.disconnect().await;
                    return false;
                }
            }
        }
        self.probe.disconnect().await;
        self.phase = Phase::Checking {
            start,
            next: Instant::now() + delay,
            delay: (delay * 2).min(Duration::from_secs(1)),
        };
        true
    }
}

#[cfg(test)]
mod tests {
    use super::{Snapshot::*, *};
    use std::collections::VecDeque;

    struct Probe(VecDeque<Snapshot>);

    impl DaemonProbe for Probe {
        async fn snapshot(&mut self, _: Uuid) -> Snapshot {
            if self.0.len() == 1 {
                self.0[0]
            } else {
                self.0.pop_front().unwrap()
            }
        }

        async fn changed(&mut self, _: Uuid) {}
        async fn disconnect(&mut self) {}
    }

    fn running(pid: u64, loaded: bool) -> Snapshot {
        Running { pid, loaded }
    }

    async fn start(steps: impl Into<VecDeque<Snapshot>>) -> Owner<Probe> {
        let mut owner = Owner {
            probe: Probe(steps.into()),
            thread: Uuid::new_v4(),
            pid: None,
            phase: Phase::Hooked,
            deferred: false,
        };
        owner.confirm().await;
        owner
    }

    #[tokio::test(start_paused = true)]
    async fn restart_defers_the_notice_once_and_observes_idle_unload() {
        let mut owner = start([
            running(1, true),
            Unavailable,
            running(2, false),
            running(2, true),
            running(2, false),
        ])
        .await;
        assert!(owner.verify());
        assert!(owner.defer(true));
        for _ in 0..2 {
            assert!(owner.advance().await);
            assert!(!owner.ready());
        }
        assert!(owner.defer(true));
        assert!(owner.advance().await);
        assert_eq!(owner.pid, Some(2));
        assert!(owner.ready());
        assert!(!owner.ready());
        assert!(!owner.defer(true));
        assert!(owner.advance().await); // Observer saw the close.
        assert!(matches!(owner.phase, Phase::Checking { .. }));
        while owner.advance().await {}
    }

    #[tokio::test(start_paused = true)]
    async fn a_second_restart_before_the_next_turn_uses_the_new_daemon() {
        let mut owner = start([
            running(1, true),
            running(2, true),
            Unavailable,
            running(3, true),
            running(3, true),
        ])
        .await;
        assert!(owner.verify());
        assert!(owner.advance().await);
        assert_eq!(owner.pid, Some(2));
        assert!(owner.advance().await); // Proxy EOF before the next turn.
        assert!(owner.defer(true));
        assert!(owner.advance().await);
        assert!(!owner.ready());
        assert!(owner.advance().await);
        assert_eq!(owner.pid, Some(3));
        assert!(owner.ready());
        owner.confirm().await;
        assert!(matches!(owner.phase, Phase::Hooked));
        assert!(!owner.ready());
    }

    #[tokio::test(start_paused = true)]
    async fn a_live_daemon_that_unloaded_the_thread_only_needs_to_settle() {
        let mut owner = start([running(1, true), running(1, false)]).await;
        let start = Instant::now();
        assert!(owner.verify());
        while owner.advance().await {}
        assert!((SETTLE..RECOVERY).contains(&start.elapsed()));
    }

    #[tokio::test(start_paused = true)]
    async fn a_missing_daemon_or_a_replacement_without_the_thread_expires() {
        for last in [Unavailable, running(2, false)] {
            let mut owner = start([running(1, true), last]).await;
            let start = Instant::now();
            assert!(owner.verify());
            while owner.advance().await {
                assert!(owner.verify());
            }
            assert_eq!(start.elapsed(), RECOVERY);
        }
    }

    #[tokio::test]
    async fn a_failed_confirmation_probe_keeps_the_last_known_daemon() {
        let mut owner = start([running(1, true), Unavailable, running(1, false)]).await;
        owner.confirm().await;
        assert_eq!(owner.pid, Some(1));
        assert!(owner.verify());
        owner.confirm().await;
        assert!(!owner.verify());
    }

    #[tokio::test]
    async fn no_daemon_or_a_standalone_thread_ends_immediately() {
        for first in [Unavailable, running(1, false)] {
            let mut owner = start([first]).await;
            assert!(!owner.verify());
        }
    }

    #[tokio::test]
    async fn withdrawal_cancels_deferred_mail_and_confirmation_ends_the_watch() {
        let mut owner = start([running(1, true), running(2, true)]).await;
        assert!(owner.verify());
        assert!(owner.defer(true));
        assert!(!owner.defer(false));
        owner.confirm().await;
        assert!(!owner.ready());
        assert!(matches!(owner.phase, Phase::Hooked));
        assert_eq!(owner.pid, Some(2));
    }
}
