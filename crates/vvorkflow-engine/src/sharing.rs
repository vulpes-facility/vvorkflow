//! What a remote client may reach and name (`docs/architecture/peers.md`,
//! "Shared workspaces"): the projects root, and each workspace outside it
//! that the owner shared from this computer, with its projects, unless the
//! owner hid it.
//!
//! The engine keeps one immutable [`Policy`] and replaces it under the lock
//! of the changes. A policy that reaches less than the one before it is a
//! contraction: it counts as a new generation, each remote write that was
//! admitted before it fails at its commit, and the engine process ends each
//! remote connection.

use std::cell::Cell;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock, RwLockWriteGuard};

use serde::{Deserialize, Serialize};
use vvorkflow_protocol::{EngineError, ErrorCode, Workspace};

use crate::{Engine, RealPath, error, is_private_folder};

/// The file of the shared workspaces in the state folder of the engine.
const SHARED: &str = "shared.json";

/// The keys of the workspaces that the owner hid from other devices. An
/// error hides each workspace, also each one in the projects root.
pub trait HiddenWorkspaces: Send + Sync {
    fn hidden(&self) -> Result<BTreeSet<String>, String>;
}

/// Whether a folder is on a volume of this computer, not on a network share
/// or a device. A probe that fails answers false.
pub trait Volumes: Send + Sync {
    fn local(&self, path: &RealPath) -> bool;
}

/// No hidden workspace, until the engine process gives its list.
struct NoneHidden;

impl HiddenWorkspaces for NoneHidden {
    fn hidden(&self) -> Result<BTreeSet<String>, String> {
        Ok(BTreeSet::new())
    }
}

/// The volumes of the system ([`volume::local`]).
pub struct SystemVolumes;

impl Volumes for SystemVolumes {
    fn local(&self, path: &RealPath) -> bool {
        volume::local(path)
    }
}

/// The shared workspaces, as the state folder keeps them.
#[derive(Default, Serialize, Deserialize)]
struct Store {
    workspaces: Vec<Approval>,
}

/// One workspace outside the projects root that the owner shared: its key,
/// the identity of its file or folder when the owner shared it, and each of
/// its projects outside the projects root, with its identity.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Approval {
    key: String,
    identity: String,
    projects: Vec<Project>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Project {
    path: RealPathText,
    identity: String,
}

/// The text of a [`RealPath`] in the store.
type RealPathText = String;

/// What remote clients reach now.
#[derive(Debug)]
pub(crate) struct Policy {
    hidden: Result<BTreeSet<String>, String>,
    /// The shared workspaces that are not hidden, whose identity and volume
    /// passed when the policy was made.
    shared: Vec<Approval>,
}

impl Policy {
    fn empty() -> Policy {
        Policy {
            hidden: Ok(BTreeSet::new()),
            shared: Vec::new(),
        }
    }

    /// Whether the owner hid the workspace `key`, or the list of the hidden
    /// workspaces cannot be read.
    pub(crate) fn hides(&self, key: &str) -> bool {
        self.hidden.as_ref().map_or(true, |keys| keys.contains(key))
    }

    fn shared(&self, key: &str) -> Option<&Approval> {
        self.shared.iter().find(|approval| approval.key == key)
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

thread_local! {
    /// The generation of the policy that admitted the remote request of
    /// this thread, which its commit compares under the lock of the changes.
    static ADMITTED: Cell<Option<u64>> = const { Cell::new(None) };
}

/// Marks the requests of this thread as remote ones, admitted under the
/// generation of the policy at its start, until it drops.
pub(crate) struct Admitted(Option<u64>);

impl Drop for Admitted {
    fn drop(&mut self) {
        ADMITTED.set(self.0);
    }
}

/// The sharing state of an engine.
pub(crate) struct Sharing {
    policy: RwLock<Arc<Policy>>,
    /// The count of the contractions, the generation of the policy.
    generation: AtomicU64,
    /// A check found a shared entry that changed: the next remote request
    /// makes the policy again, with no lock held.
    stale: AtomicBool,
    hidden: RwLock<Arc<dyn HiddenWorkspaces>>,
    volumes: RwLock<Arc<dyn Volumes>>,
    contracted: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl Default for Sharing {
    fn default() -> Self {
        Sharing {
            policy: RwLock::new(Arc::new(Policy::empty())),
            generation: AtomicU64::new(0),
            stale: AtomicBool::new(false),
            hidden: RwLock::new(Arc::new(NoneHidden)),
            volumes: RwLock::new(Arc::new(SystemVolumes)),
            contracted: Mutex::default(),
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn read<T: ?Sized>(lock: &RwLock<Arc<T>>) -> Arc<T> {
    Arc::clone(&lock.read().unwrap_or_else(|poisoned| poisoned.into_inner()))
}

fn put<T: ?Sized>(lock: &RwLock<Arc<T>>, value: Arc<T>) {
    *lock
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = value;
}

/// The identity of an entry: the volume and the index of a folder, and also
/// the size and the time of the last change of a file, so that a file that
/// another program changed or replaced is a new entry. None when the entry
/// cannot be read.
pub(crate) fn identity(path: &RealPath) -> Option<String> {
    use cap_fs_ext::MetadataExt;
    let authority = cap_std::ambient_authority();
    let data = if path.as_path().is_dir() {
        cap_std::fs::Dir::open_ambient_dir(path.as_path(), authority)
            .ok()?
            .dir_metadata()
            .ok()?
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
        put(&self.sharing.hidden, hidden);
        self.refresh_sharing();
    }

    /// The check of the volumes, for a test.
    pub fn set_volumes(&self, volumes: Arc<dyn Volumes>) {
        put(&self.sharing.volumes, volumes);
        self.refresh_sharing();
    }

    /// Calls `contracted` after each policy that reaches less than the one
    /// before it, after the engine released the lock of the changes.
    pub fn on_sharing_contracted(&self, contracted: impl Fn() + Send + Sync + 'static) {
        *lock(&self.sharing.contracted) = Some(Arc::new(contracted));
    }

    /// Makes the policy again: after the owner hid or showed a workspace, or
    /// when a file of the state may have changed.
    pub fn refresh_sharing(&self) {
        let held = self.changes_unchecked();
        self.publish_sharing(held);
    }

    /// The policy now.
    pub(crate) fn sharing_policy(&self) -> Arc<Policy> {
        read(&self.sharing.policy)
    }

    /// Marks the requests of this thread as the ones of a remote client,
    /// admitted under the generation of the policy now.
    pub(crate) fn admit_remote(&self) -> Admitted {
        if self.sharing.stale.swap(false, Ordering::AcqRel) {
            self.refresh_sharing();
        }
        let generation = self.sharing.generation.load(Ordering::Acquire);
        Admitted(ADMITTED.replace(Some(generation)))
    }

    /// Refuses the commit of a remote request that a contraction came after
    /// (`permissionDenied`). Call it with the lock of the changes held.
    pub(crate) fn check_admission(&self) -> Result<(), EngineError> {
        match ADMITTED.get() {
            Some(admitted) if admitted != self.sharing.generation.load(Ordering::Acquire) => {
                Err(error(
                    ErrorCode::PermissionDenied,
                    "The owner changed what this computer shares. Open the workspace again."
                        .to_owned(),
                ))
            }
            _ => Ok(()),
        }
    }

    /// Makes the policy from the store, the hidden list and the volumes, and
    /// puts it in place under `held`. Releases `held`, and then tells of a
    /// contraction.
    fn publish_sharing(&self, held: RwLockWriteGuard<'_, ()>) {
        let store = self.shared_store();
        let hidden = read(&self.sharing.hidden).hidden();
        let volumes = read(&self.sharing.volumes);
        let shared = store
            .workspaces
            .into_iter()
            .filter(|approval| {
                hidden
                    .as_ref()
                    .is_ok_and(|keys| !keys.contains(&approval.key))
            })
            .filter_map(|approval| self.approval_holds(approval, volumes.as_ref()))
            .collect();
        let next = Arc::new(Policy { hidden, shared });
        let narrower = next.narrower_than(&self.sharing_policy());
        if narrower {
            self.sharing.generation.fetch_add(1, Ordering::AcqRel);
        }
        put(&self.sharing.policy, next);
        drop(held);
        let contracted = lock(&self.sharing.contracted).clone();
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

    fn shared_store(&self) -> Store {
        self.read_in_state(SHARED)
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    /// Changes the store with `change`, and writes it and makes the policy
    /// again when it gives a value. Call it with the lock of the changes
    /// held, which it releases.
    fn change_shared(
        &self,
        held: RwLockWriteGuard<'_, ()>,
        change: impl FnOnce(&mut Vec<Approval>) -> Option<()>,
    ) -> Result<(), EngineError> {
        let mut store = self.shared_store();
        if change(&mut store.workspaces).is_none() {
            return Ok(());
        }
        let text = serde_json::to_string(&store)
            .map_err(|failure| error(ErrorCode::InvalidArgument, failure.to_string()))?;
        self.write_in_state(SHARED, &text)?;
        self.publish_sharing(held);
        Ok(())
    }

    /// The approval of `workspace` as it is now: its file or folder, and
    /// each of its projects outside the projects root that exists. None when
    /// the workspace is in the projects root, or an entry cannot be read.
    fn approval_of(&self, key: &str, projects: &[String]) -> Option<Approval> {
        let key = RealPath::issued(key)?;
        if self.in_projects_root(&key) {
            return None;
        }
        let identity = identity(&key)?;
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
        Some(Approval {
            key: key.as_str().to_owned(),
            identity,
            projects,
        })
    }

    /// Shares `workspace` with remote clients, as the owner asked on this
    /// computer: the projects that its file lists now, as they are now.
    pub(crate) fn share_workspace(&self, workspace: &Workspace) -> Result<(), EngineError> {
        let held = self.changes()?;
        let approval = self.approval_of(&workspace.key, &workspace.projects);
        self.change_shared(held, |shared| {
            let at = shared.iter().position(|known| known.key == workspace.key);
            match (at, approval) {
                (Some(at), Some(approval)) if shared[at] == approval => None,
                (Some(at), Some(approval)) => {
                    shared[at] = approval;
                    Some(())
                }
                (None, Some(approval)) => {
                    shared.push(approval);
                    Some(())
                }
                // An entry that cannot be read is no longer shared.
                (Some(at), None) => {
                    shared.remove(at);
                    Some(())
                }
                (None, None) => None,
            }
        })
    }

    /// Keeps a shared workspace shared after the engine wrote its file: a
    /// local client shares what it wrote; a remote client keeps only the
    /// shared projects that the file still lists. Call it with the lock of
    /// the changes held, which it releases.
    pub(crate) fn rebind_shared(
        &self,
        held: RwLockWriteGuard<'_, ()>,
        key: &str,
        projects: &[String],
        remote: bool,
    ) -> Result<(), EngineError> {
        let approval = self.approval_of(key, projects);
        self.change_shared(held, |shared| {
            let at = shared.iter().position(|known| known.key == key)?;
            match approval {
                Some(mut approval) => {
                    if remote {
                        let before = &shared[at].projects;
                        approval.projects.retain(|project| before.contains(project));
                    }
                    shared[at] = approval;
                }
                None => {
                    shared.remove(at);
                }
            }
            Some(())
        })
    }

    /// Ends the sharing of the workspaces `keys`, after the owner forgot
    /// them or they left the recent workspaces. Call it with the lock of the
    /// changes held, which it releases.
    pub(crate) fn unshare(
        &self,
        held: RwLockWriteGuard<'_, ()>,
        keys: &[String],
    ) -> Result<(), EngineError> {
        self.change_shared(held, |shared| {
            let count = shared.len();
            shared.retain(|known| !keys.contains(&known.key));
            (shared.len() != count).then_some(())
        })
    }

    /// Whether a path is in the projects root and not in its private folder.
    pub(crate) fn in_projects_root(&self, path: &RealPath) -> bool {
        path.relative_to(&self.projects.canonical)
            .is_some_and(|relative| !is_private_folder(relative))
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
            self.sharing.stale.store(true, Ordering::Release);
        }
        holds
    }

    /// Whether a remote client may name the workspace `key` in a workspace
    /// request: it is not hidden, and it is in the projects root or shared.
    pub(crate) fn shows_workspace(&self, key: &RealPath) -> bool {
        let policy = self.sharing_policy();
        if policy.hides(key.as_str()) {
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
    /// the next remote request makes the policy again, and so ends the
    /// connections of the remote clients. A check can run with the lock of
    /// the changes held, so it does not make the policy itself.
    fn still_shared(&self, approval: &Approval) -> bool {
        let holds = RealPath::issued(&approval.key)
            .is_some_and(|key| identity(&key).as_deref() == Some(&approval.identity));
        if !holds {
            self.sharing.stale.store(true, Ordering::Release);
        }
        holds
    }
}

#[cfg(windows)]
mod volume {
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Component, Prefix};

    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumePathNameW};

    use crate::RealPath;

    /// `DRIVE_REMOVABLE`, `DRIVE_FIXED`, `DRIVE_CDROM` and `DRIVE_RAMDISK`.
    const LOCAL: [u32; 4] = [2, 3, 5, 6];

    /// Whether a path is on a drive of this computer: a path with a drive
    /// letter, whose volume, also one mounted in a folder, is not a network
    /// drive. Each other form, such as a share (`\\server\share`), a device
    /// (`\\.\`) or a volume with no letter, answers false.
    pub(super) fn local(path: &RealPath) -> bool {
        let Some(Component::Prefix(prefix)) = path.as_path().components().next() else {
            return false;
        };
        if !matches!(prefix.kind(), Prefix::VerbatimDisk(_) | Prefix::Disk(_)) {
            return false;
        }
        let wide: Vec<u16> = path
            .as_path()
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
}

/// The rules of macOS and Linux come with their own change: until then each
/// volume counts as local.
#[cfg(not(windows))]
mod volume {
    use crate::RealPath;

    pub(super) fn local(_path: &RealPath) -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A remote write that a contraction came after fails at its commit,
    /// under the lock of the changes; a local write does not.
    #[test]
    fn a_contraction_fails_the_commit_of_a_remote_write_admitted_before_it() {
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
            })
            .unwrap();
        assert!(engine.changes().is_ok());
        {
            let _admitted = engine.admit_remote();
            assert!(engine.changes().is_ok());
            engine
                .unshare(engine.changes_unchecked(), &[workspace.key])
                .unwrap();
            let refused = engine.changes().unwrap_err();
            assert_eq!(refused.code, ErrorCode::PermissionDenied);
        }
        assert!(engine.changes().is_ok());
    }

    /// A share and a volume with no letter are not local volumes.
    #[cfg(windows)]
    #[test]
    fn a_share_or_a_volume_with_no_letter_is_not_a_local_volume() {
        let temp = RealPath::resolve(std::env::temp_dir()).unwrap();
        assert!(volume::local(&temp));
        for text in [
            r"\\?\UNC\server\share\folder",
            r"\\?\Volume{00000000-0000-0000-0000-000000000000}\folder",
        ] {
            let path = RealPath::issued(text).unwrap();
            assert!(!volume::local(&path), "{text}");
        }
    }
}
