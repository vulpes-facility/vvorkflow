//! The client of the app core with the real `vvorkflow-server` binary: it
//! starts the engine, uses it again, starts it again after it stops, reports
//! the message of an engine that cannot start, and stops no engine of another
//! protocol version. Also the client with an engine in the test process: its
//! turn to start an engine, its places, and its end, and with an engine that
//! does not send answers.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;
use vvorkflow_engine::Engine;
use vvorkflow_engine::terminal::Terminal;
use vvorkflow_protocol::{
    EngineError, ErrorCode, Hello, ListProjects, MAX_OPEN_REQUESTS, OpenFolder, PROTOCOL_VERSION,
    ReadFile, Request, Shutdown, WriteFile,
};
use vvorkflow_server::{Endpoint, EngineClient, Limits, RemoteListener, Token, serve};

#[path = "support/terminal_images.rs"]
mod terminal_images;
#[cfg(unix)]
#[path = "support/transfer_bench.rs"]
mod transfer_bench;

/// A projects root, and the folder of the user's endpoint, in temporary
/// folders that the test keeps until it ends.
struct Place {
    _base: tempfile::TempDir,
    runtime: PathBuf,
    root: PathBuf,
}

fn place() -> Place {
    // A long macOS TMPDIR makes the child fall back to the user's socket
    // directory. Keep the full versioned socket path short and test-local.
    #[cfg(unix)]
    let base = tempfile::tempdir_in("/tmp").unwrap();
    #[cfg(windows)]
    let base = tempfile::tempdir().unwrap();
    let path = base.path().to_path_buf();
    let runtime = path.join("run");
    let root = path.join("projects");
    std::fs::create_dir(&runtime).unwrap();
    std::fs::create_dir(&root).unwrap();
    Place {
        _base: base,
        runtime,
        root,
    }
}

/// The endpoint that the engine process finds from its environment.
fn endpoint(place: &Place) -> Endpoint {
    Endpoint::in_folder(place.runtime.join("vvorkflow"))
}

/// A client that starts the binary of this crate with `root` as the projects
/// root, on the endpoint of `place`.
fn client(place: &Place, root: &Path) -> EngineClient {
    let runtime = place.runtime.clone();
    let root = root.to_path_buf();
    EngineClient::new(endpoint(place), move || {
        let mut command = Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"));
        command
            .env("VVORKFLOW_ROOT", &root)
            .env("XDG_RUNTIME_DIR", &runtime)
            .env("LOCALAPPDATA", &runtime);
        command
    })
}

/// A client that cannot start an engine: it uses only the engine that
/// listens.
fn client_only(place: &Place) -> EngineClient {
    EngineClient::new(endpoint(place), || {
        Command::new(Path::new("missing").join("vvorkflow-server"))
    })
}

/// An engine in the test process, with a short idle time, so that a test
/// that fails does not leave it for long.
fn engine(place: &Place, limits: Limits) -> JoinHandle<Result<(), String>> {
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = endpoint(place);
    let limits = Limits {
        idle: Duration::from_secs(60),
        ..limits
    };
    tokio::spawn(async move { serve(&endpoint, engine, limits, None).await })
}

/// Starts an engine in the test process as an app does after it stopped
/// another one, and waits until it listens. The lock of the stopped engine
/// can stay for a moment: a process that another test starts at that moment
/// gets a copy of each file of this process until it runs its program. Then
/// the new engine stops at once, and starts again, as the client does.
async fn engine_when_free(place: &Place) -> JoinHandle<Result<(), String>> {
    for _ in 0..20 {
        let engine = engine(place, Limits::default());
        loop {
            if endpoint(place).connect().await.is_ok() {
                return engine;
            }
            if engine.is_finished() {
                let stopped = engine.await.unwrap().unwrap_err();
                assert!(
                    stopped.starts_with("Another engine already listens"),
                    "{stopped}"
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the lock of the stopped engine stays");
}

/// An engine of another protocol version on the endpoint of this version:
/// it refuses each `hello`, tells each refusal, and stops on `shutdown`.
fn older_engine(place: &Place) -> (JoinHandle<()>, mpsc::UnboundedReceiver<()>) {
    let older = endpoint(place);
    older.prepare().unwrap();
    let lock = older.lock().unwrap();
    let mut listener = older.bind().unwrap();
    let (refused, refusals) = mpsc::unbounded_channel();
    let engine = tokio::spawn(async move {
        loop {
            let stream = listener.accept().await.unwrap();
            // A probe of the client that closes at once has no handshake.
            let Ok(mut socket) = tokio_tungstenite::accept_async(stream).await else {
                continue;
            };
            let Some(Ok(Message::Text(text))) = socket.next().await else {
                continue;
            };
            let message: Value = serde_json::from_str(&text).unwrap();
            let id = message["id"].clone();
            if message["method"] == "shutdown" {
                let done = json!({"id": id, "result": {}});
                socket.send(Message::text(done.to_string())).await.unwrap();
                drop(socket);
                drop(listener);
                drop(lock);
                return;
            }
            let answer = json!({"id": id, "error": {"code": "failedPrecondition", "message": "Another protocol."}});
            socket
                .send(Message::text(answer.to_string()))
                .await
                .unwrap();
            let _ = socket.close(None).await;
            let _ = refused.send(());
        }
    });
    (engine, refusals)
}

/// An engine that welcomes the client, and then sends a text that is not an
/// answer to its request. It keeps its side of the connection open, and tells
/// when the client left the connection.
fn engine_without_answers(place: &Place) -> (JoinHandle<()>, mpsc::UnboundedReceiver<()>) {
    let endpoint = endpoint(place);
    endpoint.prepare().unwrap();
    let lock = endpoint.lock().unwrap();
    let mut listener = endpoint.bind().unwrap();
    let (left, leaves) = mpsc::unbounded_channel();
    let engine = tokio::spawn(async move {
        let _lock = lock;
        loop {
            let stream = listener.accept().await.unwrap();
            let left = left.clone();
            tokio::spawn(async move {
                // A probe of the client that closes at once has no handshake.
                let Ok(mut socket) = tokio_tungstenite::accept_async(stream).await else {
                    return;
                };
                let Some(Ok(Message::Text(_))) = socket.next().await else {
                    return;
                };
                let welcome =
                    json!({"id": 0, "result": {"protocol": PROTOCOL_VERSION, "root": "/"}});
                socket
                    .send(Message::text(welcome.to_string()))
                    .await
                    .unwrap();
                let Some(Ok(Message::Text(_))) = socket.next().await else {
                    return;
                };
                socket.send(Message::text("no answer")).await.unwrap();
                // The engine does not close: only the client ends this.
                while let Some(Ok(message)) = socket.next().await {
                    if matches!(message, Message::Close(_)) {
                        break;
                    }
                }
                let _ = left.send(());
            });
        }
    });
    (engine, leaves)
}

/// The answer to `hello`, as soon as the engine listens and has a place for
/// the client, within five seconds.
async fn hello_when_free(client: &EngineClient) -> Value {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(welcome) = client.request(hello()).await {
                return welcome;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap()
}

fn hello() -> Request {
    Request::Hello(Hello {
        protocol: PROTOCOL_VERSION,
    })
}

async fn shutdown(client: &EngineClient) {
    let done = client.request(Request::Shutdown(Shutdown::default())).await;
    assert_eq!(done, Ok(json!({})));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_client_starts_the_engine_and_uses_it_again() {
    let place = place();
    let client = client(&place, &place.root);

    let welcome = client.request(hello()).await.unwrap();
    assert_eq!(welcome["protocol"], PROTOCOL_VERSION);
    assert_eq!(
        welcome["root"],
        place
            .root
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .as_ref()
    );

    // Requests at the same time get their own answers on one connection.
    std::fs::create_dir(place.root.join("app")).unwrap();
    let answers = futures_util::future::join_all(
        (0..20).map(|_| client.request(Request::ListProjects(ListProjects {}))),
    )
    .await;
    for answer in answers {
        assert_eq!(answer.unwrap()[0]["name"], "app");
    }
    shutdown(&client).await;
}

/// A text of 4 MiB whose JSON has 24 MiB goes to the engine and comes back:
/// each reader of a connection takes a message of 32 MiB.
#[tokio::test(flavor = "multi_thread")]
async fn a_text_of_4_mib_goes_both_ways() {
    let place = place();
    let folder = place.root.join("app");
    std::fs::create_dir(&folder).unwrap();
    let worktree = folder
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let client = client(&place, &place.root);
    client.request(hello()).await.unwrap();
    client
        .request(Request::OpenFolder(OpenFolder {
            path: worktree.clone(),
        }))
        .await
        .unwrap();

    // Each control character is six characters in JSON: `\u0001`.
    let text = "\u{1}".repeat(vvorkflow_engine::TEXT_LIMIT);
    let written = client
        .request(Request::WriteFile(WriteFile {
            worktree: worktree.clone(),
            path: "control.txt".to_owned(),
            text: text.clone(),
            expected: None,
        }))
        .await
        .unwrap();
    let read = client
        .request(Request::ReadFile(ReadFile {
            worktree,
            path: "control.txt".to_owned(),
        }))
        .await
        .unwrap();
    assert_eq!(read["version"], written["version"]);
    assert_eq!(read["text"].as_str().unwrap().len(), text.len());
    shutdown(&client).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_client_starts_the_engine_again_after_it_stops() {
    let place = place();
    let client = client(&place, &place.root);

    client.request(hello()).await.unwrap();
    shutdown(&client).await;
    let welcome = client.request(hello()).await.unwrap();
    assert_eq!(welcome["protocol"], PROTOCOL_VERSION);
    shutdown(&client).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_message_of_an_engine_that_cannot_start_comes_back() {
    let place = place();
    let client = client(&place, Path::new("relative"));

    let refused = client.request(hello()).await.unwrap_err();
    assert_eq!(
        refused,
        EngineError::connection_refused("VVORKFLOW_ROOT is not an absolute path: relative.")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_program_is_an_error() {
    let place = place();
    let client = EngineClient::new(endpoint(&place), || {
        Command::new(Path::new("missing").join("vvorkflow-server"))
    });

    let refused = client.request(hello()).await.unwrap_err();
    assert_eq!(refused.code, ErrorCode::ConnectionRefused);
    assert!(
        refused
            .message
            .starts_with("The app cannot start the engine")
    );
}

/// The endpoint of this version has no engine of another protocol version,
/// unless something is wrong: the client tells it, and stops nothing.
#[tokio::test(flavor = "multi_thread")]
async fn the_client_stops_no_engine_of_another_protocol_on_its_endpoint() {
    let place = place();
    let (older, mut refusals) = older_engine(&place);
    let client = client(&place, &place.root);

    // The refusal of the engine stays, with the version of this client.
    let refused = client.request(hello()).await.unwrap_err();
    assert_eq!(refused.code, ErrorCode::ConnectionRefused);
    assert_eq!(
        refused.message,
        format!(
            "Another protocol. This app uses protocol {PROTOCOL_VERSION}: update the older one."
        )
    );
    refusals.recv().await.unwrap();
    assert!(!older.is_finished());
    older.abort();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_text_that_is_not_an_answer_ends_the_connection() {
    let place = place();
    let (engine, mut leaves) = engine_without_answers(&place);
    let client = client_only(&place);

    // Each request gets a new connection, because the client left the last
    // one, which the engine sees before the client asks again.
    for _ in 0..2 {
        let refused = tokio::time::timeout(Duration::from_secs(5), client.request(hello()))
            .await
            .expect("the request ends")
            .unwrap_err();
        assert_eq!(refused.message, "The engine stopped before it answered.");
        tokio::time::timeout(Duration::from_secs(5), leaves.recv())
            .await
            .expect("the client leaves the connection")
            .unwrap();
    }
    engine.abort();
}

#[tokio::test(flavor = "multi_thread")]
async fn the_client_keeps_the_engine_that_another_app_started_in_its_turn() {
    let place = place();
    endpoint(&place).prepare().unwrap();
    // Another app has the turn to start the engine.
    let turn = endpoint(&place).turn().unwrap().unwrap();
    let client = client(&place, &place.root);
    let waits = tokio::spawn(async move {
        let welcome = client.request(hello()).await;
        (client, welcome)
    });
    // No engine listens: the client waits for the turn.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!waits.is_finished());

    // The other app starts the engine, and ends its turn.
    let newer = engine_when_free(&place).await;
    drop(turn);

    let (client, welcome) = waits.await.unwrap();
    assert_eq!(welcome.unwrap()["protocol"], PROTOCOL_VERSION);
    assert!(!newer.is_finished());
    shutdown(&client).await;
    assert_eq!(newer.await.unwrap(), Ok(()));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_client_that_drops_frees_its_place_in_the_engine() {
    let place = place();
    let limits = Limits {
        clients: 1,
        ..Limits::default()
    };
    let _engine = engine(&place, limits);
    let first = client_only(&place);
    hello_when_free(&first).await;

    drop(first);

    let welcome = hello_when_free(&client_only(&place)).await;
    assert_eq!(welcome["protocol"], PROTOCOL_VERSION);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_request_whose_caller_left_keeps_its_place() {
    let place = place();
    // No worker is free, so no request gets an answer.
    let limits = Limits {
        workers: 0,
        ..Limits::default()
    };
    let _engine = engine(&place, limits);
    let client = client_only(&place);
    hello_when_free(&client).await;
    let list = || client.request(Request::ListProjects(ListProjects {}));
    for _ in 0..MAX_OPEN_REQUESTS {
        let left = tokio::time::timeout(Duration::from_millis(20), list()).await;
        assert!(left.is_err());
    }

    // The next request waits for a place: the client does not send it, so
    // the engine does not close the connection.
    let waits = tokio::time::timeout(Duration::from_millis(300), list()).await;
    assert!(waits.is_err());
}

/// A client whose program writes its process id to a file, and then never
/// listens.
#[cfg(unix)]
fn client_that_never_listens(place: &Place) -> (EngineClient, PathBuf) {
    let id = place.runtime.join("process");
    let file = id.clone();
    let client = EngineClient::new(endpoint(place), move || {
        let mut command = Command::new("sh");
        command
            .args(["-c", "echo $$ > \"$0\"; exec sleep 60"])
            .arg(&file);
        command
    });
    (client, id)
}

/// Waits until the process of the id in `file` is gone, within five seconds.
#[cfg(unix)]
async fn gone(file: &Path) {
    let id = std::fs::read_to_string(file).unwrap();
    for _ in 0..100 {
        let lives = Command::new("kill")
            .args(["-0", id.trim()])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap()
            .success();
        if !lives {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the process {id} continues");
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn the_client_stops_an_engine_that_does_not_listen_in_time() {
    let place = place();
    let (client, id) = client_that_never_listens(&place);
    let client = client.start_time(Duration::from_secs(1));

    let refused = client.request(hello()).await.unwrap_err();
    assert_eq!(refused.message, "The engine did not start in time.");
    gone(&id).await;
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn the_client_stops_an_engine_whose_caller_left() {
    let place = place();
    let (client, id) = client_that_never_listens(&place);
    let waits = tokio::spawn(async move { client.request(hello()).await });
    while !std::fs::read_to_string(&id).is_ok_and(|text| text.ends_with('\n')) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    waits.abort();
    assert!(waits.await.unwrap_err().is_cancelled());
    gone(&id).await;
}

/// What the stream of the web UI got: each message, as the sink got it.
fn stream_of(client: &EngineClient) -> mpsc::UnboundedReceiver<Vec<u8>> {
    let (sink, stream) = mpsc::unbounded_channel();
    client.stream(move |bytes: Vec<u8>| {
        let _ = sink.send(bytes);
    });
    stream
}

async fn next(stream: &mut mpsc::UnboundedReceiver<Vec<u8>>) -> Vec<u8> {
    tokio::time::timeout(Duration::from_secs(20), stream.recv())
        .await
        .expect("the stream gets more")
        .unwrap()
}

fn create_session() -> Request {
    Request::CreateSession(vvorkflow_protocol::CreateSession {
        columns: 80,
        rows: 24,
        worktree: None,
        profile: None,
        workspace: None,
    })
}

/// Answers the queries of the program in a frame of a session, as the
/// terminal of the web UI does while it is attached: on Windows, the
/// pseudo-console asks for the position of the cursor before the shell
/// starts, and waits for the answer.
async fn answer(client: &EngineClient, session: &str, terminal: &mut Terminal, frame: &[u8]) {
    // The kind, the session id, and for a screen, the size.
    let start = if frame[0] == 1 {
        let size = |at: usize| u16::from_be_bytes([frame[at], frame[at + 1]]);
        *terminal = Terminal::new(size(17), size(19));
        21
    } else {
        17
    };
    let answers = terminal.write(&frame[start..]);
    if answers.is_empty() {
        return;
    }
    let data = {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD.encode(answers)
    };
    // The session can end before the answers reach it.
    let _ = client
        .request(Request::WriteSession(vvorkflow_protocol::WriteSession {
            session: session.to_owned(),
            data,
        }))
        .await;
}

fn session(id: &str) -> vvorkflow_protocol::SessionRef {
    vvorkflow_protocol::SessionRef {
        session: id.to_owned(),
    }
}

/// The stream of the web UI gets the frames and the events of the engine in
/// their order, then `connection.closed` when the connection ends.
#[tokio::test(flavor = "multi_thread")]
async fn the_stream_gets_the_frames_and_the_events_in_order() {
    let place = place();
    let engine = engine(&place, Limits::default());
    let client = client_only(&place);
    let mut stream = stream_of(&client);
    hello_when_free(&client).await;
    let created = client.request(create_session()).await.unwrap();
    let id = created["id"].as_str().unwrap().to_owned();
    client
        .request(Request::AttachSession(session(&id).into()))
        .await
        .unwrap();
    let screen = next(&mut stream).await;
    assert_eq!(screen[0], 1);
    assert_eq!(&screen[1..17], id.as_bytes());
    let mut terminal = Terminal::new(80, 24);
    answer(&client, &id, &mut terminal, &screen).await;

    let input = {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD.encode("exit 5\r")
    };
    client
        .request(Request::WriteSession(vvorkflow_protocol::WriteSession {
            session: id.clone(),
            data: input,
        }))
        .await
        .unwrap();
    let ended = loop {
        let message = next(&mut stream).await;
        if message[0] == b'{' {
            break serde_json::from_slice::<Value>(&message).unwrap();
        }
        answer(&client, &id, &mut terminal, &message).await;
    };
    assert_eq!(
        ended,
        json!({"event": "session.ended", "params": {"session": id, "exitCode": 5, "signal": null}})
    );

    shutdown(&client).await;
    let closed = next(&mut stream).await;
    assert_eq!(
        serde_json::from_slice::<Value>(&closed).unwrap(),
        json!({"event": "connection.closed", "params": {}})
    );
    engine.await.unwrap().unwrap();
}

/// Answers the frames of the session `id` until `file` exists.
#[cfg(windows)]
async fn until_file(
    client: &EngineClient,
    id: &str,
    terminal: &mut Terminal,
    stream: &mut mpsc::UnboundedReceiver<Vec<u8>>,
    file: &Path,
) {
    for _ in 0..600 {
        if file.exists() {
            return;
        }
        if let Ok(Some(message)) =
            tokio::time::timeout(Duration::from_millis(100), stream.recv()).await
            && message[0] != b'{'
        {
            answer(client, id, terminal, &message).await;
        }
    }
    panic!("Timed out: {}", file.display());
}

/// A program that does not read its input, such as `ping -t`, gets Ctrl+C
/// in a terminal, as in a terminal of the system, also when the engine
/// starts as the app starts it: in a group of its own, which ignores Ctrl+C
/// and gives that to each process that it starts.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn a_program_in_a_terminal_of_a_detached_engine_gets_ctrl_c() {
    let place = place();
    let tools = place.runtime.with_file_name("tools");
    std::fs::create_dir(&tools).unwrap();
    let program = tools.join("ctrl_c.exe");
    let built = Command::new("rustc")
        .args(["--edition=2024", "tests/support/ctrl_c.rs", "-o"])
        .arg(&program)
        .status()
        .unwrap();
    assert!(built.success());
    // The client starts the engine of this crate as the app does.
    let client = client(&place, &place.root);
    let mut stream = stream_of(&client);
    client.request(hello()).await.unwrap();
    let created = client
        .request(Request::CreateSession(vvorkflow_protocol::CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: Some("cmd".into()),
            workspace: None,
        }))
        .await
        .unwrap();
    let id = created["id"].as_str().unwrap().to_owned();
    client
        .request(Request::AttachSession(session(&id).into()))
        .await
        .unwrap();
    let write = async |text: &str| {
        use base64::Engine as _;
        let data = base64::engine::general_purpose::STANDARD.encode(text);
        let request = vvorkflow_protocol::WriteSession {
            session: id.clone(),
            data,
        };
        client
            .request(Request::WriteSession(request))
            .await
            .unwrap();
    };
    let mut terminal = Terminal::new(80, 24);
    write(&format!("\"{}\"\r", program.display())).await;
    let ready = tools.join("ctrl_c.ready");
    until_file(&client, &id, &mut terminal, &mut stream, &ready).await;
    write("\x03").await;
    let mark = tools.join("ctrl_c.mark");
    until_file(&client, &id, &mut terminal, &mut stream, &mark).await;
    // The engine stops only after its last session ended.
    client
        .request(Request::KillSession(session(&id)))
        .await
        .unwrap();
    loop {
        let message = next(&mut stream).await;
        if message[0] == b'{'
            && serde_json::from_slice::<Value>(&message).unwrap()["event"] == "session.ended"
        {
            break;
        }
    }
    shutdown(&client).await;
}

/// Withhold every WebView acknowledgment through the kill response. A
/// hidden tab must not fill the shared stream with cursor snapshots.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_stalled_web_view_can_close_a_hidden_terminal_under_output() {
    use base64::Engine as _;
    let place = place();
    let _engine = engine(&place, Limits::default());
    let client = client_only(&place);
    let mut stream = stream_of(&client);
    hello_when_free(&client).await;
    let created = client.request(create_session()).await.unwrap();
    let id = created["id"].as_str().unwrap();
    client
        .request(Request::AttachSession(session(id).into()))
        .await
        .unwrap();
    client
        .request(Request::HideSession(session(id)))
        .await
        .unwrap();
    // Fill the viewport. Each cursor query would otherwise send it again.
    let ready = place.root.join("ready");
    let script = format!(
        "stty -echo; awk 'BEGIN {{ for (i=0;i<4096;i++) printf \"\\033]2;frame%d\\007\\033[6n%075d\\n\",i,i }}'; touch '{}'; yes output\r",
        ready.display()
    );
    client
        .request(Request::WriteSession(vvorkflow_protocol::WriteSession {
            session: id.into(),
            data: base64::engine::general_purpose::STANDARD.encode(script),
        }))
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(20), async {
        while !ready.exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the shell completed the query burst");
    tokio::time::timeout(
        Duration::from_secs(5),
        client.request(Request::KillSession(session(id))),
    )
    .await
    .expect("kill reply before the WebView resumes")
    .unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let message = next(&mut stream).await;
            client.ack(message.len());
            if message[0] == b'{'
                && serde_json::from_slice::<Value>(&message).unwrap()["event"] == "session.ended"
            {
                break;
            }
        }
    })
    .await
    .expect("the WebView gets the end after it resumes");
}

/// While the web UI did not take 1 MiB of the stream, the client stops to
/// read the connection; it reads on when the web UI tells what it took.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn the_client_stops_to_read_while_the_web_ui_takes_nothing() {
    let place = place();
    let _engine = engine(&place, Limits::default());
    let client = client_only(&place);
    let mut stream = stream_of(&client);
    hello_when_free(&client).await;
    let created = client.request(create_session()).await.unwrap();
    let id = created["id"].as_str().unwrap().to_owned();
    client
        .request(Request::AttachSession(session(&id).into()))
        .await
        .unwrap();
    let input = {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD
            .encode("head -c 4000000 /dev/zero | tr '\\0' x; echo; echo vv-done\r")
    };
    client
        .request(Request::WriteSession(vvorkflow_protocol::WriteSession {
            session: id.clone(),
            data: input,
        }))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(3)).await;
    let mut taken = 0;
    while let Ok(message) = stream.try_recv() {
        taken += message.len();
    }
    // At most the limit, and the frame that went over it.
    assert!(taken > 0);
    assert!(
        taken <= vvorkflow_server::STREAM_LIMIT + 64 * 1024 + 21,
        "{taken} bytes"
    );
    // The web UI takes the bytes: the rest comes, up to the end of the command.
    let mut text = Vec::new();
    client.ack(taken);
    loop {
        let message = next(&mut stream).await;
        client.ack(message.len());
        if message[0] != b'{' {
            let start = if message[0] == 1 { 21 } else { 17 };
            text.extend_from_slice(&message[start..]);
        }
        if String::from_utf8_lossy(&text).contains("vv-done") {
            break;
        }
    }
    client
        .request(Request::KillSession(session(&id)))
        .await
        .unwrap();
}

const TOKEN: &str = "0123456789abcdefghijklmnopqrstuvwxyz-_ABCDEF";

#[tokio::test]
async fn the_plain_websocket_client_requires_a_loopback_endpoint() {
    let client = EngineClient::remote("192.0.2.1:7878".into(), Token::new(TOKEN).unwrap());
    let error = client.request(hello()).await.unwrap_err();
    assert!(error.message.contains("a port on this computer"));
}

/// A remote engine in the test process on a free port of 127.0.0.1. The
/// engine takes the listener bound, so that no other program can take the
/// port first.
async fn remote_engine(place: &Place) -> (JoinHandle<Result<(), String>>, String) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let remote = RemoteListener::new(listener, Token::new(TOKEN).unwrap()).unwrap();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = endpoint(place);
    let server =
        tokio::spawn(
            async move { serve(&endpoint, engine, Limits::default(), Some(remote)).await },
        );
    (server, address)
}

/// The client reaches a remote engine with its token, and tells why it
/// cannot: no engine at the address, or a token that the engine refuses. It
/// never stops a remote engine.
#[tokio::test(flavor = "multi_thread")]
async fn the_client_reaches_a_remote_engine_with_its_token() {
    let place = place();
    let (server, address) = remote_engine(&place).await;
    let wrong = EngineClient::remote(address.clone(), Token::new(&format!("{TOKEN}x")).unwrap());
    let client = EngineClient::remote(address.clone(), Token::new(TOKEN).unwrap());
    assert!(client.transfer_target().await.is_err());
    assert!(client_only(&place).transfer_target().await.is_err());
    let welcome = client.request(hello()).await.unwrap();
    assert_eq!(welcome["protocol"], PROTOCOL_VERSION);
    let queued = client.transfer_target().await.unwrap();
    let transfer = client
        .transfer_target()
        .await
        .unwrap()
        .connect()
        .await
        .unwrap();

    let refused = wrong.request(hello()).await.unwrap_err();
    assert_eq!(refused.message, "The remote engine refuses the token.");

    let (sent, mut events) = tokio::sync::mpsc::unbounded_channel();
    client.stream(move |event: Vec<u8>| {
        let _ = sent.send(event);
    });
    client.set_remote_enabled(false).await;
    assert!(transfer.is_closed());
    assert_eq!(
        client.request(hello()).await.unwrap_err().message,
        "Remote connections are off."
    );
    assert!(events.try_recv().is_err());
    client.set_remote_enabled(true).await;
    client.set_remote_enabled(true).await;
    assert!(queued.connect().await.is_err());
    let event: serde_json::Value = serde_json::from_slice(&events.try_recv().unwrap()).unwrap();
    assert_eq!(event["event"], "connection.closed");
    assert!(events.try_recv().is_err());
    assert_eq!(
        client.request(hello()).await.unwrap()["protocol"],
        PROTOCOL_VERSION
    );

    shutdown(&client).await;
    assert_eq!(server.await.unwrap(), Ok(()));
    let gone = client.request(hello()).await.unwrap_err();
    assert_eq!(
        gone.message,
        format!("No engine answers at {address}. Check the engine and the local port.")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_transfer_reads_on_its_own_socket_and_cannot_resume_on_a_new_window_connection() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use vvorkflow_protocol::{
        SMALL_FILE, SmallRead, SmallSource, TransferList, TransferRead, TransferReadSmall,
    };
    let place = place();
    let folder = place.root.join("demo");
    std::fs::create_dir(&folder).unwrap();
    let data = vec![173; SMALL_FILE as usize];
    std::fs::write(folder.join("small"), &data).unwrap();
    let (server, address) = remote_engine(&place).await;
    let window = EngineClient::remote(address, Token::new(TOKEN).unwrap());
    let opened = window
        .request(Request::OpenFolder(OpenFolder {
            path: folder.to_string_lossy().into_owned(),
        }))
        .await
        .unwrap();
    let tree = opened["worktrees"][0]["path"].as_str().unwrap();
    let list = TransferList {
        worktree: tree.into(),
        path: String::new(),
        children: true,
        cursor: None,
    };
    assert_eq!(
        window
            .request(Request::TransferList(list.clone()))
            .await
            .unwrap_err()
            .code,
        ErrorCode::PermissionDenied
    );
    let mut channel = window
        .transfer_target()
        .await
        .unwrap()
        .connect()
        .await
        .unwrap();
    assert_eq!(channel.list(list.clone()).await.unwrap().items.len(), 1);
    let files = channel
        .read_small(TransferReadSmall {
            worktree: tree.into(),
            sources: vec![
                SmallSource {
                    path: "small".into(),
                    size: SMALL_FILE,
                },
                SmallSource {
                    path: "gone".into(),
                    size: 1,
                },
            ],
        })
        .await
        .unwrap();
    assert!(
        matches!(files.reads.as_slice(), [SmallRead::File { data: actual }, SmallRead::Failed { .. }] if STANDARD.decode(actual).unwrap() == data)
    );
    let mut request = TransferRead {
        worktree: tree.into(),
        path: "small".into(),
        offset: "0".into(),
        length: 1,
        revision: None,
    };
    let part = channel.read(request.clone()).await.unwrap();
    request.offset = "1".into();
    request.revision = Some(part.revision);
    window.set_remote_enabled(false).await;
    window.set_remote_enabled(true).await;
    window.request(hello()).await.unwrap();
    assert_eq!(
        channel.read(request.clone()).await.unwrap_err().code,
        ErrorCode::Unavailable
    );
    let mut next = window
        .transfer_target()
        .await
        .unwrap()
        .connect()
        .await
        .unwrap();
    assert_eq!(
        next.read(request).await.unwrap_err().code,
        ErrorCode::Conflict
    );
    assert!(next.list(list).await.is_ok());
    drop(next);
    shutdown(&window).await;
    server.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_transfer_publishes_on_its_own_socket_and_discards_parts_on_window_close() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use vvorkflow_protocol::{
        CreateDirectory, SMALL_FILE, SmallPut, SmallWrite, TransferBegin, TransferCommit,
    };
    let place = place();
    let folder = place.root.join("demo");
    std::fs::create_dir(&folder).unwrap();
    let (server, address) = remote_engine(&place).await;
    let window = EngineClient::remote(address, Token::new(TOKEN).unwrap());
    let opened = window
        .request(Request::OpenFolder(OpenFolder {
            path: folder.to_string_lossy().into_owned(),
        }))
        .await
        .unwrap();
    let tree = opened["worktrees"][0]["path"].as_str().unwrap();
    let mut channel = window
        .transfer_target()
        .await
        .unwrap()
        .connect()
        .await
        .unwrap();
    let dir = CreateDirectory {
        worktree: tree.into(),
        path: "target".into(),
    };
    assert_eq!(
        window
            .request(Request::TransferMkdir(dir.clone()))
            .await
            .unwrap_err()
            .code,
        ErrorCode::PermissionDenied
    );
    channel.mkdir(dir).await.unwrap();
    let data = vec![241; SMALL_FILE as usize];
    let item = |path: &str, bytes: &[u8]| SmallPut {
        path: format!("target/{path}"),
        data: STANDARD.encode(bytes),
        execute: 0,
    };
    let files = [
        item("first", &data),
        item("first", b"wrong"),
        item("last", b""),
    ];
    let first = channel
        .put_next(tree, &files, |count| assert_eq!(count, 1))
        .await
        .unwrap();
    assert_eq!(first.writes, [SmallWrite::Stored]);
    assert!(!folder.join("target/last").exists());
    let next = channel
        .put_next(tree, &files[1..], |count| assert_eq!(count, 2))
        .await
        .unwrap();
    assert!(matches!(next.writes.as_slice(), [
        SmallWrite::Failed { error }, SmallWrite::Stored,
    ] if error.code == ErrorCode::Conflict));
    assert_eq!(std::fs::read(folder.join("target/first")).unwrap(), data);
    assert_eq!(std::fs::read(folder.join("target/last")).unwrap(), b"");
    let begin = |path: &str| TransferBegin {
        worktree: tree.into(),
        path: path.into(),
        size: "4".into(),
        execute: 0,
    };
    let id = channel.begin(begin("a")).await.unwrap().upload;
    channel.write(tree, &id, 0, b"file").await.unwrap();
    std::fs::write(folder.join("a"), b"old").unwrap();
    let commit = |name| TransferCommit {
        worktree: tree.into(),
        upload: id.clone(),
        name,
    };
    assert_eq!(
        channel.commit(commit(None)).await.unwrap_err().code,
        ErrorCode::Conflict
    );
    channel.commit(commit(Some("b".into()))).await.unwrap();
    assert_eq!(std::fs::read(folder.join("a")).unwrap(), b"old");
    assert_eq!(std::fs::read(folder.join("b")).unwrap(), b"file");
    let started = channel.begin(begin("partial")).await.unwrap();
    assert_eq!(started.part.as_deref(), Some("partial.part"));
    let upload = started.upload;
    channel.write(tree, &upload, 0, b"pa").await.unwrap();
    assert_eq!(std::fs::read(folder.join("partial.part")).unwrap(), b"pa");
    window.set_remote_enabled(false).await;
    window.set_remote_enabled(true).await;
    window.request(hello()).await.unwrap();
    let mut next = window
        .transfer_target()
        .await
        .unwrap()
        .connect()
        .await
        .unwrap();
    assert!(channel.write(tree, &upload, 2, b"rt").await.is_err());
    let issues = channel.discard_uploads().await;
    assert!(matches!(issues.as_slice(), [(name, _)] if name.ends_with("/partial.part")));
    assert!(next.write(tree, &upload, 2, b"rt").await.is_err());
    assert!(!folder.join("partial").exists());

    // A 16 KiB file exceeds the initial budget. In that case put_next
    // uses begin and commit and must report any failed abort itself.
    let target = folder.join("target");
    let part = target.join("slow.2.part");
    std::fs::write(target.join("slow.part"), b"user").unwrap();
    let result = next
        .put_next(tree, &[item("slow", &data)], |_| {
            std::fs::rename(&part, target.join("moved")).unwrap();
            std::fs::write(&part, b"replacement").unwrap();
            std::fs::write(target.join("slow"), b"late").unwrap();
        })
        .await
        .unwrap();
    assert!(
        matches!(result.writes.as_slice(), [SmallWrite::Failed { error }]
        if error.message.contains("slow.2.part")),
        "{result:?}"
    );
    assert_eq!(std::fs::read(&part).unwrap(), b"replacement");
    assert_eq!(std::fs::read(target.join("slow.part")).unwrap(), b"user");
    assert_eq!(std::fs::read(target.join("slow")).unwrap(), b"late");
    assert_eq!(std::fs::read(target.join("moved")).unwrap(), data);
    assert!(next.discard_uploads().await.is_empty());
    tokio::time::timeout(Duration::from_secs(10), async {
        while folder.join("partial.part").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    drop(next);
    shutdown(&window).await;
    server.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn direct_authentication_permissions_revocation_and_reattachment() {
    use vvorkflow_server::{
        Device, DirectClient, DirectListener, direct_address, listen_address, serve_with_direct,
    };
    for invalid in ["0.0.0.0:7070", "[::]:8080", "192.0.2.1:0", "localhost:7878"] {
        assert!(listen_address(invalid).is_err());
    }
    for invalid in ["0.0.0.0:7070", "[::]:8080", "192.0.2.1:0", "localhost"] {
        assert_eq!(
            direct_address(invalid).unwrap_err().code,
            vvorkflow_protocol::ErrorCode::InvalidArgument,
            "{invalid}"
        );
    }
    assert_eq!(
        vvorkflow_server::validate_certificate("not a certificate")
            .unwrap_err()
            .code,
        vvorkflow_protocol::ErrorCode::InvalidArgument
    );
    // A route can be a name, which resolves at each connection.
    assert_eq!(
        direct_address("LocalHost:7878").unwrap().to_string(),
        "localhost:7878"
    );
    let place = place();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = endpoint(&place);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let host = Device::generate().unwrap();
    let cert = host.certificate().to_owned();
    let reader = Device::generate().unwrap();
    let mail = Device::generate().unwrap();
    let terminal = Device::generate().unwrap();
    let admin = Device::generate().unwrap();
    let unknown = Device::generate().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("trusted.json");
    let grants = json!([
        {"certificate": reader.certificate(), "permissions":["files.read"]},
        {"certificate": mail.certificate(), "permissions":["mail"]},
        {"certificate": terminal.certificate(), "permissions":["terminal"]},
        {"certificate": admin.certificate(), "permissions":["admin"]}
    ]);
    std::fs::write(&file, grants.to_string()).unwrap();
    let direct = DirectListener::new(listener, host, file.clone()).unwrap();
    let server = tokio::spawn(async move {
        serve_with_direct(&endpoint, engine, Limits::default(), None, Some(direct)).await
    });
    let connect = |device: &Device, pin: &str| {
        EngineClient::direct(
            DirectClient::new(
                device,
                vvorkflow_server::DirectAddress::try_from(address).unwrap(),
                pin,
            )
            .unwrap(),
        )
    };
    assert!(connect(&unknown, &cert).request(hello()).await.is_err());
    assert!(
        connect(&reader, unknown.certificate())
            .request(hello())
            .await
            .is_err()
    );
    assert!(
        connect(&mail, &cert)
            .request(hello())
            .await
            .unwrap_err()
            .message
            .contains("workbench")
    );
    let owner = connect(&admin, &cert);
    let mail_view = || Request::ReadMail(vvorkflow_protocol::ReadMail {});
    let mut pager = owner.pager();
    assert!(!*pager.borrow());
    assert!(owner.request_mail(mail_view()).await.is_err());
    assert!(owner.request(mail_view()).await.is_ok());
    assert!(*pager.borrow_and_update());
    assert!(owner.request_mail(mail_view()).await.is_ok());
    assert!(
        owner
            .request_mail(Request::ReadMailHistory(Default::default()))
            .await
            .is_ok()
    );
    assert_eq!(
        owner.request_mail(hello()).await.unwrap_err().code,
        ErrorCode::PermissionDenied
    );
    owner.set_remote_enabled(false).await;
    assert!(!*pager.borrow_and_update());
    owner.set_remote_enabled(true).await;
    assert!(owner.request_mail(mail_view()).await.is_err());
    assert_eq!(
        owner.request(create_session()).await.unwrap_err().code,
        ErrorCode::PermissionDenied
    );
    let read = connect(&reader, &cert);
    let mut closed = stream_of(&read);
    read.request(Request::ListProjects(ListProjects {}))
        .await
        .unwrap();
    assert!(!*read.pager().borrow());
    assert!(read.request_mail(mail_view()).await.is_err());
    let mut transfer = read
        .transfer_target()
        .await
        .unwrap()
        .connect()
        .await
        .unwrap();
    assert_eq!(
        transfer
            .begin(vvorkflow_protocol::TransferBegin {
                worktree: "x".into(),
                path: "x".into(),
                size: "0".into(),
                execute: 0,
            })
            .await
            .unwrap_err()
            .code,
        ErrorCode::PermissionDenied
    );
    for req in [
        mail_view(),
        Request::ReadMailHistory(Default::default()),
        Request::ClearMailHistory(Default::default()),
        create_session(),
        Request::WriteFile(WriteFile {
            worktree: "x".into(),
            path: "x".into(),
            text: "text".into(),
            expected: None,
        }),
        Request::Shutdown(Shutdown::default()),
    ] {
        assert_eq!(
            read.request(req).await.unwrap_err().code,
            ErrorCode::PermissionDenied
        );
    }
    let client = connect(&terminal, &cert);
    assert_eq!(
        client
            .request(Request::ListProjects(ListProjects {}))
            .await
            .unwrap_err()
            .code,
        ErrorCode::PermissionDenied
    );
    let created = client.request(create_session()).await.unwrap();
    let id = created["id"].as_str().unwrap();
    client
        .request(Request::AttachSession(session(id).into()))
        .await
        .unwrap();
    drop(client);
    let resumed = connect(&terminal, &cert);
    let mut frames = stream_of(&resumed);
    resumed
        .request(Request::AttachSession(session(id).into()))
        .await
        .unwrap();
    let screen = next(&mut frames).await;
    assert_eq!(&screen[1..17], id.as_bytes());

    let temp = dir.path().join("new");
    std::fs::write(&temp, json!([grants[2], grants[3]]).to_string()).unwrap();
    std::fs::rename(temp, &file).unwrap();
    assert!(String::from_utf8_lossy(&next(&mut closed).await).contains("connection.closed"));
    tokio::time::timeout(Duration::from_secs(10), transfer.closed())
        .await
        .unwrap();
    assert!(read.request(hello()).await.is_err());
    resumed
        .request(Request::KillSession(session(id)))
        .await
        .unwrap();
    owner
        .request(Request::Shutdown(Shutdown { force: Some(true) }))
        .await
        .unwrap();
    server.await.unwrap().unwrap();
}

/// A file outside the shared projects takes both permissions of a device:
/// files.read and terminal. A device with files.read only gets one answer
/// for a file that it does not reach and for no file, a device with terminal
/// only gets nothing, and a change of the grant ends the access of a tab.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_device_reads_a_file_outside_the_shared_projects_only_with_its_terminal() {
    use vvorkflow_protocol::{LocateBase, LocateEntry, LooseRef};
    use vvorkflow_server::{Device, DirectClient, DirectListener, serve_with_direct};
    let place = place();
    let outside = place.root.parent().unwrap();
    let notes = outside.join("device-notes.md");
    std::fs::write(&notes, "outside\n").unwrap();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = endpoint(&place);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let host = Device::generate().unwrap();
    let cert = host.certificate().to_owned();
    let [files, terminal, both, admin] = std::array::from_fn(|_| Device::generate().unwrap());
    let grant = |device: &Device, permissions: Value| json!({"certificate": device.certificate(), "permissions": permissions});
    let dir = tempfile::tempdir().unwrap();
    let trusted = dir.path().join("trusted.json");
    let kept = [
        grant(&files, json!(["files.read"])),
        grant(&terminal, json!(["terminal"])),
        grant(&admin, json!(["admin"])),
    ];
    let mut grants = kept.to_vec();
    grants.push(grant(&both, json!(["files.read", "terminal"])));
    std::fs::write(&trusted, json!(grants).to_string()).unwrap();
    let direct = DirectListener::new(listener, host, trusted.clone()).unwrap();
    let server = tokio::spawn(async move {
        serve_with_direct(&endpoint, engine, Limits::default(), None, Some(direct)).await
    });
    let connect = |device: &Device| {
        let address = vvorkflow_server::DirectAddress::try_from(address).unwrap();
        EngineClient::direct(DirectClient::new(device, address, &cert).unwrap())
    };
    let locate = |path: &std::path::Path| {
        Request::LocateEntry(LocateEntry {
            base: LocateBase::Terminal {
                reported: None,
                session: None,
                started: None,
            },
            paths: vec![path.to_str().unwrap().to_owned()],
            worktrees: Vec::new(),
            outside: true,
        })
    };

    let reader = connect(&files);
    let denied = reader.request(locate(&notes)).await.unwrap();
    let missing = reader
        .request(locate(&outside.join("missing.md")))
        .await
        .unwrap();
    assert_eq!(denied, json!({"located": [{"kind": "none"}]}));
    assert_eq!(denied, missing);
    let refused = connect(&terminal).request(locate(&notes)).await;
    assert_eq!(refused.unwrap_err().code, ErrorCode::PermissionDenied);

    let device = connect(&both);
    let mut events = stream_of(&device);
    let located = device.request(locate(&notes)).await.unwrap();
    let token = || LooseRef {
        token: located["located"][0]["token"].as_str().unwrap().to_owned(),
    };
    let opened = device.request(Request::OpenLoose(token())).await.unwrap();
    assert_eq!(opened["path"], json!(notes.canonicalize().unwrap()));
    let read = device.request(Request::ReadLoose(token())).await.unwrap();
    assert_eq!(read["text"], "outside\n");

    // The device loses its terminal, and then its tab and a new lookup.
    grants = kept.to_vec();
    grants.push(grant(&both, json!(["files.read"])));
    let next_grants = dir.path().join("new");
    std::fs::write(&next_grants, json!(grants).to_string()).unwrap();
    std::fs::rename(next_grants, &trusted).unwrap();
    assert!(String::from_utf8_lossy(&next(&mut events).await).contains("connection.closed"));
    let again = connect(&both);
    let lost = again.request(Request::ReadLoose(token())).await;
    assert_eq!(lost.unwrap_err().code, ErrorCode::NotFound);
    let located = again.request(locate(&notes)).await.unwrap();
    assert_eq!(located, missing);

    connect(&admin)
        .request(Request::Shutdown(Shutdown { force: Some(true) }))
        .await
        .unwrap();
    server.await.unwrap().unwrap();
}

/// A device keeps one workspace state across its connections. Each TLS
/// session has a new exporter key, so the state follows the certificate.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_direct_device_reads_its_workspace_state_after_it_reconnects() {
    use vvorkflow_protocol::{OpenWorkspace, SaveWorkspaceState};
    use vvorkflow_server::{Device, DirectClient, DirectListener, serve_with_direct};
    let place = place();
    std::fs::create_dir(place.root.join("demo")).unwrap();
    let engine = Arc::new(Engine::new(&place.root).unwrap());
    let endpoint = endpoint(&place);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let host = Device::generate().unwrap();
    let cert = host.certificate().to_owned();
    let laptop = Device::generate().unwrap();
    let phone = Device::generate().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("trusted.json");
    let grants = json!([
        {"certificate": laptop.certificate(), "permissions":["files.read", "files.write", "admin"]},
        {"certificate": phone.certificate(), "permissions":["files.read", "files.write"]}
    ]);
    std::fs::write(&file, grants.to_string()).unwrap();
    let direct = DirectListener::new(listener, host, file).unwrap();
    let server = tokio::spawn(async move {
        serve_with_direct(&endpoint, engine, Limits::default(), None, Some(direct)).await
    });
    let connect = |device: &Device| {
        EngineClient::direct(
            DirectClient::new(
                device,
                vvorkflow_server::DirectAddress::try_from(address).unwrap(),
                &cert,
            )
            .unwrap(),
        )
    };
    let open = || {
        Request::OpenWorkspace(OpenWorkspace {
            approve: None,
            path: place.root.join("demo").display().to_string(),
            watch: None,
            picked_folder_version: None,
        })
    };
    let state = |workspace: &Value| workspace["state"].clone();
    let save = |key: &Value, text: &str| {
        Request::SaveWorkspaceState(SaveWorkspaceState {
            key: key.as_str().unwrap().to_owned(),
            state: json!({ "tabs": [text] }),
            drafts: None,
        })
    };
    // The state files, and not their journals.
    let remote_files = || {
        std::fs::read_dir(place.root.join(".vvorkflow/state"))
            .unwrap()
            .filter(|entry| {
                let name = entry.as_ref().unwrap().file_name();
                let name = name.to_string_lossy();
                name.starts_with("remote-") && name.ends_with(".json")
            })
            .count()
    };

    let first = connect(&laptop);
    let workspace = first.request(open()).await.unwrap();
    let key = workspace["key"].clone();
    first.request(save(&key, "first")).await.unwrap();
    drop(first);
    let second = connect(&laptop);
    let workspace = second.request(open()).await.unwrap();
    assert_eq!(state(&workspace), json!({ "tabs": ["first"] }));
    second.request(save(&key, "second")).await.unwrap();
    assert_eq!(remote_files(), 1);
    let other = connect(&phone);
    assert_eq!(state(&other.request(open()).await.unwrap()), Value::Null);

    second
        .request(Request::Shutdown(Shutdown { force: Some(true) }))
        .await
        .unwrap();
    server.await.unwrap().unwrap();
}

/// The desktop sends the command as input to the freshly created shell.
/// It can arrive before the terminal component attaches to the new session.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_new_terminal_accepts_a_command_before_its_tab_attaches() {
    use base64::Engine as _;
    let place = place();
    let home = place.runtime.clone();
    let root = place.root.clone();
    let client = EngineClient::new(endpoint(&place), move || {
        let mut program = Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"));
        program
            .env("VVORKFLOW_ROOT", &root)
            .env("XDG_RUNTIME_DIR", &home)
            .env("XDG_DATA_HOME", &home)
            .env("HOME", &home)
            .env("ZDOTDIR", &home);
        program
    });
    let mut stream = stream_of(&client);
    client.request(hello()).await.unwrap();
    let created = client.request(create_session()).await.unwrap();
    let id = created["id"].as_str().unwrap().to_owned();
    let write = |input: &str| {
        Request::WriteSession(vvorkflow_protocol::WriteSession {
            session: id.clone(),
            data: base64::engine::general_purpose::STANDARD.encode(input),
        })
    };
    client
        .request(write("echo ready >> ran-command\r"))
        .await
        .unwrap();
    client
        .request(Request::AttachSession(session(&id).into()))
        .await
        .unwrap();
    let mut terminal = Terminal::new(80, 24);
    while !place.root.join("ran-command").exists() {
        let frame = next(&mut stream).await;
        answer(&client, &id, &mut terminal, &frame).await;
    }
    client.request(write("exit\r")).await.unwrap();
    loop {
        let frame = next(&mut stream).await;
        if frame.first() == Some(&b'{') {
            let event = serde_json::from_slice::<Value>(&frame).unwrap();
            assert_eq!(event["event"], "session.ended");
            assert_eq!(event["params"]["exitCode"], 0);
            break;
        }
        answer(&client, &id, &mut terminal, &frame).await;
    }
    shutdown(&client).await;
    assert_eq!(
        std::fs::read_to_string(place.root.join("ran-command")).unwrap(),
        "ready\n"
    );
}

/// Windows holds the current folder of a process for it, so a process of
/// vvorkflow that stays leaves the folder that it started in, such as the
/// project of an agent (`docs/architecture/engine.md`, "Child processes").
#[tokio::test]
async fn a_process_that_stays_leaves_the_folder_that_it_started_in() {
    let place = place();
    let folders = tempfile::tempdir().unwrap();
    let folders = folders.path().canonicalize().unwrap();
    // The owner of a registration waits four seconds for an engine.
    let id = uuid::Uuid::new_v4().to_string();
    for (name, arguments) in [
        ("engine", &[][..]),
        ("monitor", &["agent", "monitor"][..]),
        ("owner", &["agent", "owner", "claude", &id, "0", "e30"][..]),
    ] {
        let folder = folders.join(name);
        std::fs::create_dir(&folder).unwrap();
        let mut process = tokio::process::Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"))
            .args(arguments)
            .current_dir(&folder)
            .env("VVORKFLOW_ROOT", &place.root)
            .env("XDG_RUNTIME_DIR", &place.runtime)
            .env("LOCALAPPDATA", &place.runtime)
            // The monitor waits with no engine and no conversation.
            .env_remove("CLAUDE_CODE_SESSION_ID")
            .env_remove("VVORKFLOW_MAILBOX_KEY")
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let moved = folders.join(format!("{name}-moved"));
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        loop {
            #[cfg(target_os = "linux")]
            let free = std::fs::read_link(format!("/proc/{}/cwd", process.id().unwrap()))
                .is_ok_and(|now| !now.starts_with(&folders));
            #[cfg(not(target_os = "linux"))]
            let free = true;
            // The process can still start: only its stay counts.
            tokio::time::sleep(Duration::from_millis(100)).await;
            if free && std::fs::rename(&folder, &moved).is_ok() {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "the {name} holds the folder that it started in"
            );
        }
        assert!(process.try_wait().unwrap().is_none(), "the {name} stopped");
        process.kill().await.unwrap();
    }
}
