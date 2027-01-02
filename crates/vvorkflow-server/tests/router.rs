//! The router of the app core with the engines of two versions in the test
//! process (`docs/architecture.md`, "Engine versions"): the sessions of the
//! engine of an earlier version stay, and their requests go to it; a new
//! session goes to the engine of this version; the earlier engine stops when
//! its last session ends; and an engine that takes no protocol of the app
//! keeps its sessions.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;
use vvorkflow_engine::Engine;
use vvorkflow_protocol::{
    CreateSession, FIRST_SESSION_PROTOCOL, ListSessions, PROTOCOL_VERSION, Request, SessionRef,
};
use vvorkflow_server::{Endpoint, EngineClient, EngineRouter, Limits, serve};

/// A projects root, and the folder of the endpoints, in temporary folders
/// that the test keeps until it ends.
struct Place {
    _base: tempfile::TempDir,
    root: PathBuf,
    folder: PathBuf,
}

fn place() -> Place {
    // The full macOS TMPDIR and engine-0.10.0-d11.sock exceed the Unix
    // socket path limit. Keep each test in its own short directory.
    #[cfg(unix)]
    let base = tempfile::tempdir_in("/tmp").unwrap();
    #[cfg(windows)]
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("projects");
    let runtime = base.path().join("run");
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(&runtime).unwrap();
    Place {
        folder: runtime.join("vvorkflow"),
        root,
        _base: base,
    }
}

/// The endpoint of the engine of this version.
fn own(place: &Place) -> Endpoint {
    Endpoint::in_folder(place.folder.clone())
}

/// An engine in the test process on `endpoint`, with a short idle time, so
/// that a test that fails does not leave it for long.
fn engine(place: &Place, endpoint: Endpoint) -> JoinHandle<Result<(), String>> {
    endpoint.prepare().unwrap();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let limits = Limits {
        idle: Duration::from_secs(60),
        ..Limits::default()
    };
    tokio::spawn(async move { serve(&endpoint, engine, limits, None).await })
}

async fn listening(endpoint: &Endpoint) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while let Err(error) = endpoint.connect().await {
            if error.kind() == std::io::ErrorKind::InvalidInput {
                panic!("Invalid test endpoint: {error}");
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the engine listens");
}

/// A router that never starts an engine: it uses the engines that listen.
fn router(place: &Place) -> EngineRouter {
    EngineRouter::new(own(place), || {
        Command::new(Path::new("missing").join("vvorkflow-server"))
    })
}

/// A client of one engine, as an app of its version.
fn client(endpoint: Endpoint) -> EngineClient {
    EngineClient::new(endpoint, || {
        Command::new(Path::new("missing").join("vvorkflow-server"))
    })
}

fn create() -> Request {
    Request::CreateSession(CreateSession {
        columns: 80,
        rows: 24,
        worktree: None,
        profile: None,
        workspace: None,
    })
}

fn list() -> Request {
    Request::ListSessions(ListSessions::default())
}

fn session(id: &str) -> SessionRef {
    SessionRef {
        session: id.to_owned(),
    }
}

fn ids(list: &Value) -> Vec<String> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|session| session["id"].as_str().unwrap().to_owned())
        .collect()
}

fn stream_of(router: &EngineRouter) -> mpsc::UnboundedReceiver<Vec<u8>> {
    let (sink, stream) = mpsc::unbounded_channel();
    router.stream(move |bytes: Vec<u8>| {
        let _ = sink.send(bytes);
    });
    stream
}

/// The next frame of the stream for `id`, or the next event that names it.
async fn next_for(stream: &mut mpsc::UnboundedReceiver<Vec<u8>>, id: &str) -> Vec<u8> {
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let bytes = stream.recv().await.unwrap();
            let names = if bytes.first() == Some(&b'{') {
                String::from_utf8_lossy(&bytes).contains(id)
            } else {
                bytes.get(1..17) == Some(id.as_bytes())
            };
            if names {
                return bytes;
            }
        }
    })
    .await
    .expect("the stream gets more")
}

/// Takes the stream until the event `session.ended` of `id`: the output of
/// the shell can come before it.
async fn ended(stream: &mut mpsc::UnboundedReceiver<Vec<u8>>, id: &str) {
    loop {
        let bytes = next_for(stream, id).await;
        if bytes.first() == Some(&b'{') && String::from_utf8_lossy(&bytes).contains("session.ended")
        {
            return;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_sessions_of_an_earlier_engine_stay_until_they_end() {
    let place = place();
    // The engine of an earlier version, from before the names with a version,
    // with a session that an app of its version started.
    let earlier = own(&place).unversioned();
    let earlier_engine = engine(&place, earlier.clone());
    listening(&earlier).await;
    let old = client(earlier).request(create()).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let own_engine = engine(&place, own(&place));
    listening(&own(&place)).await;

    let router = router(&place);
    let mut stream = stream_of(&router);
    let listed = router.request(list()).await.unwrap();
    assert_eq!(ids(&listed), [old.as_str()]);
    // The names of its files have no release.
    assert!(listed[0].get("engineVersion").is_none());

    // The requests of that session go to its engine.
    router
        .request(Request::AttachSession(session(&old).into()))
        .await
        .unwrap();
    let screen = next_for(&mut stream, &old).await;
    assert_eq!(screen[0], 1);

    // A new session goes to the engine of this version, after the old one in
    // the list.
    let new = router.request(create()).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        ids(&client(own(&place)).request(list()).await.unwrap()),
        [new.as_str()]
    );
    assert_eq!(
        ids(&router.request(list()).await.unwrap()),
        [old.clone(), new.clone()]
    );

    // When its last session ends, the earlier engine stops.
    router
        .request(Request::KillSession(session(&old)))
        .await
        .unwrap();
    ended(&mut stream, &old).await;
    let stopped = tokio::time::timeout(Duration::from_secs(10), earlier_engine)
        .await
        .expect("the earlier engine stops");
    assert_eq!(stopped.unwrap(), Ok(()));
    assert!(!own_engine.is_finished());
    assert_eq!(ids(&router.request(list()).await.unwrap()), [new.as_str()]);

    router
        .request(Request::KillSession(session(&new)))
        .await
        .unwrap();
    own_engine.abort();
}

/// The list names the release of the earlier engine of each session, from
/// the names of its files, so that the workbench can show it; a session of
/// the engine of this version has no release in the list.
#[tokio::test(flavor = "multi_thread")]
async fn each_session_of_an_earlier_engine_names_its_release() {
    let place = place();
    let earlier = own(&place).of_version("0.0.1");
    let earlier_engine = engine(&place, earlier.clone());
    listening(&earlier).await;
    let old = client(earlier).request(create()).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let own_engine = engine(&place, own(&place));
    listening(&own(&place)).await;

    let router = router(&place);
    let _stream = stream_of(&router);
    let new = router.request(create()).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let resume = serde_json::from_value(
        json!({"method":"workspace.resume","params":{"target":{"kind":"last"}}}),
    )
    .unwrap();
    let answer = router.request(resume).await.unwrap();
    let listed = router.request(list()).await.unwrap();
    let resumed = &answer["sessions"]["value"];
    for sessions in [resumed, &listed] {
        assert_eq!(ids(sessions), [old.as_str(), new.as_str()]);
        assert_eq!(sessions[0]["engineVersion"], "0.0.1");
        assert!(sessions[1].get("engineVersion").is_none());
    }
    // The shell can set its title between workspace.resume and session.list.
    for i in 0..2 {
        assert_eq!(resumed[i]["folder"], listed[i]["folder"]);
        assert_eq!(resumed[i].get("shell"), listed[i].get("shell"));
    }

    for id in [old, new] {
        router
            .request(Request::KillSession(session(&id)))
            .await
            .unwrap();
    }
    earlier_engine.abort();
    own_engine.abort();
}

/// The old engine can have a terminal in a hidden workspace and a second
/// terminal that the UI detached. Neither needs a screen to wake the router.
#[tokio::test(flavor = "multi_thread")]
async fn only_the_last_background_end_retires_an_earlier_engine() {
    let place = place();
    let earlier = own(&place).unversioned();
    let earlier_engine = engine(&place, earlier.clone());
    listening(&earlier).await;
    let previous = client(earlier);
    let first = previous.request(create()).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let second = previous.request(create()).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let own_engine = engine(&place, own(&place));
    listening(&own(&place)).await;
    let router = router(&place);
    let mut stream = stream_of(&router);
    assert_eq!(
        ids(&router.request(list()).await.unwrap()),
        [first.as_str(), second.as_str()]
    );
    router
        .request(Request::AttachSession(session(&second).into()))
        .await
        .unwrap();
    assert_eq!(next_for(&mut stream, &second).await[0], 1);
    router
        .request(Request::DetachSession(session(&second)))
        .await
        .unwrap();
    previous
        .request(Request::KillSession(session(&first)))
        .await
        .unwrap();
    ended(&mut stream, &first).await;
    assert_eq!(
        ids(&previous.request(list()).await.unwrap()),
        [second.as_str()]
    );
    assert!(!earlier_engine.is_finished());
    // A natural shell exit goes through the same event as session.kill.
    previous
        .request(Request::WriteSession(vvorkflow_protocol::WriteSession {
            session: second.clone(),
            data: "ZXhpdCAwDQ==".to_owned(), // exit 0 followed by CR
        }))
        .await
        .unwrap();
    ended(&mut stream, &second).await;
    tokio::time::timeout(Duration::from_secs(10), earlier_engine)
        .await
        .expect("the last end retires the old engine without another list")
        .unwrap()
        .unwrap();
    assert!(!own_engine.is_finished());
    assert!(
        stream.try_recv().is_err(),
        "no duplicate end or connection.closed"
    );
    own_engine.abort();
}

#[tokio::test(flavor = "multi_thread")]
async fn another_apps_new_session_survives_the_last_known_end() {
    let place = place();
    let earlier = own(&place).unversioned();
    let earlier_engine = engine(&place, earlier.clone());
    listening(&earlier).await;
    let previous = client(earlier);
    let first = previous.request(create()).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let own_engine = engine(&place, own(&place));
    listening(&own(&place)).await;
    let router = router(&place);
    let mut stream = stream_of(&router);
    assert_eq!(
        ids(&router.request(list()).await.unwrap()),
        [first.as_str()]
    );
    // The earlier app starts another session after the router took its list.
    let second = previous.request(create()).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    previous
        .request(Request::KillSession(session(&first)))
        .await
        .unwrap();
    ended(&mut stream, &first).await;
    router
        .request(Request::AttachSession(session(&second).into()))
        .await
        .unwrap();
    assert_eq!(next_for(&mut stream, &second).await[0], 1);
    assert!(!earlier_engine.is_finished());
    previous
        .request(Request::KillSession(session(&second)))
        .await
        .unwrap();
    ended(&mut stream, &second).await;
    tokio::time::timeout(Duration::from_secs(10), earlier_engine)
        .await
        .expect("the earlier engine stops once idle")
        .unwrap()
        .unwrap();
    assert!(!own_engine.is_finished());
    own_engine.abort();
}

/// An engine of a later version, which refuses each `hello` of this app, and
/// tells each connection.
fn later_engine(endpoint: &Endpoint) -> (JoinHandle<()>, mpsc::UnboundedReceiver<()>) {
    endpoint.prepare().unwrap();
    let lock = endpoint.lock().unwrap();
    let mut listener = endpoint.bind().unwrap();
    let (greeted, greetings) = mpsc::unbounded_channel();
    let engine = tokio::spawn(async move {
        let _lock = lock;
        loop {
            let stream = listener.accept().await.unwrap();
            let Ok(mut socket) = tokio_tungstenite::accept_async(stream).await else {
                continue;
            };
            let Some(Ok(Message::Text(text))) = socket.next().await else {
                continue;
            };
            let message: Value = serde_json::from_str(&text).unwrap();
            assert_ne!(
                message["method"], "shutdown",
                "the app stops no such engine"
            );
            let refusal = json!({"id": message["id"], "error": {"code": "failedPrecondition", "message": "Another protocol."}});
            socket
                .send(Message::text(refusal.to_string()))
                .await
                .unwrap();
            let _ = socket.close(None).await;
            let _ = greeted.send(());
        }
    });
    (engine, greetings)
}

#[tokio::test(flavor = "multi_thread")]
async fn an_engine_that_takes_no_protocol_of_the_app_keeps_its_sessions() {
    let place = place();
    let (later, mut greetings) = later_engine(&own(&place).of_version("99.0.0"));
    let own_engine = engine(&place, own(&place));
    listening(&own(&place)).await;
    let router = router(&place);

    assert_eq!(
        ids(&router.request(list()).await.unwrap()),
        Vec::<String>::new()
    );
    // One `hello` for each protocol of the app, down to the first protocol of
    // the sessions.
    for _ in FIRST_SESSION_PROTOCOL..=PROTOCOL_VERSION {
        greetings.recv().await.unwrap();
    }
    // The router asks that engine no more.
    router.request(list()).await.unwrap();
    assert!(greetings.try_recv().is_err());
    assert!(!later.is_finished());
    later.abort();
    own_engine.abort();
}

/// An engine of an earlier version with the session `id`. It answers
/// `hello` and `session.list`, gives each other request to the test, and
/// answers it only after the test sends `true` on the release.
fn holding_engine(
    endpoint: &Endpoint,
    hold_list: bool,
    id: &'static str,
) -> (
    JoinHandle<()>,
    mpsc::UnboundedReceiver<Value>,
    tokio::sync::watch::Sender<bool>,
) {
    endpoint.prepare().unwrap();
    let lock = endpoint.lock().unwrap();
    let mut listener = endpoint.bind().unwrap();
    let (taken, held) = mpsc::unbounded_channel();
    let (release, released) = tokio::sync::watch::channel(false);
    let engine = tokio::spawn(async move {
        let _lock = lock;
        loop {
            let stream = listener.accept().await.unwrap();
            let (taken, mut released) = (taken.clone(), released.clone());
            tokio::spawn(async move {
                let Ok(mut socket) = tokio_tungstenite::accept_async(stream).await else {
                    return;
                };
                while let Some(Ok(Message::Text(text))) = socket.next().await {
                    let message: Value = serde_json::from_str(&text).unwrap();
                    let result = match message["method"].as_str() {
                        Some("hello") => json!({"protocol": message["params"]["protocol"]}),
                        Some("session.list") => {
                            if hold_list && !*released.borrow() {
                                let _ = taken.send(message.clone());
                                let _ = released.wait_for(|free| *free).await;
                            }
                            json!([{
                                "id": id, "title": "shell", "folder": "/", "columns": 80, "rows": 24
                            }])
                        }
                        _ => {
                            let _ = taken.send(message.clone());
                            let _ = released.wait_for(|free| *free).await;
                            json!({})
                        }
                    };
                    let answer = json!({"id": message["id"], "result": result});
                    if socket
                        .send(Message::text(answer.to_string()))
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
            });
        }
    });
    (engine, held, release)
}

/// An engine of an earlier version with the session `id`, which takes the
/// protocols up to `protocol`, as an engine of that release does. It answers
/// each request, gives the method of each request after `hello` to the test,
/// and closes each of its connections when the test notifies `drop`.
fn engine_of_protocol(
    endpoint: &Endpoint,
    id: &'static str,
    protocol: u32,
) -> (
    JoinHandle<()>,
    mpsc::UnboundedReceiver<String>,
    Arc<tokio::sync::Notify>,
) {
    endpoint.prepare().unwrap();
    let lock = endpoint.lock().unwrap();
    let mut listener = endpoint.bind().unwrap();
    let (taken, methods) = mpsc::unbounded_channel();
    let drop = Arc::new(tokio::sync::Notify::new());
    let dropping = Arc::clone(&drop);
    let engine = tokio::spawn(async move {
        let _lock = lock;
        loop {
            let stream = listener.accept().await.unwrap();
            let (taken, dropping) = (taken.clone(), Arc::clone(&dropping));
            tokio::spawn(async move {
                let Ok(mut socket) = tokio_tungstenite::accept_async(stream).await else {
                    return;
                };
                loop {
                    let text = tokio::select! {
                        next = socket.next() => match next {
                            Some(Ok(Message::Text(text))) => text,
                            _ => return,
                        },
                        () = dropping.notified() => return,
                    };
                    let message: Value = serde_json::from_str(&text).unwrap();
                    let method = message["method"].as_str().unwrap_or_default().to_owned();
                    let answer = if method == "hello" {
                        let asked = message["params"]["protocol"].as_u64().unwrap();
                        if asked > u64::from(protocol) {
                            let refusal = json!({"id": message["id"], "error": {
                                "code": "failedPrecondition", "message": "Another protocol."
                            }});
                            let _ = socket.send(Message::text(refusal.to_string())).await;
                            return;
                        }
                        json!({"id": message["id"], "result": {"protocol": asked}})
                    } else {
                        let _ = taken.send(method.clone());
                        let result = if method == "session.list" {
                            json!([{
                                "id": id, "title": "shell", "folder": "/", "columns": 80, "rows": 24
                            }])
                        } else {
                            json!({})
                        };
                        json!({"id": message["id"], "result": result})
                    };
                    if socket
                        .send(Message::text(answer.to_string()))
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
            });
        }
    });
    (engine, methods, drop)
}

/// The primary answers `session.clear` for an engine of a protocol before
/// it with a fixed refusal, and sends nothing to that engine. When its
/// connection to that engine ends, only the sessions of that engine attach
/// again (`session.detached`): the connection of the workbench stays, with
/// no `connection.closed`.
#[tokio::test(flavor = "multi_thread")]
async fn the_primary_knows_the_protocol_and_the_connection_of_each_earlier_engine() {
    const OLD: &str = "earlier-session0";
    let place = place();
    let (earlier, mut methods, drop) =
        engine_of_protocol(&own(&place).of_version("0.0.1"), OLD, 17);
    let own_engine = engine(&place, own(&place));
    listening(&own(&place)).await;
    let router = router(&place);
    let mut stream = stream_of(&router);
    assert_eq!(ids(&router.request(list()).await.unwrap()), [OLD]);
    assert_eq!(methods.recv().await.unwrap(), "session.list");
    router
        .request(Request::AttachSession(session(OLD).into()))
        .await
        .unwrap();
    assert_eq!(methods.recv().await.unwrap(), "session.attach");

    let refusal = router
        .request(Request::ClearSession(session(OLD)))
        .await
        .unwrap_err();
    assert_eq!(
        refusal.code,
        vvorkflow_protocol::ErrorCode::FailedPrecondition
    );
    assert!(
        methods.try_recv().is_err(),
        "the earlier engine got a clear"
    );
    for request in [
        Request::StageImage(vvorkflow_protocol::StageImage {
            session: OLD.into(),
            upload: None,
            total: 1,
            offset: 0,
            data: "YQ==".into(),
        }),
        Request::FinishImage(vvorkflow_protocol::FinishImage {
            session: OLD.into(),
            upload: "ticket".into(),
            text: None,
        }),
    ] {
        let refusal = router.request(request).await.unwrap_err();
        assert_eq!(
            refusal.code,
            vvorkflow_protocol::ErrorCode::FailedPrecondition
        );
        assert!(refusal.message.contains("new terminal"));
        assert!(
            methods.try_recv().is_err(),
            "the earlier engine got an image"
        );
    }

    drop.notify_waiters();
    let event = next_for(&mut stream, OLD).await;
    let event: Value = serde_json::from_slice(&event).unwrap();
    assert_eq!(event["event"], "session.detached");
    assert_eq!(event["params"]["sessions"], json!([OLD]));
    while let Ok(bytes) = stream.try_recv() {
        assert!(
            !String::from_utf8_lossy(&bytes).contains("connection.closed"),
            "the connection of the workbench ended"
        );
    }
    // The next request opens a new connection to the earlier engine.
    router
        .request(Request::AttachSession(session(OLD).into()))
        .await
        .unwrap();
    assert_eq!(methods.recv().await.unwrap(), "session.attach");
    earlier.abort();
    own_engine.abort();
}

fn write(id: &str, data: &str) -> Request {
    Request::WriteSession(vvorkflow_protocol::WriteSession {
        session: id.to_owned(),
        data: data.to_owned(),
    })
}

/// An earlier engine that does not answer holds only its own request: the
/// input and the other requests of this engine go on.
#[tokio::test(flavor = "multi_thread")]
async fn an_earlier_engine_that_does_not_answer_holds_no_request_of_this_engine() {
    const OLD: &str = "earlier-session0";
    let place = place();
    let (earlier, mut held, release) = holding_engine(&own(&place).of_version("0.0.1"), false, OLD);
    let own_engine = engine(&place, own(&place));
    listening(&own(&place)).await;
    let router = Arc::new(router(&place));
    let new = router.request(create()).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        ids(&router.request(list()).await.unwrap()),
        [OLD, new.as_str()]
    );
    let waiting = {
        let router = Arc::clone(&router);
        tokio::spawn(async move { router.request(write(OLD, "YQ==")).await })
    };
    assert_eq!(held.recv().await.unwrap()["method"], "session.write");

    router.request(write(&new, "Yg==")).await.unwrap();
    router
        .request(Request::ListProjects(vvorkflow_protocol::ListProjects {}))
        .await
        .unwrap();
    assert!(!waiting.is_finished(), "the earlier engine still holds");
    release.send(true).unwrap();
    waiting.await.unwrap().unwrap();

    router
        .request(Request::KillSession(session(&new)))
        .await
        .unwrap();
    earlier.abort();
    own_engine.abort();
}

/// Fast input to a terminal of an earlier engine that stalls stays in the
/// limit of open requests: the web UI keeps one write of a terminal open, and
/// the client keeps at most 16 requests open. So even 40 writes at once keep
/// the connection, and a request of this engine answers once the earlier
/// engine answers.
#[tokio::test(flavor = "multi_thread")]
async fn many_writes_to_a_stalled_earlier_terminal_keep_the_connection() {
    const OLD: &str = "earlier-session0";
    let place = place();
    let (earlier, mut held, release) = holding_engine(&own(&place).of_version("0.0.1"), false, OLD);
    let own_engine = engine(&place, own(&place));
    listening(&own(&place)).await;
    let router = Arc::new(router(&place));
    let mut stream = stream_of(&router);
    assert_eq!(ids(&router.request(list()).await.unwrap()), [OLD]);
    let writes: Vec<_> = (0..40)
        .map(|_| {
            let router = Arc::clone(&router);
            tokio::spawn(async move { router.request(write(OLD, "YQ==")).await })
        })
        .collect();
    // The time limit only stops a test that would wait forever.
    tokio::time::timeout(Duration::from_secs(30), async {
        assert_eq!(held.recv().await.unwrap()["method"], "session.write");
        let projects = {
            let router = Arc::clone(&router);
            tokio::spawn(async move {
                let list = Request::ListProjects(vvorkflow_protocol::ListProjects {});
                router.request(list).await
            })
        };
        release.send(true).unwrap();
        for write in writes {
            write.await.unwrap().unwrap();
        }
        projects.await.unwrap().unwrap();
    })
    .await
    .expect("each write and the request of this engine end");
    while let Ok(bytes) = stream.try_recv() {
        assert!(!String::from_utf8_lossy(&bytes).contains("connection.closed"));
    }
    earlier.abort();
    own_engine.abort();
}

/// A socket that no engine holds is left from an engine that stopped.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_socket_that_no_engine_holds_is_left_out() {
    let place = place();
    let own_engine = engine(&place, own(&place));
    listening(&own(&place)).await;
    std::fs::write(place.folder.join("engine-0.0.1.sock"), "").unwrap();
    let router = router(&place);

    assert_eq!(
        ids(&router.request(list()).await.unwrap()),
        Vec::<String>::new()
    );
    own_engine.abort();
}

#[test]
fn the_endpoints_of_the_other_versions_are_those_of_the_folder() {
    let place = place();
    let endpoint = own(&place);
    endpoint.prepare().unwrap();
    let extension = if cfg!(windows) { "pipe" } else { "sock" };
    for name in [
        "engine".to_owned(),
        "engine-0.2.1".to_owned(),
        endpoint.name().to_owned(),
        "engine-".to_owned(),
        "notes".to_owned(),
    ] {
        std::fs::write(place.folder.join(format!("{name}.{extension}")), "").unwrap();
    }
    std::fs::write(place.folder.join("engine-0.2.1.lock"), "").unwrap();
    let names: Vec<String> = endpoint
        .others()
        .unwrap()
        .iter()
        .map(|other| other.name().to_owned())
        .collect();
    assert_eq!(names, ["engine", "engine-0.2.1"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn resume_times_out_only_the_earlier_list_and_keeps_routing() {
    let place = place();
    let (earlier, mut held, release) =
        holding_engine(&own(&place).of_version("0.0.1"), true, "held-list");
    let primary = engine(&place, own(&place));
    listening(&own(&place)).await;
    let router = router(&place);
    let request = serde_json::from_value(
        json!({"method":"workspace.resume","params":{"target":{"kind":"path","path":place.root}}}),
    )
    .unwrap();
    let running = router.request(request);
    tokio::pin!(running);
    let reply = tokio::time::timeout(Duration::from_secs(6), async {
        tokio::select! {
            msg = held.recv() => assert_eq!(msg.unwrap()["method"], "session.list"),
            r = &mut running => panic!("unexpected early response: {r:?}"),
        }
        router
            .request(Request::ListProjects(vvorkflow_protocol::ListProjects {}))
            .await
            .unwrap();
        running.await.unwrap()
    })
    .await
    .unwrap();
    assert_eq!(reply["sessions"]["error"]["code"], "unavailable");
    assert!(reply["opened"]["workspace"]["key"].is_string());
    release.send(true).unwrap();
    assert_eq!(ids(&router.request(list()).await.unwrap()), ["held-list"]);
    earlier.abort();
    primary.abort();
}

#[tokio::test(flavor = "multi_thread")]
async fn resume_drops_the_ordered_wait_when_the_workbench_disconnects() {
    let place = place();
    let (earlier, mut held, release) =
        holding_engine(&own(&place).of_version("0.0.1"), true, "continued");
    let primary = engine(&place, own(&place));
    listening(&own(&place)).await;
    let first = router(&place);
    let pending = tokio::spawn(async move {
        let request = serde_json::from_value(
            json!({"method":"workspace.resume","params":{"target":{"kind":"last"}}}),
        )
        .unwrap();
        first.request(request).await
    });
    let request = tokio::time::timeout(Duration::from_secs(5), held.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(request["method"], "session.list");
    pending.abort();
    assert!(pending.await.unwrap_err().is_cancelled());
    release.send(true).unwrap();
    let next = router(&place);
    assert_eq!(ids(&next.request(list()).await.unwrap()), ["continued"]);
    earlier.abort();
    primary.abort();
}
