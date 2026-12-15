//! Read-only workbench history. This is separate from the run-owned inbox
//! and is never part of the local CLI or the peer protocol.
use super::*;
use std::time::{SystemTime, UNIX_EPOCH};
use vvorkflow_protocol::{MailMessage, MailSnapshot};

const LIMIT: usize = 256;

pub(super) struct Activity {
    recent: Mutex<VecDeque<(String, MailMessage)>>,
    changes: watch::Sender<()>,
}

impl Default for Activity {
    fn default() -> Self {
        Self {
            recent: Mutex::default(),
            changes: watch::channel(()).0,
        }
    }
}

pub(super) fn local(id: Uuid, agent: Agent) -> MailRun {
    MailRun {
        id: id.to_string(),
        agent,
        remote: None,
    }
}

impl Activity {
    pub(super) fn changed(&self) {
        self.changes.send_replace(());
    }

    pub(super) fn record(&self, workspace: &str, from: MailRun, to: MailRun, letter: &Letter) {
        let mut recent = self.recent.lock().unwrap_or_else(|p| p.into_inner());
        if recent.len() == LIMIT {
            recent.pop_back();
        }
        recent.push_front((
            workspace.to_owned(),
            MailMessage {
                id: letter.id.to_string(),
                from,
                to,
                body: letter.body.clone(),
                reply_to: letter.reply_to.map(|id| id.to_string()),
                time_ms: SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64,
            },
        ));
        self.changed();
    }
}

impl Mail {
    pub(crate) fn updates(&self) -> watch::Receiver<()> {
        self.activity.changes.subscribe()
    }

    pub(crate) fn snapshot(&self, workspace: &str) -> MailSnapshot {
        let members = self.members();
        let mut runs: Vec<_> = members
            .iter()
            .filter(|(_, m)| m.workspace == workspace)
            .map(|(&id, m)| local(id, m.agent))
            .collect();
        runs.extend(self.peers.visible_runs());
        runs.sort_by(|a, b| (a.remote.is_some(), &a.id).cmp(&(b.remote.is_some(), &b.id)));
        let messages = self
            .activity
            .recent
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .iter()
            .filter(|(key, _)| key == workspace)
            .map(|(_, letter)| letter.clone())
            .collect();
        MailSnapshot { runs, messages }
    }
}
