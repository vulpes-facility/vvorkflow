//! Read-only allowance snapshots for the engine account. A request can only
//! choose a provider. Never run an agent command from a workspace setting.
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

#[derive(Default)]
struct Reader(Mutex<Option<AgentUsage>>);

impl Reader {
    async fn read(&self, agent: Agent) -> AgentUsage {
        // Share one in-flight read across windows. Each later view opening
        // or explicit refresh can request fresh data.
        let Ok(mut last) = self.0.try_lock() else {
            return self
                .0
                .lock()
                .await
                .clone()
                .unwrap_or_else(|| unavailable(agent));
        };
        let result = timeout(Duration::from_secs(10), providers::read(agent))
            .await
            .ok()
            .flatten();
        if let Some(value) = result {
            *last = Some(value);
        } else if let Some(value) = last.as_mut() {
            value.stale = true;
        }
        last.clone().unwrap_or_else(|| unavailable(agent))
    }
}

#[derive(Default)]
pub(crate) struct Usage {
    codex: Reader,
    agy: Reader,
    claude: watch::Sender<Option<AgentUsage>>,
}

impl Usage {
    pub(crate) fn updates(&self) -> watch::Receiver<Option<AgentUsage>> {
        self.claude.subscribe()
    }

    pub(crate) fn report(&self, report: ClaudeReport) {
        let Some(snapshot) = report.snapshot() else {
            return;
        };
        self.claude.send_if_modified(|last| {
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
            *last = Some(snapshot);
            true
        });
    }

    pub(crate) async fn read(&self, agent: Agent) -> AgentUsage {
        match agent {
            Agent::Claude => self
                .claude
                .borrow()
                .clone()
                .unwrap_or_else(|| unavailable(agent)),
            Agent::Codex => self.codex.read(agent).await,
            Agent::Agy => self.agy.read(agent).await,
        }
    }
}
