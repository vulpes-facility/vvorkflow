//! Exercise plugin hooks and CLI commands against an actual workspace shell.
//! No agent account or external service participates in this test.

use serde_json::{Value, json};
use std::{
    io::Write,
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};
use uuid::Uuid;
use vvorkflow_engine::Engine;
#[cfg(unix)]
use vvorkflow_protocol::CreateSession;
use vvorkflow_protocol::{ReadMail, Request};
use vvorkflow_server::EngineClient;
use vvorkflow_server::{
    Credential, Device, DirectListener, Endpoint, Limits, Remote, Token, configure_connections,
    configure_mail, serve_with_direct,
};

fn execute(mut command: Command, args: &[&str], input: Option<Value>) -> Value {
    let mut child = command
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // A host can keep its copy of the input pipe while waiting for
    // an asynchronous hook. The complete JSON object is the boundary.
    let _held_input = input.and_then(|value| {
        let mut stdin = child.stdin.take().unwrap();
        write!(stdin, "{value}").unwrap();
        (value["hook_event_name"] == "PostToolUse").then_some(stdin)
    });
    // A background registration must release the hook's output pipes
    // while it is still alive. Bound the wait for EOF as well as exit.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    let result = rx
        .recv_timeout(Duration::from_secs(15))
        .unwrap_or_else(|_| panic!("Timed out waiting for {} output", args[0]))
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    if result.stdout.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&result.stdout).unwrap()
    }
}

struct Terminal {
    _base: tempfile::TempDir,
    endpoint: Endpoint,
    server: tokio::task::JoinHandle<Result<(), String>>,
    shell: Arc<vvorkflow_engine::session::Session>,
    session: String,
    key: String,
}

impl Drop for Terminal {
    fn drop(&mut self) {
        self.shell.kill();
        self.server.abort();
    }
}

impl Terminal {
    async fn new(workspace: &str, remote: Option<Remote>) -> Self {
        Self::open(workspace, remote, None).await
    }

    async fn open(workspace: &str, remote: Option<Remote>, direct: Option<DirectListener>) -> Self {
        #[cfg(windows)]
        let base = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        let base = tempfile::tempdir_in("/tmp").unwrap();
        let root = base.path().canonicalize().unwrap();
        let endpoint = Endpoint::in_folder(root.join("vvorkflow"));
        let engine = Arc::new(Engine::new(&root).unwrap());
        let listen = endpoint.clone();
        let shared = engine.clone();
        let server = tokio::spawn(async move {
            serve_with_direct(&listen, shared, Limits::default(), remote, direct).await
        });
        #[cfg(windows)]
        let session = {
            // ConPTY can consume the first input while it negotiates the
            // cursor position. Run the fixture from the session directory
            // as part of cmd startup, before it waits for keyboard input.
            std::fs::write(root.join("ready.cmd"),
                b"@echo off\r\n>key.tmp echo %VVORKFLOW_MAILBOX_KEY%\r\nmove /Y key.tmp key >nul\r\n").unwrap();
            let mut profile = engine
                .list_profiles(vvorkflow_protocol::ListProfiles {})
                .remove(0);
            profile.arguments = vec!["/D".into(), "/Q".into(), "/K".into(), "ready.cmd".into()];
            engine
                .sessions()
                .create(&root, 80, 24, &profile, Some(workspace.into()))
                .unwrap()
        };
        #[cfg(unix)]
        let session = engine
            .create_session(CreateSession {
                columns: 80,
                rows: 24,
                worktree: None,
                profile: None,
                workspace: Some(workspace.into()),
            })
            .unwrap();
        let shell = engine.sessions().get(&session.id).unwrap();
        #[cfg(unix)]
        shell
            .write(b"printf %s \"$VVORKFLOW_MAILBOX_KEY\" > key.tmp && mv key.tmp key\r")
            .unwrap();
        let key = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                if let Ok(key) = std::fs::read_to_string(root.join("key")) {
                    let key = key.trim();
                    assert!(
                        Uuid::parse_str(key).is_ok(),
                        "The shell did not receive its mailbox key"
                    );
                    break key.to_owned();
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();

        Self {
            _base: base,
            endpoint,
            server,
            shell,
            session: session.id,
            key,
        }
    }

    fn command(&self, program: &str) -> Command {
        let mut c = Command::new(program);
        let root = self.endpoint.folder().parent().unwrap();
        #[cfg(unix)]
        c.env_clear().env("PATH", "/usr/bin:/bin");
        c.env_remove("VVORKFLOW_ACCESS")
            .env_remove("VVORKFLOW_MAIL_PIPE")
            .env_remove("CODEX_THREAD_ID")
            .env_remove("CLAUDE_CODE_SESSION_ID")
            .env("VVORKFLOW_CLI", env!("CARGO_BIN_EXE_vvorkflow-server"))
            .env("XDG_RUNTIME_DIR", root)
            .env("LOCALAPPDATA", root)
            .env("VVORKFLOW_MAILBOX_KEY", &self.key)
            .env("VVORKFLOW_SESSION", &self.session);
        c
    }

    fn cli(&self) -> Command {
        let mut c = self.command(env!("CARGO_BIN_EXE_vvorkflow-server"));
        c.arg("msg");
        c
    }

    fn hook(&self, native: &str, event: &str) {
        execute(
            self.cli(),
            &["hook", "claude"],
            Some(json!({"hook_event_name":event,"session_id":native})),
        );
    }
    fn agent(&self, native: &str) -> Command {
        let mut c = self.cli();
        c.env("CLAUDE_CODE_SESSION_ID", native);
        c
    }

    async fn peers(&self, native: &str, count: usize) -> Value {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let peers = execute(self.agent(native), &["list"], None);
                if peers["peers"].as_array().unwrap().len() == count {
                    break peers;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn codex_plugin_uses_the_host_hook_command_and_only_joins_workspace_terminals() {
    let terminal = Terminal::new("codex-hooks", None).await;
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../plugins/vvorkflow-mail/.codex-plugin/plugin.json"
    ))
    .unwrap();
    let id = Uuid::new_v4().to_string();
    let turn = Uuid::new_v4();
    let hook = |event: &str, workspace: bool| {
        eprintln!("Checking Codex {event} with workspace={workspace}");
        let handler = &manifest["hooks"]["hooks"][event][0]["hooks"][0];
        #[cfg(windows)]
        let (program, args, field) = (
            "powershell.exe",
            &["-NoProfile", "-NonInteractive", "-Command"][..],
            "commandWindows",
        );
        #[cfg(unix)]
        let (program, args, field) = ("/bin/sh", &["-c"][..], "command");
        let mut process = terminal.command(program);
        process.args(args).env("VVORKFLOW_CODEX_TURN", "1");
        if !workspace {
            process.env_remove("VVORKFLOW_MAILBOX_KEY");
        }
        execute(
            process,
            &[handler[field].as_str().unwrap()],
            // Outside a workspace the hook exits without reading stdin.
            // Writing to its pipe can race with that successful exit.
            workspace.then(|| {
                json!({
                    "hook_event_name":event, "session_id":id, "turn_id":turn,
                    "tool_name":"Bash", "tool_response":"{\"remaining\":0}\n"
                })
            }),
        )
    };
    assert!(hook("SessionStart", false).is_null());
    let registered = hook("SessionStart", true);
    assert_eq!(
        registered["hookSpecificOutput"]["hookEventName"],
        "SessionStart"
    );
    assert_eq!(registered, hook("SessionStart", true));
    let sender = Uuid::new_v4().to_string();
    terminal.hook(&sender, "SessionStart");
    let list = execute(terminal.agent(&sender), &["list"], None);
    let recipient = list["peers"][0]["id"].as_str().unwrap();
    let command = |args: &[&str]| {
        let mut cli = terminal.cli();
        cli.env("CODEX_THREAD_ID", &id);
        execute(cli, args, None)
    };
    for event in ["UserPromptSubmit", "PostToolUse"] {
        assert_eq!(
            manifest["hooks"]["hooks"][event][0]["hooks"][0]["async"],
            true
        );
        // One of two identical subscriptions must return immediately. This
        // gives us a readiness barrier without sleeps or a real Codex client.
        std::thread::scope(|scope| {
            let (tx, rx) = std::sync::mpsc::channel();
            for _ in 0..2 {
                let tx = tx.clone();
                let hook = &hook;
                scope.spawn(move || tx.send(hook(event, true)).unwrap());
            }
            let next = || rx.recv_timeout(Duration::from_secs(20)).unwrap();
            assert!(next().is_null());
            let sent = execute(
                terminal.agent(&sender),
                &["send", recipient, event, "private"],
                None,
            );
            assert_eq!(
                next(),
                json!({"hookSpecificOutput":{
                    "hookEventName":event,"additionalContext":"vvorkflow: new mail."
                }})
            );
            assert_eq!(command(&["inbox"])[0]["id"], sent["id"]);
            assert_eq!(
                command(&["ack", sent["id"].as_str().unwrap()]),
                json!({"remaining":0})
            );
        });
    }
    assert!(hook("Stop", true).is_null());
    assert!(hook("Interrupt", true).is_null());
    assert!(hook("PostToolUse", true).is_null());
    terminal.hook(&sender, "SessionEnd");
    assert!(hook("SessionEnd", true).is_null());
    assert!(
        !terminal
            .cli()
            .args(["--conversation", &id, "list"])
            .output()
            .unwrap()
            .status
            .success()
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hooks_and_cli_exchange_mail_and_release_registrations() {
    let terminal = Terminal::new("one", None).await;
    let process = |program: &str| terminal.command(program);
    let cli = || terminal.cli();
    let plugin = |file: &str| -> Value {
        let root =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/vvorkflow-mail");
        serde_json::from_slice(&std::fs::read(root.join(file)).unwrap()).unwrap()
    };
    let claude = Uuid::new_v4().to_string();
    let codex = Uuid::new_v4().to_string();
    let agy = Uuid::new_v4().to_string();
    let hook = |agent: &str, id: &str, event: &str| {
        let manifest = plugin(&format!(".{agent}-plugin/plugin.json"));
        // Codex loads an inline hooks file. Claude accepts the event map directly.
        let events = match agent {
            "codex" => &manifest["hooks"]["hooks"],
            "claude" => &manifest["hooks"],
            _ => panic!("Unknown hook manifest for {agent}"),
        };
        let command = events[event][0]["hooks"][0]["command"]
            .as_str()
            .unwrap_or_else(|| panic!("Missing {agent} {event} hook"));
        execute(
            process("sh"),
            &["-c", command],
            Some(json!({"hook_event_name":event,"session_id":id})),
        )
    };
    let monitor = plugin("monitors/monitors.json");
    let monitor = process("sh")
        .args(["-c", monitor[0]["command"].as_str().unwrap()])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let start = hook("claude", &claude, "SessionStart");
    assert_eq!(start, hook("claude", &claude, "SessionStart"));
    hook("codex", &codex, "SessionStart");
    let agy_start = execute(
        process("sh"),
        &[
            "-c",
            plugin("hooks.json")["vvorkflow-mail"]["SessionStart"][0]["command"]
                .as_str()
                .unwrap(),
        ],
        Some(json!({"hookEventName":"SessionStart","conversationId":agy})),
    );
    assert!(
        agy_start["injectSteps"][0]["systemMessage"]["systemMessage"]
            .as_str()
            .unwrap()
            .contains(&agy)
    );
    let as_agent = |key: &str, id: &str| {
        let mut c = cli();
        c.env(key, id);
        c
    };
    let list = execute(as_agent("CODEX_THREAD_ID", &codex), &["list"], None);
    assert_eq!(list["peers"].as_array().unwrap().len(), 2);
    let id = list["peers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["agent"] == "claude")
        .unwrap()["id"]
        .as_str()
        .unwrap();
    let send = || {
        execute(
            as_agent("CODEX_THREAD_ID", &codex),
            &["send", id, "review", "hello"],
            None,
        )
    };
    let sent = send();
    assert_eq!(sent["id"], send()["id"]);
    let inbox = execute(
        as_agent("CLAUDE_CODE_SESSION_ID", &claude),
        &["inbox"],
        None,
    );
    assert_eq!(inbox[0]["body"], "hello");
    hook("claude", &claude, "SessionEnd");
    let result = monitor.wait_with_output().unwrap();
    assert!(result.status.success());
    let notice = String::from_utf8(result.stdout).unwrap();
    assert_eq!(notice.lines().collect::<Vec<_>>(), ["vvorkflow: new mail."]);
    let remaining = execute(cli(), &["--conversation", &agy, "list"], None);
    assert_eq!(
        remaining["peers"],
        json!([{"agent":"codex","id":list["self"]}])
    );
    hook("codex", &codex, "SessionEnd");
    let wrong = cli()
        .args(["--conversation", &codex, "list"])
        .output()
        .unwrap();
    assert!(!wrong.status.success());
    assert_eq!(
        execute(cli(), &["--conversation", &agy, "list"], None)["peers"],
        json!([])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn trusted_engines_exchange_mail_across_workspaces_until_removed() {
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let token = Token::new(&Uuid::new_v4().to_string()).unwrap();
    let left = Terminal::new("code", None).await;
    let right = Terminal::new(
        "checks",
        Some(Remote {
            port,
            token: token.clone(),
        }),
    )
    .await;
    exchange(
        &left,
        &right,
        format!("127.0.0.1:{port}"),
        Credential::Loopback(token),
    )
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn direct_mail_only_peers_retry_without_duplicate_delivery() {
    let folder = tempfile::tempdir().unwrap();
    let source = Device::generate().unwrap();
    let target = Device::generate().unwrap();
    let local = folder.path().join("local.json");
    let remote = folder.path().join("remote.json");
    std::fs::write(&local, "[]").unwrap();
    std::fs::write(
        &remote,
        json!([{"certificate":source.certificate(),"permissions":["mail"]}]).to_string(),
    )
    .unwrap();
    let a = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let b = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("wss://{}", b.local_addr().unwrap());
    let credential = Credential::Direct(target.certificate().into());
    let left = Terminal::open(
        "code",
        None,
        Some(DirectListener::new(a, source, local).unwrap()),
    )
    .await;
    let right = Terminal::open(
        "checks",
        None,
        Some(DirectListener::new(b, target, remote).unwrap()),
    )
    .await;
    exchange(&left, &right, address, credential).await;
}

async fn exchange(left: &Terminal, right: &Terminal, address: String, credential: Credential) {
    let viewer = |terminal: &Terminal| {
        EngineClient::new(terminal.endpoint.clone(), || {
            panic!("engine already running")
        })
    };
    let mac = viewer(left);
    let windows = viewer(right);
    let view = |workspace: &str| {
        Request::ReadMail(ReadMail {
            workspace: workspace.to_owned(),
        })
    };
    let a = Uuid::new_v4().to_string();
    let b = Uuid::new_v4().to_string();
    let run = |args: &[&str]| execute(left.agent(&a), args, None);
    let read = |args: &[&str]| execute(right.agent(&b), args, None);
    right.hook(&b, "SessionStart");
    assert_eq!(read(&["list"])["peers"], json!([]));
    configure_connections(&left.endpoint, vec![(address.clone(), credential.clone())])
        .await
        .unwrap();
    // Only the left engine has a saved destination. The right engine
    // sees its registration without a single discovery command on the left.
    left.hook(&a, "SessionStart");
    let discovered = right.peers(&b, 1).await;
    let status = || {
        vvorkflow_server::access::settings(&left.endpoint, vvorkflow_server::access::Action::Read)
    };
    let access_state = status().await.unwrap();
    assert_eq!(
        access_state.version.as_deref(),
        Some(vvorkflow_server::ENGINE_VERSION)
    );
    let mail = access_state.mail.unwrap();
    assert!(mail.active);
    assert_eq!(mail.connected, std::slice::from_ref(&address));
    let list = run(&["list"]);
    let remote = &list["peers"][0];
    assert_eq!(remote["workspace"], "checks");
    assert_eq!(remote["platform"], std::env::consts::OS);
    assert_eq!(discovered["peers"][0]["id"], list["self"]);
    let to = remote["id"].as_str().unwrap();
    let send = || run(&["send", to, "key", "check build"]);
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    mac.stream(move |bytes| {
        let _ = tx.send(bytes);
    });
    let before = mac.request(view("code")).await.unwrap();
    assert_eq!(before["runs"].as_array().unwrap().len(), 2);
    assert_eq!(before["messages"], json!([]));
    let sent = send();
    let event = tokio::time::timeout(Duration::from_secs(3), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&event).unwrap(),
        json!({"event":"mail.changed","params":{}})
    );
    mac.ack(event.len());
    let received = windows.request(view("checks")).await.unwrap();
    assert_eq!(
        received["messages"][0]["from"]["remote"]["workspace"],
        "code"
    );
    assert_eq!(received["messages"][0]["body"], "check build");
    let delivered = mac.request(view("code")).await.unwrap();
    assert_eq!(
        delivered["messages"][0]["to"]["remote"]["workspace"],
        "checks"
    );
    assert_eq!(delivered["messages"][0]["id"], sent["id"]);
    assert_eq!(
        mac.request(view("other")).await.unwrap()["messages"],
        json!([])
    );
    let id = sent["id"].as_str().unwrap();
    let mut listener = right
        .agent(&b)
        .arg("wait")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while listener.try_wait().unwrap().is_none() {
        if std::time::Instant::now() >= deadline {
            listener.kill().unwrap();
            listener.wait().unwrap();
            panic!("No mail notification");
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let notice = listener.wait_with_output().unwrap();
    assert!(notice.status.success());
    let notice = String::from_utf8(notice.stdout).unwrap();
    assert_eq!(notice.lines().collect::<Vec<_>>(), ["vvorkflow: new mail."]);
    assert_eq!(
        read(&["inbox"]),
        json!([{"id":id,"from":list["self"],"body":"check build"}])
    );
    let reply = || read(&["reply", id, "reply", "passed"]);
    let response = reply();
    assert_eq!(run(&["inbox"])[0]["reply_to"], id);
    assert_eq!(read(&["ack", id])["remaining"], 0);
    assert_eq!(reply()["id"], response["id"]);
    // Drop the route and establish a new connection before retrying.
    configure_mail(&left.endpoint, Vec::new()).await.unwrap();
    right.peers(&b, 0).await;
    assert!(status().await.unwrap().mail.unwrap().connected.is_empty());
    configure_connections(&left.endpoint, vec![(address, credential)])
        .await
        .unwrap();
    left.peers(&a, 1).await;
    assert_eq!(send(), json!({"id":id,"duplicate":true}));
    assert_eq!(read(&["inbox"]), json!([]));
    for (client, workspace) in [(&mac, "code"), (&windows, "checks")] {
        let snapshot = client.request(view(workspace)).await.unwrap();
        assert_eq!(snapshot["messages"].as_array().unwrap().len(), 2);
        assert_eq!(snapshot["messages"][0]["replyTo"], id);
        assert_eq!(snapshot["messages"][1]["body"], "check build");
    }
    assert!(
        !left
            .agent(&a)
            .arg("mail.read")
            .output()
            .unwrap()
            .status
            .success()
    );
    right.hook(&b, "SessionEnd");
    left.peers(&a, 0).await;
    let c = Uuid::new_v4().to_string();
    right.hook(&c, "SessionStart");
    let replacement = left.peers(&a, 1).await;
    let next = replacement["peers"][0]["id"].as_str().unwrap();
    assert_ne!(to, next);
    assert!(
        !left
            .agent(&a)
            .args(["send", next, "key", "check build"])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(send()["id"], id);
    assert_eq!(execute(right.agent(&c), &["inbox"], None), json!([]));
    configure_mail(&left.endpoint, Vec::new()).await.unwrap();
    assert_eq!(run(&["list"])["peers"], json!([]));
    right.peers(&c, 0).await;
    assert!(
        !left
            .agent(&a)
            .args(["send", next, "new", "test"])
            .output()
            .unwrap()
            .status
            .success()
    );
    left.hook(&a, "SessionEnd");
    right.hook(&c, "SessionEnd");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn status_line_keeps_stdin_and_updates_only_the_authenticated_engine() {
    use vvorkflow_protocol::{MailAgent, ReadAgentUsage};
    let terminal = Terminal::new("status-line", None).await;
    let client = EngineClient::new(terminal.endpoint.clone(), || {
        panic!("engine already running")
    });
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    client.stream(move |bytes| {
        let _ = tx.send(bytes);
    });
    let read = || {
        client.request(Request::ReadAgentUsage(ReadAgentUsage {
            agent: MailAgent::Claude,
        }))
    };
    assert_eq!(read().await.unwrap()["updatedAt"], Value::Null);
    let report = json!({"session_id":"private","workspace":{"current_dir":"private"},
        "rate_limits":{"five_hour":{"used_percentage":47,"resets_at":1893456000}}});
    for authorized in [false, true] {
        let mut process = terminal.command(env!("CARGO_BIN_EXE_vvorkflow-server"));
        if !authorized {
            process.env("VVORKFLOW_MAILBOX_KEY", Uuid::new_v4().to_string());
        }
        assert_eq!(
            execute(
                process,
                &["usage", "claude", "--passthrough"],
                Some(report.clone())
            ),
            report
        );
        if !authorized {
            assert_eq!(read().await.unwrap()["updatedAt"], Value::Null);
        }
    }
    let event = tokio::time::timeout(Duration::from_secs(3), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&event).unwrap(),
        json!({"event":"agent.usageChanged","params":{"agent":"claude"}})
    );
    client.ack(event.len());
    let snapshot = read().await.unwrap();
    assert_eq!(snapshot["windows"][0]["remainingBps"], 5300);
    assert!(!snapshot.to_string().contains("private"));
}
