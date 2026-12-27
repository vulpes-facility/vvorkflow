//! The console host of a terminal session on Windows ends with the session,
//! also when the process of the engine ends with no clean shutdown, as a
//! failed test or a crash ends it (`docs/architecture/terminals.md`).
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

/// In the child process: starts a session, says so, and ends the process
/// with no shutdown of the engine and no drop of the session.
fn start_and_vanish() -> ! {
    let root = tempfile::tempdir().unwrap();
    let engine = Engine::new(&root.path().canonicalize().unwrap()).unwrap();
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
    println!("started");
    std::thread::sleep(Duration::from_millis(500));
    std::process::exit(0)
}

#[test]
fn the_console_host_ends_when_the_engine_process_ends_with_no_shutdown() {
    if std::env::var_os(CHILD).is_some() {
        start_and_vanish();
    }
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "the_console_host_ends_when_the_engine_process_ends_with_no_shutdown",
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
        started
            .iter()
            .any(|(_, name)| name.eq_ignore_ascii_case("OpenConsole.exe")
                || name.eq_ignore_ascii_case("conhost.exe")),
        "no console host: {started:?}"
    );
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
