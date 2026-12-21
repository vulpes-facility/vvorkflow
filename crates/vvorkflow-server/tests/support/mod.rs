//! Helpers of more than one test binary.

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
