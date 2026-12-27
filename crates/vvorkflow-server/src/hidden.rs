//! The workspaces that the owner hides from the other devices
//! (`docs/architecture/peers.md`, "Shared workspaces"). The list is
//! `.vvorkflow/state/hidden-workspaces.json` in the projects root, beside
//! the approvals and the recent workspaces of the same root, and the marker
//! `.vvorkflow/access-initialized` of the same root tells that a list was
//! made: a list that then goes missing or cannot be read hides each
//! workspace, until the owner resets it. A lock file beside the list orders
//! each read and change of the two files across the stores and the
//! processes of the root.

use std::collections::BTreeSet;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use vvorkflow_engine::{HiddenWorkspaces, RealPath, same_workspace_key};

/// The list in the projects root.
pub(crate) const LIST: &str = ".vvorkflow/state/hidden-workspaces.json";

/// The lock of the list, beside it.
const LOCK: &str = ".vvorkflow/state/hidden-workspaces.lock";

/// The marker in the projects root.
pub(crate) const MARKER: &str = ".vvorkflow/access-initialized";

/// The largest list that the store reads.
const MAX_LIST: u64 = 1024 * 1024;

/// The longest wait for the lock: a store that waits longer fails, and a
/// failed read hides each workspace.
const LOCK_TIME: Duration = Duration::from_secs(2);

#[derive(Default, Serialize, Deserialize)]
struct HiddenFile {
    workspaces: BTreeSet<String>,
}

/// The list of the hidden workspaces of a projects root, its marker and its
/// lock.
pub struct HiddenStore {
    list: PathBuf,
    marker: PathBuf,
    lock: PathBuf,
    /// The longest wait for the lock.
    wait: Duration,
}

impl HiddenStore {
    /// The store of the projects root at `projects`.
    pub fn new(projects: &Path) -> HiddenStore {
        HiddenStore {
            list: projects.join(LIST),
            marker: projects.join(MARKER),
            lock: projects.join(LOCK),
            wait: LOCK_TIME,
        }
    }

    /// A store that waits up to `wait` for the lock, for a test of the order
    /// of the changes that must not depend on the speed of the disk.
    #[cfg(test)]
    fn waiting(projects: &Path, wait: Duration) -> HiddenStore {
        HiddenStore {
            wait,
            ..HiddenStore::new(projects)
        }
    }

    /// The store of the engine of the projects root `projects`.
    pub fn of_engine(projects: &RealPath) -> Arc<dyn HiddenWorkspaces> {
        Arc::new(HiddenStore::new(projects.as_path()))
    }

    /// Takes the lock of the list until the file drops. The lock of the
    /// system orders also two stores of one process, because each one opens
    /// the file itself.
    fn held(&self) -> Result<File, String> {
        let failed = |failure: std::io::Error| {
            format!(
                "The list of the hidden workspaces cannot be locked, so each workspace is hidden: {}: {failure}.",
                self.lock.display()
            )
        };
        if let Some(folder) = self.lock.parent() {
            std::fs::create_dir_all(folder).map_err(failed)?;
        }
        let file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(&self.lock)
            .map_err(failed)?;
        let deadline = Instant::now() + self.wait;
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(file),
                Err(std::fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(std::fs::TryLockError::WouldBlock) => {
                    return Err(failed(std::io::ErrorKind::TimedOut.into()));
                }
                Err(std::fs::TryLockError::Error(failure)) => return Err(failed(failure)),
            }
        }
    }

    /// The list now, by the rules of the marker: with no list and no
    /// marker, an empty list goes in place first, and then the marker; a
    /// valid list with no marker makes the marker again. Call it with the
    /// lock held.
    fn current(&self) -> Result<HiddenFile, String> {
        let marked = self
            .marker
            .try_exists()
            .map_err(|failure| self.unreadable(&failure.to_string()))?;
        match self.read() {
            Ok(Some(file)) => {
                if !marked {
                    self.mark()?;
                }
                Ok(file)
            }
            Ok(None) if marked => Err(format!(
                "{} is missing, so each workspace is hidden. Reset the list of the hidden workspaces to show them again.",
                self.list.display()
            )),
            Ok(None) => {
                let file = HiddenFile::default();
                self.save(&file)?;
                Ok(file)
            }
            Err(problem) => Err(self.unreadable(&problem)),
        }
    }

    fn unreadable(&self, problem: &str) -> String {
        format!(
            "The list of the hidden workspaces cannot be read, so each workspace is hidden. Reset the list to show them again. {problem}"
        )
    }

    /// The list, or none when no file is there.
    fn read(&self) -> Result<Option<HiddenFile>, String> {
        let failed =
            |failure: &dyn std::fmt::Display| format!("{}: {failure}", self.list.display());
        let file = match File::open(&self.list) {
            Ok(file) => file,
            Err(failure) if failure.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(failure) => return Err(failed(&failure)),
        };
        let mut data = Vec::new();
        file.take(MAX_LIST + 1)
            .read_to_end(&mut data)
            .map_err(|failure| failed(&failure))?;
        if data.len() as u64 > MAX_LIST {
            return Err(failed(&"The file is too large."));
        }
        serde_json::from_slice(&data)
            .map(Some)
            .map_err(|failure| failed(&failure))
    }

    /// Writes the marker in the private folder of the projects root.
    fn mark(&self) -> Result<(), String> {
        let failed = |failure: std::io::Error| {
            format!(
                "The engine cannot write {}: {failure}.",
                self.marker.display()
            )
        };
        if let Some(folder) = self.marker.parent() {
            std::fs::create_dir_all(folder).map_err(failed)?;
        }
        std::fs::write(&self.marker, b"").map_err(failed)?;
        Ok(())
    }

    /// Writes the list at once, and then the marker: a new file in the same
    /// folder takes the place of the old one, so a reader never sees half
    /// of it.
    fn save(&self, file: &HiddenFile) -> Result<(), String> {
        let failed = |failure: &dyn std::fmt::Display| {
            format!(
                "The engine cannot write {}: {failure}.",
                self.list.display()
            )
        };
        let folder = self
            .list
            .parent()
            .ok_or_else(|| failed(&"The file has no folder."))?;
        std::fs::create_dir_all(folder).map_err(|failure| failed(&failure))?;
        let mut temporary =
            tempfile::NamedTempFile::new_in(folder).map_err(|failure| failed(&failure))?;
        serde_json::to_writer_pretty(&mut temporary, file).map_err(|failure| failed(&failure))?;
        temporary
            .write_all(b"\n")
            .map_err(|failure| failed(&failure))?;
        temporary
            .as_file()
            .sync_all()
            .map_err(|failure| failed(&failure))?;
        temporary
            .persist(&self.list)
            .map_err(|failure| failed(&failure.error))?;
        self.mark()
    }
}

/// Watches the list of the projects root of `engine`: each change of the
/// file makes the policy of the engine again, on a blocking thread. So an
/// engine that keeps the connections of other devices after a handover
/// ends the ones that a hide on the primary engine takes away. The watch
/// ends when the value drops; none when the folder of the list, which the
/// store makes at its first read, cannot be watched.
pub(crate) fn watch(engine: &Arc<vvorkflow_engine::Engine>) -> Option<notify::RecommendedWatcher> {
    use notify::{EventKind, RecursiveMode, Watcher};
    let list = engine.canonical_projects_root().as_path().join(LIST);
    let folder = list.parent()?.to_path_buf();
    let name = list.file_name()?.to_owned();
    let engine = Arc::downgrade(engine);
    let runtime = tokio::runtime::Handle::try_current().ok()?;
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let changed = match &event {
            Ok(event) => {
                !matches!(event.kind, EventKind::Access(_))
                    && event
                        .paths
                        .iter()
                        .any(|path| path.file_name() == Some(name.as_os_str()))
            }
            Err(_) => true,
        };
        if changed && let Some(engine) = engine.upgrade() {
            runtime.spawn_blocking(move || engine.refresh_sharing());
        }
    })
    .ok()?;
    watcher.watch(&folder, RecursiveMode::NonRecursive).ok()?;
    Some(watcher)
}

impl HiddenWorkspaces for HiddenStore {
    fn hidden(&self) -> Result<BTreeSet<String>, String> {
        let _held = self.held()?;
        self.current().map(|file| file.workspaces)
    }

    fn set_hidden(&self, key: &str, hidden: bool) -> Result<(), String> {
        let _held = self.held()?;
        let mut file = self.current()?;
        if hidden {
            file.workspaces.insert(key.to_owned());
        } else {
            file.workspaces
                .retain(|known| !same_workspace_key(known, key));
        }
        self.save(&file)
    }

    /// Replaces only a list that cannot be read: a list that reads again,
    /// also one that another store wrote after the owner saw the problem,
    /// keeps its hidden workspaces.
    fn reset(&self) -> Result<(), String> {
        let _held = self.held()?;
        if self.current().is_ok() {
            return Ok(());
        }
        self.save(&HiddenFile::default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;

    struct Place {
        _base: tempfile::TempDir,
        root: PathBuf,
    }

    impl Place {
        fn list(&self) -> PathBuf {
            self.root.join(LIST)
        }

        fn marker(&self) -> PathBuf {
            self.root.join(MARKER)
        }
    }

    fn place() -> Place {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("projects");
        std::fs::create_dir(&root).unwrap();
        Place { _base: base, root }
    }

    fn store(place: &Place) -> HiddenStore {
        HiddenStore::new(&place.root)
    }

    fn keys(items: &[&str]) -> BTreeSet<String> {
        items.iter().map(|item| (*item).to_owned()).collect()
    }

    /// The first read makes an empty list and then the marker.
    #[test]
    fn the_first_read_makes_an_empty_list_and_then_the_marker() {
        let place = place();
        assert_eq!(store(&place).hidden().unwrap(), BTreeSet::new());
        assert!(place.list().exists() && place.marker().exists());
    }

    /// With the marker, a list that goes missing or cannot be read hides
    /// each workspace until the owner resets it.
    #[test]
    fn a_missing_or_broken_list_after_the_marker_fails_until_a_reset() {
        let place = place();
        let store = store(&place);
        store
            .set_hidden("/w/team.vvorkflow-workspace", true)
            .unwrap();
        std::fs::remove_file(place.list()).unwrap();
        assert!(store.hidden().is_err());
        assert!(store.set_hidden("/w/other", true).is_err());
        assert!(!place.list().exists());
        std::fs::write(place.list(), "not json").unwrap();
        assert!(store.hidden().is_err());
        store.reset().unwrap();
        assert_eq!(store.hidden().unwrap(), BTreeSet::new());
    }

    /// A valid list with no marker makes the marker again; a broken one
    /// does not.
    #[test]
    fn only_a_valid_list_makes_a_missing_marker_again() {
        let place = place();
        let store = store(&place);
        store.set_hidden("/w/a", true).unwrap();
        std::fs::remove_file(place.marker()).unwrap();
        assert_eq!(store.hidden().unwrap(), keys(&["/w/a"]));
        assert!(place.marker().exists());
        std::fs::remove_file(place.marker()).unwrap();
        std::fs::write(place.list(), "not json").unwrap();
        assert!(store.hidden().is_err());
        assert!(!place.marker().exists());
    }

    /// A show takes out each spelling of the key that hides it.
    #[test]
    fn a_show_takes_out_each_spelling_of_the_key() {
        let place = place();
        let store = store(&place);
        store.set_hidden("/w/Team", true).unwrap();
        store.set_hidden("/w/b", true).unwrap();
        store.set_hidden("/W/TEAM", false).unwrap();
        assert_eq!(store.hidden().unwrap(), keys(&["/w/b"]));
    }

    /// Each projects root has its own list and marker: a root that starts
    /// its list never answers for the missing list of another root.
    #[test]
    fn a_new_root_never_replaces_the_missing_list_of_another_root() {
        let first = place();
        let second = place();
        let a = store(&first);
        a.set_hidden("/w/a", true).unwrap();
        std::fs::remove_file(first.list()).unwrap();
        assert!(a.hidden().is_err());
        assert_eq!(store(&second).hidden().unwrap(), BTreeSet::new());
        assert!(a.hidden().is_err());
        assert!(!first.list().exists());
    }

    /// Eight stores of one root that change the list at once keep each
    /// change: the lock orders each read and write of the whole list.
    ///
    /// Each change flushes the list to the disk. On a Windows runner of CI,
    /// a flush and the rename after it can take a quarter of a second, so
    /// the last of eight stores can wait longer than the lock time of the
    /// product. The stores of this test wait longer, so that it checks the
    /// order and not the speed of the disk.
    #[test]
    fn stores_of_one_root_keep_each_change_of_the_others() {
        let place = place();
        let start = Arc::new(Barrier::new(8));
        let changes: Vec<_> = (0..8)
            .map(|index| {
                let (root, start) = (place.root.clone(), Arc::clone(&start));
                std::thread::spawn(move || {
                    let store = HiddenStore::waiting(&root, Duration::from_secs(60));
                    start.wait();
                    store.set_hidden(&format!("/w/{index}"), true)
                })
            })
            .collect();
        for change in changes {
            change.join().unwrap().unwrap();
        }
        let all: Vec<String> = (0..8).map(|index| format!("/w/{index}")).collect();
        let all: Vec<&str> = all.iter().map(String::as_str).collect();
        assert_eq!(store(&place).hidden().unwrap(), keys(&all));
    }

    /// A reset that the owner confirmed for a broken list keeps a list
    /// that another store wrote since, with its hidden workspaces.
    #[test]
    fn a_late_reset_keeps_a_list_that_reads_again() {
        let place = place();
        let store = store(&place);
        store.set_hidden("/w/a", true).unwrap();
        std::fs::write(place.list(), "not json").unwrap();
        assert!(store.hidden().is_err());
        std::fs::remove_file(place.list()).unwrap();
        std::fs::remove_file(place.marker()).unwrap();
        let other = HiddenStore::new(&place.root);
        other.set_hidden("/w/fresh", true).unwrap();
        store.reset().unwrap();
        assert_eq!(store.hidden().unwrap(), keys(&["/w/fresh"]));
    }

    /// A hide that another store of the root writes, as the primary engine
    /// does, takes the workspace from an engine that watches the list.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_watching_engine_contracts_when_another_store_hides() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().canonicalize().unwrap().join("projects");
        let outside = root.parent().unwrap().join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let engine = Arc::new(vvorkflow_engine::Engine::new(&root).unwrap());
        engine.set_hidden_workspaces(Arc::new(HiddenStore::new(&root)));
        let workspace = engine
            .open_workspace(vvorkflow_protocol::OpenWorkspace {
                approve: Some(true),
                watch: None,
                path: outside.to_str().unwrap().to_owned(),
                picked_folder_version: None,
            })
            .unwrap();
        let _watch = watch(&engine).unwrap();
        let admission = engine.admission();
        HiddenStore::new(&root)
            .set_hidden(&workspace.key, true)
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while engine.admission_holds(admission) {
            assert!(Instant::now() < deadline, "the engine never read the hide");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// A store that cannot take the lock in time fails, and so hides each
    /// workspace.
    #[test]
    fn a_held_lock_makes_a_read_fail_after_its_time() {
        let place = place();
        let store = store(&place);
        store.hidden().unwrap();
        let held = store.held().unwrap();
        let started = Instant::now();
        assert!(HiddenStore::new(&place.root).hidden().is_err());
        assert!(started.elapsed() >= LOCK_TIME);
        drop(held);
        assert!(store.hidden().is_ok());
    }
}
