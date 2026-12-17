//! portable-pty starts each terminal shell as a session leader. Claude Code
//! starts another session for each hook and tool shell. The parent of that
//! leader is Claude Code, which still belongs to the terminal's session.
//! A shared Codex server can belong to a different terminal.
use super::Agent;

pub(super) fn terminal_processes(agent: Agent) -> Vec<u32> {
    // SAFETY: getsid(0) reads the current process's session ID.
    let leader = unsafe { libc::getsid(0) };
    if leader <= 0 {
        return Vec::new();
    }
    let mut ids = vec![leader as u32];
    if agent == Agent::Claude
        && let Some(pid) = parent(leader)
        && pid > 1
    {
        // SAFETY: getsid reads the session ID of the supplied process.
        let outer = unsafe { libc::getsid(pid) };
        // The leader can lose its parent while we look up the session.
        if outer > 0 && outer != leader && parent(leader) == Some(pid) {
            ids.push(outer as u32);
        }
    }
    ids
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
