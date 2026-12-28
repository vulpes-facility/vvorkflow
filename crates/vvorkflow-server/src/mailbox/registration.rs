//! The local CLI addresses a run by harness and conversation. The public mail
//! address never grants access. A shared app server can inherit another
//! terminal's environment, so use the hook's working directory for routing.
use super::session_host::{Hosts, Terminal};
use super::*;
use crate::Endpoint;
use std::path::PathBuf;
use std::sync::{OnceLock, mpsc};
use vvorkflow_engine::RealPath;

#[derive(Serialize, Deserialize)]
pub(super) struct Scope {
    pub cwd: PathBuf,
    pub workspace: Option<String>,
    pub terminal: Option<String>,
    pub processes: Vec<u32>,
    /// The harness started this conversation with `/clear`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cleared: bool,
    /// The harness resumed this conversation in a running session or a new
    /// one.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub resumed: bool,
}

fn prefix(endpoint: &Endpoint, profile: Option<&str>) -> String {
    profile.map_or_else(
        || format!("{}-mail-", endpoint.name()),
        |key| format!("mail-{key}-"),
    )
}

pub(super) fn path(
    endpoint: &Endpoint,
    profile: Option<&str>,
    agent: Agent,
    native: Uuid,
) -> std::io::Result<PathBuf> {
    let dir = endpoint.check()?;
    let digest = Sha256::digest(native.as_bytes());
    Ok(dir.join(format!("{}{agent:?}-{digest:x}", prefix(endpoint, profile))))
}

/// The file of a start whose registration a busy engine did not answer,
/// which the next prompt hook gives again. It holds only the routing data of
/// the start, and a cold start removes it with the credentials.
pub(super) fn pending_path(
    endpoint: &Endpoint,
    profile: Option<&str>,
    agent: Agent,
    native: Uuid,
) -> std::io::Result<PathBuf> {
    let dir = endpoint.check()?;
    let digest = Sha256::digest(native.as_bytes());
    Ok(dir.join(format!(
        "{}pending-{agent:?}-{digest:x}",
        prefix(endpoint, profile)
    )))
}

// This file lives in the same private, owner-checked directory as the local
// socket. It is not part of the worktree, the plugin or the agent's context.
pub(super) fn key(agent: Agent, native: Uuid) -> Result<Uuid, String> {
    let target = discovery::target()?;
    let file = path(&target.endpoint, target.profile.as_deref(), agent, native)
        .map_err(|e| e.to_string())?;
    let bytes = std::fs::read(file)
        .map_err(|_| "No registration for this conversation. Use vv agent register.")?;
    Uuid::from_slice(&bytes).map_err(|_| "Invalid local mail credential.".into())
}

/// Stores the local mail credential of a conversation and returns its path.
pub(super) fn store(
    endpoint: &Endpoint,
    profile: Option<&str>,
    agent: Agent,
    native: Uuid,
    key: Uuid,
) -> std::io::Result<PathBuf> {
    let file = path(endpoint, profile, agent, native)?;
    crate::atomic_file::write(&file, key.as_bytes())?;
    Ok(file)
}

/// The answer of a write of the credential files.
pub(super) type Written = oneshot::Receiver<std::io::Result<()>>;

type Job = Box<dyn FnOnce() + Send>;

/// Runs `job` on the thread of the credential files, or here if that thread
/// could not start.
fn run(jobs: Option<&mpsc::Sender<Job>>, job: Job) {
    let Some(jobs) = jobs else {
        return job();
    };
    if let Err(mpsc::SendError(job)) = jobs.send(job) {
        job();
    }
}

/// The thread of the files of the local mail credentials. It writes and
/// removes them in the order of the requests. The lock of the mailbox only
/// queues a request, so no mail command waits for the disk, and the removal
/// for an ended run never deletes the file of a later run of the same
/// conversation.
#[derive(Default)]
pub(super) struct Credentials {
    thread: OnceLock<Option<Thread>>,
    pub(super) profile: Option<Arc<crate::access::Profile>>,
}

struct Thread {
    jobs: mpsc::Sender<Job>,
    handle: std::thread::JoinHandle<()>,
}

impl Credentials {
    fn jobs(&self) -> Option<&mpsc::Sender<Job>> {
        let thread = self.thread.get_or_init(|| {
            let (jobs, queue) = mpsc::channel::<Job>();
            std::thread::Builder::new()
                .name("mail credentials".into())
                .spawn(move || queue.into_iter().for_each(|job| job()))
                .map_err(|e| eprintln!("Mail credentials: {e}"))
                .ok()
                .map(|handle| Thread { jobs, handle })
        });
        thread.as_ref().map(|thread| &thread.jobs)
    }

    /// Queues the write of the credential of a conversation. The answer
    /// comes when the file is written.
    pub(super) fn issue(
        &self,
        endpoint: &Endpoint,
        agent: Agent,
        native: Uuid,
        key: Uuid,
    ) -> (Credential, Written) {
        let (answer, answered) = oneshot::channel();
        let target = endpoint.clone();
        let owner = self.profile.clone();
        let jobs = self.jobs();
        run(
            jobs,
            Box::new(move || {
                let result = owner
                    .as_ref()
                    .map(|p| p.writing())
                    .transpose()
                    .and_then(|_writer| {
                        store(
                            &target,
                            owner.as_ref().map(|p| p.key.as_str()),
                            agent,
                            native,
                            key,
                        )
                        .map(drop)
                    });
                let _ = answer.send(result);
            }),
        );
        (self.adopt(endpoint, agent, native), answered)
    }

    /// The old owner drained the queue and disarmed deletion. The atomic
    /// file stays in place, so a reader never sees a missing credential.
    pub(super) fn adopt(&self, endpoint: &Endpoint, agent: Agent, native: Uuid) -> Credential {
        Credential {
            profile: self.profile.clone(),
            endpoint: endpoint.clone(),
            agent,
            native,
            jobs: self.jobs().cloned(),
        }
    }

    /// Gives `value` back when the earlier writes and removals are done.
    pub(super) fn after<T: Send + 'static>(&self, value: T) -> oneshot::Receiver<T> {
        let (answer, answered) = oneshot::channel();
        run(
            self.jobs(),
            Box::new(move || {
                let _ = answer.send(value);
            }),
        );
        answered
    }

    /// Holds the writes and removals that come later, as a disk that does
    /// not answer does. They go on when the sender drops.
    #[cfg(test)]
    pub(super) fn hold(&self) -> mpsc::Sender<()> {
        let (release, held) = mpsc::channel::<()>();
        run(
            self.jobs(),
            Box::new(move || {
                let _ = held.recv();
            }),
        );
        release
    }
}

impl Drop for Credentials {
    // The removals reach the disk before the engine stops.
    fn drop(&mut self) {
        if let Some(Some(Thread { jobs, handle })) = self.thread.take() {
            drop(jobs);
            let _ = handle.join();
        }
    }
}

/// The credential file of a run, which goes away with the run.
pub(super) struct Credential {
    profile: Option<Arc<crate::access::Profile>>,
    endpoint: Endpoint,
    agent: Agent,
    native: Uuid,
    jobs: Option<mpsc::Sender<Job>>,
}

impl Drop for Credential {
    fn drop(&mut self) {
        let (endpoint, agent, native) = (self.endpoint.clone(), self.agent, self.native);
        // A file that stays gets one line in the log, with its name and not
        // its key. The next start of the engine removes it
        // (`clear_stale_credentials`).
        let owner = self.profile.clone();
        let remove = Box::new(move || {
            let Ok(_writer) = owner.as_ref().map(|p| p.writing()).transpose() else {
                return;
            };
            let file = match path(
                &endpoint,
                owner.as_ref().map(|p| p.key.as_str()),
                agent,
                native,
            ) {
                Ok(file) => file,
                Err(e) => return eprintln!("Mail credentials: cannot check their folder: {e}"),
            };
            if let Err(e) = std::fs::remove_file(&file)
                && e.kind() != std::io::ErrorKind::NotFound
            {
                let name = file.file_name().unwrap_or_default().to_string_lossy();
                eprintln!("Mail credentials: cannot remove {name}: {e}");
            }
        });
        run(self.jobs.as_ref(), remove);
    }
}

// Only on a cold start, under the profile lock or the standalone endpoint lock.
pub(crate) fn clear_stale_credentials(
    endpoint: &Endpoint,
    profile: Option<&str>,
) -> std::io::Result<()> {
    let prefix = prefix(endpoint, profile);
    for entry in std::fs::read_dir(endpoint.check()?)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some((agent, digest)) = name
            .to_str()
            .and_then(|name| name.strip_prefix(&prefix))
            .map(|name| name.strip_prefix("pending-").unwrap_or(name))
            .and_then(|name| name.split_once('-'))
        else {
            continue;
        };
        if matches!(agent, "Claude" | "Codex" | "Agy")
            && digest.len() == 64
            && digest.bytes().all(|b| b.is_ascii_hexdigit())
            && entry.file_type()?.is_file()
        {
            std::fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

pub(super) struct Workspace {
    key: String,
    sessions: Vec<Terminal>,
    end: Arc<Notify>,
    exact: bool,
    captured: bool,
    cleared: bool,
    resumed: bool,
}

impl Workspace {
    pub(super) fn includes(&self, (engine, terminal): (&str, &str)) -> bool {
        self.sessions
            .iter()
            .any(|s| s.engine == engine && s.id() == terminal && !s.has_ended())
    }

    pub(super) fn terminal(&self) -> Option<&str> {
        match self.sessions.as_slice() {
            [only] => Some(only.id()),
            _ => None,
        }
    }

    pub(super) fn terminals(&self) -> Vec<(&str, &str)> {
        self.sessions
            .iter()
            .map(|s| (s.engine.as_str(), s.id()))
            .collect()
    }

    /// The terminal that the caller's own processes identified. A selected
    /// terminal or a folder match is not proof.
    pub(super) fn verified(&self) -> Option<(&str, &str)> {
        match self.sessions.as_slice() {
            [only] if self.captured => Some((&only.engine, only.id())),
            _ => None,
        }
    }

    /// The session of the [`Workspace::verified`] terminal.
    pub(super) fn verified_session(&self) -> Option<&vvorkflow_protocol::SessionInfo> {
        match self.sessions.as_slice() {
            [only] if self.captured => Some(&only.info),
            _ => None,
        }
    }

    pub(super) fn cleared(&self) -> bool {
        self.cleared
    }

    /// The registration continues a Claude Code session in another
    /// conversation: the SessionStart of a `/clear` or a resume.
    pub(super) fn continues(&self) -> bool {
        self.cleared || self.resumed
    }

    // A detached hook can register before an invocation from the real terminal.
    // Narrow the original watch without replacing its owner, ID or inbox.
    pub(super) fn narrow(&mut self, other: &Self) -> Result<(), &'static str> {
        if !other.exact {
            return Ok(());
        }
        let Some(target) = other.terminal() else {
            return Ok(());
        };
        let same = |s: &Terminal| s.id() == target && s.engine == other.sessions[0].engine;
        if !self.sessions.iter().any(same) {
            return Err("This conversation belongs to another terminal.");
        }
        self.sessions.retain(same);
        Ok(())
    }
}

pub(super) const MISSING: &str = "Open a vvorkflow workspace terminal in this folder first.";
/// A caller in a terminal that the bound conversation does not use.
pub(super) const OTHER_TERMINAL: &str =
    "The inferred conversation belongs to another terminal. Check vv help agent.";

/// The depth of the folder of a shell when the working directory is in it.
/// Both paths are real paths, so a Windows verbatim path and a link on Unix
/// compare as the folder that they name.
pub(super) fn folder_depth(cwd: &RealPath, folder: &RealPath) -> Option<usize> {
    cwd.starts_with(folder).then(|| folder.depth())
}

/// The folders of the shells resolve here, on a blocking thread: the folder
/// of a shell of an earlier engine is text of another release.
fn resolve(hosts: Hosts, scope: Scope, cwd: &RealPath) -> Result<Workspace, String> {
    let caller = hosts.caller()?;
    let origin = caller.map(|(_, id)| id);
    if let (Some(found), Some(target)) = (origin, scope.terminal.as_deref())
        && found != target
    {
        return Err("The selected terminal differs from the calling terminal.".into());
    }
    let target = origin.or(scope.terminal.as_deref());
    let mut matching = HashMap::<String, Vec<(String, String)>>::new();
    let mut depth = 0;
    for session in &hosts.sessions {
        let info = &session.info;
        if caller.is_some_and(|(engine, _)| engine != session.engine)
            || target.is_some_and(|id| info.id != id)
        {
            continue;
        }
        let Some(key) = info.workspace.as_ref().filter(|s| !s.trim().is_empty()) else {
            continue;
        };
        if scope.workspace.as_ref().is_some_and(|value| value != key) {
            continue;
        }
        let Some(count) = RealPath::resolve(&info.folder)
            .ok()
            .and_then(|folder| folder_depth(cwd, &folder))
        else {
            continue;
        };
        if count > depth {
            matching.clear();
            depth = count;
        }
        if count == depth {
            matching
                .entry(key.clone())
                .or_default()
                .push((session.engine.clone(), info.id.clone()));
        }
    }
    if matching.len() > 1 {
        let mut keys = matching.into_keys().collect::<Vec<_>>();
        keys.sort_unstable();
        return Err(format!(
            "Multiple workspaces match this directory. Use vv agent register --workspace <key>. Matching keys {keys:?}"
        ));
    }
    let (key, ids) = matching.into_iter().next().ok_or(MISSING)?;
    let mut workspace = Workspace {
        key,
        sessions: vec![],
        end: hosts.end.clone(),
        exact: target.is_some(),
        captured: caller.is_some(),
        cleared: scope.cleared,
        resumed: scope.resumed,
    };
    for session in hosts.sessions {
        if ids
            .iter()
            .any(|(engine, id)| engine == &session.engine && id == session.id())
            && !session.has_ended()
        {
            workspace.sessions.push(session);
        }
    }
    if workspace.sessions.is_empty() {
        return Err(MISSING.into());
    }
    Ok(workspace)
}

pub(super) async fn join<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    shared: &Shared,
    client: u64,
    agent: Agent,
    native: Uuid,
    mut scope: Scope,
    monitor: Option<Uuid>,
) -> Result<(), String> {
    // A previous explicit choice survives SessionStart on resume or compaction.
    // Still require a live terminal in that workspace at the requested path.
    if scope.workspace.is_none() {
        scope.workspace = shared
            .mail
            .members()
            .values()
            .find(|m| m.agent == agent && m.binding.1 == native)
            .map(|m| m.workspace.clone());
    }
    if !scope.cwd.is_absolute() {
        return Err(MISSING.into());
    }
    let given = scope.cwd.clone();
    let cwd = tokio::task::spawn_blocking(move || RealPath::resolve(given))
        .await
        .map_err(|_| MISSING)?
        .map_err(|_| MISSING)?;
    // An earlier engine gets the same text of the folder.
    scope.cwd = cwd.as_path().to_path_buf();
    let hosts = Hosts::collect(shared, &scope.processes, monitor, Some((client, &scope))).await;
    let endpoint = shared.endpoint.clone();
    let (workspace, address) = tokio::task::spawn_blocking(move || {
        let workspace = resolve(hosts, scope, &cwd)?;
        let address = identity::address(&endpoint, agent, native)
            .map_err(|err| format!("Cannot load mail identity: {err}"))?;
        Ok::<_, String>((workspace, address))
    })
    .await
    .map_err(|_| "Could not resolve the workspace.")??;
    let monitor =
        monitor.filter(|_| agent == Agent::Claude && workspace.sessions.iter().any(|s| s.admitted));
    // The history files are read on their thread, never under the lock of
    // the mailbox.
    let saved = shared
        .mail
        .history
        .saved(address, agent, workspace.key.clone());
    let saved = saved.await.ok().flatten();
    let end = workspace.end.clone();
    let key = Uuid::new_v4();
    let (id, rx, written) = shared.mail.register(
        workspace.key.clone(),
        agent,
        (key, native),
        Some((&shared.endpoint, workspace, address)),
        monitor,
        saved,
    )?;
    // The answer goes after the credential file of the conversation.
    let kept = match written {
        Some(written) => matches!(written.await, Ok(Ok(()))),
        None => true,
    };
    let Some(rx) = rx else {
        write(ws, Response::Data(json!({"id":address,"existing":true}))).await;
        return Ok(());
    };
    if !kept {
        shared.mail.unregister(&mut shared.mail.members(), id);
        return Err("Cannot keep the local mail credential.".into());
    }
    let mut seen = None;
    if write(ws, Response::Data(json!({"id":address}))).await {
        let closed = async {
            loop {
                end.notified().await;
                let members = shared.mail.members();
                let Some(origin) = members.get(&id).and_then(|m| m.origin.as_ref()) else {
                    break;
                };
                if origin.sessions.iter().all(|s| s.has_ended()) {
                    break;
                }
            }
        };
        tokio::select! {
            ()=closed => {},
            batch = stream_events(ws, rx, true, None) => seen = batch,
        }
    }
    if shared.mail.frozen() {
        redirect(ws, shared, seen).await;
    }
    shared.mail.unregister(&mut shared.mail.members(), id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    type Registration = (Uuid, Uuid, (Agent, Uuid, Uuid), watch::Receiver<Signal>);

    /// A new registration of a Claude Code conversation in `alpha`, and the
    /// answer of its credential file.
    fn start(mail: &Mail, ep: &Endpoint, native: Uuid) -> (Registration, Written) {
        let workspace = Workspace {
            key: "alpha".into(),
            sessions: vec![],
            end: Arc::new(Notify::new()),
            exact: true,
            captured: false,
            cleared: false,
            resumed: false,
        };
        let address = identity::address(ep, Agent::Claude, native).unwrap();
        let key = Uuid::new_v4();
        let saved = mail.history.saved(address, Agent::Claude, "alpha".into());
        let saved = saved.blocking_recv().ok().flatten();
        let (run, rx, written) = mail
            .register(
                "alpha".into(),
                Agent::Claude,
                (key, native),
                Some((ep, workspace, address)),
                None,
                saved,
            )
            .unwrap();
        let access = (Agent::Claude, key, native);
        ((address, run, access, rx.unwrap()), written.unwrap())
    }

    fn register(mail: &Mail, ep: &Endpoint, native: Uuid) -> Registration {
        let (registration, written) = start(mail, ep, native);
        written.blocking_recv().unwrap().unwrap();
        registration
    }

    fn endpoint() -> (tempfile::TempDir, Endpoint) {
        let root = tempfile::tempdir().unwrap();
        let endpoint = Endpoint::in_folder(root.path().join("private"));
        endpoint.prepare().unwrap();
        (root, endpoint)
    }

    #[tokio::test]
    async fn a_delayed_drop_cannot_remove_the_next_owners_credential() {
        let (root, endpoint) = endpoint();
        let settings = root.path().join("settings.json");
        let projects = RealPath::resolve(root.path()).unwrap();
        let manager = crate::access::Manager::<Mail>::start(
            Some(&endpoint),
            &projects,
            Some(&settings),
            &mut None,
        )
        .await
        .unwrap();
        assert!(manager.cold);
        let profile = manager.profile.clone().unwrap();
        let mut credentials = Credentials::default();
        credentials.profile = Some(profile.clone());
        let native = Uuid::new_v4();
        let (first, written) = credentials.issue(&endpoint, Agent::Claude, native, Uuid::new_v4());
        written.await.unwrap().unwrap();
        let disk = credentials.hold();
        drop(first);
        drop(manager);
        let new = endpoint.of_version("999.0.0");
        let next = crate::access::Manager::<Mail>::start(
            Some(&new),
            &projects,
            Some(&settings),
            &mut None,
        )
        .await
        .unwrap();
        assert_eq!(next.profile.as_ref().unwrap().key, profile.key);
        let key = Uuid::new_v4();
        let file = store(&new, Some(&profile.key), Agent::Claude, native, key).unwrap();
        drop(disk);
        credentials.after(()).await.unwrap();
        clear_stale_credentials(&endpoint, None).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), key.as_bytes());
        clear_stale_credentials(&new, Some(&profile.key)).unwrap();
        assert!(!file.exists());
    }

    // The lock of the mailbox guards memory only. A registration MUST answer
    // while the disk of the credential files does not, and the answer of its
    // file MUST come when the disk goes on.
    #[test]
    fn a_registration_answers_while_the_credential_disk_does_not() {
        let (_root, endpoint) = endpoint();
        let mail = Mail::default();
        let native = Uuid::new_v4();
        let file = path(&endpoint, None, Agent::Claude, native).unwrap();
        let disk = mail.credentials.hold();
        let ((_, _, (_, key, _), _), written) = start(&mail, &endpoint, native);
        assert!(
            !file.exists(),
            "the registration waited for its credential file"
        );
        assert!(mail.runs.try_lock().is_ok());
        drop(disk);
        written.blocking_recv().unwrap().unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), key.as_bytes());
    }

    // An explicit unregister MUST answer after its credential file is gone,
    // also while the disk of the credential files does not answer. The run
    // ends at once, and the lock of the mailbox stays free.
    #[test]
    fn an_unregister_answers_after_its_credential_file_is_gone() {
        let (_root, endpoint) = endpoint();
        let mail = Mail::default();
        let native = Uuid::new_v4();
        let file = path(&endpoint, None, Agent::Claude, native).unwrap();
        let (_, _, (agent, key, _), _) = register(&mail, &endpoint, native);
        assert!(file.exists());
        let disk = mail.credentials.hold();
        let answer = mail.plugin(agent, key, native, None, None).unwrap();
        assert!(mail.runs.try_lock().unwrap().is_empty());
        let Answer::Later(mut answer) = answer else {
            panic!("the unregister answered before its credential file was gone");
        };
        assert!(
            answer.try_recv().is_err(),
            "the answer came before the disk"
        );
        drop(disk);
        assert_eq!(answer.blocking_recv().unwrap(), Ok(Value::Null));
        assert!(
            !file.exists(),
            "the unregister answered before its credential file was gone"
        );
    }

    // An unregister of a run that already ended, as when the end of its
    // owner races an explicit unregister, MUST also answer after the earlier
    // work on the credential files.
    #[test]
    fn a_repeated_unregister_answers_after_the_earlier_removal() {
        let (_root, endpoint) = endpoint();
        let mail = Mail::default();
        let native = Uuid::new_v4();
        let file = path(&endpoint, None, Agent::Claude, native).unwrap();
        let (_, _, (agent, key, _), _) = register(&mail, &endpoint, native);
        let disk = mail.credentials.hold();
        let first = mail.plugin(agent, key, native, None, None).unwrap();
        let second = mail.plugin(agent, key, native, None, None).unwrap();
        let (Answer::Later(first), Answer::Later(second)) = (first, second) else {
            panic!("an unregister answered before its credential file was gone");
        };
        drop(disk);
        for answer in [first, second] {
            assert_eq!(answer.blocking_recv().unwrap(), Ok(Value::Null));
            assert!(!file.exists());
        }
    }

    // The credential files of a conversation change in the order of its runs,
    // so the removal for an ended run never deletes the file of the next run.
    #[test]
    fn the_credential_file_of_a_conversation_follows_the_order_of_its_runs() {
        let (_root, endpoint) = endpoint();
        let mail = Mail::default();
        let native = Uuid::new_v4();
        let file = path(&endpoint, None, Agent::Claude, native).unwrap();
        let disk = mail.credentials.hold();
        let ((_, first, _, _), _) = start(&mail, &endpoint, native);
        mail.unregister(&mut mail.members(), first);
        let ((_, second, (_, key, _), _), written) = start(&mail, &endpoint, native);
        drop(disk);
        written.blocking_recv().unwrap().unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), key.as_bytes());
        mail.unregister(&mut mail.members(), second);
        drop(mail);
        assert!(
            !file.exists(),
            "the file of the last run stays after the run"
        );
    }

    fn send(mail: &Mail, to: Uuid, key: &str) -> Result<Answer, &'static str> {
        let (_, sender, _) = mail.join("other".into(), Agent::Agy);
        mail.call(
            sender,
            Command::Send {
                target: Target::Agent(to.to_string()),
                key: key.into(),
                body: "private body".into(),
            },
        )
    }

    fn inbox(mail: &Mail, access: (Agent, Uuid, Uuid)) -> Vec<Value> {
        let Answer::Once(Value::Array(items)) = mail.call(access, Command::Inbox).unwrap() else {
            panic!()
        };
        items
    }

    #[test]
    fn the_history_keeps_unacknowledged_mail_and_rooms_across_a_restart_or_handover() {
        for case in ["restart", "handover", "a day later"] {
            let root = tempfile::tempdir().unwrap();
            let endpoint = Endpoint::in_folder(root.path().join("private"));
            endpoint.prepare().unwrap();
            let start = 1_800_000_000_000;
            let now = Arc::new(std::sync::atomic::AtomicU64::new(start));
            let clock: history::Clock = {
                let now = Arc::clone(&now);
                Arc::new(move || now.load(std::sync::atomic::Ordering::SeqCst))
            };
            let engine = || Mail::at(root.path().join("history"), clock.clone());
            let native = Uuid::new_v4();
            let mut mail = engine();
            let (address, _, access, _) = register(&mail, &endpoint, native);
            mail.call(
                access,
                Command::Join {
                    room: "test-team".into(),
                    description: None,
                },
            )
            .unwrap();
            send(&mail, address, "test").unwrap();
            let next = if case == "handover" {
                endpoint.of_version("9.0.0")
            } else {
                endpoint.clone()
            };
            if case == "a day later" {
                now.store(
                    start + history::DAY_MS + 1,
                    std::sync::atomic::Ordering::SeqCst,
                );
            }
            // The previous engine ends with its run and its marker.
            mail = engine();
            let (same, _, access, rx) = register(&mail, &next, native);
            assert_eq!(same, address);
            let items = inbox(&mail, access);
            let Answer::Once(rooms) = mail.call(access, Command::Rooms(None)).unwrap() else {
                panic!()
            };
            println!(
                "{case}: notice={} first={} rooms={}",
                rx.borrow().batch.is_some(),
                items[0]["event"]
                    .as_str()
                    .or(items[0]["body"].as_str())
                    .unwrap(),
                rooms["joined"]
            );
            assert!(rx.borrow().batch.is_some());
            if case == "a day later" {
                assert_eq!(items[0]["event"], "mail.unavailable");
                assert_eq!(items.len(), 1);
                assert_eq!(rooms["joined"], json!([]));
                continue;
            }
            assert_eq!(items.len(), 1);
            assert_eq!(items[0]["body"], "private body");
            assert_eq!(rooms["joined"], json!(["test-team"]));
            mail.call(
                access,
                Command::Ack(items[0]["id"].as_str().unwrap().into()),
            )
            .unwrap();
            mail = engine();
            let (_, _, access, _) = register(&mail, &next, native);
            assert!(inbox(&mail, access).is_empty());
            let Answer::Once(rooms) = mail.call(access, Command::Rooms(None)).unwrap() else {
                panic!()
            };
            assert_eq!(rooms["joined"], json!(["test-team"]));
        }
    }

    // A change that the full queue of the history cannot take, as when its
    // disk does not answer, never holds the send. It leaves a gap that the
    // audit shows, and a recipient that lost an unacknowledged letter that
    // way hears of it at its next registration.
    #[test]
    fn a_change_that_the_history_cannot_queue_leaves_a_visible_gap() {
        let root = tempfile::tempdir().unwrap();
        let endpoint = Endpoint::in_folder(root.path().join("private"));
        endpoint.prepare().unwrap();
        let clock: history::Clock = Arc::new(|| 1_800_000_000_000);
        let engine = || Mail::at(root.path().join("history"), clock.clone());
        let native = Uuid::new_v4();
        let mut mail = engine();
        let (address, _, _, _) = register(&mail, &endpoint, native);
        let jam = mail.history.jam();
        send(&mail, address, "test").unwrap();
        drop(jam);
        let runtime = tokio::runtime::Builder::new_current_thread().build();
        let everything = Default::default();
        let index = runtime.unwrap().block_on(mail.read_history(&everything));
        let index = index.unwrap();
        let ledger = index.agents.iter().find(|l| l.id == address.to_string());
        let ledger = ledger.expect("the ledger of the recipient keeps its gap");
        assert_eq!((ledger.unsaved, ledger.lost), (1, true));
        assert!(index.agents.iter().all(|ledger| ledger.unsaved > 0));

        mail = engine();
        let (_, _, access, rx) = register(&mail, &endpoint, native);
        assert!(rx.borrow().batch.is_some());
        let items = inbox(&mail, access);
        assert_eq!(items[0]["event"], "mail.unavailable");
        assert_eq!(items.len(), 1);
    }
    // The rooms come back without pending mail too, and with the latest
    // description.
    #[test]
    fn rooms_and_their_descriptions_come_back_after_a_restart() {
        let root = tempfile::tempdir().unwrap();
        let endpoint = Endpoint::in_folder(root.path().join("private"));
        endpoint.prepare().unwrap();
        let engine = || {
            let clock: history::Clock = Arc::new(|| 1_800_000_000_000);
            Mail::at(root.path().join("history"), clock)
        };
        for described in [false, true] {
            let native = Uuid::new_v4();
            let mail = engine();
            let (address, _, access, _) = register(&mail, &endpoint, native);
            let join = Command::Join {
                room: "test-team".into(),
                description: None,
            };
            mail.call(access, join).unwrap();
            if described {
                let describe = Command::Describe {
                    room: "test-team".into(),
                    description: "latest".into(),
                };
                mail.call(access, describe).unwrap();
                send(&mail, address, "test").unwrap();
            }
            drop(mail);
            let mail = engine();
            let (_, _, access, _) = register(&mail, &endpoint, native);
            let rooms = |room: Option<&str>| {
                let list = Command::Rooms(room.map(str::to_owned));
                let Answer::Once(rooms) = mail.call(access, list).unwrap() else {
                    panic!()
                };
                rooms
            };
            assert_eq!(rooms(None)["joined"], json!(["test-team"]));
            let description = if described { "latest" } else { "" };
            assert_eq!(rooms(Some("test-team"))["description"], description);
        }
    }

    #[test]
    fn mail_is_accepted_while_another_engine_holds_the_marker() {
        let root = tempfile::tempdir().unwrap();
        let endpoint = Endpoint::in_folder(root.path().join("private"));
        endpoint.prepare().unwrap();
        let native = Uuid::new_v4();
        // The earlier engine keeps its run, its letter and its locked marker.
        let earlier = Mail::default();
        let (address, _, _, _) = register(&earlier, &endpoint, native);
        assert!(send(&earlier, address, "first").is_ok());
        let later = Mail::default();
        let (_, _, access, _) = register(&later, &endpoint.of_version("9.0.0"), native);
        let refused = send(&later, address, "second").err();
        let Answer::Once(inbox) = later.call(access, Command::Inbox).unwrap() else {
            panic!()
        };
        println!(
            "refused={refused:?} inbox={:?}",
            inbox
                .as_array()
                .unwrap()
                .iter()
                .map(|item| item["event"].as_str().or(item["body"].as_str()))
                .collect::<Vec<_>>()
        );
        assert_eq!(refused, None);
        assert_eq!(inbox[0]["event"], "mail.unavailable");
        assert_eq!(inbox[1]["body"], "private body");
    }

    #[test]
    fn missing_mail_after_restart_handover_or_eviction_is_visible() {
        let mut warned = 0;
        for case in ["restart", "handover", "eviction"] {
            let root = tempfile::tempdir().unwrap();
            let endpoint = Endpoint::in_folder(root.path().join("private"));
            endpoint.prepare().unwrap();
            let native = Uuid::new_v4();
            let mut mail = Mail::default();
            let (address, id, access, _) = register(&mail, &endpoint, native);
            mail.call(
                access,
                Command::Join {
                    room: "test-team".into(),
                    description: None,
                },
            )
            .unwrap();
            send(&mail, address, "test").unwrap();
            let next = if case == "handover" {
                endpoint.of_version("9.0.0")
            } else {
                endpoint.clone()
            };
            if case == "eviction" {
                mail.unregister(&mut mail.members(), id);
                for _ in 0..64 {
                    let (other, access, _) = mail.join("alpha".into(), Agent::Agy);
                    mail.call(
                        access,
                        Command::Join {
                            room: "other-room".into(),
                            description: None,
                        },
                    )
                    .unwrap();
                    mail.unregister(&mut mail.members(), other);
                }
            } else {
                mail = Mail::default();
            }
            let (same, new, access, rx) = register(&mail, &next, native);
            let Answer::Once(inbox) = mail.call(access, Command::Inbox).unwrap() else {
                panic!()
            };
            let Answer::Once(rooms) = mail.call(access, Command::Rooms(None)).unwrap() else {
                panic!()
            };
            let notice = rx.borrow().batch.is_some();
            println!(
                "{case} same_public_id={} joined={} notice={notice} event={} warning={}",
                address == same,
                rooms["joined"],
                inbox[0]["event"],
                inbox[0]["warning"]
            );
            assert_ne!(id, new);
            assert_eq!(same, address);
            if notice && inbox[0]["event"] == "mail.unavailable" {
                warned += 1;
                mail.call(
                    access,
                    Command::Ack(inbox[0]["id"].as_str().unwrap().into()),
                )
                .unwrap();
                mail = Mail::default();
                let (_, _, access, _) = register(&mail, &next, native);
                assert!(
                    matches!(mail.call(access,Command::Inbox),Ok(Answer::Once(v)) if v==json!([]))
                );
            }
        }
        assert_eq!(warned, 3);
    }
}

/// Only these terminal identifiers cross the handover. The new primary
/// gets fresh end watches from each session host.
#[derive(Serialize, Deserialize)]
pub(super) struct Origin {
    pub(super) sessions: Vec<(String, String)>,
    captured: bool,
    exact: bool,
    cleared: bool,
    resumed: bool,
}
impl Workspace {
    pub(super) fn ended(&self) -> bool {
        self.sessions.iter().all(Terminal::has_ended)
    }
    pub(super) fn export(&self) -> Origin {
        Origin {
            sessions: self
                .sessions
                .iter()
                .map(|s| (s.engine.clone(), s.id().to_owned()))
                .collect(),
            captured: self.captured,
            exact: self.exact,
            cleared: self.cleared,
            resumed: self.resumed,
        }
    }
}
impl Origin {
    pub(super) fn restore(self, hosts: &Hosts, key: &str) -> Option<Workspace> {
        let sessions: Vec<_> = hosts
            .sessions
            .iter()
            .filter(|s| {
                s.info.workspace.as_deref() == Some(key)
                    && !s.has_ended()
                    && self
                        .sessions
                        .iter()
                        .any(|(engine, id)| engine == &s.engine && id == s.id())
            })
            .cloned()
            .collect();
        (!sessions.is_empty()).then(|| Workspace {
            key: key.to_owned(),
            sessions,
            end: hosts.end.clone(),
            captured: self.captured,
            exact: self.exact,
            cleared: self.cleared,
            resumed: self.resumed,
        })
    }
}

impl Mail {
    fn reclaim(
        &self,
        agent: Agent,
        native: Uuid,
        key: Uuid,
    ) -> Option<(Uuid, Uuid, watch::Receiver<Signal>)> {
        let members = self.members();
        if self.frozen() {
            return None;
        }
        let (&id, run) = members
            .iter()
            .find(|(_, r)| r.agent == agent && r.binding == (key, native))?;
        if !self.transfer.waiting.lock().unwrap().remove(&id) {
            return None;
        }
        Some((id, run.address, run.signal.subscribe()))
    }
}

/// Only a transferred run accepts one owner, with the same local credential.
/// Its terminal watch was installed before the primary accepted any request.
pub(super) async fn reattach<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    shared: &Shared,
    agent: Agent,
    native: Uuid,
    key: Uuid,
    seen: Option<Uuid>,
) {
    let Some((id, address, rx)) = shared.mail.reclaim(agent, native, key) else {
        write(
            ws,
            Response::Error("No transferred run for this owner.".into()),
        )
        .await;
        return;
    };
    if write(ws, Response::Data(json!({"id":address}))).await {
        let seen = stream_events(ws, rx, true, seen).await;
        if shared.mail.frozen() {
            redirect(ws, shared, seen).await;
        }
    }
    shared.mail.unregister(&mut shared.mail.members(), id);
}
