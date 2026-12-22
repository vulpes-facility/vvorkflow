//! Only the engine that owns a terminal can verify its shell or monitor.
//! Mail asks it for proofs and end events, never terminal input or output.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use vvorkflow_engine::session::{Session, Sessions};
use vvorkflow_protocol::{Event, MatchProcesses, ProcessMatches, SessionEnded, SessionInfo};

trait SessionHost {
    fn matches(&self, request: &MatchProcesses) -> ProcessMatches;
}

impl SessionHost for Sessions {
    fn matches(&self, request: &MatchProcesses) -> ProcessMatches {
        let shells = self.shells_in(&request.processes);
        let monitor = request.monitor_key.as_ref().and_then(|s| s.parse().ok());
        let mut result = ProcessMatches {
            shells,
            admitted: Vec::new(),
            sessions: Vec::new(),
        };
        if request.watch_ends || monitor.is_some() {
            for info in self
                .list()
                .into_iter()
                .filter(|i| i.workspace.as_ref().is_some_and(|w| !w.is_empty()))
            {
                if let Some(key) = monitor
                    && self.get(&info.id).is_ok_and(|s| s.admits_mailbox(key))
                {
                    result.admitted.push(info.id.clone());
                }
                if request.watch_ends {
                    result.sessions.push(vvorkflow_engine::session_info(info));
                }
            }
        }
        result
    }
}

struct LocalWatch {
    session: Arc<Session>,
    client: u64,
}
impl Drop for LocalWatch {
    fn drop(&mut self) {
        self.session.detach(self.client);
    }
}

fn watch(session: Arc<Session>, client: u64, end: Arc<Notify>) -> Option<LocalWatch> {
    session
        .watch_end(client, Arc::new(move || end.notify_one()))
        .then_some(LocalWatch { session, client })
}

pub(super) async fn serve<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    shared: &Shared,
    client: u64,
    req: MatchProcesses,
) {
    if !shared
        .profile
        .as_ref()
        .is_some_and(|p| p.key == req.profile && !p.active())
    {
        return;
    }
    let local = shared.engine.sessions();
    let mut matches = local.matches(&req);
    let end = Arc::new(Notify::new());
    let mut watched = Vec::new();
    matches.sessions.retain(|info| {
        let Some(w) = local
            .get(&info.id)
            .ok()
            .and_then(|session| watch(session, client, end.clone()))
        else {
            return false;
        };
        watched.push(w);
        true
    });
    if !write(ws, Response::Data(json!(matches))).await {
        return;
    }
    while !watched.is_empty() {
        tokio::select! {
            _=ws.next()=>return,
            ()=end.notified()=>{}
        }
        while let Some(index) = watched.iter().position(|w| w.session.has_ended()) {
            let session = watched.swap_remove(index).session.id().to_owned();
            let event = Event::SessionEnded(SessionEnded {
                session,
                exit_code: None,
                signal: None,
            });
            if !write(ws, Response::Data(json!(event))).await {
                return;
            }
        }
    }
}

struct RemoteWatch(tokio::task::AbortHandle);
impl Drop for RemoteWatch {
    fn drop(&mut self) {
        self.0.abort();
    }
}

enum Life {
    Here(LocalWatch),
    Earlier {
        ended: Arc<AtomicBool>,
        _watch: Arc<RemoteWatch>,
    },
}

pub(super) struct Terminal {
    pub engine: String,
    pub info: SessionInfo,
    pub admitted: bool,
    life: Life,
}

impl Terminal {
    pub fn id(&self) -> &str {
        &self.info.id
    }
    pub fn has_ended(&self) -> bool {
        match &self.life {
            Life::Here(w) => w.session.has_ended(),
            Life::Earlier { ended, .. } => ended.load(Ordering::Acquire),
        }
    }
}

#[derive(Default)]
pub(super) struct Hosts {
    pub sessions: Vec<Terminal>,
    pub end: Arc<Notify>,
    shells: Vec<(String, String)>,
    admitted: Vec<String>,
}

impl Hosts {
    pub fn caller(&self) -> Result<Option<(&str, &str)>, &'static str> {
        match self.shells.as_slice() {
            [] => Ok(None),
            [(engine, id)] => Ok(Some((engine, id))),
            _ => Err("Multiple terminal shells share this console."),
        }
    }

    pub fn admits(&self, id: &str) -> bool {
        self.admitted.iter().any(|s| s == id)
    }

    pub async fn collect(
        shared: &Shared,
        processes: &[u32],
        monitor: Option<Uuid>,
        watch_client: Option<u64>,
    ) -> Self {
        let mut hosts = Self::default();
        let request = MatchProcesses {
            profile: shared
                .profile
                .as_ref()
                .map(|p| p.key.clone())
                .unwrap_or_default(),
            processes: processes.to_vec(),
            monitor_key: monitor.map(|k| k.to_string()),
            watch_ends: watch_client.is_some(),
        };
        let local = shared.engine.sessions();
        let here = local.matches(&request);
        let engine = shared.endpoint.name();
        hosts
            .shells
            .extend(here.shells.into_iter().map(|s| (engine.to_owned(), s)));
        if let Some(client) = watch_client {
            for info in here.sessions {
                if let Some(w) = local
                    .get(&info.id)
                    .ok()
                    .and_then(|s| watch(s, client, hosts.end.clone()))
                {
                    hosts.sessions.push(Terminal {
                        engine: engine.to_owned(),
                        admitted: here.admitted.contains(&info.id),
                        info,
                        life: Life::Here(w),
                    });
                }
            }
        }
        hosts.admitted = here.admitted;
        if shared.profile.as_ref().is_none_or(|p| !p.active())
            || (watch_client.is_none() && monitor.is_none() && processes.is_empty())
        {
            return hosts;
        }
        let mut earlier = shared
            .endpoint
            .others()
            .unwrap_or_default()
            .into_iter()
            .filter(|ep| ep.earlier_than(&shared.endpoint))
            .map(|ep| {
                let query = Request::MatchProcesses(request.clone());
                async move {
                    let mut ws = cli::request(&ep, query).await.ok()?;
                    let Response::Data(value) = cli::read(&mut ws).await.ok()? else {
                        return None;
                    };
                    let reply: ProcessMatches = serde_json::from_value(value).ok()?;
                    Some((ep.name().to_owned(), ws, reply))
                }
            })
            .collect::<futures_util::stream::FuturesUnordered<_>>();
        let deadline = Instant::now() + Duration::from_secs(1);
        while let Ok(Some(result)) = timeout_at(deadline, earlier.next()).await {
            let Some((engine, mut ws, matches)) = result else {
                continue;
            };
            hosts
                .shells
                .extend(matches.shells.into_iter().map(|id| (engine.clone(), id)));
            hosts.admitted.extend(matches.admitted.iter().cloned());
            if matches.sessions.is_empty() {
                continue;
            }
            let flags: HashMap<String, Arc<AtomicBool>> = matches
                .sessions
                .iter()
                .map(|s| (s.id.clone(), Arc::default()))
                .collect();
            let signals = flags.clone();
            let end = hosts.end.clone();
            let task = tokio::spawn(async move {
                while let Ok(Response::Data(value)) = cli::read(&mut ws).await {
                    let Ok(Event::SessionEnded(event)) = serde_json::from_value(value) else {
                        break;
                    };
                    if let Some(flag) = signals.get(&event.session) {
                        flag.store(true, Ordering::Release);
                        end.notify_one();
                    }
                }
                for flag in signals.values() {
                    flag.store(true, Ordering::Release);
                }
                end.notify_one();
            });
            let watcher = Arc::new(RemoteWatch(task.abort_handle()));
            for info in matches.sessions {
                hosts.sessions.push(Terminal {
                    engine: engine.clone(),
                    admitted: matches.admitted.contains(&info.id),
                    life: Life::Earlier {
                        ended: flags[&info.id].clone(),
                        _watch: watcher.clone(),
                    },
                    info,
                });
            }
        }
        hosts
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Endpoint, Limits, access, serve_configured};
    use vvorkflow_engine::Engine;

    // This binary is also the shell of the disposable PTY. On both systems
    // the process and the key come from that terminal, not the test runner.
    #[test]
    fn terminal_fixture() {
        if std::env::var("VVORKFLOW_SESSION").is_err()
            || !std::path::Path::new("fixture.marker").is_file()
        {
            return;
        }
        let key = std::env::var("VVORKFLOW_MAILBOX_KEY").unwrap();
        std::fs::write("ready.tmp", format!("{} {key}", std::process::id())).unwrap();
        std::fs::rename("ready.tmp", "ready").unwrap();
        std::thread::sleep(Duration::from_secs(30));
    }

    async fn start(
        endpoint: &Endpoint,
        engine: &Arc<Engine>,
        settings: &std::path::Path,
    ) -> tokio::task::JoinHandle<()> {
        let (ep, engine, file) = (endpoint.clone(), engine.clone(), settings.to_owned());
        let task = tokio::spawn(async move {
            serve_configured(&ep, engine, Limits::default(), None, None, Some(file))
                .await
                .unwrap()
        });
        timeout(Duration::from_secs(6), async {
            while access::settings(endpoint, access::Action::Read)
                .await
                .is_err()
            {
                assert!(!task.is_finished());
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
        })
        .await
        .unwrap();
        task
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 3)]
    async fn an_earlier_shell_proves_its_monitor_and_only_its_own_exit_ends_the_run() {
        #[cfg(unix)]
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        #[cfg(windows)]
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let settings = root.join("config/settings.json");
        std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
        let old = Endpoint::in_folder(root.join("run")).of_version("0.10.0");
        let new = old.of_version("0.11.0");
        let first = Arc::new(Engine::new(&root).unwrap());
        let second = Arc::new(Engine::new(&root).unwrap());
        let earlier = start(&old, &first, &settings).await;
        let profile = vvorkflow_protocol::TerminalProfile {
            name: "test".into(),
            program: std::env::current_exe().unwrap().to_string_lossy().into(),
            arguments: vec![
                "--exact".into(),
                "mailbox::session_host::tests::terminal_fixture".into(),
            ],
            default: false,
        };
        std::fs::write(root.join("fixture.marker"), "").unwrap();
        let session = first
            .sessions()
            .create(&root, 80, 24, &profile, Some("alpha".into()))
            .unwrap();
        let ready = timeout(Duration::from_secs(8), async {
            loop {
                if let Ok(s) = std::fs::read_to_string(root.join("ready")) {
                    break s;
                }
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
        })
        .await
        .unwrap();
        let (pid, key) = ready.split_once(' ').unwrap();
        let key: Uuid = key.parse().unwrap();
        let primary = start(&new, &second, &settings).await;
        let local = second
            .create_session(vvorkflow_protocol::CreateSession {
                columns: 80,
                rows: 24,
                profile: None,
                worktree: None,
                workspace: Some("alpha".into()),
            })
            .unwrap();
        let run = |processes| Request::Register {
            scope: registration::Scope {
                cwd: root.clone(),
                workspace: None,
                terminal: None,
                processes,
                cleared: false,
                resumed: false,
            },
            monitor: Some(key),
            agent: Agent::Claude,
            native: Uuid::new_v4(),
        };
        let mut owner = cli::request(&new, run(vec![pid.parse().unwrap()]))
            .await
            .unwrap();
        assert!(matches!(cli::read(&mut owner).await, Ok(Response::Data(_))));
        for proof in [key, Uuid::new_v4()] {
            let mut usage = cli::request(
                &new,
                Request::ClaudeUsage {
                    session: session.id.clone(),
                    key: proof,
                    report: Default::default(),
                },
            )
            .await
            .unwrap();
            assert_eq!(cli::read(&mut usage).await.is_ok(), proof == key);
        }
        let mut detached = cli::request(&new, run(vec![])).await.unwrap();
        assert!(matches!(
            cli::read(&mut detached).await,
            Ok(Response::Data(_))
        ));
        first.sessions().get(&session.id).unwrap().kill();
        assert!(
            timeout(Duration::from_secs(5), cli::read(&mut owner))
                .await
                .unwrap()
                .is_err()
        );
        timeout(Duration::from_secs(5), earlier)
            .await
            .unwrap()
            .unwrap();
        assert!(
            timeout(Duration::from_millis(100), cli::read(&mut detached))
                .await
                .is_err()
        );
        second.sessions().get(&local.id).unwrap().kill();
        assert!(
            timeout(Duration::from_secs(5), cli::read(&mut detached))
                .await
                .unwrap()
                .is_err()
        );
        primary.abort();
    }
}
