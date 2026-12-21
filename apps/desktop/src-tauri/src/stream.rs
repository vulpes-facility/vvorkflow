//! The stream of the web UI on the channel of the Tauri IPC
//! (`docs/architecture/protocol.md`, rule 11): the app core sends the events
//! and the frames of the engines in batches, because each channel message
//! costs an evaluation of script in the WebView, and from 1 KiB a fetch
//! through its network service too. A batch goes at once when the web UI
//! took every earlier batch; while it did not, at most one batch goes in
//! each frame time.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::Notify;
use vvorkflow_server::StreamSink;

/// The least time between two batches while the web UI did not take the
/// last one: the frame time of a display at 60 Hz. The web UI shows the
/// output at most once in each frame, so a second batch in one frame costs
/// CPU and shows nothing sooner (`docs/architecture/limits.md`).
const FRAME_TIME: Duration = Duration::from_millis(16);

/// The most bytes of the messages of one batch, with their lengths, unless
/// one message alone is larger: the bytes that the web UI can have to take
/// before the app core stops to read the engines.
const BATCH_LIMIT: usize = vvorkflow_server::STREAM_LIMIT;

/// The messages that wait for the next batch, the bytes of the sent
/// messages that the web UI did not take yet, and the end of the frame time
/// of the last batch.
#[derive(Default)]
struct Batches {
    ready: VecDeque<Vec<u8>>,
    untaken: usize,
    next: Option<Instant>,
}

impl Batches {
    fn push(&mut self, message: Vec<u8>) {
        self.ready.push_back(message);
    }

    /// Takes away `bytes` of the sent messages that the web UI took.
    fn taken(&mut self, bytes: usize) {
        self.untaken = self.untaken.saturating_sub(bytes);
    }

    /// When the next batch is due, if a message waits for it and the web UI
    /// did not take every earlier batch.
    fn due(&self) -> Option<Instant> {
        if self.ready.is_empty() || self.untaken == 0 {
            None
        } else {
            self.next
        }
    }

    /// The batch at `now`: the waiting messages in their order, each after
    /// its length as 4 bytes in big-endian order, up to [`BATCH_LIMIT`].
    /// None while no message waits, or while the web UI did not take every
    /// earlier batch and the frame time of the last batch did not pass.
    fn take(&mut self, now: Instant) -> Option<Vec<u8>> {
        let waits = self.untaken > 0 && self.next.is_some_and(|next| now < next);
        if self.ready.is_empty() || waits {
            return None;
        }
        let mut batch = Vec::new();
        while let Some(message) = self.ready.front() {
            if !batch.is_empty() && batch.len() + 4 + message.len() > BATCH_LIMIT {
                break;
            }
            let message = self.ready.pop_front().unwrap_or_default();
            let length = u32::try_from(message.len()).unwrap_or(u32::MAX);
            batch.extend_from_slice(&length.to_be_bytes());
            batch.extend_from_slice(&message);
            self.untaken += message.len();
        }
        self.next = Some(now + FRAME_TIME);
        Some(batch)
    }
}

/// The batches of one channel, and the task that sends a batch when its
/// frame time ends.
struct Pacer {
    batches: Mutex<Batches>,
    wake: Notify,
    send: Box<dyn Fn(Vec<u8>) + Send + Sync>,
}

impl Pacer {
    fn batches(&self) -> std::sync::MutexGuard<'_, Batches> {
        self.batches
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Sends the batch that is due now, if any, and else wakes the task for
    /// the end of the frame time. The lock stays while the batch goes, so
    /// the batches keep their order.
    fn flush(&self, mut batches: std::sync::MutexGuard<'_, Batches>) {
        if let Some(batch) = batches.take(Instant::now()) {
            (self.send)(batch);
        } else if batches.due().is_some() {
            self.wake.notify_one();
        }
    }

    async fn run(self: Arc<Self>) {
        loop {
            let due = self.batches().due();
            match due {
                Some(due) => tokio::time::sleep_until(due.into()).await,
                None => {
                    self.wake.notified().await;
                    continue;
                }
            }
            let mut batches = self.batches();
            if let Some(batch) = batches.take(Instant::now()) {
                (self.send)(batch);
            }
        }
    }
}

/// The sink of the stream for the channel of the web UI, with the task of
/// its pacer, which stops with the sink.
struct Paced {
    pacer: Arc<Pacer>,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl Drop for Paced {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl StreamSink for Paced {
    fn send(&self, bytes: Vec<u8>) {
        let mut batches = self.pacer.batches();
        batches.push(bytes);
        self.pacer.flush(batches);
    }

    fn taken(&self, bytes: usize) {
        let mut batches = self.pacer.batches();
        batches.taken(bytes);
        self.pacer.flush(batches);
    }
}

/// The sink of the stream for the channel of the web UI: it sends the
/// messages of the stream in batches.
pub fn sink(channel: Channel<InvokeResponseBody>) -> impl StreamSink + 'static {
    let pacer = Arc::new(Pacer {
        batches: Mutex::default(),
        wake: Notify::new(),
        send: Box::new(move |batch| {
            let _ = channel.send(InvokeResponseBody::Raw(batch));
        }),
    });
    let task = tauri::async_runtime::spawn(Arc::clone(&pacer).run());
    Paced { pacer, task }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn batch(messages: &[&[u8]]) -> Vec<u8> {
        let mut batch = Vec::new();
        for message in messages {
            batch.extend_from_slice(&(message.len() as u32).to_be_bytes());
            batch.extend_from_slice(message);
        }
        batch
    }

    /// While the web UI did not take the last batch, the messages of the
    /// next frame time wait, and go in their order as one batch when it
    /// ends.
    #[test]
    fn the_messages_of_one_frame_go_as_one_batch_while_the_web_ui_is_busy() {
        let mut batches = Batches::default();
        let start = Instant::now();
        batches.push(b"{\"event\":1}".to_vec());
        assert_eq!(batches.take(start), Some(batch(&[b"{\"event\":1}"])));
        batches.push(b"\x00output 1".to_vec());
        batches.push(b"\x00output 2".to_vec());
        assert_eq!(batches.take(start + FRAME_TIME / 2), None);
        assert_eq!(batches.due(), Some(start + FRAME_TIME));
        assert_eq!(
            batches.take(start + FRAME_TIME),
            Some(batch(&[b"\x00output 1", b"\x00output 2"]))
        );
        assert_eq!(batches.due(), None);
    }

    /// When the web UI took every earlier batch, the next one goes at once,
    /// so an echo waits for no frame time.
    #[test]
    fn a_batch_goes_at_once_when_the_web_ui_took_the_earlier_ones() {
        let mut batches = Batches::default();
        let start = Instant::now();
        batches.push(b"\x00output 1".to_vec());
        assert!(batches.take(start).is_some());
        batches.push(b"\x00echo".to_vec());
        let soon = start + Duration::from_millis(2);
        assert_eq!(batches.take(soon), None);
        batches.taken(4);
        assert_eq!(batches.take(soon), None);
        batches.taken(5);
        assert_eq!(batches.due(), None);
        assert_eq!(batches.take(soon), Some(batch(&[b"\x00echo"])));
    }

    /// A batch holds at most [`BATCH_LIMIT`] bytes, or one larger message.
    /// The rest goes in the next frame.
    #[test]
    fn a_batch_holds_at_most_the_limit() {
        let mut batches = Batches::default();
        let start = Instant::now();
        let large = vec![1; BATCH_LIMIT + 1];
        let half = vec![2; BATCH_LIMIT / 2];
        batches.push(large.clone());
        batches.push(half.clone());
        batches.push(half.clone());
        assert_eq!(batches.take(start), Some(batch(&[&large])));
        assert_eq!(batches.take(start + FRAME_TIME), Some(batch(&[&half])));
        assert_eq!(batches.due(), Some(start + FRAME_TIME * 2));
        assert_eq!(batches.take(start + FRAME_TIME * 2), Some(batch(&[&half])));
        assert_eq!(batches.due(), None);
    }
}
