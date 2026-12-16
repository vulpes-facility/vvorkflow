//! The owner holds the registration socket until the run, terminal or engine
//! ends. A Codex turn hook can also hold a single background wait.
use super::*;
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
    match (env_id("CLAUDE_CODE_SESSION_ID"), env_id("CODEX_THREAD_ID")) {
        (Ok(id), Err(_)) => Ok((Agent::Claude, id)),
        (Err(_), Ok(id)) => Ok((Agent::Codex, id)),
        _ => Err("Use vv --session <claude|codex|agy> <conversation-uuid> <command>.".into()),
    }
}

pub(super) async fn call(
    binding: Option<(Agent, Uuid)>,
    command: Option<Command>,
) -> Result<Socket, String> {
    let processes = if binding.is_none() {
        terminal_processes()
    } else {
        Vec::new()
    };
    let (agent, native) = if binding.is_none()
        && std::env::var_os("CODEX_THREAD_ID").is_none()
        && std::env::var_os("CLAUDE_CODE_SESSION_ID").is_none()
    {
        let key = env_id("VVORKFLOW_MAILBOX_KEY").map_err(|_| SESSION)?;
        let mut ws = request(
            &Endpoint::of_user()?,
            Request::Identify {
                processes: processes.clone(),
                key,
            },
        )
        .await?;
        let Response::Data(value) = read(&mut ws).await? else {
            return Err(SESSION.into());
        };
        serde_json::from_value(value).map_err(error)?
    } else {
        identity(binding)?
    };
    let key = registration::key(agent, native)?;
    request(
        &Endpoint::of_user()?,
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

// Capture the caller before the detached owner gets a separate console.
// portable-pty starts each Unix shell as the leader of its own session.
#[cfg(unix)]
fn terminal_processes() -> Vec<u32> {
    // SAFETY: getsid(0) reads the current process's session ID.
    let leader = unsafe { libc::getsid(0) };
    u32::try_from(leader).into_iter().collect()
}

#[cfg(windows)]
fn terminal_processes() -> Vec<u32> {
    use windows_sys::Win32::System::Console::GetConsoleProcessList;
    let mut ids = vec![0; 32];
    loop {
        // SAFETY: the buffer holds exactly the supplied number of process IDs.
        let count = unsafe { GetConsoleProcessList(ids.as_mut_ptr(), ids.len() as u32) } as usize;
        if count <= ids.len() {
            ids.truncate(count);
            return ids;
        }
        if count > 1024 {
            return vec![];
        }
        ids.resize(count, 0);
    }
}

pub(super) fn register(
    binding: Option<(Agent, Uuid)>,
    cwd: Option<&str>,
    workspace: Option<&str>,
    terminal: Option<&str>,
    hook: bool,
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
        processes: terminal_processes(),
    };
    // Only public routing data goes through argv, including on Windows.
    let encoded = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&scope).map_err(error)?);
    start(name, native, &encoded, hook)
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
fn start(name: &str, native: Uuid, scope: &str, hook: bool) -> Result<Uuid, String> {
    use std::process::Stdio;

    #[cfg(unix)]
    // SAFETY: getppid has no arguments or memory preconditions.
    let parent = if hook { unsafe { libc::getppid() } } else { 0 };
    #[cfg(not(unix))]
    let parent = 0;
    let mut process = std::process::Command::new(std::env::current_exe().map_err(error)?);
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
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        process.process_group(0);
    }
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
    let scope =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(encoded).map_err(error)?).map_err(error)?;
    let mut ws = request(
        &Endpoint::of_user()?,
        Request::Register {
            scope,
            monitor: if agent == Agent::Claude {
                env_id("VVORKFLOW_MAILBOX_KEY").ok()
            } else {
                None
            },
            agent,
            native,
        },
    )
    .await
    .map_err(|_| "The vvorkflow engine is not available.".to_owned())?;
    let Response::Data(joined) = read(&mut ws).await? else {
        return Err("Plugin registration failed.".into());
    };
    let id = joined["id"].as_str().ok_or("Missing run ID.")?;
    writeln!(std::io::stdout(), "{id}").map_err(error)?;
    std::io::stdout().flush().map_err(error)?;
    if joined["existing"] == true {
        return Ok(());
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if let Some(watcher) = watcher {
        tokio::select! {
            _ = watcher=>{},
            _ = read(&mut ws)=>{},
        }
        return Ok(());
    }
    let mut notices = queue::Queue::default();
    while let Ok(event) = read(&mut ws).await {
        let (thread, needed) = match event {
            Response::Queue(thread) => (thread, true),
            Response::Withdraw(thread) => (thread, false),
            _ => break,
        };
        if agent != Agent::Codex
            || thread != native
            || !notices.handle(&mut ws, thread, needed).await
        {
            break;
        }
    }
    notices.close().await;
    Ok(())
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
        &Endpoint::of_user()?,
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

pub(super) async fn hook(name: &str) -> Result<(), String> {
    let agent = agent(name)?;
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
        .ok_or("No conversation ID.")?
        .parse::<Uuid>()
        .map_err(error)?;
    if event.as_str() != Some("SessionStart") && registration::key(agent, native).is_err() {
        return Ok(());
    }
    match event.as_str() {
        Some("SessionStart") => {
            let id = match register(
                Some((agent, native)),
                input["cwd"].as_str(),
                None,
                None,
                true,
            ) {
                Ok(id) => id,
                Err(reason)
                    if reason == registration::MISSING
                        || reason == "The vvorkflow engine is not available." =>
                {
                    return Ok(());
                }
                Err(reason) => return Err(reason),
            };
            if agent == Agent::Agy {
                let notice = format!(
                    "Workspace mail ID {id}. {WAIT} If identity is ambiguous, prefix commands with vv --session agy {native}."
                );
                println!(
                    "{}",
                    json!({"injectSteps":[{"systemMessage":{"systemMessage":notice}}]})
                );
            } else {
                let notice = format!(
                    "Workspace mail ID {id}. Use the vvorkflow-mail skill and CLI for mail. If the shell lacks a unique identity, use vv --session {name} {native} before the command group. Do not poll. Reply only as authorized by the user, including ongoing coordination."
                );
                println!(
                    "{}",
                    json!({"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":notice}})
                );
            }
        }
        Some(event @ ("UserPromptSubmit" | "PostToolUse" | "Stop" | "Interrupt"))
            if agent == Agent::Codex =>
        {
            codex_turn(native, event, &input).await?;
        }
        Some("SessionEnd") => {
            let mut ws = call(Some((agent, native)), None).await?;
            read(&mut ws).await?;
        }
        _ => return Err("Unsupported mailbox hook.".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
