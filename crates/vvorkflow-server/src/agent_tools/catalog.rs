//! The models and the efforts that the agent programs offer, which the
//! owner picks from for the launch policy: the last good read of each
//! program in the private file `agent-catalog.json` beside `listener.json`.
//! A read that fails keeps the last good one in the file, and gives its
//! error and the stale mark in memory only.
use super::private_file;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tokio::sync::watch;
use vvorkflow_protocol::{AgentCatalog, AgentCatalogSource, CatalogModel, MailAgent};

/// The name of the catalog file beside `listener.json`.
pub(crate) const FILE: &str = "agent-catalog.json";
const AGENTS: [MailAgent; 3] = [MailAgent::Claude, MailAgent::Codex, MailAgent::Agy];

/// The last good read of one program.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    pub cli_version: Option<String>,
    /// UTC milliseconds.
    pub updated_at: u64,
    pub source: AgentCatalogSource,
    pub models: Vec<CatalogModel>,
    pub efforts: Vec<String>,
}

/// The file: the last good read of each program.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
struct Stored {
    claude: Option<Entry>,
    codex: Option<Entry>,
    agy: Option<Entry>,
}

impl Stored {
    fn slot(&mut self, agent: MailAgent) -> &mut Option<Entry> {
        match agent {
            MailAgent::Claude => &mut self.claude,
            MailAgent::Codex => &mut self.codex,
            MailAgent::Agy => &mut self.agy,
        }
    }
}

/// Reads the models of one program. The discovery of each program comes
/// with its own source; a test gives a fake one.
pub(crate) trait Source: Send + Sync {
    /// The models of `agent` now, or why they cannot be read. `updated_at`
    /// of the entry is set by the catalog.
    fn read(&self, agent: MailAgent) -> Result<Entry, String>;
}

#[derive(Default)]
struct State {
    stored: Stored,
    /// The error of the last read of each program, in memory only.
    errors: [Option<String>; 3],
}

fn index(agent: MailAgent) -> usize {
    match agent {
        MailAgent::Claude => 0,
        MailAgent::Codex => 1,
        MailAgent::Agy => 2,
    }
}

/// The catalog of the engine. Each change sends a notice to the clients that
/// read it (`agent.catalogChanged`).
pub(crate) struct Catalog {
    file: Option<PathBuf>,
    source: Option<Box<dyn Source>>,
    state: Mutex<State>,
    /// One refresh at a time.
    refreshing: Mutex<()>,
    changes: watch::Sender<()>,
    clock: fn() -> u64,
}

impl Catalog {
    /// The catalog of the file at `file`, which `source` reads again on a
    /// refresh. Without a source, a refresh keeps the file as it is.
    pub(crate) fn load(file: Option<PathBuf>, source: Option<Box<dyn Source>>) -> Self {
        let stored = file
            .as_deref()
            .and_then(|path| match private_file::read::<Stored>(path) {
                Ok(stored) => stored,
                Err(error) => {
                    eprintln!("Could not read the agent catalog: {error}");
                    None
                }
            })
            .unwrap_or_default();
        Self {
            file,
            source,
            state: Mutex::new(State {
                stored,
                errors: Default::default(),
            }),
            refreshing: Mutex::new(()),
            changes: watch::channel(()).0,
            clock: crate::mailbox::now_ms,
        }
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Each program, with its last good read and the error of its last read.
    pub(crate) fn read(&self) -> Vec<AgentCatalog> {
        let mut state = self.state();
        AGENTS
            .into_iter()
            .map(|agent| {
                let error = state.errors[index(agent)].clone();
                let entry = state.stored.slot(agent).clone();
                AgentCatalog {
                    agent,
                    stale: error.is_some() && entry.is_some(),
                    error,
                    cli_version: entry.as_ref().and_then(|e| e.cli_version.clone()),
                    updated_at: entry.as_ref().map(|e| e.updated_at),
                    source: entry.as_ref().map(|e| e.source),
                    models: entry.as_ref().map(|e| e.models.clone()).unwrap_or_default(),
                    efforts: entry.map(|e| e.efforts).unwrap_or_default(),
                }
            })
            .collect()
    }

    /// Reads each program again with the source. A good read replaces the
    /// last one in the file; a failed read, or a failed write of the file,
    /// keeps the last good one and gives its error. Blocks while the source
    /// runs the programs.
    pub(crate) fn refresh(&self) -> Vec<AgentCatalog> {
        let Some(source) = &self.source else {
            return self.read();
        };
        let _one = self
            .refreshing
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let reads: Vec<_> = AGENTS.map(|agent| (agent, source.read(agent))).into();
        let mut state = self.state();
        let mut next = state.stored.clone();
        let mut errors: [Option<String>; 3] = Default::default();
        for (agent, read) in reads {
            match read {
                Ok(entry) => {
                    *next.slot(agent) = Some(Entry {
                        updated_at: (self.clock)(),
                        ..entry
                    })
                }
                Err(error) => errors[index(agent)] = Some(error),
            }
        }
        let mut written_now = false;
        if next != state.stored {
            let written = match &self.file {
                Some(file) => private_file::write(file, &next),
                None => Err("This engine has no settings folder for the agent catalog.".into()),
            };
            match written {
                Ok(()) => {
                    state.stored = next;
                    written_now = true;
                }
                Err(error) => {
                    for (slot, agent) in errors.iter_mut().zip(AGENTS) {
                        if next.slot(agent) != state.stored.slot(agent) {
                            *slot = Some(format!("Could not keep the read: {error}"));
                        }
                    }
                }
            }
        }
        let changed = state.errors != errors || written_now;
        state.errors = errors;
        drop(state);
        // A refresh that reads the same as before tells nobody.
        if changed {
            self.changes.send_replace(());
        }
        self.read()
    }

    pub(crate) fn updates(&self) -> watch::Receiver<()> {
        self.changes.subscribe()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// Reads one model for each program, or fails for Codex while `fail`.
    struct Fake {
        fail: AtomicBool,
    }

    impl Source for Fake {
        fn read(&self, agent: MailAgent) -> Result<Entry, String> {
            if agent == MailAgent::Codex && self.fail.load(Ordering::Relaxed) {
                return Err("codex ended with 1".into());
            }
            Ok(Entry {
                cli_version: Some("1.0".into()),
                updated_at: 0,
                source: AgentCatalogSource::Cli,
                models: vec![CatalogModel {
                    id: format!("{agent:?}-model").to_lowercase(),
                    label: None,
                    is_default: true,
                    efforts: Some(vec!["high".into()]),
                    default_effort: Some("high".into()),
                }],
                efforts: vec!["high".into()],
            })
        }
    }

    #[test]
    fn a_failed_read_keeps_the_last_good_one_and_marks_it_in_memory_only() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("config").join(FILE);
        let fake = || {
            Box::new(Fake {
                fail: AtomicBool::new(false),
            })
        };
        let mut catalog = Catalog::load(Some(file.clone()), Some(fake()));
        catalog.clock = || 7;
        assert!(catalog.read().iter().all(|agent| agent.source.is_none()));
        let mut updates = catalog.updates();
        updates.borrow_and_update();
        let first = catalog.refresh();
        assert!(updates.has_changed().unwrap());
        assert!(
            first
                .iter()
                .all(|agent| agent.updated_at == Some(7) && agent.error.is_none())
        );
        assert_eq!(first[1].models[0].id, "codex-model");

        // Codex fails: its last good read stays, with the error and the
        // stale mark, which the file never has.
        let mut failing = Catalog::load(
            Some(file.clone()),
            Some(Box::new(Fake {
                fail: AtomicBool::new(true),
            })),
        );
        failing.clock = || 9;
        let second = failing.refresh();
        assert_eq!(second[1].models[0].id, "codex-model");
        assert_eq!(second[1].updated_at, Some(7));
        assert!(second[1].stale);
        assert_eq!(second[1].error.as_deref(), Some("codex ended with 1"));
        assert_eq!(second[0].updated_at, Some(9));
        let written = std::fs::read_to_string(&file).unwrap();
        assert!(!written.contains("stale") && !written.contains("ended with"));
        let again = Catalog::load(Some(file), None).read();
        assert_eq!(again[1].updated_at, Some(7));
        assert!(
            again
                .iter()
                .all(|agent| agent.error.is_none() && !agent.stale)
        );
    }

    // A catalog in a folder that another user can change, or behind a link,
    // never loads at the start.
    #[cfg(unix)]
    #[test]
    fn a_catalog_in_an_exposed_folder_does_not_load() {
        let mut entry = Fake {
            fail: AtomicBool::new(false),
        }
        .read(MailAgent::Claude)
        .unwrap();
        entry.updated_at = 7;
        let value = serde_json::to_value(Stored {
            claude: Some(entry),
            ..Stored::default()
        })
        .unwrap();
        for (_root, file) in super::private_file::tests::exposed_folders(FILE, &value) {
            let read = Catalog::load(Some(file), None).read();
            assert!(read.iter().all(|agent| agent.updated_at.is_none()));
        }
    }

    #[test]
    fn a_catalog_without_a_folder_gives_the_write_error_and_keeps_nothing() {
        let catalog = Catalog::load(
            None,
            Some(Box::new(Fake {
                fail: AtomicBool::new(false),
            })),
        );
        let read = catalog.refresh();
        assert!(
            read.iter()
                .all(|agent| agent.source.is_none() && agent.error.is_some())
        );
    }
}
