//! One last report per provider, outside the workspace. The on-disk value
//! has the same limited fields as an answer to a client.
use super::{Agent, AgentUsage, MAX_SAFE_INTEGER, UsageDetails, epoch, providers};
use crate::{access::Profile, agent_tools::private_file, ide::commands::agent_name};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

const VERSION: u8 = 1;
const LIMIT: u64 = 64 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u8,
    report: AgentUsage,
}

#[derive(Clone)]
pub(super) struct File {
    path: PathBuf,
    profile: Option<Arc<Profile>>,
}

impl File {
    pub(super) fn new(settings: &Path, agent: Agent, profile: Option<Arc<Profile>>) -> Self {
        Self {
            path: settings.with_file_name(format!("agent-usage-{}.json", agent_name(agent))),
            profile,
        }
    }

    pub(super) fn load(&self, agent: Agent) -> Option<AgentUsage> {
        let record = private_file::read_limited::<Record>(&self.path, LIMIT).ok()??;
        (record.version == VERSION && valid(&record.report, agent)).then_some(record.report)
    }

    // Only the primary engine may replace a file during a handover.
    pub(super) fn save(&self, report: &AgentUsage) {
        let Ok(_owner) = self.profile.as_ref().map(|p| p.writing()).transpose() else {
            return;
        };
        let record = Record {
            version: VERSION,
            report: report.clone(),
        };
        if let Err(error) = private_file::write(&self.path, &record) {
            eprintln!("Could not save the last agent usage report: {error}");
        }
    }
}

// Serde checks the field types, but the client also limits numbers, dates,
// labels and the number of windows. An invalid file affects only its agent.
fn valid(report: &AgentUsage, agent: Agent) -> bool {
    let details = report.details.as_ref();
    report.agent == agent
        && report.updated_at.and_then(epoch).is_some()
        && (!report.windows.is_empty() || details.is_some_and(|d| *d != UsageDetails::default()))
        && report.windows.len() <= 128
        && report.windows.iter().all(|window| {
            window.remaining_bps <= 10_000
                && window.resets_at.is_none_or(|t| epoch(t).is_some())
                && window.group.as_deref().is_none_or(providers::valid_label)
                && providers::valid_label(&window.period)
        })
        && details.is_none_or(|d| {
            [
                d.lifetime_tokens,
                d.session_input_tokens,
                d.session_output_tokens,
                d.session_cost_micros_usd,
            ]
            .into_iter()
            .flatten()
            .all(|n| n <= MAX_SAFE_INTEGER)
        })
}
