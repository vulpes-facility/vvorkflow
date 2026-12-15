//! Exercise plugin hooks and CLI commands against an actual workspace shell.
//! No agent account or external service participates in this test.
#![cfg(unix)]
use serde_json::{Value, json};
use std::{
    io::Write,
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};
use uuid::Uuid;
use vvorkflow_engine::Engine;
use vvorkflow_protocol::CreateSession;
use vvorkflow_server::{Endpoint, Limits, serve};

fn execute(mut command: Command, args: &[&str], input: Option<Value>) -> Value {
    let mut child = command
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    if let Some(value) = input {
        write!(child.stdin.take().unwrap(), "{value}").unwrap();
    }
    let result = child.wait_with_output().unwrap();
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hooks_and_cli_exchange_mail_and_release_registrations() {
    let base = tempfile::tempdir_in("/tmp").unwrap();
    let root = base.path().canonicalize().unwrap();
    let endpoint = Endpoint::in_folder(root.join("vvorkflow"));
    let engine = Arc::new(Engine::new(&root).unwrap());
    let shared = engine.clone();
    let server =
        tokio::spawn(async move { serve(&endpoint, shared, Limits::default(), None).await });
    let session = engine
        .create_session(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: None,
            workspace: Some("one".into()),
        })
        .unwrap();
    let shell = engine.sessions().get(&session.id).unwrap();
    shell
        .write(b"printf %s \"$VVORKFLOW_MAILBOX_KEY\" > key.tmp && mv key.tmp key\r")
        .unwrap();
    let key = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Ok(key) = std::fs::read_to_string(root.join("key")) {
                break key;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    let binary = env!("CARGO_BIN_EXE_vvorkflow-server");
    let process = |program: &str| {
        let mut c = Command::new(program);
        c.env_clear()
            .env("VVORKFLOW_CLI", binary)
            .env("XDG_RUNTIME_DIR", &root)
            .env("VVORKFLOW_MAILBOX_KEY", &key)
            .env("VVORKFLOW_SESSION", &session.id)
            .env("PATH", "/usr/bin:/bin");
        c
    };
    let cli = || {
        let mut c = process(binary);
        c.arg("msg");
        c
    };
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
        let command = manifest["hooks"][event][0]["hooks"][0]["command"]
            .as_str()
            .unwrap();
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
    assert_eq!(notice.lines().count(), 1);
    assert!(notice.contains("new mail") && !notice.contains("hello"));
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
    shell.kill();
    server.abort();
}
