//! The git command line: the engine runs git and reads its porcelain output,
//! which git keeps stable for scripts.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::RealPath;
use crate::file_lists::{FileList, Process};

use vvorkflow_protocol::{ChangedPath, EngineError, ErrorCode, GitStatus};

// Git is a helper (crate::process): it opens no window, which would also
// return focus to the workbench and start another status read. An optional
// index write would also wake the worktree watch.
fn background(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = crate::process::helper(program);
    command
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null());
    command
}

fn git(directory: &Path, arguments: &[&str]) -> Result<Vec<u8>, EngineError> {
    run(
        background("git").arg("-C").arg(directory).args(arguments),
        arguments,
    )
}

fn run(command: &mut Command, arguments: &[&str]) -> Result<Vec<u8>, EngineError> {
    let output = command.output().map_err(|error| EngineError {
        code: ErrorCode::FailedPrecondition,
        message: format!("The engine cannot run git: {error}"),
    })?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(EngineError {
            code: ErrorCode::FailedPrecondition,
            message: format!(
                "git {} failed: {}",
                arguments.join(" "),
                String::from_utf8_lossy(&output.stderr).trim()
            ),
        })
    }
}

/// A path that git wrote, with its exact bytes, which need not be UTF-8: git
/// writes the bytes of a name on Unix, and UTF-8 on Windows. The engine
/// leaves out a path that is not UTF-8 only in its answers.
fn path_of(bytes: &[u8]) -> PathBuf {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        PathBuf::from(std::ffi::OsStr::from_bytes(bytes))
    }
    #[cfg(windows)]
    {
        PathBuf::from(String::from_utf8_lossy(bytes).into_owned())
    }
}

/// The path in one line of git output, without the newline at its end. A
/// path can end with a space, so nothing else is cut.
fn line_path(output: &[u8]) -> PathBuf {
    path_of(output.strip_suffix(b"\n").unwrap_or(output))
}

/// The root of the worktree that holds `folder`, or None when the folder is
/// not in a git worktree or git is missing.
pub fn toplevel(folder: &Path) -> Option<RealPath> {
    let output = git(folder, &["rev-parse", "--show-toplevel"]).ok()?;
    RealPath::resolve(line_path(&output)).ok()
}

/// The git directory of a worktree: `.git` of the main worktree, or the
/// folder of a linked worktree in it.
pub fn git_dir(worktree: &Path) -> Result<PathBuf, EngineError> {
    let output = git(worktree, &["rev-parse", "--absolute-git-dir"])?;
    Ok(line_path(&output))
}

/// The common directory of the repository of a worktree, which holds the
/// references of each worktree.
pub fn common_dir(git_dir: &Path, worktree: &Path) -> Result<PathBuf, EngineError> {
    let arguments = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    let output = run(
        in_worktree(git_dir, worktree).args(arguments.as_slice()),
        &arguments,
    )?;
    Ok(line_path(&output))
}

/// The worktrees of the repository of `top`, the main worktree first, each
/// with its branch, as real paths. A bare repository has no files, so it is
/// left out, and so is a worktree that is gone or whose path is not UTF-8:
/// no request of the protocol can name a path in it.
pub fn worktrees(top: &Path) -> Result<Vec<(RealPath, Option<String>)>, EngineError> {
    let output = git(top, &["worktree", "list", "--porcelain", "-z"])?;
    let mut list = Vec::new();
    let mut path: Option<PathBuf> = None;
    let mut branch = None;
    let mut bare = false;
    for field in output.split(|byte| *byte == 0) {
        if field.is_empty() {
            // An empty field ends a worktree.
            // A stale registration or an unresolved link cannot grant access.
            if let Some(path) = path
                .take()
                .filter(|_| !bare)
                .and_then(|path| RealPath::resolve(path).ok())
            {
                list.push((path, branch.take()));
            }
            branch = None;
            bare = false;
        } else if let Some(value) = field.strip_prefix(b"worktree ") {
            path = Some(path_of(value));
        } else if let Some(value) = field.strip_prefix(b"branch ") {
            // The branch goes to the answer, so only as exact UTF-8.
            branch = std::str::from_utf8(value)
                .ok()
                .map(|name| name.strip_prefix("refs/heads/").unwrap_or(name).to_owned());
        } else if field == b"bare" {
            bare = true;
        }
    }
    Ok(list)
}

/// Git with the git directory and the worktree of an opened folder, so that
/// it does not look for a repository on its own.
pub(crate) fn in_worktree(git_dir: &Path, worktree: &Path) -> Command {
    let mut command = background("git");
    command
        .arg("--git-dir")
        .arg(git_dir)
        .arg("--work-tree")
        .arg(worktree)
        .arg("-C")
        .arg(worktree);
    command
}

fn failed(message: String) -> EngineError {
    EngineError {
        code: ErrorCode::FailedPrecondition,
        message,
    }
}

/// The bytes of a file in a commit or in the index, as git keeps them,
/// with no filter: at most `limit` bytes.
///
/// Refuses a path that is not a file in that commit, and a repository with
/// no commit (`notFound`), and a larger file (`tooLarge`) before it reads
/// the bytes.
pub fn show(
    git_dir: &Path,
    worktree: &Path,
    revision: &str,
    path: &str,
    limit: usize,
) -> Result<Vec<u8>, EngineError> {
    let absent = || EngineError {
        code: ErrorCode::NotFound,
        message: format!("{path} is not in {revision}."),
    };
    // `HEAD:<path>` names the exact path from the root of the tree, with no
    // pattern. With `--quiet`, a name that does not resolve exits with 1.
    let name = format!("{revision}:{path}");
    let arguments = ["rev-parse", "--verify", "--quiet", name.as_str()];
    let found = in_worktree(git_dir, worktree)
        .args(arguments)
        .output()
        .map_err(|error| failed(format!("The engine cannot run git: {error}")))?;
    match found.status.code() {
        Some(0) => {}
        Some(1) => return Err(absent()),
        _ => {
            return Err(failed(format!(
                "git rev-parse failed: {}",
                String::from_utf8_lossy(&found.stderr).trim()
            )));
        }
    }
    let object = String::from_utf8_lossy(&found.stdout).trim().to_owned();

    // One object: its type and its size come before its bytes.
    let mut child = in_worktree(git_dir, worktree)
        .args(["cat-file", "--batch"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| failed(format!("The engine cannot run git: {error}")))?;
    let read = (|| {
        let mut input = child
            .stdin
            .take()
            .ok_or_else(|| failed("No input.".to_owned()))?;
        let output = child
            .stdout
            .take()
            .ok_or_else(|| failed("No output.".to_owned()))?;
        let lost = |error: std::io::Error| failed(format!("git cat-file failed: {error}"));
        input
            .write_all(format!("{object}\n").as_bytes())
            .map_err(lost)?;
        // The end of the input ends git after this object.
        drop(input);
        let mut output = BufReader::new(output);
        let mut header = String::new();
        output.read_line(&mut header).map_err(lost)?;
        // `<object> blob <size>`, or `<object> missing` for an object that is
        // not there, such as the commit of a submodule.
        let mut fields = header.split_whitespace().skip(1);
        let (Some("blob"), Some(size)) = (fields.next(), fields.next()) else {
            return Err(absent());
        };
        let size: usize = size
            .parse()
            .map_err(|_| failed(format!("git cat-file answered {}.", header.trim())))?;
        if size > limit {
            return Err(EngineError {
                code: ErrorCode::TooLarge,
                message: format!("{path} in {revision} is larger than 4 MiB."),
            });
        }
        let mut bytes = vec![0; size];
        output.read_exact(&mut bytes).map_err(lost)?;
        Ok(bytes)
    })();
    // Git stops when it finds no more input; a refused file stops it at once.
    if read.is_err() {
        let _ = child.kill();
    }
    let _ = child.wait();
    read
}

/// The files of a worktree that git does not ignore: the tracked files and
/// the untracked ones, sorted, each once. Git runs as the process of
/// `process`, which a request that stops can kill: the list then fails.
pub(crate) fn file_list(
    git_dir: &Path,
    worktree: &Path,
    include_ignored: bool,
    process: &Process,
) -> Result<FileList, EngineError> {
    let mut arguments = vec!["ls-files", "-z", "--cached", "--others"];
    if !include_ignored {
        arguments.push("--exclude-standard");
    }
    let mut child = in_worktree(git_dir, worktree)
        .args(arguments.as_slice())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| failed(format!("The engine cannot run git: {error}")))?;
    let (output, errors) = (child.stdout.take(), child.stderr.take());
    process.hold(child);
    // The errors have a thread of their own, so that git never waits for
    // the engine to read them.
    let errors = crate::sharing::spawn(move || {
        let mut text = Vec::new();
        if let Some(mut errors) = errors {
            let _ = errors.read_to_end(&mut text);
        }
        text
    });
    let mut bytes = Vec::new();
    let read = output.map(|mut output| output.read_to_end(&mut bytes));
    let errors = errors.join().unwrap_or_default();
    let status = process
        .release()
        .ok_or_else(|| failed("The list of the files stopped.".to_owned()))?
        .wait()
        .map_err(|error| failed(format!("git {} failed: {error}", arguments.join(" "))))?;
    if !status.success() || !matches!(read, Some(Ok(_))) {
        return Err(failed(format!(
            "git {} failed: {}",
            arguments.join(" "),
            String::from_utf8_lossy(&errors).trim()
        )));
    }
    Ok(FileList::from_git(&bytes))
}

/// The changed, untracked, conflicted, and ignored paths of a worktree. Git
/// runs with the git directory and the worktree of the opened folder, so it
/// does not look for a repository on its own.
pub fn status(git_dir: &Path, worktree: &Path) -> Result<Vec<ChangedPath>, EngineError> {
    let arguments = [
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=normal",
        "--ignored=matching",
    ];
    let output = run(
        in_worktree(git_dir, worktree).args(arguments.as_slice()),
        &arguments,
    )?;
    let mut list = Vec::new();
    let mut fields = output.split(|byte| *byte == 0);
    while let Some(field) = fields.next() {
        // A path that is not UTF-8 has no exact text in the protocol. The
        // original path of a rename, in the next field, is never read.
        let Ok(field) = std::str::from_utf8(field) else {
            if field.starts_with(b"2 ") {
                fields.next();
            }
            continue;
        };
        let mut parts = field.splitn(2, ' ');
        let (Some(kind), Some(rest)) = (parts.next(), parts.next()) else {
            continue;
        };
        let (status, path) = match kind {
            // 1 XY sub mH mI mW hH hI path
            "1" => (changed(rest), rest.splitn(8, ' ').nth(7)),
            // 2 XY sub mH mI mW hH hI Xscore path, then the original path
            "2" => {
                fields.next();
                (changed(rest), rest.splitn(9, ' ').nth(8))
            }
            // u XY sub m1 m2 m3 mW h1 h2 h3 path
            "u" => (GitStatus::Conflict, rest.splitn(10, ' ').nth(9)),
            "?" => (GitStatus::Untracked, Some(rest)),
            "!" => (GitStatus::Ignored, Some(rest)),
            _ => continue,
        };
        if let Some(path) = path {
            list.push(ChangedPath {
                path: path.to_owned(),
                status,
            });
        }
    }
    Ok(list)
}

/// The status of an ordinary or a renamed entry, from its XY field: the index
/// and the worktree. A new file in the index is added, a deletion on either
/// side is deleted, and the other changes are modified.
fn changed(rest: &str) -> GitStatus {
    let xy = rest.get(..2).unwrap_or("..");
    if xy.starts_with('A') {
        GitStatus::Added
    } else if xy.contains('D') {
        GitStatus::Deleted
    } else {
        GitStatus::Modified
    }
}

#[cfg(all(test, windows))]
#[test]
fn background_git_runs_without_a_console() {
    const CHILD: &str = "VVORKFLOW_TEST_GIT_CHILD";
    if std::env::var_os(CHILD).is_some() {
        // SAFETY: GetConsoleWindow has no arguments or preconditions.
        let window = unsafe { windows_sys::Win32::System::Console::GetConsoleWindow() };
        assert!(window.is_null(), "Git would have a console window");
        return;
    }
    // Use the test executable as a console program that can inspect its
    // own window. Run only this test in the child.
    let result = background(std::env::current_exe().unwrap())
        .env(CHILD, "1")
        .args(["--exact", "git::background_git_runs_without_a_console"])
        .output()
        .unwrap();
    let output = String::from_utf8_lossy(&result.stdout);
    assert!(
        result.status.success() && output.contains("1 passed"),
        "{output}"
    );
}
