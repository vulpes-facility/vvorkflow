//! Lifecycle hooks are short lived. A local CLI process holds the existing
//! registration socket and exits when the run, terminal or engine ends.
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

fn start(name: &str, native: Uuid) -> Result<Uuid, String> {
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
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};

        // Windows can pass inheritable handles to the owner even when we
        // redirect its standard streams. A copy of either output pipe keeps
        // the agent waiting for EOF until the entire registration ends.
        for handle in [
            std::io::stdout().as_raw_handle(),
            std::io::stderr().as_raw_handle(),
        ] {
            // SAFETY: These are borrowed standard handles of this CLI process.
            // Change only their inheritance flag, without closing them.
            if !handle.is_null()
                && unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) } == 0
            {
                return Err(error(std::io::Error::last_os_error()));
            }
        }
        process.creation_flags(0x08000000); // CREATE_NO_WINDOW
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
    while let Ok(Response::Queue(thread)) = read(&mut ws).await {
        if agent == Agent::Codex && thread == native {
            let _ = tokio::task::spawn_blocking(move || queue(thread, NOTICE)).await;
        }
    }
    Ok(())
}

pub(super) async fn hook(name: &str) -> Result<(), String> {
    if std::env::var_os("VVORKFLOW_MAILBOX_KEY").is_none()
        || std::env::var_os("VVORKFLOW_ACCESS").is_some()
        || std::env::var_os("VVORKFLOW_MAIL_PIPE").is_some()
    {
        return Ok(());
    }
    let agent = agent(name)?;
    let input: Value =
        serde_json::from_reader(std::io::stdin().lock().take(1024 * 1024)).map_err(error)?;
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
        Some("SessionEnd") => {
            let mut ws = call(Some((agent, native)), None).await?;
            read(&mut ws).await?;
        }
        _ => return Err("Unsupported mailbox hook.".into()),
    }
    Ok(())
}
