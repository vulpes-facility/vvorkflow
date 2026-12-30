//! What a remote client may reach and name (`docs/architecture/peers.md`,
//! "Shared workspaces"): the projects root, and the projects outside it of
//! each recent workspace that the owner shared from this computer, unless the
//! owner hid it.
//!
//! The engine keeps one immutable [`Policy`] and replaces it under the lock
//! of the changes. A policy that reaches less than the one before it is a
//! contraction: its generation is one more, each remote write that the engine
//! admitted before it fails at its commit, and the engine process ends each
//! remote connection.
//!
//! A remote request is admitted under the generation of the policy then, as
//! the reach of the thread that runs it ([`Engine::admitted`]), and each
//! thread that the engine starts for it takes that reach along ([`spawn`],
//! [`spawn_scoped`]). A public method of the engine runs as a local request
//! on a thread with no reach ([`local`]). Each check of the reach refuses on
//! a thread with no reach, so a remote request never runs as a local one
//! because its work moved to another thread. Each entry that a remote request
//! opens in a root, and the folder of each entry that it makes, passes the
//! check of the volumes ([`check_volume`]).

use std::cell::RefCell;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock, RwLockWriteGuard};
use vvorkflow_protocol::locks;

use serde::{Deserialize, Serialize};
use vvorkflow_protocol::EngineError;

use crate::{Engine, RealPath, is_private_folder, not_shared, strip_prefix_any_case};

/// The file of the shared workspaces in the state folder of the engine.
const SHARED: &str = "shared.json";

/// The lock of the changes, held.
pub(crate) type Held<'a> = RwLockWriteGuard<'a, ()>;

/// The keys of the workspaces that the owner hid from other devices. An
/// error hides each workspace, also each one in the projects root.
pub trait HiddenWorkspaces: Send + Sync {
    fn hidden(&self) -> Result<BTreeSet<String>, String>;
    /// Hides the workspace `key`, or shows it again: a show takes out each
    /// spelling of the key that hides it.
    fn set_hidden(&self, key: &str, hidden: bool) -> Result<(), String>;
    /// Replaces a list that cannot be read with an empty one, as the owner
    /// confirmed on this computer.
    fn reset(&self) -> Result<(), String>;
}

/// What the other devices see of a recent workspace.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SharingStatus {
    /// They can name it, and reach its projects.
    Shared,
    /// The owner hid it.
    Hidden,
    /// They cannot name it, or cannot reach its projects outside the
    /// projects root, until the owner shares it.
    NotShared,
}

/// A recent workspace, with what the other devices see of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SharingEntry {
    pub key: String,
    pub name: String,
    pub file: Option<String>,
    pub status: SharingStatus,
}

/// The recent workspaces with what the other devices see of each one, and
/// the problem of the list of the hidden workspaces, when it cannot be read:
/// each workspace is then hidden.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SharingList {
    pub problem: Option<String>,
    pub workspaces: Vec<SharingEntry>,
}

/// A borrowed handle of an open entry.
#[cfg(windows)]
pub type Handle<'a> = std::os::windows::io::BorrowedHandle<'a>;
/// A borrowed handle of an open entry.
#[cfg(unix)]
pub type Handle<'a> = std::os::fd::BorrowedFd<'a>;

/// Whether an entry is on a volume of this computer, not on a network share
/// or a device. A probe that fails answers false.
pub trait Volumes: Send + Sync {
    /// A shared project or a workspace file, by its path.
    fn local(&self, path: &RealPath) -> bool;
    /// An entry that a remote request opened in a root, or the folder of an
    /// entry that it makes, by its handle: a mount in a root can lead to
    /// another volume.
    fn local_handle(&self, handle: Handle<'_>) -> bool;
}

/// No hidden workspace, until the engine process gives its list.
struct NoneHidden;

/// The answer of an engine with no list of hidden workspaces.
const NO_LIST: &str = "This engine keeps no list of hidden workspaces.";

impl HiddenWorkspaces for NoneHidden {
    fn hidden(&self) -> Result<BTreeSet<String>, String> {
        Ok(BTreeSet::new())
    }

    fn set_hidden(&self, _key: &str, _hidden: bool) -> Result<(), String> {
        Err(NO_LIST.to_owned())
    }

    fn reset(&self) -> Result<(), String> {
        Err(NO_LIST.to_owned())
    }
}

/// The volumes of the system ([`volume`]).
pub struct SystemVolumes;

impl Volumes for SystemVolumes {
    fn local(&self, path: &RealPath) -> bool {
        volume::local(path)
    }

    fn local_handle(&self, handle: Handle<'_>) -> bool {
        volume::local_handle(handle)
    }
}

/// The shared workspaces, as the state folder keeps them.
#[derive(Default, Serialize, Deserialize)]
struct Store {
    workspaces: Vec<Approval>,
}

/// One workspace that the owner shared: its key, the identity of its file or
/// folder as the open of the owner read it, and each of its projects outside
/// the projects root, with its identity. A workspace in the projects root is
/// visible anyway; its approval gives only its projects outside the root.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Approval {
    key: String,
    identity: String,
    projects: Vec<Project>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Project {
    path: String,
    identity: String,
}

/// What remote clients reach now.
#[derive(Debug)]
pub(crate) struct Policy {
    /// The count of the contractions until this policy.
    generation: u64,
    hidden: Result<BTreeSet<String>, String>,
    /// The approvals of the recent workspaces that are not hidden, whose
    /// entries and volumes passed when the policy was made.
    shared: Vec<Approval>,
}

/// Whether two keys are the same, in any letter case and with or without
/// the verbatim prefix of Windows: a check that refuses more never lets more
/// through.
fn same_key(a: &Path, b: &Path) -> bool {
    strip_prefix_any_case(a, b).is_some_and(|rest| rest.as_os_str().is_empty())
}

/// Whether the hidden `keys` hold `key` by [`same_key`]: the one comparison
/// of the hidden workspaces, for each request and for each policy.
pub(crate) fn holds_key(keys: &BTreeSet<String>, key: &Path) -> bool {
    let key = plain(key);
    keys.iter()
        .any(|known| same_key(&key, &plain(Path::new(known))))
}

/// Whether two keys name the same workspace for the list of the hidden
/// workspaces: in any letter case, and with or without the verbatim prefix
/// of Windows.
pub fn same_workspace_key(a: &str, b: &str) -> bool {
    same_key(&plain(Path::new(a)), &plain(Path::new(b)))
}

impl Policy {
    fn empty() -> Policy {
        Policy {
            generation: 0,
            hidden: Ok(BTreeSet::new()),
            shared: Vec::new(),
        }
    }

    /// Whether the owner hid the workspace `key`, or the list of the hidden
    /// workspaces cannot be read.
    pub(crate) fn hides(&self, key: &Path) -> bool {
        self.hidden
            .as_ref()
            .map_or(true, |keys| holds_key(keys, key))
    }

    fn shared(&self, key: &str) -> Option<&Approval> {
        self.shared.iter().find(|approval| approval.key == key)
    }

    /// Whether the workspace `key` has an approval that holds.
    pub(crate) fn approves(&self, key: &str) -> bool {
        self.shared(key).is_some()
    }

    /// The shared project that `path` is in, the deepest first, with the
    /// workspace that shares it.
    fn project(&self, path: &RealPath) -> Option<(&Approval, &Project)> {
        self.shared
            .iter()
            .flat_map(|approval| approval.projects.iter().map(move |p| (approval, p)))
            .filter(|(_, project)| {
                RealPath::issued(&project.path).is_some_and(|base| path.starts_with(&base))
            })
            .max_by_key(|(_, project)| project.path.len())
    }

    /// Whether this policy reaches less than `before`: a workspace or a
    /// project that `before` shared is gone, or the owner hid a workspace. A
    /// workspace file that the engine wrote has a new identity, but reaches
    /// the same projects.
    fn narrower_than(&self, before: &Policy) -> bool {
        let hides_more = match (&self.hidden, &before.hidden) {
            (Err(_), Ok(_)) => true,
            (Ok(now), Ok(then)) => !now.is_subset(then),
            (_, Err(_)) => false,
        };
        hides_more
            || before.shared.iter().any(|then| {
                self.shared(&then.key).is_none_or(|now| {
                    then.projects
                        .iter()
                        .any(|project| !now.projects.contains(project))
                })
            })
    }
}

/// The generation of the policy that admitted a remote request, which its
/// workers take along and its commit compares under the lock of the changes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Admission(u64);

/// The admission of the remote request of this thread, with the volumes to
/// check its entries.
#[derive(Clone)]
struct Admitted {
    generation: u64,
    volumes: Arc<dyn Volumes>,
}

/// The reach of the request that a thread runs.
#[derive(Clone)]
enum Reach {
    /// A request of this computer, as from the engine process or a test.
    Local,
    /// A remote request under its admission.
    Remote(Admitted),
    /// A thread that the engine started where no request ran: each check of
    /// the reach refuses, and a public method does not make it local.
    Unknown,
}

thread_local! {
    /// The reach of this thread: none on a thread that runs no request of the
    /// engine, where each check of the reach refuses.
    static REACH: RefCell<Option<Reach>> = const { RefCell::new(None) };
}

/// The refusal of a check on a thread whose reach the engine does not know.
fn unknown_reach(shown: &str) -> EngineError {
    EngineError::denied(format!(
        "The engine does not know whether the request for {} is local or remote, so it refuses it.",
        crate::paths::shown(shown)
    ))
}

/// Whether this thread runs a remote request. Refuses a thread with no
/// reach ([`unknown_reach`]).
pub(crate) fn remote_request(shown: &str) -> Result<bool, EngineError> {
    REACH.with_borrow(|reach| match reach {
        Some(Reach::Local) => Ok(false),
        Some(Reach::Remote(_)) => Ok(true),
        None | Some(Reach::Unknown) => Err(unknown_reach(shown)),
    })
}

/// Refuses, for a remote request, a folder that is not on a volume of this
/// computer, by the handle that the engine opens for it here.
pub(crate) fn check_folder(path: &Path, shown: &str) -> Result<(), EngineError> {
    if !remote_request(shown)? {
        return Ok(());
    }
    let folder = cap_std::fs::Dir::open_ambient_dir(path, cap_std::ambient_authority())
        .map_err(|_| not_shared(shown))?;
    check_volume(&folder, shown)
}

/// The reach of this thread, which [`Carried::enter`] gives to another.
#[derive(Clone)]
pub(crate) struct Carried(Reach);

/// The reach of this thread, for a thread that its request starts. A thread
/// with no reach gives [`Reach::Unknown`].
pub(crate) fn carry() -> Carried {
    Carried(REACH.with_borrow(|reach| reach.clone().unwrap_or(Reach::Unknown)))
}

impl Carried {
    /// Runs `run` on this thread under the carried reach.
    pub(crate) fn enter<T>(&self, run: impl FnOnce() -> T) -> T {
        let _restore = Restore(Some(REACH.replace(Some(self.0.clone()))));
        run()
    }
}

/// Starts a thread that runs `run` under the reach of this thread, for the
/// work of one request. The engine starts each of its threads with it, with
/// [`spawn_scoped`] or with [`spawn_shared`], which the lint
/// `clippy::disallowed_methods` of the crate keeps (`clippy.toml`).
#[allow(clippy::disallowed_methods)]
pub(crate) fn spawn<T: Send + 'static>(
    run: impl FnOnce() -> T + Send + 'static,
) -> std::thread::JoinHandle<T> {
    let carried = carry();
    std::thread::spawn(move || carried.enter(run))
}

/// Starts a thread that serves more than one request, such as the watch of a
/// worktree, a terminal session or a list of files that requests share: it
/// runs `run` with no reach ([`Reach::Unknown`]), so each check of the reach
/// refuses there and no request lends it its reach.
#[allow(clippy::disallowed_methods)]
pub(crate) fn spawn_shared<T: Send + 'static>(
    run: impl FnOnce() -> T + Send + 'static,
) -> std::thread::JoinHandle<T> {
    std::thread::spawn(move || Carried(Reach::Unknown).enter(run))
}

/// [`spawn`] for a thread of `scope`.
#[allow(clippy::disallowed_methods)]
pub(crate) fn spawn_scoped<'scope, T: Send + 'scope>(
    scope: &'scope std::thread::Scope<'scope, '_>,
    run: impl FnOnce() -> T + Send + 'scope,
) -> std::thread::ScopedJoinHandle<'scope, T> {
    let carried = carry();
    scope.spawn(move || carried.enter(run))
}

/// Runs the rest of a public method of the engine as a local request when
/// this thread runs no request: the engine process and the tests call the
/// engine on their own threads, and the engine process admits each remote
/// request first ([`Engine::admitted`]). It keeps the reach of a thread that
/// runs a request, and of a thread that the engine started with no reach.
pub(crate) fn local() -> Restore {
    REACH.with_borrow_mut(|reach| match reach {
        None => Restore(Some(reach.replace(Reach::Local))),
        Some(_) => Restore(None),
    })
}

/// Puts the reach of a thread back when it drops, when it holds one.
pub(crate) struct Restore(Option<Option<Reach>>);

impl Drop for Restore {
    fn drop(&mut self) {
        if let Some(previous) = self.0.take() {
            REACH.set(previous);
        }
    }
}

/// Refuses an entry that a remote request opened on a volume that is not of
/// this computer, or the folder of an entry that it makes there
/// (`permissionDenied`, the answer of a path that is not shared). A local
/// request passes.
#[cfg(windows)]
pub(crate) fn check_volume(
    entry: &impl std::os::windows::io::AsHandle,
    shown: &str,
) -> Result<(), EngineError> {
    check_handle(entry.as_handle(), shown)
}

/// Refuses an entry that a remote request opened on a volume that is not of
/// this computer, or the folder of an entry that it makes there
/// (`permissionDenied`, the answer of a path that is not shared). A local
/// request passes.
#[cfg(unix)]
pub(crate) fn check_volume(entry: &impl std::os::fd::AsFd, shown: &str) -> Result<(), EngineError> {
    check_handle(entry.as_fd(), shown)
}

fn check_handle(handle: Handle<'_>, shown: &str) -> Result<(), EngineError> {
    REACH.with_borrow(|reach| match reach {
        Some(Reach::Local) => Ok(()),
        Some(Reach::Remote(admitted)) if admitted.volumes.local_handle(handle) => Ok(()),
        Some(Reach::Remote(_)) => Err(not_shared(shown)),
        None | Some(Reach::Unknown) => Err(unknown_reach(shown)),
    })
}

/// The sharing state of an engine.
pub(crate) struct Sharing {
    policy: RwLock<Arc<Policy>>,
    /// A check found a shared entry that changed: the engine process makes
    /// the policy again, and so does the next admission.
    stale: AtomicBool,
    hidden: RwLock<Arc<dyn HiddenWorkspaces>>,
    volumes: RwLock<Arc<dyn Volumes>>,
    contracted: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
    on_stale: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl Default for Sharing {
    fn default() -> Self {
        Sharing {
            policy: RwLock::new(Arc::new(Policy::empty())),
            stale: AtomicBool::new(false),
            hidden: RwLock::new(Arc::new(NoneHidden)),
            volumes: RwLock::new(Arc::new(SystemVolumes)),
            contracted: Mutex::default(),
            on_stale: Mutex::default(),
        }
    }
}

fn read<T: ?Sized>(lock: &RwLock<Arc<T>>) -> Arc<T> {
    Arc::clone(&locks::read(lock))
}

fn put<T: ?Sized>(lock: &RwLock<Arc<T>>, value: Arc<T>) {
    *locks::write(lock) = value;
}

/// The plain form of a path for a check by its text, before any lookup:
/// `.` and `..` resolved by their text, and on Windows with no verbatim
/// prefix where a plain path names the same entry.
fn plain(path: &Path) -> PathBuf {
    let plain = crate::workspaces::plain(path);
    #[cfg(windows)]
    let plain = crate::paths::windows_lexical(plain);
    plain
}

/// The path in a root or project, before a lookup. A long path or a name
/// that needs the verbatim form can still have a root with a plain form.
/// Compare only the prefix, so the suffix cannot hide a private folder.
fn lexical_relative<'a>(path: &'a Path, base: &Path) -> Option<&'a Path> {
    #[cfg(windows)]
    if let Some(std::path::Component::Prefix(prefix)) = path.components().next()
        && prefix.kind().is_verbatim()
    {
        return windows_relative(path, base);
    }
    strip_prefix_any_case(path, base)
}

#[cfg(any(windows, test))]
fn windows_relative<'a>(path: &'a Path, base: &Path) -> Option<&'a Path> {
    let mut parts = path.components();
    let prefix = parts.by_ref().take(base.components().count()).collect();
    same_key(&crate::paths::windows_lexical(prefix), base).then_some(parts.as_path())
}

/// The part of `path`, with its `.` and `..` resolved, in the open folder
/// `root` by its text.
#[cfg(windows)]
pub(crate) fn lexical_rest<'a>(path: &'a Path, root: &RealPath) -> Option<&'a Path> {
    lexical_relative(path, &plain(root.as_path()))
}

/// The identity of the folder that `dir` opened, as [`identity`] gives it.
pub(crate) fn dir_identity(dir: &cap_std::fs::Dir) -> Option<String> {
    use cap_fs_ext::MetadataExt;
    let data = dir.dir_metadata().ok()?;
    Some(format!("{:x}-{:x}", data.dev(), data.ino()))
}

/// The identity of an entry: the volume and the index of a folder, and also
/// the size and the time of the last change of a file, so that a file that
/// another program changed or replaced is a new entry. None when the entry
/// cannot be read.
pub(crate) fn identity(path: &RealPath) -> Option<String> {
    use cap_fs_ext::MetadataExt;
    let authority = cap_std::ambient_authority();
    let data = if path.as_path().is_dir() {
        return dir_identity(&cap_std::fs::Dir::open_ambient_dir(path.as_path(), authority).ok()?);
    } else {
        let parent = path.parent()?;
        let name = path.as_path().file_name()?;
        cap_std::fs::Dir::open_ambient_dir(parent.as_path(), authority)
            .ok()?
            .symlink_metadata(name)
            .ok()?
    };
    let entry = format!("{:x}-{:x}", data.dev(), data.ino());
    if data.is_dir() {
        return Some(entry);
    }
    if !data.is_file() {
        return None;
    }
    let changed = data
        .modified()
        .ok()?
        .into_std()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_nanos());
    Some(format!("{entry}-{:x}-{changed:x}", data.len()))
}

impl Engine {
    /// The list of the workspaces that the owner hid: the engine makes its
    /// policy again with it now and on each [`Engine::refresh_sharing`].
    pub fn set_hidden_workspaces(&self, hidden: Arc<dyn HiddenWorkspaces>) {
        let _reach = crate::sharing::local();
        put(&self.sharing.hidden, hidden);
        self.refresh_sharing();
    }

    /// The check of the volumes, for a test.
    pub fn set_volumes(&self, volumes: Arc<dyn Volumes>) {
        let _reach = crate::sharing::local();
        put(&self.sharing.volumes, volumes);
        self.refresh_sharing();
    }

    /// Whether `path` is on a volume of this computer, by its path.
    pub(crate) fn volume_local(&self, path: &RealPath) -> bool {
        read(&self.sharing.volumes).local(path)
    }

    /// Calls `contracted` after each policy that reaches less than the one
    /// before it, after the engine released the lock of the changes.
    pub fn on_sharing_contracted(&self, contracted: impl Fn() + Send + Sync + 'static) {
        let _reach = crate::sharing::local();
        *locks::lock(&self.sharing.contracted) = Some(Arc::new(contracted));
    }

    /// Calls `stale` when a check finds a shared entry that changed, maybe
    /// with the lock of the changes held: the engine process then calls
    /// [`Engine::refresh_sharing`] at once, on another thread.
    pub fn on_sharing_stale(&self, stale: impl Fn() + Send + Sync + 'static) {
        let _reach = crate::sharing::local();
        *locks::lock(&self.sharing.on_stale) = Some(Arc::new(stale));
    }

    /// Makes the policy again: after the owner hid or showed a workspace,
    /// after an engine of this computer took over, or when a file of the
    /// state may have changed.
    pub fn refresh_sharing(&self) {
        let _reach = crate::sharing::local();
        self.sharing.stale.store(false, Ordering::Release);
        let held = self.changes_unchecked();
        self.publish_sharing(held);
    }

    /// The policy now.
    pub(crate) fn sharing_policy(&self) -> Arc<Policy> {
        read(&self.sharing.policy)
    }

    /// The list of the hidden workspaces as it is now.
    pub(crate) fn hidden_now(&self) -> Result<BTreeSet<String>, String> {
        read(&self.sharing.hidden).hidden()
    }

    /// Changes the list of the hidden workspaces with `change`, as the owner
    /// asked on this computer, and makes the policy again, both under the
    /// lock of the changes: a hide is a contraction, which ends the remote
    /// connections, and no remote write lands after it.
    pub fn change_hidden(
        &self,
        change: impl FnOnce(&dyn HiddenWorkspaces) -> Result<(), String>,
    ) -> Result<(), EngineError> {
        let _reach = crate::sharing::local();
        let held = self.changes_unchecked();
        let hidden = read(&self.sharing.hidden);
        let changed = change(hidden.as_ref());
        // Also after a failure, which may have changed the file.
        self.publish_sharing(held);
        changed.map_err(EngineError::failed)
    }

    /// The admission of a remote request now, which makes a stale policy
    /// again first.
    pub fn admission(&self) -> Admission {
        if self.sharing.stale.swap(false, Ordering::AcqRel) {
            self.refresh_sharing();
        }
        Admission(self.sharing_policy().generation)
    }

    /// Runs `run` as the remote request of `admission` on this thread: its
    /// commit fails after a contraction, and its entries pass the check of
    /// the volumes.
    pub fn admitted<T>(&self, admission: Admission, run: impl FnOnce() -> T) -> T {
        Carried(Reach::Remote(Admitted {
            generation: admission.0,
            volumes: read(&self.sharing.volumes),
        }))
        .enter(run)
    }

    /// Whether no contraction came after `admission`: a connection delivers
    /// nothing more after one.
    pub fn admission_holds(&self, admission: Admission) -> bool {
        self.sharing_policy().generation == admission.0
    }

    /// Refuses the commit of a remote request that a contraction came after
    /// (`permissionDenied`). Call it with the lock of the changes held: the
    /// policy changes only under it.
    pub(crate) fn check_admission(&self) -> Result<(), EngineError> {
        let generation = self.sharing_policy().generation;
        REACH.with_borrow(|reach| match reach {
            Some(Reach::Remote(admitted)) if admitted.generation != generation => {
                Err(EngineError::denied(
                    "The owner changed what this computer shares. Open the workspace again.",
                ))
            }
            Some(Reach::Local | Reach::Remote(_)) => Ok(()),
            None | Some(Reach::Unknown) => Err(unknown_reach("this change")),
        })
    }

    /// Makes the policy from the store, the recent workspaces, the hidden
    /// list and the volumes, and puts it in place under `held`. An approval
    /// of a workspace that is no longer recent leaves the store. Releases
    /// `held`, and then tells of a contraction.
    pub(crate) fn publish_sharing(&self, held: Held<'_>) {
        let recent = self.recent_keys();
        let store = self.shared_store();
        if let (Ok(keys), Ok(store)) = (&recent, &store)
            && store
                .workspaces
                .iter()
                .any(|approval| !keys.contains(&approval.key))
        {
            let kept = Store {
                workspaces: store
                    .workspaces
                    .iter()
                    .filter(|approval| keys.contains(&approval.key))
                    .cloned()
                    .collect(),
            };
            // The policy leaves them out also when the write fails.
            let _ = self.write_shared(&kept);
        }
        let hidden = read(&self.sharing.hidden).hidden();
        let volumes = read(&self.sharing.volumes);
        let shared = match (recent, store, &hidden) {
            (Ok(keys), Ok(store), Ok(hidden)) => store
                .workspaces
                .into_iter()
                .filter(|approval| keys.contains(&approval.key))
                .filter(|approval| !holds_key(hidden, Path::new(&approval.key)))
                .filter_map(|approval| self.approval_holds(approval, volumes.as_ref()))
                .collect(),
            // A state that cannot be read shares nothing outside the root.
            _ => Vec::new(),
        };
        let before = self.sharing_policy();
        let mut next = Policy {
            generation: before.generation,
            hidden,
            shared,
        };
        let narrower = next.narrower_than(&before);
        if narrower {
            next.generation += 1;
        }
        put(&self.sharing.policy, Arc::new(next));
        drop(held);
        let contracted = locks::lock(&self.sharing.contracted).clone();
        if narrower && let Some(contracted) = contracted {
            contracted();
        }
    }

    /// The shared workspace, when its file or folder is still the entry
    /// that the owner shared, on a volume of this computer, with each of its
    /// projects that still is. A project that changed leaves the reach, and
    /// the workspace stays shared with the others.
    fn approval_holds(&self, approval: Approval, volumes: &dyn Volumes) -> Option<Approval> {
        let entry_holds = |text: &str, identity: &str| {
            RealPath::issued(text).is_some_and(|path| {
                volumes.local(&path) && crate::sharing::identity(&path).as_deref() == Some(identity)
            })
        };
        if !entry_holds(&approval.key, &approval.identity) {
            return None;
        }
        let projects = approval
            .projects
            .into_iter()
            .filter(|project| entry_holds(&project.path, &project.identity))
            .collect();
        Some(Approval {
            projects,
            ..approval
        })
    }

    /// The store, an empty one when there is none, or an error when it
    /// cannot be read.
    fn shared_store(&self) -> Result<Store, ()> {
        match self.read_in_state_checked(SHARED)? {
            Some(text) => serde_json::from_str(&text).map_err(drop),
            None => Ok(Store::default()),
        }
    }

    fn write_shared(&self, store: &Store) -> Result<(), EngineError> {
        let text = serde_json::to_string(store)
            .map_err(|failure| EngineError::invalid(failure.to_string()))?;
        self.write_in_state(SHARED, &text)
    }

    /// The store, for a change. A store that cannot be read shares nothing
    /// already, so a change starts from an empty one: the owner shares its
    /// workspaces again, and nothing is shared that the owner did not share.
    fn store_for_change(&self) -> Store {
        self.shared_store().unwrap_or_default()
    }

    /// The approval of the workspace `key` with `identity`, as the open of
    /// the owner read it, and each of its `projects` outside the projects
    /// root that exists. None when it gives nothing to share, or when a
    /// project cannot be read.
    pub(crate) fn approval_of(
        &self,
        key: &RealPath,
        identity: String,
        projects: &[String],
    ) -> Option<Approval> {
        let projects = projects
            .iter()
            .filter_map(|project| RealPath::resolve(project).ok())
            .filter(|project| !self.in_projects_root(project))
            .map(|project| {
                Some(Project {
                    identity: crate::sharing::identity(&project)?,
                    path: project.as_str().to_owned(),
                })
            })
            .collect::<Option<Vec<_>>>()?;
        if self.in_projects_root(key) && projects.is_empty() {
            return None;
        }
        Some(Approval {
            key: key.as_str().to_owned(),
            identity,
            projects,
        })
    }

    /// The approval of the workspace of the one folder `key`, with the
    /// `identity` that the open read of it through its checked handle, for
    /// the folder and for its one project, so that the folder that the open
    /// checked is the one that the approval names. None for a folder of the
    /// projects root, which gives nothing to share.
    pub(crate) fn folder_approval(&self, key: &RealPath, identity: String) -> Option<Approval> {
        if self.in_projects_root(key) {
            return None;
        }
        Some(Approval {
            key: key.as_str().to_owned(),
            projects: vec![Project {
                path: key.as_str().to_owned(),
                identity: identity.clone(),
            }],
            identity,
        })
    }

    /// Writes the store with `approval` for `key` in place of the one before,
    /// or with none, and without the workspaces `gone`. Call it with the lock
    /// of the changes held; the caller makes the policy again.
    pub(crate) fn store_shared(
        &self,
        _held: &Held<'_>,
        key: Option<&str>,
        approval: Option<Approval>,
        gone: &[String],
    ) -> Result<(), EngineError> {
        let mut store = self.store_for_change();
        let before = store.workspaces.clone();
        store
            .workspaces
            .retain(|known| !gone.contains(&known.key) && Some(known.key.as_str()) != key);
        store.workspaces.extend(approval);
        if store.workspaces == before {
            return Ok(());
        }
        self.write_shared(&store)
    }

    /// Keeps a shared workspace shared after the engine wrote its file: a
    /// local client shares what it wrote; a remote client keeps only the
    /// shared projects that the file still lists. Call it with the lock of
    /// the changes held, which it releases.
    pub(crate) fn rebind_shared(
        &self,
        held: Held<'_>,
        key: &RealPath,
        projects: &[String],
        remote: bool,
    ) -> Result<(), EngineError> {
        let store = self.store_for_change();
        let Some(before) = store
            .workspaces
            .iter()
            .find(|known| known.key == key.as_str())
        else {
            return Ok(());
        };
        let approval = identity(key)
            .and_then(|identity| self.approval_of(key, identity, projects))
            .map(|mut approval| {
                if remote {
                    approval
                        .projects
                        .retain(|project| before.projects.contains(project));
                }
                approval
            });
        self.store_shared(&held, Some(key.as_str()), approval, &[])?;
        self.publish_sharing(held);
        Ok(())
    }

    /// Checks again, under the lock of the changes and before a remote write
    /// of the workspace file `key` persists, the files that the policy came
    /// from: the hidden list must be readable and not hold the key, and a
    /// key outside the projects root must still be in a readable store and
    /// in the recent workspaces. Each failure is the one answer of a
    /// workspace that is not shared.
    pub(crate) fn check_sharing_now(
        &self,
        _held: &Held<'_>,
        key: &RealPath,
        shown: &str,
    ) -> Result<(), EngineError> {
        let refused = || Err(not_shared(shown));
        let Ok(hidden) = read(&self.sharing.hidden).hidden() else {
            return refused();
        };
        if holds_key(&hidden, key.as_path()) {
            return refused();
        }
        if self.in_projects_root(key) {
            return Ok(());
        }
        let (Ok(store), Ok(recent)) = (self.shared_store(), self.recent_keys()) else {
            return refused();
        };
        if recent.contains(key.as_str())
            && store
                .workspaces
                .iter()
                .any(|approval| approval.key == key.as_str())
        {
            Ok(())
        } else {
            refused()
        }
    }

    /// Whether a path is in the projects root and not in its private folder.
    pub(crate) fn in_projects_root(&self, path: &RealPath) -> bool {
        path.relative_to(&self.projects.canonical)
            .is_some_and(|relative| !is_private_folder(relative))
    }

    /// The part of the text in the projects root, under the canonical
    /// path or the path given at startup. A private folder under either
    /// spelling takes precedence, even in a shared parent.
    fn relative_to_projects<'a>(&self, path: &'a Path) -> Option<&'a Path> {
        let mut found = None;
        for root in [
            self.projects.canonical.as_path(),
            self.projects.path.as_path(),
        ] {
            if let Some(relative) = lexical_relative(path, &plain(root)) {
                if is_private_folder(relative) {
                    return Some(relative);
                }
                found = Some(relative);
            }
        }
        found
    }

    /// Whether the text of `path` is in the private folder of the projects
    /// root, as the engine has it or as the engine process gave it.
    pub(crate) fn lexically_private(&self, path: &Path) -> bool {
        self.relative_to_projects(&plain(path))
            .is_some_and(is_private_folder)
    }

    /// Whether the text of a path that a remote request names lets the
    /// engine look it up: it is in the projects root, not in the private
    /// folder, or in a shared project. The engine then checks the entry that
    /// the path leads to, after its links.
    pub(crate) fn lexically_reached(&self, path: &Path) -> bool {
        let path = plain(path);
        if let Some(relative) = self.relative_to_projects(&path) {
            return !is_private_folder(relative);
        }
        self.sharing_policy().shared.iter().any(|approval| {
            approval
                .projects
                .iter()
                .any(|project| lexical_relative(&path, &plain(Path::new(&project.path))).is_some())
        })
    }

    /// Whether the text of a workspace key that a remote request names lets
    /// the engine look it up: no hidden workspace has it, the hidden list can
    /// be read, and it is in the projects root, not in the private folder, or
    /// the key of a shared workspace.
    pub(crate) fn lexically_named(&self, path: &Path) -> bool {
        let policy = self.sharing_policy();
        if policy.hides(path) {
            return false;
        }
        let path = plain(path);
        if let Some(relative) = self.relative_to_projects(&path) {
            return !is_private_folder(relative);
        }
        policy
            .shared
            .iter()
            .any(|approval| same_key(&path, &plain(Path::new(&approval.key))))
    }

    /// Whether a remote client reaches `path`: the projects root, or a
    /// shared project whose entry and workspace are still the ones that the
    /// owner shared.
    pub(crate) fn reaches(&self, path: &RealPath) -> bool {
        if let Some(relative) = path.relative_to(&self.projects.canonical) {
            return !is_private_folder(relative);
        }
        let policy = self.sharing_policy();
        let Some((approval, project)) = policy.project(path) else {
            return false;
        };
        if !self.still_shared(approval) {
            return false;
        }
        let holds = RealPath::issued(&project.path)
            .is_some_and(|base| identity(&base).as_deref() == Some(&project.identity));
        if !holds {
            self.mark_stale();
        }
        holds
    }

    /// Whether a remote client may name the workspace `key` in a workspace
    /// request: it is not hidden, and it is in the projects root or shared.
    pub(crate) fn shows_workspace(&self, key: &RealPath) -> bool {
        let policy = self.sharing_policy();
        if policy.hides(key.as_path()) {
            return false;
        }
        if self.in_projects_root(key) {
            return true;
        }
        policy
            .shared(key.as_str())
            .is_some_and(|approval| self.still_shared(approval))
    }

    /// Whether the file or the folder of a shared workspace is still the
    /// entry that the owner shared. A file that changed is no longer shared:
    /// the engine makes the policy again, and so ends the connections of the
    /// remote clients.
    fn still_shared(&self, approval: &Approval) -> bool {
        let holds = RealPath::issued(&approval.key)
            .is_some_and(|key| identity(&key).as_deref() == Some(&approval.identity));
        if !holds {
            self.mark_stale();
        }
        holds
    }

    /// A check can run with the lock of the changes held, so it does not make
    /// the policy itself: the engine process does at once, on another
    /// thread, and the next admission does too.
    fn mark_stale(&self) {
        self.sharing.stale.store(true, Ordering::Release);
        let stale = locks::lock(&self.sharing.on_stale).clone();
        if let Some(stale) = stale {
            stale();
        }
    }

    /// Shares the workspace `key` with `approval`, which the open of the
    /// owner read, in place of the approval before, and drops the approvals
    /// of the workspaces `gone`. Call it with the lock of the changes held.
    pub(crate) fn share_read(
        &self,
        held: &Held<'_>,
        key: &RealPath,
        approval: Option<Approval>,
        gone: &[String],
    ) -> Result<(), EngineError> {
        self.store_shared(held, Some(key.as_str()), approval, gone)
    }
}

#[cfg(windows)]
pub(crate) use volume::local_letter;

#[cfg(windows)]
mod volume {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::io::AsRawHandle;
    use std::path::{Component, Prefix};

    use windows_sys::Win32::Storage::FileSystem::{
        GetDriveTypeW, GetFinalPathNameByHandleW, GetVolumePathNameW, VOLUME_NAME_DOS,
    };

    use super::Handle;
    use crate::RealPath;

    /// `DRIVE_REMOVABLE`, `DRIVE_FIXED`, `DRIVE_CDROM` and `DRIVE_RAMDISK`.
    const LOCAL: [u32; 4] = [2, 3, 5, 6];

    /// Whether a path is on a drive of this computer: a path with a drive
    /// letter, whose volume, also one mounted in a folder, is not a network
    /// drive. Each other form, such as a share (`\\server\share`), a device
    /// (`\\.\`) or a volume with no letter, answers false.
    pub(super) fn local(path: &RealPath) -> bool {
        on_local_drive(path.as_path())
    }

    fn on_local_drive(path: &std::path::Path) -> bool {
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return false;
        };
        if !matches!(prefix.kind(), Prefix::VerbatimDisk(_) | Prefix::Disk(_)) {
            return false;
        }
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut volume = vec![0u16; wide.len() + 1];
        // SAFETY: both buffers are valid, the path ends with a zero, and the
        // length is the length of `volume`.
        if unsafe { GetVolumePathNameW(wide.as_ptr(), volume.as_mut_ptr(), volume.len() as u32) }
            == 0
        {
            return false;
        }
        // SAFETY: `volume` holds a text that ends with a zero.
        LOCAL.contains(&unsafe { GetDriveTypeW(volume.as_ptr()) })
    }

    /// Whether the drive with this letter is a drive of this computer, with
    /// no access to its volume.
    pub(crate) fn local_letter(letter: char) -> bool {
        let root: Vec<u16> = format!(r"{letter}:\").encode_utf16().chain([0]).collect();
        // SAFETY: the text ends with a zero.
        LOCAL.contains(&unsafe { GetDriveTypeW(root.as_ptr()) })
    }

    /// Whether an open entry is on a drive of this computer, by the final
    /// path of its handle and the rule of [`local`].
    pub(super) fn local_handle(handle: Handle<'_>) -> bool {
        let mut buffer = vec![0u16; 1024];
        loop {
            // SAFETY: the handle is open for the call, and the length is the
            // length of `buffer`.
            let length = unsafe {
                GetFinalPathNameByHandleW(
                    handle.as_raw_handle(),
                    buffer.as_mut_ptr(),
                    buffer.len() as u32,
                    VOLUME_NAME_DOS,
                )
            } as usize;
            if length == 0 {
                return false;
            }
            if length < buffer.len() {
                buffer.truncate(length);
                let path = std::path::PathBuf::from(std::ffi::OsString::from_wide(&buffer));
                return on_local_drive(&path);
            }
            if length > 32 * 1024 {
                return false;
            }
            buffer.resize(length + 1, 0);
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod volume {
    use super::{Handle, RealPath};
    use rustix::fs::{StatFs, fstatfs, statfs};

    pub(super) fn local(path: &RealPath) -> bool {
        statfs(path.as_path()).is_ok_and(local_volume)
    }

    // Use the entry the request actually opened, even after a rename or
    // a mount over its path.
    pub(super) fn local_handle(handle: Handle<'_>) -> bool {
        fstatfs(handle).is_ok_and(local_volume)
    }

    fn local_volume(fs: StatFs) -> bool {
        #[cfg(target_os = "macos")]
        let local = local_flags(fs.f_flags);
        #[cfg(target_os = "linux")]
        let local = local_type(fs.f_type as u32);
        local
    }

    #[cfg(target_os = "macos")]
    fn local_flags(flags: u32) -> bool {
        flags & libc::MNT_LOCAL as u32 != 0
    }

    #[cfg(target_os = "linux")]
    fn local_type(kind: u32) -> bool {
        // linux/magic.h. The low word also covers signed CIFS and SMB2
        // values. FUSE has one type for local and remote implementations.
        const NFS: u32 = 0x6969;
        const CIFS: u32 = 0xff53_4d42;
        const SMB: u32 = 0x517b;
        const SMB2: u32 = 0xfe53_4d42;
        const V9FS: u32 = 0x0102_1997;
        const CEPH: u32 = 0x00c3_6400;
        const AFS: u32 = 0x5346_414f;
        const KAFS: u32 = 0x6b41_4653;
        !matches!(kind, NFS | CIFS | SMB | SMB2 | V9FS | CEPH | AFS | KAFS)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::os::fd::AsFd;

        #[test]
        fn a_missing_path_fails_but_the_open_entry_keeps_its_volume() {
            let base = tempfile::tempdir().unwrap();
            let dir = std::fs::File::open(base.path()).unwrap();
            assert!(local(&RealPath::resolve(base.path()).unwrap()));
            assert!(local_handle(dir.as_fd()));
            let file = tempfile::NamedTempFile::new_in(base.path()).unwrap();
            let path = RealPath::resolve(file.path()).unwrap();
            assert!(local(&path));
            let file = file.into_file();
            assert!(!local(&path));
            assert!(local_handle(file.as_fd()));
        }

        #[cfg(target_os = "macos")]
        #[test]
        fn only_the_local_mount_flag_allows_sharing() {
            for flags in [0, libc::MNT_RDONLY as u32, libc::MNT_NOSUID as u32] {
                assert!(!local_flags(flags));
                assert!(local_flags(flags | libc::MNT_LOCAL as u32));
            }
        }

        #[cfg(target_os = "linux")]
        #[test]
        fn network_types_are_refused_and_fuse_is_allowed() {
            for kind in [
                0x6969_u32,
                0xff53_4d42,
                0x517b,
                0xfe53_4d42,
                0x0102_1997,
                0x00c3_6400,
                0x5346_414f,
                0x6b41_4653,
            ] {
                assert!(!local_type(kind), "{kind:#x}");
            }
            // ext4, XFS, btrfs, overlay, tmpfs, FUSE and an unknown type.
            for kind in [
                0xef53,
                0x5846_5342,
                0x9123_683e,
                0x794c_7630,
                0x0102_1994,
                0x6573_5546,
                0xffff_ffff,
            ] {
                assert!(local_type(kind), "{kind:#x}");
            }
        }
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod volume {
    use super::Handle;
    use crate::RealPath;

    pub(super) fn local(_path: &RealPath) -> bool {
        true
    }

    pub(super) fn local_handle(_handle: Handle<'_>) -> bool {
        true
    }
}

// A test thread is a caller of the engine, as a thread of the engine process is.
#[allow(clippy::disallowed_methods)]
#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_protocol::ErrorCode;

    /// Each check of the reach refuses on a thread with no reach: a thread
    /// that the engine starts for no one request, and work that moved to a
    /// thread without the reach of its request. A public method makes only
    /// a thread with no reach local, and a thread that the engine starts for
    /// a request takes its reach along.
    #[test]
    fn a_thread_without_the_reach_of_its_request_refuses_each_check() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().canonicalize().unwrap();
        let folder =
            cap_std::fs::Dir::open_ambient_dir(&root, cap_std::ambient_authority()).unwrap();
        let engine = Engine::new(&root).unwrap();
        let checks = |engine: &Engine, folder: &cap_std::fs::Dir| {
            (
                remote_request("x").ok(),
                check_volume(folder, "x").is_ok(),
                engine.check_admission().is_ok(),
            )
        };
        // A thread that runs no request.
        assert_eq!(checks(&engine, &folder), (None, false, false));
        {
            let _local = local();
            assert_eq!(checks(&engine, &folder), (Some(false), true, true));
        }
        assert_eq!(checks(&engine, &folder), (None, false, false));

        let admission = engine.admission();
        engine.admitted(admission, || {
            // A public method keeps the reach of a remote request.
            let _local = local();
            assert_eq!(checks(&engine, &folder), (Some(true), true, true));
            std::thread::scope(|scope| {
                // Work that moved without the reach refuses.
                let moved = scope.spawn(|| checks(&engine, &folder)).join().unwrap();
                assert_eq!(moved, (None, false, false));
                // A thread of the request takes its reach along.
                let carried = spawn_scoped(scope, || checks(&engine, &folder))
                    .join()
                    .unwrap();
                assert_eq!(carried, (Some(true), true, true));
            });
            // A thread that serves more than one request has no reach, and a
            // public method there does not make it local.
            let shared = spawn_shared({
                let root = root.clone();
                move || {
                    let _local = local();
                    let folder =
                        cap_std::fs::Dir::open_ambient_dir(&root, cap_std::ambient_authority())
                            .unwrap();
                    (remote_request("x").ok(), check_volume(&folder, "x").is_ok())
                }
            })
            .join()
            .unwrap();
            assert_eq!(shared, (None, false));
        });
        // A local thread that the engine starts for a request stays local.
        let _local = local();
        let local_thread = spawn(|| remote_request("x").ok()).join().unwrap();
        assert_eq!(local_thread, Some(false));
    }

    /// A remote write that a contraction came after fails at its commit,
    /// under the lock of the changes; a local write does not.
    #[test]
    fn a_contraction_fails_the_commit_of_a_remote_write_admitted_before_it() {
        let _reach = crate::sharing::local();
        let base = tempfile::tempdir().unwrap();
        let root = base.path().canonicalize().unwrap().join("projects");
        let outside = root.parent().unwrap().join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let engine = Engine::new(&root).unwrap();
        let workspace = engine
            .open_workspace(vvorkflow_protocol::OpenWorkspace {
                approve: Some(true),
                watch: None,
                path: outside.to_str().unwrap().to_owned(),
                picked_folder_version: None,
            })
            .unwrap();
        assert!(engine.changes().is_ok());
        let admission = engine.admission();
        engine.admitted(admission, || {
            assert!(engine.changes().is_ok());
            let held = engine.changes_unchecked();
            engine
                .store_shared(&held, None, None, std::slice::from_ref(&workspace.key))
                .unwrap();
            engine.publish_sharing(held);
            let refused = engine.changes().unwrap_err();
            assert_eq!(refused.code, ErrorCode::PermissionDenied);
        });
        assert!(engine.changes().is_ok());
        assert!(!engine.admission_holds(admission));
        assert!(engine.admission_holds(engine.admission()));
    }

    /// Local volumes that stop the next check of an open entry until the
    /// test lets it go on.
    struct Gate {
        armed: AtomicBool,
        reached: std::sync::Barrier,
    }

    impl Volumes for Gate {
        fn local(&self, _path: &RealPath) -> bool {
            true
        }

        fn local_handle(&self, _handle: Handle<'_>) -> bool {
            if self.armed.swap(false, Ordering::SeqCst) {
                self.reached.wait();
                self.reached.wait();
            }
            true
        }
    }

    /// A remote watch that a contraction comes during, past its admission,
    /// does not stay.
    #[test]
    fn a_remote_watch_past_its_admission_does_not_stay_after_a_contraction() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().canonicalize().unwrap().join("projects");
        let outside = root.parent().unwrap().join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let engine = Engine::new(&root).unwrap();
        let gate = Arc::new(Gate {
            armed: AtomicBool::new(false),
            reached: std::sync::Barrier::new(2),
        });
        engine.set_volumes(gate.clone());
        let workspace = engine
            .open_workspace(vvorkflow_protocol::OpenWorkspace {
                approve: Some(true),
                watch: None,
                path: outside.to_str().unwrap().to_owned(),
                picked_folder_version: None,
            })
            .unwrap();
        let worktree = match engine
            .handle_remote(
                vvorkflow_protocol::Request::OpenFolder(vvorkflow_protocol::OpenFolder {
                    path: outside.to_str().unwrap().to_owned(),
                }),
                &[7; 32],
            )
            .unwrap()
        {
            vvorkflow_protocol::Response::Repository(repository) => {
                repository.worktrees[0].path.clone()
            }
            other => panic!("{other:?}"),
        };
        let wake: crate::watch::Waker = Arc::new(|| {});
        // A watch with no contraction stays.
        let admission = engine.admission();
        engine
            .admitted(admission, || {
                engine.watch_worktree(
                    &vvorkflow_protocol::WatchWorktree {
                        worktree: worktree.clone(),
                        ..Default::default()
                    },
                    1,
                    wake.clone(),
                )
            })
            .unwrap();
        assert!(engine.watches.generation(&worktree).is_some());
        engine.unwatch_worktree(&worktree, 1);

        gate.armed.store(true, Ordering::SeqCst);
        std::thread::scope(|scope| {
            let watching = scope.spawn(|| {
                engine.admitted(admission, || {
                    engine.watch_worktree(
                        &vvorkflow_protocol::WatchWorktree {
                            worktree: worktree.clone(),
                            ..Default::default()
                        },
                        2,
                        wake.clone(),
                    )
                })
            });
            gate.reached.wait();
            engine
                .forget_workspace(vvorkflow_protocol::ForgetWorkspace {
                    key: workspace.key.clone(),
                })
                .unwrap();
            gate.reached.wait();
            let refused = watching.join().unwrap().unwrap_err();
            assert_eq!(refused.code, ErrorCode::PermissionDenied);
        });
        assert!(engine.watches.generation(&worktree).is_none());
    }

    /// A share and a volume with no letter are not local volumes; an open
    /// file of a local drive is.
    #[cfg(windows)]
    #[test]
    fn a_share_or_a_volume_with_no_letter_is_not_a_local_volume() {
        use std::os::windows::io::AsHandle;
        let temp = RealPath::resolve(std::env::temp_dir()).unwrap();
        assert!(volume::local(&temp));
        for text in [
            r"\\?\UNC\server\share\folder",
            r"\\?\Volume{00000000-0000-0000-0000-000000000000}\folder",
        ] {
            let path = RealPath::issued(text).unwrap();
            assert!(!volume::local(&path), "{text}");
        }
        let file = tempfile::tempfile().unwrap();
        assert!(volume::local_handle(file.as_handle()));
    }

    /// Exercise the Windows rule on each system, without a share or lookup.
    #[test]
    fn a_share_and_a_drive_have_one_spelling_for_hidden_keys() {
        let windows = |text: &str| crate::paths::windows_lexical(PathBuf::from(text));
        for (issued, request) in [
            (r"\\?\UNC\server\share\secret", r"\\SERVER\Share\Secret"),
            (r"\\?\C:\projects\secret", r"c:\projects\SECRET"),
        ] {
            let key = windows(issued);
            let other = windows(request);
            assert!(same_key(&key, &other));
            assert!(same_key(&other, &key));
            assert!(!same_key(&key, &other.join("child")));
            assert!(!same_key(&key, &windows(&format!("{request}2"))));
        }
        for name in ["secret.", "COM0.txt", &"a".repeat(260)] {
            let key = windows(&format!(r"\\?\UNC\server\share\{name}"));
            assert!(!same_key(
                &key,
                &windows(&format!(r"\\server\share\{name}"))
            ));
        }
    }

    #[test]
    fn a_verbatim_suffix_does_not_hide_the_private_folder_of_a_share() {
        let base = Path::new(r"\\server\share\projects");
        let root = Path::new(r"\\?\UNC\server\share\Projects");
        for name in ["file.", "conout$.txt", &"a".repeat(260)] {
            let path = root.join(".VVORKFLOW").join(name);
            assert!(windows_relative(&path, base).is_some_and(is_private_folder));
            assert!(windows_relative(&path, Path::new(r"\\server\share\project")).is_none());
        }
    }

    /// Use an open local folder for the engine and only text for the UNC
    /// paths. No request here looks up a file or connects to the share.
    #[cfg(windows)]
    #[test]
    fn either_spelling_of_a_hidden_share_key_blocks_both_checks() {
        let folder = tempfile::tempdir().unwrap();
        let mut engine = Engine::new(folder.path()).unwrap();
        engine.projects.path = PathBuf::from(r"\\server\share\projects");
        engine.projects.canonical = RealPath::issued(r"\\?\UNC\server\share\projects").unwrap();
        let key = RealPath::issued(r"\\?\UNC\server\share\projects\secret").unwrap();
        let request = r"\\SERVER\share\projects\Secret";
        assert!(engine.lexically_named(Path::new(request)));
        assert!(engine.shows_workspace(&key));
        for (hidden, other) in [(key.as_str(), request), (request, key.as_str())] {
            assert!(same_workspace_key(hidden, other));
            let mut policy = Policy::empty();
            policy.hidden = Ok(BTreeSet::from([hidden.to_owned()]));
            put(&engine.sharing.policy, Arc::new(policy));
            assert!(!engine.lexically_named(Path::new(other)));
            assert!(!engine.lexically_named(Path::new(r"\\server\share\projects\a\..\secret")));
            assert!(!engine.shows_workspace(&key));
            assert!(engine.lexically_named(Path::new(r"\\server\share\projects\secret2")));
        }
        let private = Path::new(r"\\?\UNC\server\share\projects\.vvorkflow\file.");
        assert!(engine.lexically_private(private));
        assert!(!engine.lexically_reached(private));
        assert!(!engine.lexically_reached(Path::new(r"\\server\share\projects2")));
    }

    #[test]
    fn a_shared_parent_keeps_the_private_folder_out_of_a_lookup() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().join("projects");
        std::fs::create_dir(&root).unwrap();
        let engine = Engine::new(&root).unwrap();
        let parent = RealPath::resolve(parent.path()).unwrap();
        let mut policy = Policy::empty();
        policy.shared.push(Approval {
            key: parent.as_str().to_owned(),
            identity: String::new(),
            projects: vec![Project {
                path: parent.as_str().to_owned(),
                identity: String::new(),
            }],
        });
        put(&engine.sharing.policy, Arc::new(policy));
        assert!(engine.lexically_reached(&parent.as_path().join("public")));
        let root = engine.canonical_projects_root().as_path();
        assert!(engine.lexically_reached(&root.join(".vvorkflow2")));
        assert!(engine.lexically_named(&root.join(".vvorkflow2")));
        for name in ["private.json", "file.", &"a".repeat(260)] {
            let private = root.join(".VVORKFLOW").join("state").join(name);
            assert!(engine.lexically_private(&private));
            assert!(!engine.lexically_reached(&private));
            assert!(!engine.lexically_named(&private));
        }
    }

    /// A key matches a hidden key in any letter case and with or without the
    /// verbatim prefix, so a missing file never gets another answer.
    #[test]
    fn a_hidden_key_matches_in_any_spelling() {
        let base = std::env::temp_dir().join("Team.vvorkflow-workspace");
        let policy = Policy {
            generation: 0,
            hidden: Ok(BTreeSet::from([base.to_str().unwrap().to_owned()])),
            shared: Vec::new(),
        };
        let upper = base.to_str().unwrap().to_uppercase();
        assert!(policy.hides(&base));
        assert!(policy.hides(Path::new(&upper)));
        assert!(
            policy.hides(
                &base
                    .parent()
                    .unwrap()
                    .join(".")
                    .join("Team.vvorkflow-workspace")
            )
        );
        assert!(!policy.hides(&base.with_file_name("other.vvorkflow-workspace")));
        let unreadable = Policy {
            generation: 0,
            hidden: Err("unreadable".to_owned()),
            shared: Vec::new(),
        };
        assert!(unreadable.hides(&base));
    }
}
