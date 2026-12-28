//! Programs that a test writes and then runs at once, by itself, through the
//! engine, or through another program such as git. Each crate that needs them
//! includes this file with `#[path]`.
//!
//! Linux refuses to run a file while a process has it open for writing
//! (ETXTBSY). A test process has many threads, and a thread that starts a
//! program forks first: until its exec, the child holds a copy of each open
//! descriptor of the test process, also of a file that another thread writes
//! at that moment. A rename or a retry of our own start cannot help, because
//! the copy refers to the same file and another program can run it. So on
//! Unix `cp` makes the program in its own process, with no shell, and the test
//! process never opens the program for writing: it writes only a temporary
//! file that nothing runs, and sets the mode of the closed program by its
//! path.
#![allow(dead_code)]

use std::path::Path;

/// Writes `text` to `path` as a program that runs at once: a script with mode
/// 0755 on Unix, such as `#!/bin/sh`, or a batch file on Windows.
pub fn write_program(path: &Path, text: &str) {
    #[cfg(unix)]
    {
        // Nothing runs this file, so a fork may keep it open. It is in the
        // temporary folder, so that the folder of the program, such as the
        // hooks of git or a folder of PATH, never shows it.
        let source = tempfile::NamedTempFile::new().expect("a temporary file");
        std::fs::write(source.path(), text).expect("the program is written");
        copy_program(source.path(), path);
    }
    #[cfg(windows)]
    std::fs::write(path, text).expect("the program is written");
}

/// Copies the program `from` to `to`, which runs at once, with mode 0755 on
/// Unix.
pub fn copy_program(from: &Path, to: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let status = std::process::Command::new("/bin/cp")
            .arg("--")
            .arg(from)
            .arg(to)
            .status()
            .expect("cp starts");
        assert!(
            status.success(),
            "cp cannot copy {} to {}",
            from.display(),
            to.display()
        );
        // A change of the mode by the path holds no descriptor.
        std::fs::set_permissions(to, std::fs::Permissions::from_mode(0o755))
            .expect("the program can run");
    }
    #[cfg(windows)]
    {
        std::fs::copy(from, to).expect("the program is copied");
    }
}
