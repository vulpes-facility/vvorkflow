//! What the owner shares from this computer, as the owner changes it on the
//! local access endpoint (`docs/architecture/peers.md`, "Shared
//! workspaces"), and the remote connections that a hide ends before the
//! owner gets the answer.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;
use vvorkflow_engine::{Admission, Engine, SharingStatus};

use crate::access::{ShareStatus, SharedWorkspace, SharingAction, SharingState};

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

    pub(crate) fn register(self: &Arc<Self>, client: u64, admission: Admission) -> Registration {
        self.live().insert(client, admission);
        Registration {
            remotes: Arc::clone(self),
            client,
        }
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

/// Does a sharing action of the owner, and answers the list after it. A
/// hide answers only after the remote connections that it ends are gone.
pub(crate) async fn apply(
    engine: &Arc<Engine>,
    remotes: &Remotes,
    action: SharingAction,
) -> Result<SharingState, String> {
    let worker = Arc::clone(engine);
    tokio::task::spawn_blocking(move || {
        match action {
            SharingAction::ReadSharing => Ok(()),
            SharingAction::HideWorkspace { key } => {
                worker.change_hidden(|store| store.set_hidden(&key, true))
            }
            SharingAction::ShowWorkspace { key } => {
                worker.change_hidden(|store| store.set_hidden(&key, false))
            }
            SharingAction::ShareWorkspace { key } => worker.share_recent(&key),
            SharingAction::ResetHidden => worker.change_hidden(|store| store.reset()),
        }
        .map_err(|failure| failure.message)
    })
    .await
    .map_err(|failure| format!("The change stopped: {failure}"))??;
    if !remotes.stale_ended(engine, END_TIME).await {
        return Err(
            "The change is saved, but a connection of another device has not ended yet.".into(),
        );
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
            })
            .unwrap();
        let remotes = Arc::new(Remotes::default());
        let old = remotes.register(1, engine.admission());
        engine
            .forget_workspace(vvorkflow_protocol::ForgetWorkspace { key: workspace.key })
            .unwrap();
        let _new = remotes.register(2, engine.admission());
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
