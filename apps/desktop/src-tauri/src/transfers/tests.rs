//! Exercise the native coordinator without a window. Only the picker and
//! the system mark are ports. Both engine connections and all files are real.

use std::fs;
use std::path::Path;
use std::time::Duration;
use tokio::sync::Notify;
use tokio::time::{sleep, timeout};
use vvorkflow_engine::Engine;
use vvorkflow_protocol::{OpenFolder, Request as EngineRequest};
use vvorkflow_server::{Endpoint, EngineClient, Limits, RemoteListener, Token, serve};

use super::*;
use crate::remote_copies::provenance::Provenance;

const LIMIT: Duration = Duration::from_secs(30);

struct Test {
    _base: tempfile::TempDir,
    server: tokio::task::JoinHandle<std::result::Result<(), String>>,
    client: EngineClient,
    local: PathBuf,
    folder: PathBuf,
    private: PathBuf,
    tree: String,
    owner: Owner,
    changes: Arc<Notify>,
}

impl Drop for Test {
    fn drop(&mut self) {
        self.server.abort();
    }
}

impl Test {
    async fn new() -> Self {
        #[cfg(unix)]
        let base = tempfile::tempdir_in("/tmp").unwrap();
        #[cfg(windows)]
        let base = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        let root = base.path().canonicalize().unwrap();
        #[cfg(windows)]
        let root = base.path().to_owned();
        let local = root.join("computer");
        let projects = root.join("projects");
        let folder = projects.join("demo");
        let private = root.join("private");
        fs::create_dir(&local).unwrap();
        fs::create_dir_all(&folder).unwrap();
        let endpoint = Endpoint::in_folder(root.join("run"));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let token = || Token::new("0123456789abcdefghijklmnopqrstuvwxyz-_ABCDEF").unwrap();
        let remote = RemoteListener::new(listener, token()).unwrap();
        let engine = Arc::new(Engine::new(&projects).unwrap());
        let server =
            tokio::spawn(
                async move { serve(&endpoint, engine, Limits::default(), Some(remote)).await },
            );
        let client = EngineClient::remote(address, token());
        let opened = client
            .request(EngineRequest::OpenFolder(OpenFolder {
                path: folder.to_string_lossy().into_owned(),
                ..Default::default()
            }))
            .await
            .unwrap();
        let tree = opened["worktrees"][0]["path"].as_str().unwrap().to_owned();
        Self {
            _base: base,
            server,
            client,
            local,
            folder,
            private,
            tree,
            owner: Owner::default(),
            changes: Arc::default(),
        }
    }

    fn remote(&self, path: &str) -> Remote {
        Remote {
            worktree: self.tree.clone(),
            path: path.to_owned(),
        }
    }

    fn upload(&self, paths: Vec<PathBuf>) -> Selection {
        Selection::Upload(self.remote(""), Some(paths), Picker::Files)
    }

    fn download(&self, paths: &[&str]) -> Selection {
        Selection::Download(paths.iter().map(|p| self.remote(p)).collect())
    }

    async fn start(
        &self,
        selection: Selection,
        dialogs: &impl Dialogs,
        mark: impl Provenance + 'static,
    ) -> Report {
        let direction = match selection {
            Selection::Download(_) => Direction::Download,
            Selection::Upload(..) => Direction::Upload,
        };
        let changes = self.changes.clone();
        let ticket = self
            .owner
            .0
            .enqueue(direction, Arc::new(move || changes.notify_one()))
            .unwrap();
        let target = self.client.transfer_target().await.unwrap();
        timeout(
            LIMIT,
            run(
                &ticket,
                target,
                selection,
                dialogs,
                self.private.clone(),
                Arc::new(mark),
            ),
        )
        .await
        .expect("job did not finish")
        .unwrap()
    }

    async fn question(&self) -> Progress {
        timeout(LIMIT, async {
            loop {
                if let Some(state) = self.owner.0.snapshot()
                    && state.question.is_some()
                {
                    return state;
                }
                self.changes.notified().await;
            }
        })
        .await
        .expect("expected an active conflict")
    }

    async fn answer(&self, answer: Answer) -> queue::Question {
        let state = self.question().await;
        let question = state.question.unwrap();
        self.owner
            .0
            .answer(&state.id, &question.key, answer)
            .unwrap();
        question
    }

    async fn released(&self) {
        let stages = self
            .folder
            .parent()
            .unwrap()
            .join(".vvorkflow/transfer-stages");
        for path in [stages, self.private.join("transfer-stages")] {
            timeout(LIMIT, async {
                while path.exists() && fs::read_dir(&path).unwrap().next().is_some() {
                    sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
        }
        assert!(self.client.transfer_target().await.is_ok());
    }
}

impl<F> Dialogs for F
where
    F: Fn(Picker) -> Vec<PathBuf> + Sync,
{
    async fn choose(&self, picker: Picker) -> Result<Vec<PathBuf>> {
        Ok(self(picker))
    }
}

impl<F> Provenance for F
where
    F: Fn(&Path) -> std::result::Result<(), String> + Send + Sync,
{
    fn mark(&self, path: &Path) -> std::result::Result<(), String> {
        self(path)
    }
}

fn no_dialog(_: Picker) -> Vec<PathBuf> {
    panic!("unexpected picker")
}
fn no_mark(_: &Path) -> std::result::Result<(), String> {
    panic!("unexpected mark")
}

#[tokio::test]
async fn the_native_queue_streams_binary_and_empty_files_and_lists_protected_names() {
    let test = Test::new().await;
    let source = test.local.join("그림");
    fs::create_dir_all(source.join("empty")).unwrap();
    fs::create_dir_all(source.join(".git")).unwrap();
    fs::write(source.join(".git/config"), "hidden").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&test.local, source.join("link")).unwrap();
    let bytes = (0u8..=255)
        .cycle()
        .take(2 * 1024 * 1024 + 7)
        .collect::<Vec<_>>();
    fs::write(source.join("파일.png"), &bytes).unwrap();
    for i in 0..133 {
        fs::write(source.join(format!("{i}.bin")), vec![i; i as usize]).unwrap();
    }
    let upload = test
        .start(
            Selection::Upload(test.remote(""), None, Picker::Folder),
            &|picker| {
                assert!(matches!(picker, Picker::Folder));
                vec![source.clone()]
            },
            no_mark,
        )
        .await;
    assert_eq!(
        (upload.files, upload.folders, upload.failed),
        (134, 2, 0),
        "{upload:?}"
    );
    assert_eq!(upload.skipped, if cfg!(unix) { 2 } else { 1 }, "{upload:?}");
    assert!(
        upload
            .issues
            .iter()
            .any(|i| i.path == "그림/.git" && i.skipped)
    );
    assert_eq!(fs::read(test.folder.join("그림/파일.png")).unwrap(), bytes);
    test.released().await;
    let remote = test.folder.join("그림");
    fs::create_dir(remote.join(".git")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&test.local, remote.join("link")).unwrap();
    let destination = test.local.join("destination");
    fs::create_dir(&destination).unwrap();
    let marks = Arc::new(std::sync::atomic::AtomicUsize::default());
    let marked = marks.clone();
    let download = test
        .start(
            test.download(&["그림"]),
            &|picker| {
                assert!(matches!(picker, Picker::Destination));
                vec![destination.clone()]
            },
            move |path: &Path| {
                assert!(path.is_file());
                marked.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                Ok(())
            },
        )
        .await;
    assert_eq!(
        (download.files, download.folders, download.failed),
        (134, 2, 0),
        "{download:?}"
    );
    assert_eq!(download.skipped, upload.skipped, "{download:?}");
    assert_eq!(marks.load(std::sync::atomic::Ordering::Relaxed), 134);
    let saved = destination.join("그림");
    assert!(saved.join("empty").is_dir());
    assert!(!saved.join(".git").exists());
    assert!(!saved.join("link").exists());
    assert_eq!(fs::read(saved.join("파일.png")).unwrap(), bytes);
    for i in 0..133 {
        assert_eq!(
            fs::read(saved.join(format!("{i}.bin"))).unwrap(),
            vec![i; i as usize]
        );
    }
    test.released().await;
}

#[tokio::test]
async fn cancelling_a_conflict_counts_later_successes_of_the_same_acknowledged_batch() {
    let test = Test::new().await;
    let first = test.local.join("first");
    let later = test.local.join("later");
    fs::write(&first, b"new").unwrap();
    fs::write(&later, b"kept").unwrap();
    fs::write(test.folder.join("first"), b"old").unwrap();
    let (report, question) = tokio::join!(
        test.start(test.upload(vec![first, later]), &no_dialog, no_mark),
        test.answer(Answer::Cancel)
    );
    assert!(report.cancelled);
    assert_eq!(question.name, "first");
    assert_eq!(fs::read(test.folder.join("first")).unwrap(), b"old");
    assert_eq!(fs::read(test.folder.join("later")).unwrap(), b"kept");
    assert_eq!((report.files, report.failed), (1, 0), "{report:?}");
    test.released().await;
}

#[tokio::test]
async fn only_the_native_save_dialog_can_replace_a_file_and_the_mark_is_required() {
    let test = Test::new().await;
    fs::write(test.folder.join("app.exe"), b"program").unwrap();
    let saved = test.local.join("chosen.exe");
    fs::write(&saved, b"old").unwrap();
    let choose = |picker| {
        assert!(matches!(picker,Picker::Save(name) if name=="app.exe"));
        vec![saved.clone()]
    };
    let fail = test
        .start(test.download(&["app.exe"]), &choose, |path: &Path| {
            assert_eq!(fs::read(path).unwrap(), b"program");
            Err("No origin mark on this disk.".into())
        })
        .await;
    assert_eq!((fail.files, fail.failed), (0, 1), "{fail:?}");
    assert_eq!(fail.issues[0].path, "app.exe");
    assert!(fail.issues[0].reason.contains("origin mark"));
    assert_eq!(fs::read(&saved).unwrap(), b"old");
    test.released().await;
    let ok = test
        .start(test.download(&["app.exe"]), &choose, |path: &Path| {
            assert_eq!(fs::read(path).unwrap(), b"program");
            Ok(())
        })
        .await;
    assert_eq!((ok.files, ok.failed), (1, 0), "{ok:?}");
    assert_eq!(fs::read(saved).unwrap(), b"program");
    test.released().await;
}

#[tokio::test]
async fn a_late_change_to_the_save_target_requires_a_different_name_and_keeps_the_marked_stage() {
    let test = Test::new().await;
    let saved = test.local.join("a.txt");
    fs::write(&saved, b"old").unwrap();
    fs::write(test.folder.join("a.txt"), b"new").unwrap();
    fs::write(test.local.join("a (2).txt"), b"taken").unwrap();
    let picker = |_: Picker| vec![saved.clone()];
    let changed = saved.clone();
    let task = test.start(test.download(&["a.txt"]), &picker, move |_: &Path| {
        fs::write(&changed, b"edited during the transfer").unwrap();
        Ok(())
    });
    let (report, ()) = tokio::join!(task, async {
        let first = test
            .answer(Answer::Rename {
                name: "../outside".into(),
            })
            .await;
        assert_eq!(first.suggestion, "a (3).txt");
        let second = test
            .answer(Answer::Rename {
                name: "new.txt".into(),
            })
            .await;
        assert_ne!(first.key, second.key);
        assert!(second.reason.contains("valid file name"));
    });
    assert_eq!(report.files, 1, "{report:?}");
    assert_eq!(fs::read(saved).unwrap(), b"edited during the transfer");
    assert_eq!(fs::read(test.local.join("new.txt")).unwrap(), b"new");
    assert!(!test.local.parent().unwrap().join("outside").exists());
    test.released().await;
}

#[tokio::test]
async fn a_folder_conflict_never_merges_and_a_descendant_conflict_skips_only_that_file() {
    let test = Test::new().await;
    let source = test.folder.join("folder");
    fs::create_dir(&source).unwrap();
    fs::write(source.join("name"), b"new").unwrap();
    let first = test.local.join("folder");
    fs::create_dir(&first).unwrap();
    fs::write(first.join("existing"), b"keep").unwrap();
    let second = test.local.join("folder (2)");
    let dest = second.clone();
    let picker = |p| {
        assert!(matches!(p, Picker::Destination));
        vec![test.local.clone()]
    };
    let task = test.start(test.download(&["folder"]), &picker, move |_: &Path| {
        fs::write(dest.join("name"), b"concurrent").unwrap();
        Ok(())
    });
    let (report, answer) = tokio::join!(
        task,
        test.answer(Answer::Rename {
            name: "folder (2)".into()
        })
    );
    assert_eq!(answer.suggestion, "folder (2)");
    assert_eq!(
        (report.folders, report.files, report.skipped),
        (1, 0, 1),
        "{report:?}"
    );
    assert_eq!(report.issues[0].path, "folder/name");
    assert!(report.issues[0].skipped);
    assert!(!first.join("name").exists());
    assert_eq!(fs::read(first.join("existing")).unwrap(), b"keep");
    assert_eq!(fs::read(second.join("name")).unwrap(), b"concurrent");
    test.released().await;
}

#[tokio::test]
async fn losing_the_window_connection_cancels_an_open_question_and_does_not_resume_it() {
    let test = Test::new().await;
    let source = test.local.join("name");
    fs::write(&source, b"new").unwrap();
    fs::write(test.folder.join("name"), b"keep").unwrap();
    let (report, ()) = tokio::join!(
        test.start(test.upload(vec![source]), &no_dialog, no_mark),
        async {
            test.question().await;
            test.client.set_remote_enabled(false).await;
            test.client.set_remote_enabled(true).await;
        }
    );
    assert!(
        report
            .error
            .as_deref()
            .is_some_and(|s| s.contains("connection closed")),
        "{report:?}"
    );
    assert!(test.owner.0.snapshot().is_none());
    assert_eq!(fs::read(test.folder.join("name")).unwrap(), b"keep");
    assert!(!test.folder.join("name (2)").exists());
}

#[tokio::test]
async fn cancel_during_the_origin_check_removes_the_stage_and_keeps_the_completed_file() {
    let test = Test::new().await;
    for file in ["first", "second"] {
        fs::write(test.folder.join(file), file).unwrap();
    }
    let jobs = test.owner.0.clone();
    let report = test
        .start(
            test.download(&["first", "second"]),
            &|p| {
                assert!(matches!(p, Picker::Destination));
                vec![test.local.clone()]
            },
            move |file: &Path| {
                if fs::read(file).unwrap() == b"second" {
                    let id = jobs.snapshot().unwrap().id;
                    jobs.cancel(&id);
                }
                Ok(())
            },
        )
        .await;
    assert!(report.cancelled, "{report:?}");
    assert_eq!(report.files, 1);
    assert_eq!(fs::read(test.local.join("first")).unwrap(), b"first");
    assert!(!test.local.join("second").exists());
    test.released().await;
}

#[tokio::test]
async fn jobs_run_in_order_and_keys_and_drop_permissions_belong_to_one_window() {
    let owner = Owner::default();
    let jobs = owner.0.clone();
    let other = Owner::default();
    let paths = vec![PathBuf::from("selection")];
    let old = jobs.receive(&paths).unwrap();
    let key = jobs.receive(&paths).unwrap();
    assert!(jobs.take_drop(&old).is_err());
    assert!(other.0.take_drop(&key).is_err());
    assert_eq!(jobs.take_drop(&key).unwrap(), paths);
    assert!(jobs.take_drop(&key).is_err());
    let first = jobs.enqueue(Direction::Upload, Arc::new(|| {})).unwrap();
    let second = jobs.enqueue(Direction::Download, Arc::new(|| {})).unwrap();
    let third = jobs.enqueue(Direction::Upload, Arc::new(|| {})).unwrap();
    first.wait().await.unwrap();
    let active = jobs.snapshot().unwrap();
    assert_eq!((active.direction, active.queued), (Direction::Upload, 2));
    assert!(
        timeout(Duration::from_millis(5), second.wait())
            .await
            .is_err()
    );
    drop(first);
    second.wait().await.unwrap();
    assert_eq!(jobs.snapshot().unwrap().direction, Direction::Download);
    jobs.cancel(&active.id);
    assert!(!*second.cancelled.borrow());
    assert!(jobs.answer(&active.id, "old", Answer::Cancel).is_err());
    let key = jobs.receive(&paths).unwrap();
    drop(owner);
    assert!(*second.cancelled.borrow());
    assert!(third.wait().await.is_err());
    assert!(jobs.take_drop(&key).is_err());
    assert!(jobs.enqueue(Direction::Upload, Arc::new(|| {})).is_err());
}

#[test]
fn the_page_cannot_give_any_local_path_or_permission_to_overwrite() {
    use serde_json::{from_value, json};
    let remote = json!({"worktree":"demo","path":"file"});
    for request in [
        json!({"kind":"drop","destination":remote,"token":"1","paths":["/tmp/a"]}),
        json!({"kind":"uploadFiles","destination":remote,"path":"/tmp/a"}),
        json!({"kind":"download","entries":[remote],"destination":"/tmp"}),
        json!({"kind":"download","entries":[{"worktree":"a","path":"b","replace":true}]}),
    ] {
        assert!(from_value::<Request>(request).is_err());
    }
    assert!(from_value::<Answer>(json!({"kind":"overwrite"})).is_err());
    assert!(from_value::<Answer>(json!({"kind":"rename","name":"a","replace":true})).is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn read_only_folders_refuse_upload_and_download_and_keep_the_save_target() {
    use std::os::unix::fs::PermissionsExt;
    // SAFETY: geteuid has no arguments or preconditions.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let test = Test::new().await;
    let to = test.folder.join("locked");
    fs::create_dir(&to).unwrap();
    fs::write(to.join("saved"), b"keep remote").unwrap();
    let large = test.local.join("large");
    fs::write(&large, vec![1; 30000]).unwrap();
    let small = test.local.join("small");
    fs::write(&small, b"bytes").unwrap();
    fs::set_permissions(&to, fs::Permissions::from_mode(0o555)).unwrap();
    let upload = |path| Selection::Upload(test.remote("locked"), Some(vec![path]), Picker::Files);
    let first = test.start(upload(small), &no_dialog, no_mark).await;
    let last = test.start(upload(large), &no_dialog, no_mark).await;
    fs::set_permissions(&to, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(first.files + last.files, 0);
    assert!(
        first
            .error
            .as_deref()
            .is_some_and(|s| s.contains("not writable")),
        "{first:?}"
    );
    assert_eq!(last.failed, 1, "{last:?}");
    assert!(last.issues[0].reason.contains("not writable"), "{last:?}");
    assert_eq!(fs::read(to.join("saved")).unwrap(), b"keep remote");
    assert_eq!(fs::read_dir(&to).unwrap().count(), 1);
    let save = test.local.join("saved");
    fs::write(&save, b"keep local").unwrap();
    fs::set_permissions(&test.local, fs::Permissions::from_mode(0o555)).unwrap();
    let get = test
        .start(
            test.download(&["locked/saved"]),
            &|_| vec![save.clone()],
            no_mark,
        )
        .await;
    fs::set_permissions(&test.local, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(get.failed, 1, "{get:?}");
    assert!(get.issues[0].reason.contains("not writable"), "{get:?}");
    assert_eq!(fs::read(save).unwrap(), b"keep local");
    test.released().await;
}

fn system_mark(path: &Path) -> std::result::Result<(), String> {
    crate::remote_copies::provenance::system().mark(path)
}

async fn check_volume(volume: &Path, expect_refusal: Option<String>) {
    let test = Test::new().await;
    let target = tempfile::tempdir_in(volume).unwrap();
    let bytes = (0..=255u8)
        .cycle()
        .take(1024 * 1024 + 1)
        .collect::<Vec<_>>();
    let file = target.path().join("받은파일.bin");
    fs::write(test.folder.join("original.bin"), &bytes).unwrap();
    let report = test
        .start(
            test.download(&["original.bin"]),
            &|_| vec![file.clone()],
            system_mark,
        )
        .await;
    test.released().await;
    if let Some(message) = expect_refusal {
        assert_eq!(report.files, 0, "{report:?}");
        assert!(!file.exists());
        assert!(
            report.error.as_ref().is_some_and(|v| v.contains(&message)),
            "{report:?}"
        );
        assert_eq!(fs::read_dir(target.path()).unwrap().count(), 0);
        eprintln!("Refused the test destination before reading the file: {report:?}");
        return;
    }
    assert_eq!(fs::read(&file).unwrap(), bytes);
    assert_eq!(report.failed, 0, "{report:?}");
    #[cfg(target_os = "macos")]
    {
        let status = vvorkflow_engine::process::helper("/usr/bin/xattr")
            .args(["-p", "com.apple.quarantine"])
            .arg(&file)
            .output()
            .unwrap();
        assert!(status.status.success());
        assert!(!status.stdout.is_empty());
    }
    #[cfg(windows)]
    {
        let mut ads = file.as_os_str().to_owned();
        ads.push(":Zone.Identifier");
        assert!(fs::read_to_string(ads).unwrap().contains("ZoneId=3"));
    }
    let again = test
        .start(test.upload(vec![file]), &no_dialog, no_mark)
        .await;
    assert_eq!(again.files, 1, "{again:?}");
    assert_eq!(fs::read(test.folder.join("받은파일.bin")).unwrap(), bytes);
    test.released().await;
}

#[tokio::test]
async fn the_system_mark_survives_publication_and_the_bytes_round_trip() {
    let temp = tempfile::tempdir().unwrap();
    check_volume(&temp.path().canonicalize().unwrap(), None).await;
}

#[tokio::test]
#[ignore = "set VVORKFLOW_TEST_TRANSFER_FOLDER to a disposable volume or share"]
async fn round_trip_on_a_second_volume_or_share() {
    let volume = std::env::var_os("VVORKFLOW_TEST_TRANSFER_FOLDER").unwrap();
    check_volume(
        Path::new(&volume),
        std::env::var("VVORKFLOW_TEST_TRANSFER_REFUSAL").ok(),
    )
    .await;
}
