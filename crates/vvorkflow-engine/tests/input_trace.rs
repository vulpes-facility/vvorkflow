//! The test-only trace of the input (`vvorkflow_engine::input_trace`), in a
//! test binary of its own, which reads its variable once.
use vvorkflow_engine::input_trace;

#[test]
fn each_mark_appends_its_part_its_time_and_its_count_and_never_the_bytes() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("trace.log");
    // SAFETY: the one test of this binary sets the variable before any
    // thread of it reads the environment.
    unsafe { std::env::set_var(input_trace::VARIABLE, &file) };
    input_trace::mark("app", 3);
    input_trace::mark("pty", 1);
    let text = std::fs::read_to_string(&file).unwrap();
    let lines: Vec<Vec<&str>> = text.lines().map(|line| line.split(' ').collect()).collect();
    assert_eq!(lines.len(), 2, "{text}");
    assert_eq!((lines[0][0], lines[0][2]), ("app", "3"));
    assert_eq!((lines[1][0], lines[1][2]), ("pty", "1"));
    let time: f64 = lines[1][1].parse().unwrap();
    assert!(time > 1.7e12, "{time}");
}
