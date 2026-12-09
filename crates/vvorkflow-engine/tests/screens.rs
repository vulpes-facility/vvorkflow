//! The screen bytes of the recorded outputs in `tests/screens/`.
//!
//! `records.txt` names each record, the columns and the rows of its terminal,
//! and each change of the size: `@<position>:<columns>x<rows>` changes the
//! size after that byte of the output. A record is the output of a real
//! program in a pseudo-terminal, or a short output that uses the sequences of
//! one part of the state. For each record, this test writes the output in parts
//! to one terminal, and keeps the size and the screen bytes at the end of each
//! part in `<name>.screens`. A Vitest test of
//! the desktop app (`apps/desktop/tests/terminal-screens.test.ts`) gives them
//! to xterm.js, and compares the two terminals.
//!
//! The committed screens MUST match the engine:
//! `VVORKFLOW_UPDATE_SCREENS=1 cargo test -p vvorkflow-engine --test screens`
//! writes them again.

use std::path::{Path, PathBuf};

use vvorkflow_engine::terminal::Terminal;

fn folder() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/screens")
}

struct Record {
    name: String,
    columns: u16,
    rows: u16,
    /// Each change of the size: the position, the columns, and the rows.
    resizes: Vec<(usize, u16, u16)>,
}

fn records() -> Vec<Record> {
    let index = std::fs::read_to_string(folder().join("records.txt")).unwrap();
    index
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            let mut fields = line.split_whitespace();
            let name = fields.next().unwrap().to_owned();
            let columns = fields.next().unwrap().parse().unwrap();
            let rows = fields.next().unwrap().parse().unwrap();
            let resizes = fields
                .map(|field| {
                    let (position, size) = field.trim_start_matches('@').split_once(':').unwrap();
                    let (columns, rows) = size.split_once('x').unwrap();
                    (
                        position.parse().unwrap(),
                        columns.parse().unwrap(),
                        rows.parse().unwrap(),
                    )
                })
                .collect();
            Record {
                name,
                columns,
                rows,
                resizes,
            }
        })
        .collect()
}

/// The ends of the parts: evenly spaced, and also inside the first escape
/// sequences and the first characters of more than one byte, and at each
/// change of the size.
fn positions(output: &[u8], resizes: &[(usize, u16, u16)]) -> Vec<usize> {
    let length = output.len();
    let step = (length / 32).max(1);
    let mut positions: Vec<usize> = (0..=length).step_by(step).collect();
    positions.push(length);
    let escapes = output
        .iter()
        .enumerate()
        .filter(|(_, b)| **b == 0x1B)
        .take(12);
    for (at, _) in escapes {
        positions.extend(
            [at + 1, at + 2, at + 3]
                .into_iter()
                .filter(|&p| p <= length),
        );
    }
    let leads = output
        .iter()
        .enumerate()
        .filter(|(_, b)| **b >= 0xC0)
        .take(6);
    for (at, _) in leads {
        positions.extend([at + 1, at + 2].into_iter().filter(|&p| p <= length));
    }
    positions.extend(resizes.iter().map(|&(position, _, _)| position));
    positions.sort_unstable();
    positions.dedup();
    positions
}

/// The screens of one record: for each position, a line with the position,
/// the size, and the length of the screen bytes, then the screen bytes and a
/// line feed. At a change of the size, the screen is the one after it.
fn screens(record: &Record, output: &[u8]) -> Vec<u8> {
    let mut terminal = Terminal::new(record.columns, record.rows);
    let mut out = Vec::new();
    let mut written = 0;
    for position in positions(output, &record.resizes) {
        terminal.write(&output[written..position]);
        written = position;
        for &(at, columns, rows) in &record.resizes {
            if at == position {
                terminal.resize(columns, rows);
            }
        }
        let screen = terminal.screen();
        let (columns, rows) = (terminal.columns(), terminal.rows());
        out.extend_from_slice(format!("{position} {columns} {rows} {}\n", screen.len()).as_bytes());
        out.extend_from_slice(&screen);
        out.push(b'\n');
    }
    out
}

#[test]
fn the_committed_screens_are_current() {
    let update = std::env::var_os("VVORKFLOW_UPDATE_SCREENS").is_some();
    let mut stale = Vec::new();
    for record in records() {
        let name = &record.name;
        let output = std::fs::read(folder().join(format!("{name}.out"))).unwrap();
        let current = screens(&record, &output);
        let path = folder().join(format!("{name}.screens"));
        if update {
            std::fs::write(&path, &current).unwrap();
        }
        if std::fs::read(&path).unwrap_or_default() != current {
            stale.push(name.clone());
        }
    }
    assert!(
        stale.is_empty(),
        "the screens of {stale:?} are out of date: run `VVORKFLOW_UPDATE_SCREENS=1 cargo test -p vvorkflow-engine --test screens`"
    );
}
