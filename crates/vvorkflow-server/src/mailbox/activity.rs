//! The live state of the mail for the workbench: the runs, the rooms and a
//! notice of each change. The messages are in the history. This is never
//! part of the local CLI or the peer protocol.
use super::*;
use std::time::{SystemTime, UNIX_EPOCH};
use vvorkflow_protocol::MailSnapshot;

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(super) struct Activity {
    changes: watch::Sender<()>,
}

impl Default for Activity {
    fn default() -> Self {
        Self {
            changes: watch::channel(()).0,
        }
    }
}

pub(super) fn label(workspace: &str) -> String {
    std::path::Path::new(workspace)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .chars()
        .take(128)
        .collect()
}

/// A run of this engine for `mail.read` of the owner: with its verified
/// terminal, and the agent that launched that terminal. A peer never gets
/// them (`peers.rs`).
pub(super) fn local(member: &Member) -> MailRun {
    let session = member
        .origin
        .as_ref()
        .and_then(|origin| origin.verified_session());
    let launched = session.and_then(|session| session.launched.as_ref());
    MailRun {
        id: member.address.to_string(),
        agent: member.agent,
        workspace: Some(label(&member.workspace)),
        remote: None,
        launched_by: launched.and_then(|launch| launch.parent_agent.clone()),
        terminal: session.map(|session| session.id.clone()),
        launch: launched.map(|launch| vvorkflow_protocol::MailRunLaunch {
            profile: launch.profile.clone(),
            model: launch.model.clone(),
            effort: launch.effort.clone(),
        }),
    }
}

impl Activity {
    /// A registration, a room, a peer roster or the history changed.
    pub(super) fn changed(&self) {
        self.changes.send_replace(());
    }

    /// The same notice for the writes of the history.
    pub(super) fn notifier(&self) -> watch::Sender<()> {
        self.changes.clone()
    }
}

impl Mail {
    pub(crate) fn updates(&self) -> watch::Receiver<()> {
        self.activity.changes.subscribe()
    }

    pub(crate) fn snapshot(&self) -> MailSnapshot {
        let members = self.members();
        let mut runs: Vec<_> = members.values().map(local).collect();
        runs.extend(self.peers.visible_runs());
        runs.sort_by(|a, b| (a.remote.is_some(), &a.id).cmp(&(b.remote.is_some(), &b.id)));
        MailSnapshot {
            machine: self.peers.machine.clone(),
            rooms: Some(self.directory(&members)),
            runs,
        }
    }
}
