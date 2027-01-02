//! The state of the screen of a terminal session: the engine reads the output
//! of the program, keeps the state that it makes, and makes the screen bytes
//! that draw the same state in a terminal that was reset to the same size.
//!
//! The terminal of the web UI is xterm.js, so the engine reads the output as
//! xterm.js 6.0.0 reads it, with the options of the web UI
//! (`docs/architecture.md`, "Screen state"). A terminal that gets the screen
//! bytes of a position and then the output after it shows the same as a
//! terminal that gets all the output, with these known limits:
//!
//! - a cell keeps at most 32 bytes of text;
//! - an empty cell keeps only its background color;
//! - after DECRC, the charset in use comes back as the charset of its G set;
//! - links (OSC 8) and images are not kept, but the text of a link keeps the
//!   dashed underline that xterm.js shows;
//! - the colors that OSC 4, 10, 11, and 12 set are not kept;
//! - a saved cursor on a line that left the screen bytes comes back on the
//!   first line;
//! - the title is cut to 1,024 bytes;
//! - with one row, the empty end of a line that wraps comes back as spaces;
//! - a REP prints at most as many characters as the terminal has columns, as
//!   the terminal of the web UI does.

mod buffer;
mod charsets;
mod emulator;
mod parser;
mod reflow;
mod screen;
mod width_table;

use buffer::{CellData, Line};
use emulator::Emulator;
use parser::Parser;

/// The most columns and rows of a terminal, and the fewest.
pub const COLUMNS: std::ops::RangeInclusive<u16> = 2..=500;
pub const ROWS: std::ops::RangeInclusive<u16> = 1..=200;

/// The most bytes of the screen bytes. The engine leaves out the oldest lines
/// of the scrollback to stay below it.
pub const SCREEN_LIMIT: usize = 32 * 1024 * 1024;

/// The state of the screen of one terminal.
#[derive(Clone, Debug)]
pub struct Terminal {
    parser: Parser,
    emulator: Emulator,
}

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Usage {
    pub bytes: usize,
    pub oldest: u64,
    pub first_bytes: usize,
    pub lines: usize,
}

impl Terminal {
    pub(crate) fn history(&self) -> Usage {
        let b = &self.emulator.normal;
        Usage {
            bytes: b.history_bytes,
            lines: b.ybase,
            oldest: b.lines.front().map_or(0, |l| l.age),
            first_bytes: b.first_bytes(),
        }
    }

    pub(crate) fn set_scrollback(&mut self, lines: usize) {
        let b = &mut self.emulator.normal;
        b.max_length = lines + self.emulator.rows;
        b.forget(b.ybase.saturating_sub(lines));
    }

    /// Remove only the oldest contiguous group, up to the next session's age.
    pub(crate) fn trim_history(&mut self, target: usize, floor: usize, until: u64) -> Usage {
        let b = &mut self.emulator.normal;
        while b.history_bytes > target
            && b.ybase != 0
            && b.lines[0].age <= until
            && b.history_bytes.saturating_sub(b.first_bytes()) >= floor
        {
            b.forget(1);
        }
        self.history()
    }

    /// A terminal of `columns` and `rows`, which [`COLUMNS`] and [`ROWS`]
    /// limit.
    pub fn new(columns: u16, rows: u16) -> Self {
        let (columns, rows) = clamp_size(columns, rows);
        Terminal {
            parser: Parser::new(),
            emulator: Emulator::new(columns, rows),
        }
    }

    pub fn columns(&self) -> u16 {
        self.emulator.columns as u16
    }

    pub fn rows(&self) -> u16 {
        self.emulator.rows as u16
    }

    /// Reads output of the program. Returns the answers that a terminal gives
    /// to the queries in it for the cursor position (CPR, DECXCPR) and for
    /// the device attributes (DA1, DA2), in their order. Each other query gets
    /// no answer from the engine.
    pub fn write(&mut self, output: &[u8]) -> Vec<u8> {
        self.emulator.queries.clear();
        self.parser.advance(&mut self.emulator, output);
        std::mem::take(&mut self.emulator.replies)
    }

    /// The bytes of each query in the output of the last [`Self::write`], in
    /// order: each request that xterm.js or its image add-on answers, such as
    /// the device attributes, the cursor position, or a color.
    pub fn queries(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.emulator.queries)
    }

    /// The last title that the program set with OSC 0 or OSC 2, cut to 1,024
    /// bytes, or none.
    pub fn title(&self) -> Option<&str> {
        self.emulator.title.as_deref()
    }

    /// The count of the titles that the program set, so that a reader can
    /// tell that the title changed.
    pub fn titles(&self) -> u64 {
        self.emulator.titles
    }

    /// One uninterrupted interval of bracketed paste mode.
    pub(crate) fn paste_epoch(&self) -> Option<u64> {
        self.emulator
            .modes
            .bracketed_paste
            .then_some(self.emulator.paste_epoch)
    }

    /// Returns false on the alternate screen, which a clear leaves alone.
    pub(crate) fn clear_buffer(&mut self) -> bool {
        self.emulator.clear_buffer()
    }

    /// Changes the size, which [`COLUMNS`] and [`ROWS`] limit, as xterm.js
    /// changes it: the long lines of the normal buffer wrap again at the new
    /// width.
    pub fn resize(&mut self, columns: u16, rows: u16) {
        let (columns, rows) = clamp_size(columns, rows);
        let emulator = &mut self.emulator;
        if columns == emulator.columns && rows == emulator.rows {
            return;
        }
        let (old_columns, old_rows) = (emulator.columns, emulator.rows);
        let scrollback = emulator.normal.max_length - old_rows;
        resize_buffer(
            &mut emulator.normal,
            old_columns,
            old_rows,
            columns,
            rows,
            scrollback,
        );
        resize_buffer(&mut emulator.alt, old_columns, old_rows, columns, rows, 0);
        emulator.columns = columns;
        emulator.rows = rows;
    }

    /// The screen bytes: bytes that draw this state in a terminal that was
    /// reset to [`Self::columns`] and [`Self::rows`], at most
    /// [`SCREEN_LIMIT`] bytes. They end with the part of an escape sequence or
    /// of a character that the output did not complete yet, so that the next
    /// output continues it.
    pub fn screen(&self) -> Vec<u8> {
        screen::screen(&self.emulator, &self.parser.pending(), SCREEN_LIMIT)
    }

    /// The screen bytes of the visible rows only, with no line of the
    /// scrollback: an overload snapshot for a client that fell behind
    /// (`docs/architecture/terminals.md`, "Attach, output, and input").
    pub fn snapshot(&self) -> Vec<u8> {
        screen::snapshot(&self.emulator, &self.parser.pending())
    }
}

fn clamp_size(columns: u16, rows: u16) -> (usize, usize) {
    (
        usize::from(columns.clamp(*COLUMNS.start(), *COLUMNS.end())),
        usize::from(rows.clamp(*ROWS.start(), *ROWS.end())),
    )
}

/// Changes the size of one buffer, as `resize` of the buffer of xterm.js does:
/// the rows come from the scrollback or go to it, the lines of the normal
/// buffer wrap again, and the cells of each line follow the columns.
fn resize_buffer(
    buffer: &mut buffer::Buffer,
    old_columns: usize,
    old_rows: usize,
    columns: usize,
    rows: usize,
    scrollback: usize,
) {
    let null = CellData::null(Default::default());
    let max_length = rows + scrollback;
    if max_length > buffer.max_length {
        buffer.max_length = max_length;
    }
    if !buffer.lines.is_empty() {
        if old_columns < columns {
            for line in buffer.lines.iter_mut() {
                line.resize(columns, &null);
            }
        }
        let mut add_to_y = 0;
        if old_rows < rows {
            for _ in old_rows..rows {
                if buffer.lines.len() < rows + buffer.ybase {
                    if buffer.ybase > 0
                        && buffer.lines.len() <= buffer.ybase + buffer.y + add_to_y + 1
                    {
                        buffer.ybase -= 1;
                        add_to_y += 1;
                    } else {
                        buffer.lines.push_back(Line::new(columns, &null, false));
                    }
                }
            }
        } else {
            for _ in rows..old_rows {
                if buffer.lines.len() > rows + buffer.ybase {
                    if buffer.lines.len() > buffer.ybase + buffer.y + 1 {
                        buffer.lines.pop_back();
                    } else {
                        buffer.ybase += 1;
                    }
                }
            }
        }
        if max_length < buffer.max_length {
            let trim = buffer.lines.len().saturating_sub(max_length);
            if trim > 0 {
                buffer.lines.drain(..trim);
                buffer.ybase = buffer.ybase.saturating_sub(trim);
                buffer.saved_y = buffer.saved_y.saturating_sub(trim);
            }
            buffer.max_length = max_length;
        }
        buffer.x = buffer.x.min(columns - 1);
        buffer.y = buffer.y.min(rows - 1) + add_to_y;
        buffer.saved_x = buffer.saved_x.min(columns - 1);
        buffer.scroll_top = 0;
    }
    buffer.scroll_bottom = rows - 1;
    if buffer.has_scrollback() {
        reflow::reflow(buffer, old_columns, columns, rows);
        if old_columns > columns {
            for line in buffer.lines.iter_mut() {
                line.resize(columns, &null);
            }
        }
    }
    buffer.repack();
    buffer.resize_tab_stops(columns);
}

#[cfg(test)]
mod history_tests {
    use super::*;

    #[test]
    fn an_extended_history_survives_reattach_resize_and_reset() {
        let mut term = Terminal::new(120, 3);
        term.set_scrollback(50_000);
        term.write(b"\x1bcfirst\r\n");
        for _ in 0..6000 {
            term.write(b"text\r\n");
        }
        assert_eq!(term.history().lines, 5999);
        assert!(term.history().bytes < 2 * 1024 * 1024);
        let screen = term.screen();
        assert!(screen.windows(5).any(|s| s == b"first"));
        term.resize(500, 3);
        assert!(term.history().bytes < 2 * 1024 * 1024);
        term.set_scrollback(500);
        assert_eq!(term.history().lines, 500);
        assert!(!term.screen().windows(5).any(|s| s == b"first"));
        term.write(b"\x1b[3J");
        assert_eq!(term.history().bytes, 0);
    }

    #[test]
    fn a_narrow_resize_keeps_only_the_tail_of_one_large_wrapped_group() {
        let mut term = Terminal::new(500, 2);
        term.set_scrollback(500);
        term.write(&vec![b'a'; 100_000]);
        term.write(b"xy\r\n");
        term.resize(2, 2);
        assert_eq!(term.history().lines, 500);
        assert!(term.screen().windows(2).any(|s| s == b"xy"));
        assert!(term.emulator.normal.lines.capacity() <= 2 * 502);
    }

    #[test]
    fn compact_history_restores_styles_widths_and_combined_text() {
        let mut term = Terminal::new(24, 3);
        term.write("\x1b[31mred\x1b[0m 한글 e\u{301}\x1b[44m\x1b[K\r\n".as_bytes());
        term.write(b"two\r\nthree\r\nfour\r\n");
        let before = term.screen();
        term.resize(24, 8);
        term.resize(24, 3);
        assert_eq!(term.screen(), before);
        let mut shown = Terminal::new(24, 3);
        shown.write(&before);
        assert_eq!(term.screen(), shown.screen());
    }
}
