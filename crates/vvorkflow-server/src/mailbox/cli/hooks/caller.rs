//! Claude Code on Windows starts each hook and tool shell in a new hidden
//! console, so the console processes never include the terminal shell.
//! For a Claude Code run, also report the process that started that console
//! and its parent. Each Claude Code conversation is its own process, started
//! by the shell of its terminal. A shared Codex daemon can be the child of
//! another terminal's shell, so other harnesses use the console only.
use super::Agent;
use std::collections::HashMap;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

/// The most parents to follow, including the processes of the own console.
const LIMIT: usize = 64;

#[derive(Clone, Copy)]
struct Process {
    parent: u32,
    /// The creation time as a FILETIME value. None if the process is unreadable.
    created: Option<u64>,
}

pub(super) fn terminal_processes(agent: Agent) -> Vec<u32> {
    let mut ids = console_processes();
    if agent != Agent::Claude || ids.is_empty() {
        return ids;
    }
    let parents = parents();
    let lookup = |id| {
        parents.get(&id).map(|&parent| Process {
            parent,
            created: created(id),
        })
    };
    for id in harness(std::process::id(), &ids, lookup) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

fn console_processes() -> Vec<u32> {
    use windows_sys::Win32::System::Console::GetConsoleProcessList;
    let mut ids = vec![0; 32];
    loop {
        // SAFETY: the buffer holds exactly the supplied number of process IDs.
        let count = unsafe { GetConsoleProcessList(ids.as_mut_ptr(), ids.len() as u32) } as usize;
        if count <= ids.len() {
            ids.truncate(count);
            return ids;
        }
        if count > 1024 {
            return vec![];
        }
        ids.resize(count, 0);
    }
}

/// Follow the parents of `own` through its console to the first process
/// outside it, which started the hook, and return that process and its parent.
/// Stop at an exited or unreadable parent, or at a parent that started after
/// its child: that parent can be an unrelated process with a reused ID.
/// Without the console processes, return nothing.
fn harness(own: u32, console: &[u32], lookup: impl Fn(u32) -> Option<Process>) -> Vec<u32> {
    let mut found = Vec::new();
    if console.is_empty() {
        return found;
    }
    let Some(mut child) = lookup(own) else {
        return found;
    };
    for _ in 0..LIMIT {
        let id = child.parent;
        let Some(parent) = lookup(id) else {
            break;
        };
        match (parent.created, child.created) {
            (Some(born), Some(after)) if born <= after => {}
            _ => break,
        }
        if !found.is_empty() || !console.contains(&id) {
            found.push(id);
            if found.len() == 2 {
                break;
            }
        }
        child = parent;
    }
    found
}

/// The parent of each live process, from one snapshot.
fn parents() -> HashMap<u32, u32> {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    let mut parents = HashMap::new();
    // SAFETY: the call takes no pointers and returns a new handle or an error.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return parents;
    }
    // SAFETY: the valid snapshot handle has no other owner.
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: the entry is writable and its size field is set.
    let mut next = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) } != 0;
    while next {
        parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
        // SAFETY: as above, with the same snapshot and entry.
        next = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) } != 0;
    }
    parents
}

fn created(id: u32) -> Option<u64> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    // SAFETY: the call takes no pointers and returns a new handle or null.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id) };
    if handle.is_null() {
        return None;
    }
    // SAFETY: the valid process handle has no other owner.
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
    // SAFETY: the handle is valid and the four output values are writable.
    let read = unsafe {
        GetProcessTimes(
            handle.as_raw_handle(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
    } != 0;
    read.then(|| u64::from(created.dwHighDateTime) << 32 | u64::from(created.dwLowDateTime))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table(rows: &[(u32, u32, Option<u64>)]) -> impl Fn(u32) -> Option<Process> {
        let rows: HashMap<_, _> = rows
            .iter()
            .map(|&(id, parent, created)| (id, Process { parent, created }))
            .collect();
        move |id| rows.get(&id).copied()
    }

    // hook (10) <- bash (11) in a hidden console <- claude (20) <- shell (30)
    // <- engine (40) <- app (50)
    fn claude() -> Vec<(u32, u32, Option<u64>)> {
        vec![
            (10, 11, Some(9)),
            (11, 20, Some(8)),
            (20, 30, Some(5)),
            (30, 40, Some(3)),
            (40, 50, Some(2)),
            (50, 1, Some(1)),
        ]
    }

    #[test]
    fn reports_the_harness_outside_the_console_and_its_parent() {
        assert_eq!(harness(10, &[10, 11], table(&claude())), [20, 30]);
        // A process that has no console reports nothing.
        assert_eq!(harness(10, &[], table(&claude())), Vec::<u32>::new());
    }

    #[test]
    fn allows_a_parent_from_the_same_clock_tick() {
        let mut rows = claude();
        rows[2].2 = Some(8);
        assert_eq!(harness(10, &[10, 11], table(&rows)), [20, 30]);
    }

    #[test]
    fn stops_at_a_reused_exited_or_unreadable_parent() {
        // The shell's ID now names a process that started after claude.
        let mut reused = claude();
        reused[3].2 = Some(6);
        assert_eq!(harness(10, &[10, 11], table(&reused)), [20]);
        // The harness exited, so its ID is not in the snapshot.
        let mut exited = claude();
        exited.remove(2);
        assert_eq!(harness(10, &[10, 11], table(&exited)), Vec::<u32>::new());
        // Access to the harness is denied.
        let mut denied = claude();
        denied[2].2 = None;
        assert_eq!(harness(10, &[10, 11], table(&denied)), Vec::<u32>::new());
    }

    #[test]
    fn stays_inside_a_console_with_a_parent_loop() {
        let rows = [(10, 11, Some(1)), (11, 10, Some(1))];
        assert_eq!(harness(10, &[10, 11], table(&rows)), Vec::<u32>::new());
    }
}
