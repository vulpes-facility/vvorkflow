//! A remote window captures its current connection before asking the user
//! for a file or queuing a job. The transfer opens a second socket only for
//! that connection. Neither end can resume the job on another connection.

use super::{ANSWER, EngineClient, Flow, Pending, Target, stopped};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::de::DeserializeOwned;
use std::sync::{Arc, Weak};
use std::time::Duration;
use tokio::sync::{Semaphore, watch};
use tokio::time::Instant;
use vvorkflow_protocol::{
    Done, EngineError, Hello, MAX_RANGE, PROTOCOL_VERSION, Request, SMALL_FILE, SmallRead,
    SmallSource, TransferAbortRead, TransferFiles, TransferList, TransferPage, TransferPart,
    TransferRead, TransferReadSmall, Welcome, locks,
};

const QUIET: Duration = Duration::from_secs(2);
const FIRST: u32 = 8 * 1024;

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

impl Flow {
    pub(super) fn terminal_activity(&self) {
        *locks::lock(&self.terminal) = Some(Instant::now());
    }

    fn active(&self) -> bool {
        locks::lock(&self.terminal).is_some_and(|last| last.elapsed() < QUIET)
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
    pub async fn transfer_target(&self) -> Result<TransferTarget, EngineError> {
        let mut client = match &self.target {
            Target::Remote { address, token } => Self::remote(address.clone(), token.clone()),
            Target::Direct { peer, .. } => Self::direct(peer.clone()),
            _ => return Err(EngineError::invalid("Transfers need a remote window.")),
        };
        let slot = self.connection.lock().await;
        let window = lifetime(&slot.current.as_ref().ok_or_else(stopped)?.pending)?;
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
        };
        // A small request on the established connection measures the round
        // trip without TLS setup, disk access or a large part.
        for _ in 0..3 {
            let start = Instant::now();
            let hello = transfer.issue::<Welcome>(Request::Hello(Hello {
                protocol: PROTOCOL_VERSION,
            }));
            let welcome = tokio::time::timeout(ANSWER, hello)
                .await
                .map_err(|_| stopped())??;
            if welcome.protocol != PROTOCOL_VERSION {
                return Err(EngineError::failed("The transfer protocol changed."));
            }
            transfer.pace.base = transfer.pace.base.min(start.elapsed());
        }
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
}

impl TransferClient {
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
        read.length = read.length.min(self.budget());
        let start = Instant::now();
        let part: TransferPart = self.issue(Request::TransferRead(read)).await?;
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

/// Estimate the time on the wire from the round trip less the base latency.
/// Use encoded bytes so the estimate includes Base64. Keep one estimate for
/// both budgets. The very next send after a key uses the short budget.
struct Pace {
    base: Duration,
    bytes_per_ms: Option<f64>,
    growth: u32,
}

impl Default for Pace {
    fn default() -> Self {
        Self {
            base: Duration::MAX,
            bytes_per_ms: None,
            growth: FIRST,
        }
    }
}

impl Pace {
    fn budget(&self, active: bool) -> u32 {
        let Some(rate) = self.bytes_per_ms else {
            return FIRST;
        };
        let millis = if active { 12.0 } else { 94.0 };
        ((rate * millis * 0.75) as u32).clamp(FIRST, self.growth)
    }

    fn measure(&mut self, encoded: usize, elapsed: Duration) {
        if encoded < FIRST as usize {
            return;
        }
        self.base = self.base.min(elapsed);
        // Even a probe with an unusually long RTT cannot make the next
        // part more than four times the last payload (3/4 of Base64).
        self.growth = ((encoded * 3).min(MAX_RANGE as usize)) as u32;
        let millis = elapsed.saturating_sub(self.base).as_secs_f64() * 1000.0;
        let sample = encoded as f64 / millis.max(1.0);
        self.bytes_per_ms = Some(match self.bytes_per_ms {
            // Reduce the part at once after a large delay. Smooth small
            // fluctuations of either sign from scheduling and disk I/O.
            Some(previous) if (0.70..=1.30).contains(&(sample / previous)) => {
                0.75 * previous + 0.25 * sample
            }
            Some(previous) if sample > previous => sample.min(previous * 4.0),
            _ => sample,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_changes_the_next_part_even_when_the_last_one_was_large() {
        let base = Duration::from_millis(50);
        let mut pace = Pace {
            base,
            ..Pace::default()
        };
        assert_eq!(pace.budget(false), FIRST);
        pace.measure(12_000, base + Duration::from_millis(12));
        assert_eq!(pace.budget(false), 36_000);
        pace.measure(48_000, base + Duration::from_millis(48));
        let quiet = pace.budget(false);
        assert_eq!(quiet, 70_500);
        assert!(f64::from(quiet) / 0.75 / 144_000.0 >= 0.60);
        assert_eq!(pace.budget(true), 9_000);
        pace.measure(12_000, base + Duration::from_millis(25));
        assert_eq!(pace.budget(true), FIRST);
        assert!(pace.budget(false) < quiet / 2);
    }

    #[test]
    fn a_fast_link_grows_to_the_range_limit_and_an_empty_file_is_no_sample() {
        let mut pace = Pace {
            base: Duration::from_millis(50),
            ..Pace::default()
        };
        for _ in 0..10 {
            let encoded = pace.budget(true).div_ceil(3) * 4;
            pace.measure(encoded as usize, pace.base);
        }
        pace.measure(0, Duration::from_secs(5));
        assert_eq!(pace.budget(true), MAX_RANGE);
        assert_eq!(pace.budget(false), MAX_RANGE);
    }

    #[tokio::test(start_paused = true)]
    async fn a_terminal_is_quiet_after_two_seconds() {
        let flow = Flow::default();
        assert!(!flow.active());
        flow.terminal_activity();
        tokio::time::advance(QUIET - Duration::from_millis(1)).await;
        assert!(flow.active());
        tokio::time::advance(Duration::from_millis(1)).await;
        assert!(!flow.active());
    }
}
