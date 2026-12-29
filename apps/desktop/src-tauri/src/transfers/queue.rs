//! Each workbench generation has its own FIFO. A ticket lives for one
//! confirmed selection, including while its name question is open.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::sync::{Notify, oneshot, watch};
use vvorkflow_protocol::{EngineError, locks};

use super::{Direction, Result, stopped};

pub(super) type Signal = Arc<dyn Fn() + Send + Sync>;

pub(crate) fn id() -> Result<String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| EngineError::failed("Cannot create a transfer ID."))?;
    Ok(format!("{:032x}", u128::from_ne_bytes(bytes)))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Progress {
    pub id: String,
    pub direction: Direction,
    pub name: String,
    pub files: usize,
    pub folders: usize,
    pub bytes: String,
    pub file: Option<FileProgress>,
    pub queued: usize,
    pub question: Option<Question>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct FileProgress {
    pub done: String,
    pub total: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Question {
    pub key: String,
    pub name: String,
    pub suggestion: String,
    pub reason: String,
    pub expired: bool,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Answer {
    Rename { name: String },
    Retry,
    Skip,
    Cancel,
}

struct Slot {
    progress: Progress,
    start: Arc<Notify>,
    stop: watch::Sender<bool>,
    answer: Option<oneshot::Sender<Answer>>,
}

#[derive(Default)]
struct State {
    jobs: VecDeque<Slot>,
    dropped: Option<(String, Vec<PathBuf>)>,
    retired: bool,
}

#[derive(Default)]
pub(crate) struct Jobs(Mutex<State>);

/// Only the workbench owns this value. Replacing or closing it retires even
/// the commands that still have a reference to Jobs.
#[derive(Default)]
pub(crate) struct Owner(pub Arc<Jobs>);

impl Drop for Owner {
    fn drop(&mut self) {
        let mut state = locks::lock(&self.0.0);
        state.retired = true;
        state.dropped = None;
        for job in state.jobs.drain(..) {
            job.stop.send_replace(true);
        }
    }
}

impl Jobs {
    pub(crate) fn receive(&self, paths: &[PathBuf]) -> Result<String> {
        let mut state = locks::lock(&self.0);
        state.dropped = None;
        if state.retired || paths.is_empty() {
            return Err(stopped());
        }
        let key = id()?;
        state.dropped = Some((key.clone(), paths.to_vec()));
        Ok(key)
    }

    pub(super) fn take_drop(&self, key: &str) -> Result<Vec<PathBuf>> {
        locks::lock(&self.0)
            .dropped
            .take_if(|(id, _)| id == key)
            .map(|(_, paths)| paths)
            .ok_or_else(|| EngineError::denied("Drop the files on an Explorer row again."))
    }

    pub(super) fn enqueue(
        self: &Arc<Self>,
        direction: Direction,
        signal: Signal,
    ) -> Result<Ticket> {
        let id = id()?;
        let start = Arc::<Notify>::default();
        let (stop, cancelled) = watch::channel(false);
        let mut state = locks::lock(&self.0);
        if state.retired {
            return Err(stopped());
        }
        state.jobs.push_back(Slot {
            progress: Progress {
                id: id.clone(),
                direction,
                files: 0,
                folders: 0,
                queued: 0,
                bytes: "0".into(),
                file: None,
                name: String::new(),
                question: None,
            },
            start: start.clone(),
            stop,
            answer: None,
        });
        drop(state);
        signal();
        Ok(Ticket {
            jobs: self.clone(),
            id,
            start,
            cancelled,
            signal,
        })
    }

    pub(super) fn snapshot(&self) -> Option<Progress> {
        let state = locks::lock(&self.0);
        let mut progress = state.jobs.front()?.progress.clone();
        progress.queued = state.jobs.len() - 1;
        Some(progress)
    }

    pub(super) fn cancel(&self, id: &str) {
        if let Some(job) = locks::lock(&self.0)
            .jobs
            .iter()
            .find(|slot| slot.progress.id == id)
        {
            job.stop.send_replace(true);
        }
    }

    pub(super) fn answer(&self, id: &str, key: &str, answer: Answer) -> Result<()> {
        let mut state = locks::lock(&self.0);
        let job = state
            .jobs
            .front_mut()
            .filter(|s| s.progress.id == id)
            .ok_or_else(stopped)?;
        if !job.progress.question.as_ref().is_some_and(|q| q.key == key) {
            return Err(stopped());
        }
        let sender = job.answer.take().ok_or_else(stopped)?;
        job.progress.question = None;
        sender.send(answer).map_err(|_| stopped())
    }
}

pub(super) struct Ticket {
    jobs: Arc<Jobs>,
    id: String,
    start: Arc<Notify>,
    pub cancelled: watch::Receiver<bool>,
    signal: Signal,
}

impl Ticket {
    pub async fn wait(&self) -> Result<()> {
        loop {
            if *self.cancelled.borrow() {
                return Err(stopped());
            }
            if locks::lock(&self.jobs.0)
                .jobs
                .front()
                .is_some_and(|slot| slot.progress.id == self.id)
            {
                return Ok(());
            }
            tokio::select! {
                () = self.stopped() => return Err(stopped()),
                () = self.start.notified() => (),
            }
        }
    }

    pub async fn stopped(&self) {
        let mut rx = self.cancelled.clone();
        let _ = rx.wait_for(|done| *done).await;
    }

    fn update(&self, change: impl FnOnce(&mut Slot)) -> Result<()> {
        let mut state = locks::lock(&self.jobs.0);
        let front = state
            .jobs
            .front_mut()
            .filter(|slot| slot.progress.id == self.id)
            .ok_or_else(stopped)?;
        change(front);
        drop(state);
        (self.signal)();
        Ok(())
    }

    pub fn show(
        &self,
        name: &str,
        files: usize,
        folders: usize,
        bytes: u128,
        file: Option<(u64, u64)>,
    ) -> Result<()> {
        self.update(|job| {
            job.progress.name = name.into();
            job.progress.files = files;
            job.progress.folders = folders;
            job.progress.bytes = bytes.to_string();
            job.progress.file = file.map(|(done, total)| FileProgress {
                done: done.to_string(),
                total: total.to_string(),
            });
        })
    }

    pub async fn ask(&self, question: Question) -> Result<Answer> {
        let (tx, rx) = oneshot::channel();
        self.update(|slot| {
            slot.progress.question = Some(question);
            slot.answer = Some(tx);
        })?;
        let result = tokio::select! {
            () = self.stopped() => Err(stopped()),
            answer = rx => answer.map_err(|_| stopped()),
        };
        (self.signal)();
        result
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        let mut state = locks::lock(&self.jobs.0);
        state.jobs.retain(|job| job.progress.id != self.id);
        if let Some(front) = state.jobs.front() {
            front.start.notify_one();
        }
        let retired = state.retired;
        drop(state);
        if !retired {
            (self.signal)();
        }
    }
}
