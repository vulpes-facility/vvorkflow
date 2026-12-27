//! What the owner shares from this computer, as the owner changes it on the
//! local access endpoint (`docs/architecture/peers.md`, "Shared
//! workspaces"), and the remote connections that a hide ends before the
//! owner gets the answer.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;
use vvorkflow_engine::{Admission, Engine, SharingStatus};

use crate::access::{ShareStatus, SharedWorkspace, SharingAction, SharingChange, SharingState};

/// The time that a change waits for the remote connections that it ends.
const END_TIME: Duration = Duration::from_secs(10);

/// The live remote connections, with their admissions.
#[derive(Default)]
pub(crate) struct Remotes {
    live: Mutex<HashMap<u64, Admission>>,
    ended: Notify,
}

/// A remote connection in [`Remotes`] until it drops, after the cleanup of
/// the connection.
pub(crate) struct Registration {
    remotes: Arc<Remotes>,
    client: u64,
}

impl Remotes {
    fn live(&self) -> std::sync::MutexGuard<'_, HashMap<u64, Admission>> {
        self.live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Admits the remote connection `client` under the policy now, and
    /// registers it in the same hold of the list: a change that comes after
    /// the admission finds the connection here.
    pub(crate) fn admit(
        self: &Arc<Self>,
        engine: &Engine,
        client: u64,
    ) -> (Admission, Registration) {
        // A stale policy is made again first, out of the hold of the list.
        engine.admission();
        let mut live = self.live();
        let admission = engine.admission();
        live.insert(client, admission);
        let registration = Registration {
            remotes: Arc::clone(self),
            client,
        };
        (admission, registration)
    }

    /// Waits until no remote connection that a contraction came after is
    /// live, at most `within`. Answers whether none is.
    async fn stale_ended(&self, engine: &Engine, within: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + within;
        loop {
            let ended = self.ended.notified();
            tokio::pin!(ended);
            ended.as_mut().enable();
            if self
                .live()
                .values()
                .all(|admission| engine.admission_holds(*admission))
            {
                return true;
            }
            if tokio::time::timeout_at(deadline, ended).await.is_err() {
                return false;
            }
        }
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        self.remotes.live().remove(&self.client);
        self.remotes.ended.notify_waiters();
    }
}

/// The change of a sharing action on the engine, or none for a read.
fn change_of(engine: &Arc<Engine>, action: SharingAction) -> Option<SharingChange> {
    let engine = Arc::clone(engine);
    let message = |failure: vvorkflow_protocol::EngineError| failure.message;
    Some(match action {
        SharingAction::ReadSharing => return None,
        SharingAction::HideWorkspace { key } => Box::new(move || {
            engine
                .change_hidden(|store| store.set_hidden(&key, true))
                .map_err(message)
        }),
        SharingAction::ShowWorkspace { key } => Box::new(move || {
            engine
                .change_hidden(|store| store.set_hidden(&key, false))
                .map_err(message)
        }),
        SharingAction::ShareWorkspace { key } => {
            Box::new(move || engine.share_recent(&key).map_err(message))
        }
        SharingAction::ResetHidden => {
            Box::new(move || engine.change_hidden(|store| store.reset()).map_err(message))
        }
    })
}

/// Does a sharing action of the owner, and answers the list after it. The
/// primary engine makes each change between its handovers (`owner`), and a
/// change answers only after the remote connections that it ends are gone.
pub(crate) async fn apply(
    engine: &Arc<Engine>,
    remotes: &Remotes,
    owner: &crate::access::Sender,
    action: SharingAction,
) -> Result<SharingState, String> {
    if let Some(change) = change_of(engine, action) {
        crate::access::on_owner(owner, change).await?;
        if !remotes.stale_ended(engine, END_TIME).await {
            return Err(
                "The change is saved, but a connection of another device has not ended yet.".into(),
            );
        }
    }
    let worker = Arc::clone(engine);
    let list = tokio::task::spawn_blocking(move || worker.sharing_list())
        .await
        .map_err(|failure| format!("The read stopped: {failure}"))?;
    Ok(SharingState {
        problem: list.problem,
        workspaces: list
            .workspaces
            .into_iter()
            .map(|entry| SharedWorkspace {
                key: entry.key,
                name: entry.name,
                file: entry.file,
                status: match entry.status {
                    SharingStatus::Shared => ShareStatus::Shared,
                    SharingStatus::Hidden => ShareStatus::Hidden,
                    SharingStatus::NotShared => ShareStatus::NotShared,
                },
            })
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A change waits for each remote connection that a contraction came
    /// after, and not for one admitted after it.
    #[tokio::test]
    async fn a_change_waits_for_the_connections_that_it_ends() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().canonicalize().unwrap().join("projects");
        let outside = root.parent().unwrap().join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let engine = Arc::new(Engine::new(&root).unwrap());
        let workspace = engine
            .open_workspace(vvorkflow_protocol::OpenWorkspace {
                approve: Some(true),
                watch: None,
                path: outside.to_str().unwrap().to_owned(),
                picked_folder_version: None,
            })
            .unwrap();
        let remotes = Arc::new(Remotes::default());
        let (_, old) = remotes.admit(&engine, 1);
        engine
            .forget_workspace(vvorkflow_protocol::ForgetWorkspace { key: workspace.key })
            .unwrap();
        let (_, _new) = remotes.admit(&engine, 2);
        assert!(
            !remotes
                .stale_ended(&engine, Duration::from_millis(50))
                .await
        );
        let waiting = {
            let (remotes, engine) = (Arc::clone(&remotes), Arc::clone(&engine));
            tokio::spawn(async move { remotes.stale_ended(&engine, END_TIME).await })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        drop(old);
        assert!(waiting.await.unwrap());
    }
}
