//! The local CLI addresses a run by harness and conversation. The public mail
//! address never grants access. A shared app server can inherit another
//! terminal's environment, so use the hook's working directory for routing.
use super::*;
use crate::Endpoint;
use std::io::Write;
use std::path::{Path, PathBuf};
use vvorkflow_engine::session::{Session, Sessions};

#[derive(Serialize, Deserialize)]
pub(super) struct Scope {
    pub cwd: PathBuf,
    pub workspace: Option<String>,
    pub terminal: Option<String>,
    pub processes: Vec<u32>,
}

fn path(endpoint: &Endpoint, agent: Agent, native: Uuid) -> std::io::Result<PathBuf> {
    let dir = endpoint.check()?;
    let digest = Sha256::digest(native.as_bytes());
    Ok(dir.join(format!("{}-mail-{agent:?}-{digest:x}", endpoint.name())))
}

// This file lives in the same private, owner-checked directory as the local
// socket. It is not part of the worktree, the plugin or the agent's context.
pub(super) fn key(agent: Agent, native: Uuid) -> Result<Uuid, String> {
    let file = path(&Endpoint::of_user()?, agent, native).map_err(|e| e.to_string())?;
    let bytes = std::fs::read(file)
        .map_err(|_| "No registration for this conversation. Use vv agent register.")?;
    Uuid::from_slice(&bytes).map_err(|_| "Invalid local mail credential.".into())
}

pub(super) fn issue(
    endpoint: &Endpoint,
    agent: Agent,
    native: Uuid,
    key: Uuid,
) -> std::io::Result<tempfile::TempPath> {
    let file = path(endpoint, agent, native)?;
    let mut temp = tempfile::NamedTempFile::new_in(endpoint.folder())?;
    temp.write_all(key.as_bytes())?;
    temp.persist(&file)?;
    tempfile::TempPath::try_from_path(file)
}

// The engine holds this version's endpoint lock before calling this.
// A crash bypasses TempPath::drop. Leave every other version's files alone.
pub(crate) fn clear_stale_credentials(endpoint: &Endpoint) -> std::io::Result<()> {
    let prefix = format!("{}-mail-", endpoint.name());
    for entry in std::fs::read_dir(endpoint.check()?)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some((agent, digest)) = name
            .to_str()
            .and_then(|name| name.strip_prefix(&prefix))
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
    sessions: Vec<Arc<Session>>,
    client: u64,
    end: Arc<Notify>,
    exact: bool,
}

impl Workspace {
    pub(super) fn includes(&self, terminal: &str) -> bool {
        self.sessions.iter().any(|s| s.id() == terminal)
    }

    pub(super) fn terminal(&self) -> Option<&str> {
        match self.sessions.as_slice() {
            [only] => Some(only.id()),
            _ => None,
        }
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
        if !self.includes(target) {
            return Err("This conversation belongs to another terminal.");
        }
        self.sessions.retain(|s| {
            if s.id() == target {
                return true;
            }
            s.detach(self.client);
            false
        });
        Ok(())
    }
}

impl Mail {
    // Only the local CLI uses this lookup. Never choose by cwd or by the most
    // recently started agent. The subsequent command still needs the run key.
    pub(super) fn identify(&self, processes: &[u32], key: Uuid) -> Result<Answer, &'static str> {
        let members = self.members();
        let mut matches = members.values().filter_map(|member| {
            let origin = member.origin.as_ref()?;
            let applies = origin
                .sessions
                .iter()
                .any(|s| s.has_shell_in(processes) && s.admits_mailbox(key));
            applies.then_some((member, origin))
        });
        let Some((member, origin)) = matches.next() else {
            return Err("No agent identified in this terminal. Use vv help agent.");
        };
        if matches.next().is_some() || origin.terminal().is_none() {
            return Err(
                "Ambiguous agent. Use vv --session <claude|codex|agy> <conversation-uuid> <command>.",
            );
        }
        Ok(Answer::Once(json!([member.agent, member.binding.1])))
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        for session in &self.sessions {
            session.detach(self.client);
        }
    }
}

pub(super) fn calling_terminal(
    sessions: &Sessions,
    processes: &[u32],
) -> Result<Option<String>, &'static str> {
    if processes.is_empty() {
        return Ok(None);
    }
    let mut origins = sessions.shells_in(processes);
    if origins.len() > 1 {
        return Err("Multiple terminal shells share this console.");
    }
    Ok(origins.pop())
}

pub(super) const MISSING: &str = "Open a vvorkflow workspace terminal in this folder first.";
fn resolve(sessions: &Sessions, scope: Scope, client: u64) -> Result<Workspace, String> {
    if !scope.cwd.is_absolute() {
        return Err(MISSING.into());
    }
    let cwd = scope.cwd.canonicalize().map_err(|_| MISSING)?;
    let caller = calling_terminal(sessions, &scope.processes)?;
    let origin = caller.as_deref();
    if let (Some(found), Some(target)) = (origin, scope.terminal.as_deref())
        && found != target
    {
        return Err("The selected terminal differs from the calling terminal.".into());
    }
    let target = origin.or(scope.terminal.as_deref());
    let mut matching = HashMap::<String, Vec<String>>::new();
    let mut depth = 0;
    for info in sessions.list() {
        if target.is_some_and(|id| info.id != id) {
            continue;
        }
        let Some(key) = info.workspace.as_ref().filter(|s| !s.trim().is_empty()) else {
            continue;
        };
        if scope.workspace.as_ref().is_some_and(|value| value != key) {
            continue;
        }
        let Ok(folder) = Path::new(&info.folder).canonicalize() else {
            continue;
        };
        if !cwd.starts_with(&folder) {
            continue;
        }
        let count = folder.components().count();
        if count > depth {
            matching.clear();
            depth = count;
        }
        if count == depth {
            matching
                .entry(key.clone())
                .or_default()
                .push(info.id.clone());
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
        client,
        end: Arc::new(Notify::new()),
        exact: target.is_some(),
    };
    for id in ids {
        let Ok(session) = sessions.get(&id) else {
            continue;
        };
        let end = workspace.end.clone();
        if session.watch_end(client, Arc::new(move || end.notify_one())) {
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
    let sessions = shared.engine.sessions().clone();
    let workspace = tokio::task::spawn_blocking(move || resolve(&sessions, scope, client))
        .await
        .map_err(|_| "Could not resolve the workspace.")??;
    let monitor = monitor.filter(|key| {
        agent == Agent::Claude && workspace.sessions.iter().any(|s| s.admits_mailbox(*key))
    });
    let end = workspace.end.clone();
    let key = Uuid::new_v4();
    let (id, rx) = shared.mail.register(
        workspace.key.clone(),
        agent,
        (key, native),
        Some((&shared.endpoint, workspace)),
        monitor,
    )?;
    let Some(rx) = rx else {
        write(ws, Response::Data(json!({"id":id,"existing":true}))).await;
        return Ok(());
    };
    if write(ws, Response::Data(json!({"id":id}))).await {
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
            ()=events(ws,rx,true)=>{},
        }
    }
    shared.mail.unregister(&mut shared.mail.members(), id);
    Ok(())
}
