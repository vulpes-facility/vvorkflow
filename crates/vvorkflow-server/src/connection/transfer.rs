//! Bounded transfer work and idle handles of one authenticated connection.

use std::sync::{Arc, Mutex};
use std::time::Instant;
use tokio::sync::{Notify, Semaphore};
use vvorkflow_engine::Grant;
use vvorkflow_engine::transfer::{Download, Publication, TransferReads, TransferWrites, Upload};
use vvorkflow_protocol::{EngineError, locks};

use super::dispatch::{Handled, Reader};
use super::{ConnectionGrant, Lifetime, admitted};

pub(super) enum Work {
    Read(Download),
    Write(Upload),
}

struct Access {
    lifetime: Lifetime,
    grant: ConnectionGrant,
}

impl Publication for Access {
    fn active(&self) -> bool {
        self.lifetime.while_open(|| self.grant.holds()) == Some(true)
    }

    fn publish<T>(&self, run: impl FnOnce() -> Result<T, EngineError>) -> Result<T, EngineError> {
        // The grant can end during a file sync, before the socket task
        // observes the change and starts its own shutdown.
        self.lifetime
            .while_open(|| {
                if self.grant.holds() {
                    run()
                } else {
                    Err(EngineError::denied("The device permissions changed."))
                }
            })
            .ok_or_else(|| EngineError::unavailable("The connection closed."))?
    }
}

#[derive(Default)]
struct State {
    reads: TransferReads,
    writes: TransferWrites,
}

impl State {
    fn deadline(&self) -> Option<Instant> {
        self.reads
            .deadline()
            .into_iter()
            .chain(self.writes.deadline())
            .min()
    }
}

/// One transfer part per connection. A client cannot fill the worker pool
/// with requests that wait for the same cursor or file.
pub(super) struct Transfers {
    slot: Arc<Semaphore>,
    state: Mutex<State>,
    changed: Notify,
}

impl Default for Transfers {
    fn default() -> Self {
        Self {
            slot: Arc::new(Semaphore::new(1)),
            state: Mutex::default(),
            changed: Notify::new(),
        }
    }
}

impl Transfers {
    pub(super) async fn expire(self: &Arc<Self>) {
        loop {
            // An active worker wakes us after it releases the handle.
            let deadline = self
                .state
                .try_lock()
                .ok()
                .and_then(|state| state.deadline());
            if let Some(at) = deadline {
                tokio::select! {
                    () = self.changed.notified() => (),
                    () = tokio::time::sleep_until(at.into()) => {
                        let transfers = Arc::clone(self);
                        let _ = tokio::task::spawn_blocking(move || {
                            let mut state = locks::lock(&transfers.state);
                            let now = Instant::now();
                            state.reads.expire(now);
                            state.writes.expire(now);
                        }).await;
                    },
                }
            } else {
                self.changed.notified().await;
            }
        }
    }
}

impl Drop for Transfers {
    fn drop(&mut self) {
        // There are no workers left. Flushing and removing the remaining
        // stages can still require disk I/O after a disconnect.
        let mut state = locks::lock(&self.state);
        if state.deadline().is_some()
            && let Ok(runtime) = tokio::runtime::Handle::try_current()
        {
            let remaining = std::mem::take(&mut *state);
            runtime.spawn_blocking(move || drop(remaining));
        }
    }
}

pub(super) async fn handle(reader: &mut Reader<'_>, id: u64, request: Work) -> Handled {
    let engine = Arc::clone(&reader.shared.engine);
    let attached = reader.attached;
    let admission = attached.admission;
    let access = Access {
        lifetime: attached.lifetime.clone(),
        grant: attached.grant(),
    };
    if attached.remote.is_none() {
        return reader
            .answer(
                id,
                Err(EngineError::denied("Transfers need a remote connection.")),
            )
            .await;
    }
    let transfers = Arc::clone(&attached.transfers);
    let Ok(slot) = Arc::clone(&transfers.slot).try_acquire_owned() else {
        return reader
            .answer(
                id,
                Err(EngineError::failed(
                    "Wait for the current transfer request.",
                )),
            )
            .await;
    };
    reader.on_worker(id, move || {
        let result = admitted(&engine, admission, || {
            if !access.active() {
                return Err(EngineError::unavailable("The connection closed."));
            }
            let mut state = locks::lock(&transfers.state);
            match request {
                Work::Read(read) => state.reads.handle(&engine, read, || access.active()),
                Work::Write(write) => state.writes.handle(&engine, write, &access),
            }
        });
        drop(slot);
        transfers.changed.notify_one();
        result
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_protocol::ErrorCode;

    #[test]
    fn a_worker_cannot_publish_after_revocation_even_before_socket_shutdown() {
        let (sender, receiver) = tokio::sync::watch::channel(());
        let access = Access {
            lifetime: Lifetime::open(),
            grant: ConnectionGrant::new(None, Some(receiver)),
        };
        assert!(access.active());
        access.publish(|| Ok(())).unwrap();
        drop(sender);
        assert!(!access.active());
        let error = access.publish::<()>(|| panic!("revoked")).unwrap_err();
        assert_eq!(error.code, ErrorCode::PermissionDenied);
        access.lifetime.close(|| ());
        let error = access.publish::<()>(|| panic!("closed")).unwrap_err();
        assert_eq!(error.code, ErrorCode::Unavailable);
    }
}
