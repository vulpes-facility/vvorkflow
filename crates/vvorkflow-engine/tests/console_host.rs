//! The console host of a terminal session on Windows ends with the session,
//! also when the process of the engine ends with no clean shutdown, as a
//! failed test or a crash ends it, and when the host does not end by itself
//! (`docs/architecture/terminals.md`).
#![cfg(windows)]

use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use vvorkflow_engine::Engine;
use vvorkflow_engine::session::Delivery;
use vvorkflow_engine::terminal::Terminal;
use vvorkflow_protocol::CreateSession;

const CHILD: &str = "VVORKFLOW_CONSOLE_HOST_CHILD";

/// The processes whose parent is `parent`, with their names.
fn children(parent: u32) -> Vec<(u32, String)> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    let mut found = Vec::new();
    // SAFETY: the snapshot is a handle that this function closes, and the
    // entry has its size set, as the API requires.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        assert_ne!(snapshot, INVALID_HANDLE_VALUE);
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        while more {
            if entry.th32ParentProcessID == parent {
                let end = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(0);
                let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
                found.push((entry.th32ProcessID, name));
            }
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
    found
}

/// Stops each thread of the process `id`.
fn suspend(id: u32) {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
    };
    use windows_sys::Win32::System::Threading::{OpenThread, SuspendThread, THREAD_SUSPEND_RESUME};
    // SAFETY: each handle is checked and closed here, and the entry has its
    // size set, as the API requires.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        assert_ne!(snapshot, INVALID_HANDLE_VALUE);
        let mut entry: THREADENTRY32 = std::mem::zeroed();
        entry.dwSize = size_of::<THREADENTRY32>() as u32;
        let mut more = Thread32First(snapshot, &mut entry) != 0;
        while more {
            if entry.th32OwnerProcessID == id {
                let thread = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                if !thread.is_null() {
                    SuspendThread(thread);
                    CloseHandle(thread);
                }
            }
            more = Thread32Next(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
}

/// Whether a process is a console host.
fn is_host(name: &str) -> bool {
    name.eq_ignore_ascii_case("OpenConsole.exe") || name.eq_ignore_ascii_case("conhost.exe")
}

/// Whether the process `id` runs.
fn runs(id: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    };
    // SAFETY: the handle is checked, used once, and closed.
    unsafe {
        let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, id);
        if process.is_null() {
            return false;
        }
        let running = WaitForSingleObject(process, 0) == WAIT_TIMEOUT;
        CloseHandle(process);
        running
    }
}

/// Starts a session whose shell runs, with a client that answers the
/// queries of the console until the shell writes its prompt.
fn start(engine: &Engine) -> std::sync::Arc<vvorkflow_engine::session::Session> {
    let info = engine
        .create_session(CreateSession {
            columns: 80,
            rows: 24,
            worktree: None,
            profile: None,
            workspace: None,
        })
        .unwrap();
    let session = engine.sessions().get(&info.id).unwrap();
    session.attach(1, std::sync::Arc::new(|| {})).unwrap();
    // The console asks for the place of the cursor before the shell starts:
    // a terminal answers, until the shell writes its prompt.
    let mut terminal = Terminal::new(80, 24);
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut shown = 0;
    while shown < 2 && Instant::now() < deadline {
        for delivery in session.take(1) {
            let bytes = match &delivery {
                Delivery::Screen { bytes, .. } | Delivery::Output { bytes, .. } => bytes,
                _ => continue,
            };
            shown += 1;
            let answers = terminal.write(bytes);
            if !answers.is_empty() {
                let _ = session.write(&answers);
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::sleep(Duration::from_secs(1));
    session
}

/// In the child process: starts a session, says so, and ends the process
/// with no shutdown of the engine and no drop of the session.
fn start_and_vanish() -> ! {
    let root = tempfile::tempdir().unwrap();
    let engine = Engine::new(&root.path().canonicalize().unwrap()).unwrap();
    let _session = start(&engine);
    println!("started");
    std::thread::sleep(Duration::from_millis(500));
    std::process::exit(0)
}

/// A console host that does not end by itself ends with its session: the
/// kill of the session neither waits for it without end, nor leaves it.
#[test]
fn a_console_host_that_does_not_end_by_itself_ends_with_its_session() {
    let own = std::process::id();
    let root = tempfile::tempdir().unwrap();
    let engine = Engine::new(&root.path().canonicalize().unwrap()).unwrap();
    let before = children(own);
    let session = start(&engine);
    let hosts: Vec<u32> = children(own)
        .into_iter()
        .filter(|child| !before.contains(child) && is_host(&child.1))
        .map(|(id, _)| id)
        .collect();
    assert_eq!(hosts.len(), 1, "no one console host of the session");
    suspend(hosts[0]);
    session.kill();
    let deadline = Instant::now() + Duration::from_secs(30);
    while !session.has_ended() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    let ended = session.has_ended();
    drop(session);
    while runs(hosts[0]) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    let left = runs(hosts[0]);
    if left {
        let _ = Command::new("taskkill")
            .args(["/F", "/PID", &hosts[0].to_string()])
            .output();
    }
    assert!(ended, "the session did not end");
    assert!(!left, "the console host stays");
}

#[test]
fn the_console_host_and_the_shell_end_with_the_engine_process() {
    if std::env::var_os(CHILD).is_some() {
        start_and_vanish();
    }
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "the_console_host_and_the_shell_end_with_the_engine_process",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(CHILD, "1")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let pid = child.id();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    assert!(
        lines.any(|line| line.is_ok_and(|line| line.contains("started"))),
        "the child started no session"
    );
    let started = children(pid);
    assert!(
        started.iter().any(|(_, name)| is_host(name)),
        "no console host: {started:?}"
    );
    // A console host that does not end by itself, as one that another
    // program holds or that hangs: its threads stop until it is killed.
    for (id, name) in &started {
        if is_host(name) {
            suspend(*id);
        }
    }
    child.wait().unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut left = children(pid);
    while !left.is_empty() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
        left = children(pid);
    }
    // Stop what a failure leaves, so that it blocks no later build.
    for (id, _) in &left {
        let _ = Command::new("taskkill")
            .args(["/F", "/T", "/PID", &id.to_string()])
            .output();
    }
    assert!(left.is_empty(), "left after the engine: {left:?}");
}
