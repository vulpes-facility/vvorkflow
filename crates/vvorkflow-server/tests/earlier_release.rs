//! The router of the app core with the engine of an earlier release as a
//! real process (`docs/architecture.md`, "Engine versions"): the program in
//! `VVORKFLOW_EARLIER_ENGINE`, such as the engine of the last release, keeps
//! the session that an app of its release started, and the router uses it
//! next to the engine of this version, then stops it when the session ends.
//! Without that variable, the test does nothing. CI takes the engine from
//! the Linux package of the last release.
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use vvorkflow_protocol::{
    CreateSession, ErrorCode, FIRST_SESSION_PROTOCOL, ForgetWorkspace, ListSessions, OpenWorkspace,
    PROTOCOL_VERSION, Request, SessionRef, Shutdown,
};
use vvorkflow_server::{ClientStream, Endpoint, EngineRouter};

type Socket = WebSocketStream<ClientStream>;

/// A projects root and the folder of the endpoints in a short temporary
/// folder, so that the path of each socket fits and no engine uses the
/// folder of the user.
struct Place {
    _base: tempfile::TempDir,
    root: PathBuf,
    runtime: PathBuf,
}

impl Place {
    fn new() -> Place {
        let base = tempfile::Builder::new()
            .prefix("vv")
            .tempdir_in("/tmp")
            .unwrap();
        let path = base.path().canonicalize().unwrap();
        let root = path.join("projects");
        let runtime = path.join("run");
        std::fs::create_dir(&root).unwrap();
        std::fs::create_dir(&runtime).unwrap();
        Place {
            _base: base,
            root,
            runtime,
        }
    }

    fn folder(&self) -> PathBuf {
        self.runtime.join("vvorkflow")
    }

    /// An engine process with this projects root and this folder.
    fn command(&self, program: &Path) -> Command {
        let mut command = Command::new(program);
        command
            .env("VVORKFLOW_ROOT", &self.root)
            .env("XDG_RUNTIME_DIR", &self.runtime)
            .env_remove("VVORKFLOW_REMOTE_PORT")
            .env_remove("VVORKFLOW_TOKEN")
            .stdin(Stdio::null())
            .stdout(Stdio::null());
        command
    }
}

/// The engine of the earlier release, which the test stops when it fails.
struct Earlier(Child);

impl Drop for Earlier {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// The endpoint of the one engine that listens in `folder`, other than the
/// engine of this version.
async fn earlier_endpoint(folder: &Path) -> Endpoint {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(found) = Endpoint::in_folder(folder.to_path_buf())
            .others()
            .ok()
            .and_then(|others| others.into_iter().next())
            && found.connect().await.is_ok()
        {
            return found;
        }
        assert!(
            Instant::now() < deadline,
            "the earlier engine listens in the folder of the test"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn send(socket: &mut Socket, message: Value) {
    socket
        .send(Message::text(message.to_string()))
        .await
        .unwrap();
}

/// The answer to the request with `id`.
async fn answer(socket: &mut Socket, id: u64) -> Value {
    loop {
        match socket.next().await {
            Some(Ok(Message::Text(text))) => {
                let value: Value = serde_json::from_str(&text).unwrap();
                if value["id"] == id {
                    return value;
                }
            }
            Some(Ok(_)) => {}
            other => panic!("the earlier engine closed the connection: {other:?}"),
        }
    }
}

/// A connection of an app of the earlier release: `hello` with each protocol
/// of this app down to the first protocol of the sessions, each on a new
/// connection, as the router does.
async fn earlier_app(endpoint: &Endpoint) -> (Socket, u32) {
    for protocol in (FIRST_SESSION_PROTOCOL..=PROTOCOL_VERSION).rev() {
        let stream = endpoint.connect().await.unwrap();
        let (mut socket, _) = tokio_tungstenite::client_async("ws://localhost/", stream)
            .await
            .unwrap();
        send(
            &mut socket,
            json!({"id": 1, "method": "hello", "params": {"protocol": protocol}}),
        )
        .await;
        if answer(&mut socket, 1).await.get("result").is_some() {
            return (socket, protocol);
        }
    }
    panic!("the earlier engine takes no protocol of this app");
}

fn ids(list: &Value) -> Vec<String> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|session| session["id"].as_str().unwrap().to_owned())
        .collect()
}

/// Takes the stream until the event `session.ended` of `id`.
async fn ended(stream: &mut mpsc::UnboundedReceiver<Vec<u8>>, id: &str) {
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let bytes = stream.recv().await.unwrap();
            let text = String::from_utf8_lossy(&bytes);
            if bytes.first() == Some(&b'{') && text.contains("session.ended") && text.contains(id) {
                return;
            }
        }
    })
    .await
    .expect("the session ends");
}

/// The last release with worktree approvals. Both versions receive
/// the same resume data. Only the old engine needs the hints.
fn linked_project(project: &Path) -> Value {
    let git = |args: &[&str]| {
        let result = Command::new("git")
            .current_dir(project)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args([
                "-c",
                "user.name=vvorkflow",
                "-c",
                "user.email=vvorkflow@example.com",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    };
    git(&["init", "-q"]);
    std::fs::write(project.join("notes.txt"), "saved").unwrap();
    git(&["add", "notes.txt"]);
    git(&["commit", "-qm", "start"]);
    git(&["worktree", "add", "-q", "--detach", "../linked"]);
    git(&["worktree", "add", "-q", "--detach", "../another"]);
    let root = project.parent().unwrap();
    json!({"target":{"kind":"path","path":project},"worktreeRoot":root.join("elsewhere"),
        "approvals":[{"project":project,"paths":[root.join("linked")]}]})
}

#[tokio::test(flavor = "multi_thread")]
async fn the_session_of_an_engine_of_an_earlier_release_stays_until_it_ends() {
    let Some(program) = std::env::var_os("VVORKFLOW_EARLIER_ENGINE") else {
        eprintln!("VVORKFLOW_EARLIER_ENGINE names no engine: the test does nothing.");
        return;
    };
    let place = Place::new();
    let mut earlier = Earlier(place.command(Path::new(&program)).spawn().unwrap());
    let endpoint = earlier_endpoint(&place.folder()).await;

    // An app of the earlier release starts a session there.
    let (mut app, protocol) = earlier_app(&endpoint).await;
    let project = place.root.join("project");
    std::fs::create_dir(&project).unwrap();
    let key = project.to_str().unwrap();
    let resume = (protocol == 21).then(|| linked_project(&project));
    let mut params = json!({"columns":80,"rows":24});
    if protocol >= 5 {
        send(
            &mut app,
            json!({"id":3,"method":"workspace.open","params":{"path":key}}),
        )
        .await;
        assert_eq!(answer(&mut app, 3).await["result"]["key"], key);
        params["workspace"] = json!(key);
        if let Some(hints) = &resume {
            send(
                &mut app,
                json!({"id":5,"method":"workspace.resume","params":hints}),
            )
            .await;
            let prior = answer(&mut app, 5).await;
            let repo = &prior["result"]["opened"]["projects"]["entries"][0]["value"];
            assert_eq!(repo["worktrees"].as_array().unwrap().len(), 2, "{prior}");
            assert_eq!(repo["pending"], json!([place.root.join("another")]));
        }
    }
    send(
        &mut app,
        json!({"id": 2, "method": "session.create", "params": params}),
    )
    .await;
    let old = answer(&mut app, 2).await["result"]["id"]
        .as_str()
        .expect("the earlier engine starts a session")
        .to_owned();
    let mut state = json!({"groups":[{"tabs":[{"kind":"terminal","sessionId":old}]}]});
    if resume.is_some() {
        state["groups"][0]["tabs"].as_array_mut().unwrap().push(json!({
            "kind":"file","worktree":place.root.join("linked"),"path":"notes.txt",
            "editor":{"anchor":0,"head":0,"top":0,"left":0,"draft":{"text":"unsaved","expected":"before"}}
        }));
    }
    if protocol >= 5 {
        send(
            &mut app,
            json!({"id":4,"method":"workspace.saveState","params":{"key":key,"state":state}}),
        )
        .await;
        assert!(answer(&mut app, 4).await.get("result").is_some());
    }
    drop(app);

    // The app of this version starts the engine of its version, and uses
    // both.
    let (root, runtime) = (place.root.clone(), place.runtime.clone());
    let router = EngineRouter::new(Endpoint::in_folder(place.folder()), move || {
        let mut command = Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"));
        command
            .env("VVORKFLOW_ROOT", &root)
            .env("XDG_RUNTIME_DIR", &runtime)
            .env_remove("VVORKFLOW_REMOTE_PORT")
            .env_remove("VVORKFLOW_TOKEN");
        command
    });
    let (sink, mut stream) = mpsc::unbounded_channel();
    router.stream(move |bytes: Vec<u8>| {
        let _ = sink.send(bytes);
    });
    let list = || Request::ListSessions(ListSessions::default());
    let active = router.request(list()).await.unwrap();
    assert_eq!(ids(&active), [old.as_str()]);
    // The list names the release of the earlier engine from the names of its
    // files, which an engine from before those names does not have.
    assert_eq!(
        active[0].get("engineVersion").and_then(Value::as_str),
        endpoint.name().strip_prefix("engine-")
    );
    if protocol >= 5 {
        let opened = router
            .request(Request::OpenWorkspace(OpenWorkspace {
                approve: None,
                watch: None,
                path: key.to_owned(),
                picked_folder_version: None,
            }))
            .await
            .unwrap();
        assert_eq!(active[0]["workspace"], key);
        assert_eq!(opened["state"], state);
        if let Some(params) = resume {
            let request =
                serde_json::from_value(json!({"method":"workspace.resume","params":params}))
                    .unwrap();
            let restored = router.request(request).await.unwrap();
            let opened = &restored["opened"];
            assert_eq!(opened["workspace"]["state"], state);
            let repo = &opened["projects"]["entries"][0]["value"];
            assert!(repo.get("pending").is_none());
            let trees = repo["worktrees"].as_array().unwrap();
            assert_eq!(trees.len(), 3);
            assert!(
                trees
                    .iter()
                    .any(|t| t["path"] == json!(place.root.join("linked")))
            );
            assert!(
                trees
                    .iter()
                    .any(|t| t["path"] == json!(place.root.join("another")))
            );
        }
        // The engine of this version keeps the workspace in its list while
        // the terminal of the earlier engine runs there.
        let refused = router
            .request(Request::ForgetWorkspace(ForgetWorkspace {
                key: key.to_owned(),
            }))
            .await
            .unwrap_err();
        assert_eq!(refused.code, ErrorCode::FailedPrecondition);
    }
    router
        .request(Request::AttachSession(
            SessionRef {
                session: old.clone(),
            }
            .into(),
        ))
        .await
        .unwrap();
    let new = router
        .request(Request::CreateSession(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: None,
            workspace: Some(key.to_owned()),
        }))
        .await
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        ids(&router.request(list()).await.unwrap()),
        [old.as_str(), new.as_str()]
    );

    // When its session ends, the router stops the earlier engine.
    router
        .request(Request::KillSession(SessionRef {
            session: old.clone(),
        }))
        .await
        .unwrap();
    ended(&mut stream, &old).await;
    let deadline = Instant::now() + Duration::from_secs(10);
    while earlier.0.try_wait().unwrap().is_none() {
        assert!(Instant::now() < deadline, "the earlier engine stops");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    assert_eq!(ids(&router.request(list()).await.unwrap()), [new.as_str()]);
    router
        .request(Request::Shutdown(Shutdown { force: Some(true) }))
        .await
        .unwrap();
}
