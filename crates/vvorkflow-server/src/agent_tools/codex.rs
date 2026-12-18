//! Short-lived, local Codex app-server requests. Never start a conversation,
//! forward a provider error or put provider output in a log.
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdout, Command},
    time::timeout,
};

#[derive(Debug)]
pub(crate) enum Error {
    Unsupported,
    Failed,
}

type Result<T> = std::result::Result<T, Error>;

// Even initializing an app server can upgrade a Git marketplace and
// delete a cached plugin that a running session still needs for hooks.
// Use a process-local config override for both helpers. Older CLIs
// can ignore an unknown config key but reject an unknown --disable flag.
pub(crate) fn command(program: &Path, subcommand: &str) -> Command {
    let mut command = super::background(program);
    command.args(["-c", "features.plugins=false", subcommand]);
    command
}

pub(crate) struct Server {
    child: Child,
    output: BufReader<ChildStdout>,
    sequence: u32,
}

impl Server {
    pub(crate) async fn open(program: &Path, experimental: bool) -> Result<Self> {
        let mut child = command(program, "app-server")
            .args(["--listen", "stdio://"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|_| Error::Failed)?;
        let mut server = Self {
            output: BufReader::new(child.stdout.take().ok_or(Error::Failed)?),
            child,
            sequence: 0,
        };
        server
            .request(
                "initialize",
                json!({
                    "clientInfo":{"name":"vvorkflow","version":crate::ENGINE_VERSION},
                    "capabilities":{"experimentalApi":experimental},
                }),
            )
            .await?;
        server.send(json!({"method":"initialized"})).await?;
        Ok(server)
    }

    async fn send(&mut self, message: Value) -> Result<()> {
        let mut bytes = message.to_string().into_bytes();
        bytes.push(b'\n');
        self.child
            .stdin
            .as_mut()
            .ok_or(Error::Failed)?
            .write_all(&bytes)
            .await
            .map_err(|_| Error::Failed)
    }

    pub(crate) async fn request(&mut self, method: &str, params: Value) -> Result<Value> {
        self.sequence += 1;
        let id = self.sequence;
        self.send(json!({"id":id,"method":method,"params":params}))
            .await?;
        loop {
            let mut bytes = Vec::new();
            (&mut self.output)
                .take(1024 * 1024)
                .read_until(b'\n', &mut bytes)
                .await
                .map_err(|_| Error::Failed)?;
            if bytes.last() != Some(&b'\n') {
                return Err(Error::Failed);
            }
            let mut reply: Value = serde_json::from_slice(&bytes).map_err(|_| Error::Failed)?;
            if reply["id"] != id || reply.get("method").is_some() {
                continue;
            }
            if reply["error"]["code"] == -32601 {
                return Err(Error::Unsupported);
            }
            return reply
                .get_mut("result")
                .map(Value::take)
                .ok_or(Error::Failed);
        }
    }

    pub(crate) async fn close(mut self) {
        self.child.stdin.take();
        let _ = timeout(Duration::from_millis(500), self.child.wait()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_codex_commands_disable_plugins_for_this_process_only() {
        for subcommand in ["app-server", "queue"] {
            let child = command(Path::new("codex"), subcommand);
            assert!(
                child
                    .as_std()
                    .get_args()
                    .eq(["-c", "features.plugins=false", subcommand])
            );
        }
    }
}
