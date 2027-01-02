//! The vvorkflow engine: it lists the projects of the projects root, and reads
//! the repositories, the worktrees, the folders, the files, and the git status
//! that a client asks for, and writes the files, inside the folders that the
//! user opened (core value 6).
//! Each method takes a request of `vvorkflow-protocol` and returns its value
//! or an [`EngineError`].

mod browse;
pub use browse::{Grant, MAX_FOLDERS};
pub mod copy;
mod entries;
mod file_lists;
mod files;
mod git;
pub mod input_trace;
mod locale;
pub mod locate;
mod lookup;
pub mod names;
pub mod paths;
pub use paths::RealPath;
pub mod process;
mod profiles;
pub use profiles::agents as agent_programs;
#[cfg(windows)]
pub use profiles::program_file;
mod quick_open;
mod search;
mod search_trace;
pub mod session;
mod sharing;
pub use sharing::{
    Admission, Handle, HiddenWorkspaces, SharingEntry, SharingList, SharingStatus, SystemVolumes,
    Volumes, same_workspace_key,
};
mod source_control;
pub mod terminal;
pub mod transfer;
pub mod watch;
mod workspaces;

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Instant;
use vvorkflow_protocol::locks;

use cap_std::ambient_authority;
use cap_std::fs::Dir;
use vvorkflow_protocol::{
    ChangedPath, CopySource, CreateDirectory, CreateProject, CreateSession, DeleteEntry,
    DirectoryEntry, Done, EngineError, EntryKind, ErrorCode, FileRange, FileText, FileVersion,
    Hello, ListDirectory, ListProfiles, ListProjects, ListSessions, OpenFolder, PROTOCOL_VERSION,
    Project, ReadCopyRange, ReadFile, ReadRange, ReadStatus, RenameEntry, Repository, Request,
    ResolveEntry, ResolvedEntry, Response, SearchMatch, SearchResult, SearchText, SessionInfo,
    SessionRef, ShowFile, TerminalProfile, Welcome, Worktree, WorktreeRef, WriteFile,
};

pub use files::TEXT_LIMIT;
pub use profiles::agents as detected_agents;
#[cfg(windows)]
pub use profiles::profiles as terminal_profiles;
pub use profiles::session_shell;
pub use workspaces::WorkspaceWatch;

use crate::session::Sessions;

/// A packaged PC preview must never discover a released engine, change its
/// grants or take over its workspace state. This is a build-time choice shared
/// by the app and its sidecar. Release builds always use the regular profile.
pub const PROFILE_DIR: &str =
    if cfg!(debug_assertions) && option_env!("VVORKFLOW_PC_PREVIEW").is_some() {
        "vvorkflow-preview"
    } else {
        "vvorkflow"
    };

/// The environment variable that names the projects root.
pub const ROOT_VARIABLE: &str = "VVORKFLOW_ROOT";

/// The projects root of this process: the folder in `VVORKFLOW_ROOT`, or
/// `~/vvorkflow`. See [`projects_root`].
pub fn projects_root_from_env() -> Result<PathBuf, EngineError> {
    projects_root(std::env::var_os(ROOT_VARIABLE), std::env::home_dir())
}

/// Finds the projects root, and checks it.
///
/// Returns the canonical path of `value` when it is set and not empty. Else
/// returns `vvorkflow` in `home`, and makes that folder when it does not
/// exist. Refuses (`failedPrecondition`) a value that is not an absolute path
/// to a folder, a missing home folder, a default root that is not a folder or
/// that the engine cannot make, and a root whose path is not UTF-8, because
/// the protocol sends paths as text.
pub fn projects_root(
    value: Option<OsString>,
    home: Option<PathBuf>,
) -> Result<PathBuf, EngineError> {
    let refused = |message: String| EngineError::failed(message);
    let path = match value.filter(|value| !value.is_empty()) {
        Some(value) => {
            let path = PathBuf::from(&value);
            if !path.is_absolute() {
                return Err(refused(format!(
                    "{ROOT_VARIABLE} is not an absolute path: {}.",
                    path.display()
                )));
            }
            path
        }
        None => {
            let home = home.ok_or_else(|| {
                refused(format!(
                    "The engine cannot find the home folder. Set {ROOT_VARIABLE}."
                ))
            })?;
            let path = home.join(PROFILE_DIR);
            match std::fs::create_dir(&path) {
                Ok(()) => {}
                Err(made) if made.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(made) => {
                    return Err(refused(format!(
                        "The engine cannot make {}: {made}.",
                        path.display()
                    )));
                }
            }
            path
        }
    };
    match path.canonicalize() {
        Ok(folder) if folder.is_dir() && folder.to_str().is_some() => Ok(folder),
        Ok(folder) if folder.is_dir() => Err(refused(format!(
            "The path of the projects root is not UTF-8: {}.",
            paths::external(&folder).display()
        ))),
        _ => Err(refused(format!(
            "The projects root {} is not a folder.",
            paths::external(&path).display()
        ))),
    }
}

/// A folder that a request can reach, as the engine keeps it between the
/// requests: with no handle, because Windows lets nobody rename or delete a
/// folder while a handle on it is open (`docs/conventions/engine.md`, rule 3).
struct Opened {
    /// The private folder of the engine, `.vvorkflow` in the projects root,
    /// relative to this root, when this root is the projects root or a
    /// folder that holds it.
    private: Option<PathBuf>,
    /// Other checkouts inside this one, relative to this root.
    nested: Vec<PathBuf>,
    path: RealPath,
    /// The folder that the user opened, which [`Opened::root`] finds again.
    identity: files::Entry,
    /// The Git directory and the common directory at open. Git commands
    /// stay bound to this repository and watches reuse the same locations.
    git: Option<(PathBuf, PathBuf)>,
}

impl Opened {
    /// The folder with its handle, for one request or one watch. Refuses a
    /// path that leads to another folder than the one that the user opened
    /// (`permissionDenied`), and a folder that is gone (`notFound`).
    fn root(self: &Arc<Self>) -> Result<Root, EngineError> {
        let dir = open_dir(self.path.as_path())?;
        if identity_of(&dir, &self.path)? != self.identity {
            return Err(EngineError::denied(format!(
                "{} is no longer the open folder.",
                self.path.for_external().display()
            )));
        }
        Ok(Root {
            opened: Arc::clone(self),
            dir,
        })
    }
}

/// An opened folder in use, which its handle holds until the request or the
/// watch ends. The engine reads through this handle, so a path that changes
/// later, for example to a symbolic link, cannot lead a read out of the
/// folder.
struct Root {
    opened: Arc<Opened>,
    dir: Dir,
}

impl std::ops::Deref for Root {
    type Target = Opened;

    fn deref(&self) -> &Opened {
        &self.opened
    }
}

fn is_private_folder(relative: &Path) -> bool {
    matches!(relative.components().next(), Some(Component::Normal(name)) if names::is_private(name))
}

/// Whether `path` is `base` or in it, with each name compared by
/// [`names::same`].
fn starts_with_any_case(path: &Path, base: &Path) -> bool {
    strip_prefix_any_case(path, base).is_some()
}

/// The part of `path` after `base`, with each name compared by
/// [`names::same`].
fn strip_prefix_any_case<'a>(path: &'a Path, base: &Path) -> Option<&'a Path> {
    let mut parts = path.components();
    let matches = base.components().all(|part| {
        parts
            .next()
            .is_some_and(|other| names::same(other.as_os_str(), part.as_os_str()))
    });
    matches.then_some(parts.as_path())
}

impl Root {
    fn private_path(&self, path: &Path) -> bool {
        self.private
            .as_ref()
            .is_some_and(|private| starts_with_any_case(path, private))
    }

    /// Whether the text of `path` is in the private folder or in a nested
    /// worktree, with each name compared by [`names::same`]. A check of an
    /// entry also compares the entries of the file system
    /// ([`Root::refuse_protected`]).
    fn in_nested_tree(&self, path: &Path) -> bool {
        self.private_path(path)
            || self
                .nested
                .iter()
                .any(|tree| starts_with_any_case(path, tree))
    }

    /// The folders that no request of this root reaches: the private folder
    /// first, when this root holds it, and then each nested worktree.
    fn protected(&self) -> Vec<&Path> {
        self.private
            .iter()
            .chain(&self.nested)
            .map(PathBuf::as_path)
            .collect()
    }

    /// The refusal of a path in the protected folder `index` of
    /// [`Root::protected`].
    fn refusal(&self, index: usize, shown: &str) -> EngineError {
        match &self.private {
            Some(private) if index == 0 => EngineError::denied(format!(
                "{shown} is in the protected folder {}.",
                private.to_string_lossy()
            )),
            _ => nested_refusal(),
        }
    }

    /// Refuses a path whose text is in a protected folder
    /// ([`Root::in_nested_tree`]).
    fn refuse_nested(&self, path: &Path) -> Result<(), EngineError> {
        if self.in_nested_tree(path) {
            return Err(nested_refusal());
        }
        Ok(())
    }

    /// Refuses a path in the private folder or in a nested worktree: by its
    /// text, and by the entries of the file system on its path after the
    /// links in the root ([`files::protected_folder`]), so another letter
    /// case, a name that the system reads as the same name, and a link or a
    /// junction into such a folder are refused too.
    fn refuse_protected(&self, path: &Path, shown: &str) -> Result<(), EngineError> {
        self.refuse_nested(path)?;
        if path.as_os_str().is_empty() {
            return Ok(());
        }
        match files::protected_folder(&self.dir, path, shown, &self.protected())? {
            Some(index) => Err(self.refusal(index, shown)),
            None => Ok(()),
        }
    }

    fn check_entry(&self, path: &Path, shown: &str) -> Result<(), EngineError> {
        self.refuse_protected(path, shown)?;
        files::refuse_git(&self.dir, path, shown)
    }

    /// Checks an entry that a request changes itself, as a rename or a
    /// delete does. Such a request never touches the target of a symbolic
    /// link, so a link is checked through its folder and its own name, also
    /// when its target is outside the worktree.
    fn check_entry_itself(&self, path: &Path, shown: &str) -> Result<(), EngineError> {
        let is_link = self
            .dir
            .symlink_metadata(path)
            .is_ok_and(|entry| entry.file_type().is_symlink());
        if !is_link {
            return self.check_entry(path, shown);
        }
        files::refuse_reserved_name(path, shown)?;
        self.refuse_nested(path)?;
        self.check_entry(path.parent().unwrap_or(Path::new("")), shown)
    }

    /// Whether a path that git names belongs to this worktree: no `.git`
    /// name, and not in the private folder or in a nested worktree.
    /// Whether a path that git lists is a file of the worktree for Quick
    /// Open and the search: not in a nested worktree, not git data, and not
    /// the private data of the projects root.
    fn lists_git_path(&self, path: &str) -> bool {
        self.shows_git_path(path) && !self.private_path(Path::new(path))
    }

    fn shows_git_path(&self, path: &str) -> bool {
        let path = Path::new(path);
        !self.in_nested_tree(path) && files::refuse_reserved_name(path, "").is_ok()
    }

    /// Refuses a path of a git request that a list of git leaves out.
    fn check_git_path(&self, shown: &str) -> Result<(), EngineError> {
        let path = files::file_path(shown)?;
        files::refuse_reserved_name(path, shown)?;
        self.refuse_nested(path)
    }

    /// Refuses a copy, a move or a delete of an entry that is in another
    /// worktree or in the private folder of the engine, or that holds one:
    /// by the text of the paths, and by the entry itself, which is compared
    /// with each folder on the way to a protected folder
    /// ([`files::holds_protected`]), so a folder in another letter case or
    /// under another name of the system is refused too. The caller also
    /// checks the entry with [`Root::check_entry`] or
    /// [`Root::check_entry_itself`].
    fn protect_worktrees(&self, path: &Path, shown: &str) -> Result<(), EngineError> {
        let protected = self.protected();
        let by_text = protected.iter().position(|folder| {
            starts_with_any_case(path, folder) || starts_with_any_case(folder, path)
        });
        let index = match by_text {
            Some(index) => Some(index),
            None => files::holds_protected(&self.dir, path, shown, &protected)?,
        };
        match index {
            Some(0) if self.private.is_some() => Err(EngineError::denied(
                "This entry contains or belongs to the private folder of the engine.",
            )),
            Some(_) => Err(EngineError::denied(
                "This entry contains or belongs to another worktree.",
            )),
            None => Ok(()),
        }
    }

    /// Refuses, for a remote request, an entry whose folder is not on a
    /// volume of this computer (`sharing.rs`): the folder of an entry that
    /// the request makes, moves or reads. A folder that is not there makes
    /// nothing, and the request then gives its own answer.
    fn check_folder_volume(&self, path: &Path, shown: &str) -> Result<(), EngineError> {
        if !sharing::remote_request(shown)? {
            return Ok(());
        }
        let folder = match path.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => self.dir.open_dir(parent),
            _ => self.dir.try_clone(),
        };
        match folder {
            Ok(folder) => sharing::check_volume(&folder, shown),
            Err(missing) if missing.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(failed) => Err(io_error(failed, shown)),
        }
    }
}

/// The engine of one machine. It keeps the projects root, and the roots that
/// requests can reach.
pub struct Engine {
    projects: Projects,
    roots: Mutex<BTreeMap<RealPath, Arc<Opened>>>,
    sessions: Arc<Sessions>,
    /// The watches of the worktrees.
    watches: watch::Watches,
    /// The lists of the files of the worktrees of git, which Quick Open and
    /// the search share.
    file_lists: Arc<file_lists::FileLists>,
    /// Held for each write of a file, and for the check and the open of each
    /// path of a file: so two writes cannot both pass the check of one file,
    /// and no request of a client changes an entry between the check of a
    /// path and its open. The readers of a search share it.
    changes: RwLock<()>,
    /// What remote clients reach (`sharing.rs`).
    sharing: sharing::Sharing,
    /// The worktrees whose commit runs: a commit runs outside the lock of the
    /// changes, and each other change of Git in its worktree waits for it
    /// (`source_control.rs`).
    commits: source_control::Commits,
    /// The journals of the states of the workspaces (`workspaces.rs`).
    journals: vvorkflow_protocol::journal::Journals,
}

/// The projects root, opened as a handle when the engine starts.
struct Projects {
    path: PathBuf,
    /// The path after its symbolic links, which the paths of the roots are
    /// in when they are in the projects root.
    canonical: RealPath,
    dir: Dir,
}

impl Engine {
    /// Canonical root for the server's device configuration boundary.
    pub fn canonical_projects_root(&self) -> &RealPath {
        &self.projects.canonical
    }

    /// Starts the engine on a projects root from [`projects_root`].
    ///
    /// Refuses a path that is not an absolute path to a folder that the engine
    /// can open.
    pub fn new(projects_root: &Path) -> Result<Engine, EngineError> {
        let _reach = crate::sharing::local();
        if !projects_root.is_absolute() {
            return Err(EngineError::invalid(format!(
                "{} is not an absolute path.",
                projects_root.display()
            )));
        }
        let canonical = resolved(projects_root, &projects_root.to_string_lossy())?;
        Ok(Engine {
            projects: Projects {
                dir: open_dir(projects_root)?,
                path: projects_root.to_path_buf(),
                canonical,
            },
            roots: Mutex::default(),
            sessions: Arc::default(),
            watches: watch::Watches::default(),
            file_lists: file_lists::FileLists::new(file_lists::IDLE),
            changes: RwLock::default(),
            sharing: sharing::Sharing::default(),
            commits: source_control::Commits::default(),
            journals: vvorkflow_protocol::journal::Journals::new(workspaces::MAX_STATE),
        })
        .inspect(Engine::refresh_sharing)
    }

    /// Refuses a request of a remote client that reaches a folder outside the
    /// projects root (`permissionDenied`; `docs/architecture.md`, "Remote
    /// access"): a folder to open, after its symbolic links, and an open
    /// worktree, with the path that the request uses. Leaves each request
    /// that reaches no folder.
    ///
    /// It checks a remote request, so it does not make this thread local: a
    /// check of the volumes in it refuses when the engine process did not
    /// admit the request first ([`Engine::admitted`]).
    pub fn refuse_outside_projects(&self, request: &Request) -> Result<(), EngineError> {
        self.refuse_outside_reach(request, browse::no_terminal())
    }

    /// [`Engine::refuse_outside_projects`] for a device with `grant`, which
    /// decides the reach of the folder picker (`browse.rs`).
    fn refuse_outside_reach(
        &self,
        request: &Request,
        grant: &dyn Grant,
    ) -> Result<(), EngineError> {
        let worktree = match request {
            Request::ResolveEntry(_) | Request::ResolveLoose(_) => {
                return Err(EngineError::denied("Only the local app can ask for a system path."));
            }
            // A tab of a remote window only reads a file outside the worktrees
            // (`docs/architecture/files.md`, "Files outside the worktrees").
            Request::WriteLoose(_) | Request::CreateLoose(_) => {
                return Err(EngineError::denied("Only the local app can change a file outside the open folders."));
            }
            Request::OpenFolder(open) => {
                return self
                    .remote_real(&absolute(&open.path)?, &open.path)
                    .map(drop);
            }
            Request::SearchFiles(files) => {
                for worktree in &files.worktrees {
                    self.shared_folder(worktree)?;
                }
                return Ok(());
            }
            Request::ReadDisplay(_) | Request::PublishDisplay(_) | Request::InvalidateDisplay(_) => {
                return Err(EngineError::denied("Local display only."));
            }
            Request::ListDirectory(ListDirectory { worktree, .. })
            | Request::TransferList(vvorkflow_protocol::TransferList { worktree, .. })
            | Request::TransferRead(vvorkflow_protocol::TransferRead { worktree, .. })
            | Request::TransferReadSmall(vvorkflow_protocol::TransferReadSmall { worktree, .. })
            | Request::TransferAbortRead(vvorkflow_protocol::TransferAbortRead { worktree, .. })
            | Request::TransferMkdir(vvorkflow_protocol::CreateDirectory { worktree, .. })
            | Request::TransferBegin(vvorkflow_protocol::TransferBegin { worktree, .. })
            | Request::TransferWrite(vvorkflow_protocol::TransferWrite { worktree, .. })
            | Request::TransferCommit(vvorkflow_protocol::TransferCommit { worktree, .. })
            | Request::TransferAbort(vvorkflow_protocol::TransferAbort { worktree, .. })
            | Request::TransferPutSmall(vvorkflow_protocol::TransferPutSmall { worktree, .. })
            | Request::GitState(WorktreeRef { worktree })
            | Request::GitHistory(vvorkflow_protocol::GitHistory { worktree, .. })
            | Request::GitCommitFiles(vvorkflow_protocol::GitCommitFiles { worktree, .. })
            | Request::GitSnapshot(vvorkflow_protocol::GitSnapshot { worktree, .. })
            | Request::GitUpdate(vvorkflow_protocol::GitUpdate { worktree, .. })
            | Request::GitPatch(vvorkflow_protocol::GitPatch { worktree, .. })
            | Request::GitBlame(vvorkflow_protocol::GitBlame { worktree, .. })
            | Request::ReadStatus(ReadStatus { worktree })
            | Request::ReadFile(ReadFile { worktree, .. })
            | Request::WriteFile(WriteFile { worktree, .. })
            | Request::ShowFile(ShowFile { worktree, .. })
            | Request::ReadRange(ReadRange { worktree, .. })
            | Request::ReadCopyRange(ReadCopyRange {
                source: CopySource::Entry { worktree, .. },
                ..
            })
            | Request::CreateDirectory(CreateDirectory { worktree, .. })
            | Request::CopyEntry(RenameEntry { worktree, .. })
            | Request::RenameEntry(RenameEntry { worktree, .. })
            | Request::DeleteEntry(DeleteEntry { worktree, .. })
            | Request::ReplaceMatches(vvorkflow_protocol::ReplaceMatches {
                search: SearchText { worktree, .. },
                ..
            })
            | Request::SearchText(SearchText { worktree, .. })
            | Request::WatchWorktree(vvorkflow_protocol::WatchWorktree { worktree,.. })
            | Request::UnwatchWorktree(WorktreeRef { worktree })
            | Request::CreateSession(CreateSession {
                worktree: Some(worktree),
                ..
            }) => worktree,
            // A folder of the folder picker has the reach of the browse of
            // the device, and the open of a device that may run terminals
            // can share it (`browse.rs`).
            Request::OpenWorkspace(open) if open.picked_folder_version.is_some() => {
                return self.picked_folder(open, Some(grant)).map(drop);
            }
            Request::OpenWorkspace(open) => return self.check_remote_workspace(&open.path),
            Request::SaveWorkspaceState(save) => return self.check_remote_workspace(&save.key),
            Request::ForgetWorkspace(forget) => return self.check_remote_workspace(&forget.key),
            Request::WriteWorkspace(write) => {
                let path = absolute(&write.path)?;
                // The text first: the engine looks up no path out of the reach.
                if !self.lexically_named(&path) {
                    return Err(not_shared(&write.path));
                }
                let file = match RealPath::resolve(&path) {
                    Ok(file) => file,
                    // A new workspace file, whose folder is in the reach.
                    Err(_) => {
                        let folder =
                            self.remote_real(path.parent().unwrap_or(&path), &write.path)?;
                        path.file_name()
                            .and_then(|name| folder.child(name.to_str()?))
                            .ok_or_else(|| not_shared(&write.path))?
                    }
                };
                self.check_remote_workspace_file(&file, &write.path)?;
                for project in &write.projects {
                    self.check_remote_project(project)?;
                }
                return Ok(());
            }
            // A browse checks its own reach, which the grant of the device
            // decides (`browse.rs`).
            Request::Hello(_)
            | Request::BrowseFolder(_)
            | Request::ListProjects(_)
            | Request::CreateProject(_)
            | Request::CreateSession(CreateSession { worktree: None, .. })
            | Request::ListSessions(_)
            | Request::ListProfiles(_)
            | Request::ListAgents(_)
            | Request::ReadAgentUsage(_)
            | Request::ReadMail(_)
            | Request::ReadMailHistory(_)
            | Request::ClearMailHistory(_)
            | Request::AttachSession(_)
            | Request::DetachSession(_)
            | Request::HideSession(_)
            | Request::WriteSession(_)
            | Request::StageImage(_)
            | Request::FinishImage(_)
            | Request::ClearSession(_)
            | Request::ResizeSession(_)
            | Request::KillSession(_)
            | Request::ResumeWorkspace(_)
            | Request::ListRecentWorkspaces(_)
            | Request::ReadLaunchPolicy(_)
            | Request::SetLaunchPolicy(_)
            | Request::SetAgentCommands(_)
            | Request::ReadAgentCatalog(_)
            // The connection checked the worktree when the search started.
            | Request::SearchMore(_)
            | Request::CancelSearch(_)
            | Request::Shutdown(_) => return Ok(()),
            // The engine checks the reach of the located path itself, and
            // tells nothing of a path out of it (`locate.rs`). A token of a
            // loose file holds only in that reach.
            Request::LocateEntry(_)
            | Request::OpenLoose(_)
            | Request::ReadLoose(_)
            | Request::CloseLoose(_)
            | Request::ReadCopyRange(ReadCopyRange {
                source: CopySource::Loose { .. },
                ..
            }) => return Ok(()),
            // The events of a workspace carry the paths of its worktrees.
            Request::WatchIde(watch) => {
                return match &watch.workspace {
                    Some(key) => self.check_remote_workspace(key),
                    None => Err(EngineError::denied("A remote client names the workspace that it watches.")),
                };
            }
        };
        self.shared_folder(worktree).map(drop)
    }

    fn shared_root(&self, worktree: &str) -> Result<Root, EngineError> {
        self.shared_folder(worktree)?.root()
    }

    /// The check of [`Engine::shared_root`], for a request that reads no
    /// entry of the folder.
    fn shared_folder(&self, worktree: &str) -> Result<Arc<Opened>, EngineError> {
        let opened = self.remote_folder(worktree)?;
        self.remote_project(&opened.path, worktree)?;
        Ok(opened)
    }

    /// The open folder of a worktree that a remote request names. A folder
    /// that is not open has the one answer of a path that is not shared,
    /// unless its text is in the reach.
    fn remote_folder(&self, worktree: &str) -> Result<Arc<Opened>, EngineError> {
        self.opened(worktree).map_err(|failed| {
            if absolute(worktree).is_ok_and(|path| self.lexically_reached(&path)) {
                failed
            } else {
                not_shared(worktree)
            }
        })
    }

    /// Refuses a workspace that a remote client may not name: one that the
    /// owner hid, and one outside the projects root that the owner did not
    /// share (`sharing.rs`). A workspace that is gone is `notFound` only
    /// where the part of its path that exists is in the reach.
    fn check_remote_workspace(&self, name: &str) -> Result<(), EngineError> {
        let path = absolute(name)?;
        // The text first: the engine looks up no path out of the reach.
        if !self.lexically_named(&path) {
            return Err(not_shared(name));
        }
        match RealPath::resolve(&path) {
            Ok(real) if self.shows_workspace(&real) => Ok(()),
            Ok(_) => Err(not_shared(name)),
            Err(failed) => Err(self.missing(&path, failed, name)),
        }
    }

    /// Refuses the workspace file of a remote write: a file that is there
    /// must be one that the client may name, and a new file goes only in the
    /// projects root.
    fn check_remote_workspace_file(&self, file: &RealPath, name: &str) -> Result<(), EngineError> {
        if !self.lexically_named(file.as_path()) {
            return Err(not_shared(name));
        }
        let allowed = match file.as_path().symlink_metadata() {
            Ok(_) => RealPath::resolve(file.as_path())
                .is_ok_and(|real| real == *file && self.shows_workspace(&real)),
            Err(_) => self.in_projects_root(file),
        };
        if allowed {
            Ok(())
        } else {
            Err(not_shared(name))
        }
    }

    /// Refuses a project of a workspace that a remote client cannot reach.
    /// A project in the reach is in it also when it is gone, as it is for
    /// the owner; a project out of it is not, whether or not it exists.
    fn check_remote_project(&self, project: &str) -> Result<(), EngineError> {
        match self.remote_real(&absolute(project)?, project) {
            Err(gone) if gone.code == ErrorCode::NotFound => Ok(()),
            checked => checked.map(drop),
        }
    }

    /// The path of a remote request after its symbolic links, when it is in
    /// the projects root. A path outside the root, also through a link, has
    /// one answer whether or not it exists (`permissionDenied`): the engine
    /// tells that a path is missing only when the part that exists is in the
    /// root.
    fn remote_real(&self, path: &Path, name: &str) -> Result<RealPath, EngineError> {
        // The text first: the engine looks up no path out of the reach.
        if !self.lexically_reached(path) {
            return Err(not_shared(name));
        }
        match RealPath::resolve(path) {
            Ok(real) => {
                self.remote_project(&real, name)?;
                Ok(real)
            }
            Err(failed) => Err(self.missing(path, failed, name)),
        }
    }

    /// The refusal of a path that does not resolve: the error of the system
    /// when the part of it that exists leads into the reach, and else the
    /// one answer of a path that is not shared, also for a link that leads
    /// nowhere ([`RealPath::resolve_nearest`]).
    fn missing(&self, path: &Path, failed: std::io::Error, name: &str) -> EngineError {
        let shared = RealPath::resolve_nearest(path).is_some_and(|real| self.reaches(&real));
        if shared {
            io_error(failed, name)
        } else {
            not_shared(name)
        }
    }

    /// Refuses a path that a remote client does not reach: the projects
    /// root, and the projects of the shared workspaces (`sharing.rs`). Some
    /// owners use a repository itself as the projects root.
    fn remote_project(&self, path: &RealPath, name: &str) -> Result<(), EngineError> {
        if self.reaches(path) {
            Ok(())
        } else {
            Err(not_shared(name))
        }
    }

    /// Route workspace requests under the identity that authenticated this
    /// connection. Older clients still use the engine to store their drafts.
    /// It is admitted now ([`Engine::handle_admitted`]).
    pub fn handle_remote(
        &self,
        request: Request,
        peer: &[u8; 32],
    ) -> Result<Response, EngineError> {
        self.handle_admitted(request, peer, self.admission())
    }

    /// Does a request of a remote client under `admission` (`sharing.rs`): a
    /// commit after a contraction fails, and so does the answer of a request
    /// that a contraction came during. The folder picker has the reach of a
    /// device with no terminal ([`Engine::handle_granted`]).
    pub fn handle_admitted(
        &self,
        request: Request,
        peer: &[u8; 32],
        admission: sharing::Admission,
    ) -> Result<Response, EngineError> {
        self.handle_granted(request, peer, admission, browse::no_terminal())
    }

    /// [`Engine::handle_admitted`] for a device with `grant`, which the
    /// engine process gives: it decides what the folder picker reaches and
    /// whether the open of a picked folder shares it (`browse.rs`).
    pub fn handle_granted(
        &self,
        request: Request,
        peer: &[u8; 32],
        admission: sharing::Admission,
        grant: &dyn Grant,
    ) -> Result<Response, EngineError> {
        self.admitted(admission, || {
            let response = self.handle_remote_admitted(request, peer, grant);
            self.check_admission()?;
            response
        })
    }

    fn handle_remote_admitted(
        &self,
        request: Request,
        peer: &[u8; 32],
        grant: &dyn Grant,
    ) -> Result<Response, EngineError> {
        self.refuse_outside_reach(&request, grant)?;
        match request {
            Request::OpenFolder(open) => self.open_remote_folder(open).map(Response::Repository),
            Request::BrowseFolder(browse) => self
                .browse_folder(&browse, Some(grant))
                .map(Response::FolderListing),
            Request::OpenWorkspace(open) if open.picked_folder_version.is_some() => self
                .open_picked_folder(open, Some(peer), Some(grant))
                .map(Response::Workspace),
            Request::ListRecentWorkspaces(list) => {
                let mut recent = self.list_recent_workspaces(list);
                recent.retain(|entry| {
                    entry.file.as_ref().is_none_or(|path| *path == entry.key)
                        && self.check_remote_workspace(&entry.key).is_ok()
                });
                // The drafts of a remote client stay on its own device.
                for entry in &mut recent {
                    entry.drafts = None;
                }
                Ok(Response::RecentWorkspaces(recent))
            }
            Request::OpenWorkspace(open) => self
                .open_scoped_workspace(open, Some(peer))
                .map(Response::Workspace),
            Request::WriteWorkspace(write) => self
                .write_scoped_workspace(write, Some(peer))
                .map(Response::Workspace),
            Request::SaveWorkspaceState(save) => {
                self.save_scoped_workspace_state(save, Some(peer))?;
                Ok(Response::Done(Done {}))
            }
            other => self.handle(other),
        }
    }

    /// The terminal sessions. A connection attaches, detaches, writes, and
    /// resizes through them, in its own order.
    pub fn sessions(&self) -> &Arc<Sessions> {
        &self.sessions
    }

    /// Does one request.
    ///
    /// Returns the value of its method, or the error of that method. Refuses
    /// `shutdown` and the requests of a connection to a session
    /// (`failedPrecondition`), which the engine process does itself.
    pub fn handle(&self, request: Request) -> Result<Response, EngineError> {
        let _reach = crate::sharing::local();
        Ok(match request {
            Request::Hello(hello) => Response::Welcome(self.hello(hello)?),
            Request::ListProjects(list) => Response::Projects(self.list_projects(list)?),
            Request::CreateProject(create) => Response::Project(self.create_project(create)?),
            Request::OpenFolder(open) => Response::Repository(self.open_folder(open)?),
            Request::BrowseFolder(browse) => {
                Response::FolderListing(self.browse_folder(&browse, None)?)
            }
            Request::ListDirectory(list) => Response::Entries(self.list_directory(list)?),
            Request::ResolveEntry(entry) => Response::Entry(self.resolve_entry(entry)?),
            Request::GitState(tree) => Response::Git(self.git_state(&tree.worktree)?),
            Request::GitUpdate(edit) => {
                self.git_update(edit)?;
                Response::Done(Done {})
            }
            Request::GitPatch(patch) => Response::Patch(self.git_patch(patch)?),
            Request::GitHistory(tree) => Response::History(self.git_history(tree)?),
            Request::GitCommitFiles(files) => Response::Files(self.git_commit_files(files)?),
            Request::GitSnapshot(snapshot) => Response::Text(self.git_snapshot(snapshot)?),
            Request::GitBlame(blame) => Response::Blame(self.git_blame(blame)?),
            Request::ReadStatus(read) => Response::Status(self.read_status(read)?),
            Request::CreateSession(create) => Response::Session(self.create_session(create)?),
            Request::ListSessions(list) => Response::Sessions(self.list_sessions(list)),
            Request::ListAgents(_) => Response::Agents(profiles::agents()),
            Request::ListProfiles(list) => Response::Profiles(self.list_profiles(list)),
            Request::KillSession(kill) => {
                self.kill_session(kill)?;
                Response::Done(Done {})
            }
            Request::ReadFile(read) => Response::Text(self.read_file(read)?),
            Request::WriteFile(write) => Response::Version(self.write_file(write)?),
            Request::ShowFile(show) => Response::Text(self.show_file(show)?),
            Request::ReadRange(read) => Response::Range(self.read_range(read)?),
            Request::ReplaceMatches(edit) => Response::Search(self.replace_matches(edit)?),
            Request::CreateDirectory(create) => {
                self.create_directory(create)?;
                Response::Done(Done {})
            }
            Request::CopyEntry(copy) => {
                self.copy_entry(copy)?;
                Response::Done(Done {})
            }
            Request::RenameEntry(rename) => {
                self.rename_entry(rename)?;
                Response::Done(Done {})
            }
            Request::DeleteEntry(delete) => {
                self.delete_entry(delete)?;
                Response::Done(Done {})
            }
            Request::OpenWorkspace(open) => Response::Workspace(self.open_workspace(open)?),
            Request::WriteWorkspace(write) => Response::Workspace(self.write_workspace(write)?),
            Request::ListRecentWorkspaces(list) => {
                Response::RecentWorkspaces(self.list_recent_workspaces(list))
            }
            Request::SaveWorkspaceState(save) => {
                self.save_workspace_state(save)?;
                Response::Done(Done {})
            }
            // The engine process checks the terminals of the earlier engines
            // and the workbenches first.
            Request::Shutdown(_)
            | Request::ResumeWorkspace(_)
            | Request::ReadDisplay(_)
            | Request::PublishDisplay(_)
            | Request::InvalidateDisplay(_)
            | Request::ForgetWorkspace(_)
            | Request::WatchWorktree(_)
            | Request::UnwatchWorktree(_)
            | Request::ReadAgentUsage(_)
            | Request::ReadMail(_)
            | Request::ReadMailHistory(_)
            | Request::ClearMailHistory(_)
            | Request::AttachSession(_)
            | Request::DetachSession(_)
            | Request::HideSession(_)
            | Request::WriteSession(_)
            | Request::StageImage(_)
            | Request::FinishImage(_)
            | Request::ClearSession(_)
            | Request::ResizeSession(_)
            | Request::ReadLaunchPolicy(_)
            | Request::SetLaunchPolicy(_)
            | Request::SetAgentCommands(_)
            | Request::ReadAgentCatalog(_)
            | Request::WatchIde(_)
            | Request::SearchFiles(_)
            | Request::SearchText(_)
            | Request::SearchMore(_)
            | Request::CancelSearch(_)
            // The connection keeps the tokens of the loose files.
            | Request::LocateEntry(_)
            | Request::ResolveLoose(_)
            | Request::OpenLoose(_)
            | Request::CloseLoose(_)
            | Request::ReadLoose(_)
            | Request::WriteLoose(_)
            | Request::CreateLoose(_)
            | Request::TransferList(_)
            | Request::TransferRead(_)
            | Request::TransferReadSmall(_)
            | Request::TransferAbortRead(_)
            | Request::TransferMkdir(_)
            | Request::TransferBegin(_)
            | Request::TransferWrite(_)
            | Request::TransferCommit(_)
            | Request::TransferAbort(_)
            | Request::TransferPutSmall(_)
            | Request::ReadCopyRange(_) => {
                return Err(EngineError::failed("Only the engine process does this request."));
            }
        })
    }

    /// Starts a terminal session in an open worktree, or in the projects root,
    /// with the shell of the named profile, or of the default profile.
    ///
    /// Returns the session. Refuses a worktree that is not open
    /// (`permissionDenied`), a path that no longer leads to the opened
    /// folder (`permissionDenied`), a profile name that the engine does not
    /// have (`invalidArgument`), no name when the operating system names no
    /// shell for the user (`failedPrecondition`), and each refusal of
    /// [`Sessions::create`].
    pub fn create_session(&self, request: CreateSession) -> Result<SessionInfo, EngineError> {
        let _reach = crate::sharing::local();
        let folder = match &request.worktree {
            Some(worktree) => {
                let root = self.root(worktree)?;
                if !same_folder(&root.dir, root.path.as_path()) {
                    return Err(EngineError::denied(format!(
                        "{} is no longer the open folder.",
                        root.path.for_external().display()
                    )));
                }
                root.path.as_path().to_path_buf()
            }
            None => {
                if !same_folder(&self.projects.dir, &self.projects.path) {
                    return Err(EngineError::denied(format!(
                        "{} is no longer the projects root.",
                        paths::external(&self.projects.path).display()
                    )));
                }
                self.projects.path.clone()
            }
        };
        let mut found = profiles::profiles().into_iter();
        let profile = match &request.profile {
            None => found.find(|profile| profile.default).ok_or_else(|| {
                EngineError::failed(
                    "The computer names no shell for the user: pick a terminal profile.",
                )
            })?,
            Some(name) => found.find(|profile| &profile.name == name).ok_or_else(|| {
                EngineError::invalid(format!("The engine has no terminal profile named {name}."))
            })?,
        };
        let info = self.sessions.create(
            &folder,
            request.columns,
            request.rows,
            &profile,
            request.workspace.clone(),
        )?;
        Ok(session_info(info))
    }

    /// Lists the terminal profiles of this computer, read now, with the
    /// default profile first when the operating system names one.
    pub fn list_profiles(&self, _request: ListProfiles) -> Vec<TerminalProfile> {
        let _reach = crate::sharing::local();
        profiles::profiles()
    }

    /// Lists the terminal sessions, in the order of their start.
    pub fn list_sessions(&self, _request: ListSessions) -> Vec<SessionInfo> {
        let _reach = crate::sharing::local();
        self.sessions.list().into_iter().map(session_info).collect()
    }

    /// Ends a session as the close of a terminal window does.
    ///
    /// Refuses a session that does not exist (`notFound`).
    pub fn kill_session(&self, request: SessionRef) -> Result<(), EngineError> {
        let _reach = crate::sharing::local();
        self.sessions.get(&request.session)?.kill();
        Ok(())
    }

    /// Checks the protocol version of a client.
    ///
    /// Returns the version and the projects root. Refuses a client of another
    /// protocol version (`failedPrecondition`) with both versions and the side
    /// that is behind.
    pub fn hello(&self, request: Hello) -> Result<Welcome, EngineError> {
        let _reach = crate::sharing::local();
        if request.protocol != PROTOCOL_VERSION {
            let older = if request.protocol < PROTOCOL_VERSION {
                "client"
            } else {
                "engine"
            };
            return Err(EngineError::failed(format!(
                "The protocols differ: client {}, engine {PROTOCOL_VERSION}. Update the {older}.",
                request.protocol
            )));
        }
        Ok(Welcome {
            engine_version: None,
            build_label: None,
            permissions: None,
            protocol: PROTOCOL_VERSION,
            root: display(&self.projects.path),
        })
    }

    /// Lists the projects: the folders directly in the projects root, in name
    /// order.
    ///
    /// Leaves out the files, the names that start with `.` or that are not
    /// UTF-8, and the symbolic links that lead out of the root. Fails when the engine cannot read the
    /// root (`notFound` or `failedPrecondition`).
    pub fn list_projects(&self, _request: ListProjects) -> Result<Vec<Project>, EngineError> {
        let _reach = crate::sharing::local();
        let root = &self.projects;
        let entries = root
            .dir
            .entries()
            .map_err(|error| io_error(error, &display(&root.path)))?;
        let mut list: Vec<Project> = entries
            .filter_map(Result::ok)
            // A name that is not UTF-8 has no exact text in the protocol.
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| !name.starts_with('.'))
            // The handle does not follow a link out of the root.
            .filter(|name| root.dir.metadata(name).is_ok_and(|data| data.is_dir()))
            .map(|name| Project {
                git: root
                    .dir
                    .symlink_metadata(Path::new(&name).join(".git"))
                    .is_ok(),
                path: display(&root.path.as_path().join(&name)),
                name,
            })
            .collect();
        list.sort_by_key(|project| project.name.to_lowercase());
        Ok(list)
    }

    /// Makes a project: a new, empty folder directly in the projects root.
    ///
    /// Returns the project, which `project.list` then also lists. Refuses a
    /// name that is not one plain name, that starts with a dot, or that a
    /// system does not accept as a file name (`invalidArgument`), and a name
    /// that is in the root already (`failedPrecondition`). Fails when the
    /// path of the root no longer leads to the folder that the engine opened,
    /// or when the engine cannot write in the root (`failedPrecondition`).
    pub fn create_project(&self, request: CreateProject) -> Result<Project, EngineError> {
        let _reach = crate::sharing::local();
        let name = project_name(&request.name)?;
        let root = &self.projects;
        // The answer gives the path of the project, which `folder.open`
        // takes: it is the new folder only while the path of the root leads
        // to the handle.
        if !same_folder(&root.dir, root.path.as_path()) {
            return Err(EngineError::failed(format!(
                "{} is no longer the projects root.",
                paths::external(&root.path).display()
            )));
        }
        // A remote request that a contraction came after makes nothing.
        let _changes = self.changes()?;
        // The handle makes the folder in the root that the engine opened at
        // start, also when its path changes in this moment.
        match root.dir.create_dir(name) {
            Ok(()) => {}
            Err(made) if made.kind() == std::io::ErrorKind::AlreadyExists => {
                return Err(EngineError::failed(format!(
                    "{name} is in the projects root already."
                )));
            }
            Err(made) => {
                return Err(EngineError::failed(format!(
                    "The engine cannot make {name} in the projects root: {made}."
                )));
            }
        }
        Ok(Project {
            name: name.to_owned(),
            path: display(&root.path.as_path().join(name)),
            git: false,
        })
    }

    /// Opens a folder and the admitted worktrees of its repository.
    ///
    /// Returns the repository with its worktrees, where the worktree that
    /// holds the folder is current. A folder that is not in a git repository,
    /// or a machine without git, gives one plain worktree with `git: false`.
    /// Refuses a relative path (`invalidArgument`) and a path that is not a
    /// folder (`notFound`).
    pub fn open_folder(&self, request: OpenFolder) -> Result<Repository, EngineError> {
        let _reach = crate::sharing::local();
        self.open_scoped_folder(request, false)
    }

    /// A remote connection must never see a linked path outside the projects root.
    /// Run it under the admission of the request ([`Engine::admitted`]): it
    /// does not make this thread local, and the check of the volume of the
    /// folder refuses on a thread with no reach.
    pub fn open_remote_folder(&self, request: OpenFolder) -> Result<Repository, EngineError> {
        self.open_scoped_folder(request, true)
    }

    fn open_scoped_folder(
        &self,
        request: OpenFolder,
        remote: bool,
    ) -> Result<Repository, EngineError> {
        let path = absolute(&request.path)?;
        let folder = resolved(&path, &request.path)?;
        if !folder.as_path().is_dir() {
            return Err(EngineError::not_found(format!(
                "{} is not a folder.",
                paths::shown(&request.path)
            )));
        }
        files::refuse_reserved_name(folder.as_path(), &request.path)?;
        if remote {
            self.remote_project(&folder, &request.path)?;
            // The volume of the folder before git reads it.
            sharing::check_folder(folder.as_path(), &request.path)?;
        }
        let (repository, roots) = match git::toplevel(folder.as_path()) {
            Some(top) => {
                if remote {
                    self.remote_project(&top, &request.path)?;
                }
                files::refuse_reserved_name(top.as_path(), &request.path)?;
                let git_dir = git::git_dir(top.as_path())?;
                let common = git::common_dir(&git_dir, top.as_path())?;
                let entries = git::worktrees::discover(&top, git_dir, &common, |path| {
                    !self.lexically_private(path) && (!remote || self.lexically_reached(path))
                });
                let mut repository = Repository {
                    repository_id: Some(files::version(common.as_os_str().as_encoded_bytes())),
                    name: name_of(top.as_path()),
                    git: true,
                    worktrees: Vec::new(),
                };
                let mut registered = Vec::new();
                let mut roots = Vec::new();
                for checkout in entries {
                    let path = &checkout.path;
                    if (*path != top && self.lexically_private(path.as_path()))
                        || (remote && self.remote_project(path, &request.path).is_err())
                    {
                        continue;
                    }
                    registered.push(path.clone());
                    if roots.last().is_some_and(|root: &Opened| root.path == *path) {
                        continue;
                    }
                    let (dir, branch) = match checkout.open() {
                        Ok(open) => open,
                        Err(error) if *path == top => return Err(error),
                        Err(_) => continue,
                    };
                    if checkout.main {
                        repository.name = name_of(path.as_path());
                    }
                    repository.worktrees.push(Worktree {
                        current: *path == top,
                        main: checkout.main,
                        path: path.as_str().to_owned(),
                        branch,
                    });
                    roots.push(Opened {
                        private: self.private_in(path),
                        identity: identity_of(&dir, path)?,
                        git: Some((checkout.git_dir, common.clone())),
                        path: checkout.path,
                        nested: Vec::new(),
                    });
                }
                for root in &mut roots {
                    root.nested = registered
                        .iter()
                        .filter_map(|tree| tree.relative_to(&root.path))
                        .filter(|path| !path.as_os_str().is_empty())
                        .map(Path::to_owned)
                        .collect();
                }
                (repository, roots)
            }
            None => {
                let dir = open_dir(folder.as_path())?;
                sharing::check_volume(&dir, &request.path)?;
                let root = Opened {
                    private: self.private_in(&folder),
                    nested: Vec::new(),
                    identity: identity_of(&dir, &folder)?,
                    git: None,
                    path: folder.clone(),
                };
                let repository = Repository {
                    repository_id: None,
                    name: name_of(folder.as_path()),
                    git: false,
                    worktrees: vec![Worktree {
                        path: folder.as_str().to_owned(),
                        branch: None,
                        current: true,
                        main: false,
                    }],
                };
                (repository, vec![root])
            }
        };
        let mut known = locks::lock(&self.roots);
        for root in roots {
            known.insert(root.path.clone(), Arc::new(root));
        }
        Ok(repository)
    }

    /// Lists one folder of an opened worktree: the folders first, then the
    /// files, each in name order. Each `.git` entry is left out.
    ///
    /// Refuses a worktree that is not open, and a path that leaves it, also
    /// through a symbolic link, or that reaches git data, the private folder,
    /// or a nested worktree (`permissionDenied`); a path with `..` or with a
    /// root (`invalidArgument`); and a folder that does not exist
    /// (`notFound`).
    pub fn list_directory(
        &self,
        request: ListDirectory,
    ) -> Result<Vec<DirectoryEntry>, EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let relative = plain_relative(&request.path)?;
        let folder = {
            let _changes = self.changes()?;
            root.check_entry(relative, &request.path)?;
            if relative.as_os_str().is_empty() {
                root.dir.try_clone()
            } else {
                root.dir.open_dir(relative)
            }
            .map_err(|error| io_error(error, &request.path))?
        };
        sharing::check_volume(&folder, &request.path)?;
        let entries = folder
            .entries()
            .map_err(|error| io_error(error, &request.path))?;
        let mut list: Vec<DirectoryEntry> = entries
            .filter_map(Result::ok)
            // A name that is not UTF-8 has no exact text in the protocol.
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| {
                !names::is_git(name.as_ref())
                    && !names::is_copy_stage(name.as_ref())
                    && !root.in_nested_tree(&relative.join(name))
            })
            .map(|name| {
                // A link to a folder in the root opens as a folder, also when
                // it leads up and back down, as `src/link -> ../shared`. The
                // root handle does not follow a link out of the root.
                let is_folder = root
                    .dir
                    .metadata(relative.join(&name))
                    .is_ok_and(|metadata| metadata.is_dir());
                DirectoryEntry {
                    name,
                    kind: if is_folder {
                        EntryKind::Folder
                    } else {
                        EntryKind::File
                    },
                }
            })
            .collect();
        list.sort_by(|a, b| {
            (a.kind != EntryKind::Folder, a.name.to_lowercase())
                .cmp(&(b.kind != EntryKind::Folder, b.name.to_lowercase()))
        });
        Ok(list)
    }

    /// Checks an entry through the handle of an open worktree. The desktop
    /// gets a system path, never a command to run.
    pub fn resolve_entry(&self, request: ResolveEntry) -> Result<ResolvedEntry, EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let _changes = self.changes()?;
        let shown = &request.path;
        let (path, kind) = if shown.is_empty() {
            (root.path.as_path().to_path_buf(), EntryKind::Folder)
        } else {
            let path = files::file_path(shown)?;
            root.check_entry(path, shown)?;
            let relative = root
                .dir
                .canonicalize(path)
                .map_err(|err| io_error(err, shown))?;
            let meta = root
                .dir
                .metadata(path)
                .map_err(|err| io_error(err, shown))?;
            let kind = if meta.is_file() {
                EntryKind::File
            } else if meta.is_dir() {
                EntryKind::Folder
            } else {
                return Err(EngineError::invalid(format!(
                    "{shown} is not a file or folder."
                )));
            };
            (root.path.as_path().join(relative), kind)
        };
        if !same_folder(&root.dir, root.path.as_path()) {
            return Err(EngineError::denied(format!(
                "{} is no longer the open folder.",
                root.path.for_external().display()
            )));
        }
        let path = path
            .into_os_string()
            .into_string()
            .map_err(|_| EngineError::invalid("The path is not UTF-8."))?;
        Ok(ResolvedEntry { path, kind })
    }

    /// Reads the git status of an opened worktree: each changed, untracked,
    /// conflicted, or ignored path. Git reports an untracked or an ignored
    /// folder as one path that ends with `/`, so the list stays short also for
    /// a large ignored folder.
    ///
    /// Returns no paths for a plain folder. Refuses a worktree that is not
    /// open, or whose path is no longer the folder that was opened
    /// (`permissionDenied`), and fails when git fails, for example when the
    /// git directory is gone (`failedPrecondition`).
    pub fn read_status(&self, request: ReadStatus) -> Result<Vec<ChangedPath>, EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let Some((git_dir, _)) = &root.git else {
            return Ok(Vec::new());
        };
        // Git takes a path, not the handle: check that the path is still the
        // opened folder just before git runs.
        if !same_folder(&root.dir, root.path.as_path()) {
            return Err(EngineError::denied(format!(
                "{} is no longer the open folder.",
                root.path.for_external().display()
            )));
        }
        let mut changed = git::status(git_dir, root.path.as_path())?;
        changed.retain(|change| root.shows_git_path(&change.path));
        Ok(changed)
    }

    /// The best files of the opened worktrees for the text of Quick Open,
    /// at most 100, the best first ([`quick_open::best`], then
    /// [`quick_open::merge`]), from the files of the search, with no limit of
    /// files. Refuses a text of more than 1,000 characters
    /// (`invalidArgument`), and a worktree that is not open
    /// (`permissionDenied`); stops when `stop` is set (`failedPrecondition`).
    pub fn search_files(
        &self,
        request: &vvorkflow_protocol::SearchFiles,
        stop: &AtomicBool,
    ) -> Result<vvorkflow_protocol::FileMatches, EngineError> {
        let _reach = crate::sharing::local();
        if request.query.chars().count() > 1_000 {
            return Err(EngineError::invalid(
                "The text of Quick Open has at most 1,000 characters.",
            ));
        }
        let needle = quick_open::needle(&request.query);
        let mut lists = Vec::with_capacity(request.worktrees.len());
        for worktree in &request.worktrees {
            // A newer text lists no more worktrees.
            if stop.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
            lists.push(self.best_files(worktree, &needle, stop)?);
        }
        if stop.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(EngineError::failed(
                "A newer text of Quick Open replaced this one.",
            ));
        }
        Ok(vvorkflow_protocol::FileMatches {
            files: quick_open::merge(lists),
        })
    }

    /// The best files of one worktree for Quick Open. Git also lists files
    /// that are gone, links and submodules: the engine checks only the best
    /// files, through the handle of the root, and a file that is not a
    /// regular file gives its place to the next one.
    fn best_files(
        &self,
        worktree: &str,
        needle: &str,
        stop: &AtomicBool,
    ) -> Result<Vec<vvorkflow_protocol::FileMatch>, EngineError> {
        let root = self.root(worktree)?;
        let shown = quick_open::SHOWN;
        let Some((git_dir, _)) = &root.git else {
            // A plain folder gives only regular files.
            let paths = self.candidates(&root, &SearchText::default(), stop)?;
            return Ok(quick_open::best(needle, worktree, paths, shown, stop));
        };
        let Some(list) = self.git_files(&root, git_dir, false, stop)? else {
            return Ok(Vec::new());
        };
        let mut left_out = std::collections::HashSet::<String>::new();
        loop {
            let rest = list
                .iter()
                .filter(|path| root.lists_git_path(path) && !left_out.contains(*path));
            let found = quick_open::best(needle, worktree, rest, shown, stop);
            let before = left_out.len();
            for file in &found {
                let regular = files::file_path(&file.path).is_ok_and(|path| {
                    root.dir
                        .symlink_metadata(path)
                        .is_ok_and(|metadata| metadata.is_file())
                        && root.check_folder_volume(path, &file.path).is_ok()
                });
                if !regular {
                    left_out.insert(file.path.clone());
                }
            }
            if left_out.len() == before {
                return Ok(found);
            }
        }
    }

    /// The files of a worktree for the search, in a fixed order: those that
    /// git lists, or the files of a plain folder as it walks them, without
    /// the private data of the projects root. A listed file of git can be
    /// gone or a link; each user checks the file. The list ends when `stop`
    /// is set.
    fn candidates<'a>(
        &self,
        root: &'a Root,
        options: &SearchText,
        stop: &'a AtomicBool,
    ) -> Result<Box<dyn Iterator<Item = String> + Send + 'a>, EngineError> {
        let filter = search::Filter::new(options)?;
        let Some((git_dir, _)) = &root.git else {
            let paths = search::PlainFiles::new(&root.dir, filter, stop);
            return Ok(Box::new(
                paths.filter(|shown| !root.private_path(Path::new(shown))),
            ));
        };
        let Some(list) = self.git_files(root, git_dir, options.include_ignored, stop)? else {
            return Ok(Box::new(std::iter::empty()));
        };
        Ok(Box::new(file_lists::ListPaths::new(list).filter(
            move |name| root.lists_git_path(name) && filter.accepts(name),
        )))
    }

    /// The files that git lists for a worktree, from the list that the
    /// engine keeps while it watches the worktree ([`file_lists`]), or none
    /// when `stop` is set before the list is there.
    fn git_files(
        &self,
        root: &Root,
        git_dir: &Path,
        include_ignored: bool,
        stop: &AtomicBool,
    ) -> Result<Option<Arc<file_lists::FileList>>, EngineError> {
        // Git takes a path, not the handle: check that the path is still the
        // opened folder just before git runs.
        if !same_folder(&root.dir, root.path.as_path()) {
            return Err(EngineError::denied(format!(
                "{} is no longer the open folder.",
                root.path.for_external().display()
            )));
        }
        // The watch leaves out the ignored files, so only a list without
        // them stays current with it.
        let name = root.path.as_str().to_owned();
        let (key, generation) = if include_ignored {
            (format!("{name}\0ignored"), None)
        } else {
            match self.watches.listing_generation(&name) {
                Some(generation) => (name, Some(generation)),
                // A late unguarded request must not replace the list of a
                // watch that started after the generation check.
                None => (format!("{name}\0unwatched"), None),
            }
        };
        let (git_dir, worktree) = (git_dir.to_path_buf(), root.path.as_path().to_path_buf());
        let result = self.file_lists.get(&key, generation, stop, move |process| {
            git::file_list(&git_dir, &worktree, include_ignored, process)
        });
        // The last watcher can leave between the generation and the build.
        if generation.is_some() {
            self.release_list(&key);
        }
        result
    }

    /// Finds a text in the files of an opened worktree (`docs/architecture.md`,
    /// "Tools", "Search"): for a worktree of git, the files that git does not
    /// ignore; for a plain folder, each file but the `.git` entry. It reads
    /// the files on a few threads, each file through the handle of the root,
    /// follows no symbolic link, and leaves out a binary file and a file of
    /// more than 1 MiB.
    ///
    /// Gives the matches of each file to `found`, in the order of the files,
    /// and returns whether it stopped before the end: after 2,000 matches,
    /// or when `stop` is set. Refuses a query that is empty, longer than
    /// 1,000 characters, or not a valid expression (`invalidArgument`), and a
    /// worktree that is not open (`permissionDenied`).
    pub fn search_text(
        &self,
        request: &SearchText,
        stop: &AtomicBool,
        mut found: impl FnMut(Vec<SearchMatch>),
    ) -> Result<bool, EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let matcher = search::matcher(request)?;
        // The times of its parts, only for the performance baseline.
        let (times, started) = (search_trace::SearchTimes::new(), Instant::now());
        let paths = times.time(search_trace::Part::List, || {
            self.candidates(&root, request, stop)
        })?;
        let dir = &root.dir;
        let (mut room, mut full) = (search::MATCH_LIMIT, false);
        search::in_order(
            paths,
            stop,
            || {
                // Each reader checks each folder once for the whole search.
                let mut checks = files::GitChecks::new(dir);
                let times = &times;
                move |shown: &str| {
                    let path = files::file_path(shown).ok()?;
                    let file = {
                        let _reads = self.reads();
                        times.time(search_trace::Part::Open, || checks.open(path, shown))
                    };
                    let text = file.and_then(|file| {
                        times.time(search_trace::Part::Read, || search::text_of(file))
                    });
                    times.count(text.is_some());
                    text
                }
            },
            |shown, text| {
                let mut matches = Vec::new();
                full = times.time(search_trace::Part::Match, || {
                    search::find(&matcher, &shown, &text, &mut matches, room)
                });
                room -= matches.len();
                if !matches.is_empty() {
                    found(matches);
                }
                !full
            },
        );
        let stopped = stop.load(std::sync::atomic::Ordering::Relaxed);
        times.finish(search::reader_count(), started.elapsed(), stopped);
        Ok(full || stopped)
    }

    /// Replaces the matches of a search in one file, or one of them, and
    /// answers the matches of the written text, which the engine finds in
    /// memory with no new walk of the worktree.
    pub fn replace_matches(
        &self,
        edit: vvorkflow_protocol::ReplaceMatches,
    ) -> Result<SearchResult, EngineError> {
        let _reach = crate::sharing::local();
        let worktree = &edit.search.worktree;
        if !search::Filter::new(&edit.search)?.accepts(&edit.path) {
            return Err(EngineError::invalid("The file is outside the search."));
        }
        let original = self.read_file(ReadFile {
            worktree: worktree.clone(),
            path: edit.path.clone(),
        })?;
        if original.version != edit.expected {
            return Err(EngineError::conflict(format!(
                "{} changed since the search.",
                edit.path
            )));
        }
        let text = search::replace(&edit, &original.text)?;
        let mut matches = Vec::new();
        let truncated = search::find(
            &search::matcher(&edit.search)?,
            &edit.path,
            &text,
            &mut matches,
            search::MATCH_LIMIT,
        );
        self.write_file(WriteFile {
            worktree: worktree.clone(),
            path: edit.path,
            text,
            expected: Some(edit.expected),
        })?;
        Ok(SearchResult {
            search: 0,
            matches,
            done: true,
            truncated,
        })
    }

    /// Reads the text of a file of an opened worktree, and its version.
    ///
    /// Returns the bytes as UTF-8, with nothing changed. Refuses a worktree
    /// that is not open, a path that leaves it, and the `.git` entry and each
    /// path in it (`permissionDenied`); a path that is not a plain relative
    /// path of a file, and an entry that is not a regular file
    /// (`invalidArgument`); a path that does not exist (`notFound`); a file
    /// that is not UTF-8 or that has a NUL byte (`notText`); and a file of
    /// more than 4 MiB (`tooLarge`), which it does not read past the limit.
    pub fn read_file(&self, request: ReadFile) -> Result<FileText, EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let shown = &request.path;
        let path = files::file_path(shown)?;
        let mut file = {
            let _changes = self.changes()?;
            root.check_entry(path, shown)?;
            files::open_file(&root.dir, path, shown, false)?
        };
        let bytes = files::read_limited(&mut file, shown)?;
        let version = files::version(&bytes);
        Ok(FileText {
            text: files::text(bytes, shown)?,
            version,
        })
    }

    /// Writes the text of a file of an opened worktree, into the file that is
    /// there, and syncs it to the disk.
    ///
    /// With `expected`, writes only when the file has that version; with
    /// none, makes a new file. Returns the new version. Refuses a file with
    /// another version, a file that is gone, and a name that is there for a
    /// new file (`conflict`); a text of more than 4 MiB (`tooLarge`); a file
    /// with more than one name (`permissionDenied`); and each path that
    /// [`Engine::read_file`] refuses. A refused write changes nothing.
    pub fn write_file(&self, request: WriteFile) -> Result<FileVersion, EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let shown = &request.path;
        let path = files::file_path(shown)?;
        let text = request.text.as_bytes();
        if text.len() > TEXT_LIMIT {
            return Err(files::too_large("The text"));
        }
        root.check_folder_volume(path, shown)?;
        let _changes = self.changes()?;
        // Again under the lock: a folder can change in between.
        root.check_folder_volume(path, shown)?;
        root.check_entry(path, shown)?;
        match &request.expected {
            Some(expected) => {
                let mut file = match files::open_file(&root.dir, path, shown, true) {
                    Err(gone) if gone.code == ErrorCode::NotFound => {
                        return Err(EngineError::conflict(format!(
                            "{shown} is gone since the app read it."
                        )));
                    }
                    opened => opened?,
                };
                files::write_over(&mut file, text, expected, shown)?;
            }
            None => files::write_new(&root.dir, path, text, shown)?,
        }
        Ok(FileVersion {
            version: files::version(text),
        })
    }

    /// Reads the text of a file in the commit `HEAD` of an opened worktree,
    /// and its version, for the diff: the bytes of git, with no filter.
    ///
    /// Refuses a file that is not in that commit, a repository with no
    /// commit, and a plain folder (`notFound`); a path with a `.git` name, and
    /// a worktree whose path is no longer the folder that was opened
    /// (`permissionDenied`); and has the other limits and errors of
    /// [`Engine::read_file`].
    pub fn show_file(&self, request: ShowFile) -> Result<FileText, EngineError> {
        let _reach = crate::sharing::local();
        self.git_text(&request.worktree, &request.path, "HEAD")
    }

    fn git_text(
        &self,
        worktree: &str,
        shown: &str,
        revision: &str,
    ) -> Result<FileText, EngineError> {
        let root = self.root(worktree)?;
        root.check_git_path(shown)?;
        let Some((git_dir, _)) = &root.git else {
            return Err(EngineError::not_found(format!(
                "{} is not in a git repository.",
                root.path.for_external().display()
            )));
        };
        if !same_folder(&root.dir, root.path.as_path()) {
            return Err(EngineError::denied(format!(
                "{} is no longer the open folder.",
                root.path.for_external().display()
            )));
        }
        let bytes = git::show(git_dir, root.path.as_path(), revision, shown, TEXT_LIMIT)?;
        let version = files::version(&bytes);
        Ok(FileText {
            text: files::text(bytes, shown)?,
            version,
        })
    }

    /// Reads a part of a regular file of an opened worktree, of each size,
    /// with the size of the file and its revision.
    ///
    /// Returns at most `length` bytes from `offset`, in Base64. Refuses an
    /// offset after the size or over 2^53 − 1, and a length over 1 MiB
    /// (`invalidArgument`); a file that is not at the `revision` of the
    /// request, before or after the read (`conflict`); and each path that
    /// [`Engine::read_file`] refuses.
    pub fn read_range(&self, request: ReadRange) -> Result<FileRange, EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let shown = &request.path;
        let path = files::file_path(shown)?;
        files::check_part(request.offset, request.length)?;
        let mut file = {
            let _changes = self.changes()?;
            root.check_entry(path, shown)?;
            files::open_file(&root.dir, path, shown, false)?
        };
        let range = files::read_range(
            &mut file,
            request.offset,
            request.length,
            request.revision.as_deref(),
            shown,
        )?;
        Ok(FileRange {
            data: range.data(),
            size: range.size,
            revision: range.revision,
        })
    }

    /// Makes a folder in an opened worktree.
    ///
    /// Refuses a name that is there (`conflict`), a folder that is not there
    /// for it (`notFound`), and each path that [`Engine::read_file`] refuses.
    pub fn create_directory(&self, request: CreateDirectory) -> Result<(), EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let shown = &request.path;
        let path = files::file_path(shown)?;
        root.check_folder_volume(path, shown)?;
        let _changes = self.changes()?;
        root.check_folder_volume(path, shown)?;
        root.check_entry(path, shown)?;
        entries::create_directory(&root.dir, path, shown)
    }

    /// Copy a file or folder inside one worktree, without replacing a destination.
    pub fn copy_entry(&self, request: RenameEntry) -> Result<(), EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let from = files::file_path(&request.from)?;
        let to = files::file_path(&request.to)?;
        root.check_folder_volume(from, &request.from)?;
        root.check_folder_volume(to, &request.to)?;
        let _changes = self.changes()?;
        for (path, shown) in [(from, &request.from), (to, &request.to)] {
            root.check_folder_volume(path, shown)?;
            root.protect_worktrees(path, shown)?;
            root.check_entry(path, shown)?;
        }
        entries::copy(&root.dir, root.path.as_path(), from, to)
    }

    /// Gives a file, a folder, or a symbolic link of an opened worktree a new
    /// path in it, and never writes over an entry. A change of only the letter
    /// case works.
    ///
    /// Refuses a new path that is another entry (`conflict`), a folder that
    /// moves into itself (`invalidArgument`), a new path on another file
    /// system (`failedPrecondition`), an entry that is not there
    /// (`notFound`), and each path that [`Engine::read_file`] refuses.
    pub fn rename_entry(&self, request: RenameEntry) -> Result<(), EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let from = files::file_path(&request.from)?;
        let to = files::file_path(&request.to)?;
        root.check_folder_volume(from, &request.from)?;
        root.check_folder_volume(to, &request.to)?;
        let _changes = self.changes()?;
        root.check_folder_volume(from, &request.from)?;
        root.check_folder_volume(to, &request.to)?;
        root.protect_worktrees(from, &request.from)?;
        root.protect_worktrees(to, &request.to)?;
        root.check_entry_itself(from, &request.from)?;
        root.check_entry_itself(to, &request.to)?;
        entries::rename(
            &root.dir,
            root.path.as_path(),
            (from, &request.from),
            (to, &request.to),
        )
    }

    /// Moves a file, a folder, or a symbolic link of an opened worktree to the
    /// trash of the machine of the engine. It never deletes for good.
    ///
    /// Refuses an entry that the trash cannot take (`failedPrecondition`),
    /// which then stays; an entry that is not there (`notFound`); a worktree
    /// whose path no longer leads to the folder that was opened
    /// (`permissionDenied`); and each path that [`Engine::read_file`]
    /// refuses.
    pub fn delete_entry(&self, request: DeleteEntry) -> Result<(), EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let shown = &request.path;
        let path = files::file_path(shown)?;
        root.check_folder_volume(path, shown)?;
        let _changes = self.changes()?;
        root.check_folder_volume(path, shown)?;
        root.check_entry_itself(path, shown)?;
        root.protect_worktrees(path, shown)?;
        entries::delete(&root.dir, root.path.as_path(), path, shown)
    }

    /// Adds a client to the watch of an opened worktree
    /// (`docs/architecture.md`, "Files", "Changes"): each change of the
    /// worktree waits for the client in [`Engine::take_changes`], and calls
    /// `wake`. It is safe to repeat.
    ///
    /// Refuses a worktree that is not open (`permissionDenied`). A watch that
    /// the system refuses goes to the log, and the client then gets no change.
    pub fn watch_worktree(
        &self,
        request: &vvorkflow_protocol::WatchWorktree,
        client: watch::ClientId,
        wake: watch::Waker,
    ) -> Result<(), EngineError> {
        let _reach = crate::sharing::local();
        let worktree = request.worktree.as_str();
        let root = self.root(worktree)?;
        let spot = watch::Spot {
            registrations_only: request.registrations_only,
            worktree: root.path.as_str().to_owned(),
            root: root.path.as_path().to_path_buf(),
            private: root.private.clone(),
            dir: root
                .dir
                .try_clone()
                .map_err(|error| io_error(error, worktree))?,
            git: root.git.clone(),
        };
        sharing::check_volume(&spot.dir, worktree)?;
        self.watches.watch(spot, client, wake);
        if request.registrations_only {
            self.release_list(worktree);
        } else if let Some((git_dir, _)) = &root.git
            && self.watches.take_early_list(root.path.as_str())
        {
            // A search already used an unguarded list. Build a fresh one
            // on this watch worker. A concurrent search shares the build.
            // An error here must never prevent delivery of watch events.
            let _ = self.git_files(&root, git_dir, false, &AtomicBool::new(false));
        }
        // A remote watch that a contraction came during does not stay.
        if let Err(refused) = self.check_admission() {
            self.unwatch_worktree(root.path.as_str(), client);
            return Err(refused);
        }
        Ok(())
    }

    /// Removes a client from the watch of a worktree. It is safe to repeat.
    pub fn unwatch_worktree(&self, worktree: &str, client: watch::ClientId) {
        let _reach = crate::sharing::local();
        // The same name as the watch: the path of the root.
        let name = absolute(worktree).map_or_else(|_| worktree.to_owned(), |path| display(&path));
        self.watches.unwatch(&name, client);
        self.release_list(&name);
    }

    fn release_list(&self, worktree: &str) {
        self.file_lists
            .release(worktree, || self.watches.generation(worktree).is_some());
    }

    /// Removes a client from each watch, as at the end of its connection.
    pub fn forget_watches(&self, client: watch::ClientId) {
        let _reach = crate::sharing::local();
        for path in self.watches.forget(client) {
            self.release_list(&path);
        }
    }

    /// Takes the changes of the worktrees that wait for a client: at most one
    /// for each worktree.
    pub fn take_changes(&self, client: watch::ClientId) -> Vec<watch::Change> {
        let _reach = crate::sharing::local();
        self.watches.take(client)
    }

    /// The lock of the changes, for a write. A remote write that a
    /// contraction of the sharing came after fails here, at its commit
    /// (`sharing.rs`).
    fn changes(&self) -> Result<std::sync::RwLockWriteGuard<'_, ()>, EngineError> {
        let held = self.changes_unchecked();
        self.check_admission()?;
        Ok(held)
    }

    /// The lock of the changes, with no check of the sharing.
    fn changes_unchecked(&self) -> std::sync::RwLockWriteGuard<'_, ()> {
        locks::write(&self.changes)
    }

    /// The private folder of the engine relative to the root `path`, when
    /// the root is the projects root or holds it.
    fn private_in(&self, path: &RealPath) -> Option<PathBuf> {
        self.projects
            .canonical
            .relative_to(path)
            .map(|relative| relative.join(".vvorkflow"))
    }

    /// The lock of [`Engine::changes`] for the check and the open of a file
    /// that a search reads, which the readers of a search share.
    fn reads(&self) -> std::sync::RwLockReadGuard<'_, ()> {
        locks::read(&self.changes)
    }

    /// The opened root with this path.
    /// The open worktrees of the workspace with the key `key`: each open
    /// folder that is one of its projects or in one, and each open worktree
    /// of the repository of an open project. An agent of the workspace
    /// reaches only these (`docs/architecture/limits.md`, "Agent launches").
    pub fn workspace_worktrees(&self, key: &str) -> Result<Vec<RealPath>, EngineError> {
        let _reach = crate::sharing::local();
        let workspace = self.open_workspace(vvorkflow_protocol::OpenWorkspace {
            approve: None,
            watch: None,
            path: key.to_owned(),
            picked_folder_version: None,
        })?;
        let projects: Vec<RealPath> = workspace
            .projects
            .iter()
            .filter_map(|project| RealPath::resolve(project).ok())
            .collect();
        let roots: Vec<Arc<Opened>> = locks::lock(&self.roots).values().cloned().collect();
        let common = |root: &Opened| {
            let (git_dir, _) = root.git.as_ref()?;
            git::common_dir(git_dir, root.path.as_path()).ok()
        };
        let shared: Vec<PathBuf> = roots
            .iter()
            .filter(|root| projects.contains(&root.path))
            .filter_map(|root| common(root))
            .collect();
        Ok(roots
            .iter()
            .filter(|root| {
                projects
                    .iter()
                    .any(|project| root.path.starts_with(project))
                    || (!shared.is_empty() && common(root).is_some_and(|c| shared.contains(&c)))
            })
            .map(|root| root.path.clone())
            .collect())
    }

    /// The open folder of a worktree text that the engine gave, with its
    /// handle ([`Opened::root`]).
    fn root(&self, path: &str) -> Result<Root, EngineError> {
        self.opened(path)?.root()
    }

    /// The open folder of a worktree text that the engine gave, with no call
    /// to the file system: a text in another form names no open folder.
    fn opened(&self, path: &str) -> Result<Arc<Opened>, EngineError> {
        absolute(path)?;
        let roots = locks::lock(&self.roots);
        RealPath::issued(path)
            .and_then(|real| roots.get(&real).cloned())
            .ok_or_else(|| {
                EngineError::denied(format!("{} is not an open folder.", paths::shown(path)))
            })
    }
}

/// The protocol form of a session.
pub fn session_info(info: session::Info) -> SessionInfo {
    SessionInfo {
        id: info.id,
        title: info.title,
        folder: info.folder.as_str().to_owned(),
        columns: info.columns,
        rows: info.rows,
        workspace: info.workspace,
        launched: info
            .launched
            .map(|origin| vvorkflow_protocol::SessionLaunch {
                id: origin.id,
                parent_id: origin.parent,
                parent_agent: origin.parent_agent,
                parent_program: origin.parent_program,
                profile: origin.profile,
                model: origin.model,
                effort: origin.effort,
                prompt_bytes: origin.prompt_bytes,
                depth: session::LaunchOrigin::DEPTH,
                launched_ms: origin.launched_ms,
            }),
        shell: Some(info.shell),
        // Only the primary engine names the release of an earlier engine.
        engine_version: None,
    }
}

/// The identity of the folder `path`, which `dir` opened.
fn identity_of(dir: &Dir, path: &RealPath) -> Result<files::Entry, EngineError> {
    dir.dir_metadata()
        .map(|data| files::Entry::of(&data))
        .map_err(|error| io_error(error, path.as_str()))
}

fn open_dir(path: &Path) -> Result<Dir, EngineError> {
    Dir::open_ambient_dir(path, ambient_authority())
        .map_err(|error| io_error(error, &path.display().to_string()))
}

/// Whether a path still leads to the folder of the handle that it opened.
pub(crate) fn same_folder(dir: &Dir, path: &Path) -> bool {
    let Ok(handle) = dir.try_clone() else {
        return false;
    };
    let (Ok(opened), Ok(now)) = (
        same_file::Handle::from_file(handle.into_std_file()),
        same_file::Handle::from_path(path),
    ) else {
        return false;
    };
    opened == now
}

/// The refusal of a path in a nested worktree, or by its text in the private
/// folder of the engine.
fn nested_refusal() -> EngineError {
    EngineError::denied("Open this entry in its own worktree.")
}

fn not_shared(name: &str) -> EngineError {
    EngineError::denied(format!(
        "{} is not shared with other devices.",
        paths::shown(name)
    ))
}

fn absolute(path: &str) -> Result<PathBuf, EngineError> {
    let path = PathBuf::from(path);
    if path.is_absolute() {
        Ok(path)
    } else {
        Err(EngineError::invalid(format!(
            "{} is not an absolute path.",
            path.display()
        )))
    }
}

/// A relative path of plain names only: no `..`, no `.`, and no root.
fn plain_relative(relative: &str) -> Result<&Path, EngineError> {
    let path = Path::new(relative);
    if path
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
    {
        Ok(path)
    } else {
        Err(EngineError::invalid(format!(
            "{relative} is not a plain relative path."
        )))
    }
}

/// The name of a new project: one name that Linux, macOS, and Windows accept
/// as a file name, so that a project has the same name on each machine. It
/// does not start with a dot, because such a folder is not a project.
fn project_name(name: &str) -> Result<&str, EngineError> {
    let refused = |reason: &str| Err(EngineError::invalid(reason.to_owned()));
    if name.is_empty() {
        return refused("A project needs a name.");
    }
    if name.len() > 255 {
        return refused("A project name has at most 255 bytes.");
    }
    if name.starts_with('.') {
        return refused("A project name cannot start with a dot.");
    }
    if name.starts_with(' ') || name.ends_with([' ', '.']) {
        return refused("A project name cannot start or end with a space, or end with a dot.");
    }
    if let Some(found) = name
        .chars()
        .find(|character| r#"/\<>:"|?*"#.contains(*character))
    {
        return Err(EngineError::invalid(format!(
            "A project name cannot contain the character {found}."
        )));
    }
    if name.chars().any(char::is_control) {
        return refused("A project name cannot contain a control character.");
    }
    if vvorkflow_protocol::windows_names::is_device_name(name) {
        return Err(EngineError::invalid(format!(
            "{name} is the name of a device on Windows."
        )));
    }
    Ok(name)
}

fn name_of(path: &Path) -> String {
    path.file_name()
        .map_or_else(|| display(path), |name| name.to_string_lossy().into_owned())
}

fn display(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// The real path of `path`, the form of the keys and comparisons of the
/// engine ([`RealPath`]): `notFound` for a missing path, and
/// `invalidArgument` for a path that is not UTF-8. The engine never puts a
/// replacement character in a path, as the protocol sends exact UTF-8.
pub(crate) fn resolved(path: &Path, name: &str) -> Result<RealPath, EngineError> {
    RealPath::resolve(path).map_err(|failed| {
        if failed.kind() == std::io::ErrorKind::InvalidData {
            EngineError::invalid(format!("{} is not a valid UTF-8 path.", paths::shown(name)))
        } else {
            io_error(failed, name)
        }
    })
}

pub(crate) fn io_error(error: std::io::Error, path: &str) -> EngineError {
    let path = paths::shown(path);
    match error.kind() {
        std::io::ErrorKind::NotFound => EngineError::not_found(format!("{path} does not exist.")),
        // The handle refuses a path that leads out of its folder with this kind.
        std::io::ErrorKind::PermissionDenied => EngineError::denied(format!(
            "The engine cannot read {path} from the open folder."
        )),
        _ => EngineError::failed(format!("{path}: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stop that comes while git lists the files ends the list when git
    /// returns, before the filter, the rank or the reads of the files.
    #[test]
    fn a_stopped_request_gets_no_list_of_git() {
        let base = tempfile::tempdir().unwrap();
        let folder = base.path().join("app");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("a.txt"), "a\n").unwrap();
        let status = std::process::Command::new("git")
            .current_dir(&folder)
            .args(["init", "-q"])
            .status()
            .unwrap();
        assert!(status.success());
        let worktree = folder
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
        engine
            .open_folder(OpenFolder {
                path: worktree.clone(),
            })
            .unwrap();
        let root = engine.root(&worktree).unwrap();
        let listed = |stop: bool| {
            let stop = AtomicBool::new(stop);
            let paths = engine.candidates(&root, &SearchText::default(), &stop);
            paths.unwrap().collect::<Vec<_>>()
        };
        assert_eq!(listed(false), ["a.txt"]);
        assert!(listed(true).is_empty());
    }
}
