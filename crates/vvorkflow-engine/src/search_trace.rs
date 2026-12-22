//! Test-only times of the parts of a search for the performance baseline.
//! With `VVORKFLOW_SEARCH_TRACE` naming a file, each search that is not
//! stopped appends one line to it: the count of the listed and of the read files, the readers, and the
//! time of each part in milliseconds, each with a name that ends in `_ms`. The line has no path and no text.
//! Without the variable, a search takes no time and writes nothing.
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The variable that names the file of the trace.
pub const VARIABLE: &str = "VVORKFLOW_SEARCH_TRACE";

static TRACE: OnceLock<Option<Mutex<File>>> = OnceLock::new();

fn trace() -> Option<&'static Mutex<File>> {
    TRACE
        .get_or_init(|| {
            let path = std::env::var_os(VARIABLE)?;
            let file = OpenOptions::new().create(true).append(true).open(path);
            file.ok().map(Mutex::new)
        })
        .as_ref()
}

/// A part of a search.
#[derive(Clone, Copy)]
pub(crate) enum Part {
    /// The list of the files, before the first read.
    List,
    /// The open of a file through the handle of the root, with its checks
    /// for git data.
    Open,
    /// The read of a file and the check of its text.
    Read,
    /// The matcher on the text of a file.
    Match,
}

const PARTS: usize = 4;

/// The times of the parts of one search, summed over its threads, and its
/// counts. A part of the readers takes the time of each reader, so it can be
/// longer than the search.
pub(crate) struct SearchTimes {
    on: bool,
    nanos: [AtomicU64; PARTS],
    listed: AtomicU64,
    read: AtomicU64,
}

impl SearchTimes {
    pub(crate) fn new() -> SearchTimes {
        SearchTimes::with(trace().is_some())
    }

    fn with(on: bool) -> SearchTimes {
        SearchTimes {
            on,
            nanos: Default::default(),
            listed: AtomicU64::new(0),
            read: AtomicU64::new(0),
        }
    }

    /// Runs `work` and adds its time to `part`, when the trace is on.
    pub(crate) fn time<T>(&self, part: Part, work: impl FnOnce() -> T) -> T {
        if !self.on {
            return work();
        }
        let start = Instant::now();
        let value = work();
        let spent = u64::try_from(start.elapsed().as_nanos()).unwrap_or(u64::MAX);
        self.nanos[part as usize].fetch_add(spent, Ordering::Relaxed);
        value
    }

    /// Counts a listed file, and a file that the search read.
    pub(crate) fn count(&self, read: bool) {
        if self.on {
            self.listed.fetch_add(1, Ordering::Relaxed);
            if read {
                self.read.fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    /// The line of the trace of a search of `total` on `readers` threads.
    fn line(&self, readers: usize, total: Duration) -> String {
        let ms = |part: Part| self.nanos[part as usize].load(Ordering::Relaxed) as f64 / 1e6;
        format!(
            "search files={} read={} readers={readers} list_ms={:.1} open_ms={:.1} read_ms={:.1} match_ms={:.1} total_ms={:.1}",
            self.listed.load(Ordering::Relaxed),
            self.read.load(Ordering::Relaxed),
            ms(Part::List),
            ms(Part::Open),
            ms(Part::Read),
            ms(Part::Match),
            total.as_secs_f64() * 1000.0,
        )
    }

    /// The line of the trace of a search, when the trace is on and the
    /// search was not stopped: a stopped search, as at each new key of a
    /// query, gives no time of a whole search.
    fn entry(&self, readers: usize, total: Duration, stopped: bool) -> Option<String> {
        (self.on && !stopped).then(|| self.line(readers, total))
    }

    /// Writes the line of the search, by [`SearchTimes::entry`].
    pub(crate) fn finish(&self, readers: usize, total: Duration, stopped: bool) {
        if let Some(line) = self.entry(readers, total, stopped)
            && let Some(Ok(mut file)) = trace().map(Mutex::lock)
        {
            let _ = writeln!(file, "{line}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_trace_sums_the_time_of_each_part_and_counts_the_files() {
        let times = SearchTimes::with(true);
        assert_eq!(times.time(Part::Open, || 7), 7);
        times.time(Part::Read, || std::thread::sleep(Duration::from_millis(5)));
        times.count(true);
        times.count(false);
        let line = times.line(2, Duration::from_millis(12));
        assert!(
            line.starts_with("search files=2 read=1 readers=2 list_ms=0.0 open_ms="),
            "{line}"
        );
        assert!(line.ends_with(" total_ms=12.0"), "{line}");
        let read: f64 = line
            .split(' ')
            .find_map(|field| field.strip_prefix("read_ms="))
            .unwrap()
            .parse()
            .unwrap();
        assert!(read >= 5.0, "{line}");
    }

    #[test]
    fn a_stopped_search_writes_no_line() {
        let times = SearchTimes::with(true);
        times.count(true);
        assert!(times.entry(1, Duration::from_millis(3), false).is_some());
        assert_eq!(times.entry(1, Duration::from_millis(3), true), None);
        assert_eq!(
            SearchTimes::with(false).entry(1, Duration::ZERO, false),
            None
        );
    }

    #[test]
    fn a_search_with_no_trace_counts_nothing() {
        let times = SearchTimes::with(false);
        times.time(Part::Open, || std::thread::sleep(Duration::from_millis(2)));
        times.count(true);
        assert!(
            times
                .line(1, Duration::ZERO)
                .starts_with("search files=0 read=0")
        );
        assert!(times.line(1, Duration::ZERO).contains(" open_ms=0.0 "));
    }
}
