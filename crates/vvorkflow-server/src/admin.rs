//! Local administration of the desktop profile, also on a headless host.
//! The CLI never starts a server or writes the listener and device files.
use std::ffi::OsString;
use std::io::{self, IsTerminal, Write};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use tokio::sync::oneshot;
use tokio::time::timeout;
use vvorkflow_engine::RealPath;
use vvorkflow_server::{
    Endpoint, Permissions, Prompt,
    access::{self, Action, Review, State},
    direct_address, listen_address,
};

const USAGE: &str = "Use vvorkflow-server with one of these commands:
  remote status | remote on [--address IP:PORT] | remote off
  pair allow [--grant LIST] | pair connect NAME wss://HOST:PORT [--grant LIST]
  devices list | devices grant ID LIST | devices forget ID
  devices address ID HOST:PORT
LIST is none or a comma-separated list of files.read, files.write, terminal, mail, admin.";

enum Command {
    Status,
    Bind(Option<String>),
    Choose,
    List,
    Change(Action),
    Pair(Option<(String, String)>, Option<Permissions>),
}

fn grants(list: &str) -> Result<Permissions, String> {
    let mut permissions = Permissions::default();
    if list.trim() != "none" {
        for token in list.split(',') {
            let permission = serde_json::from_value(serde_json::Value::String(token.trim().into()))
                .map_err(|_| "Choose files.read, files.write, terminal, mail, admin or none.")?;
            if !permissions.0.insert(permission) {
                return Err("List each permission only once.".into());
            }
        }
    }
    Ok(permissions)
}

fn parse(group: &str, args: &[&str]) -> Result<Command, String> {
    Ok(match (group, args) {
        ("remote", ["status"]) => Command::Status,
        ("remote", ["off"]) => Command::Bind(None),
        ("remote", ["on"]) => Command::Choose,
        ("remote", ["on", "--address", address]) => {
            Command::Bind(Some(listen_address(address)?.to_string()))
        }
        ("devices", ["list"]) => Command::List,
        ("devices", ["address", id, address]) => Command::Change(Action::Route {
            id: id.to_string(),
            address: direct_address(address)?.to_string(),
        }),
        ("devices", ["grant", id, list]) => Command::Change(Action::Update {
            id: id.to_string(),
            permissions: grants(list)?,
        }),
        ("devices", ["forget", id]) => Command::Change(Action::Forget { id: id.to_string() }),
        ("pair", args) => {
            let (args, grant) = match args {
                [args @ .., "--grant", list] => (args, Some(grants(list)?)),
                _ => (args, None),
            };
            let target = match args {
                ["allow"] => None,
                ["connect", name, url] if (1..=64).contains(&name.trim().chars().count()) => {
                    let address =
                        direct_address(url.strip_prefix("wss://").ok_or("Use wss://HOST:PORT.")?)?;
                    Some((name.trim().to_owned(), address.to_string()))
                }
                _ => {
                    return Err(format!(
                        "Invalid command. Use vvorkflow-server {group} --help."
                    ));
                }
            };
            Command::Pair(target, grant)
        }
        _ => {
            return Err(format!(
                "Invalid command. Use vvorkflow-server {group} --help."
            ));
        }
    })
}

// Keep a device name, an address or an engine error on one terminal line.
pub(super) fn display(text: &str) -> String {
    text.chars().flat_map(char::escape_debug).collect()
}

fn describe(state: &State) {
    println!(
        "Remote connections: {}",
        match state.enabled {
            Some(true) => "on",
            Some(false) => "off",
            None => "unknown",
        }
    );
    println!(
        "Saved address: {}",
        display(state.preferred_address.as_deref().unwrap_or("none"))
    );
    println!(
        "Listening: {}",
        display(state.address.as_deref().unwrap_or("no"))
    );
    println!("Retrying: {}", state.retrying);
    if let Some(problem) = &state.problem {
        println!("Problem: {}", display(problem));
    }
}

fn tty() -> Result<(), String> {
    if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
        return Err("Use an interactive terminal for confirmation.".into());
    }
    Ok(())
}

// A dedicated thread lets the CLI exit on timeout or peer cancellation
// even if the terminal read is still blocked. The runtime waits for its own
// blocking jobs on shutdown.
async fn ask(question: &str) -> Result<String, String> {
    tty()?;
    let (tx, rx) = oneshot::channel();
    write!(io::stderr(), "{question} ")
        .and_then(|_| io::stderr().flush())
        .map_err(|e| e.to_string())?;
    std::thread::Builder::new()
        .spawn(move || {
            let mut text = String::new();
            let result = match io::stdin().read_line(&mut text) {
                Ok(0) | Err(_) => Err("Cancelled.".to_owned()),
                Ok(_) => Ok(text.trim().to_owned()),
            };
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|_| "Cancelled.")?
}

fn label(address: SocketAddr) -> &'static str {
    use std::net::IpAddr;
    match address.ip().to_canonical() {
        IpAddr::V4(v) if v.octets()[0] == 100 && (64..128).contains(&v.octets()[1]) => {
            "shared range, possible overlay"
        }
        IpAddr::V4(v) if v.is_private() => "private",
        IpAddr::V6(v) if v.is_unique_local() => "unique local",
        _ => "other, possibly public",
    }
}

async fn choose(addresses: &[String]) -> Result<String, String> {
    tty()?;
    if addresses.is_empty() {
        return Err("No address found. Use remote on --address IP:PORT.".into());
    }
    for (i, value) in addresses.iter().enumerate() {
        let address = listen_address(value)?;
        eprintln!("{}. {address} ({})", i + 1, label(address));
    }
    let index = ask("Select an address by number:")
        .await?
        .parse::<usize>()
        .ok()
        .and_then(|n| n.checked_sub(1));
    index
        .and_then(|i| addresses.get(i))
        .cloned()
        .ok_or_else(|| "No address selected.".into())
}

async fn confirm(
    prompt: Prompt,
    grant: Option<Permissions>,
    input: impl AsyncFn(&str) -> Result<String, String>,
) -> Result<Permissions, String> {
    let code = display(&prompt.code);
    let address = display(&prompt.address);
    let mut line = format!("Device {address}  Code {code}\n");
    if let Some(selected) = &grant {
        let list = serde_json::to_string(selected).map_err(|e| e.to_string())?;
        line.push_str(&format!("Grant on this computer: {list}\n"));
    }
    line.push_str("Codes match? [y/N]");
    let answer = input(&line).await?;
    if !matches!(answer.to_ascii_lowercase().as_str(), "y" | "yes") {
        return Err("Pairing cancelled.".into());
    }
    let permissions = match grant {
        Some(grant) => grant,
        None => grants(
            &input(
                "Grant on this computer (files.read, files.write, terminal, mail, admin or none):",
            )
            .await?,
        )?,
    };
    if prompt.client_only {
        permissions.check_client()?;
    }
    Ok(permissions)
}

async fn pair(
    endpoint: &Endpoint,
    target: Option<(String, String)>,
    grant: Option<Permissions>,
) -> Result<(), String> {
    tty()?;
    let (prompt, shown) = oneshot::channel();
    let (send, answer) = oneshot::channel();
    let review = Review { prompt, answer };
    let exchange = async {
        match target {
            Some((name, address)) => access::pair(endpoint, name, &address, review).await,
            None => {
                eprintln!("Waiting up to two minutes for a device.");
                access::receive(endpoint, review).await
            }
        }
    };
    tokio::pin!(exchange);
    let prompt = tokio::select! {
        result = &mut exchange => return result,
        info = shown => match info {
            Ok(prompt) => prompt,
            Err(_) => return exchange.await,
        },
    };
    // The engine also enforces the shared deadline through peer readiness.
    timeout(Duration::from_secs(90), async {
        let permissions = tokio::select! {
            result = &mut exchange => return result,
            approved = confirm(prompt, grant, ask) => approved?,
        };
        send.send(permissions).map_err(|_| "Pairing expired.")?;
        exchange.await
    })
    .await
    .map_err(|_| "Pairing expired.")?
}

pub(super) fn settings_path() -> Result<PathBuf, String> {
    Ok(dirs::config_dir()
        .ok_or("Cannot find the configuration folder.")?
        .join(if vvorkflow_server::PROFILE_DIR == "vvorkflow-preview" {
            "io.github.vulpes-facility.vvorkflow.preview"
        } else {
            "io.github.vulpes-facility.vvorkflow"
        })
        .join("settings.json"))
}

pub(super) fn check_environment() -> Result<(), String> {
    if [
        "VVORKFLOW_DIRECT_ADDR",
        "VVORKFLOW_REMOTE_PORT",
        "VVORKFLOW_TOKEN",
    ]
    .iter()
    .any(|key| std::env::var_os(key).is_some_and(|s| !s.is_empty()))
    {
        return Err(
            "Unset explicit listener and token variables to manage the desktop profile.".into(),
        );
    }
    Ok(())
}

pub(super) async fn run(group: &str, args: impl Iterator<Item = OsString>) -> Result<(), String> {
    let args = args
        .map(|a| a.into_string().map_err(|_| "Use UTF-8 arguments."))
        .collect::<Result<Vec<_>, _>>()?;
    let args = args.iter().map(String::as_str).collect::<Vec<_>>();
    if matches!(&args[..], [] | ["--help" | "-h"]) {
        println!("{USAGE}");
        return Ok(());
    }
    let command = parse(group, &args)?;
    if matches!(command, Command::Pair(..) | Command::Choose) {
        tty()?;
    }
    check_environment()?;
    let root = vvorkflow_engine::projects_root_from_env().map_err(|e| e.message)?;
    let root = RealPath::resolve(root).map_err(|e| e.to_string())?;
    let settings = settings_path()?;
    let local = Endpoint::of_user()?;
    let (endpoint, hello, state) = access::managed(&local, &root, &settings).await?;
    let action = match command {
        Command::Status => {
            println!(
                "Engine: {}  Protocol: {}",
                display(hello.engine_version.as_deref().unwrap_or("unknown")),
                hello.protocol
            );
            println!(
                "Projects: {}",
                display(&root.for_external().to_string_lossy())
            );
            describe(&state);
            return Ok(());
        }
        Command::List => {
            if let Some(problem) = state.problem {
                eprintln!("Problem: {}", display(&problem));
            }
            for d in state.devices {
                println!(
                    "{}  {}  {}  {}",
                    display(&d.id),
                    display(&d.name),
                    display(d.address.as_deref().unwrap_or("no return address")),
                    serde_json::to_string(&d.permissions).map_err(|e| e.to_string())?
                );
            }
            return Ok(());
        }
        Command::Pair(target, grant) => {
            if !state.peers || state.address.is_none() {
                return Err("Turn on remote connections with a compatible engine first.".into());
            }
            pair(&endpoint, target, grant).await?;
            println!("Paired.");
            return Ok(());
        }
        Command::Choose => {
            let address = choose(&state.addresses).await?;
            let (current, _, _) = access::managed(&local, &root, &settings).await?;
            if current.name() != endpoint.name() {
                return Err("The primary engine changed. Select the address again.".into());
            }
            Action::Bind {
                address: Some(address),
            }
        }
        Command::Bind(address) => Action::Bind { address },
        Command::Change(action) => action,
    };
    let result = access::settings(&endpoint, action).await?;
    describe(&result);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_server::Permission;

    #[test]
    fn only_an_explicit_address_can_turn_on_a_listener_without_a_question() {
        assert!(matches!(parse("remote", &["on"]), Ok(Command::Choose)));
        assert!(matches!(parse("remote", &["off"]), Ok(Command::Bind(None))));
        for address in [
            "0.0.0.0:7879",
            "[::]:7879",
            "[::ffff:0.0.0.0]:80",
            "[ff02::1]:10",
            "localhost:7879",
            "127.0.0.1:0",
        ] {
            assert!(parse("remote", &["on", "--address", address]).is_err());
        }
        assert!(matches!(
            parse("remote", &["on", "--address", "[::1]:7879"]),
            Ok(Command::Bind(Some(_)))
        ));
        assert!(label("100.64.0.1:7879".parse().unwrap()).contains("possible"));
        assert!(label("203.0.113.1:7879".parse().unwrap()).contains("public"));
    }

    #[test]
    fn grants_are_an_explicit_replacement() {
        assert!(grants("none").unwrap().0.is_empty());
        for bad in [
            "",
            "none,mail",
            "mail,mail",
            "files",
            "admin,",
            "terminal,read",
        ] {
            assert!(grants(bad).is_err(), "{bad}");
        }
        let Ok(Command::Change(Action::Update { id, permissions })) =
            parse("devices", &["grant", "peer", "files.read,terminal"])
        else {
            panic!()
        };
        assert_eq!(id, "peer");
        assert_eq!(
            permissions.0,
            [Permission::Read, Permission::Terminal].into()
        );
        assert!(parse("devices", &["forget", "peer", "extra"]).is_err());
        assert!(parse("devices", &["address", "peer", "[::]:7879"]).is_err());
        assert!(matches!(
            parse("pair", &["connect", "box", "wss://Build-Box:7879"]),
            Ok(Command::Pair(Some((_, route)), None)) if route == "build-box:7879"
        ));
        assert!(parse("pair", &["connect", "box", "ws://127.0.0.1:7879"]).is_err());
        assert!(matches!(
            parse(
                "pair",
                &["connect", "box", "wss://127.0.0.1:7879", "--grant", "none"]
            ),
            Ok(Command::Pair(Some(_), Some(_)))
        ));
    }

    fn prompt() -> Prompt {
        Prompt {
            code: "0001 0002".into(),
            address: "device\n\u{1b}[2J".into(),
            client_only: true,
        }
    }

    #[tokio::test]
    async fn even_a_preselected_grant_needs_the_full_code_and_a_positive_answer() {
        for answer in ["", "n", "no", "unknown"] {
            let failed = confirm(
                prompt(),
                Some(grants("files.read").unwrap()),
                async |line| {
                    assert!(line.contains("0001 0002"));
                    assert!(!line.contains('\u{1b}'));
                    assert_eq!(line.lines().count(), 3);
                    Ok(answer.into())
                },
            )
            .await;
            assert!(failed.is_err());
        }
        assert!(
            confirm(prompt(), None, async |_| Err("EOF".into()))
                .await
                .is_err()
        );
        for grant in [
            "none",
            "files.read,mail",
            "admin",
            "files.read,admin",
            "terminal",
        ] {
            assert!(
                confirm(prompt(), Some(grants(grant).unwrap()), async |_| Ok(
                    "yes".into()
                ))
                .await
                .is_err()
            );
        }
        let selected = confirm(prompt(), None, async |line| {
            Ok(if line.contains("Codes match") {
                "y"
            } else {
                "files.read"
            }
            .into())
        })
        .await
        .unwrap();
        assert_eq!(selected, grants("files.read").unwrap());
    }
}
