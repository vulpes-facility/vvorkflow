//! The job object of a terminal session on Windows. The console host of a
//! pseudo console and the shell of the session are in a job that ends them
//! when it closes: when the session is gone, and when the process of the
//! engine ends in any way, also with no clean shutdown, as a failed test or
//! a crash ends it. A console host normally ends when its pseudo console
//! closes or when the process that made it ends, but one that another
//! program holds, or that hangs, would stay with its shell
//! (`docs/architecture/terminals.md`, "Attach, output, and input").
//!
//! The job lets the children of the shell leave it (silent breakaway), so
//! that a program that the user starts from the terminal, such as an editor
//! window, stays as it does after the close of a terminal of the system.

use std::collections::BTreeSet;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::{Arc, Mutex};

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
};

/// The opens of the pseudo consoles of this process, one at a time, so that
/// the console host that an open adds is the one of that open.
static OPENS: Mutex<()> = Mutex::new(());

/// A job that ends its processes when its last clone is gone.
#[derive(Clone)]
pub(super) struct ConsoleJob(Arc<OwnedHandle>);

impl ConsoleJob {
    /// Opens a pseudo console with `open`, and puts the console host that
    /// the open adds in a new job; none when the system gives no job.
    pub(super) fn open<T>(open: impl FnOnce() -> T) -> (T, Option<ConsoleJob>) {
        let _turn = OPENS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let before = console_hosts();
        let opened = open();
        let job = ConsoleJob::new();
        if let Some(job) = &job {
            for host in console_hosts().difference(&before) {
                job.add(*host);
            }
        }
        (opened, job)
    }

    fn new() -> Option<ConsoleJob> {
        // SAFETY: a job with no name and no security attributes, whose
        // handle the job owns from here on.
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return None;
        }
        // SAFETY: the handle is a new job handle that nothing else owns.
        let job = ConsoleJob(Arc::new(unsafe { OwnedHandle::from_raw_handle(handle) }));
        // SAFETY: the information is zeroed, then given its flags, and has
        // the size that the call is told.
        let set = unsafe {
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
            SetInformationJobObject(
                job.handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        (set != 0).then_some(job)
    }

    fn handle(&self) -> HANDLE {
        self.0.as_raw_handle()
    }

    /// Ends each process of the job now.
    pub(super) fn end(&self) {
        // SAFETY: the handle is the job handle that this value owns.
        unsafe { TerminateJobObject(self.handle(), 1) };
    }

    /// Puts the process `id` in the job. A process that ended already, or
    /// that the engine cannot open, stays out.
    pub(super) fn add(&self, id: u32) {
        // SAFETY: the process handle is checked, used once, and closed.
        unsafe {
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, id);
            if process.is_null() {
                return;
            }
            AssignProcessToJobObject(self.handle(), process);
            CloseHandle(process);
        }
    }
}

/// The console hosts that this process started: the processes of
/// `OpenConsole.exe`, which the app ships, or of the `conhost.exe` of the
/// system, whose parent is this process.
fn console_hosts() -> BTreeSet<u32> {
    let mut hosts = BTreeSet::new();
    // SAFETY: the snapshot is checked and closed here, and the entry has its
    // size set, as the API requires.
    unsafe {
        let own = GetCurrentProcessId();
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return hosts;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        while more {
            if entry.th32ParentProcessID == own {
                let end = entry
                    .szExeFile
                    .iter()
                    .position(|&unit| unit == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
                if name.eq_ignore_ascii_case("OpenConsole.exe")
                    || name.eq_ignore_ascii_case("conhost.exe")
                {
                    hosts.insert(entry.th32ProcessID);
                }
            }
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
    hosts
}
