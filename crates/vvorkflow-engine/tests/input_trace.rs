//! The test-only trace of the input (`vvorkflow_engine::input_trace`), in a
//! test binary of its own, which reads its variable once.
use base64::Engine as _;
use vvorkflow_engine::input_trace;

#[test]
fn each_mark_appends_its_part_its_time_and_its_key_bytes_and_never_the_bytes() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("trace.log");
    // SAFETY: the one test of this binary sets the variable before any
    // thread of it reads the environment.
    unsafe { std::env::set_var(input_trace::VARIABLE, &file) };
    input_trace::mark("app", b"abc");
    // The answers of a terminal: the place of the cursor, a focus report, a
    // color, and an arrow key of the application mode.
    input_trace::mark("engine", b"\x1b[12;40R\x1b[I");
    input_trace::mark("engine", b"\x1b]11;rgb:0000/0000/0000\x1b\\\x1bOA");
    input_trace::mark("pty", "\x1b[24;80R한a".as_bytes());
    let text = base64::engine::general_purpose::STANDARD.encode("\x1b[?1;2c한");
    input_trace::mark_base64("app", &text);
    let text = std::fs::read_to_string(&file).unwrap();
    let lines: Vec<Vec<&str>> = text.lines().map(|line| line.split(' ').collect()).collect();
    let parts: Vec<(&str, &str)> = lines.iter().map(|line| (line[0], line[2])).collect();
    assert_eq!(parts, [("app", "3"), ("pty", "4"), ("app", "3")], "{text}");
    let time: f64 = lines[1][1].parse().unwrap();
    assert!(time > 1.7e12, "{time}");
}
