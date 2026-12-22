//! Read-only allowance snapshots for the engine account. A request can only
//! choose a provider and ask for a refresh. Never run an agent command from a workspace setting.
mod claude;
pub(crate) use claude::ClaudeReport;
mod providers;

use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::{
    sync::{Mutex, watch},
    time::timeout,
};
use vvorkflow_protocol::{AgentUsage, Allowance, MailAgent as Agent, UsageDetails};

const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn epoch(seconds: u64) -> Option<u64> {
    // Keep dates in the range shared by all clients, through year 9999.
    (1..=253_402_300_799).contains(&seconds).then_some(seconds)
}

fn available(agent: Agent, windows: Vec<Allowance>, details: UsageDetails) -> Option<AgentUsage> {
    let details = (details != UsageDetails::default()).then_some(details);
    (!windows.is_empty() || details.is_some()).then(|| AgentUsage {
        agent,
        updated_at: Some(now()),
        windows,
        stale: false,
        details,
    })
}

fn unavailable(agent: Agent) -> AgentUsage {
    AgentUsage {
        agent,
        updated_at: None,
        stale: false,
        windows: Vec::new(),
        details: None,
    }
}

fn remaining(fraction: f64) -> Option<u16> {
    if !(0.0..=1.0).contains(&fraction) {
        return None;
    }
    // Never show zero for a positive balance.
    Some(((fraction * 10_000.0).round() as u16).max(u16::from(fraction > 0.0)))
}

type Snapshot = (u64, Option<AgentUsage>);

fn fresh(value: &AgentUsage, at: u64) -> bool {
    !value.stale
        && value
            .updated_at
            .is_some_and(|t| at < t.saturating_add(15 * 60))
        && value
            .windows
            .iter()
            .filter_map(|w| w.resets_at)
            .all(|reset| at < reset)
}

fn current(value: &watch::Sender<Snapshot>, agent: Agent) -> (u64, AgentUsage) {
    let (version, report) = value.borrow().clone();
    (version, report.unwrap_or_else(|| unavailable(agent)))
}

#[derive(Default)]
struct Provider {
    value: watch::Sender<Snapshot>,
    fetch: Mutex<()>,
}

impl Provider {
    async fn read(
        &self,
        agent: Agent,
        refresh: bool,
        fetch: impl Future<Output = Option<AgentUsage>>,
    ) -> (u64, AgentUsage) {
        let cached = || {
            let value = self.value.borrow();
            let report = value.1.as_ref()?;
            fresh(report, now()).then(|| (value.0, report.clone()))
        };
        if !refresh && let Some(hit) = cached() {
            return hit;
        }
        // Concurrent refreshes share the result of the in-flight read,
        // including a failure. Never hold a watch borrow across an await.
        let Ok(_fetch) = self.fetch.try_lock() else {
            let _wait = self.fetch.lock().await;
            return current(&self.value, agent);
        };
        if !refresh && let Some(hit) = cached() {
            return hit;
        }
        let result = timeout(Duration::from_secs(10), fetch).await.ok().flatten();
        self.value.send_if_modified(|(version, last)| {
            if let Some(value) = result {
                *last = Some(value);
            } else if let Some(previous) = last.as_mut().filter(|v| !v.stale) {
                previous.stale = true;
            } else {
                return false;
            }
            *version += 1;
            true
        });
        current(&self.value, agent)
    }
}

#[derive(Default)]
pub(crate) struct Usage {
    codex: Provider,
    agy: Provider,
    claude: watch::Sender<Snapshot>,
}

impl Usage {
    pub(crate) fn updates(&self) -> UsageWatches {
        let (reads, completed) = watch::channel([Reads::default(); 3]);
        UsageWatches {
            reports: [
                self.claude.subscribe(),
                self.codex.value.subscribe(),
                self.agy.value.subscribe(),
            ],
            watching: [false; 3],
            reads,
            completed,
        }
    }

    pub(crate) fn report(&self, report: ClaudeReport) {
        let Some(snapshot) = report.snapshot() else {
            return;
        };
        self.claude.send_if_modified(|(version, last)| {
            if last.as_ref().is_some_and(|prev| {
                // A new session can report its cost before it has limits. Keep
                // the last complete report, including its original timestamp.
                // Never combine balances and costs from different sessions.
                (!prev.windows.is_empty() && snapshot.windows.is_empty())
                    || (prev.windows == snapshot.windows
                        && prev.details == snapshot.details
                        && now().saturating_sub(prev.updated_at.unwrap_or_default()) < 60)
            }) {
                return false;
            }
            *version += 1;
            *last = Some(snapshot);
            true
        });
    }

    pub(crate) async fn read(&self, agent: Agent, refresh: bool) -> (u64, AgentUsage) {
        let provider = match agent {
            Agent::Claude => return current(&self.claude, agent),
            Agent::Codex => &self.codex,
            Agent::Agy => &self.agy,
        };
        provider.read(agent, refresh, providers::read(agent)).await
    }
}

#[derive(Clone, Copy, Default)]
struct Reads {
    pending: usize,
    seen: u64,
}

/// One cursor per agent on one connection. A provider can publish before
/// the task that requested it returns. Compare versions only after the
/// outstanding reads of that agent finish, including shared refreshes.
pub(crate) struct UsageWatches {
    reports: [watch::Receiver<Snapshot>; 3],
    watching: [bool; 3],
    reads: watch::Sender<[Reads; 3]>,
    completed: watch::Receiver<[Reads; 3]>,
}

impl UsageWatches {
    pub(crate) fn begin(&mut self, agent: Agent) -> impl FnOnce(u64) + use<> {
        let i = match agent {
            Agent::Claude => 0,
            Agent::Codex => 1,
            Agent::Agy => 2,
        };
        self.watching[i] = true;
        let reads = self.reads.clone();
        reads.send_modify(|state| state[i].pending += 1);
        move |version| {
            reads.send_modify(|state| {
                state[i].seen = state[i].seen.max(version);
                state[i].pending -= 1;
            })
        }
    }

    pub(crate) async fn changed(&mut self) -> Agent {
        loop {
            let reads = *self.completed.borrow_and_update();
            let ready = |i: usize| self.watching[i] && reads[i].pending == 0;
            let [claude, codex, agy] = &mut self.reports;
            let (i, agent) = tokio::select! {
                _ = self.completed.changed() => continue,
                _ = claude.changed(), if ready(0) => (0, Agent::Claude),
                _ = codex.changed(), if ready(1) => (1, Agent::Codex),
                _ = agy.changed(), if ready(2) => (2, Agent::Agy),
            };
            if self.reports[i].borrow_and_update().0 > reads[i].seen {
                // Coalesce until this client reads again, even with its view closed.
                self.watching[i] = false;
                return agent;
            }
        }
    }
}

#[cfg(test)]
mod tests;
