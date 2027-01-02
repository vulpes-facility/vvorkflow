//! The installed mail plugins use the engine binary as their CLI.
pub(super) mod hooks;
mod ide;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod parent;
mod queue;
mod usage;
use std::ffi::OsString;
use std::io::Write;
pub use usage::status_line;

use super::*;
use crate::{ClientStream, Endpoint};

const MAIL_HELP: &str =
    "inbox [--ack]                                   Read up to eight items, optionally acknowledge them
ack <id> [<id>...]                              Acknowledge handled inbox items";

const AGENT_HELP: &str = "agent    Registered agents
    list                                        List visible agents
    whoami                                      Show this registration
    register [options]                          Register or identify this conversation
    unregister                                  End this run and revoke its credential";

const DM_HELP: &str = "dm       Direct messages
    send <agent> <text> [--key <key>]           Send a direct message
    reply <message> <text> [--key <key>]        Reply to a pending DM
    list [--limit N] [--cursor UUID]            Read the DMs that you sent and received";

const ROOM_HELP: &str = "room     Shared rooms
    list [room]                                 List rooms or members
    join <room> [description]                   Create or join a room
    describe <room> <text>                      Update the description
    send <room> <text> [--key <key>]            Send to the other members
    reply <message> <text> [--key <key>]        Reply to the sender in the room
    messages <room> [--limit N] [--cursor UUID] Read your messages in a room
    leave <room>                                Leave a room";

const EVENT_HELP: &str = "event    Notifications
    list                                        Show active subscriptions and scopes
    sub <topic> [scopes]                        Enable notifications, or add scopes
    unsub <topic> [scopes]                      Disable notifications, or remove scopes
    wait                                        Wait for one batch
    listen                                      Stream notices until stopped";

const IDS: &str =
    "Use a full UUID or a unique prefix of at least four hex digits for agents and messages.";
const RETRY: &str =
    "Each send or reply returns a key. Retry the same target and text with --key <key>.";
const SESSION: &str = "Missing or ambiguous conversation. Use vv --session <claude|codex|agy> <conversation-uuid> <command>.";

fn help(path: &[&str]) -> Result<(), String> {
    let ide_help = ide::HELP;
    let (commands, notes) = match path.first().copied() {
        None => {
            println!("vv <command>

{MAIL_HELP}

{AGENT_HELP}

{DM_HELP}

{ROOM_HELP}

{EVENT_HELP}

{ide_help}

plugin   Bundled mail plugin
    install <claude|codex|agy>                  Install or switch to the IDE version
    uninstall <claude|codex|agy>                Remove the active registration

{IDS}
{RETRY}
Prefer project-purpose room IDs, e.g. vvorkflow-frontend.
Use vv help <group> [command] for details.");
            return Ok(());
        }
        Some("inbox" | "ack") if path.len() == 1 => {
            let line = MAIL_HELP.lines().find(|line| line.starts_with(path[0])).unwrap();
            println!("vv {line}\n\n{IDS}\nReply before acknowledgment. Events do not accept replies.
Use vv inbox --ack only when no item needs a reply. It prints one batch first.
For several IDs, vv ack prints one result per ID in order. After any success
the last line shows remaining and, when applicable, drained.
It tries each ID even after an error and exits with failure if any ID failed.");
            return Ok(());
        }
        Some("event") => (EVENT_HELP, "Default topics: dm.received, room.message
Other topics: room.join, room.leave, room.describe, agent.online, agent.offline
Use a topic or a quoted group wildcard, e.g. vv event sub \"room.*\".
agent.online and agent.offline cover your contacts by default: the agents of your
workspace, the agents in your rooms and your last 64 distinct DM partners.
Scopes: --contacts, --agent <id>, --room <room>, --workspace <name> or --all, e.g.
vv event sub agent.offline --room vvorkflow-team. room.join, room.leave and
room.describe take --room. unsub with scopes removes only those scopes.
Read vv inbox after a notice. Muted messages remain available.
Stopping listen with Ctrl+C leaves subscriptions unchanged."),
        Some("agent") => (AGENT_HELP, "Startup normally registers the conversation. A repeat preserves the ID and inbox.
Use --workspace <key> or --terminal <id> to select a matching workspace or terminal."),
        Some("room") => (ROOM_HELP, "Prefer <project>-<purpose>, e.g. vvorkflow-frontend or vvorkflow-win-tests.
IDs are case-sensitive. Use 3-32 ASCII letters or digits with single internal hyphens.
Any member can edit the description (up to 256 UTF-8 bytes). A join keeps the existing description.
room messages shows only the messages that you sent and received in the room, for one day, like dm list."),
        Some("ide") => (ide::HELP, ide::NOTES),
        Some("dm") => (DM_HELP, "Use vv agent list for recipients. dm list shows the delivery and acknowledgment for each recipient.
History keeps your messages for one day, newest first. Pass next_cursor to --cursor for older messages.
The default limit is 20 (1-50)."),
        _ => return Err("Unknown command. Use vv help.".into()),
    };
    match path {
        [_] => println!("vv {commands}"),
        [group, name] => {
            let line = commands
                .lines()
                .skip(1)
                .find(|line| line.split_whitespace().next() == Some(name))
                .ok_or("Unknown command. Use vv help <group>.")?;
            println!("vv {group} {}", line.trim());
        }
        _ => return Err("Use vv help [group] [command].".into()),
    }
    println!("\n{notes}");
    if matches!(path[0], "room" | "dm") {
        println!("{IDS}\n{RETRY}");
    }
    if path[0] == "agent" {
        println!("{SESSION}");
    }
    Ok(())
}

const NOTICE: &str = "vvorkflow: new mail.";
const WAIT: &str = "Use the installed workspace mail skill (vpager or legacy vvorkflow-mail). Start one vv event wait with run_command, WaitMsBeforeAsync 100 and IsDaemon false. Wait for completion without polling. Read vv inbox. Send replies before vv ack. Restart the wait after draining the batch. Stop on failure or denied permission.";

pub(super) struct Socket {
    ws: WebSocketStream<ClientStream>,
    endpoint: Endpoint,
    // A redirect explicitly refuses the request before execution. A lost
    // reply cannot give this guarantee, so never replay on ordinary EOF.
    first: Option<Request>,
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(super) async fn request(endpoint: &Endpoint, request: Request) -> Result<Socket, String> {
    let stream = endpoint.connect().await.map_err(error)?;
    request_on(endpoint, stream, request).await
}

/// Sends `request` on a stream that is connected to the engine of `endpoint`.
pub(super) async fn request_on(
    endpoint: &Endpoint,
    stream: crate::ClientStream,
    request: Request,
) -> Result<Socket, String> {
    let (mut ws, _) = tokio_tungstenite::client_async(format!("ws://localhost{PATH}"), stream)
        .await
        .map_err(error)?;
    ws.send(Message::text(
        serde_json::to_string(&request).map_err(error)?,
    ))
    .await
    .map_err(error)?;
    Ok(Socket {
        ws,
        endpoint: endpoint.clone(),
        first: Some(request),
    })
}

const STALE_PRIMARY: &str = "The mail profile has no such primary.";

fn redirected(old: &Endpoint, name: &str) -> Result<Endpoint, String> {
    // Never connect to a path supplied by the wire. The checked local
    // pointer, the build and the profile must agree.
    let target = discovery::resolve(old.clone(), None).map_err(error)?;
    if target.profile.is_none()
        || !old.earlier_than(&target.endpoint)
        || target.endpoint.name() != name
    {
        return Err(STALE_PRIMARY.into());
    }
    Ok(target.endpoint)
}

const CLOSED: &str = "The vvorkflow mailbox closed.";
pub(super) async fn read(socket: &mut Socket) -> Result<Response, String> {
    loop {
        let Some(Ok(Message::Text(text))) = socket.ws.next().await else {
            return Err(CLOSED.into());
        };
        let response: Response = serde_json::from_str(&text).map_err(error)?;
        let first = socket.first.take();
        if let Response::ResumeTurn { endpoint } = response {
            let Some(Request::Codex {
                key, native, turn, ..
            }) = first
            else {
                return Err(CLOSED.into());
            };
            let target = redirected(&socket.endpoint, &endpoint)?;
            *socket = request(
                &target,
                Request::Codex {
                    key,
                    native,
                    turn,
                    event: codex::Event::Resume,
                },
            )
            .await?;
            continue;
        }
        if let Response::Redirect { ref endpoint, seen } = response
            && let Some(mut request) = first
        {
            if matches!(request, Request::MatchProcesses(_)) {
                return Err(CLOSED.into());
            }
            let target = redirected(&socket.endpoint, endpoint)?;
            let stream = if let Request::Plugin {
                command: Some(command @ (Command::Listen | Command::ContinueListen(_))),
                ..
            } = &mut request
            {
                *command = seen.map_or(Command::Listen, Command::ContinueListen);
                true
            } else {
                false
            };
            *socket = self::request(&target, request).await?;
            if !stream {
                socket.first = None;
            }
            continue;
        }
        if let Some(
            request @ Request::Plugin {
                command: Some(Command::Listen | Command::ContinueListen(_)),
                ..
            },
        ) = first
        {
            socket.first = Some(request);
        }
        return match response {
            Response::Error(e) => Err(e),
            reply => Ok(reply),
        };
    }
}

fn env_id(name: &str) -> Result<Uuid, String> {
    std::env::var(name)
        .ok()
        .and_then(|v| Uuid::parse_str(&v).ok())
        .ok_or_else(|| format!("Missing or invalid {name}."))
}

fn parse_event(args: &[&str]) -> Result<Command, String> {
    match args {
        ["list"] => Ok(Command::Subscriptions),
        // An earlier engine knows only the subscription without scopes.
        [op @ ("sub" | "unsub"), topic] => Ok(Command::Subscribe {
            topic: topic.to_string(),
            enabled: *op == "sub",
        }),
        [op @ ("sub" | "unsub"), topic, flags @ ..] => Ok(Command::SubscribeScoped {
            topic: topic.to_string(),
            scopes: scopes(flags)?,
            enabled: *op == "sub",
        }),
        ["wait" | "listen"] => Ok(Command::Listen),
        _ => Err(EVENT_HELP.into()),
    }
}

// The scopes of a subscription.
fn scopes(flags: &[&str]) -> Result<Vec<subscriptions::Scope<String>>, String> {
    use subscriptions::Scope;
    let mut scopes = Vec::new();
    let mut at = 0;
    while let Some(flag) = flags.get(at) {
        let value = flags.get(at + 1).map(|value| value.to_string());
        let (scope, used) = match (*flag, value) {
            ("--all", _) => (Scope::All, 1),
            ("--contacts", _) => (Scope::Contacts, 1),
            ("--agent", Some(id)) => (Scope::Agent(id), 2),
            ("--room", Some(room)) => (Scope::Room(room), 2),
            ("--workspace", Some(name)) => (Scope::Workspace(name), 2),
            _ => return Err(EVENT_HELP.into()),
        };
        scopes.push(scope);
        at += used;
    }
    Ok(scopes)
}

fn parse_room(args: &[&str]) -> Result<Command, String> {
    match args {
        ["list"] => Ok(Command::Rooms(None)),
        ["list", id] => Ok(Command::Rooms(Some(id.to_string()))),
        ["reply", id, rest @ ..] => {
            let (body, key) = message_args(rest)?;
            Ok(Command::Send {
                target: Target::RoomReply(id.to_string()),
                key,
                body,
            })
        }
        ["join", room] | ["join", room, _] => Ok(Command::Join {
            room: room.to_string(),
            description: args.get(2).map(|s| s.to_string()),
        }),
        ["leave", room] => Ok(Command::Leave(room.to_string())),
        ["messages", room, flags @ ..] => {
            let (cursor, limit) = page(flags, ROOM_HELP)?;
            Ok(Command::RoomHistory {
                room: room.to_string(),
                cursor,
                limit,
            })
        }
        ["describe", room, text] => Ok(Command::Describe {
            room: room.to_string(),
            description: text.to_string(),
        }),
        ["send", room, rest @ ..] => {
            let (body, key) = message_args(rest)?;
            Ok(Command::Broadcast {
                room: room.to_string(),
                key,
                body,
            })
        }
        _ => Err(ROOM_HELP.into()),
    }
}

fn message_args(args: &[&str]) -> Result<(String, String), String> {
    match args {
        [body] => Ok((body.to_string(), Uuid::new_v4().to_string())),
        [body, "--key", key] => Ok((body.to_string(), key.to_string())),
        _ => Err("Expected <text> [--key <key>]. Quote the message as one argument.".into()),
    }
}

// The page options of a history read.
fn page(flags: &[&str], usage: &str) -> Result<(Option<Uuid>, usize), String> {
    let (mut cursor, mut limit) = (None, None);
    for pair in flags.chunks(2) {
        match pair {
            ["--cursor", id] if cursor.is_none() => cursor = Some(id.parse().map_err(error)?),
            ["--limit", n] if limit.is_none() => limit = Some(n.parse().map_err(error)?),
            _ => return Err(usage.into()),
        }
    }
    Ok((cursor, limit.unwrap_or(DEFAULT_PAGE)))
}

fn parse(args: &[&str]) -> Result<Command, String> {
    match args {
        ["list", flags @ ..] => {
            let (cursor, limit) = page(flags, DM_HELP)?;
            Ok(Command::History { cursor, limit })
        }
        [op @ ("send" | "reply"), id, rest @ ..] => {
            let (body, key) = message_args(rest)?;
            let target = if *op == "send" {
                Target::Agent(id.to_string())
            } else {
                Target::Reply(id.to_string())
            };
            Ok(Command::Send { target, key, body })
        }
        _ => Err(DM_HELP.into()),
    }
}

/// The plugin monitor of a Claude Code session (docs/architecture/mail.md,
/// "Agent registration"): it prints the fixed notice for each new batch of
/// mail, and nothing else, until Claude Code stops it with the session. It
/// never ends by itself: when the engine is away or the connection ends, it
/// connects again after a pause and asks for the conversation that it
/// followed last, and without the variables of a workspace terminal it
/// waits silently.
async fn monitor() -> ! {
    vvorkflow_engine::process::leave_folder();
    let mut monitor = ClaudeMonitor {
        seen: None,
        conversation: env_id("CLAUDE_CODE_SESSION_ID").ok(),
        terminal: env_id("VVORKFLOW_MAILBOX_KEY").ok(),
    };
    if monitor.conversation.is_none() && monitor.terminal.is_none() {
        std::future::pending::<()>().await;
        unreachable!();
    }
    let mut pause = Duration::from_millis(250);
    'reconnect: loop {
        if let Ok(endpoint) = discovery::endpoint()
            && let Ok(mut ws) = request(&endpoint, Request::Monitor(monitor)).await
        {
            loop {
                match read(&mut ws).await {
                    Ok(Response::Redirect { seen, .. }) => {
                        monitor.seen = seen;
                        continue 'reconnect;
                    }
                    Ok(Response::Notice) => {
                        pause = Duration::from_millis(250);
                        let mut out = std::io::stdout();
                        if writeln!(out, "{NOTICE}")
                            .and_then(|()| out.flush())
                            .is_err()
                        {
                            // Claude Code stopped reading: the session ended.
                            std::process::exit(0);
                        }
                    }
                    Ok(Response::Data(followed)) => {
                        if let Some(id) = followed["conversation"]
                            .as_str()
                            .and_then(|id| id.parse().ok())
                        {
                            monitor.conversation = Some(id);
                        }
                    }
                    _ => break,
                }
            }
        }
        tokio::time::sleep(pause).await;
        pause = (pause * 2).min(Duration::from_secs(5));
    }
}

fn print_line(value: &Value) -> Result<(), String> {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{value}")
        .and_then(|()| out.flush())
        .map_err(error)
}

/// Each operation uses the same registration and caller checks as a single command.
async fn command_data(binding: Option<(Agent, Uuid)>, command: Command) -> Result<Value, String> {
    let mut ws = hooks::call(binding, Some(command), binding.is_none()).await?;
    match read(&mut ws).await? {
        Response::Data(value) => Ok(value),
        _ => Err("Unexpected mailbox response.".into()),
    }
}

async fn acknowledge(binding: Option<(Agent, Uuid)>, ids: &[&str]) -> Result<(), String> {
    let mut output = Ok(());
    let mut failed = false;
    let mut last = None;
    let mut drained = false;
    for &id in ids {
        let result = match command_data(binding, Command::Ack(id.to_owned())).await {
            Ok(reply) => {
                // The engine reports the drain only once. The rest of this
                // batch can include muted mail that did not cause a wake.
                drained |= reply["drained"] == true;
                last = Some(reply);
                json!({"id":id, "ok":true})
            }
            Err(message) => {
                failed = true;
                json!({"id":id, "ok":false, "error":message})
            }
        };
        // Once the batch has been printed, a closed result pipe cannot
        // prevent the remaining acknowledgments.
        output = output.and_then(|()| print_line(&result));
    }
    output?;
    // The Codex turn hook reads the single acknowledgment line on its own.
    if let Some(mut reply) = last {
        if drained && reply["remaining"] != 0 {
            reply["drained"] = json!(true);
        }
        print_line(&reply)?;
    }
    if failed {
        return Err("One or more acknowledgments failed.".into());
    }
    Ok(())
}

/// Run a local mailbox command without starting a second engine.
pub async fn cli(group: &str, args: Vec<OsString>) -> Result<(), String> {
    let args: Vec<_> = args
        .iter()
        .map(|s| s.to_str().ok_or("Expected UTF-8 arguments."))
        .collect::<Result<_, _>>()?;
    let (binding, group, args) = match (group, args.as_slice()) {
        ("--session", [name, native, group, rest @ ..]) => (
            Some((hooks::agent(name)?, native.parse::<Uuid>().map_err(error)?)),
            *group,
            rest,
        ),
        ("--session", _) => return Err(SESSION.into()),
        (group, rest) => (None, group, rest),
    };
    if matches!(group, "help" | "--help" | "-h") {
        return help(args);
    }
    match args {
        [] if group != "inbox" => return help(&[group]),
        ["--help" | "-h" | "help"] => return help(&[group]),
        [name, "--help" | "-h"] | ["help", name] if group != "ack" => return help(&[group, name]),
        _ if group != "agent" => {}
        ["monitor"] => monitor().await,
        ["hook", name] => return hooks::hook(name, None).await,
        ["hook", "agy", parent] => return hooks::hook("agy", Some(parent)).await,
        ["owner", name, id, parent, scope] => {
            if let Err(e) = hooks::own(name, id, parent, scope).await {
                let _ = writeln!(std::io::stdout(), "error: {e}");
                return Err(e);
            }
            return Ok(());
        }
        _ => {}
    }
    if group == "ide" {
        return ide::run(binding, args).await;
    }
    if group == "agent" && args.first() == Some(&"register") {
        let (workspace, terminal) = match args {
            ["register"] => (None, None),
            ["register", "--workspace", key] => (Some(*key), None),
            ["register", "--terminal", id] => (None, Some(*id)),
            _ => return Err(AGENT_HELP.into()),
        };
        let id = hooks::register(binding, None, workspace, terminal, 0, None)?;
        println!("{}", json!({"id":id}));
        return Ok(());
    }
    if group == "agent" && args == ["unregister"] {
        let caller = binding.is_none();
        let mut ws = hooks::call(binding, None, caller).await?;
        read(&mut ws).await?;
        println!("{}", json!({"unregistered":true}));
        return Ok(());
    }
    let command = match group {
        "agent" if args == ["whoami"] => Command::Whoami,
        "agent" if args == ["list"] => Command::List,
        "agent" => return Err(AGENT_HELP.into()),
        "inbox" if args.is_empty() => Command::Inbox,
        "inbox" if args == ["--ack"] => {
            let batch = command_data(binding, Command::Inbox).await?;
            // Flush the whole batch first. A closed pipe must leave it pending.
            print_line(&batch)?;
            let ids = batch
                .as_array()
                .ok_or("Expected an inbox batch.")?
                .iter()
                .map(|item| item["id"].as_str().ok_or("Expected an inbox item ID."))
                .collect::<Result<Vec<_>, _>>()?;
            return acknowledge(binding, &ids).await;
        }
        "ack" if args.len() == 1 => Command::Ack(args[0].to_string()),
        "ack" if args.len() > 1 => return acknowledge(binding, args).await,
        "ack" | "inbox" => return Err(MAIL_HELP.into()),
        "room" => parse_room(args)?,
        "event" => parse_event(args)?,
        "dm" => parse(args)?,
        _ => return Err("Unknown command group.".into()),
    };
    let retry = match &command {
        Command::Send { key, .. } | Command::Broadcast { key, .. } => Some(key.clone()),
        _ => None,
    };
    if matches!(command, Command::Listen) {
        // It stays until mail comes.
        vvorkflow_engine::process::leave_folder();
    }
    let caller = binding.is_none();
    let mut ws = hooks::call(binding, Some(command), caller).await?;
    loop {
        let reply = read(&mut ws).await.map_err(|e| match &retry {
            Some(key) => format!("{e} Retry key {}", json!(key)),
            None => e,
        })?;
        match reply {
            Response::Notice => {
                writeln!(std::io::stdout(), "{NOTICE}").map_err(error)?;
                std::io::stdout().flush().map_err(error)?;
                if args == ["wait"] {
                    return Ok(());
                }
            }
            Response::Ended if args == ["listen"] => return Ok(()),
            Response::Data(mut value) => {
                if let Some(key) = &retry {
                    value["key"] = json!(key);
                }
                println!("{value}");
                return Ok(());
            }
            _ => return Err("Unexpected mailbox response.".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn history_flags_are_optional_and_unambiguous() {
        use super::*;
        let id = Uuid::new_v4();
        let cursor = id.to_string();
        for flags in [
            ["list", "--limit", "5", "--cursor", &cursor],
            ["list", "--cursor", &cursor, "--limit", "5"],
        ] {
            assert!(
                matches!(parse(&flags), Ok(Command::History { cursor: Some(value), limit: 5 }) if value == id)
            );
        }
        assert!(parse(&["list", "--cursor", "bad"]).is_err());
        assert!(parse(&["list", "--limit"]).is_err());
        assert!(parse(&["list", "--limit", "2", "--limit", "3"]).is_err());
        assert!(matches!(
            parse_room(&["messages", "abc", "--cursor", &cursor]),
            Ok(Command::RoomHistory { room, cursor: Some(value), limit: DEFAULT_PAGE }) if room == "abc" && value == id
        ));
        assert!(parse_room(&["messages"]).is_err());
        assert!(parse_room(&["messages", "abc", "--limit"]).is_err());
        assert!(parse_room(&["send", "abc", "hello", "--key", "key"]).is_ok());
        assert!(parse(&["send", "abc", "key", "hello"]).is_err());
    }

    #[test]
    fn a_subscription_with_scopes_is_a_new_command() {
        use super::*;
        use subscriptions::Scope;
        // Without scopes, the command of an earlier engine.
        assert!(matches!(
            parse_event(&["sub", "agent.*"]),
            Ok(Command::Subscribe { topic, enabled: true }) if topic == "agent.*"
        ));
        let Ok(Command::SubscribeScoped {
            topic,
            scopes,
            enabled: false,
        }) = parse_event(&[
            "unsub",
            "agent.online",
            "--room",
            "team",
            "--agent",
            "1a2b",
            "--workspace",
            "my app",
            "--contacts",
            "--all",
        ])
        else {
            panic!("a scoped unsub")
        };
        assert_eq!(topic, "agent.online");
        assert_eq!(
            scopes,
            [
                Scope::Room("team".into()),
                Scope::Agent("1a2b".into()),
                Scope::Workspace("my app".into()),
                Scope::Contacts,
                Scope::All,
            ]
        );
        for flags in [
            &["sub", "agent.online", "--room"][..],
            &["sub", "agent.online", "--agent"],
            &["sub", "agent.online", "--every"],
            &["sub", "agent.online", "team"],
        ] {
            assert!(parse_event(flags).is_err());
        }
    }
}
