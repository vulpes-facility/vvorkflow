//! The terminal sessions of the engine (`docs/architecture.md`, "Terminal
//! sessions"): a pseudo-terminal, the shell of the user in it, and the state
//! of its screen. A session continues while no client is attached, and ends
//! when its shell ends.
//!
//! Each session has three threads: one reads the output of the
//! pseudo-terminal and never waits for a client, one writes the input queue to
//! the pseudo-terminal in order, and one waits for the end of the shell.
//!
//! A job that outlives the shell, such as one that the user put in the
//! background, can keep the pseudo-terminal open after the end of the shell.
//! The end of the session stops the reader and the writer, so that the
//! pseudo-terminal closes, as when the user closes a terminal window: the
//! jobs that are left get the hangup of their terminal.

use std::collections::VecDeque;
use std::hash::{BuildHasher, Hasher};
use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use vvorkflow_protocol::locks;

use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use vvorkflow_protocol::{EngineError, SessionShell, TerminalPixels, TerminalProfile};

use crate::RealPath;
use crate::terminal::{COLUMNS, ROWS, Terminal};

#[cfg(windows)]
mod console_job;
mod history;
pub mod images;

/// The most sessions of an engine.
pub const MAX_SESSIONS: usize = 64;
/// The most sessions that agents launched, which run at once over this engine
/// and the earlier engines, whatever the policy says
/// (`docs/architecture/limits.md`). They count toward [`MAX_SESSIONS`] too.
pub const MAX_LAUNCHED: usize = 4;
/// The least time between two accepted launches.
pub const LAUNCH_GAP: Duration = Duration::from_secs(3);
/// The most bytes of output frames that wait for one client of one session.
pub const OUTPUT_LIMIT: usize = 1024 * 1024;
/// The most bytes of input that wait for the pseudo-terminal.
pub const INPUT_LIMIT: usize = 1024 * 1024;
/// The most bytes of output that the state of a session reads in one hold of
/// its lock. The output that makes the most work for its size, such as RIS,
/// ED, or REP, keeps one part below about 20 ms, so the writer of each
/// connection and the other requests of the session wait at most that long
/// (`docs/architecture/terminals.md`, "Attach, output, and input").
const OUTPUT_PART: usize = 64;
/// The least time between two overload snapshots of one client of a session
/// (`docs/architecture/limits.md`).
pub const SNAPSHOT_TIME: Duration = Duration::from_millis(50);
/// The time that the engine reads the output that is left after the shell ends.
const DRAIN_TIME: Duration = Duration::from_secs(1);

/// The time from the close of a ConPTY to the end of what is left of its
/// console host and its shell. It is longer than the time that Windows
/// gives each console program to handle the close of its console (5 seconds
/// by default), so that the host ends those programs as the close of a
/// console window does.
#[cfg(windows)]
const HOST_TIME: Duration = Duration::from_secs(10);
/// The time between SIGHUP and SIGKILL when a session is killed.
pub const KILL_TIME: Duration = Duration::from_secs(3);

/// A client of the engine, such as one connection.
pub type ClientId = u64;

/// Tells a client that a session has something for it.
pub type Waker = Arc<dyn Fn() + Send + Sync>;

/// How a shell ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Exit {
    /// The exit code, or none when a signal ended the shell.
    pub code: Option<u32>,
    /// The signal that ended the shell, or none. Always none on Windows.
    pub signal: Option<i32>,
}

/// What a session has for a client, in order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Delivery {
    /// The screen bytes of the state, for a terminal of this size: with the
    /// scrollback, or, in an overload snapshot, the visible rows only.
    Screen {
        columns: u16,
        rows: u16,
        bytes: Vec<u8>,
    },
    /// The next bytes of the program.
    Output {
        bytes: Vec<u8>,
        /// Draw this output but leave the replies to another terminal.
        passive: bool,
    },
    /// The size changed: the output after it is for this size.
    Resized { columns: u16, rows: u16 },
    /// The session ended. Nothing of the session comes after it.
    Ended(Exit),
}

/// The values of a session for a client.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Info {
    pub id: String,
    /// The last title that the program set, or the name of the shell program.
    pub title: String,
    /// The folder that the shell started in, as the engine resolved it.
    pub folder: RealPath,
    pub columns: u16,
    pub rows: u16,
    /// The key of the workspace that the session belongs to.
    pub workspace: Option<String>,
    /// The launch of an agent that started the session.
    pub launched: Option<LaunchOrigin>,
    /// The command language of the program that started the session.
    pub shell: SessionShell,
}

/// How an agent launched a session. The session keeps it, never its
/// environment, so each agent in the session, also after `/clear`, `/resume`
/// or a nested agent, is at the depth of the session, [`LaunchOrigin::DEPTH`],
/// and launches no other session.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LaunchOrigin {
    /// The ID of the launch.
    pub id: String,
    /// The session of the agent that launched it.
    pub parent: String,
    /// The public mail ID of that agent, if it had one.
    pub parent_agent: Option<String>,
    /// The program of that agent.
    pub parent_program: Option<vvorkflow_protocol::MailAgent>,
    /// `claude`, `codex`, `agy` or `shell`.
    pub profile: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// The launch ledger keeps the actual text separately.
    pub prompt_bytes: Option<usize>,
    /// UTC milliseconds.
    pub launched_ms: u64,
}

impl LaunchOrigin {
    /// The depth of each launched session. A terminal of the user is at 0.
    pub const DEPTH: u8 = 1;
}

/// A launch that [`Sessions::create_launched`] admits: its origin, the most
/// launched sessions of the policy, those that the earlier engines run, and
/// the time of the request.
pub struct Launch {
    pub origin: LaunchOrigin,
    pub max_concurrent: usize,
    pub earlier: usize,
    pub now: Instant,
    /// The variables that the launch sets, or removes with none, after those
    /// of each session.
    pub env: Vec<(String, Option<String>)>,
}

/// The opens of a pseudo terminal before its error goes to the caller.
const PTY_OPENS: usize = 3;

/// Opens a pseudo terminal. On macOS, two opens of `/dev/ptmx` at once can
/// pick the same minor number, and the kernel tries the losing open again.
/// After ten such tries, it returns its internal `EREDRIVEOPEN` (-6) to the
/// caller, and the open fails with "Unknown error: -6" while other terminals
/// open. The condition passes, and a later open picks another number.
fn open_pty(size: PtySize) -> Result<portable_pty::PtyPair, impl std::fmt::Display> {
    let system = native_pty_system();
    let mut opens = 1;
    loop {
        match system.openpty(size) {
            Err(error) if cfg!(target_os = "macos") && opens < PTY_OPENS && redriven(&error) => {
                opens += 1;
            }
            result => return result,
        }
    }
}

/// Whether the `openpty` call failed with `EREDRIVEOPEN`. portable-pty keeps
/// the OS error only in the text of its error, after the name of the call,
/// as the `Debug` form of [`std::io::Error`]. Only that call matches: the
/// same code from a later step, such as `fcntl`, is another failure.
fn redriven(error: &impl std::fmt::Display) -> bool {
    error
        .to_string()
        .starts_with("failed to openpty: Os { code: -6,")
}

/// Admits a launch when fewer than `max` launched sessions, at most
/// [`MAX_LAUNCHED`], run over this engine (`live`) and the earlier engines
/// (`earlier`), and [`LAUNCH_GAP`] passed since the last accepted launch.
fn admit_launch(
    live: usize,
    earlier: usize,
    max: usize,
    last: Option<Instant>,
    now: Instant,
) -> Result<(), EngineError> {
    let max = max.clamp(1, MAX_LAUNCHED);
    if live + earlier >= max {
        return Err(EngineError::failed(format!(
            "At most {max} launched terminals run at once: close one first."
        )));
    }
    if let Some(last) = last
        && now < last + LAUNCH_GAP
    {
        return Err(EngineError::failed(format!(
            "Launches are at least {} seconds apart: try again later.",
            LAUNCH_GAP.as_secs()
        )));
    }
    Ok(())
}

/// A watch can outlive the terminal view that consumes output.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Subscription {
    Output,
    OutputAndEndWatch,
    EndOnly,
}

struct Queue {
    subscription: Subscription,
    accepts_passive: bool,
    client: ClientId,
    items: VecDeque<Delivery>,
    bytes: usize,
    /// The client waits for a screen: no output goes to its queue.
    screen: bool,
    /// The client fell behind: its queue overflowed, and until the overload
    /// ends, it gets overload snapshots, and the output changes only the
    /// state.
    behind: bool,
    /// Output or a size change came after the last snapshot of a client that
    /// is behind.
    stale: bool,
    /// The time of the last overload snapshot of the client.
    snapshot_at: Option<Instant>,
    /// The terminal of the client does not show. Until the client attaches
    /// again, its queue takes no output.
    hidden: bool,
    /// The output of the current read changed the queue: the end of the read
    /// calls `wake`.
    changed: bool,
    /// The turn of the last activity of the client in the session: its
    /// attach, input, size or clear. A later turn is a more recent activity.
    active: u64,
    /// The turn of the last attach, independent of input and resize.
    attached_at: u64,
    wake: Waker,
}

impl Queue {
    fn new(
        subscription: Subscription,
        accepts_passive: bool,
        client: ClientId,
        screen: bool,
        wake: Waker,
    ) -> Self {
        Queue {
            subscription,
            accepts_passive,
            client,
            items: VecDeque::new(),
            bytes: 0,
            screen,
            behind: false,
            stale: false,
            snapshot_at: None,
            hidden: false,
            changed: false,
            active: 0,
            attached_at: 0,
            wake,
        }
    }

    /// Takes the first `limit` bytes of the queue, in its order, and splits
    /// an output frame at the limit: the terminal reads the bytes of the two
    /// parts as one stream. The end stays for the next take.
    fn take_part(&mut self, limit: usize) -> Vec<Delivery> {
        let mut out = Vec::new();
        let mut room = limit;
        while room > 0 {
            let Some(front) = self.items.front_mut() else {
                break;
            };
            let size = match &*front {
                Delivery::Output { bytes, .. } | Delivery::Screen { bytes, .. } => bytes.len(),
                Delivery::Resized { .. } => 0,
                Delivery::Ended(_) => break,
            };
            if let Delivery::Output { bytes, passive } = front
                && size > room
            {
                let rest = bytes.split_off(room);
                let part = std::mem::replace(bytes, rest);
                self.bytes = self.bytes.saturating_sub(part.len());
                out.push(Delivery::Output {
                    bytes: part,
                    passive: *passive,
                });
                break;
            }
            if !out.is_empty() && size > room {
                break;
            }
            if let Some(item) = self.items.pop_front() {
                if let Delivery::Output { bytes, .. } = &item {
                    self.bytes = self.bytes.saturating_sub(bytes.len());
                }
                out.push(item);
            }
            room = room.saturating_sub(size);
        }
        out
    }

    /// Drops the output of the queue, and the state of an overload or of a
    /// hidden terminal: only the end stays.
    fn clear(&mut self) {
        self.items.retain(|item| matches!(item, Delivery::Ended(_)));
        self.bytes = 0;
        self.screen = false;
        self.behind = false;
        self.stale = false;
        self.snapshot_at = None;
        self.hidden = false;
        self.changed = false;
    }
}

// The parser has already extracted complete queries. A mixed block
// stays together for a single terminal to answer in order.
fn cursor_reports(mut bytes: &[u8]) -> bool {
    while !bytes.is_empty() {
        let Some(rest) = bytes
            .strip_prefix(b"\x1b[6n")
            .or_else(|| bytes.strip_prefix(b"\x1b[?6n"))
        else {
            return false;
        };
        bytes = rest;
    }
    true
}

struct State {
    terminal: Terminal,
    clients: Vec<Queue>,
    /// The count of the titles that the hidden terminals got.
    titles: u64,
    /// The count of the activities of the clients ([`Queue::active`]).
    turns: u64,
    #[cfg(windows)]
    shell_output: bool,
    ended: bool,
}

impl State {
    /// Attaches `client` for the output: its queue waits for a screen, also
    /// when the client was attached, so that the next take gives the full
    /// screen.
    fn attach(&mut self, client: ClientId, wake: Waker, accepts_passive: bool) {
        match self.clients.iter_mut().find(|queue| queue.client == client) {
            Some(queue) => {
                queue.clear();
                queue.screen = true;
                if queue.subscription == Subscription::EndOnly {
                    queue.subscription = Subscription::OutputAndEndWatch;
                }
                queue.accepts_passive = accepts_passive;
                queue.wake = wake;
            }
            None => self.clients.push(Queue::new(
                Subscription::Output,
                accepts_passive,
                client,
                true,
                wake,
            )),
        }
        self.note_active(client);
        if let Some(queue) = self.clients.iter_mut().find(|q| q.client == client) {
            queue.attached_at = self.turns;
        }
    }

    /// Notes an activity of `client`, when it is attached for the output: the
    /// most recently active client answers the queries of the program, as it
    /// sets the size of the session.
    fn note_active(&mut self, client: ClientId) {
        self.turns += 1;
        if let Some(queue) = self
            .clients
            .iter_mut()
            .find(|queue| queue.client == client && queue.subscription != Subscription::EndOnly)
        {
            queue.active = self.turns;
        }
    }

    /// Hides the terminal of `client` until the client attaches again.
    /// Returns false when the client is not attached for the output.
    fn hide(&mut self, client: ClientId) -> bool {
        let Some(queue) = self
            .clients
            .iter_mut()
            .find(|queue| queue.client == client && queue.subscription != Subscription::EndOnly)
        else {
            return false;
        };
        queue.clear();
        queue.hidden = true;
        true
    }

    /// Notes a read with no query that the engine answered. ConPTY asks for
    /// the cursor position before the shell starts: that query alone is not
    /// output from a running shell.
    fn note_shell_output(&mut self) {
        #[cfg(windows)]
        {
            self.shell_output = true;
        }
    }

    /// Reads one part of the output of the program: the state keeps it, and
    /// each attached client gets it, unless it waits for a screen, is behind,
    /// or hid its terminal. A hidden terminal gets each title that the part
    /// sets. A client whose queue is full falls behind. The part continues
    /// the last output frame of a client when it `continues` the same read
    /// and nothing came after that frame, so that a read stays one frame when
    /// no client takes it before its end.
    ///
    /// When no client can take the part, a client that waits for a screen, is
    /// behind, or hid its terminal can answer its queries: it gets a
    /// snapshot of the state and then the queries, so that each query gets
    /// exactly one answer. Hidden cursor reports can use the engine instead.
    ///
    /// Returns the answers to the queries in the part, and the answers that no
    /// client gives, for the input of the program.
    fn read(&mut self, part: &[u8], continues: bool) -> (bool, Vec<u8>) {
        let replies = self.terminal.write(part);
        let queries = self.terminal.queries();
        // Decide once for this part, before the connections drain their
        // queues. An old terminal always answers, so give it priority; then
        // the most recently active client answers, so that a client whose
        // peer is gone does not keep the queries from a live one.
        let responder = self
            .clients
            .iter()
            .filter(|q| {
                q.subscription != Subscription::EndOnly
                    && !q.screen
                    && !q.behind
                    && !q.hidden
                    && q.bytes + part.len() <= OUTPUT_LIMIT
            })
            .min_by_key(|q| (q.accepts_passive, std::cmp::Reverse(q.active)))
            .map(|q| q.client);
        for queue in &mut self.clients {
            if queue.screen || queue.hidden || queue.subscription == Subscription::EndOnly {
                continue;
            }
            if queue.behind {
                if !queue.stale {
                    queue.stale = true;
                    queue.changed = true;
                }
                continue;
            }
            queue.bytes += part.len();
            queue.changed = true;
            if queue.bytes > OUTPUT_LIMIT {
                queue.items.clear();
                queue.bytes = 0;
                queue.behind = true;
                queue.stale = true;
                continue;
            }
            let passive = queue.accepts_passive && responder != Some(queue.client);
            match queue.items.back_mut() {
                Some(Delivery::Output {
                    bytes,
                    passive: last,
                }) if continues && *last == passive => bytes.extend_from_slice(part),
                _ => queue.items.push_back(Delivery::Output {
                    bytes: part.to_vec(),
                    passive,
                }),
            }
        }
        self.give_title();
        let asked = if responder.is_none() && !queries.is_empty() {
            self.ask(queries)
        } else {
            false
        };
        let answered = !replies.is_empty();
        let unanswered = if responder.is_none() && !asked {
            replies
        } else {
            Vec::new()
        };
        (answered, unanswered)
    }

    /// Gives `queries` to a client that waits for a screen, is behind, or
    /// hid its terminal, after a snapshot of the state, so that its terminal
    /// answers them from that state. A terminal that shows comes first.
    /// A hidden terminal needs a screen restore to answer each query. If
    /// only hidden terminals can answer cursor reports, let the engine
    /// reply directly at the cursor position where it read each request.
    /// Returns false when the engine should supply its answers.
    fn ask(&mut self, queries: Vec<u8>) -> bool {
        let Some(queue) = self
            .clients
            .iter_mut()
            .filter(|q| {
                q.subscription != Subscription::EndOnly && (q.screen || q.behind || q.hidden)
            })
            .min_by_key(|q| (q.hidden, q.accepts_passive, std::cmp::Reverse(q.active)))
        else {
            return false;
        };
        if queue.hidden && cursor_reports(&queries) {
            return false;
        }
        queue.items.push_back(Delivery::Screen {
            columns: self.terminal.columns(),
            rows: self.terminal.rows(),
            bytes: self.terminal.snapshot(),
        });
        queue.items.push_back(Delivery::Output {
            bytes: queries,
            passive: false,
        });
        queue.changed = true;
        true
    }

    /// Gives each hidden terminal the title sequence of the program, when it
    /// set a title since the last one that they got.
    fn give_title(&mut self) {
        let titles = self.terminal.titles();
        if titles == self.titles {
            return;
        }
        self.titles = titles;
        let mut bytes = b"\x1b]2;".to_vec();
        bytes.extend_from_slice(self.terminal.title().unwrap_or_default().as_bytes());
        bytes.push(0x07);
        for queue in &mut self.clients {
            // The title answers nothing, but only a client that takes
            // passive output gets it as passive output.
            if queue.hidden {
                queue.items.push_back(Delivery::Output {
                    bytes: bytes.clone(),
                    passive: queue.accepts_passive,
                });
                queue.changed = true;
            }
        }
    }

    /// Tells each client whose queue the read changed, at the end of the read.
    fn wake_changed(&mut self) {
        for queue in &mut self.clients {
            if std::mem::take(&mut queue.changed) {
                (queue.wake)();
            }
        }
    }

    fn clear_buffer(&mut self) {
        if !self.terminal.clear_buffer() {
            return;
        }
        for queue in &mut self.clients {
            if queue.hidden || queue.subscription == Subscription::EndOnly {
                continue;
            }
            // Preserve earlier replies and queries in order. The next take
            // ends with the new screen, including output after the clear.
            queue.screen = true;
            (queue.wake)();
        }
    }

    /// Changes the size of the state, and tells each client before the
    /// output that follows.
    fn resize(&mut self, columns: u16, rows: u16) {
        self.terminal.resize(columns, rows);
        for queue in &mut self.clients {
            // The screen that a hidden terminal gets when it shows has the
            // new size.
            if queue.screen || queue.hidden || queue.subscription == Subscription::EndOnly {
                continue;
            }
            // The next snapshot of a client that is behind has the new size.
            if queue.behind {
                if !queue.stale {
                    queue.stale = true;
                    (queue.wake)();
                }
            } else {
                queue.items.push_back(Delivery::Resized { columns, rows });
                (queue.wake)();
            }
        }
    }

    /// Takes what waits for `client` at the time `now`, as [`Session::take`]
    /// describes.
    fn take(&mut self, client: ClientId, now: Instant) -> Vec<Delivery> {
        self.take_turn(client, now, usize::MAX).0
    }

    /// Takes what waits for `client`, as [`State::take`] does, but at most
    /// about `limit` bytes of output: when more waits, the client takes the
    /// first `limit` bytes now, and the rest at its next turn, and the second
    /// value is true. So the sessions of one connection take turns, and the
    /// echo of one terminal never waits behind the flood of another one.
    fn take_turn(&mut self, client: ClientId, now: Instant, limit: usize) -> (Vec<Delivery>, bool) {
        let State {
            terminal, clients, ..
        } = self;
        let Some(index) = clients.iter().position(|queue| queue.client == client) else {
            return (Vec::new(), false);
        };
        let queue = &mut clients[index];
        if queue.bytes > limit {
            return (queue.take_part(limit), true);
        }
        // The queued output, or the queries for a client that waits for a
        // screen or is behind, each after the snapshot of its state; then the
        // screen of this moment, if one is due; then the end.
        let end = match queue.items.back() {
            Some(Delivery::Ended(_)) => queue.items.pop_back(),
            _ => None,
        };
        let ended = end.is_some();
        let mut out: Vec<Delivery> = queue.items.drain(..).collect();
        // An attach asks for the full screen, and so does the end of an
        // overload: the client took the last snapshot and no output came
        // after it, or the session ended. A hidden terminal gets the full
        // screen before the end, so that it shows the last output.
        if queue.screen || (queue.behind && (!queue.stale || ended)) || (queue.hidden && ended) {
            queue.screen = false;
            queue.behind = false;
            queue.stale = false;
            out.push(Delivery::Screen {
                columns: terminal.columns(),
                rows: terminal.rows(),
                bytes: terminal.screen(),
            });
        } else if queue.behind
            && queue
                .snapshot_at
                .is_none_or(|last| now >= last + SNAPSHOT_TIME)
        {
            queue.stale = false;
            queue.snapshot_at = Some(now);
            out.push(Delivery::Screen {
                columns: terminal.columns(),
                rows: terminal.rows(),
                bytes: terminal.snapshot(),
            });
            // The writer of the connection takes again after it sent the
            // snapshot: that take tells that the client took it.
            (queue.wake)();
        }
        queue.bytes = 0;
        if let Some(end) = end {
            out.push(end);
            clients.remove(index);
        }
        (out, false)
    }

    /// The time at which a delivery for `client` waits, as [`Session::due`]
    /// describes.
    fn due(&self, client: ClientId) -> Option<Instant> {
        let queue = self.clients.iter().find(|queue| queue.client == client)?;
        let last = queue.snapshot_at?;
        (queue.behind && queue.stale).then_some(last + SNAPSHOT_TIME)
    }
}

/// The input that waits for the pseudo-terminal.
struct Input {
    queue: Mutex<(VecDeque<u8>, bool)>,
    ready: Condvar,
}

/// One terminal session.
pub struct Session {
    mailbox_key: uuid::Uuid,
    images: images::Pasted,
    id: String,
    folder: RealPath,
    shell: String,
    /// The command language of the program, from the start of the session.
    language: SessionShell,
    workspace: Option<String>,
    launched: Option<LaunchOrigin>,
    state: Arc<Turns<State>>,
    ended: Condvar,
    input: Arc<Input>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    stop: port::Stop,
    /// The shell that owns the PTY or ConPTY.
    process: Option<u32>,
    #[cfg(windows)]
    killer: Mutex<Box<dyn portable_pty::ChildKiller + Send + Sync>>,
    /// The job of the console host and the shell, which ends them when the
    /// session is gone ([`console_job`]).
    #[cfg(windows)]
    job: Option<console_job::ConsoleJob>,
    // Drop the screen and queues before this lease can release unused pages.
    history: history::Lease,
}

/// A lock that the reader of the output takes for one part at a time, and
/// that each other thread gets before the next part. The lock of the standard
/// library is not fair: without the turns, the reader could take it again at
/// once after each part.
struct Turns<T> {
    value: Mutex<T>,
    /// The threads that wait for the value, except the reader.
    waiting: AtomicUsize,
}

impl<T> Turns<T> {
    fn new(value: T) -> Self {
        Turns {
            value: Mutex::new(value),
            waiting: AtomicUsize::new(0),
        }
    }

    /// The value, for each thread but the reader.
    fn lock(&self) -> MutexGuard<'_, T> {
        self.waiting.fetch_add(1, Ordering::AcqRel);
        let value = locks::lock(&self.value);
        self.waiting.fetch_sub(1, Ordering::AcqRel);
        value
    }

    /// The value, for the next part of the reader, after each thread that
    /// waits for it.
    fn lock_part(&self) -> MutexGuard<'_, T> {
        while self.waiting.load(Ordering::Acquire) > 0 {
            std::thread::yield_now();
        }
        locks::lock(&self.value)
    }
}

/// The command language of a session that runs `program`. An agent reads no
/// commands of a shell, also when a shell starts it.
fn language(program: &str, launch: Option<&LaunchOrigin>) -> SessionShell {
    match launch {
        Some(origin) if origin.profile != "shell" => SessionShell::Agent,
        _ => crate::profiles::session_shell(program, cfg!(windows)),
    }
}

/// Checks a size in columns and rows.
pub fn check_size(columns: u16, rows: u16) -> Result<(), EngineError> {
    if COLUMNS.contains(&columns) && ROWS.contains(&rows) {
        Ok(())
    } else {
        Err(EngineError::invalid(format!(
            "A size is {} to {} columns and {} to {} rows, not {columns} by {rows}.",
            COLUMNS.start(),
            COLUMNS.end(),
            ROWS.start(),
            ROWS.end()
        )))
    }
}

/// The current folder of a process of this user, as the kernel knows it, with
/// no access to the folder.
#[cfg(target_os = "macos")]
fn folder_of(process: rustix::process::Pid) -> Option<std::path::PathBuf> {
    use std::ffi::{CStr, OsStr};
    use std::os::unix::ffi::OsStrExt;
    // SAFETY: the structure has only numbers, for which zero is a value.
    let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of_val(&info);
    // SAFETY: the buffer has `size` bytes, and the call writes no more.
    let written = unsafe {
        libc::proc_pidinfo(
            process.as_raw_nonzero().get(),
            libc::PROC_PIDVNODEPATHINFO,
            0,
            (&raw mut info).cast(),
            size as libc::c_int,
        )
    };
    if usize::try_from(written).ok()? != size {
        return None;
    }
    let path = &info.pvi_cdir.vip_path;
    // SAFETY: the text has these bytes, and a byte has no other meaning here.
    let path = unsafe { std::slice::from_raw_parts(path.as_ptr().cast::<u8>(), size_of_val(path)) };
    let path = CStr::from_bytes_until_nul(path).ok()?.to_bytes();
    (!path.is_empty()).then(|| OsStr::from_bytes(path).into())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn folder_of(process: rustix::process::Pid) -> Option<std::path::PathBuf> {
    std::fs::read_link(format!("/proc/{}/cwd", process.as_raw_nonzero())).ok()
}

impl Session {
    /// Prove that a mailbox registration came from this shell.
    pub fn admits_mailbox(&self, key: uuid::Uuid) -> bool {
        self.mailbox_key == key && !self.state.lock().ended
    }

    /// Match an OS session leader or one of the processes on a Windows console.
    pub fn has_shell_in(&self, processes: &[u32]) -> bool {
        self.process.is_some_and(|pid| processes.contains(&pid))
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn info(&self) -> Info {
        let state = self.state.lock();
        Info {
            id: self.id.clone(),
            title: state.terminal.title().unwrap_or(&self.shell).to_owned(),
            folder: self.folder.clone(),
            columns: state.terminal.columns(),
            rows: state.terminal.rows(),
            workspace: self.workspace.clone(),
            launched: self.launched.clone(),
            shell: self.language,
        }
    }

    /// How an agent launched the session, or none for a terminal of the user.
    pub fn launched(&self) -> Option<&LaunchOrigin> {
        self.launched.as_ref()
    }

    /// Reads one read of the output of the program, in parts of
    /// [`OUTPUT_PART`] bytes, each in one hold of the lock of the state. While
    /// no client is attached, the engine answers the queries for the cursor
    /// position and the device attributes.
    fn output(&self, bytes: &[u8]) {
        let parts = bytes.chunks(OUTPUT_PART);
        let last = parts.len().saturating_sub(1);
        let mut answered = false;
        for (index, part) in parts.enumerate() {
            let mut state = self.state.lock_part();
            // Nothing of the session comes after its end.
            if state.ended {
                return;
            }
            let (answers, replies) = state.read(part, index > 0);
            answered |= answers;
            if index == last {
                state.wake_changed();
                if !answered {
                    state.note_shell_output();
                }
            }
            if !replies.is_empty() {
                let mut queue = locks::lock(&self.input.queue);
                if queue.0.len() + replies.len() <= INPUT_LIMIT {
                    queue.0.extend(replies);
                    self.input.ready.notify_one();
                }
            }
        }
        self.history.update(&self.state);
    }

    /// Adds a client, or asks for a screen again for an attached client.
    /// Refuses a session that ended (`notFound`).
    ///
    /// The screen waits for the next [`Session::take`] of the client, and
    /// `wake` is not called for it: the caller takes it when its other
    /// messages allow it, such as after the answer of the attach. Each
    /// delivery after the screen calls `wake`.
    pub fn attach(&self, client: ClientId, wake: Waker) -> Result<Info, EngineError> {
        self.attach_with_options(client, wake, false)
    }

    /// Only clients that opted in can receive output without a reply duty.
    pub fn attach_with_options(
        &self,
        client: ClientId,
        wake: Waker,
        accepts_passive: bool,
    ) -> Result<Info, EngineError> {
        self.attach_with_history(client, wake, accepts_passive, None)
    }

    /// The most recent explicit setting also applies while detached.
    pub fn attach_with_history(
        &self,
        client: ClientId,
        wake: Waker,
        accepts_passive: bool,
        scrollback: Option<u32>,
    ) -> Result<Info, EngineError> {
        if scrollback.is_some_and(|lines| !(500..=50_000).contains(&lines)) {
            return Err(EngineError::invalid(
                "Expected 500 to 50000 scrollback lines.",
            ));
        }
        {
            let mut state = self.state.lock();
            if state.ended {
                return Err(self.gone());
            }
            if let Some(lines) = scrollback {
                state.terminal.set_scrollback(lines as usize);
            }
            // The caller takes the screen after the answer.
            state.attach(client, wake, accepts_passive);
        }
        if scrollback.is_some() {
            self.history.update(&self.state);
        }
        Ok(self.info())
    }

    /// Keep the end event for a listed session even without a terminal view.
    /// This client must not take over responses to the shell's queries.
    pub fn watch_end(&self, client: ClientId, wake: Waker) -> bool {
        let mut state = self.state.lock();
        if state.ended {
            return false;
        }
        if let Some(queue) = state.clients.iter_mut().find(|q| q.client == client) {
            if queue.subscription == Subscription::Output {
                queue.subscription = Subscription::OutputAndEndWatch;
            }
        } else {
            state.clients.push(Queue::new(
                Subscription::EndOnly,
                false,
                client,
                false,
                wake,
            ));
        }
        true
    }

    /// Drop the screen and output. Return whether an end watch remains.
    pub fn detach_output(&self, client: ClientId) -> bool {
        let mut state = self.state.lock();
        let Some(index) = state.clients.iter().position(|q| q.client == client) else {
            return false;
        };
        let queue = &mut state.clients[index];
        if queue.subscription == Subscription::Output {
            state.clients.remove(index);
            return false;
        }
        queue.subscription = Subscription::EndOnly;
        queue.clear();
        true
    }

    /// Hides the terminal of `client`: until the client attaches again, it
    /// gets no output, but the full screen before the end, a snapshot before
    /// each query that no other client answers, and each title that the
    /// program sets (`docs/architecture/terminals.md`). Returns false when
    /// the client is not attached for the output.
    pub fn hide(&self, client: ClientId) -> bool {
        self.state.lock().hide(client)
    }

    /// Removes a client. The session continues.
    pub fn detach(&self, client: ClientId) {
        self.state
            .lock()
            .clients
            .retain(|queue| queue.client != client);
    }

    /// Takes what waits for a client: a screen, made from the state of this
    /// moment, or the queued output and events. A client that fell behind
    /// gets an overload snapshot of the visible rows at most once each
    /// [`SNAPSHOT_TIME`], while output came after the last one, and then the
    /// full screen. After [`Delivery::Ended`], the client is no longer
    /// attached.
    pub fn take(&self, client: ClientId) -> Vec<Delivery> {
        self.state.lock().take(client, Instant::now())
    }

    /// Takes what waits for `client`, as [`Session::take`] does, with at
    /// most about `limit` bytes of output; true when more waits for the next
    /// turn of the client (`docs/architecture/terminals.md`, "Attach, output,
    /// and input", rule 4).
    pub fn take_turn(&self, client: ClientId, limit: usize) -> (Vec<Delivery>, bool) {
        self.state.lock().take_turn(client, Instant::now(), limit)
    }

    /// The time at which a delivery for a client waits, if one waits for a
    /// time: the writer of the connection takes again at that time, also
    /// when nothing wakes it before.
    pub fn due(&self, client: ClientId) -> Option<Instant> {
        self.state.lock().due(client)
    }

    /// Puts all the bytes in the input queue, or none of them
    /// (`failedPrecondition` when the queue has no room).
    pub fn write(&self, data: &[u8]) -> Result<(), EngineError> {
        if self.state.lock().ended {
            return Err(self.gone());
        }
        self.enqueue(data)
    }

    fn enqueue(&self, data: &[u8]) -> Result<(), EngineError> {
        let mut queue = locks::lock(&self.input.queue);
        if queue.0.len() + data.len() > INPUT_LIMIT {
            return Err(EngineError::failed(
                "The input of the session waits for the program: try again.",
            ));
        }
        queue.0.extend(data);
        self.input.ready.notify_one();
        Ok(())
    }

    /// Notes an activity of `client` in the session, such as its input, a
    /// size or a clear: among the clients that can answer the queries of the
    /// program, with priority for an old terminal that always answers, the
    /// most recently active one answers (`docs/architecture/terminals.md`,
    /// "Screen state", rule 6). An attach is an activity too.
    pub fn note_active(&self, client: ClientId) {
        self.state.lock().note_active(client);
    }

    /// Clear the shared screen without writing input to the program.
    pub fn clear(&self) -> Result<(), EngineError> {
        let mut state = self.state.lock();
        if state.ended {
            return Err(self.gone());
        }
        state.clear_buffer();
        drop(state);
        self.history.update(&self.state);
        Ok(())
    }

    /// Changes the size of the pseudo-terminal and of the state, and tells
    /// each attached client before the output that follows.
    pub fn resize(
        &self,
        columns: u16,
        rows: u16,
        pixels: Option<TerminalPixels>,
    ) -> Result<(), EngineError> {
        check_size(columns, rows)?;
        let mut state = self.state.lock();
        if state.ended {
            return Err(self.gone());
        }
        if let Some(master) = locks::lock(&self.master).as_ref() {
            let pixels = pixels.unwrap_or_default();
            let _ = master.resize(PtySize {
                rows,
                cols: columns,
                pixel_width: pixels.width,
                pixel_height: pixels.height,
            });
        }
        state.resize(columns, rows);
        drop(state);
        self.history.update(&self.state);
        Ok(())
    }

    /// Does what the close of a terminal window does: SIGHUP to the shell and
    /// to the foreground job, then SIGKILL after [`KILL_TIME`] to those that
    /// still run. On Windows, closes the ConPTY.
    pub fn kill(self: &Arc<Self>) {
        self.hang_up();
        let session = Arc::clone(self);
        let deadline = Instant::now() + KILL_TIME;
        crate::sharing::spawn_shared(move || {
            let state = session.state.lock();
            let (state, _) = locks::wait_timeout_while(
                &session.ended,
                state,
                deadline.saturating_duration_since(Instant::now()),
                |state| !state.ended,
            );
            if !state.ended {
                drop(state);
                session.force();
            }
        });
    }

    #[cfg(unix)]
    fn signal_targets(&self) -> Vec<rustix::process::Pid> {
        let mut targets = Vec::new();
        if let Some(pid) = self
            .process
            .and_then(|pid| rustix::process::Pid::from_raw(pid as i32))
        {
            targets.push(pid);
        }
        targets
    }

    #[cfg(unix)]
    fn foreground(&self) -> Option<rustix::process::Pid> {
        let group = locks::lock(&self.master).as_ref()?.process_group_leader()?;
        rustix::process::Pid::from_raw(group)
    }

    /// The current folder of the foreground process, which a relative path
    /// of its output starts from. None when the process is gone or of
    /// another user, and on Windows, which has no documented way to read it.
    /// The engine reads nothing else of the process.
    pub(crate) fn foreground_folder(&self) -> Option<std::path::PathBuf> {
        #[cfg(unix)]
        return folder_of(self.foreground()?);
        #[cfg(windows)]
        None
    }

    #[cfg(unix)]
    pub(crate) fn hang_up(&self) {
        use rustix::process::{Signal, kill_process, kill_process_group};
        let foreground = self.foreground();
        for pid in self.signal_targets() {
            let _ = kill_process(pid, Signal::HUP);
        }
        if let Some(group) = foreground {
            let _ = kill_process_group(group, Signal::HUP);
        }
    }

    #[cfg(unix)]
    pub(crate) fn force(&self) {
        use rustix::process::{Signal, kill_process, kill_process_group};
        let foreground = self.foreground();
        for pid in self.signal_targets() {
            let _ = kill_process(pid, Signal::KILL);
        }
        if let Some(group) = foreground {
            let _ = kill_process_group(group, Signal::KILL);
        }
    }

    #[cfg(windows)]
    pub(crate) fn hang_up(&self) {
        // Closing ConPTY while the process is still attaching can make
        // Windows show a DLL initialization error (0xc0000142).
        if !self.state.lock().shell_output {
            self.force();
            return;
        }
        self.close();
    }

    #[cfg(windows)]
    pub(crate) fn force(&self) {
        let _ = locks::lock(&self.killer).kill();
        self.close();
    }

    /// Closes the pseudo-terminal: it closes when the reader, the writer,
    /// and the master let go of their descriptors.
    #[cfg(unix)]
    fn close(&self) {
        locks::lock(&self.master).take();
    }

    /// Closes the ConPTY, after which its console host ends. A host that
    /// another program holds, or that hangs, does not, and the close can
    /// wait for it: so the close runs on its own thread, and [`HOST_TIME`]
    /// after it, the job of the session ends what is left of the host and
    /// the shell.
    #[cfg(windows)]
    fn close(&self) {
        let Some(master) = locks::lock(&self.master).take() else {
            return;
        };
        crate::sharing::spawn_shared(move || drop(master));
        if let Some(job) = self.job.clone() {
            crate::sharing::spawn_shared(move || {
                std::thread::sleep(HOST_TIME);
                job.end();
            });
        }
    }

    fn gone(&self) -> EngineError {
        EngineError::not_found(format!("The session {} ended.", self.id))
    }

    /// Whether the shell ended: a client that got [`Delivery::Ended`] sees it,
    /// because both change under one lock.
    pub fn has_ended(&self) -> bool {
        self.state.lock().ended
    }

    /// Ends the session after its shell ended: each attached client gets
    /// [`Delivery::Ended`] once, and the pseudo-terminal closes, also while a
    /// job that outlives the shell keeps it open.
    fn end(&self, exit: Exit) {
        {
            let mut state = self.state.lock();
            state.ended = true;
            self.ended.notify_all();
            for queue in &mut state.clients {
                queue.items.push_back(Delivery::Ended(exit));
                (queue.wake)();
            }
        }
        self.stop.stop();
        self.close();
        // Remove images on the wait thread, outside the screen and input locks.
        self.images.clear();
        let mut queue = locks::lock(&self.input.queue);
        queue.1 = true;
        self.input.ready.notify_all();
    }
}

/// Gets each new session, after its start.
pub type Created = Arc<dyn Fn(Info) + Send + Sync>;

/// The sessions of one engine, in the order of their start.
#[derive(Default)]
pub struct Sessions {
    image_cache: std::sync::OnceLock<images::Cache>,
    cli_dir: std::sync::OnceLock<std::path::PathBuf>,
    mail_profile: std::sync::OnceLock<String>,
    list: Mutex<Vec<Arc<Session>>>,
    history: Arc<history::Budget>,
    changed: Condvar,
    on_ended: Mutex<Option<Waker>>,
    on_created: Mutex<Option<Created>>,
    closed: Mutex<bool>,
    next: AtomicU64,
    /// The time of the last accepted launch.
    last_launch: Mutex<Option<Instant>>,
}

/// A new id: 16 lowercase hexadecimal digits from a random number, so that
/// an id of an engine that stopped does not name a session of the next one.
fn new_id(counter: u64) -> String {
    let mut hasher = std::hash::RandomState::new().build_hasher();
    hasher.write_u64(counter);
    hasher.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |time| time.as_nanos()),
    );
    format!("{:016x}", hasher.finish())
}

impl Sessions {
    /// Look up a caller without reading the screens or titles of other shells.
    pub fn shells_in(&self, processes: &[u32]) -> Vec<String> {
        locks::lock(&self.list)
            .iter()
            .filter(|s| s.has_shell_in(processes) && !s.has_ended())
            .map(|s| s.id.clone())
            .collect()
    }

    /// The opaque mail profile of new workspace terminals.
    pub fn set_mail_profile(&self, profile: String) {
        let _ = self.mail_profile.set(profile);
    }

    /// Only workspace shells see the running server's private CLI directory.
    pub fn set_cli_dir(&self, dir: &Path) {
        let _ = self.cli_dir.set(dir.to_owned());
    }

    /// The private workspace CLI, or the engine executable when a private
    /// CLI directory is unavailable. Never search the worktree or PATH.
    pub fn workspace_cli(&self) -> std::io::Result<std::path::PathBuf> {
        match self.cli_dir.get() {
            Some(dir) => Ok(dir.join(if cfg!(windows) { "vv.exe" } else { "vv" })),
            None => std::env::current_exe(),
        }
    }

    /// Wakes the engine after each shell ends, also the last one, even
    /// without a client.
    pub fn on_ended(&self, wake: Waker) {
        *locks::lock(&self.on_ended) = Some(wake);
    }

    /// Tells `created` of each new session, a terminal of the user or a
    /// launch.
    pub fn on_created(&self, created: Created) {
        *locks::lock(&self.on_created) = Some(created);
    }

    /// Reserve a non-forced shutdown. A concurrent start must either finish
    /// before this check or see the closed gate before it spawns a shell.
    pub fn close_if_idle(&self) -> Result<(), EngineError> {
        let mut closed = self
            .closed
            .try_lock()
            .map_err(|_| EngineError::failed("The engine is starting or stopping a session."))?;
        let count = self.count();
        if count > 0 {
            return Err(EngineError::failed(format!(
                "The engine has {count} terminal sessions: close them, or stop the engine and end them."
            )));
        }
        *closed = true;
        Ok(())
    }

    /// The number of the sessions whose shell did not end. A session that
    /// ended does not count, also while it closes its pseudo-terminal, which
    /// takes a moment on Windows: a client that got its end never finds it.
    pub fn count(&self) -> usize {
        locks::lock(&self.list)
            .iter()
            .filter(|session| !session.has_ended())
            .count()
    }

    /// The launched sessions whose shell did not end.
    pub fn count_launched(&self) -> usize {
        locks::lock(&self.list)
            .iter()
            .filter(|session| session.launched.is_some() && !session.has_ended())
            .count()
    }

    /// The sessions whose shell did not end, as [`Sessions::count`] counts
    /// them.
    pub fn list(&self) -> Vec<Info> {
        locks::lock(&self.list)
            .iter()
            .filter(|session| !session.has_ended())
            .map(|session| session.info())
            .collect()
    }

    pub fn get(&self, id: &str) -> Result<Arc<Session>, EngineError> {
        locks::lock(&self.list)
            .iter()
            .find(|session| session.id == id)
            .cloned()
            .ok_or_else(|| EngineError::not_found(format!("No session has the id {id}.")))
    }

    /// Starts the shell of `profile` in a new pseudo-terminal of this size, in
    /// `folder`, for the workspace with the key `workspace`. Refuses a size
    /// outside the limits (`invalidArgument`), a
    /// session after the most sessions or after the engine began to stop,
    /// and a shell that does not start (`failedPrecondition`): then no
    /// session stays.
    pub fn create(
        self: &Arc<Self>,
        folder: &Path,
        columns: u16,
        rows: u16,
        profile: &TerminalProfile,
        workspace: Option<String>,
    ) -> Result<Info, EngineError> {
        self.create_launched(folder, columns, rows, profile, workspace, None)
    }

    /// Starts a session as [`Sessions::create`] does, for the launch of an
    /// agent. The count and the gap of the launches (`admit_launch`) are
    /// checked, and the session is added, under the one lock of the starts,
    /// so two launches never pass the check together.
    pub fn create_launched(
        self: &Arc<Self>,
        folder: &Path,
        columns: u16,
        rows: u16,
        profile: &TerminalProfile,
        workspace: Option<String>,
        launch: Option<Launch>,
    ) -> Result<Info, EngineError> {
        check_size(columns, rows)?;
        let closed = locks::lock(&self.closed);
        if *closed {
            return Err(EngineError::failed("The engine stops."));
        }
        if self.count() >= MAX_SESSIONS {
            return Err(EngineError::failed(format!(
                "The engine keeps at most {MAX_SESSIONS} sessions: close one first."
            )));
        }
        if let Some(launch) = &launch {
            admit_launch(
                self.count_launched(),
                launch.earlier,
                launch.max_concurrent,
                *locks::lock(&self.last_launch),
                launch.now,
            )?;
        }
        let failed = |error: &dyn std::fmt::Display| {
            EngineError::failed(format!("The shell does not start: {error}."))
        };
        // The folder of a session has the form of the folders of the engine,
        // so the hooks of agents compare it with no call to the file system.
        let folder = RealPath::resolve(folder).map_err(|error| failed(&error))?;
        let size = PtySize {
            rows,
            cols: columns,
            pixel_width: 0,
            pixel_height: 0,
        };
        #[cfg(windows)]
        let (pair, job) = console_job::ConsoleJob::open(|| open_pty(size));
        #[cfg(not(windows))]
        let pair = open_pty(size);
        let pair = pair.map_err(|error| failed(&error))?;
        let program = &profile.program;
        let mut command = CommandBuilder::new(program);
        command.args(&profile.arguments);
        // The shell gets the plain form of the folder, because cmd.exe falls
        // back to the Windows folder for a verbatim one. A folder with no
        // plain form keeps its verbatim text, so that a terminal still opens
        // there (`docs/conventions/engineering.md`, "Normalize paths at each
        // boundary", rule 4).
        command.cwd(&*folder.for_external());
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env("TERM_PROGRAM", "vvorkflow");
        // The remote listener owns this credential, never a terminal or agent.
        command.env_remove("VVORKFLOW_TOKEN");
        command.env_remove("VVORKFLOW_DIRECT_ADDR");
        // Session identities must come from the harness running the tool,
        // never from the parent process that launched this engine.
        command.env_remove("CODEX_THREAD_ID");
        command.env_remove("CODEX_TOOL_CALL_ID");
        command.env_remove("CLAUDE_CODE_SESSION_ID");
        let id = new_id(self.next.fetch_add(1, Ordering::Relaxed));
        let mailbox_key = uuid::Uuid::new_v4();
        if workspace.is_some()
            && let Ok(cli) = std::env::current_exe()
        {
            if let Some(dir) = self.cli_dir.get() {
                let inherited = command
                    .get_env("PATH")
                    .into_iter()
                    .flat_map(std::env::split_paths);
                if let Ok(path) =
                    std::env::join_paths(std::iter::once(dir.clone()).chain(inherited))
                {
                    command.env("PATH", path);
                }
            }
            if let Some(profile) = self.mail_profile.get() {
                command.env("VVORKFLOW_PROFILE", profile);
            }
            command.env("VVORKFLOW_CLI", cli);
            command.env("VVORKFLOW_SESSION", &id);
            command.env("VVORKFLOW_MAILBOX_KEY", mailbox_key.to_string());
        }
        if let Some((name, value)) = crate::locale::shell_locale() {
            command.env(name, value);
        }
        for (name, value) in launch.iter().flat_map(|launch| &launch.env) {
            match value {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            }
        }
        let mut child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| failed(&error))?;
        drop(pair.slave);
        #[cfg(windows)]
        if let (Some(job), Some(shell)) = (&job, child.process_id()) {
            job.add(shell);
        }
        let (reader, mut writer, stop) = match port::open(pair.master.as_ref()) {
            Ok(ports) => ports,
            Err(error) => {
                let _ = child.kill();
                return Err(failed(&error));
            }
        };

        let language = language(program, launch.as_ref().map(|launch| &launch.origin));
        // A launched session has the name of its profile until its program
        // sets a title.
        let name = match &launch {
            Some(launch) => launch.origin.profile.clone(),
            None => Path::new(&program)
                .file_name()
                .map_or(program.clone(), |name| name.to_string_lossy().into_owned()),
        };
        let session = Arc::new(Session {
            mailbox_key,
            images: images::Pasted::default(),
            id,
            folder,
            shell: name,
            language,
            workspace,
            launched: launch.as_ref().map(|launch| launch.origin.clone()),
            ended: Condvar::new(),
            history: self.history.lease(),
            state: Arc::new(Turns::new(State {
                terminal: Terminal::new(columns, rows),
                clients: Vec::new(),
                titles: 0,
                turns: 0,
                #[cfg(windows)]
                shell_output: false,
                ended: false,
            })),
            input: Arc::new(Input {
                queue: Mutex::new((VecDeque::new(), false)),
                ready: Condvar::new(),
            }),
            process: child.process_id(),
            #[cfg(windows)]
            killer: Mutex::new(child.clone_killer()),
            #[cfg(windows)]
            job,
            master: Mutex::new(Some(pair.master)),
            stop,
        });
        let info = session.info();
        locks::lock(&self.list).push(Arc::clone(&session));
        if let Some(launch) = &launch {
            *locks::lock(&self.last_launch) = Some(launch.now);
        }
        drop(closed);

        // The reader: it never waits for a client.
        let (drained, drain) = mpsc::channel::<()>();
        let reading = Arc::clone(&session);
        crate::sharing::spawn_shared(move || {
            reader.read(|bytes| reading.output(bytes));
            let _ = drained.send(());
        });

        // The writer of the input, in order.
        let input = Arc::clone(&session.input);
        crate::sharing::spawn_shared(move || {
            loop {
                let bytes: Vec<u8> = {
                    let mut queue = locks::lock(&input.queue);
                    while queue.0.is_empty() && !queue.1 {
                        queue = locks::wait(&input.ready, queue);
                    }
                    if queue.1 {
                        return;
                    }
                    queue.0.drain(..).collect()
                };
                if !writer.write(&bytes) {
                    return;
                }
                crate::input_trace::mark("pty", &bytes);
            }
        });

        // The end of the shell.
        let sessions = Arc::clone(self);
        let ending = Arc::clone(&session);
        crate::sharing::spawn_shared(move || {
            let exit = wait(&mut child);
            // Read the output that is left, for a moment.
            let _ = drain.recv_timeout(DRAIN_TIME);
            ending.end(exit);
            let mut list = locks::lock(&sessions.list);
            list.retain(|session| !Arc::ptr_eq(session, &ending));
            sessions.changed.notify_all();
            drop(list);
            if let Some(wake) = locks::lock(&sessions.on_ended).clone() {
                wake();
            }
        });
        if let Some(created) = locks::lock(&self.on_created).clone() {
            created(info.clone());
        }
        Ok(info)
    }

    /// Ends each session, as [`Session::kill`] does, with one limit of
    /// [`KILL_TIME`] for all of them, and takes no new session.
    pub fn end_all(&self) {
        self.end_all_until(Instant::now() + KILL_TIME);
    }

    /// Closes this engine to new sessions, hangs up its own sessions and
    /// forces the remaining ones at the caller's single shutdown deadline.
    pub fn end_all_until(&self, deadline: Instant) {
        *locks::lock(&self.closed) = true;
        let sessions: Vec<Arc<Session>> = locks::lock(&self.list).clone();
        for session in &sessions {
            session.hang_up();
        }
        let mut list = locks::lock(&self.list);
        while !list.is_empty() {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            list = locks::wait_timeout(&self.changed, list, left).0;
        }
        let left: Vec<Arc<Session>> = list.clone();
        drop(list);
        for session in left {
            session.force();
        }
    }
}

#[cfg(all(test, unix))]
#[test]
fn a_client_can_set_the_pixel_extent_without_changing_the_grid() {
    let root = tempfile::tempdir().unwrap();
    let sessions = Arc::new(Sessions::default());
    let profile = TerminalProfile {
        name: "cat".into(),
        program: "/bin/cat".into(),
        arguments: vec![],
        default: false,
    };
    let info = sessions
        .create(root.path(), 80, 24, &profile, None)
        .unwrap();
    let session = sessions.get(&info.id).unwrap();
    let size = || {
        locks::lock(&session.master)
            .as_ref()
            .unwrap()
            .get_size()
            .unwrap()
    };
    let pixels = TerminalPixels {
        width: 640,
        height: 384,
    };
    session.resize(80, 24, Some(pixels)).unwrap();
    let measured = size();
    assert_eq!((measured.cols, measured.rows), (80, 24));
    assert_eq!((measured.pixel_width, measured.pixel_height), (640, 384));
    session.resize(90, 25, None).unwrap();
    let legacy = size();
    assert_eq!((legacy.pixel_width, legacy.pixel_height), (0, 0));
    sessions.end_all();
}

// The error that the kernel of macOS returns when an open of /dev/ptmx lost
// the race for a minor number ten times, as portable-pty reports it.
#[test]
fn only_a_redriven_open_of_a_pseudo_terminal_opens_again() {
    let error = |code| {
        format!(
            "failed to openpty: {:?}",
            std::io::Error::from_raw_os_error(code)
        )
    };
    assert!(redriven(&error(-6)));
    // ENXIO, out of pseudo terminals, and another negative code.
    assert!(!redriven(&error(6)));
    assert!(!redriven(&error(-60)));
    // The same code from the step after the open is not the race.
    let cloexec = format!(
        "fcntl to set CLOEXEC failed: {:?}",
        std::io::Error::from_raw_os_error(-6)
    );
    assert!(!redriven(&cloexec));
}

// The launched sessions: at most the policy's count at once over this
// engine and the earlier ones, a gap of LAUNCH_GAP after an accepted launch,
// and never more than MAX_LAUNCHED (docs/architecture/limits.md).
#[test]
fn launches_keep_their_count_and_their_gap() {
    let start = Instant::now();
    let later = |seconds| start + Duration::from_secs(seconds);
    assert!(admit_launch(0, 0, 2, None, start).is_ok());
    assert!(admit_launch(1, 0, 2, Some(start), later(3)).is_ok());
    // The count of this engine and the earlier engines together.
    let full = admit_launch(1, 1, 2, Some(start), later(9)).unwrap_err();
    assert_eq!(full.code, vvorkflow_protocol::ErrorCode::FailedPrecondition);
    assert!(full.message.contains("2 launched"), "{}", full.message);
    // A policy above the hard cap counts as the cap.
    assert!(admit_launch(3, 0, 8, Some(start), later(9)).is_ok());
    assert!(admit_launch(4, 0, 8, Some(start), later(9)).is_err());
    // Three seconds between two accepted launches.
    let soon = admit_launch(0, 0, 4, Some(start), start + Duration::from_millis(2999));
    assert_eq!(
        soon.unwrap_err().code,
        vvorkflow_protocol::ErrorCode::FailedPrecondition
    );
}

#[cfg(unix)]
#[test]
fn a_launched_session_has_its_origin_and_counts_apart_from_the_others() {
    let root = tempfile::tempdir().unwrap();
    let sessions = Arc::new(Sessions::default());
    let profile = TerminalProfile {
        name: "cat".into(),
        program: "/bin/cat".into(),
        arguments: vec![],
        default: false,
    };
    let start = Instant::now();
    let launch = |id: &str, seconds| Launch {
        origin: LaunchOrigin {
            id: id.into(),
            parent: "parent".into(),
            parent_agent: Some("agent".into()),
            parent_program: Some(vvorkflow_protocol::MailAgent::Codex),
            profile: "shell".into(),
            model: None,
            effort: None,
            prompt_bytes: None,
            launched_ms: 1,
        },
        max_concurrent: 1,
        earlier: 0,
        now: start + Duration::from_secs(seconds),
        env: Vec::new(),
    };
    let first = sessions
        .create_launched(root.path(), 80, 24, &profile, None, Some(launch("a", 0)))
        .unwrap();
    assert_eq!(first.launched.as_ref().map(|l| l.id.as_str()), Some("a"));
    // Its tab has the name of the profile until the program sets a title.
    assert_eq!(first.title, "shell");
    assert!(
        sessions
            .create_launched(root.path(), 80, 24, &profile, None, Some(launch("b", 10)))
            .is_err()
    );
    // A terminal of the user is not a launch.
    let manual = sessions
        .create(root.path(), 80, 24, &profile, None)
        .unwrap();
    assert_eq!(manual.launched, None);
    assert_eq!(manual.title, "cat");
    let killed = sessions.get(&first.id).unwrap();
    killed.kill();
    for _ in 0..200 {
        if killed.has_ended() {
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    // The gap counts from the last accepted launch, not from a refused one.
    let next = sessions.create_launched(root.path(), 80, 24, &profile, None, Some(launch("c", 11)));
    assert!(next.is_ok(), "{next:?}");
    sessions.end_all();
}

/// Waits for the end of the shell, and tells how it ended.
fn wait(child: &mut Box<dyn portable_pty::Child + Send + Sync>) -> Exit {
    #[cfg(unix)]
    if let Some(process) =
        (&mut **child as &mut dyn portable_pty::Child).downcast_mut::<std::process::Child>()
    {
        use std::os::unix::process::ExitStatusExt;
        return match process.wait() {
            Ok(status) => Exit {
                code: status.code().map(|code| code as u32),
                signal: status.signal(),
            },
            Err(_) => Exit {
                code: None,
                signal: None,
            },
        };
    }
    match child.wait() {
        Ok(status) => Exit {
            code: Some(status.exit_code()),
            signal: None,
        },
        Err(_) => Exit {
            code: None,
            signal: None,
        },
    }
}

/// The reader and the writer of a pseudo-terminal, and what stops them at the
/// end of the session.
///
/// On Unix, each one has its own descriptor of the master, in non-blocking
/// mode, and waits for the terminal in a poll (kqueue or epoll) that the stop
/// also wakes: the stop then ends a wait for output that does not come, and
/// a write that waits for a program that does not read.
#[cfg(unix)]
mod port {
    use std::io;
    use std::os::fd::{AsRawFd, BorrowedFd, OwnedFd};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use mio::unix::SourceFd;
    use mio::{Events, Interest, Poll, Token, Waker};
    use portable_pty::MasterPty;
    use rustix::io::Errno;

    const READY: Token = Token(0);
    const STOPPED: Token = Token(1);

    /// Stops the reader and the writer of one pseudo-terminal.
    pub(super) struct Stop {
        stopped: Arc<AtomicBool>,
        wakers: [Waker; 2],
    }

    impl Stop {
        pub(super) fn stop(&self) {
            self.stopped.store(true, Ordering::Release);
            for waker in &self.wakers {
                let _ = waker.wake();
            }
        }
    }

    struct Port {
        fd: OwnedFd,
        poll: Poll,
        events: Events,
        stopped: Arc<AtomicBool>,
    }

    impl Port {
        fn new(
            fd: OwnedFd,
            interest: Interest,
            stopped: Arc<AtomicBool>,
        ) -> io::Result<(Port, Waker)> {
            let poll = Poll::new()?;
            poll.registry()
                .register(&mut SourceFd(&fd.as_raw_fd()), READY, interest)?;
            let waker = Waker::new(poll.registry(), STOPPED)?;
            let port = Port {
                fd,
                poll,
                events: Events::with_capacity(4),
                stopped,
            };
            Ok((port, waker))
        }

        fn stopped(&self) -> bool {
            self.stopped.load(Ordering::Acquire)
        }

        /// Waits until the terminal can take the operation again. Returns
        /// false after the stop.
        fn wait(&mut self) -> bool {
            loop {
                if self.stopped() {
                    return false;
                }
                match self.poll.poll(&mut self.events, None) {
                    Ok(()) => return !self.stopped(),
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                    Err(_) => return false,
                }
            }
        }
    }

    pub(super) struct Reader(Port);

    impl Reader {
        /// Gives each output of the terminal to `output`, until the terminal
        /// closes or the stop.
        pub(super) fn read(mut self, mut output: impl FnMut(&[u8])) {
            let mut buffer = vec![0; 64 * 1024];
            // A check on each read, because a program that writes all the time
            // does not let the read wait.
            while !self.0.stopped() {
                match rustix::io::read(&self.0.fd, &mut buffer[..]) {
                    Ok(0) => return,
                    Ok(count) => output(&buffer[..count]),
                    Err(Errno::INTR) => {}
                    Err(Errno::AGAIN) => {
                        if !self.0.wait() {
                            return;
                        }
                    }
                    // EIO: no program has the terminal open any longer.
                    Err(_) => return,
                }
            }
        }
    }

    pub(super) struct Writer(Port);

    impl Writer {
        /// Writes all of `bytes`. Returns false when the terminal closed, or
        /// after the stop.
        pub(super) fn write(&mut self, mut bytes: &[u8]) -> bool {
            while !bytes.is_empty() {
                if self.0.stopped() {
                    return false;
                }
                match rustix::io::write(&self.0.fd, bytes) {
                    Ok(count) => bytes = &bytes[count..],
                    Err(Errno::INTR) => {}
                    Err(Errno::AGAIN) => {
                        if !self.0.wait() {
                            return false;
                        }
                    }
                    Err(_) => return false,
                }
            }
            true
        }
    }

    pub(super) fn open(master: &dyn MasterPty) -> io::Result<(Reader, Writer, Stop)> {
        let raw = master
            .as_raw_fd()
            .ok_or_else(|| io::Error::other("The pseudo-terminal has no descriptor."))?;
        // SAFETY: the master owns the descriptor, and keeps it open while
        // this function runs.
        let master = unsafe { BorrowedFd::borrow_raw(raw) };
        // The shells of the next sessions do not get these descriptors.
        let reader = rustix::io::fcntl_dupfd_cloexec(master, 0)?;
        let writer = rustix::io::fcntl_dupfd_cloexec(master, 0)?;
        // The flag is on the open file, which all the descriptors of the
        // master share; only the reader and the writer read and write it.
        let flags = rustix::fs::fcntl_getfl(&reader)?;
        rustix::fs::fcntl_setfl(&reader, flags | rustix::fs::OFlags::NONBLOCK)?;
        let stopped = Arc::new(AtomicBool::new(false));
        let (reader, read_waker) = Port::new(reader, Interest::READABLE, Arc::clone(&stopped))?;
        let (writer, write_waker) = Port::new(writer, Interest::WRITABLE, Arc::clone(&stopped))?;
        let stop = Stop {
            stopped,
            wakers: [read_waker, write_waker],
        };
        Ok((Reader(reader), Writer(writer), stop))
    }
}

/// The reader and the writer of a pseudo-terminal. On Windows, the end of the
/// session closes the ConPTY, which ends the read and the write: the stop has
/// nothing more to do.
#[cfg(windows)]
mod port {
    use std::io::{self, Read, Write};

    use portable_pty::MasterPty;

    pub(super) struct Stop;

    impl Stop {
        pub(super) fn stop(&self) {}
    }

    pub(super) struct Reader(Box<dyn Read + Send>);

    impl Reader {
        /// Gives each output of the terminal to `output`, until it closes.
        pub(super) fn read(mut self, mut output: impl FnMut(&[u8])) {
            let mut buffer = vec![0; 64 * 1024];
            while let Ok(count) = self.0.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                output(&buffer[..count]);
            }
        }
    }

    pub(super) struct Writer(Box<dyn Write + Send>);

    impl Writer {
        /// Writes all of `bytes`. Returns false when the terminal closed.
        pub(super) fn write(&mut self, bytes: &[u8]) -> bool {
            self.0
                .write_all(bytes)
                .and_then(|()| self.0.flush())
                .is_ok()
        }
    }

    pub(super) fn open(master: &dyn MasterPty) -> io::Result<(Reader, Writer, Stop)> {
        let reader = master.try_clone_reader().map_err(io::Error::other)?;
        let writer = master.take_writer().map_err(io::Error::other)?;
        Ok((Reader(reader), Writer(writer), Stop))
    }
}

// A test thread is a caller of the engine, as a thread of the engine process is.
#[allow(clippy::disallowed_methods)]
#[cfg(test)]
mod tests {
    use super::*;

    /// A state with one attached client, and the count of its wakes.
    fn attached() -> (State, Arc<AtomicUsize>) {
        let wakes = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&wakes);
        let state = State {
            terminal: Terminal::new(80, 24),
            titles: 0,
            turns: 0,
            clients: vec![Queue::new(
                Subscription::Output,
                false,
                1,
                false,
                Arc::new(move || {
                    count.fetch_add(1, Ordering::Relaxed);
                }),
            )],
            #[cfg(windows)]
            shell_output: false,
            ended: false,
        };
        (state, wakes)
    }

    /// Reads `read` as [`Session::output`] does, in parts of `part` bytes.
    fn read(state: &mut State, read: &[u8], part: usize) {
        for (index, bytes) in read.chunks(part).enumerate() {
            state.read(bytes, index > 0);
        }
        state.wake_changed();
    }

    fn output(bytes: &[u8]) -> Delivery {
        Delivery::Output {
            bytes: bytes.to_vec(),
            passive: false,
        }
    }

    /// A state whose client fell behind: 100 numbered lines, 77 of them in
    /// the scrollback of the 24 rows, and then more output than the queue
    /// holds, which only overwrites the first row.
    fn behind() -> (State, Arc<AtomicUsize>) {
        let (mut state, wakes) = attached();
        let lines: String = (1..=100).map(|n| format!("\r\nline {n:03}")).collect();
        read(&mut state, lines.as_bytes(), OUTPUT_PART);
        state.take(1, Instant::now());
        let flood = b"\x1b[1;1Hflood".repeat(OUTPUT_LIMIT / 11 + 1);
        read(&mut state, &flood, 4096);
        (state, wakes)
    }

    /// The screen bytes of a screen frame, as text.
    fn screen_of(delivery: &Delivery) -> String {
        match delivery {
            Delivery::Screen { bytes, .. } => String::from_utf8_lossy(bytes).into_owned(),
            other => panic!("not a screen: {other:?}"),
        }
    }

    #[test]
    fn clear_sends_the_screen_to_each_output_client_and_survives_reattach() {
        let (mut state, _) = attached();
        let now = Instant::now();
        state.attach(2, Arc::new(|| {}), true);
        read(&mut state, b"old\r\nprompt", OUTPUT_PART);
        state.take(1, now);
        state.take(2, now);
        state.clear_buffer();
        read(&mut state, b"!", OUTPUT_PART);
        for client in [1, 2] {
            let frames = state.take(client, now);
            assert_eq!(frames.len(), 1);
            let screen = screen_of(&frames[0]);
            assert!(screen.contains("prompt!") && !screen.contains("old"));
        }
        state.attach(1, Arc::new(|| {}), false);
        let screen = screen_of(&state.take(1, now)[0]);
        assert!(screen.contains("prompt!") && !screen.contains("old"));
        read(&mut state, b"\x1b[?1049hfull", OUTPUT_PART);
        state.take(1, now);
        state.clear_buffer();
        assert!(state.take(1, now).is_empty());
    }

    /// A client that falls behind gets snapshots of the visible rows, at most
    /// one each [`SNAPSHOT_TIME`], and the output between them changes only
    /// the state. Each snapshot wakes the client, so that the writer of the
    /// connection takes again after it sent the snapshot. When the client
    /// took a snapshot and no output came after it, the overload ends: the
    /// client gets the full screen, with the scrollback, and then output.
    #[test]
    fn a_client_that_falls_behind_gets_snapshots_until_it_took_one_with_no_output_after_it() {
        let (mut state, wakes) = behind();
        let start = Instant::now();
        let woken = wakes.load(Ordering::Relaxed);
        let taken = state.take(1, start);
        assert_eq!(taken.len(), 1, "{taken:?}");
        let snapshot = screen_of(&taken[0]);
        assert!(snapshot.contains("flood"), "{snapshot:?}");
        assert!(snapshot.contains("line 100"), "{snapshot:?}");
        assert!(!snapshot.contains("line 001"), "{snapshot:?}");
        assert_eq!(wakes.load(Ordering::Relaxed), woken + 1);

        // Output before the time: the next snapshot waits for it.
        read(&mut state, b"\x1b[2;1Hmore", OUTPUT_PART);
        assert_eq!(state.take(1, start + SNAPSHOT_TIME / 2), []);
        assert_eq!(state.due(1), Some(start + SNAPSHOT_TIME));
        let taken = state.take(1, start + SNAPSHOT_TIME);
        assert_eq!(taken.len(), 1, "{taken:?}");
        let snapshot = screen_of(&taken[0]);
        assert!(snapshot.contains("more"), "{snapshot:?}");
        assert!(!snapshot.contains("line 001"), "{snapshot:?}");
        assert_eq!(state.due(1), None);

        // The client took that snapshot, and no output came after it.
        let taken = state.take(1, start + SNAPSHOT_TIME);
        assert_eq!(taken.len(), 1, "{taken:?}");
        let screen = screen_of(&taken[0]);
        assert!(screen.contains("line 001"), "{screen:?}");
        assert!(screen.contains("more"), "{screen:?}");
        read(&mut state, b"\r\nafter", OUTPUT_PART);
        assert_eq!(state.take(1, start + SNAPSHOT_TIME), [output(b"\r\nafter")]);
    }

    /// The end of the session also ends an overload: the client gets the
    /// full screen before the end, even when the next snapshot waits.
    #[test]
    fn the_end_of_a_session_gives_a_client_that_is_behind_the_full_screen() {
        let (mut state, _) = behind();
        let start = Instant::now();
        state.take(1, start);
        read(&mut state, b"\x1b[2;1Hlast", OUTPUT_PART);
        let exit = Exit {
            code: Some(0),
            signal: None,
        };
        // As `Session::end` does.
        state.clients[0].items.push_back(Delivery::Ended(exit));
        let taken = state.take(1, start + SNAPSHOT_TIME / 2);
        assert_eq!(taken.len(), 2, "{taken:?}");
        let screen = screen_of(&taken[0]);
        assert!(screen.contains("line 001"), "{screen:?}");
        assert!(screen.contains("last"), "{screen:?}");
        assert_eq!(taken[1], Delivery::Ended(exit));
    }

    /// The queries that xterm.js and its image add-on answer: the device
    /// attributes, the status and cursor reports, the mode reports, the
    /// version, the keyboard flags, the window reports, the graphics
    /// attributes, the color reports, the status strings, the capabilities,
    /// and the Kitty graphics.
    const QUERIES: [&[u8]; 23] = [
        b"\x1b[c",
        b"\x1b[0c",
        b"\x1b[>c",
        b"\x1b[5n",
        b"\x1b[6n",
        b"\x1b[?6n",
        b"\x1b[?996n",
        b"\x1b[4$p",
        b"\x1b[?2004$p",
        b"\x1b[>q",
        b"\x1b[>0q",
        b"\x1b[?u",
        b"\x1b[14t",
        b"\x1b[16t",
        b"\x1b[18t",
        b"\x1b[?1;1;0S",
        b"\x1b]4;1;?\x07",
        b"\x1b]10;?\x07",
        b"\x1b]11;?\x07",
        b"\x1b]12;?\x07",
        b"\x1bP$qr\x1b\\",
        b"\x1bP+q544e\x1b\\",
        b"\x1b_Gi=1,a=q;AAAA\x1b\\",
    ];

    /// A query while the only client is behind gets exactly one answer: the
    /// engine does not answer it, and the client gets a snapshot of the state
    /// and then the query, which its terminal answers.
    #[test]
    fn a_query_while_the_client_is_behind_goes_to_the_client_after_a_snapshot() {
        for query in QUERIES {
            let (mut state, _) = behind();
            let start = Instant::now();
            state.take(1, start);
            let (_, unanswered) = state.read(query, false);
            assert_eq!(unanswered, b"", "{:?}", String::from_utf8_lossy(query));
            let taken = state.take(1, start);
            assert_eq!(
                taken.len(),
                2,
                "{:?}: {taken:?}",
                String::from_utf8_lossy(query)
            );
            assert!(!screen_of(&taken[0]).contains("line 001"));
            assert_eq!(
                taken[1],
                Delivery::Output {
                    bytes: query.to_vec(),
                    passive: false
                },
                "{:?}",
                String::from_utf8_lossy(query)
            );
        }
    }

    /// The snapshot before a query has the state of the query, so the
    /// terminal of the client answers as it would with all the output.
    #[test]
    fn the_terminal_of_a_client_that_is_behind_answers_from_the_state_of_the_query() {
        let (mut state, _) = behind();
        let start = Instant::now();
        state.take(1, start);
        state.read(b"\x1b[3;7H\x1b[6n", false);
        let mut client = Terminal::new(80, 24);
        let mut replies = Vec::new();
        for delivery in state.take(1, start) {
            match delivery {
                Delivery::Screen { bytes, .. } => {
                    client = Terminal::new(80, 24);
                    client.write(&bytes);
                }
                Delivery::Output { bytes, .. } => replies.extend(client.write(&bytes)),
                other => panic!("{other:?}"),
            }
        }
        assert_eq!(replies, b"\x1b[3;7R");
    }

    /// A client that waits for its screen answers a query too: it gets a
    /// snapshot and the query before that screen.
    #[test]
    fn a_query_while_the_client_waits_for_its_screen_comes_before_the_screen() {
        let (mut state, _) = attached();
        read(&mut state, b"\r\nline 001", OUTPUT_PART);
        state.take(1, Instant::now());
        // As `Session::attach` asks for the screen again.
        state.clients[0].screen = true;
        let (_, unanswered) = state.read(b"\x1b]11;?\x07", false);
        assert_eq!(unanswered, b"");
        let taken = state.take(1, Instant::now());
        assert_eq!(taken.len(), 3, "{taken:?}");
        assert!(matches!(taken[0], Delivery::Screen { .. }));
        assert_eq!(taken[1], output(b"\x1b]11;?\x07"));
        assert!(screen_of(&taken[2]).contains("line 001"));
    }

    /// Output that asks nothing changes only the state of a client that is
    /// behind.
    #[test]
    fn output_that_asks_nothing_does_not_go_to_a_client_that_is_behind() {
        let others: [&[u8]; 8] = [
            b"\x1b[1m",
            b"\x1b[2;3H",
            b"\x1b]0;title\x07",
            b"\x1b]11;#000000\x07",
            b"\x1b[22t",
            b"\x1b[?2026h",
            b"\x1bPq#0;2;0;0;0\x1b\\",
            b"\x1b_Xnote\x1b\\",
        ];
        for other in others {
            let (mut state, _) = behind();
            let start = Instant::now();
            state.take(1, start);
            state.read(other, false);
            assert_eq!(
                state.take(1, start),
                [],
                "{:?}",
                String::from_utf8_lossy(other)
            );
        }
    }

    /// Among the clients that can answer, an old terminal that always
    /// answers comes first, and then the most recently active client: an
    /// attach, an input, a size or a clear makes a client active.
    #[test]
    fn the_most_recently_active_client_answers_the_queries() {
        let (mut state, _) = attached();
        state.take(1, Instant::now());
        for client in [2, 3] {
            state.attach(client, Arc::new(|| {}), true);
            state.take(client, Instant::now());
        }
        // The cursor position query of a program: only one client answers.
        let answers = |state: &mut State| {
            state.read(b"\x1b[6n", false);
            [1, 2, 3].map(|client| {
                state.take(client, Instant::now()).iter().any(|item| {
                    matches!(item, Delivery::Output { passive: false, bytes } if bytes.ends_with(b"\x1b[6n"))
                })
            })
        };
        // Client 1 always answers: it reads no passive output.
        assert_eq!(answers(&mut state), [true, false, false]);
        state.clients.retain(|queue| queue.client != 1);
        // Client 3 attached last.
        assert_eq!(answers(&mut state), [false, false, true]);
        state.note_active(2);
        assert_eq!(answers(&mut state), [false, true, false]);
        state.note_active(3);
        assert_eq!(answers(&mut state), [false, false, true]);
    }

    /// A client takes at most one turn of output in each take, in the order
    /// of the output, and the rest, with the end, in its next takes.
    #[test]
    fn a_take_gives_one_turn_of_output_and_keeps_the_rest_in_order() {
        let (mut state, _) = attached();
        state.take(1, Instant::now());
        let text: Vec<u8> = (0..40 * 1024).map(|n| b'a' + (n % 26) as u8).collect();
        for part in text.chunks(1000) {
            state.read(part, false);
        }
        state.ended = true;
        state.clients[0].items.push_back(Delivery::Ended(Exit {
            code: Some(0),
            signal: None,
        }));
        let output = |taken: &[Delivery]| -> Vec<u8> {
            taken
                .iter()
                .filter_map(|item| match item {
                    Delivery::Output { bytes, .. } => Some(bytes.clone()),
                    _ => None,
                })
                .flatten()
                .collect()
        };
        let mut all = Vec::new();
        let (first, more) = state.take_turn(1, Instant::now(), 16 * 1024);
        assert!(more);
        assert_eq!(output(&first).len(), 16 * 1024);
        assert!(!first.iter().any(|item| matches!(item, Delivery::Ended(_))));
        all.extend(output(&first));
        let (second, more) = state.take_turn(1, Instant::now(), 16 * 1024);
        assert!(more);
        all.extend(output(&second));
        let (last, more) = state.take_turn(1, Instant::now(), 16 * 1024);
        assert!(!more);
        assert!(matches!(last.last(), Some(Delivery::Ended(_))));
        all.extend(output(&last));
        assert_eq!(all, text);
    }

    /// A state whose only client hid its terminal after 30 numbered lines.
    #[cfg(unix)]
    #[test]
    fn reattach_restores_the_requested_history_and_rejects_invalid_limits() {
        let root = tempfile::tempdir().unwrap();
        let sessions = Arc::new(Sessions::default());
        let profile = TerminalProfile {
            name: "cat".into(),
            program: "/bin/cat".into(),
            arguments: vec![],
            default: false,
        };
        let info = sessions
            .create(root.path(), 80, 24, &profile, None)
            .unwrap();
        let session = sessions.get(&info.id).unwrap();
        let attach = |lines| session.attach_with_history(1, Arc::new(|| {}), true, lines);
        for limit in [499, 50_001] {
            assert_eq!(
                attach(Some(limit)).unwrap_err().code,
                vvorkflow_protocol::ErrorCode::InvalidArgument
            );
            assert!(session.take(1).is_empty());
        }
        attach(Some(50_000)).unwrap();
        session.detach(1);
        session.output(b"first\r\n");
        session.output(&b"row\r\n".repeat(6000));
        let restored = |limit| {
            attach(limit).unwrap();
            let deliveries = session.take(1);
            let Delivery::Screen { bytes, .. } = &deliveries[0] else {
                panic!("no screen")
            };
            bytes.windows(5).any(|s| s == b"first")
        };
        assert!(restored(None));
        assert!(!restored(Some(500)));
        assert!(!restored(Some(50_000)));
        sessions.end_all();
    }

    #[test]
    fn the_oldest_history_goes_first_across_sessions_above_the_floor() {
        let budget = Arc::new(history::Budget::default());
        let lease = budget.lease();
        let session = || {
            let (mut state, _) = attached();
            state.terminal = Terminal::new(20, 1);
            Arc::new(Turns::new(state))
        };
        let first = session();
        let second = session();
        let fill = |state: &Arc<Turns<State>>| {
            state.lock().terminal.write(b"a\r\nb\r\n");
            lease.update(state);
        };
        fill(&first);
        fill(&second);
        fill(&first);
        let line = second.lock().terminal.history().first_bytes;
        lease.balance(&first, 3 * line, line);
        assert_eq!(first.lock().terminal.history().lines, 2);
        assert_eq!(second.lock().terminal.history().lines, 1);
        drop(second);
        lease.balance(&first, 2 * line, line);
        assert_eq!(first.lock().terminal.history().lines, 2);
    }

    fn hidden() -> State {
        let (mut state, _) = attached();
        let lines: String = (1..=30).map(|n| format!("\r\nline {n:03}")).collect();
        read(&mut state, lines.as_bytes(), OUTPUT_PART);
        state.take(1, Instant::now());
        assert!(state.hide(1));
        state
    }

    /// A hidden terminal takes no output and no size change, and gets the
    /// full screen, with the scrollback, when its client attaches again.
    #[test]
    fn a_hidden_terminal_takes_no_output_and_gets_the_screen_when_it_shows() {
        let mut state = hidden();
        read(&mut state, b"\r\nline 031 while hidden", OUTPUT_PART);
        state.resize(90, 30);
        assert_eq!(state.take(1, Instant::now()), []);
        assert_eq!(state.due(1), None);
        state.attach(1, Arc::new(|| {}), false);
        let taken = state.take(1, Instant::now());
        assert_eq!(taken.len(), 1, "{taken:?}");
        assert!(matches!(
            taken[0],
            Delivery::Screen {
                columns: 90,
                rows: 30,
                ..
            }
        ));
        let screen = screen_of(&taken[0]);
        assert!(screen.contains("line 001"), "{screen:?}");
        assert!(screen.contains("line 031 while hidden"), "{screen:?}");
    }

    /// The end of the session gives a hidden terminal the full screen, so
    /// that it shows the last output, and then the end.
    #[test]
    fn a_hidden_terminal_gets_the_full_screen_and_then_the_end() {
        let mut state = hidden();
        read(&mut state, b"\r\nthe last words", OUTPUT_PART);
        let exit = Exit {
            code: Some(0),
            signal: None,
        };
        state.clients[0].items.push_back(Delivery::Ended(exit));
        let taken = state.take(1, Instant::now());
        assert_eq!(taken.len(), 2, "{taken:?}");
        assert!(screen_of(&taken[0]).contains("the last words"));
        assert_eq!(taken[1], Delivery::Ended(exit));
    }

    /// A query that no other client answers goes to a hidden terminal after
    /// a snapshot, so that it gets exactly one answer.
    #[test]
    fn a_hidden_terminal_answers_a_query_that_no_other_client_answers() {
        let mut state = hidden();
        let (_, unanswered) = state.read(b"\x1b[3;7H\x1b]11;?\x07", false);
        assert_eq!(unanswered, b"");
        let taken = state.take(1, Instant::now());
        assert_eq!(taken.len(), 2, "{taken:?}");
        assert!(!screen_of(&taken[0]).contains("line 001"));
        assert_eq!(taken[1], output(b"\x1b]11;?\x07"));
    }

    #[test]
    fn hidden_cursor_reports_use_the_position_of_each_query_without_screens() {
        let mut state = hidden();
        let (_, replies) = state.read(b"\x1b[3;7H\x1b[6n\x1b[5;1H\x1b[?6n", false);
        assert_eq!(replies, b"\x1b[3;7R\x1b[?5;1R");
        assert!(state.take(1, Instant::now()).is_empty());
        let mixed = b"\x1b[6n\x1b]11;?\x07";
        let (_, replies) = state.read(mixed, false);
        assert!(replies.is_empty());
        let taken = state.take(1, Instant::now());
        assert_eq!(taken.len(), 2);
        assert_eq!(taken[1], output(mixed));
    }

    /// Each title that the program sets goes to a hidden terminal, as the
    /// title sequence alone, so that its tab shows the title. It is passive
    /// output only for a client that takes passive output.
    #[test]
    fn a_hidden_terminal_gets_each_title_of_the_program() {
        let mut state = hidden();
        read(
            &mut state,
            b"\x1b]0;\xe2\x9c\xb3 working\x07output",
            OUTPUT_PART,
        );
        read(&mut state, b"more output", OUTPUT_PART);
        read(&mut state, b"\x1b]2;first\x07\x1b]2;done\x07", OUTPUT_PART);
        assert_eq!(
            state.take(1, Instant::now()),
            [
                Delivery::Output {
                    bytes: "\x1b]2;\u{2733} working\x07".into(),
                    passive: false,
                },
                Delivery::Output {
                    bytes: b"\x1b]2;done\x07".to_vec(),
                    passive: false,
                },
            ]
        );
    }

    /// A size change while a client is behind comes with its next snapshot,
    /// which has the new size.
    #[test]
    fn a_size_change_while_behind_comes_with_the_next_snapshot() {
        let (mut state, _) = behind();
        let start = Instant::now();
        state.take(1, start);
        state.resize(100, 30);
        assert_eq!(state.due(1), Some(start + SNAPSHOT_TIME));
        let taken = state.take(1, start + SNAPSHOT_TIME);
        assert!(
            matches!(
                taken.as_slice(),
                [Delivery::Screen {
                    columns: 100,
                    rows: 30,
                    ..
                }]
            ),
            "{taken:?}"
        );
    }

    /// The parts of one read make one frame and one wake. A take or a size
    /// change between two parts starts a new frame, and so does the next
    /// read: no byte is lost or comes twice, and the order stays.
    #[test]
    fn the_parts_of_a_read_stay_one_frame() {
        let (mut state, wakes) = attached();
        read(&mut state, b"one read in parts", 5);
        read(&mut state, b"next", 5);
        assert_eq!(
            Vec::from(std::mem::take(&mut state.clients[0].items)),
            [output(b"one read in parts"), output(b"next")]
        );
        assert_eq!(wakes.load(Ordering::Relaxed), 2);

        state.read(b"taken", false);
        let taken = std::mem::take(&mut state.clients[0].items);
        state.clients[0].items.push_back(Delivery::Resized {
            columns: 80,
            rows: 24,
        });
        state.read(b" after", true);
        state.read(b" more", true);
        assert_eq!(Vec::from(taken), [output(b"taken")]);
        assert_eq!(
            Vec::from(std::mem::take(&mut state.clients[0].items)),
            [
                Delivery::Resized {
                    columns: 80,
                    rows: 24
                },
                output(b" after more")
            ]
        );
    }

    /// The reader takes the lock for one part at a time: a thread that waits
    /// for it gets it before the next part.
    #[test]
    fn a_waiting_thread_gets_the_lock_before_the_next_part() {
        let turns = Arc::new(Turns::new(Vec::new()));
        let part = turns.lock_part();
        let other = {
            let turns = Arc::clone(&turns);
            std::thread::spawn(move || turns.lock().push("other"))
        };
        while turns.waiting.load(Ordering::Acquire) == 0 {
            std::thread::yield_now();
        }
        drop(part);
        turns.lock_part().push("next part");
        other.join().unwrap();
        assert_eq!(*turns.lock(), ["other", "next part"]);
    }
}

#[test]
fn a_launched_agent_reads_no_commands_of_its_shell() {
    let program = if cfg!(windows) {
        r"C:\Windows\System32\cmd.exe"
    } else {
        "/bin/zsh"
    };
    let shell = if cfg!(windows) {
        SessionShell::Cmd
    } else {
        SessionShell::Posix
    };
    let origin = |profile: &str| LaunchOrigin {
        id: "l".into(),
        parent: "parent".into(),
        parent_agent: None,
        parent_program: None,
        profile: profile.into(),
        model: None,
        effort: None,
        prompt_bytes: None,
        launched_ms: 1,
    };
    assert_eq!(language(program, None), shell);
    assert_eq!(language(program, Some(&origin("shell"))), shell);
    for agent in ["claude", "codex", "agy"] {
        assert_eq!(language(program, Some(&origin(agent))), SessionShell::Agent);
    }
}
