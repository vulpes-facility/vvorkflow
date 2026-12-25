//! A Windows test program that does not read its input, as `ping -t` does:
//! it waits for one Ctrl+C event of its console and leaves a mark when the
//! event comes. `ctrl_c.ready` says that it waits.
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

static DIR: OnceLock<PathBuf> = OnceLock::new();

#[link(name = "kernel32")]
unsafe extern "system" {
    fn SetConsoleCtrlHandler(
        handler: Option<unsafe extern "system" fn(u32) -> i32>,
        add: i32,
    ) -> i32;
}

/// `CTRL_C_EVENT` is 0.
unsafe extern "system" fn interrupted(event: u32) -> i32 {
    if event != 0 {
        return 0;
    }
    if let Some(dir) = DIR.get() {
        std::fs::write(dir.join("ctrl_c.mark"), "").unwrap();
    }
    1
}

fn main() {
    let dir = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .to_owned();
    let dir = DIR.get_or_init(|| dir);
    // SAFETY: the handler has the signature of a console handler and stays
    // valid until the program exits.
    assert_ne!(unsafe { SetConsoleCtrlHandler(Some(interrupted), 1) }, 0);
    std::fs::write(dir.join("ctrl_c.ready"), "").unwrap();
    for _ in 0..1200 {
        if dir.join("ctrl_c.mark").exists() {
            std::process::exit(0);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    std::process::exit(1);
}
