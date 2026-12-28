//! Helpers of more than one test binary.
use std::io::Result;
use std::process::{Child, Command};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Programs that a test writes and runs at once, which no fork keeps busy.
#[path = "../../../vvorkflow-engine/tests/support/programs.rs"]
pub mod programs;

/// The lock of the child processes that this test binary starts. On macOS a
/// new socket is not close-on-exec until a second call, so a child that
/// another test thread starts between the two calls keeps the socket, also
/// after the test closes it, and its port stays in use. A test that frees a
/// listener and binds its port again holds this lock while it binds.
pub fn starts() -> MutexGuard<'static, ()> {
    static STARTS: Mutex<()> = Mutex::new(());
    STARTS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Starts `command` while no other thread of the test makes a listener
/// ([`starts`]).
pub fn start(command: &mut Command) -> Result<Child> {
    let _starts = starts();
    command.spawn()
}
