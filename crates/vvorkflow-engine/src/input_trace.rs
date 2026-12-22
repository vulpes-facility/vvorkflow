//! Test-only times of terminal input for the performance baseline
//! (`docs/conventions/performance.md`, "Echo path"). With
//! `VVORKFLOW_INPUT_TRACE` naming a file, each part of the path of the input
//! appends one line to it: the part, the time in milliseconds since the
//! epoch, and the count of the bytes. The line never has the bytes, so the
//! file holds no input. Without the variable, a mark does nothing.
use std::{
    fs::{File, OpenOptions},
    io::Write,
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

/// The variable that names the file of the trace.
pub const VARIABLE: &str = "VVORKFLOW_INPUT_TRACE";

static TRACE: OnceLock<Option<Mutex<File>>> = OnceLock::new();

/// Notes that the input of `bytes` bytes reached `part`, such as `app`,
/// `engine` or `pty`.
pub fn mark(part: &str, bytes: usize) {
    let trace = TRACE.get_or_init(|| {
        let path = std::env::var_os(VARIABLE)?;
        let file = OpenOptions::new().create(true).append(true).open(path);
        file.ok().map(Mutex::new)
    });
    let Some(file) = trace else {
        return;
    };
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |since| since.as_secs_f64() * 1000.0);
    if let Ok(mut file) = file.lock() {
        let _ = writeln!(file, "{part} {time:.1} {bytes}");
    }
}
