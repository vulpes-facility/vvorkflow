//! A registration owns at most one Codex fallback notice. The queue is
//! shared with the user. Never match a submission by its text alone.
use super::{NOTICE, QUEUE_TIMEOUT, Response, Socket};
use crate::agent_tools::{
    background,
    codex::{Error, Server},
    program,
};
use serde_json::{Value, json};
use std::{path::Path, process::Stdio};
use tokio::time::timeout;
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Queue {
    pending: Option<Notice>,
}

struct Notice {
    thread: Uuid,
    client: Uuid,
    id: String,
}

fn input() -> Value {
    json!([{"type":"text","text":NOTICE,"text_elements":[]}])
}

impl Notice {
    fn matches(&self, item: &Value) -> bool {
        item["id"] == self.id
            && item["clientUserMessageId"] == self.client.to_string()
            && item["input"] == input()
            && item["responsesapiClientMetadata"].is_null()
    }

    async fn present(&self, server: &mut Server) -> Result<bool, Error> {
        // Bound both memory and work for a thread with many queued prompts.
        let mut cursor = Value::Null;
        for _ in 0..16 {
            let mut page = server
                .request(
                    "thread/queue/list",
                    json!({
                        "threadId":self.thread, "limit":16, "cursor":cursor
                    }),
                )
                .await?;
            let items = page["data"].as_array().ok_or(Error::Failed)?;
            if let Some(item) = items.iter().find(|item| item["id"] == self.id) {
                return Ok(self.matches(item));
            }
            cursor = page["nextCursor"].take();
            if cursor.is_null() {
                return Ok(false);
            }
        }
        Err(Error::Failed)
    }
}

impl Queue {
    pub(super) async fn handle(&mut self, ws: &mut Socket, thread: Uuid, needed: bool) -> bool {
        if let Err(error) = self.update(thread, needed).await {
            eprintln!("{error}");
        }
        // A failed attempt still completes the handshake. The server
        // never receives the contents of the queue or submission IDs.
        needed || super::write(ws, Response::Settled).await
    }

    pub(super) async fn close(&mut self) {
        if let Some(notice) = &self.pending {
            let _ = self.update(notice.thread, false).await;
        }
    }

    async fn update(&mut self, thread: Uuid, needed: bool) -> Result<(), &'static str> {
        if !needed && self.pending.is_none() {
            return Ok(());
        }
        let path = program("codex").ok_or("Codex is unavailable.")?;
        timeout(QUEUE_TIMEOUT, self.sync(&path, thread, needed))
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or("Could not update the Codex notice. Check msg inbox.")
    }

    async fn sync(&mut self, path: &Path, thread: Uuid, needed: bool) -> Result<(), Error> {
        let result = match Server::open(path, true).await {
            Ok(mut server) => {
                let result = self.reconcile(&mut server, thread, needed).await;
                server.close().await;
                result
            }
            Err(_) => Err(Error::Unsupported),
        };
        if matches!(result, Err(Error::Unsupported)) && needed && self.pending.is_none() {
            // Older CLIs have no submission API. Do not retry an ambiguous
            // write, and never try to remove a notice without its identity.
            return background(path)
                .args([
                    "queue",
                    "--thread",
                    &thread.to_string(),
                    "--message",
                    NOTICE,
                ])
                .stdout(Stdio::null())
                .status()
                .await
                .ok()
                .filter(|status| status.success())
                .map(|_| ())
                .ok_or(Error::Failed);
        }
        result
    }

    async fn reconcile(
        &mut self,
        server: &mut Server,
        thread: Uuid,
        needed: bool,
    ) -> Result<(), Error> {
        if let Some(notice) = &self.pending {
            if thread != notice.thread {
                return Err(Error::Failed);
            }
            if notice.present(server).await? {
                if needed {
                    return Ok(());
                }
                server
                    .request(
                        "thread/queue/delete",
                        json!({
                            "threadId":thread, "queuedSubmissionId":notice.id
                        }),
                    )
                    .await?;
            }
            self.pending = None;
        }
        if needed {
            let client = Uuid::new_v4();
            let result = server
                .request(
                    "thread/queue/add",
                    json!({
                        "threadId":thread, "clientUserMessageId":client, "input":input()
                    }),
                )
                .await?;
            let item = &result["queuedSubmission"];
            let notice = Notice {
                thread,
                client,
                id: item["id"].as_str().ok_or(Error::Failed)?.to_owned(),
            };
            if !notice.matches(item) {
                return Err(Error::Failed);
            }
            self.pending = Some(notice);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
