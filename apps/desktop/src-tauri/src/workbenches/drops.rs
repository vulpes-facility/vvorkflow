//! A native drop belongs to one workbench. A change of engine replaces the
//! workbench and its paths (`docs/architecture/files.md`, "Drops from the system").

use super::{Workbenches, closed};
use std::{collections::HashSet, path::PathBuf, sync::Arc};
use vvorkflow_protocol::{EngineError, ErrorCode};
use vvorkflow_server::EngineRouter;

/// The page can ignore a drop while it asks about a copy. Keep the sources
/// of that question until it ends or the page accepts another drop.
#[derive(Default)]
pub(super) struct DroppedPaths {
    received: HashSet<String>,
    inspected: Arc<HashSet<String>>,
}

/// An inspection or a copy in progress. The same names can arrive again,
/// so the identity of this set, not its contents, identifies the drop.
pub struct Selection {
    pub router: Arc<EngineRouter>,
    paths: Arc<HashSet<String>>,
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
    fn local_drop<T>(
        &self,
        label: &str,
        check: impl FnOnce(&mut DroppedPaths, Arc<EngineRouter>) -> Result<T, EngineError>,
    ) -> Result<T, EngineError> {
        let mut views = self.views.lock().unwrap();
        let view = views.get_mut(label).ok_or_else(closed)?;
        let router = view.engine.clone()?;
        if !router.is_local() {
            return Err(EngineError {
                code: ErrorCode::PermissionDenied,
                message: "Local files cannot be dropped into a remote engine.".to_owned(),
            });
        }
        check(&mut view.dropped, router)
    }

    /// Only the native Drop event supplies paths. Keep exact UTF-8 names:
    /// Path equality normalizes components and a lossy conversion can name
    /// a different file.
    pub fn receive_drop(&self, label: &str, paths: &[PathBuf]) {
        let received = paths
            .iter()
            .filter_map(|path| path.to_str().map(str::to_owned))
            .collect();
        let _ = self.local_drop(label, |drop, _| {
            drop.received = received;
            Ok(())
        });
    }

    /// Only the paths of the last drop can go to the file system.
    pub fn inspect_drop(&self, label: &str, paths: &[String]) -> Result<Selection, EngineError> {
        self.local_drop(label, |drop, router| {
            require_paths(&drop.received, paths)?;
            drop.inspected = Arc::new(paths.iter().cloned().collect());
            drop.received.clear();
            Ok(Selection {
                router,
                paths: drop.inspected.clone(),
            })
        })
    }

    /// Only one operation at a time can hold this selection. A failed copy
    /// releases its reference so the user can try again.
    pub fn copy_drop(&self, label: &str, sources: &[String]) -> Result<Selection, EngineError> {
        self.local_drop(label, |drop, router| {
            require_paths(&drop.inspected, sources)?;
            if Arc::get_mut(&mut drop.inspected).is_none() {
                return Err(EngineError {
                    code: ErrorCode::FailedPrecondition,
                    message: "The app is already reading this drop.".to_owned(),
                });
            }
            Ok(Selection {
                router,
                paths: drop.inspected.clone(),
            })
        })
    }

    /// A late result cannot clear a later drop, even of the same names.
    pub fn end_drop(&self, label: &str, selection: Selection) {
        let _ = self.local_drop(label, |drop, _| {
            if Arc::ptr_eq(&drop.inspected, &selection.paths) {
                drop.inspected = Arc::default();
            }
            Ok(())
        });
    }
}
