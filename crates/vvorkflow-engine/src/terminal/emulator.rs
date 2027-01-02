//! What each sequence does to the state of a terminal, as the `InputHandler`
//! of xterm.js 6.0.0 does it (MIT License, Copyright (c) 2014-2018 The
//! xterm.js authors), with the options of the terminal of the web UI: the
//! terminal name `xterm`, the scrollback of 5,000 lines, no window options, and
//! the character widths of Unicode 11. It also keeps the keyboard modes of
//! xterm.js 6.1 as its options `vtExtensions.win32InputMode` and
//! `vtExtensions.kittyKeyboard` keep them; a terminal without these options
//! ignores their sequences.

use super::buffer::{
    Attr, BG_DIM, BG_ITALIC, BG_OVERLINE, BG_PROTECTED, Buffer, CM_MASK, CM_P16, CM_P256, CM_RGB,
    CellData, FG_BLINK, FG_BOLD, FG_INVERSE, FG_INVISIBLE, FG_STRIKETHROUGH, FG_UNDERLINE, Line,
    RGB_MASK, WIDTH_SHIFT,
};
use super::charsets::charset;
use super::parser::{Osc, Params, Perform};
use super::width_table::{BMP_COMBINING, BMP_WIDE, HIGH_COMBINING, HIGH_WIDE};

/// The lines of the scrollback of the normal buffer.
pub(super) const SCROLLBACK: usize = 5000;

/// The most characters that one REP prints, in lines of the terminal: a REP
/// with a larger count prints this many, a known limit
/// (`docs/architecture/terminals.md`, "Screen state"). The terminal of the web
/// UI has the same limit (`apps/desktop/src/shared/ui/terminal-repeat.ts`).
const REPEAT_LINES: usize = 1;

/// The most entries of each stack of the Kitty keyboard flags: a push to a
/// full stack removes its oldest entry, as in xterm.js.
const KITTY_STACK: usize = 16;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum MouseProtocol {
    #[default]
    None,
    X10,
    Vt200,
    Drag,
    Any,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum MouseEncoding {
    #[default]
    Default,
    Sgr,
    SgrPixels,
}

/// The modes of the terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Modes {
    pub insert: bool,
    pub app_cursor: bool,
    pub app_keypad: bool,
    pub origin: bool,
    pub wraparound: bool,
    pub reverse_wraparound: bool,
    pub send_focus: bool,
    pub bracketed_paste: bool,
    pub synchronized: bool,
    /// The terminal tells the program each change of the color scheme
    /// (DECSET 2031).
    pub color_scheme_updates: bool,
    /// The terminal sends each key as a win32 input record (DECSET 9001),
    /// which ConPTY sets.
    pub win32_input: bool,
    /// The shape of the cursor (DECSCUSR): 1 block, 3 underline, 5 bar.
    pub cursor_shape: Option<u8>,
    pub cursor_shape_blink: Option<bool>,
    pub mouse_protocol: MouseProtocol,
    pub mouse_encoding: MouseEncoding,
}

impl Default for Modes {
    fn default() -> Self {
        Modes {
            insert: false,
            app_cursor: false,
            app_keypad: false,
            origin: false,
            wraparound: true,
            reverse_wraparound: false,
            send_focus: false,
            color_scheme_updates: false,
            win32_input: false,
            bracketed_paste: false,
            synchronized: false,
            cursor_shape: None,
            cursor_shape_blink: None,
            mouse_protocol: MouseProtocol::None,
            mouse_encoding: MouseEncoding::Default,
        }
    }
}

/// The Kitty keyboard flags of the program, as xterm.js keeps them: the flags
/// in use, the flags that each screen saves while the other screen is in use,
/// and a stack for each screen.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Kitty {
    pub flags: i32,
    /// The flags of the normal screen, which the switch to the alternate
    /// screen saves.
    pub main_flags: i32,
    /// The flags of the alternate screen, which the switch to the normal
    /// screen saves.
    pub alt_flags: i32,
    pub main_stack: Vec<i32>,
    pub alt_stack: Vec<i32>,
}

impl Kitty {
    /// A switch to the alternate screen. xterm.js swaps the flags at each
    /// switch, also when the screen is in use already.
    fn enter_alt(&mut self) {
        self.main_flags = self.flags;
        self.flags = self.alt_flags;
    }

    /// A switch to the normal screen, also when it is in use already.
    fn leave_alt(&mut self) {
        self.alt_flags = self.flags;
        self.flags = self.main_flags;
    }
}

/// The state that the output of a program makes.
#[derive(Clone, Debug)]
pub(super) struct Emulator {
    pub columns: usize,
    pub rows: usize,
    pub normal: Buffer,
    pub alt: Buffer,
    pub alt_active: bool,
    pub cur: Attr,
    pub modes: Modes,
    /// A paste that spans a mode change must not reach the next program.
    pub paste_epoch: u64,
    pub kitty: Kitty,
    /// These three are options of xterm.js, which a full reset keeps.
    pub convert_eol: bool,
    pub cursor_blink: bool,
    pub cursor_hidden: bool,
    /// The designators of the charsets G0 to G3, and the one in use.
    pub charsets: [Option<char>; 4],
    pub glevel: usize,
    pub charset: Option<char>,
    pub title: Option<String>,
    /// The count of the titles that the program set.
    pub titles: u64,
    /// The width and the join of the last printed character.
    pub join: u32,
    /// The answers to the queries of the program.
    pub replies: Vec<u8>,
    /// The bytes of each query of the output, in order: each request that
    /// xterm.js or its image add-on answers.
    pub queries: Vec<u8>,
    /// The CSI or OSC that the emulator dispatched last is a query.
    queried: bool,
}

fn in_ranges(code: u32, ranges: &[(u32, u32)]) -> bool {
    ranges
        .binary_search_by(|&(start, end)| {
            if end < code {
                std::cmp::Ordering::Less
            } else if start > code {
                std::cmp::Ordering::Greater
            } else {
                std::cmp::Ordering::Equal
            }
        })
        .is_ok()
}

/// The width of a code point in Unicode 11.
pub(super) fn wcwidth(code: u32) -> u32 {
    if code < 32 {
        return 0;
    }
    if code < 127 {
        return 1;
    }
    if code < 0x1_0000 {
        if in_ranges(code, BMP_WIDE) {
            return 2;
        }
        if code < 0xA0 || in_ranges(code, BMP_COMBINING) {
            return 0;
        }
        return 1;
    }
    if in_ranges(code, HIGH_COMBINING) {
        return 0;
    }
    if in_ranges(code, HIGH_WIDE) {
        return 2;
    }
    1
}

/// The width of a code point after `preceding`, and whether it joins the
/// cell of `preceding`, packed as `charProperties` of xterm.js packs them.
fn char_properties(code: u32, preceding: u32) -> u32 {
    let mut width = wcwidth(code);
    let mut join = width == 0 && preceding != 0;
    if join {
        let old = (preceding >> 1) & 3;
        if old == 0 {
            join = false;
        } else if old > width {
            width = old;
        }
    }
    (width << 1) | u32::from(join)
}

pub(super) fn extract_width(properties: u32) -> usize {
    ((properties >> 1) & 3) as usize
}

impl Emulator {
    /// Keep the cursor line and its cells. The first line has no preceding
    /// line to wrap from. Leave the modes and parser state in place.
    pub(super) fn clear_buffer(&mut self) -> bool {
        if self.alt_active {
            return false;
        }
        let normal = &mut self.normal;
        let current = normal.ybase + normal.y;
        // The saved row counts from the start of the scrollback.
        normal.saved_y = normal.saved_y.saturating_sub(current).min(self.rows - 1);
        normal.lines.swap(0, current);
        normal.lines.truncate(1);
        normal.lines[0].wrapped = false;
        normal.ybase = 0;
        normal.history_bytes = 0;
        normal.lines.shrink_to(self.rows);
        normal.y = 0;
        let blank = CellData::null(Attr::default());
        normal
            .lines
            .resize_with(self.rows, || Line::new(self.columns, &blank, false));
        true
    }

    pub fn new(columns: usize, rows: usize) -> Self {
        let mut normal = Buffer::new(columns, rows, SCROLLBACK);
        normal.fill_viewport_rows(columns, rows, Attr::default());
        Emulator {
            columns,
            rows,
            normal,
            alt: Buffer::new(columns, rows, 0),
            alt_active: false,
            cur: Attr::default(),
            modes: Modes::default(),
            paste_epoch: 0,
            kitty: Kitty::default(),
            convert_eol: false,
            cursor_blink: false,
            cursor_hidden: false,
            charsets: [None; 4],
            glevel: 0,
            charset: None,
            title: None,
            titles: 0,
            join: 0,
            replies: Vec::new(),
            queries: Vec::new(),
            queried: false,
        }
    }

    pub fn buffer(&self) -> &Buffer {
        if self.alt_active {
            &self.alt
        } else {
            &self.normal
        }
    }

    fn buffer_mut(&mut self) -> &mut Buffer {
        if self.alt_active {
            &mut self.alt
        } else {
            &mut self.normal
        }
    }

    /// The attributes of an erased cell: the background color of the current
    /// attributes, and nothing else.
    fn erase_attr(&self) -> Attr {
        Attr {
            fg: 0,
            bg: self.cur.bg & (CM_MASK | RGB_MASK),
            ext: 0,
            link: false,
        }
    }

    fn blank_line(&self, attr: Attr, wrapped: bool) -> Line {
        Line::new(self.columns, &CellData::null(attr), wrapped)
    }

    // The cursor.

    fn restrict_cursor(&mut self, max_column: usize) {
        let rows = self.rows;
        let origin = self.modes.origin;
        let buffer = self.buffer_mut();
        buffer.x = buffer.x.min(max_column);
        buffer.y = if origin {
            buffer.y.max(buffer.scroll_top).min(buffer.scroll_bottom)
        } else {
            buffer.y.min(rows - 1)
        };
    }

    fn set_cursor(&mut self, x: isize, y: isize) {
        let origin = self.modes.origin;
        let buffer = self.buffer_mut();
        let top = if origin {
            buffer.scroll_top as isize
        } else {
            0
        };
        buffer.x = x.max(0) as usize;
        buffer.y = (top + y).max(0) as usize;
        self.restrict_cursor(self.columns - 1);
    }

    /// Moves the cursor. As in xterm.js, the row that it gives to
    /// [`Self::set_cursor`] is from the top of the screen, also in origin mode.
    fn move_cursor(&mut self, dx: isize, dy: isize) {
        self.restrict_cursor(self.columns - 1);
        let buffer = self.buffer();
        let (x, y) = (buffer.x as isize, buffer.y as isize);
        self.set_cursor(x + dx, y + dy);
    }

    // Printing.

    /// Prints the characters of `data`, as one `print` of xterm.js.
    fn print_codes(&mut self, data: impl IntoIterator<Item = u32>) {
        let mut data = data.into_iter().peekable();
        let printed = data.peek().is_some();
        let columns = self.columns;
        let wraparound = self.modes.wraparound;
        let insert = self.modes.insert;
        let cur = self.cur;
        let replacements = self.charset.and_then(charset);

        let row = self.buffer().ybase + self.buffer().y;
        {
            let buffer = self.buffer_mut();
            let x = buffer.x;
            if x > 0 && printed && buffer.lines[row].width(x - 1) == 2 {
                buffer.lines[row].set_cell_from_codepoint(x - 1, 0, 1, cur);
            }
        }

        let mut join = self.join;
        let mut row = row;
        for raw in data {
            let mut code = raw;
            if code < 127
                && let Some(table) = replacements
                && let Some(&(_, c)) = table.iter().find(|&&(from, _)| u32::from(from) == code)
            {
                code = c as u32;
            }
            let properties = char_properties(code, join);
            let mut width = extract_width(properties);
            let should_join = properties & 1 != 0;
            let old_width = if should_join { extract_width(join) } else { 0 };
            join = properties;

            if self.buffer().x + width - old_width > columns {
                if wraparound {
                    let mut old_row = Some(row);
                    let mut old_column = self.buffer().x - old_width;
                    let scroll_bottom = self.buffer().scroll_bottom;
                    {
                        let buffer = self.buffer_mut();
                        buffer.x = old_width;
                        buffer.y += 1;
                    }
                    if self.buffer().y == scroll_bottom + 1 {
                        self.buffer_mut().y -= 1;
                        if self.scroll(self.erase_attr(), true) {
                            old_row = row.checked_sub(1);
                        }
                    } else {
                        let rows = self.rows;
                        let buffer = self.buffer_mut();
                        if buffer.y >= rows {
                            buffer.y = rows - 1;
                        }
                        let index = buffer.ybase + buffer.y;
                        buffer.lines[index].wrapped = true;
                    }
                    let buffer = self.buffer_mut();
                    row = buffer.ybase + buffer.y;
                    if let Some(old_row) = old_row {
                        if old_width > 0 {
                            let source = buffer.lines[old_row].clone();
                            buffer.lines[row].copy_cells_from(&source, old_column, 0, old_width);
                        }
                        // With one row, a wide character can move from the
                        // line that just entered history onto the new row.
                        let line = &mut buffer.lines[old_row];
                        let in_history = old_row < buffer.ybase && old_column < columns;
                        if in_history {
                            buffer.history_bytes -= line.bytes();
                        }
                        while old_column < columns {
                            line.set_cell_from_codepoint(old_column, 0, 1, cur);
                            old_column += 1;
                        }
                        if in_history {
                            line.pack();
                            buffer.history_bytes += line.bytes();
                        }
                    }
                } else {
                    self.buffer_mut().x = columns - 1;
                    if width == 2 {
                        continue;
                    }
                }
            }

            let buffer = self.buffer_mut();
            if should_join && buffer.x > 0 {
                let x = buffer.x;
                let line = &mut buffer.lines[row];
                let offset = if line.width(x - 1) != 0 { 1 } else { 2 };
                line.add_codepoint_to_cell(x.saturating_sub(offset), code, width as u32);
                for _ in 0..width.saturating_sub(old_width) {
                    let x = buffer.x;
                    buffer.lines[row].set_cell_from_codepoint(x, 0, 0, cur);
                    buffer.x += 1;
                }
                continue;
            }

            if insert {
                let x = buffer.x;
                let line = &mut buffer.lines[row];
                line.insert_cells(x, width - old_width, &CellData::null(cur));
                if line.width(columns - 1) == 2 {
                    line.set_cell_from_codepoint(columns - 1, 0, 1, cur);
                }
            }

            let x = buffer.x;
            buffer.lines[row].set_cell_from_codepoint(x, code, width as u32, cur);
            buffer.x += 1;
            if width > 0 {
                while width > 1 {
                    width -= 1;
                    let x = buffer.x;
                    buffer.lines[row].set_cell_from_codepoint(x, 0, 0, cur);
                    buffer.x += 1;
                }
            }
        }
        self.join = join;

        let buffer = self.buffer_mut();
        let x = buffer.x;
        if x < columns
            && printed
            && buffer.lines[row].width(x) == 0
            && !buffer.lines[row].has_content(x)
        {
            buffer.lines[row].set_cell_from_codepoint(x, 0, 1, cur);
        }
    }

    /// Scrolls the scroll region up by one line, as `scroll` of the buffer
    /// service of xterm.js does. The first line goes to the scrollback when the
    /// region starts at the top.
    ///
    /// Returns true when the line at the bottom of the region moved up by one
    /// index: the region starts below the top, or a full buffer dropped its
    /// first line.
    fn scroll(&mut self, erase: Attr, wrapped: bool) -> bool {
        let line = self.blank_line(erase, wrapped);
        let buffer = self.buffer_mut();
        let top_row = buffer.ybase + buffer.scroll_top;
        let bottom_row = buffer.ybase + buffer.scroll_bottom;
        if buffer.scroll_top == 0 {
            let will_trim = buffer.is_full();
            buffer.remember(will_trim);
            if bottom_row + 1 == buffer.lines.len() {
                if will_trim {
                    buffer.lines.pop_front();
                }
                buffer.lines.push_back(line);
            } else {
                buffer.insert_line(bottom_row + 1, line);
            }
            if !will_trim {
                buffer.ybase += 1;
            }
            will_trim
        } else {
            buffer.lines.remove(top_row);
            buffer.lines.insert(bottom_row, line);
            true
        }
    }

    // The controls.

    fn line_feed(&mut self) {
        let convert_eol = self.convert_eol;
        let rows = self.rows;
        let columns = self.columns;
        if convert_eol {
            self.buffer_mut().x = 0;
        }
        self.buffer_mut().y += 1;
        let buffer = self.buffer();
        if buffer.y == buffer.scroll_bottom + 1 {
            self.buffer_mut().y -= 1;
            self.scroll(self.erase_attr(), false);
        } else if buffer.y >= rows {
            self.buffer_mut().y = rows - 1;
        } else {
            let buffer = self.buffer_mut();
            let index = buffer.ybase + buffer.y;
            buffer.lines[index].wrapped = false;
        }
        let buffer = self.buffer_mut();
        if buffer.x >= columns {
            buffer.x -= 1;
        }
    }

    fn backspace(&mut self) {
        let columns = self.columns;
        if !self.modes.reverse_wraparound {
            self.restrict_cursor(columns - 1);
            let buffer = self.buffer_mut();
            if buffer.x > 0 {
                buffer.x -= 1;
            }
            return;
        }
        self.restrict_cursor(columns);
        let buffer = self.buffer_mut();
        if buffer.x > 0 {
            buffer.x -= 1;
        } else if buffer.y > buffer.scroll_top
            && buffer.y <= buffer.scroll_bottom
            && buffer.line(buffer.y).wrapped
        {
            let y = buffer.y;
            buffer.line_mut(y).wrapped = false;
            buffer.y -= 1;
            buffer.x = columns - 1;
            let y = buffer.y;
            let x = buffer.x;
            let line = buffer.line(y);
            if line.width(x) != 0 && !line.has_content(x) {
                buffer.x -= 1;
            }
        }
        self.restrict_cursor(columns - 1);
    }

    fn tab(&mut self) {
        let columns = self.columns;
        let buffer = self.buffer_mut();
        if buffer.x >= columns {
            return;
        }
        buffer.x = buffer.next_stop(columns);
    }

    fn index(&mut self) {
        let rows = self.rows;
        self.restrict_cursor(self.columns - 1);
        self.buffer_mut().y += 1;
        let buffer = self.buffer();
        if buffer.y == buffer.scroll_bottom + 1 {
            self.buffer_mut().y -= 1;
            self.scroll(self.erase_attr(), false);
        } else if buffer.y >= rows {
            self.buffer_mut().y = rows - 1;
        }
        self.restrict_cursor(self.columns - 1);
    }

    fn next_line(&mut self) {
        self.buffer_mut().x = 0;
        self.index();
    }

    fn tab_set(&mut self) {
        let buffer = self.buffer_mut();
        let x = buffer.x;
        if let Some(stop) = buffer.tabs.get_mut(x) {
            *stop = true;
        }
    }

    fn reverse_index(&mut self) {
        self.restrict_cursor(self.columns - 1);
        let erase = self.erase_attr();
        let line = self.blank_line(erase, false);
        let buffer = self.buffer_mut();
        if buffer.y == buffer.scroll_top {
            let at = buffer.ybase + buffer.y;
            buffer.lines.remove(buffer.ybase + buffer.scroll_bottom);
            buffer.lines.insert(at, line);
        } else {
            buffer.y = buffer.y.saturating_sub(1);
            self.restrict_cursor(self.columns - 1);
        }
    }

    fn set_g_level(&mut self, level: usize) {
        self.glevel = level;
        self.charset = self.charsets[level];
    }

    fn set_g_charset(&mut self, level: usize, designator: Option<char>) {
        self.charsets[level] = designator;
        if self.glevel == level {
            self.charset = designator;
        }
    }

    fn reset_charsets(&mut self) {
        self.charsets = [None; 4];
        self.glevel = 0;
        self.charset = None;
    }

    // Erasing.

    fn erase_in_buffer_line(
        &mut self,
        y: usize,
        start: usize,
        end: usize,
        clear_wrap: bool,
        protect: bool,
    ) {
        let fill = CellData::null(self.erase_attr());
        let line = self.buffer_mut().line_mut(y);
        line.replace_cells(start, end, &fill, protect);
        if clear_wrap {
            line.wrapped = false;
        }
    }

    fn reset_buffer_line(&mut self, y: usize, protect: bool) {
        let fill = CellData::null(self.erase_attr());
        let buffer = self.buffer_mut();
        if let Some(line) = buffer.lines.get_mut(buffer.ybase + y) {
            line.fill(&fill, protect);
            line.wrapped = false;
        }
    }

    fn erase_in_display(&mut self, mode: i32, protect: bool) {
        let columns = self.columns;
        let rows = self.rows;
        self.restrict_cursor(columns);
        let (x, y) = (self.buffer().x, self.buffer().y);
        match mode {
            0 => {
                self.erase_in_buffer_line(y, x, columns, x == 0, protect);
                for j in y + 1..rows {
                    self.reset_buffer_line(j, protect);
                }
            }
            1 => {
                self.erase_in_buffer_line(y, 0, x + 1, true, protect);
                if x + 1 >= columns {
                    // xterm.js reads this index from the first line of the
                    // buffer, not from the first line of the screen.
                    if let Some(line) = self.buffer_mut().lines.get_mut(y + 1) {
                        line.wrapped = false;
                    }
                }
                for j in (0..y).rev() {
                    self.reset_buffer_line(j, protect);
                }
            }
            2 => {
                for j in (0..rows).rev() {
                    self.reset_buffer_line(j, protect);
                }
            }
            3 => {
                let buffer = self.buffer_mut();
                let scrollback = buffer.lines.len().saturating_sub(rows);
                if scrollback > 0 {
                    buffer.lines.drain(..scrollback);
                    buffer.history_bytes = 0;
                    buffer.lines.shrink_to_fit();
                    buffer.ybase = buffer.ybase.saturating_sub(scrollback);
                }
            }
            _ => {}
        }
    }

    fn erase_in_line(&mut self, mode: i32, protect: bool) {
        let columns = self.columns;
        self.restrict_cursor(columns);
        let (x, y) = (self.buffer().x, self.buffer().y);
        match mode {
            0 => self.erase_in_buffer_line(y, x, columns, x == 0, protect),
            1 => self.erase_in_buffer_line(y, 0, x + 1, false, protect),
            2 => self.erase_in_buffer_line(y, 0, columns, true, protect),
            _ => {}
        }
    }

    fn insert_lines(&mut self, n: usize) {
        self.restrict_cursor(self.columns - 1);
        let erase = self.erase_attr();
        let rows = self.rows;
        let buffer = self.buffer();
        if buffer.y > buffer.scroll_bottom || buffer.y < buffer.scroll_top {
            return;
        }
        let row = buffer.ybase + buffer.y;
        let bottom = buffer.ybase + buffer.scroll_bottom;
        let n = n.min(rows);
        for _ in 0..n {
            let line = self.blank_line(erase, false);
            let buffer = self.buffer_mut();
            buffer.lines.remove(bottom);
            buffer.lines.insert(row, line);
        }
        self.buffer_mut().x = 0;
    }

    fn delete_lines(&mut self, n: usize) {
        self.restrict_cursor(self.columns - 1);
        let erase = self.erase_attr();
        let rows = self.rows;
        let buffer = self.buffer();
        if buffer.y > buffer.scroll_bottom || buffer.y < buffer.scroll_top {
            return;
        }
        let row = buffer.ybase + buffer.y;
        let bottom = buffer.ybase + buffer.scroll_bottom;
        let n = n.min(rows);
        for _ in 0..n {
            let line = self.blank_line(erase, false);
            let buffer = self.buffer_mut();
            buffer.lines.remove(row);
            buffer.lines.insert(bottom, line);
        }
        self.buffer_mut().x = 0;
    }

    fn insert_chars(&mut self, n: usize) {
        self.restrict_cursor(self.columns - 1);
        let fill = CellData::null(self.erase_attr());
        let buffer = self.buffer_mut();
        let (x, y) = (buffer.x, buffer.y);
        buffer.line_mut(y).insert_cells(x, n, &fill);
    }

    fn delete_chars(&mut self, n: usize) {
        self.restrict_cursor(self.columns - 1);
        let fill = CellData::null(self.erase_attr());
        let buffer = self.buffer_mut();
        let (x, y) = (buffer.x, buffer.y);
        buffer.line_mut(y).delete_cells(x, n, &fill);
    }

    fn scroll_up(&mut self, n: usize) {
        let erase = self.erase_attr();
        let n = n.min(self.rows);
        for _ in 0..n {
            let line = self.blank_line(erase, false);
            let buffer = self.buffer_mut();
            let top = buffer.ybase + buffer.scroll_top;
            let bottom = buffer.ybase + buffer.scroll_bottom;
            buffer.lines.remove(top);
            buffer.lines.insert(bottom, line);
        }
    }

    fn scroll_down(&mut self, n: usize) {
        let n = n.min(self.rows);
        for _ in 0..n {
            let line = self.blank_line(Attr::default(), false);
            let buffer = self.buffer_mut();
            let top = buffer.ybase + buffer.scroll_top;
            let bottom = buffer.ybase + buffer.scroll_bottom;
            buffer.lines.remove(bottom);
            buffer.lines.insert(top, line);
        }
    }

    /// Applies `edit` to each line of the scroll region, when the cursor is in
    /// it, and clears the wrap of each line.
    fn edit_region(&mut self, edit: impl Fn(&mut Line, &CellData)) {
        let fill = CellData::null(self.erase_attr());
        let buffer = self.buffer_mut();
        if buffer.y > buffer.scroll_bottom || buffer.y < buffer.scroll_top {
            return;
        }
        for y in buffer.scroll_top..=buffer.scroll_bottom {
            let line = buffer.line_mut(y);
            edit(line, &fill);
            line.wrapped = false;
        }
    }

    fn erase_chars(&mut self, n: usize) {
        self.restrict_cursor(self.columns - 1);
        let fill = CellData::null(self.erase_attr());
        let buffer = self.buffer_mut();
        let (x, y) = (buffer.x, buffer.y);
        buffer
            .line_mut(y)
            .replace_cells(x, x.saturating_add(n), &fill, false);
    }

    fn repeat_preceding_character(&mut self, n: usize) {
        if self.join == 0 {
            return;
        }
        let width = extract_width(self.join);
        let buffer = self.buffer();
        let Some(x) = buffer.x.checked_sub(width) else {
            return;
        };
        let text = buffer.line(buffer.y).text(x);
        let codes: Vec<u32> = text.chars().map(|c| c as u32).collect();
        if codes.is_empty() {
            return;
        }
        // xterm.js prints a copy of all the characters; the engine prints the
        // same characters without the copy.
        let n = n.min(REPEAT_LINES * self.columns);
        self.print_codes(codes.iter().copied().cycle().take(codes.len() * n));
    }

    // The modes.

    fn set_mode(&mut self, params: &Params, on: bool) {
        for i in 0..params.len() {
            match params.get(i) {
                4 => self.modes.insert = on,
                20 => self.convert_eol = on,
                _ => {}
            }
        }
    }

    fn set_mode_private(&mut self, params: &Params, on: bool) {
        for i in 0..params.len() {
            match params.get(i) {
                1 => self.modes.app_cursor = on,
                2 if on => {
                    for level in 0..4 {
                        self.set_g_charset(level, None);
                    }
                }
                6 => {
                    self.modes.origin = on;
                    self.set_cursor(0, 0);
                }
                7 => self.modes.wraparound = on,
                12 => self.cursor_blink = on,
                45 => self.modes.reverse_wraparound = on,
                66 => self.modes.app_keypad = on,
                9 if on => self.modes.mouse_protocol = MouseProtocol::X10,
                1000 if on => self.modes.mouse_protocol = MouseProtocol::Vt200,
                1002 if on => self.modes.mouse_protocol = MouseProtocol::Drag,
                1003 if on => self.modes.mouse_protocol = MouseProtocol::Any,
                9 | 1000 | 1002 | 1003 => self.modes.mouse_protocol = MouseProtocol::None,
                1004 => self.modes.send_focus = on,
                1006 if on => self.modes.mouse_encoding = MouseEncoding::Sgr,
                1016 if on => self.modes.mouse_encoding = MouseEncoding::SgrPixels,
                1006 | 1016 => self.modes.mouse_encoding = MouseEncoding::Default,
                25 => self.cursor_hidden = !on,
                1048 if on => self.save_cursor(),
                1048 => self.restore_cursor(),
                1049 if on => {
                    self.save_cursor();
                    self.kitty.enter_alt();
                    self.activate_alt_buffer();
                }
                47 | 1047 if on => {
                    self.kitty.enter_alt();
                    self.activate_alt_buffer();
                }
                1049 => {
                    self.kitty.leave_alt();
                    self.activate_normal_buffer();
                    self.restore_cursor();
                }
                47 | 1047 => {
                    self.kitty.leave_alt();
                    self.activate_normal_buffer();
                }
                2004 => {
                    if self.modes.bracketed_paste != on {
                        self.paste_epoch = self.paste_epoch.wrapping_add(1);
                        self.modes.bracketed_paste = on;
                    }
                }
                2026 => self.modes.synchronized = on,
                2031 => self.modes.color_scheme_updates = on,
                9001 => self.modes.win32_input = on,
                _ => {}
            }
        }
    }

    // The Kitty keyboard flags.

    fn kitty_stack(&mut self) -> &mut Vec<i32> {
        if self.alt_active {
            &mut self.kitty.alt_stack
        } else {
            &mut self.kitty.main_stack
        }
    }

    /// `CSI = flags ; mode u`: mode 1 (or none) sets the flags, mode 2 adds
    /// them, and mode 3 removes them.
    fn kitty_set(&mut self, params: &Params) {
        let flags = params.get(0);
        let mode = match params.len() {
            0 | 1 => 1,
            _ => params.get(1),
        };
        match mode {
            0 | 1 => self.kitty.flags = flags,
            2 => self.kitty.flags |= flags,
            3 => self.kitty.flags &= !flags,
            _ => {}
        }
    }

    /// `CSI > flags u`: puts the flags in use on the stack of the screen, and
    /// uses the new flags.
    fn kitty_push(&mut self, params: &Params) {
        let flags = std::mem::replace(&mut self.kitty.flags, params.get(0));
        let stack = self.kitty_stack();
        if stack.len() >= KITTY_STACK {
            stack.remove(0);
        }
        stack.push(flags);
    }

    /// `CSI < count u`: takes `count` entries (at least 1) from the stack of
    /// the screen, and uses the last one; an empty stack gives no flags.
    fn kitty_pop(&mut self, params: &Params) {
        let count = usize::try_from(params.get(0)).unwrap_or(0).max(1);
        let stack = self.kitty_stack();
        let keep = stack.len().saturating_sub(count);
        let flags = if keep == 0 { 0 } else { stack[keep] };
        stack.truncate(keep);
        self.kitty.flags = flags;
    }

    pub(super) fn activate_alt_buffer(&mut self) {
        if self.alt_active {
            return;
        }
        let erase = self.erase_attr();
        let (columns, rows) = (self.columns, self.rows);
        self.alt.fill_viewport_rows(columns, rows, erase);
        self.alt.x = self.normal.x;
        self.alt.y = self.normal.y;
        self.alt_active = true;
    }

    fn activate_normal_buffer(&mut self) {
        if !self.alt_active {
            return;
        }
        self.normal.x = self.alt.x;
        self.normal.y = self.alt.y;
        self.alt.clear(self.columns, self.rows);
        self.alt_active = false;
    }

    // The attributes.

    fn update_color(color: u32, mode: i32, c1: i32, c2: i32, c3: i32) -> u32 {
        match mode {
            2 => {
                let rgb =
                    ((c1 as u32 & 0xFF) << 16) | ((c2 as u32 & 0xFF) << 8) | (c3 as u32 & 0xFF);
                (color & !(CM_MASK | RGB_MASK)) | CM_RGB | rgb
            }
            5 => (color & !(CM_MASK | 0xFF)) | CM_P256 | (c1 as u32 & 0xFF),
            _ => color,
        }
    }

    /// Reads an extended color (38, 48, or 58) at `pos`, and returns the
    /// number of parameters after `pos` that it took.
    fn extract_color(&mut self, params: &Params, pos: usize) -> usize {
        let mut accu = [0i32, 0, -1, 0, 0, 0];
        let mut c_space = 0;
        let mut advance = 0;
        loop {
            if let Some(slot) = accu.get_mut(advance + c_space) {
                *slot = params.get(pos + advance);
            }
            if params.has_sub_params(pos + advance) {
                let subs = params.sub_params(pos + advance);
                let mut i = 0;
                loop {
                    if accu[1] == 5 {
                        c_space = 1;
                    }
                    if let Some(slot) = accu.get_mut(advance + i + 1 + c_space) {
                        *slot = subs[i];
                    }
                    i += 1;
                    if !(i < subs.len() && i + advance + 1 + c_space < accu.len()) {
                        break;
                    }
                }
                break;
            }
            if (accu[1] == 5 && advance + c_space >= 2) || (accu[1] == 2 && advance + c_space >= 5)
            {
                break;
            }
            if accu[1] != 0 {
                c_space = 1;
            }
            advance += 1;
            if !(advance + pos < params.len() && advance + c_space < accu.len()) {
                break;
            }
        }
        for value in accu.iter_mut().skip(2) {
            if *value == -1 {
                *value = 0;
            }
        }
        match accu[0] {
            38 => self.cur.fg = Self::update_color(self.cur.fg, accu[1], accu[3], accu[4], accu[5]),
            48 => self.cur.bg = Self::update_color(self.cur.bg, accu[1], accu[3], accu[4], accu[5]),
            58 => {
                let color = Self::update_color(
                    self.cur.ext & (CM_MASK | RGB_MASK),
                    accu[1],
                    accu[3],
                    accu[4],
                    accu[5],
                );
                self.cur.ext =
                    (self.cur.ext & !(CM_MASK | RGB_MASK)) | (color & (CM_MASK | RGB_MASK));
            }
            _ => {}
        }
        advance
    }

    fn process_underline(&mut self, style: i32) {
        let style = if style == -1 || style > 5 {
            1
        } else {
            style.max(0) as u32
        };
        self.cur.set_underline_style(style);
        self.cur.fg |= FG_UNDERLINE;
        if style == 0 {
            self.cur.fg &= !FG_UNDERLINE;
        }
        self.cur.update_extended();
    }

    fn process_sgr0(&mut self) {
        self.cur.fg = 0;
        self.cur.bg = 0;
        self.cur.set_underline_style(0);
        self.cur.ext &= !(CM_MASK | RGB_MASK);
        self.cur.update_extended();
    }

    fn char_attributes(&mut self, params: &Params) {
        if params.len() == 1 && params.get(0) == 0 {
            self.process_sgr0();
            return;
        }
        let mut i = 0;
        while i < params.len() {
            let p = params.get(i);
            let cur = &mut self.cur;
            match p {
                30..=37 => cur.fg = (cur.fg & !(CM_MASK | 0xFF)) | CM_P16 | (p - 30) as u32,
                40..=47 => cur.bg = (cur.bg & !(CM_MASK | 0xFF)) | CM_P16 | (p - 40) as u32,
                90..=97 => cur.fg = (cur.fg & !(CM_MASK | 0xFF)) | CM_P16 | (p - 90) as u32 | 8,
                100..=107 => cur.bg = (cur.bg & !(CM_MASK | 0xFF)) | CM_P16 | (p - 100) as u32 | 8,
                0 => self.process_sgr0(),
                1 => cur.fg |= FG_BOLD,
                3 => cur.bg |= BG_ITALIC,
                4 => {
                    cur.fg |= FG_UNDERLINE;
                    let style = if params.has_sub_params(i) {
                        params.sub_params(i)[0]
                    } else {
                        1
                    };
                    self.process_underline(style);
                }
                5 => cur.fg |= FG_BLINK,
                7 => cur.fg |= FG_INVERSE,
                8 => cur.fg |= FG_INVISIBLE,
                9 => cur.fg |= FG_STRIKETHROUGH,
                2 => cur.bg |= BG_DIM,
                21 => self.process_underline(2),
                22 => {
                    cur.fg &= !FG_BOLD;
                    cur.bg &= !BG_DIM;
                }
                23 => cur.bg &= !BG_ITALIC,
                24 => {
                    cur.fg &= !FG_UNDERLINE;
                    self.process_underline(0);
                }
                25 => cur.fg &= !FG_BLINK,
                27 => cur.fg &= !FG_INVERSE,
                28 => cur.fg &= !FG_INVISIBLE,
                29 => cur.fg &= !FG_STRIKETHROUGH,
                39 => cur.fg &= !(CM_MASK | RGB_MASK),
                49 => cur.bg &= !(CM_MASK | RGB_MASK),
                38 | 48 | 58 => i += self.extract_color(params, i),
                53 => cur.bg |= BG_OVERLINE,
                55 => cur.bg &= !BG_OVERLINE,
                59 => {
                    // xterm.js stores -1, which its mask makes white.
                    cur.ext |= CM_MASK | RGB_MASK;
                    cur.update_extended();
                }
                _ => {}
            }
            i += 1;
        }
    }

    // The cursor save, the resets, and the scroll region.

    pub(super) fn save_cursor(&mut self) {
        let (fg, bg) = (self.cur.fg, self.cur.bg);
        let charset = self.charset;
        let buffer = self.buffer_mut();
        buffer.saved_x = buffer.x;
        buffer.saved_y = buffer.ybase + buffer.y;
        buffer.saved_attr = (fg, bg);
        buffer.saved_charset = charset;
    }

    fn restore_cursor(&mut self) {
        let buffer = self.buffer_mut();
        buffer.x = buffer.saved_x;
        buffer.y = buffer.saved_y.saturating_sub(buffer.ybase);
        let (fg, bg) = buffer.saved_attr;
        let charset = buffer.saved_charset;
        self.cur.fg = fg;
        self.cur.bg = bg;
        self.charset = charset;
        self.restrict_cursor(self.columns - 1);
    }

    fn soft_reset(&mut self) {
        self.paste_epoch = self.paste_epoch.wrapping_add(1);
        self.cursor_hidden = false;
        let rows = self.rows;
        {
            let buffer = self.buffer_mut();
            buffer.scroll_top = 0;
            buffer.scroll_bottom = rows - 1;
        }
        self.cur = Attr::default();
        self.modes = Modes {
            mouse_protocol: self.modes.mouse_protocol,
            mouse_encoding: self.modes.mouse_encoding,
            ..Modes::default()
        };
        self.kitty = Kitty::default();
        self.reset_charsets();
        let buffer = self.buffer_mut();
        buffer.saved_x = 0;
        buffer.saved_y = buffer.ybase;
        buffer.saved_attr = (0, 0);
        buffer.saved_charset = None;
    }

    /// A full reset (RIS): new buffers, and the default modes. The options of
    /// xterm.js, the hidden cursor, and the title stay.
    fn full_reset(&mut self) {
        let mut fresh = Emulator::new(self.columns, self.rows);
        fresh.normal.max_length = self.normal.max_length;
        *self = Emulator {
            convert_eol: self.convert_eol,
            cursor_blink: self.cursor_blink,
            cursor_hidden: self.cursor_hidden,
            title: self.title.take(),
            titles: self.titles,
            paste_epoch: self.paste_epoch.wrapping_add(1),
            replies: std::mem::take(&mut self.replies),
            queries: std::mem::take(&mut self.queries),
            ..fresh
        };
    }

    fn set_cursor_style(&mut self, param: i32) {
        if param == 0 {
            self.modes.cursor_shape = None;
            self.modes.cursor_shape_blink = None;
            return;
        }
        match param {
            1 | 2 => self.modes.cursor_shape = Some(1),
            3 | 4 => self.modes.cursor_shape = Some(3),
            5 | 6 => self.modes.cursor_shape = Some(5),
            _ => {}
        }
        self.modes.cursor_shape_blink = Some(param % 2 == 1);
    }

    fn set_scroll_region(&mut self, params: &Params) {
        let rows = self.rows as i32;
        let top = match params.get(0) {
            0 => 1,
            top => top,
        };
        let mut bottom = params.get(1);
        if params.len() < 2 || bottom > rows || bottom == 0 {
            bottom = rows;
        }
        if bottom > top {
            let buffer = self.buffer_mut();
            buffer.scroll_top = (top - 1) as usize;
            buffer.scroll_bottom = (bottom - 1) as usize;
            self.set_cursor(0, 0);
        }
    }

    fn select_charset(&mut self, collect: u8, flag: u8) {
        let level = match collect {
            b'(' => 0,
            b')' | b'-' => 1,
            b'*' | b'.' => 2,
            b'+' => 3,
            _ => return,
        };
        let designator = flag as char;
        self.set_g_charset(level, charset(designator).map(|_| designator));
    }

    fn screen_alignment_pattern(&mut self) {
        let cell = CellData {
            content: (1 << WIDTH_SHIFT) | u32::from(b'E'),
            fg: self.cur.fg,
            bg: self.cur.bg,
            ext: 0,
            combined: None,
        };
        self.set_cursor(0, 0);
        let rows = self.rows;
        let buffer = self.buffer_mut();
        for offset in 0..rows {
            let index = buffer.ybase + buffer.y + offset;
            if let Some(line) = buffer.lines.get_mut(index) {
                line.fill(&cell, false);
                line.wrapped = false;
            }
        }
        self.set_cursor(0, 0);
    }

    /// Starts or ends a link, as `setHyperlink` of xterm.js does. The engine
    /// keeps only that the text is in a link.
    fn set_hyperlink(&mut self, data: &str) {
        let Some((id, uri)) = data.split_once(';') else {
            return;
        };
        if !uri.is_empty() {
            self.cur.link = true;
        } else if id.trim().is_empty() {
            self.cur.link = false;
        } else {
            return;
        }
        self.cur.update_extended();
    }

    fn reply(&mut self, text: &str) {
        self.replies.extend_from_slice(text.as_bytes());
    }

    /// The parameter at `index`, at least 1.
    fn count(params: &Params, index: usize) -> usize {
        params.get(index).max(1) as usize
    }
}

/// The charsets that a designation can name, as xterm.js registers them.
const CHARSET_FLAGS: &[u8] = b"0AB4C5RQKYE6ZH7=";

impl Perform for Emulator {
    fn print(&mut self, data: &[u32]) {
        self.print_codes(data.iter().copied());
    }

    fn execute(&mut self, code: u32) {
        match code {
            0x0A..=0x0C => self.line_feed(),
            0x0D => self.buffer_mut().x = 0,
            0x08 => self.backspace(),
            0x09 => self.tab(),
            0x0E => self.set_g_level(1),
            0x0F => self.set_g_level(0),
            0x84 => self.index(),
            0x85 => self.next_line(),
            0x88 => self.tab_set(),
            _ => {}
        }
        self.join = 0;
    }

    fn csi_dispatch(&mut self, params: &Params, collect: &[u8], code: u32) {
        let columns = self.columns;
        let final_byte = code as u8;
        let p0 = params.get(0);
        self.queried = is_csi_query(collect, final_byte, p0);
        match (collect, final_byte) {
            (b"", b'@') => self.insert_chars(Self::count(params, 0)),
            (b" ", b'@') => {
                let n = Self::count(params, 0);
                self.edit_region(|line, fill| line.delete_cells(0, n, fill));
            }
            (b"", b'A') => {
                let n = Self::count(params, 0) as isize;
                let buffer = self.buffer();
                let to_top = buffer.y as isize - buffer.scroll_top as isize;
                let dy = if to_top >= 0 { n.min(to_top) } else { n };
                self.move_cursor(0, -dy);
            }
            (b" ", b'A') => {
                let n = Self::count(params, 0);
                self.edit_region(|line, fill| line.insert_cells(0, n, fill));
            }
            (b"", b'B') => {
                let n = Self::count(params, 0) as isize;
                let buffer = self.buffer();
                let to_bottom = buffer.scroll_bottom as isize - buffer.y as isize;
                let dy = if to_bottom >= 0 { n.min(to_bottom) } else { n };
                self.move_cursor(0, dy);
            }
            (b"", b'C' | b'a') => self.move_cursor(Self::count(params, 0) as isize, 0),
            (b"", b'D') => self.move_cursor(-(Self::count(params, 0) as isize), 0),
            (b"", b'E') => {
                self.csi_dispatch(params, b"", u32::from(b'B'));
                self.buffer_mut().x = 0;
            }
            (b"", b'F') => {
                self.csi_dispatch(params, b"", u32::from(b'A'));
                self.buffer_mut().x = 0;
            }
            (b"", b'G' | b'`') => {
                let y = self.buffer().y as isize;
                self.set_cursor(Self::count(params, 0) as isize - 1, y);
            }
            (b"", b'H' | b'f') => {
                let x = if params.len() >= 2 {
                    Self::count(params, 1) as isize - 1
                } else {
                    0
                };
                self.set_cursor(x, Self::count(params, 0) as isize - 1);
            }
            (b"", b'I') => {
                if self.buffer().x < columns {
                    for _ in 0..Self::count(params, 0).min(columns) {
                        let buffer = self.buffer_mut();
                        buffer.x = buffer.next_stop(columns);
                    }
                }
            }
            (b"", b'J') => self.erase_in_display(p0, false),
            (b"?", b'J') => self.erase_in_display(p0, true),
            (b"", b'K') => self.erase_in_line(p0, false),
            (b"?", b'K') => self.erase_in_line(p0, true),
            (b"", b'L') => self.insert_lines(Self::count(params, 0)),
            (b"", b'M') => self.delete_lines(Self::count(params, 0)),
            (b"", b'P') => self.delete_chars(Self::count(params, 0)),
            (b"", b'S') => self.scroll_up(Self::count(params, 0)),
            (b"", b'T') => self.scroll_down(Self::count(params, 0)),
            (b"", b'X') => self.erase_chars(Self::count(params, 0)),
            (b"", b'Z') => {
                if self.buffer().x < columns {
                    for _ in 0..Self::count(params, 0).min(columns) {
                        let buffer = self.buffer_mut();
                        buffer.x = buffer.prev_stop(columns);
                    }
                }
            }
            (b"", b'b') => self.repeat_preceding_character(Self::count(params, 0)),
            (b"", b'c') => {
                if p0 <= 0 {
                    self.reply("\x1b[?1;2c");
                }
            }
            (b">", b'c') => {
                if p0 <= 0 {
                    self.reply("\x1b[>0;276;0c");
                }
            }
            (b"", b'd') => {
                let x = self.buffer().x as isize;
                self.set_cursor(x, Self::count(params, 0) as isize - 1);
            }
            (b"", b'e') => self.move_cursor(0, Self::count(params, 0) as isize),
            (b"", b'g') => {
                let buffer = self.buffer_mut();
                match p0 {
                    0 => {
                        let x = buffer.x;
                        if let Some(stop) = buffer.tabs.get_mut(x) {
                            *stop = false;
                        }
                    }
                    3 => buffer.tabs.iter_mut().for_each(|stop| *stop = false),
                    _ => {}
                }
            }
            (b"", b'h') => self.set_mode(params, true),
            (b"", b'l') => self.set_mode(params, false),
            (b"?", b'h') => self.set_mode_private(params, true),
            (b"?", b'l') => self.set_mode_private(params, false),
            (b"", b'm') => self.char_attributes(params),
            (b"", b'n') => {
                if p0 == 6 {
                    let buffer = self.buffer();
                    let text = format!("\x1b[{};{}R", buffer.y + 1, buffer.x + 1);
                    self.reply(&text);
                }
            }
            (b"?", b'n') => {
                if p0 == 6 {
                    let buffer = self.buffer();
                    let text = format!("\x1b[?{};{}R", buffer.y + 1, buffer.x + 1);
                    self.reply(&text);
                }
            }
            (b"!", b'p') => self.soft_reset(),
            (b" ", b'q') => self.set_cursor_style(p0),
            (b"", b'r') => self.set_scroll_region(params),
            (b"", b's') => self.save_cursor(),
            (b"", b'u') => self.restore_cursor(),
            (b"=", b'u') => self.kitty_set(params),
            (b">", b'u') => self.kitty_push(params),
            (b"<", b'u') => self.kitty_pop(params),
            (b"'", b'}') => {
                let n = Self::count(params, 0);
                let x = self.buffer().x;
                self.edit_region(|line, fill| line.insert_cells(x, n, fill));
            }
            (b"'", b'~') => {
                let n = Self::count(params, 0);
                let x = self.buffer().x;
                self.edit_region(|line, fill| line.delete_cells(x, n, fill));
            }
            (b"\"", b'q') => match p0 {
                1 => self.cur.bg |= BG_PROTECTED,
                0 | 2 => self.cur.bg &= !BG_PROTECTED,
                _ => {}
            },
            _ => {}
        }
        self.join = 0;
    }

    fn esc_dispatch(&mut self, collect: &[u8], code: u32) {
        let final_byte = code as u8;
        match (collect, final_byte) {
            (b"", b'7') => self.save_cursor(),
            (b"", b'8') => self.restore_cursor(),
            (b"", b'D') => self.index(),
            (b"", b'E') => self.next_line(),
            (b"", b'H') => self.tab_set(),
            (b"", b'M') => self.reverse_index(),
            (b"", b'=') => self.modes.app_keypad = true,
            (b"", b'>') => self.modes.app_keypad = false,
            (b"", b'c') => self.full_reset(),
            (b"", b'n') => self.set_g_level(2),
            (b"", b'o') => self.set_g_level(3),
            (b"", b'|') => self.set_g_level(3),
            (b"", b'}') => self.set_g_level(2),
            (b"", b'~') => self.set_g_level(1),
            (b"%", b'@' | b'G') => {
                self.set_g_level(0);
                self.set_g_charset(0, None);
            }
            (b"#", b'8') => self.screen_alignment_pattern(),
            (&[c], flag) if b"()*+-./".contains(&c) && CHARSET_FLAGS.contains(&flag) => {
                self.select_charset(c, flag);
            }
            _ => {}
        }
        self.join = 0;
    }

    fn osc_end(&mut self, osc: &Osc, success: bool) {
        // A color report: OSC 4, 10, 11, or 12 with `?` for a color.
        self.queried = success
            && osc.complete()
            && matches!(osc.id, Some(4 | 10 | 11 | 12))
            && osc.payload.split(';').any(|part| part == "?");
        if success && osc.complete() {
            match osc.id {
                Some(0 | 2) => {
                    self.title = Some(osc.payload.clone());
                    self.titles += 1;
                }
                Some(8) => self.set_hyperlink(&osc.payload),
                _ => {}
            }
        }
        self.join = 0;
    }

    fn dcs_end(&mut self) {
        self.join = 0;
    }

    fn sequence_end(&mut self, start: &[u8], end: &[u8], complete: bool) {
        let query = std::mem::take(&mut self.queried) || is_string_query(start);
        if query && complete {
            self.queries.extend_from_slice(start);
            self.queries.extend_from_slice(end);
        }
    }
}

/// Whether a CSI sequence asks the terminal for an answer, as xterm.js and
/// its image add-on answer them: the device attributes, the device status and
/// the cursor position, a mode (DECRQM), the version (XTVERSION), the Kitty
/// keyboard flags, the size of the window or of a cell, and the graphics
/// attributes (XTSMGRAPHICS).
fn is_csi_query(collect: &[u8], final_byte: u8, p0: i32) -> bool {
    match (collect, final_byte) {
        (b"" | b">", b'c') | (b"" | b"?", b'n') | (b">", b'q') | (b"?", b'u' | b'S') => true,
        (b"$" | b"?$", b'p') => true,
        (b"", b't') => matches!(p0, 14 | 16 | 18),
        _ => false,
    }
}

/// Whether a DCS or APC string asks the terminal for an answer: a status
/// string (DECRQSS), a capability (XTGETTCAP), or a Kitty graphics command,
/// which the image add-on answers. `start` is the string from its
/// introducer, ESC or C1.
fn is_string_query(start: &[u8]) -> bool {
    let body = if let Some(rest) = start.strip_prefix(b"\x1b") {
        rest
    } else if let Some(rest) = start.strip_prefix("\u{90}".as_bytes()) {
        // The C1 DCS, as UTF-8.
        return dcs_query(rest);
    } else if let Some(rest) = start.strip_prefix("\u{9f}".as_bytes()) {
        // The C1 APC, as UTF-8.
        return rest.starts_with(b"G");
    } else {
        return false;
    };
    match body.split_first() {
        Some((b'P', rest)) => dcs_query(rest),
        Some((b'_', rest)) => rest.starts_with(b"G"),
        _ => false,
    }
}

/// Whether the parameters and the intermediate and final bytes of a DCS ask
/// for a status string (`$q`) or a capability (`+q`).
fn dcs_query(rest: &[u8]) -> bool {
    let at = rest
        .iter()
        .position(|byte| !matches!(byte, b'0'..=b'9' | b';' | b':'))
        .unwrap_or(rest.len());
    let rest = &rest[at..];
    rest.starts_with(b"$q") || rest.starts_with(b"+q")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clearing_keeps_the_cursor_row_and_terminal_state() {
        use crate::terminal::Terminal;
        let mut term = Terminal::new(20, 3);
        term.write(b"history\r\nold\r\nmore\r\n\x1b[31mprompt\x1b[2D");
        term.write(b"\x1b]2;title\x07\x1b[?9001h\x1b[?2004h\x1b[>1u\x1b[>3u\x1b(0");
        term.write(b"\x1b7");
        let before = term.emulator.clone();
        assert!(before.normal.ybase > 0);
        assert!(term.clear_buffer());
        let after = &term.emulator;
        assert_eq!(
            (after.normal.x, after.normal.y, after.normal.ybase),
            (4, 0, 0)
        );
        assert_eq!(after.normal.lines.len(), after.rows);
        assert_eq!(after.normal.line(0).text(0), "p");
        assert_eq!(
            after.normal.line(0).cell(0).fg,
            before.normal.line(2).cell(0).fg
        );
        assert!(!after.normal.line(1).has_content(0));
        assert_eq!(after.modes, before.modes);
        assert!(after.modes.win32_input && after.modes.bracketed_paste);
        assert_eq!(after.kitty, before.kitty);
        assert_eq!(after.kitty.flags, 3);
        assert_eq!(after.charsets, before.charsets);
        assert_eq!(after.charset, Some('0'));
        assert_eq!(term.title(), Some("title"));
        assert_eq!(term.write(b"\x1b[6n"), b"\x1b[1;5R");
        let mut attached = Terminal::new(20, 3);
        attached.write(&term.screen());
        for view in [&mut term, &mut attached] {
            assert_eq!(view.write(b"\x1b[3;8H\x1b8\x1b[6n"), b"\x1b[1;5R");
        }
        term.write(b"\x1b[?1049hother");
        let screen = term.screen();
        assert!(!term.clear_buffer());
        assert_eq!(term.screen(), screen);
    }

    /// The widths of Unicode 11, as the addon of xterm.js counts them.
    #[test]
    fn the_widths_are_the_widths_of_unicode_11() {
        assert_eq!(wcwidth('a' as u32), 1);
        assert_eq!(wcwidth('가' as u32), 2);
        assert_eq!(wcwidth(0x0301), 0);
        assert_eq!(wcwidth(0x1F600), 2);
        assert_eq!(wcwidth(0x9F), 0);
        assert_eq!(wcwidth(0xA0), 1);
        // A combining mark joins a cell with a width.
        assert_eq!(
            char_properties(0x0301, char_properties('e' as u32, 0)),
            (1 << 1) | 1
        );
        assert_eq!(char_properties(0x0301, 0), 0);
    }
}
