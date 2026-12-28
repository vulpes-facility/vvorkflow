//! The files of a worktree (`docs/architecture.md`, "Files"): `file.read`,
//! `file.write`, and `git.show`, on real folders and git repositories.

use std::path::{Path, PathBuf};
use std::process::Command;

use sha2::{Digest, Sha256};
use vvorkflow_engine::{Engine, TEXT_LIMIT};
use vvorkflow_protocol::{
    EngineError, ErrorCode, FileRange, OpenFolder, ReadFile, ReadRange, ShowFile, WriteFile,
};

/// Runs git in `directory` without the global or system settings of the
/// machine, such as commit signing.
fn git(directory: &Path, arguments: &[&str]) {
    let status = Command::new("git")
        .current_dir(directory)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args([
            "-c",
            "user.name=vvorkflow",
            "-c",
            "user.email=vvorkflow@example.com",
            "-c",
            "init.defaultBranch=main",
        ])
        .args(arguments)
        .status()
        .expect("git runs");
    assert!(status.success(), "git {arguments:?}");
}

fn path_text(path: &Path) -> String {
    path.canonicalize().unwrap().to_string_lossy().into_owned()
}

/// The folder of a place.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    /// A folder that is not in a repository.
    Plain,
    /// A repository with one commit of `README.md`.
    Repository,
    /// A repository with no commit.
    Empty,
}
use Kind::{Empty, Plain, Repository};

/// An open folder, and its engine.
struct Place {
    _base: tempfile::TempDir,
    worktree: PathBuf,
    engine: Engine,
}

impl Place {
    fn new(kind: Kind) -> Place {
        let base = tempfile::tempdir().unwrap();
        let worktree = base.path().join("app");
        std::fs::create_dir(&worktree).unwrap();
        if kind != Plain {
            git(&worktree, &["init", "-q"]);
        }
        if kind == Repository {
            std::fs::write(worktree.join("README.md"), "one\r\n").unwrap();
            git(&worktree, &["add", "."]);
            git(&worktree, &["commit", "-q", "-m", "first"]);
        }
        let worktree = worktree.canonicalize().unwrap();
        let engine = Engine::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
        engine
            .open_folder(OpenFolder {
                path: path_text(&worktree),
                ..Default::default()
            })
            .unwrap();
        Place {
            _base: base,
            worktree,
            engine,
        }
    }

    fn read(&self, path: &str) -> Result<(String, String), EngineError> {
        self.engine
            .read_file(ReadFile {
                worktree: path_text(&self.worktree),
                path: path.to_owned(),
            })
            .map(|file| (file.text, file.version))
    }

    fn write(&self, path: &str, text: &str, expected: Option<&str>) -> Result<String, EngineError> {
        self.engine
            .write_file(WriteFile {
                worktree: path_text(&self.worktree),
                path: path.to_owned(),
                text: text.to_owned(),
                expected: expected.map(str::to_owned),
            })
            .map(|file| file.version)
    }

    fn show(&self, path: &str) -> Result<(String, String), EngineError> {
        self.engine
            .show_file(ShowFile {
                worktree: path_text(&self.worktree),
                path: path.to_owned(),
            })
            .map(|file| (file.text, file.version))
    }

    fn range(
        &self,
        path: &str,
        offset: u64,
        length: u32,
        revision: Option<&str>,
    ) -> Result<FileRange, EngineError> {
        self.engine.read_range(ReadRange {
            worktree: path_text(&self.worktree),
            path: path.to_owned(),
            offset,
            length,
            revision: revision.map(str::to_owned),
        })
    }

    fn put(&self, path: &str, bytes: &[u8]) {
        let file = self.worktree.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, bytes).unwrap();
    }

    fn on_disk(&self, path: &str) -> Vec<u8> {
        std::fs::read(self.worktree.join(path)).unwrap()
    }
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn code<T: std::fmt::Debug>(result: Result<T, EngineError>) -> ErrorCode {
    result.unwrap_err().code
}

/// The text is the bytes of the file, with the line endings and the byte
/// order mark, and the version is the SHA-256 of the bytes.
#[test]
fn a_read_answers_the_bytes_as_text_and_their_hash() {
    let place = Place::new(Plain);
    let bytes = "\u{feff}a\r\nb\n".as_bytes();
    place.put("src/a.txt", bytes);

    let (text, version) = place.read("src/a.txt").unwrap();
    assert_eq!(text.as_bytes(), bytes);
    assert_eq!(version, sha256(bytes));

    // The same bytes, written again, keep their version.
    place.put("src/a.txt", bytes);
    assert_eq!(place.read("src/a.txt").unwrap().1, version);
}

#[test]
fn a_read_refuses_what_is_not_a_text_file_of_at_most_4_mib() {
    let place = Place::new(Plain);
    place.put("latin1.txt", b"caf\xe9\n");
    // Not nul.txt: NUL is a name of a device on Windows, which the engine
    // refuses as a name.
    place.put("zero-byte.txt", b"a\0b");
    place.put("large.txt", &vec![b'a'; TEXT_LIMIT + 1]);
    place.put("limit.txt", &vec![b'a'; TEXT_LIMIT]);
    std::fs::create_dir(place.worktree.join("folder")).unwrap();

    assert_eq!(code(place.read("latin1.txt")), ErrorCode::NotText);
    assert_eq!(code(place.read("zero-byte.txt")), ErrorCode::NotText);
    assert_eq!(code(place.read("large.txt")), ErrorCode::TooLarge);
    assert_eq!(place.read("limit.txt").unwrap().0.len(), TEXT_LIMIT);
    assert_eq!(code(place.read("missing.txt")), ErrorCode::NotFound);
    assert_eq!(code(place.read("folder")), ErrorCode::InvalidArgument);
    assert_eq!(code(place.read("")), ErrorCode::InvalidArgument);
    assert_eq!(
        code(place.read("../app/latin1.txt")),
        ErrorCode::InvalidArgument
    );
    assert_eq!(code(place.read("./nul.txt")), ErrorCode::InvalidArgument);
}

/// A pipe is refused at once: the open does not wait for a writer.
#[cfg(unix)]
#[test]
fn a_read_refuses_a_pipe_without_waiting() {
    let place = Place::new(Plain);
    let pipe = place.worktree.join("pipe");
    assert!(
        Command::new("mkfifo")
            .arg(&pipe)
            .status()
            .unwrap()
            .success()
    );
    assert_eq!(code(place.read("pipe")), ErrorCode::InvalidArgument);
    assert_eq!(
        code(place.write("pipe", "x", Some(&sha256(b"")))),
        ErrorCode::InvalidArgument
    );
}

/// The `.git` entry and each path in it are refused, also through another
/// letter case and through links.
#[test]
fn the_git_data_of_the_worktree_is_refused() {
    let place = Place::new(Repository);
    assert_eq!(code(place.read(".git/config")), ErrorCode::PermissionDenied);
    assert_eq!(code(place.read(".git/HEAD")), ErrorCode::PermissionDenied);
    assert_eq!(code(place.show(".git/config")), ErrorCode::PermissionDenied);
    let hook = ".git/hooks/pre-commit";
    assert_eq!(
        code(place.write(hook, "#!/bin/sh\n", None)),
        ErrorCode::PermissionDenied
    );
    assert!(!place.worktree.join(hook).exists());

    // On a file system that ignores the letter case, `.GIT` is `.git`.
    if place.worktree.join(".GIT").exists() {
        assert_eq!(code(place.read(".GIT/config")), ErrorCode::PermissionDenied);
        assert_eq!(
            code(place.write(".Git/hooks/post-merge", "x", None)),
            ErrorCode::PermissionDenied
        );
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        symlink(".git", place.worktree.join("data")).unwrap();
        symlink(".git/config", place.worktree.join("settings")).unwrap();
        std::fs::create_dir(place.worktree.join("src")).unwrap();
        symlink("../.git/hooks", place.worktree.join("src/hooks")).unwrap();
        assert_eq!(code(place.read("data/config")), ErrorCode::PermissionDenied);
        assert_eq!(code(place.read("settings")), ErrorCode::PermissionDenied);
        assert_eq!(
            code(place.write("src/hooks/pre-push", "x", None)),
            ErrorCode::PermissionDenied
        );
        assert!(!place.worktree.join(".git/hooks/pre-push").exists());
    }
}

/// A link that stays in the worktree works; a link out of it is refused.
#[cfg(unix)]
#[test]
fn a_link_in_the_worktree_works_and_a_link_out_of_it_is_refused() {
    use std::os::unix::fs::symlink;
    let place = Place::new(Plain);
    place.put("docs/real.md", b"real\n");
    symlink("docs/real.md", place.worktree.join("near.md")).unwrap();
    let outside = place.worktree.parent().unwrap().join("secret.txt");
    std::fs::write(&outside, "secret\n").unwrap();
    symlink(&outside, place.worktree.join("far.txt")).unwrap();

    assert_eq!(place.read("near.md").unwrap().0, "real\n");
    assert_eq!(code(place.read("far.txt")), ErrorCode::PermissionDenied);
    assert_eq!(
        code(place.write("far.txt", "changed\n", Some(&sha256(b"secret\n")))),
        ErrorCode::PermissionDenied
    );
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "secret\n");
}

/// A write with the version of the read replaces the bytes in the file that
/// is there: the file keeps its mode and its identity, and a shorter text
/// sets a shorter length.
#[test]
fn a_write_with_the_read_version_writes_into_the_file() {
    let place = Place::new(Plain);
    place.put("a.txt", b"a long first text\n");
    let (_, read) = place.read("a.txt").unwrap();
    #[cfg(unix)]
    let before = {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let file = place.worktree.join("a.txt");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640)).unwrap();
        std::fs::metadata(&file).unwrap().ino()
    };

    let version = place.write("a.txt", "short\n", Some(&read)).unwrap();
    assert_eq!(version, sha256(b"short\n"));
    assert_eq!(place.on_disk("a.txt"), b"short\n");
    assert_eq!(place.read("a.txt").unwrap().1, version);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let data = std::fs::metadata(place.worktree.join("a.txt")).unwrap();
        assert_eq!(data.ino(), before);
        assert_eq!(data.permissions().mode() & 0o777, 0o640);
    }
}

/// A save that the client sends again after it lost the answer finds its
/// text on the disk: it passes with the same version. Another text is still
/// a conflict, and a new file is never made over a file that is there.
#[test]
fn a_save_sent_again_after_a_lost_answer_passes() {
    let place = Place::new(Plain);
    place.put("a.txt", b"one\n");
    let (_, read) = place.read("a.txt").unwrap();
    let first = place.write("a.txt", "two\n", Some(&read)).unwrap();
    let again = place.write("a.txt", "two\n", Some(&read)).unwrap();
    assert_eq!(again, first);
    assert_eq!(place.on_disk("a.txt"), b"two\n");
    assert_eq!(
        code(place.write("a.txt", "three\n", Some(&read))),
        ErrorCode::Conflict
    );

    place.write("new.txt", "new\n", None).unwrap();
    assert_eq!(
        code(place.write("new.txt", "new\n", None)),
        ErrorCode::Conflict
    );
}

/// A write with another version, or for a file that is gone, is refused and
/// changes nothing.
#[test]
fn a_write_over_a_changed_or_gone_file_is_a_conflict() {
    let place = Place::new(Plain);
    place.put("a.txt", b"one\n");
    let (_, read) = place.read("a.txt").unwrap();
    place.put("a.txt", b"two\n");

    assert_eq!(
        code(place.write("a.txt", "mine\n", Some(&read))),
        ErrorCode::Conflict
    );
    assert_eq!(place.on_disk("a.txt"), b"two\n");

    std::fs::remove_file(place.worktree.join("a.txt")).unwrap();
    assert_eq!(
        code(place.write("a.txt", "mine\n", Some(&read))),
        ErrorCode::Conflict
    );
    assert!(!place.worktree.join("a.txt").exists());

    // A file of more than 4 MiB never has the version of a read.
    place.put("large.txt", &vec![b'a'; TEXT_LIMIT + 1]);
    assert_eq!(
        code(place.write("large.txt", "x", Some(&read))),
        ErrorCode::Conflict
    );
}

/// With no version, a write makes a new file, and refuses a name that is
/// there, also as a link with no target.
#[test]
fn a_write_with_no_version_makes_a_new_file_only() {
    let place = Place::new(Plain);
    std::fs::create_dir(place.worktree.join("src")).unwrap();
    let version = place.write("src/new.rs", "fn main() {}\n", None).unwrap();
    assert_eq!(version, sha256(b"fn main() {}\n"));
    assert_eq!(place.on_disk("src/new.rs"), b"fn main() {}\n");

    assert_eq!(
        code(place.write("src/new.rs", "again\n", None)),
        ErrorCode::Conflict
    );
    assert_eq!(place.on_disk("src/new.rs"), b"fn main() {}\n");
    assert_eq!(
        code(place.write("missing/new.rs", "x", None)),
        ErrorCode::NotFound
    );

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("target.txt", place.worktree.join("dangling")).unwrap();
        assert_eq!(
            code(place.write("dangling", "x", None)),
            ErrorCode::Conflict
        );
        assert!(!place.worktree.join("target.txt").exists());
    }
}

#[test]
fn a_write_refuses_a_text_of_more_than_4_mib() {
    let place = Place::new(Plain);
    place.put("a.txt", b"one\n");
    let (_, read) = place.read("a.txt").unwrap();
    let large = "a".repeat(TEXT_LIMIT + 1);
    assert_eq!(
        code(place.write("a.txt", &large, Some(&read))),
        ErrorCode::TooLarge
    );
    assert_eq!(place.on_disk("a.txt"), b"one\n");
}

/// A file with a second name can be read, but not written, because its
/// other name can be outside the worktree.
#[test]
fn a_write_refuses_a_file_with_more_than_one_name() {
    let place = Place::new(Plain);
    place.put("a.txt", b"one\n");
    std::fs::hard_link(place.worktree.join("a.txt"), place.worktree.join("b.txt")).unwrap();
    let (_, read) = place.read("b.txt").unwrap();
    assert_eq!(
        code(place.write("b.txt", "two\n", Some(&read))),
        ErrorCode::PermissionDenied
    );
    assert_eq!(place.on_disk("a.txt"), b"one\n");
}

/// On Windows, a name with a colon and the name of a device are refused.
#[cfg(windows)]
#[test]
fn windows_refuses_a_stream_and_a_device_name() {
    let place = Place::new(Plain);
    place.put("a.txt", b"one\n");
    assert_eq!(code(place.read("a.txt:stream")), ErrorCode::InvalidArgument);
    assert_eq!(
        code(place.write("con.txt", "x", None)),
        ErrorCode::InvalidArgument
    );
    for path in [
        "src/NUL",
        "src/com0.txt",
        "Lpt0/file.rs",
        r"src\CONIN$",
        "conout$ .tar.gz",
    ] {
        assert_eq!(code(place.read(path)), ErrorCode::InvalidArgument, "{path}");
    }
}

/// `git.show` answers the file of the commit `HEAD`, with no filter, also
/// after a change in the worktree.
#[test]
fn git_show_answers_the_file_of_the_head_commit() {
    let place = Place::new(Repository);
    place.put("README.md", b"changed\n");
    let (text, version) = place.show("README.md").unwrap();
    assert_eq!(text, "one\r\n");
    assert_eq!(version, sha256(b"one\r\n"));
}

/// A file that is not in `HEAD`, a folder, and a repository with no commit
/// answer `notFound`, so that the diff shows each line as new.
#[test]
fn git_show_answers_not_found_for_a_file_that_is_not_in_head() {
    let place = Place::new(Repository);
    place.put("new.txt", b"new\n");
    place.put("src/lib.rs", b"x\n");
    git(&place.worktree, &["add", "src"]);
    git(&place.worktree, &["commit", "-q", "-m", "second"]);
    assert_eq!(code(place.show("new.txt")), ErrorCode::NotFound);
    assert_eq!(code(place.show("src")), ErrorCode::NotFound);

    let empty = Place::new(Empty);
    empty.put("a.txt", b"a\n");
    assert_eq!(code(empty.show("a.txt")), ErrorCode::NotFound);

    // A plain folder has no commit.
    let plain = Place::new(Plain);
    plain.put("a.txt", b"a\n");
    assert_eq!(code(plain.show("a.txt")), ErrorCode::NotFound);
}

#[test]
fn git_show_has_the_limits_of_a_read() {
    let place = Place::new(Repository);
    place.put("binary.bin", b"\x89PNG\r\n\x1a\n\0");
    place.put("large.txt", &vec![b'a'; TEXT_LIMIT + 1]);
    git(&place.worktree, &["add", "."]);
    git(&place.worktree, &["commit", "-q", "-m", "second"]);
    assert_eq!(code(place.show("binary.bin")), ErrorCode::NotText);
    assert_eq!(code(place.show("large.txt")), ErrorCode::TooLarge);
}

fn decoded(range: &FileRange) -> Vec<u8> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD
        .decode(&range.data)
        .unwrap()
}

/// A part of a file of each size: the part is cut at the end, and an offset
/// at the size answers no bytes.
#[test]
fn a_range_reads_a_part_of_a_file_of_each_size() {
    let place = Place::new(Plain);
    let large = TEXT_LIMIT as u64 + 1024 * 1024;
    let file = std::fs::File::create(place.worktree.join("video.mp4")).unwrap();
    file.set_len(large).unwrap();
    drop(file);
    place.put("small.bin", b"0123456789");

    let first = place.range("video.mp4", 0, 0, None).unwrap();
    assert_eq!(first.size, large);
    assert!(decoded(&first).is_empty());
    let middle = place.range("small.bin", 2, 3, None).unwrap();
    assert_eq!(decoded(&middle), b"234");
    let end = place.range("small.bin", 8, 1024, None).unwrap();
    assert_eq!(decoded(&end), b"89");
    let at_size = place.range("small.bin", 10, 4, None).unwrap();
    assert!(decoded(&at_size).is_empty());
    let last = place
        .range(
            "video.mp4",
            large - 1,
            vvorkflow_protocol::MAX_RANGE,
            Some(&first.revision),
        )
        .unwrap();
    assert_eq!(decoded(&last), [0]);

    assert_eq!(
        code(place.range("small.bin", 11, 1, None)),
        ErrorCode::InvalidArgument
    );
    assert_eq!(
        code(place.range("small.bin", 0, vvorkflow_protocol::MAX_RANGE + 1, None)),
        ErrorCode::InvalidArgument
    );
    assert_eq!(
        code(place.range("small.bin", vvorkflow_protocol::MAX_OFFSET + 1, 0, None)),
        ErrorCode::InvalidArgument
    );
    assert_eq!(
        code(place.range(".git/index", 0, 1, None)),
        ErrorCode::PermissionDenied
    );
}

/// The revision tells one state of one file: a file with another size,
/// another time of change, or that is another file, answers a conflict.
#[test]
fn a_range_of_another_revision_is_a_conflict() {
    let place = Place::new(Repository);
    place.put("a.png", b"first");
    let read = place.range("a.png", 0, 0, None).unwrap();
    assert_eq!(
        place
            .range("a.png", 0, 5, Some(&read.revision))
            .unwrap()
            .revision,
        read.revision
    );

    place.put("a.png", b"second");
    assert_eq!(
        code(place.range("a.png", 0, 5, Some(&read.revision))),
        ErrorCode::Conflict
    );
    let again = place.range("a.png", 0, 0, None).unwrap();
    assert_ne!(again.revision, read.revision);

    // Another file with the same bytes is another revision.
    place.put("b.png", b"second");
    std::fs::rename(place.worktree.join("b.png"), place.worktree.join("a.png")).unwrap();
    assert_eq!(
        code(place.range("a.png", 0, 5, Some(&again.revision))),
        ErrorCode::Conflict
    );

    assert_eq!(
        code(place.range(".git/HEAD", 0, 1, None)),
        ErrorCode::PermissionDenied
    );
}
