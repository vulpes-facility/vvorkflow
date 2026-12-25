//! A native drop belongs to one workbench. A change of engine replaces the
//! workbench and its paths (`docs/architecture/files.md`, "Drops from the system").

use super::{EngineState, Workbenches, closed};
use std::{collections::HashSet, path::PathBuf};
use vvorkflow_protocol::{EngineError, ErrorCode};

/// The page can ignore a drop while it asks about a copy. Keep the sources
/// of that question until the page accepts another drop.
#[derive(Default)]
pub(super) struct DroppedPaths {
    received: HashSet<String>,
    inspected: HashSet<String>,
}

fn require_paths(allowed: &HashSet<String>, paths: &[String]) -> Result<(), EngineError> {
    if paths.is_empty() || !paths.iter().all(|path| allowed.contains(path)) {
        return Err(EngineError {
            code: ErrorCode::PermissionDenied,
            message: "Drop the files or folders into this window first.".to_owned(),
        });
    }
    Ok(())
}

impl Workbenches {
    /// Take the router and check the paths under the same lock. No request
    /// or file operation runs with the lock held.
    fn local_drop(
        &self,
        label: &str,
        check: impl FnOnce(&mut DroppedPaths) -> Result<(), EngineError>,
    ) -> EngineState {
        let mut views = self.views.lock().unwrap();
        let view = views.get_mut(label).ok_or_else(closed)?;
        let router = view.engine.clone()?;
        if !router.is_local() {
            return Err(EngineError {
                code: ErrorCode::PermissionDenied,
                message: "Local files cannot be dropped into a remote engine.".to_owned(),
            });
        }
        check(&mut view.dropped)?;
        Ok(router)
    }

    /// Only the native Drop event supplies paths. Keep exact UTF-8 names:
    /// Path equality normalizes components and a lossy conversion can name
    /// a different file.
    pub fn receive_drop(&self, label: &str, paths: &[PathBuf]) {
        let received = paths
            .iter()
            .filter_map(|path| path.to_str().map(str::to_owned))
            .collect();
        let _ = self.local_drop(label, |drop| {
            drop.received = received;
            Ok(())
        });
    }

    /// Only the paths of the last drop can go to the file system.
    pub fn inspect_drop(&self, label: &str, paths: &[String]) -> Result<(), EngineError> {
        self.local_drop(label, |drop| {
            require_paths(&drop.received, paths)?;
            drop.inspected = paths.iter().cloned().collect();
            drop.received.clear();
            Ok(())
        })
        .map(drop)
    }

    /// Only paths from that inspection can be sources of a copy.
    pub fn copy_drop(&self, label: &str, sources: &[String]) -> EngineState {
        self.local_drop(label, |drop| require_paths(&drop.inspected, sources))
    }
}
