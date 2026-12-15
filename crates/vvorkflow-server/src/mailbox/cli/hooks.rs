//! The owner holds the registration socket until the run, terminal or engine
//! ends. A Codex turn hook can also hold a single background wait.
use super::*;
use std::io::{BufRead, BufReader, Read};

fn agent(name: &str) -> Result<Agent, String> {
    match name {
        "codex" => Ok(Agent::Codex),
        "claude" => Ok(Agent::Claude),
        "agy" => Ok(Agent::Agy),
        _ => Err("Unknown agent.".into()),
    }
}

pub(super) async fn call(
    binding: Option<(Agent, Uuid)>,
    command: Option<Command>,
) -> Result<Socket, String> {
    let (agent, native) = match binding {
        Some(id) => id,
        None => match (env_id("CLAUDE_CODE_SESSION_ID"), env_id("CODEX_THREAD_ID")) {
            (Ok(id), Err(_)) => (Agent::Claude, id),
            (Err(_), Ok(id)) => (Agent::Codex, id),
            _ => {
                return Err("Use the registered plugin conversation or start with msg run.".into());
            }
        },
    };
    request(
        &Endpoint::of_user()?,
        Request::Plugin {
            agent,
            key: env_id("VVORKFLOW_MAILBOX_KEY")?,
            native,
            command,
        },
    )
    .await
}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::start;

#[cfg(not(windows))]
fn start(name: &str, native: Uuid) -> Result<Uuid, String> {
    use std::process::Stdio;

    #[cfg(unix)]
    // SAFETY: getppid has no arguments or memory preconditions.
    let parent = unsafe { libc::getppid() };
    #[cfg(not(unix))]
    let parent = 0;
    let mut process = Process::new(std::env::current_exe().map_err(error)?);
    process
        .args([
            "msg",
            "owner",
            name,
            &native.to_string(),
            &parent.to_string(),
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
        .take(256)
        .read_line(&mut line)
        .map_err(error)?;
    if let Ok(id) = line.trim().parse() {
        return Ok(id);
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("Could not register this workspace terminal.".into())
}

pub(super) async fn own(name: &str, id: &str, _parent: &str) -> Result<(), String> {
    let agent = agent(name)?;
    let native = id.parse::<Uuid>().map_err(error)?;
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let watcher = if agent == Agent::Agy {
        Some(parent::exit(_parent.parse().map_err(error)?).map_err(error)?)
    } else {
        None
    };
    let mut ws = request(
        &Endpoint::of_user()?,
        Request::Join {
            session: std::env::var("VVORKFLOW_SESSION").map_err(error)?,
            key: env_id("VVORKFLOW_MAILBOX_KEY")?,
            agent,
            native: Some(native),
        },
    )
    .await?;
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
        // Rearm only after the CLI reports an empty inbox. Never send the
        // command, its output, the user prompt or the assistant reply.
        "PostToolUse"
            if input["tool_response"].as_str().is_some_and(|output| {
                output
                    .lines()
                    .any(|line| line.trim() == r#"{"remaining":0}"#)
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
            key: env_id("VVORKFLOW_MAILBOX_KEY")?,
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
    if std::env::var_os("VVORKFLOW_MAILBOX_KEY").is_none()
        || std::env::var_os("VVORKFLOW_ACCESS").is_some()
        || std::env::var_os("VVORKFLOW_MAIL_PIPE").is_some()
    {
        return Ok(());
    }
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
    match event.as_str() {
        Some("SessionStart") => {
            let id = start(name, native)?;
            if agent == Agent::Agy {
                let wait = WAIT
                    .replace("msg wait", &format!("msg --conversation {native} wait"))
                    .replace("msg inbox", &format!("msg --conversation {native} inbox"))
                    .replace("msg ack", &format!("msg --conversation {native} ack"));
                let notice = format!(
                    "Workspace mail ID {id}. Use msg --conversation {native} for all commands. {wait}"
                );
                println!(
                    "{}",
                    json!({"injectSteps":[{"systemMessage":{"systemMessage":notice}}]})
                );
            } else {
                let notice = format!(
                    "Workspace mail ID {id}. Use the vvorkflow-mail skill and CLI for mail. Do not poll. Reply only as authorized by the user, including ongoing coordination."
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
