//! The limits of the state of a terminal, and its answers to the queries of a
//! program (`docs/architecture.md`, "Screen state"). `tests/screens.rs` and
//! its Vitest test compare the state itself with xterm.js.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use vvorkflow_engine::terminal::{SCREEN_LIMIT, Terminal};

/// Counts the bytes that each thread holds, and the most that it held.
struct Counting;

thread_local! {
    static HELD: Cell<isize> = const { Cell::new(0) };
    static MOST: Cell<isize> = const { Cell::new(0) };
}

fn count(change: isize) {
    let _ = HELD.try_with(|held| {
        held.set(held.get() + change);
        let _ = MOST.try_with(|most| most.set(most.get().max(held.get())));
    });
}

// SAFETY: each call passes its arguments to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let block = unsafe { System.alloc(layout) };
        if !block.is_null() {
            count(layout.size() as isize);
        }
        block
    }

    unsafe fn dealloc(&self, block: *mut u8, layout: Layout) {
        unsafe { System.dealloc(block, layout) };
        count(-(layout.size() as isize));
    }

    unsafe fn realloc(&self, block: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        let moved = unsafe { System.realloc(block, layout, size) };
        if !moved.is_null() {
            count(size as isize - layout.size() as isize);
        }
        moved
    }
}

#[global_allocator]
static COUNTING: Counting = Counting;

/// The bytes that `f` allocates on this thread and frees again before it
/// returns, at the most, and the bytes that it keeps.
fn allocations(f: impl FnOnce()) -> (usize, usize) {
    let before = HELD.with(Cell::get);
    MOST.with(|most| most.set(before));
    f();
    let after = HELD.with(Cell::get);
    let most = MOST.with(Cell::get);
    (
        (most - before.max(after)) as usize,
        (after - before).max(0) as usize,
    )
}

/// The two screens of the largest size, with each style on each cell, the
/// most text in each cell, and full Kitty keyboard stacks of the largest
/// flags, fit in the screen bytes.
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
    let pushes = "\x1b[>2147483647u".repeat(20);
    terminal.write(screen.as_bytes());
    terminal.write(pushes.as_bytes());
    terminal.write(b"\x1b[?1049h");
    terminal.write(screen.as_bytes());
    terminal.write(pushes.as_bytes());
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

/// REP repeats the character before it as printing it again does, as
/// xterm.js does, up to one line of characters: a larger count prints as many
/// characters as the terminal has columns (`docs/architecture/terminals.md`,
/// "Screen state").
#[test]
fn a_repeat_prints_the_character_again_up_to_one_line() {
    for (columns, rows) in [(80u16, 3u16), (79, 3)] {
        for text in ["a", "가", "a\u{20D0}\u{0301}"] {
            for mode in ["", "\x1b[?7l"] {
                for n in [1, 7, 78, 79, 80, 81, 1000, 2_147_483_647] {
                    // A sequence after the characters ends the preceding
                    // character in both, which the screen bytes keep.
                    let mut repeated = Terminal::new(columns, rows);
                    repeated.write(format!("{mode}{text}\x1b[{n}b\x1b[m").as_bytes());
                    let copies = n.min(usize::from(columns)) + 1;
                    let mut printed = Terminal::new(columns, rows);
                    printed.write(format!("{mode}{}\x1b[m", text.repeat(copies)).as_bytes());
                    let case = format!("{columns}x{rows} {text:?} {mode:?} {n}");
                    assert_eq!(repeated.screen(), printed.screen(), "{case}");
                }
            }
        }
    }
}

/// The largest repeat of a cell with many characters allocates no copy of the
/// characters that it prints, which the engine would hold under the lock of
/// the session.
#[test]
fn a_repeat_allocates_no_copy_of_its_characters() {
    let mut terminal = Terminal::new(80, 24);
    // A base and 15 combining characters: 31 bytes, 16 characters.
    terminal.write(format!("a{}", "\u{0301}".repeat(15)).as_bytes());
    let (freed, _) = allocations(|| {
        terminal.write(b"\x1b[2147483647b");
    });
    assert!(freed < 64 * 1024, "{freed} bytes");
}

/// The screen bytes set the keyboard modes of the program again: the win32
/// input mode (DECSET 9001), and the Kitty keyboard flags with the stack of
/// each screen. So a terminal that takes them sends the same keys after an
/// attach, after a new connection, and when it shows again after
/// `session.hide`.
#[test]
fn the_screen_bytes_set_the_keyboard_modes_again() {
    let mut terminal = Terminal::new(80, 24);
    terminal.write(b"\x1b[?9001h\x1b[>1u\x1b[>5u\x1b[?1049h\x1b[>3u");
    let screen = String::from_utf8_lossy(&terminal.screen()).into_owned();
    assert!(screen.contains("\x1b[?9001h"), "{screen:?}");
    // The stack of the normal screen before the alternate screen, and the
    // stack of the alternate screen after it.
    let normal = screen.find("\x1b[>1u\x1b[>5u").expect("the normal stack");
    let alternate = screen.find("\x1b[?1047h").expect("the alternate screen");
    assert!(normal < alternate, "{screen:?}");
    assert!(screen[alternate..].contains("\x1b[>3u"), "{screen:?}");
    // A pop after the restore gives the flags under the top, as without it.
    let after = b"\x1b[<u\x1b[?1049l\x1b[<u";
    let restored = restored(&terminal, after);
    terminal.write(after);
    assert_eq!(restored, terminal.screen());
}

/// The screen bytes of a terminal, and a terminal that gets them and then
/// `after`, as the web UI does when it attaches.
fn restored(terminal: &Terminal, after: &[u8]) -> Vec<u8> {
    let mut restored = Terminal::new(terminal.columns(), terminal.rows());
    restored.write(&terminal.screen());
    restored.write(after);
    restored.screen()
}

/// The parser keeps at most 4 bytes of the prefix and the intermediates of a
/// sequence. xterm.js runs no sequence with more than 3 of them, so a longer
/// one does nothing in either, and the screen bytes stay in their limit.
#[test]
fn a_sequence_with_many_intermediates_keeps_few_of_them() {
    let mut terminal = Terminal::new(80, 24);
    terminal.write(b"\x1b[?");
    // 40 MiB in reads of 64 KiB, as the engine reads the pseudo-terminal.
    let chunk = vec![b'$'; 64 * 1024];
    let (_, kept) = allocations(|| {
        for _ in 0..640 {
            terminal.write(&chunk);
        }
    });
    assert!(kept < 1024 * 1024, "{kept} bytes");
    let screen = terminal.screen();
    assert!(screen.len() < 64 * 1024, "{} bytes", screen.len());
    assert!(screen.ends_with(b"\x1b[?$$$"));
    let mut plain = Terminal::new(80, 24);
    plain.write(b"text");
    assert_eq!(restored(&terminal, b"ptext"), plain.screen());
    terminal.write(b"ptext");
    assert_eq!(terminal.screen(), plain.screen());
}

/// The part of a sequence at the end of the screen bytes has at most 4 KiB,
/// also for a string of characters of 3 bytes that the parser ignores, and a
/// terminal reads the rest of the string as a string.
#[test]
fn the_part_that_is_not_complete_has_at_most_4_kib() {
    let empty = Terminal::new(80, 24).screen().len();
    let mut terminal = Terminal::new(80, 24);
    terminal.write(format!("\x1bP<<{}", "가".repeat(5000)).as_bytes());
    let part = terminal.screen().len() - empty;
    assert!(part <= 4096, "{part} bytes");
    let mut plain = Terminal::new(80, 24);
    plain.write(b"text");
    assert_eq!(
        restored(&terminal, "가\x1b\\text".as_bytes()),
        plain.screen()
    );
}
