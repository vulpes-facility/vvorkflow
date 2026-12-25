use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

/// A remote file in memory, in place of an engine.
struct Remote {
    file: Mutex<RemoteFile>,
    /// The reads with no revision: the probe of each attempt.
    probes: AtomicUsize,
    /// The reads of the parts of a download, with the revision of the probe.
    parts: AtomicUsize,
    /// What a read of a part of a download does first.
    on_part: Box<dyn Fn(&mut RemoteFile) + Send + Sync>,
    /// A read of a part of a download never ends.
    hangs: bool,
}

#[derive(Clone)]
struct RemoteFile {
    name: String,
    bytes: Vec<u8>,
    revision: String,
    executable: Option<bool>,
    generation: String,
}

impl Remote {
    fn new(name: &str, bytes: &[u8]) -> Self {
        Remote {
            file: Mutex::new(RemoteFile {
                name: name.to_owned(),
                bytes: bytes.to_vec(),
                revision: "r1".to_owned(),
                executable: Some(false),
                generation: "g1".to_owned(),
            }),
            probes: AtomicUsize::new(0),
            parts: AtomicUsize::new(0),
            on_part: Box::new(|_| {}),
            hangs: false,
        }
    }

    fn file(&self) -> MutexGuard<'_, RemoteFile> {
        self.file.lock().unwrap()
    }
}

impl RangeReader for Remote {
    fn read(
        &self,
        offset: u64,
        length: u32,
        revision: Option<String>,
    ) -> impl Future<Output = Result<CopyRange, EngineError>> + Send {
        let download = revision.is_some();
        let hangs = self.hangs && download;
        let answer = {
            let mut file = self.file();
            if download {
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
                Ok(CopyRange {
                    data: base64::engine::general_purpose::STANDARD.encode(&file.bytes[start..end]),
                    size: file.bytes.len() as u64,
                    revision: file.revision.clone(),
                    name: file.name.clone(),
                    executable: file.executable,
                    generation: file.generation.clone(),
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

/// An engine that refuses each read, as after a revocation.
struct Refusing;

impl RangeReader for Refusing {
    fn read(
        &self,
        _offset: u64,
        _length: u32,
        _revision: Option<String>,
    ) -> impl Future<Output = Result<CopyRange, EngineError>> + Send {
        std::future::ready(Err(refused(ErrorCode::PermissionDenied, "revoked")))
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

type Hook = Box<dyn Fn() + Send + Sync>;

#[derive(Default)]
struct Marks {
    fails: AtomicBool,
    marked: Mutex<Vec<PathBuf>>,
    /// What happens after each mark.
    after: Mutex<Option<Hook>>,
}

impl Provenance for Marks {
    fn mark(&self, file: &Path) -> Result<(), String> {
        if self.fails.load(Ordering::SeqCst) {
            return Err("no mark".to_owned());
        }
        self.marked.lock().unwrap().push(file.to_owned());
        if let Some(after) = &*self.after.lock().unwrap() {
            after();
        }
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
        source: CopySource::Entry {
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
    let setup = setup(Limits::DEFAULT);
    let remote = Remote::new("Q1: plan.pdf", b"%PDF-1.7 report");
    let copied = setup
        .copies
        .copy_with(&entry("docs/Q1: plan.pdf"), &remote)
        .await
        .unwrap();
    let file = copied.path;
    assert_eq!(copied.mime, "application/pdf");
    assert_eq!(file.file_name().unwrap(), "Q1_ plan.pdf");
    assert_eq!(std::fs::read(&file).unwrap(), b"%PDF-1.7 report");
    assert!(file.starts_with(&setup.folder));
    assert_eq!(
        setup.marks.marked.lock().unwrap().as_slice(),
        std::slice::from_ref(&file)
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&file), 0o600);
        assert_eq!(mode(file.parent().unwrap()), 0o700);
        assert_eq!(mode(file.parent().unwrap().parent().unwrap()), 0o700);
    }
    assert_eq!(reserved(&setup.copies), 0);
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn a_handler_lookup_gets_only_a_private_empty_file_for_the_call() {
    use std::os::unix::fs::PermissionsExt;
    let setup = setup(Limits::DEFAULT);
    let remote = Remote::new("Q1: plan.pdf", &[42; 1024]);
    let probe = setup.copies.probe_with(&remote).await.unwrap();
    let folder = probe
        .with_empty_file(|path| {
            let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(path.file_name().unwrap(), "Q1_ plan.pdf");
            assert_eq!(std::fs::metadata(path).unwrap().len(), 0);
            let folder = path.parent().unwrap();
            assert_eq!(mode(folder), 0o700);
            assert_eq!(mode(path), 0o600);
            Ok(folder.to_owned())
        })
        .unwrap();
    assert!(!folder.exists());
    assert_eq!(remote.probes.load(Ordering::SeqCst), 1);
    assert_eq!(remote.parts.load(Ordering::SeqCst), 0);
    assert!(files(&setup.folder).is_empty());
    let program = Remote::new("notes.txt", b"#!");
    let probe = setup.copies.probe_with(&program).await.unwrap();
    assert!(
        probe
            .with_empty_file::<()>(|_| panic!("program listed"))
            .is_err()
    );
}

#[tokio::test]
async fn a_probe_tells_the_reason_before_a_download() {
    let setup = setup(LIMITS);
    let probe = |name: &str, bytes: &[u8]| {
        let remote = Remote::new(name, bytes);
        let copies = &setup.copies;
        async move { copies.probe_with(&remote).await.unwrap() }
    };
    let plain = probe("notes.md", b"# Notes").await;
    assert_eq!((plain.class, plain.refusal), (Class::Other, None));
    let program = probe("photo.jpg", b"MZ\x90\x00").await;
    assert_eq!(program.class, Class::Executable);
    assert_eq!(program.refusal.unwrap().message, format!("{PROGRAMS}."));
    let add_in = probe("report.XlL", b"").await;
    assert_eq!(add_in.class, Class::Executable);
    assert_eq!(add_in.refusal.unwrap().message, format!("{PROGRAMS}."));
    let renamed = probe("report.p df", b"plain").await.refusal.unwrap();
    assert_eq!(renamed.code, ErrorCode::InvalidArgument);
    let large = probe("large.txt", &[b'a'; 17]).await.refusal.unwrap();
    assert_eq!(large.code, ErrorCode::TooLarge);
    let macros = probe("budget.xlsm", b"PK\x03\x04").await;
    assert_eq!((macros.class, macros.refusal), (Class::MacroOffice, None));
    let database = probe("work.AccDb", b"").await;
    assert_eq!(
        (database.class, database.refusal),
        (Class::MacroOffice, None)
    );
    // A Windows engine tells no execute bit, which refuses nothing by itself.
    let windows = Remote::new("notes.md", b"# Notes");
    windows.file().executable = None;
    let found = setup.copies.probe_with(&windows).await.unwrap();
    assert_eq!((found.class, found.refusal), (Class::Other, None));
    assert_eq!(classify("notes.md", b"# Notes", None, false), Class::Other);
    assert!(files(&setup.folder).is_empty());
}

#[tokio::test]
async fn a_loose_file_is_its_name_and_its_revision() {
    let setup = setup(Limits::DEFAULT);
    let remote = Remote::new("notes.md", b"# Notes");
    let loose = |token: &str| Wanted {
        source: CopySource::Loose {
            token: token.to_owned(),
        },
        ..entry("unused")
    };
    let first = setup.copies.copy_with(&loose("t1"), &remote).await.unwrap();
    assert_eq!(first.path.file_name().unwrap(), "notes.md");
    // A new token of the same file on the same connection is the same copy.
    assert_eq!(
        setup.copies.copy_with(&loose("t2"), &remote).await.unwrap(),
        first
    );
    assert_eq!(remote.parts.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_program_never_gets_a_copy() {
    let setup = setup(Limits::DEFAULT);
    // By its original name.
    for name in [
        "report.pdf.exe",
        "Setup.MSI",
        "run.sh",
        "tool.AppImage",
        "installer.dmg",
        "address.webloc",
        "profile.mobileconfig",
        "disk.vhdx",
        "help.chm",
        "query.searchconnector-ms",
    ] {
        let remote = Remote::new(name, b"plain");
        let error = setup
            .copies
            .copy_with(&entry(name), &remote)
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
        b"\x4C\x00\x00\x00\x01\x14\x02\x00\x00\x00\x00\x00",
    ] {
        let remote = Remote::new("photo.jpg", head);
        let error = setup
            .copies
            .copy_with(&entry("photo.jpg"), &remote)
            .await
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::PermissionDenied, "{head:?}");
        assert_eq!(remote.parts.load(Ordering::SeqCst), 0, "{head:?}");
    }
    // By the execute bit of Unix.
    let remote = Remote::new("notes.md", b"# Notes");
    remote.file().executable = Some(true);
    let error = setup
        .copies
        .copy_with(&entry("notes.md"), &remote)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::PermissionDenied);
    // A program after the probe, as the first bytes of a download tell.
    let mut late = Remote::new("notes.md", b"# Notes");
    late.on_part = Box::new(|file| file.bytes = b"MZ\x90\x00".to_vec());
    let error = setup
        .copies
        .copy_with(&entry("notes.md"), &late)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::PermissionDenied);
    // Windows has no execute bit: the name and the bytes decide.
    remote.file().executable = None;
    setup
        .copies
        .copy_with(&entry("notes.md"), &remote)
        .await
        .unwrap();
    assert_eq!(files(&setup.folder).len(), 1);
    assert_eq!(reserved(&setup.copies), 0);
}

#[tokio::test]
async fn a_name_whose_extension_would_change_gets_no_copy() {
    let setup = setup(Limits::DEFAULT);
    let remote = Remote::new("report.p df", b"plain");
    let error = setup
        .copies
        .copy_with(&entry("report.p df"), &remote)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(error.message, names::CHANGED_EXTENSION);
    assert_eq!(remote.parts.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn the_limits_hold_and_the_least_recent_copy_goes_first() {
    let setup = setup(LIMITS);
    let large = Remote::new("large.txt", &[b'a'; 17]);
    let error = setup
        .copies
        .copy_with(&entry("large.txt"), &large)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::TooLarge);
    assert_eq!(large.parts.load(Ordering::SeqCst), 0);

    let (a, b, c) = (
        Remote::new("a.txt", &[b'a'; 16]),
        Remote::new("b.txt", &[b'b'; 16]),
        Remote::new("c.txt", &[b'c'; 16]),
    );
    let first = setup
        .copies
        .copy_with(&entry("a.txt"), &a)
        .await
        .unwrap()
        .path;
    setup.clock.pass(Duration::from_secs(1));
    let second = setup
        .copies
        .copy_with(&entry("b.txt"), &b)
        .await
        .unwrap()
        .path;
    setup.clock.pass(Duration::from_secs(1));
    // A launch uses a copy again, so `b.txt` is now the least recent.
    assert_eq!(
        setup
            .copies
            .copy_with(&entry("a.txt"), &a)
            .await
            .unwrap()
            .path,
        first
    );
    let third = setup
        .copies
        .copy_with(&entry("c.txt"), &c)
        .await
        .unwrap()
        .path;
    assert!(first.exists() && third.exists());
    assert!(!second.exists());
    assert_eq!(files(&setup.folder).len(), 2);
    assert_eq!(reserved(&setup.copies), 0);
}

#[tokio::test]
async fn a_copy_expires_after_its_time() {
    let setup = setup(LIMITS);
    let remote = Remote::new("a.txt", b"one");
    let first = setup
        .copies
        .copy_with(&entry("a.txt"), &remote)
        .await
        .unwrap()
        .path;
    setup.clock.pass(LIMITS.expiry - Duration::from_secs(1));
    assert_eq!(
        setup
            .copies
            .copy_with(&entry("a.txt"), &remote)
            .await
            .unwrap()
            .path,
        first
    );
    assert_eq!(remote.parts.load(Ordering::SeqCst), 1);
    setup.clock.pass(Duration::from_secs(1));
    let second = setup
        .copies
        .copy_with(&entry("a.txt"), &remote)
        .await
        .unwrap()
        .path;
    assert_ne!(second, first);
    assert!(!first.exists());
    assert_eq!(remote.parts.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn each_launch_checks_the_copy_again() {
    let setup = setup(Limits::DEFAULT);
    let remote = Remote::new("a.txt", b"one");
    let wanted = entry("a.txt");
    let copy = || setup.copies.copy_with(&wanted, &remote);
    let first = copy().await.unwrap().path;
    // A launch of the same copy probes the remote file again: each launch
    // probes before the lookup and after the mark.
    assert_eq!(copy().await.unwrap().path, first);
    assert_eq!(remote.probes.load(Ordering::SeqCst), 4);
    assert_eq!(remote.parts.load(Ordering::SeqCst), 1);

    // A remote file with another revision is another file.
    {
        let mut file = remote.file();
        file.bytes = b"two".to_vec();
        file.revision = "r2".to_owned();
    }
    let second = copy().await.unwrap().path;
    assert_ne!(second, first);
    assert_eq!(std::fs::read(&second).unwrap(), b"two");

    // A new connection, as after a change of what the engine shares, uses
    // no copy of the old one.
    remote.file().generation = "g2".to_owned();
    let third = copy().await.unwrap().path;
    assert_ne!(third, second);

    // A copy that changed on this computer opens no more.
    std::fs::write(&third, b"MZ!").unwrap();
    let fourth = copy().await.unwrap().path;
    assert_ne!(fourth, third);
    assert_eq!(std::fs::read(&fourth).unwrap(), b"two");

    // A refusal of the engine, as after a revocation, opens no copy.
    let error = setup
        .copies
        .copy_with(&wanted, &Refusing)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::PermissionDenied);

    // After the removal of the engine, no old copy opens.
    setup.copies.forget("peer:one");
    assert!(!fourth.exists());
    let fifth = copy().await.unwrap().path;
    assert_ne!(fifth, fourth);
    assert_eq!(remote.parts.load(Ordering::SeqCst), 5);
}

#[tokio::test]
async fn a_file_that_changes_during_the_read_is_read_once_more() {
    let setup = setup(LIMITS);
    let mut remote = Remote::new("a.txt", b"one");
    // The first part finds the next state of the file, with another size.
    remote.on_part = Box::new(|file| {
        if file.revision == "r1" {
            file.bytes = b"twelve bytes".to_vec();
            file.revision = "r2".to_owned();
        }
    });
    let file = setup
        .copies
        .copy_with(&entry("a.txt"), &remote)
        .await
        .unwrap()
        .path;
    assert_eq!(std::fs::read(&file).unwrap(), b"twelve bytes");
    assert_eq!(reserved(&setup.copies), 0);
    assert_eq!(files(&setup.folder), [file]);

    let mut always = Remote::new("b.txt", b"one");
    always.on_part = Box::new(|file| file.revision.push('+'));
    let error = setup
        .copies
        .copy_with(&entry("b.txt"), &always)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::Conflict);
    assert_eq!(always.probes.load(Ordering::SeqCst), 2);
    assert_eq!(reserved(&setup.copies), 0);
    assert_eq!(files(&setup.folder).len(), 1);
}

#[tokio::test]
async fn a_failed_mark_blocks_the_launch() {
    let setup = setup(Limits::DEFAULT);
    setup.marks.fails.store(true, Ordering::SeqCst);
    let remote = Remote::new("a.docm", b"plain");
    let error = setup
        .copies
        .copy_with(&entry("a.docm"), &remote)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::FailedPrecondition);
    assert!(error.message.contains("mark"), "{}", error.message);
    assert!(files(&setup.folder).is_empty());
    assert!(setup.copies.state().copies.is_empty());
    assert_eq!(reserved(&setup.copies), 0);
}

#[tokio::test]
async fn a_cancelled_download_frees_its_place_and_its_folder() {
    let setup = setup(Limits::DEFAULT);
    let mut remote = Remote::new("a.txt", b"plain");
    remote.hangs = true;
    let wanted = entry("a.txt");
    let cancelled = tokio::time::timeout(
        Duration::from_millis(50),
        setup.copies.copy_with(&wanted, &remote),
    )
    .await;
    assert!(cancelled.is_err());
    assert_eq!(reserved(&setup.copies), 0);
    assert!(files(&setup.folder).is_empty());
}

#[tokio::test]
async fn a_removal_during_the_download_keeps_no_copy() {
    let setup = Arc::new(setup(Limits::DEFAULT));
    let mut remote = Remote::new("a.txt", b"plain");
    let removing = Arc::clone(&setup);
    remote.on_part = Box::new(move |_| removing.copies.forget("peer:one"));
    let error = setup
        .copies
        .copy_with(&entry("a.txt"), &remote)
        .await
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::FailedPrecondition);
    assert!(files(&setup.folder).is_empty());
    assert_eq!(reserved(&setup.copies), 0);
}

#[tokio::test]
async fn a_file_that_changes_after_the_mark_is_read_again() {
    let setup = setup(Limits::DEFAULT);
    let remote = Arc::new(Remote::new("a.txt", b"one"));
    let changing = Arc::clone(&remote);
    *setup.marks.after.lock().unwrap() = Some(Box::new(move || {
        let mut file = changing.file();
        if file.revision == "r1" {
            file.bytes = b"two".to_vec();
            file.revision = "r2".to_owned();
        }
    }));
    let file = setup
        .copies
        .copy_with(&entry("a.txt"), &*remote)
        .await
        .unwrap()
        .path;
    assert_eq!(std::fs::read(&file).unwrap(), b"two");
    assert_eq!(remote.parts.load(Ordering::SeqCst), 2);
    // Each attempt probes before its download and again at its launch.
    assert_eq!(remote.probes.load(Ordering::SeqCst), 4);
    assert_eq!(reserved(&setup.copies), 0);
}
