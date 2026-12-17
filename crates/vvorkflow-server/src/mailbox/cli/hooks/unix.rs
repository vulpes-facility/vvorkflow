//! portable-pty starts each terminal shell as a session leader. Claude Code
//! starts another session for each hook and tool shell. The parent of that
//! leader is Claude Code, which still belongs to the terminal's session.
//! A shared Codex server can belong to a different terminal.
use super::Agent;

pub(super) fn terminal_processes(agent: Agent) -> Vec<u32> {
    let Some(leader) = session(0) else {
        return Vec::new();
    };
    let mut ids = vec![leader as u32];
    if agent == Agent::Claude
        && let Some(outer) = outer_session(leader, parent, session)
    {
        ids.push(outer);
    }
    ids
}

/// The session of the parent of `leader`, if it differs from `leader`.
/// Return nothing for the init process or an unreadable parent. The leader
/// can lose its parent while this reads the session: then the ID can name
/// an unrelated process.
fn outer_session(
    leader: i32,
    parent: impl Fn(i32) -> Option<i32>,
    session: impl Fn(i32) -> Option<i32>,
) -> Option<u32> {
    let pid = parent(leader).filter(|&pid| pid > 1)?;
    let outer = session(pid).filter(|&outer| outer != leader)?;
    (parent(leader) == Some(pid)).then_some(outer as u32)
}

/// The session of a process, or of this process for 0.
fn session(pid: i32) -> Option<i32> {
    // SAFETY: getsid reads the session ID of the supplied process.
    let id = unsafe { libc::getsid(pid) };
    (id > 0).then_some(id)
}

#[cfg(target_os = "linux")]
fn parent(pid: i32) -> Option<i32> {
    let stat = std::fs::read(format!("/proc/{pid}/stat")).ok()?;
    // The command can contain spaces, closing parentheses and non-UTF-8 bytes.
    let end = stat.iter().rposition(|&byte| byte == b')')?;
    let fields = std::str::from_utf8(&stat[end + 1..]).ok()?;
    fields.split_ascii_whitespace().nth(1)?.parse().ok()
}

#[cfg(target_os = "macos")]
fn parent(pid: i32) -> Option<i32> {
    use std::mem::MaybeUninit;
    let mut info = MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = size_of::<libc::proc_bsdinfo>() as i32;
    // SAFETY: the buffer is writable and has the size required by PROC_PIDTBSDINFO.
    let read = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if read != size {
        return None;
    }
    // SAFETY: proc_pidinfo filled the complete structure.
    i32::try_from(unsafe { info.assume_init() }.pbi_ppid).ok()
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn parent(_: i32) -> Option<i32> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    // hook (100), a session leader <- claude (50) in the session of the
    // terminal shell (10)
    fn sessions(pid: i32) -> Option<i32> {
        match pid {
            50 => Some(10),
            100 => Some(100),
            _ => None,
        }
    }

    #[test]
    fn reports_the_session_of_the_parent_of_the_leader() {
        let parent = |pid| (pid == 100).then_some(50);
        assert_eq!(outer_session(100, parent, sessions), Some(10));
    }

    #[test]
    fn ignores_init_an_unreadable_parent_and_the_same_session() {
        assert_eq!(outer_session(100, |_| Some(1), sessions), None);
        assert_eq!(outer_session(100, |_| None, sessions), None);
        assert_eq!(outer_session(100, |_| Some(60), sessions), None);
        assert_eq!(outer_session(50, |_| Some(100), |_| Some(50)), None);
    }

    #[test]
    fn ignores_a_parent_that_exits_during_the_read() {
        // The second read finds the leader under a reaper.
        let reads = Cell::new(0);
        let parent = |_| {
            reads.set(reads.get() + 1);
            Some(if reads.get() == 1 { 50 } else { 1 })
        };
        assert_eq!(outer_session(100, parent, sessions), None);
    }

    #[test]
    fn reads_the_session_and_the_parent_of_this_process() {
        assert!(session(0).is_some());
        // SAFETY: getppid has no preconditions.
        let up = unsafe { libc::getppid() };
        assert_eq!(parent(std::process::id() as i32), Some(up));
    }
}
