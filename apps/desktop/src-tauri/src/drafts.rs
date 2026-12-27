//! A remote workbench keeps its own tabs and unsaved edits. It can close
//! offline or with read-only access without writing to the PC's workspace.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::{io::Write, path::PathBuf};
use vvorkflow_protocol::{EngineError, ErrorCode, Request, SaveWorkspaceState};

#[derive(Clone)]
pub struct Drafts {
    folder: PathBuf,
    device: String,
    counts: Arc<DraftCounts>,
}

/// The number of the unsaved drafts of each local backup, by device and
/// workspace key. A save keeps it, so that a list of the recent workspaces
/// reads each backup at most once while the app runs.
#[derive(Default)]
pub struct DraftCounts(Mutex<HashMap<(String, String), usize>>);

impl DraftCounts {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<(String, String), usize>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The unsaved drafts of one backup: the file tabs and the untitled tabs
/// with edited text of a workbench, or the drafts of Android. A group keeps
/// its untitled tabs apart from its other tabs, in `untitled`. The count that
/// a workbench sends to its engine with each backup follows the same rule.
pub fn unsaved(state: &Value) -> usize {
    fn items(value: &Value) -> impl Iterator<Item = &Value> {
        value.as_array().into_iter().flatten()
    }
    if state["android"] == 1 {
        return items(&state["drafts"]).count();
    }
    items(&state["groups"])
        .flat_map(|group| items(&group["tabs"]).chain(items(&group["untitled"])))
        .chain(items(&state["unavailable"]))
        .filter(|tab| tab["editor"]["draft"].is_object())
        .count()
}

fn failed(error: impl std::fmt::Display) -> EngineError {
    EngineError {
        code: ErrorCode::FailedPrecondition,
        message: format!("Cannot use the local workspace backup. {error}"),
    }
}

impl Drafts {
    pub fn new(folder: PathBuf, device: String) -> Self {
        Self {
            folder,
            device,
            counts: Arc::default(),
        }
    }

    /// The same backups with the counts that the app keeps for each device.
    /// Only the workbench windows of the desktop share them.
    #[cfg(not(target_os = "android"))]
    #[must_use]
    pub fn sharing(mut self, counts: Arc<DraftCounts>) -> Self {
        self.counts = counts;
        self
    }

    /// The unsaved drafts of the backup of `key`: the count of its last save
    /// in this run of the app, or else the count of its file, which a
    /// missing or unreadable backup makes zero.
    pub(crate) fn drafts_in(&self, key: &str) -> usize {
        let id = (self.device.clone(), key.to_owned());
        if let Some(count) = self.counts.lock().get(&id) {
            return *count;
        }
        let count = std::fs::read(self.path(key))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<SaveWorkspaceState>(&bytes).ok())
            .filter(|saved| saved.key == key)
            .map_or(0, |saved| unsaved(&saved.state));
        self.counts.lock().insert(id, count);
        count
    }

    fn path(&self, key: &str) -> PathBuf {
        let digest = Sha256::new()
            .chain_update(self.device.as_bytes())
            .chain_update([0])
            .chain_update(key.as_bytes())
            .finalize();
        self.folder.join(format!("{digest:x}.json"))
    }

    fn save(&self, backup: SaveWorkspaceState) -> Result<Value, EngineError> {
        let bytes = serde_json::to_vec(&backup).map_err(failed)?;
        if bytes.len() > 16 * 1024 * 1024 {
            return Err(EngineError {
                code: ErrorCode::TooLarge,
                message: "Workspace backup exceeds 16 MiB.".into(),
            });
        }
        std::fs::create_dir_all(&self.folder).map_err(failed)?;
        let mut temp = tempfile::NamedTempFile::new_in(&self.folder).map_err(failed)?;
        temp.write_all(&bytes).map_err(failed)?;
        temp.as_file().sync_all().map_err(failed)?;
        temp.persist(self.path(&backup.key)).map_err(failed)?;
        self.counts
            .lock()
            .insert((self.device.clone(), backup.key), unsaved(&backup.state));
        Ok(serde_json::json!({}))
    }

    fn restore(&self, mut workspace: Value) -> Result<Value, EngineError> {
        let key = workspace["key"]
            .as_str()
            .ok_or_else(|| failed("Missing workspace key."))?;
        workspace["state"] = match std::fs::read(self.path(key)) {
            Ok(bytes) => {
                let saved: SaveWorkspaceState = serde_json::from_slice(&bytes).map_err(failed)?;
                if saved.key != key {
                    return Err(failed("The workspace key changed."));
                }
                saved.state
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Value::Null,
            Err(e) => return Err(failed(e)),
        };
        Ok(workspace)
    }

    /// The backups of this device: each file whose name comes from this
    /// device and the key in the file. A file that does not decode belongs
    /// to no device that the app can name, so it stays.
    fn backups(&self) -> Result<Vec<(PathBuf, Value)>, String> {
        let entries = match std::fs::read_dir(&self.folder) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format!("Cannot read the local backups. {e}")),
        };
        let mut found = Vec::new();
        for entry in entries {
            let path = entry
                .map_err(|e| format!("Cannot read the local backups. {e}"))?
                .path();
            if path.extension().is_none_or(|extension| extension != "json") {
                continue;
            }
            let Ok(saved) = std::fs::read(&path).map_err(drop).and_then(|bytes| {
                serde_json::from_slice::<SaveWorkspaceState>(&bytes).map_err(drop)
            }) else {
                continue;
            };
            if self.path(&saved.key) == path {
                found.push((path, saved.state));
            }
        }
        Ok(found)
    }

    /// The unsaved drafts in the backups of this device, for the question
    /// before its removal. Deletes nothing.
    pub fn count(&self) -> Result<usize, String> {
        Ok(self
            .backups()?
            .iter()
            .map(|(_, state)| unsaved(state))
            .sum())
    }

    /// Removes a device, a remote engine or a PC, with its local data: the
    /// backups first, and then the device and its other data with `remove`.
    /// So no backup stays without its device. When a backup does not go, the
    /// device stays, and the error tells how many backups are left.
    pub async fn forget<T, F: Future<Output = Result<T, String>>>(
        self,
        remove: impl FnOnce() -> F,
    ) -> Result<T, String> {
        let counts = Arc::clone(&self.counts);
        let device = self.device.clone();
        tokio::task::spawn_blocking(move || {
            let backups = self.backups()?;
            let total = backups.len();
            let mut problem = None;
            let mut left = 0;
            for (path, _) in backups {
                if let Err(e) = std::fs::remove_file(&path)
                    && e.kind() != std::io::ErrorKind::NotFound
                {
                    left += 1;
                    problem.get_or_insert(e);
                }
            }
            counts.lock().retain(|(owner, _), _| *owner != device);
            match problem {
                None => Ok(()),
                Some(e) => Err(format!(
                    "Cannot delete {left} of {total} local backups. The connection stays, so try again. {e}"
                )),
            }
        })
        .await
        .map_err(|e| e.to_string())??;
        remove().await
    }

    pub async fn request<F: Future<Output = Result<Value, EngineError>>>(
        self,
        request: Request,
        send: impl FnOnce(Request) -> F,
    ) -> Result<Value, EngineError> {
        match request {
            Request::SaveWorkspaceState(save) => {
                tokio::task::spawn_blocking(move || self.save(save))
                    .await
                    .map_err(failed)?
            }
            Request::OpenWorkspace(ref open) if open.watch == Some(true) => send(request).await,
            Request::OpenWorkspace(_) | Request::WriteWorkspace(_) => {
                let workspace = send(request).await?;
                tokio::task::spawn_blocking(move || self.restore(workspace))
                    .await
                    .map_err(failed)?
            }
            // The drafts of this device stay in its own backups, which the
            // remote engine never reads.
            Request::ListRecentWorkspaces(_) => {
                let mut listed = send(request).await?;
                tokio::task::spawn_blocking(move || {
                    for entry in listed.as_array_mut().into_iter().flatten() {
                        let drafts = entry["key"].as_str().map(|key| self.drafts_in(key));
                        entry["drafts"] = drafts.into();
                    }
                    listed
                })
                .await
                .map_err(failed)
            }
            Request::ForgetWorkspace(ref forget) => {
                let (this, key) = (self.clone(), forget.key.clone());
                let drafts = tokio::task::spawn_blocking(move || this.drafts_in(&key))
                    .await
                    .map_err(failed)?;
                if drafts > 0 {
                    return Err(EngineError {
                        code: ErrorCode::FailedPrecondition,
                        message: "This workspace has unsaved edits.".into(),
                    });
                }
                send(request).await
            }
            _ => send(request).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[tokio::test]
    async fn offline_drafts_do_not_overwrite_the_host_or_another_device() {
        let temp = tempfile::tempdir().unwrap();
        let store = |device: &str| Drafts::new(temp.path().to_owned(), device.into());
        let key = "/remote/../project";
        let workspace = json!({"key":key,"state":"PC tabs"});
        let request = Request::SaveWorkspaceState(SaveWorkspaceState {
            key: key.into(),
            state: json!("draft"),
            drafts: None,
        });
        store("a")
            .request(request, |_| async { panic!("draft sent to host") })
            .await
            .unwrap();
        assert_eq!(
            store("a").restore(workspace.clone()).unwrap()["state"],
            "draft"
        );
        assert_eq!(
            store("b").restore(workspace.clone()).unwrap()["state"],
            Value::Null
        );
        assert_eq!(
            store("a").restore(json!({"key":"other"})).unwrap()["state"],
            Value::Null
        );
        std::fs::write(store("a").path(key), "damaged").unwrap();
        assert!(store("a").restore(workspace).is_err());
    }

    fn keep(store: &Drafts, key: &str, state: Value) {
        store
            .save(SaveWorkspaceState {
                key: key.into(),
                state,
                drafts: None,
            })
            .unwrap();
    }

    fn draft() -> Value {
        json!({"kind":"file","worktree":"/w","path":"a.md","editor":{"anchor":0,"head":0,"top":0,"left":0,"draft":{"text":"edit","expected":"1"}}})
    }

    /// An untitled tab with text is a draft, and an empty one is none.
    #[test]
    fn an_untitled_tab_with_text_is_a_draft() {
        let editor = json!({"anchor":0,"head":0,"top":0,"left":0,"draft":{"text":"notes","expected":"untitled"}});
        let state = json!({"groups":[
            {"tabs":[draft()],"untitled":[{"index":0,"name":"Untitled-1","editor":editor}]},
            {"tabs":[],"untitled":[{"index":0,"name":"Untitled-2"}]}
        ]});
        assert_eq!(unsaved(&state), 2);
    }

    /// The recent list of a remote engine gets the drafts of the local
    /// backups of this device, also of a backup that this run of the app did
    /// not write, and forget waits until a workspace has no draft, before it
    /// reaches the engine (`workspaces.md`, rules 10 and 11).
    #[tokio::test]
    async fn the_drafts_of_a_remote_workspace_come_from_its_local_backup() {
        use vvorkflow_protocol::{ForgetWorkspace, ListRecentWorkspaces};
        let temp = tempfile::tempdir().unwrap();
        let store = || Drafts::new(temp.path().to_owned(), "a".into());
        keep(&store(), "edited", json!({"groups": [{"tabs": [draft()]}]}));
        let list = |store: Drafts| async move {
            store
                .request(
                    Request::ListRecentWorkspaces(ListRecentWorkspaces {}),
                    |_| async {
                        Ok(json!([{"key": "edited", "name": "e"}, {"key": "clean", "name": "c"}]))
                    },
                )
                .await
                .unwrap()
        };
        let counts = |listed: Value| {
            listed
                .as_array()
                .unwrap()
                .iter()
                .map(|entry| entry["drafts"].clone())
                .collect::<Vec<_>>()
        };
        let shared = store();
        assert_eq!(counts(list(shared.clone()).await), [json!(1), json!(0)]);
        // A save of this run counts at once, with no read of the file.
        keep(
            &shared,
            "clean",
            json!({"groups": [{"tabs": [draft(), draft()]}]}),
        );
        assert_eq!(counts(list(shared.clone()).await), [json!(1), json!(2)]);

        let forget = |key: &str| Request::ForgetWorkspace(ForgetWorkspace { key: key.into() });
        let refused = store()
            .request(forget("edited"), |_| async {
                panic!("forget sent with a draft")
            })
            .await
            .unwrap_err();
        assert_eq!(refused.code, ErrorCode::FailedPrecondition);
        keep(&shared, "clean", json!({"groups": []}));
        let sent = shared
            .request(forget("clean"), |request| async move {
                assert!(matches!(request, Request::ForgetWorkspace(_)));
                Ok(json!({}))
            })
            .await
            .unwrap();
        assert_eq!(sent, json!({}));
    }

    #[tokio::test]
    async fn removing_a_device_deletes_its_backups_and_then_the_device() {
        let temp = tempfile::tempdir().unwrap();
        let store = |device: &str| Drafts::new(temp.path().to_owned(), device.into());
        keep(
            &store("a"),
            "one",
            json!({"groups":[{"tabs":[draft(),{"kind":"terminal","sessionId":"s"}]}],"unavailable":[draft()]}),
        );
        keep(&store("a"), "two", json!({"groups":[{"tabs":[]}]}));
        keep(&store("b"), "one", json!({"groups":[{"tabs":[draft()]}]}));
        keep(
            &store("c"),
            "phone",
            json!({"android":1,"drafts":[{"worktree":"/w","path":"a","text":"x","version":"1"}]}),
        );
        std::fs::write(temp.path().join("damaged.json"), "damaged").unwrap();
        let files = || std::fs::read_dir(temp.path()).unwrap().count();
        assert_eq!(store("a").count().unwrap(), 2);
        assert_eq!(store("c").count().unwrap(), 1);
        assert_eq!(store("d").count().unwrap(), 0);
        // The question deletes nothing.
        assert_eq!(files(), 5);
        let removed = std::sync::atomic::AtomicBool::new(false);
        store("a")
            .forget(|| async {
                removed.store(true, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            })
            .await
            .unwrap();
        assert!(removed.into_inner());
        assert_eq!(store("a").count().unwrap(), 0);
        assert_eq!(files(), 3);
        assert_eq!(store("b").count().unwrap(), 1);
        assert_eq!(
            store("a").restore(json!({"key":"one"})).unwrap()["state"],
            Value::Null
        );
    }

    #[tokio::test]
    async fn a_backup_that_stays_keeps_the_device() {
        let temp = tempfile::tempdir().unwrap();
        let store = Drafts::new(temp.path().to_owned(), "a".into());
        keep(&store, "one", json!({"groups":[{"tabs":[draft()]}]}));
        let path = store.path("one");
        // Hold the file so that the system refuses to delete it.
        #[cfg(windows)]
        let _held = {
            use std::os::windows::fs::OpenOptionsExt;
            std::fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(&path)
                .unwrap()
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(temp.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        }
        let failure = Drafts::new(temp.path().to_owned(), "a".into())
            .forget::<(), _>(|| async { panic!("the device went before its backups") })
            .await
            .unwrap_err();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(temp.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        assert!(
            failure.starts_with("Cannot delete 1 of 1 local backups."),
            "{failure}"
        );
        assert!(path.exists());
    }
}
