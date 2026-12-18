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
// Disable plugins only for the usage and queue helpers.
pub(crate) fn command(program: &Path, subcommand: &str) -> Command {
    let mut command = super::background(program);
    command.args(["--disable", "plugins", subcommand]);
    command
}

pub(crate) struct Server {
    child: Child,
    output: BufReader<ChildStdout>,
    sequence: u32,
}

impl Server {
    pub(crate) async fn open(program: &Path, experimental: bool) -> Result<Self> {
        Self::start(command(program, "app-server"), experimental).await
    }

    pub(super) async fn start(mut command: Command, experimental: bool) -> Result<Self> {
        let mut child = command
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
    fn usage_and_queue_arguments_disable_plugins() {
        for subcommand in ["app-server", "queue"] {
            let child = command(Path::new("codex"), subcommand);
            assert!(
                child
                    .as_std()
                    .get_args()
                    .eq(["--disable", "plugins", subcommand])
            );
        }
    }

    #[tokio::test]
    #[ignore = "requires an installed Codex CLI"]
    async fn installed_codex_skips_plugin_hooks_only_in_background_helpers() {
        use std::fs;
        let home = tempfile::tempdir().unwrap();
        let folder = home
            .path()
            .join("plugins/cache/local/sample/1.0.0/.codex-plugin");
        fs::create_dir_all(&folder).unwrap();
        let manifest = folder.join("plugin.json");
        let bytes = json!({"name":"sample","version":"1.0.0","description":"Fixture",
            "hooks":{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"echo fixture"}]}]}}}).to_string();
        fs::write(&manifest, &bytes).unwrap();
        let path = home.path().join("config.toml");
        let config = "[plugins.\"sample@local\"]\nenabled = true\n";
        fs::write(&path, config).unwrap();
        // Resolve Codex like the engine, so that a Windows .cmd shim is covered.
        let program = crate::agent_tools::program("codex")
            .expect("Codex CLI not found on PATH or in the standard install folders");
        for guarded in [false, true, false] {
            let mut cmd = if guarded {
                command(&program, "app-server")
            } else {
                let mut cmd = super::super::background(&program);
                cmd.arg("app-server");
                cmd
            };
            // Windows uses USERPROFILE, not HOME, as the profile folder.
            cmd.current_dir(home.path())
                .env("CODEX_HOME", home.path())
                .env("HOME", home.path())
                .env("USERPROFILE", home.path());
            let mut server = timeout(Duration::from_secs(10), Server::start(cmd, true))
                .await
                .unwrap()
                .unwrap();
            let result = timeout(
                Duration::from_secs(10),
                server.request("hooks/list", json!({"cwds":[home.path()]})),
            )
            .await
            .unwrap()
            .unwrap();
            server.close().await;
            let loaded = result["data"][0]["hooks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|hook| hook["pluginId"] == "sample@local");
            assert_eq!(loaded, !guarded);
            assert_eq!(fs::read_to_string(&path).unwrap(), config);
            assert_eq!(fs::read_to_string(&manifest).unwrap(), bytes);
        }
    }
}
