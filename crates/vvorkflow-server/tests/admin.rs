//! A managed engine with its own home, runtime and device files. Never use
//! the OS credential store of a developer.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

const SERVER: &str = env!("CARGO_BIN_EXE_vvorkflow-server");

fn cli(home: &Path) -> Command {
    let mut command = Command::new(SERVER);
    command
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", home)
        .env("XDG_RUNTIME_DIR", home)
        .env("VVORKFLOW_ROOT", home.join("projects"))
        .stdin(Stdio::null());
    command
}

fn success(output: Output) -> String {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

struct Server(Child);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn a_server_command_never_runs_through_the_agent_name_or_confirms_from_a_pipe() {
    let folder = tempfile::Builder::new()
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in("/tmp")
        .unwrap();
    let home = folder.path();
    let vv = home.join("vv");
    std::os::unix::fs::symlink(SERVER, &vv).unwrap();
    for group in [
        "device",
        "remote",
        "devices",
        "workspaces",
        "pair",
        "service",
        "update",
        "--service",
    ] {
        let output = Command::new(&vv)
            .env_clear()
            .env("HOME", home)
            .arg(group)
            .output()
            .unwrap();
        assert!(!output.status.success());
        assert!(String::from_utf8_lossy(&output.stderr).contains("Unknown command"));
    }
    for args in [
        &["pair", "allow", "--grant", "files.read"][..],
        &["pair", "allow", "--preset", "full"],
        &[
            "pair",
            "connect",
            "pc",
            "wss://127.0.0.1:7879",
            "--preset",
            "read",
        ],
        &[
            "pair",
            "connect",
            "pc",
            "wss://127.0.0.1:7879",
            "--grant",
            "none",
        ],
        &["remote", "on"],
        &["workspaces", "reset"],
    ] {
        let output = cli(home).args(args).output().unwrap();
        assert!(!output.status.success());
        assert!(String::from_utf8_lossy(&output.stderr).contains("interactive terminal"));
    }
    assert_eq!(std::fs::read_dir(home).unwrap().count(), 1);
}

#[test]
fn only_the_right_profile_can_change_the_listener_and_its_trust_survives() {
    let folder = tempfile::Builder::new()
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in("/tmp")
        .unwrap();
    let home = folder.path();
    let config = home.join(if cfg!(target_os = "macos") {
        "Library/Application Support"
    } else {
        ".config"
    });
    let settings = config.join("io.github.vulpes-facility.vvorkflow/settings.json");
    let trust = config
        .join(vvorkflow_server::PROFILE_DIR)
        .join("direct/trusted.json");
    let other = home.join("other");
    std::fs::create_dir(home.join("projects")).unwrap();
    std::fs::create_dir(&other).unwrap();
    let run = |args: &[&str]| cli(home).args(args).output().unwrap();
    assert!(!run(&["remote", "status"]).status.success());
    let _server = Server(
        cli(home)
            .arg("--app-settings")
            .arg(&settings)
            .spawn()
            .unwrap(),
    );
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        let status = run(&["remote", "status"]);
        if status.status.success() {
            let status = success(status);
            assert!(status.contains(vvorkflow_server::ENGINE_VERSION));
            assert!(status.contains(&format!(
                "Protocol: {}",
                vvorkflow_protocol::PROTOCOL_VERSION
            )));
            assert!(status.contains("Remote connections: off"));
            break;
        }
        assert!(Instant::now() < until, "{status:?}");
        std::thread::sleep(Duration::from_millis(30));
    }
    // The calling binary can have another release. It must find this
    // primary by its profile even though its own endpoint is absent.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let local = vvorkflow_server::Endpoint::in_folder(home.join(vvorkflow_server::PROFILE_DIR));
    let earlier = local.of_version("0.0.1");
    let root = vvorkflow_engine::RealPath::resolve(home.join("projects")).unwrap();
    let probe = |settings: &Path| {
        runtime.block_on(vvorkflow_server::access::managed(&earlier, &root, settings))
    };
    assert_eq!(probe(&settings).unwrap().0.name(), local.name());
    assert!(probe(&other.join("settings.json")).is_err());
    let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = socket.local_addr().unwrap().to_string();
    let on = ["remote", "on", "--address", &address];
    assert!(!run(&on).status.success());
    drop(socket);
    for (key, value) in [
        ("VVORKFLOW_ROOT", other.as_path()),
        ("VVORKFLOW_DIRECT_ADDR", Path::new("127.0.0.1:7879")),
    ] {
        assert!(
            !cli(home)
                .env(key, value)
                .args(on)
                .output()
                .unwrap()
                .status
                .success()
        );
    }
    assert!(!trust.exists());
    assert!(success(run(&on)).contains(&address));
    assert_eq!(std::fs::read_to_string(&trust).unwrap().trim(), "[]");
    success(run(&["remote", "off"]));
    let peer = vvorkflow_server::Device::generate().unwrap();
    let id = peer.fingerprint().unwrap();
    let entries = serde_json::json!([{"certificate":peer.certificate(),"name":"box\nterminal","permissions":["files.read"],"address":"127.0.0.1:7879"}]);
    std::fs::write(&trust, entries.to_string()).unwrap();
    success(run(&on));
    let devices = success(run(&["devices", "list"]));
    assert_eq!(devices.lines().count(), 1);
    assert!(devices.contains(&id));
    assert!(devices.contains("files.read"));
    success(run(&["devices", "address", &id, "LocalHost:7880"]));
    success(run(&["remote", "off"]));
    success(run(&on));
    let devices = success(run(&["devices", "list"]));
    assert!(devices.contains("localhost:7880"));
    assert!(devices.contains(&id));
    assert!(devices.contains("files.read"));
    success(run(&["devices", "grant", &id, "terminal"]));
    let devices = success(run(&["devices", "list"]));
    assert!(devices.contains(r#""terminal""#));
    assert!(!devices.contains("files.read"));
    success(run(&["devices", "forget", &id]));
    assert!(success(run(&["devices", "list"])).is_empty());
    success(run(&["remote", "off"]));
}

#[cfg(target_os = "linux")]
#[test]
fn update_commands_are_explicit_and_separate_from_service_actions() {
    let folder = tempfile::tempdir().unwrap();
    let help = success(
        cli(folder.path())
            .args(["update", "--help"])
            .output()
            .unwrap(),
    );
    assert!(help.contains("update check|apply"));
    assert!(help.contains("update auto on|off|status"));
    for args in [
        &["service", "check"][..],
        &["update", "install"],
        &["update", "apply", "--force"],
        &["update", "auto"],
        &["update", "auto", "apply"],
        &["update", "auto", "on", "--force"],
        &["service", "auto", "on"],
    ] {
        assert!(
            !cli(folder.path())
                .args(args)
                .output()
                .unwrap()
                .status
                .success()
        );
    }
    assert!(!folder.path().join(".config/vvorkflow").exists());
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn service_term_interrupts_a_pairing_and_closes_its_own_shell() {
    service_term(false).await;
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn service_term_during_handover_does_not_wait_for_the_new_owner() {
    service_term(true).await;
}

#[cfg(target_os = "linux")]
async fn service_term(handover: bool) {
    use vvorkflow_protocol::{CreateSession, Request};
    use vvorkflow_server::{
        Endpoint, EngineClient,
        access::{self, Action},
    };
    // The CLI refuses root. These subprocesses need an ordinary user.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let folder = tempfile::Builder::new()
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in("/tmp")
        .unwrap();
    let home = folder.path();
    std::fs::create_dir(home.join("projects")).unwrap();
    let settings = home.join(".config/io.github.vulpes-facility.vvorkflow/settings.json");
    let endpoint = Endpoint::in_folder(home.join("vvorkflow"));
    let start = || {
        let mut command = cli(home);
        command
            .arg("--service")
            .arg("--app-settings")
            .arg(&settings);
        command
    };
    let mut server = Server(start().spawn().unwrap());
    let limit = Instant::now() + Duration::from_secs(10);
    while access::settings(&endpoint, Action::Read).await.is_err() {
        assert!(Instant::now() < limit);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(start().output().unwrap().status.code(), Some(73));
    let client = EngineClient::of_user(endpoint.clone());
    client
        .request(Request::CreateSession(CreateSession {
            columns: 80,
            rows: 24,
            workspace: None,
            profile: None,
            worktree: None,
        }))
        .await
        .unwrap();
    let bind = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = bind.local_addr().unwrap().to_string();
    drop(bind);
    access::settings(
        &endpoint,
        Action::Bind {
            address: Some(address),
        },
    )
    .await
    .unwrap();
    if handover {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::{client_async, tungstenite::Message};
        let (_, greeting) = client_async("ws://localhost/", endpoint.connect().await.unwrap())
            .await
            .unwrap();
        let (mut next, _) = client_async(
            "ws://localhost/access/v1",
            endpoint.connect().await.unwrap(),
        )
        .await
        .unwrap();
        let mut release = semver::Version::parse(vvorkflow_server::ENGINE_VERSION).unwrap();
        release.major += 1;
        let claim = serde_json::json!({"Handover": {
            "release": release.to_string(),
            "profile": greeting.headers()["x-vvorkflow-profile"].to_str().unwrap(),
            "first": vvorkflow_protocol::FIRST_SESSION_PROTOCOL,
            "protocol": vvorkflow_protocol::PROTOCOL_VERSION
        }});
        next.send(Message::text(claim.to_string())).await.unwrap();
        // The old owner released its listener and awaits confirmation.
        let released = tokio::time::timeout(Duration::from_secs(3), next.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(released, Message::text("true"));
        terminate_service(&mut server, &endpoint).await;
        drop(next);
        return;
    }
    let (prompt, _) = tokio::sync::oneshot::channel();
    let (_answer, answer) = tokio::sync::oneshot::channel();
    let review = access::Review { prompt, answer };
    let target = endpoint.clone();
    let pairing = tokio::spawn(async move { access::receive(&target, review).await });
    while !access::settings(&endpoint, Action::Read)
        .await
        .unwrap()
        .waiting
    {
        assert!(Instant::now() < limit);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    terminate_service(&mut server, &endpoint).await;
    assert!(
        tokio::time::timeout(Duration::from_secs(2), pairing)
            .await
            .unwrap()
            .unwrap()
            .is_err()
    );
}

#[cfg(target_os = "linux")]
async fn terminate_service(server: &mut Server, endpoint: &vvorkflow_server::Endpoint) {
    let started = Instant::now();
    assert!(
        Command::new("kill")
            .args(["-TERM", &server.0.id().to_string()])
            .status()
            .unwrap()
            .success()
    );
    loop {
        if let Some(status) = server.0.try_wait().unwrap() {
            assert!(status.success());
            break;
        }
        assert!(started.elapsed() < Duration::from_secs(4));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!endpoint.is_running().unwrap());
}

#[test]
fn workspace_commands_use_the_managed_engines_hidden_list_and_approvals() {
    let folder = tempfile::Builder::new()
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in("/tmp")
        .unwrap();
    let home = folder.path();
    let root = home.join("projects");
    let other = home.join("owner's workspace");
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(&other).unwrap();
    let key = vvorkflow_engine::Engine::new(&root)
        .unwrap()
        .open_workspace(vvorkflow_protocol::OpenWorkspace {
            path: other.to_str().unwrap().to_owned(),
            approve: None,
            watch: None,
            picked_folder_version: None,
        })
        .unwrap()
        .key;
    let config = home.join(if cfg!(target_os = "macos") {
        "Library/Application Support"
    } else {
        ".config"
    });
    let settings = config.join("io.github.vulpes-facility.vvorkflow/settings.json");
    let run = |args: &[&str]| cli(home).arg("workspaces").args(args).output().unwrap();
    assert!(!run(&[]).status.success());
    let _server = Server(
        cli(home)
            .arg("--app-settings")
            .arg(settings)
            .spawn()
            .unwrap(),
    );
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        let result = run(&[]);
        if result.status.success() {
            let row = success(result);
            assert!(row.starts_with("Not shared\t"), "{row}");
            assert_eq!(row.trim_end().split('\t').next_back(), Some(key.as_str()));
            break;
        }
        assert!(Instant::now() < until, "{result:?}");
        std::thread::sleep(Duration::from_millis(30));
    }
    for (action, expected) in [
        ("share", "Shared\t"),
        ("hide", "Hidden\t"),
        ("show", "Shared\t"),
        ("hide", "Hidden\t"),
    ] {
        let row = success(run(&[action, &key]));
        assert!(row.starts_with(expected), "{row}");
        assert_eq!(success(run(&[])), row);
    }
    let missing = run(&["share", "unknown"]);
    assert!(!missing.status.success());
    let error = String::from_utf8_lossy(&missing.stderr);
    assert!(
        error.contains("owner engine") && error.contains(vvorkflow_server::ENGINE_VERSION),
        "{error}"
    );
    // A late reset cannot clear a healthy list.
    assert!(success(run(&["reset", "--yes"])).starts_with("Hidden\t"));
    let list = root.join(".vvorkflow/state/hidden-workspaces.json");
    std::fs::write(&list, "broken").unwrap();
    let result = run(&[]);
    assert!(String::from_utf8_lossy(&result.stderr).contains("Problem:"));
    assert!(success(result).starts_with("Hidden\t"));
    assert!(!run(&["reset"]).status.success());
    assert_eq!(std::fs::read_to_string(&list).unwrap(), "broken");
    assert!(success(run(&["reset", "--yes"])).starts_with("Shared\t"));
    assert!(run(&[]).stderr.is_empty());
}
