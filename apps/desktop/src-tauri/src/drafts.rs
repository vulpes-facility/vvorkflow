//! A remote workbench keeps its own tabs and unsaved edits. It can close
//! offline or with read-only access without writing to the PC's workspace.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use vvorkflow_protocol::journal::{self, Journals};
use vvorkflow_protocol::{EngineError, Request, SaveWorkspaceState};

/// The most bytes of a backup as JSON.
const LIMIT: u64 = 16 * 1024 * 1024;

#[derive(Clone)]
pub struct Drafts {
    folder: PathBuf,
    device: String,
    cache: Arc<BackupCache>,
}

/// What the app keeps in memory for the local backups: the number of the
/// unsaved drafts of each backup, by device and workspace key, and the
/// journals of the backups with their last values. A save keeps the count,
/// so that a list of the recent workspaces reads each backup at most once
/// while the app runs.
pub struct BackupCache {
    counts: Mutex<HashMap<(String, String), usize>>,
    journals: Journals,
}

impl Default for BackupCache {
    fn default() -> Self {
        Self {
            counts: Mutex::default(),
            journals: Journals::new(LIMIT),
        }
    }
}

impl BackupCache {
    fn counts(&self) -> std::sync::MutexGuard<'_, HashMap<(String, String), usize>> {
        self.counts.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Writes the whole backup of each workspace whose journal has records,
    /// in `folder`, so that an app of an earlier version, which reads only
    /// the files, reads the last backups. The app calls it when it quits.
    pub fn compact(&self, folder: &Path) {
        if let Err(e) = self.journals.compact(&BackupFolder(folder)) {
            eprintln!("{}", unusable(e).message);
        }
    }
}

/// The folder of the backups through the file APIs of the system, for their
/// journals.
struct BackupFolder<'a>(&'a Path);

impl journal::Folder for BackupFolder<'_> {
    fn read(&self, name: &str, limit: u64) -> io::Result<Option<Vec<u8>>> {
        match std::fs::File::open(self.0.join(name)) {
            Ok(file) => journal::read_at_most(file, limit).map(Some),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        }
    }

    fn replace(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        std::fs::create_dir_all(self.0)?;
        vvorkflow_server::atomic_file::write(&self.0.join(name), bytes)
    }

    fn append(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(self.0.join(name))?;
        file.write_all(bytes)?;
        file.sync_data()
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

/// A backup that the app cannot read or write.
fn unusable(error: impl std::fmt::Display) -> EngineError {
    EngineError::failed(format!("Cannot use the local workspace backup. {error}"))
}

impl Drafts {
    pub fn new(folder: PathBuf, device: String) -> Self {
        Self {
            folder,
            device,
            cache: Arc::default(),
        }
    }

    /// The same backups with the memory that the app keeps for them.
    #[must_use]
    pub fn sharing(mut self, cache: Arc<BackupCache>) -> Self {
        self.cache = cache;
        self
    }

    /// The unsaved drafts of the backup of `key`: the count of its last save
    /// in this run of the app, or else the count of its file, which a
    /// missing or unreadable backup makes zero.
    pub(crate) fn drafts_in(&self, key: &str) -> usize {
        let id = (self.device.clone(), key.to_owned());
        if let Some(count) = self.cache.counts().get(&id) {
            return *count;
        }
        let count = self
            .load(&self.name(key))
            .ok()
            .flatten()
            .filter(|saved| saved.key == key)
            .map_or(0, |saved| unsaved(&saved.state));
        self.cache.counts().insert(id, count);
        count
    }

    /// Writes the whole backup of `key`, as [`BackupCache::compact`], when no
    /// window shows its workspace any more.
    #[cfg(any(test, not(target_os = "android")))]
    pub fn compact(&self, key: &str) {
        let folder = BackupFolder(&self.folder);
        if let Err(e) = self.cache.journals.compact_file(&folder, &self.name(key)) {
            eprintln!("{}", unusable(e).message);
        }
    }

    /// The name of the file of the backup of `key`.
    fn name(&self, key: &str) -> String {
        let digest = Sha256::new()
            .chain_update(self.device.as_bytes())
            .chain_update([0])
            .chain_update(key.as_bytes())
            .finalize();
        format!("{digest:x}.json")
    }

    #[cfg(test)]
    fn path(&self, key: &str) -> PathBuf {
        self.folder.join(self.name(key))
    }

    /// The backup in the file `name`, with the records of its journal, or
    /// none when the file is missing.
    fn load(&self, name: &str) -> io::Result<Option<SaveWorkspaceState>> {
        let Some(value) = self
            .cache
            .journals
            .read(&BackupFolder(&self.folder), name)?
        else {
            return Ok(None);
        };
        serde_json::from_value(value)
            .map(Some)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
    }

    /// Keeps the backup: only what changed since the last one, in its
    /// journal, or else the whole backup.
    fn save(&self, backup: SaveWorkspaceState) -> Result<Value, EngineError> {
        let SaveWorkspaceState { key, state, drafts } = backup;
        let count = unsaved(&state);
        // The fields of the backup, with no copy of the state.
        let mut fields = serde_json::Map::from_iter([
            ("key".to_owned(), Value::String(key.clone())),
            ("state".to_owned(), state),
        ]);
        if let Some(drafts) = drafts {
            fields.insert("drafts".to_owned(), drafts.into());
        }
        self.cache
            .journals
            .write(
                &BackupFolder(&self.folder),
                &self.name(&key),
                Value::Object(fields),
            )
            .map_err(|e| match e.kind() {
                io::ErrorKind::FileTooLarge => {
                    EngineError::too_large("Workspace backup exceeds 16 MiB.")
                }
                _ => unusable(e),
            })?;
        self.cache
            .counts()
            .insert((self.device.clone(), key), count);
        Ok(serde_json::json!({}))
    }

    fn restore(&self, mut workspace: Value) -> Result<Value, EngineError> {
        let key = workspace["key"]
            .as_str()
            .ok_or_else(|| unusable("Missing workspace key."))?;
        workspace["state"] = match self.load(&self.name(key)).map_err(unusable)? {
            Some(saved) if saved.key != key => {
                return Err(unusable("The workspace key changed."));
            }
            Some(saved) => saved.state,
            None => Value::Null,
        };
        Ok(workspace)
    }

    /// The backups of this device, by file name: each file whose name comes
    /// from this device and the key in the file, with the records of its
    /// journal. A file that does not decode belongs to no device that the
    /// app can name, so it stays.
    fn backups(&self) -> Result<Vec<(String, Value)>, EngineError> {
        let unreadable =
            |e: std::io::Error| EngineError::failed(format!("Cannot read the local backups. {e}"));
        let entries = match std::fs::read_dir(&self.folder) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(unreadable(e)),
        };
        let mut found = Vec::new();
        for entry in entries {
            let entry = entry.map_err(unreadable)?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if !name.ends_with(".json") {
                continue;
            }
            let Ok(Some(saved)) = self.load(&name) else {
                continue;
            };
            if self.name(&saved.key) == name {
                found.push((name, saved.state));
            }
        }
        Ok(found)
    }

    /// The unsaved drafts in the backups of this device, for the question
    /// before its removal. Deletes nothing.
    pub fn count(&self) -> Result<usize, EngineError> {
        Ok(self
            .backups()?
            .iter()
            .map(|(_, state)| unsaved(state))
            .sum())
    }

    /// Removes a device, a remote engine or a PC, with its local data: the
    /// backups first, and then the device and its other data with `remove`.
    /// So no backup stays without its device. When a backup does not go, the
    /// device stays, and the error tells how many backups are left
    /// (`failedPrecondition`). The journal of a backup goes first, so that a
    /// backup whose journal stays also stays, and the next try finds it.
    pub async fn forget<T, F: Future<Output = Result<T, EngineError>>>(
        self,
        remove: impl FnOnce() -> F,
    ) -> Result<T, EngineError> {
        crate::blocking::run(move || {
            let backups = self.backups()?;
            let total = backups.len();
            let mut problem = None;
            let mut left = 0;
            let delete = |name: &str| match std::fs::remove_file(self.folder.join(name)) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            };
            for (name, _) in backups {
                self.cache.journals.forget(&name);
                if let Err(e) = delete(&journal::journal_name(&name)).and_then(|()| delete(&name)) {
                    left += 1;
                    problem.get_or_insert(e);
                }
            }
            self.cache
                .counts()
                .retain(|(owner, _), _| *owner != self.device);
            match problem {
                None => Ok(()),
                Some(e) => Err(EngineError::failed(format!(
                    "Cannot delete {left} of {total} local backups. The connection stays, so try again. {e}"
                ))),
            }
        })
        .await??;
        remove().await
    }

    pub async fn request<F: Future<Output = Result<Value, EngineError>>>(
        self,
        request: Request,
        send: impl FnOnce(Request) -> F,
    ) -> Result<Value, EngineError> {
        match request {
            Request::SaveWorkspaceState(save) => {
                crate::blocking::run(move || self.save(save)).await?
            }
            Request::ResumeWorkspace(_) => {
                let mut reply = send(request).await?;
                crate::blocking::run(move || {
                    if let Some(workspace) = reply.pointer_mut("/opened/workspace") {
                        *workspace = self.restore(workspace.take())?;
                    }
                    Ok(reply)
                })
                .await?
            }
            Request::OpenWorkspace(ref open) if open.watch == Some(true) => send(request).await,
            Request::OpenWorkspace(_) | Request::WriteWorkspace(_) => {
                let workspace = send(request).await?;
                crate::blocking::run(move || self.restore(workspace)).await?
            }
            // The drafts of this device stay in its own backups, which the
            // remote engine never reads.
            Request::ListRecentWorkspaces(_) => {
                let mut listed = send(request).await?;
                crate::blocking::run(move || {
                    for entry in listed.as_array_mut().into_iter().flatten() {
                        let drafts = entry["key"].as_str().map(|key| self.drafts_in(key));
                        entry["drafts"] = drafts.into();
                    }
                    listed
                })
                .await
            }
            Request::ForgetWorkspace(ref forget) => {
                let (this, key) = (self.clone(), forget.key.clone());
                let drafts = crate::blocking::run(move || this.drafts_in(&key)).await?;
                if drafts > 0 {
                    return Err(EngineError::failed("This workspace has unsaved edits."));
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
    use vvorkflow_protocol::ErrorCode;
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

    #[tokio::test]
    async fn resume_uses_the_returned_key_and_the_devices_own_journal() {
        use vvorkflow_protocol::{ResumeTarget, ResumeWorkspace};
        let temp = tempfile::tempdir().unwrap();
        let store = |id: &str| Drafts::new(temp.path().to_owned(), id.into());
        let resume = |device: Drafts| async move {
            let request = Request::ResumeWorkspace(ResumeWorkspace {
                target: ResumeTarget::Last,
                worktree_root: None,
                approvals: Vec::new(),
            });
            device
                .request(request, |_| async {
                    Ok(json!({
                        "opened": {
                            "workspace": {"key": "canonical", "state": "host"},
                            "projects": {"entries": []}
                        },
                        "sessions": {"value": []}
                    }))
                })
                .await
        };
        let state = |n| json!({"text":"x".repeat(8000),"revision":n});
        let writer = store("a");
        keep(&writer, "canonical", state(1));
        keep(&writer, "canonical", state(2));
        // Keep the last complete record even if the next write was interrupted.
        let log = temp
            .path()
            .join(journal::journal_name(&writer.name("canonical")));
        let mut bytes = std::fs::read(&log).unwrap();
        bytes.extend_from_slice(b"{");
        std::fs::write(&log, &bytes).unwrap();
        let reply = resume(store("a")).await.unwrap();
        assert_eq!(reply["opened"]["workspace"]["state"], state(2));
        assert_eq!(reply["sessions"], json!({"value":[]}));
        assert_eq!(std::fs::read(log).unwrap(), bytes);
        assert_eq!(
            resume(store("b")).await.unwrap()["opened"]["workspace"]["state"],
            Value::Null
        );
        let path = store("a").path("canonical");
        std::fs::write(&path, "damaged").unwrap();
        assert!(resume(store("a")).await.is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "damaged");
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

    /// A later save of a backup adds only its changes to the journal of the
    /// backup, and a later run of the app reads them.
    #[test]
    fn a_save_of_a_backup_writes_only_its_changes() {
        let temp = tempfile::tempdir().unwrap();
        let store = Drafts::new(temp.path().to_owned(), "a".into())
            .sharing(Arc::new(BackupCache::default()));
        let state = |text: &str| json!({"groups":[{"tabs":[{"kind":"file","worktree":"/w","path":"a.md","editor":{"anchor":0,"head":0,"top":0,"left":0,"draft":{"text":text,"expected":"1"}}}]}]});
        let mut text = "line\n".repeat(20_000);
        keep(&store, "one", state(&text));
        let whole = std::fs::read(store.path("one")).unwrap();
        for _ in 0..10 {
            text.insert(0, 'x');
            keep(&store, "one", state(&text));
        }
        assert_eq!(std::fs::read(store.path("one")).unwrap(), whole);
        let journal = temp.path().join(journal::journal_name(&store.name("one")));
        let records = std::fs::read(journal).unwrap().len();
        assert!(records < 10 * 400, "{records} bytes");
        let later = Drafts::new(temp.path().to_owned(), "a".into());
        assert_eq!(
            later.restore(json!({"key":"one"})).unwrap()["state"],
            state(&text)
        );
        assert_eq!(later.drafts_in("one"), 1);
        // When no window shows the workspace, the file alone has the last
        // backup, as an app of an earlier version reads it.
        store.compact("one");
        let alone: SaveWorkspaceState =
            serde_json::from_slice(&std::fs::read(store.path("one")).unwrap()).unwrap();
        assert_eq!(alone.state, state(&text));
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
        // Each backup has a journal beside it.
        let files = || std::fs::read_dir(temp.path()).unwrap().count();
        assert_eq!(store("a").count().unwrap(), 2);
        assert_eq!(store("c").count().unwrap(), 1);
        assert_eq!(store("d").count().unwrap(), 0);
        // The question deletes nothing.
        assert_eq!(files(), 9);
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
        assert_eq!(files(), 5);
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
        assert_eq!(failure.code, ErrorCode::FailedPrecondition);
        assert!(
            failure
                .message
                .starts_with("Cannot delete 1 of 1 local backups."),
            "{failure}"
        );
        assert!(path.exists());
    }
}
