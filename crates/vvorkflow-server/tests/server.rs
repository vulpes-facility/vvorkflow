//! The engine process on a real local endpoint: the envelope, `hello`, the
//! lock, the folder checks, `shutdown`, and the idle stop.
mod support;

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::task::JoinHandle;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use vvorkflow_engine::Engine;
use vvorkflow_engine::terminal::Terminal;
use vvorkflow_protocol::{MAX_OPEN_REQUESTS, PROTOCOL_VERSION};
use vvorkflow_server::{ClientStream, Endpoint, Limits, RemoteListener, Token, serve};

type Socket = WebSocketStream<ClientStream>;

/// A projects root and an endpoint folder in temporary folders, which the
/// test keeps until it ends.
struct Place {
    _base: tempfile::TempDir,
    root: std::path::PathBuf,
    endpoint: Endpoint,
}

fn place() -> Place {
    let base = tempfile::tempdir().unwrap();
    let path = base.path().canonicalize().unwrap();
    let root = path.join("projects");
    std::fs::create_dir(&root).unwrap();
    Place {
        endpoint: Endpoint::in_folder(path.join("run")),
        root,
        _base: base,
    }
}

/// Limits with a short idle time, so that a test that fails does not leave
/// an engine for long.
fn limits() -> Limits {
    Limits {
        idle: Duration::from_secs(60),
        ..Limits::default()
    }
}

fn start(place: &Place, limits: Limits) -> JoinHandle<Result<(), String>> {
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = place.endpoint.clone();
    tokio::spawn(async move { serve(&endpoint, engine, limits, None).await })
}

/// Connects when the engine listens, within two seconds.
async fn connect(endpoint: &Endpoint) -> Socket {
    for _ in 0..100 {
        if let Ok(stream) = endpoint.connect().await {
            let (socket, _) = tokio_tungstenite::client_async("ws://localhost/", stream)
                .await
                .unwrap();
            return socket;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the engine does not listen");
}

async fn send(socket: &mut Socket, message: Value) {
    socket
        .send(Message::text(message.to_string()))
        .await
        .unwrap();
}

/// The next text message, or None when the engine closes the connection.
async fn receive(socket: &mut Socket) -> Option<Value> {
    loop {
        match socket.next().await? {
            Ok(Message::Text(text)) => {
                let value: Value = serde_json::from_str(&text).unwrap();
                if value["id"] != ANSWERS {
                    return Some(value);
                }
            }
            Ok(Message::Close(_)) | Err(_) => return None,
            Ok(_) => {}
        }
    }
}

/// The params of `entry.locate` for paths of a terminal, of a client with no
/// open worktree.
fn links(path: &std::path::Path) -> Value {
    json!({
        "base": {"kind": "terminal"},
        "paths": [path],
        "worktrees": [],
        "outside": true,
    })
}

/// The answer to one request on a local connection, which has no events
/// before it.
async fn local(socket: &mut Socket, id: u64, method: &str, params: Value) -> Value {
    send(
        socket,
        json!({"id": id, "method": method, "params": params}),
    )
    .await;
    receive(socket).await.unwrap()
}

async fn hello(socket: &mut Socket, protocol: u32) -> Value {
    let message = json!({"id": 1, "method": "hello", "params": {"protocol": protocol}});
    send(socket, message).await;
    receive(socket).await.unwrap()
}

// A workspace leaves the recent workspaces only when no workbench shows it:
// the engine process knows the watches of the workbenches.
#[tokio::test]
async fn a_workspace_that_a_workbench_shows_stays_in_the_recent_list() {
    let place = place();
    let server = start(&place, limits());
    let project = place.root.join("app");
    std::fs::create_dir(&project).unwrap();
    let ask = async |socket: &mut Socket, id: u64, method: &str, params: Value| {
        send(
            socket,
            json!({"id": id, "method": method, "params": params}),
        )
        .await;
        receive(socket).await.unwrap()
    };
    let mut owner = connect(&place.endpoint).await;
    hello(&mut owner, PROTOCOL_VERSION).await;
    let opened = ask(
        &mut owner,
        2,
        "workspace.open",
        json!({"path": project.to_str().unwrap()}),
    )
    .await;
    let key = opened["result"]["key"].clone();
    let mut workbench = connect(&place.endpoint).await;
    hello(&mut workbench, PROTOCOL_VERSION).await;
    let watch = ask(&mut workbench, 2, "ide.watch", json!({"workspace": key})).await;
    assert_eq!(watch["result"], json!({}));

    let refused = ask(&mut owner, 3, "workspace.forget", json!({"key": key})).await;
    assert_eq!(refused["error"]["code"], "failedPrecondition");
    let listed = ask(&mut owner, 4, "workspace.recent", json!({})).await;
    assert_eq!(listed["result"][0]["key"], key);

    let none = ask(&mut workbench, 3, "ide.watch", json!({"workspace": null})).await;
    assert_eq!(none["result"], json!({}));
    let forgot = ask(&mut owner, 5, "workspace.forget", json!({"key": key})).await;
    assert_eq!(forgot["result"], json!({}));
    let listed = ask(&mut owner, 6, "workspace.recent", json!({})).await;
    assert_eq!(listed["result"], json!([]));
    server.abort();
}

/// Renames a folder as the user does. Windows refuses it while a process
/// holds a handle on the folder or on an entry in it. A watch of the system
/// can end a moment late, so this waits five seconds at most.
async fn rename(from: &std::path::Path, to: &std::path::Path) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while let Err(error) = std::fs::rename(from, to) {
        assert!(
            tokio::time::Instant::now() < deadline,
            "{} is in use: {error}",
            from.display()
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

// A window keeps its connection when it closes a folder or its workspace,
// and a retired engine stays for its sessions after its windows are gone.
// Neither holds a folder that no window shows.
#[tokio::test]
async fn a_closed_workspace_and_an_ended_connection_free_their_folders() {
    let place = place();
    let server = start(&place, limits());
    let group = place.root.parent().unwrap().join("group");
    let app = group.join("app");
    std::fs::create_dir_all(&app).unwrap();
    std::fs::write(app.join("a.txt"), "a").unwrap();
    let file = group.join("files").join("team.vvorkflow-workspace");
    std::fs::create_dir(group.join("files")).unwrap();
    std::fs::write(&file, json!({"projects": [{"path": app}]}).to_string()).unwrap();
    let moved = group.with_file_name("moved");

    let mut window = connect(&place.endpoint).await;
    hello(&mut window, PROTOCOL_VERSION).await;
    let show = async |window: &mut Socket| {
        let params = json!({"path": file.to_str().unwrap(), "watch": true});
        let opened = local(window, 2, "workspace.open", params).await;
        let key = opened["result"]["key"].clone();
        assert!(key.is_string(), "{opened}");
        local(window, 3, "ide.watch", json!({"workspace": key})).await;
        let params = json!({"path": app.to_str().unwrap()});
        let folder = local(window, 4, "folder.open", params).await;
        let worktree = folder["result"]["worktrees"][0]["path"].clone();
        assert!(worktree.is_string(), "{folder}");
        let params = json!({"worktree": worktree});
        let watch = local(window, 5, "worktree.watch", params.clone()).await;
        assert_eq!(watch["result"], json!({}));
        params
    };

    let worktree = show(&mut window).await;
    local(&mut window, 6, "worktree.unwatch", worktree).await;
    local(&mut window, 7, "ide.watch", json!({"workspace": null})).await;
    rename(&group, &moved).await;
    rename(&moved, &group).await;

    show(&mut window).await;
    drop(window);
    rename(&group, &moved).await;
    server.abort();
}

// The app client pings a connection that is silent, and ends it when no
// pong or other message comes (`client.rs`, `KEEPALIVE`).
#[tokio::test]
async fn the_engine_answers_a_ping_with_a_pong() {
    let place = place();
    let server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;

    socket.send(Message::Ping("live".into())).await.unwrap();
    let pong = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            match socket.next().await {
                Some(Ok(Message::Pong(payload))) => return Some(payload),
                Some(Ok(_)) => {}
                _ => return None,
            }
        }
    })
    .await
    .unwrap();

    assert_eq!(pong.as_deref(), Some(&b"live"[..]));
    server.abort();
}

#[tokio::test]
async fn a_client_says_hello_then_sends_requests() {
    let place = place();
    let server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;

    send(
        &mut socket,
        json!({"id": 1, "method": "project.list", "params": {}}),
    )
    .await;
    let early = receive(&mut socket).await.unwrap();
    assert_eq!(early["id"], 1);
    assert_eq!(early["error"]["code"], "failedPrecondition");

    let welcome = hello(&mut socket, PROTOCOL_VERSION).await;
    assert_eq!(
        welcome,
        json!({"id": 1, "result": {"protocol": PROTOCOL_VERSION, "engineVersion": vvorkflow_server::ENGINE_VERSION, "buildLabel": vvorkflow_server::BUILD_LABEL, "root": place.root.to_string_lossy()}})
    );

    std::fs::create_dir(place.root.join("app")).unwrap();
    send(
        &mut socket,
        json!({"id": 2, "method": "project.list", "params": {}}),
    )
    .await;
    let projects = receive(&mut socket).await.unwrap();
    assert_eq!(projects["id"], 2);
    assert_eq!(projects["result"][0]["name"], "app");

    send(
        &mut socket,
        json!({"id": 3, "method": "folder.close", "params": {}}),
    )
    .await;
    let unknown = receive(&mut socket).await.unwrap();
    assert_eq!(unknown["id"], 3);
    assert_eq!(unknown["error"]["code"], "invalidArgument");

    send(
        &mut socket,
        json!({"id": 4, "method": "shutdown", "params": {}}),
    )
    .await;
    assert_eq!(
        receive(&mut socket).await.unwrap(),
        json!({"id": 4, "result": {}})
    );
    assert_eq!(receive(&mut socket).await, None);
    server.await.unwrap().unwrap();
}

#[tokio::test]
async fn another_protocol_version_closes_the_connection() {
    let place = place();
    let _server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;

    let refused = hello(&mut socket, PROTOCOL_VERSION + 1).await;
    assert_eq!(refused["error"]["code"], "failedPrecondition");
    assert_eq!(receive(&mut socket).await, None);
}

#[tokio::test]
async fn a_message_without_an_id_closes_the_connection() {
    let place = place();
    let _server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;

    send(&mut socket, json!({"method": "hello"})).await;
    assert_eq!(receive(&mut socket).await, None);
}

#[tokio::test]
async fn after_the_answer_to_shutdown_no_client_reaches_the_engine() {
    let place = place();
    let server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;

    send(
        &mut socket,
        json!({"id": 1, "method": "shutdown", "params": {}}),
    )
    .await;
    assert_eq!(
        receive(&mut socket).await.unwrap(),
        json!({"id": 1, "result": {}})
    );
    assert!(place.endpoint.connect().await.is_err());
    server.await.unwrap().unwrap();
}

#[tokio::test]
async fn shutdown_works_before_hello() {
    let place = place();
    let server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;

    send(
        &mut socket,
        json!({"id": 9, "method": "shutdown", "params": {}}),
    )
    .await;
    assert_eq!(
        receive(&mut socket).await.unwrap(),
        json!({"id": 9, "result": {}})
    );
    server.await.unwrap().unwrap();
}

/// The status of the only engine of the folder, once it has `sessions`.
async fn status_with(endpoint: &Endpoint, sessions: usize) -> vvorkflow_server::LocalEngine {
    for _ in 0..500 {
        if let [engine] = vvorkflow_server::local_engines(endpoint)
            .unwrap()
            .as_slice()
            && engine
                .status
                .as_ref()
                .is_some_and(|s| s.sessions == sessions)
        {
            return engine.clone();
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the status of the engine has no {sessions} sessions");
}

// The tray of the desktop app reads the status and the lock of an engine,
// with no connection, and stops it with one.
#[tokio::test]
async fn an_engine_tells_its_sessions_in_its_status_file_until_it_stops() {
    let place = place();
    let server = start(&place, limits());
    let engine = status_with(&place.endpoint, 0).await;
    let status = engine.status.clone().unwrap();
    assert!(status.primary);
    assert_eq!(status.version, vvorkflow_server::ENGINE_VERSION);
    assert_eq!(engine.sessions().await.unwrap(), 0);

    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let create = json!({"columns": 80, "rows": 24});
    let mut sessions = Vec::new();
    for id in [2, 3, 4] {
        send(
            &mut socket,
            json!({"id": id, "method": "session.create", "params": create}),
        )
        .await;
        sessions.push(receive(&mut socket).await.unwrap()["result"]["id"].clone());
    }
    status_with(&place.endpoint, 3).await;
    // The end of a shell changes the status too.
    send(
        &mut socket,
        json!({"id": 5, "method": "session.kill", "params": {"session": sessions[0]}}),
    )
    .await;
    let engine = status_with(&place.endpoint, 2).await;
    assert_eq!(engine.sessions().await.unwrap(), 2);
    let refused = engine.stop(false).await.unwrap_err();
    assert_eq!(
        refused.code,
        vvorkflow_protocol::ErrorCode::FailedPrecondition
    );
    assert!(place.endpoint.is_running().unwrap());

    engine.stop(true).await.unwrap();
    server.await.unwrap().unwrap();
    assert!(!place.endpoint.is_running().unwrap());
    assert!(
        vvorkflow_server::local_engines(&place.endpoint)
            .unwrap()
            .is_empty()
    );
    let names: Vec<_> = std::fs::read_dir(place.endpoint.folder())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    assert!(
        !names.iter().any(|name| name.ends_with(".status")),
        "{names:?}"
    );
}

// The tray probes the lock of an engine with a shared lock for a moment
// (`Endpoint::is_running`): an engine that starts in that moment waits for
// it, and does not stop.
#[tokio::test]
async fn an_engine_takes_its_lock_after_a_probe_of_it() {
    let place = place();
    place.endpoint.prepare().unwrap();
    let lock = place
        .endpoint
        .folder()
        .join(format!("{}.lock", place.endpoint.name()));
    let probe = std::fs::File::create(lock).unwrap();
    probe.try_lock_shared().unwrap();
    let server = start(&place, limits());
    tokio::time::sleep(Duration::from_millis(15)).await;
    drop(probe);
    let _socket = connect(&place.endpoint).await;
    assert!(!server.is_finished());
}

#[tokio::test]
async fn only_one_engine_listens_on_an_endpoint() {
    let place = place();
    let _first = start(&place, limits());
    let _socket = connect(&place.endpoint).await;

    let refused = start(&place, limits()).await.unwrap();
    assert!(refused.unwrap_err().contains("Another engine"));
}

#[tokio::test]
async fn the_engine_stops_when_no_client_comes() {
    let place = place();
    let server = start(
        &place,
        Limits {
            idle: Duration::from_millis(300),
            ..limits()
        },
    );
    let socket = connect(&place.endpoint).await;

    // A connected client keeps the engine.
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert!(!server.is_finished());

    drop(socket);
    tokio::time::timeout(Duration::from_secs(5), server)
        .await
        .expect("the engine stops")
        .unwrap()
        .unwrap();
    // The next engine starts on the same endpoint.
    let _next = start(&place, limits());
    connect(&place.endpoint).await;
}

#[cfg(unix)]
#[tokio::test]
async fn a_socket_that_an_engine_left_does_not_stop_the_next_one() {
    use std::os::unix::fs::DirBuilderExt;
    let place = place();
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(place.endpoint.folder())
        .unwrap();
    let socket = format!("{}.sock", place.endpoint.name());
    std::fs::write(place.endpoint.folder().join(socket), "").unwrap();

    let _server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    let welcome = hello(&mut socket, PROTOCOL_VERSION).await;
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
}

#[cfg(unix)]
#[tokio::test]
async fn a_folder_that_other_users_can_open_is_refused() {
    use std::os::unix::fs::DirBuilderExt;
    let place = place();
    std::fs::DirBuilder::new()
        .mode(0o755)
        .create(place.endpoint.folder())
        .unwrap();

    let refused = start(&place, limits()).await.unwrap();
    assert!(refused.unwrap_err().contains("other users cannot open"));
}

#[tokio::test]
async fn the_engine_answers_a_close_with_a_close() {
    let place = place();
    let _server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;

    socket.close(None).await.unwrap();
    let answer = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .unwrap();
    assert!(matches!(answer, Some(Ok(Message::Close(_)))), "{answer:?}");
}

#[tokio::test]
async fn a_client_that_does_not_say_hello_in_time_is_closed() {
    let place = place();
    let _server = start(
        &place,
        Limits {
            hello: Duration::from_millis(300),
            ..limits()
        },
    );
    let mut socket = connect(&place.endpoint).await;

    let closed = tokio::time::timeout(Duration::from_secs(5), receive(&mut socket)).await;
    assert_eq!(closed, Ok(None));
}

/// A lasting mail connection, as each agent keeps while it runs.
async fn mail_connection(endpoint: &Endpoint) -> Socket {
    let stream = endpoint.connect().await.unwrap();
    let (socket, _) = tokio_tungstenite::client_async("ws://localhost/mailbox/v1", stream)
        .await
        .expect("a mail connection has a place");
    socket
}

/// The status and the reason of a handshake that the engine refuses.
async fn refusal(endpoint: &Endpoint, path: &str) -> (u16, String) {
    let stream = endpoint.connect().await.unwrap();
    match tokio_tungstenite::client_async(format!("ws://localhost{path}"), stream).await {
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => (
            response.status().as_u16(),
            String::from_utf8_lossy(response.body().as_deref().unwrap_or_default()).into_owned(),
        ),
        Err(error) => panic!("the engine closes the connection without a reason: {error}"),
        Ok(_) => panic!("the engine takes a client after the limit"),
    }
}

#[tokio::test]
async fn a_client_after_the_limit_is_refused_with_a_reason() {
    let place = place();
    let _server = start(
        &place,
        Limits {
            clients: 2,
            mail: 1,
            ..limits()
        },
    );
    let mut first = connect(&place.endpoint).await;
    let _second = connect(&place.endpoint).await;
    assert_eq!(
        refusal(&place.endpoint, "/").await,
        (503, "Too many clients.".to_owned())
    );
    // The mail connections have places of their own.
    let _mail = mail_connection(&place.endpoint).await;
    assert_eq!(
        refusal(&place.endpoint, "/mailbox/v1").await,
        (503, "Too many mail connections.".to_owned())
    );

    // The clients in the limit still work.
    let welcome = hello(&mut first, PROTOCOL_VERSION).await;
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
}

/// Each agent keeps lasting mail connections. Many of them leave the places
/// of the other clients free: a new workbench and the vv CLI still connect.
#[tokio::test]
async fn many_mail_connections_leave_the_places_of_the_clients() {
    let place = place();
    let _server = start(&place, limits());
    drop(connect(&place.endpoint).await);
    let mut mail = Vec::new();
    for _ in 0..40 {
        mail.push(mail_connection(&place.endpoint).await);
    }

    let mut workbench = connect(&place.endpoint).await;
    let welcome = hello(&mut workbench, PROTOCOL_VERSION).await;
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
}

/// The requests of all workers can hold their blocking threads, as slow file
/// requests do. A blocking job of the engine, such as the workspace check of
/// a mail registration, still gets a thread at once.
#[test]
fn engine_work_gets_a_blocking_thread_while_every_worker_is_busy() {
    let limits = Limits::default();
    let runtime = limits.runtime().unwrap();
    let busy = Arc::new(std::sync::Barrier::new(limits.workers + 1));
    runtime.block_on(async {
        let (started, running) = std::sync::mpsc::channel();
        for _ in 0..limits.workers {
            let (busy, started) = (Arc::clone(&busy), started.clone());
            tokio::task::spawn_blocking(move || {
                started.send(()).unwrap();
                busy.wait();
            });
        }
        for _ in 0..limits.workers {
            running.recv().unwrap();
        }
        // The time limit only stops a test that would wait forever.
        let engine = tokio::task::spawn_blocking(|| ());
        let ran = tokio::time::timeout(Duration::from_secs(10), engine).await;
        busy.wait();
        assert!(ran.is_ok(), "the work of the engine waited for a worker");
    });
}

#[cfg(unix)]
#[tokio::test]
async fn a_folder_that_other_users_can_replace_is_refused() {
    use std::os::unix::fs::PermissionsExt;
    let place = place();
    let shared = place.endpoint.folder().parent().unwrap().join("shared");
    std::fs::create_dir(&shared).unwrap();
    std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o777)).unwrap();
    let endpoint = Endpoint::in_folder(shared.join("run"));

    let refused = endpoint.prepare().unwrap_err();
    assert!(refused.contains("Other users can replace"), "{refused}");

    assert!(refused.contains("mkdir -m 700"), "{refused}");
    assert!(refused.contains("export XDG_RUNTIME_DIR="), "{refused}");
    assert_eq!(
        shared.metadata().unwrap().permissions().mode() & 0o7777,
        0o777
    );

    // With the sticky bit, as on /tmp, other users cannot rename the folder.
    std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o1777)).unwrap();
    endpoint.prepare().unwrap();

    let folder = endpoint.folder();
    std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o755)).unwrap();
    let error = endpoint.check().unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
    assert!(error.to_string().contains("XDG_RUNTIME_DIR"), "{error}");
    assert_eq!(
        folder.metadata().unwrap().permissions().mode() & 0o7777,
        0o755
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_client_does_not_connect_through_a_folder_that_others_can_open() {
    use std::os::unix::fs::PermissionsExt;
    let place = place();
    let _server = start(&place, limits());
    connect(&place.endpoint).await;
    std::fs::set_permissions(
        place.endpoint.folder(),
        std::fs::Permissions::from_mode(0o755),
    )
    .unwrap();

    let refused = place.endpoint.connect().await.unwrap_err();
    assert_eq!(refused.kind(), std::io::ErrorKind::PermissionDenied);
}

// A client that opens the pipe and leaves at once does not stop the next
// client.
#[cfg(windows)]
#[tokio::test]
async fn clients_that_leave_at_once_do_not_spoil_the_pipe() {
    let place = place();
    let _server = start(&place, limits());
    connect(&place.endpoint).await;
    for _ in 0..5 {
        drop(place.endpoint.connect().await.unwrap());
    }
    let mut socket = connect(&place.endpoint).await;
    let welcome = hello(&mut socket, PROTOCOL_VERSION).await;
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
}

// Each operation of the endpoint checks the folders again, so that a link
// that changes after a check cannot lead the next operation elsewhere.
#[cfg(unix)]
#[tokio::test]
async fn an_operation_after_a_changed_link_checks_the_folders_again() {
    use std::os::unix::fs::PermissionsExt;
    let place = place();
    let base = place.endpoint.folder().parent().unwrap().to_path_buf();
    let safe = base.join("safe");
    let shared = base.join("shared");
    std::fs::create_dir(&safe).unwrap();
    std::fs::create_dir(&shared).unwrap();
    std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o777)).unwrap();
    let link = base.join("link");
    std::os::unix::fs::symlink(&safe, &link).unwrap();
    let endpoint = Endpoint::in_folder(link.join("run"));
    endpoint.prepare().unwrap();
    assert_eq!(endpoint.check().unwrap(), safe.join("run"));

    // The link now leads through a folder that other users can write.
    std::fs::remove_file(&link).unwrap();
    std::os::unix::fs::symlink(&shared, &link).unwrap();
    std::fs::create_dir(shared.join("run")).unwrap();
    std::fs::set_permissions(shared.join("run"), std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(
        endpoint
            .lock()
            .unwrap_err()
            .contains("Other users can replace")
    );
    assert_eq!(
        endpoint.connect().await.unwrap_err().kind(),
        std::io::ErrorKind::PermissionDenied
    );
}

#[tokio::test]
async fn a_client_that_does_not_read_loses_its_place_at_the_hello_deadline() {
    let place = place();
    let _server = start(
        &place,
        Limits {
            hello: Duration::from_millis(300),
            clients: 1,
            ..limits()
        },
    );
    // Many requests before hello, and no read of their answers, until the
    // answers fill the buffers.
    let mut flood = connect(&place.endpoint).await;
    for id in 0..5000 {
        let request = json!({"id": id, "method": "project.list", "params": {}});
        if tokio::time::timeout(
            Duration::from_millis(500),
            flood.send(Message::text(request.to_string())),
        )
        .await
        .is_err()
        {
            break;
        }
    }

    // After the deadline, the place of the client is free for another one;
    // until then, the engine closes a new connection at once.
    let welcome = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(stream) = place.endpoint.connect().await
                && let Ok((mut socket, _)) =
                    tokio_tungstenite::client_async("ws://localhost/", stream).await
            {
                let message =
                    json!({"id": 1, "method": "hello", "params": {"protocol": PROTOCOL_VERSION}});
                if socket
                    .send(Message::text(message.to_string()))
                    .await
                    .is_ok()
                    && let Some(welcome) = receive(&mut socket).await
                {
                    return welcome;
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
    drop(flood);
}

#[tokio::test]
async fn a_close_after_a_request_still_gets_a_close() {
    let place = place();
    let _server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;

    send(
        &mut socket,
        json!({"id": 1, "method": "project.list", "params": {}}),
    )
    .await;
    socket.close(None).await.unwrap();
    let closed = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match socket.next().await {
                Some(Ok(Message::Close(_))) => return true,
                Some(Ok(_)) => {}
                Some(Err(_)) | None => return false,
            }
        }
    })
    .await
    .unwrap();
    assert!(closed);
}

/// Limits with no worker, as when each worker runs a slow request: no request
/// gets an answer.
fn busy() -> Limits {
    Limits {
        workers: 0,
        clients: 1,
        ..limits()
    }
}

/// Says hello on a new connection, until the engine has a place for it.
async fn hello_when_free(endpoint: &Endpoint) -> Value {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(stream) = endpoint.connect().await
                && let Ok((mut socket, _)) =
                    tokio_tungstenite::client_async("ws://localhost/", stream).await
            {
                let message =
                    json!({"id": 1, "method": "hello", "params": {"protocol": PROTOCOL_VERSION}});
                if socket
                    .send(Message::text(message.to_string()))
                    .await
                    .is_ok()
                    && let Some(welcome) = receive(&mut socket).await
                {
                    return welcome;
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn a_client_that_leaves_with_queued_requests_frees_its_place() {
    let place = place();
    let _server = start(&place, busy());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    for id in 2..11 {
        send(
            &mut socket,
            json!({"id": id, "method": "project.list", "params": {}}),
        )
        .await;
    }
    drop(socket);

    let welcome = hello_when_free(&place.endpoint).await;
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
}

#[tokio::test]
async fn a_client_with_too_many_open_requests_is_closed() {
    let place = place();
    let _server = start(&place, busy());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    for id in 0..=MAX_OPEN_REQUESTS as u64 {
        let request = json!({"id": id + 2, "method": "project.list", "params": {}});
        if socket
            .send(Message::text(request.to_string()))
            .await
            .is_err()
        {
            break;
        }
    }
    // No worker is free, so the first frame from the engine is the close.
    let closed = tokio::time::timeout(Duration::from_secs(5), socket.next()).await;
    let Ok(Some(Ok(Message::Close(Some(frame))))) = closed else {
        panic!("The engine did not close the connection: {closed:?}");
    };
    assert_eq!(frame.code, CloseCode::Policy);
}

/// A message of the engine: a text frame as JSON, or a binary frame.
enum Received {
    Text(Value),
    Binary(Vec<u8>),
}

/// The id of the writes that send the answers of [`receive_until`], whose
/// answers no test reads.
const ANSWERS: u64 = 9_999;

async fn receive_any(socket: &mut Socket) -> Option<Received> {
    loop {
        match tokio::time::timeout(Duration::from_secs(20), socket.next())
            .await
            .ok()??
        {
            Ok(Message::Text(text)) => {
                let value: Value = serde_json::from_str(&text).unwrap();
                if value["id"] != ANSWERS {
                    return Some(Received::Text(value));
                }
            }
            Ok(Message::Binary(bytes)) => return Some(Received::Binary(bytes.to_vec())),
            Ok(Message::Close(_)) | Err(_) => return None,
            Ok(_) => {}
        }
    }
}

/// Reads until `done` says that the text of the output frames, or the
/// messages, are enough, and returns the messages.
///
/// The client answers the queries of the program, as the terminal of the web
/// UI does while it is attached: on Windows, the pseudo-console asks for the
/// position of the cursor before the shell starts, and waits for the answer.
async fn receive_until(
    socket: &mut Socket,
    done: impl Fn(&str, &[Value]) -> bool,
) -> (String, Vec<Value>) {
    let mut output = Vec::new();
    let mut texts = Vec::new();
    let mut terminal = Terminal::new(80, 24);
    loop {
        let text = String::from_utf8_lossy(&output).into_owned();
        if done(&text, &texts) {
            return (text, texts);
        }
        match receive_any(socket).await.expect("the engine sends more") {
            Received::Text(value) => {
                if value["event"] == "session.resized" {
                    let size = |name: &str| value["params"][name].as_u64().unwrap() as u16;
                    terminal.resize(size("columns"), size("rows"));
                }
                texts.push(value);
            }
            Received::Binary(frame) => {
                // The kind, the session id, and for a screen, the size.
                let start = if frame[0] == 1 {
                    let size = |at: usize| u16::from_be_bytes([frame[at], frame[at + 1]]);
                    terminal = Terminal::new(size(17), size(19));
                    21
                } else {
                    17
                };
                let answers = terminal.write(&frame[start..]);
                if !answers.is_empty() {
                    let session = String::from_utf8_lossy(&frame[1..17]).into_owned();
                    let data = base64_bytes(&answers);
                    send(
                        socket,
                        json!({"id": ANSWERS, "method": "session.write", "params": {"session": session, "data": data}}),
                    )
                    .await;
                }
                output.extend_from_slice(&frame[start..]);
            }
        }
    }
}

fn base64(text: &str) -> String {
    base64_bytes(text.as_bytes())
}

fn base64_bytes(bytes: &[u8]) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

async fn create_session(socket: &mut Socket) -> String {
    send(
        socket,
        json!({"id": 2, "method": "session.create", "params": {"columns": 80, "rows": 24}}),
    )
    .await;
    let answer = receive(socket).await.unwrap();
    answer["result"]["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_client_clears_a_session_and_receives_a_fresh_screen() {
    let place = place();
    let _server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let session = create_session(&mut socket).await;

    for (id, method) in [(3, "session.attach"), (4, "session.clear")] {
        send(
            &mut socket,
            json!({"id": id, "method": method, "params": {"session": session}}),
        )
        .await;
        let mut answered = false;
        let mut screen = false;
        while !answered || !screen {
            match receive_any(&mut socket)
                .await
                .expect("a reply and a screen")
            {
                Received::Text(value) if value["id"] == id => {
                    assert!(value.get("result").is_some(), "{value}");
                    answered = true;
                }
                Received::Binary(frame) if frame[0] == 1 => {
                    assert_eq!(&frame[1..17], session.as_bytes());
                    screen = true;
                }
                _ => {}
            }
        }
    }
}

/// A client hides its terminal of an attached session, and attaches again
/// for the screen. A session that the client did not attach has nothing to
/// hide.
#[tokio::test]
async fn a_client_hides_its_terminal_and_attaches_again_for_the_screen() {
    let place = place();
    let _server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let session = create_session(&mut socket).await;
    let answer = |id: u64| move |_: &str, texts: &[Value]| texts.iter().any(|t| t["id"] == id);
    let find = |texts: Vec<Value>, id: u64| texts.into_iter().find(|t| t["id"] == id).unwrap();

    send(
        &mut socket,
        json!({"id": 3, "method": "session.hide", "params": {"session": session}}),
    )
    .await;
    let (_, texts) = receive_until(&mut socket, answer(3)).await;
    assert_eq!(find(texts, 3)["error"]["code"], "notFound");

    send(
        &mut socket,
        json!({"id": 4, "method": "session.attach", "params": {"session": session}}),
    )
    .await;
    receive_until(&mut socket, answer(4)).await;
    send(
        &mut socket,
        json!({"id": 5, "method": "session.hide", "params": {"session": session}}),
    )
    .await;
    let (_, texts) = receive_until(&mut socket, answer(5)).await;
    assert_eq!(find(texts, 5)["result"], json!({}));

    send(
        &mut socket,
        json!({"id": 6, "method": "session.attach", "params": {"session": session}}),
    )
    .await;
    receive_until(&mut socket, answer(6)).await;
    let Some(Received::Binary(screen)) = receive_any(&mut socket).await else {
        panic!("the screen comes after the attach");
    };
    assert_eq!(screen[0], 1);
    assert_eq!(&screen[1..17], session.as_bytes());
}

/// A client attaches to a session: it gets the screen, then the output of
/// its input, the change of the size, and the end of the session.
#[tokio::test]
async fn a_client_attaches_to_a_session() {
    let place = place();
    let _server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let session = create_session(&mut socket).await;

    send(
        &mut socket,
        json!({"id": 3, "method": "session.attach", "params": {"session": session}}),
    )
    .await;
    let (_, texts) =
        receive_until(&mut socket, |_, texts| texts.iter().any(|t| t["id"] == 3)).await;
    assert_eq!(texts[0]["result"]["id"], session.as_str());
    let screen = receive_any(&mut socket).await.unwrap();
    let Received::Binary(screen) = screen else {
        panic!("the screen comes first");
    };
    assert_eq!(screen[0], 1);
    assert_eq!(&screen[1..17], session.as_bytes());
    assert_eq!(&screen[17..21], &[0, 80, 0, 24]);

    let input = base64("echo vvorkflow-check\r");
    send(
        &mut socket,
        json!({"id": 4, "method": "session.write", "params": {"session": session, "data": input}}),
    )
    .await;
    receive_until(&mut socket, |text, _| {
        text.matches("vvorkflow-check").count() >= 2
    })
    .await;

    send(
        &mut socket,
        json!({"id": 5, "method": "session.resize", "params": {"session": session, "columns": 100, "rows": 30}}),
    )
    .await;
    let (_, texts) = receive_until(&mut socket, |_, texts| {
        texts.iter().any(|t| t["event"] == "session.resized")
    })
    .await;
    let resized = texts
        .iter()
        .find(|t| t["event"] == "session.resized")
        .unwrap();
    assert_eq!(
        resized["params"],
        json!({"session": session, "columns": 100, "rows": 30})
    );

    send(
        &mut socket,
        json!({"id": 6, "method": "session.write", "params": {"session": session, "data": base64("exit 4\r")}}),
    )
    .await;
    let (_, texts) = receive_until(&mut socket, |_, texts| {
        texts.iter().any(|t| t["event"] == "session.ended")
    })
    .await;
    let ended = texts
        .iter()
        .find(|t| t["event"] == "session.ended")
        .unwrap();
    assert_eq!(
        ended["params"],
        json!({"session": session, "exitCode": 4, "signal": null})
    );

    send(
        &mut socket,
        json!({"id": 7, "method": "session.write", "params": {"session": session, "data": "!"}}),
    )
    .await;
    let (_, texts) =
        receive_until(&mut socket, |_, texts| texts.iter().any(|t| t["id"] == 7)).await;
    assert_eq!(texts.last().unwrap()["error"]["code"], "invalidArgument");
}

/// A session continues when its client leaves: the next client gets the
/// screen with the output so far.
#[tokio::test]
async fn a_session_continues_without_its_client() {
    let place = place();
    let _server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let session = create_session(&mut socket).await;
    let input = base64("echo vvorkflow-kept\r");
    send(
        &mut socket,
        json!({"id": 3, "method": "session.write", "params": {"session": session, "data": input}}),
    )
    .await;
    receive(&mut socket).await.unwrap();
    // Wait for the shell to run the command.
    tokio::time::sleep(Duration::from_secs(1)).await;
    drop(socket);

    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    send(
        &mut socket,
        json!({"id": 2, "method": "session.list", "params": {}}),
    )
    .await;
    let list = receive(&mut socket).await.unwrap();
    assert_eq!(list["result"][0]["id"], session.as_str());
    send(
        &mut socket,
        json!({"id": 3, "method": "session.attach", "params": {"session": session}}),
    )
    .await;
    receive_until(&mut socket, |text, _| {
        text.matches("vvorkflow-kept").count() >= 2
    })
    .await;
    send(
        &mut socket,
        json!({"id": 4, "method": "session.kill", "params": {"session": session}}),
    )
    .await;
    receive_until(&mut socket, |_, texts| {
        texts.iter().any(|t| t["event"] == "session.ended")
    })
    .await;
}

/// An engine with sessions refuses `shutdown`, and stops with `force`, after
/// it ends the sessions.
#[tokio::test]
async fn shutdown_with_sessions_needs_force() {
    let place = place();
    let server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    create_session(&mut socket).await;

    send(
        &mut socket,
        json!({"id": 3, "method": "shutdown", "params": {}}),
    )
    .await;
    let refused = receive(&mut socket).await.unwrap();
    assert_eq!(refused["error"]["code"], "failedPrecondition");
    assert!(refused["error"]["message"].as_str().unwrap().contains('1'));
    assert!(!server.is_finished());

    send(
        &mut socket,
        json!({"id": 4, "method": "shutdown", "params": {"force": true}}),
    )
    .await;
    let (_, texts) =
        receive_until(&mut socket, |_, texts| texts.iter().any(|t| t["id"] == 4)).await;
    assert_eq!(texts.last().unwrap(), &json!({"id": 4, "result": {}}));
    tokio::time::timeout(Duration::from_secs(10), server)
        .await
        .expect("the engine stops")
        .unwrap()
        .unwrap();
}

/// The engine does not stop for the idle time while a session runs.
#[tokio::test]
async fn a_session_keeps_the_engine() {
    let place = place();
    let server = start(
        &place,
        Limits {
            idle: Duration::from_millis(300),
            ..limits()
        },
    );
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let session = create_session(&mut socket).await;
    drop(socket);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(!server.is_finished());

    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    send(
        &mut socket,
        json!({"id": 2, "method": "session.kill", "params": {"session": session}}),
    )
    .await;
    receive(&mut socket).await.unwrap();
    // Wait for the end of the shell.
    tokio::time::sleep(Duration::from_secs(1)).await;
    drop(socket);
    tokio::time::timeout(Duration::from_secs(10), server)
        .await
        .expect("the engine stops")
        .unwrap()
        .unwrap();
}

/// A connection watches a worktree: a change of a file comes as
/// `worktree.changed` after the answer of the watch; after the unwatch, and
/// in a connection that does not watch, nothing comes.
#[tokio::test]
async fn a_watched_worktree_sends_its_changes() {
    let place = place();
    let folder = place.root.join("app");
    std::fs::create_dir(&folder).unwrap();
    let worktree = folder.to_string_lossy().into_owned();
    let server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    let mut other = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    hello(&mut other, PROTOCOL_VERSION).await;

    send(
        &mut socket,
        json!({"id": 2, "method": "worktree.watch", "params": {"worktree": worktree}}),
    )
    .await;
    let refused = receive(&mut socket).await.unwrap();
    assert_eq!(refused["error"]["code"], "permissionDenied");

    send(
        &mut socket,
        json!({"id": 3, "method": "folder.open", "params": {"path": worktree}}),
    )
    .await;
    assert_eq!(receive(&mut socket).await.unwrap()["id"], 3);
    for id in [4, 5] {
        send(
            &mut socket,
            json!({"id": id, "method": "worktree.watch", "params": {"worktree": worktree}}),
        )
        .await;
        assert_eq!(
            receive(&mut socket).await.unwrap(),
            json!({"id": id, "result": {}})
        );
    }

    std::fs::write(folder.join("notes.md"), "n\n").unwrap();
    let (_, texts) = receive_until(&mut socket, |_, texts| !texts.is_empty()).await;
    assert_eq!(
        texts[0],
        json!({"event": "worktree.changed", "params": {"worktree": worktree, "paths": ["notes.md"]}})
    );

    send(
        &mut socket,
        json!({"id": 6, "method": "worktree.unwatch", "params": {"worktree": worktree}}),
    )
    .await;
    assert_eq!(
        receive(&mut socket).await.unwrap(),
        json!({"id": 6, "result": {}})
    );
    std::fs::write(folder.join("notes.md"), "changed\n").unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    send(
        &mut socket,
        json!({"id": 7, "method": "project.list", "params": {}}),
    )
    .await;
    assert_eq!(receive(&mut socket).await.unwrap()["id"], 7);
    send(
        &mut other,
        json!({"id": 2, "method": "project.list", "params": {}}),
    )
    .await;
    assert_eq!(receive(&mut other).await.unwrap()["id"], 2);

    send(
        &mut socket,
        json!({"id": 8, "method": "shutdown", "params": {}}),
    )
    .await;
    assert_eq!(receive(&mut socket).await.unwrap()["id"], 8);
    server.await.unwrap().unwrap();
}

/// The answer of the request `id`, after the answers of other requests.
async fn answer_of(socket: &mut Socket, id: u64, others: &mut Vec<Value>) -> Value {
    loop {
        let value = receive(socket).await.expect("the engine answers");
        if value["id"] == id {
            return value;
        }
        others.push(value);
    }
}

#[tokio::test]
async fn a_search_answers_in_pages_and_a_new_search_stops_the_one_before() {
    let place = place();
    let folder = place.root.join("app");
    std::fs::create_dir(&folder).unwrap();
    for n in 0..300 {
        std::fs::write(folder.join(format!("f{n:03}.txt")), "job\n").unwrap();
    }
    let worktree = folder.to_string_lossy().into_owned();
    let server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    send(
        &mut socket,
        json!({"id": 2, "method": "folder.open", "params": {"path": worktree}}),
    )
    .await;
    assert_eq!(receive(&mut socket).await.unwrap()["id"], 2);
    let search = |id: u64, query: &str| {
        json!({"id": id, "method": "search.text", "params": {
            "worktree": worktree, "query": query,
            "matchCase": false, "wholeWord": false, "regex": false,
        }})
    };

    // The second search stops the first one, whose page ends it.
    send(&mut socket, search(3, "job")).await;
    send(&mut socket, search(4, "f2")).await;
    let mut others = Vec::new();
    let first = answer_of(&mut socket, 3, &mut others).await;
    assert_eq!(first["result"]["search"], 1);
    assert_eq!(first["result"]["done"], true);
    assert_eq!(first["result"]["truncated"], true);

    // The pages of the second search hold each match once, in the order of
    // the files, until the page that ends it.
    let mut page = answer_of(&mut socket, 4, &mut others).await["result"].clone();
    let mut paths = Vec::new();
    let mut id = 5;
    loop {
        assert_eq!(page["search"], 2);
        for found in page["matches"].as_array().unwrap() {
            paths.push(found["path"].as_str().unwrap().to_owned());
        }
        if page["done"] == true {
            break;
        }
        let more = json!({"id": id, "method": "search.more", "params": {"search": 2}});
        send(&mut socket, more).await;
        page = answer_of(&mut socket, id, &mut others).await["result"].clone();
        id += 1;
    }
    assert_eq!(page["truncated"], false);
    assert!(others.is_empty(), "{others:?}");
    // No file holds "f2"; the search reads the text, not the names.
    assert!(paths.is_empty(), "{paths:?}");

    send(&mut socket, search(20, "job")).await;
    let mut paths = Vec::new();
    let mut page = answer_of(&mut socket, 20, &mut others).await["result"].clone();
    let mut id = 21;
    loop {
        for found in page["matches"].as_array().unwrap() {
            paths.push(found["path"].as_str().unwrap().to_owned());
        }
        if page["done"] == true {
            break;
        }
        let more = json!({"id": id, "method": "search.more", "params": {"search": 3}});
        send(&mut socket, more).await;
        page = answer_of(&mut socket, id, &mut others).await["result"].clone();
        id += 1;
    }
    let expected: Vec<String> = (0..300).map(|n| format!("f{n:03}.txt")).collect();
    assert_eq!(paths, expected);

    // Quick Open ranks the files in the engine: the name first, then the
    // shorter path.
    let list = json!({"id": 80, "method": "search.files", "params": {"worktrees": [worktree], "query": "F29"}});
    send(&mut socket, list).await;
    let listed = answer_of(&mut socket, 80, &mut others).await;
    let files = listed["result"]["files"].as_array().unwrap();
    let starts: Vec<String> = (290..300).map(|n| format!("f{n}.txt")).collect();
    assert_eq!(
        files[..10]
            .iter()
            .map(|f| f["path"].as_str().unwrap())
            .collect::<Vec<_>>(),
        starts
    );
    assert!(files[..10].iter().all(|f| f["score"] == 1));
    // Then the files with the letters in order, such as f029.txt.
    assert!(
        files[10..]
            .iter()
            .all(|f| f["score"].as_u64().unwrap() >= 4)
    );

    // A search that is not the search of the connection has no page, and a
    // cancel of it changes nothing.
    let more = json!({"id": 90, "method": "search.more", "params": {"search": 1}});
    send(&mut socket, more).await;
    let refused = answer_of(&mut socket, 90, &mut others).await;
    assert_eq!(refused["error"]["code"], "notFound");
    let cancel = json!({"id": 91, "method": "search.cancel", "params": {"search": 1}});
    send(&mut socket, cancel).await;
    assert_eq!(
        answer_of(&mut socket, 91, &mut others).await,
        json!({"id": 91, "result": {}})
    );

    send(
        &mut socket,
        json!({"id": 99, "method": "shutdown", "params": {}}),
    )
    .await;
    assert_eq!(answer_of(&mut socket, 99, &mut others).await["id"], 99);
    server.await.unwrap().unwrap();
}

#[tokio::test]
async fn quick_open_lists_the_files_of_each_worktree_in_one_answer() {
    let place = place();
    let server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let mut worktrees = Vec::new();
    for (id, name, filler) in [(2, "a", 1_000), (3, "b", 0)] {
        let folder = place.root.join(name);
        std::fs::create_dir_all(folder.join("fill")).unwrap();
        std::fs::write(folder.join("needle.txt"), "").unwrap();
        for n in 0..filler {
            std::fs::write(folder.join(format!("fill/{n}.txt")), "").unwrap();
        }
        let worktree = folder.to_string_lossy().into_owned();
        let open = json!({"id": id, "method": "folder.open", "params": {"path": worktree}});
        send(&mut socket, open).await;
        assert_eq!(receive(&mut socket).await.unwrap()["id"], id);
        worktrees.push(worktree);
    }
    let list = json!({"id": 4, "method": "search.files", "params": {"worktrees": worktrees, "query": "needle"}});
    send(&mut socket, list).await;
    let listed = receive(&mut socket).await.unwrap();
    assert_eq!(
        listed["result"]["files"],
        json!([
            {"worktree": worktrees[0], "path": "needle.txt", "score": 1},
            {"worktree": worktrees[1], "path": "needle.txt", "score": 1},
        ]),
        "{listed}"
    );
    send(
        &mut socket,
        json!({"id": 99, "method": "shutdown", "params": {}}),
    )
    .await;
    assert_eq!(receive(&mut socket).await.unwrap()["id"], 99);
    server.await.unwrap().unwrap();
}

const TOKEN: &str = "0123456789abcdefghijklmnopqrstuvwxyz-_ABCDEF";

/// A remote listener on a free port of 127.0.0.1, and its port. The engine
/// takes it bound, so that no other program can take the port first.
async fn remote_listener() -> (RemoteListener, u16) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let remote = RemoteListener::new(listener, Token::new(TOKEN).unwrap()).unwrap();
    (remote, port)
}

/// An engine with remote access, and the port of its remote listener.
async fn start_remote(place: &Place, limits: Limits) -> (JoinHandle<Result<(), String>>, u16) {
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = place.endpoint.clone();
    let (remote, port) = remote_listener().await;
    let server = tokio::spawn(async move { serve(&endpoint, engine, limits, Some(remote)).await });
    (server, port)
}

type RemoteSocket = WebSocketStream<tokio::net::TcpStream>;

/// Connects to the remote listener with this `Authorization` header, when
/// the engine listens, within two seconds. Returns the HTTP status of a
/// refused handshake.
async fn connect_remote(port: u16, authorization: Option<&str>) -> Result<RemoteSocket, u16> {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    use tokio_tungstenite::tungstenite::http::header::AUTHORIZATION;
    for _ in 0..100 {
        let Ok(stream) = tokio::net::TcpStream::connect(("127.0.0.1", port)).await else {
            tokio::time::sleep(Duration::from_millis(20)).await;
            continue;
        };
        let mut request = "ws://127.0.0.1/".into_client_request().unwrap();
        if let Some(value) = authorization {
            request
                .headers_mut()
                .insert(AUTHORIZATION, value.parse().unwrap());
        }
        return match tokio_tungstenite::client_async(request, stream).await {
            Ok((socket, _)) => Ok(socket),
            Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
                Err(response.status().as_u16())
            }
            Err(error) => panic!("the handshake fails: {error}"),
        };
    }
    panic!("the engine does not listen for remote clients");
}

async fn request(socket: &mut RemoteSocket, id: u64, method: &str, params: Value) -> Value {
    let message = json!({"id": id, "method": method, "params": params});
    socket
        .send(Message::text(message.to_string()))
        .await
        .unwrap();
    loop {
        match socket.next().await.unwrap().unwrap() {
            Message::Text(text) => return serde_json::from_str(&text).unwrap(),
            _ => continue,
        }
    }
}

/// A remote client needs the token in its handshake, before any message;
/// with it, the client says hello and stops the engine.
#[tokio::test]
async fn a_remote_client_needs_the_token() {
    let place = place();
    let (server, port) = start_remote(&place, limits()).await;

    assert_eq!(connect_remote(port, None).await.err(), Some(401));
    let wrong = format!("Bearer {TOKEN}x");
    assert_eq!(connect_remote(port, Some(&wrong)).await.err(), Some(401));
    assert_eq!(connect_remote(port, Some(TOKEN)).await.err(), Some(401));

    let header = format!("Bearer {TOKEN}");
    let mut socket = connect_remote(port, Some(&header)).await.unwrap();
    let welcome = request(
        &mut socket,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
    let done = request(&mut socket, 2, "shutdown", json!({})).await;
    assert_eq!(done, json!({"id": 2, "result": {}}));
    server.await.unwrap().unwrap();
}

/// A network client whose peer is gone, as a laptop that sleeps, answers no
/// ping: the engine ends its connection after the silent time, and its place
/// is free again. A client that reads answers each ping and stays.
#[tokio::test]
async fn a_network_client_that_answers_no_ping_loses_its_connection() {
    let place = place();
    let limits = Limits {
        silent: Duration::from_millis(600),
        clients: 1,
        ..limits()
    };
    let (_server, port) = start_remote(&place, limits).await;
    let header = format!("Bearer {TOKEN}");
    let hello = json!({"protocol": PROTOCOL_VERSION});

    // A live client reads, so its WebSocket answers each ping.
    let mut live = connect_remote(port, Some(&header)).await.unwrap();
    request(&mut live, 1, "hello", hello.clone()).await;
    let mut pings = 0;
    let until = tokio::time::Instant::now() + Duration::from_millis(1_500);
    while let Ok(Some(Ok(message))) = tokio::time::timeout_at(until, live.next()).await {
        pings += usize::from(matches!(message, Message::Ping(_)));
    }
    assert!(pings > 0, "the engine sends a ping to a silent client");
    let answer = request(&mut live, 2, "project.list", json!({})).await;
    assert!(answer.get("result").is_some(), "{answer}");
    drop(live);

    // A gone client reads nothing: the engine ends its connection.
    let mut gone = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(mut socket) = connect_remote(port, Some(&header)).await
                && request(&mut socket, 1, "hello", hello.clone()).await["result"].is_object()
            {
                return socket;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    let ended = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match gone.next().await {
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                Some(Ok(Message::Close(_)) | Err(_)) | None => return true,
                Some(Ok(_)) => {}
            }
        }
    })
    .await
    .unwrap();
    assert!(ended);
    // The place of the gone client is free for a new one.
    let mut next = connect_remote(port, Some(&header)).await.unwrap();
    let welcome = request(&mut next, 1, "hello", hello).await;
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
}

/// Network peers that prove nothing have their own few places for the
/// handshake: they never keep out a local client, and each of them has one
/// deadline from its accept.
#[tokio::test]
async fn network_peers_that_prove_nothing_never_keep_out_a_local_client() {
    use tokio::io::AsyncReadExt;
    let place = place();
    let limits = Limits {
        hello: Duration::from_millis(500),
        clients: 1,
        peers: 1,
        ..limits()
    };
    let (_server, port) = start_remote(&place, limits).await;
    // A peer that sends nothing takes the one network place.
    let mut silent = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    // The next network peer is closed at once.
    let mut next = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    let mut byte = [0];
    let read = tokio::time::timeout(Duration::from_millis(300), next.read(&mut byte)).await;
    assert!(matches!(read, Ok(Ok(0) | Err(_))), "{read:?}");
    // A local client still connects and says hello.
    let mut local = connect(&place.endpoint).await;
    let welcome = hello(&mut local, PROTOCOL_VERSION).await;
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
    // The silent peer is closed at its deadline from the accept.
    let read = tokio::time::timeout(Duration::from_secs(2), silent.read(&mut byte)).await;
    assert!(matches!(read, Ok(Ok(0) | Err(_))), "{read:?}");
}

/// A mail link of another engine that does not prove the mail key takes no
/// mail place: the mail of the agents still connects, and the link is
/// closed at the deadline of its handshake.
#[tokio::test]
async fn a_mail_link_that_proves_nothing_takes_no_mail_place() {
    let place = place();
    let limits = Limits {
        hello: Duration::from_millis(500),
        mail: 1,
        ..limits()
    };
    let (_server, port) = start_remote(&place, limits).await;
    let stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    let (mut link, _) =
        tokio_tungstenite::client_async(format!("ws://127.0.0.1:{port}/mailbox/peers/v1"), stream)
            .await
            .expect("the handshake of a mail link needs no token");
    // The one mail place stays for an agent.
    let _mail = mail_connection(&place.endpoint).await;
    let closed = tokio::time::timeout(Duration::from_secs(5), link.next()).await;
    assert!(
        matches!(
            closed,
            Ok(None | Some(Err(_)) | Some(Ok(Message::Close(_))))
        ),
        "{closed:?}"
    );
}

/// A client with the token can already run each command on the engine
/// computer, so the folder picker reads each folder of it for that client,
/// but not the private folder of the projects root, and its open of the
/// picked folder shares it.
#[tokio::test]
async fn a_client_with_the_token_browses_each_folder_but_the_private_one() {
    let place = place();
    let outside = place.root.parent().unwrap().join("outside");
    std::fs::create_dir_all(outside.join("inner")).unwrap();
    std::fs::create_dir_all(place.root.join(".vvorkflow")).unwrap();
    let (server, port) = start_remote(&place, limits()).await;
    let header = format!("Bearer {TOKEN}");
    let mut remote = connect_remote(port, Some(&header)).await.unwrap();
    request(
        &mut remote,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;

    let browse = json!({"path": outside.to_string_lossy()});
    let listing = request(&mut remote, 2, "folder.browse", browse).await;
    let listing = &listing["result"];
    assert_eq!(listing["folders"][0]["name"], "inner", "{listing}");
    assert_eq!(listing["canOpen"], true, "{listing}");
    assert_eq!(listing["sharesOnOpen"], true, "{listing}");
    let browse = json!({"path": place.root.to_string_lossy(), "child": ".vvorkflow"});
    let refused = request(&mut remote, 3, "folder.browse", browse).await;
    assert_eq!(refused["error"]["code"], "permissionDenied", "{refused}");

    let open = json!({
        "path": listing["key"],
        "approve": true,
        "pickedFolderVersion": listing["folderVersion"],
    });
    let wrong = json!({"target":{"kind":"path","path":listing["key"],"approve":true,"pickedFolderVersion":"stale"}});
    let refused = request(&mut remote, 40, "workspace.resume", wrong).await;
    assert_eq!(refused["error"]["code"], "conflict", "{refused}");
    let mut picked = open.clone();
    picked["kind"] = json!("path");
    let resumed = request(
        &mut remote,
        41,
        "workspace.resume",
        json!({"target":picked}),
    )
    .await;
    assert_eq!(
        resumed["result"]["opened"]["workspace"]["key"], listing["key"],
        "{resumed}"
    );
    let opened = request(&mut remote, 4, "workspace.open", open).await;
    assert!(opened["result"]["key"].is_string(), "{opened}");
    assert_eq!(opened["result"]["key"], listing["key"], "{opened}");
    let recent = request(&mut remote, 5, "workspace.recent", json!({})).await;
    assert_eq!(
        recent["result"][0]["key"], opened["result"]["key"],
        "{recent}"
    );

    request(&mut remote, 6, "shutdown", json!({})).await;
    server.await.unwrap().unwrap();
}

/// A remote client opens and reaches only the folders in the projects root,
/// also after a symbolic link, and also when a local client opened the
/// folder outside it.
#[cfg(unix)]
#[tokio::test]
async fn a_remote_client_reaches_only_the_projects_root() {
    let place = place();
    let inside = place.root.join("app");
    std::fs::create_dir(&inside).unwrap();
    let outside = place.root.parent().unwrap().join("outside");
    std::fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, place.root.join("link")).unwrap();
    let (server, port) = start_remote(&place, limits()).await;
    let mut local = connect(&place.endpoint).await;
    hello(&mut local, PROTOCOL_VERSION).await;
    let header = format!("Bearer {TOKEN}");
    let mut remote = connect_remote(port, Some(&header)).await.unwrap();
    request(
        &mut remote,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;

    let open = |path: &std::path::Path| json!({"path": path.to_string_lossy()});
    let opened = request(&mut remote, 2, "folder.open", open(&inside)).await;
    assert!(opened["result"].is_object(), "{opened}");
    for (id, path) in [(3, outside.clone()), (4, place.root.join("link"))] {
        let refused = request(&mut remote, id, "folder.open", open(&path)).await;
        assert_eq!(refused["error"]["code"], "permissionDenied", "{refused}");
    }

    // A local client opens the folder outside: the remote client still
    // cannot reach it.
    send(
        &mut local,
        json!({"id": 2, "method": "folder.open", "params": open(&outside)}),
    )
    .await;
    assert!(receive(&mut local).await.unwrap()["result"].is_object());
    let list = json!({"worktree": outside.to_string_lossy(), "path": ""});
    let refused = request(&mut remote, 5, "directory.list", list).await;
    assert_eq!(refused["error"]["code"], "permissionDenied", "{refused}");
    let list = json!({"worktree": inside.to_string_lossy(), "path": ""});
    assert!(request(&mut remote, 6, "directory.list", list).await["result"].is_array());

    request(&mut remote, 7, "shutdown", json!({})).await;
    server.await.unwrap().unwrap();
}

/// The check of `ide.watch` of a remote client resolves the path of the
/// workspace on a blocking thread: a workspace in the projects root is
/// watched, one outside it is refused, and the connection goes on.
#[tokio::test]
async fn a_remote_client_watches_only_a_workspace_in_its_reach() {
    let place = place();
    let inside = place.root.join("app");
    std::fs::create_dir(&inside).unwrap();
    let outside = place.root.parent().unwrap().join("outside");
    std::fs::create_dir(&outside).unwrap();
    let (server, port) = start_remote(&place, limits()).await;
    let header = format!("Bearer {TOKEN}");
    let mut remote = connect_remote(port, Some(&header)).await.unwrap();
    request(
        &mut remote,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;
    let watch = |path: &std::path::Path| json!({"workspace": path.to_string_lossy()});
    let refused = request(&mut remote, 2, "ide.watch", watch(&outside)).await;
    assert_eq!(refused["error"]["code"], "permissionDenied", "{refused}");
    let watched = request(&mut remote, 3, "ide.watch", watch(&inside)).await;
    assert_eq!(watched["result"], json!({}), "{watched}");
    request(&mut remote, 4, "shutdown", json!({})).await;
    server.await.unwrap().unwrap();
}

/// With remote access, the engine does not stop when no client is
/// connected, because no app can start it on another machine.
#[tokio::test]
async fn remote_access_keeps_the_engine() {
    let place = place();
    let limits = Limits {
        idle: Duration::from_millis(100),
        ..Limits::default()
    };
    let (server, port) = start_remote(&place, limits).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!server.is_finished());
    let header = format!("Bearer {TOKEN}");
    let mut socket = connect_remote(port, Some(&header)).await.unwrap();
    request(
        &mut socket,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;
    request(&mut socket, 2, "shutdown", json!({})).await;
    server.await.unwrap().unwrap();
}

#[tokio::test]
async fn idle_preference_waits_for_the_last_client_and_the_last_shell() {
    let place = place();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let shared = engine.clone();
    let endpoint = place.endpoint.clone();
    let settings = place._base.path().join("settings.json");
    let file = settings.clone();
    let enabled = r#"{"stopEngineWhenIdle":true}"#;
    std::fs::write(&settings, enabled).unwrap();
    let mut server = tokio::spawn(async move {
        vvorkflow_server::serve_configured(&endpoint, shared, limits(), None, None, Some(file))
            .await
    });
    // The app probes the endpoint before making its first protocol request.
    drop(connect(&place.endpoint).await);
    let grace = Duration::from_millis(150);
    assert!(tokio::time::timeout(grace, &mut server).await.is_err());
    let mut first = connect(&place.endpoint).await;
    hello(&mut first, PROTOCOL_VERSION).await;
    let mut second = connect(&place.endpoint).await;
    hello(&mut second, PROTOCOL_VERSION).await;
    drop(first);
    assert!(tokio::time::timeout(grace, &mut server).await.is_err());

    // A change made while connected applies without an engine restart.
    std::fs::write(&settings, r#"{"stopEngineWhenIdle":false}"#).unwrap();
    drop(second);
    assert!(tokio::time::timeout(grace, &mut server).await.is_err());
    let mut third = connect(&place.endpoint).await;
    hello(&mut third, PROTOCOL_VERSION).await;
    let session = create_session(&mut third).await;
    let shell = engine.sessions().get(&session).unwrap();
    std::fs::write(&settings, enabled).unwrap();
    drop(third);
    assert!(tokio::time::timeout(grace, &mut server).await.is_err());
    assert_eq!(engine.sessions().count(), 1);
    shell.kill();
    tokio::time::timeout(Duration::from_secs(5), server)
        .await
        .expect("the shell exit wakes the idle engine")
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn idle_preference_never_stops_an_engine_that_accepts_remote_connections() {
    use vvorkflow_server::{Device, DirectListener, serve_configured};
    for use_tls in [true, false] {
        let place = place();
        let settings = place._base.path().join("settings.json");
        std::fs::write(&settings, r#"{"stopEngineWhenIdle":true}"#).unwrap();
        let (forward, direct) = if use_tls {
            let trust = place._base.path().join("trusted.json");
            std::fs::write(&trust, "[]").unwrap();
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let direct = DirectListener::new(listener, Device::generate().unwrap(), trust).unwrap();
            (None, Some(direct))
        } else {
            (Some(remote_listener().await.0), None)
        };
        let engine = Arc::new(Engine::new(&place.root).unwrap());
        let endpoint = place.endpoint.clone();
        let short = Limits {
            idle: Duration::from_millis(100),
            ..limits()
        };
        let mut server = tokio::spawn(async move {
            serve_configured(&endpoint, engine, short, forward, direct, Some(settings)).await
        });
        let mut socket = connect(&place.endpoint).await;
        hello(&mut socket, PROTOCOL_VERSION).await;
        drop(socket);
        assert!(
            tokio::time::timeout(Duration::from_millis(350), &mut server)
                .await
                .is_err()
        );
        let mut next = connect(&place.endpoint).await;
        send(&mut next, json!({"id":1,"method":"shutdown","params":{}})).await;
        assert_eq!(receive(&mut next).await.unwrap()["result"], json!({}));
        server.await.unwrap().unwrap();
    }
}

/// The engine of `VVORKFLOW_TEST_ENDPOINT`, for a test that runs this binary
/// as a separate process.
#[tokio::test]
async fn isolated_engine_fixture() {
    let Some(folder) = std::env::var_os("VVORKFLOW_TEST_ENDPOINT") else {
        return;
    };
    let folder = std::path::PathBuf::from(folder);
    let engine = Arc::new(Engine::new(&folder.join("projects")).unwrap());
    let endpoint = Endpoint::in_folder(folder.join("run"));
    serve(&endpoint, engine, limits(), None).await.unwrap();
}

/// A process that the test stops when it ends, also when it fails.
struct Child(std::process::Child);

impl Drop for Child {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

// The hooks of the user read one `mail-cli`. An engine on an isolated
// endpoint, such as a check, MUST NOT write it, even as `vvorkflow-server`.
#[tokio::test]
async fn an_isolated_engine_leaves_the_mail_cli_of_the_user() {
    let base = tempfile::tempdir().unwrap();
    let base = base.path().canonicalize().unwrap();
    let user = base.join("user");
    let published = user.join(vvorkflow_server::PROFILE_DIR).join("mail-cli");
    std::fs::create_dir_all(published.parent().unwrap()).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for folder in [&user, &published.parent().unwrap().to_path_buf()] {
            std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
    }
    std::fs::write(&published, "the user's server\n").unwrap();
    let isolated = base.join("isolated");
    std::fs::create_dir_all(isolated.join("projects")).unwrap();
    let program = base
        .join("bin")
        .join(format!("vvorkflow-server{}", std::env::consts::EXE_SUFFIX));
    std::fs::create_dir(program.parent().unwrap()).unwrap();
    support::programs::copy_program(&std::env::current_exe().unwrap(), &program);
    let mut command = std::process::Command::new(&program);
    command
        .args(["--exact", "isolated_engine_fixture"])
        .env("VVORKFLOW_TEST_ENDPOINT", &isolated);
    #[cfg(unix)]
    command.env("XDG_RUNTIME_DIR", &user).env("HOME", &user);
    #[cfg(windows)]
    command.env("LOCALAPPDATA", &user);
    let mut child =
        Child(support::start(&mut command).expect("the copy of the test binary starts"));

    // A new program can take long to start under a virus scan.
    let endpoint = Endpoint::in_folder(isolated.join("run"));
    let mut socket = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            if let Ok(stream) = endpoint.connect().await
                && let Ok((socket, _)) =
                    tokio_tungstenite::client_async("ws://localhost/", stream).await
            {
                return socket;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the isolated engine listens");
    assert_eq!(hello(&mut socket, PROTOCOL_VERSION).await["id"], 1);
    assert_eq!(
        std::fs::read_to_string(&published).unwrap(),
        "the user's server\n"
    );
    send(
        &mut socket,
        json!({"id": 2, "method": "shutdown", "params": {}}),
    )
    .await;
    assert_eq!(receive(&mut socket).await.unwrap()["id"], 2);
    assert!(child.0.wait().unwrap().success());
}

/// An engine of an earlier release, as the manager of the listener sees it:
/// it listens on `address` with the same projects root, and it holds the
/// request to stop listening until the test releases it.
fn legacy_engine(
    endpoint: &Endpoint,
    root: &std::path::Path,
    address: std::net::SocketAddr,
) -> (
    JoinHandle<()>,
    tokio::sync::mpsc::UnboundedReceiver<()>,
    tokio::sync::watch::Sender<bool>,
) {
    endpoint.prepare().unwrap();
    let lock = endpoint.lock().unwrap();
    let mut listener = endpoint.bind().unwrap();
    let (held, holding) = tokio::sync::mpsc::unbounded_channel();
    let (release, released) = tokio::sync::watch::channel(false);
    let root = root.to_string_lossy().into_owned();
    // An earlier release reports no saved choice, only its address.
    let state = json!({"Ok": {
        "address": address.to_string(), "addresses": [], "devices": [],
        "managed": true, "problem": null,
    }});
    let engine = tokio::spawn(async move {
        let _lock = lock;
        loop {
            let stream = listener.accept().await.unwrap();
            let (held, mut released) = (held.clone(), released.clone());
            let (root, state) = (root.clone(), state.clone());
            tokio::spawn(async move {
                let Ok(mut socket) = tokio_tungstenite::accept_async(stream).await else {
                    return;
                };
                while let Some(Ok(Message::Text(text))) = socket.next().await {
                    let message: Value = serde_json::from_str(&text).unwrap();
                    let answer = match &message["Settings"]["action"] {
                        Value::Null => {
                            let result = match message["method"].as_str() {
                                Some("hello") => {
                                    json!({"protocol": message["params"]["protocol"], "root": root})
                                }
                                _ => json!({}),
                            };
                            json!({"id": message["id"], "result": result})
                        }
                        action => {
                            if action == "bind" {
                                let _ = held.send(());
                                let _ = released.wait_for(|free| *free).await;
                            }
                            state.clone()
                        }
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
    (engine, holding, release)
}

/// The manager of the listener can wait for an engine of an earlier release,
/// as when it asks that engine to stop listening. A local client still
/// connects and gets its answer.
#[tokio::test(flavor = "multi_thread")]
async fn a_local_client_connects_while_the_listener_manager_waits() {
    let place = place();
    // The saved address is in use, so the manager asks the earlier engine.
    let busy = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = busy.local_addr().unwrap();
    let settings = place.root.with_file_name("app").join("settings.json");
    std::fs::create_dir(settings.parent().unwrap()).unwrap();
    std::fs::write(
        settings.with_file_name("listener.json"),
        json!({"enabled": true, "address": address}).to_string(),
    )
    .unwrap();
    let (legacy, mut held, release) =
        legacy_engine(&place.endpoint.of_version("0.0.1"), &place.root, address);
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = place.endpoint.clone();
    let server = tokio::spawn(async move {
        vvorkflow_server::serve_configured(&endpoint, engine, limits(), None, None, Some(settings))
            .await
    });
    drop(connect(&place.endpoint).await);
    let endpoint = place.endpoint.clone();
    let turn_off = tokio::spawn(async move {
        let off = vvorkflow_server::access::Action::Bind { address: None };
        vvorkflow_server::access::settings(&endpoint, off).await
    });
    held.recv().await.unwrap();

    // The time limit only stops a test that would wait forever.
    let welcome = tokio::time::timeout(Duration::from_secs(10), async {
        let mut client = connect(&place.endpoint).await;
        hello(&mut client, PROTOCOL_VERSION).await
    })
    .await;
    release.send(true).unwrap();
    let welcome = welcome.expect("a local client waited for the manager of the listener");
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
    turn_off.await.unwrap().unwrap();
    drop(busy);
    legacy.abort();
    server.abort();
}

/// Protocol 15: a read of the launch policy arms one notice of its next
/// change, the policy is in a private file beside the settings, and a watch
/// of the IDE events gets each new terminal.
#[tokio::test]
async fn the_launch_policy_notices_its_change_and_a_watch_gets_each_new_terminal() {
    let place = place();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let shared = engine.clone();
    let endpoint = place.endpoint.clone();
    let config = place._base.path().join("config");
    let settings = config.join("settings.json");
    let server = tokio::spawn(async move {
        vvorkflow_server::serve_configured(&endpoint, shared, limits(), None, None, Some(settings))
            .await
    });
    let ask = async |socket: &mut Socket, id: u64, method: &str, params: Value| {
        send(
            socket,
            json!({"id": id, "method": method, "params": params}),
        )
        .await;
        receive(socket).await.unwrap()
    };
    let mut owner = connect(&place.endpoint).await;
    hello(&mut owner, PROTOCOL_VERSION).await;
    let mut watcher = connect(&place.endpoint).await;
    hello(&mut watcher, PROTOCOL_VERSION).await;
    let policy = ask(&mut watcher, 2, "agent.launchPolicy", json!({})).await;
    assert_eq!(policy["result"]["enabled"], false);
    assert_eq!(policy["result"]["maxConcurrent"], 2);
    let watch = ask(&mut watcher, 3, "ide.watch", json!({"workspace": "w"})).await;
    assert_eq!(watch["result"], json!({}));

    let bad = ask(
        &mut owner,
        2,
        "agent.setLaunchPolicy",
        json!({"maxConcurrent": 9}),
    )
    .await;
    // The engine keeps the policy before, and names the field of the
    // problem.
    assert_eq!(bad["result"]["policy"]["enabled"], false);
    assert_eq!(bad["result"]["problems"][0]["field"], "maxConcurrent");
    let set = ask(
        &mut owner,
        3,
        "agent.setLaunchPolicy",
        json!({"enabled": true, "maxConcurrent": 3}),
    )
    .await;
    assert_eq!(set["result"]["policy"]["maxConcurrent"], 3);
    assert_eq!(set["result"]["problems"], json!([]));
    assert!(config.join("agent-launch.json").is_file());
    let notice = receive(&mut watcher).await.unwrap();
    assert_eq!(
        notice,
        json!({"event": "agent.launchPolicyChanged", "params": {}})
    );

    // A session of another workspace, and then one of the watched one.
    let in_workspace = |workspace: &str| json!({"columns": 80, "rows": 24, "workspace": workspace});
    let other = ask(&mut owner, 5, "session.create", in_workspace("x")).await;
    let session = ask(&mut owner, 6, "session.create", in_workspace("w")).await;
    let session = session["result"]["id"].as_str().unwrap().to_owned();
    let created = receive(&mut watcher).await.unwrap();
    assert_eq!(created["event"], "session.created");
    assert_eq!(created["params"]["id"], session.as_str());
    assert!(created["params"].get("launched").is_none());
    // A watch of no workspace ends the watch: the next session gives no
    // event, so the next message is the next answer.
    let none = ask(&mut watcher, 5, "ide.watch", json!({"workspace": null})).await;
    assert_eq!(none["result"], json!({}));
    let later = ask(&mut owner, 7, "session.create", in_workspace("w")).await;
    // One notice for each read: the next change waits for a read.
    let again = ask(&mut owner, 4, "agent.setLaunchPolicy", json!({})).await;
    assert_eq!(again["result"]["policy"]["enabled"], false);
    let catalog = ask(&mut watcher, 4, "agent.catalog", json!({})).await;
    assert_eq!(catalog["id"], 4);
    assert_eq!(catalog["result"].as_array().unwrap().len(), 3);
    for id in [&other["result"]["id"], &later["result"]["id"]] {
        engine.sessions().get(id.as_str().unwrap()).unwrap().kill();
    }
    engine.sessions().get(&session).unwrap().kill();
    let stop = json!({"id": 9, "method": "shutdown", "params": {"force": true}});
    send(&mut owner, stop).await;
    server.await.unwrap().unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn usage_refresh_notifies_another_connection_without_a_second_provider_read() {
    use tokio::time::timeout;
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let base = dir.path().canonicalize().unwrap();
    std::fs::create_dir(base.join("projects")).unwrap();
    let agy = base.join("agy");
    let script = r#"#!/bin/sh
[ "$*" = "usage --json" ] || exit 1
echo read >> "$HOME/calls"
echo '{"command":{"data":{"groups":[{"name":"test","buckets":[{"window":"5h","remaining_fraction":0.5}]}]}}}'
"#;
    support::programs::write_program(&agy, script);
    let _child = Child(
        std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "isolated_engine_fixture"])
            .env_clear()
            .env("HOME", &base)
            .env("PATH", &base)
            .env("VVORKFLOW_TEST_ENDPOINT", &base)
            .spawn()
            .unwrap(),
    );
    let endpoint = Endpoint::in_folder(base.join("run"));
    let mut a = connect(&endpoint).await;
    let mut b = connect(&endpoint).await;
    for client in [&mut a, &mut b] {
        hello(client, PROTOCOL_VERSION).await;
    }
    let read = json!({"id":2,"method":"agent.usage","params":{"agent":"agy"}});
    for client in [&mut a, &mut b] {
        send(client, read.clone()).await;
        let reply = receive(client).await.unwrap();
        assert_eq!(
            reply["result"]["windows"][0]["remainingBps"], 5000,
            "{reply}"
        );
    }
    send(
        &mut a,
        json!({"id":3,"method":"agent.usage","params":{"agent":"agy","refresh":true}}),
    )
    .await;
    assert_eq!(receive(&mut a).await.unwrap()["id"], 3);
    assert_eq!(
        timeout(Duration::from_secs(3), receive(&mut b))
            .await
            .unwrap()
            .unwrap(),
        json!({"event":"agent.usageChanged","params":{"agent":"agy"}})
    );
    send(&mut b, read.clone()).await;
    assert_eq!(receive(&mut b).await.unwrap()["id"], 2);
    assert!(
        timeout(Duration::from_millis(100), receive(&mut a))
            .await
            .is_err()
    );
    drop(a);
    drop(b);
    let mut reopened = connect(&endpoint).await;
    hello(&mut reopened, PROTOCOL_VERSION).await;
    send(&mut reopened, read).await;
    assert_eq!(
        receive(&mut reopened).await.unwrap()["result"]["windows"][0]["remainingBps"],
        5000
    );
    assert_eq!(
        std::fs::read_to_string(base.join("calls")).unwrap(),
        "read\nread\n"
    );
}

/// The owner hides a shared workspace on the local access endpoint: the
/// answer comes after the remote connection ended, and a new remote
/// connection cannot reach it; a show shares it again.
#[tokio::test]
async fn a_hide_of_the_owner_ends_the_remote_connections_before_its_answer() {
    use vvorkflow_server::HiddenStore;
    use vvorkflow_server::access::{ShareStatus, SharingAction};
    let place = place();
    let outside = place.root.parent().unwrap().join("outside");
    std::fs::create_dir(&outside).unwrap();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    engine.set_hidden_workspaces(Arc::new(HiddenStore::new(&place.root)));
    let workspace = engine
        .open_workspace(vvorkflow_protocol::OpenWorkspace {
            approve: Some(true),
            watch: None,
            path: outside.to_string_lossy().into_owned(),
            picked_folder_version: None,
        })
        .unwrap();
    let endpoint = place.endpoint.clone();
    let (remote, port) = remote_listener().await;
    let server = {
        let engine = Arc::clone(&engine);
        tokio::spawn(async move { serve(&endpoint, engine, limits(), Some(remote)).await })
    };
    let header = format!("Bearer {TOKEN}");
    let hello = json!({"protocol": PROTOCOL_VERSION});
    let open = json!({"path": outside.to_string_lossy()});
    let mut first = connect_remote(port, Some(&header)).await.unwrap();
    request(&mut first, 1, "hello", hello.clone()).await;
    assert!(request(&mut first, 2, "folder.open", open.clone()).await["result"].is_object());

    let state = vvorkflow_server::access::sharing(
        &place.endpoint,
        SharingAction::HideWorkspace {
            key: workspace.key.clone(),
        },
    )
    .await
    .unwrap();
    assert_eq!(state.problem, None);
    let entry = state
        .workspaces
        .iter()
        .find(|entry| entry.key == workspace.key)
        .unwrap();
    assert_eq!(entry.status, ShareStatus::Hidden);
    // The connection already ended when the answer came.
    let ended = loop {
        match first.next().await {
            Some(Ok(
                Message::Text(_) | Message::Binary(_) | Message::Ping(_) | Message::Pong(_),
            )) => {}
            other => break other,
        }
    };
    assert!(!matches!(ended, Some(Ok(Message::Text(_)))), "{ended:?}");
    let mut second = connect_remote(port, Some(&header)).await.unwrap();
    request(&mut second, 1, "hello", hello.clone()).await;
    let refused = request(&mut second, 2, "folder.open", open.clone()).await;
    assert_eq!(refused["error"]["code"], "permissionDenied", "{refused}");

    let state = vvorkflow_server::access::sharing(
        &place.endpoint,
        SharingAction::ShowWorkspace {
            key: workspace.key.clone(),
        },
    )
    .await
    .unwrap();
    let entry = state
        .workspaces
        .iter()
        .find(|entry| entry.key == workspace.key)
        .unwrap();
    assert_eq!(entry.status, ShareStatus::Shared);
    assert!(request(&mut second, 3, "folder.open", open).await["result"].is_object());

    request(&mut second, 4, "shutdown", json!({})).await;
    server.await.unwrap().unwrap();
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_service_stays_up_without_remote_access_until_shutdown() {
    let place = place();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = place.endpoint.clone();
    let settings = place._base.path().join("settings.json");
    std::fs::write(&settings, r#"{"stopEngineWhenIdle":true}"#).unwrap();
    let mut server = tokio::spawn(async move {
        let limits = Limits {
            idle: Duration::from_millis(10),
            ..limits()
        };
        vvorkflow_server::serve_service(&endpoint, engine, limits, settings).await
    });
    let mut first = connect(&place.endpoint).await;
    hello(&mut first, PROTOCOL_VERSION).await;
    drop(first);
    assert!(
        tokio::time::timeout(Duration::from_millis(150), &mut server)
            .await
            .is_err()
    );
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    send(&mut socket, json!({"id":2,"method":"shutdown","params":{}})).await;
    tokio::time::timeout(Duration::from_secs(5), server)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
}

/// A copy reads an entry or the loose file of a token in parts, with its
/// name, its execute bit and the generation of the connection, and never its
/// path: a loose file only on its connection and while the file is the same,
/// an entry in the reach of the client.
#[tokio::test]
async fn a_copy_reads_an_entry_or_a_loose_file_in_parts() {
    let place = place();
    let notes = place.root.parent().unwrap().join("loose-notes.md");
    std::fs::write(&notes, "one").unwrap();
    let inside = place.root.join("app");
    std::fs::create_dir(&inside).unwrap();
    std::fs::write(inside.join("plan.md"), "plan").unwrap();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = place.endpoint.clone();
    let (remote, port) = remote_listener().await;
    let server = {
        let engine = Arc::clone(&engine);
        tokio::spawn(async move { serve(&endpoint, engine, limits(), Some(remote)).await })
    };
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let located = local(&mut socket, 2, "entry.locate", links(&notes)).await;
    let token = located["result"]["located"][0]["token"].clone();
    let loose = json!({"kind": "loose", "token": token});
    let part = |source: &Value, offset: u64, length: u32, revision: Option<&str>| json!({"source": source, "offset": offset, "length": length, "revision": revision});
    let probe = local(
        &mut socket,
        3,
        "file.readCopyRange",
        part(&loose, 0, 0, None),
    )
    .await;
    let result = &probe["result"];
    assert_eq!(result["size"], 3, "{probe}");
    assert_eq!(result["data"], "", "{probe}");
    assert_eq!(result["name"], "loose-notes.md", "{probe}");
    // Windows has no execute bit.
    assert_eq!(
        result.get("executable"),
        cfg!(unix).then_some(&json!(false)),
        "{probe}"
    );
    let folder = place.root.parent().unwrap().file_name().unwrap();
    assert!(
        !probe.to_string().contains(&*folder.to_string_lossy()),
        "no path: {probe}"
    );
    let generation = result["generation"].as_str().unwrap().to_owned();
    let revision = result["revision"].as_str().unwrap().to_owned();
    let whole = local(
        &mut socket,
        4,
        "file.readCopyRange",
        part(&loose, 0, 1 << 20, Some(&revision)),
    )
    .await;
    assert_eq!(whole["result"]["data"], "b25l", "{whole}");
    assert_eq!(
        whole["result"]["generation"],
        generation.as_str(),
        "{whole}"
    );
    let other = local(
        &mut socket,
        5,
        "file.readCopyRange",
        part(&loose, 0, 1, Some("other")),
    )
    .await;
    assert_eq!(other["error"]["code"], "conflict", "{other}");
    let wide = local(
        &mut socket,
        6,
        "file.readCopyRange",
        part(&loose, 0, (1 << 20) + 1, None),
    )
    .await;
    assert_eq!(wide["error"]["code"], "invalidArgument", "{wide}");

    // A remote client reads an entry of a worktree in its reach, with
    // another generation, and the token of another connection reads nothing.
    let header = format!("Bearer {TOKEN}");
    let mut stranger = connect_remote(port, Some(&header)).await.unwrap();
    request(
        &mut stranger,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;
    let foreign = request(
        &mut stranger,
        2,
        "file.readCopyRange",
        part(&loose, 0, 1, None),
    )
    .await;
    assert_eq!(foreign["error"]["code"], "notFound", "{foreign}");
    let opened = request(
        &mut stranger,
        3,
        "folder.open",
        json!({"path": inside.to_string_lossy()}),
    )
    .await;
    let worktree = opened["result"]["worktrees"][0]["path"].clone();
    let entry = json!({"kind": "entry", "worktree": worktree, "path": "plan.md"});
    let read = request(
        &mut stranger,
        4,
        "file.readCopyRange",
        part(&entry, 0, 1 << 20, None),
    )
    .await;
    assert_eq!(read["result"]["data"], "cGxhbg==", "{opened} {read}");
    assert_eq!(read["result"]["name"], "plan.md", "{read}");
    assert_ne!(read["result"]["generation"], generation.as_str(), "{read}");
    let outside = json!({"kind": "entry", "worktree": notes.parent().unwrap().to_string_lossy(), "path": "loose-notes.md"});
    let refused = request(
        &mut stranger,
        5,
        "file.readCopyRange",
        part(&outside, 0, 1, None),
    )
    .await;
    assert_eq!(refused["error"]["code"], "permissionDenied", "{refused}");

    std::fs::write(&notes, "two, longer").unwrap();
    let changed = local(
        &mut socket,
        7,
        "file.readCopyRange",
        part(&loose, 0, 1, None),
    )
    .await;
    assert_eq!(changed["error"]["code"], "notFound", "{changed}");
    send(
        &mut socket,
        json!({"id": 8, "method": "shutdown", "params": {}}),
    )
    .await;
    receive(&mut socket).await;
    server.await.unwrap().unwrap();
}

/// A loose file that `entry.locate` gave a local client opens through its
/// token while the file stays the same; a remote client never gets a path.
#[tokio::test]
async fn only_a_local_client_gets_the_path_of_a_loose_file() {
    let place = place();
    let notes = place.root.parent().unwrap().join("notes.md");
    std::fs::write(&notes, "one").unwrap();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = place.endpoint.clone();
    let (remote, port) = remote_listener().await;
    let server = {
        let engine = Arc::clone(&engine);
        tokio::spawn(async move { serve(&endpoint, engine, limits(), Some(remote)).await })
    };
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    send(
        &mut socket,
        json!({"id": 2, "method": "entry.locate", "params": links(&notes)}),
    )
    .await;
    let located = receive(&mut socket).await.unwrap();
    assert_eq!(
        located["result"]["located"][0]["kind"], "loose",
        "{located}"
    );
    let token = located["result"]["located"][0]["token"].clone();
    let resolve =
        |id: u64| json!({"id": id, "method": "entry.resolveLoose", "params": {"token": token}});
    send(&mut socket, resolve(3)).await;
    let entry = receive(&mut socket).await.unwrap();
    assert_eq!(entry["result"]["kind"], "file", "{entry}");
    let answered = std::path::Path::new(entry["result"]["path"].as_str().unwrap());
    assert_eq!(
        answered.canonicalize().unwrap(),
        notes.canonicalize().unwrap()
    );
    std::fs::write(&notes, "two, longer").unwrap();
    send(&mut socket, resolve(4)).await;
    let changed = receive(&mut socket).await.unwrap();
    assert_eq!(changed["error"]["code"], "notFound", "{changed}");

    let header = format!("Bearer {TOKEN}");
    let mut other = connect_remote(port, Some(&header)).await.unwrap();
    request(
        &mut other,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;
    let refused = request(&mut other, 2, "entry.resolveLoose", json!({"token": token})).await;
    assert_eq!(refused["error"]["code"], "permissionDenied", "{refused}");
    send(
        &mut socket,
        json!({"id": 5, "method": "shutdown", "params": {}}),
    )
    .await;
    receive(&mut socket).await;
    server.await.unwrap().unwrap();
}

/// A tab of the local app makes a new file outside the worktrees, never
/// over a file that is there, and keeps it with its token; a remote client
/// cannot make one.
#[tokio::test(flavor = "multi_thread")]
async fn a_local_tab_creates_a_new_file_outside_the_worktrees() {
    let place = place();
    let notes = place.root.parent().unwrap().join("untitled-notes.txt");
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = place.endpoint.clone();
    let (remote, port) = remote_listener().await;
    let server = {
        let engine = Arc::clone(&engine);
        tokio::spawn(async move { serve(&endpoint, engine, limits(), Some(remote)).await })
    };
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let create = json!({"path": notes.to_string_lossy(), "text": "one\n", "worktrees": []});
    let made = local(&mut socket, 2, "file.createLoose", create.clone()).await;
    assert_eq!(made["result"]["name"], "untitled-notes.txt", "{made}");
    let token = made["result"]["token"].clone();
    assert!(token.is_string(), "{made}");
    assert_eq!(std::fs::read_to_string(&notes).unwrap(), "one\n");
    let read = local(&mut socket, 3, "file.readLoose", json!({"token": token})).await;
    assert_eq!(read["result"]["text"], "one\n", "{read}");
    assert_eq!(read["result"]["version"], made["result"]["version"]);
    let again = local(&mut socket, 4, "file.createLoose", create).await;
    assert_eq!(again["error"]["code"], "conflict", "{again}");

    let header = format!("Bearer {TOKEN}");
    let mut other = connect_remote(port, Some(&header)).await.unwrap();
    request(
        &mut other,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;
    let elsewhere = place.root.parent().unwrap().join("remote-notes.txt");
    let params = json!({"path": elsewhere.to_string_lossy(), "text": "", "worktrees": []});
    let refused = request(&mut other, 2, "file.createLoose", params).await;
    assert_eq!(refused["error"]["code"], "permissionDenied", "{refused}");
    assert!(!elsewhere.exists());

    send(
        &mut socket,
        json!({"id": 5, "method": "shutdown", "params": {}}),
    )
    .await;
    receive(&mut socket).await;
    server.await.unwrap().unwrap();
}

/// A tab of the local app opens a loose file by its token, reads and writes
/// its text only after the open, and ends the token with its close; another
/// connection and a remote client reach nothing through the token.
#[tokio::test]
async fn a_local_tab_reads_and_writes_a_loose_file_through_its_token() {
    let place = place();
    let notes = place.root.parent().unwrap().join("tab-notes.md");
    std::fs::write(&notes, "one\n").unwrap();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = place.endpoint.clone();
    let (remote, port) = remote_listener().await;
    let server = {
        let engine = Arc::clone(&engine);
        tokio::spawn(async move { serve(&endpoint, engine, limits(), Some(remote)).await })
    };
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let located = local(&mut socket, 2, "entry.locate", links(&notes)).await;
    let token = located["result"]["located"][0]["token"].clone();
    assert!(token.is_string(), "{located}");
    let params = json!({"token": token});

    let early = local(&mut socket, 3, "file.readLoose", params.clone()).await;
    assert_eq!(early["error"]["code"], "notFound", "{early}");
    let opened = local(&mut socket, 4, "entry.openLoose", params.clone()).await;
    let real = notes.canonicalize().unwrap();
    assert_eq!(opened["result"]["path"], json!(real), "{opened}");
    let read = local(&mut socket, 5, "file.readLoose", params.clone()).await;
    assert_eq!(read["result"]["text"], "one\n", "{read}");
    let version = read["result"]["version"].clone();
    let write = json!({"token": token, "text": "two\n", "expected": version});
    let written = local(&mut socket, 6, "file.writeLoose", write.clone()).await;
    assert!(written["result"]["version"].is_string(), "{written}");
    assert_eq!(std::fs::read_to_string(&notes).unwrap(), "two\n");
    // The same write again, as after a lost answer, finds its text.
    let again = local(&mut socket, 7, "file.writeLoose", write).await;
    assert_eq!(again["result"]["version"], written["result"]["version"]);
    let stale = json!({"token": token, "text": "three\n", "expected": version});
    let stale = local(&mut socket, 8, "file.writeLoose", stale).await;
    assert_eq!(stale["error"]["code"], "conflict", "{stale}");

    // The token is of its connection only.
    let mut second = connect(&place.endpoint).await;
    hello(&mut second, PROTOCOL_VERSION).await;
    let elsewhere = local(&mut second, 2, "file.readLoose", params.clone()).await;
    assert_eq!(elsewhere["error"]["code"], "notFound", "{elsewhere}");

    let header = format!("Bearer {TOKEN}");
    let mut other = connect_remote(port, Some(&header)).await.unwrap();
    request(
        &mut other,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;
    let text = json!({"token": token, "text": "", "expected": ""});
    for (id, method, params, code) in [
        (2, "entry.openLoose", params.clone(), "notFound"),
        (3, "file.readLoose", params.clone(), "notFound"),
        (4, "file.writeLoose", text, "permissionDenied"),
    ] {
        let refused = request(&mut other, id, method, params).await;
        assert_eq!(refused["error"]["code"], code, "{method}: {refused}");
    }
    request(&mut other, 5, "entry.closeLoose", params.clone()).await;

    let closed = local(&mut socket, 8, "entry.closeLoose", params.clone()).await;
    assert_eq!(closed["result"], json!({}), "{closed}");
    let after = local(&mut socket, 9, "file.readLoose", params).await;
    assert_eq!(after["error"]["code"], "notFound", "{after}");
    send(
        &mut socket,
        json!({"id": 10, "method": "shutdown", "params": {}}),
    )
    .await;
    receive(&mut socket).await;
    server.await.unwrap().unwrap();
}

/// A client with the token can already run each command on the engine
/// computer, so its tab reads a file outside the shared projects, and
/// follows a change of its bytes; no remote client changes such a file or
/// gets it for another app.
#[tokio::test]
async fn a_remote_tab_only_reads_a_loose_file() {
    let place = place();
    let notes = place.root.parent().unwrap().join("remote-tab.md");
    std::fs::write(&notes, "one\n").unwrap();
    let (server, port) = start_remote(&place, limits()).await;
    let header = format!("Bearer {TOKEN}");
    let mut remote = connect_remote(port, Some(&header)).await.unwrap();
    request(
        &mut remote,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;
    let locate = links(&notes);
    let located = request(&mut remote, 2, "entry.locate", locate).await;
    let token = located["result"]["located"][0]["token"].clone();
    assert!(token.is_string(), "{located}");
    let params = json!({"token": token});

    let opened = request(&mut remote, 3, "entry.openLoose", params.clone()).await;
    let real = notes.canonicalize().unwrap();
    assert_eq!(opened["result"]["path"], json!(real), "{opened}");
    let read = request(&mut remote, 4, "file.readLoose", params.clone()).await;
    assert_eq!(read["result"]["text"], "one\n", "{read}");
    std::fs::write(&notes, "two, longer\n").unwrap();
    let read = request(&mut remote, 5, "file.readLoose", params.clone()).await;
    assert_eq!(read["result"]["text"], "two, longer\n", "{read}");
    let part = json!({"source": {"kind": "loose", "token": token}, "offset": 0, "length": 3});
    let part = request(&mut remote, 6, "file.readCopyRange", part).await;
    assert_eq!(part["result"]["data"], "dHdv", "{part}");

    let elsewhere = notes.with_file_name("made-by-a-remote.md");
    let version = read["result"]["version"].clone();
    for (id, method, params) in [
        (
            7,
            "file.writeLoose",
            json!({"token": token, "text": "", "expected": version}),
        ),
        (
            8,
            "file.createLoose",
            json!({"path": elsewhere.to_string_lossy(), "text": "", "worktrees": []}),
        ),
        (9, "entry.resolveLoose", params.clone()),
    ] {
        let refused = request(&mut remote, id, method, params).await;
        assert_eq!(
            refused["error"]["code"], "permissionDenied",
            "{method}: {refused}"
        );
    }
    assert_eq!(std::fs::read_to_string(&notes).unwrap(), "two, longer\n");
    assert!(!elsewhere.exists());

    request(&mut remote, 10, "entry.closeLoose", params.clone()).await;
    let after = request(&mut remote, 11, "file.readLoose", params).await;
    assert_eq!(after["error"]["code"], "notFound", "{after}");
    request(&mut remote, 12, "shutdown", json!({})).await;
    server.await.unwrap().unwrap();
}

/// A file system that does not answer the next checks of an open file.
#[derive(Default)]
struct Stuck {
    checks: std::sync::Mutex<Checks>,
    freed: std::sync::Condvar,
}

/// The checks that still come to a stop, and whether the stopped ones wait.
#[derive(Default)]
struct Checks {
    next: usize,
    wait: bool,
}

impl Stuck {
    /// Stops the next `next` checks until [`Stuck::free`].
    fn stop(&self, next: usize) {
        *self.checks.lock().unwrap() = Checks { next, wait: true };
    }

    fn free(&self) {
        *self.checks.lock().unwrap() = Checks::default();
        self.freed.notify_all();
    }
}

impl vvorkflow_engine::Volumes for Stuck {
    fn local(&self, _path: &vvorkflow_engine::RealPath) -> bool {
        true
    }

    fn local_handle(&self, _handle: vvorkflow_engine::Handle<'_>) -> bool {
        let mut checks = self.checks.lock().unwrap();
        if checks.next > 0 {
            checks.next -= 1;
            while checks.wait {
                checks = self.freed.wait(checks).unwrap();
            }
        }
        true
    }
}

/// The lookups of a hover that a file system does not answer end as late, and
/// hold up no other path, no other request of the connection and no change.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lookup_that_waits_holds_no_other_path_or_request() {
    let place = place();
    let app = place.root.join("app");
    std::fs::create_dir(&app).unwrap();
    let notes = place.root.parent().unwrap().join("slow.md");
    std::fs::write(&notes, "slow\n").unwrap();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let stuck = Arc::new(Stuck::default());
    engine.set_volumes(stuck.clone());
    let endpoint = place.endpoint.clone();
    let (remote, port) = remote_listener().await;
    let server =
        tokio::spawn(async move { serve(&endpoint, engine, limits(), Some(remote)).await });
    let mut own = connect(&place.endpoint).await;
    hello(&mut own, PROTOCOL_VERSION).await;
    let opened = local(&mut own, 2, "folder.open", json!({"path": app})).await;
    let worktree = opened["result"]["worktrees"][0]["path"].clone();
    let header = format!("Bearer {TOKEN}");
    let mut remote = connect_remote(port, Some(&header)).await.unwrap();
    request(
        &mut remote,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;

    // The first path of a request takes long.
    stuck.stop(1);
    let mut locate = links(&notes);
    locate["paths"] = json!([notes, notes, "gone.md", notes]);
    let located = request(&mut remote, 2, "entry.locate", locate).await;
    let kinds: Vec<_> = located["result"]["located"]
        .as_array()
        .unwrap()
        .iter()
        .map(|place| place["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["late", "loose", "none", "loose"]);
    stuck.free();

    stuck.stop(usize::MAX);
    let lookups = 10..14;
    for id in lookups.clone() {
        let locate = links(&notes);
        let message = json!({"id": id, "method": "entry.locate", "params": locate});
        remote
            .send(Message::text(message.to_string()))
            .await
            .unwrap();
    }
    // The next answer is of the request after the lookups.
    let next = request(&mut remote, 20, "project.list", json!({})).await;
    assert_eq!(next["id"], 20, "{next}");
    let write = json!({"worktree": worktree, "path": "new.md", "text": "new\n"});
    let written = local(&mut own, 3, "file.write", write).await;
    assert!(written["result"]["version"].is_string(), "{written}");
    let mut late = std::collections::BTreeSet::new();
    for _ in lookups.clone() {
        let answer = remote.next().await.unwrap().unwrap().into_text().unwrap();
        let answer: Value = serde_json::from_str(&answer).unwrap();
        assert_eq!(answer["result"]["located"], json!([{"kind": "late"}]));
        late.insert(answer["id"].as_u64().unwrap());
    }
    assert!(late.into_iter().eq(lookups));

    stuck.free();
    let locate = links(&notes);
    let located = request(&mut remote, 30, "entry.locate", locate).await;
    assert_eq!(
        located["result"]["located"][0]["kind"], "loose",
        "{located}"
    );
    request(&mut remote, 31, "shutdown", json!({})).await;
    server.await.unwrap().unwrap();
}

#[tokio::test]
async fn display_values_outlive_the_local_workbench_but_a_raw_client_cannot_use_them() {
    let place = place();
    let endpoint = place.endpoint.clone();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let file = place._base.path().join("settings.json");
    let server = tokio::spawn(async move {
        vvorkflow_server::serve_configured(&endpoint, engine, limits(), None, None, Some(file))
            .await
    });
    let mut raw = connect(&place.endpoint).await;
    hello(&mut raw, PROTOCOL_VERSION).await;
    let workbench = async || {
        let stream = place.endpoint.connect().await.unwrap();
        let (mut socket, _) =
            tokio_tungstenite::client_async("ws://localhost/workbench/v1", stream)
                .await
                .unwrap();
        hello(&mut socket, PROTOCOL_VERSION).await;
        socket
    };
    let mut first = workbench().await;
    let sources = json!({"sources": ["saved"]});
    let before = local(&mut first, 2, "display.snapshot", sources.clone()).await;
    assert_eq!(before["result"]["entries"], json!([]), "{before}");
    let write = json!({"at":before["result"]["version"],"engine":"saved","value":{"kind":"workspaces","data":[{"key":"docs","name":"Docs"}]}});
    let saved = local(&mut first, 3, "display.publish", write.clone()).await;
    assert_eq!(saved["result"]["revision"], 1, "{saved}");
    drop(first);
    let clear = json!({"at":saved["result"],"scope":{"kind":"peers"}});
    for (method, params) in [
        ("display.snapshot", sources.clone()),
        ("display.publish", write),
        ("display.invalidate", clear.clone()),
    ] {
        let answer = local(&mut raw, 4, method, params).await;
        assert_eq!(answer["error"]["code"], "permissionDenied", "{answer}");
    }
    let mut next = workbench().await;
    let shown = local(&mut next, 5, "display.snapshot", sources.clone()).await;
    assert_eq!(
        shown["result"]["entries"][0]["value"]["data"][0]["name"],
        "Docs"
    );
    let removed = local(&mut next, 6, "display.invalidate", clear).await;
    assert_eq!(removed["result"]["revision"], 2);
    let empty = local(&mut next, 7, "display.snapshot", sources).await;
    assert_eq!(empty["result"]["entries"], json!([]));
    local(&mut next, 8, "shutdown", json!({})).await;
    server.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_remote_token_never_gives_access_to_the_display_store() {
    let place = place();
    let (server, port) = start_remote(&place, limits()).await;
    let mut remote = connect_remote(port, Some(&format!("Bearer {TOKEN}")))
        .await
        .unwrap();
    let welcome = request(
        &mut remote,
        1,
        "hello",
        json!({"protocol":PROTOCOL_VERSION}),
    )
    .await;
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
    let at = json!({"epoch":"previous","revision":0});
    for (method, params) in [
        ("display.snapshot", json!({"sources":[]})),
        (
            "display.publish",
            json!({"at":at,"engine":null,"value":{"kind":"workspaces","data":[]}}),
        ),
        (
            "display.invalidate",
            json!({"at":at,"scope":{"kind":"peers"}}),
        ),
    ] {
        let answer = request(&mut remote, 2, method, params).await;
        assert_eq!(answer["error"]["code"], "permissionDenied", "{answer}");
        assert!(answer.get("result").is_none());
    }
    request(&mut remote, 3, "shutdown", json!({})).await;
    server.await.unwrap().unwrap();
}

#[tokio::test]
async fn resume_recovers_only_a_missing_recent_folder_with_work() {
    let place = place();
    let (server, port) = start_remote(&place, limits()).await;
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let path = place.root.join("moved");
    std::fs::create_dir(&path).unwrap();
    let original = local(&mut socket, 2, "workspace.open", json!({"path": path})).await;
    let key = &original["result"]["key"];
    assert!(key.is_string(), "{original}");
    let away = place.root.join("away");
    std::fs::rename(&path, &away).unwrap();
    let target = json!({"target":{"kind":"path","path":key,"approve":true}});
    let empty = local(&mut socket, 3, "workspace.resume", target.clone()).await;
    assert_eq!(empty["error"]["code"], "notFound", "{empty}");
    let state = json!({"groups":[{"tabs":[{"editor":{"draft":{"text":"mine"}}}]}]});
    let saved = local(
        &mut socket,
        4,
        "workspace.saveState",
        json!({"key":key,"state":state,"drafts":1}),
    )
    .await;
    assert_eq!(saved["result"], json!({}), "{saved}");
    // A local forward has full workspace access, but no local backup.
    let mut remote = connect_remote(port, Some(&format!("Bearer {TOKEN}")))
        .await
        .unwrap();
    let welcome = request(
        &mut remote,
        1,
        "hello",
        json!({"protocol": PROTOCOL_VERSION}),
    )
    .await;
    assert_eq!(welcome["result"]["protocol"], PROTOCOL_VERSION);
    let refused = request(&mut remote, 2, "workspace.resume", target.clone()).await;
    assert!(
        refused.get("error").is_some() && refused.get("result").is_none(),
        "{refused}"
    );
    for (id, request) in [(5, target.clone()), (6, json!({"target":{"kind":"last"}}))] {
        let answer = local(&mut socket, id, "workspace.resume", request).await;
        let opened = &answer["result"]["opened"];
        assert_eq!(opened["workspace"]["key"], *key, "{answer}");
        assert_eq!(opened["workspace"]["state"], state);
        assert_eq!(opened["workspace"]["projects"], json!([]));
        assert_eq!(opened["projects"]["entries"], json!([]));
        assert!(!path.exists());
    }
    let raw = local(
        &mut socket,
        7,
        "workspace.open",
        json!({"path": key,"approve":true}),
    )
    .await;
    assert_eq!(raw["error"]["code"], "notFound");
    let refused = local(&mut socket, 8, "workspace.forget", json!({"key":key})).await;
    assert_eq!(refused["error"]["code"], "failedPrecondition", "{refused}");
    let missing = json!({"target":{"kind":"path","path":place.root.join("unknown")}});
    let unknown = local(&mut socket, 9, "workspace.resume", missing).await;
    assert_eq!(unknown["error"]["code"], "notFound");
    std::fs::rename(&away, &path).unwrap();
    let restored = local(&mut socket, 10, "workspace.resume", target).await;
    let opened = &restored["result"]["opened"]["workspace"];
    assert_eq!(opened["projects"], json!([key]), "{restored}");
    assert_eq!(opened["state"], state);
    server.abort();
}

#[tokio::test]
async fn resume_keeps_the_terminal_of_a_missing_workspace_until_the_owner_stops_it() {
    let place = place();
    let server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let path = place.root.join("gone");
    std::fs::create_dir(&path).unwrap();
    let opened = local(&mut socket, 2, "workspace.open", json!({"path":path})).await;
    let key = &opened["result"]["key"];
    assert!(key.is_string(), "{opened}");
    // The shell starts at the projects root, so the owner can move the
    // workspace folder also on systems that lock the working directory.
    let created = local(
        &mut socket,
        3,
        "session.create",
        json!({
            "columns":80, "rows":24, "workspace":key
        }),
    )
    .await;
    let id = &created["result"]["id"];
    assert!(id.is_string(), "{created}");
    std::fs::remove_dir(&path).unwrap();
    let target = json!({"target":{"kind":"path","path":key}});
    let answer = local(&mut socket, 4, "workspace.resume", target.clone()).await;
    let result = &answer["result"];
    assert_eq!(
        result["opened"]["workspace"]["projects"],
        json!([]),
        "{answer}"
    );
    assert_eq!(result["sessions"]["value"][0]["id"], *id);
    let refused = local(&mut socket, 5, "workspace.forget", json!({"key":key})).await;
    assert_eq!(refused["error"]["code"], "failedPrecondition", "{refused}");
    let killed = local(&mut socket, 6, "session.kill", json!({"session":id})).await;
    assert_eq!(killed["result"], json!({}), "{killed}");
    status_with(&place.endpoint, 0).await;
    let mut owner = connect(&place.endpoint).await;
    hello(&mut owner, PROTOCOL_VERSION).await;
    let empty = local(&mut owner, 2, "workspace.resume", target).await;
    assert_eq!(empty["error"]["code"], "notFound", "{empty}");
    let forgot = local(&mut owner, 3, "workspace.forget", json!({"key":key})).await;
    assert_eq!(forgot["result"], json!({}), "{forgot}");
    assert!(!path.exists());
    server.abort();
}

#[tokio::test]
async fn resume_opens_once_and_preserves_the_state_and_project_order() {
    let place = place();
    let server = start(&place, limits());
    let mut socket = connect(&place.endpoint).await;
    hello(&mut socket, PROTOCOL_VERSION).await;
    let last = json!({"target":{"kind":"last"}});
    let none = local(&mut socket, 2, "workspace.resume", last.clone()).await;
    assert_eq!(
        none["result"],
        json!({"opened":null, "sessions":{"value":[]}})
    );

    let path = place.root.join("test.vvorkflow-workspace");
    std::fs::create_dir(place.root.join("app")).unwrap();
    std::fs::write(&path, r#"{"projects":[{"path":"missing"},{"path":"app"}]}"#).unwrap();
    let request = json!({"target":{"kind":"path","path":path,"approve":true}});
    let cold = local(&mut socket, 3, "workspace.resume", request).await;
    let opened = &cold["result"]["opened"];
    assert_eq!(opened["workspace"]["key"], json!(path), "{cold}");
    let entries = &opened["projects"]["entries"];
    assert_eq!(entries[0]["error"]["code"], "notFound");
    assert_eq!(entries[1]["value"]["name"], "app");
    let state = json!({"opaque":["draft", 7]});
    let saved = local(
        &mut socket,
        4,
        "workspace.saveState",
        json!({"key":path,"state":state}),
    )
    .await;
    assert_eq!(saved["result"], json!({}));
    let warm = local(&mut socket, 5, "workspace.resume", last).await;
    let workspace = &warm["result"]["opened"]["workspace"];
    assert_eq!(workspace["state"], state);
    assert_eq!(workspace["version"], opened["workspace"]["version"]);
    assert_eq!(
        local(&mut socket, 6, "workspace.recent", json!({})).await["result"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    server.abort();
}
