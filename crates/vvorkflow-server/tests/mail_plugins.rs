//! Exercise plugin hooks and CLI commands against an actual workspace shell.
//! No agent account or external service participates in this test.

#[path = "mail_plugins/recovery.rs"]
mod recovery;

use futures_util::future::Either;
use serde_json::{Value, json};
use std::{
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};
use uuid::Uuid;
use vvorkflow_engine::Engine;
use vvorkflow_protocol::{
    CreateSession, MailHistoryKind, MailHistoryTarget, ReadMail, ReadMailHistory, Request,
};
use vvorkflow_server::EngineClient;
use vvorkflow_server::{
    Credential, Device, DirectListener, Endpoint, Limits, RemoteListener, Token,
    configure_connections, configure_mail, serve_with_direct,
};

#[test]
fn help_shows_groups_and_commands_without_a_registration() {
    let show = |args: &[&str]| {
        let output = Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"))
            .env_remove("VVORKFLOW_MAILBOX_KEY")
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "{args:?}");
        String::from_utf8(output.stdout).unwrap()
    };
    let all = show(&["help"]);
    for command in ["register", "unregister", "whoami"] {
        assert!(show(&["agent", command, "--help"]).contains(command));
    }
    assert!(all.starts_with("vv <command>"));
    assert!(show(&["help", "room", "join"]).contains("vvorkflow-frontend"));
    assert!(show(&["help", "inbox"]).contains("vv inbox [--ack]"));
    assert!(show(&["ack", "--help"]).contains("vv ack <id> [<id>...]"));
    assert!(!all.contains("--session"));
    assert!(!all.contains("msg"));
    assert!(!all.contains("run <"));
    for args in [
        ["agent", "inbox"],
        ["dm", "inbox"],
        ["room", "inbox"],
        ["msg", "list"],
        ["msg", "wait"],
        ["msg", "listen"],
        ["msg", "hook"],
        ["dm", "run"],
        ["dm", "mcp"],
    ] {
        let status = Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"))
            .args(args)
            .output()
            .unwrap()
            .status;
        assert!(!status.success(), "{args:?}");
    }
    assert_eq!(all, show(&["--help"]));
    for group in ["agent", "room", "dm", "event"] {
        assert!(all.lines().any(|line| line.starts_with(group)));
        let details = show(&["help", group]);
        assert_eq!(details, show(&[group, "--help"]));
        assert!(details.contains("    list"));
    }
    assert!(show(&["event", "--help"]).contains("unsub <topic>"));
    assert!(!show(&["dm", "--help"]).contains("listen"));
    let room_send = show(&["help", "room", "send"]);
    assert_eq!(room_send, show(&["room", "send", "--help"]));
    assert!(room_send.contains("room send <room>"));
    assert!(!room_send.contains("dm send"));
    assert!(show(&["help", "dm", "list"]).contains("next_cursor"));
}

/// What a hook process did before it ended or before its deadline.
#[derive(Default)]
struct Run {
    what: String,
    status: Option<std::process::ExitStatus>,
    closed: bool,
    stopped: bool,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

impl std::fmt::Display for Run {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.status {
            Some(status) => write!(f, "{}: {status}", self.what)?,
            None => write!(f, "{}: still running at the deadline", self.what)?,
        }
        if !self.closed {
            write!(f, ", an output pipe still open")?;
        }
        if self.stopped {
            write!(f, ", stopped by the test")?;
        }
        write!(
            f,
            "\nstdout: {}\nstderr: {}",
            String::from_utf8_lossy(&self.stdout),
            String::from_utf8_lossy(&self.stderr)
        )
    }
}

impl Run {
    /// The JSON output of a hook that exited successfully and closed its
    /// output pipes.
    fn value(self) -> Value {
        assert!(
            self.closed && self.status.is_some_and(|status| status.success()),
            "{self}"
        );
        if self.stdout.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&self.stdout).unwrap_or_else(|_| panic!("{self}"))
        }
    }
}

// macOS has no atomic pipe2(O_CLOEXEC). A spawn on another thread can copy
// a new pipe of the test process before the pipe closes on exec, and a
// waiting hook then holds the output pipe of another hook open. A host
// gives a hook only its standard streams, and so does the test.
#[cfg(unix)]
fn only_standard_streams(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: sysconf has no preconditions.
    let limit = unsafe { libc::sysconf(libc::_SC_OPEN_MAX) }.clamp(256, 65536) as libc::c_int;
    // SAFETY: fcntl is async-signal-safe. The child has not yet called exec.
    unsafe {
        command.pre_exec(move || {
            for fd in 3..limit {
                libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
            }
            Ok(())
        });
    }
}

// The standard library makes the handles of a Windows child inheritable and
// creates the child under one lock, so a child gets only its own handles.
#[cfg(windows)]
fn only_standard_streams(_: &mut Command) {}

#[cfg(unix)]
#[tokio::test]
async fn hooks_get_only_their_standard_streams() {
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};

    let null = std::fs::File::open("/dev/null").unwrap();
    // SAFETY: F_DUPFD returns a new descriptor, which this test owns. The
    // copy does not close on exec, as a new pipe on macOS before FD_CLOEXEC.
    let copy = unsafe { OwnedFd::from_raw_fd(libc::fcntl(null.as_raw_fd(), libc::F_DUPFD, 100)) };
    let listed = run(Command::new("/bin/ls"), &["/dev/fd/"], None).await;
    assert!(listed.status.is_some_and(|s| s.success()), "{listed}");
    let fds = String::from_utf8_lossy(&listed.stdout);
    let copy = copy.as_raw_fd().to_string();
    assert!(fds.split_whitespace().all(|fd| fd != copy), "{listed}");
}

// A host waits for the exit of a hook and for EOF on its output pipes. A
// background registration must release the pipes while it is still alive,
// so EOF has the same bound as the exit. The wait blocks no thread, and a
// hook at the deadline is stopped, with its state kept for the report.
fn run(
    mut command: Command,
    args: &[&str],
    input: Option<Value>,
) -> impl Future<Output = Run> + Send + use<> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let what = format!("{:?} {args:?}", command.get_program());
    only_standard_streams(&mut command);
    command
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut command = tokio::process::Command::from(command);
    command.kill_on_drop(true);
    async move {
        let mut child = command.spawn().unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let mut held = false;
        if let Some(value) = input {
            stdin.write_all(value.to_string().as_bytes()).await.unwrap();
            held = value["hook_event_name"] == "PostToolUse";
        }
        // A host can keep its copy of the input pipe while waiting for
        // an asynchronous hook. The complete JSON object is the boundary.
        let _held_input = held.then_some(stdin);
        let mut stdout = child.stdout.take().unwrap();
        let mut stderr = child.stderr.take().unwrap();
        let (mut out, mut err) = ([0; 4096], [0; 4096]);
        let (mut out_open, mut err_open) = (true, true);
        let mut run = Run {
            what,
            ..Run::default()
        };
        let deadline = tokio::time::sleep(Duration::from_secs(15));
        tokio::pin!(deadline);
        while run.status.is_none() || out_open || err_open {
            tokio::select! {
                status = child.wait(), if run.status.is_none() => run.status = Some(status.unwrap()),
                read = stdout.read(&mut out), if out_open => match read.unwrap() {
                    0 => out_open = false,
                    n => run.stdout.extend_from_slice(&out[..n]),
                },
                read = stderr.read(&mut err), if err_open => match read.unwrap() {
                    0 => err_open = false,
                    n => run.stderr.extend_from_slice(&err[..n]),
                },
                () = &mut deadline => break,
            }
        }
        run.closed = !out_open && !err_open;
        if run.status.is_none() {
            child.start_kill().unwrap();
            child.wait().await.unwrap();
            run.stopped = true;
        }
        run
    }
}

/// Runs a hook or a CLI command from synchronous code, on a runtime and a
/// thread of its own, until it ends or its deadline.
fn finish(command: Command, args: &[&str], input: Option<Value>) -> Run {
    let run = run(command, args, input);
    std::thread::scope(|scope| {
        scope
            .spawn(|| {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap()
                    .block_on(run)
            })
            .join()
            .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
    })
}

/// The JSON output of a hook or a CLI command that succeeds.
fn execute(command: Command, args: &[&str], input: Option<Value>) -> Value {
    finish(command, args, input).value()
}

/// Waits until the engine `server` listens on `endpoint`. A hook that cannot
/// reach the engine can time out, so a terminal is ready only then.
async fn listening(endpoint: &Endpoint, server: &mut tokio::task::JoinHandle<Result<(), String>>) {
    let listens = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if endpoint.connect().await.is_ok() {
                return Ok(());
            }
            if server.is_finished() {
                return Err(server.await);
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    match listens {
        Ok(Ok(())) => {}
        Ok(Err(ended)) => panic!("The engine ended before it listened: {ended:?}"),
        Err(_) => panic!("The engine did not listen within 10 seconds"),
    }
}

/// A remote listener on a free port of 127.0.0.1, and its port. The engine
/// takes it bound, so that no other program can take the port first.
async fn remote_listener(token: &Token) -> (RemoteListener, u16) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    (RemoteListener::new(listener, token.clone()).unwrap(), port)
}

/// The engine of a terminal. A terminal that restarts its engine runs it on
/// its own runtime, so that the end of the runtime closes each connection,
/// as the end of the engine process does.
struct Server {
    task: tokio::task::JoinHandle<Result<(), String>>,
    runtime: Option<tokio::runtime::Runtime>,
}

impl Server {
    fn start(
        endpoint: &Endpoint,
        engine: &Arc<Engine>,
        remote: Option<RemoteListener>,
        direct: Option<DirectListener>,
        restartable: bool,
    ) -> Self {
        let (listen, shared) = (endpoint.clone(), engine.clone());
        let serve = async move {
            serve_with_direct(&listen, shared, Limits::default(), remote, direct).await
        };
        if !restartable {
            return Self {
                task: tokio::spawn(serve),
                runtime: None,
            };
        }
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        Self {
            task: runtime.spawn(serve),
            runtime: Some(runtime),
        }
    }

    fn stop(&mut self) {
        self.task.abort();
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_background();
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop();
    }
}

struct Terminal {
    _base: tempfile::TempDir,
    endpoint: Endpoint,
    engine: Arc<Engine>,
    server: Server,
    shell: Arc<vvorkflow_engine::session::Session>,
    session: String,
    key: String,
}

impl Drop for Terminal {
    fn drop(&mut self) {
        self.shell.kill();
        self.server.stop();
    }
}

impl Terminal {
    async fn new(workspace: &str, remote: Option<RemoteListener>) -> Self {
        Self::open(workspace, remote, None, false).await
    }

    /// A terminal whose engine can restart ([`Terminal::restart`]).
    async fn restartable(workspace: &str) -> Self {
        Self::open(workspace, None, None, true).await
    }

    async fn open(
        workspace: &str,
        remote: Option<RemoteListener>,
        direct: Option<DirectListener>,
        restartable: bool,
    ) -> Self {
        #[cfg(windows)]
        let base = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        let base = tempfile::tempdir_in("/tmp").unwrap();
        // Match the LOCALAPPDATA path that Windows supplies. PowerShell 5.1
        // cannot use Join-Path on the verbatim prefix from canonicalize().
        #[cfg(windows)]
        let root = std::path::absolute(base.path()).unwrap();
        #[cfg(unix)]
        let root = base.path().canonicalize().unwrap();
        let endpoint = Endpoint::in_folder(root.join("vvorkflow"));
        let engine = Arc::new(Engine::new(&root).unwrap());
        let mut server = Server::start(&endpoint, &engine, remote, direct, restartable);
        listening(&endpoint, &mut server.task).await;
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
            engine,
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
        c.current_dir(root)
            .env_remove("CODEX_THREAD_ID")
            .env_remove("CLAUDE_CODE_SESSION_ID")
            .env("VVORKFLOW_CLI", env!("CARGO_BIN_EXE_vvorkflow-server"))
            .env("XDG_RUNTIME_DIR", root)
            .env("LOCALAPPDATA", root)
            .env("VVORKFLOW_MAILBOX_KEY", &self.key)
            .env("VVORKFLOW_SESSION", &self.session);
        c
    }

    fn agents(&self) -> Command {
        let mut c = self.command(env!("CARGO_BIN_EXE_vvorkflow-server"));
        c.arg("agent");
        c
    }

    fn list(&self, key: &str, native: &str) -> Value {
        let mut c = self.agents();
        c.env(key, native);
        execute(c, &["list"], None)
    }

    fn cli(&self) -> Command {
        self.command(env!("CARGO_BIN_EXE_vvorkflow-server"))
    }

    fn room(&self, key: &str, native: &str, args: &[&str]) -> Value {
        let mut command = self.command(env!("CARGO_BIN_EXE_vvorkflow-server"));
        command.arg("room").env(key, native);
        execute(command, args, None)
    }

    /// A successful SessionStart in this workspace must also return an ID.
    /// Report the hook output if the harness received none.
    fn hook(&self, native: &str, event: &str) {
        let run = finish(
            self.agents(),
            &["hook", "claude"],
            Some(json!({"hook_event_name":event,"session_id":native})),
        );
        if event != "SessionStart" {
            run.value();
            return;
        }
        let report = run.to_string();
        let notice = run.value()["hookSpecificOutput"]["additionalContext"].clone();
        assert!(
            notice
                .as_str()
                .is_some_and(|notice| notice.starts_with("Workspace mail ID ")),
            "SessionStart registered no agent: {report}"
        );
    }
    /// Runs the hook of Claude Code with `input`, such as a SessionStart of
    /// a resumed conversation, and returns its output.
    fn hook_input(&self, input: Value) -> Value {
        execute(self.agents(), &["hook", "claude"], Some(input))
    }

    /// Stops the engine of this terminal with each of its connections, for
    /// `outage`, and starts it again on the same endpoint with the same
    /// sessions and an empty mailbox, as a short outage of the engine.
    async fn restart(&mut self, outage: Duration) {
        assert!(
            self.server.runtime.is_some(),
            "Only a restartable terminal restarts its engine"
        );
        self.server.stop();
        tokio::time::sleep(outage).await;
        self.server = Server::start(&self.endpoint, &self.engine, None, None, true);
        listening(&self.endpoint, &mut self.server.task).await;
    }

    fn event(&self, native: &str) -> Command {
        let mut c = self.command(env!("CARGO_BIN_EXE_vvorkflow-server"));
        c.arg("event").env("CLAUDE_CODE_SESSION_ID", native);
        c
    }

    fn agent(&self, native: &str) -> Command {
        let mut c = self.cli();
        c.env("CLAUDE_CODE_SESSION_ID", native);
        c
    }

    async fn peers(&self, native: &str, count: usize) -> Value {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let peers = self.list("CLAUDE_CODE_SESSION_ID", native);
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

// Both tests can start the runner's first Windows PowerShell at the same time.
// Share that startup, including a failure, before either hook deadline starts.
#[cfg(windows)]
async fn start_powershell() {
    use tokio::sync::OnceCell;

    static START: OnceCell<std::io::Result<std::process::ExitStatus>> = OnceCell::const_new();
    let started = std::time::Instant::now();
    let status = START
        .get_or_init(|| async {
            tokio::time::timeout(
                Duration::from_secs(60),
                tokio::process::Command::new("powershell.exe")
                    .args(["-NoProfile", "-NonInteractive", "-Command", "exit 0"])
                    .stdin(Stdio::null())
                    .kill_on_drop(true)
                    .status(),
            )
            .await?
        })
        .await
        .as_ref()
        .expect("Windows PowerShell must start and exit within 60 seconds");
    eprintln!(
        "Waited {:?} for Windows PowerShell startup",
        started.elapsed()
    );
    assert!(
        status.success(),
        "Windows PowerShell startup failed: {status}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn codex_plugin_uses_the_host_hook_command_and_only_joins_workspace_terminals() {
    #[cfg(windows)]
    start_powershell().await;
    let terminal = Terminal::new("codex-hooks", None).await;
    std::fs::write(
        terminal.endpoint.folder().join("mail-cli"),
        concat!(env!("CARGO_BIN_EXE_vvorkflow-server"), "\n"),
    )
    .unwrap();
    let manifest: Value = serde_json::from_str(include_str!("../mail/codex.json")).unwrap();
    let id = Uuid::new_v4().to_string();
    let turn = Uuid::new_v4();
    let start = |event: &str, workspace: bool, response: &str| {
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
        process
            .args(args)
            .env_remove("VVORKFLOW_CLI")
            .env_remove("VVORKFLOW_SESSION")
            .env_remove("VVORKFLOW_MAILBOX_KEY")
            .env_remove("TERM_PROGRAM")
            .env_remove("WT_SESSION")
            .env_remove("VVORKFLOW_CODEX_TURN");
        if event == "PostToolUse" {
            // The daemon inherited a path that no longer exists after an update.
            process.env(
                "VVORKFLOW_CLI",
                terminal.endpoint.folder().join("old-server"),
            );
        }
        let cwd = if workspace {
            terminal.endpoint.folder().parent().unwrap()
        } else {
            terminal
                .endpoint
                .folder()
                .parent()
                .unwrap()
                .parent()
                .unwrap()
        };
        run(
            process,
            &[handler[field].as_str().unwrap()],
            Some(json!({
                "hook_event_name":event, "session_id":id, "turn_id":turn, "cwd":cwd,
                "prompt": if event == "UserPromptSubmit" { "vvorkflow: new mail." } else { "" },
                "tool_name":"Bash", "tool_response":response
            })),
        )
    };
    let hook = async |event: &str, workspace: bool| start(event, workspace, "").await.value();
    assert!(hook("SessionStart", false).await.is_null());
    let registered = hook("SessionStart", true).await;
    assert_eq!(
        registered["hookSpecificOutput"]["hookEventName"],
        "SessionStart"
    );
    let notice = registered["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .unwrap();
    assert!(notice.contains("vpager"));
    assert!(notice.contains("before vv ack"));
    assert_eq!(registered, hook("SessionStart", true).await);
    let sender = Uuid::new_v4().to_string();
    terminal.hook(&sender, "SessionStart");
    let list = terminal.list("CLAUDE_CODE_SESSION_ID", &sender);
    let recipient = list["peers"][0]["id"].as_str().unwrap();
    let command = || {
        let mut cli = terminal.cli();
        cli.env("CODEX_THREAD_ID", &id)
            .env("VVORKFLOW_SESSION", "stale")
            .env("VVORKFLOW_MAILBOX_KEY", Uuid::new_v4().to_string());
        cli
    };
    let mut receipt = String::new();
    for event in ["UserPromptSubmit", "PostToolUse"] {
        assert_eq!(
            manifest["hooks"]["hooks"][event][0]["hooks"][0]["async"],
            true
        );
        if event == "UserPromptSubmit" {
            // The queued notice starts a real turn but cannot answer the
            // permission prompt that was already open when the turn began.
            assert!(hook("PermissionRequest", true).await.is_null());
        }
        // One of two identical subscriptions must return immediately. This
        // gives us a readiness barrier without sleeps or a real Codex client.
        let (returned, mut waiting) = match futures_util::future::select(
            Box::pin(start(event, true, &receipt)),
            Box::pin(start(event, true, &receipt)),
        )
        .await
        {
            Either::Left(first) | Either::Right(first) => first,
        };
        if !returned.status.is_some_and(|status| status.success())
            || !returned.closed
            || !returned.stdout.is_empty()
        {
            let waiting = waiting.await;
            panic!("No subscription returned at once.\n{returned}\n{waiting}");
        }
        if event == "PostToolUse" {
            assert!(hook("PermissionRequest", true).await.is_null());
        }
        let sent = run(
            terminal.agent(&sender),
            &["dm", "send", recipient, "private", "--key", event],
            None,
        )
        .await
        .value();
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(150), &mut waiting)
                .await
                .is_err()
        );
        assert!(start("PostToolUse", true, "").await.value().is_null());
        assert_eq!(
            waiting.await.value(),
            json!({"hookSpecificOutput":{
                "hookEventName":event,"additionalContext":"vvorkflow: new mail."
            }})
        );
        // Rearm the hook with the actual multi-line output of the CLI.
        if event == "UserPromptSubmit" {
            execute(
                terminal.agent(&sender),
                &["dm", "send", recipient, "second"],
                None,
            );
        }
        let items = execute(command(), &["inbox"], None);
        assert_eq!(items[0]["id"], sent["id"]);
        let mut args = vec!["ack"];
        args.extend(
            items
                .as_array()
                .unwrap()
                .iter()
                .map(|item| item["id"].as_str().unwrap()),
        );
        let ack = finish(command(), &args, None);
        assert!(
            ack.closed && ack.status.is_some_and(|s| s.success()),
            "{ack}"
        );
        receipt = String::from_utf8(ack.stdout).unwrap();
        assert_eq!(receipt.lines().last(), Some(r#"{"remaining":0}"#));
        assert_eq!(
            receipt.lines().count(),
            if event == "UserPromptSubmit" { 3 } else { 1 }
        );
    }
    assert!(hook("Stop", true).await.is_null());
    assert!(hook("Interrupt", true).await.is_null());
    assert!(start("PostToolUse", true, &receipt).await.value().is_null());
    terminal.hook(&sender, "SessionEnd");
    assert!(hook("SessionEnd", true).await.is_null());
    assert!(
        !terminal
            .cli()
            .args(["--session", "agy", &id, "agent", "list"])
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
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("mail");
        serde_json::from_slice(&std::fs::read(root.join(file)).unwrap()).unwrap()
    };
    let claude = Uuid::new_v4().to_string();
    let codex = Uuid::new_v4().to_string();
    let agy = Uuid::new_v4().to_string();
    let hook = |agent: &str, id: &str, event: &str| {
        let manifest = plugin(&format!("{agent}.json"));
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
    let monitor = plugin("monitors.json");
    let command = monitor[0]["command"].as_str().unwrap();
    std::fs::write(
        terminal.endpoint.folder().join("mail-cli"),
        concat!(env!("CARGO_BIN_EXE_vvorkflow-server"), "\n"),
    )
    .unwrap();
    // The session marks a workspace shell. Only the conversation ID
    // can identify the monitor when the private key is unavailable.
    let mut by_conversation = {
        let mut sh = process("sh");
        sh.env_remove("VVORKFLOW_CLI")
            .env_remove("VVORKFLOW_MAILBOX_KEY")
            .env("CLAUDE_CODE_SESSION_ID", &claude)
            .args(["-c", command]);
        Monitor::start(sh)
    };
    let mut monitor = {
        let mut sh = process("sh");
        sh.args(["-c", command]);
        Monitor::start(sh)
    };
    let start = hook("claude", &claude, "SessionStart");
    assert_eq!(start, hook("claude", &claude, "SessionStart"));
    hook("codex", &codex, "SessionStart");
    let agy_start = agy_hook(
        &terminal,
        json!({"hookEventName":"SessionStart","conversationId":agy}),
    );
    assert!(
        agy_start["injectSteps"][0]["systemMessage"]["systemMessage"]
            .as_str()
            .unwrap()
            .contains("one direct vv command")
    );
    let as_agent = |key: &str, id: &str| {
        let mut c = cli();
        c.env(key, id);
        c
    };
    let list = terminal.list("CODEX_THREAD_ID", &codex);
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
            &["dm", "send", id, "hello", "--key", "review"],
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
    // A monitor runs until Claude Code stops it with the session, also after
    // the run ends (docs/architecture/mail.md, "Agent registration").
    for listener in [&mut monitor, &mut by_conversation] {
        listener.runs(1, "SessionEnd").await;
    }
    drop((monitor, by_conversation));
    let remaining = execute(
        terminal.cli(),
        &["--session", "agy", &agy, "agent", "list"],
        None,
    );
    assert_eq!(remaining["peers"].as_array().unwrap().len(), 1);
    assert_eq!(remaining["peers"][0]["agent"], "codex");
    assert_eq!(remaining["peers"][0]["id"], list["self"]);
    hook("codex", &codex, "SessionEnd");
    let wrong = terminal
        .cli()
        .args(["--session", "agy", &codex, "agent", "list"])
        .output()
        .unwrap();
    assert!(!wrong.status.success());
    assert_eq!(
        execute(
            terminal.cli(),
            &["--session", "agy", &agy, "agent", "list"],
            None
        )["peers"],
        json!([])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn trusted_engines_exchange_mail_across_workspaces_until_removed() {
    let token = Token::new(&Uuid::new_v4().to_string()).unwrap();
    let (remote, port) = remote_listener(&token).await;
    let left = Terminal::new("code", None).await;
    let right = Terminal::new("checks", Some(remote)).await;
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
        false,
    )
    .await;
    let right = Terminal::open(
        "checks",
        None,
        Some(DirectListener::new(b, target, remote).unwrap()),
        false,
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
    let view = || Request::ReadMail(ReadMail {});
    // The audit of the ledger of an agent on one engine.
    let ledger = |id: &str| {
        Request::ReadMailHistory(ReadMailHistory {
            target: Some(MailHistoryTarget {
                kind: MailHistoryKind::Agent,
                id: id.to_owned(),
            }),
            ..ReadMailHistory::default()
        })
    };
    let a = Uuid::new_v4().to_string();
    let b = Uuid::new_v4().to_string();
    let run = |args: &[&str]| execute(left.agent(&a), args, None);
    let read = |args: &[&str]| execute(right.agent(&b), args, None);
    right.hook(&b, "SessionStart");
    assert_eq!(right.list("CLAUDE_CODE_SESSION_ID", &b)["peers"], json!([]));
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
    let list = left.list("CLAUDE_CODE_SESSION_ID", &a);
    let remote = &list["peers"][0];
    assert_eq!(remote["workspace"], "checks");
    assert_eq!(remote["platform"], std::env::consts::OS);
    assert_eq!(discovered["peers"][0]["id"], list["self"]);
    let to = remote["id"].as_str().unwrap();
    let room_a = |args: &[&str]| left.room("CLAUDE_CODE_SESSION_ID", &a, args);
    let room_b = |args: &[&str]| right.room("CLAUDE_CODE_SESSION_ID", &b, args);
    let send = || run(&["dm", "send", &to[..4], "check build", "--key", "key"]);
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    mac.stream(move |bytes: Vec<u8>| {
        let _ = tx.send(bytes);
    });
    let before = mac.request(view()).await.unwrap();
    assert_eq!(before["runs"].as_array().unwrap().len(), 2);
    assert!(before.get("messages").is_none());
    assert_eq!(before["runs"][1]["remote"]["machine"], before["machine"]);
    let own = list["self"].as_str().unwrap();
    let records = |page: Value| page["records"].clone();
    assert_eq!(records(mac.request(ledger(own)).await.unwrap()), json!([]));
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
    // Each engine keeps the part that crossed it.
    let received = records(windows.request(ledger(to)).await.unwrap());
    assert_eq!(received[0]["from"]["workspace"], "code");
    assert_eq!(received[0]["body"], "check build");
    let delivered = records(mac.request(ledger(own)).await.unwrap());
    assert_eq!(delivered[0]["to"][0]["party"]["workspace"], "checks");
    assert_eq!(delivered[0]["id"], sent["id"]);
    let id = sent["id"].as_str().unwrap();
    let mut listener = right
        .event(&b)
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
    let reply = || read(&["dm", "reply", &id[..4], "passed", "--key", "reply"]);
    let response = reply();
    assert_eq!(run(&["inbox"])[0]["reply_to"], id);
    assert_eq!(read(&["ack", &id[..4]])["remaining"], 0);
    assert_eq!(reply()["id"], response["id"]);
    // Drop the route and establish a new connection before retrying.
    configure_mail(&left.endpoint, Vec::new()).await.unwrap();
    right.peers(&b, 0).await;
    assert!(status().await.unwrap().mail.unwrap().connected.is_empty());
    configure_connections(&left.endpoint, vec![(address, credential)])
        .await
        .unwrap();
    left.peers(&a, 1).await;
    assert_eq!(send(), json!({"id":id,"duplicate":true, "key":"key"}));
    assert_eq!(read(&["inbox"]), json!([]));
    for (client, agent) in [(&mac, own), (&windows, to)] {
        let records = records(client.request(ledger(agent)).await.unwrap());
        assert_eq!(records.as_array().unwrap().len(), 2);
        assert_eq!(records[0]["replyTo"], id);
        assert_eq!(records[1]["body"], "check build");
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
    // The history of the recipient has its reply and the acknowledged DM.
    let history = read(&["dm", "list", "--limit", "1"]);
    assert_eq!(history["messages"][0]["id"], response["id"]);
    assert_eq!(history["messages"][0]["reply_to"], id);
    let cursor = history["next_cursor"].as_str().unwrap();
    let history = read(&["dm", "list", "--limit", "1", "--cursor", cursor]);
    assert_eq!(history["messages"][0]["id"], id);
    assert!(history["messages"][0]["to"][0]["acked_ms"].is_u64());
    assert!(history["next_cursor"].is_null());
    run(&["ack", response["id"].as_str().unwrap()]);
    room_a(&["join", "cross-1", "Review"]);
    let event = |args: &[&str]| execute(left.event(&a), args, None);
    assert_eq!(
        event(&["list"])["subscriptions"],
        json!(["dm.received", "room.message"])
    );
    assert_eq!(
        event(&["sub", "room.*"])["subscriptions"],
        json!([
            "dm.received",
            "room.message",
            "room.join",
            "room.leave",
            "room.describe"
        ])
    );
    room_b(&["join", "cross-1"]);
    let synced = |who: &Terminal, native: &str, description: &str| {
        let start = std::time::Instant::now();
        loop {
            let list = who.room("CLAUDE_CODE_SESSION_ID", native, &["list"]);
            if list["rooms"][0]["members"]
                .as_array()
                .is_some_and(|m| m.len() == 2)
                && list["rooms"][0]["description"] == description
            {
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    synced(right, &b, "Review");
    synced(left, &a, "Review");
    let change = run(&["inbox"]);
    assert_eq!(change[0]["event"], "room.join");
    assert_eq!(change[0]["agent"], to);
    run(&["ack", change[0]["id"].as_str().unwrap()]);
    room_b(&["describe", "cross-1", "Review the build"]);
    synced(left, &a, "Review the build");
    synced(right, &b, "Review the build");
    let change = run(&["inbox"]);
    assert_eq!(change[0]["event"], "room.describe");
    assert!(change[0].get("body").is_none());
    run(&["ack", change[0]["id"].as_str().unwrap()]);
    assert_eq!(
        event(&["unsub", "room.describe"])["subscriptions"],
        json!(["dm.received", "room.message", "room.join", "room.leave"])
    );
    let members = room_a(&["list", "cross-1"]);
    assert_eq!(members["members"].as_array().unwrap().len(), 2);
    assert!(
        members["members"]
            .as_array()
            .unwrap()
            .iter()
            .any(|member| member["id"] == to && member["workspace"] == "checks")
    );
    let broadcast = || room_b(&["send", "cross-1", "done", "--key", "announce"]);
    let batch = broadcast();
    assert_eq!(batch["deliveries"][0]["receipt"]["duplicate"], false);
    assert_eq!(broadcast()["deliveries"][0]["receipt"]["duplicate"], true);
    let inbox = run(&["inbox"]);
    assert_eq!(inbox[0]["broadcast"], true);
    assert_eq!(inbox[0]["room"], "cross-1");
    assert_eq!(inbox.as_array().unwrap().len(), 1);
    assert_eq!(run(&["inbox"]).as_array().unwrap().len(), 1);
    // The history of the sender has the received reply and its sent DM.
    assert_eq!(
        ids(&run(&["dm", "list"])),
        [response["id"].clone(), json!(id)]
    );
    let parent = inbox[0]["id"].as_str().unwrap();
    room_a(&["reply", &parent[..8], "thanks"]);
    let received = read(&["inbox"]);
    assert_eq!(received[0]["reply_to"], parent);
    read(&["ack", received[0]["id"].as_str().unwrap()]);
    assert_eq!(read(&["inbox"]), json!([]));
    room_a(&["leave", "cross-1"]);
    assert_eq!(run(&["ack", parent])["remaining"], 0);
    let later = read(&["dm", "list"])["messages"][0]["id"].clone();
    run(&["dm", "send", to, "after leaving"]);
    let first = read(&["dm", "list", "--limit", "1"]);
    let cursor = first["next_cursor"].as_str().unwrap();
    assert_eq!(
        read(&["dm", "list", "--cursor", cursor])["messages"][0]["id"],
        later
    );
    // Each visible agent: the later run of the other engine is no contact.
    event(&["sub", "agent.*", "--all"]);
    let agent_inbox = || run(&["inbox"]);
    assert_eq!(agent_inbox(), json!([]));
    right.hook(&b, "SessionEnd");
    left.peers(&a, 0).await;
    assert_eq!(agent_inbox()[0]["event"], "agent.offline");
    assert_eq!(agent_inbox()[0]["agent"], to);
    let c = Uuid::new_v4().to_string();
    right.hook(&c, "SessionStart");
    let replacement = left.peers(&a, 1).await;
    let next = replacement["peers"][0]["id"].as_str().unwrap();
    assert_ne!(to, next);
    assert_eq!(agent_inbox()[1]["event"], "agent.online");
    assert_eq!(agent_inbox()[1]["agent"], next);
    assert!(
        !left
            .agent(&a)
            .args(["dm", "send", next, "check build", "--key", "key"])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(send()["id"], id);
    assert_eq!(execute(right.agent(&c), &["inbox"], None), json!([]));
    configure_mail(&left.endpoint, Vec::new()).await.unwrap();
    assert_eq!(left.list("CLAUDE_CODE_SESSION_ID", &a)["peers"], json!([]));
    right.peers(&c, 0).await;
    assert!(
        !left
            .agent(&a)
            .args(["dm", "send", next, "test"])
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
    client.stream(move |bytes: Vec<u8>| {
        let _ = tx.send(bytes);
    });
    let read = || {
        client.request(Request::ReadAgentUsage(ReadAgentUsage {
            refresh: false,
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn register_without_terminal_variables_is_private_idempotent_and_revocable() {
    let terminal = Terminal::new("registration", None).await;
    let native = Uuid::new_v4().to_string();
    let cli = |group: &str, session: &str| {
        let mut cmd = terminal.command(env!("CARGO_BIN_EXE_vvorkflow-server"));
        cmd.env_remove("VVORKFLOW_CLI")
            .env_remove("VVORKFLOW_MAILBOX_KEY")
            .env_remove("VVORKFLOW_SESSION")
            .args(["--session", "codex", session, group]);
        cmd
    };
    let agent = |args: &[&str]| execute(cli("agent", &native), args, None);
    let wrong = cli("agent", &native)
        .args(["register", "--workspace", "unrelated"])
        .output()
        .unwrap();
    assert!(!wrong.status.success());
    let first = agent(&["register"]);
    let id = first["id"].as_str().unwrap();
    assert_ne!(id, native);
    assert_eq!(first, json!({"id":id}));
    let me = agent(&["whoami"]);
    assert_eq!(me["id"], id);
    assert_eq!(me["agent"], "codex");
    assert_eq!(me["workspace"], "registration");
    assert!(me.get("key").is_none());
    assert!(
        !cli("agent", id)
            .arg("unregister")
            .output()
            .unwrap()
            .status
            .success()
    );
    execute(cli("room", &native), &["join", "sample"], None);
    assert_eq!(agent(&["register"]), first);
    assert_eq!(
        execute(cli("room", &native), &["list"], None)["joined"],
        json!(["sample"])
    );
    let credential = || {
        std::fs::read_dir(terminal.endpoint.folder())
            .unwrap()
            .flatten()
            .find(|entry| entry.file_name().to_string_lossy().contains("-mail-Codex-"))
            .map(|entry| entry.path())
    };
    let file = credential().unwrap();
    let original = std::fs::read(&file).unwrap();
    assert_ne!(Uuid::from_slice(&original).unwrap().to_string(), id);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o077, 0);
    }
    assert_eq!(agent(&["unregister"]), json!({"unregistered":true}));
    assert!(!file.exists());
    assert!(
        !cli("agent", &native)
            .arg("whoami")
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(agent(&["register"]), first);
    assert_ne!(std::fs::read(&file).unwrap(), original);
    assert_eq!(
        execute(cli("room", &native), &["list"], None)["joined"],
        json!(["sample"])
    );
    terminal.shell.kill();
    tokio::time::timeout(Duration::from_secs(5), async {
        while file.exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stale_daemon_environment_cannot_choose_between_workspaces() {
    let terminal = Terminal::new("alpha", None).await;
    let client = EngineClient::new(terminal.endpoint.clone(), || panic!("already running"));
    let b = client
        .request(Request::CreateSession(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: None,
            workspace: Some("beta".into()),
        }))
        .await
        .unwrap();
    let id = Uuid::new_v4().to_string();
    let cmd = || {
        let mut c = terminal.agents();
        // A real but unrelated terminal key is inherited from alpha.
        c.env("CODEX_THREAD_ID", &id);
        c
    };
    let error = cmd().arg("register").output().unwrap();
    assert!(!error.status.success());
    let reason = String::from_utf8_lossy(&error.stderr);
    assert!(reason.contains("--workspace"));
    assert!(reason.contains("alpha") && reason.contains("beta"));
    let first = execute(cmd(), &["register", "--workspace", "beta"], None);
    assert_eq!(execute(cmd(), &["whoami"], None)["workspace"], "beta");
    assert_eq!(execute(cmd(), &["register"], None), first);
    assert!(
        !cmd()
            .args(["register", "--workspace", "alpha"])
            .output()
            .unwrap()
            .status
            .success()
    );
    terminal.shell.kill();
    assert_eq!(execute(cmd(), &["whoami"], None)["id"], first["id"]);
    execute(cmd(), &["unregister"], None);
    client
        .request(Request::KillSession(vvorkflow_protocol::SessionRef {
            session: b["id"].as_str().unwrap().into(),
        }))
        .await
        .unwrap();
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agents_in_two_terminals_in_the_same_directory_have_independent_lifetimes() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use vvorkflow_protocol::{SessionRef, WriteSession};

    let t = Terminal::new("shared", None).await;
    let client = EngineClient::new(t.endpoint.clone(), || panic!("already running"));
    let second = client
        .request(Request::CreateSession(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: None,
            workspace: Some("shared".into()),
        }))
        .await
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let a = Uuid::new_v4().to_string();
    let b = Uuid::new_v4().to_string();
    let c = Uuid::new_v4().to_string();
    let agent = |native: &str, args: &[&str]| {
        let mut command = t.agents();
        command.env("CLAUDE_CODE_SESSION_ID", native);
        execute(command, args, None)
    };
    // A detached hook has no console. Pin it to the actual shell later.
    let first = agent(&a, &["register"]);
    assert_eq!(agent(&a, &["whoami"])["terminal"], Value::Null);
    t.room("CLAUDE_CODE_SESSION_ID", &a, &["join", "shared-room"]);
    let root = t.endpoint.folder().parent().unwrap();
    for (session, native) in [(&t.session, &a), (&t.session, &b), (&second, &c)] {
        let cli = env!("CARGO_BIN_EXE_vvorkflow-server").replace('\'', "'\\''");
        let script = format!(
            "XDG_RUNTIME_DIR=\"$PWD\" VVORKFLOW_SESSION=wrong VVORKFLOW_MAILBOX_KEY=wrong '{cli}' --session claude {native} agent register >{native}.tmp && mv {native}.tmp {native}\r"
        );
        client
            .request(Request::WriteSession(WriteSession {
                session: session.clone(),
                data: STANDARD.encode(script),
            }))
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            while !root.join(native).exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(agent(native, &["whoami"])["terminal"], *session);
    }
    assert_eq!(agent(&a, &["whoami"])["id"], first["id"]);
    assert_eq!(
        t.room("CLAUDE_CODE_SESSION_ID", &a, &["list"])["joined"],
        json!(["shared-room"])
    );
    // No native identity in a terminal with two agents, then a stale
    // identity from the other terminal. Neither may select a sender.
    let cli = env!("CARGO_BIN_EXE_vvorkflow-server").replace('\'', "'\\''");
    let checks = format!(
        "(unset CODEX_THREAD_ID CLAUDE_CODE_SESSION_ID; export XDG_RUNTIME_DIR=\"$PWD\"; '{cli}' agent whoami >out 2>ambiguous; CLAUDE_CODE_SESSION_ID={c} '{cli}' agent whoami >>out 2>stale; touch checked)\r"
    );
    t.shell.write(checks.as_bytes()).unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !root.join("checked").exists() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert!(std::fs::read(root.join("out")).unwrap().is_empty());
    assert!(
        std::fs::read_to_string(root.join("ambiguous"))
            .unwrap()
            .contains("ambiguous")
    );
    assert!(
        std::fs::read_to_string(root.join("stale"))
            .unwrap()
            .contains("another terminal")
    );
    let survivor = agent(&c, &["whoami"]);
    assert_ne!(survivor["id"], first["id"]);
    let mut wrong = t.agents();
    assert!(
        !wrong
            .env("CLAUDE_CODE_SESSION_ID", &a)
            .args(["register", "--terminal", &second])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(
        agent(&c, &["register", "--terminal", &second])["id"],
        survivor["id"]
    );
    execute(
        t.agent(&a),
        &["dm", "send", survivor["id"].as_str().unwrap(), "keep me"],
        None,
    );
    assert_eq!(
        t.list("CLAUDE_CODE_SESSION_ID", &c)["peers"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    t.hook(&b, "SessionEnd");
    assert_eq!(
        t.list("CLAUDE_CODE_SESSION_ID", &c)["peers"][0]["id"],
        first["id"]
    );
    t.shell.kill();
    t.peers(&c, 0).await;
    assert_eq!(agent(&c, &["whoami"]), survivor);
    assert_eq!(execute(t.agent(&c), &["inbox"], None)[0]["body"], "keep me");
    client
        .request(Request::KillSession(SessionRef { session: second }))
        .await
        .unwrap();
}

// Claude Code on Windows starts each hook and tool shell in a new hidden
// console. Start them the same way from a PowerShell harness in a terminal.
// With a depth of 1, a second PowerShell is the harness, and the shell did
// not start it directly, like a shared daemon. The event `whoami` runs
// `agent whoami` with the native identity, as a tool shell of the harness.
#[cfg(windows)]
const HIDDEN_HOOK: &str = r#"param([string]$Cli, [string]$Agent, [string]$Native, [int]$Depth, [string]$Event, [string]$Out)
$ErrorActionPreference = 'Stop'
$env:LOCALAPPDATA = (Get-Location).Path
if ($Depth -gt 0) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath $Cli $Agent $Native ($Depth - 1) $Event $Out
    exit $LASTEXITCODE
}
if ($Event -eq 'whoami') {
    $env:CLAUDE_CODE_SESSION_ID = $Native
    $command = 'agent whoami'
} else {
    # The input writer of PowerShell 5.1 adds a byte order mark with a UTF-8
    # console. Give the hook its event from a file. `SessionEnd:clear` also
    # sets the start source and the end reason.
    $name, $detail = $Event.Split(':')
    $extra = if ($detail) { ",`"source`":`"$detail`",`"reason`":`"$detail`"" } else { '' }
    $bytes = [Text.Encoding]::ASCII.GetBytes("{`"hook_event_name`":`"$name`",`"session_id`":`"$Native`"$extra}")
    [IO.File]::WriteAllBytes((Join-Path (Get-Location).Path "$Out.json"), $bytes)
    $command = "agent hook $Agent <$Out.json"
}
$start = [Diagnostics.ProcessStartInfo]::new($env:ComSpec, "/d /c `"`"$Cli`" $command`"")
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$hook = [Diagnostics.Process]::Start($start)
$errors = $hook.StandardError.ReadToEndAsync()
$output = $hook.StandardOutput.ReadToEnd()
$hook.WaitForExit()
Set-Content -LiteralPath "$Out.tmp" -Value "$($hook.ExitCode) $output $($errors.Result)"
Move-Item -LiteralPath "$Out.tmp" -Destination $Out -Force
"#;

// Run in the PTY as the harness. Hooks lead a new session. In a tool
// invocation, the shell leads the new session and the CLI is its child.
#[cfg(unix)]
#[test]
fn detached_hook_fixture() {
    use std::io::{Seek, Write};
    use std::os::unix::process::CommandExt;

    let Ok(args) = std::env::var("VVORKFLOW_TEST_HOOK") else {
        return;
    };
    let [agent, native, event, out]: [&str; 4] =
        args.split(',').collect::<Vec<_>>().try_into().unwrap();
    let cli = env!("CARGO_BIN_EXE_vvorkflow-server");
    let mut child = if event == "whoami" {
        let mut shell = Command::new("/bin/sh");
        shell.env("CLAUDE_CODE_SESSION_ID", native).args([
            "-c",
            r#""$0" agent whoami; exit $?"#,
            cli,
        ]);
        shell
    } else {
        let (name, detail) = event.split_once(':').unwrap_or((event, ""));
        let mut input = json!({"hook_event_name":name,"session_id":native});
        if !detail.is_empty() {
            input["source"] = json!(detail);
            input["reason"] = json!(detail);
        }
        let mut file = tempfile::tempfile().unwrap();
        write!(file, "{input}").unwrap();
        file.rewind().unwrap();
        let mut hook = Command::new(cli);
        hook.args(["agent", "hook", agent]).stdin(file);
        hook
    };
    child
        .env_remove("CODEX_THREAD_ID")
        .env("XDG_RUNTIME_DIR", std::env::current_dir().unwrap());
    // SAFETY: setsid is async-signal-safe. The child has not yet called exec.
    unsafe {
        child.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let result = child.output().unwrap();
    let code = result.status.code().unwrap();
    let stdout = String::from_utf8(result.stdout).unwrap();
    let stderr = String::from_utf8(result.stderr).unwrap();
    let tmp = format!("{out}.tmp");
    std::fs::write(&tmp, format!("{code} {stdout} {stderr}")).unwrap();
    std::fs::rename(tmp, out).unwrap();
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn detached_hooks_find_only_the_terminal_of_a_claude_harness() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use vvorkflow_protocol::{SessionRef, WriteSession};

    #[cfg(windows)]
    start_powershell().await;
    let t = Terminal::new("hidden", None).await;
    let client = EngineClient::new(t.endpoint.clone(), || panic!("already running"));
    // A second live terminal in the same folder makes the folder ambiguous.
    let b = client
        .request(Request::CreateSession(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: None,
            workspace: Some("hidden".into()),
        }))
        .await
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let a = t.session.clone();
    let root = t.endpoint.folder().parent().unwrap();
    #[cfg(windows)]
    std::fs::write(root.join("hidden.ps1"), HIDDEN_HOOK).unwrap();
    #[cfg(windows)]
    let cli = env!("CARGO_BIN_EXE_vvorkflow-server");
    #[cfg(unix)]
    let fixture = std::env::current_exe()
        .unwrap()
        .display()
        .to_string()
        .replace('\'', "'\\''");
    let wait = async |name: &str| {
        tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                if let Ok(output) = std::fs::read_to_string(root.join(name)) {
                    break output;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap()
    };
    let write = async |session: &str, line: String| {
        client
            .request(Request::WriteSession(WriteSession {
                session: session.to_owned(),
                data: STANDARD.encode(line),
            }))
            .await
            .unwrap();
    };
    #[cfg(windows)]
    // ConPTY can consume the first input of the new shell. Repeat a marker
    // until the shell runs it.
    tokio::time::timeout(Duration::from_secs(30), async {
        while !root.join("b-ready").exists() {
            write(&b, "echo ready> b-ready\r".into()).await;
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await
    .unwrap();
    // Returns the exit code of the hook or command and its output.
    let run = async |session: &str, agent: &str, native: &str, depth: u8, event: &str| {
        let out = Uuid::new_v4().to_string();
        #[cfg(windows)]
        let line = format!(
            "powershell.exe -NoProfile -ExecutionPolicy Bypass -File hidden.ps1 \"{cli}\" {agent} {native} {depth} {event} {out}\r"
        );
        #[cfg(unix)]
        let line = {
            assert_eq!(depth, 0);
            format!(
                "env VVORKFLOW_TEST_HOOK={agent},{native},{event},{out} '{fixture}' --exact detached_hook_fixture\r"
            )
        };
        write(session, line).await;
        let output = wait(&out).await;
        let (code, text) = output.split_once(' ').unwrap();
        (code.parse::<i32>().unwrap(), text.to_owned())
    };
    let start = async |session: &str, agent: &str, depth: u8| {
        let native = Uuid::new_v4().to_string();
        let (code, text) = run(session, agent, &native, depth, "SessionStart").await;
        assert_eq!(code, 0, "{text}");
        native
    };
    let whoami = |key: &str, native: &str| {
        let mut command = t.agents();
        command.env(key, native);
        execute(command, &["whoami"], None)
    };
    let claude = "CLAUDE_CODE_SESSION_ID";
    // Each terminal finds its own harness, not the first terminal.
    let x = start(&a, "claude", 0).await;
    assert_eq!(whoami(claude, &x)["terminal"], a);
    let y = start(&b, "claude", 0).await;
    assert_eq!(whoami(claude, &y)["terminal"], b);
    // A tool shell can use the identity of its own terminal only.
    let (code, text) = run(&a, "claude", &x, 0, "whoami").await;
    assert_eq!(code, 0, "{text}");
    assert!(text.contains(&a), "{text}");
    let (code, text) = run(&b, "claude", &x, 0, "whoami").await;
    assert_ne!(code, 0, "{text}");
    assert!(text.contains("another terminal"), "{text}");
    // The same conversation from the other terminal can neither take nor
    // end the registration, its rooms or its mail.
    let id = whoami(claude, &x)["id"].clone();
    t.room(claude, &x, &["join", "hidden-room"]);
    execute(
        t.agent(&y),
        &["dm", "send", id.as_str().unwrap(), "keep me"],
        None,
    );
    let (code, text) = run(&b, "claude", &x, 0, "SessionStart").await;
    assert_ne!(code, 0, "{text}");
    let (code, text) = run(&b, "claude", &x, 0, "SessionEnd").await;
    assert_eq!(code, 0, "{text}");
    let me = whoami(claude, &x);
    assert_eq!(
        (&me["id"], &me["terminal"]),
        (&id, &Value::String(a.clone()))
    );
    assert_eq!(
        t.room(claude, &x, &["list"])["joined"],
        json!(["hidden-room"])
    );
    assert_eq!(execute(t.agent(&x), &["inbox"], None)[0]["body"], "keep me");
    // The end in its own terminal releases it.
    let (code, text) = run(&a, "claude", &x, 0, "SessionEnd").await;
    assert_eq!(code, 0, "{text}");
    let mut gone = t.agents();
    gone.env(claude, &x);
    assert!(!gone.arg("whoami").output().unwrap().status.success());
    // `/clear` starts a conversation with a new ID in the same terminal. Only
    // that start receives the rooms and pending mail, and only once.
    let old = start(&a, "claude", 0).await;
    let old_id = whoami(claude, &old)["id"].as_str().unwrap().to_owned();
    t.room(claude, &old, &["join", "clear-room"]);
    execute(t.agent(&y), &["dm", "send", &old_id, "carry me"], None);
    let (code, text) = run(&a, "claude", &old, 0, "SessionEnd:clear").await;
    assert_eq!(code, 0, "{text}");
    let elsewhere = Uuid::new_v4().to_string();
    let new = Uuid::new_v4().to_string();
    let again = Uuid::new_v4().to_string();
    for (session, native) in [(&b, &elsewhere), (&a, &new), (&a, &again)] {
        let (code, text) = run(session, "claude", native, 0, "SessionStart:clear").await;
        assert_eq!(code, 0, "{text}");
    }
    let rooms = |native: &str| t.room(claude, native, &["list"])["joined"].clone();
    let inbox = |native: &str| execute(t.agent(native), &["inbox"], None);
    let stale = t.agent(&y).args(["dm", "send", &old_id, "lost"]).output();
    let new_id = whoami(claude, &new)["id"].clone();
    let received = inbox(&new);
    let old_send_failed = !stale.unwrap().status.success();
    println!(
        "new_id_differs={} new_rooms={} new_inbox={} elsewhere={}/{} again={}/{} old_id_send_failed={old_send_failed}",
        new_id != old_id.as_str(),
        rooms(&new),
        received[0]["body"],
        rooms(&elsewhere),
        inbox(&elsewhere),
        rooms(&again),
        inbox(&again),
    );
    assert_ne!(new_id, old_id.as_str());
    assert_eq!(rooms(&new), json!(["clear-room"]));
    assert_eq!(received[0]["body"], "carry me");
    for other in [&elsewhere, &again] {
        assert_eq!((rooms(other), inbox(other)), (json!([]), json!([])));
    }
    assert!(old_send_failed);
    // An end that its processes cannot place in the terminal moves nothing.
    // The next clear start there gets only the warning.
    let unplaced = start(&a, "claude", 0).await;
    t.room(claude, &unplaced, &["join", "clear-room"]);
    let end = json!({"hook_event_name":"SessionEnd","session_id":unplaced,"reason":"clear"});
    execute(t.agents(), &["hook", "claude"], Some(end));
    let warned = Uuid::new_v4().to_string();
    let (code, text) = run(&a, "claude", &warned, 0, "SessionStart:clear").await;
    assert_eq!(code, 0, "{text}");
    let warning = inbox(&warned);
    println!(
        "unplaced_end rooms={} inbox={}",
        rooms(&warned),
        warning[0]["event"]
    );
    assert_eq!(rooms(&warned), json!([]));
    assert_eq!(warning[0]["event"], "mail.unavailable");
    #[cfg(windows)]
    {
        // Only the shell's own child can identify the terminal.
        let nested = start(&a, "claude", 1).await;
        assert_eq!(whoami(claude, &nested)["terminal"], Value::Null);
    }
    // A Codex daemon that this shell started can serve the other terminal.
    let codex = start(&a, "codex", 0).await;
    assert_eq!(whoami("CODEX_THREAD_ID", &codex)["terminal"], Value::Null);
    client
        .request(Request::KillSession(SessionRef { session: b }))
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn short_commands_share_one_inbox_and_return_reusable_keys() {
    let terminal = Terminal::new("short", None).await;
    let a = Uuid::new_v4().to_string();
    let b = Uuid::new_v4().to_string();
    terminal.hook(&a, "SessionStart");
    terminal.hook(&b, "SessionStart");
    let send = |args: &[&str]| execute(terminal.agent(&a), args, None);
    let read = |args: &[&str]| execute(terminal.agent(&b), args, None);
    let id = read(&["agent", "whoami"])["id"]
        .as_str()
        .unwrap()
        .to_string();
    read(&["event", "sub", "room.join"]);
    read(&["room", "join", "vvorkflow-frontend"]);
    send(&["room", "join", "vvorkflow-frontend"]);
    let dm = send(&["dm", "send", &id[..4], "hello"]);
    let key = dm["key"].as_str().unwrap();
    assert!(Uuid::parse_str(key).is_ok());
    assert_eq!(
        send(&["dm", "send", &id[..4], "hello", "--key", key])["duplicate"],
        true
    );
    let batch = send(&["room", "send", "vvorkflow-frontend", "review ready"]);
    assert_ne!(batch["key"], dm["key"]);
    assert_eq!(batch["deliveries"].as_array().unwrap().len(), 1);
    let inbox = read(&["inbox"]);
    assert_eq!(inbox.as_array().unwrap().len(), 3);
    assert_eq!(inbox[0]["id"], dm["id"]);
    assert_eq!(inbox[1]["room"], "vvorkflow-frontend");
    assert_eq!(inbox[2]["event"], "room.join");
    let reply = read(&["dm", "reply", &dm["id"].as_str().unwrap()[..8], "thanks"]);
    assert_eq!(send(&["inbox"])[0]["id"], reply["id"]);
    for (n, item) in inbox.as_array().unwrap().iter().enumerate() {
        assert_eq!(
            read(&["ack", &item["id"].as_str().unwrap()[..8]])["remaining"],
            2 - n
        );
    }
    assert_eq!(read(&["inbox"]), json!([]));
    let history = read(&["dm", "list"]);
    assert_eq!(ids(&history), [reply["id"].clone(), dm["id"].clone()]);
    assert!(history["messages"][1]["to"][0]["acked_ms"].is_u64());
}

/// Read a batch command's JSON lines, including partial results on failure.
fn batch(command: Command, args: &[&str], success: bool) -> Vec<Value> {
    let run = finish(command, args, None);
    assert!(
        run.closed && run.status.is_some_and(|s| s.success() == success),
        "{run}"
    );
    std::str::from_utf8(&run.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap_or_else(|_| panic!("{run}")))
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn acknowledgments_report_each_id_in_order_and_continue_after_errors() {
    let terminal = Terminal::new("ack", None).await;
    let a = Uuid::new_v4().to_string();
    let b = Uuid::new_v4().to_string();
    terminal.hook(&a, "SessionStart");
    terminal.hook(&b, "SessionStart");
    let read = |args: &[&str]| execute(terminal.agent(&b), args, None);
    let id = read(&["agent", "whoami"]);
    let send = |body: &str| {
        execute(
            terminal.agent(&a),
            &["dm", "send", id["id"].as_str().unwrap(), body],
            None,
        )
    };
    let messages = ["one", "two", "three", "four"].map(send);
    let [first, second, third, fourth] = messages.each_ref().map(|m| m["id"].as_str().unwrap());
    let short = &first[..12];
    let lines = batch(
        terminal.agent(&b),
        &["ack", short, "bad", second, first],
        false,
    );
    assert_eq!(lines.len(), 5);
    assert_eq!(lines[0], json!({"id":short,"ok":true}));
    assert_eq!(lines[2], json!({"id":second,"ok":true}));
    for (index, input) in [(1, "bad"), (3, first)] {
        assert_eq!(lines[index]["id"], input);
        assert_eq!(lines[index]["ok"], false);
        assert!(lines[index]["error"].is_string());
    }
    assert_eq!(lines[4], json!({"remaining":2}));
    let failed = batch(terminal.agent(&b), &["ack", first, second], false);
    assert_eq!(failed.len(), 2);
    assert!(failed.iter().all(|result| result["ok"] == false));
    let lines = batch(terminal.agent(&b), &["ack", fourth, third], true);
    assert_eq!(
        lines,
        [
            json!({"id":fourth,"ok":true}),
            json!({"id":third,"ok":true}),
            json!({"remaining":0}),
        ]
    );
    assert_eq!(read(&["inbox"]), json!([]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn inbox_ack_prints_one_batch_and_leaves_the_rest_pending() {
    let terminal = Terminal::new("inbox", None).await;
    let a = Uuid::new_v4().to_string();
    let b = Uuid::new_v4().to_string();
    terminal.hook(&a, "SessionStart");
    terminal.hook(&b, "SessionStart");
    let read = |args: &[&str]| execute(terminal.agent(&b), args, None);
    let send = |args: &[&str]| execute(terminal.agent(&a), args, None);
    let id = read(&["agent", "whoami"]);
    read(&["event", "unsub", "dm.received"]);
    for n in 0..8 {
        send(&[
            "dm",
            "send",
            id["id"].as_str().unwrap(),
            &format!("muted {n}"),
        ]);
    }
    read(&["event", "sub", "room.join"]);
    read(&["room", "join", "project-build"]);
    send(&["room", "join", "project-build"]);
    let before = read(&["inbox"]);
    assert_eq!(before[0]["event"], "room.join");
    assert_eq!(before.as_array().unwrap().len(), 8);
    // A failed write of the array must not consume even its first item.
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let mut command = terminal.agent(&b);
    only_standard_streams(&mut command);
    let output = command
        .args(["inbox", "--ack"])
        .stdout(writer)
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert_eq!(read(&["inbox"]), before);

    let lines = batch(terminal.agent(&b), &["inbox", "--ack"], true);
    assert_eq!(lines.len(), 10);
    assert_eq!(lines[0], before);
    for (index, item) in before.as_array().unwrap().iter().enumerate() {
        assert_eq!(lines[index + 1], json!({"id":item["id"], "ok":true}));
    }
    assert_eq!(lines[9], json!({"remaining":1,"drained":true}));
    let pending = read(&["inbox"]);
    assert_eq!(pending[0]["body"], "muted 7");
    assert_eq!(
        read(&["ack", pending[0]["id"].as_str().unwrap()]),
        json!({"remaining":0})
    );
    assert_eq!(read(&["inbox", "--ack"]), json!([]));
}

/// The message IDs of a history page, newest first.
fn ids(page: &Value) -> Vec<Value> {
    let messages = page["messages"].as_array().unwrap();
    messages
        .iter()
        .map(|message| message["id"].clone())
        .collect()
}

// Antigravity passes one command to sh or cmd.exe. Keep vv off PATH to
// verify that the workspace supplies the executable.
fn agy_command(terminal: &Terminal, start: bool) -> Command {
    let config: Value = serde_json::from_str(include_str!("../mail/hooks.json")).unwrap();
    let hooks = &config["vpager"];
    let handler = if start {
        &hooks["SessionStart"][0]
    } else {
        assert_eq!(hooks["PreToolUse"][0]["matcher"], "^run_command$");
        &hooks["PreToolUse"][0]["hooks"][0]
    };
    let line = handler["command"].as_str().unwrap();
    #[cfg(unix)]
    let mut command = terminal.command("/bin/sh");
    #[cfg(unix)]
    command.args(["-c", line]);
    #[cfg(windows)]
    let mut command = terminal.command("cmd.exe");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command
            .args(["/D", "/S", "/C"])
            .raw_arg(format!(r#""{line}""#));
    }
    command.env("PATH", terminal.endpoint.folder());
    command
}

fn agy_hook(terminal: &Terminal, event: Value) -> Value {
    let command = agy_command(terminal, event["hookEventName"] == "SessionStart");
    execute(command, &[], Some(event))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mail_hooks_are_silent_outside_a_workspace_even_in_the_same_folder() {
    let t = Terminal::new("same-folder", None).await;
    let native = Uuid::new_v4();
    std::fs::write(
        t.endpoint.folder().join("mail-cli"),
        concat!(env!("CARGO_BIN_EXE_vvorkflow-server"), "\n"),
    )
    .unwrap();
    let outside = |mut c: Command| {
        c.env_remove("VVORKFLOW_SESSION")
            .env_remove("VVORKFLOW_MAILBOX_KEY")
            .env_remove("VVORKFLOW_CLI")
            .env("TERM_PROGRAM", "other")
            .env("CLAUDE_CODE_SESSION_ID", native.to_string());
        c
    };
    for start in [true, false] {
        let output = outside(agy_command(&t, start)).output().unwrap();
        assert!(output.status.success(), "{output:?}");
        assert!(
            output.stdout.is_empty() && output.stderr.is_empty(),
            "{output:?}"
        );
    }
    #[cfg(unix)]
    {
        let plugin: Value = serde_json::from_str(include_str!("../mail/claude.json")).unwrap();
        let monitors: Value = serde_json::from_str(include_str!("../mail/monitors.json")).unwrap();
        for line in [
            &plugin["hooks"]["SessionStart"][0]["hooks"][0]["command"],
            &plugin["hooks"]["SessionEnd"][0]["hooks"][0]["command"],
        ] {
            let output = outside(t.command("/bin/sh"))
                .args(["-c", line.as_str().unwrap()])
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
            assert!(
                output.stdout.is_empty() && output.stderr.is_empty(),
                "{output:?}"
            );
        }
        // The monitor stays silent until Claude Code stops it.
        let mut sh = outside(t.command("/bin/sh"));
        sh.args(["-c", monitors[0]["command"].as_str().unwrap()]);
        Monitor::start(sh)
            .runs(0, "a start outside a workspace")
            .await;
    }
    for agent in ["claude", "codex", "agy"] {
        let event = json!({"hook_event_name":"SessionStart","session_id":native,"hookEventName":"SessionStart","conversationId":native,"cwd":t._base.path()});
        // The hook exits before it reads its input. Writing to a pipe
        // would race with that exit, so the input comes from a file.
        let input = t._base.path().join(format!("{agent}-event.json"));
        std::fs::write(&input, event.to_string()).unwrap();
        let output = outside(t.agents())
            .args(["hook", agent])
            .stdin(std::fs::File::open(&input).unwrap())
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert!(
            output.stdout.is_empty() && output.stderr.is_empty(),
            "{output:?}"
        );
    }
    let unregistered = agy_hook(
        &t,
        json!({"hookEventName":"PreToolUse","conversationId":native,"toolCall":{"name":"run_command","args":{"CommandLine":"vv inbox"}}}),
    );
    assert!(unregistered.is_null());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn antigravity_qualifies_only_its_own_vv_commands() {
    let t = Terminal::new("agy-tools", None).await;
    let native = Uuid::new_v4();
    let other = Uuid::new_v4();
    let start = agy_hook(
        &t,
        json!({"hookEventName":"SessionStart","conversationId":native}),
    );
    assert!(start.to_string().contains("before vv ack"));
    assert!(!start.to_string().contains(&native.to_string()));
    let rewrite = |line: &str| {
        agy_hook(
            &t,
            json!({"hookEventName":"PreToolUse","conversationId":native,"rootConversationId":native,"toolCall":{"name":"run_command","args":{"CommandLine":line}}}),
        )
    };
    for line in [
        "echo vv inbox",
        "vversion help",
        "git status",
        "vv help",
        "vvx inbox",
    ] {
        assert!(rewrite(line).is_null());
    }
    let line = "  vv dm send 0123 '안녕하세요, world'";
    assert_eq!(
        rewrite(line),
        json!({"overwrite":{"CommandLine":format!("  vv --session agy {native} dm send 0123 '안녕하세요, world'")}})
    );
    assert_eq!(
        rewrite(&format!("vv --session agy {other} inbox"))["decision"],
        "deny"
    );
    assert!(rewrite(&format!("vv --session agy {native} inbox")).is_null());
    let result = rewrite("vv agent whoami");
    let args: Vec<_> = result["overwrite"]["CommandLine"]
        .as_str()
        .unwrap()
        .split_whitespace()
        .skip(1)
        .collect();
    let mut cli = t.cli();
    cli.env("CODEX_THREAD_ID", other.to_string());
    let me = execute(cli, &args, None);
    assert_eq!(me["agent"], "agy");
    assert!(start.to_string().contains(me["id"].as_str().unwrap()));
}

// In a workspace the hook must report an outage after the retry deadline.
// A detached hook outside a workspace still exits silently.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_workspace_start_reports_a_missing_engine_after_the_retry_deadline() {
    let mut terminal = Terminal::new("no-engine", None).await;
    terminal.server.task.abort();
    let _ = (&mut terminal.server.task).await;
    let native = Uuid::new_v4().to_string();
    let result = run(
        terminal.agents(),
        &["hook", "claude"],
        Some(json!({"hook_event_name":"SessionStart","session_id":native})),
    )
    .await;
    assert!(
        result.closed && result.status.is_some_and(|s| !s.success()),
        "{result}"
    );
    assert!(result.stdout.is_empty(), "{result}");
    assert!(
        String::from_utf8_lossy(&result.stderr).contains("The vvorkflow engine is not available."),
        "{result}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_workspace_start_retries_an_engine_that_is_restarting() {
    let mut terminal = Terminal::restartable("starting").await;
    let native = Uuid::new_v4().to_string();
    let start = run(
        terminal.agents(),
        &["hook", "claude"],
        Some(json!({"hook_event_name":"SessionStart","session_id":native})),
    );
    let ((), result) = tokio::join!(biased; terminal.restart(Duration::from_millis(600)), start);
    let value = result.value();
    assert!(
        value["hookSpecificOutput"]["additionalContext"]
            .as_str()
            .unwrap()
            .starts_with("Workspace mail ID ")
    );
    assert!(terminal.list("CLAUDE_CODE_SESSION_ID", &native)["self"].is_string());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn commands_need_a_single_valid_harness_identity() {
    let t = Terminal::new("identity", None).await;
    let native = Uuid::new_v4().to_string();
    t.hook(&native, "SessionStart");
    let valid = t.list("CLAUDE_CODE_SESSION_ID", &native);
    assert!(valid["self"].is_string());
    for second in [None, Some("not-an-id"), Some(native.as_str())] {
        let mut cli = t.cli();
        if let Some(value) = second {
            cli.env("CLAUDE_CODE_SESSION_ID", &native)
                .env("CODEX_THREAD_ID", value);
        }
        let result = cli.args(["agent", "whoami"]).output().unwrap();
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resumed_agent_keeps_pending_mail_but_never_retargets_old_replies() {
    let t = Terminal::new("resume", None).await;
    let a = Uuid::new_v4().to_string();
    let b = Uuid::new_v4().to_string();
    let alice = |args: &[&str]| execute(t.agent(&a), args, None);
    let bob = |args: &[&str]| execute(t.agent(&b), args, None);
    let sender = alice(&["agent", "register"]);
    let first = bob(&["agent", "register"]);
    let to = first["id"].as_str().unwrap();
    let from = sender["id"].as_str().unwrap();
    alice(&["room", "join", "project-test"]);
    bob(&["room", "join", "project-test"]);
    let old = bob(&["dm", "send", from, "before"]);
    let before = alice(&["dm", "send", to, "delivery", "--key", "sent"]);
    let group = alice(&["room", "send", "project-test", "group", "--key", "group"]);
    assert_eq!(group["deliveries"][0]["to"], to);
    assert_eq!(bob(&["inbox"])[0]["from"], from);
    bob(&["agent", "unregister"]);
    assert_eq!(bob(&["agent", "register"]), first);
    assert_eq!(bob(&["room", "list"])["joined"], json!(["project-test"]));
    // The history stays with the public agent across the resume.
    assert_eq!(
        ids(&bob(&["dm", "list"])),
        [before["id"].clone(), old["id"].clone()]
    );
    let restored = bob(&["inbox"]);
    assert_eq!(restored[0]["id"], before["id"]);
    assert_eq!(restored[1]["id"], group["deliveries"][0]["receipt"]["id"]);
    for item in restored.as_array().unwrap() {
        bob(&["ack", item["id"].as_str().unwrap()]);
    }
    let retry = alice(&["dm", "send", to, "delivery", "--key", "sent"]);
    assert_eq!(retry["id"], before["id"]);
    assert_eq!(retry["duplicate"], true);
    assert_eq!(
        alice(&["room", "send", "project-test", "group", "--key", "group"])["deliveries"][0]["receipt"]
            ["duplicate"],
        true
    );
    let late = t
        .agent(&a)
        .args(["dm", "reply", old["id"].as_str().unwrap(), "late"])
        .output()
        .unwrap();
    assert!(!late.status.success());
    assert_eq!(bob(&["inbox"]), json!([]));
    let new = alice(&["dm", "send", to, "after"]);
    assert_eq!(bob(&["inbox"])[0]["id"], new["id"]);
    assert_eq!(alice(&["agent", "list"])["peers"][0]["id"], to);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_engines_resume_with_a_pending_batch() {
    use std::io::{BufRead, BufReader};
    let token = Token::new(&Uuid::new_v4().to_string()).unwrap();
    let (remote, port) = remote_listener(&token).await;
    let left = Terminal::new("alpha", None).await;
    let right = Terminal::new("beta", Some(remote)).await;
    let a = Uuid::new_v4().to_string();
    let b = Uuid::new_v4().to_string();
    let send = |args: &[&str]| execute(left.agent(&a), args, None);
    let read = |args: &[&str]| execute(right.agent(&b), args, None);
    right.hook(&b, "SessionStart");
    read(&["room", "join", "test-team"]);
    configure_mail(&left.endpoint, vec![(format!("127.0.0.1:{port}"), token)])
        .await
        .unwrap();
    left.hook(&a, "SessionStart");
    let found = left.peers(&a, 1).await;
    let to = found["peers"][0]["id"].as_str().unwrap();
    send(&["room", "join", "test-team"]);
    let mut listener = right
        .event(&b)
        .arg("listen")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let stream = listener.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stream).lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let notice = || rx.recv_timeout(Duration::from_secs(3)).ok();
    send(&["dm", "send", to, "first"]);
    let first = notice();
    let opened = read(&["inbox"]);
    let sent = send(&["room", "send", "test-team", "second"]);
    assert_eq!(sent["deliveries"][0]["receipt"]["duplicate"], false);
    let second = notice();
    let before = read(&["inbox"]);
    right.hook(&b, "SessionEnd");
    listener.wait().unwrap();
    right.hook(&b, "SessionStart");
    let same = read(&["agent", "whoami"])["id"] == to;
    let joined = read(&["room", "list"])["joined"].clone();
    let after = read(&["inbox"]);
    println!(
        "first={first:?} opened={} second={second:?}",
        opened.as_array().unwrap().len()
    );
    println!(
        "same_public_id={same} joined={joined} pending_before={} pending_after={}",
        before.as_array().unwrap().len(),
        after.as_array().unwrap().len()
    );
    assert_eq!(first.as_deref(), Some("vvorkflow: new mail."));
    assert_eq!(second, first);
    assert!(same);
    assert_eq!(joined, json!(["test-team"]));
    assert_eq!(before, after);
    configure_mail(&left.endpoint, vec![]).await.unwrap();
}

/// A `vv agent monitor` as Claude Code starts it for the plugin: it runs
/// until the session ends, and Claude Code shows each line of its output
/// and its end to the model.
struct Monitor {
    child: std::process::Child,
    output: Arc<std::sync::Mutex<String>>,
}

impl Monitor {
    fn start(mut command: Command) -> Self {
        use std::io::Read;
        only_standard_streams(&mut command);
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let output = Arc::new(std::sync::Mutex::new(String::new()));
        let streams: [Box<dyn Read + Send>; 2] = [
            Box::new(child.stdout.take().unwrap()),
            Box::new(child.stderr.take().unwrap()),
        ];
        for mut stream in streams {
            let output = output.clone();
            std::thread::spawn(move || {
                let mut buffer = [0; 1024];
                while let Ok(n @ 1..) = stream.read(&mut buffer) {
                    output
                        .lock()
                        .unwrap()
                        .push_str(&String::from_utf8_lossy(&buffer[..n]));
                }
            });
        }
        Self { child, output }
    }

    /// The monitor of the Claude Code conversation `native` in `terminal`.
    fn of(terminal: &Terminal, native: &str) -> Self {
        let mut command = terminal.cli();
        command
            .env("CLAUDE_CODE_SESSION_ID", native)
            .args(["agent", "monitor"]);
        Self::start(command)
    }

    /// Checks, after a moment for a late end or line, that the monitor still
    /// runs and gave only `notices` notices of new mail.
    async fn runs(&mut self, notices: usize, after: &str) {
        tokio::time::sleep(Duration::from_millis(700)).await;
        let output = self.output.lock().unwrap().clone();
        assert!(
            self.child.try_wait().unwrap().is_none(),
            "The monitor ended after {after}: {output:?}"
        );
        assert_eq!(
            output.lines().collect::<Vec<_>>(),
            vec!["vvorkflow: new mail."; notices],
            "after {after}"
        );
    }

    /// Waits for `notices` notices of new mail, at most 10 seconds.
    async fn notified(&mut self, notices: usize) {
        let output = self.output.clone();
        let _ = tokio::time::timeout(Duration::from_secs(10), async {
            while output.lock().unwrap().lines().count() < notices {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        self.runs(notices, "new mail").await;
    }
}

impl Drop for Monitor {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Sends a message from the Claude Code conversation `from` to the one of
/// `to`, which both run in `terminal`.
fn mail(terminal: &Terminal, from: &str, to: &str) {
    let address = terminal.list("CLAUDE_CODE_SESSION_ID", to)["self"]
        .as_str()
        .unwrap()
        .to_owned();
    let key = Uuid::new_v4().to_string();
    let sent = execute(
        sender(terminal, from, "dm"),
        &["send", &address, "hello", "--key", &key],
        None,
    );
    assert!(sent["id"].is_string(), "{sent}");
}

/// A command of the Codex run `native`, without the variables of the
/// terminal, so that the run never has the key of a Claude Code monitor.
fn sender(terminal: &Terminal, native: &str, group: &str) -> Command {
    let mut command = terminal.command(env!("CARGO_BIN_EXE_vvorkflow-server"));
    command
        .env_remove("VVORKFLOW_CLI")
        .env_remove("VVORKFLOW_MAILBOX_KEY")
        .env_remove("VVORKFLOW_SESSION")
        .args(["--session", "codex", native, group]);
    command
}

/// Registers the Codex run `native`, which sends the mail of a test.
fn register_sender(terminal: &Terminal, native: &str) {
    let registered = execute(sender(terminal, native, "agent"), &["register"], None);
    assert!(registered["id"].is_string(), "{registered}");
}

// Claude Code keeps the plugin monitor of a session when the user resumes
// another conversation in it: the conversation of the monitor ends, and the
// resumed one registers in the same terminal. The monitor follows it, with
// no output (docs/architecture/mail.md, "Agent registration").
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_mail_monitor_follows_a_resumed_conversation_without_output() {
    let terminal = Terminal::new("resume", None).await;
    let (first, resumed, sender) = (
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    );
    register_sender(&terminal, &sender);
    let mut monitor = Monitor::of(&terminal, &first);
    monitor.runs(0, "a start before the registration").await;
    terminal.hook(&first, "SessionStart");
    monitor.runs(0, "SessionStart").await;
    terminal.hook(&first, "SessionEnd");
    monitor.runs(0, "SessionEnd").await;
    terminal.hook_input(json!({
        "hook_event_name":"SessionStart","session_id":resumed,"source":"resume"
    }));
    monitor
        .runs(0, "the SessionStart of the resumed conversation")
        .await;
    mail(&terminal, &sender, &resumed);
    monitor.notified(1).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_mail_monitor_follows_a_cleared_conversation_without_output() {
    let terminal = Terminal::new("clear", None).await;
    let (first, cleared, sender) = (
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    );
    register_sender(&terminal, &sender);
    let mut monitor = Monitor::of(&terminal, &first);
    monitor.runs(0, "a start before the registration").await;
    terminal.hook(&first, "SessionStart");
    terminal.hook_input(json!({
        "hook_event_name":"SessionEnd","session_id":first,"reason":"clear"
    }));
    terminal.hook_input(json!({
        "hook_event_name":"SessionStart","session_id":cleared,"source":"clear"
    }));
    monitor.runs(0, "/clear").await;
    mail(&terminal, &sender, &cleared);
    monitor.notified(1).await;
}

/// The input of a SessionStart hook of Claude Code with its `source`.
fn session_start(native: &str, source: &str) -> Value {
    json!({"hook_event_name":"SessionStart","session_id":native,"source":source})
}

// Claude Code gives the SessionEnd hook a short time, so the SessionStart
// of the next conversation can reach the engine before the end of the run
// of the previous one. The continuation takes over the monitor at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_continuation_takes_over_the_mail_monitor_before_a_delayed_session_end() {
    let terminal = Terminal::new("late-end", None).await;
    let (first, cleared, sender) = (
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    );
    register_sender(&terminal, &sender);
    terminal.hook(&first, "SessionStart");
    let mut monitor = Monitor::of(&terminal, &first);
    monitor.runs(0, "SessionStart").await;
    terminal.hook_input(session_start(&cleared, "clear"));
    mail(&terminal, &sender, &cleared);
    monitor.notified(1).await;
    terminal.hook_input(json!({
        "hook_event_name":"SessionEnd","session_id":first,"reason":"clear"
    }));
    monitor.runs(1, "the delayed SessionEnd").await;
    // The monitor still follows the continuation.
    mail(&terminal, &sender, &cleared);
    monitor.notified(2).await;
}

// A SessionEnd that never reaches the engine leaves the earlier run
// registered. A resume into another conversation takes over the monitor,
// and the earlier run keeps its mail for a later resume back to it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_resume_takes_over_the_mail_monitor_without_a_session_end_and_back() {
    let terminal = Terminal::new("no-end", None).await;
    let (first, resumed, sender) = (
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    );
    register_sender(&terminal, &sender);
    terminal.hook(&first, "SessionStart");
    let mut monitor = Monitor::of(&terminal, &first);
    monitor.runs(0, "SessionStart").await;
    terminal.hook_input(session_start(&resumed, "resume"));
    mail(&terminal, &sender, &resumed);
    monitor.notified(1).await;
    // The earlier conversation is still registered, and its mail waits.
    mail(&terminal, &sender, &first);
    monitor
        .runs(1, "mail for the superseded conversation")
        .await;
    // A /resume back to it takes over the monitor again, with that mail.
    terminal.hook_input(session_start(&first, "resume"));
    monitor.notified(2).await;
    mail(&terminal, &sender, &resumed);
    monitor
        .runs(2, "mail for the conversation that was left")
        .await;
}

// A run that ends while the monitor follows another one forgets its notice:
// when its conversation resumes, the new run announces its mail, also the
// mail that came while the monitor followed the other run.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_resumed_run_announces_the_mail_of_its_conversation_after_an_end_elsewhere() {
    let terminal = Terminal::new("resume-new-run", None).await;
    let (first, other, sender) = (
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    );
    register_sender(&terminal, &sender);
    terminal.hook(&first, "SessionStart");
    let mut monitor = Monitor::of(&terminal, &first);
    monitor.runs(0, "SessionStart").await;
    mail(&terminal, &sender, &first);
    monitor.notified(1).await;
    terminal.hook_input(session_start(&other, "resume"));
    mail(&terminal, &sender, &first);
    monitor
        .runs(
            1,
            "mail for a conversation that the monitor does not follow",
        )
        .await;
    terminal.hook_input(json!({
        "hook_event_name":"SessionEnd","session_id":first,"reason":"resume"
    }));
    monitor
        .runs(1, "the delayed SessionEnd of that conversation")
        .await;
    terminal.hook_input(session_start(&first, "resume"));
    monitor.notified(2).await;
}

/// Runs the hook of Claude Code with `input` without the key of the
/// terminal, as a run that does not inherit the variables of the terminal.
fn hook_without_key(terminal: &Terminal, input: Value) -> Value {
    let mut command = terminal.agents();
    command.env_remove("VVORKFLOW_MAILBOX_KEY");
    execute(command, &["hook", "claude"], Some(input))
}

// A continuation takes over the monitor only with the key of the terminal
// that its own registration gave. A resume without the key never takes
// over, also for a conversation that registered with the key before.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_resume_without_the_key_of_the_terminal_never_takes_over_the_mail_monitor() {
    let terminal = Terminal::new("resume-no-key", None).await;
    let (first, other, sender) = (
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    );
    register_sender(&terminal, &sender);
    terminal.hook(&other, "SessionStart");
    terminal.hook(&first, "SessionStart");
    let mut monitor = Monitor::of(&terminal, &first);
    monitor.runs(0, "SessionStart").await;
    hook_without_key(&terminal, session_start(&other, "resume"));
    mail(&terminal, &sender, &other);
    monitor.runs(0, "mail for a resume without the key").await;
    mail(&terminal, &sender, &first);
    monitor.notified(1).await;
}

// The reverse: a conversation that registered without the key, and then
// resumes with the key of the terminal, takes over the monitor.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_resume_with_the_key_of_the_terminal_takes_over_the_mail_monitor() {
    let terminal = Terminal::new("resume-key", None).await;
    let (first, other, sender) = (
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    );
    register_sender(&terminal, &sender);
    hook_without_key(&terminal, session_start(&other, "startup"));
    terminal.hook(&first, "SessionStart");
    let mut monitor = Monitor::of(&terminal, &first);
    monitor.runs(0, "SessionStart").await;
    terminal.hook_input(session_start(&other, "resume"));
    mail(&terminal, &sender, &other);
    monitor.notified(1).await;
}

// The monitor remembers the notice of each run that it followed. After a
// resume into another conversation and back, with no new mail, the batch
// of the first conversation gets no second notice.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_resume_back_gives_no_second_notice_for_the_same_batch() {
    let terminal = Terminal::new("resume-back", None).await;
    let (first, other, sender) = (
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    );
    register_sender(&terminal, &sender);
    terminal.hook(&first, "SessionStart");
    let mut monitor = Monitor::of(&terminal, &first);
    monitor.runs(0, "SessionStart").await;
    mail(&terminal, &sender, &first);
    monitor.notified(1).await;
    terminal.hook_input(session_start(&other, "resume"));
    monitor.runs(1, "a resume into an empty conversation").await;
    terminal.hook_input(session_start(&first, "resume"));
    monitor.runs(1, "a resume back with no new mail").await;
    mail(&terminal, &sender, &first);
    monitor.notified(2).await;
}

// A nested Claude Code run, such as `claude -p` in a tool call, starts with
// the source startup in the same terminal. It never takes over the monitor,
// also when it is the only run left after the followed run ends, and a
// Codex resume in the same terminal changes nothing either.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_nested_run_never_takes_over_the_mail_monitor() {
    let terminal = Terminal::new("nested", None).await;
    let (first, nested, cleared, codex, sender) = (
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    );
    register_sender(&terminal, &sender);
    terminal.hook(&first, "SessionStart");
    let mut monitor = Monitor::of(&terminal, &first);
    monitor.runs(0, "SessionStart").await;
    terminal.hook_input(session_start(&nested, "startup"));
    execute(
        terminal.agents(),
        &["hook", "codex"],
        Some(session_start(&codex, "resume")),
    );
    mail(&terminal, &sender, &nested);
    monitor.runs(0, "mail for the nested run").await;
    terminal.hook_input(json!({
        "hook_event_name":"SessionEnd","session_id":first,"reason":"clear"
    }));
    mail(&terminal, &sender, &nested);
    monitor
        .runs(0, "mail for the nested run after the end")
        .await;
    // The real continuation of the session takes over.
    terminal.hook_input(session_start(&cleared, "clear"));
    mail(&terminal, &sender, &cleared);
    monitor.notified(1).await;
    mail(&terminal, &sender, &nested);
    monitor.runs(1, "more mail for the nested run").await;
}

// The monitor can start before the SessionStart hook registers the
// conversation, also long before it, and a compaction or a repeated
// SessionStart registers it again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_mail_monitor_waits_for_a_late_and_repeated_registration() {
    let terminal = Terminal::new("late", None).await;
    let (native, sender) = (Uuid::new_v4().to_string(), Uuid::new_v4().to_string());
    register_sender(&terminal, &sender);
    let mut monitor = Monitor::of(&terminal, &native);
    // The engine once gave up on a monitor after 30 seconds without a run.
    tokio::time::sleep(Duration::from_secs(32)).await;
    monitor
        .runs(0, "a start long before the registration")
        .await;
    terminal.hook(&native, "SessionStart");
    terminal.hook_input(json!({
        "hook_event_name":"SessionStart","session_id":native,"source":"compact"
    }));
    terminal.hook(&native, "SessionStart");
    monitor.runs(0, "repeated registrations").await;
    mail(&terminal, &sender, &native);
    monitor.notified(1).await;
}

// Another Claude Code run in the same terminal, such as a parent session,
// never gives notices to a monitor whose conversation registers later. The
// run of its own conversation wins as soon as it exists.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_mail_monitor_takes_its_own_conversation_and_never_another_run_of_its_terminal() {
    let terminal = Terminal::new("own", None).await;
    let (other, own, sender) = (
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    );
    register_sender(&terminal, &sender);
    terminal.hook(&other, "SessionStart");
    let mut monitor = Monitor::of(&terminal, &own);
    monitor.runs(0, "a start before the registration").await;
    mail(&terminal, &sender, &other);
    monitor.runs(0, "mail for another conversation").await;
    terminal.hook(&own, "SessionStart");
    mail(&terminal, &sender, &own);
    monitor.notified(1).await;
    mail(&terminal, &sender, &other);
    monitor.runs(1, "more mail for another conversation").await;
}

// A monitor without a conversation waits while two Claude Code runs have the
// key of its terminal, and takes the one that is left when the other ends.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_mail_monitor_takes_the_only_run_left_in_its_terminal() {
    let terminal = Terminal::new("left", None).await;
    let (first, second, sender) = (
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    );
    register_sender(&terminal, &sender);
    terminal.hook(&first, "SessionStart");
    terminal.hook(&second, "SessionStart");
    let mut monitor = Monitor::start({
        let mut command = terminal.cli();
        command.args(["agent", "monitor"]);
        command
    });
    mail(&terminal, &sender, &second);
    monitor.runs(0, "mail while two runs have the key").await;
    terminal.hook(&first, "SessionEnd");
    monitor.notified(1).await;
}

// A short outage of the engine, such as a restart or a handover, loses the
// connection of the monitor. It connects again without output, and follows
// the next registration of its conversation.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_mail_monitor_outlives_a_short_outage_of_the_engine() {
    let mut terminal = Terminal::restartable("outage").await;
    let (native, sender) = (Uuid::new_v4().to_string(), Uuid::new_v4().to_string());
    terminal.hook(&native, "SessionStart");
    let mut monitor = Monitor::of(&terminal, &native);
    monitor.runs(0, "SessionStart").await;
    terminal.restart(Duration::from_secs(2)).await;
    monitor.runs(0, "an outage of the engine").await;
    register_sender(&terminal, &sender);
    terminal.hook(&native, "SessionStart");
    mail(&terminal, &sender, &native);
    monitor.notified(1).await;
}

// Outside a workspace terminal, the command of the plugin monitor gives no
// notice at all: it stays silent until Claude Code ends it with the session.
#[test]
fn the_monitor_command_stays_silent_without_a_workspace_terminal() {
    let monitors: Value = serde_json::from_str(include_str!("../mail/monitors.json")).unwrap();
    let command = monitors[0]["command"].as_str().unwrap();
    let mut sh = Command::new("sh");
    sh.env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .args(["-c", command]);
    if let Some(home) = std::env::var_os("HOME") {
        sh.env("HOME", home);
    }
    // Claude Code runs the command in Git Bash on Windows; a computer without
    // sh cannot run it.
    if Command::new("sh").arg("-c").arg("exit 0").status().is_err() {
        eprintln!("No sh on this computer: the test does nothing.");
        return;
    }
    let mut monitor = Monitor::start(sh);
    std::thread::sleep(Duration::from_secs(2));
    let output = monitor.output.lock().unwrap().clone();
    assert!(
        monitor.child.try_wait().unwrap().is_none(),
        "The command ended: {output:?}"
    );
    assert_eq!(output, "");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_claude_question_and_permission_defer_the_monitor_together() {
    let t = Terminal::new("claude-holds", None).await;
    let (native, sender) = (Uuid::new_v4().to_string(), Uuid::new_v4().to_string());
    t.hook(&native, "SessionStart");
    register_sender(&t, &sender);
    let mut monitor = Monitor::of(&t, &native);
    let hook = |event: &str, name: &str| {
        t.hook_input(json!({
            "session_id":native, "hook_event_name":event,"tool_name":name,
            "tool_use_id":"call", "tool_input":{}, "prompt":"vvorkflow: new mail."
        }))
    };
    hook("PreToolUse", "AskUserQuestion");
    hook("PermissionRequest", "Bash");
    mail(&t, &sender, &native);
    hook("UserPromptSubmit", "");
    hook("PostToolUseFailure", "AskUserQuestion");
    monitor.runs(0, "permission still open").await;
    hook("PostToolUse", "Bash");
    monitor.notified(1).await;
    hook("Stop", "");
    monitor.runs(1, "repeated clear").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_antigravity_question_defers_event_listen_until_its_own_end() {
    let t = Terminal::new("agy-holds", None).await;
    let (native, from) = (Uuid::new_v4().to_string(), Uuid::new_v4().to_string());
    agy_hook(
        &t,
        json!({"hookEventName":"SessionStart","conversationId":native}),
    );
    register_sender(&t, &from);
    let cli = || {
        let mut c = t.cli();
        c.args(["--session", "agy", &native]);
        c
    };
    let address = execute(cli(), &["agent", "whoami"], None)["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut command = cli();
    command.args(["event", "listen"]);
    let mut listener = Monitor::start(command);
    let hook = |event: &str, id: &str| {
        agy_hook(
            &t,
            json!({
                "hookEventName":event, "conversationId":native,
                "toolCall":{"id":id,"name":"ask_question"}
            }),
        )
    };
    hook("PreToolUse", "first");
    execute(
        sender(&t, &from, "dm"),
        &["send", &address, "waiting"],
        None,
    );
    hook("PostToolUse", "other");
    listener.runs(0, "another tool ended").await;
    hook("PostToolUse", "first");
    listener.notified(1).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn optional_prompt_hooks_succeed_with_a_stale_registration_or_no_engine() {
    let mut t = Terminal::restartable("prompt-outage").await;
    let native = Uuid::new_v4().to_string();
    t.hook(&native, "SessionStart");
    let file = std::fs::read_dir(t.endpoint.folder())
        .unwrap()
        .flatten()
        .find(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .contains("-mail-Claude-")
        })
        .unwrap()
        .path();
    // Model a credential left behind by a previous engine.
    t.restart(Duration::from_millis(100)).await;
    for offline in [false, true] {
        if offline {
            t.server.stop();
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        std::fs::write(&file, Uuid::new_v4().as_bytes()).unwrap();
        for event in [
            "PreToolUse",
            "PermissionRequest",
            "PostToolUse",
            "UserPromptSubmit",
            "Stop",
        ] {
            assert!(t.hook_input(json!({"session_id":native, "hook_event_name":event, "tool_name":"AskUserQuestion", "tool_use_id":"call"})).is_null());
        }
    }
}

#[cfg(unix)]
#[test]
fn optional_hooks_are_silent_when_an_older_cli_rejects_the_event() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let cli = dir.path().join("old cli");
    std::fs::write(
        &cli,
        "#!/bin/sh\ntouch called\necho 'Unsupported mailbox hook.' >&2\nexit 1\n",
    )
    .unwrap();
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
    let claude: Value = serde_json::from_str(include_str!("../mail/claude.json")).unwrap();
    let agy: Value = serde_json::from_str(include_str!("../mail/hooks.json")).unwrap();
    let codex: Value = serde_json::from_str(include_str!("../mail/codex.json")).unwrap();
    assert!(claude["hooks"].get("Notification").is_none());
    for handler in [
        &claude["hooks"]["PermissionRequest"][0]["hooks"][0],
        &codex["hooks"]["hooks"]["PermissionRequest"][0]["hooks"][0],
        &agy["vpager"]["PostToolUse"][0]["hooks"][0],
        &agy["vpager"]["Stop"][0],
    ] {
        let output = Command::new("/bin/sh")
            .current_dir(dir.path())
            .env("VVORKFLOW_SESSION", "terminal")
            .env("VVORKFLOW_CLI", &cli)
            .args(["-c", handler["command"].as_str().unwrap()])
            .output()
            .unwrap();
        std::fs::remove_file(dir.path().join("called")).unwrap();
        assert!(
            output.status.success() && output.stdout.is_empty() && output.stderr.is_empty(),
            "{output:?}"
        );
    }
}
