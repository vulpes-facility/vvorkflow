//! Helpers of more than one test binary.
use std::io::{ErrorKind, Result};
use std::process::{Child, Command};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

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

/// Starts `command`, whose program is a copy of the test binary that the
/// test has just written. On Linux, a process that another test thread forks
/// at that moment holds the copy open for writing until it calls exec, so the
/// start can fail with ETXTBSY. The start then goes on after the fork.
pub fn start_copy(command: &mut Command) -> Child {
    retry_busy(|| start(command)).expect("the copy of the test binary starts")
}

/// Calls `attempt` again after a short pause while its program is busy, at
/// most 100 times.
pub fn retry_busy<T>(mut attempt: impl FnMut() -> Result<T>) -> Result<T> {
    let mut left = 100;
    loop {
        match attempt() {
            Err(error) if error.kind() == ErrorKind::ExecutableFileBusy && left > 0 => {
                left -= 1;
                std::thread::sleep(Duration::from_millis(10));
            }
            result => return result,
        }
    }
}

#[test]
fn a_start_goes_on_after_its_program_was_busy() {
    use std::io::{Error, ErrorKind};
    let (mut busy, mut calls) = (2, 0);
    let started = retry_busy(|| {
        calls += 1;
        if busy == 0 {
            return Ok("started");
        }
        busy -= 1;
        Err(Error::from(ErrorKind::ExecutableFileBusy))
    });
    assert_eq!(started.unwrap(), "started");
    assert_eq!(calls, 3);
    // Another error ends the attempts at once.
    let mut calls = 0;
    let missing = retry_busy::<()>(|| {
        calls += 1;
        Err(ErrorKind::NotFound.into())
    });
    assert_eq!(missing.unwrap_err().kind(), ErrorKind::NotFound);
    assert_eq!(calls, 1);
}
