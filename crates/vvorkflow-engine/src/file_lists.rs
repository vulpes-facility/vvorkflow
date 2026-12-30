//! The lists of the files of the worktrees of git, which Quick Open and the
//! search share (`docs/architecture/tools.md`, "Search", and
//! `docs/architecture/limits.md`).
//!
//! `git ls-files --others` walks the whole worktree for the untracked files,
//! which takes about a second for 100,000 files. So the engine keeps one
//! list for each watched worktree:
//!
//! 1. A change of the watch of the worktree makes the list stale, and the
//!    next use builds it again, whole: an edit of `.gitignore` and a new
//!    untracked file stay exact.
//! 2. The requests that need one list of one generation at the same time
//!    share its build. A request of another generation starts its own build.
//!    A request that stops leaves the build; the last one that leaves ends
//!    it and kills its git process.
//! 3. A list that no request used for [`IDLE`] goes, so an idle engine keeps
//!    no list.
//! 4. A list of more than [`MAX_BYTES`] serves its requests and goes.
//!
//! A worktree with no watch keeps no list: each use builds its own, and the
//! requests at the same time share it.

use std::collections::HashMap;
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant};
use vvorkflow_protocol::locks;

use vvorkflow_protocol::EngineError;

/// The time after which a list that no request used goes.
pub(crate) const IDLE: Duration = Duration::from_secs(5 * 60);
/// The most bytes of a list that stays: its paths and 4 bytes for each.
pub(crate) const MAX_BYTES: usize = 64 * 1024 * 1024;
/// How often a waiting request checks whether it stopped.
const POLL: Duration = Duration::from_millis(20);

/// The paths of a worktree, sorted, each once, in one text: each path and
/// the offset of its end.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct FileList {
    text: String,
    ends: Vec<u32>,
}

impl FileList {
    /// The list of the output of `git ls-files -z`: the paths that are
    /// UTF-8, sorted, each once, as a file with a conflict is in the index
    /// once for each side.
    pub(crate) fn from_git(output: &[u8]) -> FileList {
        let mut paths: Vec<&str> = output
            .split(|byte| *byte == 0)
            .filter(|path| !path.is_empty())
            .filter_map(|path| std::str::from_utf8(path).ok())
            .collect();
        paths.sort_unstable();
        paths.dedup();
        let mut list = FileList {
            text: String::with_capacity(paths.iter().map(|path| path.len()).sum()),
            ends: Vec::with_capacity(paths.len()),
        };
        for path in paths {
            list.text.push_str(path);
            // The output of git is far less than 4 GiB.
            list.ends.push(list.text.len() as u32);
        }
        list
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = &str> + '_ {
        let starts = std::iter::once(0).chain(self.ends.iter().copied());
        starts
            .zip(self.ends.iter().copied())
            .map(|(start, end)| &self.text[start as usize..end as usize])
    }

    /// The memory of the list: its text, and 4 bytes for each path.
    pub(crate) fn bytes(&self) -> usize {
        self.text.len() + self.ends.len() * 4
    }
}

/// The paths of a list, owned, for a user that takes owned paths.
pub(crate) struct ListPaths {
    list: Arc<FileList>,
    next: usize,
}

impl ListPaths {
    pub(crate) fn new(list: Arc<FileList>) -> ListPaths {
        ListPaths { list, next: 0 }
    }
}

impl Iterator for ListPaths {
    type Item = String;

    fn next(&mut self) -> Option<String> {
        let end = *self.list.ends.get(self.next)? as usize;
        let start = match self.next {
            0 => 0,
            index => self.list.ends[index - 1] as usize,
        };
        self.next += 1;
        Some(self.list.text[start..end].to_owned())
    }
}

/// The process of a build, which the last request that leaves kills.
#[derive(Clone, Default)]
pub(crate) struct Process(Arc<Mutex<ProcessState>>);

#[derive(Default)]
struct ProcessState {
    child: Option<Child>,
    killed: bool,
}

impl Process {
    /// Keeps the process of the build, or kills it at once when the build
    /// already ended.
    pub(crate) fn hold(&self, mut child: Child) {
        let mut state = locks::lock(&self.0);
        if state.killed {
            let _ = child.kill();
            let _ = child.wait();
        } else {
            state.child = Some(child);
        }
    }

    /// Gives the process back, for its exit status, or none when the build
    /// ended and killed it.
    pub(crate) fn release(&self) -> Option<Child> {
        locks::lock(&self.0).child.take()
    }

    fn kill(&self) {
        let mut state = locks::lock(&self.0);
        state.killed = true;
        if let Some(child) = state.child.as_mut() {
            let _ = child.kill();
        }
    }
}

/// One build of a list, which its requests of the same generation share.
struct Build {
    /// The generation of the watch that the build lists, or none with no
    /// watch.
    generation: Option<u64>,
    state: Mutex<BuildState>,
    done: Condvar,
    process: Process,
}

#[derive(Default)]
struct BuildState {
    result: Option<Result<Arc<FileList>, EngineError>>,
    /// The requests that wait for it.
    waiters: usize,
    ended: bool,
}

enum Slot {
    Ready {
        list: Arc<FileList>,
        generation: u64,
        used: Instant,
    },
    Building(Arc<Build>),
}

/// The lists of the engine, by worktree.
pub(crate) struct FileLists {
    slots: Mutex<HashMap<String, Slot>>,
    idle: Duration,
    /// Whether the thread that drops the idle lists runs.
    sweeping: Mutex<bool>,
    #[cfg(test)]
    builds: std::sync::atomic::AtomicUsize,
}

impl FileLists {
    pub(crate) fn new(idle: Duration) -> Arc<FileLists> {
        Arc::new(FileLists {
            slots: Mutex::new(HashMap::new()),
            idle,
            sweeping: Mutex::new(false),
            #[cfg(test)]
            builds: std::sync::atomic::AtomicUsize::new(0),
        })
    }

    /// Drop the list when the last file watch stops. A build already in
    /// progress still answers its callers but can no longer fill this slot.
    pub(crate) fn release(&self, key: &str, watched: impl FnOnce() -> bool) {
        let mut slots = locks::lock(&self.slots);
        if slots.contains_key(key) && !watched() {
            slots.remove(key);
        }
    }

    /// The list of `key`. `generation` is the count of the changes of the
    /// watch of the worktree, or none when no watch runs: a list with the
    /// same generation is current. Otherwise `build` makes the list on a
    /// thread of its own, which the requests at the same time of the same
    /// generation share; it
    /// gives its process to the [`Process`], so that the last request that
    /// stops can kill it.
    ///
    /// Returns none when `stop` is set before the list is there.
    pub(crate) fn get(
        self: &Arc<Self>,
        key: &str,
        generation: Option<u64>,
        stop: &AtomicBool,
        build: impl FnOnce(&Process) -> Result<FileList, EngineError> + Send + 'static,
    ) -> Result<Option<Arc<FileList>>, EngineError> {
        let shared = {
            let mut slots = locks::lock(&self.slots);
            match slots.get_mut(key) {
                Some(Slot::Ready {
                    list,
                    generation: kept,
                    used,
                }) if Some(*kept) == generation => {
                    *used = Instant::now();
                    return Ok(Some(Arc::clone(list)));
                }
                // A build of another generation lists an older or a newer
                // state of the worktree: this request starts its own build,
                // and the late list of the other build does not take its
                // slot (`keep`).
                Some(Slot::Building(build))
                    if build.generation == generation && Self::join(build) =>
                {
                    Arc::clone(build)
                }
                _ => {
                    let shared = Arc::new(Build {
                        generation,
                        state: Mutex::new(BuildState {
                            waiters: 1,
                            ..BuildState::default()
                        }),
                        done: Condvar::new(),
                        process: Process::default(),
                    });
                    slots.insert(key.to_owned(), Slot::Building(Arc::clone(&shared)));
                    self.start(key, Arc::clone(&shared), build);
                    shared
                }
            }
        };
        self.wait(key, &shared, stop)
    }

    /// Waits for a build that runs, unless its last request just ended it
    /// and its slot did not go yet.
    fn join(build: &Build) -> bool {
        let mut state = locks::lock(&build.state);
        let running = !state.ended || state.result.is_some();
        if running {
            state.waiters += 1;
        }
        running
    }

    fn start(
        self: &Arc<Self>,
        key: &str,
        shared: Arc<Build>,
        build: impl FnOnce(&Process) -> Result<FileList, EngineError> + Send + 'static,
    ) {
        #[cfg(test)]
        self.builds.fetch_add(1, Ordering::Relaxed);
        let lists = Arc::downgrade(self);
        let key = key.to_owned();
        crate::sharing::spawn_shared(move || {
            let result = build(&shared.process).map(Arc::new);
            if locks::lock(&shared.state).ended {
                return;
            }
            // The lock of the lists comes before the lock of a build, as in
            // `get`.
            if let Some(lists) = lists.upgrade() {
                lists.keep(&key, &shared, &result);
            }
            let mut state = locks::lock(&shared.state);
            if state.ended {
                return;
            }
            state.ended = true;
            state.result = Some(result);
            shared.done.notify_all();
        });
    }

    /// Keeps the list of a build that ended, when its worktree has a watch
    /// and the list is not too large; otherwise the next use builds again.
    fn keep(
        self: &Arc<Self>,
        key: &str,
        shared: &Arc<Build>,
        result: &Result<Arc<FileList>, EngineError>,
    ) {
        let mut slots = locks::lock(&self.slots);
        let ours =
            matches!(slots.get(key), Some(Slot::Building(build)) if Arc::ptr_eq(build, shared));
        if !ours {
            return;
        }
        match (result, shared.generation) {
            (Ok(list), Some(generation)) if list.bytes() <= MAX_BYTES => {
                slots.insert(
                    key.to_owned(),
                    Slot::Ready {
                        list: Arc::clone(list),
                        generation,
                        used: Instant::now(),
                    },
                );
                drop(slots);
                self.sweep_later();
            }
            _ => {
                slots.remove(key);
            }
        }
    }

    fn wait(
        &self,
        key: &str,
        shared: &Arc<Build>,
        stop: &AtomicBool,
    ) -> Result<Option<Arc<FileList>>, EngineError> {
        let mut state = locks::lock(&shared.state);
        loop {
            if let Some(result) = &state.result {
                return result.clone().map(Some);
            }
            if stop.load(Ordering::Relaxed) {
                state.waiters -= 1;
                if state.waiters == 0 && !state.ended {
                    // No request waits for the list any more: the build ends
                    // with no list, and its git process goes.
                    state.ended = true;
                    drop(state);
                    shared.process.kill();
                    let mut slots = locks::lock(&self.slots);
                    if matches!(slots.get(key), Some(Slot::Building(build)) if Arc::ptr_eq(build, shared))
                    {
                        slots.remove(key);
                    }
                }
                return Ok(None);
            }
            state = locks::wait_timeout(&shared.done, state, POLL).0;
        }
    }

    /// Starts the thread that drops the idle lists, unless it runs.
    fn sweep_later(self: &Arc<Self>) {
        let mut sweeping = locks::lock(&self.sweeping);
        if *sweeping {
            return;
        }
        *sweeping = true;
        let lists = Arc::downgrade(self);
        let idle = self.idle;
        crate::sharing::spawn_shared(move || sweep(&lists, idle));
    }

    #[cfg(test)]
    fn kept(&self) -> usize {
        locks::lock(&self.slots)
            .values()
            .filter(|slot| matches!(slot, Slot::Ready { .. }))
            .count()
    }
}

/// Drops each list that no request used for `idle`, and ends when no list
/// stays or the engine ends.
fn sweep(lists: &Weak<FileLists>, idle: Duration) {
    loop {
        let next = {
            let Some(lists) = lists.upgrade() else {
                return;
            };
            let mut slots = locks::lock(&lists.slots);
            slots.retain(|_, slot| match slot {
                Slot::Ready { used, .. } => used.elapsed() < idle,
                Slot::Building(_) => true,
            });
            let oldest = slots
                .values()
                .filter_map(|slot| match slot {
                    Slot::Ready { used, .. } => Some(*used),
                    Slot::Building(_) => None,
                })
                .min();
            let Some(oldest) = oldest else {
                // The flag changes under the lock of the lists, so a list
                // that comes now starts the next thread.
                *locks::lock(&lists.sweeping) = false;
                return;
            };
            (oldest + idle).saturating_duration_since(Instant::now())
        };
        std::thread::sleep(next + Duration::from_millis(10));
    }
}

// A test thread is a caller of the engine, as a thread of the engine process is.
#[allow(clippy::disallowed_methods)]
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn list(paths: &[&str]) -> FileList {
        FileList::from_git(paths.join("\0").as_bytes())
    }

    static NEVER: AtomicBool = AtomicBool::new(false);

    use crate::Engine;
    use vvorkflow_protocol::{OpenFolder, SearchFiles, SearchText, WatchWorktree};

    fn repository(trees: usize) -> (tempfile::TempDir, Engine, Vec<String>) {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().canonicalize().unwrap();
        let main = base.join("app");
        std::fs::create_dir(&main).unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git")
                .current_dir(&main)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .args([
                    "-c",
                    "user.name=vvorkflow",
                    "-c",
                    "user.email=vvorkflow@example.com",
                ])
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        git(&["init", "-q"]);
        std::fs::write(main.join("notes.txt"), "a search result\n").unwrap();
        git(&["add", "notes.txt"]);
        git(&["commit", "-qm", "start"]);
        for i in 1..trees {
            git(&["worktree", "add", "-q", "--detach", &format!("../tree{i}")]);
        }
        let engine = Engine::new(&base).unwrap();
        let repo = engine
            .open_folder(OpenFolder {
                path: main.to_str().unwrap().into(),
            })
            .unwrap();
        let paths: Vec<_> = repo.worktrees.into_iter().map(|w| w.path).collect();
        assert_eq!(paths.len(), trees);
        (temp, engine, paths)
    }

    #[test]
    fn the_first_search_does_not_wait_or_keep_a_list_from_before_the_watch() {
        let (_temp, engine, paths) = repository(1);
        let tree = &paths[0];
        let list = |query: &str| {
            engine
                .search_files(
                    &SearchFiles {
                        worktrees: paths.clone(),
                        query: query.into(),
                    },
                    &NEVER,
                )
                .unwrap()
                .files
        };
        let search = |query: &str| {
            let mut count = 0;
            engine
                .search_text(
                    &SearchText {
                        worktree: tree.clone(),
                        query: query.into(),
                        ..Default::default()
                    },
                    &NEVER,
                    |page| count += page.len(),
                )
                .unwrap();
            count
        };
        let watch = |registrations_only| {
            engine
                .watch_worktree(
                    &WatchWorktree {
                        worktree: tree.clone(),
                        registrations_only,
                    },
                    1,
                    Arc::new(|| {}),
                )
                .unwrap();
        };
        let builds = || engine.file_lists.builds.load(Ordering::Relaxed);
        watch(true);
        assert_eq!(list("not").len(), 1);
        assert_eq!(engine.file_lists.kept(), 0);
        std::fs::write(std::path::Path::new(tree).join("new.md"), "between").unwrap();
        // Even another request while the watch is pending sees the edit.
        assert_eq!(search("between"), 1);
        std::fs::write(std::path::Path::new(tree).join("new.txt"), "between").unwrap();
        assert_eq!(builds(), 2);
        watch(false);
        assert_eq!(builds(), 3);
        assert_eq!(engine.file_lists.kept(), 1);
        for _ in 0..2 {
            watch(false);
            assert_eq!(list("new").len(), 2);
            assert_eq!(search("between"), 2);
            assert_eq!(builds(), 3, "unchanged searches reuse the watched list");
        }
        watch(true);
        assert_eq!(engine.file_lists.kept(), 0);
        engine.forget_watches(1);
    }

    #[test]
    fn thirty_watched_trees_list_once_for_quick_open_and_text_search() {
        let (_temp, engine, paths) = repository(30);
        let watch = |tree: &str, registrations_only, client| {
            engine
                .watch_worktree(
                    &WatchWorktree {
                        worktree: tree.to_owned(),
                        registrations_only,
                    },
                    client,
                    Arc::new(|| {}),
                )
                .unwrap();
        };
        let count = || engine.file_lists.builds.load(Ordering::Relaxed);
        watch(&paths[0], true, 1);
        assert!(engine.watches.generation(&paths[0]).is_none());
        assert_eq!(count(), 0);
        for path in &paths {
            watch(path, false, 1);
        }
        for text in ["not", "notes"] {
            let result = engine
                .search_files(
                    &SearchFiles {
                        worktrees: paths.clone(),
                        query: text.into(),
                    },
                    &NEVER,
                )
                .unwrap();
            assert_eq!(result.files.len(), 30);
            assert_eq!(count(), 30, "Quick Open {text}");
        }
        for text in ["search", "result"] {
            for tree in &paths {
                let mut matches = 0;
                engine
                    .search_text(
                        &SearchText {
                            worktree: tree.clone(),
                            query: text.into(),
                            ..Default::default()
                        },
                        &NEVER,
                        |found| matches += found.len(),
                    )
                    .unwrap();
                assert_eq!(matches, 1);
            }
            assert_eq!(count(), 30, "Search {text}");
        }
        watch(&paths[1], false, 2);
        watch(&paths[0], true, 1);
        assert_eq!(engine.file_lists.kept(), 29);
        for path in &paths[1..] {
            engine.unwatch_worktree(path, 1);
        }
        assert_eq!(engine.file_lists.kept(), 1);
        engine.forget_watches(2);
        assert_eq!(engine.file_lists.kept(), 0);
        engine.forget_watches(1);
    }

    #[test]
    fn a_list_keeps_its_paths_sorted_once_in_one_text() {
        let list = FileList::from_git(b"b.txt\0a/c.txt\0b.txt\0\0z\xff\0a.txt\0");
        assert_eq!(
            list.iter().collect::<Vec<_>>(),
            ["a.txt", "a/c.txt", "b.txt"]
        );
        assert_eq!(list.bytes(), "a.txta/c.txtb.txt".len() + 3 * 4);
        let owned: Vec<String> = ListPaths::new(Arc::new(list)).collect();
        assert_eq!(owned, ["a.txt", "a/c.txt", "b.txt"]);
        assert_eq!(FileList::from_git(b"").iter().count(), 0);
    }

    #[test]
    fn a_list_serves_its_generation_and_a_change_builds_it_again() {
        let lists = FileLists::new(IDLE);
        let get = |generation, paths: &'static [&'static str]| {
            lists
                .get("w", generation, &NEVER, move |_| Ok(list(paths)))
                .unwrap()
                .unwrap()
        };
        let first = get(Some(1), &["a"]);
        let again = get(Some(1), &["b"]);
        assert!(Arc::ptr_eq(&first, &again));
        assert_eq!(lists.builds.load(Ordering::Relaxed), 1);
        // A change of the watch makes the list stale.
        let changed = get(Some(2), &["a", "b"]);
        assert_eq!(changed.iter().collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!(lists.builds.load(Ordering::Relaxed), 2);
        // A worktree with no watch keeps no list.
        get(None, &["c"]);
        get(None, &["c"]);
        assert_eq!(lists.builds.load(Ordering::Relaxed), 4);
        assert_eq!(lists.kept(), 0);
    }

    #[test]
    fn a_list_that_no_request_uses_goes() {
        let lists = FileLists::new(Duration::from_millis(100));
        lists
            .get("w", Some(1), &NEVER, |_| Ok(list(&["a"])))
            .unwrap();
        assert_eq!(lists.kept(), 1);
        let deadline = Instant::now() + Duration::from_secs(5);
        while lists.kept() > 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(lists.kept(), 0);
        // The next list starts the drop again.
        lists
            .get("w", Some(1), &NEVER, |_| Ok(list(&["a"])))
            .unwrap();
        assert_eq!(lists.kept(), 1);
        while lists.kept() > 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(lists.kept(), 0);
    }

    #[test]
    fn the_requests_at_the_same_time_share_one_build() {
        let lists = FileLists::new(IDLE);
        let (started, build_started) = mpsc::channel();
        let (release, wait) = mpsc::channel::<()>();
        let first = {
            let lists = Arc::clone(&lists);
            std::thread::spawn(move || {
                lists.get("w", Some(1), &NEVER, move |_| {
                    started.send(()).unwrap();
                    wait.recv().unwrap();
                    Ok(list(&["a"]))
                })
            })
        };
        build_started.recv().unwrap();
        // The requests that come while the build runs wait for it.
        let others: Vec<_> = (0..4)
            .map(|_| {
                let lists = Arc::clone(&lists);
                std::thread::spawn(move || lists.get("w", Some(1), &NEVER, |_| unreachable!()))
            })
            .collect();
        std::thread::sleep(Duration::from_millis(50));
        release.send(()).unwrap();
        let list = first.join().unwrap().unwrap().unwrap();
        for other in others {
            let shared = other.join().unwrap().unwrap().unwrap();
            assert!(Arc::ptr_eq(&list, &shared));
        }
        assert_eq!(lists.builds.load(Ordering::Relaxed), 1);
        assert_eq!(list.iter().collect::<Vec<_>>(), ["a"]);
    }

    #[test]
    fn a_request_of_another_generation_does_not_join_a_build_that_runs() {
        let lists = FileLists::new(IDLE);
        let (started, build_started) = mpsc::channel();
        let (release, wait) = mpsc::channel::<()>();
        // A build of generation 1 that holds until the end of the test.
        let old = {
            let lists = Arc::clone(&lists);
            std::thread::spawn(move || {
                lists.get("w", Some(1), &NEVER, move |_| {
                    started.send(()).unwrap();
                    wait.recv().unwrap();
                    Ok(list(&["old.txt"]))
                })
            })
        };
        build_started.recv().unwrap();
        // A change of the watch, and a worktree with no watch, each build
        // their own list while the old build runs.
        let request = |generation, path: &'static str| {
            let (sent, received) = mpsc::channel();
            let lists = Arc::clone(&lists);
            std::thread::spawn(move || {
                let _ = sent.send(lists.get("w", generation, &NEVER, move |_| Ok(list(&[path]))));
            });
            received
        };
        let new = request(Some(2), "new.txt").recv_timeout(Duration::from_secs(10));
        let unwatched = request(None, "none.txt").recv_timeout(Duration::from_secs(10));
        release.send(()).unwrap();
        type Got = Result<Option<Arc<FileList>>, EngineError>;
        let paths = |result: Result<Got, mpsc::RecvTimeoutError>| {
            let list = result
                .expect("the request waited for the build of generation 1")
                .unwrap()
                .unwrap();
            list.iter().map(str::to_owned).collect::<Vec<_>>()
        };
        assert_eq!(paths(new), ["new.txt"]);
        assert_eq!(paths(unwatched), ["none.txt"]);
        // The old build serves its own request, and its late list does not
        // take the place of a newer one.
        let old = old.join().unwrap().unwrap().unwrap();
        assert_eq!(old.iter().collect::<Vec<_>>(), ["old.txt"]);
        let current = lists
            .get("w", Some(2), &NEVER, |_| Ok(list(&["new.txt"])))
            .unwrap()
            .unwrap();
        assert_eq!(current.iter().collect::<Vec<_>>(), ["new.txt"]);
        let kept = lists
            .get("w", Some(2), &NEVER, |_| unreachable!())
            .unwrap()
            .unwrap();
        assert!(Arc::ptr_eq(&current, &kept));
    }

    #[test]
    fn the_last_request_that_stops_kills_the_process_of_the_build() {
        let lists = FileLists::new(IDLE);
        let (started, process_started) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let (ended, build_ended) = mpsc::channel();
        let request = {
            let (lists, stop) = (Arc::clone(&lists), Arc::clone(&stop));
            std::thread::spawn(move || {
                lists.get("w", None, &stop, move |process| {
                    // A process that would run for a minute.
                    let child = if cfg!(windows) {
                        std::process::Command::new("ping")
                            .args(["-n", "60", "127.0.0.1"])
                            .stdout(std::process::Stdio::null())
                            .spawn()
                    } else {
                        std::process::Command::new("sleep").arg("60").spawn()
                    }
                    .unwrap();
                    process.hold(child);
                    started.send(()).unwrap();
                    let at = Instant::now();
                    // The build waits for its process, as it reads its output.
                    while at.elapsed() < Duration::from_secs(30) {
                        let Some(mut child) = process.release() else {
                            break;
                        };
                        if child.try_wait().unwrap().is_some() {
                            break;
                        }
                        process.hold(child);
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    ended.send(at.elapsed()).unwrap();
                    Ok(FileList::default())
                })
            })
        };
        process_started.recv().unwrap();
        stop.store(true, Ordering::Relaxed);
        assert_eq!(request.join().unwrap().unwrap(), None);
        let took = build_ended.recv_timeout(Duration::from_secs(30)).unwrap();
        assert!(took < Duration::from_secs(10), "{took:?}");
        assert_eq!(locks::lock(&lists.slots).len(), 0);
    }
}
