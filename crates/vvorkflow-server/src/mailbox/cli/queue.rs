//! A registration owns at most one Codex fallback notice. The queue is
//! shared with the user. Never match a submission by its text alone.
use super::{NOTICE, QUEUE_TIMEOUT, Request, Response, Socket, holds::Kind};
use crate::agent_tools::{
    codex::{self, Error, Server},
    program,
};
use serde_json::{Value, json};
use std::{path::Path, process::Stdio};
use tokio::time::timeout;
use uuid::Uuid;

// A short-lived app server owns the protocol. The queue needs only
// requests and never starts a conversation.
trait QueueServer {
    fn request(
        &mut self,
        method: &str,
        params: Value,
    ) -> impl Future<Output = Result<Value, Error>> + Send;
}

impl QueueServer for Server {
    async fn request(&mut self, method: &str, params: Value) -> Result<Value, Error> {
        Server::request(self, method, params).await
    }
}

enum Outcome {
    Updated,
    Held(Kind),
}

#[derive(Default)]
pub(super) struct Queue {
    pending: Option<Notice>,
    proxy: bool,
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

    async fn present(&self, server: &mut impl QueueServer) -> Result<bool, Error> {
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
    pub(super) fn use_proxy(&mut self, proxy: bool) {
        self.proxy = proxy;
    }

    pub(super) async fn handle(
        &mut self,
        ws: &mut Socket,
        thread: Uuid,
        key: Uuid,
        needed: bool,
    ) -> bool {
        match self.update(thread, needed).await {
            Ok(Outcome::Held(kind)) => {
                // The existing entry is gone before the hold reaches the
                // engine. Leave this socket free to handle Withdraw.
                let report = async {
                    let mut event = super::request(
                        &ws.endpoint,
                        Request::QueueHeld {
                            native: thread,
                            key,
                            kind,
                        },
                    )
                    .await?;
                    super::read(&mut event).await
                };
                if !matches!(
                    timeout(QUEUE_TIMEOUT, report).await,
                    Ok(Ok(Response::Data(_)))
                ) {
                    eprintln!("Could not report the pending Codex prompt.");
                }
            }
            Ok(Outcome::Updated) => {}
            Err(error) => eprintln!("{error}"),
        }
        // A failed attempt still completes the handshake. The server
        // never receives the contents of the queue or submission IDs.
        needed || super::write(&mut ws.ws, Response::Settled).await
    }

    pub(super) async fn close(&mut self) {
        if let Some(notice) = &self.pending {
            let _ = self.update(notice.thread, false).await;
        }
    }

    async fn update(&mut self, thread: Uuid, needed: bool) -> Result<Outcome, &'static str> {
        if !needed && self.pending.is_none() {
            return Ok(Outcome::Updated);
        }
        let path = program("codex").ok_or("Codex is unavailable.")?;
        timeout(QUEUE_TIMEOUT, self.sync(&path, thread, needed))
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or("Could not update the Codex notice. Check vv inbox.")
    }

    async fn sync(&mut self, path: &Path, thread: Uuid, needed: bool) -> Result<Outcome, Error> {
        let opened = if self.proxy {
            // Never start another app server after a daemon write fails.
            Ok(Server::proxy(path).await?)
        } else {
            Server::open(path, true).await
        };
        let result = match opened {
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
            return codex::command(path, "queue")
                .args(["--thread", &thread.to_string(), "--message", NOTICE])
                .stdout(Stdio::null())
                .status()
                .await
                .ok()
                .filter(|status| status.success())
                .map(|_| Outcome::Updated)
                .ok_or(Error::Failed);
        }
        result
    }

    async fn reconcile(
        &mut self,
        server: &mut impl QueueServer,
        thread: Uuid,
        needed: bool,
    ) -> Result<Outcome, Error> {
        let hold = if needed {
            match server
                .request(
                    "thread/read",
                    json!({"threadId":thread, "includeTurns":false}),
                )
                .await
            {
                Ok(result) => {
                    let flags = result["thread"]["status"]["activeFlags"].as_array();
                    flags.and_then(|flags| {
                        flags.iter().find_map(|flag| match flag.as_str() {
                            Some("waitingOnApproval") => Some(Kind::Permission),
                            Some("waitingOnUserInput") => Some(Kind::UserInput),
                            _ => None,
                        })
                    })
                }
                Err(Error::Unsupported) => None,
                Err(e) => return Err(e),
            }
        } else {
            None
        };
        if let Some(notice) = &self.pending {
            if thread != notice.thread {
                return Err(Error::Failed);
            }
            if notice.present(server).await? {
                if needed && hold.is_none() {
                    return Ok(Outcome::Updated);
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
        if let Some(kind) = hold {
            return Ok(Outcome::Held(kind));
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
        Ok(Outcome::Updated)
    }
}

#[cfg(test)]
mod tests;
