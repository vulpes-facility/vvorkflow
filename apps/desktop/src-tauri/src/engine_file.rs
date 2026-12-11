//! The program of the engine next to the app (`docs/architecture.md`,
//! "Engine versions", rule 9). The installer of Windows moves the program of
//! an engine that runs aside, as `vvorkflow-server.<n>.old`
//! (`windows/installer-hooks.nsh`), and the app deletes it after its engine
//! has ended.

use std::io;
use std::path::{Path, PathBuf};

const ASIDE_PREFIX: &str = "vvorkflow-server.";
const ASIDE_SUFFIX: &str = ".old";

/// The program of the engine of the app, in the folder of its executable.
pub fn program() -> io::Result<PathBuf> {
    Ok(std::env::current_exe()?
        .with_file_name(format!("vvorkflow-server{}", std::env::consts::EXE_SUFFIX)))
}

/// Deletes each program of an engine that the installer moved aside in
/// `folder`. The program of an engine that still runs stays, because Windows
/// does not delete it, until a later start.
pub fn clean(folder: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with(ASIDE_PREFIX) && name.ends_with(ASIDE_SUFFIX) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_clean_deletes_only_the_programs_moved_aside() {
        let folder = tempfile::tempdir().unwrap();
        for name in [
            "vvorkflow-desktop.exe",
            "vvorkflow-server.exe",
            "vvorkflow-server.0.old",
            "vvorkflow-server.1.old",
        ] {
            std::fs::write(folder.path().join(name), name).unwrap();
        }
        clean(folder.path());
        let mut names: Vec<_> = std::fs::read_dir(folder.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, ["vvorkflow-desktop.exe", "vvorkflow-server.exe"]);
    }
}
