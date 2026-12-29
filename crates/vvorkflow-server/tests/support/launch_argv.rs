//! A native test program. Keep the exact arguments with a separator
//! that cannot occur in an argument. Wait for the test to watch the exit.
//! On Windows, a Ctrl+C event leaves a mark and the program goes on, as an
//! agent that handles Ctrl+C does. The program leaves another mark just
//! before it exits, so that a test can tell whether it reached its exit.
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

static DIR: OnceLock<PathBuf> = OnceLock::new();

#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn SetConsoleCtrlHandler(
        handler: Option<unsafe extern "system" fn(u32) -> i32>,
        add: i32,
    ) -> i32;
}

/// `CTRL_C_EVENT` is 0. The program handles it and keeps running.
#[cfg(windows)]
unsafe extern "system" fn interrupted(event: u32) -> i32 {
    if event != 0 {
        return 0;
    }
    if let Some(dir) = DIR.get() {
        std::fs::write(dir.join("argv.ctrlc"), "").unwrap();
    }
    1
}

fn main() {
    assert!(std::env::var_os("VVORKFLOW_LAUNCH_PROGRAM").is_none());
    assert!(std::env::var_os("VVORKFLOW_LAUNCH_PROMPT").is_none());
    assert!(std::env::var_os("VVORKFLOW_LAUNCH").is_none());
    let dir = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .to_owned();
    let dir = DIR.get_or_init(|| dir);
    // SAFETY: the handler has the signature of a console handler and stays
    // valid until the program exits.
    #[cfg(windows)]
    assert_ne!(unsafe { SetConsoleCtrlHandler(Some(interrupted), 1) }, 0);
    let args = std::env::args().skip(1).collect::<Vec<_>>().join("\0");
    if let Some(id) = std::env::var_os("KITTY_WINDOW_ID") {
        std::fs::write(dir.join("argv.kitty"), id.as_encoded_bytes()).unwrap();
    }
    let result = dir.join("argv.bin");
    std::fs::write(&result, args).unwrap();
    for _ in 0..600 {
        if !result.exists() {
            std::fs::write(dir.join("argv.exit"), "").unwrap();
            std::process::exit(23);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("The test did not collect the arguments");
}
