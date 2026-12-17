//! Antigravity has a SessionStart hook but no SessionEnd event. Its hook
//! passes the PID of the harness from the shell that runs SessionStart.
#[cfg(target_os = "linux")]
fn register(pid: i32) -> std::io::Result<std::os::fd::OwnedFd> {
    use std::os::fd::FromRawFd;
    // SAFETY: pidfd_open receives a PID and zero flags, never a pointer.
    let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, pid, 0) } as i32;
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: the successful syscall returned a new owned descriptor.
    Ok(unsafe { std::os::fd::OwnedFd::from_raw_fd(fd) })
}

#[cfg(target_os = "macos")]
fn register(pid: i32) -> std::io::Result<std::os::fd::OwnedFd> {
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    // SAFETY: kqueue takes no arguments and returns a new descriptor.
    let fd = unsafe { libc::kqueue() };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: fd is valid and has no other owner.
    let queue = unsafe { OwnedFd::from_raw_fd(fd) };
    let event = libc::kevent {
        ident: pid as usize,
        filter: libc::EVFILT_PROC,
        flags: libc::EV_ADD | libc::EV_ONESHOT,
        fflags: libc::NOTE_EXIT,
        data: 0,
        udata: std::ptr::null_mut(),
    };
    // SAFETY: one input event is live during registration, no output requested.
    if unsafe {
        libc::kevent(
            queue.as_raw_fd(),
            &event,
            1,
            std::ptr::null_mut(),
            0,
            std::ptr::null(),
        )
    } < 0
    {
        return Err(std::io::Error::last_os_error());
    }
    Ok(queue)
}

// This thread belongs only to the standalone owner process. If the socket
// closes first, exiting that process releases the descriptor and the wait.
pub(super) fn exit(pid: i32) -> std::io::Result<tokio::sync::oneshot::Receiver<()>> {
    use std::os::fd::AsRawFd;
    let fd = register(pid)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::Builder::new().spawn(move || {
        loop {
            #[cfg(target_os = "macos")]
            // SAFETY: fd is a live queue and one event slot is writable.
            let ready = unsafe {
                libc::kevent(
                    fd.as_raw_fd(),
                    std::ptr::null(),
                    0,
                    std::mem::MaybeUninit::uninit().as_mut_ptr(),
                    1,
                    std::ptr::null(),
                )
            };
            #[cfg(target_os = "linux")]
            // SAFETY: one poll descriptor refers to our live pidfd.
            let ready = unsafe {
                libc::poll(
                    &mut libc::pollfd {
                        fd: fd.as_raw_fd(),
                        events: libc::POLLIN,
                        revents: 0,
                    },
                    1,
                    -1,
                )
            };
            if ready >= 0
                || std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted
            {
                break;
            }
        }
        let _ = tx.send(());
    })?;
    Ok(rx)
}
