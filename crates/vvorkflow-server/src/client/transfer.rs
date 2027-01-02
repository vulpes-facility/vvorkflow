//! A remote window captures its current connection before asking the user
//! for a file or queuing a job. The transfer opens a second socket only for
//! that connection. Neither end can resume the job on another connection.

mod upload;
use super::pace::{self, Pace};

use super::{EngineClient, Flow, Pending, Target, stopped};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::de::DeserializeOwned;
use std::sync::{Arc, Weak};
use std::time::Duration;
use tokio::sync::{Semaphore, watch};
use tokio::time::Instant;
use vvorkflow_protocol::{
    Done, EngineError, MAX_RANGE, Permission, Request, SMALL_FILE, SmallRead, SmallSource,
    TransferAbortRead, TransferFiles, TransferList, TransferPage, TransferPart, TransferRead,
    TransferReadSmall, locks,
};

const QUIET: Duration = Duration::from_secs(2);

/// The sender lives only while the socket can take another request. A
/// receiver cannot keep a window, a stream or a connection alive.
type Lifetime = watch::Receiver<()>;

fn lifetime(pending: &Pending) -> Result<Lifetime, EngineError> {
    let mut state = locks::lock(pending);
    if state.gone {
        return Err(stopped());
    }
    Ok(state
        .until_end
        .get_or_insert_with(|| watch::channel(()).0)
        .subscribe())
}

// The protocol carries bytes, with no indication of their origin. Recognize
// only complete focus and cursor position reports. Never change the input.
fn automatic(encoded: &str) -> bool {
    if encoded.len() > 64 {
        return false;
    }
    let mut bytes = [0; 48];
    let Ok(length) = STANDARD.decode_slice(encoded, &mut bytes) else {
        return false;
    };
    let Some(report) = bytes[..length].strip_prefix(b"\x1b[") else {
        return false;
    };
    if matches!(report, b"I" | b"O") {
        return true;
    }
    let Some(position) = report.strip_suffix(b"R") else {
        return false;
    };
    let mut parts = position
        .strip_prefix(b"?")
        .unwrap_or(position)
        .split(|&b| b == b';');
    let number = |v: &[u8]| !v.is_empty() && v.iter().all(u8::is_ascii_digit);
    parts.next().is_some_and(number) && parts.next().is_some_and(number) && parts.next().is_none()
}

impl Flow {
    pub(super) fn terminal_input(&self, encoded: &str) {
        if !encoded.is_empty() && !automatic(encoded) {
            *locks::lock(&self.last_input) = Some(Instant::now());
        }
    }

    fn active(&self) -> bool {
        locks::lock(&self.last_input).is_some_and(|last| last.elapsed() < QUIET)
    }
}

/// A single-use target from an open remote window. Capture it at selection
/// time, including for a job that must wait for an earlier transfer.
pub struct TransferTarget {
    client: EngineClient,
    window: Lifetime,
    flow: Weak<Flow>,
}

impl EngineClient {
    async fn window_lifetime(&self) -> Result<Lifetime, EngineError> {
        let slot = self.connection.lock().await;
        lifetime(&slot.current.as_ref().ok_or_else(stopped)?.pending)
    }

    /// Use this connection's live terminal attachment. Each IPC part can
    /// make one short write. Give its actual end to the caller so it can
    /// check focus and cancellation before sending any more bytes.
    pub(super) async fn image_request(
        &self,
        request: Request,
    ) -> Result<serde_json::Value, EngineError> {
        let mut window = self.window_lifetime().await?;
        let send = async {
            // Each connection has one transfer slot. A discard or a
            // confirmation must take the same turn as the next part,
            // even when a user cancels and immediately pastes again.
            let mut pace = self.flow.image_pace.lock().await;
            let Request::StageImage(mut part) = request else {
                return self.issue(request, None, false).await;
            };
            if part.offset == 0 {
                *pace = Pace::default();
            }
            if part.total > pace::FIRST && pace.needs_probe() {
                let (shortest, _) = pace::probe(|hello| async move {
                    let response = self.issue(hello, None, false).await?;
                    serde_json::from_value(response)
                        .map_err(|_| EngineError::failed("Invalid hello reply."))
                })
                .await?;
                pace.calibrate(shortest);
            }
            let budget = pace.budget(self.flow.active());
            if part.data.len() > (MAX_RANGE as usize).div_ceil(3) * 4 {
                return Err(EngineError::too_large("The image part is too large."));
            }
            if part.data.len() >= (budget as usize).div_ceil(3) * 4 {
                let data = STANDARD
                    .decode(&part.data)
                    .map_err(|_| EngineError::invalid("Invalid Base64 data."))?;
                if data.len() > budget as usize {
                    part.data = STANDARD.encode(&data[..budget as usize]);
                }
            }
            let length = part.data.len();
            let start = Instant::now();
            let value = self.issue(Request::StageImage(part), None, false).await?;
            pace.measure(length, start.elapsed());
            Ok(value)
        };
        tokio::select! {
            biased;
            _ = window.changed() => Err(stopped()),
            result = send => result,
        }
    }

    pub async fn transfer_target(&self) -> Result<TransferTarget, EngineError> {
        let mut client = match &self.target {
            Target::Remote { address, token } => Self::remote(address.clone(), token.clone()),
            Target::Direct { peer, .. } => Self::direct(peer.clone()),
            _ => return Err(EngineError::invalid("Transfers need a remote window.")),
        };
        let window = self.window_lifetime().await?;
        // Even if a caller drops its request future, the next part waits for
        // the answer, or for the death of this connection.
        client.open = Arc::new(Semaphore::new(1));
        Ok(TransferTarget {
            client,
            window,
            flow: Arc::downgrade(&self.flow),
        })
    }
}

impl TransferTarget {
    pub async fn closed(&self) {
        let _ = self.window.clone().changed().await;
    }

    pub async fn connect(mut self) -> Result<TransferClient, EngineError> {
        let connection = tokio::select! {
            biased;
            _ = self.window.changed() => return Err(stopped()),
            opened = self.client.establish() => opened?,
        };
        let socket = lifetime(&connection.pending)?;
        self.client.connection.get_mut().current = Some(connection);
        let client = Arc::new(self.client);
        // Close the socket even while the job waits at a conflict dialog.
        // Dropping the job itself ends the monitor through the socket.
        let weak = Arc::downgrade(&client);
        let mut end = self.window.clone();
        let mut idle = socket.clone();
        tokio::spawn(async move {
            tokio::select! {
                _ = end.changed() => if let Some(client) = weak.upgrade() {
                    client.close().await;
                },
                _ = idle.changed() => (),
            }
        });
        let mut transfer = TransferClient {
            client,
            window: self.window,
            socket,
            flow: self.flow,
            pace: Pace::default(),
            uploads: upload::Uploads::default(),
            permissions: None,
        };
        transfer.calibrate().await?;
        Ok(transfer)
    }
}

/// The only public operations of this connection are transfer operations.
/// Each of them requires the previous answer before it can send a request.
pub struct TransferClient {
    client: Arc<EngineClient>,
    window: Lifetime,
    socket: Lifetime,
    flow: Weak<Flow>,
    pace: Pace,
    uploads: upload::Uploads,
    permissions: Option<Vec<Permission>>,
}

/// A cancellation check for disk work. It does not keep either connection alive.
#[derive(Clone)]
pub struct TransferLifetime {
    window: Lifetime,
    socket: Lifetime,
}

impl TransferLifetime {
    pub fn is_closed(&self) -> bool {
        self.window.has_changed().is_err() || self.socket.has_changed().is_err()
    }

    pub async fn closed(&self) {
        let mut window = self.window.clone();
        let mut socket = self.socket.clone();
        tokio::select! {
            _ = window.changed() => (),
            _ = socket.changed() => (),
        }
    }
}

impl TransferClient {
    pub fn lifetime(&self) -> TransferLifetime {
        TransferLifetime {
            window: self.window.clone(),
            socket: self.socket.clone(),
        }
    }

    pub fn allows(&self, permission: Permission) -> bool {
        self.permissions
            .as_ref()
            .is_none_or(|permissions| permissions.contains(&permission))
    }

    /// A completed or cancelled job promptly releases the remote stage
    /// handles, even if the interactive window remains connected.
    pub async fn close(self) {
        self.client.close().await;
    }

    // Independent small requests distinguish a lasting delay change from
    // a slower link. They never overlap a file part or include TLS setup.
    async fn calibrate(&mut self) -> Result<(), EngineError> {
        if !self.pace.needs_probe() {
            return Ok(());
        }
        let (shortest, permissions) = pace::probe(|hello| self.issue(hello)).await?;
        self.permissions = permissions;
        self.pace.calibrate(shortest);
        Ok(())
    }

    pub fn is_closed(&self) -> bool {
        self.lifetime().is_closed()
    }

    pub async fn closed(&self) {
        self.lifetime().closed().await;
    }

    async fn issue<T: DeserializeOwned>(&self, request: Request) -> Result<T, EngineError> {
        let result = tokio::select! {
            biased;
            () = self.closed() => return Err(stopped()),
            answer = self.client.issue(request, None, false) => answer?,
        };
        serde_json::from_value(result)
            .map_err(|_| EngineError::failed("The engine sent an invalid transfer answer."))
    }

    /// The next budget in file bytes. Recheck it after a local disk wait.
    pub fn budget(&self) -> u32 {
        self.pace
            .budget(self.flow.upgrade().is_some_and(|flow| flow.active()))
    }

    pub async fn list(&mut self, list: TransferList) -> Result<TransferPage, EngineError> {
        self.issue(Request::TransferList(list)).await
    }

    pub async fn read(&mut self, mut read: TransferRead) -> Result<TransferPart, EngineError> {
        self.calibrate().await?;
        read.length = read.length.min(self.budget());
        let length = read.length as usize;
        let revision = read.revision.clone();
        let start = Instant::now();
        let part: TransferPart = self.issue(Request::TransferRead(read)).await?;
        let padding = part.data.bytes().rev().take_while(|&b| b == b'=').count();
        if !part.data.len().is_multiple_of(4)
            || padding > 2
            || (part.data.len() / 4 * 3).saturating_sub(padding) > length
            || part.revision.is_empty()
            || revision.is_some_and(|previous| previous != part.revision)
        {
            return Err(EngineError::failed("The engine sent an invalid file part."));
        }
        self.pace.measure(part.data.len(), start.elapsed());
        Ok(part)
    }

    /// Divide an ordered batch again if a key arrives while the caller
    /// prepares it. Each file result keeps the index of the original path.
    pub async fn read_small(
        &mut self,
        read: TransferReadSmall,
    ) -> Result<TransferFiles, EngineError> {
        if read.sources.is_empty() || read.sources.len() > vvorkflow_protocol::SMALL_BATCH {
            return Err(EngineError::invalid("A batch needs 1 to 64 files."));
        }
        let mut reads = Vec::with_capacity(read.sources.len());
        let mut rest = read.sources.as_slice();
        while !rest.is_empty() {
            self.calibrate().await?;
            let mut budget = self.budget();
            let count = rest
                .iter()
                .map(|item| item.size)
                .take_while(|size| {
                    if *size > budget {
                        return false;
                    }
                    budget -= *size;
                    true
                })
                .count();
            if count == 0 {
                // A single 16 KiB file can be larger than the current
                // budget. Read it with the same checks as a large file.
                let result = self.one(&read.worktree, &rest[0]).await;
                reads.push(match result {
                    Ok(data) => SmallRead::File { data },
                    Err(error) if self.is_closed() => return Err(error),
                    Err(error) => SmallRead::Failed {
                        reason: error.message,
                    },
                });
                rest = &rest[1..];
                continue;
            }
            let (next, later) = rest.split_at(count);
            let batch = TransferReadSmall {
                worktree: read.worktree.clone(),
                sources: next.to_vec(),
            };
            let start = Instant::now();
            let files: TransferFiles = self.issue(Request::TransferReadSmall(batch)).await?;
            if files.reads.len() != next.len() {
                return Err(EngineError::failed(
                    "The engine sent an incomplete transfer answer.",
                ));
            }
            let bytes = files
                .reads
                .iter()
                .map(|file| match file {
                    SmallRead::File { data } => data.len(),
                    SmallRead::Failed { .. } => 0,
                })
                .sum();
            self.pace.measure(bytes, start.elapsed());
            reads.extend(files.reads);
            rest = later;
        }
        Ok(TransferFiles { reads })
    }

    async fn one(&mut self, worktree: &str, source: &SmallSource) -> Result<String, EngineError> {
        if source.size > SMALL_FILE {
            return Err(EngineError::too_large("The file exceeds 16 KiB."));
        }
        let mut bytes = Vec::new();
        let mut revision = None;
        while bytes.len() < source.size as usize {
            let part = self
                .read(TransferRead {
                    worktree: worktree.into(),
                    path: source.path.clone(),
                    offset: bytes.len().to_string(),
                    length: source.size - bytes.len() as u32,
                    revision,
                })
                .await?;
            if part.size != source.size.to_string() || part.data.is_empty() {
                self.abort_read(TransferAbortRead {
                    worktree: worktree.into(),
                    token: part.revision,
                })
                .await?;
                return Err(EngineError::conflict("The transfer source changed."));
            }
            revision = Some(part.revision);
            STANDARD
                .decode_vec(part.data, &mut bytes)
                .map_err(|_| EngineError::failed("The engine sent invalid file data."))?;
        }
        if bytes.len() != source.size as usize {
            return Err(EngineError::failed(
                "The engine sent the wrong number of bytes.",
            ));
        }
        Ok(STANDARD.encode(bytes))
    }

    pub async fn abort_read(&mut self, abort: TransferAbortRead) -> Result<Done, EngineError> {
        self.issue(Request::TransferAbortRead(abort)).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn only_input_starts_the_short_budget_and_reports_do_not_extend_it() {
        let flow = Flow::default();
        for data in [
            b"".as_slice(),
            b"\x1b[I",
            b"\x1b[O",
            b"\x1b[10;5R",
            b"\x1b[?10;5R",
        ] {
            flow.terminal_input(&STANDARD.encode(data));
            assert!(!flow.active());
        }
        for data in [
            b"q".as_slice(),
            b"\x1b[A",
            b"\x1b[1;5C",
            b"\x1b[Ia",
            b"\x1b[1;R",
            b"\x1b[1;2;3R",
            b"\x1b[1;2Rx",
            &[0; 4096],
        ] {
            flow.terminal_input(&STANDARD.encode(data));
            tokio::time::advance(QUIET - Duration::from_millis(1)).await;
            assert!(flow.active());
            flow.terminal_input(&STANDARD.encode(b"\x1b[4;3R"));
            tokio::time::advance(Duration::from_millis(1)).await;
            assert!(!flow.active());
        }
    }
}
