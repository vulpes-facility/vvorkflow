//! Test-only times of terminal input for the performance baseline
//! (`docs/conventions/performance.md`, "Echo path"). With
//! `VVORKFLOW_INPUT_TRACE` naming a file, each part of the path of the input
//! appends one line to it: the part, the time in milliseconds since the
//! epoch, and the count of the key bytes. The line never has the bytes, so
//! the file holds no input. Without the variable, a mark does nothing.
use std::{
    fs::{File, OpenOptions},
    io::Write,
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

use base64::Engine as _;

/// The variable that names the file of the trace.
pub const VARIABLE: &str = "VVORKFLOW_INPUT_TRACE";

static TRACE: OnceLock<Option<Mutex<File>>> = OnceLock::new();

fn trace() -> Option<&'static Mutex<File>> {
    TRACE
        .get_or_init(|| {
            let path = std::env::var_os(VARIABLE)?;
            let file = OpenOptions::new().create(true).append(true).open(path);
            file.ok().map(Mutex::new)
        })
        .as_ref()
}

/// Notes that `data` reached `part`, such as `app`, `engine` or `pty`, with
/// the count of its key bytes: the bytes out of escape sequences. A terminal
/// also writes its answers to the queries of a program, such as the place
/// of the cursor, as escape sequences, so they do not count, and input with
/// no key byte gets no line.
pub fn mark(part: &str, data: &[u8]) {
    let Some(file) = trace() else {
        return;
    };
    let bytes = key_bytes(data);
    if bytes == 0 {
        return;
    }
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |since| since.as_secs_f64() * 1000.0);
    if let Ok(mut file) = file.lock() {
        let _ = writeln!(file, "{part} {time:.1} {bytes}");
    }
}

/// [`mark`] for input in Base64, which it decodes only when the trace is on.
pub fn mark_base64(part: &str, text: &str) {
    if trace().is_none() {
        return;
    }
    if let Ok(data) = base64::engine::general_purpose::STANDARD.decode(text) {
        mark(part, &data);
    }
}

/// The bytes of `data` out of escape sequences: a control sequence ends at
/// its final byte, and a string, such as an OSC, at BEL or at ESC `\`.
fn key_bytes(data: &[u8]) -> usize {
    let mut count = 0;
    let mut bytes = data.iter().copied();
    while let Some(byte) = bytes.next() {
        if byte != 0x1b {
            count += 1;
            continue;
        }
        match bytes.next() {
            Some(b'[') => {
                let _ = bytes.find(|byte| (0x40..=0x7e).contains(byte));
            }
            Some(b']' | b'P' | b'_' | b'^') => {
                let mut escape = false;
                for byte in bytes.by_ref() {
                    if byte == 0x07 || (escape && byte == b'\\') {
                        break;
                    }
                    escape = byte == 0x1b;
                }
            }
            Some(b'O') => {
                bytes.next();
            }
            _ => {}
        }
    }
    count
}
