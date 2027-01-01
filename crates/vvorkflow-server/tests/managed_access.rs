//! A desktop-managed daemon with its own home, identity and runtime.
//! Windows Credential Manager does not use HOME, so never use it in this test.
#![cfg(unix)]
mod support;

use socket2::{Domain, Socket, Type};
use std::{
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU16, Ordering},
    },
    time::Duration,
};
use tokio::{
    sync::oneshot,
    time::{sleep, timeout},
};
use vvorkflow_protocol::{
    CreateSession, ErrorCode, ForgetWorkspace, Hello, ListProjects, ListSessions, PROTOCOL_VERSION,
    Request, SessionRef,
};
use vvorkflow_server::{
    Device, DirectClient, Endpoint, EngineClient, Permission, Permissions,
    access::{self, Action, Review},
};

/// The `PATH` of each engine of these tests.
const PROGRAMS: &str = "/usr/bin:/bin";

struct Server(Child);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
async fn engine(program: &Path, home: &Path, endpoint: &Endpoint) -> Server {
    let mut command = Command::new(program);
    command
        .env_clear()
        .env("PATH", PROGRAMS)
        .env("HOME", home)
        .env("XDG_RUNTIME_DIR", home)
        .env("VVORKFLOW_ROOT", home.join("projects"))
        .arg("--app-settings")
        .arg(home.join("config/settings.json"));
    let server = Server(support::start(&mut command).unwrap());
    timeout(Duration::from_secs(5), async {
        while access::settings(endpoint, Action::Read).await.is_err() {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    server
}

/// A listener on `address` that the test frees, so that the port is free to
/// bind again: the bind holds [`support::starts`], so no child that another
/// test starts keeps the socket. A port that is still in use names the
/// sockets that hold it, also one that is bound and does not listen.
fn listen(address: &str) -> std::net::TcpListener {
    let bound = {
        let _starts = support::starts();
        std::net::TcpListener::bind(address)
    };
    bound.unwrap_or_else(|error| {
        let port = address.rsplit_once(':').map_or(address, |(_, port)| port);
        let holders = Command::new("lsof")
            .args(["-nP", &format!("-iTCP:{port}")])
            .output()
            .map_or_else(
                |failed| format!("lsof does not run: {failed}"),
                |output| String::from_utf8_lossy(&output.stdout).into_owned(),
            );
        panic!("The test cannot listen on {address}: {error}. The sockets of the port:\n{holders}")
    })
}

fn review() -> (
    Review,
    oneshot::Receiver<access::Prompt>,
    oneshot::Sender<Permissions>,
) {
    let (prompt, shown) = oneshot::channel();
    let (approve, answer) = oneshot::channel();
    (Review { prompt, answer }, shown, approve)
}
fn hello() -> Request {
    Request::Hello(Hello {
        protocol: PROTOCOL_VERSION,
    })
}

async fn read(ep: &Endpoint) -> access::State {
    access::settings(ep, Action::Read).await.unwrap()
}

/// The ports of the machines of these tests: below the ephemeral ports of
/// Linux (from 32768) and macOS (from 49152), so the kernel never gives one
/// as the local port of a connection or of a bind to port 0.
const MACHINE_PORTS: std::ops::Range<u16> = 20000..32768;

/// The fixed ports of vvorkflow and its tools, which a machine never takes:
/// the WebDriver of the app tests, the dev servers of Vite and Storybook,
/// the remote engine and the direct access of the documents, the remote
/// debugging of WebView2, and the SSH tunnel of CI.
const KNOWN_PORTS: [u16; 8] = [4444, 5173, 6006, 7878, 7879, 9222, 17878, 17879];

/// A port on 127.0.0.1 for a machine, which can stop and start to listen on
/// it again: a port of `MACHINE_PORTS` that no other machine of this
/// process got, and that no program on this computer uses. A bind without
/// SO_REUSEADDR proves it free, as it fails while any socket uses the port,
/// also a listener on all addresses; the next port is tried then. The bind
/// does not listen, so it reaches no service.
fn machine_port() -> u16 {
    static PICKED: AtomicU16 = AtomicU16::new(0);
    let span = MACHINE_PORTS.end - MACHINE_PORTS.start;
    // Each test process starts at a place of its own.
    let start = u16::try_from(std::process::id() % u32::from(span)).unwrap();
    for _ in 0..span {
        let next = PICKED.fetch_add(1, Ordering::Relaxed) % span;
        let port = MACHINE_PORTS.start + (start + next) % span;
        if KNOWN_PORTS.contains(&port) {
            continue;
        }
        // A child that another test starts while the probe is made keeps
        // the bound socket, and the port stays taken ([`support::starts`]).
        let free = {
            let _starts = support::starts();
            let socket = Socket::new(Domain::IPV4, Type::STREAM, None).unwrap();
            socket
                .bind(&std::net::SocketAddr::from(([127, 0, 0, 1], port)).into())
                .is_ok()
        };
        if free {
            return port;
        }
    }
    panic!("No port for a machine is free");
}

struct Machine {
    program: PathBuf,
    server: Option<Server>,
    ep: Endpoint,
    address: String,
    device: Device,
    _home: tempfile::TempDir,
}

impl Machine {
    async fn start() -> Self {
        Self::start_with(
            env!("CARGO_BIN_EXE_vvorkflow-server").into(),
            vvorkflow_server::PROFILE_DIR,
        )
        .await
    }

    async fn start_with(program: PathBuf, profile: &str) -> Self {
        let base = tempfile::tempdir_in("/tmp").unwrap();
        let home = base.path();
        std::fs::create_dir(home.join("projects")).unwrap();
        let ep = Endpoint::in_folder(home.join(profile));
        let server = engine(&program, home, &ep).await;
        assert!(read(&ep).await.address.is_none());
        assert!(
            access::settings(
                &ep,
                Action::Bind {
                    address: Some("0.0.0.0:7879".into())
                }
            )
            .await
            .is_err()
        );
        // A legacy engine of a test gives this address back and binds it
        // again, so no other test may take its port in between.
        let address = format!("127.0.0.1:{}", machine_port());
        let state = access::settings(
            &ep,
            Action::Bind {
                address: Some(address.clone()),
            },
        )
        .await
        .unwrap();
        assert!(state.peers);
        assert_eq!(state.address.as_ref(), Some(&address));
        let config = if cfg!(target_os = "macos") {
            "Library/Application Support"
        } else {
            ".config"
        };
        let device =
            Device::from_file(home.join(config).join(profile).join("direct/device.json")).unwrap();
        Self {
            program,
            ep,
            server: Some(server),
            address,
            device,
            _home: base,
        }
    }

    fn to(&self, other: &Machine) -> EngineClient {
        EngineClient::direct(
            DirectClient::new(
                &self.device,
                other.address.parse().unwrap(),
                other.device.certificate(),
            )
            .unwrap(),
        )
    }

    async fn toggle(&self, on: bool) {
        let address = on.then(|| self.address.clone());
        let state = access::settings(
            &self.ep,
            Action::Bind {
                address: address.clone(),
            },
        )
        .await
        .unwrap();
        assert_eq!(state.address, address);
        assert_eq!(state.preferred_address.as_ref(), Some(&self.address));
    }

    async fn update(&self, other: &Machine, grant: Permissions) -> access::State {
        access::settings(
            &self.ep,
            Action::Update {
                id: other.device.fingerprint().unwrap(),
                permissions: grant,
            },
        )
        .await
        .unwrap()
    }
    async fn forget(&self, other: &Machine) {
        assert!(
            access::settings(
                &self.ep,
                Action::Forget {
                    id: other.device.fingerprint().unwrap()
                }
            )
            .await
            .unwrap()
            .devices
            .is_empty()
        );
    }
    async fn restart(&mut self) {
        self.server.take();
        self.server = Some(engine(&self.program, self._home.path(), &self.ep).await);
    }
}

#[tokio::test]
async fn a_busy_address_keeps_the_preference_and_recovers_after_the_port_is_free() {
    let mut pc = Machine::start().await;
    pc.server.take();
    let blocker = listen(&pc.address);
    pc.restart().await;
    let state = read(&pc.ep).await;
    assert!(state.address.is_none());
    assert_eq!(state.enabled, Some(true));
    assert!(state.retrying);
    assert_eq!(state.preferred_address.as_ref(), Some(&pc.address));
    assert!(state.problem.is_some());
    assert!(access::configured(
        &pc._home.path().join("config/settings.json")
    ));
    drop(blocker);
    timeout(Duration::from_secs(6), async {
        loop {
            let state = read(&pc.ep).await;
            if state.address.as_ref() == Some(&pc.address) {
                assert!(state.problem.is_none());
                assert!(!state.retrying);
                break;
            }
            sleep(Duration::from_millis(80)).await;
        }
    })
    .await
    .expect("the engine reopens the saved listener");

    pc.server.take();
    let blocker = listen(&pc.address);
    pc.restart().await;
    pc.toggle(false).await;
    drop(blocker);
    assert!(!access::configured(
        &pc._home.path().join("config/settings.json")
    ));
    pc.restart().await;
    let state = read(&pc.ep).await;
    assert!(state.address.is_none());
    assert!(state.problem.is_none());
    assert_eq!(state.enabled, Some(false));
    assert!(!state.retrying);
}

async fn exchange(from: &Machine, to: &Machine, approve: bool) {
    let (host, host_code, allow) = review();
    let local = to.ep.clone();
    let waiting = tokio::spawn(async move { access::receive(&local, host).await });
    while !read(&to.ep).await.waiting {
        tokio::task::yield_now().await;
    }
    let (guest, guest_code, confirm) = review();
    let ep = from.ep.clone();
    let target = to.address.clone();
    let dial = tokio::spawn(async move { access::pair(&ep, "other".into(), &target, guest).await });
    let host = host_code.await.unwrap();
    let guest = guest_code.await.unwrap();
    assert_eq!(host.code, guest.code);
    assert_eq!(host.code.len(), 9);
    assert_eq!(host.address, from.address);
    assert_eq!(guest.address, to.address);
    assert!(read(&from.ep).await.devices.is_empty());
    assert!(read(&to.ep).await.devices.is_empty());
    confirm
        .send(Permissions([Permission::Read].into()))
        .unwrap();
    if !approve {
        drop(allow);
        assert!(waiting.await.unwrap().is_err());
        assert!(dial.await.unwrap().is_err());
        assert!(read(&from.ep).await.devices.is_empty());
        assert!(read(&to.ep).await.devices.is_empty());
        return;
    }
    allow.send(Permissions([Permission::Mail].into())).unwrap();
    waiting.await.unwrap().unwrap();
    dial.await.unwrap().unwrap();
    let left = read(&from.ep).await.devices.remove(0);
    let right = read(&to.ep).await.devices.remove(0);
    assert_eq!(left.id, to.device.fingerprint().unwrap());
    assert_eq!(right.id, from.device.fingerprint().unwrap());
    assert_eq!(left.permissions, Permissions([Permission::Read].into()));
    assert_eq!(right.permissions, Permissions([Permission::Mail].into()));
    assert_eq!(left.address.as_ref(), Some(&to.address));
    assert_eq!(right.address.as_ref(), Some(&from.address));
}

fn allowance_program(home: &Path) -> PathBuf {
    let bin = home.join(".local/bin");
    std::fs::create_dir_all(&bin).unwrap();
    let provider = bin.join("agy");
    support::programs::write_program(
        &provider,
        r#"#!/bin/sh
[ "$*" = "usage --json" ] || exit 1
echo read >> "$HOME/calls"
echo '{"command":{"data":{"groups":[{"name":"test","buckets":[{"window":"5h","remaining_fraction":0.5}]}]}}}'
"#,
    );
    provider
}

#[tokio::test]
async fn a_standalone_engine_restores_its_forwarded_reading_only_for_the_same_profile() {
    use vvorkflow_protocol::{ListAgents, MailAgent, ReadAgentUsage};
    use vvorkflow_server::Token;
    let temp = tempfile::tempdir_in("/tmp").unwrap();
    let home = temp.path();
    allowance_program(home);
    let run = |root: &'static str, forward: bool| async move {
        let projects = home.join(root);
        std::fs::create_dir_all(&projects).unwrap();
        let mut command = Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"));
        command
            .env_clear()
            .env("PATH", PROGRAMS)
            .env("HOME", home)
            .env("XDG_RUNTIME_DIR", home)
            .env("VVORKFLOW_ROOT", &projects);
        let ep = Endpoint::in_folder(home.join(vvorkflow_server::PROFILE_DIR));
        let client = if forward {
            let port = machine_port();
            let token = uuid::Uuid::new_v4().simple().to_string();
            command
                .env("VVORKFLOW_REMOTE_PORT", port.to_string())
                .env("VVORKFLOW_TOKEN", &token);
            EngineClient::remote(format!("127.0.0.1:{port}"), Token::new(&token).unwrap())
        } else {
            EngineClient::new(ep.clone(), || panic!("the engine is running"))
        };
        let server = Server(support::start(&mut command).unwrap());
        timeout(Duration::from_secs(5), async {
            while ep.connect().await.is_err() {
                sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        let programs = client
            .request(Request::ListAgents(ListAgents {}))
            .await
            .unwrap();
        let agy = programs
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["command"] == "agy")
            .unwrap();
        (server, client, agy.get("usage").cloned())
    };
    let read = Request::ReadAgentUsage(ReadAgentUsage {
        agent: MailAgent::Agy,
        refresh: false,
    });
    let first = {
        let (_server, client, saved) = run("projects", true).await;
        assert!(saved.is_none());
        client.request(read.clone()).await.unwrap()
    };
    assert_eq!(first["windows"][0]["remainingBps"], 5000);
    assert!(run("other", false).await.2.is_none());
    let (_server, client, saved) = run("projects", false).await;
    assert_eq!(saved.as_ref(), Some(&first));
    assert_eq!(client.request(read).await.unwrap(), first);
    assert_eq!(
        std::fs::read_to_string(home.join("calls")).unwrap(),
        "read\n"
    );
}

#[tokio::test]
async fn the_remote_program_list_restores_only_the_authorized_engines_readings() {
    use vvorkflow_protocol::{ListAgents, MailAgent, ReadAgentUsage};
    let mut pc = Machine::start().await;
    let peer = Machine::start().await;
    let provider = allowance_program(pc._home.path());
    exchange(&pc, &peer, true).await;
    let list = || Request::ListAgents(ListAgents {});
    let read = || {
        Request::ReadAgentUsage(ReadAgentUsage {
            agent: MailAgent::Agy,
            refresh: false,
        })
    };
    let limited = peer.to(&pc);
    for request in [list(), read()] {
        assert_eq!(
            limited.request(request).await.unwrap_err().code,
            ErrorCode::PermissionDenied
        );
    }
    pc.update(
        &peer,
        Permissions([Permission::Read, Permission::Terminal].into()),
    )
    .await;
    let client = peer.to(&pc);
    let programs = client.request(list()).await.unwrap();
    let agy = programs
        .as_array()
        .unwrap()
        .iter()
        .position(|p| p["command"] == "agy")
        .unwrap();
    assert_eq!(programs[agy]["path"], provider.to_str().unwrap());
    assert!(programs[agy].get("usage").is_none());
    let before = client.request(read()).await.unwrap();
    assert_eq!(before["windows"][0]["remainingBps"], 5000);
    drop(client);
    pc.restart().await;
    let reopened = peer.to(&pc);
    let programs = reopened.request(list()).await.unwrap();
    assert_eq!(programs[agy]["usage"], before);
    assert_eq!(reopened.request(read()).await.unwrap(), before);
    assert_eq!(
        std::fs::read_to_string(pc._home.path().join("calls")).unwrap(),
        "read\n"
    );
    pc.update(&peer, Permissions([Permission::Read].into()))
        .await;
    let limited = peer.to(&pc);
    for request in [list(), read()] {
        assert_eq!(
            limited.request(request).await.unwrap_err().code,
            ErrorCode::PermissionDenied
        );
    }
}

// Run the same production host on a different release endpoint, in the
// disposable machine's process environment (including device storage).
#[tokio::test]
async fn release_fixture() {
    let Ok(release) = std::env::var("VVORKFLOW_TEST_RELEASE") else {
        return;
    };
    let home = PathBuf::from(std::env::var_os("HOME").unwrap());
    let endpoint = Endpoint::of_user().unwrap().of_version(&release);
    let engine = vvorkflow_engine::Engine::new(&home.join("projects")).unwrap();
    vvorkflow_server::serve_configured(
        &endpoint,
        std::sync::Arc::new(engine),
        vvorkflow_server::Limits::default(),
        None,
        None,
        Some(home.join("config/settings.json")),
    )
    .await
    .unwrap();
}

// The fixture runs from a copy with the name of the server, so it publishes
// the mail CLI path as an installed release does.
fn release_program(home: &Path, release: &str) -> PathBuf {
    home.join(release).join("vvorkflow-server")
}

async fn upgrade(pc: &mut Machine, release: &str) -> (Endpoint, Server) {
    let home = pc._home.path();
    let program = release_program(home, release);
    std::fs::create_dir(program.parent().unwrap()).unwrap();
    support::programs::copy_program(&std::env::current_exe().unwrap(), &program);
    let server = Server(
        support::start(
            Command::new(&program)
                .args(["--exact", "release_fixture"])
                .env_clear()
                .env("VVORKFLOW_TEST_RELEASE", release)
                .env("PATH", PROGRAMS)
                .env("HOME", home)
                .env("XDG_RUNTIME_DIR", home)
                .env("VVORKFLOW_ROOT", home.join("projects")),
        )
        .expect("the copy of the test binary starts"),
    );
    let next = pc.ep.of_version(release);
    let old = std::mem::replace(&mut pc.ep, next);
    let previous = pc.server.replace(server).unwrap();
    timeout(Duration::from_secs(8), async {
        while access::settings(&pc.ep, Action::Read).await.is_err() {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the new release answers");
    (old, previous)
}

/// The answer of `request` from a client of another device across a final
/// handover: the earlier engine ends the connection, and the client connects
/// again, to the new primary. A request that the end of the connection meets
/// is not answered (`unavailable`), so the next try goes to the new primary.
async fn across_handover(
    client: &EngineClient,
    request: Request,
) -> Result<serde_json::Value, vvorkflow_protocol::EngineError> {
    for _ in 0..50 {
        match client.request(request.clone()).await {
            Err(error) if error.code == ErrorCode::Unavailable => {
                sleep(Duration::from_millis(50)).await;
            }
            answer => return answer,
        }
    }
    client.request(request).await
}

fn create_terminal() -> Request {
    Request::CreateSession(CreateSession {
        columns: 80,
        rows: 24,
        workspace: Some("demo".into()),
        profile: None,
        worktree: None,
    })
}

async fn retired(server: &mut Server) {
    timeout(Duration::from_secs(6), async {
        while server.0.try_wait().unwrap().is_none() {
            sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .expect("an empty secondary stops");
}

#[tokio::test]
async fn losing_the_new_owner_before_confirmation_restores_the_previous_listener() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::{client_async, tungstenite::Message};
    let pc = Machine::start().await;
    let (_, response) = client_async("ws://localhost/", pc.ep.connect().await.unwrap())
        .await
        .unwrap();
    let key = response.headers()["x-vvorkflow-profile"].to_str().unwrap();
    for (profile, release, first) in [
        (key, "0.0.1", 4),
        ("different", "1.9.0", 4),
        (key, "1.9.0", PROTOCOL_VERSION + 1),
    ] {
        let (mut ws, _) = client_async("ws://localhost/access/v1", pc.ep.connect().await.unwrap())
            .await
            .unwrap();
        let claim = serde_json::json!({"Handover": {"profile":profile,"release":release,"first":first,"protocol":PROTOCOL_VERSION+1}});
        ws.send(Message::text(claim.to_string())).await.unwrap();
        assert!(!matches!(ws.next().await, Some(Ok(Message::Text(_)))));
        assert_eq!(read(&pc.ep).await.address.as_ref(), Some(&pc.address));
    }
    let (mut ws, _) = client_async("ws://localhost/access/v1", pc.ep.connect().await.unwrap())
        .await
        .unwrap();
    let claim = serde_json::json!({"Handover": {"profile":key,"release":"1.9.0-d12", "first":4, "protocol":PROTOCOL_VERSION}});
    ws.send(Message::text(claim.to_string())).await.unwrap();
    assert_eq!(ws.next().await.unwrap().unwrap().to_text().unwrap(), "true");
    assert!(read(&pc.ep).await.address.is_none());
    drop(ws);
    timeout(Duration::from_secs(6), async {
        while read(&pc.ep).await.address.as_ref() != Some(&pc.address) {
            sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("the original engine resumes");
    pc.toggle(false).await;
}

#[tokio::test]
async fn a_lower_release_cannot_take_back_a_newer_engines_listener() {
    let mut pc = Machine::start().await;
    let (_, mut first) = upgrade(&mut pc, "1.10.0-d12").await;
    retired(&mut first).await;
    let mail_cli = pc.ep.folder().join("mail-cli");
    let primary = release_program(pc._home.path(), "1.10.0-d12");
    let published = || PathBuf::from(std::fs::read_to_string(&mail_cli).unwrap().trim_end());
    assert_eq!(published(), primary);
    let (active, _newer) = upgrade(&mut pc, "1.9.0-d12").await;
    // Only the primary engine names the CLI for the hooks.
    assert_eq!(published(), primary);
    assert!(!read(&pc.ep).await.managed);
    assert!(read(&pc.ep).await.address.is_none());
    assert!(
        access::settings(&pc.ep, Action::Bind { address: None })
            .await
            .is_err()
    );
    assert_eq!(read(&active).await.address.as_ref(), Some(&pc.address));
    retired(pc.server.as_mut().unwrap()).await;
    assert_eq!(read(&active).await.address.as_ref(), Some(&pc.address));
}

// A desktop engine of a release from before the saved choice: it reports
// only the address where it listens, and stops or starts to listen when the
// app asks. It refuses each other request, as an engine with sessions does.
struct Legacy {
    port: Arc<Mutex<Option<std::net::TcpListener>>>,
    asked: Arc<Mutex<Vec<Option<String>>>>,
}

impl Legacy {
    fn start(pc: &Machine) -> Legacy {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::{accept_async, tungstenite::Message};
        let held = listen(&pc.address);
        let legacy = Legacy {
            port: Arc::new(Mutex::new(Some(held))),
            asked: Arc::default(),
        };
        let root = pc._home.path().join("projects").canonicalize().unwrap();
        let mut listener = pc.ep.of_version("0.0.1").bind().unwrap();
        let (port, asked) = (legacy.port.clone(), legacy.asked.clone());
        tokio::spawn(async move {
            while let Ok(stream) = listener.accept().await {
                let (port, asked, root) = (port.clone(), asked.clone(), root.clone());
                tokio::spawn(async move {
                    let Ok(mut ws) = accept_async(stream).await else {
                        return;
                    };
                    while let Some(Ok(Message::Text(text))) = ws.next().await {
                        let message: serde_json::Value = serde_json::from_str(&text).unwrap();
                        let answer = if let Some(action) = message.get("Settings") {
                            let mut held = port.lock().unwrap();
                            if action["action"] == "bind" {
                                let address = action["address"].as_str().map(str::to_owned);
                                asked.lock().unwrap().push(address.clone());
                                held.take();
                                *held = address.as_deref().map(listen);
                            }
                            let address = held
                                .as_ref()
                                .map(|port| port.local_addr().unwrap().to_string());
                            serde_json::json!({"Ok": {"address": address, "addresses": [],
                                "devices": [], "managed": true, "problem": null}})
                        } else if message["method"] == "hello" {
                            let welcome =
                                serde_json::json!({"protocol": PROTOCOL_VERSION, "root": root});
                            serde_json::json!({"id": message["id"], "result": welcome})
                        } else {
                            let refused = serde_json::json!({"code": "failedPrecondition",
                                "message": "A session is still running."});
                            serde_json::json!({"id": message["id"], "error": refused})
                        };
                        if ws.send(Message::text(answer.to_string())).await.is_err() {
                            return;
                        }
                    }
                });
            }
        });
        legacy
    }

    fn asked(&self) -> Vec<Option<String>> {
        self.asked.lock().unwrap().clone()
    }

    fn listening(&self) -> bool {
        self.port.lock().unwrap().is_some()
    }
}

// The engine of a new release waits while a legacy engine keeps the saved
// address. An explicit change of the owner takes it at once.
/// The ports that the kernel gives as the local port of a connection or of
/// a bind to port 0.
fn ephemeral_ports() -> std::ops::RangeInclusive<u16> {
    #[cfg(target_os = "linux")]
    let text = std::fs::read_to_string("/proc/sys/net/ipv4/ip_local_port_range").unwrap();
    #[cfg(target_os = "macos")]
    let text = String::from_utf8(
        Command::new("sysctl")
            .args([
                "-n",
                "net.inet.ip.portrange.first",
                "net.inet.ip.portrange.last",
            ])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap();
    let mut ports = text.split_whitespace().map(|port| port.parse().unwrap());
    ports.next().unwrap()..=ports.next().unwrap()
}

// A machine stops and starts to listen on its address, for example when a
// legacy engine gives it back after a failed change. Its port stays free in
// between: the kernel never gives it to a connection or to a bind to port 0
// of another test.
#[tokio::test]
async fn a_machine_listens_on_a_port_that_the_kernel_never_assigns() {
    let pc = Machine::start().await;
    let port: u16 = pc.address.rsplit_once(':').unwrap().1.parse().unwrap();
    let ephemeral = ephemeral_ports();
    assert!(
        !ephemeral.contains(&port),
        "The port {port} is one of the ephemeral ports {ephemeral:?}"
    );
}

async fn waiting_for_a_legacy_engine() -> (Machine, Legacy) {
    let mut pc = Machine::start().await;
    pc.server.take();
    let legacy = Legacy::start(&pc);
    pc.restart().await;
    let state = read(&pc.ep).await;
    assert!(state.retrying && state.address.is_none());
    (pc, legacy)
}

#[tokio::test]
async fn an_explicit_change_takes_the_address_of_a_legacy_engine() {
    let (pc, legacy) = waiting_for_a_legacy_engine().await;
    let address = Some(pc.address.clone());
    let state = access::settings(&pc.ep, Action::Bind { address })
        .await
        .unwrap();
    assert_eq!(state.address.as_ref(), Some(&pc.address));
    assert!(!state.retrying && state.problem.is_none());
    assert_eq!(legacy.asked(), [None]);
    assert!(!legacy.listening());
}

#[tokio::test]
async fn a_failed_change_gives_the_address_back_to_the_legacy_engine() {
    let (pc, legacy) = waiting_for_a_legacy_engine().await;
    // The change fails at its bind, after the legacy engine gave its
    // address up: another listener holds the new port on this computer.
    let busy = listen(&format!("127.0.0.1:{}", machine_port()));
    let address = Some(busy.local_addr().unwrap().to_string());
    assert!(
        access::settings(&pc.ep, Action::Bind { address })
            .await
            .is_err()
    );
    assert_eq!(legacy.asked(), [None, Some(pc.address.clone())]);
    assert!(legacy.listening());
    let state = read(&pc.ep).await;
    assert!(state.retrying && state.address.is_none());
    assert_eq!(state.preferred_address.as_ref(), Some(&pc.address));
}

#[tokio::test]
async fn a_secondary_retires_when_its_last_shell_exits_without_a_workbench() {
    let mut pc = Machine::start().await;
    let local = EngineClient::new(pc.ep.clone(), || panic!("engine is running"));
    let session = local.request(create_terminal()).await.unwrap();
    let (_, mut old) = upgrade(&mut pc, "1.10.0-d12").await;
    local
        .request(Request::KillSession(SessionRef {
            session: session["id"].as_str().unwrap().to_owned(),
        }))
        .await
        .unwrap();
    drop(local);
    retired(&mut old).await;
    assert_eq!(read(&pc.ep).await.address, Some(pc.address.clone()));
}

/// The engine of a newer release keeps a workspace in its recent list while
/// a terminal of an earlier engine runs in it, and forgets it after that
/// terminal ends (`docs/architecture/workspaces.md`, "Workspace", rule 11).
#[tokio::test]
async fn forget_waits_for_the_terminal_of_an_earlier_engine() {
    let mut pc = Machine::start().await;
    let earlier = EngineClient::new(pc.ep.clone(), || panic!("engine is running"));
    let session = earlier.request(create_terminal()).await.unwrap();
    let (_, _old) = upgrade(&mut pc, "1.10.0-d12").await;
    assert_eq!(read(&pc.ep).await.address, Some(pc.address.clone()));
    let current = EngineClient::new(pc.ep.clone(), || panic!("engine is running"));
    let forget = || Request::ForgetWorkspace(ForgetWorkspace { key: "demo".into() });
    let refused = current.request(forget()).await.unwrap_err();
    assert_eq!(refused.code, ErrorCode::FailedPrecondition);
    assert_eq!(refused.message, "A terminal of this workspace runs.");
    earlier
        .request(Request::KillSession(SessionRef {
            session: session["id"].as_str().unwrap().to_owned(),
        }))
        .await
        .unwrap();
    timeout(Duration::from_secs(6), async {
        while current.request(forget()).await.is_err() {
            sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .expect("the workspace goes after the terminal of the earlier engine ends");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_primary_takes_the_port_and_reaches_each_older_terminal_directly() {
    timeout(Duration::from_secs(35), async {
        let mut pc = Machine::start().await;
        let peer = Machine::start().await;
        exchange(&pc, &peer, true).await;
        pc.update(
            &peer,
            Permissions([Permission::Read, Permission::Terminal].into()),
        )
        .await;
        let first = peer.to(&pc);
        let session = |value: serde_json::Value| SessionRef {
            session: value["id"].as_str().unwrap().to_owned(),
        };
        let list = || Request::ListSessions(ListSessions::default());
        let old = session(first.request(create_terminal()).await.unwrap());
        let (old_ep, mut oldest) = upgrade(&mut pc, "1.9.0-d12").await;
        assert_eq!(read(&pc.ep).await.address, Some(pc.address.clone()));
        assert!(read(&old_ep).await.address.is_none());
        assert!(access::configured(
            &pc._home.path().join("config/settings.json")
        ));
        // The client of the other device connects again, to the new primary,
        // which lists the session of the earlier engine first.
        assert_eq!(
            across_handover(&first, list()).await.unwrap()[0]["id"],
            old.session
        );
        assert!(
            access::settings(&old_ep, Action::Bind { address: None })
                .await
                .is_err()
        );
        let second = peer.to(&pc);
        let middle = session(second.request(create_terminal()).await.unwrap());
        let (_, mut previous) = upgrade(&mut pc, "1.10.0-d12").await;
        assert_eq!(read(&pc.ep).await.address, Some(pc.address.clone()));
        let latest = peer.to(&pc);
        let (send, mut stream) = tokio::sync::mpsc::unbounded_channel();
        latest.stream(move |event: Vec<u8>| {
            let _ = send.send(event);
        });
        let newest = session(latest.request(create_terminal()).await.unwrap());
        let live = latest.request(list()).await.unwrap();
        let ids: Vec<_> = live
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["id"].as_str().unwrap())
            .collect();
        assert_eq!(
            ids,
            [
                old.session.as_str(),
                middle.session.as_str(),
                newest.session.as_str()
            ]
        );
        // The primary names the release of each earlier engine, and none
        // for its own session.
        let releases: Vec<_> = live
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.get("engineVersion").and_then(|release| release.as_str()))
            .collect();
        assert_eq!(
            releases,
            [
                old_ep.name().strip_prefix("engine-"),
                Some("1.9.0-d12"),
                None
            ]
        );
        latest.request(Request::KillSession(middle)).await.unwrap();
        retired(&mut previous).await;
        latest
            .request(Request::AttachSession(old.clone().into()))
            .await
            .unwrap();
        loop {
            let frame = stream.recv().await.unwrap();
            latest.ack(frame.len());
            if frame.first() == Some(&1) {
                assert_eq!(&frame[1..17], old.session.as_bytes());
                break;
            }
        }
        latest
            .request(Request::ResizeSession(vvorkflow_protocol::ResizeSession {
                session: old.session.clone(),
                columns: 92,
                rows: 32,
                pixels: None,
            }))
            .await
            .unwrap();
        assert_eq!(latest.request(list()).await.unwrap()[0]["columns"], 92);
        use base64::Engine as _;
        latest
            .request(Request::WriteSession(vvorkflow_protocol::WriteSession {
                session: old.session.clone(),
                data: base64::engine::general_purpose::STANDARD.encode(b"echo vvprimary\r"),
            }))
            .await
            .unwrap();
        let mut output = Vec::new();
        while !String::from_utf8_lossy(&output).contains("vvprimary") {
            let frame = stream.recv().await.unwrap();
            latest.ack(frame.len());
            if let Some(vvorkflow_protocol::Frame::Output { session, bytes, .. }) =
                vvorkflow_protocol::Frame::decode(&frame)
            {
                assert_eq!(session, old.session);
                output.extend_from_slice(bytes);
            }
        }
        latest
            .request(Request::DetachSession(old.clone()))
            .await
            .unwrap();
        // The first client connected again after each handover. Turning
        // access off on the third release must also end its connection.
        assert_eq!(
            across_handover(&first, list()).await.unwrap()[0]["id"],
            old.session
        );
        pc.toggle(false).await;
        timeout(Duration::from_secs(3), async {
            while first.request(list()).await.is_ok() {
                sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("switching off closes old connections");
        pc.toggle(true).await;
        assert_eq!(
            peer.to(&pc)
                .request(list())
                .await
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            2
        );
        pc.update(&peer, Permissions([Permission::Read].into()))
            .await;
        let limited = peer.to(&pc);
        assert_eq!(
            limited.request(list()).await.unwrap_err().code,
            ErrorCode::PermissionDenied
        );
        assert_eq!(
            limited
                .request(Request::KillSession(old.clone()))
                .await
                .unwrap_err()
                .code,
            ErrorCode::PermissionDenied
        );
        let local =
            vvorkflow_server::EngineRouter::new(pc.ep.clone(), || panic!("engine is running"));
        local.request(Request::KillSession(old)).await.unwrap();
        retired(&mut oldest).await;
        assert_eq!(
            local.request(list()).await.unwrap()[0]["id"],
            newest.session
        );
        local.request(Request::KillSession(newest)).await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn symmetric_pairing_needs_both_approvals_and_preserves_sessions() {
    timeout(Duration::from_secs(30), async {
        let a = Machine::start().await;
        let mut b = Machine::start().await;
        let local = EngineClient::new(a.ep.clone(), || panic!("engine is running"));
        let created = local
            .request(Request::CreateSession(CreateSession {
                columns: 80,
                rows: 24,
                workspace: Some("demo".into()),
                profile: None,
                worktree: None,
            }))
            .await
            .unwrap();
        let session = created["id"].as_str().unwrap();
        let (closed, _, _) = review();
        assert!(
            access::pair(&a.ep, "closed".into(), &b.address, closed)
                .await
                .is_err()
        );
        exchange(&a, &b, false).await;
        exchange(&a, &b, true).await;
        // The initiator only shared reads. The receiver only shared mail.
        let client = b.to(&a);
        assert_eq!(
            client.request(hello()).await.unwrap()["permissions"],
            serde_json::json!(["files.read"])
        );
        client
            .request(Request::ListProjects(ListProjects {}))
            .await
            .unwrap();
        assert!(a.to(&b).request(hello()).await.is_err());
        assert_eq!(a.update(&b, Permissions::default()).await.devices.len(), 1);
        assert!(client.request(hello()).await.is_err());
        b.update(&a, Permissions([Permission::Read].into())).await;
        let reverse = a.to(&b);
        reverse.request(hello()).await.unwrap();
        b.toggle(false).await;
        assert!(reverse.request(hello()).await.is_err());
        b.restart().await;
        assert!(read(&b.ep).await.address.is_none());
        let (off, _, _) = review();
        assert!(
            access::pair(&b.ep, "off".into(), &a.address, off)
                .await
                .is_err()
        );
        b.toggle(true).await;
        b.restart().await;
        assert_eq!(read(&b.ep).await.address.as_ref(), Some(&b.address));
        a.to(&b).request(hello()).await.unwrap();
        a.forget(&b).await;
        b.forget(&a).await;
        assert!(a.to(&b).request(hello()).await.is_err());
        exchange(&b, &a, true).await;
        a.to(&b).request(hello()).await.unwrap();
        assert!(b.to(&a).request(hello()).await.is_err());
        a.toggle(false).await;
        local
            .request(Request::KillSession(SessionRef {
                session: session.into(),
            }))
            .await
            .unwrap();
        b.toggle(false).await;
    })
    .await
    .expect("Pairing did not finish");
}

impl Machine {
    async fn register(&self, workspace: &str) -> (EngineClient, String) {
        use base64::Engine as _;
        use vvorkflow_protocol::WriteSession;
        let client = EngineClient::new(self.ep.clone(), || panic!("engine already running"));
        let session = client
            .request(Request::CreateSession(CreateSession {
                columns: 120,
                rows: 24,
                worktree: None,
                workspace: Some(workspace.to_string()),
                profile: None,
            }))
            .await
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(
            std::fs::read_to_string(self.ep.folder().join("mail-cli"))
                .unwrap()
                .trim(),
            env!("CARGO_BIN_EXE_vvorkflow-server")
        );
        let native = uuid::Uuid::new_v4();
        let event = serde_json::json!({"hook_event_name":"SessionStart","session_id":native});
        // A bare terminal must not impersonate even its only agent. Claude
        // supplies the same session ID to the hook and the tool process.
        let script = format!(
            "printf '%s' '{event}' | vv agent hook claude && ! vv agent whoami && CLAUDE_CODE_SESSION_ID={native} vv agent whoami > me.tmp && mv me.tmp me.json\r"
        );
        client
            .request(Request::WriteSession(WriteSession {
                session: session.clone(),
                data: base64::engine::general_purpose::STANDARD.encode(script),
            }))
            .await
            .unwrap();
        let result = self.ep.folder().parent().unwrap().join("projects/me.json");
        while !result.exists() {
            sleep(Duration::from_millis(20)).await;
        }
        let me: serde_json::Value =
            serde_json::from_slice(&std::fs::read(result).unwrap()).unwrap();
        assert_eq!(me["terminal"], session);
        assert_eq!(me["workspace"], workspace);
        assert_eq!(me["agent"], "claude");
        (client, session)
    }
}

#[tokio::test]
async fn pairing_configures_one_mail_link_and_both_owners_can_stop_it() {
    timeout(Duration::from_secs(25), async {
        let a = Machine::start().await;
        let b = Machine::start().await;
        exchange(&a, &b, true).await;
        let (left, right) = tokio::join!(a.register("development"), b.register("review"));
        let runs = || Request::ReadMail(vvorkflow_protocol::ReadMail {});
        for client in [&left.0, &right.0] {
            while client.request(runs()).await.unwrap()["runs"]
                .as_array()
                .unwrap()
                .is_empty()
            {
                sleep(Duration::from_millis(20)).await;
            }
        }
        assert!(read(&a.ep).await.mail.unwrap().connected.is_empty());
        a.update(&b, Permissions([Permission::Mail].into())).await;
        for (machine, other) in [(&a, &b), (&b, &a)] {
            let expected = vec![format!("wss://{}", other.address)];
            while read(&machine.ep).await.mail.unwrap().connected != expected {
                sleep(Duration::from_millis(20)).await;
            }
        }
        // The runs of the peer come after its link shows as connected: wait
        // for them, within the time limit of the test.
        for client in [&left.0, &right.0] {
            let count = || async {
                client.request(runs()).await.unwrap()["runs"]
                    .as_array()
                    .unwrap()
                    .len()
            };
            while count().await < 2 {
                sleep(Duration::from_millis(20)).await;
            }
            assert_eq!(count().await, 2);
        }
        b.update(&a, Permissions::default()).await;
        assert!(read(&b.ep).await.mail.unwrap().connected.is_empty());
        while !read(&a.ep).await.mail.unwrap().connected.is_empty() {
            sleep(Duration::from_millis(20)).await;
        }
        b.update(&a, Permissions([Permission::Mail].into())).await;
        while read(&a.ep).await.mail.unwrap().connected.is_empty() {
            sleep(Duration::from_millis(20)).await;
        }
        a.toggle(false).await;
        vvorkflow_server::configure_connections(
            &a.ep,
            vec![(
                format!("wss://{}", b.address),
                vvorkflow_server::Credential::Direct(b.device.certificate().to_owned()),
            )],
        )
        .await
        .unwrap();
        assert!(read(&a.ep).await.mail.unwrap().connected.is_empty());
        while !read(&b.ep).await.mail.unwrap().connected.is_empty() {
            sleep(Duration::from_millis(20)).await;
        }
        for (client, session) in [left, right] {
            client
                .request(Request::KillSession(SessionRef { session }))
                .await
                .unwrap();
        }
    })
    .await
    .expect("Mail link did not settle");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_workspace_client_has_no_return_route_and_needs_explicit_pc_access() {
    timeout(Duration::from_secs(15), async {
        let pc = Machine::start().await;
        let device = Device::generate().unwrap();
        let dest: vvorkflow_server::DirectAddress = pc.address.parse().unwrap();
        let connect = || {
            EngineClient::direct(
                DirectClient::new(&device, dest.clone(), pc.device.certificate()).unwrap(),
            )
        };
        for read_access in [false, true] {
            let (host, code, approve) = review();
            let ep = pc.ep.clone();
            let task = tokio::spawn(async move { access::receive(&ep, host).await });
            while !read(&pc.ep).await.waiting {
                tokio::task::yield_now().await;
            }
            let mut pair = vvorkflow_server::Pair::client(&device, dest.clone())
                .await
                .unwrap();
            let prompt = code.await.unwrap();
            assert!(prompt.client_only);
            assert_eq!(prompt.code, pair.prompt.code);
            assert_eq!(pair.peer, pc.device.certificate());
            let grant = if read_access {
                Permission::Read
            } else {
                Permission::Admin
            };
            approve.send(Permissions([grant].into())).unwrap();
            pair.review(async { Ok(()) }).await.unwrap();
            if read_access {
                pair.ready().await.unwrap();
                pair.saved().await.unwrap();
                task.await.unwrap().unwrap();
            } else {
                assert!(pair.ready().await.is_err());
                assert!(task.await.unwrap().is_err());
                assert!(read(&pc.ep).await.devices.is_empty());
                assert!(connect().request(hello()).await.is_err());
            }
        }
        let client = connect();
        let peer = read(&pc.ep).await.devices.pop().unwrap();
        assert_eq!(peer.address, None);
        assert!(peer.client_only);
        assert_eq!(peer.id, device.fingerprint().unwrap());
        client
            .request(Request::ListProjects(ListProjects {}))
            .await
            .unwrap();
        assert!(
            client
                .request(Request::ListSessions(
                    vvorkflow_protocol::ListSessions::default()
                ))
                .await
                .is_err()
        );
        assert!(
            access::settings(
                &pc.ep,
                Action::Update {
                    id: peer.id.clone(),
                    permissions: Permissions([Permission::Read, Permission::Admin].into())
                }
            )
            .await
            .is_err()
        );
        access::settings(&pc.ep, Action::Forget { id: peer.id })
            .await
            .unwrap();
        assert!(client.request(hello()).await.is_err());
        assert!(connect().request(hello()).await.is_err());
    })
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workspace_watches_share_definitions_and_keep_access_checks() {
    use vvorkflow_protocol::{OpenWorkspace, WorkspaceSettings, WriteWorkspace};
    timeout(Duration::from_secs(30), async {
        let host = Machine::start().await;
        let guest = Machine::start().await;
        exchange(&host, &guest, true).await;
        let root = host._home.path().join("projects").canonicalize().unwrap();
        let file = root.join("shared.vvorkflow-workspace");
        let path = file.to_str().unwrap().to_owned();
        let one = root.join("one");
        let two = root.join("two");
        std::fs::create_dir(&one).unwrap();
        std::fs::create_dir(&two).unwrap();
        std::fs::write(&file, r#"{"projects":[{"path":"one"}]}"#).unwrap();
        let local = EngineClient::new(host.ep.clone(), || panic!("engine stopped"));
        let open = |watch| {
            Request::OpenWorkspace(OpenWorkspace {
                approve: None,
                path: path.clone(),
                watch,
                picked_folder_version: None,
            })
        };
        let save = |expected_version| {
            Request::WriteWorkspace(WriteWorkspace {
                path: path.clone(),
                expected_version,
                projects: vec![two.to_string_lossy().into_owned()],
                settings: WorkspaceSettings {
                    terminal_profile: Some("sh".to_owned()),
                    ..WorkspaceSettings::default()
                },
            })
        };
        let reader = guest.to(&host);
        let first = reader.request(open(Some(true))).await.unwrap();
        let original = first["version"].as_str().unwrap().to_owned();
        assert_eq!(
            reader
                .request(save(Some(original.clone())))
                .await
                .unwrap_err()
                .code,
            ErrorCode::PermissionDenied
        );
        let outside = host._home.path().join("private.vvorkflow-workspace");
        std::fs::write(&outside, "{}").unwrap();
        assert_eq!(
            reader
                .request(Request::OpenWorkspace(OpenWorkspace {
                    approve: None,
                    path: outside.to_string_lossy().into_owned(),
                    watch: Some(true),
                    picked_folder_version: None,
                }))
                .await
                .unwrap_err()
                .code,
            ErrorCode::PermissionDenied
        );
        host.update(
            &guest,
            Permissions([Permission::Read, Permission::Write].into()),
        )
        .await;
        let remote = guest.to(&host);
        let subscribe = |client: &EngineClient| {
            let (send, stream) = tokio::sync::mpsc::unbounded_channel();
            client.stream(move |bytes: Vec<u8>| {
                let event: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                if event["event"] == "workspace.changed" {
                    let _ = send.send(bytes.len());
                }
            });
            stream
        };
        let mut a = subscribe(&local);
        let mut b = subscribe(&remote);
        // The legacy save on this connection must use the last explicit open.
        local.request(open(None)).await.unwrap();
        for client in [&local, &remote] {
            let view = client.request(open(Some(true))).await.unwrap();
            assert_eq!(view, first);
            assert!(view["state"].is_null());
        }
        remote.request(save(Some(original.clone()))).await.unwrap();
        local.ack(a.recv().await.unwrap());
        remote.ack(b.recv().await.unwrap());
        assert_eq!(
            local.request(save(None)).await.unwrap_err().code,
            ErrorCode::Conflict
        );
        assert_eq!(
            remote.request(save(Some(original))).await.unwrap_err().code,
            ErrorCode::Conflict
        );
        let latest = local.request(open(Some(true))).await.unwrap();
        assert_eq!(latest["projects"], serde_json::json!([two]));
        assert_eq!(latest["settings"]["terminalProfile"], "sh");
        assert_eq!(remote.request(open(Some(true))).await.unwrap(), latest);
        std::fs::write(&file, "{").unwrap();
        remote.ack(b.recv().await.unwrap());
        assert_eq!(
            remote.request(open(Some(true))).await.unwrap_err().code,
            ErrorCode::InvalidArgument
        );
        let replacement = root.join("replacement");
        std::fs::write(&replacement, "{}").unwrap();
        std::fs::rename(&replacement, &file).unwrap();
        remote.ack(b.recv().await.unwrap());
        assert_eq!(
            remote.request(open(Some(true))).await.unwrap()["projects"],
            serde_json::json!([])
        );
        std::fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(&outside, &file).unwrap();
        assert_eq!(
            remote.request(open(Some(true))).await.unwrap_err().code,
            ErrorCode::PermissionDenied
        );
        assert!(
            remote
                .request(save(Some(latest["version"].as_str().unwrap().to_owned())))
                .await
                .is_err()
        );
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "{}");
    })
    .await
    .expect("Both clients receive workspace changes");
}

/// A disposable loopback PC for the Android WebView test. This test is driven
/// by e2e-app/android.test.ts. It never uses the desktop owner's live engine.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a dedicated Android emulator and the WebView test driver"]
async fn android_pc_fixture() {
    use std::io::{self, Write};
    let pc = if let Some(bundle) = std::env::var_os("VVORKFLOW_ANDROID_PC_BUNDLE") {
        let bundle = PathBuf::from(bundle);
        assert!(
            bundle.is_absolute(),
            "Supply the absolute path to the preview app."
        );
        let program = bundle.join("Contents/MacOS/vvorkflow-server");
        assert!(program.is_file(), "Missing preview engine.");
        Machine::start_with(program, "vvorkflow-preview").await
    } else {
        Machine::start().await
    };
    let root = pc._home.path().join("projects");
    let project = root.join("sample");
    std::fs::create_dir_all(project.join("src")).unwrap();
    std::fs::create_dir_all(root.join("another")).unwrap();
    std::fs::write(project.join("src/main.ts"), "const value = 1\r\n").unwrap();
    std::fs::write(project.join("README.md"), "# Workflow\n").unwrap();
    std::fs::write(project.join("program.sh"), "#!/bin/sh\n").unwrap();
    let private = pc._home.path().join("private-project");
    std::fs::create_dir(&private).unwrap();
    let local = EngineClient::new(pc.ep.clone(), || panic!("PC engine stopped"));
    let path = |p: &Path| p.to_string_lossy().into_owned();
    std::fs::create_dir(project.join(".vvorkflow")).unwrap();
    std::fs::write(
        project.join(".vvorkflow/settings.json"),
        r#"{"terminalProfile":"vvorkflow/plugin/test-only"}"#,
    )
    .unwrap();
    // The engine resolves aliases such as /tmp on macOS. Use the same
    // keys that the desktop receives instead of the caller's spelling.
    let workspace = local
        .request(Request::OpenWorkspace(vvorkflow_protocol::OpenWorkspace {
            approve: None,
            watch: None,
            path: path(&project),
            picked_folder_version: None,
        }))
        .await
        .unwrap();
    let repo = local
        .request(Request::OpenFolder(vvorkflow_protocol::OpenFolder {
            path: path(&project),
        }))
        .await
        .unwrap();
    // An existing shell belongs to this project, never to the multi-project
    // workspace that also contains it.
    let desktop = local
        .request(Request::CreateSession(CreateSession {
            workspace: Some(workspace["key"].as_str().unwrap().to_owned()),
            worktree: Some(repo["worktrees"][0]["path"].as_str().unwrap().to_owned()),
            columns: 80,
            rows: 24,
            profile: None,
        }))
        .await
        .unwrap();
    let session = desktop["id"].as_str().unwrap().to_owned();
    local
        .request(Request::WriteSession(vvorkflow_protocol::WriteSession {
            session: session.clone(),
            data: base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                b"export VV_ORIGIN=desktop\r",
            ),
        }))
        .await
        .unwrap();
    local
        .request(Request::WriteWorkspace(
            vvorkflow_protocol::WriteWorkspace {
                expected_version: None,
                path: path(&root.join("group.vvorkflow-workspace")),
                projects: vec![path(&project), path(&private), path(&root.join("another"))],
                settings: Default::default(),
            },
        ))
        .await
        .unwrap();
    local
        .request(Request::OpenWorkspace(vvorkflow_protocol::OpenWorkspace {
            approve: None,
            watch: None,
            path: path(&private),
            picked_folder_version: None,
        }))
        .await
        .unwrap();
    let (host, code, approve) = review();
    let ep = pc.ep.clone();
    let task = tokio::spawn(async move { access::receive(&ep, host).await });
    while !read(&pc.ep).await.waiting {
        tokio::task::yield_now().await;
    }
    let port = pc.address.parse::<std::net::SocketAddr>().unwrap().port();
    println!(
        "ANDROID_PC {}",
        serde_json::json!({"port":port,"project":project})
    );
    io::stdout().flush().unwrap();
    let prompt = code.await.unwrap();
    assert!(prompt.client_only);
    println!("ANDROID_CODE {}", prompt.code);
    io::stdout().flush().unwrap();
    let mut reply = String::new();
    io::stdin().read_line(&mut reply).unwrap();
    assert_eq!(reply.trim(), prompt.code);
    approve
        .send(Permissions(
            [Permission::Read, Permission::Write, Permission::Terminal].into(),
        ))
        .unwrap();
    task.await.unwrap().unwrap();
    println!("ANDROID_CONNECTED");
    io::stdout().flush().unwrap();
    loop {
        reply.clear();
        io::stdin().read_line(&mut reply).unwrap();
        match reply.trim() {
            "end-desktop" => {
                local
                    .request(Request::KillSession(SessionRef {
                        session: session.clone(),
                    }))
                    .await
                    .unwrap();
                println!("ANDROID_DESKTOP_ENDED");
            }
            "pause" => {
                pc.toggle(false).await;
                println!("ANDROID_PAUSED");
            }
            "resume" => {
                pc.toggle(true).await;
                println!("ANDROID_RESUMED");
            }
            "read-only" => {
                let peer = read(&pc.ep).await.devices.pop().unwrap();
                access::settings(
                    &pc.ep,
                    Action::Update {
                        id: peer.id,
                        permissions: Permissions([Permission::Read].into()),
                    },
                )
                .await
                .unwrap();
                println!("ANDROID_READ_ONLY");
            }
            "done" => break,
            _ => panic!("expected a PC test command"),
        }
        io::stdout().flush().unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn even_an_administrator_cannot_use_the_display_store_of_a_paired_engine() {
    use vvorkflow_protocol::{
        DisplayScope, DisplaySlice, DisplayVersion, InvalidateDisplay, PublishDisplay, ReadDisplay,
    };
    let pc = Machine::start().await;
    let peer = Machine::start().await;
    exchange(&pc, &peer, true).await;
    pc.update(
        &peer,
        Permissions(
            [
                Permission::Read,
                Permission::Write,
                Permission::Terminal,
                Permission::Admin,
                Permission::Mail,
            ]
            .into(),
        ),
    )
    .await;
    let client = peer.to(&pc);
    let local = vvorkflow_server::EngineRouter::new(pc.ep.clone(), || panic!("engine is running"));
    let read = Request::ReadDisplay(ReadDisplay {
        sources: vec!["saved".into()],
        view: None,
    });
    let empty = local.request(read.clone()).await.unwrap();
    let at: DisplayVersion = serde_json::from_value(
        local
            .request(Request::PublishDisplay(PublishDisplay {
                at: serde_json::from_value(empty["version"].clone()).unwrap(),
                engine: Some("saved".into()),
                value: DisplaySlice::Workspaces(vec![vvorkflow_protocol::DisplayWorkspace {
                    key: "private".into(),
                    name: "Private workspace".into(),
                    file: None,
                    drafts: None,
                    terminals: None,
                }]),
            }))
            .await
            .unwrap(),
    )
    .unwrap();
    let before = local.request(read.clone()).await.unwrap();
    for request in [
        read.clone(),
        Request::PublishDisplay(PublishDisplay {
            at: at.clone(),
            engine: Some("saved".into()),
            value: DisplaySlice::Workspaces(vec![]),
        }),
        Request::InvalidateDisplay(InvalidateDisplay {
            at,
            scope: DisplayScope::Peers,
        }),
    ] {
        assert_eq!(
            client.request(request).await.unwrap_err().code,
            ErrorCode::PermissionDenied
        );
    }
    assert_eq!(local.request(read).await.unwrap(), before);
    client
        .request(Request::ListProjects(ListProjects {}))
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_primary_starts_with_an_empty_display_store() {
    use vvorkflow_protocol::{DisplaySlice, PublishDisplay, ReadDisplay};
    let mut pc = Machine::start().await;
    let workbench = |pc: &Machine| {
        vvorkflow_server::EngineRouter::new(pc.ep.clone(), || panic!("engine is running"))
    };
    let old = workbench(&pc);
    let (events, mut received) = tokio::sync::mpsc::unbounded_channel();
    old.stream(move |bytes: Vec<u8>| {
        if let Ok(vvorkflow_protocol::Event::EngineRetired(_)) = serde_json::from_slice(&bytes) {
            let _ = events.send(());
        }
    });
    let read = Request::ReadDisplay(ReadDisplay::default());
    let before = old.request(read.clone()).await.unwrap();
    let publish = Request::PublishDisplay(PublishDisplay {
        at: serde_json::from_value(before["version"].clone()).unwrap(),
        engine: None,
        value: DisplaySlice::Workspaces(vec![]),
    });
    old.request(publish.clone()).await.unwrap();
    // Keep the earlier engine alive while its workbench loses access.
    old.request(create_terminal()).await.unwrap();
    let (_, _previous) = upgrade(&mut pc, "1.9.0-d12").await;
    assert_eq!(
        old.request(read.clone()).await.unwrap_err().code,
        ErrorCode::FailedPrecondition
    );
    timeout(Duration::from_secs(5), received.recv())
        .await
        .unwrap()
        .unwrap();
    let new = workbench(&pc);
    let after = new.request(read).await.unwrap();
    assert_ne!(before["version"]["epoch"], after["version"]["epoch"]);
    assert_eq!(after["entries"], serde_json::json!([]));
    assert_eq!(
        new.request(publish).await.unwrap_err().code,
        ErrorCode::Conflict
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn resume_filters_the_workspace_before_reading_repositories_and_sessions() {
    use serde_json::{Value, json};
    let host = Machine::start().await;
    let guest = Machine::start().await;
    exchange(&host, &guest, true).await;
    host.update(&guest, Permissions([Permission::Read].into()))
        .await;
    let root = host._home.path().join("projects").canonicalize().unwrap();
    let file = root.join("shared.vvorkflow-workspace");
    std::fs::create_dir(root.join("shown")).unwrap();
    // The same git as the engine: on macOS, the first run of `/usr/bin/git`
    // finds the developer tools, which can take longer than the engine waits
    // for a repository before it answers `deferred`.
    let git = |args: &[&str]| {
        let output = Command::new("git")
            .current_dir(root.join("shown"))
            .env("PATH", PROGRAMS)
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
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(&["init", "-q"]);
    git(&["commit", "-qm", "start", "--allow-empty"]);
    git(&["worktree", "add", "-q", "--detach", "../sibling"]);
    git(&[
        "worktree",
        "add",
        "-q",
        "-b",
        "confidential-topic",
        "../../private-tree",
    ]);
    std::fs::create_dir(root.parent().unwrap().join("outside")).unwrap();
    std::fs::write(
        &file,
        r#"{"projects":[{"path":"../outside"},{"path":"shown"}]}"#,
    )
    .unwrap();
    let request = |target: Value| {
        serde_json::from_value(json!({"method":"workspace.resume", "params":{"target":target}}))
            .unwrap()
    };
    let remote = guest.to(&host);
    let answer = remote
        .request(request(json!({"kind":"path","path":file})))
        .await
        .unwrap();
    let opened = &answer["opened"];
    assert_eq!(opened["workspace"]["projects"], json!([root.join("shown")]));
    assert!(opened["workspace"]["version"].is_null());
    assert!(opened["workspace"]["state"].is_null());
    assert_eq!(opened["projects"]["entries"].as_array().unwrap().len(), 1);
    let entry = &opened["projects"]["entries"][0];
    let trees = entry["value"]["worktrees"]
        .as_array()
        .unwrap_or_else(|| panic!("The engine did not read the repository: {entry}"));
    assert_eq!(trees.len(), 2);
    assert!(
        trees
            .iter()
            .any(|t| t["path"] == json!(root.join("sibling")))
    );
    for hidden in ["outside", "private-tree", "confidential-topic"] {
        assert!(!answer.to_string().contains(hidden));
    }
    assert_eq!(answer["sessions"]["error"]["code"], "permissionDenied");
    let denied = remote
        .request(request(
            json!({"kind":"path","path":root.parent().unwrap().join("outside"),"approve":true}),
        ))
        .await
        .unwrap_err();
    assert_eq!(denied.code, ErrorCode::PermissionDenied);
}
