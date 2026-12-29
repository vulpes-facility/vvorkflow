//! Bounded transfer work and idle handles of one authenticated connection.

use std::sync::{Arc, Mutex};
use std::time::Instant;
use tokio::sync::{Notify, Semaphore};
use vvorkflow_engine::transfer::{Download, TransferReads};
use vvorkflow_protocol::{EngineError, locks};

use super::admitted;
use super::dispatch::{Handled, Reader};

/// One transfer part per connection. A client cannot fill the worker pool
/// with requests that wait for the same cursor or file.
pub(super) struct Transfers {
    slot: Arc<Semaphore>,
    reads: Mutex<TransferReads>,
    changed: Notify,
}

impl Default for Transfers {
    fn default() -> Self {
        Self {
            slot: Arc::new(Semaphore::new(1)),
            reads: Mutex::default(),
            changed: Notify::new(),
        }
    }
}

impl Transfers {
    pub(super) async fn expire(&self) {
        loop {
            // An active worker wakes us after it releases the handle.
            let deadline = self.reads.try_lock().ok().and_then(|mut reads| {
                reads.expire(Instant::now());
                reads.deadline()
            });
            if let Some(at) = deadline {
                tokio::select! {
                    () = self.changed.notified() => (),
                    () = tokio::time::sleep_until(at.into()) => (),
                }
            } else {
                self.changed.notified().await;
            }
        }
    }
}

pub(super) async fn handle(reader: &mut Reader<'_>, id: u64, request: Download) -> Handled {
    let engine = Arc::clone(&reader.shared.engine);
    let attached = reader.attached;
    let (lifetime, admission) = (attached.lifetime.clone(), attached.admission);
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
            let active = || lifetime.while_open(|| ()).is_some();
            if !active() {
                return Err(EngineError::unavailable("The connection closed."));
            }
            locks::lock(&transfers.reads).handle(&engine, request, active)
        });
        drop(slot);
        transfers.changed.notify_one();
        result
    })
}
