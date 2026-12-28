//! The cells, the lines, and the buffers of a terminal.
//!
//! A cell is three numbers, packed as xterm.js 6.0.0 packs them (MIT License,
//! Copyright (c) 2014-2018 The xterm.js authors), so that each change of a
//! cell does what the terminal of the web UI does: the content, with the code
//! point and the width; the foreground, with its color and its flags; and the
//! background, with its color and its flags.

use std::collections::{BTreeMap, VecDeque};

pub(super) const CODEPOINT_MASK: u32 = 0x1F_FFFF;
pub(super) const IS_COMBINED: u32 = 0x20_0000;
pub(super) const HAS_CONTENT: u32 = 0x3F_FFFF;
pub(super) const WIDTH_SHIFT: u32 = 22;

pub(super) const CM_MASK: u32 = 0x300_0000;
pub(super) const CM_P16: u32 = 0x100_0000;
pub(super) const CM_P256: u32 = 0x200_0000;
pub(super) const CM_RGB: u32 = 0x300_0000;
pub(super) const RGB_MASK: u32 = 0xFF_FFFF;

pub(super) const FG_INVERSE: u32 = 0x400_0000;
pub(super) const FG_BOLD: u32 = 0x800_0000;
pub(super) const FG_UNDERLINE: u32 = 0x1000_0000;
pub(super) const FG_BLINK: u32 = 0x2000_0000;
pub(super) const FG_INVISIBLE: u32 = 0x4000_0000;
pub(super) const FG_STRIKETHROUGH: u32 = 0x8000_0000;

pub(super) const BG_ITALIC: u32 = 0x400_0000;
pub(super) const BG_DIM: u32 = 0x800_0000;
pub(super) const BG_HAS_EXTENDED: u32 = 0x1000_0000;
pub(super) const BG_PROTECTED: u32 = 0x2000_0000;
pub(super) const BG_OVERLINE: u32 = 0x4000_0000;

/// The bits of the underline style in the extended attributes.
pub(super) const EXT_UNDERLINE_STYLE: u32 = 0x1C00_0000;
pub(super) const EXT_UNDERLINE_SHIFT: u32 = 26;

/// The attributes of the text that a program writes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Attr {
    pub fg: u32,
    pub bg: u32,
    /// The underline style and the underline color. A cell keeps them only
    /// when its background has [`BG_HAS_EXTENDED`].
    pub ext: u32,
    /// True inside a link (OSC 8). The engine does not keep the link, but
    /// xterm.js shows its text with a dashed underline, and so does the engine.
    pub link: bool,
}

/// The underline style of the text of a link in xterm.js: dashed.
const LINK_UNDERLINE: u32 = 5;

impl Attr {
    pub fn underline_style(&self) -> u32 {
        (self.ext & EXT_UNDERLINE_STYLE) >> EXT_UNDERLINE_SHIFT
    }

    pub fn set_underline_style(&mut self, style: u32) {
        self.ext = (self.ext & !EXT_UNDERLINE_STYLE)
            | ((style << EXT_UNDERLINE_SHIFT) & EXT_UNDERLINE_STYLE);
    }

    /// The extended attributes that a cell keeps: in a link, the underline
    /// style of a link.
    pub fn cell_ext(&self) -> u32 {
        if self.link {
            (self.ext & !EXT_UNDERLINE_STYLE) | (LINK_UNDERLINE << EXT_UNDERLINE_SHIFT)
        } else {
            self.ext
        }
    }

    /// The attributes that a cell printed with these attributes has.
    pub fn with_link_ext(&self) -> Attr {
        Attr {
            fg: self.fg,
            bg: self.bg,
            ext: if self.bg & BG_HAS_EXTENDED != 0 {
                self.cell_ext()
            } else {
                0
            },
            link: false,
        }
    }

    /// Sets [`BG_HAS_EXTENDED`] when the extended attributes hold an
    /// underline style or a link, as `updateExtended` of xterm.js does.
    pub fn update_extended(&mut self) {
        if self.underline_style() == 0 && !self.link {
            self.bg &= !BG_HAS_EXTENDED;
        } else {
            self.bg |= BG_HAS_EXTENDED;
        }
    }
}

/// One cell, with the text of a combined cell, and the extended attributes.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct CellData {
    pub content: u32,
    pub fg: u32,
    pub bg: u32,
    pub ext: u32,
    pub combined: Option<Box<str>>,
}

impl CellData {
    /// An empty cell with the colors and the flags of `attr`.
    pub fn null(attr: Attr) -> Self {
        CellData {
            content: 1 << WIDTH_SHIFT,
            fg: attr.fg,
            bg: attr.bg,
            ext: attr.cell_ext(),
            combined: None,
        }
    }

    pub fn width(&self) -> u32 {
        self.content >> WIDTH_SHIFT
    }

    pub fn has_content(&self) -> bool {
        self.content & HAS_CONTENT != 0
    }

    pub fn attr(&self) -> Attr {
        Attr {
            fg: self.fg,
            bg: self.bg,
            ext: if self.bg & BG_HAS_EXTENDED != 0 {
                self.ext
            } else {
                0
            },
            link: false,
        }
    }

    /// The text of the cell: empty for an empty cell.
    pub fn text(&self) -> String {
        if self.content & IS_COMBINED != 0 {
            self.combined.as_deref().unwrap_or("").to_owned()
        } else {
            char::from_u32(self.content & CODEPOINT_MASK)
                .filter(|&c| c != '\0')
                .map(String::from)
                .unwrap_or_default()
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Cell {
    content: u32,
    fg: u32,
    bg: u32,
}

/// The most bytes of text that one cell keeps: a base character and its
/// combining characters.
pub(super) const CELL_TEXT_LIMIT: usize = 32;

// The viewport permits random writes. Once a row scrolls off, its
// logical width no longer determines its allocation. Preserve the exact
// widths and flags of non-ASCII cells, including a wide cell's second half.
#[derive(Clone, Debug)]
enum Cells {
    Grid(Vec<Cell>),
    Plain(Box<[u8]>),
    Styled {
        content: Box<[u32]>,
        runs: Box<[Run]>,
    },
}

#[derive(Clone, Debug)]
struct Run {
    start: u16,
    fg: u32,
    bg: u32,
}

const BLANK: Cell = Cell {
    content: 1 << WIDTH_SHIFT,
    fg: 0,
    bg: 0,
};

impl Cells {
    fn at(&self, index: usize) -> Cell {
        match self {
            Self::Grid(cells) => cells[index],
            Self::Plain(text) => Cell {
                content: BLANK.content | u32::from(text.get(index).copied().unwrap_or(0)),
                ..BLANK
            },
            Self::Styled { content, runs } => {
                let Some(&content) = content.get(index) else {
                    return BLANK;
                };
                let at = runs.partition_point(|run| usize::from(run.start) <= index);
                let style = at.checked_sub(1).map(|i| &runs[i]);
                Cell {
                    content,
                    fg: style.map_or(0, |v| v.fg),
                    bg: style.map_or(0, |v| v.bg),
                }
            }
        }
    }

    fn compact(&mut self) {
        let Self::Grid(cells) = self else { return };
        let end = cells.iter().rposition(|c| *c != BLANK).map_or(0, |i| i + 1);
        let used = &cells[..end];
        if used
            .iter()
            .all(|c| c.fg == 0 && c.bg == 0 && c.content & !0x7f == BLANK.content)
        {
            *self = Self::Plain(used.iter().map(|c| c.content as u8).collect());
        } else {
            let mut last = (0, 0);
            let mut runs = Vec::new();
            for (i, c) in used.iter().enumerate() {
                if (c.fg, c.bg) != last {
                    runs.push(Run {
                        start: i as u16,
                        fg: c.fg,
                        bg: c.bg,
                    });
                    last = (c.fg, c.bg);
                }
            }
            *self = Self::Styled {
                content: used.iter().map(|c| c.content).collect(),
                runs: runs.into_boxed_slice(),
            };
        }
    }

    fn bytes(&self) -> usize {
        match self {
            Self::Grid(rows) => rows.capacity() * size_of::<Cell>(),
            Self::Plain(text) => text.len(),
            Self::Styled { content, runs } => size_of_val(&**content) + size_of_val(&**runs),
        }
    }
}

/// One line of a buffer.
#[derive(Clone, Debug)]
pub(super) struct Line {
    cells: Cells,
    columns: usize,
    pub(super) age: u64,
    combined: BTreeMap<usize, Box<str>>,
    extended: BTreeMap<usize, u32>,
    /// True when the line continues the line above it: the text wrapped.
    pub wrapped: bool,
}

impl Line {
    pub fn new(columns: usize, fill: &CellData, wrapped: bool) -> Self {
        let mut line = Line {
            cells: Cells::Grid(vec![BLANK; columns]),
            columns,
            age: 0,
            combined: BTreeMap::new(),
            extended: BTreeMap::new(),
            wrapped,
        };
        if fill.content != BLANK.content || fill.fg != 0 || fill.bg != 0 {
            for index in 0..columns {
                line.set_cell(index, fill);
            }
        }
        line
    }

    pub fn len(&self) -> usize {
        self.columns
    }

    fn grid(&mut self) -> &mut Vec<Cell> {
        if !matches!(self.cells, Cells::Grid(_)) {
            self.cells = Cells::Grid((0..self.columns).map(|i| self.cells.at(i)).collect());
        }
        let Cells::Grid(cells) = &mut self.cells else {
            unreachable!()
        };
        cells
    }

    pub(super) fn pack(&mut self) {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        if self.age == 0 {
            self.age = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        self.cells.compact();
    }

    pub(super) fn bytes(&self) -> usize {
        // Charge the row and spare deque capacity, plus the cells and
        // conservative node space for sparse combining and underline data.
        2 * size_of::<Self>()
            + self.cells.bytes()
            + self.combined.len() * (CELL_TEXT_LIMIT + 256)
            + self.extended.len() * 128
    }

    pub fn width(&self, index: usize) -> u32 {
        if index >= self.columns {
            return 0;
        }
        self.cells.at(index).content >> WIDTH_SHIFT
    }

    pub fn has_content(&self, index: usize) -> bool {
        index < self.columns && self.cells.at(index).content & HAS_CONTENT != 0
    }

    pub fn is_protected(&self, index: usize) -> bool {
        index < self.columns && self.cells.at(index).bg & BG_PROTECTED != 0
    }

    pub fn cell(&self, index: usize) -> CellData {
        let cell = self.cells.at(index);
        CellData {
            content: cell.content,
            fg: cell.fg,
            bg: cell.bg,
            ext: if cell.bg & BG_HAS_EXTENDED != 0 {
                self.extended.get(&index).copied().unwrap_or(0)
            } else {
                0
            },
            combined: if cell.content & IS_COMBINED != 0 {
                self.combined.get(&index).cloned()
            } else {
                None
            },
        }
    }

    /// The text of one cell, as `getString` of xterm.js gives it.
    pub fn text(&self, index: usize) -> String {
        if index >= self.columns {
            return String::new();
        }
        self.cell(index).text()
    }

    /// Sets a cell. An index after the end does nothing, as in xterm.js.
    pub fn set_cell(&mut self, index: usize, data: &CellData) {
        let Some(cell) = self.grid().get_mut(index) else {
            return;
        };
        *cell = Cell {
            content: data.content,
            fg: data.fg,
            bg: data.bg,
        };
        match (&data.combined, data.content & IS_COMBINED != 0) {
            (Some(text), true) => {
                self.combined.insert(index, text.clone());
            }
            _ => {
                self.combined.remove(&index);
            }
        }
        if data.bg & BG_HAS_EXTENDED != 0 {
            self.extended.insert(index, data.ext);
        } else {
            self.extended.remove(&index);
        }
    }

    pub fn set_cell_from_codepoint(&mut self, index: usize, code: u32, width: u32, attr: Attr) {
        self.set_cell(
            index,
            &CellData {
                content: code | (width << WIDTH_SHIFT),
                fg: attr.fg,
                bg: attr.bg,
                ext: attr.cell_ext(),
                combined: None,
            },
        );
    }

    /// Adds a combining character to a cell. The cell keeps at most
    /// [`CELL_TEXT_LIMIT`] bytes of text, and drops the characters after them.
    pub fn add_codepoint_to_cell(&mut self, index: usize, code: u32, width: u32) {
        let Some(cell) = self.grid().get(index).copied() else {
            return;
        };
        let Some(c) = char::from_u32(code) else {
            return;
        };
        let mut content = cell.content;
        if content & IS_COMBINED != 0 {
            let text = self.combined.entry(index).or_default();
            if text.len() + c.len_utf8() <= CELL_TEXT_LIMIT {
                let mut joined = String::from(&**text);
                joined.push(c);
                *text = joined.into_boxed_str();
            }
        } else if content & CODEPOINT_MASK != 0 {
            let mut joined = char::from_u32(content & CODEPOINT_MASK)
                .map(String::from)
                .unwrap_or_default();
            if joined.len() + c.len_utf8() <= CELL_TEXT_LIMIT {
                joined.push(c);
            }
            self.combined.insert(index, joined.into_boxed_str());
            content &= !CODEPOINT_MASK;
            content |= IS_COMBINED;
        } else {
            content = code | (1 << WIDTH_SHIFT);
        }
        if width != 0 {
            content &= !(3 << WIDTH_SHIFT);
            content |= width << WIDTH_SHIFT;
        }
        self.grid()[index].content = content;
    }

    pub fn insert_cells(&mut self, pos: usize, n: usize, fill: &CellData) {
        let length = self.len();
        if length == 0 {
            return;
        }
        let pos = pos % length;
        if pos > 0 && self.width(pos - 1) == 2 {
            self.set_cell(pos - 1, &CellData::null(fill.attr()));
        }
        if n < length - pos {
            for i in (0..length - pos - n).rev() {
                let cell = self.cell(pos + i);
                self.set_cell(pos + n + i, &cell);
            }
            for i in 0..n {
                self.set_cell(pos + i, fill);
            }
        } else {
            for i in pos..length {
                self.set_cell(i, fill);
            }
        }
        if self.width(length - 1) == 2 {
            self.set_cell(length - 1, &CellData::null(fill.attr()));
        }
    }

    pub fn delete_cells(&mut self, pos: usize, n: usize, fill: &CellData) {
        let length = self.len();
        if length == 0 {
            return;
        }
        let pos = pos % length;
        if n < length - pos {
            for i in 0..length - pos - n {
                let cell = self.cell(pos + n + i);
                self.set_cell(pos + i, &cell);
            }
            for i in length - n..length {
                self.set_cell(i, fill);
            }
        } else {
            for i in pos..length {
                self.set_cell(i, fill);
            }
        }
        if pos > 0 && self.width(pos - 1) == 2 {
            self.set_cell(pos - 1, &CellData::null(fill.attr()));
        }
        if self.width(pos) == 0 && !self.has_content(pos) {
            self.set_cell(pos, &CellData::null(fill.attr()));
        }
    }

    pub fn replace_cells(
        &mut self,
        start: usize,
        end: usize,
        fill: &CellData,
        respect_protect: bool,
    ) {
        let length = self.len();
        let mut start = start;
        if respect_protect {
            if start > 0 && self.width(start - 1) == 2 && !self.is_protected(start - 1) {
                self.set_cell(start - 1, &CellData::null(fill.attr()));
            }
            if end < length && end > 0 && self.width(end - 1) == 2 && !self.is_protected(end) {
                self.set_cell(end, &CellData::null(fill.attr()));
            }
            while start < end && start < length {
                if !self.is_protected(start) {
                    self.set_cell(start, fill);
                }
                start += 1;
            }
            return;
        }
        if start > 0 && self.width(start - 1) == 2 {
            self.set_cell(start - 1, &CellData::null(fill.attr()));
        }
        if end < length && end > 0 && self.width(end - 1) == 2 {
            self.set_cell(end, &CellData::null(fill.attr()));
        }
        while start < end && start < length {
            self.set_cell(start, fill);
            start += 1;
        }
    }

    pub fn fill(&mut self, fill: &CellData, respect_protect: bool) {
        for index in 0..self.len() {
            if !respect_protect || !self.is_protected(index) {
                self.set_cell(index, fill);
            }
        }
    }

    /// Changes the number of cells: the new cells take `fill`, and the cells
    /// after the new end go.
    pub fn resize(&mut self, columns: usize, fill: &CellData) {
        let length = self.len();
        if columns > length {
            if fill.content == BLANK.content && fill.fg == 0 && fill.bg == 0 {
                if let Cells::Grid(cells) = &mut self.cells {
                    cells.resize(columns, BLANK);
                }
                self.columns = columns;
                return;
            }
            self.grid().resize(columns, Cell::default());
            self.columns = columns;
            for index in length..columns {
                self.set_cell(index, fill);
            }
        } else {
            match &mut self.cells {
                Cells::Grid(cells) => cells.truncate(columns),
                Cells::Plain(bytes) if bytes.len() <= columns => {}
                Cells::Styled { content, .. } if content.len() <= columns => {}
                _ => {
                    self.grid().truncate(columns);
                    self.cells.compact();
                }
            }
            self.columns = columns;
            self.combined.retain(|&index, _| index < columns);
            self.extended.retain(|&index, _| index < columns);
        }
    }

    /// The number of cells up to the last cell with content, wide cells
    /// counted in full.
    pub fn trimmed_length(&self) -> usize {
        let used = match &self.cells {
            Cells::Grid(cells) => cells.len(),
            Cells::Plain(bytes) => bytes.len(),
            Cells::Styled { content, .. } => content.len(),
        };
        for index in (0..used).rev() {
            let content = self.cells.at(index).content;
            if content & HAS_CONTENT != 0 {
                return index + (content >> WIDTH_SHIFT) as usize;
            }
        }
        0
    }

    /// Copies `length` cells of `source` from `from` to `to` in this line.
    pub fn copy_cells_from(&mut self, source: &Line, from: usize, to: usize, length: usize) {
        for i in 0..length {
            if from + i < source.len() {
                let cell = source.cell(from + i);
                self.set_cell(to + i, &cell);
            }
        }
    }
}

/// The screen of a terminal and, for the normal buffer, its scrollback.
#[derive(Clone, Debug)]
pub(super) struct Buffer {
    pub lines: VecDeque<Line>,
    /// The most lines: the rows and the scrollback.
    pub max_length: usize,
    pub history_bytes: usize,
    /// The index of the first line of the screen.
    pub ybase: usize,
    pub x: usize,
    pub y: usize,
    pub scroll_top: usize,
    pub scroll_bottom: usize,
    pub tabs: Vec<bool>,
    pub saved_x: usize,
    /// The index of the line of the saved cursor, from the first line.
    pub saved_y: usize,
    pub saved_attr: (u32, u32),
    pub saved_charset: Option<char>,
    has_scrollback: bool,
}

/// The distance between the default tab stops.
const TAB_WIDTH: usize = 8;

impl Buffer {
    pub fn new(columns: usize, rows: usize, scrollback: usize) -> Self {
        let mut buffer = Buffer {
            lines: VecDeque::new(),
            max_length: rows + scrollback,
            history_bytes: 0,
            ybase: 0,
            x: 0,
            y: 0,
            scroll_top: 0,
            scroll_bottom: rows - 1,
            tabs: Vec::new(),
            saved_x: 0,
            saved_y: 0,
            saved_attr: (0, 0),
            saved_charset: None,
            has_scrollback: scrollback > 0,
        };
        buffer.setup_tab_stops(columns);
        buffer
    }

    // Charge only rows above the viewport. At capacity the oldest row
    // will be removed by the same scroll.
    pub fn remember(&mut self, trim: bool) {
        if !self.has_scrollback {
            return;
        }
        if trim {
            self.history_bytes = self.history_bytes.saturating_sub(self.lines[0].bytes());
        }
        let line = &mut self.lines[self.ybase];
        line.pack();
        self.history_bytes += line.bytes();
    }

    fn shrink(&mut self) {
        if self.lines.capacity() > self.lines.len() * 2 {
            self.lines.shrink_to_fit();
        }
    }

    pub fn repack(&mut self) {
        self.shrink();
        self.history_bytes = 0;
        for line in self.lines.iter_mut().take(self.ybase) {
            line.pack();
            self.history_bytes += line.bytes();
        }
        for line in self.lines.iter_mut().skip(self.ybase) {
            line.age = 0;
        }
    }

    pub fn forget(&mut self, count: usize) {
        let n = count.min(self.ybase);
        for line in self.lines.drain(..n) {
            self.history_bytes = self.history_bytes.saturating_sub(line.bytes());
        }
        self.ybase -= n;
        self.saved_y = self.saved_y.saturating_sub(n);
        self.shrink();
    }

    pub fn first_bytes(&self) -> usize {
        if self.ybase == 0 {
            0
        } else {
            self.lines[0].bytes()
        }
    }

    pub fn has_scrollback(&self) -> bool {
        self.has_scrollback
    }

    /// Fills the screen with blank lines when the buffer has no lines.
    pub fn fill_viewport_rows(&mut self, columns: usize, rows: usize, attr: Attr) {
        if self.lines.is_empty() {
            let fill = CellData::null(attr);
            for _ in 0..rows {
                self.lines.push_back(Line::new(columns, &fill, false));
            }
        }
    }

    /// Empties the buffer, as `clear` of xterm.js does.
    pub fn clear(&mut self, columns: usize, rows: usize) {
        self.ybase = 0;
        self.y = 0;
        self.x = 0;
        self.lines.clear();
        self.history_bytes = 0;
        self.scroll_top = 0;
        self.scroll_bottom = rows - 1;
        self.setup_tab_stops(columns);
    }

    pub fn setup_tab_stops(&mut self, columns: usize) {
        self.tabs = (0..columns).map(|x| x % TAB_WIDTH == 0).collect();
    }

    /// Keeps the tab stops for a new number of columns, and adds the default
    /// stops after the last stop, as xterm.js does.
    pub fn resize_tab_stops(&mut self, columns: usize) {
        self.tabs.resize(columns, false);
        let mut x = columns;
        loop {
            if x == 0 {
                break;
            }
            x -= 1;
            if x == 0 || self.tabs[x] {
                break;
            }
        }
        for stop in (x..columns).step_by(TAB_WIDTH) {
            self.tabs[stop] = true;
        }
    }

    pub fn next_stop(&self, columns: usize) -> usize {
        let mut x = self.x as isize;
        loop {
            x += 1;
            if x >= columns as isize || self.tabs.get(x as usize).copied().unwrap_or(false) {
                break;
            }
        }
        (x.max(0) as usize).min(columns - 1)
    }

    pub fn prev_stop(&self, columns: usize) -> usize {
        let mut x = self.x as isize;
        loop {
            x -= 1;
            if x <= 0 || self.tabs.get(x as usize).copied().unwrap_or(false) {
                break;
            }
        }
        (x.max(0) as usize).min(columns - 1)
    }

    pub fn line(&self, y: usize) -> &Line {
        &self.lines[self.ybase + y]
    }

    pub fn line_mut(&mut self, y: usize) -> &mut Line {
        let index = self.ybase + y;
        &mut self.lines[index]
    }

    /// Inserts a line at an absolute index. A full buffer then drops its
    /// first line, as the circular list of xterm.js does.
    pub fn insert_line(&mut self, index: usize, line: Line) -> bool {
        self.lines.insert(index.min(self.lines.len()), line);
        if self.lines.len() > self.max_length {
            self.lines.pop_front();
            return true;
        }
        false
    }

    pub fn is_full(&self) -> bool {
        self.lines.len() >= self.max_length
    }
}
