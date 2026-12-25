//! A native test program. Keep the exact arguments with a separator
//! that cannot occur in an argument. Wait for the test to watch the exit.
use std::time::Duration;

fn main() {
    assert!(std::env::var_os("VVORKFLOW_LAUNCH_PROGRAM").is_none());
    assert!(std::env::var_os("VVORKFLOW_LAUNCH_PROMPT").is_none());
    assert!(std::env::var_os("VVORKFLOW_LAUNCH").is_none());
    let dir = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .to_owned();
    let args = std::env::args().skip(1).collect::<Vec<_>>().join("\0");
    let result = dir.join("argv.bin");
    std::fs::write(&result, args).unwrap();
    for _ in 0..600 {
        if !result.exists() {
            std::process::exit(23);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("The test did not collect the arguments");
}
