//! Shared accounting, conflict decisions and cancellation for both directions.

use super::{
    Result, Ticket,
    queue::{self, Answer, Question},
    stopped,
};
use serde::Serialize;
use std::time::{Duration, Instant};
use tokio::sync::watch;
use vvorkflow_protocol::{EngineError, ErrorCode, Permission, TRANSFER_ENTRIES};
use vvorkflow_server::{TransferClient, TransferLifetime};

#[derive(Serialize, Default, Debug)]
pub(crate) struct Report {
    pub files: usize,
    pub folders: usize,
    pub skipped: usize,
    pub failed: usize,
    pub issues: Vec<Issue>,
    pub cancelled: bool,
    pub error: Option<String>,
}

impl Report {
    pub fn cancelled() -> Self {
        Self {
            cancelled: true,
            ..Default::default()
        }
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Issue {
    pub path: String,
    pub reason: String,
    pub skipped: bool,
}

#[derive(Clone)]
pub(super) struct Check {
    stop: watch::Receiver<bool>,
    connection: TransferLifetime,
}

impl Check {
    pub fn active(&self) -> bool {
        !*self.stop.borrow() && self.stop.has_changed().is_ok() && !self.connection.is_closed()
    }

    pub fn check(&self) -> Result<()> {
        if self.active() {
            Ok(())
        } else {
            Err(stopped())
        }
    }
}

pub(super) struct Job<'a> {
    ticket: &'a Ticket,
    pub client: &'a mut TransferClient,
    pub report: Report,
    pub check: Check,
    pub entries: usize,
    pub bytes: u128,
    pub uncertain: Vec<String>,
    pub uploads: super::upload::Uploads,
    last: Option<Instant>,
}

impl<'a> Job<'a> {
    pub fn new(ticket: &'a Ticket, client: &'a mut TransferClient) -> Self {
        let check = Check {
            stop: ticket.cancelled.clone(),
            connection: client.lifetime(),
        };
        Self {
            ticket,
            client,
            report: Report::default(),
            check,
            entries: 0,
            bytes: 0,
            uncertain: Vec::new(),
            uploads: Default::default(),
            last: None,
        }
    }

    pub fn require(&self, permission: Permission) -> Result<()> {
        if self.client.allows(permission) {
            return Ok(());
        }
        Err(EngineError::denied(if permission == Permission::Write {
            "Uploads need permission to change files on this engine."
        } else {
            "Downloads need permission to read files on this engine."
        }))
    }

    pub fn count(&mut self, n: usize) -> Result<()> {
        if n > TRANSFER_ENTRIES - self.entries {
            return Err(EngineError::too_large(
                "The transfer exceeds 100,000 entries.",
            ));
        }
        self.entries += n;
        Ok(())
    }

    pub fn show(&mut self, path: &str, file: Option<(u64, u64)>) -> Result<()> {
        self.check.check()?;
        if self
            .last
            .is_some_and(|time| time.elapsed() < Duration::from_millis(120))
        {
            return Ok(());
        }
        self.last = Some(Instant::now());
        self.ticket.show(
            path,
            self.report.files,
            self.report.folders,
            self.bytes,
            file,
        )
    }

    pub fn issue(&mut self, path: &str, reason: impl Into<String>, skipped: bool) {
        if skipped {
            self.report.skipped += 1;
        } else {
            self.report.failed += 1;
        }
        let reason = reason.into();
        self.report.issues.push(Issue {
            path: path.into(),
            reason: reason.chars().take(512).collect(),
            skipped,
        });
    }

    pub fn failed(&mut self, path: &str, error: EngineError) -> Result<()> {
        if self.client.is_closed()
            || matches!(
                error.code,
                ErrorCode::Unavailable | ErrorCode::ConnectionRefused
            )
        {
            return Err(super::disconnected());
        }
        self.issue(path, error.message, false);
        Ok(())
    }

    pub async fn ask(
        &mut self,
        name: &str,
        suggestion: String,
        reason: String,
        expired: bool,
    ) -> Result<Answer> {
        let answer = self
            .ticket
            .ask(Question {
                key: queue::id()?,
                name: name.into(),
                suggestion,
                reason,
                expired,
            })
            .await?;
        self.last = None;
        if matches!(answer, Answer::Cancel) {
            self.report.cancelled = true;
            return Err(stopped());
        }
        Ok(answer)
    }

    pub fn finish(mut self, result: Result<()>) -> Report {
        if *self.ticket.cancelled.borrow() {
            self.report.cancelled = true;
        }
        if let Err(error) = result
            && !self.report.cancelled
        {
            self.report.error = Some(error.message);
        }
        for path in std::mem::take(&mut self.uncertain) {
            self.issue(
                &path,
                "The engine did not confirm the result. Check the destination before retrying.",
                false,
            );
        }
        self.report
    }
}

pub(super) fn join(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_string()
    } else {
        format!("{parent}/{name}")
    }
}

pub(super) fn component(name: &str) -> Result<()> {
    if matches!(name, "" | "." | "..") || name.contains(['/', '\0']) {
        return Err(EngineError::invalid("Enter one file or folder name."));
    }
    Ok(())
}

/// A suggestion is only a proposal. The receiver always checks the name
/// again, including when a concurrent creation wins the race.
pub(super) fn suggestions(name: &str, folder: bool) -> impl Iterator<Item = String> + use<> {
    let safe = crate::remote_copies::names::copy_name(name).unwrap_or_else(|_| "file".into());
    let (base, suffix) = if folder {
        (safe.as_str(), "")
    } else {
        safe.rfind('.')
            .map_or((safe.as_str(), ""), |dot| safe.split_at(dot))
    };
    let mut end = base.len().min(210);
    while !base.is_char_boundary(end) {
        end -= 1;
    }
    let stem = base[..end].to_owned();
    let suffix = suffix.to_owned();
    (2..=TRANSFER_ENTRIES + 2).map(move |n| format!("{stem} ({n}){suffix}"))
}
