//! The owner holds the registration socket until the run, terminal or engine
//! ends. A Codex turn hook can also hold a single background wait.
use super::*;
mod daemon;
mod prompts;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use std::io::{BufRead, BufReader, Read};

pub(super) fn agent(name: &str) -> Result<Agent, String> {
    match name {
        "codex" => Ok(Agent::Codex),
        "claude" => Ok(Agent::Claude),
        "agy" => Ok(Agent::Agy),
        _ => Err("Unknown agent.".into()),
    }
}

pub(super) fn identity(binding: Option<(Agent, Uuid)>) -> Result<(Agent, Uuid), String> {
    if let Some(binding) = binding {
        return Ok(binding);
    }
    // A malformed selector is not absent. Never let one inherited value win
    // just because the other harness supplied an unusable ID.
    match (
        std::env::var_os("CLAUDE_CODE_SESSION_ID"),
        std::env::var_os("CODEX_THREAD_ID"),
    ) {
        (Some(_), None) => Ok((Agent::Claude, env_id("CLAUDE_CODE_SESSION_ID")?)),
        (None, Some(_)) => Ok((Agent::Codex, env_id("CODEX_THREAD_ID")?)),
        _ => Err(SESSION.into()),
    }
}

/// With `caller`, the engine checks that the processes of this call belong
/// to a terminal of the conversation. A hook and a command without an
/// explicit `--session` set it.
pub(super) async fn call(
    binding: Option<(Agent, Uuid)>,
    command: Option<Command>,
    caller: bool,
) -> Result<Socket, String> {
    let (agent, native) = identity(binding)?;
    let key = registration::key(agent, native)?;
    let processes = if caller {
        terminal_processes(agent)
    } else {
        Vec::new()
    };
    request(
        &discovery::endpoint()?,
        Request::Plugin {
            processes,
            agent,
            key,
            native,
            command,
        },
    )
    .await
}

/// Sends a `vv ide` command with the processes of this terminal, which the
/// engine checks against the one terminal of the registration.
pub(super) async fn call_ide(
    binding: Option<(Agent, Uuid)>,
    command: crate::ide::commands::IdeCommand,
) -> Result<Socket, String> {
    let (agent, native) = identity(binding)?;
    let key = registration::key(agent, native)?;
    request(
        &discovery::endpoint()?,
        Request::Ide {
            processes: terminal_processes(agent),
            agent,
            key,
            native,
            command,
        },
    )
    .await
}

#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix::terminal_processes;

#[cfg(windows)]
mod caller;
#[cfg(windows)]
use caller::terminal_processes;

pub(super) fn register(
    binding: Option<(Agent, Uuid)>,
    cwd: Option<&str>,
    workspace: Option<&str>,
    terminal: Option<&str>,
    parent: u32,
    source: Option<&str>,
) -> Result<Uuid, String> {
    let (agent, native) = identity(binding)?;
    let name = match agent {
        Agent::Claude => "claude",
        Agent::Codex => "codex",
        Agent::Agy => "agy",
    };
    let scope = registration::Scope {
        cwd: match cwd {
            Some(path) => path.into(),
            None => std::env::current_dir().map_err(error)?,
        },
        workspace: workspace.map(str::to_owned),
        terminal: terminal.map(str::to_owned),
        processes: terminal_processes(agent),
        cleared: source == Some("clear"),
        resumed: source == Some("resume"),
    };
    // Only public routing data goes through argv, including on Windows.
    let encoded = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&scope).map_err(error)?);
    start(name, native, &encoded, parent)
}

fn failure(line: &str) -> String {
    line.trim()
        .strip_prefix("error: ")
        .unwrap_or("Could not register this conversation.")
        .to_owned()
}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::start;

#[cfg(not(windows))]
fn start(name: &str, native: Uuid, scope: &str, parent: u32) -> Result<Uuid, String> {
    use std::process::Stdio;

    let mut process = vvorkflow_engine::process::helper(std::env::current_exe().map_err(error)?);
    process
        .args([
            "agent",
            "owner",
            name,
            &native.to_string(),
            &parent.to_string(),
            scope,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    vvorkflow_engine::process::detach(&mut process);
    // The owner outlives this hook. Only its first line goes to this pipe.
    let mut child = process.spawn().map_err(error)?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().ok_or("Missing registration output.")?)
        .take(4096)
        .read_line(&mut line)
        .map_err(error)?;
    if let Ok(id) = line.trim().parse() {
        return Ok(id);
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(failure(&line))
}

pub(super) async fn own(name: &str, id: &str, _parent: &str, encoded: &str) -> Result<(), String> {
    let agent = agent(name)?;
    let native = id.parse::<Uuid>().map_err(error)?;
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let watcher = if agent == Agent::Agy && _parent != "0" {
        Some(parent::exit(_parent.parse().map_err(error)?).map_err(error)?)
    } else {
        None
    };
    let scope = URL_SAFE_NO_PAD.decode(encoded).map_err(error)?;
    let monitor = if agent == Agent::Claude {
        env_id("VVORKFLOW_MAILBOX_KEY").ok()
    } else {
        None
    };
    let (ws, joined) = start_run(agent, native, &scope, monitor).await?;
    let id = joined["id"].as_str().ok_or("Missing run ID.")?;
    let key = registration::key(agent, native)?;
    writeln!(std::io::stdout(), "{id}").map_err(error)?;
    std::io::stdout().flush().map_err(error)?;
    if joined["existing"] == true {
        return Ok(());
    }
    let owner = own_until_end(ws, agent, native, key, id);
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if let Some(watcher) = watcher {
        tokio::select! {
            _ = watcher=>{},
            _ = owner=>{},
        }
        return Ok(());
    }
    owner.await;
    Ok(())
}

const UNAVAILABLE: &str = "The vvorkflow engine is not available.";

fn retry_registration(reason: &str) -> bool {
    // A second upgrade can replace the pointer before we read the
    // first redirect. Resolve the current owner again in the same window.
    matches!(reason, CLOSED | handover::BUSY | STALE_PRIMARY)
}

/// Registration is idempotent for a conversation. A missing endpoint during
/// startup and a release in progress have one shared deadline.
async fn start_run(
    agent: Agent,
    native: Uuid,
    scope: &[u8],
    monitor: Option<Uuid>,
) -> Result<(Socket, Value), String> {
    timeout(Duration::from_secs(4), async {
        loop {
            let registration = Request::Register {
                agent,
                native,
                monitor,
                scope: serde_json::from_slice(scope).map_err(error)?,
            };
            if let Ok(ep) = discovery::endpoint()
                && let Ok(mut ws) = request(&ep, registration).await
            {
                match read(&mut ws).await {
                    Ok(Response::Data(joined)) => return Ok((ws, joined)),
                    Err(e) if !retry_registration(&e) => return Err(e),
                    Ok(Response::Redirect { .. }) | Err(_) => {}
                    _ => return Err("Plugin registration failed.".into()),
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .map_err(|_| UNAVAILABLE.to_owned())?
}

pub(in crate::mailbox) async fn own_until_end(
    mut ws: Socket,
    agent: Agent,
    native: Uuid,
    key: Uuid,
    id: &str,
) {
    let mut notices = queue::Queue::default();
    let mut owner = daemon::Owner::start(native, agent == Agent::Codex).await;
    loop {
        notices.use_proxy(owner.daemon());
        if owner.ready() {
            if !notices.handle(&mut ws, native, key, true).await {
                break;
            }
            continue;
        }
        let event = tokio::select! {
            event = read(&mut ws) => event,
            alive = owner.advance() => {
                if !alive { break; }
                continue;
            }
        };
        let needed = match event {
            Ok(Response::Verify) => {
                if !owner.verify() {
                    break;
                }
                continue;
            }
            Ok(Response::Confirmed) => {
                if agent == Agent::Codex {
                    owner.confirm().await;
                }
                continue;
            }
            Ok(Response::Queue(thread)) if agent == Agent::Codex && thread == native => true,
            Ok(Response::Withdraw(thread)) if agent == Agent::Codex && thread == native => false,
            Ok(Response::Redirect { endpoint, seen }) => {
                let Ok(target) = redirected(&ws.endpoint, &endpoint) else {
                    break;
                };
                let Ok(Ok(mut next)) = timeout(
                    Duration::from_secs(4),
                    request(
                        &target,
                        Request::Reattach {
                            agent,
                            native,
                            key,
                            seen,
                        },
                    ),
                )
                .await
                else {
                    break;
                };
                let Ok(Ok(Response::Data(value))) =
                    timeout(Duration::from_secs(4), read(&mut next)).await
                else {
                    break;
                };
                if value["id"] != id {
                    break;
                }
                ws = next;
                continue;
            }
            _ => break,
        };
        if !owner.defer(needed) && !notices.handle(&mut ws, native, key, needed).await {
            break;
        }
    }
    drop(ws);
    notices.close().await;
}

async fn codex_turn(native: Uuid, name: &str, input: &Value) -> Result<(), String> {
    let Some(turn) = input["turn_id"].as_str().and_then(|s| s.parse().ok()) else {
        return Ok(());
    };
    let event = match name {
        "UserPromptSubmit" => codex::Event::Start,
        // Rearm only after the CLI reports a drained notification batch. Never send the
        // command, its output, the user prompt or the assistant reply.
        "PostToolUse"
            if input["tool_response"].as_str().is_some_and(|output| {
                output.lines().any(|line| {
                    let line = line.trim();
                    line == r#"{"remaining":0}"#
                        || (line.len() < 64
                            && serde_json::from_str::<Value>(line)
                                .is_ok_and(|v| v["drained"] == true && v["remaining"].is_u64()))
                })
            }) =>
        {
            codex::Event::Rearm
        }
        "Stop" | "Interrupt" => codex::Event::Finish,
        _ => return Ok(()),
    };
    let mut ws = request(
        &discovery::endpoint()?,
        Request::Codex {
            key: registration::key(Agent::Codex, native)?,
            native,
            turn,
            event,
        },
    )
    .await?;
    if matches!(read(&mut ws).await?, Response::Notice) {
        println!(
            "{}",
            json!({"hookSpecificOutput":{"hookEventName":name,"additionalContext":NOTICE}})
        );
    }
    Ok(())
}

// A hook invocation supplies one JSON object. Another concurrent hook
// or the host can still own a writer after the last brace. Waiting for
// EOF would then prevent the completed subscription from returning.
fn event_json(reader: impl Read) -> Result<Option<Value>, String> {
    const LIMIT: u64 = 1024 * 1024;
    let mut input = BufReader::new(reader).take(LIMIT + 1);
    let value = Value::deserialize(&mut serde_json::Deserializer::from_reader(&mut input));
    // PostToolUse can include large terminal output. Treat a truncated
    // event as a no-op and never transmit that output.
    if input.limit() == 0 {
        return Ok(None);
    }
    value.map(Some).map_err(error)
}

// Antigravity supplies the conversation on the hook, not necessarily in
// the shell. Only qualify a direct vv invocation. Leave argument quoting,
// approval decisions and unrelated shell commands to the host.
fn agy_command(input: &Value, native: Uuid) -> Option<Value> {
    let tool = &input["toolCall"];
    if tool["name"] != "run_command" {
        return None;
    }
    let line = tool["args"]["CommandLine"].as_str()?;
    let command = line.trim_start();
    let end = command.find([' ', '\t'])?;
    let (program, args) = command.split_at(end);
    if !matches!(program, "vv" | "vv.exe") {
        return None;
    }
    let mut words = args.split_ascii_whitespace();
    match words.next()? {
        "--session" => {
            if words.next() == Some("agy")
                && words.next().and_then(|s| Uuid::parse_str(s).ok()) == Some(native)
            {
                return None;
            }
            return Some(
                json!({"decision":"deny","reason":"Use vv directly in the current Antigravity conversation."}),
            );
        }
        "agent" | "room" | "dm" | "inbox" | "ack" | "event" => {}
        _ => return None,
    }
    let leading = &line[..line.len() - command.len()];
    Some(
        json!({"overwrite":{"CommandLine":format!("{leading}{program} --session agy {native}{args}")}}),
    )
}

pub(super) async fn hook(name: &str, parent: Option<&str>) -> Result<(), String> {
    let agent = agent(name)?;
    // A shared Codex daemon can run hooks without the workspace environment.
    // Preserve that path unless the host identifies another terminal.
    let present = |name| std::env::var_os(name).is_some_and(|value| !value.is_empty());
    let workspace = present("VVORKFLOW_SESSION") || present("VVORKFLOW_MAILBOX_KEY");
    if !workspace
        && (agent != Agent::Codex
            || std::env::var("TERM_PROGRAM")
                .is_ok_and(|name| !name.is_empty() && name != "vvorkflow")
            || present("WT_SESSION"))
    {
        return Ok(());
    }
    let Some(input) = event_json(std::io::stdin().lock())? else {
        return Ok(());
    };
    let (event, id) = if agent == Agent::Agy {
        if !input["rootConversationId"].is_null()
            && input["rootConversationId"] != input["conversationId"]
        {
            return Ok(());
        }
        (&input["hookEventName"], &input["conversationId"])
    } else {
        (&input["hook_event_name"], &input["session_id"])
    };
    let native = id
        .as_str()
        .ok_or("No conversation ID.".to_owned())
        .and_then(|value| value.parse::<Uuid>().map_err(error));
    let native = match native {
        Ok(id) => id,
        Err(_) if !workspace => return Ok(()),
        Err(reason) => return Err(reason),
    };
    if event.as_str() != Some("SessionStart") && registration::key(agent, native).is_err() {
        return Ok(());
    }
    if agent == Agent::Agy && event == "PreToolUse" && input["toolCall"]["name"] == "run_command" {
        if let Some(output) = agy_command(&input, native) {
            println!("{output}");
        }
        return Ok(());
    }
    match event.as_str() {
        Some("SessionStart") => {
            // In sh the parent of the hook shell is the harness even if
            // the shell forks instead of replacing itself. The Windows
            // owner watches the terminal without a parent PID.
            let parent = parent
                .and_then(|value| value.parse::<u32>().ok())
                .unwrap_or(0);
            let id = match register(
                Some((agent, native)),
                input["cwd"].as_str(),
                None,
                None,
                parent,
                input["source"].as_str(),
            ) {
                Ok(id) => id,
                Err(reason)
                    if reason == registration::MISSING || (!workspace && reason == UNAVAILABLE) =>
                {
                    return Ok(());
                }
                Err(reason) => return Err(reason),
            };
            prompts::update(agent, native, "SessionStart", &input).await;
            if agent == Agent::Agy {
                let notice = format!(
                    "Workspace mail ID {id}. {WAIT} Use one direct vv command per run_command."
                );
                println!(
                    "{}",
                    json!({"injectSteps":[{"systemMessage":{"systemMessage":notice}}]})
                );
            } else {
                let notice = format!(
                    "Workspace mail ID {id}. Use the installed workspace mail skill (vpager or legacy vvorkflow-mail) and CLI for mail. Do not poll. Send replies before vv ack."
                );
                println!(
                    "{}",
                    json!({"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":notice}})
                );
            }
        }
        Some(
            name
            @ ("UserPromptSubmit" | "PermissionRequest" | "PostToolUse" | "Stop" | "Interrupt"),
        ) if agent == Agent::Codex => {
            if matches!(name, "Stop" | "Interrupt") {
                // End the active wait before a release can wake it.
                codex_turn(native, name, &input).await?;
                prompts::update(agent, native, name, &input).await;
            } else {
                prompts::update(agent, native, name, &input).await;
                codex_turn(native, name, &input).await?;
            }
        }
        Some("SessionEnd") => {
            // The same conversation can start in a second terminal, which
            // refuses it. Its end there leaves the original registration.
            let command = if input["reason"] == "clear" {
                Command::Clear
            } else {
                Command::CheckExit
            };
            let mut ws = call(Some((agent, native)), Some(command), true).await?;
            match read(&mut ws).await {
                Err(reason) if reason == registration::OTHER_TERMINAL => {}
                result => {
                    result?;
                }
            }
        }
        Some(name) if agent != Agent::Codex => prompts::update(agent, native, name, &input).await,
        _ => return Err("Unsupported mailbox hook.".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registration_retries_a_redirect_overtaken_by_another_upgrade() {
        let dir = tempfile::tempdir().unwrap();
        let first = Endpoint::in_folder(dir.path().join("run")).of_version("0.16.0");
        first.prepare().unwrap();
        let next = first.of_version("0.17.0");
        let latest = first.of_version("0.18.0");
        let key = "a".repeat(64);
        for ep in [&first, &next, &latest] {
            discovery::publish(ep, Some(&key)).unwrap();
        }
        let Err(reason) = redirected(&first, next.name()) else {
            panic!("followed an obsolete redirect")
        };
        assert!(retry_registration(&reason));
        assert_eq!(
            discovery::resolve(first, None).unwrap().endpoint.name(),
            latest.name()
        );
        assert!(!retry_registration(registration::MISSING));
        assert!(!retry_registration(registration::OTHER_TERMINAL));
    }

    #[test]
    fn one_bounded_hook_object_does_not_need_eof_or_a_line_break() {
        let event = br#"{"hook_event_name":"PostToolUse","tool_response":"}\n{"}"#;
        let input = event.chain(&b"another object"[..]);
        assert_eq!(
            event_json(input).unwrap().unwrap()["hook_event_name"],
            "PostToolUse"
        );
        let oversized = json!({"value":"x".repeat(1024*1024)}).to_string();
        assert_eq!(event_json(oversized.as_bytes()).unwrap(), None);
        assert!(event_json(&b"{broken"[..]).is_err());
    }
}
