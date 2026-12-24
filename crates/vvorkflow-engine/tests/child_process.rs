//! Exercise the macOS spawn policy in its own process. The temporarily
//! inheritable sockets must not reach a child of an unrelated test.
#![cfg(target_os = "macos")]

use rustix::io::{FdFlags, fcntl_setfd};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::Stdio;
use std::time::Duration;
use vvorkflow_engine::process;

#[test]
fn a_running_child_keeps_its_streams_but_neither_socket() {
    let mut sidecar = process::helper("/bin/cat");
    process::detach(&mut sidecar);
    for mut command in [
        sidecar,
        process::helper("/bin/cat"),
        process::in_terminal("/bin/cat"),
        process::visible("/bin/cat"),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut peer = TcpStream::connect(server.local_addr().unwrap()).unwrap();
        let (accepted, _) = server.accept().unwrap();

        // Model the interval between socket/accept and the parent's fcntl.
        // Set up the sockets after constructing the command.
        fcntl_setfd(&listener, FdFlags::empty()).unwrap();
        fcntl_setfd(&accepted, FdFlags::empty()).unwrap();
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        drop(listener);
        drop(accepted);

        // Exec closes the marked descriptors one at a time from the highest,
        // so spawn returns when the pipe of the standard library closes, a
        // moment before the child closes the lower sockets. An echo comes
        // from cat itself, after exec. A socket that the child still holds
        // then is a leak.
        child.stdin.as_mut().unwrap().write_all(b"ready").unwrap();
        let mut echo = [0; 5];
        child
            .stdout
            .as_mut()
            .unwrap()
            .read_exact(&mut echo)
            .unwrap();
        assert_eq!(&echo, b"ready");
        let _new_owner = TcpListener::bind(address).unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        assert_eq!(peer.read(&mut [0]).unwrap(), 0);

        // cat waits for EOF on stdin until wait_with_output closes the pipe.
        assert!(child.try_wait().unwrap().is_none());
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        assert!(output.stdout.is_empty());
    }
}
