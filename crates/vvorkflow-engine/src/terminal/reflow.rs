//! The reflow of the normal buffer at a change of the columns: the lines that
//! wrap join again, and wrap at the new width, as `_reflowLarger` and
//! `_reflowSmaller` of the buffer of xterm.js 6.0.0 do it (MIT License,
//! Copyright (c) 2018 The xterm.js authors). As in xterm.js with its default
//! options, the lines of the cursor do not move.

use super::buffer::{Buffer, CellData, Line};

fn null() -> CellData {
    CellData::null(Default::default())
}

/// Copies `length` cells of `lines[from_line]` from `from` to `lines[to_line]`
/// at `to`. The two lines can be one line.
fn copy(
    lines: &mut [Line],
    from_line: usize,
    from: usize,
    to_line: usize,
    to: usize,
    length: usize,
) {
    let cells: Vec<CellData> = (from..from + length)
        .map(|x| {
            if x < lines[from_line].len() {
                lines[from_line].cell(x)
            } else {
                null()
            }
        })
        .collect();
    for (i, cell) in cells.iter().enumerate() {
        lines[to_line].set_cell(to + i, cell);
    }
}

/// The cells of line `i` of a group of wrapped lines that hold its text: the
/// last line to its last cell with content, each other line to its end, but
/// one cell less when a wide character wrapped early from it.
fn wrapped_length(lines: &[Line], i: usize, columns: usize) -> usize {
    if i + 1 == lines.len() {
        return lines[i].trimmed_length();
    }
    let ends_in_null = !lines[i].has_content(columns - 1) && lines[i].width(columns - 1) == 1;
    let next_starts_wide = lines[i + 1].width(0) == 2;
    if ends_in_null && next_starts_wide {
        columns - 1
    } else {
        columns
    }
}

pub(super) fn reflow(buffer: &mut Buffer, old_columns: usize, columns: usize, rows: usize) {
    if old_columns == columns {
        return;
    }
    if columns > old_columns {
        reflow_larger(buffer, old_columns, columns, rows);
    } else {
        reflow_smaller(buffer, old_columns, columns, rows);
    }
}

fn reflow_larger(buffer: &mut Buffer, old_columns: usize, columns: usize, rows: usize) {
    let cursor = buffer.ybase + buffer.y;
    let mut to_remove: Vec<(usize, usize)> = Vec::new();
    let mut y = 0;
    while y + 1 < buffer.lines.len() {
        let mut i = y + 1;
        if !buffer.lines[i].wrapped {
            y += 1;
            continue;
        }
        while i < buffer.lines.len() && buffer.lines[i].wrapped {
            i += 1;
        }
        let count = i - y;
        if cursor >= y && cursor < i {
            y += count;
            continue;
        }
        let mut lines: Vec<Line> = buffer.lines.range(y..i).cloned().collect();
        let mut dest_line = 0;
        let mut dest_col = wrapped_length(&lines, 0, old_columns);
        let mut src_line = 1;
        let mut src_col = 0;
        while src_line < lines.len() {
            let src_length = wrapped_length(&lines, src_line, old_columns);
            let n = src_length.saturating_sub(src_col).min(columns - dest_col);
            copy(&mut lines, src_line, src_col, dest_line, dest_col, n);
            dest_col += n;
            if dest_col == columns {
                dest_line += 1;
                dest_col = 0;
            }
            src_col += n;
            if src_col >= src_length {
                src_line += 1;
                src_col = 0;
            }
            if dest_col == 0 && dest_line != 0 && lines[dest_line - 1].width(columns - 1) == 2 {
                copy(
                    &mut lines,
                    dest_line - 1,
                    columns - 1,
                    dest_line,
                    dest_col,
                    1,
                );
                dest_col += 1;
                lines[dest_line - 1].set_cell(columns - 1, &null());
            }
        }
        lines[dest_line].replace_cells(dest_col, columns, &null(), false);
        let mut remove = 0;
        for k in (1..lines.len()).rev() {
            if k > dest_line || lines[k].trimmed_length() == 0 {
                remove += 1;
            } else {
                break;
            }
        }
        for (k, line) in lines.into_iter().enumerate() {
            buffer.lines[y + k] = line;
        }
        if remove > 0 {
            to_remove.push((y + count - remove, remove));
        }
        y += count;
    }
    if to_remove.is_empty() {
        return;
    }
    let mut removed = 0;
    for &(start, count) in to_remove.iter().rev() {
        buffer.lines.drain(start..start + count);
        removed += count;
    }
    // Pull lines down from the scrollback for the removed lines.
    for _ in 0..removed {
        if buffer.ybase == 0 {
            if buffer.y > 0 {
                buffer.y -= 1;
            }
            if buffer.lines.len() < rows {
                buffer.lines.push_back(Line::new(columns, &null(), false));
            }
        } else {
            buffer.ybase -= 1;
        }
    }
    buffer.saved_y = buffer.saved_y.saturating_sub(removed);
}

/// The lengths of the lines of a group of wrapped lines at the new width.
fn new_line_lengths(
    lines: &[Line],
    old_columns: usize,
    columns: usize,
    keep: usize,
) -> std::collections::VecDeque<usize> {
    let needed: usize = (0..lines.len())
        .map(|i| wrapped_length(lines, i, old_columns))
        .sum();
    let mut lengths = std::collections::VecDeque::new();
    let mut src_col = 0;
    let mut src_line = 0;
    let mut available = 0;
    while available < needed {
        // A 500-column wrapped group can expand to millions of rows.
        // The copy runs backwards and only needs the tail that can fit.
        if lengths.len() == keep {
            lengths.pop_front();
        }
        if needed - available < columns {
            lengths.push_back(needed - available);
            break;
        }
        src_col += columns;
        let old_length = wrapped_length(lines, src_line, old_columns);
        if src_col > old_length {
            src_col -= old_length;
            src_line += 1;
        }
        let ends_wide =
            src_col >= 1 && src_line < lines.len() && lines[src_line].width(src_col - 1) == 2;
        if ends_wide {
            src_col -= 1;
        }
        let length = if ends_wide { columns - 1 } else { columns };
        lengths.push_back(length);
        available += length;
    }
    lengths
}

fn reflow_smaller(buffer: &mut Buffer, old_columns: usize, columns: usize, rows: usize) {
    let mut inserts: Vec<(usize, Vec<Line>)> = Vec::new();
    let mut count_to_insert = 0;
    let mut y = buffer.lines.len();
    while y > 0 {
        if buffer.lines.len() - y + count_to_insert >= buffer.max_length {
            break;
        }
        y -= 1;
        let line = &buffer.lines[y];
        if !line.wrapped && line.trimmed_length() <= columns {
            continue;
        }
        let end = y + 1;
        while buffer.lines[y].wrapped && y > 0 {
            y -= 1;
        }
        let count = end - y;
        let cursor = buffer.ybase + buffer.y;
        if cursor >= y && cursor < end {
            continue;
        }
        let mut lines: Vec<Line> = buffer.lines.range(y..end).cloned().collect();
        let last_length = lines[count - 1].trimmed_length();
        let lengths = new_line_lengths(&lines, old_columns, columns, buffer.max_length);
        if lengths.len() < count {
            continue;
        }
        let to_add = lengths.len() - count;
        let length = buffer.lines.len();
        let trimmed = if buffer.ybase == 0 && buffer.y + 1 != length {
            (buffer.y + to_add).saturating_sub(buffer.max_length)
        } else {
            (length + to_add).saturating_sub(buffer.max_length)
        };
        // Split rows keep the age of the original group relative to
        // other sessions when they enter the shared eviction order.
        let age = lines[count - 1].age;
        for _ in 0..to_add {
            let mut line = Line::new(columns, &null(), true);
            line.age = age;
            lines.push(line);
        }

        let mut dest_line = lengths.len() as isize - 1;
        let mut dest_col = lengths[dest_line as usize];
        if dest_col == 0 {
            dest_line -= 1;
            dest_col = lengths.get(dest_line.max(0) as usize).copied().unwrap_or(0);
        }
        let mut src_line = count as isize - 1;
        let mut src_col = last_length;
        while src_line >= 0 {
            if dest_line < 0 {
                break;
            }
            let n = src_col.min(dest_col);
            copy(
                &mut lines,
                src_line as usize,
                src_col - n,
                dest_line as usize,
                dest_col - n,
                n,
            );
            dest_col -= n;
            if dest_col == 0 {
                dest_line -= 1;
                dest_col = if dest_line >= 0 {
                    lengths[dest_line as usize]
                } else {
                    0
                };
            }
            src_col -= n;
            if src_col == 0 {
                src_line -= 1;
                src_col = wrapped_length(&lines, src_line.max(0) as usize, old_columns);
            }
        }
        for (i, line) in lines.iter_mut().enumerate() {
            if let Some(&length) = lengths.get(i)
                && length < columns
            {
                line.set_cell(length, &null());
            }
        }

        let mut adjustments = to_add.saturating_sub(trimmed);
        while adjustments > 0 {
            adjustments -= 1;
            if buffer.ybase == 0 {
                if buffer.y + 1 < rows {
                    buffer.y += 1;
                    buffer.lines.pop_back();
                } else {
                    buffer.ybase += 1;
                }
            } else if buffer.ybase + rows
                < buffer
                    .max_length
                    .min(buffer.lines.len() + count_to_insert + to_add)
            {
                buffer.ybase += 1;
            }
        }
        buffer.saved_y = (buffer.saved_y + to_add).min(buffer.ybase + rows - 1);

        for line in &mut lines {
            if line.age != 0 {
                line.pack();
            }
        }
        let added = lines.split_off(count);
        for (k, line) in lines.into_iter().enumerate() {
            if let Some(slot) = buffer.lines.get_mut(y + k) {
                *slot = line;
            }
        }
        if !added.is_empty() {
            count_to_insert += added.len();
            inserts.push((y + count, added));
        }
    }
    if inserts.is_empty() {
        return;
    }
    // Put each group of new lines after its group, and keep the last lines
    // within the length of the buffer.
    let old = std::mem::take(&mut buffer.lines);
    let mut inserts = inserts.into_iter().rev().peekable();
    for (index, line) in old.into_iter().enumerate() {
        while let Some((at, _)) = inserts.peek() {
            if *at > index {
                break;
            }
            if let Some((_, added)) = inserts.next() {
                buffer.lines.extend(added);
            }
        }
        buffer.lines.push_back(line);
    }
    for (_, added) in inserts {
        buffer.lines.extend(added);
    }
    let over = buffer.lines.len().saturating_sub(buffer.max_length);
    buffer.lines.drain(..over);
}
