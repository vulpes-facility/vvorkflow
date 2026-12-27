//! The terminal sessions of the engine, with the real shell of the user
//! (`docs/architecture.md`, "Terminal sessions"). The commands work in each
//! shell of each system: sh, bash, zsh, PowerShell, and cmd.

use std::sync::Arc;
use std::time::{Duration, Instant};

use vvorkflow_engine::Engine;
use vvorkflow_engine::session::{Delivery, Session};
use vvorkflow_engine::terminal::Terminal;
use vvorkflow_protocol::{CreateSession, ErrorCode, ListProfiles, ListSessions, SessionRef};

fn engine() -> (tempfile::TempDir, Engine) {
    let root = tempfile::tempdir().unwrap();
    let engine = Engine::new(&root.path().canonicalize().unwrap()).unwrap();
    (root, engine)
}

fn create(engine: &Engine, columns: u16, rows: u16) -> Arc<Session> {
    let info = engine
        .create_session(CreateSession {
            columns,
            rows,
            worktree: None,
            profile: None,
            workspace: None,
        })
        .unwrap();
    engine.sessions().get(&info.id).unwrap()
}

/// Takes the deliveries of a client until `done` says that they are enough.
///
/// The client answers the queries of the program, as the terminal of the web
/// UI does while it is attached: on Windows, the pseudo-console asks for the
/// position of the cursor before the shell starts, and waits for the answer.
fn take_until(session: &Session, client: u64, done: impl Fn(&[Delivery]) -> bool) -> Vec<Delivery> {
    let deadline = Instant::now() + Duration::from_secs(20);
    let info = session.info();
    let mut terminal = Terminal::new(info.columns, info.rows);
    let mut all = Vec::new();
    while !done(&all) {
        assert!(Instant::now() < deadline, "no such delivery: {all:?}");
        for delivery in session.take(client) {
            let answers = match &delivery {
                Delivery::Screen {
                    columns,
                    rows,
                    bytes,
                } => {
                    terminal = Terminal::new(*columns, *rows);
                    terminal.write(bytes)
                }
                Delivery::Output { bytes, passive } => {
                    let answers = terminal.write(bytes);
                    if *passive { Vec::new() } else { answers }
                }
                Delivery::Resized { columns, rows } => {
                    terminal.resize(*columns, *rows);
                    Vec::new()
                }
                _ => Vec::new(),
            };
            if !answers.is_empty() {
                // The session can end before the answers reach it.
                let _ = session.write(&answers);
            }
            all.push(delivery);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    all
}

fn output(deliveries: &[Delivery]) -> String {
    let mut text = Vec::new();
    for delivery in deliveries {
        match delivery {
            Delivery::Screen { bytes, .. } | Delivery::Output { bytes, .. } => {
                text.extend_from_slice(bytes)
            }
            _ => {}
        }
    }
    String::from_utf8_lossy(&text).into_owned()
}

fn waker() -> Arc<dyn Fn() + Send + Sync> {
    Arc::new(|| {})
}

/// A session runs the shell in the projects root: an attached client gets a
/// screen first, then the output of the commands that it writes.
#[test]
fn a_session_runs_the_shell_of_the_user() {
    let (root, engine) = engine();
    let session = create(&engine, 80, 24);
    let list = engine.list_sessions(ListSessions::default());
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id.len(), 16);
    assert!(
        list[0]
            .id
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    );
    assert_eq!(
        list[0].folder,
        root.path().canonicalize().unwrap().display().to_string()
    );
    assert_eq!((list[0].columns, list[0].rows), (80, 24));

    session.attach(1, waker()).unwrap();
    let first = take_until(&session, 1, |all| !all.is_empty());
    assert!(matches!(
        first[0],
        Delivery::Screen {
            columns: 80,
            rows: 24,
            ..
        }
    ));

    session.write(b"echo vvorkflow-check\r").unwrap();
    take_until(&session, 1, |all| {
        output(all).matches("vvorkflow-check").count() >= 2
    });
    session.kill();
}

/// A reply belongs to the output, even if the clients drain their queues
/// in a different order or one of them requests another screen. The most
/// recently active client answers, after a terminal that always answers.
#[test]
fn only_one_attached_terminal_answers_a_query() {
    let (_root, engine) = engine();
    let session = create(&engine, 80, 24);
    let attach = |id, passive| {
        session.attach_with_options(id, waker(), passive).unwrap();
        assert!(matches!(session.take(id)[0], Delivery::Screen { .. }));
    };
    let mut number = 0;
    let mut check = |active, other: Option<u64>| {
        number += 1;
        let marker = format!("vv-response-{number}-end");
        session
            .write(format!("echo {marker}\r").as_bytes())
            .unwrap();
        for id in [active].into_iter().chain(other) {
            // A previous command can still have output in this queue.
            // It keeps the role that it had when the engine queued it.
            let frames = take_until(&session, id, |all| output(all).contains(&marker));
            let selected: Vec<_> = frames.into_iter().filter(|frame| {
                matches!(frame, Delivery::Output { passive, .. } if *passive == (id != active))
            }).collect();
            assert!(output(&selected).contains(&marker), "client {id}, {marker}");
        }
    };
    session.watch_end(1, waker());
    attach(2, true);
    check(2, None);
    // An attach makes a client active.
    attach(3, true);
    check(3, Some(2));
    // So do the input, the size and the clear of the client.
    session.note_active(2);
    check(2, Some(3));
    session.resize(90, 30, None).unwrap();
    session.note_active(3);
    check(3, Some(2));
    session.detach(3);
    check(2, None);
    attach(3, true);
    check(3, Some(2));
    // A terminal without the capability always answers.
    attach(2, false);
    check(2, Some(3));
    session.note_active(3);
    check(2, Some(3));
    session.detach_output(2);
    check(3, None);
    session.kill();
}

/// The engine lists its profiles with the default profile first, starts the
/// shell of a named profile, and refuses a name that it does not have.
#[test]
fn a_session_starts_the_shell_of_a_profile() {
    let (_root, engine) = engine();
    let profiles = engine.list_profiles(ListProfiles {});
    assert!(!profiles.is_empty(), "the engine finds no shell");
    let mut names: Vec<&str> = profiles
        .iter()
        .map(|profile| profile.name.as_str())
        .collect();
    names.sort_unstable();
    names.dedup();
    assert_eq!(
        names.len(),
        profiles.len(),
        "each name is once in {profiles:?}"
    );
    let defaults: Vec<usize> = (0..profiles.len())
        .filter(|at| profiles[*at].default)
        .collect();
    assert!(
        defaults.is_empty() || defaults == [0],
        "at most one default, and it is first: {profiles:?}"
    );

    // The last profile is another shell than the default one, where the
    // computer has more than one.
    let last = profiles.last().unwrap();
    let info = engine
        .create_session(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: Some(last.name.clone()),
            workspace: None,
        })
        .unwrap();
    // The session tells the command language of its program, which a paste
    // of paths quotes for.
    assert_eq!(
        info.shell,
        Some(vvorkflow_engine::session_shell(
            &last.program,
            cfg!(windows)
        ))
    );
    let session = engine.sessions().get(&info.id).unwrap();
    session.attach(1, waker()).unwrap();
    session.write(b"echo vvorkflow-profile\r").unwrap();
    take_until(&session, 1, |all| {
        output(all).matches("vvorkflow-profile").count() >= 2
    });
    session.kill();

    let refused = engine
        .create_session(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: Some("no such shell".to_owned()),
            workspace: None,
        })
        .unwrap_err();
    assert_eq!(refused.code, ErrorCode::InvalidArgument);
}

#[test]
fn retired_mail_and_setup_profiles_cannot_launch_programs() {
    let (_root, engine) = engine();
    assert!(
        engine
            .list_profiles(ListProfiles {})
            .iter()
            .all(|p| !p.name.starts_with("vvorkflow/mail/"))
    );
    for (profile, workspace) in [
        ("vvorkflow/mail/codex/untrusted/program", None),
        (
            "vvorkflow/mail/codex/untrusted/program",
            Some("project".into()),
        ),
        ("vvorkflow/plugin/codex", Some("project".into())),
        (
            "vvorkflow/plugin/setup/claude,codex",
            Some("project".into()),
        ),
        ("vvorkflow/plugin/setup/", Some("project".into())),
        ("vvorkflow/plugin/setup/codex,codex", Some("project".into())),
        (
            "vvorkflow/plugin/setup/claude,unknown",
            Some("project".into()),
        ),
        ("vvorkflow/plugin/setup/agy,../path", Some("project".into())),
        ("vvorkflow/plugin/claude;echo", Some("project".into())),
        ("vvorkflow/plugin/../arbitrary", Some("project".into())),
    ] {
        let err = engine
            .create_session(CreateSession {
                columns: 80,
                rows: 24,
                worktree: None,
                profile: Some(profile.into()),
                workspace,
            })
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidArgument);
    }
    assert!(engine.list_sessions(ListSessions::default()).is_empty());
}

/// A change of the size reaches the attached clients, before the output
/// that follows it. A size outside the limits is refused.
#[test]
fn a_resize_reaches_each_client() {
    let (_root, engine) = engine();
    let session = create(&engine, 80, 24);
    session.attach(7, waker()).unwrap();
    take_until(&session, 7, |all| !all.is_empty());
    session.resize(100, 30, None).unwrap();
    take_until(&session, 7, |all| {
        all.contains(&Delivery::Resized {
            columns: 100,
            rows: 30,
        })
    });
    let info = session.info();
    assert_eq!((info.columns, info.rows), (100, 30));
    assert_eq!(
        session.resize(1, 30, None).unwrap_err().code,
        ErrorCode::InvalidArgument
    );
    assert_eq!(
        engine
            .create_session(CreateSession {
                columns: 80,
                rows: 201,
                worktree: None,
                profile: None,
                workspace: None,
            })
            .unwrap_err()
            .code,
        ErrorCode::InvalidArgument
    );
    session.kill();
}

/// The end of the shell ends the session: each attached client gets its exit
/// code once, and the session is gone.
#[test]
fn the_end_of_the_shell_ends_the_session() {
    let (_root, engine) = engine();
    let session = create(&engine, 80, 24);
    session.attach(1, waker()).unwrap();
    session.write(b"exit 3\r").unwrap();
    let all = take_until(&session, 1, |all| {
        matches!(all.last(), Some(Delivery::Ended(_)))
    });
    let Some(Delivery::Ended(exit)) = all.last() else {
        unreachable!()
    };
    assert_eq!((exit.code, exit.signal), (Some(3), None));
    assert!(session.take(1).is_empty());
    // A client that got the end finds no session, also before the
    // pseudo-terminal closed: a shutdown then needs no force.
    assert_eq!(engine.sessions().count(), 0);
    assert!(engine.list_sessions(ListSessions::default()).is_empty());
    assert_eq!(
        session.attach(1, waker()).unwrap_err().code,
        ErrorCode::NotFound
    );
    assert_eq!(session.write(b"x").unwrap_err().code, ErrorCode::NotFound);
}

/// A kill ends the session as the close of a terminal window does.
#[test]
fn a_kill_ends_the_session() {
    let (_root, engine) = engine();
    let session = create(&engine, 80, 24);
    session.attach(1, waker()).unwrap();
    let id = session.id().to_owned();
    engine
        .kill_session(SessionRef {
            session: id.clone(),
        })
        .unwrap();
    let deliveries = take_until(&session, 1, |all| {
        matches!(all.last(), Some(Delivery::Ended(_)))
    });
    if let Some(Delivery::Ended(exit)) = deliveries.last() {
        #[cfg(windows)]
        assert_ne!(exit.code, Some(0xc0000142), "closed ConPTY during startup");
        assert_eq!(
            deliveries
                .iter()
                .filter(|d| matches!(d, Delivery::Ended(_)))
                .count(),
            1,
            "{exit:?}"
        );
    }
    assert_eq!(
        engine
            .kill_session(SessionRef { session: id })
            .unwrap_err()
            .code,
        ErrorCode::NotFound
    );
}

/// A client that does not take its output gets a screen in its place, when
/// its queue is full: the queue never holds more than its limit.
#[cfg(unix)]
#[test]
fn a_full_queue_becomes_a_screen() {
    let (_root, engine) = engine();
    let session = create(&engine, 80, 24);
    session.attach(1, waker()).unwrap();
    take_until(&session, 1, |all| !all.is_empty());
    session
        .write(b"head -c 3000000 /dev/zero | tr '\\0' x; echo; echo vv-done\r")
        .unwrap();
    // The output of the command is larger than the queue: wait for its end.
    std::thread::sleep(Duration::from_secs(2));
    let all = take_until(&session, 1, |all| output(all).contains("vv-done"));
    assert!(matches!(all[0], Delivery::Screen { .. }), "{:?}", &all[..1]);
    let queued: usize = all
        .iter()
        .map(|delivery| match delivery {
            Delivery::Output { bytes, .. } => bytes.len(),
            _ => 0,
        })
        .sum();
    assert!(
        queued <= vvorkflow_engine::session::OUTPUT_LIMIT,
        "{queued} bytes"
    );
    session.kill();
}

/// A session starts only in an open worktree, or in the projects root.
#[test]
fn a_session_starts_only_in_an_open_folder() {
    let (_root, engine) = engine();
    let other = tempfile::tempdir().unwrap();
    let refused = engine
        .create_session(CreateSession {
            columns: 80,
            rows: 24,
            worktree: Some(other.path().display().to_string()),
            profile: None,
            workspace: None,
        })
        .unwrap_err();
    assert_eq!(refused.code, ErrorCode::PermissionDenied);
    assert!(engine.list_sessions(ListSessions::default()).is_empty());
}

/// A job that outlives the shell does not keep the session: the session
/// ends, sends no output after its end, and closes the pseudo-terminal, so
/// that the threads of the session let it go.
#[cfg(unix)]
#[test]
fn a_job_that_outlives_the_shell_does_not_keep_the_session() {
    let (_root, engine) = engine();
    let session = create(&engine, 80, 24);
    session.attach(1, waker()).unwrap();
    take_until(&session, 1, |all| !all.is_empty());
    session
        .write(b"(while echo tick; do sleep 0.2; done) & disown; exit 0\r")
        .unwrap();
    take_until(&session, 1, |all| {
        matches!(all.last(), Some(Delivery::Ended(_)))
    });
    std::thread::sleep(Duration::from_millis(500));
    assert!(session.take(1).is_empty(), "output after the end");
    let deadline = Instant::now() + Duration::from_secs(10);
    while Arc::strong_count(&session) > 1 {
        assert!(Instant::now() < deadline, "a thread keeps the session");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn an_end_watch_has_no_output_and_survives_detach() {
    let (_root, engine) = engine();
    let session = create(&engine, 80, 24);
    assert!(session.watch_end(1, waker()));
    assert!(session.watch_end(1, waker()));
    session.resize(81, 25, None).unwrap();
    assert!(session.take(1).is_empty());
    session.attach(1, waker()).unwrap();
    assert!(matches!(
        session.take(1).first(),
        Some(Delivery::Screen { .. })
    ));
    assert!(session.detach_output(1));
    session.resize(82, 26, None).unwrap();
    session.write(b"echo hello\rexit 0\r").unwrap();
    let messages = take_until(&session, 1, |all| {
        matches!(all.last(), Some(Delivery::Ended(_)))
    });
    assert!(matches!(messages.as_slice(), [Delivery::Ended(_)]));
    assert!(session.take(1).is_empty());
    assert!(!session.watch_end(1, waker()));
}

#[test]
fn reserving_an_idle_shutdown_blocks_a_new_shell() {
    let (_root, engine) = engine();
    engine.sessions().close_if_idle().unwrap();
    let error = engine
        .create_session(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: None,
            workspace: None,
        })
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::FailedPrecondition);
    assert_eq!(engine.sessions().count(), 0);
}

#[cfg(unix)]
#[test]
fn a_shell_that_ignores_hangup_reaches_the_kill_deadline() {
    use vvorkflow_engine::session::KILL_TIME;
    let (root, engine) = engine();
    let shell = vvorkflow_protocol::TerminalProfile {
        name: "wait".into(),
        program: "/bin/sh".into(),
        arguments: vec!["-c".into(), "trap '' HUP; echo ready; exec sleep 30".into()],
        default: false,
    };
    let info = engine
        .sessions()
        .create(root.path(), 80, 24, &shell, None)
        .unwrap();
    let session = engine.sessions().get(&info.id).unwrap();
    session.attach(1, waker()).unwrap();
    take_until(&session, 1, |all| {
        all.iter().any(|message| {
            let bytes = match message {
                Delivery::Screen { bytes, .. } | Delivery::Output { bytes, .. } => bytes,
                _ => return false,
            };
            bytes.windows(5).any(|word| word == b"ready")
        })
    });
    let started = Instant::now();
    session.kill();
    let messages = take_until(&session, 1, |all| {
        matches!(all.last(), Some(Delivery::Ended(_)))
    });
    assert!(started.elapsed() >= KILL_TIME);
    assert!(matches!(messages.last(), Some(Delivery::Ended(exit)) if exit.signal == Some(9)));
}

#[test]
fn discovery_lists_known_agent_commands_without_starting_a_terminal() {
    use vvorkflow_protocol::{ListAgents, Request, Response};
    let (_root, engine) = engine();
    let Response::Agents(programs) = engine.handle(Request::ListAgents(ListAgents {})).unwrap()
    else {
        panic!("Missing agent list")
    };
    assert_eq!(
        programs
            .iter()
            .map(|item| item.command.as_str())
            .collect::<Vec<_>>(),
        ["claude", "codex", "agy"]
    );
    for path in programs.iter().filter_map(|p| p.path.as_ref()) {
        assert!(std::path::Path::new(path).is_absolute());
        assert!(std::path::Path::new(path).is_file());
    }
    assert!(engine.list_sessions(ListSessions::default()).is_empty());
}
