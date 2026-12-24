//! The engines that run in the runtime folder of the user, as the tray of
//! the desktop app shows them (`docs/architecture/engine.md`, "Engine
//! status"): each engine keeps a small status file beside its lock, and a
//! reader finds the running engines through their locks, with no
//! connection. A connection to an engine keeps it from its idle stop, so
//! only an action of the user, such as Stop, opens one.

use std::io;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use vvorkflow_protocol::{EngineError, ErrorCode, ListSessions, Request, Shutdown};

use crate::{Endpoint, EngineClient};

/// What an engine tells of itself in `engine-<version>.status`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    /// The release of the engine.
    pub version: String,
    /// Whether the engine takes new connections, and is not an earlier
    /// engine that keeps only its sessions after a handover.
    pub primary: bool,
    /// The terminal sessions whose shell did not end.
    pub sessions: usize,
}

/// The status file of the engine of this process: it writes each change of
/// the status, and removes the file when it drops, at the end of the
/// engine.
pub(crate) struct StatusFile {
    path: PathBuf,
    written: Option<EngineStatus>,
}

impl StatusFile {
    /// The status file of the engine that holds the lock of `endpoint`. It
    /// removes the file that an engine of the same version left when it
    /// crashed, so that no reader takes its status for this engine.
    pub(crate) fn new(endpoint: &Endpoint) -> io::Result<StatusFile> {
        let path = endpoint.status()?;
        match std::fs::remove_file(&path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        Ok(StatusFile {
            path,
            written: None,
        })
    }

    /// Writes `status` when it differs from the last status that the file
    /// has. A reader never sees a part of a file: the status goes to a file
    /// beside it, which then takes its name.
    pub(crate) fn update(&mut self, status: EngineStatus) {
        if self.written.as_ref() == Some(&status) {
            return;
        }
        match write_atomic(&self.path, &status) {
            Ok(()) => self.written = Some(status),
            Err(error) => eprintln!("The engine cannot write {}: {error}.", self.path.display()),
        }
    }
}

impl Drop for StatusFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn write_atomic(path: &std::path::Path, status: &EngineStatus) -> io::Result<()> {
    let mut next = path.as_os_str().to_owned();
    next.push(".next");
    let next = PathBuf::from(next);
    std::fs::write(&next, serde_json::to_vec(status)?)?;
    std::fs::rename(&next, path)
}

/// An engine that runs in the runtime folder.
#[derive(Clone, Debug)]
pub struct LocalEngine {
    pub endpoint: Endpoint,
    /// The status of the engine, or none for an engine of a release before
    /// the status files, or while it starts.
    pub status: Option<EngineStatus>,
}

impl LocalEngine {
    /// The release of the engine: the one of its status, or the one of the
    /// names of its files. An engine from before the names with a version
    /// has none.
    pub fn version(&self) -> Option<String> {
        self.status
            .as_ref()
            .map(|status| status.version.clone())
            .or_else(|| self.endpoint.version().map(|version| version.to_string()))
    }

    /// The sessions of the engine now, through one connection that ends at
    /// once. An engine with a status file tells them with no connection.
    pub async fn sessions(&self) -> Result<usize, EngineError> {
        if let Some(status) = self.endpoint.read_status() {
            return Ok(status.sessions);
        }
        let list = self
            .client()
            .request(Request::ListSessions(ListSessions::default()))
            .await?;
        list.as_array().map(Vec::len).ok_or_else(|| EngineError {
            code: ErrorCode::FailedPrecondition,
            message: "The engine answered no list of sessions.".into(),
        })
    }

    /// Stops the engine through one connection. Without `force`, an engine
    /// with sessions refuses (`failedPrecondition`); with it, the engine ends
    /// them (`docs/architecture/terminals.md`, "Engine stop with sessions").
    pub async fn stop(&self, force: bool) -> Result<(), EngineError> {
        self.client()
            .request(Request::Shutdown(Shutdown {
                force: force.then_some(true),
            }))
            .await
            .map(drop)
    }

    fn client(&self) -> EngineClient {
        EngineClient::of_user(self.endpoint.clone())
    }
}

/// The engines that run in the folder of `endpoint`: the engine of the
/// endpoint first, then the engines of the other versions, in name order.
/// It reads only their locks and their status files, so it neither starts
/// an engine nor keeps one from its idle stop.
///
/// Returns no engine when the folder does not exist, and fails when
/// [`Endpoint::check`] refuses it.
pub fn local_engines(endpoint: &Endpoint) -> io::Result<Vec<LocalEngine>> {
    let mut found = Vec::new();
    for endpoint in std::iter::once(endpoint.clone()).chain(endpoint.others()?) {
        match endpoint.is_running() {
            Ok(true) => found.push(LocalEngine {
                status: endpoint.read_status(),
                endpoint,
            }),
            Ok(false) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> (tempfile::TempDir, Endpoint) {
        let base = tempfile::tempdir().unwrap();
        let endpoint = Endpoint::in_folder(base.path().join("run"));
        endpoint.prepare().unwrap();
        (base, endpoint)
    }

    fn status(sessions: usize) -> EngineStatus {
        EngineStatus {
            version: crate::ENGINE_VERSION.into(),
            primary: true,
            sessions,
        }
    }

    #[test]
    fn the_status_file_keeps_the_last_status_and_goes_with_the_engine() {
        let (_base, endpoint) = folder();
        let mut file = StatusFile::new(&endpoint).unwrap();
        file.update(status(0));
        assert_eq!(endpoint.read_status(), Some(status(0)));
        file.update(status(2));
        assert_eq!(endpoint.read_status(), Some(status(2)));
        // The file takes its name only when it is complete.
        let names: Vec<_> = std::fs::read_dir(endpoint.folder())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, [format!("{}.status", endpoint.name())]);
        drop(file);
        assert_eq!(endpoint.read_status(), None);
    }

    #[test]
    fn a_new_engine_removes_the_status_of_a_crashed_one() {
        let (_base, endpoint) = folder();
        let crashed = StatusFile::new(&endpoint).unwrap();
        let mut crashed = std::mem::ManuallyDrop::new(crashed);
        crashed.update(status(7));
        assert_eq!(endpoint.read_status(), Some(status(7)));
        let _lock = endpoint.lock().unwrap();
        let _file = StatusFile::new(&endpoint).unwrap();
        assert_eq!(endpoint.read_status(), None);
    }

    #[test]
    fn the_status_file_is_written_only_when_the_status_changes() {
        let (_base, endpoint) = folder();
        let mut file = StatusFile::new(&endpoint).unwrap();
        file.update(status(1));
        std::fs::write(endpoint.status().unwrap(), b"{}").unwrap();
        file.update(status(1));
        assert_eq!(
            endpoint.read_status(),
            None,
            "the same status is not written again"
        );
        file.update(status(0));
        assert_eq!(endpoint.read_status(), Some(status(0)));
    }

    // A pipe of Windows needs the runtime.
    #[tokio::test]
    async fn the_running_engines_are_the_ones_that_hold_their_locks() {
        let (_base, endpoint) = folder();
        assert!(local_engines(&endpoint).unwrap().is_empty());
        // A probe of a lock that no engine holds leaves it free.
        drop(endpoint.lock().unwrap());
        assert!(!endpoint.is_running().unwrap());
        // An engine of an earlier release, which has no status file.
        let earlier = endpoint.of_version("0.1.0");
        let earlier_lock = earlier.lock().unwrap();
        let earlier_listener = earlier.bind().unwrap();
        // The engine of this version, with its status.
        let lock = endpoint.lock().unwrap();
        let mut file = StatusFile::new(&endpoint).unwrap();
        file.update(status(3));
        let engines = local_engines(&endpoint).unwrap();
        let seen: Vec<_> = engines
            .iter()
            .map(|engine| (engine.endpoint.name().to_owned(), engine.status.clone()))
            .collect();
        assert_eq!(
            seen,
            [
                (endpoint.name().to_owned(), Some(status(3))),
                ("engine-0.1.0".to_owned(), None),
            ]
        );
        assert_eq!(engines[1].version().as_deref(), Some("0.1.0"));
        // An engine that stopped and left its status file and its pipe or
        // socket does not run.
        std::mem::forget(file);
        drop(lock);
        drop(earlier_lock);
        assert!(local_engines(&endpoint).unwrap().is_empty());
        assert!(endpoint.lock().is_ok());
        drop(earlier_listener);
    }

    #[test]
    fn no_folder_has_no_engine() {
        let base = tempfile::tempdir().unwrap();
        let endpoint = Endpoint::in_folder(base.path().join("missing"));
        assert!(local_engines(&endpoint).unwrap().is_empty());
    }
}
