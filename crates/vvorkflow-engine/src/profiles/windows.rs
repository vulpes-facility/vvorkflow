//! Discover shells without starting them or loading a terminal's command lines.
use std::path::{Path, PathBuf};
use vvorkflow_protocol::TerminalProfile;
use windows_registry::{CURRENT_USER, LOCAL_MACHINE};

/// Only the default command interpreter can run command scripts.
/// Never use a shell selected in Settings for that purpose.
pub(super) fn command_interpreter() -> Vec<TerminalProfile> {
    let mut found = Vec::new();
    let comspec = std::env::var_os("COMSPEC").map(PathBuf::from);
    if let Some(path) = comspec.as_ref().filter(|path| usable(path)) {
        let name = path.file_stem().unwrap_or_default().to_string_lossy();
        add(&mut found, &name, path, &[], true);
    }
    found
}

pub(super) fn profiles(mut found: Vec<TerminalProfile>) -> Vec<TerminalProfile> {
    let system = std::env::var_os("SystemRoot").map(|p| PathBuf::from(p).join("System32"));
    if let Some(dir) = &system {
        add(&mut found, "cmd", &dir.join("cmd.exe"), &[], false);
        add(
            &mut found,
            "Windows PowerShell",
            &dir.join(r"WindowsPowerShell\v1.0\powershell.exe"),
            &[],
            false,
        );
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    let dirs: Vec<_> = std::env::split_paths(&path)
        .filter(|p| p.is_absolute())
        .collect();
    let program_files = std::env::var_os("ProgramFiles").map(PathBuf::from);
    let pwsh = dirs
        .iter()
        .map(|dir| dir.join("pwsh.exe"))
        .chain(
            program_files
                .iter()
                .map(|dir| dir.join(r"PowerShell\7\pwsh.exe")),
        )
        .find(|p| usable(p));
    if let Some(path) = pwsh {
        add(&mut found, "PowerShell", &path, &[], false);
    }
    let git = [CURRENT_USER, LOCAL_MACHINE]
        .into_iter()
        .filter_map(|key| {
            key.open(r"Software\GitForWindows")
                .ok()?
                .get_string("InstallPath")
                .ok()
                .map(PathBuf::from)
        })
        .chain(
            dirs.iter()
                .filter(|dir| dir.join("git.exe").is_file())
                .filter_map(|dir| dir.parent().map(Path::to_owned)),
        )
        .map(|dir| dir.join(r"bin\bash.exe"))
        .find(|p| usable(p));
    if let Some(path) = git {
        add(&mut found, "Git Bash", &path, &["-i"], false);
    }
    if let Some(dir) = system {
        let wsl = dir.join("wsl.exe");
        if usable(&wsl) {
            for distro in distributions() {
                add(
                    &mut found,
                    &format!("WSL ({distro})"),
                    &wsl,
                    &["--distribution", &distro],
                    false,
                );
            }
        }
    }
    found
}

fn usable(path: &Path) -> bool {
    path.is_absolute() && path.is_file()
}

fn add(found: &mut Vec<TerminalProfile>, name: &str, path: &Path, args: &[&str], default: bool) {
    if !usable(path)
        || found.iter().any(|p| {
            p.name.eq_ignore_ascii_case(name)
                || (p.arguments == args
                    && (Path::new(&p.program) == path
                        || same_file::is_same_file(&p.program, path).unwrap_or(false)))
        })
    {
        return;
    }
    found.push(TerminalProfile {
        name: name.to_owned(),
        program: path.to_string_lossy().into_owned(),
        arguments: args.iter().map(|a| a.to_string()).collect(),
        default,
    });
}

fn distributions() -> Vec<String> {
    let Ok(root) = CURRENT_USER.open(r"Software\Microsoft\Windows\CurrentVersion\Lxss") else {
        return Vec::new();
    };
    let mut names: Vec<_> = root
        .keys()
        .into_iter()
        .flatten()
        .filter_map(|id| {
            let key = root.open(id).ok()?;
            if key.get_u32("State").ok()? != 1 {
                return None;
            }
            let name = key.get_string("DistributionName").ok()?;
            (!name.is_empty() && !matches!(name.as_str(), "docker-desktop" | "docker-desktop-data"))
                .then_some(name)
        })
        .collect();
    names.sort();
    names
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn missing_files_and_duplicate_shells_are_skipped_but_distributions_are_distinct() {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("shell.exe");
        let mut found = Vec::new();
        add(&mut found, "missing", &program, &[], false);
        std::fs::write(&program, []).unwrap();
        add(&mut found, "shell", &program, &[], true);
        add(&mut found, "alias", &program, &[], false);
        for distro in ["One", "Two"] {
            add(
                &mut found,
                distro,
                &program,
                &["--distribution", distro],
                false,
            );
        }
        assert_eq!(
            found.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(),
            ["shell", "One", "Two"]
        );
        assert!(found[0].default);
    }
}
