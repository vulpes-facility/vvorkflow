//! The scrollback that the sessions of one engine share.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};

use super::{State, Turns};
use crate::terminal::Usage;
use vvorkflow_protocol::locks;

const LIMIT: usize = 256 * 1024 * 1024;
const FLOOR: usize = 1024 * 1024;
const RELEASE_THRESHOLD: usize = 8 * 1024 * 1024;

#[derive(Default)]
pub(super) struct Budget {
    entries: Mutex<Vec<Entry>>,
    active: AtomicUsize,
    large: AtomicBool,
}

struct Entry {
    state: Weak<Turns<State>>,
    usage: Usage,
}

pub(super) struct Lease(Arc<Budget>);

impl Budget {
    pub(super) fn lease(self: &Arc<Self>) -> Lease {
        self.active.fetch_add(1, Ordering::Relaxed);
        Lease(Arc::clone(self))
    }
}

impl Lease {
    /// Call after releasing the state lock, once per PTY read or settings
    /// change. No operation holds two terminal locks at the same time.
    pub(super) fn update(&self, changed: &Arc<Turns<State>>) {
        self.balance(changed, LIMIT, FLOOR);
    }

    pub(super) fn balance(&self, changed: &Arc<Turns<State>>, limit: usize, floor: usize) {
        let mut entries = locks::lock(&self.0.entries);
        entries.retain(|e| e.state.strong_count() != 0);
        let usage = changed.lock().terminal.history();
        if let Some(e) = entries
            .iter_mut()
            .find(|e| e.state.as_ptr() == Arc::as_ptr(changed))
        {
            e.usage = usage;
        } else {
            entries.push(Entry {
                state: Arc::downgrade(changed),
                usage,
            });
        }
        let mut total: usize = entries.iter().map(|e| e.usage.bytes).sum();
        if total >= RELEASE_THRESHOLD {
            self.0.large.store(true, Ordering::Relaxed);
        }
        while total > limit {
            let eligible = entries.iter().enumerate().filter(|(_, e)| {
                e.usage.lines > 0 && e.usage.bytes.saturating_sub(e.usage.first_bytes) >= floor
            });
            let Some((index, entry)) = eligible.clone().min_by_key(|(_, e)| e.usage.oldest) else {
                break;
            };
            let until = eligible
                .filter(|(i, _)| *i != index)
                .map(|(_, e)| e.usage.oldest)
                .min()
                .unwrap_or(u64::MAX);
            total -= entry.usage.bytes;
            if let Some(state) = entry.state.upgrade() {
                let usage =
                    state
                        .lock()
                        .terminal
                        .trim_history(limit.saturating_sub(total), floor, until);
                total += usage.bytes;
                entries[index].usage = usage;
            } else {
                entries.swap_remove(index);
            }
        }
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        if self.0.active.fetch_sub(1, Ordering::AcqRel) == 1
            && self.0.large.swap(false, Ordering::AcqRel)
        {
            release_pages();
        }
    }
}

fn release_pages() {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::{
            Memory::{GetProcessHeap, HeapOptimizeResources, HeapSetInformation},
            SystemServices::{
                HEAP_OPTIMIZE_RESOURCES_CURRENT_VERSION, HEAP_OPTIMIZE_RESOURCES_INFORMATION,
            },
        };
        let info = HEAP_OPTIMIZE_RESOURCES_INFORMATION {
            Version: HEAP_OPTIMIZE_RESOURCES_CURRENT_VERSION,
            Flags: 0,
        };
        // SAFETY: the process owns its default heap. The versioned options
        // live for the call, which may decommit unused heap pages.
        unsafe {
            HeapSetInformation(
                GetProcessHeap(),
                HeapOptimizeResources,
                std::ptr::from_ref(&info).cast(),
                size_of_val(&info),
            );
        }
    }
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: glibc trims free pages in its arenas. No caller pointers.
    unsafe {
        libc::malloc_trim(0);
    }
    #[cfg(target_os = "macos")]
    // SAFETY: a null zone and zero goal request all available free pages.
    unsafe {
        unsafe extern "C" {
            fn malloc_zone_pressure_relief(zone: *mut libc::c_void, goal: usize) -> usize;
        }
        malloc_zone_pressure_relief(std::ptr::null_mut(), 0);
    }
}
