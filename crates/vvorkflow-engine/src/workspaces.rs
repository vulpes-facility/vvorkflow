//! The workspaces (`docs/architecture.md`, "Workspaces"): a workspace file
//! keeps the projects and the settings of a group of projects, where the user
//! saves it, and a folder is a workspace of one project. The engine keeps the
//! state of the tabs of each workspace, and the recent workspaces, in
//! `.vvorkflow/state/` of the projects root, through the handle of the root.

use std::collections::HashMap;
use std::io::{Read as _, Write as _};
use std::path::{Component, Path, PathBuf};

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use vvorkflow_protocol::{
    EngineError, ForgetWorkspace, ListRecentWorkspaces, MAX_RECENT, OpenWorkspace, RecentWorkspace,
    SaveWorkspaceState, Workspace, WorkspaceSettings, WriteWorkspace,
};

use crate::{Engine, RealPath, absolute, display, io_error, resolved};

/// The end of the name of a workspace file.
pub const WORKSPACE_EXTENSION: &str = ".vvorkflow-workspace";

/// The folder of the state of the workspaces in the projects root.
const STATE: &str = ".vvorkflow/state";

/// The file of the recent workspaces in [`STATE`].
const RECENT: &str = "recent.json";

/// Allow several edited files, with room for the protocol envelope.
pub(crate) const MAX_STATE: u64 = 16 * 1024 * 1024;

/// The most bytes of a workspace file.
const MAX_BYTES: u64 = 1024 * 1024;

/// The content of a workspace file.
#[derive(Default, Serialize, Deserialize)]
struct WorkspaceFile {
    #[serde(default)]
    projects: Vec<ProjectEntry>,
    #[serde(default)]
    settings: WorkspaceSettings,
}

#[derive(Serialize, Deserialize)]
struct ProjectEntry {
    path: String,
}

/// The file of the state of one workspace, with its key, so that a file
/// never gives the state of another workspace.
#[derive(Serialize, Deserialize)]
struct Kept {
    key: String,
    state: Value,
}

#[derive(Default, Serialize, Deserialize)]
struct Recent {
    workspaces: Vec<RecentWorkspace>,
}

/// One file watch per connection. Watch the parent so a rename over the
/// workspace, deletion and recreation all reach the same client.
#[derive(Default)]
pub struct WorkspaceWatch {
    active: Option<(PathBuf, RecommendedWatcher)>,
}

impl WorkspaceWatch {
    /// Install the watch before reading. Keep it even when the file has
    /// invalid JSON, so the next edit can repair the view.
    pub fn read(
        &mut self,
        engine: &Engine,
        request: OpenWorkspace,
        remote: bool,
        changed: impl Fn() + Send + 'static,
    ) -> Result<Workspace, EngineError> {
        let _reach = crate::sharing::local();
        crate::browse::refuse_picked_watch(&request)?;
        let _changes = engine.changes()?;
        // Check the whole remote path before the engine reads anything for it.
        if remote {
            engine.check_remote_workspace(&request.path)?;
        }
        let path = absolute(&request.path)?;
        if self.active.as_ref().is_none_or(|(file, _)| file != &path) {
            self.active = None;
            if !path.is_dir() && request.path.ends_with(WORKSPACE_EXTENSION) {
                let parent = resolved(path.parent().unwrap_or(&path), &request.path)?;
                let name = path.file_name().unwrap_or_default().to_owned();
                if remote
                    && !name
                        .to_str()
                        .and_then(|name| parent.child(name))
                        .is_some_and(|target| engine.shows_workspace(&target))
                {
                    return Err(crate::not_shared(&request.path));
                }
                let failed = |e: notify::Error| {
                    EngineError::failed(format!(
                        "Cannot watch {}. {e}",
                        crate::paths::shown(&request.path)
                    ))
                };
                let mut watcher =
                    notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                        if let Ok(event) = event {
                            if matches!(event.kind, EventKind::Access(_)) {
                                return;
                            }
                            if !event.need_rescan()
                                && !event.paths.is_empty()
                                && !event
                                    .paths
                                    .iter()
                                    .any(|p| p.file_name() == Some(name.as_os_str()))
                            {
                                return;
                            }
                        }
                        changed();
                    })
                    .map_err(failed)?;
                watcher
                    .watch(parent.as_path(), RecursiveMode::NonRecursive)
                    .map_err(failed)?;
                self.active = Some((path, watcher));
            }
        }
        engine.workspace_definition(&request, remote)
    }
}

impl Engine {
    /// Opens a workspace file, or a folder as a workspace of one project, and
    /// makes it the first of the recent workspaces.
    ///
    /// Returns the workspace with the state that the engine kept for it. A
    /// project that is gone stays in the list: the folder of it then fails to
    /// open. Refuses a path that is not absolute, and a file whose name does
    /// not end with `.vvorkflow-workspace` (`invalidArgument`), a file that is
    /// not a workspace file (`invalidArgument`), a file of more than 1 MiB
    /// (`tooLarge`), a path that is not UTF-8 (`invalidArgument`), and a path
    /// that does not exist (`notFound`).
    pub fn open_workspace(&self, request: OpenWorkspace) -> Result<Workspace, EngineError> {
        let _reach = crate::sharing::local();
        self.open_scoped_workspace(request, None)
    }

    pub(super) fn open_scoped_workspace(
        &self,
        request: OpenWorkspace,
        peer: Option<&[u8; 32]>,
    ) -> Result<Workspace, EngineError> {
        // A remote request with no grant of its device has the reach of a
        // device with no terminal (`browse.rs`).
        if request.picked_folder_version.is_some() {
            let grant = peer.map(|_| crate::browse::no_terminal());
            return self.open_picked_folder(request, peer, grant);
        }
        // The owner shares what this open shows (`sharing.rs`).
        if peer.is_none() && request.approve == Some(true) {
            return self.open_and_share(&request);
        }
        let workspace = self.workspace_definition(&request, peer.is_some())?;
        let state = self.read_state(&workspace.key, peer);
        let held = self.changes()?;
        self.remember(held, &workspace, None)?;
        Ok(Workspace { state, ..workspace })
    }

    /// Opens a workspace that the owner shares with this open: the read of
    /// its definition, its approval and its place in the recent workspaces
    /// happen under one hold of the lock of the changes, and the approval
    /// takes the identity of the file that this read read.
    fn open_and_share(&self, request: &OpenWorkspace) -> Result<Workspace, EngineError> {
        let held = self.changes()?;
        let (key, read, workspace) = self.read_to_share(&request.path)?;
        let state = self.read_state(&workspace.key, None);
        let approval = self.approval_of(&key, read, &workspace.projects);
        self.remember(held, &workspace, Some((&key, approval)))?;
        Ok(Workspace { state, ..workspace })
    }

    /// Reads the workspace `path` for an approval, with the lock of the
    /// changes held: its key, the identity of its file or folder that this
    /// read read, and its definition. A file that changes during the read
    /// gives `conflict`.
    fn read_to_share(&self, path: &str) -> Result<(RealPath, String, Workspace), EngineError> {
        let key = resolved(&absolute(path)?, path)?;
        let before = crate::sharing::identity(&key);
        let request = OpenWorkspace {
            approve: None,
            watch: None,
            path: path.to_owned(),
            picked_folder_version: None,
        };
        let workspace = self.workspace_definition(&request, false)?;
        match before {
            Some(identity) if crate::sharing::identity(&key).as_ref() == Some(&identity) => {
                Ok((key, identity, workspace))
            }
            _ => Err(EngineError::conflict(
                "The workspace changed while it opened. Open it again.",
            )),
        }
    }

    /// Shares the recent workspace `key` with the other devices, as the owner
    /// asked on this computer, with the projects that it shows now
    /// (`sharing.rs`). It stays where it is in the recent workspaces.
    ///
    /// Refuses a workspace that is not recent (`notFound`), and a workspace
    /// that changes during the read (`conflict`).
    pub fn share_recent(&self, key: &str) -> Result<(), EngineError> {
        let _reach = crate::sharing::local();
        let held = self.changes()?;
        if !self
            .recent()
            .workspaces
            .iter()
            .any(|entry| entry.key == key)
        {
            return Err(EngineError::not_found(format!(
                "{} is not a recent workspace.",
                crate::paths::shown(key)
            )));
        }
        let (real, read, workspace) = self.read_to_share(key)?;
        let approval = self.approval_of(&real, read, &workspace.projects);
        self.share_read(&held, &real, approval, &[])?;
        self.publish_sharing(held);
        Ok(())
    }

    /// The recent workspaces with what the other devices see of each one,
    /// and the problem of the list of the hidden workspaces, for the owner
    /// (`sharing.rs`).
    pub fn sharing_list(&self) -> crate::sharing::SharingList {
        let _reach = crate::sharing::local();
        let hidden = self.hidden_now();
        let policy = self.sharing_policy();
        let workspaces = self
            .recent()
            .workspaces
            .into_iter()
            .map(|entry| {
                let status = self.sharing_status(&entry.key, &hidden, &policy);
                crate::sharing::SharingEntry {
                    key: entry.key,
                    name: entry.name,
                    file: entry.file,
                    status,
                }
            })
            .collect();
        crate::sharing::SharingList {
            problem: hidden.err(),
            workspaces,
        }
    }

    /// What the other devices see of the workspace `key`: hidden, shared, or
    /// not shared yet. A workspace in the projects root is shared when it
    /// lists no project outside the root, or when its approval holds.
    fn sharing_status(
        &self,
        key: &str,
        hidden: &Result<std::collections::BTreeSet<String>, String>,
        policy: &crate::sharing::Policy,
    ) -> crate::sharing::SharingStatus {
        use crate::sharing::SharingStatus;
        if policy.hides(Path::new(key))
            || hidden
                .as_ref()
                .map_or(true, |keys| crate::sharing::holds_key(keys, Path::new(key)))
        {
            return SharingStatus::Hidden;
        }
        if policy.approves(key) {
            return SharingStatus::Shared;
        }
        let in_root = RealPath::issued(key).is_some_and(|real| self.in_projects_root(&real));
        let request = OpenWorkspace {
            approve: None,
            watch: None,
            path: key.to_owned(),
            picked_folder_version: None,
        };
        let inside = |workspace: Workspace| {
            workspace.projects.iter().all(|project| {
                RealPath::issued(project).is_some_and(|real| self.in_projects_root(&real))
            })
        };
        if in_root && self.workspace_definition(&request, false).is_ok_and(inside) {
            SharingStatus::Shared
        } else {
            SharingStatus::NotShared
        }
    }

    fn workspace_definition(
        &self,
        request: &OpenWorkspace,
        remote: bool,
    ) -> Result<Workspace, EngineError> {
        let path = absolute(&request.path)?;
        // The text first: the engine looks up no path out of the reach.
        if remote && !self.lexically_named(&path) {
            return Err(crate::not_shared(&request.path));
        }
        let canonical = resolved(&path, &request.path)?;
        if remote && !self.shows_workspace(&canonical) {
            return Err(crate::not_shared(&request.path));
        }
        let key = canonical.as_str().to_owned();
        let name = canonical
            .as_path()
            .file_name()
            .map_or_else(|| key.clone(), |name| name.to_string_lossy().into_owned());
        let mut dropped = false;
        let mut workspace = if canonical.as_path().is_dir() {
            crate::sharing::check_folder(canonical.as_path(), &request.path)?;
            folder_workspace(&canonical)
        } else {
            let Some(name) = name.strip_suffix(WORKSPACE_EXTENSION) else {
                return Err(EngineError::invalid(format!(
                    "{} is not a workspace file or a folder.",
                    crate::paths::shown(&request.path)
                )));
            };
            let (file, version) = read_workspace_file(canonical.as_path(), &request.path)?;
            let folder = canonical.as_path().parent().unwrap_or(canonical.as_path());
            let projects = file
                .projects
                .iter()
                // A remote request looks up only a project whose text is in
                // its reach.
                .filter(|project| {
                    let reached =
                        !remote || self.lexically_reached(&entry_join(folder, &project.path));
                    dropped |= !reached;
                    reached
                })
                .map(|project| project_text(entry_path(folder, &project.path)))
                .collect();
            Workspace {
                key: key.clone(),
                name: name.to_owned(),
                file: Some(key),
                version: Some(version),
                projects,
                settings: file.settings,
                state: None,
            }
        };
        if remote {
            let count = workspace.projects.len();
            workspace
                .projects
                .retain(|path| self.check_remote_project(path).is_ok());
            // A partial list cannot be used to overwrite the full file.
            if dropped || workspace.projects.len() != count {
                workspace.version = None;
            }
        }
        Ok(workspace)
    }

    /// Writes the projects and the settings of a workspace to a workspace
    /// file, in place of the file that is there. A project in the folder of
    /// the file gets a path relative to that folder, as `.code-workspace`
    /// files of VS Code do.
    ///
    /// Returns the workspace of the file, as [`Engine::open_workspace`] does.
    /// Refuses a path that is not absolute, or whose name does not end with
    /// `.vvorkflow-workspace`, a project path that is not absolute
    /// (`invalidArgument`), and a folder of the file that does not exist
    /// (`notFound`).
    pub fn write_workspace(&self, request: WriteWorkspace) -> Result<Workspace, EngineError> {
        let _reach = crate::sharing::local();
        self.write_scoped_workspace(request, None)
    }

    pub(super) fn write_scoped_workspace(
        &self,
        request: WriteWorkspace,
        peer: Option<&[u8; 32]>,
    ) -> Result<Workspace, EngineError> {
        let path = absolute(&request.path)?;
        if request
            .settings
            .editor_tab_size
            .is_some_and(|width| !(1..=8).contains(&width))
        {
            return Err(EngineError::invalid(
                "The editor tab size must be between 1 and 8.",
            ));
        }
        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| name.len() > WORKSPACE_EXTENSION.len())
            .filter(|name| name.ends_with(WORKSPACE_EXTENSION))
            .ok_or_else(|| {
                EngineError::invalid(format!(
                        "{} is not the path of a workspace file: its name ends with {WORKSPACE_EXTENSION}.",
                        request.path
                    ))
            })?
            .to_owned();
        let folder = resolved(path.parent().unwrap_or(&path), &request.path)?;
        let file = folder
            .child(&file_name)
            .ok_or_else(|| crate::not_shared(&request.path))?;
        // A project that is gone keeps the exact entry of the file, so that a
        // file that other computers share or that git tracks does not change
        // where one computer misses the folder. The version check below
        // refuses the write when the file changed after this read.
        let gone: HashMap<String, String> = read_workspace_file(file.as_path(), &request.path)
            .map(|(current, _)| {
                current
                    .projects
                    .into_iter()
                    .filter_map(|entry| {
                        let joined = entry_join(folder.as_path(), &entry.path);
                        if peer.is_some() && !self.lexically_reached(&joined) {
                            return None;
                        }
                        let lost = entry_path(folder.as_path(), &entry.path).err()?;
                        Some((display(&lost), entry.path))
                    })
                    .collect()
            })
            .unwrap_or_default();
        let projects = request
            .projects
            .iter()
            .map(|project| {
                let path = absolute(project)?;
                // A project that is gone is never compared with the folder of
                // the file.
                let Ok(real) = RealPath::resolve(&path) else {
                    let lost = display(&plain(&path));
                    let path = gone.get(&lost).cloned().unwrap_or(lost);
                    return Ok(ProjectEntry { path });
                };
                let relative = match real.relative_to(&folder) {
                    Some(inside) if inside.as_os_str().is_empty() => ".".to_owned(),
                    Some(inside) => inside
                        .components()
                        .map(|part| part.as_os_str().to_string_lossy().into_owned())
                        .collect::<Vec<_>>()
                        .join("/"),
                    None => real.as_str().to_owned(),
                };
                Ok(ProjectEntry { path: relative })
            })
            .collect::<Result<Vec<_>, EngineError>>()?;
        let content = WorkspaceFile {
            projects,
            settings: request.settings,
        };
        let mut text = serde_json::to_string_pretty(&content)
            .map_err(|failure| EngineError::invalid(failure.to_string()))?;
        text.push('\n');
        if text.len() as u64 > MAX_BYTES {
            return Err(EngineError::too_large(
                "A workspace file has at most 1 MiB.",
            ));
        }
        {
            let changes = self.changes()?;
            if peer.is_some() {
                self.check_remote_workspace_file(&file, &request.path)?;
                for project in &request.projects {
                    self.check_remote_project(project)?;
                }
            }
            // The files that the policy came from, again before the persist.
            let check_now = || match peer {
                Some(_) => self.check_sharing_now(&changes, &file, &request.path),
                None => Ok(()),
            };
            let conflict = || {
                EngineError::conflict(
                    "The workspace changed. Review the current projects and settings and try again.",
                )
            };
            // The volume of the folder of the file, under the lock, before
            // the engine makes anything in it.
            crate::sharing::check_folder(folder.as_path(), &request.path)?;
            let mut temporary = tempfile::NamedTempFile::new_in(folder.as_path())
                .map_err(|e| io_error(e, &request.path))?;
            temporary
                .write_all(text.as_bytes())
                .and_then(|()| temporary.as_file().sync_all())
                .map_err(|e| io_error(e, &request.path))?;
            if let Some(expected) = request.expected_version.filter(|v| !v.is_empty()) {
                // Reject a symlink substituted for the file, and recheck the
                // remote scope and the unfiltered list under the write lock.
                if !file.as_path().symlink_metadata().is_ok_and(|m| m.is_file()) {
                    return Err(conflict());
                }
                let current = self.workspace_definition(
                    &OpenWorkspace {
                        approve: None,
                        watch: None,
                        path: file.as_str().to_owned(),
                        picked_folder_version: None,
                    },
                    peer.is_some(),
                )?;
                if current.version.as_ref() != Some(&expected) {
                    return Err(conflict());
                }
                check_now()?;
                temporary
                    .persist(file.as_path())
                    .map_err(|e| io_error(e.error, &request.path))?;
            } else {
                check_now()?;
                temporary.persist_noclobber(file.as_path()).map_err(|e| {
                    if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                        conflict()
                    } else {
                        io_error(e.error, &request.path)
                    }
                })?;
            }
            match cap_std::fs::Dir::open_ambient_dir(folder.as_path(), cap_std::ambient_authority())
            {
                Ok(folder) => sync_folder(&folder),
                Err(error) => refused_sync(&error),
            }
            // A shared workspace stays shared after the engine wrote it.
            self.rebind_shared(changes, &file, &request.projects, peer.is_some())?;
        }
        self.open_scoped_workspace(
            OpenWorkspace {
                approve: None,
                watch: None,
                path: file.as_str().to_owned(),
                picked_folder_version: None,
            },
            peer,
        )
    }

    /// Lists the recent workspaces of the engine, the last one that opened
    /// first, at most 20.
    pub fn list_recent_workspaces(&self, _request: ListRecentWorkspaces) -> Vec<RecentWorkspace> {
        let _reach = crate::sharing::local();
        self.recent().workspaces
    }

    /// Gives a local resume the backup of a missing recent folder. This is
    /// never an open, an approval or a grant of access to the old path.
    /// The server checks the sessions of all engine versions together.
    pub fn recover_missing_folder(
        &self,
        key: &str,
        running: bool,
    ) -> Result<Option<Workspace>, EngineError> {
        let _reach = crate::sharing::local();
        let _held = self.changes()?;
        let Some(entry) = self
            .recent()
            .workspaces
            .into_iter()
            .find(|entry| entry.key == key && entry.file.is_none())
        else {
            return Ok(None);
        };
        let edits = entry.drafts.unwrap_or(0) > 0;
        if !edits && !running {
            return Ok(None);
        }
        // A dangling link or a replacement folder is not the lost folder.
        if !matches!(std::fs::symlink_metadata(absolute(key)?),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound)
        {
            return Ok(None);
        }
        let state = self.read_state(key, None);
        if edits && state.is_none() {
            return Err(EngineError::failed(
                "The workspace backup could not be read.",
            ));
        }
        Ok(Some(Workspace {
            key: entry.key,
            name: entry.name,
            version: None,
            file: None,
            projects: Vec::new(),
            settings: WorkspaceSettings::default(),
            state,
        }))
    }

    /// Keeps the state of the tabs of a workspace, in place of the last one.
    ///
    /// Refuses a state of more than 16 MiB as JSON (`tooLarge`), and fails
    /// when the engine cannot write in the projects root.
    pub fn save_workspace_state(&self, request: SaveWorkspaceState) -> Result<(), EngineError> {
        let _reach = crate::sharing::local();
        self.save_scoped_workspace_state(request, None)
    }

    pub(super) fn save_scoped_workspace_state(
        &self,
        request: SaveWorkspaceState,
        peer: Option<&[u8; 32]>,
    ) -> Result<(), EngineError> {
        let SaveWorkspaceState { key, state, drafts } = request;
        let file = scoped_state_file(&key, peer);
        // The fields of [`Kept`], with no copy of the state.
        let kept = serde_json::Map::from_iter([
            ("key".to_owned(), Value::String(key.clone())),
            ("state".to_owned(), state),
        ]);
        {
            let _changes = self.changes()?;
            let folder = self.state_folder().map_err(state_failure)?;
            self.journals
                .write(&folder, &file, Value::Object(kept))
                .map_err(|failure| match failure.kind() {
                    std::io::ErrorKind::FileTooLarge => {
                        EngineError::too_large("The state of a workspace has at most 16 MiB.")
                    }
                    _ => state_failure(failure),
                })?;
        }
        // Only a client on this computer keeps the drafts of the owner here.
        if peer.is_none()
            && let Some(drafts) = drafts
        {
            self.update_recent(|recent| {
                let entry = recent.iter_mut().find(|entry| entry.key == key)?;
                (entry.drafts != Some(drafts)).then(|| entry.drafts = Some(drafts))
            })?;
        }
        Ok(())
    }

    /// Takes the workspace `key` out of the recent workspaces, and keeps its
    /// state, so that its drafts and its tabs come back when it opens again.
    /// A key that is not in the list changes nothing.
    ///
    /// Refuses (`failedPrecondition`) while a terminal of this engine runs
    /// in the workspace, and while its last state has an unsaved draft. The
    /// engine process checks the terminals of the earlier engines and the
    /// workbenches that show it before.
    pub fn forget_workspace(&self, forget: ForgetWorkspace) -> Result<(), EngineError> {
        let _reach = crate::sharing::local();
        let refused = |message: &str| Err(EngineError::failed(message.to_owned()));
        if self
            .sessions
            .list()
            .iter()
            .any(|info| info.workspace.as_deref() == Some(forget.key.as_str()))
        {
            return refused("A terminal of this workspace runs.");
        }
        let held = self.changes()?;
        let mut recent = self.recent();
        let Some(at) = recent
            .workspaces
            .iter()
            .position(|entry| entry.key == forget.key)
        else {
            return Ok(());
        };
        if recent.workspaces[at].drafts.is_some_and(|count| count > 0) {
            return refused("This workspace has unsaved edits.");
        }
        recent.workspaces.remove(at);
        // The approval goes first: a forget that stops after it leaves a
        // recent workspace that is no longer shared, never the reverse.
        self.store_shared(&held, None, None, &[forget.key])?;
        let written = self.write_recent(&recent);
        self.publish_sharing(held);
        written
    }

    /// Changes the recent workspaces with `change`, and writes them when it
    /// gives a value, under the lock of the changes.
    fn update_recent(
        &self,
        change: impl FnOnce(&mut Vec<RecentWorkspace>) -> Option<()>,
    ) -> Result<(), EngineError> {
        let _changes = self.changes()?;
        let mut recent = self.recent();
        if change(&mut recent.workspaces).is_none() {
            return Ok(());
        }
        self.write_recent(&recent)
    }

    fn write_recent(&self, recent: &Recent) -> Result<(), EngineError> {
        let text = serde_json::to_string(recent)
            .map_err(|failure| EngineError::invalid(failure.to_string()))?;
        self.write_in_state(RECENT, &text)
    }

    /// The keys of the recent workspaces, or an error when the file cannot
    /// be read; a missing file has none.
    pub(crate) fn recent_keys(&self) -> Result<std::collections::BTreeSet<String>, ()> {
        let recent: Recent = match self.read_in_state_checked(RECENT)? {
            Some(text) => serde_json::from_str(&text).map_err(drop)?,
            None => Recent::default(),
        };
        Ok(recent
            .workspaces
            .into_iter()
            .map(|entry| entry.key)
            .collect())
    }

    /// Writes the whole state of each workspace whose journal has records,
    /// so that a reader that knows only the file, such as an engine of an
    /// earlier version, reads the last state. The engine process calls it
    /// when it stops and when it hands its workspaces over to a newer engine.
    pub fn compact_states(&self) {
        let _changes = self.changes_unchecked();
        if let Ok(folder) = self.projects.dir.open_dir(STATE)
            && let Err(failure) = self.journals.compact(&StateFolder(folder))
        {
            eprintln!("{}", state_failure(failure).message);
        }
    }

    /// The state of a workspace that the engine kept, with the records of
    /// its journal, or none.
    pub(crate) fn read_state(&self, key: &str, peer: Option<&[u8; 32]>) -> Option<Value> {
        let folder = StateFolder(self.projects.dir.open_dir(STATE).ok()?);
        let value = self
            .journals
            .read(&folder, &scoped_state_file(key, peer))
            .ok()??;
        let kept: Kept = serde_json::from_value(value).ok()?;
        (kept.key == key).then_some(kept.state)
    }

    fn recent(&self) -> Recent {
        self.read_in_state(RECENT)
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    /// Makes a workspace the first of the recent workspaces, under `held`,
    /// which it releases. It keeps the count of the drafts of its last
    /// state. A workspace that leaves the recent workspaces is no longer
    /// shared, and `share` shares this one with the approval that the open
    /// of the owner read.
    /// The approvals change first: a change that stops after them leaves
    /// recent workspaces that are not shared, never the reverse.
    pub(crate) fn remember(
        &self,
        held: crate::sharing::Held<'_>,
        workspace: &Workspace,
        share: Option<(&RealPath, Option<crate::sharing::Approval>)>,
    ) -> Result<(), EngineError> {
        let mut recent = self.recent();
        let drafts = recent
            .workspaces
            .iter()
            .find(|known| known.key == workspace.key)
            .and_then(|known| known.drafts);
        recent.workspaces.retain(|known| known.key != workspace.key);
        recent.workspaces.insert(
            0,
            RecentWorkspace {
                key: workspace.key.clone(),
                name: workspace.name.clone(),
                file: workspace.file.clone(),
                drafts,
            },
        );
        let evicted: Vec<String> = recent
            .workspaces
            .drain(recent.workspaces.len().min(MAX_RECENT)..)
            .map(|known| known.key)
            .collect();
        let changes_sharing = share.is_some() || !evicted.is_empty();
        match share {
            Some((key, approval)) => self.share_read(&held, key, approval, &evicted)?,
            None if !evicted.is_empty() => self.store_shared(&held, None, None, &evicted)?,
            None => {}
        }
        let written = self.write_recent(&recent);
        // The policy follows the approvals also when the recent workspaces
        // were not written: it shares only what is in both.
        if changes_sharing {
            self.publish_sharing(held);
        }
        written
    }

    /// Reads a file of [`STATE`] through the handle of the projects root:
    /// none when it is missing, and an error when it is larger than the
    /// limit or cannot be read.
    pub(crate) fn read_in_state_checked(&self, file: &str) -> Result<Option<String>, ()> {
        let missing = |failure: &std::io::Error| failure.kind() == std::io::ErrorKind::NotFound;
        let state = match self.projects.dir.open_dir(STATE) {
            Ok(state) => state,
            Err(failure) if missing(&failure) => return Ok(None),
            Err(_) => return Err(()),
        };
        let opened = match state.open(file) {
            Ok(opened) => opened,
            Err(failure) if missing(&failure) => return Ok(None),
            Err(_) => return Err(()),
        };
        let mut text = String::new();
        opened
            .take(MAX_STATE + 1)
            .read_to_string(&mut text)
            .map_err(drop)?;
        if text.len() as u64 > MAX_STATE {
            return Err(());
        }
        Ok(Some(text))
    }

    /// Reads a file of [`STATE`] through the handle of the projects root, or
    /// none when it is missing, larger than the limit, or not readable.
    pub(crate) fn read_in_state(&self, file: &str) -> Option<String> {
        let state = self.projects.dir.open_dir(STATE).ok()?;
        let mut text = String::new();
        state
            .open(file)
            .ok()?
            .take(MAX_STATE + 1)
            .read_to_string(&mut text)
            .ok()?;
        (text.len() as u64 <= MAX_STATE).then_some(text)
    }

    /// Writes a file of [`STATE`] through the handle of the projects root, as
    /// a new name and then a rename over the file. Call it with the lock of
    /// the changes held.
    pub(crate) fn write_in_state(&self, file: &str, text: &str) -> Result<(), EngineError> {
        use vvorkflow_protocol::journal::Folder as _;
        self.state_folder()
            .and_then(|folder| folder.replace(file, text.as_bytes()))
            .map_err(state_failure)
    }

    /// The folder [`STATE`], which it makes when it is missing.
    fn state_folder(&self) -> std::io::Result<StateFolder> {
        self.projects.dir.create_dir_all(STATE)?;
        Ok(StateFolder(self.projects.dir.open_dir(STATE)?))
    }
}

/// A write in [`STATE`] that failed.
fn state_failure(failure: std::io::Error) -> EngineError {
    EngineError::failed(format!(
        "The engine cannot keep the workspaces in {STATE} of the projects root: {failure}."
    ))
}

/// The folder [`STATE`] through the handle of the projects root, for the
/// journals of the states of the workspaces.
struct StateFolder(cap_std::fs::Dir);

impl vvorkflow_protocol::journal::Folder for StateFolder {
    fn read(&self, name: &str, limit: u64) -> std::io::Result<Option<Vec<u8>>> {
        match self.0.open(name) {
            Ok(file) => vvorkflow_protocol::journal::read_at_most(file, limit).map(Some),
            Err(failure) if failure.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(failure) => Err(failure),
        }
    }

    /// A new name for each write, so that a file that a stopped engine left
    /// never stops a write.
    fn replace(&self, name: &str, bytes: &[u8]) -> std::io::Result<()> {
        let state = &self.0;
        let temporary = format!(".{name}.{}", uuid::Uuid::new_v4().simple());
        let mut options = cap_std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use cap_std::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        let mut output = state.open_with(&temporary, &options)?;
        output
            .write_all(bytes)
            .and_then(|()| output.sync_all())
            .and_then(|()| {
                drop(output);
                state.rename(&temporary, state, name)
            })
            .inspect_err(|_| {
                let _ = state.remove_file(&temporary);
            })?;
        sync_folder(state);
        Ok(())
    }

    fn append(&self, name: &str, bytes: &[u8]) -> std::io::Result<()> {
        let mut options = cap_std::fs::OpenOptions::new();
        options.append(true);
        let mut output = self.0.open_with(name, &options)?;
        output.write_all(bytes)?;
        output.sync_data()
    }
}

/// Syncs a folder after a rename in it, so that the new name is on the disk.
/// The sync goes through a handle that reads the folder: on Linux, a handle
/// of cap-std to a folder can be `O_PATH`, which cannot sync. Windows has no
/// sync of a folder through std, and NTFS keeps the rename in its journal.
fn sync_folder(folder: &cap_std::fs::Dir) {
    #[cfg(unix)]
    {
        if let Err(error) = folder.open(".").and_then(|handle| handle.sync_all()) {
            refused_sync(&error);
        }
    }
    #[cfg(windows)]
    let _ = folder;
}

/// A folder sync that fails never fails the write: the file is already on
/// the disk under its new name, and some file systems refuse the sync of a
/// folder (`EINVAL`). The engine logs the first failure only.
fn refused_sync(error: &std::io::Error) {
    static LOGGED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if !LOGGED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        eprintln!("The engine cannot sync a folder after it replaced a file in it: {error}.");
    }
}

/// Reads and parses a workspace file of at most 1 MiB. The open does not wait
/// for a pipe or a device, and only a regular file is read.
fn read_workspace_file(path: &Path, name: &str) -> Result<(WorkspaceFile, String), EngineError> {
    // The messages show the plain form of the path of the request.
    let shown = crate::paths::shown(name).to_string();
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32);
    }
    let file = options
        .open(path)
        .map_err(|failure| io_error(failure, name))?;
    // A remote request reads no file on a volume of another computer.
    crate::sharing::check_volume(&file, name)?;
    if !file.metadata().is_ok_and(|metadata| metadata.is_file()) {
        return Err(EngineError::invalid(format!(
            "{shown} is not a workspace file."
        )));
    }
    let mut text = String::new();
    file.take(MAX_BYTES + 1)
        .read_to_string(&mut text)
        .map_err(|failure| {
            EngineError::invalid(format!("{shown} is not a workspace file: {failure}."))
        })?;
    if text.len() as u64 > MAX_BYTES {
        return Err(EngineError::too_large(format!(
            "{shown} has more than 1 MiB."
        )));
    }
    let mut parsed: WorkspaceFile = serde_json::from_str(&text).map_err(|failure| {
        EngineError::invalid(format!("{shown} is not a workspace file: {failure}."))
    })?;
    if parsed
        .settings
        .editor_tab_size
        .is_some_and(|size| !(1..=8).contains(&size))
    {
        parsed.settings.editor_tab_size = None;
    }
    Ok((parsed, format!("{:x}", Sha256::digest(text.as_bytes()))))
}

// Local paths are stable across upgrades. A remote client never falls back
// to the local backup, even on its first request.
fn scoped_state_file(key: &str, peer: Option<&[u8; 32]>) -> String {
    let Some(peer) = peer else {
        return state_file(key);
    };
    let hash = Sha256::new()
        .chain_update(peer)
        .chain_update(key.as_bytes())
        .finalize();
    format!("remote-{hash:x}.json")
}

/// The name of the file of the state of a workspace: the SHA-256 of its key.
fn state_file(key: &str) -> String {
    format!("{:x}.json", Sha256::digest(key.as_bytes()))
}

/// The project of the entry `entry` of a workspace file in `folder`: its
/// real path, or, for a project that is gone, its path with no `.` and no
/// `..`.
fn entry_path(folder: &Path, entry: &str) -> Result<RealPath, PathBuf> {
    let path = entry_join(folder, entry);
    RealPath::resolve(&path).map_err(|_| plain(&path))
}

/// The path of the entry `entry` of a workspace file in `folder`, before any
/// lookup.
fn entry_join(folder: &Path, entry: &str) -> PathBuf {
    let path = Path::new(entry);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        folder.join(path)
    }
}

/// The text of a project in a workspace. A project that is gone keeps the
/// text of its path, which compares with no path
/// (`Engine::workspace_worktrees` resolves each project).
fn project_text(project: Result<RealPath, PathBuf>) -> String {
    project.map_or_else(|lost| display(&lost), |real| real.as_str().to_owned())
}

/// The workspace of one folder: the folder is its key and its one project.
pub(crate) fn folder_workspace(folder: &RealPath) -> Workspace {
    let key = folder.as_str().to_owned();
    let name = folder
        .as_path()
        .file_name()
        .map_or_else(|| key.clone(), |name| name.to_string_lossy().into_owned());
    Workspace {
        key: key.clone(),
        name,
        file: None,
        version: None,
        projects: vec![key],
        settings: WorkspaceSettings::default(),
        state: None,
    }
}

/// A path with no `.` and no `..`, for a project that is gone, whose path
/// cannot be canonical.
pub(crate) fn plain(path: &Path) -> PathBuf {
    let mut plain = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                plain.pop();
            }
            other => plain.push(other),
        }
    }
    plain
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_state_file_of_a_key_is_its_sha256() {
        assert_eq!(
            state_file("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.json"
        );
    }

    #[test]
    fn a_plain_path_has_no_dots() {
        assert_eq!(plain(Path::new("/a/b/../c/./d")), PathBuf::from("/a/c/d"));
    }
}
