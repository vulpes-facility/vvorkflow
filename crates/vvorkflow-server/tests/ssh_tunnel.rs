//! A remote engine through a real SSH tunnel (`docs/architecture.md`,
//! "Remote access"): the engine process listens on `127.0.0.1` at the port
//! in `VVORKFLOW_SSH_TUNNEL_PORT`, and `ssh -L` brings that port to the
//! address in `VVORKFLOW_SSH_TUNNEL`, where the client of the app core
//! connects with the token. Without those variables, the test does nothing.
//! CI opens the tunnel to its own `sshd`.

use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use vvorkflow_protocol::{
    CreateSession, Hello, ListProjects, ListSessions, PROTOCOL_VERSION, Request, SessionRef,
    Shutdown,
};
use vvorkflow_server::{EngineClient, Token};

const TOKEN: &str = "0123456789abcdefghijklmnopqrstuvwxyz-_ABCDEF";

/// The engine process, which the test stops when it fails.
struct Remote(Child);

impl Drop for Remote {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn hello() -> Request {
    Request::Hello(Hello {
        protocol: PROTOCOL_VERSION,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn the_app_reaches_a_remote_engine_through_an_ssh_tunnel() {
    let (Some(tunnel), Some(port)) = (
        std::env::var("VVORKFLOW_SSH_TUNNEL").ok(),
        std::env::var("VVORKFLOW_SSH_TUNNEL_PORT").ok(),
    ) else {
        eprintln!("VVORKFLOW_SSH_TUNNEL names no tunnel: the test does nothing.");
        return;
    };
    let base = tempfile::tempdir().unwrap();
    let root = base.path().canonicalize().unwrap().join("projects");
    std::fs::create_dir_all(root.join("api")).unwrap();
    let mut remote = Remote(
        Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"))
            .env("VVORKFLOW_ROOT", &root)
            .env("VVORKFLOW_REMOTE_PORT", &port)
            .env("VVORKFLOW_TOKEN", TOKEN)
            .env("XDG_RUNTIME_DIR", base.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );

    // The tunnel takes a connection before the engine listens, and closes it.
    let client = EngineClient::remote(tunnel.clone(), Token::new(TOKEN).unwrap());
    let deadline = Instant::now() + Duration::from_secs(20);
    let welcome = loop {
        match client.request(hello()).await {
            Ok(welcome) => break welcome,
            Err(error) => {
                assert!(
                    Instant::now() < deadline,
                    "the engine answers through the tunnel: {error:?}"
                );
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    };
    assert_eq!(welcome["protocol"], PROTOCOL_VERSION);
    assert_eq!(Path::new(welcome["root"].as_str().unwrap()), root.as_path());
    let projects = client
        .request(Request::ListProjects(ListProjects {}))
        .await
        .unwrap();
    assert_eq!(projects[0]["name"], "api");

    // A terminal session of the remote engine.
    let session = client
        .request(Request::CreateSession(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: None,
            workspace: None,
        }))
        .await
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let list = client
        .request(Request::ListSessions(ListSessions::default()))
        .await
        .unwrap();
    assert_eq!(list[0]["id"], session.as_str());
    client
        .request(Request::KillSession(SessionRef { session }))
        .await
        .unwrap();

    // The tunnel carries the token, and the engine refuses another one.
    let wrong = EngineClient::remote(tunnel, Token::new(&format!("{TOKEN}x")).unwrap());
    let refused = wrong.request(hello()).await.unwrap_err();
    assert_eq!(refused.message, "The remote engine refuses the token.");

    // Only `shutdown` stops a remote engine.
    client
        .request(Request::Shutdown(Shutdown { force: Some(true) }))
        .await
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while remote.0.try_wait().unwrap().is_none() {
        assert!(Instant::now() < deadline, "the remote engine stops");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}
