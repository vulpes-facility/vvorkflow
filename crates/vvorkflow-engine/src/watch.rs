//! The watch of the open worktrees (`docs/architecture.md`, "Files",
//! "Changes"): clients share each full or registration-only watch.
//! Changes in 100 ms form one change. At most one change waits for each
//! worktree and each client.
//!
//! The watch leaves out the folders that git ignores and the `.git` entry,
//! and follows no symbolic link. It watches the git data that git names:
//! `HEAD`, the index, the references, `packed-refs`, and `info/exclude`.
//! On Linux, each folder has a watch of its own, so that an ignored folder,
//! such as `node_modules`, takes no watch of inotify; on macOS and Windows,
//! one watch takes the whole worktree, and the engine leaves out the changes
//! of the ignored folders.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
use vvorkflow_protocol::locks;

use cap_std::fs::Dir;
use notify::event::{CreateKind, ModifyKind, RemoveKind};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::same_folder;

/// A client of the watches, such as one connection.
pub type ClientId = u64;

/// Tells a client that a change waits for it.
pub type Waker = Arc<dyn Fn() + Send + Sync>;

/// The most paths of one change: a change of more paths has none.
pub const MAX_PATHS: usize = 256;

/// The time in which the changes go into one change.
const COLLECT: Duration = Duration::from_millis(100);

/// A change of a worktree: the paths that changed, relative to the
/// worktree with `/` between the names, or none when each path can be new.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Change {
    pub worktree: String,
    pub paths: Option<Vec<String>>,
    /// No entry changed its name or kind.
    pub listing_unchanged: bool,
}

/// The changed paths of a time, or each path.
#[derive(Clone, Debug, Default)]
struct Paths {
    paths: BTreeSet<String>,
    all: bool,
    /// A single create, remove, rename or uncertain event needs a folder read.
    list_again: bool,
}

impl Paths {
    fn invalidate(&mut self) {
        self.all = true;
        self.list_again = true;
        self.paths.clear();
    }

    fn changed(&mut self, dir: &Dir, kind: EventKind, path: String) {
        if !self.list_again {
            self.list_again = match kind {
                EventKind::Modify(ModifyKind::Data(_)) => false,
                // ReadDirectoryChangesW reports writes as FILE_ACTION_MODIFIED.
                // It has separate actions for a new, removed or renamed entry.
                // Check a regular file once per collection period.
                EventKind::Modify(ModifyKind::Any) if cfg!(windows) => {
                    !self.paths.contains(&path)
                        && !dir
                            .symlink_metadata(&path)
                            .is_ok_and(|meta| meta.is_file() && !crate::files::indirect(&meta))
                }
                _ => true,
            };
        }
        self.insert(path);
    }

    fn insert(&mut self, path: String) {
        if !self.all {
            self.paths.insert(path);
            if self.paths.len() > MAX_PATHS {
                self.invalidate();
            }
        }
    }

    fn add(&mut self, other: &Paths) {
        if other.all {
            self.invalidate();
        } else if !self.all {
            self.list_again |= other.list_again;
            for path in &other.paths {
                self.insert(path.clone());
            }
        }
    }
}

#[test]
fn a_pending_write_cannot_hide_a_change_of_entries() {
    use notify::event::{DataChange, RenameMode};
    let root = tempfile::tempdir().unwrap();
    let dir = Dir::open_ambient_dir(root.path(), cap_std::ambient_authority()).unwrap();
    let mut writes = Paths::default();
    let write = EventKind::Modify(ModifyKind::Data(DataChange::Any));
    writes.changed(&dir, write, "model.part".into());
    writes.changed(&dir, write, "notes".into());
    let mut waiting = Paths::default();
    waiting.add(&writes);
    assert!(!waiting.list_again);
    assert_eq!(waiting.paths, writes.paths);
    for kind in [
        EventKind::Create(CreateKind::File),
        EventKind::Remove(RemoveKind::File),
        EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
        EventKind::Any,
    ] {
        let mut mixed = writes.clone();
        mixed.changed(&dir, kind, "model.part".into());
        let mut pending = waiting.clone();
        pending.add(&mixed);
        pending.add(&writes);
        assert!(pending.list_again);
    }
    writes.invalidate();
    waiting.add(&writes);
    assert!(waiting.all && waiting.list_again);
}

struct Client {
    wake: Waker,
    /// The worktrees that the client watches. A watch that the system starts
    /// after an unwatch or the end of the client does not keep it.
    wanted: BTreeMap<String, bool>,
    /// The change that waits for each worktree.
    waiting: BTreeMap<String, Paths>,
}

#[derive(Default)]
struct State {
    clients: HashMap<ClientId, Client>,
    /// The watched worktrees: their clients, and their watch, if the system
    /// took it.
    worktrees: HashMap<String, Watched>,
    // These watches never keep a file list current.
    registrations: HashMap<String, Watched>,
    /// Recent lists that had no watch at the start. Keep only the names,
    /// never a list that could miss a change.
    early: VecDeque<(String, Instant)>,
    /// The last generation of a watch (`Watches::generation`).
    generations: u64,
}

impl State {
    fn generation(&self, worktree: &str) -> Option<u64> {
        let watched = self.worktrees.get(worktree)?;
        watched._watch.as_ref().map(|_| watched.generation)
    }

    fn watches(&mut self, registrations_only: bool) -> &mut HashMap<String, Watched> {
        if registrations_only {
            &mut self.registrations
        } else {
            &mut self.worktrees
        }
    }

    fn release(&mut self, worktree: &str, client: ClientId, registrations_only: bool) {
        let watches = self.watches(registrations_only);
        if let Some(watched) = watches.get_mut(worktree) {
            watched.clients.remove(&client);
            if watched.clients.is_empty() {
                watches.remove(worktree);
            }
        }
    }

    fn next_generation(&mut self) -> u64 {
        self.generations += 1;
        self.generations
    }
}

struct Watched {
    clients: BTreeSet<ClientId>,
    /// The watch of the system. Its drop ends the watch and its thread.
    _watch: Option<Arc<Mutex<RecommendedWatcher>>>,
    /// A number that changes with each change of the worktree.
    generation: u64,
}

/// The watches of one engine.
#[derive(Default)]
pub struct Watches {
    state: Arc<Mutex<State>>,
}

/// A worktree to watch.
pub(crate) struct Spot {
    pub(crate) registrations_only: bool,
    /// The path of the worktree, as the protocol names it.
    pub(crate) worktree: String,
    pub(crate) root: PathBuf,
    /// The private folder of the engine, relative to this worktree.
    pub(crate) private: Option<PathBuf>,
    pub(crate) dir: Dir,
    /// The git directory of the worktree, and the common directory of its
    /// repository, for a worktree of git.
    pub(crate) git: Option<(PathBuf, PathBuf)>,
}

impl Watches {
    /// Adds a client to the watch of a worktree, and starts the watch of the
    /// system for its first client. It is safe to repeat. A watch that the
    /// system refuses goes to the log, and the client gets no change.
    pub(crate) fn watch(&self, spot: Spot, client: ClientId, wake: Waker) {
        let light = spot.registrations_only;
        {
            let mut state = locks::lock(&self.state);
            let known = state.clients.entry(client).or_insert_with(|| Client {
                wake: wake.clone(),
                wanted: BTreeMap::new(),
                waiting: BTreeMap::new(),
            });
            known.wake = wake;
            known.wanted.insert(spot.worktree.clone(), light);
            if let Some(watched) = state.watches(light).get_mut(&spot.worktree) {
                watched.clients.insert(client);
                state.release(&spot.worktree, client, !light);
                return;
            }
        }
        // The start reads the git status and the folders: the other clients
        // do not wait for it.
        let worktree = spot.worktree.clone();
        let watch = start(spot, Arc::downgrade(&self.state))
            .map_err(|error| eprintln!("The system refuses the watch of {worktree}: {error}."))
            .ok();
        let mut state = locks::lock(&self.state);
        // The client can stop or end in the meantime: then the watch ends.
        let wanted = state
            .clients
            .get(&client)
            .is_some_and(|known| known.wanted.get(&worktree) == Some(&light));
        if !wanted {
            return;
        }
        // Another client can start the same watch in the meantime: then this
        // one ends.
        // Keep the earlier watch until its replacement can take over.
        state.release(&worktree, client, !light);
        let generation = state.next_generation();
        state
            .watches(light)
            .entry(worktree)
            .or_insert(Watched {
                clients: BTreeSet::new(),
                _watch: watch,
                generation,
            })
            .clients
            .insert(client);
    }

    /// A number that changes with each change of a worktree that the system
    /// watches, and never comes again: a list of its files that the engine
    /// made with this number is current (`crate::file_lists`). None when the
    /// system does not watch the worktree, as no change would tell.
    pub(crate) fn generation(&self, worktree: &str) -> Option<u64> {
        locks::lock(&self.state).generation(worktree)
    }

    /// Record the gap under the same lock that publishes a new watch.
    /// A late start can then fill the cache for the next search.
    pub(crate) fn listing_generation(&self, worktree: &str) -> Option<u64> {
        const RECENT: usize = 32;
        let mut state = locks::lock(&self.state);
        let generation = state.generation(worktree);
        if generation.is_none() {
            state.early.retain(|(name, _)| name != worktree);
            if state.early.len() == RECENT {
                state.early.pop_front();
            }
            state.early.push_back((worktree.to_owned(), Instant::now()));
        }
        generation
    }

    pub(crate) fn take_early_list(&self, worktree: &str) -> bool {
        let mut state = locks::lock(&self.state);
        if state.generation(worktree).is_none() {
            return false;
        }
        let Some(index) = state.early.iter().position(|(name, _)| name == worktree) else {
            return false;
        };
        state
            .early
            .remove(index)
            .is_some_and(|(_, time)| time.elapsed() < crate::file_lists::IDLE)
    }

    /// Removes a client from the watch of a worktree, and ends the watch of
    /// the system after its last client. It is safe to repeat.
    pub fn unwatch(&self, worktree: &str, client: ClientId) {
        let mut state = locks::lock(&self.state);
        if let Some(known) = state.clients.get_mut(&client) {
            known.wanted.remove(worktree);
            known.waiting.remove(worktree);
        }
        state.release(worktree, client, true);
        state.release(worktree, client, false);
    }

    /// Removes a client from each watch, as at the end of its connection.
    pub fn forget(&self, client: ClientId) -> Vec<String> {
        let mut state = locks::lock(&self.state);
        let Some(known) = state.clients.remove(&client) else {
            return Vec::new();
        };
        for path in known.wanted.keys() {
            state.release(path, client, true);
            state.release(path, client, false);
        }
        known.wanted.into_keys().collect()
    }

    /// Takes the changes that wait for a client.
    pub fn take(&self, client: ClientId) -> Vec<Change> {
        let mut state = locks::lock(&self.state);
        let Some(known) = state.clients.get_mut(&client) else {
            return Vec::new();
        };
        std::mem::take(&mut known.waiting)
            .into_iter()
            .map(|(worktree, paths)| Change {
                worktree,
                listing_unchanged: !paths.list_again,
                paths: (!paths.all).then(|| paths.paths.into_iter().collect()),
            })
            .collect()
    }
}

/// Gives the paths to each client of the worktree, and tells it, with no
/// wait for a client.
fn deliver(state: &Mutex<State>, spot: &Spot, paths: &Paths) {
    let worktree = &spot.worktree;
    let mut state = locks::lock(state);
    let generation = state.next_generation();
    let State {
        clients,
        worktrees,
        registrations,
        ..
    } = &mut *state;
    let watches = if spot.registrations_only {
        registrations
    } else {
        worktrees
    };
    let Some(watched) = watches.get_mut(worktree) else {
        return;
    };
    watched.generation = generation;
    for id in &watched.clients {
        if let Some(client) = clients.get_mut(id) {
            client
                .waiting
                .entry(worktree.to_owned())
                .or_default()
                .add(paths);
            (client.wake)();
        }
    }
}

/// Starts the watch of the system of a worktree, and the thread that
/// collects its changes.
fn start(spot: Spot, state: Weak<Mutex<State>>) -> notify::Result<Arc<Mutex<RecommendedWatcher>>> {
    let (send, events) = mpsc::channel();
    let watcher = Arc::new(Mutex::new(RecommendedWatcher::new(
        move |event| {
            let _ = send.send(event);
        },
        notify::Config::default().with_follow_symlinks(false),
    )?));
    let registrations = spot
        .git
        .as_ref()
        .filter(|_| !spot.registrations_only)
        .and_then(|(_, common)| crate::git::worktrees::Registry::open(common));
    let mut sight = Sight {
        ignored: if spot.registrations_only {
            BTreeSet::new()
        } else {
            ignored(&spot)
        },
        nested: nested(&spot, registrations.as_ref()),
        registrations,
        registry: false,
        spot,
        watched: BTreeSet::new(),
    };
    {
        let mut system = locks::lock(&watcher);
        sight.watch_all(&mut system)?;
    }
    let weak = Arc::downgrade(&watcher);
    crate::sharing::spawn_shared(move || collect(&mut sight, &events, &weak, &state));
    Ok(watcher)
}

/// What the watch of one worktree sees.
struct Sight {
    spot: Spot,
    /// The folders that git ignores, relative to the worktree.
    ignored: BTreeSet<String>,
    nested: BTreeSet<String>,
    registrations: Option<crate::git::worktrees::Registry>,
    registry: bool,
    /// The folders with a watch of their own, on Linux.
    watched: BTreeSet<PathBuf>,
}

/// A linked checkout can be inside this worktree without being ignored.
fn nested(spot: &Spot, registry: Option<&crate::git::worktrees::Registry>) -> BTreeSet<String> {
    let Some(registry) = registry else {
        return BTreeSet::new();
    };
    registry
        .nested(&spot.root)
        .into_iter()
        .filter_map(|path| relative(path.as_path(), &spot.root))
        .filter(|name| !name.is_empty())
        .collect()
}

/// The folders that git ignores in a worktree: the ignored paths that end
/// with `/` in its status.
fn ignored(spot: &Spot) -> BTreeSet<String> {
    let Some((git_dir, _)) = &spot.git else {
        return BTreeSet::new();
    };
    crate::git::status(git_dir, &spot.root)
        .map(|changes| {
            changes
                .into_iter()
                .filter(|change| change.status == vvorkflow_protocol::GitStatus::Ignored)
                .filter_map(|change| change.path.strip_suffix('/').map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

/// The path relative to a folder, with `/` between the names, or none for
/// a path outside it.
fn relative(path: &Path, folder: &Path) -> Option<String> {
    let rest = path.strip_prefix(folder).ok()?;
    let mut name = String::with_capacity(rest.as_os_str().len());
    for part in rest.components() {
        let Component::Normal(part) = part else {
            return None;
        };
        if !name.is_empty() {
            name.push('/');
        }
        name.push_str(part.to_str()?);
    }
    Some(name)
}

/// What one event of the system tells.
enum Seen {
    Nothing,
    Registry,
    Info,
    Path(String),
    /// Each path can be new; `folder` is a changed folder, and `rules` an ignore
    /// rule that changed.
    All {
        folder: Option<PathBuf>,
        rules: bool,
    },
}

impl Sight {
    fn is_ignored(&self, path: &str) -> bool {
        if crate::names::in_stage(Path::new(path))
            || self
                .spot
                .private
                .as_ref()
                .is_some_and(|private| crate::starts_with_any_case(Path::new(path), private))
        {
            return true;
        }
        let mut name = path;
        loop {
            if crate::names::is_git(name.as_ref())
                || self.ignored.contains(name)
                || self.nested.contains(name)
            {
                return true;
            }
            let Some((parent, _)) = name.rsplit_once('/') else {
                return false;
            };
            name = parent;
        }
    }

    /// Starts the watches of the worktree and of its git data.
    fn watch_all(&mut self, system: &mut RecommendedWatcher) -> notify::Result<()> {
        if self.spot.registrations_only {
            if let Some((_, common)) = &self.spot.git {
                system.watch(common, RecursiveMode::NonRecursive)?;
                self.watch_registry(system);
            }
            return Ok(());
        }
        if cfg!(target_os = "linux") {
            self.watch_folders(system, "")?;
        } else {
            system.watch(&self.spot.root, RecursiveMode::Recursive)?;
        }
        if let Some((git_dir, common)) = &self.spot.git {
            system.watch(git_dir, RecursiveMode::NonRecursive)?;
            if common != git_dir {
                system.watch(common, RecursiveMode::NonRecursive)?;
            }
            let refs = common.join("refs");
            if refs.is_dir() {
                system.watch(&refs, RecursiveMode::Recursive)?;
            }
        }
        self.watch_info(system, false);
        self.watch_registry(system);
        Ok(())
    }

    // Watch the parent so a replacement of the exclude file keeps the watch.
    // The watch of the common directory reports a replacement of info itself.
    fn watch_info(&self, system: &mut RecommendedWatcher, replace: bool) {
        let Some((_, common)) = &self.spot.git else {
            return;
        };
        let info = common.join("info");
        if replace {
            let _ = system.unwatch(&info);
        }
        if info.symlink_metadata().is_ok_and(|meta| meta.is_dir())
            && let Err(error) = system.watch(&info, RecursiveMode::NonRecursive)
        {
            eprintln!(
                "The system refuses the watch of {}: {error}.",
                crate::paths::external(&info).display()
            );
        }
    }

    // Git creates this folder with the first worktree and can remove it
    // with the last. The common directory stays watched throughout.
    fn watch_registry(&mut self, system: &mut RecommendedWatcher) {
        let Some((_, common)) = &self.spot.git else {
            return;
        };
        let registry = common.join("worktrees");
        if !registry.symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
            self.registry = false;
        } else if !self.registry {
            self.registry = system.watch(&registry, RecursiveMode::Recursive).is_ok();
        }
    }

    /// On Linux, watches a folder of the worktree and each folder in it that
    /// git does not ignore, through the handle, with no link.
    fn watch_folders(
        &mut self,
        system: &mut RecommendedWatcher,
        folder: &str,
    ) -> notify::Result<()> {
        if self.is_ignored(folder) && !folder.is_empty() {
            return Ok(());
        }
        let path = self.spot.root.join(folder);
        if !self.watched.contains(&path) {
            system.watch(&path, RecursiveMode::NonRecursive)?;
            self.watched.insert(path);
        }
        let entries = if folder.is_empty() {
            self.spot.dir.entries()
        } else {
            self.spot.dir.read_dir(folder)
        };
        let Ok(entries) = entries else {
            return Ok(());
        };
        let mut folders = Vec::new();
        for entry in entries.flatten() {
            let is_folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
            if let (true, Ok(name)) = (is_folder, entry.file_name().into_string()) {
                folders.push(if folder.is_empty() {
                    name
                } else {
                    format!("{folder}/{name}")
                });
            }
        }
        for inner in folders {
            self.watch_folders(system, &inner)?;
        }
        Ok(())
    }

    // Inotify watches a directory by inode. A directory at the same path
    // after a removal or a move needs its own watch, even in the same batch.
    fn forget_folder(&mut self, system: &mut RecommendedWatcher, folder: &Path) {
        let stale: Vec<_> = self
            .watched
            .range(folder.to_owned()..)
            .take_while(|path| path.starts_with(folder))
            .cloned()
            .collect();
        for path in stale {
            self.watched.remove(&path);
            // The kernel can already have removed the watch.
            let _ = system.unwatch(&path);
        }
    }

    fn refresh_folders(
        &mut self,
        system: &mut RecommendedWatcher,
        folders: &BTreeSet<PathBuf>,
        rules: bool,
    ) {
        for folder in folders {
            self.forget_folder(system, folder);
        }
        if rules {
            let excluded: Vec<_> = self
                .ignored
                .iter()
                .chain(&self.nested)
                .map(|name| self.spot.root.join(name))
                .collect();
            for folder in excluded {
                self.forget_folder(system, &folder);
            }
            if let Err(error) = self.watch_folders(system, "") {
                eprintln!("The system refuses a folder watch: {error}.");
            }
        } else {
            for folder in folders {
                if let Some(name) = relative(folder, &self.spot.root)
                    && self
                        .spot
                        .dir
                        .symlink_metadata(&name)
                        .is_ok_and(|meta| meta.is_dir())
                    && let Err(error) = self.watch_folders(system, &name)
                {
                    eprintln!("The system refuses a folder watch: {error}.");
                }
            }
        }
    }

    fn see_path(&self, kind: &EventKind, path: &Path) -> Seen {
        let all = |folder, rules| Seen::All { folder, rules };
        // The git data that git names: a change there can change each status.
        if let Some((git_dir, common)) = &self.spot.git {
            let in_git = relative(path, git_dir);
            let in_common = relative(path, common);
            let named = |name: &Option<String>, names: &[&str]| {
                name.as_deref().is_some_and(|name| names.contains(&name))
            };
            // An add, move or removal changes a registration or its gitdir.
            // Ignore other checkouts' index and lock file traffic.
            if in_common
                .as_deref()
                .and_then(|s| s.strip_prefix("worktrees/"))
                .is_some_and(|name| {
                    !name.contains('/')
                        || name.ends_with("/gitdir")
                        || name.ends_with("/HEAD")
                        || name.ends_with("/commondir")
                })
                || named(&in_common, &["worktrees"])
            {
                return Seen::Registry;
            }
            if self.spot.registrations_only {
                return if named(&in_common, &["HEAD"]) {
                    Seen::Registry
                } else {
                    Seen::Nothing
                };
            }
            if named(&in_git, &["HEAD", "index"])
                || named(&in_common, &["HEAD", "packed-refs"])
                || in_common
                    .as_deref()
                    .is_some_and(|name| name == "refs" || name.starts_with("refs/"))
            {
                return all(None, false);
            }
            if named(&in_common, &["info"]) {
                return Seen::Info;
            }
            if named(&in_common, &["info/exclude"]) {
                return all(None, true);
            }
            if in_git.is_some() || in_common.is_some() {
                return Seen::Nothing;
            }
        }
        let Some(name) = relative(path, &self.spot.root) else {
            return Seen::Nothing;
        };
        if name.is_empty() {
            return all(None, true);
        }
        if self.is_ignored(&name) {
            return Seen::Nothing;
        }
        if name == ".gitignore" || name.ends_with("/.gitignore") {
            return all(None, true);
        }
        let is_folder = || std::fs::symlink_metadata(path).is_ok_and(|data| data.is_dir());
        match kind {
            EventKind::Create(CreateKind::Folder) | EventKind::Remove(RemoveKind::Folder) => {
                all(Some(path.to_owned()), false)
            }
            // A rename or an event of no kind of a folder, or of a path that
            // is gone and that can have been a folder.
            EventKind::Create(_)
            | EventKind::Remove(RemoveKind::Any | RemoveKind::Other)
            | EventKind::Modify(ModifyKind::Name(_)) => {
                if self.watched.contains(path) || is_folder() {
                    all(Some(path.to_owned()), false)
                } else if matches!(kind, EventKind::Create(_)) || path.exists() {
                    Seen::Path(name)
                } else {
                    all(None, false)
                }
            }
            _ => Seen::Path(name),
        }
    }
}

/// Collects the changes of each time of [`COLLECT`], and gives them to the
/// clients, until the watch ends.
fn collect(
    sight: &mut Sight,
    events: &Receiver<notify::Result<Event>>,
    watcher: &Weak<Mutex<RecommendedWatcher>>,
    state: &Weak<Mutex<State>>,
) {
    while let Ok(first) = events.recv() {
        let mut paths = Paths::default();
        let mut folders = BTreeSet::new();
        let mut info = false;
        let mut rules = false;
        let mut registry = false;
        let mut take = |event: notify::Result<Event>| {
            let Some(event) = event.ok().filter(|event| !event.need_rescan()) else {
                // A lost event can hide a replacement at any watched path.
                folders.insert(sight.spot.root.clone());
                info = true;
                registry = true;
                paths.invalidate();
                return true;
            };
            if matches!(event.kind, EventKind::Access(_)) {
                return false;
            }
            for path in &event.paths {
                match sight.see_path(&event.kind, path) {
                    Seen::Nothing => continue,
                    Seen::Registry => registry = true,
                    Seen::Info => info = true,
                    Seen::Path(path) => {
                        paths.changed(&sight.spot.dir, event.kind, path);
                        continue;
                    }
                    Seen::All {
                        folder,
                        rules: changed,
                    } => {
                        folders.extend(folder);
                        rules |= changed;
                    }
                }
                paths.invalidate();
            }
            paths.all || !paths.paths.is_empty()
        };
        // Only a change that clients can see starts the collection period.
        if !take(first) {
            continue;
        }
        let deadline = Instant::now() + COLLECT;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            match events.recv_timeout(left) {
                Ok(event) => {
                    take(event);
                }
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        // A worktree whose path no longer leads to its handle can be another.
        if sight.spot.registrations_only {
            if registry && let Some(watcher) = watcher.upgrade() {
                sight.watch_registry(&mut locks::lock(&watcher));
            }
        } else if !same_folder(&sight.spot.dir, &sight.spot.root) {
            paths.invalidate();
        } else if info || registry || rules || !folders.is_empty() {
            let Some(watcher) = watcher.upgrade() else {
                return;
            };
            if info {
                sight.watch_info(&mut locks::lock(&watcher), true);
            }
            if registry {
                sight.watch_registry(&mut locks::lock(&watcher));
                sight.nested = nested(&sight.spot, sight.registrations.as_ref());
            }
            // Git lists only existing ignored folders. A new folder can
            // match a rule that was already in force before it appeared.
            sight.ignored = ignored(&sight.spot);
            if cfg!(target_os = "linux") {
                sight.refresh_folders(
                    &mut locks::lock(&watcher),
                    &folders,
                    rules || info || registry,
                );
            }
        }
        let Some(state) = state.upgrade() else {
            return;
        };
        deliver(&state, &sight.spot, &paths);
    }
}
