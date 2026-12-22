//! The UTF-8 decoder and the escape sequence parser, as xterm.js 6.0.0 has
//! them (MIT License, Copyright (c) 2018 The xterm.js authors): the parser of
//! a VT500 terminal by Paul Williams, over the code points that the decoder
//! makes, with the parameters, the OSC strings, and the limits of xterm.js.
//!
//! The parser also keeps the part of the sequence that is not complete yet,
//! so that the screen bytes can end with it ([`Parser::pending`]).

/// The most parameters of one sequence, and the most sub-parameters.
const MAX_PARAMS: usize = 32;
const MAX_SUB_PARAMS: usize = 32;
/// The largest value of a parameter.
const MAX_VALUE: i32 = 0x7FFF_FFFF;
/// The most code points of an OSC payload. A longer OSC does nothing.
const OSC_PAYLOAD_LIMIT: usize = 10_000_000;
/// The most bytes of the part of a sequence that the parser keeps for the
/// screen bytes.
pub(super) const PENDING_LIMIT: usize = 4096;
/// The most bytes of an OSC payload that the parser keeps: the limit of a title.
pub(super) const OSC_KEEP: usize = 1024;
/// The most bytes of the prefix and the intermediates of a sequence that the
/// parser keeps. xterm.js finds the handler of a sequence from its last 3 such
/// bytes, and no handler has more than a prefix and 2 intermediates. So a
/// sequence with 4 or more does nothing in xterm.js and in the engine, and so
/// does a sequence that starts with the 4 kept bytes.
const COLLECT_LIMIT: usize = 4;

/// The parameters of a CSI or a DCS sequence. A missing parameter is 0, and a
/// missing sub-parameter is -1, as in xterm.js.
#[derive(Clone, Debug, Default)]
pub(super) struct Params {
    values: Vec<i32>,
    sub_values: Vec<i32>,
    /// For each parameter, the range of its sub-parameters in `sub_values`.
    sub_ranges: Vec<(usize, usize)>,
    reject_digits: bool,
    reject_sub_digits: bool,
    digit_is_sub: bool,
}

impl Params {
    fn reset(&mut self) {
        self.values.clear();
        self.sub_values.clear();
        self.sub_ranges.clear();
        self.reject_digits = false;
        self.reject_sub_digits = false;
        self.digit_is_sub = false;
        self.add_param(0);
    }

    fn add_param(&mut self, value: i32) {
        self.digit_is_sub = false;
        if self.values.len() >= MAX_PARAMS {
            self.reject_digits = true;
            return;
        }
        let at = self.sub_values.len();
        self.sub_ranges.push((at, at));
        self.values.push(value);
    }

    fn add_sub_param(&mut self, value: i32) {
        self.digit_is_sub = true;
        if self.values.is_empty() {
            return;
        }
        if self.reject_digits || self.sub_values.len() >= MAX_SUB_PARAMS {
            self.reject_sub_digits = true;
            return;
        }
        self.sub_values.push(value);
        if let Some(range) = self.sub_ranges.last_mut() {
            range.1 += 1;
        }
    }

    fn add_digit(&mut self, digit: i32) {
        if self.reject_digits || (self.digit_is_sub && self.reject_sub_digits) {
            return;
        }
        let store = if self.digit_is_sub {
            &mut self.sub_values
        } else {
            &mut self.values
        };
        let Some(current) = store.last_mut() else {
            return;
        };
        *current = if *current == -1 {
            digit
        } else {
            (i64::from(*current) * 10 + i64::from(digit)).min(i64::from(MAX_VALUE)) as i32
        };
    }

    pub fn len(&self) -> usize {
        self.values.len()
    }

    /// The parameter at `index`, or 0 when it is missing.
    pub fn get(&self, index: usize) -> i32 {
        self.values.get(index).copied().unwrap_or(0)
    }

    pub fn has_sub_params(&self, index: usize) -> bool {
        self.sub_ranges
            .get(index)
            .is_some_and(|&(start, end)| end > start)
    }

    pub fn sub_params(&self, index: usize) -> &[i32] {
        match self.sub_ranges.get(index) {
            Some(&(start, end)) => &self.sub_values[start..end],
            None => &[],
        }
    }

    /// Bytes that put a new parser in the same state of the parameters.
    fn encode(&self, out: &mut Vec<u8>) {
        for (index, value) in self.values.iter().enumerate() {
            if index > 0 {
                out.push(b';');
            }
            if *value != 0 || self.has_sub_params(index) {
                out.extend_from_slice(value.to_string().as_bytes());
            }
            for sub in self.sub_params(index) {
                out.push(b':');
                if *sub != -1 {
                    out.extend_from_slice(sub.to_string().as_bytes());
                }
            }
        }
        if self.reject_digits {
            out.push(b';');
        }
    }
}

/// The OSC string that the parser reads.
#[derive(Clone, Debug, Default)]
pub(super) struct Osc {
    /// The number before the first `;`, or none.
    pub id: Option<u32>,
    /// The first [`OSC_KEEP`] bytes of the payload, cut at a character.
    pub payload: String,
    /// The code points of the payload.
    length: usize,
    state: OscState,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum OscState {
    #[default]
    Id,
    Payload,
    Abort,
}

impl Osc {
    fn start(&mut self) {
        *self = Osc::default();
    }

    fn put(&mut self, code: u32) {
        match self.state {
            OscState::Abort => {}
            OscState::Id => {
                if code == u32::from(b';') {
                    self.state = OscState::Payload;
                } else if (0x30..=0x39).contains(&code) {
                    let id = self.id.unwrap_or(0);
                    self.id = Some(id.saturating_mul(10).saturating_add(code - 0x30));
                } else {
                    self.state = OscState::Abort;
                }
            }
            OscState::Payload => {
                self.length += 1;
                if let Some(c) = char::from_u32(code)
                    && self.payload.len() + c.len_utf8() <= OSC_KEEP
                {
                    self.payload.push(c);
                }
            }
        }
    }

    /// True when a handler of xterm.js gets the string: the OSC was not
    /// aborted, and its payload is within the limit.
    pub fn complete(&self) -> bool {
        self.state != OscState::Abort && self.length <= OSC_PAYLOAD_LIMIT
    }
}

/// What the parser does with the code points.
pub(super) trait Perform {
    fn print(&mut self, data: &[u32]);
    fn execute(&mut self, code: u32);
    /// A CSI sequence: its parameters, its prefix and intermediate bytes in
    /// their order, and its final byte.
    fn csi_dispatch(&mut self, params: &Params, collect: &[u8], code: u32);
    fn esc_dispatch(&mut self, collect: &[u8], code: u32);
    /// The end of an OSC string. `success` is false for an OSC that CAN or
    /// SUB ends.
    fn osc_end(&mut self, osc: &Osc, success: bool);
    /// The end of a DCS string, which the engine ignores.
    fn dcs_end(&mut self);
    /// The end of each CSI sequence, OSC, DCS, and APC string, after its
    /// dispatch: `start` is its bytes before `end`, the final byte or the
    /// terminator. `complete` is false for a sequence that was longer than
    /// the part that the parser keeps, or that CAN or SUB ended.
    fn sequence_end(&mut self, _start: &[u8], _end: &[u8], _complete: bool) {}
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum State {
    #[default]
    Ground,
    Escape,
    EscapeIntermediate,
    CsiEntry,
    CsiParam,
    CsiIntermediate,
    CsiIgnore,
    SosPmApcString,
    OscString,
    DcsEntry,
    DcsParam,
    DcsIgnore,
    DcsIntermediate,
    DcsPassthrough,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Action {
    Ignore,
    Error,
    Print,
    Execute,
    OscStart,
    OscPut,
    OscEnd,
    CsiDispatch,
    Param,
    Collect,
    EscDispatch,
    Clear,
    DcsHook,
    DcsPut,
    DcsUnhook,
}

fn is_executable(code: u32) -> bool {
    code <= 0x17 || code == 0x19 || (0x1c..=0x1f).contains(&code)
}

/// The transition of the VT500 table of xterm.js, for one code point. A code
/// point from 0xA0 counts as 0xA0, the non-ASCII printable.
fn transition(state: State, code: u32) -> (Action, State) {
    use Action as A;
    use State as S;
    let code = code.min(0xA0);
    // The transitions of each state.
    match code {
        0x18 | 0x1A | 0x80..=0x8F | 0x91..=0x97 | 0x99 | 0x9A => {
            // In a string, CAN and SUB end the string.
            return match state {
                S::OscString if code == 0x18 || code == 0x1A => (A::OscEnd, S::Ground),
                S::DcsPassthrough if code == 0x18 || code == 0x1A => (A::DcsUnhook, S::Ground),
                _ => (A::Execute, S::Ground),
            };
        }
        0x9C => {
            return match state {
                S::OscString => (A::OscEnd, S::Ground),
                S::DcsPassthrough => (A::DcsUnhook, S::Ground),
                _ => (A::Ignore, S::Ground),
            };
        }
        0x1B => {
            return match state {
                S::OscString => (A::OscEnd, S::Ground),
                S::DcsPassthrough => (A::DcsUnhook, S::Ground),
                _ => (A::Clear, S::Escape),
            };
        }
        0x9D => return (A::OscStart, S::OscString),
        0x98 | 0x9E | 0x9F => return (A::Ignore, S::SosPmApcString),
        0x9B => return (A::Clear, S::CsiEntry),
        0x90 => return (A::Clear, S::DcsEntry),
        _ => {}
    }
    match state {
        S::Ground => match code {
            0x20..=0x7E | 0xA0 => (A::Print, S::Ground),
            _ if is_executable(code) => (A::Execute, S::Ground),
            _ => (A::Error, S::Ground),
        },
        S::Escape => match code {
            _ if is_executable(code) => (A::Execute, S::Escape),
            0x7F => (A::Ignore, S::Escape),
            0x5D => (A::OscStart, S::OscString),
            0x58 | 0x5E | 0x5F => (A::Ignore, S::SosPmApcString),
            0x5B => (A::Clear, S::CsiEntry),
            0x50 => (A::Clear, S::DcsEntry),
            0x20..=0x2F => (A::Collect, S::EscapeIntermediate),
            0x30..=0x4F | 0x51..=0x57 | 0x59 | 0x5A | 0x5C | 0x60..=0x7E => {
                (A::EscDispatch, S::Ground)
            }
            _ => (A::Error, S::Ground),
        },
        S::EscapeIntermediate => match code {
            _ if is_executable(code) => (A::Execute, S::EscapeIntermediate),
            0x7F => (A::Ignore, S::EscapeIntermediate),
            0x20..=0x2F => (A::Collect, S::EscapeIntermediate),
            0x30..=0x7E => (A::EscDispatch, S::Ground),
            _ => (A::Error, S::Ground),
        },
        S::CsiEntry => match code {
            _ if is_executable(code) => (A::Execute, S::CsiEntry),
            0x7F => (A::Ignore, S::CsiEntry),
            0x40..=0x7E => (A::CsiDispatch, S::Ground),
            0x30..=0x3B => (A::Param, S::CsiParam),
            0x3C..=0x3F => (A::Collect, S::CsiParam),
            0x20..=0x2F => (A::Collect, S::CsiIntermediate),
            _ => (A::Error, S::Ground),
        },
        S::CsiParam => match code {
            _ if is_executable(code) => (A::Execute, S::CsiParam),
            0x7F => (A::Ignore, S::CsiParam),
            0x30..=0x3B => (A::Param, S::CsiParam),
            0x40..=0x7E => (A::CsiDispatch, S::Ground),
            0x3C..=0x3F => (A::Ignore, S::CsiIgnore),
            0x20..=0x2F => (A::Collect, S::CsiIntermediate),
            _ => (A::Error, S::Ground),
        },
        S::CsiIgnore => match code {
            _ if is_executable(code) => (A::Execute, S::CsiIgnore),
            0x20..=0x3F | 0x7F | 0xA0 => (A::Ignore, S::CsiIgnore),
            0x40..=0x7E => (A::Ignore, S::Ground),
            _ => (A::Error, S::Ground),
        },
        S::CsiIntermediate => match code {
            _ if is_executable(code) => (A::Execute, S::CsiIntermediate),
            0x7F => (A::Ignore, S::CsiIntermediate),
            0x20..=0x2F => (A::Collect, S::CsiIntermediate),
            0x30..=0x3F => (A::Ignore, S::CsiIgnore),
            0x40..=0x7E => (A::CsiDispatch, S::Ground),
            _ => (A::Error, S::Ground),
        },
        S::SosPmApcString => match code {
            0x20..=0x7F => (A::Ignore, S::SosPmApcString),
            _ if is_executable(code) => (A::Ignore, S::SosPmApcString),
            _ => (A::Error, S::Ground),
        },
        S::OscString => match code {
            0x07 => (A::OscEnd, S::Ground),
            0x20..=0x7F | 0xA0 => (A::OscPut, S::OscString),
            _ if code <= 0x1F => (A::Ignore, S::OscString),
            _ => (A::Error, S::Ground),
        },
        S::DcsEntry => match code {
            _ if is_executable(code) => (A::Ignore, S::DcsEntry),
            0x7F => (A::Ignore, S::DcsEntry),
            0x20..=0x2F => (A::Collect, S::DcsIntermediate),
            0x30..=0x3B => (A::Param, S::DcsParam),
            0x3C..=0x3F => (A::Collect, S::DcsParam),
            0x40..=0x7E => (A::DcsHook, S::DcsPassthrough),
            _ => (A::Error, S::Ground),
        },
        S::DcsIgnore => match code {
            _ if is_executable(code) => (A::Ignore, S::DcsIgnore),
            0x20..=0x7F | 0xA0 => (A::Ignore, S::DcsIgnore),
            _ => (A::Error, S::Ground),
        },
        S::DcsParam => match code {
            _ if is_executable(code) => (A::Ignore, S::DcsParam),
            0x7F => (A::Ignore, S::DcsParam),
            0x30..=0x3B => (A::Param, S::DcsParam),
            0x3C..=0x3F => (A::Ignore, S::DcsIgnore),
            0x20..=0x2F => (A::Collect, S::DcsIntermediate),
            0x40..=0x7E => (A::DcsHook, S::DcsPassthrough),
            _ => (A::Error, S::Ground),
        },
        S::DcsIntermediate => match code {
            _ if is_executable(code) => (A::Ignore, S::DcsIntermediate),
            0x7F => (A::Ignore, S::DcsIntermediate),
            0x20..=0x2F => (A::Collect, S::DcsIntermediate),
            0x30..=0x3F => (A::Ignore, S::DcsIgnore),
            0x40..=0x7E => (A::DcsHook, S::DcsPassthrough),
            _ => (A::Error, S::Ground),
        },
        S::DcsPassthrough => match code {
            _ if is_executable(code) => (A::DcsPut, S::DcsPassthrough),
            0x20..=0x7E | 0xA0 => (A::DcsPut, S::DcsPassthrough),
            0x7F => (A::Ignore, S::DcsPassthrough),
            _ => (A::Error, S::Ground),
        },
    }
}

/// The UTF-8 decoder of xterm.js: it drops each byte that is not valid UTF-8,
/// and the byte order mark, and keeps the start of a character that the next
/// output completes.
#[derive(Clone, Debug, Default)]
struct Decoder {
    interim: Vec<u8>,
}

impl Decoder {
    fn decode(&mut self, input: &[u8], out: &mut Vec<u32>) {
        let mut bytes = std::mem::take(&mut self.interim);
        bytes.extend_from_slice(input);
        let length = bytes.len();
        let mut i = 0;
        while i < length {
            let byte1 = u32::from(bytes[i]);
            i += 1;
            if byte1 < 0x80 {
                out.push(byte1);
                continue;
            }
            let needed = match byte1 {
                _ if byte1 & 0xE0 == 0xC0 => 1,
                _ if byte1 & 0xF0 == 0xE0 => 2,
                _ if byte1 & 0xF8 == 0xF0 => 3,
                // An illegal byte: skip it.
                _ => continue,
            };
            let mut code = byte1 & [0x1F, 0x0F, 0x07][needed - 1];
            let mut valid = true;
            for k in 0..needed {
                if i >= length {
                    // The output ends inside the character: keep its start.
                    self.interim = bytes[i - 1 - k..].to_vec();
                    return;
                }
                let next = u32::from(bytes[i]);
                if next & 0xC0 != 0x80 {
                    // A wrong continuation: drop the start, read this byte again.
                    valid = false;
                    break;
                }
                i += 1;
                code = code << 6 | (next & 0x3F);
            }
            if !valid {
                continue;
            }
            match needed {
                1 if code < 0x80 => {
                    // An overlong form: read the last byte again.
                    i -= 1;
                }
                2 if code < 0x800 || (0xD800..=0xDFFF).contains(&code) || code == 0xFEFF => {}
                3 if !(0x1_0000..=0x10_FFFF).contains(&code) => {}
                _ => out.push(code),
            }
        }
    }
}

/// The parser: the decoder, the state machine, and the part of the current
/// sequence that is not complete.
#[derive(Clone, Debug, Default)]
pub(super) struct Parser {
    decoder: Decoder,
    state: State,
    params: Params,
    collect: Vec<u8>,
    osc: Osc,
    /// The bytes of the current sequence, from its start, while they are at
    /// most [`PENDING_LIMIT`].
    pending: Vec<u8>,
    /// The first bytes of the current sequence, up to the end of its
    /// introducer and at most [`PENDING_LIMIT`], kept when `pending` grows too
    /// long.
    introducer: Vec<u8>,
    introducer_done: bool,
    overflow: bool,
    codes: Vec<u32>,
}

impl Parser {
    pub fn new() -> Self {
        let mut parser = Parser::default();
        parser.params.reset();
        parser
    }

    pub fn advance(&mut self, perform: &mut impl Perform, bytes: &[u8]) {
        let mut codes = std::mem::take(&mut self.codes);
        codes.clear();
        self.decoder.decode(bytes, &mut codes);
        let length = codes.len();
        let mut i = 0;
        while i < length {
            let code = codes[i];
            let (action, next) = transition(self.state, code);
            match action {
                Action::Print => {
                    let mut end = i + 1;
                    while end < length {
                        let c = codes[end];
                        if c < 0x20 || (c > 0x7E && c < 0xA0) {
                            break;
                        }
                        end += 1;
                    }
                    perform.print(&codes[i..end]);
                    i = end - 1;
                }
                Action::Execute => perform.execute(code),
                Action::Ignore | Action::Error => {}
                Action::CsiDispatch => {
                    perform.csi_dispatch(&self.params, &self.collect, code);
                    let mut utf8 = [0; 4];
                    let end = char::from_u32(code)
                        .map_or(&[][..], |c| c.encode_utf8(&mut utf8).as_bytes());
                    perform.sequence_end(&self.pending, end, !self.overflow);
                }
                Action::Param => match code {
                    0x3B => self.params.add_param(0),
                    0x3A => self.params.add_sub_param(-1),
                    _ => self.params.add_digit(code as i32 - 0x30),
                },
                Action::Collect if self.collect.len() < COLLECT_LIMIT => {
                    self.collect.push(code as u8);
                }
                Action::Collect => {}
                Action::EscDispatch => perform.esc_dispatch(&self.collect, code),
                Action::Clear => {
                    self.params.reset();
                    self.collect.clear();
                }
                Action::DcsHook | Action::DcsPut => {}
                Action::DcsUnhook => {
                    perform.dcs_end();
                    let complete = !self.overflow && code != 0x18 && code != 0x1A;
                    perform.sequence_end(&self.pending, b"\x1b\\", complete);
                    self.params.reset();
                    self.collect.clear();
                }
                Action::OscStart => self.osc.start(),
                Action::OscPut => self.osc.put(code),
                Action::OscEnd => {
                    let complete = code != 0x18 && code != 0x1A;
                    perform.osc_end(&self.osc, complete);
                    perform.sequence_end(&self.pending, b"\x07", complete && !self.overflow);
                    self.osc = Osc::default();
                    self.params.reset();
                    self.collect.clear();
                }
            }
            // The end of an APC, PM, or SOS string, which only ST or ESC
            // completes.
            if self.state == State::SosPmApcString && next != State::SosPmApcString {
                let complete = !self.overflow && (code == 0x1B || code == 0x9C);
                perform.sequence_end(&self.pending, b"\x1b\\", complete);
            }
            // ESC after a string ends the string, and starts an escape.
            let next = if code == 0x1B && matches!(action, Action::OscEnd | Action::DcsUnhook) {
                State::Escape
            } else {
                next
            };
            self.note_pending(action, next, code);
            self.state = next;
            i += 1;
        }
        self.codes = codes;
    }

    fn clear_pending(&mut self) {
        self.pending.clear();
        self.introducer.clear();
        self.introducer_done = false;
        self.overflow = false;
    }

    /// Keeps the code points of the sequence that is not complete. ESC and
    /// each C1 introducer start a new sequence. An executed control is done
    /// already, so it is not part of the sequence.
    fn note_pending(&mut self, action: Action, next: State, code: u32) {
        if next == State::Ground {
            self.clear_pending();
            return;
        }
        if code == 0x1B || matches!(code, 0x90 | 0x98 | 0x9B | 0x9D | 0x9E | 0x9F) {
            self.clear_pending();
        }
        if action == Action::Execute {
            return;
        }
        let mut utf8 = [0; 4];
        let bytes = char::from_u32(code).map_or(&[][..], |c| c.encode_utf8(&mut utf8).as_bytes());
        if !self.introducer_done {
            self.introducer_done = self.introducer.len() + bytes.len() > PENDING_LIMIT;
            if !self.introducer_done {
                self.introducer.extend_from_slice(bytes);
                self.introducer_done = matches!(next, State::OscString | State::SosPmApcString)
                    || action == Action::DcsHook;
            }
        }
        if self.overflow {
            return;
        }
        if self.pending.len() + bytes.len() > PENDING_LIMIT {
            self.overflow = true;
            self.pending.clear();
            return;
        }
        self.pending.extend_from_slice(bytes);
    }

    /// The bytes that put a new parser in the state of this parser, as far as
    /// a terminal reads them: the part of the sequence that is not complete,
    /// then the start of a character that is not complete.
    pub fn pending(&self) -> Vec<u8> {
        let mut out = Vec::new();
        if self.state != State::Ground {
            if !self.overflow {
                out.extend_from_slice(&self.pending);
            } else {
                match self.state {
                    // A long string: its start, so that the terminal reads
                    // the rest as a string and not as text.
                    State::OscString
                    | State::SosPmApcString
                    | State::DcsPassthrough
                    | State::DcsIgnore => {
                        out.extend_from_slice(&self.introducer);
                    }
                    // A long CSI: its parameters as the parser keeps them.
                    State::CsiParam | State::CsiIntermediate | State::CsiEntry => {
                        out.extend_from_slice(b"\x1b[");
                        let (prefix, intermediates): (Vec<u8>, Vec<u8>) = self
                            .collect
                            .iter()
                            .partition(|&&b| (0x3C..=0x3F).contains(&b));
                        out.extend_from_slice(&prefix);
                        self.params.encode(&mut out);
                        out.extend_from_slice(&intermediates);
                    }
                    State::CsiIgnore => out.extend_from_slice(b"\x1b[??"),
                    _ => out.extend_from_slice(&self.introducer),
                }
            }
        }
        out.extend_from_slice(&self.decoder.interim);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode(chunks: &[&[u8]]) -> Vec<u32> {
        let mut decoder = Decoder::default();
        let mut out = Vec::new();
        for chunk in chunks {
            decoder.decode(chunk, &mut out);
        }
        out
    }

    /// The decoder drops what xterm.js drops, and joins a character that two
    /// writes split.
    #[test]
    fn the_decoder_reads_utf8_as_xterm_js() {
        assert_eq!(decode(&["가".as_bytes()]), vec![0xAC00]);
        let bytes = "가".as_bytes();
        assert_eq!(
            decode(&[&bytes[..1], &bytes[1..2], &bytes[2..]]),
            vec![0xAC00]
        );
        // A wrong continuation drops the start, and reads the byte again.
        assert_eq!(decode(&[b"\xE0\x41"]), vec![0x41]);
        // An overlong form of two bytes reads its last byte again, which is
        // not a start: both go.
        assert_eq!(decode(&[b"\xC0\x80A"]), vec![0x41]);
        // The byte order mark, a surrogate, and a lone continuation go.
        assert_eq!(decode(&[b"\xEF\xBB\xBF\xED\xA0\x80\x80A"]), vec![0x41]);
        assert_eq!(decode(&["😀".as_bytes()]), vec![0x1F600]);
    }
}
