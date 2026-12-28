//! The screen bytes: the bytes that draw the state of a terminal in a terminal
//! that was reset to the same size.
//!
//! The writer prints each line of the normal buffer from the oldest line of
//! the scrollback, so that the scrollback of the terminal fills as it filled.
//! A wrapped line wraps because the writer prints across the end of the line
//! above it, which is the only way to wrap a line in xterm.js. An empty cell
//! comes from ECH, which keeps the background color of the current
//! attributes. Then the writer draws the alternate buffer, puts the cursor in
//! place, and sets the modes, the attributes, and the title. The Kitty
//! keyboard flags of each screen come while that screen is in use.

use super::buffer::{
    Attr, BG_DIM, BG_HAS_EXTENDED, BG_ITALIC, BG_OVERLINE, BG_PROTECTED, Buffer, CM_MASK, CM_P16,
    CM_P256, CM_RGB, CellData, FG_BLINK, FG_BOLD, FG_INVERSE, FG_INVISIBLE, FG_STRIKETHROUGH,
    FG_UNDERLINE, Line, RGB_MASK,
};
use super::emulator::{Emulator, MouseEncoding, MouseProtocol, extract_width, wcwidth};

/// The background color of an empty cell, which is all that ECH keeps.
fn fill_of(cell: &CellData) -> u32 {
    cell.bg & (CM_MASK | RGB_MASK)
}

fn push_number(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(value.to_string().as_bytes());
}

/// Writes `;` and the SGR parameters of a color: `base` and `bright` are the
/// codes of the 16 colors, or none for the underline color, and `extended` is
/// 38, 48, or 58.
fn push_color(out: &mut Vec<u8>, color: u32, sixteen: Option<(u32, u32)>, extended: u32) {
    match color & CM_MASK {
        CM_P16 if sixteen.is_some() => {
            let (base, bright) = sixteen.unwrap_or_default();
            let index = color & 0xFF;
            out.push(b';');
            if index < 8 {
                push_number(out, base + index);
            } else {
                push_number(out, bright + (index & 7));
            }
        }
        CM_P16 | CM_P256 => {
            out.push(b';');
            push_number(out, extended);
            out.extend_from_slice(b";5;");
            push_number(out, color & 0xFF);
        }
        CM_RGB => {
            out.push(b';');
            push_number(out, extended);
            out.extend_from_slice(b";2;");
            push_number(out, (color >> 16) & 0xFF);
            out.push(b';');
            push_number(out, (color >> 8) & 0xFF);
            out.push(b';');
            push_number(out, color & 0xFF);
        }
        _ => {}
    }
}

/// The SGR sequence that sets exactly `attr`, from the default attributes,
/// and DECSCA for a protected cell.
fn push_attr(out: &mut Vec<u8>, attr: Attr) {
    out.extend_from_slice(b"\x1b[0");
    let flags = [
        (attr.fg & FG_BOLD, "1"),
        (attr.bg & BG_DIM, "2"),
        (attr.bg & BG_ITALIC, "3"),
        (attr.fg & FG_BLINK, "5"),
        (attr.fg & FG_INVERSE, "7"),
        (attr.fg & FG_INVISIBLE, "8"),
        (attr.fg & FG_STRIKETHROUGH, "9"),
        (attr.bg & BG_OVERLINE, "53"),
    ];
    for (set, code) in flags {
        if set != 0 {
            out.push(b';');
            out.extend_from_slice(code.as_bytes());
        }
    }
    // xterm.js shows an underline for the flag, and for an underline style
    // in the extended attributes, such as the style of a link.
    let style = if attr.bg & BG_HAS_EXTENDED != 0 {
        attr.underline_style()
    } else {
        0
    };
    if style != 0 {
        out.extend_from_slice(b";4:");
        push_number(out, style);
    } else if attr.fg & FG_UNDERLINE != 0 {
        out.extend_from_slice(b";4");
    }
    push_color(out, attr.fg, Some((30, 90)), 38);
    push_color(out, attr.bg, Some((40, 100)), 48);
    if attr.bg & BG_HAS_EXTENDED != 0 {
        push_color(out, attr.ext & (CM_MASK | RGB_MASK), None, 58);
    }
    out.push(b'm');
    if attr.bg & BG_PROTECTED != 0 {
        out.extend_from_slice(b"\x1b[1\"q");
    }
}

/// The writer of the screen bytes, with what it knows of the terminal that
/// reads them: the current attributes, and the column of the cursor.
struct Writer {
    out: Vec<u8>,
    pen: Attr,
    columns: usize,
    rows: usize,
    x: usize,
    /// The length of the output at the start of each line of the normal
    /// buffer.
    starts: Vec<usize>,
    limit: usize,
    discarded: usize,
}

impl Writer {
    fn csi(&mut self, text: &str) {
        self.out.extend_from_slice(b"\x1b[");
        self.out.extend_from_slice(text.as_bytes());
    }

    fn set_pen(&mut self, attr: Attr) {
        if self.pen != attr {
            push_attr(&mut self.out, attr);
            self.pen = attr;
        }
    }

    /// Sets the attributes again, which changes nothing but ends the join
    /// of a combining character with the cell before it.
    fn break_join(&mut self) {
        push_attr(&mut self.out, self.pen);
    }

    fn column(&mut self, x: usize) {
        if self.x != x {
            self.csi(&format!("{}G", x + 1));
            self.x = x.min(self.columns - 1);
        }
    }

    fn print_cell(&mut self, cell: &CellData) {
        self.set_pen(cell.attr());
        let text = cell.text();
        if text.chars().next().is_some_and(|c| wcwidth(c as u32) == 0) {
            self.break_join();
        }
        self.out.extend_from_slice(text.as_bytes());
        self.x += (cell.width() as usize).max(1);
    }

    /// Writes empty cells from `start` to `end` with their background
    /// colors, where the terminal has `fill`, with ECH.
    fn erase(&mut self, line: &Line, start: usize, end: usize, fill: u32) {
        let mut x = start;
        while x < end {
            let bg = fill_of(&line.cell(x));
            let mut run_end = x + 1;
            while run_end < end && fill_of(&line.cell(run_end)) == bg {
                run_end += 1;
            }
            if bg != fill {
                self.column(x);
                self.set_pen(Attr {
                    fg: 0,
                    bg,
                    ..Attr::default()
                });
                self.csi(&format!("{}X", run_end - x));
            }
            x = run_end;
        }
    }

    /// Writes the cells of `line` from `start`, the empty cells at its end
    /// included unless `keep_end`: then the caller wraps the line, and returns
    /// the column where its empty end starts.
    fn write_cells(&mut self, line: &Line, start: usize, fill: u32, keep_end: bool) -> usize {
        let columns = self.columns;
        let end = (0..columns)
            .rev()
            .find(|&x| line.has_content(x))
            .map_or(0, |x| (x + (line.width(x) as usize).max(1)).min(columns))
            .max(start);
        let mut x = start;
        while x < end {
            let cell = line.cell(x);
            if cell.has_content() {
                self.column(x);
                self.print_cell(&cell);
                x += (cell.width() as usize).max(1);
            } else if cell.width() == 0 {
                // The second half of a wide character.
                x += 1;
            } else {
                let mut run_end = x + 1;
                while run_end < end && !line.has_content(run_end) && line.width(run_end) != 0 {
                    run_end += 1;
                }
                self.erase(line, x, run_end, fill);
                x = run_end;
            }
        }
        if !keep_end {
            self.erase(line, end, columns, fill);
        }
        end
    }

    /// Goes to the next line, which does not continue this line.
    fn new_line(&mut self) {
        self.set_pen(Attr::default());
        self.out.extend_from_slice(b"\r\n");
        self.x = 0;
    }

    /// Wraps from `line`, whose empty end starts at `end`, into `next`, and
    /// returns the column after the first cell of `next`, and the background
    /// that a scroll of the wrap gives to the new line.
    fn wrap(&mut self, line: &Line, end: usize, next: &Line) -> (usize, u32) {
        let columns = self.columns;
        let first = next.cell(0);
        let early = end + 1 == columns && first.has_content() && first.width() == 2;
        if !early && end < columns {
            // Fill the empty end, so that the cursor reaches the end of the line.
            self.column(end);
            self.set_pen(Attr::default());
            self.out.extend(std::iter::repeat_n(b' ', columns - end));
            self.x = columns;
        }
        let after = if first.has_content() {
            self.print_cell(&first);
            (first.width() as usize).max(1)
        } else {
            self.set_pen(Attr::default());
            self.out.push(b' ');
            1
        };
        // The wrapped print made the new line with the background of the pen.
        let pen_fill = self.pen.bg & (CM_MASK | RGB_MASK);
        self.x = after;
        if self.rows >= 2 && end < columns {
            // Go up, and empty the end of the line above as it is.
            let early_fill = if early { pen_fill } else { u32::MAX };
            self.csi("A");
            self.x = usize::MAX;
            self.erase(line, end, columns, early_fill);
            self.csi("B");
            self.x = usize::MAX;
            self.column(after);
        }
        if !first.has_content() {
            self.column(0);
            self.erase(next, 0, 1, u32::MAX);
            self.column(after);
        }
        (after, pen_fill)
    }
}

/// What a writer needs to save the cursor of a buffer with DECSC.
struct Saved {
    x: usize,
    attr: Attr,
    charset: Option<char>,
}

impl Saved {
    fn of(buffer: &Buffer, columns: usize) -> Saved {
        Saved {
            x: buffer.saved_x.min(columns - 1),
            attr: Attr {
                fg: buffer.saved_attr.0,
                bg: buffer.saved_attr.1,
                ..Attr::default()
            },
            charset: buffer.saved_charset,
        }
    }

    /// Saves the cursor at `x` of the current line, and comes back to `back`.
    /// DECSC also saves the charset in use, so the charset G0 is the saved
    /// charset for a moment.
    fn save(&self, writer: &mut Writer, back: usize) {
        writer.column(self.x);
        writer.set_pen(self.attr);
        if let Some(designator) = self.charset {
            writer
                .out
                .extend_from_slice(format!("\x1b({designator}\x1b7\x1b(B").as_bytes());
        } else {
            writer.out.extend_from_slice(b"\x1b7");
        }
        writer.column(back);
    }
}

/// Writes the lines of a buffer from `skip`. A line that does not continue the
/// line above it starts with CR LF in the normal buffer, which scrolls, and
/// with CUP in the alternate buffer, which does not.
fn write_lines(
    writer: &mut Writer,
    buffer: &Buffer,
    skip: usize,
    scrolls: bool,
    saved: Option<(usize, &Saved)>,
) {
    let count = buffer.lines.len();
    let mut start = 0;
    let mut fill = 0;
    for index in skip..count {
        if scrolls {
            // If it cannot fit, keep counting bytes for the retry without
            // allocating the entire styled history as escape sequences.
            if writer.discarded != 0 || writer.out.len() > writer.limit {
                writer.discarded += writer.out.len();
                writer.out.clear();
            }
            writer.starts.push(writer.discarded + writer.out.len());
        }
        let line = &buffer.lines[index];
        let written = index - skip;
        let continues = line.wrapped && written > 0;
        if !continues {
            if written > 0 {
                if scrolls {
                    writer.new_line();
                } else {
                    writer.set_pen(Attr::default());
                    writer.csi(&format!("{};1H", written + 1));
                    writer.x = 0;
                }
            }
            start = 0;
            fill = 0;
        }
        if let Some((at, saved)) = saved
            && at == index
        {
            saved.save(writer, start);
        }
        let next = buffer.lines.get(index + 1).filter(|next| next.wrapped);
        let end = writer.write_cells(line, start, fill, next.is_some());
        if let Some(next) = next {
            let (after, pen_fill) = writer.wrap(line, end, next);
            start = after;
            // A line that the wrap scrolled in has the background of the pen.
            fill = if scrolls && written + 1 >= writer.rows {
                pen_fill
            } else {
                0
            };
        }
    }
}

/// Puts the cursor at `(x, y)` of the screen. A cursor after the last column
/// waits to wrap: the writer prints the last cell again to get there.
fn place_cursor(writer: &mut Writer, emulator: &Emulator, buffer: &Buffer) {
    let columns = writer.columns;
    let origin_top = if emulator.modes.origin {
        writer.out.extend_from_slice(b"\x1b[?6h");
        buffer.scroll_top
    } else {
        0
    };
    let row = buffer.y.saturating_sub(origin_top) + 1;
    let line = buffer.line(buffer.y);
    if buffer.x >= columns {
        let last = line.cell(columns - 1);
        if last.has_content() {
            writer.csi(&format!("{row};{columns}H"));
            writer.print_cell(&last);
            return;
        }
        if columns >= 2 && line.width(columns - 2) == 2 && line.has_content(columns - 2) {
            writer.csi(&format!("{row};{}H", columns - 1));
            writer.print_cell(&line.cell(columns - 2));
            return;
        }
    }
    writer.csi(&format!("{row};{}H", buffer.x.min(columns - 1) + 1));
}

/// Sets the tab stops of the buffer in use, when they are not the defaults.
fn set_tab_stops(writer: &mut Writer, buffer: &Buffer) {
    if buffer
        .tabs
        .iter()
        .enumerate()
        .all(|(x, &stop)| stop == (x % 8 == 0))
    {
        return;
    }
    writer.csi("3g");
    for (x, _) in buffer.tabs.iter().enumerate().filter(|(_, stop)| **stop) {
        writer.column(x);
        writer.out.extend_from_slice(b"\x1bH");
    }
}

/// Designates the charsets G0 to G3, and invokes the one in use.
fn push_charsets(out: &mut Vec<u8>, emulator: &Emulator) {
    for (level, designator) in emulator.charsets.iter().enumerate() {
        if let Some(designator) = designator {
            out.push(0x1B);
            out.push(b"()*+"[level]);
            out.extend_from_slice(designator.to_string().as_bytes());
        }
    }
    match emulator.glevel {
        1 => out.push(0x0E),
        2 => out.extend_from_slice(b"\x1bn"),
        3 => out.extend_from_slice(b"\x1bo"),
        _ => {}
    }
}

/// Prints the last printed character again, as the last thing before the
/// pending part: then a combining character in the next output joins it, as
/// it does in the terminal of the program. Each sequence ends that join.
fn print_last(writer: &mut Writer, emulator: &Emulator, buffer: &Buffer) {
    let width = extract_width(emulator.join);
    let columns = writer.columns;
    if emulator.join == 0 || emulator.modes.insert || width == 0 || buffer.x > columns {
        return;
    }
    let Some(x) = buffer.x.checked_sub(width) else {
        return;
    };
    let cell = buffer.line(buffer.y).cell(x);
    if !cell.has_content() || cell.attr() != emulator.cur.with_link_ext() {
        return;
    }
    let origin_top = if emulator.modes.origin {
        buffer.scroll_top
    } else {
        0
    };
    writer.csi(&format!(
        "{};{}H",
        buffer.y.saturating_sub(origin_top) + 1,
        x + 1
    ));
    writer.out.extend_from_slice(cell.text().as_bytes());
}

fn set_region(writer: &mut Writer, buffer: &Buffer) {
    if buffer.scroll_top != 0 || buffer.scroll_bottom != writer.rows - 1 {
        writer.csi(&format!(
            "{};{}r",
            buffer.scroll_top + 1,
            buffer.scroll_bottom + 1
        ));
    }
}

fn push_modes(out: &mut Vec<u8>, emulator: &Emulator) {
    let modes = &emulator.modes;
    let mut set = |on: bool, text: &str| {
        if on {
            out.extend_from_slice(text.as_bytes());
        }
    };
    set(modes.app_cursor, "\x1b[?1h");
    set(modes.app_keypad, "\x1b[?66h");
    set(modes.insert, "\x1b[4h");
    set(!modes.wraparound, "\x1b[?7l");
    set(modes.reverse_wraparound, "\x1b[?45h");
    set(modes.send_focus, "\x1b[?1004h");
    set(modes.bracketed_paste, "\x1b[?2004h");
    set(modes.synchronized, "\x1b[?2026h");
    set(modes.color_scheme_updates, "\x1b[?2031h");
    set(modes.win32_input, "\x1b[?9001h");
    set(modes.mouse_protocol == MouseProtocol::X10, "\x1b[?9h");
    set(modes.mouse_protocol == MouseProtocol::Vt200, "\x1b[?1000h");
    set(modes.mouse_protocol == MouseProtocol::Drag, "\x1b[?1002h");
    set(modes.mouse_protocol == MouseProtocol::Any, "\x1b[?1003h");
    set(modes.mouse_encoding == MouseEncoding::Sgr, "\x1b[?1006h");
    set(
        modes.mouse_encoding == MouseEncoding::SgrPixels,
        "\x1b[?1016h",
    );
    match (modes.cursor_shape, modes.cursor_shape_blink) {
        (Some(shape), Some(blink)) => {
            let code = if blink { shape } else { shape + 1 };
            out.extend_from_slice(format!("\x1b[{code} q").as_bytes());
        }
        (None, Some(blink)) => out.extend_from_slice(if blink { b"\x1b[7 q" } else { b"\x1b[8 q" }),
        _ => {}
    }
    // These three are options of xterm.js, which a reset of the terminal
    // keeps, so the screen bytes set them both ways.
    out.extend_from_slice(if emulator.convert_eol {
        b"\x1b[20h"
    } else {
        b"\x1b[20l"
    });
    out.extend_from_slice(if emulator.cursor_blink {
        b"\x1b[?12h"
    } else {
        b"\x1b[?12l"
    });
    out.extend_from_slice(if emulator.cursor_hidden {
        b"\x1b[?25l"
    } else {
        b"\x1b[?25h"
    });
}

/// Takes the Kitty keyboard flags of the screen in use from `from` to `flags`
/// over `stack`: a set for the oldest level, and a push for each level above
/// it.
fn push_kitty_stack(out: &mut Vec<u8>, from: i32, stack: &[i32], flags: i32) {
    let mut levels = stack.iter().copied().chain([flags]);
    let first = levels.next().unwrap_or(flags);
    if first != from {
        out.extend_from_slice(format!("\x1b[={first}u").as_bytes());
    }
    for level in levels {
        out.extend_from_slice(format!("\x1b[>{level}u").as_bytes());
    }
}

/// The Kitty keyboard flags of the normal screen, while the normal screen is
/// in use: its stack and its flags, and the saved flags of each screen that a
/// switch reads. xterm.js swaps the flags at each switch, also to the screen
/// in use, so a second switch reads a saved value. A saved value that is not
/// 0 needs a switch there and back, which changes no cell and no cursor.
fn push_kitty_normal(out: &mut Vec<u8>, emulator: &Emulator) {
    let kitty = &emulator.kitty;
    if emulator.alt_active {
        push_kitty_stack(out, 0, &kitty.main_stack, kitty.main_flags);
        if kitty.alt_flags != 0 {
            out.extend_from_slice(b"\x1b[?1047h");
            push_kitty_stack(out, 0, &[], kitty.alt_flags);
            out.extend_from_slice(b"\x1b[?1047l");
        }
        return;
    }
    let mut from = 0;
    if kitty.main_flags != 0 || kitty.alt_flags != 0 || !kitty.alt_stack.is_empty() {
        push_kitty_stack(out, from, &[], kitty.main_flags);
        from = kitty.main_flags;
        out.extend_from_slice(b"\x1b[?1047h");
        push_kitty_stack(out, 0, &kitty.alt_stack, kitty.alt_flags);
        out.extend_from_slice(b"\x1b[?1047l");
    }
    push_kitty_stack(out, from, &kitty.main_stack, kitty.flags);
}

/// The Kitty keyboard flags of the alternate screen, after the switch to it,
/// which gave it its saved flags.
fn push_kitty_alternate(out: &mut Vec<u8>, emulator: &Emulator) {
    let kitty = &emulator.kitty;
    push_kitty_stack(out, kitty.alt_flags, &kitty.alt_stack, kitty.flags);
}

/// The screen bytes of `emulator`, with the oldest `skip` lines of the
/// scrollback left out, then `pending`, and the length of the output at the
/// start of each line of the normal buffer. Above the limit the byte
/// count and offsets still describe all rows but the bytes are incomplete.
fn write(
    emulator: &Emulator,
    pending: &[u8],
    skip: usize,
    limit: usize,
) -> (Vec<u8>, Vec<usize>, usize) {
    let columns = emulator.columns;
    let rows = emulator.rows;
    let mut writer = Writer {
        out: Vec::new(),
        pen: Attr::default(),
        columns,
        rows,
        x: 0,
        starts: Vec::new(),
        limit,
        discarded: 0,
    };

    let normal = &emulator.normal;
    let saved = Saved::of(normal, columns);
    let saved_at = normal.saved_y.clamp(skip, normal.lines.len() - 1);
    write_lines(&mut writer, normal, skip, true, Some((saved_at, &saved)));
    set_tab_stops(&mut writer, normal);
    set_region(&mut writer, normal);
    push_kitty_normal(&mut writer.out, emulator);

    if emulator.alt_active {
        let alt = &emulator.alt;
        writer.set_pen(Attr::default());
        writer.out.extend_from_slice(b"\x1b[?1047h\x1b[H");
        writer.x = 0;
        write_lines(&mut writer, alt, 0, false, None);
        set_tab_stops(&mut writer, alt);
        let saved = Saved::of(alt, columns);
        writer.csi(&format!("{};1H", alt.saved_y.min(rows - 1) + 1));
        writer.x = 0;
        saved.save(&mut writer, 0);
        set_region(&mut writer, alt);
        push_kitty_alternate(&mut writer.out, emulator);
    }

    let buffer = emulator.buffer();
    place_cursor(&mut writer, emulator, buffer);
    push_modes(&mut writer.out, emulator);
    // The attributes last: the pen of the writer becomes the pen of the program.
    push_attr(&mut writer.out, emulator.cur);
    if emulator.cur.bg & BG_HAS_EXTENDED == 0 && emulator.cur.ext & (CM_MASK | RGB_MASK) != 0 {
        // An underline color with no underline style stays in xterm.js, for
        // the next underline.
        let mut color = Vec::new();
        push_color(
            &mut color,
            emulator.cur.ext & (CM_MASK | RGB_MASK),
            None,
            58,
        );
        writer.out.extend_from_slice(b"\x1b[");
        writer.out.extend_from_slice(&color[1..]);
        writer.out.push(b'm');
    }
    push_charsets(&mut writer.out, emulator);
    if let Some(title) = &emulator.title {
        writer.out.extend_from_slice(b"\x1b]2;");
        writer.out.extend_from_slice(title.as_bytes());
        writer.out.push(0x07);
    }
    print_last(&mut writer, emulator, buffer);
    writer.out.extend_from_slice(pending);
    let bytes = writer.discarded + writer.out.len();
    (writer.out, writer.starts, bytes)
}

/// The screen bytes with no line of the scrollback.
pub(super) fn snapshot(emulator: &Emulator, pending: &[u8]) -> Vec<u8> {
    write(emulator, pending, emulator.normal.ybase, usize::MAX).0
}

/// The screen bytes, at most `limit` bytes: the writer leaves out the oldest
/// lines of the scrollback until they fit. The bytes of the lines that it
/// leaves out are about the bytes that the output loses, so one more write is
/// usually enough.
pub(super) fn screen(emulator: &Emulator, pending: &[u8], limit: usize) -> Vec<u8> {
    let most = emulator.normal.ybase;
    let (out, starts, bytes) = write(
        emulator,
        pending,
        0,
        if most == 0 { usize::MAX } else { limit },
    );
    if bytes <= limit || most == 0 {
        return out;
    }
    drop(out);
    let mut skip = starts
        .iter()
        .take(most + 1)
        .position(|&start| bytes - start <= limit)
        .unwrap_or(most);
    loop {
        let (out, _, bytes) = write(
            emulator,
            pending,
            skip,
            if skip == most { usize::MAX } else { limit },
        );
        if bytes <= limit || skip >= most {
            return out;
        }
        skip = (skip + (skip / 8).max(1)).min(most);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::parser::Perform;

    fn print(emulator: &mut Emulator, text: &str) {
        let codes: Vec<u32> = text.chars().map(|c| c as u32).collect();
        emulator.print(&codes);
    }

    /// Screen bytes over the limit leave out the oldest lines of the
    /// scrollback, and keep the newest lines.
    #[test]
    fn a_large_scrollback_loses_its_oldest_lines() {
        let mut emulator = Emulator::new(20, 4);
        for i in 0..200 {
            print(&mut emulator, &format!("line {i:03}"));
            emulator.execute(0x0D);
            emulator.execute(0x0A);
        }
        let all = screen(&emulator, b"", usize::MAX);
        let cut = screen(&emulator, b"", 1000);
        assert!(all.len() > 1000);
        assert!(cut.len() <= 1000, "{} bytes", cut.len());
        let text = String::from_utf8_lossy(&cut);
        assert!(text.contains("line 199"));
        assert!(!text.contains("line 000"));
    }
}
