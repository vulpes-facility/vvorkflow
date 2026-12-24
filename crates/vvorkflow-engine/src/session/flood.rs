//! A temporary measure of the output of a session, for the flood experiment:
//! the bytes that the reader reads, parses and stores, the bytes that the
//! clients take, and the processor time of the reader thread against the
//! other threads of the engine. At the end of the reader, one line goes to
//! the file in `VVORKFLOW_FLOOD_STATS`, if it is set.

use std::io::Write;
use std::time::{Duration, Instant};

use super::Delivery;

/// The counts that the lock of the state keeps.
#[derive(Default)]
pub(super) struct Counts {
    parsed: u64,
    parse: Duration,
    stored: u64,
    dropped: u64,
    behind: u64,
    takes: u64,
    taken: u64,
    screens: u64,
    screen_bytes: u64,
    take_wait: Duration,
    take_held: Duration,
}

impl Counts {
    pub(super) fn parse(&mut self, bytes: usize, time: Duration) {
        self.parsed += bytes as u64;
        self.parse += time;
    }

    pub(super) fn store(&mut self, bytes: usize) {
        self.stored += bytes as u64;
    }

    pub(super) fn fall_behind(&mut self, dropped: usize) {
        self.dropped += dropped as u64;
        self.behind += 1;
    }

    pub(super) fn take(&mut self, wait: Duration, held: Duration, out: &[Delivery]) {
        self.takes += 1;
        self.take_wait += wait;
        self.take_held += held;
        for delivery in out {
            match delivery {
                Delivery::Output { bytes, .. } => self.taken += bytes.len() as u64,
                Delivery::Screen { bytes, .. } => {
                    self.screens += 1;
                    self.screen_bytes += bytes.len() as u64;
                }
                _ => {}
            }
        }
    }
}

/// The counts of the reader thread.
pub(super) struct Reader {
    started: Instant,
    thread_cpu: Duration,
    process_cpu: Duration,
    threads: Vec<(u64, String, Duration)>,
    tid: u64,
    reads: u64,
    bytes: u64,
    /// Reads of at most 64 B, 512 B, 4 KiB, 16 KiB, less than 64 KiB, and of
    /// 64 KiB.
    sizes: [u64; 6],
    largest: usize,
    sample: String,
    last: Instant,
    read_wait: Duration,
    output: Duration,
    pub(super) lock_wait: Duration,
    pub(super) held: Duration,
}

impl Reader {
    pub(super) fn start() -> Reader {
        let now = Instant::now();
        Reader {
            started: now,
            thread_cpu: cpu::thread(),
            process_cpu: cpu::process(),
            threads: cpu::threads(),
            tid: cpu::tid(),
            reads: 0,
            bytes: 0,
            sizes: [0; 6],
            largest: 0,
            sample: String::new(),
            last: now,
            read_wait: Duration::ZERO,
            output: Duration::ZERO,
            lock_wait: Duration::ZERO,
            held: Duration::ZERO,
        }
    }

    /// Notes one read, before its output.
    pub(super) fn read(&mut self, bytes: &[u8]) -> Instant {
        let now = Instant::now();
        self.read_wait += now - self.last;
        self.reads += 1;
        self.bytes += bytes.len() as u64;
        let size = bytes.len();
        let bucket = match size {
            0..=64 => 0,
            65..=512 => 1,
            513..=4096 => 2,
            4097..=16384 => 3,
            65536.. => 5,
            _ => 4,
        };
        self.sizes[bucket] += 1;
        self.largest = self.largest.max(size);
        // A read from the middle of a flood shows what the terminal writes.
        if self.reads == 200 {
            let end = size.min(240);
            self.sample = format!("{:?}", String::from_utf8_lossy(&bytes[..end]));
        }
        now
    }

    /// Notes the end of the output of one read.
    pub(super) fn done(&mut self, started: Instant) {
        self.last = Instant::now();
        self.output += self.last - started;
    }

    /// Writes the line of the session, when the experiment asks for it.
    pub(super) fn report(self, id: &str, columns: u16, rows: u16, counts: &Counts) {
        let Some(path) = std::env::var_os("VVORKFLOW_FLOOD_STATS") else {
            return;
        };
        let thread_cpu = cpu::thread().saturating_sub(self.thread_cpu);
        let process_cpu = cpu::process().saturating_sub(self.process_cpu);
        let mut deltas: Vec<(u64, String, Duration)> = cpu::threads()
            .into_iter()
            .map(|(tid, name, time)| {
                let before = self
                    .threads
                    .iter()
                    .find(|(old, ..)| *old == tid)
                    .map_or(Duration::ZERO, |(.., time)| *time);
                (tid, name, time.saturating_sub(before))
            })
            .filter(|(.., time)| !time.is_zero())
            .collect();
        deltas.sort_by_key(|delta| std::cmp::Reverse(delta.2));
        let threads: Vec<String> = deltas
            .iter()
            .take(8)
            .map(|(tid, name, time)| {
                let mark = if *tid == self.tid { "*reader" } else { "" };
                format!("{tid}{mark} {name} {}", time.as_millis())
            })
            .collect();
        let ms = |time: Duration| time.as_millis();
        let line = format!(
            "flood-stats session={id} size={columns}x{rows} wall_ms={} reads={} read_bytes={} \
             sizes={:?} largest={} read_wait_ms={} output_ms={} lock_wait_ms={} held_ms={} \
             parse_ms={} parsed={} stored={} dropped={} behind={} takes={} taken={} \
             screens={} screen_bytes={} take_wait_ms={} take_held_ms={} reader_cpu_ms={} \
             process_cpu_ms={} threads=[{}] sample={}\n",
            ms(self.started.elapsed()),
            self.reads,
            self.bytes,
            self.sizes,
            self.largest,
            ms(self.read_wait),
            ms(self.output),
            ms(self.lock_wait),
            ms(self.held),
            ms(counts.parse),
            counts.parsed,
            counts.stored,
            counts.dropped,
            counts.behind,
            counts.takes,
            counts.taken,
            counts.screens,
            counts.screen_bytes,
            ms(counts.take_wait),
            ms(counts.take_held),
            ms(thread_cpu),
            ms(process_cpu),
            threads.join("; "),
            self.sample,
        );
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
        {
            let _ = file.write_all(line.as_bytes());
        }
    }
}

#[cfg(unix)]
mod cpu {
    use std::time::Duration;

    fn clock(id: libc::clockid_t) -> Duration {
        let mut time = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        // SAFETY: `time` is a valid timespec for the call to write.
        unsafe { libc::clock_gettime(id, &mut time) };
        Duration::new(time.tv_sec as u64, time.tv_nsec as u32)
    }

    pub(super) fn thread() -> Duration {
        clock(libc::CLOCK_THREAD_CPUTIME_ID)
    }

    pub(super) fn process() -> Duration {
        clock(libc::CLOCK_PROCESS_CPUTIME_ID)
    }

    #[cfg(target_os = "linux")]
    pub(super) fn tid() -> u64 {
        // SAFETY: gettid has no arguments and cannot fail.
        unsafe { libc::syscall(libc::SYS_gettid) as u64 }
    }

    #[cfg(not(target_os = "linux"))]
    pub(super) fn tid() -> u64 {
        0
    }

    /// Each thread of the process, with its name and processor time, from
    /// `/proc` in ticks of 10 ms.
    #[cfg(target_os = "linux")]
    pub(super) fn threads() -> Vec<(u64, String, Duration)> {
        let Ok(tasks) = std::fs::read_dir("/proc/self/task") else {
            return Vec::new();
        };
        tasks
            .flatten()
            .filter_map(|task| {
                let tid: u64 = task.file_name().to_str()?.parse().ok()?;
                let stat = std::fs::read_to_string(task.path().join("stat")).ok()?;
                let name = stat[stat.find('(')? + 1..stat.rfind(')')?].replace(' ', "_");
                let fields: Vec<&str> = stat[stat.rfind(')')? + 2..].split(' ').collect();
                let ticks: u64 =
                    fields.get(11)?.parse::<u64>().ok()? + fields.get(12)?.parse::<u64>().ok()?;
                Some((tid, name, Duration::from_millis(ticks * 10)))
            })
            .collect()
    }

    #[cfg(not(target_os = "linux"))]
    pub(super) fn threads() -> Vec<(u64, String, Duration)> {
        Vec::new()
    }
}

#[cfg(windows)]
mod cpu {
    use std::time::Duration;

    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, LocalFree};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, GetCurrentThread, GetCurrentThreadId,
        GetProcessTimes, GetThreadDescription, GetThreadTimes, OpenThread,
        THREAD_QUERY_LIMITED_INFORMATION,
    };

    const ZERO: FILETIME = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };

    fn ticks(time: FILETIME) -> u64 {
        (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
    }

    /// Kernel and user time, in units of 100 ns.
    fn sum(kernel: FILETIME, user: FILETIME) -> Duration {
        Duration::from_nanos((ticks(kernel) + ticks(user)) * 100)
    }

    fn of_thread(handle: windows_sys::Win32::Foundation::HANDLE) -> Duration {
        let (mut created, mut exited, mut kernel, mut user) = (ZERO, ZERO, ZERO, ZERO);
        // SAFETY: the handle is valid and each pointer is a valid FILETIME.
        if unsafe { GetThreadTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) } == 0
        {
            return Duration::ZERO;
        }
        sum(kernel, user)
    }

    pub(super) fn thread() -> Duration {
        // SAFETY: the pseudo handle of the current thread is always valid.
        of_thread(unsafe { GetCurrentThread() })
    }

    pub(super) fn process() -> Duration {
        let (mut created, mut exited, mut kernel, mut user) = (ZERO, ZERO, ZERO, ZERO);
        // SAFETY: the pseudo handle is valid and each pointer is a valid FILETIME.
        if unsafe {
            GetProcessTimes(
                GetCurrentProcess(),
                &mut created,
                &mut exited,
                &mut kernel,
                &mut user,
            )
        } == 0
        {
            return Duration::ZERO;
        }
        sum(kernel, user)
    }

    pub(super) fn tid() -> u64 {
        // SAFETY: no arguments.
        u64::from(unsafe { GetCurrentThreadId() })
    }

    /// Each thread of the process, with its description and processor time.
    pub(super) fn threads() -> Vec<(u64, String, Duration)> {
        let mut out = Vec::new();
        // SAFETY: the snapshot handle is checked and closed; each entry has
        // its size set before the first call.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
            if snapshot.is_null() || snapshot as isize == -1 {
                return out;
            }
            let process = GetCurrentProcessId();
            let mut entry: THREADENTRY32 = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
            let mut more = Thread32First(snapshot, &mut entry) != 0;
            while more {
                if entry.th32OwnerProcessID == process {
                    let handle =
                        OpenThread(THREAD_QUERY_LIMITED_INFORMATION, 0, entry.th32ThreadID);
                    if !handle.is_null() {
                        let mut name = String::new();
                        let mut text: *mut u16 = std::ptr::null_mut();
                        if GetThreadDescription(handle, &mut text) >= 0 && !text.is_null() {
                            let mut length = 0;
                            while *text.add(length) != 0 {
                                length += 1;
                            }
                            name =
                                String::from_utf16_lossy(std::slice::from_raw_parts(text, length))
                                    .replace(' ', "_");
                            LocalFree(text.cast());
                        }
                        out.push((u64::from(entry.th32ThreadID), name, of_thread(handle)));
                        CloseHandle(handle);
                    }
                }
                more = Thread32Next(snapshot, &mut entry) != 0;
            }
            CloseHandle(snapshot);
        }
        out
    }
}
