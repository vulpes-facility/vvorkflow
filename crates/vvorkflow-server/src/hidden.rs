//! The workspaces that the owner hides from the other devices
//! (`docs/architecture/peers.md`, "Shared workspaces"). The list is
//! `hidden-workspaces.json` beside the trust file of the device, and the
//! marker `access-initialized` in the private folder of the projects root
//! tells that a list was made: a list that then goes missing or cannot be
//! read hides each workspace, until the owner resets it.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use vvorkflow_engine::{HiddenWorkspaces, RealPath, same_workspace_key};

use crate::agent_tools::private_file;

/// The name of the list beside the trust file.
pub(crate) const LIST: &str = "hidden-workspaces.json";

/// The marker in the projects root.
pub(crate) const MARKER: &str = "access-initialized";

#[derive(Default, Serialize, Deserialize)]
struct HiddenFile {
    workspaces: BTreeSet<String>,
}

/// The list of the hidden workspaces of an engine, and its marker.
pub struct HiddenStore {
    list: PathBuf,
    marker: PathBuf,
    /// Orders the reads and the writes of the two files in this process.
    lock: Mutex<()>,
}

/// A store that cannot be used: it hides each workspace.
struct Failed(String);

impl HiddenWorkspaces for Failed {
    fn hidden(&self) -> Result<BTreeSet<String>, String> {
        Err(self.0.clone())
    }

    fn set_hidden(&self, _key: &str, _hidden: bool) -> Result<(), String> {
        Err(self.0.clone())
    }

    fn reset(&self) -> Result<(), String> {
        Err(self.0.clone())
    }
}

impl HiddenStore {
    /// The store with the list at `list` and the marker at `marker`.
    pub fn new(list: PathBuf, marker: PathBuf) -> HiddenStore {
        HiddenStore {
            list,
            marker,
            lock: Mutex::new(()),
        }
    }

    /// The store of the engine of the projects root `projects`: the list
    /// beside the trust file of this user, and the marker in the private
    /// folder of the root. With no configuration folder, each workspace is
    /// hidden.
    pub fn of_engine(projects: &RealPath) -> Arc<dyn HiddenWorkspaces> {
        let marker = projects.as_path().join(".vvorkflow").join(MARKER);
        match crate::Device::trust_path() {
            Ok(trust) => Arc::new(HiddenStore::new(trust.with_file_name(LIST), marker)),
            Err(problem) => Arc::new(Failed(format!(
                "The engine has no folder for the list of the hidden workspaces, so each workspace is hidden: {problem}"
            ))),
        }
    }

    fn held(&self) -> std::sync::MutexGuard<'_, ()> {
        self.lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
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
        match private_file::read::<HiddenFile>(&self.list) {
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
                private_file::write(&self.list, &file)?;
                self.mark()?;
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

    fn save(&self, file: &HiddenFile) -> Result<(), String> {
        private_file::write(&self.list, file)?;
        self.mark()
    }
}

impl HiddenWorkspaces for HiddenStore {
    fn hidden(&self) -> Result<BTreeSet<String>, String> {
        let _held = self.held();
        self.current().map(|file| file.workspaces)
    }

    fn set_hidden(&self, key: &str, hidden: bool) -> Result<(), String> {
        let _held = self.held();
        let mut file = self.current()?;
        if hidden {
            file.workspaces.insert(key.to_owned());
        } else {
            file.workspaces
                .retain(|known| !same_workspace_key(known, key));
        }
        self.save(&file)
    }

    fn reset(&self) -> Result<(), String> {
        let _held = self.held();
        self.save(&HiddenFile::default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Place {
        _base: tempfile::TempDir,
        list: PathBuf,
        marker: PathBuf,
    }

    fn place() -> Place {
        let base = tempfile::tempdir().unwrap();
        let list = base.path().join("direct").join(LIST);
        let marker = base.path().join("projects").join(".vvorkflow").join(MARKER);
        Place {
            _base: base,
            list,
            marker,
        }
    }

    fn store(place: &Place) -> HiddenStore {
        HiddenStore::new(place.list.clone(), place.marker.clone())
    }

    fn keys(items: &[&str]) -> BTreeSet<String> {
        items.iter().map(|item| (*item).to_owned()).collect()
    }

    /// The first read makes an empty list and then the marker.
    #[test]
    fn the_first_read_makes_an_empty_list_and_then_the_marker() {
        let place = place();
        assert_eq!(store(&place).hidden().unwrap(), BTreeSet::new());
        assert!(place.list.exists() && place.marker.exists());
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
        std::fs::remove_file(&place.list).unwrap();
        assert!(store.hidden().is_err());
        assert!(store.set_hidden("/w/other", true).is_err());
        assert!(!place.list.exists());
        std::fs::write(&place.list, "not json").unwrap();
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
        std::fs::remove_file(&place.marker).unwrap();
        assert_eq!(store.hidden().unwrap(), keys(&["/w/a"]));
        assert!(place.marker.exists());
        std::fs::remove_file(&place.marker).unwrap();
        std::fs::write(&place.list, "not json").unwrap();
        assert!(store.hidden().is_err());
        assert!(!place.marker.exists());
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
}
