//! `vv ide launch` on a real engine (`docs/architecture/workbench.md`, "IDE
//! actions of agents"): an agent in its own workspace terminal launches a
//! fake agent program. The child gets its variables and its model, registers
//! itself, names its parent, wakes on a Pager message and exits, which frees
//! its place for the next launch.
#[path = "../../vvorkflow-engine/tests/support/programs.rs"]
mod programs;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use vvorkflow_engine::Engine;
use vvorkflow_protocol::{
    AgentCommands, AgentLaunchPolicy, AgentLaunchProfile, LaunchProfiles, MailHistoryKind,
    MailHistoryTarget, OpenFolder, OpenWorkspace, ReadMail, ReadMailHistory, Request,
    ShellLaunchProfile,
};
use vvorkflow_server::{Endpoint, EngineClient, Limits, serve_configured};

const PARENT: &str = "11111111-1111-4111-8111-111111111111";
const CHILD: &str = "22222222-2222-4222-8222-222222222222";
const CLI: &str = env!("CARGO_BIN_EXE_vvorkflow-server");

/// Waits up to 60 s for `check` to give a value, and else fails with the
/// names and sizes of the files that the shells of `root` wrote. Their text
/// can hold a prompt or the environment, so the failure never shows it.
async fn until<T>(root: &Path, what: &str, mut check: impl FnMut() -> Option<T>) -> T {
    for _ in 0..600 {
        if let Some(value) = check() {
            return value;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let mut files = String::new();
    for entry in std::fs::read_dir(root).unwrap().flatten() {
        match entry.metadata() {
            Ok(meta) if meta.is_file() => {
                let name = entry.file_name();
                files += &format!("\n{}: {} bytes", name.to_string_lossy(), meta.len());
            }
            _ => {}
        }
    }
    panic!("Timed out: {what}{files}");
}

/// The text of a file that a shell wrote, once it is there and not empty.
/// Sets the commands of the agent programs of the engine, as the desktop app
/// does for its local engine.
async fn set_commands(client: &EngineClient, commands: Value) {
    let commands: AgentCommands = serde_json::from_value(commands).unwrap();
    client
        .request(Request::SetAgentCommands(commands))
        .await
        .unwrap();
}

fn text(path: &Path) -> Option<String> {
    std::fs::read_to_string(path)
        .ok()
        .filter(|text| !text.trim().is_empty())
}

/// The JSON of a file that a shell wrote, once it is whole.
fn json_file(path: &Path) -> Option<Value> {
    serde_json::from_str(&text(path)?).ok()
}

/// The names of the fields of an answer, for a failure. A failure of this
/// test shows no values of files, answers or terminals, which can hold a
/// prompt or the environment: only fixed labels, names and counts.
fn fields(value: &Value) -> String {
    value
        .as_object()
        .map(|object| object.keys().cloned().collect::<Vec<_>>().join(", "))
        .unwrap_or_else(|| "no object".into())
}

/// A program of the test that runs `lines` in the shell of the system.
fn script(root: &Path, name: &str, lines: &[String]) -> PathBuf {
    #[cfg(windows)]
    {
        let path = root.join(format!("{name}.cmd"));
        let body: String = lines.iter().map(|line| format!("{line}\r\n")).collect();
        programs::write_program(&path, &format!("@echo off\r\n{body}"));
        path
    }
    #[cfg(unix)]
    {
        let path = root.join(name);
        programs::write_program(&path, &format!("#!/bin/sh\n{}\n", lines.join("\n")));
        path
    }
}

/// The lines that point the mail CLI to the engine of the test, as the
/// variable `name` names a conversation.
fn environment(root: &Path, native: &str) -> Vec<String> {
    let root = root.display();
    if cfg!(windows) {
        vec![
            format!("set LOCALAPPDATA={root}"),
            format!("set CLAUDE_CODE_SESSION_ID={native}"),
        ]
    } else {
        vec![format!(
            "export XDG_RUNTIME_DIR='{root}' LOCALAPPDATA='{root}' CLAUDE_CODE_SESSION_ID={native}"
        )]
    }
}

/// The line that runs the mail CLI with `args`, and writes its output to
/// `out` and its errors to `out.err`.
fn cli(root: &Path, args: &str, input: Option<&str>, out: &str) -> String {
    let root = root.display();
    let separator = if cfg!(windows) { '\\' } else { '/' };
    let input = input.map_or(String::new(), |input| {
        format!(" < \"{root}{separator}{input}\"")
    });
    format!(
        "\"{CLI}\" {args}{input} > \"{root}{separator}{out}\" 2> \"{root}{separator}{out}.err\""
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_launched_agent_registers_wakes_by_pager_and_frees_its_place() {
    #[cfg(windows)]
    let base = tempfile::tempdir().unwrap();
    // A short path for the socket of the engine.
    #[cfg(unix)]
    let base = tempfile::tempdir_in("/tmp").unwrap();
    #[cfg(windows)]
    let root = std::path::absolute(base.path()).unwrap();
    #[cfg(unix)]
    let root = base.path().canonicalize().unwrap();
    let project = root.join("project");
    std::fs::create_dir(&project).unwrap();
    for (name, native) in [("hook-parent.json", PARENT), ("hook-child.json", CHILD)] {
        let hook = json!({"hook_event_name": "SessionStart", "session_id": native});
        std::fs::write(root.join(name), hook.to_string()).unwrap();
    }

    // The fake agent: it keeps its variables and its arguments, registers
    // as Claude Code does at its start, and waits for one Pager notice.
    let mut lines = environment(&root, CHILD);
    if cfg!(windows) {
        lines.push(format!(
            "set > \"{}\"",
            root.join("child-env.txt").display()
        ));
        lines.push(format!(
            "echo %* > \"{}\"",
            root.join("child-args.txt").display()
        ));
    } else {
        lines.push(format!("env > '{}'", root.join("child-env.txt").display()));
        lines.push(format!(
            "printf '%s\\n' \"$@\" > '{}'",
            root.join("child-args.txt").display()
        ));
    }
    lines.push(cli(
        &root,
        "agent hook claude",
        Some("hook-child.json"),
        "child-hook.json",
    ));
    lines.push(cli(&root, "event wait", None, "child-wait.txt"));
    let fake = script(&root, "fake-claude", &lines);
    let config = root.join("config");
    std::fs::create_dir(&config).unwrap();
    let settings = config.join("settings.json");

    let endpoint = Endpoint::in_folder(root.join("vvorkflow"));
    let engine = Arc::new(Engine::new(&root).unwrap());
    // This process embeds the engine. Give it the actual private CLI
    // instead of this test executable.
    let bin = root.join("private cli");
    std::fs::create_dir(&bin).unwrap();
    let cli_path = bin.join(if cfg!(windows) { "vv.exe" } else { "vv" });
    if std::fs::hard_link(CLI, &cli_path).is_err() {
        programs::copy_program(Path::new(CLI), &cli_path);
    }
    engine.sessions().set_cli_dir(&bin);
    let server = {
        let (endpoint, engine) = (endpoint.clone(), Arc::clone(&engine));
        tokio::spawn(async move {
            serve_configured(
                &endpoint,
                engine,
                Limits::default(),
                None,
                None,
                Some(settings),
            )
            .await
        })
    };
    for _ in 0..200 {
        if endpoint.connect().await.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let client = EngineClient::new(endpoint.clone(), || panic!("engine already running"));
    // The arguments of Codex set the model, so no policy approves Codex with
    // models.
    set_commands(
        &client,
        json!({
            "claude": {"program": fake, "args": []},
            "codex": {"program": "", "args": "-m gpt-5.5"},
        }),
    )
    .await;
    let policy = AgentLaunchPolicy {
        enabled: true,
        max_concurrent: 1,
        profiles: LaunchProfiles {
            claude: AgentLaunchProfile {
                enabled: true,
                models: vec!["sonnet[1m]".into()],
                default_model: None,
                efforts: vec!["high".into()],
                default_effort: None,
            },
            shell: ShellLaunchProfile { enabled: true },
            ..LaunchProfiles::default()
        },
    };
    let mut conflict = policy.clone();
    conflict.profiles.codex = AgentLaunchProfile {
        enabled: true,
        models: vec!["gpt-5.5".into()],
        ..AgentLaunchProfile::default()
    };
    let refused = client
        .request(Request::SetLaunchPolicy(conflict))
        .await
        .unwrap();
    assert!(
        refused["policy"]["enabled"] == false
            && refused["problems"][0]["profile"] == "codex"
            && refused["problems"][0]["field"] == "models",
        "the conflicting policy was not refused for the models of codex (fields: {})",
        fields(&refused)
    );
    let saved = client
        .request(Request::SetLaunchPolicy(policy))
        .await
        .unwrap();
    assert!(
        saved["problems"] == json!([]),
        "the policy has {} problems",
        saved["problems"].as_array().map_or(0, Vec::len)
    );

    // The terminal of the parent, in its open workspace.
    let project_path = project.to_str().unwrap().to_owned();
    engine
        .open_folder(OpenFolder {
            path: project_path.clone(),
            worktree_root: None,
            approved: Vec::new(),
        })
        .unwrap();
    let workspace = engine
        .open_workspace(OpenWorkspace {
            approve: None,
            watch: None,
            path: project_path,
            picked_folder_version: None,
        })
        .unwrap()
        .key;
    let mut lines = environment(&root, PARENT);
    lines.push(cli(
        &root,
        "agent hook claude",
        Some("hook-parent.json"),
        "parent-hook.json",
    ));
    // zsh reads `[1m]` as a pattern without quotes; cmd.exe keeps them.
    let model = if cfg!(windows) {
        "sonnet[1m]"
    } else {
        "'sonnet[1m]'"
    };
    let prompt = "Review the first file";
    std::fs::write(root.join("prompt.txt"), prompt).unwrap();
    lines.push(cli(
        &root,
        &format!("ide launch claude --model {model} --effort high --prompt -"),
        Some("prompt.txt"),
        "launch-1.json",
    ));
    let parent_script = script(&root, "parent", &lines);
    let mut profile = engine
        .list_profiles(vvorkflow_protocol::ListProfiles {})
        .into_iter()
        .find(|profile| profile.default)
        .unwrap();
    if cfg!(windows) {
        // cmd.exe runs the script and keeps reading its input.
        profile.program = "cmd.exe".into();
        profile.arguments = vec!["/D".into(), "/Q".into(), "/K".into()];
        profile.arguments.push(parent_script.display().to_string());
    } else {
        profile.arguments = vec![
            "-c".into(),
            format!(". '{}'; exec sh", parent_script.display()),
        ];
    }
    let parent = engine
        .sessions()
        .create(&project, 120, 30, &profile, Some(workspace))
        .unwrap();
    let shell = engine.sessions().get(&parent.id).unwrap();

    let launch = until(&root, "the first launch", || {
        json_file(&root.join("launch-1.json"))
    })
    .await;
    assert!(
        launch["launched"] == true,
        "the first launch did not start (fields: {})",
        fields(&launch)
    );
    assert!(
        launch["model"] == "sonnet[1m]",
        "the first launch has another model"
    );
    let child_session = launch["session"].as_str().unwrap().to_owned();
    // The session names the program of the agent that launched it, for the
    // notice of the workbench.
    let origin = engine.sessions().get(&child_session).unwrap();
    assert!(
        origin.info().title == "claude",
        "the child session has another title"
    );
    assert_eq!(
        origin.launched().and_then(|l| l.prompt_bytes),
        Some(prompt.len())
    );
    assert_eq!(
        origin.launched().and_then(|launch| launch.parent_program),
        Some(vvorkflow_protocol::MailAgent::Claude)
    );

    // The child registers in its own terminal, and names its parent.
    until(&root, "the registration of the child", || {
        text(&root.join("child-hook.json"))
    })
    .await;
    let parent_id = until(&root, "the parent and the child in the mail", || {
        let snapshot: Value = tokio::task::block_in_place(|| {
            tokio::runtime::Handle::current()
                .block_on(client.request(Request::ReadMail(ReadMail {})))
        })
        .ok()?;
        let runs = snapshot["runs"].as_array()?;
        let child = runs
            .iter()
            .find(|run| run["terminal"] == child_session.as_str())?;
        let parent = runs
            .iter()
            .find(|run| run["terminal"] == parent.id.as_str())?;
        // The owner reads how the agent launched the terminal of the child.
        let launch = json!({"profile": "claude", "model": "sonnet[1m]", "effort": "high"});
        (child["launchedBy"] == parent["id"] && child["launch"] == launch).then(|| {
            (
                parent["id"].as_str().unwrap().to_owned(),
                child["id"].as_str().unwrap().to_owned(),
            )
        })
    })
    .await;
    let (parent_id, child_id) = parent_id;
    let history = client
        .request(Request::ReadMailHistory(ReadMailHistory {
            target: Some(MailHistoryTarget {
                kind: MailHistoryKind::Agent,
                id: parent_id.clone(),
            }),
            ..Default::default()
        }))
        .await
        .unwrap();
    let record = history["records"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["launch"]["session"] == child_session)
        .unwrap();
    assert!(
        record["launch"]["profile"] == "claude",
        "the history record has another profile"
    );
    assert!(
        record["launch"]["prompt"] == prompt,
        "the history record has another prompt ({} bytes, not {})",
        record["launch"]["prompt"].as_str().map_or(0, str::len),
        prompt.len()
    );
    let env = text(&root.join("child-env.txt")).unwrap();
    // The environment can hold secrets of the computer, so a failure tells
    // only its size.
    assert!(
        env.contains(&format!("VVORKFLOW_SESSION={child_session}")),
        "child-env.txt ({} bytes) has no VVORKFLOW_SESSION of the child",
        env.len()
    );
    assert!(!env.contains("CLAUDE_CODE_EFFORT_LEVEL="));
    assert!(!env.contains("VVORKFLOW_LAUNCH") && !env.contains(prompt));
    let args = text(&root.join("child-args.txt")).unwrap();
    assert!(
        args.contains("sonnet[1m]") && args.contains("high") && args.contains(prompt),
        "child-args.txt ({} bytes) lacks the model, the effort or the prompt",
        args.len()
    );

    // The one place is taken.
    let write = |line: String| {
        let end = if cfg!(windows) { "\r" } else { "\n" };
        shell.write(format!("{line}{end}").as_bytes()).unwrap();
    };
    write(cli(&root, "ide terminals", None, "terminals.json"));
    let list = until(&root, "the list of terminals", || {
        json_file(&root.join("terminals.json"))
    })
    .await;
    assert!(!list.to_string().contains(prompt));
    let launched = list["terminals"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == child_session)
        .unwrap();
    assert!(
        launched["profile"] == "claude",
        "the launched terminal has another profile"
    );
    assert_eq!(launched["promptBytes"].as_u64(), Some(prompt.len() as u64));
    write(cli(&root, "ide launch shell", None, "launch-2.json"));
    let refused = until(&root, "the refused launch", || {
        text(&root.join("launch-2.json.err"))
    })
    .await;
    assert!(
        refused.contains("At most 1"),
        "the refusal ({} bytes) does not name the limit",
        refused.len()
    );

    // A Pager message wakes the child, which exits and frees its place.
    write(cli(
        &root,
        &format!("dm send {child_id} hello"),
        None,
        "sent.json",
    ));
    until(&root, "the wake of the child", || {
        text(&root.join("child-wait.txt"))
    })
    .await;
    until(&root, "the end of the child", || {
        (engine.sessions().count_launched() == 0).then_some(())
    })
    .await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    write(cli(&root, "ide launch shell", None, "launch-3.json"));
    let again = until(&root, "the launch after the end", || {
        json_file(&root.join("launch-3.json"))
    })
    .await;
    assert!(
        again["launched"] == true,
        "the launch after the end did not start (fields: {})",
        fields(&again)
    );
    assert!(!parent_id.is_empty());

    let open = again["session"].as_str().unwrap();
    engine.sessions().get(open).unwrap().kill();
    until(&root, "the end of the shell", || {
        (engine.sessions().count_launched() == 0).then_some(())
    })
    .await;
    check_arguments(&root, &engine, &client, write).await;
    engine.sessions().end_all();
    server.abort();
}

/// Build a native receiver for the platform's real argument parser. Run
/// each agent form through the actual CLI, policy, chosen shell and helper.
async fn check_arguments(
    root: &Path,
    engine: &Engine,
    client: &EngineClient,
    write: impl Fn(String),
) {
    use vvorkflow_engine::session::{Delivery, Exit};

    // A terminal of the system starts its shell with normal Ctrl+C. Clear
    // the ignore flag that this process can inherit from its starter, so
    // that the shell, the helper and the agent each get the event.
    #[cfg(windows)]
    // SAFETY: with no handler, the call only changes the flag of this process.
    unsafe {
        windows_sys::Win32::System::Console::SetConsoleCtrlHandler(None, 0);
    }
    let bin = root.join("agent tools");
    std::fs::create_dir(&bin).unwrap();
    let native = bin.join(if cfg!(windows) { "argv.exe" } else { "argv" });
    let built = std::process::Command::new("rustc")
        .args(["--edition=2024", "tests/support/launch_argv.rs", "-o"])
        .arg(&native)
        .status()
        .unwrap();
    assert!(built.success());
    let allowed = AgentLaunchProfile {
        enabled: true,
        ..Default::default()
    };
    let saved = client
        .request(Request::SetLaunchPolicy(AgentLaunchPolicy {
            enabled: true,
            max_concurrent: 1,
            profiles: LaunchProfiles {
                claude: allowed.clone(),
                codex: allowed.clone(),
                agy: allowed,
                ..Default::default()
            },
        }))
        .await
        .unwrap();
    assert!(
        saved["problems"] == json!([]),
        "the policy has {} problems",
        saved["problems"].as_array().map_or(0, Vec::len)
    );
    let profiles = engine.list_profiles(vvorkflow_protocol::ListProfiles {});
    let shells: Vec<_> = profiles
        .iter()
        .filter(|p| {
            #[cfg(unix)]
            {
                p.default
            }
            #[cfg(windows)]
            {
                matches!(p.name.as_str(), "cmd" | "Windows PowerShell" | "PowerShell")
            }
        })
        .collect();
    assert!(
        !shells.is_empty(),
        "no shell to check among {} profiles",
        profiles.len()
    );
    #[cfg(windows)]
    if std::env::var_os("CI").is_some() {
        assert_eq!(shells.len(), 3, "{} profiles", profiles.len());
    }

    // The command line sees none of these characters. Include a literal
    // environment reference, a backslash before a quote and a final one.
    let one_line = "--help\t' 한글 %PATH% !TEMP! & | < > ^ ( ) \\\"a b\" $HOME `x` \\";
    let lines = format!("first line\n{one_line}");
    let mut cases = Vec::new();
    for shell in &shells {
        for agent in ["claude", "codex", "agy"] {
            cases.push((&shell.name, agent, native.clone(), lines.as_str()));
        }
    }
    #[cfg(windows)]
    {
        // A typical installed shim forwards its words to a native program.
        let shim = script(&bin, "codex", &[r#""%~dp0argv.exe" %*"#.into()]);
        for shell in &shells {
            cases.push((&shell.name, "codex", shim.clone(), one_line));
        }
        // A path without an extension starts the shim, as in a shell.
        cases.push((&shells[0].name, "codex", bin.join("codex"), one_line));
    }

    for (n, (shell, agent, path, prompt)) in cases.into_iter().enumerate() {
        // The real admission rule waits at least three seconds between launches.
        tokio::time::sleep(Duration::from_secs(3)).await;
        set_commands(
            client,
            json!({agent: {"program": path, "args": "--verbose"}}),
        )
        .await;
        std::fs::write(root.join("prompt.txt"), prompt).unwrap();
        let out = format!("args-{n}.json");
        let launch = format!(r#"ide launch {agent} --profile "{shell}" --prompt -"#);
        write(cli(root, &launch, Some("prompt.txt"), &out));
        let response = until(root, &launch, || json_file(&root.join(&out))).await;
        let id = response["session"].as_str().unwrap();
        let session = engine.sessions().get(id).unwrap();
        assert!(session.watch_end(u64::MAX, Arc::new(|| {})), "{launch}");
        let result = bin.join("argv.bin");
        let bytes = until(root, &launch, || std::fs::read(&result).ok()).await;
        // Every agent, including Codex, inherits the engine's window ID.
        let kitty = bin.join("argv.kitty");
        if let Some(id) = std::env::var_os("KITTY_WINDOW_ID") {
            assert!(
                std::fs::read(&kitty).unwrap() == id.as_encoded_bytes(),
                "{launch} changed KITTY_WINDOW_ID"
            );
            std::fs::remove_file(kitty).unwrap();
        } else {
            assert!(!kitty.try_exists().unwrap(), "{launch} set KITTY_WINDOW_ID");
        }
        let flag = if agent == "agy" {
            "--prompt-interactive"
        } else {
            "--"
        };
        let expected = ["--verbose", flag, prompt].join("\0");
        assert!(
            bytes == expected.as_bytes(),
            "{launch}: the agent got {} bytes in {} arguments, not {} bytes in 3",
            bytes.len(),
            bytes.split(|byte| *byte == 0).count(),
            expected.len()
        );
        // A Ctrl+C reaches the agent, which handles it. The helper and the
        // shell keep the terminal until the agent exits, with its status.
        // A batch file is left out: after a Ctrl+C, cmd.exe asks whether to
        // end the batch job when its program exits, as in any terminal.
        // A failure shows no bytes of the terminal, which can hold the
        // prompt or the environment: only the state of the exit marker.
        let mut ended = None;
        let collect = |items: Vec<Delivery>, ended: &mut Option<Exit>| {
            for item in items {
                if let Delivery::Ended(exit) = item {
                    *ended = Some(exit);
                }
            }
        };
        #[cfg(windows)]
        if path == native {
            let mark = bin.join("argv.ctrlc");
            session.write(b"\x03").unwrap();
            until(root, &format!("Ctrl+C in {launch}"), || {
                mark.exists().then_some(())
            })
            .await;
            tokio::time::sleep(Duration::from_millis(500)).await;
            collect(session.take(u64::MAX), &mut ended);
            assert!(ended.is_none(), "{launch} ended after Ctrl+C: {ended:?}");
            std::fs::remove_file(mark).unwrap();
        }
        std::fs::remove_file(result).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            collect(session.take(u64::MAX), &mut ended);
            if ended.is_some() || Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        // The marker shows that the agent reached its exit, not that its
        // process ended.
        let marker = bin.join("argv.exit");
        let reached = marker.try_exists();
        let exit = ended.unwrap_or_else(|| {
            let state = match &reached {
                Ok(true) => match std::fs::metadata(&marker)
                    .and_then(|meta| meta.modified())
                    .ok()
                    .and_then(|time| time.elapsed().ok())
                {
                    Some(age) => format!(
                        "the agent reached the exit marker {:.1} s ago",
                        age.as_secs_f64()
                    ),
                    None => "the agent reached the exit marker".into(),
                },
                Ok(false) => "the exit marker was not observed".into(),
                Err(error) => format!("the exit marker could not be checked: {:?}", error.kind()),
            };
            panic!(
                "{launch} did not end in 10 s: {state}; ended after the deadline: {}",
                session.has_ended()
            )
        });
        if matches!(reached, Ok(true)) {
            std::fs::remove_file(marker).unwrap();
        }
        assert_eq!(exit.code, Some(23), "{launch}");
        eprintln!("Checked {agent} argv and exit through {shell} ({path:?})");
    }

    // A prompt whose escaped line is longer than cmd.exe runs starts no
    // terminal, and the refusal does not show the prompt.
    #[cfg(windows)]
    {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let shim = bin.join("codex.cmd");
        set_commands(client, json!({"codex": {"program": shim, "args": ""}})).await;
        std::fs::write(root.join("prompt.txt"), "%".repeat(1100)).unwrap();
        let launch = "ide launch codex --prompt -";
        write(cli(root, launch, Some("prompt.txt"), "long.json"));
        let refused = until(root, launch, || text(&root.join("long.json.err"))).await;
        assert!(
            refused.contains("codex.cmd is a Windows batch file") && !refused.contains("%%"),
            "the refusal ({} bytes) does not name the batch file or shows the prompt",
            refused.len()
        );
        assert_eq!(engine.sessions().count_launched(), 0);
    }
}
