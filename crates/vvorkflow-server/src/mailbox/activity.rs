//! Read-only workbench history. This is separate from the run-owned inbox
//! and is never part of the local CLI or the peer protocol.
use super::*;
use std::time::{SystemTime, UNIX_EPOCH};
use vvorkflow_protocol::{MailMessage, MailSnapshot};

const LIMIT: usize = 256;

pub(super) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(super) struct Activity {
    recent: Mutex<VecDeque<(String, Option<String>, MailMessage)>>,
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

pub(super) fn label(workspace: &str) -> String {
    std::path::Path::new(workspace)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .chars()
        .take(128)
        .collect()
}

pub(super) fn local(member: &Member) -> MailRun {
    MailRun {
        id: member.address.to_string(),
        agent: member.agent,
        workspace: Some(label(&member.workspace)),
        remote: None,
    }
}

impl Activity {
    pub(super) fn changed(&self) {
        self.changes.send_replace(());
    }

    /// The same notice for the writes of the history.
    pub(super) fn notifier(&self) -> watch::Sender<()> {
        self.changes.clone()
    }

    pub(super) fn record(
        &self,
        workspace: &str,
        other: Option<&str>,
        from: MailRun,
        to: MailRun,
        letter: &Letter,
    ) {
        let mut recent = self.recent.lock().unwrap_or_else(|p| p.into_inner());
        if recent.len() == LIMIT {
            recent.pop_back();
        }
        recent.push_front((
            workspace.to_owned(),
            other.filter(|name| *name != workspace).map(str::to_owned),
            MailMessage {
                room: letter.room.clone(),
                broadcast: letter.broadcast.then_some(true),
                id: letter.id.to_string(),
                from,
                to,
                body: letter.body.clone(),
                reply_to: letter.reply_to.map(|id| id.to_string()),
                time_ms: now_ms(),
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
        let mut runs: Vec<_> = members.values().map(local).collect();
        runs.extend(self.peers.visible_runs());
        runs.sort_by(|a, b| (a.remote.is_some(), &a.id).cmp(&(b.remote.is_some(), &b.id)));
        let messages = self
            .activity
            .recent
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .iter()
            .filter(|(key, other, _)| key == workspace || other.as_deref() == Some(workspace))
            .map(|(_, _, letter)| letter.clone())
            .collect();
        MailSnapshot {
            machine: self.peers.machine.clone(),
            rooms: Some(self.directory(&members)),
            runs,
            messages,
        }
    }
}
