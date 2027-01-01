//! Exercise the native coordinator without a window. Only the picker and
//! the system mark are ports. Both engine connections and all files are real.

mod seals;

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
        Selection::Download(
            paths.iter().map(|p| self.remote(p)).collect(),
            paths.len() == 1 && self.folder.join(paths[0]).is_file(),
        )
    }

    async fn start(
        &self,
        selection: Selection,
        dialogs: &impl Dialogs,
        mark: impl Provenance + 'static,
    ) -> Report {
        self.choose(selection, dialogs, mark)
            .await
            .unwrap()
            .expect("the picker closed")
    }

    async fn choose(
        &self,
        selection: Selection,
        dialogs: &impl Dialogs,
        mark: impl Provenance + 'static,
    ) -> Result<Option<Report>> {
        let changes = self.changes.clone();
        let target = self.client.transfer_target().await.unwrap();
        timeout(
            LIMIT,
            run::<SMALL_SEALS>(
                &self.owner.0,
                Arc::new(move || changes.notify_one()),
                target,
                selection,
                dialogs,
                Arc::new(mark),
            ),
        )
        .await
        .expect("job did not finish")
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
        self.parts_released().await;
        assert!(self.client.transfer_target().await.is_ok());
    }

    async fn parts_released(&self) {
        fn has_part(folder: &Path) -> bool {
            fs::read_dir(folder).unwrap().flatten().any(|entry| {
                let kind = entry.file_type().unwrap();
                (kind.is_dir() && has_part(&entry.path()))
                    || (kind.is_file() && entry.path().extension().is_some_and(|ext| ext == "part"))
            })
        }
        timeout(LIMIT, async {
            while has_part(&self.folder) || has_part(&self.local) {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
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
async fn a_cancelled_picker_never_joins_the_queue_even_while_a_job_is_running() {
    let test = Test::new().await;
    let jobs = &test.owner.0;
    let active = jobs.enqueue(Direction::Download, Arc::new(|| {})).unwrap();
    active.wait().await.unwrap();
    let id = jobs.snapshot().unwrap().id;
    let cancel = |_: Picker| {
        let state = jobs.snapshot().unwrap();
        assert_eq!(state.id, id);
        assert_eq!(state.queued, 0);
        Vec::new()
    };
    fs::write(test.folder.join("file"), b"remote").unwrap();
    for selection in [
        Selection::Upload(test.remote(""), None, Picker::Files),
        Selection::Upload(test.remote(""), None, Picker::Folder),
        test.download(&["file"]),
        test.download(&["file", "other"]),
    ] {
        let result = timeout(
            Duration::from_secs(2),
            test.choose(selection, &cancel, no_mark),
        )
        .await
        .expect("the picker waited for the active job")
        .unwrap();
        assert!(result.is_none());
    }
    assert_eq!(jobs.snapshot().unwrap().queued, 0);
    assert!(!*active.cancelled.borrow());
}

#[tokio::test]
async fn a_picker_can_stay_open_while_another_transfer_finishes() {
    struct Held {
        opened: Notify,
        release: Notify,
        target: PathBuf,
    }
    impl Dialogs for Held {
        async fn choose(&self, picker: Picker) -> Result<Vec<PathBuf>> {
            assert!(matches!(picker, Picker::Save(ref name) if name == "file"));
            self.opened.notify_one();
            self.release.notified().await;
            Ok(vec![self.target.clone()])
        }
    }
    let test = Test::new().await;
    fs::write(test.folder.join("file"), b"first choice").unwrap();
    let other = test.local.join("other");
    fs::write(&other, b"first transfer").unwrap();
    let dialog = Held {
        opened: Notify::new(),
        release: Notify::new(),
        target: test.local.join("save"),
    };
    let (download, ()) = tokio::join!(
        test.start(test.download(&["file"]), &dialog, |_: &Path| Ok(())),
        async {
            timeout(LIMIT, dialog.opened.notified()).await.unwrap();
            assert!(test.owner.0.snapshot().is_none());
            let upload = test
                .start(test.upload(vec![other]), &no_dialog, no_mark)
                .await;
            assert_eq!(upload.files, 1);
            assert_eq!(
                fs::read(test.folder.join("other")).unwrap(),
                b"first transfer"
            );
            assert!(!dialog.target.exists());
            dialog.release.notify_one();
        }
    );
    assert_eq!(download.files, 1);
    assert_eq!(fs::read(dialog.target).unwrap(), b"first choice");
    test.released().await;
}

#[tokio::test]
async fn a_queued_save_pins_approval_at_selection_and_checks_it_before_publication() {
    let test = Test::new().await;
    let first = test
        .owner
        .0
        .enqueue(Direction::Upload, Arc::new(|| {}))
        .unwrap();
    let target = test.local.join("saved");
    fs::write(&target, b"approved").unwrap();
    fs::write(test.folder.join("item"), b"download").unwrap();
    let picker = |_: Picker| vec![target.clone()];
    let (report, ()) = tokio::join!(
        test.start(test.download(&["item"]), &picker, |_: &Path| Ok(())),
        async {
            timeout(LIMIT, async {
                while test.owner.0.snapshot().unwrap().queued == 0 {
                    test.changes.notified().await;
                }
            })
            .await
            .unwrap();
            fs::write(&target, b"changed while waiting").unwrap();
            drop(first);
            test.answer(Answer::Rename {
                name: "alternative".into(),
            })
            .await;
        }
    );
    assert_eq!(report.files, 1, "{report:?}");
    assert_eq!(fs::read(&target).unwrap(), b"changed while waiting");
    assert_eq!(
        fs::read(test.local.join("alternative")).unwrap(),
        b"download"
    );
    test.released().await;
}

#[tokio::test]
async fn the_explorer_hint_never_turns_a_file_into_a_folder_or_approves_an_overwrite() {
    let test = Test::new().await;
    fs::create_dir(test.folder.join("folder")).unwrap();
    fs::write(test.folder.join("file"), b"data").unwrap();
    let original = test.local.join("original");
    fs::write(&original, b"keep").unwrap();
    for (remote, single_file, destination) in [
        ("folder", true, original.clone()),
        ("file", false, test.local.clone()),
    ] {
        let report = test
            .start(
                Selection::Download(vec![test.remote(remote)], single_file),
                &|_| vec![destination.clone()],
                no_mark,
            )
            .await;
        assert_eq!((report.files, report.folders), (0, 0));
        assert!(
            report
                .error
                .as_deref()
                .unwrap()
                .contains("selected entry changed")
        );
    }
    assert_eq!(fs::read(&original).unwrap(), b"keep");
    assert_eq!(fs::read_dir(&test.local).unwrap().count(), 1);
    let bad = Selection::Download(vec![test.remote("file"), test.remote("folder")], true);
    assert!(test.choose(bad, &no_dialog, no_mark).await.is_err());
    assert!(test.owner.0.snapshot().is_none());
    test.released().await;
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
async fn a_cancelled_download_reports_a_replaced_part_and_preserves_the_save_target() {
    let test = Test::new().await;
    fs::write(test.folder.join("app.exe"), b"program").unwrap();
    let saved = test.local.join("chosen.exe");
    fs::write(&saved, b"old").unwrap();
    let existing = test.local.join("chosen.exe.part");
    fs::write(&existing, b"user").unwrap();
    let jobs = test.owner.0.clone();
    let report = test
        .start(
            test.download(&["app.exe"]),
            &|_| vec![saved.clone()],
            move |path: &Path| {
                assert_eq!(path.file_name().unwrap(), "chosen.exe.2.part");
                fs::rename(path, path.with_extension("moved")).unwrap();
                fs::write(path, b"replacement").unwrap();
                jobs.cancel(&jobs.snapshot().unwrap().id);
                Ok(())
            },
        )
        .await;
    assert!(report.cancelled, "{report:?}");
    assert!(
        report
            .issues
            .iter()
            .any(|issue| issue.path.ends_with("chosen.exe.2.part")
                && issue.reason.contains("Could not remove")),
        "{report:?}"
    );
    assert_eq!(fs::read(&saved).unwrap(), b"old");
    assert_eq!(fs::read(existing).unwrap(), b"user");
    assert_eq!(
        fs::read(test.local.join("chosen.exe.2.part")).unwrap(),
        b"replacement"
    );
}

#[tokio::test]
async fn a_real_part_file_can_share_a_download_with_its_namesake_in_either_order() {
    for name in ["model.part", "model.2.part"] {
        for selection in [["model", name], [name, "model"]] {
            let test = Test::new().await;
            if name != "model.part" {
                fs::write(test.local.join("model.part"), b"existing").unwrap();
            }
            fs::write(test.folder.join("model"), b"complete").unwrap();
            fs::write(test.folder.join(name), b"ordinary").unwrap();
            let picker = |_: Picker| vec![test.local.clone()];
            let report = tokio::select! {
                report = test.start(test.download(&selection), &picker, |_: &Path| Ok(())) => report,
                _ = test.question() => panic!("the transfer's temporary name caused a conflict"),
            };
            assert_eq!(report.files, 2, "{report:?}");
            assert_eq!(fs::read(test.local.join("model")).unwrap(), b"complete");
            assert_eq!(fs::read(test.local.join(name)).unwrap(), b"ordinary");
            if name != "model.part" {
                assert_eq!(
                    fs::read(test.local.join("model.part")).unwrap(),
                    b"existing"
                );
            }
        }
    }
}

#[tokio::test]
async fn choosing_a_new_name_keeps_the_bytes_of_the_small_batch() {
    let test = Test::new().await;
    let source = test.local.join("item.txt");
    fs::write(&source, b"sent").unwrap();
    fs::write(test.folder.join("item.txt"), b"keep").unwrap();
    let (report, ()) = tokio::join!(
        test.start(test.upload(vec![source.clone()]), &no_dialog, no_mark),
        async {
            test.question().await;
            fs::write(&source, b"changed").unwrap();
            test.answer(Answer::Rename {
                name: "new.txt".into(),
            })
            .await;
        },
    );
    assert_eq!(report.files, 1, "{report:?}");
    assert_eq!(fs::read(test.folder.join("item.txt")).unwrap(), b"keep");
    assert_eq!(fs::read(test.folder.join("new.txt")).unwrap(), b"sent");
    test.released().await;
}

#[tokio::test]
async fn a_lost_connection_reports_the_actual_part_name() {
    use vvorkflow_protocol::TransferBegin;
    let test = Test::new().await;
    fs::write(test.folder.join("name.part"), b"user").unwrap();
    let ticket = test
        .owner
        .0
        .enqueue(Direction::Upload, Arc::new(|| ()))
        .unwrap();
    let mut client = test
        .client
        .transfer_target()
        .await
        .unwrap()
        .connect()
        .await
        .unwrap();
    let mut job = Job::new(&ticket, &mut client);
    let id = job
        .client
        .begin(TransferBegin {
            worktree: test.tree.clone(),
            path: "name".into(),
            size: "8".into(),
            execute: 0,
        })
        .await
        .unwrap()
        .upload;
    job.client.write(&test.tree, &id, 0, b"part").await.unwrap();
    let part = test.folder.join("name.2.part");
    assert_eq!(fs::read(&part).unwrap(), b"part");
    test.client.set_remote_enabled(false).await;
    timeout(LIMIT, job.client.closed()).await.unwrap();
    job.finish_uploads().await;
    let report = job.finish(Err(disconnected()));
    assert!(
        report
            .issues
            .iter()
            .any(|issue| issue.path.ends_with("name.2.part")
                && issue.reason.contains("did not confirm")),
        "{report:?}"
    );
    timeout(LIMIT, async {
        while part.exists() {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(fs::read(test.folder.join("name.part")).unwrap(), b"user");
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
    // A stream is published before the next small batch starts.
    let first = vec![1; vvorkflow_protocol::SMALL_FILE as usize + 1];
    fs::write(test.folder.join("first"), &first).unwrap();
    fs::write(test.folder.join("second"), b"second").unwrap();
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
    assert_eq!(fs::read(test.local.join("first")).unwrap(), first);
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
    let bytes = u128::from(u64::MAX) + 1;
    first
        .show("file", 1, 2, bytes, Some((1_200_000_000, 5_000_000_000)))
        .unwrap();
    let active = jobs.snapshot().unwrap();
    assert_eq!((active.direction, active.queued), (Direction::Upload, 2));
    assert_eq!(active.bytes, "18446744073709551616");
    let file = active.file.unwrap();
    assert_eq!(file.done, "1200000000");
    assert_eq!(file.total, "5000000000");
    first.show("folder", 2, 3, bytes, None).unwrap();
    assert!(jobs.snapshot().unwrap().file.is_none());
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
        json!({"kind":"download","singleFile":true,"entries":[remote],"destination":"/tmp"}),
        json!({"kind":"download","singleFile":true,"entries":[{"worktree":"a","path":"b","replace":true}]}),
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

async fn check_volume(volume: &Path, expect_refusal: Option<String>) {
    let test = Test::new().await;
    let target = tempfile::tempdir_in(volume).unwrap();
    let bytes = (0..=255u8)
        .cycle()
        .take(1024 * 1024 + 1)
        .collect::<Vec<_>>();
    let file = target.path().join("받은파일.bin");
    fs::write(test.folder.join("original.bin"), &bytes).unwrap();
    let jobs = test.owner.0.clone();
    let result = test
        .choose(
            test.download(&["original.bin"]),
            &|_| vec![file.clone()],
            move |path: &Path| {
                let progress = jobs.snapshot().unwrap();
                assert_eq!(progress.name, "original.bin");
                let file = progress.file.unwrap();
                assert_eq!(file.total, "1048577");
                assert_eq!(file.done, progress.bytes);
                crate::remote_copies::provenance::system().mark(path)
            },
        )
        .await;
    test.released().await;
    if let Some(message) = expect_refusal {
        // A volume can fail at picker preflight or when staging starts.
        let reason = match result {
            Err(error) => error.message,
            Ok(Some(report)) => {
                assert_eq!(report.files, 0, "{report:?}");
                report.error.expect("the volume must be refused")
            }
            Ok(None) => panic!("the picker closed"),
        };
        assert!(!file.exists());
        assert!(reason.contains(&message), "{reason}");
        assert_eq!(fs::read_dir(target.path()).unwrap().count(), 0);
        eprintln!("Refused the test destination before reading the file: {reason}");
        return;
    }
    let report = result.unwrap().unwrap();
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
    crate::remote_copies::provenance::zone::verify(&file).unwrap();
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

#[tokio::test]
#[cfg_attr(
    not(windows),
    ignore = "measure the system origin service on a local download"
)]
async fn a_thousand_downloads_include_local_writes_and_the_system_origin_service() {
    // Compare against serial checks on the very same runner. The service
    // depends on local policy, scanner load and storage, so time is not a gate.
    measure_download::<1>().await;
    measure_download::<SMALL_SEALS>().await;
}

async fn measure_download<const SEALS: usize>() {
    use std::io::Write;
    use std::sync::Mutex;
    use std::time::Instant;

    let test = Test::new().await;
    let source = test.folder.join("small");
    fs::create_dir(&source).unwrap();
    for i in 0..1000 {
        fs::write(source.join(format!("{i}.bin")), [i as u8; 4096]).unwrap();
    }
    let times = Arc::new(Mutex::new((0, Duration::ZERO)));
    let saved = times.clone();
    let mark = crate::remote_copies::provenance::system();
    let measured = move |file: &Path| {
        let started = Instant::now();
        mark.mark(file)?;
        let elapsed = started.elapsed();
        let mut sample = saved.lock().unwrap();
        sample.0 += 1;
        sample.1 += elapsed;
        Ok(())
    };
    let picker = |_: Picker| vec![test.local.clone()];
    let target = test.client.transfer_target().await.unwrap();
    let started = Instant::now();
    let report = timeout(
        Duration::from_secs(600),
        run::<SEALS>(
            &test.owner.0,
            Arc::new(|| {}),
            target,
            test.download(&["small"]),
            &picker,
            Arc::new(measured),
        ),
    )
    .await
    .unwrap()
    .unwrap()
    .unwrap();
    let elapsed = started.elapsed();
    let (count, marks) = *times.lock().unwrap();
    writeln!(std::io::stderr().lock(),
        "Marked download on {} (limit {SEALS}): {count} files of 4096 bytes, total {elapsed:?}, sum of system marks {marks:?}, per file {:?}, per mark {:?}",
        std::env::consts::OS, elapsed / 1000, marks / 1000).unwrap();
    assert_eq!(
        (report.files, report.failed, report.skipped, count),
        (1000, 0, 0, 1000),
        "{report:?}"
    );
    for i in 0..1000 {
        let path = test.local.join(format!("small/{i}.bin"));
        assert_eq!(fs::read(&path).unwrap(), [i as u8; 4096]);
        #[cfg(windows)]
        crate::remote_copies::provenance::zone::verify(&path).unwrap();
    }
    test.released().await;
}
