use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

/// A remote file in memory, in place of an engine.
struct Remote {
    file: Mutex<RemoteFile>,
    /// The reads of parts with bytes, after the probe of each attempt.
    parts: AtomicUsize,
    probes: AtomicUsize,
    /// What a read of a part with bytes does first.
    on_part: Box<dyn Fn(&mut RemoteFile) + Send + Sync>,
    /// A read of a part with bytes never ends.
    hangs: bool,
}

#[derive(Clone)]
struct RemoteFile {
    bytes: Vec<u8>,
    revision: String,
    executable: Option<bool>,
    /// The name that `file.readLoose` gives.
    name: Option<String>,
}

impl Remote {
    fn new(bytes: &[u8]) -> Self {
        Remote {
            file: Mutex::new(RemoteFile {
                bytes: bytes.to_vec(),
                revision: "r1".to_owned(),
                executable: Some(false),
                name: None,
            }),
            parts: AtomicUsize::new(0),
            probes: AtomicUsize::new(0),
            on_part: Box::new(|_| {}),
            hangs: false,
        }
    }

    fn change(&self, bytes: &[u8], revision: &str) {
        let mut file = self.file.lock().unwrap();
        file.bytes = bytes.to_vec();
        file.revision = revision.to_owned();
    }
}

impl RangeReader for Remote {
    fn read(
        &self,
        offset: u64,
        length: u32,
        revision: Option<String>,
    ) -> impl Future<Output = Result<FileRange, EngineError>> + Send {
        let hangs = self.hangs && length > 0;
        let answer = {
            let mut file = self.file.lock().unwrap();
            if length > 0 {
                self.parts.fetch_add(1, Ordering::SeqCst);
                (self.on_part)(&mut file);
            } else {
                self.probes.fetch_add(1, Ordering::SeqCst);
            }
            if revision.is_some_and(|revision| revision != file.revision) {
                Err(refused(ErrorCode::Conflict, "changed"))
            } else {
                let start = (offset as usize).min(file.bytes.len());
                let end = (start + length as usize).min(file.bytes.len());
                Ok(FileRange {
                    data: base64::engine::general_purpose::STANDARD.encode(&file.bytes[start..end]),
                    size: file.bytes.len() as u64,
                    revision: file.revision.clone(),
                    executable: file.executable,
                    name: file.name.clone(),
                })
            }
        };
        async move {
            if hangs {
                std::future::pending::<()>().await;
            }
            answer
        }
    }
}

struct FakeClock(Mutex<Instant>);

impl FakeClock {
    fn pass(&self, time: Duration) {
        *self.0.lock().unwrap() += time;
    }
}

impl Clock for FakeClock {
    fn now(&self) -> Instant {
        *self.0.lock().unwrap()
    }
}

#[derive(Default)]
struct Marks {
    fails: AtomicBool,
    marked: Mutex<Vec<(PathBuf, String)>>,
}

impl Provenance for Marks {
    fn mark(&self, file: &Path, source: &str) -> Result<(), String> {
        if self.fails.load(Ordering::SeqCst) {
            return Err("no mark".to_owned());
        }
        self.marked
            .lock()
            .unwrap()
            .push((file.to_owned(), source.to_owned()));
        Ok(())
    }
}

struct Setup {
    _temp: tempfile::TempDir,
    folder: PathBuf,
    clock: Arc<FakeClock>,
    marks: Arc<Marks>,
    copies: RemoteCopies,
}

fn setup(limits: Limits) -> Setup {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path().join("remote-copies");
    let clock = Arc::new(FakeClock(Mutex::new(Instant::now())));
    let marks = Arc::new(Marks::default());
    let copies = RemoteCopies::new(folder.clone(), limits, clock.clone(), marks.clone());
    Setup {
        _temp: temp,
        folder,
        clock,
        marks,
        copies,
    }
}

fn entry(path: &str) -> Wanted {
    Wanted {
        device: "peer:one".to_owned(),
        workspace: "/work/app.code-workspace".to_owned(),
        engine: "build-box".to_owned(),
        source: Source::Entry {
            worktree: "/work/app".to_owned(),
            path: path.to_owned(),
        },
    }
}

/// The files in the folder of the copies.
fn files(folder: &Path) -> Vec<PathBuf> {
    fn walk(folder: &Path, found: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, found);
            } else {
                found.push(path);
            }
        }
    }
    let mut found = Vec::new();
    walk(folder, &mut found);
    found
}

fn reserved(copies: &RemoteCopies) -> u64 {
    copies.state().reserved
}

const LIMITS: Limits = Limits {
    file: 16,
    total: 40,
    expiry: Duration::from_secs(60 * 60),
};

#[tokio::test]
async fn a_copy_keeps_its_name_and_its_mark_in_a_private_folder() {
    let place = setup(Limits::DEFAULT);
    let remote = Remote::new(b"%PDF-1.7 report");
    let file = place
        .copies
        .prepare(&entry("docs/Q1: plan.pdf"), &remote)
        .await
        .unwrap();
    assert_eq!(file.file_name().unwrap(), "Q1_ plan.pdf");
    assert_eq!(std::fs::read(&file).unwrap(), b"%PDF-1.7 report");
    assert!(file.starts_with(&place.folder));
    assert_eq!(
        *place.marks.marked.lock().unwrap(),
        [(file.clone(), "build-box".to_owned())]
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&file), 0o600);
        assert_eq!(mode(file.parent().unwrap()), 0o700);
        assert_eq!(mode(file.parent().unwrap().parent().unwrap()), 0o700);
    }
    assert_eq!(reserved(&place.copies), 0);
}

#[tokio::test]
async fn a_loose_file_gets_its_name_from_the_engine() {
    let place = setup(Limits::DEFAULT);
    let remote = Remote::new(b"# Notes");
    remote.file.lock().unwrap().name = Some("notes.md".to_owned());
    let wanted = Wanted {
        source: Source::Loose {
            token: "t1".to_owned(),
        },
        ..entry("unused")
    };
    let file = place.copies.prepare(&wanted, &remote).await.unwrap();
    assert_eq!(file.file_name().unwrap(), "notes.md");
    remote.file.lock().unwrap().name = None;
    let error = place.copies.prepare(&wanted, &remote).await.unwrap_err();
    assert_eq!(error.code, ErrorCode::FailedPrecondition);
}

#[tokio::test]
async fn a_program_never_gets_a_copy() {
    let place = setup(Limits::DEFAULT);
    // By its original name, before any read of its bytes.
    for name in ["report.pdf.exe", "Setup.MSI", "run.sh", "tool.AppImage"] {
        let remote = Remote::new(b"plain");
        let error = place
            .copies
            .prepare(&entry(name), &remote)
            .await
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::PermissionDenied, "{name}");
        assert_eq!(error.message, format!("{PROGRAMS}."));
        assert_eq!(remote.parts.load(Ordering::SeqCst), 0, "{name}");
    }
    // By its first bytes, with any name.
    for head in [
        &b"MZ\x90\x00"[..],
        b"\x7FELF\x02",
        b"#!/bin/sh\n",
        b"\xCF\xFA\xED\xFE\x07",
    ] {
        let remote = Remote::new(head);
        let error = place
            .copies
            .prepare(&entry("photo.jpg"), &remote)
            .await
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::PermissionDenied, "{head:?}");
    }
    // By the execute bit of Unix.
    let remote = Remote::new(b"# Notes");
    remote.file.lock().unwrap().executable = Some(true);
    let error = place
        .copies
        .prepare(&entry("notes.md"), &remote)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::PermissionDenied);
    assert_eq!(remote.parts.load(Ordering::SeqCst), 0);
    // An engine that does not tell the bit gives no copy.
    remote.file.lock().unwrap().executable = None;
    let error = place
        .copies
        .prepare(&entry("notes.md"), &remote)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::FailedPrecondition);
    assert!(files(&place.folder).is_empty());
    assert_eq!(reserved(&place.copies), 0);
}

#[tokio::test]
async fn a_name_whose_extension_would_change_gets_no_copy() {
    let place = setup(Limits::DEFAULT);
    let remote = Remote::new(b"plain");
    let error = place
        .copies
        .prepare(&entry("report.p df"), &remote)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(error.message, names::CHANGED_EXTENSION);
    assert_eq!(remote.parts.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn the_limits_hold_and_the_least_recent_copy_goes_first() {
    let place = setup(LIMITS);
    let large = Remote::new(&[b'a'; 17]);
    let error = place
        .copies
        .prepare(&entry("large.txt"), &large)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::TooLarge);
    assert_eq!(large.parts.load(Ordering::SeqCst), 0);

    let (a, b, c) = (
        Remote::new(&[b'a'; 16]),
        Remote::new(&[b'b'; 16]),
        Remote::new(&[b'c'; 16]),
    );
    let first = place.copies.prepare(&entry("a.txt"), &a).await.unwrap();
    place.clock.pass(Duration::from_secs(1));
    let second = place.copies.prepare(&entry("b.txt"), &b).await.unwrap();
    place.clock.pass(Duration::from_secs(1));
    // A launch uses a copy again, so `b.txt` is now the least recent.
    assert_eq!(
        place.copies.prepare(&entry("a.txt"), &a).await.unwrap(),
        first
    );
    let third = place.copies.prepare(&entry("c.txt"), &c).await.unwrap();
    assert!(first.exists() && third.exists());
    assert!(!second.exists());
    assert_eq!(files(&place.folder).len(), 2);
    assert_eq!(reserved(&place.copies), 0);
}

#[tokio::test]
async fn a_copy_expires_after_its_time() {
    let place = setup(LIMITS);
    let remote = Remote::new(b"one");
    let first = place
        .copies
        .prepare(&entry("a.txt"), &remote)
        .await
        .unwrap();
    place.clock.pass(LIMITS.expiry - Duration::from_secs(1));
    assert_eq!(
        place
            .copies
            .prepare(&entry("a.txt"), &remote)
            .await
            .unwrap(),
        first
    );
    assert_eq!(remote.parts.load(Ordering::SeqCst), 1);
    place.clock.pass(Duration::from_secs(1));
    let second = place
        .copies
        .prepare(&entry("a.txt"), &remote)
        .await
        .unwrap();
    assert_ne!(second, first);
    assert!(!first.exists());
    assert_eq!(remote.parts.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn each_launch_checks_the_copy_again() {
    let place = setup(Limits::DEFAULT);
    let remote = Remote::new(b"one");
    let wanted = entry("a.txt");
    let first = place.copies.prepare(&wanted, &remote).await.unwrap();
    // A launch of the same copy probes the remote file again.
    assert_eq!(place.copies.prepare(&wanted, &remote).await.unwrap(), first);
    assert_eq!(remote.probes.load(Ordering::SeqCst), 2);
    assert_eq!(remote.parts.load(Ordering::SeqCst), 1);

    // A remote file with another revision is another file.
    remote.change(b"two", "r2");
    let second = place.copies.prepare(&wanted, &remote).await.unwrap();
    assert_ne!(second, first);
    assert_eq!(std::fs::read(&second).unwrap(), b"two");

    // A copy that changed on this computer opens no more.
    std::fs::write(&second, b"MZ!").unwrap();
    let third = place.copies.prepare(&wanted, &remote).await.unwrap();
    assert_ne!(third, second);
    assert_eq!(std::fs::read(&third).unwrap(), b"two");

    // A refusal of the engine, as after a revocation, opens no copy.
    let refusing = RefusingRemote;
    let error = place.copies.prepare(&wanted, &refusing).await.unwrap_err();
    assert_eq!(error.code, ErrorCode::PermissionDenied);

    // After the removal of the engine, no old copy opens.
    place.copies.forget("peer:one");
    assert!(!third.exists());
    let fourth = place.copies.prepare(&wanted, &remote).await.unwrap();
    assert_ne!(fourth, third);
    assert_eq!(remote.parts.load(Ordering::SeqCst), 4);
}

/// An engine that refuses each read.
struct RefusingRemote;

impl RangeReader for RefusingRemote {
    fn read(
        &self,
        _offset: u64,
        _length: u32,
        _revision: Option<String>,
    ) -> impl Future<Output = Result<FileRange, EngineError>> + Send {
        std::future::ready(Err(refused(ErrorCode::PermissionDenied, "revoked")))
    }
}

#[tokio::test]
async fn a_file_that_changes_during_the_read_is_read_once_more() {
    let place = setup(LIMITS);
    let mut remote = Remote::new(b"one");
    // The first part finds the next state of the file, with another size.
    remote.on_part = Box::new(|file| {
        if file.revision == "r1" {
            file.bytes = b"twelve bytes".to_vec();
            file.revision = "r2".to_owned();
        }
    });
    let file = place
        .copies
        .prepare(&entry("a.txt"), &remote)
        .await
        .unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), b"twelve bytes");
    assert_eq!(reserved(&place.copies), 0);
    assert_eq!(files(&place.folder), [file]);

    let mut always = Remote::new(b"one");
    always.on_part = Box::new(|file| file.revision.push('+'));
    let error = place
        .copies
        .prepare(&entry("b.txt"), &always)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::Conflict);
    assert_eq!(always.probes.load(Ordering::SeqCst), 2);
    assert_eq!(reserved(&place.copies), 0);
    assert_eq!(files(&place.folder).len(), 1);
}

#[tokio::test]
async fn a_failed_mark_blocks_the_launch() {
    let place = setup(Limits::DEFAULT);
    place.marks.fails.store(true, Ordering::SeqCst);
    let remote = Remote::new(b"plain");
    let error = place
        .copies
        .prepare(&entry("a.docm"), &remote)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::FailedPrecondition);
    assert!(error.message.contains("mark"), "{}", error.message);
    assert!(files(&place.folder).is_empty());
    assert!(place.copies.state().copies.is_empty());
    assert_eq!(reserved(&place.copies), 0);
}

#[tokio::test]
async fn a_cancelled_download_frees_its_place_and_its_folder() {
    let place = setup(Limits::DEFAULT);
    let mut remote = Remote::new(b"plain");
    remote.hangs = true;
    let wanted = entry("a.txt");
    let cancelled = tokio::time::timeout(
        Duration::from_millis(50),
        place.copies.prepare(&wanted, &remote),
    )
    .await;
    assert!(cancelled.is_err());
    assert_eq!(reserved(&place.copies), 0);
    assert!(files(&place.folder).is_empty());
}

#[tokio::test]
async fn a_removal_during_the_download_keeps_no_copy() {
    let place = Arc::new(setup(Limits::DEFAULT));
    let mut remote = Remote::new(b"plain");
    let removing = Arc::clone(&place);
    remote.on_part = Box::new(move |_| removing.copies.forget("peer:one"));
    let error = place
        .copies
        .prepare(&entry("a.txt"), &remote)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::FailedPrecondition);
    assert!(files(&place.folder).is_empty());
    assert_eq!(reserved(&place.copies), 0);
}
