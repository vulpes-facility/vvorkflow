//! The limits of the state of a terminal, and its answers to the queries of a
//! program (`docs/architecture.md`, "Screen state"). `tests/screens.rs` and
//! its Vitest test compare the state itself with xterm.js.

use vvorkflow_engine::terminal::{SCREEN_LIMIT, Terminal};

/// The two screens of the largest size, with each style on each cell, and
/// the most text in each cell, fit in the screen bytes.
#[test]
fn the_largest_screens_fit_in_the_limit() {
    let (columns, rows) = (500u16, 200u16);
    let mut terminal = Terminal::new(columns, rows);
    // 32 bytes of text: a base, and combining characters.
    let text = format!("a\u{20D0}{}", "\u{0301}".repeat(14));
    assert_eq!(text.len(), 32);
    let styles = [
        "\x1b[1;2;3;5;7;8;9;53;4:3;38;2;1;2;3;48;2;4;5;6;58;2;7;8;9m",
        "\x1b[1;2;3;5;7;8;9;53;4:5;38;2;9;8;7;48;2;6;5;4;58;2;3;2;1m",
    ];
    let mut screen = String::new();
    for row in 1..=rows {
        screen.push_str(&format!("\x1b[{row};1H"));
        for column in 0..columns {
            screen.push_str(styles[usize::from(column % 2)]);
            screen.push_str(&text);
        }
    }
    terminal.write(screen.as_bytes());
    terminal.write(b"\x1b[?1049h");
    terminal.write(screen.as_bytes());
    let bytes = terminal.screen();
    assert!(bytes.len() <= SCREEN_LIMIT, "{} bytes", bytes.len());
    // Both screens are there: each one has a cell of each style.
    let drawn = String::from_utf8_lossy(&bytes);
    assert!(drawn.matches(&text).count() >= 2 * usize::from(columns) * usize::from(rows));
}

/// The title is the last one that OSC 0 or OSC 2 set, cut at a character to
/// 1,024 bytes.
#[test]
fn the_title_is_cut_to_1024_bytes() {
    let mut terminal = Terminal::new(80, 24);
    assert_eq!(terminal.title(), None);
    terminal.write(b"\x1b]0;first\x07\x1b]1;icon\x07");
    assert_eq!(terminal.title(), Some("first"));
    let long = "가".repeat(400);
    terminal.write(format!("\x1b]2;{long}\x1b\\").as_bytes());
    let title = terminal.title().unwrap();
    assert!(title.len() <= 1024);
    assert_eq!(title, "가".repeat(1024 / 3));
}

/// The engine answers the queries for the cursor position and the device
/// attributes, as xterm.js answers them, and no other query.
#[test]
fn the_engine_answers_the_cursor_and_the_device_queries() {
    let mut terminal = Terminal::new(80, 24);
    terminal.write(b"\x1b[5;10H");
    let replies = terminal.write(b"\x1b[6n\x1b[c\x1b[>c\x1b[5n\x1b]11;?\x07\x1b[?6n\x1b[?2004$p");
    assert_eq!(replies, b"\x1b[5;10R\x1b[?1;2c\x1b[>0;276;0c\x1b[?5;10R");
    assert!(terminal.write(b"text").is_empty());
}

/// The screen bytes end with the part of a sequence or a character that the
/// output did not complete. A string longer than 4 KiB becomes its start, so
/// that the terminal reads the rest as a string and not as text.
#[test]
fn the_screen_ends_with_the_part_that_is_not_complete() {
    let mut terminal = Terminal::new(80, 24);
    terminal.write(b"text\x1b[12;");
    assert!(terminal.screen().ends_with(b"\x1b[12;"));

    let mut terminal = Terminal::new(80, 24);
    terminal.write(&"가".as_bytes()[..2]);
    assert!(terminal.screen().ends_with(&"가".as_bytes()[..2]));

    let mut terminal = Terminal::new(80, 24);
    terminal.write(format!("\x1b]2;{}", "x".repeat(5000)).as_bytes());
    let screen = terminal.screen();
    assert!(
        screen.ends_with(b"\x1b]"),
        "{:?}",
        String::from_utf8_lossy(&screen[screen.len() - 20..])
    );
    terminal.write(b"\x07after");
    assert_eq!(terminal.title(), Some("x".repeat(1024).as_str()));
}

/// A size outside the limits takes the nearest limit.
#[test]
fn the_size_stays_in_the_limits() {
    let terminal = Terminal::new(1, 0);
    assert_eq!((terminal.columns(), terminal.rows()), (2, 1));
    let mut terminal = Terminal::new(80, 24);
    terminal.resize(1000, 1000);
    assert_eq!((terminal.columns(), terminal.rows()), (500, 200));
}
