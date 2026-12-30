//! The app and engine build commands here so that children cannot keep
//! sockets open on macOS or show unwanted windows on Windows. See
//! docs/architecture/engine.md, "Child processes".
//!
//! On Windows, a console program gets a console window of its own when its
//! parent has no console, as the app and the engine have none. A helper
//! starts with a console without a window (`CREATE_NO_WINDOW`), which each
//! program that it starts in turn shares, unless that program asks for a
//! console or a window of its own. A program with windows in the tree of a
//! helper has no console to share, so a console program that it starts
//! without that flag still gets a window: no setting of this spawn stops it.

use std::ffi::OsStr;
use std::process::Command;

/// `CREATE_NO_WINDOW`: a console without a window.
#[cfg(windows)]
const NO_WINDOW: u32 = 0x0800_0000;
/// `CREATE_NEW_CONSOLE`: a console with a window.
#[cfg(windows)]
const NEW_CONSOLE: u32 = 0x0000_0010;
/// `CREATE_NEW_PROCESS_GROUP`: Ctrl+C of a console reaches only the group.
#[cfg(windows)]
const NEW_PROCESS_GROUP: u32 = 0x0000_0200;

fn command(program: impl AsRef<OsStr>) -> Command {
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut command = Command::new(program);
    #[cfg(target_os = "macos")]
    only_standard_streams(&mut command);
    command
}

// Darwin sets FD_CLOEXEC after socket or accept. Another thread can spawn
// a child between the calls, before the parent has even bound the socket.
#[cfg(target_os = "macos")]
fn only_standard_streams(command: &mut Command) {
    use rustix::process::{Resource, getrlimit};
    use std::os::unix::process::CommandExt;

    // OPEN_MAX from Darwin sys/syslimits.h bounds the cost even when the
    // parent has an unlimited or unusually large descriptor limit.
    const OPEN_MAX: u64 = 10_240;
    let limit = getrlimit(Resource::Nofile)
        .current
        .unwrap_or(OPEN_MAX)
        .min(OPEN_MAX) as libc::c_int;

    // SAFETY: Between fork and exec, use only async-signal-safe fcntl and
    // read errno without allocation. Marking instead of closing leaves
    // Rust's pipe available to report a failed exec to the parent.
    unsafe {
        command.pre_exec(move || {
            for fd in 3..limit {
                if libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) == -1 {
                    let error = std::io::Error::last_os_error();
                    if error.raw_os_error() != Some(libc::EBADF) {
                        return Err(error);
                    }
                }
            }
            Ok(())
        });
    }
}

/// A helper program, such as git, an agent CLI, or a converter of
/// documents: the caller reads or discards its output, and it shows no
/// window.
pub fn helper(program: impl AsRef<OsStr>) -> Command {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut command = command(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(NO_WINDOW);
    }
    command
}

/// A command that the user starts in a terminal, such as an install of an
/// agent plugin: it shares the console window of the caller for its
/// prompts, its output and Ctrl+C. A caller without a console window, such as
/// the app or the engine, starts it as a helper.
pub fn in_terminal(program: impl AsRef<OsStr>) -> Command {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Console::GetConsoleWindow;
        // SAFETY: GetConsoleWindow has no arguments and only reads.
        if unsafe { GetConsoleWindow() }.is_null() {
            return helper(program);
        }
    }
    command(program)
}

/// Gives the programs of the terminals of the engine the Ctrl+C of a
/// terminal of the system. Call it once at the start of the engine.
///
/// On Windows, a process in a group of its own, as [`detach`] starts the
/// engine, ignores Ctrl+C, and each process that it starts inherits that,
/// also the shell of a terminal: Ctrl+C would not stop a program such as
/// `ping -t`. The engine takes normal Ctrl+C again, so the processes that it
/// starts get it. Without a console window, as after [`detach`], the engine
/// itself ignores the console events Ctrl+C and Ctrl+Break; in a terminal
/// of the user, Ctrl+C stops it, as it stops each program there.
pub fn restore_ctrl_c() {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Console::{
            CTRL_BREAK_EVENT, CTRL_C_EVENT, GetConsoleWindow, SetConsoleCtrlHandler,
        };
        unsafe extern "system" fn ignore(event: u32) -> windows_sys::core::BOOL {
            windows_sys::core::BOOL::from(matches!(event, CTRL_C_EVENT | CTRL_BREAK_EVENT))
        }
        // SAFETY: GetConsoleWindow only reads. The handler has the signature
        // of a console handler, uses no state and stays valid while the
        // process runs. A null handler changes only the Ctrl+C flag of this
        // process.
        unsafe {
            if GetConsoleWindow().is_null() {
                SetConsoleCtrlHandler(Some(ignore), 1);
            }
            SetConsoleCtrlHandler(None, 0);
        }
    }
}

/// Makes `command` a process that keeps running when its starter, or the
/// terminal of its starter, stops, such as the engine that the app starts:
/// a group of its own, and on Windows a console of its own without a window.
pub fn detach(command: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(NO_WINDOW | NEW_PROCESS_GROUP);
    }
}

/// A program that shows its own window on purpose: the external terminal.
/// On Windows, a console program gets a console window of its own, and a
/// program with windows shows them.
pub fn visible(program: impl AsRef<OsStr>) -> Command {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut command = command(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(NEW_CONSOLE);
    }
    command
}

/// Starts `program` with the command line `arguments` as a helper that
/// inherits only the handles `input`, `output` and `error`, and returns its
/// process. A hook needs it: the standard library lets a child inherit each
/// inheritable handle of the caller, and an inherited copy of a pipe of the
/// agent host keeps that pipe open after the hook ends.
#[cfg(windows)]
pub fn helper_with_only(
    program: &std::path::Path,
    arguments: &str,
    input: std::os::windows::io::BorrowedHandle<'_>,
    output: std::os::windows::io::BorrowedHandle<'_>,
    error: std::os::windows::io::BorrowedHandle<'_>,
) -> std::io::Result<std::os::windows::io::OwnedHandle> {
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT,
        InitializeProcThreadAttributeList, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROCESS_INFORMATION,
        STARTF_USESTDHANDLES, STARTUPINFOEXW, UpdateProcThreadAttribute,
    };

    let exe: Vec<u16> = program.as_os_str().encode_wide().chain([0]).collect();
    let mut line: Vec<u16> = arguments.encode_utf16().chain([0]).collect();
    let mut handles = vec![input.as_raw_handle()];
    for handle in [output.as_raw_handle(), error.as_raw_handle()] {
        if !handles.contains(&handle) {
            handles.push(handle);
        }
    }
    let mut size = 0;
    // SAFETY: Only the handles of the caller for this child become
    // inheritable. A null attribute list queries the required storage size.
    unsafe {
        for &handle in &handles {
            if SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) == 0 {
                return Err(io::Error::last_os_error());
            }
        }
        InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
    }
    if size == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
    let attributes = storage.as_mut_ptr().cast();
    let mut info = STARTUPINFOEXW::default();
    info.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    info.StartupInfo.hStdInput = input.as_raw_handle();
    info.StartupInfo.hStdOutput = output.as_raw_handle();
    info.StartupInfo.hStdError = error.as_raw_handle();
    info.lpAttributeList = attributes;
    let mut child = PROCESS_INFORMATION::default();
    // SAFETY: The aligned storage, handle list, terminated strings and
    // startup data stay live through CreateProcessW. Delete the list on
    // both paths after initialization, preserving the original error.
    unsafe {
        if InitializeProcThreadAttributeList(attributes, 1, 0, &mut size) == 0 {
            return Err(io::Error::last_os_error());
        }
        let created = UpdateProcThreadAttribute(
            attributes,
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            handles.as_ptr().cast(),
            size_of_val(handles.as_slice()),
            null_mut(),
            null(),
        ) != 0
            && CreateProcessW(
                exe.as_ptr(),
                line.as_mut_ptr(),
                null(),
                null(),
                1,
                NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT,
                null(),
                null(),
                &info.StartupInfo,
                &mut child,
            ) != 0;
        let failure = (!created).then(io::Error::last_os_error);
        DeleteProcThreadAttributeList(attributes);
        if let Some(error) = failure {
            return Err(error);
        }
        // The process and thread handles belong to this caller on success.
        drop(OwnedHandle::from_raw_handle(child.hThread));
        Ok(OwnedHandle::from_raw_handle(child.hProcess))
    }
}

/// Run a check between the fork and exec of a real helper. At this point
/// the child still has the parent's descriptors, including close-on-exec ones.
#[cfg(all(test, unix))]
pub(crate) fn during_helper_start(check: impl FnOnce()) {
    use std::io::{Read, Write};
    use std::os::fd::AsRawFd;
    use std::os::unix::{net::UnixStream, process::CommandExt};
    use std::time::Duration;

    let (mut parent, child) = UnixStream::pair().unwrap();
    for end in [&parent, &child] {
        end.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    }
    let mut git = helper("git");
    git.arg("--version");
    // SAFETY: The child uses only async-signal-safe write and read with
    // one stack byte and an open socket owned by this closure.
    unsafe {
        git.pre_exec(move || {
            let fd = child.as_raw_fd();
            let mut byte = 0_u8;
            if libc::write(fd, (&raw const byte).cast(), 1) != 1
                || libc::read(fd, (&raw mut byte).cast(), 1) != 1
            {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let process = crate::sharing::spawn(move || git.output().unwrap());
    parent.read_exact(&mut [0]).unwrap();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(check));
    parent.write_all(&[1]).unwrap();
    assert!(process.join().unwrap().status.success());
    if let Err(panic) = result {
        std::panic::resume_unwind(panic);
    }
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    #[cfg(target_os = "macos")]
    #[test]
    fn the_child_can_report_errors_on_stderr_and_exec_can_fail() {
        let folder = tempfile::tempdir().unwrap();
        let missing = folder.path().join("absent-file");
        let output = super::helper("/bin/cat").arg(&missing).output().unwrap();
        assert!(!output.status.success());
        assert!(String::from_utf8_lossy(&output.stderr).contains("absent-file"));
        let error = super::helper(missing).spawn().unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
    }

    /// The source files of the app and of the engine, without their tests.
    fn sources() -> Vec<(PathBuf, String)> {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut found = Vec::new();
        let mut folders: Vec<PathBuf> = std::fs::read_dir(root.join("crates"))
            .unwrap()
            .map(|entry| entry.unwrap().path().join("src"))
            .collect();
        folders.push(root.join("apps/desktop/src-tauri/src"));
        while let Some(folder) = folders.pop() {
            let Ok(entries) = std::fs::read_dir(&folder) else {
                continue;
            };
            for entry in entries {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                } else if path.extension().is_some_and(|extension| extension == "rs") {
                    let text = std::fs::read_to_string(&path).unwrap();
                    // The tests of a file follow its code.
                    let code = match text.find("#[cfg(test)]\nmod ") {
                        Some(end) => text[..end].to_owned(),
                        None => text,
                    };
                    found.push((path, code));
                }
            }
        }
        found
    }

    /// The ways to start a process that only this module uses. A pseudo
    /// console of a terminal session has no window, and only the sessions
    /// start one.
    fn starts(path: &Path, code: &str) -> Vec<&'static str> {
        let file = path.to_string_lossy().replace('\\', "/");
        if file.ends_with("vvorkflow-engine/src/process.rs") {
            return Vec::new();
        }
        let mut found: Vec<&'static str> = [
            "Command::new(",
            ".pre_exec(",
            ".creation_flags(",
            ".process_group(",
            "CreateProcess",
            "ShellExecute",
            "WinExec(",
        ]
        .into_iter()
        .filter(|start| code.contains(start))
        .collect();
        if code.contains("CommandBuilder::new(")
            && !file.ends_with("vvorkflow-engine/src/session.rs")
        {
            found.push("CommandBuilder::new(");
        }
        found
    }

    // One rule starts each program of the app and of the engine, so that no
    // helper shows a window.
    #[test]
    fn only_this_module_starts_a_process() {
        let sources = sources();
        assert!(sources.len() > 50, "the sources were not found");
        let others: Vec<String> = sources
            .iter()
            .filter_map(|(path, code)| {
                let found = starts(path, code);
                (!found.is_empty()).then(|| format!("{}: {found:?}", path.display()))
            })
            .collect();
        assert!(others.is_empty(), "{others:#?}");
    }

    #[test]
    fn the_guard_finds_each_way_to_start_a_process() {
        let file = Path::new("crates/vvorkflow-server/src/other.rs");
        for code in [
            "let child = std::process::Command::new(\"git\");",
            "tokio::process::Command::new(path)",
            "command.pre_exec(callback);",
            "command.creation_flags(0x0800_0000);",
            "command.process_group(0);",
            "unsafe { CreateProcessW(exe, line, null(), null(), 1, 0, null(), null(), &info, &mut child) }",
            "let pty = CommandBuilder::new(program);",
        ] {
            assert!(!starts(file, code).is_empty(), "{code}");
        }
        assert!(starts(file, "let command = process::helper(\"git\");").is_empty());
        let session = Path::new("crates/vvorkflow-engine/src/session.rs");
        assert!(starts(session, "CommandBuilder::new(program)").is_empty());
    }
}
